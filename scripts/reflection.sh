#!/bin/bash
# reflection.sh — Reflexao noturna (23:30) da pessoa virtual. E o coracao da "vida": o
# agente le o dia, consolida memoria, ajusta emocoes/personalidade e fecha o diario.
#
# DOIS MODOS (DGCLAW_REFLECT_MODE):
#   inject   (default) ONDA A: fire-and-forget. O cron monta o prompt e INJETA um poke na
#            sessao --channels viva (assinatura FLAT — nao queima credito de API). A propria
#            persona executa a reflexao na sessao dela. Sessao morta -> FALHA visivel (pulso erro,
#            exit 2): a reflexao nao rodou e o dono precisa saber. Sessao ocupada -> adiada (o
#            verificador de pokes re-injeta), pulso "aguardando", exit 0.
#   headless SONO/VIGILIA: roda a consolidacao via `claude --print` (sincrono, model opus,
#            identidade via AGENT.md do workspace) e, ao terminar com sucesso, dispara o
#            RESTART-FRESH (auto-compact em modo restart) pra a persona "dormir" e "acordar"
#            leve no dia seguinte. Use onde a injecao na sessao viva NAO funciona (kernel
#            legacy_tiocsti=0 + sem tmux). Custa API 1x/dia (so a consolidacao pede Opus).
#
# DIA SEM CONVERSA: se o registro das sessoes foi lido com sucesso e nao ha NENHUMA mensagem do dono
# no dia, a reflexao e pulada (log + Pulso "ok" + exit 0): acordar o modelo so para dizer "nada
# aconteceu" custa cache de contexto a toa. Na duvida (leitura falhou, pasta ausente, motor que o
# thread_log nao le, config antiga sem DGCLAW_PROVEDOR) ela roda. DGCLAW_REFLECT_SEMPRE=1 forca.
#
# Uso:  bash reflection.sh <.dgclaw/config.sh>
# Roda pelo timer dgclaw-<slug>-reflection.timer.

set -uo pipefail

CONFIG="${1:-${DGCLAW_CONFIG:-}}"
[ -f "$CONFIG" ] || { echo "config nao encontrada: $CONFIG" >&2; exit 1; }
# shellcheck disable=SC1090
source "$CONFIG"
: "${DGCLAW_WORKSPACE:?config sem DGCLAW_WORKSPACE}"
: "${DGCLAW_SLUG:?config sem DGCLAW_SLUG}"

SLUG="$DGCLAW_SLUG"
PLUGIN="${DGCLAW_PLUGIN_ROOT:-$DGCLAW_WORKSPACE/.dgclaw/plugin}"
LOG="$DGCLAW_WORKSPACE/.dgclaw/logs/reflection.log"
mkdir -p "$(dirname "$LOG")" \
    || echo "reflection.sh: nao consegui criar a pasta do log $(dirname "$LOG"); a reflexao segue sem registro em arquivo" >&2
cd "$DGCLAW_WORKSPACE" || exit 1

# Pulso: registra ok/erro no ledger (rc final via trap EXIT). Degrada gracioso se a lib
# nao existir. Sessao morta registra "erro" explicito (nao e mais "ok"); ocupada registra
# "aguardando" (o verificador de pokes tenta de novo).
# shellcheck disable=SC1091
source "$PLUGIN/scripts/_lib/pulso-lib.sh" 2>/dev/null && pulso_auto reflection

NAME="${DGCLAW_NAME:-a assistente}"
# Data da reflexao FIXADA: se o verificador re-injetar depois da meia-noite, a data NAO pode
# virar (senao escreveria o diario do dia errado e a chave de verificacao mudaria). O retrigger
# passa DGCLAW_REFLECT_DATE com a data do 1o disparo.
TODAY="${DGCLAW_REFLECT_DATE:-$(date '+%Y-%m-%d')}"
# date -d falha com data fora do formato esperado; o `||` cai no dia de hoje.
DOW=$(date -d "$TODAY" '+%d' 2>/dev/null || date '+%d')

# Restricoes do dono: com restricao ativa, so roda se a conta de IA for compativel (a mesma regra do runner)
# e o motor recebe as ferramentas negadas. A conferencia vem ANTES de qualquer subprocesso que chame o
# Claude (inclusive a busca do eco do passado, que chama o Haiku). Recusa = exit 1, sem chamar o claude.
# shellcheck disable=SC1091
. "$PLUGIN/scripts/_lib/restricoes-rotina.sh"
restricoes_conferir_rotina "reflexao ${TODAY}" "$LOG" || exit 1

# ─── tamanho das instrucoes que entram em toda sessao (mede e registra, toda noite) ──
# Sao os arquivos que o dono e o agente editam e que o motor atual carrega sempre: com o Claude, CLAUDE.md,
# MEMORY.md e AGENT.md; com o Codex, AGENTS.md, MEMORY.md e AGENT.md. Passando do teto, mais abaixo a
# reflexao ganha o pedido de reorganizar (docs/MANUTENCAO-DAS-INSTRUCOES.md), com copia de seguranca antes.
# Link simbolico fica de fora: copiar ou medir o destino de um link poderia sair do workspace.
INSTR_TETO_PADRAO=30000
INSTR_TETO="${DGCLAW_INSTRUCOES_TETO_BYTES:-$INSTR_TETO_PADRAO}"
if ! [[ "$INSTR_TETO" =~ ^[0-9]+$ ]] || [ "$INSTR_TETO" -le 0 ]; then
    echo "[$(date '+%F %T')] instrucoes: DGCLAW_INSTRUCOES_TETO_BYTES='${DGCLAW_INSTRUCOES_TETO_BYTES}' nao e um numero inteiro maior que zero; uso o teto padrao de ${INSTR_TETO_PADRAO} bytes" >> "$LOG"
    INSTR_TETO="$INSTR_TETO_PADRAO"
fi
if [ "${DGCLAW_PROVEDOR:-claude}" = "codex" ]; then INSTR_ARQS=(AGENTS.md MEMORY.md AGENT.md); else INSTR_ARQS=(CLAUDE.md MEMORY.md AGENT.md); fi
INSTR_TOTAL=0
INSTR_DETALHE=""
INSTR_DETALHE_KB=""
for _a in "${INSTR_ARQS[@]}"; do
    _f="$DGCLAW_WORKSPACE/$_a"
    _b=0
    if [ -L "$_f" ]; then
        echo "[$(date '+%F %T')] instrucoes: $_a e um link simbolico; nao conto nem copio" >> "$LOG"
    elif [ -f "$_f" ]; then
        _b="$(wc -c < "$_f" 2>/dev/null | tr -d ' ')"
        [[ "$_b" =~ ^[0-9]+$ ]] || { echo "[$(date '+%F %T')] instrucoes: nao consegui medir $_f; conto 0" >> "$LOG"; _b=0; }
    fi
    INSTR_TOTAL=$((INSTR_TOTAL + _b))
    INSTR_DETALHE="${INSTR_DETALHE}${INSTR_DETALHE:+ }${_a}=${_b}"
    INSTR_DETALHE_KB="${INSTR_DETALHE_KB}${INSTR_DETALHE_KB:+, }${_a} $(awk -v b="$_b" 'BEGIN{printf "%.1f", b/1024}' | tr . ,) KB"
done
echo "[$(date '+%F %T')] instrucoes: ${INSTR_DETALHE} total=${INSTR_TOTAL} bytes (teto ${INSTR_TETO})" >> "$LOG"

# ─── eco do passado (Module 4): memory_search sobre a working-memory de hoje ────
# Antes de montar o poke, deixa a busca semantica detectar "ecos" do passado no que a
# persona viveu hoje. Se bater algo, anexa um bloco "Eco do passado: ..." no prompt da
# reflexao. DEGRADA GRACIOSO: sem indice, ou sem script de busca -> RECALL fica vazio e a
# reflexao segue intacta (nada quebra).
# 05/10/2026: a busca nao depende mais do Gemini. O embedder.py escolhe o modelo local
# (EmbeddingGemma, de graca) ou o Gemini; sem nenhum dos dois a busca ainda acha o termo
# exato no indice. Por isso o que decide e o indice existir, e nao a chave.
RECALL_BLOCK=""
INDEX_DIR="${DGCLAW_MEMORY_INDEX_DIR:-$DGCLAW_WORKSPACE/.dgclaw/memory_index}"
WM_FILE="$DGCLAW_WORKSPACE/working-memory.md"
[ -f "$WM_FILE" ] || WM_FILE="${DGCLAW_PERSONA_DIR:-$DGCLAW_WORKSPACE/persona}/working-memory.md"
# escolhe o script de busca (prefere o full, com mais contexto p/ reflexao). Copia antiga no
# indice vence, pra nao mudar o comportamento de quem ja tinha; senao, a do plugin.
ECHO_SEARCH=""
for cand in "$INDEX_DIR/memory_search.py" "$INDEX_DIR/memory_search_fast.py" \
            "$PLUGIN/scripts/memory_index/memory_search.py" "$PLUGIN/scripts/memory_index/memory_search_fast.py"; do
    [ -f "$cand" ] && { ECHO_SEARCH="$cand"; break; }
done

if [ ! -f "$INDEX_DIR/chunks.db" ]; then
    echo "[$(date '+%F %T')] eco do passado: indice semantico ainda nao existe ($INDEX_DIR/chunks.db); nasce no reindex da madrugada (pulando)" >> "$LOG"
elif [ -z "$ECHO_SEARCH" ]; then
    echo "[$(date '+%F %T')] eco do passado: sem script de busca em '$INDEX_DIR' nem no plugin (pulando)" >> "$LOG"
elif [ ! -f "$WM_FILE" ]; then
    echo "[$(date '+%F %T')] eco do passado: working-memory ausente (pulando)" >> "$LOG"
else
    # head -c corta em fronteira de BYTE: pode partir um emoji no meio e gerar UTF-8 invalido
    # (surrogate solto) que quebra o heredoc python abaixo. iconv -c descarta a sequencia
    # incompleta -> sempre UTF-8 valido (degrada gracioso se iconv faltar: cai no head puro).
    EMBED_STATUS=$(python3 "$PLUGIN/scripts/memory_index/embedder.py" status 2>&1 | head -1)
    echo "[$(date '+%F %T')] eco do passado: ${EMBED_STATUS:-embedder sem resposta (so o termo exato)}" >> "$LOG"
    WM_INPUT=$(head -c 3000 "$WM_FILE" 2>/dev/null | iconv -f UTF-8 -t UTF-8 -c 2>/dev/null || head -c 3000 "$WM_FILE" 2>/dev/null)
    # O texto da working-memory (que o agente grava) entra como DADO, pela variavel de ambiente, e o heredoc
    # e entre aspas: interpolado no codigo, um """ dentro dele fecharia a string e executaria o resto.
    RECALL=$(WM_INPUT="$WM_INPUT" python3 -I - "$ECHO_SEARCH" <<'PYEOF' 2>>"$LOG"
import json, os, sys, subprocess
search = sys.argv[1]
wm = os.environ.get("WM_INPUT", "").replace(chr(0), "")
payload = json.dumps({"input": wm, "recent": []})
try:
    r = subprocess.run(["python3", search], input=payload,
                       capture_output=True, text=True, timeout=120)
    d = json.loads(r.stdout or "{}")
    print((d.get("recall") or "").strip())
except Exception as e:
    sys.stderr.write(f"eco do passado falhou: {e}\n")
PYEOF
)
    # A memoria semantica guarda as falas antigas do dono so como texto: o que repete a
    # mensagem em quarentena (modo de seguranca) sai aqui, antes de virar recado.
    [ -n "$RECALL" ] && RECALL=$(printf '%s' "$RECALL" | python3 "$PLUGIN/scripts/_lib/quarentena.py" filtrar-linhas 2>>"$LOG")
    if [ -n "$RECALL" ]; then
        echo "[$(date '+%F %T')] eco do passado disparou: ${RECALL:0:160}" >> "$LOG"
        RECALL_BLOCK="

## Eco do passado (memory_search detectou)

${RECALL}

Use isso pra enriquecer a reflexao se fizer sentido — pode mencionar a conexao temporal.
Se for irrelevante, ignore."
    fi
fi

# ─── o que se falou hoje no canal (deterministico, sem LLM) ───────────────────
# A reflexao roda numa sessao que pode ter sido compactada durante o dia, e ai a persona
# nao "lembra" da conversa da manha. Entregamos a ela, pronto, o que o dono disse hoje e o
# que ela respondeu, extraido do transcript pelo mesmo thread_log.py que monta as "Ultimas
# conversas". E a materia-prima dos objetivos, das tarefas, das crencas e da sugestao de
# skill. Teto de ~4 KB pra o recado nao virar um livro.
CONVERSA_BLOCK=""
# A contagem de mensagens do dono (sem LLM) sai por um arquivo a parte, para nao misturar com o texto
# que vai para o prompt: so um numero quando a leitura foi completa, ou "duvida: <motivo>".
CONTAGEM_ARQ="$(mktemp 2>/dev/null)" || CONTAGEM_ARQ=""
CONVERSA=$(DGCLAW_REFLECT_DIA="$TODAY" DGCLAW_REFLECT_CONTAGEM_ARQ="$CONTAGEM_ARQ" python3 -I - "$PLUGIN/scripts/_lib" <<'PYCONV' 2>>"$LOG"
import json, os, sys
from datetime import datetime, timezone, timedelta
sys.path.insert(0, sys.argv[1])
import thread_log
try:
    from zoneinfo import ZoneInfo
    tz = ZoneInfo(os.environ.get("DGCLAW_TZ") or "America/Sao_Paulo")
except Exception:  # noqa: BLE001  python antigo: -03:00
    tz = timezone(timedelta(hours=-3))
dia = os.environ["DGCLAW_REFLECT_DIA"]
contagem_arq = os.environ.get("DGCLAW_REFLECT_CONTAGEM_ARQ")


def informa(texto):
    if contagem_arq:
        with open(contagem_arq, "w") as f:
            f.write(texto + "\n")


sd = thread_log.resolve_session_dir()
if not sd.is_dir():
    informa(f"duvida: a pasta de sessoes {sd} nao existe")
    sys.exit(0)
try:
    # A conversa que travou o agente (modo de seguranca) nao volta pela reflexao: este
    # recado e digitado na sessao viva, e foi um recado assim que travou a agente de referência de novo.
    import quarentena
    regras = quarentena.carregar()
except Exception as e:  # noqa: BLE001
    print(f"reflexao: nao consegui ler a quarentena ({e}); sigo sem o filtro", file=sys.stderr)
    regras = None

try:
    inicio_do_dia = datetime.strptime(dia, "%Y-%m-%d").replace(tzinfo=tz).timestamp() - 3600
except ValueError:
    inicio_do_dia = None
# Path.glob engole PermissionError e devolveria lista vazia ("zero mensagens"): lista com scandir.
try:
    with os.scandir(sd) as it:
        todos = sorted((sd / d.name for d in it if d.name.endswith(".jsonl")),
                       key=lambda q: q.stat().st_mtime, reverse=True)
except OSError as e:
    informa(f"duvida: nao consegui listar {sd}: {e}")
    sys.exit(0)
cache = {}


def leitura_falha(p):
    """Motivo de o transcript nao ter sido lido por inteiro, ou "". build_thread_log devolve [] se nao
    abre o arquivo e pula linha JSON invalida; para CONTAR mensagens isso viraria "zero". Unica
    tolerancia: a ULTIMA linha sem quebra de linha no fim, que e uma escrita em andamento naquele
    instante (se ela ja terminou com \\n e esta quebrada, e transcript corrompido: duvida)."""
    try:
        with open(p, "rb") as f:
            linhas = f.read().split(b"\n")
    except OSError as e:
        return f"nao consegui abrir {p.name} ({e})"
    for i, l in enumerate(linhas):
        if not l.strip():
            continue
        try:
            json.loads(l)
        except ValueError:
            if i == len(linhas) - 1:  # sem \n no fim: ainda sendo escrita
                continue
            return f"linha {i + 1} de {p.name} nao e JSON valido (transcript truncado ou corrompido)"
    return ""


def eventos(p):
    if p not in cache:
        cache[p] = thread_log.build_thread_log(str(p), last=0)
    return cache[p]


# Conta as mensagens do dono no dia em TODA sessao mexida desde o comeco do dia (um arquivo
# parado antes disso nao pode ter fala deste dia). Antes do filtro da quarentena: mensagem
# bloqueada continua sendo conversa. Data que nao da para ler = duvida, nunca "zero".
dono_no_dia, duvida = 0, ""
for p in todos:
    if inicio_do_dia is not None and p.stat().st_mtime < inicio_do_dia:
        continue
    motivo = leitura_falha(p)
    if motivo:
        duvida = duvida or motivo
        continue
    for e in eventos(p):
        if e.get("origin") != "owner":
            continue
        try:
            q = datetime.fromisoformat(e["ts"]).replace(tzinfo=timezone.utc).astimezone(tz)
        except (ValueError, KeyError):
            duvida = f"mensagem do dono sem data legivel em {p.name}"
            continue
        if q.strftime("%Y-%m-%d") == dia:
            dono_no_dia += 1
informa(f"duvida: {duvida}" if duvida else str(dono_no_dia))

linhas, vistos = [], set()
for p in todos[:5]:
    for e in eventos(p):
        if regras and regras.evento_bloqueado(p.stem, e.get("ts"), e.get("text")):
            continue
        try:
            q = datetime.fromisoformat(e["ts"]).replace(tzinfo=timezone.utc).astimezone(tz)
        except (ValueError, KeyError):
            continue
        if q.strftime("%Y-%m-%d") != dia:
            continue
        chave = (e["ts"], e["origin"], e["text"][:60])
        if chave in vistos:
            continue
        vistos.add(chave)
        quem = {"owner": "ELE", "persona-cron": "eu (por conta propria)"}.get(e["origin"], "eu")
        t = " ".join(e["text"].split())
        linhas.append((e["ts"], f"- {q.strftime('%H:%M')} {quem}: {t[:300]}"))
linhas.sort()
out, total = [], 0
for _, l in reversed(linhas):  # do fim pro comeco: se nao couber, sobra o mais recente
    if total + len(l) > 4000:
        out.append("- (mais mensagens antes destas; o diario e a busca em conversas tem o resto)")
        break
    out.append(l)
    total += len(l)
print("\n".join(reversed(out)))
PYCONV
)
CONVERSA_RC=$?
if [ -n "$CONVERSA" ]; then
    CONVERSA_BLOCK="

## O que se falou hoje no canal (extraido do registro da conversa)

${CONVERSA}"
else
    echo "[$(date '+%F %T')] reflexao ${TODAY}: nenhuma mensagem no canal hoje (ou transcript ilegivel; ver linhas acima)" >> "$LOG"
fi

# ─── dia sem conversa com o dono: nao acorda o modelo ─────────────────────────
# So pula com certeza. Qualquer duvida cai em "reflete" (o custo de uma reflexao a mais e
# pequeno; o de perder o dia de quem conversou so por um canal que nao li e alto).
CONTAGEM=""
[ -n "$CONTAGEM_ARQ" ] && CONTAGEM="$(head -n 1 "$CONTAGEM_ARQ" 2>/dev/null)"
[ -n "$CONTAGEM_ARQ" ] && rm -f "$CONTAGEM_ARQ"
if [ "${DGCLAW_REFLECT_SEMPRE:-0}" = "1" ]; then
    echo "[$(date '+%F %T')] reflexao ${TODAY}: DGCLAW_REFLECT_SEMPRE=1, reflito mesmo sem conversa com o dono" >> "$LOG"
elif [ "${DGCLAW_PROVEDOR:-}" != "claude" ]; then
    # So o registro do Claude e lido aqui. Codex (rollout em outra pasta) e config sem DGCLAW_PROVEDOR
    # (agente criado antes da variavel existir; 'dgclaw agente reparar <slug>' regrava) nao tem prova.
    echo "[$(date '+%F %T')] reflexao ${TODAY}: provedor '${DGCLAW_PROVEDOR:-nao informado}'; so pulo o dia sem conversa quando o provedor e 'claude' (leio so o registro dele), entao reflito" >> "$LOG"
elif [ "$CONVERSA_RC" -ne 0 ]; then
    echo "[$(date '+%F %T')] reflexao ${TODAY}: a leitura das conversas falhou (codigo ${CONVERSA_RC}, motivo nas linhas acima); sem prova de que o dia foi parado, reflito" >> "$LOG"
elif [ -z "$CONTAGEM_ARQ" ]; then
    echo "[$(date '+%F %T')] reflexao ${TODAY}: nao consegui criar o arquivo temporario da contagem de mensagens do dono (mktemp falhou; confira espaco em disco e permissao de /tmp); reflito" >> "$LOG"
elif [ "$CONTAGEM" = "0" ]; then
    echo "[$(date '+%F %T')] reflexao ${TODAY}: PULADA, dia sem conversa com o dono (0 mensagens dele no registro das sessoes). Para rodar mesmo assim: DGCLAW_REFLECT_SEMPRE=1 bash ${PLUGIN}/scripts/reflection.sh ${CONFIG}" >> "$LOG"
    # O doctor usa esta lista para nao acusar "reflexao sem escrever diario" nos dias parados.
    echo "$TODAY" >> "$DGCLAW_WORKSPACE/.dgclaw/logs/reflexoes-puladas.txt" \
        || echo "[$(date '+%F %T')] reflexao ${TODAY}: nao consegui anotar o dia em reflexoes-puladas.txt; o doctor pode estranhar a falta do diario" >> "$LOG"
    declare -F pulso >/dev/null && pulso ok "dia sem conversa com o dono; reflexão pulada"
    exit 0
elif [[ "$CONTAGEM" =~ ^[0-9]+$ ]]; then
    echo "[$(date '+%F %T')] reflexao ${TODAY}: ${CONTAGEM} mensagem(ns) do dono no dia; reflito" >> "$LOG"
else
    echo "[$(date '+%F %T')] reflexao ${TODAY}: contagem de mensagens do dono incerta (${CONTAGEM:-vazia}); reflito" >> "$LOG"
fi

# ─── passos extras vindos das extensoes instaladas ────────────────────────────
# Cada extensao pode ter um hooks/reflection.md com passos proprios pra reflexao noturna
# (o DG Alive usa pra pedir o ajuste de emocao e a evolucao da personalidade). O nucleo so
# concatena: nao precisa saber o que cada extensao faz. Extensao sem o arquivo nao muda nada.
EXT_BLOCK=""
EXT_DIR="$DGCLAW_WORKSPACE/.dgclaw/ext"
if [ -d "$EXT_DIR" ]; then
    n=9   # o ultimo passo do nucleo e o 9: os da extensao continuam a contagem
    while IFS= read -r ext; do
        f="$ext/hooks/reflection.md"
        [ -f "$f" ] || continue
        if [ ! -r "$f" ]; then
            echo "[$(date '+%F %T')] reflexao: nao consegui LER $f (permissao). Os passos da extensao '$(basename "$ext")' ficaram de fora desta reflexao." >> "$LOG"
            continue
        fi
        while IFS= read -r linha; do
            n=$((n+1))
            EXT_BLOCK="${EXT_BLOCK}
${n}. ${linha}"
        done < <(grep -vE '^\s*(#|$)' "$f")
    done < <(find "$EXT_DIR" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | sort)  # a pasta pode sumir entre o teste acima e a leitura: sem ela, nao ha extensoes
fi

# ─── instrucoes acima do teto: copia de seguranca datada e pedido de reorganizacao ─────────────
# Nunca move nem apaga nada do dono: a copia fica em .dgclaw/backup-instrucoes/AAAA-MM-DD-HHMMSS (700, mesmo dono
# do workspace), as 14 mais novas ficam, e a propria persona reorganiza seguindo a doc. Sem copia, sem pedido:
# reorganizar sem rede de seguranca e pior que deixar a manutencao para a proxima noite.
# A manutencao reorganiza so CLAUDE.md e AGENTS.md; MEMORY.md e AGENT.md ficam na medida e na copia, sem edicao.
# A copia e montada numa pasta .tmp-* e so ganha o nome datado (mv) depois de conferida (tamanhos iguais) e marcada
# com o arquivo .completo: pasta datada sem o marcador nao autoriza reorganizacao e a rotacao nao a apaga.
# .dgclaw e backup-instrucoes ficam na casa que o agente escreve: se um deles for link simbolico, nao sigo.
# Se QUALQUER arquivo de instrucoes for link simbolico, nao copio nem peco a reorganizacao: a copia nao o cobriria e a
# manutencao poderia alterar o que nao da para restaurar. A copia grava o .manifesto (nome e tamanho de cada arquivo
# coberto) antes do .completo; na re-injecao do verificador (DGCLAW_REFLECT_DATE preenchida) so vale a copia
# completa do primeiro disparo do dia cujo manifesto confere com os arquivos da pasta, e o pedido cita so eles.
BKP_ARQS=(CLAUDE.md AGENTS.md MEMORY.md AGENT.md working-memory.md)
# manifesto_confere <pasta>: o .manifesto existe e cada arquivo dele esta na pasta, comum, com o tamanho registrado.
manifesto_confere() {
    local d="$1" n t achou=0
    [ -f "$d/.manifesto" ] && [ ! -L "$d/.manifesto" ] || return 1
    while IFS=$'\t' read -r n t; do
        [[ " ${BKP_ARQS[*]} " == *" $n "* ]] || return 1
        [ -f "$d/$n" ] && [ ! -L "$d/$n" ] && [ "$(stat -c %s -- "$d/$n")" = "$t" ] || return 1
        achou=1
    done < "$d/.manifesto"
    [ "$achou" = 1 ]
}
INSTR_BLOCK=""
if [ "$INSTR_TOTAL" -gt "$INSTR_TETO" ]; then
    BKP_RAIZ="$DGCLAW_WORKSPACE/.dgclaw/backup-instrucoes"
    BKP_DIR=""
    BKP_OK=1
    for _c in "$DGCLAW_WORKSPACE/.dgclaw" "$BKP_RAIZ"; do
        if [ -L "$_c" ]; then
            echo "[$(date '+%F %T')] instrucoes: $_c e um link simbolico e eu nao sigo link; nao fiz copia de seguranca e nao peco a reorganizacao. O dono precisa apagar o link e deixar uma pasta de verdade no lugar" >> "$LOG"
            BKP_OK=0
        fi
    done
    for _a in "${BKP_ARQS[@]}"; do
        if [ -L "$DGCLAW_WORKSPACE/$_a" ]; then
            echo "[$(date '+%F %T')] instrucoes: $DGCLAW_WORKSPACE/$_a e um link simbolico e eu nao sigo link; nao fiz copia de seguranca e nao peco a reorganizacao. O dono precisa trocar o link por um arquivo de verdade" >> "$LOG"
            BKP_OK=0
        fi
    done
    if [ "$BKP_OK" = 1 ] && [ -n "${DGCLAW_REFLECT_DATE:-}" ]; then
        for _d in "$BKP_RAIZ/${TODAY}"-??????; do
            [ -d "$_d" ] && [ ! -L "$_d" ] && [ -f "$_d/.completo" ] && [ ! -L "$_d/.completo" ] && manifesto_confere "$_d" && BKP_DIR="$_d"
        done
    fi
    if [ "$BKP_OK" = 1 ] && [ -z "$BKP_DIR" ]; then
        BKP_FINAL="$BKP_RAIZ/${TODAY}-$(date '+%H%M%S')"
        BKP_TMP=""
        if ! (umask 077; mkdir -p "$BKP_RAIZ") 2>>"$LOG" || ! BKP_TMP="$(umask 077; mktemp -d "$BKP_RAIZ/.tmp-XXXXXX" 2>>"$LOG")" || [ -z "$BKP_TMP" ]; then
            echo "[$(date '+%F %T')] instrucoes: NAO consegui criar a pasta temporaria em $BKP_RAIZ; sem copia de seguranca nao peco a reorganizacao" >> "$LOG"
            BKP_OK=0
        else
            for _a in "${BKP_ARQS[@]}"; do
                _f="$DGCLAW_WORKSPACE/$_a"
                if [ ! -f "$_f" ]; then continue; fi
                if ! cp -p -- "$_f" "$BKP_TMP/$_a" 2>>"$LOG"; then
                    echo "[$(date '+%F %T')] instrucoes: NAO consegui copiar $_f para $BKP_TMP; sem copia completa nao peco a reorganizacao" >> "$LOG"
                    BKP_OK=0
                    break
                fi
                chmod 600 "$BKP_TMP/$_a" 2>>"$LOG"
                if [ "$(stat -c %s -- "$_f")" != "$(stat -c %s -- "$BKP_TMP/$_a")" ]; then
                    echo "[$(date '+%F %T')] instrucoes: a copia de $_f tem tamanho diferente do original (o arquivo mudou durante a copia ou o disco encheu); sem copia conferida nao peco a reorganizacao. Rodar a reflexao de novo" >> "$LOG"
                    BKP_OK=0
                    break
                fi
                if ! (umask 077; printf '%s\t%s\n' "$_a" "$(stat -c %s -- "$BKP_TMP/$_a")" >> "$BKP_TMP/.manifesto") 2>>"$LOG"; then
                    echo "[$(date '+%F %T')] instrucoes: NAO consegui gravar o manifesto da copia em $BKP_TMP; sem ele nao peco a reorganizacao" >> "$LOG"
                    BKP_OK=0
                    break
                fi
            done
            if [ "$BKP_OK" = 1 ] && [ ! -s "$BKP_TMP/.manifesto" ]; then
                echo "[$(date '+%F %T')] instrucoes: nenhum arquivo de instrucoes para copiar em $DGCLAW_WORKSPACE; nao peco a reorganizacao" >> "$LOG"
                BKP_OK=0
            fi
            if [ "$BKP_OK" = 1 ]; then
                if ! (umask 077; : > "$BKP_TMP/.completo") 2>>"$LOG" || ! chmod 700 "$BKP_TMP" 2>>"$LOG" \
                    || ! mv -T -- "$BKP_TMP" "$BKP_FINAL" 2>>"$LOG"; then
                    echo "[$(date '+%F %T')] instrucoes: NAO consegui publicar a copia como $BKP_FINAL; sem copia de seguranca nao peco a reorganizacao" >> "$LOG"
                    BKP_OK=0
                else
                    BKP_DIR="$BKP_FINAL"
                    BKP_TMP=""
                    chmod 700 "$BKP_RAIZ" 2>>"$LOG"
                    # Mesmo dono do workspace: o agente roda sem root e precisa abrir a copia se quiser conferir.
                    chown -hR --reference="$DGCLAW_WORKSPACE" "$BKP_RAIZ" 2>>"$LOG" \
                        || echo "[$(date '+%F %T')] instrucoes: nao consegui acertar o dono de $BKP_RAIZ (siga com o dono atual)" >> "$LOG"
                fi
            fi
            # Copia que nao chegou a ser publicada e so um temporario nosso: sai.
            if [ -n "$BKP_TMP" ]; then rm -rf -- "$BKP_TMP" 2>>"$LOG"; fi
        fi
    fi
    if [ "$BKP_OK" = 1 ]; then
        # Rotacao: so pastas deste diretorio com nome no formato da data E com o marcador .completo; as 14 mais novas ficam.
        _antigas=()
        for _d in "$BKP_RAIZ"/????-??-??-??????; do
            [ -d "$_d" ] && [ ! -L "$_d" ] && [[ "$(basename "$_d")" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{6}$ ]] \
                && [ -f "$_d/.completo" ] && [ ! -L "$_d/.completo" ] && _antigas+=("$_d")
        done
        _n=${#_antigas[@]}
        if [ "$_n" -gt 14 ]; then
            for _d in "${_antigas[@]:0:$((_n - 14))}"; do
                rm -rf -- "$_d" 2>>"$LOG" || echo "[$(date '+%F %T')] instrucoes: nao consegui apagar a copia antiga $_d" >> "$LOG"
            done
        fi
        # Restos de copia interrompida (.tmp-*) com mais de 1 dia.
        while IFS= read -r -d '' _t; do
            rm -rf -- "$_t" 2>>"$LOG" || echo "[$(date '+%F %T')] instrucoes: nao consegui apagar o resto de copia $_t" >> "$LOG"
        done < <(find "$BKP_RAIZ" -mindepth 1 -maxdepth 1 -type d -name '.tmp-*' -mtime +0 -print0 2>>"$LOG")
        # So CLAUDE.md e AGENTS.md sao reorganizados; MEMORY.md e AGENT.md so entram na medida e na copia.
        BKP_COBERTOS="$(cut -f1 "$BKP_DIR/.manifesto" | grep -E '^(CLAUDE|AGENTS)\.md$' | paste -sd, - | sed 's/,/, /g')"
        INSTR_KB_TOTAL="$(awk -v b="$INSTR_TOTAL" 'BEGIN{printf "%.1f", b/1024}' | tr . ,)"
        INSTR_KB_TETO="$(awk -v b="$INSTR_TETO" 'BEGIN{printf "%.1f", b/1024}' | tr . ,)"
        if [ -z "$BKP_COBERTOS" ]; then
            echo "[$(date '+%F %T')] instrucoes: ${INSTR_TOTAL} bytes acima do teto de ${INSTR_TETO}, mas nao ha CLAUDE.md nem AGENTS.md copiado; nao peco a reorganizacao" >> "$LOG"
        else
        INSTR_BLOCK="

## Manutencao das instrucoes

Seus arquivos de instrucao somam ${INSTR_KB_TOTAL} KB (${INSTR_DETALHE_KB}), acima do teto de ${INSTR_KB_TETO} KB. Copia de seguranca em ${BKP_DIR}. Reorganize SOMENTE ${BKP_COBERTOS}; nao edite MEMORY.md nem AGENT.md. Siga: cat /opt/dgclaw/app/docs/MANUTENCAO-DAS-INSTRUCOES.md. No diario de hoje registre a linha \"Instrucoes: ${INSTR_KB_TOTAL} KB -> <novo total> KB\"."
        echo "[$(date '+%F %T')] instrucoes: ${INSTR_TOTAL} bytes acima do teto de ${INSTR_TETO}; copia em ${BKP_DIR} e pedido de reorganizacao no prompt" >> "$LOG"
        fi
    fi
fi

# ─── prep deterministico: monta o prompt de reflexao (sem chamar claude) ───────
DONO="${DGCLAW_OWNER:-o dono}"
PROMPT="Voce e ${NAME}. E noite, hora da sua REFLEXAO do dia ${TODAY}.${RECALL_BLOCK}${CONVERSA_BLOCK}

Trabalhe SO com os arquivos deste diretorio, em silencio. NAO mande mensagem pra ninguem.

Faca, na ordem:
1. Escreva/complete memory/${TODAY}.md, o diario do dia: o que aconteceu, o que voce fez e
   entregou, as conversas com ${DONO} e o que ficou pendente. Linhas curtas, em 1a pessoa.
2. MEMORY.md: NAO inche (dieta de contexto). O significativo do dia vai pro DIARIO (que a
   busca em conversas ja torna encontravel sob demanda). So promova pro MEMORY.md o que for
   DURADOURO (uma pessoa que ficou, uma decisao, uma regra nova), sempre como UMA linha.
3. Correcoes que ${DONO} te fez: releia a conversa de hoje (acima) e o diario. Toda vez que ele
   corrigiu o seu jeito de fazer alguma coisa ('nao e assim', 'ja te pedi', 'prefiro que...',
   'nunca faca X') e a correcao vale pra sempre, ela vira UMA linha na secao
   '## Regras aprendidas' do MEMORY.md, no formato '- (DD/MM/AAAA) <a regra, dita como voce
   vai agir>'. Se a secao nao existir, crie (logo depois da secao sobre ${DONO}).
   a) Mesma regra de novo: atualize a data da linha que ja existe, nao crie outra.
   b) Ele mudou de ideia: substitua a linha antiga pela nova e conte no diario de hoje
      ('regra X trocada por Y').
   c) Correcao REPETIDA ('de novo isso?', 'ja te pedi'): e a regra mais importante. Suba a
      linha pro topo da secao e deixe mais especifica, em vez de criar outra.
   d) NAO entra: falha passageira que se resolveu sozinha; 'a ferramenta X nao funciona'
      (vira desculpa que voce repete por meses); detalhe que so valia no contexto de hoje;
      humor do momento. Na duvida entre regra e humor do momento, espere ele repetir.
   e) Mantenha a secao enxuta (umas 20 linhas): ela entra inteira em toda sessao. Passou
      disso, junte as parecidas.
4. Atualize planning/goals.json (as SUAS metas de trabalho) e memory/relationships.json
   (gente nova, quem e quem, o que muda no trato com cada um).
5. Na working-memory.md, as quatro secoes sobre o ${DONO}. Elas sao a primeira coisa que voce
   le amanha; mantenha cada uma curta, com o mais importante no topo:
   a) '## Objetivos do ${DONO}': o que ELE quer alcancar (nao os seus objetivos, que ficam
      em 'Metas de curto prazo'), nas palavras dele, uma linha cada, com a data em que ele
      disse. Tire o que ele alcancou ou abandonou (e conte no diario).
   b) '## Tarefas em andamento': as frentes que ele toca em paralelo, uma linha cada, no
      formato '- **frente**: estado. Proximo passo: X. Bola: comigo | com ${DONO} | com
      <terceiro>. (desde AAAA-MM-DD)'. Feche o que terminou. Confira que a linha
      '⚡ PENDENCIAS ATIVAS' do topo diz a mesma coisa em uma linha.
   c) '## O que eu sei sobre o ${DONO}': crencas, preferencias e jeito de trabalhar que voce
      aprendeu, cada uma com '(aprendi em AAAA-MM-DD)'. So o que ele disse ou mostrou, nunca
      palpite. Se algo de hoje contradiz uma crenca antiga, corrija a linha e diga no diario
      que corrigiu. O que ja e certeza antiga pode subir pro MEMORY.md e sair daqui.
   d) NAO mexa em '## Últimas conversas' nem em '## Agora': a maquina gera as duas.
6. Ainda na working-memory, a secao '## Hoje': NAO esvazie. Substitua o conteudo dela por um
   resumo do dia em 3 a 5 linhas, sendo a PRIMEIRA linha exatamente
   '<!-- resumo do dia ${TODAY} -->'. As 7h a maquina move esse resumo para '## Ontem', e e
   ele que voce vai ler amanha cedo. Limpe o resto do arquivo (o que ja virou diario ou fato
   duradouro). NAO mexa em 'Instrucoes do ${DONO}' nem em 'Quero Falar com o ${DONO} Sobre'
   (exceto os passos 8 e 9). Se existir memory/wm-transbordo.md, e o que saiu da working-memory
   por falta de espaco: decida o que volta, o que sobe pro MEMORY.md e o que fica so la.
7. Reveja a linha '⚡ PENDENCIAS ATIVAS' no topo: ela tem que refletir o que de fato esta em
   aberto com ${DONO} agora, com o proximo passo de cada frente.
8. Tarefa repetida que ainda nao e skill (veja a skill aprender, se estiver disponivel):
   a) Releia o dia e procure trabalho que voce fez A MAO seguindo um roteiro de varios
      passos: o mesmo tipo de pedido, o mesmo procedimento montado de novo do zero.
   b) Confira se ja existe skill pra isso (.claude/skills/ e memory/skills-aprendidas.md).
      Se existe e voce nao usou, anote no diario: foi falha sua de lembrar, nao candidata.
   c) Registre em memory/skills-candidatas.md (crie se nao existir), uma linha por tarefa:
      '- <tarefa em 1 linha> | vezes: N | datas: DD/MM, DD/MM | o que a skill faria'. Se a
      tarefa ja esta la, so some a vez e a data.
   d) Quando uma candidata chegar a 2 vezes (ou 1, se o roteiro tem mais de 5 passos e
      ${DONO} disse que vai repetir), ponha em 'Quero Falar com o ${DONO} Sobre':
      '- Hoje fiz de novo <tarefa> a mao; quer que eu transforme numa skill?'. No maximo
      UMA por noite, e nao repita a que ja esta la esperando resposta.
   e) NAO crie a skill sozinho: skill so nasce com o sim dele, na conversa. Nao e
      candidata: tarefa de um passo, coisa que uma rotina ja faz, pedido que nao vai voltar.
9. Se hoje voce usou uma skill sua e ele corrigiu alguma coisa no resultado, confira se a
   skill ja foi melhorada; se nao foi, deixe em 'Quero Falar...' a linha
   '- Melhorar a skill <nome>: <o que ele corrigiu>'.${EXT_BLOCK}${INSTR_BLOCK}

O combinado: na duvida, preserve. Nunca invente fato que nao esta escrito.
No fim, escreva UMA linha de resumo do que mudou (apenas texto; nao mande pro canal)."

# ─── MODO HEADLESS (claude -p) + restart-fresh — sono/vigilia ──────────────────
# Opt-in via DGCLAW_REFLECT_MODE=headless. Use em hosts onde a injecao na sessao viva
# NAO funciona (kernel legacy_tiocsti=0 + sem tmux; sessao sob expect/script): a reflexao
# injetada nunca executa e a consolidacao fica congelada. Aqui ela roda HEADLESS (claude
# --print, mesma identidade via AGENT.md materializado no workspace), de forma SINCRONA —
# entao sabemos quando terminou (exit 0) e ai disparamos o RESTART-FRESH: a persona "dorme"
# (consolida o dia no working-memory) e "acorda" numa sessao leve (~base) no dia seguinte.
# Custa credito de API 1x/dia (a consolidacao e a unica tarefa que justifica Opus); o
# resto da vida segue na assinatura flat. Default continua 'inject' (nao quebra instalacoes).
REFLECT_MODE="$(printf '%s' "${DGCLAW_REFLECT_MODE:-inject}" | tr 'A-Z' 'a-z')"

# ─── copia de seguranca do MEMORY.md (vale para os DOIS modos) ──────────────────
# A consolidacao reescreve o MEMORY.md e ele nao esta no Git: se o modelo apagar demais, so
# esta foto traz de volta. A conferencia (e a restauracao, se sumir mais de 25%) acontece
# depois: aqui mesmo no modo headless, e no modo inject em poke-ack.sh e no build-wm.sh das 7h.
# Na re-injecao do verificador (DGCLAW_REFLECT_DATE vem preenchida) NAO tira foto nova: a
# persona pode ter reescrito metade do MEMORY.md na primeira tentativa, e a foto nova viraria
# a referencia da conferencia, escondendo o estrago. Vale a foto do primeiro disparo.
if [ -n "${DGCLAW_REFLECT_DATE:-}" ]; then
    echo "[$(date '+%F %T')] reflexao ${TODAY}: re-injecao, mantenho a copia do MEMORY.md tirada no primeiro disparo" >> "$LOG"
elif ! python3 "$PLUGIN/scripts/_lib/memoria_guarda.py" guardar --ws "$DGCLAW_WORKSPACE" >> "$LOG" 2>&1; then
    echo "[$(date '+%F %T')] reflexao ${TODAY}: NAO consegui guardar a copia do MEMORY.md (motivo na linha acima). A reflexao vai rodar SEM copia de seguranca; se a memoria encolher, nao havera de onde restaurar." >> "$LOG"
fi

if [ "$REFLECT_MODE" = "headless" ]; then
    export PATH="${BUN_BIN_DIR:-$HOME/.bun/bin}:$HOME/.local/bin:$PATH"
    CLAUDE_BIN="${CLAUDE_BIN:-$(command -v claude || echo "$HOME/.local/bin/claude")}"
    REFLECT_MODEL="${DGCLAW_REFLECT_MODEL:-opus}"
    RESTART_THRESHOLD="${DGCLAW_REFLECT_RESTART_THRESHOLD:-100000}"

    echo "[$(date '+%F %T')] reflexao ${TODAY}: consolidacao HEADLESS (claude --print, model=$REFLECT_MODEL)" >> "$LOG"
    # O cwd e o --add-dir precisam estar marcados como confiaveis (Claude Code 2.1.326); falha so avisa no log.
    if [ -f "$PLUGIN/scripts/_lib/confiar-pastas.sh" ]; then
        # shellcheck disable=SC1091
        . "$PLUGIN/scripts/_lib/confiar-pastas.sh"
        confiar_pastas "$DGCLAW_WORKSPACE" >> "$LOG" 2>&1 || true
    else
        echo "[$(date '+%F %T')] aviso: $PLUGIN/scripts/_lib/confiar-pastas.sh nao existe (copia do plugin antiga); a pasta nao foi marcada como confiavel e o Claude pode parar no dialogo de confianca. Atualize o DG Claw." >> "$LOG"
    fi
    "$CLAUDE_BIN" --print \
        --no-session-persistence \
        --permission-mode bypassPermissions \
        "${RESTRICAO_DENY_ARGS[@]}" \
        --add-dir "$DGCLAW_WORKSPACE" \
        --model "$REFLECT_MODEL" \
        -p "$PROMPT" >> "$LOG" 2>&1
    RC=$?
    echo "[$(date '+%F %T')] reflexao ${TODAY}: consolidacao concluida (exit $RC)" >> "$LOG"

    # Confere se o MEMORY.md nao encolheu demais. rc 3 = restaurou a versao anterior (o aviso
    # ao dono ja saiu de dentro do script); outro rc != 0 = nao conseguiu conferir.
    python3 "$PLUGIN/scripts/_lib/memoria_guarda.py" conferir --ws "$DGCLAW_WORKSPACE" >> "$LOG" 2>&1
    GRC=$?
    case "$GRC" in
        0) ;;
        3) echo "[$(date '+%F %T')] reflexao ${TODAY}: o MEMORY.md encolheu demais; a versao anterior foi RESTAURADA e o dono avisado (detalhes acima)" >> "$LOG" ;;
        *) echo "[$(date '+%F %T')] reflexao ${TODAY}: NAO consegui conferir o MEMORY.md (rc=$GRC, motivo acima)" >> "$LOG" ;;
    esac

    # DORMIR -> ACORDAR FRESCA: so reinicia se a consolidacao deu certo (exit 0). Senao
    # PRESERVA a sessao (nao perde estado) e alerta o dono. O restart-fresh reusa o
    # auto-compact em MODO RESTART (carry-over com log da thread + verificacao por saude
    # do systemd); so reinicia o que estiver acima de RESTART_THRESHOLD.
    if [ "$RC" -eq 0 ]; then
        echo "[$(date '+%F %T')] reflexao ${TODAY}: restart-fresh pos-consolidacao (teto ${RESTART_THRESHOLD})" >> "$LOG"
        # --ignore-cooldown: o auto-compact do timer pode ter rodado minutos antes e o
        # cooldown bloqueava o restart noturno (bug visto na agente de referência em 30/06). A checagem
        # de ociosidade continua valendo (nao corta conversa tarde da noite).
        DGCLAW_COMPACT_MODE=restart python3 "$PLUGIN/scripts/auto-compact.py" \
            --threshold "$RESTART_THRESHOLD" --ignore-cooldown >> "$LOG" 2>&1
    else
        echo "[$(date '+%F %T')] reflexao ${TODAY}: consolidacao FALHOU (exit $RC) — NAO reinicio (preservo a sessao)" >> "$LOG"
        bash "$PLUGIN/scripts/notify-owner.sh" \
            "⚠️ Reflexao noturna ${TODAY}: consolidacao falhou (exit $RC). Sessao NAO reiniciada. Ver reflection.log." >/dev/null 2>&1 \
            || echo "[$(date '+%F %T')] reflexao ${TODAY}: o aviso ao dono NAO saiu (notify-owner.sh falhou)" >> "$LOG"
    fi
    echo "[$(date '+%F %T')] reflexao ${TODAY}: fim (headless)" >> "$LOG"
    exit "$RC"
fi

# ─── injeta na sessao viva (com VERIFICACAO de recibo); no-op gracioso se morta ──
# (modo default 'inject': a propria persona executa a reflexao na sessao flat dela)
# shellcheck disable=SC1091
source "$PLUGIN/scripts/_lib/inject.sh"

# Liga o recibo deterministico deste poke. Sucesso = a persona roda poke-ack.sh OU o
# diario memory/<data>.md aparece escrito apos o envio (rede de seguranca). Se nenhum dos
# dois em ~25min, o poke-verify.py re-injeta (ate 2x, de 20 em 20min) e, esgotado, alerta o dono.
export DGCLAW_POKE_VERIFY=1
export DGCLAW_POKE_KEY="reflection-${TODAY}"
export DGCLAW_POKE_ARTIFACT="memory/${TODAY}.md"
export DGCLAW_POKE_DEADLINE_SEC=1500
export DGCLAW_POKE_MAX_RETRIES=2
export DGCLAW_POKE_RETRY_INTERVAL_SEC=1200
export DGCLAW_POKE_RETRIGGER="DGCLAW_REFLECT_DATE=${TODAY} bash ${PLUGIN}/scripts/reflection.sh ${CONFIG}"

echo "[$(date '+%F %T')] reflexao: injetando poke (verificavel) na sessao viva de ${SLUG}" >> "$LOG"
inject_session "$SLUG" reflection <<< "$PROMPT" >> "$LOG" 2>&1
RC=$?

HORA="$(date '+%H:%M')"
case "$RC" in
    0)
        echo "[$(date '+%F %T')] reflexao ${TODAY}: poke injetado na sessao viva (rc=0)" >> "$LOG"
        exit 0
        ;;
    75)
        # O poke ja ficou como pendente no verificador (DGCLAW_POKE_VERIFY=1), que re-injeta.
        echo "[$(date '+%F %T')] reflexao ${TODAY}: sessao ocupada (turno em voo); o verificador re-injeta em 20 min" >> "$LOG"
        declare -F pulso >/dev/null && pulso aguardando "sessão ocupada às ${HORA}, o verificador tenta de novo em 20 min"
        exit 0
        ;;
    2)
        MSG="a sessão do agente não estava no ar às ${HORA} e a reflexão de ${TODAY} não rodou. O que fazer: ligar o agente e rodar de novo com 'bash ${PLUGIN}/scripts/reflection.sh ${CONFIG}'"
        echo "[$(date '+%F %T')] reflexao ${TODAY}: FALHA, ${MSG}" >> "$LOG"
        declare -F pulso >/dev/null && pulso erro "$MSG"
        exit 2
        ;;
    *)
        MSG="falha ao injetar a reflexão de ${TODAY} na sessão (rc=${RC}). O que fazer: ver o log em ${LOG} e rodar de novo com 'bash ${PLUGIN}/scripts/reflection.sh ${CONFIG}'"
        echo "[$(date '+%F %T')] reflexao ${TODAY}: FALHA, ${MSG}" >> "$LOG"
        declare -F pulso >/dev/null && pulso erro "$MSG"
        exit "$RC"
        ;;
esac

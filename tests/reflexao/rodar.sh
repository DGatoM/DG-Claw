#!/usr/bin/env bash
# Testes do scripts/reflection.sh: a reflexao noturna pula o dia sem conversa com o dono e, na
# duvida, roda. Usa um workspace falso, um plugin falso (copia do _lib com um inject.sh que so
# registra a chamada) e transcripts .jsonl minimos no formato que o thread_log le. Nada de sessao,
# de rede ou de modelo.
set -uo pipefail

AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$AQUI/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

PASSOU=0
FALHOU=0
ok() { PASSOU=$((PASSOU + 1)); printf '  ok     %s\n' "$1"; }
nok() { FALHOU=$((FALHOU + 1)); printf '  FALHOU %s\n' "$1"; }
afirma() { local d="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$d"; else nok "$d"; fi; }
nega() { local d="$1"; shift; if "$@" >/dev/null 2>&1; then nok "$d"; else ok "$d"; fi; }

DIA="2026-11-12"

# Plugin falso: o _lib de verdade, menos o inject.sh.
PLUGIN="$TMP/plugin"
mkdir -p "$PLUGIN/scripts"
cp -r "$REPO/scripts/_lib" "$PLUGIN/scripts/_lib"
cat >"$PLUGIN/scripts/_lib/inject.sh" <<'SH'
is_session_alive() { return 0; }
inject_session() { cat >"$DGCLAW_TESTE_CHAMADAS.prompt"; printf 'inject_session %s %s\n' "$1" "$2" >>"$DGCLAW_TESTE_CHAMADAS"; return 0; }
SH

# novo_cenario [provedor]: workspace limpo, com config.sh. O provedor padrao e claude.
novo_cenario() {
    local provedor="${1-claude}"
    WS="$TMP/ws"
    SESSOES="$TMP/sessoes"
    CHAMADAS="$TMP/chamadas.log"
    rm -rf "$WS" "$SESSOES" "$CHAMADAS" "$CHAMADAS.prompt"
    mkdir -p "$WS/.dgclaw" "$SESSOES"
    : >"$CHAMADAS"
    {
        echo "export DGCLAW_WORKSPACE='$WS'"
        echo "export DGCLAW_SLUG='teste'"
        echo "export DGCLAW_PLUGIN_ROOT='$PLUGIN'"
        echo "export DGCLAW_TZ='America/Sao_Paulo'"
        echo "export DGCLAW_OWNER='Marta'"
        [ -n "$provedor" ] && echo "export DGCLAW_PROVEDOR='$provedor'"
    } >"$WS/.dgclaw/config.sh"
}

linha_dono() { # <hora UTC> <texto>
    printf '{"type":"user","timestamp":"%sT%s.000Z","message":{"content":"<dgchat from=\\"Marta\\" chat=\\"c_teste\\" msg=\\"m1\\" ts=\\"x\\">%s</dgchat>"}}\n' "$DIA" "$1" "$2"
}
linha_poke() { # <hora UTC>
    printf '{"type":"user","timestamp":"%sT%s.000Z","message":{"content":"leia /tmp/dgclaw-poke-teste-heartbeat-20261112-120000.txt e execute"}}\n' "$DIA" "$1"
}
linha_resposta() { # <hora UTC> <texto>
    printf '{"type":"assistant","timestamp":"%sT%s.000Z","message":{"content":[{"type":"tool_use","name":"mcp__dgchat__reply","input":{"text":"%s","chat":"c_teste"}}]}}\n' "$DIA" "$1" "$2"
}
# sessao <nome> <data do arquivo>: le as linhas do stdin e grava com a data de modificacao dada.
sessao() {
    cat >"$SESSOES/$1.jsonl"
    touch -d "$2" "$SESSOES/$1.jsonl"
}

# rodar [VAR=valor...]: roda a reflexao e deixa o codigo de saida em RC.
rodar() {
    RC=0
    env DGCLAW_SESSION_DIR="$SESSOES" DGCLAW_TESTE_CHAMADAS="$CHAMADAS" DGCLAW_REFLECT_DATE="$DIA" HOME="$TMP/casa" "$@" \
        bash "$REPO/scripts/reflection.sh" "$WS/.dgclaw/config.sh" >"$TMP/saida.txt" 2>&1 || RC=$?
}
log() { cat "$WS/.dgclaw/logs/reflection.log" 2>/dev/null; }
injetou() { grep -q '^inject_session teste reflection' "$CHAMADAS"; }
pulso_pulou() { cat "$WS"/.dgclaw/logs/pulso/*.jsonl 2>/dev/null | grep -q '"status":"ok".*reflexão pulada'; }

echo "dia sem nenhuma mensagem do dono: pula"
novo_cenario
{ linha_dono 12:00:00 "oi" | sed "s/$DIA/2026-11-10/"; } | sessao antiga "2026-11-10 12:00"
rodar env
afirma "sai com 0" test "$RC" -eq 0
nega "nao injeta" injetou
afirma "o log diz que pulou e como forcar" bash -c "grep -q 'PULADA, dia sem conversa com o dono' '$WS/.dgclaw/logs/reflection.log' && grep -q 'DGCLAW_REFLECT_SEMPRE=1' '$WS/.dgclaw/logs/reflection.log'"
afirma "o Pulso registra ok com o motivo" pulso_pulou
afirma "o dia fica anotado para o doctor" grep -qx "$DIA" "$WS/.dgclaw/logs/reflexoes-puladas.txt"

echo "so recado de cron e resposta do proprio agente: pula"
novo_cenario
{ linha_poke 12:00:00; linha_resposta 12:00:05 "rotina feita"; } | sessao hoje "$DIA 12:00"
rodar env
afirma "sai com 0" test "$RC" -eq 0
nega "nao injeta" injetou

echo "dia com mensagem do dono: reflete"
novo_cenario
{ linha_poke 11:00:00; linha_dono 12:00:00 "bom dia"; linha_resposta 12:00:05 "bom dia!"; } | sessao hoje "$DIA 12:01"
rodar env
afirma "sai com 0" test "$RC" -eq 0
afirma "injeta o prompt" injetou
afirma "o log conta a mensagem" bash -c "grep -q '1 mensagem(ns) do dono no dia' '$WS/.dgclaw/logs/reflection.log'"
nega "nao anota dia pulado" test -f "$WS/.dgclaw/logs/reflexoes-puladas.txt"

echo "mensagem do dono depois das 21h no fuso do agente (cai no dia seguinte em UTC): reflete"
novo_cenario
linha_dono 23:30:00 "boa noite" | sed "s/${DIA}T23/2026-11-13T01/" | sessao tarde "2026-11-13 01:31"
# 01:30 UTC do dia 13 = 22:30 do dia 12 em Sao Paulo
rodar env
afirma "injeta" injetou
afirma "contou a mensagem" bash -c "grep -q '1 mensagem(ns) do dono no dia' '$WS/.dgclaw/logs/reflection.log'"

echo "mensagem do dono em sessao antiga (nao esta entre as 5 mais recentes): reflete"
novo_cenario
linha_dono 12:00:00 "oi" | sessao a-dono "$DIA 12:00"
for i in 1 2 3 4 5 6; do linha_poke 13:0$i:00 | sessao "cron$i" "$DIA 13:0$i"; done
rodar env
afirma "injeta" injetou
afirma "contou a mensagem" bash -c "grep -q '1 mensagem(ns) do dono no dia' '$WS/.dgclaw/logs/reflection.log'"

echo "na duvida: reflete"
novo_cenario
rm -rf "$SESSOES"
rodar env
afirma "pasta de sessoes ausente: injeta" injetou
afirma "pasta ausente: o log explica" bash -c "grep -q 'nao existe' '$WS/.dgclaw/logs/reflection.log' || grep -q 'incerta' '$WS/.dgclaw/logs/reflection.log'"

# plugin com o thread_log quebrado: o Python falha e o script nao pode concluir que o dia foi parado
mkdir -p "$TMP/plugin-quebrado/scripts"
cp -r "$PLUGIN/scripts/_lib" "$TMP/plugin-quebrado/scripts/_lib"
echo 'raise RuntimeError("thread_log quebrado de proposito")' >"$TMP/plugin-quebrado/scripts/_lib/thread_log.py"
novo_cenario
sed -i "s|DGCLAW_PLUGIN_ROOT='$PLUGIN'|DGCLAW_PLUGIN_ROOT='$TMP/plugin-quebrado'|" "$WS/.dgclaw/config.sh"
cp "$PLUGIN/scripts/_lib/inject.sh" "$TMP/plugin-quebrado/scripts/_lib/inject.sh"
: >"$SESSOES/vazia.jsonl"
rodar env
afirma "Python quebrado: sai com 0" test "$RC" -eq 0
afirma "Python quebrado: injeta" injetou
afirma "Python quebrado: o log explica" bash -c "grep -q 'a leitura das conversas falhou' '$WS/.dgclaw/logs/reflection.log'"

novo_cenario codex
rodar env
afirma "provedor codex: injeta" injetou
afirma "provedor codex: o log explica" bash -c "grep -q \"provedor 'codex'\" '$WS/.dgclaw/logs/reflection.log'"

novo_cenario ""
rodar env
afirma "config sem DGCLAW_PROVEDOR: injeta" injetou

echo "leitura com falha conta como duvida: reflete"
novo_cenario
mkdir "$SESSOES/ilegivel.jsonl"   # abrir um diretorio falha igual a falta de permissao, mesmo como root
touch -d "$DIA 12:00" "$SESSOES/ilegivel.jsonl"
rodar env
afirma "arquivo ilegivel: injeta" injetou
afirma "arquivo ilegivel: o log diz o motivo" bash -c "grep -q 'nao consegui abrir ilegivel.jsonl' '$WS/.dgclaw/logs/reflection.log'"

novo_cenario
{ linha_poke 11:00:00; echo '{"type":"user","timest'; linha_resposta 12:00:05 "oi"; } | sessao quebrada "$DIA 12:00"
rodar env
afirma "linha JSON quebrada no meio: injeta" injetou
afirma "linha quebrada: o log diz o motivo" bash -c "grep -q 'nao e JSON valido' '$WS/.dgclaw/logs/reflection.log'"
nega "linha quebrada: nao anota dia pulado" test -f "$WS/.dgclaw/logs/reflexoes-puladas.txt"

novo_cenario
{ linha_poke 11:00:00; printf '{"type":"user","timest'; } | sessao em-escrita "$DIA 12:00"
rodar env
afirma "ultima linha sem quebra (escrita em andamento) nao impede o pulo" bash -c "! grep -q '^inject_session' '$CHAMADAS'"

novo_cenario
echo x >"$TMP/nao-e-pasta"
rodar env DGCLAW_SESSION_DIR="$TMP/nao-e-pasta"
afirma "pasta de sessoes que nao pode ser listada: injeta" injetou
afirma "pasta nao listavel: o log explica" bash -c "grep -q 'duvida\|nao existe\|incerta' '$WS/.dgclaw/logs/reflection.log'"

# scandir que falha com PermissionError. As rotinas rodam com `python3 -I`, que ignora PYTHONPATH e
# sitecustomize; por isso a falha e simulada no thread_log.py do plugin falso (que o script importa
# antes de listar), so neste caso, e o original volta logo depois.
novo_cenario
: >"$SESSOES/a.jsonl"
cp "$PLUGIN/scripts/_lib/thread_log.py" "$TMP/thread_log.py.orig"
cat >>"$PLUGIN/scripts/_lib/thread_log.py" <<'PY'

import os as _os_teste
_orig_scandir_teste = _os_teste.scandir
def _scandir_teste(p="."):
    if "sessoes" in str(p):
        raise PermissionError(13, "Permission denied", str(p))
    return _orig_scandir_teste(p)
_os_teste.scandir = _scandir_teste
PY
rodar
cp "$TMP/thread_log.py.orig" "$PLUGIN/scripts/_lib/thread_log.py"
afirma "listagem com PermissionError: injeta" injetou
afirma "listagem com PermissionError: o log explica" bash -c "grep -q 'nao consegui listar' '$WS/.dgclaw/logs/reflection.log'"
nega "listagem com PermissionError: nao anota dia pulado" test -f "$WS/.dgclaw/logs/reflexoes-puladas.txt"

echo "memoria de trabalho com \"\"\" e codigo: nada executa, e o texto chega inteiro na busca"
novo_cenario
IDX="$TMP/idx"
rm -rf "$IDX"
mkdir -p "$IDX"
: >"$IDX/chunks.db"
cat >"$IDX/memory_search.py" <<'PY'
import json, sys
d = json.load(sys.stdin)
open(sys.argv[0] + ".recebido", "w").write(d["input"])
print(json.dumps({"recall": ""}))
PY
MARCA="$TMP/EXECUTOU"
rm -f "$MARCA"
# shellcheck disable=SC2016 # O teste precisa preservar o texto literal.
printf 'nota normal\n""" + str(__import__("os").system("touch %s")) + """\nfim ${HOME} $(touch %s.sub) `touch %s.crase`\n' "$MARCA" "$MARCA" "$MARCA" >"$WS/working-memory.md"
{ linha_dono 12:00:00 "bom dia"; linha_resposta 12:00:05 "bom dia!"; } | sessao hoje "$DIA 12:01"
rodar env DGCLAW_MEMORY_INDEX_DIR="$IDX"
afirma "sai com 0" test "$RC" -eq 0
nega "o codigo escondido na memoria nao executou" test -e "$MARCA"
nega "a substituicao de comando nao executou" test -e "$MARCA.sub"
nega "a crase nao executou" test -e "$MARCA.crase"
afirma "a busca recebeu o texto literal, com as aspas triplas" grep -qF '""" + str(__import__' "$IDX/memory_search.py.recebido"
# shellcheck disable=SC2016 # O teste precisa preservar o texto literal.
afirma "a busca recebeu o dollar-HOME sem expandir" grep -qF '${HOME}' "$IDX/memory_search.py.recebido"

echo "revisao do aprendizado: filtro em codigo, modelo so com novidade"
mkdir -p "$PLUGIN/scripts/memory_index" "$TMP/bin"
cp "$REPO/scripts/memory_index/revisar_aprendizado.py" "$REPO/scripts/memory_index/conversas_fts.py" "$PLUGIN/scripts/memory_index/"
cat >"$TMP/bin/claude" <<'SH'
#!/bin/bash
printf '%s\n' "$*" >>"$DGCLAW_TESTE_CHAMADAS.modelo"
cat >"$DGCLAW_TESTE_CHAMADAS.entrada"
[ -z "${MODELO_FALHA:-}" ] || exit 1
echo "${MODELO_RESPOSTA:-Falta virar regra: sem tabela.}"
SH
chmod +x "$TMP/bin/claude"
DOMINGO="2026-11-15"   # 3o domingo
PRIMEIRO="2026-11-01"  # 1o domingo
SEGUNDA="2026-11-16"
# o runner de mentira: GET /api/agents/teste responde o que estiver em $TMP/runner.json
cat >"$TMP/runner.py" <<'PY'
import http.server, sys
from pathlib import Path
base = Path(sys.argv[1])
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass
    def do_GET(self):
        corpo = (base / "runner.json").read_bytes() if self.path == "/api/agents/teste" else b""
        self.send_response(200 if corpo else 404)
        self.end_headers()
        self.wfile.write(corpo)
s = http.server.HTTPServer(("127.0.0.1", 0), H)
(base / "porta").write_text(str(s.server_address[1]))
s.serve_forever()
PY
python3 "$TMP/runner.py" "$TMP" &
RUNNER_PID=$!
trap 'kill "$RUNNER_PID" 2>/dev/null; rm -rf "$TMP"' EXIT
for _ in $(seq 50); do [ -s "$TMP/porta" ] && break; sleep 0.1; done
runner_diz() { # <provedor em uso; vazio = ainda nao subiu> [codexHome]
    local uso="null"
    [ -z "$1" ] || uso="{\"provedor\":\"$1\",\"auth\":\"assinatura\"}"
    printf '{"success":true,"data":{"status":"idle","emUso":%s,"codexHome":%s}}' "$uso" "${2:+\"$2\"}${2:-null}" >"$TMP/runner.json"
}
chamadas_modelo() { wc -l <"$CHAMADAS.modelo" 2>/dev/null || echo 0; }
chamou() { [ -s "$CHAMADAS.modelo" ]; }
prompt_tem() { grep -qF -- "$1" "$CHAMADAS.prompt"; }
anotou() { [ -s "$WS/.dgclaw/revisar-achado.json" ]; }
# semana [provedor]: workspace com uma correcao de ontem para revisar
semana() { # [provedor do config.sh e do runner]
    novo_cenario "${1-claude}"
    rm -rf "$TMP/casa/.codex"
    rm -f "$CHAMADAS.modelo" "$CHAMADAS.entrada" "$CHAMADAS.prompt"
    printf '## Quero Falar com o Marta Sobre\n' >"$WS/working-memory.md"
    local ontem
    ontem="$(date -u -d '1 day ago' '+%Y-%m-%dT%H:%M:%S.000Z')"
    printf '{"type":"user","timestamp":"%s","message":{"content":"<dgchat from=\\"Marta\\" chat=\\"c\\" msg=\\"1\\" ts=\\"x\\">nunca mais mande tabela</dgchat>"}}\n' \
        "$ontem" >"$SESSOES/r.jsonl"
    # a correcao do lado do Codex e outra, para provar que cada motor so ve a dele
    mkdir -p "$TMP/casa/.codex/sessions/2026/11/01"
    {
        printf '{"type":"session_meta","payload":{"cwd":"%s"}}\n' "$WS"
        printf '{"timestamp":"%s","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"<dgchat from=\\"Marta\\" chat=\\"c\\" msg=\\"1\\" ts=\\"x\\">nunca use o azul</dgchat>"}]}}\n' "$ontem"
    } >"$TMP/casa/.codex/sessions/2026/11/01/rollout-2026-11-01T10-00-00-a.jsonl"
    runner_diz "${1-claude}"
}
revisa() { # <data> [VAR=valor...]
    local data="$1"; shift
    rodar env -u CODEX_HOME -u RUNNER_TOKEN_FILE DGCLAW_INJECT_MODE=bunker DGCLAW_BUNKER_CARD=teste \
        DGCLAW_BUNKER_URL="http://127.0.0.1:$(cat "$TMP/porta")" \
        DGCLAW_REFLECT_DATE="$data" DGCLAW_REFLECT_SEMPRE=1 CLAUDE_BIN="$TMP/bin/claude" "$@"
}

semana
revisa "$DOMINGO"
afirma "domingo: chama o modelo uma vez" test "$(chamadas_modelo)" -eq 1
afirma "modelo barato por padrao, sem ferramenta" grep -q -- '--model haiku .*--tools ' "$CHAMADAS.modelo"
afirma "a correcao vai no material" grep -q 'nunca mais mande tabela' "$CHAMADAS.entrada"
afirma "o achado vai para o arquivo proprio" anotou
nega "a working-memory nao e tocada" grep -q 'Revisar o que aprendi' "$WS/working-memory.md"
nega "o motor Claude nao le o rollout do Codex" grep -q 'use o azul' "$CHAMADAS.entrada"
afirma "o lote da rodada foi concluido" python3 -c 'import json,sys; sys.exit(bool(json.load(open(sys.argv[1])).get("lotes")))' "$WS/.dgclaw/revisar-aprendizado.json"
afirma "e a marca avancou" grep -q '"correcoes"' "$WS/.dgclaw/revisar-aprendizado.json"
nega "no Claude o passo nao entra na sessao viva" prompt_tem "Reveja o que voce aprendeu"
rm -f "$WS/.dgclaw/revisar-achado.json"
revisa "$DOMINGO"
afirma "segunda rodada sem novidade: nao chama o modelo" test "$(chamadas_modelo)" -eq 1
afirma "e o log explica" grep -q 'nada novo para revisar' "$WS/.dgclaw/logs/reflection.log"

semana
revisa "$DOMINGO" MODELO_FALHA=1
nega "modelo falhou: nada anotado" anotou
afirma "modelo falhou: o log explica" grep -q 'a marca nao avanca' "$WS/.dgclaw/logs/reflection.log"
rm -f "$CHAMADAS.entrada"
revisa "$DOMINGO" DGCLAW_REVISAR_MODELO=sonnet
afirma "depois da falha o mesmo material volta" grep -q 'nunca mais mande tabela' "$CHAMADAS.entrada"
afirma "o modelo pode ser trocado" grep -q -- '--model sonnet ' "$CHAMADAS.modelo"

semana
revisa "$DOMINGO" MODELO_RESPOSTA=Nada.
nega "resposta NADA: nada anotado" anotou
revisa "$DOMINGO"
afirma "resposta NADA conclui a revisao" test "$(chamadas_modelo)" -eq 1

semana
revisa "$SEGUNDA"
nega "semanal: segunda nao revisa" chamou
semana
revisa "$DOMINGO" DGCLAW_REVISAR_FREQUENCIA=mensal
nega "mensal: 3o domingo nao revisa" chamou
revisa "$PRIMEIRO" DGCLAW_REVISAR_FREQUENCIA=mensal
afirma "mensal: 1o domingo revisa" chamou
semana
revisa "$DOMINGO" DGCLAW_REVISAR_FREQUENCIA=desligado
nega "desligado: nao revisa" chamou
semana
python3 "$PLUGIN/scripts/memory_index/revisar_aprendizado.py" --workspace "$WS" frequencia desligado >/dev/null
revisa "$DOMINGO"
nega "frequencia guardada pelo comando: desligado nao revisa" chamou
revisa "$DOMINGO" DGCLAW_REVISAR_FREQUENCIA=semanal
afirma "a variavel vale mais que a guardada" chamou
for caso in "" gemini fora; do
    semana
    if [ "$caso" = "fora" ]; then rm -f "$TMP/runner.json"; else runner_diz "$caso"; fi
    revisa "$DOMINGO"
    nega "provedor '${caso:-ainda nao subiu}': nenhum modelo chamado" chamou
    nega "provedor '${caso:-ainda nao subiu}': nenhum passo 10" prompt_tem "Reveja o que voce aprendeu"
    nega "provedor '${caso:-ainda nao subiu}': nenhum material montado" test -e "$WS/.dgclaw/revisar-aprendizado.json"
    afirma "provedor '${caso:-ainda nao subiu}': o log diz que adiou" grep -q 'adiada: nao sei qual provedor' "$WS/.dgclaw/logs/reflection.log"
done
semana
runner_diz codex
revisa "$DOMINGO"
nega "dono trocou para o Codex e o config diz claude: nada vai ao Claude" chamou
afirma "e vira o passo 10 do Codex" prompt_tem "material --so-novidade --motor codex"
semana codex
runner_diz claude
revisa "$DOMINGO"
afirma "dono trocou para o Claude e o config diz codex: chamada curta" chamou
semana codex
revisa "$DOMINGO" DGCLAW_REFLECT_MODE=headless </dev/null
nega "headless com sessao no Codex: registro do Codex nao entra no claude --print" grep -qE 'use o azul|Reveja o que voce aprendeu|--model haiku' "$CHAMADAS.modelo"
afirma "headless: o log diz que adiou" grep -q 'reflexao headless roda no Claude' "$WS/.dgclaw/logs/reflection.log"
semana
revisa "$DOMINGO" DGCLAW_REVISAR_FREQUENCIA=marcador-secreto
afirma "valor invalido: usa o semanal" chamou
afirma "valor invalido: avisa no log" grep -q 'a frequencia guardada .* nao vale' "$WS/.dgclaw/logs/reflection.log"
nega "valor invalido: o valor nao vai para o log" grep -q marcador-secreto "$WS/.dgclaw/logs/reflection.log"

semana
rodar env -u CODEX_HOME DGCLAW_INJECT_MODE=bunker DGCLAW_BUNKER_CARD=teste DGCLAW_BUNKER_URL="http://127.0.0.1:$(cat "$TMP/porta")" \
    DGCLAW_REFLECT_DATE="$DOMINGO" CLAUDE_BIN="$TMP/bin/claude"
afirma "domingo sem conversa no dia: a revisao roda mesmo assim" chamou
nega "e a sessao nao e acordada" injetou

semana codex
revisa "$DOMINGO"
nega "codex: sem chamada separada" chamou
afirma "codex: vira o passo 10" prompt_tem "10. Reveja o que voce aprendeu"
afirma "codex: pede para concluir" prompt_tem "concluir <lote>"
afirma "codex: o achado vai por stdin, com delimitador entre aspas" prompt_tem "anotar <lote> <<'ACHADO'"
afirma "codex: nao manda escrever na working-memory" prompt_tem "Nao escreva o achado na working-memory"
CMD="$(sed -n "s/^10\. Reveja.* Rode: //p" "$CHAMADAS.prompt")"
env -u CODEX_HOME HOME="$TMP/casa" DGCLAW_SESSION_DIR="$SESSOES" bash -c "$CMD" >"$TMP/material.txt" 2>&1
afirma "codex: o comando do passo 10 roda e traz a fala do Codex" grep -q 'use o azul' "$TMP/material.txt"
nega "codex: e nao a do Claude" grep -q 'mande tabela' "$TMP/material.txt"
afirma "codex: o passo 10 nao ganha permissao em Quero Falar" prompt_tem "exceto os passos 8 e 9)"
nega "codex: a conversa nao entra no prompt" prompt_tem "nunca mais mande tabela"
mkdir -p "$WS/.dgclaw/ext/demo/hooks"
echo "passo da extensao" >"$WS/.dgclaw/ext/demo/hooks/reflection.md"
revisa "$DOMINGO"
afirma "codex com extensao: a extensao vira o 11" prompt_tem "11. passo da extensao"
revisa "$SEGUNDA"
afirma "segunda: a extensao continua no 10" prompt_tem "10. passo da extensao"
afirma "segunda: Quero Falar so nos passos 8 e 9" prompt_tem "exceto os passos 8 e 9)"

semana codex
runner_diz codex
rodar env -u CODEX_HOME DGCLAW_INJECT_MODE=bunker DGCLAW_BUNKER_CARD=teste DGCLAW_BUNKER_URL="http://127.0.0.1:$(cat "$TMP/porta")" DGCLAW_REFLECT_DATE="$DOMINGO"
afirma "revisao na sessao segura o pulo do dia sem conversa" injetou

semana
rm -f "$PLUGIN/scripts/memory_index/revisar_aprendizado.py"
revisa "$DOMINGO"
nega "plugin antigo: nao chama o modelo" chamou
afirma "plugin antigo: o log explica" grep -q 'copia do plugin antiga' "$WS/.dgclaw/logs/reflection.log"

echo "DGCLAW_REFLECT_SEMPRE=1 forca"
novo_cenario
: >"$SESSOES/vazia.jsonl"
rodar env DGCLAW_REFLECT_SEMPRE=1
afirma "injeta mesmo sem conversa" injetou
afirma "o log diz que foi forcado" bash -c "grep -q 'DGCLAW_REFLECT_SEMPRE=1, reflito' '$WS/.dgclaw/logs/reflection.log'"

printf '\n%s verificacoes, %s falharam.\n' "$((PASSOU + FALHOU))" "$FALHOU"
[ "$FALHOU" -eq 0 ]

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
inject_session() { if [ -n "${DGCLAW_TESTE_PROMPT:-}" ]; then cat >"$DGCLAW_TESTE_PROMPT"; else cat >/dev/null; fi; printf 'inject_session %s %s\n' "$1" "$2" >>"$DGCLAW_TESTE_CHAMADAS"; return 0; }
SH

# novo_cenario [provedor]: workspace limpo, com config.sh. O provedor padrao e claude.
novo_cenario() {
    local provedor="${1-claude}"
    WS="$TMP/ws"
    SESSOES="$TMP/sessoes"
    CHAMADAS="$TMP/chamadas.log"
    rm -rf "$WS" "$SESSOES" "$CHAMADAS"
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
printf 'nota normal\n""" + str(__import__("os").system("touch %s")) + """\nfim ${HOME} $(touch %s.sub) `touch %s.crase`\n' "$MARCA" "$MARCA" "$MARCA" >"$WS/working-memory.md"
{ linha_dono 12:00:00 "bom dia"; linha_resposta 12:00:05 "bom dia!"; } | sessao hoje "$DIA 12:01"
rodar env DGCLAW_MEMORY_INDEX_DIR="$IDX"
afirma "sai com 0" test "$RC" -eq 0
nega "o codigo escondido na memoria nao executou" test -e "$MARCA"
nega "a substituicao de comando nao executou" test -e "$MARCA.sub"
nega "a crase nao executou" test -e "$MARCA.crase"
afirma "a busca recebeu o texto literal, com as aspas triplas" grep -qF '""" + str(__import__' "$IDX/memory_search.py.recebido"
afirma "a busca recebeu o dollar-HOME sem expandir" grep -qF '${HOME}' "$IDX/memory_search.py.recebido"

echo "DGCLAW_REFLECT_SEMPRE=1 forca"
novo_cenario
: >"$SESSOES/vazia.jsonl"
rodar env DGCLAW_REFLECT_SEMPRE=1
afirma "injeta mesmo sem conversa" injetou
afirma "o log diz que foi forcado" bash -c "grep -q 'DGCLAW_REFLECT_SEMPRE=1, reflito' '$WS/.dgclaw/logs/reflection.log'"

echo "manutencao das instrucoes: abaixo do teto nao entra bloco e nao ha copia"
novo_cenario
printf 'instrucoes curtas\n' >"$WS/CLAUDE.md"; printf 'memoria curta\n' >"$WS/MEMORY.md"; printf 'identidade curta\n' >"$WS/AGENT.md"
PROMPT_ARQ="$TMP/prompt.txt"; rm -f "$PROMPT_ARQ"
rodar env DGCLAW_REFLECT_SEMPRE=1 DGCLAW_TESTE_PROMPT="$PROMPT_ARQ"
afirma "injeta" injetou
afirma "o log registra os tamanhos e o total toda noite" bash -c "grep -qE 'instrucoes: CLAUDE.md=[0-9]+ MEMORY.md=[0-9]+ AGENT.md=[0-9]+ total=[0-9]+ bytes \\(teto 30000\\)' '$WS/.dgclaw/logs/reflection.log'"
nega "o prompt nao traz o bloco de manutencao" grep -q 'Manutencao das instrucoes' "$PROMPT_ARQ"
nega "nao cria a pasta de copias" test -e "$WS/.dgclaw/backup-instrucoes"

echo "manutencao das instrucoes: acima do teto entra o bloco e a copia e criada"
novo_cenario
head -c 2000 /dev/zero | tr '\0' 'a' >"$WS/CLAUDE.md"; echo >>"$WS/CLAUDE.md"
head -c 800 /dev/zero | tr '\0' 'b' >"$WS/MEMORY.md"
printf 'identidade\n' >"$WS/AGENT.md"
printf 'espelho codex\n' >"$WS/AGENTS.md"
printf 'working memory gerada\n' >"$WS/working-memory.md"
rodar env DGCLAW_REFLECT_SEMPRE=1 DGCLAW_INSTRUCOES_TETO_BYTES=1000 DGCLAW_TESTE_PROMPT="$PROMPT_ARQ"
afirma "sai com 0" test "$RC" -eq 0
afirma "o prompt traz o bloco" grep -q '## Manutencao das instrucoes' "$PROMPT_ARQ"
afirma "o bloco manda ler a doc de manutencao com cat" grep -qF 'cat /opt/dgclaw/app/docs/MANUTENCAO-DAS-INSTRUCOES.md' "$PROMPT_ARQ"
afirma "o bloco pede a linha do diario" grep -qF 'Instrucoes:' "$PROMPT_ARQ"
BKP="$(find "$WS/.dgclaw/backup-instrucoes" -mindepth 1 -maxdepth 1 -type d -name "${DIA}-??????" 2>/dev/null | head -1)"
afirma "a pasta de copia tem o nome AAAA-MM-DD-HHMMSS" test -n "$BKP"
afirma "o prompt cita a pasta da copia" grep -qF "$BKP" "$PROMPT_ARQ"
afirma "a pasta de copias e a datada ficam em 700" bash -c "[ \"\$(stat -c %a '$WS/.dgclaw/backup-instrucoes')\" = 700 ] && [ \"\$(stat -c %a '$BKP')\" = 700 ]"
for f in CLAUDE.md AGENTS.md MEMORY.md AGENT.md working-memory.md; do
    afirma "copia de $f identica ao original" cmp -s "$WS/$f" "$BKP/$f"
done
afirma "o bloco cabe em 600 caracteres" bash -c "[ \"\$(sed -n '/^## Manutencao das instrucoes/,/^O combinado/p' '$PROMPT_ARQ' | sed '\$d' | sed '\$d' | wc -m)\" -le 600 ]"
afirma "os originais continuam la" test -s "$WS/CLAUDE.md" -a -s "$WS/MEMORY.md"

echo "manutencao das instrucoes: na re-injecao do mesmo dia vale a copia do primeiro disparo"
n_antes="$(find "$WS/.dgclaw/backup-instrucoes" -mindepth 1 -maxdepth 1 -type d | wc -l)"
rodar env DGCLAW_REFLECT_SEMPRE=1 DGCLAW_INSTRUCOES_TETO_BYTES=1000 DGCLAW_TESTE_PROMPT="$PROMPT_ARQ"
afirma "nao cria outra pasta" test "$(find "$WS/.dgclaw/backup-instrucoes" -mindepth 1 -maxdepth 1 -type d | wc -l)" = "$n_antes"
afirma "o bloco aparece de novo" grep -q '## Manutencao das instrucoes' "$PROMPT_ARQ"

echo "manutencao das instrucoes: o Codex mede o AGENTS.md, nao o CLAUDE.md"
novo_cenario codex
head -c 2000 /dev/zero | tr '\0' 'a' >"$WS/CLAUDE.md"
printf 'curto\n' >"$WS/AGENTS.md"
rodar env DGCLAW_REFLECT_SEMPRE=1 DGCLAW_INSTRUCOES_TETO_BYTES=1000 DGCLAW_TESTE_PROMPT="$PROMPT_ARQ"
afirma "o log lista o AGENTS.md" bash -c "grep -q 'instrucoes: AGENTS.md=6 MEMORY.md=0 AGENT.md=0 total=6' '$WS/.dgclaw/logs/reflection.log'"
nega "CLAUDE.md grande nao dispara o bloco no Codex" grep -q 'Manutencao das instrucoes' "$PROMPT_ARQ"

echo "manutencao das instrucoes: as 14 copias mais novas ficam, so as pastas com nome de data saem"
novo_cenario
head -c 2000 /dev/zero | tr '\0' 'a' >"$WS/CLAUDE.md"
mkdir -p "$WS/.dgclaw/backup-instrucoes/minha-pasta"
echo "do dono" >"$WS/.dgclaw/backup-instrucoes/minha-pasta/nota.txt"
echo "arquivo solto" >"$WS/.dgclaw/backup-instrucoes/2026-01-01-000000.txt"
for d in $(seq 1 16); do mkdir -p "$WS/.dgclaw/backup-instrucoes/2026-10-$(printf '%02d' "$d")-120000"; touch "$WS/.dgclaw/backup-instrucoes/2026-10-$(printf '%02d' "$d")-120000/.completo"; done
mkdir -p "$WS/.dgclaw/backup-instrucoes/2026-09-01-120000"   # nome de data, mas sem .completo: a rotacao nao toca
mkdir -p "$WS/.dgclaw/backup-instrucoes/.tmp-velho" "$WS/.dgclaw/backup-instrucoes/.tmp-novo"
touch -d '3 days ago' "$WS/.dgclaw/backup-instrucoes/.tmp-velho"
rodar env DGCLAW_REFLECT_SEMPRE=1 DGCLAW_INSTRUCOES_TETO_BYTES=1000 DGCLAW_TESTE_PROMPT="$PROMPT_ARQ"
afirma "ficam 14 pastas completas com nome de data" test "$(find "$WS/.dgclaw/backup-instrucoes" -mindepth 2 -maxdepth 2 -name .completo -path "*/????-??-??-??????/.completo" | wc -l)" = 14
afirma "a pasta datada sem .completo nao foi apagada" test -d "$WS/.dgclaw/backup-instrucoes/2026-09-01-120000"
nega "resto .tmp com mais de 1 dia saiu" test -e "$WS/.dgclaw/backup-instrucoes/.tmp-velho"
afirma "resto .tmp recente ficou" test -d "$WS/.dgclaw/backup-instrucoes/.tmp-novo"
nega "a mais antiga saiu" test -d "$WS/.dgclaw/backup-instrucoes/2026-10-01-120000"
afirma "a copia de hoje ficou" test -d "$(find "$WS/.dgclaw/backup-instrucoes" -mindepth 1 -maxdepth 1 -type d -name "${DIA}-??????" | head -1)"
afirma "a pasta que nao tem nome de data nao foi tocada" test -f "$WS/.dgclaw/backup-instrucoes/minha-pasta/nota.txt"
afirma "o arquivo solto nao foi tocado" test -f "$WS/.dgclaw/backup-instrucoes/2026-01-01-000000.txt"

echo "manutencao das instrucoes: a copia nasce completa (marcador .completo, sem sobra de .tmp)"
novo_cenario
head -c 2000 /dev/zero | tr '\0' 'a' >"$WS/CLAUDE.md"
rodar env DGCLAW_REFLECT_SEMPRE=1 DGCLAW_INSTRUCOES_TETO_BYTES=1000 DGCLAW_TESTE_PROMPT="$PROMPT_ARQ"
BKP="$(find "$WS/.dgclaw/backup-instrucoes" -mindepth 1 -maxdepth 1 -type d -name "${DIA}-??????" 2>/dev/null | head -1)"
afirma "a pasta datada tem o .completo" test -f "$BKP/.completo"
nega "nao sobra .tmp" bash -c "ls -d '$WS'/.dgclaw/backup-instrucoes/.tmp-* 2>/dev/null | grep -q ."

echo "manutencao das instrucoes: pasta datada parcial (sem .completo) nao autoriza a reorganizacao"
novo_cenario
head -c 2000 /dev/zero | tr '\0' 'a' >"$WS/CLAUDE.md"
PARCIAL="$WS/.dgclaw/backup-instrucoes/${DIA}-010101"
mkdir -p "$PARCIAL"; printf 'pela metade\n' >"$PARCIAL/CLAUDE.md"
rodar env DGCLAW_REFLECT_SEMPRE=1 DGCLAW_INSTRUCOES_TETO_BYTES=1000 DGCLAW_TESTE_PROMPT="$PROMPT_ARQ"
nega "o prompt nao cita a pasta parcial" grep -qF "$PARCIAL" "$PROMPT_ARQ"
afirma "faz uma copia nova e completa" bash -c "ls '$WS'/.dgclaw/backup-instrucoes/${DIA}-??????/.completo | grep -v '010101' | grep -q ."
afirma "a pasta parcial nao foi tocada" test -f "$PARCIAL/CLAUDE.md"

echo "manutencao das instrucoes: link simbolico em backup-instrucoes e recusado"
novo_cenario
head -c 2000 /dev/zero | tr '\0' 'a' >"$WS/CLAUDE.md"
mkdir -p "$TMP/alvo-do-link"
ln -s "$TMP/alvo-do-link" "$WS/.dgclaw/backup-instrucoes"
rm -f "$PROMPT_ARQ"
rodar env DGCLAW_REFLECT_SEMPRE=1 DGCLAW_INSTRUCOES_TETO_BYTES=1000 DGCLAW_TESTE_PROMPT="$PROMPT_ARQ"
afirma "a reflexao segue (sai com 0)" test "$RC" -eq 0
nega "nada foi copiado para o destino do link" bash -c "ls -A '$TMP/alvo-do-link' | grep -q ."
nega "o prompt nao pede a reorganizacao" grep -q 'Manutencao das instrucoes' "$PROMPT_ARQ"
afirma "o log diz o motivo e o que fazer" bash -c "grep -q 'link simbolico e eu nao sigo link' '$WS/.dgclaw/logs/reflection.log'"
rm -f "$WS/.dgclaw/backup-instrucoes"

echo "manutencao das instrucoes: arquivo de instrucoes que e link nao tem copia e nao pede reorganizacao"
novo_cenario
head -c 2000 /dev/zero | tr '\0' 'a' >"$WS/CLAUDE.md"
printf 'personalizado\n' >"$TMP/alvo-agents.md"
ln -s "$TMP/alvo-agents.md" "$WS/AGENTS.md"
rm -f "$PROMPT_ARQ"
rodar env DGCLAW_REFLECT_SEMPRE=1 DGCLAW_INSTRUCOES_TETO_BYTES=1000 DGCLAW_TESTE_PROMPT="$PROMPT_ARQ"
afirma "a reflexao segue (sai com 0)" test "$RC" -eq 0
nega "nao cria copia" test -e "$WS/.dgclaw/backup-instrucoes"
nega "o prompt nao pede a reorganizacao" grep -q 'Manutencao das instrucoes' "$PROMPT_ARQ"
afirma "o log diz qual arquivo e o que fazer" bash -c "grep -q 'AGENTS.md e um link simbolico e eu nao sigo link' '$WS/.dgclaw/logs/reflection.log' && grep -q 'trocar o link por um arquivo de verdade' '$WS/.dgclaw/logs/reflection.log'"
rm -f "$WS/AGENTS.md"

echo "manutencao das instrucoes: o manifesto da copia manda na re-injecao e no pedido"
novo_cenario
head -c 2000 /dev/zero | tr '\0' 'a' >"$WS/CLAUDE.md"; printf 'identidade\n' >"$WS/AGENT.md"
rodar env DGCLAW_REFLECT_SEMPRE=1 DGCLAW_INSTRUCOES_TETO_BYTES=1000 DGCLAW_TESTE_PROMPT="$PROMPT_ARQ"
BKP="$(find "$WS/.dgclaw/backup-instrucoes" -mindepth 1 -maxdepth 1 -type d -name "${DIA}-??????" 2>/dev/null | head -1)"
afirma "o manifesto lista os arquivos copiados com o tamanho" bash -c "[ \"\$(cut -f1 '$BKP/.manifesto' | paste -sd, -)\" = 'CLAUDE.md,AGENT.md' ] && [ \"\$(sed -n 1p '$BKP/.manifesto' | cut -f2)\" = 2000 ]"
afirma "o pedido cita so o CLAUDE.md, nao o MEMORY.md nem o AGENT.md" grep -qF 'SOMENTE CLAUDE.md; nao edite MEMORY.md nem AGENT.md.' "$PROMPT_ARQ"
rm -f "$BKP/AGENT.md"; sleep 1.1
rodar env DGCLAW_REFLECT_SEMPRE=1 DGCLAW_INSTRUCOES_TETO_BYTES=1000 DGCLAW_TESTE_PROMPT="$PROMPT_ARQ"
afirma "copia sem um arquivo do manifesto nao vale: faz copia nova" bash -c "[ \"\$(ls -d '$WS'/.dgclaw/backup-instrucoes/${DIA}-??????/ | wc -l)\" = 2 ]"

echo "manutencao das instrucoes: teto invalido volta ao padrao e avisa no log"
novo_cenario
head -c 2000 /dev/zero | tr '\0' 'a' >"$WS/CLAUDE.md"
rodar env DGCLAW_REFLECT_SEMPRE=1 DGCLAW_INSTRUCOES_TETO_BYTES=muito DGCLAW_TESTE_PROMPT="$PROMPT_ARQ"
afirma "o log explica e usa o padrao" bash -c "grep -q \"'muito' nao e um numero inteiro\" '$WS/.dgclaw/logs/reflection.log' && grep -q '(teto 30000)' '$WS/.dgclaw/logs/reflection.log'"
nega "2 KB com teto padrao de 30000 nao dispara" grep -q 'Manutencao das instrucoes' "$PROMPT_ARQ"
head -c 31000 /dev/zero | tr '\0' 'a' >"$WS/CLAUDE.md"
rodar env DGCLAW_REFLECT_SEMPRE=1 DGCLAW_INSTRUCOES_TETO_BYTES=0 DGCLAW_TESTE_PROMPT="$PROMPT_ARQ"
afirma "teto zero tambem vale o padrao; 31 KB dispara" grep -q '## Manutencao das instrucoes' "$PROMPT_ARQ"

printf '\n%s verificacoes, %s falharam.\n' "$((PASSOU + FALHOU))" "$FALHOU"
[ "$FALHOU" -eq 0 ]

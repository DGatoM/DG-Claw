#!/usr/bin/env bash
# `dgclaw agente publicar-sozinho` (scripts/_lib/publicar_sozinho.py): so o Admin liga ou desliga a liberacao do agente
# no runner.json, sem apagar nada que e dele, e a liberacao sobrevive a reparar e a criar de novo.
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar

criar_agente ana --nome "Ana"
criar_agente beto --nome "Beto" --provedor codex
RJ="$LIB/agentes/ana/runner/runner.json"

echo "agente novo nasce sem a liberacao"
igual "a chave nao existe" 'null' "$(jq -c '.config.publicarSozinho' "$RJ")"
dgclaw agente publicar-sozinho ana >"$TMP/m.txt" 2>&1
igual "mostrar sai com 0" "0" "$?"
afirma "diz que esta desligado" grep -q 'Publicar sozinho do agente ana: desligado' "$TMP/m.txt"
afirma "diz como mudar" grep -q 'dgclaw agente publicar-sozinho ana ligar|desligar' "$TMP/m.txt"

echo "ligar grava so a chave e preserva o resto"
jq '.config.chaveAlheia = {"a": 1, "b": [2]} | .zzzAlheia = "fica"' "$RJ" >"$TMP/rj.json" && cp "$TMP/rj.json" "$RJ" && chmod 444 "$RJ"
cp "$RJ" "$TMP/antes.json"
LINHAS_ANTES="$(wc -l <"$STUB_LOG")"
dgclaw agente publicar-sozinho ana ligar >"$TMP/l.txt" 2>&1
igual "ligar sai com 0" "0" "$?"
igual "a chave ficou true" 'true' "$(jq -c '.config.publicarSozinho' "$RJ")"
afirma "mostra antes e depois" grep -q 'publicarSozinho: antes desligado (a chave nao existe: vale o padrao) -> depois ligado' "$TMP/l.txt"
igual "todo o resto fica igual" "" "$(diff <(jq -c 'del(.config.publicarSozinho)' "$TMP/antes.json") <(jq -c 'del(.config.publicarSozinho)' "$RJ"))"
igual "a chave alheia sobrevive" '{"a":1,"b":[2]}' "$(jq -c '.config.chaveAlheia' "$RJ")"
igual "o modo do arquivo continua 444" "444" "$(stat -c %a "$RJ")"
igual "nao sobrou arquivo temporario" "" "$(find "$LIB/agentes/ana/runner" -name '.runner.json.*')"
igual "nao chamou o podman" "$LINHAS_ANTES" "$(wc -l <"$STUB_LOG")"
afirma "diz que nada foi reiniciado" grep -q 'Nada foi reiniciado' "$TMP/l.txt"
dgclaw agente publicar-sozinho ana >"$TMP/m.txt" 2>&1
afirma "mostrar diz ligado" grep -q 'Publicar sozinho do agente ana: ligado' "$TMP/m.txt"

echo "a sessao leve nao mexe na liberacao e a liberacao nao exige as listas em ordem"
dgclaw agente sessao-leve ana --plugins "agenda" >/dev/null 2>&1
igual "gravar as listas mantem a liberacao" 'true' "$(jq -c '.config.publicarSozinho' "$RJ")"

echo "reparar e criar de novo preservam a liberacao"
dgclaw agente reparar ana >/dev/null 2>&1
igual "depois do reparar" 'true' "$(jq -c '.config.publicarSozinho' "$RJ")"
criar_agente ana --nome "Ana"
igual "depois do criar de novo" 'true' "$(jq -c '.config.publicarSozinho' "$RJ")"

echo "desligar volta ao padrao"
dgclaw agente publicar-sozinho ana desligar >"$TMP/d.txt" 2>&1
igual "desligar sai com 0" "0" "$?"
igual "a chave ficou false" 'false' "$(jq -c '.config.publicarSozinho' "$RJ")"
afirma "mostra antes e depois" grep -q 'antes ligado -> depois desligado' "$TMP/d.txt"

echo "agente criado com Codex tambem guarda a liberacao"
dgclaw agente publicar-sozinho beto ligar >/dev/null 2>&1
igual "grava no runner.json do Codex" 'true' "$(jq -c '.config.publicarSozinho' "$LIB/agentes/beto/runner/runner.json")"

echo "ensaio nao grava"
cp "$RJ" "$TMP/antes.json"
dgclaw --ensaio agente publicar-sozinho ana ligar >"$TMP/e.txt" 2>&1
igual "ensaio sai com 0" "0" "$?"
afirma "ensaio diz o que faria" grep -q '\[ensaio\]' "$TMP/e.txt"
igual "ensaio nao grava nada" "" "$(diff "$TMP/antes.json" "$RJ")"

echo "recusas"
dgclaw agente publicar-sozinho admin ligar >"$TMP/r.txt" 2>&1; igual "Admin recusado (1)" "1" "$?"
afirma "diz que o Admin nao pode" grep -q 'Admin nao pode ser liberado' "$TMP/r.txt"
dgclaw agente publicar-sozinho fantasma ligar >"$TMP/r.txt" 2>&1; igual "agente que nao existe (1)" "1" "$?"
dgclaw agente publicar-sozinho ana MARCADOR_FICTICIO >"$TMP/r.txt" 2>&1; igual "acao desconhecida (2)" "2" "$?"
nega "o valor da acao nao e ecoado" grep -q MARCADOR_FICTICIO "$TMP/r.txt"
dgclaw agente publicar-sozinho ana ligar sobra >"$TMP/r.txt" 2>&1; igual "argumento a mais (2)" "2" "$?"
dgclaw agente publicar-sozinho >"$TMP/r.txt" 2>&1; igual "sem agente (2)" "2" "$?"
chmod 644 "$RJ"; printf '{quebrado' >"$RJ"
dgclaw agente publicar-sozinho ana ligar >"$TMP/r.txt" 2>&1; igual "runner.json ilegivel (1)" "1" "$?"
igual "o arquivo ilegivel continua como estava" '{quebrado' "$(cat "$RJ")"

fim

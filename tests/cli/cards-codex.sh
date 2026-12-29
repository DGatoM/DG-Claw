#!/usr/bin/env bash
# `dgclaw agente cards-codex`: a opcao por agente que deixa o card do Codex rodar sem o sandbox dele. Nasce desligada.
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar

criar_agente ana --nome "Ana" --provedor codex
RJ="$LIB/agentes/ana/runner/runner.json"
# gravar_rj <filtro jq>: edita o runner.json como o host faria, mantendo o modo.
gravar_rj() { jq "$1" "$RJ" >"$TMP/rj.json" && chmod 644 "$RJ" && cp "$TMP/rj.json" "$RJ" && chmod 444 "$RJ"; }
# copiar <de> <para>: as copias herdam o modo 444, e sem root o cp nao sobrescreve.
copiar() { rm -f "$2" && cp "$1" "$2"; }
valor() { jq -c '.config.cardsCodexSemSandbox' "$RJ"; }
resto() { jq -c 'del(.config.cardsCodexSemSandbox)' "$1"; }

echo "agente novo nasce desligado, e mostrar nao grava"
igual "sem a chave" "false" "$(jq -c '.config | has("cardsCodexSemSandbox")' "$RJ")"
gravar_rj '.config.chaveAlheia = {"a": 1, "b": [2]} | .zzzAlheia = "fica"'
copiar "$RJ" "$TMP/antes.json"
LINHAS_ANTES="$(wc -l <"$STUB_LOG")"
dgclaw agente cards-codex ana >"$TMP/m.txt" 2>&1
igual "mostrar sai com 0" "0" "$?"
afirma "diz que esta desligado" grep -q 'agente ana: desligado' "$TMP/m.txt"
afirma "diz como ligar" grep -q 'dgclaw agente cards-codex ana --liberar sim' "$TMP/m.txt"
igual "mostrar nao muda o runner.json" "" "$(diff "$TMP/antes.json" "$RJ")"
for v in '"true"' '1' 'null'; do
    gravar_rj ".config.cardsCodexSemSandbox = $v"
    dgclaw agente cards-codex ana >"$TMP/m.txt" 2>&1
    afirma "valor $v conta como desligado" grep -q 'agente ana: desligado' "$TMP/m.txt"
done
gravar_rj 'del(.config.cardsCodexSemSandbox)'

echo "sim grava o booleano e preserva o resto"
copiar "$RJ" "$TMP/antes.json"
dgclaw agente cards-codex ana --liberar sim >"$TMP/s.txt" 2>&1
igual "sim sai com 0" "0" "$?"
igual "gravou true" "true" "$(valor)"
igual "as outras chaves ficam iguais e na mesma ordem" "$(resto "$TMP/antes.json")" "$(resto "$RJ")"
igual "a chave alheia de dentro sobrevive" '{"a":1,"b":[2]}' "$(jq -c '.config.chaveAlheia' "$RJ")"
igual "a chave alheia de fora sobrevive" '"fica"' "$(jq -c '.zzzAlheia' "$RJ")"
igual "modo 444" "444" "$(stat -c %a "$RJ")"
igual "o dono continua o mesmo" "$(stat -c %u:%g "$TMP/antes.json")" "$(stat -c %u:%g "$RJ")"
igual "nao sobrou temporario" "" "$(find "$LIB/agentes/ana/runner" -name '.runner.json.*')"
afirma "explica o alcance" grep -q 'sem pedir aprovacao, e isso alcanca as chaves e os logins' "$TMP/s.txt"
afirma "manda reiniciar" grep -q 'dgclaw agente reiniciar ana' "$TMP/s.txt"
dgclaw agente cards-codex ana >"$TMP/m.txt" 2>&1
afirma "mostrar diz que esta ligado" grep -q 'agente ana: ligado' "$TMP/m.txt"
INODE="$(stat -c %i "$RJ")"
dgclaw agente cards-codex ana --liberar sim >"$TMP/s.txt" 2>&1
igual "repetir sai com 0" "0" "$?"
afirma "diz que ja esta" grep -q 'ja esta com esse valor' "$TMP/s.txt"
igual "repetir nao toca no arquivo" "$INODE" "$(stat -c %i "$RJ")"
igual "o comando nao chama o podman" "$LINHAS_ANTES" "$(wc -l <"$STUB_LOG")"

echo "reparar, criar de novo e recriar preservam a escolha"
dgclaw agente reparar ana >"$TMP/rep.txt" 2>&1
igual "reparar sai com 0" "0" "$?"
igual "reparar preserva" "true" "$(valor)"
criar_agente ana --nome "Ana" --provedor codex
igual "criar de novo sai com 0" "0" "$?"
igual "criar de novo preserva" "true" "$(valor)"
dgclaw agente recriar ana --forcar >"$TMP/rec.txt" 2>&1
igual "recriar sai com 0" "0" "$?"
igual "recriar preserva" "true" "$(valor)"

echo "nao grava false"
dgclaw agente cards-codex ana --liberar nao >"$TMP/n.txt" 2>&1
igual "nao sai com 0" "0" "$?"
igual "gravou false" "false" "$(valor)"
afirma "explica que os comandos falham" grep -q 'os comandos deles falham' "$TMP/n.txt"
afirma "manda reiniciar" grep -q 'dgclaw agente reiniciar ana' "$TMP/n.txt"

echo "recusas"
copiar "$RJ" "$TMP/antes.json"
dgclaw agente cards-codex ana --liberar MARCADOR_FICTICIO >"$TMP/e.txt" 2>&1; igual "valor invalido (2)" "2" "$?"
nega "o valor digitado nao e ecoado" grep -q MARCADOR_FICTICIO "$TMP/e.txt"
dgclaw agente cards-codex ana --liberar >"$TMP/e.txt" 2>&1; igual "sem valor (2)" "2" "$?"
dgclaw agente cards-codex ana --liberar=sim >"$TMP/e.txt" 2>&1; igual "--opcao=valor (2)" "2" "$?"
dgclaw agente cards-codex ana --liberar sim sobra >"$TMP/e.txt" 2>&1; igual "argumento a mais (2)" "2" "$?"
dgclaw agente cards-codex --liberar >"$TMP/e.txt" 2>&1; igual "sem slug (2)" "2" "$?"
dgclaw agente cards-codex fantasma --liberar sim >"$TMP/e.txt" 2>&1; igual "agente que nao existe (1)" "1" "$?"
igual "nada foi gravado" "" "$(diff "$TMP/antes.json" "$RJ")"

echo "ensaio nao grava"
dgclaw --ensaio agente cards-codex ana --liberar sim >"$TMP/en.txt" 2>&1
igual "ensaio sai com 0" "0" "$?"
afirma "ensaio diz o que faria" grep -q '\[ensaio\] escreveria' "$TMP/en.txt"
igual "ensaio nao grava" "" "$(diff "$TMP/antes.json" "$RJ")"

echo "link simbolico, arquivo ausente e JSON invalido sao recusados sem gravar"
cp "$RJ" "$TMP/bom.json"
cp "$RJ" "$TMP/alvo.json"
rm -f "$RJ" && ln -s "$TMP/alvo.json" "$RJ"
dgclaw agente cards-codex ana --liberar sim >"$TMP/e.txt" 2>&1; igual "link (1)" "1" "$?"
afirma "o link continua link" test -L "$RJ"
igual "o alvo do link nao mudou" "" "$(diff "$TMP/bom.json" "$TMP/alvo.json")"
rm -f "$RJ"
dgclaw agente cards-codex ana --liberar sim >"$TMP/e.txt" 2>&1; igual "ausente (1)" "1" "$?"
nega "nao criou o arquivo" test -e "$RJ"
for conteudo in '{quebrado' '' 'null' '{"config":{}}{"config":{}}' '{"semConfig":1}' '{"config":[]}' '{"config":{"x":NaN}}'; do
    rm -f "$RJ"; printf '%s' "$conteudo" >"$RJ"
    dgclaw agente cards-codex ana --liberar sim >"$TMP/e.txt" 2>&1; igual "'$conteudo' (1)" "1" "$?"
    igual "'$conteudo' continua como estava" "$conteudo" "$(cat "$RJ")"
done

fim

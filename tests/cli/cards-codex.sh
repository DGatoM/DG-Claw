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
afirma "diz que esta desligado" grep -q 'agente ana: desligada' "$TMP/m.txt"
afirma "diz que e o valor gravado, nao o em execucao" grep -q 'O comando nao confere o que esta em execucao' "$TMP/m.txt"
afirma "diz como ligar" grep -q 'dgclaw agente cards-codex ana --liberar sim' "$TMP/m.txt"
igual "mostrar nao muda o runner.json" "" "$(diff "$TMP/antes.json" "$RJ")"
for v in '"true"' '1' 'null'; do
    gravar_rj ".config.cardsCodexSemSandbox = $v"
    dgclaw agente cards-codex ana >"$TMP/m.txt" 2>&1
    afirma "valor $v conta como desligado" grep -q 'agente ana: desligada' "$TMP/m.txt"
    afirma "valor $v e avisado" grep -q 'nao e true nem false' "$TMP/m.txt"
    dgclaw agente cards-codex ana --liberar nao >"$TMP/m.txt" 2>&1
    igual "valor $v: desligar tira a chave, sem gravar false" "false" "$(jq -c '.config | has("cardsCodexSemSandbox")' "$RJ")"
    igual "valor $v: o resto fica igual" "$(resto "$TMP/antes.json")" "$(resto "$RJ")"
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
afirma "mostrar diz que esta ligado" grep -q 'agente ana: ligada' "$TMP/m.txt"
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
afirma "diz que a dispensa sai" grep -q 'deixam de abrir com a dispensa' "$TMP/n.txt"
afirma "explica que os comandos falham" grep -q 'os comandos dos cards falham dentro da caixa' "$TMP/n.txt"
afirma "manda conferir a configuracao do Codex" grep -q 'docs/SEGURANCA.md' "$TMP/n.txt"
afirma "manda reiniciar" grep -q 'dgclaw agente reiniciar ana' "$TMP/n.txt"

echo "a gravacao espera a trava do agente (o remover e o recriar usam a mesma)"
mkdir -p "$ETC/travas/agentes"
copiar "$RJ" "$TMP/antes.json"
( exec 6>"$ETC/travas/agentes/ana.lock"; flock -x 6
  DGCLAW_TRAVA_AGENTE_ESPERA=1 dgclaw agente cards-codex ana --liberar sim >"$TMP/t.txt" 2>&1 6>&-; echo $? >"$TMP/t.rc" )
igual "com a trava ocupada sai com 1" "1" "$(cat "$TMP/t.rc")"
igual "e nao grava" "" "$(diff "$TMP/antes.json" "$RJ")"

echo "a gravacao espera uma restauracao terminar, para ela nao devolver o valor antigo por cima"
mkdir -p "$DGCLAW_RAIZ/run/dgclaw-travas"
( exec 7>"$DGCLAW_RAIZ/run/dgclaw-travas/casas.lock"; flock -x 7
  dgclaw agente cards-codex ana --liberar sim >"$TMP/t.txt" 2>&1 7>&- &
  sleep 2; valor >"$TMP/durante.txt" 7>&- )
igual "com a restauracao em andamento nada foi gravado" "false" "$(cat "$TMP/durante.txt")"
for _ in $(seq 1 50); do [ "$(valor)" = true ] && break; sleep 0.2; done
igual "depois dela, grava" "true" "$(valor)"
dgclaw agente cards-codex ana --liberar nao >/dev/null 2>&1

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

echo "opcao que nunca foi ligada"
gravar_rj 'del(.config.cardsCodexSemSandbox)'
copiar "$RJ" "$TMP/antes.json"
dgclaw agente cards-codex ana --liberar nao >"$TMP/nunca.txt" 2>&1
igual "desligar sem nunca ter ligado sai com 0" "0" "$?"
igual "e nao grava a chave" "" "$(diff "$TMP/antes.json" "$RJ")"
dgclaw --ensaio agente cards-codex ana --liberar nao >/dev/null 2>&1
igual "nem no ensaio" "" "$(diff "$TMP/antes.json" "$RJ")"
afirma "diz que os cards abertos guardam a permissao deles" grep -q 'continuam com a permissao que cada um guardou' "$TMP/nunca.txt"
dgclaw agente cards-codex ana --liberar revogar >"$TMP/nunca.txt" 2>&1
igual "revogar grava false mesmo sem a chave" "false" "$(valor)"
dgclaw agente cards-codex ana --liberar sim >/dev/null 2>&1
dgclaw agente cards-codex ana --liberar nao >"$TMP/nunca.txt" 2>&1
igual "depois de ligar, desligar grava false" "false" "$(valor)"
afirma "e diz que vale nos cards ja abertos" grep -q 'tambem nos cards ja abertos' "$TMP/nunca.txt"
copiar "$RJ" "$TMP/antes.json"

echo "ensaio nao grava"
dgclaw --ensaio agente cards-codex ana --liberar sim >"$TMP/en.txt" 2>&1
igual "ensaio sai com 0" "0" "$?"
afirma "ensaio diz o que faria" grep -q '\[ensaio\] gravaria' "$TMP/en.txt"
igual "ensaio nao grava" "" "$(diff "$TMP/antes.json" "$RJ")"
afirma "ensaio mostra o valor de hoje e o pedido" grep -q 'gravada hoje esta desligada; o comando a deixaria ligada' "$TMP/en.txt"
igual "ensaio nao anuncia a opcao ligada nem pede reinicio" "0" "$(grep -cE '^(Ligada|Gravei|So vale)' "$TMP/en.txt")"

echo "modo e dono do arquivo sao mantidos"
chmod 640 "$RJ"
DONO="$(stat -c %u:%g "$RJ")"
dgclaw agente cards-codex ana --liberar sim >"$TMP/e.txt" 2>&1; igual "gravar em 0640 (0)" "0" "$?"
igual "gravou" "true" "$(valor)"
igual "continua 0640" "640" "$(stat -c %a "$RJ")"
igual "mesmo dono e grupo" "$DONO" "$(stat -c %u:%g "$RJ")"
chmod 444 "$RJ"

echo "lista da sessao leve malformada nao impede desligar"
gravar_rj '.config.conectoresClaudeAi = "malformada"'
dgclaw agente cards-codex ana --liberar nao >"$TMP/e.txt" 2>&1; igual "desligar com lista malformada (0)" "0" "$?"
igual "desligou" "false" "$(valor)"
igual "a lista fica como estava" '"malformada"' "$(jq -c '.config.conectoresClaudeAi' "$RJ")"
gravar_rj 'del(.config.conectoresClaudeAi)'

echo "ACL e recusada sem gravar"
copiar "$RJ" "$TMP/antes.json"
if command -v setfacl >/dev/null 2>&1 && setfacl -m u:0:r "$RJ" 2>/dev/null; then
    dgclaw agente cards-codex ana --liberar sim >"$TMP/e.txt" 2>&1; igual "com ACL (1)" "1" "$?"
    afirma "diz que e a ACL" grep -q 'tem uma ACL' "$TMP/e.txt"
    igual "nada foi gravado com ACL" "" "$(diff "$TMP/antes.json" "$RJ")"
    setfacl -b "$RJ"; chmod 444 "$RJ"
else
    echo "  pulado: sem setfacl ou sem suporte a ACL aqui"
fi

echo "pasta runner como link para a de outro agente e recusada"
criar_agente bia --nome "Bia" --provedor codex
RB="$LIB/agentes/bia/runner/runner.json"
copiar "$RB" "$TMP/bia.json"
mv "$LIB/agentes/ana/runner" "$LIB/agentes/ana/runner.real"
ln -s "$LIB/agentes/bia/runner" "$LIB/agentes/ana/runner"
dgclaw agente cards-codex ana --liberar sim >"$TMP/e.txt" 2>&1; igual "runner/ como link (1)" "1" "$?"
igual "o runner.json da Bia fica identico" "" "$(diff "$TMP/bia.json" "$RB")"
rm -f "$LIB/agentes/ana/runner"
mv "$LIB/agentes/ana/runner.real" "$LIB/agentes/ana/runner"

echo "chave repetida e recusada"
copiar "$RJ" "$TMP/bom.json"
REPETIDA='{"config":{"x":1,"x":2}}'
rm -f "$RJ"; printf '%s' "$REPETIDA" >"$RJ"
dgclaw agente cards-codex ana --liberar sim >"$TMP/e.txt" 2>&1; igual "chave repetida (1)" "1" "$?"
igual "o arquivo fica identico" "$REPETIDA" "$(cat "$RJ")"
rm -f "$RJ"; cp "$TMP/bom.json" "$RJ"

echo "link simbolico, arquivo ausente e JSON invalido sao recusados sem gravar"
copiar "$RJ" "$TMP/bom.json"
copiar "$RJ" "$TMP/alvo.json"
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
    dgclaw agente cards-codex ana >"$TMP/e.txt" 2>&1; igual "'$conteudo' na consulta (1)" "1" "$?"
done

fim

#!/usr/bin/env bash
# Rodada 6 da revisao: migracao com o corte de emergencia carregado, partida interrompida recolhida pelo timer, pendencia de
# restricoes conferida sob a trava, --ensaio sem apagar o registro de partida e o timer sem o aplicador de firewall.
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar
AQUI="$(cd "$(dirname "$0")" && pwd)"

AUT="$LIB/sentinela/ligar-no-boot"
PARTIDA="$DGCLAW_RAIZ/run/dgclaw/partida"
FEITO="$DGCLAW_RAIZ/run/dgclaw/boot-agentes.feito"
TRAVA="$ETC/travas/agentes/ana.lock"
BT=1000000000

estado_de() { cat "$STUB_ESTADO/c-dgclaw-$1"; }
aut_antiga() { printf 'slug=ana\ncontainer_id=idfalso-dgclaw-ana\naprovado_em=%s\n' "$((BT + 100))" >"$AUT/ana"; }
timer() { DGCLAW_BTIME_TESTE="$BT" dgclaw agente conferir-autorizacoes >"$TMP/o.txt" 2>&1; rc=$?; }

criar_agente ana --nome "Ana"

echo "1. migracao com a tabela do corte de emergencia carregada"
rm -f "$AUT"/*
touch "$STUB_ESTADO/nft-tabela"
dgclaw agente autorizar-ligados >"$TMP/o.txt" 2>&1; rc=$?
igual "sai com 0" "0" "$rc"
nega "tabela carregada: nao autoriza ninguem" test -e "$AUT/ana"
afirma "explica o corte e o que fazer" grep -q 'sudo dgclaw agente autorizar-ligados' "$TMP/o.txt"
rm -f "$STUB_ESTADO/nft-tabela"; touch "$STUB_ESTADO/nft-erro"
dgclaw agente autorizar-ligados >"$TMP/o.txt" 2>&1
nega "erro ao consultar a tabela: nao autoriza ninguem" test -e "$AUT/ana"
afirma "o aviso diz que nao consegui consultar" grep -q 'nao consegui' "$TMP/o.txt"
rm -f "$STUB_ESTADO/nft-erro"
dgclaw agente autorizar-ligados >"$TMP/o.txt" 2>&1
afirma "sem a tabela: autoriza" test -f "$AUT/ana"

echo "2. registro de partida com a trava livre: o timer contem e apaga"
rm -f "$FEITO"; mkdir -p "$PARTIDA"; printf 'ana\n' >"$PARTIDA/ana"
timer
igual "sai com 0" "0" "$rc"
igual "o agente foi contido" "exited" "$(estado_de ana)"
nega "ficou sem autorizacao" test -e "$AUT/ana"
afirma "o registro fica, com contido_em" grep -q "^contido_em=" "$PARTIDA/ana"
DGCLAW_AGORA_TESTE=4000000000 timer
afirma "300s depois o registro continua" test -e "$PARTIDA/ana"

echo "3. registro de partida com a trava ocupada: o timer espera"
echo running >"$STUB_ESTADO/c-dgclaw-ana"; aut_antiga
printf 'ana\n' >"$PARTIDA/ana"
( flock -x 9; sleep 4 ) 9>"$TRAVA" &
pid=$!; sleep 1
timer
igual "sai com 0" "0" "$rc"
igual "ainda ligado" "running" "$(estado_de ana)"
afirma "o registro continua" test -e "$PARTIDA/ana"
afirma "a autorizacao continua" test -f "$AUT/ana"
wait "$pid"

echo "4. o registro some enquanto o coletor espera a trava: nada e desligado"
echo running >"$STUB_ESTADO/c-dgclaw-ana"; aut_antiga
printf 'ana\n' >"$PARTIDA/ana"
( flock -x 9; sleep 3; rm -f "$PARTIDA/ana" ) 9>"$TRAVA" &
pid=$!; sleep 1
dgclaw agente conter-interrompidos >"$TMP/o.txt" 2>&1; rc=$?
wait "$pid"
igual "sai com 0" "0" "$rc"
igual "o agente segue ligado" "running" "$(estado_de ana)"
afirma "a autorizacao nova foi preservada" test -f "$AUT/ana"

echo "5. pendencia de restricoes criada depois da conferencia de fora"
rm -f "$AUT"/*; echo running >"$STUB_ESTADO/c-dgclaw-ana"
PEND="$LIB/agentes/ana/runner/restricoes.pendente"
( flock -x 9; sleep 3; : >"$PEND" ) 9>"$LIB/agentes/ana/.restricoes.lock" &
pid=$!; sleep 1
dgclaw agente autorizar-ligados >"$TMP/o.txt" 2>&1
wait "$pid"
nega "nao autorizou" test -e "$AUT/ana"
afirma "a pendencia continua la" test -e "$PEND"
rm -f "$PEND"

echo "6. --ensaio nao apaga o registro de partida"
echo running >"$STUB_ESTADO/c-dgclaw-ana"; aut_antiga
printf 'ana\n' >"$PARTIDA/ana"
dgclaw agente conter-interrompidos --ensaio >"$TMP/o.txt" 2>&1; rc=$?
igual "conter-interrompidos --ensaio sai com 0" "0" "$rc"
afirma "o registro continua" test -e "$PARTIDA/ana"
igual "nada foi parado" "running" "$(estado_de ana)"
dgclaw agente iniciar ana --ensaio >"$TMP/o.txt" 2>&1
afirma "iniciar --ensaio tambem deixa o registro" test -e "$PARTIDA/ana"
rm -f "$PARTIDA/ana"

echo "7. timer sem o aplicador de firewall nao revoga o que o lote guardou"
echo exited >"$STUB_ESTADO/c-dgclaw-ana"; aut_antiga; rm -f "$FEITO"
DGCLAW_TESTE_SEM_FIREWALL=1 DGCLAW_BTIME_TESTE="$BT" dgclaw agente conferir-autorizacoes >"$TMP/o.txt" 2>&1; rc=$?
igual "sai com 0" "0" "$rc"
afirma "a autorizacao continua" test -f "$AUT/ana"
afirma "avisa do firewall.sh" grep -q 'firewall.sh' "$TMP/o.txt"
timer
nega "com o aplicador de volta, o timer revoga como sempre" test -e "$AUT/ana"

echo "8. sem o nft no PATH a migracao adia (nao confunde com tabela ausente)"
rm -f "$AUT"/*; echo running >"$STUB_ESTADO/c-dgclaw-ana"
mkdir -p "$TMP/semnft"
for b in bash env cat sed awk head tr grep date mktemp rm mkdir mv dirname basename jq timeout flock sort find stat chmod touch sleep cut id sync wc tail readlink ls uname hostname ln cp tee xargs printf; do
    w="$(command -v "$b" 2>/dev/null)" && ln -sf "$w" "$TMP/semnft/$b"
done
ln -sf "$AQUI/stubs/podman" "$TMP/semnft/podman"; ln -sf "$AQUI/stubs/sync" "$TMP/semnft/sync"
PATH="$TMP/semnft" "$(command -v bash)" "$CLI" agente autorizar-ligados >"$TMP/o.txt" 2>&1
nega "sem nft: nao autoriza" test -e "$AUT/ana"
afirma "o aviso diz que o nft nao foi encontrado" grep -q 'nft nao foi encontrado' "$TMP/o.txt"

echo "9. partida atrasada: o container liga depois da contencao"
printf 'slug=ana\ncontainer_id=idfalso-dgclaw-ana\n' >"$PARTIDA/ana"; echo running >"$STUB_ESTADO/c-dgclaw-ana"; aut_antiga
timer
igual "contido na primeira passada" "exited" "$(estado_de ana)"
echo running >"$STUB_ESTADO/c-dgclaw-ana"
timer
igual "ligou depois: a proxima passada para de novo" "exited" "$(estado_de ana)"
afirma "o registro continua (menos de 300s)" test -e "$PARTIDA/ana"
DGCLAW_AGORA_TESTE=4000000000 timer
afirma "parado e com mais de 300s: o registro continua (partida atrasada ainda seria contida)" test -e "$PARTIDA/ana"

echo "10. registro de outro container: descartado sem parar o agente novo"
printf 'slug=ana\ncontainer_id=id-antigo-que-nao-e-o-atual\n' >"$PARTIDA/ana"; echo running >"$STUB_ESTADO/c-dgclaw-ana"; aut_antiga
timer
igual "o agente novo segue ligado" "running" "$(estado_de ana)"
nega "o registro foi descartado" test -e "$PARTIDA/ana"
afirma "a autorizacao ficou" test -f "$AUT/ana"

echo "11. erro do podman ao conferir o registro: mantem o registro e nao derruba nada"
mkdir -p "$PARTIDA"; printf 'slug=ana\ncontainer_id=idfalso-dgclaw-ana\n' >"$PARTIDA/ana"
touch "$STUB_ESTADO/exists-erro"
timer
rm -f "$STUB_ESTADO/exists-erro"
afirma "o registro continua" test -e "$PARTIDA/ana"
igual "o agente nao foi parado" "running" "$(estado_de ana)"
afirma "explica o erro do podman" grep -q 'nao consegui saber se o container existe' "$TMP/o.txt"
rm -f "$PARTIDA/ana"

fim

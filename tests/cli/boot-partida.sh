#!/usr/bin/env bash
# Rodada 5 da revisao: registro de partida do boot e contencao do que ficou ligado (ExecStopPost), gravacao das marcas no disco,
# recriar com bloqueio, firewall ausente no boot e a conferencia periodica sem o marcador do boot.
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar

AUT="$LIB/sentinela/ligar-no-boot"
BLOQ="$LIB/sentinela/bloqueados"
PARADOS="$LIB/sentinela/parados"
PARTIDA="$DGCLAW_RAIZ/run/dgclaw/partida"
FEITO="$DGCLAW_RAIZ/run/dgclaw/boot-agentes.feito"
ORDEM="$STUB_ESTADO/stop-ordem.log"
SYNC="$STUB_ESTADO/sync.log"

roda() { : >"$STUB_LOG"; dgclaw agente ligar-parados >"$TMP/o.txt" 2>&1; rc=$?; }
liga_no_log() { grep -q "^podman start dgclaw-$1" "$STUB_LOG"; }
reinicia() {
    for f in "$STUB_ESTADO"/c-dgclaw-*; do echo exited >"$f"; done
    rm -f "$FEITO"; : >"$STUB_LOG"
}
estado_de() { cat "$STUB_ESTADO/c-dgclaw-$1"; }

criar_agente ana --nome "Ana"
criar_agente beto --nome "Beto"

echo "2. registro de partida do boot e contencao do que foi interrompido"
mkdir -p "$PARTIDA"; printf 'ana\n' >"$PARTIDA/ana"
rm -f "$ORDEM"
dgclaw agente conter-interrompidos >"$TMP/o.txt" 2>&1; rc=$?
igual "conter-interrompidos sai com 0" "0" "$rc"
igual "o agente do registro foi contido" "exited" "$(estado_de ana)"
nega "e ficou sem autorizacao" test -e "$AUT/ana"
afirma "o stop veio depois da revogacao" grep -qx 'stop dgclaw-ana sem-autorizacao' "$ORDEM"
afirma "o registro fica, com a hora da contencao" grep -Eq "^contido_em=[0-9]+$" "$PARTIDA/ana"
DGCLAW_AGORA_TESTE=4000000000 dgclaw agente conter-interrompidos >/dev/null 2>&1
afirma "300s depois o registro continua (so sai com container trocado ou iniciar aprovado)" test -e "$PARTIDA/ana"
igual "o outro agente nao foi tocado" "running" "$(estado_de beto)"
: >"$STUB_LOG"
dgclaw agente conter-interrompidos >"$TMP/o.txt" 2>&1; rc=$?
igual "sem registros: sai com 0" "0" "$rc"
nega "sem registros: nao para nada" grep -q '^podman stop' "$STUB_LOG"
printf 'x\n' >"$PARTIDA/nome-que-nao-existe"
touch "$STUB_ESTADO/stop-nao-para" "$STUB_ESTADO/kill-nao-mata"
printf 'beto\n' >"$PARTIDA/beto"
dgclaw agente conter-interrompidos >"$TMP/o.txt" 2>&1; rc=$?
nega "contencao que nao se confirma: sai com codigo diferente de 0" test "$rc" -eq 0
afirma "o registro do que nao parou fica" test -e "$PARTIDA/beto"
rm -f "$STUB_ESTADO/stop-nao-para" "$STUB_ESTADO/kill-nao-mata" "$PARTIDA/nome-que-nao-existe"
dgclaw agente conter-interrompidos >/dev/null 2>&1
afirma "repetido sem o defeito: contido, o registro espera" grep -q "^contido_em=" "$PARTIDA/beto"
DGCLAW_AGORA_TESTE=4000000000 dgclaw agente conter-interrompidos >/dev/null 2>&1
afirma "e 300s depois o registro continua" test -e "$PARTIDA/beto"
dgclaw agente iniciar ana >/dev/null 2>&1
dgclaw agente iniciar beto >/dev/null 2>&1

echo "   o boot grava o registro ANTES do start e o apaga depois das conferencias"
reinicia; rm -f "$STUB_ESTADO"/partida-no-start-*
roda
afirma "o registro existia na hora do start" test -e "$STUB_ESTADO/partida-no-start-ana"
afirma "ana ligou" liga_no_log ana
nega "o registro foi apagado no fim" test -e "$PARTIDA/ana"
echo "   conferencia que falha: o container e contido e o registro sai"
reinicia
DGCLAW_FIREWALL_CMD=false dgclaw agente ligar-parados >"$TMP/o.txt" 2>&1
igual "ana contida" "exited" "$(estado_de ana)"
nega "registro apagado depois da contencao" test -e "$PARTIDA/ana"
dgclaw agente iniciar ana >/dev/null 2>&1
dgclaw agente iniciar beto >/dev/null 2>&1
echo "   o iniciar manual nao deixa registro"
nega "sem registro de partida" test -e "$PARTIDA/ana"

echo "3. as marcas so contam depois de gravadas no disco"
: >"$SYNC"
dgclaw agente parar ana >/dev/null 2>&1
afirma "marca de parado: sync do arquivo" grep -q "^sync -- $PARADOS/ana" "$SYNC"
afirma "marca de parado: sync da pasta" grep -qx "sync -- $PARADOS" "$SYNC"
dgclaw agente iniciar ana >/dev/null 2>&1
touch "$STUB_ESTADO/sync-falha-parados"
dgclaw agente parar ana >"$TMP/o.txt" 2>&1
afirma "marca de parado cujo sync falha: avisa" grep -q 'o sync dele falhou' "$TMP/o.txt"
rm -f "$STUB_ESTADO/sync-falha-parados"
dgclaw agente iniciar ana >/dev/null 2>&1
echo "   reserva de bloqueio: sync do temporario, da pasta e da mae quando e nova"
rm -rf "$BLOQ"; : >"$SYNC"
touch "$STUB_ESTADO/sync-falha-aut"
dgclaw agente parar ana >"$TMP/o.txt" 2>&1
afirma "a reserva foi gravada" test -s "$BLOQ/ana"
afirma "sync do temporario da reserva" grep -q "^sync -- $BLOQ/\.ana\." "$SYNC"
afirma "sync da pasta bloqueados" grep -qx "sync -- $BLOQ" "$SYNC"
afirma "sync da mae (a pasta bloqueados acabou de nascer)" grep -qx "sync -- $LIB/sentinela" "$SYNC"
afirma "diz que gravou a reserva" grep -q 'Gravei a marca de bloqueio de reserva' "$TMP/o.txt"
rm -f "$BLOQ/ana" "$STUB_ESTADO/sync-falha-aut"; dgclaw agente iniciar ana >/dev/null 2>&1
touch "$STUB_ESTADO/sync-falha-aut" "$STUB_ESTADO/sync-falha-bloqueados"
dgclaw agente parar ana >"$TMP/o.txt" 2>&1
nega "reserva cujo sync falha: nao diz que gravou" grep -q 'Gravei a marca de bloqueio de reserva' "$TMP/o.txt"
afirma "reserva cujo sync falha: manda conferir podman ps" grep -q 'podman ps' "$TMP/o.txt"
rm -f "$STUB_ESTADO/sync-falha-aut" "$STUB_ESTADO/sync-falha-bloqueados" "$BLOQ/ana"
dgclaw agente iniciar ana >/dev/null 2>&1

echo "6. recriar com bloqueio: o isolamento e aprovado antes de devolver as rotinas"
mkdir -p "$TMP/self"; : >"$TMP/self/dgclaw-ana-self-1.timer"
tar -cf "$STUB_ESTADO/self-tar" -C "$TMP/self" .
printf 'dgclaw-ana-self-1.timer 1 enabled\n' >"$STUB_ESTADO/self-timers"
echo imagem-r5a >"$STUB_ESTADO/imagem-id"
printf 'x\n' >"$BLOQ/ana"
: >"$STUB_LOG"
DGCLAW_ISOLAMENTO_CMD="echo ISOL >>$STUB_LOG; true" dgclaw agente recriar ana >"$TMP/o.txt" 2>&1; rc=$?
igual "recriar sai com 0" "0" "$rc"
l_isol="$(grep -n '^ISOL' "$STUB_LOG" | head -n 1 | cut -d: -f1)"
l_enab="$(grep -n 'enable --now .*dgclaw-ana-self-1.timer' "$STUB_LOG" | head -n 1 | cut -d: -f1)"
afirma "o teste de isolamento rodou" test -n "$l_isol"
afirma "as rotinas voltaram" test -n "$l_enab"
afirma "o isolamento veio ANTES das rotinas" test "${l_isol:-9999}" -lt "${l_enab:-0}"
rm -f "$STUB_ESTADO/self-tar" "$STUB_ESTADO/self-timers"

echo "8. boot sem o aplicador de firewall"
reinicia
afirma "ana tem autorizacao" test -f "$AUT/ana"
DGCLAW_TESTE_SEM_FIREWALL=1 dgclaw agente ligar-parados >"$TMP/o.txt" 2>&1; rc=$?
nega "sai com codigo diferente de 0 (problema no resumo)" test "$rc" -eq 0
nega "nao liga a ana" liga_no_log ana
afirma "explica o firewall.sh" grep -q 'firewall.sh' "$TMP/o.txt"
afirma "nao revoga a autorizacao" test -f "$AUT/ana"
roda
afirma "recolocado o aplicador, o boot liga" liga_no_log ana

echo "9. conferir-autorizacoes sem o marcador do boot"
BT=1000000000
rm -f "$FEITO"
echo exited >"$STUB_ESTADO/c-dgclaw-ana"
printf 'slug=ana\ncontainer_id=idfalso-dgclaw-ana\naprovado_em=%s\n' "$((BT - 100))" >"$AUT/ana"
DGCLAW_BTIME_TESTE="$BT" dgclaw agente conferir-autorizacoes >"$TMP/o.txt" 2>&1
afirma "sem marcador, autorizacao ANTERIOR ao boot atual: nao mexe" test -f "$AUT/ana"
printf 'slug=ana\ncontainer_id=idfalso-dgclaw-ana\naprovado_em=%s\n' "$((BT + 100))" >"$AUT/ana"
DGCLAW_BTIME_TESTE="$BT" dgclaw agente conferir-autorizacoes >"$TMP/o.txt" 2>&1
nega "sem marcador, autorizacao aprovada DEPOIS do boot atual: revoga" test -e "$AUT/ana"
printf 'slug=ana\ncontainer_id=idfalso-dgclaw-ana\naprovado_em=%s\n' "$((BT - 100))" >"$AUT/ana"
mkdir -p "$(dirname "$FEITO")"; : >"$FEITO"
DGCLAW_BTIME_TESTE="$BT" dgclaw agente conferir-autorizacoes >"$TMP/o.txt" 2>&1
nega "com o marcador: revoga mesmo a anterior ao boot" test -e "$AUT/ana"

fim

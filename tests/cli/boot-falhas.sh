#!/usr/bin/env bash
# Falhas no meio do caminho da lista branca (rodada 4 da revisao): parada so na memoria, falha depois da partida, `set -e`
# ignorado sob `||`, corte de emergencia no meio de um boot, pendencias de restricoes que nao sao de seguranca e firewall.sh
# ausente. O caminho feliz esta em boot-autorizacao.sh e ligar-parados.sh.
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar

AUT="$LIB/sentinela/ligar-no-boot"
BLOQ="$LIB/sentinela/bloqueados"
IND="$LIB/sentinela/emergencia-ativa"
FEITO="$DGCLAW_RAIZ/run/dgclaw/boot-agentes.feito"
ORDEM="$STUB_ESTADO/stop-ordem.log"
CASAS="$LIB/agentes"

roda() { : >"$STUB_LOG"; dgclaw agente ligar-parados >"$TMP/o.txt" 2>&1; rc=$?; }
liga_no_log() { grep -q "^podman start dgclaw-$1" "$STUB_LOG"; }
reinicia() {
    for f in "$STUB_ESTADO"/c-dgclaw-*; do echo exited >"$f"; done
    rm -f "$FEITO"; : >"$STUB_LOG"
}
estado_de() { cat "$STUB_ESTADO/c-dgclaw-$1"; }
ultimo_stop() { tail -n 1 "$ORDEM" 2>/dev/null; }

criar_agente ana --nome "Ana"
criar_agente beto --nome "Beto"

echo "1. parada so na memoria: o rm deu certo e o sync da pasta falhou"
touch "$STUB_ESTADO/sync-falha-aut"
dgclaw agente parar ana >"$TMP/o.txt" 2>&1; rc=$?
nega "parar sai com codigo diferente de 0" test "$rc" -eq 0
nega "a autorizacao saiu" test -e "$AUT/ana"
afirma "grava a marca de bloqueio de reserva" test -s "$BLOQ/ana"
afirma "a mensagem diz que gravou a marca" grep -q 'Gravei a marca de bloqueio de reserva' "$TMP/o.txt"
igual "o container parou" "exited" "$(estado_de ana)"
reinicia; roda
nega "o boot nao liga o agente da parada so na memoria" liga_no_log ana
rm -f "$BLOQ/ana" "$STUB_ESTADO/sync-falha-aut"
dgclaw agente iniciar ana >/dev/null 2>&1
echo "   sem conseguir gravar a marca de reserva, a mensagem nao afirma que ela existe"
rm -rf "$BLOQ"; : >"$BLOQ"
touch "$STUB_ESTADO/sync-falha-aut"
dgclaw agente parar ana >"$TMP/o.txt" 2>&1; rc=$?
nega "parar sai com codigo diferente de 0" test "$rc" -eq 0
nega "nao diz que gravou a marca" grep -q 'Gravei a marca de bloqueio de reserva' "$TMP/o.txt"
nega "a falha final nao afirma que ha marca de reserva" grep -q 'O agente esta com marca de bloqueio de reserva' "$TMP/o.txt"
afirma "manda conferir com podman ps depois de reiniciar" grep -q 'podman ps' "$TMP/o.txt"
rm -f "$STUB_ESTADO/sync-falha-aut"
rm -f "$BLOQ"; mkdir -p "$BLOQ"; chmod 700 "$BLOQ"
dgclaw agente iniciar ana >/dev/null 2>&1
echo "   o rm que falha, sem conseguir gravar a marca de reserva"
rm -rf "$BLOQ"; : >"$BLOQ"
rm -f "$AUT/ana"; mkdir -p "$AUT/ana/dentro"
dgclaw agente parar ana >"$TMP/o.txt" 2>&1; rc=$?
nega "parar sai com codigo diferente de 0" test "$rc" -eq 0
nega "nao diz que gravou a marca" grep -q 'Gravei a marca de bloqueio de reserva' "$TMP/o.txt"
afirma "manda conferir com podman ps depois de reiniciar" grep -q 'podman ps' "$TMP/o.txt"
rm -rf "$AUT/ana"; rm -f "$BLOQ"; mkdir -p "$BLOQ"; chmod 700 "$BLOQ"
dgclaw agente iniciar ana >/dev/null 2>&1
afirma "voltou ao normal: ana autorizada" test -f "$AUT/ana"

echo "2. falha depois da partida deixa o agente contido"
reinicia; rm -f "$ORDEM"
: >"$STUB_LOG"
DGCLAW_FIREWALL_CMD=false dgclaw agente ligar-parados >"$TMP/o.txt" 2>&1; rc=$?
nega "boot com a cerca falhando sai com codigo diferente de 0" test "$rc" -eq 0
igual "boot: a ana ficou parada" "exited" "$(estado_de ana)"
nega "boot: a ana nao tem autorizacao" test -e "$AUT/ana"
afirma "boot: o stop veio sem autorizacao" grep -qx 'stop dgclaw-ana sem-autorizacao' "$ORDEM"
afirma "boot: explica que parou o container" grep -q 'parei o container' "$TMP/o.txt"
echo exited >"$STUB_ESTADO/c-dgclaw-beto"; rm -f "$AUT/beto"
DGCLAW_FIREWALL_CMD=false dgclaw agente iniciar beto >"$TMP/o.txt" 2>&1; rc=$?
nega "iniciar manual com a cerca falhando sai com codigo diferente de 0" test "$rc" -eq 0
igual "iniciar manual: o beto ficou parado" "exited" "$(estado_de beto)"
nega "iniciar manual: o beto nao tem autorizacao" test -e "$AUT/beto"
echo "   falha ANTES da partida: nada para conter, nada e parado"
: >"$STUB_LOG"
touch "$STUB_ESTADO/start-falha-dgclaw-beto"
dgclaw agente iniciar beto >"$TMP/o.txt" 2>&1; rc=$?
nega "start que falha: sai com codigo diferente de 0" test "$rc" -eq 0
rm -f "$STUB_ESTADO/start-falha-dgclaw-beto"
dgclaw agente iniciar ana >/dev/null 2>&1
dgclaw agente iniciar beto >/dev/null 2>&1
echo "   recriar de agente com marca de bloqueio: a cerca falha depois do container novo"
echo imagem-r4 >"$STUB_ESTADO/imagem-id"
printf 'x\n' >"$BLOQ/ana"
DGCLAW_FIREWALL_CMD=false DGCLAW_ISOLAMENTO_CMD=true dgclaw agente recriar ana >"$TMP/o.txt" 2>&1; rc=$?
nega "recriar com a cerca falhando sai com codigo diferente de 0" test "$rc" -eq 0
igual "recriar: o container novo foi contido" "exited" "$(estado_de ana)"
nega "recriar: sem autorizacao" test -e "$AUT/ana"
afirma "recriar: a marca de bloqueio continua" test -e "$BLOQ/ana"
rm -f "$BLOQ/ana"
dgclaw agente iniciar ana >/dev/null 2>&1
echo imagem-r5 >"$STUB_ESTADO/imagem-id"
dgclaw agente recriar ana >/dev/null 2>&1
afirma "recriar normal volta a autorizar" test -f "$AUT/ana"
echo "   recriar de agente com marca de bloqueio: o reparo falha"
echo imagem-r6 >"$STUB_ESTADO/imagem-id"
printf 'x\n' >"$BLOQ/ana"
echo "# linha alheia" >>"$CASAS/ana/home/.dgclaw/config.sh" # config.sh diferente do gerado: o reparo precisa regravar
mkdir -p "$TMP/shim"
# shellcheck disable=SC2016 # os $ sao do bash de dentro
printf '#!/bin/bash\ncase "$4 $6" in "gravar "*/config.sh) echo "gravacao: falha simulada" >&2; exit 1 ;; esac\nexec %s "$@"\n' "$(command -v python3)" >"$TMP/shim/python3"
chmod +x "$TMP/shim/python3"
PATH_ANTES="$PATH"; PATH="$TMP/shim:$PATH"
DGCLAW_ISOLAMENTO_CMD=true dgclaw agente recriar ana >"$TMP/o.txt" 2>&1; rc=$?
PATH="$PATH_ANTES"
nega "recriar com o reparo falhando sai com codigo diferente de 0" test "$rc" -eq 0
igual "recriar com reparo falhando: o container foi contido" "exited" "$(estado_de ana)"
nega "recriar com reparo falhando: sem autorizacao" test -e "$AUT/ana"
rm -f "$BLOQ/ana"
dgclaw agente iniciar ana >/dev/null 2>&1

echo "3. o iniciar sob '||' (caminhos de recuperacao do backup) nao autoriza depois de falhar"
APPT="$TMP/app-ou"; mkdir -p "$APPT/bin"
for f in "$REPO"/*; do [ "$(basename "$f")" = bin ] || ln -s "$f" "$APPT/$(basename "$f")"; done
for f in "$REPO"/bin/*; do [ "$(basename "$f")" = dgclaw ] || ln -s "$f" "$APPT/bin/$(basename "$f")"; done
sed 's|^main "\$@"$|if [ "${1:-}" = __teste_ou ]; then shift; agente_acao iniciar "$@" \|\| echo "RC_OU=$?"; else main "$@"; fi|' "$REPO/bin/dgclaw" >"$APPT/bin/dgclaw"
chmod +x "$APPT/bin/dgclaw"
afirma "a copia de teste chama o iniciar sob ||" grep -q '__teste_ou' "$APPT/bin/dgclaw"
reinicia; rm -f "$AUT/ana"; rm -f "$ORDEM"
DGCLAW_FIREWALL_CMD=false "$APPT/bin/dgclaw" __teste_ou ana >"$TMP/o.txt" 2>&1
afirma "o iniciar falhou e o chamador viu o codigo" grep -q '^RC_OU=[1-9]' "$TMP/o.txt"
nega "nao gravou autorizacao" test -e "$AUT/ana"
igual "o agente ficou contido" "exited" "$(estado_de ana)"
nega "nao diz que iniciou" grep -q 'agente ana iniciado' "$TMP/o.txt"
"$APPT/bin/dgclaw" __teste_ou ana >"$TMP/o.txt" 2>&1
afirma "sem falha, o iniciar sob || autoriza" test -f "$AUT/ana"

echo "5. corte de emergencia marcado no meio de um boot"
reinicia
touch "$STUB_ESTADO/corta-ao-ligar"
roda
rm -f "$STUB_ESTADO/corta-ao-ligar"
afirma "o primeiro agente ligou antes do corte" liga_no_log ana
nega "o segundo nao liga depois do corte marcado" liga_no_log beto
nega "o corte marcado deixa o boot com codigo diferente de 0" test "$rc" -eq 0
afirma "explica o corte" grep -q 'o corte de emergencia esta marcado' "$TMP/o.txt"
rm -f "$IND"
dgclaw agente iniciar beto >/dev/null 2>&1
echo exited >"$STUB_ESTADO/c-dgclaw-beto"; echo exited >"$STUB_ESTADO/c-dgclaw-ana"
dgclaw agente iniciar ana >/dev/null 2>&1

echo "7. pendencias de restricoes: so as de seguranca recusam"
dgclaw agente restricoes ana --sem-bash sim >/dev/null 2>&1
dgclaw agente parar ana >/dev/null 2>&1
dgclaw agente restricoes ana --sem-bash nao >/dev/null 2>&1
dgclaw agente restricoes ana --sem-bash sim >/dev/null 2>&1
afirma "parado com restricao: o aplicar deixou a pendencia da migracao do gancho" test -e "$CASAS/ana/runner/restricoes-migracao.pendente"
dgclaw agente iniciar ana >"$TMP/o.txt" 2>&1; rc=$?
igual "iniciar com restricao sai com 0" "0" "$rc"
nega "o iniciar terminou a limpeza do gancho antigo (sem restricoes-migracao.pendente)" test -e "$CASAS/ana/runner/restricoes-migracao.pendente"
nega "e sem restricoes-suporte.pendente" test -e "$CASAS/ana/runner/restricoes-suporte.pendente"
echo "   (b) agente autorizado volta no 1o boot e tambem no 2o"
reinicia; roda
afirma "1o boot: ana liga" liga_no_log ana
nega "1o boot: nao sobra pendencia do gancho" test -e "$CASAS/ana/runner/restricoes-migracao.pendente"
reinicia; roda
afirma "2o boot: ana liga de novo" liga_no_log ana
igual "2o boot: sai com 0" "0" "$rc"
echo "   a pendencia do gancho antigo, sozinha, nao recusa nem no boot"
printf 'migracao do gancho antigo pendente\n' >"$CASAS/ana/runner/restricoes-migracao.pendente"
reinicia; roda
afirma "boot com so a pendencia do gancho: ana liga" liga_no_log ana
echo "   as pendencias de seguranca continuam recusando"
for p in restricoes-suporte restricoes restricoes-transacao; do
    dgclaw agente iniciar ana >/dev/null 2>&1
    printf 'pendente\n' >"$CASAS/ana/runner/$p.pendente"
    reinicia; roda
    nega "boot com $p.pendente: ana nao liga" liga_no_log ana
    afirma "boot com $p.pendente: explica o motivo" grep -q 'pendencia de restricoes' "$TMP/o.txt"
    rm -f "$CASAS/ana/runner/$p.pendente"
    dgclaw agente iniciar ana >/dev/null 2>&1
done
echo "   (a) agente antigo ligado, com a pendencia do gancho: a migracao autoriza e ele volta depois do reinicio"
dgclaw agente iniciar ana >/dev/null 2>&1
rm -f "$AUT/ana"
printf 'migracao do gancho antigo pendente\n' >"$CASAS/ana/runner/restricoes-migracao.pendente"
dgclaw agente autorizar-ligados >"$TMP/o.txt" 2>&1; rc=$?
igual "migracao sai com 0" "0" "$rc"
afirma "a migracao autorizou a ana" test -f "$AUT/ana"
nega "e terminou a limpeza do gancho antigo" test -e "$CASAS/ana/runner/restricoes-migracao.pendente"
reinicia; roda
afirma "depois do reinicio a ana volta" liga_no_log ana
echo "   a pendencia de seguranca na migracao continua recusando"
rm -f "$AUT/ana"
echo running >"$STUB_ESTADO/c-dgclaw-ana"
printf 'pendente\n' >"$CASAS/ana/runner/restricoes-suporte.pendente"
dgclaw agente autorizar-ligados >"$TMP/o.txt" 2>&1
nega "pendencia de suporte: nao autorizou" test -e "$AUT/ana"
rm -f "$CASAS/ana/runner/restricoes-suporte.pendente"

echo "8. sem lib/firewall.sh nao ha autorizacao"
# Raiz real (R vazio): a unica situacao em que a falta do arquivo e um aviso e nao um erro. Roda num bash a parte, com a pasta
# de dados trocada para uma temporaria.
H8="$TMP/h8"; mkdir -p "$H8/lib-dados" "$H8/app-vazio"
echo running >"$STUB_ESTADO/c-dgclaw-ana"
# shellcheck disable=SC2016 # os $ sao do bash filho
saida8="$(env -u DGCLAW_RAIZ -u DGCLAW_FIREWALL_CMD APP_DIR_TESTE="$H8/app-vazio" DG_LIB_TESTE="$H8/lib-dados" REPO_TESTE="$REPO" bash -c '
    . "$REPO_TESTE/lib/comum.sh"; . "$REPO_TESTE/lib/sentinela.sh"
    DG_LIB="$DG_LIB_TESTE"; APP_DIR="$APP_DIR_TESTE"
    boot_autorizacao_gravar ana; echo "RC8=$?"
    mkdir -p "$APP_DIR/lib"; : >"$APP_DIR/lib/firewall.sh"
    boot_autorizacao_gravar ana; echo "RC8B=$?"' 2>&1)"
afirma "sem firewall.sh: recusa autorizar" grep -q '^RC8=1$' <<<"$saida8"
afirma "sem firewall.sh: diz o motivo" grep -q 'firewall.sh' <<<"$saida8"
afirma "com firewall.sh: autoriza" grep -q '^RC8B=0$' <<<"$saida8"
afirma "com firewall.sh: o arquivo da autorizacao existe" test -f "$H8/lib-dados/sentinela/ligar-no-boot/ana"

fim

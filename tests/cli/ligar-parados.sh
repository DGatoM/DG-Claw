#!/usr/bin/env bash
# agente ligar-parados: o que a unidade dgclaw-agentes.service roda no boot. LISTA BRANCA: so liga o agente que tem a
# autorizacao de ligar no boot (sentinela/ligar-no-boot/<slug>), gravada quando ele subiu aprovado. Cada agente e decidido sob a
# trava dele e a falha de um nao impede os outros. O ciclo de vida da autorizacao (gravar, revogar, migrar, conferir) esta em
# tests/cli/boot-autorizacao.sh.
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar

criar_agente ana --nome "Ana"
criar_agente beto --nome "Beto"
MARC="$LIB/sentinela/parados"
AUT="$LIB/sentinela/ligar-no-boot"
BLOQ="$LIB/sentinela/bloqueados"
FEITO="$DGCLAW_RAIZ/run/dgclaw/boot-agentes.feito"

roda() { : >"$STUB_LOG"; dgclaw agente ligar-parados >"$TMP/o.txt" 2>&1; rc=$?; }
liga_no_log() { grep -q "^podman start dgclaw-$1" "$STUB_LOG"; }
# reinicio do servidor: todo container parado, /run limpo, log zerado. As autorizacoes e as marcas ficam no disco.
reinicia() {
    for f in "$STUB_ESTADO"/c-dgclaw-*; do echo exited >"$f"; done
    rm -f "$FEITO"
    : >"$STUB_LOG"
}
# prepara <slug>: deixa o agente autorizado (pelo iniciar) e depois derrubado, sem marcas de parado.
prepara() {
    dgclaw agente iniciar "$1" >/dev/null 2>&1
    echo exited >"$STUB_ESTADO/c-dgclaw-$1"
    rm -f "$MARC/$1"
    : >"$STUB_LOG"
}
estado_de() { cat "$STUB_ESTADO/c-dgclaw-$1"; }

echo "criar autorizou os dois agentes"
afirma "ana tem autorizacao" test -f "$AUT/ana"
afirma "beto tem autorizacao" test -f "$AUT/beto"

echo "agentes de pe"
roda
igual "tudo de pe: sai com 0" "0" "$rc"
nega "tudo de pe: nenhum start" grep -q '^podman start' "$STUB_LOG"
afirma "tudo de pe: diz que nao ha nada a fazer" grep -q 'agente ana: ja estava ligado, nada a fazer' "$TMP/o.txt"
afirma "tudo de pe: marca que o boot terminou" test -f "$FEITO"

echo "reinicio do servidor: volta quem tem autorizacao"
reinicia
roda
igual "reinicio: sai com 0" "0" "$rc"
afirma "reinicio: ligou a ana" liga_no_log ana
afirma "reinicio: ligou o beto" liga_no_log beto
afirma "reinicio: a saida conta o que fez" grep -q "agente ana: estava 'exited', liguei" "$TMP/o.txt"
afirma "reinicio: o resumo conta 2 ligados" grep -q '2 ligado(s) agora' "$TMP/o.txt"
afirma "reinicio: o iniciar regravou a autorizacao da ana" test -f "$AUT/ana"
igual "reinicio: a ana esta de pe" "running" "$(estado_de ana)"
afirma "reinicio: marca que o boot terminou" test -f "$FEITO"

echo "parado pelo dono: sem autorizacao, nao volta"
dgclaw agente parar ana >/dev/null 2>&1
nega "parar apagou a autorizacao" test -e "$AUT/ana"
reinicia
roda
igual "parado por voce: sai com 0 (nao e erro)" "0" "$rc"
nega "parado por voce: nenhum start da ana" liga_no_log ana
afirma "parado por voce: o beto, autorizado, voltou" liga_no_log beto
afirma "parado por voce: diz que esta sem autorizacao e como ligar" grep -q 'agente ana: sem autorizacao de ligar no boot.*sudo dgclaw agente iniciar ana' "$TMP/o.txt"
afirma "parado por voce: o resumo conta 1 sem autorizacao" grep -q '1 sem autorizacao' "$TMP/o.txt"
dgclaw agente iniciar ana >/dev/null 2>&1
afirma "iniciar autorizou de novo" test -f "$AUT/ana"
nega "iniciar tirou a marca de parado" test -e "$MARC/ana"

echo "marca de parado: a de execucao antiga nao conta, a do dono conta"
prepara ana
mkdir -p "$MARC"; printf '2020-05-05 05:05:05 +0000 UTC\n' >"$MARC/ana"
roda
igual "marca antiga: sai com 0" "0" "$rc"
afirma "marca antiga: liga" liga_no_log ana
afirma "marca antiga: explica" grep -q 'marca de parado e de uma execucao antiga' "$TMP/o.txt"
nega "marca antiga: o marcador saiu (o iniciar o apaga)" test -e "$MARC/ana"
prepara ana
mkdir -p "$MARC"; printf '2026-01-01 00:00:00 +0000 UTC\n' >"$MARC/ana"
roda
igual "marca da execucao atual: sai com 0 (e parada do dono)" "0" "$rc"
nega "marca da execucao atual: nao liga" liga_no_log ana
nega "marca da execucao atual: a autorizacao saiu" test -e "$AUT/ana"
afirma "marca da execucao atual: o marcador continua" test -f "$MARC/ana"
afirma "marca da execucao atual: diz como ligar" grep -q 'sudo dgclaw agente iniciar ana' "$TMP/o.txt"
prepara ana
mkdir -p "$MARC"; : >"$MARC/ana"
roda
igual "marca vazia: sai com 0" "0" "$rc"
nega "marca vazia: nao liga" liga_no_log ana
nega "marca vazia: a autorizacao saiu" test -e "$AUT/ana"
prepara ana
mkdir -p "$MARC"; printf '2099-01-01 00:00:00 +0000 UTC\n' >"$MARC/ana"
roda
nega "marca mais nova que a aprovacao: sai com codigo diferente de 0" test "$rc" -eq 0
nega "marca mais nova que a aprovacao: nao liga" liga_no_log ana
nega "marca mais nova que a aprovacao: a autorizacao saiu" test -e "$AUT/ana"
prepara ana
mkdir -p "$MARC"; printf '2020-05-0' >"$MARC/ana"
roda
nega "marca truncada: sai com codigo diferente de 0" test "$rc" -eq 0
nega "marca truncada: nao liga" liga_no_log ana
afirma "marca truncada: explica" grep -q 'conteudo que nao reconheco' "$TMP/o.txt"
nega "marca truncada: a autorizacao saiu" test -e "$AUT/ana"
prepara ana
mkdir -p "$MARC"; printf '2020-05-05 05:05:05 +0000 UTC\n' >"$MARC/ana"
touch "$STUB_ESTADO/inicio-falha"
roda
nega "StartedAt ilegivel: sai com codigo diferente de 0" test "$rc" -eq 0
nega "StartedAt ilegivel: nao liga" liga_no_log ana
afirma "StartedAt ilegivel: explica e diz o que fazer" grep -q 'podman inspect\|nao consegui ler quando o container comecou' "$TMP/o.txt"
rm -f "$STUB_ESTADO/inicio-falha" "$MARC/ana"
prepara ana
mkdir -p "$MARC/ana"
roda
nega "marca que e pasta: nao liga" liga_no_log ana
nega "marca que e pasta: sai com codigo diferente de 0" test "$rc" -eq 0
rmdir "$MARC/ana"
prepara ana
mkdir -p "$MARC"; ln -s /tmp/inexistente-dgclaw "$MARC/ana"
roda
nega "link no arquivo da marca: sai com codigo diferente de 0" test "$rc" -eq 0
nega "link no arquivo da marca: nao liga" liga_no_log ana
afirma "link no arquivo da marca: explica" grep -q 'link simbolico' "$TMP/o.txt"
rm -f "$MARC/ana"

echo "autorizacao que nao serve: o agente fica desligado e conta como problema"
prepara ana
echo outro-id-de-container >"$STUB_ESTADO/id-dgclaw-ana"
roda
nega "container_id diferente: sai com codigo diferente de 0" test "$rc" -eq 0
nega "container_id diferente: nao liga" liga_no_log ana
afirma "container_id diferente: explica" grep -q 'autorizacao e de outro container' "$TMP/o.txt"
rm -f "$STUB_ESTADO/id-dgclaw-ana"
rm -f "$AUT/ana"; ln -s /tmp/inexistente-dgclaw "$AUT/ana"
roda
nega "autorizacao que e link: sai com codigo diferente de 0" test "$rc" -eq 0
nega "autorizacao que e link: nao liga" liga_no_log ana
rm -f "$AUT/ana"; mkdir "$AUT/ana"
roda
nega "autorizacao que e pasta: sai com codigo diferente de 0" test "$rc" -eq 0
nega "autorizacao que e pasta: nao liga" liga_no_log ana
afirma "autorizacao que e pasta: explica" grep -q 'nao e um arquivo comum' "$TMP/o.txt"
rmdir "$AUT/ana"
printf 'slug=ana\n' >"$AUT/ana"
roda
nega "autorizacao truncada: sai com codigo diferente de 0" test "$rc" -eq 0
nega "autorizacao truncada: nao liga" liga_no_log ana
afirma "autorizacao truncada: diz que esta incompleta" grep -q 'incompleto' "$TMP/o.txt"
printf 'slug=beto\ncontainer_id=idfalso-dgclaw-ana\naprovado_em=1\n' >"$AUT/ana"
roda
nega "autorizacao de outro slug: nao liga" liga_no_log ana
printf 'slug=ana\ncontainer_id=idfalso-dgclaw-ana\naprovado_em=1\nextra=1\n' >"$AUT/ana"
roda
nega "autorizacao com linha desconhecida: nao liga" liga_no_log ana
rm -f "$AUT/ana"

echo "o boot consome a autorizacao antes de ligar"
prepara ana
touch "$STUB_ESTADO/start-falha-dgclaw-ana"
roda
nega "iniciar que falha: sai com codigo diferente de 0" test "$rc" -eq 0
nega "iniciar que falha: nao sobra autorizacao" test -e "$AUT/ana"
afirma "iniciar que falha: o resumo conta 1 problema" grep -q '1 com problema' "$TMP/o.txt"
nega "iniciar que falha: nao diz que ligou o que falhou" grep -q 'agente ana: estava .*liguei' "$TMP/o.txt"
nega "iniciar que falha: nao diz 'iniciado' do que falhou" grep -q 'agente ana iniciado' "$TMP/o.txt"
rm -f "$STUB_ESTADO/start-falha-dgclaw-ana"
prepara ana; prepara beto
touch "$STUB_ESTADO/start-falha-dgclaw-ana"
roda
afirma "iniciar que falha: o outro agente foi ligado mesmo assim" grep -qx running "$STUB_ESTADO/c-dgclaw-beto"
afirma "iniciar que falha: o outro agente voltou a ter autorizacao" test -f "$AUT/beto"
rm -f "$STUB_ESTADO/start-falha-dgclaw-ana"

echo "marca de bloqueio por isolamento: recusa mesmo com autorizacao, e a autorizacao sai"
prepara ana
mkdir -p "$BLOQ"; printf 'o teste de isolamento falhou (codigo 1)\n2026-12-15 00:00:00 UTC\n' >"$BLOQ/ana"
roda
nega "bloqueado: sai com codigo diferente de 0" test "$rc" -eq 0
nega "bloqueado: nenhum start da ana" liga_no_log ana
nega "bloqueado: a autorizacao saiu" test -e "$AUT/ana"
afirma "bloqueado: diz o que houve e o que fazer" grep -q 'agente ana: ficou desligado porque o teste de isolamento falhou (.*) e isso nao foi resolvido. .*sudo dgclaw agente iniciar ana' "$TMP/o.txt"
echo running >"$STUB_ESTADO/c-dgclaw-ana"
roda
nega "bloqueado e ligado: conta como problema" test "$rc" -eq 0
afirma "bloqueado e ligado: diz que esta ligado com a marca" grep -q 'agente ana: esta LIGADO, mas tem marca de bloqueio' "$TMP/o.txt"
echo exited >"$STUB_ESTADO/c-dgclaw-ana"
roda
nega "bloqueado e sem autorizacao: nao liga" liga_no_log ana
afirma "bloqueado e sem autorizacao: nao e erro, so continua desligado" grep -q 'tem marca de bloqueio por isolamento e nenhuma autorizacao' "$TMP/o.txt"
rm -f "$BLOQ/ana"

echo "pendencia de restricoes: recusa e revoga"
prepara ana
touch "$LIB/agentes/ana/runner/restricoes-suporte.pendente"
roda
nega "pendencia: sai com codigo diferente de 0" test "$rc" -eq 0
nega "pendencia: nao liga" liga_no_log ana
nega "pendencia: a autorizacao saiu" test -e "$AUT/ana"
afirma "pendencia: cita o arquivo" grep -q 'restricoes-suporte.pendente' "$TMP/o.txt"
rm -f "$LIB/agentes/ana/runner/restricoes-suporte.pendente"
for pend in restricoes.pendente restricoes-migracao.pendente restricoes-transacao.pendente; do
    prepara ana
    touch "$LIB/agentes/ana/runner/$pend"
    roda
    nega "$pend: nao liga" liga_no_log ana
    rm -f "$LIB/agentes/ana/runner/$pend"
done

echo "link simbolico na pasta das autorizacoes"
prepara ana
mv "$AUT" "$TMP/aut-real"; ln -s "$TMP/aut-real" "$AUT"
roda
nega "pasta das autorizacoes e link: sai com codigo diferente de 0" test "$rc" -eq 0
nega "pasta das autorizacoes e link: nao liga" liga_no_log ana
rm -f "$AUT"; mv "$TMP/aut-real" "$AUT"

echo "um container sumiu"
prepara ana; prepara beto
rm -f "$STUB_ESTADO/c-dgclaw-ana"
roda
nega "container inexistente: sai com codigo diferente de 0" test "$rc" -eq 0
afirma "container inexistente: diz para recriar" grep -q 'dgclaw agente recriar ana' "$TMP/o.txt"
afirma "container inexistente: o outro agente foi ligado mesmo assim" liga_no_log beto
echo exited >"$STUB_ESTADO/c-dgclaw-ana"

echo "ensaio"
prepara ana
dgclaw --ensaio agente ligar-parados >"$TMP/o.txt" 2>&1
nega "ensaio: nenhum start" grep -q '^podman start' "$STUB_LOG"
igual "ensaio: o container segue exited" "exited" "$(estado_de ana)"
afirma "ensaio: diz o que ligaria" grep -q 'ensaio. ligaria ana' "$TMP/o.txt"
afirma "ensaio: nao revoga a autorizacao" test -f "$AUT/ana"
rm -f "$FEITO"
dgclaw --ensaio agente ligar-parados >/dev/null 2>&1
nega "ensaio: nao marca o boot como terminado" test -e "$FEITO"

echo "argumento extra"
nega "argumento extra e recusado" dgclaw agente ligar-parados ana
dgclaw agente ligar-parados ana >"$TMP/o.txt" 2>&1
afirma "argumento extra: mostra o uso" grep -q 'use: dgclaw agente ligar-parados' "$TMP/o.txt"

echo "corrida com o parar: trava do agente ocupada"
prepara ana; prepara beto
mkdir -p "$ETC/travas/agentes"; : >"$ETC/travas/agentes/ana.lock"
flock -x "$ETC/travas/agentes/ana.lock" sleep 6 &
sleep 1
DGCLAW_TRAVA_AGENTE_ESPERA=1 roda
nega "trava ocupada: sai com codigo diferente de 0" test "$rc" -eq 0
nega "trava ocupada: o agente da trava nao foi ligado" liga_no_log ana
afirma "trava ocupada: o outro agente foi ligado" liga_no_log beto
wait

echo "nome de agente invalido no agentes.json"
AJ="$ETC/agentes.json"; cp "$AJ" "$TMP/agentes.bak"
jq '.agentes += [{"slug":"Mau Nome","tipo":"agente"},{"slug":5,"tipo":"agente"},{"slug":"x\ny","tipo":"agente"}]' "$TMP/agentes.bak" >"$AJ"
prepara beto
roda
nega "nome invalido: sai com codigo diferente de 0" test "$rc" -eq 0
igual "nome invalido: tres avisos" "3" "$(grep -c 'nome invalido' "$TMP/o.txt")"
afirma "nome invalido: o agente valido foi ligado" liga_no_log beto
cp "$TMP/agentes.bak" "$AJ"

echo "restauracao de backup interrompida"
prepara beto
mkdir -p "$DGCLAW_RAIZ/var/backups/dgclaw"
printf '{"pasta":"/var/backups/dgclaw/20260101-0000"}\n' >"$DGCLAW_RAIZ/var/backups/dgclaw/.restauracao-pendente-abc"
rm -f "$FEITO"
roda
nega "restauracao pendente: sai com codigo diferente de 0" test "$rc" -eq 0
nega "restauracao pendente: nenhum start" grep -q '^podman start' "$STUB_LOG"
afirma "restauracao pendente: manda terminar a restauracao" grep -q 'sudo dgclaw restaurar <pasta do backup>' "$TMP/o.txt"
nega "restauracao pendente: nao marca o boot como terminado" test -e "$FEITO"
afirma "restauracao pendente: a autorizacao continua (a recusa e global)" test -f "$AUT/beto"
rm -f "$DGCLAW_RAIZ/var/backups/dgclaw/.restauracao-pendente-abc"

echo "corte de emergencia"
mkdir -p "$LIB/emergencia"; : >"$LIB/emergencia/cortado"
roda
nega "corte marcado: sai com codigo diferente de 0" test "$rc" -eq 0
nega "corte marcado: nenhum start" grep -q '^podman start' "$STUB_LOG"
afirma "corte marcado: diz o que fazer" grep -q 'sudo dgclaw agente ligar-parados' "$TMP/o.txt"
rm -f "$LIB/emergencia/cortado"
printf 'ESTADO_DIR=/var/lib/dgclaw/outro\n' >"$ETC/emergencia.conf"
mkdir -p "$LIB/outro"; : >"$LIB/outro/cortado"
roda
nega "corte em ESTADO_DIR configurado: sai com codigo diferente de 0" test "$rc" -eq 0
nega "corte em ESTADO_DIR configurado: nenhum start" grep -q '^podman start' "$STUB_LOG"
afirma "corte em ESTADO_DIR configurado: cita o marcador" grep -q 'outro/cortado' "$TMP/o.txt"
rm -f "$LIB/outro/cortado"
printf 'ESTADO_DIR=relativo com espaco\n' >"$ETC/emergencia.conf"
roda
nega "ESTADO_DIR invalido: recusa ligar" test "$rc" -eq 0
nega "ESTADO_DIR invalido: nenhum start" grep -q '^podman start' "$STUB_LOG"
rm -f "$ETC/emergencia.conf"
# O corte feito com EMERGENCIA_CONF alternativo (outro ESTADO_DIR) grava o indicador de caminho FIXO; o boot, sem aquele
# ambiente, recusa do mesmo jeito.
mkdir -p "$LIB/sentinela"; printf 'desde=2026-12-15T00:00:00Z\n' >"$LIB/sentinela/emergencia-ativa"
roda
nega "indicador fixo do corte: sai com codigo diferente de 0" test "$rc" -eq 0
nega "indicador fixo do corte: nenhum start" grep -q '^podman start' "$STUB_LOG"
afirma "indicador fixo do corte: cita o indicador" grep -q 'sentinela/emergencia-ativa' "$TMP/o.txt"
rm -f "$LIB/sentinela/emergencia-ativa"
roda
igual "sem o corte, volta a ligar (sai com 0)" "0" "$rc"
afirma "sem o corte, o agente autorizado foi ligado" liga_no_log beto

fim

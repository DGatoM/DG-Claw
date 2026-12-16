#!/usr/bin/env bash
# Autorizacao de ligar no boot (lista branca): quem GRAVA (iniciar, criar, recriar), quem REVOGA antes de parar (parar,
# isolamento reprovado, falha de restricoes, remover, recriar, restaurar), a migracao (agente autorizar-ligados) e a conferencia
# periodica (agente conferir-autorizacoes). O boot em si esta em tests/cli/ligar-parados.sh.
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar

AUT="$LIB/sentinela/ligar-no-boot"
BLOQ="$LIB/sentinela/bloqueados"
FEITO="$DGCLAW_RAIZ/run/dgclaw/boot-agentes.feito"
ORDEM="$STUB_ESTADO/stop-ordem.log"
CASAS="$LIB/agentes"

roda() { : >"$STUB_LOG"; dgclaw agente ligar-parados >"$TMP/o.txt" 2>&1; }
liga_no_log() { grep -q "^podman start dgclaw-$1" "$STUB_LOG"; }
reinicia() {
    for f in "$STUB_ESTADO"/c-dgclaw-*; do echo exited >"$f"; done
    rm -f "$FEITO"; : >"$STUB_LOG"
}
estado_de() { cat "$STUB_ESTADO/c-dgclaw-$1"; }
ultimo_stop() { tail -n 1 "$ORDEM" 2>/dev/null; }

echo "criar grava a autorizacao"
criar_agente ana --nome "Ana"
afirma "a autorizacao existe" test -f "$AUT/ana"
igual "o arquivo e 600" "600" "$(stat -c %a "$AUT/ana")"
igual "a pasta e 700" "700" "$(stat -c %a "$AUT")"
afirma "tem o slug" grep -qx 'slug=ana' "$AUT/ana"
afirma "tem o ID completo do container" grep -qx 'container_id=idfalso-dgclaw-ana' "$AUT/ana"
afirma "tem a data da aprovacao (epoch)" grep -Eq '^aprovado_em=[0-9]+$' "$AUT/ana"
igual "so tres linhas" "3" "$(wc -l <"$AUT/ana")"
afirma "gravou o arquivo no disco (sync do arquivo)" grep -q "^sync -- $AUT/\.ana\." "$STUB_ESTADO/sync.log"
afirma "e a pasta (sync da pasta)" grep -qx "sync -- $AUT" "$STUB_ESTADO/sync.log"
nega "nao sobrou arquivo temporario" bash -c "ls -A '$AUT' | grep -q '^\\.ana\\.'"

echo "parar revoga ANTES do stop"
rm -f "$ORDEM"
dgclaw agente parar ana >/dev/null 2>&1
igual "o stop encontrou a autorizacao ja apagada" "stop dgclaw-ana sem-autorizacao" "$(ultimo_stop)"
nega "a autorizacao nao existe" test -e "$AUT/ana"

echo "iniciar grava no fim, e revoga antes de qualquer coisa"
dgclaw agente iniciar ana >/dev/null 2>&1
afirma "iniciar gravou" test -f "$AUT/ana"
echo exited >"$STUB_ESTADO/c-dgclaw-ana"
touch "$STUB_ESTADO/start-falha-dgclaw-ana"
dgclaw agente iniciar ana >"$TMP/o.txt" 2>&1
nega "iniciar que falha sai com codigo diferente de 0" test "$?" -eq 0
nega "iniciar que falha nao deixa autorizacao" test -e "$AUT/ana"
rm -f "$STUB_ESTADO/start-falha-dgclaw-ana"

echo "falha ao gravar: avisa que nao volta sozinho e NAO derruba o agente"
echo exited >"$STUB_ESTADO/c-dgclaw-ana"
rm -rf "$AUT"; : >"$AUT"
dgclaw agente iniciar ana >"$TMP/o.txt" 2>&1
igual "pasta impossivel: iniciar sai com 0" "0" "$?"
afirma "pasta impossivel: o agente esta de pe" grep -qx running "$STUB_ESTADO/c-dgclaw-ana"
afirma "pasta impossivel: avisa que nao volta sozinho depois de reiniciar" grep -q 'NAO vai voltar sozinho depois de reiniciar o servidor' "$TMP/o.txt"
rm -f "$AUT"; mkdir -p "$AUT"; chmod 700 "$AUT"
echo exited >"$STUB_ESTADO/c-dgclaw-ana"
touch "$STUB_ESTADO/sync-falha-arquivo"
dgclaw agente iniciar ana >"$TMP/o.txt" 2>&1
igual "sync que falha: iniciar sai com 0" "0" "$?"
nega "sync que falha: nao deixa autorizacao pela metade" test -e "$AUT/ana"
nega "sync que falha: nao sobra temporario" bash -c "ls -A '$AUT' | grep -q '^\\.ana\\.'"
afirma "sync que falha: avisa" grep -q 'NAO vai voltar sozinho' "$TMP/o.txt"
rm -f "$STUB_ESTADO/sync-falha-arquivo"
dgclaw agente iniciar ana >/dev/null 2>&1
afirma "voltando ao normal, iniciar grava" test -f "$AUT/ana"
echo exited >"$STUB_ESTADO/c-dgclaw-ana"
rm -f "$AUT/ana"; ln -s /tmp/inexistente-dgclaw "$AUT/ana"
dgclaw agente iniciar ana >"$TMP/o.txt" 2>&1
afirma "autorizacao antiga que e link: o iniciar a revoga (apaga o link) e grava um arquivo comum" test -f "$AUT/ana" -a ! -L "$AUT/ana"

echo "revogacao que falha: marca de bloqueio de reserva, a parada segue e o codigo de saida acusa"
dgclaw agente iniciar ana >/dev/null 2>&1
rm -f "$AUT/ana"; mkdir -p "$AUT/ana/dentro"
dgclaw agente parar ana >"$TMP/o.txt" 2>&1
nega "parar sai com codigo diferente de 0" test "$?" -eq 0
igual "o container parou mesmo assim" "exited" "$(estado_de ana)"
afirma "gravou a marca de bloqueio de reserva" test -s "$BLOQ/ana"
afirma "diz o que houve" grep -q 'nao consegui revogar a autorizacao de ligar no boot' "$TMP/o.txt"
reinicia
roda
nega "o boot nao liga o agente com a marca de reserva" liga_no_log ana
rm -rf "$AUT/ana" "$BLOQ/ana"

echo "isolamento reprovado: revoga antes de parar e grava o bloqueio"
rm -f "$ORDEM"
DGCLAW_ISOLAMENTO_CMD=false dgclaw agente criar caio --nome "Caio" >"$TMP/o.txt" 2>&1
nega "criar com isolamento reprovado sai com codigo diferente de 0" test "$?" -eq 0
nega "nao grava autorizacao" test -e "$AUT/caio"
afirma "grava a marca de bloqueio" test -s "$BLOQ/caio"
igual "o stop veio depois da revogacao" "stop dgclaw-caio sem-autorizacao" "$(ultimo_stop)"
igual "o container ficou parado" "exited" "$(estado_de caio)"
afirma "o boot nao liga (nem esta no registro)" bash -c "! jq -e '.agentes[] | select(.slug == \"caio\")' '$ETC/agentes.json'"
rm -f "$BLOQ/caio"; dgclaw agente remover caio --sim >/dev/null 2>&1 || true

echo "primeira reprovacao sem conseguir gravar a marca: sem autorizacao, o agente nao volta"
rm -rf "$BLOQ"; : >"$BLOQ"
DGCLAW_ISOLAMENTO_CMD=false dgclaw agente criar dora --nome "Dora" >"$TMP/o.txt" 2>&1
nega "sai com codigo diferente de 0" test "$?" -eq 0
nega "nao ha autorizacao" test -e "$AUT/dora"
igual "o container ficou parado" "exited" "$(estado_de dora)"
afirma "avisa que a marca nao foi gravada" grep -q 'sem a marca de bloqueio gravada' "$TMP/o.txt"
reinicia; roda
nega "o boot nao liga a dora" liga_no_log dora
rm -f "$BLOQ"; mkdir -p "$BLOQ"; chmod 700 "$BLOQ"
dgclaw agente remover dora --sim >/dev/null 2>&1 || true

echo "iniciar com marca de bloqueio: o teste e feito dentro da trava e so ele libera"
echo exited >"$STUB_ESTADO/c-dgclaw-ana"
printf 'o teste de isolamento falhou (codigo 1)\n2026-12-15 00:00:00 UTC\n' >"$BLOQ/ana"
DGCLAW_ISOLAMENTO_CMD=false dgclaw agente iniciar ana >"$TMP/o.txt" 2>&1
nega "teste reprovado: sai com codigo diferente de 0" test "$?" -eq 0
nega "teste reprovado: sem autorizacao" test -e "$AUT/ana"
afirma "teste reprovado: a marca fica" test -s "$BLOQ/ana"
igual "teste reprovado: o container esta parado" "exited" "$(estado_de ana)"
touch "$STUB_ESTADO/start-falha-dgclaw-ana"
DGCLAW_ISOLAMENTO_CMD=true dgclaw agente iniciar ana >"$TMP/o.txt" 2>&1
nega "etapa depois do start falha: sai com codigo diferente de 0" test "$?" -eq 0
nega "etapa depois do start falha: sem autorizacao" test -e "$AUT/ana"
rm -f "$STUB_ESTADO/start-falha-dgclaw-ana"
# restricoes ligadas e imagem sem suporte: a conferencia de dentro reprova DEPOIS do start, e o agente com bloqueio e contido
dgclaw agente restricoes ana --sem-bash sim >/dev/null 2>&1
printf 'x\n' >"$BLOQ/ana"
touch "$STUB_ESTADO/sem-suporte"
rm -f "$ORDEM"
DGCLAW_ISOLAMENTO_CMD=true dgclaw agente iniciar ana >"$TMP/o.txt" 2>&1
nega "conferencia de dentro reprova: sai com codigo diferente de 0" test "$?" -eq 0
nega "conferencia de dentro reprova: sem autorizacao" test -e "$AUT/ana"
igual "conferencia de dentro reprova: o container esta parado" "exited" "$(estado_de ana)"
igual "conferencia de dentro reprova: o stop veio sem autorizacao" "stop dgclaw-ana sem-autorizacao" "$(ultimo_stop)"
rm -f "$STUB_ESTADO/sem-suporte"
dgclaw agente restricoes ana --sem-bash nao >/dev/null 2>&1
rm -f "$LIB/agentes/ana/runner/restricoes-suporte.pendente"
DGCLAW_ISOLAMENTO_CMD=true dgclaw agente iniciar ana >"$TMP/o.txt" 2>&1
igual "teste aprovado: sai com 0" "0" "$?"
nega "teste aprovado: a marca de bloqueio saiu" test -e "$BLOQ/ana"
afirma "teste aprovado: grava a autorizacao" test -f "$AUT/ana"
echo exited >"$STUB_ESTADO/c-dgclaw-ana"
DGCLAW_ISOLAMENTO_CMD=false dgclaw agente iniciar ana >/dev/null 2>&1
igual "sem marca o iniciar nao chama o teste (liga mesmo com o teste falhando)" "0" "$?"

echo "falha de restricoes (conferencia de dentro) revoga antes de parar"
dgclaw agente restricoes ana --sem-bash sim >/dev/null 2>&1
echo exited >"$STUB_ESTADO/c-dgclaw-ana"
touch "$STUB_ESTADO/sem-suporte"
rm -f "$ORDEM"
dgclaw agente iniciar ana >"$TMP/o.txt" 2>&1
nega "iniciar sai com codigo diferente de 0" test "$?" -eq 0
nega "sem autorizacao" test -e "$AUT/ana"
igual "o stop veio depois da revogacao" "stop dgclaw-ana sem-autorizacao" "$(ultimo_stop)"
rm -f "$STUB_ESTADO/sem-suporte"
dgclaw agente restricoes ana --sem-bash nao >/dev/null 2>&1
rm -f "$LIB/agentes/ana/runner/restricoes-suporte.pendente"
dgclaw agente iniciar ana >/dev/null 2>&1
afirma "depois de resolvido, o iniciar autoriza de novo" test -f "$AUT/ana"

echo "remover revoga; erro do podman nao e 'nao existe'"
touch "$STUB_ESTADO/exists-erro"
dgclaw agente remover ana --sim >"$TMP/o.txt" 2>&1
nega "podman container exists com 125: remover falha" test "$?" -eq 0
afirma "nada foi apagado: a casa continua" test -d "$CASAS/ana/home"
afirma "nada foi apagado: o registro continua" jq -e '.agentes[] | select(.slug == "ana")' "$ETC/agentes.json"
afirma "nada foi apagado: a autorizacao continua" test -f "$AUT/ana"
afirma "diz o codigo e o que fazer" grep -q 'codigo 125' "$TMP/o.txt"
rm -f "$STUB_ESTADO/exists-erro"
criar_agente beto --nome "Beto"
rm -f "$ORDEM"
dgclaw agente remover beto --sim >/dev/null 2>&1
igual "remover sai com 0" "0" "$?"
nega "remover apagou a autorizacao" test -e "$AUT/beto"
igual "e o stop veio depois" "stop dgclaw-beto sem-autorizacao" "$(ultimo_stop)"

echo "recriar revoga antes do stop e regrava no fim"
echo imagem-v2 >"$STUB_ESTADO/imagem-id"
rm -f "$ORDEM"
dgclaw agente recriar ana >"$TMP/o.txt" 2>&1
igual "recriar sai com 0" "0" "$?"
igual "o stop do container velho veio sem autorizacao" "stop dgclaw-ana sem-autorizacao" "$(ultimo_stop)"
afirma "regravou a autorizacao no fim" test -f "$AUT/ana"
echo imagem-v3 >"$STUB_ESTADO/imagem-id"
printf 'x\n' >"$BLOQ/ana"
DGCLAW_ISOLAMENTO_CMD=false dgclaw agente recriar ana >"$TMP/o.txt" 2>&1
nega "recriar com marca e teste reprovado: sai com codigo diferente de 0" test "$?" -eq 0
nega "recriar com marca e teste reprovado: sem autorizacao" test -e "$AUT/ana"
igual "recriar com marca e teste reprovado: o container esta parado" "exited" "$(estado_de ana)"
rm -f "$BLOQ/ana"
dgclaw agente iniciar ana >/dev/null 2>&1

echo "migracao: so quem esta ligado e aprovado ganha autorizacao"
criar_agente beto --nome "Beto"
criar_agente caio --nome "Caio"
criar_agente dora --nome "Dora"
criar_agente eva --nome "Eva"
# A: ana, ligada e aprovada. B: beto, parado pelo dono. C: caio, com bloqueio. D: dora, ligada mas a conferencia reprova.
# E: eva, ligada com pendencia de restricoes.
rm -f "$AUT"/* "$LIB"/agentes/*/runner/*.pendente
dgclaw agente parar beto >/dev/null 2>&1
printf 'o teste de isolamento falhou (codigo 1)\n2026-12-15 00:00:00 UTC\n' >"$BLOQ/caio"
dgclaw agente restricoes dora --sem-bash sim >/dev/null 2>&1
touch "$STUB_ESTADO/sem-suporte"
touch "$LIB/agentes/eva/runner/restricoes-suporte.pendente"
: >"$STUB_LOG"; rm -f "$ORDEM"
dgclaw agente autorizar-ligados >"$TMP/o.txt" 2>&1
igual "migracao sai com 0" "0" "$?"
afirma "A ganhou autorizacao" test -f "$AUT/ana"
nega "B (parado pelo dono) nao ganhou" test -e "$AUT/beto"
nega "C (bloqueio) nao ganhou" test -e "$AUT/caio"
nega "D (conferencia reprova) nao ganhou" test -e "$AUT/dora"
nega "E (pendencia) nao ganhou" test -e "$AUT/eva"
igual "D continua ligada: a migracao nao para ninguem" "running" "$(estado_de dora)"
nega "nenhum stop durante a migracao" grep -q '^podman stop' "$STUB_LOG"
afirma "D: explica o que fazer" grep -q 'agente dora: a conferencia de dentro reprovou' "$TMP/o.txt"
afirma "resumo conta 1 autorizado" grep -q '1 autorizado(s) agora' "$TMP/o.txt"
dgclaw agente autorizar-ligados >"$TMP/o.txt" 2>&1
afirma "idempotente: ja autorizado" grep -q 'agente ana: ja estava autorizado' "$TMP/o.txt"
echo "reinicio depois da migracao"
reinicia
roda
afirma "so a A liga" liga_no_log ana
nega "B nao liga" liga_no_log beto
nega "C nao liga" liga_no_log caio
nega "D nao liga" liga_no_log dora
nega "E nao liga" liga_no_log eva
rm -f "$STUB_ESTADO/sem-suporte" "$BLOQ/caio" "$LIB/agentes/eva/runner/restricoes-suporte.pendente"
echo "migracao recusada por motivo global"
mkdir -p "$LIB/sentinela"; : >"$LIB/sentinela/emergencia-ativa"
rm -f "$AUT"/*
echo running >"$STUB_ESTADO/c-dgclaw-ana"
dgclaw agente autorizar-ligados >"$TMP/o.txt" 2>&1
igual "com corte marcado: sai com 0" "0" "$?"
nega "com corte marcado: ninguem ganha autorizacao" test -e "$AUT/ana"
afirma "com corte marcado: explica" grep -q 'nao autorizei nenhum agente' "$TMP/o.txt"
rm -f "$LIB/sentinela/emergencia-ativa"

echo "conferir-autorizacoes"
dgclaw agente iniciar ana >/dev/null 2>&1
dgclaw agente iniciar dora >/dev/null 2>&1
echo exited >"$STUB_ESTADO/c-dgclaw-ana"
rm -f "$FEITO"
DGCLAW_BTIME_TESTE="$(( $(date +%s) + 100000 ))" dgclaw agente conferir-autorizacoes >"$TMP/o.txt" 2>&1
igual "sem o marcador do boot: sai com 0" "0" "$?"
afirma "sem o marcador do boot: nao revoga nada" test -f "$AUT/ana"
mkdir -p "$(dirname "$FEITO")"; : >"$FEITO"
dgclaw agente conferir-autorizacoes >"$TMP/o.txt" 2>&1
igual "container parado: sai com 0" "0" "$?"
nega "container parado: revoga" test -e "$AUT/ana"
afirma "container parado: registra o motivo" grep -q "agente ana: revoguei a autorizacao de ligar no boot: o container esta 'exited'" "$TMP/o.txt"
afirma "container de pe: mantem" test -f "$AUT/dora"
echo outro-id >"$STUB_ESTADO/id-dgclaw-dora"
dgclaw agente conferir-autorizacoes >"$TMP/o.txt" 2>&1
nega "ID trocado: revoga" test -e "$AUT/dora"
afirma "ID trocado: registra o motivo" grep -q 'o container foi trocado' "$TMP/o.txt"
rm -f "$STUB_ESTADO/id-dgclaw-dora"
dgclaw agente iniciar ana >/dev/null 2>&1
echo exited >"$STUB_ESTADO/c-dgclaw-ana"
mkdir -p "$ETC/travas/agentes"; : >"$ETC/travas/agentes/ana.lock"
flock -x "$ETC/travas/agentes/ana.lock" sleep 4 &
sleep 1
dgclaw agente conferir-autorizacoes >"$TMP/o.txt" 2>&1
afirma "trava ocupada: pula o agente" test -f "$AUT/ana"
afirma "trava ocupada: diz que confere na proxima rodada" grep -q 'a trava dele esta ocupada' "$TMP/o.txt"
wait
echo "autorizacao que nao serve tambem sai"
printf 'lixo\n' >"$AUT/dora"
echo running >"$STUB_ESTADO/c-dgclaw-dora"
dgclaw agente conferir-autorizacoes >"$TMP/o.txt" 2>&1
nega "conteudo estragado: revoga" test -e "$AUT/dora"

fim

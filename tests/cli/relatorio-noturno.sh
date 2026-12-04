#!/usr/bin/env bash
# dgclaw relatorio-noturno: configurar, estado, ligar, desligar e rodar --ensaio, numa raiz falsa e com systemctl de mentira.
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar

CONF="$ETC/relatorio-noturno.conf"
UNIDADES="$DGCLAW_RAIZ/etc/systemd/system"
export DGCLAW_RELATORIO_TESTE=1
mkdir -p "$DGCLAW_RAIZ/opt/dgclaw/app" "$UNIDADES"
printf '1.2.3\n' >"$DGCLAW_RAIZ/opt/dgclaw/app/VERSION"
printf '{"versao":1,"agentes":[]}\n' >"$ETC/agentes.json"

echo "ligar sem unidade e sem destino"
nega "ligar sem a unidade instalada explica e falha" dgclaw relatorio-noturno ligar
: >"$UNIDADES/dgclaw-relatorio-noturno.timer"
dgclaw relatorio-noturno ligar >"$TMP/o.txt" 2>&1
igual "ligar sem destino configurado sai com 1" "1" "$?"
afirma "diz o que fazer" grep -q 'configurar --perguntar' "$TMP/o.txt"
nega "e nao liga o timer" grep -q 'enable --now dgclaw-relatorio-noturno.timer' "$STUB_LOG"

echo "configurar"
printf '# da Marta\nLINHA_DA_MARTA=oi\n' >"$CONF"; chmod 600 "$CONF"
printf 'APELIDO_SERVIDOR=cliente-01\nDESTINO_URL=http://127.0.0.1:9/x\nHORA=03:10\n' | dgclaw relatorio-noturno configurar >"$TMP/o.txt" 2>&1
igual "configurar pela entrada padrao sai com 0" "0" "$?"
afirma "a linha alheia sobreviveu" grep -qx 'LINHA_DA_MARTA=oi' "$CONF"
afirma "o comentario sobreviveu" grep -qx '# da Marta' "$CONF"
afirma "a chave nova entrou" grep -qx 'APELIDO_SERVIDOR=cliente-01' "$CONF"
igual "o arquivo continua 600" "600" "$(stat -c %a "$CONF")"
printf 'DESTINO_URL=http://exemplo.org/x\n' | dgclaw relatorio-noturno configurar >"$TMP/o.txt" 2>&1
igual "configurar com http:// sai com 1" "1" "$?"
afirma "a mensagem pede https" grep -q 'https://' "$TMP/o.txt"

echo "ligar e desligar"
dgclaw relatorio-noturno ligar >"$TMP/o.txt" 2>&1
igual "ligar com destino sai com 0" "0" "$?"
afirma "liga o timer" grep -q 'systemctl enable --now dgclaw-relatorio-noturno.timer' "$STUB_LOG"
HORA="$UNIDADES/dgclaw-relatorio-noturno.timer.d/90-hora.conf"
afirma "grava a hora escolhida" grep -q 'OnCalendar=\*-\*-\* 03:10:00' "$HORA"
dgclaw relatorio-noturno desligar >"$TMP/o.txt" 2>&1
igual "desligar sai com 0" "0" "$?"
afirma "desliga o timer" grep -q 'systemctl disable --now dgclaw-relatorio-noturno.timer' "$STUB_LOG"
afirma "a configuracao continua guardada" grep -qx 'APELIDO_SERVIDOR=cliente-01' "$CONF"

echo "rodar --ensaio e estado"
dgclaw relatorio-noturno rodar --ensaio >"$TMP/o.txt" 2>&1
igual "rodar --ensaio sai com 0" "0" "$?"
afirma "mostra o apelido" grep -q '"apelido": "cliente-01"' "$TMP/o.txt"
afirma "diz que nao enviou" grep -q 'nada foi enviado' "$TMP/o.txt"
dgclaw relatorio-noturno estado >"$TMP/o.txt" 2>&1
igual "estado sai com 0" "0" "$?"
afirma "estado mostra o apelido" grep -q 'cliente-01' "$TMP/o.txt"
nega "estado nao mostra o endereco do destino" grep -q '127.0.0.1' "$TMP/o.txt"
nega "subcomando inexistente falha" dgclaw relatorio-noturno xpto

fim

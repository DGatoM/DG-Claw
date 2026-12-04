#!/usr/bin/env bash
# Casos do instalador para o relatorio noturno de uso (docs/RELATORIO-NOTURNO.md): as unidades nascem, o envio vem DESLIGADO,
# e atualizar nao liga, nao desliga e nao reescreve o que a pessoa escolheu. Carregado por tests/instalador/rodar.sh.

caso_relatorio_noturno_instala_unidades_e_nao_liga() {
    novo_cenario
    afirma "a instalacao termina" instalacao_basica
    local u="$RAIZ/etc/systemd/system" t s
    t="$u/dgclaw-relatorio-noturno.timer"
    s="$u/dgclaw-relatorio-noturno.service"
    afirma "servico existe" test -f "$s"
    afirma "servico roda o motor com python3 -I" tem "$s" "ExecStart=/usr/bin/python3 -I /opt/dgclaw/app/scripts/relatorio-noturno/relatorio.py rodar"
    afirma "servico e oneshot como root" tem "$s" "Type=oneshot"
    for linha in "OnCalendar=*-*-* 02:30:00" "Persistent=true" "RandomizedDelaySec=15min" "Unit=dgclaw-relatorio-noturno.service" "WantedBy=timers.target"; do
        afirma "timer tem $linha" tem "$t" "$linha"
    done
    nega "o instalador nao liga o timer" tem "$STUB_LOG" "dgclaw-relatorio-noturno.timer"
    nega "nem inicia o servico" tem "$STUB_LOG" "dgclaw-relatorio-noturno.service"
    local c="$RAIZ/etc/dgclaw/relatorio-noturno.conf"
    afirma "relatorio-noturno.conf criado" test -f "$c"
    afirma "com modo 600" modo_e "$c" 600
    nega "sem segredo nenhum" grep -Eq '^(DESTINO_TOKEN|TELEGRAM_TOKEN|DESTINO_URL)=.+' "$c"
    afirma "pasta de estado com modo 700" modo_e "$RAIZ/var/lib/dgclaw/relatorio-noturno" 700
    limpar_cenario
}

caso_relatorio_noturno_atualizar_nao_toca_no_conf_nem_no_horario() {
    novo_cenario
    mkdir -p "$RAIZ/etc/dgclaw" "$RAIZ/etc/systemd/system/dgclaw-relatorio-noturno.timer.d"
    printf '# da Marta\nLINHA_DA_MARTA=oi\nAPELIDO_SERVIDOR=cliente-01\nHORA=03:45\n' >"$RAIZ/etc/dgclaw/relatorio-noturno.conf"
    chmod 600 "$RAIZ/etc/dgclaw/relatorio-noturno.conf"
    cp "$RAIZ/etc/dgclaw/relatorio-noturno.conf" "$TMP/conf.antes"
    printf '[Timer]\nOnCalendar=\nOnCalendar=*-*-* 03:45:00\n' >"$RAIZ/etc/systemd/system/dgclaw-relatorio-noturno.timer.d/90-hora.conf"
    cp "$RAIZ/etc/systemd/system/dgclaw-relatorio-noturno.timer.d/90-hora.conf" "$TMP/hora.antes"
    afirma "a instalacao termina" instalacao_basica
    afirma "o .conf da pessoa ficou identico" cmp -s "$TMP/conf.antes" "$RAIZ/etc/dgclaw/relatorio-noturno.conf"
    afirma "o horario escolhido ficou identico" cmp -s "$TMP/hora.antes" "$RAIZ/etc/systemd/system/dgclaw-relatorio-noturno.timer.d/90-hora.conf"
    afirma "a atualizacao (instalador de novo) termina" instalacao_basica
    afirma "e o .conf segue identico" cmp -s "$TMP/conf.antes" "$RAIZ/etc/dgclaw/relatorio-noturno.conf"
    nega "o instalador nunca liga nem desliga o timer" tem "$STUB_LOG" "relatorio-noturno.timer"
    nega "a atualizacao nao diz que o relatorio esta DESLIGADO" tem "$SAIDA" "instalado e DESLIGADO"
    afirma "diz que a escolha anterior foi preservada" tem "$SAIDA" "escolha anterior"
    limpar_cenario
}

caso_relatorio_noturno_ensaio_so_descreve() {
    novo_cenario
    afirma "o ensaio termina" instalar "$PAINEL_PW" --usuario maria --provedor claude --ensaio
    afirma "anuncia a unidade do relatorio" tem "$SAIDA" "dgclaw-relatorio-noturno.service"
    afirma "a raiz continua vazia" vazio "$RAIZ"
    limpar_cenario
}

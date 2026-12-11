# shellcheck shell=bash
# Casos do noVNC: a Tela do agente e servida pelo Web a partir do pacote novnc do servidor, e o
# instalador precisa instala-lo sem nunca derrubar a instalacao.

caso_novnc_e_instalado_pelo_instalador() {
    novo_cenario
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "apt instalou o novnc" grep -qE '^apt-get install -y .*novnc' "$STUB_LOG"
    limpar_cenario
}

caso_novnc_ja_instalado_nao_reinstala() {
    novo_cenario
    EXTRA_ENV+=("DGCLAW_STUB_INSTALADOS=novnc")
    mkdir -p "$RAIZ/usr/share/novnc/app"
    echo '<html></html>' >"$RAIZ/usr/share/novnc/vnc.html"
    echo '// ui' >"$RAIZ/usr/share/novnc/app/ui.js"
    afirma "a instalacao termina com sucesso" instalacao_basica
    nega "apt nao deve instalar o novnc de novo" grep -qE '^apt-get install .*novnc' "$STUB_LOG"
    afirma "diz que o novnc ja estava" tem "$SAIDA" "noVNC ja instalado"
    limpar_cenario
}

caso_novnc_instalado_mas_incompleto_reinstala() {
    novo_cenario
    EXTRA_ENV+=("DGCLAW_STUB_INSTALADOS=novnc")
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "apt reinstalou o novnc" grep -qE '^apt-get install .*--reinstall .*novnc' "$STUB_LOG"
    limpar_cenario
}

caso_novnc_com_arquivos_vazios_reinstala() {
    novo_cenario
    EXTRA_ENV+=("DGCLAW_STUB_INSTALADOS=novnc")
    mkdir -p "$RAIZ/usr/share/novnc/app"
    : >"$RAIZ/usr/share/novnc/vnc.html"
    : >"$RAIZ/usr/share/novnc/app/ui.js"
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "apt reinstalou o novnc com os dois arquivos vazios" grep -qE '^apt-get install .*--reinstall .*novnc' "$STUB_LOG"
    limpar_cenario
}

caso_novnc_com_um_arquivo_vazio_reinstala() {
    novo_cenario
    EXTRA_ENV+=("DGCLAW_STUB_INSTALADOS=novnc")
    mkdir -p "$RAIZ/usr/share/novnc/app"
    echo '<html></html>' >"$RAIZ/usr/share/novnc/vnc.html"
    : >"$RAIZ/usr/share/novnc/app/ui.js"
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "apt reinstalou o novnc com o ui.js vazio" grep -qE '^apt-get install .*--reinstall .*novnc' "$STUB_LOG"
    limpar_cenario
}

caso_novnc_com_falha_do_apt_avisa_e_segue() {
    novo_cenario
    EXTRA_ENV+=("DGCLAW_STUB_APT_FALHA=novnc")
    afirma "a instalacao termina mesmo com o apt do novnc falhando" instalacao_basica
    afirma "o aviso diz o que rodar" tem "$SAIDA" "apt-get install -y novnc"
    afirma "o resto da instalacao seguiu (dgclaw.env)" test -f "$RAIZ/etc/dgclaw/dgclaw.env"
    limpar_cenario
}

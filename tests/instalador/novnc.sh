# shellcheck shell=bash
# Casos do noVNC: a Tela do agente e servida pelo Web a partir do pacote novnc do servidor, e o
# instalador precisa instala-lo sem nunca derrubar a instalacao.

# Cria o noVNC completo, todos os arquivos conferidos pelo instalador e nao vazios.
criar_novnc_integro() {
    local base="$RAIZ/usr/share/novnc" arq
    for arq in vnc.html app/ui.js app/webutil.js app/localization.js core/rfb.js core/util/browser.js \
        core/util/events.js core/util/logging.js core/input/keyboard.js core/input/keysym.js core/input/keysymdef.js; do
        mkdir -p "$base/$(dirname "$arq")"
        echo '// conteudo' >"$base/$arq"
    done
}

caso_novnc_e_instalado_pelo_instalador() {
    novo_cenario
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "apt instalou o novnc" grep -qE '^apt-get install -y .*novnc' "$STUB_LOG"
    limpar_cenario
}

caso_novnc_ja_instalado_nao_reinstala() {
    novo_cenario
    EXTRA_ENV+=("DGCLAW_STUB_INSTALADOS=novnc")
    criar_novnc_integro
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
    criar_novnc_integro
    : >"$RAIZ/usr/share/novnc/vnc.html"
    : >"$RAIZ/usr/share/novnc/app/ui.js"
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "apt reinstalou o novnc com os dois arquivos vazios" grep -qE '^apt-get install .*--reinstall .*novnc' "$STUB_LOG"
    limpar_cenario
}

caso_novnc_com_um_arquivo_vazio_reinstala() {
    novo_cenario
    EXTRA_ENV+=("DGCLAW_STUB_INSTALADOS=novnc")
    criar_novnc_integro
    : >"$RAIZ/usr/share/novnc/app/ui.js"
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "apt reinstalou o novnc com o ui.js vazio" grep -qE '^apt-get install .*--reinstall .*novnc' "$STUB_LOG"
    limpar_cenario
}

caso_novnc_sem_um_modulo_do_ui_reinstala() {
    novo_cenario
    EXTRA_ENV+=("DGCLAW_STUB_INSTALADOS=novnc")
    criar_novnc_integro
    rm "$RAIZ/usr/share/novnc/core/rfb.js"
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "apt reinstalou o novnc sem o core/rfb.js" grep -qE '^apt-get install .*--reinstall .*novnc' "$STUB_LOG"
    afirma "o aviso diz qual arquivo faltou" tem "$SAIDA" "core/rfb.js"
    limpar_cenario
}

caso_novnc_com_dpkg_v_apontando_arquivo_reinstala() {
    novo_cenario
    EXTRA_ENV+=("DGCLAW_STUB_INSTALADOS=novnc" "DGCLAW_STUB_DPKG_V=missing     /usr/share/novnc/core/websock.js")
    criar_novnc_integro
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "apt reinstalou o novnc" grep -qE '^apt-get install .*--reinstall .*novnc' "$STUB_LOG"
    afirma "o aviso diz qual arquivo o dpkg apontou" tem "$SAIDA" "core/websock.js"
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

caso_novnc_com_dpkg_v_falhando_sem_saida_avisa_e_nao_reinstala() {
    novo_cenario
    EXTRA_ENV+=("DGCLAW_STUB_INSTALADOS=novnc" "DGCLAW_STUB_DPKG_V_RC=2")
    criar_novnc_integro
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "o aviso diz que nao deu para conferir" tem "$SAIDA" "nao deu para conferir o pacote noVNC"
    afirma "o aviso diz como reinstalar" tem "$SAIDA" "apt-get install --reinstall novnc"
    nega "apt nao reinstala por isso" grep -qE '^apt-get install .*novnc' "$STUB_LOG"
    limpar_cenario
}

caso_novnc_com_arquivo_alterado_avisa_e_nao_reinstala() {
    novo_cenario
    EXTRA_ENV+=("DGCLAW_STUB_INSTALADOS=novnc" "DGCLAW_NOVNC_DONO=$(id -un)" "DGCLAW_STUB_DPKG_V=??5??????   /usr/share/novnc/vnc.html")
    criar_novnc_integro
    afirma "a instalacao termina com sucesso" instalacao_basica
    nega "apt nao reinstala por arquivo alterado" grep -qE '^apt-get install .*--reinstall' "$STUB_LOG"
    afirma "o aviso cita o vnc.html" tem "$SAIDA" "/usr/share/novnc/vnc.html"
    afirma "o aviso diz que foi alterado" tem "$SAIDA" "foram alterados"
    limpar_cenario
}

caso_novnc_com_escrita_de_grupo_avisa_permissao() {
    novo_cenario
    EXTRA_ENV+=("DGCLAW_STUB_INSTALADOS=novnc" "DGCLAW_NOVNC_DONO=$(id -un)")
    criar_novnc_integro
    chmod g+w "$RAIZ/usr/share/novnc/app/ui.js"
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "o aviso cita o app/ui.js" tem "$SAIDA" "app/ui.js"
    afirma "o aviso diz o conserto" tem "$SAIDA" "chmod go-w"
    limpar_cenario
}

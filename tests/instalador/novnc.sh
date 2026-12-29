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

caso_novnc_ja_instalado_nao_confere_nem_reinstala() {
    novo_cenario
    EXTRA_ENV+=("DGCLAW_STUB_INSTALADOS=novnc")
    criar_novnc_integro
    afirma "a instalacao termina com sucesso" instalacao_basica
    nega "apt nao instala o novnc de novo" grep -qE '^apt-get install .*novnc' "$STUB_LOG"
    nega "dpkg -V nao e chamado" grep -qE '^dpkg -V' "$STUB_LOG"
    afirma "mostra o ok" tem "$SAIDA" "noVNC ja instalado (a Tela confere os arquivos do pacote ao ser aberta)"
    limpar_cenario
}

caso_novnc_pasta_manual_sem_pacote_nao_instala_por_cima() {
    novo_cenario
    mkdir -p "$RAIZ/usr/share/novnc"
    echo 'feito a mao' >"$RAIZ/usr/share/novnc/outro.html"
    afirma "a instalacao termina com sucesso" instalacao_basica
    nega "apt nao e chamado para o novnc" grep -qE '^apt-get install .*novnc' "$STUB_LOG"
    afirma "mostra o aviso sem afirmar a origem" tem "$SAIDA" "existe um /usr/share/novnc sem o pacote novnc registrado"
    afirma "o aviso aponta a secao do doc" tem "$SAIDA" "Reparo do noVNC"
    nega "o aviso nao traz comando de remover" grep -qE 'rm -|remova' "$SAIDA"
    nega "o aviso nao lista nome de arquivo" grep -qF "outro.html" "$SAIDA"
    afirma "o arquivo sobreviveu" grep -q "feito a mao" "$RAIZ/usr/share/novnc/outro.html"
    limpar_cenario
}

caso_novnc_link_simbolico_sem_pacote_nao_instala_por_cima() {
    novo_cenario
    mkdir -p "$RAIZ/usr/share" "$TMP/outro-novnc"
    ln -s "$TMP/outro-novnc" "$RAIZ/usr/share/novnc"
    afirma "a instalacao termina com sucesso" instalacao_basica
    nega "apt nao e chamado para o novnc" grep -qE '^apt-get install .*novnc' "$STUB_LOG"
    afirma "mostra o aviso" tem "$SAIDA" "existe um /usr/share/novnc sem o pacote novnc registrado"
    afirma "o aviso aponta a secao do doc" tem "$SAIDA" "Reparo do noVNC"
    limpar_cenario
}

caso_novnc_pasta_vazia_sem_pacote_tambem_nao_instala() {
    novo_cenario
    mkdir -p "$RAIZ/usr/share/novnc"
    afirma "a instalacao termina com sucesso" instalacao_basica
    nega "apt nao e chamado para o novnc" grep -qE '^apt-get install .*novnc' "$STUB_LOG"
    afirma "mostra o aviso" tem "$SAIDA" "existe um /usr/share/novnc sem o pacote novnc registrado"
    afirma "o aviso aponta a secao do doc" tem "$SAIDA" "Reparo do noVNC"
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

caso_novnc_retido_hold_nao_chama_apt() {
    novo_cenario
    EXTRA_ENV+=("DGCLAW_STUB_NOVNC_STATUS=hold ok installed")
    criar_novnc_integro
    afirma "a instalacao termina com sucesso" instalacao_basica
    nega "apt nao e chamado para o novnc" grep -qE '^apt-get install .*novnc' "$STUB_LOG"
    afirma "mostra o ok com a retencao mantida" tem "$SAIDA" "a retencao foi mantida"
    limpar_cenario
}

caso_novnc_instalacao_interrompida_avisa_e_nao_chama_apt() {
    novo_cenario
    EXTRA_ENV+=("DGCLAW_STUB_NOVNC_STATUS=install ok unpacked")
    afirma "a instalacao termina com sucesso" instalacao_basica
    nega "apt nao e chamado para o novnc" grep -qE '^apt-get install .*novnc' "$STUB_LOG"
    afirma "o aviso cita o estado" tem "$SAIDA" "Status: install ok unpacked"
    afirma "o aviso aponta a secao do doc" tem "$SAIDA" "Reparo do noVNC"
    limpar_cenario
}

caso_novnc_consulta_do_dpkg_falha_avisa_e_nao_chama_apt() {
    novo_cenario
    EXTRA_ENV+=("DGCLAW_STUB_DPKGQ_ERRO=1")
    afirma "a instalacao termina com sucesso" instalacao_basica
    nega "apt nao e chamado para o novnc" grep -qE '^apt-get install .*novnc' "$STUB_LOG"
    afirma "o aviso diz que nao deu para consultar" tem "$SAIDA" "nao deu para consultar o estado do pacote noVNC"
    afirma "o aviso aponta a secao do doc" tem "$SAIDA" "Reparo do noVNC"
    limpar_cenario
}

caso_novnc_so_config_restante_sem_pasta_instala() {
    novo_cenario
    EXTRA_ENV+=("DGCLAW_STUB_NOVNC_STATUS=deinstall ok config-files")
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "apt instalou o novnc" grep -qE '^apt-get install -y .*novnc' "$STUB_LOG"
    limpar_cenario
}

caso_novnc_sem_registro_e_sem_pasta_instala() {
    novo_cenario
    afirma "a instalacao termina com sucesso" instalacao_basica
    afirma "apt instalou o novnc" grep -qE '^apt-get install -y .*novnc' "$STUB_LOG"
    limpar_cenario
}

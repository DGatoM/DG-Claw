# shellcheck shell=bash
# shellcheck disable=SC2034,SC2016
# Casos da CONSULTA DE VERSAO do install.sh (lib/conferir-copia.sh), carregado com source por rodar.sh: numa
# instalacao NOVA feita de um clone oficial, o instalador avisa se a pasta e mais velha que a ultima tag, sem
# nunca mudar a pasta. Remoto e clone sao locais (nada vai para a rede): o gancho DGCLAW_URL_OFICIAL aponta a
# "URL oficial" para o remoto falso e so vale com DGCLAW_RAIZ definida.

git_t() { git -c user.name=teste -c user.email=teste@exemplo.org -c commit.gpgsign=false -c tag.gpgsign=false "$@"; }

# cenario_git: FALSO vira um clone git de um remoto falso, com um commit e a tag v1.0.0.
cenario_git() {
    novo_cenario
    REMOTO="$TMP/remoto.git"; SEMENTE="$TMP/semente"
    git init -q --bare -b main "$REMOTO"
    mkdir "$SEMENTE"
    ( cd "$FALSO" && tar --exclude=./.git --exclude=./tests --exclude=./web/node_modules -cf - . ) | ( cd "$SEMENTE" && tar -xf - )
    printf '1.0.0\n' >"$SEMENTE/VERSION"
    git_t -C "$SEMENTE" init -q -b main
    git_t -C "$SEMENTE" add -A
    git_t -C "$SEMENTE" commit -q -m "versao 1.0.0"
    git_t -C "$SEMENTE" tag -a v1.0.0 -m v1.0.0
    git_t -C "$SEMENTE" remote add origin "$REMOTO"
    git_t -C "$SEMENTE" push -q origin main v1.0.0
    rm -rf "$FALSO"
    git_t clone -q "$REMOTO" "$FALSO"
    EXTRA_ENV+=("DGCLAW_URL_OFICIAL=$REMOTO")
}

# publicar_tag <nome>: uma tag anotada nova no remoto.
publicar_tag() {
    git_t -C "$SEMENTE" tag -a "$1" -m "$1"
    git_t -C "$SEMENTE" push -q origin "refs/tags/$1"
}

# foto_da_pasta: HEAD, refs e todos os arquivos (inclusive o .git), com modo, dono, data e conteudo.
foto_da_pasta() {
    git -c safe.directory="$FALSO" -C "$FALSO" rev-parse HEAD
    git -c safe.directory="$FALSO" -C "$FALSO" for-each-ref
    find "$FALSO" -printf '%P %y %m %u %s %T@ %l\n' | sort
    find "$FALSO" -type f -exec sha256sum {} + | sort
}

nao_consultou() { nega "$1: nenhuma linha da consulta" tem "$SAIDA" "versao da pasta"; }

caso_conferir_pasta_velha_avisa_instala_a_copia_e_nao_muda_nada_nela() {
    cenario_git
    printf '1.1.0\n' >"$SEMENTE/VERSION"; echo novo >"$SEMENTE/NOVIDADE"
    git_t -C "$SEMENTE" add -A; git_t -C "$SEMENTE" commit -q -m "versao 1.1.0"
    git_t -C "$SEMENTE" push -q origin main
    publicar_tag v1.1.0
    local antes; antes="$(foto_da_pasta)"
    afirma "a instalacao termina" instalacao_basica
    igual "$(foto_da_pasta)" "$antes" || { echo "      FALHOU: a pasta mudou (HEAD, refs ou arquivos)"; FALHAS=$((FALHAS + 1)); }
    afirma "avisa as duas versoes" tem "$SAIDA" "versao da pasta: 1.0.0. A versao mais nova lancada e a 1.1.0."
    afirma "orienta pelo INSTALL.md com a versao nova" tem "$SAIDA" "com a versao v1.1.0"
    afirma "instalou a copia da pasta" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_VERSAO=1.0.0"
    nega "nada do remoto chegou ao programa" test -e "$RAIZ/opt/dgclaw/app/NOVIDADE"
    afirma "a mensagem final mostra versao e commit" tem "$SAIDA" "Versao:   1.0.0 (clone no commit $(git -c safe.directory="$FALSO" -C "$FALSO" rev-parse --short=7 HEAD))"
    limpar_cenario
}

caso_conferir_em_dia_ou_a_frente_da_ultima_tag_diz_em_uma_linha() {
    local v
    for v in 1.0.0 1.0.1; do
        cenario_git
        printf '%s\n' "$v" >"$FALSO/VERSION"
        afirma "$v: a instalacao termina" instalacao_basica
        afirma "$v: em dia" tem "$SAIDA" "versao da pasta: $v, em dia com a ultima lancada."
        igual "$(contar "$SAIDA" 'versao da pasta')" 1 || { echo "      FALHOU: mais de uma linha"; FALHAS=$((FALHAS + 1)); }
        limpar_cenario
    done
}

caso_conferir_compara_por_numero_e_ignora_tag_fora_do_formato() {
    cenario_git
    publicar_tag v1.9.0
    publicar_tag v1.10.0
    publicar_tag v9.9.9-SEGREDO
    publicar_tag v8.0.0.1
    publicar_tag vSEGREDO
    publicar_tag v99999.0.0
    afirma "a instalacao termina" instalacao_basica
    afirma "a maior e a 1.10.0" tem "$SAIDA" "A versao mais nova lancada e a 1.10.0."
    nega "nome de tag fora do formato nao e impresso" tem "$SAIDA" "SEGREDO"
    nega "nem a de quatro numeros" tem "$SAIDA" "8.0.0"
    limpar_cenario
}

caso_conferir_sem_rede_ou_sem_tags_diz_em_uma_linha_e_segue() {
    cenario_git
    git_t -C "$FALSO" remote set-url origin "$TMP/sumiu.git"
    EXTRA_ENV=("DGCLAW_URL_OFICIAL=$TMP/sumiu.git")
    afirma "sem rede: a instalacao termina" instalacao_basica
    afirma "sem rede: diz que nao consultou" tem "$SAIDA" "Nao consegui consultar as versoes lancadas"
    afirma "instalou a copia" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_VERSAO=1.0.0"
    limpar_cenario

    cenario_git
    git_t -C "$SEMENTE" push -q origin :refs/tags/v1.0.0
    afirma "sem tags: a instalacao termina" instalacao_basica
    afirma "sem tags: diz que nao consultou" tem "$SAIDA" "Nao consegui consultar as versoes lancadas"
    limpar_cenario
}

caso_conferir_ambiente_e_config_do_clone_nao_desviam_a_consulta() {
    cenario_git
    publicar_tag v1.1.0
    git -C "$FALSO" config --local "url.$TMP/outro.git.insteadOf" "$REMOTO"
    EXTRA_ENV+=("GIT_CONFIG_COUNT=1" "GIT_CONFIG_KEY_0=url.$TMP/outro.git.insteadOf" "GIT_CONFIG_VALUE_0=$REMOTO")
    afirma "a instalacao termina" instalacao_basica
    afirma "consultou o endereco certo" tem "$SAIDA" "A versao mais nova lancada e a 1.1.0."
    limpar_cenario
}

caso_conferir_instalacao_existente_ou_com_assinatura_nao_diz_nada() {
    local caso
    for caso in DGCLAW_COMMIT DGCLAW_VERSAO ancora; do
        cenario_git
        publicar_tag v1.1.0
        mkdir -p "$RAIZ/etc/dgclaw/assinatura"
        case "$caso" in
            ancora) cp "$FALSO/seguranca/assinatura/allowed_signers" "$RAIZ/etc/dgclaw/assinatura/allowed_signers" ;;
            DGCLAW_COMMIT) printf 'DGCLAW_COMMIT=%040d\n' 1 >"$RAIZ/etc/dgclaw/dgclaw.env" ;;
            *) printf 'DGCLAW_VERSAO=0.9\n' >"$RAIZ/etc/dgclaw/dgclaw.env" ;;
        esac
        afirma "$caso: a instalacao termina" instalacao_basica
        nao_consultou "$caso"
        limpar_cenario
    done

    local marcador
    for marcador in assinatura/ativada assinatura-ativada; do
        cenario_git
        publicar_tag v1.1.0
        mkdir -p "$RAIZ/etc/dgclaw/assinatura"
        date +%Y-%m-%d >"$RAIZ/etc/dgclaw/$marcador"
        nega "$marcador sem a chave: o instalador recusa (lib/assinatura.sh)" instalacao_basica
        nao_consultou "$marcador"
        limpar_cenario
    done
}

caso_conferir_remoto_alheio_ou_zip_nao_consulta_nem_mostra_o_endereco() {
    cenario_git
    publicar_tag v1.1.0
    git_t -C "$FALSO" remote set-url origin https://usuario:SEGREDO-FICTICIO-123@github.com/outro/DG-Claw.git
    afirma "remoto alheio: a instalacao termina" instalacao_basica
    nao_consultou "remoto alheio"
    nega "a credencial do origin nao aparece" tem "$SAIDA" "SEGREDO-FICTICIO-123"
    limpar_cenario

    novo_cenario
    afirma "zip: a instalacao termina" instalacao_basica
    nao_consultou "zip"
    limpar_cenario
}

caso_conferir_opcao_sem_conferir_versao_pula_a_consulta() {
    cenario_git
    publicar_tag v1.1.0
    afirma "a instalacao termina" instalacao_basica --sem-conferir-versao
    afirma "diz que voce pediu" tem "$SAIDA" "voce pediu --sem-conferir-versao"
    nega "nao consultou" tem "$SAIDA" "1.1.0"
    limpar_cenario
}

caso_conferir_ensaio_consulta_e_nao_muda_nada() {
    cenario_git
    publicar_tag v1.1.0
    local antes; antes="$(foto_da_pasta)"
    afirma "o ensaio termina" instalar "$PAINEL_PW" --usuario maria --provedor claude --ensaio
    afirma "avisa a versao nova" tem "$SAIDA" "A versao mais nova lancada e a 1.1.0."
    igual "$(foto_da_pasta)" "$antes" || { echo "      FALHOU: a pasta mudou"; FALHAS=$((FALHAS + 1)); }
    afirma "a raiz continua vazia" vazio "$RAIZ"
    limpar_cenario
}

caso_conferir_version_link_ou_fora_do_formato_nao_e_impresso_pela_consulta() {
    cenario_git
    echo "SEGREDO-NO-ARQUIVO" >"$TMP/segredo.txt"
    rm -f "$FALSO/VERSION"; ln -s "$TMP/segredo.txt" "$FALSO/VERSION"
    nega "link: o instalador recusa" instalacao_basica
    afirma "link: diz o motivo" tem "$SAIDA" "nao e um arquivo comum com a versao"
    nega "link: o conteudo nao sai em lugar nenhum" grep -rqF SEGREDO-NO-ARQUIVO "$SAIDA" "$RAIZ"
    afirma "link: versao desconhecida" tem "$SAIDA" "versao da pasta: desconhecida"
    limpar_cenario
}

caso_conferir_url_oficial_so_as_formas_do_repositorio_oficial() {
    local u
    for u in https://github.com/DGatoM/DG-Claw https://github.com/DGatoM/DG-Claw.git git@github.com:DGatoM/DG-Claw git@github.com:DGatoM/DG-Claw.git; do
        afirma "aceita $u" bash -c 'R=; . "$1"; _cc_e_oficial "$2"' _ "$REPO/lib/conferir-copia.sh" "$u"
    done
    for u in https://github.com/DGatoM/DG-Claw-x http://github.com/DGatoM/DG-Claw https://github.com/dgatom/DG-Claw https://evil.example/DGatoM/DG-Claw https://github.com/DGatoM/DG-Claw/ "" /tmp/remoto.git; do
        nega "recusa '$u'" bash -c 'R=; . "$1"; _cc_e_oficial "$2"' _ "$REPO/lib/conferir-copia.sh" "$u"
    done
    afirma "sem DGCLAW_RAIZ o gancho nao vale" bash -c 'R=; export DGCLAW_URL_OFICIAL=/tmp/x; . "$1"; [ "$(_cc_url)" = https://github.com/DGatoM/DG-Claw.git ] && ! _cc_e_oficial /tmp/x' _ "$REPO/lib/conferir-copia.sh"
}

# --- checagem de versao nova no fim da instalacao --------------------------------------------------------------

caso_conferir_a_checagem_de_versao_roda_no_fim_pela_unidade() {
    novo_cenario
    afirma "a instalacao termina" instalacao_basica
    afirma "a unidade foi iniciada de forma sincrona (sem --no-block)" grep -qx 'systemctl start dgclaw-checar-atualizacao.service' "$STUB_LOG"
    nega "o node nao e chamado direto pelo instalador" tem "$STUB_LOG" "node $RAIZ/opt/dgclaw/app/scripts/checar-atualizacao.mjs"
    afirma "a saida diz que conferiu" tem "$SAIDA" "conferindo se ha versao mais nova"
    limpar_cenario
}

caso_conferir_aviso_desligado_nao_roda_a_checagem_no_fim() {
    novo_cenario
    mkdir -p "$RAIZ/etc/dgclaw"
    printf 'DGCLAW_AVISO_ATUALIZACAO=0\n' >"$RAIZ/etc/dgclaw/dgclaw.env"
    afirma "a instalacao termina" instalacao_basica
    nega "a unidade nao foi iniciada" tem "$STUB_LOG" "systemctl start dgclaw-checar-atualizacao.service"
    limpar_cenario

    cenario_git
    publicar_tag v1.1.0
    mkdir -p "$RAIZ/etc/dgclaw"
    printf 'DGCLAW_AVISO_ATUALIZACAO="0"\n' >"$RAIZ/etc/dgclaw/dgclaw.env"
    afirma "clone oficial: a instalacao termina" instalacao_basica
    nao_consultou "aviso desligado"
    limpar_cenario
}

caso_conferir_checagem_do_fim_que_falha_so_avisa() {
    novo_cenario
    mkdir -p "$TMP/systemctl-falho"
    printf '#!/bin/sh\ncase "$*" in "start dgclaw-checar-atualizacao.service") exit 1 ;; esac\nexec "%s/stubs/systemctl" "$@"\n' "$AQUI" >"$TMP/systemctl-falho/systemctl"
    chmod +x "$TMP/systemctl-falho/systemctl"
    ENV_BASE=("${ENV_BASE[@]/PATH=*/PATH=$TMP/systemctl-falho:$AQUI/stubs:/usr/bin:/bin}")
    afirma "a instalacao termina mesmo assim" instalacao_basica
    afirma "o aviso diz o que fazer" tem "$SAIDA" "journalctl -u dgclaw-checar-atualizacao.service"
    limpar_cenario
}

caso_conferir_worktree_e_git_dir_separado_tambem_avisam() {
    local forma
    for forma in worktree separado; do
        cenario_git
        publicar_tag v1.1.0
        rm -rf "$FALSO"
        if [ "$forma" = worktree ]; then
            git_t clone -q "$REMOTO" "$TMP/base"
            git_t -C "$TMP/base" worktree add -q --detach "$FALSO"
        else
            git_t clone -q --separate-git-dir="$TMP/separado.git" "$REMOTO" "$FALSO"
        fi
        afirma "$forma: a instalacao termina" instalacao_basica
        afirma "$forma: avisa a versao nova" tem "$SAIDA" "A versao mais nova lancada e a 1.1.0."
        limpar_cenario
    done
}

caso_conferir_version_grande_ou_fifo_e_recusado() {
    cenario_git
    printf '%065d\n' 1 >"$FALSO/VERSION"
    nega "VERSION grande demais" instalacao_basica
    afirma "diz o que fazer" tem "$SAIDA" "nao e um arquivo comum com a versao"
    rm -f "$FALSO/VERSION"; mkfifo "$FALSO/VERSION"
    nega "VERSION que e um FIFO nao prende nem instala" instalacao_basica
    limpar_cenario
}

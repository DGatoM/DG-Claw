# shellcheck shell=bash
# shellcheck disable=SC2034,SC2016
# Casos da CONFERENCIA DA VERSAO do install.sh (lib/conferir-copia.sh), carregado com source por rodar.sh:
# numa instalacao NOVA, com a pasta so de root e limpa, o instalador avanca a pasta; nos demais casos nao
# toca nela e so diz se ha versao mais nova. Repositorio remoto e clone sao locais (nada vai para a rede): o
# gancho DGCLAW_URL_OFICIAL aponta a "URL oficial" para o remoto falso e so vale com DGCLAW_RAIZ definida.

git_t() { git -c user.name=teste -c user.email=teste@exemplo.org -c commit.gpgsign=false -c tag.gpgsign=false "$@"; }

# cenario_git: FALSO vira um clone git de verdade de um remoto falso, com um commit (versao 1.0.0).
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
    git_t -C "$SEMENTE" remote add origin "$REMOTO"
    git_t -C "$SEMENTE" push -q origin main
    rm -rf "$FALSO"
    git_t clone -q "$REMOTO" "$FALSO"
    EXTRA_ENV+=("DGCLAW_URL_OFICIAL=$REMOTO")
}

# publicar_versao <versao>: um commit novo na main do remoto.
publicar_versao() {
    printf '%s\n' "$1" >"$SEMENTE/VERSION"
    printf 'novidade da %s\n' "$1" >"$SEMENTE/NOVIDADE"
    git_t -C "$SEMENTE" add -A
    git_t -C "$SEMENTE" commit -q -m "versao $1"
    git_t -C "$SEMENTE" push -q origin main
}

cabeca() { git -c safe.directory="$FALSO" -C "$FALSO" rev-parse HEAD; }
cabeca_remota() { git -c safe.directory="$REMOTO" -C "$REMOTO" rev-parse main; }
nao_mexeu() { igual "$(cabeca)" "$1" || { echo "      FALHOU: mexeu na pasta ($2)"; FALHAS=$((FALHAS + 1)); }; }
# diz_para_atualizar: a saida avisa que ha versao mais nova e traz o comando para obte-la
diz_para_atualizar() { afirma "$1: diz que ha versao mais nova e o comando" tem "$SAIDA" "A main do GitHub esta em $(cabeca_remota | cut -c1-7)"; afirma "$1: traz o comando fixo para obter uma copia nova" tem "$SAIDA" "git clone https://github.com/DGatoM/DG-Claw"; nega "$1: sem git pull" tem "$SAIDA" "pull"; }

caso_conferir_instalacao_nova_atrasada_atualiza_e_reexecuta_uma_vez() {
    cenario_git
    publicar_versao 1.1.0
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$(cabeca_remota)" || { echo "      FALHOU: a pasta nao foi para a ponta da main"; FALHAS=$((FALHAS + 1)); }
    nega "o commit antigo nao ficou" igual "$(cabeca)" "$antes"
    afirma "a versao instalada e a nova" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_VERSAO=1.1.0"
    afirma "o commit instalado e o da ponta" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_COMMIT=$(cabeca_remota)"
    afirma "o arquivo novo chegou ao app" test -f "$RAIZ/opt/dgclaw/app/NOVIDADE"
    igual "$(contar "$SAIDA" 'rodando o instalador da versao nova')" 1 || { echo "      FALHOU: reexecutou mais de uma vez"; FALHAS=$((FALHAS + 1)); }
    afirma "a senha chegou intacta ao instalador reexecutado (hash gravado)" grep -qE "^DGCLAW_PANEL_PASSWORD_HASH='scrypt\\\$" "$RAIZ/etc/dgclaw/web.env"
    afirma "a saida diz versao, commit e canal" tem "$SAIDA" "Versao 1.1.0 (commit $(cabeca_remota | cut -c1-7)), a mais nova da main"
    afirma "a mensagem final mostra versao, commit e canal" tem "$SAIDA" "Versao:   1.1.0 (commit $(cabeca_remota | cut -c1-7)), canal: main"
    afirma "a busca foi para a referencia propria" git -c safe.directory="$FALSO" -C "$FALSO" rev-parse --verify -q refs/dgclaw/instalar-main
    limpar_cenario
}

caso_conferir_ignora_o_fetch_head_que_ja_estava_no_clone() {
    cenario_git
    publicar_versao 1.1.0
    # um FETCH_HEAD antigo apontando para outro commit nao pode decidir nada
    git_t -C "$SEMENTE" switch -q -c outra
    echo x >"$SEMENTE/outra.txt"; git_t -C "$SEMENTE" add -A; git_t -C "$SEMENTE" commit -q -m outra
    git_t -C "$SEMENTE" push -q origin outra
    git_t -C "$FALSO" fetch -q origin outra
    afirma "a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$(cabeca_remota)" || { echo "      FALHOU: a pasta nao ficou na main do GitHub"; FALHAS=$((FALHAS + 1)); }
    nega "o commit da outra branch nao entrou" test -e "$FALSO/outra.txt"
    limpar_cenario
}

caso_conferir_em_dia_nao_mexe_nem_reexecuta() {
    cenario_git
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica
    nao_mexeu "$antes" "em dia"
    afirma "diz que e a mais nova" tem "$SAIDA" "Versao 1.0.0 (commit ${antes:0:7}), a mais nova da main"
    nega "nao reexecutou" tem "$SAIDA" "rodando o instalador da versao nova"
    afirma "a mensagem final tem o canal" tem "$SAIDA" "canal: main"
    limpar_cenario
}

caso_conferir_arquivo_alterado_nao_toca_e_avisa_da_versao_nova() {
    cenario_git
    publicar_versao 1.1.0
    printf '9.9.9\n' >"$FALSO/VERSION"
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina com a copia como esta" instalacao_basica
    nao_mexeu "$antes" "arquivo alterado"
    igual "$(cat "$FALSO/VERSION")" "9.9.9" || { echo "      FALHOU: apagou a alteracao"; FALHAS=$((FALHAS + 1)); }
    afirma "diz o motivo" tem "$SAIDA" "ha arquivo do clone alterado"
    diz_para_atualizar "alterado"
    limpar_cenario
}

caso_conferir_arquivo_nao_rastreado_nao_bloqueia() {
    cenario_git
    publicar_versao 1.1.0
    echo "anotacao" >"$FALSO/anotacao-minha.txt"
    afirma "a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$(cabeca_remota)" || { echo "      FALHOU: arquivo nao rastreado impediu a atualizacao"; FALHAS=$((FALHAS + 1)); }
    afirma "o arquivo do dono continua" test -f "$FALSO/anotacao-minha.txt"
    limpar_cenario
}

caso_conferir_ff_que_falha_para_a_instalacao_sem_sobrescrever_nada() {
    cenario_git
    publicar_versao 1.1.0
    echo "meu" >"$FALSO/NOVIDADE"
    local antes; antes="$(cabeca)"
    nega "colisao comum: a instalacao FALHA" instalacao_basica
    nao_mexeu "$antes" "colisao"
    igual "$(cat "$FALSO/NOVIDADE")" "meu" || { echo "      FALHOU: sobrescreveu o arquivo do dono"; FALHAS=$((FALHAS + 1)); }
    afirma "diz o que fazer (git status e --sem-conferir-versao)" tem "$SAIDA" "--sem-conferir-versao"
    afirma "e o git status" tem "$SAIDA" "status"
    nega "nada foi instalado" test -e "$RAIZ/etc/dgclaw/dgclaw.env"
    limpar_cenario

    cenario_git
    publicar_versao 1.1.0
    echo "NOVIDADE" >>"$FALSO/.git/info/exclude"
    echo "meu ignorado" >"$FALSO/NOVIDADE"
    antes="$(cabeca)"
    nega "colisao com arquivo IGNORADO: a instalacao FALHA" instalacao_basica
    nao_mexeu "$antes" "colisao com arquivo ignorado"
    igual "$(cat "$FALSO/NOVIDADE")" "meu ignorado" || { echo "      FALHOU: o merge apagou o arquivo ignorado do dono"; FALHAS=$((FALHAS + 1)); }
    nega "nada foi instalado" test -e "$RAIZ/etc/dgclaw/dgclaw.env"
    limpar_cenario
}

caso_conferir_arquivo_escondido_do_status_conta_como_alterado() {
    local modo
    for modo in skip-worktree assume-unchanged; do
        cenario_git
        publicar_versao 1.1.0
        printf '9.9.9\n' >"$FALSO/VERSION"
        git -C "$FALSO" update-index "--$modo" VERSION
        nega "$modo: o status nao mostra a alteracao" test -n "$(git -c safe.directory="$FALSO" -C "$FALSO" status --porcelain --untracked-files=no)"
        local antes; antes="$(cabeca)"
        afirma "$modo: a instalacao termina com a copia como esta" instalacao_basica
        nao_mexeu "$antes" "$modo"
        afirma "$modo: diz que ha arquivo alterado" tem "$SAIDA" "ha arquivo do clone alterado"
        limpar_cenario
    done
}

caso_conferir_branch_que_nao_e_main_e_cabeca_solta_nao_tocam() {
    cenario_git
    publicar_versao 1.1.0
    git_t -C "$FALSO" switch -q -c minha-branch
    local antes; antes="$(cabeca)"
    afirma "branch: a instalacao termina" instalacao_basica
    nao_mexeu "$antes" "branch"
    afirma "branch: diz o motivo" tem "$SAIDA" "nao esta na branch main"
    diz_para_atualizar "branch"
    limpar_cenario

    cenario_git
    publicar_versao 1.1.0
    git_t -C "$FALSO" checkout -q --detach
    antes="$(cabeca)"
    afirma "cabeca solta: a instalacao termina" instalacao_basica
    nao_mexeu "$antes" "cabeca solta"
    afirma "cabeca solta: diz o motivo" tem "$SAIDA" "nao esta na branch main"
    limpar_cenario
}

caso_conferir_main_divergente_e_main_a_frente_nao_tocam() {
    cenario_git
    echo meu >"$FALSO/meu-arquivo"; git_t -C "$FALSO" add -A; git_t -C "$FALSO" commit -q -m "commit meu"
    local meu; meu="$(cabeca)"
    afirma "a frente: a instalacao termina" instalacao_basica
    nao_mexeu "$meu" "main a frente"
    afirma "a frente: diz que tem commits seus" tem "$SAIDA" "tem commits que a do GitHub nao tem"
    limpar_cenario

    cenario_git
    echo meu >"$FALSO/meu-arquivo"; git_t -C "$FALSO" add -A; git_t -C "$FALSO" commit -q -m "commit meu"
    publicar_versao 1.1.0
    meu="$(cabeca)"
    afirma "divergente: a instalacao termina" instalacao_basica
    nao_mexeu "$meu" "divergente"
    afirma "divergente: nao instalou a versao nova" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_VERSAO=1.0.0"
    limpar_cenario
}

caso_conferir_sem_rede_avisa_e_segue_com_a_copia() {
    cenario_git
    git_t -C "$FALSO" remote set-url origin "$TMP/sumiu.git"
    EXTRA_ENV=("DGCLAW_URL_OFICIAL=$TMP/sumiu.git")
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica
    nao_mexeu "$antes" "sem rede"
    afirma "o aviso diz que nao deu para conferir" tem "$SAIDA" "nao consegui falar com o GitHub"
    afirma "mostra versao e commit da copia" tem "$SAIDA" "Versao 1.0.0 (commit ${antes:0:7})"
    afirma "instalou a copia" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_VERSAO=1.0.0"
    limpar_cenario
}

caso_conferir_remoto_alheio_nao_e_consultado_e_a_url_nunca_aparece() {
    cenario_git
    publicar_versao 1.1.0
    git_t -C "$FALSO" remote set-url origin https://usuario:SEGREDO-FICTICIO-123@github.com/outro/DG-Claw.git
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica
    nao_mexeu "$antes" "remoto alheio"
    afirma "diz que o origin nao e o oficial" tem "$SAIDA" "nao e o repositorio oficial"
    nega "a credencial do origin nao aparece (stdout e stderr juntos)" tem "$SAIDA" "SEGREDO-FICTICIO-123"
    nega "nem o endereco do origin" tem "$SAIDA" "github.com/outro"
    nega "nem o usuario" tem "$SAIDA" "usuario:"
    limpar_cenario
}

caso_conferir_regra_insteadof_local_impede() {
    cenario_git
    publicar_versao 1.1.0
    mkdir -p "$TMP/outro"
    git -C "$FALSO" config --local "url.$TMP/outro/.insteadOf" "$REMOTO"
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica
    nao_mexeu "$antes" "insteadOf"
    afirma "avisa da regra insteadOf" tem "$SAIDA" "insteadOf"
    nega "nao mostra o destino da regra" tem "$SAIDA" "$TMP/outro"
    limpar_cenario
}

caso_conferir_ensaio_nao_muda_a_pasta() {
    cenario_git
    publicar_versao 1.1.0
    local antes; antes="$(cabeca)"
    afirma "o ensaio termina" instalar "$PAINEL_PW" --usuario maria --provedor claude --ensaio
    nao_mexeu "$antes" "ensaio"
    afirma "diz que e ensaio e que ha versao mais nova" tem "$SAIDA" "[ensaio] nao mexi na pasta"
    diz_para_atualizar "ensaio"
    nega "nao reexecuta" tem "$SAIDA" "rodando o instalador da versao nova"
    afirma "a raiz continua vazia" vazio "$RAIZ"
    limpar_cenario
}

caso_conferir_instalacao_existente_nao_toca_e_indica_o_atualizar() {
    cenario_git
    publicar_versao 1.1.0
    mkdir -p "$RAIZ/etc/dgclaw"
    printf 'DGCLAW_COMMIT=%s\n' "$(cabeca)" >"$RAIZ/etc/dgclaw/dgclaw.env"
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica
    nao_mexeu "$antes" "instalacao existente"
    afirma "indica o dgclaw atualizar" tem "$SAIDA" "sudo dgclaw atualizar"
    limpar_cenario

    cenario_git
    publicar_versao 1.1.0
    mkdir -p "$RAIZ/etc/dgclaw"
    printf 'DGCLAW_VERSAO=0.9\n' >"$RAIZ/etc/dgclaw/dgclaw.env"
    antes="$(cabeca)"
    afirma "so com DGCLAW_VERSAO: a instalacao termina" instalacao_basica
    nao_mexeu "$antes" "instalacao existente (so VERSAO)"
    afirma "so com DGCLAW_VERSAO: indica o dgclaw atualizar" tem "$SAIDA" "sudo dgclaw atualizar"
    limpar_cenario
}

caso_conferir_assinatura_ativa_nao_toca_na_pasta() {
    # so o marcador, sem a chave: a pasta nao e tocada e o instalador recusa (lib/assinatura.sh)
    local marcador
    for marcador in assinatura/ativada assinatura-ativada; do
        cenario_git
        publicar_versao 1.1.0
        mkdir -p "$RAIZ/etc/dgclaw/assinatura"
        date +%Y-%m-%d >"$RAIZ/etc/dgclaw/$marcador"
        local antes; antes="$(cabeca)"
        nega "$marcador sem a chave: o instalador recusa" instalacao_basica
        nao_mexeu "$antes" "$marcador"
        afirma "$marcador: diz que a assinatura esta ligada" tem "$SAIDA" "confere a assinatura das versoes"
        afirma "$marcador: indica so o dgclaw atualizar" tem "$SAIDA" "sudo dgclaw atualizar"
        nega "$marcador: sem git pull" tem "$SAIDA" "pull"
        limpar_cenario
    done

    cenario_git
    publicar_versao 1.1.0
    mkdir -p "$RAIZ/etc/dgclaw/assinatura"
    cp "$FALSO/seguranca/assinatura/allowed_signers" "$RAIZ/etc/dgclaw/assinatura/allowed_signers"
    antes="$(cabeca)"
    afirma "so com a ancora: a instalacao termina" instalacao_basica
    nao_mexeu "$antes" "ancora"
    afirma "ancora: diz que a assinatura esta ligada" tem "$SAIDA" "confere a assinatura das versoes"
    nega "ancora: sem git pull" tem "$SAIDA" "pull"
    limpar_cenario
}

caso_conferir_pasta_que_nao_e_so_de_root_nao_toca() {
    cenario_git
    publicar_versao 1.1.0
    chmod g+w "$FALSO"
    local antes; antes="$(cabeca)"
    afirma "pasta com escrita de grupo: a instalacao termina" instalacao_basica
    nao_mexeu "$antes" "pasta com escrita de grupo"
    afirma "diz que nao e so de root" tem "$SAIDA" "nao e so de root"
    diz_para_atualizar "grupo"
    limpar_cenario

    cenario_git
    publicar_versao 1.1.0
    chmod o+w "$FALSO/.git"
    antes="$(cabeca)"
    afirma ".git com escrita de outros: a instalacao termina" instalacao_basica
    nao_mexeu "$antes" ".git gravavel"
    limpar_cenario

    cenario_git
    publicar_versao 1.1.0
    chmod g+w "$FALSO/VERSION"
    antes="$(cabeca)"
    afirma "arquivo de dentro com escrita de grupo: a instalacao termina" instalacao_basica
    nao_mexeu "$antes" "arquivo gravavel por grupo"
    afirma "diz que nao e so de root" tem "$SAIDA" "nao e so de root"
    limpar_cenario

    cenario_git
    publicar_versao 1.1.0
    chmod g+w "$FALSO/.git/config"
    antes="$(cabeca)"
    afirma ".git/config gravavel por grupo: a instalacao termina" instalacao_basica
    nao_mexeu "$antes" ".git/config gravavel"
    afirma ".git/config: diz que nao e so de root" tem "$SAIDA" "nao e so de root"
    limpar_cenario

    cenario_git
    publicar_versao 1.1.0
    git_t -C "$FALSO" worktree add -q "$TMP/arvore" -b outra-arvore
    cp "$FALSO/install.sh" "$TMP/arvore/install.sh"
    cp -r "$FALSO/lib" "$TMP/arvore/lib"
    antes="$(git -c safe.directory="$TMP/arvore" -C "$TMP/arvore" rev-parse HEAD)"
    env -i "${ENV_BASE[@]}" "${EXTRA_ENV[@]}" bash "$TMP/arvore/install.sh" --usuario maria --provedor claude </dev/null >"$SAIDA" 2>&1 || true
    igual "$(git -c safe.directory="$TMP/arvore" -C "$TMP/arvore" rev-parse HEAD)" "$antes" || { echo "      FALHOU: mexeu no worktree"; FALHAS=$((FALHAS + 1)); }
    nega "worktree (.git e arquivo): nao foi atualizado" tem "$SAIDA" "rodando o instalador da versao nova"
    limpar_cenario

    if [ "$(id -u)" = 0 ] && id nobody >/dev/null 2>&1; then
        cenario_git
        publicar_versao 1.1.0
        chmod 755 "$TMP"
        chown -R nobody "$FALSO" "$REMOTO"
        antes="$(cabeca)"
        afirma "pasta de outro dono: a instalacao termina" instalacao_basica
        nao_mexeu "$antes" "pasta de outro dono"
        afirma "pasta de outro dono: diz que nao e so de root" tem "$SAIDA" "nao e so de root"
        limpar_cenario
    fi
}

caso_conferir_opcao_sem_conferir_versao_instala_a_copia() {
    cenario_git
    publicar_versao 1.1.0
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica --sem-conferir-versao
    nao_mexeu "$antes" "--sem-conferir-versao"
    afirma "diz que voce pediu" tem "$SAIDA" "--sem-conferir-versao"
    afirma "instalou a copia" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_VERSAO=1.0.0"
    limpar_cenario
}

caso_conferir_reexecucao_com_pasta_diferente_do_conferido_falha() {
    cenario_git
    publicar_versao 1.1.0
    EXTRA_ENV+=("DGCLAW_COPIA_CONFERIDA=$(printf 'a%.0s' $(seq 1 40))")
    local antes; antes="$(cabeca)"
    nega "HEAD diferente: a instalacao FALHA" instalacao_basica
    nao_mexeu "$antes" "HEAD diferente"
    afirma "diz o que fazer" tem "$SAIDA" "--sem-conferir-versao"
    nega "nada foi instalado" test -e "$RAIZ/etc/dgclaw/dgclaw.env"
    limpar_cenario

    cenario_git
    EXTRA_ENV+=("DGCLAW_COPIA_CONFERIDA=$(cabeca)")
    printf '9.9.9\n' >"$FALSO/VERSION"
    nega "mesmo HEAD, arquivo rastreado alterado: a instalacao FALHA" instalacao_basica
    afirma "diz que mudou entre a conferencia e a reexecucao" tem "$SAIDA" "mudou entre a conferencia e a reexecucao"
    nega "nada foi instalado" test -e "$RAIZ/etc/dgclaw/dgclaw.env"
    limpar_cenario
}

caso_conferir_link_ou_config_externa_no_git_so_informa() {
    local antes
    cenario_git
    publicar_versao 1.1.0
    ln -s /etc/hostname "$FALSO/.git/link-de-fora"
    antes="$(cabeca)"
    afirma "link dentro do .git: a instalacao termina" instalacao_basica
    nao_mexeu "$antes" "link dentro do .git"
    afirma "link dentro do .git: so informa" tem "$SAIDA" "nao e so de root"
    limpar_cenario

    local chave
    for chave in "include.path /etc/hostname" "http.sslVerify false" "core.sshCommand /bin/false" "remote.origin.proxy http://127.0.0.1:1"; do
        cenario_git
        publicar_versao 1.1.0
        # shellcheck disable=SC2086
        git -C "$FALSO" config --local $chave
        antes="$(cabeca)"
        afirma "${chave%% *}: a instalacao termina" instalacao_basica
        nao_mexeu "$antes" "${chave%% *}"
        afirma "${chave%% *}: diz que a configuracao do clone usa algo de fora" tem "$SAIDA" "include, http.*, sshCommand ou proxy"
        limpar_cenario
    done
}

caso_conferir_so_mostra_versao_regular_curta_e_no_formato() {
    local antes
    cenario_git
    echo "SEGREDO-NO-ARQUIVO" >"$TMP/segredo.txt"
    rm -f "$FALSO/VERSION"; ln -s "$TMP/segredo.txt" "$FALSO/VERSION"
    antes="$(cabeca)"
    afirma "VERSION link: a instalacao termina com a copia como esta" instalacao_basica
    nega "o conteudo do link nao e impresso pela conferencia" bash -c 'grep -F "nao mexi na pasta" "$1" | grep -qF SEGREDO-NO-ARQUIVO' _ "$SAIDA"
    afirma "mostra 'desconhecida'" tem "$SAIDA" "Versao desconhecida"
    limpar_cenario

    cenario_git
    printf 'qualquer coisa\n' >"$FALSO/VERSION"
    afirma "VERSION fora do formato: a instalacao termina" instalacao_basica
    afirma "mostra 'desconhecida'" tem "$SAIDA" "Versao desconhecida"
    nega "a conferencia nao imprime o texto" bash -c 'grep -F "nao mexi na pasta" "$1" | grep -qF "qualquer coisa"' _ "$SAIDA"
    limpar_cenario
}

caso_conferir_zip_sem_git_segue_como_sempre() {
    novo_cenario
    afirma "a instalacao termina" instalacao_basica
    afirma "diz que nao e um clone git" tem "$SAIDA" "nao e um clone git inteiro"
    afirma "mensagem final: canal nao conferido" tem "$SAIDA" "canal: nao conferido"
    limpar_cenario
}

caso_conferir_url_oficial_so_as_formas_do_repositorio_oficial() {
    local u
    for u in https://github.com/DGatoM/DG-Claw https://github.com/DGatoM/DG-Claw.git git@github.com:DGatoM/DG-Claw git@github.com:DGatoM/DG-Claw.git; do
        afirma "aceita $u" bash -c 'unset DGCLAW_RAIZ DGCLAW_URL_OFICIAL; . "$1"; _cc_e_oficial "$2"' _ "$REPO/lib/conferir-copia.sh" "$u"
    done
    for u in https://github.com/DGatoM/DG-Claw-x http://github.com/DGatoM/DG-Claw https://github.com/dgatom/DG-Claw https://evil.example/DGatoM/DG-Claw https://github.com/DGatoM/DG-Claw/ "" /tmp/remoto.git; do
        nega "recusa '$u'" bash -c 'unset DGCLAW_RAIZ DGCLAW_URL_OFICIAL; . "$1"; _cc_e_oficial "$2"' _ "$REPO/lib/conferir-copia.sh" "$u"
    done
    nega "o gancho de teste sem DGCLAW_RAIZ nao vale (a URL buscada continua a oficial)" bash -c 'unset DGCLAW_RAIZ; export DGCLAW_URL_OFICIAL=/tmp/x; . "$1"; [ "$(_cc_url)" != https://github.com/DGatoM/DG-Claw.git ]' _ "$REPO/lib/conferir-copia.sh"
    nega "o gancho aceita o local so com DGCLAW_RAIZ" bash -c 'unset DGCLAW_RAIZ; export DGCLAW_URL_OFICIAL=/tmp/x; . "$1"; _cc_e_oficial /tmp/x' _ "$REPO/lib/conferir-copia.sh"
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
}

caso_conferir_checagem_do_fim_que_falha_so_avisa() {
    novo_cenario
    mkdir -p "$TMP/systemctl-falho"
    printf '#!/bin/sh\ncase "$*" in "start dgclaw-checar-atualizacao.service") exit 1 ;; esac\nexec "%s/stubs/systemctl" "$@"\n' "$AQUI" >"$TMP/systemctl-falho/systemctl"
    chmod +x "$TMP/systemctl-falho/systemctl"
    ENV_BASE=("${ENV_BASE[@]/PATH=*/PATH=$TMP/systemctl-falho:$AQUI/stubs:/usr/bin:/bin}")
    afirma "a instalacao termina mesmo assim" instalacao_basica
    afirma "o aviso diz o que fazer" tem "$SAIDA" "dgclaw atualizar --checar"
    limpar_cenario
}

caso_conferir_o_caminho_fisico_e_o_que_vale() {
    cenario_git
    ln -s "$FALSO" "$TMP/atalho"
    env -i "${ENV_BASE[@]}" "${EXTRA_ENV[@]}" bash "$TMP/atalho/install.sh" --usuario maria --provedor claude </dev/null >"$SAIDA" 2>&1 || true
    afirma "o clone gravado e o caminho fisico, nao o do atalho" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_REPO=$(cd "$FALSO" && pwd -P)"
    nega "o atalho nao e gravado" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_REPO=$TMP/atalho"
    limpar_cenario
}

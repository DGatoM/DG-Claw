# shellcheck shell=bash
# shellcheck disable=SC2034,SC2016
# Casos da CONFERENCIA DA VERSAO do install.sh (lib/conferir-copia.sh), carregado com source por rodar.sh:
# o instalador confere se a pasta e a versao mais nova antes de instalar. Repositorio remoto e clone sao
# locais (nada vai para a rede): o gancho DGCLAW_URL_OFICIAL aponta a "URL oficial" para o remoto falso e so
# vale com DGCLAW_RAIZ definida.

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

caso_conferir_clone_atrasado_atualiza_e_reexecuta_uma_vez() {
    cenario_git
    publicar_versao 1.1.0
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$(cabeca_remota)" || { echo "      FALHOU: a pasta nao foi para a ponta da main"; FALHAS=$((FALHAS + 1)); }
    nega "o commit antigo nao ficou" igual "$(cabeca)" "$antes"
    afirma "o instalador da versao nova rodou: a versao instalada e a nova" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_VERSAO=1.1.0"
    afirma "o commit instalado e o da ponta" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_COMMIT=$(cabeca_remota)"
    afirma "o arquivo novo chegou ao app" test -f "$RAIZ/opt/dgclaw/app/NOVIDADE"
    igual "$(contar "$SAIDA" 'Rodando o instalador da versao nova')" 1 || { echo "      FALHOU: reexecutou mais de uma vez"; FALHAS=$((FALHAS + 1)); }
    igual "$(contar "$SAIDA" 'a pasta esta atrasada')" 1 || { echo "      FALHOU: conferiu mais de uma vez"; FALHAS=$((FALHAS + 1)); }
    afirma "a senha chegou intacta ao instalador reexecutado (hash gravado)" grep -qE "^DGCLAW_PANEL_PASSWORD_HASH='scrypt\\\$" "$RAIZ/etc/dgclaw/web.env"
    afirma "a saida diz versao, commit e canal" tem "$SAIDA" "Versao 1.1.0 (commit $(cabeca_remota | cut -c1-7)), a mais nova do canal main"
    afirma "a mensagem final mostra versao, commit e canal" tem "$SAIDA" "Versao:   1.1.0 (commit $(cabeca_remota | cut -c1-7)), canal: main"
    limpar_cenario
}

caso_conferir_clone_em_dia_nao_mexe_nem_reexecuta() {
    cenario_git
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$antes" || { echo "      FALHOU: mexeu na pasta"; FALHAS=$((FALHAS + 1)); }
    afirma "diz que e a mais nova" tem "$SAIDA" "Versao 1.0.0 (commit ${antes:0:7}), a mais nova do canal main"
    nega "nao reexecutou" tem "$SAIDA" "Rodando o instalador da versao nova"
    afirma "a mensagem final tem o canal" tem "$SAIDA" "canal: main"
    limpar_cenario
}

caso_conferir_pula_clone_com_arquivo_alterado() {
    cenario_git
    publicar_versao 1.1.0
    printf '9.9.9\n' >"$FALSO/VERSION"
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina com a copia como esta" instalacao_basica
    igual "$(cabeca)" "$antes" || { echo "      FALHOU: mexeu na pasta suja"; FALHAS=$((FALHAS + 1)); }
    igual "$(cat "$FALSO/VERSION")" "9.9.9" || { echo "      FALHOU: apagou a alteracao"; FALHAS=$((FALHAS + 1)); }
    afirma "diz por que nao conferiu" tem "$SAIDA" "ha arquivo do clone alterado"
    afirma "instalou o que a pasta tem" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_VERSAO=9.9.9"
    limpar_cenario
}

caso_conferir_pula_arquivo_nao_rastreado_nao_bloqueia() {
    cenario_git
    publicar_versao 1.1.0
    echo "anotacao" >"$FALSO/anotacao-minha.txt"
    afirma "a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$(cabeca_remota)" || { echo "      FALHOU: arquivo nao rastreado impediu a atualizacao"; FALHAS=$((FALHAS + 1)); }
    afirma "o arquivo do dono continua" test -f "$FALSO/anotacao-minha.txt"
    limpar_cenario
}

caso_conferir_pula_quando_o_ff_esbarra_em_arquivo_nao_rastreado() {
    cenario_git
    publicar_versao 1.1.0
    echo "meu" >"$FALSO/NOVIDADE"
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina com a copia como esta" instalacao_basica
    igual "$(cabeca)" "$antes" || { echo "      FALHOU: mexeu na pasta"; FALHAS=$((FALHAS + 1)); }
    igual "$(cat "$FALSO/NOVIDADE")" "meu" || { echo "      FALHOU: sobrescreveu o arquivo do dono"; FALHAS=$((FALHAS + 1)); }
    afirma "avisa" tem "$SAIDA" "nao consegui avancar a pasta"
    limpar_cenario
}

caso_conferir_pula_branch_que_nao_e_main() {
    cenario_git
    publicar_versao 1.1.0
    git_t -C "$FALSO" switch -q -c minha-branch
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$antes" || { echo "      FALHOU: mexeu na pasta"; FALHAS=$((FALHAS + 1)); }
    afirma "diz a branch e o que fazer" tem "$SAIDA" "na branch minha-branch, nao na main"
    afirma "manda voltar para a main" tem "$SAIDA" "git switch main"
    limpar_cenario
}

caso_conferir_pula_cabeca_solta() {
    cenario_git
    publicar_versao 1.1.0
    git_t -C "$FALSO" checkout -q --detach
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$antes" || { echo "      FALHOU: mexeu na pasta"; FALHAS=$((FALHAS + 1)); }
    afirma "diz que esta sem branch" tem "$SAIDA" "cabeca solta"
    limpar_cenario
}

caso_conferir_pula_main_divergente_e_main_a_frente() {
    cenario_git
    echo meu >"$FALSO/meu-arquivo"; git_t -C "$FALSO" add -A; git_t -C "$FALSO" commit -q -m "commit meu"
    local meu; meu="$(cabeca)"
    afirma "a frente: a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$meu" || { echo "      FALHOU: mexeu na main a frente"; FALHAS=$((FALHAS + 1)); }
    afirma "a frente: diz que tem commits seus" tem "$SAIDA" "a frente da do GitHub"
    limpar_cenario

    cenario_git
    echo meu >"$FALSO/meu-arquivo"; git_t -C "$FALSO" add -A; git_t -C "$FALSO" commit -q -m "commit meu"
    publicar_versao 1.1.0
    meu="$(cabeca)"
    afirma "divergente: a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$meu" || { echo "      FALHOU: mexeu na main divergente"; FALHAS=$((FALHAS + 1)); }
    afirma "divergente: diz que divergiu" tem "$SAIDA" "divergiu da do GitHub"
    afirma "divergente: nao instalou a versao nova" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_VERSAO=1.0.0"
    limpar_cenario
}

caso_conferir_pula_clone_com_a_branch_personalizacoes() {
    cenario_git
    publicar_versao 1.1.0
    git_t -C "$FALSO" branch personalizacoes
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$antes" || { echo "      FALHOU: mexeu na pasta"; FALHAS=$((FALHAS + 1)); }
    afirma "diz das personalizacoes" tem "$SAIDA" "personalizacoes"
    limpar_cenario
}

caso_conferir_sem_rede_avisa_e_segue_com_a_copia() {
    cenario_git
    git_t -C "$FALSO" remote set-url origin "$TMP/sumiu.git"
    EXTRA_ENV=("DGCLAW_URL_OFICIAL=$TMP/sumiu.git")
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$antes" || { echo "      FALHOU: mexeu na pasta"; FALHAS=$((FALHAS + 1)); }
    afirma "o aviso diz que nao deu para conferir" tem "$SAIDA" "nao consegui falar com o GitHub"
    afirma "mostra versao e commit da copia" tem "$SAIDA" "Versao 1.0.0 (commit ${antes:0:7})"
    afirma "instalou a copia" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_VERSAO=1.0.0"
    limpar_cenario
}

caso_conferir_remoto_alheio_nao_e_consultado() {
    cenario_git
    publicar_versao 1.1.0
    git_t -C "$FALSO" remote set-url origin https://github.com/outro/DG-Claw.git
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$antes" || { echo "      FALHOU: mexeu na pasta"; FALHAS=$((FALHAS + 1)); }
    afirma "diz que o origin nao e o oficial" tem "$SAIDA" "nao e o repositorio oficial"
    limpar_cenario
}

caso_conferir_regra_insteadof_local_impede() {
    cenario_git
    publicar_versao 1.1.0
    mkdir -p "$TMP/outro"
    git -C "$FALSO" config --local "url.$TMP/outro/.insteadOf" "$REMOTO"
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$antes" || { echo "      FALHOU: mexeu na pasta"; FALHAS=$((FALHAS + 1)); }
    afirma "avisa da regra insteadOf" tem "$SAIDA" "insteadOf"
    limpar_cenario
}

caso_conferir_ensaio_nao_muda_a_pasta() {
    cenario_git
    publicar_versao 1.1.0
    local antes; antes="$(cabeca)"
    afirma "o ensaio termina" instalar "$PAINEL_PW" --usuario maria --provedor claude --ensaio
    igual "$(cabeca)" "$antes" || { echo "      FALHOU: o ensaio mexeu na pasta"; FALHAS=$((FALHAS + 1)); }
    afirma "diz o que faria" tem "$SAIDA" "[ensaio] a main do GitHub esta em $(cabeca_remota | cut -c1-7)"
    nega "nao reexecuta" tem "$SAIDA" "Rodando o instalador da versao nova"
    afirma "a raiz continua vazia" vazio "$RAIZ"
    limpar_cenario
}

caso_conferir_pulada_quando_chamado_pelo_atualizar() {
    cenario_git
    publicar_versao 1.1.0
    EXTRA_ENV+=("DGCLAW_CHAMADO_PELO_ATUALIZAR=1")
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$antes" || { echo "      FALHOU: mexeu na pasta"; FALHAS=$((FALHAS + 1)); }
    afirma "diz que quem escolheu foi o atualizar" tem "$SAIDA" "dgclaw atualizar"
    afirma "instalou a copia" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_VERSAO=1.0.0"
    limpar_cenario
}

caso_conferir_o_atualizar_marca_todas_as_chamadas_do_instalador() {
    # Toda linha que roda o install.sh do clone em lib/atualizar.sh leva a marca.
    local n marcadas
    n="$(grep -c 'bash "\$ATU_REPO/install.sh"' "$REPO/lib/atualizar.sh")"
    marcadas="$(grep -c 'DGCLAW_CHAMADO_PELO_ATUALIZAR=1 bash "\$ATU_REPO/install.sh"' "$REPO/lib/atualizar.sh")"
    igual "$n" "$marcadas" || { echo "      FALHOU: $n chamadas do install.sh, $marcadas com a marca"; FALHAS=$((FALHAS + 1)); }
    nega "nenhum outro lugar de bin/ ou lib/ roda o install.sh" grep -rnE '(bash|sh|exec) +"?[^ ]*install\.sh' "$REPO/bin" "$REPO/lib" --include=dgclaw --include='*.sh' --exclude=atualizar.sh --exclude=conferir-copia.sh
}

caso_conferir_opcao_sem_conferir_versao_instala_a_copia() {
    cenario_git
    publicar_versao 1.1.0
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica --sem-conferir-versao
    igual "$(cabeca)" "$antes" || { echo "      FALHOU: mexeu na pasta"; FALHAS=$((FALHAS + 1)); }
    afirma "diz que voce pediu" tem "$SAIDA" "--sem-conferir-versao"
    afirma "instalou a copia" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_VERSAO=1.0.0"
    limpar_cenario
}

caso_conferir_nao_entra_em_laco_se_a_pasta_nao_bate_com_o_conferido() {
    cenario_git
    publicar_versao 1.1.0
    EXTRA_ENV+=("DGCLAW_COPIA_CONFERIDA=$(printf 'a%.0s' $(seq 1 40))")
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$antes" || { echo "      FALHOU: mexeu na pasta"; FALHAS=$((FALHAS + 1)); }
    afirma "avisa que nao repete" tem "$SAIDA" "nao repito a conferencia"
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

caso_conferir_clone_de_outro_dono_roda_o_git_como_o_dono() {
    if [ "$(id -u)" != 0 ] || ! id nobody >/dev/null 2>&1 || ! command -v runuser >/dev/null 2>&1; then
        echo "      (pulado: precisa de root, do usuario nobody e do runuser)"; return 0
    fi
    cenario_git
    publicar_versao 1.1.0
    chmod 755 "$TMP"
    # o remoto local tambem passa a ser do nobody: o git dele recusa repositorio de outro dono (o GitHub nao tem esse problema)
    chown -R nobody "$FALSO" "$REMOTO"
    afirma "a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$(cabeca_remota)" || { echo "      FALHOU: nao atualizou o clone de outro dono"; FALHAS=$((FALHAS + 1)); }
    igual "$(find "$FALSO" -user root | wc -l)" 0 || { echo "      FALHOU: ficou arquivo de root dentro do clone do outro dono"; FALHAS=$((FALHAS + 1)); }
    limpar_cenario
}

# --- assinatura ativa: so a tag assinada, nunca a ponta da main ----------------------------------------------

# cenario_assinado: chave de teste, allowed_signers no repositorio e na ancora (fora do clone), marcador "ativada".
cenario_assinado() {
    cenario_git
    CHAVE="$TMP/chave-assina"
    ssh-keygen -q -t ed25519 -N '' -C teste -f "$CHAVE" >/dev/null
    printf 'releases namespaces="git" %s\n' "$(cut -d' ' -f1,2 "$CHAVE.pub")" >"$TMP/allowed_signers"
    mkdir -p "$SEMENTE/seguranca/assinatura" "$RAIZ/etc/dgclaw/assinatura"
    cp "$TMP/allowed_signers" "$SEMENTE/seguranca/assinatura/allowed_signers"
    git_t -C "$SEMENTE" add -A
    git_t -C "$SEMENTE" commit -q -m "chave de assinatura"
    git_t -C "$SEMENTE" push -q origin main
    git_t -C "$FALSO" pull -q --ff-only
    # o commit atual do clone passa a ser uma versao assinada (v1.0.0), como numa maquina que ja atualizava assim
    git_t -c gpg.format=ssh -c user.signingkey="$CHAVE.pub" -C "$SEMENTE" tag -s -m "DG Claw 1.0.0" v1.0.0
    git_t -C "$SEMENTE" push -q origin v1.0.0
    git_t -C "$FALSO" fetch -q --tags
    cp "$TMP/allowed_signers" "$RAIZ/etc/dgclaw/assinatura/allowed_signers"
    date +%Y-%m-%d >"$RAIZ/etc/dgclaw/assinatura/ativada"
}

caso_conferir_com_assinatura_vai_para_a_tag_assinada_e_nao_para_a_main() {
    if ! command -v ssh-keygen >/dev/null 2>&1; then echo "      (pulado: sem ssh-keygen)"; return 0; fi
    cenario_assinado
    publicar_versao 1.1.0
    git_t -c gpg.format=ssh -c user.signingkey="$CHAVE.pub" -C "$SEMENTE" tag -s -m "DG Claw 1.1.0" v1.1.0
    git_t -C "$SEMENTE" push -q origin v1.1.0
    local commit_tag; commit_tag="$(git -C "$SEMENTE" rev-parse 'v1.1.0^{commit}')"
    publicar_versao 1.2.0-sem-assinatura   # a ponta da main fica a frente da ultima tag assinada
    nega "a ponta da main e diferente da tag" igual "$(cabeca_remota)" "$commit_tag"
    afirma "a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$commit_tag" || { echo "      FALHOU: a pasta nao ficou na tag assinada"; FALHAS=$((FALHAS + 1)); }
    afirma "instalou a versao da tag, nao a da main" tem "$RAIZ/etc/dgclaw/dgclaw.env" "DGCLAW_VERSAO=1.1.0"
    afirma "diz o canal de versoes assinadas" tem "$SAIDA" "a mais nova do canal de versoes assinadas (v1.1.0)"
    afirma "a mensagem final tem o canal" tem "$SAIDA" "canal: versoes assinadas"
    igual "$(contar "$SAIDA" 'Rodando o instalador da versao nova')" 1 || { echo "      FALHOU: reexecucao"; FALHAS=$((FALHAS + 1)); }
    limpar_cenario
}

caso_conferir_com_assinatura_tag_sem_assinatura_falha_e_nao_instala() {
    if ! command -v ssh-keygen >/dev/null 2>&1; then echo "      (pulado: sem ssh-keygen)"; return 0; fi
    cenario_assinado
    publicar_versao 1.1.0
    git_t -C "$SEMENTE" tag v1.1.0        # tag leve, sem assinatura
    git_t -C "$SEMENTE" push -q origin v1.1.0
    local antes; antes="$(cabeca)"
    nega "a instalacao falha" instalacao_basica
    afirma "diz que ha versao sem assinatura valida" tem "$SAIDA" "SEM assinatura valida"
    igual "$(cabeca)" "$antes" || { echo "      FALHOU: mexeu na pasta"; FALHAS=$((FALHAS + 1)); }
    nega "nada foi instalado" test -e "$RAIZ/etc/dgclaw/dgclaw.env"
    limpar_cenario
}

caso_conferir_com_assinatura_e_sem_versao_nova_segue_na_versao_autenticada() {
    if ! command -v ssh-keygen >/dev/null 2>&1; then echo "      (pulado: sem ssh-keygen)"; return 0; fi
    cenario_assinado
    local antes; antes="$(cabeca)"
    afirma "a instalacao termina" instalacao_basica
    igual "$(cabeca)" "$antes" || { echo "      FALHOU: mexeu na pasta"; FALHAS=$((FALHAS + 1)); }
    nega "nao reexecuta" tem "$SAIDA" "Rodando o instalador da versao nova"
    afirma "canal de versoes assinadas" tem "$SAIDA" "canal: versoes assinadas"
    limpar_cenario
}

caso_conferir_com_assinatura_ensaio_nao_baixa_tags() {
    if ! command -v ssh-keygen >/dev/null 2>&1; then echo "      (pulado: sem ssh-keygen)"; return 0; fi
    cenario_assinado
    publicar_versao 1.1.0
    git_t -c gpg.format=ssh -c user.signingkey="$CHAVE.pub" -C "$SEMENTE" tag -s -m "DG Claw 1.1.0" v1.1.0
    git_t -C "$SEMENTE" push -q origin v1.1.0
    local antes; antes="$(cabeca)"
    afirma "o ensaio termina" instalar "$PAINEL_PW" --usuario maria --provedor claude --ensaio
    igual "$(cabeca)" "$antes" || { echo "      FALHOU: o ensaio mexeu na pasta"; FALHAS=$((FALHAS + 1)); }
    nega "o ensaio nao trouxe a tag nova" git -C "$FALSO" rev-parse -q --verify refs/tags/v1.1.0
    afirma "diz que so instala versao assinada" tem "$SAIDA" "so instala versao assinada"
    limpar_cenario
}

# --- checagem de versao nova no fim da instalacao --------------------------------------------------------------

caso_conferir_a_checagem_de_versao_roda_no_fim_da_instalacao() {
    novo_cenario
    afirma "a instalacao termina" instalacao_basica
    afirma "o checador rodou" tem "$STUB_LOG" "checar-atualizacao.mjs"
    afirma "a saida diz que conferiu" tem "$SAIDA" "conferindo se ha versao mais nova"
    limpar_cenario
}

caso_conferir_aviso_desligado_nao_roda_a_checagem_no_fim() {
    novo_cenario
    mkdir -p "$RAIZ/etc/dgclaw"
    printf 'DGCLAW_AVISO_ATUALIZACAO=0\n' >"$RAIZ/etc/dgclaw/dgclaw.env"
    afirma "a instalacao termina" instalacao_basica
    nega "o checador nao rodou" tem "$STUB_LOG" "checar-atualizacao.mjs"
    limpar_cenario
}

caso_conferir_checagem_do_fim_que_falha_so_avisa() {
    novo_cenario
    mkdir -p "$TMP/node-falho"
    printf '#!/bin/sh\ncase "$*" in *checar-atualizacao*) exit 1 ;; esac\nexec "%s/stubs/node" "$@"\n' "$AQUI" >"$TMP/node-falho/node"
    chmod +x "$TMP/node-falho/node"
    ENV_BASE=("${ENV_BASE[@]/PATH=*/PATH=$TMP/node-falho:$AQUI/stubs:/usr/bin:/bin}")
    afirma "a instalacao termina mesmo assim" instalacao_basica
    afirma "o aviso diz o que fazer" tem "$SAIDA" "dgclaw atualizar --checar"
    limpar_cenario
}

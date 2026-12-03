#!/usr/bin/env bash
# lib/conferir-copia.sh: o install.sh confere se a pasta onde esta e a versao mais nova antes de instalar.
#
# Carregado com `source` pelo install.sh (depois de lib/comum.sh), nunca executado.
# shellcheck disable=SC2154,SC2034
#
# O problema: o install.sh instala o commit que a pasta tem. Uma pasta clonada ha semanas instalava uma
# versao velha, e o painel oferecia a atualizacao logo em seguida.
#
# O combinado (pequeno de proposito): a pasta so e AVANCADA (`merge --ff-only`) quando tudo isto vale:
#   instalacao NOVA (sem DGCLAW_COMMIT nem DGCLAW_VERSAO no dgclaw.env), rodando como root, .git de verdade
#   e nada na pasta de outro dono nem gravavel por grupo ou outros (e os pais tambem), sem a assinatura das versoes ligada nesta
#   maquina, clone oficial, na main, sem alteracao e sem regra url.*.insteadOf.
# Em qualquer outro caso nao toca na pasta: num clone oficial so pergunta ao GitHub (ls-remote, a partir de
# fora do clone) se ha versao mais nova e diz o comando para obte-la; numa instalacao que ja existe, indica
# `sudo dgclaw atualizar` (e ele quem escolhe a versao, com backup e, se ligada, a assinatura).
# O fetch vai para uma referencia propria (refs/dgclaw/instalar-main), nunca para FETCH_HEAD.

CC_URL_OFICIAL="https://github.com/DGatoM/DG-Claw.git"
CC_CANAL="nao conferido"     # main | nao conferido

# A URL de onde a versao sai. O gancho de teste so vale com DGCLAW_RAIZ definida (raiz falsa).
_cc_url() {
    if [ -n "${DGCLAW_RAIZ:-}" ] && [ -n "${DGCLAW_URL_OFICIAL:-}" ]; then printf '%s' "$DGCLAW_URL_OFICIAL"; else printf '%s' "$CC_URL_OFICIAL"; fi
}

_cc_e_oficial() {
    case "$1" in
        https://github.com/DGatoM/DG-Claw|https://github.com/DGatoM/DG-Claw.git|git@github.com:DGatoM/DG-Claw|git@github.com:DGatoM/DG-Claw.git) return 0 ;;
    esac
    [ -n "${DGCLAW_RAIZ:-}" ] && [ -n "${DGCLAW_URL_OFICIAL:-}" ] && [ "$1" = "$DGCLAW_URL_OFICIAL" ]
}

# _cc_git <argumentos>: git no clone, neutralizado (sem config global ou de sistema, sem hooks, sem fsmonitor).
_cc_git() {
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 \
        git -c safe.directory="$SCRIPT_DIR" -C "$SCRIPT_DIR" -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"
}

# _cc_ls_remote: o commit da main no GitHub, perguntado de FORA do clone (nada do clone e executado). Prazo de 30 s.
_cc_ls_remote() {
    ( cd / && GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 \
        timeout 30 git ls-remote "$(_cc_url)" refs/heads/main </dev/null 2>/dev/null | cut -f1 | head -n 1 )
}

# _cc_versao: so arquivo regular (nunca link), ate 32 bytes e no formato X.Y.Z; senao "desconhecida". O que vem
# de uma pasta que ainda nao foi conferida nunca e impresso sem essa validacao.
_cc_versao() {
    local v=""
    if [ -f "$SCRIPT_DIR/VERSION" ] && [ ! -L "$SCRIPT_DIR/VERSION" ] && [ "$(stat -c %s "$SCRIPT_DIR/VERSION" 2>/dev/null || printf 99)" -le 32 ]; then
        v="$(tr -d '[:space:]' <"$SCRIPT_DIR/VERSION")"
    fi
    [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || v=""
    printf '%s' "${v:-desconhecida}"
}

# _cc_rotulo: "Versao X (commit abc1234)"
_cc_rotulo() {
    local commit
    commit="$(_cc_git rev-parse --short=7 HEAD 2>/dev/null)" || commit=""
    printf 'Versao %s%s' "$(_cc_versao)" "${commit:+ (commit $commit)}"
}

# _cc_pasta_segura <pasta> <estrito>: dono root e sem escrita de grupo ou de outros. Nos pais (estrito=0) vale
# tambem a pasta com o bit de colagem (como o /tmp): so o dono apaga ou renomeia o que esta dentro dela.
_cc_pasta_segura() {
    local modo
    [ "$(stat -c %u "$1" 2>/dev/null)" = 0 ] || return 1
    modo="$(stat -c %a "$1" 2>/dev/null)" || return 1
    modo=$((8#$modo))
    [ $((modo & 18)) -eq 0 ] && return 0
    [ "$2" = 0 ] && [ $((modo & 512)) -ne 0 ]
}

# _cc_so_de_root: o .git e um diretorio de verdade (nao arquivo de worktree nem link), nada dentro da pasta e de
# outro dono nem gravavel por grupo ou por outros (o find para no primeiro), e os pais so sao mexidos por root.
_cc_so_de_root() {
    local dir
    [ -d "$SCRIPT_DIR/.git" ] && [ ! -L "$SCRIPT_DIR/.git" ] || return 1
    [ -z "$(find "$SCRIPT_DIR/.git" -type l -print -quit 2>/dev/null || printf x)" ] || return 1
    _cc_pasta_segura "$SCRIPT_DIR" 1 || return 1
    [ -z "$(find "$SCRIPT_DIR" \( \( ! -user root \) -o \( ! -type l -a -perm /022 \) \) -print -quit 2>/dev/null || printf x)" ] || return 1
    dir="$SCRIPT_DIR"
    while [ "$dir" != / ]; do
        dir="$(dirname "$dir")"
        _cc_pasta_segura "$dir" 0 || return 1
    done
    return 0
}

# _cc_config_externa: a config local do clone puxa algo de fora (include, includeIf, http.*, core.sshCommand,
# proxy de remoto): o fetch como root leria isso, entao so informa.
_cc_config_externa() {
    [ -n "$(_cc_git config --local --get-regexp '^(include\.|includeif\.|http\.|core\.sshcommand$|remote\..*\.proxy$)' 2>/dev/null || true)" ]
}

# _cc_alterado: arquivo rastreado alterado, inclusive os escondidos do status (skip-worktree e assume-unchanged,
# que o ls-files -v mostra com outra letra que nao a H).
_cc_alterado() {
    [ -n "$(_cc_git status --porcelain --untracked-files=no 2>/dev/null || printf x)" ] && return 0
    [ -n "$(_cc_git ls-files -v 2>/dev/null | grep -v '^H ' || true)" ]
}

# _cc_informar <motivo>: nao toca na pasta; diz se ha versao mais nova e como obte-la.
_cc_informar() {
    local motivo="$1" remoto head prefixo=""
    [ "$ENSAIO" != 1 ] || prefixo="[ensaio] "
    remoto="$(_cc_ls_remote)" || remoto=""
    head="$(_cc_git rev-parse HEAD 2>/dev/null)" || head=""
    if [[ ! "$remoto" =~ ^[0-9a-f]{40}$ ]]; then
        info "${prefixo}nao mexi na pasta ($motivo) e nao consegui perguntar ao GitHub se ha versao mais nova (sem internet?). $(_cc_rotulo)."
    elif [ "$remoto" = "$head" ]; then
        info "${prefixo}nao mexi na pasta ($motivo). $(_cc_rotulo), a mais nova da main."
    else
        info "${prefixo}nao mexi na pasta ($motivo). A main do GitHub esta em ${remoto:0:7} e esta pasta em ${head:0:7}. Para obter a versao mais nova, baixe uma copia nova da URL oficial em uma pasta sua: git clone https://github.com/DGatoM/DG-Claw (e rode o instalador de la). $(_cc_rotulo)."
    fi
}

# conferir_copia <argumentos originais do install.sh>
conferir_copia() {
    local top origem onde pode=1 motivo=""
    unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_COMMON_DIR
    if [ "$ARG_SEM_CONFERIR_VERSAO" = 1 ]; then
        info "nao conferi se esta pasta e a versao mais nova: voce pediu --sem-conferir-versao."
        return 0
    fi

    top="$(_cc_git rev-parse --show-toplevel 2>/dev/null)" || top=""
    if [ -z "$top" ] || [ "$(cd "$top" 2>/dev/null && pwd -P)" != "$(cd "$SCRIPT_DIR" && pwd -P)" ]; then
        info "nao conferi se esta pasta e a versao mais nova: ela nao e um clone git inteiro (baixada em zip, ou dentro de outro repositorio)."
        return 0
    fi

    if [ -n "${DGCLAW_COPIA_CONFERIDA:-}" ]; then
        if [ "$(_cc_git rev-parse HEAD 2>/dev/null)" = "$DGCLAW_COPIA_CONFERIDA" ] && ! _cc_alterado; then
            CC_CANAL=main
            info "$(_cc_rotulo), a mais nova da main (conferida agora ha pouco)."
        else
            falha "a pasta $SCRIPT_DIR mudou entre a conferencia e a reexecucao (nao esta mais no commit ${DGCLAW_COPIA_CONFERIDA:0:7}, ou tem arquivo alterado). Nada foi instalado." \
                  "veja o estado: git -C $SCRIPT_DIR status. Deixe a pasta limpa e rode de novo, ou instale a pasta como esta com --sem-conferir-versao."
        fi
        return 0
    fi

    origem="$(_cc_git config --get remote.origin.url 2>/dev/null)" || origem=""
    if ! _cc_e_oficial "$origem"; then
        info "nao conferi se esta pasta e a versao mais nova: o remoto origin dela nao e o repositorio oficial (https://github.com/DGatoM/DG-Claw). $(_cc_rotulo)."
        return 0
    fi
    if [ -n "$(_cc_git config --get-regexp '^url\..*\.(insteadof|pushinsteadof)$' 2>/dev/null)" ] || [ "$(_cc_git remote get-url origin 2>/dev/null)" != "$origem" ]; then
        aviso "o clone tem uma regra url.*.insteadOf que troca o endereco do GitHub por outro; nao mexi na pasta nem consultei o GitHub. $(_cc_rotulo)."
        return 0
    fi

    # Assinatura das versoes ligada nesta maquina: so o dgclaw atualizar escolhe a versao (e confere a assinatura).
    if [ -e "$DG_ETC/assinatura/ativada" ] || [ -s "$DG_ETC/assinatura/allowed_signers" ]; then
        info "esta maquina confere a assinatura das versoes: quem escolhe a versao nela e o sudo dgclaw atualizar. Nao mexi na pasta. $(_cc_rotulo)."
        return 0
    fi

    # Instalacao que ja existe: quem escolhe a versao e o dgclaw atualizar.
    if [ -n "$(env_valor DGCLAW_COMMIT)" ] || [ -n "$(env_valor DGCLAW_VERSAO)" ]; then
        info "este servidor ja tem o DG Claw instalado. Nao mexi na pasta, mas o instalador vai reinstalar o conteudo dela. Para trocar de versao com backup use sudo dgclaw atualizar; para ver se ha versao nova, sudo dgclaw atualizar --checar. $(_cc_rotulo)."
        return 0
    fi

    if [ "$(id -u)" != 0 ]; then pode=0; motivo="o instalador nao esta rodando como root"
    elif ! _cc_so_de_root; then pode=0; motivo="a pasta, o .git ou uma pasta acima dela nao e so de root (outro usuario poderia mexer)"
    else
        onde="$(_cc_git symbolic-ref -q --short HEAD 2>/dev/null)" || onde=""
        if _cc_config_externa; then pode=0; motivo="a configuracao do clone usa include, http.*, sshCommand ou proxy"
        elif [ "$onde" != main ]; then pode=0; motivo="o clone nao esta na branch main"
        elif _cc_alterado; then pode=0; motivo="ha arquivo do clone alterado"
        fi
    fi
    if [ "$pode" = 0 ] || [ "$ENSAIO" = 1 ]; then
        if [ "$pode" = 1 ]; then motivo="ensaio: nada e mudado"; fi
        _cc_informar "$motivo"
        return 0
    fi
    _cc_avancar "$@"
}

# _cc_avancar <argumentos originais>: busca a main oficial numa referencia propria e avanca a pasta (so avanco).
_cc_avancar() {
    local sha head
    if ! timeout 30 env GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 \
            git -c safe.directory="$SCRIPT_DIR" -C "$SCRIPT_DIR" -c core.hooksPath=/dev/null -c core.fsmonitor=false \
            fetch --no-tags --no-recurse-submodules "$(_cc_url)" '+refs/heads/main:refs/dgclaw/instalar-main' </dev/null >/dev/null 2>&1; then
        aviso "nao consegui falar com o GitHub (sem internet, ou ele nao respondeu em 30 s); nao deu para conferir se esta pasta e a versao mais nova. Sigo com a copia como esta: $(_cc_rotulo)."
        return 0
    fi
    sha="$(_cc_git rev-parse --verify -q 'refs/dgclaw/instalar-main^{commit}' 2>/dev/null)" || sha=""
    if [[ ! "$sha" =~ ^[0-9a-f]{40}$ ]]; then
        aviso "o GitHub respondeu, mas o commit que veio nao e valido; nao mexi na pasta. Sigo com a copia como esta: $(_cc_rotulo)."
        return 0
    fi
    head="$(_cc_git rev-parse HEAD)"
    CC_CANAL=main
    if [ "$head" = "$sha" ]; then
        info "$(_cc_rotulo), a mais nova da main."
        return 0
    fi
    if ! _cc_git merge-base --is-ancestor "$head" "$sha" 2>/dev/null; then
        CC_CANAL="nao conferido"
        info "nao mexi na pasta: a main deste clone tem commits que a do GitHub nao tem (ou divergiu). $(_cc_rotulo)."
        return 0
    fi
    info "a pasta esta atrasada (${head:0:7}); a versao mais nova da main e ${sha:0:7}. Atualizando a pasta (so avanco, nada seu e apagado)."
    if ! _cc_git merge --ff-only --no-overwrite-ignore "$sha" </dev/null >/dev/null 2>&1; then
        falha "nao consegui avancar a pasta $SCRIPT_DIR para a versao mais nova (${sha:0:7}): algum arquivo seu, mesmo ignorado pelo git, atrapalha, ou o git falhou no meio. Nada foi instalado." \
              "veja o estado: git -C $SCRIPT_DIR status. Deixe a pasta limpa e rode de novo, ou instale a pasta como esta com --sem-conferir-versao."
    fi
    if [ "$(_cc_git rev-parse HEAD)" != "$sha" ] || _cc_alterado; then
        falha "depois de avancar, a pasta $SCRIPT_DIR nao ficou exatamente no commit ${sha:0:7}. Nada foi instalado." \
              "veja o estado: git -C $SCRIPT_DIR status. Deixe a pasta limpa e rode de novo, ou instale a pasta como esta com --sem-conferir-versao."
    fi
    info "$(_cc_rotulo), a mais nova da main. Pasta atualizada: rodando o instalador da versao nova."
    export DGCLAW_COPIA_CONFERIDA="$sha"
    exec bash "$SCRIPT_DIR/install.sh" "$@"
}

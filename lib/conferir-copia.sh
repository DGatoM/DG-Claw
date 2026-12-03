#!/usr/bin/env bash
# lib/conferir-copia.sh: o install.sh confere se a pasta onde esta e a versao mais nova antes de instalar.
#
# Carregado com `source` pelo install.sh (depois de lib/comum.sh e lib/assinatura.sh), nunca executado.
# shellcheck disable=SC2154,SC2034
#
# O problema: o install.sh instala o commit que a pasta tem. Uma pasta clonada ha semanas instalava uma
# versao velha, e o painel oferecia a atualizacao logo em seguida. Aqui a pasta e atualizada antes (so
# avanco, `merge --ff-only`) e o install.sh roda de novo a partir dela.
#
# Regras que nao mudam:
#   - So mexe na pasta quando ela e um clone do repositorio oficial, na branch main, sem alteracao
#     nenhuma e sem commit proprio. Em qualquer outro caso nao altera nada e diz por que.
#   - Sem rede, ou com o fetch falhando: avisa e segue com a copia como esta.
#   - O git roda neutralizado (lib/assinatura.sh, _ass_git: sem config global, sem hooks, sem fsmonitor)
#     e, quando o dono da pasta nao e root, como o dono (nao cria arquivo de root no clone nem roda
#     filtro do clone como root).
#   - Com a assinatura ativa nesta maquina ($DG_ETC/assinatura/ativada), nunca vai para a ponta da main:
#     so para a tag assinada mais nova (assinatura_resolver). Falha de assinatura FALHA a instalacao.
#   - Rodar o install.sh a mao continua sem conferir assinatura (como sempre foi) quando a conferencia
#     e pulada; --sem-conferir-versao so pula esta conferencia, nao acrescenta poder nenhum.

CC_URL_OFICIAL="https://github.com/DGatoM/DG-Claw.git"
CC_CANAL="nao conferido"     # main | versoes assinadas | nao conferido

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

# _git: o que lib/assinatura.sh chama. Sempre o git neutralizado, no clone.
_git() { _ass_git "$@"; }

# _cc_limite <comando...>: o comando (que chama o git) com prazo de 30 s.
_cc_limite() {
    local anterior=("${ASS_GIT_PREFIXO[@]}") rc=0
    ASS_GIT_PREFIXO=(timeout 30 "${anterior[@]}")
    "$@" || rc=$?
    ASS_GIT_PREFIXO=("${anterior[@]}")
    return "$rc"
}

_cc_versao() {
    local v=""
    if [ -f "$SCRIPT_DIR/VERSION" ]; then v="$(tr -d '[:space:]' <"$SCRIPT_DIR/VERSION")"; fi
    printf '%s' "${v:-desconhecida}"
}

# _cc_rotulo: "Versao X (commit abc1234)"
_cc_rotulo() {
    local commit
    commit="$(_ass_git rev-parse --short=7 HEAD 2>/dev/null)" || commit=""
    printf 'Versao %s%s' "$(_cc_versao)" "${commit:+ (commit $commit)}"
}

# _cc_pular <motivo> [o que fazer]: nao mexe na pasta; segue com ela como esta.
_cc_pular() {
    local rotulo=""
    if _ass_git rev-parse --git-dir >/dev/null 2>&1; then rotulo=" $(_cc_rotulo)."; fi
    info "nao conferi se esta pasta e a versao mais nova: $1.${2:+ $2}${rotulo}"
    return 0
}

# conferir_copia <argumentos originais do install.sh>
conferir_copia() {
    local url head branch sha nome dono_uid top origem raiz_alt limpo onde runuser_bin
    ATU_REPO="$SCRIPT_DIR"
    unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_COMMON_DIR
    if [ "${DGCLAW_CHAMADO_PELO_ATUALIZAR:-}" = 1 ]; then _cc_pular "quem escolheu a versao foi o dgclaw atualizar"; return 0; fi
    if [ "$ARG_SEM_CONFERIR_VERSAO" = 1 ]; then _cc_pular "voce pediu --sem-conferir-versao"; return 0; fi

    # Dono da pasta: se nao e root, o git roda como ele.
    ASS_GIT_PREFIXO=()
    dono_uid="$(stat -c %u "$SCRIPT_DIR" 2>/dev/null)" || dono_uid=0
    if [ "$(id -u)" = 0 ] && [ "$dono_uid" != 0 ]; then
        nome="$(stat -c %U "$SCRIPT_DIR" 2>/dev/null)" || nome=""
        # runuser fica em /usr/sbin, que nem sempre esta no PATH de quem rodou com sudo.
        for runuser_bin in "$(command -v runuser 2>/dev/null)" /usr/sbin/runuser /sbin/runuser; do
            [ -n "$runuser_bin" ] && [ -x "$runuser_bin" ] && break
            runuser_bin=""
        done
        if [ -z "$nome" ] || [ "$nome" = UNKNOWN ] || [ -z "$runuser_bin" ]; then
            aviso "a pasta $SCRIPT_DIR e de outro usuario (uid $dono_uid) e nao consegui rodar o git como ele (falta o runuser ou o nome do usuario); nao conferi se e a versao mais nova. Sigo com a copia como esta."
            return 0
        fi
        ASS_GIT_PREFIXO=("$runuser_bin" -u "$nome" -- env HOME=/nonexistent)
    fi

    top="$(_ass_git rev-parse --show-toplevel 2>/dev/null)" || top=""
    if [ -z "$top" ] || [ "$(cd "$top" 2>/dev/null && pwd -P)" != "$(cd "$SCRIPT_DIR" && pwd -P)" ]; then
        _cc_pular "a pasta nao e um clone git inteiro (baixada em zip, ou dentro de outro repositorio)"
        return 0
    fi

    if [ -n "${DGCLAW_COPIA_CONFERIDA:-}" ]; then
        head="$(_ass_git rev-parse HEAD 2>/dev/null)" || head=""
        if [ "$head" = "$DGCLAW_COPIA_CONFERIDA" ]; then
            CC_CANAL="${DGCLAW_CANAL_CONFERIDO:-main}"
            info "$(_cc_rotulo), a mais nova do canal $CC_CANAL (conferida agora ha pouco)."
        else
            aviso "a pasta mudou depois de eu atualizar (esperava ${DGCLAW_COPIA_CONFERIDA:0:7}, esta em ${head:0:7}); nao repito a conferencia para nao entrar em laco. Sigo com a copia como esta."
        fi
        return 0
    fi

    origem="$(_ass_git config --get remote.origin.url 2>/dev/null)" || origem=""
    if ! _cc_e_oficial "$origem"; then
        _cc_pular "o remoto origin ('${origem:-nenhum}') nao e o repositorio oficial (https://github.com/DGatoM/DG-Claw)"
        return 0
    fi
    raiz_alt="$(_ass_git config --get-regexp '^url\..*\.(insteadof|pushinsteadof)$' 2>/dev/null)" || raiz_alt=""
    if [ -n "$raiz_alt" ] || [ "$(_ass_git remote get-url origin 2>/dev/null)" != "$origem" ]; then
        aviso "o clone tem uma regra url.*.insteadOf que troca o endereco do GitHub por outro; nao baixei nada dele. Se a regra e sua, apague-a (git config --local --unset-all ...) e rode de novo."
        return 0
    fi

    branch="$(_ass_git symbolic-ref -q --short HEAD 2>/dev/null)" || branch=""
    if [ "$branch" != main ]; then
        if [ -n "$branch" ]; then onde="na branch $branch"; else onde="com a cabeca solta (sem branch)"; fi
        _cc_pular "o clone esta $onde, nao na main" "Para instalar a versao mais nova: git switch main e rode de novo."
        return 0
    fi
    if _ass_git show-ref --verify --quiet refs/heads/personalizacoes; then
        _cc_pular "este clone tem a branch 'personalizacoes' (personalizacoes do programa); para atualizar sem perde-las use sudo dgclaw atualizar"
        return 0
    fi
    limpo="$(_ass_git status --porcelain --untracked-files=no 2>/dev/null)" || limpo="?"
    if [ -n "$limpo" ]; then
        _cc_pular "ha arquivo do clone alterado (git status mostra qual)" "Guarde a mudanca (git stash) para instalar a versao mais nova."
        return 0
    fi

    url="$(_cc_url)"
    if [ "$ENSAIO" = 1 ]; then
        sha="$(_cc_limite _ass_git ls-remote "$url" refs/heads/main 2>/dev/null | cut -f1 | head -n 1)" || sha=""
        head="$(_ass_git rev-parse HEAD 2>/dev/null)" || head=""
        if [[ ! "$sha" =~ ^[0-9a-f]{40}$ ]]; then
            info "[ensaio] nao consegui perguntar ao GitHub qual e a versao mais nova (sem rede?). Numa instalacao de verdade eu avisaria e seguiria com a copia. $(_cc_rotulo)."
        elif [ -e "$ASS_ATIVADA" ]; then
            info "[ensaio] esta maquina so instala versao assinada: numa instalacao de verdade eu atualizaria a pasta para a tag assinada mais nova (a main esta em ${sha:0:7}). $(_cc_rotulo)."
        elif [ "$sha" = "$head" ]; then
            info "[ensaio] a pasta ja e a versao mais nova da main. $(_cc_rotulo)."
        else
            info "[ensaio] a main do GitHub esta em ${sha:0:7} e a pasta em ${head:0:7}: numa instalacao de verdade eu atualizaria a pasta (so avanco) e rodaria o instalador de novo. $(_cc_rotulo)."
        fi
        return 0
    fi

    if [ -e "$ASS_ATIVADA" ] || [ -s "$ASS_ANCORA" ]; then
        _cc_copia_assinada "$url" "$@"
    else
        _cc_copia_main "$url" "$@"
    fi
}

# _cc_reexecutar <commit> <canal> <argumentos originais>: a pasta mudou; roda o instalador novo, uma vez.
_cc_reexecutar() {
    local commit="$1" canal="$2"; shift 2
    export DGCLAW_COPIA_CONFERIDA="$commit" DGCLAW_CANAL_CONFERIDO="$canal"
    info "pasta atualizada. Rodando o instalador da versao nova."
    exec bash "$SCRIPT_DIR/install.sh" "$@"
}

_cc_copia_main() {
    local url="$1" sha head
    shift
    if ! _cc_limite _ass_git fetch --no-tags --no-recurse-submodules "$url" refs/heads/main </dev/null >/dev/null 2>&1; then
        aviso "nao consegui falar com o GitHub (sem internet, ou ele nao respondeu em 30 s); nao deu para conferir se esta pasta e a versao mais nova. Sigo com a copia como esta: $(_cc_rotulo)."
        return 0
    fi
    sha="$(_ass_git rev-parse --verify -q 'FETCH_HEAD^{commit}' 2>/dev/null)" || sha=""
    if [[ ! "$sha" =~ ^[0-9a-f]{40}$ ]]; then
        aviso "o GitHub respondeu, mas o commit que veio nao e valido; nao mexi na pasta. Sigo com a copia como esta: $(_cc_rotulo)."
        return 0
    fi
    head="$(_ass_git rev-parse HEAD)"
    CC_CANAL=main
    if [ "$head" = "$sha" ]; then
        info "$(_cc_rotulo), a mais nova do canal main."
        return 0
    fi
    if ! _ass_git merge-base --is-ancestor "$head" "$sha" 2>/dev/null; then
        CC_CANAL="nao conferido"
        if _ass_git merge-base --is-ancestor "$sha" "$head" 2>/dev/null; then
            _cc_pular "a main deste clone esta a frente da do GitHub (tem commits seus)"
        else
            _cc_pular "a main deste clone divergiu da do GitHub (tem commits seus que nao estao la)" "Guarde os seus commits em outra branch para instalar a versao mais nova."
        fi
        return 0
    fi
    info "a pasta esta atrasada (${head:0:7}); a versao mais nova da main e ${sha:0:7}. Atualizando a pasta (so avanco, nada seu e apagado)."
    if ! _ass_git merge --ff-only "$sha" </dev/null >/dev/null 2>&1; then
        CC_CANAL="nao conferido"
        aviso "nao consegui avancar a pasta (algum arquivo seu que nao esta no git atrapalha). Nao mexi em nada. Sigo com a copia como esta: $(_cc_rotulo)."
        return 0
    fi
    if [ "$(_ass_git rev-parse HEAD)" != "$sha" ]; then
        CC_CANAL="nao conferido"
        aviso "depois de avancar, a pasta nao ficou no commit ${sha:0:7}; sigo com ela como esta: $(_cc_rotulo)."
        return 0
    fi
    info "$(_cc_rotulo), a mais nova do canal main."
    _cc_reexecutar "$sha" main "$@"
}

# Com a assinatura ativa a pasta so vai para a tag assinada mais nova, e so depois de conferida.
_cc_copia_assinada() {
    local url="$1" antes
    shift
    if ! _cc_limite _ass_git ls-remote --exit-code "$url" refs/heads/main </dev/null >/dev/null 2>&1; then
        aviso "nao consegui falar com o GitHub (sem internet, ou ele nao respondeu em 30 s); nao deu para conferir se ha versao assinada mais nova. Sigo com a copia como esta: $(_cc_rotulo)."
        return 0
    fi
    antes="$(_ass_git rev-parse HEAD)"
    _cc_limite assinatura_resolver ""
    if [ "$ASS_DESTINO" != "$antes" ]; then
        _ass_git merge-base --is-ancestor "$antes" "$ASS_DESTINO" 2>/dev/null \
            || falha "a pasta ($SCRIPT_DIR) esta em ${antes:0:10}, que nao e anterior a versao assinada ${ATU_ASSINATURA_TAG} (${ASS_DESTINO:0:10}); nao consigo avancar so com acrescimo." \
                     "esta maquina so instala versao assinada. Deixe a pasta numa versao oficial (git fetch --tags && git checkout ${ATU_ASSINATURA_TAG}) ou use: sudo dgclaw atualizar. Nada foi mudado."
        assinatura_reconferir
        _ass_git merge --ff-only "$ASS_DESTINO" </dev/null >/dev/null 2>&1 \
            || falha "nao consegui avancar a pasta ($SCRIPT_DIR) para a versao assinada ${ATU_ASSINATURA_TAG}." \
                     "veja o que atrapalha: git -C $SCRIPT_DIR status. Nada foi instalado."
    fi
    assinatura_exigir_head
    CC_CANAL="versoes assinadas"
    info "$(_cc_rotulo), a mais nova do canal de versoes assinadas${ATU_ASSINATURA_TAG:+ ($ATU_ASSINATURA_TAG)}."
    [ "$ASS_DESTINO" != "$antes" ] || return 0
    assinatura_limpar
    _cc_reexecutar "$ASS_DESTINO" "versoes assinadas" "$@"
}

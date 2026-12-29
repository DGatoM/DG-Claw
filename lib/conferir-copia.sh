#!/usr/bin/env bash
# lib/conferir-copia.sh: numa instalacao nova, o install.sh avisa se a pasta onde esta e mais velha que a
# ultima versao lancada.
#
# Carregado com `source` pelo install.sh (depois de lib/comum.sh e lib/assinatura.sh), nunca executado.
# shellcheck disable=SC2154
#
# O problema: o install.sh instala o que a pasta tem. Uma pasta clonada ha semanas instalava uma versao
# velha, sem a pessoa saber.
#
# So informa. Nada do que vem do GitHub e gravado no clone nem executado, e a instalacao nunca para por causa
# disto: a unica consulta e um `git ls-remote --tags` no endereco oficial, de fora do clone, e do que volta so
# se aproveita um numero no formato X.Y.Z. A consulta nao confere assinatura. Ela so acontece em instalacao
# nova (sem DGCLAW_COMMIT, DGCLAW_VERSAO nem assinatura ja ligada) e em clone do repositorio oficial; num
# servidor que ja existe quem escolhe a versao e o `dgclaw atualizar`.

CC_URL_OFICIAL="https://github.com/DGatoM/DG-Claw.git"

# A URL consultada. O gancho de teste so vale numa raiz falsa (DGCLAW_RAIZ).
_cc_url() {
    if [ -n "$R" ] && [ -n "${DGCLAW_URL_OFICIAL:-}" ]; then printf '%s' "$DGCLAW_URL_OFICIAL"; else printf '%s' "$CC_URL_OFICIAL"; fi
}

_cc_e_oficial() {
    case "$1" in
        https://github.com/DGatoM/DG-Claw|https://github.com/DGatoM/DG-Claw.git|git@github.com:DGatoM/DG-Claw|git@github.com:DGatoM/DG-Claw.git) return 0 ;;
    esac
    [ -n "$R" ] && [ -n "${DGCLAW_URL_OFICIAL:-}" ] && [ "$1" = "$DGCLAW_URL_OFICIAL" ]
}

# _cc_git <argumentos>: git fora do clone e com o ambiente zerado (nenhuma variavel GIT_* nem config global ou
# de sistema muda o endereco ou o TLS). Prazo de 30 s.
_cc_git() {
    ( cd / && env -i PATH="$PATH" HOME=/nonexistent GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null \
        GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 timeout 30 git "$@" </dev/null 2>/dev/null )
}

# cc_ler_versao: o texto do VERSION da pasta, numa abertura so. O proprio open recusa link simbolico
# (nofollow) e nao fica preso num FIFO (nonblock); 65 bytes ou mais e recusado. Codigo != 0 quando nao leu.
cc_ler_versao() {
    local v
    v="$(set -o pipefail; dd if="$SCRIPT_DIR/VERSION" iflag=nofollow,nonblock bs=65 count=1 status=none 2>/dev/null | tr -d '\0' && printf x)" || return 1
    v="${v%x}"
    [ "${#v}" -le 64 ] || return 1
    printf '%s' "$v" | tr -d '[:space:]'
}

# _cc_versao: o VERSION no formato X.Y.Z; senao nada.
_cc_versao() {
    local v
    v="$(cc_ler_versao)" || v=""
    [[ "$v" =~ ^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$ ]] || v=""
    printf '%s' "$v"
}

# _cc_config_do_clone: o arquivo de configuracao do clone. Em `git worktree` e em `--separate-git-dir`, o .git
# e um arquivo que aponta para a pasta de verdade.
_cc_config_do_clone() {
    local g="$SCRIPT_DIR/.git" comum
    if [ -f "$g" ]; then
        g="$(sed -n '1s/^gitdir: //p' "$g")"
        [[ "$g" = /* ]] || g="$SCRIPT_DIR/$g"
        if [ -f "$g/commondir" ]; then
            comum="$(head -n 1 "$g/commondir")"
            if [[ "$comum" = /* ]]; then g="$comum"; else g="$g/$comum"; fi
        fi
    fi
    printf '%s/config' "$g"
}

# _cc_ultima_lancada: o maior X.Y.Z entre as tags vX.Y.Z do endereco oficial; nada se nao deu para consultar.
_cc_ultima_lancada() {
    local saida
    saida="$(_cc_git ls-remote --tags --refs "$(_cc_url)" 'refs/tags/v*')" || return 0
    printf '%s\n' "$saida" \
        | sed -nE 's#^[0-9a-f]{40}[[:space:]]+refs/tags/v([0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4})$#\1#p' \
        | sort -V | tail -n 1
}

conferir_copia() {
    local origem pasta ultima desligar
    # Quem desligou o aviso de versao nova tambem nao quer esta consulta.
    desligar="$(env_valor DGCLAW_AVISO_ATUALIZACAO)"
    [ "${desligar//[\'\"]/}" != 0 ] || return 0
    if _ass_ja_ativada || [ -s "$ASS_ANCORA" ] || [ -n "$(env_valor DGCLAW_COMMIT)" ] || [ -n "$(env_valor DGCLAW_VERSAO)" ]; then
        return 0
    fi
    # O origin e lido direto do arquivo, sem abrir o repositorio nem seguir include.
    origem="$(_cc_git config --file "$(_cc_config_do_clone)" --no-includes --get remote.origin.url)" || origem=""
    _cc_e_oficial "$origem" || return 0
    if [ "$ARG_SEM_CONFERIR_VERSAO" = 1 ]; then
        info "versao da pasta: nao consultei se ha mais nova, porque voce pediu --sem-conferir-versao."
        return 0
    fi

    pasta="$(_cc_versao)"
    if [ -z "$pasta" ]; then
        info "versao da pasta: desconhecida (arquivo VERSION ausente ou fora do formato); nao comparei com as lancadas."
        return 0
    fi
    ultima="$(_cc_ultima_lancada)" || ultima=""
    if [ -z "$ultima" ]; then
        info "versao da pasta: $pasta. Nao consegui consultar as versoes lancadas no GitHub (sem internet?); sigo com a pasta."
    elif [ "$pasta" != "$ultima" ] && [ "$(printf '%s\n%s\n' "$pasta" "$ultima" | sort -V | tail -n 1)" = "$ultima" ]; then
        aviso "versao da pasta: $pasta. A versao mais nova lancada e a $ultima. A instalacao continua com a $pasta; para instalar a nova, siga o INSTALL.md de https://github.com/DGatoM/DG-Claw com a versao v$ultima."
    else
        info "versao da pasta: $pasta, em dia com a ultima lancada."
    fi
}

#!/usr/bin/env bash
# lib/assinatura.sh: a atualizacao so instala versao ASSINADA pela chave do projeto.
#
# Carregado com `source` pelo bin/dgclaw (junto com lib/atualizar.sh), nunca executado. Usa as
# funcoes de lib/comum.sh e de lib/atualizar.sh (falha, ok, info, aviso, _git).
# shellcheck disable=SC2154
#
# O problema: o `dgclaw atualizar` baixa o codigo do GitHub e roda o install.sh dele como root. Quem
# controlasse o repositorio (ou o clone) executaria codigo como root em todo servidor. A defesa e a
# assinatura: a versao so e instalada se a TAG de release (vX.Y.Z) tiver uma assinatura SSH valida
# de uma chave que ja estava no codigo instalado.
#
# Modelo de confianca:
#   - A ANCORA (a chave que vale) fica FORA do clone, em $DG_ETC/assinatura/allowed_signers (so root grava),
#     junto com dois marcadores: "ativada" (a protecao ja foi ligada nesta maquina, entao nao existe volta
#     para a adocao) e "instalado" (o commit OFICIAL que foi instalado depois de conferido; com personalizacoes,
#     e a versao que esta por baixo delas, nunca o commit do dono, que muda quando a branch e refeita). O clone nao e fonte de
#     confianca: quem mexe no clone nao muda a ancora. A ancora so e atualizada por uma versao assinada pela
#     chave que ja valia (troca de chave) e so depois de o instalador dessa versao terminar com sucesso.
#   - A chave publica tambem viaja no repositorio, em seguranca/assinatura/allowed_signers, mas so como
#     CANDIDATA: entra na ancora quando a versao que a traz foi aceita (assinada pela chave anterior, ou
#     na primeira adocao).
#   - Primeira adocao: quem ainda nao tem a ancora nao tem como conferir a versao que a traz. Esse e o unico
#     momento sem verificacao: o aviso mostra a impressao digital da chave que passa a valer, para
#     conferir com a publicada FORA do repositorio em https://cpdf.ai/dgclaw/allowed_signers. Quem quer evitar ate isso entrega o
#     arquivo de fora com --chave-assinatura, ou recusa a adocao com --exigir-assinatura.
#   - So assinatura SSH vale: tag assinada em outro formato (OpenPGP, X.509) e recusada, e o git roda sem
#     config global nem de sistema, sem hooks, com o programa de assinatura e o arquivo de chaves fixados
#     na linha de comando.
#   - Antes de rodar o instalador como root, o clone tem que estar exatamente na versao assinada e sem
#     arquivo rastreado alterado (conferido com um indice novo, que ignora skip-worktree).
#   - Nao existe opcao para "pular a assinatura". Quem precisa instalar algo sem assinatura atualiza o
#     clone a mao e usa --sem-baixar, sabendo o que esta fazendo.
# Passo a passo de quem assina e de quem atualiza: docs/ASSINATURA.md.

ASS_ARQ_REL="seguranca/assinatura/allowed_signers"
ASS_DIR="$DG_ETC/assinatura"
ASS_ANCORA="$ASS_DIR/allowed_signers"    # a chave que vale (fora do clone)
ASS_ATIVADA="$ASS_DIR/ativada"           # existe = a protecao ja foi ligada: nao volta para a adocao
ASS_MARCO_EXTERNO="$DG_ETC/assinatura-ativada"  # sobrevive à perda isolada da pasta de assinatura
ASS_INSTALADO="$ASS_DIR/instalado"       # o commit instalado depois de conferido
ATU_ASSINATURA=""          # ativa | adocao (vazio = nao conferido, ex.: --sem-baixar)
ATU_ASSINATURA_TAG=""      # a tag assinada que foi aceita
ATU_ASSINATURA_CHAVE=""    # arquivo temporario com o allowed_signers que serve de ancora
ATU_EXIGIR_ASSINATURA=0
ATU_CHAVE_EXTERNA=""
ASS_DESTINO=""             # o commit da tag assinada aceita (vazio = nao se aplica)
ASS_BASE=""                # o commit oficial autenticado que esta no clone (_ass_head_autenticado)
ASS_BASE_TAG=""            # a tag assinada dele, quando essa versao entrou a mao e ainda nao foi instalada

# _ass_git <argumentos>: git no clone, neutralizado para verificar assinatura.
_ass_git() {
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 \
        git -c safe.directory="$ATU_REPO" -C "$ATU_REPO" \
        -c core.hooksPath=/dev/null -c core.fsmonitor=false \
        -c gpg.format=ssh -c gpg.ssh.program="$(command -v ssh-keygen)" \
        -c gpg.program=/bin/false -c gpg.x509.program=/bin/false \
        -c gpg.ssh.allowedSignersFile="$ATU_ASSINATURA_CHAVE" "$@"
}

assinatura_limpar() {
    if [ -n "$ATU_ASSINATURA_CHAVE" ]; then rm -f "$ATU_ASSINATURA_CHAVE"; fi
    ATU_ASSINATURA_CHAVE=""
}

# _ass_impressoes <arquivo allowed_signers>: uma linha por chave, com a impressao digital (SHA256:...).
_ass_impressoes() {
    local arq="$1" linha chave tmp
    command -v ssh-keygen >/dev/null 2>&1 || { printf '(sem ssh-keygen para calcular a impressao digital)\n'; return 0; }
    while IFS= read -r linha || [ -n "$linha" ]; do
        case "$linha" in ''|'#'*) continue ;; esac
        # a chave e o primeiro campo que comeca com um tipo ssh (ssh-ed25519, sk-ssh-..., ecdsa-...)
        chave="$(printf '%s\n' "$linha" | awk '{for (i = 1; i < NF; i++) if ($i ~ /^(ssh-|sk-ssh-|ecdsa-sha2-)/) {print $i " " $(i + 1); exit}}')"
        [ -n "$chave" ] || { printf '(linha que nao consegui ler como chave)\n'; continue; }
        tmp="$(mktemp)" || continue
        printf '%s\n' "$chave" >"$tmp"
        ssh-keygen -lf "$tmp" 2>/dev/null | awk '{print $2}' || printf '(chave invalida)\n'
        rm -f "$tmp"
    done <"$arq"
}

# _ass_chaves_validas <arquivo>: tem pelo menos uma chave que o ssh-keygen le, e nenhuma linha vira
# autoridade certificadora (cert-authority aceitaria qualquer chave que ela assine).
_ass_chaves_validas() {
    local arq="$1" linha chave tmp n=0
    [ -s "$arq" ] || return 1
    command -v ssh-keygen >/dev/null 2>&1 || return 1
    while IFS= read -r linha || [ -n "$linha" ]; do
        case "$linha" in ''|'#'*) continue ;; esac
        case "$linha" in *cert-authority*) return 1 ;; esac
        chave="$(printf '%s\n' "$linha" | awk '{for (i = 1; i < NF; i++) if ($i ~ /^(ssh-|sk-ssh-|ecdsa-sha2-)/) {print $i " " $(i + 1); exit}}')"
        [ -n "$chave" ] || return 1
        tmp="$(mktemp)" || return 1
        printf '%s\n' "$chave" >"$tmp"
        if ssh-keygen -lf "$tmp" >/dev/null 2>&1; then n=$((n + 1)); else rm -f "$tmp"; return 1; fi
        rm -f "$tmp"
    done <"$arq"
    [ "$n" -ge 1 ]
}

# _ass_ancora: monta o arquivo de chaves que serve de ancora. Origem, na ordem: o arquivo que a pessoa
# entregou (--chave-assinatura) e a ancora gravada em $ASS_ANCORA (fora do clone). Nunca o clone.
_ass_ancora() {
    _ass_area_protegida
    assinatura_limpar
    local tmp
    tmp="$(mktemp)" || falha "nao consegui criar um arquivo temporario para a chave de assinatura." \
        "confira o espaco em disco e a permissao de /tmp; nada foi mudado."
    chmod 600 "$tmp"
    if [ -n "$ATU_CHAVE_EXTERNA" ]; then
        if [ ! -s "$ATU_CHAVE_EXTERNA" ]; then
            rm -f "$tmp"
            falha "o arquivo de chaves '$ATU_CHAVE_EXTERNA' (--chave-assinatura) nao existe ou esta vazio." \
                  "peca a quem mantem o DG Claw o arquivo allowed_signers (conferido pelo bloco de docs/ASSINATURA.md, secao Onde conferir a chave) e passe o caminho certo. Nada foi mudado."
        fi
        cp "$ATU_CHAVE_EXTERNA" "$tmp"
        if ! _ass_chaves_validas "$tmp"; then
            rm -f "$tmp"
            falha "o arquivo de chaves '$ATU_CHAVE_EXTERNA' nao tem nenhuma chave valida (ou tem uma linha cert-authority, que nao e aceita)." \
                  "peca a quem mantem o DG Claw o allowed_signers certo (conferido pelo bloco de docs/ASSINATURA.md, secao Onde conferir a chave). Nada foi mudado."
        fi
        ATU_ASSINATURA_CHAVE="$tmp"
        ASS_ORIGEM="o arquivo que voce entregou ($ATU_CHAVE_EXTERNA)"
        return 0
    fi
    if [ -s "$ASS_ANCORA" ]; then
        cp "$ASS_ANCORA" "$tmp"
        if ! _ass_chaves_validas "$tmp"; then
            rm -f "$tmp"
            falha "a chave de assinatura gravada em $ASS_ANCORA esta ilegivel ou invalida." \
                  "nao instalei nada. Entregue o arquivo de fora (conferido pelo bloco de docs/ASSINATURA.md, secao Onde conferir a chave): sudo dgclaw atualizar --exigir-assinatura --chave-assinatura <allowed_signers> (veja docs/ASSINATURA.md)."
        fi
        ATU_ASSINATURA_CHAVE="$tmp"
        ASS_ORIGEM="a chave gravada nesta maquina ($ASS_ANCORA)"
        return 0
    fi
    rm -f "$tmp"
    ATU_ASSINATURA_CHAVE=""
    if _ass_ja_ativada; then
        falha "esta maquina ja confere a assinatura das versoes (marcador $ASS_ATIVADA), mas a chave gravada ($ASS_ANCORA) sumiu ou esta vazia. Voltar ao modo sem conferencia nao e permitido." \
              "nao instalei nada. Se foi voce quem apagou, entregue o arquivo de fora (conferido pelo bloco de docs/ASSINATURA.md, secao Onde conferir a chave): sudo dgclaw atualizar --exigir-assinatura --chave-assinatura <allowed_signers>. Se nao foi, trate como incidente e avise quem mantem o DG Claw."
    fi
    return 0
}

# _ass_tag_ssh <tag>: a assinatura da tag e SSH (nao OpenPGP nem X.509).
_ass_tag_ssh() {
    local obj
    obj="$(_ass_git cat-file tag "refs/tags/$1" 2>/dev/null)" || return 1
    # O nome DENTRO do objeto assinado tem que ser o da referencia: senao uma tag antiga assinada, republicada com outro
    # nome (v999.0.0), passaria a decidir a ordem das versoes.
    [ "$(printf '%s\n' "$obj" | sed -n 's/^tag //p' | head -n 1)" = "$1" ] || return 1
    printf '%s\n' "$obj" | grep -q -- '^-----BEGIN SSH SIGNATURE-----' || return 1
    ! printf '%s\n' "$obj" | grep -qE -- '^-----BEGIN (PGP|SIGNED MESSAGE)'
}

# _ass_tag_valida <tag>: assinatura SSH valida pela ancora. Devolve a saida do git em ASS_SAIDA.
_ass_tag_valida() {
    ASS_SAIDA=""
    _ass_tag_ssh "$1" || return 1
    ASS_SAIDA="$(_ass_git verify-tag "$1" 2>&1)"
}

# _ass_commit_chaves <commit>: o arquivo de chaves do commit e valido (existe, tem chave, sem cert-authority).
_ass_commit_chaves() {
    local tmp rc=1
    tmp="$(mktemp)" || return 1
    if _ass_git show "$1:$ASS_ARQ_REL" >"$tmp" 2>/dev/null && _ass_chaves_validas "$tmp"; then rc=0; fi
    rm -f "$tmp"
    return $rc
}

# _ass_exigir_chaves <tag> <commit>: a versao assinada traz um arquivo de chaves que serve para conferir a seguinte.
_ass_exigir_chaves() {
    _ass_commit_chaves "$2" \
        || falha "a versao assinada $1 nao traz um arquivo de chaves valido ($ASS_ARQ_REL ausente, vazio ou ilegivel); instalar deixaria o DG Claw sem conferir assinatura nas proximas vezes." \
                 "nao instalei. Avise quem mantem o DG Claw: uma versao assinada nao pode remover a chave. Nada foi mudado."
}

# _ass_so_commits_do_dono <base> <HEAD>: acima da base autenticada so ha commit feito nesta maquina. Commit que
# veio do GitHub (da branch oficial ou de uma tag de versao) e nao esta na base e codigo oficial que ninguem
# assinou: nao passa por personalizacao. Sem a referencia da branch oficial nao da para saber, entao recusa.
_ass_so_commits_do_dono() {
    _ass_git merge-base --is-ancestor "$1" "$2" 2>/dev/null && _ass_nada_do_github "$1" "$2"
}
# _ass_tags: as tags de versao (vX.Y.Z), da mais nova para a mais antiga.
_ass_tags() { _ass_git for-each-ref --format='%(refname:strip=2)' 'refs/tags/v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -Vr || true; }

# _ass_nada_do_github <base> <HEAD>: o que o HEAD tem e a base nao tem foi todo feito nesta maquina.
_ass_nada_do_github() {
    local base="$1" head="$2" oficial="refs/remotes/origin/${DGCLAW_RAMO_OFICIAL:-main}" todos dono
    todos="$(_ass_git rev-list --count "$head" "^$base" 2>/dev/null)" || return 1
    # shellcheck disable=SC2046 # uma tag por palavra, ja filtradas pelo formato
    dono="$(_ass_git rev-list --count "$head" "^$base" --not "$oficial" $(_ass_tags | sed 's|^|refs/tags/|') 2>/dev/null)" || return 1
    [ "$todos" = "$dono" ]
}

# _ass_head_autenticado <HEAD>: o que esta no clone ja foi autenticado antes. Define ASS_BASE, o commit oficial
# autenticado: o proprio HEAD (o gravado em $ASS_INSTALADO ou o de uma tag assinada valida) ou, com
# personalizacoes, a versao que esta por baixo dos commits do dono. A tag vem antes do gravado porque ela
# continua valendo quando o dono refaz a branch, e porque versoes antigas gravavam ali o commit personalizado.
_ass_head_autenticado() {
    local head="$1" inst="" versao="" t c
    ASS_BASE=""; ASS_BASE_TAG=""
    [ -s "$ASS_INSTALADO" ] && inst="$(head -n 1 "$ASS_INSTALADO")"
    [[ "$inst" =~ ^[0-9a-f]{40}$ ]] || inst=""
    # O numero da versao instalada sai do proprio commit gravado, que so muda depois de conferido. Versoes antigas
    # gravavam ali o commit do dono: fora do historico oficial, nao serve de prova.
    if [ -n "$inst" ] && _ass_git merge-base --is-ancestor "$inst" "refs/remotes/origin/${DGCLAW_RAMO_OFICIAL:-main}" 2>/dev/null; then versao="v$(_ass_git show "$inst:VERSION" 2>/dev/null | head -n 1)"; fi
    [[ "$versao" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || versao=""
    for t in $(_ass_tags); do
        c="$(_ass_git rev-parse --verify --quiet "refs/tags/$t^{commit}")" || continue
        if [ "$c" != "$head" ]; then
            if [ "${PERS_ATIVO:-0}" != 1 ] || ! _ass_so_commits_do_dono "$c" "$head"; then continue; fi
        fi
        if _ass_tag_valida "$t"; then
            ASS_BASE="$c"
            # Versao que ja entrou no clone a mao e ainda nao foi instalada: vale como a que vem pelo download,
            # inclusive na troca de chave. So com numero maior que o da instalada; na duvida, a chave fica como
            # esta (quem precisar troca com --chave-assinatura).
            if [ -n "$versao" ] && [ "$versao" != "$t" ] \
                && [ "$(printf '%s\n%s\n' "$versao" "$t" | sort -V | tail -n 1)" = "$t" ]; then ASS_BASE_TAG="$t"; fi
            return 0
        fi
    done
    if [ -n "$inst" ]; then
        if [ "$head" = "$inst" ] || { [ "${PERS_ATIVO:-0}" = 1 ] && _ass_so_commits_do_dono "$inst" "$head"; }; then
            ASS_BASE="$inst"; return 0
        fi
    fi
    return 1
}

_ass_ja_ativada() {
    [ -e "$ASS_ATIVADA" ] || [ -e "$ASS_INSTALADO" ] || [ -e "$ASS_MARCO_EXTERNO" ]
}

_ass_area_protegida() {
    local arq
    for arq in "$DG_ETC" "$ASS_DIR" "$ASS_ANCORA" "$ASS_ATIVADA" "$ASS_INSTALADO" "$ASS_MARCO_EXTERNO"; do
        [ -e "$arq" ] || [ -L "$arq" ] || continue
        if [ -L "$arq" ] || [ ! -O "$arq" ] || (( (8#$(stat -c %a -- "$arq") & 022) != 0 )); then
            falha "o estado da assinatura tem dono, tipo ou permissões inseguros." "confira os caminhos em $DG_ETC antes de reinstalar."
        fi
        case "$arq" in
            "$DG_ETC"|"$ASS_DIR") [ -d "$arq" ] || falha "a pasta de confiança não é um diretório." "confira $arq." ;;
            *) [ -f "$arq" ] || falha "o estado da assinatura não é arquivo regular." "confira $arq." ;;
        esac
    done
}

# O install.sh já está em execução a partir de uma distribuição escolhida pelo dono.
# Guarda a chave dessa instalação sem declarar seu HEAD autenticado: isso exige tag válida.
assinatura_inicializar_instalacao() (
    [ "$ENSAIO" != 1 ] || return 0
    local fonte="$1" temp
    _ass_area_protegida
    command -v ssh-keygen >/dev/null || falha "falta ssh-keygen para conferir a chave pública." "instale o pacote openssh-client e repita."
    if [ -e "$ASS_ANCORA" ]; then
        _ass_chaves_validas "$ASS_ANCORA" || falha "a chave de assinatura instalada é inválida." "recupere a chave por um canal de confiança (conferida pelo bloco de docs/ASSINATURA.md, secao Onde conferir a chave)."
        [ -e "$ASS_ATIVADA" ] || (umask 022; date +%F > "$ASS_ATIVADA") || return 1
        [ -e "$ASS_MARCO_EXTERNO" ] || (umask 022; set -C; : > "$ASS_MARCO_EXTERNO")
        return
    fi
    if _ass_ja_ativada; then
        falha "a chave da instalação já protegida está ausente." "recupere a chave por um canal de confiança (conferida pelo bloco de docs/ASSINATURA.md, secao Onde conferir a chave) antes de continuar."
    fi
    if [ ! -f "$fonte" ] || [ -L "$fonte" ]; then
        falha "falta a chave pública da distribuição." "confira a origem e a integridade do pacote."
    fi
    temp=$(mktemp -d "$DG_ETC/.assinatura.XXXXXXXX") || return 1
    trap 'rm -rf -- "$temp"' EXIT
    install -m 644 -- "$fonte" "$temp/allowed_signers" || return 1
    _ass_chaves_validas "$temp/allowed_signers" || falha "a distribuição trouxe uma chave pública inválida." "confira a origem e a integridade do pacote."
    (umask 022; date +%F > "$temp/ativada") || return 1
    chmod 755 "$temp" || return 1
    mv -T -- "$temp" "$ASS_DIR" || falha "não consegui inicializar a pasta de assinatura." "confira o estado existente e o espaço em $DG_ETC."
    [ -e "$ASS_MARCO_EXTERNO" ] || (umask 022; set -C; : > "$ASS_MARCO_EXTERNO") || return 1
    info "Chave de assinatura gravada. Confira a impressão digital com a que o bloco da seção Onde conferir a chave (docs/ASSINATURA.md) mostra para o arquivo de https://cpdf.ai/dgclaw/allowed_signers:"
    _ass_impressoes "$ASS_ANCORA"
)

# _ass_persistir <arquivo de chaves> [commit]: grava a ancora, o marcador "ativada" e (se vier) o commit instalado.
_ass_persistir() {
    ( umask 022; mkdir -p "$ASS_DIR" && chmod 755 "$ASS_DIR" \
        && cp "$1" "$ASS_ANCORA.novo" && chmod 644 "$ASS_ANCORA.novo" && mv -f "$ASS_ANCORA.novo" "$ASS_ANCORA" \
        && date +%Y-%m-%d >"$ASS_ATIVADA" \
        && { [ -z "${2:-}" ] || { printf '%s\n' "$2" >"$ASS_INSTALADO.novo" && mv -f "$ASS_INSTALADO.novo" "$ASS_INSTALADO"; }; } )
}

# assinatura_persistir_antes: com a chave entregue de fora (--chave-assinatura) e ainda sem ancora gravada, grava a ancora e
# o marcador ANTES do instalador: se nao der, nada e instalado (senao a proxima rodada voltaria para a adocao).
assinatura_persistir_antes() {
    [ "$ATU_ASSINATURA" = ativa ] && [ "$ENSAIO" != 1 ] || return 0
    [ -n "$ATU_CHAVE_EXTERNA" ] && [ -s "$ATU_ASSINATURA_CHAVE" ] || return 0
    _ass_area_protegida
    if [ -e "$ASS_ATIVADA" ] && _ass_chaves_validas "$ASS_ANCORA"; then return 0; fi
    _ass_persistir "$ATU_ASSINATURA_CHAVE" "" \
        || falha "nao consegui gravar a chave de assinatura em $ASS_DIR antes de instalar; sem ela o DG Claw voltaria a atualizar sem conferir." \
                 "confira a permissao e o espaco de $DG_ETC e rode de novo. Nada foi instalado."
}

# assinatura_gravar_estado: depois que o instalador terminou com sucesso, grava (fora do clone) a chave que
# vale, o marcador "ativada" e o commit instalado. Na primeira adocao, a chave e a da versao que acabou de ser
# instalada (a impressao digital foi mostrada antes).
assinatura_gravar_estado() {
    [ "$ENSAIO" != 1 ] || return 0
    local fonte="" commit tmp
    commit="$(_git rev-parse HEAD 2>/dev/null)" || return 0
    tmp="$(mktemp)" || { aviso "nao consegui gravar o estado da assinatura (arquivo temporario)."; return 0; }
    case "$ATU_ASSINATURA" in
        ativa)
            commit="${ASS_DESTINO:-$commit}"
            if [ -n "$ATU_ASSINATURA_TAG" ] && _ass_git show "$commit:$ASS_ARQ_REL" >"$tmp" 2>/dev/null && _ass_chaves_validas "$tmp"; then fonte="$tmp"
            elif [ -n "$ATU_CHAVE_EXTERNA" ] && [ -s "$ATU_ASSINATURA_CHAVE" ]; then fonte="$ATU_ASSINATURA_CHAVE"
            elif [ -s "$ATU_ASSINATURA_CHAVE" ]; then fonte="$ATU_ASSINATURA_CHAVE"; fi ;;
        adocao)
            if [ "${PERS_ATIVO:-0}" = 1 ]; then commit="${ATU_DESTINO:-$commit}"; fi
            if _git show "$commit:$ASS_ARQ_REL" >"$tmp" 2>/dev/null && _ass_chaves_validas "$tmp"; then fonte="$tmp"; fi ;;
        *) rm -f "$tmp"; return 0 ;;
    esac
    if [ -n "$fonte" ]; then
        _ass_persistir "$fonte" "$commit" \
            || { rm -f "$tmp"; falha "instalei a versao, mas nao consegui gravar a chave de assinatura em $ASS_DIR; sem ela a proxima atualizacao nao seria conferida." \
                 "confira a permissao e o espaco de $DG_ETC e rode de novo: sudo dgclaw atualizar --sem-baixar"; }
    fi
    rm -f "$tmp"
    return 0
}

# _ass_aviso_adocao <commit candidato>: nao ha chave instalada ainda; mostra o que passa a valer.
_ass_aviso_adocao() {
    local para="$1" tmp imp
    if [ "$ATU_EXIGIR_ASSINATURA" = 1 ]; then
        falha "esta instalacao ainda nao tem a chave de assinatura das versoes, e voce pediu --exigir-assinatura, entao nao baixei nada." \
              "peca a quem mantem o DG Claw o arquivo allowed_signers (baixado de https://cpdf.ai/dgclaw/allowed_signers e conferido pelo bloco de docs/ASSINATURA.md, secao Onde conferir a chave) e rode: sudo dgclaw atualizar --exigir-assinatura --chave-assinatura <arquivo>. Veja docs/ASSINATURA.md. Nada foi mudado."
    fi
    if [ -n "$para" ] && tmp="$(mktemp)" && _git show "$para:$ASS_ARQ_REL" >"$tmp" 2>/dev/null && [ -s "$tmp" ]; then
        imp="$(_ass_impressoes "$tmp")"
        aviso "esta e a atualizacao em que o DG Claw passa a conferir a assinatura das versoes. Como a sua instalacao ainda nao tem a chave, esta vez nao da para conferir: a chave vem junto com a versao nova."
        printf '   Impressao digital da chave que passa a valer:\n' >&2
        printf '%s\n' "$imp" | sed 's/^/     /' >&2
        printf '   Confira se ela e SHA256:P/OPSGe6eR7cbh6tn5BGzP6hyGcUGErdh4wuPKxhaTw, a mesma publicada fora do repositorio em https://cpdf.ai/dgclaw/allowed_signers. Se for diferente, nao siga: interrompa agora (Ctrl+C) ou volte com sudo dgclaw atualizar --voltar <backup>.\n' >&2
        printf '   Para nao depender disto, entregue o arquivo de chaves de fora: sudo dgclaw atualizar --exigir-assinatura --chave-assinatura <arquivo> (veja docs/ASSINATURA.md).\n' >&2
        rm -f "$tmp"
    else
        [ -z "${tmp:-}" ] || rm -f "$tmp"
        info "esta versao ainda nao traz a chave de assinatura (seguranca/assinatura/allowed_signers), entao a atualizacao nao confere assinatura; ela passa a valer na versao que trouxer a chave."
    fi
}

# assinatura_resolver <commit que seria instalado sem assinatura>
# Define ATU_ASSINATURA e, no modo "ativa", ASS_DESTINO (o commit da tag assinada mais nova, ou o proprio
# instalado, sem os commits do dono, quando ele ja foi autenticado) e ATU_ASSINATURA_TAG. Falha, explicando, se houver versao nova sem
# assinatura valida ou se o que esta no clone nunca foi autenticado.
assinatura_resolver() {
    local candidato="${1:-}" atual tags t commit recusadas="" achou=0
    ASS_DESTINO=""; ATU_ASSINATURA_TAG=""; ATU_ASSINATURA=""
    ASS_ORIGEM=""
    _ass_ancora
    if [ -z "$ATU_ASSINATURA_CHAVE" ]; then
        ATU_ASSINATURA=adocao
        _ass_aviso_adocao "$candidato"
        return 0
    fi
    ATU_ASSINATURA=ativa
    command -v ssh-keygen >/dev/null 2>&1 \
        || falha "falta o ssh-keygen (pacote openssh-client), que confere a assinatura das versoes." \
                 "instale: sudo apt-get install -y openssh-client; depois rode de novo. Nada foi mudado."
    info "conferindo a assinatura das versoes (chave de $ASS_ORIGEM)"
    # Tag que ja existe aqui nao pode ser trocada pelo fetch: se o GitHub mudou uma tag, o fetch recusa e isso e sinal ruim.
    _ass_git fetch --tags origin >/dev/null 2>&1 \
        || falha "nao consegui baixar as tags de versao do GitHub (sem internet, ou uma tag que ja existia aqui foi alterada no GitHub, o que e sinal de problema)." \
                 "confira a internet (curl -I https://github.com). Se a internet esta boa, NAO force: avise quem mantem o DG Claw, que a tag foi mudada. Nada foi mudado."
    atual="$(_git rev-parse HEAD)"
    tags="$(_ass_tags)"
    for t in $tags; do
        commit="$(_ass_git rev-parse --verify --quiet "refs/tags/$t^{commit}")" || continue
        # mesma versao ou anterior a que esta instalada: nada a instalar (e as seguintes, mais velhas, tambem nao)
        # Uma tag nao autenticada nunca decide nada: so a tag com assinatura valida pode encerrar a busca.
        if [ "$(_ass_git cat-file -t "refs/tags/$t" 2>/dev/null)" != tag ]; then
            if [ "$commit" != "$atual" ] && ! _ass_git merge-base --is-ancestor "$commit" "$atual" 2>/dev/null; then recusadas="$recusadas $t(tag sem assinatura)"; fi
            continue
        fi
        if ! _ass_tag_valida "$t"; then
            if [ "$commit" != "$atual" ] && ! _ass_git merge-base --is-ancestor "$commit" "$atual" 2>/dev/null; then recusadas="$recusadas $t(assinatura invalida, de outra chave ou de outro formato)"; fi
            continue
        fi
        if [ "$commit" = "$atual" ] || _ass_git merge-base --is-ancestor "$commit" "$atual" 2>/dev/null; then break; fi
        _ass_exigir_chaves "$t" "$commit"
        ASS_DESTINO="$commit"; ATU_ASSINATURA_TAG="$t"; achou=1
        ok "versao $t: assinatura valida ($(printf '%s' "$ASS_SAIDA" | grep -m1 -oE 'SHA256:[A-Za-z0-9+/]+' || printf 'chave fixada'))"
        break
    done
    if [ "$achou" = 0 ] && _ass_head_autenticado "$atual" && [ -n "$ASS_BASE_TAG" ] && [ -n "$recusadas" ]; then
        # O dono ja juntou ao clone uma versao assinada mais nova que a instalada: ela e a desta rodada. Outra, que a
        # chave atual nao confere, fica para a proxima: pode ser a primeira assinada pela chave que esta versao traz.
        _ass_exigir_chaves "$ASS_BASE_TAG" "$ASS_BASE"
        ASS_DESTINO="$ASS_BASE"; ATU_ASSINATURA_TAG="$ASS_BASE_TAG"; achou=1
        ok "versao $ASS_BASE_TAG: assinatura valida, e ela ja esta no clone"
    fi
    if [ "$achou" = 1 ] && [ -n "$recusadas" ]; then
        aviso "tem versao mais nova no GitHub sem assinatura valida, e eu a ignorei:$recusadas. Instalo so a ${ATU_ASSINATURA_TAG}, que esta assinada. Avise quem mantem o DG Claw."
    fi
    if [ "$achou" = 0 ] && [ -n "$recusadas" ]; then
        falha "ha versao nova no GitHub SEM assinatura valida da chave deste DG Claw:$recusadas. Nao instalei nada." \
              "isso pode ser uma tag que o mantenedor esqueceu de assinar, ou um ataque. Nao contorne: avise quem mantem o DG Claw e espere uma versao assinada (docs/ASSINATURA.md). Seus dados nao foram tocados."
    fi
    if [ "$achou" = 0 ]; then
        # Sem versao assinada mais nova, o que vale e o que ja esta no clone, e isso so vale se ja foi autenticado.
        if [ -z "$ASS_BASE" ]; then
            if [ "${PERS_ATIVO:-0}" = 1 ]; then
                falha "a branch das personalizacoes ($ATU_REPO) esta em ${atual:0:10}, e o que ha por baixo dos commits do dono nao e so uma versao assinada: tem commit do GitHub que ainda nao saiu em versao assinada, ou uma base que esta maquina nunca conferiu. Nao ha versao assinada mais nova para trocar. Nao instalei nada." \
                      "se a branch foi refeita por cima da main, volte para a copia de antes dela (git -C $ATU_REPO branch --list '$(_pers_ramo)-antes-*') e junte a versao assinada, como no capitulo \"Personalizacao que cruza com a versao nova\" de docs/ATUALIZAR.md. Ou espere a proxima versao assinada. Se ninguem mexeu no clone, trate como incidente. Seus dados nao foram tocados."
            fi
            falha "o clone ($ATU_REPO) esta em ${atual:0:10}, que nao e uma versao assinada nem o commit que esta maquina instalou depois de conferir, e nao ha versao assinada mais nova para trocar. Nao instalei nada." \
                  "se voce mesmo mudou o clone, volte para a versao oficial (cd $ATU_REPO && git fetch --tags && git checkout <tag vX.Y.Z assinada>); se nao foi voce, trate como incidente. Espere uma versao assinada (docs/ASSINATURA.md). Seus dados nao foram tocados."
        fi
        ASS_DESTINO="$ASS_BASE"
        if [ -n "$ASS_BASE_TAG" ]; then
            _ass_exigir_chaves "$ASS_BASE_TAG" "$ASS_BASE"
            ATU_ASSINATURA_TAG="$ASS_BASE_TAG"
        fi
        ok "nenhuma versao assinada mais nova que a instalada"
    fi
}

# assinatura_reconferir: logo antes de baixar, a tag aceita continua apontando para o mesmo commit e continua valida.
assinatura_reconferir() {
    [ "$ATU_ASSINATURA" = ativa ] && [ -n "$ATU_ASSINATURA_TAG" ] || return 0
    if [ -z "$ATU_ASSINATURA_CHAVE" ] || [ ! -s "$ATU_ASSINATURA_CHAVE" ]; then
        falha "perdi o arquivo de chaves que serve de ancora (o arquivo temporario sumiu)." "rode de novo: sudo dgclaw atualizar. Nada foi mudado alem do backup."
    fi
    local commit
    commit="$(_ass_git rev-parse --verify --quiet "refs/tags/$ATU_ASSINATURA_TAG^{commit}")" || commit=""
    if [ "$commit" != "$ASS_DESTINO" ] || ! _ass_tag_valida "$ATU_ASSINATURA_TAG"; then
        falha "a tag $ATU_ASSINATURA_TAG mudou (ou deixou de ser valida) entre a conferencia e o download. Nao instalei nada." \
              "isso nao deveria acontecer. Avise quem mantem o DG Claw e rode de novo depois. O backup ja foi feito; nada mais foi mudado."
    fi
}

# assinatura_exigir_head: antes de rodar o install.sh como root, o que esta no clone e exatamente a versao
# assinada (com personalizacoes: a versao assinada com so os commits do dono por cima), e
# nenhum arquivo rastreado difere do commit, mesmo os marcados com skip-worktree ou assume-unchanged.
# Na volta (rollback) nao se aplica: ela devolve o commit e o estado gravados no backup.
assinatura_exigir_head() {
    [ "$ATU_ASSINATURA" = ativa ] && [ -n "$ASS_DESTINO" ] || return 0
    [ "$ENSAIO" != 1 ] || return 0
    local head base idx rc=0
    head="$(_git rev-parse HEAD)"
    if [ "${PERS_ATIVO:-0}" = 1 ]; then
        _ass_so_commits_do_dono "$ASS_DESTINO" "$head" \
            || falha "o clone ($ATU_REPO) esta em ${head:0:10}, e ele nao e a versao assinada ${ATU_ASSINATURA_TAG:-aceita} (${ASS_DESTINO:0:10}) so com os commits do dono por cima. Nao rodei o instalador, porque ele roda como root." \
                     "rode de novo: sudo dgclaw atualizar. Seus dados estao no backup."
        base="$head"
    else
        [ "$head" = "$ASS_DESTINO" ] \
            || falha "o clone ($ATU_REPO) esta em ${head:0:10}, e a versao assinada ${ATU_ASSINATURA_TAG:-aceita} e ${ASS_DESTINO:0:10}. Nao rodei o instalador, porque ele roda como root." \
                     "deixe o clone exatamente na versao assinada (cd $ATU_REPO && git merge --ff-only $ASS_DESTINO) ou rode: sudo dgclaw atualizar. Seus dados estao no backup."
        base="$ASS_DESTINO"
    fi
    # Indice novo: nao herda skip-worktree nem assume-unchanged do indice do clone.
    idx="$(mktemp)" || falha "nao consegui criar um arquivo temporario para conferir o clone." "confira o espaco em disco e a permissao de /tmp. Nada foi instalado."
    rm -f "$idx"   # o git cria o indice novo no mesmo caminho, que acabou de ser criado por nos (nome nao previsivel)
    GIT_INDEX_FILE="$idx" _ass_git read-tree "$base" >/dev/null 2>&1 \
        && GIT_INDEX_FILE="$idx" _ass_git update-index -q --refresh >/dev/null 2>&1 \
        && GIT_INDEX_FILE="$idx" _ass_git diff-files --quiet >/dev/null 2>&1 || rc=1
    rm -f "$idx"
    [ "$rc" = 0 ] \
        || falha "ha arquivo do clone ($ATU_REPO) diferente do commit ${base:0:10} (ou o clone esconde alteracoes com skip-worktree). Nao rodei o instalador, porque ele roda como root." \
                 "veja: cd $ATU_REPO && git ls-files -v | grep -v '^H' ; e: git status. Deixe o clone igual ao commit (git checkout -- . e git update-index --no-skip-worktree --no-assume-unchanged <arquivo>) ou, se a mudanca e sua, guarde-a na branch das personalizacoes. Seus dados estao no backup."
}

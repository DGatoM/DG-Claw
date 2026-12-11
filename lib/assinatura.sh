#!/usr/bin/env bash
# lib/assinatura.sh: a atualizacao so instala versao ASSINADA pela chave do projeto.
#
# Carregado com `source` pelo bin/dgclaw (junto com lib/atualizar.sh), nunca executado. Usa as
# funcoes de lib/comum.sh e de lib/atualizar.sh (falha, ok, info, aviso, _git).
# shellcheck disable=SC2154,SC2034
#
# O problema: o `dgclaw atualizar` baixa o codigo do GitHub e roda o install.sh dele como root. Quem
# controlasse o repositorio (ou o clone) executaria codigo como root em todo servidor. A defesa e a
# assinatura: a versao so e instalada se a TAG de release (vX.Y.Z) tiver uma assinatura SSH valida
# de uma chave que ja estava no codigo instalado.
#
# Modelo de confianca:
#   - A ANCORA (a chave que vale) fica FORA do clone, em $DG_ETC/assinatura/allowed_signers (so root grava),
#     junto com dois marcadores: "ativada" (a protecao ja foi ligada nesta maquina, entao nao existe volta
#     para a adocao) e "instalado" (o commit que foi instalado depois de conferido). O clone nao e fonte de
#     confianca: quem mexe no clone nao muda a ancora. A ancora so e atualizada por uma versao assinada pela
#     chave que ja valia (troca de chave) e so depois de o instalador dessa versao terminar com sucesso.
#   - A chave publica tambem viaja no repositorio, em seguranca/assinatura/allowed_signers, mas so como
#     CANDIDATA: entra na ancora quando a versao que a traz foi aceita (assinada pela chave anterior, ou
#     na primeira adocao).
#   - Primeira adocao: quem ainda nao tem a ancora nao tem como conferir a versao que a traz. Esse e o unico
#     momento sem verificacao: o aviso mostra a impressao digital da chave que passa a valer, para
#     conferir com a que o Danilo divulgou FORA do repositorio. Quem quer evitar ate isso entrega o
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
ASS_ADOCAO_HEAD=""         # o commit conferido antes do instalador na adocao
ASS_ADOCAO_CANONICO=""     # as chaves (versao canonica) que o aviso de adocao mostrou: so elas podem virar ancora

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

# _ass_canonico <arquivo> <saida>: o UNICO leitor do allowed_signers. Aceita so o formato oficial, linha a linha:
#   releases namespaces="git" ssh-ed25519 <base64>
# (espaco simples, nada antes nem depois). Qualquer outra linha reprova o arquivo inteiro, porque o OpenSSH le
# opcoes, aspas e tipos de chave de um jeito que um awk nao reproduz. Em caso de sucesso grava em <saida> a
# versao regravada (uma linha por chave) e devolve 0; senao devolve 1 e nao toca em <saida>. Em caso de sucesso,
# ASS_CANON_IMPRESSOES guarda as impressoes calculadas na validacao (uma por linha, na ordem).
ASS_CANON_IMPRESSOES=""
_ass_canonico() {
    local LC_ALL=C
    local arq="$1" saida="$2" linha tmp chave info fp n=0 vistas="" fmt imps=""
    ASS_CANON_IMPRESSOES=""
    fmt='^releases namespaces="git" ssh-ed25519 [A-Za-z0-9+/]+={0,2}$'
    command -v ssh-keygen >/dev/null 2>&1 || return 1
    [ -f "$arq" ] && [ -s "$arq" ] || return 1
    # o bash descarta bytes NUL ao ler, entao uma linha com NUL passaria pelo formato; arquivo com NUL e recusado
    tr -d '\000' <"$arq" | cmp -s - "$arq" || return 1
    tmp="$(mktemp)" || return 1
    chave="$(mktemp)" || { rm -f "$tmp"; return 1; }
    while IFS= read -r linha || [ -n "$linha" ]; do
        if [[ ! "$linha" =~ $fmt ]]; then rm -f "$tmp" "$chave"; return 1; fi
        printf '%s\n' "${linha#releases namespaces=\"git\" }" >"$chave" || { rm -f "$tmp" "$chave"; return 1; }
        info="$(ssh-keygen -lf "$chave" 2>/dev/null)" || { rm -f "$tmp" "$chave"; return 1; }
        case "$info" in *"(ED25519)") ;; *) rm -f "$tmp" "$chave"; return 1 ;; esac
        fp="$(printf '%s\n' "$info" | awk '{print $2}')"
        case " $vistas " in *" $fp "*) rm -f "$tmp" "$chave"; return 1 ;; esac
        vistas="$vistas $fp"
        imps="${imps}${fp}"$'\n'
        n=$((n + 1))
        [ "$n" -le 16 ] || { rm -f "$tmp" "$chave"; return 1; }
        printf '%s\n' "$linha" >>"$tmp" || { rm -f "$tmp" "$chave"; return 1; }
    done <"$arq"
    rm -f "$chave"
    [ "$n" -ge 1 ] || { rm -f "$tmp"; return 1; }
    local final
    final="$(mktemp "$saida.XXXXXX")" || { rm -f "$tmp"; return 1; }
    if cat "$tmp" >"$final" && mv -f "$final" "$saida"; then rm -f "$tmp"; ASS_CANON_IMPRESSOES="${imps%$'\n'}"; return 0; fi
    rm -f "$tmp" "$final"
    return 1
}

# _ass_impressoes <arquivo allowed_signers>: uma linha por chave da versao canonica, com a impressao digital (SHA256:...).
_ass_impressoes() {
    local can linhas
    can="$(mktemp)" || return 1
    if ! _ass_canonico "$1" "$can"; then
        rm -f "$can"
        printf '(arquivo de chaves fora do formato oficial)\n'
        return 1
    fi
    linhas="$(grep -c . "$can")"
    rm -f "$can"
    [ "$(printf '%s\n' "$ASS_CANON_IMPRESSOES" | grep -c .)" = "$linhas" ] || { printf '(impressoes digitais nao conferem com o arquivo de chaves)\n'; return 1; }
    printf '%s\n' "$ASS_CANON_IMPRESSOES"
}

# _ass_chaves_validas <arquivo>: o arquivo esta no formato oficial (ver _ass_canonico).
_ass_chaves_validas() {
    local can rc=0
    can="$(mktemp)" || return 1
    _ass_canonico "$1" "$can" || rc=1
    rm -f "$can"
    return "$rc"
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
                  "peca a quem mantem o DG Claw o arquivo allowed_signers e passe o caminho certo. Nada foi mudado."
        fi
        if ! _ass_canonico "$ATU_CHAVE_EXTERNA" "$tmp"; then
            rm -f "$tmp"
            falha "o arquivo de chaves '$ATU_CHAVE_EXTERNA' esta fora do formato oficial (so linhas 'releases namespaces=\"git\" ssh-ed25519 <chave>', sem comentario, sem cert-authority, ate 16 chaves distintas)." \
                  "peca a quem mantem o DG Claw o allowed_signers certo (veja docs/ASSINATURA.md). Nada foi mudado."
        fi
        ATU_ASSINATURA_CHAVE="$tmp"
        ASS_ORIGEM="o arquivo que voce entregou ($ATU_CHAVE_EXTERNA)"
        return 0
    fi
    if [ -s "$ASS_ANCORA" ]; then
        if ! _ass_canonico "$ASS_ANCORA" "$tmp"; then
            rm -f "$tmp"
            falha "a chave de assinatura gravada em $ASS_ANCORA esta ilegivel ou invalida." \
                  "nao instalei nada. A chave guardada esta fora do formato oficial que esta versao exige. Confira o arquivo allowed_signers oficial pelo grupo oficial do DG Claw (ou pela aula oficial da CPDF) e troque-o com: sudo install -m 644 -o root -g root <arquivo> $ASS_ANCORA ; depois rode a atualizacao de novo. Ou entregue o arquivo de fora: sudo dgclaw atualizar --exigir-assinatura --chave-assinatura <allowed_signers> (veja docs/ASSINATURA.md)."
        fi
        ATU_ASSINATURA_CHAVE="$tmp"
        ASS_ORIGEM="a chave gravada nesta maquina ($ASS_ANCORA)"
        return 0
    fi
    rm -f "$tmp"
    ATU_ASSINATURA_CHAVE=""
    if _ass_ja_ativada; then
        falha "esta maquina ja confere a assinatura das versoes (marcador $ASS_ATIVADA), mas a chave gravada ($ASS_ANCORA) sumiu ou esta vazia. Voltar ao modo sem conferencia nao e permitido." \
              "nao instalei nada. Se foi voce quem apagou, entregue o arquivo de fora: sudo dgclaw atualizar --exigir-assinatura --chave-assinatura <allowed_signers>. Se nao foi, trate como incidente e avise quem mantem o DG Claw."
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

# _ass_head_autenticado <HEAD>: o que esta no clone ja foi autenticado antes: e o commit gravado em
# $ASS_INSTALADO, ou e o commit de uma tag assinada valida, ou (com personalizacoes) e a ultima versao
# autenticada com os commits do proprio dono por cima.
_ass_head_autenticado() {
    local head="$1" inst="" t c
    [ -s "$ASS_INSTALADO" ] && inst="$(head -n 1 "$ASS_INSTALADO")"
    [[ "$inst" =~ ^[0-9a-f]{40}$ ]] || inst=""
    if [ -n "$inst" ] && [ "$head" = "$inst" ]; then return 0; fi
    if [ "${PERS_ATIVO:-0}" = 1 ] && [ -n "$inst" ] && _ass_git merge-base --is-ancestor "$inst" "$head" 2>/dev/null; then return 0; fi
    for t in $(_ass_git for-each-ref --format='%(refname:strip=2)' 'refs/tags/v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' || true); do
        c="$(_ass_git rev-parse --verify --quiet "refs/tags/$t^{commit}")" || continue
        [ "$c" = "$head" ] || continue
        if _ass_tag_valida "$t"; then return 0; fi
    done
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
    local fonte="$1" temp imps
    _ass_area_protegida
    command -v ssh-keygen >/dev/null || falha "falta ssh-keygen para conferir a chave pública." "instale o pacote openssh-client e repita."
    if [ -e "$ASS_ANCORA" ]; then
        _ass_chaves_validas "$ASS_ANCORA" || falha "a chave de assinatura guardada neste servidor ($ASS_ANCORA) está fora do formato oficial que esta versão exige." \
            "confira o arquivo allowed_signers oficial pelo grupo oficial do DG Claw (ou pela aula oficial da CPDF), troque-o com: sudo install -m 644 -o root -g root <arquivo> $ASS_ANCORA e rode a atualização de novo."
        [ -e "$ASS_ATIVADA" ] || (umask 022; date +%F > "$ASS_ATIVADA") || return 1
        [ -e "$ASS_MARCO_EXTERNO" ] || (umask 022; set -C; : > "$ASS_MARCO_EXTERNO")
        return
    fi
    if _ass_ja_ativada; then
        falha "a chave da instalação já protegida está ausente." "recupere a chave por um canal de confiança antes de continuar."
    fi
    if [ ! -f "$fonte" ] || [ -L "$fonte" ]; then
        falha "falta a chave pública da distribuição." "confira a origem e a integridade do pacote."
    fi
    temp=$(mktemp -d "$DG_ETC/.assinatura.XXXXXXXX") || return 1
    trap 'rm -rf -- "$temp"' EXIT
    _ass_canonico "$fonte" "$temp/allowed_signers" || falha "a distribuição trouxe uma chave pública inválida ou fora do formato oficial." "confira a origem e a integridade do pacote."
    chmod 644 "$temp/allowed_signers" || return 1
    (umask 022; date +%F > "$temp/ativada") || return 1
    chmod 755 "$temp" || return 1
    mv -T -- "$temp" "$ASS_DIR" || falha "não consegui inicializar a pasta de assinatura." "confira o estado existente e o espaço em $DG_ETC."
    [ -e "$ASS_MARCO_EXTERNO" ] || (umask 022; set -C; : > "$ASS_MARCO_EXTERNO") || return 1
    info "Proteção das atualizações ligada. Desde a versão 1.2.0, toda versão do DG Claw sai assinada pela equipe da CPDF, e o comando de atualizar (sudo dgclaw atualizar, ou pedir ao Admin) só instala uma versão nova se a assinatura for a oficial. Assim ninguém consegue empurrar uma cópia alterada do programa para você. Duas exceções ficam fora dessa garantia: a opção --sem-baixar, que instala o que já está na pasta do DG Claw neste servidor sem conferir assinatura, e as personalizações locais (dgclaw personalizar), que entram por cima da versão oficial. Nos dois casos o que não veio da versão assinada fica sob responsabilidade do dono, então só use --sem-baixar se você mesmo preparou essa pasta."
    imps="$(_ass_impressoes "$ASS_ANCORA")" || falha "nao consegui calcular as impressoes digitais da chave guardada." "confira o arquivo $ASS_ANCORA e a origem do pacote."
    printf '   Impressões digitais das chaves guardadas (%s chave(s); cada uma é uma identidade de assinatura):\n' "$(printf '%s\n' "$imps" | grep -c .)"
    printf '%s\n' "$imps" | sed 's/^/     /'
    printf '   O que fazer agora: compare a lista acima com a que foi divulgada no grupo oficial do DG Claw ou na aula oficial da CPDF, conferindo todas as impressões e também a quantidade de chaves. Se for exatamente igual, as chaves guardadas são as oficiais, e as próximas atualizações só serão instaladas se vierem assinadas por elas. Se tiver uma impressão diferente ou uma chave a mais, esta cópia do DG Claw não é a oficial e já rodou como administrador do servidor: não use o DG Claw e peça ajuda no grupo oficial antes de continuar usando esta VPS.\n'
    printf '   Isto acontece uma vez só: a chave fica guardada no servidor, e as próximas atualizações são conferidas sozinhas, sem pedir nada a você.\n'
)

# _ass_persistir <arquivo de chaves> [commit]: grava a ancora, o marcador "ativada" e (se vier) o commit instalado.
_ass_persistir() {
    local can rc=0
    can="$(mktemp)" || return 1
    _ass_canonico "$1" "$can" || { rm -f "$can"; return 1; }
    ( umask 022; mkdir -p "$ASS_DIR" && chmod 755 "$ASS_DIR" \
        && cp "$can" "$ASS_ANCORA.novo" && chmod 644 "$ASS_ANCORA.novo" && mv -f "$ASS_ANCORA.novo" "$ASS_ANCORA" \
        && date +%Y-%m-%d >"$ASS_ATIVADA" \
        && { [ -z "${2:-}" ] || { printf '%s\n' "$2" >"$ASS_INSTALADO.novo" && mv -f "$ASS_INSTALADO.novo" "$ASS_INSTALADO"; }; } ) || rc=1
    rm -f "$can"
    return "$rc"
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
    local fonte="" commit tmp can=""
    commit="$(_git rev-parse HEAD 2>/dev/null)" || return 0
    tmp="$(mktemp)" || falha "instalei a versao, mas nao consegui gravar a chave de assinatura em $ASS_DIR (arquivo temporario); sem ela a proxima atualizacao nao seria conferida." \
                 "confira o espaco em disco e a permissao de /tmp e rode de novo entregando o arquivo de chaves oficial (pedido no grupo oficial do DG Claw): sudo dgclaw atualizar --exigir-assinatura --chave-assinatura <arquivo>"
    case "$ATU_ASSINATURA" in
        ativa)
            commit="${ASS_DESTINO:-$commit}"
            if [ -n "$ATU_ASSINATURA_TAG" ] && _ass_git show "$commit:$ASS_ARQ_REL" >"$tmp" 2>/dev/null && _ass_chaves_validas "$tmp"; then fonte="$tmp"
            elif [ -n "$ATU_CHAVE_EXTERNA" ] && [ -s "$ATU_ASSINATURA_CHAVE" ]; then fonte="$ATU_ASSINATURA_CHAVE"
            elif [ -s "$ATU_ASSINATURA_CHAVE" ]; then fonte="$ATU_ASSINATURA_CHAVE"; fi ;;
        adocao)
            can="$(mktemp)" || { rm -f "$tmp"; falha "instalei a versao, mas nao consegui gravar a chave de assinatura em $ASS_DIR (arquivo temporario); sem ela a proxima atualizacao nao seria conferida." \
                 "confira o espaco em disco e a permissao de /tmp e rode de novo entregando o arquivo de chaves oficial (pedido no grupo oficial do DG Claw): sudo dgclaw atualizar --exigir-assinatura --chave-assinatura <arquivo>"; }
            # So o commit conferido antes do instalador pode virar "instalado"; se o clone andou, nao grava.
            if [ -n "$ASS_ADOCAO_HEAD" ] && [ "$commit" != "$ASS_ADOCAO_HEAD" ]; then
                rm -f "$tmp" "$can"
                falha "o clone mudou de commit durante a instalacao (${ASS_ADOCAO_HEAD:0:10} conferido, ${commit:0:10} agora), entao nao registrei esta versao como instalada." \
                      "trate como incidente: peca o arquivo de chaves no grupo oficial do DG Claw (ou na aula oficial da CPDF) e rode: sudo dgclaw atualizar --exigir-assinatura --chave-assinatura <arquivo>."
            fi
            if _git show "HEAD:$ASS_ARQ_REL" >"$tmp" 2>/dev/null && _ass_canonico "$tmp" "$can" \
                && [ -n "$ASS_ADOCAO_CANONICO" ] && [ "$(cat "$can")" = "$ASS_ADOCAO_CANONICO" ]; then
                fonte="$can"
            elif [ -n "$ASS_ADOCAO_CANONICO" ]; then
                aviso "a chave de assinatura desta versao nao e a que foi mostrada antes da atualizacao, entao nao gravei a chave de assinatura nesta maquina."
            fi ;;
        *) rm -f "$tmp" "$can"; return 0 ;;
    esac
    if [ -n "$fonte" ]; then
        _ass_persistir "$fonte" "$commit" \
            || { rm -f "$tmp" "$can"; falha "instalei a versao, mas nao consegui gravar a chave de assinatura em $ASS_DIR; sem ela a proxima atualizacao nao seria conferida." \
                 "confira a permissao e o espaco de $DG_ETC e rode de novo entregando o arquivo de chaves oficial (pedido no grupo oficial do DG Claw): sudo dgclaw atualizar --exigir-assinatura --chave-assinatura <arquivo>"; }
    fi
    rm -f "$tmp" "$can"
    return 0
}

# _ass_aviso_adocao <commit candidato>: nao ha chave instalada ainda; mostra o que passa a valer.
_ass_aviso_adocao() {
    local para="$1" tmp can imp
    if [ "$ATU_EXIGIR_ASSINATURA" = 1 ]; then
        falha "esta instalacao ainda nao tem a chave de assinatura das versoes, e voce pediu --exigir-assinatura, entao nao baixei nada." \
              "peca a quem mantem o DG Claw o arquivo allowed_signers (por um canal que NAO seja o repositorio) e rode: sudo dgclaw atualizar --exigir-assinatura --chave-assinatura <arquivo>. Veja docs/ASSINATURA.md. Nada foi mudado."
    fi
    if [ -n "$para" ] && _git cat-file -e "$para:$ASS_ARQ_REL" 2>/dev/null; then
        tmp="$(mktemp)" || falha "nao consegui criar um arquivo temporario para ler a chave de assinatura." "confira o espaco em disco e a permissao de /tmp. Nada foi mudado."
        if ! _git show "$para:$ASS_ARQ_REL" >"$tmp" 2>/dev/null || [ ! -s "$tmp" ]; then
            rm -f "$tmp"
            falha "nao consegui ler o arquivo de chaves desta versao (ele existe, mas esta vazio ou ilegivel), entao nao instalei nada." \
                  "peca o arquivo de chaves no grupo oficial do DG Claw (ou na aula oficial da CPDF) e rode: sudo dgclaw atualizar --exigir-assinatura --chave-assinatura <arquivo>. Nada foi mudado."
        fi
        can="$(mktemp)" || { rm -f "$tmp"; falha "nao consegui criar um arquivo temporario para ler a chave de assinatura." "confira o espaco em disco e a permissao de /tmp. Nada foi mudado."; }
        if ! _ass_canonico "$tmp" "$can"; then
            rm -f "$tmp" "$can"
            falha "o arquivo de chaves desta versao nao esta no formato oficial (ou falta o ssh-keygen), entao nao instalei nada." \
                  "peca o arquivo de chaves no grupo oficial do DG Claw (ou na aula oficial da CPDF) e rode: sudo dgclaw atualizar --exigir-assinatura --chave-assinatura <arquivo>. Nada foi mudado."
        fi
        ASS_ADOCAO_CANONICO="$(cat "$can")"
        imp="$ASS_CANON_IMPRESSOES"
        if [ "$(printf '%s\n' "$imp" | grep -c .)" != "$(grep -c . "$can")" ]; then
            rm -f "$tmp" "$can"
            falha "nao consegui calcular a impressao digital de todas as chaves desta versao, entao nao instalei nada." \
                  "peca o arquivo de chaves no grupo oficial do DG Claw (ou na aula oficial da CPDF) e rode: sudo dgclaw atualizar --exigir-assinatura --chave-assinatura <arquivo>. Nada foi mudado."
        fi
        aviso "a partir da versão 1.2.0, toda atualização do DG Claw sai assinada pela equipe da CPDF. Assim o seu servidor só instala versões oficiais, e não uma cópia alterada por outra pessoa."
        printf '   Por que você está vendo isto: o seu servidor ainda não tem a chave da assinatura oficial. Ela chega junto com esta versão, então esta versão em si não tem como ser conferida pelo próprio servidor. Da próxima atualização em diante a conferência é automática.\n' >&2
        if [ "${PERS_ATIVO:-0}" = 1 ]; then
            printf '   Você tem personalizações locais (dgclaw personalizar): o instalador desta versão roda com elas por cima, e elas ficam sob sua responsabilidade.\n' >&2
        fi
        if [ "$ENSAIO" = 1 ]; then
            local quando="nesta simulação"
            [ "${ATU_MODO:-}" != parecer ] || quando="neste parecer"
            printf '   Impressões digitais das chaves candidatas (%s chave(s); cada uma é uma identidade de assinatura):\n' "$(printf '%s\n' "$imp" | grep -c .)" >&2
            printf '%s\n' "$imp" | sed 's/^/     /' >&2
            printf '   Nada foi gravado nem instalado %s. Já dá para comparar a lista acima com a divulgada no grupo oficial do DG Claw (ou na aula oficial da CPDF): todas as impressões e também a quantidade de chaves.\n' "$quando" >&2
            printf '   Na atualização de verdade, o caminho mais seguro é pedir o arquivo de chaves no grupo oficial e rodar sudo dgclaw atualizar --exigir-assinatura --chave-assinatura <arquivo>, assim até esta versão é conferida antes de rodar (veja docs/ASSINATURA.md). Este aviso volta a aparecer na atualização de verdade.\n' >&2
        else
            # Em --segundo-plano a atualizacao e uma unidade do systemd: Ctrl+C no tail -f nao a interrompe.
            local parar="com Ctrl+C"
            if [ -n "${DGCLAW_ATUALIZAR_LOG:-}" ]; then
                parar="com sudo systemctl stop $(basename "$DGCLAW_ATUALIZAR_LOG" .log) (ela roda em segundo plano, e Ctrl+C no acompanhamento do log não a para)"
            fi
            printf '   Impressões digitais das chaves que vão ficar guardadas (%s chave(s); cada uma é uma identidade de assinatura):\n' "$(printf '%s\n' "$imp" | grep -c .)" >&2
            printf '%s\n' "$imp" | sed 's/^/     /' >&2
            printf '   O que fazer agora: o caminho mais seguro é interromper agora %s, pedir o arquivo de chaves no grupo oficial do DG Claw (ou na aula oficial da CPDF) e rodar sudo dgclaw atualizar --exigir-assinatura --chave-assinatura <arquivo>. Assim até esta versão é conferida antes de rodar (veja docs/ASSINATURA.md).\n' "$parar" >&2
            printf '   Se você seguir sem interromper, compare a lista acima com a divulgada no grupo oficial: todas as impressões e também a quantidade de chaves. Se a lista for exatamente igual, as chaves guardadas são as oficiais e as próximas atualizações serão conferidas com elas; isso não prova que esta versão foi conferida. Se tiver uma impressão diferente ou uma chave a mais, esta versão não é a oficial: interrompa já %s. Se o instalador dela já começou a rodar, ou se você não tem certeza de que parou antes disso, voltar o backup não basta, porque ele roda como administrador do servidor: trate como invasão e peça ajuda no grupo oficial antes de continuar usando esta VPS.\n' "$parar" >&2
            printf '   Isto não vai se repetir: a chave fica guardada no servidor, e as próximas atualizações são conferidas sozinhas, sem pedir nada a você.\n' >&2
        fi
        rm -f "$tmp" "$can"
    else
        info "esta versao ainda nao traz a chave de assinatura (seguranca/assinatura/allowed_signers), entao a atualizacao nao confere assinatura; ela passa a valer na versao que trouxer a chave."
    fi
}

assinatura_aviso_sem_baixar() {
    info "Com --sem-baixar nada é baixado, então a assinatura não é conferida: o instalador roda, como administrador do servidor, o código que já está na pasta do DG Claw ($ATU_REPO). A garantia da assinatura vale para a versão oficial, e o que estiver nessa pasta fica sob responsabilidade do dono. Se não foi você que preparou essa pasta, pare e rode sudo dgclaw atualizar sem essa opção."
}

# assinatura_conferir_adocao: antes de rodar o instalador, o arquivo de chaves do HEAD do clone e o mesmo que o
# aviso de adocao mostrou. Sem isso o instalador da versao nova (que roda como root) poderia trazer outra chave.
assinatura_conferir_adocao() {
    [ "$ATU_ASSINATURA" = adocao ] && [ "$ENSAIO" != 1 ] && [ "${ATU_MODO:-}" != voltar ] || return 0
    local tmp can motivo="" existe=0 wt="$ATU_REPO/$ASS_ARQ_REL"
    if _git cat-file -e "HEAD:$ASS_ARQ_REL" 2>/dev/null; then existe=1; fi
    if [ "$existe" = 0 ]; then
        [ -z "$ASS_ADOCAO_CANONICO" ] || motivo="a chave que foi mostrada antes sumiu desta versao"
    else
        tmp="$(mktemp)" || falha "nao consegui criar um arquivo temporario para conferir a chave de assinatura." "confira o espaco em disco e a permissao de /tmp. O instalador nao rodou."
        can="$(mktemp)" || { rm -f "$tmp"; falha "nao consegui criar um arquivo temporario para conferir a chave de assinatura." "confira o espaco em disco e a permissao de /tmp. O instalador nao rodou."; }
        if ! _git show "HEAD:$ASS_ARQ_REL" >"$tmp" 2>/dev/null || ! _ass_canonico "$tmp" "$can"; then
            motivo="o arquivo de chaves desta versao esta ilegivel ou fora do formato oficial"
        elif [ -z "$ASS_ADOCAO_CANONICO" ]; then
            motivo="esta versao traz uma chave que nao foi mostrada antes"
        elif [ "$(cat "$can")" != "$ASS_ADOCAO_CANONICO" ]; then
            motivo="a chave desta versao e diferente da que foi mostrada antes"
        fi
        rm -f "$tmp" "$can"
    fi
    # O clone tem que estar no commit que o relatorio mostrou (ou, com personalizacoes, no HEAD delas) e a pasta igual a ele.
    if [ -z "$motivo" ]; then
        local head
        head="$(_git rev-parse HEAD 2>/dev/null)" || head=""
        if [ "${PERS_ATIVO:-0}" = 1 ]; then
            # As personalizacoes sao reaplicadas por cima da versao nova (o HEAD muda): o commit mostrado tem que estar no historico.
            if [ -z "$head" ] || [ -z "${ATU_DESTINO:-}" ] || ! _ass_git merge-base --is-ancestor "$ATU_DESTINO" "$head" 2>/dev/null; then
                motivo="o commit que foi mostrado (${ATU_DESTINO:0:10}) nao esta no historico do clone (${head:0:10})"
            fi
        elif [ -z "$head" ] || [ "$head" != "${ATU_DESTINO:-}" ]; then
            motivo="o clone esta em ${head:0:10}, e nao no commit que foi mostrado (${ATU_DESTINO:0:10})"
        fi
        if [ -z "$motivo" ] && ! _ass_pasta_igual_ao_commit "$head"; then
            motivo="ha arquivo do clone diferente do commit ${head:0:10} (ou o clone esconde alteracoes com skip-worktree)"
        fi
    fi
    # O install.sh grava a chave a partir do arquivo da pasta (nao do commit): ele tambem tem que existir e ser o mostrado.
    if [ -z "$motivo" ]; then
        if [ -n "$ASS_ADOCAO_CANONICO" ]; then
            can="$(mktemp)" || falha "nao consegui criar um arquivo temporario para conferir a chave de assinatura." "confira o espaco em disco e a permissao de /tmp. O instalador nao rodou."
            if [ -L "$wt" ] || [ ! -f "$wt" ] || ! _ass_canonico "$wt" "$can" || [ "$(cat "$can")" != "$ASS_ADOCAO_CANONICO" ]; then
                motivo="o arquivo de chaves na pasta do DG Claw ($wt) esta ausente ou e diferente da chave que foi mostrada antes"
            fi
            rm -f "$can"
        elif [ -e "$wt" ] || [ -L "$wt" ]; then
            motivo="o arquivo de chaves na pasta do DG Claw ($wt) existe, mas nenhuma chave foi mostrada antes"
        fi
    fi
    if [ -n "$motivo" ]; then
        falha "$motivo. Nao rodei o instalador, porque ele roda como root." \
              "peca o arquivo de chaves no grupo oficial do DG Claw (ou na aula oficial da CPDF) e rode: sudo dgclaw atualizar --exigir-assinatura --chave-assinatura <arquivo>. Seus dados estao no backup."
    fi
    # Grava a chave mostrada ANTES do instalador: o install.sh encontra a ancora e a preserva, e uma interrupcao
    # depois daqui deixa valendo a chave que o dono viu.
    ASS_ADOCAO_HEAD="$(_git rev-parse HEAD)"
    if [ -n "$ASS_ADOCAO_CANONICO" ]; then
        _ass_area_protegida
        tmp="$(mktemp)" || falha "nao consegui guardar a chave antes de instalar (arquivo temporario); o instalador nao rodou." "confira o espaco em disco e a permissao de /tmp e rode de novo. Seus dados estao no backup."
        if ! { printf '%s\n' "$ASS_ADOCAO_CANONICO" >"$tmp" && _ass_persistir "$tmp" "" \
            && { [ -e "$ASS_MARCO_EXTERNO" ] || (umask 022; set -C; : >"$ASS_MARCO_EXTERNO"); }; }; then
            rm -f "$tmp"
            falha "nao consegui guardar a chave antes de instalar; o instalador nao rodou." "confira a permissao e o espaco de $DG_ETC e rode de novo. Seus dados estao no backup."
        fi
        rm -f "$tmp"
    fi
}

# assinatura_resolver <commit que seria instalado sem assinatura>
# Define ATU_ASSINATURA e, no modo "ativa", ASS_DESTINO (o commit da tag assinada mais nova, ou o proprio
# instalado quando ele ja foi autenticado) e ATU_ASSINATURA_TAG. Falha, explicando, se houver versao nova sem
# assinatura valida ou se o que esta no clone nunca foi autenticado.
assinatura_resolver() {
    local candidato="${1:-}" atual tags t commit recusadas="" achou=0
    ASS_DESTINO=""; ATU_ASSINATURA_TAG=""; ATU_ASSINATURA=""
    ASS_ORIGEM=""; ASS_ADOCAO_CANONICO=""; ASS_ADOCAO_HEAD=""
    _ass_ancora
    if [ -z "$ATU_ASSINATURA_CHAVE" ]; then
        ATU_ASSINATURA=adocao
        _ass_aviso_adocao "$candidato"
        return 0
    fi
    ATU_ASSINATURA=ativa
    if [ "${PERS_ATIVO:-0}" = 1 ]; then
        info "A assinatura confere a versão oficial. O instalador roda com as suas personalizações locais (dgclaw personalizar) por cima, e essas mudanças ficam sob responsabilidade do dono, porque ninguém da equipe as assinou."
    fi
    command -v ssh-keygen >/dev/null 2>&1 \
        || falha "falta o ssh-keygen (pacote openssh-client), que confere a assinatura das versoes." \
                 "instale: sudo apt-get install -y openssh-client; depois rode de novo. Nada foi mudado."
    info "conferindo a assinatura das versoes (chave de $ASS_ORIGEM)"
    # Tag que ja existe aqui nao pode ser trocada pelo fetch: se o GitHub mudou uma tag, o fetch recusa e isso e sinal ruim.
    _ass_git fetch --tags origin >/dev/null 2>&1 \
        || falha "nao consegui baixar as tags de versao do GitHub (sem internet, ou uma tag que ja existia aqui foi alterada no GitHub, o que e sinal de problema)." \
                 "confira a internet (curl -I https://github.com). Se a internet esta boa, NAO force: avise quem mantem o DG Claw, que a tag foi mudada. Nada foi mudado."
    atual="$(_git rev-parse HEAD)"
    tags="$(_ass_git for-each-ref --format='%(refname:strip=2)' 'refs/tags/v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -Vr || true)"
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
        if ! _ass_commit_chaves "$commit"; then
            falha "a versao assinada $t nao traz um arquivo de chaves valido ($ASS_ARQ_REL ausente, vazio ou ilegivel); instalar deixaria o DG Claw sem conferir assinatura nas proximas vezes." \
                  "nao instalei. Avise quem mantem o DG Claw: uma versao assinada nao pode remover a chave. Nada foi mudado."
        fi
        ASS_DESTINO="$commit"; ATU_ASSINATURA_TAG="$t"; achou=1
        ok "versao $t: assinatura valida ($(printf '%s' "$ASS_SAIDA" | grep -m1 -oE 'SHA256:[A-Za-z0-9+/]+' || printf 'chave fixada'))"
        break
    done
    if [ "$achou" = 1 ] && [ -n "$recusadas" ]; then
        aviso "tem versao mais nova no GitHub sem assinatura valida, e eu a ignorei:$recusadas. Instalo so a ${ATU_ASSINATURA_TAG}, que esta assinada. Avise quem mantem o DG Claw."
    fi
    if [ "$achou" = 0 ] && [ -n "$recusadas" ]; then
        falha "ha versao nova no GitHub SEM assinatura valida da chave deste DG Claw:$recusadas. Nao instalei nada." \
              "isso pode ser uma tag que o mantenedor esqueceu de assinar, ou um ataque. Nao contorne: avise quem mantem o DG Claw e espere uma versao assinada (docs/ASSINATURA.md). Seus dados nao foram tocados."
    fi
    if [ "$achou" = 0 ]; then
        # Sem versao assinada mais nova, o que vale e o que ja esta no clone, e isso so vale se ja foi autenticado.
        if ! _ass_head_autenticado "$atual"; then
            falha "o clone ($ATU_REPO) esta em ${atual:0:10}, que nao e uma versao assinada nem o commit que esta maquina instalou depois de conferir, e nao ha versao assinada mais nova para trocar. Nao instalei nada." \
                  "se voce mesmo mudou o clone, volte para a versao oficial (cd $ATU_REPO && git fetch --tags && git checkout <tag vX.Y.Z assinada>); se nao foi voce, trate como incidente. Espere uma versao assinada (docs/ASSINATURA.md). Seus dados nao foram tocados."
        fi
        ASS_DESTINO="$atual"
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
# assinada (com personalizacoes: a versao assinada esta no historico e o clone nao tem arquivo alterado), e
# nenhum arquivo rastreado difere do commit, mesmo os marcados com skip-worktree ou assume-unchanged.
# Na volta (rollback) nao se aplica: ela devolve o commit e o estado gravados no backup.
# _ass_pasta_igual_ao_commit <commit>: nenhum arquivo rastreado da pasta difere do commit, mesmo os marcados com
# skip-worktree ou assume-unchanged (o indice novo nao herda essas marcas).
_ass_pasta_igual_ao_commit() {
    local idx rc=0
    idx="$(mktemp)" || return 1
    rm -f "$idx"   # o git cria o indice novo no mesmo caminho, que acabou de ser criado por nos (nome nao previsivel)
    GIT_INDEX_FILE="$idx" _ass_git read-tree "$1" >/dev/null 2>&1 \
        && GIT_INDEX_FILE="$idx" _ass_git update-index -q --refresh >/dev/null 2>&1 \
        && GIT_INDEX_FILE="$idx" _ass_git diff-files --quiet >/dev/null 2>&1 || rc=1
    rm -f "$idx"
    return "$rc"
}

assinatura_exigir_head() {
    [ "$ATU_ASSINATURA" = ativa ] && [ -n "$ASS_DESTINO" ] || return 0
    [ "$ENSAIO" != 1 ] && [ "${ATU_MODO:-}" != voltar ] || return 0
    local head base
    head="$(_git rev-parse HEAD)"
    if [ "${PERS_ATIVO:-0}" = 1 ]; then
        _ass_git merge-base --is-ancestor "$ASS_DESTINO" "$head" 2>/dev/null \
            || falha "o clone ($ATU_REPO) esta em ${head:0:10}, e a versao assinada ${ATU_ASSINATURA_TAG:-aceita} (${ASS_DESTINO:0:10}) nao esta no historico dele. Nao rodei o instalador, porque ele roda como root." \
                     "rode de novo: sudo dgclaw atualizar. Seus dados estao no backup."
        base="$head"
    else
        [ "$head" = "$ASS_DESTINO" ] \
            || falha "o clone ($ATU_REPO) esta em ${head:0:10}, e a versao assinada ${ATU_ASSINATURA_TAG:-aceita} e ${ASS_DESTINO:0:10}. Nao rodei o instalador, porque ele roda como root." \
                     "deixe o clone exatamente na versao assinada (cd $ATU_REPO && git merge --ff-only $ASS_DESTINO) ou rode: sudo dgclaw atualizar. Seus dados estao no backup."
        base="$ASS_DESTINO"
    fi
    _ass_pasta_igual_ao_commit "$base" \
        || falha "ha arquivo do clone ($ATU_REPO) diferente do commit ${base:0:10} (ou o clone esconde alteracoes com skip-worktree). Nao rodei o instalador, porque ele roda como root." \
                 "veja: cd $ATU_REPO && git ls-files -v | grep -v '^H' ; e: git status. Deixe o clone igual ao commit (git checkout -- . e git update-index --no-skip-worktree --no-assume-unchanged <arquivo>) ou, se a mudanca e sua, guarde-a na branch das personalizacoes. Seus dados estao no backup."
}

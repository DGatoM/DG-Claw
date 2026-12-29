#!/usr/bin/env bash
# lib/sentinela.sh: a parte da sentinela do servidor que fica na CLI (docs/SENTINELA.md).
#
# Carregado com `source` pelo bin/dgclaw, nunca executado. O motor e seguranca/sentinela/sentinela.py (Python da
# biblioteca padrao); aqui so se chama, sempre sob root. A entrada do `configurar` (token, senha) passa direto
# para o Python pela entrada padrao: nada de segredo em argumento de comando.
# shellcheck disable=SC2154,SC2034
#
#   dgclaw sentinela estado [--json]            o que a sentinela ve agora
#   dgclaw sentinela rodar                      uma rodada agora
#   dgclaw sentinela levantar [--json]          as 20 maiores pastas (nao apaga nada)
#   dgclaw sentinela faxinar [--executar] [--json]
#   dgclaw sentinela reserva estado|liberar|recriar
#   dgclaw sentinela testar-avisos [--json]
#   dgclaw sentinela configurar [--perguntar]   pergunta no terminal (segredo sem eco) ou le CHAVE=valor da entrada padrao

SENTINELA_PY="$APP_DIR/seguranca/sentinela/sentinela.py"

sentinela_py() {
    command -v python3 >/dev/null 2>&1 \
        || falha "o python3 nao foi encontrado nesta maquina; a sentinela precisa dele." "instale com: apt-get install -y python3"
    [ -f "$SENTINELA_PY" ] \
        || falha "nao achei o motor da sentinela em $SENTINELA_PY." "a copia do DG Claw esta incompleta; rode sudo dgclaw atualizar ou o instalador de novo."
    if [ "$ENSAIO" = 1 ]; then
        printf '   [ensaio] python3 -I %s %s\n' "$SENTINELA_PY" "$*"
        return 0
    fi
    python3 -I "$SENTINELA_PY" "$@"
}

# Marcador de "parado pelo dono": $DG_LIB/sentinela/parados/<slug>. A sentinela o le para nao tratar como queda um agente
# que a propria pessoa desligou. O conteudo e o StartedAt da execucao que esta sendo parada: se o container subir de novo
# por outro caminho (StartedAt diferente), o marcador deixa de valer. Vazio quando o podman nao respondeu.
# Pasta 700, arquivo 600, nunca por link simbolico; falhar aqui vira aviso, nao falha do comando.
# Uso: sentinela_marcar_parado <slug> <container>
sentinela_marcar_parado() {
    local slug="$1" container="$2" dir="$DG_LIB/sentinela/parados" iniciado=""
    if [ "$ENSAIO" = 1 ]; then
        info "[ensaio] gravaria o marcador $dir/$slug (agente parado pelo dono)"
        return 0
    fi
    if [ -L "$DG_LIB/sentinela" ] || [ -L "$dir" ]; then
        aviso "nao gravei o marcador de parada do agente $slug: $dir esta atras de um link simbolico. A sentinela pode avisar que ele caiu; apague o link e rode de novo."
        return 0
    fi
    if ! ( umask 077; mkdir -p -- "$dir" ) 2>/dev/null || ! chmod 700 -- "$dir" 2>/dev/null; then
        aviso "nao consegui preparar a pasta $dir. A sentinela pode avisar que o agente $slug caiu, mas ele foi parado por voce."
        return 0
    fi
    iniciado="$(podman inspect -f '{{.State.StartedAt}}' "$container" 2>/dev/null | head -n 1 | tr -cd '[:print:]' | head -c 100)" || iniciado=""
    rm -f -- "$dir/$slug" 2>/dev/null
    if ! ( umask 077; set -o noclobber; printf '%s\n' "$iniciado" >"$dir/$slug" ) 2>/dev/null; then
        aviso "nao consegui gravar o marcador $dir/$slug. A sentinela pode avisar que o agente $slug caiu, mas ele foi parado por voce."
    elif ! _boot_sync "$dir/$slug" || ! _boot_sync "$dir"; then
        aviso "gravei o marcador $dir/$slug, mas o sync dele falhou: uma queda de energia agora poderia leva-lo embora, e o agente parado por voce poderia voltar sozinho no boot. Rode: sync $dir"
    fi
    return 0
}

sentinela_desmarcar_parado() {
    local slug="$1" dir="$DG_LIB/sentinela/parados"
    [ "$ENSAIO" = 1 ] && return 0
    [ -L "$DG_LIB/sentinela" ] || [ -L "$dir" ] && return 0
    rm -f -- "$dir/$slug" 2>/dev/null
    return 0
}

# Marca de "bloqueado": $DG_LIB/sentinela/bloqueados/<slug>. E gravada quando o teste de isolamento de um agente falha
# (rodar_isolamento, bin/dgclaw) e o agente e parado por isso. Diferente da marca de parado, ela NAO silencia a sentinela
# (um agente sem isolamento continua aparecendo como problema) e o `agente ligar-parados` se recusa a religar o agente que a
# tem. So sai quando o teste de isolamento passa de novo; o `agente iniciar` manual nao a apaga.
# Conteudo: o motivo em uma linha e a data (UTC) na segunda. Pasta 700, arquivo 600, nunca por link simbolico.
# Devolve 1 (com aviso) se nao conseguiu gravar; quem chama decide o que dizer ao dono.
# Uso: sentinela_marcar_bloqueado <slug> <motivo>
sentinela_marcar_bloqueado() {
    local slug="$1" motivo="$2" dir="$DG_LIB/sentinela/bloqueados"
    if [ "$ENSAIO" = 1 ]; then
        info "[ensaio] gravaria a marca $dir/$slug (agente bloqueado pelo teste de isolamento)"
        return 0
    fi
    if [ -L "$DG_LIB/sentinela" ] || [ -L "$dir" ]; then
        aviso "nao gravei a marca de bloqueio do agente $slug: $dir esta atras de um link simbolico."
        return 1
    fi
    local dir_nova=0
    [ -d "$dir" ] || dir_nova=1
    if ! ( umask 077; mkdir -p -- "$dir" ) 2>/dev/null || ! chmod 700 -- "$dir" 2>/dev/null; then
        aviso "nao consegui preparar a pasta $dir para a marca de bloqueio do agente $slug."
        return 1
    fi
    # Troca atomica: grava num temporario da mesma pasta e so entao `mv -f` por cima. A marca antiga (se houver) nunca e
    # apagada antes de a nova existir.
    local tmp
    tmp="$(umask 077; mktemp -- "$dir/.$slug.XXXXXX" 2>/dev/null)" || tmp=""
    if [ -z "$tmp" ] \
        || ! printf '%s\n%s\n' "$(printf '%s' "$motivo" | tr -d '\n\r')" "$(date -u '+%Y-%m-%d %H:%M:%S UTC')" >"$tmp" 2>/dev/null \
        || ! chmod 600 -- "$tmp" 2>/dev/null \
        || ! _boot_sync "$tmp" \
        || ! mv -fT -- "$tmp" "$dir/$slug" 2>/dev/null; then
        [ -z "$tmp" ] || rm -f -- "$tmp" 2>/dev/null
        aviso "nao consegui gravar a marca de bloqueio $dir/$slug (confira o espaco em disco e a permissao da pasta)."
        return 1
    fi
    # So conta como gravada se chegou ao disco: a pasta, e a mae quando acabou de ser criada. Uma queda de energia logo depois
    # nao pode levar embora a marca que cobre a revogacao.
    if ! _boot_sync "$dir" || { [ "$dir_nova" = 1 ] && ! _boot_sync "$DG_LIB/sentinela"; }; then
        aviso "gravei a marca de bloqueio $dir/$slug, mas o sync da pasta falhou: uma queda de energia agora poderia leva-la embora, entao nao conto com ela."
        return 1
    fi
    return 0
}

sentinela_desmarcar_bloqueado() {
    local slug="$1" dir="$DG_LIB/sentinela/bloqueados"
    [ "$ENSAIO" = 1 ] && return 0
    [ -L "$DG_LIB/sentinela" ] || [ -L "$dir" ] && return 0
    rm -f -- "$dir/$slug" 2>/dev/null
    return 0
}

# sentinela_link_suspeito <slug>: imprime o primeiro caminho das marcas (pasta da sentinela, parados, bloqueados, ligar-no-boot e os
# arquivos deste agente) que seja link simbolico e sai com 0; sai com 1 se nao ha nenhum. Quem a le (ligar-parados) nao
# confia em marca que pode estar apontando para outro lugar.
sentinela_link_suspeito() {
    local slug="$1" c
    for c in "$DG_LIB/sentinela" "$DG_LIB/sentinela/parados" "$DG_LIB/sentinela/bloqueados" "$DG_LIB/sentinela/ligar-no-boot" \
        "$DG_LIB/sentinela/parados/$slug" "$DG_LIB/sentinela/bloqueados/$slug" "$DG_LIB/sentinela/ligar-no-boot/$slug"; do
        if [ -L "$c" ]; then printf '%s\n' "$c"; return 0; fi
    done
    return 1
}

# sentinela_motivo_bloqueio <slug>: se o agente tem marca de bloqueado, imprime o motivo (uma linha, so caracteres
# imprimiveis) e sai com 0; sem marca, sai com 1. Chamar depois de sentinela_link_suspeito.
sentinela_motivo_bloqueio() {
    local arq="$DG_LIB/sentinela/bloqueados/$1" m
    [ -e "$arq" ] || [ -L "$arq" ] || return 1
    if [ -L "$arq" ] || [ ! -f "$arq" ]; then printf 'a marca nao e um arquivo comum\n'; return 0; fi
    m="$(head -c 300 "$arq" 2>/dev/null | head -n 1 | tr -cd '[:print:]')" || m=""
    printf '%s\n' "${m:-motivo nao registrado}"
    return 0
}

# --- Autorizacao de ligar no boot (LISTA BRANCA) -----------------------------------------------------------------------
# $DG_LIB/sentinela/ligar-no-boot/<slug>: so o agente que tem este arquivo e ligado pelo `agente ligar-parados` (unidade
# dgclaw-agentes.service). Ele e gravado no FIM de um iniciar/criar/recriar que passou em tudo (cerca, conferencia de dentro e,
# quando exigido, o teste de isolamento) e apagado ANTES de qualquer parada. Sem o arquivo, ou com qualquer duvida, o agente
# fica desligado. Pasta 700, arquivo 600, uma linha chave=valor por campo: slug, container_id (ID completo do container
# aprovado) e aprovado_em (epoch).

# _boot_sync <caminho>: grava no disco o arquivo ou a pasta (coreutils `sync <arquivo>`, Ubuntu 24.04).
_boot_sync() {
    sync -- "$1" 2>/dev/null
}

# _firewall_ausente: 0 quando nao ha como aplicar a cerca de rede (raiz real, sem comando de teste e sem lib/firewall.sh). Na raiz
# falsa dos testes so vale com DGCLAW_TESTE_SEM_FIREWALL=1.
_firewall_ausente() {
    if [ -n "$R" ]; then [ "${DGCLAW_TESTE_SEM_FIREWALL:-}" = 1 ]; return; fi
    [ -z "${DGCLAW_FIREWALL_CMD:-}" ] && [ ! -f "$APP_DIR/lib/firewall.sh" ]
}

# _boot_aut_nao_gravou <slug> <motivo>
_boot_aut_nao_gravou() {
    aviso "nao consegui gravar a autorizacao de ligar no boot do agente $1: $2. O agente esta LIGADO agora, mas NAO vai voltar sozinho depois de reiniciar o servidor (na duvida ele fica desligado). O que fazer: resolva o motivo acima e rode: sudo dgclaw agente iniciar $1"
}

# boot_autorizacao_gravar <slug>: autoriza o agente a ligar no boot, com o ID do container que esta de pe agora. Devolve 1
# (com aviso) se nao conseguiu; quem chama nao derruba o agente por isso.
boot_autorizacao_gravar() {
    local slug="$1" base="$DG_LIB/sentinela" dir="$DG_LIB/sentinela/ligar-no-boot" arq tmp cid estado
    arq="$dir/$slug"
    if [ "$ENSAIO" = 1 ]; then
        info "[ensaio] gravaria a autorizacao de ligar no boot $arq"
        return 0
    fi
    # Sem as regras de firewall o agente subiu sem a cerca (o iniciar so avisa), e isso nao pode virar aprovacao para o boot.
    if _firewall_ausente; then
        _boot_aut_nao_gravou "$slug" "$APP_DIR/lib/firewall.sh nao existe nesta copia, entao nao da para provar que a cerca de rede foi aplicada (rode o instalador de novo para recoloca-lo)"
        return 1
    fi
    if [ -L "$base" ] || [ -L "$dir" ]; then
        _boot_aut_nao_gravou "$slug" "$dir esta atras de um link simbolico"
        return 1
    fi
    if [ -L "$arq" ] || { [ -e "$arq" ] && [ ! -f "$arq" ]; }; then
        _boot_aut_nao_gravou "$slug" "$arq existe e nao e um arquivo comum (link, pasta ou arquivo especial)"
        return 1
    fi
    if ! ( umask 077; mkdir -p -- "$dir" ) 2>/dev/null || ! chmod 700 -- "$base" "$dir" 2>/dev/null; then
        _boot_aut_nao_gravou "$slug" "nao consegui preparar a pasta $dir"
        return 1
    fi
    estado="$(podman inspect -f '{{.State.Status}}' "dgclaw-$slug" 2>/dev/null)" || estado=""
    if [ "$estado" != running ]; then
        _boot_aut_nao_gravou "$slug" "o container dgclaw-$slug nao esta ligado (estado: ${estado:-desconhecido})"
        return 1
    fi
    cid="$(podman container inspect --format '{{.Id}}' "dgclaw-$slug" 2>/dev/null | head -n 1 | tr -d '[:space:]')" || cid=""
    if [[ ! "$cid" =~ ^[A-Za-z0-9._-]+$ ]]; then
        _boot_aut_nao_gravou "$slug" "nao consegui ler o ID do container (podman container inspect falhou ou devolveu algo estranho)"
        return 1
    fi
    tmp="$(umask 077; mktemp -- "$dir/.$slug.XXXXXX" 2>/dev/null)" || tmp=""
    if [ -z "$tmp" ]; then
        _boot_aut_nao_gravou "$slug" "nao consegui criar o arquivo temporario em $dir (confira o espaco em disco e a permissao)"
        return 1
    fi
    if ! printf 'slug=%s\ncontainer_id=%s\naprovado_em=%s\n' "$slug" "$cid" "$(date +%s)" >"$tmp" 2>/dev/null \
        || ! chmod 600 -- "$tmp" 2>/dev/null \
        || ! _boot_sync "$tmp" \
        || ! mv -fT -- "$tmp" "$arq" 2>/dev/null; then
        rm -f -- "$tmp" 2>/dev/null
        _boot_aut_nao_gravou "$slug" "falhou a gravacao de $arq (confira o espaco em disco e a permissao de $dir)"
        return 1
    fi
    if ! _boot_sync "$dir"; then
        rm -f -- "$arq" 2>/dev/null
        _boot_aut_nao_gravou "$slug" "nao consegui gravar a pasta $dir no disco (sync falhou); apaguei a autorizacao para nao ficar uma meia gravacao"
        return 1
    fi
    return 0
}

# boot_autorizacao_revogar <slug>: apaga a autorizacao ANTES de parar o agente. Se o arquivo continua existindo depois do
# rm (ou o rm falhou), grava a marca de bloqueio de reserva (bloqueados/<slug>), porque sem ela o boot ligaria um agente
# parado de proposito. Devolve 1 nesse caso; quem chama NUNCA deixa de parar por causa disso e usa o codigo no fim.
boot_autorizacao_revogar() {
    local slug="$1" dir="$DG_LIB/sentinela/ligar-no-boot" arq rc=0
    arq="$dir/$slug"
    BOOT_RESERVA_GRAVADA=0
    if [ "$ENSAIO" = 1 ]; then
        info "[ensaio] revogaria a autorizacao de ligar no boot $arq"
        return 0
    fi
    if [ -L "$DG_LIB/sentinela" ] || [ -L "$dir" ]; then
        _boot_aut_nao_revogou "$slug" "$dir esta atras de um link simbolico"
        return 1
    fi
    if [ ! -e "$arq" ] && [ ! -L "$arq" ]; then
        return 0
    fi
    rm -f -- "$arq" 2>/dev/null || rc=$?
    if [ "$rc" -ne 0 ] || [ -e "$arq" ] || [ -L "$arq" ]; then
        _boot_aut_nao_revogou "$slug" "o rm de $arq falhou (codigo $rc) ou o arquivo continua la"
        return 1
    fi
    if ! _boot_sync "$dir"; then
        # So na memoria: a queda de energia traria a autorizacao de volta. A marca de reserva cobre esse caso.
        BOOT_RESERVA_GRAVADA=0
        if sentinela_marcar_bloqueado "$slug" "apaguei a autorizacao de ligar no boot, mas o sync da pasta falhou"; then
            BOOT_RESERVA_GRAVADA=1
            aviso "apaguei a autorizacao de ligar no boot do agente $slug, mas nao consegui gravar a pasta $dir no disco (sync falhou); uma queda de energia agora poderia trazer a autorizacao de volta. Gravei a marca de bloqueio de reserva (sentinela/bloqueados/$slug), que mantem o agente desligado no boot mesmo assim. O que fazer: rode: sync $dir e, quando quiser ligar o agente: sudo dgclaw agente iniciar $slug (o isolamento e testado de novo antes de liberar)"
        else
            aviso "apaguei a autorizacao de ligar no boot do agente $slug, mas nao consegui gravar a pasta $dir no disco (sync falhou), e tambem NAO consegui gravar a marca de bloqueio de reserva. Uma queda de energia agora poderia trazer a autorizacao de volta. O que fazer: rode: sync $dir e, depois de reiniciar o servidor, confira com: podman ps"
        fi
        return 1
    fi
    return 0
}

_boot_aut_nao_revogou() {
    local slug="$1" motivo="$2"
    BOOT_RESERVA_GRAVADA=0
    if sentinela_marcar_bloqueado "$slug" "nao consegui revogar a autorizacao de ligar no boot ($motivo)"; then
        BOOT_RESERVA_GRAVADA=1
        aviso "nao consegui revogar a autorizacao de ligar no boot do agente $slug: $motivo. A parada segue mesmo assim. Gravei a marca de bloqueio de reserva (sentinela/bloqueados/$slug), para o boot nao ligar o agente. O que fazer: apague o que esta em $DG_LIB/sentinela/ligar-no-boot/$slug e rode: sudo dgclaw agente iniciar $slug (o isolamento e testado de novo antes de liberar)"
    else
        aviso "nao consegui revogar a autorizacao de ligar no boot do agente $slug: $motivo, e tambem NAO consegui gravar a marca de bloqueio de reserva. A parada segue mesmo assim, mas o agente PODE voltar sozinho no proximo boot. O que fazer: apague o que esta em $DG_LIB/sentinela/ligar-no-boot/$slug e, depois de reiniciar o servidor, confira com: podman ps"
    fi
}

# boot_autorizacao_revogar_todas: revoga as autorizacoes de todos os agentes (usado antes de restaurar um backup). Devolve 1
# se alguma revogacao falhou.
boot_autorizacao_revogar_todas() {
    local dir="$DG_LIB/sentinela/ligar-no-boot" nome rc=0
    [ "$ENSAIO" = 1 ] && return 0
    [ -d "$dir" ] || [ -L "$dir" ] || return 0
    while IFS= read -r nome; do
        [[ "$nome" =~ ^[a-z0-9][a-z0-9-]{1,30}$ ]] || continue
        boot_autorizacao_revogar "$nome" || rc=1
    done < <(find "$dir" -mindepth 1 -maxdepth 1 -printf '%f\n' 2>/dev/null)
    return "$rc"
}

# boot_autorizacao_apagar_pasta: apaga a pasta inteira das autorizacoes (depois de restaurar um backup, que pode ter trazido
# autorizacoes velhas de outra epoca) e a recria vazia.
boot_autorizacao_apagar_pasta() {
    local dir="$DG_LIB/sentinela/ligar-no-boot"
    [ "$ENSAIO" = 1 ] && return 0
    [ -L "$DG_LIB/sentinela" ] && return 0
    rm -rf -- "$dir" 2>/dev/null
    if [ -e "$dir" ] || [ -L "$dir" ]; then
        aviso "nao consegui apagar $dir depois da restauracao: ele pode ter autorizacoes velhas. O que fazer: apague a pasta na mao (rm -rf $dir) antes de reiniciar o servidor."
        return 1
    fi
    # A pasta se recria sozinha na primeira gravacao; falhar aqui nao muda nada.
    { ( umask 077; mkdir -p -- "$dir" ) && chmod 700 -- "$dir"; } 2>/dev/null || true
    # A retirada precisa chegar ao disco antes de a restauracao concluir: sem isso uma queda traria a pasta velha de volta.
    if ! _boot_sync "$DG_LIB/sentinela"; then
        aviso "apaguei $dir, mas nao consegui gravar a pasta $DG_LIB/sentinela no disco (sync falhou): uma queda de energia agora poderia trazer as autorizacoes velhas de volta. O que fazer: rode: sync $DG_LIB/sentinela e repita a restauracao."
        return 1
    fi
    return 0
}

# boot_autorizacao_ler <slug>: le e valida a autorizacao. Devolve 0 (valida: BOOT_AUT_CID e BOOT_AUT_EM preenchidos), 1 (nao
# existe) ou 2 (existe mas nao serve; o motivo fica em BOOT_AUT_MOTIVO). Nao compara com o container: quem chama faz isso.
boot_autorizacao_ler() {
    local slug="$1" dir="$DG_LIB/sentinela/ligar-no-boot" arq linha k v n=0 tem_slug=0
    arq="$dir/$slug"
    BOOT_AUT_CID=""; BOOT_AUT_EM=""; BOOT_AUT_MOTIVO=""
    if [ -L "$DG_LIB/sentinela" ] || [ -L "$dir" ]; then
        BOOT_AUT_MOTIVO="$dir e um link simbolico"; return 2
    fi
    [ -e "$arq" ] || [ -L "$arq" ] || return 1
    if [ -L "$arq" ] || [ ! -f "$arq" ]; then
        BOOT_AUT_MOTIVO="$arq nao e um arquivo comum (link, pasta ou arquivo especial)"; return 2
    fi
    if [ "$(stat -c %s -- "$arq" 2>/dev/null || echo 99999)" -gt 512 ]; then
        BOOT_AUT_MOTIVO="$arq e grande demais para ser uma autorizacao"; return 2
    fi
    while IFS= read -r linha || [ -n "$linha" ]; do
        n=$((n + 1))
        k="${linha%%=*}"; v="${linha#*=}"
        case "$k" in
            slug) [ "$v" = "$slug" ] || { BOOT_AUT_MOTIVO="o slug dentro de $arq ('$v') nao e '$slug'"; return 2; }; tem_slug=1 ;;
            container_id) [[ "$v" =~ ^[A-Za-z0-9._-]+$ ]] || { BOOT_AUT_MOTIVO="container_id ilegivel em $arq"; return 2; }; BOOT_AUT_CID="$v" ;;
            aprovado_em) [[ "$v" =~ ^[0-9]{1,12}$ ]] || { BOOT_AUT_MOTIVO="aprovado_em ilegivel em $arq"; return 2; }; BOOT_AUT_EM="$v" ;;
            *) BOOT_AUT_MOTIVO="a linha $n de $arq nao e conhecida"; return 2 ;;
        esac
    done <"$arq" 2>/dev/null || { BOOT_AUT_MOTIVO="nao consegui ler $arq"; return 2; }
    if [ "$tem_slug" != 1 ] || [ -z "$BOOT_AUT_CID" ] || [ -z "$BOOT_AUT_EM" ]; then
        BOOT_AUT_MOTIVO="$arq esta incompleto (truncado ou estragado)"; return 2
    fi
    return 0
}

sentinela_main() {
    local sub="${1:-}"
    [ "$#" -eq 0 ] || shift
    case "$sub" in
        ""|ajuda|--ajuda) sentinela_py ajuda ;;
        estado|rodar|levantar|faxinar|reserva|testar-avisos|configurar) sentinela_py "$sub" "$@" ;;
        *) falha "o subcomando '$sub' de 'dgclaw sentinela' nao existe." "veja os subcomandos com: dgclaw sentinela ajuda" ;;
    esac
}

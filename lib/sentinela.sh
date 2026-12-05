#!/usr/bin/env bash
# lib/sentinela.sh: a parte da sentinela do servidor que fica na CLI (docs/SENTINELA.md).
#
# Carregado com `source` pelo bin/dgclaw, nunca executado. O motor e seguranca/sentinela/sentinela.py (Python da
# biblioteca padrao); aqui so se chama, sempre sob root. A entrada do `configurar` (token, senha) passa direto
# para o Python pela entrada padrao: nada de segredo em argumento de comando.
# shellcheck disable=SC2154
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

sentinela_main() {
    local sub="${1:-}"
    [ "$#" -eq 0 ] || shift
    case "$sub" in
        ""|ajuda|--ajuda) sentinela_py ajuda ;;
        estado|rodar|levantar|faxinar|reserva|testar-avisos|configurar) sentinela_py "$sub" "$@" ;;
        *) falha "o subcomando '$sub' de 'dgclaw sentinela' nao existe." "veja os subcomandos com: dgclaw sentinela ajuda" ;;
    esac
}

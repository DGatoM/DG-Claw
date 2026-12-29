#!/usr/bin/env bash
# lib/repasse.sh: o comando `dgclaw repasse` (os pedidos entre agentes, pelo lado do Admin).
#
# Carregado com `source` pelo bin/dgclaw, nunca executado. Usa as funcoes dele, da lib/comum.sh e o
# colab_socket da lib/colaborador.sh.
# shellcheck disable=SC2154
#
# Nao repete o comando: chama o `dgclaw-mesa repasse` (o mesmo dos agentes) trocando a caixa pelo
# bin/dgclaw-api-host, que fala com o socket privado do Web. Referencia: docs/PEDIDOS-ENTRE-AGENTES.md.

repasse_ajuda() {
    cat <<'AJUDA'
dgclaw repasse: os pedidos entre agentes, pelo lado do Admin. Por aqui nao da para liberar nada: quem libera
e o dono, logado no painel.

  dgclaw repasse criar --para <slug> --titulo "<titulo>" --texto "<o pedido>" [--link URL] [--json]
      Exemplo:  sudo dgclaw repasse criar --para revisor --titulo "Revisar o login" --texto "Veja o modulo X"
  dgclaw repasse listar [--todos] [--json]     os abertos; --todos traz os 100 encerrados mais recentes
  dgclaw repasse ver <id> [--json]             o repasse com as mensagens (texto de agente so se o dono liberou)
  dgclaw repasse aceitar <id>
  dgclaw repasse recusar <id> --texto "..."
  dgclaw repasse bloquear <id> --categoria <categoria> --texto "..."
      Categorias: falta_arquivo, falta_acesso, falta_informacao, decisao_do_dono, erro_tecnico, depende_de_outro
  dgclaw repasse responder <id> --texto "..."
  dgclaw repasse devolver <id> --texto "..." [--link URL]
  dgclaw repasse concluir <id>
  dgclaw repasse reabrir <id> --texto "..."
  dgclaw repasse cancelar <id> [--texto "..."]

O sudo guarda a linha de comando no registro do servidor. Para o texto nao ficar la, use "--texto -":

sudo dgclaw repasse responder 12 --texto - <<'FIM'
o texto, em quantas linhas precisar
FIM
AJUDA
}

repasse_main() {
    case "${1:-}" in
        ""|ajuda) repasse_ajuda; return 0 ;;
    esac
    exigir_ferramentas jq curl
    if [ "$ENSAIO" = 1 ]; then
        case "$1" in
            ver|listar) ;;
            *) info "[ensaio] pediria ao Web a acao '$1' nos repasses (nada foi mudado)"; return 0 ;;
        esac
    fi
    local sock
    sock="$(colab_socket)" || falha "nao consegui identificar o socket do Web." "confira a configuracao da pasta de dados."
    DGCLAW_ADMIN_SOCK="$sock" DGCLAW_API_BIN="$APP_DIR/bin/dgclaw-api-host" DGCLAW_REPASSE_CMD="sudo dgclaw repasse" \
        DGCLAW_SLUG=admin "$APP_DIR/bin/dgclaw-mesa" repasse "$@"
}

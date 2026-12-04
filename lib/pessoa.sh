#!/usr/bin/env bash
# lib/pessoa.sh: o comando `dgclaw pessoa` (a Equipe: o registro das pessoas, do agente e das integracoes da funcao dela).
#
# Carregado com `source` pelo bin/dgclaw, nunca executado. Usa as funcoes dele e da lib/comum.sh
# e a conversa com o Web pelo socket de lib/colaborador.sh (colab_chamar).
# shellcheck disable=SC2154
#
#   dgclaw pessoa listar [--json]
#   dgclaw pessoa desligar <id>
#
# A Equipe e so um registro: este comando nao cria agente, nao cria login e nao emite convite. Quem guarda a Equipe e o
# DG Claw Web (web/lib/equipe.js); aqui se fala com ele pelo mesmo socket Unix do `dgclaw colaborador`.
# A saida deste comando vai para a conversa do Admin, entao traz so identificadores validados (id, funcao, agente, motor,
# estado e integracoes) e textos fixos daqui: nunca nome, e-mail, nome livre de funcao nem texto que o servidor devolva.
# Referencia: web/docs/EQUIPE.md.

pessoa_ajuda() {
    cat <<'FIM'
dgclaw pessoa: a Equipe da empresa (o registro das pessoas, do agente de cada uma e das integracoes da funcao dela).
O cadastro e as edicoes sao feitos na tela Equipe. Este comando nao cria agente nem login: para criar o agente use
"dgclaw agente criar", e o login se cria na tela Colaboradores.

  dgclaw pessoa listar [--json]
      Mostra o id, a funcao, o agente, o motor, o estado e quantas pendencias cada pessoa tem. Nao mostra nome nem e-mail.
      Com --json, so esses campos e as integracoes (id e estado).
  dgclaw pessoa desligar <id>
      Data a saida da pessoa na Equipe. Nao revoga o login, nao apaga o agente e nao mexe na conta de IA: diz o que fazer.
FIM
}

# pessoa_erro <o que estava fazendo>: sai com a falha. O motivo em texto vem do Web e fica so na tela Equipe do painel.
pessoa_erro() {
    case "$COLAB_STATUS" in
        404) falha "$1 (HTTP 404): a pessoa nao existe na Equipe." "confira o id com: dgclaw pessoa listar" ;;
        409) falha "$1 (HTTP 409): o Web recusou por um conflito (por exemplo, a pessoa ja foi desligada)." "veja o motivo na tela Equipe do painel." ;;
        5??) falha "$1 (HTTP $COLAB_STATUS): erro no Web." "veja o log do Web: journalctl -u dgclaw-web -n 50" ;;
        *) falha "$1 (HTTP $COLAB_STATUS)." "veja o motivo na tela Equipe do painel." ;;
    esac
}

# Filtro jq que deixa passar so valores no formato esperado ("?" no lugar do resto): o que o servidor devolve nunca entra cru na saida.
PESSOA_JQ_SEGURO='
def seguro($rx): if type == "string" and test($rx) then . else "?" end;
def id: seguro("^[A-Za-z0-9_-]{8,64}$");
def slug: if . == null then "-" else seguro("^[a-z0-9][a-z0-9-]{0,39}$") end;
def codigo: seguro("^[a-z_]{1,24}$");
def motor: if . == "claude" or . == "codex" then . else "?" end;
def funcao: seguro("^[a-z0-9][a-z0-9-]{0,31}$");
def integ: seguro("^[a-z0-9][a-z0-9-]{0,31}$");
'

pessoa_listar() {
    local json=0 a
    for a in "$@"; do
        case "$a" in
            --json) json=1 ;;
            *) falha "a opcao '$a' nao existe em 'pessoa listar'." "veja as opcoes com: dgclaw pessoa ajuda" ;;
        esac
    done
    exigir_ferramentas jq curl
    colab_chamar GET /api/v1/equipe
    [ "$COLAB_STATUS" = 200 ] || pessoa_erro "nao consegui ler a Equipe"
    if [ "$json" = 1 ]; then
        printf '%s' "$COLAB_CORPO" | jq "$PESSOA_JQ_SEGURO"'{pessoas: [.pessoas[] | {id: (.id | id), funcao: (.funcao | funcao), agente: (.agente | slug), motor: (.motor | motor), estado: (.estado.codigo | codigo), falta: (.falta | length), integracoes: [.integracoes[] | {id: (.id | integ), estado: (.estado | codigo)}]}]}'
        return 0
    fi
    if [ "$(printf '%s' "$COLAB_CORPO" | jq '.pessoas | length')" -eq 0 ]; then
        info "Ninguem na Equipe ainda. O cadastro e feito na tela Equipe do painel."
        return 0
    fi
    {
        printf 'ID\tFUNCAO\tAGENTE\tMOTOR\tESTADO\tFALTA\n'
        printf '%s' "$COLAB_CORPO" | jq -r "$PESSOA_JQ_SEGURO"'.pessoas[] | [(.id | id), (.funcao | funcao), (.agente | slug), (.motor | motor), (.estado.codigo | codigo), ((.falta | length) | tostring)] | @tsv'
    } | if command -v column >/dev/null 2>&1; then column -t -s $'\t'; else cat; fi
}

pessoa_desligar() {
    local id="${1:-}"
    [ $# -eq 1 ] || falha "faltou o id da pessoa, ou sobrou argumento." "use: dgclaw pessoa desligar <id> (o id aparece em: dgclaw pessoa listar)"
    # O argumento unico e conferido direto pela regra do id: um id que comeca com hifen e valido e nao e uma opcao.
    [[ "$id" =~ ^[A-Za-z0-9_-]{8,64}$ ]] || falha "'${id:0:40}' nao e um id de pessoa." "use o id que aparece em: dgclaw pessoa listar"
    exigir_ferramentas jq curl
    if [ "$ENSAIO" = 1 ]; then
        info "[ensaio] datava a saida da pessoa $id na Equipe (o login, o agente e a conta de IA nao seriam tocados)"
        return 0
    fi
    colab_chamar POST "/api/v1/equipe/pessoas/$id/desligar"
    [ "$COLAB_STATUS" = 200 ] || pessoa_erro "nao consegui desligar a pessoa $id"
    local agente confere
    agente="$(printf '%s' "$COLAB_CORPO" | jq -r "$PESSOA_JQ_SEGURO"'(.pessoa.agente | slug)')"
    confere="$(printf '%s' "$COLAB_CORPO" | jq -r '.vinculo_confere == true')"
    ok "a saida da pessoa $id foi datada na Equipe."
    info "Nada foi revogado sozinho. Diga ao dono: (1) revogar o login da pessoa na tela Colaboradores; (2) se ela conectou a conta de IA dela no agente, desconectar (Conectar conta, na tela do agente)."
    if [ "$agente" = "-" ] || [ "$agente" = "?" ]; then
        return 0
    elif [ "$confere" = true ]; then
        info "O agente $agente continua existindo, com a memoria e os arquivos dele. Para apagar, so se o dono pedir: dgclaw agente remover $agente"
    else
        info "O vinculo da pessoa com o agente $agente era antigo (hoje esse nome curto e de outro agente). Nao apague agente nenhum por causa desta pessoa."
    fi
}

pessoa_main() {
    local sub="${1:-}"
    [ $# -eq 0 ] || shift
    case "$sub" in
        listar) pessoa_listar "$@" ;;
        desligar) pessoa_desligar "$@" ;;
        ""|ajuda) pessoa_ajuda ;;
        *) falha "'pessoa $sub' nao existe." "veja os comandos com: dgclaw pessoa ajuda" ;;
    esac
}

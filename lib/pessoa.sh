#!/usr/bin/env bash
# lib/pessoa.sh: o comando `dgclaw pessoa` (a Equipe: uma pessoa, um agente, as integracoes da funcao dela).
#
# Carregado com `source` pelo bin/dgclaw, nunca executado. Usa as funcoes dele e da lib/comum.sh
# e a conversa com o Web pelo socket de lib/colaborador.sh (colab_chamar, colab_mostrar_convite).
# shellcheck disable=SC2154
#
#   dgclaw pessoa criar --nome "<Nome>" --email <email> --funcao <id> --motor claude|codex [--agente <slug>]
#   dgclaw pessoa convidar <id>
#   dgclaw pessoa listar [--todas] [--json]
#   dgclaw pessoa desligar <id-ou-email>
#
# Quem guarda a Equipe e o DG Claw Web (web/lib/equipe.js); este comando fala com ele pelo mesmo socket Unix do
# `dgclaw colaborador`. Referencia: web/docs/EQUIPE.md.
#
# Regras que este arquivo cumpre: (1) a pessoa e o nome curto do agente dela sao reservados no Web ANTES de criar o
# container, ligados ao id da pessoa; (2) a sequencia inteira roda sob uma trava, para nao haver dois provisionamentos
# ao mesmo tempo; (3) o convite e concedido pelo Web, por id, e nenhuma senha (de convite ou da Tela) e impressa aqui:
# a saida deste comando vai para a conversa do Admin.

pessoa_ajuda() {
    cat <<'FIM'
dgclaw pessoa: a Equipe da empresa (uma pessoa, um agente com login proprio, as integracoes da funcao dela).

  dgclaw pessoa convidar <id>
      Prepara tudo para a pessoa ja cadastrada na tela Equipe (o <id> aparece na tela e em: dgclaw pessoa listar):
      cria o agente dela (a menos que ja esteja ligado a ela), convida como colaboradora (login proprio), testa se o
      agente responde (quando existir o comando "dgclaw implantacao verificar") e lista as integracoes a conectar.
      E o comando que o botao "Pedir ao Admin" da tela Equipe manda rodar. Nao imprime senha nenhuma: se o convite nao
      sair por e-mail, o dono ve o login e a senha na tela Equipe, em "Ver convite".
  dgclaw pessoa criar --nome "<Nome>" --email <email> --funcao <id> --motor claude|codex [--agente <slug>]
      Cadastra a pessoa na Equipe (se ainda nao estiver) e faz o mesmo que o "convidar". Use --agente para ligar um
      agente que ja existe e que nao e de outra pessoa.
      --funcao e um id da lista da Equipe (veja na tela Equipe, ou: dgclaw pessoa listar --json).
      --motor e o plano de IA da pessoa: claude (assinatura Claude) ou codex (assinatura ChatGPT).
      Exemplo:  sudo dgclaw pessoa criar --nome "Maria Souza" --email maria@empresa.com --funcao atendimento --motor claude
  dgclaw pessoa listar [--todas] [--json]
      Mostra a Equipe, o estado do agente de cada pessoa e o que falta. --todas inclui quem foi desligado.
  dgclaw pessoa desligar <id-ou-email>
      Desliga a pessoa na Equipe (guarda a data) e revoga o login de colaboradora. NAO apaga o agente: a memoria e
      os arquivos dele ficam. Para apagar o agente depois: dgclaw agente remover <agente>
FIM
}

# pessoa_erro <o que estava fazendo>: sai com a falha no padrao "o que houve / o que fazer", usando o `erro` da API.
pessoa_erro() {
    local motivo
    motivo="$(printf '%s' "$COLAB_CORPO" | jq -r '.erro // empty' 2>/dev/null || true)"
    [ -n "$motivo" ] || motivo="o Web respondeu algo que nao entendi: $(printf '%s' "$COLAB_CORPO" | head -c 200 | tr '\n' ' ')"
    case "$COLAB_STATUS" in
        404) falha "$1 (HTTP 404): $motivo" "confira o id ou o e-mail com: dgclaw pessoa listar" ;;
        409) falha "$1 (HTTP 409): $motivo" "veja a Equipe com: dgclaw pessoa listar --todas" ;;
        5??) falha "$1 (HTTP $COLAB_STATUS): $motivo" "veja o log do Web: journalctl -u dgclaw-web -n 50" ;;
        *) falha "$1 (HTTP $COLAB_STATUS): $motivo" "corrija o que a mensagem aponta e rode de novo." ;;
    esac
}

# Trava: um provisionamento de pessoa por vez. Quem segura o flock e um processo a parte, e nao este shell: o descritor do
# flock herdado por um container (o conmon vive ate ele parar) seguraria a trava por dias. O processo da trava sai sozinho
# quando este shell termina.
PESSOA_TRAVA_PID=""
pessoa_destravar() {
    [ -z "$PESSOA_TRAVA_PID" ] || { kill "$PESSOA_TRAVA_PID" 2>/dev/null || true; wait "$PESSOA_TRAVA_PID" 2>/dev/null || true; PESSOA_TRAVA_PID=""; }
}
pessoa_travar() {
    local trava="$DG_ETC/.pessoa.lock" pronto espera="${DGCLAW_PESSOA_ESPERA_TRAVA:-120}" pai=$$
    exigir_ferramentas flock
    mkdir -p "$DG_ETC"
    pronto="$(mktemp)" || falha "nao consegui criar um arquivo temporario para a trava." "confira o espaco em disco e a permissao de /tmp."
    rm -f "$pronto"
    (
        exec 9>"$trava" || exit 74
        flock -w "$espera" 9 || exit 75
        : >"$pronto"
        while kill -0 "$pai" 2>/dev/null; do sleep 1; done
    ) >/dev/null 2>&1 &
    PESSOA_TRAVA_PID=$!
    until [ -e "$pronto" ]; do
        if ! kill -0 "$PESSOA_TRAVA_PID" 2>/dev/null; then
            PESSOA_TRAVA_PID=""
            falha "outro 'dgclaw pessoa' segurou a trava $trava por mais de ${espera}s (ou ela nao abriu)." \
                "espere o outro terminar e rode de novo. Se nada estiver rodando, veja quem segura com: fuser -v $trava"
        fi
        sleep 0.2
    done
    rm -f "$pronto"
    trap pessoa_destravar EXIT
}

# pessoa_verificar <slug>: prova que o agente responde, se o comando `dgclaw implantacao verificar` existir. Nunca derruba o
# criar: a pessoa ja esta pronta, a prova e um extra. Sai com 0 sempre; diz no texto o que aconteceu.
pessoa_verificar() {
    local slug="$1"
    if declare -F implantacao_main >/dev/null 2>&1; then
        if ( implantacao_main verificar --agente "$slug" ); then
            ok "o agente $slug respondeu ao teste (dgclaw implantacao verificar)."
        else
            aviso "o teste do agente $slug (dgclaw implantacao verificar) nao passou. A pessoa foi cadastrada, mas confira o agente antes de entregar o login: dgclaw implantacao verificar --agente $slug"
        fi
    else
        aviso "a prova de que o agente responde ficou de fora: o comando 'dgclaw implantacao verificar' ainda nao existe nesta versao. Teste por conta propria conversando com o agente $slug no painel."
    fi
}

# pessoa_provisionar <id>: o que falta para a pessoa (ja cadastrada no Web) ter agente e login. Roda sob a trava.
# Todos os dados vem do Web, pelo id, e entram nos comandos como argumentos separados (nunca em texto de shell).
pessoa_provisionar() {
    local id="$1" pessoa nome agente motor funcao_nome integracoes slug base corpo estado
    colab_chamar GET "/api/v1/equipe/pessoas/$id"
    [ "$COLAB_STATUS" = 200 ] || pessoa_erro "nao consegui ler a pessoa $id na Equipe"
    pessoa="$COLAB_CORPO"
    nome="$(printf '%s' "$pessoa" | jq -r '.pessoa.nome')"
    [ -z "$(printf '%s' "$pessoa" | jq -r '.pessoa.desligado_em // empty')" ] || falha "$nome ja foi desligada(o) da Equipe." "cadastre a pessoa de novo se ela voltou."
    agente="$(printf '%s' "$pessoa" | jq -r '.pessoa.agente // empty')"
    motor="$(printf '%s' "$pessoa" | jq -r '.pessoa.motor')"
    funcao_nome="$(printf '%s' "$pessoa" | jq -r '.funcao_nome')"
    integracoes="$(printf '%s' "$pessoa" | jq -c '.integracoes')"

    # O agente: o que ja esta ligado a pessoa, ou um novo com o nome curto que o Web reservou para ela.
    if [ -n "$agente" ]; then
        info "Usando o agente $agente, que ja esta ligado a $nome."
    else
        colab_chamar POST "/api/v1/equipe/pessoas/$id/reservar-agente"
        [ "$COLAB_STATUS" = 200 ] || pessoa_erro "nao consegui reservar o nome curto do agente de $nome"
        slug="$(printf '%s' "$COLAB_CORPO" | jq -r '.pessoa.agente_reservado // empty')"
        [[ "$slug" =~ ^[a-z0-9][a-z0-9-]{1,30}$ ]] || falha "o Web nao devolveu um nome curto valido para o agente de $nome (recebi '${slug:0:40}')." "veja o log do Web: journalctl -u dgclaw-web -n 50"
        # Agente, container ou pasta com esse nome que nao nasceu desta reserva nao se reaproveita: seria dar a esta pessoa a memoria de outro.
        if existe_agente "$slug" || [ -e "$DG_CASAS/$slug" ]; then
            falha "o nome curto $slug esta reservado para $nome, mas ja existe um agente, container ou pasta com esse nome, e nao foi criado por esta reserva. Nao vou reaproveitar." \
                "se o agente $slug e mesmo o de $nome, ligue-o na tela Equipe (Editar, Agente) e rode de novo; se for sobra de outra coisa, confira com: dgclaw agente listar"
        fi
        info "Criando o agente $slug para $nome (motor: $motor)."
        # A senha da Tela que o criar imprime nao pode aparecer aqui: esta saida vai para a conversa do Admin.
        # shellcheck disable=SC2317 # a funcao e chamada de dentro do agente_main, por nome
        if ! ( tela_senha_bloco() { :; }; agente_main criar "$slug" --nome "$nome" --provedor "$motor" --dono "$nome" --papel "ajuda $nome no trabalho de $funcao_nome" ); then
            falha "nao consegui criar o agente $slug para $nome. O nome curto continua reservado para ela." \
                "veja o erro acima. Se o agente ficou pela metade, confira com: dgclaw agente listar. Depois de corrigir, rode o mesmo comando de novo."
        fi
        corpo="$(jq -n --arg a "$slug" '{agente: $a}')"
        colab_chamar POST "/api/v1/equipe/pessoas/$id/vincular-agente" "$corpo"
        [ "$COLAB_STATUS" = 200 ] || pessoa_erro "o agente $slug foi criado, mas nao consegui ligar a $nome (ligue-o na tela Equipe, em Editar, e rode de novo)"
        agente="$slug"
        info "A senha da Tela do agente nao e mostrada aqui. O dono define uma nova em: dgclaw agente tela-senha $agente (ou no painel do agente, aba Tela)."
    fi

    # O convite: o Web concede o acesso por id, conferindo que a pessoa esta ativa e que o agente e a instancia sao os do vinculo.
    base=""
    [ -z "${DGCLAW_DOMINIO:-}" ] || base="https://$DGCLAW_DOMINIO"
    corpo="$(jq -n --arg base "$base" 'if $base != "" then {base: $base} else {} end')"
    colab_chamar POST "/api/v1/equipe/pessoas/$id/convidar" "$corpo"
    [ "$COLAB_STATUS" = 200 ] || pessoa_erro "nao consegui convidar $nome (o agente $agente ja esta ligado a ela; corrija o motivo e rode o mesmo comando de novo)"
    estado="$(printf '%s' "$COLAB_CORPO" | jq -r '.estado')"
    case "$estado" in
        enviado_por_email) ok "convite enviado por e-mail para $nome." ;;
        na_tela) aviso "o convite de $nome NAO saiu por e-mail ($(printf '%s' "$COLAB_CORPO" | jq -r '.email_motivo // "motivo nao informado"')). O dono ve o login e a senha temporaria na tela Equipe, no botao Ver convite, entrando com o proprio login. Nao tente mostrar nem repetir a senha aqui." ;;
        ja_preparado) info "o acesso de $nome ja estava preparado; nenhum convite novo foi gerado. Para uma senha nova, o dono usa Mandar convite de novo na tela Colaboradores." ;;
        *) falha "o Web respondeu um estado de convite que nao conheco ('${estado:0:40}')." "confira a tela Equipe e o log do Web: journalctl -u dgclaw-web -n 50" ;;
    esac
    printf '%s' "$COLAB_CORPO" | jq -r '.aviso // empty' | while IFS= read -r linha; do aviso "$linha"; done

    # A prova de que o agente responde, e o que ainda falta conectar.
    pessoa_verificar "$agente"
    printf '\nIntegracoes a conectar para %s (funcao %s):\n' "$nome" "$funcao_nome"
    if [ "$(printf '%s' "$integracoes" | jq 'length')" -eq 0 ]; then
        info "Nenhuma: esta funcao nao pede integracoes prontas."
    else
        printf '%s' "$integracoes" | jq -r '.[].nome' | while IFS= read -r linha; do info "- $linha"; done
        info "Conecte uma de cada vez, com o dono, seguindo o procedimento de cada integracao."
    fi
    printf '\n'
    ok "$nome esta na Equipe, com o agente $agente. Falta conectar a conta de IA da pessoa ($motor) no agente e as integracoes acima; veja o que falta na tela Equipe."
}

pessoa_convidar() {
    local args=() a id
    for a in "$@"; do
        case "$a" in
            --*) falha "a opcao '$a' nao existe em 'pessoa convidar'." "veja as opcoes com: dgclaw pessoa ajuda" ;;
            *) args+=("$a") ;;
        esac
    done
    [ "${#args[@]}" -eq 1 ] || falha "faltou o id da pessoa." "use: dgclaw pessoa convidar <id> (o id aparece na tela Equipe e em: dgclaw pessoa listar)"
    id="${args[0]}"
    [[ "$id" =~ ^[A-Za-z0-9_-]{8,64}$ ]] || falha "'${id:0:40}' nao e um id de pessoa." "use o id que aparece na tela Equipe ou em: dgclaw pessoa listar"
    exigir_ferramentas jq curl
    if [ "$ENSAIO" = 1 ]; then
        info "[ensaio] buscaria a pessoa $id no Web, reservaria o nome curto e criaria o agente dela (se faltar), convidaria como colaboradora, testaria o agente e listaria as integracoes (nenhuma senha seria mostrada, nada foi criado)"
        return 0
    fi
    carregar_env_dgclaw
    pessoa_travar
    pessoa_provisionar "$id"
}

pessoa_criar() {
    local nome="" email="" funcao="" motor="" agente="" a
    while [ $# -gt 0 ]; do
        case "$1" in
            --nome|--email|--funcao|--motor|--agente)
                [ $# -ge 2 ] || falha "'$1' precisa de um valor." "exemplo: dgclaw pessoa criar --nome \"Maria\" --email maria@empresa.com --funcao atendimento --motor claude"
                a="$1"; shift
                case "$a" in
                    --nome) nome="$1" ;; --email) email="$1" ;; --funcao) funcao="$1" ;; --motor) motor="$1" ;; --agente) agente="$1" ;;
                esac ;;
            *) falha "a opcao '$1' nao existe em 'pessoa criar'." "veja as opcoes com: dgclaw pessoa ajuda" ;;
        esac
        shift
    done
    nome="$(printf '%s' "$nome" | tr -s '[:space:]' ' ' | sed -e 's/^ //' -e 's/ $//')"
    [ -n "$nome" ] || falha "faltou o nome da pessoa (--nome)." "exemplo: --nome \"Maria Souza\""
    # Mesmas regras do Web (web/lib/equipe.js): conferidas ANTES de criar qualquer coisa.
    [ "${#nome}" -le 80 ] || falha "o nome tem ${#nome} caracteres e o limite e 80." "use um nome mais curto."
    # shellcheck disable=SC2016 # os sinais $ e a crase sao o que se procura no nome, nao uma expansao
    case "$nome" in *[\<\>\`\"\$\\]*) falha "o nome nao pode ter os sinais < > crase, aspas duplas, cifrao nem contrabarra." "escreva so o nome da pessoa, por exemplo: --nome \"Maria Souza\"" ;; esac
    if ! [[ "$email" == ?*@?*.?* ]] || [[ "$email" == *[[:space:]]* ]]; then
        falha "o e-mail '$email' nao parece valido." "use o formato nome@empresa.com (--email)."
    fi
    [[ "$funcao" =~ ^[a-z0-9][a-z0-9-]{0,31}$ ]] || falha "a funcao '$funcao' nao e um id valido." "use um id da Equipe, por exemplo: atendimento, comercial, financeiro (veja: dgclaw pessoa listar --json)."
    case "$motor" in claude|codex) ;; *) falha "o motor '$motor' nao existe." "use --motor claude (assinatura Claude) ou --motor codex (assinatura ChatGPT)." ;; esac
    if [ -n "$agente" ]; then
        [[ "$agente" =~ ^[a-z0-9][a-z0-9-]{1,30}$ ]] || falha "o agente '$agente' nao e um nome curto valido." "use o nome curto de um agente que ja existe (dgclaw agente listar)."
    fi
    exigir_ferramentas jq curl

    if [ "$ENSAIO" = 1 ]; then
        info "[ensaio] conferiria a funcao '$funcao' na Equipe e cadastraria $email (ou usaria o cadastro que ja existe)"
        if [ -n "$agente" ]; then info "[ensaio] ligaria o agente $agente, que ja existe"; else info "[ensaio] reservaria um nome curto e criaria o agente de $nome com o motor $motor"; fi
        info "[ensaio] convidaria $email como colaboradora, testaria o agente e listaria as integracoes (nenhuma senha seria mostrada, nada foi criado)"
        return 0
    fi
    carregar_env_dgclaw
    pessoa_travar

    # A pessoa: a funcao precisa existir, e ela pode ja ter sido cadastrada pela tela (o Web confere o limite de pessoas aqui, antes de qualquer container).
    colab_chamar GET /api/v1/equipe
    [ "$COLAB_STATUS" = 200 ] || pessoa_erro "nao consegui ler a Equipe"
    local equipe="$COLAB_CORPO" mail_min existente id corpo
    mail_min="$(printf '%s' "$email" | tr '[:upper:]' '[:lower:]')"
    printf '%s' "$equipe" | jq -e --arg f "$funcao" '.funcoes | map(.id) | index($f) != null' >/dev/null \
        || falha "a funcao '$funcao' nao existe na Equipe desta instalacao. As que existem: $(printf '%s' "$equipe" | jq -r '[.funcoes[].id] | join(", ")')." \
                 "use um desses ids em --funcao, ou crie a funcao na tela Equipe (Editar funcoes)."
    existente="$(printf '%s' "$equipe" | jq -c --arg e "$mail_min" '[.pessoas[] | select(.email == $e)][0] // empty')"
    if [ -n "$existente" ]; then
        id="$(printf '%s' "$existente" | jq -r .id)"
        info "$email ja esta na Equipe; uso o cadastro que existe."
        if [ -n "$agente" ]; then
            local atual
            atual="$(printf '%s' "$existente" | jq -r '.agente // empty')"
            if [ -z "$atual" ]; then
                corpo="$(jq -n --arg a "$agente" '{agente: $a}')"
                colab_chamar POST "/api/v1/equipe/pessoas/$id/vincular-agente" "$corpo"
                [ "$COLAB_STATUS" = 200 ] || pessoa_erro "nao consegui ligar o agente $agente a $email"
            elif [ "$atual" != "$agente" ]; then
                falha "$email ja tem o agente $atual, e voce pediu $agente." "para trocar o agente de uma pessoa, use Editar na tela Equipe."
            fi
        fi
    else
        corpo="$(jq -n --arg nome "$nome" --arg email "$email" --arg funcao "$funcao" --arg motor "$motor" --arg agente "$agente" \
            '{nome: $nome, email: $email, funcao: $funcao, motor: $motor} + (if $agente != "" then {agente: $agente} else {} end)')"
        colab_chamar POST /api/v1/equipe/pessoas "$corpo"
        [ "$COLAB_STATUS" = 201 ] || pessoa_erro "nao consegui cadastrar $email na Equipe (nenhum agente foi criado)"
        id="$(printf '%s' "$COLAB_CORPO" | jq -r '.pessoa.id')"
    fi
    pessoa_provisionar "$id"
}

pessoa_listar() {
    local json=0 todas=0 a caminho=/api/v1/equipe
    for a in "$@"; do
        case "$a" in
            --json) json=1 ;;
            --todas) todas=1 ;;
            *) falha "a opcao '$a' nao existe em 'pessoa listar'." "veja as opcoes com: dgclaw pessoa ajuda" ;;
        esac
    done
    exigir_ferramentas jq curl
    [ "$todas" = 0 ] || caminho="$caminho?desligadas=1"
    colab_chamar GET "$caminho"
    [ "$COLAB_STATUS" = 200 ] || pessoa_erro "nao consegui ler a Equipe"
    if [ "$json" = 1 ]; then printf '%s\n' "$COLAB_CORPO"; return 0; fi
    if [ "$(printf '%s' "$COLAB_CORPO" | jq '.pessoas | length')" -eq 0 ]; then
        info "Ninguem na Equipe ainda. Cadastre com: dgclaw pessoa criar --nome \"<Nome>\" --email <email> --funcao <id> --motor claude"
        return 0
    fi
    {
        printf 'ID\tNOME\tFUNCAO\tAGENTE\tMOTOR\tESTADO\tFALTA\n'
        printf '%s' "$COLAB_CORPO" | jq -r '.pessoas[] | [.id, .nome, .funcao, (.agente // "-"), .motor, .estado.codigo, ((.falta | length) | tostring)] | @tsv'
    } | if command -v column >/dev/null 2>&1; then column -t -s $'\t'; else cat; fi
}

pessoa_desligar() {
    local args=() a id alvo
    for a in "$@"; do
        case "$a" in
            --*) falha "a opcao '$a' nao existe em 'pessoa desligar'." "veja as opcoes com: dgclaw pessoa ajuda" ;;
            *) args+=("$a") ;;
        esac
    done
    [ "${#args[@]}" -eq 1 ] || falha "faltou o id ou o e-mail da pessoa." "use: dgclaw pessoa desligar <id-ou-email>"
    alvo="${args[0]}"
    exigir_ferramentas jq curl
    if [ "$ENSAIO" = 1 ]; then
        info "[ensaio] desligaria $alvo na Equipe e revogaria o login de colaboradora (o agente nao seria apagado)"
        return 0
    fi
    if [[ "$alvo" == *@* ]]; then
        colab_chamar GET /api/v1/equipe
        [ "$COLAB_STATUS" = 200 ] || pessoa_erro "nao consegui ler a Equipe"
        id="$(printf '%s' "$COLAB_CORPO" | jq -r --arg e "$(printf '%s' "$alvo" | tr '[:upper:]' '[:lower:]')" '[.pessoas[] | select(.email == $e)][0].id // empty')"
        [ -n "$id" ] || falha "nao achei pessoa ativa na Equipe com o e-mail $alvo." "veja a lista com: dgclaw pessoa listar"
    else
        [[ "$alvo" =~ ^[A-Za-z0-9_-]{8,64}$ ]] || falha "'$alvo' nao parece um id nem um e-mail." "use o e-mail da pessoa ou o id de: dgclaw pessoa listar"
        id="$alvo"
    fi
    colab_chamar POST "/api/v1/equipe/pessoas/$id/desligar"
    [ "$COLAB_STATUS" = 200 ] || pessoa_erro "nao consegui desligar $alvo"
    ok "$(printf '%s' "$COLAB_CORPO" | jq -r '.pessoa.nome') desligada(o) da Equipe."
    if [ "$(printf '%s' "$COLAB_CORPO" | jq -r '.colaborador_revogado')" = true ]; then
        info "O login de colaboradora foi revogado e as sessoes dela foram derrubadas."
    else
        info "A pessoa nao tinha login de colaboradora."
    fi
    printf '%s' "$COLAB_CORPO" | jq -r '(.avisos // [])[]' | while IFS= read -r linha; do aviso "$linha"; done
    local contas agente
    contas="$(printf '%s' "$COLAB_CORPO" | jq -r '(.contas_de_ia // []) | join(", ")')"
    [ -z "$contas" ] || aviso "a pessoa conectou a conta de IA do agente $contas, e ela continua conectada. Se quiser trocar, entre com a sua conta em Conectar conta no painel."
    agente="$(printf '%s' "$COLAB_CORPO" | jq -r '.pessoa.agente // empty')"
    [ -z "$agente" ] || info "O agente $agente NAO foi apagado (a memoria e os arquivos dele ficam). Para apagar: dgclaw agente remover $agente"
}

pessoa_main() {
    local sub="${1:-}"
    [ $# -eq 0 ] || shift
    case "$sub" in
        criar) pessoa_criar "$@" ;;
        convidar) pessoa_convidar "$@" ;;
        listar) pessoa_listar "$@" ;;
        desligar) pessoa_desligar "$@" ;;
        ""|ajuda) pessoa_ajuda ;;
        *) falha "'pessoa $sub' nao existe." "veja os comandos com: dgclaw pessoa ajuda" ;;
    esac
}

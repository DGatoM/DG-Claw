#!/usr/bin/env bash
# lib/pessoa.sh: o comando `dgclaw pessoa` (a Equipe: uma pessoa, um agente, as integracoes da funcao dela).
#
# Carregado com `source` pelo bin/dgclaw, nunca executado. Usa as funcoes dele e da lib/comum.sh
# e a conversa com o Web pelo socket de lib/colaborador.sh (colab_chamar, colab_mostrar_convite).
# shellcheck disable=SC2154
#
#   dgclaw pessoa criar --nome "<Nome>" --email <email> --funcao <id> --motor claude|codex [--agente <slug>]
#   dgclaw pessoa listar [--todas] [--json]
#   dgclaw pessoa desligar <id-ou-email>
#
# Quem guarda a Equipe e o DG Claw Web (web/lib/equipe.js); este comando fala com ele pelo mesmo socket Unix do
# `dgclaw colaborador`. Referencia: web/docs/EQUIPE.md.

pessoa_ajuda() {
    cat <<'FIM'
dgclaw pessoa: a Equipe da empresa (uma pessoa, um agente com login proprio, as integracoes da funcao dela).

  dgclaw pessoa criar --nome "<Nome>" --email <email> --funcao <id> --motor claude|codex [--agente <slug>]
      Prepara tudo para a pessoa: cria o agente dela (a menos que voce passe --agente de um que ja existe), convida
      como colaboradora (login proprio), registra na Equipe, testa se o agente responde (quando existir o comando
      "dgclaw implantacao verificar") e mostra o convite e a lista de integracoes a conectar, com o guia de cada uma.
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

# pessoa_slug_do_nome <nome>: nome curto do agente (a-z, 0-9 e hifen), sem acento. Troca os acentos do portugues por
# substituicao de texto, que nao depende do idioma do servidor.
pessoa_slug_do_nome() {
    local s="$1" par de para
    for par in "á:a" "à:a" "â:a" "ã:a" "ä:a" "é:e" "è:e" "ê:e" "ë:e" "í:i" "ì:i" "î:i" "ï:i" "ó:o" "ò:o" "ô:o" "õ:o" "ö:o" \
               "ú:u" "ù:u" "û:u" "ü:u" "ç:c" "ñ:n" "Á:a" "À:a" "Â:a" "Ã:a" "É:e" "Ê:e" "Í:i" "Ó:o" "Ô:o" "Õ:o" "Ú:u" "Ç:c"; do
        de="${par%%:*}"; para="${par#*:}"
        s="${s//"$de"/"$para"}"
    done
    s="$(printf '%s' "$s" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9' '-' | sed -e 's/--*/-/g' -e 's/^-//' -e 's/-$//')"
    s="${s:0:28}"; s="${s%-}"
    [ "${#s}" -ge 2 ] || s="pessoa"
    printf '%s' "$s"
}

# pessoa_slug_livre <base>: a base, ou base-2, base-3... o primeiro que ainda nao esta no registro de agentes.
pessoa_slug_livre() {
    local base="$1" n=2 cand="$1"
    while [ "$cand" = admin ] || [ -n "$(agentes_obter "$cand" 2>/dev/null)" ]; do
        cand="$base-$n"; n=$((n + 1))
        [ "$n" -le 50 ] || falha "nao achei um nome curto livre a partir de '$base' (tentei ate 50)." "passe um agente com --agente <slug>, ou crie um com: dgclaw agente criar <slug> --nome \"<Nome>\""
    done
    printf '%s' "$cand"
}

# pessoa_guia <id-da-integracao>: o link do guia. Mesmo mapa de web/lib/equipe-rotas.js (GUIA_DE).
pessoa_guia() {
    local base="https://github.com/DGatoM/DG-Claw/blob/main/docs/implantacao/integracoes" arq
    case "$1" in
        whatsapp) arq=WHATSAPP.md ;;
        gmail|agenda|google-calendar|email) arq=GOOGLE-WORKSPACE.md ;;
        instagram) arq=META-INSTAGRAM.md ;;
        crm) arq=KOMMO.md ;;
        banco) arq=BANCO-DE-DADOS.md ;;
        *) arq=SISTEMA-SEM-API.md ;;
    esac
    printf '%s/%s' "$base" "$arq"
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
    # Mesmas regras do Web (web/lib/equipe.js): conferidas ANTES de criar o agente, para nao deixar agente sem dono.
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
        info "[ensaio] conferiria a funcao '$funcao' na Equipe"
        if [ -n "$agente" ]; then info "[ensaio] usaria o agente $agente, que ja existe"; else info "[ensaio] criaria o agente $(pessoa_slug_do_nome "$nome") para $nome com o motor $motor"; fi
        info "[ensaio] convidaria $email como colaboradora, registraria na Equipe, testaria o agente e mostraria o convite e as integracoes (nada foi criado)"
        return 0
    fi
    carregar_env_dgclaw

    # 1. A Equipe: a funcao precisa existir e a pessoa pode ja ter sido cadastrada pela tela.
    colab_chamar GET /api/v1/equipe
    [ "$COLAB_STATUS" = 200 ] || pessoa_erro "nao consegui ler a Equipe"
    local equipe="$COLAB_CORPO" mail_min existente id_existente="" funcao_nome integracoes
    mail_min="$(printf '%s' "$email" | tr '[:upper:]' '[:lower:]')"
    printf '%s' "$equipe" | jq -e --arg f "$funcao" '.funcoes | map(.id) | index($f) != null' >/dev/null \
        || falha "a funcao '$funcao' nao existe na Equipe desta instalacao. As que existem: $(printf '%s' "$equipe" | jq -r '[.funcoes[].id] | join(", ")')." \
                 "use um desses ids em --funcao, ou crie a funcao na tela Equipe (Editar funcoes)."
    existente="$(printf '%s' "$equipe" | jq -c --arg e "$mail_min" '[.pessoas[] | select(.email == $e)][0] // empty')"
    if [ -n "$existente" ]; then
        id_existente="$(printf '%s' "$existente" | jq -r .id)"
        if [ -z "$agente" ]; then agente="$(printf '%s' "$existente" | jq -r '.agente // empty')"; fi
    fi

    # 2. O agente: o que ja existe, ou um novo com o nome curto derivado do nome da pessoa.
    if [ -n "$agente" ]; then
        [ -n "$(agentes_obter "$agente" 2>/dev/null)" ] || falha "o agente '$agente' nao esta no registro." "veja os que existem com: dgclaw agente listar (ou deixe sem --agente para criar um novo)."
        [ "$(agentes_ler | jq -r --arg s "$agente" '.agentes[] | select(.slug == $s) | .tipo')" = agente ] || falha "o agente '$agente' nao e um agente de trabalho." "o Admin nunca e o agente de uma pessoa: escolha outro."
        info "Usando o agente $agente, que ja existe."
    else
        agente="$(pessoa_slug_livre "$(pessoa_slug_do_nome "$nome")")"
        funcao_nome="$(printf '%s' "$equipe" | jq -r --arg f "$funcao" '.funcoes[] | select(.id == $f) | .nome')"
        info "Criando o agente $agente para $nome (motor: $motor)."
        agente_main criar "$agente" --nome "$nome" --provedor "$motor" --dono "$nome" --papel "ajuda $nome no trabalho de $funcao_nome"
    fi

    # 3. Registra na Equipe ja com o agente: se o convite falhar, rodar de novo reaproveita o agente em vez de criar outro.
    local corpo
    corpo="$(jq -n --arg nome "$nome" --arg email "$email" --arg funcao "$funcao" --arg motor "$motor" --arg agente "$agente" \
        '{nome: $nome, email: $email, funcao: $funcao, motor: $motor, agente: $agente}')"
    if [ -n "$id_existente" ]; then
        colab_chamar PATCH "/api/v1/equipe/pessoas/$id_existente" "$corpo"
        [ "$COLAB_STATUS" = 200 ] || pessoa_erro "nao consegui atualizar $email na Equipe (o agente $agente ja foi criado)"
    else
        colab_chamar POST /api/v1/equipe/pessoas "$corpo"
        [ "$COLAB_STATUS" = 201 ] || pessoa_erro "nao consegui cadastrar $email na Equipe (o agente $agente ja foi criado)"
    fi
    integracoes="$(printf '%s' "$equipe" | jq -c --arg f "$funcao" --argjson extra "$(printf '%s' "${existente:-null}" | jq -c '(.integracoes_extra // [])')" \
        '[(.funcoes[] | select(.id == $f) | .integracoes[]), $extra[]] | unique')"
    local nomes_cat
    nomes_cat="$(printf '%s' "$equipe" | jq -c '[.integracoes_catalogo[] | {key: .id, value: .nome}] | from_entries')"

    # 4. O convite: login proprio, senha temporaria.
    local base=""
    [ -z "${DGCLAW_DOMINIO:-}" ] || base="https://$DGCLAW_DOMINIO"
    corpo="$(jq -n --arg agente "$agente" --arg email "$email" --arg nome "$nome" --arg base "$base" \
        '{agente: $agente, email: $email, nome: $nome} + (if $base != "" then {base: $base} else {} end)')"
    colab_chamar POST /api/v1/colaboradores "$corpo"
    local convite_ok=1
    if [ "$COLAB_STATUS" = 201 ]; then
        printf '\n'
        colab_mostrar_convite "$COLAB_CORPO"
        printf '\n'
    elif [ "$COLAB_STATUS" = 409 ]; then
        convite_ok=0
        aviso "$(printf '%s' "$COLAB_CORPO" | jq -r '.erro // "o e-mail ja tem convite"') Para gerar um convite novo: dgclaw colaborador reenviar $email"
    else
        pessoa_erro "nao consegui convidar $email (o agente $agente e o cadastro na Equipe ja foram feitos; rode o mesmo comando de novo para tentar so o convite)"
    fi

    # 5. A prova de que o agente responde, e o que ainda falta conectar.
    pessoa_verificar "$agente"
    printf '\nIntegracoes a conectar para %s (funcao %s):\n' "$nome" "$funcao"
    if [ "$(printf '%s' "$integracoes" | jq 'length')" -eq 0 ]; then
        info "Nenhuma: esta funcao nao pede integracoes prontas."
    else
        local id nome_int
        while IFS= read -r id; do
            nome_int="$(printf '%s' "$nomes_cat" | jq -r --arg i "$id" '.[$i] // $i')"
            info "- $nome_int: $(pessoa_guia "$id")"
        done < <(printf '%s' "$integracoes" | jq -r '.[]')
    fi
    printf '\n'
    ok "$nome esta na Equipe, com o agente $agente. Falta conectar a conta de IA da pessoa ($motor) no agente e as integracoes acima; veja o que falta na tela Equipe."
    [ "$convite_ok" = 1 ] || info "Lembre: o convite desta pessoa ja existia, entao nenhuma senha nova foi gerada."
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
        listar) pessoa_listar "$@" ;;
        desligar) pessoa_desligar "$@" ;;
        ""|ajuda) pessoa_ajuda ;;
        *) falha "'pessoa $sub' nao existe." "veja os comandos com: dgclaw pessoa ajuda" ;;
    esac
}

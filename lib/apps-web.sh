# shellcheck shell=bash
# Apps dos agentes com endereco proprio, do lado do servidor (docs/APPS-WEB.md). Quem publica e o dono, pelo painel:
# o DG Claw Web grava <pasta do Web>/apps-web.json. Daqui saem so os sites do Caddy (/etc/caddy/dgclaw-apps/) e a
# situacao de cada endereco (apps-web-status.json). O Web nao escreve em /etc/caddy, por isso este trabalho e separado.
#
# O apps-web.json so e mudado sob a mesma trava de pasta que o Web usa, e aqui so e regravado quando um app deixou
# de valer: assim um lado nunca apaga o que o outro acabou de gravar.

APPS_RX_HOST='^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$'

apps_web_pasta() {
    local sock
    sock="$(colab_socket)" || falha "nao consegui descobrir a pasta de dados do DG Claw Web." "confira DGCLAW_WEB_DATA em $DG_ETC/web.env."
    dirname "$sock"
}

# apps_host_valido <host>: so um nome de internet em minusculas entra num Caddyfile.
apps_host_valido() {
    local LC_ALL=C h="$1"
    [ "${#h}" -ge 4 ] && [ "${#h}" -le 253 ] && [[ "$h" =~ $APPS_RX_HOST ]]
}

# apps_instancias: JSON {slug: identidade} dos agentes de agora, na mesma conta de web/lib/instancia.js.
apps_instancias() {
    local slug inst casa id
    agentes_ler | jq -r '.agentes[] | select(.tipo != "admin") | [.slug, (.instancia // "-"), (.home_host // "-")] | @tsv' |
        while IFS=$'\t' read -r slug inst casa; do
            id=""
            if [ "$inst" != - ] && [ -n "$inst" ]; then id="i:$inst"
            elif [ "$casa" != - ] && [ -d "$casa" ]; then id="casa:$(stat -c '%u:%i' "$casa")"
            fi
            jq -n --arg s "$slug" --arg i "$id" '{($s): $i}'
        done | jq -s 'add // {}'
}

# apps_web_mudar <arquivo> <programa-jq> [args do jq...]: le, muda e grava (so se mudou) sob a trava do Web.
apps_web_mudar() {
    local arq="$1" prog="$2" antes depois
    shift 2
    trava_arquivo_pegar "$arq"
    if ! antes="$(jq -S . "$arq" 2>/dev/null)" || ! depois="$(jq -S "$@" "$prog" "$arq" 2>/dev/null)"; then
        trava_arquivo_soltar "$arq"
        falha "o arquivo dos apps ($arq) esta ilegivel; nada foi mudado." "confira o conteudo com: jq . $arq"
    fi
    if [ "$antes" != "$depois" ]; then printf '%s\n' "$depois" | escrever_arquivo "$arq" 600; fi
    trava_arquivo_soltar "$arq"
}

# Publicacao de agente que saiu (removido ou recriado) vira endereco despublicado: ele nunca volta a mostrar o painel.
# shellcheck disable=SC2016 # os $ sao do jq
APPS_JQ_DESCARTAR='
    def vale: (.instancia // "") as $i | $i != "" and $ids[.agente] == $i;
    ([.apps[] | select(vale | not) | .host]) as $fora
    | .apps = [.apps[] | select(vale)]
    | .aposentados = (((.aposentados // []) + $fora) | reduce .[] as $h ([]; if index($h) then . else . + [$h] end) | .[-200:])'

# apps_hosts <arquivo> <ativos|todos> <dominio do painel>: os enderecos validos, um por linha.
apps_hosts() {
    local arq="$1" quais="$2" dominio="$3" h
    jq -r --arg q "$quais" '[.apps[].host] + (if $q == "todos" then (.aposentados // []) else [] end)
        | .[] | strings | select(test("[^a-z0-9.-]") | not)' "$arq" | awk '!visto[$0]++' |
        while IFS= read -r h; do
            if apps_host_valido "$h" && [ "$h" != "$dominio" ]; then printf '%s\n' "$h"; fi
        done
}

# apps_caddy_gerar <porta> <tunel|publico> <host...>
apps_caddy_gerar() {
    local porta="$1" modo="$2" h
    shift 2
    printf '# DG Claw: enderecos dos apps publicados. Gerado por "dgclaw app sincronizar"; o que for escrito aqui se perde.\n'
    for h in "$@"; do caddy_bloco_site "$h" "$modo" "$porta"; done
}

# apps_caddy_aplicar <porta> <host...>: grava os sites, garante o import, valida e recarrega. Se o Caddy recusar,
# volta o que havia. Preenche APPS_ERRO com o motivo quando nao der certo.
APPS_ERRO=""
apps_caddy_aplicar() {
    local porta="$1" modo=publico pasta="$R$CADDY_PASTA_APPS" cf="$R/etc/caddy/Caddyfile" alvo novo copia_alvo="" copia_cf="" saida
    shift
    APPS_ERRO=""
    alvo="$pasta/apps.caddy"
    if [ $# -eq 0 ] && [ ! -f "$alvo" ]; then return 0; fi
    if [ ! -f "$cf" ] || ! command -v caddy >/dev/null 2>&1; then
        APPS_ERRO="nao achei o Caddy neste servidor (${cf#"$R"}). Rode o install.sh de novo."
        return 1
    fi
    if modo_tunel; then modo=tunel; fi
    if [ "$ENSAIO" = 1 ]; then info "[ensaio] gravaria ${alvo#"$R"} com: $*"; return 0; fi

    novo="$(apps_caddy_gerar "$porta" "$modo" "$@")"
    if [ -f "$alvo" ] && [ "$novo" = "$(cat "$alvo")" ] && grep -qxF -- "$CADDY_IMPORT_APPS" "$cf" &&
        [ ! -f "$pasta/.falhou" ]; then
        return 0
    fi
    mkdir -p "$pasta"
    if [ -f "$alvo" ]; then copia_alvo="$(mktemp)"; cp -p "$alvo" "$copia_alvo"; fi
    printf '%s\n' "$novo" | escrever_arquivo "$alvo" 644
    if ! grep -qxF -- "$CADDY_IMPORT_APPS" "$cf"; then
        copia_cf="$(mktemp)"
        cp -p "$cf" "$copia_cf"
        printf '\n# apps publicados pelos agentes (dgclaw app)\n%s\n' "$CADDY_IMPORT_APPS" >>"$cf"
    fi
    if ! saida="$(caddy validate --config "$cf" --adapter caddyfile 2>&1)"; then
        if [ -n "$copia_alvo" ]; then cp -p "$copia_alvo" "$alvo"; else rm -f "$alvo"; fi
        if [ -n "$copia_cf" ]; then cp -p "$copia_cf" "$cf"; fi
        APPS_ERRO="o Caddy recusou a configuracao e nada foi mudado: $(tail -n 3 <<<"$saida" | tr '\n' ' ')"
        : >"$pasta/.falhou"
    elif [ "$(systemctl is-active caddy 2>/dev/null)" != active ]; then
        APPS_ERRO="o Caddy esta parado. Veja o motivo com: journalctl -u caddy -n 30"
        : >"$pasta/.falhou"
    elif ! saida="$(systemctl reload caddy 2>&1)"; then
        APPS_ERRO="o Caddy nao recarregou: $(tail -n 3 <<<"$saida" | tr '\n' ' '). Veja: journalctl -u caddy -n 30"
        : >"$pasta/.falhou"
    else
        rm -f "$pasta/.falhou"
    fi
    if [ -n "$copia_alvo" ]; then rm -f "$copia_alvo"; fi
    if [ -n "$copia_cf" ]; then rm -f "$copia_cf"; fi
    [ -z "$APPS_ERRO" ]
}

# app_sincronizar [dominio do painel]: o argumento vale quando o dominio esta sendo trocado.
# shellcheck disable=SC2120
app_sincronizar() {
    local pasta arq dominio porta ids h ip="" estado msg hosts=() saida='{}'
    exigir_ferramentas jq
    carregar_env_dgclaw
    pasta="$(apps_web_pasta)"
    arq="$pasta/apps-web.json"
    dominio="${1:-${DGCLAW_DOMINIO:-}}"
    porta="$(porta_painel_efetiva)"
    if [ ! -f "$arq" ]; then
        # Nada publicado nunca: nao ha o que configurar.
        if ! modo_proxy_existente; then apps_caddy_aplicar "$porta" || falha "$APPS_ERRO" "corrija e rode: dgclaw app sincronizar"; fi
        return 0
    fi
    # Sem a lista de agentes, todos os apps pareceriam orfaos.
    jq -es 'length == 1 and (.[0].agentes | type == "array")' "$DG_AGENTES_JSON" >/dev/null 2>&1 ||
        falha "nao consegui ler a lista de agentes ($DG_AGENTES_JSON); nada foi mudado." "confira o arquivo e rode de novo: dgclaw app sincronizar"
    ids="$(apps_instancias)"
    apps_web_mudar "$arq" "$APPS_JQ_DESCARTAR" --argjson ids "$ids"
    while IFS= read -r h; do hosts+=("$h"); done < <(apps_hosts "$arq" todos "$dominio")

    estado=ativo msg=""
    if modo_proxy_existente; then
        estado=proxy_externo
    elif ! apps_caddy_aplicar "$porta" ${hosts[@]+"${hosts[@]}"}; then
        estado=erro msg="$APPS_ERRO"
    elif [ ${#hosts[@]} -gt 0 ] && ! modo_tunel && command -v dig >/dev/null 2>&1; then
        ip="$(ip_publico)" || ip=""
    fi
    for h in ${hosts[@]+"${hosts[@]}"}; do
        local e="$estado" m="$msg"
        if [ "$e" = proxy_externo ]; then
            m="O HTTPS fica com o seu proxy. Acrescente este endereco nele:
$(trecho_proxy_nginx "$h" "$porta")"
        elif [ "$e" = ativo ] && modo_tunel; then
            m="Atras de tunel: crie tambem o endereco $h no tunel, apontando para o mesmo destino do painel (Origin Server Name igual a $h)."
        elif [ "$e" = ativo ] && [ -n "$ip" ] && ! dns_publico_aponta "$h" "$ip"; then
            e=aguardando_dns
            m="Crie no seu DNS um registro tipo A para $h com o valor $ip. O certificado sai sozinho quando o registro propagar."
        fi
        saida="$(jq --arg h "$h" --arg e "$e" --arg m "$m" '.[$h] = {estado: $e, mensagem: $m}' <<<"$saida")"
    done
    if [ "$ENSAIO" = 1 ]; then info "[ensaio] gravaria a situacao dos enderecos em $pasta/apps-web-status.json"; return 0; fi
    jq -n --argjson h "$saida" '{versao: 1, hosts: $h}' | escrever_arquivo "$pasta/apps-web-status.json" 600
    [ "$estado" != erro ] || falha "$msg" "corrija e rode: dgclaw app sincronizar"
}

# app_sincronizar_quieto [dominio]: para quem so precisa dos sites em dia no meio de outra tarefa. Falha aqui nao
# para a tarefa; o motivo aparece.
app_sincronizar_quieto() {
    ( com_trava app_sincronizar "$@" ) || aviso "nao consegui atualizar os enderecos dos apps; rode: sudo dgclaw app sincronizar"
}

app_listar() {
    local arq pasta n
    exigir_ferramentas jq
    pasta="$(apps_web_pasta)"
    arq="$pasta/apps-web.json"
    n=0
    [ -f "$arq" ] && n="$(jq '.apps | length' "$arq")"
    if [ "$n" = 0 ]; then info "nenhum app publicado. Publique pelo painel, na aba Apps do agente."; return 0; fi
    printf '%-40s %-12s %-16s %-6s %s\n' ENDERECO AGENTE APP PORTA SITUACAO
    jq -r --slurpfile s <(cat "$pasta/apps-web-status.json" 2>/dev/null || printf '{}') \
        '.apps[] | [.host, .agente, .key, (.porta | tostring), ($s[0].hosts[.host].estado // "-")] | @tsv' "$arq" |
        while IFS=$'\t' read -r h ag chave porta est; do printf '%-40s %-12s %-16s %-6s %s\n' "$h" "$ag" "$chave" "$porta" "$est"; done
}

app_remover() {
    local host="$1" pasta arq
    exigir_ferramentas jq
    apps_host_valido "$host" || falha "'$host' nao parece um endereco." "veja os publicados com: dgclaw app listar"
    pasta="$(apps_web_pasta)"
    arq="$pasta/apps-web.json"
    jq -e --arg h "$host" 'any(.apps[]; .host == $h)' "$arq" >/dev/null 2>&1 ||
        falha "nao ha app publicado em $host." "veja os publicados com: dgclaw app listar"
    # shellcheck disable=SC2016 # os $ sao do jq
    apps_web_mudar "$arq" '.apps = [.apps[] | select(.host != $h)]
        | .aposentados = (((.aposentados // []) - [$h] + [$h]) | .[-200:])' --arg h "$host"
    ok "$host despublicado"
    # shellcheck disable=SC2119
    app_sincronizar
}

# apps_web_desfazer: antes de `atualizar --voltar` para uma versao sem apps com tela propria. O Web antigo nao
# separa enderecos (o do app mostraria o login do painel) e o instalador antigo trataria a linha import como
# personalizacao sua. Tira so o que o DG Claw criou; a lista de publicacoes fica para quando atualizar de novo.
apps_web_desfazer() {
    local cf="$R/etc/caddy/Caddyfile" alvo="$R$CADDY_PASTA_APPS/apps.caddy" tmp
    systemctl disable --now dgclaw-apps.path >/dev/null 2>&1 || true
    if [ ! -f "$alvo" ] && ! grep -qxF -- "$CADDY_IMPORT_APPS" "$cf" 2>/dev/null; then return 0; fi
    rm -f "$alvo" "$R$CADDY_PASTA_APPS/.falhou"
    if [ -f "$cf" ]; then
        tmp="$(mktemp)"
        awk -v imp="$CADDY_IMPORT_APPS" '$0 != imp && $0 != "# apps publicados pelos agentes (dgclaw app)"' "$cf" >"$tmp"
        # cat por cima: modo e dono do Caddyfile continuam os mesmos.
        cat "$tmp" >"$cf"
        rm -f "$tmp"
    fi
    systemctl reload caddy >/dev/null 2>&1 ||
        aviso "nao consegui recarregar o Caddy depois de tirar os enderecos dos apps; rode: sudo systemctl reload caddy"
    info "os enderecos dos apps publicados foram desligados, porque a versao antiga nao os conhece."
}

app_main() {
    case "${1:-listar}" in
        listar) app_listar ;;
        remover) [ $# -eq 2 ] || falha "faltou dizer o endereco." "use: dgclaw app remover <endereco>"; com_trava app_remover "$2" ;;
        sincronizar) com_trava app_sincronizar ;;
        *) falha "o subcomando 'app $1' nao existe." "use: dgclaw app [listar], dgclaw app remover <endereco> ou dgclaw app sincronizar" ;;
    esac
}

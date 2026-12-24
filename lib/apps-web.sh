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

# Publicacao de agente que saiu (removido ou recriado) deixa de valer. O endereco continua no historico.
# shellcheck disable=SC2016 # os $ sao do jq
APPS_JQ_DESCARTAR='
    def vale: (.instancia // "") as $i | $i != "" and $ids[.agente] == $i;
    .apps = [.apps[] | select(vale)]'

# apps_historico_juntar <pasta>: poe em apps-web-hosts.json (todo endereco ja usado, nunca cortado) os dos apps de
# agora. Historico perdido se reconstroi da lista de apps e da situacao (o que so a situacao conhece entra sem dono, e
# ninguem o reaproveita). Mesma trava do Web. Devolve 1, sem gravar, quando o historico esta ilegivel.
apps_historico_juntar() {
    local arq="$1/apps-web.json" hist="$1/apps-web-hosts.json" sit="$1/apps-web-status.json" atual='{"versao":1,"hosts":[]}' novo apps='{"apps":[]}' antigos
    [ -f "$arq" ] || [ -f "$sit" ] || return 0
    trava_arquivo_pegar "$arq"
    if [ -f "$hist" ] && ! atual="$(jq -ce 'select(.hosts | type == "array")' "$hist" 2>/dev/null)"; then
        trava_arquivo_soltar "$arq"
        aviso "o historico dos enderecos dos apps ($hist) esta ilegivel; nao mexi nele. Confira com: jq . $hist"
        return 1
    fi
    # shellcheck disable=SC2016 # os $ sao do jq
    if [ -f "$arq" ] && ! apps="$(jq -ce 'select(.apps | type == "array")' "$arq" 2>/dev/null)"; then
        trava_arquivo_soltar "$arq"
        falha "o arquivo dos apps ($arq) esta ilegivel; nada foi mudado." "confira o conteudo com: jq . $arq"
    fi
    antigos="$(jq -c '.hosts // {} | keys' "$sit" 2>/dev/null)" || antigos='[]'
    novo="$(jq -n --argjson h "$atual" --argjson a "$apps" --argjson s "${antigos:-[]}" '
        def nome: type == "string" and (test("[^a-z0-9.-]") | not);
        [$a.apps[] | select(.host | nome) | {host, agente, instancia, key}] as $agora
        | [$s[] | select(nome) | {host: .}] as $velhos
        | {versao: 1, hosts: (reduce ($agora + $velhos)[] as $x ($h.hosts; if any(.[]; .host == $x.host) then . else . + [$x] end))}')"
    if [ "$(jq -S . <<<"$novo")" != "$(jq -S . <<<"$atual")" ]; then printf '%s\n' "$novo" | escrever_arquivo "$hist" 600; fi
    trava_arquivo_soltar "$arq"
}

# apps_hosts <pasta> <dominio do painel>: todo endereco que algum app ja usou (historico, lista de apps e situacao),
# um por linha. Devolve 1 quando o historico esta ilegivel (a lista sai assim mesmo, com o que os outros dois dizem).
apps_hosts() {
    local pasta="$1" dominio="$2" h rc=0
    if [ -f "$pasta/apps-web-hosts.json" ] && ! jq -e '.hosts | type == "array"' "$pasta/apps-web-hosts.json" >/dev/null 2>&1; then rc=1; fi
    while IFS= read -r h; do
        if apps_host_valido "$h" && [ "$h" != "$dominio" ]; then printf '%s\n' "$h"; fi
    done < <({
        jq -r '.hosts[]?.host | strings | select(test("[^a-z0-9.-]") | not)' "$pasta/apps-web-hosts.json" 2>/dev/null || true
        jq -r '.apps[]?.host | strings | select(test("[^a-z0-9.-]") | not)' "$pasta/apps-web.json" 2>/dev/null || true
        jq -r '.hosts // {} | keys[] | select(test("[^a-z0-9.-]") | not)' "$pasta/apps-web-status.json" 2>/dev/null || true
    } | awk '!visto[$0]++')
    return "$rc"
}

# apps_reservar_dominios <novo> <antigo>: antes de trocar o dominio, os dois passam a nao servir para app
# (apps-web-dominios.json, a mesma lista em que o Web anota o endereco de cada login). Na mesma trava da publicacao, e
# conferindo o historico de novo: um app publicado neste meio tempo nao vira o endereco do painel.
apps_reservar_dominios() {
    local novo="$1" antigo="$2" pasta arq atual='{"versao":1,"dominios":[]}' lista nova
    pasta="$(apps_web_pasta)"
    # Sem a pasta do Web nunca houve app.
    [ -d "$pasta" ] || return 0
    arq="$pasta/apps-web-dominios.json"
    trava_arquivo_pegar "$pasta/apps-web.json"
    lista="$(apps_hosts "$pasta" "")" || lista="$novo"
    if grep -qxF -- "$novo" <<<"$lista"; then
        trava_arquivo_soltar "$pasta/apps-web.json"
        falha "o endereco $novo acabou de ser usado por um app (ou o historico ficou ilegivel); o dominio nao foi trocado." "escolha outro nome e rode de novo."
    fi
    if [ -f "$arq" ] && ! atual="$(jq -ce 'select(.dominios | type == "array")' "$arq" 2>/dev/null)"; then
        trava_arquivo_soltar "$pasta/apps-web.json"
        falha "o arquivo dos enderecos do painel ($arq) esta ilegivel; o dominio nao foi trocado." "confira o conteudo com: jq . $arq"
    fi
    nova="$(jq --arg a "$antigo" --arg n "$novo" '.dominios |= (reduce ($a, $n | select(. != "")) as $d (.; if index($d) then . else . + [$d] end))' <<<"$atual")"
    if [ "$(jq -S . <<<"$nova")" != "$(jq -S . <<<"$atual")" ]; then printf '%s\n' "$nova" | escrever_arquivo "$arq" 600; fi
    trava_arquivo_soltar "$pasta/apps-web.json"
}

# apps_endereco_livre <nome>: o painel nao pode passar a atender num endereco que ja foi de um app.
apps_endereco_livre() {
    local novo="$1" pasta lista
    exigir_ferramentas jq
    pasta="$(apps_web_pasta)"
    lista="$(apps_hosts "$pasta" "")" ||
        falha "o historico dos enderecos dos apps ($pasta/apps-web-hosts.json) esta ilegivel; nada foi mudado." "restaure o arquivo de um backup, ou confira com: jq . $pasta/apps-web-hosts.json"
    if grep -qxF -- "$novo" <<<"$lista"; then
        falha "o endereco $novo ja foi usado por um app publicado, entao nao pode virar o endereco do painel. Nada foi mudado." \
            "escolha outro nome. Uma aba antiga daquele app, aberta no navegador, passaria a alcancar o painel."
    fi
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
    if [ $# -eq 0 ] && [ ! -f "$alvo" ] && [ ! -f "$pasta/.pendente" ]; then return 0; fi
    if [ ! -f "$cf" ] || ! command -v caddy >/dev/null 2>&1; then
        APPS_ERRO="nao achei o Caddy neste servidor (${cf#"$R"}). Rode o install.sh de novo."
        return 1
    fi
    if modo_tunel; then modo=tunel; fi
    if [ "$ENSAIO" = 1 ]; then info "[ensaio] gravaria ${alvo#"$R"} com: $*"; return 0; fi

    novo="$(apps_caddy_gerar "$porta" "$modo" "$@")"
    if [ -f "$alvo" ] && [ "$novo" = "$(cat "$alvo")" ] && grep -qxF -- "$CADDY_IMPORT_APPS" "$cf" &&
        [ ! -f "$pasta/.pendente" ]; then
        [ "$(systemctl is-active caddy 2>/dev/null)" = active ] && return 0
        APPS_ERRO="o Caddy esta parado. Veja o motivo com: journalctl -u caddy -n 30"
        : >"$pasta/.pendente"
        return 1
    fi
    mkdir -p "$pasta"
    # Marca antes da primeira escrita: se o processo morrer antes do reload, a proxima vez recarrega.
    : >"$pasta/.pendente"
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
    elif [ "$(systemctl is-active caddy 2>/dev/null)" != active ]; then
        APPS_ERRO="o Caddy esta parado. Veja o motivo com: journalctl -u caddy -n 30"
    elif ! saida="$(systemctl reload caddy 2>&1)"; then
        APPS_ERRO="o Caddy nao recarregou: $(tail -n 3 <<<"$saida" | tr '\n' ' '). Veja: journalctl -u caddy -n 30"
    else
        rm -f "$pasta/.pendente"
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
    if [ ! -f "$arq" ] && [ ! -f "$pasta/apps-web-hosts.json" ] && [ ! -f "$pasta/apps-web-status.json" ]; then
        # Nada publicado nunca: nao ha o que configurar.
        if ! modo_proxy_existente; then apps_caddy_aplicar "$porta" || falha "$APPS_ERRO" "corrija e rode: dgclaw app sincronizar"; fi
        return 0
    fi
    if [ -f "$arq" ]; then
        # Sem a lista de agentes, todos os apps pareceriam orfaos.
        jq -es 'length == 1 and (.[0].agentes | type == "array")' "$DG_AGENTES_JSON" >/dev/null 2>&1 ||
            falha "nao consegui ler a lista de agentes ($DG_AGENTES_JSON); nada foi mudado." "confira o arquivo e rode de novo: dgclaw app sincronizar"
        ids="$(apps_instancias)"
    fi
    # Antes de tirar orfao e de regravar a situacao. Com o historico ilegivel nada sai da lista: o endereco se perderia.
    if apps_historico_juntar "$pasta" && [ -f "$arq" ]; then apps_web_mudar "$arq" "$APPS_JQ_DESCARTAR" --argjson ids "$ids"; fi
    # Endereco ja usado continua com site, para o Web responder "despublicado" nele.
    while IFS= read -r h; do hosts+=("$h"); done < <(apps_hosts "$pasta" "$dominio")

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
$(trecho_proxy_nginx "$h" "$porta" app)"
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
    apps_historico_juntar "$pasta" ||
        falha "sem o historico dos enderecos eu poderia esquecer $host; nada foi mudado." "conserte $pasta/apps-web-hosts.json e rode de novo."
    # shellcheck disable=SC2016 # os $ sao do jq
    apps_web_mudar "$arq" '.apps = [.apps[] | select(.host != $h)]' --arg h "$host"
    ok "$host despublicado"
    # shellcheck disable=SC2119
    app_sincronizar
}

# apps_web_sites_do_proxy: no modo proxy existente, os enderecos de app que a pessoa pos no proxy dela. O DG Claw
# nao mexe la, entao a volta para uma versao sem apps com tela propria depende de ela tirar.
apps_web_sites_do_proxy() {
    local pasta lista rc=0
    carregar_env_dgclaw
    modo_proxy_existente || return 0
    pasta="$(apps_web_pasta)"
    lista="$(apps_hosts "$pasta" "${DGCLAW_DOMINIO:-}")" || rc=1
    if [ -n "$lista" ]; then tr '\n' ' ' <<<"$lista"; fi
    if [ "$rc" -ne 0 ]; then printf '(o historico %s esta ilegivel: confira no proxy todos os sites de apps)' "$pasta/apps-web-hosts.json"; fi
}

# apps_web_desfazer: antes de `atualizar --voltar` trocar o codigo para uma versao sem apps com tela propria. O Web
# antigo nao separa enderecos (o do app mostraria o login do painel) e o instalador antigo trataria a linha import
# como personalizacao sua. Tira so o que o DG Claw criou e so devolve 0 com o Caddy recarregado sem os enderecos.
apps_web_desfazer() {
    if [ "$ENSAIO" = 1 ]; then info "[ensaio] desligaria os enderecos dos apps no Caddy antes de voltar o codigo"; return 0; fi
    # Sem observador e sem sincronizacao em curso, nada regrava os sites depois.
    systemctl disable --now dgclaw-apps.path >/dev/null 2>&1 || true
    systemctl stop dgclaw-apps.service >/dev/null 2>&1 || true
    if ! com_trava _apps_web_desligar; then
        systemctl enable --now dgclaw-apps.path >/dev/null 2>&1 || true
        return 1
    fi
}

_apps_web_desligar() {
    local cf="$R/etc/caddy/Caddyfile" alvo="$R$CADDY_PASTA_APPS/apps.caddy" copia estado saida=""
    if [ ! -f "$alvo" ] && ! grep -qxF -- "$CADDY_IMPORT_APPS" "$cf" 2>/dev/null; then return 0; fi
    copia="$(mktemp -d)"
    if [ -f "$alvo" ]; then cp -p "$alvo" "$copia/apps.caddy"; fi
    if [ -f "$cf" ]; then
        cp -p "$cf" "$copia/Caddyfile"
        # cat por cima: modo e dono do Caddyfile continuam os mesmos.
        awk -v imp="$CADDY_IMPORT_APPS" '$0 != imp && $0 != "# apps publicados pelos agentes (dgclaw app)"' "$copia/Caddyfile" >"$cf"
    fi
    rm -f "$alvo"
    # Parado, o Caddy nao serve nada e le os arquivos novos quando subir.
    estado="$(systemctl is-active caddy 2>/dev/null)" || true
    if [ "$estado" != inactive ] && [ "$estado" != failed ] &&
        ! { saida="$(caddy validate --config "$cf" --adapter caddyfile 2>&1)" && saida="$(systemctl reload caddy 2>&1)"; }; then
        if [ -f "$copia/apps.caddy" ]; then cp -p "$copia/apps.caddy" "$alvo"; fi
        if [ -f "$copia/Caddyfile" ]; then cat "$copia/Caddyfile" >"$cf"; fi
        rm -rf "$copia"
        falha "o Caddy nao aceitou tirar os enderecos dos apps: $(tail -n 3 <<<"$saida" | tr '\n' ' ')" \
            "veja o motivo com: journalctl -u caddy -n 30, corrija e repita o comando."
    fi
    rm -rf "$copia"
    rm -f "$R$CADDY_PASTA_APPS/.pendente"
    info "os enderecos dos apps publicados foram desligados, porque a versao antiga nao os conhece."
}

app_main() {
    case "${1:-listar}" in
        listar) app_listar ;;
        remover) [ $# -eq 2 ] || falha "faltou dizer o endereco." "use: dgclaw app remover <endereco>"; com_trava app_remover "$2" ;;
        sincronizar) com_trava app_sincronizar ;;
        pasta) apps_web_pasta; printf '\n' ;; # interno: o instalador vigia a mesma pasta que a CLI le
        *) falha "o subcomando 'app $1' nao existe." "use: dgclaw app [listar], dgclaw app remover <endereco> ou dgclaw app sincronizar" ;;
    esac
}

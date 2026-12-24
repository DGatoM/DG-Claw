# shellcheck shell=bash
# Apps dos agentes com endereco proprio, do lado do servidor (docs/APPS-WEB.md). Quem publica e o dono, pelo painel:
# o DG Claw Web grava <pasta do Web>/apps-web.json. Daqui saem so os sites do Caddy (/etc/caddy/dgclaw-apps/), que
# apontam para a porta dos apps do Web (DGCLAW_PORTA_APPS), e a situacao de cada endereco (apps-web-status.json). O Web nao escreve em /etc/caddy, por isso este trabalho e separado.
#
# O apps-web.json so e mudado sob a mesma trava de pasta que o Web usa, e aqui so e regravado quando um app deixou
# de valer: assim um lado nunca apaga o que o outro acabou de gravar.

APPS_RX_HOST='^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$'
# Gravada pelo Web enquanto ele nao consegue escutar na porta dos apps (web/lib/apps-web.js).
APPS_MARCA_PORTA=apps-web-porta-fechada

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
    # Vazio vira "-" (como ausente, igual ao Web): campo vazio some no read, porque tabuladores seguidos se juntam.
    agentes_ler | jq -r 'def v: if . == null or . == "" then "-" else . end;
        .agentes[] | select(.tipo != "admin") | [.slug, (.instancia | v), (.home_host | v)] | @tsv' |
        while IFS=$'\t' read -r slug inst casa; do
            id="?" # agente existe, mas a identidade nao pode ser lida agora (casa desmontada, por exemplo)
            if [ "$inst" != - ] && [ -n "$inst" ]; then id="i:$inst"
            elif [ "$casa" != - ] && [ -d "$casa" ]; then id="casa:$(stat -c '%u:%i' "$casa")"
            fi
            jq -n --arg s "$slug" --arg i "$id" '{($s): $i}' || return 1
        done | jq -s 'add // {}'
}

# apps_web_mudar <arquivo> <programa-jq> [args do jq...]: le, muda e grava (so se mudou) sob a trava do Web.
apps_web_mudar() {
    local arq="$1" prog="$2" antes depois rc=0
    shift 2
    trava_arquivo_pegar "$arq"
    if ! antes="$(jq -S . "$arq" 2>/dev/null)" || ! depois="$(jq -S "$@" "$prog" "$arq" 2>/dev/null)"; then
        trava_arquivo_soltar "$arq"
        falha "o arquivo dos apps ($arq) esta ilegivel; nada foi mudado." "confira o conteudo com: jq . $arq"
    fi
    # Quem chama pode estar num `||`, sem set -e: a falha de escrita e guardada ate a trava ser solta.
    if [ "$antes" != "$depois" ]; then printf '%s\n' "$depois" | escrever_arquivo "$arq" 600 || rc=1; fi
    trava_arquivo_soltar "$arq"
    [ "$rc" = 0 ] || falha "nao consegui gravar o arquivo dos apps ($arq); nada foi mudado." "confira o disco e as permissoes e rode de novo: dgclaw app sincronizar"
}

# Publicacao de agente que saiu (removido ou recriado) deixa de valer. So a identidade gravada no registro ("i:")
# prova recriacao: sem ela, a publicacao fica guardada e o endereco so e suspenso.
# shellcheck disable=SC2016 # os $ sao do jq
APPS_JQ_DESCARTAR='
    def fica: $ids[.agente] as $a | $a != null and (($a | startswith("i:") | not) or $a == .instancia);
    .apps = [.apps[] | select(fica)]'

# apps_hosts <pasta> <dominio do painel> <identidades>: os enderecos que podem atender agora, um por linha.
apps_hosts() {
    local h
    while IFS= read -r h; do
        if apps_host_valido "$h" && [ "$h" != "$2" ]; then printf '%s\n' "$h"; fi
    done < <(jq -r --argjson ids "$3" '.apps[]? | select($ids[.agente] == .instancia) | .host | strings | select(test("[^a-z0-9.-]") | not)' "$1/apps-web.json" 2>/dev/null)
}

# apps_endereco_livre <nome>: o painel nao pode passar a atender no endereco de um app publicado.
apps_endereco_livre() {
    local pasta
    exigir_ferramentas jq
    pasta="$(apps_web_pasta)"
    [ -f "$pasta/apps-web.json" ] || return 0
    jq -e '.apps | type == "array"' "$pasta/apps-web.json" >/dev/null 2>&1 ||
        falha "o arquivo dos apps ($pasta/apps-web.json) esta ilegivel; nada foi mudado." "confira o conteudo com: jq . $pasta/apps-web.json"
    if jq -e --arg h "$1" 'any(.apps[]; .host == $h)' "$pasta/apps-web.json" >/dev/null 2>&1; then
        falha "o endereco $1 e de um app publicado, entao nao pode virar o endereco do painel. Nada foi mudado." \
            "escolha outro nome, ou despublique antes com: sudo dgclaw app remover $1"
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
    # Quem chama esta dentro de um `if`, onde o set -e nao vale: cada escrita e conferida.
    local sem_gravar="nao consegui gravar os sites dos apps (${alvo#"$R"} ou ${cf#"$R"}). Confira o disco e as permissoes."
    # Marca antes da primeira escrita: se o processo morrer antes do reload, a proxima vez recarrega.
    if ! { mkdir -p "$pasta" && : >"$pasta/.pendente"; }; then APPS_ERRO="$sem_gravar"; return 1; fi
    if [ -f "$alvo" ]; then
        if ! { copia_alvo="$(mktemp)" && cp -p "$alvo" "$copia_alvo"; }; then APPS_ERRO="$sem_gravar"; return 1; fi
    fi
    printf '%s\n' "$novo" | escrever_arquivo "$alvo" 644 || APPS_ERRO="$sem_gravar"
    if [ -z "$APPS_ERRO" ] && ! grep -qxF -- "$CADDY_IMPORT_APPS" "$cf"; then
        if ! { copia_cf="$(mktemp)" && cp -p "$cf" "$copia_cf"; }; then
            APPS_ERRO="$sem_gravar" copia_cf=""
        elif ! printf '\n# apps publicados pelos agentes (dgclaw app)\n%s\n' "$CADDY_IMPORT_APPS" >>"$cf"; then
            APPS_ERRO="$sem_gravar"
        fi
    fi
    if [ -z "$APPS_ERRO" ] && ! saida="$(caddy validate --config "$cf" --adapter caddyfile 2>&1)"; then
        APPS_ERRO="o Caddy recusou a configuracao e nada foi mudado: $(tail -n 3 <<<"$saida" | tr '\n' ' ')"
    fi
    if [ -n "$APPS_ERRO" ]; then
        if [ -n "$copia_alvo" ]; then cp -p "$copia_alvo" "$alvo"; else rm -f "$alvo"; fi
        if [ -n "$copia_cf" ]; then cp -p "$copia_cf" "$cf"; fi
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

# apps_porta_nossa <porta>: quem escuta na porta dos apps e o DG Claw Web? Um site apontado para outro programa
# entregaria o visitante a ele, sem a entrada do DG Claw. Tenta algumas vezes: o Web pode estar subindo.
apps_porta_nossa() {
    local i cab
    for i in 1 2 3 4 5; do
        if cab="$(curl -sS -D - -o /dev/null --noproxy '*' --max-time 3 -H 'Host: dgclaw-conferencia.invalid' "http://127.0.0.1:$1/" 2>/dev/null)" &&
            grep -qi '^x-dgclaw-apps: 1' <<<"$cab"; then return 0; fi
        [ "$i" = 5 ] || sleep 1
    done
    return 1
}

# app_sincronizar [dominio do painel]: o argumento vale quando o dominio esta sendo trocado.
# shellcheck disable=SC2120
app_sincronizar() {
    local pasta arq dominio porta ids h ip="" estado msg saida linhas conferidos="" hosts=()
    exigir_ferramentas jq
    carregar_env_dgclaw
    pasta="$(apps_web_pasta)"
    arq="$pasta/apps-web.json"
    dominio="${1:-${DGCLAW_DOMINIO:-}}"
    porta="$(porta_apps_efetiva)"
    if [ ! -f "$arq" ]; then
        # Nada publicado: so nao pode sobrar site de antes.
        if ! modo_proxy_existente; then apps_caddy_aplicar "$porta" || falha "$APPS_ERRO" "corrija e rode: dgclaw app sincronizar"; fi
        return 0
    fi
    estado=ativo msg=""
    if [ "$ENSAIO" != 1 ] && [ -e "$pasta/$APPS_MARCA_PORTA" ]; then
        # Antes de ler os cadastros: tirar os sites nao pode depender deles, e nenhum e mudado aqui.
        while IFS= read -r h; do hosts+=("$h"); done < <(jq -r '.apps[]?.host | strings | select(test("[^a-z0-9.-]") | not)' "$arq" 2>/dev/null)
        estado=erro
        msg="O DG Claw Web nao conseguiu abrir a porta dos apps. Veja o motivo com: journalctl -u dgclaw-web -n 30 (se outro programa a ocupa: ss -ltnp). Depois de resolver, rode: sudo systemctl restart dgclaw-web"
        if modo_proxy_existente; then msg="$msg. Ate resolver, desligue no seu proxy os sites dos apps."
        elif apps_caddy_aplicar "$porta"; then msg="$msg. Os enderecos dos apps foram tirados do Caddy."
        else msg="$msg. E nao consegui tirar os sites do Caddy: $APPS_ERRO"
        fi
    else
        # Sem a lista de agentes, todos os apps pareceriam orfaos.
        jq -es 'length == 1 and (.[0].agentes | type == "array")' "$DG_AGENTES_JSON" >/dev/null 2>&1 ||
            falha "nao consegui ler a lista de agentes ($DG_AGENTES_JSON); nada foi mudado." "confira o arquivo e rode de novo: dgclaw app sincronizar"
        # Mapa pela metade faria publicacoes validas parecerem orfas. Quem chama pode estar num `||`, sem set -e.
        ids="$(apps_instancias)" ||
            falha "nao consegui ler todos os agentes em $DG_AGENTES_JSON; nada foi mudado." "confira o arquivo e rode de novo: dgclaw app sincronizar"
        apps_web_mudar "$arq" "$APPS_JQ_DESCARTAR" --argjson ids "$ids"
        while IFS= read -r h; do hosts+=("$h"); done < <(apps_hosts "$pasta" "$dominio" "$ids")
    fi

    if [ "$estado" = erro ]; then
        :
    elif [ ${#hosts[@]} -gt 0 ] && [ "$ENSAIO" != 1 ] && ! apps_porta_nossa "$porta"; then
        estado=erro
        msg="Quem responde em 127.0.0.1:$porta nao e o DG Claw Web (ele esta desligado ou outro programa ocupou a porta), entao nenhum endereco de app esta ligado. Veja com: ss -ltnp e journalctl -u dgclaw-web -n 30"
        if modo_proxy_existente; then msg="$msg. Ate resolver, desligue no seu proxy os sites dos apps."
        elif ! apps_caddy_aplicar "$porta"; then msg="$msg. E nao consegui tirar os sites do Caddy: $APPS_ERRO"
        fi
    elif modo_proxy_existente; then
        estado=proxy_externo
    elif ! apps_caddy_aplicar "$porta" ${hosts[@]+"${hosts[@]}"}; then
        estado=erro msg="$APPS_ERRO"
    elif [ ${#hosts[@]} -gt 0 ] && ! modo_tunel && command -v dig >/dev/null 2>&1; then
        ip="$(ip_publico)" || ip=""
    fi
    if [ "$ENSAIO" = 1 ]; then info "[ensaio] gravaria a situacao dos enderecos em $pasta/apps-web-status.json"; return 0; fi
    # Todos ao mesmo tempo: um depois do outro, com DNS lento, estouraria o tempo do servico.
    if [ -n "$ip" ]; then
        conferidos="$(mktemp -d)"
        for h in "${hosts[@]}"; do
            { if dns_publico_aponta "$h" "$ip"; then : >"$conferidos/$h"; fi; } &
        done
        wait
    fi
    # Uma linha por endereco, num arquivo: o conjunto nao cabe num argumento de comando.
    linhas="$(mktemp)"
    for h in ${hosts[@]+"${hosts[@]}"}; do
        local e="$estado" m="$msg"
        if [ "$e" = proxy_externo ]; then
            m="O HTTPS fica com o seu proxy. Acrescente este endereco nele:
$(trecho_proxy_nginx "$h" "$porta" app)"
        elif [ "$e" = ativo ] && modo_tunel; then
            m="Atras de tunel: crie tambem o endereco $h no tunel, apontando para o mesmo destino do painel (Origin Server Name igual a $h)."
        elif [ -n "$ip" ] && [ ! -e "$conferidos/$h" ]; then
            e=aguardando_dns
            m="Crie no seu DNS um registro tipo A para $h com o valor $ip. O certificado sai sozinho quando o registro propagar."
        fi
        jq -n --arg h "$h" --arg e "$e" --arg m "$m" '{($h): {estado: $e, mensagem: $m}}' >>"$linhas"
    done
    if [ -n "$conferidos" ]; then rm -rf "$conferidos"; fi
    if ! saida="$(jq -s '{versao: 1, hosts: (add // {})}' "$linhas")" || [ -z "$saida" ]; then
        rm -f "$linhas"
        falha "nao consegui montar a situacao dos enderecos; o arquivo anterior ficou como estava." "rode de novo: dgclaw app sincronizar"
    fi
    rm -f "$linhas"
    printf '%s\n' "$saida" | escrever_arquivo "$pasta/apps-web-status.json" 600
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
    apps_web_mudar "$arq" '.apps = [.apps[] | select(.host != $h)]' --arg h "$host"
    ok "$host despublicado"
    # shellcheck disable=SC2119
    app_sincronizar
}

# apps_web_desfazer: antes de `atualizar --voltar` para uma versao sem apps com tela propria. O instalador antigo
# trataria a linha import como personalizacao sua. Melhor esforco: nao para a volta, porque sem nada escutando na
# porta dos apps o endereco de um app so responde 502, e nunca o painel.
apps_web_desfazer() {
    if [ "$ENSAIO" = 1 ]; then info "[ensaio] tiraria os enderecos dos apps do Caddy antes de voltar o codigo"; return 0; fi
    systemctl disable --now dgclaw-apps.path >/dev/null 2>&1 || true
    systemctl stop dgclaw-apps.service >/dev/null 2>&1 || true
    ( com_trava _apps_web_desligar ) || aviso "nao consegui tirar os enderecos dos apps do Caddy; eles passam a responder erro 502."
}

_apps_web_desligar() {
    local cf="$R/etc/caddy/Caddyfile" alvo="$R$CADDY_PASTA_APPS/apps.caddy" resto real tmp=""
    if [ ! -f "$alvo" ] && ! grep -qxF -- "$CADDY_IMPORT_APPS" "$cf" 2>/dev/null; then return 0; fi
    if [ -f "$cf" ]; then
        # Temporario ao lado e renomeado: falha no meio nunca deixa o Caddyfile (e o painel) pela metade.
        # O cp -p leva dono e modo; o readlink mantem o atalho de quem usa um.
        real="$(readlink -f "$cf")"
        if ! { resto="$(awk -v imp="$CADDY_IMPORT_APPS" '$0 != imp && $0 != "# apps publicados pelos agentes (dgclaw app)"' "$real")" &&
            tmp="$(mktemp "$real.XXXXXX")" && cp -p "$real" "$tmp" && printf '%s\n' "$resto" >"$tmp" &&
            [ "$(cat "$tmp")" = "$resto" ] && mv -f "$tmp" "$real"; }; then
            if [ -n "$tmp" ]; then rm -f "$tmp"; fi
            return 1
        fi
    fi
    rm -f "$alvo" "$R$CADDY_PASTA_APPS/.pendente"
    if [ "$(systemctl is-active caddy 2>/dev/null)" = active ] && ! systemctl reload caddy >/dev/null 2>&1; then
        aviso "o Caddy nao recarregou. Veja o motivo com: journalctl -u caddy -n 30"
    fi
    info "tirei do Caddy os enderecos dos apps publicados, porque a versao antiga nao os conhece."
}

app_main() {
    case "${1:-}" in
        listar | "") app_listar ;;
        remover) [ $# -eq 2 ] || falha "faltou dizer o endereco." "use: dgclaw app remover <endereco>"; com_trava app_remover "$2" ;;
        sincronizar) com_trava app_sincronizar ;;
        pasta) apps_web_pasta; printf '\n' ;; # interno: o instalador vigia a mesma pasta que a CLI le
        *) falha "o subcomando 'app $1' nao existe." "use: dgclaw app [listar], dgclaw app remover <endereco> ou dgclaw app sincronizar" ;;
    esac
}

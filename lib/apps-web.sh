# shellcheck shell=bash
# Apps dos agentes com endereco proprio, do lado do servidor (docs/APPS-WEB.md). Quem publica e o dono, pelo painel:
# o DG Claw Web grava <pasta do Web>/apps-web.json. Daqui saem so os sites do Caddy (/etc/caddy/dgclaw-apps/), que
# apontam para o socket dos apps do Web (DG_SOCKET_APPS), e a situacao de cada endereco (apps-web-status.json). O Web nao escreve em /etc/caddy, por isso este trabalho e separado.
#
# O apps-web.json e do Web. A sincronizacao so o le: inteiro e valido, ou nenhum site fica ligado. Publicacao de agente
# removido ou recriado fica no arquivo, suspensa, ate o Web descarta-la ao publicar. A unica escrita daqui e o
# `dgclaw app remover`, sob a mesma trava de pasta do Web.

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

# apps_instancias: JSON {slug: identidade} dos agentes de agora, na mesma conta de web/lib/instancia.js. O item que o Web
# recusa (web/lib/registro.js: sem runner, sem agente_id ou com porta invalida) vale "!": o app dele fica suspenso.
apps_instancias() {
    local slug completo inst casa id
    # Vazio vira "-" (como ausente, igual ao Web): campo vazio some no read, porque tabuladores seguidos se juntam.
    agentes_ler | jq -r '
        def t: if type == "string" then gsub("^\\s+|\\s+$"; "") else "" end;
        def v: t | if . == "" then "-" else . end;
        def porta_ok: . == null or ((if type == "string" then (t | tonumber? // -1) else . end)
            | type == "number" and . == floor and . > 0 and . < 65536);
        def completo: (.runner | t | test("^https?://"; "i")) and (.agente_id | t) != "" and (.porta_painel | porta_ok);
        [.agentes[] | select((.slug | type) == "string" and (.slug | test("^[a-z0-9][a-z0-9-]{0,31}\\z")))]
        | group_by(.slug)[]
        | (map(select(completo)) | first) as $bom
        | if $bom == null then [.[0].slug, "nao", "-", "-"]
          else $bom | select((.tipo | t | if . != "" then . elif $bom.slug == "admin" then "admin" else "agente" end) != "admin")
              | [.slug, "sim", (.instancia | v), (.home_host | v)]
          end | @tsv' |
        while IFS=$'\t' read -r slug completo inst casa; do
            id="?" # agente existe, mas a identidade nao pode ser lida agora (casa desmontada, por exemplo)
            if [ "$completo" != sim ]; then id="!"
            elif [ "$inst" != - ]; then id="i:$inst"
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
    if ! jq -es "$APPS_JQ_VALIDO" "$arq" >/dev/null 2>&1; then
        trava_arquivo_soltar "$arq"
        falha "o arquivo dos apps ($arq) esta ilegivel ou tem um registro invalido; nada foi mudado." "confira o conteudo com: jq . $arq"
    fi
    if ! antes="$(jq -S . "$arq" 2>/dev/null)" || ! depois="$(jq -S "$@" "$prog" "$arq" 2>/dev/null)"; then
        trava_arquivo_soltar "$arq"
        falha "o arquivo dos apps ($arq) esta ilegivel; nada foi mudado." "confira o conteudo com: jq . $arq"
    fi
    # Quem chama pode estar num `||`, sem set -e: a falha de escrita e guardada ate a trava ser solta.
    if [ "$antes" != "$depois" ]; then printf '%s\n' "$depois" | escrever_arquivo "$arq" 600 || rc=1; fi
    trava_arquivo_soltar "$arq"
    [ "$rc" = 0 ] || falha "nao consegui gravar o arquivo dos apps ($arq); nada foi mudado." "confira o disco e as permissoes e rode de novo: dgclaw app sincronizar"
}

# O arquivo inteiro, com as mesmas regras de web/lib/apps-web.js (valida). Use com `jq -es`.
# shellcheck disable=SC2016 # os $ sao do jq
APPS_JQ_VALIDO='
    def s(rx): type == "string" and test(rx);
    def valido: type == "object"
        and (.id | s("^[0-9a-f]{12}\\z"))
        and (.agente | s("^[a-z0-9][a-z0-9-]{0,31}\\z"))
        and (.instancia | s("^(i:.+|casa:[0-9]+:[0-9]+)\\z"))
        and (.key | s("^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\\z"))
        and (.porta | type == "number" and . == floor and . >= 1024 and . <= 65535 and . != 4001
            and ((. >= 4300 and . <= 4399) or (. >= 5900 and . <= 6099) or (. >= 8300 and . <= 8399) or (. >= 9222 and . <= 9229) | not))
        and (.host | s("^(?=.{4,253}\\z)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]\\z"));
    length == 1 and (.[0] | type == "object" and (.apps | type) == "array" and all(.apps[]; valido))'

# apps_endereco_livre <nome>: o painel nao pode passar a atender no endereco de um app publicado. Publicacao orfa (agente
# removido ou recriado) nao conta. So a identidade gravada no registro ("i:") prova recriacao.
apps_endereco_livre() {
    local pasta ids
    pasta="$(apps_web_pasta)"
    [ -f "$pasta/apps-web.json" ] || return 0
    exigir_ferramentas jq
    jq -e '.apps | type == "array"' "$pasta/apps-web.json" >/dev/null 2>&1 ||
        falha "o arquivo dos apps ($pasta/apps-web.json) esta ilegivel; nada foi mudado." "confira o conteudo com: jq . $pasta/apps-web.json"
    jq -e --arg h "$1" 'any(.apps[]; .host == $h)' "$pasta/apps-web.json" >/dev/null 2>&1 || return 0
    ids="$(apps_instancias)" ||
        falha "nao consegui ler todos os agentes em $DG_AGENTES_JSON; nada foi mudado." "confira o arquivo e rode de novo."
    # shellcheck disable=SC2016 # os $ sao do jq
    if jq -e --arg h "$1" --argjson ids "$ids" \
        'any(.apps[]; .host == $h and ($ids[.agente // ""] as $a | $a != null and (($a | startswith("i:") | not) or $a == .instancia)))' \
        "$pasta/apps-web.json" >/dev/null 2>&1; then
        falha "o endereco $1 e de um app publicado, entao nao pode virar o endereco do painel. Nada foi mudado." \
            "escolha outro nome, ou despublique antes com: sudo dgclaw app remover $1"
    fi
}

# apps_caddy_gerar <tunel|publico> <host...>
apps_caddy_gerar() {
    local modo="$1" h
    shift
    printf '# DG Claw: enderecos dos apps publicados. Gerado por "dgclaw app sincronizar"; o que for escrito aqui se perde.\n'
    for h in "$@"; do caddy_bloco_site "$h" "$modo" "unix/$DG_SOCKET_APPS"; done
}

APPS_MARCA_IMPORT='# apps publicados pelos agentes (dgclaw app)'

# apps_caddy_com_import <copia>: o Caddyfile lido, com a linha dos apps no fim.
apps_caddy_com_import() { cat "$1" && printf '\n%s\n%s\n' "$APPS_MARCA_IMPORT" "$CADDY_IMPORT_APPS"; }

# apps_caddy_sem_import <copia>: tira so o bloco que o de cima acrescentou (o ultimo); o resto fica como esta.
apps_caddy_sem_import() {
    awk -v imp="$CADDY_IMPORT_APPS" -v marca="$APPS_MARCA_IMPORT" '
        { l[NR] = $0 }
        END {
            for (n = NR; n > 1; n--) if (l[n] == imp && l[n - 1] == marca) break
            ini = n - 1
            if (ini > 1 && l[ini - 1] == "") ini--
            for (i = 1; i <= NR; i++) if (n <= 1 || i < ini || i > n) print l[i]
        }' "$1"
}

# apps_caddyfile_reescrever <arquivo> <funcao>: le o Caddyfile uma vez, a funcao gera o novo a partir dessa leitura e a
# troca e atomica, so se ele ainda for o que foi lido. 0 = trocado; 1 = falha de disco; 2 = editado no meio.
apps_caddyfile_reescrever() {
    local real="$1" gerar="$2" lido tmp="" rc=1
    lido="$(mktemp)" || return 1
    # O cp -p leva dono e modo para o temporario; o conteudo e regravado em seguida.
    if cp "$real" "$lido" && tmp="$(mktemp "$real.XXXXXX")" && cp -p "$real" "$tmp" && "$gerar" "$lido" >"$tmp"; then
        if ! cmp -s "$lido" "$real"; then rc=2; elif mv -f "$tmp" "$real"; then rc=0; fi
    fi
    rm -f "$lido"
    if [ -n "$tmp" ]; then rm -f "$tmp"; fi
    return "$rc"
}

# apps_caddy_aplicar [host...]: grava os sites, garante o import, valida e recarrega. Se o Caddy recusar, os sites
# anteriores voltam e sai so a linha import que esta chamada acrescentou. Roda sob a trava dos comandos (com_trava).
# Preenche APPS_ERRO com o motivo quando nao der certo.
APPS_ERRO=""
apps_caddy_aplicar() {
    local modo=publico pasta="$R$CADDY_PASTA_APPS" cf="$R/etc/caddy/Caddyfile" alvo novo copia_alvo="" saida real="" acrescentou=0 rc=0
    APPS_ERRO=""
    alvo="$pasta/apps.caddy"
    if [ $# -eq 0 ] && [ ! -f "$alvo" ] && [ ! -f "$pasta/.pendente" ]; then return 0; fi
    if [ ! -f "$cf" ] || ! command -v caddy >/dev/null 2>&1; then
        APPS_ERRO="nao achei o Caddy neste servidor (${cf#"$R"}). Rode o install.sh de novo."
        return 1
    fi
    if modo_tunel; then modo=tunel; fi
    if [ "$ENSAIO" = 1 ]; then info "[ensaio] gravaria ${alvo#"$R"} com: $*"; return 0; fi

    novo="$(apps_caddy_gerar "$modo" "$@")"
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
        real="$(readlink -f "$cf")"
        apps_caddyfile_reescrever "$real" apps_caddy_com_import || rc=$?
        case "$rc" in
            0) acrescentou=1 ;;
            2) APPS_ERRO="o Caddyfile foi editado durante a sincronizacao e ficou como esta. Rode de novo." ;;
            *) APPS_ERRO="$sem_gravar" ;;
        esac
    fi
    if [ -z "$APPS_ERRO" ] && ! saida="$(caddy validate --config "$cf" --adapter caddyfile 2>&1)"; then
        APPS_ERRO="o Caddy recusou a configuracao e nada foi mudado: $(tail -n 3 <<<"$saida" | tr '\n' ' ')"
    fi
    if [ -n "$APPS_ERRO" ]; then
        if [ -n "$copia_alvo" ]; then cp -p "$copia_alvo" "$alvo"; else rm -f "$alvo"; fi
        if [ "$acrescentou" = 1 ]; then
            rc=0
            apps_caddyfile_reescrever "$real" apps_caddy_sem_import || rc=$?
            case "$rc" in
                0) ;;
                2) APPS_ERRO="$APPS_ERRO O Caddyfile foi editado durante a sincronizacao e ficou como esta." ;;
                *) APPS_ERRO="$APPS_ERRO Nao consegui tirar do Caddyfile a linha dos apps." ;;
            esac
        fi
    elif [ "$(systemctl is-active caddy 2>/dev/null)" != active ]; then
        APPS_ERRO="o Caddy esta parado. Veja o motivo com: journalctl -u caddy -n 30"
    elif ! saida="$(systemctl reload caddy 2>&1)"; then
        APPS_ERRO="o Caddy nao recarregou: $(tail -n 3 <<<"$saida" | tr '\n' ' '). Veja: journalctl -u caddy -n 30"
    else
        rm -f "$pasta/.pendente"
    fi
    if [ -n "$copia_alvo" ]; then rm -f "$copia_alvo"; fi
    [ -z "$APPS_ERRO" ]
}

# apps_gravar_causa <pasta> <motivo>: a causa geral que a aba Apps mostra, sem endereco nenhum.
apps_gravar_causa() {
    local json
    if ! { json="$(jq -n --arg m "$2" '{versao: 1, erro: $m, hosts: {}}')" &&
        printf '%s\n' "$json" | escrever_arquivo "$1/apps-web-status.json" 600; }; then
        aviso "nao consegui gravar a causa em $1/apps-web-status.json, entao a aba Apps nao vai mostra-la."
    fi
}

# apps_fechar <pasta> <motivo>: nao da para garantir os sites, entao todos saem e a causa vai para a aba Apps. Sai com erro.
apps_fechar() {
    local pasta="$1" msg="$2"
    if modo_proxy_existente; then msg="$msg. Ate resolver, desligue no seu proxy os sites dos apps."
    elif apps_caddy_aplicar; then msg="$msg. Os enderecos dos apps foram tirados do Caddy."
    else msg="$msg. E nao consegui tirar os sites do Caddy: $APPS_ERRO"
    fi
    apps_gravar_causa "$pasta" "$msg"
    falha "$msg" "corrija e rode: dgclaw app sincronizar"
}

# app_sincronizar [dominio do painel]: o argumento vale quando o dominio esta sendo trocado. Nunca grava o apps-web.json.
# shellcheck disable=SC2120
app_sincronizar() {
    local pasta arq dominio ids lista h ip="" estado msg saida linhas conferidos="" hosts=()
    carregar_env_dgclaw
    # Sem saber a pasta, nada se sabe dos apps: o Caddy fica como esta.
    if ! pasta="$(apps_web_pasta)" || [ -z "$pasta" ]; then
        falha "nao consegui identificar a pasta de dados do DG Claw Web; o Caddy nao foi mudado." \
            "confira DGCLAW_WEB_DATA em $DG_ETC/web.env e rode: sudo dgclaw app sincronizar"
    fi
    arq="$pasta/apps-web.json"
    exigir_ferramentas jq
    if [ ! -f "$arq" ]; then
        # Nada publicado: so nao pode sobrar site de antes, nem causa antiga na aba.
        if ! modo_proxy_existente && ! apps_caddy_aplicar; then
            apps_gravar_causa "$pasta" "$APPS_ERRO"
            falha "$APPS_ERRO" "corrija e rode: dgclaw app sincronizar"
        fi
        if [ -f "$pasta/apps-web-status.json" ]; then printf '{"versao":1,"hosts":{}}\n' | escrever_arquivo "$pasta/apps-web-status.json" 600; fi
        return 0
    fi
    jq -es "$APPS_JQ_VALIDO" "$arq" >/dev/null 2>&1 ||
        apps_fechar "$pasta" "O arquivo dos apps ($arq) esta ilegivel ou tem um registro invalido, e nao foi mudado. Confira com: jq . $arq, conserte o registro (ou apague o arquivo e publique de novo)"
    dominio="${1:-${DGCLAW_DOMINIO:-}}"
    # Sem a lista de agentes, todos os apps pareceriam orfaos.
    jq -es 'length == 1 and (.[0].agentes | type == "array")' "$DG_AGENTES_JSON" >/dev/null 2>&1 ||
        falha "nao consegui ler a lista de agentes ($DG_AGENTES_JSON); nada foi mudado." "confira o arquivo e rode de novo: dgclaw app sincronizar"
    ids="$(apps_instancias)" ||
        falha "nao consegui ler todos os agentes em $DG_AGENTES_JSON; nada foi mudado." "confira o arquivo e rode de novo: dgclaw app sincronizar"
    lista="$(jq -r --argjson ids "$ids" '.apps[] | select($ids[.agente] == .instancia) | .host' "$arq")" ||
        apps_fechar "$pasta" "Nao consegui ler o arquivo dos apps ($arq)"
    while IFS= read -r h; do
        if apps_host_valido "$h" && [ "$h" != "$dominio" ]; then hosts+=("$h"); fi
    done <<<"$lista"

    estado=ativo msg=""
    if modo_proxy_existente; then
        estado=proxy_externo
    elif ! apps_caddy_aplicar ${hosts[@]+"${hosts[@]}"}; then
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
$(trecho_proxy_nginx "$h" "unix:$DG_SOCKET_APPS:" app)
Se o seu proxy roda em Docker, monte a pasta ${DG_SOCKET_APPS%/*} dentro dele."
        elif [ "$e" = ativo ] && modo_tunel; then
            m="Atras de tunel: crie tambem o endereco $h no tunel, apontando para o mesmo destino do painel (Origin Server Name igual a $h)."
        elif [ -n "$ip" ] && [ ! -e "$conferidos/$h" ]; then
            e=aguardando_dns
            m="Crie no seu DNS um registro tipo A para $h com o valor $ip. O certificado sai sozinho quando o registro propagar."
        fi
        jq -n --arg h "$h" --arg e "$e" --arg m "$m" '{($h): {estado: $e, mensagem: $m}}' >>"$linhas"
    done
    if [ -n "$conferidos" ]; then rm -rf "$conferidos"; fi
    # A causa geral fica mesmo sem endereco nenhum (o reload que falha ao tirar o ultimo app).
    local geral=""
    [ "$estado" != erro ] || geral="$msg"
    # shellcheck disable=SC2016 # o $g e do jq
    if ! saida="$(jq -s --arg g "$geral" '{versao: 1, hosts: (add // {})} + (if $g == "" then {} else {erro: $g} end)' "$linhas")" || [ -z "$saida" ]; then
        rm -f "$linhas"
        falha "nao consegui montar a situacao dos enderecos; o arquivo anterior ficou como estava." "rode de novo: dgclaw app sincronizar"
    fi
    rm -f "$linhas"
    printf '%s\n' "$saida" | escrever_arquivo "$pasta/apps-web-status.json" 600
    [ "$estado" != erro ] || falha "$msg" "corrija e rode: dgclaw app sincronizar"
}

# app_sincronizar_quieto [dominio]: para quem so precisa dos sites em dia no meio de outra tarefa. Roda o proprio
# dgclaw em outro processo, onde o set -e vale seja qual for o contexto de quem chamou. A variavel dispensa a trava de
# restauracao, que quem chama pode estar segurando. Falha aqui nao para a tarefa; o motivo aparece.
# shellcheck disable=SC2120
app_sincronizar_quieto() {
    local args=()
    [ "$ENSAIO" != 1 ] || args=(--ensaio)
    DGCLAW_APPS_TRAVA_DE_QUEM_CHAMA=1 bash "$APP_DIR/bin/dgclaw" ${args[@]+"${args[@]}"} app sincronizar ${1:+"$1"} ||
        aviso "nao consegui atualizar os enderecos dos apps; rode: sudo dgclaw app sincronizar"
}

# apps_web_rearmar: a restauracao pode ter mudado a pasta de dados do Web, e o vigia segue a que o instalador gravou.
apps_web_rearmar() {
    local unidade="$DG_UNITS/dgclaw-apps.path" pasta novo
    if [ "$ENSAIO" = 1 ] || [ ! -f "$unidade" ]; then return 0; fi
    if ! { pasta="$(apps_web_pasta)" && pasta="${pasta#"$R"}" &&
        novo="$(awk -v d="$pasta" '
            /^PathChanged=.*\/apps-web\.json$/ { print "PathChanged=" d "/apps-web.json"; next }
            /^PathChanged=.*\/apps-web-pedido$/ { print "PathChanged=" d "/apps-web-pedido"; next }
            { print }' "$unidade")" &&
        printf '%s\n' "$novo" | escrever_arquivo "$unidade" 644 &&
        systemctl daemon-reload && systemctl restart dgclaw-apps.path; }; then
        aviso "nao consegui apontar o vigia dos apps para a pasta restaurada; rode o install.sh de novo."
    fi
}

app_listar() {
    local arq pasta n ids
    exigir_ferramentas jq
    pasta="$(apps_web_pasta)"
    arq="$pasta/apps-web.json"
    n=0
    [ -f "$arq" ] && n="$(jq '.apps | length' "$arq")"
    if [ "$n" = 0 ]; then info "nenhum app publicado. Publique pelo painel, na aba Apps do agente."; return 0; fi
    printf '%-40s %-12s %-16s %-6s %s\n' ENDERECO AGENTE APP PORTA SITUACAO
    ids="$(apps_instancias 2>/dev/null)" || ids=null
    jq -r --argjson ids "$ids" --slurpfile s <(cat "$pasta/apps-web-status.json" 2>/dev/null || printf '{}') '
        .apps[] | [.host, .agente, .key, (.porta | tostring),
            (if $ids == null then ($s[0].hosts[.host].estado // "-")
             elif $ids[.agente] == null then "suspensa: agente removido"
             elif $ids[.agente] == "!" then "suspensa: cadastro do agente incompleto"
             elif $ids[.agente] == "?" then "suspensa: identidade do agente ilegivel"
             elif $ids[.agente] != .instancia then "suspensa: agente recriado"
             else ($s[0].hosts[.host].estado // "-") end)] | @tsv' "$arq" |
        while IFS=$'\t' read -r h ag chave porta est; do printf '%-40s %-12s %-16s %-6s %s\n' "$h" "$ag" "$chave" "$porta" "$est"; done
    jq -r '.erro // empty' "$pasta/apps-web-status.json" 2>/dev/null || true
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
# trataria a linha import como personalizacao sua. Melhor esforco: nao para a volta, porque sem nada escutando no
# socket dos apps o endereco de um app so responde 502, e nunca o painel.
APPS_ANTES_PATH_LIGADO=0
APPS_ANTES_PATH_ATIVO=0
APPS_ANTES_SERVICO_LIGADO=0
apps_web_desfazer() {
    if [ "$ENSAIO" = 1 ]; then info "[ensaio] tiraria os enderecos dos apps do Caddy antes de voltar o codigo"; return 0; fi
    # O estado de agora, para apps_web_religar se a volta nao trocar o codigo.
    if systemctl is-enabled dgclaw-apps.path >/dev/null 2>&1; then APPS_ANTES_PATH_LIGADO=1; fi
    if systemctl is-active dgclaw-apps.path >/dev/null 2>&1; then APPS_ANTES_PATH_ATIVO=1; fi
    if systemctl is-enabled dgclaw-apps.service >/dev/null 2>&1; then APPS_ANTES_SERVICO_LIGADO=1; fi
    systemctl disable --now dgclaw-apps.path >/dev/null 2>&1 || true
    systemctl disable dgclaw-apps.service >/dev/null 2>&1 || true
    systemctl stop dgclaw-apps.service >/dev/null 2>&1 || true
    ( com_trava _apps_web_desligar ) || aviso "nao consegui tirar os enderecos dos apps do Caddy; eles passam a responder erro 502."
}

# apps_web_religar: o codigo nao foi trocado, entao as duas unidades voltam como estavam e os sites sao refeitos.
apps_web_religar() {
    local falhou=0
    if [ "$APPS_ANTES_SERVICO_LIGADO" = 1 ]; then systemctl enable dgclaw-apps.service >/dev/null 2>&1 || falhou=1; fi
    if [ "$APPS_ANTES_PATH_LIGADO" = 1 ]; then systemctl enable dgclaw-apps.path >/dev/null 2>&1 || falhou=1; fi
    if [ "$APPS_ANTES_PATH_ATIVO" = 1 ]; then systemctl start dgclaw-apps.path >/dev/null 2>&1 || falhou=1; fi
    [ "$falhou" = 0 ] ||
        aviso "nao consegui religar o vigia dos apps; rode: sudo systemctl enable --now dgclaw-apps.path"
    if [ $((APPS_ANTES_SERVICO_LIGADO + APPS_ANTES_PATH_LIGADO + APPS_ANTES_PATH_ATIVO)) -gt 0 ]; then
        # shellcheck disable=SC2119
        app_sincronizar_quieto
    fi
}

_apps_web_desligar() {
    local cf="$R/etc/caddy/Caddyfile" alvo="$R$CADDY_PASTA_APPS/apps.caddy" resto real tmp=""
    if [ ! -f "$alvo" ] && ! grep -qxF -- "$CADDY_IMPORT_APPS" "$cf" 2>/dev/null; then return 0; fi
    if [ -f "$cf" ]; then
        # Temporario ao lado e renomeado: falha no meio nunca deixa o Caddyfile (e o painel) pela metade.
        # O cp -p leva dono e modo; o readlink mantem o atalho de quem usa um.
        real="$(readlink -f "$cf")"
        if ! { resto="$(awk -v imp="$CADDY_IMPORT_APPS" -v marca="$APPS_MARCA_IMPORT" '$0 != imp && $0 != marca' "$real")" &&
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
        sincronizar) com_trava app_sincronizar "${2:-}" ;;
        livre) apps_endereco_livre "$2" ;; # interno: o instalador confere o --dominio
        pasta) apps_web_pasta; printf '\n' ;; # interno: o instalador vigia a mesma pasta que a CLI le
        *) falha "o subcomando 'app $1' nao existe." "use: dgclaw app [listar], dgclaw app remover <endereco> ou dgclaw app sincronizar" ;;
    esac
}

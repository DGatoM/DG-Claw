#!/usr/bin/env bash
# lib/comum.sh: o vocabulario comum do instalador (install.sh) e da CLI (bin/dgclaw).
#
# Carregado com `source`, nunca executado. Concentra tres coisas que precisam ser
# iguais nos dois lados, senao um escreve de um jeito e o outro le de outro:
#   1. os caminhos do sistema, todos atras de $R (DGCLAW_RAIZ), para os testes
#      rodarem numa raiz falsa sem encostar no /etc de verdade;
#   2. o modo ensaio (--ensaio), em que nada muda e tudo e anunciado;
#   3. as mensagens para gente: o que esta acontecendo e, na falha, o que falhou,
#      com que entrada e o que fazer.

# Guarda contra carregar duas vezes (o install.sh e a CLI podem se chamar).
if [ -n "${_DGCLAW_COMUM_CARREGADO:-}" ]; then return 0; fi
_DGCLAW_COMUM_CARREGADO=1

# --- caminhos ----------------------------------------------------------------
# Vazio em producao. Nos testes aponta para uma pasta temporaria, e todo caminho
# de sistema passa a morar dentro dela.
R="${DGCLAW_RAIZ:-}"
DG_ETC="$R/etc/dgclaw"
DG_OPT="$R/opt/dgclaw"
DG_APP="$DG_OPT/app"
DG_ADMIN="$DG_OPT/admin"
DG_LIB="$R/var/lib/dgclaw"
DG_LOG="$R/var/log/dgclaw"
DG_UNITS="$R/etc/systemd/system"
DG_BIN="$R/usr/local/bin"
DG_AGENTES_JSON="$DG_ETC/agentes.json"
DG_REGISTRO="$DG_ETC/registro.tsv"
DG_TRAVA="$DG_ETC/.agentes.lock"
DG_IMAGEM_PADRAO="localhost/dgclaw-agente:latest"
# Porta do DG Claw Web no host (so em 127.0.0.1) e faixa de rede dos agentes. Os dois podem ser
# trocados na instalacao (--porta-painel, --faixa-rede) e ficam no dgclaw.env.
DG_PORTA_PAINEL_PADRAO=8300
# O socket do DG Claw Web so para os apps publicados (docs/APPS-WEB.md). Caminho fixo: os sites do Caddy apontam para ele.
# shellcheck disable=SC2034 # usado em lib/apps-web.sh
DG_SOCKET_APPS=/run/dgclaw-apps/apps.sock
DG_FAIXA_REDE_PADRAO="10.89.0.0/16"
export R DG_ETC DG_OPT DG_APP DG_ADMIN DG_LIB DG_LOG DG_UNITS DG_BIN DG_AGENTES_JSON DG_REGISTRO DG_TRAVA

ENSAIO="${ENSAIO:-0}"

# --- saida para gente ----------------------------------------------------------
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
    _C_OK=$'\033[32m'; _C_AV=$'\033[33m'; _C_ER=$'\033[31m'; _C_TI=$'\033[1m'; _C_0=$'\033[0m'
else
    _C_OK=""; _C_AV=""; _C_ER=""; _C_TI=""; _C_0=""
fi
_PASSO_N=0

passo() { _PASSO_N=$((_PASSO_N + 1)); printf '\n%s[%s] %s%s\n' "$_C_TI" "$_PASSO_N" "$1" "$_C_0"; }
ok()    { printf '   %sok%s  %s\n' "$_C_OK" "$_C_0" "$1"; }
info()  { printf '   %s\n' "$1"; }
aviso() { printf '   %saviso%s  %s\n' "$_C_AV" "$_C_0" "$1" >&2; }

# falha "<o que falhou, com que entrada>" "<o que fazer>"
# Sai com 1. As duas metades sao obrigatorias: um erro sem o "o que fazer" deixa
# a pessoa (ou o Claude dela) sem saida, e a saida vira adivinhar.
falha() { falha_codigo 1 "$@"; }

# falha_codigo <codigo> "<o que falhou>" "<o que fazer>": a mesma mensagem da falha, mas sai com um codigo proprio.
# Quem chama o comando por programa (a frota) separa pelo codigo as paradas esperadas dos erros. Os codigos do
# `dgclaw atualizar` estao em ATU_SAIDA_FALTA_OK, ATU_SAIDA_CONFLITO e ATU_SAIDA_NAO_ENSAIADO (documentados em docs/ATUALIZAR.md).
falha_codigo() {
    local codigo="$1"; shift
    printf '\n%sNao deu certo:%s %s\n' "$_C_ER" "$_C_0" "$1" >&2
    printf 'O que fazer: %s\n' "${2:-veja a mensagem acima.}" >&2
    exit "$codigo"
}
# shellcheck disable=SC2034 # usados em lib/atualizar.sh e lib/personalizacoes.sh
ATU_SAIDA_FALTA_OK=20     # falta o parecer sobre a versao de destino ou o ok do dono (parou antes do backup)
# shellcheck disable=SC2034 # idem
ATU_SAIDA_CONFLITO=21     # uma personalizacao cruza com a versao nova (parou antes do backup)
# shellcheck disable=SC2034 # idem
ATU_SAIDA_NAO_ENSAIADO=22 # so na simulacao: nao deu para ensaiar a reaplicacao das personalizacoes, entao nao se sabe se cruzam

# podman_em_escopo <slug> <argumentos do podman...>
# Roda o podman (create/start de container de agente) num escopo systemd proprio. Sem isso o
# conmon do container nasce dentro do cgroup de quem chamou: se for o servico dgclaw-admin, reiniciar
# o Admin espera 90 s pelo conmon e acaba matando ele com SIGKILL (o agente cai junto). O mesmo vale
# para a atualizacao em segundo plano. Sem systemd (ou na raiz falsa dos testes, que nao tem
# $R/run/systemd/system) cai no podman direto. Nas duas chamadas o descritor 8 (a trava da faixa de
# rede, ver trava_faixa_pegar) e fechado: e por aqui que todo container de agente nasce, e o conmon,
# que vive ate o container parar, herdaria o descritor e seguraria a trava.
# O 9>&- fecha a trava das restricoes (lib/restricoes.sh) pelo mesmo motivo, e o 7>&- e o 6>&- fecham a trava dos limites
# (lib/limites.sh) e a trava por agente do reparar e do recriar (trava_agente_pegar).
podman_em_escopo() {
    local slug="$1"; shift
    if command -v systemd-run >/dev/null 2>&1 && [ -d "$R/run/systemd/system" ]; then
        executar systemd-run --scope --quiet --collect \
            --unit "dgclaw-conteiner-$slug-$(date +%s)-$$-$RANDOM" podman "$@" 6>&- 7>&- 8>&- 9>&-
    else
        executar podman "$@" 6>&- 7>&- 8>&- 9>&-
    fi
}

# executar <comando...>
# No ensaio, so anuncia. Fora dele, roda; se falhar, diz qual comando e com que
# codigo, em vez de deixar o `set -e` derrubar o script em silencio.
executar() {
    if [ "$ENSAIO" = 1 ]; then
        printf '   [ensaio] %s\n' "$*"
        return 0
    fi
    local rc=0
    "$@" || rc=$?
    if [ "$rc" -ne 0 ]; then
        falha "o comando '$*' terminou com codigo $rc." "leia as linhas acima, que mostram a causa; depois rode de novo (rodar de novo e seguro)."
    fi
}

# --- arquivos dentro da casa de um agente ---------------------------------------------
# Tudo abaixo de $DG_CASAS/<slug>/ e lido, gravado e ajustado por lib/casa-arquivo.py, que opera por descritor
# a partir da pasta do agente, sem seguir link. Fora dali valem os comandos comuns.
# O texto do programa e lido junto com este arquivo: um comando que troca a pasta do app no meio (atualizar,
# voltar) continua com ele ate o fim.
_DG_CASA_PROG="$(cat "$(dirname "${BASH_SOURCE[0]}")/casa-arquivo.py" 2>/dev/null || true)"

_casa_py() {
    [ -n "$_DG_CASA_PROG" ] || falha "nao achei lib/casa-arquivo.py, que le e grava dentro da casa dos agentes." \
        "a copia do DG Claw esta incompleta; reinstale com o instalador."
    python3 -I -c "$_DG_CASA_PROG" "$@"
}

# _casa_separar <caminho>: 0 se o caminho esta abaixo da pasta de um agente; define CASA_BASE e CASA_REL.
_casa_separar() {
    local casas="${DG_CASAS:-$DG_LIB/agentes}" resto p="$1"
    # O mesmo lugar escrito de outro jeito (// ou /./) tambem e da casa.
    while [[ "$p" == *//* || "$p" == */./* ]]; do p="${p//\/.\//\/}"; p="${p//\/\//\/}"; done
    [[ "$p" == "$casas"/*/?* ]] || return 1
    resto="${p#"$casas"/}"
    CASA_BASE="$casas/${resto%%/*}"
    CASA_REL="${resto#*/}"
}

# _casa_op <op> <caminho> <modo> <uid:gid> [--se-novo]: chama o programa para um caminho ja separado. Na raiz
# falsa sem root o dono nao vai para o programa: so fica registrado, como em dono().
_casa_op() {
    local op="$1" alvo="$2" modo="$3" quem="$4" args
    shift 4
    args=("$op" "$CASA_BASE" "$CASA_REL" "$modo")
    if [ -n "$quem" ]; then
        if [ -n "$R" ] && [ "$(id -u)" -ne 0 ]; then
            printf '%s %s\n' "$quem" "$alvo" >>"$R/.chown-simulado"
        else
            args+=(--dono "$quem")
        fi
    fi
    _casa_py "${args[@]}" "$@"
}

# O caminho pode ter um nome escolhido pelo agente: sai escapado, no texto e no comando sugerido.
_casa_falhou() {
    local onde pasta
    printf -v onde '%q' "$2"
    printf -v pasta '%q' "$(dirname -- "$2")"
    falha "nao consegui $1 $onde, na casa de um agente (a causa esta na linha acima)." \
        "confira com: ls -ld -- $pasta $onde ; se ha um link ou algo que nao e arquivo comum no lugar e voce nao o criou, tire-o e rode de novo."
}

# casa_ler <caminho>: imprime o arquivo. Devolve 3 se nao existe; qualquer outra recusa e falha. Dentro de $( )
# a falha so encerra o subshell, entao quem chama confere o codigo. Fora da casa e um cat comum.
casa_ler() {
    local rc=0
    if ! _casa_separar "$1"; then
        [ -f "$1" ] || return 3
        cat "$1"
        return
    fi
    _casa_py ler "$CASA_BASE" "$CASA_REL" || rc=$?
    case "$rc" in
        0|3) return "$rc" ;;
        *) _casa_falhou ler "$1" ;;
    esac
}

# casa_sha <caminho na casa>: o sha256 do arquivo, com os mesmos codigos do casa_ler, e 4 quando
# o que esta la nao se le (link, FIFO, grande demais); a causa sai no stderr.
casa_sha() {
    local rc=0
    _casa_separar "$1" || falha "$1 nao esta na casa de um agente." "isso e um erro do DG Claw; avise quem mantem o projeto."
    _casa_py sha "$CASA_BASE" "$CASA_REL" || rc=$?
    case "$rc" in
        0|3|4) return "$rc" ;;
        *) _casa_falhou ler "$1" ;;
    esac
}

# casa_acrescentar <caminho na casa> <modo> [uid:gid]: soma o STDIN ao fim do arquivo; se faltar, cria com esse modo e dono.
casa_acrescentar() {
    _casa_separar "$1" || falha "$1 nao esta na casa de um agente." "isso e um erro do DG Claw; avise quem mantem o projeto."
    _casa_op acrescentar "$1" "$2" "${3:-}" || _casa_falhou gravar "$1"
}

# casa_ajustar <caminho> <modo|-> [uid:gid]: modo e dono de um arquivo que ja existe na casa (com modo -, so o dono, e vale
# tambem para pasta).
casa_ajustar() {
    local alvo="$1" modo="$2" quem="${3:-}"
    if [ "$ENSAIO" = 1 ]; then
        printf '   [ensaio] ajustaria %s (modo %s%s)\n' "$alvo" "$modo" "${quem:+, dono $quem}"
        return 0
    fi
    _casa_separar "$alvo" || falha "$alvo nao esta na casa de um agente." "isso e um erro do DG Claw; avise quem mantem o projeto."
    _casa_op ajustar "$alvo" "$modo" "$quem" || _casa_falhou ajustar "$alvo"
}

# escrever_arquivo <caminho> <modo> [uid:gid]
# Conteudo pelo STDIN. Escreve num temporario NA MESMA PASTA e troca com mv: quem
# esta lendo o arquivo (o Web, o runner) nunca ve metade dele.
escrever_arquivo() {
    local alvo="$1" modo="$2" quem="${3:-}" tmp
    if [ "$ENSAIO" = 1 ]; then
        cat >/dev/null
        printf '   [ensaio] escreveria %s (modo %s%s)\n' "$alvo" "$modo" "${quem:+, dono $quem}"
        return 0
    fi
    if _casa_separar "$alvo"; then
        mkdir -p "$CASA_BASE" || return 1
        _casa_op gravar "$alvo" "$modo" "$quem" || _casa_falhou gravar "$alvo"
        return 0
    fi
    # Cada passo devolve a falha: chamada dentro de um `if`, o set -e nao vale aqui.
    mkdir -p "$(dirname "$alvo")" || return 1
    tmp="$(mktemp "$(dirname "$alvo")/.$(basename "$alvo").XXXXXX")" || return 1
    cat >"$tmp" || { rm -f "$tmp"; return 1; }
    chmod "$modo" "$tmp" || { rm -f "$tmp"; return 1; }
    [ -n "$quem" ] && dono "$quem" "$tmp"
    mv -f "$tmp" "$alvo"
}

# agora_ms: epoch em milissegundos. Nos testes (DGCLAW_RAIZ definida), DGCLAW_AGORA_MS fixa o relogio.
agora_ms() {
    if [ -n "$R" ] && [ -n "${DGCLAW_AGORA_MS:-}" ]; then
        printf '%s' "$DGCLAW_AGORA_MS"
    else
        printf '%s' "$(( $(date +%s) * 1000 ))"
    fi
}

# gerar_primeiro_acesso <usuario>
# Gera a credencial do link de primeiro acesso (32 bytes em base64url, 43 caracteres) e grava
# $DG_ETC/primeiro-acesso.json (modo 600), trocando o anterior: o link velho deixa de valer.
# Imprime SO a credencial no stdout. Ela nunca vai para disco nem para log; o arquivo guarda
# apenas o sha256 dela. Contrato com o web: web/lib/primeiro-acesso.js.
gerar_primeiro_acesso() {
    local usuario="$1" tk hash criado
    tk="$(head -c 32 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n')"
    hash="$(printf '%s' "$tk" | sha256sum | cut -d' ' -f1)"
    criado="$(agora_ms)"
    printf '{"versao":1,"usuario":"%s","token_sha256":"%s","criado":%s,"expira":%s,"usado_em":null}\n' \
        "$usuario" "$hash" "$criado" "$((criado + 30 * 60 * 1000))" \
        | escrever_arquivo "$DG_ETC/primeiro-acesso.json" 600 >&2
    printf '%s' "$tk"
}

# garantir_pular_aviso_bypass <caminho do settings.json> [modo] [uid:gid]
# Poe `"skipDangerousModePermissionPrompt": true` no settings do Claude Code, sem perder nada
# do que ja existe. Por que: desde o Claude Code 2.x, no modo bypassPermissions ele abre o aviso
# "Bypass Permissions mode ... 1. No, exit / 2. Yes, I accept" a cada boot; o Enter do runner
# escolhe o padrao ("No, exit") e o agente cai em loop (16/10/2026). So esta chave resolve:
# `bypassPermissionsModeAccepted` no ~/.claude.json nao.
# - arquivo ausente ou vazio: cria so com a chave;
# - JSON valido (objeto): mescla com jq, preservando o resto;
# - JSON invalido: NAO mexe, avisa com o caminho e o que fazer (devolve 0: o resto da
#   instalacao segue, mas a pessoa fica sabendo).
# Modo e dono: os pedidos; sem pedido, os que o arquivo ja tem (ou 644 e o dono de quem roda).
garantir_pular_aviso_bypass() {
    local alvo="$1" modo="${2:-}" quem="${3:-}" novo
    if [ "$ENSAIO" = 1 ]; then
        printf '   [ensaio] poria skipDangerousModePermissionPrompt=true em %s (sem apagar o que ja existe)\n' "$alvo"
        return 0
    fi
    # A copia vai para um arquivo, e nao para uma variavel: o $( ) tiraria quebras de linha e bytes nulos, e um arquivo
    # invalido pareceria vazio ou valido.
    local copia rc=0
    copia="$(mktemp)"
    ( casa_ler "$alvo" >"$copia" ) || rc=$?
    case "$rc" in 0|3) ;; *) rm -f "$copia"; exit "$rc" ;; esac
    if [ -s "$copia" ]; then
        if ! jq -e 'type == "object"' "$copia" >/dev/null 2>&1; then
            aviso "$alvo nao e um JSON valido (objeto); nao mexi nele. O Claude Code vai abrir o aviso do modo Bypass e o agente nao sobe sozinho. Corrija o arquivo (ou apague-o, se nao tiver nada seu) e rode de novo, ou acrescente a mao: \"skipDangerousModePermissionPrompt\": true"
            rm -f "$copia"
            return 0
        fi
        if jq -e '.skipDangerousModePermissionPrompt == true' "$copia" >/dev/null 2>&1; then
            rm -f "$copia"
            return 0
        fi
        [ -n "$modo" ] || modo="$(stat -c '%a' "$alvo")"
        [ -n "$quem" ] || quem="$(stat -c '%u:%g' "$alvo")"
        novo="$(jq '. + {skipDangerousModePermissionPrompt: true}' "$copia")" \
            || falha "o jq nao conseguiu mesclar a chave em $alvo." "confira se o arquivo e um JSON valido (jq . $alvo) e rode de novo."
    else
        novo='{"skipDangerousModePermissionPrompt": true}'
    fi
    rm -f "$copia"
    printf '%s\n' "$novo" | escrever_arquivo "$alvo" "${modo:-644}" "$quem"
}

# garantir_gancho_runner <runner.json> <slug> <comando> <rotulo>
# Poe <comando> em .config.promptHooks do runner.json, sem perder os outros itens nem o resto do
# arquivo. Por que: agentes criados antes de um gancho existir nao o tem, e o `agente reparar` e o
# caminho para eles ganharem sem recriar.
# - arquivo ausente: nao faz nada (o criar escreve ja com os ganchos);
# - ja tem o gancho: nao toca no arquivo;
# - JSON ilegivel (ou promptHooks que nao e lista): falha dizendo onde e o que fazer, sem sobrescrever;
# - o runner so le o arquivo ao iniciar: avisa qual comando reinicia.
garantir_gancho_runner() {
    # A leitura, a troca e a publicacao do descritor ficam sob a mesma trava de `dgclaw agente sessao-leve` e das
    # restricoes (lib/restricoes.sh): sem ela, uma gravacao das listas entre a leitura e a troca seria desfeita.
    restricoes_com_trava "${2:-<slug>}" _garantir_gancho_runner_sem_trava "$@"
}

_garantir_gancho_runner_sem_trava() {
    local alvo="$1" slug="${2:-<slug>}" gancho="$3" rotulo="$4" novo
    [ -f "$alvo" ] || return 0
    if ! jq -e '(.config | type) == "object" and ((.config.promptHooks // []) | type) == "array"' "$alvo" >/dev/null 2>&1; then
        falha "o runner.json $alvo nao e um JSON valido com \"config\" e, se houver, \"promptHooks\" como lista; nao mexi nele." \
            "confira com: jq . $alvo (corrija o JSON ou, se nao tiver nada seu, apague o arquivo e rode: dgclaw agente reparar $slug)."
    fi
    if jq -e --arg g "$gancho" '(.config.promptHooks // []) | index($g) != null' "$alvo" >/dev/null; then
        return 0
    fi
    if [ "$ENSAIO" = 1 ]; then
        printf '   [ensaio] poria o gancho %s em promptHooks de %s (sem apagar o que ja existe)\n' "$rotulo" "$alvo"
        return 0
    fi
    novo="$(jq --arg g "$gancho" '.config.promptHooks = ((.config.promptHooks // []) + [$g])' "$alvo")" \
        || falha "o jq nao conseguiu acrescentar o gancho em $alvo." "confira se o arquivo e um JSON valido (jq . $alvo) e rode de novo."
    printf '%s\n' "$novo" | escrever_arquivo "$alvo" 444 0:0
    ok "gancho $rotulo acrescentado ao runner.json"
    info "ele entra quando o runner reiniciar: dgclaw agente reiniciar $slug"
}

# garantir_gancho_foco <runner.json> [slug]
garantir_gancho_foco() {
    garantir_gancho_runner "$1" "${2:-<slug>}" "node /opt/dgclaw/app/scripts/foco-hook.mjs" "do Modo foco"
}

# garantir_gancho_novidades <runner.json> [slug]
# O aviso de novidades depois de atualizar (docs/NOVIDADES.md). Agente antigo, sem arquivo de visto,
# recebe o aviso uma vez na primeira conversa depois que o runner reiniciar com o gancho.
garantir_gancho_novidades() {
    garantir_gancho_runner "$1" "${2:-<slug>}" "node /opt/dgclaw/app/scripts/novidades-hook.mjs" "de novidades"
}

# gerar_segredo <caminho> [uid:gid]
# 32 bytes aleatorios em hexadecimal. So cria se nao existir: rodar de novo nao
# troca o segredo de ninguem (trocar derrubaria a conversa entre Web e runner).
gerar_segredo() {
    local alvo="$1" quem="${2:-}"
    if [ -s "$alvo" ]; then return 0; fi
    if [ "$ENSAIO" = 1 ]; then
        printf '   [ensaio] geraria um segredo novo em %s (modo 600)\n' "$alvo"
        return 0
    fi
    if _casa_separar "$alvo"; then
        head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' | escrever_arquivo "$alvo" 600 "$quem"
        return
    fi
    mkdir -p "$(dirname "$alvo")"
    ( umask 077; head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' >"$alvo" )
    chmod 600 "$alvo"
    [ -n "$quem" ] && dono "$quem" "$alvo"
    return 0
}

# dono <uid:gid> <caminho...>
# Em producao e um chown comum. Nos testes (raiz falsa, sem root) o chown para o
# uid de um agente nao e possivel; ai so registra, porque o que o teste confere
# e o resto (modo, conteudo, lugar), e falhar aqui esconderia isso.
dono() {
    local quem="$1"; shift
    if [ "$ENSAIO" = 1 ]; then
        printf '   [ensaio] chown %s %s\n' "$quem" "$*"
        return 0
    fi
    if [ -n "$R" ] && [ "$(id -u)" -ne 0 ]; then
        printf '%s %s\n' "$quem" "$*" >>"$R/.chown-simulado"
        return 0
    fi
    # Caminho na casa de um agente vai por casa_ajustar. Nos demais, -h: se for um link, muda o link e nunca o alvo.
    local p
    for p in "$@"; do
        if _casa_separar "$p"; then
            casa_ajustar "$p" - "$quem"
        else
            chown -h "$quem" "$p" || return 1
        fi
    done
}

# _exigir_sem_montagem <pasta>: para se houver um disco ou pasta montada nela ou dentro dela (inclui bind
# mount). Apagar ou mudar o dono em lote alcancaria o que esta montado.
_exigir_sem_montagem() {
    local real campo ponto
    real="$(readlink -f "$(dirname "$1")" || true)/$(basename "$1")"
    while read -r _ _ _ _ campo _; do
        printf -v ponto '%b' "$campo" # o kernel escreve espaco como \040
        if [[ "$ponto/" == "$real/"* ]]; then
            falha "ha um disco ou pasta montada em $ponto, dentro do que o instalador precisa trocar. Parei antes de mexer em $1." \
                "desmonte (umount) o caminho acima, ou monte-o em outro lugar, e rode de novo."
        fi
    done </proc/self/mountinfo
}

# conferir_pasta_do_programa [clone]: a pasta do programa e trocada inteira a cada instalacao. Para antes de
# qualquer mudanca no servidor se houver nela algo que a troca levaria embora: um disco montado, um
# repositorio git, ou o proprio clone que esta sendo instalado.
conferir_pasta_do_programa() {
    local clone="${1:-}" app git="" skill
    if [ -L "$DG_APP" ]; then
        falha "${DG_APP#"$R"} e um link para $(readlink "$DG_APP"), e o DG Claw precisa de uma pasta de verdade ali, porque ela e trocada inteira a cada instalacao. Nada foi mudado." \
            "ponha no lugar do link uma copia da pasta para a qual ele aponta e repita o mesmo comando."
    fi
    if [ -e "$DG_APP" ] && [ ! -d "$DG_APP" ]; then
        falha "ha um arquivo em ${DG_APP#"$R"}, onde fica a pasta do programa. Nada foi mudado." "guarde esse arquivo em outro lugar e repita o mesmo comando."
    fi
    app="$(readlink -f "$DG_APP" || printf '%s' "$DG_APP")"
    if [ -n "$clone" ] && [[ "$(readlink -f "$clone")/" == "$app/"* ]]; then
        falha "o repositorio que voce esta instalando fica dentro de ${DG_APP#"$R"}, que e a pasta do programa instalado, e ela e trocada inteira a cada instalacao. Nada foi mudado." \
            "copie o repositorio inteiro para uma pasta nova, fora dali. Depois tire do programa so o que e do repositorio: a pasta .git ou, se ele ficava numa subpasta, a subpasta. Ai repita o que voce estava fazendo com a copia: o mesmo comando do dgclaw com --repo <pasta nova>, ou o install.sh de la."
    fi
    if [ -d "$DG_APP" ]; then git="$(find -P "$DG_APP" -xdev -name .git -print -quit)"; fi
    if [ -n "$git" ]; then
        falha "ha um repositorio git em ${git#"$R"}, e a pasta do programa e trocada inteira a cada instalacao. Nada foi mudado." \
            "guarde fora dali a pasta em que ele esta (por exemplo, com mv para dentro de /root) e rode de novo."
    fi
    _exigir_sem_montagem "$DG_APP"
    _exigir_sem_montagem "$DG_OPT/.dgclaw-troca-app"
    # As habilidades do Admin tambem sao trocadas inteiras, bem depois do programa: melhor parar agora.
    for skill in criar-agente trocar-dominio; do
        if [ -n "$clone" ] && [ -d "$clone/skills/$skill" ]; then _exigir_sem_montagem "$DG_ADMIN/.claude/skills/$skill"; fi
    done
}

# trava_programa_pegar / trava_programa_soltar: uma instalacao por vez, da copia do programa ate o Admin
# configurado. Duas juntas apagariam a pasta em que a outra esta compilando. O arquivo fica em /run, fora do
# backup: restaurar a configuracao trocaria o arquivo no meio e soltaria a trava.
trava_programa_pegar() {
    [ "$ENSAIO" != 1 ] || return 0
    trava_arquivo_preparar "$R/run/dgclaw-travas/programa.lock"
    exec {TRAVA_PROGRAMA_FD}>>"$R/run/dgclaw-travas/programa.lock"
    flock -w 5 "$TRAVA_PROGRAMA_FD" || falha "outra instalacao do DG Claw esta em andamento neste servidor." "espere ela terminar (para ver: ps aux | grep install.sh) e rode de novo."
}
trava_programa_soltar() {
    [ "$ENSAIO" != 1 ] || return 0
    exec {TRAVA_PROGRAMA_FD}>&-
}

# _trocar_pastas <a> <b>: troca as duas de lugar de uma vez so (RENAME_EXCHANGE do kernel). Nao ha instante
# em que uma delas falte, nem se o servidor desligar no meio.
_trocar_pastas() {
    python3 -I -c '
import ctypes, os, sys
libc = ctypes.CDLL(None, use_errno=True)
if libc.renameat2(-100, os.fsencode(sys.argv[1]), -100, os.fsencode(sys.argv[2]), 2) != 0:
    sys.exit("troca de %s com %s: %s" % (sys.argv[1], sys.argv[2], os.strerror(ctypes.get_errno())))
' "$1" "$2"
}

# publicar_codigo <origem> <destino> [opcoes extras do rsync...]
# Copia programa do clone para onde o root executa. O clone pode ser de uma conta comum e a instalacao
# anterior pode ter ficado com o dono dela, entao nada dos dois e herdado: a copia e montada numa pasta
# nova e vazia do root, root:root, sem escrita para grupo e outros e sem setuid/setgid, e so depois troca
# de lugar com a antiga, que e apagada inteira. Se o destino for um link, sai o link, e o alvo fica como esta. Link que aponta para fora da origem fica
# de fora (--safe-links).
publicar_codigo() {
    local origem="$1" destino="$2" nova; shift 2
    local args=(-a '--chmod=go-w,ug-s' --chown=root:root --safe-links)
    # Raiz de teste sem root: nao da para trocar o dono.
    if [ -n "$R" ] && [ "$(id -u)" -ne 0 ]; then args=(-a '--chmod=go-w,ug-s' --safe-links); fi
    if [ "$ENSAIO" = 1 ]; then
        printf '   [ensaio] montaria %s de novo a partir de %s (rsync %s)\n' "$destino" "$origem" "${args[*]} $*"
        return 0
    fi
    local troca_dir
    # Area so do instalador, ao lado do destino (mesmo disco). Nada fora dela e apagado pela limpeza.
    troca_dir="$(dirname "$destino")/.dgclaw-troca-$(basename "$destino")"
    nova="$troca_dir/nova"
    _exigir_sem_montagem "$destino"
    _exigir_sem_montagem "$troca_dir"
    executar rm -rf "$troca_dir"
    executar install -d -m 700 "$troca_dir" "$nova"
    local saida rc=0 linha nome fora=""
    # name1 e o nivel em que o rsync conta os links que ignorou; -8 mantem os acentos dos nomes.
    saida="$(LC_ALL=C rsync "${args[@]}" -8 --info=name1,symsafe1 "$@" "$origem/" "$nova/" 2>&1)" || rc=$?
    if [ "$rc" -ne 0 ]; then
        printf '%s\n' "$saida" >&2
        rm -rf "$troca_dir"
        falha "a copia de $origem para $destino (rsync) terminou com codigo $rc. O que estava instalado nao foi trocado." "leia as linhas acima, que mostram a causa; depois rode de novo (rodar de novo e seguro)."
    fi
    if [ -e "$destino" ] || [ -L "$destino" ]; then
        _trocar_pastas "$nova" "$destino" || falha "nao consegui por a copia nova em $destino; o que estava instalado continua la." "leia a linha acima, que mostra a causa; depois rode de novo."
    else
        executar mv -T "$nova" "$destino"
    fi
    # Se houve troca, aqui dentro esta a pasta anterior.
    executar rm -rf "$troca_dir"
    while IFS= read -r linha; do
        case "$linha" in 'ignoring unsafe symlink "'*) ;; *) continue ;; esac
        nome="${linha#ignoring unsafe symlink \"}"; nome="${nome%%\" -> \"*}"
        fora+="${fora:+, }$nome"
    done <<<"$saida"
    if [ -n "$fora" ]; then
        aviso "estes links simbolicos de $origem apontam para fora da pasta e nao foram copiados: $fora. Se voce precisa do arquivo, ponha uma copia dele no lugar do link e rode de novo."
    fi
}

# proteger_codigo <pasta>
# Deixa a arvore inteira root:root, sem escrita para grupo e outros e sem setuid/setgid. Serve para o que o
# npm grava depois da copia. Nao segue link para fora.
proteger_codigo() {
    local pasta="$1"
    if [ "$ENSAIO" != 1 ]; then _exigir_sem_montagem "$pasta"; fi
    # Primeiro as pastas: com elas so do root, ninguem troca uma entrada no meio dos passos seguintes.
    if [ -z "$R" ] || [ "$(id -u)" -eq 0 ]; then executar find -P "$pasta" -type d -execdir chown -h root:root {} +; fi
    executar find -P "$pasta" -type d -execdir chmod go-w,ug-s {} +
    # Arquivo com hard link vira copia propria: mudar o dono aqui mudaria tambem o outro nome dele, la fora.
    # shellcheck disable=SC2016 # os $ sao do sh -c
    executar find -P "$pasta" -type f -links +1 -exec sh -c 'for f; do t=$(mktemp -- "$f.XXXXXXXX") && cp -p -- "$f" "$t" && mv -f -- "$t" "$f" || exit 1; done' _ {} +
    if [ -z "$R" ] || [ "$(id -u)" -eq 0 ]; then executar chown -hR -P root:root "$pasta"; fi
    executar chmod -R go-w,ug-s "$pasta"
}

# com_trava <comando...>
# Serializa quem mexe no agentes.json e no registro.tsv: dois `agente criar` ao
# mesmo tempo nao podem pegar a mesma faixa de uid nem a mesma porta.
com_trava() {
    if [ "$ENSAIO" = 1 ]; then "$@"; return; fi
    mkdir -p "$(dirname "$DG_TRAVA")"
    (
        flock -w 30 9 || falha "outro comando do DG Claw esta segurando $DG_TRAVA ha mais de 30 segundos." \
            "espere ele terminar e rode de novo. Se nada estiver rodando, confira com: fuser $DG_TRAVA"
        "$@"
    ) 9>"$DG_TRAVA"
}

# --- trava da faixa de rede ---------------------------------------------------------------
# A faixa dos agentes (DGCLAW_FAIXA_REDE) e lida por `agente criar` ao montar a rede do agente e e
# trocada pelo instalador. Sem uma trava compartilhada, um agente que nasce na faixa antiga enquanto o
# instalador grava a faixa nova e reaplica a cerca ficaria sem passar pelas cercas. Por isso:
#  - o instalador pega a trava EXCLUSIVA da conferencia da faixa ate a cerca publicada (numa maquina
#    sem /etc/dgclaw ainda nao ha agente que possa nascer, entao nao cria a pasta so para isso);
#  - `agente criar` pega a trava COMPARTILHADA da leitura da configuracao ate a cerca publicada
#    (varios agentes podem nascer juntos; so o instalador espera por eles, e eles por ele).
# A trava e o descritor 8 do processo; o podman precisa rodar com ele fechado, para o conmon, que vive
# ate o container parar, nao segurar a trava: podman_em_escopo (por onde todo container de agente nasce)
# fecha o 8, e `agente criar` faz o mesmo nas demais chamadas (ver o wrapper em bin/dgclaw).
DG_TRAVA_FAIXA="$DG_ETC/.faixa-rede.lock"

# trava_faixa_pegar <-s|-x>: espera ate DGCLAW_TRAVA_FAIXA_ESPERA segundos (padrao 900).
trava_faixa_pegar() {
    [ "$ENSAIO" = 1 ] && return 0
    local espera="${DGCLAW_TRAVA_FAIXA_ESPERA:-900}"
    if [ "$1" = -x ] && [ ! -d "$(dirname "$DG_TRAVA_FAIXA")" ]; then return 0; fi
    mkdir -p "$(dirname "$DG_TRAVA_FAIXA")"
    exec 8>"$DG_TRAVA_FAIXA" || falha "nao consegui abrir a trava da faixa de rede em $DG_TRAVA_FAIXA." \
        "confira se voce e root e se a pasta $(dirname "$DG_TRAVA_FAIXA") existe e aceita gravar."
    flock "$1" -w "$espera" 8 || falha "a trava da faixa de rede ($DG_TRAVA_FAIXA) ficou com outro comando por mais de ${espera}s: a instalacao e a criacao de agente nao rodam ao mesmo tempo, para a cerca de rede nunca ficar com a faixa errada." \
        "espere o outro comando terminar e rode de novo. Se nada estiver rodando, veja quem segura com: fuser -v $DG_TRAVA_FAIXA"
}

# trava_faixa_soltar: larga a trava (fecha o descritor 8).
trava_faixa_soltar() { exec 8>&-; }

# trava_arquivo_pegar <arquivo> / trava_arquivo_soltar <arquivo>
# Trava por pasta (mkdir e atomico) em volta da leitura+escrita de um arquivo de configuracao que o painel tambem
# grava (web.env): sem ela, o hash de uma troca de senha feita pelo painel no meio de uma regravacao voltaria ao antigo.
# O caminho e <pasta do arquivo>/.<nome do arquivo>.trava (o do web.env e o mesmo que web/lib/primeiro-acesso.js usa).
# Trava com mais de 30 s e tratada como abandonada (quem a pegou morreu) e removida.
trava_arquivo_caminho() { printf '%s/.%s.trava' "$(dirname "$1")" "$(basename "$1")"; }

trava_arquivo_pegar() {
    [ "$ENSAIO" = 1 ] && return 0
    local trava espera=10 inicio agora mtime
    trava="$(trava_arquivo_caminho "$1")"
    if [ -n "$R" ] && [ -n "${DGCLAW_TRAVA_ESPERA_S:-}" ]; then espera="$DGCLAW_TRAVA_ESPERA_S"; fi
    mkdir -p "$(dirname "$1")"
    inicio="$(date +%s)"
    until mkdir "$trava" 2>/dev/null; do
        agora="$(date +%s)"
        mtime="$(stat -c %Y "$trava" 2>/dev/null || echo "$agora")"
        # O prazo vem antes: trava velha que nao sai (rmdir falhando) nao pode prender o laco.
        if [ $((agora - inicio)) -ge "$espera" ]; then
            falha "outro processo esta gravando $(basename "$1") agora (a trava $trava ficou ocupada por mais de ${espera}s)." \
                "espere um pouco e rode de novo. Se nada estiver rodando, apague a pasta da trava: rmdir $trava"
        fi
        if [ $((agora - mtime)) -gt 30 ] && rmdir "$trava" 2>/dev/null; then continue; fi
        sleep 0.1
    done
}

trava_arquivo_soltar() {
    [ "$ENSAIO" = 1 ] && return 0
    rmdir "$(trava_arquivo_caminho "$1")" 2>/dev/null || true
}

# --- trava por agente (reparar e recriar) -------------------------------------------------
# Reparar e recriar do MESMO agente nao podem rodar juntos: um troca o container enquanto o outro ajusta os limites
# dele. Uma trava exclusiva por agente, em $DG_ETC/travas/agentes/<slug>.lock (pasta propria: um agente chamado "limites" nao pode colidir com a trava global), e o descritor 6 do processo (o podman roda com
# ele fechado, pelo mesmo motivo do 8). O recriar chama o reparar por dentro: DG_TRAVA_AGENTE_COM guarda o slug que ESTE
# processo ja segura, e quem o ve igual passa direto, sem esperar por si mesmo. Sair do processo solta a trava.
# O slug vira nome de arquivo: quem chama passa antes por exigir_slug (bin/dgclaw); aqui so se confere de novo.
DG_TRAVA_AGENTE_COM=""

# trava_arquivo_preparar <arquivo>: garante a pasta das travas (modo 700) e o arquivo da trava (modo 600), so do root. O flock
# so precisa de leitura: com a pasta ou o arquivo abertos, um usuario local sem privilegio seguraria a trava e travaria o
# criar, o recriar e o reparar. Pasta e arquivo que ja existiam com modo aberto sao corrigidos no lugar (chmod), sem apagar
# nem recriar o arquivo, para nao trocar o inode de uma trava que outro processo ja segura.
trava_arquivo_preparar() {
    local arq="$1" dir
    dir="$(dirname "$arq")"
    { mkdir -p "$dir" && chmod 700 "$dir"; } || falha "nao consegui preparar a pasta das travas ($dir)." \
        "confira se voce e root e se $DG_ETC aceita gravar."
    if [ ! -e "$arq" ]; then ( umask 077; : >>"$arq" ) || falha "nao consegui criar o arquivo de trava $arq." "confira se voce e root e se $dir aceita gravar."; fi
    chmod 600 "$arq" || falha "nao consegui ajustar o modo do arquivo de trava $arq." "confira se voce e root e se o arquivo existe."
}

# trava_agente_pegar <slug>: espera ate DGCLAW_TRAVA_AGENTE_ESPERA segundos (padrao 900).
trava_agente_pegar() {
    local slug="$1" espera="${DGCLAW_TRAVA_AGENTE_ESPERA:-900}" arq
    [ "$ENSAIO" = 1 ] && return 0
    [ "$DG_TRAVA_AGENTE_COM" = "$slug" ] && return 0
    [[ "$slug" =~ ^[a-z0-9][a-z0-9-]{1,30}$ ]] || falha "o nome curto '$slug' nao serve para a trava do agente." "isso e um erro do DG Claw; abra uma issue."
    arq="$DG_ETC/travas/agentes/$slug.lock"
    # A pasta mae das travas tambem fica 700 (a dos limites mora nela); a de agentes fica dentro dela.
    { mkdir -p "$DG_ETC/travas" && chmod 700 "$DG_ETC/travas"; } || falha "nao consegui preparar a pasta das travas ($DG_ETC/travas)." "confira se voce e root e se $DG_ETC aceita gravar."
    trava_arquivo_preparar "$arq"
    exec 6>"$arq" || falha "nao consegui abrir a trava do agente $slug em $arq." \
        "confira se voce e root e se a pasta $DG_ETC/travas/agentes existe e aceita gravar."
    flock -x -w "$espera" 6 || falha "outro 'dgclaw agente reparar' ou 'dgclaw agente recriar' do agente $slug esta segurando $arq ha mais de ${espera}s: os dois nao rodam ao mesmo tempo no mesmo agente." \
        "espere o outro comando terminar e rode de novo. Se nada estiver rodando, veja quem segura com: fuser -v $arq"
    DG_TRAVA_AGENTE_COM="$slug"
}

# trava_agente_tentar <slug>: a mesma trava de trava_agente_pegar, mas sem esperar. Devolve 1 se outro comando a segura
# (quem chama pula o agente: alguem esta mexendo nele). Quem ja segura a trava passa direto.
trava_agente_tentar() {
    local slug="$1" arq
    [ "$ENSAIO" = 1 ] && return 0
    [ "$DG_TRAVA_AGENTE_COM" = "$slug" ] && return 0
    [[ "$slug" =~ ^[a-z0-9][a-z0-9-]{1,30}$ ]] || falha "o nome curto '$slug' nao serve para a trava do agente." "isso e um erro do DG Claw; abra uma issue."
    arq="$DG_ETC/travas/agentes/$slug.lock"
    { mkdir -p "$DG_ETC/travas" && chmod 700 "$DG_ETC/travas"; } || falha "nao consegui preparar a pasta das travas ($DG_ETC/travas)." "confira se voce e root e se $DG_ETC aceita gravar."
    trava_arquivo_preparar "$arq"
    exec 6>"$arq" || falha "nao consegui abrir a trava do agente $slug em $arq." \
        "confira se voce e root e se a pasta $DG_ETC/travas/agentes existe e aceita gravar."
    flock -x -n 6 || { exec 6>&-; return 1; }
    DG_TRAVA_AGENTE_COM="$slug"
}

# definir_linha_env <arquivo> <CHAVE> <valor> [modo]
# Poe CHAVE=valor num arquivo de configuracao (dgclaw.env, web.env...) sem reescrever o resto:
# troca a linha no lugar se ela ja existe, acrescenta no fim se nao existe, e deixa TODAS as
# outras linhas (inclusive as que a pessoa poe la, como chaves de API) na ordem em que estavam.
# Regra do projeto: arquivo de configuracao que ja existe se edita linha a linha.
definir_linha_env() {
    local arq="$1" chave="$2" valor="$3" modo="${4:-644}"
    trava_arquivo_pegar "$arq"
    if [ ! -f "$arq" ]; then
        printf '%s=%s\n' "$chave" "$valor" | escrever_arquivo "$arq" "$modo"
        trava_arquivo_soltar "$arq"
        return 0
    fi
    # O modo do arquivo que ja existe vence: web.env e 600 e nao pode virar 644 por aqui.
    modo="$(stat -c '%a' "$arq")"
    NOVO_K="$chave" NOVO_V="$valor" awk '
        BEGIN {k = ENVIRON["NOVO_K"]; linha = k "=" ENVIRON["NOVO_V"]}
        index($0, k "=") == 1 {if (!feito) print linha; feito = 1; next}
        {print}
        END {if (!feito) print linha}' "$arq" | escrever_arquivo "$arq" "$modo"
    trava_arquivo_soltar "$arq"
}

# git_do_clone <pasta> <argumentos do git...>: git em outro clone, sem pergunta de senha e sem
# o bloqueio "dubious ownership" (o clone pode ser de outro usuario, e quem roda aqui e o root).
git_do_clone() {
    local repo="$1"; shift
    GIT_TERMINAL_PROMPT=0 git -c safe.directory="$repo" -C "$repo" "$@"
}

# modelo_admin_sha_de_fabrica <sha256> <CLAUDE.md|AGENTS.md> <clone>
# Sai com 0 se esse conteudo e exatamente o de alguma versao ja publicada do modelo do Admin
# (a do clone agora ou qualquer uma do historico dele). E assim que se distingue o arquivo que
# veio de fabrica (pode ser trocado pelo novo) do que a pessoa personalizou (nao pode).
# Sem historico git (zip), so a versao do clone conta: o resto cai em "personalizado", o lado
# seguro, porque nesse caso o instalador grava o novo ao lado, como <arquivo>.novo.
modelo_admin_sha_de_fabrica() {
    local sha="$1" nome="$2" repo="$3" atual rev
    if [ -f "$repo/templates/admin/$nome" ]; then
        atual="$(sha256sum <"$repo/templates/admin/$nome" | cut -d' ' -f1)"
        if [ "$atual" = "$sha" ]; then return 0; fi
    fi
    git_do_clone "$repo" rev-parse --git-dir >/dev/null 2>&1 || return 1
    while read -r rev; do
        [ -n "$rev" ] || continue
        atual="$(git_do_clone "$repo" show "$rev:templates/admin/$nome" 2>/dev/null | sha256sum | cut -d' ' -f1)"
        if [ "$atual" = "$sha" ]; then return 0; fi
    done < <(git_do_clone "$repo" log --all --format=%H -- "templates/admin/$nome" 2>/dev/null)
    return 1
}

# carregar_env_dgclaw: le o /etc/dgclaw/dgclaw.env se existir (dominio, imagem...).
carregar_env_dgclaw() {
    if [ -f "$DG_ETC/dgclaw.env" ]; then
        # shellcheck disable=SC1091
        . "$DG_ETC/dgclaw.env"
    fi
    DGCLAW_IMAGEM="${DGCLAW_IMAGEM:-$DG_IMAGEM_PADRAO}"
}

# --- dominio e Caddy (usados pelo install.sh e por `dgclaw dominio`) ------------------
# ip_publico: o IP publico desta maquina (imprime so ele); falha se nenhum servico responder.
ip_publico() {
    local url ip
    for url in https://api.ipify.org https://ifconfig.me; do
        # Se o primeiro servico falhar, o segundo e a reserva: por isso o erro aqui nao para nada.
        ip="$(curl --proto '=https' --tlsv1.2 -fsS --max-time 10 "$url" 2>/dev/null)" || continue
        if [[ "$ip" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then
            printf '%s' "$ip"
            return 0
        fi
    done
    return 1
}

# dns_publico_aponta <host> <ip>: 1.1.1.1 E 8.8.8.8 precisam devolver o IP.
# Nunca a resolucao local: na Hostinger o /etc/hosts aponta o nome da maquina para 127.0.1.1.
dns_publico_aponta() {
    local host="$1" ip="$2" servidor resp
    for servidor in 1.1.1.1 8.8.8.8; do
        # Sem resposta (timeout, sem internet para o DNS) significa "nao aponta".
        resp="$(dig +short +time=3 +tries=1 "@$servidor" "$host" A 2>/dev/null)" || resp=""
        # Here-string, sem pipe: com pipefail, `printf | grep -q` pode devolver 141 (SIGPIPE)
        # mesmo achando o IP, e isso viraria um falso "o dominio nao aponta para ca".
        if ! grep -qFx -- "$ip" <<<"$resp"; then return 1; fi
    done
    return 0
}

caddyfile_e_padrao() {
    local cf="$1" sites
    grep -q 'root \* /usr/share/caddy' "$cf" || return 1
    sites="$(grep -E '^[^[:space:]#}].*\{[[:space:]]*$' "$cf" || true)" # sem blocos = nenhum site proprio
    [ "$sites" = ":80 {" ]
}

# modo_tunel: 0 (sim) se o painel esta atras de tunel. O instalador decide em DGCLAW_TUNEL_ATIVO
# (1 ou 0, vale nesta rodada); fora dele, vale a linha DGCLAW_ATRAS_DE_TUNEL=1 do dgclaw.env.
modo_tunel() {
    if [ -n "${DGCLAW_TUNEL_ATIVO:-}" ]; then [ "$DGCLAW_TUNEL_ATIVO" = 1 ]; return; fi
    [ -f "$DG_ETC/dgclaw.env" ] && grep -qx 'DGCLAW_ATRAS_DE_TUNEL=1' "$DG_ETC/dgclaw.env"
}

# porta_de_endereco <endereco:porta>: imprime a porta explicita de um endereco (1.2.3.4:22, [::1]:22,
# 0.0.0.0:22, *:22); nada se nao houver porta explicita.
porta_de_endereco() {
    local e="$1"
    if [[ "$e" == \[*\]:* ]]; then printf '%s\n' "${e##*]:}"
    elif [[ "$e" != *:*:* && "$e" == *:* ]]; then printf '%s\n' "${e##*:}"
    fi
}

# pid_e_sshd_de_verdade <pid>: 0 (sim) so se o processo e do root (Uid real 0) E o executavel e um dos
# do OpenSSH. O NOME do processo nao vale nada: qualquer usuario o troca (prctl PR_SET_NAME "sshd") e
# escutaria numa porta alta que viraria `ufw allow`. PID inexistente ou ilegivel: rejeita.
pid_e_sshd_de_verdade() {
    local pid="$1" uid exe
    [[ "$pid" =~ ^[0-9]+$ ]] || return 1
    uid="$(awk '/^Uid:/ {print $2; exit}' "$R/proc/$pid/status" 2>/dev/null)" || return 1
    [ "$uid" = 0 ] || return 1
    exe="$(readlink -f "$R/proc/$pid/exe" 2>/dev/null)" || return 1
    exe="${exe#"$R"}"
    case "$exe" in
        /usr/sbin/sshd|/usr/lib/openssh/sshd-session|/usr/lib/openssh/sshd-auth|/usr/libexec/openssh/sshd-session|/usr/libexec/openssh/sshd-auth|/usr/sbin/sshd-session) return 0 ;;
    esac
    return 1
}

# pid_e_daemon_sshd <pid> <mainpids>: 0 (sim) so se o processo e o daemon principal do sshd, e nao uma
# sessao: executavel exatamente /usr/sbin/sshd (sshd-session e sshd-auth sao sessao) E PPid 1 ou PID
# igual a um dos MainPID listados (separados por espaco) de ssh.service/sshd.service.
pid_e_daemon_sshd() {
    local pid="$1" mainpids="$2" exe ppid
    pid_e_sshd_de_verdade "$pid" || return 1
    exe="$(readlink -f "$R/proc/$pid/exe" 2>/dev/null)" || return 1
    [ "${exe#"$R"}" = /usr/sbin/sshd ] || return 1
    ppid="$(awk '/^PPid:/ {print $2; exit}' "$R/proc/$pid/status" 2>/dev/null)" || return 1
    [ "$ppid" = 1 ] && return 0
    [[ " $mainpids " == *" $pid "* ]]
}

# portas_proc_sshd: as portas locais dos sockets TCP em LISTEN (0A) do processo PRINCIPAL do sshd (ver
# pid_e_daemon_sshd). Sockets de encaminhamento de sessao (ssh -R com GatewayPorts) pertencem a processos
# de sessao e nao sao porta de login, por isso so o daemon vale. Le direto do /proc, sem o ss, porque o
# texto do ss traz o NOME do processo (e ate um "pid=N" dentro dele), que qualquer usuario escolhe. Aqui so
# vale: PID aprovado, os inodes dos seus sockets (/proc/N/fd/*) e as linhas de /proc/net/tcp e tcp6 com
# esse inode.
portas_proc_sshd() {
    local d pid fd alvo inodes=" " arq linha local_ st inode hex mainpids
    mainpids="$(systemctl show -p MainPID --value ssh.service sshd.service 2>/dev/null | tr '\n' ' ')" || mainpids=""
    for d in "$R"/proc/[0-9]*; do
        [ -d "$d" ] || continue
        pid="${d##*/}"
        pid_e_daemon_sshd "$pid" "$mainpids" || continue
        for fd in "$d"/fd/*; do
            alvo="$(readlink "$fd" 2>/dev/null)" || continue
            if [[ "$alvo" =~ ^socket:\[([0-9]+)\]$ ]]; then inodes+="${BASH_REMATCH[1]} "; fi
        done
    done
    [ "$inodes" != " " ] || return 0
    for arq in "$R/proc/net/tcp" "$R/proc/net/tcp6"; do
        [ -r "$arq" ] || continue
        while read -r _ local_ _ st _ _ _ _ _ inode _; do
            [ "$st" = 0A ] || continue
            [[ "$inode" =~ ^[0-9]+$ ]] || continue
            [[ "$inodes" == *" $inode "* ]] || continue
            hex="${local_##*:}"
            [[ "$hex" =~ ^[0-9A-Fa-f]{1,4}$ ]] || continue
            printf '%s\n' "$((16#$hex))"
        done < <(tail -n +2 "$arq")
    done
}

# portas_ssh: uma porta por linha. E a UNIAO, sem repeticao e validada (1-65535), de tudo que indica
# onde o SSH atende: (a) "port" e (b) a porta explicita de "listenaddress" do sshd -T; (c) as portas
# em escuta do processo principal do sshd (root, /usr/sbin/sshd, PPid 1 ou MainPID do servico; nao o nome); (d) as portas de ssh.socket/sshd.socket ativos (ativacao por socket).
# Conexoes estabelecidas nao entram: o encaminhamento de uma sessao nao e porta de login.
# Liberar uma porta de SSH a mais e aceitavel; deixar de liberar a que esta em uso tranca o dono
# para fora. Se nada vier, 22.
portas_ssh() {
    local brutas="" linha campo unit p
    # (a) e (b)
    while read -r campo linha _; do
        case "$campo" in
            port) brutas+="$linha"$'\n' ;;
            listenaddress) brutas+="$(porta_de_endereco "$linha")"$'\n' ;;
        esac
    done < <(sshd -T 2>/dev/null || true)
    # (c): sockets em escuta do daemon do sshd, lidos do /proc.
    brutas+="$(portas_proc_sshd)"$'\n'
    # (d)
    for unit in ssh.socket sshd.socket; do
        if systemctl is-active --quiet "$unit" 2>/dev/null; then
            brutas+="$(systemctl show -p Listen "$unit" 2>/dev/null | grep -oE ':[0-9]+ \(Stream\)' | grep -oE '[0-9]+' || true)"$'\n'
        fi
    done
    local validas=""
    while IFS= read -r p; do
        [[ "$p" =~ ^[0-9]{1,5}$ ]] || continue
        p=$((10#$p))
        if [ "$p" -lt 1 ] || [ "$p" -gt 65535 ]; then continue; fi
        validas+="$p"$'\n'
    done < <(printf '%s' "$brutas" | sort -un)
    if [ -n "$validas" ]; then printf '%s' "$validas"; else printf '22\n'; fi
}

# Tipos de conteudo que o Caddy comprime. A lista e explicita de proposito: o stream da conversa
# (text/event-stream, web/lib/sse.js) NAO pode entrar, senao a compressao o retem e as mensagens
# deixam de chegar na hora. Por isso nada de `text/*` generico.
CADDY_TIPOS_COMPRIMIDOS=(
    'text/html' 'text/css' 'text/plain' 'text/javascript' 'application/javascript'
    'application/json' 'application/manifest+json' 'application/xml' 'image/svg+xml'
)

# A linha que puxa os enderecos dos apps publicados (lib/apps-web.sh grava os arquivos). Sem arquivo na pasta
# o Caddy so avisa no log.
CADDY_PASTA_APPS="/etc/caddy/dgclaw-apps"
CADDY_IMPORT_APPS="import $CADDY_PASTA_APPS/*.caddy"

# bloco_caddy <dominio> [tunel|publico] [porta] [importar]: o site do DG Claw. Sem o 2o argumento vale o modo atual
# (modo_tunel). A porta e a do DG Claw Web no host (padrao 8300, a mesma do --porta-painel); nao confundir
# com a 8300 de DENTRO do container de cada agente. Com o 4o argumento 1 (o Caddyfile principal), acrescenta a
# linha dos apps publicados.
bloco_caddy() {
    local modo="${2:-}" porta="${3:-$DG_PORTA_PAINEL_PADRAO}"
    if [ -z "$modo" ]; then if modo_tunel; then modo=tunel; else modo=publico; fi; fi
    printf '# DG Claw: gerado pelo install.sh. Se voce editar este arquivo, o instalador e o dgclaw atualizar\n'
    printf '# deixam a sua versao como esta (so o dgclaw dominio troca o nome do site).\n'
    caddy_bloco_site "$1" "$modo" "$porta"
    if [ "${4:-0}" = 1 ]; then printf '%s\n' "$CADDY_IMPORT_APPS"; fi
}

# caddy_bloco_site <host> <tunel|publico> <porta ou unix//caminho>: o bloco de um endereco que leva ao DG Claw Web.
# Vale para o painel (porta) e para cada app publicado (socket).
caddy_bloco_site() {
    local tipo modo="$2" destino="$3"
    case "$destino" in unix//*) ;; *) destino="127.0.0.1:$destino" ;; esac
    printf '%s {\n' "$1"
    if [ "$modo" = tunel ]; then
        # Sem IP publico o Let's Encrypt nao valida o nome: certificado da CA local do Caddy, e o
        # tunel conecta em https://127.0.0.1:443 sem verificar o certificado.
        # bind no loopback: so processos do proprio servidor (o cloudflared) alcancam o Caddy neste
        # modo, entao ninguem da rede local consegue forjar o Cf-Connecting-IP, nem com o ufw desligado.
        # So por isso e seguro confiar nele: o X-Forwarded-For passa a ser o IP real de quem acessa, e o
        # painel (que usa o ultimo valor do XFF vindo do loopback) conta o limite de tentativas de login
        # por pessoa, e nao um contador unico para todo mundo (o tunel chega sempre como 127.0.0.1).
        printf '\tbind 127.0.0.1\n\ttls internal\n'
    fi
    printf '\tencode {\n\t\tzstd\n\t\tgzip\n\t\tmatch {\n'
    for tipo in "${CADDY_TIPOS_COMPRIMIDOS[@]}"; do
        printf '\t\t\theader Content-Type %s*\n' "$tipo"
    done
    printf '\t\t}\n\t}\n'
    if [ "$modo" = tunel ]; then
        printf '\t@tunel header Cf-Connecting-IP *\n\thandle @tunel {\n\t\treverse_proxy %s {\n' "$destino"
        printf '\t\t\theader_up X-Forwarded-For {http.request.header.Cf-Connecting-IP}\n\t\t}\n\t}\n'
        printf '\thandle {\n\t\treverse_proxy %s\n\t}\n}\n' "$destino"
    else
        printf '\treverse_proxy %s\n}\n' "$destino"
    fi
}

# bloco_caddy_antigo <dominio> [porta]: o que as versoes anteriores gravavam (sem compressao). So serve para
# reconhecer um arquivo que o instalador gerou e que ninguem editou.
bloco_caddy_antigo() {
    printf '%s {\n\treverse_proxy 127.0.0.1:%s\n}\n' "$1" "${2:-$DG_PORTA_PAINEL_PADRAO}"
}

# caddy_corpo <arquivo|->: o arquivo sem comentarios nem linhas em branco, para comparar o conteudo.
caddy_corpo() { grep -v '^[[:space:]]*#' "$1" | grep -v '^[[:space:]]*$' || true; }

# caddy_dominio_do_site <arquivo>: o endereco da primeira linha de site ("<endereco> {").
caddy_dominio_do_site() {
    grep -E '^[^[:space:]#]+[[:space:]]*\{[[:space:]]*$' "$1" | head -n 1 | sed -E 's/[[:space:]]*\{[[:space:]]*$//' || true
}

# caddy_site_e_gerado <arquivo> [porta]: 0 se o conteudo e exatamente o que o instalador gera (o formato novo
# ou o antigo, com qualquer comentario no topo). Qualquer linha a mais ou a menos e personalizacao.
caddy_site_e_gerado() {
    local arq="$1" porta="${2:-$DG_PORTA_PAINEL_PADRAO}" dom corpo achada
    # A porta do reverse_proxy pode ser qualquer uma valida (1024-65535): quem troca --porta-painel numa
    # reinstalacao tem o site de antes reconhecido como gerado (e regravado), nao como personalizacao.
    # Isso so vale se o arquivo inteiro for igual ao gerado para essa porta (abaixo): qualquer outra
    # diferenca continua sendo personalizacao.
    achada="$(grep -m1 -oE 'reverse_proxy 127\.0\.0\.1:[0-9]+' "$arq" | head -n 1 | sed 's/.*://' || true)"
    if [[ "$achada" =~ ^[0-9]{4,5}$ ]] && [ "$achada" -ge 1024 ] && [ "$achada" -le 65535 ]; then porta="$achada"; fi
    dom="$(caddy_dominio_do_site "$arq")"
    [ -n "$dom" ] || return 1
    # A linha dos apps pode estar ou nao (o formato anterior nao a tinha): ela nao conta como personalizacao.
    corpo="$(caddy_corpo "$arq" | grep -vxF -- "$CADDY_IMPORT_APPS" || true)"
    # As duas variantes (publico e tunel) contam como geradas: um arquivo gerado no outro modo tem que ser
    # trocado, e nunca tratado como personalizacao (senao o tunel poderia ficar sem o bind 127.0.0.1).
    [ "$corpo" = "$(bloco_caddy "$dom" publico "$porta" | caddy_corpo -)" ] && return 0
    [ "$corpo" = "$(bloco_caddy "$dom" tunel "$porta" | caddy_corpo -)" ] && return 0
    [ "$corpo" = "$(bloco_caddy_antigo "$dom" "$porta" | caddy_corpo -)" ] && return 0
    return 1
}

# Resultado de escrever_site_caddy, para quem chama validar e recarregar:
#   CADDY_SITE_MUDOU=1 se o arquivo foi gravado; CADDY_SITE_ARQUIVO = qual; CADDY_SITE_COPIA = copia
#   do que havia antes (vazio se o arquivo nao existia), usada por caddy_restaurar_site.
CADDY_SITE_MUDOU=0
CADDY_SITE_ARQUIVO=""
CADDY_SITE_COPIA=""
CADDY_SITE_SHA=""    # sha256 do que o instalador gravou (so no encode em arquivo personalizado)
CADDY_SITE_BACKUP="" # copia durabil de antes (idem)
CADDY_SITE_IDENT=""  # "inode dono grupo modo" do arquivo gravado (idem)

# caddy_restaurar_site: desfaz a ultima escrever_site_caddy (a validacao do Caddy recusou o arquivo novo).
# Se o arquivo mudou depois de gravado pelo instalador (alguem editou no meio), nao restaura por cima: avisa.
caddy_restaurar_site() {
    local tmp
    [ "$CADDY_SITE_MUDOU" = 1 ] && [ -n "$CADDY_SITE_ARQUIVO" ] || return 0
    if [ -n "$CADDY_SITE_SHA" ]; then
        # Arquivo gravado pelo encode em site personalizado: so volta se ainda for exatamente o que gravamos
        # (arquivo comum, nao link, mesmo inode, dono, grupo, modo e conteudo). Senao alguem mexeu: preserva.
        if [ -L "$CADDY_SITE_ARQUIVO" ] || [ ! -f "$CADDY_SITE_ARQUIVO" ] \
            || [ "$(stat -c '%i %u %g %a' "$CADDY_SITE_ARQUIVO")" != "$CADDY_SITE_IDENT" ] \
            || [ "$(sha256sum <"$CADDY_SITE_ARQUIVO" | cut -d' ' -f1)" != "$CADDY_SITE_SHA" ]; then
            aviso "${CADDY_SITE_ARQUIVO#"$R"} mudou depois que o instalador o gravou; nao voltei a copia por cima para nao apagar essa edicao. A copia de antes esta em ${CADDY_SITE_BACKUP#"$R"}."
            return 0
        fi
        # Troca atomica de um arquivo preparado na mesma pasta, com o modo e o dono do original.
        tmp="$(mktemp "$(dirname "$CADDY_SITE_ARQUIVO")/.$(basename "$CADDY_SITE_ARQUIVO").XXXXXX")" || return 0
        if cp --preserve=all "$CADDY_SITE_COPIA" "$tmp" && mv -f "$tmp" "$CADDY_SITE_ARQUIVO"; then return 0; fi
        rm -f "$tmp"
        aviso "nao consegui voltar ${CADDY_SITE_ARQUIVO#"$R"} ao que era. A copia de antes esta em ${CADDY_SITE_BACKUP#"$R"}."
        return 0
    fi
    if [ -n "$CADDY_SITE_COPIA" ] && [ -f "$CADDY_SITE_COPIA" ]; then
        cp -p "$CADDY_SITE_COPIA" "$CADDY_SITE_ARQUIVO"
    else
        rm -f "$CADDY_SITE_ARQUIVO"
    fi
}

# caddy_gerar_com_encode <origem> <porta> <saida>: grava em <saida> o Caddyfile de <origem> com o bloco encode
# acrescentado logo antes do reverse_proxy, ou sai com 1 sem gravar nada quando nao da para ter certeza de
# onde ele entra. So aceita um site plano: um unico bloco de site (uma linha que abre "{" e uma que fecha "}"),
# sem blocos aninhados (handle, route, snippet), sem import, sem "encode" e com um unico reverse_proxy, na
# linha "reverse_proxy 127.0.0.1:<porta>". Qualquer outra forma continua sendo do dono e recebe so o aviso.
# O resto do arquivo sai identico, linha a linha.
caddy_gerar_com_encode() {
    local origem="$1" porta="$2" saida="$3" tipos="" tipo
    for tipo in "${CADDY_TIPOS_COMPRIMIDOS[@]}"; do tipos="$tipos $tipo"; done
    awk -v porta="$porta" -v tipos="$tipos" -v apps="$CADDY_IMPORT_APPS" '
        { linhas[NR] = $0 }
        END {
            abre = 0; fecha = 0; proxy = 0; alvo = 0; primeiro = 0; ultimo = 0
            for (n = 1; n <= NR; n++) {
                l = linhas[n]; t = l; sub(/^[ \t]+/, "", t); sub(/[ \t]+#.*$/, "", t); sub(/[ \t\r]+$/, "", t)
                if (t == "" || t ~ /^#/ || linhas[n] == apps) continue
                if (!primeiro) primeiro = n
                ultimo = n
                if (t ~ /^import([ \t]|$)/ || t ~ /^encode([ \t{]|$)/) exit 1
                if (t ~ /<</ || index(t, "`") > 0) exit 1
                q = t; if (gsub(/"/, "", q) % 2 == 1) exit 1
                if (t ~ /\{$/) { abre++; if (n != primeiro) exit 1 }
                else if (t == "}") { fecha++; lastclose = n }
                if (t ~ /reverse_proxy/) {
                    proxy++
                    if (l ~ ("^(\t|    )reverse_proxy 127\\.0\\.0\\.1:" porta "[ \t\r]*$")) alvo = n
                }
            }
            if (lastclose != ultimo) exit 1
            if (abre != 1 || fecha != 1 || proxy != 1 || alvo == 0) exit 1
            for (n = 1; n <= NR; n++) {
                if (n == alvo) {
                    match(linhas[n], /^[ \t]+/); i = substr(linhas[n], RSTART, RLENGTH)
                    print i "encode {"; print i i "zstd"; print i i "gzip"; print i i "match {"
                    q = split(tipos, tp, " ")
                    for (k = 1; k <= q; k++) print i i i "header Content-Type " tp[k] "*"
                    print i i "}"; print i "}"
                }
                print linhas[n]
            }
        }
    ' "$origem" >"$saida"
}

# caddy_acrescentar_encode <arquivo> <porta>: acrescenta o bloco encode a um Caddyfile personalizado simples.
# Devolve 0 se acrescentou (e preenche CADDY_SITE_*), 1 se o arquivo nao e do formato aceito ou algo impediu
# (nesse caso nada foi alterado e o chamador so avisa). Cuidados:
#  - link simbolico, ou arquivo que nao termina em quebra de linha, nunca sao tocados;
#  - o candidato nasce como copia do original (cp --preserve=all: modo, dono, ACL e xattr) e so o conteudo muda;
#  - as copias (a de antes, que fica, e a de restauracao) vivem em $DG_ETC/caddy-copias, pasta do root com modo
#    0700, com nomes unicos de mktemp: ninguem de fora le o conteudo e nenhum nome pode ser pre-plantado;
#  - o candidato sai da copia de antes, e a troca so acontece se o original continua igual a ela, no conteudo e
#    na identidade (inode, dono, grupo, modo, tamanho, data).
caddy_acrescentar_encode() {
    local alvo="$1" porta="$2" pasta="$DG_ETC/caddy-copias" cand durabil rest antes sha ident
    [ -f "$alvo" ] && [ ! -L "$alvo" ] || return 1
    [ "$(stat -c %h "$alvo")" = 1 ] || return 1
    [ -z "$(tail -c 1 "$alvo")" ] || return 1
    [ ! -L "$pasta" ] || return 1
    { (umask 077; mkdir -p "$pasta") && [ -d "$pasta" ] && [ ! -L "$pasta" ] && [ "$(stat -c %u "$pasta")" = 0 ] && chmod 700 "$pasta"; } 2>/dev/null || return 1
    antes="$(stat -c '%i %u %g %a %s %.9Y %.9Z' "$alvo")" || return 1
    durabil="$(mktemp "$pasta/$(basename "$alvo").antes-encode-$(date +%Y%m%d-%H%M%S).XXXXXX")" || return 1
    rest="$(mktemp "$pasta/restaurar.XXXXXX")" || { rm -f "$durabil"; return 1; }
    cand="$(mktemp "$(dirname "$alvo")/.$(basename "$alvo").XXXXXX")" || { rm -f "$durabil" "$rest"; return 1; }
    if cp --preserve=all "$alvo" "$durabil" 2>/dev/null \
        && cp --preserve=all "$alvo" "$rest" 2>/dev/null \
        && cp --preserve=all "$alvo" "$cand" 2>/dev/null \
        && caddy_gerar_com_encode "$durabil" "$porta" "$cand" \
        && sha="$(sha256sum <"$cand" | cut -d' ' -f1)" && [ -n "$sha" ] \
        && ident="$(stat -c '%i %u %g %a' "$cand")" \
        && [ "$(stat -c '%i %u %g %a %s %.9Y %.9Z' "$alvo")" = "$antes" ] \
        && cmp -s "$alvo" "$durabil" \
        && mv -f "$cand" "$alvo"; then
        CADDY_SITE_COPIA="$rest"
        CADDY_SITE_BACKUP="$durabil"
        CADDY_SITE_SHA="$sha"
        CADDY_SITE_IDENT="$ident"
        CADDY_SITE_MUDOU=1
        CADDY_SITE_ARQUIVO="$alvo"
        info "${alvo#"$R"} tem personalizacoes suas: acrescentei so o bloco de compressao (encode) e mantive o resto como estava. A copia de antes ficou em ${durabil#"$R"} (so o root le)"
        return 0
    fi
    rm -f "$cand" "$rest" "$durabil"
    return 1
}

# escrever_site_caddy <dominio> [trocar] [porta]: grava o site do DG Claw no Caddyfile proprio (quando e dele ou
# padrao) ou em conf.d/dgclaw.caddy (quando o Caddyfile tem sites de outros). Nao valida nem recarrega.
# Arquivo que ja existe e foi personalizado (diferente do que o instalador gera) nao e tocado: avisa o
# que acrescentar. Com "trocar" (dgclaw dominio), o arquivo personalizado vira copia ao lado e o bloco gerado entra no lugar.
escrever_site_caddy() {
    local copia dominio="$1" modo="${2:-}" porta="${3:-$DG_PORTA_PAINEL_PADRAO}" cf="$R/etc/caddy/Caddyfile" confd="$R/etc/caddy/conf.d/dgclaw.caddy" alvo
    CADDY_SITE_MUDOU=0
    CADDY_SITE_ARQUIVO=""
    CADDY_SITE_COPIA=""
    CADDY_SITE_SHA=""
    CADDY_SITE_BACKUP=""
    CADDY_SITE_IDENT=""
    if [ ! -f "$cf" ] || grep -q '^# DG Claw' "$cf" || caddyfile_e_padrao "$cf"; then
        alvo="$cf"
    else
        # Ja existe um Caddyfile com sites de verdade: nao se sobrescreve o que e dos outros.
        if ! grep -Eq '^[[:space:]]*import[[:space:]]+.*conf\.d/\*' "$cf"; then
            falha "o Caddyfile em ${cf#"$R"} ja tem outros sites e nao importa a pasta conf.d, entao nao tenho onde colocar o do DG Claw sem mexer no seu." \
                "acrescente a linha 'import conf.d/*' no topo do arquivo (fora de qualquer bloco) e rode ./install.sh de novo. Ele vai criar ${confd#"$R"} com o site do DG Claw."
        fi
        alvo="$confd"
        info "o Caddyfile existente foi preservado; o site do DG Claw fica em ${confd#"$R"}"
    fi

    # No conf.d/ a linha dos apps nao entra: quem a poe no Caddyfile e o `dgclaw app sincronizar`.
    local importar=0
    if [ "$alvo" = "$cf" ]; then importar=1; fi

    if [ -f "$alvo" ] && [ "$ENSAIO" != 1 ]; then
        if cmp -s "$alvo" <(bloco_caddy "$dominio" "" "$porta" "$importar"); then
            return 0
        fi
        # O Caddyfile padrao do pacote (":80 { root * /usr/share/caddy ... }") nao e personalizacao: e o que
        # o apt deixa, e o site do DG Claw o substitui (com copia para restaurar se a validacao falhar).
        if [ "$alvo" = "$cf" ] && caddyfile_e_padrao "$cf"; then
            :
        elif ! caddy_site_e_gerado "$alvo" "$porta"; then
            if [ "$modo" = trocar ]; then
                # dgclaw dominio: o arquivo editado vira copia ao lado e o bloco gerado entra no lugar. A copia fica
                # em /etc/caddy (nunca em conf.d/, que o Caddyfile importa e duplicaria o site).
                copia="$R/etc/caddy/$(basename "$alvo").antes-dominio-$(date +%Y%m%d-%H%M%S)"
                cp -p "$alvo" "$copia" \
                    || falha "nao consegui guardar uma copia de ${alvo#"$R"} em ${copia#"$R"} antes de trocar o dominio (nada foi gravado)." \
                        "confira espaco em disco e permissao de ${R}/etc/caddy e rode de novo."
                aviso "${alvo#"$R"} tinha personalizacoes suas; guardei uma copia em ${copia#"$R"} e gravei o site padrao do DG Claw com '$dominio'. Para levar as suas personalizacoes de volta, copie as linhas que quiser da copia para dentro do bloco do site em ${alvo#"$R"}, rode caddy validate --config ${cf#"$R"} --adapter caddyfile e sudo systemctl reload caddy."
            else
                # Atras de tunel o bind so no loopback e o encaminhamento do IP real (Cf-Connecting-IP) sao o que
                # impede de alcancar a origem por fora e de forjar o IP para gastar o limite de tentativas de login
                # do dono. Conferir isso num arquivo personalizado exigiria interpretar o Caddyfile inteiro (binds
                # acumulam entre blocos), entao personalizado no modo tunel nunca fica valendo: o instalador para.
                if modo_tunel; then
                    falha "o site do DG Claw em ${alvo#"$R"} tem personalizacoes suas, e no modo tunel o instalador so aceita o site que ele mesmo gera: ele precisa garantir que o Caddy escute apenas em 127.0.0.1 e que o IP real de cada visitante (Cf-Connecting-IP) chegue ao painel, senao qualquer um alcanca o painel por fora do tunel ou bloqueia o seu login com 5 tentativas erradas." \
                        "guarde uma copia do arquivo (sudo cp ${alvo#"$R"} /root/caddy-site-antes-do-tunel), apague o original (sudo rm ${alvo#"$R"}) e rode ./install.sh de novo: ele gera o site padrao do modo tunel. Depois, se quiser, leve para dentro do bloco gerado as linhas suas que nao mexem em bind, endereco do site nem reverse_proxy, e rode caddy validate --config ${cf#"$R"} --adapter caddyfile && sudo systemctl reload caddy."
                fi
                # Site personalizado so na forma simples: acrescenta apenas o bloco encode (ver caddy_acrescentar_encode).
                if caddy_acrescentar_encode "$alvo" "$porta"; then return 0; fi
                aviso "${alvo#"$R"} tem personalizacoes suas e nao foi alterado, entao o site continua sem a compressao nova (a conversa e o painel ficam mais lentos no celular). Para ligar, acrescente dentro do bloco do site, antes do reverse_proxy: encode { zstd gzip match { header Content-Type text/html* header Content-Type text/css* header Content-Type text/plain* header Content-Type text/javascript* header Content-Type application/javascript* header Content-Type application/json* header Content-Type application/manifest+json* header Content-Type application/xml* header Content-Type image/svg+xml* } } (nao use 'text/*': ele comprimiria o stream da conversa, text/event-stream, e as mensagens deixariam de chegar na hora). Depois rode: caddy validate --config ${cf#"$R"} --adapter caddyfile && sudo systemctl reload caddy"
                return 0
            fi
        fi
        CADDY_SITE_COPIA="$(mktemp)"
        cp -p "$alvo" "$CADDY_SITE_COPIA"
    fi
    bloco_caddy "$dominio" "" "$porta" "$importar" | escrever_arquivo "$alvo" 644
    if [ "$ENSAIO" != 1 ]; then mkdir -p "$R$CADDY_PASTA_APPS"; fi
    CADDY_SITE_MUDOU=1
    CADDY_SITE_ARQUIVO="$alvo"
}

# --- inotify ---------------------------------------------------------------------
# Os containers dos agentes sao criados pelo root (podman rootful, --uidmap
# 0:<uid_base>:65536) e os ucounts do kernel sao hierarquicos por user namespace: as
# instancias de inotify de dentro de cada container contam para o root do host. Cada
# agente gasta de 5 a 6. O padrao do Ubuntu 24.04 e 128; sem folga o container sai
# com codigo 255 e sem log ("Failed to create control group inotify object").

# inotify_limite: imprime o max_user_instances atual; vazio se nao der para ler.
inotify_limite() {
    local arq="$R/proc/sys/fs/inotify/max_user_instances" v=""
    if [ -r "$arq" ]; then
        v="$(tr -d '[:space:]' <"$arq" 2>/dev/null)" || v="" # arquivo que sumiu no meio: trata como ilegivel
    fi
    case "$v" in ''|0|*[!0-9]*) v="" ;; esac
    printf '%s' "$v"
}

# inotify_uso_root: imprime quantas instancias de inotify pesam no root, ou seja, as
# abertas por processos de uid 0 ou de uid >= 1000000 (a faixa dos agentes).
# E uma aproximacao POR CIMA: um fd herdado por fork conta duas vezes.
# O 2>/dev/null do find e dos awk e proposital: processo que morre durante a varredura
# faz o /proc/<pid> sumir e o find reclamar, e isso nao e erro de quem le.
inotify_uso_root() {
    local total=0 n dir pid uid
    while read -r n dir; do
        pid="${dir%/fd}"; pid="${pid##*/}"
        uid="$(awk '/^Uid:/ { print $2; exit }' "$R/proc/$pid/status" 2>/dev/null)" || uid=""
        case "$uid" in ''|*[!0-9]*) continue ;; esac
        if [ "$uid" -eq 0 ] || [ "$uid" -ge 1000000 ]; then total=$((total + n)); fi
    done < <(find "$R/proc" -mindepth 3 -maxdepth 3 -path "$R/proc/[0-9]*/fd/*" -lname 'anon_inode:inotify' -printf '%h\n' 2>/dev/null | sort | uniq -c)
    printf '%s' "$total"
}

# --- porta do painel e faixa de rede dos agentes ----------------------------------------
# porta_painel_valida <valor>: inteiro de 1024 a 65535, sem zero a esquerda.
porta_painel_valida() {
    [[ "$1" =~ ^[1-9][0-9]{3,4}$ ]] && [ "$1" -ge 1024 ] && [ "$1" -le 65535 ]
}

# faixa_rede_valida <A.B.0.0/16>: exatamente um /16 dentro de rede privada (10.0.0.0/8,
# 172.16.0.0/12 ou 192.168.0.0/16). E /16 porque cada agente ganha um /24 dentro dela.
faixa_rede_valida() {
    local oct='(0|[1-9][0-9]{0,2})' a b
    [[ "$1" =~ ^$oct\.$oct\.0\.0/16$ ]] || return 1
    a="${BASH_REMATCH[1]}"; b="${BASH_REMATCH[2]}"
    [ "$a" -le 255 ] && [ "$b" -le 255 ] || return 1
    case "$a" in
        10) return 0 ;;
        172) [ "$b" -ge 16 ] && [ "$b" -le 31 ] ;;
        192) [ "$b" -eq 168 ] ;;
        *) return 1 ;;
    esac
}

# faixa_rede_exigir <valor> <origem>: falha com exemplo se a faixa nao serve. <origem> diz de onde
# veio o valor (a opcao --faixa-rede ou o dgclaw.env), para a pessoa saber onde corrigir.
faixa_rede_exigir() {
    faixa_rede_valida "$1" && return 0
    falha "a faixa de rede '$1' ($2) nao serve: precisa ser um /16 com os dois ultimos numeros 0, dentro de rede privada (10.x.0.0/16, 172.16 a 172.31.x.0/16 ou 192.168.0.0/16)." \
        "use por exemplo --faixa-rede 10.91.0.0/16. Cada agente ganha uma rede /24 dentro dessa faixa, por isso ela tem que ser /16."
}

# porta_painel_reservada <porta>: se a porta e do proprio DG Claw (o runner do Admin, 4300; as faixas
# de portas dos agentes, 4311 a 4399 de runner e 8311 a 8399 de painel; e as que o agentes.json e o
# portas.tsv ja reservaram, inclusive de agente parado), imprime quem a reserva e sai com 0.
# Sai com 1 (sem imprimir) se esta livre para o painel. Painel e Admin na mesma porta deixariam o
# proxy do usuario alcancar o runner direto.
porta_painel_reservada() {
    local p="$1"
    if [ "$p" = 4300 ]; then printf 'o runner do Admin do DG Claw'; return 0; fi
    if [ "$p" -ge 4311 ] && [ "$p" -le 4399 ]; then printf 'a faixa de portas dos runners dos agentes (4311 a 4399)'; return 0; fi
    if [ "$p" -ge 8311 ] && [ "$p" -le 8399 ]; then printf 'a faixa de portas dos paineis dos agentes (8311 a 8399)'; return 0; fi
    if [ -f "$DG_ETC/portas.tsv" ] && awk -F'\t' -v p="$p" '$2 == p || $3 == p {f = 1} END {exit !f}' "$DG_ETC/portas.tsv"; then
        printf 'um agente que ja tem essa porta reservada em %s' "${DG_ETC#"$R"}/portas.tsv"; return 0
    fi
    if [ -s "$DG_AGENTES_JSON" ] && command -v jq >/dev/null 2>&1 \
        && jq -e --arg p "$p" '.agentes[]? | select((.porta_painel // "" | tostring) == $p or ((.runner // "") | sub("^.*:"; "")) == $p)' "$DG_AGENTES_JSON" >/dev/null 2>&1; then
        printf 'um agente registrado em %s' "${DG_AGENTES_JSON#"$R"}"; return 0
    fi
    return 1
}

# porta_painel_exigir <valor> <origem>: o mesmo para a porta do DG Claw Web.
porta_painel_exigir() {
    local quem
    if porta_painel_valida "$1" && quem="$(porta_painel_reservada "$1")"; then
        falha "a porta do painel '$1' ($2) e reservada ao DG Claw: $quem." \
            "escolha outra porta, por exemplo --porta-painel 8300 (o padrao) ou --porta-painel 8400. Ficam reservadas a 4300, de 4311 a 4399 e de 8311 a 8399."
    fi
    porta_painel_valida "$1" && return 0
    falha "a porta do painel '$1' ($2) nao serve: precisa ser um numero inteiro de 1024 a 65535." \
        "use por exemplo --porta-painel 8300 (o padrao) ou --porta-painel 8400."
}

# faixa_rede_efetiva / porta_painel_efetiva: imprimem o valor valido que a CLI deve usar, vindo do
# dgclaw.env ja carregado (carregar_env_dgclaw) ou do padrao. Valor estranho no arquivo e erro:
# criar rede ou apontar o proxy com um valor adivinhado seria pior que parar.
faixa_rede_efetiva() {
    local v="${DGCLAW_FAIXA_REDE:-$DG_FAIXA_REDE_PADRAO}"
    faixa_rede_exigir "$v" "DGCLAW_FAIXA_REDE em $DG_ETC/dgclaw.env"
    printf '%s' "$v"
}
porta_painel_efetiva() {
    local v="${DGCLAW_PORTA_PAINEL:-$DG_PORTA_PAINEL_PADRAO}"
    porta_painel_exigir "$v" "DGCLAW_PORTA_PAINEL em $DG_ETC/dgclaw.env"
    printf '%s' "$v"
}

# url_base_painel: o endereco do painel como a pessoa abre (https://dominio, ou o local sem dominio).
url_base_painel() {
    if [ -n "${DGCLAW_DOMINIO:-}" ]; then printf 'https://%s' "$DGCLAW_DOMINIO"
    else printf 'http://127.0.0.1:%s' "$(porta_painel_efetiva)"; fi
}

# modo_proxy_existente: o dgclaw.env (ja carregado) diz que o HTTPS fica com um proxy que ja existia?
modo_proxy_existente() { [ "${DGCLAW_PROXY_EXISTENTE:-0}" = 1 ]; }

# ip_para_inteiro <A.B.C.D>: imprime o IPv4 como inteiro de 32 bits.
ip_para_inteiro() {
    local a b c d
    IFS=. read -r a b c d <<<"$1"
    printf '%s' "$(( (a << 24) | (b << 16) | (c << 8) | d ))"
}

# cidr_sobrepoe <A.B.C.D[/N]> <A.B.C.D[/N]>: sai com 0 se os dois blocos se sobrepoem. Conta de
# prefixo de verdade (compara os bits da rede), nunca comparacao de texto: 10.91.5.0/24 esta dentro
# de 10.91.0.0/16, e 10.9.0.0/16 NAO esta dentro de 10.91.0.0/16 mesmo comecando igual.
# Sem /N vale /32 (rota de maquina unica). Entrada que nao e IPv4 sai com 2.
cidr_sobrepoe() {
    local re='^([0-9]{1,3}(\.[0-9]{1,3}){3})(/([0-9]{1,2}))?$' ip1 ip2 l1 l2 menor mascara
    [[ "$1" =~ $re ]] || return 2
    ip1="${BASH_REMATCH[1]}"; l1="${BASH_REMATCH[4]:-32}"
    [[ "$2" =~ $re ]] || return 2
    ip2="${BASH_REMATCH[1]}"; l2="${BASH_REMATCH[4]:-32}"
    [ "$l1" -le 32 ] && [ "$l2" -le 32 ] || return 2
    menor="$l1"; if [ "$l2" -lt "$menor" ]; then menor="$l2"; fi
    if [ "$menor" -eq 0 ]; then return 0; fi
    mascara=$(( (0xFFFFFFFF << (32 - menor)) & 0xFFFFFFFF ))
    [ $(( $(ip_para_inteiro "$ip1") & mascara )) -eq $(( $(ip_para_inteiro "$ip2") & mascara )) ]
}

# --- trechos para quem ja tem proxy (nginx, Caddy proprio, tunel Cloudflare) -----------------
# Maior upload que o DG Claw Web aceita: DGCLAW_WEB_MAX_UPLOAD_MB (padrao 50, web/lib/config.js)
# mais 64 KB de folga do multipart (web/lib/uploads.js). O nginx recusa por padrao qualquer corpo
# acima de 1 MB, entao sem client_max_body_size os anexos do chat falhariam com 413. 100m dobra o
# padrao do Web: quem subir o limite dele para ate 100 MB nao esbarra no nginx.
LIMITE_UPLOAD_NGINX="100m"

# trecho_proxy_nginx <dominio> <porta>: o bloco server para colar no nginx, e o que fazer com ele.
# Cabecalhos: o Web confia em X-Forwarded-For (o ULTIMO valor, o que o nginx acrescenta),
# X-Forwarded-Proto (cookie Secure e conferencia de Origin) e Host/X-Forwarded-Host (Origin tem que
# bater com o endereco que o navegador usa). Upgrade/Connection levam o WebSocket dos paineis
# (/p/<agente>/); proxy_buffering off e os 3600s deixam o chat em streaming correr sem cortar.
# Com o terceiro argumento "app" (endereco de um app publicado): arquivo proprio por endereco, para nao substituir o
# site do painel, e o limite de envio de 1 GB que o Web aceita nos apps.
trecho_proxy_nginx() {
    local dominio="$1" destino="$2" arquivo=dgclaw limite="$LIMITE_UPLOAD_NGINX" cache="" xfh="" entrada=""
    case "$destino" in unix:*) ;; *) destino="127.0.0.1:$destino" ;; esac
    # A resposta de um app e de um pedido autenticado: o nginx nao pode guarda-la e entregar a outro visitante.
    # shellcheck disable=SC2016 # o $host e do nginx
    if [ "${3:-}" = app ]; then arquivo="dgclaw-app-$dominio"; limite=1g; cache="    proxy_cache off;
    proxy_request_buffering off;
"
        xfh='
        proxy_set_header X-Forwarded-Host $host;'
        # O caminho de entrada leva o codigo de uso unico na query: fica fora do log de acesso.
        entrada="
    location = /__dgclaw/entrar {
        access_log off;
        proxy_pass http://$destino;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-Host \$host;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
"; fi
    cat <<FIM
server {
    listen 80;
    server_name $dominio;

    client_max_body_size $limite;
$cache
$entrada
    location / {
        proxy_pass http://$destino;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;$xfh
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }
}
FIM
    cat <<FIM

Para usar: salve esse bloco em /etc/nginx/sites-available/$arquivo, ligue com
  ln -s /etc/nginx/sites-available/$arquivo /etc/nginx/sites-enabled/$arquivo
confira e recarregue com
  nginx -t && systemctl reload nginx
e peca o HTTPS com
  certbot --nginx -d $dominio
(o certbot acrescenta o listen 443 sozinho; depois dele o \$scheme passa a valer https). Se o seu nginx
fica atras de outro proxy que ja termina o HTTPS (Cloudflare em modo flexivel, por exemplo), troque
\$scheme por https na linha X-Forwarded-Proto.
FIM
}

# trecho_proxy_cloudflare <dominio> <porta>: as linhas do ingress do cloudflared e o comando do DNS.
trecho_proxy_cloudflare() {
    local dominio="$1" porta="$2"
    cat <<FIM
No config.yml do seu tunel, dentro de "ingress:" e antes da ultima regra (service: http_status:404):
  - hostname: $dominio
    service: http://127.0.0.1:$porta

Depois aponte o nome para o tunel e reinicie o cloudflared:
  cloudflared tunnel route dns <nome-do-tunel> $dominio
  systemctl restart cloudflared
FIM
}

# imprimir_trechos_proxy <dominio> <porta>: os dois trechos, com titulo, para a mensagem final do
# instalador e para o `dgclaw dominio`.
imprimir_trechos_proxy() {
    printf '\n   --- Se o seu proxy e o nginx ---\n\n'
    trecho_proxy_nginx "$1" "$2" | sed 's/^/   /'
    printf '\n   --- Se voce usa um tunel da Cloudflare ---\n\n'
    trecho_proxy_cloudflare "$1" "$2" | sed 's/^/   /'
}

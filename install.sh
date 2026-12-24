#!/usr/bin/env bash
# install.sh: instala o DG Claw v1 no servidor (o "host").
#
#   sudo ./install.sh --usuario <nome> [--dominio <dominio>] [--provedor claude|codex]
#                     [--proxy-existente | --sem-proxy-existente] [--porta-painel <N>]
#                     [--faixa-rede <A.B.0.0/16>]
#                     [--senha-stdin] [--novo-primeiro-acesso]
#                     [--atras-de-tunel] [--sem-tunel]
#                     [--ensaio] [--com-imagem] [--sem-imagem] [--ajuda]
#
# O padrao e NAO pedir senha: o instalador gera um link de primeiro acesso (uso unico, vale
# 30 min) e a pessoa cadastra a senha no navegador. Assim a senha nunca aparece no terminal
# (que pode estar projetado numa aula). Quem quiser mesmo pode mandar a senha pelo STDIN
# (nunca por argumento, que aparece no `ps` e no historico do shell); a senha nunca e impressa.
#
# O que ele faz, nesta ordem (cada passo imprime o que esta fazendo):
#   1. confere a maquina (Ubuntu, root, memoria, disco, portas 80 e 443) e a faixa de rede dos agentes
#   2. instala os pacotes (podman, Caddy, Node 22, git, jq, ufw...)
#   3. escolhe o endereco (dominio) do painel
#   4. copia o DG Claw para /opt/dgclaw/app
#   5. configura o Caddy (HTTPS automatico)
#   6. configura o firewall (ufw para fora, cerca de rede para os containers)
#   7. guarda o usuario e o HASH da senha do painel
#   8. liga o DG Claw Web
#   9. liga o Admin, o agente de sistema que cria os outros agentes
#  10. manda construir a imagem dos agentes, em segundo plano
#  11. testa de ponta a ponta e da o primeiro boot ao Admin
#
# Servidor que ja tem nginx, Caddy proprio ou tunel nas portas 80 e 443: use --proxy-existente.
# O instalador nao instala nem configura Caddy e nao mexe no ufw; o DG Claw Web escuta so em
# 127.0.0.1:<porta do painel> e, no fim, o instalador imprime o trecho para colar no seu proxy.
# O modo e a porta ficam no dgclaw.env (DGCLAW_PROXY_EXISTENTE, DGCLAW_PORTA_PAINEL) e valem nas
# proximas execucoes e em `dgclaw atualizar`; --sem-proxy-existente volta ao modo normal.
# --faixa-rede muda a faixa de IPs das redes dos agentes (padrao 10.89.0.0/16) para quem ja tem
# podman ou docker usando essa faixa; fica em DGCLAW_FAIXA_REDE e nao muda com agentes criados.
#
# Rodar de novo e seguro: o que ja esta feito e so conferido, nada duplica, e os
# segredos que ja existem nao sao trocados. `--ensaio` mostra o que seria feito
# sem mudar nada.
#
# Tudo fica dentro de funcoes e `main` e chamada na ultima linha: se o arquivo
# chegar cortado, o bash nao executa meio script.
#
# Variaveis de teste (so valem com DGCLAW_RAIZ definida, para rodar numa raiz falsa):
#   DGCLAW_RAIZ=<pasta>          prefixa /etc, /opt, /var, /usr/local
#   DGCLAW_PULAR_CHECAGENS=1     pula root, Ubuntu, memoria, disco e portas
#   DGCLAW_TESTAR_PORTAS=1       com a linha de cima, confere as portas mesmo assim (usa o `ss` falso)
#                                A faixa de rede NUNCA e pulada: ela roda com `podman` e `ip` falsos.
#   DGCLAW_SENHA_HASH_CMD=<exe>  troca o gerador de hash (le a senha no STDIN)
# Vale sempre: DGCLAW_ESPERA_CERT=<segundos> (padrao 90) espera pelo certificado HTTPS.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

USUARIO=""
DOMINIO_ARG=""
PROVEDOR_ARG=""
ARG_ENSAIO=0
SEM_IMAGEM=1
SENHA=""
ARG_SENHA_STDIN=0
ARG_NOVO_PRIMEIRO_ACESSO=0
ARG_PROXY_EXISTENTE=""   # "" = nao informado, 1 = --proxy-existente, 0 = --sem-proxy-existente
ARG_PROXY_EXISTENTE_AMBAS=0
ARG_PORTA_PAINEL=""
PORTA_APPS=""
ARG_FAIXA_REDE=""
PROXY_EXISTENTE=0
PORTA_PAINEL=""
FAIXA_REDE=""
PRIMEIRO_ACESSO_TOKEN=""
SENHA_NOVA=0
DOMINIO=""
PROVEDOR=""
VERSAO=""
LOG_INSTALAR=""
TUNEL_ARG=""   # 1 = --atras-de-tunel, 0 = --sem-tunel, vazio = mantem o que o dgclaw.env diz
TUNEL=0        # modo de tunel valendo nesta rodada (resolvido em escolher_dominio)

uso() {
    cat <<'FIM'
Uso: sudo ./install.sh --usuario <nome> [opcoes]

Instala o DG Claw neste servidor: painel com HTTPS, Admin e a base para criar agentes.

  --usuario <nome>      usuario para entrar no painel (obrigatorio)
  --dominio <dominio>   endereco proprio (padrao: um endereco gratuito, escolhido sozinho)
  --atras-de-tunel      servidor sem IP publico, com o acesso de fora por um tunel (Cloudflare):
                        exige --dominio, usa certificado interno do Caddy e nao abre as portas 80 e 443
  --sem-tunel           desliga o modo de tunel gravado por uma instalacao anterior
  --provedor claude|codex
                        com qual assinatura o Admin trabalha (padrao: o que estiver logado aqui)
  --proxy-existente     para servidor que ja tem nginx, Caddy ou tunel nas portas 80 e 443: nao instala
                        Caddy, nao mexe no ufw, deixa o DG Claw Web so em 127.0.0.1 e mostra no fim o
                        trecho para o seu proxy. Exige --dominio. Fica valendo nas proximas execucoes
  --sem-proxy-existente volta ao modo normal (Caddy do DG Claw) numa nova execucao
  --porta-painel <N>    porta local do DG Claw Web, de 1024 a 65535 (padrao 8300)
  --faixa-rede <A.B.0.0/16>
                        faixa de IPs das redes dos agentes (padrao 10.89.0.0/16). Se a maquina ja tem
                        podman ou docker em uso, escolha outra, por exemplo 10.91.0.0/16. Nao muda
                        depois que ha agentes criados
  --senha-stdin         le a senha do painel do STDIN (sem esperar; erro se vier vazia ou curta)
  --novo-primeiro-acesso
                        gera um link de primeiro acesso novo mesmo que o painel ja tenha senha
                        (a senha antiga vale ate o link ser usado)
  --ensaio              mostra o que faria, passo a passo, sem mudar nada
  --com-imagem          adianta a preparacao dos agentes em segundo plano (opcional)
  --sem-imagem          prepara so o painel e o Admin (padrao; agentes depois pelo painel)
  --ajuda               mostra esta ajuda

Senha do painel: o padrao e nao informar nenhuma. No fim, o instalador mostra um link de
primeiro acesso (uso unico, vale 30 minutos): voce abre, cadastra a senha no navegador e ja
entra no painel. Se o link expirar, gere outro com: sudo dgclaw primeiro-acesso
Se preferir definir a senha aqui (minimo 12 caracteres), ela entra pelo STDIN, nunca na linha
de comando, e nunca e mostrada de volta:
  - num terminal, o script pergunta (Enter pula e gera o link);
  - por um pipe: leia a senha sem eco e mande para o script, por exemplo
        read -rs SENHA; printf '%s\n' "$SENHA" | sudo ./install.sh --usuario voce
  - com --senha-stdin, a senha e obrigatoria no STDIN.
Ao rodar de novo, se nenhuma senha chegar, a atual continua valendo.
FIM
}

# --- argumentos -----------------------------------------------------------------
parse_args() {
    while [ $# -gt 0 ]; do
        case "$1" in
            --usuario)  [ $# -ge 2 ] || arg_sem_valor "$1"; USUARIO="$2"; shift 2 ;;
            --usuario=*) USUARIO="${1#*=}"; shift ;;
            --dominio)  [ $# -ge 2 ] || arg_sem_valor "$1"; DOMINIO_ARG="$2"; shift 2 ;;
            --dominio=*) DOMINIO_ARG="${1#*=}"; shift ;;
            --provedor) [ $# -ge 2 ] || arg_sem_valor "$1"; PROVEDOR_ARG="$2"; shift 2 ;;
            --provedor=*) PROVEDOR_ARG="${1#*=}"; shift ;;
            --proxy-existente)
                if [ "$ARG_PROXY_EXISTENTE" = 0 ]; then ARG_PROXY_EXISTENTE_AMBAS=1; fi
                ARG_PROXY_EXISTENTE=1; shift ;;
            --sem-proxy-existente)
                if [ "$ARG_PROXY_EXISTENTE" = 1 ]; then ARG_PROXY_EXISTENTE_AMBAS=1; fi
                ARG_PROXY_EXISTENTE=0; shift ;;
            --porta-painel) [ $# -ge 2 ] || arg_sem_valor "$1"; [ -n "$2" ] || arg_sem_valor "$1"; ARG_PORTA_PAINEL="$2"; shift 2 ;;
            --porta-painel=*) ARG_PORTA_PAINEL="${1#*=}"; [ -n "$ARG_PORTA_PAINEL" ] || arg_sem_valor "--porta-painel"; shift ;;
            --faixa-rede) [ $# -ge 2 ] || arg_sem_valor "$1"; [ -n "$2" ] || arg_sem_valor "$1"; ARG_FAIXA_REDE="$2"; shift 2 ;;
            --faixa-rede=*) ARG_FAIXA_REDE="${1#*=}"; [ -n "$ARG_FAIXA_REDE" ] || arg_sem_valor "--faixa-rede"; shift ;;
            --atras-de-tunel) TUNEL_ARG=1; shift ;;
            --sem-tunel) TUNEL_ARG=0; shift ;;
            --ensaio)   ARG_ENSAIO=1; shift ;;
            --senha-stdin) ARG_SENHA_STDIN=1; shift ;;
            --novo-primeiro-acesso) ARG_NOVO_PRIMEIRO_ACESSO=1; shift ;;
            --com-imagem) SEM_IMAGEM=0; shift ;;
            --sem-imagem) SEM_IMAGEM=1; shift ;;
            --ajuda|-h|--help) uso; exit 0 ;;
            *) printf 'Nao deu certo: nao conheco a opcao "%s".\nO que fazer: rode ./install.sh --ajuda para ver as opcoes.\n' "$1" >&2; exit 1 ;;
        esac
    done
}

# Antes de carregar lib/comum.sh ainda nao existe a funcao `falha`.
arg_sem_valor() {
    printf 'Nao deu certo: a opcao %s precisa de um valor.\nO que fazer: rode ./install.sh --ajuda para ver o formato.\n' "$1" >&2
    exit 1
}

validar_args() {
    # As duas flags opostas so aparecem juntas por engano; o ultimo valor ganharia em silencio.
    if [ "$ARG_PROXY_EXISTENTE_AMBAS" = 1 ]; then
        falha "--proxy-existente e --sem-proxy-existente foram usadas juntas." \
            "use so uma: --proxy-existente para ficar atras do seu nginx/tunel, --sem-proxy-existente para voltar ao Caddy do DG Claw."
    fi
    [ -n "$USUARIO" ] || falha "faltou dizer o usuario do painel (--usuario)." \
        "rode de novo com --usuario <nome>, por exemplo: sudo ./install.sh --usuario maria"
    [[ "$USUARIO" =~ ^[A-Za-z0-9._-]{1,32}$ ]] || falha "o usuario '$USUARIO' tem caracteres que nao posso aceitar." \
        "use de 1 a 32 caracteres entre letras, numeros, ponto, hifen e sublinhado."
    if [ -n "$DOMINIO_ARG" ]; then
        [[ "$DOMINIO_ARG" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || falha "o dominio '$DOMINIO_ARG' nao parece um endereco valido." \
            "use so o nome, sem https:// e sem barra, por exemplo: painel.minhaempresa.com.br"
    fi
    case "$PROVEDOR_ARG" in
        ""|claude|codex) ;;
        *) falha "o provedor '$PROVEDOR_ARG' nao existe." "use --provedor claude ou --provedor codex." ;;
    esac
    if [ -n "$ARG_PORTA_PAINEL" ]; then porta_painel_exigir "$ARG_PORTA_PAINEL" "opcao --porta-painel"; fi
    if [ -n "$ARG_FAIXA_REDE" ]; then faixa_rede_exigir "$ARG_FAIXA_REDE" "opcao --faixa-rede"; fi
}

# resolver_opcoes_rede: decide o modo, a porta do painel e a faixa de rede que valem nesta execucao.
# A opcao da linha de comando vence; sem ela vale o que a instalacao anterior gravou no dgclaw.env
# (o modo e "grudento": quem instalou atras de um proxy nao precisa repetir a flag em cada
# atualizacao); sem nada, o padrao. Roda DEPOIS de carregar lib/comum.sh, porque env_valor depende
# do DG_ETC que vem de la.
resolver_opcoes_rede() {
    local v
    if [ -n "$ARG_PROXY_EXISTENTE" ]; then
        PROXY_EXISTENTE="$ARG_PROXY_EXISTENTE"
    else
        v="$(env_valor DGCLAW_PROXY_EXISTENTE)"
        case "$v" in
            ""|0) PROXY_EXISTENTE=0 ;;
            1) PROXY_EXISTENTE=1 ;;
            *) falha "DGCLAW_PROXY_EXISTENTE='$v' em ${DG_ETC#"$R"}/dgclaw.env nao e 0 nem 1." \
                   "corrija a linha para DGCLAW_PROXY_EXISTENTE=1 (atras de proxy) ou =0, ou rode com --proxy-existente / --sem-proxy-existente." ;;
        esac
    fi
    if [ -n "$ARG_PORTA_PAINEL" ]; then
        PORTA_PAINEL="$ARG_PORTA_PAINEL"
    else
        PORTA_PAINEL="$(env_valor DGCLAW_PORTA_PAINEL)"
        PORTA_PAINEL="${PORTA_PAINEL:-$DG_PORTA_PAINEL_PADRAO}"
        porta_painel_exigir "$PORTA_PAINEL" "DGCLAW_PORTA_PAINEL em ${DG_ETC#"$R"}/dgclaw.env"
    fi
    # Porta dos apps publicados: nao tem opcao propria, e nunca a mesma do painel.
    PORTA_APPS="$(env_valor DGCLAW_PORTA_APPS)"
    PORTA_APPS="${PORTA_APPS:-$DG_PORTA_APPS_PADRAO}"
    porta_painel_valida "$PORTA_APPS" || falha "DGCLAW_PORTA_APPS='$PORTA_APPS' em ${DG_ETC#"$R"}/dgclaw.env nao e uma porta valida." \
        "corrija a linha, por exemplo DGCLAW_PORTA_APPS=$DG_PORTA_APPS_PADRAO, ou apague-a."
    PORTA_APPS="$(porta_apps_escolher "$PORTA_APPS" "$PORTA_PAINEL")" || falha "nao achei porta livre para os apps." "libere a porta $DG_PORTA_APPS_PADRAO e rode de novo."
    if [ -n "$ARG_FAIXA_REDE" ]; then
        FAIXA_REDE="$ARG_FAIXA_REDE"
    else
        FAIXA_REDE="$(env_valor DGCLAW_FAIXA_REDE)"
        FAIXA_REDE="${FAIXA_REDE:-$DG_FAIXA_REDE_PADRAO}"
        faixa_rede_exigir "$FAIXA_REDE" "DGCLAW_FAIXA_REDE em ${DG_ETC#"$R"}/dgclaw.env"
    fi
    # --proxy-existente nao instala Caddy; --atras-de-tunel depende do Caddy (certificado interno no
    # loopback). Com os dois valores finais ja resolvidos (argumento ou dgclaw.env), os dois ligados
    # juntos nao tem como funcionar: para aqui, antes de mexer em qualquer coisa.
    if [ -n "$TUNEL_ARG" ]; then v="$TUNEL_ARG"; elif [ "$(env_valor DGCLAW_ATRAS_DE_TUNEL)" = 1 ]; then v=1; else v=0; fi
    if [ "$PROXY_EXISTENTE" = 1 ] && [ "$v" = 1 ]; then
        falha "--proxy-existente e --atras-de-tunel estao ligados ao mesmo tempo (por opcao ou gravados em ${DG_ETC#"$R"}/dgclaw.env), e um exclui o outro: o primeiro nao instala o Caddy, e o segundo depende do Caddy para o certificado interno." \
            "use so um dos dois. Para ficar com o seu proxy e desligar o tunel gravado, rode com --sem-tunel; para ficar com o tunel do DG Claw e desligar o proxy gravado, rode com --sem-proxy-existente."
    fi
}

# --- utilidades -----------------------------------------------------------------

# env_valor <VARIAVEL>: le um valor do dgclaw.env sem dar `source` (o arquivo e so dado).
env_valor() {
    [ -f "$DG_ETC/dgclaw.env" ] || return 0
    sed -n "s/^$1=//p;T;q" "$DG_ETC/dgclaw.env"
}

# fonte_tem <caminho relativo>: o arquivo existe no repo que esta sendo instalado?
# Olha a pasta de origem (e nao /opt/dgclaw/app) porque no ensaio nada foi copiado.
fonte_tem() { [ -e "$SCRIPT_DIR/$1" ]; }

# executar_log <comando...>: como `executar`, mas a saida longa (apt, npm) vai para
# o instalar.log e, se falhar, mostra o fim dele. Nada de ruido de apt na tela.
executar_log() {
    if [ "$ENSAIO" = 1 ]; then
        printf '   [ensaio] %s\n' "$*"
        return 0
    fi
    local rc=0
    printf '\n$ %s\n' "$*" >>"$LOG_INSTALAR"
    "$@" </dev/null >>"$LOG_INSTALAR" 2>&1 || rc=$?
    if [ "$rc" -ne 0 ]; then
        printf '\n--- ultimas linhas de %s ---\n' "$LOG_INSTALAR" >&2
        tail -n 15 "$LOG_INSTALAR" >&2
        falha "o comando '$*' terminou com codigo $rc." \
            "leia as linhas acima (o registro completo esta em ${LOG_INSTALAR#"$R"}); depois rode ./install.sh de novo, e seguro repetir."
    fi
}

# npm_em <pasta> <argumentos do npm...>: roda o npm DENTRO da pasta (mais confiavel
# que --prefix para `ci` e `run`), com a saida no registro.
npm_em() {
    local dir="$1"; shift
    if [ "$ENSAIO" = 1 ]; then
        printf '   [ensaio] (cd %s && npm %s)\n' "$dir" "$*"
        return 0
    fi
    # shellcheck disable=SC2016 # $1 e $@ sao do bash -c, nao deste shell
    executar_log bash -c 'cd "$1" && shift && exec npm "$@"' _ "$dir" "$@"
}

criar_pasta() { executar install -d -m "$1" "$2"; }

# ligar_unidade <unidade>: recarrega o systemd e liga a unidade ao boot.
# Se ela ja estava rodando (reexecucao), o novo codigo so vale depois de reiniciar:
# reinicia quando e seguro, e avisa quando nao e (o Admin pode ser quem esta rodando isto).
ligar_unidade() {
    local unidade="$1" modo="${2:-reiniciar}"
    executar systemctl daemon-reload
    executar systemctl enable "$unidade"
    if systemctl is-active --quiet "$unidade"; then
        if [ "$modo" = reiniciar ]; then
            executar systemctl restart "$unidade"
        else
            aviso "$unidade ja estava rodando e continua com o codigo anterior. Para usar o novo: systemctl restart $unidade"
        fi
    else
        executar systemctl start "$unidade"
    fi
}

tem_jq() { command -v jq >/dev/null 2>&1; }

# --- senha ---------------------------------------------------------------------
tem_senha_guardada() {
    local hash=""
    [ -s "$DG_ETC/web.env" ] || return 1
    hash="$(sed -n "s/^DGCLAW_PANEL_PASSWORD_HASH='\(.*\)'$/\1/p;T;q" "$DG_ETC/web.env")"
    [[ "$hash" == scrypt\$* ]]
}

ler_senha() {
    local linha="" confirma=""
    if [ "$ARG_SENHA_STDIN" = 1 ]; then
        if [ "$ENSAIO" = 1 ]; then
            info "(ensaio) a senha do painel nao e lida."
            return 0
        fi
        if IFS= read -r linha; then :; fi
        [ -n "${linha%$'\r'}" ] || falha "a opcao --senha-stdin foi usada, mas a senha nao chegou pelo STDIN (veio vazia)." \
            "mande a senha pelo STDIN: read -rs SENHA; printf '%s\n' \"\$SENHA\" | sudo ./install.sh --usuario $USUARIO --senha-stdin"
    elif [ -t 0 ]; then
        if [ "$ENSAIO" = 1 ]; then
            info "(ensaio) a senha do painel nao e pedida."
            return 0
        fi
        local dica="digite a senha do painel (minimo 12 caracteres), ou Enter para receber um link de primeiro acesso"
        if tem_senha_guardada; then dica="digite a senha do painel (minimo 12 caracteres), ou Enter para manter a atual"; fi
        read -rsp "   $dica: " linha || true # EOF no terminal = Enter vazio
        printf '\n' >&2
        if [ -n "$linha" ]; then
            read -rsp "   repita a senha: " confirma || true
            printf '\n' >&2
            [ "$linha" = "$confirma" ] || falha "as duas senhas digitadas sao diferentes." "rode ./install.sh de novo e digite a mesma senha nas duas vezes."
        fi
    else
        # Pipe antigo (printf senha | ./install.sh): tenta uma linha, por 2 segundos. Nada chegou
        # (vazio, EOF, /dev/null, timeout) = segue sem senha, com link de primeiro acesso.
        if [ "$ENSAIO" = 1 ]; then
            info "(ensaio) a senha do painel nao e lida."
            return 0
        fi
        if IFS= read -r -t 2 linha; then :; fi
    fi
    SENHA="${linha%$'\r'}"
    if [ -n "$SENHA" ] && [ "${#SENHA}" -lt 12 ]; then
        falha "a senha tem ${#SENHA} caracteres e o minimo e 12." \
            "escolha uma senha maior (uma frase curta serve) e rode ./install.sh de novo, ou nao informe senha para receber o link de primeiro acesso."
    fi
}

# --- 1. checagens ---------------------------------------------------------------
pular_checagens() { [ -n "$R" ] && [ "${DGCLAW_PULAR_CHECAGENS:-}" = 1 ]; }

# porta_painel_e_nossa <nome do processo> <porta> <pid>: quem escuta na porta do painel e o DG Claw Web
# de uma instalacao anterior? Aqui "nosso" quer dizer: processo node, a unidade dgclaw-web ativa, a
# porta igual a que o dgclaw.env anterior guardou (8300 se nao guardou nada) e o PID do processo
# dentro da unidade dgclaw-web.service (lido em $R/proc/<pid>/cgroup). Sem o PID, ou sem o cgroup,
# nao e nosso: outro node na mesma porta nao pode passar por painel. Sem tudo isso a porta e de outro
# programa, e seguir derrubaria o painel logo depois de instalar.
porta_painel_e_nossa() {
    local anterior apps pid="${3:-}"
    [ "$1" = node ] || return 1
    systemctl is-active --quiet dgclaw-web.service || return 1
    anterior="$(env_valor DGCLAW_PORTA_PAINEL)"
    apps="$(env_valor DGCLAW_PORTA_APPS)"
    [ "$2" = "${anterior:-$DG_PORTA_PAINEL_PADRAO}" ] || [ "$2" = "$apps" ] || return 1
    case "$pid" in ''|*[!0-9]*) return 1 ;; esac
    [ -r "$R/proc/$pid/cgroup" ] || return 1
    # Caminho exato da unidade de sistema (ou um subcaminho dela): unidade com sufixo no nome ou
    # unidade de usuario homonima (user.slice/.../dgclaw-web.service) nao e o painel.
    grep -Eq '^[0-9]+:[^:]*:/system\.slice/dgclaw-web\.service(/.*)?$' "$R/proc/$pid/cgroup"
}

# apt-get update que falha (tipicamente um repositorio de terceiro fora do ar ou sem chave valida,
# alheio ao DG Claw) nao derruba a instalacao: vira aviso. Quem decide se falta algo e o
# apt-get install seguinte, que aborta com a mensagem dele se o pacote realmente nao existe.
atualizar_indice_apt() {
    if [ "$ENSAIO" = 1 ]; then
        printf '   [ensaio] apt-get update\n'
        return 0
    fi
    local rc=0
    printf '\n$ apt-get update\n' >>"$LOG_INSTALAR"
    apt-get update </dev/null >>"$LOG_INSTALAR" 2>&1 || rc=$?
    if [ "$rc" -ne 0 ]; then
        aviso "o 'apt-get update' terminou com codigo $rc (algum repositorio do servidor, que nao e do DG Claw, falhou). Sigo com a instalacao; se faltar algum pacote, o proximo passo avisa. Detalhes em ${LOG_INSTALAR#"$R"}."
    fi
}

checar_portas() {
    # Imagens Ubuntu mínimas podem vir sem ss. A checagem precisa preparar a
    # ferramenta antes de usá-la, sem obrigar o dono a voltar ao terminal.
    if ! command -v ss >/dev/null 2>&1; then
        criar_pasta 750 "$DG_LOG"
        atualizar_indice_apt
        executar_log apt-get install -y --no-install-recommends iproute2
    fi
    local linhas loc proc porta nome pid ocupadas="" painel_ocupado="" alheias="" escolhida
    linhas="$(ss -ltnpH 2>/dev/null)" || falha "nao consegui rodar 'ss -ltnp' para ver as portas em uso." \
        "instale o pacote iproute2 (apt-get install -y iproute2) e rode de novo."
    while read -r _ _ _ loc _ proc; do
        [ -n "$loc" ] || continue
        porta="${loc##*:}"
        nome="$(printf '%s' "$proc" | sed -n 's/.*users:(("\([^"]*\)".*/\1/p')"
        pid="$(printf '%s' "$proc" | sed -n 's/.*pid=\([0-9][0-9]*\).*/\1/p')"
        if [ "$porta" = "$PORTA_PAINEL" ]; then
            if ! porta_painel_e_nossa "$nome" "$porta" "$pid"; then
                painel_ocupado="${nome:-processo que nao consegui identificar}"
            fi
            continue
        fi
        if [ "$porta" != 80 ] && [ "$porta" != 443 ]; then
            porta_painel_e_nossa "$nome" "$porta" "$pid" || alheias="$alheias $porta"
            continue
        fi
        if [ "$PROXY_EXISTENTE" = 1 ]; then
            # Modo proxy: quem ocupa a 80/443 e justamente o proxy que vai receber o DG Claw.
            aviso "a porta $porta esta com ${nome:-um processo que nao consegui identificar}. Tudo bem: com --proxy-existente ela continua com o seu proxy, e o DG Claw fica so em 127.0.0.1:$PORTA_PAINEL."
            continue
        fi
        # Caddy na 80/443 e o nosso proprio servidor de uma instalacao anterior.
        if [ "$nome" = caddy ]; then continue; fi
        ocupadas="$ocupadas porta $porta (${nome:-processo que nao consegui identificar});"
    done <<<"$linhas"
    if [ -n "$ocupadas" ]; then
        falha "estas portas ja estao em uso:$ocupadas" \
            "o HTTPS do painel precisa das portas 80 e 443. Pare o programa que as usa (por exemplo: systemctl stop nginx apache2), ou use outro servidor para ele; depois rode de novo. Se voce quer MANTER esse programa (nginx, Caddy ou tunel) como porta de entrada, rode com --proxy-existente."
    fi
    if [ -n "$painel_ocupado" ]; then
        falha "a porta $PORTA_PAINEL, que o DG Claw Web usa em 127.0.0.1, ja esta em uso por $painel_ocupado." \
            "escolha outra porta livre e rode de novo, por exemplo: --porta-painel 8400. Para ver quem usa: ss -ltnp | grep :$PORTA_PAINEL"
    fi
    escolhida="$(porta_apps_escolher "$PORTA_APPS" "$PORTA_PAINEL" "$alheias")" ||
        falha "nao achei porta livre para os apps dos agentes." "libere a porta $DG_PORTA_APPS_PADRAO e rode de novo. Para ver quem usa: ss -ltnp"
    if [ "$escolhida" != "$PORTA_APPS" ]; then
        aviso "a porta $PORTA_APPS ja esta em uso; os apps dos agentes vao usar a 127.0.0.1:$escolhida."
        PORTA_APPS="$escolhida"
    fi
    if [ "$PROXY_EXISTENTE" = 1 ]; then
        ok "porta $PORTA_PAINEL livre em 127.0.0.1 (as portas 80 e 443 ficam com o seu proxy)"
    else
        ok "portas 80 e 443 livres (ou ja do Caddy) e porta $PORTA_PAINEL livre para o painel"
    fi
}

# --- 1b. faixa de rede dos agentes ------------------------------------------------
# agentes_existem: o agentes.json tem algum agente de verdade (tipo "agente", nao o Admin)?
agentes_existem() {
    [ -s "$DG_AGENTES_JSON" ] || return 1
    grep -q '"tipo"[[:space:]]*:[[:space:]]*"agente"' "$DG_AGENTES_JSON"
}

# sugerir_faixa <subnets ocupadas, separadas por espaco>: a primeira faixa /16 livre, tentando
# 10.91 a 10.99, depois 172.16 a 172.31 e por fim 192.168.0.0. Sai com 1 (sem imprimir nada) se
# todas estao ocupadas: nunca sugere uma faixa que a propria checagem recusaria.
sugerir_faixa() {
    local f s livre
    local candidatas=() n
    for n in 91 92 93 94 95 96 97 98 99; do candidatas+=("10.$n.0.0/16"); done
    for n in 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30 31; do candidatas+=("172.$n.0.0/16"); done
    candidatas+=("192.168.0.0/16")
    for f in "${candidatas[@]}"; do
        livre=1
        for s in $1; do
            if cidr_sobrepoe "$s" "$f"; then livre=0; break; fi
        done
        if [ "$livre" = 1 ]; then printf '%s' "$f"; return 0; fi
    done
    return 1
}

# agente_registrado <slug>: o agentes.json tem um agente (tipo "agente") com esse slug?
agente_registrado() {
    [ -s "$DG_AGENTES_JSON" ] || return 1
    if tem_jq; then
        jq -e --arg s "$1" '[.agentes[]? | select(.tipo == "agente" and .slug == $s)] | length > 0' "$DG_AGENTES_JSON" >/dev/null 2>&1
    else
        grep -q "\"slug\"[[:space:]]*:[[:space:]]*\"$1\"" "$DG_AGENTES_JSON"
    fi
}

# rede_e_nossa <nome> <label dgclaw.v1>: a rede do podman e do DG Claw v1? Sim se tem o label
# dgclaw.v1=1 (o que o dgclaw agente criar poe), se e a sonda do teste de isolamento, ou se e
# exatamente dgclaw-<slug> de um agente do agentes.json (redes criadas antes do label). Outro sistema
# pode ter redes que tambem comecam com "dgclaw-" (dgclaw-net-*): essas NAO sao nossas e entram na
# checagem de conflito como qualquer outra.
rede_e_nossa() {
    [ "$2" = 1 ] && return 0
    [ "$1" = dgclaw-sonda ] && return 0
    [[ "$1" == dgclaw-?* ]] && agente_registrado "${1#dgclaw-}"
}

# checar_faixa_rede: antes de mexer em qualquer coisa, confere que a faixa dos agentes
# (1) nao troca de lugar debaixo de agentes que ja existem e (2) nao pisa em rede de outro sistema
# (podman fora do DG Claw, docker, VPN, a rede do provedor). Duas redes na mesma faixa fazem o
# trafego dos agentes ir parar no lugar errado, e isso so aparece depois, como erro estranho.
# NAO e pulada em pular_checagens: nos testes roda com `podman` e `ip` falsos no PATH.
checar_faixa_rede() {
    passo "Conferindo a faixa de rede dos agentes ($FAIXA_REDE)"
    local anterior nome linha subs iface rotulo resto s dev destino i
    local ifaces_dg=" " subs_dg=" " fora_dg="" conflitos="" vistas=""
    local -a campos
    anterior="$(env_valor DGCLAW_FAIXA_REDE)"
    anterior="${anterior:-$DG_FAIXA_REDE_PADRAO}"

    if agentes_existem && [ "$anterior" != "$FAIXA_REDE" ]; then
        falha "os agentes que ja existem estao na faixa $anterior e voce pediu $FAIXA_REDE." \
            "trocar a faixa exige recriar a rede de cada agente, e eu nao faco isso em silencio. Rode de novo sem --faixa-rede (ou com --faixa-rede $anterior). Se precisa mesmo da faixa nova, remova os agentes antes (sudo dgclaw agente remover <agente> guarda a casa em /var/lib/dgclaw/aposentados/) e instale de novo."
    fi

    if command -v podman >/dev/null 2>&1; then
        while IFS= read -r nome; do
            [ -n "$nome" ] || continue
            if ! linha="$(podman network inspect "$nome" --format '{{range .Subnets}}{{.Subnet}} {{end}}|{{.NetworkInterface}}|{{index .Labels "dgclaw.v1"}}' 2>&1)"; then
                aviso "nao consegui ler a rede '$nome' do podman ($(printf '%s' "$linha" | head -n 1)), entao nao conferi se ela pisa na faixa $FAIXA_REDE."
                continue
            fi
            subs="${linha%%|*}"; resto="${linha#*|}"
            iface="${resto%%|*}"; rotulo="${resto#*|}"
            iface="${iface//[[:space:]]/}"; rotulo="${rotulo//[[:space:]]/}"
            if rede_e_nossa "$nome" "$rotulo"; then
                # Rede de agente do DG Claw v1: o que importa e se ela esta dentro da faixa pedida.
                ifaces_dg+="$iface "
                subs_dg+="$subs "
                if [ "$nome" = dgclaw-sonda ]; then continue; fi
                for s in $subs; do
                    [[ "$s" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/ ]] || continue
                    if ! cidr_sobrepoe "$s" "$FAIXA_REDE"; then fora_dg+=" $nome ($s);"; fi
                done
                continue
            fi
            for s in $subs; do
                [[ "$s" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/ ]] || continue
                vistas+=" $s"
                if cidr_sobrepoe "$s" "$FAIXA_REDE"; then conflitos+=" a rede '$nome' do podman usa $s;"; fi
            done
        done < <(podman network ls --format '{{.Name}}')
    else
        info "o podman ainda nao esta instalado, entao nao ha redes dele para conferir."
    fi

    if [ -n "$fora_dg" ]; then
        falha "ja existem redes de agentes do DG Claw fora da faixa $FAIXA_REDE:$fora_dg" \
            "trocar a faixa exige recriar os agentes, e eu nao faco isso em silencio. Rode de novo sem --faixa-rede (ou com a faixa em que eles estao), ou remova os agentes antes (sudo dgclaw agente remover <agente>)."
    fi

    if command -v ip >/dev/null 2>&1; then
        local rotas
        if rotas="$(ip -4 route show 2>&1)"; then
            while IFS= read -r linha; do
                read -ra campos <<<"$linha"
                destino="${campos[0]:-}"
                [[ "$destino" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+(/[0-9]+)?$ ]] || continue
                dev=""
                for ((i = 1; i + 1 < ${#campos[@]}; i++)); do
                    if [ "${campos[$i]}" = dev ]; then dev="${campos[$((i + 1))]}"; break; fi
                done
                # Rota de uma rede de agente que o DG Claw ja criou: e nossa, por interface ou por sub-rede.
                if [ -n "$dev" ] && [[ "$ifaces_dg" == *" $dev "* ]]; then continue; fi
                if [[ "$subs_dg" == *" $destino "* ]]; then continue; fi
                vistas+=" $destino"
                if cidr_sobrepoe "$destino" "$FAIXA_REDE"; then
                    conflitos+=" a rota $destino${dev:+ (interface $dev)} ja ocupa parte dela;"
                fi
            done <<<"$rotas"
        else
            aviso "nao consegui rodar 'ip -4 route show' ($(printf '%s' "$rotas" | head -n 1)), entao nao conferi as rotas contra a faixa $FAIXA_REDE."
        fi
    else
        aviso "o comando ip nao existe nesta maquina, entao nao conferi as rotas contra a faixa $FAIXA_REDE."
    fi

    if [ -n "$conflitos" ]; then
        local sugestao
        if sugestao="$(sugerir_faixa "$vistas")"; then
            sugestao="escolha uma faixa livre e rode de novo, por exemplo: --faixa-rede $sugestao."
        else
            sugestao="nao achei nenhuma faixa /16 privada livre entre 10.91 a 10.99, 172.16 a 172.31 e 192.168.0.0, porque rotas e redes largas (uma VPN em 10.0.0.0/8, por exemplo) cobrem tudo. Libere uma faixa ou use outra maquina."
        fi
        falha "a faixa $FAIXA_REDE ja e usada por outro sistema:$conflitos" \
            "$sugestao Para ver o que esta ocupado: ip -4 route; podman network ls."
    fi
    ok "faixa $FAIXA_REDE livre (cada agente ganha uma rede /24 dentro dela)"
}

# Confere a versao do sistema lendo "$R/etc/os-release" (em producao R e vazio, entao e o
# /etc/os-release de sempre). Fica separada para os testes poderem exercitar so esta parte.
checar_versao_so() {
    local so
    [ -r "$R/etc/os-release" ] || falha "nao achei /etc/os-release, entao nao sei qual sistema e este." "o DG Claw v1 instala em Ubuntu 22.04, 24.04 ou 26.04."
    # shellcheck source=/dev/null
    so="$(. "$R/etc/os-release" && printf '%s %s' "${ID:-?}" "${VERSION_ID:-?}")"
    # 22.04 e 24.04 sao as versoes testadas. O 26.04 ja instalou do comeco ao fim (imersao de
    # 17/10/2026), entao entra com aviso e sem pergunta: a pessoa ja criou a VPS e vai instalar
    # de qualquer jeito. Outras versoes seguem recusadas ate alguem testar.
    case "$so" in
        "ubuntu 22.04"|"ubuntu 24.04") ok "sistema: $so" ;;
        "ubuntu 26.04")
            ok "sistema: $so"
            aviso "O DG Claw foi feito e testado no Ubuntu 24.04. O 26.04 tem funcionado, mas pode apresentar alguma instabilidade. Vou instalar mesmo assim." ;;
        *) falha "este sistema e '$so' e o DG Claw v1 so instala em Ubuntu 22.04, 24.04 ou 26.04." \
               "crie um servidor com Ubuntu 24.04 e rode o instalador nele." ;;
    esac
}

# checar_cpu: o Claude Code (Bun) exige SSE4.2 em x86_64. CPU generica de hipervisor (kvm64) nao tem.
# Sem /proc/cpuinfo legivel, ou fora do x86_64, nao confere nada e segue.
checar_cpu() {
    local arq="${DGCLAW_ARQUITETURA:-$(uname -m)}" cpuinfo="$R/proc/cpuinfo" flags
    [ "$arq" = x86_64 ] || return 0
    [ -r "$cpuinfo" ] || return 0
    flags="$(grep -m1 '^flags' "$cpuinfo" 2>/dev/null)" || flags=""
    [ -n "$flags" ] || return 0
    if [[ " $flags " == *" sse4_2 "* ]]; then ok "CPU com SSE4.2"; return 0; fi
    if [ "$PROVEDOR" = claude ]; then
        falha "a CPU deste servidor nao tem o recurso SSE4.2, e o Claude Code (que o Admin e os agentes usam) exige esse recurso para rodar." \
            "no hipervisor, troque o tipo de CPU desta maquina virtual para host (passthrough) ou x86-64-v2 ou superior, e reinicie a maquina. No Proxmox: Hardware > Processors > Type = host. Depois rode o instalador de novo. Se voce usa o Codex, rode com --provedor codex."
    fi
    aviso "a CPU deste servidor nao tem o recurso SSE4.2, entao o Claude Code nao roda aqui (nem no Admin, nem nos agentes que usarem Claude). Com o Codex segue normal. Para usar o Claude, troque o tipo de CPU da maquina virtual para host ou x86-64-v2 ou superior."
}

checar_maquina() {
    passo "Conferindo a maquina"
    if pular_checagens; then
        # Raiz falsa dos testes: o resto e pulado, mas a versao do sistema ainda vale conferir
        # quando o teste forneceu um os-release.
        if [ -r "$R/etc/os-release" ]; then checar_versao_so; fi
        # Os testes das portas usam o `ss` falso: so entram se o teste pedir.
        if [ "${DGCLAW_TESTAR_PORTAS:-}" = 1 ]; then checar_portas; fi
        info "checagens da maquina puladas (teste com raiz falsa)."
        return 0
    fi
    local mem_kb disco_kb
    checar_versao_so
    [ "$(id -u)" -eq 0 ] || falha "o instalador precisa rodar como root (voce e o usuario $(id -un))." \
        "rode com sudo: sudo ./install.sh --usuario $USUARIO"
    ok "rodando como root"
    mem_kb="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)"
    # 2 GB de RAM aparecem como ~1,9 GB na conta, porque o kernel reserva uma parte.
    [ "${mem_kb:-0}" -ge 1887436 ] || falha "a memoria e de $(( ${mem_kb:-0} / 1024 )) MB e o minimo e 2 GB." \
        "use um servidor com pelo menos 2 GB de RAM (o ideal para varios agentes e 4 GB)."
    ok "memoria: $(( mem_kb / 1024 )) MB"
    disco_kb="$(df -Pk / | awk 'NR==2 {print $4}')"
    [ "${disco_kb:-0}" -ge 15728640 ] || falha "o disco tem $(( ${disco_kb:-0} / 1048576 )) GB livres e o minimo e 15 GB." \
        "libere espaco em / ou use um servidor com disco maior (a imagem dos agentes ocupa varios GB)."
    ok "disco livre: $(( disco_kb / 1048576 )) GB"
    checar_portas
}

# --- 2. pacotes -----------------------------------------------------------------
pacote_instalado() {
    local st
    st="$(dpkg -s "$1" 2>/dev/null)" || return 1
    [[ "$st" == *"Status: install ok installed"* ]]
}

# baixar_chave <url> <destino.gpg>: baixa a chave do repositorio e converte para o formato do apt.
# Fica em /usr/share/keyrings e cada repositorio aponta so para a SUA chave (signed-by).
baixar_chave() {
    local url="$1" destino="$2" tmp
    if [ -s "$destino" ]; then
        ok "chave ja existe: ${destino#"$R"}"
        return 0
    fi
    if [ "$ENSAIO" = 1 ]; then
        printf '   [ensaio] baixaria %s e gravaria %s\n' "$url" "${destino#"$R"}"
        return 0
    fi
    mkdir -p "$(dirname "$destino")"
    tmp="$(mktemp)"
    curl --proto '=https' --tlsv1.2 -fsSL -o "$tmp" "$url" \
        || { rm -f "$tmp"; falha "nao consegui baixar a chave do repositorio em $url." "confira se o servidor tem internet (curl -I https://deb.nodesource.com) e rode de novo."; }
    gpg --dearmor --yes -o "$destino" "$tmp" \
        || { rm -f "$tmp"; falha "o gpg nao conseguiu converter a chave baixada de $url." "rode de novo; se repetir, o repositorio pode estar fora do ar."; }
    rm -f "$tmp"
    chmod 644 "$destino"
}

instalar_pacotes() {
    passo "Instalando os pacotes"
    local base=(curl ca-certificates gnupg openssh-client) faltam=() p
    local todos=(podman uidmap git jq ufw dnsutils rsync python3 build-essential)
    # Atras de um proxy existente quem manda no HTTPS e no firewall de entrada e a pessoa: nada de
    # Caddy nem de ufw instalados por nos (os demais pacotes sao os mesmos).
    if [ "$PROXY_EXISTENTE" = 1 ]; then todos=(podman uidmap git jq dnsutils rsync python3 build-essential); fi
    local precisa_caddy=0 precisa_node=0 repos_novos=0
    local chave_caddy="$R/usr/share/keyrings/caddy-stable-archive-keyring.gpg"
    local lista_caddy="$R/etc/apt/sources.list.d/caddy-stable.list"
    local chave_node="$R/usr/share/keyrings/nodesource.gpg"
    local lista_node="$R/etc/apt/sources.list.d/nodesource.list"

    criar_pasta 750 "$DG_LOG"

    atualizar_indice_apt
    for p in "${base[@]}"; do pacote_instalado "$p" || faltam+=("$p"); done
    if [ "${#faltam[@]}" -gt 0 ]; then
        executar_log env DEBIAN_FRONTEND=noninteractive apt-get install -y "${faltam[@]}"
    fi

    # Rede dos containers rootless: o podman 4 (22.04 e 24.04) usa o slirp4netns e o podman 5
    # (26.04) usa o passt. Cada um so entra se o apt conhece, porque versao nova do Ubuntu pode
    # tirar o slirp4netns do repositorio; sem nenhum dos dois o agente nao tem rede.
    if apt-cache show slirp4netns >/dev/null 2>&1; then todos+=(slirp4netns); fi
    if apt-cache show passt >/dev/null 2>&1; then todos+=(passt); fi
    case " ${todos[*]} " in
        *" slirp4netns "*|*" passt "*) ;;
        *) falha "o apt nao conhece nem o pacote slirp4netns nem o passt, e um dos dois e a rede dos agentes." \
               "rode apt-get update e confira com: apt-cache policy slirp4netns passt. Se nenhum aparecer, use um servidor com Ubuntu 24.04." ;;
    esac

    if [ "$PROXY_EXISTENTE" != 1 ] && ! pacote_instalado caddy; then precisa_caddy=1; fi
    local major
    major="$(node -v 2>/dev/null | sed -n 's/^v\([0-9]*\)\..*/\1/p')" || major=""
    if [ "${major:-0}" -lt 22 ]; then precisa_node=1; fi

    if [ "$precisa_caddy" = 1 ]; then
        baixar_chave "https://dl.cloudsmith.io/public/caddy/stable/gpg.key" "$chave_caddy"
        if [ ! -s "$lista_caddy" ]; then
            printf 'deb [signed-by=/usr/share/keyrings/caddy-stable-archive-keyring.gpg] https://dl.cloudsmith.io/public/caddy/stable/deb/debian any-version main\n' \
                | escrever_arquivo "$lista_caddy" 644
            repos_novos=1
        fi
        todos+=(caddy)
    elif [ "$PROXY_EXISTENTE" = 1 ]; then
        info "modo proxy existente: o Caddy e o ufw nao sao instalados (e, se ja existirem, ficam como estao)."
    else
        ok "caddy ja instalado"
    fi
    if [ "$precisa_node" = 1 ]; then
        baixar_chave "https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key" "$chave_node"
        if [ ! -s "$lista_node" ]; then
            printf 'deb [signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main\n' \
                | escrever_arquivo "$lista_node" 644
            repos_novos=1
        fi
        todos+=(nodejs)
    else
        ok "Node ${major} ja instalado"
    fi
    if [ "$repos_novos" = 1 ]; then atualizar_indice_apt; fi

    faltam=()
    for p in "${todos[@]}"; do
        # nodejs ja instalado em versao velha precisa ser atualizado, nao pulado.
        if [ "$p" = nodejs ] && [ "$precisa_node" = 1 ]; then faltam+=("$p"); continue; fi
        pacote_instalado "$p" || faltam+=("$p")
    done
    if [ "${#faltam[@]}" -gt 0 ]; then
        info "instalando: ${faltam[*]} (a saida completa vai para ${LOG_INSTALAR#"$R"})"
        executar_log env DEBIAN_FRONTEND=noninteractive apt-get install -y "${faltam[@]}"
    else
        ok "todos os pacotes ja estao instalados"
    fi
    # O apt-get update tolerante (atualizar_indice_apt) pode ter deixado o indice do NodeSource sem
    # atualizar, e o apt-get install de um nodejs ja instalado sai com sucesso sem trocar a versao.
    # Por isso o Node e conferido depois de instalar, antes de qualquer coisa que dependa dele.
    if [ "$precisa_node" = 1 ] && [ "$ENSAIO" != 1 ]; then
        major="$(node -v 2>/dev/null | sed -n 's/^v\([0-9]*\)\..*/\1/p')" || major=""
        if [ "${major:-0}" -lt 22 ]; then
            falha "depois de instalar os pacotes, o Node do servidor continua na versao ${major:-ausente}, e o DG Claw precisa da 22 ou mais. O mais provavel e o 'apt-get update' ter falhado para o repositorio do NodeSource (veja o aviso acima e ${LOG_INSTALAR#"$R"})." \
                  "confira a internet e o repositorio (cat /etc/apt/sources.list.d/nodesource.list; apt-get update); depois rode ./install.sh de novo, e seguro repetir."
        fi
    fi
}

# --- 2b. rede dos containers: netavark em modo iptables -------------------------------
# No Ubuntu 26.04 (podman 5.7, netavark 1.16) o netavark usa nftables por padrao e cria a
# `table inet netavark`. O ufw tem politica FORWARD DROP na tabela `ip filter`, e um pacote
# encaminhado precisa ser aceito por TODAS as cadeias base do hook forward: o ACCEPT do netavark
# nao adianta e nenhum container sai para a internet. No 24.04 o netavark ja usa iptables e a cerca
# do lib/firewall.sh foi desenhada para isso; forcar o modo iptables e inofensivo la.
configurar_rede_containers() {
    passo "Ajustando a rede dos containers (netavark em modo iptables)"
    local conf_dir="$R/etc/containers/containers.conf.d"
    local nosso="$conf_dir/50-dgclaw-firewall-iptables.conf" f linha definidos="" divergentes=""

    # Configuracao do dono nunca e sobreposta: se qualquer arquivo ja define firewall_driver
    # (inclusive o padrao da distribuicao), o nosso nao e gravado.
    for f in "$R/etc/containers/containers.conf" "$conf_dir"/*.conf "$R/usr/share/containers/containers.conf"; do
        [ -f "$f" ] || continue
        [ "$f" = "$nosso" ] && continue
        # Qualquer linha nao comentada que cite firewall_driver conta como "o dono definiu", com ou
        # sem aspas na chave e com qualquer aspa no valor (TOML aceita as duas). So e "iptables" quando
        # o valor sai com seguranca e e exatamente iptables; o resto (outro valor, ou nao identificado)
        # nao e sobreposto e vira aviso com o arquivo e a linha.
        linha="$(grep -nE '^[[:space:]]*[^#[:space:]]' "$f" | grep 'firewall_driver' | tail -n 1)" || linha=""
        [ -n "$linha" ] || continue
        definidos="$definidos ${f#"$R"}"
        if [[ "${linha#*:}" =~ ^[[:space:]]*[\"\']?firewall_driver[\"\']?[[:space:]]*=[[:space:]]*(\"iptables\"|\'iptables\')[[:space:]]*(#.*)?$ ]]; then
            continue
        fi
        divergentes="$divergentes ${f#"$R"}:${linha%%:*} (${linha#*:})"
    done

    if [ -e "$nosso" ]; then
        if grep -Eq '^[[:space:]]*firewall_driver[[:space:]]*=[[:space:]]*"iptables"' "$nosso"; then
            ok "${nosso#"$R"} ja esta no lugar"
        else
            aviso "${nosso#"$R"} ja existe com outro conteudo e eu nao mexi nele. Sem firewall_driver = \"iptables\" ali, no Ubuntu 26.04 os containers dos agentes podem ficar sem internet por causa do ufw. Confira o arquivo e deixe nele: [network] firewall_driver = \"iptables\""
        fi
        if [ -n "$divergentes" ]; then
            aviso "firewall_driver diferente de iptables tambem em:$divergentes. Nao mexi (e configuracao sua), mas com ele os containers dos agentes podem ficar sem internet por causa do ufw. Troque por \"iptables\" se faltar rede nos agentes."
        fi
    elif [ -n "$divergentes" ]; then
        aviso "firewall_driver ja definido por voce em:$divergentes. Nao gravei o meu arquivo nem mexi nesses. Com um driver diferente de iptables, no Ubuntu 26.04 os containers dos agentes ficam sem internet por causa do ufw. Troque por: firewall_driver = \"iptables\""
    elif [ -n "$definidos" ]; then
        ok "firewall_driver ja e iptables em:$definidos"
    else
        printf '[network]\nfirewall_driver = "iptables"\n' | escrever_arquivo "$nosso" 644
        ok "gravei ${nosso#"$R"} (firewall_driver = iptables)"
    fi

    # A tabela antiga so sai quando o driver efetivo e iptables: ai um container que suba durante a
    # migracao ja cria regras em iptables e nao depende dela. Com driver do dono diferente (ou
    # arquivo nosso com outro conteudo), a tabela e a rede viva dos containers e fica onde esta.
    if [ -z "$divergentes" ] && { [ ! -e "$nosso" ] || grep -Eq '^[[:space:]]*firewall_driver[[:space:]]*=[[:space:]]*"iptables"' "$nosso"; }; then
        migrar_tabela_netavark
    fi
}

# Apaga a `table inet netavark` que sobrou do modo nftables, para o netavark recriar as regras em
# iptables. So apaga quando da para ter certeza de que nenhum container esta usando a rede: se a
# listagem falha, ou se algum container esta em qualquer estado fora de parado, preserva a tabela.
migrar_tabela_netavark() {
    command -v nft >/dev/null 2>&1 || return 0
    nft list table inet netavark >/dev/null 2>&1 || return 0
    local lista="" erro="" rc=0 nome estado ocupados="" outros=0 slugs=""
    erro="$(mktemp)"
    lista="$(podman ps -a --format '{{.Names}} {{.State}}' 2>"$erro")" || rc=$?
    if [ "$rc" -ne 0 ]; then
        aviso "existe a tabela inet netavark (regras antigas do netavark em nftables), mas 'podman ps -a' falhou (codigo $rc: $(head -c 300 "$erro" | tr '\n' ' ')), entao nao apaguei nada. Resolva o erro do podman e rode ./install.sh de novo."
        rm -f "$erro"
        return 0
    fi
    rm -f "$erro"
    while read -r nome estado; do
        [ -n "$nome" ] || continue
        case "$estado" in exited|created|configured|stopped) continue ;; esac
        ocupados="$ocupados $nome"
        case "$nome" in
            dgclaw-*) slugs="$slugs ${nome#dgclaw-}" ;;
            *) outros=1 ;;
        esac
    done <<<"$lista"
    if [ -z "$ocupados" ]; then
        executar nft delete table inet netavark
        info "apaguei a tabela inet netavark, que sobrou do modo nftables; o netavark recria as regras em iptables."
        return 0
    fi
    aviso "existe a tabela inet netavark (regras antigas do netavark em nftables) e estes containers nao estao parados:$ocupados. Por isso nao apaguei a tabela, e os containers podem continuar sem internet ate a troca. Para trocar: (1) pare cada agente com: sudo dgclaw agente parar <slug>${slugs:+ (agentes aqui:$slugs)}; (2) rode sudo ./install.sh de novo; (3) ligue de novo com: sudo dgclaw agente iniciar <slug>.${outros:+ Os containers que nao sao do DG Claw tambem precisam estar parados para a tabela sair.}"
}

# instalar_ffmpeg: o painel gera a miniatura de video e de foto com o ffmpeg do servidor. E so a previa,
# entao nunca derruba a instalacao: se o apt falhar, avisa o que rodar e segue. Idempotente (ja instalado
# nao mexe em nada) e nao reinicia servico nenhum: o painel acha o ffmpeg na hora de gerar a miniatura.
instalar_ffmpeg() {
    if pacote_instalado ffmpeg || [ -x "$R/usr/bin/ffmpeg" ] || [ -x "$R/usr/local/bin/ffmpeg" ]; then
        ok "ffmpeg ja instalado (miniaturas de video e foto)"
        return 0
    fi
    if [ "$ENSAIO" = 1 ]; then
        printf '   [ensaio] apt-get install -y ffmpeg\n'
        return 0
    fi
    info "instalando o ffmpeg (miniaturas de video e foto no painel)"
    local rc=0
    printf '\n$ apt-get install -y ffmpeg\n' >>"$LOG_INSTALAR"
    env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ffmpeg </dev/null >>"$LOG_INSTALAR" 2>&1 || rc=$?
    if [ "$rc" -ne 0 ]; then
        aviso "nao consegui instalar o ffmpeg (apt terminou com codigo $rc; detalhes em ${LOG_INSTALAR#"$R"}). O resto da instalacao segue; so as miniaturas de video e foto ficam sem previa ate resolver. Rode: apt-get install -y ffmpeg"
    else
        ok "ffmpeg instalado"
    fi
    return 0
}

# novnc_estado: le o estado real do pacote novnc no dpkg e guarda em NOVNC_ESTADO uma palavra: ok, ausente, estranho ou erro.
# (Sem subshell: o chamador le tambem NOVNC_STATUS e NOVNC_DESEJO.)
# Em NOVNC_STATUS fica o Status literal, so com letras minusculas, espaco e hifen (o texto sai num aviso).
# `ok` = instalado e configurado (desejo install ou hold). `ausente` = sem registro, removido ou so com
# configuracao restante. `estranho` = qualquer estado intermediario (instalacao interrompida, a reinstalar).
# `erro` = o dpkg-query falhou por outro motivo.
novnc_estado() {
    local saida rc=0 desejo marca estado
    NOVNC_STATUS=""; NOVNC_DESEJO=""; NOVNC_ESTADO=""
    # shellcheck disable=SC2016
    saida="$(LC_ALL=C dpkg-query -W -f='${Status}' novnc 2>&1)" || rc=$?
    if [ "$rc" -ne 0 ]; then
        case "$saida" in
            *"no packages found"*) NOVNC_ESTADO=ausente ;;
            *) NOVNC_ESTADO=erro ;;
        esac
        return 0
    fi
    read -r desejo marca estado <<<"$saida"
    NOVNC_STATUS="$(printf '%s' "$saida" | tr -cd 'a-z -')"
    if [ "$estado" = installed ] && [ "$marca" = ok ] && { [ "$desejo" = install ] || [ "$desejo" = hold ]; }; then
        NOVNC_DESEJO="$desejo"
        NOVNC_ESTADO=ok
    elif [ "$estado" = not-installed ] || [ "$estado" = config-files ]; then
        NOVNC_ESTADO=ausente
    else
        NOVNC_ESTADO=estranho
    fi
}

# instalar_novnc: a Tela do agente e servida pelo Web a partir dos arquivos do noVNC deste servidor, porque
# codigo vindo do agente nao executa na origem do painel. Sem o pacote a Tela nao abre, mas nunca derruba a
# instalacao: tudo vira aviso. Idempotente e sem reiniciar servico.
# O instalador olha o estado real do pacote no dpkg e so chama o apt quando o pacote esta ausente e nao ha nada
# em /usr/share/novnc. Pacote retido (hold) fica como esta; instalacao interrompida e pasta que ja existe sao
# orientadas pela secao "Reparo do noVNC" de docs/TELA-DO-AGENTE.md, nunca mexidas aqui.
instalar_novnc() {
    novnc_estado
    case "$NOVNC_ESTADO" in
        ok)
            if [ "$NOVNC_DESEJO" = hold ]; then
                ok "noVNC ja instalado e retido (hold), a retencao foi mantida (a Tela confere os arquivos do pacote ao ser aberta)"
            else
                ok "noVNC ja instalado (a Tela confere os arquivos do pacote ao ser aberta)"
            fi
            return 0
            ;;
        estranho)
            aviso "o pacote noVNC esta num estado que o instalador nao mexe (Status: $NOVNC_STATUS). Veja a secao Reparo do noVNC em docs/TELA-DO-AGENTE.md. O resto da instalacao segue; so a Tela do agente nao abre ate resolver."
            return 0
            ;;
        erro)
            aviso "nao deu para consultar o estado do pacote noVNC no dpkg. Veja a secao Reparo do noVNC em docs/TELA-DO-AGENTE.md. O resto da instalacao segue; so a Tela do agente pode ficar sem abrir."
            return 0
            ;;
    esac
    # Qualquer coisa ja existente no caminho (pasta, mesmo vazia, arquivo ou link) bloqueia o apt daqui: o apt roda
    # como root, e uma pasta que outra conta controla poderia ser trocada durante a extracao do pacote.
    if [ -L "$R/usr/share/novnc" ] || [ -e "$R/usr/share/novnc" ]; then
        aviso "existe um /usr/share/novnc sem o pacote novnc registrado, e o instalador nao instala por cima. Veja a secao Reparo do noVNC em docs/TELA-DO-AGENTE.md. O resto da instalacao segue; so a Tela do agente nao abre ate resolver."
        return 0
    fi
    local cmd="apt-get install -y novnc"
    if [ "$ENSAIO" = 1 ]; then
        printf '   [ensaio] %s\n' "$cmd"
        return 0
    fi
    info "instalando o noVNC (Tela do agente no painel)"
    local rc=0
    printf '\n$ %s\n' "$cmd" >>"$LOG_INSTALAR"
    env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends novnc </dev/null >>"$LOG_INSTALAR" 2>&1 || rc=$?
    if [ "$rc" -ne 0 ]; then
        aviso "nao consegui instalar o noVNC (apt terminou com codigo $rc; detalhes em ${LOG_INSTALAR#"$R"}). O resto da instalacao segue; so a Tela do agente nao abre ate resolver. Rode: $cmd"
    else
        ok "noVNC instalado"
    fi
    return 0
}

# --- 3. dominio -----------------------------------------------------------------
# dominio_fora_dos_apps <nome>: o painel nao pode passar a atender no endereco de um app publicado. Mesma regra do
# `dgclaw dominio trocar`; aqui so com grep, porque o jq pode faltar.
dominio_fora_dos_apps() {
    local nome dados
    nome="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
    dados="$("$SCRIPT_DIR/bin/dgclaw" app pasta 2>/dev/null)" || dados="$DG_LIB/web"
    [ -f "$dados/apps-web.json" ] || return 0
    if grep -o '"host": *"[^"]*"' "$dados/apps-web.json" | cut -d'"' -f4 | grep -qxF -- "$nome"; then
        falha "o endereco $nome e de um app publicado, entao nao pode virar o endereco do painel. Nada foi mudado." \
            "rode de novo com outro nome em --dominio, ou sem --dominio para manter o atual."
    fi
}

escolher_dominio() {
    passo "Escolhendo o endereco do painel"
    local atual ip nome
    atual="$(env_valor DGCLAW_DOMINIO)"
    if [ -n "$TUNEL_ARG" ]; then TUNEL="$TUNEL_ARG"; elif [ "$(env_valor DGCLAW_ATRAS_DE_TUNEL)" = 1 ]; then TUNEL=1; else TUNEL=0; fi
    export DGCLAW_TUNEL_ATIVO="$TUNEL"
    if [ "$TUNEL" = 1 ] && [ -z "$DOMINIO_ARG" ] && [ -z "$atual" ]; then
        falha "o modo de tunel (--atras-de-tunel) precisa de um dominio, e nenhum foi informado."             "rode de novo com o endereco que o tunel atende, por exemplo: sudo ./install.sh --usuario maria --dominio painel.exemplo.com --atras-de-tunel"
    fi
    if [ -n "$DOMINIO_ARG" ]; then
        if [ "$DOMINIO_ARG" != "$atual" ]; then dominio_fora_dos_apps "$DOMINIO_ARG"; fi
        DOMINIO="$DOMINIO_ARG"
        ok "dominio informado por voce: $DOMINIO"
        [ "$TUNEL" = 1 ] && info "modo de tunel: o servidor nao precisa de IP publico, e o Caddy usa certificado interno."
        return 0
    fi
    if [ -n "$atual" ]; then
        DOMINIO="$atual"
        ok "mantendo o dominio da instalacao anterior: $DOMINIO"
        [ "$TUNEL" = 1 ] && info "modo de tunel: o servidor nao precisa de IP publico, e o Caddy usa certificado interno."
        return 0
    fi
    # Atras do seu proxy, o nome precisa existir ANTES: o nginx ou o tunel e que respondem por ele.
    # Os enderecos gratuitos (sslip.io, hstgr.cloud) so funcionam apontando para o Caddy do DG Claw.
    if [ "$PROXY_EXISTENTE" = 1 ]; then
        falha "no modo --proxy-existente o dominio e obrigatorio: o seu nginx ou tunel precisa de um nome para responder, e eu nao escolho um por voce." \
            "informe o nome que voce vai apontar para o proxy, por exemplo: sudo ./install.sh --usuario $USUARIO --dominio painel.minhaempresa.com.br --proxy-existente"
    fi
    ip="$(ip_publico)" || falha "nao consegui descobrir o IP publico deste servidor (api.ipify.org e ifconfig.me nao responderam)." \
        "confira se o servidor tem internet, ou informe o endereco com --dominio <dominio>."
    nome="$(hostname | tr '[:upper:]' '[:lower:]')"
    nome="${nome%.hstgr.cloud}"
    if [[ "$nome" =~ ^[a-z0-9-]+$ ]] && dns_publico_aponta "$nome.hstgr.cloud" "$ip"; then
        DOMINIO="$nome.hstgr.cloud"
        ok "endereco: $DOMINIO (o DNS publico aponta para $ip)"
    else
        DOMINIO="${ip//./-}.sslip.io"
        ok "endereco: $DOMINIO (gratuito, aponta sozinho para $ip)"
    fi
}

# Quem instala o Claude Code costuma nao rodar a linha que poe ~/.local/bin no PATH, e ai o
# terminal nao acha o `claude` mesmo ele existindo. Acha onde esta e acrescenta ao PATH deste
# instalador, sem mexer em nenhum arquivo da pessoa.
localizar_claude() {
    local pasta home_sudo="" achou=""
    if command -v claude >/dev/null 2>&1; then return 0; fi
    if [ -n "${SUDO_USER:-}" ]; then
        home_sudo="$(getent passwd "$SUDO_USER" 2>/dev/null | cut -d: -f6)" || home_sudo=""
    fi
    for pasta in "$R/root/.local/bin" ${home_sudo:+"$home_sudo/.local/bin"} "$R/usr/local/bin"; do
        if [ -x "$pasta/claude" ] && [ ! -d "$pasta/claude" ]; then achou="$pasta"; break; fi
    done
    [ -n "$achou" ] || return 0
    PATH="$achou:$PATH"
    export PATH
    ok "Claude Code encontrado em $achou/claude"
    aviso "o seu terminal nao acha o comando claude (a pasta $achou nao esta no PATH). Usei o caminho certo so nesta instalacao. Para as proximas vezes, rode: echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> ~/.bashrc && source ~/.bashrc"
}

# Com o provedor claude decidido, o comando precisa existir em algum lugar.
exigir_claude() {
    [ "$PROVEDOR" = claude ] || return 0
    if command -v claude >/dev/null 2>&1; then return 0; fi
    if [ -n "${SUDO_USER:-}" ]; then
        falha "o Claude Code nao foi encontrado para o root (voce entrou como $SUDO_USER e usou sudo), e o Admin precisa dele." \
            "instale o Claude Code para o root com: curl -fsSL https://claude.ai/install.sh | sudo CLAUDE_INSTALL_ALLOW_SUDO=1 HOME=/root bash (o instalador oficial recusa rodar sob sudo sem essa variavel). Depois entre na sua assinatura com: sudo -i e, dentro dele, claude. Rode o instalador de novo. Se voce usa o Codex, rode com --provedor codex."
    fi
    falha "o Claude Code nao foi encontrado (nem no PATH, nem em ~/.local/bin), e o Admin precisa dele." \
        "instale o Claude Code (https://code.claude.com/docs/en/setup), rode: echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> ~/.bashrc && source ~/.bashrc, entre na sua assinatura rodando: claude, e rode o instalador de novo. Se voce usa o Codex, rode com --provedor codex."
}

detectar_provedor() {
    local atual
    atual="$(env_valor DGCLAW_PROVEDOR_ADMIN)"
    if [ -n "$PROVEDOR_ARG" ]; then PROVEDOR="$PROVEDOR_ARG"; return 0; fi
    if [ -n "$atual" ]; then PROVEDOR="$atual"; return 0; fi
    # O login decide antes do programa: quem so tem a assinatura do ChatGPT pode ter o Claude Code
    # instalado sem login, e o Admin nasceria num motor que nao conversa (aluno da imersao, 17/10/2026).
    if [ -f "$R/root/.claude/.credentials.json" ]; then
        PROVEDOR=claude
    elif [ -f "$R/root/.codex/auth.json" ]; then
        PROVEDOR=codex
    elif command -v claude >/dev/null 2>&1; then
        PROVEDOR=claude
    elif command -v codex >/dev/null 2>&1; then
        PROVEDOR=codex
    else
        PROVEDOR=claude
        aviso "nao achei o Claude nem o Codex logado neste servidor; vou configurar o Admin para o Claude. Se voce usa o Codex, rode de novo com --provedor codex."
    fi
}

# --- 4a. proteger o que o Admin mexeu no programa ---------------------------------
# O rsync --delete de instalar_codigo deixa /opt/dgclaw/app igual ao clone: qualquer arquivo que o
# Admin editou direto la some. Antes dele, guardar_app_alterado compara o app com o commit que foi
# instalado e, se achar diferenca (ou nao tiver como comparar), guarda uma copia em
# $DG_ADMIN/personalizacoes-migracao/<data>/ e deixa o marcador PENDENTE para o Admin levantar o que
# era personalizacao (dgclaw personalizacoes levantar). Se nao conseguir gravar a copia, PARA antes
# do rsync: nada e sobrescrito.

# _migracao_base: imprime o commit instalado antes (existente no clone), ou nada.
_migracao_base() {
    local c h
    c="$(env_valor DGCLAW_COMMIT)"
    if [[ "$c" =~ ^[0-9a-f]{40}$ ]] && git_do_clone "$SCRIPT_DIR" cat-file -e "$c^{commit}" 2>/dev/null; then
        printf '%s' "$c"; return 0
    fi
    c="$(env_valor DGCLAW_VERSAO)"
    if [[ "$c" =~ ^v[0-9]+-([0-9a-f]{7,40})$ ]]; then
        h="$(git_do_clone "$SCRIPT_DIR" rev-parse --verify -q "${BASH_REMATCH[1]}^{commit}" 2>/dev/null)" || h=""
        if [ -n "$h" ]; then printf '%s' "$h"; fi
    fi
    return 0
}

# O que a compilacao ou o Python recriam sozinhos: nunca e personalizacao e nao entra na lista nem
# na comparacao. Todo o resto (.env, *.db, chaves, arquivos soltos) entra na lista e na copia.
_MIGRACAO_EXCLUI=(--exclude=.git --exclude=node_modules --exclude=tests --exclude=qa --exclude=/VERSAO
    --exclude=/runner/dist/ --exclude=__pycache__/ '--exclude=*.pyc')

# _migracao_diferencas <base_extraida>: linhas "<letra><TAB>caminho" do app em relacao a base.
# Compara do jeito que o rsync real vai sobrescrever (rsync -rlpcni --delete: sem tempo, dono e
# grupo; so conteudo, links e permissoes) e classifica pelo itemize:
#   A  arquivo que so existe no app (acrescentado)     D  arquivo da base que sumiu do app
#   M  conteudo diferente                              P  so a permissao mudou (chmod +x e afins)
#   L  link simbolico criado, trocado ou sumido        X  outro tipo (dispositivo, socket, fifo)
# Em P so conta o bit de execucao: o resto da permissao depende do umask de quem clonou.
# Se o rsync falhar, nao imprime lista: imprime o motivo e sai com 1 (quem chama NAO pode seguir
# como se nao houvesse diferenca).
_migracao_diferencas() {
    local tmp="$1" saida erro rc=0 linha p x y t lista="" ma mb
    saida="$(mktemp)"; erro="$(mktemp)"
    rsync -rlpcni --delete "${_MIGRACAO_EXCLUI[@]}" "$tmp/" "$DG_APP/" >"$saida" 2>"$erro" || rc=$?
    if [ "$rc" -ne 0 ]; then
        printf 'o rsync de comparacao saiu com codigo %s: %s' "$rc" "$(head -n 2 "$erro" | tr '\n' ' ')"
        rm -f "$saida" "$erro"
        return 1
    fi
    while IFS= read -r linha; do
        case "$linha" in
            '*deleting '*)
                p="${linha#\*deleting }"; p="${p#"${p%%[![:space:]]*}"}"
                case "$p" in */) continue ;; esac
                if [ -L "$DG_APP/$p" ]; then lista+="L"$'\t'"$p"$'\n'
                elif [ -f "$DG_APP/$p" ]; then lista+="A"$'\t'"$p"$'\n'
                else lista+="X"$'\t'"$p"$'\n'; fi ;;
            ???????????' '*)
                x="${linha%% *}"; p="${linha#* }"; y="${x:0:1}"; t="${x:1:1}"
                case "$t" in
                    f)
                        if [ "$y" = ">" ]; then
                            case "$x" in *++++++++*) lista+="D"$'\t'"$p"$'\n' ;; *) lista+="M"$'\t'"$p"$'\n' ;; esac
                        elif [ "$y" = "." ] && [ "${x:5:1}" = "p" ]; then
                            ma="$(stat -c %a "$tmp/$p" 2>/dev/null || printf 777)"; mb="$(stat -c %a "$DG_APP/$p" 2>/dev/null || printf 0)"
                            if [ $((8#$ma & 8#111)) -ne $((8#$mb & 8#111)) ]; then lista+="P"$'\t'"$p"$'\n'; fi
                        fi ;;
                    L) if [ "$y" != "." ]; then lista+="L"$'\t'"${p%% -> *}"$'\n'; fi ;;
                    D|S) if [ "$y" != "." ]; then lista+="X"$'\t'"$p"$'\n'; fi ;;
                esac ;;
        esac
    done <"$saida"
    rm -f "$saida" "$erro"
    # Uma linha fixa, sem o nome do arquivo: ela so faz a copia ser guardada (app-antes.tar.gz leva tudo).
    if _migracao_tem_da_pessoa; then
        lista+="X"$'\t'"(arquivos em tests ou qa; veja app-antes.tar.gz)"$'\n'
    fi
    printf '%s' "$lista"
}

# _migracao_impressao: sha256 de uma lista ordenada com o sha256 de cada arquivo (sem node_modules e sem
# os regeneraveis), o destino de cada link e o modo de cada arquivo. Dois apps iguais dao a mesma impressao.
_migracao_impressao() {
    (
        cd "$DG_APP" || exit 1
        find . -name node_modules -prune -o -name __pycache__ -prune -o -path ./runner/dist -prune -o \
            \( -type f -o -type l \) ! -name '*.pyc' -print0 | LC_ALL=C sort -z \
            | while IFS= read -r -d '' f; do
                if [ -L "$f" ]; then printf 'L %s -> %s\n' "$f" "$(readlink "$f")"
                else printf '%s %s %s\n' "$(stat -c %a "$f")" "$(sha256sum <"$f" | cut -d' ' -f1)" "$f"; fi
            done | sha256sum | cut -d' ' -f1
    )
}

# _migracao_tem_da_pessoa: ha algo chamado tests ou qa no app? O instalador nunca poe nada com esses nomes la,
# entao e da pessoa, e a troca da pasta levaria embora: com isso a copia e sempre guardada.
_migracao_tem_da_pessoa() {
    [ -n "$(find -P "$DG_APP" -name node_modules -prune -o \( -name tests -o -name qa \) -printf x -quit)" ]
}

# _migracao_ultima_impressao <pasta de migracao>: a IMPRESSAO da pasta "sem base" mais recente, ou nada.
_migracao_ultima_impressao() {
    local f
    f="$(find "$1" -mindepth 2 -maxdepth 2 -name IMPRESSAO 2>/dev/null | sort | tail -n 1)"
    if [ -n "$f" ]; then cat "$f"; fi
}

# _so_regular <caminho>: sai com 0 se nao existe ou e arquivo regular (nao link, nao especial).
_so_regular() { [ ! -L "$1" ] && { [ ! -e "$1" ] || [ -f "$1" ]; }; }

# _migracao_gravar <pasta> <comparou 1|0> <base_extraida> <texto do LISTA.txt> <impressao ou vazio>:
# grava a copia. Primeiro o tar (o que mais importa), depois a lista e o patch. Se algo falhar, diz
# em "PASSO: ..." (stderr) qual passo foi e sai com erro.
_migracao_gravar() {
    local pasta="$1" comparou="$2" tmp="$3" lista="$4" impressao="$5" x p rc
    umask 077
    # O node_modules fica de fora, menos dentro de tests e qa: o que esta ali e da pessoa.
    (cd "$DG_APP" && find . -name node_modules ! -path '*/tests/*' ! -path '*/qa/*' -prune -o -print0) \
        | tar -C "$DG_APP" --no-recursion --null -T - -czf "$pasta/app-antes.tar.gz" \
        || { printf 'PASSO: gravar app-antes.tar.gz\n' >&2; return 1; }
    tar -tzf "$pasta/app-antes.tar.gz" >/dev/null \
        || { printf 'PASSO: conferir que app-antes.tar.gz abre\n' >&2; return 1; }
    printf '%s' "$lista" >"$pasta/LISTA.txt" || { printf 'PASSO: gravar LISTA.txt\n' >&2; return 1; }
    if [ -n "$impressao" ]; then printf '%s\n' "$impressao" >"$pasta/IMPRESSAO" || { printf 'PASSO: gravar IMPRESSAO\n' >&2; return 1; }; fi
    if [ "$comparou" = 1 ]; then
        : >"$pasta/diff.patch" || { printf 'PASSO: gravar diff.patch\n' >&2; return 1; }
        while IFS=$'\t' read -r x p; do
            [ -n "$p" ] || continue
            case "$x" in M|A|D) ;; *) continue ;; esac
            # Patch so de arquivo regular nos dois lados; link e arquivo especial ficam so na LISTA.txt.
            if ! _so_regular "$tmp/$p" || ! _so_regular "$DG_APP/$p"; then continue; fi
            rc=0
            diff -uN --label "a/$p" --label "b/$p" "$tmp/$p" "$DG_APP/$p" >>"$pasta/diff.patch" || rc=$?
            [ "$rc" -le 1 ] || { printf 'PASSO: gravar o diff de %s no diff.patch (diff saiu com %s)\n' "$p" "$rc" >&2; return 1; }
        done <<<"$lista"
    fi
    cat >"$pasta/LEIA.txt" <<LEIA || { printf 'PASSO: gravar LEIA.txt\n' >&2; return 1; }
Esta pasta foi criada pelo instalador do DG Claw em $(date '+%d/%m/%Y %H:%M:%S').

Antes de atualizar o programa em ${DG_APP#"$R"}, o instalador viu que ele
pode ter sido alterado a mao (ou nao teve como comparar com a versao oficial). Como a atualizacao
troca o programa inteiro, ele guardou aqui o que havia:

  app-antes.tar.gz  o programa inteiro como estava antes da atualizacao (sem node_modules)
  LISTA.txt         um arquivo por linha, "letra, tab, caminho", em relacao ao oficial:
                      M  conteudo alterado          A  arquivo acrescentado
                      D  arquivo apagado            P  so a permissao mudou (chmod +x)
                      L  link simbolico criado, trocado ou apagado
                      X  outro tipo de arquivo (dispositivo, socket)
  diff.patch        as diferencas linha a linha dos arquivos comuns M, A e D (nao existe quando
                    nao havia como comparar; links e arquivos especiais ficam so na LISTA.txt)
  IMPRESSAO         so quando nao havia como comparar: uma impressao digital do programa, para o
                    instalador nao guardar a mesma copia de novo se nada mudou

Nada disto foi reaplicado sozinho. O Admin levanta o que era personalizacao e, com o seu sim, refaz
por cima da versao nova: dgclaw personalizacoes levantar
LEIA
}

guardar_app_alterado() {
    [ -d "$DG_APP" ] || return 0
    [ -n "$(find "$DG_APP" -mindepth 1 -maxdepth 1 -not -name node_modules 2>/dev/null | head -n 1)" ] || return 0
    local base tmp="" lista="" motivo="" antigo="" pasta="" stamp n=1 n_lista=0 dir_mig="$DG_ADMIN/personalizacoes-migracao"
    local comparou=0 texto_lista="" impressao="" anterior="" erro_cmp="" erro_grav="" passo_erro
    base="$(_migracao_base)"
    if [ -n "$base" ]; then
        tmp="$(mktemp -d)"
        if ! { git_do_clone "$SCRIPT_DIR" archive "$base" | tar -x -p -C "$tmp"; } 2>/dev/null; then
            rm -rf "$tmp"
            falha "nao consegui extrair o commit instalado antes (${base:0:12}) do clone $SCRIPT_DIR para comparar com ${DG_APP#"$R"}." \
                  "confira o clone (git -C $SCRIPT_DIR status) e rode ./install.sh de novo. Nada foi mudado em ${DG_APP#"$R"}."
        fi
        if lista="$(_migracao_diferencas "$tmp")"; then
            comparou=1; texto_lista="$lista"
            if [ -n "$lista" ]; then
                lista+=$'\n'; texto_lista="$lista"; n_lista="$(printf '%s' "$lista" | grep -c .)"
                motivo="o app instalado difere do commit instalado antes (${base:0:12}) em $n_lista arquivo(s)"
            fi
        else
            erro_cmp="$lista"; lista=""
            texto_lista="nao deu para comparar: $erro_cmp"$'\n'
            motivo="nao deu para comparar o app com o commit instalado antes (${base:0:12}): $erro_cmp. Copia do app inteiro"
        fi
    else
        texto_lista=$'sem base de comparacao\n'
        motivo="sem base de comparacao (nao ha git ou commit anotado no dgclaw.env): copia do app inteiro"
    fi
    if [ "$comparou" = 0 ] && [ -n "$motivo" ]; then
        # Sem como comparar nao da para saber o que mudou, entao sempre guarda; mas reinstalar o mesmo app
        # nao acumula copias identicas: a impressao digital da ultima copia "sem base" decide.
        impressao="$(_migracao_impressao)" || impressao=""
        anterior="$(_migracao_ultima_impressao "$dir_mig")"
        if [ -n "$impressao" ] && [ "$impressao" = "$anterior" ] && ! _migracao_tem_da_pessoa; then
            info "o programa instalado em ${DG_APP#"$R"} e identico ao da ultima copia 'sem base' guardada em ${dir_mig#"$R"}; nao guardo outra."
            motivo=""
        fi
    fi
    if [ ! -f "$DG_APP/docs/PERSONALIZAR.md" ] && [ ! -f "$DG_ADMIN/PERSONALIZACOES.md" ]; then
        antigo="instalacao anterior ao registro de personalizacoes: levantar o que ja foi personalizado"
    fi
    if [ -z "$motivo" ] && [ -z "$antigo" ]; then
        if [ -n "$tmp" ]; then rm -rf "$tmp"; fi
        return 0
    fi

    if [ "$ENSAIO" = 1 ]; then
        if [ -n "$tmp" ]; then rm -rf "$tmp"; fi
        if [ -n "$motivo" ]; then printf '   [ensaio] guardaria uma copia em %s/<data>/: %s\n' "${dir_mig#"$R"}" "$motivo"; fi
        if [ -n "$antigo" ]; then printf '   [ensaio] deixaria o levantamento de personalizacoes PENDENTE: %s\n' "$antigo"; fi
        return 0
    fi

    if [ -n "$motivo" ]; then
        stamp="$(date +%Y%m%d-%H%M%S)"
        pasta="$dir_mig/$stamp"
        if ! ( umask 077; install -d -m 700 "$DG_ADMIN" "$dir_mig" ); then
            if [ -n "$tmp" ]; then rm -rf "$tmp"; fi
            falha "nao consegui criar ${dir_mig#"$R"} para guardar a copia de seguranca do programa." \
                  "corrija a permissao ou o espaco (df -h; ls -ld ${DG_ADMIN#"$R"}) e rode ./install.sh de novo. Nada foi sobrescrito."
        fi
        # mkdir sem -p reserva a pasta de forma atomica: dois instaladores no mesmo segundo nao dividem pasta.
        while ! ( umask 077; mkdir "$pasta" ) 2>/dev/null; do
            if [ ! -e "$pasta" ]; then
                if [ -n "$tmp" ]; then rm -rf "$tmp"; fi
                falha "nao consegui criar a pasta ${pasta#"$R"} para a copia de seguranca do programa (disco cheio ou sem permissao)." \
                      "libere espaco ou corrija a permissao de ${dir_mig#"$R"} (df -h; ls -ld ${dir_mig#"$R"}) e rode ./install.sh de novo. Nada foi sobrescrito."
            fi
            n=$((n + 1)); pasta="$dir_mig/$stamp-$n"
        done
        if ! erro_grav="$( ( _migracao_gravar "$pasta" "$comparou" "$tmp" "$texto_lista" "$impressao" ) 2>&1 >/dev/null )"; then
            if [ -n "$tmp" ]; then rm -rf "$tmp"; fi
            passo_erro="$(printf '%s\n' "$erro_grav" | sed -n 's/^PASSO: //p' | head -n 1)"
            falha "nao consegui gravar a copia de seguranca do programa em ${pasta#"$R"} (passo que falhou: ${passo_erro:-desconhecido}; disco cheio ou sem permissao), e o programa instalado difere do oficial ou nao deu para comparar." \
                  "libere espaco ou corrija a permissao de ${dir_mig#"$R"} (df -h; ls -ld ${dir_mig#"$R"}) e rode ./install.sh de novo. Nada foi sobrescrito: parei antes de copiar o programa novo."
        fi
        aviso "o programa instalado em ${DG_APP#"$R"} nao era igual ao oficial ($motivo). Guardei uma copia em ${pasta#"$R"} antes de atualizar; o Admin deve levantar o que era personalizacao: dgclaw personalizacoes levantar"
    fi
    if [ -n "$tmp" ]; then rm -rf "$tmp"; fi
    (
        umask 077
        install -d -m 700 "$DG_ADMIN" "$dir_mig"
        if [ -n "$motivo" ]; then printf '%s\t%s\t%s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$motivo" "${pasta#"$R"}" >>"$dir_mig/PENDENTE"; fi
        if [ -n "$antigo" ]; then printf '%s\t%s\t%s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$antigo" "${pasta:+${pasta#"$R"}}" >>"$dir_mig/PENDENTE"; fi
    ) || falha "nao consegui gravar o marcador ${dir_mig#"$R"}/PENDENTE." \
               "confira a permissao e o espaco de ${dir_mig#"$R"} e rode ./install.sh de novo (a copia, se houve, ja esta guardada)."
}

# instalar_registro_personalizacoes: o caderno das personalizacoes nasce de um modelo e nunca e sobrescrito.
instalar_registro_personalizacoes() {
    local alvo="$DG_ADMIN/PERSONALIZACOES.md"
    if [ -f "$alvo" ]; then return 0; fi
    if fonte_tem templates/admin/PERSONALIZACOES.md; then
        escrever_arquivo "$alvo" 600 <"$SCRIPT_DIR/templates/admin/PERSONALIZACOES.md"
    else
        aviso "templates/admin/PERSONALIZACOES.md nao existe neste repositorio; o Admin fica sem o caderno de personalizacoes ate ele chegar. Rode ./install.sh de novo."
    fi
}

# instalar_log_erros_admin: cria o $DG_ADMIN/ERROS.md (o log de erros do Admin) so se ele ainda nao
# existe. O modelo vai para um temporario na mesma pasta, ja com o modo certo, e e publicado com `ln`,
# que falha se o destino ja existe: se o Admin gravar a primeira entrada entre a checagem e a publicacao,
# a entrada dele fica e o modelo e descartado. Nunca substitui o que ja esta la.
instalar_log_erros_admin() {
    local alvo="$DG_ADMIN/ERROS.md" tmp
    if ! fonte_tem templates/ERROS.md.tmpl; then
        aviso "templates/ERROS.md.tmpl nao existe neste repositorio; o Admin vai subir sem o log de erros. Rode ./install.sh de novo quando ele chegar."
        return 0
    fi
    if [ -L "$alvo" ]; then
        aviso "$alvo e um link simbolico, e o log de erros do Admin tem de ser um arquivo comum dele. Nao mexi nele; apague o link (rm $alvo) e rode o instalador de novo para criar o log."
        return 0
    fi
    if [ -e "$alvo" ]; then
        [ -f "$alvo" ] || aviso "$alvo existe mas nao e um arquivo comum, e o Admin nao vai usa-lo como log de erros. Nao mexi nele; se ele nao e seu, apague e rode o instalador de novo."
        return 0
    fi
    if [ "$ENSAIO" = 1 ]; then
        printf '   [ensaio] criaria %s a partir de templates/ERROS.md.tmpl (modo 644)\n' "$alvo"
        return 0
    fi
    tmp="$(mktemp "$DG_ADMIN/.ERROS.md.XXXXXX")" \
        || falha "nao consegui criar um temporario em $DG_ADMIN para o log de erros do Admin." "confira o espaco em disco e as permissoes de $DG_ADMIN; depois rode o instalador de novo."
    if ! { cat "$SCRIPT_DIR/templates/ERROS.md.tmpl" >"$tmp" && chmod 644 "$tmp"; }; then
        rm -f "$tmp"
        falha "nao consegui preparar o log de erros do Admin em $tmp." "confira o espaco em disco em $DG_ADMIN; depois rode o instalador de novo."
    fi
    # ln -T falha se o destino ja existe (o Admin gravou antes): a entrada dele fica e o modelo e descartado.
    ln -T "$tmp" "$alvo" 2>/dev/null || true
    rm -f "$tmp"
    if [ -L "$alvo" ] || [ ! -f "$alvo" ]; then
        aviso "nao consegui criar o log de erros do Admin em $alvo. O Admin funciona sem ele; rode o instalador de novo para tentar outra vez."
    fi
}

# --- 4. codigo ------------------------------------------------------------------
instalar_codigo() {
    passo "Copiando o DG Claw para ${DG_APP#"$R"}"
    VERSAO="v1"
    if fonte_tem VERSION; then
        # Fonte unica da versao. Sem sufixo de commit: ela vira tag de imagem do podman, e "+" e invalido em tag.
        VERSAO="$(tr -d '[:space:]' <"$SCRIPT_DIR/VERSION")"
        [ -n "$VERSAO" ] || falha "o arquivo VERSION do clone ($SCRIPT_DIR/VERSION) esta vazio." "ponha nele a versao, por exemplo 1.0.0, ou baixe o clone de novo."
    elif fonte_tem .claude-plugin/plugin.json; then
        if tem_jq; then
            VERSAO="$(jq -r '.version // "0"' "$SCRIPT_DIR/.claude-plugin/plugin.json")"
        else
            VERSAO="$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p;T;q' "$SCRIPT_DIR/.claude-plugin/plugin.json")"
        fi
    else
        # A distribuição v1 não inclui o manifesto do plugin legado. O commit
        # identifica o build sem depender de tag ou release; ZIP usa somente v1.
        local revisao
        revisao="$(git -C "$SCRIPT_DIR" rev-parse --short=12 HEAD 2>/dev/null)" || revisao=""
        VERSAO="v1${revisao:+-$revisao}"
        info "distribuicao DG Claw $VERSAO"
    fi
    [[ "$VERSAO" =~ ^[0-9A-Za-z._+-]+$ ]] || falha "a versao '$VERSAO' (arquivo VERSION ou plugin.json) tem caracteres estranhos." "corrija o arquivo VERSION (ou o campo version em .claude-plugin/plugin.json)."

    if [ ! -e "$DG_ETC" ] && [ ! -L "$DG_ETC" ]; then criar_pasta 755 "$DG_ETC"; fi
    trava_programa_pegar
    assinatura_inicializar_instalacao "$SCRIPT_DIR/$ASS_ARQ_REL"
    # Marca (white label): o Web lê o marca.json, o logo e as fontes daqui. A pasta só é criada quando falta: reinstalar ou
    # atualizar nunca a recria, esvazia nem muda o modo, porque o que há dentro é da pessoa. O Web (root) só lê.
    [ -d "$DG_ETC/marca" ] || criar_pasta 755 "$DG_ETC/marca"
    criar_pasta 755 "$DG_OPT"
    # So a pasta, sem recursao: ha outras coisas dentro dela. O "/." alcanca o destino se ela for um link.
    dono root:root "$DG_OPT/."
    guardar_app_alterado
    # A pasta do programa e trocada inteira: nada da instalacao anterior sobra (node_modules, dist, tests), e o
    # npm instala as dependencias de novo mais abaixo.
    publicar_codigo "$SCRIPT_DIR" "$DG_APP" --exclude=.git --exclude=node_modules --exclude=tests --exclude=qa

    # A troca acima leva embora qualquer VERSAO velha, entao ela e gravada depois. A imagem dos agentes
    # copia o app inteiro, entao cada container le a versao da imagem em que esta: o aviso de novidades
    # (scripts/novidades-hook.mjs) so dispara quando a imagem nova chega, que e quando as novidades chegam.
    printf '%s\n' "$VERSAO" | escrever_arquivo "$DG_APP/VERSAO" 644

    if fonte_tem bin/dgclaw; then
        criar_pasta 755 "$DG_BIN"
        executar ln -sfn "$DG_APP/bin/dgclaw" "$DG_BIN/dgclaw"
        ok "comando dgclaw em ${DG_BIN#"$R"}/dgclaw"
        # O Admin abre cards e liga o monitor pelo nome, como os agentes fazem dentro da caixa
        # (templates/ambiente/admin.md). Sem o link ele teria de decorar o caminho completo.
        local cmd
        for cmd in dgclaw-card dgclaw-monitor; do
            if fonte_tem "bin/$cmd"; then
                executar ln -sfn "$DG_APP/bin/$cmd" "$DG_BIN/$cmd"
            else
                aviso "bin/$cmd nao existe neste repositorio; o Admin vai ficar sem esse comando no PATH. Rode ./install.sh de novo quando ele chegar."
            fi
        done
    else
        aviso "bin/dgclaw ainda nao existe neste repositorio, entao o comando 'dgclaw' nao foi instalado. Rode ./install.sh de novo quando ele chegar."
    fi

    local imagem
    imagem="$(env_valor DGCLAW_IMAGEM)"
    imagem="${imagem:-$DG_IMAGEM_PADRAO}"
    detectar_provedor
    # Linha a linha, nunca o arquivo inteiro: o que a pessoa (ou o Admin) acrescentou ao dgclaw.env
    # sobrevive a cada atualizacao. Cria o arquivo se ele ainda nao existe.
    gravar_dgclaw_env DGCLAW_DOMINIO "$DOMINIO"
    # So a linha do modo de tunel: 1 liga; se ja havia a linha e a pessoa pediu --sem-tunel, vira 0.
    if [ "$TUNEL" = 1 ]; then
        gravar_dgclaw_env DGCLAW_ATRAS_DE_TUNEL 1
    elif [ -n "$(env_valor DGCLAW_ATRAS_DE_TUNEL)" ]; then
        gravar_dgclaw_env DGCLAW_ATRAS_DE_TUNEL 0
    fi
    gravar_dgclaw_env DGCLAW_VERSAO "$VERSAO"
    gravar_dgclaw_env DGCLAW_IMAGEM "$imagem"
    gravar_dgclaw_env DGCLAW_PROVEDOR_ADMIN "$PROVEDOR"
    gravar_dgclaw_env DGCLAW_USUARIO "$USUARIO"
    gravar_dgclaw_env DGCLAW_PROXY_EXISTENTE "$PROXY_EXISTENTE"
    gravar_dgclaw_env DGCLAW_PORTA_PAINEL "$PORTA_PAINEL"
    gravar_dgclaw_env DGCLAW_PORTA_APPS "$PORTA_APPS"
    gravar_dgclaw_env DGCLAW_FAIXA_REDE "$FAIXA_REDE"
    registrar_clone
}

# gravar_dgclaw_env <CHAVE> <valor>: uma linha do dgclaw.env (no ensaio, so anuncia).
gravar_dgclaw_env() {
    if [ "$ENSAIO" = 1 ]; then
        printf '   [ensaio] poria %s=%s em %s\n' "$1" "$2" "${DG_ETC#"$R"}/dgclaw.env"
        return 0
    fi
    definir_linha_env "$DG_ETC/dgclaw.env" "$1" "$2" 644
}

# registrar_clone: guarda onde esta o clone do repositorio (DGCLAW_REPO) e qual commit foi
# instalado (DGCLAW_COMMIT). E assim que `dgclaw atualizar` acha o clone sem perguntar nada.
# Caminho com espaco ou caractere estranho nao e gravado: o dgclaw.env e lido com `source`.
registrar_clone() {
    local commit=""
    if [[ "$SCRIPT_DIR" =~ ^[A-Za-z0-9._/+-]+$ ]]; then
        gravar_dgclaw_env DGCLAW_REPO "$SCRIPT_DIR"
    else
        aviso "o clone esta em '$SCRIPT_DIR', que tem espaco ou caractere especial no nome, e eu nao gravo esse caminho. Para atualizar depois, use: dgclaw atualizar --repo '$SCRIPT_DIR'"
    fi
    # Sem git (instalou de um zip) o commit simplesmente nao existe; nao e erro.
    commit="$(git_do_clone "$SCRIPT_DIR" rev-parse HEAD 2>/dev/null)" || commit=""
    if [[ "$commit" =~ ^[0-9a-f]{40}$ ]]; then gravar_dgclaw_env DGCLAW_COMMIT "$commit"; fi
    registrar_base_oficial
}

# registrar_base_oficial: quem usa a branch de personalizacoes (DGCLAW_RAMO_PERSONALIZACOES, padrao "personalizacoes")
# tem um commit instalado que o GitHub nao conhece. O instalador, que ja roda como root e ja le o clone, acha a base
# oficial (o ponto em que a branch saiu da origin/main) e grava DGCLAW_BASE_OFICIAL e DGCLAW_PERSONALIZACOES_LOCAIS
# no dgclaw.env; o verificador do aviso de atualizacao so le essas linhas e nao roda git. Fora da branch, ou sem
# origin/main no clone, as duas linhas que ja existem voltam a ficar vazias (sem linha nova).
registrar_base_oficial() {
    local ramo="${DGCLAW_RAMO_PERSONALIZACOES:-personalizacoes}" atual base="" locais=""
    if [[ "$ramo" =~ ^[A-Za-z0-9._/-]{1,100}$ && "$ramo" != *..* ]]; then
        atual="$(git_do_clone "$SCRIPT_DIR" symbolic-ref --short -q HEAD 2>/dev/null)" || atual=""
        if [ "$atual" = "$ramo" ]; then
            base="$(git_do_clone "$SCRIPT_DIR" merge-base HEAD refs/remotes/origin/main 2>/dev/null)" || base=""
            [[ "$base" =~ ^[0-9a-f]{40}$ ]] || base=""
            if [ -n "$base" ]; then
                locais="$(git_do_clone "$SCRIPT_DIR" rev-list --count "$base..HEAD" 2>/dev/null)" || locais=""
                [[ "$locais" =~ ^[0-9]{1,6}$ ]] || base=""
            fi
        fi
    fi
    if [ -n "$base" ]; then
        gravar_dgclaw_env DGCLAW_BASE_OFICIAL "$base"
        gravar_dgclaw_env DGCLAW_PERSONALIZACOES_LOCAIS "$locais"
    else
        if [ -n "$(env_valor DGCLAW_BASE_OFICIAL)" ]; then gravar_dgclaw_env DGCLAW_BASE_OFICIAL ""; fi
        if [ -n "$(env_valor DGCLAW_PERSONALIZACOES_LOCAIS)" ]; then gravar_dgclaw_env DGCLAW_PERSONALIZACOES_LOCAIS 0; fi
    fi
}

# --- 5. caddy -------------------------------------------------------------------
configurar_caddy() {
    if [ "$PROXY_EXISTENTE" = 1 ]; then
        passo "Caddy: nao se aplica (proxy existente)"
        info "o HTTPS de $DOMINIO fica com o seu proxy (nginx, Caddy ou tunel). Nao escrevi nada em /etc/caddy e nao mexi no servico caddy."
        return 0
    fi
    if [ "$TUNEL" = 1 ]; then
        passo "Configurando o Caddy (certificado interno para $DOMINIO, atras de tunel)"
    else
        passo "Configurando o Caddy (HTTPS automatico para $DOMINIO)"
    fi
    local cf="$R/etc/caddy/Caddyfile" rc=0
    escrever_site_caddy "$DOMINIO" "" "$PORTA_PAINEL"
    if [ "$ENSAIO" = 1 ]; then
        executar_log caddy validate --config "$cf" --adapter caddyfile
    else
        printf '\n$ caddy validate --config %s --adapter caddyfile\n' "$cf" >>"$LOG_INSTALAR"
        caddy validate --config "$cf" --adapter caddyfile </dev/null >>"$LOG_INSTALAR" 2>&1 || rc=$?
        if [ "$rc" -ne 0 ]; then
            # O Caddy em producao nunca pode ficar com arquivo quebrado: volta o que havia antes.
            caddy_restaurar_site
            printf '\n--- ultimas linhas de %s ---\n' "$LOG_INSTALAR" >&2
            tail -n 15 "$LOG_INSTALAR" >&2
            falha "o Caddy recusou a configuracao nova (caddy validate terminou com codigo $rc). Voltei o arquivo ${CADDY_SITE_ARQUIVO#"$R"} ao que era e nao recarreguei o Caddy." \
                "leia as linhas acima (o registro completo esta em ${LOG_INSTALAR#"$R"}); se voce editou o Caddyfile, confira a sintaxe com: caddy validate --config $cf --adapter caddyfile. Depois rode ./install.sh de novo."
        fi
    fi
    [ -z "$CADDY_SITE_COPIA" ] || rm -f "$CADDY_SITE_COPIA"
    if ! systemctl is-active --quiet caddy; then
        executar systemctl enable --now caddy
    else
        # Recarrega mesmo sem mudanca no arquivo: se um reload anterior falhou, o arquivo ja esta
        # certo no disco mas o Caddy segue com a configuracao velha, e so um reload novo a aplica.
        executar systemctl reload caddy
    fi
}

# --- 6. firewall ----------------------------------------------------------------
ufw_ativo_pelo_arquivo() { grep -qi '^ENABLED=yes' "$R/etc/ufw/ufw.conf" 2>/dev/null; }

configurar_firewall() {
    passo "Configurando o firewall"
    local st="" p portas=() lista=""
    if [ "$PROXY_EXISTENTE" = 1 ]; then
        # Modo proxy: o firewall de entrada e da pessoa. Nenhum comando ufw roda (nem para ler o
        # estado: o ufw.conf diz se ele esta ligado). Abrir a 80/443 ou ligar o ufw sozinho podia
        # cortar o SSH de quem usa outra porta, ou liberar o que ela fechou de proposito.
        if ufw_ativo_pelo_arquivo; then
            info "o ufw esta ligado e ficou como estava: nao criei nenhuma regra nova. A 80 e a 443 sao do seu proxy; o DG Claw escuta so em 127.0.0.1:$PORTA_PAINEL."
        else
            info "o ufw esta desligado ou nao existe aqui, e continua assim: nao liguei nem instalei firewall de entrada. Se voce usa outro firewall, ele e quem decide as portas 80 e 443."
        fi
    else
        while IFS= read -r p; do portas+=("$p"); done < <(portas_ssh)
        for p in "${portas[@]}"; do executar_log ufw allow "$p/tcp"; done
        lista="$(IFS=,; printf '%s' "${portas[*]}")"
        lista="${lista//,/, }"
        if [ "$TUNEL" = 1 ]; then
            info "modo de tunel: nao abro as portas 80 e 443 no firewall (o tunel conecta de dentro para fora e fala com o Caddy pelo loopback)."
        else
            executar_log ufw allow 80/tcp
            executar_log ufw allow 443/tcp
        fi
        st="$(ufw status 2>/dev/null)" || st="" # sem resposta = trata como desligado e liga abaixo
        if [[ "$st" == *"Status: active"* ]]; then
            if [ "$TUNEL" = 1 ]; then ok "ufw ja estava ligado; a porta do SSH ($lista) esta liberada"
            else ok "ufw ja estava ligado; as portas $lista (SSH), 80 e 443 estao liberadas"; fi
        else
            aviso "vou ligar o firewall com a porta do SSH ($lista) aberta, para voce nao perder o acesso ao servidor. Se o seu SSH usa outra porta que eu nao detectei, libere-a antes com: ufw allow <porta>/tcp"
            executar_log ufw --force enable
        fi
    fi

    # A cerca dos containers vale nos dois modos: ela isola os agentes do servidor e das outras
    # redes e nao tem nada a ver com as portas 80 e 443.

    cat <<'FIM' | escrever_arquivo "$DG_UNITS/dgclaw-firewall.service" 644
[Unit]
Description=DG Claw: cerca de rede dos containers dos agentes
After=network-online.target podman.service ufw.service
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/bash /opt/dgclaw/app/lib/firewall.sh

[Install]
WantedBy=multi-user.target
FIM
    executar systemctl daemon-reload
    executar systemctl enable dgclaw-firewall.service
    # restart (e nao start): se a unidade ja estava ativa, reaplica as regras da versao nova.
    executar systemctl restart dgclaw-firewall.service
}

# --- 6b. agentes no boot ----------------------------------------------------------
# O podman nao tem daemon: o `--restart unless-stopped` dos containers nao religa nada depois de reiniciar o servidor,
# e os agentes ficavam desligados (painel com 502). A unidade dgclaw-agentes.service roda `dgclaw agente ligar-parados`
# uma vez por boot, depois da cerca de rede, e liga SO o agente que tem uma autorizacao positiva gravada
# ($DG_LIB/sentinela/ligar-no-boot/<slug>, gravada quando ele subiu aprovado), pelo mesmo caminho do `dgclaw agente iniciar`
# (que reaplica a cerca e as restricoes). Quem a pessoa parou, quem reprovou no isolamento e quem nao tem autorizacao continua
# parado. O timer dgclaw-agentes-conferir revoga a autorizacao de quem foi parado por fora da CLI. So habilita: nao inicia
# agora, porque a instalacao ja liga os agentes e rodar de novo no meio dela seria ruido.
configurar_agentes_no_boot() {
    passo "Ligando os agentes sozinhos quando o servidor reiniciar"
    criar_pasta 700 "$DG_LIB/sentinela"
    criar_pasta 700 "$DG_LIB/sentinela/ligar-no-boot"
    cat <<FIM | escrever_arquivo "$DG_UNITS/dgclaw-agentes.service" 644
[Unit]
Description=DG Claw: liga no boot os agentes autorizados a ligar sozinhos
Wants=network-online.target
After=network-online.target podman.socket dgclaw-firewall.service
# Sem a cerca de rede de pe, nenhum agente e ligado (se a firewall falhar no boot esta unidade falha junto).
Requires=dgclaw-firewall.service
# O podman 5.8 passou a ligar no boot, pelo podman-restart.service, os containers com restart unless-stopped, e isso seria
# um \`podman start\` cru, sem a cerca nem as restricoes. Rodando antes, os agentes ja sobem pelo caminho protegido.
Before=podman-restart.service

[Service]
Type=oneshot
# RemainAfterExit=no de proposito: com Requires=dgclaw-firewall.service, uma unidade que ficasse ativa seria reiniciada
# quando o instalador reinicia a cerca de rede, e o lote de agentes rodaria no meio da instalacao. Oneshot que volta a
# inativo nao e reiniciado por isso.
RemainAfterExit=no
Environment=LC_ALL=C.UTF-8
ExecStart=${DG_BIN#"$R"}/dgclaw agente ligar-parados
# Roda sempre, inclusive quando o TimeoutStartSec mata a CLI no meio de uma partida: contem o agente que ficou ligado sem as
# conferencias (o container roda em escopo proprio e sobrevive a CLI). Com tudo certo nao ha registros e nao faz nada.
ExecStopPost=${DG_BIN#"$R"}/dgclaw agente conter-interrompidos
TimeoutStartSec=15min

[Install]
WantedBy=multi-user.target
FIM
    cat <<FIM | escrever_arquivo "$DG_UNITS/dgclaw-agentes-conferir.service" 644
[Unit]
Description=DG Claw: revoga a autorizacao de ligar no boot de agente parado por fora da CLI

[Service]
Type=oneshot
Environment=LC_ALL=C.UTF-8
ExecStart=${DG_BIN#"$R"}/dgclaw agente conferir-autorizacoes
FIM
    cat <<'FIM' | escrever_arquivo "$DG_UNITS/dgclaw-agentes-conferir.timer" 644
[Unit]
Description=DG Claw: confere as autorizacoes de ligar no boot (a cada 2 minutos, depois do boot)

[Timer]
OnBootSec=5min
OnUnitActiveSec=2min
Unit=dgclaw-agentes-conferir.service

[Install]
WantedBy=timers.target
FIM
    executar systemctl daemon-reload
    executar systemctl enable dgclaw-agentes.service
    executar systemctl enable dgclaw-agentes-conferir.timer
    ok "unidade dgclaw-agentes.service e timer dgclaw-agentes-conferir.timer habilitados (confira depois de um reinicio com: journalctl -u dgclaw-agentes -b)"
}

# --- 9a. autorizacao dos agentes que ja estao ligados ------------------------------
# Os agentes criados antes da lista branca nascem sem autorizacao de ligar no boot. `dgclaw agente autorizar-ligados` autoriza
# so os que estao ligados e passam na cerca e na conferencia de dentro agora; o que reprova fica sem autorizacao e avisado, e
# nenhum agente e parado (atualizar nao muda o que esta rodando). Idempotente.
autorizar_agentes_ligados() {
    passo "Autorizando os agentes que ja estao ligados a voltar sozinhos no boot"
    local cli="$DG_APP/bin/dgclaw" rc=0
    if [ "$ENSAIO" = 1 ]; then
        info "[ensaio] rodaria 'dgclaw agente autorizar-ligados'"
        return 0
    fi
    if ! tem_jq || [ ! -s "$DG_AGENTES_JSON" ] || [ ! -x "$cli" ]; then
        info "nenhum agente para autorizar ainda"
        return 0
    fi
    "$cli" agente autorizar-ligados || rc=$?
    if [ "$rc" -ne 0 ]; then
        aviso "o 'dgclaw agente autorizar-ligados' terminou com codigo $rc (leia as linhas acima). Os agentes que ficaram sem autorizacao nao voltam sozinhos depois de reiniciar o servidor. Para tentar de novo: sudo dgclaw agente autorizar-ligados"
    fi
}

# Ate o primeiro reinicio nao existe o marcador de "o boot ja passou" e o timer da conferencia so partiria no reinicio. Sem eles a
# conferencia periodica nao revoga nada nessa janela. Marca agora e liga so o timer.
iniciar_conferencia_agora() {
    if [ "$ENSAIO" = 1 ]; then
        info "[ensaio] criaria $R/run/dgclaw/boot-agentes.feito e iniciaria dgclaw-agentes-conferir.timer"
        return 0
    fi
    if ! { mkdir -p -- "$R/run/dgclaw" && : >"$R/run/dgclaw/boot-agentes.feito"; } 2>/dev/null; then
        aviso "nao consegui criar $R/run/dgclaw/boot-agentes.feito. Ate o proximo reinicio do servidor a conferencia periodica das autorizacoes nao revoga nada. Para criar na mao: sudo mkdir -p /run/dgclaw && sudo touch /run/dgclaw/boot-agentes.feito"
    fi
    executar systemctl start dgclaw-agentes-conferir.timer
}

# --- 5b. folga de inotify ---------------------------------------------------------
# Sem isto o Ubuntu 24.04 (max_user_instances=128) nao aguenta mais de uns 20 agentes e o
# container sai com 255 sem log; ver lib/comum.sh. Nunca abaixa um valor que ja e maior.
maior_de() { # maior_de <minimo> <valor-atual-ou-vazio>
    local min="$1" atual="${2:-}"
    case "$atual" in ''|*[!0-9]*) atual=0 ;; esac
    if [ "$atual" -gt "$min" ]; then printf '%s' "$atual"; else printf '%s' "$min"; fi
}

configurar_inotify() {
    passo "Dando folga de inotify aos containers"
    local conf="$R/etc/sysctl.d/90-dgclaw-inotify.conf" inst watches novo
    inst="$(maior_de 1024 "$(cat "$R/proc/sys/fs/inotify/max_user_instances" 2>/dev/null || true)")"
    watches="$(maior_de 524288 "$(cat "$R/proc/sys/fs/inotify/max_user_watches" 2>/dev/null || true)")"
    novo="$(printf '%s\n' \
        '# DG Claw: cada agente gasta de 5 a 6 instancias de inotify do root do host.' \
        '# Com o padrao de 128 o container sai com codigo 255 e sem log.' \
        "fs.inotify.max_user_instances=$inst" \
        "fs.inotify.max_user_watches=$watches")"
    if [ "$ENSAIO" != 1 ] && [ -f "$conf" ] && [ "$(cat "$conf")" = "$novo" ]; then
        ok "$conf ja esta certo (instancias $inst, watches $watches)"
    else
        printf '%s\n' "$novo" | escrever_arquivo "$conf" 644
    fi
    # -p com o arquivo, nunca --system: o --system reaplicaria tudo o que outros deixaram.
    if [ "$ENSAIO" = 1 ]; then
        printf '   [ensaio] sysctl -p %s\n' "$conf"
        return 0
    fi
    # A folga e desejavel, nao essencial: numa VPS em container (LXC, OpenVZ) o sysctl e do
    # provedor e falha sempre. Por isso aqui nao se usa o `executar`, que abortaria o install.
    local erro atual
    if erro="$(sysctl -p "$conf" 2>&1)"; then
        ok "inotify: $inst instancias e $watches watches por usuario"
    else
        atual="$(inotify_limite)"
        aviso "nao consegui aplicar o limite de inotify (sysctl -p $conf: $(printf '%s' "$erro" | tail -1)). O arquivo ficou gravado. O limite atual e ${atual:-desconhecido}; esta VPS provavelmente e um container e quem manda nesse limite e o provedor. Com 5 a 6 instancias por agente, cabem uns $(( ${atual:-0} / 6 )) agentes. Se precisar de mais, peca ao provedor fs.inotify.max_user_instances=1024."
    fi
}

# --- 7. usuario e senha ---------------------------------------------------------
gerar_hash() {
    local cmd hash
    if [ -n "$R" ] && [ -n "${DGCLAW_SENHA_HASH_CMD:-}" ]; then
        cmd="$DGCLAW_SENHA_HASH_CMD"
        hash="$(printf '%s' "$SENHA" | "$cmd")" || falha "o gerador de hash de teste ($cmd) recusou a senha." "confira o script de teste."
    else
        [ -f "$DG_APP/panel/bin/senha-hash.js" ] || falha "nao achei panel/bin/senha-hash.js em ${DG_APP#"$R"}, que gera o hash da senha." \
            "esta copia do DG Claw esta incompleta; atualize o repositorio (git pull) e rode ./install.sh de novo. A senha nao foi gravada."
        hash="$(printf '%s' "$SENHA" | node "$DG_APP/panel/bin/senha-hash.js")" || falha "o panel/bin/senha-hash.js recusou a senha (codigo $?)." \
            "use uma senha de pelo menos 12 caracteres."
    fi
    local re='^scrypt[$][A-Za-z0-9$+/=._:-]+$'
    [[ "$hash" =~ $re ]] || falha "o gerador de hash devolveu algo que nao parece um hash scrypt." \
        "isso e um erro do DG Claw; a senha nao foi gravada. Abra uma issue sem colar a senha."
    printf '%s' "$hash"
}

# gravar_web_env_senha <usuario> <hash>: grava usuario e hash no web.env SEM apagar o resto.
# O usuario pode ter posto ali as chaves de voz (GROQ_API_KEY, ELEVENLABS_API_KEY...) e outros
# ajustes; reescrever o arquivo inteiro a cada atualizacao as perdia. Filtra com grep -v (o hash
# tem $ e outros caracteres especiais, entao nada de sed com ele) e escreve com printf '%s'.
gravar_web_env_senha() {
    local usuario="$1" hash="$2" web_env="$DG_ETC/web.env" resto=""
    trava_arquivo_pegar "$web_env"
    if [ -f "$web_env" ]; then
        resto="$(grep -v -e '^DGCLAW_PANEL_USER=' -e '^DGCLAW_PANEL_PASSWORD_HASH=' "$web_env" || true)"
    fi
    {
        [ -n "$resto" ] && printf '%s\n' "$resto"
        printf "DGCLAW_PANEL_USER=%s\nDGCLAW_PANEL_PASSWORD_HASH='%s'\n" "$usuario" "$hash"
    } | escrever_arquivo "$web_env" 600
    trava_arquivo_soltar "$web_env"
}

# gravar_web_env_usuario <usuario>: troca so a linha DGCLAW_PANEL_USER do web.env, no lugar, e deixa todas as outras
# (inclusive a do hash) intactas e na mesma ordem. Usado quando a senha atual e preservada: o hash nao e lido nem
# regravado, para nao desfazer uma troca de senha feita pelo painel entre a leitura e a gravacao.
gravar_web_env_usuario() {
    local usuario="$1" web_env="$DG_ETC/web.env" linha="" feito=0 saida="" ja=0 n=0
    trava_arquivo_pegar "$web_env"
    if [ -f "$web_env" ]; then
        while IFS= read -r linha || [ -n "$linha" ]; do
            if [[ "$linha" == DGCLAW_PANEL_USER=* ]]; then
                n=$((n + 1))
                [ "$n" = 1 ] && [ "$linha" = "DGCLAW_PANEL_USER=${usuario}" ] && ja=1
                [ "$feito" = 1 ] && continue
                feito=1
                saida+="DGCLAW_PANEL_USER=${usuario}"$'\n'
            else
                saida+="${linha}"$'\n'
            fi
        done <"$web_env"
    fi
    # Usuario ja igual e sem definicao repetida: nao regrava (o arquivo fica como esta, inode e tudo).
    if [ "$ja" = 1 ] && [ "$n" = 1 ]; then
        trava_arquivo_soltar "$web_env"
        return 0
    fi
    [ "$feito" = 1 ] || saida+="DGCLAW_PANEL_USER=${usuario}"$'\n'
    printf '%s' "$saida" | escrever_arquivo "$web_env" 600
    trava_arquivo_soltar "$web_env"
}

configurar_senha() {
    passo "Guardando o usuario e a senha do painel"
    local web_env="$DG_ETC/web.env" hash="" tem=0
    if tem_senha_guardada; then tem=1; fi
    if [ -n "$SENHA" ]; then
        if [ "$ENSAIO" = 1 ]; then
            info "[ensaio] geraria o hash da senha e gravaria ${web_env#"$R"}"
            SENHA=""
            return 0
        fi
        hash="$(gerar_hash)"
        SENHA=""
        SENHA_NOVA=1
        # Senha definida agora: um link de primeiro acesso pendente nao faz mais sentido.
        rm -f "$DG_ETC/primeiro-acesso.json"
        ok "senha nova guardada como hash (a senha em si nao e gravada em lugar nenhum)"
    elif [ "$tem" = 1 ] && [ "$ARG_NOVO_PRIMEIRO_ACESSO" != 1 ]; then
        aviso "nenhuma senha nova chegou; a senha atual do painel continua valendo."
        gravar_web_env_usuario "$USUARIO"
        return 0
    else
        if [ "$ENSAIO" = 1 ]; then
            info "[ensaio] gravaria ${web_env#"$R"} e geraria um link de primeiro acesso (uso unico, 30 min)"
            return 0
        fi
        if [ "$tem" = 1 ]; then
            gravar_web_env_usuario "$USUARIO"
        else
            gravar_web_env_senha "$USUARIO" ""
        fi
        PRIMEIRO_ACESSO_TOKEN="$(gerar_primeiro_acesso "$USUARIO")"
        ok "link de primeiro acesso gerado (vale 30 min, uso unico)"
        return 0
    fi
    gravar_web_env_senha "$USUARIO" "$hash"
}

# --- 8. web ---------------------------------------------------------------------
configurar_web() {
    passo "Ligando o DG Claw Web"
    if ! fonte_tem web/server.js; then
        aviso "web/server.js ainda nao existe neste repositorio; o DG Claw Web nao foi ligado. Rode ./install.sh de novo quando ele chegar."
        return 0
    fi
    criar_pasta 700 "$DG_LIB/web"
    # Par de chaves dos avisos no aparelho. Se falhar, o Web gera na primeira partida: nao derruba a instalacao.
    if [ "$ENSAIO" = 1 ]; then
        info "[ensaio] geraria o par de chaves dos avisos no aparelho em ${DG_LIB#"$R"}/web/push"
    elif fonte_tem web/bin/push-chaves.js; then
        if node "$DG_APP/web/bin/push-chaves.js" "$DG_LIB/web" >/dev/null 2>>"$LOG_INSTALAR"; then
            ok "chaves dos avisos no aparelho prontas em ${DG_LIB#"$R"}/web/push"
        else
            aviso "nao consegui preparar as chaves dos avisos no aparelho (veja ${LOG_INSTALAR#"$R"}). O Web tenta de novo na primeira partida; se os avisos nao funcionarem, rode: node ${DG_APP#"$R"}/web/bin/push-chaves.js ${DG_LIB#"$R"}/web"
        fi
    fi
    if fonte_tem web/package.json; then
        npm_em "$DG_APP/web" ci --omit=dev
        proteger_codigo "$DG_APP" # o npm grava ali
    fi
    # Heredoc SEM aspas so para a porta entrar; o resto do texto nao tem nenhum $.
    cat <<FIM | escrever_arquivo "$DG_UNITS/dgclaw-web.service" 644
[Unit]
Description=DG Claw Web (painel e chat)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
WorkingDirectory=/opt/dgclaw/app/web
Environment=DGCLAW_WEB_HOST=127.0.0.1
Environment=DGCLAW_WEB_PORT=$PORTA_PAINEL
Environment=DGCLAW_AGENTES=/etc/dgclaw/agentes.json
Environment=DGCLAW_WEB_ENV=/etc/dgclaw/web.env
Environment=DGCLAW_WEB_DATA=/var/lib/dgclaw/web
EnvironmentFile=/etc/dgclaw/web.env
ExecStart=/usr/bin/node /opt/dgclaw/app/web/server.js
Restart=always
RestartSec=3
# O painel e por onde o dono entra: com a memoria no limite, o kernel tem de sacrificar outra coisa antes dele.
OOMScoreAdjust=-500
# Endurecimento: so o que e compativel com o que o Web grava e executa (podman exec, systemctl
# is-active, ffmpeg, spawn com uid/gid do agente). Diretiva que ficou de fora leva a razao.
# /etc fica so de leitura, menos /etc/dgclaw (o Web regrava o web.env no primeiro acesso).
ProtectSystem=full
ReadWritePaths=-/etc/dgclaw
# /tmp proprio: o Web so grava em /var/lib/dgclaw/web e nas casas dos agentes, nunca em /tmp.
PrivateTmp=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
RestrictSUIDSGID=yes
RestrictRealtime=yes
LockPersonality=yes
SystemCallArchitectures=native
# NoNewPrivileges fica de fora: o Web roda 'podman exec', e o flag e herdado pelo processo que
# entra no container (quebraria sudo/su e binarios setuid dentro dele).
# ProtectSystem=strict fica de fora: as casas dos agentes (home_host) sao caminhos livres do
# registro e o 'podman exec' grava em /var/lib/containers e /run; nao da para listar com seguranca.
# ProtectHome fica de fora: o 'podman' do root pode ler a configuracao em /root/.config/containers.
# PrivateDevices fica de fora: o 'podman exec' e o ffmpeg precisam de /dev/ptmx e dos dispositivos.
# ProtectKernelTunables e ProtectControlGroups ficam de fora: o 'podman exec' entra no cgroup
# do container e grava em /sys/fs/cgroup.
# ProtectClock e ProtectHostname ficam de fora: implicam politica de dispositivos e namespace
# proprio de UTS, sem ganho que compense o risco para o 'podman exec'.
# RestrictNamespaces fica de fora: o 'podman exec' usa setns para entrar no container.
# RestrictAddressFamilies fica de fora: o Node le as interfaces por AF_NETLINK e o podman usa
# sockets de varias familias; a lista certa nao da para garantir.
# CapabilityBoundingSet fica de fora: o spawn com uid/gid do agente exige CAP_SETUID/CAP_SETGID
# e o podman precisa de CAP_SYS_ADMIN e outras.
# MemoryDenyWriteExecute fica de fora: o JIT do Node precisa de memoria gravavel e executavel.
# UMask fica de fora: mudar a mascara alteraria o modo de arquivos criados sem modo explicito.

[Install]
WantedBy=multi-user.target
FIM
    # Nao liga aqui: o Web le o agentes.json assim que sobe, e o registro so ganha o Admin em
    # configurar_admin. Ligar antes gerava erro vermelho no primeiro boot. Ver ligar_web.
    WEB_PRONTO_PARA_LIGAR=1
}

# ligar_web: liga (ou reinicia) o Web depois que o registro de agentes ja tem o Admin.
ligar_web() {
    [ "${WEB_PRONTO_PARA_LIGAR:-0}" = 1 ] || return 0
    ligar_unidade dgclaw-web.service reiniciar
}

# --- 8b. enderecos dos apps dos agentes ------------------------------------------
# configurar_apps_web: o Web grava o que o dono publicou; quem mexe no Caddy e este servico, chamado pelo
# systemd quando a lista de apps ou a de agentes muda (docs/APPS-WEB.md).
configurar_apps_web() {
    local p_bin="${DG_BIN#"$R"}" p_etc="${DG_ETC#"$R"}" dados
    # O mesmo resolvedor da CLI: considera o ambiente do Web em execucao (sobrescrita da unidade do systemd).
    dados=""
    if [ "$ENSAIO" != 1 ]; then
        dados="$("$DG_APP/bin/dgclaw" app pasta)" || {
            aviso "nao consegui descobrir a pasta de dados do Web para os apps; vigio a pasta padrao. Confira DGCLAW_WEB_DATA em $DG_ETC/web.env."
            dados=""
        }
    fi
    dados="${dados#"$R"}"
    dados="${dados:-${DG_LIB#"$R"}/web}"
    if [ "$PROXY_EXISTENTE" != 1 ]; then criar_pasta 755 "$R$CADDY_PASTA_APPS"; fi
    cat <<FIM | escrever_arquivo "$DG_UNITS/dgclaw-apps.service" 644
[Unit]
Description=DG Claw atualiza os enderecos dos apps dos agentes
StartLimitIntervalSec=0

[Service]
Type=oneshot
User=root
ExecStart=$p_bin/dgclaw app sincronizar
NoNewPrivileges=yes
PrivateTmp=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
TimeoutStartSec=120
FIM
    cat <<FIM | escrever_arquivo "$DG_UNITS/dgclaw-apps.path" 644
[Unit]
Description=DG Claw percebe mudanca nos apps publicados ou nos agentes

[Path]
PathChanged=$dados/apps-web.json
PathChanged=$dados/apps-web-porta-fechada
PathChanged=$p_etc/agentes.json

[Install]
WantedBy=multi-user.target
FIM
    ligar_unidade dgclaw-apps.path
    # Instalacao de novo ou atualizacao: os sites podem ter ficado para tras (formato novo, dominio, modo).
    if [ "$ENSAIO" != 1 ] && [ -f "$R$dados/apps-web.json" ]; then
        "$DG_APP/bin/dgclaw" app sincronizar ||
            aviso "nao consegui atualizar os enderecos dos apps; rode depois: sudo dgclaw app sincronizar"
    fi
}

# --- 9. admin -------------------------------------------------------------------

# instalar_modelo_admin <CLAUDE.md|AGENTS.md>: poe o modelo do Admin em /opt/dgclaw/admin SEM
# passar por cima de um arquivo que a pessoa (ou o proprio Admin) personalizou:
#   - nao existe, ou e igual ao modelo novo: grava / nao mexe;
#   - e exatamente uma versao antiga do modelo (nunca foi editado): troca pelo novo;
#   - qualquer outra coisa (personalizado): nao toca; grava o modelo novo ao lado, como
#     <arquivo>.novo, e avisa. Quem junta os dois e o Admin, seguindo docs/ATUALIZAR.md.
instalar_modelo_admin() {
    local arq="$1" origem="$SCRIPT_DIR/templates/admin/$1" alvo="$DG_ADMIN/$1" sha
    if [ ! -e "$alvo" ]; then
        executar install -m 644 "$origem" "$alvo"
    elif cmp -s "$origem" "$alvo"; then
        ok "$arq do Admin ja esta na versao atual"
        executar rm -f "$alvo.novo"
    else
        sha="$(sha256sum <"$alvo" | cut -d' ' -f1)"
        if modelo_admin_sha_de_fabrica "$sha" "$arq" "$SCRIPT_DIR"; then
            executar install -m 644 "$origem" "$alvo"
            executar rm -f "$alvo.novo"
            ok "$arq do Admin atualizado (estava como veio de fabrica)"
        else
            executar install -m 644 "$origem" "$alvo.novo"
            aviso "o $arq do Admin foi personalizado, entao NAO o troquei. A versao nova ficou ao lado, em ${alvo#"$R"}.novo. Junte as novidades ao seu arquivo (docs/ATUALIZAR.md explica como) e depois apague o .novo."
        fi
    fi
}

configurar_admin() {
    passo "Ligando o Admin (agente de sistema)"
    local p_admin="${DG_ADMIN#"$R"}" p_etc="${DG_ETC#"$R"}" p_app="${DG_APP#"$R"}"
    local provider_runner transcripts

    if ! fonte_tem runner/package.json; then
        falha "a pasta runner/ (o programa que roda cada agente) nao esta neste repositorio." \
            "atualize o repositorio (git pull, branch v1/integracao) e rode ./install.sh de novo."
    fi
    npm_em "$DG_APP/runner" ci
    npm_em "$DG_APP/runner" run build
    proteger_codigo "$DG_APP" # o npm grava ali

    criar_pasta 700 "$DG_ADMIN"
    criar_pasta 700 "$DG_ADMIN/.plataforma"
    criar_pasta 700 "$DG_ADMIN/.plataforma/dgchat"
    criar_pasta 700 "$DG_ETC/runner"
    criar_pasta 750 "$DG_LOG"

    local arq
    for arq in CLAUDE.md AGENTS.md; do
        if fonte_tem "templates/admin/$arq"; then
            instalar_modelo_admin "$arq"
        else
            aviso "templates/admin/$arq ainda nao existe neste repositorio; o Admin vai subir sem esse arquivo de identidade. Rode ./install.sh de novo quando ele chegar."
        fi
    done
    instalar_registro_personalizacoes
    # A secao "Onde voce esta e o que voce consegue fazer" do Admin vai num arquivo proprio, que o
    # runner injeta como system prompt (identidadeArquivo; Claude e Codex). Fica fora do CLAUDE.md
    # e do AGENTS.md de proposito: esses o dono pode personalizar, e este e regravado sempre.
    # A regra numero 1 (templates/ambiente/topo-admin.md) vai no TOPO, antes do admin.md, num arquivo so.
    if fonte_tem templates/ambiente/admin.md; then
        # Arquivo vazio (ou so com espaco) publicaria um Admin sem as regras: recusa antes de mexer no ambiente.md atual.
        local vazio_tpl
        for vazio_tpl in templates/ambiente/admin.md templates/ambiente/topo-admin.md; do
            if fonte_tem "$vazio_tpl" && ! grep -q '[^[:space:]]' "$SCRIPT_DIR/$vazio_tpl"; then
                falha "$vazio_tpl esta vazio neste repositorio; sem ele o Admin subiria sem as regras de seguranca." "baixe o DG Claw de novo (git pull ou clone limpo) e rode ./install.sh outra vez; o ambiente.md atual do Admin nao foi mexido."
            fi
        done
        if fonte_tem templates/ambiente/topo-admin.md; then
            # Junta num temporario e so publica depois de ler as duas fontes inteiras: uma leitura que falhe no meio
            # nunca deixa o Admin com a identidade pela metade.
            local ambiente_tmp
            ambiente_tmp="$(mktemp)"
            if ! cat "$SCRIPT_DIR/templates/ambiente/topo-admin.md" "$SCRIPT_DIR/templates/ambiente/admin.md" >"$ambiente_tmp"; then
                rm -f "$ambiente_tmp"
                falha "nao consegui ler templates/ambiente/topo-admin.md e admin.md para montar o ambiente do Admin." "confira as permissoes desses dois arquivos no repositorio e rode ./install.sh de novo; o ambiente.md atual do Admin nao foi mexido."
            fi
            escrever_arquivo "$DG_ADMIN/.plataforma/ambiente.md" 644 <"$ambiente_tmp"
            rm -f "$ambiente_tmp"
        else
            aviso "templates/ambiente/topo-admin.md nao existe neste repositorio; o Admin vai subir sem a regra numero 1 (responder primeiro e ficar livre). Rode ./install.sh de novo quando ele chegar."
            escrever_arquivo "$DG_ADMIN/.plataforma/ambiente.md" 644 <"$SCRIPT_DIR/templates/ambiente/admin.md"
        fi
    else
        aviso "templates/ambiente/admin.md nao existe neste repositorio; o Admin vai subir sem a secao 'Onde voce esta'. Rode ./install.sh de novo quando ele chegar."
    fi
    instalar_log_erros_admin
    local skill
    local skill_real skills_app
    # No ensaio em servidor limpo a pasta ainda nao existe, e o readlink sai com erro.
    skills_app="$(readlink -f "$DG_APP" || true)/skills"
    for skill in criar-agente trocar-dominio; do
        # Sai do app, ja conferido e protegido, e nao do clone, e so se for uma pasta de verdade dele. A copia
        # troca a pasta inteira (se a do Admin for um link, troca o link, sem tocar no alvo).
        skill_real="$(readlink -f "$DG_APP/skills/$skill")" || skill_real=""
        if { [ "$ENSAIO" = 1 ] && fonte_tem "skills/$skill"; } || { [ -d "$DG_APP/skills/$skill" ] && [ "$skill_real" = "$skills_app/$skill" ]; }; then
            criar_pasta 755 "$DG_ADMIN/.claude"
            criar_pasta 755 "$DG_ADMIN/.claude/skills"
            publicar_codigo "$DG_APP/skills/$skill" "$DG_ADMIN/.claude/skills/$skill"
        else
            aviso "skills/$skill nao existe neste repositorio, ou e um link; nao atualizei essa habilidade do Admin. Ponha a pasta de verdade no lugar e rode ./install.sh de novo."
        fi
    done

    if [ "$PROVEDOR" = codex ]; then
        provider_runner="codex-cli"
        transcripts="/root/.codex/sessions"
    else
        provider_runner="local-cli"
        transcripts="/root/.claude/projects/-opt-dgclaw-admin"
    fi

    if ! tem_jq; then
        if [ "$ENSAIO" = 1 ]; then
            info "[ensaio] o jq ainda nao esta instalado; escreveria runner.json, dgchat.mcp.json e o registro do Admin no agentes.json."
        else
            falha "o jq nao esta instalado, e ele e necessario para escrever os arquivos do Admin." "rode: apt-get install -y jq; depois ./install.sh de novo."
        fi
    else
        # Admin que ainda nao tinha runner.json e instalacao nova: nasce sabendo as novidades. Admin antigo
        # (arquivo ja existe, sem "visto") recebe o aviso uma vez na primeira conversa depois da atualizacao.
        local admin_novo=0
        [ -e "$DG_ADMIN/.plataforma/runner.json" ] || admin_novo=1
        jq -n --arg prov "$provider_runner" --arg admin "$p_admin" --arg app "$p_app" '
            {id: "admin", slug: "admin",
             config: {name: "Admin", cwd: $admin, provider: $prov, model: "", auth: "assinatura",
                      permissionMode: "bypassPermissions", initialPrompt: "",
                      mcpConfig: ($admin + "/.plataforma/dgchat.mcp.json"),
                      identidadeArquivo: ($admin + "/.plataforma/ambiente.md"),
                      allowTools: ["mcp__dgchat__reply", "mcp__dgchat__send_file"],
                      envExtra: {DGCHAT_AGENT: "admin",
                                 DGCHAT_OUTBOUND: ($admin + "/.plataforma/dgchat/outbound.jsonl"),
                                 DGCHAT_ENTREGA: "disco",
                                 CODEX_HOME: "/root/.codex",
                                 DGCLAW_WORKSPACE: $admin,
                                 DGCLAW_CONFIG: ($admin + "/.dgclaw/config.sh"),
                                 DGCLAW_MONITOR_DONO: "admin",
                                 DGCLAW_MONITOR_ESTADO: ($admin + "/.dgclaw/estado/modo-monitor.json"),
                                 DGCLAW_MONITOR_LOG: ($admin + "/.dgclaw/logs/modo-monitor.log")},
                      promptHooks: [("node " + $app + "/scripts/novidades-hook.mjs")],
                      tags: ["dgclaw", "admin"], cofre: []}}' \
            | escrever_arquivo "$DG_ADMIN/.plataforma/runner.json" 444
        if [ "$admin_novo" = 1 ] && [ "$ENSAIO" != 1 ]; then
            if command -v node >/dev/null 2>&1 && [ ! -e "$DG_ADMIN/.dgclaw/novidades-visto.json" ]; then
                DGCLAW_WORKSPACE="$DG_ADMIN" DGCLAW_APP="$DG_APP" node "$DG_APP/scripts/novidades-hook.mjs" --semear \
                    || aviso "nao consegui marcar as novidades como vistas pelo Admin (veja ${DG_ADMIN#"$R"}/.dgclaw/logs/novidades-hook.log); ele pode avisar de novidades na primeira conversa."
            fi
        fi
        # O Admin roda como root em bypassPermissions: sem esta chave o Claude Code abre o aviso
        # "Bypass Permissions mode" e o Enter do runner escolhe "No, exit" (loop, 16/10/2026).
        if [ "$PROVEDOR" != codex ]; then
            garantir_pular_aviso_bypass "$R/root/.claude/settings.json"
        fi
        jq -n --arg admin "$p_admin" --arg app "$p_app" '
            {mcpServers: {dgchat: {command: "node",
                                   args: [($app + "/scripts/dgchat-mcp/server.mjs")],
                                   env: {DGCHAT_AGENT: "admin",
                                         DGCHAT_OUTBOUND: ($admin + "/.plataforma/dgchat/outbound.jsonl")}}}}' \
            | escrever_arquivo "$DG_ADMIN/.plataforma/dgchat.mcp.json" 644
    fi

    gerar_segredo "$DG_ETC/runner/admin.token"

    cat <<'FIM' | escrever_arquivo "$DG_UNITS/dgclaw-admin.service" 644
[Unit]
Description=DG Claw Admin (agente de sistema, roda como root no servidor)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
WorkingDirectory=/opt/dgclaw/app/runner
Environment=HOME=/root RUNNER_AGENT_FILE=/opt/dgclaw/admin/.plataforma/runner.json RUNNER_PORT=4300 RUNNER_BIND=127.0.0.1 RUNNER_LOG=/var/log/dgclaw/admin-runner.log RUNNER_TOKEN_FILE=/etc/dgclaw/runner/admin.token IS_SANDBOX=1
Environment=PATH=/root/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
Environment="RUNNER_LOGIN_HINT=Abra o painel do agente e use o botão Entrar com a assinatura."
UnsetEnvironment=CLAUDECODE CLAUDE_CODE_SESSION_ID CLAUDE_CODE_ENTRYPOINT ANTHROPIC_API_KEY
ExecStart=/usr/bin/node dist/index.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
FIM
    # Sem reiniciar sozinho: quem roda este instalador pode ser o proprio Admin.
    ligar_unidade dgclaw-admin.service avisar

    if tem_jq; then
        agentes_garantir_arquivo
        # codex_home_host vai sempre, mesmo com o Admin no Claude: o runner.json dele usa CODEX_HOME=/root/.codex
        # e o dono pode trocar o Admin para o Codex pelo painel depois (provedor.json), sem rodar o instalador.
        jq -n --arg prov "$PROVEDOR" --arg transcripts "$transcripts" --arg admin "$p_admin" --arg etc "$p_etc" '
            {slug: "admin", nome: "Admin", tipo: "admin", runner: "http://127.0.0.1:4300",
             agente_id: "admin", chat_id: "c_admin", avatar: "🛠️", cor: "#64748b",
             provedor: $prov, modelo: "", transcripts_dir: $transcripts,
             porta_painel: null, proxy_segredo_arquivo: null,
             runner_token_arquivo: ($etc + "/runner/admin.token"),
             home_host: $admin, home_container: $admin,
             codex_home_host: "/root/.codex"}' \
            | agentes_registrar
    fi
    configurar_monitor_admin
}

# configurar_monitor_admin: o MODO MONITOR do Admin (docs/MODO-MONITOR.md). Um timer de 5 min que
# roda `dgclaw-monitor run` como root. Mesmo estado e mesmo log que a sessao do Admin usa nos
# comandos `add`/`rm` (as tres DGCLAW_MONITOR_* tambem estao no envExtra do runner.json do Admin):
# sem isso o timer olharia um arquivo e o Admin gravaria em outro.
configurar_monitor_admin() {
    local p_admin="${DG_ADMIN#"$R"}" p_etc="${DG_ETC#"$R"}" p_app="${DG_APP#"$R"}"
    criar_pasta 700 "$DG_ADMIN/.dgclaw"
    criar_pasta 700 "$DG_ADMIN/.dgclaw/estado"
    criar_pasta 700 "$DG_ADMIN/.dgclaw/logs"
    cat <<FIM | escrever_arquivo "$DG_UNITS/dgclaw-admin-monitor.service" 644
[Unit]
Description=DG Claw modo monitor dos cards do Admin
After=dgclaw-admin.service

[Service]
Type=oneshot
User=root
Environment=HOME=/root
Environment=RUNNER_PORT=4300
Environment=RUNNER_TOKEN_FILE=$p_etc/runner/admin.token
Environment=DGCLAW_MONITOR_DONO=admin
Environment=DGCLAW_MONITOR_ESTADO=$p_admin/.dgclaw/estado/modo-monitor.json
Environment=DGCLAW_MONITOR_LOG=$p_admin/.dgclaw/logs/modo-monitor.log
ExecStart=/usr/bin/python3 $p_app/bin/dgclaw-monitor run
FIM
    cat <<'FIM' | escrever_arquivo "$DG_UNITS/dgclaw-admin-monitor.timer" 644
[Unit]
Description=DG Claw modo monitor dos cards do Admin (a cada 5 minutos)

[Timer]
OnBootSec=5min
OnUnitActiveSec=5min
Persistent=true

[Install]
WantedBy=timers.target
FIM
    ligar_unidade dgclaw-admin-monitor.timer
}

# --- 9b. aviso de nova versao -----------------------------------------------------
# configurar_aviso_atualizacao: o AVISO DE NOVA VERSAO (docs/AVISO-DE-ATUALIZACAO.md). Um timer de 6 h roda
# scripts/checar-atualizacao.mjs, que so le o GitHub publico e guarda o resumo em
# /var/lib/dgclaw/web/atualizacao/ para o painel mostrar a faixa. Nao baixa nem instala nada.
# Quem desliga e a linha DGCLAW_AVISO_ATUALIZACAO=0 do dgclaw.env: o instalador a respeita e NUNCA
# a reescreve nem a cria (sem a linha, o aviso fica ligado).
# A checagem nao enxerga o clone git (ProtectHome=yes): a base oficial de quem usa a branch de personalizacoes vem do
# dgclaw.env, onde o registrar_clone a grava (DGCLAW_BASE_OFICIAL e DGCLAW_PERSONALIZACOES_LOCAIS).
configurar_aviso_atualizacao() {
    local p_app="${DG_APP#"$R"}" p_lib="${DG_LIB#"$R"}" p_log="${DG_LOG#"$R"}" desligar
    desligar="$(env_valor DGCLAW_AVISO_ATUALIZACAO)"
    desligar="${desligar//[\'\"]/}"
    criar_pasta 700 "$DG_LIB/web"
    criar_pasta 700 "$DG_LIB/web/atualizacao"
    criar_pasta 750 "$DG_LOG"
    # Alvo do flock que serializa as checagens (unidade e CLI). So existe, nunca e apagado nem recriado:
    # `install`/`mv` trocariam o arquivo no meio de uma checagem e quebrariam a trava.
    executar touch "$DG_LIB/web/atualizacao/.trava"
    executar chmod 600 "$DG_LIB/web/atualizacao/.trava"
    cat <<FIM | escrever_arquivo "$DG_UNITS/dgclaw-checar-atualizacao.service" 644
[Unit]
Description=DG Claw confere se saiu versao nova (so le o GitHub, nao instala nada)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=root
ExecStart=/usr/bin/flock -w 90 -E 75 $p_lib/web/atualizacao/.trava /usr/bin/node $p_app/scripts/checar-atualizacao.mjs
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=$p_lib/web/atualizacao $p_log
PrivateTmp=yes
ProtectHome=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
TimeoutStartSec=120
FIM
    cat <<'FIM' | escrever_arquivo "$DG_UNITS/dgclaw-checar-atualizacao.timer" 644
[Unit]
Description=DG Claw confere se saiu versao nova (a cada 6 horas)

[Timer]
OnBootSec=15min
OnUnitActiveSec=6h
RandomizedDelaySec=30min
Persistent=true

[Install]
WantedBy=timers.target
FIM
    if [ "$desligar" = 0 ]; then
        executar systemctl daemon-reload
        executar systemctl disable --now dgclaw-checar-atualizacao.timer
        info "aviso de nova versao instalado, mas desligado (DGCLAW_AVISO_ATUALIZACAO=0 no dgclaw.env). Para ligar: dgclaw atualizar --aviso ligar"
        return 0
    fi
    ligar_unidade dgclaw-checar-atualizacao.timer
    # Confere logo: depois de atualizar, o estado velho ("tem versao nova") nao pode ficar ate a proxima rodada.
    executar systemctl start --no-block dgclaw-checar-atualizacao.service
}

# --- 9e. limpeza diaria das chaves do suporte ---------------------------------------
# configurar_suporte_limpar: um timer diario roda `dgclaw suporte limpar`, que tira do authorized_keys do
# root as chaves do suporte DG que ja venceram (docs/PROJETO-DE-CLIENTE.md). O sshd ja recusa a chave vencida
# sozinho (expiry-time); o timer so tira a linha morta do arquivo. Nao liga acesso nenhum: sem chave do
# suporte no arquivo ele nao faz nada. ProtectHome fica desligado porque o arquivo mora em /root/.ssh.
configurar_suporte_limpar() {
    local p_log="${DG_LOG#"$R"}" p_bin="${DG_BIN#"$R"}" p_lib="${DG_LIB#"$R"}"
    criar_pasta 750 "$DG_LOG"
    criar_pasta 700 "$DG_LIB/suporte"
    cat <<FIM | escrever_arquivo "$DG_UNITS/dgclaw-suporte-limpar.service" 644
[Unit]
Description=DG Claw tira as chaves vencidas do suporte DG (authorized_keys do root)

[Service]
Type=oneshot
User=root
ExecStart=$p_bin/dgclaw suporte limpar
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=/root/.ssh $p_log $p_lib/suporte
PrivateTmp=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
TimeoutStartSec=60
FIM
    cat <<'FIM' | escrever_arquivo "$DG_UNITS/dgclaw-suporte-limpar.timer" 644
[Unit]
Description=DG Claw tira as chaves vencidas do suporte DG (uma vez por dia)

[Timer]
OnCalendar=daily
RandomizedDelaySec=1h
Persistent=true

[Install]
WantedBy=timers.target
FIM
    ligar_unidade dgclaw-suporte-limpar.timer
}

# --- 9c. boletins de seguranca ----------------------------------------------------
# configurar_boletins_seguranca: o AVISO DE SEGURANCA (docs/BOLETINS-DE-SEGURANCA.md). Um timer de 1 h roda
# scripts/checar-boletins.mjs, que so le o GitHub publico e guarda os boletins pendentes em
# /var/lib/dgclaw/web/atualizacao/boletins.json para o painel mostrar a janela e o selo. Nao baixa nem instala nada.
# Quem desliga e a linha DGCLAW_BOLETINS_SEGURANCA=0 do dgclaw.env: o instalador a respeita e NUNCA a reescreve
# nem a cria (sem a linha, o aviso fica ligado).
configurar_boletins_seguranca() {
    local p_app="${DG_APP#"$R"}" p_lib="${DG_LIB#"$R"}" p_log="${DG_LOG#"$R"}" desligar
    desligar="$(env_valor DGCLAW_BOLETINS_SEGURANCA)"
    desligar="${desligar//[\'\"]/}"
    criar_pasta 700 "$DG_LIB/web"
    criar_pasta 700 "$DG_LIB/web/atualizacao"
    criar_pasta 750 "$DG_LOG"
    # Alvo do flock: so existe, nunca e apagado nem recriado (trocar o arquivo no meio de uma checagem quebraria a trava).
    executar touch "$DG_LIB/web/atualizacao/.trava-boletins"
    executar chmod 600 "$DG_LIB/web/atualizacao/.trava-boletins"
    cat <<FIM | escrever_arquivo "$DG_UNITS/dgclaw-checar-boletins.service" 644
[Unit]
Description=DG Claw confere se saiu boletim de seguranca (so le o GitHub, nao instala nada)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=root
ExecStart=/usr/bin/flock -w 90 -E 75 $p_lib/web/atualizacao/.trava-boletins /usr/bin/node $p_app/scripts/checar-boletins.mjs
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=$p_lib/web/atualizacao $p_log
PrivateTmp=yes
ProtectHome=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
TimeoutStartSec=120
FIM
    cat <<'FIM' | escrever_arquivo "$DG_UNITS/dgclaw-checar-boletins.timer" 644
[Unit]
Description=DG Claw confere se saiu boletim de seguranca (a cada 1 hora)

[Timer]
OnBootSec=5min
OnUnitActiveSec=1h
RandomizedDelaySec=5min
Persistent=true

[Install]
WantedBy=timers.target
FIM
    if [ "$desligar" = 0 ]; then
        executar systemctl daemon-reload
        executar systemctl disable --now dgclaw-checar-boletins.timer
        info "boletins de seguranca instalados, mas desligados (DGCLAW_BOLETINS_SEGURANCA=0 no dgclaw.env). Para ligar, apague essa linha e rode ./install.sh de novo."
        return 0
    fi
    ligar_unidade dgclaw-checar-boletins.timer
    # Confere logo: depois de atualizar, a lista de pendentes velha nao pode ficar ate a proxima rodada.
    executar systemctl start --no-block dgclaw-checar-boletins.service
}

# --- 9d. ronda de seguranca ---------------------------------------------------------
# configurar_ronda_seguranca: a RONDA DE SEGURANCA DE FABRICA (docs/RONDA-DE-SEGURANCA.md). Unidades do
# systemd, todas rodando seguranca/ronda/ronda.py (Python da biblioteca padrao):
#   dgclaw-ronda.timer           3 vezes ao dia (DGCLAW_RONDA_HORARIOS, padrao "07:00 13:00 19:00", fuso do servidor)
#   dgclaw-ronda-vigia.timer     de hora em hora: confere se a rodada agendada terminou e, se nao, roda de novo uma vez
#   dgclaw-ronda-inventario.timer a cada 3 dias refaz o inventario personalizado (o app atualizado tambem o refaz)
#   dgclaw-seguranca-pedidos.path o painel (que nao e root) deixa pedidos em web/seguranca/pedidos; o root os executa
#   dgclaw-emergencia-estado.timer a cada 10 min regrava o estado do botao de emergencia (`dgclaw emergencia estado`)
# A ronda e root porque precisa ler dpkg/ss e, nos casos do catalogo fechado (seguranca/acoes-permitidas.json), aplicar
# a acao. Por isso o endurecimento e o possivel: ProtectSystem=strict so no inventario, que nao aplica nada; nas outras
# unidades o apt, o nft e o sysctl precisam escrever em /usr, /etc e /proc/sys. Roda tanto na instalacao quanto na
# atualizacao (o `dgclaw atualizar` roda o instalador de novo). Quem desliga e a linha DGCLAW_RONDA_SEGURANCA=0 do
# dgclaw.env: o instalador a respeita e NUNCA a reescreve nem a cria (sem a linha, a ronda fica ligada).
# ronda_servidor_pequeno: verdadeiro quando a ronda deve rodar no modo economico. Mesma regra do ronda.py (modo_economico):
# DGCLAW_RONDA_ECONOMICA=1 forca, =0 desliga; sem ela, MemTotal ate 4,5 GiB. DGCLAW_MEMINFO troca o /proc/meminfo nos testes.
ronda_servidor_pequeno() {
    local forcado mem_kb
    forcado="${DGCLAW_RONDA_ECONOMICA:-$(env_valor DGCLAW_RONDA_ECONOMICA)}"
    forcado="${forcado//[\'\"]/}"
    case "$forcado" in
        1) return 0 ;;
        0) return 1 ;;
    esac
    # meminfo ilegivel = nao sei o tamanho: fica o modo normal (o ronda.py decide do mesmo jeito)
    mem_kb="$(awk '/^MemTotal:/ {print $2}' "${DGCLAW_MEMINFO:-/proc/meminfo}" 2>/dev/null)" || mem_kb=""
    [[ "$mem_kb" =~ ^[0-9]+$ ]] && [ "$mem_kb" -le 4718592 ]
}

configurar_ronda_seguranca() {
    local p_app="${DG_APP#"$R"}" p_lib="${DG_LIB#"$R"}" p_log="${DG_LOG#"$R"}" p_bin="${DG_BIN#"$R"}" desligar horarios h linhas="" py cargas limites
    desligar="$(env_valor DGCLAW_RONDA_SEGURANCA)"
    desligar="${desligar//[\'\"]/}"
    horarios="$(env_valor DGCLAW_RONDA_HORARIOS)"
    horarios="${horarios//[\'\"]/}"
    if [ -z "$horarios" ]; then
        # Servidor pequeno (ate 4,5 GiB): a ronda e a maior consumidora de memoria da fabrica, entao roda uma vez por dia,
        # de madrugada. Horario escolhido pela pessoa em DGCLAW_RONDA_HORARIOS sempre vale.
        if ronda_servidor_pequeno; then
            horarios="04:00"
            info "servidor pequeno (ate 4,5 GB de memoria): a ronda de seguranca roda uma vez por dia, as 04:00, no modo economico. Para outro horario, ponha DGCLAW_RONDA_HORARIOS=\"HH:MM\" no dgclaw.env e rode ./install.sh de novo."
        else
            horarios="07:00 13:00 19:00"
        fi
    fi
    for h in $horarios; do
        if [[ "$h" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]]; then
            linhas+="OnCalendar=*-*-* $h:00"$'\n'
        else
            aviso "o horario '$h' de DGCLAW_RONDA_HORARIOS no dgclaw.env nao e HH:MM; usei o padrao 07:00 13:00 19:00. Corrija a linha e rode ./install.sh de novo."
            linhas=""
            break
        fi
    done
    [ -n "$linhas" ] || linhas=$'OnCalendar=*-*-* 07:00:00\nOnCalendar=*-*-* 13:00:00\nOnCalendar=*-*-* 19:00:00\n'
    if ! command -v python3 >/dev/null 2>&1; then
        aviso "o python3 nao esta instalado, entao a ronda de seguranca nao foi instalada. Rode: apt-get install -y python3; depois ./install.sh de novo."
        return 0
    fi
    criar_pasta 700 "$DG_LIB/seguranca"
    criar_pasta 700 "$DG_LIB/web"
    criar_pasta 700 "$DG_LIB/web/seguranca"
    criar_pasta 700 "$DG_LIB/web/seguranca/pedidos"
    criar_pasta 700 "$DG_LIB/web/seguranca/pedidos/feitos"
    criar_pasta 750 "$DG_LOG"
    py="/usr/bin/python3 -I $p_app/seguranca/ronda/ronda.py"
    # Sem RestrictSUIDSGID aqui: o apt do catalogo pode atualizar pacote com binario setuid (sudo, openssh), e a trava
    # barraria o dpkg. O inventario, que nao instala nada, leva a trava.
    cargas="NoNewPrivileges=yes
ProtectHome=read-only
PrivateTmp=yes
ProtectControlGroups=yes
ProtectKernelModules=yes
ProtectClock=yes
RestrictRealtime=yes
LockPersonality=yes
SystemCallArchitectures=native"
    # Limites so da ronda, do vigia e do inventario (os pedidos do dono rodam apt e nft e nao podem morrer no meio). Num
    # servidor de 4 GB o OOM do kernel tem de escolher a ronda e nunca um agente: OOMScoreAdjust a poe no topo da lista,
    # MemoryMax faz o cgroup matar so ela, e o vigia, ao ver o oom-kill, refaz a rodada no modo economico.
    limites="MemoryHigh=450M
MemoryMax=600M
MemorySwapMax=0
OOMScoreAdjust=1000
Nice=19
IOSchedulingClass=idle
CPUQuota=50%"
    cat <<FIM | escrever_arquivo "$DG_UNITS/dgclaw-ronda.service" 644
[Unit]
Description=DG Claw ronda de seguranca (varre as falhas que afetam esta instalacao)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=root
ExecStart=$py executar
TimeoutStartSec=1800
$cargas
$limites
FIM
    {
        printf '[Unit]\nDescription=DG Claw ronda de seguranca (horarios de DGCLAW_RONDA_HORARIOS)\n\n[Timer]\n'
        printf '%s' "$linhas"
        printf 'RandomizedDelaySec=20min\nPersistent=true\nUnit=dgclaw-ronda.service\n\n[Install]\nWantedBy=timers.target\n'
    } | escrever_arquivo "$DG_UNITS/dgclaw-ronda.timer" 644
    cat <<FIM | escrever_arquivo "$DG_UNITS/dgclaw-ronda-vigia.service" 644
[Unit]
Description=DG Claw confere se a ronda de seguranca terminou (e roda de novo uma vez se nao)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=root
ExecStart=$py vigiar
TimeoutStartSec=3600
$cargas
$limites
FIM
    cat <<'FIM' | escrever_arquivo "$DG_UNITS/dgclaw-ronda-vigia.timer" 644
[Unit]
Description=DG Claw vigia da ronda de seguranca (de hora em hora)

[Timer]
OnCalendar=hourly
RandomizedDelaySec=2min
Persistent=true
Unit=dgclaw-ronda-vigia.service

[Install]
WantedBy=timers.target
FIM
    cat <<FIM | escrever_arquivo "$DG_UNITS/dgclaw-ronda-inventario.service" 644
[Unit]
Description=DG Claw refaz o inventario da ronda de seguranca (so le, nao aplica nada)

[Service]
Type=oneshot
User=root
ExecStart=$py inventariar
TimeoutStartSec=600
ProtectSystem=strict
ReadWritePaths=$p_lib/seguranca $p_log
ProtectKernelTunables=yes
RestrictSUIDSGID=yes
$cargas
$limites
FIM
    cat <<'FIM' | escrever_arquivo "$DG_UNITS/dgclaw-ronda-inventario.timer" 644
[Unit]
Description=DG Claw inventario da ronda de seguranca (a cada 3 dias)

[Timer]
OnBootSec=40min
OnUnitActiveSec=3d
RandomizedDelaySec=1h
Persistent=true
Unit=dgclaw-ronda-inventario.service

[Install]
WantedBy=timers.target
FIM
    # PathChanged e nao DirectoryNotEmpty: a pasta nunca fica vazia (feitos/ mora dentro dela), e DirectoryNotEmpty
    # religaria o servico sem parar ate o systemd barrar a unidade por excesso de partidas. O Web grava
    # .<uuid>.tmp e renomeia para <uuid>.json; o rename dispara o PathChanged, e o executor ignora o que comeca com ponto.
    cat <<FIM | escrever_arquivo "$DG_UNITS/dgclaw-seguranca-pedidos.path" 644
[Unit]
Description=DG Claw pedidos do painel para a ronda de seguranca

[Path]
PathChanged=$p_lib/web/seguranca/pedidos
MakeDirectory=yes
DirectoryMode=0700
Unit=dgclaw-seguranca-pedidos.service

[Install]
WantedBy=multi-user.target
FIM
    cat <<FIM | escrever_arquivo "$DG_UNITS/dgclaw-seguranca-pedidos.service" 644
[Unit]
Description=DG Claw executa os pedidos do painel para a ronda de seguranca (so os tipos aceitos, nunca comando livre)

[Service]
Type=oneshot
User=root
ExecStart=$p_bin/dgclaw seguranca pedido-todos
TimeoutStartSec=1800
$cargas
Nice=10
FIM
    cat <<FIM | escrever_arquivo "$DG_UNITS/dgclaw-emergencia-estado.service" 644
[Unit]
Description=DG Claw regrava o estado do botao de emergencia para a tela do painel

[Service]
Type=oneshot
User=root
ExecStart=$p_bin/dgclaw emergencia estado
TimeoutStartSec=120
FIM
    cat <<'FIM' | escrever_arquivo "$DG_UNITS/dgclaw-emergencia-estado.timer" 644
[Unit]
Description=DG Claw estado do botao de emergencia (a cada 10 minutos)

[Timer]
OnBootSec=2min
OnUnitActiveSec=10min
Unit=dgclaw-emergencia-estado.service

[Install]
WantedBy=timers.target
FIM
    if [ "$desligar" = 0 ]; then
        executar systemctl daemon-reload
        executar systemctl disable --now dgclaw-ronda.timer dgclaw-ronda-vigia.timer dgclaw-ronda-inventario.timer dgclaw-seguranca-pedidos.path dgclaw-emergencia-estado.timer
        info "ronda de seguranca instalada, mas desligada (DGCLAW_RONDA_SEGURANCA=0 no dgclaw.env). Para ligar, apague essa linha e rode ./install.sh de novo."
        return 0
    fi
    ligar_unidade dgclaw-ronda.timer
    ligar_unidade dgclaw-ronda-vigia.timer
    ligar_unidade dgclaw-ronda-inventario.timer
    ligar_unidade dgclaw-seguranca-pedidos.path
    ligar_unidade dgclaw-emergencia-estado.timer
    # Roda logo: depois de instalar ou atualizar, o painel nao pode esperar ate o proximo horario para ter a primeira ronda.
    executar systemctl start --no-block dgclaw-ronda.service
}

# --- 9d2. sentinela do servidor ---------------------------------------------------------
# configurar_sentinela: a SENTINELA DO SERVIDOR (docs/SENTINELA.md). Vigia disco, memoria, agentes e servicos a cada minuto
# (dgclaw-sentinela.timer chama seguranca/sentinela/sentinela.py rodar, Python da biblioteca padrao, como root) e avisa o dono.
# Tambem protege o que nao pode morrer quando a memoria acaba: o ssh e o caddy ganham um drop-in de OOMScoreAdjust (o do
# dgclaw-web esta na propria unidade) e o journal ganha um teto. Regras de atualizacao: o /etc/dgclaw/sentinela.conf so e criado
# se nao existir (quem configura e `dgclaw sentinela configurar`, linha a linha) e o teto do journal so entra se a pessoa
# nao tiver definido o dela. Nada aqui reinicia ssh, caddy ou agente: o drop-in vale na proxima vez que subirem.
unidade_existe() { command -v systemctl >/dev/null 2>&1 && systemctl cat "$1" >/dev/null 2>&1; }

journal_tem_teto() {
    local f
    for f in "$R/etc/systemd/journald.conf" "$R"/etc/systemd/journald.conf.d/*.conf; do
        [ -f "$f" ] || continue
        grep -Eq '^[[:space:]]*SystemMaxUse=' "$f" && return 0
    done
    return 1
}

configurar_sentinela() {
    local p_app="${DG_APP#"$R"}" ssh_unidade="" jd="$R/etc/systemd/journald.conf.d/90-dgclaw.conf"
    if ! command -v python3 >/dev/null 2>&1; then
        aviso "o python3 nao esta instalado, entao a sentinela do servidor nao foi instalada. Rode: apt-get install -y python3; depois ./install.sh de novo."
        return 0
    fi
    criar_pasta 700 "$DG_LIB/sentinela"
    criar_pasta 700 "$DG_LIB/reserva"
    criar_pasta 700 "$DG_LIB/web"
    criar_pasta 750 "$DG_LIB/web/sentinela"
    criar_pasta 750 "$DG_LOG"
    cat <<FIM | escrever_arquivo "$DG_UNITS/dgclaw-sentinela.service" 644
[Unit]
Description=DG Claw sentinela do servidor (disco, memoria, agentes e servicos)

[Service]
Type=oneshot
User=root
ExecStart=/usr/bin/python3 -I $p_app/seguranca/sentinela/sentinela.py rodar
# A sentinela e quem avisa que o servidor esta morrendo: tem de ser a ultima a ser escolhida pelo OOM, nao pode passar de
# 96 MB nem ficar na fila atras de quem esta sufocando a maquina. O timer roda a cada 60 s; passar de 55 s e erro.
OOMScoreAdjust=-900
MemoryMax=96M
Nice=-5
TimeoutStartSec=55
FIM
    cat <<'FIM' | escrever_arquivo "$DG_UNITS/dgclaw-sentinela.timer" 644
[Unit]
Description=DG Claw sentinela do servidor (a cada minuto)

[Timer]
OnBootSec=1min
OnUnitActiveSec=1min
AccuracySec=1s
Unit=dgclaw-sentinela.service

[Install]
WantedBy=timers.target
FIM
    # O dono nao pode ficar trancado fora: ssh e caddy so morrem depois de tudo o mais (o painel tem -500 na propria unidade).
    if unidade_existe ssh.service; then ssh_unidade=ssh
    elif unidade_existe sshd.service; then ssh_unidade=sshd
    fi
    if [ -n "$ssh_unidade" ]; then
        printf '[Service]\nOOMScoreAdjust=-900\n' | escrever_arquivo "$DG_UNITS/$ssh_unidade.service.d/90-dgclaw-oom.conf" 644
    else
        info "nao achei a unidade do ssh (ssh.service nem sshd.service); pulei a protecao contra falta de memoria dele."
    fi
    printf '[Service]\nOOMScoreAdjust=-500\n' | escrever_arquivo "$DG_UNITS/caddy.service.d/90-dgclaw-oom.conf" 644
    # Teto do journal: so se a pessoa nao definiu o dela e o arquivo nosso ainda nao existe (nunca se reescreve configuracao alheia).
    if [ ! -e "$jd" ] && ! journal_tem_teto; then
        printf '[Journal]\nSystemMaxUse=1G\n' | escrever_arquivo "$jd" 644
        if [ "$ENSAIO" != 1 ] && command -v systemctl >/dev/null 2>&1; then
            systemctl restart systemd-journald >/dev/null 2>&1 \
                || aviso "nao consegui reiniciar o systemd-journald; o teto de 1 GB do journal vale a partir do proximo reinicio da maquina."
        fi
    fi
    if [ ! -e "$DG_ETC/sentinela.conf" ]; then
        cat <<'FIM' | escrever_arquivo "$DG_ETC/sentinela.conf" 600
# DG Claw: configuracao da sentinela do servidor (docs/SENTINELA.md).
# Formato CHAVE=valor, lido linha a linha (nunca executado). Para mudar sem aparecer no historico do shell:
#   sudo dgclaw sentinela configurar --perguntar
# As linhas abaixo mostram os padroes. Este arquivo nunca e reescrito pelo instalador.
#NOME_SERVIDOR=
#DISCO_AVISO=75
#DISCO_SERIO=85
#DISCO_CRITICO=92
#DISCO_EXTREMO=97
#RAM_AVISO=85
#RAM_SERIO=92
#RAM_CRITICO=96
#RESERVA_GB=2
#FAXINA_AUTOMATICA=1
#ALIVIO_RAM_AUTOMATICO=1
#REPETIR_AVISO_MIN=360
#REPETIR_SERIO_MIN=60
#REPETIR_CRITICO_MIN=10
#AGENTE_CAIDO_RODADAS=2
#TELEGRAM_TOKEN=
#TELEGRAM_CHATS=
#EMAIL_SMTP_HOST=
#EMAIL_SMTP_PORTA=587
#EMAIL_USUARIO=
#EMAIL_SENHA=
#EMAIL_DE=
#EMAIL_PARA=
#PULSO_URL=
FIM
    fi
    ligar_unidade dgclaw-sentinela.timer
    # Roda logo: depois de instalar ou atualizar, o painel nao pode esperar um minuto para ter o primeiro estado.
    executar systemctl start --no-block dgclaw-sentinela.service
    info "sentinela do servidor instalada. Sem Telegram ou e-mail configurados, os alarmes so aparecem no painel: ligue os avisos com: sudo dgclaw sentinela configurar --perguntar (docs/SENTINELA.md)."
}

# --- 9d3. relatorio noturno de uso ------------------------------------------------------
# configurar_relatorio_noturno: instala as unidades do RELATORIO NOTURNO (docs/RELATORIO-NOTURNO.md), que manda a quem da suporte
# so NUMEROS do uso dos agentes (nunca trecho de conversa). Vem DESLIGADO: so `dgclaw relatorio-noturno ligar` o liga, e
# `desligar` o desliga. Por isso aqui nao ha enable, start nem disable: atualizar nao religa nem desliga o que a pessoa escolheu.
# O .conf so e criado se nao existir (quem configura e `dgclaw relatorio-noturno configurar`, linha a linha) e o horario que a
# pessoa escolheu fica num ajuste a parte (timer.d/90-hora.conf), que este instalador nunca toca.
configurar_relatorio_noturno() {
    local p_app="${DG_APP#"$R"}"
    if ! command -v python3 >/dev/null 2>&1; then
        aviso "o python3 nao esta instalado, entao o relatorio noturno nao foi instalado. Rode: apt-get install -y python3; depois ./install.sh de novo."
        return 0
    fi
    criar_pasta 700 "$DG_LIB/relatorio-noturno"
    criar_pasta 750 "$DG_LOG"
    cat <<FIM | escrever_arquivo "$DG_UNITS/dgclaw-relatorio-noturno.service" 644
[Unit]
Description=DG Claw relatorio noturno de uso (so numeros, sem conversa)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=root
ExecStart=/usr/bin/python3 -I $p_app/scripts/relatorio-noturno/relatorio.py rodar
Nice=10
MemoryMax=512M
TimeoutStartSec=600
FIM
    cat <<'FIM' | escrever_arquivo "$DG_UNITS/dgclaw-relatorio-noturno.timer" 644
[Unit]
Description=DG Claw relatorio noturno de uso (uma vez por noite)

[Timer]
OnCalendar=*-*-* 02:30:00
Persistent=true
RandomizedDelaySec=15min
Unit=dgclaw-relatorio-noturno.service

[Install]
WantedBy=timers.target
FIM
    if [ ! -e "$DG_ETC/relatorio-noturno.conf" ]; then
        cat <<'FIM' | escrever_arquivo "$DG_ETC/relatorio-noturno.conf" 600
# DG Claw: configuracao do relatorio noturno de uso (docs/RELATORIO-NOTURNO.md).
# So para quem esta em plano de manutencao. Vem DESLIGADO: ligue com `sudo dgclaw relatorio-noturno ligar`.
# Formato CHAVE=valor, lido linha a linha (nunca executado). Para mudar sem aparecer no historico do shell:
#   sudo dgclaw relatorio-noturno configurar --perguntar
# Este arquivo nunca e reescrito pelo instalador.
#APELIDO_SERVIDOR=
#DESTINO_URL=
#DESTINO_TOKEN=
#TELEGRAM_TOKEN=
#TELEGRAM_CHATS=
#ANONIMIZAR_AGENTES=0
#HORA=02:30
FIM
    fi
    executar systemctl daemon-reload
    info "relatorio noturno: as unidades foram instaladas e a sua escolha anterior (ligado ou desligado) foi preservada; numa instalacao nova ele comeca desligado. Para ligar: sudo dgclaw relatorio-noturno configurar --perguntar e depois sudo dgclaw relatorio-noturno ligar (docs/RELATORIO-NOTURNO.md)."
}

# --- 9d. anonimizar documentos (detector opcional) --------------------------------
# A unidade-modelo dgclaw-anonimizar-instalar@<nivel>.service roda lib/anonimizar-instalar.sh como root. So o Web a
# dispara (systemctl start --no-block), e so com os dois niveis fixos "leitores" e "completo". Aqui so se grava a
# unidade; nada e instalado ate o dono pedir pela tela Anonimizar. Reescrever a unidade nao apaga o que ja foi instalado.
configurar_anonimizar() {
    passo "Preparando a instalacao opcional do detector de nomes (Anonimizar documentos)"
    if ! fonte_tem lib/anonimizar-instalar.sh; then
        aviso "lib/anonimizar-instalar.sh ainda nao existe neste repositorio; a unidade do detector de nomes nao foi criada."
        return 0
    fi
    cat <<'FIM' | escrever_arquivo "$DG_UNITS/dgclaw-anonimizar-instalar@.service" 644
[Unit]
Description=DG Claw: instalar o detector de nomes da anonimizacao (%i)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
WorkingDirectory=/opt/dgclaw/app
TimeoutStartSec=3600
ExecStart=/bin/bash /opt/dgclaw/app/lib/anonimizar-instalar.sh %i
FIM
    executar systemctl daemon-reload
}

# --- 10. imagem -----------------------------------------------------------------
imagem_pronta() {
    local id
    [ -s "$R/var/lib/dgclaw-imagens/login-imagem-$VERSAO" ] || return 1
    id="$(podman image inspect --format '{{.Id}}' "localhost/dgclaw-login:$VERSAO" 2>/dev/null)" || return 1
    [ -n "$id" ] && [ "${id#sha256:}" = "$(sed 's/^sha256://' "$R/var/lib/dgclaw-imagens/login-imagem-$VERSAO")" ] && podman image exists "localhost/dgclaw-agente:$VERSAO" >/dev/null 2>&1 &&
        podman image exists "localhost/dgclaw-login:$VERSAO" >/dev/null 2>&1
}

construir_imagem() {
    passo "Preparando a criacao dos agentes pelo painel"
    if ! fonte_tem container/Containerfile; then
        aviso "container/Containerfile ainda nao existe neste repositorio; a imagem nao foi construida. Rode ./install.sh de novo quando ele chegar."
        return 0
    fi
    criar_pasta 700 "$R/var/lib/dgclaw-imagens"
    # O comando fica numa linha so dentro do bash -c: o systemd nao faz redirecionamento sozinho.
    cat <<FIM | escrever_arquivo "$DG_UNITS/dgclaw-imagem.service" 644
[Unit]
Description=DG Claw: construir a imagem dos agentes
After=network-online.target podman.service
Wants=network-online.target

[Service]
Type=oneshot
WorkingDirectory=/opt/dgclaw/app
TimeoutStartSec=3600
ExecStart=/bin/bash -c 'exec podman build --http-proxy=false --ignorefile /opt/dgclaw/app/container/ignore --build-arg COM_NAVEGADOR=1 -t localhost/dgclaw-agente:$VERSAO -t localhost/dgclaw-agente:latest -t localhost/dgclaw-login-base:instalada -f /opt/dgclaw/app/container/Containerfile /opt/dgclaw/app >>/var/log/dgclaw/imagem.log 2>&1'
ExecStart=/bin/bash -c 'exec podman build --iidfile /var/lib/dgclaw-imagens/login-imagem-$VERSAO --pull=never --network=none --http-proxy=false -t localhost/dgclaw-login:instalada -t localhost/dgclaw-login:$VERSAO /opt/dgclaw/app/container/login >>/var/log/dgclaw/imagem.log 2>&1'
FIM
    executar systemctl daemon-reload
    if [ "$SEM_IMAGEM" = 1 ]; then
        info "preparacao adiada para criar seu primeiro agente pelo Admin. Comando tecnico: dgclaw imagem construir"
        return 0
    fi
    if imagem_pronta; then
        ok "a imagem localhost/dgclaw-agente:$VERSAO ja existe"
    elif [ "$(systemctl is-active dgclaw-imagem.service 2>/dev/null || true)" = activating ]; then
        ok "a imagem ja esta sendo construida (acompanhe: tail -f /var/log/dgclaw/imagem.log)"
    else
        executar systemctl start --no-block dgclaw-imagem.service
        info "a construcao leva alguns minutos e roda sozinha. Acompanhe com: dgclaw imagem status"
    fi
}

# --- 11. testes finais ----------------------------------------------------------

# esperar_http <segundos> <curl args...>: tenta ate dar certo; qualquer resposta HTTP conta.
esperar_http() {
    local limite="$1"; shift
    local inicio=$SECONDS
    while true; do
        if curl -sS --max-time 8 -o /dev/null "$@" 2>/dev/null; then return 0; fi
        if [ $((SECONDS - inicio)) -ge "$limite" ]; then return 1; fi
        sleep 3
    done
}

primeiro_boot() {
    local marca="$DG_LIB/web/admin-saudado" cfg corpo
    if [ -e "$marca" ]; then
        ok "o Admin ja foi avisado do primeiro boot"
        return 0
    fi
    if ! tem_jq; then return 0; fi
    corpo="$(jq -n --arg t '<plataforma recado="primeiro-boot">Aviso da plataforma, não do dono. Cumprimente o dono agora pelo chat c_admin. Siga a seção primeiro-boot de /opt/dgclaw/app/docs/AVISOS-AO-ADMIN.md.</plataforma>' \
        '{text: $t, submit: true}')"
    # O token vai por arquivo de configuracao do curl (modo 600), nunca na linha de comando.
    cfg="$(mktemp)"
    chmod 600 "$cfg"
    printf 'header = "Authorization: Bearer %s"\n' "$(cat "$DG_ETC/runner/admin.token")" >"$cfg"
    if printf '%s' "$corpo" | curl -sS -f --max-time 20 --config "$cfg" -X POST \
            -H 'Content-Type: application/json' --data-binary @- \
            http://127.0.0.1:4300/api/agents/admin/input >/dev/null; then
        rm -f "$cfg"
        printf 'ok\n' | escrever_arquivo "$marca" 600
        ok "o Admin recebeu o recado de primeiro boot e vai cumprimentar voce no chat"
    else
        rm -f "$cfg"
        aviso "nao consegui mandar o recado de primeiro boot ao Admin (POST em http://127.0.0.1:4300/api/agents/admin/input). Isso costuma acontecer quando o Claude ou o Codex ainda nao esta logado em root neste servidor. O painel funciona do mesmo jeito; rode ./install.sh de novo depois do login para ele se apresentar."
    fi
}

testar_fim() {
    passo "Testando de ponta a ponta"
    local espera="${DGCLAW_ESPERA_CERT:-90}"

    if [ "$SEM_IMAGEM" != 1 ] && fonte_tem scripts/teste-isolamento.sh; then
        if [ "$ENSAIO" = 1 ]; then
            info "[ensaio] rodaria scripts/teste-isolamento.sh se a imagem ja estiver pronta"
        elif imagem_pronta; then
            info "rodando o teste de isolamento dos agentes..."
            executar bash "$DG_APP/scripts/teste-isolamento.sh"
            ok "teste de isolamento passou"
        else
            info "a imagem ainda esta sendo construida; o teste de isolamento roda sozinho no primeiro 'dgclaw agente criar'."
        fi
    elif [ "$SEM_IMAGEM" != 1 ]; then
        aviso "scripts/teste-isolamento.sh ainda nao existe neste repositorio; o teste de isolamento nao rodou."
    fi

    if [ "$ENSAIO" = 1 ]; then
        if [ "$PROXY_EXISTENTE" = 1 ]; then
            info "[ensaio] testaria http://127.0.0.1:$PORTA_PAINEL/ e http://127.0.0.1:4300/api/saude (o HTTPS de $DOMINIO e do seu proxy, nao testo) e daria o primeiro boot ao Admin"
        else
            info "[ensaio] testaria https://$DOMINIO/, http://127.0.0.1:$PORTA_PAINEL/ e http://127.0.0.1:4300/api/saude e daria o primeiro boot ao Admin"
        fi
        return 0
    fi

    if [ "$PROXY_EXISTENTE" = 1 ]; then
        # O nginx ou o tunel ainda nao foram apontados para o DG Claw (isso e o ultimo passo, na
        # mao da pessoa), entao testar https://dominio aqui falharia sempre.
        info "modo proxy existente: nao testo https://$DOMINIO/, porque o seu proxy ainda nao aponta para o DG Claw."
    elif [ "$TUNEL" = 1 ]; then
        info "esperando o Caddy responder em $DOMINIO pelo loopback (ate ${espera}s)..."
        esperar_http "$espera" -k --resolve "$DOMINIO:443:127.0.0.1" "https://$DOMINIO/" \
            || falha "o Caddy nao respondeu em https://$DOMINIO/ (pelo loopback 127.0.0.1:443) em ${espera}s." \
                     "veja o motivo com: journalctl -u caddy -n 30 e confira com: systemctl status caddy. Depois rode ./install.sh de novo."
        ok "HTTPS respondendo em $DOMINIO"
    else
        info "esperando o certificado HTTPS de $DOMINIO (ate ${espera}s)..."
        esperar_http "$espera" --resolve "$DOMINIO:443:127.0.0.1" "https://$DOMINIO/" \
            || falha "https://$DOMINIO/ nao respondeu em ${espera}s." \
                     "confira se as portas 80 e 443 estao abertas no firewall do provedor e se $DOMINIO aponta para este servidor; veja o motivo com: journalctl -u caddy -n 30. Depois rode ./install.sh de novo."
        ok "HTTPS respondendo em $DOMINIO"
    fi

    if fonte_tem web/server.js; then
        esperar_http 30 "http://127.0.0.1:$PORTA_PAINEL/" \
            || falha "o DG Claw Web nao respondeu em http://127.0.0.1:$PORTA_PAINEL/." \
                     "veja o motivo com: journalctl -u dgclaw-web -n 30"
        ok "DG Claw Web respondendo"
    fi

    esperar_http 60 -f http://127.0.0.1:4300/api/saude \
        || falha "o runner do Admin nao respondeu em http://127.0.0.1:4300/api/saude." \
                 "veja o motivo com: journalctl -u dgclaw-admin -n 30 (e ${DG_LOG#"$R"}/admin-runner.log)"
    ok "runner do Admin respondendo"

    primeiro_boot
}

mensagem_final() {
    if [ "$PROXY_EXISTENTE" = 1 ]; then
        printf '\n%sSeu DG Claw está pronto, atrás do seu proxy, e escuta só em http://127.0.0.1:%s%s\n' "$_C_OK" "$PORTA_PAINEL" "$_C_0"
        printf '   Falta um passo seu: apontar o proxy para ele. Escolha o seu caso e copie o trecho.\n'
        imprimir_trechos_proxy "$DOMINIO" "$PORTA_PAINEL"
        printf '\n   Painel (depois que o proxy estiver apontando): https://%s/\n' "$DOMINIO"
    else
        printf '\n%sSeu DG Claw está instalado e configurado em https://%s.%s\n' "$_C_OK" "$DOMINIO" "$_C_0"
        printf '   Painel:   https://%s/\n' "$DOMINIO"
    fi
    printf '   Usuario:  %s\n' "$USUARIO"
    if [ "$TUNEL" = 1 ]; then
        printf '   Atras de tunel: o endereco so abre de fora se o tunel apontar para https://127.0.0.1:443, com o nome do servidor de origem igual a %s e sem verificacao do certificado.\n' "$DOMINIO"
    fi
    if [ -n "$PRIMEIRO_ACESSO_TOKEN" ]; then
        printf '\n   Primeiro acesso (uso único, vale 30 min): https://%s/primeiro-acesso#%s\n' "$DOMINIO" "$PRIMEIRO_ACESSO_TOKEN"
        if [ "$PROXY_EXISTENTE" = 1 ]; then
            printf '   Esse link só abre depois que o seu proxy estiver apontando para o DG Claw, e vale 30 min.\n'
        fi
        printf '   Abra o link de primeiro acesso, cadastre sua senha e você já entra no chat do Admin.\n'
        printf '   Se o link expirar, gere outro com: sudo dgclaw primeiro-acesso\n\n'
        PRIMEIRO_ACESSO_TOKEN=""
    elif [ "$SENHA_NOVA" = 1 ]; then
        printf '   Senha:    a que você definiu agora\n\n'
    else
        printf '   Senha:    a que você escolheu antes (foi mantida)\n\n'
    fi
    printf '   Daqui pra frente é pelo painel. Pode fechar este terminal.\n'
    printf '   Peça: "Quero criar meu primeiro agente".\n'
    if [ "$ENSAIO" = 1 ]; then
        printf '\n   (isto foi um ensaio: nada foi mudado neste servidor)\n'
    fi
}

# --- 9b. identidade dos agentes ---------------------------------------------------
# Agente criado antes da secao "Onde voce esta e o que voce consegue fazer" nao a tem. Regrava
# o identidade.md de cada agente (dgclaw agente identidade): so o arquivo, nada e reiniciado,
# vale na proxima sessao. Falha de um agente vira aviso e o instalador segue.
atualizar_identidades() {
    passo "Atualizando a identidade dos agentes"
    local cli="$DG_APP/bin/dgclaw" slug n=0 rc
    if [ "$ENSAIO" = 1 ]; then
        info "[ensaio] rodaria 'dgclaw agente identidade <slug>' para cada agente do agentes.json"
        return 0
    fi
    if ! tem_jq || [ ! -s "$DG_AGENTES_JSON" ] || [ ! -x "$cli" ]; then
        info "nenhum agente para atualizar ainda"
        return 0
    fi
    while IFS= read -r slug; do
        [ -n "$slug" ] || continue
        n=$((n + 1))
        rc=0
        "$cli" agente identidade "$slug" >/dev/null 2>"$DG_LOG/identidade-$slug.err" || rc=$?
        if [ "$rc" -ne 0 ]; then
            aviso "nao consegui regravar a identidade do agente $slug (codigo $rc; detalhes em $DG_LOG/identidade-$slug.err). O agente segue funcionando com a identidade antiga. Para refazer: dgclaw agente identidade $slug"
        else
            rm -f "$DG_LOG/identidade-$slug.err"
        fi
    done < <(jq -r '.agentes[] | select(.tipo == "agente") | .slug' "$DG_AGENTES_JSON")
    ok "identidade conferida em $n agente(s)"
}

# --- main -----------------------------------------------------------------------
main() {
    parse_args "$@"
    # shellcheck source=lib/comum.sh
    . "$SCRIPT_DIR/lib/comum.sh"
    # shellcheck source=lib/agentes.sh
    . "$SCRIPT_DIR/lib/agentes.sh"
    # shellcheck source=lib/assinatura.sh
    . "$SCRIPT_DIR/lib/assinatura.sh"
    ENSAIO="$ARG_ENSAIO"
    LOG_INSTALAR="$DG_LOG/instalar.log"
    validar_args
    resolver_opcoes_rede
    if [ "$ENSAIO" = 1 ]; then printf 'ENSAIO: nada sera mudado neste servidor; so vou mostrar o que faria.\n'; fi
    if [ "$PROXY_EXISTENTE" = 1 ]; then info "modo proxy existente: o HTTPS fica com o seu nginx/tunel; DG Claw Web em 127.0.0.1:$PORTA_PAINEL."; fi

    conferir_pasta_do_programa "$SCRIPT_DIR"
    ler_senha
    checar_maquina
    # A faixa de rede nao pode mudar de baixo de um `agente criar` em andamento: a trava vale da
    # conferencia da faixa ate a cerca publicada (configurar_firewall).
    trava_faixa_pegar -x
    checar_faixa_rede
    localizar_claude
    detectar_provedor
    checar_cpu
    exigir_claude
    instalar_pacotes
    if [ "$ENSAIO" != 1 ]; then
        python3 -I "$SCRIPT_DIR/scripts/podman-subids.py" "$R/etc" ||
            falha "nao consegui reservar os IDs de isolamento do navegador." "confira a reserva containers nas tabelas de IDs subordinados da VPS."
    fi
    instalar_ffmpeg
    instalar_novnc
    configurar_rede_containers
    escolher_dominio
    instalar_codigo
    configurar_caddy
    configurar_firewall
    trava_faixa_soltar
    configurar_agentes_no_boot
    configurar_inotify
    configurar_senha
    configurar_web
    configurar_admin
    trava_programa_soltar
    ligar_web
    configurar_apps_web
    configurar_aviso_atualizacao
    configurar_boletins_seguranca
    configurar_ronda_seguranca
    configurar_suporte_limpar
    configurar_sentinela
    configurar_relatorio_noturno
    atualizar_identidades
    autorizar_agentes_ligados
    iniciar_conferencia_agora
    configurar_anonimizar
    construir_imagem
    testar_fim
    mensagem_final
}

main "$@"

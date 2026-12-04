#!/usr/bin/env bash
# lib/implantacao.sh: `dgclaw implantacao verificar`, a conferencia de "esta tudo pronto para o dono usar?".
#
# Carregado com `source` pelo bin/dgclaw, nunca executado. Usa as funcoes e variaveis dele e da lib/comum.sh
# (DG_ETC, DG_APP, DG_LIB, ENSAIO, agentes_ler, exigir_ferramentas...) e da lib/aviso-atualizacao.sh (aviso_com_trava).
# shellcheck disable=SC2154
#
#   dgclaw implantacao verificar [--json] [--sem-prova] [--agente <slug>]
#
# Cada item sai como OK, AVISO, FALHA ou INCONCLUSIVO, com a causa e o "O que fazer" (o mesmo estilo do
# scripts/smoke-entrega.sh). Saida: 0 sem FALHA, 1 com ao menos uma FALHA, 2 uso errado ou ferramenta ausente.
# Com --json sai um objeto so, para o programa da frota ler (scripts/frota/dgclaw-frota):
#   {ok, versao, commit, itens: [{id, estado, motivo, o_que_fazer, agente?}]}
#
# O que le: VERSION, dgclaw.env, o estado do aviso de atualizacao, a ronda de seguranca e os boletins que o painel
# usa, as unidades do host, /api/saude e o registro de agentes. A unica escrita e a da checagem de versao (a mesma
# do `dgclaw atualizar --checar`, que grava o estado.json e pode avisar o Admin uma vez por versao).
#
# A PROVA DE RESPOSTA roda DENTRO do container de cada agente: abre um card descartavel pelo dgclaw-card, pede
# "Responda apenas com a palavra PRONTO.", espera, le a ultima resposta e fecha o card. O que volta de dentro do
# container nao e confiavel: so se le um pedaco curto (2 KB), sem caractere de controle, procura-se a palavra, e o
# texto nunca e executado nem entra em mensagem sem limpeza. O provedor do card e o do agente no registro, entao o
# mesmo codigo prova o motor Claude e o Codex.

IMP_ITENS=()          # um JSON por item
IMP_FALHAS=0
IMP_JSON=0
IMP_CARD_ID=""        # card da prova ainda aberto (a limpeza o fecha se o comando for interrompido)
IMP_CARD_CONTAINER=""
IMP_TMP=""

# _imp_limpa <maximo de bytes>: o texto de fora (stdin) sem caractere de controle, numa linha e cortado.
_imp_limpa() { head -c "${1:-300}" | tr -d '\000-\010\013-\037\177' | tr '\n' ' ' | sed 's/[[:space:]]\{2,\}/ /g; s/^ //; s/ $//'; }

# _imp_item <ok|aviso|falha|inconclusivo> <id> <agente ou vazio> <motivo> <o que fazer>
_imp_item() {
    local estado="$1" id="$2" agente="$3" motivo="$4" oque="$5" rotulo
    IMP_ITENS+=("$(jq -cn --arg e "$estado" --arg i "$id" --arg a "$agente" --arg m "$motivo" --arg o "$oque" \
        '{id: $i, estado: $e, motivo: $m, o_que_fazer: $o} + (if $a != "" then {agente: $a} else {} end)')")
    [ "$estado" != falha ] || IMP_FALHAS=$((IMP_FALHAS + 1))
    [ "$IMP_JSON" != 1 ] || return 0
    case "$estado" in
        ok) rotulo="OK    " ;;
        aviso) rotulo="AVISO " ;;
        falha) rotulo="FALHA " ;;
        *) rotulo="INCONCLUSIVO" ;;
    esac
    printf '  %s [%s]%s %s\n' "$rotulo" "$id" "${agente:+ ($agente)}" "$motivo"
    [ "$estado" = ok ] || printf '         O que fazer: %s\n' "$oque"
}

_imp_titulo() { [ "$IMP_JSON" = 1 ] || printf '\n%s\n' "$1"; }
_imp_so_digitos() { case "$1" in ''|*[!0-9]*) return 1 ;; esac; [ "${#1}" -le "$2" ]; }

# _imp_env_valor <chave>: a ultima linha CHAVE=valor do dgclaw.env, sem aspas. Nunca executa o arquivo.
_imp_env_valor() {
    local v
    v="$(sed -n "s/^$1=//p" "$DG_ETC/dgclaw.env" 2>/dev/null | tail -n 1 | head -c 200)"
    v="${v#[\'\"]}"; v="${v%[\'\"]}"
    printf '%s' "$v"
}

_imp_limpar() {
    local rc=$?
    if [ -n "$IMP_CARD_ID" ] && [ -n "$IMP_CARD_CONTAINER" ]; then
        timeout 30 podman exec --user agente -e RUNNER_TOKEN_FILE=/run/dgclaw/segredos/runner.token -e RUNNER_PORT=4300 \
            "$IMP_CARD_CONTAINER" dgclaw-card fechar "$IMP_CARD_ID" --forcar >/dev/null 2>&1 || true
        IMP_CARD_ID=""
    fi
    if [ -n "$IMP_TMP" ]; then rm -rf "$IMP_TMP"; IMP_TMP=""; fi
    return "$rc"
}

# --- 1. versao e aviso de atualizacao -------------------------------------------------------------------

IMP_VERSAO=""
IMP_COMMIT=""

_imp_versao() {
    _imp_titulo "1. Versao e atualizacao"
    IMP_VERSAO="$(head -c 64 "$DG_APP/VERSION" 2>/dev/null | head -n 1)"
    IMP_COMMIT="$(_imp_env_valor DGCLAW_COMMIT)"
    [[ "$IMP_VERSAO" =~ ^[0-9A-Za-z._+-]+$ ]] || IMP_VERSAO=""
    [[ "$IMP_COMMIT" =~ ^[0-9a-f]{40}$ ]] || IMP_COMMIT=""
    if [ -n "$IMP_VERSAO" ]; then
        _imp_item ok versao "" "DG Claw $IMP_VERSAO${IMP_COMMIT:+, commit ${IMP_COMMIT:0:7}}" ""
    else
        _imp_item inconclusivo versao "" "nao consegui ler a versao em $DG_APP/VERSION (arquivo ausente, ilegivel ou fora do formato)." "confira a instalacao com: sudo dgclaw status"
    fi

    local estado="$DG_LIB/web/atualizacao/estado.json" descanso="$DG_LIB/web/atualizacao/descanso.json" saida rc=0 aviso_off
    aviso_off="$(_imp_env_valor DGCLAW_AVISO_ATUALIZACAO)"
    if [ "$aviso_off" = 0 ]; then
        _imp_item aviso atualizacao "" "o aviso de nova versao esta desligado neste servidor, entao o painel nunca avisa que saiu versao e o dono nao fica sabendo." "ligue com: sudo dgclaw atualizar --aviso ligar"
        return 0
    fi
    if [ "$ENSAIO" != 1 ] && command -v node >/dev/null 2>&1 && command -v flock >/dev/null 2>&1 && [ -f "$APP_DIR/scripts/checar-atualizacao.mjs" ]; then
        # A trava e a mesma da unidade systemd e do --checar. Em subshell: se a trava nao sai, o `falha` dela so encerra o subshell.
        saida="$( (aviso_com_trava node "$APP_DIR/scripts/checar-atualizacao.mjs") 2>&1 )" || rc=$?
        if [ "$rc" -ne 0 ]; then
            _imp_item aviso atualizacao_checagem "" "a checagem de versao agora saiu com erro ($(printf '%s' "$saida" | tail -n 1 | _imp_limpa 240)); uso o que ficou gravado da ultima vez." "veja: sudo dgclaw atualizar --checar"
        fi
    fi
    if [ ! -f "$estado" ]; then
        _imp_item inconclusivo atualizacao "" "ainda nao ha checagem de versao gravada ($estado)." "rode: sudo dgclaw atualizar --checar"
        return 0
    fi
    local campos disp motivo erro de para pers dispensado extra
    if ! campos="$(jq -r '[(.desligado // false), (.disponivel // false), (.motivo // "-"), (.erro.motivo // "-"),
                          ((.base_oficial // .instalado // {}) | (.versao // (.commit // "?" | .[0:7]))),
                          (.publicado.versao // (.publicado.commit // "?" | .[0:7])),
                          (.personalizacoes_locais // 0 | if type == "number" then floor else 0 end),
                          (.publicado.commit // "-")] | @tsv' "$estado" 2>/dev/null)"; then
        _imp_item inconclusivo atualizacao "" "nao consegui ler $estado (arquivo corrompido)." "refaca com: sudo dgclaw atualizar --checar"
        return 0
    fi
    local desl pub
    IFS=$'\t' read -r desl disp motivo erro de para pers pub <<<"$campos"
    motivo="$(printf '%s' "$motivo" | _imp_limpa 80)"; erro="$(printf '%s' "$erro" | _imp_limpa 240)"
    de="$(printf '%s' "$de" | _imp_limpa 40)"; para="$(printf '%s' "$para" | _imp_limpa 40)"
    [ "$motivo" != "-" ] || motivo=""
    [ "$erro" != "-" ] || erro=""
    if [ "$desl" = true ]; then
        _imp_item aviso atualizacao "" "o aviso de nova versao esta desligado, entao ninguem fica sabendo quando sai versao nova." "ligue com: sudo dgclaw atualizar --aviso ligar"
    elif [ "$disp" = true ]; then
        dispensado="$(jq -r '.commit // empty' "$descanso" 2>/dev/null | head -c 64)"
        if [ -n "$dispensado" ] && [ "$dispensado" = "$pub" ]; then
            _imp_item aviso atualizacao "" "ha versao nova ($de para $para), mas o dono dispensou a faixa dela no painel." "atualize quando o dono quiser: sudo dgclaw atualizar --simular, depois o parecer e o sim do dono (docs/ATUALIZAR.md)"
        else
            _imp_item falha atualizacao "" "ha versao nova ($de para $para) e a faixa \"Nova versao disponivel\" vai aparecer no primeiro acesso do dono." "atualize antes de entregar: sudo dgclaw atualizar --simular, leia o relatorio, grave o parecer e rode com o sim do dono (docs/ATUALIZAR.md)"
        fi
    elif [ -n "$motivo" ]; then
        case "$motivo" in
            instalacao-fora-do-github) _imp_item aviso atualizacao "" "sem como comparar: o commit instalado nao existe no GitHub oficial e nao achei a base oficial dele no clone." "confira o clone (git -C <clone> status; branch personalizacoes) ou reinstale a partir do GitHub oficial" ;;
            instalacao-a-frente-da-branch|instalacao-divergente-da-branch) _imp_item aviso atualizacao "" "esta instalacao nao e uma versao anterior da branch oficial (motivo: $motivo), entao o aviso nao tem como falar de versao nova." "confira com a equipe se o clone e o certo e em que commit ele esta" ;;
            *) _imp_item aviso atualizacao "" "o aviso de versao nao compara nada (motivo: $motivo)." "rode: sudo dgclaw atualizar --checar e leia a mensagem" ;;
        esac
    elif [ -n "$erro" ]; then
        _imp_item aviso atualizacao "" "a ultima checagem de versao falhou: $erro" "rode: sudo dgclaw atualizar --checar"
    else
        extra=""
        if _imp_so_digitos "$pers" 6 && [ "$pers" -gt 0 ]; then extra=" ($pers personalizacao(oes) local(is) por cima da base oficial)"; fi
        _imp_item ok atualizacao "" "em dia com a versao publicada$extra" ""
    fi
}

# --- 2. seguranca no primeiro acesso --------------------------------------------------------------------

# A janela "Seu ambiente esta em risco" (web/public/seguranca-resumo.js) abre para o dono quando ha boletim de seguranca
# pendente e nao dispensado, ou falha de nivel 2 da ronda em estado aberto, sem o sistema fora do ar por corte. Aqui se
# conta o mesmo, lendo os arquivos que o painel le. O que o dono ja fechou no navegador dele nao da para saber daqui.
_imp_seguranca() {
    _imp_titulo "2. Seguranca no primeiro acesso"
    local ronda="$DG_LIB/web/seguranca/ronda.json" emerg="$DG_LIB/web/seguranca/emergencia.json"
    local bol="$DG_LIB/web/atualizacao/boletins.json" adiados="$DG_LIB/web/atualizacao/boletins-adiados.json"
    local tem_ronda=0 tem_bol=0 pontos_ronda="" pontos_bol="" total cortado dispensados
    [ -f "$ronda" ] && tem_ronda=1
    [ -f "$bol" ] && tem_bol=1
    if [ "$tem_ronda" = 0 ] && [ "$tem_bol" = 0 ]; then
        _imp_item inconclusivo seguranca "" "nem a ronda de seguranca ($ronda) nem a checagem de boletins ($bol) rodaram ainda, entao nao sei se a janela de risco vai abrir." "rode: sudo dgclaw seguranca rodar e sudo systemctl start dgclaw-checar-boletins.service; depois verifique de novo"
        return 0
    fi
    if [ "$tem_ronda" = 1 ]; then
        if ! pontos_ronda="$(jq -r '[(.achados // [])[]? | select((.nivel == 2) and ((.estado // "aberto") as $s | $s == "aberto" or ($s | IN("aplicado-sozinho","aplicado-pelo-dono","mitigado","agendado","protegido-aguardando","aguardando-fornecedor","atualizacao-sistema") | not))) | (.id | tostring)] | .[]' "$ronda" 2>/dev/null | head -c 20000)"; then
            _imp_item inconclusivo seguranca "" "nao consegui ler a ronda de seguranca ($ronda)." "rode de novo: sudo dgclaw seguranca rodar"
            return 0
        fi
    fi
    if [ "$tem_bol" = 1 ]; then
        # Arquivo de adiados ausente ou ilegivel vale como "nada dispensado", como no painel (web/lib/seguranca.js).
        dispensados="$(jq -c '.dispensados // {} | if type == "object" then . else {} end' "$adiados" 2>/dev/null || true)"
        [ -n "$dispensados" ] || dispensados='{}'
        if ! pontos_bol="$(jq -r --argjson d "$dispensados" '[.pendentes[]? | (.id | tostring) | select(. as $i | $d | has($i) | not)] | .[]' "$bol" 2>/dev/null | head -c 20000)"; then
            _imp_item inconclusivo seguranca "" "nao consegui ler os boletins de seguranca ($bol)." "rode: sudo systemctl start dgclaw-checar-boletins.service"
            return 0
        fi
    fi
    cortado="$(jq -r '.estado | if .cortado == true and .inconsistente != true then "sim" else "nao" end' "$emerg" 2>/dev/null || true)"
    if [ "$cortado" = sim ]; then
        _imp_item aviso seguranca "" "o servidor esta fora do ar pelo botao de emergencia, e com ele cortado o painel nao abre a janela de risco." "religue quando a emergencia passar: sudo dgclaw emergencia religar"
        return 0
    fi
    total="$(printf '%s\n%s\n' "$pontos_ronda" "$pontos_bol" | grep -c . || true)"
    if [ "$total" -gt 0 ]; then
        _imp_item falha seguranca "" "o painel vai abrir a janela \"Seu ambiente esta em risco\" no primeiro acesso: $total ponto(s) de seguranca em aberto ($(printf '%s' "$pontos_bol" | grep -c . || true) boletim(ns) e $(printf '%s' "$pontos_ronda" | grep -c . || true) falha(s) critica(s) da ronda)." "veja o detalhe com: sudo dgclaw seguranca resumo; aplique as correcoes com o dono (docs/RONDA-DE-SEGURANCA.md) e verifique de novo"
    elif [ "$tem_ronda" = 0 ]; then
        _imp_item inconclusivo seguranca "" "nao ha boletim em aberto, mas a ronda de seguranca ($ronda) ainda nao rodou, entao falhas criticas dela ainda podem abrir a janela." "rode: sudo dgclaw seguranca rodar e verifique de novo"
    elif [ "$tem_bol" = 0 ]; then
        _imp_item inconclusivo seguranca "" "a ronda nao tem falha critica aberta, mas a checagem de boletins ($bol) ainda nao rodou." "rode: sudo systemctl start dgclaw-checar-boletins.service e verifique de novo"
    else
        _imp_item ok seguranca "" "sem falha critica aberta na ronda e sem boletim pendente: a janela de risco nao abre (o que o dono ja fechou no navegador dele nao entra nessa conta)." ""
    fi
}

# --- 3. servicos do host e painel -----------------------------------------------------------------------

_imp_servicos() {
    _imp_titulo "3. Servicos do host e painel"
    local unidade estado porta saude curl_rc
    for unidade in dgclaw-web dgclaw-admin; do
        estado="$(systemctl is-active "$unidade" 2>/dev/null | head -n 1)"
        if [ "$estado" = active ]; then _imp_item ok "servico-${unidade#dgclaw-}" "" "$unidade ativo" ""
        else _imp_item falha "servico-${unidade#dgclaw-}" "" "$unidade nao esta ativo." "rode: sudo systemctl status $unidade"; fi
    done
    porta="$(_imp_env_valor DGCLAW_PORTA_PAINEL)"
    [ -n "$porta" ] || porta=8300
    if ! _imp_so_digitos "$porta" 5 || [ "$porta" -lt 1 ] || [ "$porta" -gt 65535 ]; then
        _imp_item inconclusivo saude "" "a linha DGCLAW_PORTA_PAINEL do dgclaw.env nao e uma porta valida, entao nao sei onde o painel escuta." "confira essa linha com a equipe"
        return 0
    fi
    saude="$(curl -q -s --noproxy '*' --fail --max-time 10 "http://127.0.0.1:$porta/api/saude" 2>/dev/null | head -c 4096; printf 'rc=%s' "${PIPESTATUS[0]}")"
    curl_rc="${saude##*rc=}"; saude="${saude%rc=*}"
    if [ "$curl_rc" != 0 ] || ! printf '%s' "$saude" | jq -e 'type == "object" and .ok == true and has("registro_ok")' >/dev/null 2>&1; then
        _imp_item falha saude "" "o painel nao respondeu em /api/saude na porta $porta (curl saiu com $curl_rc)." "veja o servico com: sudo systemctl status dgclaw-web"
    elif ! printf '%s' "$saude" | jq -e '.registro_ok == true' >/dev/null 2>&1; then
        _imp_item falha saude "" "o painel respondeu, mas nao consegue ler o registro de agentes (registro_ok diferente de true)." "veja o servico com: sudo systemctl status dgclaw-web"
    elif printf '%s' "$saude" | jq -e '.login_trancado == true' >/dev/null 2>&1; then
        _imp_item falha saude "" "o painel respondeu, mas o login esta trancado: falta o usuario, a senha ainda nao foi cadastrada ou o hash nao vale." "conclua o primeiro acesso: sudo dgclaw primeiro-acesso"
    else
        _imp_item ok saude "" "o painel respondeu em /api/saude na porta $porta" ""
    fi
}

# --- 4. agentes -----------------------------------------------------------------------------------------

# _imp_login <slug> <provedor> <container>: define IMP_LOGIN como sim, nao ou duvida. A saida do `claude auth status` traz
# e-mail e organizacao: so passa pelo jq e nunca e impressa.
_imp_login() {
    local prov="$2" c="$3" saida
    IMP_LOGIN=duvida
    case "$prov" in
        claude)
            saida="$(timeout 25 podman exec --user agente "$c" claude auth status --json 2>/dev/null | head -c 65536)" || true
            case "$(printf '%s' "$saida" | timeout 5 jq -r 'if type == "object" and (.loggedIn | type) == "boolean" then (.loggedIn | tostring) else "duvida" end' 2>/dev/null)" in
                true) IMP_LOGIN=sim ;;
                false) IMP_LOGIN=nao ;;
            esac ;;
        codex)
            local rc=0
            timeout 25 podman exec --user agente -e CODEX_HOME=/home/agente/.codex "$c" codex login status >/dev/null 2>&1 || rc=$?
            case "$rc" in 0) IMP_LOGIN=sim ;; 1) IMP_LOGIN=nao ;; esac ;;
    esac
}

# _imp_card <container> <argumentos do dgclaw-card...>: roda o dgclaw-card DENTRO do container, como o usuario do agente,
# com as duas variaveis que ele exige. O token do runner so e lido la dentro pelo proprio dgclaw-card.
_imp_card() {
    local c="$1" prazo="$2"; shift 2
    timeout "$prazo" podman exec --user agente -e RUNNER_TOKEN_FILE=/run/dgclaw/segredos/runner.token -e RUNNER_PORT=4300 \
        "$c" dgclaw-card "$@"
}

# _imp_prova <slug> <provedor> <container>
_imp_prova() {
    local slug="$1" prov="$2" c="$3" rc=0 id="" resposta="" erro
    IMP_CARD_CONTAINER="$c"
    _imp_card "$c" 200 abrir --provedor "$prov" --titulo "Prova de implantacao" --espera-turno 120 \
        --pedido "Responda apenas com a palavra PRONTO." >"$IMP_TMP/abrir.out" 2>"$IMP_TMP/abrir.err" || rc=$?
    id="$(head -n 1 "$IMP_TMP/abrir.out" 2>/dev/null | head -c 101 | tr -d '\r')"
    [[ "$id" =~ ^[A-Za-z0-9._-]{1,100}$ ]] || id=""
    IMP_CARD_ID="$id"
    erro="$(tail -n 2 "$IMP_TMP/abrir.err" 2>/dev/null | _imp_limpa 300)"
    case "$rc" in
        0|11|12) ;;   # 11 e 12: o card existe e o pedido saiu, mas o primeiro turno ainda nao foi visto; a espera abaixo decide
        2) _imp_item falha prova "$slug" "o runner de $slug nao respondeu ao abrir o card de prova${erro:+ ($erro)}." "reinicie o agente: sudo dgclaw agente reiniciar $slug"; return 0 ;;
        5) _imp_item falha prova "$slug" "o provedor $prov de $slug ainda nao esta conectado (sem login ou sem chave)." "conecte a conta pelo painel do agente e verifique de novo"; return 0 ;;
        14) _imp_item falha prova "$slug" "o card de prova abriu, mas o turno falhou e ele ficou em erro${erro:+ ($erro)}." "veja o agente no painel (aba Sessoes) e o log: podman exec $c journalctl -u dgclaw-runner -n 50"; return 0 ;;
        *) _imp_item falha prova "$slug" "nao consegui abrir o card de prova em $slug (dgclaw-card saiu com codigo $rc${erro:+: $erro})." "confira o agente: sudo dgclaw agente listar; rode de novo; se repetir, veja o log do runner dele"; return 0 ;;
    esac
    if [ -z "$id" ]; then
        _imp_item falha prova "$slug" "o card de prova de $slug nao devolveu um id valido (codigo $rc)." "confira o agente no painel e rode de novo"
        return 0
    fi
    rc=0
    _imp_card "$c" 200 esperar "$id" --max 180 >/dev/null 2>"$IMP_TMP/esperar.err" || rc=$?
    if [ "$rc" -ne 0 ]; then
        erro="$(tail -n 2 "$IMP_TMP/esperar.err" 2>/dev/null | _imp_limpa 300)"
        if [ "$rc" -eq 7 ] || [ "$rc" -eq 124 ]; then
            _imp_item falha prova "$slug" "o card de prova de $slug nao respondeu em 180 segundos." "veja o agente no painel (aba Sessoes) e o log do runner: podman exec $c journalctl -u dgclaw-runner -n 50"
        else
            _imp_item falha prova "$slug" "o card de prova de $slug parou antes de responder (dgclaw-card esperar saiu com codigo $rc${erro:+: $erro})." "veja o agente no painel e confira a conexao do provedor $prov"
        fi
        _imp_fechar_card
        return 0
    fi
    _imp_card "$c" 60 ler "$id" --n 1 2>/dev/null | head -c 2048 | tr -d '\000-\010\013-\037\177' >"$IMP_TMP/ler.out" || true
    # Texto do agente: so se procura a palavra, depois do marcador da resposta. Nada daqui e executado.
    resposta="$(awk 'achou { print } /^\[resposta\]$/ { achou = 1 }' "$IMP_TMP/ler.out" | head -c 2048)"
    _imp_fechar_card
    if [[ "$resposta" == *PRONTO* ]]; then
        _imp_item ok prova "$slug" "o agente respondeu ao pedido de teste pelo motor $prov" ""
    else
        _imp_item falha prova "$slug" "o card de prova de $slug terminou, mas a resposta nao trouxe a palavra PRONTO (li $(printf '%s' "$resposta" | wc -c) bytes)." "abra o agente no painel e converse com ele; confira o login e o modelo do provedor $prov"
    fi
}

_imp_fechar_card() {
    [ -n "$IMP_CARD_ID" ] || return 0
    if ! _imp_card "$IMP_CARD_CONTAINER" 30 fechar "$IMP_CARD_ID" --forcar >/dev/null 2>&1; then
        _imp_item aviso prova_limpeza "" "nao consegui fechar o card de prova $IMP_CARD_ID em $IMP_CARD_CONTAINER." "feche pelo painel (aba Sessoes) ou com: podman exec --user agente -e RUNNER_TOKEN_FILE=/run/dgclaw/segredos/runner.token $IMP_CARD_CONTAINER dgclaw-card fechar $IMP_CARD_ID --forcar"
    fi
    IMP_CARD_ID=""
}

_imp_agentes() {
    local so_agente="$1" sem_prova="$2" linhas slug prov c rodando achou=0
    _imp_titulo "4. Agentes"
    if [ ! -s "$DG_AGENTES_JSON" ]; then
        _imp_item inconclusivo agentes "" "nao achei ou nao consegui ler $DG_AGENTES_JSON." "rode no servidor do DG Claw, como root, e confira com: dgclaw agente listar"
        return 0
    fi
    if ! linhas="$(agentes_ler | jq -r '.agentes[] | objects | ((.tipo | strings | gsub("^\\s+|\\s+$"; "")) // "") as $tp | (if $tp != "" then $tp elif .slug == "admin" then "admin" else "agente" end) as $t | select($t != "admin") | [(.slug | if type == "string" and test("\\A[a-z0-9][a-z0-9-]{0,31}\\z") then . else "-" end), ((.provedor // "") | tostring)] | @tsv' 2>/dev/null)"; then
        _imp_item inconclusivo agentes "" "o registro de agentes nao pode ser lido." "confira com: dgclaw agente listar"
        return 0
    fi
    while IFS=$'\t' read -r slug prov; do
        [ -n "$slug" ] || continue
        if [ "$slug" = - ]; then
            _imp_item inconclusivo agentes "" "um agente do registro tem nome fora do formato e nao foi conferido." "confira com: dgclaw agente listar"
            continue
        fi
        [ -z "$so_agente" ] || [ "$so_agente" = "$slug" ] || continue
        achou=1
        c="dgclaw-$slug"
        if ! podman container exists "$c" >/dev/null 2>&1; then
            _imp_item falha container "$slug" "o container $c nao existe." "confira com a equipe: dgclaw agente listar"
            continue
        fi
        rodando="$(podman inspect -f '{{.State.Running}}' "$c" 2>/dev/null | head -n 1)"
        case "$rodando" in
            true) _imp_item ok container "$slug" "$c rodando" "" ;;
            false) _imp_item falha container "$slug" "$c esta parado." "rode: dgclaw agente iniciar $slug"; continue ;;
            *) _imp_item inconclusivo container "$slug" "nao consegui ler o estado de $c." "rode de novo"; continue ;;
        esac
        case "$prov" in
            claude|codex) ;;
            *) _imp_item inconclusivo login "$slug" "o registro nao diz se o agente usa Claude ou Codex (provedor: '$(printf '%s' "$prov" | _imp_limpa 30)'), entao nao conferi o login nem a prova." "confira com: dgclaw agente listar"; continue ;;
        esac
        _imp_login "$slug" "$prov" "$c"
        case "$IMP_LOGIN" in
            sim) _imp_item ok login "$slug" "o motor $prov esta com login feito" "" ;;
            nao)
                _imp_item falha login "$slug" "o motor $prov de $slug nao esta conectado (sem login)." "conecte a conta pelo painel do agente (aba Conexao) e verifique de novo"
                continue ;;
            *)
                _imp_item inconclusivo login "$slug" "nao consegui confirmar o login do motor $prov dentro de $c." "rode de novo; se repetir, confira: podman exec $c $prov --version"
                continue ;;
        esac
        if [ "$sem_prova" = 1 ]; then
            [ "$IMP_JSON" = 1 ] || printf '         (prova de resposta pulada por --sem-prova)\n'
            continue
        fi
        if [ "$ENSAIO" = 1 ]; then
            [ "$IMP_JSON" = 1 ] || printf '   [ensaio] abriria um card %s em %s e pediria "Responda apenas com a palavra PRONTO."\n' "$prov" "$c"
            continue
        fi
        _imp_prova "$slug" "$prov" "$c"
    done <<<"$linhas"
    if [ "$achou" = 0 ]; then
        if [ -n "$so_agente" ]; then
            _imp_item falha agentes "" "nao ha agente '$so_agente' no registro." "veja os nomes com: dgclaw agente listar"
        else
            _imp_item aviso agentes "" "o registro nao tem nenhum agente." "crie o agente do cliente antes da entrega: dgclaw agente criar"
        fi
    fi
}

# --- main -----------------------------------------------------------------------------------------------

_imp_uso() {
    printf 'uso: sudo dgclaw implantacao verificar [--json] [--sem-prova] [--agente <slug>]\n' >&2
    printf 'Confere se esta tudo pronto para o dono usar: versao, aviso de atualizacao, janela de seguranca, servicos, agentes e a prova de resposta de cada um.\n' >&2
}

implantacao_main() {
    local sub="${1:-}" sem_prova=0 so_agente="" f
    case "$sub" in
        verificar) shift ;;
        ""|ajuda|--ajuda|-h) _imp_uso; [ -n "$sub" ] || return 2; return 0 ;;
        *) printf 'implantacao: o subcomando %s nao existe.\n' "$(printf '%s' "$sub" | _imp_limpa 40)" >&2; _imp_uso; return 2 ;;
    esac
    IMP_JSON=0; IMP_ITENS=(); IMP_FALHAS=0
    while [ $# -gt 0 ]; do
        case "$1" in
            --json) IMP_JSON=1; shift ;;
            --sem-prova) sem_prova=1; shift ;;
            --agente)
                [ $# -ge 2 ] || { printf 'implantacao: --agente precisa do nome do agente.\n' >&2; _imp_uso; return 2; }
                so_agente="$2"; shift 2 ;;
            *) printf 'implantacao verificar: opcao desconhecida: %s\n' "$(printf '%s' "$1" | _imp_limpa 40)" >&2; _imp_uso; return 2 ;;
        esac
    done
    if [ -n "$so_agente" ] && ! [[ "$so_agente" =~ ^[a-z0-9][a-z0-9-]{0,31}$ ]]; then
        printf 'implantacao: o nome de agente "%s" e invalido (use letras minusculas, numeros e hifen, ate 32 caracteres).\n' "$(printf '%s' "$so_agente" | _imp_limpa 40)" >&2
        return 2
    fi
    for f in jq podman curl systemctl timeout; do
        command -v "$f" >/dev/null 2>&1 || { printf 'implantacao: falta o programa %s no PATH. Rode no servidor do DG Claw, onde ele ja vem instalado.\n' "$f" >&2; return 2; }
    done
    IMP_TMP="$(mktemp -d)" || { printf 'implantacao: nao consegui criar uma pasta temporaria.\n' >&2; return 2; }
    # O bin/dgclaw roda com `set -e` e `pipefail`: um `podman` ou `grep` que sai com erro de proposito (e a regra aqui, cada
    # item decide o que um codigo de saida quer dizer) derrubaria a conferencia no meio. O estado e restaurado no fim.
    local tinha_e=0
    case "$-" in *e*) tinha_e=1 ;; esac
    set +e
    trap '_imp_limpar' EXIT
    trap '_imp_limpar; exit 130' INT TERM

    [ "$IMP_JSON" = 1 ] || printf 'Verificacao de implantacao\n'
    _imp_versao
    _imp_seguranca
    _imp_servicos
    _imp_agentes "$so_agente" "$sem_prova"

    local ok=true
    [ "$IMP_FALHAS" -eq 0 ] || ok=false
    if [ "$IMP_JSON" = 1 ]; then
        printf '%s\n' "${IMP_ITENS[@]}" | jq -s --argjson ok "$ok" --arg v "$IMP_VERSAO" --arg c "$IMP_COMMIT" \
            '{ok: $ok, versao: (if $v == "" then null else $v end), commit: (if $c == "" then null else $c end), itens: .}'
    else
        printf '\nResumo: %s falha(s) em %s item(ns).\n' "$IMP_FALHAS" "${#IMP_ITENS[@]}"
        if [ "$IMP_FALHAS" -gt 0 ]; then printf 'NAO esta pronto: corrija as linhas FALHA acima e verifique de novo.\n'
        else printf 'Sem falhas. Resolva ou justifique os AVISO e repita a mao os INCONCLUSIVO.\n'; fi
    fi
    trap - EXIT INT TERM
    _imp_limpar
    [ "$tinha_e" != 1 ] || set -e
    [ "$IMP_FALHAS" -eq 0 ]
}

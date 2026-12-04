#!/usr/bin/env bash
# lib/implantacao.sh: `dgclaw implantacao verificar`, a conferencia de "esta tudo pronto para o dono usar?".
#
# Carregado com `source` pelo bin/dgclaw, nunca executado. Usa as funcoes e variaveis dele e da lib/comum.sh
# (DG_ETC, DG_APP, DG_LIB, ENSAIO, agentes_ler, exigir_ferramentas...) e da lib/aviso-atualizacao.sh (aviso_com_trava).
# shellcheck disable=SC2154
#
#   dgclaw implantacao verificar [--json] [--sem-prova] [--agente <slug>] [--so-ler]
#
# Cada item sai como OK, AVISO, FALHA ou INCONCLUSIVO, com a causa e o "O que fazer" (o mesmo estilo do
# scripts/smoke-entrega.sh). Saida: 0 sem FALHA, 1 com ao menos uma FALHA, 2 uso errado ou ferramenta ausente.
# Com --json sai um objeto so, para o programa da frota ler (scripts/frota/dgclaw-frota):
#   {ok, versao, commit, itens: [{id, estado, motivo, o_que_fazer, agente?}]}
#
# O que le: VERSION, dgclaw.env, o estado do aviso de atualizacao, a ronda de seguranca e os boletins que o painel
# usa, as unidades do host, /api/saude e o registro de agentes. A unica escrita e a da checagem de versao (a mesma
# do `dgclaw atualizar --checar`, que grava o estado.json e pode avisar o Admin uma vez por versao). Com --so-ler essa
# checagem nao roda: le o estado.json que ja existe, sem gravar nada, sem recado ao Admin e sem prova de resposta
# (e o que o `estado` da frota usa).
#
# A PROVA DE RESPOSTA roda DENTRO do container de cada agente: abre um card descartavel pelo dgclaw-card, pede
# "Responda apenas com a palavra PRONTO.", espera, le a ultima resposta e fecha o card. O que volta de dentro do
# container nao e confiavel: so se le um pedaco curto (2 KB), sem caractere de controle, procura-se a palavra, e o
# texto nunca e executado nem entra em mensagem sem limpeza. NENHUM byte do stdout ou do stderr do container entra no
# relatorio nem no --json: a mensagem de falha e montada aqui no host, a partir da etapa (abrir, esperar, ler) e do codigo
# de saida, com texto fixo. Toda captura de saida de container tem um teto de 64 KiB DURANTE a captura (head -c), e passar
# do teto vira FALHA. O card usa o provedor, a forma de pagar e o modelo que o agente usa de verdade (o provedor.json da
# sessao principal ou, sem ele, o config do runner.json), entao o mesmo codigo prova o motor Claude e o Codex.

IMP_ITENS=()          # um JSON por item
IMP_FALHAS=0
IMP_JSON=0
IMP_SO_LER=0
IMP_TETO=65536    # bytes de saida de container que se aceita guardar por captura
IMP_CARD_ID=""        # card da prova ainda aberto (a limpeza o fecha se o comando for interrompido)
IMP_CARD_CONTAINER=""
IMP_CARD_SLUG=""
IMP_TMP=""
IMP_RX_CARD='^card-[0-9a-f]{6}$'   # o unico formato de id que o runner gera para um card (runner/src/sessoes.ts)
IMP_LIMITE_FRESCO=$((26 * 3600))    # o timer de checagem roda de 6 em 6 horas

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
    local rc=$? id=""
    id="$IMP_CARD_ID"
    # Interrompido no meio do "abrir": o id ja pode estar no arquivo da captura, mesmo sem ter chegado a IMP_CARD_ID.
    if [ -z "$id" ] && [ -n "$IMP_TMP" ] && [ -s "$IMP_TMP/abrir.out" ]; then
        id="$(head -n 1 "$IMP_TMP/abrir.out" 2>/dev/null | head -c 20 | tr -d '\r')"
    fi
    if [[ "$id" =~ $IMP_RX_CARD ]] && [ -n "$IMP_CARD_CONTAINER" ]; then
        timeout 30 podman exec --user agente -e RUNNER_TOKEN_FILE=/run/dgclaw/segredos/runner.token -e RUNNER_PORT=4300 \
            "$IMP_CARD_CONTAINER" dgclaw-card fechar "$id" --forcar >/dev/null 2>&1 || true
    fi
    IMP_CARD_ID=""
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
    if [ "$ENSAIO" != 1 ] && [ "$IMP_SO_LER" != 1 ] && command -v node >/dev/null 2>&1 && command -v flock >/dev/null 2>&1 && [ -f "$APP_DIR/scripts/checar-atualizacao.mjs" ]; then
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
    local campos disp motivo erro de para pers dispensado extra valido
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
        # "Em dia" so vale com uma comparacao que de fato aconteceu para ESTA instalacao: campos obrigatorios validos (disponivel
        # booleano, erro nulo, data), menos de 26 horas e o commit comparado igual ao DGCLAW_COMMIT de agora. Um {} ou o resultado de
        # antes de uma reversao nao diz nada.
        valido="$(jq -r --arg c "$IMP_COMMIT" --argjson lim "$IMP_LIMITE_FRESCO" '
            ((.verificado_em | strings | sub("\\.[0-9]+Z$"; "Z") | try fromdateiso8601 catch null) // null) as $t
            | ((.instalado.commit? | strings) // "") as $i
            | if has("erro") and .erro == null and .disponivel == false and ((.desligado // false) == false)
                  and $t != null and (now - $t) < $lim and (now - $t) > -300 and $c != "" and $i == $c
              then "sim" else "nao" end' "$estado" 2>/dev/null)" || valido=nao
        if [ "$valido" != sim ]; then
            _imp_item inconclusivo atualizacao "" "a checagem de versao gravada ($estado) nao serve para dizer que esta em dia: falta a data ou algum campo, passou de 26 horas, nao comparou nada ou e de outro commit que nao o instalado agora." "rode: sudo dgclaw atualizar --checar e verifique de novo"
            return 0
        fi
        extra=""
        if _imp_so_digitos "$pers" 6 && [ "$pers" -gt 0 ]; then extra=" ($pers personalizacao(oes) local(is) por cima da base oficial)"; fi
        _imp_item ok atualizacao "" "em dia com a versao publicada$extra" ""
    fi
}

# --- 2. seguranca no primeiro acesso --------------------------------------------------------------------

# A janela "Seu ambiente esta em risco" (web/public/seguranca-resumo.js) abre para o dono quando ha boletim de seguranca
# pendente e nao dispensado, ou falha de nivel 2 da ronda em estado aberto, sem o sistema fora do ar por corte. Aqui se
# conta o mesmo, lendo os arquivos que o painel le. O que o dono ja fechou no navegador dele nao da para saber daqui.
# _imp_pontos_ronda <ronda.json>: os ids das falhas de nivel 2 em estado aberto, um por linha.
_imp_pontos_ronda() {
    jq -r '[(.achados // [])[]? | select((.nivel == 2) and ((.estado // "aberto") as $s | $s == "aberto" or ($s | IN("aplicado-sozinho","aplicado-pelo-dono","mitigado","agendado","protegido-aguardando","aguardando-fornecedor","atualizacao-sistema") | not))) | (.id | tostring)] | .[]' "$1" 2>/dev/null | head -c 20000
    return "${PIPESTATUS[0]}"
}

_imp_seguranca() {
    _imp_titulo "2. Seguranca no primeiro acesso"
    local ronda="$DG_LIB/web/seguranca/ronda.json" emerg="$DG_LIB/web/seguranca/emergencia.json"
    local bol="$DG_LIB/web/atualizacao/boletins.json" adiados="$DG_LIB/web/atualizacao/boletins-adiados.json"
    local ronda_st=ok bol_st=ok pontos_ronda="" pontos_bol="" total n_ronda n_bol cortado dispensados problemas=""
    [ -f "$ronda" ] || ronda_st=ausente
    [ -f "$bol" ] || bol_st=ausente
    if [ "$ronda_st" = ausente ] && [ "$bol_st" = ausente ]; then
        _imp_item inconclusivo seguranca "" "nem a ronda de seguranca ($ronda) nem a checagem de boletins ($bol) rodaram ainda, entao nao sei se a janela de risco vai abrir." "rode: sudo dgclaw seguranca rodar e sudo systemctl start dgclaw-checar-boletins.service; depois verifique de novo"
        return 0
    fi
    # As duas fontes sao lidas cada uma por si: o que uma confirma como pendente vale mesmo quando a outra esta ausente ou
    # corrompida. Arquivo sem os campos obrigatorios nao e prova de ausencia de risco: o painel o recusa, e aqui nao conta como OK.
    if [ "$ronda_st" = ok ]; then
        if ! timeout 5 jq -e 'type == "object" and (.achados | type == "array")' "$ronda" >/dev/null 2>&1; then
            ronda_st=invalida
        elif ! pontos_ronda="$(_imp_pontos_ronda "$ronda")"; then
            ronda_st=invalida; pontos_ronda=""
        # O estado inicial que o motor grava antes da primeira rodada (rodada_em nulo, parcial verdadeiro, achados vazios) nao e
        # uma rodada concluida: sem pendencia confirmada, a lista vazia dele nao prova nada.
        elif ! timeout 5 jq -e '(.rodada_em | type == "string" and test("^\\d{4}-\\d{2}-\\d{2}T[0-9:.]{8,12}(Z|[+-]\\d{2}:\\d{2})$")) and (.parcial != true)' "$ronda" >/dev/null 2>&1; then
            ronda_st=incompleta
        fi
    fi
    if [ "$bol_st" = ok ]; then
        if ! timeout 5 jq -e 'type == "object" and (.pendentes | type == "array")' "$bol" >/dev/null 2>&1; then
            bol_st=invalido
        else
            # Arquivo de adiados ausente ou ilegivel vale como "nada dispensado", como no painel (web/lib/seguranca.js).
            # So vale a dispensa com id e data no formato que o painel aceita (web/lib/seguranca.js, web/lib/boletim-contrato.js).
            dispensados="$(jq -c '(.dispensados // {}) | if type == "object" then with_entries(select((.key | test("^[A-Z0-9][A-Z0-9._-]{2,60}$")) and (.value | type == "string" and test("^\\d{4}-\\d{2}-\\d{2}T[0-9:.]{8,12}(Z|[+-]\\d{2}:\\d{2})$")))) else {} end' "$adiados" 2>/dev/null || true)"
            [ -n "$dispensados" ] || dispensados='{}'
            if ! pontos_bol="$(jq -r --argjson d "$dispensados" '[.pendentes[]? | (.id | tostring) | select(. as $i | $d | has($i) | not)] | .[]' "$bol" 2>/dev/null | head -c 20000)"; then
                bol_st=invalido; pontos_bol=""
            # Uma consulta que falhou ou que esta desligada grava a lista vazia: so vale como "sem boletim" a consulta que deu certo.
            elif ! timeout 5 jq -e '.erro == null and ((.desligado // false) == false) and (.verificado_em | type == "string" and length > 0)' "$bol" >/dev/null 2>&1; then
                bol_st=sem-consulta
            fi
        fi
    fi
    cortado="$(jq -r '.estado | if .cortado == true and .inconsistente != true then "sim" else "nao" end' "$emerg" 2>/dev/null || true)"
    # Com o corte, o painel deixa de contar so os achados da ronda; os boletins pendentes continuam abrindo a janela.
    [ "$cortado" != sim ] || pontos_ronda=""
    n_ronda="$(printf '%s' "$pontos_ronda" | grep -c . || true)"
    n_bol="$(printf '%s' "$pontos_bol" | grep -c . || true)"
    total=$((n_ronda + n_bol))
    if [ "$total" -gt 0 ]; then
        _imp_item falha seguranca "" "o painel vai abrir a janela \"Seu ambiente esta em risco\" no primeiro acesso: $total ponto(s) de seguranca em aberto ($n_bol boletim(ns) e $n_ronda falha(s) critica(s) da ronda)." "veja o detalhe com: sudo dgclaw seguranca resumo; aplique as correcoes com o dono (docs/RONDA-DE-SEGURANCA.md) e verifique de novo"
        return 0
    fi
    if [ "$cortado" = sim ]; then
        _imp_item aviso seguranca "" "o servidor esta fora do ar pelo botao de emergencia, e com ele cortado a ronda nao abre a janela de risco (nenhum boletim pendente)." "religue quando a emergencia passar: sudo dgclaw emergencia religar"
        return 0
    fi
    case "$ronda_st" in
        ausente) problemas="a ronda de seguranca ($ronda) ainda nao rodou" ;;
        invalida) problemas="a ronda de seguranca ($ronda) nao tem a lista achados (arquivo vazio, de outro formato ou corrompido)" ;;
        incompleta) problemas="a ronda de seguranca ($ronda) ainda nao terminou uma rodada (sem data de rodada valida ou marcada como parcial)" ;;
    esac
    case "$bol_st" in
        ausente) problemas+="${problemas:+ e }a checagem de boletins ($bol) ainda nao rodou" ;;
        invalido) problemas+="${problemas:+ e }a checagem de boletins ($bol) nao tem a lista pendentes (arquivo vazio, de outro formato ou corrompido)" ;;
        sem-consulta) problemas+="${problemas:+ e }a checagem de boletins ($bol) nao tem uma consulta bem-sucedida (a ultima deu erro, esta desligada ou o arquivo nao traz a data)" ;;
    esac
    if [ -n "$problemas" ]; then
        _imp_item inconclusivo seguranca "" "nenhum ponto em aberto nas fontes que li, mas $problemas, entao nao sei se a janela de risco vai abrir." "rode: sudo dgclaw seguranca rodar e sudo systemctl start dgclaw-checar-boletins.service; depois verifique de novo"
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

# Le DENTRO do container, como o usuario agente, o provedor.json da sessao principal (o que o painel grava quando o dono troca
# o provedor, a forma de pagar ou o modelo). Mesmo padrao seguro do PROVEDOR_JS (lib/restricoes.sh): O_NOFOLLOW e O_NONBLOCK,
# fstat, so arquivo regular de ate 64 KiB. Imprime "ausente", "?" ou um JSON {provedor, auth, modelo} (campos de texto, vazios
# se faltarem). Em JSON o campo vazio nao some, como sumiria entre tabulacoes. O que sai daqui e validado por formato no host
# antes de qualquer uso.
IMP_ESCOLHA_JS='const fs = require("fs");
let fd;
try { fd = fs.openSync(process.argv[1], fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
catch (e) { console.log((e.code === "ENOENT" || e.code === "ENOTDIR") ? "ausente" : "?"); process.exit(0); }
try {
  const st = fs.fstatSync(fd);
  if (!st.isFile() || st.size > 65536) { console.log("?"); process.exit(0); }
  const buf = Buffer.alloc(st.size); let n = 0;
  while (n < st.size) { const r = fs.readSync(fd, buf, n, st.size - n, n); if (r <= 0) break; n += r; }
  const j = JSON.parse(buf.toString("utf8", 0, n));
  if (!j || typeof j !== "object" || Array.isArray(j)) { console.log("?"); process.exit(0); }
  const t = (v) => (typeof v === "string" ? v.trim() : "");
  console.log(JSON.stringify({ provedor: t(j.provedor), auth: t(j.auth), modelo: t(j.modelo) }));
} catch (e) { console.log("?"); } finally { try { fs.closeSync(fd); } catch (_) {} }'

# _imp_escolha <slug> <container>: a escolha EFETIVA da sessao principal, na mesma ordem do runner (provedor.json, depois
# config do runner.json). Define IMP_ESC_PROV (claude|codex), IMP_ESC_AUTH (assinatura|api|token) e IMP_ESC_MODELO (pode ser
# vazio) e devolve 0; devolve 1 quando nao da para saber (arquivo ilegivel, valor fora do formato): nao se supoe nada.
_imp_escolha() {
    local slug="$1" c="$2" lido p a m rj
    IMP_ESC_PROV=""; IMP_ESC_AUTH=""; IMP_ESC_MODELO=""
    lido="$(timeout 10 podman exec --user agente "$c" node -e "$IMP_ESCOLHA_JS" /home/agente/.plataforma/provedor.json 2>/dev/null | head -c 400 | head -n 1)" || lido=""
    if [ "$lido" = ausente ]; then
        rj="$DG_CASAS/$slug/runner/runner.json"
        # shellcheck disable=SC2016 # os $ sao variaveis do jq
        lido="$(head -c 262144 "$rj" 2>/dev/null | timeout 5 jq -c '(.config // {}) as $c | if ($c | type) != "object" then "?" else
            ([$c.provider, $c.auth, $c.model] | map(if . == null or type == "string" then . else "?" end)) as $v
            | {provedor: ($v[0] // "" | gsub("^\\s+|\\s+$"; "")), auth: ($v[1] // "" | gsub("^\\s+|\\s+$"; "")), modelo: ($v[2] // "" | gsub("^\\s+|\\s+$"; ""))} end' 2>/dev/null | head -c 400 | head -n 1)" || lido=""
    fi
    [ -n "$lido" ] && [ "$lido" != '"?"' ] && [ "$lido" != "?" ] && [ "$lido" != ausente ] || return 1
    printf '%s' "$lido" | jq -e 'type == "object"' >/dev/null 2>&1 || return 1
    # Um campo por vez: o vazio continua vazio (um provedor sem auth cai na assinatura, como no runner) e nao desloca os outros.
    p="$(printf '%s' "$lido" | jq -r '.provedor | if type == "string" then . else error("tipo") end' 2>/dev/null)" || return 1
    a="$(printf '%s' "$lido" | jq -r '.auth | if type == "string" then . else error("tipo") end' 2>/dev/null)" || return 1
    m="$(printf '%s' "$lido" | jq -r '.modelo | if type == "string" then . else error("tipo") end' 2>/dev/null)" || return 1
    case "$p" in ""|claude|local-cli|claude-code) p=claude ;; codex|codex-cli) p=codex ;; *) return 1 ;; esac
    case "$a" in "") a=assinatura ;; assinatura|api|token) ;; *) return 1 ;; esac
    [[ "$m" =~ ^[A-Za-z0-9._:/-]{0,100}$ ]] || return 1
    IMP_ESC_PROV="$p"; IMP_ESC_AUTH="$a"; IMP_ESC_MODELO="$m"
}

# _imp_login <provedor> <auth> <container>: define IMP_LOGIN como sim, nao, duvida ou por-prova. A saida do
# `claude auth status` traz e-mail e organizacao: so passa pelo jq e nunca e impressa. Fora da assinatura (api, token) o
# login da assinatura nao diz nada sobre o que o agente usa (o Codex por API tem um CODEX_HOME proprio por sessao), entao
# nao se confere: por-prova deixa a prova de resposta decidir.
_imp_login() {
    local prov="$1" auth="$2" c="$3" saida
    IMP_LOGIN=duvida
    [ "$auth" = assinatura ] || { IMP_LOGIN=por-prova; return 0; }
    case "$prov" in
        claude)
            saida="$(timeout 25 podman exec --user agente "$c" claude auth status --json 2>/dev/null | head -c "$IMP_TETO")" || true
            [ "${#saida}" -lt "$IMP_TETO" ] || return 0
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

# _imp_card <container> <prazo> <argumentos do dgclaw-card...>: roda o dgclaw-card DENTRO do container, como o usuario do
# agente, com as duas variaveis que ele exige. O token do runner so e lido la dentro pelo proprio dgclaw-card.
_imp_card() {
    local c="$1" prazo="$2"; shift 2
    timeout "$prazo" podman exec --user agente -e RUNNER_TOKEN_FILE=/run/dgclaw/segredos/runner.token -e RUNNER_PORT=4300 \
        "$c" dgclaw-card "$@"
}

# _imp_card_cap <arquivo de saida> <container> <prazo> <argumentos...>: como _imp_card, mas guarda no arquivo no maximo
# IMP_TETO bytes do stdout (o head -c encerra o produtor ao bater no teto) e joga o stderr fora: nada do que o container
# imprime e guardado alem disso. Define IMP_RC (codigo do dgclaw-card) e IMP_TETO_BATIDO (1 se a saida chegou ao teto).
_imp_card_cap() {
    local arq="$1"; shift
    # dd (e nao head -c) porque ele grava cada pedaco assim que le: se o comando for interrompido no meio do abrir, o id que ja
    # saiu esta no arquivo e a limpeza o recupera. O head -c so descarrega no fim.
    _imp_card "$@" 2>/dev/null | dd of="$arq" bs=4096 iflag=count_bytes count="$IMP_TETO" 2>/dev/null
    IMP_RC="${PIPESTATUS[0]}"
    IMP_TETO_BATIDO=0
    [ "$(stat -c %s "$arq" 2>/dev/null || echo 0)" -lt "$IMP_TETO" ] || IMP_TETO_BATIDO=1
}

# _imp_prova <slug> <provedor> <auth> <modelo> <container>: o card da prova sempre e fechado ao sair, mesmo quando abrir
# imprimiu o id e depois saiu com erro (o wrapper abaixo), para nao esgotar as vagas de cards do agente.
_imp_prova() {
    _imp_prova_corpo "$@"
    _imp_fechar_card
}

_imp_prova_corpo() {
    local slug="$1" prov="$2" auth="$3" modelo="$4" c="$5" rc=0 rc_ler=0 id="" resposta="" args
    IMP_CARD_CONTAINER="$c"; IMP_CARD_SLUG="$slug"
    rm -f "$IMP_TMP/abrir.out"
    args=(abrir --provedor "$prov" --auth "$auth" --titulo "Prova de implantacao" --espera-turno 120 --pedido "Responda apenas com a palavra PRONTO.")
    [ -z "$modelo" ] || args+=(--modelo "$modelo")
    _imp_card_cap "$IMP_TMP/abrir.out" "$c" 200 "${args[@]}"
    rc="$IMP_RC"
    # So se aceita o formato exato que o runner gera: o que vem de dentro do container nao e confiavel, e este id vai para o
    # argv do podman. Vale mesmo com o codigo 5: o dgclaw-card tenta fechar o card sozinho, mas a exclusao pode falhar, e o
    # fechamento no fim da prova e idempotente.
    id="$(head -n 1 "$IMP_TMP/abrir.out" 2>/dev/null | head -c 20 | tr -d '\r')"
    [[ "$id" =~ $IMP_RX_CARD ]] || id=""
    IMP_CARD_ID="$id"
    rm -f "$IMP_TMP/abrir.out"
    if [ "$IMP_TETO_BATIDO" = 1 ]; then
        _imp_item falha prova "$slug" "o container de $slug devolveu mais de $((IMP_TETO / 1024)) KiB ao abrir o card de prova; interrompi e descartei a saida." "veja o agente no painel e o log do runner: podman exec $c journalctl -u dgclaw-runner -n 50"
        return 0
    fi
    case "$rc" in
        0|11|12) ;;   # 11 e 12: o card existe e o pedido saiu, mas o primeiro turno ainda nao foi visto; a espera abaixo decide
        2) _imp_item falha prova "$slug" "o runner de $slug nao respondeu ao abrir o card de prova (etapa abrir, codigo 2)." "reinicie o agente: sudo dgclaw agente reiniciar $slug"; return 0 ;;
        5) _imp_item falha prova "$slug" "o provedor $prov de $slug ainda nao esta conectado (sem login ou sem chave)." "conecte a conta pelo painel do agente e verifique de novo"; return 0 ;;
        14) _imp_item falha prova "$slug" "o card de prova abriu, mas o turno falhou e ele ficou em erro (etapa abrir, codigo 14)." "veja o agente no painel (aba Sessoes) e o log: podman exec $c journalctl -u dgclaw-runner -n 50"; return 0 ;;
        *) _imp_item falha prova "$slug" "nao consegui abrir o card de prova em $slug (etapa abrir, dgclaw-card saiu com codigo $rc)." "confira o agente: sudo dgclaw agente listar; rode de novo; se repetir, veja o log do runner dele"; return 0 ;;
    esac
    if [ -z "$id" ]; then
        _imp_item falha prova "$slug" "o card de prova de $slug nao devolveu um id valido (etapa abrir, codigo $rc)." "confira o agente no painel e rode de novo"
        return 0
    fi
    rc=0
    _imp_card "$c" 200 esperar "$id" --max 180 >/dev/null 2>&1 || rc=$?
    if [ "$rc" -ne 0 ]; then
        if [ "$rc" -eq 7 ] || [ "$rc" -eq 124 ]; then
            _imp_item falha prova "$slug" "o card de prova de $slug nao respondeu em 180 segundos (etapa esperar, codigo $rc)." "veja o agente no painel (aba Sessoes) e o log do runner: podman exec $c journalctl -u dgclaw-runner -n 50"
        else
            _imp_item falha prova "$slug" "o card de prova de $slug parou antes de responder (etapa esperar, codigo $rc)." "veja o agente no painel e confira a conexao do provedor $prov"
        fi
        return 0
    fi
    _imp_card_cap "$IMP_TMP/ler.raw" "$c" 60 ler "$id" --n 1
    rc_ler="$IMP_RC"
    if [ "$IMP_TETO_BATIDO" = 1 ]; then
        _imp_item falha prova "$slug" "o container de $slug devolveu mais de $((IMP_TETO / 1024)) KiB ao ler a resposta da prova (etapa ler); interrompi e descartei a saida." "veja o agente no painel e o log do runner: podman exec $c journalctl -u dgclaw-runner -n 50"
        return 0
    fi
    if [ "$rc_ler" -ne 0 ]; then
        _imp_item falha prova "$slug" "nao consegui ler a resposta do card de prova de $slug (etapa ler, codigo $rc_ler)." "veja o agente no painel (aba Sessoes) e o log do runner: podman exec $c journalctl -u dgclaw-runner -n 50"
        return 0
    fi
    # Texto do agente: a leitura inteira ja capturada (abaixo do teto de 64 KiB, sem corte). Depois do marcador da resposta so
    # vale a mensagem INTEIRA igual a PRONTO, com espacos apenas nas pontas. Controle no meio recusa, em vez de ser apagado
    # (apagar poderia fazer outra resposta virar PRONTO). Nada daqui e executado.
    resposta="$(awk 'achou { print } /^\[resposta\]$/ { achou = 1 }' "$IMP_TMP/ler.raw")"
    if LC_ALL=C grep -q $'[\001-\010\013\014\016-\037\177]' <<<"$resposta"; then resposta="(com caractere de controle)"; fi
    resposta="${resposta#"${resposta%%[![:space:]]*}"}"; resposta="${resposta%"${resposta##*[![:space:]]}"}"
    if [ "$resposta" = PRONTO ]; then
        _imp_item ok prova "$slug" "o agente respondeu ao pedido de teste pelo motor $prov" ""
    else
        _imp_item falha prova "$slug" "o card de prova de $slug terminou, mas a resposta nao foi exatamente PRONTO (li $(printf '%s' "$resposta" | wc -c) bytes)." "abra o agente no painel e converse com ele; confira o login e o modelo do provedor $prov"
    fi
}

# Fechar e idempotente: se o fechamento falha, olha a lista de cards, e card que ja nao esta nela foi removido (sucesso).
_imp_fechar_card() {
    [ -n "$IMP_CARD_ID" ] || return 0
    local id="$IMP_CARD_ID" lista rc_lista
    IMP_CARD_ID=""
    _imp_card "$IMP_CARD_CONTAINER" 30 fechar "$id" --forcar >/dev/null 2>&1 && return 0
    lista="$(_imp_card "$IMP_CARD_CONTAINER" 30 listar 2>/dev/null | head -c "$IMP_TETO"; printf 'rc=%s' "${PIPESTATUS[0]}")"
    rc_lista="${lista##*rc=}"; lista="${lista%rc=*}"
    if [ "$rc_lista" = 0 ] && ! printf '%s\n' "$lista" | cut -f1 | grep -qxF "$id"; then return 0; fi
    _imp_item aviso prova_limpeza "$IMP_CARD_SLUG" "nao consegui fechar o card de prova do agente $IMP_CARD_SLUG." "feche pelo painel (aba Sessoes) ou, dentro do container, com dgclaw-card listar e dgclaw-card fechar <id do card> --forcar: podman exec --user agente -e RUNNER_TOKEN_FILE=/run/dgclaw/segredos/runner.token -e RUNNER_PORT=4300 $IMP_CARD_CONTAINER dgclaw-card listar"
}

_imp_agentes() {
    local so_agente="$1" sem_prova="$2" linhas slug prov c rodando achou=0 motor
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
        if ! _imp_escolha "$slug" "$c"; then
            _imp_item inconclusivo login "$slug" "nao consegui saber qual provedor, forma de pagar e modelo o agente usa de verdade (provedor.json e runner.json ilegiveis ou fora do formato), entao nao conferi o login nem a prova." "confira o provedor do agente no painel e rode de novo"
            continue
        fi
        motor="$IMP_ESC_PROV"
        _imp_login "$motor" "$IMP_ESC_AUTH" "$c"
        case "$IMP_LOGIN" in
            sim) _imp_item ok login "$slug" "o motor $motor esta com login feito" "" ;;
            nao)
                _imp_item falha login "$slug" "o motor $motor de $slug nao esta conectado (sem login)." "conecte a conta pelo painel do agente (aba Conexao) e verifique de novo"
                continue ;;
            por-prova)
                _imp_item inconclusivo login "$slug" "o agente usa $motor por $IMP_ESC_AUTH, e esse login nao se confere por fora; so a prova de resposta mostra se funciona." "veja o resultado da prova de resposta deste agente (ou converse com ele pelo painel)" ;;
            *)
                _imp_item inconclusivo login "$slug" "nao consegui confirmar o login do motor $motor dentro de $c." "rode de novo; se repetir, confira: podman exec $c $motor --version"
                continue ;;
        esac
        if [ "$sem_prova" = 1 ]; then
            [ "$IMP_JSON" = 1 ] || printf '         (prova de resposta pulada por --sem-prova)\n'
            continue
        fi
        if [ "$motor" = codex ] && [ "$IMP_ESC_AUTH" = api ]; then
            # O runner grava a chave num auth.json do CODEX_HOME do card, e fechar o card nao apaga esse arquivo: cada prova deixaria uma copia.
            _imp_item inconclusivo prova "$slug" "a prova por card nao roda com o Codex por chave de API, para nao deixar copia da chave no card; confira conversando com o agente." "converse com o agente pelo painel e veja se ele responde"
            continue
        fi
        if [ "$ENSAIO" = 1 ]; then
            [ "$IMP_JSON" = 1 ] || printf '   [ensaio] abriria um card %s (%s) em %s e pediria "Responda apenas com a palavra PRONTO."\n' "$motor" "$IMP_ESC_AUTH" "$c"
            continue
        fi
        _imp_prova "$slug" "$motor" "$IMP_ESC_AUTH" "$IMP_ESC_MODELO" "$c"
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
    printf 'uso: sudo dgclaw implantacao verificar [--json] [--sem-prova] [--agente <slug>] [--so-ler]\n' >&2
    printf 'Confere se esta tudo pronto para o dono usar: versao, aviso de atualizacao, janela de seguranca, servicos, agentes e a prova de resposta de cada um.\n' >&2
    printf '--so-ler: so le o que ja existe (o estado.json do aviso de atualizacao, os arquivos de seguranca, o registro), sem rodar a checagem de versao, sem gravar nada, sem recado ao Admin e sem prova de resposta.\n' >&2
}

implantacao_main() {
    local sub="${1:-}" sem_prova=0 so_agente="" f
    case "$sub" in
        verificar) shift ;;
        ""|ajuda|--ajuda|-h) _imp_uso; [ -n "$sub" ] || return 2; return 0 ;;
        *) printf 'implantacao: o subcomando %s nao existe.\n' "$(printf '%s' "$sub" | _imp_limpa 40)" >&2; _imp_uso; return 2 ;;
    esac
    IMP_JSON=0; IMP_ITENS=(); IMP_FALHAS=0; IMP_SO_LER=0
    while [ $# -gt 0 ]; do
        case "$1" in
            --json) IMP_JSON=1; shift ;;
            --sem-prova) sem_prova=1; shift ;;
            --so-ler) IMP_SO_LER=1; sem_prova=1; shift ;;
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

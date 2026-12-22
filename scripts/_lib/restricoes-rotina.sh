#!/bin/bash
# restricoes-rotina.sh: conferência única das rotinas autônomas que rodam o Claude fora do runner
# (reflexão headless, crons de publicação e de comentários, consolidação). Faz "source" deste arquivo e chama:
#
#     restricoes_conferir_rotina <rotulo> <arquivo-de-log> || exit 1
#     "$CLAUDE_BIN" --print ... "${RESTRICAO_DENY_ARGS[@]}" -p "$PROMPT"
#
# Falha fechada: se o restricoes.json do agente existe (mesmo caminho do runner: RUNNER_RESTRICOES_FILE ou
# /etc/dgclaw-runner/restricoes.json) a rotina só roda se o runner compilado (runner/dist/conferir-conta-cli.js)
# aprovar a conta, com a MESMA regra de conferirContaComRestricoes. Sem o node, sem o runner compilado ou com
# qualquer dúvida, recusa. A conta é conferida a cada execução, então trocar de conta depois do login (que o
# runner só consegue recusar na sessão de conversa) também barra as rotinas. Sem restrição, nada muda e
# RESTRICAO_DENY_ARGS fica vazio. Quando aprovada com restrição, RESTRICAO_DENY_ARGS traz um
# --disallowedTools por ferramenta negada (o denyTools do runner.json).
#
# Trava de publicação (docs/TRAVA-DE-PUBLICACAO.md): a mesma função acrescenta a RESTRICAO_DENY_ARGS o gancho da trava
# da conversa (--settings), no modo sem dono: push na main, merge e release são negados. A liberação `publicarSozinho`
# do runner.json vale aqui também. Quem já passa --settings próprio põe o JSON dele em RESTRICAO_SETTINGS_BASE antes de
# chamar, e passa a NÃO usar --settings (o gancho vai junto no mesmo JSON).
# Regra de manutenção: mexeu na conferência do runner, mexa aqui junto.

# Falha fechada: sem o node, sem o trava-conversa.js compilado ou sem conseguir montar o JSON, devolve 1 e a rotina não roda.
restricoes_gancho_publicar() {
    local log="${1:-/dev/stderr}" rotulo="${2:-rotina}" aqui dist trava agente json glog autoteste
    aqui="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    dist="${DGCLAW_RUNNER_DIST:-$aqui/../../runner/dist}"
    trava="$dist/trava-conversa.js"
    [ -f "$trava" ] || trava="/opt/dgclaw/app/runner/dist/trava-conversa.js"
    agente="${RUNNER_AGENT_FILE:-/etc/dgclaw-runner/runner.json}"
    if ! command -v node >/dev/null 2>&1 || [ ! -f "$trava" ]; then
        _restricoes_rotina_recusa_gancho "$rotulo" "$log" "Nao achei o node ou $trava, e sem a trava de publicacao a rotina poderia publicar sem o dono. O que fazer: atualizar o DG Claw e recriar o agente (dgclaw atualizar)."
        return 1
    fi
    # O gancho confere a si mesmo (4 chamadas de verdade, em processos novos): arquivo faltando ou cortado tambem falha.
    # Um arquivo cortado dentro de um comentario sai com 0 sem fazer nada: vale a marca de ok que o autoteste imprime no fim.
    if ! autoteste="$(timeout 30 node "$trava" --autoteste 2>&1)" || [[ "$autoteste" != *"trava de publica"*": ok"* ]]; then
        _restricoes_rotina_recusa_gancho "$rotulo" "$log" "O autoteste da trava de publicacao falhou ($(printf '%s' "$autoteste" | tr '\n' ' ' | cut -c1-300)). O que fazer: atualizar o DG Claw e recriar o agente (dgclaw atualizar)."
        return 1
    fi
    # O gancho tem log proprio (ao lado do da rotina): ele gira o arquivo quando passa de 256 KiB, e o log da rotina nao pode girar junto.
    glog="$log.trava"
    [ "$log" = "/dev/stderr" ] && glog=/dev/null
    # shellcheck disable=SC2016  # o programa do node vai entre aspas simples de proposito
    json="$(node -e '
const fs = require("fs");
const [trava, log, agente, base] = process.argv.slice(1);
let libera = false;
try { libera = JSON.parse(fs.readFileSync(agente, "utf8")).config?.publicarSozinho === true; } catch { /* sem liberacao */ }
const q = (x) => "\x27" + String(x).replace(/\x27/g, "\x27\\\x27\x27") + "\x27";
const s = JSON.parse(base);
const cmd = [process.execPath, trava, "--log", log, "--so-reinicio"].concat(libera ? ["--publicar-sozinho"] : []).map(q).join(" ");
((s.hooks ??= {}).PreToolUse ??= []).push({ matcher: "Bash|Monitor|mcp__.*", hooks: [{ type: "command", command: cmd, timeout: 10, onFailure: "block" }] });
process.stdout.write(JSON.stringify(s));
' "$trava" "$glog" "$agente" "${RESTRICAO_SETTINGS_BASE:-{\}}" 2>&1)" || {
        _restricoes_rotina_recusa_gancho "$rotulo" "$log" "Nao consegui montar o gancho da trava de publicacao ($json). O que fazer: atualizar o DG Claw e recriar o agente (dgclaw atualizar)."
        return 1
    }
    RESTRICAO_DENY_ARGS+=(--settings "$json")
}

_restricoes_rotina_recusa_gancho() {
    echo "[$(date '+%F %T')] $1: RECUSADA, o motor NAO foi chamado. $3" >> "$2"
    echo "$1: recusada. $3" >&2
}

restricoes_conferir_rotina() {
    local rotulo="${1:-rotina}" log="${2:-/dev/stderr}"
    RESTRICAO_DENY_ARGS=()
    restricoes_gancho_publicar "$log" "$rotulo" || return 1
    local arq="${RUNNER_RESTRICOES_FILE:-/etc/dgclaw-runner/restricoes.json}"
    # -e e -L: link quebrado ou arquivo ilegível também contam como "existe" (falha fechada).
    if [ ! -e "$arq" ] && [ ! -L "$arq" ]; then
        return 0
    fi
    local aqui dist cli saida rc err
    aqui="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    dist="${DGCLAW_RUNNER_DIST:-$aqui/../../runner/dist}"
    cli="$dist/conferir-conta-cli.js"
    # O plugin pode ser uma copia sem o runner: cai no caminho da imagem do agente.
    [ -f "$cli" ] || cli="/opt/dgclaw/app/runner/dist/conferir-conta-cli.js"
    _restricoes_rotina_recusa() {
        echo "[$(date '+%F %T')] $rotulo: RECUSADA, o motor NAO foi chamado. $1" >> "$log"
        echo "$rotulo: recusada. $1" >&2
        return 1
    }
    if ! command -v node >/dev/null 2>&1; then
        _restricoes_rotina_recusa "O agente tem restricoes ($arq), mas nao achei o node para conferir a conta de IA. O que fazer: o dono do servidor confere a imagem do agente (dgclaw agente restricoes <nome-do-agente>)."
        return 1
    fi
    if [ ! -f "$cli" ]; then
        _restricoes_rotina_recusa "O agente tem restricoes ($arq), mas nao achei o conferidor da conta em $cli. O que fazer: atualizar o DG Claw e recriar o agente (dgclaw atualizar)."
        return 1
    fi
    err="$(mktemp)" || { _restricoes_rotina_recusa "Nao consegui criar um arquivo temporario para a conferencia da conta. O que fazer: conferir o espaco em disco e a permissao de /tmp."; return 1; }
    saida="$(node "$cli" "$rotulo" 2>"$err")"
    rc=$?
    if [ "$rc" -ne 0 ]; then
        _restricoes_rotina_recusa "$(tr '\n' ' ' <"$err")${saida:+ }"
        rm -f "$err"
        return 1
    fi
    rm -f "$err"
    local f
    while IFS= read -r f; do
        [ -n "$f" ] && RESTRICAO_DENY_ARGS+=(--disallowedTools "$f")
    done <<<"$saida"
    return 0
}

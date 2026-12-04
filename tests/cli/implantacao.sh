#!/usr/bin/env bash
# dgclaw implantacao verificar: um caso todo OK (um agente Claude e um Codex) e casos com FALHA, AVISO e INCONCLUSIVO, com
# podman (inclusive o "exec" do dgclaw-card de dentro do container), curl e systemctl de mentira
# (tests/cli/stubs-implantacao), uma raiz falsa (DGCLAW_RAIZ) e o GitHub falso de tests/aviso-atualizacao.
# Os bash -c recebem os caminhos como argumento, de proposito entre aspas simples; as funcoes de ajuda ficam sem argumento.
# shellcheck disable=SC2016,SC2119,SC2120
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar
command -v node >/dev/null || { echo "falta o node no PATH" >&2; exit 1; }
case "${TMP:-}" in /*) [ -d "$TMP" ] || { echo "implantacao: o mktemp -d falhou" >&2; exit 1; } ;; *) echo "implantacao: o mktemp -d falhou" >&2; exit 1 ;; esac
[ "$STUB_ESTADO" = "$TMP/estado" ] || { echo "implantacao: STUB_ESTADO fora da pasta temporaria" >&2; exit 1; }
PATH="$AQUI/stubs-implantacao:$PATH"
export PATH

SERVIDOR="$REPO/tests/aviso-atualizacao/servidor-falso.mjs"
CENARIO="$TMP/cenario.json"; REQ="$TMP/req.log"; ADM="$TMP/adm.log"
: >"$REQ"; : >"$ADM"; echo '{}' >"$CENARIO"
node "$SERVIDOR" "$CENARIO" "$TMP/porta" "$REQ" "$ADM" &
SRV=$!
trap 'kill "$SRV" 2>/dev/null; rm -rf "$TMP"' EXIT
for _ in $(seq 1 50); do [ -s "$TMP/porta" ] && break; sleep 0.1; done
BASE="http://127.0.0.1:$(cat "$TMP/porta")"
export DGCLAW_AVISO_API_URL="$BASE" DGCLAW_AVISO_RAW_URL="$BASE" DGCLAW_ADMIN_URL="$BASE"

COMMIT="$(printf '%040x' 1)"; NOVO="$(printf '%040x' 2)"
ENV="$ETC/dgclaw.env"
WEB="$LIB/web"
verificar() { dgclaw implantacao verificar "$@" >"$TMP/v.txt" 2>"$TMP/v.err"; }
registro() {
    jq -n '{versao: 1, agentes: [{slug: "admin", tipo: "admin", provedor: "claude"},
        {slug: "ana", tipo: "agente", provedor: "claude"}, {slug: "bia", tipo: "agente", provedor: "codex"}]}' >"$ETC/agentes.json"
}
limpar_estado() {
    find "$STUB_ESTADO" -mindepth 1 -delete
    mkdir -p "$DGCLAW_RAIZ/opt/dgclaw/app" "$WEB/atualizacao" "$WEB/seguranca"
    chmod 700 "$WEB/atualizacao"
    find "$WEB" -type f -delete
    printf '1.2.3\n' >"$DGCLAW_RAIZ/opt/dgclaw/app/VERSION"
    printf 'DGCLAW_DOMINIO=teste.exemplo.org\nDGCLAW_COMMIT=%s\n' "$COMMIT" >"$ENV"
    registro
    echo '{"achados":[]}' >"$WEB/seguranca/ronda.json"
    echo '{"formato":1,"pendentes":[]}' >"$WEB/atualizacao/boletins.json"
    jq -n '{compare: {status: 200, body: {status: "identical", ahead_by: 0, commits: []}}}' >"$CENARIO"
    : >"$STUB_LOG"; : >"$STUB_LOG.card-args"
}
item() { jq -r --arg i "$1" --arg a "${2:-}" '.itens[] | select(.id == $i and ((.agente // "") == $a)) | .estado' "$TMP/v.json"; }
verificar_json() { dgclaw implantacao verificar --json "$@" >"$TMP/v.json" 2>"$TMP/v.err"; }

echo "implantacao: tudo certo, um agente Claude e um Codex"
limpar_estado
verificar
igual "sai com 0" "0" "$?"
afirma "versao e commit" grep -q "OK     \[versao\] DG Claw 1.2.3, commit 0000000" "$TMP/v.txt"
afirma "atualizacao em dia" grep -q "OK     \[atualizacao\] em dia" "$TMP/v.txt"
afirma "seguranca OK" grep -q "OK     \[seguranca\] sem falha critica" "$TMP/v.txt"
afirma "servico web" grep -q "OK     \[servico-web\]" "$TMP/v.txt"
afirma "servico admin" grep -q "OK     \[servico-admin\]" "$TMP/v.txt"
afirma "saude" grep -q "OK     \[saude\]" "$TMP/v.txt"
afirma "container de ana" grep -q "OK     \[container\] (ana) dgclaw-ana rodando" "$TMP/v.txt"
afirma "login Claude de ana" grep -q "OK     \[login\] (ana) o motor claude esta com login feito" "$TMP/v.txt"
afirma "login Codex de bia" grep -q "OK     \[login\] (bia) o motor codex esta com login feito" "$TMP/v.txt"
afirma "prova de ana" grep -q "OK     \[prova\] (ana)" "$TMP/v.txt"
afirma "prova de bia" grep -q "OK     \[prova\] (bia)" "$TMP/v.txt"
nega "nenhuma FALHA" grep -q "FALHA" "$TMP/v.txt"
afirma "o card de ana usa o provedor claude" grep -q "podman exec .*dgclaw-ana dgclaw-card abrir --provedor claude .*Responda apenas com a palavra PRONTO\\." "$STUB_LOG"
afirma "o card de bia usa o provedor codex" grep -q "podman exec .*dgclaw-bia dgclaw-card abrir --provedor codex " "$STUB_LOG"
afirma "o Codex e conferido por codex login status" grep -q "dgclaw-bia codex login status" "$STUB_LOG"
afirma "o Claude e conferido por claude auth status" grep -q "dgclaw-ana claude auth status --json" "$STUB_LOG"
afirma "espera ate 180 s" grep -q "dgclaw-card esperar card-1 --max 180" "$STUB_LOG"
afirma "le so a ultima mensagem" grep -q "dgclaw-card ler card-1 --n 1" "$STUB_LOG"
igual "fecha os dois cards" "2" "$(grep -c "dgclaw-card fechar card-1 --forcar" "$STUB_LOG")"
afirma "todo exec roda como o usuario agente" bash -c '! grep "podman exec" "$1" | grep -v -- "--user agente"' _ "$STUB_LOG"
nega "o e-mail do claude auth status nao vai para a saida" grep -q "segredo@exemplo.com" "$TMP/v.txt" "$TMP/v.err"
nega "o Admin nao e conferido como agente" grep -q "dgclaw-admin" <(grep podman "$STUB_LOG")

echo "implantacao: --json"
verificar_json
igual "json: sai com 0" "0" "$?"
igual "json: e um objeto valido" "true" "$(jq -e 'type == "object"' "$TMP/v.json" >/dev/null 2>&1 && echo true || echo false)"
igual "json: ok verdadeiro" "true" "$(jq -r .ok "$TMP/v.json")"
igual "json: versao" "1.2.3" "$(jq -r .versao "$TMP/v.json")"
igual "json: commit" "$COMMIT" "$(jq -r .commit "$TMP/v.json")"
igual "json: prova de ana" "ok" "$(item prova ana)"
igual "json: prova de bia" "ok" "$(item prova bia)"
igual "json: seguranca" "ok" "$(item seguranca)"
igual "json: todo item tem id, estado, motivo e o_que_fazer" "0" "$(jq '[.itens[] | select((.id | type) != "string" or (.estado | type) != "string" or (.motivo | type) != "string" or (.o_que_fazer | type) != "string")] | length' "$TMP/v.json")"
igual "json: nada escrito fora do JSON no stdout" "0" "$(head -c 1 "$TMP/v.json" | grep -vc '{')"

echo "implantacao: --sem-prova e --agente"
limpar_estado
verificar --sem-prova
igual "sem prova: sai com 0" "0" "$?"
nega "sem prova: nenhum card aberto" grep -q "dgclaw-card" "$STUB_LOG"
nega "sem prova: nenhum item prova" grep -q "\[prova\]" "$TMP/v.txt"
afirma "sem prova: diz que pulou" grep -q "prova de resposta pulada" "$TMP/v.txt"
afirma "sem prova: login conferido assim mesmo" grep -q "OK     \[login\] (ana)" "$TMP/v.txt"
limpar_estado
verificar --agente bia
igual "um agente: sai com 0" "0" "$?"
nega "um agente: ana fora" grep -q "(ana)" "$TMP/v.txt"
afirma "um agente: bia conferida" grep -q "OK     \[prova\] (bia)" "$TMP/v.txt"
limpar_estado
verificar --agente zeca
igual "agente inexistente: sai com 1" "1" "$?"
afirma "agente inexistente: FALHA com a dica" grep -q "FALHA  \[agentes\] nao ha agente 'zeca' no registro" "$TMP/v.txt"

echo "implantacao: uso"
verificar --agente 'x;rm'
igual "agente com caractere de shell: sai com 2" "2" "$?"
nega "o nome invalido nao chega ao podman" grep -q "x;rm" "$STUB_LOG"
verificar --nao-existe
igual "opcao desconhecida: sai com 2" "2" "$?"
verificar --agente
igual "--agente sem valor: sai com 2" "2" "$?"
dgclaw implantacao coisa >"$TMP/v.txt" 2>&1
igual "subcomando desconhecido: sai com 2" "2" "$?"
dgclaw implantacao --ajuda >"$TMP/v.txt" 2>&1
igual "ajuda sai com 0" "0" "$?"
afirma "o --ajuda geral fala da implantacao" bash -c '"$1" --ajuda | grep -q "dgclaw implantacao verificar"' _ "$CLI"

echo "implantacao: versao nova faz a faixa aparecer"
limpar_estado
jq -n --arg n "$NOVO" '{compare: {status: 200, body: {status: "ahead", ahead_by: 1, commits: [{sha: $n, commit: {message: "Mudanca", committer: {date: "2026-10-19T12:00:00Z"}}}]}}, raw: {"VERSION": {body: "1.3.0\n"}}}' >"$CENARIO"
verificar --sem-prova
igual "versao nova: sai com 1" "1" "$?"
afirma "versao nova: FALHA com as versoes" grep -q "FALHA  \[atualizacao\] ha versao nova (" "$TMP/v.txt"
afirma "versao nova: manda atualizar com parecer e ok do dono" grep -q "grave o parecer e rode com o sim do dono" "$TMP/v.txt"
printf '{"commit":"%s","quando":"2026-10-19T12:00:00Z"}\n' "$NOVO" >"$WEB/atualizacao/descanso.json"
verificar --sem-prova
igual "faixa dispensada: sai com 0" "0" "$?"
afirma "faixa dispensada: AVISO" grep -q "AVISO  \[atualizacao\] ha versao nova (.*o dono dispensou a faixa" "$TMP/v.txt"
limpar_estado
printf 'DGCLAW_COMMIT=%s\nDGCLAW_AVISO_ATUALIZACAO=0\n' "$COMMIT" >"$ENV"
verificar --sem-prova
afirma "aviso desligado: AVISO com o comando para ligar" grep -q "dgclaw atualizar --aviso ligar" "$TMP/v.txt"
igual "aviso desligado: sai com 0" "0" "$?"
limpar_estado
jq -n '{compare: {status: 404, body: {}}}' >"$CENARIO"
verificar --sem-prova
afirma "commit fora do GitHub: AVISO sem como comparar" grep -q "AVISO  \[atualizacao\] sem como comparar" "$TMP/v.txt"
limpar_estado
DGCLAW_AVISO_API_URL="http://127.0.0.1:1" verificar --sem-prova
afirma "GitHub fora do ar: AVISO da checagem com a causa" grep -q "AVISO  \[atualizacao_checagem\] a checagem de versao agora saiu com erro" "$TMP/v.txt"
igual "GitHub fora do ar: sai com 0" "0" "$?"

echo "implantacao: seguranca no primeiro acesso"
limpar_estado
jq -n '{achados: [{id: "CVE-2026-0001", nivel: 2, estado: "aberto"}, {id: "CVE-2026-0002", nivel: 3, estado: "aberto"}, {id: "CVE-2026-0003", nivel: 2, estado: "agendado"}]}' >"$WEB/seguranca/ronda.json"
verificar --sem-prova
igual "falha critica aberta: sai com 1" "1" "$?"
afirma "falha critica aberta: FALHA com a contagem (so a de nivel 2 aberta)" grep -q "FALHA  \[seguranca\] .*Seu ambiente esta em risco.*: 1 ponto(s)" "$TMP/v.txt"
nega "o texto vindo da ronda nao e impresso" grep -q "CVE-2026-0001" "$TMP/v.txt"
limpar_estado
jq -n '{formato: 1, pendentes: [{id: "DGC-2026-001"}, {id: "DGC-2026-002"}]}' >"$WEB/atualizacao/boletins.json"
echo '{"dispensados":{"DGC-2026-002":"2026-10-19T12:00:00Z"}}' >"$WEB/atualizacao/boletins-adiados.json"
verificar --sem-prova
igual "boletim pendente: sai com 1" "1" "$?"
afirma "boletim pendente: so o nao dispensado conta" grep -q "FALHA  \[seguranca\] .*: 1 ponto(s) de seguranca em aberto (1 boletim(ns) e 0 falha" "$TMP/v.txt"
echo '{"dispensados":{"DGC-2026-002":"2026-10-19T12:00:00Z","DGC-2026-001":"2026-10-19T12:00:00Z"}}' >"$WEB/atualizacao/boletins-adiados.json"
verificar --sem-prova
afirma "boletins todos dispensados: OK" grep -q "OK     \[seguranca\]" "$TMP/v.txt"
limpar_estado
rm -f "$WEB/seguranca/ronda.json"
verificar --sem-prova
igual "ronda ausente: sai com 0" "0" "$?"
afirma "ronda ausente: INCONCLUSIVO" grep -q "INCONCLUSIVO \[seguranca\] .*ronda de seguranca .* ainda nao rodou" "$TMP/v.txt"
rm -f "$WEB/atualizacao/boletins.json"
verificar --sem-prova
afirma "nada rodou: INCONCLUSIVO" grep -q "INCONCLUSIVO \[seguranca\] nem a ronda" "$TMP/v.txt"
limpar_estado
echo 'isto nao e json' >"$WEB/seguranca/ronda.json"
verificar --sem-prova
afirma "ronda ilegivel: INCONCLUSIVO" grep -q "INCONCLUSIVO \[seguranca\] a ronda de seguranca .* nao tem a lista achados" "$TMP/v.txt"
limpar_estado
jq -n '{achados: [{id: "CVE-2026-0001", nivel: 2, estado: "aberto"}]}' >"$WEB/seguranca/ronda.json"
echo '{"estado":{"cortado":true,"inconsistente":false}}' >"$WEB/seguranca/emergencia.json"
verificar --sem-prova
afirma "sistema fora do ar pela emergencia: AVISO, sem FALHA" grep -q "AVISO  \[seguranca\] o servidor esta fora do ar" "$TMP/v.txt"

echo "implantacao: servicos e painel"
limpar_estado
: >"$STUB_ESTADO/inativo-dgclaw-admin"
verificar --sem-prova
igual "servico inativo: sai com 1" "1" "$?"
afirma "servico inativo: FALHA com a dica" grep -q "FALHA  \[servico-admin\] dgclaw-admin nao esta ativo" "$TMP/v.txt"
limpar_estado
echo 7 >"$STUB_ESTADO/curl-rc"; : >"$STUB_ESTADO/saude"
verificar --sem-prova
afirma "painel sem resposta: FALHA" grep -q "FALHA  \[saude\] o painel nao respondeu em /api/saude na porta 8300" "$TMP/v.txt"
limpar_estado
printf '{"ok":true,"agentes":2,"registro_ok":true,"login_trancado":true}' >"$STUB_ESTADO/saude"
verificar --sem-prova
afirma "login trancado: FALHA" grep -q "FALHA  \[saude\] .*login esta trancado" "$TMP/v.txt"

echo "implantacao: agente, login e prova"
limpar_estado
echo 1 >"$STUB_ESTADO/existe"
verificar
igual "container inexistente: sai com 1" "1" "$?"
afirma "container inexistente: FALHA" grep -q "FALHA  \[container\] (ana) o container dgclaw-ana nao existe" "$TMP/v.txt"
limpar_estado
echo false >"$STUB_ESTADO/rodando"
verificar
afirma "container parado: dica de iniciar" grep -q "dgclaw agente iniciar ana" "$TMP/v.txt"
nega "container parado: nenhuma prova" grep -q "dgclaw-card" "$STUB_LOG"
limpar_estado
echo '{"loggedIn":false,"authMethod":"none"}' >"$STUB_ESTADO/claude-auth"
verificar
igual "Claude sem login: sai com 1" "1" "$?"
afirma "Claude sem login: FALHA" grep -q "FALHA  \[login\] (ana) o motor claude de ana nao esta conectado" "$TMP/v.txt"
nega "Claude sem login: sem prova em ana" grep -q "dgclaw-ana dgclaw-card" "$STUB_LOG"
afirma "Claude sem login: a prova de bia segue" grep -q "OK     \[prova\] (bia)" "$TMP/v.txt"
limpar_estado
echo 1 >"$STUB_ESTADO/codex-rc"
verificar
afirma "Codex sem login: FALHA" grep -q "FALHA  \[login\] (bia) o motor codex de bia nao esta conectado" "$TMP/v.txt"
limpar_estado
echo 'resposta que nao e json' >"$STUB_ESTADO/claude-auth"
verificar
afirma "Claude com resposta estranha: INCONCLUSIVO" grep -q "INCONCLUSIVO \[login\] (ana)" "$TMP/v.txt"
limpar_estado
jq -n '{versao: 1, agentes: [{slug: "ana", tipo: "agente"}]}' >"$ETC/agentes.json"
verificar
afirma "registro sem provedor: INCONCLUSIVO" grep -q "INCONCLUSIVO \[login\] (ana) o registro nao diz se o agente usa Claude ou Codex" "$TMP/v.txt"
nega "registro sem provedor: sem prova" grep -q "dgclaw-card" "$STUB_LOG"

echo "implantacao: a prova falha de varias formas e o card e sempre fechado"
limpar_estado
printf '[resposta]\nNao sei o que dizer.\n' >"$STUB_ESTADO/card-ler"
verificar --agente ana
igual "resposta sem PRONTO: sai com 1" "1" "$?"
afirma "resposta sem PRONTO: FALHA" grep -q "FALHA  \[prova\] (ana) o card de prova de ana terminou, mas a resposta nao trouxe a palavra PRONTO" "$TMP/v.txt"
afirma "resposta sem PRONTO: o card foi fechado" grep -q "dgclaw-card fechar card-1 --forcar" "$STUB_LOG"
limpar_estado
# O pedido tambem tem a palavra PRONTO: so conta o que vem depois do marcador da resposta.
printf '[pedido]\nResponda apenas com a palavra PRONTO.\n' >"$STUB_ESTADO/card-ler"
verificar --agente ana
igual "so o pedido, sem resposta: sai com 1" "1" "$?"
limpar_estado
echo 7 >"$STUB_ESTADO/card-esperar-rc"
verificar --agente ana
igual "esperar estourou: sai com 1" "1" "$?"
afirma "esperar estourou: FALHA com os 180 segundos" grep -q "FALHA  \[prova\] (ana) o card de prova de ana nao respondeu em 180 segundos" "$TMP/v.txt"
afirma "esperar estourou: o card foi fechado" grep -q "dgclaw-card fechar card-1 --forcar" "$STUB_LOG"
limpar_estado
echo 5 >"$STUB_ESTADO/card-abrir-rc"
verificar --agente ana
afirma "provedor sem login no abrir: FALHA" grep -q "FALHA  \[prova\] (ana) o provedor claude de ana ainda nao esta conectado" "$TMP/v.txt"
limpar_estado
echo 14 >"$STUB_ESTADO/card-abrir-rc"; echo card-9 >"$STUB_ESTADO/card-abrir-id"
verificar --agente ana
afirma "turno falhou: FALHA" grep -q "FALHA  \[prova\] (ana) o card de prova abriu, mas o turno falhou" "$TMP/v.txt"
nega "turno falhou: nada do stderr do container entra no relatorio" grep -q "erro de mentira com a causa" "$TMP/v.txt"
afirma "turno falhou: a mensagem vem do host, com a etapa e o codigo" grep -q "(etapa abrir, codigo 14)" "$TMP/v.txt"
afirma "turno falhou: o card que abriu e fechado" grep -q "dgclaw-card fechar card-9 --forcar" "$STUB_LOG"
limpar_estado
echo 12 >"$STUB_ESTADO/card-abrir-rc"; echo card-7 >"$STUB_ESTADO/card-abrir-id"
verificar --agente ana
afirma "primeiro turno nao observado: ainda espera e passa" grep -q "OK     \[prova\] (ana)" "$TMP/v.txt"
afirma "primeiro turno nao observado: espera o id certo" grep -q "dgclaw-card esperar card-7 --max 180" "$STUB_LOG"
limpar_estado
echo 6 >"$STUB_ESTADO/card-abrir-rc"
verificar --agente ana
afirma "outro erro do abrir: FALHA com a etapa e o codigo" grep -q "FALHA  \[prova\] (ana) nao consegui abrir o card de prova em ana (etapa abrir, dgclaw-card saiu com codigo 6)" "$TMP/v.txt"
nega "abrir sem card: nada para fechar" grep -q "dgclaw-card fechar" "$STUB_LOG"
limpar_estado
echo 1 >"$STUB_ESTADO/card-fechar-rc"
verificar --agente ana
igual "nao fechou o card: ainda sai com 0 (so AVISO)" "0" "$?"
afirma "nao fechou o card: AVISO com o id" grep -q "AVISO  \[prova_limpeza\] nao consegui fechar o card de prova card-1" "$TMP/v.txt"

echo "implantacao: stderr e stdout do container nunca entram no relatorio, e tem teto durante a captura"
limpar_estado
: >"$STUB_ESTADO/card-abrir-lixo-erro"; echo 14 >"$STUB_ESTADO/card-abrir-rc"; echo card-9 >"$STUB_ESTADO/card-abrir-id"
verificar --agente ana
nega "instrucao disfarcada no stderr nao chega ao relatorio" grep -q "INSTRUCAO" "$TMP/v.txt" "$TMP/v.err"
verificar_json --agente ana
nega "nem ao --json" grep -q "INSTRUCAO" "$TMP/v.json"
limpar_estado
: >"$STUB_ESTADO/card-abrir-lixo"
verificar --agente ana
igual "saida do abrir acima do teto: sai com 1" "1" "$?"
afirma "saida acima do teto: FALHA com motivo fixo" grep -q "FALHA  \[prova\] (ana) o container de ana devolveu mais de 64 KiB ao abrir o card de prova" "$TMP/v.txt"
nega "o lixo nao vai para o relatorio" grep -q "xxxxxxxxxx" "$TMP/v.txt"
nega "acima do teto: nao chegou a esperar" grep -q "dgclaw-card esperar" "$STUB_LOG"
limpar_estado
echo 7 >"$STUB_ESTADO/card-esperar-rc"; : >"$STUB_ESTADO/card-esperar-rc-erro"
verificar --agente ana
nega "erro do esperar: nada do stderr do container" grep -q "esperar de mentira" "$TMP/v.txt"
afirma "erro do esperar: a etapa e o codigo, texto fixo" grep -q "(etapa esperar, codigo 7)" "$TMP/v.txt"
limpar_estado
echo 9 >"$STUB_ESTADO/card-esperar-rc"
verificar --agente ana
afirma "esperar com outro codigo: etapa e codigo" grep -q "parou antes de responder (etapa esperar, codigo 9)" "$TMP/v.txt"
nega "esperar com outro codigo: nada do stderr" grep -q "esperar de mentira" "$TMP/v.txt"

echo "implantacao: o card que abriu e fechado antes de passar ao proximo agente"
limpar_estado
echo 14 >"$STUB_ESTADO/card-abrir-rc"; echo card-9 >"$STUB_ESTADO/card-abrir-id"
verificar
igual "abrir saiu 14 depois de imprimir o id, dos dois agentes: sai com 1" "1" "$?"
igual "os dois cards foram fechados" "2" "$(grep -c "dgclaw-card fechar card-9 --forcar" "$STUB_LOG")"
afirma "o fechamento de ana vem antes da prova de bia" bash -c 'grep -n "dgclaw-ana dgclaw-card fechar\|dgclaw-bia dgclaw-card abrir" "$1" | head -n 2 | tail -n 1 | grep -q "dgclaw-bia"' _ "$STUB_LOG"
limpar_estado
echo 11 >"$STUB_ESTADO/card-abrir-rc"; echo 7 >"$STUB_ESTADO/card-esperar-rc"; echo card-4 >"$STUB_ESTADO/card-abrir-id"
verificar --agente ana
afirma "esperar estourou depois de abrir com 11: o card e fechado" grep -q "dgclaw-card fechar card-4 --forcar" "$STUB_LOG"
limpar_estado
echo 6 >"$STUB_ESTADO/card-abrir-rc"; echo card-6 >"$STUB_ESTADO/card-abrir-id"
verificar --agente ana
afirma "abrir com erro de uso depois de imprimir o id: o card e fechado" grep -q "dgclaw-card fechar card-6 --forcar" "$STUB_LOG"
limpar_estado
echo 5 >"$STUB_ESTADO/card-abrir-rc"; echo card-5 >"$STUB_ESTADO/card-abrir-id"
verificar --agente ana
nega "sem login (codigo 5) o proprio dgclaw-card ja fechou: nao tenta de novo" grep -q "dgclaw-card fechar card-5" "$STUB_LOG"

echo "implantacao: a prova usa o provedor, a forma de pagar e o modelo do agente"
limpar_estado
printf 'codex\tapi\tgpt-5.5\n' >"$STUB_ESTADO/escolha-dgclaw-ana"
verificar --agente ana
afirma "o card leva o provedor, a auth e o modelo do provedor.json" grep -q "abrir --provedor codex --auth api --titulo Prova de implantacao --espera-turno 120 --pedido Responda apenas com a palavra PRONTO. --modelo gpt-5.5" "$STUB_LOG.card-args"
nega "Codex por API: nao confere o diretorio da assinatura" grep -q "dgclaw-ana codex login status" "$STUB_LOG"
afirma "Codex por API: login INCONCLUSIVO com motivo fixo, a prova decide" grep -q "INCONCLUSIVO \[login\] (ana) o agente usa codex por api" "$TMP/v.txt"
afirma "Codex por API: a prova roda e passa" grep -q "OK     \[prova\] (ana) o agente respondeu ao pedido de teste pelo motor codex" "$TMP/v.txt"
limpar_estado
printf 'claude\tassinatura\tclaude-opus-5-5\n' >"$STUB_ESTADO/escolha-dgclaw-ana"
verificar --agente ana
afirma "Claude na assinatura com modelo: confere o login e passa --modelo" grep -q "abrir --provedor claude --auth assinatura .*--modelo claude-opus-5-5" "$STUB_LOG.card-args"
afirma "Claude na assinatura: login conferido normalmente" grep -q "OK     \[login\] (ana) o motor claude esta com login feito" "$TMP/v.txt"
limpar_estado
verificar --agente ana
afirma "sem modelo escolhido: nao passa --modelo" bash -c '! grep -q -- "--modelo" "$1"' _ "$STUB_LOG.card-args"
limpar_estado
echo ausente >"$STUB_ESTADO/escolha-dgclaw-ana"
mkdir -p "$LIB/agentes/ana/runner"
jq -n '{config: {provider: "codex-cli", auth: "token"}}' >"$LIB/agentes/ana/runner/runner.json"
printf 'claude\ttoken\t\n' >"$STUB_ESTADO/escolha-dgclaw-ana"
verificar --agente ana
afirma "Claude por token: o card leva --auth token" grep -q "abrir --provedor claude --auth token" "$STUB_LOG.card-args"
limpar_estado
echo ausente >"$STUB_ESTADO/escolha-dgclaw-ana"
jq -n '{config: {provider: "codex-cli", auth: "api", model: "gpt-5.5"}}' >"$LIB/agentes/ana/runner/runner.json"
verificar --agente ana
afirma "sem provedor.json: vale o config do runner.json" grep -q "abrir --provedor codex --auth api .*--modelo gpt-5.5" "$STUB_LOG.card-args"
limpar_estado
echo ausente >"$STUB_ESTADO/escolha-dgclaw-ana"
rm -f "$LIB/agentes/ana/runner/runner.json"
verificar --agente ana
igual "sem como saber a escolha: nao supoe, sai com 0 (INCONCLUSIVO)" "0" "$?"
afirma "sem como saber: INCONCLUSIVO" grep -q "INCONCLUSIVO \[login\] (ana) nao consegui saber qual provedor, forma de pagar e modelo" "$TMP/v.txt"
nega "sem como saber: nenhum card aberto" grep -q "dgclaw-ana dgclaw-card abrir" "$STUB_LOG"
limpar_estado
printf 'claude\tassinatura\t$(touch %s/pwned-modelo)\n' "$TMP" >"$STUB_ESTADO/escolha-dgclaw-ana"
verificar --agente ana
afirma "modelo com caractere de shell: recusado como INCONCLUSIVO" grep -q "INCONCLUSIVO \[login\] (ana) nao consegui saber qual provedor" "$TMP/v.txt"
nega "o modelo estranho nunca virou argumento" test -e "$TMP/pwned-modelo"
limpar_estado
printf 'gemini\tassinatura\t\n' >"$STUB_ESTADO/escolha-dgclaw-ana"
verificar --agente ana
afirma "provedor desconhecido no provedor.json: INCONCLUSIVO" grep -q "INCONCLUSIVO \[login\] (ana) nao consegui saber qual provedor" "$TMP/v.txt"

echo "implantacao: ronda e boletins sem os campos obrigatorios sao INCONCLUSIVO"
limpar_estado
echo '{}' >"$WEB/seguranca/ronda.json"
verificar --sem-prova
igual "ronda {}: sai com 0" "0" "$?"
afirma "ronda {}: INCONCLUSIVO, nao OK" grep -q "INCONCLUSIVO \[seguranca\] a ronda de seguranca .* nao tem a lista achados" "$TMP/v.txt"
nega "ronda {}: nao vira OK" grep -q "OK     \[seguranca\]" "$TMP/v.txt"
limpar_estado
echo '{"achados":"texto"}' >"$WEB/seguranca/ronda.json"
verificar --sem-prova
afirma "achados com tipo errado: INCONCLUSIVO" grep -q "INCONCLUSIVO \[seguranca\] a ronda de seguranca" "$TMP/v.txt"
limpar_estado
echo '{}' >"$WEB/atualizacao/boletins.json"
verificar --sem-prova
afirma "boletins {}: INCONCLUSIVO" grep -q "INCONCLUSIVO \[seguranca\] a checagem de boletins .* nao tem a lista pendentes" "$TMP/v.txt"
limpar_estado
echo '[]' >"$WEB/atualizacao/boletins.json"
verificar --sem-prova
afirma "boletins que e uma lista: INCONCLUSIVO" grep -q "INCONCLUSIVO \[seguranca\] a checagem de boletins" "$TMP/v.txt"
limpar_estado
echo '{"pendentes":{"a":1}}' >"$WEB/atualizacao/boletins.json"
verificar --sem-prova
afirma "pendentes com tipo errado: INCONCLUSIVO" grep -q "INCONCLUSIVO \[seguranca\] a checagem de boletins" "$TMP/v.txt"

echo "implantacao: --so-ler nao checa versao, nao grava, nao avisa o Admin e nao faz prova"
limpar_estado
jq -n --arg n "$NOVO" '{compare: {status: 200, body: {status: "ahead", ahead_by: 1, commits: [{sha: $n, commit: {message: "Mudanca", committer: {date: "2026-10-19T12:00:00Z"}}}]}}, raw: {"VERSION": {body: "1.3.0\n"}}}' >"$CENARIO"
: >"$REQ"; : >"$ADM"
verificar_json --so-ler
igual "so-ler: sai com 1 por causa da ausencia de estado? nao: sai com 0 (so INCONCLUSIVO)" "0" "$?"
igual "so-ler sem estado gravado: INCONCLUSIVO" "inconclusivo" "$(item atualizacao)"
igual "so-ler: nenhuma chamada ao GitHub" "0" "$(grep -c . "$REQ")"
igual "so-ler: nenhum recado ao Admin" "0" "$(grep -c . "$ADM")"
nega "so-ler: nao gravou o estado.json" test -e "$WEB/atualizacao/estado.json"
nega "so-ler: nenhuma prova de resposta" grep -q "dgclaw-card" "$STUB_LOG"
nega "so-ler: nenhum item prova" jq -e '.itens[] | select(.id == "prova")' "$TMP/v.json"
jq -n --arg n "$COMMIT" '{disponivel: false, motivo: null, erro: null, instalado: {commit: $n, versao: "1.2.3"}, publicado: {commit: $n, versao: "1.2.3"}}' >"$WEB/atualizacao/estado.json"
verificar_json --so-ler
igual "so-ler com estado gravado: le e diz em dia" "ok" "$(item atualizacao)"
igual "so-ler: o estado.json ficou como estava" "false" "$(jq -r .disponivel "$WEB/atualizacao/estado.json")"
igual "so-ler: ainda nenhuma chamada ao GitHub" "0" "$(grep -c . "$REQ")"
afirma "o --ajuda do comando fala do --so-ler" bash -c '"$1" implantacao ajuda 2>&1 | grep -q -- "--so-ler"' _ "$CLI"

echo "implantacao: a resposta do agente e dado nao confiavel"
limpar_estado
ESC=$'\033'
{ printf '[resposta]\n'; printf 'PRONTO%s[31m %s]0;titulo\a $(touch %s/pwned) `touch %s/pwned2`\n' "$ESC" "$ESC" "$TMP" "$TMP"; } >"$STUB_ESTADO/card-ler"
verificar --agente ana
igual "resposta com escape e comandos: passa so pela palavra" "0" "$?"
nega "nenhum caractere de escape chega a saida" grep -q "$ESC" "$TMP/v.txt" "$TMP/v.err"
afirma "a resposta nunca foi executada" test ! -e "$TMP/pwned" -a ! -e "$TMP/pwned2"
nega "o texto da resposta nao e impresso" grep -q 'touch' "$TMP/v.txt"
limpar_estado
{ printf '[resposta]\n'; head -c 5000 /dev/zero | tr '\0' 'x'; printf ' PRONTO\n'; } >"$STUB_ESTADO/card-ler"
verificar --agente ana
igual "PRONTO depois dos 2 KB lidos: nao conta" "1" "$?"
afirma "o tamanho lido e dito, e e no maximo 2 KB" grep -qE "li ([0-9]|[0-9]{2,3}|1[0-9]{3}|20[0-3][0-9]|204[0-8]) bytes" "$TMP/v.txt"
limpar_estado
{ printf 'x%.0s' $(seq 1 300); printf '\n'; } >"$STUB_ESTADO/card-abrir-id"
verificar --agente ana
afirma "id de card enorme e recusado" grep -q "nao devolveu um id valido" "$TMP/v.txt"

printf '\nimplantacao: %s verificacoes, %s falharam\n' "$TESTES" "$FALHAS"
[ "$FALHAS" -eq 0 ]

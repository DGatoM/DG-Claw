#!/usr/bin/env bash
# dgclaw repasse: o Admin usa o mesmo comando dos agentes, pelo socket privado do Web. O curl e de mentira (stubs/curl):
# confere o que o comando MANDA (rota, corpo, socket) e o que ele MOSTRA a partir do que o Web responde.
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar

ENT="$STUB_LOG.curl-stdin"
resposta() { printf '%s' "$2" >"$STUB_ESTADO/colab-resposta"; printf '%s' "$1" >"$STUB_ESTADO/colab-status"; }
zera() { : >"$STUB_LOG"; rm -f "$ENT" "$STUB_ESTADO"/colab-* "$STUB_ESTADO/curl-sem-socket"; }

echo "criar"
# shellcheck disable=SC2016 # o $(...) e de proposito: tem de chegar como texto, sem executar
PERIGOSO=$'Aspas "duplas"; $(rm -rf /)\nsegunda linha'
zera; resposta 201 '{"ok":true,"repasse":{"id":7,"estado":"enviado"}}'
dgclaw repasse criar --para revisor --titulo "Revisar o login" --texto "$PERIGOSO" >"$TMP/o.txt" 2>&1
igual "criar: sai com 0" "0" "$?"
afirma "criar: mostra o numero e o estado" grep -q 'repasse #7 criado (enviado)' "$TMP/o.txt"
afirma "criar: usa o socket do Web na pasta de dados" grep -q -- "--unix-socket $LIB/web/admin.sock" "$STUB_LOG"
afirma "criar: POST em /api/v1/repasses" grep -q 'http://dgclaw/api/v1/repasses$' "$STUB_LOG"
nega "criar: o texto nao vai na linha de comando" grep -q 'duplas\|segunda linha\|rm -rf' "$STUB_LOG"
igual "criar: o corpo chega pelo stdin, intacto" "$PERIGOSO" "$(jq -r .texto "$ENT")"

# o jq de verdade, anotando os argumentos: o conteudo nao pode aparecer neles nem quando vem pelo stdin
JQ_REAL="$(command -v jq)"; mkdir -p "$TMP/jqbin"
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" >>"%s"\nexec "%s" "$@"\n' "$TMP/jq-args" "$JQ_REAL" >"$TMP/jqbin/jq"
chmod 755 "$TMP/jqbin/jq"
zera; resposta 200 '{"ok":true,"repasse":{"id":7,"estado":"aceito"}}'
printf '%s\n' "$PERIGOSO" | PATH="$TMP/jqbin:$PATH" dgclaw repasse responder 7 --texto - >"$TMP/o.txt" 2>&1
igual "--texto -: sai com 0" "0" "$?"
igual "--texto -: o texto chega inteiro" "$PERIGOSO" "$(jq -r .texto "$ENT")"
afirma "--texto -: o jq foi mesmo observado" test -s "$TMP/jq-args"
nega "--texto -: o texto nao vai em argumento do jq nem do curl" grep -q 'duplas\|segunda linha' "$TMP/jq-args" "$STUB_LOG"

echo "ler"
zera; resposta 200 '{"ok":true,"repasses":[]}'
dgclaw repasse listar --todos >"$TMP/o.txt" 2>&1
igual "listar: sai com 0" "0" "$?"
afirma "listar: pede todos" grep -q 'repasses?estado=todos' "$STUB_LOG"
afirma "listar vazio" grep -q 'nenhum repasse' "$TMP/o.txt"
zera; resposta 200 '{"ok":true,"repasse":{"id":7,"titulo":null,"estado":"devolvido","de":"ana","para":"admin","mensagens":[{"n":1,"por":"ana","por_nome":"Ana","por_tipo":"agente","tipo":"pedido","texto":null,"oculta":true}]}}'
dgclaw repasse ver 7 >"$TMP/o.txt" 2>&1
afirma "ver: texto nao liberado aparece como tal" grep -q '(texto não liberado pelo dono)' "$TMP/o.txt"
afirma "ver: avisa que e texto de outro agente" grep -q 'não ordem do dono' "$TMP/o.txt"

echo "erros"
zera; resposta 409 '{"ok":false,"erro":"este repasse já foi encerrado"}'
dgclaw repasse aceitar 7 >"$TMP/o.txt" 2>&1
igual "409: sai com 4" "4" "$?"
afirma "409: repete o motivo e fala do comando certo" bash -c "grep -q 'já foi encerrado' '$TMP/o.txt' && grep -q '^dgclaw repasse:' '$TMP/o.txt'"
zera; resposta 503 '{"ok":false,"erro":"o arquivo de repasses está ilegível"}'
dgclaw repasse listar >"$TMP/o.txt" 2>&1
igual "503: sai com 5" "5" "$?"
afirma "503: repete o motivo" grep -q 'ilegível' "$TMP/o.txt"
zera; touch "$STUB_ESTADO/curl-sem-socket"
dgclaw repasse listar >"$TMP/o.txt" 2>&1
igual "Web fora do ar (sem socket): sai com 3" "3" "$?"
afirma "Web fora do ar: manda ver o servico" grep -q 'systemctl status dgclaw-web' "$TMP/o.txt"
nega "Web fora do ar: nao fala em reparar agente" grep -q 'agente reparar' "$TMP/o.txt"
zera
dgclaw repasse criar --para ana >"$TMP/o.txt" 2>&1
afirma "erro de uso: o exemplo usa sudo dgclaw repasse" grep -q 'Exemplo: sudo dgclaw repasse criar' "$TMP/o.txt"
nega "liberar nao existe por este caminho" dgclaw repasse liberar 7
nega "nenhuma chamada ao Web nos erros de uso" grep -q unix-socket "$STUB_LOG"

echo "adaptador"
HOST="$REPO/bin/dgclaw-api-host"
zera
for rota in /api/v1/colaboradores /api/v1/repassesx '/api/v1/repasses/../colaboradores' '/api/v1/repasses/%2e%2e/donos' /api/v1/repasses/x\ y; do
    DGCLAW_ADMIN_SOCK="$TMP/x.sock" "$HOST" GET "$rota" >"$TMP/o.txt" 2>&1
    igual "adaptador recusa '$rota'" "1" "$?"
done
nega "adaptador: corpo em argv e recusado" env DGCLAW_ADMIN_SOCK="$TMP/x.sock" "$HOST" POST /api/v1/repasses '{"a":1}'
nega "adaptador: nenhuma rota recusada chegou ao curl" grep -q unix-socket "$STUB_LOG"

echo "ajuda e ensaio"
afirma "ajuda do subcomando" bash -c "'$CLI' repasse ajuda | grep -q 'dgclaw repasse criar'"
afirma "a ajuda geral cita o comando" bash -c "'$CLI' --ajuda | grep -q 'dgclaw repasse'"
zera
dgclaw --ensaio repasse aceitar 7 >"$TMP/o.txt" 2>&1
igual "ensaio: sai com 0" "0" "$?"
nega "ensaio: nao chamou o Web" grep -q unix-socket "$STUB_LOG"

fim

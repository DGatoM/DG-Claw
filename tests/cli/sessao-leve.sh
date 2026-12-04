#!/usr/bin/env bash
# `dgclaw agente sessao-leve` (scripts/_lib/sessao_leve.py): o Admin mostra e grava so as listas que o dono der no
# runner.json, sem apagar nada que e dele.
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar

criar_agente ana --nome "Ana"
criar_agente beto --nome "Beto" --provedor codex
RJ="$LIB/agentes/ana/runner/runner.json"

echo "agente novo: as tres chaves nascem com o padrao; no Codex nao"
igual "conectores de base" '["Gmail","Google Calendar","Google Drive"]' "$(jq -c '.config.conectoresClaudeAi' "$RJ")"
igual "nenhum plugin sincronizado" '[]' "$(jq -c '.config.pluginsSincronizados' "$RJ")"
igual "ferramentas desligadas" '["Artifact","SendFeedback","ReportFindings","ScheduleWakeup"]' "$(jq -c '.config.ferramentasDesligadas' "$RJ")"
igual "agente Codex nao ganha as chaves" 'null' "$(jq -c '.config.conectoresClaudeAi' "$LIB/agentes/beto/runner/runner.json")"

echo "reparar nao mexe nas tres chaves"
jq '.config.conectoresClaudeAi = ["Gmail"]' "$RJ" >"$TMP/rj.json" && cp "$TMP/rj.json" "$RJ" && chmod 444 "$RJ"
dgclaw agente reparar ana >/dev/null 2>&1
igual "valor que ja existia continua depois do reparar" '["Gmail"]' "$(jq -c '.config.conectoresClaudeAi' "$RJ")"

cp "$RJ" "$TMP/antes.json"

echo "Admin: sem opcoes mostra as tres chaves e nao grava"
LINHAS_ANTES="$(wc -l <"$STUB_LOG")"
dgclaw agente sessao-leve ana >"$TMP/m.txt" 2>&1
igual "mostrar sai com 0" "0" "$?"
afirma "mostra conectoresClaudeAi" grep -q 'conectoresClaudeAi: \["Gmail"\]' "$TMP/m.txt"
afirma "mostra pluginsSincronizados" grep -q 'pluginsSincronizados: \[\]' "$TMP/m.txt"
afirma "diz como gravar" grep -q 'Para gravar: dgclaw agente sessao-leve ana' "$TMP/m.txt"
igual "o Admin nao chama o podman (nao entra no container)" "$LINHAS_ANTES" "$(wc -l <"$STUB_LOG")"
igual "mostrar nao muda o runner.json" "" "$(diff "$TMP/antes.json" "$RJ")"

echo "Admin: grava exatamente as listas dadas e preserva o resto"
jq '.config.chaveAlheia = {"a": 1, "b": [2]} | .zzzAlheia = "fica"' "$RJ" >"$TMP/rj.json" && cp "$TMP/rj.json" "$RJ" && chmod 444 "$RJ"
cp "$RJ" "$TMP/antes.json"
dgclaw agente sessao-leve ana --conectores "Gmail, Metricool Social Media Management" --plugins "agenda,brand-voice" >"$TMP/ap.txt" 2>&1
igual "gravar sai com 0" "0" "$?"
igual "conectores gravados" '["Gmail","Metricool Social Media Management"]' "$(jq -c '.config.conectoresClaudeAi' "$RJ")"
igual "plugins gravados" '["agenda","brand-voice"]' "$(jq -c '.config.pluginsSincronizados' "$RJ")"
igual "ferramentas nao foram dadas: ficam como estavam" '["Artifact","SendFeedback","ReportFindings","ScheduleWakeup"]' "$(jq -c '.config.ferramentasDesligadas' "$RJ")"
afirma "mostra antes e depois" grep -q 'conectoresClaudeAi: antes \["Gmail"\] -> depois \["Gmail", "Metricool Social Media Management"\]' "$TMP/ap.txt"
nega "nao mostra a chave que nao mudou" grep -q 'ferramentasDesligadas' "$TMP/ap.txt"
igual "a chave alheia dentro do config sobrevive" '{"a":1,"b":[2]}' "$(jq -c '.config.chaveAlheia' "$RJ")"
igual "a chave alheia de fora do config sobrevive" '"fica"' "$(jq -c '.zzzAlheia' "$RJ")"
igual "todas as outras chaves ficam iguais e na mesma ordem" "" "$(diff <(jq -c 'del(.config.conectoresClaudeAi, .config.pluginsSincronizados) | [paths(scalars)]' "$TMP/antes.json") <(jq -c 'del(.config.conectoresClaudeAi, .config.pluginsSincronizados) | [paths(scalars)]' "$RJ"))"
igual "o modo do arquivo continua 444" "444" "$(stat -c %a "$RJ")"
igual "o dono continua o mesmo" "$(stat -c %u:%g "$TMP/antes.json")" "$(stat -c %u:%g "$RJ")"
igual "nao deixou copia do runner.json ao lado (ficaria legivel no container)" "" "$(find "$LIB/agentes/ana/runner" -name 'runner.json.bak*')"
igual "nao sobrou arquivo temporario" "" "$(find "$LIB/agentes/ana/runner" -name '.runner.json.*')"
afirma "manda reiniciar depois" grep -q 'dgclaw agente reiniciar ana' "$TMP/ap.txt"
afirma "agente que estava parado no atualizar: manda iniciar e depois recriar" grep -q 'dgclaw agente iniciar ana e depois dgclaw agente recriar ana (sem --forcar' "$TMP/ap.txt"
afirma "diz o que acontece se ja foi recriado" grep -q 'o recriar avisa que nao ha nada a fazer' "$TMP/ap.txt"
nega "nao manda recriar com --forcar" grep -q 'recriar ana --forcar' "$TMP/ap.txt"
nega "nao reiniciou nada" grep -q 'podman restart\|podman exec.*systemctl restart' "$STUB_LOG"
dgclaw agente reparar ana >/dev/null 2>&1
igual "reparar depois de gravar nao desfaz" '["agenda","brand-voice"]' "$(jq -c '.config.pluginsSincronizados' "$RJ")"

echo "Admin: lista vazia e curinga de plugins sao aceitos; curinga de ferramentas nao"
dgclaw agente sessao-leve ana --plugins "" --conectores "*" >"$TMP/v.txt" 2>&1
igual "lista vazia e curinga: sai com 0" "0" "$?"
igual "plugins vazio" '[]' "$(jq -c '.config.pluginsSincronizados' "$RJ")"
igual "curinga de conectores gravado" '["*"]' "$(jq -c '.config.conectoresClaudeAi' "$RJ")"
cp "$RJ" "$TMP/antes.json"
dgclaw agente sessao-leve ana --ferramentas "*" >"$TMP/v.txt" 2>&1
igual "curinga em --ferramentas: sai com 1" "1" "$?"
igual "e nada foi gravado" "" "$(diff "$TMP/antes.json" "$RJ")"
dgclaw agente sessao-leve ana --plugins "agenda" --ferramentas "Bash(rm)" >"$TMP/v.txt" 2>&1
igual "ferramenta que o runner ignoraria: sai com 1" "1" "$?"
igual "e as outras listas tambem nao foram gravadas" "" "$(diff "$TMP/antes.json" "$RJ")"

echo "Admin: nome invalido falha sem gravar nada"
cp "$RJ" "$TMP/antes.json"
dgclaw agente sessao-leve ana --conectores "Gmail" --plugins 'ruim
INSTRUCAO' >"$TMP/e0.txt" 2>&1
igual "nome com quebra de linha: sai com 1" "1" "$?"
igual "nada foi gravado (nem as listas validas)" "" "$(diff "$TMP/antes.json" "$RJ")"
afirma "diz o que fazer" grep -q 'O que fazer' "$TMP/e0.txt"
dgclaw agente sessao-leve ana --conectores 'Gmail,*' >"$TMP/e0.txt" 2>&1; igual "curinga misturado a nome de conector: 1" "1" "$?"
dgclaw agente sessao-leve ana --plugins '*,agenda' >"$TMP/e0.txt" 2>&1; igual "curinga misturado a nome de plugin: 1" "1" "$?"
dgclaw agente sessao-leve ana --conectores 'a/b' >"$TMP/e0.txt" 2>&1; igual "barra no nome: 1" "1" "$?"
dgclaw agente sessao-leve ana --conectores '*x*,' >"$TMP/e0.txt" 2>&1; igual "nome vazio: 1" "1" "$?"
igual "continua sem gravar" "" "$(diff "$TMP/antes.json" "$RJ")"

echo "Admin: chave malformada no runner.json nunca e impressa"
cp "$RJ" "$TMP/guardado.json"
jq '.config.conectoresClaudeAi = "sk-fake-SEGREDO123"' "$TMP/guardado.json" >"$RJ"
for args in "" "--plugins x --ensaio" "--plugins x"; do
    # shellcheck disable=SC2086
    dgclaw agente sessao-leve ana $args >"$TMP/seg.txt" 2>&1
    nega "sem opcoes/ensaio/gravacao ($args): o segredo nao aparece" grep -q SEGREDO "$TMP/seg.txt"
    [ -z "$args" ] && afirma "a consulta diz que a chave esta malformada" grep -q 'malformada' "$TMP/seg.txt"
done
dgclaw agente sessao-leve ana --conectores Gmail --plugins x >"$TMP/seg.txt" 2>&1
nega "gravar por cima da chave malformada: o segredo nao aparece" grep -q SEGREDO "$TMP/seg.txt"
afirma "e o 'antes' diz que estava malformada" grep -q 'antes (malformada' "$TMP/seg.txt"
cp "$TMP/guardado.json" "$RJ"

echo "Admin: opcao repetida recusa a operacao inteira sem gravar"
cp "$RJ" "$TMP/antes.json"
for op in --conectores --plugins --ferramentas; do
    dgclaw agente sessao-leve ana "$op" "Artifact" "$op" "*" >"$TMP/rep.txt" 2>&1
    igual "$op duas vezes: sai com 1" "1" "$?"
    afirma "$op duas vezes: diz que repetiu" grep -q 'mais de uma vez' "$TMP/rep.txt"
    igual "$op duas vezes: nada foi gravado" "" "$(diff "$TMP/antes.json" "$RJ")"
done
dgclaw agente sessao-leve ana --plugins '*,agenda' --plugins '*' >"$TMP/rep.txt" 2>&1
igual "plugins repetido com curinga na segunda: sai com 1" "1" "$?"
igual "e o runner.json ficou como estava" "" "$(diff "$TMP/antes.json" "$RJ")"

echo "Admin: rele o runner.json dentro da trava"
TRAVA="$LIB/agentes/ana/.restricoes.lock"
( exec 9>"$TRAVA"; flock 9; : >"$TMP/trava-pronta"; sleep 3
  jq '.config.alteradaDuranteaEspera = "sobrevive"' "$RJ" >"$TMP/rj2.json" && cp "$TMP/rj2.json" "$RJ" ) &
for _ in $(seq 1 50); do [ -e "$TMP/trava-pronta" ] && break; sleep 0.1; done
dgclaw agente sessao-leve ana --plugins "agenda" >"$TMP/ap2.txt" 2>&1
igual "a gravacao que esperou a trava sai com 0" "0" "$?"
wait
igual "a linha gravada por outra alteracao durante a espera sobrevive" '"sobrevive"' "$(jq -c '.config.alteradaDuranteaEspera' "$RJ")"
igual "a lista dada foi gravada" '["agenda"]' "$(jq -c '.config.pluginsSincronizados' "$RJ")"

echo "agente criado com Codex: as preferencias do Claude valem se ele abrir uma sessao Claude"
dgclaw agente sessao-leve beto --plugins "x" >"$TMP/cx.txt" 2>&1
igual "gravar sai com 0" "0" "$?"
igual "grava no runner.json do agente criado com Codex" '["x"]' "$(jq -c '.config.pluginsSincronizados' "$LIB/agentes/beto/runner/runner.json")"
nega "nao diz que nao se aplica" grep -qi 'nao se aplica' "$TMP/cx.txt"
echo "recusas"
dgclaw agente sessao-leve fantasma >"$TMP/e1.txt" 2>&1; igual "agente que nao existe (1)" "1" "$?"
dgclaw agente sessao-leve ana --foo >"$TMP/e1.txt" 2>&1; igual "opcao desconhecida (2)" "2" "$?"
dgclaw agente sessao-leve ana --plugins=MARCADOR_FICTICIO >"$TMP/e2.txt" 2>&1; igual "--opcao=valor recusada (2)" "2" "$?"
nega "o valor da opcao desconhecida nao e ecoado" grep -q MARCADOR_FICTICIO "$TMP/e2.txt"
afirma "diz a posicao e a sintaxe aceita" grep -q 'argumento 1 depois do agente' "$TMP/e2.txt"
cp "$RJ" "$TMP/antes.json"
dgclaw agente sessao-leve ana --plugins --c=MARCADOR_FICTICIO >"$TMP/e3.txt" 2>&1
nega "valor que parece opcao: o marcador nao aparece na saida" grep -q MARCADOR_FICTICIO "$TMP/e3.txt"
igual "valor que parece opcao: nada foi gravado" "" "$(diff "$TMP/antes.json" "$RJ")"
dgclaw agente sessao-leve --plugins=MARCADOR_FICTICIO >"$TMP/e3.txt" 2>&1; rc=$?
igual "slug ausente (comeca com hifen): sai com 2" "2" "$rc"
nega "slug ausente: o marcador nao aparece" grep -q MARCADOR_FICTICIO "$TMP/e3.txt"
igual "slug ausente: nada foi gravado" "" "$(diff "$TMP/antes.json" "$RJ")"
dgclaw agente sessao-leve ana --aplicar >"$TMP/e1.txt" 2>&1; igual "--aplicar nao existe mais (2)" "2" "$?"
dgclaw agente sessao-leve ana --plugins >"$TMP/e1.txt" 2>&1; igual "opcao sem valor (2)" "2" "$?"
cp "$RJ" "$TMP/antes.json"
dgclaw --ensaio agente sessao-leve ana --plugins "x" >"$TMP/e2.txt" 2>&1
igual "ensaio sai com 0" "0" "$?"
afirma "ensaio diz o que faria" grep -q '\[ensaio\]' "$TMP/e2.txt"
igual "ensaio nao grava nada" "" "$(diff "$TMP/antes.json" "$RJ")"
afirma "ensaio mostra como antes o valor que ja esta no runner.json" grep -q 'pluginsSincronizados: antes \["agenda"\] -> depois \["x"\]' "$TMP/e2.txt"

criar_agente cris --nome "Cris"

echo "criar de novo preserva as tres chaves personalizadas"
RC="$LIB/agentes/cris/runner/runner.json"
jq '.config.conectoresClaudeAi = [] | .config.pluginsSincronizados = ["design"] | .config.ferramentasDesligadas = ["Artifact"]' "$RC" >"$TMP/rc.json" && cp "$TMP/rc.json" "$RC" && chmod 444 "$RC"
criar_agente cris --nome "Cris"
igual "conectores personalizados continuam" '[]' "$(jq -c '.config.conectoresClaudeAi' "$RC")"
igual "plugins personalizados continuam" '["design"]' "$(jq -c '.config.pluginsSincronizados' "$RC")"
igual "ferramentas personalizadas continuam" '["Artifact"]' "$(jq -c '.config.ferramentasDesligadas' "$RC")"

echo "criar de novo com runner.json ilegivel falha sem aplicar os padroes"
chmod 644 "$RC"; printf '{quebrado' >"$RC"
criar_agente cris --nome "Cris"
igual "runner.json ilegivel: o criar sai com 78" "78" "$?"
afirma "diz o que fazer" grep -q "jq -r '.config | type'" "$TMP/saida.txt"
igual "o arquivo ilegivel continua como estava" '{quebrado' "$(cat "$RC")"

echo "criar de novo com runner.json vazio, null ou com dois documentos falha sem gravar"
for conteudo in '' 'null' '{"config":{}}{"config":{}}' '{"semConfig":1}'; do
    chmod 644 "$RC"; printf '%s' "$conteudo" >"$RC"
    criar_agente cris --nome "Cris"
    igual "runner.json '$conteudo': o criar sai com 78" "78" "$?"
    igual "runner.json '$conteudo' continua como estava" "$conteudo" "$(cat "$RC")"
done

echo "criar de novo com runner.json que e link (para arquivo ou quebrado) recusa sem gravar"
printf '{"config":{"pluginsSincronizados":["alvo"]}}' >"$TMP/alvo.json"
for destino in "$TMP/alvo.json" "$TMP/nao-existe.json"; do
    chmod 644 "$RC"; rm -f "$RC"; ln -s "$destino" "$RC"
    criar_agente cris --nome "Cris"; rc=$?
    igual "runner.json link para $(basename "$destino"): o criar sai com 78" "78" "$rc"
    afirma "diz para restaurar de copia confiavel" grep -q 'copia confiavel' "$TMP/saida.txt"
    igual "continua sendo link" "$destino" "$(readlink "$RC")"
done
igual "o destino do link nao mudou" '{"config":{"pluginsSincronizados":["alvo"]}}' "$(cat "$TMP/alvo.json")"
rm -f "$RC"; printf '{"config":{}}' >"$RC"

echo "reparar espera a trava e nao desfaz a gravacao das listas feita enquanto isso"
criar_agente dani --nome "Dani"
RD="$LIB/agentes/dani/runner/runner.json"
jq '.config.promptHooks = []' "$RD" >"$TMP/rd.json" && cp "$TMP/rd.json" "$RD" && chmod 444 "$RD"
rm -f "$TMP/trava-pronta"
( exec 9>"$LIB/agentes/dani/.restricoes.lock"; flock 9; : >"$TMP/trava-pronta"; sleep 3
  jq '.config.pluginsSincronizados = ["gravadaDuranteOReparo"]' "$RD" >"$TMP/rd2.json" && cp "$TMP/rd2.json" "$RD" ) &
for _ in $(seq 1 50); do [ -e "$TMP/trava-pronta" ] && break; sleep 0.1; done
dgclaw agente reparar dani >/dev/null 2>&1
wait
igual "a lista gravada durante a espera sobrevive ao reparo" '["gravadaDuranteOReparo"]' "$(jq -c '.config.pluginsSincronizados' "$RD")"
afirma "e o gancho que faltava foi acrescentado" jq -e '.config.promptHooks | index("node /opt/dgclaw/app/scripts/foco-hook.mjs") != null' "$RD"

fim

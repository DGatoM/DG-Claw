#!/usr/bin/env bash
# dgclaw app: os enderecos dos apps publicados no Caddy (lib/apps-web.sh).
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar

CF="$DGCLAW_RAIZ/etc/caddy/Caddyfile"
APPS="$DGCLAW_RAIZ/etc/caddy/dgclaw-apps/apps.caddy"
WEB="$LIB/web"
EST="$WEB/apps-web.json"
SIT="$WEB/apps-web-status.json"
IMPORT='import /etc/caddy/dgclaw-apps/*.caddy'
mkdir -p "$DGCLAW_RAIZ/etc/caddy" "$WEB"
printf 'loja.exemplo.com {\n\trespond "linha do dono"\n}\nimport conf.d/*\n' >"$CF"
printf '{"versao":1,"agentes":[{"slug":"ana","tipo":"agente","runner":"http://127.0.0.1:4300","agente_id":"ana","instancia":"abc"},{"slug":"admin","tipo":"admin","runner":"http://127.0.0.1:4001","agente_id":"admin","instancia":"adm"}]}\n' >"$ETC/agentes.json"
echo active >"$STUB_ESTADO/svc-caddy"

# sem nada publicado nao toca no Caddy
cp "$CF" "$TMP/cf-antes"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
igual "sem apps: sai com 0" "0" "$?"
afirma "sem apps: Caddyfile igual" cmp -s "$CF" "$TMP/cf-antes"
nega "sem apps: nao cria o apps.caddy" test -e "$APPS"

estado() {
    printf '{"versao":1,"apps":[%s]}\n' "$1" >"$EST"
}
app() { printf '{"id":"%s","agente":"%s","instancia":"%s","key":"loja","porta":3000,"nome":"Loja","host":"%s"}' "$1" "$2" "$3" "$4"; }
BOM="$(app aaaaaaaaaaaa ana i:abc loja-ana.exemplo.org)"
VELHO="$(app bbbbbbbbbbbb ana i:outra antigo.exemplo.org)"
SEM="$(app cccccccccccc sumiu i:abc sumiu.exemplo.org)"
RUIM="$(app dddddddddddd ana i:abc 'x.exemplo.org {\nrespond 1\n}')"
estado "$BOM,$VELHO,$SEM"
chmod 600 "$EST"; cp "$EST" "$TMP/est-inicial"
echo 203.0.113.7 >"$STUB_ESTADO/dns-loja-ana.exemplo.org"

dgclaw app sincronizar >"$TMP/o.txt" 2>&1
igual "publicado: sai com 0" "0" "$?"
afirma "publicado: site do app" grep -qx 'loja-ana.exemplo.org {' "$APPS"
afirma "publicado: aponta para o socket dos apps" grep -q 'reverse_proxy unix//run/dgclaw-apps/apps.sock$' "$APPS"
sed -i 's|unix//run/dgclaw-apps/apps.sock|127.0.0.1:1|' "$APPS"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
afirma "por cima de um site que apontava para porta: passa a apontar para o socket" grep -q 'reverse_proxy unix//run/dgclaw-apps/apps.sock$' "$APPS"
nega "publicado: orfaos saem do Caddy" grep -qE '^(antigo|sumiu)\.' "$APPS"
afirma "publicado: orfaos ficam no arquivo, byte a byte" cmp -s "$EST" "$TMP/est-inicial"
dgclaw --ensaio app sincronizar >"$TMP/o.txt" 2>&1
afirma "ensaio: arquivo byte a byte" cmp -s "$EST" "$TMP/est-inicial"
dgclaw app listar >"$TMP/o.txt" 2>&1
afirma "listar: agente recriado aparece suspenso" grep -q '^antigo.exemplo.org .*suspensa: agente recriado' "$TMP/o.txt"
afirma "listar: agente removido aparece suspenso" grep -q '^sumiu.exemplo.org .*suspensa: agente removido' "$TMP/o.txt"
livre() { dgclaw app livre "$1" >"$TMP/o.txt" 2>&1; }
nega "dominio: app valido bloqueia" livre loja-ana.exemplo.org
afirma "dominio: publicacao de agente recriado nao bloqueia" livre antigo.exemplo.org
afirma "dominio: publicacao de agente removido nao bloqueia" livre sumiu.exemplo.org

# arquivo com um registro invalido ou ilegivel: nenhum site, nada gravado nele, causa geral para a aba
semcampo='{"id":"eeeeeeeeeeee","agente":"ana","key":"loja","porta":3000,"host":"sem.exemplo.org"}'
for caso in "$BOM,$RUIM" "$BOM,$semcampo" "$BOM,{quebrado"; do
    estado "$BOM"; dgclaw app sincronizar >/dev/null 2>&1
    estado "$caso"; cp "$EST" "$TMP/est-ruim"
    dgclaw app sincronizar >"$TMP/o.txt" 2>&1
    igual "invalido: sai com 1" "1" "$?"
    nega "invalido: nenhum site fica" grep -q 'reverse_proxy' "$APPS"
    afirma "invalido: arquivo byte a byte" cmp -s "$EST" "$TMP/est-ruim"
    afirma "invalido: causa geral, sem endereco" jq -e '(.erro | test("registro invalido")) and .hosts == {}' "$SIT"
done
estado "$BOM,$VELHO,$SEM"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
afirma "consertado: a causa geral some" jq -e '.erro == null' "$SIT"
afirma "publicado: import no fim do Caddyfile" grep -qxF "$IMPORT" "$CF"
afirma "publicado: a linha do dono sobreviveu" grep -q 'linha do dono' "$CF"
afirma "publicado: validou e recarregou" grep -q 'systemctl reload caddy' "$STUB_LOG"
igual "publicado: situacao ativa" "ativo" "$(jq -r '.hosts["loja-ana.exemplo.org"].estado' "$SIT")"
estado "$BOM,$(app ffffffffffff ana i:abc fora.exemplo.org)"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
igual "publicado: DNS que nao aponta aguarda" "aguardando_dns" "$(jq -r '.hosts["fora.exemplo.org"].estado' "$SIT")"
afirma "publicado: diz o registro a criar" jq -e '.hosts["fora.exemplo.org"].mensagem | test("tipo A.*203.0.113.7")' "$SIT"
igual "publicado: o que aponta fica ativo" "ativo" "$(jq -r '.hosts["loja-ana.exemplo.org"].estado' "$SIT")"
estado "$BOM,$(app 999999999999 ana i:abc teste.exemplo.org)"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
nega "publicado: o dominio do painel nunca ganha segundo site" grep -q '^teste.exemplo.org' "$APPS"
estado "$BOM"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
nega "despublicado: o site sai do Caddy" grep -q '^fora.exemplo.org' "$APPS"

: >"$STUB_LOG"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
nega "sem mudanca: nao recarrega" grep -q 'systemctl reload caddy' "$STUB_LOG"
igual "sem mudanca: import uma vez so" "1" "$(grep -cxF "$IMPORT" "$CF")"

# Caddy recusa: volta tudo
cp "$APPS" "$TMP/apps-antes"
touch "$STUB_ESTADO/caddy-falha"
estado "$BOM,$(app eeeeeeeeeeee ana i:abc novo-ana.exemplo.org)"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
igual "caddy recusa: sai com 1" "1" "$?"
afirma "caddy recusa: sites voltaram" cmp -s "$APPS" "$TMP/apps-antes"
igual "caddy recusa: situacao de erro" "erro" "$(jq -r '.hosts["novo-ana.exemplo.org"].estado' "$SIT")"
rm -f "$STUB_ESTADO/caddy-falha"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
afirma "depois do conserto: entra o app novo" grep -qx 'novo-ana.exemplo.org {' "$APPS"

# agente sem "instancia" com a casa fora do ar: suspende e guarda; volta quando a casa volta
cp "$ETC/agentes.json" "$TMP/agentes-antes"; cp "$EST" "$TMP/est-antes"
mkdir -p "$TMP/casa"
printf '{"versao":1,"agentes":[{"slug":"ana","tipo":"agente","runner":"http://127.0.0.1:4300","agente_id":"ana","home_host":"%s"}]}\n' "$TMP/casa" >"$ETC/agentes.json"
estado "$(app aaaaaaaaaaaa ana "casa:$(stat -c '%u:%i' "$TMP/casa")" casa-ana.exemplo.org)"
mv "$TMP/casa" "$TMP/casa-fora"; cp "$EST" "$TMP/est-casa"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
afirma "casa fora: arquivo byte a byte" cmp -s "$EST" "$TMP/est-casa"
nega "casa fora: sem site" grep -q '^casa-ana' "$APPS"
mv "$TMP/casa-fora" "$TMP/casa"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
afirma "casa de volta: o site volta" grep -q '^casa-ana.exemplo.org' "$APPS"
cp "$TMP/agentes-antes" "$ETC/agentes.json"; cp "$TMP/est-antes" "$EST"

# "instancia" vazia vale o mesmo que ausente: os dois usam a casa, como no Web
cp "$ETC/agentes.json" "$TMP/agentes-antes"; cp "$EST" "$TMP/est-antes"
mkdir -p "$TMP/casa-v"
for campo in '"instancia":"",' ''; do
    printf '{"versao":1,"agentes":[{"slug":"ana","tipo":"agente","runner":"http://127.0.0.1:4300","agente_id":"ana",%s"home_host":"%s"}]}\n' "$campo" "$TMP/casa-v" >"$ETC/agentes.json"
    estado "$(app aaaaaaaaaaaa ana "casa:$(stat -c '%u:%i' "$TMP/casa-v")" vazia-ana.exemplo.org)"
    dgclaw app sincronizar >"$TMP/o.txt" 2>&1
    afirma "instancia ${campo:-ausente}: o site entra" grep -q '^vazia-ana.exemplo.org' "$APPS"
done

# lista de agentes com um item estragado: nada e descartado, nem na chamada silenciosa (sem set -e)
printf '{"versao":1,"agentes":[1,{"slug":"ana","tipo":"agente","runner":"http://127.0.0.1:4300","agente_id":"ana","instancia":"abc"}]}\n' >"$ETC/agentes.json"
estado "$BOM"
cp "$EST" "$TMP/est-inteiro"; cp "$APPS" "$TMP/apps-inteiro"
quieto=". '$REPO/lib/comum.sh'; . '$REPO/lib/apps-web.sh'; DG_AGENTES_JSON='$ETC/agentes.json'
agentes_ler() { cat \"\$DG_AGENTES_JSON\"; }; apps_web_pasta() { printf '%s' '$WEB'; }
carregar_env_dgclaw() { :; }; modo_proxy_existente() { return 1; }; APP_DIR='$REPO'; set -uo pipefail; app_sincronizar || exit 7"
DGCLAW_RAIZ="$DGCLAW_RAIZ" bash -c "$quieto" >"$TMP/o.txt" 2>&1
igual "mapa incompleto: a sincronizacao para" "1" "$?"
afirma "mapa incompleto: publicacoes intactas" cmp -s "$EST" "$TMP/est-inteiro"
afirma "mapa incompleto: sites intactos" cmp -s "$APPS" "$TMP/apps-inteiro"
afirma "mapa incompleto: diz o motivo" grep -q 'nao consegui ler todos os agentes' "$TMP/o.txt"
cp "$TMP/agentes-antes" "$ETC/agentes.json"; cp "$TMP/est-antes" "$EST"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1

# sem identificar a pasta de dados, o Caddy fica como esta
cp "$APPS" "$TMP/apps-antes"
semdir=". '$REPO/lib/comum.sh'; . '$REPO/lib/apps-web.sh'; colab_socket() { return 1; }; carregar_env_dgclaw() { :; }
set -uo pipefail; app_sincronizar || exit 7"
DGCLAW_RAIZ="$DGCLAW_RAIZ" bash -c "$semdir" >"$TMP/o.txt" 2>&1
igual "sem a pasta de dados: sai com 1" "1" "$?"
afirma "sem a pasta de dados: Caddy igual" cmp -s "$APPS" "$TMP/apps-antes"
afirma "sem a pasta de dados: diz que nao mexeu" grep -q 'o Caddy nao foi mudado' "$TMP/o.txt"

# a chamada de dentro de outro comando roda o proprio dgclaw, nao o do PATH, e nao espera a trava de quem chama
quieto=". '$REPO/lib/comum.sh'; . '$REPO/lib/apps-web.sh'; APP_DIR='$REPO'; app_sincronizar_quieto teste.exemplo.org; echo seguiu"
mkdir -p "$TMP/path-falso"; printf '#!/bin/sh\necho DO-PATH\n' >"$TMP/path-falso/dgclaw"; chmod +x "$TMP/path-falso/dgclaw"
mkdir -p "$DGCLAW_RAIZ/run/dgclaw-travas"
exec {minha}>"$DGCLAW_RAIZ/run/dgclaw-travas/casas.lock"; flock -x "$minha"
rm -f "$APPS"
PATH="$TMP/path-falso:$PATH" DGCLAW_RAIZ="$DGCLAW_RAIZ" timeout 40 bash -c "$quieto" >"$TMP/o.txt" 2>&1 {minha}>&-
afirma "quieto: sincronizou com a trava de quem chama" grep -q 'reverse_proxy' "$APPS"
nega "quieto: nao usa o dgclaw do PATH" grep -q 'DO-PATH' "$TMP/o.txt"
flock -u "$minha"; exec {minha}>&-
rm -f "$APPS"
ENSAIO=1 DGCLAW_RAIZ="$DGCLAW_RAIZ" bash -c "$quieto" >"$TMP/o.txt" 2>&1
nega "quieto em ensaio: nao grava" test -e "$APPS"
estado '{quebrado'
DGCLAW_RAIZ="$DGCLAW_RAIZ" bash -c "set -e; $quieto" >"$TMP/o.txt" 2>&1
afirma "quieto com falha: avisa e segue" bash -c "grep -q 'nao consegui atualizar' '$TMP/o.txt' && grep -q '^seguiu' '$TMP/o.txt'"
cp "$TMP/est-antes" "$EST"; dgclaw app sincronizar >/dev/null 2>&1

# restauracao com outra pasta de dados: o vigia passa a olhar a pasta nova
mkdir -p "$DGCLAW_RAIZ/etc/systemd/system"
printf '[Path]\nPathChanged=/velha/apps-web.json\nPathChanged=/velha/apps-web-pedido\nPathChanged=/etc/dgclaw/agentes.json\n' >"$DGCLAW_RAIZ/etc/systemd/system/dgclaw-apps.path"
: >"$STUB_LOG"
nova="$DGCLAW_RAIZ/nova"
DGCLAW_RAIZ="$DGCLAW_RAIZ" bash -c ". '$REPO/lib/comum.sh'; . '$REPO/lib/apps-web.sh'; apps_web_pasta() { printf '%s' '$nova'; }; apps_web_rearmar" >"$TMP/o.txt" 2>&1
U="$DGCLAW_RAIZ/etc/systemd/system/dgclaw-apps.path"
afirma "vigia: lista na pasta nova" grep -qx 'PathChanged=/nova/apps-web.json' "$U"
afirma "vigia: pedido na pasta nova" grep -qx 'PathChanged=/nova/apps-web-pedido' "$U"
afirma "vigia: agentes continua" grep -qx 'PathChanged=/etc/dgclaw/agentes.json' "$U"
afirma "vigia: daemon-reload e rearme" bash -c "grep -q 'systemctl daemon-reload' '$STUB_LOG' && grep -q 'systemctl restart dgclaw-apps.path' '$STUB_LOG'"
igual "restaurar e recuperar rearmam o vigia" "2" "$(grep -c '^ *apps_web_rearmar$' "$REPO/lib/backup.sh")"

# escrita do arquivo dos apps que falha nao vira sucesso na chamada silenciosa
mudar=". '$REPO/lib/comum.sh'; . '$REPO/lib/apps-web.sh'; escrever_arquivo() { cat >/dev/null; return 1; }
set -uo pipefail; apps_web_mudar '$EST' '.apps = []' || exit 7"
DGCLAW_RAIZ="$DGCLAW_RAIZ" bash -c "$mudar" >"$TMP/o.txt" 2>&1
igual "escrita que falha: a falha se propaga" "1" "$?"
nega "escrita que falha: a trava foi solta" test -d "$WEB/.apps-web.json.trava"

# escrita que falha nao pode virar "ativo"
rm -rf "${APPS%/*}"; : >"${APPS%/*}"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
igual "sem gravar o site: sai com 1" "1" "$?"
igual "sem gravar o site: situacao de erro" "erro" "$(jq -r '.hosts["novo-ana.exemplo.org"].estado' "$SIT")"
rm -f "${APPS%/*}"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
afirma "depois de gravar: o site volta" grep -qx 'novo-ana.exemplo.org {' "$APPS"

# durante uma restauracao (trava exclusiva) a sincronizacao espera
mkdir -p "$DGCLAW_RAIZ/run/dgclaw-travas"
flock -x "$DGCLAW_RAIZ/run/dgclaw-travas/casas.lock" sleep 3 &
travado=$!
sleep 0.5
inicio="$(date +%s)"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
afirma "restaurando: sincronizar esperou a trava" test $(($(date +%s) - inicio)) -ge 2
wait "$travado"

# remover com um registro invalido no arquivo: nada e gravado
cp "$EST" "$TMP/est-antes-remover"
estado "$BOM,$(app eeeeeeeeeeee ana i:abc 'sem-porta.exemplo.org' | sed 's/3000/"x"/')"
cp "$EST" "$TMP/est-ruim"
nega "remover com registro invalido: recusa" dgclaw app remover loja-ana.exemplo.org
afirma "remover com registro invalido: arquivo byte a byte" cmp -s "$EST" "$TMP/est-ruim"

# o reload falha ao tirar o ultimo app: a causa geral fica, mesmo sem endereco na lista
estado "$BOM"; dgclaw app sincronizar >/dev/null 2>&1
STUB_RELOAD_FALHA=1 dgclaw app remover loja-ana.exemplo.org >"$TMP/o.txt" 2>&1
igual "ultimo app com reload falhando: sai com 1" "1" "$?"
afirma "ultimo app com reload falhando: causa geral" jq -e '.hosts == {} and (.erro | test("nao recarregou"))' "$SIT"
dgclaw app sincronizar >/dev/null 2>&1
afirma "depois do reload: a causa sai" jq -e 'has("erro") | not' "$SIT"
cp "$TMP/est-antes-remover" "$EST"; dgclaw app sincronizar >/dev/null 2>&1

# o Caddy recusa depois do import: o Caddyfile volta, mas nao por cima de uma edicao feita no meio
cp "$CF" "$TMP/cf-com-import"
grep -vxF "$IMPORT" "$TMP/cf-com-import" >"$CF"; cp "$CF" "$TMP/cf-sem-import"
mkdir -p "$TMP/caddy-recusa"
# shellcheck disable=SC2016 # o $1 e do caddy de mentira
printf '#!/bin/sh\n[ "$1" = validate ] && exit 1\nexit 0\n' >"$TMP/caddy-recusa/caddy"; chmod +x "$TMP/caddy-recusa/caddy"
PATH="$TMP/caddy-recusa:$PATH" dgclaw app sincronizar >"$TMP/o.txt" 2>&1
igual "recusa do Caddy: sai com 1" "1" "$?"
afirma "recusa do Caddy: Caddyfile byte a byte" cmp -s "$CF" "$TMP/cf-sem-import"
# shellcheck disable=SC2016 # o $1 e do caddy de mentira
printf '#!/bin/sh\n[ "$1" = validate ] && { echo "# edicao do dono" >>"%s"; exit 1; }\nexit 0\n' "$CF" >"$TMP/caddy-recusa/caddy"
PATH="$TMP/caddy-recusa:$PATH" dgclaw app sincronizar >"$TMP/o.txt" 2>&1
igual "edicao no meio: sai com 1" "1" "$?"
afirma "edicao no meio: a linha do dono fica" grep -qx '# edicao do dono' "$CF"
nega "edicao no meio: sai a linha que a sincronizacao acrescentou" grep -qxF "$IMPORT" "$CF"
afirma "edicao no meio: o resto do Caddyfile fica como estava" cmp -s <(grep -vx '# edicao do dono' "$CF") "$TMP/cf-sem-import"
igual "edicao no meio: sem temporario" "0" "$(find "${CF%/*}" -maxdepth 1 -name 'Caddyfile.??????' | wc -l | tr -d ' ')"
# edicao entre a leitura e a troca do arquivo: nao se escreve por cima
cp "$TMP/cf-sem-import" "$CF"
# shellcheck disable=SC2016 # o $@ e do awk de mentira
printf '#!/bin/sh\necho "# edicao do dono" >>"%s"\nexec %s "$@"\n' "$CF" "$(command -v awk)" >"$TMP/caddy-recusa/awk"; chmod +x "$TMP/caddy-recusa/awk"
# shellcheck disable=SC2016 # o $1 e do caddy de mentira
printf '#!/bin/sh\n[ "$1" = validate ] && exit 1\nexit 0\n' >"$TMP/caddy-recusa/caddy"
PATH="$TMP/caddy-recusa:$PATH" dgclaw app sincronizar >"$TMP/o.txt" 2>&1
afirma "editado na hora da troca: a edicao fica" grep -qx '# edicao do dono' "$CF"
afirma "editado na hora da troca: avisa" grep -q 'foi editado durante a sincronizacao' "$TMP/o.txt"
igual "editado na hora da troca: sem temporario" "0" "$(find "${CF%/*}" -maxdepth 1 -name 'Caddyfile.??????' | wc -l | tr -d ' ')"
rm -f "$TMP/caddy-recusa/awk"
cp "$TMP/cf-com-import" "$CF"; dgclaw app sincronizar >/dev/null 2>&1

# cadastro que o Web recusa (sem runner): suspenso tambem na CLI, sem perder a publicacao
cp "$ETC/agentes.json" "$TMP/agentes-antes"; cp "$EST" "$TMP/est-antes"
for campos in '"agente_id":"ana"' '"runner":"ftp://x","agente_id":"ana"' '"runner":"http://127.0.0.1:4300"' '"runner":"http://127.0.0.1:4300","agente_id":"ana","porta_painel":"x"'; do
    printf '{"versao":1,"agentes":[{"slug":"ana","tipo":"agente","instancia":"abc",%s}]}\n' "$campos" >"$ETC/agentes.json"
    estado "$BOM"; cp "$EST" "$TMP/est-inteiro"
    dgclaw app sincronizar >"$TMP/o.txt" 2>&1
    nega "cadastro incompleto ($campos): sem site" grep -q '^loja-ana' "$APPS"
    afirma "cadastro incompleto ($campos): publicacao intacta" cmp -s "$EST" "$TMP/est-inteiro"
    dgclaw app listar >"$TMP/o.txt" 2>&1
    afirma "cadastro incompleto ($campos): listar mostra suspensa" grep -q '^loja-ana.*suspensa: cadastro do agente incompleto' "$TMP/o.txt"
    nega "cadastro incompleto ($campos): o endereco continua do app" livre loja-ana.exemplo.org
done
cp "$TMP/agentes-antes" "$ETC/agentes.json"; cp "$TMP/est-antes" "$EST"; dgclaw app sincronizar >/dev/null 2>&1

# apps-web.json apagado e o reload falha: a causa vai para a situacao geral
estado "$BOM"; dgclaw app sincronizar >/dev/null 2>&1
rm -f "$EST"
STUB_RELOAD_FALHA=1 dgclaw app sincronizar >"$TMP/o.txt" 2>&1
igual "arquivo apagado com reload falhando: sai com 1" "1" "$?"
afirma "arquivo apagado com reload falhando: causa geral" jq -e '.hosts == {} and (.erro | test("nao recarregou"))' "$SIT"
dgclaw app sincronizar >/dev/null 2>&1
afirma "arquivo apagado, reload de volta: a causa sai" jq -e 'has("erro") | not' "$SIT"
cp "$TMP/est-antes" "$EST"; dgclaw app sincronizar >/dev/null 2>&1

# listar e remover
dgclaw app listar >"$TMP/o.txt" 2>&1
afirma "listar: mostra o endereco" grep -q 'novo-ana.exemplo.org .*ana' "$TMP/o.txt"
dgclaw app remover novo-ana.exemplo.org >"$TMP/o.txt" 2>&1
igual "remover: sai com 0" "0" "$?"
nega "remover: saiu dos apps" jq -e '.apps[] | select(.host == "novo-ana.exemplo.org")' "$EST"
nega "remover: o site sai do Caddy" grep -q '^novo-ana.exemplo.org' "$APPS"
nega "remover: endereco desconhecido" dgclaw app remover nada.exemplo.org
nega "remover: endereco invalido" dgclaw app remover 'x; rm'

# lista de agentes ilegivel: nada vira orfao
estado "$BOM"
printf '{quebrado' >"$ETC/agentes.json"
nega "sem a lista de agentes: recusa" dgclaw app sincronizar
afirma "sem a lista de agentes: app continua" jq -e '.apps | length == 1' "$EST"
printf '{"versao":1,"agentes":[{"slug":"ana","tipo":"agente","runner":"http://127.0.0.1:4300","agente_id":"ana","instancia":"abc"}]}\n' >"$ETC/agentes.json"

# tunel: so no loopback, certificado interno
printf 'DGCLAW_DOMINIO=teste.exemplo.org\nDGCLAW_ATRAS_DE_TUNEL=1\n' >"$ETC/dgclaw.env"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
afirma "tunel: bind no loopback" grep -q 'bind 127.0.0.1' "$APPS"
afirma "tunel: IP real do visitante" grep -q 'Cf-Connecting-IP' "$APPS"

# proxy que ja existia: nao toca no Caddy, so explica
printf 'DGCLAW_DOMINIO=teste.exemplo.org\nDGCLAW_PROXY_EXISTENTE=1\n' >"$ETC/dgclaw.env"
cp "$CF" "$TMP/cf-antes"; cp "$APPS" "$TMP/apps-antes"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
igual "proxy: sai com 0" "0" "$?"
afirma "proxy: nao mexeu no Caddy" bash -c "cmp -s '$CF' '$TMP/cf-antes' && cmp -s '$APPS' '$TMP/apps-antes'"
afirma "proxy: traz o trecho do nginx" jq -e '.hosts["loja-ana.exemplo.org"] | .estado == "proxy_externo" and (.mensagem | test("server_name loja-ana.exemplo.org;"))' "$SIT"
afirma "proxy: arquivo proprio por endereco e 1 GB" jq -e '.hosts["loja-ana.exemplo.org"].mensagem | test("sites-enabled/dgclaw-app-loja-ana.exemplo.org") and test("proxy_pass http://unix:/run/dgclaw-apps/apps.sock:;") and test("Docker") and test("proxy_set_header X-Forwarded-Host") and test("client_max_body_size 1g;") and test("proxy_cache off;") and test("proxy_request_buffering off;")' "$SIT"
afirma "proxy: entrada fora do log de acesso" jq -e '.hosts["loja-ana.exemplo.org"].mensagem | test("location = /__dgclaw/entrar \\{\\s+access_log off;")' "$SIT"
# O site do instalador, com ou sem a linha dos apps, continua sendo reconhecido como dele.
reconhece() {
    DGCLAW_RAIZ="$DGCLAW_RAIZ" bash -c ". '$REPO/lib/comum.sh'; $1" >/dev/null 2>&1
}
printf 'DGCLAW_DOMINIO=teste.exemplo.org\n' >"$ETC/dgclaw.env"
afirma "instalador: site com a linha dos apps e dele" reconhece "bloco_caddy p.exemplo.org publico 8300 1 >'$TMP/a'; caddy_site_e_gerado '$TMP/a'"
afirma "instalador: site antigo (sem a linha) e dele" reconhece "bloco_caddy p.exemplo.org publico 8300 >'$TMP/b'; caddy_site_e_gerado '$TMP/b'"
nega "instalador: linha do dono continua sendo personalizacao" reconhece "{ bloco_caddy p.exemplo.org publico 8300 1; echo 'outro.exemplo.org { }'; } >'$TMP/c'; caddy_site_e_gerado '$TMP/c'"

: >"$STUB_LOG"
rm -rf "$DGCLAW_RAIZ/etc/caddy/dgclaw-apps"
rm -f "$EST"
printf '# DG Claw: antigo\nteste.exemplo.org {\n\treverse_proxy 127.0.0.1:8300\n}\n' >"$CF"
echo 203.0.113.7 >"$STUB_ESTADO/dns-novo.exemplo.org"
estado "$(app aaaaaaaaaaaa ana i:abc novo.exemplo.org)"
dgclaw app sincronizar >/dev/null 2>&1
dgclaw dominio trocar novo.exemplo.org >"$TMP/o.txt" 2>&1
igual "dominio para o nome de um app: recusa" "1" "$?"
afirma "dominio para o nome de um app: diz o motivo" grep -q 'e de um app publicado' "$TMP/o.txt"
afirma "dominio para o nome de um app: nada muda" grep -qx 'DGCLAW_DOMINIO=teste.exemplo.org' "$ETC/dgclaw.env"
printf 'DGCLAW_DOMINIO=teste.exemplo.org\nDGCLAW_PROXY_EXISTENTE=1\n' >"$ETC/dgclaw.env"
nega "proxy: dominio para o nome de um app tambem e recusado" dgclaw dominio trocar novo.exemplo.org
dgclaw dominio trocar painel2.exemplo.org >"$TMP/o.txt" 2>&1
igual "proxy: troca para um nome livre" "0" "$?"
printf 'DGCLAW_DOMINIO=teste.exemplo.org\n' >"$ETC/dgclaw.env"

# a situacao de muitos enderecos nao cabe num argumento de comando
estado "$(for i in $(seq 1 60); do app "$(printf '%012d' "$i")" ana i:abc "h$i.exemplo.org"; echo; done | paste -sd,)"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
igual "muitos apps: todos na situacao" "60" "$(jq '.hosts | length' "$SIT")"
rm -f "$EST"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
nega "sem apps-web.json: nenhum site sobra" grep -q '{' "$APPS"

# morreu entre a gravacao e o reload: a marca faz recarregar
estado "$(app aaaaaaaaaaaa ana i:abc novo.exemplo.org)"
dgclaw app sincronizar >/dev/null 2>&1
: >"${APPS%/*}/.pendente"; : >"$STUB_LOG"
dgclaw app sincronizar >/dev/null 2>&1
afirma "pendente: recarrega mesmo sem mudanca" grep -q 'systemctl reload caddy' "$STUB_LOG"
echo inactive >"$STUB_ESTADO/svc-caddy"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
igual "caddy parado sem mudanca: sai com 1" "1" "$?"
igual "caddy parado sem mudanca: situacao de erro" "erro" "$(jq -r '.hosts["novo.exemplo.org"].estado' "$SIT")"
echo active >"$STUB_ESTADO/svc-caddy"
dgclaw app sincronizar >/dev/null 2>&1

# trava velha que nao sai: o prazo vale para quem escreve (so o remover; sincronizar nao usa a trava)
mkdir -p "$WEB/.apps-web.json.trava/dentro"; touch -d '2020-01-01' "$WEB/.apps-web.json.trava"
DGCLAW_TRAVA_ESPERA_S=1 timeout 20 "$CLI" app remover novo.exemplo.org >"$TMP/o.txt" 2>&1
igual "trava presa: falha no prazo" "1" "$?"
rmdir "$WEB/.apps-web.json.trava/dentro" "$WEB/.apps-web.json.trava"

igual "pasta dos apps: a mesma da CLI" "$WEB" "$(dgclaw app pasta)"

# voltar para uma versao sem apps: tira so o que o DG Claw criou, sem parar a volta.
printf 'outro.exemplo.org {\n}\n' >>"$CF"
desfazer=". '$REPO/lib/apps-web.sh'; APP_DIR='$REPO'; apps_web_desfazer"
chmod 640 "$CF"; cp -p "$CF" "$TMP/cf-antes"
mkdir -p "$TMP/awk-ruim"; printf '#!/bin/sh\nexit 1\n' >"$TMP/awk-ruim/awk"; chmod +x "$TMP/awk-ruim/awk"
PATH="$TMP/awk-ruim:$PATH" reconhece "$desfazer"
igual "voltar com leitura falhando: segue" "0" "$?"
afirma "voltar com leitura falhando: Caddyfile intacto" cmp -s "$CF" "$TMP/cf-antes"
igual "voltar com leitura falhando: sem temporario" "1" "$(find "${CF%/*}" -maxdepth 1 -name 'Caddyfile*' | wc -l | tr -d ' ')"
STUB_RELOAD_FALHA=1 reconhece "$desfazer"
igual "voltar com reload falhando: segue" "0" "$?"
igual "voltar: a linha dos apps saiu" "0" "$(grep -cxF "$IMPORT" "$CF")"
nega "voltar: o apps.caddy saiu" test -e "$APPS"
afirma "voltar: a sincronizacao do boot e desligada" grep -q 'systemctl disable dgclaw-apps.service' "$STUB_LOG"
afirma "voltar: a linha do dono ficou" grep -qx 'outro.exemplo.org {' "$CF"
igual "voltar: modo do Caddyfile preservado" "640" "$(stat -c %a "$CF")"
afirma "voltar: a lista de publicacoes fica" test -f "$EST"

# a volta nao trocou o codigo: as duas unidades voltam como estavam e os sites sao refeitos
printf '{"versao":1,"apps":[%s]}\n' "$BOM" >"$EST"; dgclaw app sincronizar >/dev/null 2>&1
religar=". '$REPO/lib/apps-web.sh'; APP_DIR='$REPO'; apps_web_desfazer; : >'$STUB_LOG'; apps_web_religar"
echo active >"$STUB_ESTADO/svc-dgclaw-apps.path"
reconhece "$religar"
afirma "religar: servico ligado" grep -qx 'systemctl enable dgclaw-apps.service' "$STUB_LOG"
afirma "religar: vigia ligado" grep -qx 'systemctl enable dgclaw-apps.path' "$STUB_LOG"
afirma "religar: vigia iniciado" grep -qx 'systemctl start dgclaw-apps.path' "$STUB_LOG"
afirma "religar: os sites voltam" grep -q 'reverse_proxy' "$APPS"
: >"$STUB_ESTADO/desligada-dgclaw-apps.path"; : >"$STUB_ESTADO/desligada-dgclaw-apps.service"; rm -f "$STUB_ESTADO/svc-dgclaw-apps.path"
reconhece "$religar"
nega "religar o que estava desligado: nada e ligado" grep -qE 'systemctl (enable|start) ' "$STUB_LOG"
rm -f "$STUB_ESTADO"/desligada-dgclaw-apps.*

# install.sh --dominio tambem recusa o endereco de um app publicado.
printf '{"versao":1,"apps":[{"host":"usado.exemplo.org","agente":"ana","instancia":"i:abc"}]}\n' >"$WEB/apps-web.json"
barra() {
    DGCLAW_RAIZ="$DGCLAW_RAIZ" bash -c ". '$REPO/lib/comum.sh'; $(sed -n '/^dominio_fora_dos_apps()/,/^}/p' "$REPO/install.sh"); SCRIPT_DIR='$REPO'; DG_LIB='$LIB'; dominio_fora_dos_apps $1" >/dev/null 2>&1
}
nega "install --dominio: recusa endereco de app" barra Usado.exemplo.org
afirma "install --dominio: aceita endereco novo" barra novo-painel.exemplo.org

# instalar de novo sincroniza mesmo sem apps-web.json: a pasta de dados pode ter mudado e sobrado site
mkdir -p "$TMP/falso/bin"
printf '#!/bin/sh\necho "$*" >>"%s"\n' "$TMP/chamadas" >"$TMP/falso/bin/dgclaw"; chmod +x "$TMP/falso/bin/dgclaw"
bash -c "set -eu; $(sed -n '/^configurar_apps_web()/,/^}/p' "$REPO/install.sh")
criar_pasta() { :; }; escrever_arquivo() { cat >/dev/null; }; ligar_unidade() { :; }; aviso() { :; }; executar() { :; }
R='$TMP/vazio'; ENSAIO=0; PROXY_EXISTENTE=0; CADDY_PASTA_APPS=/c; DG_APP='$TMP/falso'; DG_BIN=/b; DG_ETC=/e; DG_LIB=/l; DG_UNITS=/u
configurar_apps_web" >/dev/null 2>&1
afirma "instalador: sincroniza sem apps-web.json" grep -qx 'app sincronizar' "$TMP/chamadas"

fim

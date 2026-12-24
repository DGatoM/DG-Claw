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
HIST="$WEB/apps-web-hosts.json"
IMPORT='import /etc/caddy/dgclaw-apps/*.caddy'
mkdir -p "$DGCLAW_RAIZ/etc/caddy" "$WEB"
printf 'loja.exemplo.com {\n\trespond "linha do dono"\n}\nimport conf.d/*\n' >"$CF"
printf '{"versao":1,"agentes":[{"slug":"ana","tipo":"agente","instancia":"abc"},{"slug":"admin","tipo":"admin","instancia":"adm"}]}\n' >"$ETC/agentes.json"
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
historico() {
    printf '%s\n' "$@" | jq -R '{host: ., agente: "ana", key: "loja"}' | jq -s '{versao: 1, hosts: .}' >"$HIST"
}
app() { printf '{"id":"%s","agente":"%s","instancia":"%s","key":"loja","porta":3000,"nome":"Loja","host":"%s"}' "$1" "$2" "$3" "$4"; }
BOM="$(app aaaaaaaaaaaa ana i:abc loja-ana.exemplo.org)"
VELHO="$(app bbbbbbbbbbbb ana i:outra antigo.exemplo.org)"
SEM="$(app cccccccccccc sumiu i:abc sumiu.exemplo.org)"
RUIM="$(app dddddddddddd ana i:abc 'x.exemplo.org {\nrespond 1\n}')"
estado "$BOM,$VELHO,$SEM,$RUIM"
historico teste.exemplo.org fora.exemplo.org
echo 203.0.113.7 >"$STUB_ESTADO/dns-loja-ana.exemplo.org"

dgclaw app sincronizar >"$TMP/o.txt" 2>&1
igual "publicado: sai com 0" "0" "$?"
afirma "publicado: site do app" grep -qx 'loja-ana.exemplo.org {' "$APPS"
afirma "publicado: aponta para o Web" grep -q 'reverse_proxy 127.0.0.1:8300' "$APPS"
afirma "publicado: agente recriado continua com endereco (despublicado)" grep -qx 'antigo.exemplo.org {' "$APPS"
afirma "publicado: endereco aposentado continua no Caddy" grep -qx 'fora.exemplo.org {' "$APPS"
nega "publicado: o dominio do painel nunca ganha segundo site" grep -q '^teste.exemplo.org' "$APPS"
nega "publicado: nome invalido nao entra no Caddy" grep -q 'respond' "$APPS"
igual "publicado: os orfaos sairam dos apps" "loja-ana.exemplo.org" "$(jq -r '[.apps[].host] | map(select(test("\n|\\{") | not)) | join(",")' "$EST")"
afirma "publicado: os orfaos ficam no historico" jq -e '[.hosts[].host] | (index("antigo.exemplo.org") != null and index("sumiu.exemplo.org") != null)' "$HIST"
nega "publicado: nome invalido nao entra no historico" grep -q 'respond' "$HIST"
igual "publicado: historico com modo 600" "600" "$(stat -c %a "$HIST")"
igual "publicado: estado com modo 600" "600" "$(stat -c %a "$EST")"
afirma "publicado: import no fim do Caddyfile" grep -qxF "$IMPORT" "$CF"
afirma "publicado: a linha do dono sobreviveu" grep -q 'linha do dono' "$CF"
afirma "publicado: validou e recarregou" grep -q 'systemctl reload caddy' "$STUB_LOG"
igual "publicado: situacao ativa" "ativo" "$(jq -r '.hosts["loja-ana.exemplo.org"].estado' "$SIT")"
igual "publicado: DNS que nao aponta aguarda" "aguardando_dns" "$(jq -r '.hosts["fora.exemplo.org"].estado' "$SIT")"
afirma "publicado: diz o registro a criar" jq -e '.hosts["fora.exemplo.org"].mensagem | test("tipo A.*203.0.113.7")' "$SIT"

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

# listar e remover
dgclaw app listar >"$TMP/o.txt" 2>&1
afirma "listar: mostra o endereco" grep -q 'novo-ana.exemplo.org .*ana' "$TMP/o.txt"
dgclaw app remover novo-ana.exemplo.org >"$TMP/o.txt" 2>&1
igual "remover: sai com 0" "0" "$?"
nega "remover: saiu dos apps" jq -e '.apps[] | select(.host == "novo-ana.exemplo.org")' "$EST"
afirma "remover: continua no historico" jq -e 'any(.hosts[]; .host == "novo-ana.exemplo.org")' "$HIST"
nega "remover: endereco desconhecido" dgclaw app remover nada.exemplo.org
nega "remover: endereco invalido" dgclaw app remover 'x; rm'

# lista de agentes ilegivel: nada vira orfao
estado "$BOM"
printf '{quebrado' >"$ETC/agentes.json"
nega "sem a lista de agentes: recusa" dgclaw app sincronizar
afirma "sem a lista de agentes: app continua" jq -e '.apps | length == 1' "$EST"
printf '{"versao":1,"agentes":[{"slug":"ana","tipo":"agente","instancia":"abc"}]}\n' >"$ETC/agentes.json"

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
afirma "proxy: arquivo proprio por endereco e 1 GB" jq -e '.hosts["loja-ana.exemplo.org"].mensagem | test("sites-enabled/dgclaw-app-loja-ana.exemplo.org") and test("client_max_body_size 1g;") and test("proxy_cache off;")' "$SIT"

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
afirma "dominio para o nome de um app: diz o motivo" grep -q 'ja foi usado por um app' "$TMP/o.txt"
afirma "dominio para o nome de um app: nada muda" grep -qx 'DGCLAW_DOMINIO=teste.exemplo.org' "$ETC/dgclaw.env"
rm -f "$EST" "$SIT"
printf 'DGCLAW_DOMINIO=teste.exemplo.org\nDGCLAW_PROXY_EXISTENTE=1\n' >"$ETC/dgclaw.env"
nega "proxy: dominio para endereco so do historico tambem e recusado" dgclaw dominio trocar novo.exemplo.org
dgclaw dominio trocar painel2.exemplo.org >"$TMP/o.txt" 2>&1
igual "proxy: troca para um nome livre" "0" "$?"
afirma "troca de dominio: o antigo e o novo ficam reservados" jq -e '.dominios | index("teste.exemplo.org") != null and index("painel2.exemplo.org") != null' "$WEB/apps-web-dominios.json"
nega "troca de dominio: os nomes reservados nao viram despublicados" grep -q 'painel2.exemplo.org' "$HIST"
printf 'DGCLAW_DOMINIO=teste.exemplo.org\n' >"$ETC/dgclaw.env"

# sem o apps-web.json, o historico mantem os sites, sem corte
# shellcheck disable=SC2046 # um endereco por argumento
historico $(seq -f 'h%g.exemplo.org' 1 230)
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
igual "sem apps-web.json: os 230 sites continuam" "230" "$(grep -c '^h[0-9]*\.exemplo\.org {' "$APPS")"
afirma "nenhuma pendencia depois do reload" test ! -e "${APPS%/*}/.pendente"

# historico sumido: reconstrui da situacao e da lista
rm -f "$HIST"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
afirma "historico sumido: volta com os enderecos da situacao" jq -e 'any(.hosts[]; .host == "h230.exemplo.org")' "$HIST"

# historico ilegivel: a situacao segura os sites
printf '{quebrado' >"$HIST"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
afirma "historico ilegivel: os sites continuam" grep -qx 'h230.exemplo.org {' "$APPS"
nega "historico ilegivel: trocar o dominio e recusado" dgclaw dominio trocar qualquer.exemplo.org
historico h1.exemplo.org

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

# trava velha que nao sai: o prazo vale
mkdir -p "$WEB/.apps-web.json.trava/dentro"; touch -d '2020-01-01' "$WEB/.apps-web.json.trava"
DGCLAW_TRAVA_ESPERA_S=1 timeout 20 "$CLI" app sincronizar >"$TMP/o.txt" 2>&1
igual "trava presa: falha no prazo" "1" "$?"
rmdir "$WEB/.apps-web.json.trava/dentro" "$WEB/.apps-web.json.trava"

igual "pasta dos apps: a mesma da CLI" "$WEB" "$(dgclaw app pasta)"

# voltar para uma versao sem apps: tira so o que o DG Claw criou.
printf 'outro.exemplo.org {\n}\n' >>"$CF"
desfazer=". '$REPO/lib/apps-web.sh'; APP_DIR='$REPO'; apps_web_desfazer"
cp "$CF" "$TMP/cf-antes"; cp "$APPS" "$TMP/apps-antes"
STUB_RELOAD_FALHA=1 reconhece "$desfazer"
igual "voltar com reload falhando: para" "1" "$?"
afirma "voltar com reload falhando: nada mudou" bash -c "cmp -s '$CF' '$TMP/cf-antes' && cmp -s '$APPS' '$TMP/apps-antes'"
reconhece "$desfazer"
igual "voltar: a linha dos apps saiu" "0" "$(grep -cxF "$IMPORT" "$CF")"
nega "voltar: o apps.caddy saiu" test -e "$APPS"
afirma "voltar: a linha do dono ficou" grep -qx 'outro.exemplo.org {' "$CF"
afirma "voltar: a lista de publicacoes fica" test -f "$EST"

# proxy que ja existia: a volta para e lista os sites; a volta automatica fica na versao nova
printf 'DGCLAW_DOMINIO=teste.exemplo.org\nDGCLAW_PROXY_EXISTENTE=1\n' >"$ETC/dgclaw.env"
cat >"$TMP/volta.sh" <<FIM
set -euo pipefail
APP_DIR='$REPO'
. '$REPO/lib/comum.sh'
. '$REPO/lib/colaborador.sh'
. '$REPO/lib/backup.sh'
. '$REPO/lib/apps-web.sh'
. '$REPO/lib/atualizar.sh'
_git() { return 1; }
_env_de() { echo 0000000000000000000000000000000000000000; }
depois_de_atualizar() { echo "depois: \$1"; }
atualizar_voltar() { echo VOLTOU; }
ATU_BACKUP=/bk
atualizar_voltar_sozinho "teste" 0
FIM
reconhece "true"
DGCLAW_RAIZ="$DGCLAW_RAIZ" bash "$TMP/volta.sh" >"$TMP/o.txt" 2>&1
nega "volta automatica com proxy: nao volta" grep -q VOLTOU "$TMP/o.txt"
afirma "volta automatica com proxy: lista o site e diz a saida" bash -c "grep -q 'novo.exemplo.org' '$TMP/o.txt' && grep -q -- '--mesmo-assim' '$TMP/o.txt'"
printf 'DGCLAW_DOMINIO=teste.exemplo.org\n' >"$ETC/dgclaw.env"
DGCLAW_RAIZ="$DGCLAW_RAIZ" bash "$TMP/volta.sh" >"$TMP/o.txt" 2>&1
afirma "volta automatica sem proxy: volta" grep -q VOLTOU "$TMP/o.txt"

# install.sh --dominio tambem recusa endereco que ja foi de app.
printf '{"versao":1,"hosts":[{"host":"usado.exemplo.org"}]}\n' >"$WEB/apps-web-hosts.json"
barra() {
    DGCLAW_RAIZ="$DGCLAW_RAIZ" bash -c ". '$REPO/lib/comum.sh'; $(sed -n '/^dominio_fora_dos_apps()/,/^}/p' "$REPO/install.sh"); DG_LIB='$LIB'; DG_ETC='$ETC'; dominio_fora_dos_apps $1" >/dev/null 2>&1
}
nega "install --dominio: recusa endereco de app" barra Usado.exemplo.org
afirma "install --dominio: aceita endereco novo" barra novo-painel.exemplo.org

fim

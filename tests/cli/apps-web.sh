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
printf '{"versao":1,"agentes":[{"slug":"ana","tipo":"agente","instancia":"abc"},{"slug":"admin","tipo":"admin","instancia":"adm"}]}\n' >"$ETC/agentes.json"
echo active >"$STUB_ESTADO/svc-caddy"

# sem nada publicado nao toca no Caddy
cp "$CF" "$TMP/cf-antes"
dgclaw app sincronizar >"$TMP/o.txt" 2>&1
igual "sem apps: sai com 0" "0" "$?"
afirma "sem apps: Caddyfile igual" cmp -s "$CF" "$TMP/cf-antes"
nega "sem apps: nao cria o apps.caddy" test -e "$APPS"

estado() {
    printf '{"versao":1,"apps":[%s],"aposentados":[%s]}\n' "$1" "${2:-}" >"$EST"
}
app() { printf '{"id":"%s","agente":"%s","instancia":"%s","key":"loja","porta":3000,"nome":"Loja","host":"%s"}' "$1" "$2" "$3" "$4"; }
BOM="$(app aaaaaaaaaaaa ana i:abc loja-ana.exemplo.org)"
VELHO="$(app bbbbbbbbbbbb ana i:outra antigo.exemplo.org)"
SEM="$(app cccccccccccc sumiu i:abc sumiu.exemplo.org)"
RUIM="$(app dddddddddddd ana i:abc 'x.exemplo.org {\nrespond 1\n}')"
estado "$BOM,$VELHO,$SEM,$RUIM" '"teste.exemplo.org","fora.exemplo.org"'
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
afirma "publicado: os orfaos viraram despublicados" jq -e '.aposentados | (index("antigo.exemplo.org") != null and index("sumiu.exemplo.org") != null)' "$EST"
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
afirma "remover: virou despublicado" jq -e '.aposentados | index("novo-ana.exemplo.org") != null' "$EST"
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
igual "dominio para o nome de um app: sai com 0" "0" "$?"
nega "dominio para o nome de um app: o app perde o site" grep -q '^novo.exemplo.org' "$APPS"
igual "dominio novo: o Caddyfile tem a linha dos apps" "1" "$(grep -cxF "$IMPORT" "$CF")"

# voltar para uma versao sem apps: tira so o que o DG Claw criou.
printf 'outro.exemplo.org {\n}\n' >>"$CF"
reconhece ". '$REPO/lib/apps-web.sh'; apps_web_desfazer"
igual "voltar: a linha dos apps saiu" "0" "$(grep -cxF "$IMPORT" "$CF")"
nega "voltar: o apps.caddy saiu" test -e "$APPS"
afirma "voltar: a linha do dono ficou" grep -qx 'outro.exemplo.org {' "$CF"
afirma "voltar: a lista de publicacoes fica" test -f "$EST"

fim

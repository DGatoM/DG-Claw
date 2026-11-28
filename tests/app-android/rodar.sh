#!/usr/bin/env bash
# scripts/app-android/gerar-apk.sh: valida as entradas (dominio, pacote, nome, pasta), le o dominio do dgclaw.env
# sem executar nada dele, gera o twa-manifest.json com os campos certos e fecha o fluxo de compilacao e de
# assetlinks. Sem rede e sem baixar nada: as ferramentas ja vem plantadas na pasta de trabalho e curl, npm,
# keytool, java, sdkmanager e bubblewrap sao falsos.
# Uso: bash tests/app-android/rodar.sh
# shellcheck disable=SC2015,SC2016
set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$REPO/scripts/app-android/gerar-apk.sh"
ruins=0
ok()  { printf '  ok     %s\n' "$1"; }
mal() { printf '  FALHOU %s\n' "$1"; ruins=$((ruins + 1)); }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
STUBS="$TMP/stubs"; CASA="$TMP/casa"
mkdir -p "$STUBS" "$CASA"

# curl falso: so atende o manifest do site. CURL_MODO=ok|falha|corruim.
cat >"$STUBS/curl" <<'STUB'
#!/usr/bin/env bash
case "${CURL_MODO:-ok}" in
    ok) printf '{"theme_color":"#112233","background_color":"#FFEEDD"}' ;;
    corruim) printf '{"theme_color":"red;}","background_color":"url(x)"}' ;;
    *) echo "curl: (22) The requested URL returned error: 403" >&2; exit 22 ;;
esac
STUB
# npm falso: o teste nao pode instalar nada; se o script chamar, o registro acusa.
cat >"$STUBS/npm" <<'STUB'
#!/usr/bin/env bash
echo "npm chamado: $*" >>"${STUB_LOG:?}"
exit 1
STUB
chmod +x "$STUBS"/*

# Planta as ferramentas na pasta de trabalho para o script nao baixar nada.
semear() {
    local f="$1/ferramentas"
    mkdir -p "$f/jdk-17.0.13+11/bin" "$f/android-sdk/bin" "$f/android-sdk/cmdline-tools/23.0/bin" \
        "$f/android-sdk/platform-tools" "$f/android-sdk/platforms/android-36" "$f/android-sdk/build-tools/36.1.0" \
        "$f/bubblewrap/node_modules/.bin"
    printf '#!/usr/bin/env bash\nexit 0\n' >"$f/jdk-17.0.13+11/bin/java"
    printf '#!/usr/bin/env bash\nexit 0\n' >"$f/android-sdk/bin/sdkmanager"
    printf '#!/usr/bin/env bash\nexit 0\n' >"$f/android-sdk/cmdline-tools/23.0/bin/sdkmanager"
    cat >"$f/jdk-17.0.13+11/bin/keytool" <<'STUB'
#!/usr/bin/env bash
echo "keytool: $*" >>"${STUB_LOG:?}"
case " $* " in
    *" -genkeypair "*)
        while [ $# -gt 0 ]; do [ "$1" = "-keystore" ] && { printf 'keystore falso\n' >"$2"; break; }; shift; done ;;
    *" -list "*)
        echo "Certificate fingerprints:"
        echo "	 SHA1: 00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33"
        echo "	 SHA256: 0A:1B:2C:3D:4E:5F:60:71:82:93:A4:B5:C6:D7:E8:F9:0A:1B:2C:3D:4E:5F:60:71:82:93:A4:B5:C6:D7:E8:F9" ;;
esac
STUB
    cat >"$f/bubblewrap/node_modules/.bin/bubblewrap" <<'STUB'
#!/usr/bin/env bash
cmd=""
for a in "$@"; do case "$a" in --*) ;; *) cmd="$a"; break ;; esac; done
{ echo "bubblewrap $cmd: $*"; echo "  HOME=$HOME GRADLE_USER_HOME=${GRADLE_USER_HOME:-} JAVA_HOME=${JAVA_HOME:-} cwd=$PWD"; } >>"${STUB_LOG:?}"
if [ "$cmd" = build ]; then
    echo "  senha-ok=$([ -n "${BUBBLEWRAP_KEYSTORE_PASSWORD:-}" ] && [ "${BUBBLEWRAP_KEYSTORE_PASSWORD:-}" = "${BUBBLEWRAP_KEY_PASSWORD:-x}" ] && echo sim || echo nao)" >>"${STUB_LOG:?}"
    echo "  senha-bytes=$(printf %s "${BUBBLEWRAP_KEYSTORE_PASSWORD:-}" | wc -c)" >>"${STUB_LOG:?}"
    echo apk >app-release-signed.apk; echo aab >app-release-bundle.aab
fi
exit 0
STUB
    chmod +x "$f/jdk-17.0.13+11/bin/"* "$f/android-sdk/bin/sdkmanager" "$f/android-sdk/cmdline-tools/23.0/bin/sdkmanager" "$f/bubblewrap/node_modules/.bin/bubblewrap"
}

# roda <pasta-de-saida-da-saida> <args...>: guarda stdout+stderr em $SAIDA e o codigo em $RC.
roda() {
    SAIDA="$TMP/saida.txt"
    : >"$STUB_LOG"
    HOME="$CASA" PATH="$STUBS:$PATH" STUB_LOG="$STUB_LOG" bash "$SCRIPT" "$@" >"$SAIDA" 2>&1
    RC=$?
}
STUB_LOG="$TMP/stub.log"
json() { node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); let v=j; for (const k of process.argv[2].split(".")) v=v[k]; process.stdout.write(typeof v==="string"?v:JSON.stringify(v))' "$1" "$2"; }

echo "dominio: o que nao e hostname e recusado antes de tocar em qualquer pasta"
i=0
for d in 'a..b' 'x.com/evil' 'x.com:8080' '$(id).com' 'X.com' '-a.com' 'a-.com' 'com' 'a.com.' 'a b.com' 'x.com;ls' "$(printf 'a%.0s' $(seq 1 64)).com"; do
    i=$((i + 1)); P="$TMP/inv$i"
    roda --dominio "$d" --pasta "$P"
    if [ "$RC" -ne 0 ] && grep -q 'dominio invalido' "$SAIDA" && [ ! -e "$P" ]; then ok "recusou '$d'"; else mal "'$d' (codigo $RC): $(head -c 200 "$SAIDA")"; fi
done
DGCLAW_ENV_ARQUIVO="$TMP/nao-existe.env" roda --pasta "$TMP/semdominio"
{ [ "$RC" -ne 0 ] && grep -q 'faltou o dominio' "$SAIDA"; } && ok "sem dominio e sem dgclaw.env: pede o --dominio" || mal "sem dominio: $RC $(head -c 200 "$SAIDA")"

echo "pacote, nome, versao e pasta"
roda --dominio claw.exemplo.com.br --pacote '1a.b' --pasta "$TMP/p-pac"
{ [ "$RC" -ne 0 ] && grep -q 'id do app invalido' "$SAIDA"; } && ok "pacote invalido recusado" || mal "pacote invalido: $RC"
roda --dominio claw.exemplo.com.br --nome 'Meu "App"' --pasta "$TMP/p-nome"
{ [ "$RC" -ne 0 ] && grep -q 'nome invalido' "$SAIDA" && [ ! -e "$TMP/p-nome" ]; } && ok "--nome com aspas duplas recusado" || mal "nome com aspas: $RC"
roda --dominio claw.exemplo.com.br --nome "Meu 'App'" --pasta "$TMP/p-nome"
[ "$RC" -ne 0 ] && ok "--nome com aspa simples recusado" || mal "nome com aspa simples aceito"
roda --dominio claw.exemplo.com.br --nome 'Meu\App' --pasta "$TMP/p-nome"
[ "$RC" -ne 0 ] && ok "--nome com barra invertida recusado" || mal "nome com barra aceito"
roda --dominio claw.exemplo.com.br --nome "$(printf 'n%.0s' $(seq 1 31))" --pasta "$TMP/p-nome"
[ "$RC" -ne 0 ] && ok "--nome com 31 caracteres recusado" || mal "nome longo aceito"
roda --dominio claw.exemplo.com.br --versao 0 --pasta "$TMP/p-ver"
{ [ "$RC" -ne 0 ] && grep -q 'versao invalida' "$SAIDA"; } && ok "--versao 0 recusada" || mal "versao 0: $RC"
roda --dominio claw.exemplo.com.br --pasta "$REPO/saida-do-teste-app-android"
{ [ "$RC" -ne 0 ] && grep -q 'dentro do repositorio' "$SAIDA" && [ ! -e "$REPO/saida-do-teste-app-android" ]; } && ok "pasta dentro do repositorio recusada" || mal "pasta no repo: $RC $(head -c 200 "$SAIDA")"
if [ "$(id -u)" != 0 ]; then
    roda --dominio claw.exemplo.com.br --gravar-assetlinks --pasta "$TMP/p-root"
    { [ "$RC" -ne 0 ] && grep -q 'precisa de root' "$SAIDA"; } && ok "--gravar-assetlinks sem root recusado" || mal "gravar sem root: $RC"
else
    ok "(rodando como root: o teste de --gravar-assetlinks sem root foi pulado)"
fi

echo "projeto: pacote derivado e campos do twa-manifest.json"
P="$TMP/p1"; semear "$P"
CURL_MODO=ok roda --dominio claw.exemplo.com.br --pasta "$P" --so-projeto
M="$P/projeto/twa-manifest.json"
[ "$RC" -eq 0 ] && [ -f "$M" ] && ok "--so-projeto gera o twa-manifest.json" || mal "so-projeto: $RC $(head -c 300 "$SAIDA")"
[ "$(json "$M" packageId)" = "br.com.exemplo.claw.twa" ] && ok "pacote derivado: br.com.exemplo.claw.twa" || mal "packageId: $(json "$M" packageId)"
for par in 'host=claw.exemplo.com.br' 'name=DG Claw' 'launcherName=DG Claw' 'display=standalone' 'orientation=default' 'startUrl=/' \
    'iconUrl=https://claw.exemplo.com.br/icons/icon-512.png' 'maskableIconUrl=https://claw.exemplo.com.br/icons/icon-512-maskable.png' \
    'webManifestUrl=https://claw.exemplo.com.br/manifest.webmanifest' 'fullScopeUrl=https://claw.exemplo.com.br/' \
    'enableNotifications=true' 'fallbackType=customtabs' 'themeColor=#112233' 'backgroundColor=#FFEEDD' 'appVersionCode=1' 'appVersion=1' \
    'minSdkVersion=24' 'generatorApp=bubblewrap-cli' 'shortcuts=[]' 'signingKey.alias=dgclaw' "signingKey.path=$P/chave/dgclaw-app.keystore"; do
    [ "$(json "$M" "${par%%=*}")" = "${par#*=}" ] && ok "${par%%=*} = ${par#*=}" || mal "${par%%=*}: esperava '${par#*=}', veio '$(json "$M" "${par%%=*}")'"
done
grep -q '^bubblewrap update: .*--skipVersionUpgrade' "$STUB_LOG" && ok "chamou 'bubblewrap update --skipVersionUpgrade'" || mal "update: $(cat "$STUB_LOG")"
grep -q "HOME=$P/ferramentas/home GRADLE_USER_HOME=$P/ferramentas/home/.gradle" "$STUB_LOG" && ok "o Bubblewrap roda com HOME e Gradle dentro da pasta de trabalho" || mal "HOME do bubblewrap: $(cat "$STUB_LOG")"
grep -q 'npm chamado' "$STUB_LOG" && mal "o npm foi chamado com o Bubblewrap ja instalado" || ok "nao reinstalou o Bubblewrap que ja estava na pasta"
[ "$(stat -c %a "$P/chave")" = 700 ] && [ "$(stat -c %a "$P/chave/senha")" = 600 ] && ok "chave/ 700 e chave/senha 600" || mal "permissoes: $(stat -c %a "$P/chave") $(stat -c %a "$P/chave/senha")"
[ "$(wc -c <"$P/chave/senha")" -eq 32 ] && ok "senha de 32 caracteres" || mal "tamanho da senha: $(wc -c <"$P/chave/senha")"
grep -qF "$(cat "$P/chave/senha")" "$SAIDA" && mal "a senha apareceu na saida" || ok "a senha nao aparece na saida"
[ -z "$(find "$CASA" -mindepth 1 2>/dev/null)" ] && ok "nada foi escrito fora da --pasta (o HOME de teste ficou vazio)" || mal "sobrou coisa no HOME: $(find "$CASA" -mindepth 1)"

echo "projeto: rotulo com hifen e digito, versao, nome, cores de reserva"
P="$TMP/p2"; semear "$P"
CURL_MODO=falha roda --dominio meu-site.9x.com --nome 'App do Joao' --versao 7 --pasta "$P" --so-projeto
M="$P/projeto/twa-manifest.json"
[ "$(json "$M" packageId)" = "com.a9x.meu_site.twa" ] && ok "pacote com hifen e digito: com.a9x.meu_site.twa" || mal "packageId: $(json "$M" packageId)"
{ [ "$(json "$M" appVersionCode)" = 7 ] && [ "$(json "$M" appVersion)" = 7 ] && [ "$(json "$M" name)" = "App do Joao" ]; } && ok "--versao 7 e --nome entram no manifest" || mal "versao/nome"
{ [ "$(json "$M" themeColor)" = "#2f9e5e" ] && [ "$(json "$M" backgroundColor)" = "#e6f2df" ] && grep -q 'AVISO: nao consegui ler https://meu-site.9x.com/manifest.webmanifest' "$SAIDA"; } && ok "sem manifest: cores padrao e aviso" || mal "cores de reserva: $(json "$M" themeColor) $(head -c 300 "$SAIDA")"
P="$TMP/p3"; semear "$P"
CURL_MODO=corruim roda --dominio claw.exemplo.com.br --pasta "$P" --so-projeto
M="$P/projeto/twa-manifest.json"
{ [ "$(json "$M" themeColor)" = "#2f9e5e" ] && grep -q 'nao trouxe cores validas' "$SAIDA"; } && ok "cor invalida no manifest do site cai na padrao" || mal "cor invalida: $(json "$M" themeColor)"

echo "dominio vindo do dgclaw.env: lido como texto, nunca executado"
P="$TMP/p4"; semear "$P"
ENVF="$TMP/dgclaw.env"
cat >"$ENVF" <<ARQ
DGCLAW_VERSAO=1.0.0
DGCLAW_OUTRA=\$(touch $TMP/pwn)
touch $TMP/pwn
DGCLAW_DOMINIO="falso.exemplo.com.br"
\$(touch $TMP/pwn)
ARQ
DGCLAW_ENV_ARQUIVO="$ENVF" roda --pasta "$P" --so-projeto
{ [ "$RC" -eq 0 ] && [ "$(json "$P/projeto/twa-manifest.json" host)" = "falso.exemplo.com.br" ]; } && ok "leu DGCLAW_DOMINIO do arquivo" || mal "dominio do env: $RC $(head -c 300 "$SAIDA")"
[ ! -e "$TMP/pwn" ] && ok "nada do arquivo foi executado" || mal "o conteudo do dgclaw.env foi executado"
printf 'DGCLAW_DOMINIO=$(touch %s/pwn2).exemplo.com\n' "$TMP" >"$ENVF"
DGCLAW_ENV_ARQUIVO="$ENVF" roda --pasta "$TMP/p5"
{ [ "$RC" -ne 0 ] && grep -q 'dominio invalido' "$SAIDA" && [ ! -e "$TMP/pwn2" ]; } && ok "dominio malicioso no arquivo e recusado sem executar" || mal "dominio malicioso: $RC"
semear "$TMP/p6"
DGCLAW_ENV_ARQUIVO="$ENVF" roda --dominio outro.exemplo.com --pasta "$TMP/p6" --so-projeto
[ "$(json "$TMP/p6/projeto/twa-manifest.json" host)" = "outro.exemplo.com" ] && ok "--dominio vence o arquivo" || mal "--dominio nao venceu"

echo "build: APK, assetlinks e reaproveitamento da chave"
P="$TMP/p7"; semear "$P"
CURL_MODO=ok roda --dominio claw.exemplo.com.br --versao 2 --pasta "$P"
[ "$RC" -eq 0 ] && ok "fluxo completo termina com codigo 0" || mal "build: $RC $(tail -c 400 "$SAIDA")"
[ -f "$P/saida/dgclaw-br.com.exemplo.claw.twa-v2.apk" ] && ok "copiou o APK para saida/ com o nome esperado" || mal "apk: $(ls "$P/saida")"
[ -f "$P/saida/dgclaw-br.com.exemplo.claw.twa-v2.aab" ] && ok "copiou o .aab tambem" || mal "aab ausente"
grep -q 'senha-ok=sim' "$STUB_LOG" && grep -q 'senha-bytes=32' "$STUB_LOG" && ok "o build recebeu a senha da chave pelo ambiente" || mal "senha no build: $(grep senha "$STUB_LOG")"
grep -q 'bubblewrap build: .*--skipPwaValidation' "$STUB_LOG" && ok "chamou 'bubblewrap build --skipPwaValidation'" || mal "build: $(cat "$STUB_LOG")"
AL="$P/saida/assetlinks.json"
IMP="0A:1B:2C:3D:4E:5F:60:71:82:93:A4:B5:C6:D7:E8:F9:0A:1B:2C:3D:4E:5F:60:71:82:93:A4:B5:C6:D7:E8:F9"
{ [ "$(json "$AL" 0.target.package_name)" = "br.com.exemplo.claw.twa" ] && [ "$(json "$AL" 0.target.sha256_cert_fingerprints)" = "[\"$IMP\"]" ]; } && ok "assetlinks.json com o pacote e a impressao do certificado" || mal "assetlinks: $(cat "$AL")"
# O formato tem que ser exatamente o que a rota /.well-known/assetlinks.json aceita.
node -e 'const {normalizar}=require(process.argv[1]); const j=JSON.parse(require("fs").readFileSync(process.argv[2],"utf8")); normalizar(j)' "$REPO/web/lib/assetlinks.js" "$AL" 2>"$TMP/norm.err" && ok "a rota do Web aceita o assetlinks.json gerado" || mal "a rota recusaria o arquivo: $(cat "$TMP/norm.err")"
grep -qF "$(cat "$P/chave/senha")" "$SAIDA" && mal "a senha apareceu na saida do build" || ok "a senha nao aparece na saida do build"
grep -q 'sudo install -D -m 644' "$SAIDA" && ok "sem --gravar-assetlinks, so imprime o proximo passo" || mal "faltou o proximo passo"
ANTES="$(sha256sum "$P/chave/dgclaw-app.keystore" "$P/chave/senha")"
CURL_MODO=ok roda --dominio claw.exemplo.com.br --versao 3 --pasta "$P"
{ [ "$RC" -eq 0 ] && [ "$ANTES" = "$(sha256sum "$P/chave/dgclaw-app.keystore" "$P/chave/senha")" ] && grep -q 'Reaproveitando a chave' "$SAIDA" && ! grep -q 'genkeypair' "$STUB_LOG"; } && ok "segunda execucao reaproveita a chave sem recriar" || mal "chave reaproveitada: $RC"
rm "$P/chave/senha"
roda --dominio claw.exemplo.com.br --pasta "$P" --so-projeto
{ [ "$RC" -ne 0 ] && grep -q 'arquivo da senha' "$SAIDA" && [ -f "$P/chave/dgclaw-app.keystore" ]; } && ok "chave sem senha: para e avisa, sem recriar nem apagar a chave" || mal "chave sem senha: $RC"

echo
if [ "$ruins" -gt 0 ]; then printf 'app-android: %s verificacoes falharam\n' "$ruins"; exit 1; fi
echo "app-android: tudo certo"

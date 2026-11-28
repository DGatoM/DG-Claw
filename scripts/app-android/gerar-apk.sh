#!/usr/bin/env bash
# Gera o app Android (TWA, Trusted Web Activity) que abre o painel do DG Claw em tela cheia.
# Passo a passo para a pessoa dona do DG Claw: docs/APP-ANDROID.md.
#
# Uso: scripts/app-android/gerar-apk.sh --dominio <dominio> [--pacote <id>] [--nome <nome>] [--pasta <dir>]
#                                       [--versao <n>] [--so-projeto] [--gravar-assetlinks]
#
#   --dominio            dominio do seu DG Claw (sem https://, sem porta). Sem ele, le DGCLAW_DOMINIO de /etc/dgclaw/dgclaw.env.
#   --pacote             id do app (padrao: dominio invertido + .twa, ex.: br.com.exemplo.claw.twa)
#   --nome               nome do app (padrao: DG Claw; ate 30 caracteres, sem aspas)
#   --pasta              onde ficam ferramentas, chave, projeto e saida (padrao: $HOME/dgclaw-app-android)
#   --versao             numero da versao do app; suba a cada atualizacao (padrao: 1)
#   --so-projeto         gera o projeto Android e para, sem compilar
#   --gravar-assetlinks  (so root) grava o assetlinks.json em /etc/dgclaw/app-android/ e confere pelo dominio
#
# Sem --gravar-assetlinks, o script nunca escreve fora da pasta de --pasta (fora o cache do npm).
set -euo pipefail

JDK_VERSAO="jdk-17.0.13+11"
JDK_URL="https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.13%2B11/OpenJDK17U-jdk_x64_linux_hotspot_17.0.13_11.tar.gz"
JDK_SHA256="8682892fc02965930b9022c066fa164dd6f458ef4a5dc262016aa28333b30f49"
CLT_URL="https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip"
CLT_SHA256="2d2d50857e4eb553af5a6dc3ad507a17adf43d115264b1afc116f95c92e5e258"
# O template do Bubblewrap 1.28.0 compila com a plataforma 36 e as build-tools 36.1.0.
CLT_NOVO="23.0"
SDK_PACOTES=("platform-tools" "platforms;android-36" "build-tools;36.1.0")
BUBBLEWRAP_VERSAO="1.28.0"
ALIAS_CHAVE="dgclaw"
ASSETLINKS_DESTINO="/etc/dgclaw/app-android/assetlinks.json"
ENV_ARQUIVO="${DGCLAW_ENV_ARQUIVO:-/etc/dgclaw/dgclaw.env}"

RX_PACOTE='^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$'
RX_DOMINIO='^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'
RX_COR='^#[0-9a-fA-F]{6}$'

erro() { printf 'ERRO: %s\n' "$*" >&2; exit 1; }
aviso() { printf 'AVISO: %s\n' "$*" >&2; }
info() { printf '%s\n' "$*"; }

DOMINIO=""; PACOTE=""; NOME="DG Claw"; PASTA="${HOME:-}/dgclaw-app-android"; VERSAO="1"
SO_PROJETO=0; GRAVAR_ASSETLINKS=0

while [ $# -gt 0 ]; do
    case "$1" in
        --dominio|--pacote|--nome|--pasta|--versao)
            [ $# -ge 2 ] || erro "a opcao $1 precisa de um valor. Exemplo: $1 <valor>"
            case "$1" in
                --dominio) DOMINIO="$2" ;;
                --pacote) PACOTE="$2" ;;
                --nome) NOME="$2" ;;
                --pasta) PASTA="$2" ;;
                --versao) VERSAO="$2" ;;
            esac
            shift 2 ;;
        --so-projeto) SO_PROJETO=1; shift ;;
        --gravar-assetlinks) GRAVAR_ASSETLINKS=1; shift ;;
        -h|--help) sed -n '2,17p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) erro "opcao desconhecida: $1. Rode com --help para ver as opcoes." ;;
    esac
done

# ---------- dominio ----------
if [ -z "$DOMINIO" ] && [ -r "$ENV_ARQUIVO" ]; then
    # Nunca "source": o arquivo e lido como texto, so a linha DGCLAW_DOMINIO.
    DOMINIO="$(grep -E '^[[:space:]]*(export[[:space:]]+)?DGCLAW_DOMINIO=' "$ENV_ARQUIVO" | tail -n 1 \
        | sed -E 's/^[[:space:]]*(export[[:space:]]+)?DGCLAW_DOMINIO=//; s/^"(.*)"$/\1/; s/^'"'"'(.*)'"'"'$/\1/; s/[[:space:]]+$//' || true)"
fi
[ -n "$DOMINIO" ] || erro "faltou o dominio do seu DG Claw. Passe --dominio meu.dominio.com.br (ou defina DGCLAW_DOMINIO em $ENV_ARQUIVO)."
if [ "${#DOMINIO}" -gt 253 ] || ! [[ "$DOMINIO" =~ $RX_DOMINIO ]]; then
    erro "dominio invalido: '$DOMINIO'. Use so o nome do site em letras minusculas, numeros e hifen, com ponto entre as partes (ex.: claw.exemplo.com.br), sem https://, sem porta e sem barra."
fi

# ---------- pacote ----------
if [ -z "$PACOTE" ]; then
    IFS='.' read -r -a partes <<<"$DOMINIO"
    for ((i = ${#partes[@]} - 1; i >= 0; i--)); do
        p="${partes[$i]//-/_}"
        [[ "$p" =~ ^[0-9] ]] && p="a$p"
        PACOTE="${PACOTE:+$PACOTE.}$p"
    done
    PACOTE="$PACOTE.twa"
fi
if [ "${#PACOTE}" -gt 150 ] || ! [[ "$PACOTE" =~ $RX_PACOTE ]]; then
    erro "id do app invalido: '$PACOTE'. Use letras, numeros e _ separados por ponto, comecando cada parte por letra (ex.: br.com.exemplo.claw.twa), ate 150 caracteres."
fi

# ---------- nome e versao ----------
LC_ALL=C
BARRA=$'\\'; ASPAS_S=$'\''; ASPAS_D='"'
if [ -z "$NOME" ] || [ "${#NOME}" -gt 30 ] || [[ "$NOME" == *"$ASPAS_D"* ]] || [[ "$NOME" == *"$ASPAS_S"* ]] || [[ "$NOME" == *"$BARRA"* ]] || [[ "$NOME" =~ [[:cntrl:]] ]]; then
    erro "nome invalido: o --nome precisa ter de 1 a 30 caracteres, sem aspas, sem barra invertida e sem caracteres de controle."
fi
if ! [[ "$VERSAO" =~ ^[1-9][0-9]{0,8}$ ]]; then
    erro "versao invalida: '$VERSAO'. Use um numero inteiro positivo (1, 2, 3...)."
fi

# ---------- pasta ----------
[ -n "$PASTA" ] || erro "nao consegui descobrir a pasta de trabalho (HOME vazio). Passe --pasta /caminho/completo."
PASTA="$(realpath -m -- "$PASTA")"
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if RAIZ_GIT="$(git -C "$AQUI" rev-parse --show-toplevel 2>/dev/null)" && [ -n "$RAIZ_GIT" ]; then
    RAIZ_GIT="$(realpath -m -- "$RAIZ_GIT")"
    if [ "$PASTA" = "$RAIZ_GIT" ] || [[ "$PASTA" == "$RAIZ_GIT"/* ]]; then
        erro "a pasta $PASTA fica dentro do repositorio do DG Claw ($RAIZ_GIT). A chave do app nao pode ficar num repositorio. Use outra pasta, por exemplo --pasta \$HOME/dgclaw-app-android."
    fi
fi

if [ "$GRAVAR_ASSETLINKS" = 1 ] && [ "$(id -u)" != 0 ] ; then
    erro "--gravar-assetlinks grava em $(dirname "$ASSETLINKS_DESTINO") e precisa de root. Rode com sudo, ou rode sem essa opcao e copie o arquivo de saida/assetlinks.json depois."
fi

FERR="$PASTA/ferramentas"; CHAVE="$PASTA/chave"; PROJETO="$PASTA/projeto"; SAIDA="$PASTA/saida"
JDK_DIR="$FERR/$JDK_VERSAO"; SDK_DIR="$FERR/android-sdk"; BW_DIR="$FERR/bubblewrap"; HOME_BW="$FERR/home"
KEYSTORE="$CHAVE/dgclaw-app.keystore"; SENHA="$CHAVE/senha"
mkdir -p "$FERR" "$CHAVE" "$PROJETO" "$SAIDA" "$HOME_BW"
chmod 700 "$CHAVE"

for cmd in curl sha256sum tar unzip node npm; do
    command -v "$cmd" >/dev/null || erro "falta o comando '$cmd' no servidor. Instale (por exemplo: sudo apt-get install -y curl unzip) e rode de novo."
done

# ---------- ferramentas ----------
baixar_conferido() { # url sha256 destino
    local url="$1" soma="$2" destino="$3"
    curl -fL --proto '=https' --retry 3 -o "$destino" "$url" \
        || erro "nao consegui baixar $url. Confira a internet do servidor e rode de novo."
    printf '%s  %s\n' "$soma" "$destino" | sha256sum -c - >/dev/null \
        || { rm -f "$destino"; erro "o arquivo baixado de $url nao bate com a impressao SHA-256 esperada ($soma). Ele foi apagado e nada foi instalado; tente de novo mais tarde."; }
}

if [ "$(uname -m)" != "x86_64" ]; then
    erro "este script so baixa ferramentas para servidor amd64 (x86_64); este e $(uname -m). Gere o app em outra maquina ou peca ajuda ao suporte."
fi

TMP="$(mktemp -d "$PASTA/.tmp.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

if [ ! -x "$JDK_DIR/bin/java" ]; then
    info "Baixando o JDK 17 (Temurin, ~190 MB)..."
    baixar_conferido "$JDK_URL" "$JDK_SHA256" "$TMP/jdk.tar.gz"
    mkdir -p "$TMP/jdk"
    tar -xzf "$TMP/jdk.tar.gz" -C "$TMP/jdk" || erro "nao consegui extrair o JDK baixado."
    [ -x "$TMP/jdk/$JDK_VERSAO/bin/java" ] || erro "o JDK baixado nao trouxe a pasta $JDK_VERSAO/bin/java; a versao do arquivo mudou. Avise o suporte."
    rm -rf "$JDK_DIR"; mv "$TMP/jdk/$JDK_VERSAO" "$JDK_DIR"
fi

if [ ! -x "$SDK_DIR/bin/sdkmanager" ]; then
    info "Baixando as ferramentas de linha de comando do Android (~150 MB)..."
    baixar_conferido "$CLT_URL" "$CLT_SHA256" "$TMP/clt.zip"
    mkdir -p "$TMP/clt"
    unzip -q "$TMP/clt.zip" -d "$TMP/clt" || erro "nao consegui extrair as ferramentas do Android."
    [ -x "$TMP/clt/cmdline-tools/bin/sdkmanager" ] || erro "o pacote do Android nao trouxe cmdline-tools/bin/sdkmanager; a estrutura mudou. Avise o suporte."
    rm -rf "$SDK_DIR"; mkdir -p "$SDK_DIR"
    mv "$TMP/clt/cmdline-tools"/* "$SDK_DIR/"
fi

# O sdkmanager do pacote baixado acima (11.0) instala a plataforma 36 numa pasta com nome errado
# (android-36-2) e o Gradle nao a acha. Por isso ele so instala o sdkmanager 23.0, que instala o resto.
SDKM="$SDK_DIR/cmdline-tools/$CLT_NOVO/bin/sdkmanager"
sdkmanager() { env HOME="$HOME_BW" JAVA_HOME="$JDK_DIR" "$@"; }
if [ ! -d "$SDK_DIR/platform-tools" ] || [ ! -d "$SDK_DIR/platforms/android-36" ] || [ ! -d "$SDK_DIR/build-tools/36.1.0" ] || [ ! -x "$SDKM" ]; then
    info "Aceitando as licencas do Android SDK em nome do dono deste servidor (voce pode le-las em https://developer.android.com/studio/terms)."
    # printf (e nao "yes") para o pipefail nao tratar o SIGPIPE do "yes" como falha.
    printf 'y\n%.0s' $(seq 1 200) | sdkmanager "$SDK_DIR/bin/sdkmanager" --sdk_root="$SDK_DIR" --licenses >/dev/null \
        || erro "o sdkmanager nao aceitou as licencas do Android SDK. Rode de novo; se repetir, apague $SDK_DIR e comece outra vez."
    if [ ! -x "$SDKM" ]; then
        sdkmanager "$SDK_DIR/bin/sdkmanager" --sdk_root="$SDK_DIR" "cmdline-tools;$CLT_NOVO" >/dev/null \
            || erro "o sdkmanager nao conseguiu instalar cmdline-tools;$CLT_NOVO. Confira a internet do servidor (dl.google.com) e rode de novo."
    fi
    info "Instalando ${SDK_PACOTES[*]} (~1 GB)..."
    sdkmanager "$SDKM" --sdk_root="$SDK_DIR" "${SDK_PACOTES[@]}" \
        || erro "o sdkmanager nao conseguiu instalar ${SDK_PACOTES[*]}. Confira a internet do servidor (dl.google.com) e o espaco em disco (df -h) e rode de novo."
fi

if [ ! -x "$BW_DIR/node_modules/.bin/bubblewrap" ]; then
    info "Instalando o Bubblewrap $BUBBLEWRAP_VERSAO..."
    mkdir -p "$BW_DIR"
    # Sem scripts de instalacao: o Bubblewrap e as dependencias dele nao precisam deles para rodar.
    npm install --prefix "$BW_DIR" --ignore-scripts --no-audit --no-fund "@bubblewrap/cli@$BUBBLEWRAP_VERSAO" >"$TMP/npm.log" 2>&1 \
        || { tail -n 15 "$TMP/npm.log" >&2; erro "o npm nao conseguiu instalar @bubblewrap/cli@$BUBBLEWRAP_VERSAO (fim do log acima). Confira a internet do servidor e a versao do Node (precisa do 18 ou mais)."; }
fi

BW_CONFIG="$FERR/bubblewrap-config.json"
node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ jdkPath: process.argv[2], androidSdkPath: process.argv[3] }))' "$BW_CONFIG" "$JDK_DIR" "$SDK_DIR"

# ---------- chave de assinatura ----------
KEYTOOL="$JDK_DIR/bin/keytool"
[ -x "$KEYTOOL" ] || KEYTOOL="$(command -v keytool || true)"
[ -n "$KEYTOOL" ] || erro "nao achei o keytool (ele vem no JDK em $JDK_DIR/bin). Apague $JDK_DIR e rode de novo para baixar o JDK outra vez."

if [ ! -f "$KEYSTORE" ]; then
    info "Criando a chave de assinatura do app em $CHAVE..."
    ( umask 077; head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n' >"$SENHA" )
    chmod 600 "$SENHA"
    "$KEYTOOL" -genkeypair -keystore "$KEYSTORE" -storetype PKCS12 -alias "$ALIAS_CHAVE" -keyalg RSA -keysize 2048 -validity 10000 \
        -dname "CN=DG Claw" -storepass:file "$SENHA" -keypass:file "$SENHA" >/dev/null \
        || erro "o keytool nao conseguiu criar a chave em $KEYSTORE. Apague a pasta $CHAVE (se ela foi criada agora) e rode de novo."
    chmod 600 "$KEYSTORE"
    aviso "chave nova criada. Guarde a pasta $CHAVE com backup: sem ela voce nao consegue atualizar o app depois. Nunca publique essa pasta."
else
    [ -s "$SENHA" ] || erro "a chave $KEYSTORE existe, mas o arquivo da senha ($SENHA) esta ausente ou vazio. Restaure o arquivo da senha do seu backup; sem ele nao da para assinar o app."
    info "Reaproveitando a chave de assinatura que ja existe em $CHAVE (atualizar o app exige a mesma chave; mantenha o backup dela)."
fi

# ---------- cores do manifest do site ----------
COR_TEMA="#2f9e5e"; COR_FUNDO="#e6f2df"
if MANIFEST_TXT="$(curl -fsS --max-time 20 --proto '=https' "https://$DOMINIO/manifest.webmanifest" 2>"$TMP/curl.err")"; then
    CORES="$(node -e '
        try {
          const m = JSON.parse(process.argv[1]);
          const ok = (c) => (typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c)) ? c : "";
          process.stdout.write(ok(m.theme_color) + "\n" + ok(m.background_color) + "\n");
        } catch (e) { process.exit(1); }
    ' "$MANIFEST_TXT" 2>/dev/null)" || CORES=""
    if [ -n "$CORES" ]; then
        c1="$(printf '%s\n' "$CORES" | sed -n 1p)"; c2="$(printf '%s\n' "$CORES" | sed -n 2p)"
        [[ "$c1" =~ $RX_COR ]] && COR_TEMA="$c1"
        [[ "$c2" =~ $RX_COR ]] && COR_FUNDO="$c2"
    else
        aviso "o manifest de https://$DOMINIO/manifest.webmanifest nao trouxe cores validas; usando as cores padrao ($COR_TEMA e $COR_FUNDO)."
    fi
else
    aviso "nao consegui ler https://$DOMINIO/manifest.webmanifest ($(head -c 200 "$TMP/curl.err" | tr '\n' ' ')); usando as cores padrao ($COR_TEMA e $COR_FUNDO)."
fi

# ---------- projeto ----------
node -e '
  const [arq, pacote, host, nome, tema, fundo, chave, alias, versao] = process.argv.slice(1);
  const base = "https://" + host;
  const m = {
    packageId: pacote, host, name: nome, launcherName: nome, display: "standalone", orientation: "default",
    themeColor: tema, themeColorDark: tema, navigationColor: tema, navigationColorDark: tema,
    navigationDividerColor: tema, navigationDividerColorDark: tema, backgroundColor: fundo,
    enableNotifications: true, startUrl: "/",
    iconUrl: base + "/icons/icon-512.png", maskableIconUrl: base + "/icons/icon-512-maskable.png",
    webManifestUrl: base + "/manifest.webmanifest", fullScopeUrl: base + "/",
    splashScreenFadeOutDuration: 300, signingKey: { path: chave, alias },
    appVersionCode: Number(versao), appVersion: String(versao),
    shortcuts: [], generatorApp: "bubblewrap-cli", fallbackType: "customtabs",
    enableSiteSettingsShortcut: false, isChromeOSOnly: false, isMetaQuest: false, minSdkVersion: 24,
    fingerprints: [], additionalTrustedOrigins: [], retainedBundles: []
  };
  require("fs").writeFileSync(arq, JSON.stringify(m, null, 2) + "\n");
' "$PROJETO/twa-manifest.json" "$PACOTE" "$DOMINIO" "$NOME" "$COR_TEMA" "$COR_FUNDO" "$KEYSTORE" "$ALIAS_CHAVE" "$VERSAO"

# Tudo que o Bubblewrap, o Gradle e o Android escrevem em $HOME fica dentro da pasta do app
# (o Gradle ignora o $HOME, por isso o GRADLE_USER_HOME explicito).
# minSdk 24: a biblioteca androidbrowserhelper 2.8.0 do template exige 24 (com 21 o Gradle recusa).
rodar_bw() {
    ( cd "$PROJETO"
      export HOME="$HOME_BW" GRADLE_USER_HOME="$HOME_BW/.gradle" JAVA_HOME="$JDK_DIR" ANDROID_HOME="$SDK_DIR" ANDROID_SDK_ROOT="$SDK_DIR"
      export PATH="$JDK_DIR/bin:$PATH"
      exec "$BW_DIR/node_modules/.bin/bubblewrap" "--config=$BW_CONFIG" "$@" )
}

info "Gerando o projeto Android em $PROJETO..."
rodar_bw update --skipVersionUpgrade "--manifest=$PROJETO/twa-manifest.json" "--directory=$PROJETO" \
    || erro "o Bubblewrap nao conseguiu gerar o projeto (mensagem acima). Se o erro fala de icone ou de rede, confira se https://$DOMINIO/icons/icon-512.png abre no navegador e se o servidor alcanca esse endereco."

if [ "$SO_PROJETO" = 1 ]; then
    info "Projeto gerado em $PROJETO (--so-projeto: nao compilei)."
    exit 0
fi

# ---------- compilacao ----------
info "Compilando o app (a primeira vez baixa o Gradle e demora varios minutos)..."
(
    SENHA_TXT="$(cat "$SENHA")"
    export BUBBLEWRAP_KEYSTORE_PASSWORD="$SENHA_TXT" BUBBLEWRAP_KEY_PASSWORD="$SENHA_TXT"
    rodar_bw build --skipPwaValidation "--manifest=$PROJETO/twa-manifest.json" "--directory=$PROJETO"
) || erro "a compilacao do app falhou (mensagem acima). Se o erro fala de services.gradle.org ou repo.maven.apache.org, o servidor precisa alcancar esses enderecos; confira firewall e proxy e rode de novo."

APK_FINAL="$SAIDA/dgclaw-$PACOTE-v$VERSAO.apk"
[ -f "$PROJETO/app-release-signed.apk" ] || erro "a compilacao terminou sem gerar $PROJETO/app-release-signed.apk. Rode de novo e leia a saida em busca do primeiro erro."
cp -f "$PROJETO/app-release-signed.apk" "$APK_FINAL"
if [ -f "$PROJETO/app-release-bundle.aab" ]; then
    cp -f "$PROJETO/app-release-bundle.aab" "$SAIDA/dgclaw-$PACOTE-v$VERSAO.aab"
fi

# ---------- assetlinks ----------
IMPRESSAO="$("$KEYTOOL" -list -v -keystore "$KEYSTORE" -alias "$ALIAS_CHAVE" -storepass:file "$SENHA" 2>/dev/null \
    | sed -n 's/^[[:space:]]*SHA256:[[:space:]]*\(.*\)$/\1/p' | head -n 1 | tr -d '[:space:]')"
[[ "$IMPRESSAO" =~ ^([0-9A-F]{2}:){31}[0-9A-F]{2}$ ]] \
    || erro "nao consegui ler a impressao SHA-256 do certificado em $KEYSTORE (li '$IMPRESSAO'). Rode: $KEYTOOL -list -v -keystore $KEYSTORE e veja a linha SHA256."
ASSETLINKS="$SAIDA/assetlinks.json"
node -e '
  const [arq, pacote, impressao] = process.argv.slice(1);
  const j = [{ relation: ["delegate_permission/common.handle_all_urls"],
               target: { namespace: "android_app", package_name: pacote, sha256_cert_fingerprints: [impressao] } }];
  require("fs").writeFileSync(arq, JSON.stringify(j, null, 2) + "\n");
' "$ASSETLINKS" "$PACOTE" "$IMPRESSAO"

info ""
info "Pronto. O app esta em: $APK_FINAL"
if [ "$GRAVAR_ASSETLINKS" = 1 ]; then
    DEST_DIR="$(dirname "$ASSETLINKS_DESTINO")"
    mkdir -p "$DEST_DIR"; chmod 755 "$DEST_DIR"
    TMP_AL="$(mktemp "$DEST_DIR/.assetlinks.XXXXXX")"
    if ! { cp "$ASSETLINKS" "$TMP_AL" && chmod 644 "$TMP_AL" && mv -f "$TMP_AL" "$ASSETLINKS_DESTINO"; }; then
        rm -f "$TMP_AL"; erro "nao consegui gravar $ASSETLINKS_DESTINO. Confira as permissoes de $DEST_DIR."
    fi
    info "Selo do dominio gravado em $ASSETLINKS_DESTINO."
    if curl -fsS --max-time 20 --proto '=https' "https://$DOMINIO/.well-known/assetlinks.json" | grep -qF "$IMPRESSAO"; then
        info "Conferido: https://$DOMINIO/.well-known/assetlinks.json ja responde com a impressao do seu app."
    else
        aviso "gravei o arquivo, mas https://$DOMINIO/.well-known/assetlinks.json ainda nao responde com a impressao do app. Confirme que o painel esta na versao que tem essa rota (rode 'dgclaw atualizar') e que o dominio chega neste servidor."
    fi
else
    info "Proximo passo (selo do dominio, sem ele o app abre com barra de endereco):"
    info "  sudo install -D -m 644 \"$ASSETLINKS\" $ASSETLINKS_DESTINO"
    info "ou rode de novo com --gravar-assetlinks, como root."
fi
info "Guarde a pasta $CHAVE com backup; sem ela nao da para atualizar o app."

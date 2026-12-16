#!/usr/bin/env bash
# Teste da parte do app Android que roda em Java comum: a normalizacao do endereco digitado
# (app-android/app/src/main/java/ai/cpdf/dgclaw/EnderecoDgClaw.java). O app inteiro precisa do Android SDK e nao e
# compilado aqui; esta bancada so precisa de um JDK (javac e java, versao 17 ou mais nova).
# Uso: bash tests/app-android/rodar.sh
set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
JAVAC="javac"; JAVA="java"
if ! command -v javac >/dev/null 2>&1 && [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/javac" ]; then
    JAVAC="$JAVA_HOME/bin/javac"; JAVA="$JAVA_HOME/bin/java"
fi
command -v "$JAVAC" >/dev/null 2>&1 || { echo "falta o javac (JDK 17 ou mais novo) no PATH; instale ou rode com DGCLAW_TESTES_PULAR=app-android" >&2; exit 1; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
"$JAVAC" -encoding UTF-8 -d "$tmp" \
    "$REPO/app-android/app/src/main/java/ai/cpdf/dgclaw/EnderecoDgClaw.java" \
    "$REPO/tests/app-android/EnderecoDgClawTeste.java" || { echo "a compilacao do teste falhou" >&2; exit 1; }
"$JAVA" -Dfile.encoding=UTF-8 -cp "$tmp" EnderecoDgClawTeste

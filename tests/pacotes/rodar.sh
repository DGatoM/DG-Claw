#!/usr/bin/env bash
# Testa scripts/conferir-idade-pacotes.mjs (espera de 7 dias para pacote novo) sem rede: fontes falsas
# e um repositorio git temporario. O teste fica em conferir-idade.test.mjs (node --test).
set -uo pipefail
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
command -v node >/dev/null || { echo "falta o node no PATH" >&2; exit 1; }
command -v git >/dev/null || { echo "falta o git no PATH" >&2; exit 1; }
exec node --test "$AQUI/conferir-idade.test.mjs"

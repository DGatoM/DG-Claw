#!/usr/bin/env bash
# Testa o relatorio noturno de uso (scripts/relatorio-noturno/relatorio.py) numa raiz falsa, sem root e sem internet de verdade:
# casas falsas de agentes com transcripts do Claude e rollouts do Codex sinteticos, e um destino HTTP local.
set -uo pipefail
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
command -v python3 >/dev/null || { echo "falta o python3 no PATH" >&2; exit 1; }
exec python3 -I "$AQUI/test_relatorio.py" "$@"

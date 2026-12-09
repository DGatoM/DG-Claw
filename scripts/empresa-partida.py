"""Conferência local antes de iniciar o runner com o ambiente da empresa."""
import json
from pathlib import Path
import sys


def pronta(runner):
    selo = runner / "empresa-esperada"
    if not selo.exists():
        return not (runner / "integrado.json").exists() and not (runner / "biblioteca").exists()
    esperada = selo.read_text()
    instalada = json.loads((runner / "integrado.json").read_text()).get("revisaoAplicada")
    return len(esperada) == 64 and esperada == instalada


if __name__ == "__main__":
    try:
        if pronta(Path("/etc/dgclaw-runner")):
            sys.exit(0)
    except (ValueError, OSError):
        pass
    sys.exit("Há recursos empresariais pendentes. Peça ao dono para aplicar as pendências antes de ligar o agente.")

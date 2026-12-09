"""Conferência local antes de iniciar o runner com o ambiente da empresa."""
import hashlib
import hmac
import json
from pathlib import Path
import sys


def pronta(runner, global_env):
    selo = runner / "empresa-esperada"
    if not selo.exists():
        return (not (runner / "integrado.json").exists() and not (runner / "biblioteca").exists()
                and not global_env.exists())
    esperada = selo.read_text()
    instalada = json.loads((runner / "integrado.json").read_text()).get("revisaoAplicada")
    if len(esperada) != 64 or esperada != instalada:
        return False
    soma = hashlib.sha256(global_env.read_bytes()).hexdigest()
    integridade = global_env.with_name("global.integridade").read_text()
    return hmac.compare_digest(integridade, esperada + ":" + soma)


if __name__ == "__main__":
    try:
        if pronta(Path("/etc/dgclaw-runner"), Path("/run/dgclaw/cofre/global.env")):
            sys.exit(0)
    except (ValueError, OSError):
        pass
    sys.exit("Há recursos empresariais pendentes. Peça ao dono para aplicar as pendências antes de ligar o agente.")

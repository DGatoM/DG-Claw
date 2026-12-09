"""Instalado na imagem. Roda como agente, sem escrita do host na casa controlada pelo agente."""
import sys
from pathlib import Path


def sincronizar(casa, biblioteca):
    nomes = {p.name for p in biblioteca.iterdir() if p.is_dir()} if biblioteca.is_dir() else set()
    for motor in (".claude", ".agents"):
        pasta = casa / motor / "skills"
        if not nomes and not pasta.exists():
            continue
        pasta.mkdir(mode=0o700, parents=True, exist_ok=True)
        for link in pasta.iterdir():
            if link.is_symlink() and link.readlink() == biblioteca / link.name and link.name not in nomes:
                link.unlink()
        for nome in sorted(nomes):
            alvo = pasta / nome
            if alvo.is_symlink() and alvo.readlink() == biblioteca / nome:
                continue
            if alvo.exists() or alvo.is_symlink():
                raise FileExistsError("Já existe uma skill pessoal com este nome. Renomeie uma das duas.")
            alvo.symlink_to(biblioteca / nome, target_is_directory=True)


if __name__ == "__main__":
    try:
        sincronizar(Path.home(), Path("/etc/dgclaw-runner/biblioteca"))
    except OSError:
        sys.exit("Não consegui ligar a skill global. Confira a pasta de skills e nomes pessoais repetidos.")

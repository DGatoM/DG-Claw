"""Instalado na imagem. Roda como agente, sem escrita do host na casa controlada pelo agente."""
import sys
from pathlib import Path


FABRICA = Path("/opt/dgclaw/app/skills")


def sincronizar(casa, biblioteca, fabrica=FABRICA):
    """A skill da empresa vence a de fabrica de mesmo nome, e a de fabrica volta quando a concessao sai. A pessoal nunca e tocada."""
    nomes = {p.name for p in biblioteca.iterdir() if p.is_dir()} if biblioteca.is_dir() else set()
    colisao = False
    for motor in (".claude", ".agents"):
        pasta = casa / motor / "skills"
        if not nomes and not pasta.exists():
            continue
        pasta.mkdir(mode=0o700, parents=True, exist_ok=True)
        for link in pasta.iterdir():
            if link.is_symlink() and link.readlink() == biblioteca / link.name and link.name not in nomes:
                link.unlink()
                if (fabrica / link.name).is_dir():
                    link.symlink_to(fabrica / link.name, target_is_directory=True)
        for nome in sorted(nomes):
            alvo = pasta / nome
            if alvo.is_symlink() and alvo.readlink() == biblioteca / nome:
                continue
            if alvo.is_symlink() and alvo.readlink() == fabrica / nome:
                alvo.unlink()
            if alvo.exists() or alvo.is_symlink():
                colisao = True
                continue
            alvo.symlink_to(biblioteca / nome, target_is_directory=True)

    if colisao:
        raise FileExistsError("Uma skill pessoal tem o mesmo nome. As demais foram ligadas.")


if __name__ == "__main__":
    try:
        sincronizar(Path.home(), Path("/etc/dgclaw-runner/biblioteca"))
    except OSError:
        sys.exit("Não consegui ligar a skill global. Confira a pasta de skills e nomes pessoais repetidos.")

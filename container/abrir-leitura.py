"""Abre a leitura do programa dentro da imagem dos agentes, só no que é oficial.

Um clone feito com umask 077 chega com pastas 700 e arquivos 600 de root, e o usuário agente não lê o programa. A lista do
que é igual à versão pública é gravada pelo instalador (<raiz>/arquivos-oficiais.lista, nomes separados por NUL). O que não
está nela, como um web.env particular ou um arquivo que a pessoa mudou, não é aberto.

Uso: abrir-leitura.py <raiz>
"""

import os
import stat
import sys

LISTA = b"arquivos-oficiais.lista"


def olhar(raiz, partes):
    """lstat do caminho, ou None se ele não existe ou passa por um link simbólico."""
    caminho, info = raiz, None
    for parte in partes:
        if info is not None and not stat.S_ISDIR(info.st_mode):
            return None
        caminho = os.path.join(caminho, parte)
        try:
            info = os.lstat(caminho)
        except (FileNotFoundError, NotADirectoryError):
            return None
        if stat.S_ISLNK(info.st_mode):
            return None
    return info


def mudar(caminho, antes, depois):
    if antes == depois:
        return
    if os.chmod in os.supports_follow_symlinks:
        os.chmod(caminho, depois, follow_symlinks=False)
    else:
        os.chmod(caminho, depois)


def main():
    if len(sys.argv) != 2:
        sys.exit("uso: abrir-leitura.py <raiz>")
    raiz = os.fsencode(sys.argv[1])
    lista = os.path.join(raiz, LISTA)
    info = olhar(raiz, (LISTA,))
    if info is None or not stat.S_ISREG(info.st_mode):
        print(f"abrir-leitura: sem {os.fsdecode(lista)}; nenhuma permissão foi mudada.", file=sys.stderr)
        return
    with open(lista, "rb") as arquivo:
        nomes = [n for n in arquivo.read().split(b"\0") if n]

    # A lista inteira é conferida antes da primeira mudança.
    for nome in nomes:
        if os.path.isabs(nome) or b".." in nome.split(b"/"):
            sys.exit(f"abrir-leitura: a lista tem um caminho recusado ({os.fsdecode(nome)!r}); nenhuma permissão foi mudada.")

    arquivos, pastas = [], {()}
    for nome in nomes + [b"VERSAO"]:
        partes = tuple(p for p in nome.split(b"/") if p not in (b"", b"."))
        info = olhar(raiz, partes)
        if info is None or not stat.S_ISREG(info.st_mode):
            continue
        arquivos.append(partes)
        pastas.update(partes[:i] for i in range(len(partes)))
    oficiais = pastas.union(arquivos)

    # Da raiz para dentro: a pasta de cima é tratada antes das de baixo. Uma pasta aberta dentro de uma fechada também
    # estava protegida, então conta como fechada.
    fechadas = set()
    for partes in sorted(pastas, key=len):
        pasta = os.path.join(raiz, *partes)
        modo = stat.S_IMODE(os.lstat(pasta).st_mode)
        if not modo & stat.S_IXOTH or (partes and partes[:-1] in fechadas):
            fechadas.add(partes)
            # A pasta fechada protegia o que está nela. O que não é oficial é fechado antes de ela abrir.
            with os.scandir(pasta) as filhos:
                for filho in filhos:
                    if filho.is_symlink() or partes + (filho.name,) in oficiais:
                        continue
                    antes = stat.S_IMODE(filho.stat(follow_symlinks=False).st_mode)
                    mudar(filho.path, antes, antes & ~0o077)
        mudar(pasta, modo, modo | 0o055)

    for partes in arquivos:
        caminho = os.path.join(raiz, *partes)
        modo = stat.S_IMODE(os.lstat(caminho).st_mode)
        mudar(caminho, modo, modo | (0o555 if modo & stat.S_IXUSR else 0o444))


if __name__ == "__main__":
    main()

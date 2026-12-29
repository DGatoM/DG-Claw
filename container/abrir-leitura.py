"""Abre a leitura do programa dentro da imagem dos agentes, só no que é oficial.

Um clone feito com umask 077 chega com pastas 700 e arquivos 600 de root, e o usuário agente não lê o programa. A lista do
versão pública é gravada pelo instalador (<raiz>/arquivos-oficiais.lista, a saída de `git ls-tree -r -z`), com a impressão
digital de cada arquivo. Só abre o que chegou aqui com o mesmo conteúdo: um web.env particular ou um arquivo que a pessoa
mudou não é aberto.

Uso: abrir-leitura.py <raiz>
"""

import hashlib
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


def impressao(caminho, digital):
    """A impressão digital que o git dá a este conteúdo, no mesmo formato de `digital` (SHA-1, ou SHA-256 se tem 64 letras)."""
    conta = hashlib.sha256() if len(digital) == 64 else hashlib.sha1()
    with open(caminho, "rb") as arquivo:
        conta.update(b"blob %d\0" % os.fstat(arquivo.fileno()).st_size)
        while pedaco := arquivo.read(1 << 20):
            conta.update(pedaco)
    return conta.hexdigest().encode()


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
        linhas = [n for n in arquivo.read().split(b"\0") if n]
    digitais = {}
    for linha in linhas:
        dados, _, nome = linha.partition(b"\t")
        campos = dados.split(b" ")
        if len(campos) != 3 or not nome:
            sys.exit("abrir-leitura: a lista não está no formato esperado; nenhuma permissão foi mudada.")
        digitais[nome] = campos[2]

    # A lista inteira é conferida antes da primeira mudança.
    for nome in digitais:
        if os.path.isabs(nome) or b".." in nome.split(b"/"):
            sys.exit(f"abrir-leitura: a lista tem um caminho recusado ({os.fsdecode(nome)!r}); nenhuma permissão foi mudada.")

    arquivos, pastas = [], {()}
    for nome in [*digitais, b"VERSAO"]:
        partes = tuple(p for p in nome.split(b"/") if p not in (b"", b"."))
        info = olhar(raiz, partes)
        if info is None or not stat.S_ISREG(info.st_mode):
            continue
        # A VERSAO é criada pelo instalador, então não tem impressão na versão pública.
        if nome in digitais and impressao(os.path.join(raiz, *partes), digitais[nome]) != digitais[nome]:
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

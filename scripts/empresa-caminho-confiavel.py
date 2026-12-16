"""Valida caminhos de dados com links administrados pela instalação."""
import collections
import os
from pathlib import Path
import stat
import sys


def conferir(raiz, caminho, esperado):
    fila = collections.deque(caminho.relative_to(raiz).parts)
    atual = raiz
    links = 0
    while fila:
        nome = fila.popleft()
        if nome == "..":
            if atual == raiz:
                return False
            atual = atual.parent
            continue
        atual = atual / nome
        try:
            st = atual.lstat()
        except FileNotFoundError:
            continue
        if st.st_uid != os.geteuid():
            return False
        if stat.S_ISLNK(st.st_mode):
            links += 1
            if links > 40:
                return False
            destino = Path(os.readlink(atual))
            atual = raiz if destino.is_absolute() else atual.parent
            partes = destino.relative_to(raiz).parts if destino.is_absolute() else destino.parts
            fila.extendleft(reversed(partes))
        elif not stat.S_ISDIR(st.st_mode) or st.st_mode & 0o022:
            return False
    return atual == esperado


try:
    sys.exit(0 if conferir(*(Path(arg) for arg in sys.argv[1:])) else 1)
except (OSError, ValueError):
    sys.exit(1)

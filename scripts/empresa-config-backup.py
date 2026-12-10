"""Confere o conteúdo arquivado da configuração e guarda adições de uma tentativa rejeitada."""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import sys
import tarfile

PREFIXO = PurePosixPath("etc/dgclaw")


def membros(tar):
    vistos = set()
    for membro in tar:
        nome = PurePosixPath(membro.name)
        if not nome.is_relative_to(PREFIXO) or ".." in nome.parts or "\n" in membro.name or nome in vistos:
            raise ValueError("caminho de configuração não representável")
        vistos.add(nome)
        yield nome, membro


def hashes(backup):
    resultado = {}
    with tarfile.open(backup / "config.tar.gz", "r:gz") as tar:
        for nome, membro in membros(tar):
            if nome.name == ".agentes.lock" or not (membro.isfile() or membro.islnk()):
                continue
            with tar.extractfile(membro) as fonte:
                h = hashlib.sha256()
                while bloco := fonte.read(1024 * 1024):
                    h.update(bloco)
            resultado[str(nome)] = h.hexdigest()
    return resultado


def conferir(backup):
    linhas = (backup / "MANIFESTO.txt").read_text().splitlines()
    if linhas.count("[sha256]") != 1:
        raise ValueError("seção de hashes")
    anotados = {}
    for linha in linhas[linhas.index("[sha256]") + 1:]:
        if not linha.strip():
            continue
        digest, caminho = linha.split("  ", 1)
        if caminho.startswith(str(PREFIXO) + "/"):
            if caminho in anotados:
                raise ValueError("hash repetido")
            anotados[caminho] = digest
    if not {str(PREFIXO / nome) for nome in ("agentes.json", "dgclaw.env", "web.env")} <= anotados.keys():
        raise ValueError("configuração obrigatória sem hash")
    if anotados != hashes(backup):
        raise ValueError("manifesto divergente")


def inventariar(backup, etc, lista):
    faltantes = set()
    with tarfile.open(backup / "config.tar.gz", "r:gz") as tar:
        for nome, _ in membros(tar):
            prefixo = Path()
            for componente in nome.relative_to(PREFIXO).parts:
                prefixo /= componente
                alvo = etc / prefixo
                if not os.path.lexists(alvo):
                    faltantes.add(str(prefixo))
                    break
                if alvo.is_symlink() and prefixo != nome.relative_to(PREFIXO):
                    raise ValueError("configuração passa por link")
    lista.write_text(json.dumps(sorted(faltantes)))


def recolher(etc, lista, destino):
    destino.mkdir(mode=0o700)
    for indice, nome in enumerate(json.loads(lista.read_text())):
        alvo = etc / nome
        if alvo.parent.resolve() != alvo.parent or not alvo.is_relative_to(etc):
            raise ValueError("diretório de configuração mudou")
        if os.path.lexists(alvo):
            alvo.rename(destino / str(indice))


if __name__ == "__main__":
    try:
        acao, *argumentos = sys.argv[1:]
        args = [Path(a) for a in argumentos]
        if acao == "hashes":
            for nome, valor in sorted(hashes(args[0]).items()):
                print(valor + "  " + nome)
        elif acao == "conferir":
            conferir(*args)
        elif acao == "inventariar":
            inventariar(*args)
        elif acao == "recolher":
            recolher(*args)
        else:
            sys.exit(1)
    except (OSError, TypeError, ValueError, tarfile.TarError, KeyError):
        sys.exit(1)

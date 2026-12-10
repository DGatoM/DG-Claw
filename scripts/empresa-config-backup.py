"""Confere o conteúdo arquivado da configuração e guarda adições de uma tentativa rejeitada."""
import hashlib
import json
import os
import re
from pathlib import Path, PurePosixPath
import sys
import tarfile

PREFIXO = PurePosixPath("etc/dgclaw")
PACOTES = ("admin", "app", "config", "dados", "extras", "transcricoes-admin")


def hashes_dos_pacotes(backup):
    for pacote in PACOTES:
        caminho = backup / (pacote + ".tar.gz")
        if caminho.exists():
            with caminho.open("rb") as arq:
                h = hashlib.sha256()
                while bloco := arq.read(1024 * 1024):
                    h.update(bloco)
                yield "pacote_" + pacote + "_sha256=" + h.hexdigest()


def nome_de_linha(nome):
    return nome and nome.splitlines() == [nome] and nome == nome.strip()



def membros(tar):
    vistos = set()
    for membro in tar:
        nome = PurePosixPath(membro.name)
        if not nome.is_relative_to(PREFIXO) or ".." in nome.parts or not nome_de_linha(membro.name) or nome in vistos:
            raise ValueError("caminho de configuração não representável")
        vistos.add(nome)
        yield nome, membro


def selecionar(pacote, nome):
    if pacote == "config":
        return nome.is_relative_to(PREFIXO) and nome.name != ".agentes.lock"
    if pacote == "admin":
        return str(nome) in ("opt/dgclaw/admin/CLAUDE.md", "opt/dgclaw/admin/AGENTS.md")
    if str(nome) == "var/lib/dgclaw/web/sessoes.json":
        return True
    return re.fullmatch(r"var/lib/dgclaw/agentes/[^/]+/(?:cofre/cofre\.env|"
                        r"home/(?:[^/]+\.md|memory/[^/]+\.md|\.plataforma/identidade\.md|\.dgclaw/self-crons\.json))",
                        str(nome)) is not None


def hashes(backup):
    resultado = {}
    for pacote in ("config", "admin", "dados"):
        caminho = backup / (pacote + ".tar.gz")
        if pacote != "config" and not caminho.exists():
            continue
        with tarfile.open(caminho, "r:gz") as tar:
            entradas = membros(tar) if pacote == "config" else ((PurePosixPath(m.name), m) for m in tar)
            for nome, membro in entradas:
                if not selecionar(pacote, nome) or not (membro.isfile() or membro.islnk()):
                    continue
                if str(nome) in resultado or not nome_de_linha(str(nome)):
                    raise ValueError("entrada de manifesto ambígua")
                with tar.extractfile(membro) as fonte:
                    h = hashlib.sha256()
                    while bloco := fonte.read(1024 * 1024):
                        h.update(bloco)
                resultado[str(nome)] = h.hexdigest()
    return resultado


def agentes(backup):
    with tarfile.open(backup / "config.tar.gz", "r:gz") as tar:
        try:
            arq = tar.getmember(str(PREFIXO / "agentes.json"))
        except KeyError:
            return []
        if not arq.isfile() or arq.size > 16 * 1024 * 1024:
            raise ValueError("registro inválido")
        with tar.extractfile(arq) as f:
            registro = json.load(f)
    slugs = [a["slug"] for a in registro["agentes"] if a.get("tipo") == "agente"]
    if len(slugs) != len(set(slugs)) or any(not re.fullmatch(r"[a-z0-9][a-z0-9-]*", n) for n in slugs):
        raise ValueError("registro ambíguo")
    return slugs


def conferir(backup, manifesto=None):
    linhas = (manifesto or backup / "MANIFESTO.txt").read_text().splitlines()
    if linhas.count("[sha256]") != 1:
        raise ValueError("seção de hashes")
    metadados = linhas[:linhas.index("[sha256]")]
    pacotes = [l for l in metadados if l.startswith("pacote_")]
    if "integridade_pacotes=1" in metadados or pacotes:
        if sorted(pacotes) != sorted(hashes_dos_pacotes(backup)):
            raise ValueError("integridade dos pacotes")
    app = [l for l in metadados if l.startswith("app_tar_gz_sha256=")]
    if (backup / "app.tar.gz").exists() and not pacotes and not app:
        raise ValueError("programa sem hash legado")
    if app:
        with (backup / "app.tar.gz").open("rb") as arq:
            h = hashlib.sha256()
            while bloco := arq.read(1024 * 1024):
                h.update(bloco)
        if app != ["app_tar_gz_sha256=" + h.hexdigest()]:
            raise ValueError("integridade do programa")
    if [l for l in metadados if l.startswith("agentes=")] != ["agentes=" + ",".join(agentes(backup))]:
        raise ValueError("registro diferente do manifesto")
    anotados = {}
    for linha in linhas[len(metadados) + 1:]:
        if not linha.strip():
            continue
        digest, caminho = linha.split("  ", 1)
        if caminho in anotados or not re.fullmatch("[0-9a-f]{64}", digest):
            raise ValueError("hash inválido")
        anotados[caminho] = digest
    obrigatorios = {str(PREFIXO / nome) for nome in ("agentes.json", "dgclaw.env", "web.env")}
    arquivados = hashes(backup)
    if not obrigatorios <= arquivados.keys() or any(anotados.get(n) != h for n, h in arquivados.items()):
        raise ValueError("manifesto divergente")
    extras = anotados.keys() - arquivados.keys()
    # Backups antigos --sem-casas registravam também arquivos da casa que não estavam no tar.
    if any("casas_dos_agentes_no_backup=nao" not in metadados or not re.fullmatch(
            r"var/lib/dgclaw/agentes/[^/]+/home/.+", nome) for nome in extras):
        raise ValueError("hash sem arquivo")



def inventariar(backup, etc, lista):
    etc = etc.resolve(strict=True)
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
    etc = etc.resolve(strict=True)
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
        if acao == "pacotes":
            print("\n".join(hashes_dos_pacotes(args[0])))
        elif acao == "hashes":
            for nome, valor in sorted(hashes(args[0]).items()):
                print(valor + "  " + nome)
        elif acao == "agentes":
            print(",".join(agentes(args[0])))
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

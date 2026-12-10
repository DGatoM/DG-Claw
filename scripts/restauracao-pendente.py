"""Journal local dos nomes introduzidos ao extrair um backup. Não segue links."""
import errno
import json
import os
import secrets
import stat
import sys
import tarfile
from contextlib import ExitStack
from pathlib import Path, PurePosixPath

DIR = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY


def caminho(nome):
    p = PurePosixPath(nome)
    if p.is_absolute() or not p.parts or ".." in p.parts:
        raise ValueError("caminho fora da raiz")
    return p


def inventario(raiz, pacote, bases):
    folhas, diretorios = set(), set()
    for tipo, permitidos in bases.items():
        arq = pacote / (tipo + ".tar.gz")
        if not arq.exists():
            continue
        links, itens = set(), []
        with tarfile.open(arq, 'r|gz') as tar:
            for item in tar:
                p = caminho(item.name)
                if not any(p.is_relative_to(base) for base in permitidos):
                    raise ValueError("pacote fora dos diretórios configurados")
                itens.append((p, item.isdir()))
                if not item.isdir():
                    links.add(p)
        for p, diretorio in itens:
            if not links.isdisjoint(p.parents):
                raise ValueError("diretório arquivado ambíguo")
            with ExitStack() as pilha:
                pai = raiz
                ausente = False
                for i, nome in enumerate(p.parts):
                    rel = str(PurePosixPath(*p.parts[:i + 1]))
                    if not ausente:
                        try:
                            modo = os.stat(nome, dir_fd=pai, follow_symlinks=False).st_mode
                        except FileNotFoundError:
                            ausente = True
                        else:
                            if i < len(p.parts) - 1:
                                pai = os.open(nome, DIR, dir_fd=pai)
                                pilha.callback(os.close, pai)
                            elif diretorio != stat.S_ISDIR(modo):
                                raise ValueError("o tipo do destino mudou")
                    if ausente:
                        (diretorios if diretorio or i < len(p.parts) - 1 else folhas).add(rel)
    return {"folhas": sorted(folhas), "diretorios": sorted(diretorios, key=lambda n: n.count("/"), reverse=True)}


def recolher(raiz, pasta, registro):
    # A quarentena em outro volume fica no primeiro ancestral protegido desse volume.
    # rename não copia nem segue o conteúdo do arquivo, e a recuperação pode ser repetida.
    for diretorio, nomes in ((False, registro["folhas"]), (True, registro["diretorios"])):
        for indice, nome in enumerate(nomes):
            p = caminho(nome)
            with ExitStack() as pilha:
                pai = raiz
                ancestrais = [pai]
                try:
                    for parte in p.parts[:-1]:
                        pai = os.open(parte, DIR, dir_fd=pai)
                        pilha.callback(os.close, pai)
                        ancestrais.append(pai)
                    alvo = os.stat(p.name, dir_fd=pai, follow_symlinks=False)
                    if diretorio:
                        if not stat.S_ISDIR(alvo.st_mode):
                            raise ValueError("diretório substituído")
                        try:
                            os.rmdir(p.name, dir_fd=pai)
                        except OSError as exc:
                            if exc.errno != errno.ENOTEMPTY:
                                raise
                        continue
                    if stat.S_ISDIR(alvo.st_mode):
                        raise ValueError("arquivo substituído por diretório")
                    base = next((fd for fd in [pasta, *ancestrais] if os.fstat(fd).st_dev == alvo.st_dev), None)
                    if base is None or not protegido(base):
                        raise ValueError("volume sem diretório protegido para quarentena")
                    reserva = ".dgclaw-recuperacao-" + registro["id"]
                    try:
                        os.mkdir(reserva, 0o700, dir_fd=base)
                    except FileExistsError:
                        pass
                    q = os.open(reserva, DIR, dir_fd=base)
                    pilha.callback(os.close, q)
                    if not protegido(q) or os.fstat(q).st_mode & 0o077:
                        raise ValueError("quarentena sem proteção")
                    # Um arquivo novo pode ter aparecido depois de uma retomada.
                    dest = str(indice) + "-" + secrets.token_hex(8)
                    os.rename(p.name, dest, src_dir_fd=pai, dst_dir_fd=q)
                    os.fsync(q)
                    os.fsync(pai)
                except FileNotFoundError:
                    continue


def protegido(fd):
    st = os.fstat(fd)
    return st.st_uid == os.geteuid() and not st.st_mode & 0o022


def executar(acao, raiz, area, backup, *extras):
    with ExitStack() as pilha:
        r = os.open(raiz, DIR)
        pilha.callback(os.close, r)
        d = os.open(area, DIR)
        pilha.callback(os.close, d)
        if not protegido(d):
            raise ValueError("pasta sem proteção")
        st = os.fstat(d)
        arquivo = area.parent / f".restauracao-pendente-{st.st_dev}-{st.st_ino}"
        if acao in ("recuperar", "concluir") and not arquivo.exists():
            return
        if acao in ("iniciar", "iniciar-empresa"):
            dados = [caminho("var/lib/dgclaw")]
            if acao == "iniciar-empresa":
                base = caminho(extras[0])
                extras = extras[1:]
                dados.extend(base / item for item in ("empresa", "empresa.chave", "donos.json"))
            bases = {"config": [caminho("etc/dgclaw")], "admin": [caminho("opt/dgclaw/admin")],
                     "dados": dados, "extras": [caminho(p) for p in extras]}
            registro = inventario(r, backup, bases)
            registro["id"] = secrets.token_hex(16)
            registro["ligados"] = sys.stdin.read().split()
            registro["pasta"] = str(area)
            if arquivo.exists():
                raise ValueError("registro de recuperação já existe")
            tmp = arquivo.with_suffix(".tmp")
            with tmp.open("x") as arq:
                json.dump(registro, arq)
                arq.flush()
                os.fsync(arq.fileno())
            tmp.rename(arquivo)
        elif acao == "recuperar":
            with arquivo.open() as arq:
                registro = json.load(arq)
                if registro["pasta"] != str(area):
                    raise ValueError("identidade do backup anterior mudou")
                recolher(r, d, registro)
                print(" ".join(registro["ligados"]))
        elif acao == "concluir":
            arquivo.rename(area / "restauracao-concluida.json")
        else:
            raise ValueError("ação inválida")
        os.fsync(d)
        pai = os.open(area.parent, DIR)
        try:
            os.fsync(pai)
        finally:
            os.close(pai)


if __name__ == "__main__":
    try:
        executar(sys.argv[1], *(Path(p) for p in sys.argv[2:5]), *sys.argv[5:])
    except (OSError, ValueError, KeyError, tarfile.TarError):
        sys.exit("A recuperação parou. Confira os pacotes, os diretórios e o backup de antes de restaurar.")

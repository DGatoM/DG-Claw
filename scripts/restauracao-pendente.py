"""Guarda a identidade das adições antes de publicá-las durante uma restauração."""
import ctypes
import errno
import json
import os
import secrets
import shutil
import stat
import sys
import tarfile
from contextlib import ExitStack
from pathlib import Path, PurePosixPath

DIR = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY


def relativo(nome):
    p = PurePosixPath(nome)
    if p.is_absolute() or not p.parts or ".." in p.parts or len(nome.splitlines()) != 1 or nome.endswith(("\n", "\r")):
        raise ValueError("caminho inválido")
    return p


def protegido(fd):
    st = os.fstat(fd)
    return st.st_uid == os.geteuid() and not st.st_mode & 0o022


def abrir(pilha, nome, pai=None):
    fd = os.open(nome, DIR, dir_fd=pai)
    pilha.callback(os.close, fd)
    return fd


def montagem(fd):
    for l in Path(f"/proc/self/fdinfo/{fd}").read_text().splitlines():
        if l.startswith("mnt_id:"):
            return l.split()[1]
    raise ValueError("montagem desconhecida")


def caminho_pai(pilha, raiz, p, parcial=False):
    pais = [raiz]
    for n in p.parts[:-1]:
        try:
            pais.append(abrir(pilha, n, pais[-1]))
        except FileNotFoundError:
            if parcial:
                break
            raise
    return pais


def trocar_sem_substituir(pai, nome, outro, destino):
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renameat2(pai, os.fsencode(nome), outro, os.fsencode(destino), 1):
        codigo = ctypes.get_errno()
        raise OSError(codigo, os.strerror(codigo))


def pasta_privada(pilha, pais, area, registro):
    m = montagem(pais[-1])
    base = next(fd for fd in [area, *pais] if montagem(fd) == m)
    if not protegido(base):
        raise ValueError("montagem sem raiz protegida")
    nome = ".dgclaw-recuperacao-" + registro["id"]
    try:
        os.mkdir(nome, 0o700, dir_fd=base)
    except FileExistsError:
        pass
    q = abrir(pilha, nome, base)
    if not protegido(q) or os.fstat(q).st_mode & 0o077:
        raise ValueError("quarentena sem proteção")
    return q


def registrar(raiz, area, origem, bases, registro, geridos):
    itens = registro["itens"]
    for pacote, permitidos in bases.items():
        arq = origem / (pacote + ".tar.gz")
        if not arq.exists():
            continue
        folhas, membros, regulares, links = set(), set(), set(), []
        with tarfile.open(arq, 'r|gz') as tar:
            for m in tar:
                p = relativo(m.name)
                if not any(p.is_relative_to(b) for b in permitidos) or p in membros:
                    raise ValueError("membro fora da base ou duplicado")
                membros.add(p)
                if not (m.isdir() or m.isreg() or m.issym() or m.islnk()):
                    raise ValueError("tipo de arquivo sem suporte")
                if not m.isdir():
                    folhas.add(p)
                if m.isreg():
                    regulares.add(p)
                if m.islnk():
                    links.append(relativo(m.linkname))
                if any(p.is_relative_to(g) for g in geridos):
                    continue
                with ExitStack() as pilha:
                    pais = caminho_pai(pilha, raiz, p, True)
                    pai = pais[-1]
                    if len(pais) == len(p.parts):
                        try:
                            presente = os.stat(p.name, dir_fd=pai, follow_symlinks=False)
                        except FileNotFoundError:
                            pass
                        else:
                            if m.isdir() != stat.S_ISDIR(presente.st_mode):
                                raise ValueError("tipo do destino incompatível")
                            continue
                    q = pasta_privada(pilha, pais, area, registro)
                    for i in range(len(pais), len(p.parts) + 1):
                        n = str(PurePosixPath(*p.parts[:i]))
                        if n in itens:
                            continue
                        tipo = "dir" if i < len(p.parts) or m.isdir() else "link" if m.islnk() else "folha"
                        item = {"tipo": tipo, "slot": str(len(itens)), "pasta": os.readlink(f"/proc/self/fd/{q}")}
                        item["quarentena"] = [os.fstat(q).st_dev, os.fstat(q).st_ino]
                        itens[n] = item
                        slot = "orig-" + item["slot"]
                        if tipo == "link":
                            item["alvo"] = str(relativo(m.linkname))
                            continue
                        if tipo == "dir":
                            os.mkdir(slot, 0o755, dir_fd=q)
                        elif m.issym():
                            os.symlink(m.linkname, slot, dir_fd=q)
                        else:
                            with tar.extractfile(m) as fonte, os.fdopen(os.open(slot, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=q), 'wb') as dest:
                                shutil.copyfileobj(fonte, dest, 1024 * 1024)
                                dest.flush()
                                os.fsync(dest.fileno())
                        if tipo != "dir":
                            if os.geteuid() == 0:
                                os.chown(slot, m.uid, m.gid, dir_fd=q, follow_symlinks=False)
                            if not m.issym():
                                os.chmod(slot, m.mode & 0o7777, dir_fd=q)
                            os.utime(slot, (m.mtime, m.mtime), dir_fd=q, follow_symlinks=False)
                        st = os.stat(slot, dir_fd=q, follow_symlinks=False)
                        item["identidade"] = [st.st_dev, st.st_ino]
                        os.fsync(q)
        if any(not folhas.isdisjoint(p.parents) for p in membros) or any(p not in regulares for p in links):
            raise ValueError("membro ou hardlink fora do pacote")


def mesmo(pai, nome, identidade):
    try:
        st = os.stat(nome, dir_fd=pai, follow_symlinks=False)
    except FileNotFoundError:
        return False
    return [st.st_dev, st.st_ino] == identidade


def operar(acao, raiz, registro):
    itens = registro["itens"]
    pastas = {}
    for nome in sorted(itens, key=lambda n: len(relativo(n).parts), reverse=acao == "recuperar"):
        item = itens[nome]
        tipo, n = item["tipo"], item["slot"]
        slot = "orig-" + n
        p = relativo(nome)
        with ExitStack() as pilha:
            q = abrir(pilha, item["pasta"])
            if not protegido(q) or [os.fstat(q).st_dev, os.fstat(q).st_ino] != item["quarentena"]:
                raise ValueError("quarentena sem proteção")
            if acao == "concluir":
                pastas[item["pasta"]] = item["quarentena"]
                try:
                    (os.rmdir if tipo == "dir" else os.unlink)(slot, dir_fd=q)
                except FileNotFoundError:
                    pass
                continue
            try:
                pai = caminho_pai(pilha, raiz, p)[-1]
            except FileNotFoundError:
                if acao == "recuperar":
                    continue
                raise
            if acao == "publicar" and tipo != "link":
                if tipo == "dir":
                    trocar_sem_substituir(q, slot, pai, p.name)
                else:
                    os.link(slot, p.name, src_dir_fd=q, dst_dir_fd=pai, follow_symlinks=False)
            if acao == "hardlinks" and tipo == "link":
                alvo = relativo(item["alvo"])
                src = caminho_pai(pilha, raiz, alvo)[-1]
                if not stat.S_ISREG(os.stat(alvo.name, dir_fd=src, follow_symlinks=False).st_mode):
                    raise ValueError("alvo do hardlink não é regular")
                os.link(alvo.name, slot, src_dir_fd=src, dst_dir_fd=q, follow_symlinks=False)
                os.fsync(q)
                os.link(slot, p.name, src_dir_fd=q, dst_dir_fd=pai, follow_symlinks=False)
            if acao == "recuperar":
                if tipo == "dir":
                    if mesmo(pai, p.name, item["identidade"]):
                        try:
                            os.rmdir(p.name, dir_fd=pai)
                        except OSError as exc:
                            if exc.errno != errno.ENOTEMPTY:
                                raise
                    continue
                try:
                    st = os.stat(slot, dir_fd=q, follow_symlinks=False)
                except FileNotFoundError:
                    continue
                identidade = [st.st_dev, st.st_ino]
                dest = "recolhido-" + n
                if not mesmo(q, dest, identidade) and mesmo(pai, p.name, identidade):
                    trocar_sem_substituir(pai, p.name, q, dest)
                try:
                    os.stat(dest, dir_fd=q, follow_symlinks=False)
                except FileNotFoundError:
                    continue
                if not mesmo(q, dest, identidade):
                    trocar_sem_substituir(q, dest, pai, p.name)
                    raise ValueError("o destino mudou durante a recuperação")
            os.fsync(pai)
            os.fsync(q)

    for caminho, identidade in pastas.items():
        pasta = Path(caminho)
        with ExitStack() as pilha:
            pai = abrir(pilha, pasta.parent)
            if mesmo(pai, pasta.name, identidade):
                try:
                    os.rmdir(pasta.name, dir_fd=pai)
                    os.fsync(pai)
                except OSError as exc:
                    if exc.errno != errno.ENOTEMPTY:
                        raise


def executar(acao, raiz, area, origem, *extras):
    with ExitStack() as pilha:
        r, d = abrir(pilha, raiz), abrir(pilha, area)
        if not protegido(d):
            raise ValueError("pasta sem proteção")
        st = os.fstat(d)
        arquivo = area.parent / f".restauracao-pendente-{st.st_dev}-{st.st_ino}"
        if acao in ("iniciar", "iniciar-empresa"):
            if arquivo.exists():
                raise ValueError("registro de recuperação já existe")
            dados = [relativo("var/lib/dgclaw")]
            geridos = []
            if acao == "iniciar-empresa":
                base, *extras = extras
                geridos = [relativo(base) / parte for parte in ("empresa", "empresa.chave", "donos.json")]
                dados.extend(geridos)
                geridos.append(relativo("etc/dgclaw/logins.d"))
            bases = {"config": [relativo("etc/dgclaw")], "admin": [relativo("opt/dgclaw/admin")],
                     "dados": dados, "extras": [relativo(p) for p in extras]}
            reg = {"modo": acao, "id": secrets.token_hex(16), "itens": {}, "ligados": sys.stdin.read().split(), "pasta": str(area)}
            registrar(r, d, origem, bases, reg, geridos)
            with (area / "adicoes-lista").open("x") as lista:
                for n, item in reg["itens"].items():
                    if item["tipo"] != "dir":
                        lista.write(n + "\n")
            tmp = area / ".registro-em-preparo"
            with tmp.open("x") as arq:
                json.dump(reg, arq)
                arq.flush()
                os.fsync(arq.fileno())
            tmp.rename(arquivo)
        elif arquivo.exists():
            reg = json.loads(arquivo.read_text())
            if reg["pasta"] != str(area) or acao not in ("recuperar","publicar","hardlinks","concluir","estado","ligados"):
                raise ValueError("registro inválido")
            if acao == "estado":
                print(reg["modo"])
                return
            if acao == "ligados":
                print(" ".join(reg["ligados"]))
                return
            operar(acao, r, reg)
            if acao == "recuperar":
                print(" ".join(reg["ligados"]))
            if acao == "concluir":
                arquivo.rename(area / "restauracao-concluida.json")
        os.fsync(d)
        os.fsync(abrir(pilha, area.parent))


if __name__ == "__main__":
    try:
        executar(sys.argv[1], *(Path(p) for p in sys.argv[2:5]), *sys.argv[5:])
    except (OSError, ValueError, KeyError, tarfile.TarError):
        sys.exit("A recuperação parou. Confira os pacotes, os diretórios e o backup de antes de restaurar.")

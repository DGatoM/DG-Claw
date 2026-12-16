"""Reserva IDs subordinados para o namespace automático do Podman executado pelo root."""
import ctypes
import fcntl
import grp
import os
import pwd
import stat
import sys
from contextlib import ExitStack
from pathlib import Path

BLOCO = 65536


def reservar(etc):
    if etc != Path("/etc"):
        # DGCLAW_RAIZ também aceita uma raiz de instalação ainda vazia.
        etc.mkdir(mode=0o755, exist_ok=True)
    with ExitStack() as pilha:
        diretorio = os.open(etc, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        pilha.callback(os.close, diretorio)
        estado_diretorio = os.fstat(diretorio)
        if estado_diretorio.st_uid != os.geteuid() or estado_diretorio.st_mode & 0o022:
            raise ValueError("diretório de identidades sem proteção")
        real = os.path.samestat(estado_diretorio, os.stat("/etc"))
        if real:
            libc = ctypes.CDLL(None)
            if libc.lckpwdf() != 0:
                raise ValueError("cadastro de identidades ocupado")
            pilha.callback(libc.ulckpwdf)
        try:
            nss_fd = os.open("nsswitch.conf", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=diretorio)
        except FileNotFoundError:
            nss_fd = None
        if nss_fd is not None:
            nss = pilha.enter_context(os.fdopen(nss_fd, "rb"))
            conf = os.fstat(nss_fd)
            if not stat.S_ISREG(conf.st_mode) or conf.st_uid != os.geteuid() or conf.st_mode & 0o022:
                raise ValueError("fonte de IDs sem proteção")
            for linha in nss:
                nome, _, fontes = linha.partition(b":")
                if nome.strip() == b"subid" and fontes.split(b"#")[0].split() != [b"files"]:
                    raise ValueError("a fonte de IDs subordinados é externa")
        ocupados, reservados = [], []
        usuarios, grupos = (pwd.getpwall(), grp.getgrall()) if real else ([], [])
        ids_host = {"subuid": {u.pw_uid for u in usuarios} | {0}, "subgid": {g.gr_gid for g in grupos} | {u.pw_gid for u in usuarios} | {0}}
        faltam = []
        ausentes = []
        flags = os.O_NOFOLLOW | os.O_RDWR | os.O_NONBLOCK
        for nome in ("subuid", "subgid"):
            try:
                fd = os.open(nome, flags, dir_fd=diretorio)
            except FileNotFoundError:
                ausentes.append(nome)
                continue
            arquivo = pilha.enter_context(os.fdopen(fd, "r+b"))
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_uid != os.geteuid() or st.st_mode & 0o022:
                raise ValueError("cadastro de IDs sem proteção")
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            conteudo = arquivo.read()
            atende = False
            faixas = []
            for linha in conteudo.splitlines():
                if not linha.strip() or linha.lstrip().startswith(b"#"):
                    continue
                titular, primeiro, numero = linha.split(b":")
                inicio, tamanho = int(primeiro), int(numero)
                if not titular or inicio < 0 or tamanho < 1 or inicio + tamanho > 2**32:
                    raise ValueError("faixa de IDs inválida")
                faixas.append((inicio, inicio + tamanho, titular))
                if titular == b"containers" and (inicio < 65536 or any(inicio <= i < inicio + tamanho for i in ids_host[nome])):
                    raise ValueError("reserva sobreposta a identidades do host")
                if titular == b"containers" and tamanho >= BLOCO:
                    reservados.append(inicio)
                    atende = True
                else:
                    ocupados.append((inicio, inicio + tamanho))
            limite_outros = limite_containers = 0
            for primeiro, fim, titular in sorted(faixas):
                if titular == b"containers":
                    if primeiro < max(limite_containers, limite_outros):
                        raise ValueError("sobreposição na reserva do Podman")
                    limite_containers = fim
                else:
                    if primeiro < limite_containers:
                        raise ValueError("reserva do Podman sobreposta")
                    limite_outros = max(fim, limite_outros)
            if not atende:
                faltam.append((arquivo, bool(conteudo) and not conteudo.endswith(b"\n")))
        if real:
            if any(u.pw_name == "containers" for u in usuarios) or any(g.gr_name == "containers" for g in grupos):
                raise ValueError("identidade local já usa o nome reservado containers")
            ids = ids_host["subuid"] | ids_host["subgid"]
            ocupados.extend((i, i + 1) for i in ids)
        if not faltam and not ausentes:
            return
        # Em uma reserva parcial, complete a segunda tabela com o mesmo bloco se ele continuar livre.
        inicio = next((a for a in reservados if all(a + BLOCO <= x or a >= y for x, y in ocupados)), 100000)
        for a, b in sorted(ocupados):
            if inicio < b and inicio + BLOCO > a:
                inicio += ((b - inicio + BLOCO - 1) // BLOCO) * BLOCO
        if inicio + BLOCO >= 2**32:
            raise ValueError("sem bloco livre de 65536 IDs")
        # Segure todas as tabelas preexistentes antes de materializar as ausentes.
        for nome in ausentes:
            fd = os.open(nome, flags | os.O_CREAT | os.O_EXCL, 0o644, dir_fd=diretorio)
            arquivo = pilha.enter_context(os.fdopen(fd, "r+b"))
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            faltam.append((arquivo, False))
        for arquivo, precisa_quebra in faltam:
            arquivo.write((b"\n" if precisa_quebra else b"") + f"containers:{inicio}:{BLOCO}\n".encode())
            arquivo.flush()
            os.fsync(arquivo.fileno())
        if ausentes:
            os.fsync(diretorio)


if __name__ == "__main__":
    try:
        reservar(Path(sys.argv[1]))
    except BlockingIOError:
        sys.exit("Cadastro de IDs subordinados em uso. Aguarde o outro processo e tente de novo.")
    except (OSError, ValueError):
        sys.exit("Confira /etc/subuid e /etc/subgid: use arquivos regulares protegidos, sem links e com faixas livres. Em /etc/nsswitch.conf, a fonte subid deve ser local (files).")

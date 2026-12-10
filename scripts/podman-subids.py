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
        real = os.path.samestat(os.fstat(diretorio), os.stat("/etc"))
        if real:
            libc = ctypes.CDLL(None)
            if libc.lckpwdf() != 0:
                raise ValueError("cadastro de identidades ocupado")
            pilha.callback(libc.ulckpwdf)
        nss = Path(f"/proc/self/fd/{diretorio}/nsswitch.conf")
        if nss.exists():
            for linha in nss.read_text().splitlines():
                nome, _, fontes = linha.partition(":")
                if nome.strip() == "subid" and fontes.split("#")[0].split() != ["files"]:
                    raise ValueError("a fonte de IDs subordinados é externa")
        ocupados, reservados = [], []
        usuarios, grupos = (pwd.getpwall(), grp.getgrall()) if real else ([], [])
        ids_host = {"subuid": {u.pw_uid for u in usuarios} | {0}, "subgid": {g.gr_gid for g in grupos} | {u.pw_gid for u in usuarios} | {0}}
        faltam = []
        for nome in ("subuid", "subgid"):
            fd = os.open(nome, os.O_NOFOLLOW | os.O_RDWR | os.O_CREAT | os.O_NONBLOCK, 0o644, dir_fd=diretorio)
            arquivo = pilha.enter_context(os.fdopen(fd, "r+b"))
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o022:
                raise ValueError("cadastro de IDs sem proteção")
            fcntl.flock(fd, fcntl.LOCK_EX)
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
        if not faltam:
            return
        # Em uma reserva parcial, complete a segunda tabela com o mesmo bloco se ele continuar livre.
        inicio = next((a for a in reservados if all(a + BLOCO <= x or a >= y for x, y in ocupados)), 100000)
        for a, b in sorted(ocupados):
            if inicio < b and inicio + BLOCO > a:
                inicio += ((b - inicio + BLOCO - 1) // BLOCO) * BLOCO
        if inicio + BLOCO >= 2**32:
            raise ValueError("sem bloco livre de 65536 IDs")
        for arquivo, precisa_quebra in faltam:
            arquivo.write((b"\n" if precisa_quebra else b"") + f"containers:{inicio}:{BLOCO}\n".encode())
            arquivo.flush()
            os.fsync(arquivo.fileno())


if __name__ == "__main__":
    try:
        reservar(Path(sys.argv[1]))
    except (OSError, ValueError):
        sys.exit("Confira as permissões, a fonte e as faixas livres em /etc/subuid e /etc/subgid para o Podman.")

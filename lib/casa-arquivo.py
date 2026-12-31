"""Le, grava e ajusta arquivos e pastas dentro da casa de um agente, sempre por descritor e sem seguir link.

Uso: python3 -I casa-arquivo.py <op> <base> <rel> ...
  gravar  <base> <rel> <modo> [--dono U:G] [--se-novo]   conteudo pelo STDIN; troca o arquivo de uma vez
  pasta   <base> <rel> <modo|-> [--dono U:G]             cria a pasta (e as de cima) e ajusta
  acrescentar <base> <rel> <modo> [--dono U:G]           soma a stdin ao fim do arquivo; cria com esse modo se faltar
  ajustar <base> <rel> <modo|-> [--dono U:G]             modo e dono de um arquivo que ja existe; com modo -, tambem pasta
  ler     <base> <rel>                                   imprime o arquivo (ate 16 MiB)
  sha     <base> <rel>                                   imprime o sha256 do arquivo (ate 256 MiB)
<base> e a pasta do agente (/var/lib/dgclaw/agentes/<slug>); <rel> e o caminho abaixo dela. Cada parte de <rel> e
aberta a partir da pasta anterior, e um link no lugar de uma pasta ou de um arquivo faz a operacao parar.
Saida: 0 certo | 3 nao existe (ler, sha e ajustar) | 4 recusa (link, tipo ou tamanho) | 1 erro (causa no stderr)
"""
import errno
import hashlib
import os
import secrets
import stat
import sys

MAX_SHA = 256 * 1024 * 1024
MAX_LEITURA = 16 * 1024 * 1024
PASTA = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
ARQUIVO = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC


class Recusa(Exception):
    pass


class Ausente(Exception):
    pass


def partes(rel):
    p = rel.split("/")
    if rel.startswith("/") or any(x in ("", ".", "..") for x in p):
        raise Recusa("caminho invalido dentro da casa: %r" % rel)
    return p


def abrir_pasta(pai, nome, criar):
    """Abre a subpasta <nome> de <pai>, sem seguir link. Com criar, faz a que falta (755)."""
    nova = False
    if criar:
        try:
            os.mkdir(nome, 0o755, dir_fd=pai)
            nova = True
        except FileExistsError:
            pass
    try:
        fd = os.open(nome, PASTA, dir_fd=pai)
    except FileNotFoundError:
        raise Ausente(nome)
    except OSError as e:
        if e.errno in (errno.ELOOP, errno.ENOTDIR):
            raise Recusa("'%s' e um link ou nao e uma pasta" % nome)
        raise
    if nova:
        os.fchmod(fd, 0o755)
    return fd


def descer(base, nomes, criar=False):
    try:
        fd = os.open(base, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    except FileNotFoundError:
        raise Ausente(base)
    for nome in nomes:
        novo = abrir_pasta(fd, nome, criar)
        os.close(fd)
        fd = novo
    return fd


def ajustar_fd(fd, modo, dono):
    # O dono vai primeiro: o chown apaga bits de modo.
    if dono:
        os.fchown(fd, dono[0], dono[1])
    if modo is not None:
        os.fchmod(fd, modo)


def abrir_arquivo(pasta, nome):
    try:
        fd = os.open(nome, ARQUIVO, dir_fd=pasta)
    except FileNotFoundError:
        raise Ausente(nome)
    except OSError as e:
        if e.errno in (errno.ELOOP, errno.ENXIO):
            raise Recusa("'%s' e um link ou nao e um arquivo comum" % nome)
        if e.errno == errno.EAGAIN:
            raise Recusa("'%s' esta reservado por outro programa" % nome)
        raise
    st = os.fstat(fd)
    if not stat.S_ISREG(st.st_mode):
        raise Recusa("'%s' nao e um arquivo comum" % nome)
    return fd, st


def conferir_publicado(base, pastas, nome, fd):
    # Sucesso quer dizer: neste instante, descendo de novo desde a base, o nome e o arquivo que foi escrito aqui.
    pasta = descer(base, pastas)
    escrito = os.fstat(fd)
    try:
        la = os.stat(nome, dir_fd=pasta, follow_symlinks=False)
    except FileNotFoundError:
        la = None
    if la is None or (la.st_dev, la.st_ino) != (escrito.st_dev, escrito.st_ino):
        raise Recusa("'%s' foi trocado por outro arquivo durante a gravacao" % nome)


def gravar(base, rel, modo, dono, se_novo):
    dados = sys.stdin.buffer.read()
    *pastas, nome = partes(rel)
    pasta = descer(base, pastas, criar=True)
    try:
        atual = os.stat(nome, dir_fd=pasta, follow_symlinks=False)
    except FileNotFoundError:
        atual = None
    if atual is not None:
        if not stat.S_ISREG(atual.st_mode):
            raise Recusa("o destino '%s' e um link ou nao e um arquivo comum" % nome)
        if se_novo:
            return
    tmp = ".%s.%s" % (nome[:100], secrets.token_hex(8))
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600, dir_fd=pasta)
    try:
        resto = memoryview(dados)
        while resto:
            resto = resto[os.write(fd, resto):]
        ajustar_fd(fd, modo, dono)
        os.fsync(fd)
        if se_novo:
            # O link nao substitui: se o arquivo nasceu nesse meio tempo, fica o que ja esta la.
            try:
                os.link(tmp, nome, src_dir_fd=pasta, dst_dir_fd=pasta, follow_symlinks=False)
            except FileExistsError:
                if not stat.S_ISREG(os.stat(nome, dir_fd=pasta, follow_symlinks=False).st_mode):
                    raise Recusa("o destino '%s' e um link ou nao e um arquivo comum" % nome)
            else:
                conferir_publicado(base, pastas, nome, fd)
            os.unlink(tmp, dir_fd=pasta)
        else:
            os.rename(tmp, nome, src_dir_fd=pasta, dst_dir_fd=pasta)
            conferir_publicado(base, pastas, nome, fd)
    except BaseException:
        try:
            os.unlink(tmp, dir_fd=pasta)
        except FileNotFoundError:
            pass
        raise


def acrescentar(base, rel, modo, dono):
    dados = sys.stdin.buffer.read()
    *pastas, nome = partes(rel)
    pasta = descer(base, pastas, criar=True)
    flags = os.O_WRONLY | os.O_APPEND | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
    try:
        fd = os.open(nome, flags | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=pasta)
        ajustar_fd(fd, modo, dono)
    except FileExistsError:
        fd = os.open(nome, flags, dir_fd=pasta)
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise Recusa("'%s' nao e um arquivo comum" % nome)
        ajustar_fd(fd, None, dono)
    resto = memoryview(dados)
    while resto:
        resto = resto[os.write(fd, resto):]


def pasta_op(base, rel, modo, dono):
    fd = descer(base, partes(rel), criar=True)
    ajustar_fd(fd, modo, dono)


def ajustar(base, rel, modo, dono):
    *pastas, nome = partes(rel)
    pasta = descer(base, pastas)
    if modo is None:
        try:
            ajustar_fd(os.open(nome, PASTA, dir_fd=pasta), None, dono)
            return
        except OSError as e:
            if e.errno not in (errno.ENOTDIR, errno.ELOOP, errno.ENOENT):
                raise
    fd, _ = abrir_arquivo(pasta, nome)
    ajustar_fd(fd, modo, dono)


def sha(base, rel):
    *pastas, nome = partes(rel)
    fd, st = abrir_arquivo(descer(base, pastas), nome)
    if st.st_size > MAX_SHA:
        raise Recusa("'%s' passa de 256 MiB" % nome)
    h = hashlib.sha256()
    # So ate o tamanho de quando abriu: um arquivo que nao para de crescer nao prende o comando.
    falta = st.st_size
    while falta > 0:
        bloco = os.read(fd, min(falta, 1 << 20))
        if not bloco:
            break
        h.update(bloco)
        falta -= len(bloco)
    print(h.hexdigest())


def ler(base, rel):
    *pastas, nome = partes(rel)
    fd, _ = abrir_arquivo(descer(base, pastas), nome)
    blocos, total = [], 0
    while True:
        bloco = os.read(fd, 65536)
        if not bloco:
            break
        total += len(bloco)
        if total > MAX_LEITURA:
            raise Recusa("'%s' passa de 16 MiB" % nome)
        blocos.append(bloco)
    sys.stdout.buffer.write(b"".join(blocos))
    sys.stdout.buffer.flush()


def main(args):
    op, base, rel, *resto = args
    dono, se_novo, modo = None, False, None
    if op not in ("ler", "sha"):
        texto, *resto = resto
        modo = None if texto == "-" else int(texto, 8)
    while resto:
        opcao = resto.pop(0)
        if opcao == "--dono":
            u, g = resto.pop(0).split(":")
            dono = (int(u), int(g))
        elif opcao == "--se-novo" and op == "gravar":
            se_novo = True
        else:
            raise Recusa("opcao desconhecida: %s" % opcao)
    if op == "gravar" and modo is not None:
        gravar(base, rel, modo, dono, se_novo)
    elif op == "acrescentar" and modo is not None:
        acrescentar(base, rel, modo, dono)
    elif op == "pasta":
        pasta_op(base, rel, modo, dono)
    elif op == "ajustar":
        ajustar(base, rel, modo, dono)
    elif op == "ler":
        ler(base, rel)
    elif op == "sha":
        sha(base, rel)
    else:
        raise Recusa("operacao desconhecida: %s" % op)


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except Ausente:
        # Quem so grava nao devolve "ausente": ali a falta de uma pasta e erro.
        if sys.argv[1] in ("ler", "sha", "ajustar"):
            sys.exit(3)
        print("casa-arquivo: a pasta %s nao existe" % sys.argv[2], file=sys.stderr)
        sys.exit(1)
    except (Recusa, OSError, ValueError) as e:
        print("casa-arquivo: %a: %s" % ("/".join(sys.argv[2:4]), ascii(str(e))[1:-1]), file=sys.stderr)
        sys.exit(4 if isinstance(e, Recusa) else 1)

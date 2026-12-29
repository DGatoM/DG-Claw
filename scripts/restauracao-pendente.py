"""Guarda a identidade das adições antes de publicá-las durante uma restauração."""
import ctypes
import errno
import hashlib
import json
import os
import secrets
import shutil
import stat
import sys
import tarfile
import tempfile
from contextlib import ExitStack
from pathlib import Path, PurePosixPath

DIR = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY


def relativo(nome):
    p = PurePosixPath(nome)
    if p.is_absolute() or not p.parts or ".." in p.parts or len(nome.splitlines()) != 1 or nome != nome.rstrip():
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
        os.fsync(base)
        st = os.stat(nome, dir_fd=base, follow_symlinks=False)
        pasta = os.path.join(os.readlink(f"/proc/self/fd/{base}"), nome)
        indice = hashlib.sha256(os.fsencode(pasta)).hexdigest()
        registro_q = Path(os.readlink(f"/proc/self/fd/{area}")) / (".quarentena-em-preparo-" + indice)
        sincronizar_json(registro_q, [pasta, [st.st_dev, st.st_ino]])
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
                if m.name.rstrip("/") not in (str(p), "./" + str(p)):
                    raise ValueError("grafia de caminho ambígua")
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
                            os.mkdir(slot, 0o700, dir_fd=q)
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


def sincronizar_json(arquivo, dados):
    with tempfile.NamedTemporaryFile(mode="w", dir=arquivo.parent, delete=False) as arq:
        json.dump(dados, arq)
        arq.flush()
        os.fsync(arq.fileno())
    os.replace(arq.name, arquivo)
    with ExitStack() as pilha:
        os.fsync(abrir(pilha, arquivo.parent))


def preparar_grupos(area, args):
    grupos = []
    for i in range(0, len(args), 2):
        alvo, reserva = map(Path, args[i:i+2])
        if alvo.name not in ("empresa", "empresa.chave", "donos.json", "logins.d") or reserva.parent != alvo.parent:
            raise ValueError("grupo empresarial inválido")
        with ExitStack() as pilha:
            if not protegido(abrir(pilha, reserva)) or not protegido(abrir(pilha, alvo.parent)):
                raise ValueError("diretório empresarial sem proteção")
            os.fsync(abrir(pilha, alvo.parent))
        grupos.append({"alvo": str(alvo), "reserva": str(reserva), "existia": os.path.lexists(alvo)})
    sincronizar_json(area / "grupos-locais.json", grupos)


def recuperar_grupos(area):
    arquivo = area / "grupos-locais.json"
    if not arquivo.exists():
        return  # O processo ainda não começou a mover os grupos.
    grupos = json.loads(arquivo.read_text())
    reservas = list(dict.fromkeys(g["reserva"] for g in grupos))
    for i, g in enumerate(grupos):
        if g.get("reposto"):
            continue
        alvo, reserva = Path(g["alvo"]), Path(g["reserva"])
        if not reserva.exists():
            reserva = area / ("reserva-encerrada-" + str(reservas.index(g["reserva"])))
        with ExitStack() as pilha:
            pai, q = abrir(pilha, alvo.parent), abrir(pilha, reserva)
            if not protegido(q) or not protegido(pai):
                raise ValueError("diretório empresarial sem proteção")
            orig = "original-" + str(i)
            tem_original = os.path.lexists(reserva / orig)
            if (tem_original or not g["existia"]) and os.path.lexists(alvo):
                trocar_sem_substituir(pai, alvo.name, q, "recuperado-" + secrets.token_hex(16))
            if tem_original:
                trocar_sem_substituir(q, orig, pai, alvo.name)
            elif g["existia"] and not os.path.lexists(alvo):
                raise ValueError("original empresarial indisponível")
            os.fsync(pai)
            os.fsync(q)
        g["reposto"] = True
        sincronizar_json(arquivo, grupos)


def conferir_formato(origem):
    for pacote in ("config", "admin", "dados", "extras"):
        caminho = origem / (pacote + ".tar.gz")
        if not caminho.exists():
            continue
        with tarfile.open(caminho, "r|gz") as tar:
            vistos = set()
            for m in tar:
                p = relativo(m.name)
                if p in vistos or m.name.rstrip("/") not in (str(p), "./" + str(p)):
                    raise ValueError("nome duplicado ou ambíguo")
                if not (m.isdir() or m.isreg() or m.issym() or m.islnk()):
                    raise ValueError("tipo de arquivo incompatível")
                vistos.add(p)


def limpar_preparo(area, registro):
    lista = area / ".quarentenas-em-preparo"
    entradas = [json.loads(p.read_text()) for p in area.glob(".quarentena-em-preparo-*")]
    if lista.exists():
        for linha in lista.read_text().splitlines(keepends=True):
            if linha.endswith("\n"):
                entradas.append(json.loads(linha))
    for caminho, identidade in entradas:
        pasta = Path(caminho)
        if pasta.name != ".dgclaw-recuperacao-" + registro["id"]:
            raise ValueError("registro de preparo inválido")
        with ExitStack() as pilha:
            pai = abrir(pilha, pasta.parent)
            if not mesmo(pai, pasta.name, identidade):
                if os.path.lexists(pasta):
                    raise ValueError("quarentena mudou")
                continue
            q = abrir(pilha, pasta.name, pai)
            for nome in os.listdir(q):
                if not nome.startswith("orig-") or not nome[5:].isdecimal():
                    raise ValueError("entrada inesperada no preparo")
                st = os.stat(nome, dir_fd=q, follow_symlinks=False)
                (os.rmdir if stat.S_ISDIR(st.st_mode) else os.unlink)(nome, dir_fd=q)
            os.rmdir(pasta.name, dir_fd=pai)
            os.fsync(pai)


def limpar_importacao(base, recibo, esperada=None):
    if not recibo.exists():
        return
    nome, identidade = json.loads(recibo.read_text())
    if Path(nome).name != nome or not nome.startswith(".dgclaw-importacao-"):
        raise ValueError("recibo de importação inválido")
    if esperada is not None and base / nome != esperada:
        raise ValueError("recibo de outra importação")
    with ExitStack() as pilha:
        pai = abrir(pilha, base)
        if os.path.lexists(base / nome):
            if not mesmo(pai, nome, identidade):
                raise ValueError("a pasta de importação mudou")
            q = abrir(pilha, nome, pai)
            if not protegido(q) or os.fstat(q).st_mode & 0o077:
                raise ValueError("origem temporária sem proteção")
            for arq in os.listdir(q):
                if arq != "MANIFESTO.txt" and not arq.endswith(".tar.gz"):
                    raise ValueError("arquivo alheio na importação")
                os.unlink(arq, dir_fd=q)
            os.rmdir(nome, dir_fd=pai)
        recibo.unlink()
        os.fsync(pai)


def fixar_fonte(base, origem):
    recibo = base / ".recibo-importacao"
    limpar_importacao(base, recibo)
    # Backups nativos têm pais e pacotes privados, publicados pela CLI.
    # Uma origem compartilhada é copiada antes da primeira conferência.
    with ExitStack() as pilha:
        pasta = abrir(pilha, origem)
        nomes = ["MANIFESTO.txt", *(n for n in os.listdir(pasta) if n.endswith(".tar.gz"))]
        privada = origem.parent == base and protegido(pasta) and protegido(abrir(pilha, base))
        fontes = []
        for nome in nomes:
            fd = os.open(nome, os.O_NOFOLLOW | os.O_RDONLY | os.O_NONBLOCK, dir_fd=pasta)
            arquivo = pilha.enter_context(os.fdopen(fd, "rb"))
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                raise ValueError("pacote não regular")
            privada = privada and protegido(fd) and st.st_nlink == 1
            fontes.append((nome, arquivo))
        if privada:
            return origem
        destino = Path(tempfile.mkdtemp(prefix=".dgclaw-importacao-", dir=base))
        st = destino.stat()
        with tempfile.NamedTemporaryFile(mode="w", dir=base, delete=False) as arq:
            json.dump([destino.name, [st.st_dev, st.st_ino]], arq)
            arq.flush()
            os.fsync(arq.fileno())
        os.replace(arq.name, recibo)
        os.fsync(abrir(pilha, base))
        try:
            for nome, arquivo in fontes:
                with (destino / nome).open("xb") as saida:
                    shutil.copyfileobj(arquivo, saida, 1024 * 1024)
            return destino
        except BaseException:
            shutil.rmtree(destino)
            raise


def executar(acao, raiz, area, origem, *extras):
    if acao == "encerrar-importacao":
        limpar_importacao(area, area / ".recibo-importacao", origem)
        return
    if acao == "formato":
        conferir_formato(origem)
        return
    if acao == "fixar":
        print(fixar_fonte(area, origem))
        return
    with ExitStack() as pilha:
        r, d = abrir(pilha, raiz), abrir(pilha, area)
        area = area.resolve(strict=True)
        if not protegido(abrir(pilha, area.parent)):
            raise ValueError("base de backups sem proteção")
        identificador = hashlib.sha256(os.fsencode(area.name)).hexdigest()
        arquivo = area.parent / (".restauracao-pendente-" + identificador)
        if acao == "estado" and not arquivo.exists():
            # Formato de preparação usado nas primeiras revisões desta funcionalidade.
            for antigo in area.parent.glob(".restauracao-pendente-*-*"):
                if antigo.is_file() and json.loads(antigo.read_text()).get("pasta") == str(area):
                    sys.exit("Registro de uma versão anterior. Preserve a pasta e use a versão que iniciou a restauração para recuperar antes de atualizar.")
            return
        if not protegido(d):
            raise ValueError("pasta sem proteção")
        selo = area / ".id-da-restauracao"
        if acao == "pausar":
            for velho in area.parent.glob(".restauracao-pendente-*"):
                transacao = json.loads(velho.read_text())
                sys.exit("Existe uma restauração interrompida. Recupere primeiro: sudo dgclaw restaurar " + transacao["pasta"])
            reg = {"protocolo": 2, "modo": "preparando", "id": secrets.token_hex(16), "pasta": str(area),
                   "web": extras == ("1",), "ligados": sys.stdin.read().split(), "itens": {}}
            with selo.open("x") as arq:
                arq.write(reg["id"])
                arq.flush()
                os.fsync(arq.fileno())
            os.fsync(d)
            sincronizar_json(arquivo, reg)
            return
        if acao in ("iniciar", "iniciar-empresa"):
            anterior = json.loads(arquivo.read_text()) if arquivo.exists() else {}
            if anterior and (anterior["modo"] != "preparando" or anterior["pasta"] != str(area)):
                raise ValueError("registro de recuperação já existe")
            dados = [relativo("var/lib/dgclaw")]
            geridos = []
            if acao == "iniciar-empresa":
                base, *extras = extras
                geridos = [relativo(base) / parte for parte in ("empresa", "empresa.chave", "donos.json")]
                dados.extend(geridos)
                # A Equipe fica fora dos grupos: é extraída por cima, e um backup sem ela não tira a atual do lugar.
                dados.append(relativo(base) / "equipe")
                geridos.append(relativo("etc/dgclaw/logins.d"))
            bases = {"config": [relativo("etc/dgclaw")], "admin": [relativo("opt/dgclaw/admin")],
                     "dados": dados, "extras": [relativo(p) for p in extras]}
            reg = {"protocolo": 2, "modo": acao, "id": secrets.token_hex(16), "itens": {}, "ligados": sys.stdin.read().split(), "pasta": str(area)}
            if not anterior:
                with selo.open("x") as arq:
                    arq.write(reg["id"])
                    arq.flush()
                    os.fsync(arq.fileno())
            elif selo.read_text() != anterior["id"]:
                raise ValueError("registro local não corresponde ao backup")
            if anterior:
                reg.update({k: anterior[k] for k in ("web", "ligados", "id")})
            registrar(r, d, origem, bases, reg, geridos)
            with (area / "adicoes-lista").open("x") as lista:
                for n, item in reg["itens"].items():
                    if item["tipo"] != "dir":
                        lista.write(n + "\n./" + n + "\n")
            tmp = area / ".registro-em-preparo"
            with tmp.open("x") as arq:
                json.dump(reg, arq)
                arq.flush()
                os.fsync(arq.fileno())
            tmp.rename(arquivo)
        elif arquivo.exists():
            reg = json.loads(arquivo.read_text())
            if selo.read_text() != reg["id"] or reg["pasta"] != str(area) or acao not in ("recuperar","publicar","hardlinks","concluir","estado","ligados","web","grupos","repor-grupos"):
                raise ValueError("registro inválido")
            if acao in ("grupos", "repor-grupos"):
                if reg["modo"] != "iniciar-empresa":
                    raise ValueError("modo empresarial ausente")
                if acao == "grupos":
                    preparar_grupos(area, extras)
                else:
                    recuperar_grupos(area)
                return
            if acao == "estado":
                # A versão de desenvolvimento anterior conseguia deixar duas pendências.
                # Nenhum dos estados ambíguos pode parar serviços ou reabrir os cofres.
                ativos = list(area.parent.glob(".restauracao-pendente-*"))
                ultima_legada = area.parent / ".ultima-restauracao"
                if reg.get("protocolo") != 2 and ultima_legada.exists() and ultima_legada.read_text() != reg["id"]:
                    sys.exit("O registro desta versão foi superado. Preserve a pasta e confira o backup da operação seguinte.")
                if len(ativos) != 1:
                    sys.exit("Há mais de uma restauração pendente. Preserve todas as pastas de backup e confira os registros antes da recuperação.")
                print(reg["modo"])
                return
            if acao == "web":
                print(int(reg.get("web", False)))
                return
            if acao == "ligados":
                print(" ".join(reg["ligados"]))
                return
            # A troca durável encerra a transação antes da limpeza opcional da quarentena.
            if acao == "concluir":
                if reg["modo"] == "preparando":
                    limpar_preparo(area, reg)
                arquivo.rename(area / "restauracao-concluida.json")
                os.fsync(d)
                os.fsync(abrir(pilha, area.parent))
            operar(acao, r, reg)
            if acao == "recuperar":
                print(" ".join(reg["ligados"]))
        os.fsync(d)
        os.fsync(abrir(pilha, area.parent))


if __name__ == "__main__":
    try:
        executar(sys.argv[1], *(Path(p) for p in sys.argv[2:5]), *sys.argv[5:])
    except (OSError, ValueError, KeyError, tarfile.TarError):
        sys.exit("A recuperação parou. Confira os pacotes, os diretórios e o backup de antes de restaurar.")

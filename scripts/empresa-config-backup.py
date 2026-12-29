"""Confere o conteúdo arquivado da configuração e guarda adições de uma tentativa rejeitada."""
import hashlib
import json
import os
import stat
import subprocess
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



class ErroMontagem(ValueError):
    """Diagnóstico de montagem sem imprimir origens nem opções do fstab."""


def conferir_volume(raiz, volume, atual):
    if not atual:
        raise ErroMontagem("volume ausente")
    ponto = raiz / volume["target"].lstrip("/")
    tipo, fonte = volume["fstype"], volume["source"]
    opcoes = (volume["options"] or "").split(",")
    if "bind" in opcoes or "rbind" in opcoes:
        if not fonte.startswith("/") or not os.path.samefile(raiz / fonte.lstrip("/"), ponto):
            raise ErroMontagem("origem do bind diferente")
        return
    familias = {"nfs": {"nfs", "nfs4"}, "sshfs": {"sshfs", "fuse.sshfs"}}
    if tipo != "auto" and atual["fstype"] not in familias.get(tipo, {tipo}):
        raise ErroMontagem("tipo de volume diferente")
    if fonte.startswith("/") and not fonte.startswith("//"):
        esperado = raiz / fonte.lstrip("/")
        st = esperado.stat()
        if not stat.S_ISBLK(st.st_mode):
            raise ErroMontagem("fonte local não identificada como dispositivo")
        if atual["fstype"] == "btrfs":
            origem = atual["source"]
            if not origem.startswith("/") or not os.path.samefile(esperado, raiz / origem.lstrip("/")):
                uuid = subprocess.check_output(["blkid", "-s", "UUID", "-o", "value", str(esperado)],
                                               stderr=subprocess.DEVNULL, text=True).strip()
                if not uuid or uuid != atual.get("uuid"):
                    raise ErroMontagem("sistema de arquivos Btrfs diferente")
            if any(op.startswith("subvolid=") for op in opcoes) and not any(op.startswith("subvol=") for op in opcoes):
                if ponto.stat().st_ino != 256:
                    raise ErroMontagem("o destino não é a raiz do subvolume")
            if atual["fsroot"] != "/" and not any(op.startswith(("subvol=", "subvolid=")) for op in opcoes):
                raise ErroMontagem("declare o subvolume Btrfs em uso no fstab")
        elif atual["maj:min"] != f"{os.major(st.st_rdev)}:{os.minor(st.st_rdev)}" or atual["fsroot"] != "/":
            raise ErroMontagem("dispositivo ou raiz da montagem diferente")
    elif fonte != atual["source"] and not (fonte == "none" and tipo in ("tmpfs", "ramfs")):
        raise ErroMontagem("fonte diferente")
    if not fonte.startswith("/") or fonte.startswith("//"):
        raizes = {"/" + op.removeprefix("prefixpath=").strip("/") for op in opcoes if op.startswith("prefixpath=")}
        if len(raizes) > 1 or atual["fsroot"] != next(iter(raizes), "/"):
            raise ErroMontagem("raiz do volume diferente")
    ativas = (atual["fs-options"] or "").split(",")
    menor = next((op.split("=", 1)[1] for op in opcoes if op.startswith("minorversion=")), None)
    if menor is not None and atual["fstype"] in ("nfs", "nfs4") and "vers=4." + menor not in ativas:
        raise ErroMontagem("versão menor de NFS diferente")
    for op in opcoes:
        if op.startswith("subvol=") and atual["fsroot"] != "/" + op.removeprefix("subvol=").lstrip("/"):
            raise ErroMontagem("subvolume diferente")
        if op.startswith("subvolid=") and op not in ativas:
            raise ErroMontagem("ID de subvolume diferente")
        if op.startswith(("vers=", "nfsvers=")) and atual["fstype"] in ("nfs", "nfs4"):
            versao = "vers=" + op.split("=", 1)[1]
            if menor is not None and "." not in versao:
                versao += "." + menor
            if not any(v == versao or v.startswith(versao + ".") for v in ativas):
                raise ErroMontagem("versão NFS diferente")


def id_montagem(ponto):
    fd = os.open(ponto, os.O_PATH | os.O_CLOEXEC)
    try:
        for linha in Path(f"/proc/self/fdinfo/{fd}").read_text().splitlines():
            if linha.startswith("mnt_id:"):
                return linha.split()[1]
        raise ErroMontagem("montagem sem identificador")
    finally:
        os.close(fd)


def montagens(raiz, *pastas):
    raiz = raiz.resolve()
    fstab = raiz / "etc/fstab"
    try:
        linhas = fstab.read_bytes().splitlines()
    except FileNotFoundError:
        return
    if not any(l.split(b"#", 1)[0].strip() for l in linhas):
        return

    def tabela(*args):
        saida = subprocess.run(["findmnt", "--json", "--list", *args], capture_output=True, check=True)
        if saida.stderr.strip():
            raise ErroMontagem("tabela de montagens ambígua")
        return json.loads(saida.stdout)["filesystems"]

    entradas = tabela("--fstab", "--tab-file", str(fstab), "--evaluate", "-o", "TARGET,SOURCE,FSTYPE,OPTIONS")
    def fisico(alvo):
        p = (raiz / Path(alvo).relative_to("/")).resolve()
        return Path("/") / p.relative_to(raiz)

    configuradas = {}
    for volume in entradas:
        if not volume.get("target") or not Path(volume["target"]).is_absolute():
            continue
        alvo = fisico(volume["target"])
        if alvo in configuradas:
            raise ErroMontagem("mais de uma entrada para o mesmo destino")
        configuradas[alvo] = volume
    resolvidos = [p.resolve() for p in pastas]
    caminhos = [Path("/") / p.relative_to(raiz) for p in resolvidos if p.is_relative_to(raiz)]
    alvos = {a for a in configuradas if any(c.is_relative_to(a) or a.is_relative_to(c) for c in caminhos)}
    if not alvos:
        return
    linhas = tabela("--kernel", "--nofsroot", "-o", "ID,TARGET,SOURCE,FSTYPE,FSROOT,MAJ:MIN,FS-OPTIONS,UUID")
    ativas = {}
    for linha in linhas:
        ativas.setdefault(Path(linha["target"]), {})[str(linha["id"])] = linha

    def visivel(ponto):
        candidatas = ativas.get(ponto)
        if not candidatas:
            return None
        try:
            return candidatas.get(id_montagem(ponto))
        except (FileNotFoundError, NotADirectoryError):
            return None

    def filhos(ponto):
        return {p.relative_to(ponto) for p in ativas if p != ponto and p.is_relative_to(ponto) and visivel(p)}

    conferidos = set()

    def visitar(alvo, caminho):
        if alvo in conferidos:
            return
        if alvo in caminho:
            raise ErroMontagem("ciclo entre montagens")
        volume = configuradas[alvo]
        opcoes = (volume["options"] or "").split(",")
        destino = raiz / alvo.relative_to("/")
        if {"bind", "rbind"}.intersection(opcoes):
            origem = fisico(volume["source"])
            for pai in configuradas:
                if origem.is_relative_to(pai) or ("rbind" in opcoes and pai.is_relative_to(origem)):
                    visitar(pai, caminho | {alvo})
            if "rbind" in opcoes:
                fonte = raiz / origem.relative_to("/")
                submontagens = filhos(fonte)
                if submontagens != filhos(destino) or any(not os.path.samefile(fonte / f, destino / f) for f in submontagens):
                    raise ErroMontagem("submontagens do bind recursivo diferentes")
        conferir_volume(raiz, volume, visivel(destino))
        conferidos.add(alvo)

    for alvo in alvos:
        visitar(alvo, set())


if __name__ == "__main__":
    try:
        acao, *argumentos = sys.argv[1:]
        args = [Path(a) for a in argumentos]
        if acao == "montagens-retomada":
            raiz, diario, *pastas = args
            montagens(raiz, diario)
            grupos = diario / "grupos-locais.json"
            if grupos.exists():
                pastas.extend(Path(g["alvo"]).parent for g in json.loads(grupos.read_bytes()))
            montagens(raiz, diario, *pastas)
        elif acao == "montagens":
            montagens(*args)
        elif acao == "pacotes":
            print("\n".join(hashes_dos_pacotes(args[0])))
        elif acao == "hashes":
            for nome, valor in sorted(hashes(args[0]).items()):
                print(valor + "  " + nome)
        elif acao == "agentes":
            print(",".join(agentes(args[0])))
        elif acao == "conferir":
            conferir(*args)
        else:
            sys.exit(1)
    except ErroMontagem as erro:
        sys.exit("Conferência dos volumes: " + str(erro) + ". Confira o destino e a origem com findmnt.")
    except (OSError, subprocess.SubprocessError, TypeError, ValueError, tarfile.TarError, KeyError):
        sys.exit(1)

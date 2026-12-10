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



def conferir_volume(raiz, volume, atual):
    if not atual:
        raise ValueError("volume ausente")
    ponto = raiz / volume["target"].lstrip("/")
    tipo, fonte = volume["fstype"], volume["source"]
    opcoes = (volume["options"] or "").split(",")
    if "bind" in opcoes or "rbind" in opcoes:
        if not fonte.startswith("/") or not os.path.samefile(raiz / fonte.lstrip("/"), ponto):
            raise ValueError("origem do bind diferente")
        return
    familias = {"nfs": {"nfs", "nfs4"}, "sshfs": {"sshfs", "fuse.sshfs"}}
    if tipo != "auto" and atual["fstype"] not in familias.get(tipo, {tipo}):
        raise ValueError("tipo de volume diferente")
    if fonte.startswith("/") and not fonte.startswith("//"):
        esperado = raiz / fonte.lstrip("/")
        st = esperado.stat()
        if not stat.S_ISBLK(st.st_mode):
            raise ValueError("fonte local não identificada como dispositivo")
        if atual["fstype"] == "btrfs":
            origem = atual["source"]
            if not origem.startswith("/") or not os.path.samefile(esperado, raiz / origem.lstrip("/")):
                uuid = subprocess.check_output(["blkid", "-s", "UUID", "-o", "value", str(esperado)],
                                               stderr=subprocess.DEVNULL, text=True).strip()
                if not uuid or uuid != atual.get("uuid"):
                    raise ValueError("sistema de arquivos Btrfs diferente")
            if atual["fsroot"] != "/" and not any(op.startswith(("subvol=", "subvolid=")) for op in opcoes):
                raise ValueError("declare o subvolume Btrfs em uso no fstab")
        elif atual["maj:min"] != f"{os.major(st.st_rdev)}:{os.minor(st.st_rdev)}" or atual["fsroot"] != "/":
            raise ValueError("dispositivo ou raiz da montagem diferente")
    elif fonte != atual["source"] and not (fonte == "none" and tipo in ("tmpfs", "ramfs")):
        raise ValueError("fonte diferente")
    ativas = (atual["fs-options"] or "").split(",")
    for op in opcoes:
        if op.startswith("subvol=") and atual["fsroot"] != "/" + op.removeprefix("subvol=").lstrip("/"):
            raise ValueError("subvolume diferente")
        if op.startswith("subvolid=") and op not in ativas:
            raise ValueError("ID de subvolume diferente")
        if op.startswith(("vers=", "nfsvers=")) and atual["fstype"] in ("nfs", "nfs4"):
            versao = "vers=" + op.split("=", 1)[1]
            if not any(v == versao or v.startswith(versao + ".") for v in ativas):
                raise ValueError("versão NFS diferente")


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
            raise ValueError("tabela de montagens ambígua")
        return json.loads(saida.stdout)["filesystems"]

    entradas = tabela("--fstab", "--tab-file", str(fstab), "--evaluate", "-o", "TARGET,SOURCE,FSTYPE,OPTIONS")
    configuradas = {Path(v["target"]): v for v in entradas if v.get("target") and Path(v["target"]).is_absolute()}
    caminhos = [Path("/") / p.resolve().relative_to(raiz) for p in pastas]
    alvos = {a for a in configuradas if any(c.is_relative_to(a) or a.is_relative_to(c) for c in caminhos)}
    if not alvos:
        return
    linhas = tabela("--kernel", "--nofsroot", "-o", "TARGET,SOURCE,FSTYPE,FSROOT,MAJ:MIN,FS-OPTIONS,UUID")
    ativas = {f["target"]: f for f in linhas}
    conferidos = set()

    def visitar(alvo, caminho):
        if alvo in conferidos:
            return
        if alvo in caminho:
            raise ValueError("ciclo entre montagens")
        volume = configuradas[alvo]
        if {"bind", "rbind"}.intersection((volume["options"] or "").split(",")):
            origem = Path(volume["source"])
            for pai in configuradas:
                if origem.is_relative_to(pai):
                    visitar(pai, caminho | {alvo})
        conferir_volume(raiz, volume, ativas.get(str(raiz / alvo.relative_to("/"))))
        conferidos.add(alvo)

    for alvo in alvos:
        visitar(alvo, set())


if __name__ == "__main__":
    try:
        acao, *argumentos = sys.argv[1:]
        args = [Path(a) for a in argumentos]
        if acao == "montagens-retomada":
            raiz, diario, *pastas = args
            grupos = diario / "grupos-locais.json"
            if grupos.exists():
                pastas.extend(Path(g["alvo"]).parent for g in json.loads(grupos.read_bytes()))
            montagens(raiz, *pastas)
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
    except (OSError, subprocess.SubprocessError, TypeError, ValueError, tarfile.TarError, KeyError):
        sys.exit(1)

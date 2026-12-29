"""Confere concessões do backup contra as casas preservadas por --sem-casas."""
import json
import os
import re
import stat
from pathlib import Path
import subprocess
import sys
import tarfile


def ler_tar(arquivo, nome, limite=16 * 1024 * 1024):
    try:
        membro = arquivo.getmember(nome)
    except KeyError:
        return None
    if not membro.isfile() or membro.size > limite:
        raise ValueError("arquivo de controle inválido")
    with arquivo.extractfile(membro) as leitor:
        return leitor.read()


def catalogos(arquivo, dados):
    estados = []
    for nome in ("catalogo.json", "alteracao.json"):
        bruto = ler_tar(arquivo, dados + "/empresa/" + nome)
        if bruto is None:
            continue
        estado = json.loads(bruto)
        for ident, skill in estado["skills"].items():
            for versao in skill["versoes"]:
                total = 0
                if len(versao["arquivos"]) > 128:
                    raise ValueError("quantidade de arquivos")
                for parcial in versao["arquivos"]:
                    caminho = f'{dados}/empresa/versoes/{ident}/{versao["codigo"]}/{parcial}'
                    membro = arquivo.getmember(caminho)
                    # O tar pode encontrar o mesmo inode primeiro na projeção do agente.
                    if membro.islnk():
                        membro = arquivo.getmember(membro.linkname)
                    total += membro.size
                    if not membro.isfile() or total > 1024 * 1024:
                        raise ValueError("versão incompleta")
        estados.append(estado)
    return estados


def validar_cadastro(agente, casas):
    slug = agente["slug"]
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", slug):
        raise ValueError("nome de agente inválido")
    base = casas / slug
    if (agente.get("home_host") not in (None, str(base / "home"))
            or agente.get("cofre_arquivo") != str(base / "cofre" / "cofre.env")
            or agente.get("container", "dgclaw-" + slug) != "dgclaw-" + slug):
        raise ValueError("cadastro aponta para outro destino")
    return base


def conferir_montagens(container, base):
    bruto = subprocess.check_output(["podman", "inspect", "-f", "{{json .Mounts}}", container],
                                    stderr=subprocess.DEVNULL, timeout=15)
    montagens = {m["Destination"]: m for m in json.loads(bruto)}
    for nome, destino in (("home", "/home/agente"), ("cofre", "/run/dgclaw/cofre"), ("runner", "/etc/dgclaw-runner")):
        m = montagens.get(destino, {})
        if m.get("Source") != str(base / nome) or (nome != "home" and m.get("RW") is not False):
            raise ValueError("montagem diferente da registrada")


def conferir(backup, etc, casas, dados, somente_arquivo=False, inclui_casas=False):
    with tarfile.open(backup / "dados.tar.gz", "r:gz") as arquivo:
        estados = catalogos(arquivo, dados)
        # Os cadastros da Equipe são lidos pelo Web: link ou arquivo especial no pacote é recusado.
        for nome in ("equipe.json", "funcoes.json"):
            ler_tar(arquivo, dados + "/equipe/" + nome, 4 * 1024 * 1024)
    if not estados or somente_arquivo:
        return
    identidades = {}
    for estado in estados:
        for slug, vinculo in estado["agentes"].items():
            if any(vinculo.get(k) for k in ("chaves", "skills", "logins", "papeis")):
                identidades.setdefault(slug, set()).add(vinculo["instancia"])
    with tarfile.open(backup / "config.tar.gz", "r:gz") as arquivo:
        remoto = json.loads(ler_tar(arquivo, "etc/dgclaw/agentes.json"))
        registro = (ler_tar(arquivo, "etc/dgclaw/registro.tsv") or b"").decode()
    uids = {partes[0]: int(partes[1]) + 1001 for linha in registro.splitlines() if (partes := linha.split("\t")) and len(partes) >= 2}
    atuais = {a["slug"]: a for a in json.loads((etc / "agentes.json").read_text())["agentes"]}
    slugs = [a["slug"] for a in remoto["agentes"]]
    if len(set(slugs)) != len(slugs):
        raise ValueError("concessão sem registro único no backup")
    for slug in identidades.keys() - set(slugs):
        if not isinstance(slug, str) or "/" in slug or slug in ("", ".", ".."):
            raise ValueError("nome inválido")
        existe = subprocess.run(["podman", "container", "exists", "dgclaw-" + slug],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15).returncode
        if slug in atuais or (casas / slug).exists() or existe != 1:
            raise ValueError("concessão sem registro ainda tem destino")
        print("Uma atribuição de agente removido será descartada na restauração.", file=sys.stderr)
    for a in remoto["agentes"]:
        slug = a["slug"]
        if slug not in identidades:
            continue
        if not isinstance(slug, str) or "/" in slug or slug in (".", ".."):
            raise ValueError("registro inválido")
        if a.get("instancia") and identidades[slug] != {"i:" + a["instancia"]}:
            raise ValueError("identidade da concessão diferente do registro arquivado")
        base = validar_cadastro(a, casas)
        container = "dgclaw-" + slug
        existe = subprocess.run(["podman", "container", "exists", container],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15).returncode
        if existe not in (0, 1):
            raise ValueError("não foi possível conferir o container")
        if slug not in atuais and inclui_casas and existe == 1 and not (casas / slug).exists():
            if not a.get("instancia"):
                raise ValueError("casa legada sem identidade portável")
            continue
        if slug not in atuais:
            raise ValueError("instância ausente")
        validar_cadastro(atuais[slug], casas)
        casa = base / "home"
        st = casa.lstat()
        if casa.is_symlink() or not casa.is_dir() or (st.st_uid, st.st_gid) != (uids.get(slug), uids.get(slug)):
            raise ValueError("mapeamento diferente")
        if existe == 0:
            conferir_montagens(container, base)
        esperado = "i:" + a["instancia"] if a.get("instancia") else f"casa:{st.st_uid}:{st.st_ino}"
        if atuais[slug].get("instancia") != a.get("instancia") or {esperado} != identidades[slug]:
            raise ValueError("casa diferente")


def destinos_recuperacao(backup, casas, dados, diario, registrar):
    # Leia os beneficiários da cópia anterior, pois o cadastro ativo pode estar parcial.
    with tarfile.open(backup / "dados.tar.gz", "r:gz") as arquivo:
        estados = catalogos(arquivo, dados)
    slugs = {slug for estado in estados for slug, regra in estado["agentes"].items()
             if any(regra.get(k) for k in ("chaves", "skills", "papeis", "logins"))}
    with tarfile.open(backup / "config.tar.gz", "r:gz") as arquivo:
        agentes = json.loads(ler_tar(arquivo, "etc/dgclaw/agentes.json"))["agentes"]
    registros = {a["slug"]: a for a in agentes}
    observados = {}
    for slug in sorted(slugs):
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", slug):
            raise ValueError("nome de agente inválido")
        base = casas / slug
        if slug in registros:
            validar_cadastro(registros[slug], casas)
        identidade = {}
        for nome in ("home", "cofre", "runner"):
            pasta = base / nome
            if pasta.resolve() != casas.resolve() / slug / nome:
                raise ValueError("diretório redirecionado")
            try:
                st = pasta.lstat()
            except FileNotFoundError:
                identidade[nome] = None
            else:
                if not stat.S_ISDIR(st.st_mode):
                    raise ValueError("diretório inválido")
                identidade[nome] = [st.st_dev, st.st_ino, st.st_uid, st.st_gid]
        container = "dgclaw-" + slug
        existe = subprocess.run(["podman", "container", "exists", container],
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15).returncode
        ident_container = None
        if existe == 0:
            conferir_montagens(container, base)
            ident_container = subprocess.check_output(["podman", "inspect", "-f", "{{.Id}}", container],
                                                      stderr=subprocess.DEVNULL, timeout=15, text=True).strip()
            if not re.fullmatch(r"[0-9a-f]{64}", ident_container):
                raise ValueError("identidade de container inválida")
        elif existe != 1:
            raise ValueError("container indisponível")
        observados[slug] = [identidade, ident_container]
    if registrar:
        with diario.open("x") as saida:
            json.dump(observados, saida)
            saida.flush()
            os.fsync(saida.fileno())
        fd = os.open(diario.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    elif diario.exists() or observados:
        if json.loads(diario.read_bytes()) != observados:
            raise ValueError("destino de concessão mudou")


if __name__ == "__main__":
    try:
        if sys.argv[1] in ("registrar-destinos", "conferir-destinos"):
            acao, backup, casas, dados, diario = sys.argv[1:]
            destinos_recuperacao(Path(backup), Path(casas), dados, Path(diario), acao == "registrar-destinos")
            sys.exit(0)
        conferir(Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4], "--arquivo" in sys.argv[5:], "--com-casas" in sys.argv[5:])
    except (OSError, subprocess.SubprocessError, tarfile.TarError, ValueError, KeyError, TypeError):
        sys.exit(1)

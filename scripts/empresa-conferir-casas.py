"""Confere concessões do backup contra as casas preservadas por --sem-casas."""
import json
from pathlib import Path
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


def conferir(backup, etc, casas, dados):
    with tarfile.open(backup / "dados.tar.gz", "r:gz") as arquivo:
        bruto = ler_tar(arquivo, dados + "/empresa/catalogo.json")
    if bruto is None:
        return
    concedidos = json.loads(bruto)["agentes"]
    with tarfile.open(backup / "config.tar.gz", "r:gz") as arquivo:
        remoto = json.loads(ler_tar(arquivo, "etc/dgclaw/agentes.json"))
        registro = (ler_tar(arquivo, "etc/dgclaw/registro.tsv") or b"").decode()
    uids = {partes[0]: int(partes[1]) + 1001 for linha in registro.splitlines() if (partes := linha.split("\t")) and len(partes) >= 2}
    atuais = {a["slug"]: a for a in json.loads((etc / "agentes.json").read_text())["agentes"]}
    for a in remoto["agentes"]:
        slug = a["slug"]
        if slug not in concedidos or not any(concedidos[slug].get(k) for k in ("chaves", "skills", "logins", "papeis")):
            continue
        if slug not in atuais or "/" in slug or slug in (".", ".."):
            raise ValueError("instância ausente")
        casa = casas / slug / "home"
        st = casa.lstat()
        if casa.is_symlink() or not casa.is_dir() or (st.st_uid, st.st_gid) != (uids.get(slug), uids.get(slug)):
            raise ValueError("mapeamento diferente")
        esperado = "i:" + a["instancia"] if a.get("instancia") else f"casa:{st.st_uid}:{st.st_ino}"
        if atuais[slug].get("instancia") != a.get("instancia") or esperado != concedidos[slug]["instancia"]:
            raise ValueError("casa diferente")


if __name__ == "__main__":
    try:
        conferir(Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]), sys.argv[4])
    except (OSError, tarfile.TarError, ValueError, KeyError, TypeError):
        sys.exit(1)

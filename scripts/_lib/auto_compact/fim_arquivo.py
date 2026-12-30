"""Lê só o fim de um arquivo: o transcript passa de centenas de MB e carregá-lo inteiro estoura a memória do container."""

_BLOCO = 64 * 1024


def ultimas_linhas(caminho, n: int) -> list:
    """As n últimas linhas (n >= 1), na ordem do arquivo, sem o fim de linha.

    Só \\n separa linha (o \\r antes dele sai): o str.splitlines() também cortaria no U+2028, que pode vir
    cru dentro de uma string JSON."""
    with open(caminho, "rb") as f:
        pos = f.seek(0, 2)
        blocos, quebras, precisa = [], 0, n
        while pos > 0 and quebras < precisa:
            tam = min(_BLOCO, pos)
            pos -= tam
            f.seek(pos)
            bloco = f.read(tam)
            if not blocos and bloco.endswith(b"\n"):
                precisa += 1  # o \n final fecha a ultima linha, nao separa duas
            blocos.append(bloco)
            quebras += bloco.count(b"\n")
    dados = b"".join(reversed(blocos))
    blocos.clear()  # cada etapa solta a copia anterior: as ultimas linhas podem ser quase o arquivo inteiro
    linhas = dados.split(b"\n")
    del dados
    if linhas[-1] == b"":
        linhas.pop()
    del linhas[:-n]
    # decodifica depois de juntar: um caractere pode ficar partido entre dois blocos
    for i, l in enumerate(linhas):
        linhas[i] = (l[:-1] if l.endswith(b"\r") else l).decode("utf-8", "replace")
    return linhas

#!/usr/bin/env python3
"""sessao_leve.py: as tres listas que deixam a sessao de um agente Claude mais leve (dgclaw agente sessao-leve).

Roda no host, como o Admin: mostra as tres chaves do runner.json (conectoresClaudeAi, pluginsSincronizados,
ferramentasDesligadas) e, se o dono deu --conectores, --plugins ou --ferramentas, grava exatamente essas
listas. Nao le nada da casa do agente alem do runner.json.

    python3 -I sessao_leve.py --casa <pasta do agente> --slug <slug> [--conectores A,B] [--plugins A,B]
                              [--ferramentas A,B] [--ensaio]

So biblioteca padrao. Saida 0 = deu certo (ou nao se aplica), 1 = falha explicada na tela.
"""
import argparse
import decimal
import fcntl
import json
import os
import re
import stat
import sys
import tempfile
import time
from pathlib import Path

CHAVES = ("conectoresClaudeAi", "pluginsSincronizados", "ferramentasDesligadas")
OPCOES = {"conectoresClaudeAi": "conectores", "pluginsSincronizados": "plugins", "ferramentasDesligadas": "ferramentas"}
# Nome aceito pelo Admin ao gravar ("*" so vale sozinho, tratado a parte).
NOME_OK = re.compile(r"[A-Za-z0-9][A-Za-z0-9 ._()+-]{0,59}")
ESPERA_TRAVA_SEG = 120


class Falha(Exception):
    def __init__(self, motivo, como_resolver):
        super().__init__(motivo)
        self.motivo = motivo
        self.como_resolver = como_resolver


def nome_valido(n):
    return isinstance(n, str) and (n == "*" or NOME_OK.fullmatch(n) is not None)


COMO_REFAZER = ("confira a entrada com: ls -l <caminho>; pare o agente, restaure o descritor de uma copia confiavel, confira as "
                "restricoes efetivas e religue o agente com o descritor restaurado (dgclaw agente iniciar <slug>); nao rode dgclaw "
                "agente criar de novo (ele recria o descritor com o padrao e perde denyTools e permissionMode personalizados)")


def recusar_link_na_casa(casa):
    """A pasta do agente e a runner/ nao podem ser link simbolico: nao leio nem gravo atras de um redirecionamento."""
    for pasta in (str(casa), os.path.join(str(casa), "runner")):
        if os.path.islink(pasta):
            raise Falha(f"{pasta} e um link simbolico; nao leio nem gravo o runner.json atras dele.",
                        f"pare o agente, restaure a pasta de uma copia confiavel (incluindo as restricoes), confira as restricoes efetivas e religue o agente com o descritor restaurado (dgclaw agente iniciar <slug>); nao rode dgclaw agente criar de novo (ele recria o descritor com o padrao e perde denyTools e permissionMode personalizados). Confira com: ls -ld {pasta}")


def ler_arquivo_comum(caminho, o_que):
    """Abre sem seguir link e sem esperar escritor (FIFO), confere que e arquivo comum e so entao le. Devolve (bytes, fstat)."""
    try:
        fd = os.open(str(caminho), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    except FileNotFoundError:
        raise Falha(f"nao achei {caminho} ({o_que}).", "confira se o agente existe e foi criado: dgclaw agente listar")
    except OSError as e:
        try:
            comum = stat.S_ISREG(os.lstat(str(caminho)).st_mode)
        except OSError:
            comum = True
        raise Falha(f"nao consegui abrir {caminho} ({o_que}): {e.strerror}.",
                    "confira a permissao e rode como root" if comum and not os.path.islink(str(caminho)) else COMO_REFAZER)
    st = os.fstat(fd)
    if not stat.S_ISREG(st.st_mode):
        os.close(fd)
        raise Falha(f"{caminho} nao e um arquivo comum ({o_que}); nao leio nem gravo nele.", COMO_REFAZER)
    with os.fdopen(fd, "rb") as f:
        return f.read(), st


def ler_json(caminho, o_que):
    dados, _ = ler_arquivo_comum(caminho, o_que)
    try:
        return json.loads(dados.decode("utf-8"))
    except (ValueError, UnicodeDecodeError) as e:
        raise Falha(f"nao consegui ler {caminho} ({o_que}): {e}.", f"confira so o formato (sem mostrar valores) com: jq -s length {caminho} (deve dar 1) e jq -r '.config | type' {caminho} (deve dar object)")


NOME_FERRAMENTA = re.compile(r"[A-Za-z]+")   # o runner so desliga nome puro de ferramenta; outro valor nao teria efeito


def nome_da_opcao_valido(opcao, n):
    """A regra de um nome para a chave/opcao: a mesma na gravacao (lista_da_opcao) e na leitura (mostrar)."""
    return nome_valido(n) and (opcao != "ferramentas" or NOME_FERRAMENTA.fullmatch(n) is not None)


def lista_da_opcao(opcao, texto):
    """'A,B' vira ['A', 'B']; '' vira lista vazia. Nome fora do padrao falha antes de gravar qualquer coisa."""
    nomes = [] if texto == "" else [n.strip() for n in texto.split(",")]
    for n in nomes:
        if not nome_valido(n):
            raise Falha(f"um nome de --{opcao} (item {nomes.index(n) + 1}) nao e aceito; nada foi gravado.",
                        "use so letras, numeros, espaco e . _ ( ) + - (ate 60 caracteres), separados por virgula; ou \"*\" sozinho")
        if opcao == "ferramentas" and not NOME_FERRAMENTA.fullmatch(n):
            raise Falha(f"um nome de --ferramentas (item {nomes.index(n) + 1}) nao desliga nada (o runner so aceita nome puro de ferramenta); nada foi gravado.",
                        "use so letras, como Artifact,ScheduleWakeup, separados por virgula; \"*\" nao vale aqui")
    if "*" in nomes and len(nomes) > 1:
        raise Falha(f"--{opcao} mistura \"*\" com outros nomes; nada foi gravado.",
                    "use \"*\" sozinho (libera tudo) ou so a lista de nomes")
    if len(set(nomes)) != len(nomes):
        raise Falha(f"--{opcao} repete um nome; nada foi gravado.", "escreva cada nome uma vez")
    return nomes


def mostrar(chave, v):
    """Texto seguro de uma chave do runner.json: so nomes validos; o malformado vira diagnostico, nunca o valor bruto."""
    if v is None:
        return "(nao definida)"
    if not isinstance(v, list):
        return f"(malformada: {chave} deveria ser uma lista de nomes, mas e do tipo {type(v).__name__}; valor nao mostrado)"
    ok = lambda n: nome_da_opcao_valido(OPCOES.get(chave, chave), n)
    ruins = [str(i) for i, n in enumerate(v) if not ok(n)]
    texto = json.dumps([n for n in v if ok(n)], ensure_ascii=False)
    if ruins:
        texto += f" (malformada: {chave} deveria ter so nomes validos; itens nos indices {', '.join(ruins)} nao mostrados)"
    return texto


def abrir_trava(casa):
    """A mesma trava das restricoes (lib/restricoes.sh, restricoes_com_trava): espera ate ESPERA_TRAVA_SEG segundos."""
    caminho = os.path.join(str(casa), ".restricoes.lock")
    try:
        fd = os.open(caminho, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    except OSError as e:
        raise Falha(f"nao consegui abrir a trava {caminho}: {e.strerror}.", "rode como root (sudo dgclaw ...) e confira a pasta do agente")
    limite = time.monotonic() + ESPERA_TRAVA_SEG
    while True:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return fd
        except BlockingIOError:
            if time.monotonic() >= limite:
                os.close(fd)
                raise Falha(f"outra alteracao das restricoes do agente esta segurando {caminho} ha mais de {ESPERA_TRAVA_SEG} segundos.",
                            f"espere ela terminar e rode de novo. Se nada estiver rodando, confira com: fuser {caminho}")
            time.sleep(0.05)


def indices_ruins(opcao, v):
    """Indices que as regras da entrada pela CLI (lista_da_opcao) recusariam: nome invalido, "*" fora de lugar, nome repetido."""
    ruins = {i for i, n in enumerate(v) if not nome_da_opcao_valido(opcao, n)}
    if "*" in v and len(v) > 1:
        ruins |= {i for i, n in enumerate(v) if n == "*"}
    vistos = set()
    for i, n in enumerate(v):
        if isinstance(n, str):
            if n in vistos:
                ruins.add(i)
            vistos.add(n)
    return sorted(ruins)


def validar_nao_pedidas(cfg, novas):
    """As listas presentes no descritor e nao pedidas valem as mesmas regras da CLI. Chave ausente passa; null e malformado."""
    for k in CHAVES:
        if k in novas or k not in cfg:
            continue
        v = cfg[k]
        ruins = indices_ruins(OPCOES[k], v) if isinstance(v, list) else []
        if not isinstance(v, list) or ruins:
            onde = " (itens nos indices " + ", ".join(str(i) for i in ruins) + ")" if ruins else ""
            raise Falha(f"a lista {k} do runner.json esta malformada{onde} e nao seria regravada nesta chamada; nao gravei.",
                        f"grave tambem essa lista na mesma chamada (ex.: --{OPCOES[k]} \"Gmail\") para corrigi-la")


def gravar(casa, arq_runner, novas, ensaio, cfg_lido=None):
    """Troca so as chaves de `novas`, sobre o que esta no disco dentro da trava. Devolve o valor de antes."""
    if ensaio:
        validar_nao_pedidas(cfg_lido, novas)
        print(f"[ensaio] gravaria {', '.join(novas)} em {arq_runner}.")
        return {}
    recusar_link_na_casa(casa)
    trava = abrir_trava(casa)
    tmp = None
    try:
        original, st = ler_arquivo_comum(arq_runner, "o descritor do agente")
        try:
            runner = json.loads(original.decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as e:
            raise Falha(f"nao consegui ler {arq_runner} dentro da trava: {e}.", f"confira so o formato (sem mostrar valores) com: jq -s length {arq_runner} (deve dar 1) e jq -r '.config | type' {arq_runner} (deve dar object)")
        if not isinstance(runner, dict) or not isinstance(runner.get("config"), dict):
            raise Falha(f"{arq_runner} nao e um JSON com o objeto \"config\".", f"confira so o formato (sem mostrar valores) com: jq -r '.config | type' {arq_runner} (deve dar object)")
        cfg = runner["config"]
        validar_nao_pedidas(cfg, novas)
        antes = {k: cfg.get(k) for k in novas}
        for k, v in novas.items():
            cfg[k] = v  # chave nova entra no fim do config; a existente troca no lugar, sem mexer na ordem
        try:
            texto = json.dumps(runner, indent=2, ensure_ascii=False, allow_nan=False) + "\n"
        except ValueError:
            raise Falha("o runner.json tem um numero que nao cabe em JSON valido depois de lido (ex.: 1e309); nao gravei.",
                        f"corrija o campo com esse numero em {arq_runner} (veja com: jq -c 'paths(type == \"number\")' {arq_runner}) e rode de novo")
        # Fora das tres chaves nada pode mudar de valor: o leitor padrao arredonda numeros (1e-400, inteiros em float grandes).
        def sem_chaves(txt):
            d = json.loads(txt, parse_float=decimal.Decimal, parse_int=int)
            for k in novas:
                d["config"].pop(k, None)
            return d
        if sem_chaves(original.decode("utf-8")) != sem_chaves(texto):
            raise Falha("gravar mudaria um numero de outro campo do runner.json (precisao que o leitor nao preserva); nao gravei.",
                        f"corrija o campo com esse numero em {arq_runner} (veja com: jq -c 'paths(type == \"number\")' {arq_runner}) e rode de novo")
        modo = st.st_mode & 0o7777
        fd_tmp, tmp = tempfile.mkstemp(prefix=f".{arq_runner.name}.", dir=str(arq_runner.parent))
        with os.fdopen(fd_tmp, "w", encoding="utf-8") as ft:
            ft.write(texto)
            ft.flush()
            os.fchmod(ft.fileno(), modo)
            os.fchown(ft.fileno(), st.st_uid, st.st_gid)
        os.replace(tmp, arq_runner)
        tmp = None
    except OSError as e:
        raise Falha(f"nao consegui gravar {arq_runner}: {e}.", "rode como root (sudo dgclaw ...) e confira o espaco em disco; o arquivo original nao foi alterado")
    finally:
        if tmp:
            try:
                os.unlink(tmp)
            except OSError:
                pass
        os.close(trava)
    return antes


def host(a):
    novas = {}
    for k in CHAVES:
        texto = getattr(a, OPCOES[k])
        if texto is not None:
            novas[k] = lista_da_opcao(OPCOES[k], texto)
    casa = Path(a.casa)
    recusar_link_na_casa(casa)
    arq_runner = casa / "runner" / "runner.json"
    runner = ler_json(arq_runner, "o descritor do agente")
    if not isinstance(runner, dict) or not isinstance(runner.get("config"), dict):
        raise Falha(f"{arq_runner} nao e um JSON com o objeto \"config\".", f"confira so o formato (sem mostrar valores) com: jq -r '.config | type' {arq_runner} (deve dar object)")
    cfg = runner["config"]
    if not novas:
        print(f"Sessao leve do agente {a.slug}, como esta no runner.json:")
        for k in CHAVES:
            print(f"  {k}: {mostrar(k, cfg.get(k))}")
        print("")
        print(f"Para gravar: dgclaw agente sessao-leve {a.slug} [--conectores A,B] [--plugins A,B] [--ferramentas A,B]")
        print("Grava so as listas que voce der (use \"\" para lista vazia). Vale na proxima sessao do agente.")
        return 0
    antes = gravar(casa, arq_runner, novas, a.ensaio, cfg)
    if a.ensaio:
        antes = {k: cfg.get(k) for k in novas}   # o ensaio nao abre a trava: o "antes" e o que o host ja leu
    for k, v in novas.items():
        print(f"{k}: antes {mostrar(k, antes.get(k))}"
              f" -> depois {json.dumps(v, ensure_ascii=False)}")
    if not a.ensaio:
        print(f"Gravei em {arq_runner}.")
    print("Nada foi reiniciado. Vale na proxima sessao do agente:")
    print(f"  se ele estiver ligado, quando estiver ocioso rode: dgclaw agente reiniciar {a.slug}")
    print(f"  se ele estiver desligado, rode: dgclaw agente iniciar {a.slug}")
    return 0


def main(argv):
    ap = argparse.ArgumentParser(add_help=False, allow_abbrev=False)
    ap.add_argument("--casa")
    ap.add_argument("--slug")
    ap.add_argument("--conectores", action="append")
    ap.add_argument("--plugins", action="append")
    ap.add_argument("--ferramentas", action="append")
    ap.add_argument("--ensaio", action="store_true")
    a = ap.parse_args(argv)
    for opcao in OPCOES.values():
        if len(getattr(a, opcao) or []) > 1:
            raise Falha(f"--{opcao} apareceu mais de uma vez; nada foi gravado.",
                        f"de uma vez so, com os nomes separados por virgula: --{opcao} A,B")
        if getattr(a, opcao) is not None:
            setattr(a, opcao, getattr(a, opcao)[0])
    if not a.casa or not a.slug:
        raise Falha("faltou --casa ou --slug.", "use: dgclaw agente sessao-leve <slug>")
    return host(a)


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except Falha as e:
        print(f"ERRO: {e.motivo}\nO que fazer: {e.como_resolver}", file=sys.stderr)
        sys.exit(1)

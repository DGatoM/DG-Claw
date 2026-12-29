#!/usr/bin/env python3
"""quarentena.py (DG Claw) — O que NUNCA volta ao agente depois de um modo de seguranca.

POR QUE EXISTE (05/10/2026). O modo de seguranca (_lib/reinicio.py) sobe uma sessao nova
sem a conversa que travou e guarda a mensagem culpada em <ws>/.dgclaw/quarentena/. Mas a
conversa antiga continua no disco, e varias rotinas leem o disco e entregam o que acharam
ao agente: a working memory ("Ultimas conversas", "Agora", "Ontem"), a reflexao da noite
("o que se falou hoje"), a busca em conversas do recall e a memoria semantica. Qualquer
uma delas traria o texto envenenado de volta, e foi exatamente assim que a agente de referência travou a
segunda vez em 30/09: um recado mandou ela reler a conversa morta. Este modulo e a regra
unica que todas essas portas consultam.

O QUE CONTA COMO QUARENTENA
  1. Sessao e horario: o que a sessao anterior registrou DEPOIS do ponto de corte
     (`cortarDepoisDe`). Corte vazio quer dizer a sessao inteira (no segundo corte da agente de referência,
     a sessao toda nasceu do recado que mandou reler o veneno). Vale para quem sabe de
     que sessao e de que hora veio o trecho (thread_log, indice da busca em conversas).
  2. Texto: qualquer trecho que repita 6 palavras seguidas de uma mensagem em quarentena
     (ou a mensagem inteira, se ela for curta). Vale para quem so tem o texto (a memoria
     semantica, o recado que o recall monta).

DE ONDE VEM A REGRA: todo <ws>/.dgclaw/quarentena/*.json (para sempre: o texto nao volta
nem depois que o modo de seguranca acaba) e a marca <ws>/.dgclaw/modo-seguro.json enquanto
ela existir. Arquivo ilegivel e registrado no stderr e ignorado; nunca derruba quem chamou.

CLI:
  quarentena.py filtrar-linhas [--workspace WS]   stdin -> stdout sem as linhas em quarentena
  quarentena.py status [--workspace WS]           quantas regras, em JSON
"""
import json
import os
import re
import sys
import unicodedata
from datetime import datetime, timezone
from pathlib import Path

JANELA = 6       # palavras seguidas que denunciam a mensagem
MINIMO = 3       # mensagem com menos palavras que isto nao vira regra de texto ("oi", "e ai?")
# So na consulta de citacao, que o Web roda em paralelo: os registros vem da casa gravavel pelo agente.
TETO_PALAVRAS = 100_000      # palavras indexadas (cada uma abre no maximo uma sequencia)
TETO_MEMORIA = 256 * 2**20
# A mesma classe de web/lib/invisiveis.js: o CLI tira esses caracteres antes de entregar o texto ao agente.
_IGNORAVEIS = re.compile(
    "[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f"
    "\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufff8\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]")


def _sem_acento(s):
    return "".join(c for c in unicodedata.normalize("NFD", s) if unicodedata.category(c) != "Mn")


def _sem_invisiveis(s):
    s = _IGNORAVEIS.sub("", s)
    if s.isprintable():
        return s
    return "".join(c for c in s if c in "\t\n\r" or unicodedata.category(c) not in ("Cf", "Cc"))


def palavras(texto):
    return re.findall(r"\w+", _sem_acento(_sem_invisiveis(str(texto or ""))).lower())


def _data(s):
    """ISO com ou sem Z, com ou sem fuso (o thread_log grava sem). Sem fuso = UTC."""
    if not s:
        return None
    try:
        dt = datetime.fromisoformat(str(s).strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


class Regras:
    def __init__(self, teto=None):
        self.teto, self.indexadas = teto, 0
        self.cortes = {}       # sessao -> datetime | None (None = a sessao inteira)
        self.janelas = set()   # tuplas de JANELA palavras
        self.curtas = []       # mensagens curtas, como " a b c "

    def __bool__(self):
        return bool(self.cortes or self.janelas or self.curtas)

    def _sessao(self, sessao, corte):
        if not sessao:
            return
        dt = _data(corte)
        if sessao in self.cortes:
            antigo = self.cortes[sessao]
            # dois incidentes na mesma sessao: vale o corte mais cedo (o mais restritivo)
            self.cortes[sessao] = None if (antigo is None or dt is None) else min(antigo, dt)
        else:
            self.cortes[sessao] = dt

    def _texto(self, texto):
        p = palavras(texto)
        if len(p) < MINIMO:
            return
        self.indexadas += len(p)
        if self.teto is not None and self.indexadas > self.teto:
            raise ValueError("registros excedem o limite de palavras")
        if len(p) < JANELA:
            self.curtas.append(" " + " ".join(p) + " ")
            return
        for i in range(len(p) - JANELA + 1):
            self.janelas.add(tuple(p[i:i + JANELA]))

    def texto_bloqueado(self, texto):
        if not (self.janelas or self.curtas):
            return False
        p = palavras(texto)
        if self.curtas:
            corrido = " " + " ".join(p) + " "
            if any(c in corrido for c in self.curtas):
                return True
        return any(tuple(p[i:i + JANELA]) in self.janelas for i in range(len(p) - JANELA + 1))

    def evento_bloqueado(self, sessao, ts, texto):
        """sessao = o id (nome do .jsonl sem extensao). ts = horario do trecho."""
        if sessao in self.cortes:
            corte = self.cortes[sessao]
            if corte is None:
                return True
            quando = _data(ts)
            if quando is None or quando > corte:
                return True  # sem horario legivel, na duvida fica de fora
        return self.texto_bloqueado(texto)


def _ler_json(p):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        print(f"[quarentena] ignorei {p}: {e}", file=sys.stderr)
        return None


def _registro(r, q):
    # A regra de sessao so vale com o corte gravado (reinicio.py grava desde
    # 05/10/2026). Sem a chave, nao da para saber onde comeca o veneno.
    if "cortarDepoisDe" in q:
        r._sessao(q.get("sessaoAnterior"), q.get("cortarDepoisDe"))
    for m in q.get("mensagens") or []:
        r._texto((m or {}).get("texto"))


def carregar(ws=None):
    ws = Path(ws or os.environ.get("DGCLAW_WORKSPACE") or os.getcwd())
    dg = ws / ".dgclaw"
    r = Regras()
    pasta = dg / "quarentena"
    if pasta.is_dir():
        for p in sorted(pasta.glob("*.json")):
            q = _ler_json(p)
            if not isinstance(q, dict):
                continue
            _registro(r, q)
    marca_p = dg / "modo-seguro.json"
    if marca_p.exists():
        m = _ler_json(marca_p)
        if isinstance(m, dict) and m.get("ativo", True):
            r._sessao(m.get("sessaoAnterior"), m.get("cortarDepoisDe"))
    return r


def citacao_permitida(ws, evento):
    """O Web lê a casa por descritores. Arquivo ilegível ou regra incompleta impede a citação."""
    from contextlib import ExitStack
    import stat
    def sessao_valida(valor):
        return isinstance(valor, str) and bool(valor) and valor.strip() == valor

    regras = Regras(TETO_PALAVRAS)
    total = 0
    diretorio = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW

    def registro(pasta, nome):
        nonlocal total
        fd = os.open(nome, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=pasta)
        with os.fdopen(fd, "rb") as arq:
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
                raise ValueError("registro inválido")
            dados = arq.read(min(2**20, 8 * 2**20 - total) + 1)
            total += len(dados)
            if len(dados) > 2**20 or total > 8 * 2**20:
                raise ValueError("registros excedem o limite de leitura")
            return json.loads(dados)

    with ExitStack() as pilha:
        def pasta(nome, pai=None):
            fd = os.open(nome, diretorio, dir_fd=pai)
            pilha.callback(os.close, fd)
            return fd
        casa = pasta(ws)
        try:
            dg = pasta(".dgclaw", casa)
        except FileNotFoundError:
            return True
        try:
            marca = registro(dg, "modo-seguro.json")
        except FileNotFoundError:
            marca = None
        else:
            if not isinstance(marca, dict) or not marca or not isinstance(marca.get("ativo", True), bool):
                return False
        if marca is not None and marca.get("ativo", True):
            if not sessao_valida(marca.get("sessaoAnterior")):
                return False
            regras._sessao(marca["sessaoAnterior"], marca.get("cortarDepoisDe"))
        try:
            quarentena = pasta("quarentena", dg)
        except FileNotFoundError:
            quarentena = None
        if quarentena is not None:
            with os.scandir(quarentena) as entradas:
                for i, entrada in enumerate(entradas):
                    if i >= 1024:
                        raise ValueError("muitos registros")
                    if entrada.name.endswith(".json"):
                        item = registro(quarentena, entrada.name)
                        if not isinstance(item, dict):
                            return False
                        corte = sessao_valida(item.get("sessaoAnterior")) and "cortarDepoisDe" in item
                        if "cortarDepoisDe" in item and not corte:
                            return False
                        mensagens = item.get("mensagens", [])
                        if not isinstance(mensagens, list) or any(not isinstance(m, dict) or not isinstance(m.get("texto"), str) for m in mensagens):
                            return False
                        if not corte and not any(m["texto"].strip() for m in mensagens):
                            return False
                        _registro(regras, item)
    if regras.cortes and not evento.get("sessao"):
        return False
    # "texto" e a mensagem inteira; "trecho" e a forma que vai ao runner (cortada e filtrada).
    return not any(regras.evento_bloqueado(evento.get("sessao"), evento["ts"], t)
                   for t in (evento["texto"], evento.get("trecho", "")))


def filtrar_linhas(texto, regras):
    """Tira as linhas em quarentena. Devolve (texto, quantas saíram)."""
    fora, ficam = 0, []
    for linha in str(texto or "").splitlines():
        if regras.texto_bloqueado(linha):
            fora += 1
        else:
            ficam.append(linha)
    return "\n".join(ficam), fora


def main(argv=None):
    import argparse
    ap = argparse.ArgumentParser(description="Regra da quarentena do modo de seguranca do DG Claw.")
    ap.add_argument("acao", choices=["filtrar-linhas", "status", "consultar-citacao"])
    ap.add_argument("--workspace", default=None)
    a = ap.parse_args(argv)
    if a.acao == "consultar-citacao":
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (TETO_MEMORIA, resource.getrlimit(resource.RLIMIT_AS)[1]))
        print("sim" if citacao_permitida(a.workspace, json.load(sys.stdin)) else "nao")
        return 0
    regras = carregar(a.workspace)
    if a.acao == "status":
        print(json.dumps({"sessoes": len(regras.cortes), "janelas": len(regras.janelas),
                          "curtas": len(regras.curtas)}))
        return 0
    entrada = sys.stdin.read()
    saida, fora = filtrar_linhas(entrada, regras)
    if fora:
        print(f"[quarentena] {fora} linha(s) em quarentena ficaram de fora", file=sys.stderr)
    if saida.strip():
        sys.stdout.write(saida + ("\n" if entrada.endswith("\n") else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())

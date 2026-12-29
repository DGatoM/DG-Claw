#!/usr/bin/env python3
"""Sentinela do servidor do DG Claw (docs/SENTINELA.md, especificação em docs/interno/SENTINELA-ESPEC.md).

Só biblioteca padrão, roda como root com `python3 -I`. Uma rodada por minuto (timer do systemd) mede disco, memória,
agentes e serviços, avisa o dono por Telegram, e-mail, pulso e painel, faz as limpezas do catálogo fechado (faxina.json)
e encerra processo preso dentro do container de um agente. Nunca reinicia agente nem serviço: ela avisa e diz o comando.

Todos os caminhos aceitam o prefixo DGCLAW_RAIZ (testes em raiz falsa). As variáveis DGCLAW_SENTINELA_FALSO,
DGCLAW_SENTINELA_AGORA e DGCLAW_SENTINELA_FALHA_ESCRITA só valem com DGCLAW_SENTINELA_TESTE=1.
"""
import datetime as dt
import errno
import fcntl
import fnmatch
import json
import os
import re
import secrets
import select
import signal
import smtplib
import socket
import ssl
import stat
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from email.message import EmailMessage
from http.client import HTTPException  # a função http() abaixo ocupa o nome do módulo

AQUI = os.path.dirname(os.path.abspath(__file__))
NIVEIS = ["ok", "aviso", "serio", "critico"]
ROTULO = {"aviso": "AVISO", "serio": "SÉRIO", "critico": "CRÍTICO", "ok": "RESOLVIDO"}
EMOJI = {"aviso": "🟡", "serio": "🟠", "critico": "🔴", "ok": "✅"}
PRAZO_RODADA = 45
GB = 1024 ** 3
MB = 1024 ** 2
RESERVA_COMANDOS_S = 15  # com menos que isso de rodada, as consultas por agente não começam comando novo
SERVICOS_SERVIDOR = ["dgclaw-web", "dgclaw-admin", "caddy"]
PONTOS_DISCO = ["/", "/var/lib/dgclaw", "/var/lib/containers", "/var/log", "/tmp", "/home"]
PASTAS_MEDIDAS = ["/var/lib/containers", "/var/log", "/tmp", "/var/tmp", "/root", "/home", "/opt"]
SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,40}$")
TOKEN_TG_RE = re.compile(r"\d{5,20}:[A-Za-z0-9_-]{30,60}")
EMAIL_RE = re.compile(r"^[^@\s,;<>]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,}$")

PADROES = {
    "NOME_SERVIDOR": "", "DISCO_AVISO": 75, "DISCO_SERIO": 85, "DISCO_CRITICO": 92, "DISCO_EXTREMO": 97,
    "RAM_AVISO": 85, "RAM_SERIO": 92, "RAM_CRITICO": 96, "RESERVA_GB": 2.0, "FAXINA_AUTOMATICA": 1,
    "ALIVIO_RAM_AUTOMATICO": 1, "REPETIR_AVISO_MIN": 360, "REPETIR_SERIO_MIN": 60, "REPETIR_CRITICO_MIN": 10,
    "AGENTE_CAIDO_RODADAS": 2, "TELEGRAM_TOKEN": "", "TELEGRAM_CHATS": "", "EMAIL_SMTP_HOST": "",
    "EMAIL_SMTP_PORTA": 587, "EMAIL_USUARIO": "", "EMAIL_SENHA": "", "EMAIL_DE": "", "EMAIL_PARA": "", "PULSO_URL": "",
    "PROCESSO_HORAS": 6, "PROCESSO_MEMORIA_PCT": 60,
}
SEGREDOS = ("TELEGRAM_TOKEN", "EMAIL_SENHA", "PULSO_URL")
LIMIARES = ("DISCO_AVISO", "DISCO_SERIO", "DISCO_CRITICO", "DISCO_EXTREMO", "RAM_AVISO", "RAM_SERIO", "RAM_CRITICO")
_SEGREDOS_ATIVOS = []
_PRAZO = {"fim": None, "canal": None}
_EVENTOS = []
MAX_EVENTOS = 200
_FAKE = {"dados": None, "lido": False}


class PrazoEsgotado(BaseException):
    """Herda de BaseException de propósito: nem as escritas protegidas (OSError) nem os `except Exception` das fases da rodada
    podem engolir o estouro do tempo. Só `rodar()` a trata."""


class ErroSentinela(Exception):
    """Falha que a pessoa precisa entender: o que falhou, com que entrada, o que fazer."""

    def __init__(self, msg, fazer="veja a mensagem acima."):
        super().__init__(msg)
        self.fazer = fazer


# --- ambiente, caminhos, relógio ---------------------------------------------------------------

def teste():
    return os.environ.get("DGCLAW_SENTINELA_TESTE") == "1"


def raiz():
    r = os.environ.get("DGCLAW_RAIZ", "")
    if r and not os.path.isabs(r):
        raise ErroSentinela(f"DGCLAW_RAIZ ({r[:80]!r}) não é um caminho absoluto.", "use um caminho começando com / ou apague a variável.")
    return r


def P(*partes):
    return raiz() + "/" + "/".join(p.strip("/") for p in partes)


def caminhos():
    return {
        "conf": P("etc/dgclaw/sentinela.conf"), "env": P("etc/dgclaw/dgclaw.env"), "agentes": P("etc/dgclaw/agentes.json"),
        "estado": P("var/lib/dgclaw/sentinela/estado.json"), "historico": P("var/lib/dgclaw/sentinela/historico.jsonl"),
        "trava": P("var/lib/dgclaw/sentinela/.trava"), "dir_estado": P("var/lib/dgclaw/sentinela"),
        "painel": P("var/lib/dgclaw/web/sentinela/estado.json"), "dir_painel": P("var/lib/dgclaw/web/sentinela"),
        "reserva": P("var/lib/dgclaw/reserva/balao.bin"), "dir_reserva": P("var/lib/dgclaw/reserva"),
        "log": P("var/log/dgclaw/sentinela.log"), "faxina": os.path.join(AQUI, "faxina.json"),
        "comandos_teste": P("var/lib/dgclaw/sentinela/comandos-teste.log"),
        "dir_parados": P("var/lib/dgclaw/sentinela/parados"),
    }


def agora():
    if teste() and os.environ.get("DGCLAW_SENTINELA_AGORA"):
        try:
            return float(os.environ["DGCLAW_SENTINELA_AGORA"])
        except ValueError:
            raise ErroSentinela(f"DGCLAW_SENTINELA_AGORA ({os.environ['DGCLAW_SENTINELA_AGORA'][:30]!r}) não é um número.", "use os segundos desde 1970.")
    return time.time()


def iso(ts):
    return dt.datetime.fromtimestamp(ts).astimezone().isoformat(timespec="seconds")


def hora_curta(ts):
    return dt.datetime.fromtimestamp(ts).strftime("%d/%m %H:%M")


def fake():
    if not teste() or not os.environ.get("DGCLAW_SENTINELA_FALSO"):
        return None
    if not _FAKE["lido"]:
        caminho = os.environ["DGCLAW_SENTINELA_FALSO"]
        try:
            with open(caminho, encoding="utf-8") as f:
                _FAKE["dados"] = json.load(f)
        except (OSError, ValueError) as e:
            raise ErroSentinela(f"não consegui ler as medições falsas em {caminho} ({e}).", "corrija o JSON ou apague DGCLAW_SENTINELA_FALSO.")
        _FAKE["lido"] = True
    return _FAKE["dados"]


def restante():
    fim = _PRAZO["fim"]
    if fim is None:
        return 9999
    canal = _PRAZO["canal"]
    return (fim if canal is None else min(fim, canal)) - time.time()


def prazo_canal(canais_restantes, teto=20):
    """Cada canal de aviso tem o seu prazo: o que sobra da rodada dividido entre os canais que ainda faltam (com teto), para
    um canal lento não tirar o tempo dos outros. `canais_restantes` 0 solta o prazo."""
    _PRAZO["canal"] = None
    if canais_restantes > 0 and _PRAZO["fim"] is not None:
        _PRAZO["canal"] = time.time() + min(teto, max(2.0, restante() / canais_restantes))


# --- segredos, texto limpo, log ----------------------------------------------------------------

def registra_segredos(cfg):
    _SEGREDOS_ATIVOS.clear()
    for k in SEGREDOS:
        v = str(cfg.get(k) or "")
        if len(v) >= 4:
            _SEGREDOS_ATIVOS.append((k, v))


def limpa(texto, limite=300):
    """Última defesa: nenhum segredo sai em log, estado, JSON ou erro, mesmo que alguém esqueça de tirá-lo."""
    t = str(texto)
    for chave, valor in _SEGREDOS_ATIVOS:
        if chave == "PULSO_URL":
            host = urllib.parse.urlparse(valor).hostname or "?"
            t = t.replace(valor, f"<pulso {host}>")
            sem_esquema = valor.split("://", 1)[-1]
            t = t.replace(sem_esquema, f"<pulso {host}>")
        else:
            t = t.replace(valor, "<senha do e-mail>" if chave == "EMAIL_SENHA" else "<token do Telegram>")
    t = TOKEN_TG_RE.sub("<token do Telegram>", t)
    t = re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", " ", t).replace("\n", " ").replace("\r", " ")
    return t[:limite]


def ev(texto):
    """Evento para o log (gravado no fim da rodada, protegido). Passou de MAX_EVENTOS, um aviso único no lugar do resto."""
    if len(_EVENTOS) < MAX_EVENTOS:
        _EVENTOS.append(f"{iso(agora())} {limpa(texto, 500)}")
    elif len(_EVENTOS) == MAX_EVENTOS:
        _EVENTOS.append(f"{iso(agora())} passou de {MAX_EVENTOS} eventos nesta rodada; os seguintes não foram registrados.")


def nome_seguro(caminho):
    """Nome de pasta vindo do disco é dado, nunca instrução. Escape reversível, sem cortar: cada caractere fora de letras,
    números, ponto, barra, espaço e hífen vira `\\xHH` por byte UTF-8 (a barra invertida vira `\\x5c`), então duas pastas
    diferentes nunca aparecem com o mesmo nome e uma quebra de linha não parte o nome em dois."""
    return "".join(c if re.fullmatch(r"[A-Za-z0-9._/ -]", c) else "".join(f"\\x{b:02x}" for b in c.encode("utf-8", "surrogateescape"))
                   for c in str(caminho))


def corta(texto, limite=120):
    """Para o painel e os avisos: passou do limite, termina em `...`."""
    return texto if len(texto) <= limite else texto[:limite] + "..."


def stderr(texto):
    print(f"[sentinela] {limpa(texto, 600)}", file=sys.stderr)


def falha_escrita_simulada():
    return teste() and os.environ.get("DGCLAW_SENTINELA_FALHA_ESCRITA") == "1"


# --- escrita atômica ---------------------------------------------------------------------------

def garante_pasta(caminho, modo):
    """Cria a pasta com o modo pedido; uma pasta que já existe fica como está (nunca afrouxa permissão alheia)."""
    if not os.path.isdir(caminho):
        os.makedirs(caminho, mode=modo, exist_ok=True)
        os.chmod(caminho, modo)


def grava_atomico(caminho, texto, modo, modo_pasta=0o700):
    if falha_escrita_simulada():
        raise OSError(errno.ENOSPC, "No space left on device (simulado)")
    pasta = os.path.dirname(caminho)
    garante_pasta(pasta, modo_pasta)
    tmp = f"{caminho}.{os.getpid()}.{secrets.token_hex(4)}.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, modo)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(texto)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, modo)
        os.rename(tmp, caminho)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def anexa_linhas(caminho, linhas, modo=0o600, modo_pasta=0o700, teto=1_000_000, manter=500):
    if falha_escrita_simulada():
        raise OSError(errno.ENOSPC, "No space left on device (simulado)")
    garante_pasta(os.path.dirname(caminho), modo_pasta)
    try:
        if os.path.getsize(caminho) > teto:
            with open(caminho, encoding="utf-8", errors="replace") as f:
                resto = f.readlines()[-manter:]
            grava_atomico(caminho, "".join(resto), modo, modo_pasta)
    except FileNotFoundError:
        pass
    fd = os.open(caminho, os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, modo)
    with os.fdopen(fd, "a", encoding="utf-8") as f:
        f.write("".join(l + "\n" for l in linhas))
    os.chmod(caminho, modo)


def protegido(descricao, fn):
    """Roda uma escrita. Se falhar (disco cheio ou outra), registra em stderr e devolve a causa; nunca derruba a rodada."""
    try:
        fn()
        return None
    except OSError as e:
        causa = "disco cheio" if e.errno == errno.ENOSPC else (e.strerror or str(e))
        stderr(f"não consegui gravar {descricao}: {causa}. Libere espaço em disco ou confira as permissões de {raiz() or '/'}var/lib/dgclaw.")
        return causa


# --- configuração ------------------------------------------------------------------------------

def _inteiro(minimo, maximo):
    def v(t):
        if not re.fullmatch(r"\d{1,9}", t):
            raise ValueError(f"precisa ser um número inteiro entre {minimo} e {maximo}")
        n = int(t)
        if not minimo <= n <= maximo:
            raise ValueError(f"precisa ficar entre {minimo} e {maximo}")
        return n
    return v


def _zero_um(t):
    if t not in ("0", "1"):
        raise ValueError("use 0 (desligado) ou 1 (ligado)")
    return int(t)


def _gb(t):
    if not re.fullmatch(r"\d{1,3}(\.\d{1,3})?", t):
        raise ValueError("use um número como 2 ou 0.5 (0 desliga a reserva)")
    n = float(t)
    if n > 100:
        raise ValueError("no máximo 100")
    return n


def _texto(maximo):
    def v(t):
        if len(t) > maximo or re.search(r"[\x00-\x1f\x7f]", t):
            raise ValueError(f"texto simples de até {maximo} caracteres, sem quebra de linha")
        return t
    return v


def _token(t):
    if not re.fullmatch(r"\d{5,20}:[A-Za-z0-9_-]{30,60}", t):
        raise ValueError("não tem o formato de um token do BotFather (números, dois-pontos e letras)")
    return t


def _chats(t):
    itens = [x.strip() for x in t.split(",") if x.strip()]
    if not itens or len(itens) > 20:
        raise ValueError("informe de 1 a 20 ids separados por vírgula")
    for i in itens:
        if not re.fullmatch(r"-?\d{1,20}", i):
            raise ValueError("cada id de chat é um número (pode começar com -)")
    return ",".join(itens)


def _host(t):
    if not re.fullmatch(r"[A-Za-z0-9.-]{1,253}", t):
        raise ValueError("endereço do servidor de e-mail inválido (ex.: smtp.gmail.com)")
    return t


def _email(t):
    if not EMAIL_RE.match(t):
        raise ValueError("e-mail inválido")
    return t


def _emails(t):
    itens = [x.strip() for x in t.split(",") if x.strip()]
    if not itens or len(itens) > 10:
        raise ValueError("informe de 1 a 10 e-mails separados por vírgula")
    for i in itens:
        _email(i)
    return ",".join(itens)


def _url(t):
    try:
        u = urllib.parse.urlparse(t)
    except ValueError:
        raise ValueError("endereço inválido")
    if len(t) > 500 or re.search(r"\s", t):
        raise ValueError("endereço longo demais ou com espaço")
    local = teste() and u.scheme == "http" and u.hostname == "127.0.0.1"
    if u.scheme != "https" and not local:
        raise ValueError("precisa começar com https://")
    if not u.hostname:
        raise ValueError("faltou o nome do servidor")
    if u.username or u.password:
        raise ValueError("não pode ter usuário nem senha dentro do endereço")
    return t


VALIDADORES = {
    "NOME_SERVIDOR": _texto(80), "DISCO_AVISO": _inteiro(1, 99), "DISCO_SERIO": _inteiro(1, 99),
    "DISCO_CRITICO": _inteiro(1, 99), "DISCO_EXTREMO": _inteiro(1, 99), "RAM_AVISO": _inteiro(1, 99),
    "RAM_SERIO": _inteiro(1, 99), "RAM_CRITICO": _inteiro(1, 99), "RESERVA_GB": _gb, "FAXINA_AUTOMATICA": _zero_um,
    "ALIVIO_RAM_AUTOMATICO": _zero_um, "REPETIR_AVISO_MIN": _inteiro(1, 100000), "REPETIR_SERIO_MIN": _inteiro(1, 100000),
    "REPETIR_CRITICO_MIN": _inteiro(1, 100000), "AGENTE_CAIDO_RODADAS": _inteiro(1, 60), "TELEGRAM_TOKEN": _token,
    "TELEGRAM_CHATS": _chats, "EMAIL_SMTP_HOST": _host, "EMAIL_SMTP_PORTA": _inteiro(1, 65535), "EMAIL_USUARIO": _texto(200),
    "EMAIL_SENHA": _texto(200), "EMAIL_DE": _email, "EMAIL_PARA": _emails, "PULSO_URL": _url,
    "PROCESSO_HORAS": _inteiro(0, 10000), "PROCESSO_MEMORIA_PCT": _inteiro(0, 99),
}


def _tira_aspas(v):
    v = v.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in "'\"":
        v = v[1:-1]
    return v


def ordem_limiares_ok(cfg):
    d = [cfg[k] for k in ("DISCO_AVISO", "DISCO_SERIO", "DISCO_CRITICO", "DISCO_EXTREMO")]
    r = [cfg[k] for k in ("RAM_AVISO", "RAM_SERIO", "RAM_CRITICO")]
    return all(a < b for a, b in zip(d, d[1:])) and all(a < b for a, b in zip(r, r[1:]))


def ler_pares(caminho):
    """Lê o sentinela.conf como texto (nunca executa). Devolve ({chave: valor_texto}, [problemas])."""
    pares, problemas = {}, []
    try:
        with open(caminho, encoding="utf-8", errors="replace") as f:
            linhas = f.read().splitlines()
    except FileNotFoundError:
        return pares, problemas
    except OSError as e:
        raise ErroSentinela(f"não consegui ler {caminho} ({e.strerror or e}).", "confira a permissão do arquivo (deve ser 600, dono root).")
    for n, linha in enumerate(linhas, 1):
        s = linha.strip()
        if not s or s.startswith("#"):
            continue
        m = re.fullmatch(r"([A-Z][A-Z0-9_]*)=(.*)", s)
        if not m:
            problemas.append(f"linha {n} de {caminho} não é CHAVE=valor; ignorei.")
            continue
        pares[m.group(1)] = _tira_aspas(m.group(2))
    return pares, problemas


def ler_config(caminho=None):
    """Devolve (cfg completa com padrões, problemas). Valor inválido: padrão e o motivo, nunca o valor de um segredo."""
    caminho = caminho or caminhos()["conf"]
    pares, problemas = ler_pares(caminho)
    cfg = dict(PADROES)
    for chave, texto in pares.items():
        if chave not in PADROES:
            problemas.append(f"chave desconhecida {chave} em {caminho}; ignorei.")
            continue
        if texto == "":
            continue
        try:
            cfg[chave] = VALIDADORES[chave](texto)
        except ValueError as e:
            problemas.append(f"valor de {chave} em {caminho} recusado ({e}); usei o padrão." if chave in SEGREDOS
                             else f"valor {texto[:40]!r} de {chave} em {caminho} recusado ({e}); usei o padrão.")
    if not ordem_limiares_ok(cfg):
        problemas.append("os limiares de disco e memória precisam ficar em ordem crescente (aviso < sério < crítico < extremo); voltei todos ao padrão.")
        for k in LIMIARES:
            cfg[k] = PADROES[k]
    registra_segredos(cfg)
    return cfg, problemas


def nome_servidor(cfg):
    if cfg["NOME_SERVIDOR"]:
        return cfg["NOME_SERVIDOR"]
    try:
        with open(caminhos()["env"], encoding="utf-8", errors="replace") as f:
            for linha in f:
                m = re.fullmatch(r"\s*DGCLAW_DOMINIO=(.*)", linha.rstrip("\n"))
                if m and _tira_aspas(m.group(1)):
                    return _tira_aspas(m.group(1))[:80]
    except OSError:
        pass
    return socket.gethostname()


PERGUNTAS = [
    ("NOME_SERVIDOR", "Nome do servidor nas mensagens (Enter mantém, vazio = usar o domínio)", False),
    ("TELEGRAM_TOKEN", "Token do bot do Telegram (o BotFather entrega; não aparece enquanto você digita)", True),
    ("TELEGRAM_CHATS", "Id(s) do seu chat no Telegram, separados por vírgula", False),
    ("EMAIL_SMTP_HOST", "Servidor SMTP do e-mail (ex.: smtp.gmail.com; Enter pula o e-mail)", False),
    ("EMAIL_SMTP_PORTA", "Porta SMTP (587 usa STARTTLS, 465 usa SSL)", False),
    ("EMAIL_USUARIO", "Usuário do e-mail", False),
    ("EMAIL_SENHA", "Senha do e-mail (senha de app; não aparece enquanto você digita)", True),
    ("EMAIL_DE", "E-mail que envia os avisos", False),
    ("EMAIL_PARA", "E-mail(s) que recebem os avisos, separados por vírgula", False),
    ("PULSO_URL", "Endereço de ping do pulso externo (healthchecks.io; não aparece enquanto você digita)", True),
]


def pergunta_valores():
    """Pergunta cada campo no terminal. Segredo por getpass (sem eco); o resto por input. Enter mantém o que já está; '-' apaga."""
    import getpass
    pares, _ = ler_pares(caminhos()["conf"])
    novos = {}
    print("Responda cada pergunta. Enter mantém o valor atual; digite - para apagar.")
    for chave, texto, segredo in PERGUNTAS:
        atual = pares.get(chave, "")
        estado = ("já configurado" if atual else "não configurado") if segredo else (f"atual: {atual}" if atual else "não configurado")
        for tentativa in range(3):
            prompt = f"{texto} [{estado}]: "
            v = (getpass.getpass(prompt) if segredo else input(prompt)).strip()
            if v == "":
                break
            if v == "-":
                novos[chave] = ""
                break
            try:
                VALIDADORES[chave](v)
            except ValueError as e:
                print(f"  Não serve: {e}. Tente de novo.")
                continue
            novos[chave] = v
            break
        else:
            raise ErroSentinela(f"o valor de {chave} foi recusado 3 vezes. Nada foi gravado.", "confira o formato e rode de novo: sudo dgclaw sentinela configurar --perguntar")
    return novos


def le_pares_da_entrada():
    novos = {}
    for n, linha in enumerate(sys.stdin.read().splitlines(), 1):
        s = linha.strip()
        if not s or s.startswith("#"):
            continue
        m = re.fullmatch(r"([A-Z][A-Z0-9_]*)=(.*)", s)
        if not m:
            raise ErroSentinela(f"a linha {n} da entrada não é CHAVE=valor.", "mande uma linha por chave, ou use o modo que pergunta: sudo dgclaw sentinela configurar --perguntar")
        chave, texto = m.group(1), _tira_aspas(m.group(2))
        if chave not in PADROES:
            raise ErroSentinela(f"a chave {chave} (linha {n}) não existe na sentinela.", "as chaves válidas: " + ", ".join(PADROES))
        if texto != "":
            try:
                VALIDADORES[chave](texto)
            except ValueError as e:
                shown = "" if chave in SEGREDOS else f" ({texto[:40]!r})"
                raise ErroSentinela(f"valor de {chave}{shown} recusado: {e}. Nada foi gravado.", f"corrija o valor de {chave} e mande de novo.")
        novos[chave] = texto
    return novos


def configurar(args=()):
    """Grava CHAVE=valor no sentinela.conf. Duas entradas, o mesmo caminho validado: --perguntar (terminal, segredo sem eco) ou
    pares pela entrada padrão (o painel usa). Nunca por argumento de comando: apareceria no ps, em /proc/<pid>/cmdline e no histórico."""
    if "--perguntar" in args:
        novos = pergunta_valores()
        if not novos:
            print("Nada mudou.")
            return 0
    else:
        novos = le_pares_da_entrada()
    if not novos:
        raise ErroSentinela("a entrada veio vazia: não recebi nenhum CHAVE=valor.", "use o modo que pergunta: sudo dgclaw sentinela configurar --perguntar")
    caminho = caminhos()["conf"]
    pares, _ = ler_pares(caminho)
    teste_cfg = dict(PADROES)
    for k, v in {**pares, **novos}.items():
        if k in PADROES and v != "":
            try:
                teste_cfg[k] = VALIDADORES[k](v)
            except ValueError:
                pass
    if not ordem_limiares_ok(teste_cfg):
        raise ErroSentinela("com esses valores os limiares ficariam fora de ordem (aviso < sério < crítico < extremo). Nada foi gravado.",
                            "ajuste os números de DISCO_* e RAM_* para ficarem crescentes e mande de novo.")
    try:
        with open(caminho, encoding="utf-8", errors="replace") as f:
            linhas = f.read().splitlines()
    except FileNotFoundError:
        linhas = []
    except OSError as e:
        raise ErroSentinela(f"não consegui ler {caminho} ({e.strerror or e}).", "confira a permissão do arquivo (deve ser 600, dono root).")
    ja = set()
    for i, l in enumerate(linhas):
        m = re.fullmatch(r"\s*([A-Z][A-Z0-9_]*)=.*", l)
        if m and m.group(1) in novos:
            linhas[i] = f"{m.group(1)}={novos[m.group(1)]}"
            ja.add(m.group(1))
    for k, v in novos.items():
        if k not in ja:
            linhas.append(f"{k}={v}")
    try:
        grava_atomico(caminho, "\n".join(linhas) + "\n", 0o600, 0o755)
    except OSError as e:
        raise ErroSentinela(f"não consegui gravar {caminho} ({e.strerror or e}).", "libere espaço no disco ou confira as permissões e tente de novo.")
    print("Gravei: " + ", ".join(novos) + f" em {caminho}.")
    return 0


# --- comandos externos -------------------------------------------------------------------------

SAIDA_MAX = 256 * 1024
RC_FALHA_CMD = (124, 125, 126, 127)  # o comando não chegou a responder: tempo esgotado, podman falhou, sem permissão, não achado
ENABLED_RECONHECIDOS = {"enabled", "enabled-runtime", "disabled", "static", "masked", "masked-runtime", "linked", "linked-runtime", "indirect", "generated", "alias", "transient", "bad"}
ACTIVE_RECONHECIDOS = {"active", "inactive", "failed", "activating", "deactivating", "reloading", "maintenance", "refreshing"}


def cmd(args, timeout=10):
    """Roda um comando sem shell. Devolve (código, saída). Em teste, só registra e responde com o JSON falso. A saída lida tem
    teto de SAIDA_MAX bytes (o stderr é descartado): passou disso, o comando é morto e o código é 124, com o que coube."""
    if fake() is not None:
        return cmd_falso(args)
    t = max(1, min(timeout, restante() - 1)) if _PRAZO["fim"] else timeout
    try:
        p = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL,
                             env={"PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"})
    except FileNotFoundError:
        return 127, ""
    except OSError as e:
        return 126, f"{e}"
    fim = time.monotonic() + t
    lido, codigo = bytearray(), None
    try:
        while True:
            falta = fim - time.monotonic()
            if falta <= 0 or not select.select([p.stdout], [], [], falta)[0]:
                codigo = 124
                break
            pedaco = os.read(p.stdout.fileno(), 65536)
            if not pedaco:
                break
            lido += pedaco
            if len(lido) > SAIDA_MAX:
                del lido[SAIDA_MAX:]
                codigo = 124
                break
        if codigo is None:
            try:
                codigo = p.wait(timeout=max(0.1, fim - time.monotonic()))
            except subprocess.TimeoutExpired:
                codigo = 124
    finally:
        if p.poll() is None:
            p.kill()
        p.wait()
        p.stdout.close()
    return codigo, lido.decode("utf-8", "replace")


def cmd_falso(args):
    f = fake()
    try:
        garante_pasta(caminhos()["dir_estado"], 0o700)
        with open(caminhos()["comandos_teste"], "a", encoding="utf-8") as lg:
            lg.write(" ".join(args) + "\n")
    except OSError:
        pass
    pod = f.get("podman", {})
    a = list(args)
    if a[:2] == ["podman", "inspect"]:
        slug = a[-1].replace("dgclaw-", "", 1)
        if "CgroupPath" in " ".join(a):
            v = pod.get("cgroup", {}).get(slug)
            return (0, f"{v} {pod.get('inspect', {}).get(slug, 'running')}\n") if v else (125, "")
        if "StartedAt" in " ".join(a):
            return 0, pod.get("iniciado", {}).get(slug, "2026-01-01 00:00:00 +0000 UTC") + "\n"
        st = pod.get("inspect", {}).get(slug, "running")
        return (125, "") if st in ("ausente", "erro") else (0, st + "\n")
    if a[:3] == ["podman", "container", "exists"]:
        st = pod.get("inspect", {}).get(a[-1].replace("dgclaw-", "", 1), "running")
        return (1 if st == "ausente" else 125 if st == "erro" else 0), ""
    if a[:2] == ["podman", "stats"]:
        return 0, json.dumps(pod.get("stats", []))
    if a[:2] == ["podman", "exec"] and len(a) >= 6 and a[3] == "systemctl":
        slug = a[2].replace("dgclaw-", "", 1)
        info = pod.get("exec", {}).get(slug, {})
        if a[4] in ("is-enabled", "is-active") and f"{a[4][3:]}_rc" in info:
            return info[f"{a[4][3:]}_rc"], ""
        if a[4] == "is-enabled":
            v = info.get("enabled", "disabled")
            return (0 if v == "enabled" else 1), v + "\n"
        if a[4] == "is-active":
            v = info.get("chrome_active" if a[5] == "dgclaw-tela-chrome.service" else "active", "active")
            return (0 if v == "active" else 3), v + "\n"
        if a[5] == "dgclaw-tela-chrome.service" and a[4] in ("stop", "start"):
            return info.get(f"chrome_{a[4]}_rc", 0), ""
        return 0, ""
    if a[:2] == ["systemctl", "is-active"]:
        v = f.get("servicos", {}).get(a[-1], False if a[-1] == "dgclaw-ronda.service" else True)
        if isinstance(v, str):
            return (0 if v == "active" else 3), v + "\n"
        return (0, "active\n") if v else (3, "inactive\n")
    if a[:2] == ["systemctl", "show"]:
        if a[-1] in f.get("cat_rc", {}):
            return f["cat_rc"][a[-1]], f.get("cat_saida", {}).get(a[-1], "")
        padrao = a[-1] in SERVICOS_SERVIDOR if "servicos" not in f else a[-1] in f["servicos"]
        return (0, "loaded\n") if padrao else (0, "not-found\n")
    if "du" in a:
        pastas = f.get("pastas", {})
        return 0, "".join(f"{b}\t{p}\0" for p, b in pastas.items())
    return 0, ""


def existe_servico(nome):
    """True se a unidade existe, False se não existe, None se a consulta foi inconclusiva (tempo esgotado, sem permissão,
    comando não achado, falha de conexão com o barramento do systemd): inconclusiva não prova que a unidade sumiu. Só o
    LoadState "not-found" diz que ela não existe."""
    rc, saida = cmd(["systemctl", "show", "-p", "LoadState", "--value", nome], 5)
    estado = saida.strip()
    if rc != 0 or not estado:
        return None
    return False if estado == "not-found" else True


def servico_ativo(nome, estados=("active",)):
    rc, saida = cmd(["systemctl", "is-active", nome], 5)
    return saida.strip() in estados


# --- HTTP, Telegram, e-mail, pulso -------------------------------------------------------------

class _SemRedirecionar(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def _motivo_rede(razao):
    """Motivo de uma falha de rede numa lista fechada: nada do que o outro lado escreveu entra no texto."""
    if isinstance(razao, (socket.timeout, TimeoutError)):
        return "tempo esgotado"
    if isinstance(razao, ConnectionRefusedError):
        return "conexão recusada"
    if isinstance(razao, socket.gaierror):
        return "não achei o endereço"
    if isinstance(razao, ssl.SSLError):
        return "falha na conexão segura (TLS)"
    return "sem resposta"


def http(url, metodo="GET", dados=None, cabecalhos=None, timeout=10):
    """Devolve o status HTTP. Não segue redirecionamento e não lê o corpo (os canais só precisam do status). Levanta OSError
    com motivo legível se não houver resposta."""
    req = urllib.request.Request(url, data=dados, method=metodo, headers=cabecalhos or {})
    # ProxyHandler({}): a sentinela nunca usa proxy. O padrão do Python leria http_proxy/HTTPS_PROXY do ambiente do serviço e
    # mandaria o token do Telegram para ele.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _SemRedirecionar)
    t = max(1, min(timeout, restante() - 1)) if _PRAZO["fim"] else timeout
    try:
        with opener.open(req, timeout=t) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code
    except HTTPException:
        raise OSError("a resposta do servidor veio cortada")
    except urllib.error.URLError as e:
        raise OSError(_motivo_rede(e.reason))
    except (socket.timeout, TimeoutError):
        raise OSError("tempo esgotado")


def base_telegram():
    v = os.environ.get("DGCLAW_SENTINELA_TELEGRAM_API", "")
    if v and (v.startswith("https://") or re.fullmatch(r"http://127\.0\.0\.1:\d{1,5}", v)):
        return v.rstrip("/")
    if v:
        stderr("DGCLAW_SENTINELA_TELEGRAM_API ignorada: só vale https:// ou http://127.0.0.1:<porta>.")
    return "https://api.telegram.org"


def envia_telegram(cfg, texto):
    """(ok, motivo). Todos os chats; ok se ao menos um recebeu."""
    chats = [c for c in cfg["TELEGRAM_CHATS"].split(",") if c]
    ok, motivos = 0, []
    for i, c in enumerate(chats, 1):
        # Destino pela posição na lista: o id do chat não vai para log, estado nem JSON. A resposta do Telegram também não.
        if restante() < 1:
            motivos.append(f"destino {i}: acabou o tempo do Telegram nesta rodada")
            continue
        corpo = urllib.parse.urlencode({"chat_id": c, "text": texto[:4000]}).encode()
        try:
            st = http(f"{base_telegram()}/bot{cfg['TELEGRAM_TOKEN']}/sendMessage", "POST", corpo,
                         {"Content-Type": "application/x-www-form-urlencoded"}, 10)
        except OSError as e:
            motivos.append(f"destino {i}: {limpa(e, 120)}")
            continue
        if 200 <= st < 300:
            ok += 1
        else:
            motivos.append(f"destino {i}: o Telegram respondeu {st}")
    return ok > 0, "; ".join(motivos)


MOTIVOS_EMAIL = (
    (smtplib.SMTPAuthenticationError, "o servidor de e-mail recusou o usuário ou a senha"),
    (smtplib.SMTPRecipientsRefused, "o servidor de e-mail recusou o destinatário"),
    (smtplib.SMTPSenderRefused, "o servidor de e-mail recusou o remetente"),
    (smtplib.SMTPException, "o servidor de e-mail devolveu um erro"),
    (OSError, "não consegui conectar ao servidor de e-mail"),
    # UnicodeError é ValueError: o smtplib só codifica usuário e senha em ASCII, e a montagem da mensagem também pode recusar.
    (ValueError, "a senha ou o usuário do e-mail têm caractere que o servidor não aceita"),
)


def envia_email(cfg, texto):
    para = [x for x in cfg["EMAIL_PARA"].split(",") if x]
    host, porta = cfg["EMAIL_SMTP_HOST"], int(cfg["EMAIL_SMTP_PORTA"])
    espera = max(1, min(15, restante() - 1))
    try:
        msg = EmailMessage()
        msg["Subject"] = texto.splitlines()[0][:200] if texto else "Aviso da sentinela"
        msg["From"] = cfg["EMAIL_DE"]
        msg["To"] = ", ".join(para)
        msg.set_content(texto)
        if teste() and host in ("127.0.0.1", "localhost"):
            s = smtplib.SMTP(host, porta, timeout=espera)
        elif porta == 465:
            s = smtplib.SMTP_SSL(host, porta, timeout=espera, context=ssl.create_default_context())
        else:
            s = smtplib.SMTP(host, porta, timeout=espera)
            s.ehlo()
            s.starttls(context=ssl.create_default_context())
            s.ehlo()
        with s:
            if cfg["EMAIL_USUARIO"] and cfg["EMAIL_SENHA"]:
                s.login(cfg["EMAIL_USUARIO"], cfg["EMAIL_SENHA"])
            s.send_message(msg)
        return True, ""
    except (smtplib.SMTPException, OSError, ValueError) as e:
        # O texto que o servidor de e-mail devolveu não entra no motivo: só uma causa da lista abaixo.
        return False, next(m for t, m in MOTIVOS_EMAIL if isinstance(e, t))


def envia_pulso(cfg, falha_texto=None):
    url = cfg["PULSO_URL"]
    try:
        if falha_texto is None:
            st = http(url, "GET", None, None, 10)
        else:
            u = urllib.parse.urlsplit(url)
            falha = urllib.parse.urlunsplit(u._replace(path=u.path.rstrip("/") + "/fail"))
            st = http(falha, "POST", falha_texto.encode("utf-8")[:4000], {"Content-Type": "text/plain; charset=utf-8"}, 10)
    except OSError as e:
        return False, limpa(e, 150)
    return (200 <= st < 300), ("" if 200 <= st < 300 else f"o serviço de pulso respondeu {st}")


def canais_configurados(cfg):
    return {
        "telegram": bool(cfg["TELEGRAM_TOKEN"] and cfg["TELEGRAM_CHATS"]),
        "email": bool(cfg["EMAIL_SMTP_HOST"] and cfg["EMAIL_DE"] and cfg["EMAIL_PARA"]),
        "pulso": bool(cfg["PULSO_URL"]),
    }


# --- medições ----------------------------------------------------------------------------------

def nivel_de(pct, lim):
    n = 0
    for i, l in enumerate(lim, 1):
        if pct >= l:
            n = i
    return n


def com_histerese(pct, lim, anterior):
    """Sobe na hora; desce só quando fica 3 pontos abaixo do limiar do nível atual."""
    bruto = nivel_de(pct, lim)
    if bruto >= anterior:
        return bruto
    n = anterior
    while n > 0 and pct < lim[n - 1] - 3:
        n -= 1
    return max(n, bruto)


def medir_disco():
    f = fake()
    if f is not None and "disco" in f:
        dev_reserva = None
        try:
            dev_reserva = os.stat(caminhos()["dir_reserva"]).st_dev
        except OSError:
            pass
        out = []
        for d in f["disco"]:
            tot = float(d.get("total_gb", 40.0))
            pct = float(d["usado_pct"])
            out.append({"ponto": d["ponto"], "usado_pct": pct, "livre_gb": float(d.get("livre_gb", round(tot * (100 - pct) / 100, 1))),
                        "total_gb": tot, "inodes_pct": float(d.get("inodes_pct", 0.0)),
                        "dev": dev_reserva if d["ponto"] in ("/", "/var/lib/dgclaw") else -1})
        return out
    vistos, out = set(), []
    for p in PONTOS_DISCO:
        caminho = (raiz() or "/") if p == "/" else P(p)
        try:
            sv, st = os.statvfs(caminho), os.stat(caminho)
        except OSError:
            continue
        if st.st_dev in vistos:
            continue
        vistos.add(st.st_dev)
        usado = sv.f_blocks - sv.f_bfree
        total = usado + sv.f_bavail
        pct = usado / total * 100 if total else 0.0
        ino = (sv.f_files - sv.f_ffree) / sv.f_files * 100 if sv.f_files else 0.0
        out.append({"ponto": p, "usado_pct": round(pct, 1), "livre_gb": round(sv.f_bavail * sv.f_frsize / GB, 1),
                    "total_gb": round(total * sv.f_frsize / GB, 1), "inodes_pct": round(ino, 1), "dev": st.st_dev})
    return out


def pior_pct(discos):
    return max([max(d["usado_pct"], d["inodes_pct"]) for d in discos] or [0.0])


def medir_ram():
    f = fake()
    if f is not None and "ram" in f:
        r = f["ram"]
        return {"usado_pct": float(r["usado_pct"]), "disponivel_mb": int(r.get("disponivel_mb", 1000)),
                "total_mb": int(r.get("total_mb", 8000)), "swap_pct": float(r.get("swap_pct", 0)), "processos": r.get("processos", [])}
    info = {}
    try:
        with open("/proc/meminfo", encoding="utf-8") as fh:
            for l in fh:
                m = re.match(r"(\w+):\s+(\d+)", l)
                if m:
                    info[m.group(1)] = int(m.group(2))
        total, disp = info["MemTotal"], info["MemAvailable"]
    except (OSError, KeyError) as e:
        raise ErroSentinela(f"não consegui ler /proc/meminfo ({e}).", "confira se o /proc está montado.")
    sw_t, sw_l = info.get("SwapTotal", 0), info.get("SwapFree", 0)
    return {"usado_pct": round((total - disp) / total * 100, 1), "disponivel_mb": disp // 1024, "total_mb": total // 1024,
            "swap_pct": round((sw_t - sw_l) / sw_t * 100, 1) if sw_t else 0.0, "processos": None}


def processos_ram():
    """Os 5 que mais usam memória: soma de RSS por nome (como o vigia da ronda)."""
    soma = {}
    try:
        for pid in os.listdir("/proc"):
            if not pid.isdigit():
                continue
            try:
                with open(f"/proc/{pid}/status", encoding="utf-8", errors="replace") as f:
                    txt = f.read()
            except OSError:
                continue
            nome = re.search(r"^Name:\s+(.+)$", txt, re.M)
            rss = re.search(r"^VmRSS:\s+(\d+)", txt, re.M)
            if nome and rss:
                soma[nome.group(1)] = soma.get(nome.group(1), 0) + int(rss.group(1)) // 1024
    except OSError:
        return []
    return sorted(([n, mb] for n, mb in soma.items()), key=lambda x: -x[1])[:5]


def porta_do_runner(r):
    """Porta do runner de um agente, só se o endereço é desta máquina; None se foi recusado."""
    try:
        u = urllib.parse.urlparse(r if "://" in r else "//" + r)
        return u.port if u.hostname in ("127.0.0.1", "localhost") else None
    except ValueError:
        return None


def ler_agentes(ja_conhecidos=False):
    """Lista de agentes; [] se ainda não há cadastro (e nenhum agente era conhecido); None se o cadastro não deu para ler, não
    tem a lista `agentes` ou sumiu depois de a sentinela já conhecer agentes (não é o mesmo que vazio)."""
    try:
        with open(caminhos()["agentes"], encoding="utf-8") as f:
            dados = json.load(f)
        if not isinstance(dados, dict) or not isinstance(dados.get("agentes"), list) or not all(isinstance(x, dict) for x in dados["agentes"]):
            raise ValueError("não é um objeto com a lista de agentes")
    except FileNotFoundError:
        if ja_conhecidos:
            ev(f"o registro de agentes {caminhos()['agentes']} sumiu; sem ele não sei quais agentes vigiar. Mantive o último estado conhecido.")
            return None
        return []
    except (OSError, ValueError) as e:
        ev(f"não consegui ler o registro de agentes {caminhos()['agentes']} ({e}); sem ele não sei quais agentes vigiar. Mantive o último estado conhecido.")
        return None
    out = []
    for a in dados["agentes"]:
        # Mesma regra do painel (web/lib/registro.js): sem `tipo`, o slug "admin" é o Admin e os demais são agentes.
        tipo = a.get("tipo")
        tipo = tipo.strip() if isinstance(tipo, str) and tipo.strip() else ("admin" if a.get("slug") == "admin" else "agente")
        if tipo != "agente":
            continue
        if not isinstance(a.get("slug"), str) or not SLUG_RE.match(a["slug"]):
            ev(f"o registro de agentes {caminhos()['agentes']} tem um agente sem nome válido (slug {limpa(str(a.get('slug', '')), 40) or 'ausente'}); sem ele não sei quais agentes vigiar. Mantive o último estado conhecido.")
            return None
        if porta_do_runner(str(a.get("runner", ""))) is None:
            ev(f"o registro de agentes {caminhos()['agentes']} tem o agente {a['slug']} com um endereço de runner que a sentinela recusa (só aceita 127.0.0.1 ou localhost, com porta); sem ele não sei vigiar esse agente. Mantive o último estado conhecido.")
            return None
        out.append({"slug": a["slug"], "nome": a.get("nome") or a["slug"], "runner": str(a.get("runner", "")),
                    "container": a.get("container") or f"dgclaw-{a['slug']}"})
    return out


def consulta_runner(ag):
    """(ok, motivo_registro). Só fala com a própria máquina. Não lê o corpo: o status basta."""
    f = fake()
    if f is not None and "runners" in f:
        return f["runners"].get(ag["slug"], "ok") == "ok", ""
    porta = porta_do_runner(ag["runner"])
    if porta is None:
        return None, "registro com endereço fora da máquina"
    try:
        st = http(f"http://127.0.0.1:{porta}/api/saude", "GET", None, None, 3)
    except OSError:
        return False, ""
    return 200 <= st < 300, ""


def consulta_todos(agentes, prazo_s=8):
    """Consulta todos os runners em threads daemon, com um prazo ABSOLUTO para a fase inteira. O timeout do socket só
    limita cada espera, não o total: um runner que responde 1 byte por segundo prenderia a rodada. Quem não voltou no prazo
    conta como falha (a thread fica para trás e morre com o processo)."""
    import threading
    resultados = {}

    def um(ag):
        try:
            resultados[ag["slug"]] = consulta_runner(ag)
        except Exception:  # noqa: BLE001 - falha de um runner é "sem resposta", nunca derruba a rodada
            resultados[ag["slug"]] = (False, "")

    fim = time.time() + prazo_s
    ths = []
    for ag in agentes:
        t = threading.Thread(target=um, args=(ag,), daemon=True)
        t.start()
        ths.append(t)
    for t in ths:
        t.join(max(0.0, fim - time.time()))
    for ag in agentes:
        if ag["slug"] not in resultados:
            ev(f"o runner do agente {ag['slug']} não respondeu em {prazo_s} s; contei como sem resposta.")
            resultados[ag["slug"]] = (False, "")
    return dict(resultados)


def motivo_container(ag):
    rc, saida = cmd(["podman", "inspect", "-f", "{{.State.Status}}", ag["container"]], 10)
    estado = saida.strip()
    if rc != 0 or not estado:
        return "container não existe"
    if estado == "running":
        return "container ligado mas o programa do agente não responde"
    return "container parado"


def parado_pelo_dono(ag):
    """Marcador gravado por `dgclaw agente parar` E container fora do ar. O marcador guarda o StartedAt da execução que o dono
    parou: se o container já subiu de novo por outro caminho (StartedAt diferente), o marcador é de outra vida e é apagado,
    senão esconderia uma queda futura. Marcador vazio (StartedAt não lido na hora de parar) vale só enquanto o container
    não for visto ligado. Container que não existe é problema, não parada. Devolve None (não medido) quando falta tempo na rodada."""
    caminho = os.path.join(caminhos()["dir_parados"], ag["slug"])
    try:
        st = os.lstat(caminho)
        if not stat.S_ISREG(st.st_mode):
            return False
        fd = os.open(caminho, os.O_RDONLY | os.O_NOFOLLOW)
        with os.fdopen(fd, encoding="utf-8", errors="replace") as f:
            gravado = f.read(200).strip()
    except FileNotFoundError:
        return False
    except OSError as e:
        ev(f"não consegui ler o marcador de parada do agente {ag['slug']} em {caminho} ({e.strerror or e}); tratei como não parado.")
        return False
    if restante() < RESERVA_COMANDOS_S:
        return None
    rc, saida = cmd(["podman", "inspect", "-f", "{{.State.Status}}", ag["container"]], 10)
    estado = saida.strip()
    if rc != 0:
        return False
    vencido = False
    if gravado:
        rc2, iniciado = cmd(["podman", "inspect", "-f", "{{.State.StartedAt}}", ag["container"]], 10)
        vencido = rc2 == 0 and iniciado.strip() != gravado
        # Container ainda ligado muito depois de o marcador nascer: a parada não se completou, e ele esconderia uma queda futura
        # da mesma execução (mesmo StartedAt).
        if estado == "running" and agora() - st.st_mtime > 300:
            vencido = True
    elif estado == "running":
        vencido = True
    if vencido:
        try:
            os.unlink(caminho)
        except OSError as e:
            ev(f"não consegui apagar o marcador de parada vencido {caminho} ({e.strerror or e}).")
        return False
    return estado not in ("", "running")


def comando_para(ag, motivo):
    if motivo == "container não existe":
        return "peça ao Admin para recriar o agente"
    if motivo == "container parado":
        return f"sudo dgclaw agente iniciar {ag['slug']}"
    return f"sudo dgclaw agente reiniciar {ag['slug']}"


# --- limpeza de arquivos (à prova de link simbólico) -------------------------------------------

def _dev(st):
    return st.st_dev


def espaco_livre():
    try:
        sv = os.statvfs(raiz() or "/")
        return sv.f_bavail * sv.f_frsize
    except OSError:
        return 0


MAX_PROFUNDIDADE = 64
MAX_ENTRADAS = 200_000
MAX_CASADOS = 5000  # nomes que um curinga pode casar numa pasta: o agente controla os nomes e a memória da sentinela é pequena
_PARCIAL = {"v": False}  # a limpeza em curso parou por limite (entradas, tempo): o item não terminou
_ABRE_DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


class Excedido(Exception):
    """A pasta passou do limite de profundidade, de entradas ou de tempo: o item para, o resto da rodada segue."""


def _confere_limites(entradas):
    if entradas > MAX_ENTRADAS:
        raise Excedido(f"mais de {MAX_ENTRADAS} entradas")
    if _acabou_tempo():
        raise Excedido("o tempo da faxina acabou")


def _acabou_tempo():
    lim = _PRAZO.get("limite")
    return lim is not None and time.time() > lim


_MONTAGENS = {"lidas": False, "pontos": None}


def montagens_do_sistema():
    """Pontos de montagem de /proc/self/mountinfo, lidos uma vez por processo (bind mount incluído: o st_dev dele é o mesmo
    do disco de origem, então só a lista de montagens o denuncia). Devolve o conjunto de pontos, ou None se o arquivo não
    pôde ser lido."""
    if not _MONTAGENS["lidas"]:
        _MONTAGENS["lidas"] = True
        caminho = P("proc/self/mountinfo") if raiz() else "/proc/self/mountinfo"
        pontos = set()
        try:
            # Em bytes e decodificado como o sistema decodifica nomes (os.fsdecode): um nome que não é UTF-8 válido fica igual
            # ao que os.readlink e os.listdir devolvem, e a comparação com a montagem não falha por causa da decodificação.
            with open(caminho, "rb") as f:
                for l in f:
                    p = l.split(b" ")
                    if len(p) > 4 and p[4] != b"/":
                        mp = re.sub(rb"\\([0-7]{3})", lambda m: bytes([int(m.group(1), 8)]), p[4])
                        pontos.add(os.path.realpath(P(os.fsdecode(mp))))
            _MONTAGENS["pontos"] = pontos
        except OSError as e:
            ev(f"não consegui ler {caminho} ({e.strerror or e}); sem a lista de montagens a faxina não limpa nada.")
    return _MONTAGENS["pontos"]


def e_montagem(fd, rotulo):
    """True (e registra) se a pasta aberta em `fd` é um ponto de montagem: a faxina nunca atravessa montagem, nem bind mount.
    Sem a lista de montagens, vale como montagem (não limpa)."""
    pontos = montagens_do_sistema()
    try:
        onde = os.readlink(f"/proc/self/fd/{fd}")
    except OSError:
        onde = None
    if pontos is not None and onde is not None and onde not in pontos:
        return False
    ev(f"pulei {rotulo}: é um ponto de montagem" if pontos is not None and onde is not None else f"pulei {rotulo}: não consegui conferir se é montagem")
    return True


def arvore(fd_pai, nome, apagar):
    """Soma (e, se `apagar`, remove) a pasta `nome` de dentro de `fd_pai`. ITERATIVA, com pilha explícita: uma árvore de mil
    níveis não estoura a recursão do Python. Cada pasta é aberta com O_NOFOLLOW e dir_fd; link simbólico nunca é seguido
    (só o link é apagado). Funciona no Python 3.10 (o shutil.rmtree(dir_fd=) só existe no 3.11). Devolve os bytes."""
    total, entradas = 0, 0
    fd0 = os.open(nome, _ABRE_DIR, dir_fd=fd_pai)
    if e_montagem(fd0, nome):
        os.close(fd0)
        return 0
    pilha = []  # (fd, iterador do scandir, nome dentro do pai)
    nao_vazias = set()  # níveis da pilha que guardam uma montagem pulada: não dá para apagá-los
    try:
        try:
            pilha.append((fd0, os.scandir(fd0), nome))
        except BaseException:
            os.close(fd0)
            raise
        while pilha:
            fd_a, it, nome_a = pilha[-1]
            try:
                e = next(it)
            except StopIteration:
                nivel = len(pilha) - 1
                pilha.pop()
                it.close()
                os.close(fd_a)
                if apagar and nivel not in nao_vazias:
                    os.rmdir(nome_a, dir_fd=pilha[-1][0] if pilha else fd_pai)
                nao_vazias.discard(nivel)
                continue
            entradas += 1
            _confere_limites(entradas)
            if e.is_dir(follow_symlinks=False):
                if len(pilha) >= MAX_PROFUNDIDADE:
                    raise Excedido(f"mais de {MAX_PROFUNDIDADE} níveis de pastas")
                try:
                    cfd = os.open(e.name, _ABRE_DIR, dir_fd=fd_a)
                except FileNotFoundError:
                    continue
                if e_montagem(cfd, f"{nome_a}/{e.name}"):
                    os.close(cfd)
                    nao_vazias.update(range(len(pilha)))
                    continue
                try:
                    pilha.append((cfd, os.scandir(cfd), e.name))
                except BaseException:
                    os.close(cfd)
                    raise
            else:
                try:
                    total += e.stat(follow_symlinks=False).st_size
                except OSError:
                    pass
                if apagar:
                    os.unlink(e.name, dir_fd=fd_a)
    finally:
        while pilha:
            fd_a, it, _ = pilha.pop()
            try:
                it.close()
            finally:
                os.close(fd_a)
    return total


def _abre_filho(fd, nome, rotulo):
    try:
        novo = os.open(nome, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
        if e_montagem(novo, rotulo):
            os.close(novo)
            return None
        return novo
    except FileNotFoundError:
        return None
    except OSError as e:
        if e.errno in (errno.ELOOP, errno.ENOTDIR):
            try:
                eh_link = stat.S_ISLNK(os.stat(nome, dir_fd=fd, follow_symlinks=False).st_mode)
            except OSError:
                eh_link = False
            ev(f"pulei {rotulo}: é um link simbólico" if eh_link else f"pulei {rotulo}: não é uma pasta")
        else:
            ev(f"pulei {rotulo}: {e.strerror or e}")
        return None


def _tamanho_dir(fd_pai, nome):
    try:
        return arvore(fd_pai, nome, False)
    except (OSError, Excedido):
        return 0


def _casa(fd, parte, rotulo):
    """Nomes da pasta que casam com `parte`, lidos um a um (sem carregar nem ordenar a lista inteira) e com o mesmo limite de
    entradas e de tempo da faxina: passou dele, vale o que já casou e o resto fica para a próxima faxina."""
    if not any(c in parte for c in "*?["):
        return [parte]
    achados, entradas = [], 0
    try:
        with os.scandir(fd) as it:
            for e in it:
                entradas += 1
                _confere_limites(entradas)
                if fnmatch.fnmatch(e.name, parte):
                    if len(achados) >= MAX_CASADOS:
                        raise Excedido(f"mais de {MAX_CASADOS} nomes casam com {parte!r}")
                    achados.append(e.name)
    except Excedido as ex:
        _PARCIAL["v"] = True
        ev(f"li só parte de {rotulo or '.'}: {ex}; o que não li será tentado na próxima faxina.")
    except OSError:
        return []
    return achados


def _percorre(fd, partes, rotulo, simular):
    total = 0
    for nome in _casa(fd, partes[0], rotulo):
        rot = f"{rotulo}/{nome}" if rotulo else nome
        if len(partes) == 1:
            try:
                st = os.stat(nome, dir_fd=fd, follow_symlinks=False)
            except FileNotFoundError:
                continue
            except OSError as e:
                ev(f"pulei {rot}: {e.strerror or e}")
                continue
            if stat.S_ISLNK(st.st_mode):
                ev(f"pulei {rot}: é um link simbólico")
            elif not stat.S_ISDIR(st.st_mode):
                ev(f"pulei {rot}: não é uma pasta")
            else:
                try:
                    total += arvore(fd, nome, not simular)
                except Excedido as e:
                    _PARCIAL["v"] = True
                    ev(f"parei em {rot}: {e}; o que ficou será tentado na próxima faxina.")
                except OSError as e:
                    ev(f"não consegui apagar {rot} por inteiro: {e.strerror or e}")
        else:
            fdc = _abre_filho(fd, nome, rot)
            if fdc is None:
                continue
            try:
                total += _percorre(fdc, partes[1:], rot, simular)
            finally:
                os.close(fdc)
    return total


def limpar_cache_agentes(item, simular=False):
    """Casas dos agentes: descer com O_NOFOLLOW e dir_fd, componente por componente, e apagar com `arvore` (iterativa)."""
    base = P(item["base"])
    try:
        fd_base = os.open(base, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    except FileNotFoundError:
        return 0
    except OSError as e:
        ev(f"não consegui abrir {base} para a faxina dos agentes ({e.strerror or e}).")
        return 0
    if e_montagem(fd_base, item["base"]):
        os.close(fd_base)
        return 0
    total = 0
    try:
        for slug in sorted(os.listdir(fd_base)):
            fd_slug = _abre_filho(fd_base, slug, slug)
            if fd_slug is None:
                continue
            try:
                fd_casa = _abre_filho(fd_slug, item["casa"], f"{slug}/{item['casa']}")
                if fd_casa is None:
                    continue
                try:
                    for caminho in item["caminhos"]:
                        total += _percorre(fd_casa, caminho.split("/"), slug, simular)
                finally:
                    os.close(fd_casa)
            finally:
                os.close(fd_slug)
    finally:
        os.close(fd_base)
    return total


def ler_catalogo():
    caminho = caminhos()["faxina"]
    try:
        with open(caminho, encoding="utf-8") as f:
            dados = json.load(f)
        itens = dados["itens"]
        assert isinstance(itens, list)
        return itens
    except (OSError, ValueError, KeyError, AssertionError) as e:
        raise ErroSentinela(f"não consegui ler o catálogo da faxina em {caminho} ({e}).", "a cópia do DG Claw está incompleta: rode sudo dgclaw atualizar ou o instalador de novo.")


REMOTOS = ("fuse", "nfs", "cifs", "smb", "sshfs", "9p", "overlay")
LOCAIS = ("ext2", "ext3", "ext4", "xfs", "btrfs", "f2fs", "zfs")


def ler_montagens():
    """[(ponto_de_montagem_do_sistema, tipo)] de /proc/mounts (em raiz falsa, de <raiz>/proc/mounts)."""
    caminho = P("proc/mounts") if raiz() else "/proc/mounts"
    out = []
    try:
        with open(caminho, encoding="utf-8", errors="replace") as f:
            for l in f:
                p = l.split()
                if len(p) >= 3:
                    mp = re.sub(r"\\([0-7]{3})", lambda m: chr(int(m.group(1), 8)), p[1])
                    out.append((mp, p[2]))
    except OSError as e:
        if raiz() == "":
            ev(f"não consegui ler {caminho} ({e.strerror or e}); não sei quais pastas são montagens remotas.")
    return out


def montagens_remotas():
    """Pontos de montagem fuse/nfs/cifs/sshfs/9p/overlay. Um rclone montado parece ocupar disco, não ocupa, e o du nele trava."""
    return [mp for mp, t in ler_montagens() if mp != "/" and t.startswith(REMOTOS)]


def no_sistema(caminho):
    """Caminho como o sistema o vê (sem o prefixo da raiz falsa dos testes)."""
    return caminho[len(raiz()):] or "/" if raiz() and caminho.startswith(raiz()) else caminho


def dentro_de(caminho, base):
    base = base.rstrip("/")
    return caminho == base or caminho.startswith(base + "/")


def filtra_alvos(alvos, remotos):
    """(alvos que valem a pena medir, [motivos das puladas]). Pula montagem remota, o que não existe e o que já está dentro
    de outro alvo do mesmo sistema de arquivos (não soma a mesma pasta duas vezes)."""
    puladas, validos = [], []
    for a in alvos:
        sis = no_sistema(a)
        mont = next((mp for mp in remotos if dentro_de(sis, mp)), None)
        if mont:
            puladas.append(f"{nome_seguro(sis)}: é montagem remota ({nome_seguro(mont)}), o du nela trava e não ocupa disco desta máquina")
            continue
        try:
            if os.path.islink(a) and not os.path.isdir(a):
                continue
            validos.append((os.path.realpath(a), os.stat(a).st_dev, a))
        except OSError:
            continue
    validos.sort(key=lambda x: len(x[0]))
    mantidos = []
    for real, dev, a in validos:
        if any(dev == d2 and dentro_de(real, r2) for r2, d2, _ in mantidos):
            puladas.append(f"{nome_seguro(no_sistema(a))}: já está dentro de outra pasta medida")
            continue
        mantidos.append((real, dev, a))
    return [a for _, _, a in mantidos], puladas


def du_bytes(caminhos_, timeout=20, extra=None, excluir=()):
    """Um du (com nice/ionice) numa lista de caminhos. Devolve ({caminho: bytes}, completou)."""
    base = ["nice", "-n", "19", "ionice", "-c3", "du", "-x", "--null"] + (extra if extra else ["-s"]) + ["-B1"]
    base += [f"--exclude={x}" for x in excluir]
    rc, saida = cmd(base + ["--"] + list(caminhos_), timeout)
    res = {}
    for registro in saida.split("\0"):
        m = re.fullmatch(r"(\d+)\t(.+)", registro, re.DOTALL)
        if m:
            res[m.group(2)] = int(m.group(1))
    return res, rc != 124


def du_por_pasta(alvos, total_s, por_pasta_s, extra=None):
    """Um du por pasta, cada um com o seu tempo, dentro de um orçamento total. Devolve (resultado, completo, puladas)."""
    remotos = montagens_remotas()
    alvos, puladas = filtra_alvos(alvos, remotos)
    fim = time.time() + total_s
    res, completo = {}, True
    for a in alvos:
        sobra = fim - time.time()
        if sobra < 2:
            puladas.append(f"{nome_seguro(no_sistema(a))}: acabou o tempo da medição")
            completo = False
            continue
        r, ok = du_bytes([a], min(por_pasta_s, sobra), extra, [mp for mp in remotos if dentro_de(mp, no_sistema(a))])
        res.update(r)
        if not ok:
            completo = False
            puladas.append(f"{nome_seguro(no_sistema(a))}: a medição passou do tempo e ficou parcial")
    return res, completo, puladas


def estima_item(item):
    """Quanto o item liberaria, em bytes (None se não dá para estimar)."""
    t = item["tipo"]
    if t == "cache-agente":
        return limpar_cache_agentes(item, simular=True)
    if t == "journal-vacuum":
        r, _ = du_bytes([P("var/log/journal")], 20)
        return max(0, sum(r.values()) - 500 * MB) if r else None
    if t == "podman-prune-dangling":
        rc, s = cmd(["podman", "images", "--filter", "dangling=true", "--format", "json"], 20)
        try:
            return sum(int(i.get("Size", 0)) for i in json.loads(s)) if rc == 0 else None
        except (ValueError, AttributeError, TypeError):
            return None
    return None


def executa_item(item, timeout):
    """Roda um item do catálogo; só tipos conhecidos, nunca comando livre. Devolve (código, parcial): parcial é True quando a
    limpeza parou por limite de entradas ou de tempo e o item precisa rodar de novo."""
    t = item["tipo"]
    _PARCIAL["v"] = False
    if t == "journal-vacuum":
        rc, _ = cmd(["journalctl", "--vacuum-size=500M"], timeout)
    elif t == "podman-prune-dangling":
        rc, _ = cmd(["podman", "image", "prune", "-f"], timeout)
    elif t == "cache-agente":
        limpar_cache_agentes(item)
        rc = 0
    else:
        raise ErroSentinela(f"o item {item.get('id')} do catálogo tem tipo desconhecido ({t!r}).", "o catálogo só muda por versão nova do DG Claw.")
    return rc, _PARCIAL["v"]


def faxinar_agora(ids=None, executar=True):
    """Roda (ou simula) o catálogo. Devolve lista de {id, descricao, liberou_mb, ok, pulado}; respeita o prazo da rodada."""
    itens = ler_catalogo()
    resultado = []
    for item in itens:
        if ids is not None and item["id"] not in ids:
            continue
        if not executar:
            est = estima_item(item)
            resultado.append({"id": item["id"], "descricao": item["descricao"], "estimativa_mb": None if est is None else round(est / MB, 1)})
            continue
        if (_PRAZO["fim"] and restante() < 8) or _acabou_tempo():
            resultado.append({"id": item["id"], "descricao": item["descricao"], "liberou_mb": 0, "ok": False, "pulado": True})
            continue
        antes = espaco_livre()
        try:
            rc, parcial = executa_item(item, 30 if not _PRAZO.get("limite") else max(1, min(30, _PRAZO["limite"] - time.time())))
        except Exception as e:  # noqa: BLE001 - um item que falha não impede os outros
            ev(f"faxina {item.get('id')} falhou ({type(e).__name__}: {e}).")
            resultado.append({"id": item["id"], "descricao": item["descricao"], "liberou_mb": 0, "ok": False, "pulado": False})
            continue
        lib = max(0, espaco_livre() - antes)
        if rc != 0:
            ev(f"faxina {item['id']}: o comando terminou com código {rc}.")
        resultado.append({"id": item["id"], "descricao": item["descricao"], "liberou_mb": round(lib / MB, 1), "ok": rc == 0, "pulado": False, "parcial": parcial})
        if parcial:
            ev(f"faxina {item['id']}: parcial, parou por limite e o que ficou será tentado de novo.")
    return resultado


# --- reserva de disco --------------------------------------------------------------------------

def tamanho_reserva(cfg, discos):
    ponto = next((d for d in discos if d["ponto"] == "/var/lib/dgclaw"), None) or next((d for d in discos if d["ponto"] == "/"), None)
    gb = cfg["RESERVA_GB"]
    if ponto:
        gb = min(gb, ponto["total_gb"] * 0.05)
    return gb, ponto


def reserva_existe():
    try:
        return os.path.getsize(caminhos()["reserva"]) > 0
    except OSError:
        return False


def extremo_na_reserva(cfg, discos):
    """True se algum ponto acima do limite extremo está no MESMO disco da reserva. Um /tmp separado lotado não ganha nada com
    a reserva de /var/lib/dgclaw, e o disco dos agentes perderia a proteção à toa."""
    try:
        dev_reserva = _dev(os.stat(caminhos()["reserva"]))
    except OSError:
        return False
    for d in discos:
        if max(d["usado_pct"], d["inodes_pct"]) < cfg["DISCO_EXTREMO"]:
            continue
        try:
            if _dev(os.stat(P(d["ponto"]))) == dev_reserva:
                return True
        except OSError:
            continue
    return False


def apaga_reserva():
    """Devolve os bytes liberados (0 se não havia reserva). Não escreve nada: é a primeira coisa quando o disco está lotado."""
    try:
        tam = os.path.getsize(caminhos()["reserva"])
        os.unlink(caminhos()["reserva"])
        return tam
    except FileNotFoundError:
        return 0
    except OSError as e:
        stderr(f"não consegui apagar a reserva {caminhos()['reserva']} ({e.strerror or e}).")
        return 0


def cria_reserva(cfg, discos):
    """(ok, motivo). Cria com posix_fallocate (blocos de verdade) só se o uso depois dela ficar abaixo de DISCO_AVISO."""
    if cfg["RESERVA_GB"] <= 0:
        return False, "a reserva está desligada (RESERVA_GB=0)"
    gb, ponto = tamanho_reserva(cfg, discos)
    if ponto is None:
        return False, "não consegui medir o disco de /var/lib/dgclaw"
    if gb <= 0:
        return False, "o disco é pequeno demais para uma reserva"
    depois = ponto["usado_pct"] + gb / ponto["total_gb"] * 100 if ponto["total_gb"] else 100
    if depois >= cfg["DISCO_AVISO"]:
        return False, f"com a reserva o disco ficaria em {depois:.0f}% (o aviso começa em {cfg['DISCO_AVISO']}%)"
    caminho = caminhos()["reserva"]
    if falha_escrita_simulada():
        return False, "disco cheio (simulado)"
    try:
        garante_pasta(os.path.dirname(caminho), 0o700)
        fd = os.open(caminho, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
        try:
            os.posix_fallocate(fd, 0, int(gb * GB))
            os.fsync(fd)
        finally:
            os.close(fd)
        os.chmod(caminho, 0o600)
    except OSError as e:
        try:
            os.unlink(caminho)
        except OSError:
            pass
        return False, f"não consegui reservar {gb:.1f} GB ({e.strerror or e})"
    return True, f"{gb:.1f}".replace(".", ",") + " GB"


# --- estado interno ----------------------------------------------------------------------------

def estado_inicial():
    return {"versao": 1, "rodadas": 0, "disco": {"nivel": 0}, "ram": {"nivel": 0, "subindo": 0, "criticas": 0},
            "agentes": {}, "servicos": {}, "notificado": {}, "ultimo_aviso_em": None, "problema_desde": None, "seq": 0,
            "aviso": None, "pendente": None, "faxina": {"ultima": None, "restantes": []},
            "alivio": {"chrome": {}, "fechados": []}, "reserva": {"criada_em": None, "liberada_em": None, "abaixo_desde": None},
            "pastas": None, "acoes": [], "canais": {"ultimo_envio_ok": None, "ultima_falha": None}, "config_hash": None,
            "seq_acao": 0, "processos": {}, "sufoco": {"servidor": None, "agentes": {}}}


def carrega_estado():
    caminho = caminhos()["estado"]
    base = estado_inicial()
    try:
        with open(caminho, encoding="utf-8") as f:
            dados = json.load(f)
        for k, v in base.items():
            dados.setdefault(k, v)
        # Estado gravado por versão antiga: sem "fechados" (ou com lixo no lugar) a lista recomeça vazia.
        alivio = dados["alivio"] if isinstance(dados.get("alivio"), dict) else {}
        if not isinstance(alivio.get("chrome"), dict):
            alivio["chrome"] = {}
        alivio["fechados"] = [x for x in alivio["fechados"] if isinstance(x, str) and SLUG_RE.match(x)] if isinstance(alivio.get("fechados"), list) else []
        dados["alivio"] = alivio
        # Sufoco de outro formato (versão antiga guardava só o número) ou com lixo vale como sem medição.
        suf = dados["sufoco"] if isinstance(dados.get("sufoco"), dict) else {}

        def valido(x):
            return (isinstance(x, dict) and type(x.get("n")) is int and type(x.get("em")) in (int, float, type(None))
                    and isinstance(x.get("raiz", ""), str))

        agentes = suf["agentes"] if isinstance(suf.get("agentes"), dict) else {}
        dados["sufoco"] = {"servidor": suf.get("servidor") if valido(suf.get("servidor")) else None,
                           "agentes": {k: v for k, v in agentes.items() if valido(v)}}
        if type(suf.get("em")) in (int, float):
            dados["sufoco"]["em"] = suf["em"]
        if isinstance(suf.get("boot"), str):
            dados["sufoco"]["boot"] = suf["boot"]
        if isinstance(suf.get("adiado"), str) and SLUG_RE.match(suf["adiado"]):
            dados["sufoco"]["adiado"] = suf["adiado"]
        return dados
    except FileNotFoundError:
        return base
    except (OSError, ValueError) as e:
        ev(f"o estado interno {caminho} estava ilegível ({e}); recomecei do zero.")
        return base


def fmt_gb(x):
    return f"{x:.1f}".replace(".", ",")


def fmt_bytes(b):
    if b >= GB:
        return f"{b / GB:.1f}".replace(".", ",") + " GB"
    return f"{b / MB:.0f} MB"


def duracao(seg):
    m = int(seg // 60)
    if m < 60:
        return f"{max(m, 1)} min"
    h, m = divmod(m, 60)
    return f"{h} h" + (f" {m} min" if m else "")


# --- rodada ------------------------------------------------------------------------------------

def maiores_pastas(est, agora_ts):
    cache = est.get("pastas")
    if cache and agora_ts - cache["em"] < 1800 and cache.get("lista") is not None:
        return cache["lista"], cache.get("completo", True)
    alvos = [P("var/lib/dgclaw/agentes")] + [P(x) for x in PASTAS_MEDIDAS]
    res, completo, puladas = du_por_pasta(alvos, 20, 8)
    for p in puladas:
        ev(f"maiores pastas: pulei {p}")
    lista = [{"caminho": corta(nome_seguro(no_sistema(c))), "gb": round(b / GB, 1)} for c, b in sorted(res.items(), key=lambda x: -x[1])[:5]]
    est["pastas"] = {"em": agora_ts, "lista": lista, "completo": completo and bool(res)}
    return lista, completo and bool(res)


def etiqueta_nivel(n):
    return NIVEIS[n]


def pega_trava():
    """Trava exclusiva do estado (a mesma da rodada). BlockingIOError se alguém a segura; OSError se não deu para criá-la."""
    c = caminhos()
    garante_pasta(c["dir_estado"], 0o700)
    fd = os.open(c["trava"], os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BaseException:
        os.close(fd)
        raise
    return fd


def trava_manual():
    """Comandos à mão que mudam o estado usam a mesma trava da rodada, da leitura até a gravação. Sem ela, para com o motivo."""
    try:
        return pega_trava()
    except BlockingIOError:
        raise ErroSentinela("uma rodada da sentinela está em andamento e segura a trava do estado.", "espere um minuto e rode o comando de novo.")
    except OSError as e:
        raise ErroSentinela(f"não consegui criar a trava {caminhos()['trava']} ({e.strerror or e}).", "libere espaço no disco ou confira as permissões de /var/lib/dgclaw e rode de novo.")


def rodar():
    cfg, problemas = ler_config()
    t0 = time.time()
    _PRAZO["fim"] = t0 + PRAZO_RODADA
    ligado = desde_o_boot()  # antes da reserva, da faxina e das consultas: é o que separa uma rodada da outra
    c = caminhos()
    # Disco lotado: a reserva sai ANTES de qualquer escrita (até criar a trava é escrever). É o que devolve fôlego ao resto.
    discos = medir_disco()
    reserva_liberada = 0
    if reserva_existe() and extremo_na_reserva(cfg, discos):
        reserva_liberada = apaga_reserva()
    # trava: outra rodada viva = sai sem fazer nada (e sem gravar estado: quem a segura é dono dele)
    trava = None
    try:
        trava = pega_trava()
    except BlockingIOError:
        return 0
    except OSError as e:
        stderr(f"não consegui criar a trava {c['trava']} ({e.strerror or e}); sigo sem ela.")
        trava = None

    def _alarme(*_):
        raise PrazoEsgotado("a rodada passou do limite de tempo")

    signal.signal(signal.SIGALRM, _alarme)
    signal.alarm(PRAZO_RODADA + 8)
    try:
        return _rodada(cfg, problemas, discos, reserva_liberada, ligado)
    except PrazoEsgotado as e:
        stderr(f"{e}: parei a rodada; a próxima começa do zero.")
        return 0
    finally:
        signal.alarm(0)
        if trava is not None:
            os.close(trava)


def _rodada(cfg, problemas, discos, reserva_liberada, ligado):
    c = caminhos()
    agora_ts = agora()
    pior = pior_pct(discos)
    est = carrega_estado()
    est["rodadas"] += 1
    if problemas:
        h = "|".join(problemas)
        if h != est.get("config_hash"):
            for p in problemas:
                ev(f"configuração: {p}")
        est["config_hash"] = h
    else:
        est["config_hash"] = None
    mudancas, acoes = [], []
    if reserva_liberada > 0:
        est["reserva"]["liberada_em"] = agora_ts
        acoes.append({"em": agora_ts, "tipo": "reserva", "descricao": f"liberei a reserva de emergência de {fmt_bytes(reserva_liberada)}",
                      "texto": f"liberei a reserva de emergência de {fmt_bytes(reserva_liberada)}. Isso compra tempo, não resolve: libere espaço agora"})
        ev(f"reserva liberada ({fmt_bytes(reserva_liberada)}): o disco passou de {cfg['DISCO_EXTREMO']}%.")

    ram = medir_ram()
    # --- níveis de disco e RAM
    lim_d = [cfg["DISCO_AVISO"], cfg["DISCO_SERIO"], cfg["DISCO_CRITICO"]]
    lim_r = [cfg["RAM_AVISO"], cfg["RAM_SERIO"], cfg["RAM_CRITICO"]]
    nd_ant = est["disco"]["nivel"]
    nd = com_histerese(pior, lim_d, nd_ant)
    est["disco"]["nivel"] = nd
    if nd != nd_ant:
        ev(f"disco: {NIVEIS[nd_ant]} -> {NIVEIS[nd]} ({pior:.0f}%).")
    nr_ant = est["ram"]["nivel"]
    bruto_r = nivel_de(ram["usado_pct"], lim_r)
    if bruto_r > nr_ant:
        est["ram"]["subindo"] += 1
        nr = bruto_r if est["ram"]["subindo"] >= 2 else nr_ant
    else:
        est["ram"]["subindo"] = 0
        nr = com_histerese(ram["usado_pct"], lim_r, nr_ant)
    est["ram"]["nivel"] = nr
    if nr != nr_ant:
        ev(f"memória: {NIVEIS[nr_ant]} -> {NIVEIS[nr]} ({ram['usado_pct']:.0f}%).")
    est["ram"]["criticas"] = est["ram"]["criticas"] + 1 if nr == 3 else 0
    for k, (ant, atual) in {"disco": (nd_ant, nd), "ram": (nr_ant, nr)}.items():
        if atual > est["notificado"].get(k, 0):
            mudancas.append(("subida", k))

    # --- agentes
    agentes = ler_agentes(bool(est["agentes"]))
    cadastro_mal = agentes is None
    if cadastro_mal:
        agentes = []
    monit_mal = ["não consegui ler o cadastro de agentes"] if cadastro_mal else []
    vistos = set()
    painel_agentes = []
    rodada_canal = est["rodadas"] % 5 == 0
    canal_sem_tempo = False
    try:
        respostas = consulta_todos(agentes)
    except Exception as e:  # noqa: BLE001
        ev(f"a consulta aos agentes falhou ({type(e).__name__}: {e}); tratei como sem resposta.")
        respostas = {}
    for ag in agentes:
        try:
            slug = ag["slug"]
            vistos.add(slug)
            s = est["agentes"].setdefault(slug, {"falhas": 0, "estado": "ok", "desde": None, "motivo": "", "canal": "ok", "canal_desde": None})
            ok, motivo_reg = respostas.get(ag["slug"], (False, ""))
            pelo_dono = parado_pelo_dono(ag)
            if pelo_dono is None:
                ev(f"agente {slug}: faltou tempo na rodada para conferir se foi parado pelo dono; mantive o último estado.")
                continue
            if pelo_dono:
                s["falhas"] = 0
                s["estado"], s["desde"], s["motivo"] = "parado", None, "parado pelo dono"
                s["canal"], s["canal_desde"] = "ok", None
            elif ok is None:
                s["estado"], s["motivo"] = "desconhecido", motivo_reg
            elif ok:
                s["falhas"] = 0
                if s["estado"] == "caido":
                    mudancas.append(("voltou", slug))
                    ev(f"agente {slug} voltou a responder.")
                if s["estado"] in ("caido", "desconhecido", "parado"):
                    s["estado"], s["desde"], s["motivo"] = "ok", None, ""
            else:
                s["falhas"] += 1
                if s["falhas"] >= cfg["AGENTE_CAIDO_RODADAS"] and s["estado"] != "caido" and restante() < RESERVA_COMANDOS_S:
                    ev(f"agente {slug}: faltou tempo na rodada para conferir o container; a queda será decidida na próxima.")
                elif s["falhas"] >= cfg["AGENTE_CAIDO_RODADAS"] and s["estado"] != "caido":
                    s["estado"], s["desde"] = "caido", agora_ts
                    s["motivo"] = motivo_container(ag)
                    mudancas.append(("caiu", slug))
                    ev(f"agente {slug} fora do ar: {s['motivo']}.")
            confere_canal = rodada_canal and s["estado"] not in ("caido", "parado")
            if confere_canal and restante() < 20:
                if not canal_sem_tempo:
                    ev("sobrou menos de 20 s da rodada: pulei as verificações do canal do WhatsApp que faltavam; o estado do canal ficou como estava.")
                    canal_sem_tempo = True
                confere_canal = False
            if confere_canal:
                rc, st = cmd(["podman", "inspect", "-f", "{{.State.Status}}", ag["container"]], 10)
                if rc == 0 and st.strip() == "running":
                    parado = None  # None: a medição falhou, o estado do canal não muda
                    rc1, o1 = cmd(["podman", "exec", ag["container"], "systemctl", "is-enabled", "dgclaw-whatsapp.service"], 10)
                    habilitado = o1.strip()
                    if rc1 in RC_FALHA_CMD or habilitado not in ENABLED_RECONHECIDOS:
                        ev(f"agente {slug}: não consegui medir o canal do WhatsApp (is-enabled: código {rc1}, resposta {limpa(habilitado, 40) or 'vazia'}); mantive o estado anterior.")
                    elif habilitado == "enabled":
                        rc2, o2 = cmd(["podman", "exec", ag["container"], "systemctl", "is-active", "dgclaw-whatsapp.service"], 10)
                        ativo = o2.strip()
                        if rc2 in RC_FALHA_CMD or ativo not in ACTIVE_RECONHECIDOS:
                            ev(f"agente {slug}: não consegui medir o canal do WhatsApp (is-active: código {rc2}, resposta {limpa(ativo, 40) or 'vazia'}); mantive o estado anterior.")
                        else:
                            parado = ativo != "active"
                    else:
                        parado = False
                    if parado is None:
                        pass
                    elif parado and s["canal"] == "ok":
                        s["canal"], s["canal_desde"] = "caido", agora_ts
                        mudancas.append(("canal", slug))
                        ev(f"agente {slug}: o canal do WhatsApp parou.")
                    elif not parado and s["canal"] == "caido":
                        s["canal"], s["canal_desde"] = "ok", None
                        mudancas.append(("canal_voltou", slug))
                        ev(f"agente {slug}: o canal do WhatsApp voltou.")
        except Exception as e:  # noqa: BLE001 - uma fase que falha nunca pode impedir avisos, pulso e estado
            ev(f"não consegui conferir o agente {ag['slug']} ({type(e).__name__}: {e}); sigo com os outros.")
    if not cadastro_mal:
        for slug in list(est["agentes"]):
            if slug not in vistos:
                del est["agentes"][slug]
    # Sem o cadastro, o último estado conhecido de cada agente continua valendo (o nome só vem do cadastro: vai o slug).
    for ag in agentes or [{"slug": sl, "nome": sl} for sl in est["agentes"]]:
        s = est["agentes"][ag["slug"]]
        if s["estado"] == "caido":
            estado, motivo, desde = "caido", s["motivo"], s["desde"]
        elif s["estado"] == "parado":
            estado, motivo, desde = "parado", s["motivo"], None
        elif s["canal"] == "caido":
            estado, motivo, desde = "canal_caido", "o WhatsApp do agente parou: os clientes não recebem resposta", s["canal_desde"]
        else:
            estado, motivo, desde = s["estado"], s["motivo"], None
        painel_agentes.append({"slug": ag["slug"], "nome": ag["nome"], "estado": estado, "desde": iso(desde) if desde else None, "motivo": motivo})
    agentes_mal = [a for a in painel_agentes if a["estado"] in ("caido", "canal_caido")]

    # --- serviços
    painel_servicos = []
    servicos_mal = []
    for nome in SERVICOS_SERVIDOR:
        try:
            existe = existe_servico(nome)
            if existe is None:
                ev(f"serviço {nome}: não consegui consultar o systemd (consulta inconclusiva); mantive o estado anterior.")
                anterior = est["servicos"].get(nome)
                if anterior:
                    painel_servicos.append({"nome": nome, "ativo": not anterior["caido"]})
                    if anterior["caido"]:
                        servicos_mal.append(nome)
                continue
            if not existe:
                continue
            ativo = servico_ativo(nome)
            s = est["servicos"].setdefault(nome, {"inativo": 0, "caido": False})
            if ativo:
                if s["caido"]:
                    mudancas.append(("servico_voltou", nome))
                    ev(f"serviço {nome} voltou.")
                s["inativo"], s["caido"] = 0, False
            else:
                s["inativo"] += 1
                if s["inativo"] >= 2 and not s["caido"]:
                    s["caido"] = True
                    mudancas.append(("servico_caiu", nome))
                    ev(f"serviço {nome} parado.")
            painel_servicos.append({"nome": nome, "ativo": ativo})
            if s["caido"]:
                servicos_mal.append(nome)
        except Exception as e:  # noqa: BLE001 - uma fase que falha nunca pode impedir avisos, pulso e estado
            ev(f"não consegui conferir o serviço {nome} ({type(e).__name__}: {e}).")

    # --- 6. ações automáticas
    ultima_faxina = est["faxina"]["ultima"]
    precisa_faxina = False
    if cfg["FAXINA_AUTOMATICA"] and nd >= 2:
        if est["faxina"]["restantes"] or nd_ant < 2 or ultima_faxina is None or agora_ts - ultima_faxina >= 6 * 3600:
            precisa_faxina = True
    if precisa_faxina:
        _PRAZO['limite'] = min(time.time() + 20, (_PRAZO['fim'] or time.time() + 45) - 15)
        try:
            ids = est["faxina"]["restantes"] or None
            res = faxinar_agora(ids, True)
            est["faxina"]["restantes"] = [r["id"] for r in res if r.get("pulado") or r.get("parcial")]
            est["faxina"]["ultima"] = agora_ts
            total_mb = sum(r.get("liberou_mb", 0) for r in res)
            for r in res:
                acoes.append({"em": agora_ts, "tipo": "faxina", "descricao": f"{r['id']}: liberou {r.get('liberou_mb', 0):.0f} MB" + (" (faltou tempo, fica para a próxima rodada)" if r.get("pulado") else " (parcial: parou por limite, fica para a próxima rodada)" if r.get("parcial") else ""),
                              "liberou_mb": r.get("liberou_mb", 0)})
            acoes.append({"em": agora_ts, "tipo": "faxina-resumo", "descricao": "", "texto": f"limpei caches e logs antigos (liberou {fmt_bytes(int(total_mb * MB))})"})
            ev(f"faxina automática: liberou {total_mb:.0f} MB.")
        except Exception as e:  # noqa: BLE001 - uma fase que falha nunca pode impedir avisos, pulso e estado
            ev(f"a faxina automática falhou ({type(e).__name__}: {e}); sigo com os avisos.")
        finally:
            _PRAZO['limite'] = None
    # reserva
    try:
        if cfg["RESERVA_GB"] > 0 and not reserva_existe() and reserva_liberada == 0:
            if pior < cfg["DISCO_AVISO"] - 5:
                est["reserva"]["abaixo_desde"] = est["reserva"]["abaixo_desde"] or agora_ts
            else:
                est["reserva"]["abaixo_desde"] = None
            liberada = est["reserva"]["liberada_em"]
            pode = (liberada is None and pior < cfg["DISCO_AVISO"]) or (liberada is not None and est["reserva"]["abaixo_desde"] and agora_ts - est["reserva"]["abaixo_desde"] >= 1800)
            if pode and nd == 0:
                ok_r, mot = cria_reserva(cfg, discos)
                if ok_r:
                    recriada = liberada is not None
                    est["reserva"]["criada_em"], est["reserva"]["liberada_em"], est["reserva"]["abaixo_desde"] = agora_ts, None, None
                    ev(f"reserva {'recriada' if recriada else 'criada'}: {mot}.")
                    acoes.append({"em": agora_ts, "tipo": "reserva", "descricao": f"reserva {'recriada' if recriada else 'criada'} ({mot})",
                                  "texto": f"recriei a reserva de emergência ({mot})" if recriada else None})
                elif est["reserva"].get("nao_criada") != mot:
                    est["reserva"]["nao_criada"] = mot
                    ev(f"não criei a reserva: {mot}.")
        elif reserva_existe():
            est["reserva"]["abaixo_desde"] = None
    except Exception as e:  # noqa: BLE001 - uma fase que falha nunca pode impedir avisos, pulso e estado
        ev(f"a reserva de disco falhou ({type(e).__name__}: {e}); sigo com os avisos.")
    # alívio de RAM
    try:
        if cfg["ALIVIO_RAM_AUTOMATICO"] and est["ram"]["criticas"] >= 3:
            alivio_ram(est, agentes, agora_ts, acoes)
    except Exception as e:  # noqa: BLE001 - uma fase que falha nunca pode impedir avisos, pulso e estado
        ev(f"alívio de memória falhou ({type(e).__name__}: {e}); sigo com os avisos.")
    # Religar vale mesmo com ALIVIO_RAM_AUTOMATICO=0: o navegador que a sentinela fechou não pode ficar fechado para sempre.
    try:
        if nr == 0 and not cadastro_mal:
            religa_navegador(est, agentes, agora_ts, acoes)
    except Exception as e:  # noqa: BLE001 - uma fase que falha nunca pode impedir avisos, pulso e estado
        ev(f"religar o navegador falhou ({type(e).__name__}: {e}); tento de novo na próxima rodada.")

    # --- processo preso e sufoco de memória (por último: a varredura não pode gastar o tempo da faxina, da reserva nem do alívio de RAM)
    sufocados = []
    try:
        sufocados = vigia_processos(cfg, est, agentes, cadastro_mal, agora_ts, acoes, mudancas, ligado)
    except Exception as e:  # noqa: BLE001 - uma fase que falha nunca pode impedir avisos, pulso e estado
        ev(f"a conferência de processos e de sufoco falhou ({type(e).__name__}); sigo com os avisos.")

    geral = max(nd, nr, 3 if (agentes_mal or servicos_mal) else 0, 2 if (monit_mal or sufocados) else 0)
    dim_ag = 3 if (agentes_mal or servicos_mal) else 0
    if dim_ag > est["notificado"].get("agentes", 0):
        mudancas.append(("subida", "agentes"))
    dim_mon = 2 if monit_mal else 0
    if dim_mon > est["notificado"].get("monitoramento", 0):
        mudancas.append(("subida", "monitoramento"))

    # --- 5/7. decidir o aviso
    aviso = decide_aviso(cfg, est, mudancas, acoes, geral, nd, nr, pior, discos, ram, painel_agentes, agentes_mal, servicos_mal, monit_mal, agora_ts, sufocados)
    for k, v in (("disco", nd), ("ram", nr), ("agentes", dim_ag), ("monitoramento", dim_mon)):
        est["notificado"][k] = v if aviso is not None or v < est["notificado"].get(k, 0) else est["notificado"].get(k, 0)
    est["acoes"] = (est["acoes"] + [{k: v for k, v in a.items() if k != "texto"} for a in acoes if a["tipo"] != "faxina-resumo"])[-20:]

    # --- canais
    canais = canais_configurados(cfg)
    tem_externo = canais["telegram"] or canais["email"]
    texto = None
    if aviso is not None:
        aviso["texto"] = monta_texto(cfg, aviso, agora_ts)
        est["seq"] += 1
        aviso["seq"] = est["seq"]
        est["ultimo_aviso_em"] = agora_ts
        est["aviso"] = {"seq": aviso["seq"], "nivel": aviso["nivel"], "titulo": aviso["titulo"], "corpo": aviso["corpo"], "em": iso(agora_ts)}
        est["pendente"] = {"texto": aviso["texto"]} if tem_externo else None
        texto = aviso["texto"]
        ev(f"aviso {aviso['nivel']} ({aviso['tipo']}): {aviso['titulo']}.")
    elif est.get("pendente"):
        texto = "(reenvio, a mensagem anterior não chegou)\n" + est["pendente"]["texto"]
    est["nivel_geral_nome"] = NIVEIS[geral]

    def grava_estado_e_painel():
        painel = monta_painel(cfg, est, discos, ram, painel_agentes, painel_servicos, canais, geral, nd, nr, monit_mal, agora_ts)
        falha = protegido("o estado interno", lambda: grava_atomico(c["estado"], json.dumps(est, ensure_ascii=False), 0o600))
        protegido("o estado do painel", lambda: grava_atomico(c["painel"], json.dumps(painel, ensure_ascii=False, indent=2), 0o640, 0o750))
        return falha

    # O estado, o aviso e o que ficou pendente vão para o disco ANTES de qualquer chamada de rede: um canal lento ou um
    # processo morto no meio não deixa o painel mostrando o estado saudável antigo, e o reenvio da próxima rodada existe.
    falha_grav = grava_estado_e_painel()
    if falha_grav and aviso is not None:
        aviso["corpo"] += "\n⚠️ Não consegui gravar o estado: " + ("disco cheio" if "cheio" in falha_grav else falha_grav) + "."
        aviso["texto"] = monta_texto(cfg, aviso, agora_ts)
        est["aviso"]["corpo"] = aviso["corpo"]
        est["pendente"] = {"texto": aviso["texto"]} if tem_externo else None
        texto = aviso["texto"]
    faltam = sum([bool(texto and canais["telegram"]), bool(texto and canais["email"]), bool(canais["pulso"])])
    if texto:
        externo_ok = envia_canais(cfg, est, canais, texto, agora_ts, faltam)
        if externo_ok:
            est["pendente"] = None
    # pulso
    if canais["pulso"]:
        prazo_canal(1)
        if geral == 3 or agentes_mal or servicos_mal or monit_mal:
            pulso_ok, mot = envia_pulso(cfg, resumo(cfg, nd, nr, pior, ram, agentes_mal, servicos_mal, monit_mal))
        else:
            pulso_ok, mot = envia_pulso(cfg)
        if not pulso_ok:
            falha_canal(est, "pulso", mot, agora_ts)
    prazo_canal(0)

    # --- 9. gravar o que a rede mudou (pendente entregue, falhas, último envio)
    falha_grav2 = grava_estado_e_painel()
    linhas_hist = []
    for a in acoes:
        if a["tipo"] != "faxina-resumo":
            linhas_hist.append(json.dumps({"em": iso(a["em"]), "tipo": a["tipo"], "descricao": a["descricao"], **({"liberou_mb": a["liberou_mb"]} if "liberou_mb" in a else {}), **campos_fechados(a)}, ensure_ascii=False))
    if aviso is not None:
        linhas_hist.append(json.dumps({"em": iso(agora_ts), "tipo": "aviso", "descricao": aviso["titulo"], "nivel": aviso["nivel"], "seq": aviso["seq"]}, ensure_ascii=False))
    if linhas_hist:
        protegido("o histórico", lambda: anexa_linhas(c["historico"], [limpa(l, 800) for l in linhas_hist]))
    if falha_grav2 and not falha_grav:
        ev(f"não consegui gravar o estado: {falha_grav2}.")
    if _EVENTOS:
        protegido("o log", lambda: anexa_linhas(c["log"], list(_EVENTOS), 0o640, 0o750, 2_000_000, 1000))
    return 0


def resumo(cfg, nd, nr, pior, ram, agentes_mal, servicos_mal, monit_mal=()):
    partes = []
    if nd:
        partes.append(f"disco em {pior:.0f}%")
    if nr:
        partes.append(f"memória em {ram['usado_pct']:.0f}%")
    partes += [f"agente {a['nome']} fora do ar" for a in agentes_mal]
    partes += [f"serviço {s} parado" for s in servicos_mal]
    partes += monit_mal
    return (", ".join(partes) or "tudo normal") + f" em {cfg['NOME_SERVIDOR'] or nome_servidor(cfg)}"


def bytes_de(texto):
    """Uso de memória do `podman stats` ("1.2GB / 8GB", "512MiB / 2GiB") em bytes; só a parte antes da barra. None se não entendi.
    Vale o uso absoluto, não o percentual do próprio teto: um container com teto pequeno aparece com % alto e gasta pouco."""
    m = re.match(r"\s*([\d.,]+)\s*([kKmMgGtT]?)([iI]?)[bB]", texto.split("/")[0])
    if not m:
        return None
    try:
        n = float(m.group(1).replace(",", "."))
    except ValueError:
        return None
    base = 1024 if m.group(3) else 1000
    return n * base ** {"": 0, "k": 1, "m": 2, "g": 3, "t": 4}[m.group(2).lower()]


def alivio_ram(est, agentes, agora_ts, acoes):
    """Só fecha o navegador do agente que mais usa memória; nunca runner, WhatsApp, painel, Web, Admin ou Caddy."""
    rc, saida = cmd(["podman", "stats", "--no-stream", "--format", "json"], 20)
    if rc != 0:
        ev(f"alívio de memória: o podman stats falhou (código {rc}); não fechei navegador nenhum.")
        return
    try:
        stats = json.loads(saida)
    except ValueError:
        ev("alívio de memória: não entendi a saída do podman stats.")
        return
    por_container = {a["container"]: a for a in agentes}
    candidatos = []
    for s_ in stats if isinstance(stats, list) else []:
        nome = s_.get("name") or s_.get("Name") or ""
        if nome not in por_container:
            continue
        v = bytes_de(str(s_.get("mem_usage") or s_.get("MemUsage") or ""))
        if v is not None:
            candidatos.append((v, por_container[nome]))
    candidatos.sort(key=lambda x: -x[0])
    consultas = 0
    for _, ag in candidatos:
        ult = est["alivio"]["chrome"].get(ag["slug"])
        if ult is not None and agora_ts - ult < 1800:
            continue
        if consultas >= 4:
            return
        consultas += 1
        rc, ativo = cmd(["podman", "exec", ag["container"], "systemctl", "is-active", "dgclaw-tela-chrome.service"], 10)
        if rc != 0 or ativo.strip() != "active":
            continue
        rc, _ = cmd(["podman", "exec", ag["container"], "systemctl", "stop", "dgclaw-tela-chrome.service"], 20)
        est["alivio"]["chrome"][ag["slug"]] = agora_ts
        if rc == 0:
            if ag["slug"] not in est["alivio"]["fechados"]:
                est["alivio"]["fechados"].append(ag["slug"])
            acoes.append({"em": agora_ts, "tipo": "alivio-ram", "descricao": f"fechei o navegador do agente {ag['nome']}",
                          "texto": f"fechei o navegador do agente {ag['nome']} para liberar memória. A conversa dele continua de pé; o navegador é religado sozinho quando a memória normaliza"})
            ev(f"alívio de memória: fechei o navegador de {ag['slug']}.")
        else:
            ev(f"alívio de memória: não consegui fechar o navegador de {ag['slug']} (código {rc}).")
        return


def religa_navegador(est, agentes, agora_ts, acoes):
    """Quando a memória normaliza, religa o navegador que o alívio fechou: UM por rodada, para não puxar a memória de volta
    de uma vez. Container parado sai da lista (ao ligar, a unidade, que é enabled, sobe o navegador junto)."""
    fechados = est["alivio"]["fechados"]
    if not fechados:
        return
    slug = fechados[0]
    ag = next((a for a in agentes if a["slug"] == slug), None)
    if ag is None:
        fechados.remove(slug)
        acoes.append({"em": agora_ts, "tipo": "alivio-ram", "descricao": f"tirei {slug} da lista de navegadores fechados (o agente não existe mais)"})
        ev(f"alívio de memória: o agente {slug} não existe mais; não há navegador para religar.")
        return
    rc, st = cmd(["podman", "inspect", "-f", "{{.State.Status}}", ag["container"]], 10)
    if rc == 125:
        fechados.remove(slug)
        acoes.append({"em": agora_ts, "tipo": "alivio-ram", "descricao": f"tirei {slug} da lista de navegadores fechados (o container não existe mais)"})
        ev(f"alívio de memória: o container de {slug} não existe mais; não há navegador para religar.")
        return
    if rc != 0:
        # Vai para o fim da fila: um container que não responde não pode impedir os outros de voltar.
        fechados.remove(slug)
        fechados.append(slug)
        ev(f"alívio de memória: não consegui ver o estado do container de {slug} (código {rc}); passei para o fim da fila e tento de novo na próxima rodada.")
        return
    if st.strip() != "running":
        fechados.remove(slug)
        ev(f"alívio de memória: o container de {slug} está parado ({st.strip() or 'sem estado'}); o navegador sobe junto quando ele ligar.")
        return
    rc, _ = cmd(["podman", "exec", ag["container"], "systemctl", "start", "dgclaw-tela-chrome.service"], 20)
    if rc == 0:
        fechados.remove(slug)
        acoes.append({"em": agora_ts, "tipo": "alivio-ram", "descricao": f"religuei o navegador do agente {ag['nome']}",
                      "texto": f"religuei o navegador do agente {ag['nome']}, porque a memória normalizou"})
        ev(f"alívio de memória: religuei o navegador de {slug}.")
    else:
        # Vai para o fim da fila: um navegador que não religa não pode impedir os outros de voltar.
        fechados.remove(slug)
        fechados.append(slug)
        ev(f"alívio de memória: não consegui religar o navegador de {slug} (código {rc}); passei para o fim da fila e tento de novo na próxima rodada.")


# --- processo preso e sufoco de memória --------------------------------------------------------

# Tudo o que se lê daqui para baixo (nomes de processo, nomes de cgroup, contagens) é controlado pelo agente: serve para
# decidir sobre o próprio container dele e nunca vira texto de aviso nem de log.
FERRAMENTAS = ("ffmpeg", "ffprobe", "yt-dlp", "magick", "convert", "soffice.bin", "gs")
SHELLS = ("sh", "bash", "dash", "zsh", "fish", "ksh", "csh", "tcsh", "busybox")
PREFIXOS_INTOCAVEIS = ("claude", "codex", "chrome", "systemd")
PESADO_RE = re.compile(r"^dgclaw-pesado[A-Za-z0-9_-]*\.scope$")
UNIDADE_RUNNER = "dgclaw-runner.service"
MAX_CGROUPS = 1000
MAX_PIDS = 8192
MAX_ENCERRAR = 3  # por agente, por rodada
RODADAS_MEMORIA = 10
RODADAS_SUFOCO = 3
SUFOCO_PCT = 20.0
INTERVALO_PROCESSOS_S = 50  # as rodadas contam como tempo: uma chamada manual logo depois do timer não conta
LACUNA_MAX_S = 300  # medição anterior mais antiga que isso: a contagem de memória ou de sufoco recomeça
VALIDADE_TERM_S = 100  # do início da última rodada que avaliou o pedido ao desta: menos que duas rodadas (o timer é de 1 min), mesmo com o estado velho no disco


def le_curto(caminho, teto=65536):
    """Conteúdo de um arquivo do /proc ou do cgroup; None se não deu para ler (não medido, nunca 0)."""
    try:
        with open(caminho, "rb") as f:
            return f.read(teto).decode("utf-8", "replace")
    except OSError:
        return None


def cgroup_do_container(ag):
    """(caminho, pausado): o cgroup raiz (relativo a /sys/fs/cgroup) do container LIGADO, ou None, e se ele está pausado. Só
    vale um caminho que passa pela pasta `libpod-<Id deste container>`: é o que impede de alcançar o host ou o container de
    outro agente."""
    rc, saida = cmd(["podman", "inspect", "-f", "{{.Id}} {{.State.CgroupPath}} {{.State.Status}}", ag["container"]], 10)
    partes = saida.strip().split(" ")
    if rc != 0 or len(partes) != 3 or not re.fullmatch(r"[0-9a-f]{64}", partes[0]):
        return None, False
    ident, caminho, status = partes
    if not caminho.startswith("/") or ".." in caminho or not re.fullmatch(r"[A-Za-z0-9/._:@-]+", caminho):
        return None, False
    pedacos = caminho.strip("/").split("/")
    for i, parte in enumerate(pedacos):
        if parte in (f"libpod-{ident}.scope", f"libpod-{ident}"):
            return "/".join(pedacos[:i + 1]), status == "paused"
    return None, False


def container_fora(ag):
    """True só quando o podman respondeu que o container está parado ou não existe. Falha da consulta, ou falta de tempo
    na rodada para fazê-la, não é resposta."""
    if restante() < RESERVA_COMANDOS_S:
        return False
    rc, saida = cmd(["podman", "inspect", "-f", "{{.State.Status}}", ag["container"]], 10)
    if rc == 0:
        return saida.strip() in ("exited", "stopped", "created", "configured")
    if restante() < RESERVA_COMANDOS_S:
        return False
    return cmd(["podman", "container", "exists", ag["container"]], 10)[0] == 1


def unidade_elegivel(rel):
    """`rel`: caminho do cgroup dentro do container. Devolve "runner", "pesado" ou None. Um processo órfão continua no
    cgroup em que nasceu, então a pertinência ao cgroup já cobre os órfãos."""
    partes = rel.split("/")
    if any(PESADO_RE.match(x) for x in partes):
        return "pesado"
    return "runner" if UNIDADE_RUNNER in partes else None


def pids_por_cgroup(raiz_cg):
    """([(caminho dentro do container, [pids])], completo) dos cgroups elegíveis, com teto de pastas, profundidade e pids.
    `completo` é False quando uma pasta ou um cgroup.procs não pôde ser lido, ou quando um teto deixou algo por visitar:
    o que não foi lido não é grupo vazio."""
    base = P("sys/fs/cgroup", raiz_cg)
    fila, achados, pastas, total, completo = [""], [], 0, 0, True
    while fila and pastas < MAX_CGROUPS and total < MAX_PIDS:
        rel = fila.pop(0)
        pastas += 1
        pasta = base + ("/" + rel if rel else "")
        if unidade_elegivel(rel):
            txt = le_curto(pasta + "/cgroup.procs")
            completo = completo and txt is not None
            pids = [int(x) for x in (txt or "").split() if x.isdigit() and int(x) > 1]
            completo = completo and len(pids) <= MAX_PIDS - total
            pids = pids[:MAX_PIDS - total]
            total += len(pids)
            achados.append((rel, pids))
        try:
            with os.scandir(pasta) as it:
                for e in it:
                    if not e.is_dir(follow_symlinks=False):
                        continue
                    if len(fila) >= MAX_CGROUPS or rel.count("/") >= 12:
                        completo = False
                        break
                    fila.append(f"{rel}/{e.name}" if rel else e.name)
        except OSError:
            completo = False
    return achados, completo and not fila


def le_processo(pid):
    """{"comm", "pai", "inicio", "suspenso"} do /proc/<pid>/stat. O nome fica entre o primeiro "(" e o ÚLTIMO ")": ele pode conter os dois."""
    txt = le_curto(P("proc", str(pid), "stat"), 4096)
    if not txt or "(" not in txt or ")" not in txt:
        return None
    resto = txt[txt.rindex(")") + 1:].split()
    if len(resto) < 20 or resto[0] in ("Z", "X") or not resto[19].isdigit():
        return None
    return {"comm": txt[txt.index("(") + 1:txt.rindex(")")], "pai": resto[1], "inicio": int(resto[19]),
            "suspenso": resto[0] == "T"}


def processo_acabou(chave):
    """`chave` = "pid:starttime". True só com certeza: o pid não existe ou já é de outro processo. Leitura que falhou não é."""
    pid, _, inicio = chave.partition(":")
    try:
        with open(P("proc", pid, "stat"), "rb") as f:
            txt = f.read(4096).decode("utf-8", "replace")
    except (FileNotFoundError, ProcessLookupError):
        return True
    except OSError:
        return False
    resto = txt[txt.rfind(")") + 1:].split()
    return len(resto) >= 20 and resto[19].isdigit() and resto[19] != inicio


def rss_bytes(pid):
    m = re.search(r"^VmRSS:\s+(\d+)", le_curto(P("proc", str(pid), "status")) or "", re.M)
    return int(m.group(1)) * 1024 if m else None


def intocavel(comm):
    return comm in SHELLS or comm.startswith(PREFIXOS_INTOCAVEIS)


def processos_elegiveis(raiz_cg):
    """(processos do container que podem ser encerrados, leitura completa). O runner, PID principal da unidade, fica de fora:
    é o `node` que nasceu fora dela. Nem sempre é o mais antigo, porque um processo preso pode sobreviver a um reinício do
    serviço; na dúvida entre vários, todos ficam, e sem nenhum, fica o mais antigo. Scope do dgclaw-pesado não tem principal."""
    out = []
    achados, completo = pids_por_cgroup(raiz_cg)
    for rel, pids in achados:
        procs = [(pid, p) for pid, p in ((pid, le_processo(pid)) for pid in pids) if p]
        completo = completo and len(procs) == len(pids)  # listado e não lido: pode só ter falhado a leitura
        if procs and rel.split("/")[-1] == UNIDADE_RUNNER:
            da_unidade = {str(pid) for pid in pids}
            principais = {pid for pid, p in procs if p["comm"] in ("node", "MainThread") and p["pai"] not in da_unidade}
            principais = principais or {min(procs, key=lambda x: (x[1]["inicio"], x[0]))[0]}
            procs = [x for x in procs if x[0] not in principais]
        out += [{"pid": pid, **p} for pid, p in procs if not intocavel(p["comm"])]
    return out, completo


# Os três abaixo são a única porta para sinalizar um processo. Com DGCLAW_RAIZ (só testes) nada toca o sistema de verdade.
def abre_pidfd(pid):
    return -1 if raiz() else os.pidfd_open(pid)


def envia_sinal(fd, pid, sinal):
    if raiz():
        with open(caminhos()["comandos_teste"], "a", encoding="utf-8") as f:
            f.write(f"sinal {signal.Signals(sinal).name} {pid}\n")
        return
    signal.pidfd_send_signal(fd, sinal)


def fecha_pidfd(fd):
    if fd >= 0:
        os.close(fd)


def sinaliza(proc, raiz_cg, sinal):
    """Abre o pidfd e SÓ ENTÃO confere de novo identidade e cgroup: se o pid foi reaproveitado, o que se lê agora é do
    processo novo e nada é enviado; se morrer depois da conferência, o pidfd não aponta para o sucessor."""
    try:
        fd = abre_pidfd(proc["pid"])
    except OSError:
        return False
    try:
        atual = le_processo(proc["pid"])
        if not atual or atual["inicio"] != proc["inicio"] or intocavel(atual["comm"]):
            return False
        linha = re.search(r"^0::/(.*)$", le_curto(P("proc", str(proc["pid"]), "cgroup")) or "", re.M)
        if not linha or not linha.group(1).startswith(raiz_cg + "/") or not unidade_elegivel(linha.group(1)[len(raiz_cg) + 1:]):
            return False
        envia_sinal(fd, proc["pid"], sinal)
        if sinal == signal.SIGTERM and atual["suspenso"]:  # parado (Ctrl+Z), só trata o SIGTERM depois de acordar
            envia_sinal(fd, proc["pid"], signal.SIGCONT)
        return True
    except OSError:
        return False
    finally:
        fecha_pidfd(fd)


def limite_memoria(raiz_cg):
    """Limite efetivo do container em bytes (o menor entre memory.max e memory.high do escopo e de container/, onde o
    crun também grava; sem limite nenhum, a memória da máquina). None se não deu para ler."""
    valores = []
    for pasta in ("", "container"):
        for nome in ("memory.max", "memory.high"):
            t = (le_curto(P("sys/fs/cgroup", raiz_cg, pasta, nome), 64) or "").strip()
            if t.isdigit():
                valores.append(int(t))
            elif t != "max" and nome == "memory.max" and not pasta:
                return None
    if valores:
        return min(valores) or None
    m = re.search(r"^MemTotal:\s+(\d+)", le_curto(P("proc/meminfo")) or "", re.M)
    return int(m.group(1)) * 1024 if m else None


def pressao(caminho):
    """`full avg60` de um arquivo PSI; None se não existe ou não dá para entender."""
    m = re.search(r"^full .*\bavg60=(\d{1,3}(?:\.\d+)?)", le_curto(caminho, 4096) or "", re.M)
    return float(m.group(1)) if m else None


def rodadas_de(guardado):
    return guardado["n"] if guardado else 0


def conta_sufoco(guardado, valor, ligado):
    """{"n", "em"}: rodadas seguidas em sufoco e o instante (desde o boot) da última leitura válida. Contagem parcial cuja
    leitura tem mais de LACUNA_MAX_S recomeça; a de antes de um boot, sempre. Em alerta, só sai com leitura válida 3 pontos
    abaixo do limite; não medido mantém. Os outros campos do item guardado continuam."""
    n, em = 0, None
    if guardado and guardado["em"] is not None:
        idade = ligado - guardado["em"]
        if idade >= 0 and (guardado["n"] >= RODADAS_SUFOCO or idade <= LACUNA_MAX_S):
            n, em = guardado["n"], guardado["em"]
    if valor is not None:
        entrou = valor > SUFOCO_PCT or (n >= RODADAS_SUFOCO and valor > SUFOCO_PCT - 3)
        n, em = min(n + 1, RODADAS_SUFOCO) if entrou else 0, ligado
    return {**(guardado or {}), "n": n, "em": em}


def acao_nova(est, agora_ts, tipo, descricao, slug, ferramenta, motivo, texto=None):
    """Ações que a plataforma lê por máquina: campos fechados e um número sempre crescente."""
    # Parte do relógio, em ms (sobra faixa para todas as ações da rodada): se o estado não foi gravado (disco cheio), o número já publicado não se repete na rodada seguinte.
    est["seq_acao"] = max(est["seq_acao"] + 1, int(agora_ts * 1000))
    return {"em": agora_ts, "tipo": tipo, "descricao": descricao, "texto": texto, "n": est["seq_acao"], "slug": slug,
            "ferramenta": ferramenta, "motivo": motivo}


def frase_sufoco(nome):
    quem = "do servidor" if nome is None else f"de {nome}"
    return f"a memória {quem} está no limite e ele pode parar de responder"


def desde_o_boot():
    """Segundos desde o boot: nao recua quando o relogio muda. None se nao deu para ler."""
    try:
        return float((le_curto(P("proc/uptime"), 128) or "").split()[0])
    except (IndexError, ValueError):
        return None


def encerra_presos(cfg, est, ag, raiz_cg, sufocado, ligado, agora_ts, acoes, pedidos):
    """`ligado`: segundos desde o boot. `pedidos`: os SIGTERM da rodada anterior, por processo ({"em", "rodada", "motivo", "limite"})."""
    horas, pct = cfg["PROCESSO_HORAS"], cfg["PROCESSO_MEMORIA_PCT"]
    antes = est["processos"].get(ag["slug"], {})
    if not horas and not pct:
        est["processos"].pop(ag["slug"], None)
        return
    limite = limite_memoria(raiz_cg) if pct else None
    ticks = os.sysconf("SC_CLK_TCK")
    enviados = 0
    procs, completo = processos_elegiveis(raiz_cg)
    # Leitura incompleta: quem não foi listado fica como estava, menos quem com certeza já acabou.
    depois = {} if completo else {k: v for k, v in antes.items() if not processo_acabou(k)}
    for proc in procs:
        chave = f"{proc['pid']}:{proc['inicio']}"
        a = antes.get(chave, {})
        if a.get("kill"):  # já levou SIGKILL e ainda aparece: não recebe outro nem gasta a vaga de outro
            depois[chave] = a
            continue
        idade = max(0.0, ligado - proc["inicio"] / ticks)
        rss = rss_bytes(proc["pid"])
        # Não medido (sem limite legível ou sem RSS) mantém a contagem, que recomeça se a última medição válida é antiga.
        rodadas, medido = a.get("mem", 0), a.get("em")
        # Medição feita com outro teto (o dono mudou o ajuste ou o container) não vale para o de agora.
        teto = limite * pct if limite else a.get("teto")
        if not pct or medido is None or not 0 <= ligado - medido <= LACUNA_MAX_S or a.get("teto", teto) != teto:
            rodadas = 0
        acima = False  # só a medição desta rodada autoriza o primeiro sinal por memória
        if limite and rss is not None:
            acima = rss * 100 > teto
            rodadas, medido = rodadas + 1 if acima else 0, ligado
        velho = bool(horas) and proc["comm"] in FERRAMENTAS and idade > horas * 3600
        motivo = None
        if velho:
            motivo = "tempo"
        elif acima and rodadas >= (RODADAS_SUFOCO if sufocado else RODADAS_MEMORIA):
            motivo = "memoria"
        # O KILL exige que o critério que mandou o TERM valha AGORA, com o mesmo limite e medido nesta rodada. Sem isso o pedido
        # cai, e quem voltar a passar do limite recebe outro TERM antes. As rodadas seguidas já foram cumpridas no TERM.
        limites, vale = {"tempo": horas, "memoria": teto}, {"tempo": velho, "memoria": acima}
        pedido = pedidos.get(chave)
        if pedido and not (vale[pedido["motivo"]] and pedido["limite"] == limites[pedido["motivo"]]
                           and 0 <= ligado - pedido["rodada"] <= VALIDADE_TERM_S):
            pedido = None
        ferramenta = proc["comm"] if proc["comm"] in FERRAMENTAS else "outro"
        nome = ferramenta if ferramenta != "outro" else "um programa"
        # KILL só com o intervalo inteiro desde o TERM, na hora de agir: a varredura pode ter começado bem antes daqui.
        pode = not pedido or (desde_o_boot() or ligado) - pedido["em"] >= INTERVALO_PROCESSOS_S
        if enviados < MAX_ENCERRAR and pode and (pedido or motivo):
            if sinaliza(proc, raiz_cg, signal.SIGKILL if pedido else signal.SIGTERM):
                enviados += 1
                if pedido:
                    ev(f"agente {ag['slug']}: {nome} (pid {proc['pid']}) não saiu com o pedido; forcei o encerramento.")
                    depois[chave] = {"kill": True}
                    continue
                else:
                    partes = [f"rodava há {duracao(idade)}"]
                    if rss is not None:
                        partes.append(f"usava {fmt_gb(rss / GB)} GB")
                    porque = f"passou do limite de {horas} h" if motivo == "tempo" else f"ficou acima de {pct}% da memória do agente"
                    frase = f"mandei encerrar {nome} do agente {ag['nome']}" + f", que {' e '.join(partes)}" + f" ({porque})"
                    acoes.append(acao_nova(est, agora_ts, "processo-encerrado", frase, ag["slug"], ferramenta, motivo, frase))
                    ev(f"{frase}.")
                em = desde_o_boot()  # sem a hora do sinal não há como contar o prazo do KILL: a próxima avaliação manda outro TERM
                pedido = {"em": em, "motivo": motivo, "limite": limites[motivo]} if em is not None else None
        if rodadas or pedido:
            depois[chave] = {"mem": min(rodadas, RODADAS_MEMORIA), "em": medido, "teto": teto, **({"pedido": {**pedido, "rodada": ligado}} if pedido else {})}
        else:
            depois.pop(chave, None)
    if depois:
        est["processos"][ag["slug"]] = depois
    else:
        est["processos"].pop(ag["slug"], None)


def vigia_processos(cfg, est, agentes, cadastro_mal, agora_ts, acoes, mudancas, ligado):
    """`ligado`: segundos desde o boot no começo da rodada. Sufoco de memória (do servidor e de cada container) e processo preso. Devolve os nomes em sufoco (None = servidor)."""
    suf = est["sufoco"]
    boot = (le_curto(P("proc/sys/kernel/random/boot_id"), 64) or "").strip()
    if boot:
        if suf.get("boot", boot) != boot:  # reiniciou: contagens e sinais pendentes são do boot anterior
            suf.clear()
            suf.update(servidor=None, agentes={})
            est["processos"].clear()
        suf["boot"] = boot
    # `ligado` menor que o guardado = houve boot, recomeça. Sem uptime legível (None) não conta nem manda sinal.

    def em_sufoco():
        servidor = [None] if rodadas_de(suf["servidor"]) >= RODADAS_SUFOCO else []
        nomes = {ag["slug"]: ag["nome"] for ag in agentes}
        if cadastro_mal:  # sem o cadastro o alerta continua, com o slug no lugar do nome
            nomes = {**{slug: slug for slug in suf["agentes"]}, **nomes}
        return servidor + [nome for slug, nome in nomes.items() if rodadas_de(suf["agentes"].get(slug)) >= RODADAS_SUFOCO]

    # Critério desligado pelo dono: o sinal pendente dele cai aqui, mesmo de processo que esta rodada não vai conferir.
    desligados = [m for m, chave in (("tempo", "PROCESSO_HORAS"), ("memoria", "PROCESSO_MEMORIA_PCT")) if not cfg[chave]]
    for itens in est["processos"].values():
        for p in itens.values():
            if (p.get("pedido") or {}).get("motivo") in desligados:
                del p["pedido"]
            if "memoria" in desligados:
                p["mem"] = 0
    if ligado is None or ("em" in suf and 0 <= ligado - suf["em"] < INTERVALO_PROCESSOS_S):
        return em_sufoco()
    suf["em"] = ligado
    # O SIGTERM da rodada anterior só vira SIGKILL nesta. Sai do estado aqui, e só quem é avaliado de novo o recupera: com o
    # container pausado, o podman sem responder, a leitura parcial ou a rodada sem tempo, o próximo passo é outro SIGTERM.
    pedidos = {slug: {k: p.pop("pedido", None) for k, p in itens.items()} for slug, itens in est["processos"].items()}
    antes = rodadas_de(conta_sufoco(suf["servidor"], None, ligado))
    suf["servidor"] = conta_sufoco(suf["servidor"], pressao(P("proc/pressure/memory")), ligado)
    if suf["servidor"]["n"] >= RODADAS_SUFOCO:
        if antes < RODADAS_SUFOCO:
            mudancas.append(("sufoco", "servidor"))
            acoes.append(acao_nova(est, agora_ts, "memoria-sufocada", frase_sufoco(None), None, None, "servidor"))
            ev(f"{frase_sufoco(None)}.")
    # Rodízio: quem ficou sem tempo na rodada passada é o primeiro desta.
    primeiro = next((i for i, a in enumerate(agentes) if a["slug"] == suf.get("adiado")), 0)
    suf.pop("adiado", None)
    for ag in agentes[primeiro:] + agentes[:primeiro]:
        slug = ag["slug"]
        try:
            if est["agentes"].get(slug, {}).get("estado") == "parado":  # parado pelo dono: o container está fora do ar
                suf["agentes"].pop(slug, None)
                est["processos"].pop(slug, None)
                continue
            # A contagem antiga vence mesmo numa rodada em que nada deste agente é medido.
            suf["agentes"][slug] = conta_sufoco(suf["agentes"].get(slug), None, ligado)
            antes = suf["agentes"][slug]["n"]
            if restante() < RESERVA_COMANDOS_S:
                suf.setdefault("adiado", slug)
                ev(f"agente {slug}: faltou tempo na rodada para conferir os processos; fica para a próxima.")
            else:
                raiz_cg, pausado = cgroup_do_container(ag)
                if raiz_cg is None:
                    if container_fora(ag):
                        suf["agentes"].pop(slug, None)
                        est["processos"].pop(slug, None)
                        continue
                    ev(f"agente {slug}: não consegui medir o container; mantive o estado anterior.")
                elif not pausado:  # congelado, o processo não atende ao TERM: nada é medido nem enviado
                    # A raiz do cgroup leva o ID do container: mudou, o container é outro e nada do anterior vale.
                    if suf["agentes"][slug].get("raiz", raiz_cg) != raiz_cg:
                        suf["agentes"][slug], antes = {"n": 0, "em": None}, 0
                        est["processos"].pop(slug, None)
                    suf["agentes"][slug]["raiz"] = raiz_cg
                    medida = pressao(P("sys/fs/cgroup", raiz_cg, "memory.pressure"))
                    suf["agentes"][slug] = conta_sufoco(suf["agentes"][slug], medida, ligado)
                    n = suf["agentes"][slug]["n"]
                    if n >= RODADAS_SUFOCO and antes < RODADAS_SUFOCO:
                        mudancas.append(("sufoco", slug))
                        acoes.append(acao_nova(est, agora_ts, "memoria-sufocada", frase_sufoco(ag["nome"]), slug, None, "container"))
                        ev(f"{frase_sufoco(ag['nome'])}.")
                    encerra_presos(cfg, est, ag, raiz_cg, n >= RODADAS_SUFOCO and medida is not None, ligado, agora_ts, acoes, pedidos.get(slug, {}))
        except Exception as e:  # noqa: BLE001 - um agente que falha nunca pode impedir os outros, os avisos nem o estado
            ev(f"não consegui conferir os processos do agente {slug} ({type(e).__name__}); sigo com os outros.")
    if not cadastro_mal:
        vistos = {a["slug"] for a in agentes}
        for d in (suf["agentes"], est["processos"]):
            for slug in [x for x in d if x not in vistos]:
                del d[slug]
    return em_sufoco()


# --- avisos ------------------------------------------------------------------------------------

def decide_aviso(cfg, est, mudancas, acoes, geral, nd, nr, pior, discos, ram, painel_agentes, agentes_mal, servicos_mal, monit_mal, agora_ts, sufocados=()):
    anterior_em = est["ultimo_aviso_em"]
    if geral > 0 and est["problema_desde"] is None:
        est["problema_desde"] = agora_ts
    tipos = {m[0] for m in mudancas}
    subida = "subida" in tipos or "caiu" in tipos or "canal" in tipos or "servico_caiu" in tipos or "sufoco" in tipos
    voltou = tipos & {"voltou", "canal_voltou", "servico_voltou"}
    tipo = None
    if geral == 0 and est["problema_desde"] is not None:
        tipo = "resolvido"
    elif subida:
        tipo = "subida"
    elif voltou:
        tipo = "voltou"
    elif geral > 0 and anterior_em is not None:
        rep = {1: cfg["REPETIR_AVISO_MIN"], 2: cfg["REPETIR_SERIO_MIN"], 3: cfg["REPETIR_CRITICO_MIN"]}[geral]
        if agora_ts - anterior_em >= rep * 60:
            tipo = "repeticao"
    elif geral > 0 and anterior_em is None:
        tipo = "subida"
    avisa_acao = [a for a in acoes if a.get("texto")]
    if tipo is None and avisa_acao:
        tipo = "acao"
    if tipo is None:
        return None
    duracao_txt = duracao(agora_ts - est["problema_desde"]) if est["problema_desde"] else ""
    aviso = {"tipo": tipo, "nivel": NIVEIS[geral], "geral": geral, "mudancas": mudancas, "acoes": avisa_acao, "duracao": duracao_txt,
             "nd": nd, "nr": nr, "pior": pior, "discos": discos, "ram": ram, "agentes": painel_agentes, "servicos_mal": servicos_mal, "monit_mal": monit_mal, "sufocados": list(sufocados)}
    if tipo == "acao" and geral == 0:
        aviso["titulo"] = "ℹ️ " + avisa_acao[0]["texto"][:1].upper() + avisa_acao[0]["texto"][1:]
    elif tipo == "resolvido":
        aviso["titulo"] = "✅ RESOLVIDO · tudo voltou ao normal"
        est["problema_desde"] = None
    else:
        partes = []
        if nd:
            partes.append(f"disco em {pior:.0f}%")
        if nr:
            partes.append(f"memória em {ram['usado_pct']:.0f}%")
        partes += [f"{a['nome']} fora do ar" for a in agentes_mal]
        partes += [f"{s} parado" for s in servicos_mal]
        partes += monit_mal
        partes += ["memória do servidor no limite" if n is None else f"memória de {n} no limite" for n in sufocados]
        if tipo == "voltou" and not partes:
            partes = ["agente voltou"]
        aviso["titulo"] = f"{EMOJI[NIVEIS[geral]]} {ROTULO[NIVEIS[geral]]} · {', '.join(partes) or 'situação mudou'}"
    aviso["corpo"] = corpo_aviso(cfg, aviso, est, agentes_mal, agora_ts)
    return aviso


def corpo_aviso(cfg, a, est, agentes_mal, agora_ts):
    L = []
    if a["tipo"] == "resolvido":
        L.append(f"Tudo voltou ao normal. O problema durou {a['duracao']}.")
        for m in a["mudancas"]:
            if m[0] == "voltou":
                L.append(f"✅ O agente {m[1]} voltou a responder.")
        L += [f"O que eu fiz: {x['texto']}." for x in a["acoes"] if x.get("texto")]
        return "\n".join(L)
    if a["tipo"] == "acao" and not a["geral"]:
        return "\n".join(f"O que eu fiz: {x['texto']}." for x in a["acoes"] if x.get("texto"))
    if a["tipo"] == "repeticao":
        L.append(f"Continua há {a['duracao']}.")
    for m in a["mudancas"]:
        if m[0] == "voltou":
            L.append(f"✅ O agente {m[1]} voltou a responder.")
        elif m[0] == "canal_voltou":
            L.append(f"✅ O WhatsApp do agente {m[1]} voltou.")
        elif m[0] == "servico_voltou":
            L.append(f"✅ O serviço {m[1]} voltou.")
    for ag in agentes_mal:
        L.append(f"🔴 AGENTE FORA DO AR · {ag['nome']}" + (f" (há {duracao(agora_ts - est['agentes'][ag['slug']]['desde'])})" if ag["estado"] == "caido" and est["agentes"][ag["slug"]].get("desde") else ""))
        L.append(ag["motivo"] + ".")
        if ag["estado"] == "canal_caido":
            # Só o canal parou: o programa do agente está de pé e reiniciá-lo não religa o WhatsApp, só interrompe o resto.
            L.append(f"O que fazer: peça ao Admin para conferir o canal do WhatsApp do agente {ag['slug']}.")
            continue
        cmdo = comando_para({"slug": ag["slug"]}, ag["motivo"])
        L.append(f"O que fazer: {cmdo}" if cmdo.startswith("sudo") else f"O que fazer: {cmdo}.")
    for n in a["sufocados"]:
        frase = frase_sufoco(n)
        L.append(f"🟠 {frase[:1].upper()}{frase[1:]}.")
    for s in a["servicos_mal"]:
        L.append(f"🔴 SERVIÇO PARADO · {s}")
        L.append(f"O que fazer: sudo systemctl restart {s}")
    for m_ in a["monit_mal"]:
        L.append(f"🟠 MONITORAMENTO PREJUDICADO · {m_}")
        L.append("Enquanto isso, a sentinela não sabe se algum agente caiu. O que fazer: peça ao Admin para conferir o arquivo de cadastro dos agentes.")
    if a["nd"]:
        pior = max(a["discos"], key=lambda d: max(d["usado_pct"], d["inodes_pct"]))
        onde = "" if pior["ponto"] == "/" else f" em {pior['ponto']}"
        if pior["inodes_pct"] > pior["usado_pct"]:
            L.append(f"💾 Arquivos demais no disco{onde}: {pior['inodes_pct']:.0f}% dos números de arquivo usados")
        else:
            L.append(f"💾 Disco em {pior['usado_pct']:.0f}% ({fmt_gb(pior['livre_gb'])} GB livres de {pior['total_gb']:.0f} GB){onde}")
        L.append({3: "O servidor para de funcionar quando o disco enche. Os agentes param de responder.",
                  2: "Se o disco continuar subindo, os agentes vão parar de responder.",
                  1: "Ainda dá tempo, mas vale liberar espaço nos próximos dias."}[a["nd"]])
        if a["nd"] >= 2:
            try:
                pastas, completo = maiores_pastas(est, agora_ts)
            except Exception as ex:  # noqa: BLE001 - sem a lista o aviso sai mesmo assim
                ev(f"não consegui medir as maiores pastas ({type(ex).__name__}: {ex}).")
                pastas, completo = [], False
            L.append("")
            L.append("Maiores pastas:")
            if pastas:
                L += [f"• {p['caminho']}: {fmt_gb(p['gb'])} GB" for p in pastas]
            else:
                L.append("não deu tempo de medir as pastas")
            L.append("")
    if a["nr"]:
        r = a["ram"]
        L.append(f"🧠 Memória em {r['usado_pct']:.0f}% ({r['disponivel_mb']} MB livres de {fmt_gb(r['total_mb'] / 1024)} GB)")
        L.append({3: "Com a memória no limite o servidor trava ou o sistema fecha programas sozinho.",
                  2: "Se a memória continuar subindo, o sistema pode começar a fechar programas.",
                  1: "A memória está alta, mas ainda há folga."}[a["nr"]])
        procs = r.get("processos")
        if procs is None:
            procs = processos_ram()
        if procs:
            L.append("Quem mais usa:")
            L += [f"• {p[0]}: {p[1]} MB" for p in procs[:5]]
    feitos = [x["texto"] for x in a["acoes"] if x.get("texto")]
    if feitos:
        L.append("")
        L.append("O que eu já fiz: " + "; ".join(feitos) + ".")
    if a["nd"] and a["tipo"] != "resolvido":
        L.append('O que fazer agora: peça ao Admin no painel "faz a faxina do disco", ou no servidor rode')
        L.append("sudo dgclaw sentinela levantar")
    elif a["nr"] and not agentes_mal:
        L.append("O que fazer agora: peça ao Admin para ver o que está usando memória, ou no servidor rode")
        L.append("sudo dgclaw sentinela estado")
    return "\n".join(L).strip()


def monta_texto(cfg, a, agora_ts):
    nome = cfg["NOME_SERVIDOR"] or nome_servidor(cfg)
    if a["tipo"] == "resolvido":
        cab = f"✅ RESOLVIDO · {nome} · {hora_curta(agora_ts)}"
    else:
        ag = [x for x in a["agentes"] if x["estado"] in ("caido", "canal_caido")]
        so_agente = ag and not a["nd"] and not a["nr"]
        rot = f"AGENTE FORA DO AR · {ag[0]['nome']}" if so_agente else ROTULO[a["nivel"]]
        cab = f"{EMOJI[a['nivel']]} {rot} · {nome} · {hora_curta(agora_ts)}" if a["geral"] else f"ℹ️ INFORMAÇÃO · {nome} · {hora_curta(agora_ts)}"
    return cab + "\n" + a["corpo"]


def falha_canal(est, canal, motivo, agora_ts):
    est["canais"]["ultima_falha"] = {"canal": canal, "em": iso(agora_ts), "motivo": limpa(motivo, 200)}
    ev(f"falha ao avisar pelo canal {canal}: {limpa(motivo, 200)}")


def envia_canais(cfg, est, canais, texto, agora_ts, faltam):
    """Todos os canais são independentes e cada um tem o seu prazo (`faltam` conta os canais que ainda vão rodar, o pulso
    inclusive). Devolve True se ao menos um canal externo (Telegram/e-mail) entregou."""
    ok_externo = False
    if canais["telegram"]:
        prazo_canal(faltam)
        faltam -= 1
        ok, mot = envia_telegram(cfg, texto)
        if ok:
            ok_externo = True
        if mot:
            falha_canal(est, "telegram", mot, agora_ts)
    if canais["email"]:
        prazo_canal(faltam)
        faltam -= 1
        ok, mot = envia_email(cfg, texto)
        if ok:
            ok_externo = True
        else:
            falha_canal(est, "email", mot, agora_ts)
    if ok_externo:
        est["canais"]["ultimo_envio_ok"] = iso(agora_ts)
    prazo_canal(0)
    return ok_externo


# --- estado do painel --------------------------------------------------------------------------

def campos_fechados(a):
    return {k: a[k] for k in ("n", "slug", "ferramenta", "motivo") if k in a}


def monta_painel(cfg, est, discos, ram, agentes, servicos, canais, geral, nd, nr, monit_mal, agora_ts):
    reserva_gb, _ = tamanho_reserva(cfg, discos)
    nivel_ponto = lambda p: NIVEIS[nivel_de(max(p["usado_pct"], p["inodes_pct"]), [cfg["DISCO_AVISO"], cfg["DISCO_SERIO"], cfg["DISCO_CRITICO"]])]
    cache = est.get("pastas") or {}
    return {
        "versao": 1, "atualizado_em": iso(agora_ts), "servidor": nome_servidor(cfg), "nivel_geral": NIVEIS[geral],
        "disco": [{"ponto": d["ponto"], "usado_pct": d["usado_pct"], "livre_gb": d["livre_gb"], "total_gb": d["total_gb"],
                   "inodes_pct": d["inodes_pct"], "nivel": nivel_ponto(d)} for d in discos],
        "ram": {"usado_pct": ram["usado_pct"], "disponivel_mb": ram["disponivel_mb"], "total_mb": ram["total_mb"], "swap_pct": ram["swap_pct"], "nivel": NIVEIS[nr]},
        "reserva": {"ligada": cfg["RESERVA_GB"] > 0, "existe": reserva_existe(), "tamanho_gb": round(reserva_gb, 2),
                    "liberada_em": iso(est["reserva"]["liberada_em"]) if est["reserva"]["liberada_em"] else None},
        "agentes": agentes, "servicos": servicos, "problema": list(monit_mal), "maiores_pastas": cache.get("lista") or [],
        "ultimas_acoes": [{"em": iso(a["em"]), "tipo": a["tipo"], "descricao": limpa(a["descricao"], 200), **({"liberou_mb": a["liberou_mb"]} if "liberou_mb" in a else {}), **campos_fechados(a)} for a in est["acoes"][-10:]],
        "canais": {**canais, "ultimo_envio_ok": est["canais"]["ultimo_envio_ok"], "ultima_falha": est["canais"]["ultima_falha"]},
        "aviso": est["aviso"],
    }


# --- CLI ---------------------------------------------------------------------------------------

def le_painel():
    caminho = caminhos()["painel"]
    try:
        with open(caminho, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        raise ErroSentinela(f"a sentinela ainda não rodou nesta máquina (falta {caminho}).", "rode uma rodada agora: sudo dgclaw sentinela rodar. Se nunca rodou sozinha, confira: systemctl status dgclaw-sentinela.timer")
    except (OSError, ValueError) as e:
        raise ErroSentinela(f"não consegui ler {caminho} ({e}).", "rode sudo dgclaw sentinela rodar para regravar o estado.")


def cmd_estado(args):
    p = le_painel()
    if "--json" in args:
        print(json.dumps(p, ensure_ascii=False, indent=2))
        return 0
    L = [f"Servidor: {p['servidor']}  |  nível geral: {p['nivel_geral'].upper()}  |  atualizado em {p['atualizado_em']}"]
    try:
        idade = time.time() - dt.datetime.fromisoformat(p["atualizado_em"]).timestamp()
        if idade > 300:
            L.append(f"⚠️ A última rodada foi há {duracao(idade)}. Confira: systemctl status dgclaw-sentinela.timer")
    except (ValueError, KeyError):
        pass
    for d in p["disco"]:
        L.append(f"Disco {d['ponto']}: {d['usado_pct']:.0f}% usado ({fmt_gb(d['livre_gb'])} GB livres de {d['total_gb']:.0f} GB, arquivos {d['inodes_pct']:.0f}%) [{d['nivel']}]")
    r = p["ram"]
    L.append(f"Memória: {r['usado_pct']:.0f}% usada ({r['disponivel_mb']} MB livres de {r['total_mb']} MB, troca {r['swap_pct']:.0f}%) [{r['nivel']}]")
    rs = p["reserva"]
    L.append("Reserva de disco: " + ("desligada" if not rs["ligada"] else (f"guardada ({fmt_gb(rs['tamanho_gb'])} GB)" if rs["existe"] else "liberada" + (f" em {rs['liberada_em']}" if rs["liberada_em"] else " (ainda não criada)"))))
    for a in p["agentes"]:
        L.append(f"Agente {a['nome']}: {a['estado']}" + (f" ({a['motivo']})" if a["motivo"] else ""))
    for s in p["servicos"]:
        L.append(f"Serviço {s['nome']}: {'ativo' if s['ativo'] else 'PARADO'}")
    for m_ in p.get("problema") or []:
        L.append(f"Problema de monitoramento: {m_}")
    if p["maiores_pastas"]:
        L.append("Maiores pastas: " + "; ".join(f"{x['caminho']} {fmt_gb(x['gb'])} GB" for x in p["maiores_pastas"]))
    for a in p["ultimas_acoes"][-5:]:
        L.append(f"Ação {a['em']}: {a['descricao']}")
    ca = p["canais"]
    L.append("Avisos: " + ", ".join(f"{n} {'ligado' if ca[k] else 'não configurado'}" for k, n in (("telegram", "Telegram"), ("email", "e-mail"), ("pulso", "pulso externo"))))
    if ca.get("ultima_falha"):
        f = ca["ultima_falha"]
        L.append(f"Última falha de envio: {f['canal']} em {f['em']}: {f['motivo']}")
    if not (ca["telegram"] or ca["email"]):
        L.append("Sem Telegram nem e-mail, os alarmes só aparecem no painel. Peça ao Admin para configurar.")
    print("\n".join(L))
    return 0


def raizes_do_levantamento():
    """Pastas de primeiro nível de / (sem links nem sistemas virtuais) mais os discos locais montados à parte."""
    base = raiz() or "/"
    alvos = []
    try:
        for n in sorted(os.listdir(base)):
            caminho = base.rstrip("/") + "/" + n
            if n in ("proc", "sys", "dev", "run") or os.path.islink(caminho) or not os.path.isdir(caminho):
                continue
            alvos.append(caminho)
    except OSError as e:
        raise ErroSentinela(f"não consegui listar {base} ({e.strerror or e}).", "confira as permissões e rode de novo como root.")
    for mp, t in ler_montagens():
        if mp != "/" and t in LOCAIS and os.path.isdir(P(mp)):
            alvos.append(P(mp))
    return alvos


def cmd_levantar(args):
    res, completo, puladas = du_por_pasta(raizes_do_levantamento(), 120, 40, extra=["--max-depth=2"])
    itens = [(no_sistema(c), b) for c, b in res.items() if no_sistema(c) != "/"]
    # O maior filho direto de cada pasta, numa passagem só (uma árvore larga em /tmp não vira conta quadrática).
    maior_filho = {}
    for c, b in itens:
        pai = c.rstrip("/").rsplit("/", 1)[0] or "/"
        maior_filho[pai] = max(maior_filho.get(pai, 0), b)
    folhas = [(c, b) for c, b in itens if maior_filho.get(c.rstrip("/") or "/", -1) < 0.8 * b]
    folhas.sort(key=lambda x: -x[1])
    out = [{"caminho": nome_seguro(c), "gb": round(b / GB, 2), "item_faxina": item_do_caminho(c)} for c, b in folhas[:20]]
    if "--json" in args:
        print(json.dumps({"completo": completo, "pastas": out, "puladas": [limpa(p, 200) for p in puladas]}, ensure_ascii=False, indent=2))
    else:
        print("As 20 maiores pastas (nada foi apagado):" + ("" if completo else " (alguma medição parou no tempo limite, a lista pode estar incompleta)"))
        for o in out:
            print(f"  {fmt_gb(o['gb']):>7} GB  {o['caminho']}  " + (f"[a faxina limpa isto: {o['item_faxina']}]" if o["item_faxina"] else "[fora da faxina automática: só apague com o ok do dono]"))
        for p in puladas:
            print(f"  pulei {p}")
        print("Para limpar o que o catálogo cobre: sudo dgclaw sentinela faxinar --executar")
    return 0


def item_do_caminho(c):
    if c.startswith("/var/log/journal"):
        return "journal"
    if c.startswith("/var/lib/containers"):
        return "imagens-soltas"
    m = re.match(r"/var/lib/dgclaw/agentes/[^/]+/home/(\.cache|\.npm)(/|$)", c)
    return "cache-agente" if m else None


def cmd_faxinar(args):
    executar = "--executar" in args
    res = faxinar_agora(None, executar)
    if "--json" in args:
        print(json.dumps({"executado": executar, "itens": res}, ensure_ascii=False, indent=2))
    else:
        print("Faxina feita:" if executar else "Simulação (nada foi apagado). Para executar: sudo dgclaw sentinela faxinar --executar")
        for r in res:
            if executar:
                print(f"  {r['id']}: liberou {r['liberou_mb']:.0f} MB" + ("" if r["ok"] else "  (não deu certo, veja o log)") + ("  (parcial, rode de novo)" if r.get("parcial") else ""))
            else:
                e = r["estimativa_mb"]
                print(f"  {r['id']}: " + ("liberaria cerca de %.0f MB" % e if e is not None else "não consegui estimar"))
    if executar:
        c = caminhos()
        protegido("o log", lambda: anexa_linhas(c["log"], [f"{iso(agora())} faxina manual: " + "; ".join(f"{r['id']} {r['liberou_mb']:.0f} MB" for r in res)] + list(_EVENTOS), 0o640, 0o750, 2_000_000, 1000))
    return 0


def cmd_reserva(args):
    cfg, _ = ler_config()
    sub = args[0] if args else "estado"
    c = caminhos()
    if sub == "estado":
        gb, _p = tamanho_reserva(cfg, medir_disco())
        print(f"Reserva: {'ligada' if cfg['RESERVA_GB'] > 0 else 'desligada (RESERVA_GB=0)'}; " + (f"existe ({fmt_gb(os.path.getsize(c['reserva']) / GB)} GB)" if reserva_existe() else "não existe agora") + f"; tamanho planejado {fmt_gb(gb)} GB; arquivo {c['reserva']}")
        return 0
    if sub not in ("liberar", "recriar"):
        raise ErroSentinela(f"'reserva {sub}' não existe.", "use: estado, liberar ou recriar.")
    trava = trava_manual()
    try:
        est = carrega_estado()
        if sub == "liberar":
            gb = apaga_reserva() / GB
            if gb <= 0:
                raise ErroSentinela(f"não há reserva para liberar em {c['reserva']}.", "veja o estado com: sudo dgclaw sentinela reserva estado")
            est["reserva"]["liberada_em"] = agora()
            protegido("o estado interno", lambda: grava_atomico(c["estado"], json.dumps(est, ensure_ascii=False), 0o600))
            protegido("o histórico", lambda: anexa_linhas(c["historico"], [json.dumps({"em": iso(agora()), "tipo": "reserva", "descricao": f"reserva liberada à mão ({fmt_gb(gb)} GB)"}, ensure_ascii=False)]))
            print(f"Liberei a reserva de emergência de {fmt_gb(gb)} GB. Isso compra tempo, não resolve: libere espaço agora.")
            return 0
        if reserva_existe():
            print("A reserva já existe; nada a fazer.")
            return 0
        ok, mot = cria_reserva(cfg, medir_disco())
        if not ok:
            raise ErroSentinela(f"não recriei a reserva: {mot}.", "libere espaço no disco e tente de novo, ou ajuste RESERVA_GB.")
        est["reserva"]["criada_em"], est["reserva"]["liberada_em"], est["reserva"]["abaixo_desde"] = agora(), None, None
        protegido("o estado interno", lambda: grava_atomico(c["estado"], json.dumps(est, ensure_ascii=False), 0o600))
        print(f"Reserva recriada ({mot}).")
        return 0
    finally:
        os.close(trava)


def painel_saudavel_e_recente():
    """O teste do pulso é um GET de sucesso no monitor externo: só vale se o último estado do painel é recente (menos de 3 minutos)
    e está em `ok`; senão ele apagaria um alarme de verdade."""
    try:
        with open(caminhos()["painel"], encoding="utf-8") as f:
            p = json.load(f)
        idade = agora() - dt.datetime.fromisoformat(p["atualizado_em"]).timestamp()
        return p.get("nivel_geral") == "ok" and 0 <= idade < 180
    except (OSError, ValueError, KeyError, TypeError):
        return False


def cmd_testar(args):
    """Contrato com o painel: {"ok", "canais": {canal: {configurado, ok (null se não configurado), motivo}}}.
    Saída 0 se ao menos um canal entregou, 1 se nenhum entregou, 2 se nenhum canal está configurado."""
    cfg, _ = ler_config()
    canais = canais_configurados(cfg)
    texto = f"🧪 Teste da sentinela · {nome_servidor(cfg)} · {hora_curta(agora())}\nSe você recebeu esta mensagem, este canal está funcionando."
    res = {}
    for nome, fn in (("telegram", lambda: envia_telegram(cfg, texto)), ("email", lambda: envia_email(cfg, texto)), ("pulso", lambda: envia_pulso(cfg))):
        if not canais[nome]:
            res[nome] = {"configurado": False, "ok": None, "motivo": "não configurado: peça ao Admin para configurar"}
            continue
        if nome == "pulso" and not painel_saudavel_e_recente():
            res[nome] = {"configurado": True, "ok": False, "motivo": "não testei o pulso: o servidor está com problema ou a sentinela não rodou há pouco, e o teste daria sinal de saúde falso ao monitor externo"}
            continue
        ok, mot = fn()
        res[nome] = {"configurado": True, "ok": bool(ok), "motivo": "" if ok else limpa(mot or "falhou sem dar o motivo", 250)}
    usados = [r for r in res.values() if r["configurado"]]
    entregou = any(r["ok"] for r in usados)
    if "--json" in args:
        print(json.dumps({"ok": entregou, "canais": res}, ensure_ascii=False, indent=2))
    else:
        nomes = {"telegram": "Telegram", "email": "E-mail", "pulso": "Pulso externo"}
        for n, rot in nomes.items():
            r = res[n]
            print(f"{rot}: " + ("não configurado" if not r["configurado"] else ("chegou" if r["ok"] else f"FALHOU ({r['motivo']})")))
        if not usados:
            print("Nenhum canal externo configurado: os alarmes só aparecem no painel. Peça ao Admin para configurar o Telegram.")
    if not usados:
        return 2
    return 0 if entregou else 1


AJUDA = """dgclaw sentinela: a vigia do disco, da memória, dos agentes e dos serviços desta máquina.

  dgclaw sentinela estado [--json]            o que a sentinela vê agora
  dgclaw sentinela rodar                      uma rodada agora (o timer faz isto a cada minuto)
  dgclaw sentinela levantar [--json]          as 20 maiores pastas e quais a faxina cobre (não apaga nada)
  dgclaw sentinela faxinar [--executar] [--json]   sem --executar só simula e mostra quanto cada item liberaria
  dgclaw sentinela reserva estado|liberar|recriar  a reserva de disco (o balão de ar)
  dgclaw sentinela testar-avisos [--json]     manda um aviso de teste em cada canal configurado
  dgclaw sentinela configurar --perguntar     pergunta cada campo no terminal (token e senhas sem eco): o jeito para a pessoa
  dgclaw sentinela configurar                 lê CHAVE=valor da entrada padrão (o painel usa). Nunca ponha segredo em
                                              comando: ele ficaria no histórico do shell e em /proc/<pid>/cmdline

Chaves: """ + ", ".join(PADROES) + "\n"


def main(argv):
    if not argv or argv[0] in ("ajuda", "--ajuda", "-h", "--help"):
        print(AJUDA, end="")
        return 0
    sub, resto = argv[0], argv[1:]
    if not raiz() and os.geteuid() != 0:
        raise ErroSentinela("a sentinela precisa rodar como root.", f"rode com sudo: sudo dgclaw sentinela {sub}")
    if sub == "rodar":
        return rodar()
    if sub == "configurar":
        return configurar(resto)
    cfg, _ = ler_config()
    if sub == "estado":
        return cmd_estado(resto)
    if sub == "levantar":
        return cmd_levantar(resto)
    if sub == "faxinar":
        return cmd_faxinar(resto)
    if sub == "reserva":
        return cmd_reserva(resto)
    if sub == "testar-avisos":
        return cmd_testar(resto)
    raise ErroSentinela(f"o subcomando '{sub}' não existe.", "veja os subcomandos com: dgclaw sentinela ajuda")


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except ErroSentinela as e:
        print(f"\nNão deu certo: {limpa(e, 600)}\nO que fazer: {limpa(e.fazer, 400)}", file=sys.stderr)
        sys.exit(1)
    except BrokenPipeError:
        sys.exit(0)
    except Exception as e:  # noqa: BLE001 - qualquer falha inesperada precisa dizer o que foi, nunca sumir
        print(f"\nNão deu certo: erro inesperado na sentinela ({type(e).__name__}: {limpa(e, 300)}).\n"
              "O que fazer: rode de novo com sudo dgclaw sentinela rodar e, se repetir, mande esta mensagem ao Admin.", file=sys.stderr)
        sys.exit(1)

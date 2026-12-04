"""Relatorio noturno de uso do DG Claw (docs/RELATORIO-NOTURNO.md).

Roda no servidor do cliente, como root, e le o uso de TODOS os agentes (Claude e Codex) para a equipe de suporte
saber, de longe, quem travou e quem ficou esperando. Sai so NUMERO, slug do agente e categoria de lista fechada.
Nenhum trecho de conversa, nome de arquivo, comando, URL, e-mail, telefone ou CPF.

A privacidade vem da CONSTRUCAO: a saida e montada so de contadores, datas e enums (ver `monta_agente` e
`monta_relatorio`). O texto das mensagens e lido, classificado contra listas fechadas e descartado na hora; nunca e
guardado nem filtrado depois. Tudo o que vem da casa do agente e tratado como nao confiavel (atalho, hardlink,
arquivo gigante, JSON malicioso).

Uso:
  python3 -I relatorio.py rodar [--ensaio] [--json] [--horas N | --desde ISO] [--agora ISO]
  python3 -I relatorio.py configurar [--perguntar]     CHAVE=valor pela entrada padrao, ou pergunta no terminal
  python3 -I relatorio.py estado
  python3 -I relatorio.py validar                      sai 0 se ha destino configurado (usado pelo `ligar`)
  python3 -I relatorio.py hora                         imprime a HORA configurada (HH:MM)
Somente biblioteca padrao.
"""
import datetime as dt
import hashlib
import json
import os
import re
import secrets
import stat
import sys
import unicodedata
import urllib.error
import urllib.parse
import urllib.request

# --- limites e parametros ----------------------------------------------------------------------

JANELA_HORAS = 24
SEM_RESPOSTA_MIN = 10
PROMESSA_MIN = 30
REPETICAO_MIN = 15
PEDIDO_PARADO_H = 2
TAREFA_PARADA_MIN = 45
DEDUP_ERRO_S = 20
FUTURO_TOLERADO_S = 300

TETO_ARQUIVO = 16 * 1024 * 1024      # le no maximo o final de cada arquivo
TETO_LINHA = 1024 * 1024
TETO_POR_AGENTE = 96 * 1024 * 1024
TETO_ARQUIVOS = 300
TETO_ENTRADAS = 20000
PROFUNDIDADE = 6
TETO_JSON_PEQUENO = 8 * 1024 * 1024
TETO_CONF = 64 * 1024

CATS_ERRO = ("login", "limite", "recusa", "sobrecarga", "sessao_caida", "erro_api", "ferramenta_falhou")
CATS_FRUSTRACAO = ("nao_funciona", "repeticao_pedido", "travou", "cade", "sem_resposta", "interrogacoes",
                   "parar", "demora", "palavrao", "mensagem_repetida")
CLASSES = ("ok", "atencao", "travado", "sem_medida")
MOTIVOS_SEM_MEDIDA = ("sem_registro_da_casa", "sem_pasta_de_sessoes", "leitura_negada", "formato_ilegivel")
MOTORES = ("claude", "codex", "desconhecido")
NIVEIS_SENTINELA = ("ok", "aviso", "serio", "critico", "extremo")

# Listas fechadas. Casam contra o texto normalizado (minusculo, sem acento, so letras, numeros e espaco simples).
PROMESSAS = (
    "estou fazendo", "ja estou", "vou fazer", "em andamento", "ja volto", "te aviso quando", "aguarde", "um momento",
    "so um instante", "ja te retorno",
    "i am working on", "i m working on", "working on it", "i will do", "i ll do", "i ll get back", "i ll let you know",
    "let you know when", "one moment", "hold on", "please wait", "in progress", "give me a moment",
)
FRUSTRACAO = (
    ("nao_funciona", ("nao funciona", "nao funcionou", "nao deu certo", "doesn t work", "not working", "did not work",
                      "didn t work")),
    ("repeticao_pedido", ("de novo", "ja pedi", "ja falei", "again", "i already asked", "i already told")),
    ("travou", ("travou", "travado", "travada", "stuck", "froze", "frozen")),
    ("cade", ("cade", "where is it", "where did")),
    ("sem_resposta", ("nao respondeu", "nao responde", "no answer", "not responding", "didn t answer", "didn t respond")),
    ("parar", ("pare", "esquece", "esqueca", "forget it", "stop it", "never mind")),
    ("demora", ("que demora", "demorando", "too slow", "taking forever")),
    ("palavrao", ("porra", "merda", "caralho", "bosta", "pqp", "fdp", "puta que", "puta merda", "fuck", "shit", "wtf")),
)

_RE_CONTEXTO = re.compile(r"prompt is too long|context (window|length)|too many tokens|maximum context", re.I)
_RE_LOGIN = re.compile(r"/login|login expired|not logged in|please log ?in|invalid api key|authentication|unauthori[sz]ed|"
                       r"\b401\b|oauth|invalid x-api-key|credentials|could not be refreshed|failed to authenticate", re.I)
_RE_LIMITE = re.compile(r"usage limit|hit your limit|limit reached|limit will reset|rate.?limit|out of (extra )?usage|"
                        r"credit balance|billing|quota|\b429\b|too many requests", re.I)
_RE_SOBRECARGA = re.compile(r"overloaded|internal server error|server error|connection lost|mid-response|"
                            r"\b5(00|02|03|04|29)\b|timed? ?out|econnreset|socket hang up|service unavailable|bad gateway", re.I)
_RE_RECUSA = re.compile(r"safeguards stopped|safety classifier|usage policy|content policy", re.I)
_RE_POKE = re.compile(r"/tmp/dgclaw-poke-|^\s*<plataforma\b|\[retomada-poscompact\]|\[modo-seguro\]")
_RE_INJETADO = re.compile(r"^\s*(<environment_context>|<user_instructions>|# AGENTS\.md|<plataforma|<system-reminder>|"
                          r"<command-name>|<local-command|Caveat:|\[Request interrupted)")
_RE_TAG = re.compile(r"<[^<>\n]{0,300}>")
_RE_SLUG = re.compile(r"[a-z0-9][a-z0-9_-]{0,62}")
_RE_VERSAO = re.compile(r"\d+\.\d+\.\d+(?:[-+.][0-9A-Za-z.]{1,30})?")
_RE_UUID_DIR = re.compile(r"[A-Za-z0-9_-]{1,64}")


class ErroRelatorio(Exception):
    """Falha que a pessoa precisa entender: o que falhou, com que entrada, o que fazer."""

    def __init__(self, msg, fazer="veja a mensagem acima."):
        super().__init__(msg)
        self.fazer = fazer


# --- ambiente ----------------------------------------------------------------------------------

def teste():
    return os.environ.get("DGCLAW_RELATORIO_TESTE") == "1"


def raiz():
    r = os.environ.get("DGCLAW_RAIZ", "")
    if r and not os.path.isabs(r):
        raise ErroRelatorio(f"DGCLAW_RAIZ ({r[:80]!r}) não é um caminho absoluto.", "use um caminho começando com / ou apague a variável.")
    return r.rstrip("/")


def P(*partes):
    return raiz() + "/" + "/".join(p.strip("/") for p in partes)


def caminhos():
    return {
        "conf": P("etc/dgclaw/relatorio-noturno.conf"), "agentes": P("etc/dgclaw/agentes.json"),
        "webenv": P("etc/dgclaw/web.env"), "versao": P("opt/dgclaw/app/VERSION"),
        "estado": P("var/lib/dgclaw/relatorio-noturno/ultimo.json"), "dir_estado": P("var/lib/dgclaw/relatorio-noturno"),
        "anonimos": P("var/lib/dgclaw/relatorio-noturno/anonimos.json"),
        "log": P("var/log/dgclaw/relatorio-noturno.log"), "sentinela": P("var/lib/dgclaw/web/sentinela/estado.json"),
        "admin_runner_log": P("var/log/dgclaw/admin-runner.log"), "dados_padrao": P("var/lib/dgclaw/web"),
    }


def parse_iso(texto):
    try:
        d = dt.datetime.fromisoformat(str(texto).strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=dt.timezone.utc)
    return d.timestamp()


def iso(ts):
    return dt.datetime.fromtimestamp(ts, dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


# --- leitura blindada de arquivos --------------------------------------------------------------

class Contagem:
    """O que aconteceu na leitura de um agente: so numeros."""

    def __init__(self):
        self.arquivos_lidos = 0
        self.arquivos_parciais = 0
        self.atalhos_ignorados = 0
        self.linhas_ilegiveis = 0
        self.linhas_validas = 0
        self.negado = False
        self.pasta_existe = False
        self.bytes = 0


def dentro_de(real, base):
    return real == base or real.startswith(base.rstrip("/") + "/")


def abre_seguro(caminho, bases):
    """Abre um arquivo comum sem seguir atalho. Devolve o fd ou None. Decide tudo pelo MESMO descritor: comum, sem outro
    nome no disco (hardlink) e com o caminho real dentro de uma das casas permitidas."""
    try:
        fd = os.open(caminho, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    except OSError:
        return None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
            os.close(fd)
            return None
        real = os.readlink("/proc/self/fd/%d" % fd)
        if not any(dentro_de(real, b) for b in bases):
            os.close(fd)
            return None
    except OSError:
        os.close(fd)
        return None
    return fd


def le_cauda(caminho, bases, teto=TETO_ARQUIVO):
    """(bytes, parcial) do final do arquivo, no maximo `teto`. Descarta a primeira linha quando cortou no meio."""
    fd = abre_seguro(caminho, bases)
    if fd is None:
        return None, False
    try:
        tam = os.fstat(fd).st_size
        inicio = max(0, tam - teto)
        os.lseek(fd, inicio, os.SEEK_SET)
        dados = bytearray()
        while len(dados) < teto + 1:
            bloco = os.read(fd, min(1 << 20, teto + 1 - len(dados)))
            if not bloco:
                break
            dados += bloco
    except OSError:
        return None, False
    finally:
        os.close(fd)
    dados = bytes(dados[:teto])
    if inicio > 0:
        nl = dados.find(b"\n")
        dados = dados[nl + 1:] if nl >= 0 else b""
    return dados, inicio > 0


def linhas_json(dados, cont):
    """Gera os objetos JSON (dict) de cada linha. Linha gigante ou quebrada vira contagem, nunca excecao."""
    for linha in dados.split(b"\n"):
        if not linha.strip():
            continue
        if len(linha) > TETO_LINHA:
            cont.linhas_ilegiveis += 1
            continue
        try:
            o = json.loads(linha)
        except (ValueError, RecursionError, UnicodeDecodeError):
            cont.linhas_ilegiveis += 1
            continue
        if isinstance(o, dict):
            cont.linhas_validas += 1
            yield o
        else:
            cont.linhas_ilegiveis += 1


def lista_jsonl(base, bases, desde_ts, cont, pular_subagentes=True):
    """Os .jsonl modificados depois de `desde_ts` sob `base`. Nunca segue atalho; conta os que ignorou."""
    achados, visitadas = [], 0
    pilha = [(base, 0)]
    while pilha and visitadas < TETO_ENTRADAS:
        pasta, nivel = pilha.pop()
        try:
            with os.scandir(pasta) as it:
                for e in it:
                    visitadas += 1
                    if visitadas >= TETO_ENTRADAS:
                        break
                    try:
                        if e.is_symlink():
                            cont.atalhos_ignorados += 1
                            continue
                        if e.is_dir(follow_symlinks=False):
                            if pular_subagentes and e.name == "subagents":
                                continue
                            if nivel < PROFUNDIDADE:
                                pilha.append((e.path, nivel + 1))
                        elif e.is_file(follow_symlinks=False) and e.name.endswith(".jsonl"):
                            st = e.stat(follow_symlinks=False)
                            if st.st_mtime >= desde_ts - 60:
                                achados.append((st.st_mtime, e.path))
                    except OSError:
                        continue
        except OSError:
            continue
    achados.sort(reverse=True)
    if len(achados) > TETO_ARQUIVOS:
        cont.arquivos_parciais += len(achados) - TETO_ARQUIVOS
    return [c for _, c in achados[:TETO_ARQUIVOS]]


# --- normalizacao e listas fechadas ------------------------------------------------------------

def normaliza(texto):
    t = unicodedata.normalize("NFKD", str(texto).lower())
    t = "".join(c for c in t if not unicodedata.combining(c))
    t = t.replace("'", " ").replace("’", " ")
    return " ".join(re.sub(r"[^a-z0-9]+", " ", t).split())


def casa_lista(norm, frases):
    """Frase da lista como sequencia de palavras inteiras dentro do texto normalizado."""
    cercado = f" {norm} "
    return any(f" {f} " in cercado for f in frases)


def texto_de_blocos(c):
    if isinstance(c, str):
        return c
    if not isinstance(c, list):
        return ""
    partes = []
    for b in c:
        if isinstance(b, str):
            partes.append(b)
        elif isinstance(b, dict) and isinstance(b.get("text"), str):
            partes.append(b["text"])
    return "\n".join(partes)


def classifica_erro(texto):
    t = texto or ""
    if _RE_RECUSA.search(t):
        return "recusa"
    if _RE_CONTEXTO.search(t):
        return "erro_api"
    if _RE_LOGIN.search(t):
        return "login"
    if _RE_LIMITE.search(t):
        return "limite"
    if _RE_SOBRECARGA.search(t):
        return "sobrecarga"
    return "erro_api"


def analisa_pessoa(texto):
    """(hash, categorias) de uma mensagem da pessoa. O texto morre aqui."""
    limpo = _RE_TAG.sub(" ", texto)
    norm = normaliza(limpo)
    cats = set()
    if re.search(r"\?{3,}", limpo):
        cats.add("interrogacoes")
    for cat, frases in FRUSTRACAO:
        if casa_lista(norm, frases):
            cats.add(cat)
    h = hashlib.sha256(norm.encode("utf-8", "replace")).hexdigest() if len(norm) >= 4 else None
    return h, cats


def ehpromessa(texto):
    return casa_lista(normaliza(_RE_TAG.sub(" ", texto)), PROMESSAS)


# --- eventos normalizados ----------------------------------------------------------------------
# Um evento e uma tupla (ts, sessao, tipo, dado, rec). tipos:
#   pessoa     dado = (hash|None, frozenset(cats), fila)
#   agente     dado = ehpromessa
#   ferramenta dado = None (o agente usou uma ferramenta)
#   erro       dado = categoria de CATS_ERRO

def eventos_claude(dados, sessao_arq, cont):
    out = []
    for n, o in enumerate(linhas_json(dados, cont)):
        ts = parse_iso(o.get("timestamp")) if isinstance(o.get("timestamp"), str) else None
        if ts is None:
            continue
        sessao = o.get("sessionId") if isinstance(o.get("sessionId"), str) and _RE_UUID_DIR.fullmatch(o["sessionId"]) else sessao_arq
        rec = (sessao_arq, n)
        tipo = o.get("type")
        msg = o.get("message") if isinstance(o.get("message"), dict) else {}
        if tipo == "assistant":
            conteudo = msg.get("content")
            texto = texto_de_blocos(conteudo)
            if o.get("isApiErrorMessage"):
                out.append((ts, sessao, "erro", classifica_erro(texto), rec))
                continue
            if msg.get("stop_reason") == "refusal":
                out.append((ts, sessao, "erro", "recusa", rec))
                continue
            if msg.get("model") == "<synthetic>":
                if not texto.strip().lower().startswith("no response requested") and texto.strip():
                    out.append((ts, sessao, "erro", classifica_erro(texto), rec))
                continue
            if texto.strip():
                out.append((ts, sessao, "agente", ehpromessa(texto), rec))
            if isinstance(conteudo, list):
                for b in conteudo:
                    if isinstance(b, dict) and b.get("type") == "tool_use":
                        out.append((ts, sessao, "ferramenta", None, rec))
        elif tipo == "system":
            c = o.get("content")
            texto = c if isinstance(c, str) else texto_de_blocos(c)
            if _RE_RECUSA.search(texto or ""):
                out.append((ts, sessao, "erro", "recusa", rec))
            elif o.get("subtype") == "api_error":
                out.append((ts, sessao, "erro", classifica_erro(texto or ""), rec))
            elif o.get("subtype") == "informational" and re.search(r"oauth token unavailable|run /login", texto or "", re.I):
                out.append((ts, sessao, "erro", "login", rec))
        elif tipo == "user":
            conteudo = msg.get("content")
            if isinstance(conteudo, list):
                for b in conteudo:
                    if isinstance(b, dict) and b.get("type") == "tool_result" and b.get("is_error"):
                        t = texto_de_blocos(b.get("content")) if not isinstance(b.get("content"), str) else b["content"]
                        if _RE_RECUSA.search(t):
                            out.append((ts, sessao, "erro", "recusa", rec))
                        elif not t.lstrip().startswith(("The user doesn't want", "[Request interrupted")):
                            out.append((ts, sessao, "erro", "ferramenta_falhou", rec))
                if all(isinstance(b, dict) and b.get("type") == "tool_result" for b in conteudo):
                    continue
            texto = texto_de_blocos(conteudo)
            if not texto.strip() or o.get("isCompactSummary") or _RE_INJETADO.match(texto) or _RE_POKE.search(texto):
                continue
            if _RE_RECUSA.search(texto) and o.get("turnCompanion"):
                out.append((ts, sessao, "erro", "recusa", rec))
                continue
            h, cats = analisa_pessoa(texto)
            out.append((ts, sessao, "pessoa", (h, frozenset(cats), False), rec))
        elif tipo == "queue-operation" and o.get("operation") == "enqueue":
            c = o.get("content")
            texto = c if isinstance(c, str) else texto_de_blocos(c)
            if texto and re.search(r"<dgchat\b|<channel\b", texto[:400]):
                h, cats = analisa_pessoa(texto)
                out.append((ts, sessao, "pessoa", (h, frozenset(cats), True), rec))
    return out


def eventos_codex(dados, sessao_arq, cont):
    """As duas familias de registro do Codex (item_completed e response_item) podem repetir a mesma mensagem: a repeticao
    com o mesmo papel e o mesmo texto em ate 5 s e descartada. Falha de ferramenta so vem de uma familia por arquivo."""
    msgs, ferr_ic, ferr_ri, outros = [], [], [], []
    tem_ic = False
    for n, o in enumerate(linhas_json(dados, cont)):
        ts = parse_iso(o.get("timestamp")) if isinstance(o.get("timestamp"), str) else None
        p = o.get("payload") if isinstance(o.get("payload"), dict) else None
        if ts is None or p is None:
            continue
        rec = (sessao_arq, n)
        sessao = sessao_arq
        tipo, ptipo = o.get("type"), p.get("type")
        if tipo == "event_msg" and ptipo == "item_completed":
            item = p.get("item") if isinstance(p.get("item"), dict) else {}
            it = item.get("type")
            if it == "UserMessage":
                msgs.append((ts, "pessoa", texto_de_blocos(item.get("content")), rec))
            elif it == "AgentMessage":
                msgs.append((ts, "agente", texto_de_blocos(item.get("content")), rec))
            elif it in ("CommandExecution", "McpToolCall", "FileChange"):
                tem_ic = True
                outros.append((ts, sessao, "ferramenta", None, rec))
                falhou = (it == "CommandExecution" and (item.get("status") == "failed"
                          or (isinstance(item.get("exit_code"), int) and item["exit_code"] != 0))) \
                    or (it == "McpToolCall" and item.get("status") not in (None, "completed"))
                if falhou:
                    ferr_ic.append((ts, sessao, "erro", "ferramenta_falhou", rec))
        elif tipo == "event_msg" and ptipo in ("error", "stream_error"):
            texto = p.get("message") if isinstance(p.get("message"), str) else ""
            outros.append((ts, sessao, "erro", classifica_erro(texto), rec))
        elif tipo == "response_item":
            if ptipo == "message":
                t = texto_de_blocos(p.get("content"))
                if p.get("role") == "assistant":
                    msgs.append((ts, "agente", t, rec))
                elif p.get("role") == "user" and not _RE_INJETADO.match(t):
                    msgs.append((ts, "pessoa", t, rec))
            elif ptipo in ("function_call", "custom_tool_call"):
                outros.append((ts, sessao, "ferramenta", None, rec))
            elif ptipo == "function_call_output":
                saida = p.get("output")
                cod = None
                if isinstance(saida, str):
                    try:
                        j = json.loads(saida)
                        if isinstance(j, dict) and isinstance(j.get("metadata"), dict):
                            cod = j["metadata"].get("exit_code")
                    except (ValueError, RecursionError):
                        pass
                if isinstance(cod, int) and cod != 0:
                    ferr_ri.append((ts, sessao, "erro", "ferramenta_falhou", rec))
    out = list(outros) + (ferr_ic if tem_ic else ferr_ri)
    vistos = {}
    for ts, papel, texto, rec in sorted(msgs, key=lambda m: m[0]):
        if not texto.strip():
            continue
        norm = normaliza(_RE_TAG.sub(" ", texto))
        chave = (papel, hashlib.sha256(norm.encode("utf-8", "replace")).hexdigest())
        anterior = vistos.get(chave)
        if anterior is not None and ts - anterior <= 5:
            vistos[chave] = ts
            continue
        vistos[chave] = ts
        if papel == "pessoa":
            if _RE_POKE.search(texto):
                continue
            h, cats = analisa_pessoa(texto)
            out.append((ts, sessao_arq, "pessoa", (h, frozenset(cats), False), rec))
        else:
            out.append((ts, sessao_arq, "agente", ehpromessa(texto), rec))
    return out


def eventos_runner_log(dados, cont):
    """Linhas "[ISO] NIVEL assunto msg" do runner. So o nivel e o assunto decidem; a mensagem nunca sai."""
    out = []
    for linha in dados.decode("utf-8", "replace").splitlines():
        m = re.match(r"\[(\d{4}-\d{2}-\d{2}T[0-9:.]+Z?)\]\s+(INFO|AVISO|WARN|ERRO|ERROR)\s+(.{0,400})", linha)
        if not m:
            continue
        ts = parse_iso(m.group(1))
        if ts is None or m.group(2) == "INFO":
            continue
        resto = m.group(3)
        if re.search(r"login[- ]?(expirado|expired)|\blogin\b.*(falhou|expir)", resto, re.I):
            out.append((ts, "runner", "erro", "login", ("runner", 0)))
        elif m.group(2) in ("ERRO", "ERROR") and re.search(r"\bpty\b.*(saiu|morreu|encerr|exit)|sess[aã]o.*(caiu|encerrou)", resto, re.I):
            out.append((ts, "runner", "erro", "sessao_caida", ("runner", 0)))
    return out


# --- coleta por agente -------------------------------------------------------------------------

class AgenteLido:
    def __init__(self, slug, tipo, motor):
        self.slug, self.tipo, self.motor = slug, tipo, motor
        self.eventos = []
        self.cont = Contagem()
        self.motivo = None


def fontes_do_agente(a):
    """Pastas candidatas por motor, mais as casas permitidas. Tudo vem do registro (root), nunca da casa do agente."""
    def txt(k):
        v = a.get(k)
        return v if isinstance(v, str) and v.startswith("/") else None
    home, codex_home, transcripts = txt("home_host"), txt("codex_home_host"), txt("transcripts_dir")
    casas = [c for c in (home, codex_home, transcripts) if c]
    claude = [transcripts] if transcripts else ([os.path.join(home, ".claude", "projects")] if home else [])
    codex = []
    if codex_home:
        codex.append(os.path.join(codex_home, ".codex", "sessions"))
    elif home:
        codex.append(os.path.join(home, ".codex", "sessions"))
    if home:
        api = os.path.join(home, ".plataforma", "codex-api")
        try:
            for e in sorted(os.scandir(api), key=lambda x: x.name)[:200]:
                if _RE_UUID_DIR.fullmatch(e.name) and e.is_dir(follow_symlinks=False):
                    codex.append(os.path.join(e.path, "sessions"))
        except OSError:
            pass
    return casas, claude, codex, home


def le_agente(a, desde_ts, agora_ts, slug, runner_log_admin):
    tipo = "admin" if a.get("tipo") == "admin" else "agente"
    motor = a.get("provedor") if a.get("provedor") in ("claude", "codex") else "desconhecido"
    ag = AgenteLido(slug, tipo, motor)
    casas, claude, codex, home = fontes_do_agente(a)
    if not casas:
        ag.motivo = "sem_registro_da_casa"
        return ag
    bases = []
    for c in casas:
        try:
            bases.append(os.path.realpath(c))
        except OSError:
            pass
    gasto = 0
    for pastas, parser in ((claude, eventos_claude), (codex, eventos_codex)):
        for pasta in pastas:
            try:
                st = os.lstat(pasta)
            except FileNotFoundError:
                continue
            except OSError:
                ag.cont.negado = True
                continue
            real = os.path.realpath(pasta)
            if not stat.S_ISDIR(st.st_mode) and not (stat.S_ISLNK(st.st_mode) and os.path.isdir(real)):
                ag.cont.atalhos_ignorados += 1
                continue
            if not any(dentro_de(real, b) for b in bases):
                ag.cont.negado = True
                ag.cont.atalhos_ignorados += 1
                continue
            ag.cont.pasta_existe = True
            for arq in lista_jsonl(real, bases, desde_ts, ag.cont):
                if gasto >= TETO_POR_AGENTE:
                    ag.cont.arquivos_parciais += 1
                    break
                dados, parcial = le_cauda(arq, bases)
                if dados is None:
                    ag.cont.atalhos_ignorados += 1
                    continue
                gasto += len(dados)
                ag.cont.arquivos_lidos += 1
                ag.cont.bytes += len(dados)
                if parcial:
                    ag.cont.arquivos_parciais += 1
                nome = os.path.basename(arq)[:-6]
                sessao = hashlib.sha256(arq.encode("utf-8", "replace")).hexdigest()[:12] if not _RE_UUID_DIR.fullmatch(nome) else nome
                ag.eventos += parser(dados, sessao, ag.cont)
    log_runner = runner_log_admin if tipo == "admin" else (os.path.join(home, ".dgclaw", "logs", "runner.log") if home else None)
    if log_runner:
        dados, _ = le_cauda(log_runner, bases + [os.path.dirname(runner_log_admin)], 2 * 1024 * 1024)
        if dados:
            ag.eventos += eventos_runner_log(dados, ag.cont)
    if ag.cont.negado and not ag.cont.arquivos_lidos:
        ag.motivo = "leitura_negada"
    elif not ag.cont.pasta_existe:
        ag.motivo = "sem_pasta_de_sessoes"
    elif ag.cont.arquivos_lidos and ag.cont.linhas_validas == 0 and ag.cont.linhas_ilegiveis > 0:
        ag.motivo = "formato_ilegivel"
    return ag


# --- metricas ----------------------------------------------------------------------------------

def mede(ag, desde_ts, agora_ts):
    """Conta tudo o que vale numa janela. Devolve um dict so de numeros e enums."""
    ev = [e for e in ag.eventos if desde_ts <= e[0] <= agora_ts + FUTURO_TOLERADO_S]
    ev.sort(key=lambda e: e[0])
    # mensagem enfileirada que depois virou turno normal e a mesma mensagem: fica so o turno
    normais = {(e[3][0], int(e[0] // 120)) for e in ev if e[2] == "pessoa" and not e[3][2] and e[3][0]}
    pessoas = []
    for e in ev:
        if e[2] != "pessoa":
            continue
        h, cats, fila = e[3]
        if fila and h and any((h, b) in normais for b in (int(e[0] // 120) - 1, int(e[0] // 120), int(e[0] // 120) + 1)):
            continue
        pessoas.append((e[0], h, cats))
    agentes = [e for e in ev if e[2] == "agente"]
    erros = {c: 0 for c in CATS_ERRO}
    ultimo_erro = {}
    for e in ev:
        if e[2] != "erro":
            continue
        ant = ultimo_erro.get(e[3])
        if ant is not None and e[0] - ant <= DEDUP_ERRO_S and e[3] != "ferramenta_falhou":
            ultimo_erro[e[3]] = e[0]
            continue
        ultimo_erro[e[3]] = e[0]
        erros[e[3]] += 1
    ts_agentes = [e[0] for e in agentes]
    sem_resposta = 0
    for t, _, _ in pessoas:
        if t + SEM_RESPOSTA_MIN * 60 > agora_ts:
            continue
        if not any(t <= x <= t + SEM_RESPOSTA_MIN * 60 for x in ts_agentes):
            sem_resposta += 1
    promessas = 0
    for e in agentes:
        if not e[3] or e[0] + PROMESSA_MIN * 60 > agora_ts:
            continue
        depois = any(x[1] == e[1] and x[4] != e[4] and x[2] in ("agente", "ferramenta") and e[0] <= x[0] <= e[0] + PROMESSA_MIN * 60
                     for x in ev)
        if not depois:
            promessas += 1
    por_cat = {c: 0 for c in CATS_FRUSTRACAO}
    frustradas, vistos = 0, {}
    for t, h, cats in pessoas:
        marcadas = set(cats)
        if h is not None:
            ant = vistos.get(h)
            if ant is not None and t - ant <= REPETICAO_MIN * 60:
                marcadas.add("mensagem_repetida")
            vistos[h] = t
        if marcadas:
            frustradas += 1
            for c in marcadas:
                por_cat[c] += 1
    sessoes = {e[1] for e in ev if e[1] != "runner"}
    ultima = max((e[0] for e in ev if e[1] != "runner"), default=None)
    graves = [e[0] for e in ev if e[2] == "erro" and e[3] in ("login", "sessao_caida")]
    recuperou = bool(graves) and bool(ts_agentes) and max(ts_agentes) > max(graves)
    return {
        "mensagens_da_pessoa": len(pessoas), "respostas_do_agente": len(agentes), "sessoes_ativas": len(sessoes),
        "ultima_atividade": iso(ultima) if ultima else None, "sem_resposta": sem_resposta, "erros": erros,
        "promessas_sem_entrega": promessas, "sinais_de_frustracao": frustradas, "frustracao_por_categoria": por_cat,
        "_grave": bool(graves), "_recuperou": recuperou,
    }


def classifica(m, pedidos_parados, tarefas_travadas):
    """travado   : login ou sessao caida sem resposta do agente depois deles, OU promessa sem entrega junto de mensagem sem resposta.
    atencao  : qualquer outro erro, frustracao, mensagem sem resposta, promessa sem entrega, pedido parado, tarefa travada,
               ou login/sessao caida de que o agente ja se recuperou.
    ok       : nada disso."""
    if (m["_grave"] and not m["_recuperou"]) or (m["promessas_sem_entrega"] > 0 and m["sem_resposta"] > 0):
        return "travado"
    erros_reais = sum(v for k, v in m["erros"].items() if k != "ferramenta_falhou")
    if (erros_reais or m["sinais_de_frustracao"] or m["sem_resposta"] or m["promessas_sem_entrega"]
            or pedidos_parados or tarefas_travadas):
        return "atencao"
    return "ok"


# --- pedidos e mesa ----------------------------------------------------------------------------

def le_json_pequeno(caminho, avisos):
    try:
        fd = os.open(caminho, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    except FileNotFoundError:
        return None
    except OSError as e:
        avisos.append(f"não consegui abrir {os.path.basename(caminho)} ({e.strerror or e}).")
        return None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_size > TETO_JSON_PEQUENO:
            avisos.append(f"{os.path.basename(caminho)} não é um arquivo comum ou passa de 8 MiB; ignorei.")
            return None
        dados = os.read(fd, TETO_JSON_PEQUENO + 1)
    finally:
        os.close(fd)
    try:
        return json.loads(dados)
    except (ValueError, RecursionError):
        avisos.append(f"{os.path.basename(caminho)} não é um JSON válido; pedidos e tarefas desse arquivo ficaram sem medida.")
        return None


def epoch_de(item, campo_epoch, campo_iso):
    v = item.get(campo_epoch)
    if isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and 0 < v < 4e9:
        return float(v)
    if isinstance(item.get(campo_iso), str):
        return parse_iso(item[campo_iso])
    return None


def dados_dir(env_path):
    """DGCLAW_WEB_DATA do web.env (lido como texto, nunca executado) ou o padrao."""
    try:
        with open(env_path, encoding="utf-8", errors="replace") as f:
            for linha in f.read(TETO_CONF).splitlines():
                m = re.fullmatch(r"\s*DGCLAW_WEB_DATA=(.*)", linha)
                if m:
                    v = m.group(1).strip().strip("'\"")
                    if v.startswith("/"):
                        return v
    except OSError:
        pass
    return None


def pendencias(agora_ts, avisos):
    c = caminhos()
    pasta = dados_dir(c["webenv"]) or c["dados_padrao"]
    parados, travadas = {}, {}
    j = le_json_pequeno(os.path.join(pasta, "pedidos", "pedidos.json"), avisos)
    if isinstance(j, dict) and isinstance(j.get("pedidos"), list):
        for p in j["pedidos"]:
            if isinstance(p, dict) and p.get("estado") == "fazendo" and isinstance(p.get("agente"), str):
                t = epoch_de(p, "atualizado_em_epoch", "atualizado_em")
                if t is not None and agora_ts - t > PEDIDO_PARADO_H * 3600:
                    parados[p["agente"]] = parados.get(p["agente"], 0) + 1
    j = le_json_pequeno(os.path.join(pasta, "mesa", "tarefas.json"), avisos)
    if isinstance(j, dict) and isinstance(j.get("tarefas"), list):
        for t in j["tarefas"]:
            if not isinstance(t, dict) or not isinstance(t.get("agente"), str):
                continue
            if t.get("estado") == "travada":
                travadas[t["agente"]] = travadas.get(t["agente"], 0) + 1
            elif t.get("estado") == "fazendo":
                tt = epoch_de(t, "atualizada_em_epoch", "atualizada_em")
                if tt is not None and agora_ts - tt > TAREFA_PARADA_MIN * 60:
                    travadas[t["agente"]] = travadas.get(t["agente"], 0) + 1
    return parados, travadas


# --- configuracao ------------------------------------------------------------------------------

def _texto_apelido(t):
    if not re.fullmatch(r"[A-Za-z0-9._ -]{1,60}", t):
        raise ValueError("use só letras, números, espaço, ponto, hífen e sublinhado (até 60)")
    return t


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


def _segredo(t):
    if len(t) > 400 or re.search(r"\s", t):
        raise ValueError("não pode ter espaço nem passar de 400 caracteres")
    return t


def _chats(t):
    itens = [c.strip() for c in t.split(",") if c.strip()]
    if not itens or not all(re.fullmatch(r"-?\d{1,20}", c) for c in itens):
        raise ValueError("use ids numéricos separados por vírgula")
    return ",".join(itens)


def _zero_um(t):
    if t not in ("0", "1"):
        raise ValueError("use 0 ou 1")
    return t


def _hora(t):
    if not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", t):
        raise ValueError("use HH:MM (por exemplo 02:30)")
    return t


VALIDADORES = {"APELIDO_SERVIDOR": _texto_apelido, "DESTINO_URL": _url, "DESTINO_TOKEN": _segredo,
               "TELEGRAM_TOKEN": _segredo, "TELEGRAM_CHATS": _chats, "ANONIMIZAR_AGENTES": _zero_um, "HORA": _hora}
SEGREDOS = {"DESTINO_TOKEN", "TELEGRAM_TOKEN"}
PADROES = {"APELIDO_SERVIDOR": "", "DESTINO_URL": "", "DESTINO_TOKEN": "", "TELEGRAM_TOKEN": "", "TELEGRAM_CHATS": "",
           "ANONIMIZAR_AGENTES": "0", "HORA": "02:30"}
PERGUNTAS = [
    ("APELIDO_SERVIDOR", "Apelido do servidor no relatório (sem dado pessoal; ex.: cliente-01)", False),
    ("DESTINO_URL", "Endereço https que recebe o relatório (Enter pula)", False),
    ("DESTINO_TOKEN", "Token do destino (não aparece enquanto você digita)", True),
    ("TELEGRAM_TOKEN", "Token do bot do Telegram para o texto curto (opcional; não aparece)", True),
    ("TELEGRAM_CHATS", "Id(s) do chat no Telegram, separados por vírgula", False),
    ("ANONIMIZAR_AGENTES", "Trocar o nome dos agentes por agente-1, agente-2...? (0 ou 1)", False),
    ("HORA", "Hora do envio, HH:MM (padrão 02:30)", False),
]


def _tira_aspas(v):
    v = v.strip()
    return v[1:-1] if len(v) >= 2 and v[0] == v[-1] and v[0] in "'\"" else v


def ler_pares(caminho):
    pares = {}
    try:
        fd = os.open(caminho, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    except FileNotFoundError:
        return pares
    except OSError as e:
        raise ErroRelatorio(f"não consegui abrir {caminho} ({e.strerror or e}).", "confira a permissão do arquivo (600, dono root) e se ele não é um atalho.")
    with os.fdopen(fd, "r", encoding="utf-8", errors="replace") as f:
        texto = f.read(TETO_CONF)
    for linha in texto.splitlines():
        m = re.fullmatch(r"([A-Z][A-Z0-9_]*)=(.*)", linha.strip())
        if m:
            pares[m.group(1)] = _tira_aspas(m.group(2))
    return pares


def ler_config(caminho=None):
    """Devolve (cfg com padroes, problemas). Valor invalido: padrao e o motivo, sem mostrar segredo."""
    caminho = caminho or caminhos()["conf"]
    cfg, problemas = dict(PADROES), []
    for chave, texto in ler_pares(caminho).items():
        if chave not in PADROES or texto == "":
            continue
        try:
            cfg[chave] = VALIDADORES[chave](texto)
        except ValueError as e:
            problemas.append(f"valor de {chave} em {caminho} recusado ({e}); ignorei." if chave in SEGREDOS
                             else f"valor {texto[:40]!r} de {chave} em {caminho} recusado ({e}); ignorei.")
    return cfg, problemas


def grava_atomico(caminho, texto, modo=0o600, modo_pasta=0o700):
    pasta = os.path.dirname(caminho)
    if not os.path.isdir(pasta):
        os.makedirs(pasta, mode=modo_pasta, exist_ok=True)
        os.chmod(pasta, modo_pasta)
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


def pergunta_valores():
    import getpass
    atuais = ler_pares(caminhos()["conf"])
    novos = {}
    print("Responda cada pergunta. Enter mantém o valor atual; digite - para apagar.")
    for chave, texto, segredo in PERGUNTAS:
        atual = atuais.get(chave, "")
        estado = ("já configurado" if atual else "não configurado") if segredo else (f"atual: {atual}" if atual else "não configurado")
        for _ in range(3):
            v = (getpass.getpass if segredo else input)(f"{texto} [{estado}]: ").strip()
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
            raise ErroRelatorio(f"o valor de {chave} foi recusado 3 vezes. Nada foi gravado.", "confira o formato e rode de novo: sudo dgclaw relatorio-noturno configurar --perguntar")
    return novos


def pares_da_entrada():
    novos = {}
    for n, linha in enumerate(sys.stdin.read().splitlines(), 1):
        s = linha.strip()
        if not s or s.startswith("#"):
            continue
        m = re.fullmatch(r"([A-Z][A-Z0-9_]*)=(.*)", s)
        if not m:
            raise ErroRelatorio(f"a linha {n} da entrada não é CHAVE=valor.", "mande uma linha por chave, ou use: sudo dgclaw relatorio-noturno configurar --perguntar")
        chave, texto = m.group(1), _tira_aspas(m.group(2))
        if chave not in PADROES:
            raise ErroRelatorio(f"a chave {chave} (linha {n}) não existe no relatório noturno.", "as chaves válidas: " + ", ".join(PADROES))
        if texto != "":
            try:
                VALIDADORES[chave](texto)
            except ValueError as e:
                mostra = "" if chave in SEGREDOS else f" ({texto[:40]!r})"
                raise ErroRelatorio(f"valor de {chave}{mostra} recusado: {e}. Nada foi gravado.", f"corrija o valor de {chave} e mande de novo.")
        novos[chave] = texto
    return novos


def configurar(args=()):
    """Grava CHAVE=valor no .conf, linha a linha: troca so as chaves pedidas e mantem as linhas alheias, na ordem.
    Segredo so pela entrada padrao ou pelo --perguntar, nunca por argumento (apareceria no ps e no historico)."""
    novos = pergunta_valores() if "--perguntar" in args else pares_da_entrada()
    if not novos:
        print("Nada mudou.")
        return 0
    caminho = caminhos()["conf"]
    try:
        fd = os.open(caminho, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        with os.fdopen(fd, "r", encoding="utf-8", errors="replace") as f:
            linhas = f.read(TETO_CONF).splitlines()
    except FileNotFoundError:
        linhas = []
    except OSError as e:
        raise ErroRelatorio(f"não consegui ler {caminho} ({e.strerror or e}).", "confira a permissão do arquivo (600, dono root) e se ele não é um atalho.")
    ja = set()
    for i, l in enumerate(linhas):
        m = re.fullmatch(r"\s*([A-Z][A-Z0-9_]*)=.*", l)
        if m and m.group(1) in novos and m.group(1) not in ja:
            linhas[i] = f"{m.group(1)}={novos[m.group(1)]}"
            ja.add(m.group(1))
    for k, v in novos.items():
        if k not in ja:
            linhas.append(f"{k}={v}")
    try:
        grava_atomico(caminho, "\n".join(linhas) + "\n", 0o600, 0o755)
    except OSError as e:
        raise ErroRelatorio(f"não consegui gravar {caminho} ({e.strerror or e}).", "libere espaço no disco ou confira as permissões e tente de novo.")
    print("Gravei: " + ", ".join(novos) + f" em {caminho}.")
    return 0


# --- montagem da saida (allowlist) -------------------------------------------------------------

def nomes_anonimos(slugs):
    """Mapa slug -> agente-N, estavel por servidor, guardado em 600. So cresce."""
    c = caminhos()
    mapa = {}
    try:
        fd = os.open(c["anonimos"], os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        with os.fdopen(fd, "r", encoding="utf-8") as f:
            lido = json.loads(f.read(TETO_CONF))
        if isinstance(lido, dict):
            mapa = {k: v for k, v in lido.items() if isinstance(k, str) and isinstance(v, str) and re.fullmatch(r"agente-\d{1,4}", v)}
    except FileNotFoundError:
        pass
    except (OSError, ValueError, RecursionError):
        raise ErroRelatorio(f"não consegui ler {c['anonimos']} (mapa de nomes anônimos).", "apague o arquivo e rode de novo; os agentes ganham nomes novos.")
    prox = max([int(v.split("-")[1]) for v in mapa.values()] + [0]) + 1
    mudou = False
    for s in slugs:
        if s not in mapa:
            mapa[s] = f"agente-{prox}"
            prox += 1
            mudou = True
    if mudou:
        grava_atomico(c["anonimos"], json.dumps(mapa, sort_keys=True), 0o600, 0o700)
    return mapa


def int_ou_none(v):
    return v if isinstance(v, int) and not isinstance(v, bool) else None


def monta_agente(nome, ag, m, parados, travadas):
    """Campo a campo, so numeros, enums, o nome (slug ou agente-N) e uma data. Nada de texto livre."""
    c = ag.cont
    leitura = {"arquivos_lidos": c.arquivos_lidos, "arquivos_parciais": c.arquivos_parciais,
               "atalhos_ignorados": c.atalhos_ignorados, "linhas_ilegiveis": c.linhas_ilegiveis}
    if ag.motivo is not None:
        return {"agente": nome, "tipo": ag.tipo, "motor": ag.motor, "classificacao": "sem_medida", "motivo_sem_medida": ag.motivo,
                "mensagens_da_pessoa": None, "respostas_do_agente": None, "sessoes_ativas": None, "ultima_atividade": None,
                "sem_resposta": None, "erros": {k: None for k in CATS_ERRO}, "promessas_sem_entrega": None,
                "sinais_de_frustracao": None, "frustracao_por_categoria": {k: None for k in CATS_FRUSTRACAO},
                "pedidos_parados": parados, "tarefas_travadas": travadas, "leitura": leitura}
    return {"agente": nome, "tipo": ag.tipo, "motor": ag.motor, "classificacao": classifica(m, parados, travadas),
            "motivo_sem_medida": None,
            "mensagens_da_pessoa": m["mensagens_da_pessoa"], "respostas_do_agente": m["respostas_do_agente"],
            "sessoes_ativas": m["sessoes_ativas"], "ultima_atividade": m["ultima_atividade"], "sem_resposta": m["sem_resposta"],
            "erros": {k: m["erros"][k] for k in CATS_ERRO}, "promessas_sem_entrega": m["promessas_sem_entrega"],
            "sinais_de_frustracao": m["sinais_de_frustracao"],
            "frustracao_por_categoria": {k: m["frustracao_por_categoria"][k] for k in CATS_FRUSTRACAO},
            "pedidos_parados": parados, "tarefas_travadas": travadas, "leitura": leitura}


def resumo_sentinela(avisos):
    j = le_json_pequeno(caminhos()["sentinela"], avisos)
    if not isinstance(j, dict):
        return None
    def pct(v):
        return round(float(v), 1) if isinstance(v, (int, float)) and not isinstance(v, bool) and 0 <= v <= 100 else None
    nivel = j.get("nivel_geral") if j.get("nivel_geral") in NIVEIS_SENTINELA else None
    discos = [pct(d.get("usado_pct")) for d in j["disco"] if isinstance(d, dict)] if isinstance(j.get("disco"), list) else []
    discos = [d for d in discos if d is not None]
    ram = pct(j["ram"].get("usado_pct")) if isinstance(j.get("ram"), dict) else None
    em = parse_iso(j.get("atualizado_em")) if isinstance(j.get("atualizado_em"), str) else None
    return {"nivel": nivel, "disco_usado_pct_max": max(discos) if discos else None, "ram_usado_pct": ram,
            "atualizado_em": iso(em) if em else None}


def versao_do_servidor():
    try:
        with open(caminhos()["versao"], encoding="utf-8") as f:
            v = f.read(100).strip()
        return v if _RE_VERSAO.fullmatch(v) else "desconhecida"
    except OSError:
        return "desconhecida"


def le_registro(avisos):
    j = le_json_pequeno(caminhos()["agentes"], avisos)
    lista = j.get("agentes") if isinstance(j, dict) else None
    if not isinstance(lista, list):
        raise ErroRelatorio(f"não consegui ler a lista de agentes em {caminhos()['agentes']}.", "confira se o arquivo existe e é um JSON válido (jq . arquivo); sem ele não há o que medir.")
    return [a for a in lista if isinstance(a, dict) and isinstance(a.get("slug"), str)]


def monta_relatorio(cfg, agora_ts, desde_ts):
    avisos = []
    registro = le_registro(avisos)
    parados, travadas = pendencias(agora_ts, avisos)
    c = caminhos()
    slugs = [a["slug"] for a in registro]
    anon = nomes_anonimos(slugs) if cfg["ANONIMIZAR_AGENTES"] == "1" else None
    lidos = []
    for i, a in enumerate(registro, 1):
        slug = a["slug"]
        nome = anon[slug] if anon else (slug if _RE_SLUG.fullmatch(slug) else f"agente-{i}")
        ag = le_agente(a, desde_ts, agora_ts, nome, c["admin_runner_log"])
        m = mede(ag, desde_ts, agora_ts) if ag.motivo is None else None
        lidos.append(monta_agente(nome, ag, m, parados.get(slug, 0), travadas.get(slug, 0)))
    ordem = {"travado": 0, "atencao": 1, "sem_medida": 2, "ok": 3}
    lidos.sort(key=lambda x: (ordem[x["classificacao"]], x["agente"]))
    soma = lambda f: sum(x[f] or 0 for x in lidos)
    totais = {"agentes": len(lidos), **{k: sum(1 for x in lidos if x["classificacao"] == k) for k in CLASSES},
              "mensagens_da_pessoa": soma("mensagens_da_pessoa"), "respostas_do_agente": soma("respostas_do_agente"),
              "sem_resposta": soma("sem_resposta"), "promessas_sem_entrega": soma("promessas_sem_entrega"),
              "sinais_de_frustracao": soma("sinais_de_frustracao"), "pedidos_parados": soma("pedidos_parados"),
              "tarefas_travadas": soma("tarefas_travadas"),
              "erros": {k: sum((x["erros"][k] or 0) for x in lidos) for k in CATS_ERRO}}
    return {"esquema": 1, "tipo": "dgclaw-relatorio-noturno", "gerado_em": iso(agora_ts),
            "janela": {"desde": iso(desde_ts), "ate": iso(agora_ts), "horas": round((agora_ts - desde_ts) / 3600, 2)},
            "servidor": {"apelido": cfg["APELIDO_SERVIDOR"] or None, "versao": versao_do_servidor(),
                         "agentes_anonimizados": anon is not None, "sentinela": resumo_sentinela(avisos)},
            "totais": totais, "agentes": lidos, "avisos_de_leitura": len(avisos)}, avisos


def pluraliza(n, um, varios):
    return f"{n} {um if n == 1 else varios}"


def motivos_curtos(x):
    p = []
    e = x["erros"]
    if x["classificacao"] == "sem_medida":
        return "não foi possível medir (" + x["motivo_sem_medida"].replace("_", " ") + ")"
    for k, rot in (("login", "login"), ("sessao_caida", "sessão caída"), ("limite", "limite de uso"), ("recusa", "recusa"),
                   ("sobrecarga", "sobrecarga"), ("erro_api", "erro de API")):
        if e[k]:
            p.append(f"{rot} x{e[k]}")
    if x["sem_resposta"]:
        p.append(pluraliza(x["sem_resposta"], "mensagem sem resposta", "mensagens sem resposta"))
    if x["promessas_sem_entrega"]:
        p.append(pluraliza(x["promessas_sem_entrega"], "promessa sem entrega", "promessas sem entrega"))
    if x["sinais_de_frustracao"]:
        p.append(pluraliza(x["sinais_de_frustracao"], "sinal de frustração", "sinais de frustração"))
    if x["pedidos_parados"]:
        p.append(pluraliza(x["pedidos_parados"], "pedido parado", "pedidos parados"))
    if x["tarefas_travadas"]:
        p.append(pluraliza(x["tarefas_travadas"], "tarefa travada", "tarefas travadas"))
    return ", ".join(p) or "sem detalhe"


def monta_texto(r):
    t, s = r["totais"], r["servidor"]
    nome = s["apelido"] or "servidor sem apelido"
    L = [f"Relatório noturno DG Claw: {nome}", f"Versão {s['versao']}. Janela de {r['janela']['horas']:g} h até {r['janela']['ate']}.",
         f"{pluraliza(t['agentes'], 'agente', 'agentes')}: {pluraliza(t['travado'], 'travado', 'travados')}, {t['atencao']} em atenção, {t['ok']} ok"
         + (f", {t['sem_medida']} sem medida." if t["sem_medida"] else "."),
         f"Uso: {t['mensagens_da_pessoa']} mensagens da pessoa, {t['respostas_do_agente']} respostas dos agentes."]
    for rot, cl in (("TRAVADOS", "travado"), ("EM ATENÇÃO", "atencao"), ("SEM MEDIDA", "sem_medida")):
        itens = [x for x in r["agentes"] if x["classificacao"] == cl]
        if itens:
            L.append("")
            L.append(rot)
            L += [f"- {x['agente']}: {motivos_curtos(x)}" for x in itens]
    sen = s["sentinela"]
    if sen and sen["nivel"]:
        L.append("")
        L.append(f"Sentinela: nível {sen['nivel']}" + (f", disco {sen['disco_usado_pct_max']}%" if sen["disco_usado_pct_max"] is not None else "")
                 + (f", memória {sen['ram_usado_pct']}%" if sen["ram_usado_pct"] is not None else "") + ".")
    if t["travado"] == 0 and t["atencao"] == 0 and t["sem_medida"] == 0:
        L.append("")
        L.append("Nenhum agente precisa de atenção.")
    return "\n".join(L)


# --- envio -------------------------------------------------------------------------------------

def base_telegram():
    v = os.environ.get("DGCLAW_RELATORIO_TELEGRAM_API", "") if teste() else ""
    if v and re.fullmatch(r"http://127\.0\.0\.1:\d{2,5}", v):
        return v
    return "https://api.telegram.org"


def http_post(url, corpo, cabecalhos, espera=20):
    """Devolve o status. Mensagem de erro nunca leva a URL nem os cabecalhos (levam segredo)."""
    req = urllib.request.Request(url, data=corpo, method="POST", headers=cabecalhos)
    try:
        with urllib.request.urlopen(req, timeout=espera) as r:
            r.read(1024)
            return r.status
    except urllib.error.HTTPError as e:
        return e.code
    except (urllib.error.URLError, OSError) as e:
        razao = getattr(e, "reason", e)
        motivo = razao.strerror if isinstance(razao, OSError) and razao.strerror else type(razao).__name__
        raise OSError(f"não consegui conectar ({motivo})")


def envia_destino(cfg, relatorio):
    corpo = json.dumps(relatorio, ensure_ascii=False).encode("utf-8")
    cab = {"Content-Type": "application/json; charset=utf-8", "User-Agent": "dgclaw-relatorio-noturno"}
    if cfg["DESTINO_TOKEN"]:
        cab["Authorization"] = "Bearer " + cfg["DESTINO_TOKEN"]
    st = http_post(cfg["DESTINO_URL"], corpo, cab)
    if not 200 <= st < 300:
        raise OSError(f"o destino respondeu {st}" + (" (confira DESTINO_TOKEN)" if st in (401, 403) else ""))


def envia_telegram(cfg, texto):
    ok, motivos = 0, []
    for i, chat in enumerate([c for c in cfg["TELEGRAM_CHATS"].split(",") if c], 1):
        corpo = urllib.parse.urlencode({"chat_id": chat, "text": texto[:4000]}).encode()
        try:
            st = http_post(f"{base_telegram()}/bot{cfg['TELEGRAM_TOKEN']}/sendMessage", corpo,
                           {"Content-Type": "application/x-www-form-urlencoded"}, 10)
        except OSError as e:
            motivos.append(f"chat {i}: {e}")
            continue
        if 200 <= st < 300:
            ok += 1
        else:
            motivos.append(f"chat {i}: o Telegram respondeu {st}")
    if not ok:
        raise OSError("; ".join(motivos) or "nenhum chat configurado")


def registra_log(linha):
    try:
        caminho = caminhos()["log"]
        os.makedirs(os.path.dirname(caminho), mode=0o750, exist_ok=True)
        fd = os.open(caminho, os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o640)
        with os.fdopen(fd, "a", encoding="utf-8") as f:
            f.write(f"[{iso(dt.datetime.now(dt.timezone.utc).timestamp())}] {linha}\n")
    except OSError as e:
        sys.stderr.write(f"aviso: não consegui escrever o log do relatório noturno ({e.strerror or e}).\n")


# --- comandos ----------------------------------------------------------------------------------

def rodar(args):
    ensaio, so_json = "--ensaio" in args, "--json" in args

    def valor(flag):
        if flag in args:
            i = args.index(flag)
            if i + 1 >= len(args):
                raise ErroRelatorio(f"faltou o valor de {flag}.", f"use: {flag} <valor>")
            return args[i + 1]
        return None
    agora_txt, desde_txt, horas_txt = valor("--agora"), valor("--desde"), valor("--horas")
    agora_ts = parse_iso(agora_txt) if agora_txt else dt.datetime.now(dt.timezone.utc).timestamp()
    if agora_ts is None:
        raise ErroRelatorio(f"--agora ({agora_txt[:40]!r}) não é uma data ISO.", "use algo como 2026-12-04T02:30:00Z")
    if desde_txt:
        desde_ts = parse_iso(desde_txt)
        if desde_ts is None:
            raise ErroRelatorio(f"--desde ({desde_txt[:40]!r}) não é uma data ISO.", "use algo como 2026-12-03T02:30:00Z")
    else:
        try:
            horas = float(horas_txt) if horas_txt else JANELA_HORAS
        except ValueError:
            raise ErroRelatorio(f"--horas ({horas_txt[:20]!r}) não é um número.", "use, por exemplo, --horas 24")
        if not 0 < horas <= 24 * 31:
            raise ErroRelatorio(f"--horas ({horas:g}) fora do intervalo.", "use um valor entre 0 e 744.")
        desde_ts = agora_ts - horas * 3600
    if desde_ts >= agora_ts:
        raise ErroRelatorio("a janela do relatório está vazia: --desde é depois de --agora.", "confira as datas.")
    cfg, problemas = ler_config()
    for p in problemas:
        sys.stderr.write(f"aviso: {p}\n")
    relatorio, avisos = monta_relatorio(cfg, agora_ts, desde_ts)
    for a in avisos:
        sys.stderr.write(f"aviso: {a}\n")
    texto = monta_texto(relatorio)
    tem_destino, tem_telegram = bool(cfg["DESTINO_URL"]), bool(cfg["TELEGRAM_TOKEN"] and cfg["TELEGRAM_CHATS"])
    if ensaio:
        print(json.dumps(relatorio, ensure_ascii=False, indent=2))
        if not so_json:
            print("\n--- texto curto (Telegram) ---\n" + texto)
        sys.stderr.write("ensaio: nada foi enviado.\n")
        return 0
    if not tem_destino and not tem_telegram:
        raise ErroRelatorio("não há para onde enviar: nem DESTINO_URL, nem TELEGRAM_TOKEN com TELEGRAM_CHATS estão configurados.",
                            "rode: sudo dgclaw relatorio-noturno configurar --perguntar (ou use --ensaio para só ver o relatório).")
    falhas = []
    if tem_destino:
        try:
            envia_destino(cfg, relatorio)
        except OSError as e:
            falhas.append(f"destino: {e}")
    if tem_telegram:
        try:
            envia_telegram(cfg, texto)
        except OSError as e:
            falhas.append(f"telegram: {e}")
    t = relatorio["totais"]
    resultado = {"em": relatorio["gerado_em"], "ok": not falhas, "motivo": "; ".join(falhas) or None,
                 "canais": {"destino": tem_destino, "telegram": tem_telegram},
                 "totais": {k: t[k] for k in ("agentes", "travado", "atencao", "ok", "sem_medida")}}
    try:
        grava_atomico(caminhos()["estado"], json.dumps(resultado, ensure_ascii=False, indent=2), 0o600, 0o700)
    except OSError as e:
        sys.stderr.write(f"aviso: não consegui gravar o último resultado ({e.strerror or e}).\n")
    if falhas:
        registra_log("erro: o relatório foi montado, mas o envio falhou: " + "; ".join(falhas))
        raise ErroRelatorio("o relatório foi montado, mas o envio falhou: " + "; ".join(falhas) + ".",
                            "confira a internet do servidor e DESTINO_URL, DESTINO_TOKEN e TELEGRAM_* (sudo dgclaw relatorio-noturno estado); rode de novo com: sudo dgclaw relatorio-noturno rodar.")
    registra_log(f"ok: relatório enviado ({t['agentes']} agentes, {t['travado']} travados, {t['atencao']} em atenção).")
    if so_json:
        print(json.dumps(relatorio, ensure_ascii=False, indent=2))
    else:
        print(texto)
    return 0


def estado():
    cfg, problemas = ler_config()
    c = caminhos()
    print(f"Apelido do servidor: {cfg['APELIDO_SERVIDOR'] or 'não definido'}")
    print(f"Destino (https): {'configurado' if cfg['DESTINO_URL'] else 'não configurado'}"
          + (", com token" if cfg["DESTINO_TOKEN"] else ""))
    print(f"Telegram: {'configurado' if cfg['TELEGRAM_TOKEN'] and cfg['TELEGRAM_CHATS'] else 'não configurado'}")
    print(f"Nomes dos agentes anonimizados: {'sim' if cfg['ANONIMIZAR_AGENTES'] == '1' else 'não'}")
    print(f"Hora do envio: {cfg['HORA']}")
    for p in problemas:
        print(f"Aviso: {p}")
    avisos = []
    u = le_json_pequeno(c["estado"], avisos)
    if isinstance(u, dict) and isinstance(u.get("em"), str):
        print(f"Último envio: {u['em']}, " + ("deu certo." if u.get("ok") else "FALHOU: " + str(u.get("motivo"))[:300]))
    else:
        print("Último envio: nenhum ainda.")
    return 0


def main(argv):
    sub = argv[0] if argv else "ajuda"
    resto = argv[1:]
    try:
        if sub == "rodar":
            return rodar(resto)
        if sub == "configurar":
            return configurar(resto)
        if sub == "estado":
            return estado()
        if sub == "validar":
            cfg, _ = ler_config()
            if cfg["DESTINO_URL"] or (cfg["TELEGRAM_TOKEN"] and cfg["TELEGRAM_CHATS"]):
                return 0
            raise ErroRelatorio("não há destino configurado: falta DESTINO_URL (https) ou TELEGRAM_TOKEN com TELEGRAM_CHATS.",
                                "rode: sudo dgclaw relatorio-noturno configurar --perguntar")
        if sub == "hora":
            print(ler_config()[0]["HORA"])
            return 0
        if sub in ("ajuda", "--ajuda", "-h", "--help"):
            print(__doc__)
            return 0
    except ErroRelatorio as e:
        sys.stderr.write(f"\nNao deu certo: {e}\nO que fazer: {e.fazer}\n")
        return 1
    sys.stderr.write(f"\nNao deu certo: o subcomando {sub[:40]!r} não existe.\nO que fazer: use rodar, configurar, estado, validar ou hora.\n")
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

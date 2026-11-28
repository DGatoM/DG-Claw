#!/usr/bin/env python3
"""sessao_leve.py: o que tirar do contexto de um agente Claude (dgclaw agente sessao-leve).

Dois modos, o mesmo arquivo:
  relatorio roda DENTRO do container, como o usuario do agente: le a propria casa e imprime o uso dos
            ultimos 30 dias (conectores do claude.ai, plugins sincronizados, ferramentas nativas grandes)
            as tres listas que o dono pode pedir ao Admin (o relatorio nao imprime comando para colar). Nao grava nada.
  host      roda no host, como o Admin: mostra as tres chaves do runner.json (conectoresClaudeAi,
            pluginsSincronizados, ferramentasDesligadas) e, se o dono deu --conectores, --plugins ou
            --ferramentas, grava exatamente essas listas. Nao le nada da casa do agente alem do runner.json.

    python3 -I sessao_leve.py relatorio --raiz ~ [--slug <slug>]
    python3 -I sessao_leve.py host --casa <pasta do agente> --slug <slug> [--conectores A,B] [--plugins A,B]
                                   [--ferramentas A,B] [--ensaio]

So biblioteca padrao. Saida 0 = deu certo (ou nao se aplica), 1 = falha explicada na tela.
"""
import argparse
import fcntl
import heapq
import json
import os
import re
import secrets
import stat
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

DIAS = 30
FOLGA_RELOGIO_SEG = 300
PREFIXO = "claude.ai "
CONECTORES_BASE = ["Gmail", "Google Calendar", "Google Drive"]
FERRAMENTAS_PADRAO = ["Artifact", "SendFeedback", "ReportFindings", "ScheduleWakeup"]
# Sai sempre, mesmo usada: manda relato da conversa para a Anthropic em nome do agente.
SEMPRE_DESLIGADAS = ["SendFeedback"]
# Servidores de plugin que so duplicam um conector de base. O uso so e descontado do plugin se o conector
# equivalente do claude.ai teve chamada real na mesma janela; sem isso o plugin pode ser o unico acesso.
SERVIDORES_COPIA = {"gmail": "Gmail", "google-drive": "Google Drive", "google-calendar": "Google Calendar"}
CHAVES = ("conectoresClaudeAi", "pluginsSincronizados", "ferramentasDesligadas")
OPCOES = {"conectoresClaudeAi": "conectores", "pluginsSincronizados": "plugins", "ferramentasDesligadas": "ferramentas"}
# Nome aceito pelo Admin ao gravar (o "*" so entra porque quem digita e o dono).
NOME_OK = re.compile(r"[A-Za-z0-9*][A-Za-z0-9 ._()+-]{0,59}")
LIMITE_JSON = 2 * 1024 * 1024
LIMITE_TRANSCRIPT = 64 * 1024 * 1024
LIMITE_LINHA = 1024 * 1024
LIMITE_BYTES_TOTAL = 512 * 1024 * 1024
LIMITE_TEMPO_SEG = 100
MAX_TRANSCRIPTS = 2000
MAX_NOMES = 500
ESPERA_TRAVA_SEG = 120
SLUG_OK = re.compile(r"[a-z0-9][a-z0-9-]{0,40}")


class Falha(Exception):
    def __init__(self, motivo, como_resolver):
        super().__init__(motivo)
        self.motivo = motivo
        self.como_resolver = como_resolver


class Pulado(Exception):
    """Arquivo que nao e seguro ler (link, nao e arquivo comum, grande demais, JSON invalido)."""


def normalizar(nome):
    """Como o Claude Code monta o nome de ferramenta MCP a partir do nome do servidor."""
    return re.sub(r"[^A-Za-z0-9_-]", "_", nome)


def nome_valido(n):
    return isinstance(n, str) and (n == "*" or NOME_OK.fullmatch(n) is not None)


# ---------------------------------------------------------------- relatorio (dentro do container)

class Limites:
    """Teto global da leitura: bytes lidos e tempo."""

    def __init__(self):
        self.inicio = time.monotonic()
        self.bytes = 0
        self.motivo = None

    def estourou(self):
        if self.motivo is None:
            if self.bytes >= LIMITE_BYTES_TOTAL:
                self.motivo = "bytes"
            elif time.monotonic() - self.inicio > LIMITE_TEMPO_SEG:
                self.motivo = "tempo"
        return self.motivo is not None


def abrir_arquivo(caminho):
    """Abre so arquivo comum, sem seguir link e sem bloquear em FIFO. FileNotFoundError se nao existe."""
    try:
        fd = os.open(caminho, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    except FileNotFoundError:
        raise
    except OSError:
        raise Pulado()
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        os.close(fd)
        raise Pulado()
    return fd


def ler_json_da_casa(lim, caminho):
    """JSON de config, ate LIMITE_JSON. None se o arquivo nao existe."""
    try:
        fd = abrir_arquivo(caminho)
    except FileNotFoundError:
        return None
    with os.fdopen(fd, "rb") as f:
        bruto = f.read(LIMITE_JSON + 1)
    lim.bytes += len(bruto)
    if len(bruto) > LIMITE_JSON:
        raise Pulado()
    try:
        return json.loads(bruto.decode("utf-8"))
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise Pulado()


def entradas(pasta):
    """Entradas de uma pasta, em fluxo. Pasta ausente ou ilegivel: nada."""
    try:
        it = os.scandir(pasta)
    except OSError:
        return
    with it:
        yield from it


def subpastas(pasta):
    for e in entradas(pasta):
        if e.is_dir(follow_symlinks=False):
            yield e


def conectores_conhecidos(lim, raiz):
    """(estado, nomes). Estado: ok, ausente, sem_lista ou ilegivel."""
    try:
        j = ler_json_da_casa(lim, os.path.join(raiz, ".claude", ".claude.json"))
    except Pulado:
        return "ilegivel", []
    if j is None:
        return "ausente", []
    lista = j.get("claudeAiMcpEverConnected") if isinstance(j, dict) else None
    if not isinstance(lista, list):
        return "sem_lista", []
    nomes = []
    for x in lista:
        if isinstance(x, str) and x.startswith(PREFIXO):
            n = x[len(PREFIXO):]
            if nome_valido(n) and n != "*" and n not in nomes and len(nomes) < MAX_NOMES:
                nomes.append(n)
    return "ok", nomes


def plugins_sincronizados(lim, raiz):
    """Nomes dos plugins sincronizados: o `name` do plugin.json, ou a pasta sem o sufixo `~...`."""
    nomes = set()
    for b in subpastas(os.path.join(raiz, ".claude", "plugins", "synced")):
        for p in subpastas(b.path):
            if lim.estourou():
                return sorted(nomes)
            nome = re.sub(r"~.*$", "", p.name)
            try:
                j = ler_json_da_casa(lim, os.path.join(p.path, ".claude-plugin", "plugin.json"))
                n = j.get("name") if isinstance(j, dict) else None
                if isinstance(n, str) and n.strip():
                    nome = n.strip()
            except Pulado:
                pass
            if nome_valido(nome) and nome != "*" and len(nomes) < MAX_NOMES:
                nomes.add(nome)
    return sorted(nomes)


def transcripts_recentes(lim, raiz, agora):
    """As MAX_TRANSCRIPTS conversas mais novas modificadas nos ultimos DIAS dias, incluindo as dos subagentes
    (<projeto>/<sessao>/subagents/*.jsonl). So um pre-filtro: a janela de verdade e por evento. Para quando o
    teto global de tempo ou bytes estoura (o relatorio entao trata o uso como indeterminado)."""
    corte = agora - DIAS * 86400
    vistos = [0]

    def jsonl(pasta):
        for e in entradas(pasta):
            if lim.estourou():
                return
            try:
                if e.name.endswith(".jsonl") and e.is_file(follow_symlinks=False):
                    m = e.stat(follow_symlinks=False).st_mtime
                    if m >= corte:
                        vistos[0] += 1
                        yield (m, e.path)
            except OSError:
                continue

    def candidatos():
        for proj in subpastas(os.path.join(raiz, ".claude", "projects")):
            if lim.estourou():
                return
            yield from jsonl(proj.path)
            for sessao in subpastas(proj.path):
                if lim.estourou():
                    return
                yield from jsonl(os.path.join(sessao.path, "subagents"))

    return [p for _, p in heapq.nlargest(MAX_TRANSCRIPTS, candidatos())], vistos[0] > MAX_TRANSCRIPTS


def linhas_do_transcript(lim, arq):
    """Linhas do transcript, em fluxo, ate LIMITE_TRANSCRIPT bytes por arquivo e o teto global.
    Arquivo maior que o limite e lido pelo FIM: a conversa persistente guarda o uso recente no fim.
    Linha maior que LIMITE_LINHA e pulada."""
    fd = abrir_arquivo(arq)
    lido = 0
    with os.fdopen(fd, "rb") as f:
        tamanho = os.fstat(f.fileno()).st_size
        if tamanho > LIMITE_TRANSCRIPT:
            f.seek(tamanho - LIMITE_TRANSCRIPT)
            while lido < LIMITE_TRANSCRIPT:     # descarta a linha cortada no meio
                resto = f.readline(LIMITE_LINHA)
                lido += len(resto)
                lim.bytes += len(resto)
                if not resto or resto.endswith(b"\n"):
                    break
            lido = 0
        while lido < LIMITE_TRANSCRIPT and not lim.estourou():
            linha = f.readline(LIMITE_LINHA + 1)
            if not linha:
                return
            lido += len(linha)
            lim.bytes += len(linha)
            if len(linha) > LIMITE_LINHA and not linha.endswith(b"\n"):
                while lido < LIMITE_TRANSCRIPT:
                    resto = f.readline(LIMITE_LINHA)
                    lido += len(resto)
                    lim.bytes += len(resto)
                    if not resto or resto.endswith(b"\n"):
                        break
                continue
            yield linha


def evento_na_janela(ev, corte, agora):
    """corte <= timestamp <= agora (+ folga de relogio). Sem timestamp, ou ilegivel, fica fora."""
    ts = ev.get("timestamp")
    if not isinstance(ts, str):
        return False
    try:
        d = datetime.fromisoformat(ts.strip().replace("Z", "+00:00"))
    except ValueError:
        return False
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return corte <= d.timestamp() <= agora + FOLGA_RELOGIO_SEG


def contar_uso(lim, arquivos, conectores, plugins, agora):
    """Conta SO blocos tool_use de message.content. As listas de nomes de ferramentas que o
    Claude Code grava no transcript (deferred tools, etc.) nao sao chamadas e inflam a conta."""
    corte = agora - DIAS * 86400
    uso = {"con": {c: 0 for c in conectores}, "plug": {p: 0 for p in plugins},
           "nat": {f: 0 for f in FERRAMENTAS_PADRAO}, "base": {c: 0 for c in CONECTORES_BASE},
           "copias": {}, "lidos": 0, "ilegiveis": 0}
    prefixos_con = [(f"mcp__claude_ai_{normalizar(c)}__", c) for c in conectores]
    prefixos_base = [(f"mcp__claude_ai_{normalizar(c)}__", c) for c in CONECTORES_BASE]
    prefixos_plug = [(f"mcp__plugin_{normalizar(p)}_", p) for p in plugins]
    for arq in arquivos:
        if lim.estourou():
            break
        try:
            for linha in linhas_do_transcript(lim, arq):
                if b'"tool_use"' not in linha:
                    continue
                try:
                    ev = json.loads(linha.decode("utf-8", errors="replace"))
                    blocos = ev["message"]["content"]
                except (ValueError, KeyError, TypeError, RecursionError):
                    continue
                if not isinstance(blocos, list) or not evento_na_janela(ev, corte, agora):
                    continue
                for b in blocos:
                    if isinstance(b, dict) and b.get("type") == "tool_use" and isinstance(b.get("name"), str):
                        _contar_chamada(b, uso, prefixos_con, prefixos_base, prefixos_plug, plugins)
            uso["lidos"] += 1
        except (OSError, Pulado):
            uso["ilegiveis"] += 1
    return uso


def _contar_chamada(b, uso, prefixos_con, prefixos_base, prefixos_plug, plugins):
    nome = b["name"]
    if nome in uso["nat"]:
        uso["nat"][nome] += 1
    elif nome.startswith("mcp__claude_ai_"):
        for pref, c in prefixos_base:
            if nome.startswith(pref):
                uso["base"][c] += 1
        for pref, c in prefixos_con:
            if nome.startswith(pref):
                uso["con"][c] += 1
                return
    elif nome.startswith("mcp__plugin_"):
        # O prefixo de um plugin pode ser o comeco do nome de outro (design e design_pro): na duvida
        # todos os candidatos recebem o credito, para nenhum plugin usado sair da sugestao.
        for pref, p in prefixos_plug:
            if nome.startswith(pref):
                servidor = nome[len(pref):].split("__")[0].lower().replace("_", "-")
                if servidor in SERVIDORES_COPIA:
                    uso["copias"].setdefault(p, {})
                    uso["copias"][p][servidor] = uso["copias"][p].get(servidor, 0) + 1
                else:
                    uso["plug"][p] += 1
    elif nome == "Skill":
        entrada = b.get("input")
        skill = entrada.get("skill") if isinstance(entrada, dict) else None
        if isinstance(skill, str):
            for p in plugins:
                if skill.startswith(p + ":"):
                    uso["plug"][p] += 1


def uso_dos_plugins(uso):
    """Uso por plugin. Chamada a copia de Gmail/Drive/Agenda so e descontada se o conector equivalente do
    claude.ai teve chamada real na janela; senao o plugin e o acesso que o agente usa e conta como usado."""
    r = dict(uso["plug"])
    descontadas = 0
    for p, m in uso["copias"].items():
        for servidor, n in m.items():
            if uso["base"].get(SERVIDORES_COPIA[servidor], 0) > 0:
                descontadas += n
            else:
                r[p] += n
    return r, descontadas


def proposta(conectores, uso_con, uso_plug, uso_nat, indeterminado):
    """O que o relatorio entrega: conectores e plugins que FICAM e ferramentas a desligar. Com o uso indeterminado
    (leitura incompleta) nada e sugerido para sair, so o que sai sempre."""
    if indeterminado:
        return {"conectoresClaudeAi": CONECTORES_BASE + [c for c in conectores if c not in CONECTORES_BASE],
                "pluginsSincronizados": list(uso_plug), "ferramentasDesligadas": list(SEMPRE_DESLIGADAS)}
    return {
        "conectoresClaudeAi": CONECTORES_BASE + [c for c in conectores if uso_con.get(c) and c not in CONECTORES_BASE],
        "pluginsSincronizados": [p for p, n in uso_plug.items() if n],
        "ferramentasDesligadas": [f for f in FERRAMENTAS_PADRAO if f in SEMPRE_DESLIGADAS or not uso_nat.get(f)],
    }


TEXTO_CONECTORES = {
    "ausente": "o arquivo de conectores do agente nao existe (ele ainda nao conectou nenhum conector do claude.ai)",
    "sem_lista": "o arquivo de conectores do agente nao tem a lista claudeAiMcpEverConnected",
    "ilegivel": "nao consegui ler o arquivo de conectores do agente",
}
TEXTO_LIMITE = {
    "bytes": f"a leitura parou ao passar de {LIMITE_BYTES_TOTAL // 1048576} MiB lidos",
    "tempo": f"a leitura parou ao passar de {LIMITE_TEMPO_SEG} segundos",
}


def relatorio(raiz, slug):
    lim = Limites()
    agora = time.time()
    estado, conectores = conectores_conhecidos(lim, raiz)
    plugins = plugins_sincronizados(lim, raiz)
    arquivos, truncou = transcripts_recentes(lim, raiz, agora)
    uso = contar_uso(lim, arquivos, conectores, plugins, agora)
    uso_plug, descontadas = uso_dos_plugins(uso)
    indeterminado = lim.estourou()
    prop = proposta(conectores, uso["con"], uso_plug, uso["nat"], indeterminado)
    p = print
    p(f"Uso dos ultimos {DIAS} dias ({uso['lidos']} conversa(s) lida(s)).")
    if uso["ilegiveis"]:
        p(f"Aviso: {uso['ilegiveis']} arquivo(s) de conversa nao puderam ser lidos e ficaram de fora da conta.")
    if truncou:
        p(f"Aviso: ha mais de {MAX_TRANSCRIPTS} conversas na janela; a conta cobre as {MAX_TRANSCRIPTS} mais novas.")
    if lim.motivo:
        p(f"Aviso: {TEXTO_LIMITE[lim.motivo]}; o uso ficou INDETERMINADO e por isso nao sugiro tirar nada (so o que sai sempre).")
    p("")
    p(f"Conectores do claude.ai que o agente ja conectou ({len(conectores)}):")
    if estado != "ok":
        p(f"  (sem lista: {TEXTO_CONECTORES[estado]})")
    for c in conectores:
        p(f"  {c:<44} {uso['con'][c]:>5} chamada(s)  {'fica' if c in prop['conectoresClaudeAi'] else 'sai'}")
    p("")
    p(f"Plugins sincronizados do claude.ai ({len(plugins)}):")
    for pl in plugins:
        p(f"  {pl:<44} {uso_plug[pl]:>5} chamada(s)  {'fica' if pl in prop['pluginsSincronizados'] else 'sai'}")
    if not plugins:
        p("  (nenhum)")
    if descontadas:
        p(f"  ({descontadas} chamada(s) a copias de Gmail/Drive/Agenda, que o agente tambem usou pelo conector do claude.ai; nao contam como uso do plugin)")
    p("")
    p("Ferramentas nativas grandes que costumam nao ser usadas:")
    for f in FERRAMENTAS_PADRAO:
        p(f"  {f:<44} {uso['nat'][f]:>5} chamada(s)  {'sai (sempre: envia relato da conversa para a Anthropic)' if f in SEMPRE_DESLIGADAS else 'sai' if f in prop['ferramentasDesligadas'] else 'fica'}")
    p("")
    p("Os tres conectores de base (Gmail, Google Calendar e Google Drive) sempre ficam, porque o agente depende deles.")
    p("Para deixar a sessao mais leve com esse uso, o dono pede ao Admin que ajuste estas tres listas do agente. O Admin parte das")
    p("listas que o agente tem hoje (dgclaw agente sessao-leve <agente>), nunca religa o que o dono ja desligou e confere cada nome:")
    p(f"  agente: {slug}")
    p(f"  conectores que ficam: {', '.join(prop['conectoresClaudeAi']) or '(nenhum)'}")
    p(f"  plugins que ficam: {', '.join(prop['pluginsSincronizados']) or '(nenhum)'}")
    p(f"  ferramentas a desligar: {', '.join(prop['ferramentasDesligadas']) or '(nenhuma)'}")
    return 0


# ---------------------------------------------------------------- host (Admin): mostrar e gravar as tres chaves

def ler_json(caminho, o_que):
    try:
        with open(caminho, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        raise Falha(f"nao achei {caminho} ({o_que}).", "confira se o agente existe e foi criado: dgclaw agente listar")
    except (OSError, ValueError) as e:
        raise Falha(f"nao consegui ler {caminho} ({o_que}): {e}.", f"confira o arquivo com: jq . {caminho}")


NOME_FERRAMENTA = re.compile(r"[A-Za-z]+")   # o runner so desliga nome puro de ferramenta; outro valor nao teria efeito


def lista_da_opcao(opcao, texto):
    """'A,B' vira ['A', 'B']; '' vira lista vazia. Nome fora do padrao falha antes de gravar qualquer coisa."""
    nomes = [] if texto == "" else [n.strip() for n in texto.split(",")]
    for n in nomes:
        if not nome_valido(n):
            raise Falha(f"o nome {json.dumps(n, ensure_ascii=True)} de --{opcao} nao e aceito; nada foi gravado.",
                        "use so letras, numeros, espaco e . _ ( ) + - (ate 60 caracteres), separados por virgula; ou \"*\" sozinho")
        if opcao == "ferramentas" and not NOME_FERRAMENTA.fullmatch(n):
            raise Falha(f"o nome {json.dumps(n, ensure_ascii=True)} de --ferramentas nao desliga nada (o runner so aceita nome puro de ferramenta); nada foi gravado.",
                        "use so letras, como Artifact,ScheduleWakeup, separados por virgula; \"*\" nao vale aqui")
    if len(set(nomes)) != len(nomes):
        raise Falha(f"--{opcao} repete um nome; nada foi gravado.", "escreva cada nome uma vez")
    return nomes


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


def gravar(casa, arq_runner, novas, ensaio):
    """Troca so as chaves de `novas`, sobre o que esta no disco dentro da trava. Devolve (antes, copia)."""
    carimbo = datetime.now().strftime("%Y%m%d-%H%M%S")
    if ensaio:
        print(f"[ensaio] copiaria {arq_runner} para {arq_runner}.bak-{carimbo}-<sufixo> e gravaria {', '.join(novas)} em {arq_runner}.")
        return {}, None
    trava = abrir_trava(casa)
    tmp = bak = None
    try:
        try:
            fd = os.open(str(arq_runner), os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        except OSError as e:
            raise Falha(f"nao consegui abrir {arq_runner}: {e.strerror}.",
                        "se for um link, apague-o e rode: dgclaw agente reparar <slug>; senao confira a permissao e rode como root")
        with os.fdopen(fd, "rb") as f:
            st = os.fstat(f.fileno())
            if not stat.S_ISREG(st.st_mode):
                raise Falha(f"{arq_runner} nao e um arquivo comum; nao gravo nele.", "rode: dgclaw agente reparar <slug>")
            original = f.read()
        try:
            runner = json.loads(original.decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as e:
            raise Falha(f"nao consegui ler {arq_runner} dentro da trava: {e}.", f"confira o arquivo com: jq . {arq_runner}")
        if not isinstance(runner, dict) or not isinstance(runner.get("config"), dict):
            raise Falha(f"{arq_runner} nao e um JSON com o objeto \"config\".", f"confira com: jq . {arq_runner}")
        cfg = runner["config"]
        antes = {k: cfg.get(k) for k in novas}
        for k, v in novas.items():
            cfg[k] = v  # chave nova entra no fim do config; a existente troca no lugar, sem mexer na ordem
        texto = json.dumps(runner, indent=2, ensure_ascii=False) + "\n"
        modo = st.st_mode & 0o7777
        bak = f"{arq_runner}.bak-{carimbo}-{secrets.token_hex(4)}"
        fd_bak = os.open(bak, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
        with os.fdopen(fd_bak, "wb") as fb:
            fb.write(original)
            fb.flush()
            os.fchmod(fb.fileno(), modo)
            os.fchown(fb.fileno(), st.st_uid, st.st_gid)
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
    return antes, Path(bak)


def host(a):
    novas = {}
    for k in CHAVES:
        texto = getattr(a, OPCOES[k])
        if texto is not None:
            novas[k] = lista_da_opcao(OPCOES[k], texto)
    casa = Path(a.casa)
    arq_runner = casa / "runner" / "runner.json"
    runner = ler_json(arq_runner, "o descritor do agente")
    if not isinstance(runner, dict) or not isinstance(runner.get("config"), dict):
        raise Falha(f"{arq_runner} nao e um JSON com o objeto \"config\".", f"confira com: jq . {arq_runner}")
    cfg = runner["config"]
    if not novas:
        print(f"Sessao leve do agente {a.slug}, como esta no runner.json:")
        for k in CHAVES:
            print(f"  {k}: {json.dumps(cfg[k], ensure_ascii=False) if k in cfg else '(nao definida)'}")
        print("")
        print("Para ver o que o agente usou nos ultimos 30 dias, peca a ele o relatorio de uso; ele mostra o comando sugerido.")
        print(f"Para gravar: dgclaw agente sessao-leve {a.slug} [--conectores A,B] [--plugins A,B] [--ferramentas A,B]")
        print("Grava so as listas que voce der (use \"\" para lista vazia). Vale na proxima sessao do agente.")
        return 0
    antes, bak = gravar(casa, arq_runner, novas, a.ensaio)
    for k, v in novas.items():
        print(f"{k}: antes {json.dumps(antes.get(k), ensure_ascii=False) if k in antes and antes[k] is not None else '(nao definida)'}"
              f" -> depois {json.dumps(v, ensure_ascii=False)}")
    if bak:
        print(f"Gravei em {arq_runner} (copia do que havia: {bak}).")
    print(f"Nada foi reiniciado. Quando o agente estiver ocioso, reinicie para valer: dgclaw agente reiniciar {a.slug}")
    return 0


def main(argv):
    ap = argparse.ArgumentParser(add_help=False)
    ap.add_argument("modo", choices=("relatorio", "host"))
    ap.add_argument("--raiz")
    ap.add_argument("--casa")
    ap.add_argument("--slug")
    ap.add_argument("--conectores")
    ap.add_argument("--plugins")
    ap.add_argument("--ferramentas")
    ap.add_argument("--ensaio", action="store_true")
    a = ap.parse_args(argv)
    if a.modo == "relatorio":
        if not a.raiz:
            raise Falha("faltou --raiz.", "use: python3 -I sessao_leve.py relatorio --raiz ~")
        slug = a.slug or os.environ.get("DGCLAW_AGENTE_ID") or ""
        return relatorio(os.path.expanduser(a.raiz), slug if SLUG_OK.fullmatch(slug) else "<slug>")
    if not a.casa or not a.slug:
        raise Falha("faltou --casa ou --slug.", "use: dgclaw agente sessao-leve <slug>")
    return host(a)


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except Falha as e:
        print(f"ERRO: {e.motivo}\nO que fazer: {e.como_resolver}", file=sys.stderr)
        sys.exit(1)

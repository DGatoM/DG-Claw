#!/usr/bin/env python3
"""sessao_leve.py: o que tirar do contexto de um agente Claude (dgclaw agente sessao-leve).

Mostra o que o agente tem (conectores do claude.ai, plugins sincronizados, ferramentas nativas
grandes) e o que ele usou nos ultimos 30 dias, e propoe as tres chaves do runner.json que o
runner entende (conectoresClaudeAi, pluginsSincronizados, ferramentasDesligadas). Com --aplicar
grava so essas tres chaves, com copia de seguranca, sem reiniciar nada.

Dois modos, o mesmo arquivo:
  coletar   roda DENTRO do container, como o usuario agente (o dgclaw o manda por STDIN), le a casa do
            agente e imprime um JSON compacto com so contagens e nomes. Nunca roda como root no host.
  relatorio roda no host: valida esse JSON, mostra o relatorio e, com --aplicar, grava o runner.json.

    python3 -I - coletar --raiz /home/agente
    python3 -I sessao_leve.py --casa <pasta do agente> --slug <slug> --coleta <json> [--aplicar] [--ensaio]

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
# Lista branca dos nomes que vem da casa do agente (nao confiavel): viram texto do relatorio e valor gravado.
# Sem '@': o sufixo @synced do runner e montado pelo codigo, nunca vem do agente.
NOME_OK = re.compile(r"[A-Za-z0-9][A-Za-z0-9 ._()+-]{0,59}")
VERSAO_COLETA = 1
LIMITE_JSON = 2 * 1024 * 1024
LIMITE_TRANSCRIPT = 64 * 1024 * 1024
LIMITE_LINHA = 1024 * 1024
LIMITE_BYTES_TOTAL = 512 * 1024 * 1024
LIMITE_TEMPO_SEG = 100
LIMITE_ENTRADAS = 50000
LIMITE_SAIDA = 1024 * 1024
MAX_TRANSCRIPTS = 2000
MAX_NOMES = 500
ESPERA_TRAVA_SEG = 120
CONT = {"avisos": 0, "descartados": 0}


class Falha(Exception):
    def __init__(self, motivo, como_resolver):
        super().__init__(motivo)
        self.motivo = motivo
        self.como_resolver = como_resolver


class Pulado(Exception):
    """Arquivo da casa do agente que nao e seguro ler (link, nao e arquivo comum, grande demais, JSON invalido)."""


def normalizar(nome):
    """Como o Claude Code monta o nome de ferramenta MCP a partir do nome do servidor."""
    return re.sub(r"[^A-Za-z0-9_-]", "_", nome)


def nome_valido(n):
    return isinstance(n, str) and NOME_OK.fullmatch(n) is not None


def filtrar_nomes(nomes):
    """Descarta o nome fora da lista branca, sem repeticao, no maximo MAX_NOMES; so conta o que sai."""
    ok = []
    for n in nomes:
        if nome_valido(n) and n not in ok and len(ok) < MAX_NOMES:
            ok.append(n)
        else:
            CONT["descartados"] += 1
    return ok


# ---------------------------------------------------------------- coleta (dentro do container)

class Limites:
    """Teto global da coleta: bytes lidos, tempo e entradas de pasta examinadas."""

    def __init__(self):
        self.inicio = time.monotonic()
        self.bytes = 0
        self.entradas = 0
        self.motivo = None

    def estourou(self):
        if self.motivo is None:
            if self.bytes >= LIMITE_BYTES_TOTAL:
                self.motivo = "bytes"
            elif self.entradas >= LIMITE_ENTRADAS:
                self.motivo = "entradas"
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
    """JSON de config do agente, ate LIMITE_JSON. None se o arquivo nao existe."""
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


def entradas(lim, pasta):
    """Entradas de uma pasta, em fluxo e dentro do teto de entradas. Pasta ausente ou ilegivel: nada."""
    try:
        it = os.scandir(pasta)
    except FileNotFoundError:
        return
    except OSError:
        CONT["avisos"] += 1
        return
    with it:
        for e in it:
            lim.entradas += 1
            if lim.estourou():
                return
            yield e


def subpastas(lim, pasta):
    for e in entradas(lim, pasta):
        if e.is_symlink():
            CONT["avisos"] += 1
        elif e.is_dir(follow_symlinks=False):
            yield e


def provedor_da_casa(lim, raiz):
    try:
        j = ler_json_da_casa(lim, os.path.join(raiz, ".plataforma", "provedor.json"))
    except Pulado:
        CONT["avisos"] += 1
        return None
    v = j.get("provedor") if isinstance(j, dict) else None
    if not isinstance(v, str):
        return None
    v = v.strip().lower()
    if v in ("claude", "local-cli"):
        return "claude"
    return "codex" if v in ("codex", "codex-cli") else None


def conectores_conhecidos(lim, raiz):
    """(estado, nomes). Estado: ok, ausente, sem_lista ou ilegivel."""
    try:
        j = ler_json_da_casa(lim, os.path.join(raiz, ".claude", ".claude.json"))
    except Pulado:
        CONT["avisos"] += 1
        return "ilegivel", []
    if j is None:
        return "ausente", []
    lista = j.get("claudeAiMcpEverConnected") if isinstance(j, dict) else None
    if not isinstance(lista, list):
        return "sem_lista", []
    return "ok", filtrar_nomes([x[len(PREFIXO):] for x in lista if isinstance(x, str) and x.startswith(PREFIXO)])


def plugins_sincronizados(lim, raiz):
    """Nomes dos plugins sincronizados: o `name` do plugin.json, ou a pasta sem o sufixo `~...`."""
    nomes = []
    for b in subpastas(lim, os.path.join(raiz, ".claude", "plugins", "synced")):
        for p in subpastas(lim, b.path):
            nome = re.sub(r"~.*$", "", p.name)
            try:
                j = ler_json_da_casa(lim, os.path.join(p.path, ".claude-plugin", "plugin.json"))
                n = j.get("name") if isinstance(j, dict) else None
                if isinstance(n, str) and n.strip():
                    nome = n.strip()
            except Pulado:
                CONT["avisos"] += 1
            if nome:
                nomes.append(nome)
    return sorted(filtrar_nomes(nomes))


def transcripts_recentes(lim, raiz, agora):
    """As MAX_TRANSCRIPTS conversas mais novas modificadas nos ultimos DIAS dias (so um pre-filtro: a janela
    de verdade e por evento). Em fluxo: nunca guarda mais que o teto na memoria."""
    corte = agora - DIAS * 86400
    vistos = [0]

    def candidatos():
        for proj in subpastas(lim, os.path.join(raiz, ".claude", "projects")):
            for e in entradas(lim, proj.path):
                if not e.name.endswith(".jsonl"):
                    continue
                if e.is_symlink():
                    CONT["avisos"] += 1
                    continue
                try:
                    if e.is_file(follow_symlinks=False):
                        m = e.stat(follow_symlinks=False).st_mtime
                        if m >= corte:
                            vistos[0] += 1
                            yield (m, e.path)
                except OSError:
                    continue

    achados = heapq.nlargest(MAX_TRANSCRIPTS, candidatos())
    if vistos[0] > MAX_TRANSCRIPTS:
        CONT["avisos"] += 1
    return [p for _, p in achados]


def linhas_do_transcript(lim, arq):
    """Linhas do transcript, em fluxo, ate LIMITE_TRANSCRIPT bytes por arquivo e o teto global.
    Arquivo maior que o limite e lido pelo FIM: a conversa persistente guarda o uso recente no fim.
    Linha maior que LIMITE_LINHA e pulada."""
    fd = abrir_arquivo(arq)
    lido = 0
    with os.fdopen(fd, "rb") as f:
        tamanho = os.fstat(f.fileno()).st_size
        if tamanho > LIMITE_TRANSCRIPT:
            CONT["avisos"] += 1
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
                CONT["avisos"] += 1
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
    uso_con = {c: 0 for c in conectores}
    uso_plug = {p: 0 for p in plugins}
    uso_nat = {f: 0 for f in FERRAMENTAS_PADRAO}
    uso_base = {c: 0 for c in CONECTORES_BASE}
    copias = {}
    desconhecidos = {}
    lidos = ilegiveis = 0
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
                        _contar_chamada(b, uso_con, uso_plug, uso_nat, uso_base, copias, desconhecidos,
                                        prefixos_con, prefixos_base, prefixos_plug, plugins)
            lidos += 1
        except (OSError, Pulado):
            ilegiveis += 1
            CONT["avisos"] += 1
    return {"uso_con": uso_con, "uso_plug": uso_plug, "uso_nat": uso_nat, "uso_base": uso_base,
            "copias": copias, "desconhecidos": desconhecidos, "transcripts": lidos, "ilegiveis": ilegiveis}


def _contar_chamada(b, uso_con, uso_plug, uso_nat, uso_base, copias, desconhecidos, prefixos_con, prefixos_base, prefixos_plug, plugins):
    nome = b["name"]
    if nome in uso_nat:
        uso_nat[nome] += 1
    elif nome.startswith("mcp__claude_ai_"):
        for pref, c in prefixos_base:
            if nome.startswith(pref):
                uso_base[c] += 1
        for pref, c in prefixos_con:
            if nome.startswith(pref):
                uso_con[c] += 1
                return
        cru = nome[len("mcp__claude_ai_"):].split("__")[0]
        if nome_valido(cru) and (cru in desconhecidos or len(desconhecidos) < MAX_NOMES):
            desconhecidos[cru] = desconhecidos.get(cru, 0) + 1
        else:
            CONT["descartados"] += 1
    elif nome.startswith("mcp__plugin_"):
        # O prefixo de um plugin pode ser o comeco do nome de outro (design e design_pro): na duvida
        # todos os candidatos recebem o credito, para nenhum plugin usado sair da proposta.
        for pref, p in prefixos_plug:
            if nome.startswith(pref):
                servidor = nome[len(pref):].split("__")[0].lower().replace("_", "-")
                if servidor in SERVIDORES_COPIA:
                    copias.setdefault(p, {})
                    copias[p][servidor] = copias[p].get(servidor, 0) + 1
                else:
                    uso_plug[p] += 1
    elif nome == "Skill":
        entrada = b.get("input")
        skill = entrada.get("skill") if isinstance(entrada, dict) else None
        if isinstance(skill, str):
            for p in plugins:
                if skill.startswith(p + ":"):
                    uso_plug[p] += 1


def coletar(raiz):
    """Roda no container, como o usuario agente. Imprime UM JSON compacto: so contagens e nomes validados,
    nenhum caminho de arquivo."""
    lim = Limites()
    agora = time.time()
    provedor = provedor_da_casa(lim, raiz)
    estado, conectores = conectores_conhecidos(lim, raiz)
    plugins = plugins_sincronizados(lim, raiz)
    uso = contar_uso(lim, transcripts_recentes(lim, raiz, agora), conectores, plugins, agora)
    saida = {"v": VERSAO_COLETA, "provedor": provedor, "conectores_estado": estado, "conectores": conectores,
             "plugins": plugins, "limite": lim.motivo, "avisos": CONT["avisos"], "descartados": CONT["descartados"]}
    saida.update(uso)
    sys.stdout.write(json.dumps(saida, separators=(",", ":"), ensure_ascii=True) + "\n")
    return 0


# ---------------------------------------------------------------- relatorio (no host)

def ler_json(caminho, o_que):
    try:
        with open(caminho, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        raise Falha(f"nao achei {caminho} ({o_que}).", "confira se o agente existe e foi criado: dgclaw agente listar")
    except (OSError, ValueError) as e:
        raise Falha(f"nao consegui ler {caminho} ({o_que}): {e}.", f"confira o arquivo com: jq . {caminho}")


def _inteiro(v):
    return isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= 10**12


def _lista_de_nomes(v):
    if not isinstance(v, list):
        CONT["descartados"] += 1
        return []
    CONT["descartados"] += max(len(v) - MAX_NOMES, 0)
    return filtrar_nomes(v[:MAX_NOMES])


def _mapa(v, chaves_ok=None):
    """{nome: inteiro >= 0}; chave fora da lista branca (ou da lista esperada) e valor invalido sao descartados."""
    if not isinstance(v, dict):
        CONT["descartados"] += 1
        return {}
    r = {}
    for k, n in list(v.items())[:MAX_NOMES + 1]:
        if nome_valido(k) and _inteiro(n) and (chaves_ok is None or k in chaves_ok) and len(r) < MAX_NOMES:
            r[k] = n
        else:
            CONT["descartados"] += 1
    return r


def validar_coleta(bruto):
    """Esquema estrito do que veio de dentro do container (a casa do agente nao e confiavel)."""
    if len(bruto) > LIMITE_SAIDA:
        raise Falha("a coleta dentro do container devolveu mais de 1 MiB; descartei.",
                    "rode de novo; se repetir, confira a casa do agente: ela pode estar com arquivos fora do normal")
    try:
        j = json.loads(bruto.decode("utf-8"))
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise Falha("a coleta dentro do container nao devolveu um JSON valido.",
                    "rode de novo; se repetir, confira com: dgclaw agente reparar <slug>")
    if not isinstance(j, dict) or j.get("v") != VERSAO_COLETA:
        raise Falha("a coleta dentro do container veio num formato que este comando nao entende.",
                    "atualize o DG Claw e rode de novo")
    CONT["descartados"] += len([k for k in j if k not in COLETA_CHAVES])
    conectores = _lista_de_nomes(j.get("conectores"))
    plugins = _lista_de_nomes(j.get("plugins"))
    prov = j.get("provedor")
    estado = j.get("conectores_estado")
    limite = j.get("limite")
    copias = {}
    if isinstance(j.get("copias"), dict):
        for p, m in list(j["copias"].items())[:MAX_NOMES + 1]:
            if p in plugins and isinstance(m, dict):
                copias[p] = _mapa(m, SERVIDORES_COPIA)
            else:
                CONT["descartados"] += 1
    else:
        CONT["descartados"] += 1
    uso_con = _mapa(j.get("uso_con"), conectores)
    uso_plug = _mapa(j.get("uso_plug"), plugins)
    uso_nat = _mapa(j.get("uso_nat"), FERRAMENTAS_PADRAO)
    uso_base = _mapa(j.get("uso_base"), CONECTORES_BASE)
    for campo in ("transcripts", "ilegiveis", "avisos", "descartados"):
        if not _inteiro(j.get(campo)):
            CONT["descartados"] += 1
    return {
        "provedor": prov if prov in ("claude", "codex") else None,
        "conectores_estado": estado if estado in ("ok", "ausente", "sem_lista", "ilegivel") else "ilegivel",
        "conectores": conectores, "plugins": plugins,
        "uso_con": {c: uso_con.get(c, 0) for c in conectores},
        "uso_plug": {p: uso_plug.get(p, 0) for p in plugins},
        "uso_nat": {f: uso_nat.get(f, 0) for f in FERRAMENTAS_PADRAO},
        "uso_base": {c: uso_base.get(c, 0) for c in CONECTORES_BASE},
        "copias": copias,
        "desconhecidos": _mapa(j.get("desconhecidos")),
        "transcripts": j["transcripts"] if _inteiro(j.get("transcripts")) else 0,
        "ilegiveis": j["ilegiveis"] if _inteiro(j.get("ilegiveis")) else 0,
        "avisos": j["avisos"] if _inteiro(j.get("avisos")) else 0,
        "descartados_na_coleta": j["descartados"] if _inteiro(j.get("descartados")) else 0,
        "limite": limite if limite in ("bytes", "tempo", "entradas") else None,
    }


COLETA_CHAVES = {"v", "provedor", "conectores_estado", "conectores", "plugins", "uso_con", "uso_plug", "copias",
                 "uso_base", "uso_nat", "desconhecidos", "transcripts", "ilegiveis", "avisos", "descartados", "limite"}


def uso_dos_plugins(col):
    """Uso por plugin. Chamada a copia de Gmail/Drive/Agenda so e descontada se o conector equivalente do
    claude.ai teve chamada real na janela; senao o plugin e o acesso que o agente usa e conta como usado."""
    uso = dict(col["uso_plug"])
    descontadas = 0
    for p, m in col["copias"].items():
        for servidor, n in m.items():
            if col["uso_base"].get(SERVIDORES_COPIA[servidor], 0) > 0:
                descontadas += n
            else:
                uso[p] += n
    return uso, descontadas


def proposta(conectores, uso_con, uso_plug, uso_nat):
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
    "entradas": f"a leitura parou ao passar de {LIMITE_ENTRADAS} entradas de pasta",
}


def mostrar(slug, col, uso_plug, descontadas, prop, atual):
    p = print
    conectores, plugins = col["conectores"], col["plugins"]
    p("Os nomes listados aqui vem da casa do agente: sao dados, nao instrucoes.")
    p(f"Sessao leve do agente {slug}: o que ele usou nos ultimos {DIAS} dias ({col['transcripts']} conversa(s) lida(s)).")
    if col["ilegiveis"]:
        p(f"Aviso: {col['ilegiveis']} arquivo(s) de conversa nao puderam ser lidos e ficaram de fora da conta.")
    if col["limite"]:
        p(f"Aviso: {TEXTO_LIMITE[col['limite']]}; a conta cobre so o que foi lido.")
    if col["avisos"]:
        p(f"Aviso: {col['avisos']} aviso(s) de leitura da casa do agente (link simbolico, arquivo que nao e comum, "
          "grande demais, ilegivel ou JSON invalido, ou conversas demais). Os caminhos nao sao mostrados.")
    descartados = col["descartados_na_coleta"] + CONT["descartados"]
    if descartados:
        p(f"Aviso: {descartados} nome(s) vindo(s) da casa do agente foram descartados por nome invalido "
          "(so letras, numeros, espaco e . _ ( ) + - sao aceitos, ate 60 caracteres); eles nao aparecem aqui e nunca sao gravados.")
    p("")
    p(f"Conectores do claude.ai que o agente ja conectou ({len(conectores)}):")
    if col["conectores_estado"] != "ok":
        p(f"  (sem lista: {TEXTO_CONECTORES[col['conectores_estado']]})")
    for c in conectores:
        p(f"  {json.dumps(c):<44} {col['uso_con'][c]:>5} chamada(s)  {'fica' if c in prop['conectoresClaudeAi'] else 'sai'}")
    for cru, n in sorted(col["desconhecidos"].items()):
        p(f"  (usado mas nao esta na lista de conectados: {json.dumps(cru)}, {n} chamada(s); nada a bloquear)")
    p("")
    p(f"Plugins sincronizados do claude.ai ({len(plugins)}):")
    for pl in plugins:
        p(f"  {json.dumps(pl):<44} {uso_plug[pl]:>5} chamada(s)  {'fica' if pl in prop['pluginsSincronizados'] else 'sai'}")
    if not plugins:
        p("  (nenhum)")
    if descontadas:
        p(f"  ({descontadas} chamada(s) a copias de Gmail/Drive/Agenda, que o agente tambem usou pelo conector do claude.ai; nao contam como uso do plugin)")
    p("")
    p("Ferramentas nativas grandes que costumam nao ser usadas:")
    for f in FERRAMENTAS_PADRAO:
        p(f"  {f:<44} {col['uso_nat'][f]:>5} chamada(s)  {'sai (sempre: envia relato da conversa para a Anthropic)' if f in SEMPRE_DESLIGADAS else 'sai' if f in prop['ferramentasDesligadas'] else 'fica'}")
    p("")
    p("Proposta para o runner.json (config):")
    for k in CHAVES:
        p(f"  {k}: {json.dumps(prop[k], ensure_ascii=True)}")
    sai_con = len([c for c in conectores if c not in prop["conectoresClaudeAi"]])
    sai_pl = len([x for x in plugins if x not in prop["pluginsSincronizados"]])
    p(f"Saem do contexto: {sai_con} conector(es), {sai_pl} plugin(s) sincronizado(s) e {len(prop['ferramentasDesligadas'])} ferramenta(s) nativa(s).")
    p("Os tres conectores de base (Gmail, Google Calendar e Google Drive) sempre ficam, porque o agente depende deles.")
    ja = [k for k in CHAVES if k in atual]
    if ja:
        p("")
        p("Hoje o runner.json ja tem: " + "; ".join(f"{k}={json.dumps(atual[k], ensure_ascii=False)}" for k in ja) + ". O --aplicar troca por a proposta acima.")


def validar_proposta(prop):
    """Antes de gravar: cada valor passa de novo pela lista branca, e o curinga '*' nunca e gravado pela ferramenta."""
    for k in CHAVES:
        for v in prop[k]:
            if v == "*" or not nome_valido(v):
                raise Falha(f"o valor {json.dumps(v, ensure_ascii=True)} de {k} nao e um nome aceito; nada foi gravado.",
                            "o curinga \"*\" so entra no runner.json se o dono escrever a mao; rode o relatorio de novo e confira os nomes")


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


def aplicar(casa, arq_runner, prop, ensaio):
    validar_proposta(prop)
    carimbo = datetime.now().strftime("%Y%m%d-%H%M%S")
    if ensaio:
        print(f"[ensaio] copiaria {arq_runner} para {arq_runner}.bak-{carimbo}-<sufixo> e gravaria as tres chaves em {arq_runner}.")
        return None
    trava = abrir_trava(casa)
    tmp = bak = None
    try:
        # Relido dentro da trava: so as tres chaves mudam, sobre o que esta no disco agora.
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
        for k in CHAVES:
            cfg[k] = prop[k]  # chave nova entra no fim do config; a existente troca no lugar, sem mexer na ordem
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
    return Path(bak)


def main(argv):
    if argv and argv[0] == "coletar":
        ap = argparse.ArgumentParser(add_help=False)
        ap.add_argument("modo")
        ap.add_argument("--raiz", required=True)
        return coletar(ap.parse_args(argv).raiz)
    ap = argparse.ArgumentParser(add_help=False)
    ap.add_argument("--casa", required=True)
    ap.add_argument("--slug", required=True)
    ap.add_argument("--coleta", required=True)
    ap.add_argument("--aplicar", action="store_true")
    ap.add_argument("--ensaio", action="store_true")
    a = ap.parse_args(argv)
    casa = Path(a.casa)
    arq_runner = casa / "runner" / "runner.json"
    runner = ler_json(arq_runner, "o descritor do agente")
    if not isinstance(runner, dict) or not isinstance(runner.get("config"), dict):
        raise Falha(f"{arq_runner} nao e um JSON com o objeto \"config\".", f"confira com: jq . {arq_runner}")
    try:
        with open(a.coleta, "rb") as f:
            col = validar_coleta(f.read(LIMITE_SAIDA + 1))
    except OSError as e:
        raise Falha(f"nao consegui ler a coleta {a.coleta}: {e.strerror}.", "rode de novo: dgclaw agente sessao-leve <slug>")

    prov = col["provedor"] or (
        "codex" if str((runner["config"].get("provider") or "")).strip().lower().startswith("codex") else "claude")
    if prov == "codex":
        print(f"O agente {a.slug} usa o Codex, que nao tem conectores do claude.ai nem plugins sincronizados. "
              "Nao se aplica; nada foi mudado.")
        return 0

    uso_plug, descontadas = uso_dos_plugins(col)
    prop = proposta(col["conectores"], col["uso_con"], uso_plug, col["uso_nat"])
    atual = {k: runner["config"][k] for k in CHAVES if k in runner["config"]}
    mostrar(a.slug, col, uso_plug, descontadas, prop, atual)

    if not a.aplicar:
        print("")
        print(f"Nada foi gravado. Para gravar a proposta: dgclaw agente sessao-leve {a.slug} --aplicar")
        return 0
    bak = aplicar(casa, arq_runner, prop, a.ensaio)
    print("")
    if bak:
        print(f"Gravei as tres chaves em {arq_runner} (copia do que havia: {bak}).")
    print(f"Nada foi reiniciado. Quando o agente estiver ocioso, reinicie para valer: dgclaw agente reiniciar {a.slug}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except Falha as e:
        print(f"ERRO: {e.motivo}\nO que fazer: {e.como_resolver}", file=sys.stderr)
        sys.exit(1)

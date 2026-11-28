#!/usr/bin/env python3
"""sessao_leve.py: o que tirar do contexto de um agente Claude (dgclaw agente sessao-leve).

Mostra o que o agente tem (conectores do claude.ai, plugins sincronizados, ferramentas nativas
grandes) e o que ele usou nos ultimos 30 dias, e propoe as tres chaves do runner.json que o
runner entende (conectoresClaudeAi, pluginsSincronizados, ferramentasDesligadas). Com --aplicar
grava so essas tres chaves, com copia de seguranca, sem reiniciar nada.

    python3 -I sessao_leve.py --casa <pasta do agente> --slug <slug> [--aplicar] [--ensaio]

So biblioteca padrao. Saida 0 = deu certo (ou nao se aplica), 1 = falha explicada na tela.
"""
import argparse
import json
import os
import re
import shutil
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path

DIAS = 30
PREFIXO = "claude.ai "
CONECTORES_BASE = ["Gmail", "Google Calendar", "Google Drive"]
FERRAMENTAS_PADRAO = ["Artifact", "SendFeedback", "ReportFindings", "ScheduleWakeup"]
# Sai sempre, mesmo usada: manda relato da conversa para a Anthropic em nome do agente.
SEMPRE_DESLIGADAS = ["SendFeedback"]
# Servidores de plugin que so duplicam um conector de base: o agente segue pelo conector do claude.ai.
SERVIDORES_COPIA = {"gmail", "google-drive", "google-calendar"}
CHAVES = ("conectoresClaudeAi", "pluginsSincronizados", "ferramentasDesligadas")


class Falha(Exception):
    def __init__(self, motivo, como_resolver):
        super().__init__(motivo)
        self.motivo = motivo
        self.como_resolver = como_resolver


def normalizar(nome):
    """Como o Claude Code monta o nome de ferramenta MCP a partir do nome do servidor."""
    return re.sub(r"[^A-Za-z0-9_-]", "_", nome)


def ler_json(caminho, o_que):
    try:
        with open(caminho, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        raise Falha(f"nao achei {caminho} ({o_que}).", "confira se o agente existe e foi criado: dgclaw agente listar")
    except (OSError, ValueError) as e:
        raise Falha(f"nao consegui ler {caminho} ({o_que}): {e}.", f"confira o arquivo com: jq . {caminho}")


def provedor_do_agente(casa, runner):
    """Segue a ordem do runner: o provedor.json (escolha do painel) vence o descritor."""
    v = None
    try:
        v = json.loads((casa / "home" / ".plataforma" / "provedor.json").read_text(encoding="utf-8")).get("provedor")
    except (OSError, ValueError, AttributeError):
        pass
    if not (isinstance(v, str) and v.strip().lower() in ("claude", "local-cli", "codex", "codex-cli")):
        v = (runner.get("config") or {}).get("provider") or ""
    return "codex" if str(v).strip().lower().startswith("codex") else "claude"


def conectores_conhecidos(casa):
    arq = casa / "home" / ".claude" / ".claude.json"
    try:
        lista = json.loads(arq.read_text(encoding="utf-8")).get("claudeAiMcpEverConnected")
    except FileNotFoundError:
        return [], f"{arq} nao existe (o agente ainda nao conectou nenhum conector do claude.ai)"
    except (OSError, ValueError, AttributeError) as e:
        return [], f"nao consegui ler {arq}: {e}"
    if not isinstance(lista, list):
        return [], f"{arq} nao tem a lista claudeAiMcpEverConnected"
    return [x[len(PREFIXO):] for x in lista if isinstance(x, str) and x.startswith(PREFIXO)], None


def plugins_sincronizados(casa):
    """Nomes dos plugins sincronizados: o `name` do plugin.json, ou a pasta sem o sufixo `~...`."""
    raiz = casa / "home" / ".claude" / "plugins" / "synced"
    nomes = []
    try:
        buckets = sorted(p for p in raiz.iterdir() if p.is_dir())
    except OSError:
        return nomes
    for b in buckets:
        try:
            pastas = sorted(p for p in b.iterdir() if p.is_dir())
        except OSError:
            continue
        for p in pastas:
            nome = re.sub(r"~.*$", "", p.name)
            try:
                n = json.loads((p / ".claude-plugin" / "plugin.json").read_text(encoding="utf-8")).get("name")
                if isinstance(n, str) and n.strip():
                    nome = n.strip()
            except (OSError, ValueError, AttributeError):
                pass
            if nome and nome not in nomes:
                nomes.append(nome)
    return nomes


def transcripts_recentes(casa, agora):
    corte = agora - DIAS * 86400
    achados = []
    for arq in sorted((casa / "home" / ".claude" / "projects").glob("*/*.jsonl")):
        try:
            if arq.is_file() and arq.stat().st_mtime >= corte:
                achados.append(arq)
        except OSError:
            continue
    return achados


def contar_uso(arquivos, conectores, plugins):
    """Conta SO blocos tool_use de message.content. As listas de nomes de ferramentas que o
    Claude Code grava no transcript (deferred tools, etc.) nao sao chamadas e inflam a conta."""
    uso_con = {c: 0 for c in conectores}
    uso_plug = {p: 0 for p in plugins}
    uso_nat = {f: 0 for f in FERRAMENTAS_PADRAO}
    desconhecidos = {}
    copias = [0]
    ilegiveis = 0
    prefixos_con = [(f"mcp__claude_ai_{normalizar(c)}__", c) for c in conectores]
    prefixos_plug = [(f"mcp__plugin_{normalizar(p)}_", p) for p in plugins]
    for arq in arquivos:
        try:
            f = open(arq, encoding="utf-8", errors="replace")
        except OSError:
            ilegiveis += 1
            continue
        with f:
            for linha in f:
                if '"tool_use"' not in linha:
                    continue
                try:
                    ev = json.loads(linha)
                    blocos = ev["message"]["content"]
                except (ValueError, KeyError, TypeError):
                    continue
                if not isinstance(blocos, list):
                    continue
                for b in blocos:
                    if not isinstance(b, dict) or b.get("type") != "tool_use":
                        continue
                    nome = b.get("name")
                    if not isinstance(nome, str):
                        continue
                    if nome in uso_nat:
                        uso_nat[nome] += 1
                    elif nome.startswith("mcp__claude_ai_"):
                        for pref, c in prefixos_con:
                            if nome.startswith(pref):
                                uso_con[c] += 1
                                break
                        else:
                            cru = nome[len("mcp__claude_ai_"):].split("__")[0]
                            desconhecidos[cru] = desconhecidos.get(cru, 0) + 1
                    elif nome.startswith("mcp__plugin_"):
                        for pref, p in prefixos_plug:
                            if nome.startswith(pref):
                                servidor = nome[len(pref):].split("__")[0].lower().replace("_", "-")
                                if servidor in SERVIDORES_COPIA:
                                    copias[0] += 1
                                else:
                                    uso_plug[p] += 1
                                break
                    elif nome == "Skill":
                        entrada = b.get("input")
                        skill = entrada.get("skill") if isinstance(entrada, dict) else None
                        if isinstance(skill, str):
                            for p in plugins:
                                if skill.startswith(p + ":"):
                                    uso_plug[p] += 1
                                    break
    return uso_con, uso_plug, uso_nat, desconhecidos, ilegiveis, copias[0]


def proposta(conectores, uso_con, uso_plug, uso_nat):
    return {
        "conectoresClaudeAi": CONECTORES_BASE + [c for c in conectores if uso_con.get(c) and c not in CONECTORES_BASE],
        "pluginsSincronizados": [p for p, n in uso_plug.items() if n],
        "ferramentasDesligadas": [f for f in FERRAMENTAS_PADRAO if f in SEMPRE_DESLIGADAS or not uso_nat.get(f)],
    }


def mostrar(slug, n_transcripts, conectores, plugins, uso_con, uso_plug, uso_nat, desconhecidos, ilegiveis, prop, atual, aviso_conectores, copias=0):
    p = print
    p(f"Sessao leve do agente {slug}: o que ele usou nos ultimos {DIAS} dias ({n_transcripts} conversa(s) lida(s)).")
    if ilegiveis:
        p(f"Aviso: {ilegiveis} arquivo(s) de conversa nao puderam ser lidos e ficaram de fora da conta.")
    p("")
    p(f"Conectores do claude.ai que o agente ja conectou ({len(conectores)}):")
    if aviso_conectores:
        p(f"  (sem lista: {aviso_conectores})")
    for c in conectores:
        fica = c in prop["conectoresClaudeAi"]
        p(f"  {c:<42} {uso_con[c]:>5} chamada(s)  {'fica' if fica else 'sai'}")
    for cru, n in sorted(desconhecidos.items()):
        p(f"  (usado mas nao esta na lista de conectados: {cru}, {n} chamada(s); nada a bloquear)")
    p("")
    p(f"Plugins sincronizados do claude.ai ({len(plugins)}):")
    for pl in plugins:
        p(f"  {pl:<42} {uso_plug[pl]:>5} chamada(s)  {'fica' if pl in prop['pluginsSincronizados'] else 'sai'}")
    if not plugins:
        p("  (nenhum)")
    if copias:
        p(f"  ({copias} chamada(s) a copias de Gmail/Drive/Agenda, que seguem pelo conector; nao contam como uso do plugin)")
    p("")
    p("Ferramentas nativas grandes que costumam nao ser usadas:")
    for f in FERRAMENTAS_PADRAO:
        p(f"  {f:<42} {uso_nat[f]:>5} chamada(s)  {'sai (sempre: envia relato da conversa para a Anthropic)' if f in SEMPRE_DESLIGADAS else 'sai' if f in prop['ferramentasDesligadas'] else 'fica'}")
    p("")
    p("Proposta para o runner.json (config):")
    for k in CHAVES:
        p(f"  {k}: {json.dumps(prop[k], ensure_ascii=False)}")
    sai_con = len([c for c in conectores if c not in prop["conectoresClaudeAi"]])
    sai_pl = len([x for x in plugins if x not in prop["pluginsSincronizados"]])
    p(f"Saem do contexto: {sai_con} conector(es), {sai_pl} plugin(s) sincronizado(s) e {len(prop['ferramentasDesligadas'])} ferramenta(s) nativa(s).")
    p("Os tres conectores de base (Gmail, Google Calendar e Google Drive) sempre ficam, porque o agente depende deles.")
    ja = [k for k in CHAVES if k in atual]
    if ja:
        p("")
        p("Hoje o runner.json ja tem: " + "; ".join(f"{k}={json.dumps(atual[k], ensure_ascii=False)}" for k in ja) + ". O --aplicar troca por a proposta acima.")


def aplicar(arq_runner, runner, prop, ensaio):
    st = arq_runner.stat()
    if arq_runner.is_symlink():
        raise Falha(f"{arq_runner} e um link; nao gravo nele.", "apague o link e rode: dgclaw agente reparar <slug>")
    cfg = runner["config"]
    for k in CHAVES:
        cfg[k] = prop[k]  # chave nova entra no fim do config; a existente troca no lugar, sem mexer na ordem
    texto = json.dumps(runner, indent=2, ensure_ascii=False) + "\n"
    carimbo = datetime.now().strftime("%Y%m%d-%H%M%S")
    bak = arq_runner.with_name(f"{arq_runner.name}.bak-{carimbo}")
    if ensaio:
        print(f"[ensaio] copiaria {arq_runner} para {bak} e gravaria as tres chaves em {arq_runner}.")
        return None
    tmp = None
    try:
        shutil.copy2(arq_runner, bak)
        fd, tmp = tempfile.mkstemp(prefix=f".{arq_runner.name}.", dir=str(arq_runner.parent))
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(texto)
        os.chmod(tmp, st.st_mode & 0o7777)
        if (st.st_uid, st.st_gid) != (os.getuid(), os.getgid()):
            os.chown(tmp, st.st_uid, st.st_gid)
            os.chown(bak, st.st_uid, st.st_gid)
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
    return bak


def main(argv):
    ap = argparse.ArgumentParser(add_help=False)
    ap.add_argument("--casa", required=True)
    ap.add_argument("--slug", required=True)
    ap.add_argument("--aplicar", action="store_true")
    ap.add_argument("--ensaio", action="store_true")
    a = ap.parse_args(argv)
    casa = Path(a.casa)
    arq_runner = casa / "runner" / "runner.json"
    runner = ler_json(arq_runner, "o descritor do agente")
    if not isinstance(runner, dict) or not isinstance(runner.get("config"), dict):
        raise Falha(f"{arq_runner} nao e um JSON com o objeto \"config\".", f"confira com: jq . {arq_runner}")

    if provedor_do_agente(casa, runner) == "codex":
        print(f"O agente {a.slug} usa o Codex, que nao tem conectores do claude.ai nem plugins sincronizados. "
              "Nao se aplica; nada foi mudado.")
        return 0

    conectores, aviso_con = conectores_conhecidos(casa)
    plugins = plugins_sincronizados(casa)
    arquivos = transcripts_recentes(casa, time.time())
    uso_con, uso_plug, uso_nat, desc, ilegiveis, copias = contar_uso(arquivos, conectores, plugins)
    prop = proposta(conectores, uso_con, uso_plug, uso_nat)
    atual = {k: runner["config"][k] for k in CHAVES if k in runner["config"]}
    mostrar(a.slug, len(arquivos), conectores, plugins, uso_con, uso_plug, uso_nat, desc, ilegiveis, prop, atual, aviso_con, copias)

    if not a.aplicar:
        print("")
        print(f"Nada foi gravado. Para gravar a proposta: dgclaw agente sessao-leve {a.slug} --aplicar")
        return 0
    bak = aplicar(arq_runner, runner, prop, a.ensaio)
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

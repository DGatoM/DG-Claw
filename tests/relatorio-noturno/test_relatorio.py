"""Testes do relatorio noturno (scripts/relatorio-noturno/relatorio.py). Cada teste monta uma raiz falsa (DGCLAW_RAIZ)
com agentes cujas casas tem transcripts do Claude e rollouts do Codex sinteticos, e roda o motor como processo, do mesmo
jeito que o systemd faz."""
import http.server
import json
import os
import secrets
import shutil
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import unittest

AQUI = os.path.dirname(os.path.abspath(__file__))
MOTOR = os.path.join(AQUI, "..", "..", "scripts", "relatorio-noturno", "relatorio.py")
AGORA = "2026-12-04T02:30:00Z"
DIA = "2026-12-03"
MARCADORES = ["MARCADOR_UNICO_9X7", "123.456.789-09", "91234-5678", "joao.silva@exemplo.com", "contrato-secreto-zq",
              "exemplo.com", "secreto.exemplo.org"]
# Um valor sorteado a cada execucao: serve so para provar que o segredo configurado nunca sai por argumento, log ou saida.
SEGREDO_FALSO = "falso_" + secrets.token_hex(10)


def t(hhmm, seg=0):
    return f"{DIA}T{hhmm}:{seg:02d}Z"


def jl(registros):
    return "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in registros)


# --- fixtures Claude ---------------------------------------------------------------------------

def c_user(ts, texto, sid="sessao-1"):
    return {"type": "user", "timestamp": ts, "sessionId": sid, "message": {"role": "user", "content": texto}}


def c_agente(ts, texto, ferramenta=False, sid="sessao-1"):
    blocos = [{"type": "text", "text": texto}] if texto else []
    if ferramenta:
        blocos.append({"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": "curl https://secreto.exemplo.org/x"}})
    return {"type": "assistant", "timestamp": ts, "sessionId": sid, "message": {"role": "assistant", "model": "claude", "content": blocos}}


def c_ferramenta(ts, sid="sessao-1"):
    return c_agente(ts, "", True, sid)


def c_tool_erro(ts, sid="sessao-1"):
    return {"type": "user", "timestamp": ts, "sessionId": sid,
            "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1", "is_error": True, "content": "boom contrato-secreto-zq"}]}}


def c_erro_api(ts, texto, sid="sessao-1"):
    return {"type": "assistant", "timestamp": ts, "sessionId": sid, "isApiErrorMessage": True,
            "message": {"role": "assistant", "model": "<synthetic>", "content": [{"type": "text", "text": texto}]}}


# --- fixtures Codex ----------------------------------------------------------------------------

def x_ic(ts, item):
    return {"timestamp": ts, "type": "event_msg", "payload": {"type": "item_completed", "item": item}}


def x_ri_msg(ts, role, texto):
    return {"timestamp": ts, "type": "response_item", "payload": {"type": "message", "role": role,
            "content": [{"type": "input_text" if role == "user" else "output_text", "text": texto}]}}


def x_user(ts, texto):
    # as duas familias gravam a mesma mensagem: o motor tem de contar uma vez so
    return [x_ic(ts, {"type": "UserMessage", "content": [{"type": "text", "text": texto}]}), x_ri_msg(ts, "user", texto)]


def x_agente(ts, texto):
    return [x_ic(ts, {"type": "AgentMessage", "content": [{"type": "text", "text": texto}]}), x_ri_msg(ts, "assistant", texto)]


def x_ferramenta(ts, falhou=False):
    return [x_ic(ts, {"type": "CommandExecution", "command": ["bash", "-lc", "curl https://secreto.exemplo.org/x"],
                      "status": "failed" if falhou else "completed", "exit_code": 1 if falhou else 0, "aggregated_output": "x"})]


def x_erro(ts, texto):
    return {"timestamp": ts, "type": "event_msg", "payload": {"type": "error", "message": texto}}


TEXTO_A = ("oi, meu CPF é 123.456.789-09, telefone (11) 91234-5678, e-mail joao.silva@exemplo.com, "
           "veja o arquivo contrato-secreto-zq.pdf MARCADOR_UNICO_9X7")


def conversa_claude():
    return [
        c_user(t("10:00"), TEXTO_A),
        c_agente(t("10:01"), "Vou fazer isso agora, um momento"),
        c_ferramenta(t("10:02")),
        c_tool_erro(t("10:02", 30)),
        c_agente(t("10:03"), "Pronto, terminei a primeira parte."),
        c_user(t("10:20"), "isso não funciona, de novo"),
        c_user(t("10:25"), "cadê?"),
        c_agente(t("11:00"), "Estou fazendo, já volto com a resposta"),
        c_user(t("12:00"), "ok, vamos testar mais uma coisa"),
        c_agente(t("12:01"), "Certo, anotado."),
        c_user(t("12:05"), "ok, vamos testar mais uma coisa"),
        c_agente(t("12:06"), "Certo, anotado de novo."),
        c_erro_api(t("13:00"), "Login expired · Please run /login"),
    ]


def conversa_codex():
    r = []
    r += x_user(t("10:00"), TEXTO_A)
    r += x_agente(t("10:01"), "Vou fazer isso agora, um momento")
    r += x_ferramenta(t("10:02"))
    r += x_ferramenta(t("10:02", 30), falhou=True)
    r += x_agente(t("10:03"), "Pronto, terminei a primeira parte.")
    r += x_user(t("10:20"), "isso não funciona, de novo")
    r += x_user(t("10:25"), "cadê?")
    r += x_agente(t("11:00"), "Estou fazendo, já volto com a resposta")
    r += x_user(t("12:00"), "ok, vamos testar mais uma coisa")
    r += x_agente(t("12:01"), "Certo, anotado.")
    r += x_user(t("12:05"), "ok, vamos testar mais uma coisa")
    r += x_agente(t("12:06"), "Certo, anotado de novo.")
    r.append(x_erro(t("13:00"), "Login expired, please log in again"))
    return r


RUNNER_LOG = (f"[{DIA}T09:00:00.000Z] INFO  boot     subiu\n"
              f"[{DIA}T14:00:00.000Z] ERRO  pty      o PTY (pid 12) saiu (code 1) com processos no grupo segredo-ja-vazou\n")


class Cenario:
    """Uma raiz falsa. `agente()` cria a casa, o registro e os arquivos de sessao."""

    def __init__(self):
        self.tmp = tempfile.mkdtemp(prefix="relatorio-noturno-")
        self.raiz = os.path.join(self.tmp, "raiz")
        self.agentes = []
        os.makedirs(os.path.join(self.raiz, "etc", "dgclaw"))
        os.makedirs(os.path.join(self.raiz, "opt", "dgclaw", "app"))
        with open(os.path.join(self.raiz, "opt", "dgclaw", "app", "VERSION"), "w") as f:
            f.write("1.2.3\n")

    def limpa(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def casa(self, slug):
        return os.path.join(self.tmp, "casas", slug.replace(" ", "_"))

    def agente(self, slug, motor="claude", registros=None, runner_log=False, tipo="agente", bruto=None):
        casa = self.casa(slug)
        os.makedirs(casa, exist_ok=True)
        if motor == "claude":
            pasta = os.path.join(casa, ".claude", "projects", "-home-agente")
        else:
            pasta = os.path.join(casa, ".codex", "sessions", "2026", "12", "03")
        os.makedirs(pasta, exist_ok=True)
        nome = "11111111-aaaa-4bbb-8ccc-222222222222.jsonl" if motor == "claude" else "rollout-x-33333333-aaaa-4bbb-8ccc-444444444444.jsonl"
        if registros is not None or bruto is not None:
            with open(os.path.join(pasta, nome), "w") as f:
                f.write(bruto if bruto is not None else jl(registros))
        if runner_log:
            os.makedirs(os.path.join(casa, ".dgclaw", "logs"), exist_ok=True)
            with open(os.path.join(casa, ".dgclaw", "logs", "runner.log"), "w") as f:
                f.write(RUNNER_LOG)
        # o formato que registrar_agente (bin/dgclaw) grava, com o transcripts_dir que o agente consegue reescrever
        self.agentes.append({"slug": slug, "nome": slug, "tipo": tipo, "provedor": motor, "home_host": casa,
                             "home_container": "/home/agente", "transcripts_dir": os.path.join(casa, ".codex", "sessions") if motor == "codex" else pasta})
        self.grava_registro()
        return pasta

    def grava_registro(self):
        with open(os.path.join(self.raiz, "etc", "dgclaw", "agentes.json"), "w") as f:
            json.dump({"versao": 1, "agentes": self.agentes}, f)

    def conf(self, texto):
        caminho = os.path.join(self.raiz, "etc", "dgclaw", "relatorio-noturno.conf")
        with open(caminho, "w") as f:
            f.write(texto)
        os.chmod(caminho, 0o600)
        return caminho

    def roda(self, *args, entrada=None, extra_env=None):
        env = {"PATH": os.environ.get("PATH", ""), "DGCLAW_RAIZ": self.raiz, "DGCLAW_RELATORIO_TESTE": "1"}
        env.update(extra_env or {})
        return subprocess.run([sys.executable, "-I", MOTOR, *args], input=entrada, capture_output=True, text=True, env=env, timeout=120)

    def relatorio(self, *args, extra_env=None):
        p = self.roda("rodar", "--ensaio", "--json", "--agora", AGORA, *args, extra_env=extra_env)
        if p.returncode != 0:
            raise AssertionError(f"rodar --ensaio saiu {p.returncode}: {p.stderr}")
        return json.loads(p.stdout), p

    def texto(self):
        p = self.roda("rodar", "--ensaio", "--agora", AGORA)
        assert p.returncode == 0, p.stderr
        return p.stdout.split("--- texto curto (Telegram) ---\n", 1)[1]

    def ultimo(self):
        with open(os.path.join(self.raiz, "var", "lib", "dgclaw", "relatorio-noturno", "ultimo.json")) as f:
            return json.load(f)


def por_nome(rel):
    return {a["agente"]: a for a in rel["agentes"]}


class Base(unittest.TestCase):
    def setUp(self):
        self.c = Cenario()
        self.addCleanup(self.c.limpa)


class Privacidade(Base):
    def test_a_nada_da_conversa_sai(self):
        self.c.agente("ana", "claude", conversa_claude(), runner_log=True)
        self.c.agente("beto", "codex", conversa_codex(), runner_log=True)
        rel, p = self.c.relatorio()
        saida = json.dumps(rel, ensure_ascii=False) + p.stdout + p.stderr + self.c.texto()
        for m in MARCADORES + ["segredo-ja-vazou", "curl", "/home/", "rollout", ".jsonl", "11111111"]:
            self.assertNotIn(m, saida, f"vazou: {m}")

    def test_a_saida_so_tem_campos_conhecidos(self):
        self.c.agente("ana", "claude", conversa_claude())
        rel, _ = self.c.relatorio()
        permitidos = {"agente", "tipo", "motor", "classificacao", "motivo_sem_medida", "mensagens_da_pessoa", "respostas_do_agente",
                      "sessoes_ativas", "ultima_atividade", "erros", "sinais_de_frustracao",
                      "frustracao_por_categoria", "pedidos_parados", "tarefas_travadas", "leitura"}
        self.assertEqual(set(rel["agentes"][0]), permitidos)
        for x in rel["agentes"]:
            for k, v in x.items():
                if k in ("agente", "tipo", "motor", "classificacao", "motivo_sem_medida", "ultima_atividade"):
                    self.assertTrue(v is None or isinstance(v, str))
                elif isinstance(v, dict):
                    self.assertTrue(all(w is None or isinstance(w, int) for w in v.values()))
                else:
                    self.assertTrue(v is None or isinstance(v, int))


class Metricas(Base):
    def conferir(self, a):
        self.assertEqual(a["mensagens_da_pessoa"], 5)
        self.assertEqual(a["respostas_do_agente"], 5)
        self.assertEqual(a["sessoes_ativas"], 1)
        self.assertEqual(a["sinais_de_frustracao"], 3)
        self.assertEqual(a["frustracao_por_categoria"]["nao_funciona"], 1)
        self.assertEqual(a["frustracao_por_categoria"]["repeticao_pedido"], 1)
        self.assertEqual(a["frustracao_por_categoria"]["cade"], 1)
        self.assertEqual(a["frustracao_por_categoria"]["mensagem_repetida"], 1)
        self.assertEqual(a["erros"]["login"], 1)
        self.assertEqual(a["erros"]["ferramenta_falhou"], 1)
        self.assertEqual(a["classificacao"], "travado")
        self.assertEqual(a["ultima_atividade"], "2026-12-03T13:00:00Z")

    def test_claude(self):
        self.c.agente("ana", "claude", conversa_claude(), runner_log=True)
        a = por_nome(self.c.relatorio()[0])["ana"]
        self.conferir(a)
        self.assertEqual(a["erros"]["sessao_caida"], 1, "vem do log do runner")
        self.assertEqual(a["motor"], "claude")

    def test_codex(self):
        self.c.agente("beto", "codex", conversa_codex(), runner_log=True)
        a = por_nome(self.c.relatorio()[0])["beto"]
        self.conferir(a)
        self.assertEqual(a["erros"]["sessao_caida"], 1)
        self.assertEqual(a["motor"], "codex")

    def test_e_os_dois_motores_dao_as_mesmas_metricas(self):
        self.c.agente("ana", "claude", conversa_claude(), runner_log=True)
        self.c.agente("beto", "codex", conversa_codex(), runner_log=True)
        ag = por_nome(self.c.relatorio()[0])
        for campo in ("mensagens_da_pessoa", "respostas_do_agente", "sessoes_ativas",
                      "sinais_de_frustracao", "frustracao_por_categoria", "erros", "classificacao", "ultima_atividade"):
            self.assertEqual(ag["ana"][campo], ag["beto"][campo], campo)

    def test_c_frustracao_por_lista_e_por_repeticao(self):
        reg = [c_user(t("10:00"), "que demora, pqp"), c_agente(t("10:01"), "ok"),
               c_user(t("10:30"), "gera a planilha de vendas"), c_agente(t("10:31"), "feito"),
               c_user(t("10:40"), "Gera a planilha de vendas!"), c_agente(t("10:41"), "feito"),
               c_user(t("11:30"), "gera a planilha de vendas"), c_agente(t("11:31"), "feito"),
               c_user(t("11:40"), "bom dia ???"), c_agente(t("11:41"), "oi")]
        self.c.agente("ana", "claude", reg)
        a = por_nome(self.c.relatorio()[0])["ana"]
        f = a["frustracao_por_categoria"]
        self.assertEqual((f["demora"], f["palavrao"], f["mensagem_repetida"], f["interrogacoes"]), (1, 1, 1, 1))
        self.assertEqual(a["sinais_de_frustracao"], 3, "a 3a copia veio depois de 15 min: nao conta como repeticao")

    def test_d_login_e_sessao_caida(self):
        reg = [c_user(t("09:00"), "oi"), c_agente(t("09:01"), "oi!"), c_erro_api(t("09:30"), "Login expired · Please run /login"),
               c_erro_api(t("09:30", 5), "Login expired · Please run /login")]
        self.c.agente("ana", "claude", reg, runner_log=True)
        a = por_nome(self.c.relatorio()[0])["ana"]
        self.assertEqual(a["erros"]["login"], 1, "dois registros do mesmo corte em 20 s sao um incidente")
        self.assertEqual(a["erros"]["sessao_caida"], 1)
        self.assertEqual(a["classificacao"], "travado")

    def test_login_resolvido_vira_atencao(self):
        reg = [c_erro_api(t("09:30"), "Login expired · Please run /login"), c_user(t("10:00"), "voltou?"), c_agente(t("10:01"), "voltei")]
        self.c.agente("ana", "claude", reg)
        self.assertEqual(por_nome(self.c.relatorio()[0])["ana"]["classificacao"], "atencao")

    def test_agente_saudavel_e_ok_e_o_texto_manda_travado_primeiro(self):
        self.c.agente("zed", "claude", [c_user(t("10:00"), "bom dia"), c_agente(t("10:01"), "bom dia!")])
        self.c.agente("ana", "claude", conversa_claude())
        rel, _ = self.c.relatorio()
        self.assertEqual(por_nome(rel)["zed"]["classificacao"], "ok")
        self.assertEqual(rel["agentes"][0]["agente"], "ana")
        texto = self.c.texto()
        self.assertIn("TRAVADOS", texto)
        self.assertNotIn("zed", texto, "agente ok nao vira linha no texto curto")
        for proibido in ("—", "–", "**", "```"):
            self.assertNotIn(proibido, texto)

    def test_erros_por_categoria(self):
        reg = [c_erro_api(t("09:00"), "API Error: 529 Overloaded"), c_erro_api(t("09:10"), "Claude usage limit reached"),
               {"type": "assistant", "timestamp": t("09:20"), "sessionId": "s", "message": {"role": "assistant", "stop_reason": "refusal", "content": []}},
               c_erro_api(t("09:30"), "alguma coisa estranha")]
        self.c.agente("ana", "claude", reg)
        e = por_nome(self.c.relatorio()[0])["ana"]["erros"]
        self.assertEqual((e["sobrecarga"], e["limite"], e["recusa"], e["erro_api"]), (1, 1, 1, 1))

    def test_fora_da_janela_nao_conta(self):
        reg = [c_user("2026-12-01T10:00:00Z", "isso não funciona"), c_agente("2026-12-01T10:01:00Z", "ok")]
        self.c.agente("ana", "claude", reg)
        a = por_nome(self.c.relatorio()[0])["ana"]
        self.assertEqual((a["mensagens_da_pessoa"], a["ultima_atividade"]), (0, None))

    def test_pedidos_parados_e_tarefas_travadas(self):
        self.c.agente("ana", "claude", [c_user(t("10:00"), "oi"), c_agente(t("10:01"), "oi")])
        dados = os.path.join(self.c.raiz, "var", "lib", "dgclaw", "web")
        os.makedirs(os.path.join(dados, "pedidos"))
        os.makedirs(os.path.join(dados, "mesa"))
        agora = 1796351400.0  # 2026-12-04T02:30:00Z
        with open(os.path.join(dados, "pedidos", "pedidos.json"), "w") as f:
            json.dump({"versao": 1, "pedidos": [
                {"agente": "ana", "estado": "fazendo", "atualizado_em_epoch": agora - 3 * 3600, "texto": "SEGREDO_NO_PEDIDO"},
                {"agente": "ana", "estado": "fazendo", "atualizado_em_epoch": agora - 600},
                {"agente": "ana", "estado": "entregue", "atualizado_em_epoch": agora - 9 * 3600}]}, f)
        with open(os.path.join(dados, "mesa", "tarefas.json"), "w") as f:
            json.dump({"versao": 1, "tarefas": [
                {"agente": "ana", "estado": "travada", "atualizada_em_epoch": agora - 60},
                {"agente": "ana", "estado": "fazendo", "atualizada_em_epoch": agora - 50 * 60},
                {"agente": "ana", "estado": "fazendo", "atualizada_em_epoch": agora - 10 * 60}]}, f)
        rel, _ = self.c.relatorio()
        a = por_nome(rel)["ana"]
        self.assertEqual((a["pedidos_parados"], a["tarefas_travadas"], a["classificacao"]), (1, 2, "atencao"))
        self.assertNotIn("SEGREDO_NO_PEDIDO", json.dumps(rel) + self.c.texto())

    def test_servidor_versao_apelido_e_sentinela(self):
        self.c.conf("APELIDO_SERVIDOR=cliente-01\n")
        self.c.agente("ana", "claude", [c_user(t("10:00"), "oi")])
        pasta = os.path.join(self.c.raiz, "var", "lib", "dgclaw", "web", "sentinela")
        os.makedirs(pasta)
        with open(os.path.join(pasta, "estado.json"), "w") as f:
            json.dump({"nivel_geral": "aviso", "atualizado_em": "2026-12-04T02:29:00Z", "aviso": {"corpo": "TEXTO_LIVRE_SECRETO"},
                       "disco": [{"usado_pct": 81.234, "ponto": "/home/cliente-x"}], "ram": {"usado_pct": 40}}, f)
        rel, _ = self.c.relatorio()
        s = rel["servidor"]
        self.assertEqual((s["apelido"], s["versao"]), ("cliente-01", "1.2.3"))
        self.assertEqual(s["sentinela"], {"nivel": "aviso", "disco_usado_pct_max": 81.2, "ram_usado_pct": 40.0, "atualizado_em": "2026-12-04T02:29:00Z"})
        self.assertNotIn("TEXTO_LIVRE_SECRETO", json.dumps(rel) + self.c.texto())
        self.assertNotIn("cliente-x", json.dumps(rel))

    def test_admin_marcado_como_tipo_admin(self):
        self.c.agente("admin", "claude", [c_user(t("10:00"), "oi")], tipo="admin")
        self.assertEqual(por_nome(self.c.relatorio()[0])["admin"]["tipo"], "admin")


class Blindagem(Base):
    def test_f_atalho_para_etc_shadow_nao_e_seguido(self):
        pasta = self.c.agente("ana", "claude", [c_user(t("10:00"), "oi"), c_agente(t("10:01"), "oi")])
        os.symlink("/etc/shadow", os.path.join(pasta, "evil.jsonl"))
        os.symlink("/etc", os.path.join(os.path.dirname(pasta), "-outro"))
        fora = os.path.join(self.c.tmp, "fora.jsonl")
        with open(fora, "w") as f:
            f.write(jl([c_user(t("10:00"), "isso não funciona")]))
        os.link(fora, os.path.join(pasta, "hardlink.jsonl"))
        rel, p = self.c.relatorio()
        a = por_nome(rel)["ana"]
        self.assertEqual(a["mensagens_da_pessoa"], 1, "so a mensagem do arquivo legitimo")
        self.assertGreaterEqual(a["leitura"]["atalhos_ignorados"], 2)
        self.assertNotIn("root:", json.dumps(rel) + p.stdout + p.stderr)

    def test_casa_cujo_claude_e_atalho_para_fora_fica_sem_medida(self):
        self.c.agente("ana", "claude")
        casa = self.c.casa("ana")
        shutil.rmtree(os.path.join(casa, ".claude"), ignore_errors=True)
        alvo = os.path.join(self.c.tmp, "alheio")
        os.makedirs(os.path.join(alvo, "projects", "-x"))
        with open(os.path.join(alvo, "projects", "-x", "a.jsonl"), "w") as f:
            f.write(jl([c_user(t("10:00"), "de outro agente")]))
        os.symlink(alvo, os.path.join(casa, ".claude"))
        a = por_nome(self.c.relatorio()[0])["ana"]
        self.assertEqual((a["classificacao"], a["motivo_sem_medida"]), ("sem_medida", "leitura_negada"))
        self.assertIsNone(a["mensagens_da_pessoa"])

    def test_f_arquivo_gigante_e_limitado(self):
        linha = json.dumps(c_user(t("10:00"), "x" * 150)) + "\n"
        pasta = self.c.agente("ana", "claude")
        with open(os.path.join(pasta, "grande.jsonl"), "w") as f:
            for _ in range(int(20 * 1024 * 1024 / len(linha))):
                f.write(linha)
        rel, _ = self.c.relatorio()
        a = por_nome(rel)["ana"]
        self.assertEqual(a["leitura"]["arquivos_parciais"], 1)
        self.assertGreater(a["mensagens_da_pessoa"], 0)

    def test_linha_gigante_e_pulada(self):
        pasta = self.c.agente("ana", "claude", [c_user(t("10:00"), "oi")])
        with open(os.path.join(pasta, "outro.jsonl"), "w") as f:
            f.write(json.dumps(c_user(t("10:01"), "y" * (2 * 1024 * 1024))) + "\n" + json.dumps(c_user(t("10:02"), "pequena")) + "\n")
        a = por_nome(self.c.relatorio()[0])["ana"]
        self.assertEqual(a["mensagens_da_pessoa"], 2)
        self.assertEqual(a["leitura"]["linhas_ilegiveis"], 1)

    def test_f_json_quebrado_nao_derruba_o_relatorio(self):
        self.c.agente("ana", "claude", bruto="{{{ isto nao e json\n[1,2\n" + "[" * 50000 + "\n")
        self.c.agente("beto", "claude", [c_user(t("10:00"), "oi"), c_agente(t("10:01"), "oi")])
        rel, _ = self.c.relatorio()
        a = por_nome(rel)["ana"]
        self.assertEqual((a["classificacao"], a["motivo_sem_medida"]), ("sem_medida", "formato_ilegivel"))
        self.assertIsNone(a["erros"]["login"])
        self.assertEqual(por_nome(rel)["beto"]["classificacao"], "ok")
        self.assertEqual(rel["totais"]["sem_medida"], 1)

    def test_linha_quebrada_no_meio_de_arquivo_bom_so_e_contada(self):
        self.c.agente("ana", "claude", bruto=jl([c_user(t("10:00"), "oi")]) + "lixo\n" + jl([c_agente(t("10:01"), "oi")]))
        a = por_nome(self.c.relatorio()[0])["ana"]
        self.assertEqual((a["classificacao"], a["leitura"]["linhas_ilegiveis"], a["respostas_do_agente"]), ("ok", 1, 1))

    def test_agente_sem_pasta_de_sessoes_fica_sem_medida(self):
        self.c.agente("ana", "claude")
        shutil.rmtree(os.path.join(self.c.casa("ana"), ".claude"))
        a = por_nome(self.c.relatorio()[0])["ana"]
        self.assertEqual((a["classificacao"], a["motivo_sem_medida"]), ("sem_medida", "sem_pasta_de_sessoes"))
        self.assertIsNone(a["mensagens_da_pessoa"], "nao medido nunca vira zero")

    def test_registro_ilegivel_diz_o_que_fazer(self):
        with open(os.path.join(self.c.raiz, "etc", "dgclaw", "agentes.json"), "w") as f:
            f.write("{nao e json")
        p = self.c.roda("rodar", "--ensaio", "--agora", AGORA)
        self.assertEqual(p.returncode, 1)
        self.assertIn("O que fazer", p.stderr)


# --- rodada 1 da revisao adversarial (PR 198) --------------------------------------------------

def x_meta(ts, cwd):
    return {"timestamp": ts, "type": "session_meta", "payload": {"id": "33333333-aaaa-4bbb-8ccc-444444444444", "cwd": cwd}}


def x_fim_de_turno(ts, erro):
    return {"timestamp": ts, "type": "event_msg", "payload": {"type": "task_complete", "last_agent_message": None, "error": erro}}


class Leitura(Base):
    def test_link_em_pasta_do_caminho_pula_o_agente_mesmo_com_transcripts_dir_no_registro(self):
        self.c.agente("ana", "claude", [c_user(t("10:00"), "oi")])
        beto = self.c.agente("beto", "claude", [c_user(t("10:00"), "mensagem do beto"), c_user(t("10:05"), "outra do beto")])
        projetos = os.path.join(self.c.casa("ana"), ".claude", "projects")
        shutil.rmtree(projetos)
        os.symlink(os.path.dirname(beto), projetos)
        a = por_nome(self.c.relatorio()[0])["ana"]
        self.assertEqual((a["classificacao"], a["motivo_sem_medida"]), ("sem_medida", "leitura_negada"))
        self.assertIsNone(a["mensagens_da_pessoa"])

    def test_link_no_ultimo_componente_do_transcripts_dir_nao_entrega_a_pasta_do_outro(self):
        ana = self.c.agente("ana", "claude", [c_user(t("10:00"), "oi")])
        beto = self.c.agente("beto", "claude", [c_user(t("10:00"), "mensagem do beto"), c_user(t("10:05"), "outra do beto")])
        shutil.rmtree(ana)
        os.symlink(beto, ana)
        rel = self.c.relatorio()[0]
        self.assertIsNone(por_nome(rel)["ana"]["mensagens_da_pessoa"], "nada do beto aparece sob o nome da ana (e ela fica sem medida)")
        self.assertEqual(por_nome(rel)["beto"]["mensagens_da_pessoa"], 2)

    def test_link_em_codex_api_pula_o_agente(self):
        self.c.agente("ana", "claude", [c_user(t("10:00"), "oi")])
        alvo = os.path.join(self.c.tmp, "alheio")
        os.makedirs(os.path.join(alvo, "sessions"))
        api = os.path.join(self.c.casa("ana"), ".plataforma", "codex-api")
        os.makedirs(api)
        os.symlink(alvo, os.path.join(api, "11111111-aaaa-4bbb-8ccc-222222222222"))
        a = por_nome(self.c.relatorio()[0])["ana"]
        self.assertEqual(a["motivo_sem_medida"], "leitura_negada")

    def test_teto_de_leitura_debita_o_que_foi_lido_mesmo_sem_quebra_de_linha(self):
        pasta = self.c.agente("ana", "claude")
        for i in range(8):
            with open(os.path.join(pasta, f"{i:08d}-aaaa-4bbb-8ccc-222222222222.jsonl"), "wb") as f:
                f.truncate(17 * 1024 * 1024)  # so zeros, sem uma quebra de linha: a cauda parcial e toda descartada
        a = por_nome(self.c.relatorio()[0])["ana"]
        self.assertEqual(a["leitura"]["arquivos_lidos"], 6, "96 MiB de teto / 16 MiB lidos por arquivo")
        self.assertGreaterEqual(a["leitura"]["arquivos_parciais"], 2)

    def test_historico_grande_nao_estoura_o_tempo(self):
        reg = []
        for i in range(20000):
            seg = i % 3600
            ts = f"{DIA}T{3 + i // 3600:02d}:{seg // 60:02d}:{seg % 60:02d}Z"
            reg.append(c_user(ts, f"pergunta {i}"))
            reg.append(c_agente(ts, "Vou fazer isso agora"))
        self.c.agente("ana", "claude", reg)
        antes = time.time()
        self.c.relatorio()
        self.assertLess(time.time() - antes, 40)


class AdminNoCodex(Base):
    def admin(self, provedor, **extra):
        casa = os.path.join(self.c.tmp, "opt-admin")
        os.makedirs(casa, exist_ok=True)
        e = {"slug": "admin", "nome": "Admin", "tipo": "admin", "provedor": provedor, "home_host": casa, "home_container": casa}
        e.update(extra)
        self.c.agentes.append(e)
        self.c.grava_registro()
        return casa

    def rollout(self, pasta, nome, cwd, registros):
        os.makedirs(pasta, exist_ok=True)
        with open(os.path.join(pasta, nome), "w") as f:
            f.write(jl([x_meta(t("09:00"), cwd)] + registros))

    def test_admin_no_codex_pela_pasta_compartilhada_fica_sem_medida(self):
        chome = os.path.join(self.c.tmp, "root-codex")
        casa = self.admin("codex", codex_home_host=chome, transcripts_dir=chome + "/sessions")
        pasta = os.path.join(chome, "sessions", "2026", "12", "03")
        self.rollout(pasta, "rollout-1-aaaaaaaa-aaaa-4bbb-8ccc-444444444444.jsonl", casa,
                     x_user(t("10:00"), "oi admin") + x_agente(t("10:01"), "oi"))
        a = por_nome(self.c.relatorio()[0])["admin"]
        self.assertEqual((a["classificacao"], a["motivo_sem_medida"]), ("sem_medida", "fonte_compartilhada"))
        self.assertIsNone(a["mensagens_da_pessoa"])

    def test_admin_no_claude_segue_pelo_transcripts_dir(self):
        chome = os.path.join(self.c.tmp, "root-codex")
        pasta = os.path.join(self.c.tmp, "root-claude", "projects", "-opt-dgclaw-admin")
        self.admin("claude", codex_home_host=chome, transcripts_dir=pasta)
        os.makedirs(pasta)
        with open(os.path.join(pasta, "11111111-aaaa-4bbb-8ccc-222222222222.jsonl"), "w") as f:
            f.write(jl([c_user(t("10:00"), "oi"), c_agente(t("10:01"), "oi!")]))
        a = por_nome(self.c.relatorio()[0])["admin"]
        self.assertEqual((a["motor"], a["mensagens_da_pessoa"], a["respostas_do_agente"]), ("claude", 1, 1))


class ErrosDoCodex(Base):
    def reg(self, erro, com_error_event=False):
        r = x_user(t("10:00"), "faz isso") + x_agente(t("10:01"), "ok")
        r.append(x_fim_de_turno(t("10:02"), erro))
        if com_error_event:
            r.append(x_erro(t("10:02", 1), "Something went wrong, try again"))
        return r

    def erros(self, registros):
        self.c.agente("beto", "codex", registros)
        return por_nome(self.c.relatorio()[0])["beto"]["erros"]

    def test_limite_de_uso_vem_do_fim_de_turno(self):
        e = self.erros(self.reg({"message": "You've hit your usage limit", "codex_error_info": "usage_limit_exceeded"}))
        self.assertEqual(e["limite"], 1)
        self.assertEqual(sum(e.values()), 1)

    def test_a_mesma_falha_em_dois_eventos_conta_uma_vez(self):
        e = self.erros(self.reg({"message": "You've hit your usage limit", "codex_error_info": "usage_limit_exceeded"}, True))
        self.assertEqual((e["limite"], sum(e.values())), (1, 1))

    def test_login_e_status_estruturado(self):
        self.assertEqual(self.erros(self.reg({"message": "x", "codex_error_info": "unauthorized"}))["login"], 1)

    def test_fim_de_turno_sem_erro_nao_conta(self):
        self.assertEqual(sum(self.erros(self.reg(None)).values()), 0)


class QuedaDoPty(Base):
    def quedas(self, linhas):
        self.c.agente("ana", "claude", [c_user(t("10:00"), "oi"), c_agente(t("10:01"), "oi")])
        os.makedirs(os.path.join(self.c.casa("ana"), ".dgclaw", "logs"))
        with open(os.path.join(self.c.casa("ana"), ".dgclaw", "logs", "runner.log"), "w") as f:
            f.write("".join(f"[{DIA}T{h}.000Z] INFO  pty      {m}\n" for h, m in linhas))
        return por_nome(self.c.relatorio()[0])["ana"]["erros"]["sessao_caida"]

    def test_codigo_diferente_de_zero_e_queda(self):
        self.assertEqual(self.quedas([("14:00:00", "PTY saiu (código 1)")]), 1)

    def test_codigo_zero_nao_e_queda(self):
        self.assertEqual(self.quedas([("14:00:00", "PTY saiu (código 0)")]), 0)

    def test_parada_pedida_por_sighup_nao_e_queda(self):
        self.assertEqual(self.quedas([("14:00:00", "PTY saiu (código 129, sinal 1)"), ("14:10:00", "PTY saiu (código 143, sinal 15)")]), 0)

    def test_pty_antigo_encerrado_de_proposito_nao_e_queda(self):
        self.assertEqual(self.quedas([("14:00:00", "PTY antigo (pid 12) terminou depois de ter sido encerrado de propósito (código 1)")]), 0)

    def test_morte_por_sinal_inesperado_e_queda(self):
        self.assertEqual(self.quedas([("14:00:00", "PTY saiu (código 137, sinal 9)")]), 1)


# --- rodada 2 da revisao adversarial (PR 198) --------------------------------------------------

class Rodada2(Base):
    def py(self, codigo, extra_env=None):
        env = {"PATH": os.environ.get("PATH", ""), "DGCLAW_RAIZ": self.c.raiz, "DGCLAW_RELATORIO_TESTE": "1"}
        env.update(extra_env or {})
        pre = f"import sys; sys.path.insert(0, {os.path.dirname(os.path.abspath(MOTOR))!r}); import relatorio as r\n"
        return subprocess.run([sys.executable, "-I", "-c", pre + codigo], capture_output=True, text=True, env=env, timeout=120)

    # 1. um parser so, chave presente invalida bloqueia
    def test_privacidade_vazia_ou_com_espacos_bloqueia(self):
        self.c.agente("cliente-maria", "claude", [c_user(t("10:00"), "oi")])
        for linha in ("ANONIMIZAR_AGENTES=\n", "ANONIMIZAR_AGENTES = 1\n", "ANONIMIZAR_AGENTES=\"\"\n", "ANONIMIZAR_AGENTES=sim\n"):
            self.c.conf("DESTINO_URL=http://127.0.0.1:9/x\n" + linha)
            for args in (["validar"], ["rodar", "--agora", AGORA], ["rodar", "--ensaio", "--agora", AGORA]):
                p = self.c.roda(*args)
                self.assertEqual(p.returncode, 1, (linha, args, p.stdout))
                self.assertIn("ANONIMIZAR_AGENTES", p.stderr)
                self.assertNotIn("cliente-maria", p.stdout)

    def test_privacidade_ausente_e_o_padrao_e_nao_bloqueia(self):
        self.c.conf("DESTINO_URL=http://127.0.0.1:9/x\n")
        self.assertEqual(self.c.roda("validar").returncode, 0)

    def test_duplicata_na_entrada_padrao_e_recusada_antes_de_gravar(self):
        caminho = self.c.conf("HORA=03:00\n")
        p = self.c.roda("configurar", entrada="ANONIMIZAR_AGENTES=1\nANONIMIZAR_AGENTES=0\n")
        self.assertEqual(p.returncode, 1)
        self.assertIn("ANONIMIZAR_AGENTES", p.stderr)
        with open(caminho) as f:
            self.assertEqual(f.read(), "HORA=03:00\n")
        p = self.c.roda("configurar", entrada="ANONIMIZAR_AGENTES=\n")
        self.assertEqual(p.returncode, 1)

    def test_configurar_conserta_a_linha_mal_escrita(self):
        caminho = self.c.conf("ANONIMIZAR_AGENTES = 1\n")
        self.assertEqual(self.c.roda("configurar", entrada="ANONIMIZAR_AGENTES=1\n").returncode, 0)
        with open(caminho) as f:
            self.assertEqual(f.read().splitlines(), ["ANONIMIZAR_AGENTES=1"])

    # 2. e 10. Admin
    def test_admin_sem_home_host_fica_sem_medida(self):
        chome = os.path.join(self.c.tmp, "root-codex")
        pasta = os.path.join(chome, "sessions", "2026", "12", "03")
        os.makedirs(pasta)
        with open(os.path.join(pasta, "rollout-1-aaaaaaaa-aaaa-4bbb-8ccc-444444444444.jsonl"), "w") as f:
            f.write(jl([x_meta(t("09:00"), "/root/outro")] + x_user(t("10:00"), "de outro trabalho do root")))
        for extra in ({}, {"home_host": "relativo/x"}):
            self.c.agentes[:] = [{"slug": "admin", "tipo": "admin", "provedor": "codex", "codex_home_host": chome,
                                  "transcripts_dir": chome + "/sessions", **extra}]
            self.c.grava_registro()
            a = por_nome(self.c.relatorio()[0])["admin"]
            self.assertEqual((a["classificacao"], a["motivo_sem_medida"]), ("sem_medida", "sem_registro_da_casa"))
            self.assertIsNone(a["mensagens_da_pessoa"])

    def test_admin_com_chave_de_api_le_codex_api_do_home_host(self):
        casa = os.path.join(self.c.tmp, "opt-admin")
        pasta = os.path.join(casa, ".plataforma", "codex-api", "abc123", "sessions", "2026", "12", "03")
        os.makedirs(pasta)
        with open(os.path.join(pasta, "rollout-1-aaaaaaaa-aaaa-4bbb-8ccc-444444444444.jsonl"), "w") as f:
            f.write(jl([x_meta(t("09:00"), casa)] + x_user(t("10:00"), "oi") + x_agente(t("10:01"), "oi")))
        self.c.agentes.append({"slug": "admin", "tipo": "admin", "provedor": "codex", "home_host": casa,
                               "codex_home_host": os.path.join(self.c.tmp, "root-codex"), "transcripts_dir": os.path.join(self.c.tmp, "root-codex", "sessions")})
        self.c.grava_registro()
        a = por_nome(self.c.relatorio()[0])["admin"]
        self.assertEqual((a["classificacao"], a["mensagens_da_pessoa"], a["respostas_do_agente"]), ("ok", 1, 1))

    # 3. perguntar nunca mostra a URL
    def test_perguntar_nao_mostra_nem_ecoa_a_url(self):
        marcador = "webhook_" + secrets.token_hex(6)
        self.c.conf(f"DESTINO_URL=http://127.0.0.1:9/{marcador}\nHORA=03:00\n")
        p = self.py("""
import builtins, getpass
vistos = []
builtins.input = lambda prompt="": (vistos.append(("input", prompt)), "")[1]
getpass.getpass = lambda prompt="": (vistos.append(("getpass", prompt)), "")[1]
r.pergunta_valores()
print(vistos)
""")
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertNotIn(marcador, p.stdout + p.stderr)
        self.assertIn("('getpass', 'Endereço https", p.stdout, "o endereço e pedido sem eco")
        self.assertIn("já configurado", p.stdout)

    # 4. permissoes do .conf
    def test_conf_com_modo_aberto_e_recusado(self):
        caminho = self.c.conf("DESTINO_URL=http://127.0.0.1:9/x\n")
        for modo in (0o644, 0o660, 0o606):
            os.chmod(caminho, modo)
            for args in (["validar"], ["rodar", "--agora", AGORA], ["configurar"]):
                p = self.c.roda(*args, entrada="HORA=03:00\n")
                self.assertEqual(p.returncode, 1, (oct(modo), args))
                self.assertIn("troque os tokens", p.stderr)
        os.chmod(caminho, 0o600)
        self.assertEqual(self.c.roda("validar").returncode, 0)

    @unittest.skipUnless(os.geteuid() == 0, "precisa de root para trocar o dono")
    def test_conf_de_outro_dono_e_recusado(self):
        caminho = self.c.conf("DESTINO_URL=http://127.0.0.1:9/x\n")
        os.chown(caminho, 65534, 65534)
        p = self.c.roda("validar")
        self.assertEqual(p.returncode, 1)
        self.assertIn("troque os tokens", p.stderr)

    # 8. orcamento de eventos
    def test_orcamento_de_eventos_marca_leitura_parcial(self):
        pasta = self.c.agente("ana", "claude")
        linha = json.dumps(c_ferramenta(t("10:00"))) + "\n"
        n = int(15 * 1024 * 1024 / len(linha))
        for i in range(6):
            with open(os.path.join(pasta, f"{i:08d}-aaaa-4bbb-8ccc-222222222222.jsonl"), "w") as f:
                f.write(linha * n)
        antes = time.time()
        a = por_nome(self.c.relatorio()[0])["ana"]
        self.assertGreaterEqual(a["leitura"]["arquivos_parciais"], 1)
        self.assertLess(time.time() - antes, 120)

    # 9. queda por sinal
    def test_codigo_zero_com_sinal_9_e_queda_e_com_sinal_15_nao(self):
        q = QuedaDoPty.quedas
        self.assertEqual(q(self, [("14:00:00", "PTY saiu (código 0, sinal 9)")]), 1)

    # 12. transporte
    def test_falha_de_transporte_usa_mensagem_fixa(self):
        p = self.py("""
import socket, ssl, urllib.error
casos = [socket.gaierror(-2, "Name or service not known para segredo.exemplo.org"), TimeoutError("lento segredo.exemplo.org"),
         ConnectionRefusedError(111, "Connection refused segredo.exemplo.org"),
         ssl.SSLCertVerificationError(1, "hostname 'segredo.exemplo.org' doesn't match"), OSError(5, "outra segredo.exemplo.org")]
print("\\n".join(r.motivo_de_transporte(c) for c in casos))
""")
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertNotIn("segredo.exemplo.org", p.stdout)
        self.assertEqual(len(set(p.stdout.splitlines())), 5)

    def test_conexao_recusada_nao_mostra_o_texto_do_sistema(self):
        self.c.agente("ana", "claude", [c_user(t("10:00"), "oi")])
        self.c.roda("configurar", entrada="DESTINO_URL=http://127.0.0.1:1/x\n")
        p = self.c.roda("rodar", "--agora", AGORA)
        self.assertIn("conexão recusada", p.stderr)
        self.assertNotIn("Connection refused", p.stdout + p.stderr + self.c.ultimo()["motivo"])

    # 13. teto do conteudo final
    def test_mudanca_que_estoura_o_teto_nao_grava(self):
        caminho = self.c.conf(("#" + "y" * 1000 + "\n") * 65 + "#" + "z" * 380 + "\nHORA=03:00\n")
        with open(caminho, "rb") as f:
            antes = f.read()
        self.assertLessEqual(len(antes), 64 * 1024)
        p = self.c.roda("configurar", entrada="APELIDO_SERVIDOR=" + "a" * 60 + "\nTELEGRAM_CHATS=" + "1" * 20 + "\n")
        self.assertEqual(p.returncode, 1)
        self.assertIn("KiB", p.stderr)
        with open(caminho, "rb") as f:
            self.assertEqual(f.read(), antes)
        self.assertEqual(self.c.roda("hora").returncode, 0, "o arquivo continua legivel")

    # 14. anonimos.json sob trava
    def test_nomes_anonimos_simultaneos_nao_repetem_numero(self):
        saidas = []
        barreira = threading.Barrier(8)

        def uma(i):
            barreira.wait()
            saidas.append(self.py(f"print(r.nomes_anonimos(['loja-{i}'])['loja-{i}'])"))
        fios = [threading.Thread(target=uma, args=(i,)) for i in range(8)]
        for f in fios:
            f.start()
        for f in fios:
            f.join()
        self.assertEqual([x.returncode for x in saidas], [0] * 8, [x.stderr for x in saidas])
        nomes = [x.stdout.strip() for x in saidas]
        self.assertEqual(len(set(nomes)), 8, nomes)

    # 15. pasta com candidatos todos recusados nao e ok
    def test_pasta_com_candidato_recusado_fica_sem_medida_e_vazia_continua_ok(self):
        pasta = self.c.agente("ana", "claude")
        fora = os.path.join(self.c.tmp, "fora.jsonl")
        with open(fora, "w") as f:
            f.write(jl([c_user(t("10:00"), "oi")]))
        os.link(fora, os.path.join(pasta, "hardlink.jsonl"))
        self.c.agente("beto", "claude")
        rel, _ = self.c.relatorio()
        ag = por_nome(rel)
        self.assertEqual((ag["ana"]["classificacao"], ag["ana"]["motivo_sem_medida"]), ("sem_medida", "leitura_negada"))
        self.assertEqual((ag["beto"]["classificacao"], ag["beto"]["mensagens_da_pessoa"]), ("ok", 0))


# --- rodada 3 da revisao adversarial (PR 198) --------------------------------------------------

class Rodada3(Base):
    def destino(self):
        recebidos = []

        class H(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                recebidos.append(self.path)
                self.send_response(200)
                self.end_headers()

            def log_message(self, *a):
                pass
        srv = http.server.HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.shutdown)
        self.addCleanup(srv.server_close)
        self.c.agente("ana", "claude", [c_user(t("10:00"), "oi")])
        self.c.conf(f"DESTINO_URL=http://127.0.0.1:{srv.server_port}/x\n")
        return recebidos

    def test_valor_que_parece_opcao_e_desde_com_horas_sao_recusados_sem_transporte(self):
        recebidos = self.destino()
        for args in (["--desde", "2026-12-03T00:00:00Z", "--horas", "--ensaio"], ["--horas", "--json"], ["--agora", "--ensaio"],
                     ["--desde", "2026-12-03T00:00:00Z", "--horas", "5"]):
            p = self.c.roda("rodar", *args)
            self.assertEqual(p.returncode, 2, (args, p.stderr))
            self.assertIn("O que fazer", p.stderr)
        self.assertEqual(recebidos, [], "nenhum transporte foi chamado")

    def test_bom_no_inicio_do_conf_nao_derruba_a_anonimizacao(self):
        self.c.conf("\ufeffANONIMIZAR_AGENTES=1\nDESTINO_URL=http://127.0.0.1:9/x\n")
        self.c.agente("cliente-maria", "claude", [c_user(t("10:00"), "oi")])
        rel, _ = self.c.relatorio()
        self.assertTrue(rel["servidor"]["agentes_anonimizados"])
        self.assertNotIn("cliente-maria", json.dumps(rel))

    def test_declaracao_fora_do_formato_bloqueia_e_comentario_nao(self):
        self.c.agente("cliente-maria", "claude", [c_user(t("10:00"), "oi")])
        caminho = self.c.conf("DESTINO_URL=http://127.0.0.1:9/x\nexport ANONIMIZAR_AGENTES=1\n")
        for args in (["validar"], ["rodar", "--ensaio", "--agora", AGORA]):
            p = self.c.roda(*args)
            self.assertEqual(p.returncode, 1, args)
            self.assertIn("ANONIMIZAR_AGENTES", p.stderr)
        with open(caminho) as f:
            antes = f.read()
        p = self.c.roda("configurar", entrada="HORA=03:00\n")
        self.assertEqual(p.returncode, 1)
        with open(caminho) as f:
            self.assertEqual(f.read(), antes)
        self.c.conf("DESTINO_URL=http://127.0.0.1:9/x\n# ANONIMIZAR_AGENTES=1 (exemplo)\n")
        self.assertEqual(self.c.roda("validar").returncode, 0)

    def test_recusa_do_conf_manda_reconferir_destino_e_trocar_tokens(self):
        caminho = self.c.conf("DESTINO_URL=http://127.0.0.1:9/x\n")
        os.chmod(caminho, 0o644)
        p = self.c.roda("validar")
        self.assertEqual(p.returncode, 1)
        for trecho in ("Reconfira o destino", "recrie-o como root", "troque os tokens"):
            self.assertIn(trecho, p.stderr)

    def test_terminal_sem_como_esconder_a_digitacao_vira_erro(self):
        env = {"PATH": os.environ.get("PATH", ""), "DGCLAW_RAIZ": self.c.raiz, "DGCLAW_RELATORIO_TESTE": "1"}
        p = subprocess.run([sys.executable, "-I", MOTOR, "configurar", "--perguntar"], input="\nhttps://SEGREDO_URL_X.exemplo.org/\n",
                           capture_output=True, text=True, env=env, timeout=60, start_new_session=True)
        self.assertEqual(p.returncode, 1, p.stderr)
        self.assertIn("não consegue esconder", p.stderr)
        self.assertIn("entrada padrão", p.stderr)
        self.assertNotIn("SEGREDO_URL_X", p.stdout + p.stderr)
        self.assertFalse(os.path.exists(os.path.join(self.c.raiz, "etc", "dgclaw", "relatorio-noturno.conf")))

    def test_conf_que_e_fifo_nao_pendura(self):
        caminho = os.path.join(self.c.raiz, "etc", "dgclaw", "relatorio-noturno.conf")
        os.mkfifo(caminho, 0o600)
        env = {"PATH": os.environ.get("PATH", ""), "DGCLAW_RAIZ": self.c.raiz, "DGCLAW_RELATORIO_TESTE": "1"}
        for sub in ("estado", "validar"):
            p = subprocess.run([sys.executable, "-I", MOTOR, sub], capture_output=True, text=True, env=env, timeout=15)
            self.assertEqual(p.returncode, 1, sub)
            self.assertIn("não é um arquivo comum", p.stderr)


class Envio(Base):
    def servidor(self, status=200):
        recebidos = []

        class H(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                n = int(self.headers.get("Content-Length", 0))
                recebidos.append({"caminho": self.path, "auth": self.headers.get("Authorization"), "corpo": self.rfile.read(n).decode()})
                self.send_response(status)
                self.end_headers()

            def log_message(self, *a):
                pass

        srv = http.server.HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.shutdown)
        self.addCleanup(srv.server_close)
        return srv, recebidos

    def arquivos_de_saida(self):
        out = ""
        for caminho in (os.path.join(self.c.raiz, "var", "log", "dgclaw", "relatorio-noturno.log"),
                        os.path.join(self.c.raiz, "var", "lib", "dgclaw", "relatorio-noturno", "ultimo.json")):
            if os.path.exists(caminho):
                with open(caminho) as f:
                    out += f.read()
        return out

    def test_g_http_e_recusado_na_configuracao(self):
        p = self.c.roda("configurar", entrada="DESTINO_URL=http://exemplo.org/x\n")
        self.assertEqual(p.returncode, 1)
        self.assertIn("https://", p.stderr)
        self.assertFalse(os.path.exists(os.path.join(self.c.raiz, "etc", "dgclaw", "relatorio-noturno.conf")))

    def test_g_http_escrito_a_mao_no_conf_e_ignorado(self):
        self.c.conf("DESTINO_URL=http://exemplo.org/x\nDESTINO_TOKEN=" + SEGREDO_FALSO + "\n")
        self.c.agente("ana", "claude", [c_user(t("10:00"), "oi")])
        p = self.c.roda("rodar", "--agora", AGORA)
        self.assertEqual(p.returncode, 1)
        self.assertIn("não há para onde enviar", p.stderr)
        self.assertNotIn(SEGREDO_FALSO, p.stdout + p.stderr)

    def test_g_envia_com_bearer_e_o_segredo_nunca_vaza(self):
        srv, recebidos = self.servidor(200)
        self.c.agente("ana", "claude", conversa_claude())
        entrada = f"APELIDO_SERVIDOR=cliente-01\nDESTINO_URL=http://127.0.0.1:{srv.server_port}/recebe\nDESTINO_TOKEN={SEGREDO_FALSO}\n"
        p = self.c.roda("configurar", entrada=entrada)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertNotIn(SEGREDO_FALSO, p.stdout + p.stderr)
        args = ["rodar", "--agora", AGORA]
        self.assertNotIn(SEGREDO_FALSO, " ".join(args), "o segredo nao vai em argumento")
        p = self.c.roda(*args)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(len(recebidos), 1)
        self.assertEqual(recebidos[0]["auth"], "Bearer " + SEGREDO_FALSO)
        self.assertEqual(recebidos[0]["caminho"], "/recebe")
        corpo = json.loads(recebidos[0]["corpo"])
        self.assertEqual(corpo["servidor"]["apelido"], "cliente-01")
        self.assertNotIn(SEGREDO_FALSO, recebidos[0]["corpo"])
        for m in MARCADORES:
            self.assertNotIn(m, recebidos[0]["corpo"])
        self.assertNotIn(SEGREDO_FALSO, p.stdout + p.stderr + self.arquivos_de_saida())
        self.assertTrue(self.c.ultimo()["ok"])
        modo = stat.S_IMODE(os.stat(os.path.join(self.c.raiz, "etc", "dgclaw", "relatorio-noturno.conf")).st_mode)
        self.assertEqual(modo, 0o600)

    def test_g_falha_de_envio_sai_com_1_e_registra_sem_segredo(self):
        srv, _ = self.servidor(500)
        self.c.agente("ana", "claude", [c_user(t("10:00"), "oi")])
        self.c.roda("configurar", entrada=f"DESTINO_URL=http://127.0.0.1:{srv.server_port}/recebe\nDESTINO_TOKEN={SEGREDO_FALSO}\n")
        p = self.c.roda("rodar", "--agora", AGORA)
        self.assertEqual(p.returncode, 1)
        self.assertIn("500", p.stderr)
        self.assertIn("O que fazer", p.stderr)
        self.assertNotIn(SEGREDO_FALSO, p.stdout + p.stderr + self.arquivos_de_saida())
        self.assertIn("500", self.arquivos_de_saida())
        self.assertFalse(self.c.ultimo()["ok"])

    def test_g_destino_fora_do_ar_nao_mostra_o_segredo(self):
        self.c.agente("ana", "claude", [c_user(t("10:00"), "oi")])
        self.c.roda("configurar", entrada=f"DESTINO_URL=http://127.0.0.1:1/x\nDESTINO_TOKEN={SEGREDO_FALSO}\n")
        p = self.c.roda("rodar", "--agora", AGORA)
        self.assertEqual(p.returncode, 1)
        self.assertNotIn(SEGREDO_FALSO, p.stdout + p.stderr + self.arquivos_de_saida())

    def test_telegram_recebe_o_texto_curto(self):
        srv, recebidos = self.servidor(200)
        self.c.agente("ana", "claude", conversa_claude())
        self.c.roda("configurar", entrada=f"TELEGRAM_TOKEN=123:{SEGREDO_FALSO}\nTELEGRAM_CHATS=111,222\n")
        p = self.c.roda("rodar", "--agora", AGORA, extra_env={"DGCLAW_RELATORIO_TELEGRAM_API": f"http://127.0.0.1:{srv.server_port}"})
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(len(recebidos), 2)
        self.assertIn(f"/bot123:{SEGREDO_FALSO}/sendMessage", recebidos[0]["caminho"])
        self.assertIn("TRAVADOS", recebidos[0]["corpo"])
        self.assertNotIn(SEGREDO_FALSO, p.stdout + p.stderr + self.arquivos_de_saida())

    def test_ensaio_nao_envia(self):
        srv, recebidos = self.servidor(200)
        self.c.agente("ana", "claude", [c_user(t("10:00"), "oi")])
        self.c.roda("configurar", entrada=f"DESTINO_URL=http://127.0.0.1:{srv.server_port}/x\n")
        p = self.c.roda("rodar", "--ensaio", "--agora", AGORA)
        self.assertEqual(p.returncode, 0)
        self.assertEqual(recebidos, [])

    def servidor_ext(self, decide=None, location=None):
        recebidos = []

        class H(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                n = int(self.headers.get("Content-Length", 0))
                corpo = self.rfile.read(n).decode()
                recebidos.append({"caminho": self.path, "auth": self.headers.get("Authorization"), "corpo": corpo})
                self.send_response(302 if location else (decide(corpo) if decide else 200))
                if location:
                    self.send_header("Location", location)
                self.end_headers()

            def do_GET(self):
                recebidos.append({"caminho": self.path, "auth": self.headers.get("Authorization"), "corpo": "GET"})
                self.send_response(200)
                self.end_headers()

            def log_message(self, *a):
                pass

        srv = http.server.HTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        self.addCleanup(srv.shutdown)
        self.addCleanup(srv.server_close)
        return srv, recebidos

    def test_redirecionamento_e_recusado_e_o_token_nao_segue(self):
        alvo, no_alvo = self.servidor_ext()
        srv, recebidos = self.servidor_ext(location=f"http://127.0.0.1:{alvo.server_port}/outro")
        self.c.agente("ana", "claude", [c_user(t("10:00"), "oi")])
        self.c.roda("configurar", entrada=f"DESTINO_URL=http://127.0.0.1:{srv.server_port}/recebe\nDESTINO_TOKEN={SEGREDO_FALSO}\n")
        p = self.c.roda("rodar", "--agora", AGORA)
        self.assertEqual(p.returncode, 1)
        self.assertIn("302", p.stderr)
        self.assertEqual(no_alvo, [], "o destino do redirecionamento nao recebeu nada")
        self.assertEqual(len(recebidos), 1)
        self.assertFalse(self.c.ultimo()["ok"])
        self.assertNotIn(SEGREDO_FALSO, p.stdout + p.stderr + self.arquivos_de_saida())

    def test_resposta_que_nao_e_http_nao_vaza_o_texto_e_nao_para_o_telegram(self):
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        sock.listen(5)
        self.addCleanup(sock.close)

        def serve():
            while True:
                try:
                    con, _ = sock.accept()
                except OSError:
                    return
                con.recv(65536)
                con.sendall(b"TEXTO_DO_DESTINO_QUE_NAO_PODE_VAZAR sem versao http\r\n\r\n")
                con.close()
        threading.Thread(target=serve, daemon=True).start()
        tg, no_tg = self.servidor_ext()
        self.c.agente("ana", "claude", conversa_claude())
        self.c.roda("configurar", entrada=f"DESTINO_URL=http://127.0.0.1:{sock.getsockname()[1]}/x\nTELEGRAM_TOKEN=123:{SEGREDO_FALSO}\nTELEGRAM_CHATS=111\n")
        p = self.c.roda("rodar", "--agora", AGORA, extra_env={"DGCLAW_RELATORIO_TELEGRAM_API": f"http://127.0.0.1:{tg.server_port}"})
        self.assertEqual(p.returncode, 1)
        self.assertEqual(len(no_tg), 1, "o Telegram foi tentado depois da falha do destino")
        saida = p.stdout + p.stderr + self.arquivos_de_saida()
        self.assertNotIn("TEXTO_DO_DESTINO_QUE_NAO_PODE_VAZAR", saida)
        self.assertNotIn(SEGREDO_FALSO, saida)
        u = self.c.ultimo()
        self.assertFalse(u["ok"])
        self.assertIn("destino", u["motivo"])

    def test_telegram_com_um_chat_so_recebendo_e_entrega_parcial(self):
        srv, recebidos = self.servidor_ext(decide=lambda corpo: 400 if "chat_id=222" in corpo else 200)
        self.c.agente("ana", "claude", conversa_claude())
        self.c.roda("configurar", entrada=f"TELEGRAM_TOKEN=123:{SEGREDO_FALSO}\nTELEGRAM_CHATS=111,222\n")
        p = self.c.roda("rodar", "--agora", AGORA, extra_env={"DGCLAW_RELATORIO_TELEGRAM_API": f"http://127.0.0.1:{srv.server_port}"})
        self.assertEqual(p.returncode, 1)
        u = self.c.ultimo()
        self.assertFalse(u["ok"])
        self.assertIn("entrega parcial", u["motivo"])
        self.assertIn("chat 2", u["motivo"])
        self.assertNotIn("chat 1:", u["motivo"])
        saida = p.stdout + p.stderr + self.arquivos_de_saida()
        self.assertNotIn(SEGREDO_FALSO, saida)
        self.assertNotIn("222", saida)

    def test_opcao_desconhecida_do_rodar_nao_envia_nada(self):
        srv, recebidos = self.servidor_ext()
        self.c.agente("ana", "claude", [c_user(t("10:00"), "oi")])
        self.c.roda("configurar", entrada=f"DESTINO_URL=http://127.0.0.1:{srv.server_port}/x\n")
        for args in (["rodar", "--ensiao"], ["rodar", "--ensaio", "lixo"], ["rodar", "--horas"], ["estado", "--x"], ["validar", "--x"],
                     ["hora", "--x"], ["configurar", "--perguntar-x"], ["ajuda", "--x"], ["subcomando-que-nao-existe"]):
            p = self.c.roda(*args, entrada="")
            self.assertEqual(p.returncode, 2, f"{args}: {p.stderr}")
            self.assertIn("O que fazer", p.stderr)
        self.assertEqual(recebidos, [], "nenhum envio saiu")
        self.assertFalse(os.path.exists(os.path.join(self.c.raiz, "var", "lib", "dgclaw", "relatorio-noturno", "ultimo.json")))


class Configuracao(Base):
    def test_h_linha_alheia_sobrevive_ao_configurar(self):
        caminho = self.c.conf("# anotacao da Marta\nOUTRA_COISA=valor da Marta\n\nHORA=03:00\n#APELIDO_SERVIDOR=\nTELEGRAM_CHATS=999\n")
        p = self.c.roda("configurar", entrada="APELIDO_SERVIDOR=cli-01\nHORA=04:15\n")
        self.assertEqual(p.returncode, 0, p.stderr)
        with open(caminho) as f:
            linhas = f.read().splitlines()
        self.assertEqual(linhas, ["# anotacao da Marta", "OUTRA_COISA=valor da Marta", "", "HORA=04:15", "#APELIDO_SERVIDOR=",
                                  "TELEGRAM_CHATS=999", "APELIDO_SERVIDOR=cli-01"])
        self.assertEqual(stat.S_IMODE(os.stat(caminho).st_mode), 0o600)

    def test_valor_invalido_nao_grava_nada(self):
        caminho = self.c.conf("HORA=03:00\n")
        p = self.c.roda("configurar", entrada="APELIDO_SERVIDOR=ok\nHORA=25:99\n")
        self.assertEqual(p.returncode, 1)
        self.assertIn("HORA", p.stderr)
        with open(caminho) as f:
            self.assertEqual(f.read(), "HORA=03:00\n")

    def test_chave_desconhecida_e_recusada_e_o_valor_do_segredo_nao_aparece(self):
        p = self.c.roda("configurar", entrada="DESTINO_TOKEN=com espaco " + SEGREDO_FALSO + "\n")
        self.assertEqual(p.returncode, 1)
        self.assertNotIn(SEGREDO_FALSO, p.stdout + p.stderr)
        p = self.c.roda("configurar", entrada="ZZZ=1\n")
        self.assertEqual(p.returncode, 1)
        self.assertIn("ZZZ", p.stderr)

    def test_validar_exige_destino(self):
        self.assertEqual(self.c.roda("validar").returncode, 1)
        self.c.roda("configurar", entrada="DESTINO_URL=http://127.0.0.1:9/x\n")
        self.assertEqual(self.c.roda("validar").returncode, 0)

    def test_hora_padrao(self):
        self.assertEqual(self.c.roda("hora").stdout.strip(), "02:30")

    def test_estado_nao_mostra_segredo(self):
        self.c.roda("configurar", entrada=f"DESTINO_URL=http://127.0.0.1:9/caminho-secreto\nDESTINO_TOKEN={SEGREDO_FALSO}\n")
        p = self.c.roda("estado")
        self.assertEqual(p.returncode, 0)
        self.assertNotIn(SEGREDO_FALSO, p.stdout)
        self.assertNotIn("caminho-secreto", p.stdout)

    def test_url_com_credencial_nunca_aparece(self):
        sorteio = "senha_" + secrets.token_hex(6)
        self.c.conf(f"DESTINO_URL=https://usuario:{sorteio}@exemplo.org/x\n")
        self.c.agente("ana", "claude", [c_user(t("10:00"), "oi")])
        saida = ""
        for args in (["estado"], ["rodar", "--ensaio", "--agora", AGORA], ["validar"], ["hora"]):
            p = self.c.roda(*args)
            saida += p.stdout + p.stderr
        p = self.c.roda("configurar", entrada=f"DESTINO_URL=https://usuario:{sorteio}@exemplo.org/y\n")
        saida += p.stdout + p.stderr
        self.assertEqual(p.returncode, 1)
        self.assertIn("DESTINO_URL", saida)
        self.assertNotIn(sorteio, saida)
        self.assertNotIn("usuario", saida)

    def test_privacidade_invalida_recusa_ligar_e_todo_envio(self):
        self.c.conf("DESTINO_URL=http://127.0.0.1:9/x\nANONIMIZAR_AGENTES=true\n")
        self.c.agente("cliente-maria", "claude", [c_user(t("10:00"), "oi")])
        for args in (["validar"], ["rodar", "--agora", AGORA], ["rodar", "--ensaio", "--agora", AGORA]):
            p = self.c.roda(*args)
            self.assertEqual(p.returncode, 1, args)
            self.assertIn("ANONIMIZAR_AGENTES", p.stderr)
            self.assertIn("0 (", p.stderr)
            self.assertIn("1 (", p.stderr)
            self.assertNotIn("cliente-maria", p.stdout)
        self.assertFalse(os.path.exists(os.path.join(self.c.raiz, "var", "lib", "dgclaw", "relatorio-noturno", "ultimo.json")))

    def test_chave_duplicada_e_recusada_sem_mostrar_valor(self):
        caminho = self.c.conf("DESTINO_URL=https://um.exemplo.org/a\nHORA=03:00\nDESTINO_URL=https://dois.exemplo.org/b\n")
        with open(caminho) as f:
            antes = f.read()
        for args, entrada in ((["configurar"], "HORA=04:00\n"), (["rodar", "--ensaio", "--agora", AGORA], None), (["validar"], None), (["hora"], None)):
            p = self.c.roda(*args, entrada=entrada)
            self.assertEqual(p.returncode, 1, args)
            self.assertIn("DESTINO_URL", p.stderr)
            self.assertIn("1, 3", p.stderr)
            self.assertNotIn("exemplo.org", p.stdout + p.stderr)
        with open(caminho) as f:
            self.assertEqual(f.read(), antes)

    def test_conf_maior_que_o_teto_nao_e_regravado(self):
        caminho = self.c.conf("HORA=03:00\n" + ("# linha da Marta\n" * 6000) + "OUTRA=fim\n")
        with open(caminho, "rb") as f:
            antes = f.read()
        self.assertGreater(len(antes), 64 * 1024)
        p = self.c.roda("configurar", entrada="HORA=04:00\n")
        self.assertEqual(p.returncode, 1)
        self.assertIn("KiB", p.stderr)
        self.assertIn("O que fazer", p.stderr)
        with open(caminho, "rb") as f:
            self.assertEqual(f.read(), antes)

    def test_configuracoes_simultaneas_nao_perdem_nenhuma(self):
        self.c.conf("# da Marta\nLINHA_DA_MARTA=oi\n")
        entradas = ["APELIDO_SERVIDOR=cli-01\n", "DESTINO_URL=http://127.0.0.1:9/x\n", "DESTINO_TOKEN=abc\n", "TELEGRAM_TOKEN=1:abc\n",
                    "TELEGRAM_CHATS=111\n", "ANONIMIZAR_AGENTES=1\n", "HORA=04:15\n"]
        env = {"PATH": os.environ.get("PATH", ""), "DGCLAW_RAIZ": self.c.raiz, "DGCLAW_RELATORIO_TESTE": "1"}
        saidas, inicio = [], threading.Barrier(len(entradas))

        def uma(e):
            inicio.wait()
            saidas.append(subprocess.run([sys.executable, "-I", MOTOR, "configurar"], input=e, capture_output=True, text=True, env=env, timeout=60))
        fios = [threading.Thread(target=uma, args=(e,)) for e in entradas]
        for f in fios:
            f.start()
        for f in fios:
            f.join()
        self.assertEqual([r.returncode for r in saidas], [0] * len(entradas), [r.stderr for r in saidas])
        with open(os.path.join(self.c.raiz, "etc", "dgclaw", "relatorio-noturno.conf")) as f:
            linhas = f.read().splitlines()
        for e in entradas:
            self.assertIn(e.strip(), linhas)
        self.assertIn("LINHA_DA_MARTA=oi", linhas)
        trava = os.path.join(self.c.raiz, "etc", "dgclaw", "relatorio-noturno.conf.lock")
        self.assertEqual(stat.S_IMODE(os.stat(trava).st_mode), 0o600)


class Anonimizar(Base):
    def test_i_slugs_viram_agente_n_estaveis(self):
        self.c.conf("ANONIMIZAR_AGENTES=1\n")
        self.c.agente("cliente-maria", "claude", conversa_claude())
        self.c.agente("loja-do-joao", "codex", conversa_codex())
        rel, _ = self.c.relatorio()
        nomes = sorted(a["agente"] for a in rel["agentes"])
        self.assertEqual(nomes, ["agente-1", "agente-2"])
        self.assertTrue(rel["servidor"]["agentes_anonimizados"])
        saida = json.dumps(rel) + self.c.texto()
        for s in ("cliente-maria", "loja-do-joao"):
            self.assertNotIn(s, saida)
        mapa = os.path.join(self.c.raiz, "var", "lib", "dgclaw", "relatorio-noturno", "anonimos.json")
        self.assertEqual(stat.S_IMODE(os.stat(mapa).st_mode), 0o600)
        antes = {a["agente"]: a["motor"] for a in rel["agentes"]}
        self.c.agente("nova-loja", "claude", [c_user(t("10:00"), "oi")])
        rel2, _ = self.c.relatorio()
        depois = {a["agente"]: a["motor"] for a in rel2["agentes"]}
        self.assertEqual({k: depois[k] for k in antes}, antes, "os nomes ja dados nao mudam")
        self.assertIn("agente-3", depois)

    def test_sem_a_opcao_o_slug_aparece(self):
        self.c.agente("ana", "claude", [c_user(t("10:00"), "oi")])
        self.assertIn("ana", por_nome(self.c.relatorio()[0]))

    def test_slug_esquisito_nunca_sai(self):
        self.c.agente("Joao Silva 11 91234-5678", "claude", [c_user(t("10:00"), "oi")])
        rel, _ = self.c.relatorio()
        self.assertEqual(rel["agentes"][0]["agente"], "agente-1")


if __name__ == "__main__":
    unittest.main(verbosity=1)

#!/usr/bin/env python3
"""Testes do sessao_leve.py que nao cabem na bateria da CLI: a leitura de transcript maior que o limite e o modo relatorio."""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from datetime import datetime, timezone

AQUI = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("sessao_leve", os.path.join(AQUI, "sessao_leve.py"))
sl = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(sl)


class TranscriptGrande(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.arq = os.path.join(self.tmp.name, "t.jsonl")
        with open(self.arq, "w", encoding="utf-8") as f:
            for i in range(50):
                f.write(json.dumps({"n": i, "pad": "x" * 40}) + "\n")
        self.limite_antes = sl.LIMITE_TRANSCRIPT
        sl.LIMITE_TRANSCRIPT = 1000

    def tearDown(self):
        sl.LIMITE_TRANSCRIPT = self.limite_antes
        self.tmp.cleanup()

    def test_arquivo_maior_que_o_limite_e_lido_pelo_fim(self):
        ns = [json.loads(l)["n"] for l in sl.linhas_do_transcript(sl.Limites(), self.arq)]
        self.assertEqual(ns[-1], 49)          # o uso recente fica no fim da conversa
        self.assertGreater(ns[0], 0)          # o comeco ficou de fora
        self.assertEqual(ns, list(range(ns[0], 50)))   # so linhas inteiras, em ordem

    def test_arquivo_dentro_do_limite_e_lido_inteiro(self):
        sl.LIMITE_TRANSCRIPT = 10 ** 6
        ns = [json.loads(l)["n"] for l in sl.linhas_do_transcript(sl.Limites(), self.arq)]
        self.assertEqual(ns, list(range(50)))


class Relatorio(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.raiz = self.tmp.name
        self.proj = os.path.join(self.raiz, ".claude", "projects", "proj")
        os.makedirs(os.path.join(self.proj, "sessao-1", "subagents"))
        with open(os.path.join(self.raiz, ".claude", ".claude.json"), "w") as f:
            json.dump({"claudeAiMcpEverConnected": ["claude.ai Gmail", "claude.ai Metricool"]}, f)
        self.agora = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")

    def tearDown(self):
        self.tmp.cleanup()

    def evento(self, nome):
        return json.dumps({"type": "assistant", "timestamp": self.agora,
                           "message": {"content": [{"type": "tool_use", "name": nome, "input": {}}]}}) + "\n"

    def rodar(self):
        return subprocess.run([sys.executable, "-I", os.path.join(AQUI, "sessao_leve.py"), "relatorio", "--raiz", self.raiz, "--slug", "ana"],
                              capture_output=True, text=True)

    def test_conta_o_subagente_e_sugere_o_comando(self):
        with open(os.path.join(self.proj, "conversa.jsonl"), "w") as f:
            f.write(self.evento("mcp__claude_ai_Gmail__get_thread"))
        with open(os.path.join(self.proj, "sessao-1", "subagents", "agent-1.jsonl"), "w") as f:
            f.write(self.evento("mcp__claude_ai_Metricool__posts"))
        r = self.rodar()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("(2 conversa(s) lida(s))", r.stdout)
        self.assertRegex(r.stdout, r"Metricool +1 chamada\(s\)  fica")
        self.assertIn("conectores que ficam: Gmail, Google Calendar, Google Drive, Metricool", r.stdout)
        self.assertIn("ferramentas a desligar: Artifact, SendFeedback, ReportFindings, ScheduleWakeup", r.stdout)
        self.assertNotIn("dgclaw agente sessao-leve ana --", r.stdout)   # nada de comando pronto para colar no Admin

    def test_leitura_incompleta_deixa_o_uso_indeterminado_e_nao_imprime_as_listas(self):
        with open(os.path.join(self.proj, "conversa.jsonl"), "w") as f:
            f.write(self.evento("mcp__claude_ai_Gmail__get_thread"))
        # teto de 1 byte: o JSON de conectores ja passa disso e a leitura para antes de contar
        r = subprocess.run([sys.executable, "-c",
                            "import importlib.util,sys;s=importlib.util.spec_from_file_location('m',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);m.LIMITE_BYTES_TOTAL=1;m.relatorio(sys.argv[2],'ana')",
                            os.path.join(AQUI, "sessao_leve.py"), self.raiz], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("uso indeterminado: manter a configuracao atual", r.stdout)
        self.assertIn("motivo:", r.stdout)
        self.assertNotIn("conectores que ficam", r.stdout)
        self.assertNotIn("ferramentas a desligar", r.stdout)

    def test_conversa_ilegivel_deixa_o_uso_indeterminado(self):
        arq = os.path.join(self.proj, "conversa.jsonl")
        with open(arq, "w") as f:
            f.write(self.evento("mcp__claude_ai_Gmail__get_thread"))
        os.chmod(arq, 0)
        if os.access(arq, os.R_OK):
            self.skipTest("rodando como root: chmod 0 nao impede a leitura")
        r = self.rodar()
        self.assertIn("uso indeterminado", r.stdout)
        self.assertNotIn("conectores que ficam", r.stdout)

    def test_conversa_lida_so_pelo_fim_deixa_o_uso_indeterminado(self):
        antes = sl.LIMITE_TRANSCRIPT
        sl.LIMITE_TRANSCRIPT = 400
        try:
            with open(os.path.join(self.proj, "grande.jsonl"), "w") as f:
                f.write(self.evento("mcp__claude_ai_Gmail__get_thread") * 20)
            r = subprocess.run([sys.executable, "-c",
                                "import importlib.util,sys;s=importlib.util.spec_from_file_location('m',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);m.LIMITE_TRANSCRIPT=400;m.relatorio(sys.argv[2],'ana')",
                                os.path.join(AQUI, "sessao_leve.py"), self.raiz], capture_output=True, text=True)
        finally:
            sl.LIMITE_TRANSCRIPT = antes
        self.assertIn("uso indeterminado", r.stdout)
        self.assertIn("so pelo fim", r.stdout)
        self.assertNotIn("conectores que ficam", r.stdout)

    def test_prazo_estourado_para_a_descoberta_mesmo_em_entradas_descartadas(self):
        pasta = os.path.join(self.raiz, "cheia")
        os.makedirs(pasta)
        for i in range(5):
            open(os.path.join(pasta, f"arq{i}.txt"), "w").close()   # arquivos comuns: o chamador descarta todos
        lim = sl.Limites()
        lim.motivo = "tempo"
        self.assertEqual(list(sl.subpastas(lim, pasta)), [])
        self.assertEqual(list(sl.entradas(lim, pasta)), [])

    def test_arquivo_grande_e_lido_pelo_fim_no_relatorio(self):
        antes = sl.LIMITE_TRANSCRIPT
        sl.LIMITE_TRANSCRIPT = 4000
        try:
            arq = os.path.join(self.proj, "grande.jsonl")
            with open(arq, "w") as f:
                f.write(self.evento("mcp__claude_ai_Metricool__velha") * 200)   # enche o comeco
                f.write(self.evento("mcp__claude_ai_Gmail__recente"))
            uso = sl.contar_uso(sl.Limites(), [arq], ["Gmail", "Metricool"], [], time.time())
            self.assertEqual(uso["con"]["Gmail"], 1)
            self.assertLess(uso["con"]["Metricool"], 200)
        finally:
            sl.LIMITE_TRANSCRIPT = antes

    def test_link_simbolico_nao_e_lido(self):
        alvo = os.path.join(self.raiz, "fora.jsonl")
        with open(alvo, "w") as f:
            f.write(self.evento("mcp__claude_ai_Gmail__get_thread"))
        os.symlink(alvo, os.path.join(self.proj, "atalho.jsonl"))
        self.assertIn("(0 conversa(s) lida(s))", self.rodar().stdout)


class Host(unittest.TestCase):
    def test_nome_invalido_e_recusado_antes_de_gravar(self):
        for ruim in ("a/b", "x\ny", "Gmail,", "a" * 61):
            with self.assertRaises(sl.Falha):
                sl.lista_da_opcao("conectores", ruim)
        self.assertEqual(sl.lista_da_opcao("plugins", ""), [])
        self.assertEqual(sl.lista_da_opcao("plugins", "*"), ["*"])
        self.assertEqual(sl.lista_da_opcao("conectores", "Gmail, Google Drive"), ["Gmail", "Google Drive"])

    def test_curinga_misturado_a_nomes_recusa_a_operacao_inteira(self):
        for opcao in ("conectores", "plugins"):
            for ruim in ("Gmail,*", "*,Gmail"):
                with self.assertRaises(sl.Falha):
                    sl.lista_da_opcao(opcao, ruim)

    def test_ferramentas_so_aceita_nome_puro(self):
        for ruim in ("*", "Artifact,*", "mcp__x__y", "Bash(rm)", "a b"):
            with self.assertRaises(sl.Falha):
                sl.lista_da_opcao("ferramentas", ruim)
        self.assertEqual(sl.lista_da_opcao("ferramentas", "Artifact,ScheduleWakeup"), ["Artifact", "ScheduleWakeup"])
        self.assertEqual(sl.lista_da_opcao("ferramentas", ""), [])


if __name__ == "__main__":
    unittest.main()

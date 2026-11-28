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
        self.assertIn("dgclaw agente sessao-leve ana --conectores 'Gmail,Google Calendar,Google Drive,Metricool' "
                      "--plugins '' --ferramentas Artifact,SendFeedback,ReportFindings,ScheduleWakeup", r.stdout)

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


if __name__ == "__main__":
    unittest.main()

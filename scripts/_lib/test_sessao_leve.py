#!/usr/bin/env python3
"""Testes do sessao_leve.py que nao cabem na bateria da CLI: a leitura de transcript maior que o limite."""
import importlib.util
import json
import os
import tempfile
import unittest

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
        sl.CONT["avisos"] = 0

    def tearDown(self):
        sl.LIMITE_TRANSCRIPT = self.limite_antes
        self.tmp.cleanup()

    def test_arquivo_maior_que_o_limite_e_lido_pelo_fim(self):
        ns = [json.loads(l)["n"] for l in sl.linhas_do_transcript(sl.Limites(), self.arq)]
        self.assertEqual(ns[-1], 49)          # o uso recente fica no fim da conversa
        self.assertGreater(ns[0], 0)          # o comeco ficou de fora
        self.assertEqual(ns, list(range(ns[0], 50)))   # so linhas inteiras, em ordem
        self.assertEqual(sl.CONT["avisos"], 1)

    def test_arquivo_dentro_do_limite_e_lido_inteiro(self):
        sl.LIMITE_TRANSCRIPT = 10 ** 6
        ns = [json.loads(l)["n"] for l in sl.linhas_do_transcript(sl.Limites(), self.arq)]
        self.assertEqual(ns, list(range(50)))
        self.assertEqual(sl.CONT["avisos"], 0)


if __name__ == "__main__":
    unittest.main()

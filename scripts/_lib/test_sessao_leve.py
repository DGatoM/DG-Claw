#!/usr/bin/env python3
"""Testes do sessao_leve.py que nao cabem na bateria da CLI: validacao das listas, opcao repetida e previa (--ensaio)."""
import contextlib
import importlib.util
import io
import json
import os
import tempfile
import unittest

AQUI = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("sessao_leve", os.path.join(AQUI, "sessao_leve.py"))
sl = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(sl)


class Host(unittest.TestCase):
    def test_nome_invalido_e_recusado_antes_de_gravar(self):
        for ruim in ("a/b", "x\ny", "Gmail,", "a" * 61, "*agenda", "*Gmail,Google Drive"):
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

    def casa_com(self, config):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        os.makedirs(os.path.join(tmp.name, "runner"))
        arq = os.path.join(tmp.name, "runner", "runner.json")
        with open(arq, "w") as f:
            json.dump({"config": config}, f)
        return tmp.name, arq

    def test_opcao_repetida_recusa_a_operacao_inteira_sem_gravar(self):
        casa, arq = self.casa_com({"pluginsSincronizados": ["agenda"]})
        antes = open(arq).read()
        for opcao in ("--conectores", "--plugins", "--ferramentas"):
            with self.assertRaises(sl.Falha):
                sl.main(["--casa", casa, "--slug", "ana", opcao, "Gmail", opcao, "*", "--ensaio"])
            with self.assertRaises(sl.Falha):
                sl.main(["--casa", casa, "--slug", "ana", opcao, "Gmail", opcao, "*"])
        self.assertEqual(open(arq).read(), antes)

    def test_ensaio_mostra_como_antes_o_valor_que_ja_esta_no_runner_json(self):
        casa, arq = self.casa_com({"pluginsSincronizados": ["agenda"]})
        antes = open(arq).read()
        saida = io.StringIO()
        with contextlib.redirect_stdout(saida):
            self.assertEqual(sl.main(["--casa", casa, "--slug", "ana", "--plugins", "x", "--ferramentas", "Artifact", "--ensaio"]), 0)
        texto = saida.getvalue()
        self.assertIn('pluginsSincronizados: antes ["agenda"] -> depois ["x"]', texto)
        self.assertIn("ferramentasDesligadas: antes (nao definida) -> depois [\"Artifact\"]", texto)
        self.assertEqual(open(arq).read(), antes)

    def test_runner_json_link_ou_fifo_falha_sem_travar(self):
        casa, arq = self.casa_com({})
        os.unlink(arq)
        alvo = os.path.join(casa, "outro.json")
        with open(alvo, "w") as f:
            f.write('{"config": {}}')
        for preparar in (lambda: os.symlink(alvo, arq), lambda: os.mkfifo(arq)):
            preparar()
            for args in ([], ["--plugins", "x", "--ensaio"], ["--plugins", "x"]):
                with self.assertRaises(sl.Falha):
                    sl.main(["--casa", casa, "--slug", "ana", *args])
            os.unlink(arq)

    def test_pasta_runner_ou_casa_como_link_e_recusada_sem_gravar(self):
        casa, arq = self.casa_com({"pluginsSincronizados": ["agenda"]})
        real = os.path.join(casa, "runner-real")
        os.rename(os.path.join(casa, "runner"), real)
        os.symlink(real, os.path.join(casa, "runner"))
        antes = open(arq).read()
        for args in ([], ["--plugins", "x", "--ensaio"], ["--plugins", "x"]):
            with self.assertRaises(sl.Falha) as e:
                sl.main(["--casa", casa, "--slug", "ana", *args])
            self.assertIn("link simbolico", str(e.exception))
        self.assertEqual(open(arq).read(), antes)
        ligacao = casa + "-link"
        os.symlink(casa, ligacao)
        self.addCleanup(os.unlink, ligacao)
        with self.assertRaises(sl.Falha):
            sl.main(["--casa", ligacao, "--slug", "ana", "--plugins", "x"])


if __name__ == "__main__":
    unittest.main()

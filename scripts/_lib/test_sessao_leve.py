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
        for preparar in (lambda: os.symlink(alvo, arq), lambda: os.mkfifo(arq), lambda: os.mkdir(arq)):
            preparar()
            for args in ([], ["--plugins", "x", "--ensaio"], ["--plugins", "x"]):
                with self.assertRaises(sl.Falha):
                    sl.main(["--casa", casa, "--slug", "ana", *args])
            (os.rmdir if os.path.isdir(arq) and not os.path.islink(arq) else os.unlink)(arq)

    def test_runner_json_diretorio_falha_com_orientacao_e_sem_traceback(self):
        casa, arq = self.casa_com({})
        os.unlink(arq)
        os.mkdir(arq)
        with self.assertRaises(sl.Falha) as e:
            sl.main(["--casa", casa, "--slug", "ana"])
        self.assertIn("nao e um arquivo comum", str(e.exception))

    def test_numero_que_nao_cabe_em_json_recusa_sem_gravar(self):
        casa, arq = self.casa_com({})
        with open(arq, "w") as f:
            f.write('{"config": {}, "x": 1e309}')
        antes = open(arq).read()
        with self.assertRaises(sl.Falha) as cm:
            sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda"])
        self.assertIn("nao gravei", str(cm.exception))
        self.assertEqual(open(arq).read(), antes)

    def test_campo_alheio_que_perderia_precisao_recusa_sem_gravar(self):
        for campo in ('"x": 1e-400', '"y": 123456789012345678.0'):
            casa, arq = self.casa_com({})
            with open(arq, "w") as f:
                f.write('{"config": {}, %s}' % campo)
            antes = open(arq).read()
            with self.assertRaises(sl.Falha) as cm:
                sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda"])
            self.assertIn("mudaria um numero de outro campo", str(cm.exception))
            self.assertNotIn(campo.split(": ")[1], str(cm.exception) + cm.exception.como_resolver)
            self.assertEqual(open(arq).read(), antes)

    def test_legado_malformado_em_chave_nao_pedida_recusa_sem_gravar(self):
        casa, arq = self.casa_com({})
        with open(arq, "w") as f:
            f.write('{"config": {"conectoresClaudeAi": [1e-400]}}')
        antes = open(arq).read()
        with self.assertRaises(sl.Falha):
            sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda"])
        self.assertEqual(open(arq).read(), antes)

    def test_lista_malformada_que_nao_sera_gravada_recusa_e_gravar_junto_corrige(self):
        casa, arq = self.casa_com({})
        with open(arq, "w") as f:
            f.write('{"config": {"conectoresClaudeAi": ["Gmail", 1]}}')
        antes = open(arq).read()
        with self.assertRaises(sl.Falha) as cm:
            sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda"])
        self.assertIn("conectoresClaudeAi", str(cm.exception))
        self.assertIn("--conectores", cm.exception.como_resolver)
        self.assertEqual(open(arq).read(), antes)
        sl.main(["--casa", casa, "--slug", "ana", "--conectores", "Gmail", "--plugins", "agenda"])
        d = json.load(open(arq))["config"]
        self.assertEqual((d["conectoresClaudeAi"], d["pluginsSincronizados"]), (["Gmail"], ["agenda"]))

    def test_lista_nao_pedida_segue_as_regras_da_cli_e_null_e_malformado(self):
        for runner, chave in (('{"config": {"conectoresClaudeAi": ["Gmail", "*"]}}', "conectoresClaudeAi"),
                              ('{"config": {"conectoresClaudeAi": null}}', "conectoresClaudeAi"),
                              ('{"config": {"conectoresClaudeAi": ["Gmail", "Gmail"]}}', "conectoresClaudeAi")):
            casa, arq = self.casa_com({})
            with open(arq, "w") as f:
                f.write(runner)
            antes = open(arq).read()
            with self.assertRaises(sl.Falha) as cm:
                sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda"])
            self.assertIn(chave, str(cm.exception))
            self.assertNotIn("Gmail", str(cm.exception) + cm.exception.como_resolver.replace('"Gmail"', ""))
            self.assertEqual(open(arq).read(), antes)

    def test_chave_ausente_nao_pedida_e_ignorada(self):
        casa, arq = self.casa_com({})
        with open(arq, "w") as f:
            f.write('{"config": {}}')
        sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda"])
        self.assertEqual(json.load(open(arq))["config"], {"pluginsSincronizados": ["agenda"]})

    def test_ensaio_valida_as_listas_nao_pedidas_como_a_gravacao_real(self):
        casa, arq = self.casa_com({})
        with open(arq, "w") as f:
            f.write('{"config": {"conectoresClaudeAi": ["Gmail", 1]}}')
        antes = open(arq).read()
        for extra in (["--ensaio"], []):
            with self.assertRaises(sl.Falha) as cm:
                sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda"] + extra)
            self.assertIn("conectoresClaudeAi", str(cm.exception))
        self.assertEqual(open(arq).read(), antes)

    def test_mensagem_final_diz_as_duas_opcoes_de_reinicio(self):
        casa, arq = self.casa_com({})
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda"])
        self.assertIn("dgclaw agente reiniciar ana", buf.getvalue())
        self.assertIn("dgclaw agente iniciar ana", buf.getvalue())
        # o agente que estava parado durante o atualizar tem instrucao propria, distinta dos outros dois casos
        self.assertIn("estava desligado quando voce rodou dgclaw atualizar", buf.getvalue())
        self.assertIn("dgclaw agente iniciar ana e depois dgclaw agente recriar ana", buf.getvalue())
        self.assertIn("sem --forcar", buf.getvalue())
        self.assertIn("nao ha nada a fazer", buf.getvalue())
        self.assertIn("se ele estiver desligado e ja foi atualizado, rode: dgclaw agente iniciar ana", buf.getvalue())
        self.assertNotIn("recriar ana --forcar", buf.getvalue())

    def test_campo_alheio_comum_grava_normalmente(self):
        casa, arq = self.casa_com({})
        with open(arq, "w") as f:
            f.write('{"config": {}, "z": 1.5}')
        sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda"])
        d = json.load(open(arq))
        self.assertEqual(d["z"], 1.5)
        self.assertEqual(d["config"]["pluginsSincronizados"], ["agenda"])

    def test_runner_json_socket_usa_a_orientacao_de_restaurar(self):
        import socket
        casa, arq = self.casa_com({})
        os.unlink(arq)
        s = socket.socket(socket.AF_UNIX)
        self.addCleanup(s.close)
        s.bind(arq)
        with self.assertRaises(sl.Falha) as cm:
            sl.main(["--casa", casa, "--slug", "ana"])
        self.assertIn("copia confiavel", cm.exception.como_resolver)
        self.assertNotIn("rode como root", cm.exception.como_resolver)

    def test_valor_malformado_nunca_e_impresso(self):
        segredo = "sk-fake-SEGREDO123"
        casa, arq = self.casa_com({"conectoresClaudeAi": segredo, "pluginsSincronizados": ["ok", segredo + "/x", {"k": segredo}],
                                   "ferramentasDesligadas": ["Artifact"]})
        original = open(arq).read()
        for args in ([], ["--conectores", "Gmail", "--plugins", "novo", "--ensaio"], ["--conectores", "Gmail", "--plugins", "novo"]):
            saida, erro = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(saida), contextlib.redirect_stderr(erro):
                self.assertEqual(sl.main(["--casa", casa, "--slug", "ana", *args]), 0)
            self.assertNotIn("SEGREDO", saida.getvalue() + erro.getvalue())
            self.assertIn("malformada", saida.getvalue())
            if not args:
                self.assertIn('pluginsSincronizados: ["ok"]', saida.getvalue())
                self.assertIn("indices 1, 2", saida.getvalue())
            open(arq, "w").write(original)
        with self.assertRaises(sl.Falha) as e:
            sl.main(["--casa", casa, "--slug", "ana", "--plugins", segredo + "/x"])
        self.assertNotIn("SEGREDO", str(e.exception) + e.exception.como_resolver)

    def test_ferramenta_com_nome_que_a_gravacao_recusaria_nao_e_mostrada(self):
        casa, arq = self.casa_com({"ferramentasDesligadas": ["sk-fake-SEGREDO123", "Artifact", "*"]})
        saida = io.StringIO()
        with contextlib.redirect_stdout(saida):
            self.assertEqual(sl.main(["--casa", casa, "--slug", "ana"]), 0)
        self.assertNotIn("SEGREDO", saida.getvalue())
        self.assertIn('["Artifact"]', saida.getvalue())
        self.assertIn("indices 0, 2", saida.getvalue())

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
            self.assertIn("nao rode dgclaw agente criar de novo", e.exception.como_resolver)
            self.assertIn("pare o agente", e.exception.como_resolver)
        self.assertEqual(open(arq).read(), antes)
        ligacao = casa + "-link"
        os.symlink(casa, ligacao)
        self.addCleanup(os.unlink, ligacao)
        with self.assertRaises(sl.Falha):
            sl.main(["--casa", ligacao, "--slug", "ana", "--plugins", "x"])


class NormalizacaoEMostrar(unittest.TestCase):
    def casa_com(self, cfg_json):
        d = tempfile.mkdtemp()
        os.makedirs(os.path.join(d, "runner"))
        arq = os.path.join(d, "runner", "runner.json")
        with open(arq, "w") as f:
            f.write(cfg_json)
        return d, arq

    def test_duplicado_so_aparece_depois_do_strip_e_acusa_o_segundo(self):
        self.assertEqual(sl.indices_ruins("conectores", ["Gmail", "Gmail "]), [1])
        self.assertEqual(sl.indices_ruins("conectores", ["Gmail", "Drive"]), [])  # controle positivo
        self.assertEqual(sl.indices_ruins("conectores", [" Gmail", "Drive", "Gmail"]), [2])

    def test_cli_e_arquivo_usam_a_mesma_regra_de_duplicado(self):
        with self.assertRaises(sl.Falha) as cm:
            sl.lista_da_opcao("conectores", "Gmail,Gmail ")
        self.assertIn("repete um nome", str(cm.exception))
        self.assertEqual(sl.lista_da_opcao("conectores", " Gmail , Drive"), ["Gmail", "Drive"])  # controle positivo

    def test_legado_com_duplicado_depois_do_strip_recusa_a_gravacao_de_outra_lista(self):
        casa, arq = self.casa_com('{"config": {"conectoresClaudeAi": ["Gmail", "Gmail "]}}')
        antes = open(arq).read()
        with self.assertRaises(sl.Falha) as cm:
            sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda"])
        self.assertIn("indices 1", str(cm.exception))
        self.assertEqual(open(arq).read(), antes)

    def test_mostrar_distingue_ausente_de_null_e_informa_indices(self):
        self.assertEqual(sl.mostrar("conectoresClaudeAi", sl.AUSENTE), "(nao definida)")
        nulo = sl.mostrar("conectoresClaudeAi", None)
        self.assertIn("malformada", nulo)
        self.assertIn("null", nulo)
        self.assertNotIn("nao definida", nulo)
        dup = sl.mostrar("conectoresClaudeAi", ["Gmail", "Gmail "])
        self.assertIn('["Gmail"]', dup)
        self.assertIn("indices 1", dup)
        self.assertEqual(sl.mostrar("conectoresClaudeAi", ["Gmail", "Drive"]), '["Gmail", "Drive"]')  # controle positivo

    def test_consulta_mostra_chave_ausente_e_chave_null_de_forma_diferente(self):
        casa, _ = self.casa_com('{"config": {"pluginsSincronizados": null}}')
        saida = io.StringIO()
        with contextlib.redirect_stdout(saida):
            sl.main(["--casa", casa, "--slug", "ana"])
        linhas = {l.split(":")[0].strip(): l for l in saida.getvalue().splitlines() if l.startswith("  ")}
        self.assertIn("(nao definida)", linhas["conectoresClaudeAi"])
        self.assertIn("malformada", linhas["pluginsSincronizados"])
        self.assertIn("null", linhas["pluginsSincronizados"])


class EnsaioRecusaComoAGravacao(unittest.TestCase):
    def _casa(self, conteudo):
        d = tempfile.mkdtemp()
        os.makedirs(os.path.join(d, "runner"))
        arq = os.path.join(d, "runner", "runner.json")
        with open(arq, "w") as f:
            f.write(conteudo)
        return d, arq

    def _motivo(self, casa, ensaio):
        args = ["--casa", casa, "--slug", "ana", "--plugins", "agenda"] + (["--ensaio"] if ensaio else [])
        with self.assertRaises(sl.Falha) as cm:
            sl.main(args)
        return cm.exception.motivo, cm.exception.como_resolver

    def test_numeros_que_a_gravacao_recusa_o_ensaio_tambem_recusa_com_o_mesmo_motivo(self):
        for campo, trecho in (('"x": 1e309', "nao cabe em JSON valido"), ('"x": 1e-400', "mudaria um numero de outro campo")):
            casa, arq = self._casa('{"config": {}, %s}' % campo)
            antes = open(arq).read()
            real = self._motivo(casa, ensaio=False)
            ensaio = self._motivo(casa, ensaio=True)
            self.assertIn(trecho, real[0])
            self.assertEqual(ensaio, real, campo)
            self.assertEqual(open(arq).read(), antes)

    def test_controle_positivo_ensaio_de_arquivo_bom_passa_sem_gravar(self):
        casa, arq = self._casa('{"config": {}, "x": 1.5}')
        antes = open(arq).read()
        saida = io.StringIO()
        with contextlib.redirect_stdout(saida):
            self.assertEqual(sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda", "--ensaio"]), 0)
        self.assertIn("[ensaio]", saida.getvalue())
        self.assertEqual(open(arq).read(), antes)

    def test_ensaio_nao_pega_a_trava(self):
        casa, _ = self._casa('{"config": {}}')
        sl_abrir = sl.abrir_trava
        sl.abrir_trava = lambda *_: (_ for _ in ()).throw(AssertionError("o ensaio nao deve abrir a trava"))
        self.addCleanup(setattr, sl, "abrir_trava", sl_abrir)
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda", "--ensaio"]), 0)

    def test_erro_do_arquivo_nao_mostra_valores(self):
        casa, _ = self._casa('{"config": {}, "segredo": "sk-fake-SEGREDO123", "x": 1e309}')
        for ensaio in (False, True):
            motivo, como = self._motivo(casa, ensaio)
            self.assertNotIn("SEGREDO", motivo + como)


class AclEBytesDaGravacao(EnsaioRecusaComoAGravacao):
    """Reaproveita o auxiliar _casa; so os testes novos abaixo rodam aqui (os herdados repetem, sem custo)."""

    def _com_acl(self, arq):
        import struct
        e = lambda t, p, i: struct.pack("<HHI", t, p, i)
        acl = struct.pack("<I", 2) + e(1, 6, 0xffffffff) + e(2, 4, 1000) + e(4, 4, 0xffffffff) + e(0x10, 4, 0xffffffff) + e(0x20, 0, 0xffffffff)
        try:
            os.setxattr(arq, "system.posix_acl_access", acl)
        except OSError as erro:
            self.skipTest(f"sistema de arquivos sem ACL: {erro}")

    def test_arquivo_com_acl_recusa_na_gravacao_e_no_ensaio_com_o_mesmo_motivo(self):
        casa, arq = self._casa('{"config": {}}')
        self._com_acl(arq)
        antes = open(arq).read()
        real = self._motivo(casa, ensaio=False)
        ensaio = self._motivo(casa, ensaio=True)
        self.assertIn("tem uma ACL", real[0])
        self.assertIn("getfacl", real[1])
        self.assertIn("setfacl -b", real[1])
        self.assertEqual(ensaio, real)
        self.assertEqual(open(arq).read(), antes)

    def _acl_padrao_na_pasta(self, pasta):
        import struct
        e = lambda t, p, i: struct.pack("<HHI", t, p, i)
        acl = struct.pack("<I", 2) + e(1, 7, 0xffffffff) + e(2, 7, 1000) + e(4, 7, 0xffffffff) + e(0x10, 7, 0xffffffff) + e(0x20, 0, 0xffffffff)
        try:
            os.setxattr(pasta, "system.posix_acl_default", acl)
        except OSError as erro:
            self.skipTest(f"sistema de arquivos sem ACL: {erro}")

    def test_acl_padrao_so_na_pasta_runner_nao_deixa_acl_nem_muda_o_modo(self):
        casa, arq = self._casa('{"config": {}}')
        os.chmod(arq, 0o660)
        self._acl_padrao_na_pasta(os.path.dirname(arq))
        with contextlib.redirect_stdout(io.StringIO()):
            sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda"])
        self.assertEqual(json.load(open(arq))["config"]["pluginsSincronizados"], ["agenda"])
        self.assertEqual(os.stat(arq).st_mode & 0o7777, 0o660)
        self.assertNotIn("system.posix_acl_access", os.listxattr(arq))

    def test_conferencia_final_recusa_sem_publicar_se_o_arquivo_novo_ficou_diferente(self):
        casa, arq = self._casa('{"config": {}}')
        os.chmod(arq, 0o660)
        antes = open(arq).read()
        original = os.fchmod
        os.fchmod = lambda fd, modo: original(fd, 0o600)
        self.addCleanup(setattr, os, "fchmod", original)
        with self.assertRaises(sl.Falha) as cm:
            sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda"])
        self.assertIn("nao ficou com o mesmo dono, grupo e modo", cm.exception.motivo)
        self.assertEqual(open(arq).read(), antes)
        self.assertEqual([f for f in os.listdir(os.path.dirname(arq)) if f.startswith(".runner.json.")], [])

    def test_controle_positivo_sem_acl_grava(self):
        casa, arq = self._casa('{"config": {}}')
        with contextlib.redirect_stdout(io.StringIO()):
            sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda"])
        self.assertEqual(json.load(open(arq))["config"], {"pluginsSincronizados": ["agenda"]})

    def test_sem_suporte_a_atributos_segue_e_outro_erro_recusa(self):
        import errno
        casa, arq = self._casa('{"config": {}}')
        original = os.listxattr
        try:
            os.listxattr = lambda *_: (_ for _ in ()).throw(OSError(errno.ENOTSUP, "sem suporte"))
            with contextlib.redirect_stdout(io.StringIO()):
                sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda"])
            self.assertEqual(json.load(open(arq))["config"], {"pluginsSincronizados": ["agenda"]})
            antes = open(arq).read()
            os.listxattr = lambda *_: (_ for _ in ()).throw(OSError(errno.EIO, "erro de disco"))
            for ensaio in (False, True):
                motivo, _ = self._motivo(casa, ensaio)
                self.assertIn("nao consegui conferir", motivo)
            self.assertEqual(open(arq).read(), antes)
        finally:
            os.listxattr = original

    def test_surrogate_solto_em_campo_alheio_grava_e_sobrevive(self):
        casa, arq = self._casa('{"config": {}, "alheio": "a\\ud800b", "nome": "S\u00e3o"}')
        saida = io.StringIO()
        with contextlib.redirect_stdout(saida):
            sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda", "--ensaio"])
        self.assertIn("[ensaio]", saida.getvalue())
        antes = open(arq, "rb").read()
        with contextlib.redirect_stdout(io.StringIO()):
            sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda"])
        dados = open(arq, "rb").read()
        self.assertIn(b"\\ud800", dados)
        self.assertEqual(json.loads(dados)["alheio"], "a\ud800b")
        self.assertEqual(json.loads(dados)["config"]["pluginsSincronizados"], ["agenda"])
        self.assertNotEqual(dados, antes)

    def test_acento_continua_legivel_no_arquivo(self):
        casa, arq = self._casa('{"config": {}, "nome": "S\u00e3o Jos\u00e9"}')
        with contextlib.redirect_stdout(io.StringIO()):
            sl.main(["--casa", casa, "--slug", "ana", "--plugins", "agenda"])
        dados = open(arq, "rb").read()
        self.assertIn("São José".encode("utf-8"), dados)
        self.assertNotIn(b"\\u00e3", dados)


class ComandoDeDiagnosticoDoClaudeJson(unittest.TestCase):
    """O comando que o agente roda (docs/AGENTE-REFERENCIA.md, "Conectores que sumiram") so imprime tamanho, tipo e tipo da chave."""
    SEGREDO = "sk-fake-SEGREDO123"

    @classmethod
    def setUpClass(cls):
        import re
        doc = open(os.path.join(AQUI, "..", "..", "docs", "AGENTE-REFERENCIA.md"), encoding="utf-8").read()
        secao = doc.split("## Conectores que sumiram", 1)[1].split("\n## ", 1)[0]
        cls.comando = re.search(r"```bash\n(.*?)\n```", secao, re.S).group(1)

    def rodar(self, conteudo=None, como_pasta=False):
        import subprocess
        home = tempfile.mkdtemp()
        alvo = os.path.join(home, ".claude.json")
        if como_pasta:
            os.mkdir(alvo)
        elif conteudo is not None:
            with open(alvo, "wb") as f:
                f.write(conteudo)
        r = subprocess.run(["bash", "-c", self.comando], capture_output=True, text=True,
                           env={"PATH": os.environ["PATH"], "HOME": home})
        self.assertNotIn("SEGREDO", r.stdout + r.stderr)
        return r.stdout + r.stderr

    def test_lista_boa_mostra_tipo_tamanho_e_chave(self):
        saida = self.rodar(b'{"claudeAiMcpEverConnected": ["claude.ai Gmail"]}')
        self.assertIn("arquivo comum", saida)
        self.assertIn("claudeAiMcpEverConnected: list", saida)
        self.assertIn("nenhum", saida)

    def test_chave_ausente_e_tipo_errado_e_item_que_nao_e_texto(self):
        self.assertIn("claudeAiMcpEverConnected: (ausente)", self.rodar(b"{}"))
        self.assertIn("claudeAiMcpEverConnected: str", self.rodar(b'{"claudeAiMcpEverConnected": "%s"}' % self.SEGREDO.encode()))
        self.assertIn("indices: [1]", self.rodar(b'{"claudeAiMcpEverConnected": ["a", 3]}'))

    def test_json_invalido_raiz_errada_grande_e_nao_comum_sem_mostrar_conteudo(self):
        self.assertIn("json: invalido", self.rodar(b'{"x": %s' % self.SEGREDO.encode()))
        self.assertIn("raiz nao e um objeto", self.rodar(b'["%s"]' % self.SEGREDO.encode()))
        self.assertIn("2097152", self.rodar(b'{"x": "' + b"a" * 2097200 + b'"}'))
        self.assertIn("NAO e arquivo comum", self.rodar(como_pasta=True))
        self.assertIn("nao consegui ver", self.rodar(None))


if __name__ == "__main__":
    unittest.main()

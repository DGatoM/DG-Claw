#!/usr/bin/env python3
"""Testes do Enter conferido do injetor (modos tiocsti e tmux), com envio simulado.

Rodar:  python3 scripts/_lib/test_inject_enter.py

07/12/2026: a rotina das 07:00 de um agente (~1.100 caracteres, modo tiocsti) ficava parada na
caixa de entrada. O texto chegava como colagem, o Enter mandado 1 s depois se perdia e o
poke so saia as 08:30, quando a injecao seguinte dava Enter. Aqui nada usa pts nem tmux de
verdade: o Enter vira uma funcao que, quando "funciona", grava a linha do usuario no
transcript, como o Claude Code faria.
"""
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import inject  # noqa: E402


def _grava(tr: Path, o: dict):
    with tr.open("a") as f:
        f.write(json.dumps(o) + "\n")


TEXTO = "Rotina de teste. Abra a fila e confira os itens produzindo hoje de manha, um por um."


class EnterSimulado:
    """Enter que se perde nas `perdidos` primeiras vezes e depois envia a mensagem."""

    def __init__(self, tr: Path, perdidos: int, texto: str = TEXTO):
        self.tr, self.perdidos, self.texto, self.chamadas = tr, perdidos, texto, 0

    def __call__(self):
        self.chamadas += 1
        if self.chamadas > self.perdidos:
            _grava(self.tr, {"type": "user", "message": {"role": "user", "content": self.texto}})


class EnterConferido(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory()
        self.tr = Path(self.d.name) / "sessao.jsonl"
        _grava(self.tr, {"type": "user", "message": {"role": "user", "content": "oi"}})
        _grava(self.tr, {"type": "assistant", "message": {"role": "assistant", "content": "ola"}})
        self.env = mock.patch.dict(os.environ, {"DGCLAW_INJECT_CONFIRM_SEC": "0.3"})
        self.env.start()

    def tearDown(self):
        self.env.stop()
        self.d.cleanup()

    def _rodar(self, enter, pode_repetir=None):
        desde = inject._marca_transcript(str(self.tr))
        err = io.StringIO()
        with redirect_stderr(err):
            r = inject.enter_conferido(enter, str(self.tr), desde, "/dev/pts/teste", TEXTO,
                                       pode_repetir=pode_repetir or (lambda: True))
        return r, err.getvalue()

    def test_primeiro_enter_funciona_nao_repete(self):
        enter = EnterSimulado(self.tr, perdidos=0)
        r, err = self._rodar(enter)
        self.assertEqual(r, inject.CONFIRMADO)
        self.assertEqual(enter.chamadas, 1, "Enter extra numa caixa vazia vira linha vazia enviada")
        self.assertEqual(err, "")

    def test_primeiro_enter_perdido_segundo_envia(self):
        enter = EnterSimulado(self.tr, perdidos=1)
        r, err = self._rodar(enter)
        self.assertEqual(r, inject.CONFIRMADO)
        self.assertEqual(enter.chamadas, 2)
        self.assertIn("tentativa extra 1 de 2", err)
        self.assertIn("confirmada", err)

    def test_nunca_confirma_para_em_tres_enters_e_avisa(self):
        enter = EnterSimulado(self.tr, perdidos=99)
        r, err = self._rodar(enter)
        self.assertEqual(r, inject.NADA)
        self.assertEqual(enter.chamadas, 3, "no maximo 2 Enters extras")
        self.assertIn("tentativa extra 2 de 2", err)

    def test_mensagem_em_blocos_de_texto_confirma(self):
        def enter():
            _grava(self.tr, {"type": "user", "message": {"role": "user", "content": [
                {"type": "text", "text": "  " + TEXTO.replace(" ", "\n", 1) + "\n"}]}})
        r, _ = self._rodar(enter)
        self.assertEqual(r, inject.CONFIRMADO)

    def test_linha_invalida_e_incerta(self):
        desde = inject._marca_transcript(str(self.tr))
        leitor = inject.LeitorTranscript(str(self.tr), desde, TEXTO)
        with self.tr.open("a") as f:
            f.write("isto nao e json\n")
        self.assertEqual(leitor.consultar(), inject.INCERTO)

    def test_resposta_alheia_nao_confirma_nem_repete(self):
        # Um turno anterior respondendo durante a espera nao prova que a rotina saiu, e
        # um Enter extra ali poderia mandar outra coisa: encerra sem repetir.
        chamadas = []

        def enter():
            chamadas.append(1)
            _grava(self.tr, {"type": "assistant", "message": {"role": "assistant", "content": "..."}})
        r, err = self._rodar(enter)
        self.assertEqual(r, inject.ALHEIO)
        self.assertEqual(len(chamadas), 1)
        self.assertIn("nao repeti", err)

    def test_transcript_removido_e_incerto(self):
        chamadas = []

        def enter():
            chamadas.append(1)
            self.tr.unlink()
        r, _ = self._rodar(enter)
        self.assertEqual(r, inject.INCERTO)
        self.assertEqual(len(chamadas), 1)

    def test_sem_prova_de_mesma_sessao_nao_repete(self):
        enter = EnterSimulado(self.tr, perdidos=99)
        r, err = self._rodar(enter, pode_repetir=lambda: False)
        self.assertEqual(r, inject.NADA)
        self.assertEqual(enter.chamadas, 1)
        self.assertIn("e a mesma", err)

    def test_sem_extras_nao_repete(self):
        enter = EnterSimulado(self.tr, perdidos=99)
        desde = inject._marca_transcript(str(self.tr))
        with redirect_stderr(io.StringIO()):
            r = inject.enter_conferido(enter, str(self.tr), desde, "tmux", TEXTO,
                                       pode_repetir=lambda: True, extras=0)
        self.assertEqual(r, inject.NADA)
        self.assertEqual(enter.chamadas, 1)

    def test_texto_concatenado_a_rascunho_nao_confirma(self):
        def enter():
            _grava(self.tr, {"type": "user", "message": {"content": "rascunho antigo " + TEXTO}})
        r, _ = self._rodar(enter)
        self.assertEqual(r, inject.ALHEIO)

    def test_resumo_de_compactacao_nao_confirma(self):
        def enter():
            _grava(self.tr, {"type": "user", "isCompactSummary": True, "message": {"content": TEXTO}})
        r, _ = self._rodar(enter)
        self.assertEqual(r, inject.ALHEIO)

    def test_arquivo_trocado_pelo_mesmo_tamanho_e_incerto(self):
        chamadas = []

        def enter():
            chamadas.append(1)
            novo = self.tr.with_suffix(".novo")
            novo.write_bytes(self.tr.read_bytes())
            os.replace(novo, self.tr)  # outro inode, mesmo tamanho
        r, _ = self._rodar(enter)
        self.assertEqual(r, inject.INCERTO)
        self.assertEqual(len(chamadas), 1)

    def test_sem_transcript_manda_um_enter_so(self):
        enter = EnterSimulado(self.tr, perdidos=99)
        err = io.StringIO()
        with redirect_stderr(err):
            r = inject.enter_conferido(enter, None, None, "/dev/pts/teste", TEXTO)
        self.assertEqual(r, inject.SEM_TRANSCRIPT)
        self.assertEqual(enter.chamadas, 1)
        self.assertIn("nao conferi", err.getvalue())

    def test_linha_que_nao_e_conversa_e_linha_pela_metade(self):
        desde = inject._marca_transcript(str(self.tr))
        leitor = inject.LeitorTranscript(str(self.tr), desde, TEXTO)
        _grava(self.tr, {"type": "file-history-snapshot"})
        self.assertEqual(leitor.consultar(), inject.NADA)
        with self.tr.open("a") as f:
            f.write('{"type": "user", "mess')
        self.assertEqual(leitor.consultar(), inject.INCERTO, "linha pela metade nao e conclusiva")
        with self.tr.open("a") as f:
            f.write('age": {"content": ' + json.dumps(TEXTO) + '}}\n')
        self.assertEqual(leitor.consultar(), inject.CONFIRMADO, "o cursor junta a linha partida")

    def test_linha_gigante_e_descartada(self):
        desde = inject._marca_transcript(str(self.tr))
        leitor = inject.LeitorTranscript(str(self.tr), desde, TEXTO)
        with mock.patch.object(inject, "LINHA_MAX", 1000), \
             mock.patch.object(inject, "LEITURA_POR_VEZ", 300):
            _grava(self.tr, {"type": "assistant", "x": "y" * 5000})
            self.assertEqual(leitor.consultar(), inject.INCERTO, "linha descartada nao e conclusiva")
            _grava(self.tr, {"type": "user", "message": {"content": TEXTO}})
            self.assertEqual(leitor.consultar(), inject.CONFIRMADO)

    def test_orcamento_de_leitura(self):
        desde = inject._marca_transcript(str(self.tr))
        leitor = inject.LeitorTranscript(str(self.tr), desde, TEXTO)
        with mock.patch.object(inject, "LEITURA_ORCAMENTO", 100):
            _grava(self.tr, {"type": "file-history-snapshot", "x": "y" * 500})
            self.assertEqual(leitor.consultar(), inject.INCERTO)

    def test_rollout_do_codex(self):
        desde = inject._marca_transcript(str(self.tr))
        leitor = inject.LeitorTranscript(str(self.tr), desde, TEXTO)
        _grava(self.tr, {"type": "event_msg", "payload": {"type": "user_message", "message": TEXTO}})
        self.assertEqual(leitor.consultar(), inject.CONFIRMADO)


class Janela(unittest.TestCase):
    def test_valores_invalidos_viram_o_padrao(self):
        for v in ("inf", "nan", "-1", "0", "999", "abc", ""):
            with mock.patch.dict(os.environ, {"DGCLAW_INJECT_CONFIRM_SEC": v}):
                self.assertEqual(inject._janela_conferencia(), inject.CONFERENCIA_PADRAO_S, v)

    def test_valor_valido(self):
        with mock.patch.dict(os.environ, {"DGCLAW_INJECT_CONFIRM_SEC": "2.5"}):
            self.assertEqual(inject._janela_conferencia(), 2.5)


class BuscaDoTranscript(unittest.TestCase):
    def test_fifo_e_atalho_sao_ignorados(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            os.mkfifo(d / "fifo.jsonl")
            (d / "quebrado.jsonl").symlink_to(d / "nao-existe")
            boa = d / "boa.jsonl"
            _grava(boa, {"customTitle": "dgclaw-teste"})
            (d / "atalho.jsonl").symlink_to(boa)
            self.assertEqual(inject._find_live_transcript(d, "dgclaw-teste"), boa)
            self.assertIsNone(inject._abrir_regular(d / "fifo.jsonl"))
            self.assertIsNone(inject._abrir_regular(d / "atalho.jsonl"))


class EsperaProporcional(unittest.TestCase):
    def test_texto_curto_mantem_um_segundo(self):
        self.assertAlmostEqual(inject.espera_antes_do_enter("oi"), 1.0, places=1)

    def test_texto_longo_espera_mais(self):
        self.assertGreaterEqual(inject.espera_antes_do_enter("a" * 1100), 3.0)

    def test_teto(self):
        self.assertEqual(inject.espera_antes_do_enter("a" * 100000), inject.ENTER_ESPERA_MAX_S)


class MainTiocsti(unittest.TestCase):
    """O main() no modo tiocsti: texto, espera proporcional e Enter conferido."""

    def _main(self, perdidos_iniciais, mesma=True):
        with tempfile.TemporaryDirectory() as d:
            tr = Path(d) / "sessao.jsonl"
            _grava(tr, {"type": "assistant", "message": {"role": "assistant", "content": "ola"}})
            enviados = []
            perdidos = {"n": perdidos_iniciais}
            texto = "rotina longa " * 100

            def falso_tiocsti(fd, t):
                enviados.append(t)
                if t == "\r":
                    if perdidos["n"]:
                        perdidos["n"] -= 1
                    else:
                        _grava(tr, {"type": "user", "message": {"role": "user", "content": texto}})

            err = io.StringIO()
            codigo = 0
            with mock.patch.object(inject, "resolve_mode", return_value="tiocsti"), \
                 mock.patch.object(inject, "find_pts", return_value=(123, "/dev/pts/9")), \
                 mock.patch.object(inject, "live_transcript", return_value=str(tr)), \
                 mock.patch.object(inject, "_abrir_pts", return_value=os.open(os.devnull, os.O_WRONLY)), \
                 mock.patch.object(inject, "_tiocsti_fd", side_effect=falso_tiocsti), \
                 mock.patch.object(inject, "mesma_sessao_tiocsti", return_value=mesma), \
                 mock.patch.object(inject, "lock_key", return_value="teste"), \
                 mock.patch.object(inject, "acquire_lock", return_value=open(os.devnull, "w")), \
                 mock.patch.object(inject.fcntl, "flock"), \
                 mock.patch.object(inject.time, "sleep") as dormir, \
                 mock.patch.dict(os.environ, {"DGCLAW_INJECT_CONFIRM_SEC": "0.2"}), \
                 mock.patch.object(sys, "argv", ["inject.py", "--slug", "teste", texto]), \
                 redirect_stderr(err):
                try:
                    inject.main()
                except SystemExit as e:
                    codigo = e.code
            esperas = [c.args[0] for c in dormir.call_args_list]
            return texto, enviados, esperas, err.getvalue(), codigo

    def test_fluxo_completo_com_enter_perdido(self):
        texto, enviados, esperas, err, codigo = self._main(1)
        self.assertEqual(codigo, 0)
        self.assertEqual(enviados, [texto, "\r", "\r"])
        self.assertIn(inject.espera_antes_do_enter(texto), esperas)
        self.assertIn("injetado em /dev/pts/9", err)

    def test_nunca_confirma_sai_com_codigo_proprio(self):
        texto, enviados, _, err, codigo = self._main(99)
        self.assertEqual(codigo, inject.EXIT_ENVIO_INCERTO)
        self.assertEqual(enviados, [texto, "\r", "\r", "\r"])
        self.assertNotIn("injetado em", err)
        self.assertIn("ENVIO NAO CONFIRMADO", err)

    def test_sessao_trocada_nao_repete(self):
        texto, enviados, _, err, codigo = self._main(99, mesma=False)
        self.assertEqual(codigo, inject.EXIT_ENVIO_INCERTO)
        self.assertEqual(enviados, [texto, "\r"])




class MesmaSessao(unittest.TestCase):
    def test_pid_ou_pts_diferente(self):
        with mock.patch.object(inject, "find_pts", return_value=(999, "/dev/pts/9")):
            self.assertFalse(inject.mesma_sessao_tiocsti("x", 123, "/dev/pts/9", __file__))

    def test_transcript_mais_velho_que_o_processo(self):
        with tempfile.TemporaryDirectory() as d:
            tr = Path(d) / "velho.jsonl"
            tr.write_text("{}\n")
            os.utime(tr, (1, 1))
            with mock.patch.object(inject, "find_pts", return_value=(os.getpid(), "/dev/pts/9")), \
                 mock.patch.object(inject, "sem_terminal_humano", return_value=True):
                self.assertFalse(inject.mesma_sessao_tiocsti("x", os.getpid(), "/dev/pts/9", str(tr)))
                os.utime(tr, None)
                self.assertTrue(inject.mesma_sessao_tiocsti("x", os.getpid(), "/dev/pts/9", str(tr)))

    def test_sessao_num_terminal_de_verdade_nao_repete(self):
        # Este processo de teste nao roda dentro de `script` com stdin /dev/null.
        with mock.patch.object(inject, "find_pts", return_value=(os.getpid(), "/dev/pts/9")):
            self.assertFalse(inject.mesma_sessao_tiocsti("x", os.getpid(), "/dev/pts/9", __file__))


class SemTerminalHumano(unittest.TestCase):
    def test_script_com_stdin_dev_null(self):
        arvore = {10: 9, 9: 8}
        nomes = {9: "bash", 8: "script"}
        with mock.patch.object(inject, "_ppid", side_effect=lambda p: arvore.get(p)), \
             mock.patch.object(inject.Path, "read_text", lambda self: nomes[int(self.parts[2])] + "\n"), \
             mock.patch.object(inject.os, "readlink", return_value="/dev/null"):
            self.assertTrue(inject.sem_terminal_humano(10))
        with mock.patch.object(inject, "_ppid", side_effect=lambda p: arvore.get(p)), \
             mock.patch.object(inject.Path, "read_text", lambda self: nomes[int(self.parts[2])] + "\n"), \
             mock.patch.object(inject.os, "readlink", return_value="/dev/pts/3"):
            self.assertFalse(inject.sem_terminal_humano(10))

    def test_sem_script_na_arvore(self):
        with mock.patch.object(inject, "_ppid", return_value=1):
            self.assertFalse(inject.sem_terminal_humano(10))


class Rodada3(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory()
        self.tr = Path(self.d.name) / "sessao.jsonl"
        _grava(self.tr, {"type": "assistant", "message": {"content": "ola"}})

    def tearDown(self):
        self.d.cleanup()

    def _leitor(self):
        return inject.LeitorTranscript(str(self.tr), inject._marca_transcript(str(self.tr)), TEXTO)

    def test_fila_do_tui_conta_como_atividade(self):
        for linha in ({"type": "queue-operation", "operation": "enqueue", "content": TEXTO},
                      {"type": "attachment", "attachment": {"type": "queued_command", "prompt": TEXTO}}):
            leitor = self._leitor()
            _grava(self.tr, linha)
            self.assertEqual(leitor.consultar(), inject.ALHEIO, linha)

    def test_formas_estranhas_viram_incerto(self):
        for linha in ({"type": "user", "message": "texto solto"},
                      {"type": "user", "message": {"content": [{"type": "text", "text": None}]}},
                      {"type": "user", "message": {"content": ["x"]}},
                      {"type": "event_msg", "payload": {"type": "user_message", "message": 3}}):
            leitor = self._leitor()
            _grava(self.tr, linha)
            self.assertEqual(leitor.consultar(), inject.INCERTO, linha)

    def test_marca_falhou_com_caminho_conhecido_e_incerto(self):
        chamadas = []
        with redirect_stderr(io.StringIO()):
            r = inject.enter_conferido(lambda: chamadas.append(1), str(self.tr), None, "pts", TEXTO,
                                       pode_repetir=lambda: True)
        self.assertEqual(r, inject.INCERTO)
        self.assertEqual(len(chamadas), 1)

    def test_cabecalho_grande_mais_novo_impede_escolher_historico(self):
        d = Path(self.d.name)
        velho = d / "velho.jsonl"
        _grava(velho, {"customTitle": "dgclaw-x"})
        os.utime(velho, (1000, 1000))
        novo = d / "novo.jsonl"
        _grava(novo, {"type": "summary", "x": "y" * (inject.CABECALHO_MAX + 10)})
        _grava(novo, {"customTitle": "dgclaw-x"})
        with redirect_stderr(io.StringIO()):
            self.assertIsNone(inject._find_live_transcript(d, "dgclaw-x"))
        novo.unlink()
        self.assertEqual(inject._find_live_transcript(d, "dgclaw-x"), velho)


if __name__ == "__main__":
    unittest.main(verbosity=2)

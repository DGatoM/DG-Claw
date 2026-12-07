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


class EnterSimulado:
    """Enter que se perde nas `perdidos` primeiras vezes e depois envia a mensagem."""

    def __init__(self, tr: Path, perdidos: int):
        self.tr, self.perdidos, self.chamadas = tr, perdidos, 0

    def __call__(self):
        self.chamadas += 1
        if self.chamadas > self.perdidos:
            _grava(self.tr, {"type": "user", "message": {"role": "user", "content": "poke"}})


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

    def _rodar(self, perdidos):
        desde = inject._marca_transcript(str(self.tr))
        enter = EnterSimulado(self.tr, perdidos)
        err = io.StringIO()
        with redirect_stderr(err):
            ok = inject.enter_conferido(enter, str(self.tr), desde, "/dev/pts/teste")
        return ok, enter.chamadas, err.getvalue()

    def test_primeiro_enter_funciona_nao_repete(self):
        ok, chamadas, err = self._rodar(perdidos=0)
        self.assertTrue(ok)
        self.assertEqual(chamadas, 1, "Enter extra numa caixa vazia vira linha vazia enviada")
        self.assertEqual(err, "")

    def test_primeiro_enter_perdido_segundo_envia(self):
        ok, chamadas, err = self._rodar(perdidos=1)
        self.assertTrue(ok)
        self.assertEqual(chamadas, 2)
        self.assertIn("tentativa extra 1 de 2", err)
        self.assertIn("confirmada", err)

    def test_nunca_confirma_para_em_tres_enters_e_avisa(self):
        ok, chamadas, err = self._rodar(perdidos=99)
        self.assertFalse(ok)
        self.assertEqual(chamadas, 3, "no maximo 2 Enters extras")
        self.assertIn("AVISO", err)

    def test_sem_transcript_manda_um_enter_so(self):
        enter = EnterSimulado(self.tr, perdidos=99)
        err = io.StringIO()
        with redirect_stderr(err):
            ok = inject.enter_conferido(enter, None, None, "/dev/pts/teste")
        self.assertFalse(ok)
        self.assertEqual(enter.chamadas, 1)
        self.assertIn("nao conferi", err.getvalue())

    def test_turno_em_voo_conta_como_envio(self):
        # Sessao respondendo: o texto entra na fila do TUI. Linha de assistant nova basta
        # para nao repetir o Enter.
        desde = inject._marca_transcript(str(self.tr))
        _grava(self.tr, {"type": "assistant", "message": {"role": "assistant", "content": "..."}})
        self.assertTrue(inject.envio_apareceu(str(self.tr), desde))

    def test_linha_que_nao_e_conversa_nao_conta(self):
        desde = inject._marca_transcript(str(self.tr))
        _grava(self.tr, {"type": "file-history-snapshot"})
        with self.tr.open("a") as f:
            f.write('{"type": "user", "mess')  # linha pela metade
        self.assertFalse(inject.envio_apareceu(str(self.tr), desde))

    def test_rollout_do_codex(self):
        desde = inject._marca_transcript(str(self.tr))
        _grava(self.tr, {"type": "event_msg", "payload": {"type": "user_message", "message": "x"}})
        self.assertTrue(inject.envio_apareceu(str(self.tr), desde))


class EsperaProporcional(unittest.TestCase):
    def test_texto_curto_mantem_um_segundo(self):
        self.assertAlmostEqual(inject.espera_antes_do_enter("oi"), 1.0, places=1)

    def test_texto_longo_espera_mais(self):
        self.assertGreaterEqual(inject.espera_antes_do_enter("a" * 1100), 3.0)

    def test_teto(self):
        self.assertEqual(inject.espera_antes_do_enter("a" * 100000), inject.ENTER_ESPERA_MAX_S)


class MainTiocsti(unittest.TestCase):
    """O main() no modo tiocsti: texto, espera proporcional e Enter conferido."""

    def test_fluxo_completo_com_enter_perdido(self):
        with tempfile.TemporaryDirectory() as d:
            tr = Path(d) / "sessao.jsonl"
            _grava(tr, {"type": "assistant", "message": {"role": "assistant", "content": "ola"}})
            enviados = []
            perdidos = {"n": 1}

            def falso_tiocsti(pts, texto):
                enviados.append(texto)
                if texto == "\r":
                    if perdidos["n"]:
                        perdidos["n"] -= 1
                    else:
                        _grava(tr, {"type": "user", "message": {"role": "user", "content": "x"}})

            texto = "rotina " * 200
            err = io.StringIO()
            with mock.patch.object(inject, "resolve_mode", return_value="tiocsti"), \
                 mock.patch.object(inject, "find_pts", return_value=(123, "/dev/pts/9")), \
                 mock.patch.object(inject, "live_transcript", return_value=str(tr)), \
                 mock.patch.object(inject, "_inject_tiocsti", side_effect=falso_tiocsti), \
                 mock.patch.object(inject, "lock_key", return_value="teste"), \
                 mock.patch.object(inject, "acquire_lock", return_value=open(os.devnull, "w")), \
                 mock.patch.object(inject.fcntl, "flock"), \
                 mock.patch.object(inject.time, "sleep") as dormir, \
                 mock.patch.dict(os.environ, {"DGCLAW_INJECT_CONFIRM_SEC": "0.2"}), \
                 mock.patch.object(sys, "argv", ["inject.py", "--slug", "teste", texto]), \
                 redirect_stderr(err):
                # _aguardar_envio usa time.sleep: com sleep falso o laco gira ate o prazo
                inject.main()
            self.assertEqual(enviados[0], texto)
            self.assertEqual(enviados[1:], ["\r", "\r"])
            esperas = [c.args[0] for c in dormir.call_args_list]
            self.assertIn(inject.espera_antes_do_enter(texto), esperas)
            self.assertIn("injetado em /dev/pts/9", err.getvalue())


if __name__ == "__main__":
    unittest.main(verbosity=2)

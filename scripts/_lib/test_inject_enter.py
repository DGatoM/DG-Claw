#!/usr/bin/env python3
"""Testes do Enter conferido do injetor (modos tiocsti e tmux), com envio simulado.

Rodar:  python3 scripts/_lib/test_inject_enter.py

07/12/2026: a rotina das 07:00 de um agente (~1.100 caracteres, modo tiocsti) ficava parada
na caixa de entrada. O texto chegava como colagem, o Enter mandado 1 s depois se perdia e o
poke so saia as 08:30, quando a injecao seguinte dava Enter. Agora a espera e proporcional ao
tamanho e o transcript confirma o envio; nao ha Enter extra automatico. Aqui nada usa pts
nem tmux de verdade: o Enter vira uma funcao que grava (ou nao) a linha no transcript.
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

TEXTO = "Rotina de teste. Abra a fila e confira os itens produzindo hoje de manha, um por um."


def _grava(tr: Path, o: dict):
    with tr.open("a") as f:
        f.write(json.dumps(o) + "\n")


def _usuario(texto):
    return {"type": "user", "message": {"role": "user", "content": texto}}


class Base(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory()
        self.tr = Path(self.d.name) / "sessao.jsonl"
        _grava(self.tr, _usuario("oi"))
        _grava(self.tr, {"type": "assistant", "message": {"role": "assistant", "content": "ola"}})
        self.env = mock.patch.dict(os.environ, {"DGCLAW_INJECT_CONFIRM_SEC": "0.3"})
        self.env.start()
        self.minimo = mock.patch.object(inject, "CONFERENCIA_MIN_S", 0.1)  # teste rapido
        self.minimo.start()

    def tearDown(self):
        self.minimo.stop()
        self.env.stop()
        self.d.cleanup()

    def marca(self):
        return inject._marca_transcript(str(self.tr))

    def leitor(self):
        return inject.LeitorTranscript(str(self.tr), self.marca(), TEXTO)

    def conferir(self, enter):
        chamadas = []

        def mandar():
            chamadas.append(1)
            enter()
        marca = self.marca()
        err = io.StringIO()
        with redirect_stderr(err):
            r = inject.enter_conferido(mandar, str(self.tr), marca, "/dev/pts/teste", TEXTO)
        self.assertEqual(len(chamadas), 1, "nunca ha Enter extra")
        return r, err.getvalue()


class EnterConferido(Base):
    def test_enter_funciona(self):
        r, err = self.conferir(lambda: _grava(self.tr, _usuario(TEXTO)))
        self.assertEqual(r, inject.CONFIRMADO)
        self.assertEqual(err, "")

    def test_enter_perdido_avisa_e_nao_repete(self):
        r, err = self.conferir(lambda: None)
        self.assertEqual(r, inject.NADA)
        self.assertIn("AVISO", err)
        self.assertIn("Nao reenvie", err)

    def test_mensagem_em_blocos_e_espacos_diferentes(self):
        def enter():
            _grava(self.tr, {"type": "user", "message": {"content": [
                {"type": "text", "text": "  " + TEXTO.replace(" ", "\n", 1) + "\n"}]}})
        self.assertEqual(self.conferir(enter)[0], inject.CONFIRMADO)

    def test_texto_concatenado_a_rascunho_nao_confirma(self):
        r, _ = self.conferir(lambda: _grava(self.tr, _usuario("rascunho antigo " + TEXTO)))
        self.assertEqual(r, inject.ALHEIO)

    def test_resumo_de_compactacao_nao_confirma(self):
        def enter():
            _grava(self.tr, {"type": "user", "isCompactSummary": True, "message": {"content": TEXTO}})
        self.assertEqual(self.conferir(enter)[0], inject.ALHEIO)

    def test_turno_em_voo_e_alheio(self):
        def enter():
            _grava(self.tr, {"type": "assistant", "message": {"role": "assistant", "content": "..."}})
        r, err = self.conferir(enter)
        self.assertEqual(r, inject.ALHEIO)
        self.assertIn("envio nao confirmado", err)
        self.assertNotIn("fila", err, "sem evidencia de fila, nao promete entrega")

    def test_aviso_manda_conferir_a_caixa_antes_do_enter(self):
        _, err = self.conferir(lambda: None)
        self.assertIn("exatamente esta mensagem", err)
        self.assertIn("pedido de permissao", err)

    def test_erro_ao_procurar_transcript_nao_impede_digitar(self):
        err = io.StringIO()
        with mock.patch.object(inject, "live_transcript", side_effect=RuntimeError("ciclo")), \
             redirect_stderr(err):
            self.assertIsNone(inject._transcript_opcional("x", "dgclaw-x"))
        self.assertIn("sigo sem conferencia", err.getvalue())

    def test_transcript_removido_e_incerto(self):
        self.assertEqual(self.conferir(lambda: self.tr.unlink())[0], inject.INCERTO)

    def test_arquivo_trocado_pelo_mesmo_tamanho_e_incerto(self):
        def enter():
            novo = self.tr.with_suffix(".novo")
            novo.write_bytes(self.tr.read_bytes())
            os.replace(novo, self.tr)  # outro inode, mesmo tamanho
        self.assertEqual(self.conferir(enter)[0], inject.INCERTO)

    def test_sem_transcript(self):
        err = io.StringIO()
        with redirect_stderr(err):
            r = inject.enter_conferido(lambda: None, None, None, "pts", TEXTO)
        self.assertEqual(r, inject.SEM_TRANSCRIPT)
        self.assertIn("nao conferi", err.getvalue())

    def test_marca_falhou_com_caminho_conhecido(self):
        with redirect_stderr(io.StringIO()):
            r = inject.enter_conferido(lambda: None, str(self.tr), None, "pts", TEXTO)
        self.assertEqual(r, inject.INCERTO)


class Leitor(Base):
    def test_fila_e_eventos_do_tui_sao_atividade(self):
        for linha in ({"type": "queue-operation", "operation": "enqueue", "content": TEXTO},
                      {"type": "queue-operation", "operation": "dequeue"},
                      {"type": "attachment", "attachment": {"type": "queued_command", "prompt": TEXTO}},
                      {"type": "system", "subtype": "compact_boundary"},
                      {"type": "system", "subtype": "local_command"},
                      {"type": "system", "subtype": "stop_hook_summary"},
                      {"type": "system", "subtype": "turn_duration"},
                      {"type": "tipo-que-ainda-nao-existe"}):
            leitor = self.leitor()
            _grava(self.tr, linha)
            self.assertEqual(leitor.consultar(), inject.ALHEIO, linha)

    def test_formas_estranhas_viram_incerto(self):
        for linha in ({"type": "user", "message": "texto solto"},
                      {"type": "user", "message": {"content": [{"type": "text", "text": None}]}},
                      {"type": "user", "message": {"content": ["x"]}},
                      {"type": "event_msg", "payload": {"type": "user_message", "message": 3}}):
            leitor = self.leitor()
            _grava(self.tr, linha)
            self.assertEqual(leitor.consultar(), inject.INCERTO, linha)

    def test_linha_invalida_e_incerta(self):
        leitor = self.leitor()
        with self.tr.open("a") as f:
            f.write("isto nao e json\n")
        self.assertEqual(leitor.consultar(), inject.INCERTO)

    def test_linha_pela_metade_e_cursor(self):
        leitor = self.leitor()
        _grava(self.tr, {"type": "file-history-snapshot"})
        self.assertEqual(leitor.consultar(), inject.NADA)
        with self.tr.open("a") as f:
            f.write('{"type": "user", "mess')
        self.assertEqual(leitor.consultar(), inject.INCERTO)
        with self.tr.open("a") as f:
            f.write('age": {"content": ' + json.dumps(TEXTO) + '}}\n')
        self.assertEqual(leitor.consultar(), inject.CONFIRMADO, "o cursor junta a linha partida")

    def test_linha_gigante_e_descartada(self):
        leitor = self.leitor()
        with mock.patch.object(inject, "LINHA_MAX", 1000), \
             mock.patch.object(inject, "LEITURA_POR_VEZ", 300):
            _grava(self.tr, {"type": "assistant", "x": "y" * 5000})
            self.assertEqual(leitor.consultar(), inject.INCERTO)
            _grava(self.tr, _usuario(TEXTO))
            self.assertEqual(leitor.consultar(), inject.CONFIRMADO)

    def test_orcamento_de_leitura(self):
        leitor = self.leitor()
        with mock.patch.object(inject, "LEITURA_ORCAMENTO", 100):
            _grava(self.tr, {"type": "file-history-snapshot", "x": "y" * 500})
            self.assertEqual(leitor.consultar(), inject.INCERTO)

    def test_rollout_do_codex(self):
        leitor = self.leitor()
        _grava(self.tr, {"type": "event_msg", "payload": {"type": "user_message", "message": TEXTO}})
        self.assertEqual(leitor.consultar(), inject.CONFIRMADO)


class Janela(unittest.TestCase):
    def test_valores_invalidos_viram_o_padrao(self):
        for v in ("inf", "nan", "-1", "0", "0.1", "1.9", "999", "abc", ""):
            with mock.patch.dict(os.environ, {"DGCLAW_INJECT_CONFIRM_SEC": v}):
                self.assertEqual(inject._janela_conferencia(), inject.CONFERENCIA_PADRAO_S, v)

    def test_valor_valido(self):
        with mock.patch.dict(os.environ, {"DGCLAW_INJECT_CONFIRM_SEC": "2.5"}):
            self.assertEqual(inject._janela_conferencia(), 2.5)


class EsperaProporcional(unittest.TestCase):
    def test_texto_curto_mantem_um_segundo(self):
        self.assertAlmostEqual(inject.espera_antes_do_enter("oi"), 1.0, places=1)

    def test_texto_longo_espera_mais(self):
        self.assertGreaterEqual(inject.espera_antes_do_enter("a" * 1100), 3.0)

    def test_teto(self):
        self.assertEqual(inject.espera_antes_do_enter("a" * 100000), inject.ENTER_ESPERA_MAX_S)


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

    def test_primeira_linha_grande_nao_esconde_o_titulo(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            tr = d / "sessao.jsonl"
            _grava(tr, {"type": "summary", "x": "y" * (inject.CABECALHO_MAX * 3)})
            _grava(tr, {"customTitle": "dgclaw-x"})
            self.assertEqual(inject._find_live_transcript(d, "dgclaw-x"), tr)

    def test_cabecalho_grande_mais_novo_impede_escolher_historico(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            velho = d / "velho.jsonl"
            _grava(velho, {"customTitle": "dgclaw-x"})
            os.utime(velho, (1000, 1000))
            novo = d / "novo.jsonl"
            _grava(novo, {"type": "summary", "x": "y" * 5000})
            _grava(novo, {"customTitle": "dgclaw-x"})
            with mock.patch.object(inject, "CABECALHO_ORCAMENTO", 1000), \
                 redirect_stderr(io.StringIO()):
                self.assertIsNone(inject._find_live_transcript(d, "dgclaw-x"))
            novo.unlink()
            self.assertEqual(inject._find_live_transcript(d, "dgclaw-x"), velho)


class MainTiocsti(unittest.TestCase):
    """O main() no modo tiocsti: texto, espera proporcional, UM Enter e o codigo de saida."""

    def _main(self, enter_funciona):
        with tempfile.TemporaryDirectory() as d:
            tr = Path(d) / "sessao.jsonl"
            _grava(tr, {"type": "assistant", "message": {"role": "assistant", "content": "ola"}})
            enviados = []
            texto = "rotina longa " * 100

            def falso_tiocsti(pts, t):
                enviados.append(t)
                if t == "\r" and enter_funciona:
                    _grava(tr, _usuario(texto))

            err = io.StringIO()
            codigo = 0
            with mock.patch.object(inject, "resolve_mode", return_value="tiocsti"), \
                 mock.patch.object(inject, "find_pts", return_value=("123", "/dev/pts/9")), \
                 mock.patch.object(inject, "live_transcript", return_value=str(tr)), \
                 mock.patch.object(inject, "_inject_tiocsti", side_effect=falso_tiocsti), \
                 mock.patch.object(inject, "lock_key", return_value="teste"), \
                 mock.patch.object(inject, "acquire_lock", return_value=open(os.devnull, "w")), \
                 mock.patch.object(inject.fcntl, "flock"), \
                 mock.patch.object(inject.time, "sleep") as dormir, \
                 mock.patch.dict(os.environ, {"DGCLAW_INJECT_CONFIRM_SEC": "0.2"}), \
                 mock.patch.object(inject, "CONFERENCIA_MIN_S", 0.1), \
                 mock.patch.object(sys, "argv", ["inject.py", "--slug", "teste", texto]), \
                 redirect_stderr(err):
                try:
                    inject.main()
                except SystemExit as e:
                    codigo = e.code
            esperas = [c.args[0] for c in dormir.call_args_list]
            return texto, enviados, esperas, err.getvalue(), codigo

    def test_envio_confirmado(self):
        texto, enviados, esperas, err, codigo = self._main(True)
        self.assertEqual(codigo, 0)
        self.assertEqual(enviados, [texto, "\r"])
        self.assertIn(inject.espera_antes_do_enter(texto), esperas)
        self.assertIn("injetado em /dev/pts/9", err)

    def test_enter_perdido_avisa_no_log_sem_repetir(self):
        # Codigo de saida igual ao da main (0): o resultado vai no log, nao no codigo.
        texto, enviados, _, err, codigo = self._main(False)
        self.assertEqual(codigo, 0)
        self.assertEqual(enviados, [texto, "\r"])
        self.assertIn("AVISO", err)
        self.assertIn("ENVIO NAO CONFIRMADO", err)

    def test_envio_confirmado_aparece_no_log(self):
        _, _, _, err, _ = self._main(True)
        self.assertIn("envio confirmado no transcript", err)


if __name__ == "__main__":
    unittest.main(verbosity=2)

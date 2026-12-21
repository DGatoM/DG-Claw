#!/usr/bin/env python3
"""Testes da checagem de vida do runner no watchdog: com a vida esperando/reiniciando/congelado o
watchdog nao reinicia, e com `desistiu` nao reinicia e avisa o dono uma vez por incidente.

Nada aqui toca agente de verdade: o card e simulado e o aviso ao dono e um registrador.

Rodar:  python3 scripts/_lib/test_watchdog_vida.py
"""
import importlib.util
import sys
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

AQUI = Path(__file__).resolve().parent
SCRIPTS = AQUI.parent
sys.path.insert(0, str(AQUI))
sys.path.insert(0, str(SCRIPTS))

wspec = importlib.util.spec_from_file_location("watchdog_vida_mod", SCRIPTS / "watchdog.py")
wd = importlib.util.module_from_spec(wspec)
wspec.loader.exec_module(wd)


def _vida(situacao, causa="caiu", tentativas=3, em=None):
    em = int(time.time() * 1000) if em is None else em
    return {"situacao": situacao, "causa": causa, "codigo": None, "sinal": 9, "tentativas": tentativas,
            "maximo": 3, "proximaEm": None, "em": em}


class VidaNoWatchdog(unittest.TestCase):
    def _cuidar(self, card, state=None, avisa=True, pede_seguro=False):
        with tempfile.TemporaryDirectory() as d:
            ctx = {"state": {} if state is None else state, "state_path": Path(d) / ".watchdog-state.json",
                   "now": datetime.now(timezone.utc)}
            avisos = []
            with mock.patch.object(wd, "do_restart", side_effect=AssertionError("nunca deve reiniciar")), \
                 mock.patch.object(wd, "attempt_restart", side_effect=AssertionError("nunca deve reiniciar")), \
                 mock.patch.object(wd, "notify_owner", side_effect=lambda m: avisos.append(m) or avisa):
                r = wd.cuidar_da_vida(card, ctx, pede_seguro)
            return r, avisos, ctx["state"]

    def test_esperando_reiniciando_e_congelado_nao_reiniciam_nem_avisam(self):
        for sit in ("esperando", "reiniciando", "congelado"):
            (tratado, verdict), avisos, _ = self._cuidar({"status": "resumable", "vida": _vida(sit)})
            self.assertTrue(tratado, sit)
            self.assertIn("nao reiniciei", verdict)
            self.assertEqual(avisos, [], sit)

    def test_desistiu_avisa_uma_vez_por_incidente_sem_reiniciar(self):
        state = {}
        card = {"status": "resumable", "vida": _vida("desistiu", em=1000)}
        (tratado, verdict), avisos, state = self._cuidar(card, state)
        self.assertTrue(tratado)
        self.assertIn("avisei o dono", verdict)
        self.assertEqual(len(avisos), 1)
        self.assertIn("3 tentativas", avisos[0])
        self.assertIn("Reiniciar", avisos[0])
        self.assertEqual(state["vida_desistiu_avisada"], 1000)
        # Mesma rodada de novo, mesmo incidente: nao avisa outra vez.
        (tratado, verdict), avisos, state = self._cuidar(card, state)
        self.assertTrue(tratado)
        self.assertEqual(avisos, [])
        self.assertIn("ja avisado", verdict)
        # Outro incidente (outro `em`): avisa de novo.
        (_t, _v), avisos, state = self._cuidar({"status": "resumable", "vida": _vida("desistiu", em=2000)}, state)
        self.assertEqual(len(avisos), 1)
        self.assertEqual(state["vida_desistiu_avisada"], 2000)

    def test_aviso_que_nao_saiu_nao_marca_o_incidente(self):
        (tratado, verdict), avisos, state = self._cuidar({"vida": _vida("desistiu")}, avisa=False)
        self.assertTrue(tratado)
        self.assertIn("NAO saiu", verdict)
        self.assertNotIn("vida_desistiu_avisada", state)

    def test_auto_recovery_off_no_runner_tem_aviso_proprio(self):
        (_t, _v), avisos, _s = self._cuidar({"vida": _vida("desistiu", tentativas=0)})
        self.assertIn("auto-recovery esta desligado", avisos[0])

    def test_causa_e_lista_fechada_texto_de_fora_nao_vai_para_o_aviso(self):
        card = {"vida": dict(_vida("desistiu"), causa="mcp__segredo__x")}
        (_t, _v), avisos, _s = self._cuidar(card)
        self.assertNotIn("segredo", avisos[0])

    def test_em_invalido_nao_derruba_o_watchdog(self):
        for em in ("abc", None, [1]):
            (tratado, _v), avisos, state = self._cuidar({"vida": dict(_vida("desistiu"), em=em)})
            self.assertTrue(tratado)
            self.assertEqual(len(avisos), 1)
            self.assertEqual(state["vida_desistiu_avisada"], 0)

    def test_runner_novo_cuida_quando_ha_vida_ou_a_sessao_esta_parada(self):
        self.assertTrue(wd._runner_cuida_da_vida({"status": "stopped", "vida": None}))
        self.assertTrue(wd._runner_cuida_da_vida({"status": "resumable", "vida": None}))
        self.assertTrue(wd._runner_cuida_da_vida({"status": "errored", "vida": _vida("desistiu")}))
        self.assertFalse(wd._runner_cuida_da_vida({"status": "errored", "vida": None}),
                         "errored sem vida (preparo-falhou): o runner nao reinicia, vale o comportamento antigo")
        self.assertFalse(wd._runner_cuida_da_vida({"status": "stopped"}), "runner antigo: sem a chave")
        self.assertFalse(wd._runner_cuida_da_vida(None), "sem card (servico fora do ar)")

    def _rodada(self, card, diag):
        """A rodada completa do watchdog com tudo de fora simulado; qualquer tentativa de reiniciar falha o teste."""
        with tempfile.TemporaryDirectory() as d:
            logs = Path(d) / "logs"
            proibido = AssertionError("nenhum reinicio pode acontecer")
            alvos = {n: mock.patch.object(wd, n, side_effect=proibido) for n in ("do_restart", "attempt_restart")}
            alvos.update({
                "ws": mock.patch.object(wd, "resolve_workspace", return_value=Path(d)),
                "slug": mock.patch.object(wd, "resolve_slug", return_value="ag"),
                "svc": mock.patch.object(wd, "resolve_service", return_value="dgclaw-ag"),
                "sess": mock.patch.object(wd, "resolve_session_dir", return_value=Path(d)),
                "logs": mock.patch.object(wd, "resolve_logs_dir", return_value=logs),
                "en": mock.patch.object(wd, "service_is_enabled", return_value=True),
                "nome": mock.patch.object(wd.inject, "channel_name", return_value="ag"),
                "modo": mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"),
                "card": mock.patch.object(wd.inject, "_bunker_estado", return_value=card),
                "diag": mock.patch.object(wd.saude_sessao, "diagnosticar", return_value=(diag, {})),
                "pulso": mock.patch.object(wd, "pulso_write"),
                "marca": mock.patch.object(wd.reinicio, "ler_marca", return_value=None),
                "notif": mock.patch.object(wd, "notify_owner", return_value=True),
            })
            for n in ("reiniciar_seguro", "reiniciar_normal"):
                if hasattr(wd.reinicio, n):
                    alvos["r_" + n] = mock.patch.object(wd.reinicio, n, side_effect=proibido)
            ativos = [m.start() for m in alvos.values()]
            try:
                veredito = wd.rodada()
            finally:
                mock.patch.stopall()
            return veredito, (logs / "saude.json").exists()

    def test_rodada_completa_sessao_parada_com_runner_novo_nao_reinicia_nem_por_diagnostico_de_saude(self):
        # resumable + vida null (parada pedida), com um diagnostico que antes levava a reiniciar.
        for diag in ({"estado": "inativo", "tipo": "contexto_cheio", "frase": "x"},
                     {"estado": "ativo", "tipo": "normal", "frase": "ok"}):
            veredito, gravou = self._rodada({"status": "resumable", "vida": None}, diag)
            self.assertIn("runner cuida", veredito)
            self.assertTrue(gravou, "o saude.json foi gravado antes de voltar")

    def test_vida_em_andamento_e_so_esperando_reiniciando_congelado(self):
        self.assertTrue(wd._vida_em_andamento({"vida": _vida("esperando")}))
        self.assertFalse(wd._vida_em_andamento({"vida": _vida("desistiu")}))
        self.assertFalse(wd._vida_em_andamento({"vida": None}))
        self.assertFalse(wd._vida_em_andamento(None))

    def test_vida_null_ou_card_ausente_segue_e_limpa_o_incidente(self):
        for card in ({"status": "idle", "vida": None}, {"status": "idle"}):
            (tratado, verdict), avisos, state = self._cuidar(card, {"vida_desistiu_avisada": 1000})
            self.assertFalse(tratado)
            self.assertEqual(avisos, [])
            self.assertNotIn("vida_desistiu_avisada", state)
        # Sem o card (cofre trancado, runner fora) o incidente fica como esta.
        (tratado, _v), _a, state = self._cuidar(None, {"vida_desistiu_avisada": 1000})
        self.assertFalse(tratado)
        self.assertEqual(state["vida_desistiu_avisada"], 1000)

    def test_motivo_publicado_escolhe_o_aviso(self):
        casos = (("desligado", 3, "auto-recovery esta desligado"),
                 ("sem_gravar", 0, "nao conseguiu gravar"),
                 ("sem_progresso", 5, "5 vezes seguidas sem que nenhum trabalho terminasse"),
                 ("limite", 0, "desistiu depois de 0 tentativas"))
        for motivo, tentativas, trecho in casos:
            (_t, _v), avisos, _s = self._cuidar({"vida": dict(_vida("desistiu", tentativas=tentativas), motivo=motivo)})
            self.assertIn(trecho, avisos[0], motivo)
        (_t, _v), avisos, _s = self._cuidar({"vida": dict(_vida("desistiu", tentativas=1), motivo="lixo")})
        self.assertIn("1 tentativas", avisos[0], "motivo fora da lista cai na contagem")

    def test_primeira_consulta_falha_a_releitura_vale_para_alive_e_vida(self):
        # 1a consulta None, 2a mostra o runner reiniciando: nada de reinicio, mesmo com diagnostico de recusa.
        card = {"status": "resumable", "vida": _vida("esperando")}
        chamadas = []

        def estado():
            chamadas.append(1)
            return None if len(chamadas) == 1 else card

        diag = {"estado": "inativo", "tipo": "contexto_cheio", "frase": "x"}
        with tempfile.TemporaryDirectory() as d:
            logs = Path(d) / "logs"
            proibido = AssertionError("nenhum reinicio pode acontecer")
            ps = [mock.patch.object(wd, "do_restart", side_effect=proibido),
                  mock.patch.object(wd, "attempt_restart", side_effect=proibido),
                  mock.patch.object(wd.reinicio, "reiniciar_seguro", side_effect=proibido),
                  mock.patch.object(wd, "resolve_workspace", return_value=Path(d)),
                  mock.patch.object(wd, "resolve_slug", return_value="ag"),
                  mock.patch.object(wd, "resolve_service", return_value="dgclaw-ag"),
                  mock.patch.object(wd, "resolve_session_dir", return_value=Path(d)),
                  mock.patch.object(wd, "resolve_logs_dir", return_value=logs),
                  mock.patch.object(wd, "service_is_enabled", return_value=True),
                  mock.patch.object(wd.inject, "channel_name", return_value="ag"),
                  mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"),
                  mock.patch.object(wd.inject, "_bunker_estado", side_effect=estado),
                  mock.patch.object(wd.saude_sessao, "diagnosticar", return_value=(diag, {})),
                  mock.patch.object(wd, "pulso_write"),
                  mock.patch.object(wd.reinicio, "ler_marca", return_value=None),
                  mock.patch.object(wd, "notify_owner", return_value=True)]
            for m in ps:
                m.start()
            try:
                veredito = wd.rodada()
            finally:
                mock.patch.stopall()
        self.assertIn("runner", veredito)
        self.assertNotIn("reiniciei em MODO", veredito)

    def test_saude_revalida_a_vida_antes_de_reiniciar(self):
        diag = {"estado": "inativo", "tipo": "recusa", "frase": "x", "sessionId": "s", "desde": "d"}
        for card, ar in (({"status": "idle", "vida": _vida("reiniciando")}, "on"),):
            with tempfile.TemporaryDirectory() as d:
                ctx = {"state": {}, "state_path": Path(d) / "s.json", "now": datetime.now(timezone.utc),
                       "slug": "ag", "service": "x", "auto_recovery": ar, "max_restarts": 3, "window_min": 60,
                       "alive": True}
                with mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"), \
                     mock.patch.object(wd.inject, "_bunker_estado", return_value=card), \
                     mock.patch.object(wd.reinicio, "reiniciar_seguro", side_effect=AssertionError("reinicio")), \
                     mock.patch.object(wd, "attempt_restart", side_effect=AssertionError("reinicio")):
                    tratado, verdict = wd.cuidar_da_saude({"estado": "inativo", "tipo": "sem_resposta", "frase": "x"}, ctx)
                    self.assertIn("passou a cuidar", verdict)

    def test_toda_via_de_reinicio_recusa_sessao_parada_ou_assumida_pelo_runner(self):
        diag_sr = {"estado": "inativo", "tipo": "sem_resposta", "frase": "x"}
        diag_veneno = {"estado": "inativo", "tipo": "recusa", "frase": "x", "sessionId": "s", "desde": "d"}
        cards = ({"status": "resumable", "vida": None},   # parada explicita
                 {"status": "stopped", "vida": None},
                 {"status": "idle", "vida": _vida("congelado")})
        for card in cards:
            with tempfile.TemporaryDirectory() as d:
                ctx = {"state": {}, "state_path": Path(d) / "s.json", "now": datetime.now(timezone.utc),
                       "slug": "ag", "service": "x", "auto_recovery": "on", "max_restarts": 3, "window_min": 60,
                       "alive": True}
                with mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"), \
                     mock.patch.object(wd.inject, "_bunker_estado", return_value=card), \
                     mock.patch.object(wd, "do_restart", side_effect=AssertionError("reinicio")), \
                     mock.patch.object(wd.reinicio, "reiniciar_seguro", side_effect=AssertionError("reinicio")):
                    self.assertIn("nao reiniciei", wd.attempt_restart("x", "travada", ctx["state"], ctx["state_path"],
                                                                      ctx["now"], 3, 60))
                    # O diagnostico de modo seguro (diag_veneno) NAO entra aqui: ele vence a vida do runner.
                    tratado, verdict = wd.cuidar_da_saude(diag_sr, ctx)
                    self.assertTrue(tratado)
                    self.assertIn("nao reiniciei", verdict)

    def test_reinicio_segue_quando_a_sessao_esta_viva_e_sem_vida(self):
        with tempfile.TemporaryDirectory() as d:
            with mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"), \
                 mock.patch.object(wd.inject, "_bunker_estado", return_value={"status": "idle", "vida": None}), \
                 mock.patch.object(wd, "do_restart", return_value=(True, "")) as dr, \
                 mock.patch.object(wd, "notify_owner", return_value=True):
                st = {}
                wd.attempt_restart("x", "travada", st, Path(d) / "s.json", datetime.now(timezone.utc), 3, 60)
                dr.assert_called_once()

    def test_reinicio_por_sessao_morta_exige_que_o_ultimo_card_ainda_mostre_morta(self):
        """A primeira leitura disse morta, mas a releitura final ja mostra working com vida null: a sessao se recuperou
        (nao e "assumida" pelo runner, e esta viva). Reiniciar o servico pararia o terminal novo."""
        for card in ({"status": "working", "vida": None}, {"status": "idle", "vida": None}):
            with tempfile.TemporaryDirectory() as d:
                with mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"), \
                     mock.patch.object(wd.inject, "_bunker_estado", return_value=card), \
                     mock.patch.object(wd, "do_restart", side_effect=AssertionError("reinicio")):
                    v = wd.attempt_restart("x", "estava MORTA", {}, Path(d) / "s.json", datetime.now(timezone.utc), 3, 60,
                                           exigir_morta=True)
                    self.assertIn("nao reiniciei", v)
                    self.assertIn("viva", v)
        # Ainda morta na ultima leitura (ou sem card): reinicia. E os outros motivos (travada) nao ganham a exigencia.
        for card in ({"status": "stopped"}, None):
            with tempfile.TemporaryDirectory() as d:
                with mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"), \
                     mock.patch.object(wd.inject, "_bunker_estado", return_value=card), \
                     mock.patch.object(wd, "do_restart", return_value=(True, "")) as dr, \
                     mock.patch.object(wd, "notify_owner", return_value=True):
                    wd.attempt_restart("x", "estava MORTA", {}, Path(d) / "s.json", datetime.now(timezone.utc), 3, 60,
                                       exigir_morta=True)
                    dr.assert_called_once()

    def test_reinicio_avalia_parada_e_vida_sobre_a_mesma_leitura_do_card(self):
        """A primeira consulta da rodada disse errored com vida null (o caller ja a usou); a leitura final mostra stopped com vida
        null (parada pedida): nao reinicia, nem com `exigir_morta`, e o card e lido UMA vez dentro de attempt_restart."""
        for exigir in (False, True):
            with tempfile.TemporaryDirectory() as d:
                with mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"), \
                     mock.patch.object(wd.inject, "_bunker_estado",
                                       side_effect=[{"status": "stopped", "vida": None}, {"status": "errored", "vida": None}]) as le, \
                     mock.patch.object(wd, "do_restart", side_effect=AssertionError("reinicio")):
                    v = wd.attempt_restart("x", "estava MORTA", {}, Path(d) / "s.json", datetime.now(timezone.utc), 3, 60,
                                           exigir_morta=exigir)
                    self.assertIn("nao reiniciei", v)
                    self.assertEqual(le.call_count, 1)
        # errored com vida null (preparo falhou e afins) o runner nao cuida: continua reiniciando.
        with tempfile.TemporaryDirectory() as d:
            with mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"), \
                 mock.patch.object(wd.inject, "_bunker_estado", return_value={"status": "errored", "vida": None}), \
                 mock.patch.object(wd, "do_restart", return_value=(True, "")) as dr, \
                 mock.patch.object(wd, "notify_owner", return_value=True):
                wd.attempt_restart("x", "estava MORTA", {}, Path(d) / "s.json", datetime.now(timezone.utc), 3, 60,
                                   exigir_morta=True)
                dr.assert_called_once()

    def test_diagnostico_sobre_card_que_mudou_nao_reinicia(self):
        """Diagnostico feito sobre um card errored; a releitura ja mostra idle com vida null (o runner terminou a recuperacao):
        o diagnostico nao vale mais e nada e reiniciado. Mesmo status e outra revisao tambem invalida; mesmo card segue."""
        diag = {"status": "errored", "vida": None, "revisao": "aaaaaaaa:10"}
        casos = ({"status": "idle", "vida": None, "revisao": "aaaaaaaa:10"}, {"status": "errored", "vida": None, "revisao": "aaaaaaaa:11"})
        for novo in casos:
            for exigir in (False, True):
                with tempfile.TemporaryDirectory() as d:
                    with mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"), \
                         mock.patch.object(wd.inject, "_bunker_estado", return_value=novo), \
                         mock.patch.object(wd, "do_restart", side_effect=AssertionError("reinicio")):
                        v = wd.attempt_restart("x", "estava MORTA", {}, Path(d) / "s.json", datetime.now(timezone.utc), 3, 60,
                                               exigir_morta=exigir, card_diag=diag)
                        self.assertIn("nao reiniciei", v)
        with mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"), \
             mock.patch.object(wd.inject, "_bunker_estado", return_value={"status": "idle", "vida": None}):
            self.assertTrue(wd._runner_assumiu_a_vida({"status": "errored", "vida": None}))
        with tempfile.TemporaryDirectory() as d:
            with mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"), \
                 mock.patch.object(wd.inject, "_bunker_estado", return_value=dict(diag)), \
                 mock.patch.object(wd, "do_restart", return_value=(True, "")) as dr, \
                 mock.patch.object(wd, "notify_owner", return_value=True):
                wd.attempt_restart("x", "estava MORTA", {}, Path(d) / "s.json", datetime.now(timezone.utc), 3, 60,
                                   exigir_morta=True, card_diag=diag)
                dr.assert_called_once()

    def test_pedido_de_reinicio_leva_a_revisao_do_diagnostico_e_o_runner_pode_recusar(self):
        diag = {"status": "errored", "vida": None, "revisao": "aaaaaaaa:123"}
        with tempfile.TemporaryDirectory() as d:
            with mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"), \
                 mock.patch.object(wd.inject, "_bunker_estado", return_value=dict(diag)), \
                 mock.patch.object(wd, "do_restart", return_value=(True, "")) as dr, \
                 mock.patch.object(wd, "notify_owner", return_value=True):
                wd.attempt_restart("x", "travada", {}, Path(d) / "s.json", datetime.now(timezone.utc), 3, 60, card_diag=diag)
                dr.assert_called_once_with("x", "aaaaaaaa:123")
        # Do lado do reinicio: com a revisao o pedido vai a /reiniciar com o campo, e o 409 do runner vira falha sem parar nada.
        mundo = {"modo": "bunker", "pode": True, "runner": True, "card": {"status": "idle"}}
        with mock.patch.object(wd.reinicio, "mundo", return_value=mundo), \
             mock.patch.object(wd.inject, "_bunker_card", return_value="ag"), \
             mock.patch.object(wd.inject, "_bunker_vivo", return_value=True), \
             mock.patch.object(wd.reinicio, "_pedir_metodo", side_effect=AssertionError("nao deve parar")), \
             mock.patch.object(wd.inject, "_bunker_pedir", return_value=(409, {"success": False, "code": "REVISAO_DIFERENTE"})) as bp:
            r = wd.reinicio.reiniciar_normal("t", origem="watchdog", revisao="aaaaaaaa:123")
            self.assertFalse(r["ok"])
            bp.assert_called_once_with("/api/agents/ag/reiniciar", {"revisao": "aaaaaaaa:123"})

    def test_diagnostico_de_modo_seguro_vence_a_vida_do_runner(self):
        for sit in ("esperando", "reiniciando", "congelado", "desistiu"):
            (tratado, _), avisos, _ = self._cuidar({"status": "resumable", "vida": _vida(sit)}, pede_seguro=True)
            self.assertFalse(tratado, sit)
            self.assertEqual(avisos, [], sit)
        self.assertTrue(wd._pede_modo_seguro({"tipo": "sessao_caida", "recomendacao": "modo_seguro"}))
        self.assertTrue(wd._pede_modo_seguro({"tipo": "recusa", "estado": "inativo"}))
        self.assertFalse(wd._pede_modo_seguro({"tipo": "sessao_caida", "recomendacao": "reiniciar"}))
        # Sem a primeira consulta atravessar o ramo da sessao parada: com runner novo e modo seguro, o caminho segue para a saude.
        card = {"status": "resumable", "vida": _vida("esperando")}
        self.assertTrue(wd._runner_cuida_da_vida(card))

    def test_runner_esperando_ou_reiniciando_ha_mais_de_10_minutos_o_vigia_assume(self):
        velha = int(time.time() * 1000) - 11 * 60 * 1000
        for sit in ("esperando", "reiniciando", "congelado"):
            card = {"status": "resumable", "vida": _vida(sit, em=velha)}
            (tratado, _), avisos, _ = self._cuidar(card)
            self.assertFalse(tratado, sit)
            self.assertFalse(wd._vida_em_andamento(card), sit)
            self.assertFalse(wd._runner_cuida_da_vida(card), sit)
        recente = {"status": "resumable", "vida": _vida("esperando", em=int(time.time() * 1000) - 9 * 60 * 1000)}
        self.assertTrue(wd._vida_em_andamento(recente))

    def test_modo_seguro_pelo_vigia_leva_a_revisao_e_nao_conta_quando_o_runner_recusa(self):
        diag = {"tipo": "sessao_caida", "estado": "inativo", "recomendacao": "modo_seguro", "frase": "x", "sessionId": "s", "desde": "d"}
        card = {"status": "resumable", "vida": _vida("esperando"), "revisao": "aaaaaaaa:5"}
        with tempfile.TemporaryDirectory() as d:
            state = {}
            ctx = {"state": state, "state_path": Path(d) / "s.json", "now": datetime.now(timezone.utc), "slug": "x", "service": "x",
                   "auto_recovery": "on", "max_restarts": 3, "window_min": 60, "alive": False, "card": card}
            with mock.patch.object(wd.reinicio, "reiniciar_seguro", return_value={"ok": False, "revisaoMudou": True}) as rs:
                tratado, verdict = wd.cuidar_da_saude(diag, ctx)
            self.assertTrue(tratado)
            rs.assert_called_once()
            self.assertEqual(rs.call_args.kwargs["revisao"], "aaaaaaaa:5")
            self.assertNotIn("seguro_incidente", state)

    def _modo_seguro_com_resposta(self, resposta, durante=None, marca_antes='{"ativo": false, "antiga": true}', tail_antes=b"fio antigo\n",
                                  wm_antes=b"memoria antiga\n", ler_falha=None):
        """Roda reiniciar_seguro numa pasta falsa e o /revive respondendo `resposta`. `durante(ws)` escreve enquanto o /revive espera (o agente
        vivo). `ler_falha` e o nome de um arquivo cuja leitura levanta OSError (so a fotografia e o desfazer leem)."""
        import os
        with tempfile.TemporaryDirectory() as d:
            ws = Path(d) / "ag"
            (ws / ".dgclaw").mkdir(parents=True)
            marca = ws / ".dgclaw" / "modo-seguro.json"
            if marca_antes is not None:
                marca.write_text(marca_antes)
            tail = ws / ".dgclaw" / "chat-tail.md"
            tail.write_bytes(tail_antes)
            wm = ws / "working-memory.md"
            wm.write_bytes(wm_antes)
            mundo = {"modo": "bunker", "pode": True, "runner": True, "card": {"status": "resumable", "sessionId": "s1"}, "servico": "x"}
            pub = {"tipo": "recusa", "sessionId": "s1", "trecho": "texto que travou", "desde": "d"}

            def refaz():
                wm.write_bytes(wm.read_bytes().rstrip(b"\n") + b"\nlinha refeita\n")
                return {"ok": True}

            def pedir(rota, corpo=None, timeout=30):
                if durante:
                    durante(ws)
                return resposta

            real = wd.reinicio._ler_estado

            def ler(p):
                if ler_falha and p.name == ler_falha:
                    return wd.reinicio._ILEGIVEL
                return real(p)

            with mock.patch.dict(os.environ, {"DGCLAW_WORKSPACE": str(ws)}), \
                 mock.patch.object(wd.reinicio, "mundo", return_value=mundo), \
                 mock.patch.object(wd.reinicio.saude_sessao, "diagnosticar", return_value=(pub, {"transcript": None})), \
                 mock.patch.object(wd.reinicio, "separar_fio", return_value=([], [])), \
                 mock.patch.object(wd.reinicio, "_refazer_wm", side_effect=refaz), \
                 mock.patch.object(wd.reinicio, "_ler_estado", side_effect=ler), \
                 mock.patch.object(wd.reinicio, "pulso_write"), \
                 mock.patch.object(wd.inject, "_bunker_card", return_value="ag"), \
                 mock.patch.object(wd.inject, "_bunker_pedir", side_effect=pedir) as bp:
                r = wd.reinicio._reiniciar_seguro(ws, ws / ".dgclaw", "motivo", "watchdog", False, "aaaaaaaa:5")
            raiz = ws / ".dgclaw" / "modo-seguro"
            guardas = sorted(p.name for p in raiz.iterdir()) if raiz.exists() else []
            conteudo_guardas = {g: sorted(p.name for p in (raiz / g).iterdir()) for g in guardas if (raiz / g).is_dir()}
            arquivos = sorted(p.name for p in (ws / ".dgclaw").rglob("*") if p.is_file())
            return {"r": r, "marca": marca.read_bytes() if marca.exists() else None, "tail": tail.read_bytes(), "wm": wm.read_bytes(),
                    "arquivos": arquivos, "guardas": guardas, "conteudo_guardas": conteudo_guardas, "bp": bp, "ws": ws}

    RECUSA = (409, {"success": False, "code": "REVISAO_DIFERENTE"})

    def test_modo_seguro_recusado_pelo_runner_desfaz_o_que_a_tentativa_gravou(self):
        for resposta in (self.RECUSA, (400, {"success": False, "code": "REVISAO_INVALIDA"})):
            x = self._modo_seguro_com_resposta(resposta)
            self.assertTrue(x["r"].get("revisaoMudou"))
            self.assertFalse(x["r"].get("marcaGravada"))
            self.assertEqual(x["marca"], b'{"ativo": false, "antiga": true}', "a marca que ja existia volta como era")
            self.assertEqual(x["tail"], b"fio antigo\n")
            self.assertEqual(x["wm"], b"memoria antiga\n")
            self.assertEqual([a for a in x["arquivos"] if a.endswith(".json") and a != "modo-seguro.json"], [], "sem quarentena nem historico sobrando")
            self.assertEqual(x["guardas"], ["historico"] if "historico" in x["guardas"] else [], "a guarda da tentativa saiu")
            self.assertEqual(x["bp"].call_args.args[1], {"revisao": "aaaaaaaa:5"})

    def test_modo_seguro_com_erro_de_rede_ou_tempo_esgotado_nao_desfaz(self):
        for resposta in ((0, None), (500, {"success": False})):
            x = self._modo_seguro_com_resposta(resposta)
            self.assertFalse(x["r"].get("revisaoMudou"))
            self.assertTrue(x["r"].get("marcaGravada"))
            self.assertIn(b'"ativo": true', x["marca"], "o runner pode ter agido: a marca fica")
            self.assertIn(b"linha refeita", x["wm"])

    def test_linha_nova_no_chat_tail_durante_o_revive_e_preservada_junto_com_o_fio_antigo(self):
        def durante(ws):
            with (ws / ".dgclaw" / "chat-tail.md").open("ab") as f:
                f.write(b"linha do agente vivo\n")
        x = self._modo_seguro_com_resposta(self.RECUSA, durante=durante)
        self.assertEqual(x["tail"], b"fio antigo\nlinha do agente vivo\n")
        self.assertFalse(x["r"].get("marcaGravada"))

    def test_working_memory_editada_no_meio_fica_e_a_guarda_continua_com_o_carry_over(self):
        ini, fim = wd.reinicio.CARRYOVER_START, wd.reinicio.CARRYOVER_END
        wm = f"topo\n{ini}fio da conversa{fim}\nresto\n".encode()

        def durante(ws):
            with (ws / "working-memory.md").open("ab") as f:
                f.write(b"edicao do agente\n")
        x = self._modo_seguro_com_resposta(self.RECUSA, durante=durante, wm_antes=wm)
        self.assertIn(b"edicao do agente", x["wm"], "a edicao do agente fica")
        self.assertNotIn(b"fio da conversa", x["wm"], "a working memory nao foi restaurada")
        guarda = [g for g in x["guardas"] if g != "historico"]
        self.assertEqual(len(guarda), 1, "a guarda fica")
        self.assertIn("carry-over.md", x["conteudo_guardas"][guarda[0]])
        self.assertEqual([a for a in x["arquivos"] if a.startswith("2026") and a.endswith(".json")], [], "a quarentena sai sempre")

    def test_carry_over_real_volta_para_a_working_memory_no_caso_normal(self):
        ini, fim = wd.reinicio.CARRYOVER_START, wd.reinicio.CARRYOVER_END
        wm = f"topo\n{ini}fio da conversa{fim}\nresto\n".encode()
        x = self._modo_seguro_com_resposta(self.RECUSA, wm_antes=wm)
        self.assertEqual(x["wm"], wm)
        self.assertEqual([g for g in x["guardas"] if g != "historico"], [], "a guarda saiu porque tudo voltou")

    def test_arquivo_ilegivel_antes_nunca_e_tocado(self):
        # A leitura do chat-tail.md levanta OSError (simulada: aqui rodamos como root). O arquivo existe, so nao deu para ler: nunca vira
        # "ausente" e o desfazer nao o toca; a guarda (com o original) fica e o log diz qual arquivo nao voltou.
        x = self._modo_seguro_com_resposta(self.RECUSA, ler_falha="chat-tail.md")
        self.assertIn("chat-tail.md", x["arquivos"], "o arquivo nao foi apagado")
        guarda = [g for g in x["guardas"] if g != "historico"]
        self.assertEqual(len(guarda), 1, "a guarda fica porque um arquivo nao voltou")
        self.assertIn("chat-tail.md", x["conteudo_guardas"][guarda[0]])
        self.assertFalse(x["r"].get("marcaGravada"), "a marca voltou")

    def test_byte_que_nao_e_utf8_volta_identico(self):
        sujo = b"fio \xff\xfe antigo\n"
        x = self._modo_seguro_com_resposta(self.RECUSA, tail_antes=sujo, marca_antes=None)
        self.assertEqual(x["tail"], sujo)

    def test_marca_ausente_antes_fica_ausente_depois(self):
        x = self._modo_seguro_com_resposta(self.RECUSA, marca_antes=None)
        self.assertIsNone(x["marca"])
        self.assertFalse(x["r"].get("marcaGravada"))

    def test_marca_mexida_depois_nao_e_tocada_e_marca_gravada_diz_a_verdade(self):
        def durante(ws):
            (ws / ".dgclaw" / "modo-seguro.json").write_text('{"ativo": true, "outra": 1}')
        x = self._modo_seguro_com_resposta(self.RECUSA, durante=durante)
        self.assertEqual(x["marca"], b'{"ativo": true, "outra": 1}')
        self.assertTrue(x["r"].get("marcaGravada"))
        self.assertIn("continua gravada", x["r"]["comoResolver"] if "comoResolver" in x["r"] else str(x["r"]))


if __name__ == "__main__":
    unittest.main()

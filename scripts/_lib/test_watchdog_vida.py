#!/usr/bin/env python3
"""Testes da checagem de vida do runner no watchdog: com a vida esperando/reiniciando/congelado o
watchdog nao reinicia, e com `desistiu` nao reinicia e avisa o dono uma vez por incidente.

Nada aqui toca agente de verdade: o card e simulado e o aviso ao dono e um registrador.

Rodar:  python3 scripts/_lib/test_watchdog_vida.py
"""
import importlib.util
import json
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
                 mock.patch.object(wd, "do_restart", return_value=(True, "", False)) as dr, \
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
                     mock.patch.object(wd, "do_restart", return_value=(True, "", False)) as dr, \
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
                 mock.patch.object(wd, "do_restart", return_value=(True, "", False)) as dr, \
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
                 mock.patch.object(wd, "do_restart", return_value=(True, "", False)) as dr, \
                 mock.patch.object(wd, "notify_owner", return_value=True):
                wd.attempt_restart("x", "estava MORTA", {}, Path(d) / "s.json", datetime.now(timezone.utc), 3, 60,
                                   exigir_morta=True, card_diag=diag)
                dr.assert_called_once()

    def test_releitura_com_revisao_e_diagnostico_sem_ela_nao_reinicia(self):
        com = {"status": "errored", "vida": None, "revisao": "aaaaaaaa:10"}
        sem = {"status": "errored", "vida": None}
        with mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"):
            for card_diag, novo, recusa in ((None, com, True), (sem, com, True), (com, com, False), (sem, sem, False), (None, sem, False)):
                with mock.patch.object(wd.inject, "_bunker_estado", return_value=novo):
                    r = wd._releitura_final(card_diag=card_diag)
                self.assertEqual(r is not None, recusa, (card_diag, novo, r))
                if recusa:
                    self.assertIn("sem a revisao", r)

    def test_pedido_de_reinicio_leva_a_revisao_do_diagnostico_e_o_runner_pode_recusar(self):
        diag = {"status": "errored", "vida": None, "revisao": "aaaaaaaa:123"}
        with tempfile.TemporaryDirectory() as d:
            with mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"), \
                 mock.patch.object(wd.inject, "_bunker_estado", return_value=dict(diag)), \
                 mock.patch.object(wd, "do_restart", return_value=(True, "", False)) as dr, \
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
            self.assertTrue(r.get("semEfeito"))
            bp.assert_called_once_with("/api/agents/ag/reiniciar", {"revisao": "aaaaaaaa:123"})

    def test_recusa_de_revisao_no_reinicio_normal_nao_conta_na_cota_nem_avisa_o_dono(self):
        diag = {"status": "errored", "vida": None, "revisao": "aaaaaaaa:123"}
        with tempfile.TemporaryDirectory() as d:
            state, caminho = {}, Path(d) / "s.json"
            with mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"), \
                 mock.patch.object(wd.inject, "_bunker_estado", return_value=dict(diag)), \
                 mock.patch.object(wd, "do_restart", return_value=(False, "a sessao ja e outra", True)), \
                 mock.patch.object(wd, "notify_owner", side_effect=AssertionError("nao avisa")):
                for _ in range(5):  # mais que o teto de 3: a recusa nao consome a cota
                    v = wd.attempt_restart("x", "travada", state, caminho, datetime.now(timezone.utc), 3, 60, card_diag=diag)
                    self.assertIn("nao reiniciei", v)
            self.assertEqual(state.get("restarts", []), [])
            self.assertFalse(state.get("storm_notified"))
            self.assertEqual(wd.FALHAS, [])

    def test_reinicio_normal_com_revisao_e_destino_nao_confirmado_nao_para_nem_apaga_nada(self):
        mundo = {"modo": "bunker", "pode": True, "runner": False, "card": {"status": "idle"}}
        with mock.patch.object(wd.reinicio, "mundo", return_value=mundo), \
             mock.patch.object(wd.inject, "_bunker_card", return_value="ag"), \
             mock.patch.object(wd.inject, "_bunker_vivo", return_value=True), \
             mock.patch.object(wd.reinicio, "_pedir_metodo", side_effect=AssertionError("DELETE apagaria um card")), \
             mock.patch.object(wd.inject, "_bunker_pedir", side_effect=AssertionError("nao devia pedir nada")):
            r = wd.reinicio.reiniciar_normal("t", origem="watchdog", revisao="aaaaaaaa:123")
        self.assertFalse(r["ok"])
        self.assertTrue(r.get("semEfeito"))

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
                   "auto_recovery": "on", "max_restarts": 3, "window_min": 60, "alive": False, "card": card,
                   "interno": {"revisao": "aaaaaaaa:5"}}
            with mock.patch.object(wd.reinicio, "reiniciar_seguro", return_value={"ok": False, "semEfeito": True, "motivo": "o runner nao pausou"}) as rs:
                tratado, verdict = wd.cuidar_da_saude(diag, ctx)
            self.assertTrue(tratado)
            rs.assert_called_once()
            self.assertEqual(rs.call_args.kwargs["revisao"], "aaaaaaaa:5")
            self.assertNotIn("seguro_incidente", state)

    def _modo_seguro(self, pedir, mundo_runner=True, revisao="aaaaaaaa:5", tail_antes=b"fio antigo\n", wm_antes=b"memoria antiga\n", card=None):
        """Roda reiniciar_seguro numa pasta falsa. `pedir(rota, corpo, estado)` responde a cada chamada ao runner; `estado` e a copia da
        arvore de arquivos do agente no momento da chamada (para provar o que ja estava gravado)."""
        import os
        with tempfile.TemporaryDirectory() as d:
            ws = Path(d) / "ag"
            (ws / ".dgclaw").mkdir(parents=True)
            tail = ws / ".dgclaw" / "chat-tail.md"
            tail.write_bytes(tail_antes)
            wm = ws / "working-memory.md"
            wm.write_bytes(wm_antes)
            mundo = {"modo": "bunker", "pode": True, "runner": mundo_runner, "card": card or {"status": "resumable", "sessionId": "s1"}, "servico": "x"}
            pub = {"tipo": "recusa", "sessionId": "s1", "trecho": "texto que travou", "desde": "d"}
            chamadas = []

            def arvore():
                return {str(p.relative_to(ws)): p.read_bytes() for p in sorted(ws.rglob("*")) if p.is_file() and p.name != "modo-seguro.lock" and "logs" not in p.parts}

            def refaz():
                wm.write_bytes(wm.read_bytes().rstrip(b"\n") + b"\nlinha refeita\n")
                return {"ok": True}

            def falso(rota, corpo=None, timeout=30):
                estado = arvore()
                chamadas.append((rota, corpo, estado))
                return pedir(rota, corpo, estado)

            antes = arvore()
            with mock.patch.dict(os.environ, {"DGCLAW_WORKSPACE": str(ws)}), \
                 mock.patch.object(wd.reinicio, "mundo", return_value=mundo), \
                 mock.patch.object(wd.reinicio.saude_sessao, "diagnosticar", return_value=(pub, {"transcript": None})), \
                 mock.patch.object(wd.reinicio, "separar_fio", return_value=([], [])), \
                 mock.patch.object(wd.reinicio, "_refazer_wm", side_effect=refaz), \
                 mock.patch.object(wd.reinicio, "pulso_write"), \
                 mock.patch.object(wd.reinicio, "esperar_de_pe", return_value=(False, None, "teste: nao espero a sessao subir")), \
                 mock.patch.object(wd.inject, "_bunker_card", return_value="ag"), \
                 mock.patch.object(wd.inject, "_bunker_pedir", side_effect=falso):
                try:
                    r, morreu = wd.reinicio._reiniciar_seguro(ws, ws / ".dgclaw", "motivo", "watchdog", False, revisao), None
                except KeyboardInterrupt as e:  # o vigia morreu no meio: o que ja foi gravado fica como esta
                    r, morreu = None, e
            return {"morreu": morreu, "r": r, "chamadas": chamadas, "antes": antes, "depois": arvore(), "ws": ws}

    PAUSA_OK = (200, {"success": True, "data": {"pausada": True, "revisao": "aaaaaaaa:9"}})

    def test_modo_seguro_pausa_antes_de_gravar_e_o_revive_leva_a_revisao_da_pausa(self):
        def pedir(rota, corpo, estado):
            if rota.endswith("/pausar"):
                self.assertEqual(corpo, {"revisao": "aaaaaaaa:5"})
                return self.PAUSA_OK
            return 200, {"success": True}
        x = self._modo_seguro(pedir)
        self.assertEqual([c[0] for c in x["chamadas"]], ["/api/agents/ag/pausar", "/api/agents/ag/revive"])
        pausar, revive = x["chamadas"]
        self.assertEqual(pausar[2], x["antes"], "na hora do /pausar nada tinha sido gravado")
        self.assertEqual(revive[1], {"revisao": "aaaaaaaa:9"}, "o /revive leva a revisao devolvida pela pausa")
        self.assertIn(".dgclaw/modo-seguro.json", revive[2], "a marca ja esta gravada quando o /revive sai")
        self.assertIn(b"linha refeita", revive[2]["working-memory.md"])

    def test_pausa_recusada_ou_sem_resposta_nao_grava_nada_e_nao_pede_o_revive(self):
        for resposta in ((409, {"success": False, "code": "REVISAO_DIFERENTE"}), (400, {"success": False, "code": "REVISAO_INVALIDA"}),
                         (409, {"success": False, "code": "JA_EM_PAUSA"}), (409, {"success": False, "code": "PAUSA_CANCELADA"}), (404, None)):
            x = self._modo_seguro(lambda rota, corpo, estado, r=resposta: r)
            self.assertEqual([c[0] for c in x["chamadas"]], ["/api/agents/ag/pausar"], resposta)
            self.assertEqual(x["depois"], x["antes"], f"{resposta}: a arvore inteira do agente e a mesma")
            self.assertTrue(x["r"].get("semEfeito"), resposta)
            self.assertFalse(x["r"]["ok"])
            self.assertFalse(x["r"].get("marcaGravada"))

    def test_pausa_que_falhou_ou_sem_resposta_conhecida_avisa_sem_gravar_nada(self):
        de_pe = {"status": "idle", "sessionId": "s1"}
        casos = [((409, {"code": "TERMINAL_NAO_MORREU"}), de_pe, False), ((409, {"code": "SEM_TRAVA_DO_VIGIA"}), de_pe, False),
                 ((409, {"code": "QUARENTENA_NAO_GRAVADA"}), de_pe, False), ((409, {"code": "TRAVA_NAO_CONFERIDA"}), de_pe, False)]
        for resposta in ((0, None), (500, {"success": False}), (200, {"success": True})):
            casos += [(resposta, de_pe, True), (resposta, {"status": "idle", "sessionId": "s2"}, False),
                      (resposta, {"status": "resumable", "sessionId": "s1"}, False), (resposta, None, False)]
        for resposta, card, sem_efeito in casos:
            with mock.patch.object(wd.inject, "_bunker_estado", return_value=card) as ler:
                x = self._modo_seguro(lambda rota, corpo, estado, r=resposta: r)
            self.assertEqual(x["depois"], x["antes"], (resposta, card))
            self.assertFalse(x["r"]["ok"])
            self.assertEqual(bool(x["r"].get("semEfeito")), sem_efeito, (resposta, card))
            self.assertEqual(ler.call_count, 0 if resposta[0] == 409 else 1)

    CARD_COM_REVISAO = {"status": "idle", "sessionId": "s1", "revisao": "aaaaaaaa:5"}

    def test_pedido_manual_no_runner_pausa_com_a_revisao_do_card_lido_antes_do_plano(self):
        ok = lambda rota, *a: self.PAUSA_OK if rota.endswith("/pausar") else (200, {"success": True})
        # mundo_runner=False e a consulta a /api/saude que expirou: o card com revisao basta para exigir a pausa.
        for mundo_runner in (True, False):
            with mock.patch.object(wd.inject, "_bunker_estado", side_effect=AssertionError("o card e lido uma vez so, em mundo()")):
                x = self._modo_seguro(ok, revisao=None, card=self.CARD_COM_REVISAO, mundo_runner=mundo_runner)
            self.assertEqual([(c[0], c[1]) for c in x["chamadas"]],
                             [("/api/agents/ag/pausar", {"revisao": "aaaaaaaa:5"}), ("/api/agents/ag/revive", {"revisao": "aaaaaaaa:9"})])
            self.assertEqual(x["chamadas"][0][2], x["antes"], "na hora do /pausar nada tinha sido gravado")
        # Runner antigo, sem revisao no card: segue como antes, sem pausa.
        x = self._modo_seguro(lambda *a: (200, {"success": True}), revisao=None)
        self.assertEqual([(c[0], c[1]) for c in x["chamadas"]], [("/api/agents/ag/revive", {})])

    def test_pedido_manual_recusado_e_falha_clara_sem_nova_tentativa(self):
        for codigo in ("REVISAO_DIFERENTE", "JA_EM_PAUSA", "TRAVA_NAO_CONFERIDA"):
            x = self._modo_seguro(lambda *a, c=codigo: (409, {"success": False, "code": c}), revisao=None, card=self.CARD_COM_REVISAO)
            self.assertEqual([c[0] for c in x["chamadas"]], ["/api/agents/ag/pausar"], codigo)
            self.assertFalse(x["r"]["ok"])
            self.assertFalse(x["r"].get("semEfeito"), codigo)
            self.assertIn("de novo" if codigo != "TRAVA_NAO_CONFERIDA" else "flock", x["r"]["comoResolver"])
            self.assertEqual(x["depois"], x["antes"])

    def test_parar_do_dono_no_revive_nao_e_falha_e_nao_manda_recado(self):
        def pedir(rota, corpo, estado):
            return self.PAUSA_OK if rota.endswith("/pausar") else (409, {"success": False, "code": "CANCELADO_PELO_DONO"})
        x = self._modo_seguro(pedir)
        self.assertTrue(x["r"]["ok"])
        self.assertTrue(x["r"]["cancelado"])
        self.assertEqual([c[0] for c in x["chamadas"]], ["/api/agents/ag/pausar", "/api/agents/ag/revive"])
        marca = json.loads(x["depois"][".dgclaw/modo-seguro.json"])
        self.assertFalse(marca["recado"]["entregue"])
        self.assertEqual(marca["reinicio"]["motivo"], "cancelado pelo dono")

    def test_runner_reiniciado_no_meio_da_gravacao_nao_e_falha_e_o_recado_fica_por_entregar(self):
        def pedir(rota, corpo, estado):
            return self.PAUSA_OK if rota.endswith("/pausar") else (409, {"success": False, "code": "MODO_SEGURO_EM_ANDAMENTO"})
        x = self._modo_seguro(pedir)
        self.assertTrue(x["r"]["ok"])
        self.assertTrue(x["r"]["marcaGravada"])
        self.assertFalse(x["r"]["recadoEntregue"])
        self.assertFalse(x["r"].get("cancelado"))
        self.assertIn("recado não foi entregue", x["r"]["frase"])
        marca = json.loads(x["depois"][".dgclaw/modo-seguro.json"])
        self.assertTrue(marca["reinicio"]["ok"])
        self.assertFalse(marca["recado"]["entregue"])
        self.assertEqual(marca["recado"]["motivo"], marca["reinicio"]["motivo"])

    def test_rodada_com_parado_pelo_dono_so_observa(self):
        diag = {"tipo": "recusa", "estado": "inativo", "sessionId": "s1", "desde": "d", "frase": "recusa", "recomendacao": "modo_seguro"}
        veredito, gravou = self._rodada({"status": "resumable", "vida": None, "paradoPeloDono": True}, diag)
        self.assertEqual(veredito, "o dono apertou Parar durante o modo de seguranca, so observei")
        self.assertTrue(gravou)

    def test_vigia_usa_a_revisao_do_card_do_diagnostico_e_nao_avisa_no_cancelamento(self):
        diag = {"tipo": "recusa", "estado": "inativo", "sessionId": "s1", "desde": "d", "frase": "recusa", "recomendacao": "modo_seguro"}
        for card, interno, resultado, chamou in (
                (None, {"revisao": "aaaaaaaa:7"}, {"ok": True, "cancelado": True}, True),
                ({"revisao": "aaaaaaaa:5"}, {}, None, False)):
            with tempfile.TemporaryDirectory() as d:
                ctx = {"state": {}, "state_path": Path(d) / "s.json", "now": datetime.now(timezone.utc), "slug": "x", "service": "x",
                       "auto_recovery": "on", "max_restarts": 3, "window_min": 60, "alive": False, "card": card, "interno": interno}
                with mock.patch.object(wd.reinicio, "reiniciar_seguro", return_value=resultado) as rs, \
                     mock.patch.object(wd, "notify_owner", side_effect=AssertionError("nao avisa")):
                    tratado, _verdict = wd.cuidar_da_saude(diag, ctx)
            self.assertTrue(tratado)
            self.assertEqual(rs.called, chamou)
            if chamou:
                self.assertEqual(rs.call_args.kwargs["revisao"], "aaaaaaaa:7")

    def test_diagnostico_com_revisao_e_destino_nao_confirmado_encerra_sem_mandar_pedido_vazio(self):
        x = self._modo_seguro(lambda *a: self.fail("nao devia falar com o runner"), mundo_runner=False)
        self.assertEqual(x["chamadas"], [])
        self.assertEqual(x["depois"], x["antes"])
        self.assertTrue(x["r"].get("semEfeito"))
        # Sem revisao (pedido manual do dono) o caminho de sempre segue: /revive direto, sem pausa.
        x = self._modo_seguro(lambda *a: (200, {"success": True}), mundo_runner=False, revisao=None)
        self.assertEqual([(c[0], c[1]) for c in x["chamadas"]], [("/api/agents/ag/revive", {})])

    def test_revive_recusado_depois_da_pausa_deixa_a_marca_e_avisa_que_ela_ficou(self):
        # A revisao da pausa deixou de valer durante a gravacao (o runner reiniciou): o runner recusa o /revive.
        def pedir(rota, corpo, estado):
            return self.PAUSA_OK if rota.endswith("/pausar") else (409, {"success": False, "code": "REVISAO_DIFERENTE", "error": "mudou"})
        x = self._modo_seguro(pedir)
        self.assertFalse(x["r"]["ok"])
        self.assertTrue(x["r"].get("marcaGravada"))
        self.assertFalse(x["r"].get("semEfeito"))
        self.assertIn(b'"ativo": true', x["depois"][".dgclaw/modo-seguro.json"], "nada e desfeito com o agente vivo")
        self.assertIn(b"linha refeita", x["depois"]["working-memory.md"])

    def test_vigia_que_morre_depois_de_gravar_a_marca_deixa_tudo_como_esta(self):
        # A morte do vigia entre a marca e o /revive: o runner ve a trava solta e abre uma conversa nova.
        def pedir(rota, corpo, estado):
            if rota.endswith("/pausar"):
                return self.PAUSA_OK
            raise KeyboardInterrupt()
        x = self._modo_seguro(pedir)
        self.assertIsInstance(x["morreu"], KeyboardInterrupt)
        self.assertIn(b'"ativo": true', x["depois"][".dgclaw/modo-seguro.json"])
        self.assertEqual([c[0] for c in x["chamadas"]], ["/api/agents/ag/pausar", "/api/agents/ag/revive"])


if __name__ == "__main__":
    unittest.main()

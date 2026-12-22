#!/usr/bin/env python3
"""Testes da fila travada do watchdog.py (fila_travada, cuidar_da_fila_travada e a ordem em rodada()).
O card do runner e simulado com o campo `filaTravada`; notify_owner e o restart sao substituidos.

Rodar:  python3 scripts/_lib/test_watchdog_fila_travada.py
"""
import importlib.util
import json
import os
import shutil
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

AQUI = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("watchdog_fila_travada_sob_teste", AQUI.parent / "watchdog.py")
wd = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(wd)

SEGREDO = "texto-de-mensagem-que-nunca-sai"
VARS = ("DGCLAW_NAME", "DGCLAW_FILA_TRAVADA_MIN", "DGCLAW_FILA_PARADA_MIN")


def ms(minutos_atras):
    return int(time.time() * 1000 - minutos_atras * 60000)


def card_travado(desde_min=5, antigo_min=88, total=2, pode=True, status="idle", **extra):
    antigo = ms(antigo_min)
    c = {"status": status, "naFilaTotal": total, "updatedAt": ms(0), "ultimoEventoEm": ms(0),
         "naFila": [{"msg": "m1", "em": antigo, "texto": SEGREDO}],
         "filaTravada": {"desde": ms(desde_min), "motivo": "sem-caixa", "maisAntigoEm": antigo, "total": total,
                         "podeReiniciar": pode, "captura": "/tmp/" + SEGREDO}}
    c.update(extra)
    return c


def card_livre(**extra):
    c = {"status": "idle", "naFilaTotal": 0, "naFila": [], "filaTravada": None, "updatedAt": ms(0)}
    c.update(extra)
    return c


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="wd-fila-travada-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        antes = {v: os.environ.pop(v, None) for v in VARS}
        self.addCleanup(lambda: [os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
                                 for k, v in antes.items()])
        os.environ["DGCLAW_NAME"] = "Agente Teste"
        self.enviados, self.restarts, self.entrega_ok = [], [], True
        for nome, falso in (("notify_owner", self._notify), ("do_restart", self._restart)):
            p = mock.patch.object(wd, nome, falso)
            p.start()
            self.addCleanup(p.stop)
        self.state = {}
        self.resposta_do_restart = (True, "", False)
        self.state_path = self.tmp / ".watchdog-state.json"

    def _notify(self, msg):
        if self.entrega_ok:
            self.enviados.append(msg)
        return self.entrega_ok

    def _restart(self, service, revisao=None, se_fila_travada=None):
        self.restarts.append(se_fila_travada)
        return self.resposta_do_restart

    def ctx(self, **extra):
        c = {"state": self.state, "state_path": self.state_path, "now": datetime.now(timezone.utc),
             "slug": "agente-teste", "service": "dgclaw-agente-teste.service", "auto_recovery": "on",
             "max_restarts": 3, "window_min": 60, "alive": True}
        c.update(extra)
        return c

    def rodar(self, card, **extra):
        return wd.cuidar_da_fila_travada(card, {"estado": "ativo", "tipo": "ok", "trecho": "x"}, self.ctx(**extra))


class TestDeteccao(Base):
    def test_limite_de_minutos_do_runner(self):
        self.assertIsNone(wd.fila_travada(card_travado(desde_min=2), time.time() * 1000))
        self.assertIsNotNone(wd.fila_travada(card_travado(desde_min=4), time.time() * 1000))
        os.environ["DGCLAW_FILA_TRAVADA_MIN"] = "10"
        self.assertIsNone(wd.fila_travada(card_travado(desde_min=4), time.time() * 1000))

    def test_marca_antiga_com_turno_em_curso_nao_vale(self):
        for st in ("working", "waiting_input", "spawning"):
            self.assertIsNone(wd.fila_travada(card_travado(status=st), time.time() * 1000), st)

    def test_rede_independente_so_com_idle_e_tudo_parado(self):
        def card(**extra):
            c = {"status": "idle", "naFilaTotal": 1, "naFila": [{"em": ms(20)}], "updatedAt": ms(20)}
            c.update(extra)
            return c
        agora = time.time() * 1000
        self.assertIsNotNone(wd.fila_travada(card(), agora))
        self.assertIsNotNone(wd.fila_travada(card(codexHome="/x"), agora), "vale para o Codex")
        self.assertIsNone(wd.fila_travada(card(status="working"), agora))
        self.assertIsNone(wd.fila_travada(card(updatedAt=ms(1)), agora))
        self.assertIsNone(wd.fila_travada(card(ultimoEventoEm=ms(1)), agora))
        self.assertIsNone(wd.fila_travada(card(naFila=[{"em": ms(14)}]), agora))

    def test_valores_malformados_nunca_lancam(self):
        ruins = [None, 1, "x", [], True, float("nan"), float("inf"), 10 ** 400, -1, {}]
        agora = time.time() * 1000
        for v in ruins:
            with self.subTest(v=str(v)[:20]):
                wd.fila_travada(v, agora)
                for card in ({"filaTravada": v}, {"filaTravada": {"desde": v, "maisAntigoEm": v, "total": v}},
                             {"status": "idle", "naFila": v, "naFilaTotal": v, "updatedAt": v},
                             {"status": "idle", "naFila": [v, {"em": v}], "updatedAt": v, "ultimoEventoEm": v}):
                    wd.fila_travada(card, agora)
                    self.rodar(card)
                c = card_travado()
                c["filaTravada"].update(maisAntigoEm=v, total=v, podeReiniciar=v)
                c.update(naFila=v, naFilaTotal=v)
                self.assertIsNotNone(wd.fila_travada(c, agora))


class TestAcao(Base):
    def test_reinicia_e_avisa_que_as_mensagens_estao_guardadas(self):
        tratado, veredito, diag = self.rodar(card_travado())
        self.assertTrue(tratado)
        self.assertEqual(len(self.restarts), 1)
        self.assertEqual(len(self.enviados), 1)
        msg = self.enviados[0]
        self.assertIn("2 mensagens esperando, a mais antiga há 1 h 28 min", msg)
        self.assertIn("guardadas e são entregues sozinhas, na ordem, sem reenviar", msg)
        self.assertNotIn("reenvia.", msg)
        self.assertNotIn(SEGREDO, msg + veredito + json.dumps(diag) + json.dumps(self.state))
        self.assertEqual((diag["estado"], diag["tipo"], diag["recomendacao"]), ("inativo", "fila_travada", "reiniciar"))
        self.assertIn("1 h 28 min", diag["frase"])
        self.assertIsNone(diag["trecho"])

    def test_card_com_revisao_reinicia_e_card_que_mudou_nao(self):
        card = card_travado(revisao="aaaaaaaa:7", vida=None)
        with mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"), \
             mock.patch.object(wd.inject, "_bunker_estado", return_value=dict(card)):
            self.rodar(card)
        self.assertEqual(self.restarts, [card["filaTravada"]["desde"]])
        with mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"), \
             mock.patch.object(wd.inject, "_bunker_estado", return_value=dict(card, revisao="aaaaaaaa:8")):
            _, veredito, _ = self.rodar(card)
        self.assertIn("nao reiniciei", veredito)
        self.assertEqual(len(self.restarts), 1)

    def test_trava_que_ja_passou_na_hora_do_reinicio_nao_conta_nem_avisa(self):
        self.resposta_do_restart = (False, "a fila ja nao esta travada", True)
        card = card_travado()
        _, veredito, _ = self.rodar(card)
        self.assertEqual(self.restarts, [card["filaTravada"]["desde"]])
        self.assertIn("NAO reiniciei", veredito)
        self.assertEqual((self.enviados, self.state.get("restarts")), ([], []))
        self.rodar(card)
        self.rodar(card)
        self.assertEqual(len(self.enviados), 1, "recusa repetida avisa o dono uma vez")

    def test_reinicio_sem_confirmar_a_volta_diz_isso_no_aviso(self):
        self.resposta_do_restart = (True, "o prazo acabou", False)
        self.rodar(card_travado())
        self.assertIn("Ainda nao confirmei que ele voltou", self.enviados[0])

    def test_respeita_o_cap_anti_storm(self):
        for _ in range(6):
            self.rodar(card_travado())
        self.assertEqual(len(self.restarts), 3)
        self.assertEqual(sum("cap atingido" in m for m in self.enviados), 1)

    def test_auto_recovery_desligado_so_avisa_uma_vez(self):
        for _ in range(3):
            tratado, _v, _d = self.rodar(card_travado(), auto_recovery="off")
            self.assertTrue(tratado)
        self.assertEqual((len(self.restarts), len(self.enviados)), (0, 1))

    def test_pode_reiniciar_falso_espera_e_depois_reinicia(self):
        self.rodar(card_travado(pode=False))
        self.rodar(card_travado(pode=False))
        self.assertEqual((len(self.restarts), len(self.enviados)), (0, 1))
        self.rodar(card_travado(pode=True))
        self.assertEqual((len(self.restarts), len(self.enviados)), (1, 2))

    def test_aviso_que_nao_saiu_e_tentado_de_novo(self):
        self.entrega_ok = False
        self.rodar(card_travado(), auto_recovery="off")
        self.entrega_ok = True
        self.rodar(card_travado(), auto_recovery="off")
        self.assertEqual(len(self.enviados), 1)


class TestVolta(Base):
    VOLTOU = "✅ Agente Teste voltou a receber as mensagens. Ficou parado por cerca de 5 min."

    def test_voltou_uma_vez_e_limpa_o_incidente(self):
        self.rodar(card_travado())
        self.enviados.clear()
        tratado, _v, _d = self.rodar(card_livre())
        self.assertFalse(tratado)
        self.rodar(card_livre())
        self.assertEqual(self.enviados, [self.VOLTOU])
        self.assertNotIn("fila_travada", self.state)

    def test_item_mais_antigo_diferente_conta_como_andou(self):
        self.rodar(card_travado())
        self.enviados.clear()
        self.rodar(card_livre(status="working", naFilaTotal=1, naFila=[{"em": ms(1)}]))
        self.assertEqual(self.enviados, [self.VOLTOU])

    def test_nao_anuncia_volta_sem_a_fila_andar_ou_sem_estar_vivo(self):
        travado = card_travado()
        self.rodar(travado)
        self.enviados.clear()
        mesma = card_livre(naFilaTotal=2, naFila=travado["naFila"])
        self.rodar(mesma)
        self.rodar(card_livre(status="spawning"))
        self.rodar(card_livre(), alive=False)
        self.rodar(card_livre(filaTravada={"desde": ms(1)}))
        self.rodar(None)
        self.assertEqual(self.enviados, [])
        self.assertIn("fila_travada", self.state)

    def test_volta_nao_entregue_e_tentada_de_novo(self):
        self.rodar(card_travado())
        self.enviados.clear()
        self.entrega_ok = False
        self.rodar(card_livre())
        self.assertIn("fila_travada", self.state)
        self.entrega_ok = True
        self.rodar(card_livre())
        self.assertEqual(self.enviados, [self.VOLTOU])

    def test_sem_aviso_entregue_limpa_em_silencio(self):
        self.entrega_ok = False
        self.rodar(card_travado())
        self.entrega_ok = True
        self.rodar(card_livre())
        self.assertEqual(self.enviados, [])
        self.assertNotIn("fila_travada", self.state)


class TestRodada(Base):
    def rodada(self, card, modo="bunker", vivo=True, diag=None, interno=None):
        diag = diag or {"estado": "ativo", "tipo": "ok", "frase": "ok"}
        os.environ["DGCLAW_WORKSPACE"] = str(self.tmp)
        os.environ["DGCLAW_LOGS_DIR"] = str(self.tmp / "logs")
        self.addCleanup(os.environ.pop, "DGCLAW_WORKSPACE", None)
        self.addCleanup(os.environ.pop, "DGCLAW_LOGS_DIR", None)
        pulsos = []
        with mock.patch.object(wd.inject, "resolve_mode", lambda: modo), \
                mock.patch.object(wd.inject, "_bunker_estado", lambda: card), \
                mock.patch.object(wd.inject, "is_session_alive", lambda *a: vivo), \
                mock.patch.object(wd.saude_sessao, "diagnosticar", lambda _s: (dict(diag), dict(interno or {}))), \
                mock.patch.object(wd.reinicio, "ler_marca", lambda: None), \
                mock.patch.object(wd, "service_is_enabled", lambda _s: False), \
                mock.patch.object(wd, "ultimo_turno_epoch", lambda _s: time.time()), \
                mock.patch.object(wd, "pulso_write", lambda *a: pulsos.append(a)):
            veredito = wd.rodada()
        saude = json.loads((self.tmp / "logs" / "saude.json").read_text())
        return veredito, saude, pulsos

    def test_saude_ativa_com_fila_travada_grava_inativo_e_reinicia(self):
        veredito, saude, pulsos = self.rodada(card_travado())
        self.assertIn("fila travada", veredito)
        self.assertEqual((saude["estado"], saude["tipo"]), ("inativo", "fila_travada"))
        self.assertEqual(pulsos[-1][:2], ("saude", "erro"))
        self.assertEqual(len(self.restarts), 1)

    def test_fora_do_bunker_ou_sessao_morta_nao_age(self):
        for card, kw in ((card_travado(), {"modo": "tmux"}), (card_travado(status="stopped"), {"vivo": False})):
            _v, saude, _p = self.rodada(card, **kw)
            self.assertEqual(saude["tipo"], "ok")
        self.assertEqual(self.restarts, [])

    def test_login_so_da_sondagem_nao_impede_a_recuperacao(self):
        # Agente na API: `claude auth status` fora do runner nao ve a chave do cofre e diz "sem login".
        diag = {"estado": "atencao", "tipo": "login", "frase": "sem login", "trecho": "loggedIn=false", "sessionId": "s"}
        for origem, reinicios in (("remote_control", 0), ("sondagem", 1)):
            self.restarts.clear()
            _v, saude, _p = self.rodada(card_travado(), diag=diag, interno={"origemLogin": origem})
            self.assertEqual(len(self.restarts), reinicios, origem)
        self.assertEqual(saude["tipo"], "fila_travada")


if __name__ == "__main__":
    unittest.main()

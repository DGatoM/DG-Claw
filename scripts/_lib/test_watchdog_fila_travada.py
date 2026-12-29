#!/usr/bin/env python3
"""Testes da fila travada do watchdog.py (o sinal de fila_travada, a escada sobre ele e a ordem em rodada()).
A escada inteira, contra um runner falso, esta em test_watchdog_escada.py.
O card do runner e simulado com o campo `filaTravada`; notify_owner e o restart sao substituidos.

Rodar:  python3 scripts/_lib/test_watchdog_fila_travada.py
"""
import importlib.util
import json
import os
import shutil
import tempfile
import threading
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
VARS = ("DGCLAW_NAME", "DGCLAW_FILA_TRAVADA_MIN", "DGCLAW_FILA_PARADA_MIN", "DGCLAW_TRAVADA_FORCA_MIN")
REINICIANDO = "⚠️ Agente Teste parou de responder. Estou reiniciando e aviso aqui quando voltar."


def ms(minutos_atras):
    return int(time.time() * 1000 - minutos_atras * 60000)


def card_travado(desde_min=5, antigo_min=88, total=2, pode=True, status="idle", **extra):
    antigo = ms(antigo_min)
    c = {"status": status, "naFilaTotal": total, "updatedAt": ms(0), "ultimoEventoEm": ms(0),
         "naFila": [{"msg": "m1", "em": antigo, "texto": SEGREDO}],
         "filaTravada": {"desde": ms(desde_min), "motivo": "sem-caixa", "maisAntigoEm": antigo, "total": total,
                         "podeReiniciar": pode, "captura": "/tmp/" + SEGREDO},
         "conversa": "c1", "ultimaRespostaEm": None}
    c.update(extra)
    return c


def card_livre(**extra):
    c = {"status": "idle", "naFilaTotal": 0, "naFila": [], "filaTravada": None, "updatedAt": ms(0),
         "conversa": "c1", "ultimaRespostaEm": None}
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
        for alvo, nome, falso in ((wd, "notify_owner", self._notify), (wd, "do_restart", self._restart),
                                  (wd.inject, "_bunker_estado", lambda: {"subiuEm": ms(-1)}),  # o processo novo subiu
                                  (wd.reinicio, "sonda", lambda *_a, **_k: "entregue")):  # nada vai a um runner real
            p = mock.patch.object(alvo, nome, falso)
            p.start()
            self.addCleanup(p.stop)
        self.state = {}
        self.resposta_do_restart = (True, "")
        self.state_path = self.tmp / ".watchdog-state.json"

    def _notify(self, msg):
        if self.entrega_ok:
            self.enviados.append(msg)
        return self.entrega_ok

    def _restart(self, service, trava=None, conversa=None):
        self.restarts.append(trava)
        return self.resposta_do_restart

    def ctx(self, **extra):
        c = {"state": self.state, "state_path": self.state_path, "now": datetime.now(timezone.utc),
             "slug": "agente-teste", "service": "dgclaw-agente-teste.service", "auto_recovery": "on",
             "max_restarts": 3, "window_min": 60, "alive": True, "logs_dir": self.tmp / "logs"}
        c.update(extra)
        return c

    def rodar(self, card, **extra):
        diag = {"estado": "ativo", "tipo": "ok", "trecho": "x"}
        sinal = wd.sinal_de_travamento(card, diag, None, time.time() * 1000)
        return wd.cuidar_do_travamento(card, sinal, diag, self.ctx(**extra))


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
    def test_reinicia_com_a_trava_e_avisa(self):
        card = card_travado()
        tratado, veredito, diag = self.rodar(card)
        self.assertTrue(tratado)
        self.assertEqual(self.restarts, [f"seFilaTravada={card['filaTravada']['desde']}&seConversa=c1&seResposta=0"])
        self.assertEqual(self.enviados, [REINICIANDO])
        self.assertNotIn(SEGREDO, veredito + json.dumps(diag) + json.dumps(self.state) + self.enviados[0])
        self.assertEqual((diag["estado"], diag["tipo"], diag["recomendacao"]), ("inativo", "fila_travada", "reiniciar"))
        self.assertIn("2 mensagens esperando, a mais antiga há 1 h 28 min", diag["frase"])
        self.assertIsNone(diag["trecho"])

    def test_nao_repete_o_reinicio_do_mesmo_incidente(self):
        for _ in range(4):
            self.rodar(card_travado())
        self.assertEqual((len(self.restarts), self.enviados), (1, [REINICIANDO]))

    def test_trava_que_ja_passou_na_hora_do_reinicio_nao_conta_nem_avisa(self):
        self.resposta_do_restart = (None, "a fila ja nao esta travada")
        card = card_travado()
        _, veredito, _ = self.rodar(card)
        self.assertIn("NAO reiniciei", veredito)
        self.assertEqual((self.enviados, self.state.get("restarts")), ([], []))
        self.rodar(card)
        self.rodar(card)
        self.assertEqual(len(self.enviados), 1, "recusa repetida avisa o dono uma vez")

    def test_respeita_o_cap_anti_storm(self):
        self.state["restarts"] = [datetime.now(timezone.utc).isoformat()] * 3
        for _ in range(3):
            self.rodar(card_travado())
        self.assertEqual(self.restarts, [])
        self.assertEqual(sum("cap atingido" in m for m in self.enviados), 1)

    def test_auto_recovery_desligado_so_avisa_uma_vez(self):
        for _ in range(3):
            tratado, _v, _d = self.rodar(card_travado(), auto_recovery="off")
            self.assertTrue(tratado)
        self.assertEqual((len(self.restarts), len(self.enviados)), (0, 1))

    def test_pode_reiniciar_falso_espera_o_prazo_da_forca(self):
        self.rodar(card_travado(pode=False, desde_min=5))
        self.assertEqual((self.restarts, self.enviados), ([], []))
        os.environ["DGCLAW_TRAVADA_FORCA_MIN"] = "4"
        self.rodar(card_travado(pode=False, desde_min=5))
        self.assertEqual((len(self.restarts), self.enviados), (1, [REINICIANDO]))

    def test_aviso_que_nao_saiu_e_tentado_de_novo(self):
        self.entrega_ok = False
        self.rodar(card_travado(), auto_recovery="off")
        self.entrega_ok = True
        self.rodar(card_travado(), auto_recovery="off")
        self.assertEqual(len(self.enviados), 1)


class TestVolta(Base):
    """"Voltou" so com prova: um turno que terminou normal depois do reinicio."""

    VOLTOU = ("✅ Tive um problema e fiquei sem responder por cerca de 5 min. Já voltei. Se faltou responder "
              "alguma coisa, me reenvie, por favor.")

    def travar(self):
        self.rodar(card_travado(ultimaRespostaEm=None))
        self.enviados.clear()

    def prova(self):
        return card_livre(ultimaRespostaEm=ms(-0.01))

    def test_fila_vazia_ou_andando_nao_e_volta(self):
        self.travar()
        self.rodar(card_livre(ultimaRespostaEm=None))
        self.rodar(card_livre(ultimaRespostaEm=None, status="working", naFilaTotal=1, naFila=[{"em": ms(1)}]))
        self.rodar(card_livre(ultimaRespostaEm=ms(90)))
        self.assertEqual(self.enviados, [])
        self.assertIn("travamento", self.state)

    def test_voltou_uma_vez_com_a_prova_e_limpa_o_incidente(self):
        self.travar()
        tratado, _v, _d = self.rodar(self.prova())
        self.assertFalse(tratado)
        self.rodar(self.prova())
        self.assertEqual(self.enviados, [self.VOLTOU])
        self.assertNotIn("travamento", self.state)

    def test_volta_nao_entregue_e_tentada_de_novo(self):
        self.travar()
        card = self.prova()
        self.entrega_ok = False
        self.rodar(card)
        self.assertNotIn("travamento", self.state)
        self.assertIn("volta_a_avisar", self.state)
        self.entrega_ok = True
        self.rodar(card)
        self.assertEqual(self.enviados, [self.VOLTOU])

    def test_sem_o_aviso_do_reinicio_o_da_volta_sai_mesmo_assim(self):
        self.entrega_ok = False
        self.travar()
        self.entrega_ok = True
        self.rodar(self.prova())
        self.assertEqual(self.enviados, [self.VOLTOU])
        self.assertNotIn("travamento", self.state)

    def test_state_da_versao_anterior_e_descartado(self):
        self.state.update(fila_travada={"desde": ms(5), "fila_em": ms(88), "entregue": True}, restarts=["r"])
        self.rodar(card_livre(ultimaRespostaEm=None, status="working"))
        self.assertNotIn("fila_travada", self.state)
        self.assertNotIn("travamento", self.state)
        self.assertEqual((self.state["restarts"], self.enviados, self.restarts), (["r"], [], []))

    def test_incidente_sem_conversa_diante_de_card_com_conversa_encerra_calado(self):
        self.state.update(travamento={"desde": ms(30), "passo": "reiniciado", "passo_em": ms(20), "avisado": True},
                          restarts=["r"])
        self.rodar(card_livre(conversa="c-do-dono", ultimaRespostaEm=ms(1)))
        self.assertNotIn("travamento", self.state)
        self.assertEqual((self.state["restarts"], self.enviados, self.restarts), (["r"], [], []))


class TestAdiadoPorErro(Base):
    """Incidente sem passo adiado por erro: vencido o prazo, a sonda vem antes do reinicio."""

    def agir(self, erro_min=None):
        erro = {"ultimoErro": {"categoria": "limite", "em": ms(erro_min)}} if erro_min else {}
        sinal = {"tipo": "sem_resposta", "desde": ms(90), "pode": True, "fila": None}
        return wd.cuidar_do_travamento(card_livre(**erro), sinal, {"estado": "ativo"}, self.ctx())[1]

    def test_sonda_primeiro_e_erro_novo_adia_de_novo(self):
        self.assertIn("esperando", self.agir(erro_min=59))
        self.assertIn("sonda enviada", self.agir(erro_min=61))
        self.assertIn("aguardando", self.agir(erro_min=61))
        self.assertIn("esperando", self.agir(erro_min=1))
        self.assertIn("sonda enviada", self.agir(erro_min=61))
        self.assertEqual(self.restarts, [])
        self.state["travamento"]["sonda_em"] = ms(11)
        self.assertIn("reiniciado", self.agir(erro_min=61))
        self.assertEqual(len(self.restarts), 1)


    def test_mudo_ocupado_espera_o_prazo_da_prova_antes_de_reiniciar(self):
        def agir(erro_min):
            card = card_livre(status="working", ultimaSaidaEm=ms(90), naFilaTotal=1, naFila=[{"em": ms(90)}],
                              ultimoErro={"categoria": "limite", "em": ms(erro_min)})
            sinal = wd.sinal_de_travamento(card, {}, None, time.time() * 1000)
            self.assertEqual(sinal["tipo"], "mudo")
            return wd.cuidar_do_travamento(card, sinal, {"estado": "ativo"}, self.ctx())[1]

        self.assertIn("esperando", agir(59))
        self.assertIn("aguardando", agir(61))
        self.assertEqual(self.restarts, [])
        self.state["travamento"]["prazo_em"] = ms(11)
        self.assertIn("reiniciado", agir(61))
        self.assertEqual(len(self.restarts), 1)


class TestEscadaJson(Base):
    def test_anterior_que_nao_e_arquivo_comum_e_pequeno_e_ignorado(self):
        logs = self.tmp / "logs"
        logs.mkdir()
        alvo = self.tmp / "alvo.json"
        alvo.write_text('{"n": 500}')
        casos = {"link": lambda d: d.symlink_to(alvo), 
                 "grande": lambda d: d.write_text('{"n": 500}' + " " * 5000 + "x"),
                 "fifo": os.mkfifo}
        for nome, criar in casos.items():
            destino = logs / "escada.json"
            destino.unlink(missing_ok=True)
            criar(destino)
            t = threading.Thread(target=wd.gravar_escada, args=(logs, {}, "reiniciado", ms(1)), daemon=True)
            t.start()
            t.join(5)
            self.assertFalse(t.is_alive(), nome)
            self.assertEqual(json.loads(destino.read_text())["n"], 1, nome)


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
        self.assertIn("travamento (reiniciado)", veredito)
        self.assertEqual((saude["estado"], saude["tipo"]), ("inativo", "fila_travada"))
        self.assertEqual(pulsos[-1][:2], ("saude", "erro"))
        self.assertEqual(len(self.restarts), 1)

    def test_incidente_aberto_nunca_grava_ativo_antes_da_prova(self):
        (self.tmp / "logs").mkdir()
        (self.tmp / "logs" / ".watchdog-state.json").write_text(json.dumps(
            {"travamento": {"desde": ms(30), "passo": "reiniciado", "passo_em": ms(2), "conversa": "c1"}}))
        gravados, gravar = [], wd.gravar_saude
        espiao = lambda logs, diag, *a: gravados.append(diag["estado"]) or gravar(logs, diag, *a)  # noqa: E731
        with mock.patch.object(wd, "gravar_saude", espiao):
            _v, saude, pulsos = self.rodada(card_livre())
            self.assertNotIn("ativo", gravados)
            self.assertNotIn(("saude", "ok"), [p[:2] for p in pulsos])
            gravados.clear()
            _v, saude, pulsos = self.rodada(card_livre(ultimaRespostaEm=ms(-0.01)))
        self.assertEqual((gravados[0], saude["estado"], pulsos[-1][:2]), ("indeterminado", "ativo", ("saude", "ok")))

    def test_runner_antigo_com_fila_sem_marca_nao_reinicia_e_avisa_uma_vez(self):
        for extra in ({}, {"codexHome": "/x"}):
            card = card_livre(naFilaTotal=1, naFila=[{"em": ms(20)}], updatedAt=ms(20), **extra)
            del card["conversa"]
            self.enviados.clear()
            for _ in range(3):
                veredito, saude, _p = self.rodada(card)
            self.assertEqual((self.restarts, len(self.enviados)), ([], 1), extra)
            self.assertIn("Nao reiniciei", self.enviados[0])
            self.assertEqual((saude["estado"], saude["tipo"]), ("atencao", "fila_parada"))
            self.assertNotIn("travamento", self.state)
            os.remove(self.tmp / "logs" / ".watchdog-state.json")

    def test_conversa_trocada_pelo_dono_so_volta_a_ativo_com_resposta(self):
        (self.tmp / "logs").mkdir()
        (self.tmp / "logs" / ".watchdog-state.json").write_text(json.dumps(
            {"travamento": {"desde": ms(30), "passo": "reiniciado", "passo_em": ms(20), "conversa": "c1",
                            "avisado": True}}))
        for card in (card_livre(conversa="do-dono"),) * 2 + (
                card_livre(conversa="do-dono", ultimaRespostaEm=ms(-0.01), ultimoErro={"categoria": "outro"}),):
            _v, saude, pulsos = self.rodada(card)
            self.assertEqual((saude["estado"], pulsos[-1][1]), ("indeterminado", "aviso"))
            self.assertNotIn("travamento", json.loads((self.tmp / "logs" / ".watchdog-state.json").read_text()))
        _v, saude, _p = self.rodada(card_livre(conversa="do-dono", ultimaRespostaEm=ms(-0.01)))
        self.assertEqual((saude["estado"], self.enviados), ("ativo", []))
        self.assertNotIn("troca_manual_em", json.loads((self.tmp / "logs" / ".watchdog-state.json").read_text()))

    def test_runner_antigo_working_com_sem_resposta_reinicia(self):
        diag = {"estado": "atencao", "tipo": "sem_resposta", "frase": "x", "sessionId": "s",
                "desde": datetime.fromtimestamp(time.time() - 1200, timezone.utc).isoformat()}
        card = card_livre(status="working", sessionId="s")
        self.rodada(card, diag=diag)
        self.assertEqual(self.restarts, [], "runner novo nao muda")
        del card["conversa"]
        self.rodada(dict(card, sessionId="outra"), diag=diag)
        self.assertEqual(self.restarts, [])
        self.rodada(card, diag=diag)
        self.assertEqual(self.restarts, [None])

    def test_runner_antigo_working_com_poke_maduro_reinicia(self):
        card = card_livre(status="working", sessionId="s")
        antigo = {k: v for k, v in card.items() if k != "conversa"}
        with mock.patch.object(wd, "turno_apos_poke", lambda *a: (time.time() - 1800, time.time() - 900, time.time() - 900)):
            self.rodada(card)
            self.rodada(dict(antigo, ultimaSaidaEm=ms(0.1)))
            self.assertEqual(self.restarts, [], "com atividade medida, ou runner novo, o working vale")
            self.rodada(antigo)
        self.assertEqual(self.restarts, [None])

    def test_runner_antigo_que_recusa_na_idade_de_forcar_avisa_uma_vez_por_marca(self):
        self.resposta_do_restart = (None, "recusado")

        def card(desde_min):
            c = card_travado(pode=False, desde_min=desde_min)
            del c["conversa"]
            return c

        self.rodada(card(5))
        self.assertEqual(self.enviados, [])
        travado = card(20)
        for _ in range(3):
            self.rodada(travado)
        self.assertEqual(self.enviados, ["⚠️ Agente Teste parou de receber mensagens e não consegui reiniciar. "
                                         "Olhe a conversa dele, por favor."])
        livre = card_livre()
        del livre["conversa"]
        self.rodada(livre)
        estado = self.tmp / "logs" / ".watchdog-state.json"
        self.assertNotIn("recusa_fila_avisada", json.loads(estado.read_text()))

    def test_recusa_ou_contexto_na_carencia_nao_mexe_na_conversa(self):
        (self.tmp / "logs").mkdir()
        novas = []
        grande = card_livre(tamanhoDaConversa=99 * 1024 * 1024, updatedAt=ms(90))
        sondado = {"desde": ms(30), "passo": "reiniciado", "passo_em": ms(20), "sonda_em": ms(11),
                   "prazo_em": ms(11), "conversa": "c1"}
        with mock.patch.object(wd.reinicio, "sessao_nova", lambda *a, **k: novas.append(a) or {"ok": True}):
            for tipo in ("recusa", "contexto"):
                for card, inc in ((card_livre(), sondado), (card_travado(), None), (grande, None)):
                    (self.tmp / "logs" / ".watchdog-state.json").write_text(
                        json.dumps({"travamento": dict(inc)} if inc else {}))
                    self.rodada(card, diag={"estado": "atencao", "tipo": tipo, "frase": "x"})
                    self.assertEqual((novas, self.restarts), ([], []), (tipo, card["naFilaTotal"]))

    def test_fora_do_bunker_ou_sessao_morta_nao_age(self):
        for kw in ({"modo": "tmux"}, {"vivo": False}):
            _v, saude, _p = self.rodada(card_travado(), **kw)
            self.assertEqual(saude["tipo"], "ok")
        self.assertEqual(self.restarts, [])

    def test_erro_de_limite_adia_sonda_de_novo_depois_de_60_min_e_fila_travada_segue(self):
        limite = {"estado": "inativo", "tipo": "limite", "frase": "limite", "sessionId": "s", "trecho": "x"}
        interno = {"erroSintetico": True}
        sondas = []

        def rodada(card):
            with mock.patch.object(wd.reinicio, "sonda", lambda *a, **k: sondas.append(a) or "entregue"):
                return self.rodada(card, diag=limite, interno=interno)[0]

        def card(erro_min, **extra):
            return card_livre(ultimoErro={"categoria": "limite", "em": ms(erro_min)}, **extra)

        def abrir(**inc):
            st = {"travamento": dict({"desde": ms(90), "passo": "reiniciado", "passo_em": ms(80), "avisado": True,
                                      "conversa": "c1", "prazo_em": ms(70), "sonda_em": ms(70)}, **inc)}
            (self.tmp / "logs").mkdir(exist_ok=True)
            (self.tmp / "logs" / ".watchdog-state.json").write_text(json.dumps(st))

        abrir()
        self.assertIn("esperando", rodada(card(5)))
        self.assertEqual((sondas, self.restarts), ([], []))
        # o erro venceu: mesmo com o prazo antigo vencido, primeiro uma sonda nova, nunca conversa nova direto
        with mock.patch.object(wd.reinicio, "sessao_nova", side_effect=AssertionError("conversa nova direto")):
            self.assertIn("sonda enviada", rodada(card(61)))
        self.assertEqual((len(sondas), self.restarts), (1, []))
        # limite no transcript com a fila travada: a escada segue
        os.remove(self.tmp / "logs" / ".watchdog-state.json")
        rodada(card_travado(ultimoErro={"categoria": "limite", "em": ms(5)}))
        self.assertEqual(len(self.restarts), 1)

    def _rodada_reiniciada(self, tipo, categoria="outro", interno=None, sid="s"):
        """Reiniciado ha 80 min e com a sonda vencida. Devolve quantas sondas e conversas novas sairam."""
        (self.tmp / "logs").mkdir(exist_ok=True)
        (self.tmp / "logs" / ".watchdog-state.json").write_text(json.dumps({"travamento": {
            "desde": ms(90), "passo": "reiniciado", "passo_em": ms(80), "avisado": True, "conversa": "c1",
            "prazo_em": ms(11), "sonda_em": None if tipo == "login" else ms(11)}}))
        diag = {"estado": "atencao", "tipo": tipo, "frase": "x", "trecho": "x", "sessionId": sid}
        sondas, novas = [], []
        with mock.patch.object(wd.reinicio, "sonda", lambda *a, **k: sondas.append(a) or "entregue"), \
                mock.patch.object(wd.reinicio, "sessao_nova", lambda *a, **k: novas.append(a) or {"codigo": 409, "erro": "ocupado"}):
            self.rodada(card_livre(sessionId="s", ultimoErro={"categoria": categoria, "em": ms(5)}), diag=diag,
                        interno=dict({"erroSintetico": True}, **(interno or {})))
        return len(sondas), len(novas)

    def test_limite_so_no_status_do_transcript_segura_a_conversa_nova(self):
        for tipo in ("limite", "sobrecarga"):
            self.assertEqual(self._rodada_reiniciada(tipo), (0, 0), tipo)
        self.assertEqual(self._rodada_reiniciada("limite", sid="outra"), (0, 1), "diagnostico de outra conversa")

    def test_acesso_negado_sem_login_confirmado_recebe_a_sonda(self):
        self.assertEqual(self._rodada_reiniciada("login"), (1, 0))
        self.assertEqual(self._rodada_reiniciada("login", categoria="login"), (0, 0))
        self.assertEqual(self._rodada_reiniciada("login", interno={"origemLogin": "sondagem"}), (0, 0))

    def test_login_bloqueia_a_escada_venha_de_onde_vier(self):
        diag = {"estado": "atencao", "tipo": "login", "frase": "sem login", "trecho": "loggedIn=false", "sessionId": "s"}
        for origem in ("remote_control", "sondagem"):
            _v, saude, _p = self.rodada(card_travado(), diag=diag, interno={"origemLogin": origem})
            self.assertEqual(self.restarts, [], origem)
        self.assertEqual(saude["tipo"], "login")


if __name__ == "__main__":
    unittest.main()

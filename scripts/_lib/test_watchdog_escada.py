#!/usr/bin/env python3
"""Testes da escada do watchdog.py: reiniciar, provar, conversa nova, desistir.

O runner e um servidor HTTP falso, local, com o card e as rotas que o watchdog usa (GET do card e de /api/saude,
POST /reiniciar, /revive, /resume, /input e DELETE /remove). O watchdog que roda e o de verdade, em subprocesso; o
aviso ao dono sai por um DGCLAW_NOTIFY_CMD que grava em arquivo. O tempo passa envelhecendo o state.

Rodar:  python3 scripts/_lib/test_watchdog_escada.py
"""
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from datetime import datetime, timezone
from unittest import mock
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

AQUI = Path(__file__).resolve().parent
WATCHDOG = AQUI.parent / "watchdog.py"
CARD = "cardTeste123"
PEDIDO = "0a1b2c3d"

_spec = importlib.util.spec_from_file_location("watchdog_escada_sob_teste", WATCHDOG)
wd = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(wd)

REINICIANDO = "⚠️ Agente Teste parou de responder. Estou reiniciando e aviso aqui quando voltar."
VOLTOU = "✅ Tive um problema e fiquei sem responder por cerca de "
DESISTIU = "🚨 Agente Teste continua sem responder mesmo depois de reiniciar"


def ms(minutos_atras=0):
    return int(time.time() * 1000 - minutos_atras * 60000)


class Runner:
    """O card e o que foi pedido. `antigo` nao publica os campos do contrato."""

    def __init__(self, antigo=False):
        self.antigo = antigo
        self.acoes = []      # (acao, query)
        self.sondas = []
        self.consultas = []  # query de cada /input
        self.recusar = False
        self.responde_a_sonda = False
        self.ao_agir = None          # chamado quando chega um /reiniciar, /revive ou /resume
        self.falha_das_acoes = None  # (status, corpo) no lugar de agir, ou "cai": age e nao responde
        self.recusa_da_sonda = None  # codigo do 409 das travas do /input
        self.falhas_da_sonda = 0     # quantos /input seguintes sao recusados antes de digitar
        self.nao_sobe = False        # aceita a acao, mas o `subiuEm` segue o antigo
        self.sonda_incerta = False   # digita e responde 202 sem o recibo do Enter
        self.sessao = 1
        self.pedidas = []            # o conversaNova de cada acao
        self.converte = False        # o /reiniciar abre conversa nova (provedor trocado, historico sumido)
        self.card = {"status": "idle", "sessionId": "s1", "naFila": [], "naFilaTotal": 0, "filaTravada": None,
                     "updatedAt": ms(), "ultimoEventoEm": ms()}
        if not antigo:
            self.card.update(conversa="c1", ultimaRespostaEm=None, reiniciadoEm=None, ultimaSaidaEm=ms(), tamanhoDaConversa=1024)

    def abrir_conversa(self, conversa, session_id=None):
        """Conversa nova no card. No Codex o sessionId so existe depois do primeiro turno."""
        self.card.update(sessionId=session_id, updatedAt=ms(), ultimoEventoEm=ms())
        if not self.antigo:
            self.card["conversa"] = conversa

    def travar_fila(self, desde_min=5, pedido=PEDIDO):
        em = ms(20)
        self.card.update(status="idle", naFila=[{"em": em, "id": pedido}], naFilaTotal=1,
                         filaTravada={"desde": ms(desde_min), "maisAntigoEm": em, "maisAntigoId": pedido, "total": 1,
                                      "podeReiniciar": True})

    def esvaziar(self):
        self.card.update(status="idle", naFila=[], naFilaTotal=0, filaTravada=None, updatedAt=ms(),
                         ultimoEventoEm=ms())


def handler(r):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def responder(self, st, corpo):
            b = json.dumps(corpo).encode()
            self.send_response(st)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

        def do_GET(self):
            if self.path == "/api/saude":
                return self.responder(200, {"ok": True, "agente": {"id": CARD}})
            self.responder(200, {"success": True, "data": r.card})

        def do_DELETE(self):
            r.acoes.append(("remove", ""))
            r.card["status"] = "resumable"
            self.responder(200, {"success": True})

        def do_POST(self):
            n = int(self.headers.get("content-length") or 0)
            corpo = json.loads(self.rfile.read(n) or b"{}") if n else {}
            rota, _, query = self.path.partition("?")
            acao = rota.rsplit("/", 1)[1]
            if acao == "input":
                r.consultas.append(query)
                if r.falhas_da_sonda == "cai":  # digita e nao responde
                    r.sondas.append(corpo["text"])
                    self.close_connection = True
                    return None
                if r.recusa_da_sonda:
                    return self.responder(409, {"code": r.recusa_da_sonda})
                if r.falhas_da_sonda:
                    r.falhas_da_sonda -= 1
                    return self.responder(409, {"code": "NO_PTY", "error": "sem terminal"})
                r.sondas.append(corpo["text"])
                if r.responde_a_sonda:
                    r.card["ultimaRespostaEm"] = ms(-0.001)
                if r.sonda_incerta:
                    return self.responder(202, {"success": True, "data": {"enviado": False, "entregaIncerta": True}})
                return self.responder(200, {"success": True, "data": {"enviado": True}})
            pedida = dict(p.split("=", 1) for p in query.split("&") if "=" in p).get("conversaNova")
            r.pedidas.append(pedida)
            r.acoes.append((acao, "&".join(p for p in query.split("&") if p and not p.startswith("conversaNova="))))
            if r.ao_agir:
                r.ao_agir()
            if r.recusar:
                return self.responder(409, {"code": "RECUSADO"})
            if r.falha_das_acoes == "perde":  # o pedido nem chega a agir, e o vigia fica sem resposta
                self.close_connection = True
                return None
            if r.falha_das_acoes and r.falha_das_acoes != "cai":
                return self.responder(*r.falha_das_acoes)
            if acao == "revive" or r.converte:
                r.sessao += 1
                r.abrir_conversa(pedida or f"c{r.sessao}", f"s{r.sessao}")
                r.card["tamanhoDaConversa"] = 10
            if not r.antigo and not r.nao_sobe:
                r.card["subiuEm"] = ms()
            r.esvaziar()  # a fila anda (ou some) sem que isso prove resposta nenhuma
            if r.falha_das_acoes == "cai":
                self.close_connection = True
                return None
            if acao == "reiniciar":
                return self.responder(202, {"ok": True})
            self.responder(200, {"success": True, "data": r.card})
    return H


class Base(unittest.TestCase):
    antigo = False

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="wd-escada-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.ws = self.tmp / "ws"
        self.logs = self.ws / ".dgclaw" / "logs"
        self.logs.mkdir(parents=True)
        self.runner = Runner(self.antigo)
        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), handler(self.runner))
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.addCleanup(self.srv.server_close)
        self.addCleanup(self.srv.shutdown)
        self.avisos_arq = self.tmp / "avisos.txt"

    def rodar(self, rc=0, **extra):
        env = {"PATH": os.environ["PATH"], "HOME": str(self.tmp / "home"), "LANG": "C.UTF-8",
               "DGCLAW_WORKSPACE": str(self.ws), "DGCLAW_SLUG": "teste", "DGCLAW_NAME": "Agente Teste",
               "DGCLAW_BUNKER_CARD": CARD, "DGCLAW_BUNKER_URL": f"http://127.0.0.1:{self.srv.server_port}",
               "DGCLAW_INJECT_MODE": "bunker", "DGCLAW_REINICIO_PRAZO_S": "10", "DGCLAW_SAUDE_CHECAR_LOGIN": "off",
               "DGCLAW_SERVICE": "dgclaw-teste-inexistente.service",
               "DGCLAW_NOTIFY_CMD": f"cat >> {self.avisos_arq}; echo >> {self.avisos_arq}"}
        env.update(extra)
        p = subprocess.run([sys.executable, str(WATCHDOG)], capture_output=True, text=True, env=env, timeout=120)
        self.assertEqual(p.returncode, rc, p.stdout + p.stderr)
        return p

    def avisos(self):
        return self.avisos_arq.read_text().splitlines() if self.avisos_arq.exists() else []

    def estado(self):
        return json.loads((self.logs / ".watchdog-state.json").read_text())

    def escada(self):
        return json.loads((self.logs / "escada.json").read_text())

    def envelhecer(self, minutos):
        """Passam `minutos` para o incidente."""
        st = self.estado()
        inc = st["travamento"]
        for c in ("desde", "passo_em", "sonda_em", "prazo_em"):
            if inc.get(c):
                inc[c] -= minutos * 60000
        if inc.get("pendente"):
            inc["pendente"]["em"] -= minutos * 60000
        (self.logs / ".watchdog-state.json").write_text(json.dumps(st))

    def acoes(self):
        return [a for a, _q in self.runner.acoes]


class TestSessaoQueNaoProcessa(Base):
    def test_reinicia_fila_anda_sem_resposta_abre_conversa_nova_e_so_entao_volta(self):
        self.runner.travar_fila()
        desde = self.runner.card["filaTravada"]["desde"]
        self.rodar()
        self.assertEqual(self.runner.acoes, [("reiniciar", f"seFilaTravada={desde}&seConversa=c1&seResposta=0"
                                                           f"&seEspera={PEDIDO}")])
        self.assertEqual(self.avisos(), [REINICIANDO])
        self.assertEqual((self.escada()["passo"], self.escada()["n"]), ("reiniciado", 1))

        self.rodar()  # fila vazia, processo de pe, card idle: nada disso e volta
        self.assertEqual(len(self.runner.sondas), 1)
        self.assertIn('responda apenas "ok"', self.runner.sondas[0])
        self.assertEqual(self.avisos(), [REINICIANDO])
        saude = json.loads((self.logs / "saude.json").read_text())
        self.assertNotEqual(saude["estado"], "ativo")
        self.rodar()
        self.assertEqual(len(self.runner.sondas), 1, "uma sonda so por passo")

        self.envelhecer(11)
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar", "revive"])
        self.assertEqual(self.runner.acoes[-1][1], "seOcioso=1&seConversa=c1&seResposta=0&contexto=1")
        self.assertEqual(self.avisos(), [REINICIANDO] * 2)
        self.assertEqual((self.escada()["passo"], self.escada()["n"]), ("sessao_nova", 2))
        self.assertFalse((self.ws / ".dgclaw" / "modo-seguro.json").exists())
        self.assertEqual(len(self.estado()["restarts"]), 2, "cada passo conta no teto")

        nova = self.runner.pedidas[-1]
        self.assertRegex(nova, r"^[a-z0-9-]{8,40}$")
        self.assertEqual(self.runner.card["conversa"], nova)
        inc = self.estado()["travamento"]
        self.assertEqual(inc["sonda_em"], inc["passo_em"], "o recado e a sonda")
        self.rodar()
        self.assertEqual(self.estado()["travamento"]["conversa"], nova, "o id e o que o vigia escolheu")
        self.assertEqual(len(self.runner.sondas), 1, "nao sai sonda depois da conversa nova")
        self.runner.card["ultimaRespostaEm"] = ms(-0.001)  # o agente respondeu o recado
        self.rodar()
        self.assertEqual(len(self.avisos()), 3)
        self.assertTrue(self.avisos()[-1].startswith(VOLTOU), self.avisos())
        self.assertEqual((self.escada()["passo"], self.escada()["n"]), ("voltou", 3))
        self.assertEqual(sorted(self.escada()), ["desde", "em", "n", "passo", "versao"])
        self.assertNotIn("travamento", self.estado())
        self.rodar()
        self.assertEqual(len(self.avisos()), 3, "o voltou sai uma vez so")

    def test_runner_sem_o_contexto_segue_com_a_sonda_na_conversa_nova(self):
        del self.runner.card["reiniciadoEm"]
        self.runner.travar_fila()
        self.rodar()
        self.rodar()
        self.envelhecer(11)
        self.rodar()
        self.assertEqual(self.runner.acoes[-1], ("revive", "seOcioso=1&seConversa=c1&seResposta=0"))
        self.assertIsNone(self.estado()["travamento"]["sonda_em"])
        self.rodar()
        self.assertEqual(len(self.runner.sondas), 2, "sem recado, a conversa nova recebe a sonda")

    def test_desiste_depois_da_conversa_nova_e_nao_age_mais_ate_a_prova(self):
        self.runner.travar_fila()
        self.rodar()
        for _ in range(2):
            self.rodar()
            self.envelhecer(11)
            self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar", "revive"])
        self.assertTrue(self.avisos()[-1].startswith(DESISTIU))
        self.assertIn("conversa nova", self.avisos()[-1])
        self.assertEqual(self.escada()["passo"], "desistiu")
        self.runner.travar_fila(desde_min=40)
        self.envelhecer(60)
        self.rodar()
        self.assertEqual((len(self.runner.acoes), len(self.avisos())), (2, 3))
        self.runner.esvaziar()
        self.runner.card["ultimaRespostaEm"] = ms(-0.001)
        self.rodar()
        self.assertTrue(self.avisos()[-1].startswith(VOLTOU))

    def test_trabalhando_com_saida_no_terminal_nao_sobe_de_passo(self):
        self.runner.travar_fila()
        self.rodar()
        self.runner.card.update(status="working", ultimaSaidaEm=ms())
        self.envelhecer(30)
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar"])

    def test_erro_que_reiniciar_nao_resolve_recomeca_o_prazo(self):
        self.runner.travar_fila()
        self.rodar()
        tr = self.tmp / "home" / ".claude" / "projects" / str(self.ws.resolve()).replace("/", "-")
        tr.mkdir(parents=True)
        (tr / "s1.jsonl").write_text("".join(json.dumps(x) + "\n" for x in (
            {"type": "user", "timestamp": "2026-01-01T10:00:00Z", "sessionId": "s1",
             "message": {"role": "user", "content": "oi"}},
            {"type": "assistant", "timestamp": "2026-01-01T10:00:01Z", "sessionId": "s1", "isApiErrorMessage": True,
             "error": "rate_limit", "message": {"model": "<synthetic>", "role": "assistant", "content": [
                 {"type": "text", "text": "You've hit your weekly limit"}]}})))
        self.envelhecer(30)
        antes = time.time() * 1000
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar"])
        self.assertGreaterEqual(self.estado()["travamento"]["prazo_em"], antes)


class TestRecaida(Base):
    """Travou logo depois de um reinicio que retomou a mesma conversa (`reiniciadoEm`)."""

    def travar(self, **card):
        self.runner.travar_fila()  # a trava comecou ha 5 min
        self.runner.card.update(card)

    def test_vai_direto_para_a_conversa_nova_com_contexto_sem_sonda_e_sem_citar_reinicio(self):
        self.travar(reiniciadoEm=ms(6))
        desde = self.runner.card["filaTravada"]["desde"]
        self.rodar()
        self.assertEqual(self.runner.acoes, [("revive", f"seFilaTravada={desde}&seConversa=c1&seResposta=0"
                                                        f"&seEspera={PEDIDO}&contexto=1")])
        self.assertEqual(self.avisos(), [REINICIANDO])
        self.assertEqual(self.escada()["passo"], "sessao_nova")
        inc = self.estado()["travamento"]
        self.assertEqual(inc["sonda_em"], inc["passo_em"])
        self.rodar()
        self.assertEqual(self.runner.sondas, [])
        self.envelhecer(11)
        self.rodar()
        self.assertEqual(self.acoes(), ["revive"])
        self.assertEqual(self.avisos()[-1], "🚨 Agente Teste continua sem responder mesmo depois de abrir uma "
                                            "conversa nova. É preciso que alguém olhe.")
        self.assertEqual(self.escada()["passo"], "desistiu")

    def test_resposta_ao_recado_e_a_volta(self):
        self.travar(reiniciadoEm=ms(6))
        self.rodar()
        self.runner.card["ultimaRespostaEm"] = ms(-0.001)
        self.rodar()
        self.assertTrue(self.avisos()[-1].startswith(VOLTOU), self.avisos())
        self.assertEqual(self.runner.sondas, [])

    def test_auto_recovery_desligado_nao_age(self):
        self.travar(reiniciadoEm=ms(6))
        self.rodar(DGCLAW_AUTO_RECOVERY="off")
        self.assertEqual(self.runner.acoes, [])

    def _so_reinicia(self, **card):
        self.travar(**card)
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar"])
        self.assertNotIn("contexto", self.runner.acoes[0][1])

    def test_reinicio_antigo_nao_e_recaida(self):
        self._so_reinicia(reiniciadoEm=ms(11))

    def test_trava_anterior_ao_reinicio_nao_e_recaida(self):
        self._so_reinicia(reiniciadoEm=ms(4))

    def test_sem_o_campo_nao_e_recaida(self):
        self._so_reinicia()

    def test_campo_nulo_nao_e_recaida(self):
        self._so_reinicia(reiniciadoEm=None)

    def test_campo_malformado_nao_e_recaida(self):
        sinal = {"desde": 10_000_000}
        for ruim in ("ontem", "9999999", True, float("nan"), float("inf"), -1, [], {}):
            self.assertFalse(wd._recaiu({"reiniciadoEm": ruim}, sinal), repr(ruim))
        self._so_reinicia(reiniciadoEm="ontem")


class TestVigiaQueCaiNoMeio(Base):
    def cair_no(self, acao):
        """Roda ate o pedido de `acao` e deixa o disco como estava quando ele chegou ao runner."""
        self.runner.travar_fila()
        if acao == "revive":
            self.rodar()
            self.rodar()
            self.envelhecer(11)
        state, no_disco = self.logs / ".watchdog-state.json", []
        self.runner.ao_agir = lambda: no_disco.append(state.read_text())
        self.rodar()
        self.runner.ao_agir = None
        self.assertEqual(self.acoes()[-1], acao)
        state.write_text(no_disco[0])
        return json.loads(no_disco[0])["travamento"]["pendente"]

    def test_reinicio_sem_resultado_anotado_conta_como_dado_e_pede_prova(self):
        pedido = self.cair_no("reiniciar")
        self.rodar()
        inc = self.estado()["travamento"]
        self.assertEqual((inc["passo"], inc["passo_em"], self.escada()["passo"]),
                         ("reiniciado", pedido["em"], "reiniciado"))
        self.assertNotIn("pendente", inc)
        self.assertEqual((self.acoes(), len(self.runner.sondas)), (["reiniciar"], 1))

    def test_resposta_entre_o_reinicio_e_a_releitura_vale(self):
        self.cair_no("reiniciar")
        self.runner.card["ultimaRespostaEm"] = ms()
        self.rodar()
        self.assertNotIn("travamento", self.estado())
        self.assertEqual((self.escada()["passo"], self.runner.sondas), ("voltou", []))

    def test_conversa_nova_ja_aberta_nao_e_pedida_de_novo(self):
        pedido = self.cair_no("revive")
        self.rodar()
        inc = self.estado()["travamento"]
        self.assertEqual(self.acoes(), ["reiniciar", "revive"])
        self.assertEqual((inc["passo"], inc["passo_em"], self.escada()["passo"]),
                         ("sessao_nova", pedido["em"], "sessao_nova"))
        self.assertNotIn("pendente", inc)
        self.assertEqual((inc["sonda_em"], len(self.runner.sondas)), (pedido["em"], 1))

    def test_resposta_na_conversa_nova_antes_da_releitura_vale(self):
        self.cair_no("revive")
        self.runner.card["ultimaRespostaEm"] = ms()
        self.rodar()
        self.assertNotIn("travamento", self.estado())
        self.assertTrue(self.avisos()[-1].startswith(VOLTOU), self.avisos())
        self.assertEqual(len(self.runner.sondas), 1)

    def test_conversa_nova_que_nao_abriu_e_descartada_e_pedida_de_novo(self):
        self.cair_no("revive")
        self.runner.card["conversa"] = "c1"
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar", "revive"])
        self.envelhecer(11)
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar", "revive", "revive"])


class TestSessaoMortaSemResultado(Base):
    def morta(self):
        falso = self.tmp / "bin"
        falso.mkdir()
        (falso / "systemctl").write_text("#!/bin/sh\necho enabled\n")
        (falso / "systemctl").chmod(0o755)
        self.runner.card["status"] = "errored"
        return f"{falso}:{os.environ['PATH']}"

    def test_queda_depois_do_resume_aceito_com_terminal_ocioso_pede_a_prova(self):
        path = self.morta()
        state, no_disco = self.logs / ".watchdog-state.json", []
        self.runner.ao_agir = lambda: no_disco.append(state.read_text())
        self.rodar(PATH=path)
        self.runner.ao_agir = None
        state.write_text(no_disco[0])
        (self.logs / "escada.json").unlink()
        self.assertEqual(json.loads(no_disco[0])["travamento"]["pendente"]["acao"], "reiniciado")
        self.rodar(PATH=path)
        self.assertEqual((self.estado()["travamento"]["passo"], self.escada()["passo"]), ("reiniciado",) * 2)
        self.assertEqual((self.acoes().count("resume"), len(self.runner.sondas)), (1, 1))

    def test_resume_sem_resposta_nao_e_repetido_dentro_do_prazo(self):
        path = self.morta()
        self.runner.card["status"] = "resumable"
        self.runner.falha_das_acoes = "perde"
        self.rodar(PATH=path)
        self.rodar(PATH=path)
        self.assertEqual(self.acoes().count("resume"), 1)
        self.assertIsNone(self.estado()["travamento"]["passo"])
        self.assertFalse((self.logs / "escada.json").exists())
        self.envelhecer(11)
        self.rodar(PATH=path)
        self.assertEqual(self.acoes().count("resume"), 2)


class TestPassoSoComOCard(Base):
    """O runner aceitou (2xx): o passo so vale quando o card mostra o processo novo."""

    def aceito_com(self, status):
        self.runner.travar_fila()
        self.runner.card["subiuEm"] = ms(60)
        self.runner.falha_das_acoes = (202, {"ok": True, "data": {"status": status, "conversa": "c1"}})

    def test_202_com_o_agente_em_erro_e_falha(self):
        self.aceito_com("errored")
        self.rodar(rc=1)
        inc = self.estado()["travamento"]
        self.assertEqual((inc["passo"], "pendente" in inc, len(self.estado()["restarts"])), (None, False, 1))
        self.assertFalse((self.logs / "escada.json").exists())
        self.assertEqual(len(self.avisos()), 1)
        self.assertIn("Tentei reiniciar", self.avisos()[0])

    def test_202_com_processo_antigo_fica_pendente_e_confirma_quando_o_novo_sobe(self):
        self.aceito_com("idle")
        self.rodar()
        inc = self.estado()["travamento"]
        self.assertEqual((inc["passo"], inc["pendente"]["acao"]), (None, "reiniciado"))
        self.assertFalse((self.logs / "escada.json").exists())
        self.assertIn("ainda não confirmei", self.avisos()[0])
        self.assertNotIn("Estou reiniciando", self.avisos()[0])
        self.runner.card["subiuEm"] = ms()
        self.rodar()
        self.assertEqual((self.estado()["travamento"]["passo"], self.escada()["passo"]), ("reiniciado",) * 2)

    def test_conversa_nova_com_o_id_certo_e_processo_antigo_nao_e_passo(self):
        self.runner.travar_fila()
        self.rodar()
        self.rodar()
        self.envelhecer(11)
        self.runner.card["subiuEm"] = ms(60)
        self.runner.nao_sobe = True
        self.rodar()
        inc = self.estado()["travamento"]
        self.assertEqual(self.runner.card["conversa"], inc["conversa_pedida"])
        self.assertEqual((inc["passo"], inc["pendente"]["acao"], self.escada()["passo"]),
                         ("reiniciado", "sessao_nova", "reiniciado"))
        self.runner.card["subiuEm"] = ms()
        self.rodar()
        self.assertEqual((self.estado()["travamento"]["passo"], self.escada()["passo"]), ("sessao_nova",) * 2)
        inc = self.estado()["travamento"]
        self.assertEqual((inc["sonda_em"], len(self.runner.sondas)), (inc["passo_em"], 1))

    def test_evento_recente_sem_saida_nao_vira_conversa_nova(self):
        self.runner.travar_fila()
        self.rodar()
        self.envelhecer(30)
        self.runner.card.update(status="working", ultimaSaidaEm=ms(20), ultimoEventoEm=ms())
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar"])

    def test_morta_que_volta_em_erro_nao_diz_que_reiniciou(self):
        falso = self.tmp / "bin"
        falso.mkdir()
        (falso / "systemctl").write_text("#!/bin/sh\necho enabled\n")
        (falso / "systemctl").chmod(0o755)
        self.runner.card["status"] = "resumable"
        self.runner.falha_das_acoes = (200, {"success": True, "data": {"status": "errored", "conversa": "c1"}})
        self.rodar(rc=1, PATH=f"{falso}:{os.environ['PATH']}")
        self.assertFalse((self.logs / "escada.json").exists())
        self.assertEqual(len(self.avisos()), 1)
        self.assertIn("FALHOU", self.avisos()[0])


class TestSinais(Base):
    def mudo(self, saida_min=12, fila_min=12, pedido=PEDIDO):
        self.runner.card.update(status="working", ultimaSaidaEm=ms(saida_min), ultimoEventoEm=ms(saida_min),
                                naFilaTotal=1,
                                naFila=[{"em": ms(fila_min), "id": pedido}])

    def test_mudo_reinicia_com_a_trava_do_mudo(self):
        self.mudo()
        self.runner.card["ultimaRespostaEm"] = resposta = ms(60)
        self.rodar()
        self.assertEqual(self.runner.acoes,
                         [("reiniciar", f"seMudoHa=600000&seConversa=c1&seResposta={resposta}&seEspera={PEDIDO}")])
        self.assertEqual(self.avisos(), [REINICIANDO])

    def test_saida_recente_ou_fila_nova_nao_e_mudo(self):
        for kw in ({"saida_min": 1}, {"fila_min": 1}):
            self.mudo(**kw)
            self.rodar()
        self.assertEqual((self.runner.acoes, self.avisos()), ([], []))

    def test_esperando_o_dono_nunca_e_travamento(self):
        self.mudo()
        self.runner.card["status"] = "waiting_input"
        self.rodar()
        self.assertEqual((self.runner.acoes, self.avisos()), ([], []))

    def test_fila_parada_sem_podeReiniciar_so_age_no_prazo_da_forca_com_forcar(self):
        self.runner.travar_fila(desde_min=5)
        self.runner.card["filaTravada"]["podeReiniciar"] = False
        self.rodar()
        self.assertEqual(self.runner.acoes, [])
        self.runner.travar_fila(desde_min=16)
        self.runner.card["filaTravada"]["podeReiniciar"] = False
        self.envelhecer(11)
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar"])
        self.assertRegex(self.runner.acoes[0][1], rf"&forcar=1&seConversa=c1&seResposta=0&seEspera={PEDIDO}$")

    def test_trava_recusada_so_e_forcada_depois_do_prazo(self):
        self.mudo(saida_min=20, fila_min=20)
        self.runner.recusar = True
        self.rodar()
        self.rodar()
        self.assertEqual([q.split("&seConversa=")[0] for _a, q in self.runner.acoes],
                         ["seMudoHa=600000", "seMudoHa=600000&forcar=1"])
        self.assertEqual(len(self.avisos()), 1)
        self.assertIn("Tentei reiniciar", self.avisos()[0])

    def test_auto_recovery_desligado_so_avisa(self):
        self.mudo()
        self.rodar(DGCLAW_AUTO_RECOVERY="off")
        self.rodar(DGCLAW_AUTO_RECOVERY="off")
        self.assertEqual(self.runner.acoes, [])
        self.assertEqual(len(self.avisos()), 1)
        self.assertIn("desligado", self.avisos()[0])
        self.assertFalse((self.logs / "escada.json").exists())


    def test_o_que_ja_mudou_e_recusa_e_nao_vira_motivo_para_forcar(self):
        self.mudo(saida_min=20, fila_min=20)
        for codigo in ("PEDIDO_JA_SAIU", "JA_RESPONDEU", "CONVERSA_MUDOU"):
            self.runner.falha_das_acoes = (409, {"code": codigo})
            self.rodar()
        self.assertEqual(len(self.runner.acoes), 3)
        self.assertFalse(any("forcar" in q for _a, q in self.runner.acoes), self.runner.acoes)
        self.assertEqual(self.avisos(), [])
        self.assertIsNone(self.estado()["travamento"]["passo"])
        self.assertFalse(self.estado().get("restarts"))

    def test_outro_pedido_na_frente_zera_as_recusas(self):
        self.mudo(saida_min=20, fila_min=20)
        self.runner.recusar = True
        self.rodar()
        self.mudo(saida_min=20, fila_min=19, pedido="ffee0011")
        self.rodar()
        self.assertFalse(any("forcar" in q for _a, q in self.runner.acoes), self.runner.acoes)
        self.assertEqual(self.avisos(), [])
        self.rodar()
        self.assertIn("forcar=1", self.runner.acoes[-1][1], "o mesmo pedido recusado segue para a forca")

    def test_volta_com_retidas_pede_para_conferir_antes_de_reenviar(self):
        for retidas, trecho in ((1, "1 mensagem ficou retida: confira"), (3, "3 mensagens ficaram retidas: confira")):
            self.runner.travar_fila()
            self.runner.card["ultimaRespostaEm"] = None
            self.rodar()
            self.runner.card.update(ultimaRespostaEm=ms(-0.001), retidosIncertos=retidas)
            self.rodar()
            self.assertIn(trecho, self.avisos()[-1])
            self.assertNotIn("me reenvie", self.avisos()[-1])

    def test_respondeu_e_travou_de_novo_e_incidente_novo_sem_dizer_que_voltou(self):
        self.runner.travar_fila()
        self.rodar()
        inc = dict(self.estado()["travamento"], passo_em=ms(20), prazo_em=ms(20))
        (self.logs / ".watchdog-state.json").write_text(json.dumps(dict(self.estado(), travamento=inc)))
        self.runner.travar_fila()
        desde = self.runner.card["filaTravada"]["desde"]
        self.runner.card.update(ultimaRespostaEm=desde - 60000, ultimoErro={"categoria": "outro", "em": desde - 30000})
        self.rodar()
        self.assertFalse(any("Já voltei" in a for a in self.avisos()), self.avisos())
        self.assertEqual(self.acoes(), ["reiniciar", "reiniciar"])
        novo = self.estado()["travamento"]
        self.assertEqual((novo["desde"], novo["avisado"]), (desde, True))

    def test_volta_do_segundo_incidente_sem_o_aviso_do_primeiro_chega_ao_dono(self):
        self.test_volta_do_segundo_incidente_sem_passo_chega_ao_admin(rc=1, DGCLAW_NOTIFY_CMD="exit 1")
        self.assertEqual(len(self.avisos()), 1)

    def test_volta_do_segundo_incidente_sem_passo_chega_ao_admin(self, **no_primeiro):
        self.runner.travar_fila()
        self.rodar(**no_primeiro)
        self.assertEqual(self.escada()["passo"], "reiniciado")
        inc = dict(self.estado()["travamento"], passo_em=ms(20), prazo_em=ms(20))
        (self.logs / ".watchdog-state.json").write_text(json.dumps(dict(self.estado(), travamento=inc)))
        self.runner.travar_fila(5)
        self.runner.card["ultimaRespostaEm"] = ms(6)
        self.runner.card["filaTravada"]["podeReiniciar"] = False  # ainda sem idade para forcar outro reinicio
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar"])
        self.assertIsNone(self.estado()["travamento"]["passo"])
        self.runner.card.update(filaTravada=None, naFila=[], naFilaTotal=0, ultimaRespostaEm=ms(-0.001))
        self.rodar()
        self.assertEqual(self.escada()["passo"], "voltou")
        self.assertIn("Já voltei", self.avisos()[-1])

    def test_volta_com_pedido_ainda_na_fila_nao_pede_reenvio(self):
        for campo in ({"naFilaTotal": 1}, {"reciboPendente": True}):
            self.runner.travar_fila()
            self.runner.card["ultimaRespostaEm"] = None
            self.rodar()
            self.runner.card.update(dict({"ultimaRespostaEm": ms(-0.001), "naFilaTotal": 0}, **campo))
            self.rodar()
            self.assertIn("não precisa reenviar", self.avisos()[-1])
            self.runner.card["reciboPendente"] = False


class TestFalhaDaAcao(Base):
    def test_falha_confirmada_nao_avanca_conta_no_teto_e_nao_repete_o_aviso(self):
        self.runner.travar_fila()
        self.runner.falha_das_acoes = (500, {"error": "quebrou"})
        self.rodar(rc=1)
        self.assertIsNone(self.estado()["travamento"]["passo"])
        self.assertFalse((self.logs / "escada.json").exists())
        self.assertEqual(len(self.estado()["restarts"]), 1)
        self.rodar(rc=1)
        self.assertEqual(self.acoes(), ["reiniciar"] * 2, "tenta de novo na rodada seguinte")
        self.assertEqual(len(self.avisos()), 1, self.avisos())
        self.assertIn("Tentei reiniciar", self.avisos()[0])
        self.runner.falha_das_acoes = None
        self.rodar()
        self.assertEqual(self.avisos()[1:], [REINICIANDO])
        self.assertEqual(self.escada()["passo"], "reiniciado")

    def conversa_nova_sem_resposta(self, falha):
        self.runner.travar_fila()
        self.rodar()
        self.rodar()
        self.envelhecer(11)
        self.runner.falha_das_acoes = falha
        self.rodar()
        self.runner.falha_das_acoes = None

    def test_revive_perdido_com_a_conversa_antiga_nao_da_passo_e_decide_de_novo_no_prazo(self):
        self.conversa_nova_sem_resposta("perde")
        self.assertEqual(self.estado()["travamento"]["pendente"]["acao"], "sessao_nova")
        for _ in range(2):
            self.rodar()
        self.assertEqual((self.acoes(), len(self.runner.sondas)), (["reiniciar", "revive"], 1))
        self.assertEqual((self.estado()["travamento"]["passo"], self.escada()["passo"]), ("reiniciado",) * 2)
        self.envelhecer(11)
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar", "revive", "revive"])
        self.assertEqual(len(self.runner.sondas), 1)

    def test_revive_perdido_com_o_id_pedido_no_card_confirma(self):
        antes = time.time() * 1000
        self.conversa_nova_sem_resposta("cai")  # a releitura logo depois ja confirma
        self.assertEqual(self.escada()["passo"], "sessao_nova")
        self.rodar()
        inc = self.estado()["travamento"]
        self.assertEqual((inc["passo"], self.escada()["passo"]), ("sessao_nova", "sessao_nova"))
        self.assertGreaterEqual(inc["passo_em"], antes - 1000)
        self.assertNotIn("pendente", inc)
        self.assertEqual((self.acoes(), len(self.runner.sondas)), (["reiniciar", "revive"], 1))

    def test_reinicio_sem_resposta_so_vale_se_o_processo_subiu_depois_do_pedido(self):
        self.runner.travar_fila()
        self.runner.card["subiuEm"] = ms(60)
        self.runner.falha_das_acoes = "perde"
        self.rodar()
        self.runner.esvaziar()
        self.rodar()
        inc = self.estado()["travamento"]
        self.assertEqual((inc["passo"], self.runner.sondas, self.acoes()), (None, [], ["reiniciar"]))
        self.assertFalse((self.logs / "escada.json").exists())
        self.assertEqual(len(self.estado()["restarts"]), 1, "a vaga segue gasta")
        self.runner.card["subiuEm"] = ms()
        self.rodar()
        self.assertEqual((self.estado()["travamento"]["passo"], self.escada()["passo"]), ("reiniciado",) * 2)
        self.assertEqual(len(self.runner.sondas), 1)

    def test_reinicio_descartado_no_prazo_mantem_a_vaga_gasta(self):
        self.runner.travar_fila()
        self.runner.falha_das_acoes = "perde"
        self.rodar()
        self.runner.falha_das_acoes = None
        self.envelhecer(11)
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar"] * 2)
        self.assertEqual(len(self.estado()["restarts"]), 2)

    def test_cap_atingido_nao_deixa_pendente(self):
        self.runner.travar_fila()
        agora = wd.datetime.now(wd.timezone.utc).isoformat()
        (self.logs / ".watchdog-state.json").write_text(json.dumps({"restarts": [agora] * 3}))
        self.rodar()
        self.assertEqual(self.acoes(), [])
        self.assertNotIn("pendente", self.estado()["travamento"])

    def test_sessao_morta_com_reinicio_que_falha_nao_marca_passo(self):
        falso = self.tmp / "bin"
        falso.mkdir()
        (falso / "systemctl").write_text("#!/bin/sh\necho enabled\n")
        (falso / "systemctl").chmod(0o755)
        self.runner.card["status"] = "resumable"
        self.runner.falha_das_acoes = (500, {"error": "quebrou"})
        self.rodar(rc=1, PATH=f"{falso}:{os.environ['PATH']}")
        self.assertEqual(self.acoes(), ["resume"])
        self.assertIsNone(self.estado()["travamento"]["passo"])
        self.assertFalse((self.logs / "escada.json").exists())


class TestSemEstadoNaoAge(Base):
    def travar_gravacao(self):
        """O tmp da escrita atomica vira diretorio: toda gravacao do state falha, mesmo como root."""
        (self.logs / ".watchdog-state.json.tmp").mkdir()

    def test_reinicio_sem_gravar_o_estado_nao_sai(self):
        self.runner.travar_fila()
        self.travar_gravacao()
        p = self.rodar(rc=1)
        self.assertEqual(self.runner.acoes, [])
        self.assertIn("nao consegui gravar o estado, e sem ele o teto", p.stdout)
        self.assertIn("IsADirectoryError", p.stderr)
        self.assertFalse((self.logs / "escada.json").exists())

    def test_tentativa_ja_esta_gravada_quando_o_pedido_chega(self):
        vistos = []
        self.runner.ao_agir = lambda: vistos.append(len(self.estado()["restarts"]))
        self.runner.travar_fila()
        self.rodar()
        self.assertEqual(vistos, [1])

    def test_modo_de_seguranca_sem_gravar_o_estado_nao_sai(self):
        state = {}
        ctx = {"state": state, "state_path": self.logs / ".watchdog-state.json", "slug": "teste", "service": "x",
               "now": wd.datetime.now(wd.timezone.utc), "auto_recovery": "on", "max_restarts": 3, "window_min": 60}
        self.travar_gravacao()
        with mock.patch.object(wd.reinicio, "reiniciar_seguro") as seguro, mock.patch.object(wd, "FALHAS", []) as f:
            _t, veredito = wd.cuidar_da_saude({"tipo": "recusa", "estado": "inativo", "frase": "x"}, ctx)
        seguro.assert_not_called()
        self.assertIn("nao consegui gravar o estado", veredito)
        self.assertTrue(f)
        self.assertEqual((state["restarts"], "seguro_incidente" in state), ([], False))


class TestSonda(Base):
    def reiniciado(self):
        self.runner.travar_fila()
        self.rodar()

    def test_sonda_que_nao_chegou_e_tentada_de_novo_e_o_prazo_conta_da_entrega(self):
        self.reiniciado()
        self.envelhecer(9)
        self.runner.falhas_da_sonda = 1
        self.rodar()
        self.assertIsNone(self.estado()["travamento"].get("sonda_em"))
        self.rodar()
        self.assertEqual(len(self.runner.sondas), 1)
        self.envelhecer(9)  # 18 min do passo, 9 da entrega
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar"])
        self.envelhecer(2)
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar", "revive"])

    def test_sonda_sem_confirmacao_nao_e_repetida(self):
        self.reiniciado()
        self.runner.falhas_da_sonda = "cai"
        self.rodar()
        self.rodar()
        self.assertEqual(len(self.runner.sondas), 1)
        self.assertTrue(self.estado()["travamento"]["sonda_em"])

    def test_tres_falhas_sem_sinal_desiste_uma_vez_sem_trocar_a_conversa(self):
        self.reiniciado()
        self.runner.falhas_da_sonda = 99
        for _ in range(5):
            self.rodar()
        self.assertEqual(self.escada()["passo"], "reiniciado", "antes do prazo da prova ainda espera")
        self.envelhecer(30)
        self.rodar()
        self.rodar()
        self.assertEqual(99 - self.runner.falhas_da_sonda, 3)
        self.assertEqual(self.acoes(), ["reiniciar"])
        self.assertEqual(self.escada()["passo"], "desistiu")
        self.assertEqual(self.avisos()[1:], ["⚠️ Não consegui confirmar que Agente Teste voltou a responder. "
                                             "É bom alguém conferir."])

    def test_desligado_depois_do_reinicio_nao_sonda_nem_age_e_a_resposta_fecha(self):
        self.reiniciado()
        self.envelhecer(30)
        for _ in range(2):
            self.rodar(DGCLAW_AUTO_RECOVERY="off")
        self.assertEqual((self.runner.sondas, self.acoes()), ([], ["reiniciar"]))
        self.runner.card["ultimaRespostaEm"] = ms(-0.001)
        self.rodar(DGCLAW_AUTO_RECOVERY="off")
        self.assertTrue(self.avisos()[-1].startswith(VOLTOU))

    def test_tres_falhas_com_sinal_a_escada_segue(self):
        self.reiniciado()
        self.runner.falhas_da_sonda = 99
        for _ in range(3):
            self.rodar()
        self.runner.travar_fila()
        self.envelhecer(30)
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar", "revive"])
        self.runner.falhas_da_sonda = 0
        self.rodar()
        self.assertEqual(self.runner.sondas, [], "na conversa nova o recado e a sonda")
        self.assertEqual(self.escada()["passo"], "sessao_nova")

    def test_sonda_leva_as_travas_e_a_recusa_delas_conta_como_nao_entregue(self):
        self.reiniciado()
        for n, codigo in enumerate(("NAO_ESTA_OCIOSO", "CONVERSA_MUDOU", "JA_RESPONDEU"), 1):
            self.runner.recusa_da_sonda = codigo
            self.rodar()
            self.assertEqual(self.estado()["travamento"]["sonda_falhas"], n)
            self.assertIsNone(self.estado()["travamento"].get("sonda_em"))
        self.assertEqual(self.runner.consultas, ["seOcioso=1&seConversa=c1&seResposta=0"] * 3)
        self.assertEqual(self.runner.sondas, [])


class TestErroNoUltimoTurno(Base):
    def reiniciado(self):
        self.runner.travar_fila()
        self.rodar()
        self.envelhecer(11)

    def test_erro_recente_adia_e_a_sonda_sai_de_novo_depois_do_prazo_do_erro(self):
        self.reiniciado()
        self.rodar()
        self.assertEqual(len(self.runner.sondas), 1)
        for categoria in ("limite", "login", "sobrecarga"):
            self.envelhecer(11)
            self.runner.card["ultimoErro"] = {"categoria": categoria, "em": ms(59)}
            self.rodar()
            inc = self.estado()["travamento"]
            self.assertIsNone(inc["sonda_em"], categoria)
            self.assertGreater(inc["prazo_em"], ms(1), categoria)
        self.assertEqual((len(self.runner.sondas), self.acoes()), (1, ["reiniciar"]))
        self.runner.card["ultimoErro"]["em"] = ms(61)
        self.rodar()
        self.assertEqual(len(self.runner.sondas), 2)

    def test_erro_outro_nao_bloqueia(self):
        self.reiniciado()
        self.runner.card["ultimoErro"] = {"categoria": "outro", "em": ms(1)}
        self.rodar()
        self.assertEqual(len(self.runner.sondas), 1)

    def test_com_fila_travada_a_escada_segue(self):
        self.runner.travar_fila()
        self.runner.card["ultimoErro"] = {"categoria": "limite", "em": ms(1)}
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar"])


class TestConversaDoIncidente(Base):
    def sondado(self):
        self.runner.travar_fila()
        self.rodar()
        self.rodar()
        self.assertEqual(len(self.runner.sondas), 1)

    def dono_troca(self):
        self.runner.abrir_conversa("do-dono", "s-do-dono")

    def test_dono_abre_conversa_nova_do_codex_encerra_calado_sem_sonda(self):
        self.runner.travar_fila()
        self.rodar()
        self.runner.abrir_conversa("do-dono")  # sem sessionId ate o primeiro turno
        self.rodar()
        self.assertEqual((self.runner.sondas, self.acoes()), ([], ["reiniciar"]))
        self.assertEqual(self.avisos(), [REINICIANDO])
        self.assertNotIn("travamento", self.estado())

    def test_reiniciar_que_virou_conversa_nova_segue_ate_a_prova(self):
        self.runner.converte = True
        self.runner.travar_fila()
        self.rodar()
        self.runner.card["sessionId"] = None
        self.rodar()
        self.assertEqual(len(self.runner.sondas), 1)
        self.assertEqual(self.estado()["travamento"]["conversa"], self.runner.pedidas[0])
        self.runner.card["ultimaRespostaEm"] = ms(-0.001)
        self.rodar()
        self.assertTrue(self.avisos()[-1].startswith(VOLTOU), self.avisos())

    def test_modo_de_seguranca_recusado_nao_perde_a_conversa_ainda_nao_conferida(self):
        state = {"travamento": {"desde": ms(20), "passo": "sessao_nova", "conversa": "c1", "conversa_pedida": "pedida01"}}
        nova = wd._pedir_conversa(state, {"conversa": "pedida01"})
        self.assertEqual((state["travamento"]["conversa"], state["travamento"]["conversa_pedida"]), ("pedida01", nova))

    def test_dono_abriu_outra_conversa_fecha_calado_sem_trocar_a_dele(self):
        self.sondado()
        self.dono_troca()
        self.envelhecer(11)
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar"])
        self.assertEqual(self.avisos(), [REINICIANDO])
        self.assertNotIn("travamento", self.estado())
        self.assertEqual(len(self.estado()["restarts"]), 1, "o teto segue pela janela")

    def test_com_prova_na_outra_conversa_quem_foi_avisado_recebe_a_volta(self):
        self.sondado()
        self.dono_troca()
        self.runner.card["ultimaRespostaEm"] = ms(-0.001)
        self.rodar()
        self.assertTrue(self.avisos()[-1].startswith(VOLTOU), self.avisos())
        self.assertNotIn("travamento", self.estado())

    def test_card_sem_o_campo_espera_e_nao_age(self):
        self.sondado()
        del self.runner.card["conversa"]
        self.envelhecer(30)
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar"])
        self.assertEqual(self.estado()["travamento"]["conversa"], "c1")

    def test_acao_recusada_nao_solta_a_conversa(self):
        self.runner.travar_fila()
        self.runner.recusar = True
        self.rodar()
        self.assertEqual(self.estado()["travamento"]["conversa"], "c1")
        self.dono_troca()
        self.rodar()
        self.assertNotIn("travamento", self.estado())
        self.assertEqual(self.acoes(), ["reiniciar"])

    def test_dono_abre_outra_logo_depois_do_reinicio_encerra_calado_sem_sonda(self):
        self.runner.travar_fila()
        self.rodar()
        self.assertEqual(self.estado()["travamento"]["conversa"], "c1", "o reinicio retoma a mesma conversa")
        self.dono_troca()
        self.rodar()
        self.assertEqual((self.runner.sondas, self.acoes()), ([], ["reiniciar"]))
        self.assertEqual(self.avisos(), [REINICIANDO])
        self.assertNotIn("travamento", self.estado())

    def test_dono_abre_outra_logo_depois_de_reiniciar_a_sessao_morta(self):
        falso = self.tmp / "bin"
        falso.mkdir()
        (falso / "systemctl").write_text("#!/bin/sh\necho enabled\n")
        (falso / "systemctl").chmod(0o755)
        path = f"{falso}:{os.environ['PATH']}"
        self.runner.card["status"] = "resumable"
        self.rodar(PATH=path)
        self.assertEqual(self.estado()["travamento"]["conversa"], "c1")
        self.dono_troca()
        self.rodar(PATH=path)
        self.assertEqual((self.runner.sondas, self.acoes()), ([], ["resume"]))
        self.assertNotIn("travamento", self.estado())

    def perdida(self):
        self.sondado()
        self.envelhecer(11)
        self.runner.falha_das_acoes = "cai"
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar", "revive"])
        self.assertEqual(self.estado()["travamento"]["conversa_pedida"], self.runner.pedidas[-1])
        self.runner.falha_das_acoes = None

    def test_resposta_perdida_e_card_com_a_conversa_pedida_segue_o_incidente(self):
        self.perdida()
        self.rodar()
        self.assertEqual(self.estado()["travamento"]["conversa"], self.runner.pedidas[-1])
        self.assertEqual(len(self.runner.sondas), 1, "o recado da conversa nova e a sonda")

    def test_resposta_perdida_e_dono_abre_outra_encerra(self):
        self.perdida()
        self.dono_troca()
        self.rodar()
        self.assertNotIn("travamento", self.estado())
        self.assertEqual(len(self.runner.sondas), 1)

    def ctx_seguro(self, state):
        return {"state": state, "state_path": self.logs / "s.json", "now": wd.datetime.now(wd.timezone.utc),
                "slug": "teste", "service": "x", "auto_recovery": "on", "max_restarts": 3, "window_min": 60}

    def test_modo_de_seguranca_leva_o_id_e_grava_antes_de_agir(self):
        state = {"travamento": {"desde": ms(20), "passo": "reiniciado", "conversa": "c1",
                                "pendente": {"acao": "reiniciado", "em": ms(1)}}}
        visto = []

        def seguro(*_a, conversa=None, **_k):
            visto.append((conversa, json.loads((self.logs / "s.json").read_text())["travamento"]["conversa_pedida"]))
            return {"ok": True}

        with mock.patch.object(wd.reinicio, "reiniciar_seguro", seguro), \
                mock.patch.object(wd, "notify_owner", return_value=True):
            wd.cuidar_da_saude({"tipo": "recusa", "estado": "inativo", "frase": "x"}, self.ctx_seguro(state))
        self.assertEqual(visto[0][0], visto[0][1])
        self.assertEqual(state["travamento"]["conversa"], "c1")
        self.assertNotIn("pendente", state["travamento"])

    def test_modo_de_seguranca_com_a_trava_ocupada_devolve_a_vaga_e_segue_pendente(self):
        import fcntl
        dg = self.ws / ".dgclaw"
        state = {"travamento": {"desde": ms(20), "passo": "reiniciado", "conversa": "c1"}}
        with (dg / "modo-seguro.lock").open("a") as trava, \
                mock.patch.dict(os.environ, {"DGCLAW_WORKSPACE": str(self.ws)}), \
                mock.patch.object(wd.reinicio, "log"), mock.patch.object(wd, "FALHAS", []) as falhas, \
                mock.patch.object(wd, "notify_owner", return_value=True) as aviso:
            fcntl.flock(trava, fcntl.LOCK_EX)
            _t, veredito = wd.cuidar_da_saude({"tipo": "recusa", "estado": "inativo", "frase": "x"},
                                              self.ctx_seguro(state))
        self.assertIn("NAO reiniciei", veredito)
        self.assertEqual((state["restarts"], "seguro_incidente" in state, "seguro_em" in state), ([], False, False))
        self.assertTrue(falhas)
        aviso.assert_not_called()


class TestUmaRodadaPorVez(Base):
    def test_com_a_trava_ocupada_sai_sem_agir(self):
        import fcntl
        self.runner.travar_fila()
        with (self.logs / ".watchdog.lock").open("a") as trava:
            fcntl.flock(trava, fcntl.LOCK_EX)
            p = self.rodar()
        self.assertIn("outra rodada em andamento", p.stdout)
        self.assertEqual((self.runner.acoes, self.avisos()), ([], []))
        self.rodar()
        self.assertEqual(self.acoes(), ["reiniciar"])


class TestDiagnosticoDeOutraConversa(unittest.TestCase):
    def test_sem_resposta_so_vale_com_a_mesma_sessao_no_card(self):
        diag = {"tipo": "sem_resposta", "sessionId": "A", "desde": "2026-01-01T10:00:00Z"}
        for sid, nasce in (("A", True), ("B", False), (None, False)):
            card = {"status": "idle", "sessionId": sid, "conversa": "c1", "ultimaRespostaEm": None}
            self.assertEqual(wd.sinal_de_travamento(card, diag, None, time.time() * 1000) is not None, nasce, sid)


class TestRespostaDepoisDoDiagnostico(unittest.TestCase):
    """`sem_resposta` so vale enquanto o card nao mostra resposta que o diagnostico nao viu."""

    def sinal(self, resposta, visto):
        diag = {"tipo": "sem_resposta", "sessionId": "A", "desde": "2026-01-01T10:00:00Z"}
        card = {"status": "idle", "sessionId": "A", "conversa": "c1", "ultimaRespostaEm": resposta}
        return wd.sinal_de_travamento(card, diag, None, time.time() * 1000, visto) is not None

    def test_descarta_pela_ultima_resposta_vista_ou_pela_pergunta(self):
        em = lambda t: int(wd._data(t).timestamp() * 1000)  # noqa: E731
        visto = "2026-01-01T10:02:00.123Z"  # resposta da 1a pergunta, depois de a 2a (`desde`) chegar
        self.assertTrue(self.sinal(em(visto), visto))
        self.assertFalse(self.sinal(em(visto) + 1, visto))
        self.assertTrue(self.sinal(em("2026-01-01T09:59:00Z"), None))
        self.assertFalse(self.sinal(em("2026-01-01T10:00:01Z"), None))


class TestFecharPendente(unittest.TestCase):
    def inc(self, passo, acao, em):
        return {"passo": passo, "conversa_pedida": "nova", "pendente": {"acao": acao, "em": em}}

    def test_o_passo_nao_anda_para_tras(self):
        for passo in ("sessao_nova", "desistiu"):
            inc = self.inc(passo, "reiniciado", 1000)
            self.assertEqual(wd.fechar_pendente(inc, {"subiuEm": 2000}, 3000), "reiniciado")
            self.assertEqual((inc["passo"], inc["passo_em"], inc["prazo_em"]), (passo, 1000, 3000))

    def test_outra_conversa_encerra_o_pedido_sem_registrar_o_passo(self):
        for acao in ("reiniciado", "sessao_nova"):
            for status in ("idle", "errored"):
                inc = dict(self.inc(None, acao, 1000), conversa="antiga")
                card = {"status": status, "subiuEm": 2000, "conversa": "do dono"}
                self.assertIsNone(wd.fechar_pendente(inc, card, 3000))
                self.assertNotIn("pendente", inc)
                self.assertIsNone(inc["passo"])
        for conversa in ("antiga", "nova"):
            inc = dict(self.inc(None, "reiniciado", 1000), conversa="antiga")
            self.assertEqual(wd.fechar_pendente(inc, {"subiuEm": 2000, "conversa": conversa}, 3000), "reiniciado")

    def test_sem_card_nao_confirma_nem_descarta_antes_do_prazo(self):
        inc = self.inc(None, "reiniciado", 1000)
        self.assertIsNone(wd.fechar_pendente(inc, None, 1000 + 599000))
        self.assertIn("pendente", inc)
        self.assertIsNone(wd.fechar_pendente(inc, None, 1000 + 600000))
        self.assertNotIn("pendente", inc)
        self.assertIsNone(inc["passo"])


class TestCardComErro(unittest.TestCase):
    def test_erro_e_falha_mesmo_com_processo_novo(self):
        for subiu in (500, 2000):
            inc = {"passo": None, "pendente": {"acao": "reiniciado", "em": 1000}}
            self.assertEqual(wd.fechar_pendente(inc, {"status": "errored", "subiuEm": subiu}, 2500), wd.FALHOU)
            self.assertNotIn("pendente", inc)
            self.assertIsNone(inc["passo"])


    def test_processo_que_subiu_e_saiu_e_falha_e_o_antigo_segue_pendente(self):
        for status in ("resumable", "stopped"):
            for acao in ("reiniciado", "sessao_nova"):
                for subiu, esperado in ((500, None), (2000, wd.FALHOU)):
                    inc = {"passo": None, "conversa_pedida": "n", "pendente": {"acao": acao, "em": 1000}}
                    card = {"status": status, "subiuEm": subiu, "conversa": "n"}
                    self.assertEqual(wd.fechar_pendente(inc, card, 2500), esperado)
                    self.assertEqual("pendente" in inc, esperado is None)


class TestFilaParadaComIncidenteAberto(Base):
    def test_agente_reiniciado_que_para_de_novo_com_o_terminal_redesenhando_ainda_avisa(self):
        self.runner.travar_fila()
        self.rodar()
        self.runner.card.update(status="working", naFila=[{"em": ms(35), "id": PEDIDO}], naFilaTotal=1,
                                updatedAt=ms(35), ultimoEventoEm=ms(35), ultimaSaidaEm=ms())
        sess = self.tmp / "home" / ".claude" / "projects" / str(self.ws.resolve()).replace("/", "-")
        sess.mkdir(parents=True)
        em = datetime.fromtimestamp(ms(35) / 1000, timezone.utc).isoformat()
        (sess / "s1.jsonl").write_text(json.dumps({"type": "user", "timestamp": em, "message": {"role": "user", "content": "x"}}) + "\n")
        for _ in range(2):
            self.rodar()
        avisos = [a for a in self.avisos() if "esperando ha 35 min" in a]
        self.assertEqual(len(avisos), 1, self.avisos())
        self.assertIn("Desta vez nao reiniciei", avisos[0])
        saude = json.loads((self.logs / "saude.json").read_text())
        self.assertEqual((saude["estado"], saude["tipo"]), ("atencao", "fila_parada"))
        self.assertEqual(self.acoes(), ["reiniciar"])


class TestFilaParadaComTerminalVivo(unittest.TestCase):
    def test_terminal_redesenhando_nao_esconde_a_fila_parada(self):
        card = {"status": "working", "conversa": "c1", "naFila": [{"em": ms(35), "id": PEDIDO}], "naFilaTotal": 1,
                "updatedAt": ms(35), "ultimoEventoEm": ms(35)}
        for saida, avisa in ((0, True), (35, False)):  # mudo, quem age e a escada
            f = wd.fila_parada(dict(card, ultimaSaidaEm=ms(saida)), time.time() * 1000, 15)
            self.assertEqual(f is not None, avisa)


class TestMudoSemFila(unittest.TestCase):
    def sinal(self, **campos):
        card = {"status": "working", "conversa": "c1", "ultimaSaidaEm": ms(12), "naFila": [], "naFilaTotal": 0}
        card.update(campos)
        s = wd.sinal_de_travamento(card, {}, None, time.time() * 1000)
        return s and s["tipo"]

    def test_so_com_runner_novo_e_sem_saida_nem_evento(self):
        self.assertEqual(self.sinal(codexHome="/x"), "mudo")
        self.assertEqual(self.sinal(codexHome="/x", ultimoEventoEm=ms(11)), "mudo")
        self.assertIsNone(self.sinal(codexHome="/x", ultimoEventoEm=ms(1)))
        self.assertIsNone(self.sinal(ultimaSaidaEm=ms(1)))
        self.assertIsNone(self.sinal(ultimaRespostaEm=ms(1)))
        card = {"status": "working", "ultimaSaidaEm": ms(12), "naFila": [], "naFilaTotal": 0}
        self.assertIsNone(wd.sinal_de_travamento(card, {}, None, time.time() * 1000), "runner antigo exige a fila")


class TestEntregaDaSonda(unittest.TestCase):
    """So `enviado` verdadeiro e sem `entregaIncerta` e entrega provada."""

    def test_tres_resultados(self):
        inject = wd.inject
        casos = ((200, {"success": True, "data": {"enviado": True}}, "entregue"),
                 (202, {"success": True, "data": {"enviado": False, "entregaIncerta": True}}, wd.INCERTO),
                 (200, {"success": True, "data": {"enviado": True, "entregaIncerta": True}}, wd.INCERTO),
                 (202, {"success": True, "data": {"enfileirado": True}}, wd.INCERTO),
                 (-1, None, wd.INCERTO),
                 (409, {"success": False, "code": "SEM_LOGIN"}, "falhou"),
                 (0, None, "falhou"))
        for st, corpo, esperado in casos:
            with mock.patch.object(inject, "resolve_mode", return_value="bunker"), \
                    mock.patch.object(inject, "_bunker_card", return_value=CARD), \
                    mock.patch.object(inject, "aplicar_envelope", side_effect=lambda t, *_a: t), \
                    mock.patch.object(wd.reinicio, "_pedir_metodo", return_value=(st, corpo)) as pedir, \
                    mock.patch.object(wd.reinicio, "log"):
                self.assertEqual(wd.reinicio.sonda("seOcioso=1"), esperado, (st, corpo))
                self.assertEqual(pedir.call_args.args[1], f"/api/agents/{CARD}/input?seOcioso=1")


class TestSessaoGrande(Base):
    def grande(self, ocioso_min=40, mb=31):
        self.runner.card.update(tamanhoDaConversa=mb * 1024 * 1024, ultimoEventoEm=ms(ocioso_min),
                                updatedAt=ms(ocioso_min))

    def test_ociosa_vai_para_conversa_nova_sem_aviso_nem_cap(self):
        self.grande()
        self.rodar()
        self.assertEqual(self.runner.acoes, [("revive", "seOcioso=1&seConversa=c1&seResposta=0")],
                         "a troca por tamanho nao pede contexto")
        self.assertEqual(self.avisos(), [])
        self.assertEqual(self.escada()["passo"], "sessao_grande")
        self.assertNotIn("travamento", self.estado())
        self.assertFalse(self.estado().get("restarts"))

    def test_com_limite_vigente_a_conversa_nao_troca(self):
        for categoria, minutos in (("limite", 35), ("sobrecarga", 35), ("login", 600)):
            self.grande()
            self.runner.card["ultimoErro"] = {"categoria": categoria, "em": ms(minutos)}
            self.rodar()
            self.assertEqual(self.runner.acoes, [], categoria)

    def test_retomada_agora_conta_como_uso_mesmo_com_evento_antigo(self):
        for antigo, recente in (("ultimoEventoEm", "updatedAt"), ("updatedAt", "ultimoEventoEm")):
            self.grande()
            self.runner.card.update({antigo: ms(600), recente: ms(5)})
            self.rodar()
            self.assertEqual(self.runner.acoes, [], recente)

    def test_resposta_perdida_com_a_troca_no_card_nao_e_falha(self):
        self.grande()
        self.runner.falha_das_acoes = "cai"
        self.rodar()
        self.assertEqual(self.acoes(), ["revive"])
        self.assertEqual(self.escada()["passo"], "sessao_grande")

    def test_so_registra_a_troca_com_o_processo_novo_no_card(self):
        self.grande()
        self.runner.card["subiuEm"] = ms(60)
        self.runner.nao_sobe = True
        self.rodar()
        self.assertEqual(self.acoes(), ["revive"])
        self.assertFalse((self.logs / "escada.json").exists())

    def test_conversa_que_ja_respondeu_ou_mudou_nao_e_falha(self):
        self.grande()
        for codigo in ("JA_RESPONDEU", "CONVERSA_MUDOU"):
            self.runner.falha_das_acoes = (409, {"code": codigo})
            self.rodar()
        self.assertEqual(self.avisos(), [])
        self.assertFalse((self.logs / "escada.json").exists())

    def test_recusa_do_runner_fica_para_depois_sem_aviso(self):
        self.grande()
        self.runner.recusar = True
        self.rodar()
        self.assertEqual(self.avisos(), [])
        self.assertFalse((self.logs / "escada.json").exists())

    def test_nao_troca_em_uso_pequena_ou_desligado(self):
        for kw, extra in (({"ocioso_min": 5}, {}), ({"mb": 29}, {}), ({}, {"DGCLAW_SESSAO_TETO_MB": "0"})):
            self.grande(**kw)
            self.rodar(**extra)
        self.assertEqual(self.runner.acoes, [])


class TestSemRunnerNovo(Base):
    """Runner antigo, card do Bunker: reinicio simples com teto, sem escada, sem sonda e sem prometer volta."""
    antigo = True

    def test_um_reinicio_por_sinal_sem_incidente_sonda_nem_volta(self):
        self.runner.travar_fila()
        desde = self.runner.card["filaTravada"]["desde"]
        self.rodar()
        self.assertEqual(self.runner.acoes, [("reiniciar", f"seFilaTravada={desde}")])
        self.assertEqual(self.avisos()[0], "⚠️ Agente Teste parou de receber mensagens e pedi o reinício. Confira "
                                           "na conversa se as mensagens foram atendidas antes de reenviar.")
        self.assertNotIn("quando voltar", self.avisos()[0])
        self.assertEqual(self.escada()["passo"], "reiniciado")
        self.assertNotIn("travamento", self.estado())
        for _ in range(3):
            self.rodar()
        self.runner.card["ultimaRespostaEm"] = ms(-0.001)
        self.rodar()
        self.assertEqual((self.acoes(), len(self.avisos()), self.runner.sondas), (["reiniciar"], 1, []))

    def test_travou_de_novo_reinicia_ate_o_teto(self):
        for _ in range(5):
            self.runner.travar_fila()
            self.rodar()
            st = self.estado()
            st["reinicio_simples_em"] = ms(30)  # o reinicio ficou para tras do sinal novo
            (self.logs / ".watchdog-state.json").write_text(json.dumps(st))
        self.assertEqual(self.acoes(), ["reiniciar"] * 3)
        self.assertEqual(sum("cap atingido" in a for a in self.avisos()), 1)

    def test_auto_recovery_desligado_so_avisa(self):
        self.runner.travar_fila()
        for _ in range(2):
            self.rodar(DGCLAW_AUTO_RECOVERY="off")
        self.assertEqual((self.acoes(), len(self.avisos())), ([], 1))

    def test_conversa_grande_sem_o_campo_nao_mexe(self):
        self.runner.card["ultimoEventoEm"] = ms(90)
        self.runner.card["tamanhoDaConversa"] = 99 * 1024 * 1024
        self.rodar()
        self.assertEqual(self.runner.acoes, [])


class TestSessaoMorta(Base):
    def test_reiniciar_a_morta_nao_conta_como_volta(self):
        falso = self.tmp / "bin"
        falso.mkdir()
        (falso / "systemctl").write_text("#!/bin/sh\necho enabled\n")
        (falso / "systemctl").chmod(0o755)
        path = f"{falso}:{os.environ['PATH']}"
        self.runner.card["status"] = "resumable"
        self.rodar(PATH=path)
        self.assertIn("resume", self.acoes())
        self.assertIn("estava MORTA", self.avisos()[0])
        self.rodar(PATH=path)
        self.assertEqual(len(self.avisos()), 1, "de pe e idle nao e volta")
        self.runner.card["ultimaRespostaEm"] = ms(-0.001)
        self.rodar(PATH=path)
        self.assertTrue(self.avisos()[-1].startswith(VOLTOU))

    def morta(self):
        falso = self.tmp / "bin"
        falso.mkdir()
        (falso / "systemctl").write_text("#!/bin/sh\necho enabled\n")
        (falso / "systemctl").chmod(0o755)
        self.runner.card["status"] = "errored"
        return f"{falso}:{os.environ['PATH']}"

    def test_login_vencido_no_card_nao_reinicia_nem_gasta_tentativa(self):
        path = self.morta()
        self.runner.card["ultimoErro"] = {"categoria": "login", "em": ms(600)}
        for extra in ({}, {"DGCLAW_AUTO_RECOVERY": "off"}):
            self.rodar(PATH=path, **extra)
        self.assertEqual(self.acoes(), [])
        self.assertEqual(len(self.avisos()), 1, "um aviso por episodio")
        self.assertIn("atualize a chave no Cofre", self.avisos()[0])
        self.assertFalse(self.estado().get("restarts"))
        saude = json.loads((self.logs / "saude.json").read_text())
        self.assertEqual((saude["estado"], saude["tipo"], saude["recomendacao"]), ("inativo", "sessao_caida", "refazer_login"))
        self.assertIn("Cofre", saude["comoResolver"])
        self.runner.card["ultimoErro"] = None  # a credencial foi renovada
        self.rodar(PATH=path)
        self.assertIn("resume", self.acoes())

    def test_login_vencido_descarta_a_sonda_que_falhou_por_ele(self):
        self.runner.travar_fila()
        self.rodar()
        self.runner.card["filaTravada"] = None
        self.rodar()
        self.assertTrue(self.estado()["travamento"]["sonda_em"])
        path = self.morta()
        self.runner.card.update(ultimoErro={"categoria": "login", "em": ms(1)}, naFila=[], naFilaTotal=0)
        self.rodar(PATH=path)
        inc = self.estado()["travamento"]
        self.assertIsNone(inc["sonda_em"])
        self.assertLess(time.time() * 1000 - inc["prazo_em"], 60000)

    def test_login_vencido_zera_as_sondas_recusadas_antes_dele(self):
        path = self.morta()
        self.logs.mkdir(parents=True, exist_ok=True)
        (self.logs / ".watchdog-state.json").write_text(json.dumps({"travamento": {
            "desde": ms(40), "tipo": "fila", "passo": "reiniciado", "passo_em": ms(30), "prazo_em": ms(30), "conversa": "c1",
            "avisado": True, "sonda_em": None, "sonda_falhas": 3}}))
        self.runner.card.update(ultimoErro={"categoria": "login", "em": ms(1)}, naFila=[], naFilaTotal=0)
        self.rodar(PATH=path)
        inc = self.estado()["travamento"]
        self.assertEqual((inc["sonda_falhas"], inc["passo"]), (0, "reiniciado"))
        self.assertLess(time.time() * 1000 - inc["prazo_em"], 60000)

    def test_novo_vencimento_depois_de_uma_resposta_avisa_de_novo(self):
        path = self.morta()
        for minutos, resposta, esperados in ((600, None, 1), (500, None, 1), (300, ms(400), 2), (200, ms(400), 2)):
            self.runner.card.update(ultimoErro={"categoria": "login", "em": ms(minutos)}, ultimaRespostaEm=resposta,
                                    emUso={"provedor": "codex", "auth": "assinatura"})
            self.rodar(PATH=path)
            self.assertEqual(len(self.avisos()), esperados, minutos)
        self.assertEqual(self.acoes(), [])

    def test_volta_e_conversa_nova_entre_dois_vencimentos_avisam_os_dois(self):
        path = self.morta()
        login = lambda minutos: {"categoria": "login", "em": ms(minutos)}  # noqa: E731
        for campos, esperados in (({"ultimoErro": login(60)}, 1),
                                  ({"status": "idle", "ultimoErro": None, "ultimaRespostaEm": ms(40)}, 1),
                                  ({"status": "errored", "ultimoErro": login(1), "ultimaRespostaEm": None, "conversa": "c2"}, 2)):
            self.runner.card.update(campos)
            self.rodar(PATH=path)
            self.assertEqual(len(self.avisos()), esperados, campos)

    def test_login_confirmado_no_transcript_avisa_a_falha_e_a_volta(self):
        path = self.morta()
        sess = self.tmp / "home" / ".claude" / "projects" / str(self.ws.resolve()).replace("/", "-")
        sess.mkdir(parents=True)

        def linha(minutos, **campos):
            em = datetime.fromtimestamp(ms(minutos) / 1000, timezone.utc).isoformat()
            return json.dumps(dict({"timestamp": em}, **campos)) + "\n"

        pergunta = {"type": "user", "message": {"role": "user", "content": "x"}}
        erro = {"type": "assistant", "isApiErrorMessage": True, "error": "authentication_failed", "message": {
            "role": "assistant", "model": "<synthetic>", "stop_reason": "stop_sequence",
            "content": [{"type": "text", "text": "Login expired · Please run /login"}]}}
        normal = {"type": "assistant", "message": {"role": "assistant", "model": "claude", "stop_reason": "end_turn",
                                                   "content": [{"type": "text", "text": "oi"}]}}
        arq = sess / "s1.jsonl"
        arq.write_text(linha(20, **pergunta) + linha(19, **erro))
        self.runner.card["ultimoErro"] = {"categoria": "login", "em": ms(19)}
        self.rodar(PATH=path)
        falha = len(self.avisos())  # o aviso tem varias linhas
        self.assertEqual(("\n".join(self.avisos()).count("Erro do sistema"), self.acoes()), (1, []))
        with arq.open("a") as f:
            f.write(linha(2, **pergunta) + linha(1, **normal))
        self.runner.card.update(status="idle", ultimoErro=None, ultimaRespostaEm=ms(1))
        self.rodar(PATH=path)
        self.assertIn("volt", "\n".join(self.avisos()[falha:]))

    def test_sem_runner_novo_a_morta_so_reinicia(self):
        path = self.morta()
        del self.runner.card["conversa"]
        self.rodar(PATH=path)
        self.assertIn("resume", self.acoes())
        self.assertNotIn("travamento", self.estado())
        self.assertIn("reinicio_simples_em", self.estado())


class TestObserveOnly(unittest.TestCase):
    def test_aviso_que_nao_saiu_e_tentado_de_novo(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(wd, "notify_owner", side_effect=[False, True]) as avisar:
            estado = {}
            for _ in range(3):
                wd.observe_only("x", "parou", estado, Path(d) / "s.json")
            self.assertEqual(avisar.call_count, 2)


class TestReinicioSimplesQueNaoPegou(unittest.TestCase):
    def test_a_mesma_trava_depois_do_prazo_pede_de_novo(self):
        sinal = {"tipo": "fila", "desde": ms(40), "pode": True, "fila": {"n": 1, "mais_antigo_em": ms(40), "id": PEDIDO}}
        for minutos, pede in ((5, False), (11, True)):
            with tempfile.TemporaryDirectory() as d, mock.patch.object(wd, "do_restart", return_value=(True, "")) as pedir, \
                    mock.patch.object(wd, "notify_owner", return_value=True):
                ctx = {"state": {"reinicio_simples_em": ms(minutos)}, "state_path": Path(d) / "s.json", "slug": "x",
                       "service": "x", "auto_recovery": "on", "logs_dir": Path(d), "now": datetime.now(timezone.utc),
                       "max_restarts": 3, "window_min": 60}
                wd.reiniciar_simples(sinal, {"tipo": "ok"}, ctx)
                self.assertEqual(pedir.called, pede, minutos)


    def test_sem_resposta_com_pedido_feito_depois_do_reinicio_e_sinal_novo(self):
        for ultimo_pedido, pede in ((25, False), (12, True)):
            sinal = {"tipo": "sem_resposta", "desde": ms(40), "ultimo": ms(ultimo_pedido), "pode": True, "fila": None}
            with tempfile.TemporaryDirectory() as d, mock.patch.object(wd, "do_restart", return_value=(True, "")) as pedir, \
                    mock.patch.object(wd, "notify_owner", return_value=True):
                ctx = {"state": {"reinicio_simples_em": ms(20)}, "state_path": Path(d) / "s.json", "slug": "x",
                       "service": "x", "auto_recovery": "on", "logs_dir": Path(d), "now": datetime.now(timezone.utc),
                       "max_restarts": 3, "window_min": 60}
                wd.reiniciar_simples(sinal, {"tipo": "sem_resposta"}, ctx)
                self.assertEqual(pedir.called, pede, ultimo_pedido)


class TestRecadoAoAdminQueNaoFoiGravado(Base):
    def test_a_volta_e_gravada_na_rodada_seguinte_sem_repetir_o_aviso_ao_dono(self):
        self.runner.travar_fila()
        self.rodar()
        obstaculo = self.logs / "escada.json.tmp"
        obstaculo.mkdir()
        self.runner.card.update(filaTravada=None, naFilaTotal=0, naFila=[], ultimaRespostaEm=ms(-0.001))
        self.rodar(rc=1)  # a falha de gravacao segue aparecendo
        avisos = len(self.avisos())
        self.assertNotIn("travamento", self.estado())
        self.assertEqual(self.escada()["passo"], "reiniciado")
        obstaculo.rmdir()
        self.rodar()
        self.assertEqual(self.escada()["passo"], "voltou")
        self.assertNotIn("escada_devida", self.estado())
        self.assertEqual(len(self.avisos()), avisos)


class TestAvisoDoPassoQueNaoSaiu(Base):
    def test_a_volta_e_avisada_mesmo_sem_o_aviso_do_reinicio(self):
        self.runner.travar_fila()
        self.rodar(rc=1, DGCLAW_NOTIFY_CMD="exit 1")
        self.assertEqual((self.avisos(), self.estado()["travamento"]["passo"]), ([], "reiniciado"))
        self.runner.card.update(filaTravada=None, naFilaTotal=0, naFila=[], ultimaRespostaEm=ms(-0.001))
        self.rodar()
        self.assertEqual(len(self.avisos()), 1)
        self.assertIn("Já voltei", self.avisos()[0])

    def test_volta_provada_sem_o_aviso_sai_depois_mesmo_com_erro_novo(self):
        self.runner.travar_fila()
        self.rodar()
        self.runner.card.update(filaTravada=None, naFilaTotal=0, naFila=[], ultimaRespostaEm=ms(-0.001))
        self.rodar(rc=1, DGCLAW_NOTIFY_CMD="exit 1")
        self.runner.card["ultimoErro"] = {"categoria": "outro", "em": ms(-0.001)}
        self.rodar()
        self.assertIn("Já voltei", self.avisos()[-1])
        self.assertNotIn("travamento", self.estado())

    def test_trava_nova_leva_a_volta_que_nao_saiu_e_exige_outra_prova(self):
        self.runner.travar_fila()
        self.rodar()
        self.runner.esvaziar()
        self.runner.card["ultimaRespostaEm"] = ms(-0.001)
        self.rodar(rc=1, DGCLAW_NOTIFY_CMD="exit 1")
        self.assertNotIn("travamento", self.estado())  # o canal do dono fora do ar nao segura o incidente
        self.runner.travar_fila(5)
        self.runner.card["ultimaRespostaEm"] = ms(6)
        self.runner.card["filaTravada"]["podeReiniciar"] = False
        self.rodar()
        self.assertEqual([a for a in self.avisos() if "Já voltei" in a], [])
        self.assertNotIn("volta_a_avisar", self.estado())
        self.runner.esvaziar()
        self.runner.card["ultimaRespostaEm"] = ms(-0.001)
        self.rodar()
        self.assertEqual(len([a for a in self.avisos() if "Já voltei" in a]), 1)
        self.assertNotIn("travamento", self.estado())

    def test_volta_que_nao_saiu_em_um_dia_e_descartada(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(wd, "notify_owner", return_value=False) as avisar:
            for horas, chamadas, fica in ((1, 1, True), (25, 1, False)):
                estado = {"volta_a_avisar": {"em": ms(horas * 60), "minutos": 5}}
                wd.entregar_volta(estado, Path(d) / "s.json", {})
                self.assertEqual((avisar.call_count, "volta_a_avisar" in estado), (chamadas, fica))

    def test_volta_vencida_nao_passa_para_a_trava_nova(self):
        self.logs.mkdir(parents=True, exist_ok=True)
        for horas, devida in ((25, False), (1, True)):
            (self.logs / ".watchdog-state.json").write_text(json.dumps({"volta_a_avisar": {"em": ms(horas * 60), "minutos": 5}}))
            self.runner.travar_fila(5)
            self.runner.card["filaTravada"]["podeReiniciar"] = False
            self.rodar()
            self.assertEqual(self.estado()["travamento"]["volta_devida"], devida)

    def test_volta_entregue_depois_segue_a_fila_de_agora(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(wd, "notify_owner", return_value=True) as avisar:
            for card in ({"naFilaTotal": 1}, {"status": "working", "naFilaTotal": 0}):
                wd.entregar_volta({"volta_a_avisar": {"em": ms(5), "minutos": 5}}, Path(d) / "s.json", card)
                self.assertIn("não precisa reenviar", avisar.call_args.args[0])

    def test_volta_que_nao_saiu_espera_o_fim_do_limite(self):
        self.logs.mkdir(parents=True, exist_ok=True)
        (self.logs / ".watchdog-state.json").write_text(json.dumps({"volta_a_avisar": {"em": ms(5), "minutos": 5}}))
        self.runner.esvaziar()
        self.runner.card["ultimoErro"] = {"categoria": "limite", "em": ms(1)}
        self.rodar()
        self.assertEqual(self.avisos(), [])
        self.runner.card["ultimoErro"] = None
        self.rodar()
        self.assertIn("Já voltei", self.avisos()[-1])

    def test_sessao_morta_com_o_teto_cheio_nao_perde_a_volta_devida(self):
        path = TestSessaoMortaSemResultado.morta(self)
        state = self.logs / ".watchdog-state.json"
        self.logs.mkdir(parents=True, exist_ok=True)
        agora = datetime.now(timezone.utc).isoformat()
        state.write_text(json.dumps({"volta_a_avisar": {"em": ms(5), "minutos": 5}, "restarts": [agora] * 3}))
        self.rodar(PATH=path)
        self.assertEqual(self.acoes(), [])
        self.assertTrue(self.estado()["travamento"]["volta_devida"])

    def test_sessao_morta_com_o_teto_cheio_avisa_e_depois_diz_que_voltou(self):
        path = TestSessaoMortaSemResultado.morta(self)
        self.logs.mkdir(parents=True, exist_ok=True)
        agora = datetime.now(timezone.utc).isoformat()
        (self.logs / ".watchdog-state.json").write_text(json.dumps({"restarts": [agora] * 3}))
        self.rodar(PATH=path)
        self.assertEqual(len(self.avisos()), 1)
        self.runner.esvaziar()
        self.runner.card["ultimaRespostaEm"] = ms(-0.001)
        self.rodar()
        self.assertIn("Já voltei", self.avisos()[-1])
        self.assertNotIn("travamento", self.estado())

    def test_desistencia_so_fala_do_que_foi_feito(self):
        for ate_onde, texto in ((None, "continua sem responder. "), ("reiniciado", "mesmo depois de reiniciar. ")):
            self.runner.esvaziar()
            self.avisos_arq.unlink(missing_ok=True)
            state = self.logs / ".watchdog-state.json"
            self.logs.mkdir(parents=True, exist_ok=True)
            state.write_text(json.dumps({"travamento": {"desde": ms(40), "tipo": "fila", "passo": ate_onde, "passo_em": ms(30),
                                                        "conversa": "c1", "avisado": True, "sonda_em": ms(11), "prazo_em": ms(11)}}))
            if ate_onde:  # a conversa nova ja foi tentada: o proximo passo e desistir
                inc = self.estado()["travamento"]
                state.write_text(json.dumps({"travamento": dict(inc, passo="desistiu", ate_onde=ate_onde)}))
            self.rodar()
            self.assertIn(texto, self.avisos()[-1])

    def test_subida_depois_de_desistir_nao_troca_o_que_o_admin_sabe(self):
        self.runner.travar_fila()
        self.rodar()
        state = self.logs / ".watchdog-state.json"
        inc = dict(self.estado()["travamento"], passo="desistiu", pendente={"acao": "reiniciado", "em": ms(1)})
        state.write_text(json.dumps(dict(self.estado(), travamento=inc)))
        (self.logs / "escada.json").write_text(json.dumps(dict(self.escada(), passo="desistiu")))
        self.runner.esvaziar()
        self.runner.card["subiuEm"] = ms()
        self.rodar()
        self.assertNotIn("pendente", self.estado()["travamento"])
        self.assertEqual(self.escada()["passo"], "desistiu")

    def test_resposta_na_conversa_escolhida_pelo_dono_seguida_de_limite_espera_e_avisa_a_volta(self):
        self.runner.travar_fila()
        self.rodar()
        self.runner.card.update(filaTravada=None, naFilaTotal=0, naFila=[], conversa="do-dono", ultimaRespostaEm=ms(-0.001),
                                ultimoErro={"categoria": "limite", "em": ms(-0.001)})
        self.rodar()
        self.assertIn("travamento", self.estado())
        self.runner.card["ultimoErro"]["em"] = ms(61)
        self.rodar()
        self.assertIn("Já voltei", self.avisos()[-1])
        self.assertNotIn("travamento", self.estado())

    def test_o_registro_do_passo_vem_antes_do_aviso_ao_dono(self):
        copia = self.tmp / "no-aviso"
        copia.mkdir()
        self.runner.travar_fila()
        self.rodar(DGCLAW_NOTIFY_CMD=f"cat >/dev/null; cp {self.logs}/escada.json {self.logs}/.watchdog-state.json {copia}/")
        self.assertEqual(json.loads((copia / "escada.json").read_text())["passo"], "reiniciado")
        self.assertEqual(json.loads((copia / ".watchdog-state.json").read_text())["travamento"]["passo"], "reiniciado")


class TestPedidoMaisRecente(unittest.TestCase):
    def test_a_rodada_leva_o_ultimo_pedido_ate_a_decisao(self):
        diag = {"tipo": "sem_resposta", "sessionId": "A", "desde": "2026-01-01T10:00:00Z"}
        card = {"status": "idle", "sessionId": "A", "conversa": "c1", "ultimaRespostaEm": None}
        ctx = {"state": {}, "slug": "x", "interno": {"donoUltimoPedidoEm": "2026-01-01T10:30:00Z"}}
        with mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"), \
                mock.patch.object(wd.inject, "_bunker_estado", return_value=card), \
                mock.patch.object(wd, "cuidar_do_travamento", return_value=(False, "", diag)) as cuidar:
            wd._travamento_da_rodada(diag, ctx)
        sinal = cuidar.call_args.args[1]
        self.assertEqual(sinal["ultimo"] - sinal["desde"], 30 * 60000)


class TestReinicioSimplesComQueda(unittest.TestCase):
    def test_o_pedido_fica_no_disco_antes_da_acao_e_sai_se_ela_foi_recusada(self):
        sinal = {"tipo": "fila", "desde": ms(5), "pode": True, "fila": {"n": 1, "mais_antigo_em": ms(5), "id": PEDIDO}}
        for resposta, fica in (((True, ""), True), ((None, "ocupado"), False), ((False, "HTTP 503"), False)):
            with tempfile.TemporaryDirectory() as d:
                disco, na_hora, no_aviso = Path(d) / "s.json", [], []

                def agir(*_a):
                    na_hora.append(json.loads(disco.read_text()).get("reinicio_simples_em"))
                    return resposta
                ctx = {"state": {}, "state_path": disco, "slug": "x", "service": "x", "auto_recovery": "on",
                       "logs_dir": Path(d), "now": datetime.now(timezone.utc), "max_restarts": 3, "window_min": 60}

                def avisar(_msg):
                    no_aviso.append(json.loads(disco.read_text())["reinicio_simples_em"] > 0)
                    return True
                with mock.patch.object(wd, "do_restart", side_effect=agir), mock.patch.object(wd, "notify_owner", avisar):
                    wd.reiniciar_simples(sinal, {"tipo": "ok"}, ctx)
                self.assertIn(no_aviso, ([], [fica]))
                self.assertGreater(na_hora[0], sinal["desde"])
                self.assertEqual(json.loads(disco.read_text())["reinicio_simples_em"] > 0, fica)


class TestTetoSemAvisoEntregue(unittest.TestCase):
    def test_o_aviso_do_teto_e_tentado_ate_sair(self):
        agora = datetime.now(timezone.utc)
        with tempfile.TemporaryDirectory() as d, mock.patch.object(wd, "notify_owner", side_effect=[False, True]) as avisar:
            estado = {"restarts": [agora.isoformat()] * 3}
            for _ in range(3):
                self.assertEqual(wd.attempt_restart("x", "parou", estado, Path(d) / "s.json", agora, 3, 60).estado, "cap")
            self.assertEqual(avisar.call_count, 2)


class TestRecadoAoAdminUmaVezSo(unittest.TestCase):
    def test_queda_entre_o_recado_e_o_state_nao_gera_outro(self):
        with tempfile.TemporaryDirectory() as d:
            ler = lambda: json.loads((Path(d) / "escada.json").read_text())  # noqa: E731
            wd.gravar_escada(Path(d), {"escada_n": 4}, "reiniciado", 1000)
            primeiro, n = ler(), {"escada_n": 4}
            wd.gravar_escada(Path(d), n, "reiniciado", 1000)  # o state de antes da queda
            self.assertEqual((ler(), n["escada_n"]), (primeiro, primeiro["n"]))
            wd.gravar_escada(Path(d), n, "reiniciado", 1000)  # outro reinicio do mesmo incidente
            self.assertEqual(ler()["n"], primeiro["n"] + 1)


class TestErroDoCard(Base):
    def test_com_ultimoErro_no_card_nao_ha_prova(self):
        self.runner.travar_fila()
        self.rodar()
        self.runner.card.update(ultimaRespostaEm=ms(-0.001), ultimoErro={"categoria": "limite", "em": ms()})
        self.rodar()
        self.assertEqual(self.avisos(), [REINICIANDO])
        self.assertIn("travamento", self.estado())


class TestRespostaPosteriorAoSinal(unittest.TestCase):
    """Fora a fila, resposta do card posterior a referencia descarta o sinal."""

    def test_poke_e_mudo(self):
        agora = time.time() * 1000
        diag = {"tipo": "ok"}
        card = {"status": "idle", "conversa": "c1", "ultimaRespostaEm": ms(1)}
        self.assertIsNone(wd.sinal_de_travamento(card, diag, (agora - 12 * 60000) / 1000, agora))
        card["ultimaRespostaEm"] = ms(20)
        self.assertEqual(wd.sinal_de_travamento(card, diag, (agora - 12 * 60000) / 1000, agora)["tipo"], "poke")
        card.update(status="working", ultimaSaidaEm=ms(12), naFila=[{"em": ms(12), "id": PEDIDO}], naFilaTotal=1)
        self.assertEqual(wd.sinal_de_travamento(card, diag, None, agora)["tipo"], "mudo")
        card["ultimaRespostaEm"] = ms(1)
        self.assertIsNone(wd.sinal_de_travamento(card, diag, None, agora))


class TestTrocaDoDonoSemLogin(unittest.TestCase):
    def test_so_diz_que_voltou_quando_o_bloqueio_acaba(self):
        with tempfile.TemporaryDirectory() as d:
            estado = {"travamento": {"desde": ms(30), "tipo": "fila", "passo": "reiniciado", "passo_em": ms(20),
                                     "conversa": "c1", "avisado": True}}
            ctx = {"state": estado, "state_path": Path(d) / "s.json", "slug": "x", "auto_recovery": "on",
                   "logs_dir": Path(d), "service": "x", "now": datetime.now(timezone.utc), "max_restarts": 3, "window_min": 60}
            card = {"status": "idle", "conversa": "do-dono", "ultimaRespostaEm": ms(5), "naFila": [], "naFilaTotal": 0}
            with mock.patch.object(wd, "notify_owner", return_value=True) as avisar:
                wd.cuidar_do_travamento(card, None, {"tipo": "login"}, ctx, True)
                self.assertFalse(avisar.called)
                self.assertIn("travamento", estado)
                wd.cuidar_do_travamento(card, None, {"tipo": "ok"}, ctx, False)
                self.assertIn("Já voltei", avisar.call_args.args[0])
                self.assertNotIn("travamento", estado)


class TestProximoPasso(unittest.TestCase):
    """A decisao, pura."""

    LIM = {"travada": 180000, "forca": 900000, "mudo": 600000, "prova": 600000}
    AGORA = 10_000_000

    def passo(self, inc=None, **f):
        fatos = {"sinal": None, "status": "idle", "bloqueado": False, "prova_em": None,
                 "trabalhando": False, "pronto": True, "ligado": True}
        fatos.update(f)
        return wd.proximo_passo(dict({"desde": self.AGORA - 1_000_000, "passo": None}, **(inc or {})), fatos,
                                self.AGORA, self.LIM)

    def sinal(self, idade, pode=True):
        return {"tipo": "fila", "desde": self.AGORA - idade, "pode": pode}

    def test_sondas_recusadas_so_com_o_pedido_de_antes_do_reinicio_nao_trocam_a_conversa(self):
        inc = {"passo": "reiniciado", "passo_em": self.AGORA - 700000, "sonda_falhas": 3}
        sinal = {"tipo": "sem_resposta", "desde": self.AGORA - 3_600_000, "pode": True}
        for ultimo, acao in ((800000, "desistir"), (650000, "sessao_nova")):
            self.assertEqual(self.passo(inc, sinal=dict(sinal, ultimo=self.AGORA - ultimo)), acao)

    def test_volta_devida_sem_sinal_sai_pela_sonda(self):
        self.assertEqual(self.passo({"passo": None}, sinal=None), "encerrar")
        self.assertEqual(self.passo({"passo": None, "avisado": True}, sinal=None), "sonda")
        inc = {"passo": None, "volta_devida": True}
        self.assertEqual(self.passo(inc, sinal=None), "sonda")
        self.assertEqual(self.passo(inc, sinal=None, pronto=False), "esperar")
        self.assertEqual(self.passo(dict(inc, sonda_em=self.AGORA - 599000), sinal=None), "esperar")
        self.assertEqual(self.passo(dict(inc, sonda_em=self.AGORA - 600000), sinal=None), "desistir")
        self.assertEqual(self.passo(dict(inc, sonda_falhas=3), sinal=None), "desistir")

    def test_sem_login_agora_a_resposta_de_antes_nao_e_volta(self):
        inc = {"passo": "reiniciado", "passo_em": self.AGORA - 500_000}
        for bloqueado, esperado in ((True, "adiar"), (False, "voltou")):
            self.assertEqual(self.passo(inc, prova_em=self.AGORA - 100_000, bloqueado=bloqueado), esperado)

    def test_passo_um_pelos_prazos(self):
        self.assertEqual(self.passo(sinal=self.sinal(100000)), "esperar")
        self.assertEqual(self.passo(sinal=self.sinal(200000)), "reiniciar")
        self.assertEqual(self.passo(sinal=self.sinal(200000, pode=False)), "esperar")
        self.assertEqual(self.passo(sinal=self.sinal(900000, pode=False)), "reiniciar")

    def test_so_a_prova_depois_do_passo_encerra(self):
        inc = {"passo": "reiniciado", "passo_em": self.AGORA - 100000, "sonda_em": 1}
        self.assertEqual(self.passo(inc, prova_em=self.AGORA - 200000), "esperar")
        self.assertEqual(self.passo(inc), "esperar")
        self.assertEqual(self.passo(inc, prova_em=self.AGORA - 1), "voltou")

    def test_sonda_conversa_nova_e_desistencia(self):
        inc = {"passo": "reiniciado", "passo_em": self.AGORA - 700000}
        self.assertEqual(self.passo(inc), "sonda")
        inc["sonda_em"] = 1
        self.assertEqual(self.passo(inc), "sessao_nova")
        self.assertEqual(self.passo(inc, trabalhando=True), "esperar")
        self.assertEqual(self.passo(dict(inc, passo="sessao_nova")), "desistir")
        self.assertEqual(self.passo(dict(inc, passo="desistiu")), "esperar")
        self.assertEqual(self.passo(dict(inc, prazo_em=self.AGORA)), "esperar")

    def test_sonda_esgotada_desiste_so_depois_do_prazo_e_desligado_so_observa(self):
        inc = {"passo": "reiniciado", "passo_em": self.AGORA - 100000, "sonda_falhas": 3}
        self.assertEqual(self.passo(inc), "esperar")
        inc["passo_em"] = self.AGORA - 700000
        self.assertEqual(self.passo(inc), "desistir")
        self.assertEqual(self.passo(dict(inc, sonda_falhas=2), pronto=False), "esperar")
        self.assertEqual(self.passo(inc, ligado=False), "esperar")
        self.assertEqual(self.passo(dict(inc, sonda_falhas=0), ligado=False), "esperar")

    def test_adiado_por_erro_sem_passo_sonda_antes_de_reiniciar(self):
        sinal = {"tipo": "sem_resposta", "desde": self.AGORA - 3_600_000, "pode": True}
        inc = {"sondar": True}
        self.assertEqual(self.passo(inc, sinal=sinal), "sonda")
        self.assertEqual(self.passo(dict(inc, sonda_em=self.AGORA - 599000), sinal=sinal), "esperar")
        self.assertEqual(self.passo(dict(inc, sonda_em=self.AGORA - 600000), sinal=sinal), "reiniciar")
        self.assertEqual(self.passo(dict(inc, sonda_falhas=3), sinal=sinal), "reiniciar")
        ocupado = dict(inc, prazo_em=self.AGORA - 599000)
        self.assertEqual(self.passo(ocupado, sinal=sinal, pronto=False), "esperar")
        self.assertEqual(self.passo(dict(inc, prazo_em=self.AGORA - 600000), sinal=sinal, pronto=False), "reiniciar")
        self.assertEqual(self.passo(ocupado, sinal=self.sinal(3_600_000), pronto=False), "reiniciar", "fila nao")
        self.assertEqual(self.passo(inc, sinal=sinal, ligado=False), "reiniciar", "desligado so observa, sem sonda")

    def test_recaida_pula_o_reinicio_mas_espera_a_idade_minima(self):
        self.assertEqual(self.passo(sinal=self.sinal(180000), recaiu=True), "sessao_nova")
        self.assertEqual(self.passo(sinal=self.sinal(179000), recaiu=True), "esperar")
        self.assertEqual(self.passo(sinal=self.sinal(180000), recaiu=False), "reiniciar")
        self.assertEqual(self.passo(sinal=self.sinal(180000), recaiu=True, status="waiting_input"), "adiar")

    def test_bloqueio_e_espera_do_dono_adiam(self):
        inc = {"passo": "reiniciado", "passo_em": 1, "sonda_em": 1}
        self.assertEqual(self.passo(inc, bloqueado=True), "adiar")
        self.assertEqual(self.passo(inc, status="waiting_input"), "adiar")


if __name__ == "__main__":
    unittest.main(verbosity=1)

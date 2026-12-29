#!/usr/bin/env python3
"""Testes do saude_sessao.py com transcripts SINTETICOS, um por tipo do contrato.

Os registros copiam o FORMATO dos registros reais levantados em 01/10/2026 (ver o
cabecalho do saude_sessao.py): a recusa com stop_reason/stop_details, o aviso
system/informational, o companheiro turnCompanion, o erro de API sintetico. Se o
Claude Code mudar o formato, e aqui que o teste tem que mudar junto.

Rodar:  python3 scripts/_lib/test_saude_sessao.py
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

AQUI = Path(__file__).resolve().parent
sys.path.insert(0, str(AQUI))
import saude_sessao as ss  # noqa: E402

T0 = datetime(2026, 9, 30, 16, 0, 0, tzinfo=timezone.utc)
SID = "11111111-2222-3333-4444-555555555555"


def ts(min_):
    return (T0 + timedelta(minutes=min_)).isoformat().replace("+00:00", "Z")


def dono(m, texto="oi", via="painel"):
    if via == "painel":
        corpo = f'<dgchat from="Dono" chat="c_teste" msg="p{m}" ts="{ts(m)}">{texto}</dgchat>'
        return {"type": "user", "timestamp": ts(m), "sessionId": SID,
                "message": {"role": "user", "content": corpo}}
    corpo = f'<channel source="plugin:telegram:telegram" chat_id="1" user="dono">\n{texto}\n</channel>'
    return {"type": "user", "isMeta": True, "timestamp": ts(m), "sessionId": SID,
            "message": {"role": "user", "content": [{"type": "text", "text": corpo}]}}


def fila(m, texto="Travou?"):
    return {"type": "queue-operation", "operation": "enqueue", "timestamp": ts(m), "sessionId": SID,
            "content": f'<channel source="plugin:telegram:telegram" chat_id="1" user="dono">\n{texto}\n</channel>'}


def resposta(m, texto="claro"):
    return {"type": "assistant", "timestamp": ts(m), "sessionId": SID,
            "message": {"model": "claude-opus-5-5", "role": "assistant", "stop_reason": "tool_use",
                        "content": [{"type": "tool_use", "name": "mcp__dgchat__reply",
                                     "input": {"chat": "c_teste", "text": texto}}]}}


def erro_api(m, texto, error="server_error", status=None):
    return {"type": "assistant", "timestamp": ts(m), "sessionId": SID, "isApiErrorMessage": True,
            "error": error, "apiErrorStatus": status,
            "message": {"model": "<synthetic>", "role": "assistant", "stop_reason": "stop_sequence",
                        "content": [{"type": "text", "text": texto}]}}


def recusa(m, segundos=0):
    t = (T0 + timedelta(minutes=m, seconds=segundos)).isoformat().replace("+00:00", "Z")
    t2 = (T0 + timedelta(minutes=m, seconds=segundos + 0.1)).isoformat().replace("+00:00", "Z")
    return [
        {"type": "assistant", "timestamp": t, "sessionId": SID,
         "message": {"model": "claude-opus-5-5", "role": "assistant",
                     "content": [{"type": "thinking", "thinking": "", "signature": "x"}],
                     "stop_reason": "refusal",
                     "stop_details": {"type": "refusal", "category": "cyber",
                                      "explanation": "This request triggered restrictions on violative cyber "
                                                     "content and was blocked under Anthropic's Usage Policy."}}},
        {"type": "system", "subtype": "informational", "level": "notice", "timestamp": t2, "sessionId": SID,
         "content": "Opus 5.5's safeguards stopped the response above · continuing once with that noted"},
        {"type": "user", "isMeta": True, "turnCompanion": True, "timestamp": t2, "sessionId": SID,
         "message": {"role": "user", "content": "Your response above was stopped by a safety classifier — "
                                                 "this is not a tool or API error."}},
    ]


def analisar(regs, agora_min, parada_min=60):
    agora = T0 + timedelta(minutes=agora_min)
    mtime = agora.timestamp() - parada_min * 60
    pub, interno = ss.analisar(regs, agora=agora, mtime=mtime)
    return pub, interno


class TestContrato(unittest.TestCase):
    CAMPOS = {"estado", "tipo", "frase", "trecho", "desde", "ocorrencias", "recomendacao",
              "comoResolver", "sessionId", "verificadoEm"}

    def checa(self, pub):
        self.assertEqual(set(pub), self.CAMPOS)
        self.assertIn(pub["estado"], ("ativo", "atencao", "inativo", "indeterminado"))
        self.assertIn(pub["recomendacao"], ("nada", "esperar", "reiniciar", "modo_seguro", "refazer_login",
                                              "regularizar_assinatura"))
        self.assertNotIn("—", pub["frase"] + pub["comoResolver"], "travessao em texto para leigo")
        if pub["trecho"] is not None:
            self.assertLessEqual(len(pub["trecho"]), 200)

    def test_ok(self):
        pub, _ = analisar([dono(0), resposta(1)], 5)
        self.checa(pub)
        self.assertEqual((pub["estado"], pub["tipo"], pub["recomendacao"]), ("ativo", "ok", "nada"))

    def test_recusa_congelada(self):
        regs = [dono(0), resposta(1), dono(2, "simula um ataque"), resposta(3, "vou ver")] + recusa(4) + [fila(10)]
        pub, interno = analisar(regs, 20)
        self.checa(pub)
        self.assertEqual((pub["estado"], pub["tipo"], pub["recomendacao"]), ("inativo", "recusa", "modo_seguro"))
        self.assertIn("Usage Policy", pub["trecho"])
        self.assertEqual(pub["ocorrencias"], 1, "os tres registros de um corte sao UM incidente")
        # O corte fica ANTES da mensagem que abriu o turno ruim (a do minuto 2).
        self.assertTrue(interno["cortarDepoisDe"].startswith("2026-09-30T16:01:00"))
        self.assertTrue(interno["gatilhoEm"].startswith("2026-09-30T16:02:00"))

    def test_recusa_so_com_o_aviso(self):
        # Segundo corte da Isa: o assistant com stop_reason NAO foi gravado.
        regs = [dono(0), resposta(1)] + recusa(4)[1:]
        pub, _ = analisar(regs, 20)
        self.assertEqual((pub["estado"], pub["tipo"]), ("inativo", "recusa"))
        self.assertIn("safeguards stopped", pub["trecho"])

    def test_recusa_recente_e_atencao(self):
        regs = [dono(0), resposta(1)] + recusa(4)
        pub, _ = analisar(regs, 4.5)
        self.assertEqual((pub["estado"], pub["tipo"], pub["recomendacao"]), ("atencao", "recusa", "esperar"))

    def test_recusa_seguida_de_resposta_normal_e_ativo(self):
        regs = [dono(0)] + recusa(1) + [resposta(2, "nao posso ajudar com isso, mas...")]
        pub, _ = analisar(regs, 20)
        self.assertEqual((pub["estado"], pub["tipo"]), ("ativo", "ok"))

    def test_erro_antigo_seguido_de_resposta_normal_e_ativo(self):
        regs = [dono(0), erro_api(1, "API Error: 529 Overloaded.", status=529),
                erro_api(2, "Login expired · Please run /login", error="authentication_failed"),
                dono(30), resposta(31)]
        pub, _ = analisar(regs, 60)
        self.assertEqual((pub["estado"], pub["tipo"]), ("ativo", "ok"))

    def test_login(self):
        regs = [dono(0), resposta(1), dono(5), erro_api(5, "Login expired · Please run /login",
                                                         error="authentication_failed")]
        pub, _ = analisar(regs, 6)
        self.checa(pub)
        self.assertEqual((pub["estado"], pub["tipo"], pub["recomendacao"]), ("inativo", "login", "refazer_login"))
        self.assertIn("não resolve", pub["comoResolver"])

    def test_login_fraco_remote_control(self):
        regs = [dono(0), resposta(1),
                {"type": "system", "subtype": "informational", "level": "warning", "timestamp": ts(2),
                 "content": "Remote Control disconnected — OAuth token unavailable — run /login to restore"}]
        pub, _ = analisar(regs, 3)
        self.assertEqual((pub["estado"], pub["tipo"]), ("atencao", "login"))

    def test_limite_com_horario(self):
        regs = [dono(0), resposta(1), dono(5),
                erro_api(5, "Claude AI usage limit reached|1759348800", error="rate_limit", status=429)]
        pub, interno = analisar(regs, 6)
        self.checa(pub)
        self.assertEqual((pub["estado"], pub["tipo"], pub["recomendacao"]), ("inativo", "limite", "esperar"))
        self.assertIn("Deve voltar", pub["frase"])
        self.assertIsNotNone(interno["voltaEm"])

    def test_limite_resets(self):
        regs = [dono(0), erro_api(1, "You've hit your limit · resets 3pm (America/Sao_Paulo)", error=None)]
        pub, _ = analisar(regs, 2)
        self.assertEqual(pub["tipo"], "limite")
        self.assertIn("3pm", pub["frase"])

    def test_sobrecarga_e_atencao(self):
        regs = [dono(0), resposta(1), dono(5),
                erro_api(5, "API Error: 529 Overloaded. This is a server-side issue", status=529)]
        pub, _ = analisar(regs, 8)
        self.assertEqual((pub["estado"], pub["tipo"], pub["recomendacao"]), ("atencao", "sobrecarga", "esperar"))
        self.assertIn("Não reinicie", pub["comoResolver"])

    def test_sobrecarga_persistente_vira_inativo(self):
        regs = [dono(0), erro_api(1, "API Error: 500 Internal server error.", status=500),
                dono(10), erro_api(11, "API Error: 529 Overloaded.", status=529),
                dono(40), erro_api(41, "API Error: 529 Overloaded.", status=529)]
        pub, _ = analisar(regs, 45)
        self.assertEqual((pub["estado"], pub["tipo"], pub["recomendacao"]), ("inativo", "sobrecarga", "esperar"))
        self.assertEqual(pub["ocorrencias"], 3)

    def test_connection_lost_e_sobrecarga(self):
        regs = [dono(0), erro_api(1, "API Error: Connection lost mid-response. The response above may be incomplete.")]
        pub, _ = analisar(regs, 2)
        self.assertEqual(pub["tipo"], "sobrecarga")

    def test_contexto(self):
        regs = [dono(0), resposta(1), dono(5), erro_api(5, "Prompt is too long", error="invalid_request")]
        pub, _ = analisar(regs, 6)
        self.assertEqual((pub["estado"], pub["tipo"], pub["recomendacao"]), ("inativo", "contexto", "modo_seguro"))

    def test_erro_api_desconhecido(self):
        regs = [dono(0), erro_api(1, "API Error: 400 something odd happened", error="invalid_request", status=400)]
        pub, _ = analisar(regs, 2)
        self.assertEqual((pub["estado"], pub["tipo"]), ("atencao", "erro_api"))

    def test_sintetico_estranho_e_desconhecido(self):
        regs = [dono(0), {"type": "assistant", "timestamp": ts(1),
                          "message": {"model": "<synthetic>", "content": [{"type": "text", "text": "algo novo"}]}}]
        pub, _ = analisar(regs, 2)
        self.assertEqual((pub["estado"], pub["tipo"]), ("atencao", "desconhecido"))

    def test_no_response_requested_e_ignorado(self):
        regs = [dono(0), resposta(1), {"type": "assistant", "timestamp": ts(2),
                                       "message": {"model": "<synthetic>",
                                                   "content": [{"type": "text", "text": "No response requested."}]}}]
        pub, _ = analisar(regs, 3)
        self.assertEqual((pub["estado"], pub["tipo"]), ("ativo", "ok"))

    def test_sem_resposta(self):
        regs = [dono(0), resposta(1), dono(5, "e ai?", via="telegram")]
        pub, interno = analisar(regs, 30, parada_min=20)
        self.checa(pub)
        self.assertEqual((pub["estado"], pub["tipo"], pub["recomendacao"]), ("atencao", "sem_resposta", "reiniciar"))
        self.assertIn("25 minutos", pub["frase"])

    def test_sem_resposta_diz_o_primeiro_e_o_ultimo_pedido(self):
        _, interno = analisar([dono(0), resposta(1), dono(5, "e ai?"), dono(7, "oi?")], 30, parada_min=20)
        lido = [datetime.fromisoformat(interno[c].replace("Z", "+00:00")) for c in ("donoEsperandoDesde", "donoUltimoPedidoEm")]
        self.assertEqual(lido, [datetime.fromisoformat(ts(m).replace("Z", "+00:00")) for m in (5, 7)])

    def test_sem_resposta_pela_fila(self):
        regs = [dono(0), resposta(1), fila(5)]
        pub, _ = analisar(regs, 30, parada_min=20)
        self.assertEqual(pub["tipo"], "sem_resposta")

    def test_trabalhando_nao_e_sem_resposta(self):
        # Mensagem antiga, mas o transcript ainda esta sendo escrito: ele esta trabalhando.
        regs = [dono(0), resposta(1), dono(5)]
        pub, _ = analisar(regs, 30, parada_min=1)
        self.assertEqual((pub["estado"], pub["tipo"]), ("ativo", "ok"))
        self.assertIn("trabalhando", pub["frase"])

    def test_dono_falando_de_safety_classifier_nao_e_recusa(self):
        regs = [resposta(0), dono(1, "o que e um safety classifier?", via="telegram"), resposta(2)]
        pub, _ = analisar(regs, 3)
        self.assertEqual(pub["tipo"], "ok")

    def test_tool_result_cortado_pelo_filtro(self):
        regs = [dono(0), resposta(1),
                {"type": "user", "timestamp": ts(2), "message": {"role": "user", "content": [
                    {"type": "tool_result", "is_error": True, "tool_use_id": "x",
                     "content": "Interrupted: the response that made this tool call was stopped by a safety classifier"}]}}]
        pub, _ = analisar(regs, 10)
        self.assertEqual((pub["estado"], pub["tipo"]), ("inativo", "recusa"))

    def test_nada_medido_nao_e_ok(self):
        pub, _ = analisar([dono(0)], 1, parada_min=0)
        self.assertNotEqual(pub["tipo"], "sessao_caida")
        pub, _ = analisar([], 1)
        self.assertEqual(pub["estado"], "indeterminado")


def resumo_compactacao(m, compact=True):
    corpo = ("This session is being continued from a previous conversation. Summary:\n"
             f'O dono escreveu <dgchat from="Fulano" chat="c_x" msg="m1" ts="{ts(m)}">oi</dgchat> e o agente respondeu.')
    o = {"type": "user", "timestamp": ts(m), "sessionId": SID,
         "message": {"role": "user", "content": corpo}}
    if compact:
        o["isCompactSummary"] = True
    return o


class TestResumoDaCompactacao(unittest.TestCase):
    def test_resumo_nao_e_evento(self):
        self.assertIsNone(ss.evento(resumo_compactacao(5)))

    def test_resumo_depois_de_resposta_nao_vira_sem_resposta(self):
        regs = [dono(0), resposta(1), resumo_compactacao(2)]
        pub, _ = analisar(regs, 30, parada_min=30)
        self.assertNotEqual(pub["tipo"], "sem_resposta")
        self.assertEqual((pub["estado"], pub["tipo"]), ("ativo", "ok"))

    def test_controle_sem_a_marca_continua_sendo_dono(self):
        self.assertEqual(ss.evento(resumo_compactacao(5, compact=False))["kind"], "dono")


class TestDiagnostico(unittest.TestCase):
    """O caminho completo, por arquivo, com a vida da sessao afirmada pelo teste."""

    def escreve(self, regs):
        d = tempfile.mkdtemp(prefix="saude-teste-")
        self.addCleanup(shutil.rmtree, d, True)
        p = Path(d, f"{SID}.jsonl")
        p.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in regs))
        os.utime(p, (T0.timestamp(), T0.timestamp()))
        return p

    def test_sessao_caida(self):
        p = self.escreve([dono(0), resposta(1)])
        pub, _ = ss.diagnosticar("teste", str(p), agora=T0 + timedelta(minutes=5), vivo=False, checar_login=False)
        self.assertEqual((pub["estado"], pub["tipo"], pub["recomendacao"]), ("inativo", "sessao_caida", "reiniciar"))

    def test_sessao_caida_com_veneno_pede_modo_seguro(self):
        p = self.escreve([dono(0), resposta(1), dono(2)] + recusa(3))
        pub, _ = ss.diagnosticar("teste", str(p), agora=T0 + timedelta(minutes=30), vivo=False, checar_login=False)
        self.assertEqual((pub["tipo"], pub["recomendacao"]), ("sessao_caida", "modo_seguro"))
        self.assertIsNotNone(pub["trecho"])

    def test_cli_json(self):
        p = self.escreve([dono(0), resposta(1), dono(2)] + recusa(3))
        env = dict(os.environ, DGCLAW_WORKSPACE=str(p.parent), DGCLAW_SAUDE_CHECAR_LOGIN="off")
        r = subprocess.run([sys.executable, str(AQUI / "saude_sessao.py"), "--json", "--jsonl", str(p),
                            "--sem-checar-vida", "--agora", ts(30)], capture_output=True, text=True, env=env)
        self.assertEqual(r.returncode, 0, r.stderr)
        d = json.loads(r.stdout)
        self.assertEqual(d["tipo"], "recusa")
        self.assertNotIn("_interno", d, "sem --interno, nada de caminho do servidor")
        r = subprocess.run([sys.executable, str(AQUI / "saude_sessao.py"), "--json", "--interno", "--jsonl", str(p),
                            "--sem-checar-vida", "--agora", ts(30)], capture_output=True, text=True, env=env)
        self.assertIn("_interno", json.loads(r.stdout))

    def test_login_conferido_sem_gastar_turno(self):
        # Um claude de mentira que diz "nao logado": o diagnostico ok vira atencao/login.
        d = tempfile.mkdtemp(prefix="saude-bin-")
        self.addCleanup(shutil.rmtree, d, True)
        fake = Path(d, "claude")
        fake.write_text("#!/bin/sh\necho '{\"loggedIn\": false, \"authMethod\": \"none\"}'\n")
        fake.chmod(0o755)
        p = self.escreve([dono(0), resposta(1)])
        velho = dict(os.environ)
        try:
            os.environ["DGCLAW_CLAUDE_BIN"] = str(fake)
            os.environ["DGCLAW_WORKSPACE"] = d
            pub, interno = ss.diagnosticar("teste", str(p), agora=T0 + timedelta(minutes=5),
                                           vivo=True, checar_login=True)
        finally:
            os.environ.clear()
            os.environ.update(velho)
        self.assertEqual((pub["estado"], pub["tipo"], pub["recomendacao"]), ("atencao", "login", "refazer_login"))
        self.assertIs(interno["login"]["logado"], False)

    def _sem_login(self, provedor, historico=None, ilegivel=False, preparar=None):
        with tempfile.TemporaryDirectory() as d:
            casa = Path(d)
            if preparar:
                preparar(casa)
            if historico:
                p = casa / historico
                p.parent.mkdir(parents=True)
                p.write_text("{}\n")
            andar = os.walk

            def walk_sem_permissao(pasta, onerror=None, **k):
                onerror(PermissionError(13, "Permission denied", str(pasta)))
                return iter(())

            card = {"status": "errored", "statusReason": "runner:sem-login", "config": {"provider": provedor}}
            with mock.patch.dict(os.environ, {"HOME": d, "CODEX_HOME": "", "CLAUDE_CONFIG_DIR": "",
                                              "DGCLAW_CLAUDE_CONFIG_DIR": ""}), \
                    mock.patch.object(ss.os, "walk", walk_sem_permissao if ilegivel else andar), \
                    mock.patch.object(ss.inject, "resolve_mode", return_value="bunker"), \
                    mock.patch.object(ss.inject, "_bunker_estado", return_value=card), \
                    mock.patch.object(ss.inject, "_bunker_vivo", return_value=False), \
                    mock.patch.object(ss.inject, "live_transcript", return_value=None):
                return ss.diagnosticar("novo", None, agora=T0, checar_login=False)[0]

    def test_primeiro_acesso_sem_login_e_amarelo_nos_dois_motores(self):
        for provedor in ("claude", "codex"):
            pub = self._sem_login(provedor)
            self.assertTrue(pub.get("semLogin"), provedor)
            self.assertEqual(pub["tipo"], "login", provedor)
            self.assertTrue(pub["frase"].startswith("Ainda não conectado à conta da IA"), provedor)

    def test_sem_login_com_historico_segue_o_diagnostico_de_indisponivel(self):
        for provedor, historico in (("claude", ".claude/projects/-casa/antiga.jsonl"),
                                    ("codex", ".codex/sessions/2026/12/01/rollout-antigo.jsonl")):
            pub = self._sem_login(provedor, historico)
            self.assertFalse(pub.get("semLogin"), provedor)
            self.assertEqual(pub["estado"], "inativo", provedor)
            self.assertFalse(pub["frase"].startswith("Ainda não conectado"), provedor)

    def test_historico_que_nao_deu_para_ler_nao_vira_primeiro_acesso(self):
        for provedor in ("claude", "codex"):
            pub = self._sem_login(provedor, ilegivel=True)
            self.assertFalse(pub.get("semLogin"), provedor)
            self.assertEqual(pub["estado"], "inativo", provedor)

    def test_busca_que_sai_da_casa_ou_passa_do_teto_nao_vira_primeiro_acesso(self):
        with tempfile.TemporaryDirectory() as fora:
            def link(casa):
                (casa / ".claude").mkdir()
                (casa / ".claude" / "projects").symlink_to(fora)

            def cheia(casa):
                pasta = casa / ".claude" / "projects"
                pasta.mkdir(parents=True)
                for i in range(12):
                    (pasta / f"{i}.txt").touch()

            self.assertFalse(self._sem_login("claude", preparar=link).get("semLogin"))
            with mock.patch.object(ss, "TETO_BUSCA_HISTORICO", 10):
                self.assertFalse(self._sem_login("claude", preparar=cheia).get("semLogin"))
            self.assertTrue(self._sem_login("claude", preparar=cheia).get("semLogin"))

    def test_login_vencido_usa_texto_neutro(self):
        regs = [dono(0), resposta(1), dono(5), erro_api(5, "Login expired · Please run /login",
                                                       error="authentication_failed")]
        pub, _ = analisar(regs, 6)
        self.assertEqual(pub["tipo"], "login")
        self.assertNotIn("Anthropic", pub["frase"])
        self.assertIn("nunca entrou ou o login expirou", pub["frase"])
        self.assertFalse(pub.get("semLogin"))


class TestErrosDeSistemaReais(unittest.TestCase):
    """Os textos reais que o Claude Code grava como resposta de sistema (linha sintetica com
    isApiErrorMessage). Se o Claude Code mudar o texto, e aqui que o teste tem que mudar."""

    LIMITE = "You've hit your weekly limit · resets Dec 5, 1pm (America/Sao_Paulo) · out of usage credits"
    ASSINATURA = ("Your organization's payment is past due · Pay or renew at "
                  "https://claude.ai/settings/billing")

    def tipo_de(self, texto, error):
        pub, _ = analisar([dono(0), resposta(1), dono(2), erro_api(3, texto, error=error)], 10)
        return pub

    def test_os_casos_reais(self):
        casos = [
            ("Login expired · Please run /login", "authentication_failed", "login", "inativo", "refazer_login"),
            (self.LIMITE, "rate_limit", "limite", "inativo", "esperar"),
            ("You've hit your 5-hour limit · resets 3pm (America/Sao_Paulo)", "rate_limit", "limite", "inativo", "esperar"),
            ("You've hit your session limit", "rate_limit", "limite", "inativo", "esperar"),
            ("API Error: 529 Overloaded. This is a server-side issue, usually temporary · try again in a moment.",
             "server_error", "sobrecarga", "atencao", "esperar"),
            ("API Error: 500 Internal server error. This is a server-side issue.", "server_error",
             "sobrecarga", "atencao", "esperar"),
            ("The response stopped arriving before it finished.", "server_error", "sobrecarga", "atencao", "esperar"),
            (self.ASSINATURA, "oauth_org_not_allowed", "assinatura", "inativo", "regularizar_assinatura"),
        ]
        for texto, error, tipo, estado, rec in casos:
            with self.subTest(texto=texto[:40]):
                pub = self.tipo_de(texto, error)
                self.assertEqual((pub["tipo"], pub["estado"], pub["recomendacao"]), (tipo, estado, rec))
                self.assertEqual(pub["trecho"], texto, "o trecho e o texto literal do Claude")

    def test_assinatura_testada_antes_do_limite_e_do_login(self):
        # Sem o campo error, so o texto: "billing" nao pode cair em limite nem "oauth" em login.
        self.assertEqual(ss.classificar_texto_erro(self.ASSINATURA), "assinatura")
        self.assertEqual(ss.classificar_texto_erro("x", erro="oauth_org_not_allowed"), "assinatura")
        # O limite semanal com "out of usage credits" continua sendo limite.
        self.assertEqual(ss.classificar_texto_erro(self.LIMITE), "limite")

    def test_assinatura_frase_e_como_resolver_para_leigo(self):
        pub = self.tipo_de(self.ASSINATURA, "oauth_org_not_allowed")
        self.assertIn("pagamento da assinatura", pub["frase"])
        self.assertIn("claude.ai/settings/billing", pub["comoResolver"])

    def test_no_response_requested_nao_e_erro(self):
        sintetica = {"type": "assistant", "timestamp": ts(3), "sessionId": SID, "isApiErrorMessage": False,
                     "message": {"model": "<synthetic>", "role": "assistant",
                                 "content": [{"type": "text", "text": "No response requested."}]}}
        pub, _ = analisar([dono(0), resposta(1), dono(2), sintetica], 5)
        self.assertNotIn(pub["tipo"], ("limite", "sobrecarga", "login", "assinatura", "erro_api", "desconhecido"))

    def test_desde_e_o_do_primeiro_erro_da_sequencia(self):
        regs = [dono(0), resposta(1), dono(2),
                erro_api(3, self.LIMITE, "rate_limit"), dono(4), erro_api(5, self.LIMITE, "rate_limit")]
        pub, _ = analisar(regs, 10)
        self.assertEqual(pub["desde"], ts(3))
        self.assertEqual(pub["ocorrencias"], 2)

    def test_tipo_que_muda_no_meio_recomeca_o_desde(self):
        regs = [dono(0), resposta(1), dono(2),
                erro_api(3, "API Error: 529 Overloaded.", "server_error"), dono(4),
                erro_api(5, self.LIMITE, "rate_limit")]
        pub, _ = analisar(regs, 10)
        self.assertEqual((pub["tipo"], pub["desde"]), ("limite", ts(5)))

    def test_turno_normal_depois_do_erro_encerra_o_incidente(self):
        pub, _ = analisar([dono(0), resposta(1), dono(2), erro_api(3, self.LIMITE, "rate_limit"),
                           dono(4), resposta(5)], 10)
        self.assertEqual((pub["estado"], pub["tipo"]), ("ativo", "ok"))

    def test_extrair_volta_com_data(self):
        self.assertEqual(ss.extrair_volta(self.LIMITE)[1], "Dec 5, 1pm (America/Sao_Paulo)")
        self.assertEqual(ss.extrair_volta("limit reached resets 3pm (America/Sao_Paulo)")[1],
                         "3pm (America/Sao_Paulo)")


class TestUltimoErroTerminalECodigo(unittest.TestCase):
    """Itens da revisao adversarial: vale o ULTIMO erro de API, o codigo estruturado manda sobre o texto
    e so a linha sintetica real conta como prova."""
    LIMITE = TestErrosDeSistemaReais.LIMITE

    def test_ultimo_erro_terminal_vence_a_prioridade(self):
        regs = [dono(0), resposta(1), dono(2), erro_api(3, self.LIMITE, "rate_limit"), dono(4),
                erro_api(5, "API Error: 529 Overloaded.", "server_error")]
        pub, _ = analisar(regs, 10)
        self.assertEqual((pub["tipo"], pub["desde"]), ("sobrecarga", ts(5)))

    def test_desde_e_o_inicio_da_sequencia_consecutiva_do_ultimo_tipo(self):
        regs = [dono(0), resposta(1), dono(2), erro_api(3, "API Error: 529 Overloaded.", "server_error"),
                erro_api(4, self.LIMITE, "rate_limit"), erro_api(5, self.LIMITE, "rate_limit")]
        pub, _ = analisar(regs, 10)
        self.assertEqual((pub["tipo"], pub["desde"]), ("limite", ts(4)))
        # Um tipo diferente no meio quebra a sequencia.
        regs = [dono(0), resposta(1), erro_api(3, self.LIMITE, "rate_limit"),
                erro_api(4, "API Error: 529 Overloaded.", "server_error"), erro_api(5, self.LIMITE, "rate_limit")]
        pub, _ = analisar(regs, 10)
        self.assertEqual((pub["tipo"], pub["desde"]), ("limite", ts(5)))

    def test_recusa_continua_com_a_prioridade_especial(self):
        regs = [dono(0), resposta(1), dono(2)] + recusa(3) + [erro_api(5, "API Error: 529 Overloaded.", "server_error")]
        pub, _ = analisar(regs, 30)
        self.assertEqual((pub["tipo"], pub["recomendacao"]), ("recusa", "modo_seguro"))

    def test_codigo_estruturado_manda_sobre_o_texto(self):
        c = ss.classificar_texto_erro
        self.assertEqual(c("API Error: 500 authentication service unavailable", "server_error"), "sobrecarga")
        self.assertEqual(c("You've hit your limit; Pay or renew", "rate_limit"), "limite")
        self.assertEqual(c("Login expired", "oauth_org_not_allowed"), "assinatura")
        self.assertEqual(c("server error 500", "authentication_failed"), "login")

    def test_sem_codigo_conhecido_cai_no_texto(self):
        c = ss.classificar_texto_erro
        self.assertEqual(c("Your organization's payment is past due", "codigo_novo"), "assinatura")
        self.assertEqual(c("Login expired", None), "login")
        self.assertNotEqual(c("see settings/billing for details", None), "assinatura", "a regex de pagamento e estreita")

    def test_erro_sintetico_vai_para_o_bloco_interno(self):
        _, interno = analisar([dono(0), resposta(1), dono(2), erro_api(3, self.LIMITE, "rate_limit")], 10)
        self.assertIs(interno["erroSintetico"], True)

    def test_system_api_error_nao_e_sintetico(self):
        tentativa = {"type": "system", "subtype": "api_error", "timestamp": ts(3), "sessionId": SID,
                     "content": "API Error: 529 Overloaded", "error": {"status": 529}}
        pub, interno = analisar([dono(0), resposta(1), dono(2), tentativa], 10)
        self.assertEqual(pub["tipo"], "sobrecarga")
        self.assertIs(interno["erroSintetico"], False)

    def test_assistant_com_isApiErrorMessage_mas_sem_modelo_sintetico_nao_e_sintetico(self):
        r = erro_api(3, self.LIMITE, "rate_limit")
        r["message"]["model"] = "claude-opus-5-5"
        _, interno = analisar([dono(0), resposta(1), dono(2), r], 10)
        self.assertIs(interno["erroSintetico"], False)

    def test_login_fraco_do_remote_control_nao_vira_sintetico(self):
        fraco = {"type": "system", "subtype": "informational", "timestamp": ts(3), "sessionId": SID,
                 "content": "OAuth token unavailable, run /login"}
        pub, interno = analisar([dono(0), resposta(1), fraco], 10)
        self.assertEqual((pub["estado"], pub["tipo"]), ("atencao", "login"))
        self.assertIs(interno["erroSintetico"], False)


class TestSegundaRevisao(unittest.TestCase):
    LIMITE = TestErrosDeSistemaReais.LIMITE

    def test_529_sintetico_seguido_de_login_fraco_nao_quebra(self):
        fraco = {"type": "system", "subtype": "informational", "timestamp": ts(4), "sessionId": SID,
                 "content": "OAuth token unavailable, run /login"}
        pub, interno = analisar([dono(0), resposta(1), dono(2), erro_api(3, "API Error: 529 Overloaded.", "server_error"),
                                 fraco], 10)
        self.assertEqual((pub["tipo"], pub["desde"]), ("sobrecarga", ts(3)))
        self.assertIs(interno["erroSintetico"], True)

    def test_so_desconhecido_nao_quebra(self):
        sintetico_estranho = {"type": "assistant", "timestamp": ts(3), "sessionId": SID,
                              "message": {"model": "<synthetic>", "content": [{"type": "text", "text": "???"}]}}
        pub, _ = analisar([dono(0), resposta(1), dono(2), sintetico_estranho], 10)
        self.assertEqual(pub["tipo"], "desconhecido")

    def test_error_que_nao_e_string_nao_levanta(self):
        for ruim in ({"code": "rate_limit"}, ["rate_limit"], 5):
            with self.subTest(ruim=ruim):
                self.assertEqual(ss.classificar_texto_erro("API Error: 529 Overloaded", ruim), "sobrecarga")
                pub, _ = analisar([dono(0), resposta(1), dono(2),
                                   erro_api(3, "API Error: 529 Overloaded", error=ruim)], 10)
                self.assertEqual(pub["tipo"], "sobrecarga")

    def test_isApiErrorMessage_so_vale_como_booleano_true(self):
        r = erro_api(3, self.LIMITE, "rate_limit")
        r["isApiErrorMessage"] = "false"
        pub, interno = analisar([dono(0), resposta(1), dono(2), r], 10)
        self.assertEqual(pub["tipo"], "desconhecido", "a string 'false' nao e erro de API")
        self.assertIsNot(interno.get("erroSintetico"), True)

    def test_origem_do_login_sem_turno(self):
        fraco = {"type": "system", "subtype": "informational", "timestamp": ts(3), "sessionId": SID,
                 "content": "OAuth token unavailable, run /login"}
        _, interno = analisar([dono(0), resposta(1), fraco], 10)
        self.assertEqual(interno["origemLogin"], "remote_control")
        tentativa = {"type": "system", "subtype": "api_error", "timestamp": ts(3), "sessionId": SID,
                     "content": "API Error: 401 Unauthorized", "error": {"status": 401}}
        pub, interno = analisar([dono(0), resposta(1), dono(2), tentativa], 10)
        self.assertEqual(pub["tipo"], "login")
        self.assertNotIn("origemLogin", interno, "api_error 401 do transcript nao e sondagem")

    def test_subagente_nao_conta_como_resposta_normal(self):
        sub = dict(resposta(5), isSidechain=True)
        pub, interno = analisar([dono(0), resposta(1), dono(2), erro_api(3, self.LIMITE, "rate_limit"), sub], 10)
        self.assertEqual((pub["estado"], pub["tipo"]), ("inativo", "limite"))
        self.assertEqual(interno["ultimoNormalEm"], ts(1))

    def test_ultimo_erro_vai_para_o_bloco_interno(self):
        _, interno = analisar([dono(0), resposta(1), dono(2), erro_api(3, self.LIMITE, "rate_limit"), dono(4),
                               erro_api(5, self.LIMITE, "rate_limit")], 10)
        self.assertEqual(interno["ultimoErroEm"], ts(5))


class TestAceiteProducao(unittest.TestCase):
    """Teste de ACEITE com os transcripts reais (so leitura), quando a maquina os tem.
    dois agentes mudos por "Login expired": o detector tem
    que dar inativo/login nos dois (vistoria de 01/10/2026, P0-1). Em outra maquina, pula."""

    def caso(self, agente):
        d = Path(f"/opt/dgclaw/agentes/{agente}/.claude/projects/-home-agente")
        if not d.is_dir():
            self.skipTest(f"sem os transcripts de {agente} nesta maquina")
        try:
            vivo = max(d.glob("*.jsonl"), key=lambda p: p.stat().st_mtime)
        except (ValueError, PermissionError) as e:
            self.skipTest(f"nao consegui ler {d}: {e}")
        pub, _ = ss.diagnosticar("x", str(vivo), checar_login=False)
        return pub

    def test_bento_login(self):
        pub = self.caso("bento-v2")
        if pub["tipo"] == "ok":
            self.skipTest("o login do Bento ja foi refeito; o caso de aceite passou")
        self.assertEqual((pub["estado"], pub["tipo"]), ("inativo", "login"))

    def test_ana_login(self):
        pub = self.caso("ana-v2")
        if pub["tipo"] == "ok":
            self.skipTest("o login da Ana ja foi refeito; o caso de aceite passou")
        self.assertEqual((pub["estado"], pub["tipo"]), ("inativo", "login"))


class TestErroSinteticoEhODesfecho(unittest.TestCase):
    """interno["erroSintetico"] so vale se a linha sintetica for o desfecho do turno. Mesmos casos do runner
    (transcript.test.ts, erroDeSistemaNoFimDoTranscript)."""

    def base(self):
        return [dono(0), resposta(1), dono(2), erro_api(3, "You've hit your weekly limit", "rate_limit")]

    def sintetico(self, extra):
        pub, interno = analisar(self.base() + extra, 10)
        self.assertEqual(pub["tipo"], "limite")
        return interno["erroSintetico"]

    def test_sem_nada_depois_e_contabilidade_pulada(self):
        self.assertTrue(self.sintetico([]))
        self.assertTrue(self.sintetico([{"type": "attachment", "timestamp": ts(4)},
                                        {"type": "ai-title"}, {"type": "last-prompt"}, fila(4)]))

    def test_conversa_que_andou_depois_e_sem_prova(self):
        sem_isMeta = {"type": "user", "timestamp": ts(4), "sessionId": SID, "message": {"role": "user", "content": "oi"}}
        for nome, outro in (
            ("dono", dono(4)),
            ("user", sem_isMeta),
            ("user isMeta", dict(sem_isMeta, isMeta=True)),
            ("No response requested.", {"type": "assistant", "timestamp": ts(4), "sessionId": SID,
                                        "message": {"model": "<synthetic>",
                                                    "content": [{"type": "text", "text": "No response requested."}]}}),
            ("dequeue", {"type": "queue-operation", "operation": "dequeue", "timestamp": ts(4), "sessionId": SID}),
            ("compact", {"type": "system", "subtype": "compact_boundary", "timestamp": ts(4), "sessionId": SID}),
        ):
            with self.subTest(nome):
                self.assertFalse(self.sintetico([outro]))

    def test_subagente_depois_do_erro_e_ignorado(self):
        self.assertTrue(self.sintetico([dict(dono(4), isSidechain=True), dict(resposta(4), isSidechain=True)]))

    def test_ultima_linha_incompleta_e_sem_prova(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / f"{SID}.jsonl"
            linhas = "".join(json.dumps(r) + "\n" for r in self.base())
            p.write_text(linhas + '{"type":"assistant","timest')
            _, _, incompleta = ss.ler_cauda(str(p), com_fim=True)
            self.assertTrue(incompleta)
            pub, interno = ss.diagnosticar("x", str(p), agora=T0 + timedelta(minutes=10), vivo=True, checar_login=False)
            self.assertEqual(pub["tipo"], "limite")
            self.assertFalse(interno["erroSintetico"])
            p.write_text(linhas)
            _, interno = ss.diagnosticar("x", str(p), agora=T0 + timedelta(minutes=10), vivo=True, checar_login=False)
            self.assertTrue(interno["erroSintetico"])


class TestSoRaciocinioNaoEhResposta(unittest.TestCase):
    def thinking(self, m):
        return {"type": "assistant", "timestamp": ts(m), "sessionId": SID,
                "message": {"model": "claude-opus-5-5", "role": "assistant", "stop_reason": "end_turn",
                            "content": [{"type": "thinking", "thinking": "hmm", "signature": "x"}]}}

    def test_nao_conta_para_ultimo_normal_nem_para_a_saude(self):
        regs = [dono(0), resposta(1), dono(2), erro_api(3, "You've hit your weekly limit", "rate_limit"), self.thinking(5)]
        pub, interno = analisar(regs, 10)
        self.assertEqual(pub["tipo"], "limite")
        self.assertEqual(interno["ultimoNormalEm"], ts(1))

    def test_content_vazio_nao_conta(self):
        vazio = dict(self.thinking(5))
        vazio["message"] = dict(vazio["message"], content=[])
        texto_vazio = dict(self.thinking(6))
        texto_vazio["message"] = dict(texto_vazio["message"], content=[{"type": "text", "text": "  "}])
        regs = [dono(0), resposta(1), dono(2), erro_api(3, "You've hit your weekly limit", "rate_limit"), vazio, texto_vazio]
        pub, interno = analisar(regs, 10)
        self.assertEqual((pub["tipo"], interno["ultimoNormalEm"]), ("limite", ts(1)))

    def test_com_texto_ou_ferramenta_conta(self):
        com_texto = dict(self.thinking(5))
        com_texto["message"] = dict(com_texto["message"], content=[
            {"type": "thinking", "thinking": "hmm"}, {"type": "text", "text": "pronto"}])
        regs = [dono(0), resposta(1), dono(2), erro_api(3, "You've hit your weekly limit", "rate_limit"), com_texto]
        pub, interno = analisar(regs, 10)
        self.assertEqual((pub["estado"], interno["ultimoNormalEm"]), ("ativo", ts(5)))


class TestLoginSoDoClaudePorAssinatura(unittest.TestCase):
    """Na API e no Codex o `claude auth status` daqui diz "sem login" de quem responde."""

    def diagnosticar(self, auth, provider="local-cli", em_uso=None):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / f"{SID}.jsonl"
            p.write_text("".join(json.dumps(r) + "\n" for r in (dono(0), resposta(1))))
            card = {"status": "idle", "config": {"auth": auth, "provider": provider}, "emUso": em_uso}
            with mock.patch.object(ss.inject, "resolve_mode", return_value="bunker"), \
                    mock.patch.object(ss.inject, "_bunker_estado", return_value=card), \
                    mock.patch.object(ss.inject, "_bunker_vivo", return_value=True), \
                    mock.patch.object(ss.inject, "live_transcript", return_value=str(p)), \
                    mock.patch.object(ss, "estado_do_login", return_value={"logado": False, "motivo": "authMethod=none"}):
                return ss.diagnosticar("x", agora=T0 + timedelta(minutes=2), checar_login=True)[0]

    def test_sessao_caida_por_login_no_card_nao_muda_com_a_sondagem(self):
        card = {"status": "errored", "error": "Please run /login", "config": {}, "ultimoErro": {"categoria": "login", "em": 1}}
        for logado in (True, False):
            with mock.patch.object(ss.inject, "resolve_mode", return_value="bunker"), \
                    mock.patch.object(ss.inject, "_bunker_estado", return_value=card), \
                    mock.patch.object(ss.inject, "live_transcript", return_value=None), \
                    mock.patch.object(ss, "estado_do_login", return_value={"logado": logado, "motivo": ""}):
                pub = ss.diagnosticar("x", agora=T0, checar_login=True)[0]
            self.assertEqual((pub["tipo"], pub["recomendacao"]), ("sessao_caida", "refazer_login"))

    def test_api_nao_vira_sem_login(self):
        self.assertEqual(self.diagnosticar("api")["tipo"], "ok")

    def test_token_nao_consulta_o_login(self):
        self.assertEqual(self.diagnosticar("token")["tipo"], "ok")
        self.assertEqual(self.diagnosticar("assinatura", em_uso={"provedor": "claude", "auth": "token"})["tipo"], "ok")

    def test_codex_nao_vira_sem_login(self):
        self.assertEqual(self.diagnosticar("assinatura", "codex-cli")["tipo"], "ok")

    def test_sondagem_que_falha_nao_e_sem_login(self):
        with mock.patch.object(ss, "_claude_bin", return_value="claude"), \
                mock.patch("subprocess.run", side_effect=subprocess.TimeoutExpired("claude", 15)):
            self.assertIsNone(ss.estado_do_login()["logado"])

    def test_assinatura_continua_conferida(self):
        self.assertEqual(self.diagnosticar("assinatura")["tipo"], "login")

    def test_o_em_uso_do_card_vale_mais_que_o_config(self):
        for provedor, auth, esperado in (("codex", "assinatura", "ok"), ("claude", "api", "ok"),
                                         ("claude", "assinatura", "login")):
            uso = {"provedor": provedor, "auth": auth}
            self.assertEqual(self.diagnosticar("assinatura", em_uso=uso)["tipo"], esperado, uso)
        self.assertEqual(self.diagnosticar("api", em_uso={"provedor": "claude", "auth": "assinatura"})["tipo"], "login")


if __name__ == "__main__":
    unittest.main(verbosity=1)

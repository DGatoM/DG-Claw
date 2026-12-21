#!/usr/bin/env python3
"""Testes do aviso "Erro do sistema" do watchdog.py (cuidar_da_saude), com o notify_owner
substituido por um gravador. O caminho com o notify-owner.sh de verdade e o watchdog
inteiro estao em test_erro_sistema_ponta_a_ponta.py.

Os transcripts reproduzem os registros reais do Claude Code (ver o cabecalho do
saude_sessao.py). O fuso e fixado em UTC-3 para a hora do "Desde" ser previsivel.

Rodar:  python3 scripts/_lib/test_watchdog_erro_sistema.py
"""
import importlib.util
import json
import os
import shutil
import sys
import tempfile
import time
import unittest
from datetime import timedelta
from pathlib import Path

AQUI = Path(__file__).resolve().parent
sys.path.insert(0, str(AQUI))
import saude_sessao as ss  # noqa: E402
import test_saude_sessao as t  # noqa: E402  (so os montadores de registro: dono, resposta, erro_api)

_spec = importlib.util.spec_from_file_location("watchdog_sob_teste", AQUI.parent / "watchdog.py")
wd = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(wd)

_TZ_ANTES = os.environ.get("TZ")


def setUpModule():
    os.environ["TZ"] = "BRT3"  # UTC-3, sem depender de tzdata
    time.tzset()


def tearDownModule():
    if _TZ_ANTES is None:
        os.environ.pop("TZ", None)
    else:
        os.environ["TZ"] = _TZ_ANTES
    time.tzset()


LIMITE = "You've hit your weekly limit · resets Dec 5, 1pm (America/Sao_Paulo) · out of usage credits"
ASSINATURA = "Your organization's payment is past due · Pay or renew at https://claude.ai/settings/billing"
LOGIN = "Login expired · Please run /login"
E529 = "API Error: 529 Overloaded. This is a server-side issue, usually temporary · try again in a moment."
E500 = "API Error: 500 Internal server error. This is a server-side issue, usually temporary."

INSTAVEL = "é instabilidade da Anthropic. Mande a mensagem de novo em alguns minutos."


def aviso(nome, trecho, o_que_fazer, hora):
    return (f"⚠️ Erro do sistema · {nome}\n"
            f"O Claude devolveu uma resposta de sistema em vez de responder:\n\n"
            f"\"{trecho}\"\n\n"
            f"O que fazer: {o_que_fazer}\n"
            f"Desde {hora}.")


class Base(unittest.TestCase):
    NOME = "Agente Teste"

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="wd-erro-sistema-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.enviados = []
        self.entrega_ok = True
        self._notify_original = wd.notify_owner
        wd.notify_owner = self._notify
        self.addCleanup(setattr, wd, "notify_owner", self._notify_original)
        self._nome_antes = os.environ.get("DGCLAW_NAME")
        os.environ["DGCLAW_NAME"] = self.NOME
        self.addCleanup(self._volta_nome)
        os.environ.pop("DGCLAW_ERRO_SISTEMA_RESFRIA_MIN", None)
        self.state = {}
        self.state_path = self.tmp / ".watchdog-state.json"

    def _volta_nome(self):
        if self._nome_antes is None:
            os.environ.pop("DGCLAW_NAME", None)
        else:
            os.environ["DGCLAW_NAME"] = self._nome_antes

    def _notify(self, msg):
        if not self.entrega_ok:
            return False
        self.enviados.append(msg)
        return True

    def diag(self, regs, agora_min=10):
        p = self.tmp / f"{t.SID}.jsonl"
        p.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in regs))
        pub, self.interno = ss.diagnosticar("agente-teste", str(p), agora=t.T0 + timedelta(minutes=agora_min),
                                            vivo=True, checar_login=False)
        return pub

    def ctx(self, agora_min=10, auto_recovery="on"):
        return {"state": self.state, "state_path": self.state_path, "now": t.T0 + timedelta(minutes=agora_min),
                "slug": "agente-teste", "service": "dgclaw-agente-teste.service", "auto_recovery": auto_recovery,
                "max_restarts": 3, "window_min": 60, "alive": True,
                "interno": getattr(self, "interno", {})}

    def rodada(self, regs, agora_min=10, **kw):
        """Uma rodada do watchdog: o diagnostico, a volta e o tratamento, na ordem de rodada()."""
        d = self.diag(regs, agora_min)
        c = self.ctx(agora_min, **kw)
        wd.avisar_voltou(d, c, self.NOME)
        wd.limpar_incidente_resolvido(d, c)
        return wd.cuidar_da_saude(d, c)


class TestAvisoImediato(Base):
    def test_texto_exato_dos_casos_reais(self):
        casos = [
            (LOGIN, "authentication_failed", "reconectar a conta do agente pelo painel (cartão de login na conversa). "
                                              "Reiniciar não resolve."),
            (LIMITE, "rate_limit", "esperar a renovação do limite (volta: Dec 5, 1pm (America/Sao_Paulo)) "
                                   "ou trocar de conta ou de plano."),
            ("You've hit your session limit", "rate_limit", "esperar a renovação do limite ou trocar de conta "
                                                            "ou de plano."),
            (E529, "server_error", INSTAVEL),
            (E500, "server_error", INSTAVEL),
            ("The response stopped arriving before it finished.", "server_error", INSTAVEL),
            ("API Error: algo que ninguem classificou", None, INSTAVEL),
            (ASSINATURA, "oauth_org_not_allowed",
             "o pagamento da assinatura do Claude está pendente. Regularize em claude.ai/settings/billing."),
        ]
        for texto, error, o_que_fazer in casos:
            with self.subTest(texto=texto[:40]):
                self.enviados.clear()
                self.state.clear()
                tratado, verdict = self.rodada([t.dono(0), t.resposta(1), t.dono(2),
                                                t.erro_api(3, texto, error=error)])
                self.assertTrue(tratado, "erro do sistema nunca segue para as heuristicas de restart")
                # Texto fora dos moldes conhecidos nunca e repassado: sai so a categoria.
                esperado = "erro de API" if texto.startswith("API Error: algo") else texto
                self.assertEqual(self.enviados, [aviso(self.NOME, esperado, o_que_fazer, "13h03")], verdict)

    def test_aviso_na_primeira_rodada_sem_esperar_30_minutos(self):
        # O erro tem 1 minuto: antes o aviso so saia depois de 30.
        self.rodada([t.dono(0), t.resposta(1), t.dono(2), t.erro_api(3, E529, "server_error")], agora_min=4)
        self.assertEqual(len(self.enviados), 1)

    def test_sem_markdown(self):
        self.rodada([t.dono(0), t.resposta(1), t.dono(2), t.erro_api(3, LIMITE, "rate_limit")])
        self.assertNotRegex(self.enviados[0], r"[*_`#]{2}|\*\*")
        self.assertNotIn("—", self.enviados[0].replace("·", ""))

    def test_vale_com_auto_recovery_desligado(self):
        tratado, _ = self.rodada([t.dono(0), t.resposta(1), t.dono(2), t.erro_api(3, LOGIN, "authentication_failed")],
                                 auto_recovery="off")
        self.assertTrue(tratado)
        self.assertEqual(len(self.enviados), 1)

    def test_no_response_requested_nao_avisa(self):
        sintetica = {"type": "assistant", "timestamp": t.ts(3), "sessionId": t.SID, "isApiErrorMessage": False,
                     "message": {"model": "<synthetic>", "role": "assistant",
                                 "content": [{"type": "text", "text": "No response requested."}]}}
        tratado, _ = self.rodada([t.dono(0), t.resposta(1), t.dono(2), sintetica])
        self.assertFalse(tratado)
        self.assertEqual(self.enviados, [])


class TestDedupeEResfriamento(Base):
    def regs_um_incidente(self):
        return [t.dono(0), t.resposta(1), t.dono(2), t.erro_api(3, LIMITE, "rate_limit")]

    def test_duas_rodadas_um_aviso(self):
        self.rodada(self.regs_um_incidente(), agora_min=10)
        _, verdict = self.rodada(self.regs_um_incidente(), agora_min=15)
        self.assertEqual(len(self.enviados), 1)
        self.assertIn("ja avisado", verdict)

    def test_erros_seguidos_do_mesmo_tipo_sao_um_incidente(self):
        self.rodada(self.regs_um_incidente(), agora_min=10)
        self.rodada(self.regs_um_incidente() + [t.dono(5), t.erro_api(6, LIMITE, "rate_limit")], agora_min=11)
        self.assertEqual(len(self.enviados), 1)

    def incidente_2(self):
        """O incidente 1, a recuperacao (resposta normal no minuto 5) e o erro de novo no minuto 7."""
        return self.regs_um_incidente() + [t.resposta(5), t.dono(6), t.erro_api(7, LIMITE, "rate_limit")]

    def avisa_e_recupera(self):
        """Aviso do incidente 1 (minuto 10 do relogio) e a rodada em que o watchdog ve a recuperacao (voltou)."""
        self.rodada(self.regs_um_incidente(), agora_min=10)
        self.rodada(self.regs_um_incidente() + [t.resposta(5)], agora_min=11)
        self.assertEqual(len(self.enviados), 2)

    def test_incidente_novo_do_mesmo_tipo_em_15_min_nao_avisa(self):
        self.avisa_e_recupera()
        _, verdict = self.rodada(self.incidente_2(), agora_min=12)
        self.assertEqual(len(self.enviados), 2)
        self.assertIn("resfriamento", verdict)
        # NAO e marcado como avisado: fica pendente, e a primeira rodada depois dos 15 min avisa.
        self.assertNotEqual(self.state.get("saude_avisado"), f"limite:{t.SID}")
        self.rodada(self.incidente_2(), agora_min=14)
        self.assertEqual(len(self.enviados), 2)
        self.rodada(self.incidente_2(), agora_min=26)  # 16 min depois do primeiro aviso, o erro persiste
        self.assertEqual(len(self.enviados), 3)
        self.assertTrue(self.enviados[2].startswith("⚠️ Erro do sistema"))

    def test_incidente_pendente_que_se_recupera_antes_nao_avisa(self):
        self.avisa_e_recupera()
        self.rodada(self.incidente_2(), agora_min=12)
        curado = self.incidente_2() + [t.dono(13), t.resposta(14)]
        self.rodada(curado, agora_min=26)
        self.assertEqual(sum(m.startswith("⚠️") for m in self.enviados), 1, "o pendente nunca saiu")

    def test_depois_do_resfriamento_avisa_de_novo(self):
        self.avisa_e_recupera()
        novo = self.regs_um_incidente() + [t.resposta(5), t.dono(6), t.erro_api(30, LIMITE, "rate_limit")]
        self.rodada(novo, agora_min=40)  # 30 min depois do primeiro aviso
        self.assertEqual(sum(m.startswith("⚠️") for m in self.enviados), 2)

    def test_mesmo_incidente_com_o_primeiro_erro_fora_da_janela_nao_reavisa(self):
        # A chave e tipo:sessao, sem o "desde": o primeiro erro sair da janela lida nao abre incidente novo.
        self.rodada(self.regs_um_incidente(), agora_min=10)
        so_o_ultimo = [t.dono(4), t.erro_api(6, LIMITE, "rate_limit")]
        _, verdict = self.rodada(so_o_ultimo, agora_min=40)
        self.assertEqual(len(self.enviados), 1)
        self.assertIn("ja avisado", verdict)

    def test_resposta_normal_entre_dois_erros_abre_incidente_novo_mesmo_sem_rodada_no_meio(self):
        self.rodada(self.regs_um_incidente(), agora_min=10)
        _, verdict = self.rodada(self.incidente_2(), agora_min=12)  # nenhuma rodada viu a recuperacao
        self.assertIn("resfriamento", verdict)
        self.assertEqual(len(self.enviados), 1)
        self.rodada(self.incidente_2(), agora_min=40)
        self.assertEqual(sum(m.startswith("⚠️") for m in self.enviados), 2)
        self.assertNotIn("voltou", " ".join(self.enviados))

    def test_ultimo_erro_e_guardado_mesmo_com_envio_falho_ou_em_resfriamento(self):
        self.entrega_ok = False
        self.rodada(self.regs_um_incidente(), agora_min=10)
        self.assertEqual(self.state["erro_sistema_ultimo_erro"]["erroEm"], t.ts(3))
        self.assertNotIn("erro_sistema_entregue", self.state)
        self.rodada(self.regs_um_incidente() + [t.dono(6), t.erro_api(7, LIMITE, "rate_limit")], agora_min=11)
        self.assertEqual(self.state["erro_sistema_ultimo_erro"]["erroEm"], t.ts(7))
        # Em resfriamento: o aviso e pendente e o horario do erro continua andando.
        self.entrega_ok = True
        self.state["erro_sistema_avisos"] = {"limite": (t.T0 + timedelta(minutes=10)).isoformat()}
        self.rodada(self.regs_um_incidente() + [t.dono(6), t.erro_api(8, LIMITE, "rate_limit")], agora_min=12)
        self.assertEqual(self.state["erro_sistema_ultimo_erro"]["erroEm"], t.ts(8))

    def test_resfriamento_e_por_tipo(self):
        self.rodada(self.regs_um_incidente(), agora_min=10)
        outro = [t.dono(0), t.resposta(1), t.dono(2), t.erro_api(8, E529, "server_error")]
        self.rodada(outro, agora_min=12)
        self.assertEqual(len(self.enviados), 2, "tipo diferente nao herda o resfriamento")

    def test_resfriamento_configuravel(self):
        os.environ["DGCLAW_ERRO_SISTEMA_RESFRIA_MIN"] = "1"
        self.addCleanup(os.environ.pop, "DGCLAW_ERRO_SISTEMA_RESFRIA_MIN", None)
        self.avisa_e_recupera()
        self.rodada(self.incidente_2(), agora_min=12)
        self.assertEqual(sum(m.startswith("⚠️") for m in self.enviados), 2)

    def test_aviso_que_falhou_e_repetido_na_proxima_rodada(self):
        self.entrega_ok = False
        _, verdict = self.rodada(self.regs_um_incidente(), agora_min=10)
        self.assertEqual(self.enviados, [])
        self.assertIn("NAO saiu", verdict)
        self.assertNotIn("saude_avisado", self.state, "falha nao pode ser dada como avisada")
        self.entrega_ok = True
        self.rodada(self.regs_um_incidente(), agora_min=15)
        self.assertEqual(len(self.enviados), 1, "o resfriamento nao conta a tentativa que falhou")


class TestVoltou(Base):
    def erro(self):
        return [t.dono(0), t.resposta(1), t.dono(2), t.erro_api(3, LIMITE, "rate_limit")]

    def test_voltou_uma_vez_depois_do_aviso(self):
        self.rodada(self.erro(), agora_min=10)
        curado = self.erro() + [t.dono(20), t.resposta(21)]
        self.rodada(curado, agora_min=25)
        self.assertEqual(self.enviados[-1], f"✅ {self.NOME} voltou a responder.")
        self.assertEqual(len(self.enviados), 2)
        self.rodada(curado, agora_min=30)
        self.assertEqual(len(self.enviados), 2, "o voltou sai uma vez so")

    def test_incidente_novo_depois_de_voltar_avisa_de_novo(self):
        self.rodada(self.erro(), agora_min=10)
        curado = self.erro() + [t.dono(20), t.resposta(21)]
        self.rodada(curado, agora_min=25)
        novo = curado + [t.dono(40), t.erro_api(41, LIMITE, "rate_limit")]
        self.rodada(novo, agora_min=60)
        self.assertEqual(len(self.enviados), 3)
        self.assertTrue(self.enviados[2].startswith("⚠️ Erro do sistema"))

    def test_voltou_que_falhou_e_repetido(self):
        self.rodada(self.erro(), agora_min=10)
        curado = self.erro() + [t.dono(20), t.resposta(21)]
        self.entrega_ok = False
        self.rodada(curado, agora_min=25)
        self.assertEqual(len(self.enviados), 1)
        self.entrega_ok = True
        self.rodada(curado, agora_min=30)
        self.assertEqual(self.enviados[-1], f"✅ {self.NOME} voltou a responder.")

    def test_sessao_nova_so_com_a_mensagem_do_dono_nao_dispara_voltou(self):
        self.rodada(self.erro(), agora_min=10)
        # Reinicio: transcript novo, so a mensagem do dono, sem nenhuma resposta do assistente.
        self.rodada([t.dono(20)], agora_min=22)
        self.assertEqual(len(self.enviados), 1)
        self.assertIn("erro_sistema_entregue", self.state, "o estado segue: ainda nao respondeu")
        # Uma resposta velha, anterior ao erro avisado, tambem nao conta.
        self.rodada([t.resposta(1), t.dono(20)], agora_min=23)
        self.assertEqual(len(self.enviados), 1)
        self.rodada([t.dono(20), t.resposta(25)], agora_min=26)
        self.assertEqual(self.enviados[-1], f"✅ {self.NOME} voltou a responder.")

    def test_sem_aviso_entregue_nao_ha_voltou(self):
        # Incidente que nunca foi avisado (aviso falhou o tempo todo): nao ha "voltou".
        self.entrega_ok = False
        self.rodada(self.erro(), agora_min=10)
        self.entrega_ok = True
        self.rodada(self.erro() + [t.dono(20), t.resposta(21)], agora_min=25)
        self.assertEqual(self.enviados, [])

    def test_outros_avisos_do_watchdog_nao_geram_voltou(self):
        # Estado de um aviso que nao e de erro do sistema (ex.: fila parada): so sai o voltou
        # de quem tem "erro_sistema_entregue".
        self.state["fila_parada_avisada"] = 123
        self.state["saude_avisado"] = "recusa:x:y"
        self.rodada([t.dono(0), t.resposta(1)], agora_min=10)
        self.assertEqual(self.enviados, [])


class TestTextoDoTrecho(Base):
    def aviso_de(self, texto, error="server_error"):
        self.enviados.clear()
        self.state.clear()
        self.rodada([t.dono(0), t.resposta(1), t.dono(2), t.erro_api(3, texto, error=error)])
        return self.enviados[0]

    def test_nada_de_texto_livre_chega_ao_aviso(self):
        perigosos = [
            '{"x-api-key": "chave-ficticia-123", "access_token": "tok-ficticio-456"}',
            "Authorization: Basic dXNlcjpzZW5oYUZpY3RpY2lhMTIz",
            "Authorization: Bearer valor.ficticio.com.pontos",
            "veja https://evil.example.com/x?a=1,http://outro.example.net/y e example.org/faturamento",
            "conecte em 10.20.30.40:8080 ou 192.168.0.7",
            "senha=hunter2-ficticia e api_key=ficticio-ficticio",
        ]
        for perigo in perigosos:
            for tipo, error, base in (("limite", "rate_limit", "You've hit your weekly limit · resets Dec 5, 1pm (America/Sao_Paulo) "),
                                      ("sobrecarga", "server_error", "API Error: 529 Overloaded. "),
                                      ("login", "authentication_failed", "Login expired · "),
                                      ("assinatura", "oauth_org_not_allowed", "payment is past due · "),
                                      ("erro_api", None, "")):
                with self.subTest(perigo=perigo[:30], tipo=tipo):
                    msg = self.aviso_de(base + perigo, error)
                    for pedaco in ("ficticia", "Ficticia", "Ficticio", "ficticio", "hunter2", "evil", "outro.example",
                                   "example.org", "10.20.30.40", "192.168", "dXNl"):
                        self.assertNotIn(pedaco, msg)

    def test_fuso_so_entra_se_for_um_fuso_real(self):
        self.assertEqual(wd.volta_validada("resets Dec 5, 1pm (Equipe/Projeto_Interno)"), "Dec 5, 1pm")
        self.assertEqual(wd.volta_validada("resets Dec 5, 1pm (America/Sao_Paulo)"), "Dec 5, 1pm (America/Sao_Paulo)")
        aviso_ = self.aviso_de("You've hit your weekly limit · resets Dec 5, 1pm (Equipe/Projeto_Interno)", "rate_limit")
        self.assertNotIn("Equipe", aviso_)
        self.assertIn("(volta: Dec 5, 1pm)", aviso_)

    def test_data_impossivel_e_data_de_texto_livre_sao_omitidas(self):
        self.assertIsNone(wd.volta_validada("resets Feb 31, 15:00 (UTC)"))
        self.assertEqual(wd.volta_validada("resets Feb 29, 15:00 (UTC)"), "Feb 29, 15:00 (UTC)")
        self.assertIsNone(wd.volta_validada("You've hit your limit, try again at 99/99 às 29:79"))
        self.assertIsNone(wd.volta_validada("resets 31/12 às 10:00"))

    def test_epoch_so_vale_no_molde_antigo(self):
        self.assertEqual(wd.volta_validada("You've hit your weekly limit · resets Dec 5, 1pm (UTC) · ref|1759348800"),
                         "Dec 5, 1pm (UTC)")

    def test_formato_24h_com_data_e_horas_validas(self):
        self.assertEqual(wd.volta_validada("resets Dec 5, 15:00 (UTC)"), "Dec 5, 15:00 (UTC)")
        self.assertEqual(wd.volta_validada("resets at 00:59"), "00:59")
        for ruim in ("resets at 25:90", "resets at 24:00", "resets at 12:60"):
            with self.subTest(ruim):
                self.assertIsNone(wd.volta_validada(ruim))

    def test_formatos_de_volta_aceitos(self):
        os.environ["TZ"] = "BRT3"
        time.tzset()
        casos = [
            ("You've hit your weekly limit · resets Dec 5, 1pm (UTC)", "rate_limit",
             "You've hit your weekly limit · resets Dec 5, 1pm (UTC)", "(volta: Dec 5, 1pm (UTC))"),
            ("You've hit your session limit · resets at 15:00", "rate_limit",
             "You've hit your session limit · resets 15:00", "(volta: 15:00)"),
            ("Claude AI usage limit reached|1759348800", "rate_limit",
             "Claude AI usage limit reached · resets 01/10 às 17:00", "(volta: 01/10 às 17:00)"),
        ]
        for texto, error, no_trecho, na_volta in casos:
            with self.subTest(texto=texto):
                msg = self.aviso_de(texto, error)
                self.assertIn(f'"{no_trecho}"', msg)
                self.assertIn(na_volta, msg)

    def test_moldes_reconstroem_so_o_que_casa(self):
        casos = [
            ("limite", "You've hit your 5-hour limit · resets 3pm (America/Sao_Paulo) · evil.com", "You've hit your 5-hour limit · resets 3pm (America/Sao_Paulo)"),
            ("limite", "You've hit your weekly limit · resets Dec 5, 1pm (evil.com/x)", "You've hit your weekly limit · resets Dec 5, 1pm"),
            ("limite", "limite qualquer https://evil.com", "limite de uso"),
            ("limite", "You've hit your weekly limit · resets Dec 5, 1pm (Equipe/Projeto_Interno)", "You've hit your weekly limit · resets Dec 5, 1pm"),
            ("limite", "You've hit your weekly limit · resets Dec 5, 1pm (America/Sao_Paulo)", "You've hit your weekly limit · resets Dec 5, 1pm (America/Sao_Paulo)"),
            ("sobrecarga", "API Error: 502 Bad gateway <script>", "API Error: 502 Bad gateway."),
            ("sobrecarga", "API Error: 503 coisa estranha", "API Error: 503"),
            ("sobrecarga", "Connection lost mid-response (evil.com)", "Connection lost mid-response"),
            ("assinatura", "algo sobre cobranca https://evil.com", "Pagamento da assinatura pendente"),
            ("login", "token expirado em evil.com", "login da conta"),
        ]
        for tipo, texto, esperado in casos:
            with self.subTest(texto=texto):
                self.assertEqual(wd.trecho_conhecido(tipo, texto, wd.volta_validada(texto)), esperado)


class TestRodadaCompleta(Base):
    """rodada() de verdade, com o mundo substituido por mocks: o que importa aqui e a ordem das decisoes."""

    def setUp(self):
        super().setUp()
        from unittest import mock
        self.mock = mock
        self.diagnosticar_real = ss.diagnosticar
        # No mundo bunker `alive` sai do card (o mesmo que a vida do runner usa): sem card a sessao conta como morta.
        # O card padrao e o de uma sessao viva e sem o campo `vida` (runner antigo).
        self.card = {"status": "idle"}
        self.regs = []
        self.agora_min = 10
        pat = [
            mock.patch.object(wd, "resolve_workspace", return_value=self.tmp),
            mock.patch.object(wd, "resolve_slug", return_value="agente-teste"),
            mock.patch.object(wd, "resolve_service", return_value="dgclaw-agente-teste.service"),
            mock.patch.object(wd.inject, "channel_name", return_value="agente-teste"),
            mock.patch.object(wd, "resolve_session_dir", return_value=self.tmp),
            mock.patch.object(wd, "resolve_logs_dir", return_value=self.tmp / "logs"),
            mock.patch.object(wd, "service_is_enabled", return_value=True),
            mock.patch.object(wd.inject, "is_session_alive", return_value=True),
            mock.patch.object(wd, "pulso_write"),
            mock.patch.object(wd.reinicio, "ler_marca", return_value=None),
            mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"),
            mock.patch.object(wd.inject, "_bunker_estado", side_effect=lambda: self.card),
            mock.patch.object(wd, "ultimo_turno_epoch", side_effect=lambda slug: time.time() - 40 * 60),
            mock.patch.object(wd, "latest_poke_mtime", return_value=None),
            mock.patch.object(wd, "do_restart", side_effect=AssertionError("nunca deve reiniciar")),
            mock.patch.object(wd, "attempt_restart", side_effect=AssertionError("nunca deve reiniciar")),
            mock.patch.object(wd.saude_sessao, "diagnosticar", side_effect=self._diagnosticar),
        ]
        for p in pat:
            p.start()
            self.addCleanup(p.stop)

    def _diagnosticar(self, slug):
        caminho = self.tmp / f"{t.SID}.jsonl"
        texto = "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in self.regs)
        caminho.write_text(texto + getattr(self, "linha_parcial", ""))
        return self.diagnosticar_real(slug, str(caminho), agora=t.T0 + timedelta(minutes=self.agora_min),
                               vivo=True, checar_login=False)

    def erro(self):
        return [t.dono(0), t.resposta(1), t.dono(2), t.erro_api(3, LIMITE, "rate_limit")]

    def test_erro_sem_prova_de_desfecho_ainda_confere_a_fila_parada(self):
        agora_ms = time.time() * 1000
        self.card = {"status": "working", "statusReason": "hook:UserPromptSubmit", "naFilaTotal": 1,
                     "naFila": [{"em": agora_ms - 21 * 60000, "msg": None}], "updatedAt": agora_ms - 40 * 60000}
        self.regs = self.erro() + [t.dono(4, via="canal")]  # user isMeta depois do erro: sem prova
        verdict = wd.rodada()
        self.assertIn("fila parada", verdict)
        self.assertEqual(len(self.enviados), 1)
        self.assertIn("mensagem(ns) esperando", self.enviados[0])
        self.assertFalse(self.enviados[0].startswith("⚠️ Erro do sistema"), "sem prova nao ha aviso de erro")

    def test_cauda_incompleta_adia_o_voltou_e_nao_limpa_o_incidente(self):
        self.regs = self.erro()
        wd.rodada()
        self.assertEqual(len(self.enviados), 1)
        incidente = self.state_path_real()["saude_avisado"]
        # tool_use normal e depois outro rate_limit ainda sendo escrito (linha parcial)
        self.regs = self.erro() + [t.resposta(5)]
        self.linha_parcial = json.dumps(t.erro_api(7, LIMITE, "rate_limit"))[:-25]
        self.agora_min = 12
        wd.rodada()
        self.assertEqual(len(self.enviados), 1, "nada de voltou com a ultima linha incompleta")
        estado = self.state_path_real()
        self.assertEqual(estado["saude_avisado"], incidente)
        self.assertIn("erro_sistema_entregue", estado)
        # leitura completa seguinte, com a resposta normal: agora sim
        self.linha_parcial = ""
        wd.rodada()
        self.assertEqual(self.enviados[-1], f"✅ {self.NOME} voltou a responder.")

    def saude(self):
        return json.loads((self.tmp / "logs" / "saude.json").read_text())

    def test_cauda_incompleta_grava_indeterminado_com_conferencia_nova_em_toda_rodada(self):
        self.regs = self.erro()
        wd.rodada()
        self.regs = self.erro() + [t.resposta(5)]
        self.linha_parcial = json.dumps(t.erro_api(7, LIMITE, "rate_limit"))[:-25]
        conferencias = []
        for i in range(7):
            self.agora_min = 12 + i
            wd.pulso_write.reset_mock()
            wd.rodada()
            saude = self.saude()
            self.assertEqual(saude["estado"], "indeterminado")
            self.assertIn("inconclusiva", saude["frase"])
            conferencias.append(saude["verificadoEm"])
            pulso = [c for c in wd.pulso_write.call_args_list if c.args[0] == "saude"]
            self.assertEqual(pulso[-1].args[1], "aviso")
        self.assertEqual(len(set(conferencias)), 7, "cada rodada traz a conferencia dela")
        self.assertEqual(len(self.enviados), 1)

    def test_incidente_aberto_com_sessao_ativa_sem_prova_grava_indeterminado(self):
        self.regs = self.erro()
        wd.rodada()
        self.assertEqual(self.saude()["estado"], "inativo")
        self.regs = [dict(r, sessionId="bbbbbbbb-2222-3333-4444-555555555555") for r in [t.dono(11)]]
        self.agora_min = 11
        wd.rodada()
        self.assertEqual(self.saude()["estado"], "indeterminado")
        # com a prova (resposta normal depois do erro) volta a gravar o ativo
        self.regs = self.erro() + [t.resposta(20)]
        self.agora_min = 21
        wd.rodada()
        self.assertEqual(self.saude()["estado"], "ativo")

    def test_401_intermediario_nao_impede_a_checagem_de_fila_parada(self):
        agora_ms = time.time() * 1000
        self.card = {"status": "working", "statusReason": "x", "naFilaTotal": 1,
                     "naFila": [{"em": agora_ms - 21 * 60000, "msg": None}], "updatedAt": agora_ms - 40 * 60000}
        tentativa = {"type": "system", "subtype": "api_error", "timestamp": t.ts(3), "sessionId": t.SID,
                     "content": "API Error: 401 Unauthorized", "error": {"status": 401}}
        self.regs = [t.dono(0), t.resposta(1), t.dono(2), tentativa]
        verdict = wd.rodada()
        self.assertIn("fila parada", verdict)
        self.assertEqual(len(self.enviados), 1)
        self.assertIn("mensagem(ns) esperando", self.enviados[0])

    def test_login_da_sondagem_nao_cede_o_lugar_para_a_fila_parada(self):
        agora_ms = time.time() * 1000
        self.card = {"status": "working", "statusReason": "x", "naFilaTotal": 1,
                     "naFila": [{"em": agora_ms - 21 * 60000, "msg": None}], "updatedAt": agora_ms - 40 * 60000}
        self.regs = [t.dono(0), t.resposta(1)]
        original = self.diagnosticar_real
        def com_login(slug, caminho, **kw):
            pub, interno = original(slug, caminho, **kw)
            pub = dict(pub, estado="inativo", tipo="login", recomendacao="refazer_login",
                       trecho="claude auth status: loggedIn=false")
            interno.update({"erroSintetico": False, "origemLogin": "sondagem"})
            return pub, interno
        self.diagnosticar_real = com_login
        wd.rodada()
        self.assertEqual(len(self.enviados), 1)
        self.assertTrue(self.enviados[0].startswith("🔑"), self.enviados[0])
        saude = json.loads((self.tmp / "logs" / "saude.json").read_text())
        self.assertEqual(saude["tipo"], "login")

    def test_aviso_retido_sem_entrega_local_tambem_segura_o_ativo(self):
        # Avisos retidos: o container nao entrega nada (rc 1) e quem avisa e o host pelo saude.json.
        self.entrega_ok = False
        self.regs = self.erro()
        wd.rodada()
        self.assertEqual(self.saude()["estado"], "inativo")
        self.regs = [dict(r, sessionId="bbbbbbbb-2222-3333-4444-555555555555") for r in [t.dono(11)]]
        self.agora_min = 11
        wd.rodada()
        self.assertEqual(self.saude()["estado"], "indeterminado", "sem resposta depois do erro o host nao ve ativo")
        self.regs = self.erro() + [t.resposta(20)]
        self.agora_min = 21
        wd.rodada()
        self.assertEqual(self.saude()["estado"], "ativo")
        # recuperacao vista: a sessao seguinte, so com a primeira mensagem do dono, continua ativo
        self.regs = [dict(r, sessionId="cccccccc-2222-3333-4444-555555555555") for r in [t.dono(25)]]
        self.agora_min = 25
        wd.rodada()
        self.assertEqual(self.saude()["estado"], "ativo")
        self.assertNotIn("erro_sistema_ultimo_erro", self.state_path_real())

    def test_login_da_sondagem_aparece_mesmo_com_a_cauda_incompleta(self):
        self.regs = [t.dono(0), t.resposta(1)]
        self.linha_parcial = json.dumps(t.resposta(2))[:-20]
        original = self.diagnosticar_real
        def com_login(slug, caminho, **kw):
            pub, interno = original(slug, caminho, **kw)
            pub = dict(pub, estado="atencao", tipo="login", recomendacao="refazer_login",
                       trecho="claude auth status: loggedIn=false")
            interno.update({"erroSintetico": False, "origemLogin": "sondagem", "caudaIncompleta": True})
            return pub, interno
        self.diagnosticar_real = com_login
        for i in range(3):
            self.agora_min = 10 + i * 5
            wd.rodada()
            saude = self.saude()
            self.assertEqual((saude["estado"], saude["tipo"]), ("atencao", "login"))

    def state_path_real(self):
        return json.loads((self.tmp / "logs" / ".watchdog-state.json").read_text())


class TestSemLinhaSintetica(Base):
    def test_system_api_error_intermediario_nao_avisa(self):
        # Tentativa que o CLI ainda vai repetir: system/api_error, nao a linha sintetica.
        tentativa = {"type": "system", "subtype": "api_error", "timestamp": t.ts(3), "sessionId": t.SID,
                     "content": "API Error: 529 Overloaded", "error": {"status": 529}}
        tratado, verdict = self.rodada([t.dono(0), t.resposta(1), t.dono(2), tentativa])
        self.assertTrue(tratado)
        self.assertEqual(self.enviados, [])
        self.assertIn("sem a linha sintetica", verdict)

    def test_login_sem_turno_usa_o_aviso_especifico_uma_vez(self):
        aviso_fraco = {"type": "system", "subtype": "informational", "timestamp": t.ts(3), "sessionId": t.SID,
                       "content": "OAuth token unavailable, run /login"}
        regs = [t.dono(0), t.resposta(1), aviso_fraco]
        self.rodada(regs, agora_min=10)
        self.rodada(regs, agora_min=15)
        self.assertEqual(len(self.enviados), 1)
        self.assertTrue(self.enviados[0].startswith(f"🔑 {self.NOME} esta sem login na Anthropic"))
        self.assertNotIn("Erro do sistema", self.enviados[0])

    def test_login_do_claude_auth_status_usa_o_aviso_especifico(self):
        d = {"estado": "atencao", "tipo": "login", "trecho": "claude auth status: loggedIn=false",
             "desde": None, "sessionId": t.SID, "frase": "x"}
        self.interno = {"erroSintetico": False, "origemLogin": "sondagem"}
        tratado, _ = wd.cuidar_da_saude(d, self.ctx())
        self.assertTrue(tratado)
        self.assertTrue(self.enviados[0].startswith("🔑"))


class TestLoginPreventivoEDefinitivo(Base):
    def test_api_error_401_intermediario_do_transcript_nao_avisa(self):
        tentativa = {"type": "system", "subtype": "api_error", "timestamp": t.ts(3), "sessionId": t.SID,
                     "content": "API Error: 401 Unauthorized", "error": {"status": 401}}
        tratado, _ = self.rodada([t.dono(0), t.resposta(1), t.dono(2), tentativa])
        self.assertTrue(tratado)
        self.assertEqual(self.enviados, [], "login sem a linha sintetica e sem origem de sondagem nao avisa")

    def test_aviso_preventivo_nao_suprime_o_definitivo(self):
        fraco = {"type": "system", "subtype": "informational", "timestamp": t.ts(3), "sessionId": t.SID,
                 "content": "OAuth token unavailable, run /login"}
        self.rodada([t.dono(0), t.resposta(1), fraco], agora_min=10)
        self.assertTrue(self.enviados[0].startswith("🔑"))
        # Depois o erro de verdade chega (mesma sessao, mesmo tipo): o aviso definitivo sai.
        self.rodada([t.dono(0), t.resposta(1), fraco, t.dono(5), t.erro_api(6, LOGIN, "authentication_failed")],
                    agora_min=12)
        self.assertEqual(len(self.enviados), 2)
        self.assertTrue(self.enviados[1].startswith("⚠️ Erro do sistema"))


class TestSessaoNovaNaoLimpaOIncidente(Base):
    def test_sessao_b_so_com_o_pedido_nao_faz_a_sessao_a_reavisar(self):
        a = [t.dono(0), t.resposta(1), t.dono(2), t.erro_api(3, LIMITE, "rate_limit")]
        self.rodada(a, agora_min=4)
        self.assertEqual(len(self.enviados), 1)
        b = [dict(r, sessionId="bbbbbbbb-2222-3333-4444-555555555555") for r in [t.dono(11)]]
        self.rodada(b, agora_min=11)
        self.assertIn("saude_avisado", self.state, "ativo sem prova de recuperacao nao limpa o incidente")
        _, verdict = self.rodada(a, agora_min=25)
        self.assertEqual(len(self.enviados), 1)
        self.assertIn("ja avisado", verdict)

    def test_outros_avisos_continuam_limpando(self):
        self.state["saude_avisado"] = "recusa:x:y"
        self.rodada([t.dono(0), t.resposta(1)], agora_min=10)
        self.assertNotIn("saude_avisado", self.state)


class TestVoltouComOUltimoErro(Base):
    def test_voltou_exige_aviso_entregue_mesmo_com_o_horario_do_erro_guardado(self):
        self.entrega_ok = False
        self.rodada([t.dono(0), t.resposta(1), t.dono(2), t.erro_api(3, LIMITE, "rate_limit")], agora_min=10)
        self.assertIn("erro_sistema_ultimo_erro", self.state)
        self.entrega_ok = True
        self.rodada([t.dono(0), t.resposta(1), t.dono(2), t.erro_api(3, LIMITE, "rate_limit"), t.resposta(9)], agora_min=12)
        self.assertEqual(self.enviados, [], "sem aviso entregue nao ha voltou")

    def test_erro_novo_no_mesmo_incidente_empurra_o_horario_do_voltou(self):
        self.rodada([t.dono(0), t.resposta(1), t.dono(2), t.erro_api(3, LIMITE, "rate_limit")], agora_min=10)
        # O erro se repete no minuto 8; uma resposta normal no minuto 6 (antes dele) nao encerra nada.
        seguido = [t.dono(0), t.resposta(1), t.dono(2), t.erro_api(3, LIMITE, "rate_limit"),
                   t.dono(7), t.erro_api(8, LIMITE, "rate_limit")]
        self.rodada(seguido, agora_min=12)
        self.assertEqual(self.state["erro_sistema_ultimo_erro"]["erroEm"], t.ts(8))
        self.rodada(seguido[:-1] + [t.resposta(9)], agora_min=13)  # normal depois do ultimo erro conhecido
        self.assertEqual(self.enviados[-1], f"✅ {self.NOME} voltou a responder.")

    def test_resposta_de_subagente_nao_conta_como_normal(self):
        self.rodada([t.dono(0), t.resposta(1), t.dono(2), t.erro_api(3, LIMITE, "rate_limit")], agora_min=10)
        sub = dict(t.resposta(5), isSidechain=True)
        _, verdict = self.rodada([t.dono(0), t.resposta(1), t.dono(2), t.erro_api(3, LIMITE, "rate_limit"), sub],
                                 agora_min=12)
        self.assertIn("ja avisado", verdict, "o incidente segue aberto: o subagente nao tornou a saude ativa")
        self.assertEqual(len(self.enviados), 1)


class TestEstadoRuim(Base):
    """Entrada invalida no .watchdog-state.json nao derruba a rodada: so a entrada ruim sai."""

    def regs(self):
        return [t.dono(0), t.resposta(1), t.dono(2), t.erro_api(3, LIMITE, "rate_limit")]

    def test_mapa_que_nao_e_dict(self):
        for ruim in ("x", [1], 3, None):
            with self.subTest(ruim=ruim):
                self.enviados.clear()
                self.state.clear()
                self.state["erro_sistema_avisos"] = ruim
                self.rodada(self.regs(), agora_min=10)
                self.assertEqual(len(self.enviados), 1)
                self.assertIsInstance(self.state["erro_sistema_avisos"], dict)

    def test_timestamp_sem_fuso_e_normalizado(self):
        # Avisado ha 5 min, sem fuso: conta como UTC e cai no resfriamento (nao levanta).
        self.state["erro_sistema_avisos"] = {"limite": "2026-09-30T16:05:00"}
        _, verdict = self.rodada(self.regs(), agora_min=10)
        self.assertIn("resfriamento", verdict)
        self.assertEqual(self.enviados, [])

    def test_timestamp_invalido_e_descartado_e_avisa(self):
        for ruim in ("nao e data", 12345, ["x"]):
            with self.subTest(ruim=ruim):
                self.enviados.clear()
                self.state.clear()
                self.state["erro_sistema_avisos"] = {"limite": ruim, "sobrecarga": "2026-09-30T16:09:00+00:00"}
                self.rodada(self.regs(), agora_min=10)
                self.assertEqual(len(self.enviados), 1)
                self.assertNotIn("limite", {k for k, v in self.state["erro_sistema_avisos"].items() if v == ruim})
                self.assertIn("sobrecarga", self.state["erro_sistema_avisos"], "so a entrada ruim sai")

    def test_entregue_invalido_nao_derruba_o_voltou(self):
        for ruim in ("texto", 5, ["a"], {"incidente": "x", "desde": "lixo"}, {"incidente": "x", "desde": 7}):
            with self.subTest(ruim=ruim):
                self.enviados.clear()
                self.state.clear()
                self.state["erro_sistema_entregue"] = ruim
                self.rodada([t.dono(0), t.resposta(1)], agora_min=10)
                self.assertEqual(self.enviados, [])
                self.assertNotIn("erro_sistema_entregue", self.state)

    def test_state_inteiro_que_nao_e_dict(self):
        caminho = self.tmp / "estado.json"
        caminho.write_text("[1, 2]")
        self.assertEqual(wd.load_state(caminho), {})


class TestNotifyOwner(unittest.TestCase):
    """O notify_owner de verdade: mensagem pelo stdin, e o motivo da falha sem o corpo dela."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="wd-notify-"))
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.antes = dict(os.environ)
        self.addCleanup(self._restaura)
        wd.FALHAS.clear()

    def _restaura(self):
        os.environ.clear()
        os.environ.update(self.antes)
        wd.FALHAS.clear()

    def test_corpo_vai_pelo_stdin_e_nao_pelo_argv(self):
        os.environ.update(DGCLAW_WORKSPACE=str(self.tmp), DGCLAW_NOTIFY_CMD=f"cat > {self.tmp}/recebido.txt")
        # Confere o argv e o stdin da chamada, e o efeito: o canal do dono recebeu o texto.
        import subprocess as sp
        chamadas = []
        real = sp.run

        def run_espiao(args, **kw):
            chamadas.append((list(args), kw.get("input")))
            return real(args, **kw)
        wd.subprocess.run = run_espiao
        self.addCleanup(setattr, wd.subprocess, "run", real)
        self.assertTrue(wd.notify_owner("corpo secreto do aviso"))
        self.assertNotIn("corpo secreto do aviso", " ".join(chamadas[0][0]))
        self.assertEqual(chamadas[0][1], "corpo secreto do aviso")
        self.assertEqual((self.tmp / "recebido.txt").read_text(), "corpo secreto do aviso")

    def test_falha_registra_motivo_sem_o_corpo(self):
        os.environ.update(DGCLAW_WORKSPACE=str(self.tmp),
                          DGCLAW_NOTIFY_CMD='cat; echo "falhou ao enviar" >&2; exit 3')
        corpo = "O Claude devolveu uma resposta de sistema: texto-do-claude-bem-especifico"
        self.assertFalse(wd.notify_owner(corpo))
        self.assertTrue(wd.FALHAS)
        self.assertNotIn("texto-do-claude-bem-especifico", " ".join(wd.FALHAS))
        self.assertIn("NAO saiu", wd.FALHAS[0])

    def test_falha_nao_registra_nada_da_saida_do_notify_owner(self):
        # O comando devolve a entrada de volta e falha com um aviso de mais de 200 caracteres.
        os.environ.update(DGCLAW_WORKSPACE=str(self.tmp),
                          DGCLAW_NOTIFY_CMD='cat; echo "MARCADOR-DE-SAIDA ' + "x" * 250 + ' MARCADOR-FINAL" >&2; exit 4')
        self.assertFalse(wd.notify_owner("corpo-do-aviso-do-claude"))
        juntas = " ".join(wd.FALHAS)
        for marcador in ("MARCADOR-DE-SAIDA", "MARCADOR-FINAL", "corpo-do-aviso-do-claude"):
            self.assertNotIn(marcador, juntas)
        self.assertIn("rc ", juntas)

    def test_timeout_nao_leva_o_corpo(self):
        import subprocess as sp
        real = sp.run

        def estoura(args, **kw):
            raise sp.TimeoutExpired(args, 60, output=kw.get("input"))
        wd.subprocess.run = estoura
        self.addCleanup(setattr, wd.subprocess, "run", real)
        self.assertFalse(wd.notify_owner("texto-do-claude-bem-especifico"))
        self.assertNotIn("texto-do-claude-bem-especifico", " ".join(wd.FALHAS))
        self.assertIn("passou de 60 s", wd.FALHAS[0])


if __name__ == "__main__":
    unittest.main(verbosity=1)

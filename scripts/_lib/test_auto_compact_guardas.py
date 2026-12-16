#!/usr/bin/env python3
"""Testes das guardas do auto-compact no runner e da checagem de fila parada do watchdog
(incidente de 19/11/2026: /compact enfileirado atras de /compact, o CLI recusou o segundo com
"Not enough messages to compact." e o agente ficou "working" por horas com a fila presa).

Nada aqui toca agente de verdade: o estado do card e simulado (mock de inject._bunker_estado),
e o restart e o aviso ao dono sao substituidos por registradores.

Rodar:  python3 scripts/_lib/test_auto_compact_guardas.py
"""
import contextlib
import importlib.util
import io
import json
import os
import sys
import tempfile
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

AQUI = Path(__file__).resolve().parent
SCRIPTS = AQUI.parent
sys.path.insert(0, str(AQUI))
sys.path.insert(0, str(SCRIPTS))

spec = importlib.util.spec_from_file_location("auto_compact_main", SCRIPTS / "auto-compact.py")
ac = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ac)
from auto_compact import guardas  # noqa: E402

wspec = importlib.util.spec_from_file_location("watchdog_mod", SCRIPTS / "watchdog.py")
wd = importlib.util.module_from_spec(wspec)
wspec.loader.exec_module(wd)


def _agora_ms(delta_min=0):
    return (time.time() + delta_min * 60) * 1000


class GuardaDeFilaDoAutoCompact(unittest.TestCase):
    def _motivo(self, card, modo="bunker"):
        with mock.patch.object(guardas.inj, "resolve_mode", return_value=modo), \
             mock.patch.object(guardas.inj, "_bunker_estado", return_value=card):
            return guardas.agente_ocupado_no_bunker()

    def test_card_working_nao_enfileira(self):
        m = self._motivo({"status": "working", "naFilaTotal": 0})
        self.assertIn("working", m)
        self.assertIn("nao enfileiro /compact", m)

    def test_card_idle_com_fila_nao_enfileira(self):
        m = self._motivo({"status": "idle", "naFilaTotal": 3})
        self.assertIn("fila 3", m)

    def test_card_idle_e_fila_vazia_segue(self):
        self.assertIsNone(self._motivo({"status": "idle", "naFilaTotal": 0}))

    def test_card_sem_tamanho_de_fila_valido_adia(self):
        for card in ({"status": "idle"}, {"status": "idle", "naFilaTotal": "abc"},
                     {"status": "idle", "naFilaTotal": -1}, {"status": "idle", "naFilaTotal": None}):
            m = self._motivo(card)
            self.assertIsNotNone(m, card)
            self.assertIn("adio", m)

    def test_log_da_guarda_nao_copia_campos_crus_do_card(self):
        m = self._motivo({"status": "idle", "naFilaTotal": "segredo\nlinha"})
        self.assertNotIn("segredo", m)
        m = self._motivo({"status": "x\ninjetado", "naFilaTotal": 0})
        self.assertNotIn("injetado", m)
        self.assertIn("em outro estado", m)
        self.assertIn("working", self._motivo({"status": "working", "naFilaTotal": 0}))

    def test_lista_de_fila_nao_vazia_conta_como_ocupado_mesmo_com_total_zero(self):
        m = self._motivo({"status": "idle", "naFilaTotal": 0, "naFila": [{"em": 1, "msg": None}]})
        self.assertIn("fila 1", m)

    def test_estado_ilegivel_adia_em_vez_de_seguir(self):
        m = self._motivo(None)
        self.assertIn("nao consegui ler o estado do card", m)
        self.assertIn("adio", m)

    def test_fora_do_bunker_nao_consulta_nada(self):
        with mock.patch.object(guardas.inj, "resolve_mode", return_value="tiocsti"), \
             mock.patch.object(guardas.inj, "_bunker_estado", side_effect=AssertionError("nao deveria ler")):
            self.assertIsNone(guardas.agente_ocupado_no_bunker())


class CompactRecente(unittest.TestCase):
    def _transcript(self, d, minutos_atras):
        ts = (datetime.now(timezone.utc) - timedelta(minutes=minutos_atras)).isoformat()
        (Path(d) / "s.jsonl").write_text(json.dumps(
            {"type": "system", "subtype": "compact_boundary", "timestamp": ts}) + "\n")

    def test_compact_de_3_min_atras_bloqueia(self):
        with tempfile.TemporaryDirectory() as d:
            self._transcript(d, 3)
            self.assertTrue(guardas.acabou_de_compactar(Path(d) / "s.jsonl"))

    def test_compact_de_30_min_atras_nao_bloqueia(self):
        with tempfile.TemporaryDirectory() as d:
            self._transcript(d, 30)
            self.assertFalse(guardas.acabou_de_compactar(Path(d) / "s.jsonl"))

    def test_intervalo_vem_da_env(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, {"DGCLAW_COMPACT_MIN_INTERVAL_MIN": "60"}):
            self._transcript(d, 30)
            self.assertTrue(guardas.acabou_de_compactar(Path(d) / "s.jsonl"))

    def test_compact_recente_so_no_transcript_paralelo_nao_bloqueia_a_principal(self):
        with tempfile.TemporaryDirectory() as d:
            ts = (datetime.now(timezone.utc) - timedelta(minutes=2)).isoformat()
            paralelo = Path(d) / "paralelo.jsonl"
            paralelo.write_text(json.dumps(
                {"type": "system", "subtype": "compact_boundary", "timestamp": ts}) + "\n")
            principal = Path(d) / "principal.jsonl"
            principal.write_text(json.dumps({"type": "assistant", "message": {"content": "ok"}}) + "\n")
            self.assertFalse(guardas.acabou_de_compactar(principal))
            self.assertTrue(guardas.acabou_de_compactar(paralelo))

    def test_marcador_sem_timestamp_nao_conta_mesmo_com_mtime_recente(self):
        with tempfile.TemporaryDirectory() as d:
            t = Path(d) / "s.jsonl"
            t.write_text(json.dumps({"type": "system", "subtype": "compact_boundary"}) + "\n")
            self.assertFalse(guardas.acabou_de_compactar(t))


class MainDoAutoCompactNoRunner(unittest.TestCase):
    """O main inteiro, com o card falso: a guarda sai 0 sem injetar nem gravar estado."""

    def _rodar(self, card, state=None, boundary_ts=None):
        with tempfile.TemporaryDirectory() as d:
            ws = Path(d)
            transcript = ws / "t.jsonl"
            linhas = []
            if boundary_ts:
                linhas.append(json.dumps({"type": "system", "subtype": "compact_boundary", "timestamp": boundary_ts}))
            def resposta(total):
                return json.dumps({"type": "assistant", "message": {
                    "role": "assistant", "content": "ok",
                    "usage": {"input_tokens": 10, "cache_read_input_tokens": total}}})
            if boundary_ts:
                # base de 80k e crescimento acima do ganho minimo: so a guarda de compactacao recente segura
                linhas += [resposta(80_000), resposta(900_000)]
            else:
                linhas.append(resposta(900_000))
            transcript.write_text("\n".join(linhas) + "\n")
            state_file = ws / "estado.json"
            if state is not None:
                state_file.write_text(json.dumps(state))
            amb = {"DGCLAW_WORKSPACE": str(ws), "DGCLAW_SLUG": "teste", "DGCLAW_SESSION_DIR": str(ws),
                   "DGCLAW_COMPACT_NOTIFY": "0", "DGCLAW_AUTO_RECOVERY": "on"}
            from auto_compact import principal
            injetou = []
            amb.update({"DGCLAW_COMPACT_MODE": "inject"})
            limpo = {k: v for k, v in os.environ.items() if not k.startswith("DGCLAW_")}
            limpo.update(amb)
            with mock.patch.dict(os.environ, limpo, clear=True), \
                 mock.patch.object(principal, "do_restart_compact",
                                   side_effect=AssertionError("do_restart_compact nao devia ser chamado")), \
                 mock.patch.object(sys, "argv", ["auto-compact.py"]), \
                 mock.patch.object(principal.inj, "resolve_mode", return_value="bunker"), \
                 mock.patch.object(guardas.inj, "resolve_mode", return_value="bunker"), \
                 mock.patch.object(guardas.inj, "_bunker_estado",
                                   **({"side_effect": card} if isinstance(card, list) else {"return_value": card})), \
                 mock.patch.object(principal.inj, "is_session_alive", return_value=True), \
                 mock.patch.object(principal, "resolve_live_transcript", return_value=transcript), \
                 mock.patch.object(principal, "resolve_state_file", return_value=state_file), \
                 mock.patch.object(principal, "looks_idle", return_value=True), \
                 mock.patch.object(principal, "notify_owner"), \
                 mock.patch.object(principal, "esperar_assentar_e_fechar"), \
                 mock.patch.object(principal, "inject_compact",
                                   side_effect=lambda *a: (injetou.append(a), 0)[1]):
                rc = principal.main()
            gravado = json.loads(state_file.read_text()) if state_file.exists() else {}
            return rc, injetou, gravado

    def test_card_working_sai_0_sem_injetar_nem_gravar(self):
        rc, injetou, gravado = self._rodar({"status": "working", "naFilaTotal": 2},
                                           state={"consecutive_fail": 1})
        self.assertEqual(rc, 0)
        self.assertEqual(injetou, [])
        self.assertNotIn("last_compact_ts", gravado)
        self.assertEqual(gravado["consecutive_fail"], 1)

    def test_card_idle_e_fila_vazia_injeta(self):
        rc, injetou, gravado = self._rodar({"status": "idle", "naFilaTotal": 0})
        self.assertEqual(rc, 0)
        self.assertEqual(len(injetou), 1)
        self.assertIn("last_compact_ts", gravado)

    def test_compact_recente_no_transcript_vivo_sai_0_sem_injetar_nem_gravar(self):
        boundary = (datetime.now(timezone.utc) - timedelta(minutes=3)).isoformat()
        from auto_compact import principal
        resultados = []

        def espia(t):
            r = guardas.acabou_de_compactar(t)
            resultados.append(r)
            return r
        with mock.patch.object(principal, "acabou_de_compactar", side_effect=espia):
            rc, injetou, gravado = self._rodar({"status": "idle", "naFilaTotal": 0}, boundary_ts=boundary)
        self.assertEqual(resultados, [True])
        self.assertEqual(rc, 0)
        self.assertEqual(injetou, [])
        self.assertNotIn("last_compact_ts", gravado)

    def test_leitura_do_card_falhou_nao_envia(self):
        rc, injetou, gravado = self._rodar(None)
        self.assertEqual(rc, 0)
        self.assertEqual(injetou, [])
        self.assertNotIn("last_compact_ts", gravado)


class CompactarNaoAdiantaQuandoABaseJaPassaDoTeto(unittest.TestCase):
    """Reproduz o loop de compactacao (relato de 18/11/2026): depois de compactar, o contexto
    nao volta so ao resumo, volta ao resumo MAIS o que toda sessao carrega de base (instrucoes,
    ferramentas, memoria). Num transcript real o resumo tem ~20k (postTokens) e a primeira resposta
    seguinte ja mede ~80k. Se essa base fica perto ou acima do teto, cada ciclo do timer acha que
    precisa compactar de novo, e cada compactacao custa a leitura do contexto inteiro."""

    TETO = 150_000

    def _rodar(self, base, depois, minutos_desde_o_compact=40, modo="inject", extra_env=None, args=None):
        def linha_assistant(total):
            return json.dumps({"type": "assistant", "message": {
                "role": "assistant", "content": "ok",
                "usage": {"input_tokens": 10, "cache_read_input_tokens": total}}})
        quando = (datetime.now(timezone.utc) - timedelta(minutes=minutos_desde_o_compact)).isoformat()
        with tempfile.TemporaryDirectory() as d:
            ws = Path(d)
            transcript = ws / "t.jsonl"
            linhas = [linha_assistant(190_000),
                      json.dumps({"type": "system", "subtype": "compact_boundary", "timestamp": quando,
                                  "compactMetadata": {"trigger": "manual", "preTokens": 190_000,
                                                      "postTokens": 20_000}}),
                      json.dumps({"type": "user", "isCompactSummary": True, "timestamp": quando,
                                  "message": {"role": "user", "content": "resumo"}}),
                      linha_assistant(base)]
            if depois:
                linhas.append(linha_assistant(depois))
            transcript.write_text("\n".join(linhas) + "\n")
            state_file = ws / "estado.json"
            state_file.write_text(json.dumps({"last_compact_ts": quando}))
            amb = {"DGCLAW_WORKSPACE": str(ws), "DGCLAW_SLUG": "teste", "DGCLAW_SESSION_DIR": str(ws),
                   "DGCLAW_COMPACT_NOTIFY": "0", "DGCLAW_AUTO_RECOVERY": "on",
                   "DGCLAW_COMPACT_THRESHOLD": str(self.TETO),
                   "DGCLAW_COMPACT_MODE": modo, **(extra_env or {})}
            # Isolado do host: sem nenhum DGCLAW_* herdado (modo restart, memoria de trabalho real).
            limpo = {k: v for k, v in os.environ.items() if not k.startswith("DGCLAW_")}
            limpo.update(amb)
            restarts = []
            from auto_compact import principal
            injetou = []
            with mock.patch.dict(os.environ, limpo, clear=True), \
                 mock.patch.object(sys, "argv", ["auto-compact.py"] + (args or [])), \
                 mock.patch.object(principal, "do_restart_compact",
                                   side_effect=(lambda *a, **k: (restarts.append(a), 0)[1]) if modo == "restart"
                                   else AssertionError("do_restart_compact nao devia ser chamado")), \
                 mock.patch.object(principal.inj, "resolve_mode", return_value="inject"), \
                 mock.patch.object(guardas.inj, "resolve_mode", return_value="inject"), \
                 mock.patch.object(principal.inj, "is_session_alive", return_value=True), \
                 mock.patch.object(principal, "resolve_live_transcript", return_value=transcript), \
                 mock.patch.object(principal, "resolve_state_file", return_value=state_file), \
                 mock.patch.object(principal, "looks_idle", return_value=True), \
                 mock.patch.object(principal, "notify_owner"), \
                 mock.patch.object(principal, "esperar_assentar_e_fechar"), \
                 mock.patch.object(principal, "inject_compact",
                                   side_effect=lambda *a: (injetou.append(a), 0)[1]):
                rc = principal.main()
            self.restarts = restarts
            return rc, injetou

    def test_base_pos_compactacao_acima_do_teto_nao_compacta_de_novo(self):
        rc, injetou = self._rodar(base=150_000, depois=155_000)
        self.assertEqual(rc, 0)
        self.assertEqual(injetou, [])

    def test_base_perto_do_teto_com_pouco_a_liberar_nao_compacta(self):
        # teto 150k: contexto de agora 155k (acima do teto) e base 145k, so 10k a liberar (< minimo de 30k)
        saida = io.StringIO()
        with contextlib.redirect_stdout(saida):
            rc, injetou = self._rodar(base=145_000, depois=155_000)
        self.assertEqual(rc, 0)
        self.assertEqual(injetou, [])
        self.assertIn("a ultima compactacao deixou a base em 145k", saida.getvalue())
        self.assertNotIn("abaixo do teto", saida.getvalue())

    def test_base_normal_com_muito_a_liberar_compacta(self):
        rc, injetou = self._rodar(base=80_000, depois=150_000)
        self.assertEqual(len(injetou), 1)

    def test_nivel_critico_compacta_mesmo_com_base_alta(self):
        # janela 200k, dono colou um documento grande: 1a resposta 180k, agora 190k (>= 185k critico)
        rc, injetou = self._rodar(base=180_000, depois=190_000)
        self.assertEqual(len(injetou), 1)
        self.assertEqual(self.restarts, [])

    def test_modo_restart_nao_e_barrado_pela_guarda(self):
        rc, injetou = self._rodar(base=150_000, depois=155_000, modo="restart")
        self.assertEqual(injetou, [])
        self.assertEqual(len(self.restarts), 1)

    def test_restart_com_ignore_cooldown_da_reflexao_nao_e_barrado(self):
        rc, injetou = self._rodar(base=150_000, depois=155_000, modo="restart",
                                  args=["--ignore-cooldown"])
        self.assertEqual(len(self.restarts), 1)

    def test_ganho_minimo_invalido_volta_ao_padrao(self):
        from auto_compact.principal import _ganho_minimo
        for v in ("1e309", "inf", "nan", "abc", "", "-5"):
            with mock.patch.dict(os.environ, {"DGCLAW_COMPACT_MIN_GAIN": v}):
                esperado = 0 if v == "-5" else 30000
                self.assertEqual(_ganho_minimo(), esperado, v)
        with mock.patch.dict(os.environ, {"DGCLAW_COMPACT_MIN_GAIN": "50000"}):
            self.assertEqual(_ganho_minimo(), 50000)

    def test_sem_resposta_depois_do_compact_nao_ha_base_e_nada_muda(self):
        from auto_compact.transcript import base_pos_compactacao
        with tempfile.TemporaryDirectory() as d:
            t = Path(d) / "t.jsonl"
            t.write_text(json.dumps({"type": "system", "subtype": "compact_boundary"}) + "\n")
            self.assertIsNone(base_pos_compactacao(t))

    def test_transcript_sem_compactacao_nao_tem_base(self):
        from auto_compact.transcript import base_pos_compactacao
        with tempfile.TemporaryDirectory() as d:
            t = Path(d) / "t.jsonl"
            t.write_text(json.dumps({"type": "assistant", "message": {"usage": {"input_tokens": 5}}}) + "\n")
            self.assertIsNone(base_pos_compactacao(t))


class FilaParadaNoWatchdog(unittest.TestCase):
    def _card(self, **kw):
        base = {"status": "working", "statusReason": "hook:PreCompact", "naFilaTotal": 2,
                "naFila": [{"em": 1000.0, "msg": None}, {"em": 2000.0, "msg": None}],
                "updatedAt": 1000.0}
        # tempos absolutos relativos a agora, fixados uma vez por card
        agora = _agora_ms()
        base["naFila"] = [{"em": agora - 40 * 60000, "msg": None}, {"em": agora - 30 * 60000, "msg": None}]
        base["updatedAt"] = agora - 40 * 60000
        base.update(kw)
        return base

    def _ctx(self, tmp, auto_recovery="on", state=None):
        return {"state": {} if state is None else state, "state_path": Path(tmp) / ".watchdog-state.json",
                "now": datetime.now(timezone.utc), "service": "dgclaw-teste.service",
                "auto_recovery": auto_recovery, "max_restarts": 3, "window_min": 60}

    def _cuidar(self, card, auto_recovery="on", transcript_epoch="mudo"):
        """transcript_epoch: "mudo" = transcript parado ha 40 min; None = sem medicao."""
        if transcript_epoch == "mudo":
            transcript_epoch = time.time() - 40 * 60
        with tempfile.TemporaryDirectory() as d:
            ctx = self._ctx(d, auto_recovery)
            avisos = []
            with mock.patch.object(wd, "do_restart", side_effect=AssertionError("nunca deve reiniciar")), \
                 mock.patch.object(wd, "attempt_restart", side_effect=AssertionError("nunca deve reiniciar")), \
                 mock.patch.object(wd, "notify_owner", side_effect=lambda m: avisos.append(m) or True):
                r = wd.cuidar_da_fila_parada(card, {"estado": "ativo", "tipo": "ok"}, ctx, transcript_epoch)
            return r, avisos

    def test_fila_parada_avisa_e_marca_a_saude_sem_reiniciar(self):
        (tratado, verdict, diag), avisos = self._cuidar(self._card())
        self.assertTrue(tratado)
        self.assertIn("so observei", verdict)
        self.assertEqual(len(avisos), 1)
        self.assertIn("2 mensagem", avisos[0])
        self.assertIn("trabalhando", avisos[0])
        self.assertIn("Reiniciar", avisos[0])
        self.assertEqual(diag["tipo"], "fila_parada")
        self.assertTrue(diag["so_observou"])

    def test_atividade_recente_do_runner_com_updatedat_velho_nao_e_fila_parada(self):
        (tratado, _v, _d), avisos = self._cuidar(self._card(ultimoEventoEm=_agora_ms(-2)))
        self.assertFalse(tratado)
        self.assertEqual(avisos, [])

    def test_status_reason_arbitrario_nao_vai_para_aviso_nem_saude(self):
        card = self._card(statusReason="hook:PreToolUse mcp__x__segredo", status="working")
        (tratado, verdict, diag), avisos = self._cuidar(card)
        self.assertTrue(tratado)
        tudo = json.dumps(diag) + verdict + " ".join(avisos)
        self.assertNotIn("segredo", tudo)
        self.assertNotIn("mcp__", tudo)
        self.assertIn("usando uma ferramenta", avisos[0])
        (_t, _v, diag2), avisos2 = self._cuidar(self._card(statusReason="texto livre qualquer", status="algo-novo"))
        self.assertNotIn("texto livre", json.dumps(diag2) + " ".join(avisos2))
        self.assertIn("em andamento", avisos2[0])

    def test_fila_com_agente_idle_ou_waiting_input_nao_avisa(self):
        for st in ("idle", "waiting_input"):
            (tratado, _v, _d), avisos = self._cuidar(self._card(status=st))
            self.assertFalse(tratado)
            self.assertEqual(avisos, [])

    def test_fila_nova_ou_card_recente_nao_avisa(self):
        for card in (self._card(naFila=[{"em": _agora_ms(-3), "msg": None}], naFilaTotal=1),
                     self._card(updatedAt=_agora_ms(-2)), self._card(naFilaTotal=0, naFila=[])):
            (tratado, _v, _d), avisos = self._cuidar(card)
            self.assertFalse(tratado)
            self.assertEqual(avisos, [])

    def test_transcript_escrito_ha_pouco_nao_avisa(self):
        (tratado, _v, _d), avisos = self._cuidar(self._card(), transcript_epoch=time.time() - 120)
        self.assertFalse(tratado)
        self.assertEqual(avisos, [])

    def test_codex_ou_sem_medicao_nao_avisa(self):
        for card, epoch in ((self._card(codexHome="/tmp/codex-teste"), "mudo"), (self._card(), None)):
            (tratado, _v, _diag), avisos = self._cuidar(card, transcript_epoch=epoch)
            self.assertFalse(tratado)
            self.assertEqual(avisos, [])

    def test_auto_recovery_off_tambem_so_avisa(self):
        (tratado, _v, _d), avisos = self._cuidar(self._card(), auto_recovery="off")
        self.assertTrue(tratado)
        self.assertEqual(len(avisos), 1)

    def test_dedup_por_incidente_muda_com_o_item_mais_antigo_e_limpa_ao_destravar(self):
        with tempfile.TemporaryDirectory() as d:
            ctx = self._ctx(d)
            avisos = []
            epoch = time.time() - 40 * 60
            with mock.patch.object(wd, "attempt_restart", side_effect=AssertionError("nunca deve reiniciar")), \
                 mock.patch.object(wd, "notify_owner", side_effect=lambda m: avisos.append(m) or True):
                card = self._card()
                wd.cuidar_da_fila_parada(card, {}, ctx, epoch)
                wd.cuidar_da_fila_parada(card, {}, ctx, epoch)
                self.assertEqual(len(avisos), 1)
                outro = self._card(naFila=[{"em": _agora_ms(-35), "msg": None}], naFilaTotal=1)
                wd.cuidar_da_fila_parada(outro, {}, ctx, epoch)
                self.assertEqual(len(avisos), 2, "item mais antigo mudou: avisa de novo")
                self.assertIn("fila_parada_avisada", ctx["state"])
                wd.cuidar_da_fila_parada(self._card(status="idle", naFilaTotal=0, naFila=[]), {}, ctx, epoch)
                self.assertNotIn("fila_parada_avisada", ctx["state"])

    def test_rodada_com_diagnostico_ativo_nao_repete_o_aviso(self):
        card = self._card()
        with tempfile.TemporaryDirectory() as d:
            ws = Path(d)
            logs = ws / "logs"
            avisos = []
            diag = {"estado": "ativo", "tipo": "ok", "frase": "ok"}
            with mock.patch.object(wd, "resolve_workspace", return_value=ws), \
                 mock.patch.object(wd, "resolve_slug", return_value="teste"), \
                 mock.patch.object(wd, "resolve_service", return_value="dgclaw-teste.service"), \
                 mock.patch.object(wd, "resolve_session_dir", return_value=ws), \
                 mock.patch.object(wd, "resolve_logs_dir", return_value=logs), \
                 mock.patch.object(wd, "service_is_enabled", return_value=True), \
                 mock.patch.object(wd, "pulso_write") as pulso, \
                 mock.patch.object(wd, "latest_poke_mtime", return_value=None), \
                 mock.patch.object(wd, "ultimo_turno_epoch", return_value=time.time() - 40 * 60), \
                 mock.patch.object(wd.reinicio, "ler_marca", return_value=None), \
                 mock.patch.object(wd.saude_sessao, "diagnosticar", return_value=(diag, None)), \
                 mock.patch.object(wd.inject, "is_session_alive", return_value=True), \
                 mock.patch.object(wd.inject, "resolve_mode", return_value="bunker"), \
                 mock.patch.object(wd.inject, "_bunker_estado", return_value=card), \
                 mock.patch.object(wd, "attempt_restart", side_effect=AssertionError("nunca deve reiniciar")), \
                 mock.patch.object(wd, "do_restart", side_effect=AssertionError("nunca deve reiniciar")), \
                 mock.patch.object(wd, "notify_owner", side_effect=lambda m: avisos.append(m) or True):
                v1 = wd.rodada()
                v2 = wd.rodada()
            self.assertIn("fila parada", v1)
            self.assertNotIn("saudavel", v1, "o veredito e o da fila, nao 'viva e saudavel'")
            self.assertIn("fila parada", v2)
            self.assertTrue(any(c.args[0] == "saude" and "fila_parada" in c.args[2] for c in pulso.call_args_list),
                            "o Pulso recebe a conclusao da fila")
            self.assertEqual(len(avisos), 1, "diagnostico ativo limpa saude_avisado, mas nao o campo proprio")
            gravado = json.loads((logs / "saude.json").read_text())
            self.assertEqual(gravado["tipo"], "fila_parada")
            self.assertTrue(gravado["so_observou"])


class RecadoDeRetomadaSemAspasSimples(unittest.TestCase):
    def test_caminho_simples_vai_literal_no_recado(self):
        from auto_compact import poke
        vistos = []
        with mock.patch.object(poke, "inject_text", side_effect=lambda s, c, t, d: vistos.append(t) or 0), \
             mock.patch.object(poke, "log"):
            rc = poke.send_resume_poke("teste", "bunker", "/tmp/dir-simples/poke_1.md", False)
        self.assertEqual(rc, 0)
        self.assertIn("rode cat -- /tmp/dir-simples/poke_1.md no terminal", vistos[0])

    def test_retomada_pendente_em_pasta_com_espaco_entrega_sem_terminal(self):
        from auto_compact import poke
        vistos = []
        caminho = "/tmp/pasta com espaco/poke 1.md"
        with mock.patch.object(poke, "inject_text", side_effect=lambda s, c, t, d: vistos.append(t) or 0), \
             mock.patch.object(poke, "log"):
            rc = poke.send_resume_poke("teste", "bunker", caminho, False)
        self.assertEqual(rc, 0)
        self.assertIn("abra com a ferramenta de leitura de arquivos, sem usar o terminal, o arquivo de caminho: /tmp/pasta com espaco/poke 1.md . Execute o que ele pede", vistos[0])
        self.assertNotIn("cat", vistos[0])
        self.assertNotIn('"', vistos[0])
        self.assertNotIn("\n", vistos[0])

    def test_comando_de_host_com_text_json_entrega_em_pasta_com_espaco(self):
        from auto_compact import poke
        with tempfile.TemporaryDirectory() as t:
            saida = Path(t) / "recebido.txt"
            amb = {"DGCLAW_RESUME_POKE_CMD": f"printf %s {{text_json}} > {saida}"}
            with mock.patch.object(poke, "inject_text", return_value=5), mock.patch.object(poke, "log"), \
                 mock.patch.object(poke, "notify_owner"), mock.patch.dict(os.environ, amb):
                rc = poke.send_resume_poke("teste", "bunker", f"{t}/pasta com espaco/p.md", False)
            self.assertEqual(rc, 0)
            self.assertIn(f"o arquivo de caminho: {t}/pasta com espaco/p.md . Execute o que ele pede", saida.read_text())

    def test_recado_simples_nao_tem_metacaractere_de_shell_e_atravessa_o_inject_cmd_sem_aspas(self):
        from auto_compact import poke
        with tempfile.TemporaryDirectory() as t:
            script = Path(t) / "entregar.sh"
            saida = Path(t) / "saida.txt"
            script.write_text(f'#!/bin/bash\nprintf "%s\\n" "$#" > {saida}\nprintf "%s" "$*" >> {saida}\n')
            script.chmod(0o755)
            amb = {"DGCLAW_INJECT_CMD": f"{script} {{text}}", "DGCLAW_RESUME_POKE_ENVELOPE": "none"}
            with mock.patch.dict(os.environ, amb), mock.patch.object(poke, "log"):
                rc = poke.send_resume_poke("teste", "bunker", "/tmp/dir-simples/poke_1.md", False)
            self.assertEqual(rc, 0)
            linhas = saida.read_text().split("\n", 1)
            self.assertIn("rode cat -- /tmp/dir-simples/poke_1.md no terminal e execute o que ele pede, e se nao tiver terminal abra o arquivo", linhas[1])
            for c in "()`$\"'\\<>|;&*?":
                self.assertNotIn(c, linhas[1], c)

    def test_caminho_com_caractere_de_shell_ou_nao_imprimivel_recusa_com_motivo(self):
        from auto_compact import poke
        for caminho in ("/tmp/$(rm -rf x)/p.md", "/tmp/it's/p.md", "/tmp/a\nb/p.md", "/tmp/`x`/p.md", '/tmp/a"b/p.md',
                        "/tmp/a\\b/p.md", "/tmp/a;b/p.md", "/tmp/a&b/p.md", "/tmp/a|b/p.md", "/tmp/a<b/p.md", "/tmp/a>b/p.md",
                        "/tmp/a(b)/p.md", "/tmp/a*b/p.md", "/tmp/a?b/p.md", "/tmp/a[b]/p.md", "/tmp/a{b}/p.md", "/tmp/a#b/p.md",
                        "/tmp/a!b/p.md", "/tmp/~a/p.md"):
            with mock.patch.object(poke, "inject_text") as inj, mock.patch.object(poke, "log") as lg, \
                 mock.patch.object(poke, "rodar_comando_de_host") as host:
                rc = poke.send_resume_poke("teste", "bunker", caminho, False)
            self.assertEqual(rc, 1, caminho)
            inj.assert_not_called()
            host.assert_not_called()
            self.assertIn("poderia virar comando de shell", _texto_do_log(lg))
            self.assertNotIn(caminho, _texto_do_log(lg))

    def test_caminho_nao_simples_atravessa_o_comando_de_host_como_um_argumento_so(self):
        from auto_compact import poke
        for pasta in ("pasta com espaco", "pasta com acentua\u00e7\u00e3o"):
            with tempfile.TemporaryDirectory() as t:
                script = Path(t) / "entregar.sh"
                saida = Path(t) / "saida.txt"
                script.write_text(f'#!/bin/bash\nprintf "%s\\n" "$#" > {saida}\nprintf "%s" "$1" >> {saida}\n')
                script.chmod(0o755)
                caminho = f"{t}/{pasta}/poke 1.md"
                amb = {"DGCLAW_INJECT_CMD": f'{script} "{{text}}"', "DGCLAW_RESUME_POKE_ENVELOPE": "none"}
                with mock.patch.dict(os.environ, amb), mock.patch.object(poke, "log"):
                    rc = poke.send_resume_poke("teste", "bunker", caminho, False)
                self.assertEqual(rc, 0)
                linhas = saida.read_text().split("\n", 1)
                self.assertEqual(linhas[0], "1", "um argumento so")
                self.assertIn(f"o arquivo de caminho: {caminho} . Execute o que ele pede", linhas[1])

    def test_ciclo_completo_com_logs_dir_com_espaco_cria_e_entrega(self):
        from auto_compact import poke
        with tempfile.TemporaryDirectory() as t, mock.patch.dict(os.environ, {"DGCLAW_LOGS_DIR": t + "/pasta com espa\u00e7o"}):
            vistos = []
            with mock.patch.object(poke, "inject_text", side_effect=lambda s, c, tx, d: vistos.append(tx) or 0), \
                 mock.patch.object(poke, "log"):
                pk = poke.write_resume_poke(Path(t), "teste", {}, 100000, False)
                rc = poke.send_resume_poke("teste", "bunker", pk, False)
            self.assertIsNotNone(pk)
            self.assertTrue(Path(pk).exists())
            self.assertEqual(rc, 0)
            self.assertIn("pasta com espa\u00e7o", vistos[0])

    def test_ciclo_completo_com_logs_dir_fora_do_padrao_nao_cria_nem_envia(self):
        from auto_compact import poke
        with tempfile.TemporaryDirectory() as t, mock.patch.dict(os.environ, {"DGCLAW_LOGS_DIR": t + "/NOMECLIENTE$(x)"}):
            with mock.patch.object(poke, "inject_text") as inj, mock.patch.object(poke, "log") as lg, \
                 mock.patch.object(poke, "rodar_comando_de_host") as host:
                pk = poke.write_resume_poke(Path(t), "teste", {}, 100000, False)
                rc = poke.send_resume_poke("teste", "bunker", pk, False)
            self.assertIsNone(pk)
            self.assertEqual(rc, 1)
            inj.assert_not_called()
            host.assert_not_called()
            self.assertNotIn("NOMECLIENTE", " ".join(str(c) for c in lg.call_args_list))
            self.assertEqual(os.listdir(t), [])

    def test_tarefa_em_andamento_com_logs_dir_nao_simples_nao_compacta_nem_avisa(self):
        from auto_compact import principal
        with tempfile.TemporaryDirectory() as t:
            ws = Path(t)
            transcript = ws / "t.jsonl"
            transcript.write_text("\n".join([
                json.dumps({"type": "assistant", "message": {"role": "assistant",
                            "content": [{"type": "tool_use", "id": "t1", "name": "Bash", "input": {}}],
                            "usage": {"input_tokens": 10, "cache_read_input_tokens": 900_000}}})]) + "\n")
            state_file = ws / "estado.json"
            amb = {k: v for k, v in os.environ.items() if not k.startswith("DGCLAW_")}
            amb.update({"DGCLAW_WORKSPACE": str(ws), "DGCLAW_SLUG": "teste", "DGCLAW_SESSION_DIR": str(ws),
                        "DGCLAW_COMPACT_MODE": "inject", "DGCLAW_LOGS_DIR": t + "/$(x)"})
            with mock.patch.dict(os.environ, amb, clear=True), \
                 mock.patch.object(sys, "argv", ["auto-compact.py"]), \
                 mock.patch.object(principal.inj, "resolve_mode", return_value="inject"), \
                 mock.patch.object(guardas.inj, "resolve_mode", return_value="inject"), \
                 mock.patch.object(principal.inj, "is_session_alive", return_value=True), \
                 mock.patch.object(principal, "resolve_live_transcript", return_value=transcript), \
                 mock.patch.object(principal, "resolve_state_file", return_value=state_file), \
                 mock.patch.object(principal, "looks_idle", return_value=True), \
                 mock.patch.object(principal, "notify_owner") as aviso, \
                 mock.patch.object(principal, "esperar_assentar_e_fechar"), \
                 mock.patch.object(principal, "inject_compact") as compact:
                rc = principal.main()
            self.assertEqual(rc, 0)
            compact.assert_not_called()
            aviso.assert_not_called()
            self.assertFalse(state_file.exists() and "last_compact_ts" in json.loads(state_file.read_text()))


class CaminhoDoPokeNaoSimplesNaoContaFalha(unittest.TestCase):
    def _ambiente(self, t, modo):
        ws = Path(t)
        transcript = ws / "t.jsonl"
        transcript.write_text(json.dumps({"type": "assistant", "message": {"role": "assistant",
                              "content": [{"type": "tool_use", "id": "t1", "name": "Bash", "input": {}}],
                              "usage": {"input_tokens": 10, "cache_read_input_tokens": 900_000}}}) + "\n")
        amb = {k: v for k, v in os.environ.items() if not k.startswith("DGCLAW_")}
        amb.update({"DGCLAW_WORKSPACE": str(ws), "DGCLAW_SLUG": "teste", "DGCLAW_SESSION_DIR": str(ws),
                    "DGCLAW_COMPACT_MODE": modo, "DGCLAW_LOGS_DIR": t + "/$(x)"})
        return ws, transcript, amb

    def test_dois_ciclos_com_caminho_invalido_nao_mudam_consecutive_fail_nem_avisam(self):
        from auto_compact import principal
        with tempfile.TemporaryDirectory() as t:
            ws, transcript, amb = self._ambiente(t, "inject")
            state_file = ws / "estado.json"
            antigo = (datetime.now(timezone.utc) - timedelta(hours=5)).isoformat()
            inicial = {"last_compact_ts": antigo, "consecutive_fail": 1}
            state_file.write_text(json.dumps(inicial))
            with mock.patch.dict(os.environ, amb, clear=True), \
                 mock.patch.object(sys, "argv", ["auto-compact.py"]), \
                 mock.patch.object(principal.inj, "resolve_mode", return_value="inject"), \
                 mock.patch.object(guardas.inj, "resolve_mode", return_value="inject"), \
                 mock.patch.object(principal.inj, "is_session_alive", return_value=True), \
                 mock.patch.object(principal, "resolve_live_transcript", return_value=transcript), \
                 mock.patch.object(principal, "resolve_state_file", return_value=state_file), \
                 mock.patch.object(principal, "looks_idle", return_value=True), \
                 mock.patch.object(principal, "had_compact_since", return_value=False), \
                 mock.patch.object(principal, "notify_owner") as aviso, \
                 mock.patch.object(principal, "esperar_assentar_e_fechar"), \
                 mock.patch.object(principal, "inject_compact") as compact:
                self.assertEqual(principal.main(), 0)
                self.assertEqual(principal.main(), 0)
            compact.assert_not_called()
            aviso.assert_not_called()
            self.assertEqual(json.loads(state_file.read_text()), inicial)

    def test_modo_restart_com_tarefa_e_caminho_invalido_nao_avisa_nem_reinicia(self):
        from auto_compact import modo_restart
        with tempfile.TemporaryDirectory() as t:
            ws, transcript, amb = self._ambiente(t, "restart")
            state_file = ws / "estado.json"
            wm = ws / "working-memory.md"
            wm.write_bytes(b"# WM\n\n## Agora\n- x\n")
            antes = wm.read_bytes()
            with mock.patch.dict(os.environ, amb, clear=True), \
                 mock.patch.object(modo_restart, "build_carryover_block", return_value="<!-- bloco -->"), \
                 mock.patch.object(modo_restart, "resolve_channel_service", return_value="svc"), \
                 mock.patch.object(modo_restart, "looks_idle", return_value=True), \
                 mock.patch.object(modo_restart, "log") as lg, \
                 mock.patch.object(modo_restart, "notify_owner") as aviso, \
                 mock.patch.object(modo_restart, "restart_and_verify") as reinicio:
                rc = modo_restart.do_restart_compact(ws, "teste", "bunker", 900_000, 300_000, state_file, {}, False,
                                                     transcript=transcript, snap={"busy": True})
            self.assertEqual(rc, 0)
            self.assertIn("poderia virar comando de shell", _texto_do_log(lg))
            aviso.assert_not_called()
            reinicio.assert_not_called()
            self.assertFalse(state_file.exists())
            self.assertEqual(wm.read_bytes(), antes)


def _texto_do_log(lg):
    return " ".join(str(c.args[0]) for c in lg.call_args_list)


class RestartSoPublicaDepoisDeConferir(unittest.TestCase):
    """O bloco de carry-over e montado em memoria; a working-memory.md so muda se o restart vai mesmo acontecer."""
    WM = b"# WM\n\n## Agora\n- x\n"

    def _cenario(self, t, logs_dir):
        ws = Path(t)
        transcript = ws / "t.jsonl"
        transcript.write_text(json.dumps({"type": "assistant", "message": {"role": "assistant",
                              "content": [{"type": "tool_use", "id": "t1", "name": "Bash", "input": {}}],
                              "usage": {"input_tokens": 10, "cache_read_input_tokens": 900_000}}}) + "\n")
        wm = ws / "working-memory.md"
        wm.write_bytes(self.WM)
        amb = {k: v for k, v in os.environ.items() if not k.startswith("DGCLAW_")}
        amb.update({"DGCLAW_WORKSPACE": str(ws), "DGCLAW_SLUG": "teste", "DGCLAW_SESSION_DIR": str(ws),
                    "DGCLAW_COMPACT_MODE": "restart", "DGCLAW_LOGS_DIR": logs_dir,
                    "DGCLAW_RESUME_POKE_WAIT_S": "0"})
        return ws, transcript, wm, amb

    def _rodar(self, ws, transcript, amb, *, snap, idle_ok=True, idle_eff=0, bg=(), dry_run=False, ordem=None):
        from auto_compact import modo_restart
        ordem = ordem if ordem is not None else []
        real = modo_restart.write_carryover
        with mock.patch.dict(os.environ, amb, clear=True), \
             mock.patch.object(modo_restart, "build_carryover_block",
                               side_effect=lambda *a, **k: ordem.append("montar") or "<!-- bloco montado -->"), \
             mock.patch.object(modo_restart, "write_carryover",
                               side_effect=lambda *a, **k: ordem.append("publicar") or real(*a, **k)), \
             mock.patch.object(modo_restart, "resolve_channel_service", return_value="svc"), \
             mock.patch.object(modo_restart, "looks_idle", return_value=idle_ok), \
             mock.patch.object(modo_restart, "background_tasks", return_value=list(bg)), \
             mock.patch.object(modo_restart, "log") as lg, \
             mock.patch.object(modo_restart, "notify_owner", side_effect=lambda *a, **k: ordem.append("aviso")) as aviso, \
             mock.patch.object(modo_restart, "write_resume_poke",
                               side_effect=lambda *a, **k: ordem.append("poke") or "/tmp/poke_simples.txt"), \
             mock.patch.object(modo_restart, "send_resume_poke", return_value=0), \
             mock.patch.object(modo_restart, "restart_and_verify",
                               side_effect=lambda *a, **k: ordem.append("restart") or True) as reinicio:
            rc = modo_restart.do_restart_compact(ws, "teste", "bunker", 900_000, 300_000, ws / "estado.json", {},
                                                 dry_run, transcript=transcript, snap=snap, idle_eff=idle_eff)
        return rc, lg, aviso, reinicio, ordem

    def _desistiu(self, rc, wm, aviso, reinicio, ordem, lg, motivo):
        self.assertEqual(rc, 0)
        self.assertIn(motivo, _texto_do_log(lg))
        self.assertEqual(wm.read_bytes(), self.WM, "a working-memory.md tem de ficar byte a byte igual")
        aviso.assert_not_called()
        reinicio.assert_not_called()
        self.assertEqual(ordem, ["montar"])

    def test_turno_ocupado_com_logs_dir_com_espaco_desiste_sem_tocar_na_wm(self):
        with tempfile.TemporaryDirectory() as t:
            ws, transcript, wm, amb = self._cenario(t, t + "/$(x)")
            rc, lg, aviso, reinicio, ordem = self._rodar(ws, transcript, amb, snap={"busy": True})
            self._desistiu(rc, wm, aviso, reinicio, ordem, lg, "poderia virar comando de shell")

    def test_tarefa_em_segundo_plano_com_logs_dir_com_espaco_desiste_sem_tocar_na_wm(self):
        with tempfile.TemporaryDirectory() as t:
            ws, transcript, wm, amb = self._cenario(t, t + "/$(x)")
            # insegura: nao entra em `bg` (que desistiria por outro motivo), mas conta para o poke de retomada
            rc, lg, aviso, reinicio, ordem = self._rodar(
                ws, transcript, amb, snap={}, bg=[{"tipo": "Bash", "descricao": "render", "segura": False}])
            self._desistiu(rc, wm, aviso, reinicio, ordem, lg, "poderia virar comando de shell")

    def test_tarefa_em_segundo_plano_segura_no_nivel_normal_desiste_sem_tocar_na_wm(self):
        with tempfile.TemporaryDirectory() as t:
            ws, transcript, wm, amb = self._cenario(t, t + "/simples")
            rc, lg, aviso, reinicio, ordem = self._rodar(
                ws, transcript, amb, snap={}, bg=[{"tipo": "Bash", "descricao": "render", "segura": True}])
            self._desistiu(rc, wm, aviso, reinicio, ordem, lg, "surgiu tarefa em segundo plano")

    def test_voltou_a_trabalhar_desiste_sem_tocar_na_wm(self):
        with tempfile.TemporaryDirectory() as t:
            ws, transcript, wm, amb = self._cenario(t, t + "/simples")
            rc, lg, aviso, reinicio, ordem = self._rodar(ws, transcript, amb, snap={"busy": True},
                                                         idle_ok=False, idle_eff=60)
            self._desistiu(rc, wm, aviso, reinicio, ordem, lg, "ela voltou a trabalhar")

    def test_turno_que_comeca_durante_a_gravacao_da_wm_desiste_sem_reiniciar(self):
        from auto_compact import modo_restart
        with tempfile.TemporaryDirectory() as t:
            ws, transcript, wm, amb = self._cenario(t, t + "/simples")
            respostas = iter([True, False])  # ocioso na 1a conferencia, ocupado depois de gravar
            ordem = []
            with mock.patch.dict(os.environ, amb, clear=True), \
                 mock.patch.object(modo_restart, "build_carryover_block", return_value="<!-- bloco montado -->"), \
                 mock.patch.object(modo_restart, "resolve_channel_service", return_value="svc"), \
                 mock.patch.object(modo_restart, "looks_idle", side_effect=lambda *a, **k: next(respostas)), \
                 mock.patch.object(modo_restart, "background_tasks", return_value=[]), \
                 mock.patch.object(modo_restart, "log") as lg, \
                 mock.patch.object(modo_restart, "notify_owner") as aviso, \
                 mock.patch.object(modo_restart, "restart_and_verify") as reinicio:
                rc = modo_restart.do_restart_compact(ws, "teste", "bunker", 900_000, 300_000, ws / "estado.json", {},
                                                     False, transcript=transcript, snap={}, idle_eff=60)
            self.assertEqual(rc, 0)
            self.assertIn("enquanto eu gravava a working-memory", _texto_do_log(lg))
            aviso.assert_not_called()
            reinicio.assert_not_called()
            self.assertFalse((ws / "estado.json").exists())

    def test_logs_dir_com_espaco_e_acento_agora_publica_e_reinicia(self):
        with tempfile.TemporaryDirectory() as t:
            ws, transcript, wm, amb = self._cenario(t, t + "/pasta com espa\u00e7o")
            rc, lg, aviso, reinicio, ordem = self._rodar(ws, transcript, amb, snap={"busy": True})
            self.assertEqual(rc, 0)
            self.assertEqual(ordem[:5], ["montar", "publicar", "aviso", "poke", "restart"])
            reinicio.assert_called_once()

    def test_controle_positivo_publica_avisa_e_reinicia_na_ordem(self):
        with tempfile.TemporaryDirectory() as t:
            ws, transcript, wm, amb = self._cenario(t, t + "/simples")
            rc, lg, aviso, reinicio, ordem = self._rodar(ws, transcript, amb, snap={"busy": True})
            self.assertEqual(rc, 0)
            self.assertEqual(ordem[:5], ["montar", "publicar", "aviso", "poke", "restart"])
            reinicio.assert_called_once()
            self.assertIn("<!-- bloco montado -->", wm.read_text())
            self.assertTrue(wm.read_bytes().startswith(self.WM.rstrip()), "o conteudo que ja existia continua")
            self.assertTrue((ws / "estado.json").exists())

    def test_dry_run_monta_mas_nao_escreve(self):
        with tempfile.TemporaryDirectory() as t:
            ws, transcript, wm, amb = self._cenario(t, t + "/simples")
            rc, lg, aviso, reinicio, ordem = self._rodar(ws, transcript, amb, snap={"busy": True}, dry_run=True)
            self.assertEqual(rc, 0)
            self.assertEqual(wm.read_bytes(), self.WM)
            aviso.assert_not_called()
            self.assertFalse((ws / "estado.json").exists())

    def test_write_carryover_aceita_bloco_pronto_sem_montar_de_novo(self):
        from auto_compact import carryover
        with tempfile.TemporaryDirectory() as t, mock.patch.dict(os.environ, {}, clear=False):
            ws = Path(t)
            with mock.patch.object(carryover, "build_carryover_block") as monta, mock.patch.object(carryover, "log"):
                devolvido = carryover.write_carryover(ws, "bunker", 1000, 500, block="BLOCO PRONTO")
            monta.assert_not_called()
            self.assertEqual(devolvido, "BLOCO PRONTO")
            self.assertIn("BLOCO PRONTO", (ws / "working-memory.md").read_text())


if __name__ == "__main__":
    unittest.main()

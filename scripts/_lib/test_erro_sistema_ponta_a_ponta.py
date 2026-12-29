#!/usr/bin/env python3
"""Simulacao ponta a ponta do aviso "Erro do sistema": o scripts/watchdog.py DE VERDADE, em
subprocesso, contra o painel falso do test_reinicio.py (mundo bunker, sem sessao viva nem
systemd), com o scripts/notify-owner.sh REAL no caminho. O canal do dono e um
DGCLAW_NOTIFY_CMD que grava o stdin num arquivo, e e por esse arquivo que o teste confere o
que a pessoa leria.

Fluxo: transcript que termina na linha sintetica do limite semanal -> o aviso sai com o
texto exato -> a segunda rodada nao repete -> uma resposta normal entra no transcript -> a
terceira rodada manda "voltou a responder".

Rodar:  python3 scripts/_lib/test_erro_sistema_ponta_a_ponta.py
"""
import json
import subprocess
import sys
import unittest
from pathlib import Path

AQUI = Path(__file__).resolve().parent
sys.path.insert(0, str(AQUI))
import test_reinicio as tr  # noqa: E402  (so o painel falso e os montadores de registro)

PLUGIN = AQUI.parent.parent
LIMITE = "You've hit your weekly limit · resets Dec 5, 1pm (America/Sao_Paulo) · out of usage credits"
FIM = "@@FIM-DO-AVISO@@"


class TestErroSistemaPontaAPonta(tr.Base):
    runner = True

    def setUp(self):
        super().setUp()
        self.avisos = self.tmp / "avisos.txt"
        self.canal = self.tmp / "canal-do-dono.sh"
        self.canal.write_text(f'cat >> "{self.avisos}"\nprintf "\\n{FIM}\\n" >> "{self.avisos}"\n')
        self.transcript = self.painel.pasta() / f"{tr.SID_VELHA}.jsonl"

    def escrever(self, regs):
        self.transcript.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in regs))

    def watchdog(self):
        env = self.env(DGCLAW_SERVICE="dgclaw-teste-inexistente.service", DGCLAW_NAME="Agente Teste",
                       DGCLAW_NOTIFY_CMD=f'bash "{self.canal}"', TZ="BRT3")
        r = subprocess.run([sys.executable, str(PLUGIN / "scripts" / "watchdog.py")],
                           capture_output=True, text=True, env=env, timeout=180)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        return r

    def recebidos(self):
        if not self.avisos.exists():
            return []
        return [m.strip("\n") for m in self.avisos.read_text().split(FIM) if m.strip()]

    def test_limite_semanal_avisa_uma_vez_e_depois_avisa_que_voltou(self):
        base = [
            tr.dono("2026-10-01T10:00:00Z", "oi"),
            tr.resposta("2026-10-01T10:00:05Z", "oi, tudo certo"),
            tr.dono("2026-10-01T10:10:00Z", "faz o relatorio"),
            tr.reg("assistant", "2026-10-01T10:10:02Z", isApiErrorMessage=True, error="rate_limit",
                   message={"model": "<synthetic>", "role": "assistant",
                            "content": [{"type": "text", "text": LIMITE}]}),
        ]
        self.escrever(base)

        self.watchdog()
        esperado = ("⚠️ Erro do sistema · Agente Teste\n"
                    "O Claude devolveu uma resposta de sistema em vez de responder:\n\n"
                    f"\"{LIMITE}\"\n\n"
                    "O que fazer: esperar a renovação do limite (volta: Dec 5, 1pm (America/Sao_Paulo)) "
                    "ou trocar de conta ou de plano.\n"
                    "Desde 07h10.")
        self.assertEqual(self.recebidos(), [esperado])
        saude = json.loads((self.ws / ".dgclaw" / "logs" / "saude.json").read_text())
        self.assertEqual((saude["tipo"], saude["estado"]), ("limite", "inativo"))
        self.assertFalse(any(c[0] in ("POST", "DELETE") and c[1] != f"/api/agents/{tr.CARD}/input"
                             for c in self.painel.chamadas), "erro do sistema nunca reinicia")

        self.watchdog()
        self.assertEqual(len(self.recebidos()), 1, "segunda rodada, mesmo incidente: nao repete")

        self.escrever(base + [
            tr.dono("2026-10-01T11:00:00Z", "e agora?"),
            tr.resposta("2026-10-01T11:00:06Z", "pronto, segue o relatorio"),
        ])
        self.watchdog()
        self.assertEqual(self.recebidos()[1:], ["✅ Agente Teste voltou a responder."])

        self.watchdog()
        self.assertEqual(len(self.recebidos()), 2, "o voltou sai uma vez so")


if __name__ == "__main__":
    unittest.main(verbosity=1)

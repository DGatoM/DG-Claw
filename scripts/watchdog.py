#!/usr/bin/env python3
"""watchdog.py (DG Claw) — Vigia da SESSAO VIVA do agente (a sessao --channels que serve
o bot Telegram e onde os crons de vida injetam seus pokes).

A sessao alvo e a do DG Claw: o processo `claude --channels --name dgclaw-<slug>` (User=root),
subido pelo servico `dgclaw-<slug>.service` e reiniciavel por `systemctl restart dgclaw-<slug>.service`.

Duas coberturas, ambas com o MESMO cap anti-storm:

  1) LIVENESS — a sessao do canal esta MORTA? (reusa _lib/inject.is_session_alive, que checa
     o /dev/pts do processo claude --channels real; NAO reimplementamos a deteccao aqui).
       - service ENABLED (autostart, dono quer o bot 24/7) -> `systemctl restart` + notifica dono.
       - service DISABLED (dono desligou de proposito pra poupar) -> NAO reinicia: loga e sai 0.

  2) TURNO TRAVADO — aqui NAO existe `tmux capture-pane` (a sessao roda sob `script -qfec`, nao
     tmux), entao a heuristica e por mtime/ultima atividade do transcript .jsonl em
     DGCLAW_SESSION_DIR. Se a sessao esta VIVA mas o transcript nao recebe atividade ha mais de
     DGCLAW_STUCK_MIN (default 25) min E houve um POKE recente (a sessao deveria estar
     processando algo) -> consideramos o turno travado/deadlock -> restart (mesmo cap) + notifica.
     Sem o gate de "poke recente", uma sessao legitimamente ociosa (ninguem falou com ela ha
     horas) seria reiniciada a toa — por isso so reiniciamos travamento quando havia trabalho
     pendente em voo.

  3) A RESPOSTA (01/10/2026): o processo de pe nao prova que ele responde. A agente de referência ficou
     muda 56 min por um corte do filtro de seguranca da Anthropic, e dois agentes entregues
     ficaram uma semana mudos por login vencido, com este vigia dizendo "VIVA e saudavel"
     ~1.500 vezes. Agora cada rodada pergunta ao _lib/saude_sessao.py como foi o ULTIMO
     TURNO e age conforme o tipo:
       recusa / contexto -> MODO DE SEGURANCA automatico (_lib/reinicio.py): sessao nova sem
                            a conversa que travou. Uma vez por incidente, cooldown proprio de
                            DGCLAW_WATCHDOG_SEGURO_COOLDOWN_MIN (60), e dentro do mesmo cap
                            anti-storm dos restarts. NUNCA restart de systemd aqui: no runner
                            ele sobe `claude --resume` e o veneno volta junto.
       login / assinatura / limite / sobrecarga / erro_api -> o "ERRO DO SISTEMA": o Claude
                            devolveu uma resposta de sistema em vez de responder. NUNCA reinicia
                            (reiniciar nao resolve e zera o cache). Avisa o dono NA PRIMEIRA
                            rodada que ve o incidente (antes esperava 30 min), 1 vez por incidente
                            (chave tipo:sessionId:desde), com o texto literal do Claude e o que
                            fazer. Resfriamento: se o MESMO tipo foi avisado ha menos de
                            DGCLAW_ERRO_SISTEMA_RESFRIA_MIN (15) min, o incidente novo e marcado
                            como avisado sem mandar mensagem (a pessoa insiste e o erro se repete).
                            Quando o diagnostico volta a ativo e havia aviso entregue, manda "voltou
                            a responder" uma vez. Vale com auto-recovery=off (e so aviso). Aviso que
                            falhou e tentado de novo na rodada seguinte.
       sem_resposta      -> restart normal (o de sempre, com o mesmo cap).
     O diagnostico vai para <ws>/.dgclaw/logs/saude.json (o painel e o doctor leem) e para o
     ledger do Pulso com id `saude`.

  4) FILA PARADA (19/11/2026): mensagens esperando na fila do runner com o agente "working" (ou
     outro estado que nao e idle nem waiting_input) e o card sem mudar de estado ha mais de
     DGCLAW_FILA_PARADA_MIN (15) min. Um PreCompact recusado pelo CLI deixou um agente nesse estado por
     horas, com este vigia dizendo "VIVA e saudavel". NUNCA reinicia: avisa o dono uma vez por incidente
     (campo proprio do state, nao o saude_avisado) e grava saude.json com so_observou. Vale com
     auto-recovery=off. So no Claude, com o transcript medido e mudo (Codex ou sem medicao nao avisa). So no mundo bunker.

  5) VIDA DO RUNNER (a sessao principal que cai ou congela): o proprio runner reinicia sozinho, com
     limite e espera crescente (runner/src/sessao/vida.ts) e publica `vida` no card. Com situacao
     esperando/reiniciando/congelado este vigia NAO reinicia nesta rodada (dois reinicios em cima do mesmo
     PTY derrubariam a retomada), mas so por 10 minutos desde o `em` da vida: depois disso o runner pode estar travado e o
     vigia volta a agir. Com `desistiu` tambem nao reinicia, e avisa o dono UMA vez por incidente (campo proprio do state:
     vida_desistiu_avisada). O diagnostico que pede o modo seguro vence tudo isso. So no mundo bunker.
  6) FILA TRAVADA: o runner parou de entregar mensagens ao agente. Vale quando o card traz `filaTravada` ha mais de
     DGCLAW_FILA_TRAVADA_MIN (3) min ou, sem depender do runner, quando o agente esta "idle" com a mensagem mais antiga
     da fila e o card parados ha mais de DGCLAW_FILA_PARADA_MIN (15) min. Claude e Codex, so no mundo bunker. REINICIA
     (mesmo cap) e avisa que as mensagens estao guardadas. Com auto-recovery=off so avisa; com `podeReiniciar` falso
     espera a proxima rodada (um aviso por incidente nos dois casos). Grava saude.json com tipo `fila_travada` e, quando
     a fila anda, avisa uma vez que o agente voltou. Incidente em state["fila_travada"].

  ONDE O RESTART ACONTECE: no mundo bunker (card do Bunker ou runner proprio, que e o caso
  da jaula) o restart e por HTTP (_lib/reinicio.py: parar + /resume), e nao systemctl. O
  watchdog da jaula roda como usuario comum e cada `systemctl restart` falhava (119 vezes
  num agente ate 01/10), com o aviso caindo no vazio. Fora do bunker, `systemctl` com
  `sudo -n` quando nao e root. Restart que falha agora sai com rc 1 e grava `erro` no Pulso.

SEGURANCA ANTI-STORM (inegociavel): NUNCA um loop de restart. Backoff + cap de N restarts por
janela deslizante (default 3 / 60 min), persistido em <ws>/.dgclaw/logs/.watchdog-state.json
(mesmo nome que o doctor.sh checa).
Estourou o cap -> NAO reinicia: notifica o dono 1x (dedup) pedindo olho manual e sai 0.

Tudo parametrizado por env do contrato DG Claw. ZERO hardcode de persona/paths/dados pessoais.
Notificacao SEMPRE via scripts/notify-owner.sh (bot do dono, sem markdown).

Env:
  DGCLAW_WORKSPACE      (obrigatorio na pratica) raiz do workspace da persona.
  DGCLAW_SLUG           (opcional)  slug da persona. Default: basename(workspace) ou "agente".
                            Compoe o service alvo: dgclaw-<slug>.service.
  DGCLAW_CHANNEL_NAME   (opcional)  override do --name alvo (default: dgclaw-<slug>).
  DGCLAW_SERVICE        (opcional)  override do nome do service (default: dgclaw-<slug>.service).
  DGCLAW_SESSION_DIR    (opcional)  dir dos transcripts .jsonl (heuristica de travamento).
                            Default: ~/.claude/projects/<workspace com '/' -> '-'>.
  DGCLAW_LOGS_DIR       (opcional)  dir de logs/state. Default: <ws>/.dgclaw/logs.
  DGCLAW_STUCK_MIN      (opcional)  min sem atividade no transcript p/ considerar travado. Default 25.
  DGCLAW_AUTO_RECOVERY  (opcional)  on|off — opt-in do auto-recovery (default on). Com off,
                            o watchdog vira NO-OP de acao: so observa/loga e NUNCA reinicia o
                            servico sozinho (o dono desligou a auto-recuperacao de proposito).
  DGCLAW_WATCHDOG_MAX_RESTARTS (opcional) cap de restarts na janela. Default 3.
  DGCLAW_WATCHDOG_WINDOW_MIN   (opcional) janela do cap, em min. Default 60.
  DGCLAW_WATCHDOG_POKE_GRACE_MIN (opcional) "poke recente" = poke ha <= isso min. Default 30.
  DGCLAW_ERRO_SISTEMA_RESFRIA_MIN (opcional) minutos de resfriamento do aviso de erro do sistema
                            por tipo. Default 15.
  DGCLAW_NAME           (opcional)  nome do agente nos avisos (default: o slug).
  DGCLAW_FILA_PARADA_MIN (opcional) minutos da mensagem mais antiga da fila E do card sem mudar de
                            estado para contar como fila parada (so runner). Default 15.
  DGCLAW_FILA_TRAVADA_MIN (opcional) minutos de `filaTravada` no card do runner para reiniciar o agente. Default 3.
  DGCLAW_OWNER_TELEGRAM_ID / TELEGRAM_STATE_DIR  consumidos por notify-owner.sh.

Cron sugerido: */5 * * * *  (timer systemd a cada ~5min).
"""
import json
import os
import re
import subprocess
import sys
import time
import zoneinfo
from pathlib import Path
from datetime import datetime, timezone, timedelta

# Reusa a deteccao de vida da sessao do _lib (NAO reimplementar).
sys.path.insert(0, str(Path(__file__).resolve().parent / "_lib"))
import inject  # noqa: E402  (is_session_alive, channel_name)
import saude_sessao  # noqa: E402  (como foi o ultimo turno)
import reinicio  # noqa: E402  (restart normal e modo de seguranca, nos tres mundos)
from pulso_lib import pulso_write  # noqa: E402

# Falhas desta rodada. Qualquer uma faz o watchdog sair com rc 1: restart que falhou ou
# aviso que nao chegou NAO e "rodou bem" (antes saia 0 em tudo, e o Pulso ficava verde).
FALHAS = []


# ─── resolucao de env (contrato DG Claw) ─────────────────────────────────────

def env(name, default=""):
    return os.environ.get(name, default)


def resolve_workspace() -> Path:
    return Path(env("DGCLAW_WORKSPACE") or os.getcwd()).resolve()


def resolve_slug(workspace: Path) -> str:
    return env("DGCLAW_SLUG") or workspace.name or "agente"


def resolve_service(slug: str) -> str:
    return env("DGCLAW_SERVICE") or f"dgclaw-{slug}.service"


def resolve_session_dir(workspace: Path) -> Path:
    override = env("DGCLAW_SESSION_DIR")
    if override:
        return Path(override).resolve()
    encoded = str(workspace).replace("/", "-")
    return Path.home() / ".claude" / "projects" / encoded


def resolve_logs_dir(workspace: Path) -> Path:
    override = env("DGCLAW_LOGS_DIR") or env("DGCLAW_LOG_DIR")
    if override:
        return Path(override).resolve()
    return workspace / ".dgclaw" / "logs"


def env_int(name, default: int) -> int:
    try:
        return int(env(name) or default)
    except (TypeError, ValueError):
        return default


# ─── notificacao (SEMPRE via notify-owner.sh) ─────────────────────────────────

def notify_owner(msg: str) -> bool:
    """Avisa o dono. Devolve True SO se o notify-owner disse que entregou (rc 0). Aviso
    que nao chegou entra em FALHAS: o dono nao saber de nada e o defeito, nao um detalhe.
    A mensagem vai pelo STDIN (nunca no argv, que qualquer usuario le no `ps`) e o motivo
    da falha nunca leva o corpo dela."""
    no = Path(__file__).resolve().parent / "notify-owner.sh"
    if not no.exists():
        FALHAS.append(f"aviso ao dono NAO saiu: notify-owner.sh ausente em {no}")
        sys.stderr.write(f"[watchdog] {FALHAS[-1]}\n")
        return False
    try:
        r = subprocess.run(["bash", str(no)], input=msg, timeout=60, capture_output=True, text=True)
    except subprocess.TimeoutExpired:
        FALHAS.append("aviso ao dono NAO saiu: o notify-owner.sh passou de 60 s")
        sys.stderr.write(f"[watchdog] {FALHAS[-1]}\n")
        return False
    except Exception as e:
        FALHAS.append(f"aviso ao dono NAO saiu: o notify-owner.sh nao rodou ({type(e).__name__})")
        sys.stderr.write(f"[watchdog] {FALHAS[-1]}\n")
        return False
    if r.returncode != 0:
        # A saida do notify-owner.sh pode ecoar o corpo do aviso (texto do servidor): nada dela entra aqui.
        FALHAS.append(f"aviso ao dono NAO saiu (notify-owner rc {r.returncode}): o notify-owner.sh nao entregou; "
                      f"a saida dele nao e registrada")
        sys.stderr.write(f"[watchdog] {FALHAS[-1]}\n")
        return False
    return True


# ─── estado anti-storm ────────────────────────────────────────────────────────

def load_state(state_path: Path) -> dict:
    try:
        state = json.loads(state_path.read_text())
    except Exception:
        return {}
    return state if isinstance(state, dict) else {}


def save_state(state_path: Path, state: dict) -> None:
    try:
        state_path.parent.mkdir(parents=True, exist_ok=True)
        # escrita atomica: tmp+replace. Um state corrompido zeraria o historico de restarts
        # (load_state -> {}) e derrubaria o cap anti-storm — entao nunca deixamos meio-escrito.
        tmp = state_path.with_suffix(state_path.suffix + ".tmp")
        tmp.write_text(json.dumps(state, indent=2))
        tmp.replace(state_path)
    except Exception as e:
        sys.stderr.write(f"[watchdog] falha ao salvar state: {e}\n")


def recent_restarts(state: dict, now: datetime, window_min: int) -> list:
    """Timestamps (ISO) de restarts dentro da janela deslizante. Poda os antigos.

    `now`/`cutoff` sao tz-aware (UTC). Um timestamp NAIVE no state (gravado por uma versao
    antiga ou outro caminho) faria `fromisoformat(ts) >= cutoff` levantar TypeError, que era
    engolido pelo except -> o restart SUMIA da contagem e o cap anti-storm afrouxava. Por isso
    normalizamos pra aware-UTC (assume UTC quando naive) antes de comparar."""
    cutoff = now - timedelta(minutes=window_min)
    kept = []
    for ts in state.get("restarts", []):
        try:
            dt = datetime.fromisoformat(ts)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            if dt >= cutoff:
                kept.append(ts)
        except Exception:
            continue
    return kept


# ─── service state ────────────────────────────────────────────────────────────

def service_is_enabled(service: str) -> bool:
    """True se o service esta habilitado p/ autostart (dono quer o bot 24/7).
    `systemctl is-enabled` retorna rc 0 quando enabled; qualquer outra coisa (disabled,
    static, masked, not-found) tratamos como NAO-autostart -> watchdog nao reinicia."""
    r = subprocess.run(["systemctl", "is-enabled", service],
                       capture_output=True, text=True)
    return r.returncode == 0 and r.stdout.strip() == "enabled"


def do_restart(service: str, revisao=None, se_fila_travada=None):
    """Restart NORMAL (a mesma conversa onde isso existe). Devolve (ok, motivo, sem_efeito): sem_efeito quando o runner recusou a revisao
    velha (ou o destino nao foi confirmado, ou a fila ja nao esta travada) e nada foi parado.
    Mundo bunker: por HTTP, pelo _lib/reinicio.py (parar + /resume); nada de systemctl,
    que na jaula nem tem permissao. Fora dele: systemctl, com sudo -n se nao for root."""
    if se_fila_travada is not None and inject.resolve_mode() != "bunker":
        return False, "o agente ja nao esta no runner", True  # sem o runner nao ha quem confira a trava
    if inject.resolve_mode() == "bunker":
        r = reinicio.reiniciar_normal("watchdog: sessao caida ou travada", origem="watchdog", revisao=revisao,
                                      se_fila_travada=se_fila_travada)
        return bool(r.get("ok")), r.get("motivo") or "", bool(r.get("semEfeito") or r.get("mudou"))  # ok com motivo: sem confirmar a volta
    ok, erro = reinicio._systemctl("restart", service)
    return ok, erro, False


# ─── heuristica de turno travado (sem tmux capture-pane) ──────────────────────

def latest_transcript_mtime(session_dir: Path):
    """mtime (epoch float) do .jsonl mais recente do dir de transcripts da sessao, ou None.
    Substitui o `capture-pane` (que nao existe aqui) como sinal de 'a sessao esta viva e
    processando': enquanto ha turno em andamento, o transcript recebe writes."""
    try:
        jsonls = list(session_dir.glob("*.jsonl"))
    except Exception:
        return None
    if not jsonls:
        return None
    try:
        return max(p.stat().st_mtime for p in jsonls)
    except Exception:
        return None


def latest_poke_mtime(slug: str) -> float | None:
    """mtime do poke file mais recente DESTE agente em /tmp (dgclaw-poke-<slug>-*). Os crons
    (heartbeat/reflection/auditoria) escrevem esses arquivos antes de injetar. Um poke recente =
    havia trabalho em voo, entao silencio prolongado do transcript = turno travado (e nao
    ociosidade legitima). Usamos mtime do arquivo, nao o conteudo (zero dado pessoal lido).

    ESCOPADO POR SLUG: num host multi-agente, o poke de OUTRO agente nao pode contar como
    "trabalho em voo" deste — senao o watchdog de A enxerga o poke de B e reinicia A por engano.
    O contrato de nome dos pokes (inject.sh) e dgclaw-poke-<slug>-<tag>-<stamp>.txt."""
    if not slug:
        return None
    try:
        pokes = list(Path("/tmp").glob(f"dgclaw-poke-{slug}-*"))
    except Exception:
        return None
    if not pokes:
        return None
    try:
        return max(p.stat().st_mtime for p in pokes)
    except Exception:
        return None


# ─── auto-recovery OFF: so observa, nunca reinicia (dedup por episodio) ────────

def observe_only(service, reason, state, state_path) -> str:
    """DGCLAW_AUTO_RECOVERY=off: o dono desligou a auto-recuperacao de proposito. NAO
    reiniciamos — so logamos e avisamos o dono UMA vez por episodio (dedup via flag
    'warned_off'), igual ao watchdog.sh aposentado. A flag e rearmada quando a sessao volta."""
    if not state.get("warned_off"):
        notify_owner(
            f"⚠️ Watchdog DG Claw: a sessao viva {reason}, mas o auto-recovery esta DESLIGADO "
            f"(DGCLAW_AUTO_RECOVERY=off), entao NAO vou reiniciar sozinho. Reinicie pelo botao "
            f"Reiniciar do painel (ou rode /dgclaw:doctor --fix)."
        )
        state["warned_off"] = True
        save_state(state_path, state)
    return f"auto-recovery=off — so observei ({reason}), sem restart"


# ─── acao de restart com cap ──────────────────────────────────────────────────

def attempt_restart(service, reason, state, state_path, now, max_restarts, window_min, exigir_morta=False, card_diag=None,
                    fim_do_aviso="Se voce mandou msg e nao respondeu, reenvia.", ao_avisar=None,
                    se_fila_travada=None) -> str:
    """Aplica o cap anti-storm e, se houver folga, reinicia. Retorna o veredito (string p/ log).
    NUNCA loopa: estourou o cap -> notifica 1x (dedup) e sai sem reiniciar.
    Antes de tudo relê o card: se o runner assumiu a sessao (ou ela foi parada a pedido) desde a primeira consulta, nao reinicia.
    `fim_do_aviso` fecha o aviso de reinicio; `ao_avisar(entregue)` recebe se o aviso chegou."""
    recusa = _releitura_final(exigir_morta, card_diag)
    if recusa:
        return recusa

    def avisar(msg):
        entregue = notify_owner(msg)
        if ao_avisar:
            ao_avisar(entregue)

    recents = recent_restarts(state, now, window_min)
    state["restarts"] = recents  # state ja podado

    if len(recents) >= max_restarts:
        # Cap estourado: NAO reinicia. Notifica o dono 1x por estouro (dedup por flag).
        if not state.get("storm_notified"):
            avisar(
                f"🚨 Watchdog DG Claw: a sessao viva caiu/travou de novo, mas ja reiniciei "
                f"{len(recents)}x na ultima ~{window_min}min (cap atingido). NAO vou ficar "
                f"reiniciando em loop. Precisa de olho manual (servico: {service})."
            )
            state["storm_notified"] = True
            save_state(state_path, state)
        return f"cap atingido ({len(recents)}/{max_restarts} em {window_min}min) — NAO reiniciei"

    revisao = card_diag.get("revisao") if isinstance(card_diag, dict) else None
    ok, erro, sem_efeito = (do_restart(service, revisao) if se_fila_travada is None
                            else do_restart(service, revisao, se_fila_travada))
    if sem_efeito:
        # O runner recusou por o estado ter mudado (ou o destino nao foi confirmado): nenhum terminal foi parado, entao nao conta na
        # cota de reinicios, nao gera alerta e a rodada termina. O proximo ciclo olha de novo.
        save_state(state_path, state)
        return f"NAO reiniciei: {erro}" if se_fila_travada is not None else f"nao reiniciei ({reason}): {erro}"
    state.setdefault("restarts", []).append(now.isoformat())
    state["storm_notified"] = False  # tem folga de novo -> rearma o aviso de storm
    save_state(state_path, state)

    if ok:
        avisar(
            f"🔧 Watchdog DG Claw: a sessao viva {reason} — reiniciei {service} "
            f"automaticamente ({len(state['restarts'])}/{max_restarts} na janela de {window_min}min). "
            f"{fim_do_aviso}{' Ainda nao confirmei que ele voltou: confiro na proxima rodada.' if erro else ''}"
        )
        return f"reiniciei ({reason}) — {len(state['restarts'])}/{max_restarts}"
    FALHAS.append(f"restart FALHOU ({reason}): {erro}")
    avisar(
        f"🚨 Watchdog DG Claw: a sessao viva {reason} e o reinicio automatico FALHOU "
        f"({erro[:160]}). Precisa de olho manual."
    )
    return f"restart FALHOU ({reason}): {erro}"


# ─── a RESPOSTA: como foi o ultimo turno (saude_sessao) ──────────────────────

def ultimo_turno_epoch(slug: str):
    """Epoch do ultimo turno REAL (user/assistant) da sessao viva, ou None.

    Substitui o mtime do diretorio como sinal de atividade (vistoria P1-1): o Claude
    anexa ao .jsonl linhas que nao sao turno (bridge-session, frame-link, fila), e um
    agente mudo havia uma semana aparecia "idle=3min"."""
    caminho = inject.live_transcript(slug)
    if not caminho:
        return None
    try:
        regs, _ = saude_sessao.ler_cauda(caminho, 200 * 1024)
    except OSError as e:
        sys.stderr.write(f"[watchdog] nao consegui ler {caminho}: {e}\n")
        return None
    for o in reversed(regs):
        if o.get("type") in ("user", "assistant"):
            dt = saude_sessao._ts(o)
            if dt:
                return dt.timestamp()
    return None


def gravar_saude(logs_dir: Path, diag: dict, acao: str, now) -> None:
    """<ws>/.dgclaw/logs/saude.json: o ultimo diagnostico, com o que o watchdog fez.
    O painel e o doctor leem daqui tambem. Escrita atomica (tmp + replace)."""
    try:
        logs_dir.mkdir(parents=True, exist_ok=True)
        tmp = logs_dir / "saude.json.tmp"
        tmp.write_text(json.dumps(dict(diag, watchdogEm=now.isoformat(), acaoDoWatchdog=acao),
                                  ensure_ascii=False, indent=2))
        tmp.replace(logs_dir / "saude.json")
    except OSError as e:
        FALHAS.append(f"nao consegui gravar saude.json em {logs_dir}: {e}")


# Listas fechadas: o card do runner traz texto livre (statusReason leva ate nome de ferramenta), e isso nunca
# pode ir para aviso ao dono, saude.json nem Pulso. So estas frases saem.
_STATUS_FRASES = {"spawning": "iniciando", "working": "trabalhando", "waiting_input": "esperando voce",
                  "idle": "parado", "completed": "concluido", "errored": "com erro",
                  "stopped": "desligado", "resumable": "retomavel"}
_MOTIVO_PREFIXOS = (("hook:PreCompact", "compactando a conversa"),
                    ("hook:PreToolUse", "usando uma ferramenta"),
                    ("hook:UserPromptSubmit", "processando uma mensagem"),
                    ("transcript:", "conferindo o transcript"))


def _frase_status(status) -> str:
    return _STATUS_FRASES.get(status, "em outro estado") if isinstance(status, str) else "em outro estado"


def _frase_motivo(motivo) -> str:
    if isinstance(motivo, str):
        for prefixo, frase in _MOTIVO_PREFIXOS:
            if motivo.startswith(prefixo):
                return frase
    return "em andamento"


def fila_parada(card, now_ms: float, limite_min: int):
    """O card do runner esta com a fila presa? Devolve {n, idade_min, status, motivo, mais_antigo_em} ou None.

    Presa = tem item na fila E o agente nao esta idle (vai soltar sozinho) nem waiting_input (quem
    espera ali e a pessoa) E a mensagem mais antiga espera ha mais de `limite_min` E o card nao muda de
    estado (updatedAt, epoch ms) E sem evento do agente (ultimoEventoEm, epoch ms; um PreToolUse repetido nao
    muda o updatedAt) ha mais de `limite_min`. So olha o card; a confirmacao pelo transcript
    (uma ferramenta longa nao muda o card, mas o turno vivo escreve nele) e de quem chama. Sem `em`
    legivel nao afirma nada."""
    if not card:
        return None
    try:
        total = int(card.get("naFilaTotal") or 0)
    except (TypeError, ValueError):
        return None
    status = card.get("status")
    if total <= 0 or status in ("idle", "waiting_input"):
        return None
    ems = [i.get("em") for i in (card.get("naFila") or []) if isinstance(i, dict)
           and isinstance(i.get("em"), (int, float))]
    atualizado = card.get("updatedAt")
    if not ems or not isinstance(atualizado, (int, float)):
        return None
    idade_fila = (now_ms - min(ems)) / 60000.0
    evento = card.get("ultimoEventoEm")
    if isinstance(evento, (int, float)) and not isinstance(evento, bool):
        atualizado = max(atualizado, evento)
    parado_ha = (now_ms - atualizado) / 60000.0
    if idade_fila <= limite_min or parado_ha <= limite_min:
        return None
    return {"n": total, "idade_min": int(idade_fila), "status": _frase_status(status),
            "motivo": _frase_motivo(card.get("statusReason")), "mais_antigo_em": min(ems)}


def cuidar_da_fila_parada(card, diag, ctx, transcript_epoch=None):
    """Fila presa no runner: NUNCA reinicia, so avisa o dono uma vez por incidente e grava saude.json com
    `so_observou`. Reiniciar um agente que pode estar no meio de um turno vivo custa mais que o aviso, e
    no Codex o watchdog nem mede o transcript. So vale com o Claude medido e o transcript mudo ha mais de
    DGCLAW_FILA_PARADA_MIN; Codex ou sem medicao nao avisa.

    A deduplicacao usa o campo proprio state["fila_parada_avisada"] (o `em` do item mais antigo), e nao
    saude_avisado, que a rodada limpa sempre que o diagnostico geral esta ativo. O campo sai quando a fila
    destrava. Devolve (tratado, veredito, diag_para_a_saude)."""
    now_ms = time.time() * 1000
    limite = env_int("DGCLAW_FILA_PARADA_MIN", 15)
    state, state_path = ctx["state"], ctx["state_path"]
    f = fila_parada(card, now_ms, limite)
    if not f:
        if card and state.pop("fila_parada_avisada", None) is not None:
            save_state(state_path, state)
        return False, "", diag
    # So com o transcript do Claude medido: no Codex (rollout nao lido aqui) ou sem medicao, um turno que
    # so escreve texto nao renova o card e o aviso sairia com o agente trabalhando. O travamento do
    # PreCompact e so do Claude.
    if card.get("codexHome") or transcript_epoch is None:
        return False, "", diag
    if (now_ms / 1000.0 - transcript_epoch) / 60.0 <= limite:
        return False, "", diag  # o transcript ainda anda: ferramenta longa, nao fila presa
    resumo = (f"{f['n']} mensagem(ns) esperando ha {f['idade_min']} min com o agente "
              f"{f['status']} ({f['motivo']})")
    diag = dict(diag, estado="atencao", tipo="fila_parada", so_observou=True,
                frase=f"A fila esta parada: {resumo}.")
    incidente = int(f["mais_antigo_em"])
    if state.get("fila_parada_avisada") == incidente:
        return True, "fila parada, so observei (dono ja avisado)", diag
    if notify_owner(f"⚠️ Watchdog DG Claw: {resumo}. Nao reiniciei o agente por conta propria. "
                    f"Se ele nao estiver respondendo, da para reiniciar pelo botao Reiniciar do painel."):
        state["fila_parada_avisada"] = incidente
        save_state(state_path, state)
        return True, "fila parada, so observei e avisei o dono", diag
    return True, "fila parada, so observei (aviso NAO saiu, tento de novo na proxima rodada)", diag


# Lista fechada: o card do runner e texto de fora, e a causa so entra no aviso por aqui.
_VIDA_CAUSAS = {"caiu": "caiu", "congelado": "congelou", "nao_abriu": "nao abriu"}
_VIDA_CUIDANDO = ("esperando", "reiniciando", "congelado")
# Quanto tempo o vigia deixa o runner cuidar sozinho (a partir do `em` da vida publicada). Depois disso o runner pode estar travado
# no meio da retomada, e o vigia volta a agir.
_VIDA_PRAZO_MS = 10 * 60 * 1000


def _pede_modo_seguro(diag):
    """O diagnostico externo pede a quarentena da conversa (modo de seguranca)? Esse pedido vence a retomada do runner."""
    if not isinstance(diag, dict):
        return False
    tipo = diag.get("tipo")
    return (tipo in ("recusa", "contexto") and diag.get("estado") == "inativo") or \
           (tipo == "sessao_caida" and diag.get("recomendacao") == "modo_seguro")


def _vida_vencida(vida):
    """O runner esta ha mais de 10 minutos na mesma situacao de cuidado (`em`)? Sem `em` valido, nao se sabe: vale como vencida."""
    try:
        return time.time() * 1000 - int(vida.get("em")) > _VIDA_PRAZO_MS
    except (TypeError, ValueError):
        return True


def _runner_cuida_da_vida(card):
    """True quando o runner e novo (publica o campo `vida`, a chave existe mesmo com null) E cuida da situacao: a vida esta
    publicada (esperando, reiniciando, congelado, desistiu) ou a sessao esta parada/resumable (queda ou parada pedida, que o
    runner respeita). Um `errored` com vida null (preparo-falhou e afins) o runner nao reinicia: ai vale o comportamento antigo."""
    if not isinstance(card, dict) or "vida" not in card:
        return False
    vida = card.get("vida")
    if isinstance(vida, dict) and vida.get("situacao") in _VIDA_CUIDANDO and _vida_vencida(vida):
        return False
    return vida is not None or card.get("status") in ("resumable", "stopped")


def _vida_em_andamento(card):
    vida = card.get("vida") if isinstance(card, dict) else None
    return isinstance(vida, dict) and vida.get("situacao") in _VIDA_CUIDANDO and not _vida_vencida(vida)


def cuidar_da_vida(card, ctx, pede_seguro=False):
    """O runner cuida da propria sessao (queda, congelamento): devolve (tratado, veredito).

    esperando/reiniciando/congelado: o runner esta reiniciando sozinho, nao reiniciamos nesta rodada.
    desistiu: nao reiniciamos (o runner ja esgotou as tentativas, ou o auto-recovery esta desligado) e
    avisamos o dono uma vez por incidente. O incidente e o `em` da vida publicada; o campo
    vida_desistiu_avisada so e gravado se o aviso CHEGOU, e sai quando a vida deixa de ser `desistiu`."""
    state, state_path = ctx["state"], ctx["state_path"]
    vida = card.get("vida") if isinstance(card, dict) else None
    situacao = vida.get("situacao") if isinstance(vida, dict) else None
    if pede_seguro:
        # O diagnostico que pede a quarentena vence: o runner nao retoma uma conversa que o diagnostico mandou isolar.
        return False, ""
    if situacao in _VIDA_CUIDANDO and _vida_vencida(vida):
        # Mais de 10 minutos em esperando/reiniciando/congelado: o runner pode estar travado, o vigia volta a agir.
        return False, ""
    if situacao in _VIDA_CUIDANDO:
        return True, f"o runner esta cuidando da sessao ({situacao}), nao reiniciei"
    if situacao != "desistiu":
        if card and state.pop("vida_desistiu_avisada", None) is not None:
            save_state(state_path, state)
        return False, ""
    try:
        incidente = int(vida.get("em") or 0)
    except (TypeError, ValueError):
        incidente = 0
    if state.get("vida_desistiu_avisada") == incidente:
        return True, "o runner desistiu de reiniciar a sessao, so observei (dono ja avisado)"
    causa = _VIDA_CAUSAS.get(vida.get("causa"), "parou")
    try:
        tentativas = int(vida.get("tentativas") or 0)
    except (TypeError, ValueError):
        tentativas = 0
    # O runner publica o motivo da desistencia (lista fechada). Runner antigo nao publica: ai vale a contagem de tentativas.
    motivo = vida.get("motivo") if vida.get("motivo") in ("desligado", "limite", "sem_gravar", "sem_progresso") else None
    if motivo is None:
        motivo = "desligado" if tentativas == 0 else "limite"
    if motivo == "desligado":
        resumo = (f"a sessao do agente {causa} e o auto-recovery esta desligado "
                  f"(DGCLAW_AUTO_RECOVERY=off), entao o runner nao reiniciou")
    elif motivo == "sem_progresso":
        resumo = (f"a sessao do agente {causa} e o runner ja reiniciou {tentativas} vezes seguidas sem que nenhum trabalho "
                  f"terminasse entre uma e outra, entao parou de tentar sozinho")
    elif motivo == "sem_gravar":
        resumo = (f"a sessao do agente {causa} e o runner nao conseguiu gravar o proprio estado "
                  f"(falta de espaco em disco ou de permissao na pasta de estado), entao nao reiniciou")
    else:
        resumo = f"a sessao do agente {causa} e o runner desistiu depois de {tentativas} tentativas de reiniciar"
    if notify_owner(f"⚠️ Watchdog DG Claw: {resumo}. Nao reiniciei por conta propria. "
                    f"Para voltar, use o botao Reiniciar do painel."):
        state["vida_desistiu_avisada"] = incidente
        save_state(state_path, state)
        return True, "o runner desistiu de reiniciar a sessao, so observei e avisei o dono"
    return True, "o runner desistiu de reiniciar a sessao, so observei (aviso NAO saiu, tento de novo na proxima rodada)"


# ─── fila travada: o runner parou de entregar mensagens ───────────────────────

_STATUS_FORA_DO_AR = ("spawning", "stopped", "errored", "completed", "resumable")


def _epoch_ms(valor):
    """Numero utilizavel como epoch em ms, ou None. A comparacao recusa NaN, infinito e inteiro gigante."""
    ok = isinstance(valor, (int, float)) and not isinstance(valor, bool) and 0 < valor < 1e14
    return valor if ok else None


def _ems_da_fila(card) -> list:
    fila = card.get("naFila")
    if not isinstance(fila, list):
        return []
    return [em for em in (_epoch_ms(i.get("em")) for i in fila if isinstance(i, dict)) if em is not None]


def _duracao(minutos) -> str:
    h, m = divmod(max(0, int(minutos)), 60)
    if not h:
        return f"{m} min"
    return f"{h} h {m} min" if m else f"{h} h"


def fila_travada(card, now_ms: float):
    """O card mostra mensagens que nao estao sendo entregues? Devolve {n, desde, mais_antigo_em, fila_em,
    pode_reiniciar} (epoch ms) ou None. Dois sinais: o `filaTravada` do runner e, como rede independente dele,
    o agente "idle" com a fila e o card parados. So o runner sabe se ha subagente trabalhando, entao sem um
    `podeReiniciar` verdadeiro dele o watchdog avisa e nao reinicia."""
    if not isinstance(card, dict):
        return None
    ft = card.get("filaTravada")
    ft = ft if isinstance(ft, dict) else {}
    ems = _ems_da_fila(card)
    fila_em = min(ems) if ems else None
    desde = _epoch_ms(ft.get("desde"))
    # So o agente ocioso esta travado: um turno que comecou depois da marca nao pode ser interrompido.
    if card.get("status") != "idle":
        return None
    travada = desde is not None and (now_ms - desde) / 60000.0 > env_int("DGCLAW_FILA_TRAVADA_MIN", 3)
    if not travada:
        atualizado = _epoch_ms(card.get("updatedAt"))
        if fila_em is None or atualizado is None:
            return None
        atualizado = max(atualizado, _epoch_ms(card.get("ultimoEventoEm")) or 0)
        limite = env_int("DGCLAW_FILA_PARADA_MIN", 15)
        if (now_ms - fila_em) / 60000.0 <= limite or (now_ms - atualizado) / 60000.0 <= limite:
            return None
    antigos = [v for v in (_epoch_ms(ft.get("maisAntigoEm")), fila_em) if v is not None]
    mais_antigo = min(antigos) if antigos else desde
    n = next((v for v in (ft.get("total"), card.get("naFilaTotal"))
              if isinstance(v, int) and not isinstance(v, bool) and 0 < v < 10 ** 6), max(1, len(ems)))
    return {"n": n, "desde": desde if travada else mais_antigo, "mais_antigo_em": mais_antigo,
            "fila_em": fila_em, "pode_reiniciar": ft.get("podeReiniciar") is True}


def _fila_andou(card, incidente) -> bool:
    """A fila que esperava andou: vazia, ou com outro item na frente. Com `filaTravada` presente, nunca."""
    if card.get("filaTravada") is not None:
        return False
    total = card.get("naFilaTotal")
    if total == 0 and not isinstance(total, bool):
        return True
    ems = _ems_da_fila(card)
    antes = incidente.get("fila_em")
    return bool(ems) and antes is not None and min(ems) != antes


def cuidar_da_fila_travada(card, diag, ctx):
    """Fila travada: reinicia (dentro do cap) e, quando a fila anda, avisa que voltou. Nenhum aviso leva texto de
    mensagem nem conteudo de tela. Devolve (tratado, veredito, diag_para_a_saude)."""
    state, state_path, now = ctx["state"], ctx["state_path"], ctx["now"]
    now_ms = time.time() * 1000
    nome = env("DGCLAW_NAME") or ctx["slug"]
    incidente = state.get("fila_travada")
    incidente = incidente if isinstance(incidente, dict) else None
    t = fila_travada(card, now_ms)

    if not t:
        vivo = ctx["alive"] and isinstance(card, dict) and card.get("status") not in _STATUS_FORA_DO_AR
        if incidente is None or not vivo or not _fila_andou(card, incidente):
            return False, "", diag
        parado = (now_ms - (_epoch_ms(incidente.get("desde")) or now_ms)) / 60000.0
        if not incidente.get("entregue") or notify_owner(
                f"✅ {nome} voltou a receber as mensagens. Ficou parado por cerca de {_duracao(parado)}."):
            state.pop("fila_travada", None)
            save_state(state_path, state)
        return False, "", diag

    if incidente is None:
        incidente = {"desde": t["desde"]}
        state["fila_travada"] = incidente
    incidente["fila_em"] = t["fila_em"]
    save_state(state_path, state)

    espera = _duracao((now_ms - t["mais_antigo_em"]) / 60000.0)
    quantas = f"{t['n']} mensagem esperando" if t["n"] == 1 else f"{t['n']} mensagens esperando"
    resumo = f"{quantas}, a mais antiga há {espera}"
    diag = dict(diag, estado="inativo", tipo="fila_travada", recomendacao="reiniciar", trecho=None,
                desde=datetime.fromtimestamp(t["desde"] / 1000.0, timezone.utc).isoformat(),
                frase=f"O agente parou de receber mensagens: {resumo}.")

    def avisado(entregue):
        if entregue:
            incidente["entregue"] = True
            save_state(state_path, state)

    def avisar_uma_vez(chave, porque):
        if incidente.get(chave):
            return "dono ja avisado"
        if not notify_owner(f"⚠️ {nome} parou de receber mensagens: {resumo}. {porque} "
                            f"As mensagens estão guardadas."):
            return "aviso NAO saiu, tento de novo na proxima rodada"
        incidente[chave] = True
        avisado(True)
        return "avisei o dono"

    if ctx["auto_recovery"] == "off":
        r = avisar_uma_vez("avisado_off", "O reinício automático está desligado, então não reiniciei: "
                                          "use o botão Reiniciar do painel.")
        return True, f"fila travada, auto-recovery=off, so observei ({r})", diag
    if not t["pode_reiniciar"]:
        r = avisar_uma_vez("avisado_espera", "Não reiniciei sozinho porque pode haver uma tarefa em andamento ou um texto começado "
                                             "no terminal. Se não houver, use o botão Reiniciar do painel.")
        return True, f"fila travada, reinicio adiado ({r})", diag
    veredito = attempt_restart(
        ctx["service"], f"parou de receber mensagens ({resumo})", state, state_path, now, ctx["max_restarts"],
        ctx["window_min"], ao_avisar=avisado,
        fim_do_aviso="As mensagens que esperavam estão guardadas e são entregues sozinhas, na ordem, sem reenviar.",
        se_fila_travada=t["desde"], card_diag=card)
    if veredito.startswith("NAO reiniciei"):
        incidente["recusas"] = incidente.get("recusas", 0) + 1
        save_state(state_path, state)
        if incidente["recusas"] >= 2:
            r = avisar_uma_vez("avisado_recusa", "Tentei reiniciar e não foi possível agora. Se continuar, use o botão "
                                                 "Reiniciar do painel.")
            veredito += f" ({r})"
    return True, f"fila travada: {veredito}", diag


# ─── o aviso "Erro do sistema" ────────────────────────────────────────────────
# O Claude devolveu uma resposta de SISTEMA (login vencido, limite, 5xx, assinatura pendente)
# em vez de responder. Reiniciar nunca resolve; o que falta e o dono saber na hora.

TIPOS_ERRO_SISTEMA = ("login", "limite", "sobrecarga", "erro_api", "assinatura")

# O texto do Claude vem do servidor e nao e de confianca: o aviso NUNCA repassa texto livre. Ele e reconstruido
# de moldes conhecidos, com so os pedacos que casam uma regex fechada. Fora dos moldes, so a categoria.
_MESES = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec"
_H12, _H24, _MIN = r"(?:1[0-2]|0?[1-9])", r"(?:[01]?\d|2[0-3])", r"[0-5]\d"
_DATA = rf"(?:(?:{_MESES}) \d{{1,2}}, )"
_RE_CORPO_VOLTA = (
    re.compile(rf"{_DATA}?{_H12}(?::{_MIN})?\s*(?:am|pm)"),
    re.compile(rf"{_DATA}?{_H24}:{_MIN}"),  # 24 h, com data opcional: "resets at 15:00", "resets Dec 5, 15:00"
)
_DIAS_DO_MES = {m: d for m, d in zip(_MESES.split("|"), (31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31))}
_RE_LIMITE_TIPO = re.compile(r"You['\u2019]ve hit your (weekly|5-hour|session) limit")
_RE_CODIGO_API = re.compile(r"API Error: (\d{3})\b")
_NOMES_HTTP = (
    (re.compile(r"\bOverloaded\b", re.I), "Overloaded"),
    (re.compile(r"\bInternal server error\b", re.I), "Internal server error"),
    (re.compile(r"\bBad gateway\b", re.I), "Bad gateway"),
    (re.compile(r"\bService unavailable\b", re.I), "Service unavailable"),
    (re.compile(r"\bGateway timeout\b", re.I), "Gateway timeout"),
)
_CATEGORIA_PT = {"login": "login da conta", "limite": "limite de uso", "sobrecarga": "sobrecarga da API",
                 "erro_api": "erro de API", "assinatura": "pagamento da assinatura"}


def _fuso_conhecido(fuso) -> bool:
    return fuso == "UTC" or fuso in zoneinfo.available_timezones()


def volta_validada(trecho):
    """O horario de volta do limite, extraido UMA vez do texto original e ja formatado: so entra o que casa um
    formato fechado de horario, e o fuso so fica se for um fuso real (zoneinfo) ou UTC; senao sai sem ele."""
    iso, literal = saude_sessao.extrair_volta(trecho)
    if iso is not None:
        return literal  # o formato "dd/mm as HH:MM" so nasce do epoch validado do molde antigo, nunca do texto
    m = re.fullmatch(r"(.*?)(?: \(([^()]*)\))?", literal or "", re.S)
    if not m or not any(rx.fullmatch(m.group(1)) for rx in _RE_CORPO_VOLTA):
        return None
    data = re.match(rf"({_MESES}) (\d{{1,2}}),", m.group(1))
    if data and not 1 <= int(data.group(2)) <= _DIAS_DO_MES[data.group(1)]:
        return None  # data impossivel ("Feb 31")
    fuso = m.group(2)
    return m.group(1) + (f" ({fuso})" if fuso and _fuso_conhecido(fuso) else "")


def trecho_conhecido(tipo, trecho, volta=None) -> str:
    """O texto do Claude como vai ao dono: reconstruido de moldes conhecidos, nunca repassado. `volta` e o
    horario ja validado por volta_validada()."""
    t = str(trecho or "")
    if tipo == "login" and re.search(r"Login expired", t):
        return "Login expired · Please run /login"
    if tipo == "limite":
        m = _RE_LIMITE_TIPO.search(t)
        if m:
            out = f"You've hit your {m.group(1)} limit"
            if volta and re.search(r"resets", t):
                out += f" · resets {volta}"
            if "out of usage credits" in t:
                out += " · out of usage credits"
            return out
        if "usage limit reached" in t:  # formato antigo do Claude Code
            return "Claude AI usage limit reached" + (f" · resets {volta}" if volta else "")
    if tipo == "assinatura":
        if re.search(r"payment is past due", t, re.I):
            return "Your organization's payment is past due · Pay or renew at https://claude.ai/settings/billing"
        return "Pagamento da assinatura pendente"
    if tipo in ("sobrecarga", "erro_api"):
        if re.search(r"response stopped arriving", t, re.I):
            return "The response stopped arriving before it finished."
        if re.search(r"connection lost mid-response", t, re.I):
            return "Connection lost mid-response"
        m = _RE_CODIGO_API.search(t)
        if m:
            nome = next((n for rx, n in _NOMES_HTTP if rx.search(t)), None)
            out = f"API Error: {m.group(1)}" + (f" {nome}." if nome else "")
            if nome and "This is a server-side issue, usually temporary" in t:
                out += " This is a server-side issue, usually temporary"
                if "try again in a moment" in t:
                    out += " · try again in a moment"
                out += "."
            return out
    m = _RE_CODIGO_API.search(t)
    if m:
        return f"API Error: {m.group(1)}"
    return _CATEGORIA_PT.get(tipo, "erro de sistema")


def _o_que_fazer(tipo, volta) -> str:
    if tipo == "login":
        return "reconectar a conta do agente pelo painel (cartão de login na conversa). Reiniciar não resolve."
    if tipo == "limite":
        quando = f" (volta: {volta})" if volta else ""
        return f"esperar a renovação do limite{quando} ou trocar de conta ou de plano."
    if tipo == "assinatura":
        return "o pagamento da assinatura do Claude está pendente. Regularize em claude.ai/settings/billing."
    return "é instabilidade da Anthropic. Mande a mensagem de novo em alguns minutos."


def _data(valor):
    """ISO8601 -> datetime aware (UTC quando vem sem fuso), ou None se o valor nao serve."""
    if not isinstance(valor, str):
        return None
    try:
        dt = datetime.fromisoformat(valor.replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _hora_local(iso) -> str:
    dt = _data(iso)
    return dt.astimezone().strftime("%Hh%M") if dt else "horário desconhecido"


def texto_erro_do_sistema(nome, diag) -> str:
    """O aviso, sem markdown (o Telegram nao renderiza)."""
    bruto = diag.get("trecho") or diag.get("frase") or ""
    volta = volta_validada(bruto)
    trecho = trecho_conhecido(diag.get("tipo"), bruto, volta)
    return (f"⚠️ Erro do sistema · {nome}\n"
            f"O Claude devolveu uma resposta de sistema em vez de responder:\n\n"
            f"\"{trecho}\"\n\n"
            f"O que fazer: {_o_que_fazer(diag.get('tipo'), volta)}\n"
            f"Desde {_hora_local(diag.get('desde'))}.")


def _minutos_desde(valor, now):
    """Minutos entre `valor` e `now`; None quando o valor do state nao e uma data valida."""
    dt = _data(valor)
    return (now - dt).total_seconds() / 60 if dt else None


def _avisar_erro_do_sistema(diag, ctx, nome, incidente) -> str:
    """Um aviso por incidente, na primeira rodada que o ve. Devolve o que aconteceu, para o log."""
    state, state_path, now = ctx["state"], ctx["state_path"], ctx["now"]
    # (a) O horario do ULTIMO erro terminal observado (nao o do primeiro, que sai da janela lida), guardado em toda
    # rodada com o incidente aberto, mesmo que o envio falhe ou fique em resfriamento.
    ultimo_erro = (ctx.get("interno") or {}).get("ultimoErroEm") or diag.get("desde")
    visto = state.get("erro_sistema_ultimo_erro")
    visto = visto if isinstance(visto, dict) and visto.get("incidente") == incidente else None
    normal_em = _data((ctx.get("interno") or {}).get("ultimoNormalEm"))
    erro_anterior = _data(visto.get("erroEm")) if visto else None
    if erro_anterior is not None and normal_em is not None and normal_em > erro_anterior:
        # Houve resposta normal depois do ultimo erro guardado: o incidente anterior acabou, mesmo que nenhuma
        # rodada tenha visto o estado ativo. O erro de agora e incidente novo (sujeito ao resfriamento por tipo).
        if state.get("saude_avisado") == incidente:
            state.pop("saude_avisado", None)
        state.pop("erro_sistema_entregue", None)
    if not visto or visto.get("erroEm") != ultimo_erro:
        state["erro_sistema_ultimo_erro"] = {"incidente": incidente, "erroEm": ultimo_erro}
        save_state(state_path, state)
    if state.get("saude_avisado") == incidente:
        return "ja avisado"
    tipo = diag.get("tipo")
    resfria = env_int("DGCLAW_ERRO_SISTEMA_RESFRIA_MIN", 15)
    avisos = state.get("erro_sistema_avisos")
    if not isinstance(avisos, dict):
        avisos = {}
        state["erro_sistema_avisos"] = avisos
    idade = _minutos_desde(avisos.get(tipo), now)
    if tipo in avisos and idade is None:
        avisos.pop(tipo, None)  # entrada ruim no state: descarta so ela
    elif idade is not None and idade < resfria:
        # Fica PENDENTE (nao e marcado como avisado): se ainda persistir quando o resfriamento
        # acabar, a primeira rodada depois avisa. Se recuperar antes, nada sai.
        return f"incidente novo do mesmo tipo, avisado ha {int(idade)} min: em resfriamento, aviso pendente"
    if not notify_owner(texto_erro_do_sistema(nome, diag)):
        return "aviso NAO saiu, tento de novo na proxima rodada"
    state["saude_avisado"] = incidente
    state["erro_sistema_entregue"] = {"incidente": incidente}  # (b) ha aviso entregue esperando a volta
    avisos[tipo] = now.isoformat()
    save_state(state_path, state)
    return "avisei o dono (erro do sistema)"


def avisar_voltou(diag, ctx, nome) -> None:
    """O diagnostico voltou a ativo, ha um aviso entregue esperando a volta e uma resposta NORMAL do assistente
    mais nova que o ultimo erro observado: diz que voltou, uma vez. So para estes avisos. Sessao nova que so
    recebeu a mensagem do dono nao conta. Se a mensagem falhar, o estado fica e a proxima rodada tenta de novo."""
    state, state_path = ctx["state"], ctx["state_path"]
    entregue = state.get("erro_sistema_entregue")
    if entregue is None or diag.get("estado") != "ativo":
        return
    visto = state.get("erro_sistema_ultimo_erro")
    erro_em = _data(visto.get("erroEm")) if isinstance(entregue, dict) and isinstance(visto, dict) else None
    if erro_em is None:
        state.pop("erro_sistema_entregue", None)  # entrada ruim no state: descarta so ela
        save_state(state_path, state)
        return
    normal_em = _data((ctx.get("interno") or {}).get("ultimoNormalEm"))
    if normal_em is None or normal_em <= erro_em:
        return
    if notify_owner(f"✅ {nome} voltou a responder."):
        state.pop("erro_sistema_entregue", None)
        state.pop("erro_sistema_ultimo_erro", None)
        save_state(state_path, state)


def _avisar_uma_vez(state, state_path, chave, msg) -> str:
    """Avisa o dono so uma vez por incidente. A chave so e gravada se o aviso CHEGOU:
    aviso que falhou e tentado de novo na proxima rodada, em vez de dar por avisado.
    Devolve "avisei", "ja avisado" ou "aviso NAO saiu", para o veredito do log dizer
    o que de fato aconteceu."""
    if state.get("saude_avisado") == chave:
        return "ja avisado"
    if notify_owner(msg):
        state["saude_avisado"] = chave
        save_state(state_path, state)
        return "avisei"
    return "aviso NAO saiu"


# Campo do card que identifica a revisao do estado (terminal, parada e turno): o runner o publica como texto.
_CARD_GERACAO = ("revisao",)


def _card_mudou(diag, novo) -> bool:
    """O card da releitura ainda mostra a mesma situacao do diagnostico? Mesmo status e, nos campos de geracao que o card tiver,
    o mesmo valor. Sem card do diagnostico (ou da releitura), nao ha com o que comparar."""
    if not isinstance(diag, dict) or not isinstance(novo, dict):
        return False
    if diag.get("status") != novo.get("status"):
        return True
    return any(k in diag and diag.get(k) != novo.get(k) for k in _CARD_GERACAO)


def _releitura_final(exigir_morta=False, card_diag=None):
    """UMA releitura do card logo antes de QUALQUER reinicio, avaliada por inteiro sobre o mesmo objeto: o runner pode ter passado a
    cuidar da sessao, ter desistido de vez ou a sessao pode ter sido parada a pedido (resumable/stopped com vida null) desde a
    primeira consulta da rodada. Com `exigir_morta` (reinicio por sessao MORTA) so reinicia se o card ainda a mostra morta: uma
    sessao que ja voltou (working, idle...) com `vida` null nao e "assumida" pelo runner, mas tambem nao esta morta, e reiniciar o
    servico pararia o terminal novo. Devolve o veredito de quem nao reinicia, ou None. So no mundo bunker; sem card (runner fora)
    vale a decisao anterior."""
    if inject.resolve_mode() != "bunker":
        return None
    novo = inject._bunker_estado()
    if not isinstance(novo, dict):
        return None
    if _card_mudou(card_diag, novo):
        return "nao reiniciei: o card mudou desde o diagnostico (outro estado ou outro terminal), entao o diagnostico nao vale mais"
    if novo.get("revisao") and not (isinstance(card_diag, dict) and card_diag.get("revisao")):
        # Sem a revisao o pedido sairia sem protecao e pararia o terminal que acabou de voltar. Runner antigo nao a publica e segue.
        return "nao reiniciei: o diagnostico foi feito sem a revisao do estado; olho de novo na proxima rodada"
    if _runner_cuida_da_vida(novo):
        return "nao reiniciei: o runner assumiu a sessao (vida publicada ou parada pedida) desde a primeira consulta"
    if exigir_morta and inject._bunker_vivo(novo):
        return "nao reiniciei: a ultima leitura do card mostra a sessao viva (ela se recuperou desde a primeira consulta)"
    return None


def _runner_assumiu_a_vida(card_diag=None):
    """O runner passou a cuidar da sessao (ou ela foi parada a pedido), ou o card mudou desde o diagnostico, segundo uma leitura nova?
    Usado pelos ramos que reiniciam fora de attempt_restart."""
    if inject.resolve_mode() != "bunker":
        return False
    novo = inject._bunker_estado()
    return isinstance(novo, dict) and (_card_mudou(card_diag, novo) or _runner_cuida_da_vida(novo))


def _motivo_inconclusivo(diag, ctx, cauda_incompleta):
    """Por que a leitura desta rodada nao prova nada (ou None): a ultima linha do transcript estava incompleta, ou ha
    aviso de erro do sistema entregue esperando a volta e o diagnostico "ativo" nao traz a prova de recuperacao."""
    interno = ctx.get("interno") or {}
    if cauda_incompleta:
        # Login confirmado pela sondagem independe do transcript: a linha parcial nao o esconde do host.
        if diag.get("tipo") == "login" and interno.get("origemLogin") in ("sondagem", "remote_control"):
            return None
        return "o transcript estava sendo gravado"
    state = ctx["state"]
    visto = state.get("erro_sistema_ultimo_erro")
    # Vale com ou sem aviso entregue pelo container: com os avisos retidos, quem avisa e o host, e ele nao pode
    # anunciar a volta antes de uma resposta normal depois do erro.
    if diag.get("estado") != "ativo" or not isinstance(visto, dict):
        return None
    erro_em = _data(visto.get("erroEm"))
    normal_em = _data(interno.get("ultimoNormalEm"))
    if erro_em is not None and (normal_em is None or normal_em <= erro_em):
        return "ainda não há resposta normal depois do último erro do sistema"
    return None


def limpar_incidente_resolvido(diag, ctx) -> None:
    """Diagnostico ativo: o proximo incidente avisa de novo. Para o incidente de erro do sistema so vale a mesma
    prova do "voltou" (resposta normal mais nova que o ultimo erro guardado): um "ativo" sem ela (sessao nova so
    com a mensagem do dono) nao limpa. Os outros avisos do watchdog limpam como sempre."""
    state, state_path = ctx["state"], ctx["state_path"]
    if diag.get("estado") != "ativo":
        return
    visto = state.get("erro_sistema_ultimo_erro")
    sem_prova = False
    if state.get("saude_avisado") and isinstance(visto, dict) and visto.get("incidente") == state["saude_avisado"]:
        erro_em = _data(visto.get("erroEm"))
        normal_em = _data((ctx.get("interno") or {}).get("ultimoNormalEm"))
        sem_prova = erro_em is not None and (normal_em is None or normal_em <= erro_em)
    mexeu = False
    for chave in ("saude_avisado", "login_preventivo_avisado"):
        if state.get(chave) and not (chave == "saude_avisado" and sem_prova):
            state.pop(chave)
            mexeu = True
    # Recuperacao provada (resposta normal depois do ultimo erro) e nenhum "voltou" local pendente: o erro acabou.
    # Sem isto a marca ficava para sempre com os avisos retidos e uma sessao nova voltava a gravar "indeterminado".
    if isinstance(visto, dict) and not state.get("erro_sistema_entregue"):
        erro_em = _data(visto.get("erroEm"))
        normal_em = _data((ctx.get("interno") or {}).get("ultimoNormalEm"))
        if erro_em is not None and normal_em is not None and normal_em > erro_em:
            state.pop("erro_sistema_ultimo_erro", None)
            mexeu = True
    if mexeu:
        save_state(state_path, state)


def cuidar_da_saude(diag, ctx):
    """Age conforme o tipo do diagnostico. Devolve (tratado, veredito). tratado=True quer
    dizer "ja decidi, nao siga para as heuristicas de restart": para login, limite e
    sobrecarga, reiniciar e o ERRADO, e as heuristicas antigas reiniciariam."""
    state, state_path, now = ctx["state"], ctx["state_path"], ctx["now"]
    tipo, estado = diag.get("tipo"), diag.get("estado")
    nome = env("DGCLAW_NAME") or ctx["slug"]
    incidente = f"{tipo}:{diag.get('sessionId')}:{diag.get('desde')}"
    trecho = (diag.get("trecho") or "")[:160]
    # O incidente do erro do sistema e tipo:sessao, sem o "desde" (que muda quando o primeiro erro sai da janela
    # lida). Ele fecha quando o diagnostico volta a ativo ou quando o tipo muda.
    incidente_erro = f"{tipo}:{diag.get('sessionId')}"

    veneno = _pede_modo_seguro(diag)
    if veneno:
        if ctx["auto_recovery"] == "off":
            _avisar_uma_vez(state, state_path, incidente,
                            f"🛟 {nome} parou de responder: {diag.get('frase')} O auto-recovery esta "
                            f"desligado, entao NAO reiniciei. No painel, use Reiniciar em modo de seguranca.")
            return True, f"{tipo}: auto-recovery=off, so avisei"
        if state.get("seguro_incidente") == incidente:
            _avisar_uma_vez(state, state_path, "nao-resolveu:" + incidente,
                            f"🚨 {nome} continua travado depois do reinicio automatico em modo de "
                            f"seguranca ({diag.get('frase')}). Nao vou tentar de novo sozinho: "
                            f"precisa de olho humano. Trecho: {trecho}")
            return True, f"{tipo}: modo de seguranca ja rodou neste incidente, nao repito"
        cooldown = env_int("DGCLAW_WATCHDOG_SEGURO_COOLDOWN_MIN", 60)
        ultimo = state.get("seguro_em")
        if ultimo:
            try:
                idade = (now - datetime.fromisoformat(ultimo)).total_seconds() / 60
            except ValueError:
                idade = cooldown + 1
            if idade < cooldown:
                return True, f"{tipo}: modo de seguranca em cooldown ({int(cooldown - idade)} min restantes)"
        recents = recent_restarts(state, now, ctx["window_min"])
        if len(recents) >= ctx["max_restarts"]:
            return True, attempt_restart(ctx["service"], f"travou ({tipo})", state, state_path, now,
                                         ctx["max_restarts"], ctx["window_min"], card_diag=ctx.get("card"))
        # A revisao vem do card que o diagnostico usou. Runner que informa revisao sem ela no diagnostico: a rodada automatica
        # e descartada (so o pedido manual do dono segue sem revisao).
        revisao = (ctx.get("interno") or {}).get("revisao")
        if not revisao and (ctx.get("card") or {}).get("revisao"):
            return True, f"{tipo}: o diagnostico veio sem a revisao do estado; olho de novo na proxima rodada"
        r = reinicio.reiniciar_seguro(f"{diag.get('frase')}", origem="watchdog", revisao=revisao)
        if r.get("semEfeito"):
            # O runner recusou a pausa (estado mudado desde o diagnostico) ou o destino nao foi confirmado: nada foi parado nem gravado,
            # nao conta como tentativa nem avisa.
            return True, f"{tipo}: {r.get('motivo')}; olho de novo na proxima rodada"
        state["seguro_incidente"] = incidente
        state["seguro_em"] = now.isoformat()
        state.setdefault("restarts", []).append(now.isoformat())
        save_state(state_path, state)
        if r.get("cancelado"):
            return True, f"{tipo}: o dono apertou Parar durante o modo de seguranca; nao avisei"
        if not r.get("ok"):
            FALHAS.append(f"modo de seguranca automatico FALHOU: {r.get('motivo')}")
            notify_owner(f"🚨 {nome} travou ({diag.get('frase')}) e o reinicio automatico em modo de "
                         f"seguranca FALHOU: {r.get('motivo')}. Precisa de olho humano.")
            return True, f"{tipo}: modo de seguranca FALHOU: {r.get('motivo')}"
        notify_owner(f"🛟 {nome} travou ({diag.get('frase')}) e eu o reiniciei em modo de seguranca: "
                     f"ele volta sem carregar a conversa que travou. "
                     + ("Ele mesmo deve te mandar uma mensagem em instantes." if r.get("recadoEntregue")
                        else "Mande uma mensagem simples para ele, tipo \"oi, o que houve?\"."))
        return True, f"{tipo}: reiniciei em MODO DE SEGURANCA (recado entregue={r.get('recadoEntregue')})"

    if tipo in TIPOS_ERRO_SISTEMA and estado in ("atencao", "inativo"):
        interno = ctx.get("interno") or {}
        if not interno.get("erroSintetico"):
            # A rodada ainda confere a fila parada: o bloqueio de reinicio continua, mas um erro sem prova de
            # desfecho nao pode esconder uma fila presa.
            ctx["erro_sem_prova"] = True
            # Sem a linha sintetica real do Claude Code (isApiErrorMessage + <synthetic>) nao ha prova de que a
            # resposta de sistema foi o desfecho do turno: pode ser uma tentativa que o CLI ainda repete.
            if tipo == "login" and interno.get("origemLogin"):
                # Login que vem da sondagem (`claude auth status`), do Remote Control ou do card do runner, sem
                # turno: o aviso preventivo de antes. Chave PROPRIA: nao pode suprimir o aviso definitivo.
                if state.get("login_preventivo_avisado") == incidente_erro:
                    aviso = "ja avisado"
                elif notify_owner(f"🔑 {nome} esta sem login na Anthropic e nao consegue responder "
                                  f"({trecho_conhecido('login', trecho)}). Reiniciar nao resolve: quem cuida do sistema precisa "
                                  f"refazer o login da conta deste agente."):
                    state["login_preventivo_avisado"] = incidente_erro
                    save_state(state_path, state)
                    aviso = "avisei"
                else:
                    aviso = "aviso NAO saiu"
                return True, f"login: {aviso} (1 aviso preventivo por incidente), sem reiniciar"
            return True, f"{tipo}: sem a linha sintetica do Claude Code, nao aviso (sem reiniciar)"
        aviso = _avisar_erro_do_sistema(diag, ctx, nome, incidente_erro)
        return True, f"{tipo}: {aviso} (sem reiniciar)"

    if tipo == "sem_resposta" and ctx["alive"]:
        if ctx["auto_recovery"] == "off":
            return True, observe_only(ctx["service"], "deixou mensagem do dono sem resposta", state, state_path)
        if _runner_assumiu_a_vida(ctx.get("card")):
            return True, "sem_resposta: o runner passou a cuidar da sessao desde a primeira consulta, nao reiniciei"
        return True, attempt_restart(ctx["service"], "deixou mensagem do dono sem resposta ha mais de "
                                     f"{env_int('DGCLAW_SAUDE_SEM_RESPOSTA_MIN', 10)} min",
                                     state, state_path, now, ctx["max_restarts"], ctx["window_min"],
                                     card_diag=ctx.get("card"))
    return False, ""


# ─── main ─────────────────────────────────────────────────────────────────────

def main() -> int:
    """Uma rodada. rc 1 quando alguma acao FALHOU (restart, aviso ao dono, gravar a saude),
    e o motivo vai para o Pulso: um watchdog que falha calado e o mesmo que nenhum."""
    try:
        detalhe = rodada()
    except Exception as e:  # noqa: BLE001
        FALHAS.append(f"{type(e).__name__}: {e}")
        detalhe = ""
    if FALHAS:
        pulso_write("watchdog", "erro", "; ".join(FALHAS)[:480])
        for f in FALHAS:
            sys.stderr.write(f"[watchdog] FALHA: {f}\n")
        return 1
    pulso_write("watchdog", "ok", detalhe[:480])
    return 0


def _fila_parada_da_rodada(slug, diag, ctx, logs_dir, now):
    """Checagem de fila parada (so runner). Roda so quando a rodada ia terminar sem acao: se o turno
    travado ja reiniciou ou observou, a fila nao e checada nessa rodada. Devolve o veredito da fila
    (com saude.json e Pulso `saude` ja gravados) ou None."""
    if inject.resolve_mode() != "bunker":
        return None
    card = inject._bunker_estado()
    t_fila = ultimo_turno_epoch(slug)  # None = sem medicao confiavel (nao cai no mtime da pasta)
    tratado, verdict, diag_fila = cuidar_da_fila_parada(card, diag, ctx, t_fila)
    if not tratado:
        return None
    gravar_saude(logs_dir, diag_fila, verdict, now)
    pulso_write("saude", "aviso", f"{diag_fila.get('estado')}/{diag_fila.get('tipo')}: {diag_fila.get('frase')}")
    return verdict


def _fila_travada_da_rodada(diag, ctx, logs_dir, now):
    """Fila travada (so runner). Devolve o veredito (com saude.json e Pulso `saude` ja gravados) ou None."""
    if inject.resolve_mode() != "bunker":
        return None
    tratado, verdict, diag_fila = cuidar_da_fila_travada(inject._bunker_estado(), diag, ctx)
    if not tratado:
        return None
    gravar_saude(logs_dir, diag_fila, verdict, now)
    pulso_write("saude", "erro", f"{diag_fila.get('estado')}/{diag_fila.get('tipo')}: {diag_fila.get('frase')}")
    return verdict


def rodada() -> str:
    ws = resolve_workspace()
    slug = resolve_slug(ws)
    service = resolve_service(slug)
    name = inject.channel_name(slug)
    session_dir = resolve_session_dir(ws)
    logs_dir = resolve_logs_dir(ws)
    # Nome do state file ALINHADO com watchdog.sh e doctor.sh (.watchdog-state.json, com ponto).
    # Se divergir, o doctor checa um arquivo e o watchdog grava outro -> o backoff "some" do
    # diagnostico e ninguem percebe um restart-storm sendo (mal) contido.
    state_path = logs_dir / ".watchdog-state.json"
    log_path = logs_dir / "watchdog.log"

    # OPT-IN do auto-recovery (mesmo flag do .sh aposentado): off = so observa, nunca reinicia.
    auto_recovery = (env("DGCLAW_AUTO_RECOVERY", "on") or "on").lower()
    stuck_min = env_int("DGCLAW_STUCK_MIN", 25)
    max_restarts = env_int("DGCLAW_WATCHDOG_MAX_RESTARTS", 3)
    window_min = env_int("DGCLAW_WATCHDOG_WINDOW_MIN", 60)
    poke_grace_min = env_int("DGCLAW_WATCHDOG_POKE_GRACE_MIN", 30)

    now = datetime.now(timezone.utc)
    state = load_state(state_path)

    def log(line: str) -> None:
        msg = f"[{now.astimezone().strftime('%Y-%m-%dT%H:%M:%S%z')}] {line}"
        try:
            logs_dir.mkdir(parents=True, exist_ok=True)
            with log_path.open("a") as f:
                f.write(msg + "\n")
        except Exception:
            pass  # o log nao tem onde registrar a propria falha; a linha segue no stdout abaixo
        print(msg, flush=True)

    enabled = service_is_enabled(service)
    # No mundo bunker `alive` e `vida` saem do MESMO card: dois pedidos separados poderiam pegar a queda e a recuperacao.
    bunker = inject.resolve_mode() == "bunker"
    card = inject._bunker_estado() if bunker else None
    if bunker and card is None:
        # A primeira consulta falhou: relê UMA vez e usa o mesmo card para `alive` e para `vida`.
        card = inject._bunker_estado()
    alive = (inject._bunker_vivo(card) if card else False) if bunker else inject.is_session_alive(slug, name)

    # ── 0) A RESPOSTA: o ultimo turno foi normal? ──
    try:
        diag, interno_diag = saude_sessao.diagnosticar(slug)
    except Exception as e:  # noqa: BLE001
        FALHAS.append(f"o diagnostico de saude quebrou: {type(e).__name__}: {e}")
        interno_diag = {}
        diag = {"estado": "indeterminado", "tipo": "desconhecido",
                "frase": f"o watchdog nao conseguiu medir ({e})"}
    # Modo de seguranca que ja cumpriu o papel: 24 h com ele respondendo normal, encerra.
    marca = reinicio.ler_marca()
    if marca and marca.get("ativo") and diag.get("estado") == "ativo":
        try:
            ativado = datetime.fromisoformat(str(marca.get("ativadoEm")).replace("Z", "+00:00"))
            if (now - ativado).total_seconds() > env_int("DGCLAW_MODO_SEGURO_EXPIRA_H", 24) * 3600:
                reinicio.encerrar_modo_seguro("24 h respondendo normalmente depois do modo de seguranca")
                log("modo de seguranca encerrado: 24 h com ele respondendo normalmente")
        except ValueError as e:
            log(f"modo-seguro.json com ativadoEm ilegivel ({e}); deixei como esta")

    ctx = {"state": state, "state_path": state_path, "now": now, "slug": slug, "service": service,
           "auto_recovery": auto_recovery, "max_restarts": max_restarts, "window_min": window_min,
           "alive": alive, "card": card, "interno": interno_diag}
    # Cauda incompleta (a ultima linha ainda esta sendo escrita): o desfecho nao e conhecido, entao nao ha "voltou"
    # nem incidente encerrado. Fica para a proxima leitura completa.
    cauda_completa = not (interno_diag or {}).get("caudaIncompleta")
    if cauda_completa:
        avisar_voltou(diag, ctx, env("DGCLAW_NAME") or slug)
    if cauda_completa:
        limpar_incidente_resolvido(diag, ctx)
    if bunker:
        if isinstance(card, dict) and card.get("paradoPeloDono") is True:
            # O diagnostico da conversa parada continua pedindo modo seguro: agir por ele reabriria contra a vontade do dono.
            verdict = "o dono apertou Parar durante o modo de seguranca, so observei"
            gravar_saude(logs_dir, diag, verdict, now)
            log(f"sessao '{name}' -> {verdict}")
            return verdict
        pede_seguro = _pede_modo_seguro(diag)
        tratado_vida, verdict_vida = cuidar_da_vida(card, ctx, pede_seguro)
        if tratado_vida:
            # Grava antes de voltar: sem isto o saude.json fica velho e o painel mostra o vigia como parado.
            gravar_saude(logs_dir, diag, verdict_vida, now)
            log(f"vida do runner -> {verdict_vida}")
            return verdict_vida
        if not alive and not pede_seguro and _runner_cuida_da_vida(card):
            # ANTES de qualquer ramo que reinicie (inclusive o da saude): runner novo com a sessao parada ou caida cuida da
            # propria sessao, e uma parada pedida fica parada. Reiniciar o servico poderia derrubar um PTY recem-acordado.
            verdict = "o runner cuida da propria sessao (vida publicada), so observei"
            gravar_saude(logs_dir, diag, verdict, now)
            log(f"sessao '{name}' sem terminal vivo, mas o runner publica a vida -> {verdict}")
            return verdict
    tratado, verdict = cuidar_da_saude(diag, ctx)
    # Leitura inconclusiva: o saude.json e o Pulso dizem "indeterminado" (o vigia do host mantem o incidente aberto,
    # nao avisa e nao acusa vigia parado), em vez de um "ativo" sem prova.
    inconclusiva = _motivo_inconclusivo(diag, ctx, not cauda_completa)
    diag_gravado = diag
    if inconclusiva:
        diag_gravado = dict(diag, estado="indeterminado", tipo=diag.get("tipo") or "desconhecido", recomendacao="esperar",
                            frase=f"A leitura desta conferência foi inconclusiva ({inconclusiva}).",
                            verificadoEm=now.isoformat())
    estado_pulso = {"ativo": "ok", "inativo": "erro"}.get(diag_gravado.get("estado"), "aviso")
    pulso_write("saude", estado_pulso, f"{diag_gravado.get('estado')}/{diag_gravado.get('tipo')}: {diag_gravado.get('frase')}"
                + (f" | {diag_gravado.get('trecho')}" if diag_gravado.get("trecho") else ""))
    gravar_saude(logs_dir, diag_gravado, verdict or "nenhuma (seguiu para as checagens de vida)", now)
    if tratado:
        log(f"saude: {diag.get('estado')}/{diag.get('tipo')} -> {verdict}")
        login_confirmado = diag.get("tipo") == "login" and (ctx.get("interno") or {}).get("origemLogin")
        # Login, limite e assinatura: reiniciar nao resolve, entao a fila travada nao age sobre eles. A excecao e o login que so
        # a sondagem viu: ela nao enxerga a chave do cofre (agente na API) e acusa "sem login" quem esta pronto para o runner.
        if ctx.get("erro_sem_prova") and alive and (diag.get("tipo") in ("sobrecarga", "erro_api") or login_confirmado == "sondagem"):
            v_travada = _fila_travada_da_rodada(diag, ctx, logs_dir, now)
            if v_travada:
                log(f"sessao '{name}' com a FILA TRAVADA -> {v_travada}")
                return v_travada
        if ctx.get("erro_sem_prova") and not login_confirmado:  # login confirmado segue sendo o diagnostico
            v_fila = _fila_parada_da_rodada(slug, diag, ctx, logs_dir, now)
            if v_fila:
                log(f"sessao '{name}' com erro do sistema sem prova de desfecho e com a FILA PARADA -> {v_fila}")
                return v_fila
        return verdict

    # ── 1) LIVENESS ──
    if not alive:
        if not enabled:
            # Dono desligou o bot de proposito (service disabled) -> respeitamos: no-op gracioso.
            log(f"sessao '{name}' MORTA mas {service} DISABLED (stop intencional do dono) — sem acao")
            return "sem acao"
        if auto_recovery == "off":
            verdict = observe_only(service, "estava MORTA (canal fora do ar)", state, state_path)
            log(f"sessao '{name}' MORTA, {service} ENABLED, mas auto-recovery=off -> {verdict}")
            return verdict
        if bunker:
            # Releitura imediatamente antes de agir: o runner pode ter recuperado a sessao desde o primeiro card.
            novo = inject._bunker_estado()
            if isinstance(novo, dict) and (inject._bunker_vivo(novo) or _vida_em_andamento(novo)):
                log(f"sessao '{name}' parecia MORTA, mas o runner ja a recuperou (ou esta recuperando) -> sem acao")
                return "sem acao (o runner recuperou a sessao)"
            if _runner_cuida_da_vida(novo):
                # A primeira consulta pode ter falhado: se a releitura mostra um runner novo (chave `vida`, em qualquer
                # situacao, inclusive desistiu ou parada a pedido), quem decide e o runner.
                verdict = "o runner cuida da propria sessao (vida publicada), so observei"
                gravar_saude(logs_dir, diag, verdict, now)
                log(f"sessao '{name}' sem terminal vivo, mas a releitura mostra que o runner publica a vida -> {verdict}")
                return verdict
        verdict = attempt_restart(service, "estava MORTA (canal fora do ar)",
                                  state, state_path, now, max_restarts, window_min, exigir_morta=True, card_diag=card)
        log(f"sessao '{name}' MORTA, {service} ENABLED -> {verdict}")
        return verdict

    # Antes do rearme abaixo, para o aviso de cap estourado nao se repetir a cada rodada travada.
    v_travada = _fila_travada_da_rodada(diag, ctx, logs_dir, now)
    if v_travada:
        log(f"sessao '{name}' VIVA mas com a FILA TRAVADA -> {v_travada}")
        return v_travada

    # ── 2) TURNO TRAVADO (sessao viva, mas transcript parado apos um poke recente) ──
    # Sessao viva e saudavel -> rearma o aviso de storm E o de auto-recovery=off (normalizou).
    if state.get("storm_notified") or state.get("warned_off"):
        state["storm_notified"] = False
        state["warned_off"] = False
        save_state(state_path, state)

    # O ultimo TURNO real, e nao o mtime do arquivo (linhas que nao sao turno renovam o
    # mtime). Sem turno legivel, cai no mtime de antes, que e melhor que nada.
    t_mtime = ultimo_turno_epoch(slug) or latest_transcript_mtime(session_dir)
    p_mtime = latest_poke_mtime(slug)
    now_epoch = time.time()

    if t_mtime is None:
        log(f"sessao '{name}' VIVA; sem transcript em {session_dir} — sem heuristica de travamento")
        v_fila = _fila_parada_da_rodada(slug, diag, ctx, logs_dir, now)
        if v_fila:
            log(f"sessao '{name}' VIVA mas com a FILA PARADA -> {v_fila}")
            return v_fila
        return "ok"

    idle_min = (now_epoch - t_mtime) / 60.0
    poke_age_min = (now_epoch - p_mtime) / 60.0 if p_mtime is not None else None

    # Poke anterior ao ULTIMO RESTART nao conta como "trabalho em voo": o restart matou o
    # processo que ia processa-lo (keystroke perdido), mas o poke file segue em /tmp — sem
    # este gate o watchdog reinicia DE NOVO por causa do MESMO poke morto, em loop, ate
    # estourar o cap (storm de 01-03/07/2026: dezenas de episodios de 3 restarts + 🚨).
    last_restart_epoch = 0.0
    for ts in state.get("restarts", []):
        try:
            last_restart_epoch = max(last_restart_epoch, datetime.fromisoformat(ts).timestamp())
        except Exception:
            continue
    poke_valido = p_mtime is not None and p_mtime > last_restart_epoch

    # Sinal de travamento correto = transcript MUDO DESDE o poke, apos uma carencia de
    # processamento. (Antes: `idle > stuck_min` com o idle vindo de HORAS de ociosidade
    # legitima pre-poke declarava TRAVADA 2min depois do poke, sem dar tempo do turno rodar.)
    poke_min_age_min = env_int("DGCLAW_WATCHDOG_POKE_MIN_AGE_MIN", 10)
    poke_recent = poke_valido and poke_age_min <= poke_grace_min
    poke_maduro = poke_recent and poke_age_min >= poke_min_age_min
    transcript_mudo_desde_poke = poke_valido and t_mtime < p_mtime

    if poke_maduro and transcript_mudo_desde_poke:
        reason = (f"parecia TRAVADA (transcript sem atividade desde o poke de ha "
                  f"~{int(poke_age_min)}min; idle total ~{int(idle_min)}min)")
        if auto_recovery == "off":
            verdict = observe_only(service, reason, state, state_path)
        else:
            verdict = attempt_restart(service, reason, state, state_path, now,
                                      max_restarts, window_min, card_diag=card)
        log(f"sessao '{name}' VIVA mas TRAVADA (transcript mudo desde poke ha "
            f"{int(poke_age_min)}min, carencia {poke_min_age_min}min) -> {verdict}")
        return verdict

    v_fila = _fila_parada_da_rodada(slug, diag, ctx, logs_dir, now)
    if v_fila:
        log(f"sessao '{name}' VIVA mas com a FILA PARADA -> {v_fila}")
        return v_fila
    log(f"sessao '{name}' VIVA e saudavel (idle={int(idle_min)}min, "
        f"poke_valido={poke_valido}, poke_recente={poke_recent}) — sem acao")
    return f"viva e saudavel ({diag.get('estado')}/{diag.get('tipo')})"


if __name__ == "__main__":
    sys.exit(main())

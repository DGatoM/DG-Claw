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
     tmux), entao a heuristica e pelo ultimo turno do transcript. Sessao VIVA, transcript mudo desde um
     POKE ja maduro (a sessao deveria estar processando algo) -> entra na ESCADA (item 5).
     Sem o gate de "poke recente", uma sessao legitimamente ociosa (ninguem falou com ela ha
     horas) seria reiniciada a toa: por isso so ha travamento quando havia trabalho pendente em voo.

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
       sem_resposta      -> entra na ESCADA (item 5).
     O diagnostico vai para <ws>/.dgclaw/logs/saude.json (o painel e o doctor leem) e para o
     ledger do Pulso com id `saude`.

  4) FILA PARADA (19/11/2026): mensagens esperando na fila do runner com o agente "working" (ou
     outro estado que nao e idle nem waiting_input) e o card sem mudar de estado ha mais de
     DGCLAW_FILA_PARADA_MIN (15) min. Um PreCompact recusado pelo CLI deixou um agente nesse estado por
     horas, com este vigia dizendo "VIVA e saudavel". So avisa o dono uma vez por incidente
     (campo proprio do state, nao o saude_avisado) e grava saude.json com so_observou. Vale com
     auto-recovery=off. So no Claude, com o transcript medido e mudo (Codex ou sem medicao nao avisa). So no mundo
     bunker. No runner antigo, o "idle" com a fila parada e sem a marca `filaTravada` tambem so avisa, nos dois
     motores. Quando o runner informa a saida do terminal (`ultimaSaidaEm`), o "working" sai daqui e vai para a escada.

  5) A ESCADA (um incidente so, em state["travamento"]). Por que existe: o vigia dizia "voltou" quando a fila andava,
     sem resposta nenhuma, e nao havia passo depois do reinicio; uma conversa grande que parou de processar era
     retomada igual e travava de novo. Sinais: fila travada (`filaTravada` ha mais de DGCLAW_FILA_TRAVADA_MIN, ou
     "idle" com fila e card parados ha DGCLAW_FILA_PARADA_MIN); MUDO ("working", sem saida no terminal nem evento do
     agente ha mais de DGCLAW_MUDO_MIN, porque o CLI redesenha o tempo todo enquanto trabalha; com fila, a mensagem
     mais antiga espera o mesmo tanto; sem fila, so no runner novo); `sem_resposta`; turno travado depois de poke.
     Fora a fila, resposta posterior ao sinal o descarta. waiting_input nunca e travamento.
     A escada so existe no runner novo (card com `conversa`):
       passo 1  reinicia (mesma conversa): com `podeReiniciar` depois de DGCLAW_FILA_TRAVADA_MIN, sem ele depois de
                DGCLAW_TRAVADA_FORCA_MIN com `forcar=1`.
       PROVA    um turno que terminou normal depois do passo (`ultimaRespostaEm`), sem `ultimoErro` no card. So ela
                encerra o incidente e so depois dela sai "voltou": fila vazia, processo de pe e card idle nao provam
                nada. Com o agente ocioso, UMA sonda pede um "ok" na sessao.
       passo 2  sem prova em DGCLAW_PROVA_MIN: conversa NOVA (/revive), a anterior guardada.
       desistiu sem prova de novo no mesmo prazo: pede que alguem olhe e nao age mais ate haver prova.
     Sem runner novo (modo classico, card do Bunker, runner antigo) o mesmo sinal leva so ao reinicio, com o teto e o
     aviso de que reiniciou: sem sonda, sem conversa nova e sem prometer volta. Um sinal anterior ao ultimo reinicio
     nao reinicia de novo. A fila so reinicia com a marca `filaTravada` do card, e o aviso dela nao manda reenviar.
     Recusado na idade de forcar, o dono e avisado uma vez por marca.
     O incidente e de UMA conversa (`conversa` no card). Antes de cada acao o vigia escolhe o id da conversa nova
     (`conversaNova`): se o card mostra depois a mesma ou esse id, o incidente segue; qualquer outra, foi o dono quem
     trocou, e ele fecha sem agir (a volta so sai com prova, e o saude.json so diz "ativo"
     depois de uma resposta).
     Cada acao leva a trava conferida pelo runner no instante (a mesma conversa, a mesma ultima resposta e, com
     fila, o mesmo pedido mais antigo ainda esperando) e conta no teto de reinicios. O passo so avanca com a acao
     confirmada pelo card, mesmo depois de um 2xx: processo que subiu depois do pedido (`subiuEm`) e, na conversa
     nova, o id pedido. Falha confirmada (inclusive card com erro) conta no teto e tenta de novo.
     Antes do pedido fica gravado `pendente`: sem confirmacao ele espera sem agir ate DGCLAW_PROVA_MIN e depois
     decide de novo, e o dono so le que ainda nao ha confirmacao. A sonda que com certeza nao chegou e reenviada, no
     maximo 3 por passo; sem nenhuma entregue (e sem sinal) a conversa nao e trocada e, passado o prazo, ele desiste
     avisando que nao confirmou a volta. Com auto-recovery=off nao ha sonda nem acao. Login, assinatura, recusa e
     contexto param a escada (o tratamento do item 3 manda; recusa e contexto ja na carencia) e o prazo recomeca. Limite e sobrecarga valem pelo
     `ultimoErro` do card (menos de 60 min, sem fila travada); vencido o prazo, a sonda sai de novo, e sem passo dado
     o reinicio so vem DGCLAW_PROVA_MIN depois dela (com o agente
     ocupado e sem fila, espera o mesmo prazo pela sonda). Com incidente aberto o saude.json nao diz "ativo" no comeco da
     rodada. Sessao MORTA
     reinicia como no item 1 e tambem so conta como volta com prova; com o login vencido no card, espera a
     reconexao. Cada passo vai para <logs>/escada.json, que o host le para avisar o Admin.
     CONVERSA GRANDE: `tamanhoDaConversa` acima de DGCLAW_SESSAO_TETO_MB, agente ocioso ha
     DGCLAW_SESSAO_OCIOSO_MIN -> conversa nova, sem contar como travamento.

  ONDE O RESTART ACONTECE: no mundo bunker (card do Bunker ou runner proprio, que e o caso
  da jaula) o restart e por HTTP (_lib/reinicio.py: parar + /resume), e nao systemctl. O
  watchdog da jaula roda como usuario comum e cada `systemctl restart` falhava (119 vezes
  num agente ate 01/10), com o aviso caindo no vazio. Fora do bunker, `systemctl` com
  `sudo -n` quando nao e root. Restart que falha agora sai com rc 1 e grava `erro` no Pulso.

SEGURANCA ANTI-STORM (inegociavel): NUNCA um loop de restart. Backoff + cap de N restarts por
janela deslizante (default 3 / 60 min), persistido em <ws>/.dgclaw/logs/.watchdog-state.json
(mesmo nome que o doctor.sh checa).
Estourou o cap -> NAO reinicia: notifica o dono 1x (dedup) pedindo olho manual e sai 0.
A tentativa (reinicio, conversa nova da escada ou modo seguro) e gravada no state ANTES da acao; se a gravacao falhar,
nao age e sai 1. A recusa do runner devolve a vaga.
So uma rodada por vez (<logs>/.watchdog.lock). A conversa nova por tamanho fica fora do cap.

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
  DGCLAW_FILA_TRAVADA_MIN (opcional) minutos de travamento para reiniciar quando o agente pode ser reiniciado. Default 3.
  DGCLAW_TRAVADA_FORCA_MIN (opcional) minutos para reiniciar mesmo sem `podeReiniciar`. Default 15.
  DGCLAW_MUDO_MIN       (opcional)  minutos sem saida nem evento para "working" mudo (ver item 5). Default 10.
  DGCLAW_PROVA_MIN      (opcional)  minutos de espera pela prova antes do passo seguinte. Default 10.
  DGCLAW_SESSAO_TETO_MB (opcional)  tamanho da conversa que pede uma nova. Default 30; 0 desliga.
  DGCLAW_SESSAO_OCIOSO_MIN (opcional) minutos ocioso para trocar a conversa grande. Default 30.
  DGCLAW_WATCHDOG_POKE_MIN_AGE_MIN (opcional) carencia do poke antes de contar como travado. Default 10.
  DGCLAW_OWNER_TELEGRAM_ID / TELEGRAM_STATE_DIR  consumidos por notify-owner.sh.

Cron sugerido: */5 * * * *  (timer systemd a cada ~5min).
"""
import fcntl
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse
import uuid
import zoneinfo
from typing import NamedTuple
from pathlib import Path
from datetime import datetime, timezone, timedelta

# Reusa a deteccao de vida da sessao do _lib (NAO reimplementar).
sys.path.insert(0, str(Path(__file__).resolve().parent / "_lib"))
import inject  # noqa: E402  (is_session_alive, channel_name)
import saude_sessao  # noqa: E402  (como foi o ultimo turno)
import reinicio  # noqa: E402  (restart normal e modo de seguranca, nos tres mundos)
from pulso_lib import pulso_write  # noqa: E402
from reinicio import INCERTO, JA_SAIU  # noqa: E402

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


def save_state(state_path: Path, state: dict) -> bool:
    """False quando o state NAO foi gravado: quem ia agir desiste, porque o teto nao valeria na rodada seguinte."""
    try:
        state_path.parent.mkdir(parents=True, exist_ok=True)
        # escrita atomica: tmp+replace. Um state corrompido zeraria o historico de restarts
        # (load_state -> {}) e derrubaria o cap anti-storm — entao nunca deixamos meio-escrito.
        tmp = state_path.with_suffix(state_path.suffix + ".tmp")
        tmp.write_text(json.dumps(state, indent=2))
        tmp.replace(state_path)
        return True
    except Exception as e:
        FALHAS.append(f"nao consegui gravar o estado em {state_path}: {type(e).__name__}: {e}")
        return False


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


def do_restart(service: str, trava=None, conversa=None):
    """Restart NORMAL (a mesma conversa onde isso existe). Devolve (ok, motivo).
    Mundo bunker: por HTTP, pelo _lib/reinicio.py (parar + /resume); nada de systemctl,
    que na jaula nem tem permissao. Fora dele: systemctl, com sudo -n se nao for root."""
    if trava is not None and inject.resolve_mode() != "bunker":
        return None, "o agente ja nao esta no runner"  # sem o runner nao ha quem confira a trava
    if inject.resolve_mode() == "bunker":
        r = reinicio.reiniciar_normal("watchdog: sessao caida ou travada", origem="watchdog", trava=trava,
                                      conversa=conversa)
        return _resultado(r)
    return reinicio._systemctl("restart", service)


def _resultado(r: dict):
    """(ok, motivo) de um reinicio. ok True = aceito (com motivo: sem confirmar a volta), False = falhou, None ou
    JA_SAIU = o runner nao mexeu em nada (JA_SAIU: o que o vigia viu ja mudou), INCERTO = pode ter agido."""
    if r.get("saiu"):
        ok = JA_SAIU
    elif r.get("mudou"):
        ok = None
    else:
        ok = INCERTO if r.get("incerto") else bool(r.get("ok"))
    return ok, r.get("motivo") or ""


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
    if not state.get("warned_off") and notify_owner(
            f"⚠️ Watchdog DG Claw: a sessao viva {reason}, mas o auto-recovery esta DESLIGADO "
            f"(DGCLAW_AUTO_RECOVERY=off), entao NAO vou reiniciar sozinho. Reinicie pelo botao "
            f"Reiniciar do painel (ou rode /dgclaw:doctor --fix)."
    ):  # aviso que nao saiu e tentado de novo na proxima rodada
        state["warned_off"] = True
        save_state(state_path, state)
    return f"auto-recovery=off — so observei ({reason}), sem restart"


# ─── acao de restart com cap ──────────────────────────────────────────────────

class Tentativa(NamedTuple):
    estado: str    # "aceito", "incerto", "falhou", "recusado", "saiu" (o que o vigia viu ja mudou), "cap" ou "sem_registro"
    veredito: str  # para o log


def attempt_restart(service, reason, state, state_path, now, max_restarts, window_min,
                    acao=None, aviso=None, ao_avisar=None, avisar_falha=None) -> Tentativa:
    """Aplica o cap anti-storm e, se houver folga, reinicia.
    NUNCA loopa: estourou o cap -> notifica 1x (dedup) e sai sem reiniciar.
    `acao()` troca o reinicio padrao, `aviso` o texto de sucesso e `avisar_falha()` o aviso de falha;
    `ao_avisar(entregue)` recebe se o aviso chegou. `aviso` pode ser funcao, lida depois da acao."""
    def avisar(msg):
        entregue = notify_owner(msg)
        if ao_avisar:
            ao_avisar(entregue)
        return entregue

    recents = recent_restarts(state, now, window_min)
    state["restarts"] = recents  # state ja podado

    if len(recents) >= max_restarts:
        # Cap estourado: NAO reinicia. Notifica o dono 1x por estouro (dedup por flag).
        if not state.get("storm_notified") and avisar(
                f"🚨 Watchdog DG Claw: a sessao viva caiu/travou de novo, mas ja reiniciei "
                f"{len(recents)}x na ultima ~{window_min}min (cap atingido). NAO vou ficar "
                f"reiniciando em loop. Precisa de olho manual (servico: {service})."
        ):  # aviso que nao saiu e tentado de novo na proxima rodada
            state["storm_notified"] = True
            save_state(state_path, state)
        return Tentativa("cap", f"cap atingido ({len(recents)}/{max_restarts} em {window_min}min) — NAO reiniciei")

    state["restarts"].append(now.isoformat())  # a vaga no teto e gravada ANTES da acao
    if not save_state(state_path, state):
        state["restarts"].pop()
        return Tentativa("sem_registro", f"NAO reiniciei ({reason}): nao consegui gravar o estado, e sem ele o teto "
                                         f"de reinicios nao vale")

    ok, erro = acao() if acao else do_restart(service)
    if ok is None or ok == JA_SAIU:  # o runner conferiu na hora e nao parou nada: nao conta no cap nem vira aviso
        state["restarts"].pop()
        save_state(state_path, state)
        return Tentativa("saiu" if ok == JA_SAIU else "recusado", f"NAO reiniciei: {erro}")
    state["storm_notified"] = False  # tem folga de novo -> rearma o aviso de storm
    save_state(state_path, state)

    if ok:
        avisar((aviso() if callable(aviso) else aviso) or (
            f"🔧 Watchdog DG Claw: a sessao viva {reason} — reiniciei {service} "
            f"automaticamente ({len(state['restarts'])}/{max_restarts} na janela de {window_min}min). "
            f"Se voce mandou msg e nao respondeu, reenvia."
            f"{' Ainda nao confirmei que ele voltou: confiro na proxima rodada.' if erro else ''}"
        ))
        contagem = f"{len(state['restarts'])}/{max_restarts}"
        if ok == INCERTO:
            return Tentativa("incerto", f"pedi o reinicio e nao tive resposta ({reason}: {erro}), tentativa {contagem}")
        return Tentativa("aceito", f"reiniciei ({reason}) — {contagem}")
    FALHAS.append(f"restart FALHOU ({reason}): {erro}")
    if avisar_falha:
        avisar_falha()
    else:
        avisar(
            f"🚨 Watchdog DG Claw: a sessao viva {reason} e o reinicio automatico FALHOU "
            f"({erro[:160]}). Precisa de olho manual."
        )
    return Tentativa("falhou", f"restart FALHOU ({reason}): {erro}")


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
    saida = _epoch_ms(card.get("ultimaSaidaEm"))
    if status == "working" and saida is not None and now_ms - saida >= _limites()["mudo"]:
        return None  # terminal mudo: quem cuida e a escada. Com o terminal redesenhando ela nao age, e o aviso fica aqui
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
    # Runner antigo, "idle" com a fila e o card parados: sem a marca `filaTravada` o vigia nao reinicia, so avisa. O
    # proprio card e a prova, sem transcript (vale no Codex).
    ociosa = None if f or _runner_novo(card) else fila_travada(card, now_ms)
    if ociosa:
        f = {"n": ociosa["n"], "idade_min": int((now_ms - ociosa["mais_antigo_em"]) / 60000.0),
             "status": _frase_status("idle"), "motivo": _frase_motivo(card.get("statusReason")),
             "mais_antigo_em": ociosa["mais_antigo_em"]}
    if not f:
        if card and state.pop("fila_parada_avisada", None) is not None:
            save_state(state_path, state)
        return False, "", diag
    # So com o transcript do Claude medido: no Codex (rollout nao lido aqui) ou sem medicao, um turno que
    # so escreve texto nao renova o card e o aviso sairia com o agente trabalhando. O travamento do
    # PreCompact e so do Claude.
    if not ociosa and (card.get("codexHome") or transcript_epoch is None):
        return False, "", diag
    if not ociosa and (now_ms / 1000.0 - transcript_epoch) / 60.0 <= limite:
        return False, "", diag  # o transcript ainda anda: ferramenta longa, nao fila presa
    resumo = (f"{f['n']} mensagem(ns) esperando ha {f['idade_min']} min com o agente "
              f"{f['status']} ({f['motivo']})")
    diag = dict(diag, estado="atencao", tipo="fila_parada", so_observou=True,
                frase=f"A fila esta parada: {resumo}.")
    incidente = int(f["mais_antigo_em"])
    if state.get("fila_parada_avisada") == incidente:
        return True, "fila parada, so observei (dono ja avisado)", diag
    nao = "Desta vez nao reiniciei o agente" if state.get("travamento") else "Nao reiniciei o agente por conta propria"
    if notify_owner(f"⚠️ Watchdog DG Claw: {resumo}. {nao}. "
                    f"Se ele nao estiver respondendo, da para reiniciar pelo botao Reiniciar do painel."):
        state["fila_parada_avisada"] = incidente
        save_state(state_path, state)
        return True, "fila parada, so observei e avisei o dono", diag
    return True, "fila parada, so observei (aviso NAO saiu, tento de novo na proxima rodada)", diag


# ─── travamento: um incidente, uma escada ────────────────────────────────────

def _epoch_ms(valor):
    """Numero utilizavel como epoch em ms, ou None. A comparacao recusa NaN, infinito e inteiro gigante."""
    ok = isinstance(valor, (int, float)) and not isinstance(valor, bool) and 0 < valor < 1e14
    return valor if ok else None


def _itens_da_fila(card) -> list:
    """(em, id) de cada pedido do `naFila`."""
    fila = card.get("naFila")
    if not isinstance(fila, list):
        return []
    return [(em, i.get("id")) for em, i in ((_epoch_ms(i.get("em")), i) for i in fila if isinstance(i, dict))
            if em is not None]


def _ems_da_fila(card) -> list:
    return [em for em, _id in _itens_da_fila(card)]


_RE_ID_DO_PEDIDO = re.compile(r"[0-9a-f]{8}")  # o formato que a fila do runner gera


def _id_do_mais_antigo(itens):
    """O id do pedido mais antigo de uma lista (em, id), ou None."""
    validos = [(em, i) for em, i in itens if isinstance(i, str) and _RE_ID_DO_PEDIDO.fullmatch(i)]
    return min(validos)[1] if validos else None


def _duracao(minutos) -> str:
    h, m = divmod(max(0, int(minutos)), 60)
    if not h:
        return f"{m} min"
    return f"{h} h {m} min" if m else f"{h} h"


def fila_travada(card, now_ms: float):
    """O card mostra mensagens que nao estao sendo entregues? Devolve {n, desde, mais_antigo_em, id,
    pode_reiniciar} (epoch ms; `id` e o do pedido mais antigo) ou None. Dois sinais: o `filaTravada` do runner e, como rede independente dele,
    o agente "idle" com a fila e o card parados. So o runner sabe se ha subagente trabalhando: sem um
    `podeReiniciar` verdadeiro dele a escada espera DGCLAW_TRAVADA_FORCA_MIN."""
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
    vistos = _itens_da_fila(card)
    if _epoch_ms(ft.get("maisAntigoEm")):
        vistos.append((ft["maisAntigoEm"], ft.get("maisAntigoId")))
    return {"n": n, "desde": desde if travada else mais_antigo, "mais_antigo_em": mais_antigo,
            "id": _id_do_mais_antigo(vistos), "pode_reiniciar": ft.get("podeReiniciar") is True}


def _limites() -> dict:
    """Os prazos da escada, em ms."""
    return {nome: env_int(var, padrao) * 60000 for nome, var, padrao in (
        ("travada", "DGCLAW_FILA_TRAVADA_MIN", 3), ("forca", "DGCLAW_TRAVADA_FORCA_MIN", 15),
        ("mudo", "DGCLAW_MUDO_MIN", 10), ("prova", "DGCLAW_PROVA_MIN", 10))}


def _ultima_atividade(card):
    """O mais recente entre a saida do terminal e o evento do agente; None sem a medida do terminal."""
    saida = _epoch_ms(card.get("ultimaSaidaEm"))
    return None if saida is None else max(saida, _epoch_ms(card.get("ultimoEventoEm")) or 0)


def _trabalhando(card, now_ms: float) -> bool:
    """"working" com atividade: o CLI redesenha o tempo todo enquanto trabalha. Sem a medida, vale o status."""
    if not isinstance(card, dict) or card.get("status") != "working":
        return False
    ativo = _ultima_atividade(card)
    return ativo is None or now_ms - ativo < _limites()["mudo"]


def sinal_de_travamento(card, diag, poke_em, now_ms: float, visto=None):
    """O primeiro sinal de que o agente parou de processar: {tipo, desde, pode, fila} ou None. `pode` e o
    podeReiniciar da fila travada; nos outros sinais quem confere isso e a trava do runner, na hora. `visto`: a ultima
    resposta que o diagnostico leu. Fora a fila, resposta no card posterior a referencia do sinal o descarta."""
    status = card.get("status") if isinstance(card, dict) else None
    if status == "waiting_input":
        return None  # quem espera ali e a pessoa
    t = fila_travada(card, now_ms)
    if t:
        return {"tipo": "fila", "desde": t["desde"], "pode": t["pode_reiniciar"], "fila": t}
    limite = _limites()["mudo"]
    saida = _ultima_atividade(card) if status == "working" else None
    ems = _ems_da_fila(card) if saida is not None else []
    ref = None
    # Com card, so vale se o diagnostico leu a conversa que ele mostra: a pergunta sem resposta pode ser de outra.
    sem_resposta = diag.get("tipo") == "sem_resposta" and (
        not isinstance(card, dict) or bool(card.get("sessionId") and card["sessionId"] == diag.get("sessionId")))
    if ems and now_ms - saida > limite and now_ms - min(ems) > limite:
        n = card.get("naFilaTotal")
        sinal = {"tipo": "mudo", "desde": saida, "pode": True,
                 "fila": {"n": n if isinstance(n, int) and n > 0 else len(ems), "mais_antigo_em": min(ems),
                          "id": _id_do_mais_antigo(_itens_da_fila(card))}}
    # Turno aceito que nunca termina, sem fila (so runner novo): nem saida no terminal nem evento do agente.
    elif (_runner_novo(card) and saida is not None and not ems and not card.get("naFilaTotal")
          and now_ms - saida > limite):
        sinal = {"tipo": "mudo", "desde": saida, "pode": True, "fila": None}
    # No runner antigo sem a saida do terminal, o "working" sozinho nao desmente o transcript parado.
    elif _trabalhando(card, now_ms) and not (
            (sem_resposta or poke_em is not None) and saida is None and not _runner_novo(card)):
        return None
    elif sem_resposta:
        dt = _data(diag.get("desde"))
        sinal = {"tipo": "sem_resposta", "desde": dt.timestamp() * 1000 if dt else now_ms, "pode": True, "fila": None}
        # A referencia e a resposta que o diagnostico viu (sem ela, a pergunta). Nao se compara com a pergunta quando
        # ha a resposta, porque a 2a pergunta pode ter chegado durante o turno da 1a.
        lida = _data(visto) or dt
        ref = lida.timestamp() * 1000 if lida else None
    elif poke_em is not None:
        sinal = {"tipo": "poke", "desde": poke_em * 1000, "pode": True, "fila": None}
    else:
        return None
    resposta = _epoch_ms(card.get("ultimaRespostaEm")) if isinstance(card, dict) else None
    return None if resposta and resposta > round(ref or sinal["desde"]) else sinal


def _na_hora(sinal, now_ms: float, lim: dict) -> bool:
    """O sinal ja tem idade para reiniciar."""
    idade = now_ms - sinal["desde"]
    return idade >= lim["forca"] or (sinal["pode"] and idade >= lim["travada"])


def _pedido_em(sinal) -> float:
    """Quando chegou o pedido mais recente do sinal: no sem_resposta, `desde` e o do primeiro que ficou parado."""
    return max(sinal["desde"], sinal.get("ultimo") or 0)


def _nada_depois_do_passo(inc: dict, sinal) -> bool:
    """Nenhum trabalho novo desde o passo. A pergunta de antes segue sem resposta no transcript da conversa retomada."""
    return not sinal or (sinal["tipo"] in ("sem_resposta", "poke") and _pedido_em(sinal) <= (inc.get("passo_em") or 0))


def proximo_passo(inc: dict, f: dict, now_ms: float, lim: dict) -> str:
    """Funcao pura: o que fazer com o incidente agora. `f` sao os fatos da rodada (ver cuidar_do_travamento).
    Devolve voltou, encerrar, adiar, esperar, reiniciar, sonda, sessao_nova ou desistir."""
    passo, sinal = inc.get("passo"), f["sinal"]
    # A PROVA: um turno que terminou normal depois do passo. Sem passo nenhum, so com o sinal tambem sumido.
    if f["prova_em"] and f["prova_em"] > (inc.get("passo_em") or inc["desde"]) and (passo or not sinal) \
            and not f["bloqueado"]:  # sem login agora, a resposta de antes nao anuncia volta
        return "voltou"
    if not sinal and not passo and not inc.get("avisado") and not inc.get("volta_devida"):
        return "encerrar"  # nada foi feito nem dito: fecha calado
    if f["bloqueado"] or f["status"] == "waiting_input":
        return "adiar"
    if passo == "desistiu" or (passo and not f["ligado"]):  # desligado: depois do passo, so observa
        return "esperar"
    if not passo:
        # Adiado por erro (`sondar`): primeiro a sonda; o reinicio so depois do prazo da prova dela.
        if inc.get("sondar"):
            if not inc.get("sonda_em"):
                if f["ligado"] and f["pronto"] and inc.get("sonda_falhas", 0) < 3:
                    return "sonda"
                # Ocupado, a sonda ainda nao pode sair: espera um prazo desde o adiamento (mudo nunca fica pronto).
                if (f["ligado"] and not f["pronto"] and sinal and sinal["tipo"] != "fila"
                        and now_ms - (inc.get("prazo_em") or 0) < lim["prova"]):
                    return "esperar"
            elif now_ms - inc["sonda_em"] < lim["prova"]:
                return "esperar"
        # A trava sumiu sem resposta e o dono espera noticia: a sonda da o desfecho.
        if not sinal and (inc.get("volta_devida") or inc.get("avisado")) and f["ligado"]:
            falhas = inc.get("sonda_falhas", 0)
            if inc.get("sonda_em"):
                return "desistir" if now_ms - inc["sonda_em"] >= lim["prova"] and not f["trabalhando"] else "esperar"
            return "desistir" if falhas >= 3 else "sonda" if f["pronto"] else "esperar"
        if not (sinal and _na_hora(sinal, now_ms, lim)):
            return "esperar"
        # Travou logo depois de um reinicio na mesma conversa: reiniciar de novo nao resolve.
        return "sessao_nova" if f.get("recaiu") else "reiniciar"
    if not inc.get("sonda_em"):
        falhas = inc.get("sonda_falhas", 0)
        if f["pronto"] and falhas < 3:
            return "sonda"
        if falhas and _nada_depois_do_passo(inc, sinal):
            # A pergunta nunca chegou: falta de resposta nao prova nada. Esgotadas as tentativas e o prazo, pede que
            # alguem confira, sem trocar a conversa.
            vencido = now_ms - (inc.get("prazo_em") or inc["passo_em"]) >= lim["prova"]
            return "desistir" if falhas >= 3 and vencido and not f["trabalhando"] else "esperar"
    if now_ms - (inc.get("prazo_em") or inc["passo_em"]) < lim["prova"] or f["trabalhando"]:
        return "esperar"
    return "sessao_nova" if passo == "reiniciado" else "desistir"


def _recaiu(card, sinal) -> bool:
    """A trava comecou ate 5 min depois de um reinicio que retomou a mesma conversa (`reiniciadoEm` do card)."""
    em = _epoch_ms(card.get("reiniciadoEm"))
    return bool(sinal and em) and em <= sinal["desde"] <= em + 5 * 60000


def _erro_vigente(card, sinal, now_ms: float) -> bool:
    """O ultimo turno acabou ha menos de 60 min em erro que reiniciar nao resolve. Com mensagem parada na fila a
    escada segue."""
    erro = card.get("ultimoErro") if isinstance(card, dict) else None
    if not isinstance(erro, dict) or erro.get("categoria") not in ("login", "limite", "sobrecarga"):
        return False
    em = _epoch_ms(erro.get("em"))
    return bool(em) and now_ms - em < 60 * 60000 and not (sinal and sinal["tipo"] == "fila")


def _vistos(card) -> str:
    """A conversa e a ultima resposta que o vigia viu (runner novo): se uma delas mudou ate a acao, ele se recuperou ou
    ja e outra conversa, e o runner nao mexe."""
    atual = card.get("conversa")
    conversa = f"&seConversa={urllib.parse.quote(atual, safe='')}" if isinstance(atual, str) and atual else ""
    return f"{conversa}&seResposta={int(_epoch_ms(card.get('ultimaRespostaEm')) or 0)}"


def _runner_novo(card) -> bool:
    """Runner que publica a identidade da conversa (e, com ela, a prova) e confere as travas. So com ele ha escada."""
    return isinstance(card, dict) and "conversa" in card


def _pedir_conversa(state, card) -> str:
    """O id da conversa nova, escolhido ANTES da acao: se ela abrir uma (mesmo sem a resposta chegar), o card mostra
    este. Quem chama grava o state."""
    nova = uuid.uuid4().hex
    inc = _incidente(state)
    if inc is not None:
        atual = card.get("conversa") if isinstance(card, dict) else None
        if atual and atual == inc.get("conversa_pedida"):  # a da acao anterior, ainda nao conferida
            inc["conversa"] = atual
        inc["conversa_pedida"] = nova
    return nova


def _sem_confirmacao(nome: str) -> str:
    return (f"⚠️ {nome} parou de responder. Pedi o reinício, mas ainda não confirmei que ele voltou: confiro na "
            f"próxima rodada.")


def _trava(card, sinal, forcar: bool) -> str:
    """A condicao que o runner confere no instante da acao."""
    ft = card.get("filaTravada")
    desde = _epoch_ms(ft.get("desde")) if isinstance(ft, dict) else None
    if card.get("status") == "working":
        trava = f"seMudoHa={_limites()['mudo']}"
    elif desde is not None:
        trava = f"seFilaTravada={int(desde)}"
    else:
        trava = "seOcioso=1"
    if forcar:
        trava += "&forcar=1"
    trava += _vistos(card)
    pedido = sinal["fila"]["id"] if sinal and sinal["fila"] else None
    # O runner so age se essa mensagem ainda espera: o dono pode te-la retirado entre a leitura e o pedido.
    return trava + (f"&seEspera={pedido}" if pedido else "")


def gravar_escada(logs_dir: Path, state: dict, passo: str, desde_ms: float) -> None:
    """<logs>/escada.json, o que o host le para avisar o Admin. So valores de lista fechada, nenhum texto livre. `n`
    so cresce, mesmo se o state for perdido. O que nao foi gravado fica em `escada_devida` para a proxima rodada, e o
    que foi gravado sem o state ser salvo (queda no meio) e reconhecido e nao vira outro recado."""
    destino = logs_dir / "escada.json"
    desde = datetime.fromtimestamp(desde_ms / 1000.0, timezone.utc).isoformat()
    gravado = {}
    try:
        f = inject._abrir_regular(destino)  # o agente escreve nesta pasta: nem link, nem FIFO, nem arquivo enorme
        if f is None:
            raise OSError
        with f:
            bruto = f.read(4097)
        if len(bruto) > 4096:
            raise ValueError
        gravado = json.loads(bruto)
        anterior = gravado.get("n")
    except (OSError, ValueError, AttributeError):
        anterior = 0
    if isinstance(anterior, int) and anterior > (state.get("escada_n") or 0) and gravado.get("passo") == passo \
            and gravado.get("desde") == desde:
        state["escada_n"] = anterior
        state.pop("escada_devida", None)
        return
    n = max([v for v in (anterior, state.get("escada_n")) if isinstance(v, int)] + [0]) + 1
    state["escada_n"] = n
    try:
        logs_dir.mkdir(parents=True, exist_ok=True)
        tmp = logs_dir / "escada.json.tmp"
        tmp.write_text(json.dumps({"versao": 1, "passo": passo, "em": datetime.now(timezone.utc).isoformat(),
                                   "desde": desde, "n": n}))
        tmp.replace(destino)
        state.pop("escada_devida", None)
    except OSError as e:
        state["escada_devida"] = [passo, desde_ms]
        FALHAS.append(f"nao consegui gravar escada.json em {logs_dir}: {e}")


def _incidente(state: dict):
    """O incidente aberto. O estado de uma versao anterior (`fila_travada`) e descartado."""
    state.pop("fila_travada", None)
    inc = state.get("travamento")
    return inc if isinstance(inc, dict) and _epoch_ms(inc.get("desde")) else None


def _sem_prova(state: dict, state_path: Path) -> bool:
    """Incidente aberto, ou conversa trocada pelo dono que ainda nao mostrou uma resposta normal."""
    trocada = state.get("troca_manual_em")
    if trocada:
        card = inject._bunker_estado() if inject.resolve_mode() == "bunker" else None
        if card is not None and (not _runner_novo(card) or (not card.get("ultimoErro")
                                 and (_epoch_ms(card.get("ultimaRespostaEm")) or 0) > trocada)):
            del state["troca_manual_em"]
            save_state(state_path, state)
    return _incidente(state) is not None or "troca_manual_em" in state


FALHOU = "falhou"  # fechar_pendente: o card mostra que o agente nao subiu


def _dar_passo(inc: dict, passo: str, em: float, prazo_em=None, contexto=False) -> None:
    """Registra o passo da escada. Um reinicio nao faz o passo andar para tras."""
    sonda_em = None
    if passo == "sessao_nova":
        sonda_em = em if contexto else None  # o recado de contexto que o runner entrega na conversa nova ja pede resposta: e a sonda
        if not inc.get("passo"):
            inc["sem_reinicio"] = True  # os avisos nao podem citar um reinicio que o vigia nao fez
    elif passo == "reiniciado":
        passo = inc.get("passo") or passo
    inc.update(passo=passo, passo_em=em, sonda_em=sonda_em, sonda_falhas=0, prazo_em=prazo_em, recusas=0)


def fechar_pendente(inc: dict, card, agora_ms: float):
    """O unico lugar que resolve um pedido sem resultado conhecido (vigia caido no meio ou resposta perdida). Confirma
    pelo card: um processo que subiu depois do pedido (`subiuEm`) e, na conversa nova, o id pedido. Card com erro e falha,
    mesmo com processo novo; processo novo que ja saiu, tambem. Sem isso o `pendente` fica ate DGCLAW_PROVA_MIN desde o pedido e entao e descartado.
    Devolve a acao confirmada, FALHOU ou None."""
    pedido = inc.get("pendente")
    if not pedido:
        return None
    acao, em = pedido["acao"], pedido["em"]
    card = card if isinstance(card, dict) else {}
    if inc.get("conversa") and card.get("conversa") not in (None, "", inc["conversa"], inc.get("conversa_pedida")):
        del inc["pendente"]  # outra conversa: quem trocou foi o dono, e o processo novo nao e resultado deste pedido
        return None
    abriu = acao != "sessao_nova" or bool(inc.get("conversa_pedida")) and card.get("conversa") == inc["conversa_pedida"]
    subiu = _epoch_ms(card.get("subiuEm")) or 0
    # Subiu e saiu (`resumable`, `stopped`) so e falha com o processo novo: antes disso o card pode ser o de antes do pedido.
    falhou = card.get("status") == "errored" or (card.get("status") in ("resumable", "stopped") and subiu >= em)
    if abriu and subiu >= em and not falhou:
        del inc["pendente"]
        _dar_passo(inc, acao, em, prazo_em=agora_ms, contexto=pedido.get("contexto") is True)  # a prova conta desde o pedido; o prazo, de agora
        return acao
    if falhou or agora_ms - em >= _limites()["prova"]:
        del inc["pendente"]
    return FALHOU if falhou else None


def _com_confirmacao(inc: dict, pedir, confirmada: list):
    """A acao no runner novo seguida da releitura do card: com 2xx ou sem resposta, o passo so vale confirmado por ele.
    A acao confirmada entra em `confirmada`; sem isso, `pendente` fica para a rodada seguinte."""
    def executar():
        ok, erro = pedir()
        if ok is True or ok == INCERTO:
            achado = fechar_pendente(inc, inject._bunker_estado(), time.time() * 1000)
            if achado == FALHOU:
                return False, "o agente ficou com erro e nao subiu"
            if achado:
                confirmada.append(achado)
                return True, erro  # o card confirmou: a resposta perdida nao importa mais
        return ok, erro
    return executar


def _registrando(acao, gravar, desfazer=lambda: None):
    """A acao seguida do registro dela. O attempt_restart salva o state antes de avisar o dono: uma queda no meio do aviso
    nao perde o recado ao Admin nem repete o reinicio."""
    def executar():
        ok, erro = acao()
        if ok is True or ok == INCERTO:
            gravar()
        else:
            desfazer()
        return ok, erro
    return executar


def texto_da_volta(minutos, retidas, esperando=False) -> str:
    """O aviso de volta. Pedido retido sem confirmacao pode ja ter sido atendido, e o que `esperando` ainda vai ser entregue:
    reenviar repetiria."""
    inicio = f"✅ Tive um problema e fiquei sem responder por cerca de {_duracao(minutos)}. Já voltei. "
    if not isinstance(retidas, int) or isinstance(retidas, bool) or retidas <= 0:
        if esperando:
            return inicio + "Ainda estou respondendo as mensagens que ficaram na fila: não precisa reenviar."
        return inicio + "Se faltou responder alguma coisa, me reenvie, por favor."
    if retidas == 1:
        return inicio + "1 mensagem ficou retida: confira na conversa se foi atendida antes de reenviar."
    return inicio + f"{retidas} mensagens ficaram retidas: confira na conversa se foram atendidas antes de reenviar."


def _diag_da_fila(diag, t, desde_ms: float, now_ms: float) -> dict:
    """O saude.json enquanto as mensagens nao sao entregues."""
    quantas = f"{t['n']} mensagem esperando" if t["n"] == 1 else f"{t['n']} mensagens esperando"
    return dict(diag, estado="inativo", tipo="fila_travada", recomendacao="reiniciar", trecho=None,
                desde=datetime.fromtimestamp(desde_ms / 1000.0, timezone.utc).isoformat(),
                frase=f"O agente parou de receber mensagens: {quantas}, a mais antiga há "
                      f"{_duracao((now_ms - t['mais_antigo_em']) / 60000.0)}.")


def reiniciar_simples(sinal, diag, ctx):
    """Sem a escada (modo classico, card do Bunker, runner antigo): o sinal leva ao reinicio com o teto e ao aviso de
    que reiniciou. Sem sonda, sem conversa nova e sem prometer volta. Mesmo retorno de cuidar_do_travamento."""
    if not sinal:
        return False, "", diag
    state, now_ms = ctx["state"], time.time() * 1000
    fila = bool(sinal["fila"])
    if fila:
        diag = _diag_da_fila(diag, sinal["fila"], sinal["desde"], now_ms)
    # Sinal anterior ao ultimo reinicio: ja foi tratado (a pergunta segue sem resposta no transcript).
    # A mesma marca de fila ainda no card, vencido o prazo da prova: aquele pedido nao pegou, e vai outro (dentro do teto).
    ultimo = state.get("reinicio_simples_em", 0)
    nao_pegou = sinal["tipo"] == "fila" and now_ms - ultimo >= _limites()["prova"]
    if (_pedido_em(sinal) <= ultimo and not nao_pegou) or not _na_hora(sinal, now_ms, _limites()):
        return fila, "travamento: aguardando", diag
    if ctx["auto_recovery"] == "off":
        return True, observe_only(ctx["service"], "parou de responder", state, ctx["state_path"]), diag
    trava = f"seFilaTravada={int(sinal['desde'])}" if sinal["tipo"] == "fila" else None

    state["reinicio_simples_em"] = now_ms  # salvo pelo attempt_restart antes do pedido: uma queda no meio nao o repete
    t = attempt_restart(ctx["service"], "parou de responder", state, ctx["state_path"], ctx["now"], ctx["max_restarts"],
                        ctx["window_min"], acao=_registrando(
                            lambda: do_restart(ctx["service"], trava),
                            lambda: gravar_escada(ctx["logs_dir"], state, "reiniciado", sinal["desde"]),
                            lambda: state.update(reinicio_simples_em=ultimo)),
                        # Com fila, o pedido ainda pode ser entregue depois da subida: mandar reenviar o duplicaria.
                        aviso=f"⚠️ {env('DGCLAW_NAME') or ctx['slug']} parou de receber mensagens e pedi o reinício. "
                              f"Confira na conversa se as mensagens foram atendidas antes de reenviar."
                        if fila else None)
    if t.estado not in ("aceito", "incerto"):
        state["reinicio_simples_em"] = ultimo
        save_state(ctx["state_path"], state)
    # Recusa ja na idade de forcar (um rascunho no terminal basta): sem este aviso a fila pararia calada.
    if (t.estado == "recusado" and sinal["tipo"] == "fila" and now_ms - sinal["desde"] >= _limites()["forca"]
          and state.get("recusa_fila_avisada") != sinal["desde"]
          and notify_owner(f"⚠️ {env('DGCLAW_NAME') or ctx['slug']} parou de receber mensagens e não consegui "
                           f"reiniciar. Olhe a conversa dele, por favor.")):
        state["recusa_fila_avisada"] = sinal["desde"]
        save_state(ctx["state_path"], state)
    return True, f"travamento: {t.veredito}", diag


def _volta_vale(v) -> bool:
    return isinstance(v, dict) and time.time() * 1000 - (_epoch_ms(v.get("em")) or 0) <= 24 * 3600 * 1000


def entregar_volta(state: dict, state_path: Path, card: dict) -> None:
    """O aviso de volta ja provada fica no state ate sair, por ate um dia. O incidente fecha sem esperar por ele: com o
    canal do dono fora do ar o resto da rodada segue. Uma trava nova o leva junto (`volta_devida`)."""
    v = state.get("volta_a_avisar")
    if not isinstance(v, dict):
        return
    # A orientacao de reenvio e a do card de agora: a fila pode ter mudado desde a volta.
    if not _volta_vale(v) or notify_owner(texto_da_volta(v.get("minutos") or 0, card.get("retidosIncertos"),
                                            bool(card.get("naFilaTotal") or card.get("reciboPendente")
                                                 or card.get("status") in ("working", "waiting_input")))):
        del state["volta_a_avisar"]
    save_state(state_path, state)


def cuidar_do_travamento(card, sinal, diag, ctx, bloqueado=False):
    """A escada (so runner novo): reiniciar, provar, conversa nova, desistir. Nenhum aviso leva texto de mensagem nem
    conteudo de tela. Devolve (ha_incidente, veredito, diag_para_a_saude)."""
    state, state_path = ctx["state"], ctx["state_path"]
    now_ms = time.time() * 1000
    nome = env("DGCLAW_NAME") or ctx["slug"]
    inc = _incidente(state)
    if inc is None:
        if not sinal:
            if not bloqueado and not _erro_vigente(card, None, now_ms):  # sem poder responder agora, a noticia espera
                entregar_volta(state, state_path, card)
            return False, "", diag
        inc = state["travamento"] = {"desde": sinal["desde"], "tipo": sinal["tipo"], "passo": None,
                                     "conversa": card.get("conversa"),
                                     "volta_devida": _volta_vale(state.pop("volta_a_avisar", None))}
    respondeu = _epoch_ms(card.get("ultimaRespostaEm")) or 0  # vale mesmo com um erro depois: separa os dois incidentes
    if sinal and not inc.get("pendente") and (inc.get("passo_em") or inc["desde"]) < respondeu < sinal["desde"]:
        # Respondeu e travou de novo antes desta rodada: e outro incidente, e o dono ainda espera o aviso de volta.
        inc = state["travamento"] = {"desde": sinal["desde"], "tipo": sinal["tipo"], "passo": None,
                                     "conversa": card.get("conversa"), "avisado": inc.get("avisado"),
                                     "volta_devida": bool(inc.get("passo") or inc.get("volta_devida"))}
    if sinal and sinal["fila"]:
        pedido = sinal["fila"]["id"]
        if pedido and pedido != inc.get("fila_id"):  # outro pedido na frente: as recusas eram do anterior
            if inc.get("fila_id"):
                inc["recusas"] = 0
            inc["fila_id"] = pedido

    lim = _limites()
    status = card.get("status")
    em_erro = _erro_vigente(card, sinal, now_ms)
    fatos = {
        "sinal": sinal, "status": status, "bloqueado": bloqueado or em_erro,
        # Com `ultimoErro` no card o erro e o fato mais novo da conversa (resposta normal o apaga): nao ha prova.
        "prova_em": None if card.get("ultimoErro") else _epoch_ms(card.get("ultimaRespostaEm")),
        "ligado": ctx["auto_recovery"] != "off",
        "trabalhando": _trabalhando(card, now_ms),
        "pronto": status == "idle" and card.get("filaTravada") is None and not card.get("naFilaTotal"),
        "recaiu": _recaiu(card, sinal),
    }
    acao = proximo_passo(inc, fatos, now_ms, lim)
    if inc.get("pendente") and acao != "voltou":
        acao = "esperar"  # o pedido anterior ainda nao foi confirmado nem venceu
    atual = card.get("conversa")
    if not atual:
        if inc.get("conversa"):
            acao = "esperar"  # o card deixou de dizer qual e a conversa: nao age no escuro
    elif atual == inc.get("conversa_pedida"):
        inc["conversa"] = atual
    elif not inc.get("conversa"):
        acao = "encerrar"  # nao se sabe de que conversa era o incidente
    elif atual != inc["conversa"]:  # trocou sem ser por acao do vigia: foi o dono, e o incidente era da anterior
        provou = respondeu > (inc.get("passo_em") or inc["desde"])  # um erro depois dela nao apaga a resposta
        # Respondeu na conversa nova, mas agora ha bloqueio (sem login): espera ele acabar para dizer que voltou.
        acao = "encerrar" if not provou else "esperar" if fatos["bloqueado"] else "voltou"
        if not provou:  # fechar pela troca nao prova resposta: o "ativo" segue segurado ate haver uma
            state["troca_manual_em"] = now_ms

    def fechar(veredito):
        state.pop("travamento", None)
        save_state(state_path, state)
        return False, veredito, diag

    if acao == "voltou":
        do_passo = inc.get("passo") or inc.get("volta_devida")
        if do_passo:  # o Admin soube do passo anterior
            gravar_escada(ctx["logs_dir"], state, "voltou", inc["desde"])
        if do_passo or inc.get("avisado"):  # o aviso do passo pode nao ter saido: este basta para o dono saber dos dois
            state["volta_a_avisar"] = {"em": now_ms, "minutos": (now_ms - inc["desde"]) / 60000.0}
        fechado = fechar("voltou a responder")
        entregar_volta(state, state_path, card)
        return fechado
    if acao == "encerrar":
        return fechar("incidente encerrado sem aviso")

    def avisar_uma_vez(chave, msg):
        if not inc.get(chave) and notify_owner(msg):
            inc[chave] = inc["avisado"] = True

    def entregue(ok):
        if ok:
            inc["avisado"] = True

    if acao == "adiar":
        inc["prazo_em"] = now_ms
        if em_erro:  # passado o prazo do erro, a sonda sai de novo
            inc.update(sonda_em=None, sonda_falhas=0)
            if not inc.get("passo"):
                inc["sondar"] = True
        veredito = "travamento: esperando (o agente aguarda o dono ou ha erro que reiniciar nao resolve)"
    elif acao == "esperar":
        veredito = f"travamento: aguardando ({inc.get('passo') or 'sem passo ainda'})"
    elif acao == "sonda":
        entrega = reinicio.sonda("seOcioso=1" + _vistos(card), conversa_nova=inc["passo"] == "sessao_nova")
        if entrega == "falhou":
            inc["sonda_falhas"] = inc.get("sonda_falhas", 0) + 1
            veredito = f"travamento: a sonda NAO foi entregue ({inc['sonda_falhas']}/3)"
        else:  # o prazo da prova conta daqui, e nao do passo
            inc["sonda_em"] = inc["prazo_em"] = time.time() * 1000
            veredito = "travamento: sonda " + ("enviada" if entrega == "entregue" else "sem confirmacao de entrega")
    elif acao == "desistir":
        inc["sem_entrega"] = _nada_depois_do_passo(inc, sinal) and not inc.get("sonda_em") and inc.get("sonda_falhas", 0) >= 3
        inc["ate_onde"] = inc["passo"]
        inc["passo"] = "desistiu"
        gravar_escada(ctx["logs_dir"], state, "desistiu", inc["desde"])
        save_state(state_path, state)
        veredito = "travamento: desisti, precisa de alguem"
    elif ctx["auto_recovery"] == "off":
        avisar_uma_vez("avisado_off", f"⚠️ {nome} parou de responder. O reinício automático está desligado, então "
                                      f"não reiniciei: use o botão Reiniciar do painel.")
        veredito = "travamento: auto-recovery=off, so observei"
    else:  # reiniciar ou sessao_nova
        idade = now_ms - inc["desde"]
        # So forca quem ja disse que nao pode: a fila sem podeReiniciar, ou a trava que o runner recusou. Forcar de
        # primeira mataria um comando em segundo plano (um sem_resposta ja nasce com mais de 10 min).
        forcar = idade >= lim["forca"] and bool(inc.get("recusas")
                                                or (sinal and sinal["tipo"] == "fila" and not sinal["pode"]))
        trava = _trava(card, sinal, forcar)
        passo = "reiniciado" if acao == "reiniciar" else "sessao_nova"
        nova = _pedir_conversa(state, card)
        # Runner antigo ignora o contexto=1 e nao entrega recado nenhum: a prova segue pedida pela sonda de sempre.
        contexto = "reiniciadoEm" in card
        if acao == "reiniciar":
            executar = lambda: do_restart(ctx["service"], trava, nova)  # noqa: E731
        else:
            executar = lambda: _resultado(reinicio.sessao_nova(  # noqa: E731
                "watchdog: sem resposta depois do reinicio", trava, conversa=nova, contexto=contexto))
        nao_deu = (f"⚠️ {nome} parou de responder. Tentei reiniciar e não foi possível agora. Se continuar, use o "
                   f"botão Reiniciar do painel.")
        inc["pendente"] = {"acao": passo, "em": time.time() * 1000, "contexto": contexto}  # gravado pelo attempt_restart antes do pedido
        confirmada = []

        def registrar():
            if confirmada:
                gravar_escada(ctx["logs_dir"], state, passo, inc["desde"])

        t = attempt_restart(
            ctx["service"], "parou de responder", state, state_path, ctx["now"], ctx["max_restarts"],
            ctx["window_min"], acao=_registrando(_com_confirmacao(inc, executar, confirmada), registrar), ao_avisar=entregue,
            aviso=lambda: f"⚠️ {nome} parou de responder. Estou reiniciando e aviso aqui quando voltar."
            if confirmada else _sem_confirmacao(nome),
            avisar_falha=lambda: avisar_uma_vez("avisado_recusa", nao_deu))
        if t.estado not in ("aceito", "incerto"):  # nada a confirmar
            inc.pop("pendente", None)
        if t.estado == "recusado":  # "saiu" nao conta: o que o vigia viu mudou, nao e motivo para forcar
            inc["recusas"] = inc.get("recusas", 0) + 1
            if inc["recusas"] >= 2:
                avisar_uma_vez("avisado_recusa", nao_deu)
        veredito = f"travamento ({passo}): {t.veredito}"
    if inc.get("passo") == "desistiu":
        depois = {"reiniciado": " mesmo depois de reiniciar",
                  "sessao_nova": " mesmo depois de abrir uma conversa nova" if inc.get("sem_reinicio")
                  else " mesmo depois de reiniciar e abrir uma conversa nova"}.get(inc.get("ate_onde"), "")
        avisar_uma_vez("avisado_desistiu",
                       f"⚠️ Não consegui confirmar que {nome} voltou a responder. É bom alguém conferir."
                       if inc.get("sem_entrega") else
                       f"🚨 {nome} continua sem responder{depois}. É preciso que alguém olhe.")
    save_state(state_path, state)

    if sinal and sinal["fila"]:
        diag = _diag_da_fila(diag, sinal["fila"], inc["desde"], now_ms)
    elif diag.get("estado") == "ativo":
        # Sem prova ninguem (nem o host, que le o saude.json) pode tratar o agente como saudavel.
        diag = dict(diag, estado="indeterminado",
                    frase="Ainda não há prova de que ele voltou a responder.")
    return True, veredito, diag


def cuidar_da_sessao_grande(card, ctx):
    """Conversa acima do teto vai para uma nova num momento ocioso, antes de travar. Nao e travamento: nao conta no
    teto de reinicios nem avisa o dono. Devolve o veredito ou None."""
    teto = env_int("DGCLAW_SESSAO_TETO_MB", 30)
    if teto <= 0 or ctx["auto_recovery"] == "off" or not _runner_novo(card) or card.get("status") != "idle":
        return None
    tamanho = card.get("tamanhoDaConversa")
    # O mais recente dos dois: a conversa retomada renova o `updatedAt` e mantem o evento antigo.
    ultimo = max((v for v in (_epoch_ms(card.get(c)) for c in ("ultimoEventoEm", "updatedAt")) if v), default=None)
    if (card.get("ultimoErro") or {}).get("categoria") == "login" or _erro_vigente(card, None, time.time() * 1000):
        return None  # a conversa nova apagaria o erro do card e, com ele, o aviso de login ou a espera pelo limite
    if not isinstance(tamanho, (int, float)) or tamanho <= teto * 1024 * 1024 or ultimo is None:
        return None
    now_ms = time.time() * 1000
    if now_ms - ultimo <= env_int("DGCLAW_SESSAO_OCIOSO_MIN", 30) * 60000:
        return None
    trava = "seOcioso=1" + _vistos(card)
    nova = _pedir_conversa(ctx["state"], card)
    inc, confirmada = {"conversa_pedida": nova, "pendente": {"acao": "sessao_nova", "em": now_ms}}, []
    ok, motivo = _com_confirmacao(inc, lambda: _resultado(reinicio.sessao_nova(
        "watchdog: conversa acima do teto de tamanho", trava, conversa=nova)), confirmada)()
    if ok is None or ok == JA_SAIU:
        return None  # o runner viu que o estado mudou: fica para a proxima rodada
    if ok is not True:
        FALHAS.append(f"conversa nova por tamanho FALHOU: {motivo}")
        return f"conversa nova por tamanho FALHOU: {motivo}"
    if not confirmada:  # sem incidente nao ha o que deixar pendente: o Admin nao e avisado de troca nao vista
        return "pedi conversa nova por tamanho e o card ainda nao a mostra"
    gravar_escada(ctx["logs_dir"], ctx["state"], "sessao_grande", now_ms)
    save_state(ctx["state_path"], ctx["state"])
    return f"conversa acima de {teto} MB: abri uma nova"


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

    veneno = (tipo in ("recusa", "contexto") and estado == "inativo") or \
             (tipo == "sessao_caida" and diag.get("recomendacao") == "modo_seguro")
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
                                         ctx["max_restarts"], ctx["window_min"]).veredito
        aberto = _incidente(state)
        if aberto:  # a troca de conversa apagaria o id que confirmaria o pedido aberto: ele e descartado antes
            fechar_pendente(aberto, None, float("inf"))
        nova = _pedir_conversa(state, inject._bunker_estado() if inject.resolve_mode() == "bunker" else None)
        state["restarts"] = recents + [now.isoformat()]  # a vaga no teto e gravada ANTES da acao
        if not save_state(state_path, state):
            state["restarts"] = recents
            return True, f"{tipo}: NAO reiniciei em modo de seguranca: nao consegui gravar o estado"
        r = reinicio.reiniciar_seguro(f"{diag.get('frase')}", origem="watchdog", conversa=nova)
        if r.get("nadaFeito"):  # recusou antes de mexer: a vaga volta e o incidente segue pendente
            state["restarts"] = recents
            save_state(state_path, state)
            FALHAS.append(f"modo de seguranca automatico nao rodou: {r.get('motivo')}")
            return True, f"{tipo}: NAO reiniciei em modo de seguranca: {r.get('motivo')}"
        state["seguro_incidente"] = incidente
        state["seguro_em"] = now.isoformat()
        save_state(state_path, state)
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

    return False, ""


# ─── main ─────────────────────────────────────────────────────────────────────

def main() -> int:
    """Uma rodada. rc 1 quando alguma acao FALHOU (restart, aviso ao dono, gravar a saude),
    e o motivo vai para o Pulso: um watchdog que falha calado e o mesmo que nenhum."""
    try:
        logs_dir = resolve_logs_dir(resolve_workspace())
        logs_dir.mkdir(parents=True, exist_ok=True)
        # Uma rodada por vez: duas lendo o mesmo state passariam do teto de reinicios.
        with (logs_dir / ".watchdog.lock").open("a") as trava:
            try:
                fcntl.flock(trava, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                print("[watchdog] outra rodada em andamento", flush=True)
                return 0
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


def _conciliar_erro(card, diag, interno):
    """O erro "outro" do card com o que o diagnostico leu na mesma conversa. Devolve (card, tipo do diagnostico).
    Limite e sobrecarga vem do transcript, que tem o status HTTP (o hook nao tem). Login sem confirmacao do runner nem
    da sondagem e outro erro de acesso, como um 403 de modelo negado: reiniciar e sondar continuam valendo."""
    erro, tipo = card.get("ultimoErro"), diag.get("tipo")
    if not isinstance(erro, dict) or erro.get("categoria") != "outro" \
            or not card.get("sessionId") or card["sessionId"] != diag.get("sessionId"):
        return card, tipo
    if tipo in ("limite", "sobrecarga"):
        return dict(card, ultimoErro=dict(erro, categoria=tipo)), tipo
    return card, "erro_api" if tipo == "login" and not interno.get("origemLogin") else tipo


def _travamento_da_rodada(diag, ctx, poke_em=None, tratado=False):
    """A escada (ou, sem runner novo, o reinicio simples) na rodada. Quando ha o que dizer devolve o veredito (com
    saude.json e Pulso `saude` ja gravados); senao None. `tratado`: o diagnostico ja tem tratamento proprio."""
    bunker = inject.resolve_mode() == "bunker"
    card = inject._bunker_estado() if bunker else None
    if bunker and card is None:
        return None  # sem o card nao ha o que conferir
    novo, tipo = _runner_novo(card), diag.get("tipo")
    if novo and _respondeu_depois_do_login(ctx["state"], card):  # ja: a conversa nova zera a resposta no card
        ctx["state"].pop("sem_login_avisado")
        save_state(ctx["state_path"], ctx["state"])
    if novo:
        card, tipo = _conciliar_erro(card, diag, ctx.get("interno") or {})
    # Login, assinatura, recusa e contexto param tudo. Limite, sobrecarga e erro de API, no runner novo, quem decide
    # e o `ultimoErro` do card; sem ele, so o erro de API sem prova de desfecho deixa o reinicio livre.
    livres = ("limite", "sobrecarga", "erro_api") if novo else \
        (("sobrecarga", "erro_api") if ctx.get("erro_sem_prova") else ())
    # Recusa e contexto bloqueiam ja na carencia do modo de seguranca (tratado=False): outra conversa antes dele
    # deixaria a mensagem fora da quarentena.
    bloqueado = tipo in ("recusa", "contexto") or (tratado and tipo not in livres)
    visto = (ctx.get("interno") or {}).get("ultimoNormalEm")
    sinal = None if bloqueado else sinal_de_travamento(card, diag, poke_em, time.time() * 1000, visto)
    if sinal and sinal["tipo"] == "sem_resposta":
        recente = _data((ctx.get("interno") or {}).get("donoUltimoPedidoEm"))
        sinal["ultimo"] = recente.timestamp() * 1000 if recente else None
    if novo:
        ha, veredito, diag_travado = cuidar_do_travamento(card, sinal, diag, ctx, bloqueado)
        if ha and not sinal and not bloqueado:  # incidente aberto sem nada para agir: a fila parada ainda merece o aviso
            parada, v_fila, diag_fila = cuidar_da_fila_parada(card, diag, ctx, ultimo_turno_epoch(ctx["slug"]))
            if parada:
                veredito, diag_travado = f"{veredito}; {v_fila}", diag_fila
    else:
        ctx["state"].pop("travamento", None)  # incidente de um runner novo que foi trocado pelo antigo: nada o fecharia
        # So a marca do runner autoriza reiniciar por fila: a inferida pela idade o runner nao tem como conferir.
        ft = card.get("filaTravada") if card else None
        marca = _epoch_ms(ft.get("desde")) if isinstance(ft, dict) else None
        if sinal and sinal["tipo"] == "fila" and marca != sinal["desde"]:
            sinal = None
        if marca is None and ctx["state"].pop("recusa_fila_avisada", None) is not None:
            save_state(ctx["state_path"], ctx["state"])
        ha, veredito, diag_travado = reiniciar_simples(sinal, diag, ctx)
    if not ha or bloqueado:
        return None
    gravar_saude(ctx["logs_dir"], diag_travado, veredito, ctx["now"])
    pulso_write("saude", "erro" if diag_travado.get("estado") == "inativo" else "aviso",
                f"{diag_travado.get('estado')}/{diag_travado.get('tipo')}: {diag_travado.get('frase')}")
    return veredito


def turno_apos_poke(slug, session_dir, state):
    """Turno travado depois de um poke (nao ha `tmux capture-pane` aqui). Devolve (ultimo_turno, poke, poke_em):
    `poke_em` so vem quando o transcript esta mudo desde um poke ja maduro."""
    # O ultimo TURNO real, e nao o mtime do arquivo (linhas que nao sao turno renovam o
    # mtime). Sem turno legivel, cai no mtime de antes, que e melhor que nada.
    t_mtime = ultimo_turno_epoch(slug) or latest_transcript_mtime(session_dir)
    p_mtime = latest_poke_mtime(slug)
    if t_mtime is None or p_mtime is None:
        return t_mtime, p_mtime, None
    # Poke anterior ao ULTIMO RESTART nao conta como "trabalho em voo": o restart matou o
    # processo que ia processa-lo (keystroke perdido), mas o poke file segue em /tmp: sem
    # este gate o watchdog reinicia DE NOVO por causa do MESMO poke morto, em loop, ate
    # estourar o cap (storm de 01-03/07/2026: dezenas de episodios de 3 restarts + 🚨).
    ultimo_restart = 0.0
    for ts in state.get("restarts", []):
        try:
            ultimo_restart = max(ultimo_restart, datetime.fromisoformat(ts).timestamp())
        except Exception:
            continue
    # Sinal de travamento correto = transcript MUDO DESDE o poke, apos uma carencia de
    # processamento. (Antes: `idle > stuck_min` com o idle vindo de HORAS de ociosidade
    # legitima pre-poke declarava TRAVADA 2min depois do poke, sem dar tempo do turno rodar.)
    idade = (time.time() - p_mtime) / 60.0
    maduro = env_int("DGCLAW_WATCHDOG_POKE_MIN_AGE_MIN", 10) <= idade <= env_int("DGCLAW_WATCHDOG_POKE_GRACE_MIN", 30)
    travado = maduro and p_mtime > ultimo_restart and t_mtime < p_mtime
    return t_mtime, p_mtime, p_mtime if travado else None


def _respondeu_depois_do_login(state, card) -> bool:
    """Houve resposta normal depois do login vencido ja avisado: o proximo vencimento merece aviso novo."""
    avisado = state.get("sem_login_avisado")
    return bool(avisado) and (_epoch_ms(card.get("ultimaRespostaEm")) or 0) > avisado


def _avisar_sem_login(state, state_path, card, nome: str) -> str:
    """Sessao fora do ar por credencial recusada: um aviso, que so se repete num erro depois de ele ter respondido. O texto
    serve para as contas do Claude e do ChatGPT e para chave de API."""
    if state.get("sem_login_avisado") and not _respondeu_depois_do_login(state, card):
        return "ja avisado"
    if not notify_owner(f"🔑 {nome} parou de responder: o login ou a chave da conta de IA dele nao vale mais. Refaca o login "
                        f"em Conectar conta ou, se ele usa uma chave de API, atualize a chave no Cofre. Depois, reinicie o agente."):
        return "aviso NAO saiu"
    state["sem_login_avisado"] = _epoch_ms(card["ultimoErro"].get("em")) or time.time() * 1000
    save_state(state_path, state)
    return "avisei"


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
    max_restarts = env_int("DGCLAW_WATCHDOG_MAX_RESTARTS", 3)
    window_min = env_int("DGCLAW_WATCHDOG_WINDOW_MIN", 60)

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
    alive = inject.is_session_alive(slug, name)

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
           "alive": alive, "interno": interno_diag, "logs_dir": logs_dir}
    devida = state.pop("escada_devida", None)
    if isinstance(devida, list) and len(devida) == 2 and _epoch_ms(devida[1]):
        gravar_escada(logs_dir, state, *devida)
        save_state(state_path, state)
    inc = _incidente(state)
    if inc and inc.get("pendente"):  # antes de qualquer pedido novo (modo de seguranca, sessao morta, escada)
        card = inject._bunker_estado() if inject.resolve_mode() == "bunker" else None
        confirmada = fechar_pendente(inc, card, time.time() * 1000)
        if confirmada and confirmada != FALHOU and inc.get("passo") != "desistiu":
            gravar_escada(logs_dir, state, confirmada, inc["desde"])
        save_state(state_path, state)
    if inc and not alive and diag.get("recomendacao") == "refazer_login" and (inc.get("sonda_em") or inc.get("sonda_falhas")):
        # A sonda bateu no login vencido ou foi recusada antes dele: depois da reconexao sai outra, com o prazo dela.
        inc.update(sonda_em=None, sonda_falhas=0, prazo_em=time.time() * 1000)
        save_state(state_path, state)
    # Cauda incompleta (a ultima linha ainda esta sendo escrita): o desfecho nao e conhecido, entao nao ha "voltou"
    # nem incidente encerrado. Fica para a proxima leitura completa.
    cauda_completa = not (interno_diag or {}).get("caudaIncompleta")
    if cauda_completa:
        avisar_voltou(diag, ctx, env("DGCLAW_NAME") or slug)
    if cauda_completa:
        limpar_incidente_resolvido(diag, ctx)
    tratado, verdict = cuidar_da_saude(diag, ctx)
    # Leitura inconclusiva: o saude.json e o Pulso dizem "indeterminado" (o vigia do host mantem o incidente aberto,
    # nao avisa e nao acusa vigia parado), em vez de um "ativo" sem prova.
    inconclusiva = _motivo_inconclusivo(diag, ctx, not cauda_completa)
    diag_gravado = diag
    if inconclusiva:
        diag_gravado = dict(diag, estado="indeterminado", tipo=diag.get("tipo") or "desconhecido", recomendacao="esperar",
                            frase=f"A leitura desta conferência foi inconclusiva ({inconclusiva}).",
                            verificadoEm=now.isoformat())
    # Incidente aberto: ainda nao ha prova, e o vigia do host nao pode ler "ativo" enquanto a escada confere.
    segurado = diag_gravado.get("estado") == "ativo" and _sem_prova(state, state_path)
    if segurado:
        diag_gravado = dict(diag, estado="indeterminado", recomendacao="esperar",
                            frase="Ainda não há prova de que ele voltou a responder.", verificadoEm=now.isoformat())
    estado_pulso = {"ativo": "ok", "inativo": "erro"}.get(diag_gravado.get("estado"), "aviso")
    pulso_write("saude", estado_pulso, f"{diag_gravado.get('estado')}/{diag_gravado.get('tipo')}: {diag_gravado.get('frase')}"
                + (f" | {diag_gravado.get('trecho')}" if diag_gravado.get("trecho") else ""))
    gravar_saude(logs_dir, diag_gravado, verdict or "nenhuma (seguiu para as checagens de vida)", now)
    if tratado:
        log(f"saude: {diag.get('estado')}/{diag.get('tipo')} -> {verdict}")
        login_confirmado = diag.get("tipo") == "login" and (ctx.get("interno") or {}).get("origemLogin")
        if alive:
            v_travada = _travamento_da_rodada(diag, ctx, tratado=True)
            if v_travada:
                log(f"sessao '{name}' TRAVADA -> {v_travada}")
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
        card = inject._bunker_estado() if inject.resolve_mode() == "bunker" else None
        erro = (card or {}).get("ultimoErro")
        if isinstance(erro, dict) and erro.get("categoria") == "login":  # reiniciar nao renova a credencial
            aviso = _avisar_sem_login(state, state_path, card, env("DGCLAW_NAME") or slug)
            log(f"sessao '{name}' MORTA com o login vencido: espero a reconexao ({aviso})")
            return f"sem acao (login vencido): {aviso}"
        if auto_recovery == "off":
            verdict = observe_only(service, "estava MORTA (canal fora do ar)", state, state_path)
            log(f"sessao '{name}' MORTA, {service} ENABLED, mas auto-recovery=off -> {verdict}")
            return verdict
        inc = _incidente(state)
        if inc and inc.get("pendente"):
            log(f"sessao '{name}' MORTA com um pedido ainda sem confirmacao: espero")
            return "sem acao (esperando confirmar o pedido anterior)"
        avisos = []
        antes = time.time() * 1000
        novo = _runner_novo(card)
        aberto, nova, confirmada = False, None, []
        pedir = lambda: do_restart(service, conversa=nova)  # noqa: E731
        if novo:
            aberto = inc is not None
            if not aberto:
                inc = state["travamento"] = {"desde": antes, "tipo": "morta", "passo": None,
                                             "conversa": card.get("conversa"),
                                             "volta_devida": _volta_vale(state.pop("volta_a_avisar", None))}
            nova = _pedir_conversa(state, card)
            inc["pendente"] = {"acao": "reiniciado", "em": antes}  # gravado pelo attempt_restart antes do pedido
            pedir = _com_confirmacao(inc, pedir, confirmada)

        def registrar():
            if not novo:
                state["reinicio_simples_em"] = antes
                gravar_escada(logs_dir, state, "reiniciado", antes)
            elif confirmada and inc.get("passo") != "desistiu":  # para o Admin segue valendo que precisa de alguem
                gravar_escada(logs_dir, state, "reiniciado", inc["desde"])

        t = attempt_restart(service, "estava MORTA (canal fora do ar)",
                            state, state_path, now, max_restarts, window_min, acao=_registrando(pedir, registrar), ao_avisar=avisos.append,
                            aviso=lambda: _sem_confirmacao(env("DGCLAW_NAME") or slug)
                            if novo and not confirmada else None)
        verdict = t.veredito
        if t.estado not in ("aceito", "incerto", "falhou"):
            if novo:  # nada foi feito
                inc.pop("pendente", None)
                inc["avisado"] = bool(inc.get("avisado") or any(avisos))
                if not aberto and not inc.get("volta_devida") and not inc["avisado"]:  # e o dono nao espera noticia
                    state.pop("travamento")
                save_state(state_path, state)
        else:
            if novo:  # processo de pe nao e "voltou": o incidente so fecha com um turno normal depois daqui
                inc["avisado"] = bool(inc.get("avisado") or any(avisos))
                if t.estado == "falhou":
                    inc.pop("pendente", None)
            save_state(state_path, state)
        log(f"sessao '{name}' MORTA, {service} ENABLED -> {verdict}")
        return verdict

    # Antes do rearme abaixo, para o aviso de cap estourado nao se repetir a cada rodada travada.
    t_mtime, p_mtime, poke_em = turno_apos_poke(slug, session_dir, state)
    v_travada = _travamento_da_rodada(diag, ctx, poke_em)
    if v_travada:
        log(f"sessao '{name}' VIVA mas TRAVADA -> {v_travada}")
        return v_travada
    if segurado and not _sem_prova(state, state_path):  # o incidente fechou nesta rodada: agora o "ativo" vale
        pulso_write("saude", "ok", f"ativo/{diag.get('tipo')}: {diag.get('frase')}")
        gravar_saude(logs_dir, diag, "nenhuma (incidente encerrado)", now)

    # Sessao viva e saudavel -> rearma o aviso de storm E o de auto-recovery=off (normalizou).
    if state.get("storm_notified") or state.get("warned_off"):
        state["storm_notified"] = False
        state["warned_off"] = False
        save_state(state_path, state)

    # Recusa ou contexto na carencia: a conversa fica ate o modo de seguranca decidir.
    grande = inject.resolve_mode() == "bunker" and diag.get("tipo") not in ("recusa", "contexto")
    v_grande = cuidar_da_sessao_grande(inject._bunker_estado() if grande else None, ctx)
    if v_grande:
        log(f"sessao '{name}' -> {v_grande}")
        return v_grande

    v_fila = _fila_parada_da_rodada(slug, diag, ctx, logs_dir, now)
    if v_fila:
        log(f"sessao '{name}' VIVA mas com a FILA PARADA -> {v_fila}")
        return v_fila
    if t_mtime is None:
        log(f"sessao '{name}' VIVA; sem transcript em {session_dir}, sem heuristica de travamento")
        return "ok"
    log(f"sessao '{name}' VIVA e saudavel (idle={int((time.time() - t_mtime) / 60)}min, "
        f"poke={'sim' if p_mtime is not None else 'nao'}), sem acao")
    return f"viva e saudavel ({diag.get('estado')}/{diag.get('tipo')})"


if __name__ == "__main__":
    sys.exit(main())

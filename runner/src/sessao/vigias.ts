import pty from "node-pty";
import type { Sessao } from "../sessao.js";
import { log } from "../logger.js";
import { mascarar } from "../mascara.js";
import { type EventoInterno, acharRolloutPorId, inspecionarRolloutPorId, erroDeLoginDoCodex, descobrirRollout, lerMetaDoRollout, vigiarRollout } from "../provedores/codex-rollout.js";
import { codexHomeDe } from "../provedores/codex.js";
import type { CtxMotor } from "../provedores/motor.js";
import { RX_LOGIN_EXPIRADO, compactRecusadoNoTranscript, erroDeSistemaNoFimDoTranscript, motivoDeErroDeSistema, turnoEncerradoNoTranscript } from "../transcript.js";
import { CONFERE_TRANSCRIPT_A_CADA_MS, ROLLOUT_AUSENTE_MS } from "./constantes.js";
import { aplicarEvento, cancelarStopPendente } from "./eventos.js";
import { talvezSoltarFila } from "./fila.js";
import { conferirLoginExpiradoNoTranscript, credencialGravadaEm, marcarLoginExpirado } from "./login.js";

/** Claude: se o hook Stop se perder, o agente ficaria "working" para sempre e a fila de ocioso
 *  nunca soltaria. Com o terminal mudo, olha o fim do transcript: turno encerrado lá e hook
 *  ausente aqui quer dizer aviso perdido. Não vale para waiting_input (quem está parado é a
 *  pessoa), spawning nem compact (PreCompact termina por SessionStart, outra prova). O Codex não
 *  usa hooks e tem o próprio vigia (rollout). */
export function vigiarStopPerdido(s: Sessao, esteProc: pty.IPty): void {
  pararVigiaDoStopPerdido(s);
  const passo = Math.max(50, Math.min(CONFERE_TRANSCRIPT_A_CADA_MS, Math.floor(s.quietoParaOlharTranscriptMs / 3)));
  s.vigiaDoStopPerdido = setInterval(() => {
    if (s.proc !== esteProc) {
      pararVigiaDoStopPerdido(s);
      return;
    }
    if (s.estado.status !== "working" || s.ultimaSaidaEm === null) return;
    const quietoHa = Date.now() - s.ultimaSaidaEm;
    if (s.estado.statusReason === "hook:PreCompact") {
      conferirCompactSemFim(s, quietoHa);
      return;
    }
    if (!s.estado.sessionId) return;
    if (quietoHa < s.quietoParaOlharTranscriptMs) return;
    // O turno que morreu por login expirado não grava turn_duration nem dispara Stop: sem esta
    // checagem ele ficaria "working" para sempre.
    if (conferirLoginExpiradoNoTranscript(s, s.turnoComecouEm, "terminal mudo")) return;
    const prova = turnoEncerradoNoTranscript(
      s.estado.sessionId,
      s.turnoComecouEm,
      s.estado.config.envExtra?.CLAUDE_CONFIG_DIR,
      s.ultimoEscReal && s.ultimoEscReal.proc === s.proc ? s.ultimoEscReal.em : null,
    );
    if (!prova.encerrado) {
      if (conferirErroDeSistemaNoTranscript(s, quietoHa)) return;
      log.debug(s.a("estado"), `terminal mudo há ${Math.round(quietoHa / 1000)}s, mas o transcript diz que o turno segue: ${prova.motivo}`);
      return;
    }
    log.aviso(
      s.a("estado"),
      `estava "working" (${s.estado.statusReason ?? "sem motivo"}) e o terminal ficou mudo há ${Math.round(quietoHa / 1000)}s, ` +
        `mas o transcript já registra o fim do turno (${prova.motivo}) e o hook Stop não chegou; ` +
        `o aviso de fim de turno provavelmente se perdeu no caminho do hook até o runner. ` +
        `Marquei como idle e vou soltar a fila; se repetir, conferir o runner-hook.mjs e a porta do runner`,
    );
    cancelarStopPendente(s);
    s.mudar({
      status: "idle",
      hookLatched: true,
      currentTool: null,
      statusReason: "transcript:turno encerrado sem o hook Stop",
    });
    talvezSoltarFila(s);
  }, passo);
  s.vigiaDoStopPerdido.unref();
}

/** Claude: o turno morreu numa resposta de SISTEMA do Claude Code (limite, 5xx, assinatura pendente) que não disparou
 *  o hook Stop nem o StopFailure: a linha sintética é o último registro do transcript e o terminal calou. Devolve o
 *  agente a idle e solta a fila. Login vai pelo caminho de login expirado (que respeita a data da credencial).
 *  Devolve true quando tratou (o agente saiu de "working"). */
function conferirErroDeSistemaNoTranscript(s: Sessao, quietoHa: number): boolean {
  if (!s.estado.sessionId) return false;
  const erro = erroDeSistemaNoFimDoTranscript(s.estado.sessionId, s.turnoComecouEm, s.estado.config.envExtra?.CLAUDE_CONFIG_DIR);
  if (!erro.erro || erro.categoria === null || erro.quando === null) return false;
  if (erro.categoria === "login" && (erro.codigo === "authentication_failed" || RX_LOGIN_EXPIRADO.test(erro.texto))) {
    // Erro de antes do último login não conta: a credencial foi regravada depois dele.
    if (erro.quando <= credencialGravadaEm(s)) return false;
    marcarLoginExpirado(s, "transcript (terminal mudo)", erro.quando, null);
    return true;
  }
  // O texto do erro vem do servidor e nunca entra no log: só categoria, horário e tempo de silêncio.
  log.aviso(
    s.a("estado"),
    `o turno terminou com uma resposta de sistema do Claude (${erro.categoria}, às ${new Date(erro.quando).toISOString()}) e o terminal ficou mudo há ` +
      `${Math.round(quietoHa / 1000)}s, sem o hook Stop. Marquei como idle e vou soltar a fila; a mensagem não foi respondida. ` +
      `O aviso ao dono sai pelo watchdog`,
  );
  cancelarStopPendente(s);
  s.mudar({ status: "idle", hookLatched: true, currentTool: null, statusReason: motivoDeErroDeSistema("transcript:erro do sistema", null, erro.categoria) });
  talvezSoltarFila(s);
  return true;
}

/** Claude: o agente está em "hook:PreCompact" e o terminal calou. O compact de verdade termina em SessionStart
 *  source=compact; se isso não vem, só a recusa CONFIRMADA no transcript devolve o agente a idle e solta a fila.
 *  Sem prova (nenhuma recusa no transcript) nada muda por tempo: o aviso de fila parada do watchdog cobre esse caso.
 *  O Codex não tem PreCompact e nunca chega aqui. */
function conferirCompactSemFim(s: Sessao, quietoHa: number): void {
  const desde = s.compactComecouEm;
  // Qualquer hook depois do PreCompact zera compactComecouEm (eventos.ts), e o PTY do PreCompact tem que ser o de agora:
  // sem isso, uma ferramenta que começou logo depois de um compact bom seria tomada por compact sem fim.
  if (desde <= 0 || s.compactando === null || s.compactando !== s.proc) return;
  if (quietoHa < s.quietoParaOlharTranscriptMs || !s.estado.sessionId) return;
  const r = compactRecusadoNoTranscript(s.estado.sessionId, desde, s.estado.config.envExtra?.CLAUDE_CONFIG_DIR);
  if (!r.recusado) return;
  log.aviso(
    s.a("estado"),
    `compact recusado: poucas mensagens. O hook PreCompact chegou, mas o transcript ` +
      `tem a recusa e nada depois dela, então não virá SessionStart nem Stop. ` +
      `Marquei como idle e vou soltar a fila; se repetir, o auto-compact está enfileirando /compact em excesso`,
  );
  cancelarStopPendente(s);
  s.mudar({ status: "idle", hookLatched: true, currentTool: null, statusReason: "transcript:compact recusado pelo CLI" });
  talvezSoltarFila(s);
}

export function pararVigiaDoStopPerdido(s: Sessao): void {
  if (s.vigiaDoStopPerdido) {
    clearInterval(s.vigiaDoStopPerdido);
    s.vigiaDoStopPerdido = null;
  }
}

/** A conversa trocada por dentro pode ser antiga: procura o rollout em todos os dias, não só na janela da busca comum. */
function rolloutEmQualquerDia(sessionId: string, home: string): string | null {
  const r = inspecionarRolloutPorId(sessionId, home);
  return r.estado === "achou" ? r.arquivo : null;
}

/** Codex: status e id da sessão vêm do rollout. Devolve a função que para o vigia. */
export function vigiarRolloutDoCodex(s: Sessao, esteProc: pty.IPty, ctx: CtxMotor, rolloutConhecido: string | null = null): () => void {
  const home = ctx.env.CODEX_HOME ?? codexHomeDe({ auth: ctx.escolha.auth, env: ctx.env, cwd: ctx.cwd, id: ctx.id });
  const desde = s.spawnEm;
  let arquivo: string | null = null;
  let avisouAusencia = false;
  // Sessão NOVA (o spawn não é uma retomada): o rollout é recém-criado por este spawn e é lido desde o início, quer o id chegue
  // pela varredura, quer pelo Stop do notify antes dela (o id vindo primeiro não faz do rollout novo uma conversa antiga). O de
  // uma retomada de conversa existente é antigo e continua saltando para o último MiB.
  const sessaoNova = s.spawnSemRetomada;
  // Arquivo que ESTE spawn acabou de descobrir (rollout novo) também é lido desde o início.
  let descobertoAgora: string | null = null;
  // O id da conversa a que o `arquivo` pertence (para notar a troca de conversa no mesmo terminal).
  let idDoArquivo: string | null = null;
  return vigiarRollout({
    desdeMs: desde,
    // Na sessão nova, só o rollout que nasceu depois deste spawn (o mesmo critério de descobrirRollout): um `/resume` digitado no TUI
    // antes da primeira varredura traria pelo Stop o id de uma conversa antiga, que não pode ser relida desde o início.
    lerDesdeOInicio: (a) => a === descobertoAgora || (sessaoNova && nasceuDepoisDoSpawn(a, desde)),
    resolverArquivo: () => {
      if (s.proc !== esteProc) return null;
      const conhecido = s.estado.sessionId;
      // O dono deu /resume ou /new no mesmo terminal: o id novo chegou pelo notify e o rollout aberto é o da conversa antiga. Religa
      // no rollout do id novo (sem achá-lo, o vigia não lê mais o antigo e tenta de novo no pulso seguinte).
      if (arquivo && conhecido && idDoArquivo && conhecido !== idDoArquivo) {
        rolloutConhecido = null;
        arquivo = rolloutEmQualquerDia(conhecido, home);
        if (arquivo) idDoArquivo = conhecido;
        descobertoAgora = arquivo;
        return arquivo;
      }
      if (arquivo) return arquivo;
      if (conhecido) {
        arquivo = rolloutConhecido ?? (idDoArquivo ? rolloutEmQualquerDia(conhecido, home) : acharRolloutPorId(conhecido, home));
        if (arquivo) {
          idDoArquivo = conhecido;
          // O rollout do id pedido existe e o cabeçalho dele diz que é esse id: o Codex abriu essa conversa (um id que não abre sai com erro).
          if (s.conversaAberta === null && lerMetaDoRollout(arquivo)?.id === conhecido) s.conversaAberta = conhecido;
        }
      } else {
        const achado = descobrirRollout(ctx.cwd, desde, home, s.idsEmUso());
        if (achado) {
          arquivo = achado.arquivo;
          idDoArquivo = achado.id;
          descobertoAgora = achado.arquivo;
          log.info(s.a("codex"), `id da sessão descoberto no rollout: ${achado.id}`);
          s.conversaAberta = achado.id;
          s.mudar({ sessionId: achado.id });
          // A descoberta só localiza e vincula o arquivo. O recibo do primeiro Enter é o `task_started` que o vigia lê DEPOIS
          // de vincular (o arquivo é lido desde o começo): dar baixa aqui, antes de ler qualquer evento, deixaria uma sessão
          // vizinha (outro rollout sem dono, mesmo diretório e hora) confirmar o pedido errado, e o `task_started` contaria
          // o mesmo turno uma segunda vez.
        }
      }
      if (!arquivo && !avisouAusencia && Date.now() - desde > ROLLOUT_AUSENTE_MS) {
        avisouAusencia = true;
        log.erro(
          s.a("codex"),
          `o rollout do Codex não apareceu em ${Math.round(ROLLOUT_AUSENTE_MS / 1000)}s em ${home}/sessions` +
            (conhecido ? ` (procurei o id ${conhecido})` : ` (procurei por cwd ${ctx.cwd})`),
          "conferir se o Codex fez login (a tela do terminal mostra) e se CODEX_HOME é o mesmo do processo; sem o rollout o status do agente não anda e a conversa não aparece no painel",
        );
      }
      return arquivo;
    },
    aoEvento: (e) => {
      if (s.proc !== esteProc) return;
      aplicarEvento(s, { event: e.evento satisfies EventoInterno, toolName: e.ferramenta ?? null, ...(e.callId !== undefined ? { toolUseId: e.callId } : {}), ...(e.texto !== undefined ? { texto: e.texto } : {}) });
    },
    aoErroDeTurno: (erro) => {
      if (s.proc !== esteProc || !erroDeLoginDoCodex(erro)) return;
      // Erro de antes do último login não conta: o auth.json foi regravado depois dele.
      if (erro.em <= credencialGravadaEm(s)) return;
      // A mensagem vem do servidor e pode ecoar credencial: mascarar ANTES de cortar, para o corte não
      // deixar meio segredo de fora da máscara.
      const texto = mascarar(erro.mensagem, s.segredosParaMascara()).replace(/\s+/g, " ").slice(0, 160);
      marcarLoginExpirado(s, "rollout do Codex", erro.em, `${erro.categoria || "sem categoria"}: ${texto}`);
    },
    aoUso: (u) => {
      if (s.proc !== esteProc) return;
      s.uso.registrar("codex", u.leitura, "rollout", u.em);
    },
  });
}

/** O rollout começou depois do spawn (com a mesma folga de 2 s de descobrirRollout)? Sem a data no cabeçalho, não. */
function nasceuDepoisDoSpawn(arquivo: string, desdeMs: number): boolean {
  const criadoEm = lerMetaDoRollout(arquivo)?.criadoEm ?? null;
  return criadoEm !== null && criadoEm >= desdeMs - 2_000;
}

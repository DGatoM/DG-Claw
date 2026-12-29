import type { Sessao } from "../sessao.js";
import type { AgentState, PermissaoPendente } from "../tipos.js";
import { log } from "../logger.js";
import { mascarar } from "../mascara.js";
import { RX_LOGIN_EXPIRADO, categoriaDoErroDeSistema, motivoDeErroDeSistema } from "../transcript.js";
import { textoDoCartao } from "./cartao.js";
import { spawn } from "./ciclo.js";
import { AGENTES_COM_USO_MAX, PEDIDOS_DE_PERMISSAO_MAX, PEDIDO_DESENHADO_APOS_MS, STOP_CONFIRM_MS, SUBAGENTE_SEM_SINAL_MAX_MS, SUBAGENTES_RASTREADOS_MAX, TURNOS_DO_CODEX_GUARDADOS, USOS_POR_AGENTE_MAX } from "./constantes.js";
import { retirarMarcaDeNaoEnviado, confirmarRecibos, normalizarTexto, talvezSoltarFila } from "./fila.js";
import { conferirLoginExpiradoNoTranscript, marcarLoginExpirado } from "./login.js";
import { conferirTurnoAnterior, provarResposta, registrarResposta, registrarErroDeTurno } from "./resposta.js";
import { caixaIdentificada, nonceConfere } from "./telas.js";

export type Decisao = "aprovar" | "negar";
/** Escreve a decisão (ou nenhuma, com `null`) na resposta HTTP que o hook está esperando. */
export type ResponderHook = (decisao: Decisao | null) => void;

/** Um pedido de permissão com o hook esperando a decisão. */
export interface PedidoDePermissao extends PermissaoPendente {
  em: number;
  responder: ResponderHook;
}

/** O que o handler de hook (Claude) ou o `notify` (Codex) manda ao runner. */
export interface PayloadDeEvento {
  event?: string;
  sessionId?: string | null;
  toolName?: string | null;
  /** O `tool_use_id` do PreToolUse (o Claude Code manda no stdin do hook). */
  toolUseId?: string | null;
  /** Hash do tool_input (PreToolUse e PermissionRequest): casa os dois sem o conteúdo sair do hook. */
  entradaHash?: string | null;
  /** UUID de uma execução do handler de hook; no PermissionRequest é a identidade do pedido. */
  eventoId?: string | null;
  /** O tool_input, só no PermissionRequest; null quando passou do tamanho que o handler manda. */
  toolInput?: unknown;
  /** A pasta em que a ferramenta vai rodar. */
  cwd?: string | null;
  source?: string | null;
  error?: string | null;
  lastAssistantMessage?: string | null;
  /** Presente só em evento disparado de DENTRO de um subagente (Agent tool). Não confundir com o `agentId` do DG Claw. */
  subagentId?: string | null;
  subagentType?: string | null;
  /** Codex: o texto da mensagem do usuário gravada no turno do rollout (evento "TextoDoUsuario"). */
  texto?: string | null;
  /** Codex: o Stop lido do rollout diz se o turno terminou normal. O do `notify` não diz. */
  fimNormal?: boolean;
  /** Codex: o `turn_id` do começo e do fim de turno lidos do rollout. */
  turnoId?: string;
  /** Codex: o horário do `task_complete` no rollout. */
  fimEm?: number;
}

export interface PayloadDeHook extends PayloadDeEvento {
  agentId?: string;
  nonce?: string;
}

/** Os eventos de hook que o runner trata (os `case` de aplicarEvento) e as origens de SessionStart do Claude Code. */
const EVENTOS_CONHECIDOS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Notification", "PreCompact", "Stop", "StopBloqueado", "StopFailure", "PermissionRequest", "SubagentStart", "SubagentStop"];
const ORIGENS_CONHECIDAS = ["startup", "resume", "clear", "compact"];

/** Eventos que SÓ o leitor do rollout do Codex produz (chamam aplicarEvento direto). A rota de hook HTTP os recusa:
 *  quem tem o nonce (que aparece nos argumentos do processo) não pode forjar o recibo de um envio. */
const EVENTOS_SO_DO_ROLLOUT = ["TextoDoUsuario", "Compactado"];

/** No Codex, o único evento que o `notify` produz (e manda pela rota de hook) é o fim de turno, `Stop` (ver codex-notify-source.ts).
 *  Qualquer outro evento chegando por lá num Codex (como o PreCompact, que dá baixa no /compact) não veio do notify e é recusado. */
const EVENTOS_DO_NOTIFY_DO_CODEX = ["Stop"];

/** Recebe o POST do handler de hook (o do Claude ou o `notify` do Codex). Nonce errado é
 *  descartado: é hook de um PTY já morto, ou de um processo que não é este. O evento SÓ
 *  muda o status: nunca injeta texto, nunca dispara comando e nunca devolve conteúdo. */
export function receberHook(s: Sessao, payload: PayloadDeHook, responder?: ResponderHook): { ok: boolean; motivo?: string; pedido?: string } {
  if (!payload.agentId || !payload.event) return { ok: false, motivo: "faltou agentId ou event" };
  if (payload.agentId !== s.descritor.id) return { ok: false, motivo: "agentId de outro agente" };
  if (!nonceConfere(payload.event === "PermissionRequest" ? s.nonceDaPermissao : s.nonce, payload.nonce)) return { ok: false, motivo: "nonce de um spawn antigo" };
  if (EVENTOS_SO_DO_ROLLOUT.includes(payload.event)) {
    log.aviso(s.a("hook"), `o evento ${payload.event} chegou pela rota de hook e foi recusado: ele só vale vindo do rollout do Codex lido pelo runner`);
    return { ok: false, motivo: `o evento ${payload.event} só é aceito do rollout lido pelo runner, não pela rota de hook` };
  }
  if (s.motor.reciboPorRollout && !EVENTOS_DO_NOTIFY_DO_CODEX.includes(payload.event)) {
    log.aviso(s.a("hook"), `o evento ${EVENTOS_CONHECIDOS.includes(payload.event) ? payload.event : "desconhecido"} chegou pela rota de hook de um agente Codex e foi recusado: o notify do Codex só manda ${EVENTOS_DO_NOTIFY_DO_CODEX.join(", ")}`);
    return { ok: false, motivo: `um agente Codex só aceita pela rota de hook o evento ${EVENTOS_DO_NOTIFY_DO_CODEX.join(", ")}` };
  }
  return aplicarEvento(s, payload, responder);
}

/** O efeito de um evento de status já autenticado (vindo do hook ou do rollout do Codex). */
export function aplicarEvento(s: Sessao, payload: PayloadDeEvento, responder: ResponderHook = () => {}): { ok: boolean; motivo?: string; pedido?: string } {
  // O id do subagente vem do JSON do hook: só vale se for texto curto e simples; senão é tratado como ausente.
  if (payload.subagentId != null && !(typeof payload.subagentId === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(payload.subagentId))) {
    log.debug(s.a("hook"), `subagentId ignorado (fora do formato esperado) no evento ${payload.event ?? "?"}`);
    payload = { ...payload, subagentId: null };
  }
  if (payload.entradaHash != null && !(typeof payload.entradaHash === "string" && /^[0-9a-f]{32}$/.test(payload.entradaHash))) {
    payload = { ...payload, entradaHash: null };
  }
  // Codex: o fim de um turno que não é o aberto, lido com atraso, não muda o estado nem solta a fila.
  if (payload.event === "Stop" && payload.fimNormal !== undefined && payload.turnoId && s.turnoDoRollout && payload.turnoId !== s.turnoDoRollout) {
    return { ok: true };
  }
  // O session_id do evento é a fonte mais confiável que existe: vem do próprio
  // CLI. É assim que o runner descobre quando o agente trocou de sessão por
  // dentro (um `/resume` digitado no TUI), caso em que o id que guardamos
  // ficaria apontando para uma conversa que ninguém mais escreve.
  // Evento de subagente nunca troca a sessão viva: o session_id dele é o da principal, e um atrasado (de antes de um
  // /resume) restauraria a conversa antiga.
  if (payload.sessionId && payload.sessionId !== s.estado.sessionId && !payload.subagentId) {
    // Quem causou: o evento e o source do hook (SessionStart com source=resume/clear/compact/startup...).
    // Só valores conhecidos do protocolo entram no log: o que vem do hook não é confiável e não deve virar texto de log.
    const evento = payload.event ? (EVENTOS_CONHECIDOS.includes(payload.event) ? payload.event : "outro") : null;
    const origem = payload.source ? (ORIGENS_CONHECIDAS.includes(payload.source) ? payload.source : "outro") : null;
    const causa = [evento ? `evento ${evento}` : null, origem ? `source ${origem}` : null].filter(Boolean).join(", ");
    log.info(s.a("hook"), `a sessão viva mudou por dentro: ${s.estado.sessionId} -> ${payload.sessionId}${causa ? ` (${causa})` : ""}`);
    s.mudar({
      sessionId: payload.sessionId,
      previousSessionId: s.estado.sessionId ?? s.estado.previousSessionId ?? null,
    });
  }

  conferirDialogosNaTela(s);
  // Fora a decisão e a conexão fechada, o pedido sai com o fim de quem o abriu.
  if (payload.event === "SubagentStop" && payload.subagentId) retirarPedidos(s, (p) => p.subagentId === payload.subagentId, "hook:SubagentStop");
  if (!payload.subagentId && ["Stop", "StopFailure", "UserPromptSubmit"].includes(payload.event ?? "")) retirarPedidos(s, (p) => p.subagentId === null, `hook:${payload.event}`);
  if (payload.event === "PreToolUse") registrarUso(s, payload);
  if (payload.event === "PermissionRequest") {
    if (payload.subagentId) registrarSubagente(s, payload.subagentId);
    s.marcarAtividade();
    s.ultimoEventoEm = Date.now();
    s.hooksVivos = true;
    if (!s.estado.hookActive) s.estado.hookActive = true;
    const pedido = registrarPedido(s, payload, responder);
    return { ok: true, ...(pedido ? { pedido } : {}) };
  }

  // Ferramenta de um subagente (em especial o que roda em segundo plano) não decide o estado da sessão principal.
  // O session_id é o mesmo, então sem este filtro cada PreToolUse dele cancelava o Stop já confirmado da
  // principal: o status ficava em working e as mensagens do dono presas na fila de ocioso por ~25 min.
  // Não muda status, não cancela o Stop pendente e não mexe em currentTool. Ainda assim é sinal de vida:
  // renova a atividade (o relógio de suspensão dos cards não pode dormir um card com subagente trabalhando).
  // A pergunta ao dono (AskUserQuestion) continua valendo, porque o turno só segue quando ele responde.
  // Vale também com um diálogo aberto no terminal: quem encerra essa espera é a caixa na tela ou a própria principal.
  const eventoDeFerramenta = payload.event === "PreToolUse" || payload.event === "PostToolUse";
  // Em qualquer status (inclusive waiting_input): o subagente está vivo e a suspensão não pode matá-lo.
  if (payload.subagentId && eventoDeFerramenta) registrarSubagente(s, payload.subagentId);
  if (
    payload.subagentId &&
    eventoDeFerramenta &&
    payload.toolName !== "AskUserQuestion"
  ) {
    log.debug(
      s.a("hook"),
      `evento de subagente (${payload.event} ${payload.toolName ?? ""}, subagente ${payload.subagentType ?? payload.subagentId}): renova a atividade, sem mudar o estado da sessão principal`,
    );
    s.marcarAtividade();
    s.ultimoEventoEm = Date.now();
    s.hooksVivos = true;
    if (!s.estado.hookActive) s.estado.hookActive = true;
    return { ok: true };
  }

  // Começo e fim de um subagente: só mexem no rastreio. O estado da principal é decidido pelo Stop dela, em qualquer status.
  if (payload.event === "SubagentStart" || payload.event === "SubagentStop") {
    if (payload.subagentId) {
      if (payload.event === "SubagentStart") registrarSubagente(s, payload.subagentId);
      else {
        s.subagentesAtivos.delete(payload.subagentId);
        s.usosRecentes.delete(payload.subagentId);
      }
    }
    s.marcarAtividade();
    s.ultimoEventoEm = Date.now();
    s.hooksVivos = true;
    return { ok: true };
  }

  if (["UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "StopBloqueado", "StopFailure", "PreCompact"].includes(payload.event ?? "")) {
    s.marcarAtividade();
    s.ultimoEventoEm = Date.now();
  }
  s.hooksVivos = true;
  if (!s.estado.hookActive) s.estado.hookActive = true;

  // Estado terminal não é mexido por hook: quem manda no fim é o onExit do PTY.
  if (s.estado.status === "stopped" || s.estado.status === "resumable" || s.estado.status === "errored") {
    return { ok: true };
  }

  // Qualquer hook depois do PreCompact prova que o CLI seguiu em frente (compact bom, ferramenta, prompt, fim de turno):
  // a vigia do PreCompact sem fim (vigias.ts) deixa de valer e o motivo "hook:PreCompact" sai de cena.
  if (payload.event !== "PreCompact" && s.compactComecouEm !== 0) {
    s.compactComecouEm = 0;
    if (s.estado.statusReason === "hook:PreCompact") s.mudar({ statusReason: `hook:${payload.event}` });
  }

  switch (payload.event) {
    case "SessionStart":
      // O fim do compact chega aqui, como SessionStart com source=compact, e é o
      // único sinal de fim que ele dá. Sem este ramo o PreCompact deixava o agente
      // em working para sempre e a fila de ocioso nunca soltava: um agente de cliente passou 8
      // dias assim (02/09 a 11/09/2026) com o /api/saude dizendo ok. Se o compact
      // foi o automático no meio de um turno, o PreToolUse seguinte cancela.
      if (payload.source === "compact") {
        s.compactando = null;
        log.info(s.a("hook"), "fim do compact (SessionStart source=compact): volto para idle depois da janela quieta");
        agendarStop(s);
      }
      if (s.estado.status === "spawning") {
        // Retomada de uma sessão que já tinha morrido por login expirado (runner reiniciado nesse meio tempo).
        if (s.retomando && conferirLoginExpiradoNoTranscript(s, 0, "retomada")) break;
        s.mudar({ status: "idle", statusReason: "hook:SessionStart" });
      }
      break;
    case "UserPromptSubmit":
      s.ultimoEscReal = null;
      cancelarStopPendente(s);
      // Atividade nova: o aviso da trava (se sobrou de um Stop que se perdeu) não pode engolir o Stop que vem.
      s.stopBloqueadoAte = 0;
      // O contador é o RECIBO do Enter: é a única prova, vinda do próprio CLI,
      // de que o texto virou turno em vez de ficar escrito na caixa. Quem espera
      // por ele é o enviarComRecibo().
      conferirTurnoAnterior(s);
      s.promptsAceitos += 1;
      s.respostaPendente = false;
      // Um turno começou: pode ser o texto que estava na caixa.
      retirarMarcaDeNaoEnviado(s);
      s.turnosDaSessao += 1;
      s.compactadoSemTurno = false;
      // Codex: o turno guarda os textos do usuário gravados nele; o recibo só vale com o texto do pedido (ver reciboDoTexto).
      if (s.motor.reciboPorRollout) {
        s.turnosDoCodex.push({ n: s.promptsAceitos, textos: s.textosSoltosDoCodex.splice(0) });
        if (s.turnosDoCodex.length > TURNOS_DO_CODEX_GUARDADOS) s.turnosDoCodex.splice(0, s.turnosDoCodex.length - TURNOS_DO_CODEX_GUARDADOS);
        aparaTextosDoCodex(s);
      }
      confirmarRecibos(s);
      s.turnoComecouEm = s.turnoDesdeEm = Date.now();
      if (s.motor.reciboPorRollout) s.turnoDoRollout = payload.turnoId || null;
      s.mudar({ status: "working", hookLatched: false, statusReason: "hook:UserPromptSubmit" });
      break;
    case "TextoDoUsuario": {
      // Só o Codex confere o recibo pelo texto do turno (o rollout pode ser o de outro card no mesmo diretório).
      if (!s.motor.reciboPorRollout || typeof payload.texto !== "string") break;
      const texto = normalizarTexto(payload.texto);
      if (texto === "") break;
      s.compactadoSemTurno = false;
      // O rollout grava o mesmo texto duas vezes no turno (user_message e response_item): guarda uma só.
      const ultimo = s.turnosDoCodex[s.turnosDoCodex.length - 1];
      const destino = ultimo ? ultimo.textos : s.textosSoltosDoCodex;
      if (!destino.includes(texto)) destino.push(texto);
      aparaTextosDoCodex(s);
      // O `task_started` do turno chega antes do texto: agora o recibo pode ser conferido.
      confirmarRecibos(s);
      break;
    }
    case "Compactado":
      // Codex: o rollout registrou a compactação. É o recibo do /compact (o Codex não tem PreCompact), no mesmo contador que o
      // PreCompact do Claude usa: o comando de barra à espera do recibo próprio é liberado e a fila segue sem esperar a vigia.
      if (s.motor.reciboPorRollout) {
        // O rollout grava `compacted` e `context_compacted` para a mesma compactação: sem turno novo nem texto do usuário entre
        // os dois, o segundo é a outra representação da primeira e não conta de novo.
        if (s.compactadoSemTurno) {
          log.info(s.a("hook"), "compactação repetida no rollout, sem turno no meio: é a mesma, ignorada");
          break;
        }
        s.compactadoSemTurno = true;
        s.compactsIniciados += 1;
        log.info(s.a("hook"), "o rollout do Codex registrou a compactação do contexto: é o recibo do /compact");
      }
      break;
    case "PreToolUse":
      s.respostaPendente = false;
      cancelarStopPendente(s);
      s.stopBloqueadoAte = 0;
      // Ferramenta sem prompt antes (tarefa que acordou o agente ocioso) também começa um turno.
      if (s.estado.status !== "working" && s.estado.status !== "waiting_input") s.turnoDesdeEm = Date.now();
      // A pergunta de escolha do Claude (AskUserQuestion) abre a tela de opções logo depois deste hook
      // e o turno só continua quando a pessoa responde: para o dono é o mesmo "precisa de você" da permissão.
      if (payload.toolName === "AskUserQuestion") {
        s.entradasNaAbertura = s.entradasManuais;
        s.turnoComecouEm = Date.now();
        s.mudar({
          status: "waiting_input",
          motivo: "pergunta",
          pendenteId: payload.toolUseId ?? null,
          currentTool: payload.toolName,
          hookLatched: false,
          statusReason: "hook:PreToolUse AskUserQuestion",
        });
        break;
      }
      if (s.estado.status !== "working") {
        s.turnoComecouEm = Date.now();
        s.mudar({
          status: "working",
          hookLatched: false,
          currentTool: payload.toolName ?? null,
          statusReason: `hook:PreToolUse ${payload.toolName ?? ""}`,
        });
      } else if (payload.toolName && payload.toolName !== s.estado.currentTool) {
        s.mudar({ currentTool: payload.toolName });
      }
      break;
    case "PostToolUse":
      // O settings só o registra para AskUserQuestion: a pessoa respondeu, o turno segue.
      cancelarStopPendente(s);
      if (s.estado.status === "waiting_input" && s.estado.motivo === "pergunta") {
        s.mudar({ status: "working", hookLatched: false, currentTool: null, statusReason: "hook:PostToolUse AskUserQuestion" });
      }
      break;
    case "Notification":
      // Só registramos matcher=permission_prompt, então este evento é sempre
      // "parou para pedir autorização". Se já estamos esperando a resposta de uma pergunta,
      // ela é que vale: não rebaixa para permissão.
      // Pedido de subagente não abre diálogo nem avisa: com só deles na lista, este aviso é de outro diálogo, no
      // terminal. Fica anotado, sem mexer no cartão atual.
      if (s.estado.motivo === "permissao" && s.pedidosDePermissao.length && s.pedidosDePermissao.every((p) => p.subagentId !== null)) {
        s.esperaNoTerminalEm = Date.now();
      }
      if (s.estado.status !== "waiting_input") {
        s.principalOciosa = false;
        // Sem pedido anotado, é um diálogo que só o terminal responde.
        s.esperaNoTerminalEm = Date.now();
        s.mudar({
          status: "waiting_input",
          motivo: "permissao",
          pendenteId: null,
          pendentePermissao: null,
          hookLatched: false,
          statusReason: "hook:Notification permission_prompt",
        });
      }
      break;
    case "PreCompact":
      s.respostaPendente = false;
      // O compact é o único trabalho que começa e não termina em Stop. Quem
      // devolve o agente para idle é o SessionStart source=compact, lá em cima. Se o CLI recusar o /compact
      // ("Not enough messages to compact.") ele manda o PreCompact e nada mais: quem resolve é a vigia do
      // Stop perdido (vigias.ts), que só solta a fila com a recusa confirmada no transcript.
      cancelarStopPendente(s);
      s.compactsIniciados += 1;
      s.compactando = s.proc;
      s.compactComecouEm = Date.now();
      s.mudar({ status: "working", hookLatched: false, statusReason: "hook:PreCompact" });
      break;
    case "Stop":
      // Pergunta dispensada (Esc) não gera PostToolUse e o turno acaba em Stop: sem isto o agente
      // ficaria preso em "precisa de você". Permissão continua como antes (waiting_input mudo não muda).
      if (s.estado.status === "waiting_input" && s.estado.motivo === "pergunta") {
        s.mudar({ status: "working", hookLatched: false, statusReason: "hook:Stop com pergunta aberta" });
      }
      // A trava de resposta pode ter devolvido este turno (StopBloqueado): o Claude Code roda os hooks
      // do mesmo evento em paralelo, então o aviso pode ter chegado ANTES do Stop. Nesse caso o fim de
      // turno não vale e não agenda o idle.
      if (Date.now() < (s.stopBloqueadoAte ?? 0)) {
        log.debug(s.a("hook"), "Stop ignorado: a trava de resposta devolveu o turno ao agente, então ele continua trabalhando");
        s.stopBloqueadoAte = 0;
        break;
      }
      // No Codex quem diz se o turno terminou normal é o rollout, e a prova vale na hora: o próximo turno pode começar
      // antes de o idle ser confirmado.
      if (!s.motor.reciboPorRollout) {
        s.respostaPendente = true;
        s.fimDoTurnoEm = Date.now();
      }
      // Só conta com o mesmo `turn_id` no começo e no fim. Fim sem ele libera, não prova e não apaga o do turno aberto.
      else if (payload.fimNormal !== undefined) {
        if (payload.fimNormal && payload.turnoId && payload.turnoId === s.turnoDoRollout && payload.fimEm !== undefined) {
          provarResposta(s, payload.fimEm);
          s.mudar({});
        }
        if (payload.turnoId) {
          // O erro deste turno vem no mesmo registro, depois deste evento (ver aoErroDeTurno).
          if (payload.turnoId === s.turnoDoRollout) s.turnoEncerradoDoRollout = payload.turnoId;
          s.turnoDoRollout = null;
        }
      }
      agendarStop(s);
      break;
    case "StopBloqueado":
      s.respostaPendente = false;
      // A trava de resposta devolveu o turno: o agente vai continuar. Cancela o fim de turno já agendado
      // (e a soltura da fila). Só lembra do aviso quando o Stop deste turno AINDA não chegou: se ele já
      // chegou (havia fim de turno agendado), o próximo Stop é o da recuperação e precisa valer, senão o
      // agente ficaria "working" para sempre.
      {
        const stopJaChegou = s.stopPendente !== null;
        cancelarStopPendente(s);
        if (s.estado.status === "idle" || s.estado.status === "working") {
          s.mudar({ status: "working", hookLatched: false, statusReason: "hook:Stop devolvido pela trava de resposta" });
        }
        s.stopBloqueadoAte = stopJaChegou ? 0 : Date.now() + STOP_CONFIRM_MS;
      }
      break;
    case "StopFailure": {
      s.respostaPendente = false;
      // O turno terminou com erro da API e o hook Stop NÃO dispara: sem este ramo o agente fica
      // "working" para sempre. Medido no Claude Code 2.1.303.
      const texto = mascarar(payload.lastAssistantMessage ?? "", s.segredosParaMascara());
      const categoria = categoriaDoErroDeSistema(payload.error, texto);
      // Login expirado bloqueia entradas: só com o código authentication_failed ou o texto do login vencido, e só se a
      // categoria for login (assinatura pendente e server_error que fale em "authentication" nunca entram aqui).
      if (categoria === "login" && (payload.error === "authentication_failed" || RX_LOGIN_EXPIRADO.test(texto))) {
        marcarLoginExpirado(s, "hook StopFailure", null, texto || payload.error || null);
        break;
      }
      registrarErroDeTurno(s, categoria === "assinatura" || categoria === "erro_api" ? "outro" : categoria, Date.now());
      log.aviso(
        s.a("hook"),
        `o turno terminou com erro da API (${payload.error ?? "sem código"}${texto ? `: "${texto}"` : ""}); ` +
          `o agente volta a idle e a mensagem não foi respondida. Se repetir, ver o status da API do provedor e os limites da conta`,
      );
      cancelarStopPendente(s);
      if (s.estado.status === "working") {
        s.mudar({ status: "idle", hookLatched: true, currentTool: null, statusReason: motivoDeErroDeSistema("hook:StopFailure", payload.error, categoria) });
      } else if (s.estado.status === "waiting_input" && s.estado.motivo === "pergunta") {
        // Mesmo caso do Stop: pergunta dispensada (Esc) não gera PostToolUse. Sem isto, Esc seguido de falha do
        // turno deixaria o pendenteId antigo e o chat recusaria toda mensagem com PERGUNTA_PENDENTE.
        s.mudar({ status: "idle", hookLatched: true, currentTool: null, statusReason: motivoDeErroDeSistema("hook:StopFailure com pergunta aberta", payload.error, categoria) });
      }
      if (s.estado.status === "waiting_input" && s.estado.motivo === "permissao") s.principalOciosa = true;
      talvezSoltarFila(s);
      break;
    }
    default:
      log.debug(s.a("hook"), `evento sem tratamento: ${payload.event}`);
  }
  return { ok: true };
}

function registrarUso(s: Sessao, payload: PayloadDeEvento): void {
  if (typeof payload.toolUseId !== "string") return;
  const agente = payload.subagentId ?? "";
  const usos = s.usosRecentes.get(agente) ?? [];
  // O handler repete o POST quando a resposta se perde: o mesmo uso não entra duas vezes, nem depois de casado.
  if (usos.some((u) => u.id === payload.toolUseId)) return;
  usos.push({ id: payload.toolUseId, ferramenta: payload.toolName ?? "", hash: payload.entradaHash ?? null });
  if (usos.length > USOS_POR_AGENTE_MAX) usos.shift();
  // Reinsere no fim: com o teto de agentes cheio, sai o que está há mais tempo sem usar ferramenta.
  s.usosRecentes.delete(agente);
  if (s.usosRecentes.size >= AGENTES_COM_USO_MAX) s.usosRecentes.delete(s.usosRecentes.keys().next().value!);
  s.usosRecentes.set(agente, usos);
}

/** Há um diálogo que só o terminal responde. Fica anotado já aqui: com outro pedido no cartão, o aviso dele seria ignorado. */
function esperarNoTerminal(s: Sessao, causa: string, subagente: boolean): void {
  s.esperaNoTerminalEm = Date.now();
  if (subagente) s.esperaDeSubagente = true;
  if (s.estado.status === "waiting_input") return;
  s.principalOciosa = s.estado.status === "idle";
  s.mudar({ status: "waiting_input", motivo: "permissao", pendenteId: null, pendentePermissao: null, hookLatched: false, statusReason: causa });
}

/** Anota o pedido do hook que está esperando. Devolve a identidade dele, ou null quando a resposta sai na hora. */
function registrarPedido(s: Sessao, payload: PayloadDeEvento, responder: ResponderHook): string | null {
  const pedido = payload.eventoId;
  if (!payload.toolName || payload.toolName === "AskUserQuestion" || typeof pedido !== "string" || !/^[0-9a-f-]{36}$/.test(pedido)) return null;
  if (!s.proc || ["stopped", "resumable", "errored"].includes(s.estado.status)) return null;
  const lista = s.pedidosDePermissao;
  if (lista.some((p) => p.pedido === pedido)) return null;
  if (lista.length >= PEDIDOS_DE_PERMISSAO_MAX) {
    log.aviso(s.a("hook"), `${PEDIDOS_DE_PERMISSAO_MAX} pedidos de permissão abertos: o novo não foi anotado; responder o diálogo pelo terminal`);
    esperarNoTerminal(s, "hook:PermissionRequest além do teto", !!payload.subagentId);
    return null;
  }
  if (payload.toolInput === null) {
    log.aviso(s.a("hook"), "pedido de permissão acima de 1 MB: não dá para mostrar o que ele faz, então não vai para o cartão; responder o diálogo pelo terminal");
    esperarNoTerminal(s, "hook:PermissionRequest grande demais", !!payload.subagentId);
    return null;
  }
  const ferramenta = String(payload.toolName ?? "").slice(0, 200);
  const usos = s.usosRecentes.get(payload.subagentId ?? "") ?? [];
  let k = usos.length - 1;
  while (k >= 0 && !(!usos[k].usado && payload.entradaHash && usos[k].ferramenta === ferramenta && usos[k].hash === payload.entradaHash)) k--;
  // Cada PreToolUse vale um pedido: se o da chamada seguinte se perder, ela não herda o id desta.
  const uso = k >= 0 ? usos[k] : undefined;
  if (uso) uso.usado = true;
  const { completo, ...cartao } = textoDoCartao(ferramenta, payload.toolInput, payload.cwd, s.segredosParaMascara());
  // Pedido da principal prova que o turno dela está aberto; o de um subagente pode chegar com ela já ociosa.
  if (!payload.subagentId) s.principalOciosa = false;
  else if (s.estado.status !== "waiting_input") s.principalOciosa = s.estado.status === "idle";
  lista.push({
    pedido,
    // Cartão incompleto vai sem id: só o dono decide.
    toolUseId: completo ? (uso?.id ?? null) : null,
    subagentId: payload.subagentId ?? null,
    ferramenta,
    ...cartao,
    em: Date.now(),
    responder,
  });
  publicarPermissao(s, "hook:PermissionRequest");
  return pedido;
}

/** Os campos do estado enquanto há pedido esperando: o cartão mostra o mais antigo. */
export function camposDaEspera(s: Sessao): Partial<AgentState> {
  const { em: _em, responder: _responder, ...pendentePermissao } = s.pedidosDePermissao[0];
  return {
    status: "waiting_input",
    motivo: "permissao",
    pendenteId: pendentePermissao.toolUseId,
    pendentePermissao,
    hookLatched: false,
  };
}

/** Reflete no estado uma mudança na lista. A pergunta de escolha aberta não é rebaixada. */
export function publicarPermissao(s: Sessao, causa: string): void {
  if (s.estado.status === "waiting_input" && s.estado.motivo === "pergunta") return;
  if (s.pedidosDePermissao.length) s.mudar({ ...camposDaEspera(s), statusReason: causa });
  else if (s.estado.status !== "waiting_input" || s.estado.motivo !== "permissao") return;
  // Sobrou um diálogo que só o terminal responde: a espera segue, sem o cartão do pedido.
  else if (s.esperaNoTerminalEm !== null) s.mudar({ pendenteId: null, pendentePermissao: null, statusReason: causa });
  // O turno da principal acabou durante a espera: volta a idle e solta a fila.
  else if (s.principalOciosa) s.mudar({ status: "idle", hookLatched: true, currentTool: null, statusReason: causa });
  else s.mudar({ status: "working", hookLatched: false, statusReason: causa });
}

/** A caixa de composição na tela prova que não há diálogo no terminal: cobre o que foi respondido lá, sem evento nenhum.
 *  Não vale para pedido de subagente, que espera o hook com a caixa visível. */
export function conferirDialogosNaTela(s: Sessao): void {
  const limite = Date.now() - PEDIDO_DESENHADO_APOS_MS;
  const daPrincipal = (p: PedidoDePermissao): boolean => p.subagentId === null && p.em < limite;
  const soNoTerminal = s.esperaNoTerminalEm !== null && s.esperaNoTerminalEm < limite;
  if (!soNoTerminal && !s.pedidosDePermissao.some(daPrincipal)) return;
  if (!caixaIdentificada(s.telaAtual(), s.contextoDaTela())) return;
  log.info(s.a("estado"), "a caixa de mensagem está na tela: o diálogo de permissão do terminal fechou");
  const causa = "runner:sem diálogo de permissão na tela";
  if (soNoTerminal) {
    s.esperaNoTerminalEm = null;
    s.esperaDeSubagente = false;
    if (!s.pedidosDePermissao.length) publicarPermissao(s, causa);
  }
  retirarPedidos(s, daPrincipal, causa);
}

/** Tira pedidos da lista, soltando o hook de cada um sem decisão, e atualiza o estado. */
export function retirarPedidos(s: Sessao, sai: (p: PedidoDePermissao) => boolean, causa: string): void {
  const saem = s.pedidosDePermissao.filter(sai);
  if (!saem.length) return;
  s.pedidosDePermissao = s.pedidosDePermissao.filter((p) => !saem.includes(p));
  for (const p of saem) p.responder(null);
  publicarPermissao(s, causa);
}

/** Solta todos os hooks sem decisão (sessão parada, PTY morto ou novo): quem chama é que muda o status. */
export function encerrarPedidos(s: Sessao): void {
  const saem = s.pedidosDePermissao;
  s.pedidosDePermissao = [];
  for (const p of saem) p.responder(null);
}

/** Grava o sinal de vida de um subagente. Limpa as entradas sem sinal há mais de 2 h e respeita o teto de entradas
 *  (com o mapa cheio, sai a de sinal mais antigo), para a sessão principal também não acumular. */
export function registrarSubagente(s: Sessao, id: string): void {
  const agora = Date.now();
  for (const [outro, sinal] of s.subagentesAtivos) {
    if (agora - sinal <= SUBAGENTE_SEM_SINAL_MAX_MS) continue;
    s.subagentesAtivos.delete(outro);
    s.subagentePerdido = true;
  }
  if (!s.subagentesAtivos.has(id) && s.subagentesAtivos.size >= SUBAGENTES_RASTREADOS_MAX) {
    let maisAntigo: string | null = null;
    let menor = Infinity;
    for (const [outro, sinal] of s.subagentesAtivos) {
      if (sinal < menor) { menor = sinal; maisAntigo = outro; }
    }
    if (maisAntigo !== null) s.subagentesAtivos.delete(maisAntigo);
    s.subagentePerdido = true;
  }
  s.subagentesAtivos.set(id, agora);
}

/** Teto, em bytes, da soma dos textos guardados para o recibo do Codex (turnos e textos soltos). */
export const TETO_BYTES_TEXTOS_DO_CODEX = 1024 * 1024;

/** Mantém os textos do recibo do Codex dentro do teto de bytes, descartando os mais antigos primeiro. O turno mais novo
 *  (ou, sem turno, o último texto solto) fica, para o recibo do pedido mais recente continuar valendo. */
export function aparaTextosDoCodex(s: Sessao): void {
  const bytes = (t: string): number => Buffer.byteLength(t, "utf8");
  let total = 0;
  for (const t of s.turnosDoCodex) for (const x of t.textos) total += bytes(x);
  for (const x of s.textosSoltosDoCodex) total += bytes(x);
  while (total > TETO_BYTES_TEXTOS_DO_CODEX && s.turnosDoCodex.length > 1) {
    const velho = s.turnosDoCodex.shift()!;
    for (const x of velho.textos) total -= bytes(x);
  }
  while (total > TETO_BYTES_TEXTOS_DO_CODEX && s.textosSoltosDoCodex.length > 1) {
    total -= bytes(s.textosSoltosDoCodex.shift()!);
  }
  const unico = s.turnosDoCodex[0];
  while (total > TETO_BYTES_TEXTOS_DO_CODEX && s.turnosDoCodex.length === 1 && unico && unico.textos.length > 1) {
    total -= bytes(unico.textos.shift()!);
  }
}

export function agendarStop(s: Sessao): void {
  cancelarStopPendente(s);
  s.stopPendente = setTimeout(() => {
    s.stopPendente = null;
    // Antes do mudar: o card e a fila já saem com a resposta registrada.
    registrarResposta(s);
    // Esperando permissão, só anota: quem encerra a espera devolve a idle.
    if (s.estado.status === "waiting_input" && s.estado.motivo === "permissao") s.principalOciosa = true;
    else if (s.estado.status === "working") {
      s.mudar({
        status: "idle",
        hookLatched: true,
        currentTool: null,
        statusReason: `hook:Stop confirmado (${STOP_CONFIRM_MS / 1000}s quieto)`,
      });
    }
    talvezSoltarFila(s);
  }, STOP_CONFIRM_MS);
  s.stopPendente.unref();
}

export function cancelarStopPendente(s: Sessao): void {
  if (s.stopPendente) {
    clearTimeout(s.stopPendente);
    s.stopPendente = null;
  }
}

export function cancelarQuietoDeBoot(s: Sessao): void {
  if (s.quietoDeBoot) {
    clearTimeout(s.quietoDeBoot);
    s.quietoDeBoot = null;
  }
}

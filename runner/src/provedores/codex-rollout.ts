// O rollout do Codex: o arquivo onde o CLI grava a conversa, e a nossa única fonte de
// status e de id de sessão para ele.
//
// Porta de `codex-cli.ts` e `codex-activity.ts` do Bunker (apps/server/src). O Codex
// não tem hooks por `--settings` nem aceita pré-fixar o id da sessão. Ele grava
// `<CODEX_HOME>/sessions/AAAA/MM/DD/rollout-<data>-<uuid>.jsonl`, cuja primeira linha
// (`session_meta`) traz o id e o cwd, e o resto é a conversa. Ler esse arquivo dá:
//   - o id (descoberto por cwd + hora do spawn);
//   - o status (task_started, ferramentas, task_complete);
//   - a conversa do `GET /conversation`.
import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { log } from "../logger.js";
import { mascarar } from "../mascara.js";
import { ABERTURA_SEGURA, abrirArquivoComum } from "../transcript.js";
import { type Leitura, usoDaLinhaDoRollout } from "../uso.js";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ROLLOUT_UUID_RE = new RegExp(`rollout-.*-(${UUID})\\.jsonl$`, "i");
const SO_UUID_RE = new RegExp(`^${UUID}$`, "i");

function normPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** Pastas AAAA/MM/DD existentes, da mais nova para a mais antiga, até `limite`. */
function pastasDeDia(codexHome: string, limite: number): string[] {
  const raiz = path.join(codexHome, "sessions");
  const fora: string[] = [];
  const ler = (dir: string, re: RegExp): string[] => {
    try {
      return fs.readdirSync(dir).filter((d) => re.test(d)).sort().reverse();
    } catch {
      return [];
    }
  };
  for (const ano of ler(raiz, /^\d{4}$/)) {
    for (const mes of ler(path.join(raiz, ano), /^\d{2}$/)) {
      for (const dia of ler(path.join(raiz, ano, mes), /^\d{2}$/)) {
        fora.push(path.join(raiz, ano, mes, dia));
        if (fora.length >= limite) return fora;
      }
    }
  }
  return fora;
}

/** Acha o rollout de uma sessão pelo uuid, nos últimos `maxDias` dias com sessão. */
export function acharRolloutPorId(sessionId: string, codexHome: string, maxDias = 45): string | null {
  if (!SO_UUID_RE.test(sessionId)) return null;
  const sufixo = `-${sessionId.toLowerCase()}.jsonl`;
  for (const dir of pastasDeDia(codexHome, maxDias)) {
    let entradas: string[];
    try {
      entradas = fs.readdirSync(dir);
    } catch {
      continue;
    }
    const f = entradas.find((e) => e.toLowerCase().endsWith(sufixo));
    if (f) return path.join(dir, f);
  }
  return null;
}

/**
 * Lê a primeira linha (session_meta) de um rollout. Ela carrega o `base_instructions`
 * inteiro (dezenas de KB) e pode não caber na janela de leitura; nesse caso o
 * id e o cwd, que vêm ANTES dele no payload, saem por regex.
 */
export function lerMetaDoRollout(arquivo: string): { id: string | null; cwd: string | null; criadoEm: number | null } | null {
  let cabeca = "";
  try {
    const fd = abrirArquivoComum(arquivo);
    try {
      const buf = Buffer.alloc(256 * 1024);
      const lidos = fs.readSync(fd, buf, 0, buf.length, 0);
      cabeca = buf.subarray(0, lidos).toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  if (!cabeca.trim()) return null;
  const nl = cabeca.indexOf("\n");
  if (nl >= 0) {
    try {
      const o = JSON.parse(cabeca.slice(0, nl).trim()) as { payload?: Record<string, unknown> } & Record<string, unknown>;
      const p = (o.payload ?? o) as Record<string, unknown>;
      const id = typeof p.id === "string" ? p.id : typeof p.session_id === "string" ? p.session_id : null;
      const cwd = typeof p.cwd === "string" ? p.cwd : null;
      const quando = Date.parse(typeof p.timestamp === "string" ? p.timestamp : typeof o.timestamp === "string" ? o.timestamp : "");
      if (id || cwd) return { id, cwd, criadoEm: Number.isFinite(quando) ? quando : null };
    } catch {
      /* linha maior que a janela: cai no regex abaixo */
    }
  }
  const idM = cabeca.match(/"session_id"\s*:\s*"([0-9a-f-]{36})"/i) || cabeca.match(/"id"\s*:\s*"([0-9a-f-]{36})"/i);
  const cwdM = cabeca.match(/"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  let cwd: string | null = null;
  if (cwdM) {
    try {
      cwd = JSON.parse(`"${cwdM[1]}"`) as string;
    } catch {
      cwd = cwdM[1];
    }
  }
  if (!idM && !cwd) return null;
  const tsM = cabeca.match(/"timestamp"\s*:\s*"([^"]+)"/);
  const quandoM = tsM ? Date.parse(tsM[1]) : NaN;
  return { id: idM ? idM[1].toLowerCase() : null, cwd, criadoEm: Number.isFinite(quandoM) ? quandoM : null };
}

/**
 * Descobre a sessão que um spawn recém-criado abriu: o rollout mais novo cujo cwd
 * bate e cujo mtime é >= hora do spawn (com 5 s de folga para o relógio e o flush).
 * `excluir` tira os ids que OUTRA sessão deste runner já reivindicou, porque duas
 * sessões Codex na mesma casa têm o mesmo cwd.
 */
export function descobrirRollout(
  cwd: string,
  desdeMs: number,
  codexHome: string,
  excluir: ReadonlySet<string> = new Set(),
): { id: string; arquivo: string } | null {
  const folga = 5_000;
  const alvo = normPath(cwd);
  let melhor: { id: string; arquivo: string; mtimeMs: number } | null = null;
  for (const dir of pastasDeDia(codexHome, 2)) {
    let entradas: string[];
    try {
      entradas = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const f of entradas) {
      const m = f.match(ROLLOUT_UUID_RE);
      if (!m) continue;
      const arquivo = path.join(dir, f);
      let mtimeMs: number;
      try {
        mtimeMs = fs.statSync(arquivo).mtimeMs;
      } catch {
        continue;
      }
      if (mtimeMs < desdeMs - folga) continue;
      const meta = lerMetaDoRollout(arquivo);
      if (!meta) continue;
      if (meta.cwd && normPath(meta.cwd) !== alvo) continue;
      // A conversa NOVA de um spawn nasce depois do spawn. Um rollout cuja sessão começou antes é de
      // outra conversa na mesma casa (o mtime sozinho engana: ela pode ter escrito há pouco).
      if (meta.criadoEm !== null && meta.criadoEm < desdeMs - 2_000) continue;
      const id = (meta.id || m[1]).toLowerCase();
      if (excluir.has(id)) continue;
      if (!melhor || mtimeMs > melhor.mtimeMs) melhor = { id, arquivo, mtimeMs };
    }
  }
  return melhor ? { id: melhor.id, arquivo: melhor.arquivo } : null;
}

/** Os eventos internos que a Sessao já entende (os mesmos que o hook do Claude traz). */
export type EventoInterno = "UserPromptSubmit" | "PreToolUse" | "Stop" | "TextoDoUsuario" | "Compactado";

export interface EventoDoRollout {
  evento: EventoInterno;
  em: number;
  ferramenta?: string;
  /** Só em "Stop": o turno foi abortado, fechou com erro, ou sem texto de resposta nem entrega pelo chat: não é resposta. */
  anormal?: true;
  /** `turn_id` do registro, no começo e no fim do turno. */
  turno?: string;
  /** Só em "TextoDoUsuario": o texto da mensagem do usuário gravada no turno (a que o Codex recebeu de verdade). */
  texto?: string;
}

/** As tools do dgchat com que o agente responde, no painel e no WhatsApp. */
const TOOLS_DE_RESPOSTA: unknown[] = ["reply", "send_file", "whatsapp_reply", "whatsapp_send_file"];

/** O `turn_id` do registro, quando ele é uma resposta entregue por uma tool do dgchat (MCP, sem falha). */
export function turnoRespondidoPeloChat(registro: unknown): string | null {
  const r = registro as { type?: string; payload?: { type?: string; turn_id?: unknown; item?: { type?: string; server?: unknown; tool?: unknown; status?: unknown; result?: { isError?: unknown } | null } } } | null;
  const item = r?.payload?.item;
  if (r?.type !== "event_msg" || r.payload?.type !== "item_completed" || item?.type !== "McpToolCall") return null;
  if (item.server !== "dgchat" || !TOOLS_DE_RESPOSTA.includes(item.tool) || item.status !== "completed" || item.result?.isError === true) return null;
  return typeof r.payload.turn_id === "string" && r.payload.turn_id ? r.payload.turn_id : null;
}

/** Uma linha do rollout vira, ou não, um evento de status. `task_started` é o RECIBO do
 *  Enter (o Codex aceitou o prompt); `task_complete`, `task_aborted` e `turn_aborted`
 *  são o fim do turno; chamada de ferramenta é trabalho em andamento. */
export function eventoDoRollout(registro: unknown, turnoRespondido: string | null = null): EventoDoRollout | null {
  const r = registro as { timestamp?: string; type?: string; payload?: { type?: string; name?: string; message?: unknown; role?: unknown; content?: unknown; error?: unknown; turn_id?: unknown; last_agent_message?: unknown } } | null;
  const em = Date.parse(r?.timestamp ?? "");
  if (!r || !Number.isFinite(em)) return null;
  const tipo = r.payload?.type ?? "";
  // A compactação do contexto (/compact, ou a automática): o Codex grava um registro `compacted` (campos do payload: message,
  // replacement_history, window_number, first_window_id, previous_window_id, window_id) e, logo depois, um
  // event_msg `context_compacted`. É o equivalente do PreCompact do Claude: o recibo do /compact (ver eventos.ts).
  const turno = typeof r.payload?.turn_id === "string" ? { turno: r.payload.turn_id } : {};
  if (r.type === "compacted" || (r.type === "event_msg" && tipo === "context_compacted")) return { evento: "Compactado", em };
  if (r.type === "event_msg") {
    if (tipo === "task_started") return { evento: "UserPromptSubmit", em, ...turno };
    // O que o usuário mandou naquele turno: é com ele que o runner confere de quem é o `task_started` (ver reciboDoTexto).
    if (tipo === "user_message" && typeof r.payload?.message === "string" && r.payload.message.trim() !== "") {
      return { evento: "TextoDoUsuario", em, texto: r.payload.message };
    }
    if (tipo === "task_aborted" || tipo === "turn_aborted") return { evento: "Stop", em, anormal: true, ...turno };
    if (tipo === "task_complete") {
      const fala = r.payload?.last_agent_message;
      const pelaTool = turnoRespondido !== null && turno.turno === turnoRespondido;
      const respondeu = !r.payload?.error && ((typeof fala === "string" && fala.trim() !== "") || pelaTool);
      return { evento: "Stop", em, ...turno, ...(respondeu ? {} : { anormal: true as const }) };
    }
  }
  if (r.type === "response_item" && tipo === "message" && r.payload?.role === "user") {
    const texto = textoDosBlocos(r.payload.content);
    if (texto.trim() !== "") return { evento: "TextoDoUsuario", em, texto };
  }
  if (r.type === "response_item" && (tipo === "function_call" || tipo === "custom_tool_call")) {
    return { evento: "PreToolUse", em, ferramenta: typeof r.payload?.name === "string" ? r.payload.name : undefined };
  }
  return null;
}

/** O erro com que o Codex fechou um turno (`task_complete.error`). */
export interface ErroDeTurnoDoCodex {
  em: number;
  /** `codex_error_info`: unauthorized, usage_limit_exceeded, server_overloaded, other... Vazio quando não veio. */
  categoria: string;
  mensagem: string;
  /** `http_status_code` quando a categoria vem estruturada (ex.: `{"http_connection_failed":{"http_status_code":401}}`). */
  httpStatus: number | null;
  /** `turn_id` do turno que falhou, quando o registro traz. */
  turno?: string;
}

/** Lê o erro do fim de turno do registro `task_complete`; null quando o turno acabou sem erro. */
export function erroDeTurnoDoRollout(registro: unknown): ErroDeTurnoDoCodex | null {
  const r = registro as { timestamp?: string; type?: string; payload?: { type?: string; error?: unknown; turn_id?: unknown } } | null;
  const em = Date.parse(r?.timestamp ?? "");
  if (!r || r.type !== "event_msg" || r.payload?.type !== "task_complete" || !Number.isFinite(em)) return null;
  const e = r.payload.error as { message?: unknown; codex_error_info?: unknown } | string | null | undefined;
  if (!e) return null;
  const turno = typeof r.payload.turn_id === "string" && r.payload.turn_id ? { turno: r.payload.turn_id } : {};
  if (typeof e === "string") return { em, categoria: "", mensagem: e, httpStatus: null, ...turno };
  if (typeof e !== "object") return null;
  const info = e.codex_error_info;
  const categoria = typeof info === "string" ? info : info && typeof info === "object" ? (Object.keys(info)[0] ?? "") : "";
  let httpStatus: number | null = null;
  if (info && typeof info === "object" && categoria) {
    const dentro = (info as Record<string, unknown>)[categoria] as { http_status_code?: unknown } | null | undefined;
    const st = dentro && typeof dentro === "object" ? dentro.http_status_code : undefined;
    if (typeof st === "number" && Number.isInteger(st)) httpStatus = st;
  }
  return { em, categoria, mensagem: typeof e.message === "string" ? e.message : "", httpStatus, ...turno };
}

/**
 * O erro é de login vencido (credencial recusada de vez)? Marcar login expirado trava o agente até um
 * login novo, então só vale com prova de recusa definitiva:
 *   - a categoria `unauthorized` do Codex;
 *   - o status HTTP estruturado 401, em qualquer categoria (ex.: chave de API revogada);
 *   - com categoria `other` ou ausente e sem status estruturado: 401 no texto, ou falha de refresh token
 *     que diga que o token expirou, foi revogado, invalidado ou reusado.
 * Limite de uso, 429, 5xx, servidor fora e queda de rede são passageiros e NUNCA contam, mesmo durante
 * a renovação do token (o Codex trata essas falhas de refresh como transitórias).
 */
const PASSAGEIRO = /\b(429|5\d\d)\b|unavailable|timed? ?out|timeout|temporar|overloaded|connection|network|dns/i;
const RECUSA_DE_REFRESH = /refresh[ _-]?token[\s\S]*\b(expired|revoked|invalid(ated)?|reused|already used)\b|\b(invalid_grant|refresh_token_expired|refresh_token_reused|refresh_token_invalidated|token_expired)\b/i;

export function erroDeLoginDoCodex(e: ErroDeTurnoDoCodex): boolean {
  if (e.categoria === "unauthorized") return true;
  if (e.httpStatus !== null) return e.httpStatus === 401;
  if (e.categoria !== "" && e.categoria !== "other") return false;
  if (PASSAGEIRO.test(e.mensagem)) return /\b401\b/.test(e.mensagem) && !/\b(429|5\d\d)\b/.test(e.mensagem);
  return /\b401\b/.test(e.mensagem) || RECUSA_DE_REFRESH.test(e.mensagem);
}

export interface OpcoesDoVigia {
  /** Devolve o rollout a ler agora, ou null enquanto ele não existe. Chamado a cada pulso. */
  resolverArquivo: () => string | null;
  /** Eventos mais antigos que isto são do passado (de antes do spawn) e são ignorados. */
  desdeMs: number;
  aoEvento: (e: EventoDoRollout) => void;
  /** Chamado a cada `token_count` com `rate_limits`, inclusive os de antes do spawn: o uso da
   *  assinatura vale mesmo que a medição seja de uma conversa anterior. */
  aoUso?: (u: { leitura: Leitura; em: number }) => void;
  /** Chamado quando um turno termina com erro (depois do `Stop` do mesmo registro). Só os de depois do spawn. */
  aoErroDeTurno?: (e: ErroDeTurnoDoCodex) => void;
  /** Chamado quando o vigia vincula um arquivo pela primeira vez. true = rollout recém-criado pelo spawn desta sessão: lê desde o
   *  início, em blocos, para não perder o `task_started` e o texto do usuário do primeiro turno. Sem isto (ou false), o arquivo é
   *  de uma conversa antiga retomada e a leitura salta para o último MiB. */
  lerDesdeOInicio?: (arquivo: string) => boolean;
  intervaloMs?: number;
}

/** Tamanho de cada leitura do rollout: a memória fica limitada mesmo quando o arquivo já nasce grande. */
export const BLOCO_DO_ROLLOUT_BYTES = 256 * 1024;

/**
 * Lê o rollout aos poucos (leitura incremental em blocos de 256 KiB, até alcançar o fim que o arquivo tinha no pulso) e entrega os
 * eventos NA ORDEM em que foram gravados. Devolve a função que para o vigia.
 * Diferente do Bunker, não colapsa os eventos de um pulso em um só: o recibo do
 * Enter conta cada `task_started`.
 */
export function vigiarRollout(op: OpcoesDoVigia, blocoBytes: number = BLOCO_DO_ROLLOUT_BYTES): () => void {
  let parado = false;
  let ocupado = false;
  let arquivo: string | null = null;
  let deslocamento = 0;
  let resto = "";
  // O último turno com resposta entregue pelo chat: o `task_complete` dele pode vir sem texto.
  let turnoPeloChat: string | null = null;
  // Um caractere multibyte pode ficar cortado na fronteira de dois blocos: o decodificador guarda os bytes soltos para o bloco
  // seguinte. É um por arquivo e recomeça quando o arquivo troca ou é truncado.
  let decodificador = new StringDecoder("utf8");
  const pulso = async (): Promise<void> => {
    if (parado || ocupado) return;
    ocupado = true;
    let fd: fs.promises.FileHandle | undefined;
    try {
      const proximo = op.resolverArquivo();
      if (!proximo) return;
      fd = await fs.promises.open(proximo, ABERTURA_SEGURA);
      const st = await fd.stat();
      if (!st.isFile()) throw new Error(`${proximo} não é um arquivo comum`);
      if (proximo !== arquivo || st.size < deslocamento) {
        // Troca de arquivo (conversa trocada por dentro): começa do fim, para não repetir turnos já vistos ou antigos.
        const trocou = arquivo !== null && proximo !== arquivo;
        arquivo = proximo;
        deslocamento = trocou ? st.size : op.lerDesdeOInicio?.(proximo) ? 0 : Math.max(0, st.size - 1024 * 1024);
        resto = "";
        decodificador = new StringDecoder("utf8");
      }
      const fim = st.size;
      while (deslocamento < fim && !parado) {
      const buf = Buffer.alloc(Math.min(fim - deslocamento, blocoBytes));
      const { bytesRead } = await fd.read(buf, 0, buf.length, deslocamento);
      if (bytesRead === 0) break;
      deslocamento += bytesRead;
      const linhas = (resto + decodificador.write(buf.subarray(0, bytesRead))).split("\n");
      resto = linhas.pop() ?? "";
      if (resto.length > 2 * 1024 * 1024) resto = "";
      for (const linha of linhas) {
        if (!linha.trim()) continue;
        let reg: unknown;
        try {
          reg = JSON.parse(linha);
        } catch {
          continue; // o primeiro fragmento de uma leitura no meio do arquivo pode estar cortado
        }
        turnoPeloChat = turnoRespondidoPeloChat(reg) ?? turnoPeloChat;
        const ev = eventoDoRollout(reg, turnoPeloChat);
        if (ev && ev.em >= op.desdeMs && !parado) op.aoEvento(ev);
        if (op.aoErroDeTurno && !parado) {
          const erro = erroDeTurnoDoRollout(reg);
          if (erro && erro.em >= op.desdeMs) op.aoErroDeTurno(erro);
        }
        // A medição de uso é acessória: um registro estranho nela não pode derrubar o lote e levar
        // junto o fim de turno que vem depois (revisão adversarial do PR #58).
        if (op.aoUso && !parado) {
          try {
            const uso = usoDaLinhaDoRollout(reg);
            if (uso) op.aoUso(uso);
          } catch (err) {
            log.aviso("uso", `ignorei uma medição de uso do rollout que não consegui ler: ${err instanceof Error ? err.message : err}; os eventos da sessão seguem`);
          }
        }
      }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        log.aviso("codex", `o vigia do rollout reclamou: ${err instanceof Error ? err.message : err}; tento de novo no próximo pulso`);
      }
    } finally {
      await fd?.close();
      ocupado = false;
    }
  };
  const timer = setInterval(() => void pulso(), op.intervaloMs ?? 1_000);
  timer.unref?.();
  void pulso();
  return () => {
    parado = true;
    clearInterval(timer);
  };
}

export interface MensagemDoRollout {
  role: string;
  text: string;
}

/** Contexto que o Codex injeta como mensagem de usuário e que não é fala de ninguém. */
const CONTEXTO_INJETADO = ["<environment_context>", "<user_instructions>", "# AGENTS.md"];

function textoDosBlocos(conteudo: unknown): string {
  if (typeof conteudo === "string") return conteudo;
  if (!Array.isArray(conteudo)) return "";
  const partes: string[] = [];
  for (const b of conteudo) {
    if (b && typeof b === "object" && typeof (b as { text?: unknown }).text === "string") {
      partes.push((b as { text: string }).text);
    }
  }
  return partes.join("");
}

/** As últimas `quantas` mensagens de texto da conversa, mais antiga primeiro (mesmo
 *  formato e mesmo limite do transcript do Claude). */
export function mensagensDoRollout(arquivo: string, quantas = 6, segredos?: Iterable<string>): MensagemDoRollout[] | null {
  let cru: string;
  try {
    cru = fs.readFileSync(arquivo, "utf8");
  } catch (err) {
    log.erro(
      "conversa",
      `não consegui ler ${arquivo}: ${err instanceof Error ? err.message : err}`,
      "conferir a permissão de leitura do rollout; a conversa não foi perdida, só não foi lida",
    );
    return null;
  }
  const fora: MensagemDoRollout[] = [];
  for (const linha of cru.split("\n")) {
    if (!linha.trim()) continue;
    let o: { type?: string; payload?: { type?: string; role?: string; content?: unknown } };
    try {
      o = JSON.parse(linha) as typeof o;
    } catch {
      continue; // linha truncada no fim do arquivo é normal enquanto o CLI escreve
    }
    const p = o.payload;
    if (o.type !== "response_item" || p?.type !== "message") continue;
    if (p.role !== "user" && p.role !== "assistant") continue;
    const texto = textoDosBlocos(p.content).trim();
    if (!texto) continue;
    if (p.role === "user" && CONTEXTO_INJETADO.some((c) => texto.startsWith(c))) continue;
    fora.push({ role: p.role, text: mascarar(texto, segredos) });
  }
  return fora.slice(-Math.max(1, quantas));
}

export type InspecaoDoRollout =
  /** `copias`: quantos arquivos têm este id; só passa de 1 com `contarCopias`. */
  | { estado: "achou"; arquivo: string; copias: number }
  | { estado: "nao-existe" }
  | { estado: "inconclusivo"; motivo: string };

/** Como acharRolloutPorId (em TODOS os dias com sessão), mas separa "não existe" (a pasta de sessões foi varrida e o
 *  id não está nela, ou ela não existe: ENOENT) de "não deu para saber" (qualquer outro erro ao ler uma pasta). Quem
 *  abandona uma conversa com base na ausência precisa dessa diferença. */
export function inspecionarRolloutPorId(sessionId: string, codexHome: string, contarCopias = false): InspecaoDoRollout {
  if (!SO_UUID_RE.test(sessionId)) return { estado: "nao-existe" };
  const sufixo = `-${sessionId.toLowerCase()}.jsonl`;
  const ler = (dir: string): string[] | "ausente" => {
    try {
      return fs.readdirSync(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return "ausente";
      throw err;
    }
  };
  try {
    const raiz = path.join(codexHome, "sessions");
    const anos = ler(raiz);
    if (anos === "ausente") return { estado: "nao-existe" };
    let copias = 0;
    let arquivo = "";
    for (const ano of anos.filter((d) => /^\d{4}$/.test(d)).sort().reverse()) {
      const meses = ler(path.join(raiz, ano));
      if (meses === "ausente") continue;
      for (const mes of meses.filter((d) => /^\d{2}$/.test(d)).sort().reverse()) {
        const dias = ler(path.join(raiz, ano, mes));
        if (dias === "ausente") continue;
        for (const dia of dias.filter((d) => /^\d{2}$/.test(d)).sort().reverse()) {
          const dir = path.join(raiz, ano, mes, dia);
          const arquivos = ler(dir);
          if (arquivos === "ausente") continue;
          for (const f of arquivos.filter((e) => e.toLowerCase().endsWith(sufixo))) {
            if (!contarCopias) return { estado: "achou", arquivo: path.join(dir, f), copias: 1 };
            copias += 1;
            arquivo ||= path.join(dir, f);
          }
        }
      }
    }
    return copias ? { estado: "achou", arquivo, copias } : { estado: "nao-existe" };
  } catch (err) {
    return { estado: "inconclusivo", motivo: err instanceof Error ? err.message : String(err) };
  }
}

/** Quanto do fim do rollout se lê atrás do acesso salvo. O Codex o regrava a cada turno, então ele costuma estar perto do fim. */
const TETO_DO_ACESSO_SALVO_BYTES = 32 * 1024 * 1024;

/** As linhas de um arquivo, da última para a primeira, até `teto` bytes (passou disso, lança erro). */
function* linhasDoFim(arquivo: string, teto: number, bloco = 1024 * 1024): Generator<string> {
  const fd = abrirArquivoComum(arquivo);
  try {
    let fim = fs.fstatSync(fd).size;
    const piso = fim - teto;
    let resto: Buffer[] = []; // o começo ainda incompleto da linha, do pedaço mais antigo para o mais novo
    while (fim > 0) {
      if (fim <= piso) throw new Error(`não achei o registro nos últimos ${teto} bytes`);
      const buf = Buffer.alloc(Math.min(bloco, fim));
      const lidos = fs.readSync(fd, buf, 0, buf.length, fim - buf.length);
      if (lidos !== buf.length) throw new Error("o arquivo mudou de tamanho durante a leitura");
      fim -= buf.length;
      let ate = buf.length;
      for (let nl = buf.lastIndexOf(10); nl >= 0; nl = nl > 0 ? buf.lastIndexOf(10, nl - 1) : -1) {
        yield Buffer.concat([buf.subarray(nl + 1, ate), ...resto]).toString("utf8");
        resto = [];
        ate = nl;
      }
      resto.unshift(buf.subarray(0, ate));
    }
    yield Buffer.concat(resto).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

/** O acesso que o `codex resume` traria de volta nesta conversa: o total ou menor que ele. Segue a escolha do próprio Codex (0.167.1,
 *  `PersistedResumeSettings::from_history`): vale o último `thread_settings_applied` da conversa (o sem dono conta se
 *  vier depois de um dela); sem nenhum, o último registro. "incerto", com aviso, quando não dá para
 *  ler ou quando há mais de um arquivo com o mesmo id e não se sabe qual o Codex vai abrir. */
export function acessoSalvo(sessionId: string, codexHome: string, area: string, teto = TETO_DO_ACESSO_SALVO_BYTES): "total" | "menor" | "incerto" {
  type Registro = { thread_id?: unknown; permission_profile?: { type?: unknown }; sandbox_policy?: { type?: unknown } };
  const qual = (r: Registro | null) => (r?.permission_profile?.type === "disabled" || r?.sandbox_policy?.type === "danger-full-access" ? "total" : "menor");
  try {
    const r = inspecionarRolloutPorId(sessionId, codexHome, true);
    if (r.estado !== "achou") throw new Error(r.estado === "inconclusivo" ? r.motivo : "não achei o rollout");
    if (r.copias > 1) throw new Error(`há ${r.copias} arquivos com o id desta conversa`);
    let ultimo: Registro | null = null;
    let semDono: Registro | null = null;
    for (const linha of linhasDoFim(r.arquivo, teto)) {
      if (!linha.includes("thread_settings_applied") && !linha.includes("turn_context")) continue;
      let o: { type?: string; payload?: Registro & { type?: string; thread_settings?: Registro } };
      try {
        o = JSON.parse(linha);
      } catch {
        continue; // a última linha pode ter ficado pela metade
      }
      if (o?.type === "turn_context") ultimo ??= o.payload ?? null;
      if (o?.type !== "event_msg" || o.payload?.type !== "thread_settings_applied") continue;
      const settings = o.payload.thread_settings ?? null;
      const dono = o.payload.thread_id;
      ultimo ??= settings;
      if (typeof dono !== "string") semDono ??= settings;
      else if (dono.toLowerCase() === sessionId.toLowerCase()) return qual(semDono ?? settings);
      else semDono = null;
    }
    return qual(ultimo);
  } catch (err) {
    log.aviso(
      area,
      `não consegui ler o acesso salvo na conversa ${sessionId} (${err instanceof Error ? err.message : String(err)}); ` +
        "por segurança, a conversa volta só com leitura. Para trabalhar com o acesso normal, abrir uma conversa nova",
    );
    return "incerto";
  }
}

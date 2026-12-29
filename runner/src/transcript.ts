// Ler a conversa do agente de volta do disco.
//
// O `agents-server` pede isto para mostrar as últimas trocas na tela da pessoa
// (`conversaDoCard`), e o painel do DG Claw usa o mesmo caminho. É uma leitura
// pequena de propósito: as últimas N mensagens de texto, sem tool call, sem
// sidechain e sem o system-reminder, que é o que alguém quer ver ao abrir a
// janela. Análise profunda de transcript é problema do Bunker, não do runner.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { log } from "./logger.js";
import { mascarar } from "./mascara.js";

export interface Mensagem {
  role: string;
  text: string;
}

/** A pasta onde o CLI guarda as sessões. Respeita CLAUDE_CONFIG_DIR, que é o que
 *  um agente com config próprio usa: procurar só em ~/.claude devolveria "sem
 *  conversa" para um agente que tem conversa. */
function pastaDeProjetos(configDir?: string | null): string {
  const casa = configDir?.trim() || process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), ".claude");
  return path.join(casa, "projects");
}

/**
 * Acha o arquivo de uma sessão pelo id. Varre as pastas de projeto em vez de
 * calcular o nome a partir do cwd porque o encoding do nome muda entre
 * plataformas, e porque um `/resume` digitado dentro do TUI grava a sessão sob
 * outra pasta. Varredura de umas dezenas de diretórios é barata; errar o nome
 * calculado custa uma janela de conversa vazia sem nenhum erro no caminho.
 */
export function acharArquivoDaSessao(sessionId: string, configDir?: string | null): string | null {
  const r = inspecionarArquivoDaSessao(sessionId, configDir);
  if (r.estado === "inconclusivo") {
    log.aviso("conversa", `não consegui varrer ${pastaDeProjetos(configDir)}: ${r.motivo}`);
  }
  return r.estado === "achou" ? r.arquivo : null;
}

export type InspecaoDoTranscript =
  | { estado: "achou"; arquivo: string }
  | { estado: "nao-existe" }
  | { estado: "inconclusivo"; motivo: string };

/** Transcript e rollout ficam na casa que o agente escreve: FIFO ou link no lugar deles não pode prender nem desviar o
 *  runner. */
export const ABERTURA_SEGURA = fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW;

/** Abre para leitura só um arquivo comum; quem chama lê pelo descritor devolvido e o fecha. Lança no resto. */
export function abrirArquivoComum(arquivo: string): number {
  const fd = fs.openSync(arquivo, ABERTURA_SEGURA);
  if (fs.fstatSync(fd).isFile()) return fd;
  fs.closeSync(fd);
  throw new Error(`${arquivo} não é um arquivo comum`);
}

/** O arquivo existe? Só ENOENT e ENOTDIR (ausência comprovada) dão false; qualquer outro erro (permissão, I/O) sobe,
 *  porque "não consegui olhar" não é "não existe". */
function existe(caminho: string): boolean {
  try {
    if (fs.lstatSync(caminho).isFile()) return true;
    throw new Error("não é um arquivo comum"); // não é ausência: quem decide por "não existe" não pode cair aqui
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw err;
  }
}

/** Como acharArquivoDaSessao, mas separa "não existe" (a pasta foi varrida e o id não está nela) de "não deu para
 *  saber" (erro ao ler o disco). Quem decide algo grave com base na ausência precisa dessa diferença. */
export function inspecionarArquivoDaSessao(sessionId: string, configDir?: string | null): InspecaoDoTranscript {
  const raiz = pastaDeProjetos(configDir);
  let entradas: string[];
  try {
    entradas = fs.readdirSync(raiz);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { estado: "nao-existe" };
    return { estado: "inconclusivo", motivo: err instanceof Error ? err.message : String(err) };
  }
  // Um erro numa pasta de projeto (EACCES, ELOOP...) não interrompe a busca: o arquivo pode estar na pasta
  // seguinte. O erro é guardado, a varredura continua, e só se não achar em nenhuma é que o resultado é
  // "inconclusivo" (não deu para olhar tudo), nunca "não existe".
  const erros: string[] = [];
  const olhar = (alvo: string): boolean => {
    try {
      return existe(alvo);
    } catch (err) {
      erros.push(`${alvo}: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  };
  for (const dir of entradas) {
    const alvo = path.join(raiz, dir, `${sessionId}.jsonl`);
    if (olhar(alvo)) return { estado: "achou", arquivo: alvo };
  }
  // Algumas instalações gravam o jsonl solto na raiz.
  const solto = path.join(raiz, `${sessionId}.jsonl`);
  if (olhar(solto)) return { estado: "achou", arquivo: solto };
  if (erros.length) return { estado: "inconclusivo", motivo: `não consegui olhar ${erros.length} lugar(es): ${erros.slice(0, 3).join("; ")}` };
  return { estado: "nao-existe" };
}

function textoDoConteudo(conteudo: unknown): string {
  if (typeof conteudo === "string") return conteudo;
  if (!Array.isArray(conteudo)) return "";
  const partes: string[] = [];
  for (const bloco of conteudo) {
    if (bloco && typeof bloco === "object" && (bloco as { type?: string }).type === "text") {
      const t = (bloco as { text?: string }).text;
      if (typeof t === "string") partes.push(t);
    }
  }
  return partes.join("");
}

/** As últimas `quantas` mensagens de texto da sessão, mais antiga primeiro, com os segredos mascarados. */
export function ultimasMensagens(
  sessionId: string,
  quantas = 6,
  configDir?: string | null,
  segredos?: Iterable<string>,
): Mensagem[] | null {
  const arquivo = acharArquivoDaSessao(sessionId, configDir);
  if (!arquivo) {
    log.info("conversa", `não achei o arquivo da sessão ${sessionId} (a conversa pode ainda não ter primeira troca)`);
    return null;
  }
  let cru: string;
  try {
    cru = fs.readFileSync(arquivo, "utf8");
  } catch (err) {
    log.erro(
      "conversa",
      `não consegui ler ${arquivo}: ${err instanceof Error ? err.message : err}`,
      "conferir permissão de leitura do arquivo de sessão; a conversa não foi perdida, só não foi lida",
    );
    return null;
  }
  const fora: Mensagem[] = [];
  for (const linha of cru.split("\n")) {
    if (!linha.trim()) continue;
    let d: Record<string, unknown>;
    try {
      d = JSON.parse(linha) as Record<string, unknown>;
    } catch {
      continue; // linha truncada no fim do arquivo é normal enquanto o CLI escreve
    }
    // Sidechain é conversa de subagente: não é o que a pessoa mandou nem o que o
    // agente respondeu a ela.
    if (d.isSidechain === true) continue;
    const msg = d.message as { role?: string; content?: unknown } | undefined;
    if (!msg?.role) continue;
    if (msg.role !== "user" && msg.role !== "assistant") continue;
    const texto = textoDoConteudo(msg.content).trim();
    if (!texto) continue;
    // O system-reminder e os comandos locais são ruído de mecanismo, não fala.
    if (texto.startsWith("<system-reminder>") || texto.startsWith("<command-name>")) continue;
    // O histórico também é tela: valor do cofre que o agente tenha escrito não sai daqui.
    fora.push({ role: msg.role, text: mascarar(texto, segredos) });
  }
  return fora.slice(-Math.max(1, quantas));
}

const CAUDA_DO_TRANSCRIPT = 16 * 1024;

/** Os últimos ~16 KB do arquivo, começando numa linha inteira. Lança se não conseguir ler. */
export function lerCauda(arquivo: string, bytes: number = CAUDA_DO_TRANSCRIPT): string {
  const fd = abrirArquivoComum(arquivo);
  try {
    const { size } = fs.fstatSync(fd);
    const inicio = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - inicio);
    fs.readSync(fd, buf, 0, buf.length, inicio);
    let cauda = buf.toString("utf8");
    // Começar no meio do arquivo corta a primeira linha ao meio: descarta.
    if (inicio > 0) cauda = cauda.slice(cauda.indexOf("\n") + 1);
    return cauda;
  } finally {
    fs.closeSync(fd);
  }
}

/** Registros de metadados do transcript, sem conteúdo de conversa (conferidos em transcripts reais). */
const TIPOS_DE_METADADOS = ["ai-title", "summary", "file-history-snapshot", "custom-title", "agent-name", "last-prompt", "mode", "permission-mode"];

/** Os dois textos exatos que o Claude Code grava quando o Esc interrompe o turno. */
const TEXTOS_DE_INTERRUPCAO = ["[Request interrupted by user]", "[Request interrupted by user for tool use]"];

function ehMensagemDeInterrupcao(o: { type?: string; message?: { content?: unknown } }): boolean {
  if (o.type !== "user" || !o.message || typeof o.message !== "object") return false;
  const c = o.message.content;
  if (typeof c === "string") return TEXTOS_DE_INTERRUPCAO.includes(c);
  if (!Array.isArray(c) || c.length !== 1) return false;
  const b = c[0] as { type?: unknown; text?: unknown } | null;
  return !!b && typeof b === "object" && typeof b.text === "string" && TEXTOS_DE_INTERRUPCAO.includes(b.text);
}

/**
 * O turno acabou? O Claude Code grava `system/turn_duration` (logo depois de `stop_hook_summary`) ao
 * fim de todo turno. Lê só os últimos ~16 KB e olha a ÚLTIMA linha JSON válida: se for uma dessas e
 * mais nova que `desdeMs` (o começo do turno atual), o turno acabou. Qualquer outra coisa (tool_use,
 * assistant parcial, tool_result) quer dizer que segue trabalhando. Sem arquivo, não afirma nada.
 */
export function turnoEncerradoNoTranscript(
  sessionId: string,
  desdeMs: number,
  configDir?: string | null,
  /** Horário do último Esc escrito neste mesmo terminal (null se não houve): sem ele a mensagem de interrupção não vale. */
  escEm: number | null = null,
): { encerrado: boolean; motivo: string; interrompido?: true } {
  const arquivo = acharArquivoDaSessao(sessionId, configDir);
  if (!arquivo) return { encerrado: false, motivo: `transcript da sessão ${sessionId} não encontrado` };
  let cauda: string;
  try {
    cauda = lerCauda(arquivo);
  } catch (err) {
    log.aviso("conversa", `não consegui ler o fim de ${arquivo}: ${err instanceof Error ? err.message : err}`);
    return { encerrado: false, motivo: "transcript ilegível" };
  }
  const linhas = cauda.split("\n");
  for (let i = linhas.length - 1; i >= 0; i--) {
    if (!linhas[i].trim()) continue;
    let o: { type?: string; subtype?: string; timestamp?: string; message?: { content?: unknown } };
    try {
      const lido: unknown = JSON.parse(linhas[i]);
      if (!lido || typeof lido !== "object" || Array.isArray(lido)) continue;
      o = lido as typeof o;
    } catch {
      continue;
    }
    const rotulo = `${o.type ?? "?"}${o.subtype ? "/" + o.subtype : ""}`;
    const fimNormal = o.type === "system" && (o.subtype === "turn_duration" || o.subtype === "stop_hook_summary");
    // Esc do Parar: o Claude Code grava uma mensagem de usuário com o texto exato de interrupção e não dispara o hook Stop.
    // Só metadados conhecidos são pulados; qualquer outro registro depois do marcador (queue-operation, attachment, system,
    // user, assistant...) impede a prova.
    if (!fimNormal && typeof o.type === "string" && TIPOS_DE_METADADOS.includes(o.type)) continue;
    if (!fimNormal && !ehMensagemDeInterrupcao(o)) {
      return { encerrado: false, motivo: `última linha é ${rotulo}` };
    }
    const quando = o.timestamp ? Date.parse(o.timestamp) : NaN;
    if (!Number.isFinite(quando)) return { encerrado: false, motivo: `${rotulo} sem timestamp válido` };
    if (quando <= desdeMs) return { encerrado: false, motivo: `${rotulo} é anterior ao começo do turno atual` };
    // A frase de interrupção sozinha não prova nada (o usuário pode digitá-la): só vale com um Esc nosso, deste terminal, logo antes.
    if (!fimNormal && (escEm === null || quando < escEm)) {
      return { encerrado: false, motivo: "a mensagem de interrupção não tem um Esc deste terminal antes dela" };
    }
    return fimNormal
      ? { encerrado: true, motivo: `última linha é ${rotulo}` }
      : { encerrado: true, motivo: "última linha é a interrupção do usuário", interrompido: true };
  }
  return { encerrado: false, motivo: "nenhuma linha JSON válida no fim do transcript" };
}

/** A única saída do CLI que vale como recusa do /compact. Qualquer outro texto não conta. */
const RX_RECUSA_DO_COMPACT = /^Not enough messages to compact\.?$/;

/**
 * O CLI recusou o último `/compact`? Quando a conversa é curta demais ("Not enough messages to compact."), o
 * Claude Code dispara o hook PreCompact, grava uma linha `system/local_command` com `commandRun.command` "compact"
 * e NÃO dispara SessionStart nem Stop. A recusa é a linha mais recente desse tipo, mais nova que `desdeMs` (o
 * instante do PreCompact), cujo texto (sem as tags local-command) é exatamente a mensagem de recusa, e depois da
 * qual só vieram metadados conhecidos (outro local_command, turn_duration, linha sem type): qualquer outra linha
 * (conversa, ferramenta, fila, anexo, resumo, `compact_boundary`) mostra que o agente seguiu ou o compact aconteceu,
 * e a recusa já não explica o estado.
 * Devolve só o veredito: o texto cru do transcript nunca sai daqui, para não ir parar no log.
 * Sem arquivo ou sem a linha, não afirma nada.
 */
export function compactRecusadoNoTranscript(
  sessionId: string,
  desdeMs: number,
  configDir?: string | null,
): { recusado: boolean } {
  const arquivo = acharArquivoDaSessao(sessionId, configDir);
  if (!arquivo) return { recusado: false };
  let cauda: string;
  try {
    cauda = lerCauda(arquivo);
  } catch (err) {
    log.aviso("conversa", `não consegui ler o fim de ${arquivo}: ${err instanceof Error ? err.message : err}`);
    return { recusado: false };
  }
  let recusado = false;
  for (const linha of cauda.split("\n")) {
    if (!linha.trim()) continue;
    let o: { type?: string; subtype?: string; timestamp?: unknown; content?: unknown; commandRun?: { command?: unknown } };
    try {
      const lido: unknown = JSON.parse(linha);
      if (!lido || typeof lido !== "object" || Array.isArray(lido)) continue;
      o = lido as typeof o;
    } catch {
      // Linha ilegível (por exemplo, uma linha ainda sendo escrita): não dá para saber se o agente seguiu,
      // então a recusa anterior deixa de valer e a próxima leitura decide.
      recusado = false;
      continue;
    }
    // A recusa só é aceita na linha de controle que o próprio CLI grava (system/local_command do comando compact).
    // Uma linha de usuário pode citar o mesmo texto (inclusive com a tag local-command-stderr) e nunca conta.
    const ehRecusaCandidata = o.type === "system" && o.subtype === "local_command" && o.commandRun?.command === "compact";
    if (!ehRecusaCandidata) {
      // Depois da recusa só valem metadados conhecidos (outro local_command, turn_duration, títulos, linha sem type).
      // Qualquer outra coisa (conversa, ferramenta, fila, anexo, resumo, fronteira de compact) mostra que o agente seguiu.
      const metadado =
        o.type === undefined || o.type === "ai-title" || o.type === "custom-title" ||
        (o.type === "system" && (o.subtype === "local_command" || o.subtype === "turn_duration"));
      if (!metadado) recusado = false;
      continue;
    }
    if (typeof o.timestamp !== "string") continue;
    const quando = Date.parse(o.timestamp);
    if (!Number.isFinite(quando) || quando < desdeMs) continue;
    const texto = typeof o.content === "string" ? o.content.replace(/<\/?local-command-(?:stdout|stderr)>/g, "").replace(/\s+/g, " ").trim() : "";
    recusado = RX_RECUSA_DO_COMPACT.test(texto);
  }
  return { recusado };
}

/** O texto que o Claude Code mostra (e devolve em `claude -p`) quando o OAuth da conta morreu. */
export const RX_LOGIN_EXPIRADO =
  /login expired|please run \/login|oauth session expired|could not be refreshed|failed to authenticate|invalid api key/i;

/**
 * O fim do transcript é a linha sintética de "login expirado"? Quando o OAuth morre, o Claude Code
 * grava uma linha assistant com `message.model "<synthetic>"`, `isApiErrorMessage true`, `error
 * "authentication_failed"` e o texto "Login expired · Please run /login", e NÃO dispara o hook Stop.
 *
 * Olha a ÚLTIMA linha de mensagem (user/assistant; as `system` e outras de bookkeeping são puladas):
 * se for a sintética, expirou; se for qualquer outra coisa, o agente já falou depois. Só vale se a
 * linha for mais nova que `maisNovaQue` (ms): a data da credencial, porque um login refeito depois
 * do erro deixa a linha velha no arquivo para sempre e ela não pode derrubar o agente de novo.
 */
export function loginExpiradoNoFimDoTranscript(
  sessionId: string,
  maisNovaQue: number,
  configDir?: string | null,
): { expirado: boolean; quando: number | null; motivo: string } {
  // Mesmas regras do leitor de erro de sistema (sidechain ignorado, só metadados pulados, linha final incompleta sem
  // prova), e só vale a categoria login com o código authentication_failed ou o texto do login vencido.
  const r = erroDeSistemaNoFimDoTranscript(sessionId, 0, configDir);
  if (!r.erro) return { expirado: false, quando: r.quando, motivo: r.motivo };
  if (!loginConfirmado(r.categoria, r.codigo, r.texto)) {
    return { expirado: false, quando: null, motivo: "a última mensagem não é o erro de login" };
  }
  if (r.quando === null || r.quando <= maisNovaQue) {
    return { expirado: false, quando: r.quando, motivo: "o erro de login é anterior à credencial atual" };
  }
  return { expirado: true, quando: r.quando, motivo: "a última mensagem é o erro sintético de login expirado" };
}

/** As categorias de resposta de sistema do Claude Code. Os mesmos nomes de scripts/_lib/saude_sessao.py. */
export type CategoriaDeErroDeSistema = "login" | "limite" | "sobrecarga" | "assinatura" | "erro_api";

// As mesmas regras de classificar_texto_erro (scripts/_lib/saude_sessao.py), na mesma ordem: mexeu aqui, mexa lá.
const RX_CONTEXTO = /prompt is too long|context (window|length)|too many tokens|input length|exceeds? the (maximum|context)|maximum context/i;
const RX_ASSINATURA = /payment is past due|pay or renew/i;
const RX_LOGIN_AMPLO =
  /\/login|login expired|not logged in|please log ?in|invalid api key|authentication|unauthori[sz]ed|\b401\b|oauth|organization membership|\b403\b|invalid x-api-key|credentials|could not be refreshed|failed to authenticate/i;
const RX_LIMITE =
  /usage limit|hit your limit|weekly limit|\d+-hour limit|session limit|limit reached|limit will reset|rate.?limit|out of (extra )?usage|credit balance|billing|quota|\b429\b|too many requests|resets? at/i;
const RX_SOBRECARGA =
  /overloaded|internal server error|server error|connection lost|mid-response|response stopped arriving|\b5(00|02|03|04|29)\b|timed? ?out|econnreset|socket hang up|service unavailable|bad gateway/i;

/**
 * Para uma resposta de sistema JÁ conhecida (linha sintética com isApiErrorMessage, ou o StopFailure), diz de que
 * categoria é. O "prompt is too long" não tem categoria própria aqui: vira erro_api (é a ordem do Python que impede
 * o "exceeds the maximum" de cair em limite).
 */
export function categoriaDoErroDeSistema(error: string | null | undefined, texto: string): CategoriaDeErroDeSistema {
  // O código estruturado conhecido manda: um server_error que fale em "authentication" continua sendo sobrecarga.
  const conhecida = typeof error === "string" ? CODIGOS_DE_ERRO_CONHECIDOS[error] : undefined;
  if (conhecida) return conhecida;
  const t = texto ?? "";
  if (RX_CONTEXTO.test(t)) return "erro_api";
  if (RX_ASSINATURA.test(t)) return "assinatura";
  if (RX_LOGIN_AMPLO.test(t)) return "login";
  if (RX_LIMITE.test(t)) return "limite";
  if (RX_SOBRECARGA.test(t)) return "sobrecarga";
  return "erro_api";
}

/** Falha de credencial confirmada: só com o código `authentication_failed` ou o texto do login vencido. Um 403 de modelo negado
 *  também cai na categoria login, e refazer o login não o resolve. */
export function loginConfirmado(categoria: CategoriaDeErroDeSistema | null, codigo: string | null | undefined, texto: string): boolean {
  return categoria === "login" && (codigo === "authentication_failed" || RX_LOGIN_EXPIRADO.test(texto));
}

/** A categoria que vai para o `ultimoErro` do card. `login` segura o reinício automático, então só entra confirmado. */
export function categoriaParaOCard(codigo: string | null | undefined, texto: string): "login" | "limite" | "sobrecarga" | "outro" {
  const c = categoriaDoErroDeSistema(codigo, texto);
  if (c === "login") return loginConfirmado(c, codigo, texto) ? "login" : "outro";
  return c === "limite" || c === "sobrecarga" ? c : "outro";
}

/** O `error` estruturado da linha sintética (e do hook StopFailure) que o runner conhece, e a categoria dele. */
export const CODIGOS_DE_ERRO_CONHECIDOS: Record<string, CategoriaDeErroDeSistema> = Object.assign(Object.create(null), {
  authentication_failed: "login",
  rate_limit: "limite",
  server_error: "sobrecarga",
  oauth_org_not_allowed: "assinatura",
});

/** O motivo de status para um erro do sistema: só código CONHECIDO entra (texto livre do servidor nunca vira statusReason). */
export function motivoDeErroDeSistema(prefixo: string, error: string | null | undefined, categoria: CategoriaDeErroDeSistema): string {
  const codigo = typeof error === "string" && error in CODIGOS_DE_ERRO_CONHECIDOS ? `${error} ` : "";
  return `${prefixo} ${codigo}(${categoria})`;
}

const TEXTO_DE_ERRO_MAX = 400;
/** O erro de sistema lê uma cauda maior: um attachment grande gravado depois da linha sintética não pode escondê-la. */
const CAUDA_DO_ERRO_DE_SISTEMA = 256 * 1024;

/**
 * O fim do transcript é uma resposta de SISTEMA do Claude Code (login vencido, limite, 5xx, assinatura pendente) em
 * vez de uma resposta normal? Olha a ÚLTIMA linha de mensagem (user/assistant): só vale a sintética
 * (`message.model "<synthetic>"` E `isApiErrorMessage true`) mais nova que `desdeMs`. "No response requested." é
 * sintética mas tem isApiErrorMessage falso: não é erro. O texto volta cru (até ~400 caracteres): quem loga mascara.
 */
export function erroDeSistemaNoFimDoTranscript(
  sessionId: string,
  desdeMs: number,
  configDir?: string | null,
): { erro: boolean; categoria: CategoriaDeErroDeSistema | null; codigo: string | null; texto: string; quando: number | null; motivo: string } {
  const nao = (motivo: string, quando: number | null = null) => ({ erro: false, categoria: null, codigo: null, texto: "", quando, motivo });
  const arquivo = acharArquivoDaSessao(sessionId, configDir);
  if (!arquivo) return nao(`transcript da sessão ${sessionId} não encontrado`);
  let cauda: string;
  try {
    cauda = lerCauda(arquivo, CAUDA_DO_ERRO_DE_SISTEMA);
  } catch (err) {
    log.aviso("conversa", `não consegui ler o fim de ${arquivo}: ${err instanceof Error ? err.message : err}`);
    return nao("transcript ilegível");
  }
  const linhas = cauda.split("\n");
  let primeira = true;
  for (let i = linhas.length - 1; i >= 0; i--) {
    if (!linhas[i].trim()) continue;
    let o: {
      type?: string;
      timestamp?: string;
      isSidechain?: boolean;
      isApiErrorMessage?: boolean;
      error?: string;
      message?: { model?: string; content?: unknown };
    };
    try {
      const lido: unknown = JSON.parse(linhas[i]);
      if (!lido || typeof lido !== "object" || Array.isArray(lido)) {
        primeira = false;
        continue;
      }
      o = lido as typeof o;
    } catch {
      // A última linha ainda sendo escrita: não dá para provar nada agora, a próxima leitura decide.
      if (primeira) return nao("a última linha do transcript está incompleta");
      continue;
    }
    primeira = false;
    // Subagente (sidechain) tem conversa própria: o erro dele não é o desfecho do turno do agente.
    if (o.isSidechain === true) continue;
    if (o.type === "user") return nao("a última mensagem é do usuário ou de uma ferramenta");
    if (o.type !== "assistant") {
      // Depois da linha sintética o Claude Code grava contabilidade (cost-state, system/informational,
      // queue-operation enqueue, file-history-snapshot, session-owner...), medido em 98 erros reais.
      // Só provam que a conversa andou: a fronteira de compact e a fila puxando a próxima mensagem.
      const r = o as { subtype?: string; operation?: string };
      if ((o.type === "system" && r.subtype === "compact_boundary") || (o.type === "queue-operation" && r.operation === "dequeue")) {
        return nao(`há um registro ${o.type}/${r.subtype ?? r.operation} depois do erro, sem prova do desfecho`);
      }
      continue;
    }
    if (!(o.message?.model === "<synthetic>" && o.isApiErrorMessage === true)) {
      return nao("a última mensagem não é uma resposta de sistema");
    }
    const quando = o.timestamp ? Date.parse(o.timestamp) : NaN;
    if (!Number.isFinite(quando)) return nao("a resposta de sistema não tem timestamp válido");
    if (quando <= desdeMs) return nao("a resposta de sistema é anterior ao começo do turno atual", quando);
    const texto = textoDoConteudo(o.message?.content).replace(/\s+/g, " ").trim().slice(0, TEXTO_DE_ERRO_MAX);
    const categoria = categoriaDoErroDeSistema(o.error, texto);
    return { erro: true, categoria, codigo: typeof o.error === "string" ? o.error : null, texto, quando, motivo: `a última mensagem é a resposta de sistema (${categoria})` };
  }
  return nao("nenhuma mensagem no fim do transcript");
}

type BlocoDeFerramenta = { type?: string; id?: unknown; name?: unknown; tool_use_id?: unknown; is_error?: unknown; content?: unknown } | null;

/** As ferramentas com que o agente responde: painel, WhatsApp e Telegram (o servidor deste muda de nome com o plugin). */
export const TOOL_DE_RESPOSTA = /^mcp__dgchat__(?:whatsapp_)?(?:reply|send_file)$|^mcp__\w*telegram__reply$/;

type DesfechoDoTurno =
  | { estado: "respondeu"; motivo: string; quando: number }
  // `categoria` só vem no erro ou recusa confirmados.
  | { estado: "erro"; motivo: string; quando: number; categoria: ReturnType<typeof categoriaParaOCard> | null }
  | { estado: "inconclusivo"; motivo: string };

/** Teto da releitura: um turno com escritas grandes passa da cauda comum. */
const CAUDA_MAXIMA_DA_RESPOSTA = 16 * 1024 * 1024;

const sem = (motivo: string) => ({ estado: "inconclusivo" as const, motivo });

/** Recusa do filtro, pela mesma regra de saude_sessao.py: o aviso de sistema, ou o `user` companheiro (ou resultado de
 *  ferramenta com erro) que cita o classificador. */
export function ehAvisoDeRecusa(o: { type?: string; turnCompanion?: boolean; content?: unknown; message?: { content?: unknown } }): boolean {
  const blocos = (Array.isArray(o.message?.content) ? o.message.content : []) as BlocoDeFerramenta[];
  return (
    (o.type === "system" && /safeguards stopped|safety classifier/i.test(textoDoConteudo(o.content))) ||
    (o.type === "user" &&
      (o.turnCompanion === true || blocos.some((b) => b?.type === "tool_result" && b.is_error)) &&
      [o.message?.content, ...blocos.map((b) => (b?.type === "tool_result" ? b.content : ""))].some((c) => textoDoConteudo(c).includes("safety classifier")))
  );
}

/** Lê as linhas de trás para frente. `acabou`: elas terminaram antes do começo do turno, e uma cauda maior pode dizer mais. */
function desfechoNaCauda(linhas: string[], desdeMs: number, ateMs: number): DesfechoDoTurno | { acabou: DesfechoDoTurno } {
  // Depois do primeiro registro que não decide (resultado de ferramenta, meio de turno), só uma entrega por ferramenta prova.
  let semDesfecho: string | null = null;
  // "No response requested." não apaga uma entrega já feita por ferramenta neste turno: vale só se nenhuma aparecer antes dela.
  let sintetica: DesfechoDoTurno | null = null;
  const semErro = new Set<unknown>();
  for (let i = linhas.length - 1; i >= 0; i--) {
    let o: { type?: string; timestamp?: string; isSidechain?: boolean; isApiErrorMessage?: boolean; error?: string; turnCompanion?: boolean; content?: unknown; message?: { content?: unknown; stop_reason?: unknown; model?: unknown } } | null;
    try {
      o = JSON.parse(linhas[i]) as typeof o;
    } catch {
      const motivo = "a última linha do transcript está incompleta";
      // Única linha lida: ela pode só não caber na cauda, então quem chama relê com mais.
      if (i === linhas.length - 1) return i === 0 ? { acabou: sem(motivo) } : sem(motivo);
      continue;
    }
    if (!o || o.isSidechain === true) continue;
    const quando = o.timestamp ? Date.parse(o.timestamp) : NaN;
    if (quando > ateMs) continue; // já é do turno seguinte
    const blocos = (Array.isArray(o.message?.content) ? o.message.content : []) as BlocoDeFerramenta[];
    const avisoDeRecusa = ehAvisoDeRecusa(o);
    if (!avisoDeRecusa && (o.turnCompanion === true || (o.type !== "user" && o.type !== "assistant"))) continue;
    if (!avisoDeRecusa && o.type === "user") {
      if (quando < desdeMs) return sintetica ?? sem(semDesfecho ?? "a última mensagem é do usuário ou de uma ferramenta");
      semDesfecho ??= "a última mensagem é do usuário ou de uma ferramenta";
      for (const b of blocos) if (b?.type === "tool_result" && b.is_error !== true) semErro.add(b.tool_use_id);
      continue;
    }
    if (!Number.isFinite(quando) || quando < desdeMs) return sintetica ?? sem(semDesfecho ?? "a última resposta é anterior ao começo do turno atual");
    if (avisoDeRecusa) return { estado: "erro", motivo: "o filtro de segurança cortou a resposta", quando, categoria: "outro" };
    // Recusa e mensagem sintética têm texto e não são resposta (a mesma regra de saude_sessao.py).
    if (o.isApiErrorMessage === true || o.message?.stop_reason === "refusal" || o.message?.model === "<synthetic>") {
      const categoria =
        o.isApiErrorMessage === true ? categoriaParaOCard(o.error, textoDoConteudo(o.message?.content))
        : o.message?.stop_reason === "refusal" ? "outro"
        : null; // sintética sem erro ("No response requested.")
      const erro: DesfechoDoTurno = { estado: "erro", motivo: "a última mensagem é uma recusa ou uma resposta de sistema", quando, categoria };
      if (categoria !== null) return erro;
      sintetica ??= erro;
      semDesfecho ??= erro.motivo;
      continue;
    }
    if (blocos.some((b) => b?.type === "tool_use" && typeof b.name === "string" && TOOL_DE_RESPOSTA.test(b.name) && semErro.has(b.id))) {
      return { estado: "respondeu", motivo: "a resposta saiu por uma ferramenta de resposta, neste turno", quando };
    }
    // Texto que acompanha uma chamada de ferramenta é o meio do turno ("vou verificar"), não a resposta.
    if (o.message?.stop_reason === "tool_use" || blocos.some((b) => b?.type === "tool_use")) {
      semDesfecho ??= "a última mensagem do agente é uma chamada de ferramenta";
      continue;
    }
    if (semDesfecho) continue;
    // Raciocínio ou chamada de ferramenta sozinhos são o meio de um turno: a resposta ainda pode estar por gravar.
    const c = o.message?.content;
    const temTexto = typeof c === "string" ? c.trim() !== "" : Array.isArray(c) && c.some((b) => b?.type === "text" && typeof b.text === "string" && b.text.trim() !== "");
    if (!temTexto) {
      semDesfecho = "a última mensagem do agente não tem texto";
      continue;
    }
    return { estado: "respondeu", motivo: "a última mensagem é do agente, neste turno", quando };
  }
  return { acabou: sintetica ?? sem(semDesfecho ?? "nenhuma mensagem no fim do transcript") };
}

/**
 * A conversa principal terminou numa resposta do agente NESTE turno? Só `respondeu` prova: a última mensagem (linhas que não
 * são user nem assistant e as de subagente são puladas) é do assistant, tem texto, não é erro de sistema e não é anterior a `desdeMs`.
 * Sem esse texto no fim, vale a última chamada deste turno a uma ferramenta de resposta que teve resultado sem erro (quem
 * respondeu pela ferramenta pode seguir trabalhando e encerrar sem texto); recusa ou erro posterior a ela têm precedência.
 * O resto é `inconclusivo` (o transcript pode ainda estar sendo gravado), e quem chama relê. `quando` é o horário do registro
 * (na ferramenta, o da chamada, o mesmo que saude_sessao.py compara).
 * `ateMs`: o fim desse turno, quando o seguinte já começou.
 * A cauda que acaba sem desfecho e sem chegar ao começo do turno nem do arquivo é relida 4x maior, até o teto.
 */
export function respostaNoFimDoTranscript(sessionId: string, desdeMs: number, configDir?: string | null, ateMs = Infinity): DesfechoDoTurno {
  const arquivo = acharArquivoDaSessao(sessionId, configDir);
  if (!arquivo) return sem(`transcript da sessão ${sessionId} não encontrado`);
  for (let bytes = CAUDA_DO_ERRO_DE_SISTEMA; ; bytes *= 4) {
    let linhas: string[];
    let inteiro: boolean;
    try {
      inteiro = fs.lstatSync(arquivo).size <= bytes;
      linhas = lerCauda(arquivo, bytes).split("\n").filter((l) => l.trim());
    } catch (err) {
      log.aviso("conversa", `não consegui ler o fim de ${arquivo}: ${err instanceof Error ? err.message : err}`);
      return sem("transcript ilegível");
    }
    const r = desfechoNaCauda(linhas, desdeMs, ateMs);
    if (!("acabou" in r)) return r;
    if (inteiro || bytes >= CAUDA_MAXIMA_DA_RESPOSTA) return r.acabou;
  }
}

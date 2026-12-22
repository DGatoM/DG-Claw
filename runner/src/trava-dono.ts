// Quem abriu o turno atual, para a regra "publicar" da trava da conversa (ver docs/TRAVA-DE-PUBLICACAO.md).
// Lê o transcript do Claude (jsonl) ou o rollout do Codex só pela cauda, de trás para frente, com teto de bytes e de
// tempo, sem seguir link simbólico nem abrir FIFO. Só vale o turno que o dono abriu e em que ninguém mais
// escreveu: só um envelope <dgchat ...> no começo do texto, sem colaborador_id, é o dono. Qualquer outra coisa (rotina,
// <plataforma>, canal externo, Telegram, texto cru, colaborador) não é. Sem conseguir decidir: não é o dono.
import fs from "node:fs";
import path from "node:path";

export type Origem = "dono" | "outro" | "indeterminado";

const TETO_LEITURA = 8 * 1024 * 1024;
const BLOCO = 512 * 1024;
const LINHA_GRANDE = 256 * 1024;
const CABECA = 4096;
// Contexto que o Codex injeta como mensagem de usuário. Só é pulado quando o bloco inteiro é isso (abre e fecha, sem texto de fora).
const CONTEXTO_CODEX: Array<{ abre: string; fecha: string }> = [
  { abre: "<environment_context>", fecha: "</environment_context>" },
  { abre: "<user_instructions>", fecha: "</user_instructions>" },
  { abre: "# AGENTS.md", fecha: "</INSTRUCTIONS>" },
];

function textoDe(c: unknown): string {
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  const lembretes = /^\s*<system-reminder>/;
  const blocos = c.filter((b): b is { text: string } => !!b && typeof (b as { text?: unknown }).text === "string");
  const util = blocos.filter((b) => !lembretes.test(b.text));
  return (util[0] ?? blocos[0])?.text ?? "";
}

/** Outro bloco da mesma mensagem que traz um envelope de fora (canal, plataforma, colaborador): a mensagem não é só do dono. */
const temEnvelopeDeFora = (blocos: string[]): boolean => blocos.some((b) => /^<(?:canal|channel|plataforma|dgchat)\b/.test(semLembretesDoComeco(b).resto) && classificarTexto(b) !== "dono");

const LEMBRETE_ABRE = "<system-reminder>";
const LEMBRETE_FECHA = "</system-reminder>";

/** Tira os blocos <system-reminder>...</system-reminder> do começo do texto (com indexOf, sem regex que volta atrás). */
function semLembretesDoComeco(bruto: string): { resto: string; blocos: number } {
  let resto = bruto.trimStart();
  let blocos = 0;
  while (resto.startsWith(LEMBRETE_ABRE)) {
    const fim = resto.indexOf(LEMBRETE_FECHA, LEMBRETE_ABRE.length);
    if (fim < 0) break;
    resto = resto.slice(fim + LEMBRETE_FECHA.length).trimStart();
    blocos++;
  }
  return { resto, blocos };
}

/** O texto é só lembrete interno (<system-reminder>), sem mais nada. */
export function soLembrete(bruto: string): boolean {
  const { resto, blocos } = semLembretesDoComeco(bruto);
  return blocos > 0 && resto === "";
}

/** Só o começo do texto vale: o corpo da mensagem (que a pessoa digita) nunca é lido como envelope. */
export function classificarTexto(bruto: string): Origem {
  // O Claude Code embrulha uma colagem grande em <pasted_content id="..."> ... </pasted_content id="...">: o embrulho só vale
  // no começo do texto, e o <dgchat tem de vir logo depois da tag de abertura.
  const t = semLembretesDoComeco(bruto).resto.replace(/^<pasted_content\b[^>]*>\s*/, "");
  const m = /^<dgchat\s([^>]*)>/.exec(t);
  if (!m) return "outro";
  return /(?:^|\s)colaborador_id\s*=/.test(m[1]) ? "outro" : "dono";
}

/** `id`: o turno da chamada (null se o motor não o manda). `dono`: no Codex, a mensagem mais antiga vista até aqui é do dono. */
interface Turno { id: string | null; dono: boolean }

function linhaDoClaude(linha: string, turno: Turno): Origem | null {
  if (!/"type"\s*:\s*"(?:user|attachment)"/.test(linha)) return null;
  if (/"type"\s*:\s*"tool_result"/.test(linha) && !/"type"\s*:\s*"text"/.test(linha)) return null;
  let o: Record<string, unknown>;
  // Uma linha de usuário ou anexo que não lê como JSON é uma entrada que não sei classificar: não continuo para trás.
  try { o = JSON.parse(linha); } catch { return "indeterminado"; }
  if (!o || o.isSidechain === true || o.isCompactSummary === true) return null;
  // Mensagem na fila ainda não foi entregue ao agente: só conta a que chegou (mensagem ou anexo queued_command).
  if (o.type === "queue-operation") return null;
  if (o.type === "attachment") {
    const a = o.attachment as { type?: unknown; prompt?: unknown } | undefined;
    if (!a || a.type !== "queued_command") return null;
    // Uma pergunta do dono no meio de uma rotina não autoriza a rotina: quem decide é a mensagem que abriu o turno, mais atrás.
    const r = classificarTexto(textoDe(a.prompt));
    return r === "dono" ? null : r;
  }
  const c = (o.message as { content?: unknown } | undefined)?.content;
  if (Array.isArray(c) && c.length && c.every((b) => b && (b as { type?: unknown }).type === "tool_result")) return null;
  const txt = textoDe(c);
  if (!txt.trim() || soLembrete(txt)) return null;
  // Mensagem de canal (Telegram, WhatsApp) também chega marcada isMeta:true. Só se pula o meta que não é um envelope
  // (conteúdo de skill e afins), que não começa com "<"; um envelope de canal ou de plataforma é "outro".
  if (o.isMeta === true) return txt.trimStart().startsWith("<") ? "outro" : null;
  // O Claude grava o histórico com atraso: se a última mensagem gravada é de outro turno, a deste ainda não chegou ao disco.
  // Sem o turno na chamada não há como conferir isso, e também não é o dono.
  if (turno.id === null || o.promptId !== turno.id) return "indeterminado";
  if (Array.isArray(c) && temEnvelopeDeFora(c.map((b) => String((b as { text?: unknown } | null)?.text ?? "")))) return "outro";
  return classificarTexto(txt);
}

function linhaDoCodex(linha: string, turno: Turno): Origem | null {
  // Uma linha que cita response_item e não lê como JSON é uma entrada do histórico que não sei classificar (gravação
  // cortada, por exemplo): não continuo para trás, antes de qualquer filtro por role.
  const inicio = /"type"\s*:\s*"event_msg"/.test(linha) && /"type"\s*:\s*"task_started"/.test(linha);
  if (!inicio && !linha.includes("response_item")) return null;
  let o: { type?: unknown; payload?: { type?: unknown; role?: unknown; content?: unknown; turn_id?: unknown } };
  try { o = JSON.parse(linha); } catch { return "indeterminado"; }
  const p = o?.payload;
  // O Codex marca o começo de cada turno, e é no marcador que se decide: tem de ser o do turno da chamada, com a primeira mensagem
  // depois dele vinda do dono. Marcador de outro turno, ou sem mensagem: a deste turno ainda não foi gravada.
  if (inicio && p?.type === "task_started") return turno.dono && turno.id !== null && p.turn_id === turno.id ? "dono" : "indeterminado";
  if (!p || o.type !== "response_item" || p.type !== "message" || p.role !== "user") return null;
  const blocos = typeof p.content === "string" ? [p.content] : Array.isArray(p.content) ? p.content.map((b) => (b && typeof (b as { text?: unknown }).text === "string" ? (b as { text: string }).text : "")) : [];
  const uteis: string[] = [];
  for (const b of blocos.map((x) => x.trim()).filter(Boolean)) {
    const ctx = CONTEXTO_CODEX.find((c) => b.startsWith(c.abre));
    if (!ctx) { uteis.push(b); continue; }
    // Começa como contexto mas tem texto depois do fecho (ou não fecha): não é só contexto, e não sei classificar.
    if (!b.endsWith(ctx.fecha)) return "indeterminado";
  }
  if (!uteis.length) return null;
  if (temEnvelopeDeFora(uteis)) return "outro";
  const r = classificarTexto(uteis[0]);
  if (r !== "dono") return r;
  turno.dono = true;
  return null;
}

// Linha grande demais para ler inteira: se parece uma mensagem de usuário (e não resultado de ferramenta), é uma
// mensagem que não sei classificar, então vale "outro".
function cabecaGrande(cabeca: string, codex: boolean): Origem | null {
  if (!codex && /"queued_command"/.test(cabeca)) return "indeterminado";
  if (codex) return /"role"\s*:\s*"user"/.test(cabeca) && /"type"\s*:\s*"message"/.test(cabeca) ? "outro" : null;
  return /"type"\s*:\s*"user"/.test(cabeca) && !/"type"\s*:\s*"tool_result"/.test(cabeca) && !/"isSidechain"\s*:\s*true/.test(cabeca) ? "outro" : null;
}

/** `idDoTurno`: o turno da chamada, que o motor manda no gancho (`prompt_id` no Claude, `turn_id` no Codex) e grava no histórico. */
export function origemDoTurno(transcript: unknown, codex: boolean, prazoMs: number, idDoTurno: unknown = null): Origem {
  const turno: Turno = { id: typeof idDoTurno === "string" && idDoTurno ? idDoTurno : null, dono: false };
  if (typeof transcript !== "string" || !path.isAbsolute(transcript)) return "indeterminado";
  const limite = Date.now() + prazoMs;
  let fd = -1;
  try {
    const c = fs.constants;
    fd = fs.openSync(transcript, c.O_RDONLY | c.O_NOFOLLOW | c.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return "indeterminado";
    let pos = st.size;
    const fim = Math.max(0, st.size - TETO_LEITURA);
    let cauda: Buffer = Buffer.alloc(0);
    let primeiraLeitura = true;
    while (pos > fim) {
      if (Date.now() > limite) return "indeterminado";
      const ini = Math.max(fim, pos - BLOCO);
      const bloco = Buffer.alloc(pos - ini);
      let lidos = 0;
      while (lidos < bloco.length) {
        const n = fs.readSync(fd, bloco, lidos, bloco.length - lidos, ini + lidos);
        if (n <= 0) break;
        lidos += n;
      }
      pos = ini;
      const dados = Buffer.concat([bloco.subarray(0, lidos), cauda]);
      // O primeiro pedaço pode ser só o fim de uma linha que começa antes: fica para o próximo bloco, a não ser que
      // o arquivo comece aqui.
      const primeiro = dados.indexOf(10);
      const noInicio = ini === 0;
      let de = 0;
      if (!noInicio) {
        if (primeiro < 0) { cauda = dados; continue; }
        cauda = dados.subarray(0, primeiro);
        de = primeiro + 1;
      } else cauda = Buffer.alloc(0);
      const ultimos: Buffer[] = [];
      for (let nl = dados.indexOf(10, de); nl >= 0; nl = dados.indexOf(10, de)) { ultimos.push(dados.subarray(de, nl)); de = nl + 1; }
      ultimos.push(dados.subarray(de));
      // A última linha do arquivo sem quebra de linha pode ser uma gravação ainda no meio (cortada antes do campo role,
      // por exemplo). Se ela já mostra que é uma entrada do histórico do Codex, não sei classificar o turno.
      if (codex && primeiraLeitura && ultimos[ultimos.length - 1].length && (ultimos[ultimos.length - 1].includes('"response_item"') || ultimos[ultimos.length - 1].includes('"role"'))) return "indeterminado";
      primeiraLeitura = false;
      for (let i = ultimos.length - 1; i >= 0; i--) {
        const b = ultimos[i];
        if (!b.length) continue;
        if (Date.now() > limite) return "indeterminado";
        const r = b.length > LINHA_GRANDE
          ? cabecaGrande(b.toString("utf8", 0, CABECA), codex)
          : codex ? linhaDoCodex(b.toString("utf8"), turno) : linhaDoClaude(b.toString("utf8"), turno);
        if (r) return r;
      }
      if (noInicio) break;
    }
    // Sobrou o começo da janela sem decidir: o arquivo é maior que o teto lido ou não tem nenhuma mensagem.
    return "indeterminado";
  } catch {
    return "indeterminado";
  } finally {
    if (fd >= 0) { try { fs.closeSync(fd); } catch { /* já fechado */ } }
  }
}

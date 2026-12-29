// A prova de que o agente responde (o fim de um turno normal) e o tamanho da conversa, que o card publica para quem vigia.
import fs from "node:fs";
import type { Sessao } from "../sessao.js";
import { log } from "../logger.js";
import { configDirDoClaude } from "../provedores/claude.js";
import { abrirArquivoComum, inspecionarArquivoDaSessao, respostaNoFimDoTranscript } from "../transcript.js";

export type CategoriaDoUltimoErro = "login" | "limite" | "sobrecarga" | "outro";

/** O transcript pode ainda estar sendo gravado quando o fim do turno chega. */
const RELEITURAS = 5;
const RELEITURA_MS = 500;

/** Claude: chamado quando um fim de turno é confirmado. Só conta o turno marcado como normal (ver `respostaPendente`), e um
 *  turno que acabou numa resposta de sistema (limite, 5xx, assinatura) não é resposta. O Codex prova no `task_complete`. */
export function registrarResposta(s: Sessao): void {
  if (!s.respostaPendente || !s.proc || s.estado.status === "errored") return;
  cancelarReleituraDaResposta(s);
  conferirResposta(s, RELEITURAS);
}

/** O último turno desta conversa acabou em erro. Só a categoria sai daqui, nunca o texto. */
export function registrarErroDeTurno(s: Sessao, categoria: CategoriaDoUltimoErro, em: number): void {
  s.ultimoErro = { categoria, em };
  s.gravarNoDisco();
  s.mudar({});
}

/** O agente respondeu: `em` é o horário do REGISTRO, então reler a mesma resposta não cria prova nova. */
export function provarResposta(s: Sessao, em: number): void {
  if (!s.proc || s.estado.status === "errored") return;
  s.ultimaRespostaEm = em;
  s.ultimoErro = null;
  s.turnoRespondido = s.promptsAceitos;
  s.gravarNoDisco();
}

export function cancelarReleituraDaResposta(s: Sessao): void {
  if (s.releituraDaResposta) clearTimeout(s.releituraDaResposta);
  s.releituraDaResposta = null;
}

function registrarErroLido(s: Sessao, r: Extract<ReturnType<typeof respostaNoFimDoTranscript>, { estado: "erro" }>): void {
  const c = r.categoria;
  if (c) registrarErroDeTurno(s, c === "assinatura" || c === "erro_api" ? "outro" : c, r.quando);
}

function lerDesfecho(s: Sessao, id: string, desde: number, ate?: number) {
  return respostaNoFimDoTranscript(id, desde, s.ctxVivo ? configDirDoClaude(s.ctxVivo) : s.estado.config.envExtra?.CLAUDE_CONFIG_DIR, ate);
}

/** Claude: um turno novo começou antes de o fim do anterior ser confirmado. A resposta do anterior continua valendo, e é
 *  procurada só entre o começo e o fim dele. O turno devolvido pela trava de resposta não chega aqui: não ficou pendente. */
export function conferirTurnoAnterior(s: Sessao): void {
  const id = s.estado.sessionId;
  if (!s.respostaPendente || !id) return;
  const { proc, promptsAceitos: turno, fimDoTurnoEm: ate } = s;
  const desde = Math.max(s.turnoDesdeEm, s.spawnEm);
  const conferir = (restam: number): void => {
    if (!s.proc || s.proc !== proc || s.estado.sessionId !== id) return;
    const r = lerDesfecho(s, id, desde, ate);
    if (r.estado === "inconclusivo" && restam > 0) return void setTimeout(() => conferir(restam - 1), RELEITURA_MS).unref();
    if (r.estado === "inconclusivo" || r.quando <= (s.ultimaRespostaEm ?? 0)) return;
    // O erro de um turno mais novo fica: ele não apaga a resposta deste, nem ela a ele.
    const erroMaisNovo = s.ultimoErro !== null && s.ultimoErro.em >= r.quando;
    if (r.estado === "erro") return erroMaisNovo ? undefined : registrarErroLido(s, r);
    s.ultimaRespostaEm = r.quando;
    if (!erroMaisNovo) s.ultimoErro = null;
    s.turnoRespondido = Math.max(s.turnoRespondido, turno);
    s.gravarNoDisco();
    s.mudar({});
  };
  conferir(RELEITURAS);
}

function conferirResposta(s: Sessao, restam: number): void {
  const id = s.estado.sessionId;
  const r = id
    ? lerDesfecho(s, id, Math.max(s.turnoDesdeEm, s.spawnEm))
    : { estado: "inconclusivo" as const, motivo: "a sessão ainda não tem id de conversa" };
  if (r.estado === "inconclusivo" && restam > 0) {
    const proc = s.proc;
    const turno = s.turnoComecouEm;
    s.releituraDaResposta = setTimeout(() => {
      s.releituraDaResposta = null;
      // Outro processo ou turno (ou um que deixou de ser normal, inclusive por troca de conversa): a pendência já não é esta.
      if (s.proc === proc && s.turnoComecouEm === turno && s.respostaPendente) conferirResposta(s, restam - 1);
    }, RELEITURA_MS);
    s.releituraDaResposta.unref();
    return;
  }
  s.respostaPendente = false;
  if (r.estado === "inconclusivo") {
    log.aviso(s.a("estado"), `o turno acabou, mas não deu para conferir no transcript se foi uma resposta (${r.motivo}); não vou contar como resposta`);
    return;
  }
  if (r.estado === "erro") return registrarErroLido(s, r);
  provarResposta(s, r.quando);
  // Na releitura o card já saiu sem a resposta: publica de novo.
  if (restam < RELEITURAS) s.mudar({});
}

/** Mede o arquivo da conversa atual (no spawn e a cada volta a idle). A pasta do Claude só é varrida até o arquivo ser achado. */
export function medirConversa(s: Sessao): void {
  const id = s.estado.sessionId;
  let arquivo = s.rolloutAtual;
  if (s.motor.provedor === "claude") {
    if (id && s.arquivoDaConversa?.id !== id) {
      const r = inspecionarArquivoDaSessao(id, s.ctxVivo ? configDirDoClaude(s.ctxVivo) : s.estado.config.envExtra?.CLAUDE_CONFIG_DIR);
      if (r.estado === "achou") s.arquivoDaConversa = { id, caminho: r.arquivo };
    }
    arquivo = id && s.arquivoDaConversa?.id === id ? s.arquivoDaConversa.caminho : null;
  }
  s.tamanhoDaConversa = null; // sem medida: null nunca vira zero
  if (!arquivo) return;
  try {
    // Link ou FIFO no lugar do arquivo não é medido: o tamanho do destino abriria conversa nova à toa.
    const fd = abrirArquivoComum(arquivo);
    try {
      s.tamanhoDaConversa = fs.fstatSync(fd).size;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // fica null
  }
}

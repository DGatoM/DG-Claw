// A prova de que o agente responde (o fim de um turno normal) e o tamanho da conversa, que o card publica para quem vigia.
import fs from "node:fs";
import type { Sessao } from "../sessao.js";
import { configDirDoClaude } from "../provedores/claude.js";
import { erroDeSistemaNoFimDoTranscript, inspecionarArquivoDaSessao } from "../transcript.js";

/** Chamado quando um fim de turno é confirmado. Só conta o turno marcado como normal (ver `respostaPendente`); no Claude, um
 *  turno que acabou numa resposta de sistema (limite, 5xx, assinatura) não é resposta. */
export function registrarResposta(s: Sessao): void {
  if (!s.respostaPendente || !s.proc || s.estado.status === "errored") return;
  s.respostaPendente = false;
  if (s.motor.provedor === "claude" && s.estado.sessionId) {
    if (erroDeSistemaNoFimDoTranscript(s.estado.sessionId, s.turnoComecouEm, s.estado.config.envExtra?.CLAUDE_CONFIG_DIR).erro) return;
  }
  s.ultimaRespostaEm = Date.now();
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
  try {
    s.tamanhoDaConversa = arquivo ? fs.statSync(arquivo).size : null;
  } catch {
    s.tamanhoDaConversa = null; // sem medida: null nunca vira zero
  }
}

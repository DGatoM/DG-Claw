'use strict';
// Quem mandou cada mensagem, anotado na memória do Web no momento do envio. A transcrição que prova a origem de um card fica
// na casa do agente, que pode alterá-la; este registro não fica. É a segunda prova: as duas precisam bater. Ele some quando o
// Web reinicia, e aí o pedido de um card antigo é do dono.

const MAXIMO = 200;
const FOLGA_MS = 2000;

function criarEnviosPorAutor() {
  const porAgente = new Map(); // slug -> [{ msg, autor, em }], na ordem dos envios
  return {
    /** `autor`: o colaborador_id, ou null para o dono. */
    registra(slug, { msg, autor, em }) {
      const lista = porAgente.get(slug) || [];
      lista.push({ msg, autor, em });
      if (lista.length > MAXIMO) lista.shift();
      porAgente.set(slug, lista);
    },
    /** `msg` saiu em nome de `autor`, e nenhum outro mandou nada depois dela até o card nascer? */
    soDele(slug, msg, autor, criadoEm) {
      if (!msg || !autor) return false;
      const lista = porAgente.get(slug) || [];
      const i = lista.findIndex((e) => e.msg === msg && e.autor === autor);
      return i >= 0 && !lista.slice(i + 1).some((e) => e.autor !== autor && e.em <= criadoEm + FOLGA_MS);
    },
  };
}

module.exports = { criarEnviosPorAutor };

'use strict';
// Quem mandou cada mensagem, anotado na memória do Web na hora do despacho ao runner. A transcrição que prova a origem de um
// card fica na casa do agente, que pode alterá-la; este registro não fica. É a segunda prova: as duas precisam bater. Guarda
// também os cards que receberam outra entrada pelo Web. Ele some quando o Web reinicia, e aí o pedido de um card antigo é do
// dono, porque nenhuma mensagem anterior a ele está anotada.

const MAXIMO = 200;
const FOLGA_MS = 2000;

function criarEnviosPorAutor() {
  const porAgente = new Map(); // slug -> [{ msg, autor, em, certa }], na ordem dos despachos
  const tocados = new Map(); // slug -> ids dos cards que receberam outra entrada
  return {
    /** Chamado ANTES de esperar o runner. `autor`: o colaborador_id, ou null para o dono. Devolve quem confirma a entrega. */
    registra(slug, { msg, autor, em }) {
      const lista = porAgente.get(slug) || [];
      const entrada = { msg, autor, em, certa: false };
      lista.push(entrada);
      if (lista.length > MAXIMO) lista.shift();
      porAgente.set(slug, lista);
      return () => { entrada.certa = true; };
    },
    /** `msg` foi entregue em nome de `autor` antes de o card nascer, e nenhum outro mandou nada entre uma coisa e outra? */
    soDele(slug, msg, autor, criadoEm) {
      if (!msg || !autor) return false;
      const lista = porAgente.get(slug) || [];
      const i = lista.findIndex((e) => e.msg === msg && e.autor === autor);
      return i >= 0 && lista[i].certa && lista[i].em <= criadoEm
        && !lista.slice(i + 1).some((e) => e.autor !== autor && e.em <= criadoEm + FOLGA_MS);
    },
    tocaCard(slug, id) {
      if (!tocados.has(slug)) tocados.set(slug, new Set());
      tocados.get(slug).add(id);
    },
    cardTocado: (slug, id) => !!tocados.get(slug)?.has(id),
  };
}

module.exports = { criarEnviosPorAutor };

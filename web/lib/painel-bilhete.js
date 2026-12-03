'use strict';
// Bilhetes de uso único do painel isolado, guardados SÓ em memória do Web (reiniciar o Web invalida todos, o que é seguro).
//
// Dois usos, ambos pedidos pelo navegador com o segredo de API do painel (ou, no caso da confirmação, pela moldura com o cookie):
//   'ws'  (30 s): abre um WebSocket do painel (a Tela, noVNC). O navegador não consegue mandar cabeçalho num WebSocket, então o
//         bilhete vai na query do websockify, o Web o consome e o retira antes de repassar o pedido ao painel.
//   'conf' (60 s): o dono confirmou, num diálogo da moldura, uma operação de host (cofre, provedor, reinício). Vai no cabeçalho
//         X-DGClaw-Confirmacao de UM pedido.
//
// Cada bilhete é amarrado ao agente (slug), à instância, à sessão (id do painel) e ao caminho; o de confirmação também ao
// método e aos efeitos que o dono viu (a chave, se reinicia, o modo, o provedor). Consumir é apagar: a segunda tentativa, o prazo vencido ou qualquer amarra diferente devolve um motivo em português.
// O valor do bilhete nunca vai para log.

const crypto = require('node:crypto');

const VIDA_MS = { ws: 30 * 1000, conf: 60 * 1000 };
const MAX_ATIVOS = 2000;
const MAX_POR_SESSAO = 20;   // por tipo e por sessão (id do painel): uma sessão não esgota a tabela das outras

function criarBilhetes({ agora } = {}) {
  const relogio = agora || (() => Date.now());
  const ativos = new Map(); // bilhete -> { tipo, amarras, expira }

  function limpa() {
    const t = relogio();
    for (const [k, v] of ativos) if (v.expira <= t) ativos.delete(k);
  }

  function cotaCheia(motivo) {
    const e = new Error(motivo);
    e.status = 429;
    e.codigo = 'cota_bilhetes';
    return e;
  }

  /**
   * `amarras`: objeto simples com strings (slug, instancia, id, caminho, metodo...). Devolve a string do bilhete.
   * Cota cheia (da sessão ou do servidor): lança um erro com status 429 e NÃO apaga nenhum bilhete válido já emitido.
   */
  function emitir(tipo, amarras) {
    if (!VIDA_MS[tipo]) throw new Error(`Tipo de bilhete desconhecido: ${String(tipo).slice(0, 20)}.`);
    limpa();
    let daSessao = 0;
    for (const v of ativos.values()) if (v.tipo === tipo && v.amarras.id === (amarras || {}).id) daSessao++;
    if (daSessao >= MAX_POR_SESSAO) throw cotaCheia(`Já há ${MAX_POR_SESSAO} bilhetes pendentes nesta sessão. Espere uns segundos (eles vencem sozinhos) e tente de novo.`);
    if (ativos.size >= MAX_ATIVOS) throw cotaCheia('O servidor está com bilhetes demais pendentes. Espere um minuto e tente de novo.');
    const bilhete = crypto.randomBytes(24).toString('base64url');
    ativos.set(bilhete, { tipo, amarras: Object.assign({}, amarras), expira: relogio() + VIDA_MS[tipo] });
    return bilhete;
  }

  /** Apaga e confere. Devolve { ok:true } ou { ok:false, motivo }. */
  function consumir(tipo, bilhete, amarras) {
    if (typeof bilhete !== 'string' || bilhete.length < 20 || bilhete.length > 80) return { ok: false, motivo: 'Faltou o bilhete de uso único, ou ele está malformado.' };
    const b = ativos.get(bilhete);
    if (!b) return { ok: false, motivo: 'O bilhete já foi usado, venceu ou nunca existiu.' };
    ativos.delete(bilhete);
    if (b.tipo !== tipo) return { ok: false, motivo: 'Este bilhete é de outro uso.' };
    if (b.expira <= relogio()) return { ok: false, motivo: 'O bilhete venceu.' };
    const quer = amarras || {};
    const geral = { ok: false, motivo: 'O bilhete é de outro agente, outra sessão, outro método ou outro caminho.' };
    for (const k of Object.keys(b.amarras)) if (k !== 'efeitos' && b.amarras[k] !== quer[k]) return geral;
    for (const k of Object.keys(quer)) if (!(k in b.amarras)) return geral;
    // Por último, para o motivo certo: o pedido é do mesmo agente, sessão, método e caminho, mas faz outra coisa que a confirmada.
    if (b.amarras.efeitos !== quer.efeitos) return { ok: false, motivo: 'O pedido faz outra coisa do que você confirmou no diálogo (a chave, o reinício, o modo, o provedor, o modelo ou o aviso são diferentes).' };
    return { ok: true };
  }

  return { emitir, consumir, tamanho: () => ativos.size };
}

module.exports = { criarBilhetes, VIDA_MS, MAX_ATIVOS, MAX_POR_SESSAO };

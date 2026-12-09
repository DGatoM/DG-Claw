'use strict';
/* gravacao-puro.js: as regras da gravação à prova de queda que não dependem da tela nem da rede
   (testadas em web/test/gravacao-puro.test.js). Carregado antes do conversa.js; no navegador vira window.DGGravacaoPuro.

   O desenho: durante a gravação a tela sobe ao servidor, a cada poucos segundos, o lote dos pedaços novos do
   MediaRecorder, e guarda cada pedaço no IndexedDB do aparelho. Se a página cair, a faixa "Recuperar áudio" da
   próxima abertura junta o que o servidor e o aparelho têm. Contrato do servidor: web/docs/GRAVACAO.md. */
(function (raiz, fabrica) {
  const m = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else raiz.DGGravacaoPuro = m;
})(this, function () {
  const INTERVALO_LOTE_MS = 6000;           // a cada quanto a tela sobe o que gravou
  const LOTE_MAX_BYTES = 4 * 1024 * 1024;   // metade do teto do servidor: um lote nunca estoura o limite
  const RECENTE_S = 90;                     // gravação mexida há menos que isto ainda pode estar rolando em outra janela
  const ESPERA_MAX_MS = 20 * 60 * 1000;     // esperar a resposta do agente conta como uso por no máximo este tempo
  const MAX_VOLTAS = 20;                    // voltas seguidas de uma rodada de envio (o resto fica para a próxima)

  /**
   * Qual lote subir agora. `de` é o índice do primeiro pedaço ainda não confirmado e `tamanhos` os bytes dos pedaços
   * pendentes, a partir dele. Leva quantos couberem em `maxBytes`, sempre ao menos um. Sem pendência: null.
   */
  function planejaLote({ de, tamanhos, maxBytes }) {
    if (!Number.isInteger(de) || de < 0 || !Array.isArray(tamanhos) || !tamanhos.length) return null;
    const teto = maxBytes || LOTE_MAX_BYTES;
    let soma = 0; let n = 0;
    for (const t of tamanhos) {
      if (n > 0 && soma + t > teto) break;
      soma += t; n += 1;
    }
    return { de, ate: de + n - 1, bytes: soma };
  }

  /**
   * O que fazer com a resposta do servidor a um lote. `enviado` é o último índice que o servidor confirmou (-1: nenhum).
   * Devolve { acao, enviado, motivo? }:
   *   'ok'      o lote entrou (ou já estava lá): `enviado` avança para o que o servidor tem
   *   'reenvia' 409, buraco ou sobreposição: recomeça já a partir do `ate` do servidor
   *   'espera'  rede fora, sessão expirada (401), tela travada (423) ou erro do servidor: guarda e tenta no próximo ciclo,
   *             sem interromper a gravação
   *   'para'    o servidor recusou de vez (teto de tamanho, limite de gravações, gravação já encerrada): para de subir e
   *             segue gravando só neste aparelho
   */
  function trataRespostaLote(resp, enviado) {
    const status = resp && typeof resp.status === 'number' ? resp.status : 0;
    const corpo = (resp && resp.corpo) || {};
    const ate = Number.isInteger(corpo.ate) ? corpo.ate : null;
    if (status === 200) return { acao: 'ok', enviado: ate == null ? enviado : Math.max(enviado, ate) };
    if (status === 409) {
      if (corpo.final === true) return { acao: 'para', enviado: ate == null ? enviado : ate, motivo: corpo.erro || 'o servidor já encerrou esta gravação' };
      if (ate == null) return { acao: 'espera', enviado, motivo: 'o servidor respondeu 409 sem dizer até onde tem' };
      return { acao: 'reenvia', enviado: ate };
    }
    if (status === 0 || status === 401 || status === 423 || status === 408 || status >= 500) {
      return { acao: 'espera', enviado, motivo: status === 0 ? 'sem rede' : status === 401 ? 'a sessão expirou' : status === 423 ? 'a tela está travada' : 'erro do servidor (' + status + ')' };
    }
    return { acao: 'para', enviado, motivo: corpo.erro || ('o servidor recusou o lote (' + status + ')') };
  }

  /** "12 min" ou "40 s". */
  function rotuloDuracao(segundos) {
    const s = Math.max(0, Math.round(Number(segundos) || 0));
    if (s < 60) return s + ' s';
    return Math.round(s / 60) + ' min';
  }

  /**
   * Junta as gravações abertas do servidor e as do aparelho (IndexedDB), uma por `gid`, da mais antiga para a mais nova.
   * Servidor: { gid, pedacos, estado, parado_ha_s, mime, motivo }. Aparelho: { gid, pedacos, mime, em (ms) }.
   * Fora da lista: a que esta página está gravando (`gidAtual`) ou ainda está usando (`gidsEmUso`: o texto dela espera para ser enviado) e a que mexeu há menos de RECENTE_S, que pode estar
   * rolando em outra janela e não pode ser entregue por baixo dela.
   */
  function mesclaGravacoes({ servidor, local, gidAtual, gidsEmUso, agora }) {
    const emUso = new Set([gidAtual].concat(gidsEmUso || []).filter(Boolean));
    const porGid = new Map();
    for (const s of servidor || []) {
      porGid.set(s.gid, { gid: s.gid, pedacosServidor: s.pedacos || 0, pedacosLocal: 0, estado: s.estado, mime: s.mime, motivo: s.motivo || null, paradaHaS: typeof s.parado_ha_s === 'number' ? s.parado_ha_s : null, iniciadaEm: null });
    }
    for (const l of local || []) {
      const x = porGid.get(l.gid) || { gid: l.gid, pedacosServidor: 0, pedacosLocal: 0, estado: null, mime: l.mime, motivo: null, paradaHaS: null, iniciadaEm: null };
      x.pedacosLocal = l.pedacos || 0;
      x.mime = x.mime || l.mime;
      x.iniciadaEm = l.iniciadaEm || null;
      const hS = typeof l.em === 'number' && typeof agora === 'number' ? Math.max(0, (agora - l.em) / 1000) : null;
      if (hS != null) x.paradaHaS = x.paradaHaS == null ? hS : Math.min(x.paradaHaS, hS);
      porGid.set(l.gid, x);
    }
    const itens = [];
    for (const x of porGid.values()) {
      if (emUso.has(x.gid)) continue;
      if (x.estado === 'entregando') continue;   // a entrega está em andamento no servidor
      if (x.estado !== 'falhou' && x.paradaHaS != null && x.paradaHaS < RECENTE_S) continue;
      x.pedacos = Math.max(x.pedacosServidor, x.pedacosLocal);
      if (x.pedacos < 1) continue;
      itens.push(x);
    }
    itens.sort((a, b) => (a.iniciadaEm || 0) - (b.iniciadaEm || 0) || (a.gid < b.gid ? -1 : 1));
    return itens;
  }

  /** O aparelho tem pedaços que o servidor não tem: sobe o que falta e então recupera. */
  function planoDeRecuperacao(g) {
    return g && g.pedacosLocal > g.pedacosServidor ? 'subir-e-recuperar' : 'recuperar';
  }

  /** O texto da faixa. Um pedaço por segundo: a duração é o número de pedaços. `total` é quantas gravações abertas há. */
  function textoFaixa(g, total) {
    let t = 'Recuperar áudio de ' + rotuloDuracao(g.pedacos) + '?';
    if (g.estado === 'falhou') t = 'O áudio de ' + rotuloDuracao(g.pedacos) + ' não chegou ao agente' + (g.motivo ? ' (' + g.motivo + ')' : '') + '. Tentar de novo?';
    else t += ' A gravação foi interrompida e ficou guardada.';
    if (total > 1) t += ' (mais ' + (total - 1) + ' depois desta)';
    return t;
  }

  /**
   * Recarregar a página sozinha (para pegar o JS novo): só com a tela escondida e ociosa. Com a tela à vista a pessoa
   * está olhando para ela, e a página não pode sumir debaixo do dedo.
   */
  function decideRecarregar({ visivel, ociosa }) {
    return visivel === 'hidden' && !!ociosa;
  }

  /**
   * A conversa está ocupada, para o cadeado contar como uso sem toque na tela: gravando de verdade (o gravador já
   * começou), ouvindo a voz do agente, ou esperando a resposta há no máximo 20 min desde o envio.
   * NÃO conta: pedir o microfone, abrir o gravador nem transcrever.
   */
  function ocupadaAgora({ gravando, micAbrindo, falando, esperando, esperandoDesde, agora }) {
    if (gravando && !micAbrindo) return true;
    if (falando) return true;
    return !!esperando && typeof esperandoDesde === 'number' && typeof agora === 'number' && agora - esperandoDesde <= ESPERA_MAX_MS;
  }

  return { ESPERA_MAX_MS, ocupadaAgora, INTERVALO_LOTE_MS, LOTE_MAX_BYTES, RECENTE_S, MAX_VOLTAS, planejaLote, trataRespostaLote, rotuloDuracao, mesclaGravacoes, planoDeRecuperacao, textoFaixa, decideRecarregar };
});

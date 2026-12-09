'use strict';
/* gravacao-puro.js: as regras da gravação à prova de queda que não dependem da tela nem do navegador
   (testadas em web/test/gravacao-tela.test.js). Carregado antes do conversa.js; no navegador vira window.DGGravacaoPuro.

   O desenho: enquanto a pessoa grava, cada pedaço do MediaRecorder vai para o IndexedDB do aparelho (gravacao-local.js).
   Se a página cair, a faixa "Recuperar áudio" da próxima abertura monta o áudio com o que o aparelho guardou, transcreve
   pelo mesmo /api/v1/transcribe e envia pelo mesmo caminho do envio normal. Nada fica no servidor. Contrato: web/docs/GRAVACAO.md. */
(function (raiz, fabrica) {
  const m = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else raiz.DGGravacaoPuro = m;
})(this, function () {
  const RECENTE_S = 90;                     // gravação mexida há menos que isto ainda pode estar rolando em outra janela
  const ESPERA_MAX_MS = 20 * 60 * 1000;     // esperar a resposta do agente conta como uso por no máximo este tempo
  const PREFIXO_RECUPERADO = '(áudio recuperado após o app fechar) ';
  const LIMITE_CLIENTE_ID = 64;             // o /send aceita de 8 a 64 caracteres [A-Za-z0-9_-] no cliente_id

  /**
   * O cliente_id do /send desta gravação, o mesmo no envio direto e na recuperação: se um dos dois já tiver ido, o
   * servidor reconhece o repetido e não entrega o áudio duas vezes. Null se o gid não cabe nas regras do servidor.
   */
  function clienteIdDaGravacao(gid) {
    const cid = 'grav-' + gid;
    return typeof gid === 'string' && cid.length <= LIMITE_CLIENTE_ID && /^[A-Za-z0-9_-]{8,64}$/.test(cid) ? cid : null;
  }

  /** "12 min" ou "40 s". */
  function rotuloDuracao(segundos) {
    const s = Math.max(0, Math.round(Number(segundos) || 0));
    if (s < 60) return s + ' s';
    return Math.round(s / 60) + ' min';
  }

  /**
   * As gravações do aparelho que a faixa pode oferecer, da mais antiga para a mais nova. `local`: [{ gid, pedacos, mime,
   * iniciadaEm, em (ms), estado }]. Ficam de fora a que esta página está gravando (`gidAtual`), a que ainda usa
   * (`gidsEmUso`: o texto dela espera para ser enviado) e a mexida há menos de RECENTE_S, que pode estar rolando em outra
   * janela. Devolve { itens, voltarEmMs }: `voltarEmMs` é quanto falta para a primeira das ignoradas vencer o prazo
   * (a tela confere de novo nessa hora), ou null se não há nenhuma.
   */
  function gravacoesRecuperaveis({ local, gidAtual, gidsEmUso, agora }) {
    const emUso = new Set([gidAtual].concat(gidsEmUso || []).filter(Boolean));
    const itens = [];
    let voltarEmMs = null;
    for (const l of local || []) {
      if (!l || emUso.has(l.gid) || !(l.pedacos >= 1)) continue;
      if (typeof l.em === 'number' && typeof agora === 'number') {
        const faltaMs = RECENTE_S * 1000 - (agora - l.em);
        if (faltaMs > 0) { voltarEmMs = voltarEmMs == null ? faltaMs : Math.min(voltarEmMs, faltaMs); continue; }
      }
      itens.push({ gid: l.gid, pedacos: l.pedacos, mime: l.mime, iniciadaEm: l.iniciadaEm || 0, estado: l.estado || null });
    }
    itens.sort((a, b) => a.iniciadaEm - b.iniciadaEm || (a.gid < b.gid ? -1 : 1));
    return { itens, voltarEmMs };
  }

  /**
   * Do que o IndexedDB devolveu ([{ i, blob }], em qualquer ordem) separa o prefixo contíguo a partir do 0: um áudio com
   * buraco no meio não toca depois dele (o primeiro pedaço leva o cabeçalho e os seguintes dependem dos anteriores).
   * Devolve { blobs, usados, lacuna, total }.
   */
  function prefixoContiguo(pares) {
    const lista = (pares || []).filter((p) => p && Number.isInteger(p.i) && p.i >= 0).sort((a, b) => a.i - b.i);
    const blobs = [];
    for (const p of lista) {
      if (p.i !== blobs.length) break;
      blobs.push(p.blob);
    }
    return { blobs, usados: blobs.length, lacuna: blobs.length < lista.length, total: lista.length };
  }

  /** O texto da faixa. Um pedaço por segundo: a duração é o número de pedaços. `total` é quantas gravações abertas há. */
  function textoFaixa(g, total) {
    const dur = rotuloDuracao(g.pedacos);
    let t = g.estado === 'enviando'
      ? 'Este áudio de ' + dur + ' pode já ter sido enviado. Recuperar mesmo assim?'
      : 'Recuperar áudio de ' + dur + '? A gravação foi interrompida e ficou guardada neste aparelho.';
    if (total > 1) t += ' (mais ' + (total - 1) + ' depois desta)';
    return t;
  }

  /** O aviso de que o áudio tem um buraco no meio: `usados` pedaços (segundos) foram recuperados. */
  function textoLacuna(usados) {
    return 'falta um trecho no meio; vou recuperar só até ' + rotuloDuracao(usados);
  }

  /**
   * Recarregar a página sozinha (para pegar o JS novo): só com a tela escondida e ociosa. Com a tela à vista a pessoa
   * está olhando para ela, e a página não pode sumir debaixo do dedo.
   */
  function decideRecarregar({ visivel, ociosa }) {
    return visivel === 'hidden' && !!ociosa;
  }

  /** O agente só "fala" para o cadeado enquanto o player toca de verdade: pausado (pelo cadeado, por exemplo) ou terminado não conta. */
  function falandoDeVerdade({ falando, pausado, terminou }) {
    return !!falando && !pausado && !terminou;
  }

  /**
   * A conversa está ocupada, para o cadeado contar como uso sem toque na tela: gravando de verdade (o gravador já
   * começou), ouvindo a voz do agente (`falando` já descontada de pausa e fim, ver falandoDeVerdade), ou esperando a
   * resposta há no máximo 20 min desde o envio. NÃO conta: pedir o microfone, abrir o gravador nem transcrever.
   */
  function ocupadaAgora({ gravando, micAbrindo, falando, esperando, esperandoDesde, agora }) {
    if (gravando && !micAbrindo) return true;
    if (falando) return true;
    return !!esperando && typeof esperandoDesde === 'number' && typeof agora === 'number' && agora - esperandoDesde <= ESPERA_MAX_MS;
  }

  return { ESPERA_MAX_MS, RECENTE_S, PREFIXO_RECUPERADO, LIMITE_CLIENTE_ID, clienteIdDaGravacao, rotuloDuracao, gravacoesRecuperaveis, prefixoContiguo, textoFaixa, textoLacuna, decideRecarregar, falandoDeVerdade, ocupadaAgora };
});

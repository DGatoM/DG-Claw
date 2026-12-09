'use strict';
/* gravacao-puro.js: as regras da gravação à prova de queda que não dependem da tela nem do navegador
   (testadas em web/test/gravacao-tela.test.js). Carregado antes do conversa.js; no navegador vira window.DGGravacaoPuro.

   O desenho: enquanto a pessoa grava, cada pedaço do MediaRecorder vai para o IndexedDB do aparelho (gravacao-local.js).
   Se a página cair, a faixa "Recuperar áudio" da próxima abertura monta o áudio com o que o aparelho guardou, transcreve
   pelo mesmo /api/v1/transcribe e COLOCA o texto no campo de mensagem: quem envia é a pessoa, depois de revisar. Recuperar
   nunca envia nada ao agente. Nada fica no servidor. Contrato: web/docs/GRAVACAO.md. */
(function (raiz, fabrica) {
  const m = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else raiz.DGGravacaoPuro = m;
})(this, function () {
  const RECENTE_S = 90;                     // gravação mexida há menos que isto ainda pode estar rolando em outra janela
  const ESPERA_MAX_MS = 20 * 60 * 1000;     // esperar a resposta do agente conta como uso por no máximo este tempo
  const PREFIXO_RECUPERADO = '(áudio recuperado após o app fechar) ';
  const PREFIXO_RECUPERADO_COM_LACUNA = '(áudio recuperado após o app fechar; falta um trecho no meio) ';
  const PREFIXO_LOCK = 'dg-grav-';          // navigator.locks: a aba que grava (ou que tem o texto dela no campo) segura 'dg-grav-<gid>'
  const LIMITE_CLIENTE_ID = 64;             // o /send aceita de 8 a 64 caracteres [A-Za-z0-9_-] no cliente_id

  /**
   * O cliente_id do /send do envio direto desta gravação (o servidor reconhece o repetido e não entrega o áudio duas
   * vezes). Null se o gid não cabe nas regras do servidor.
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

  /** O texto que vai para o campo: o prefixo (com o aviso do buraco, se houver) e o que foi transcrito. */
  function textoRecuperado(texto, lacuna) {
    return (lacuna ? PREFIXO_RECUPERADO_COM_LACUNA : PREFIXO_RECUPERADO) + String(texto == null ? '' : texto).trim();
  }

  /** O nome do lock de uma gravação. */
  const nomeDoLock = (gid) => PREFIXO_LOCK + gid;

  /** Do que navigator.locks.query() devolveu ({ held: [{ name }] }) tira os códigos de gravação que alguma aba está segurando. */
  function gidsComLock(consulta) {
    const set = new Set();
    for (const l of (consulta && consulta.held) || []) {
      if (l && typeof l.name === 'string' && l.name.startsWith(PREFIXO_LOCK)) set.add(l.name.slice(PREFIXO_LOCK.length));
    }
    return set;
  }

  /**
   * As gravações do aparelho que a faixa pode oferecer, da mais antiga para a mais nova. `local`: [{ gid, pedacos, mime,
   * iniciadaEm, em (ms) }]. Ficam de fora a que esta página está gravando (`gidAtual`), a que ainda usa (`gidsEmUso`: o
   * texto dela está no campo ou o envio está em curso) e a que alguma aba segura (`comLock`, um Set de gids vindo de
   * navigator.locks.query(): a página que cai solta o lock na hora, então não há espera). Sem Web Locks (`comLock`
   * ausente) vale a regra dos 90 s: a gravação mexida há menos de RECENTE_S pode estar rolando em outra janela.
   * Devolve { itens, voltarEmMs }: `voltarEmMs` é quanto falta para a primeira ignorada pela regra dos 90 s vencer o
   * prazo (a tela confere de novo nessa hora), ou null.
   */
  function gravacoesRecuperaveis({ local, gidAtual, gidsEmUso, comLock, agora }) {
    const emUso = new Set([gidAtual].concat(gidsEmUso || []).filter(Boolean));
    const itens = [];
    let voltarEmMs = null;
    for (const l of local || []) {
      if (!l || emUso.has(l.gid) || !(l.pedacos >= 1)) continue;
      if (comLock) {
        if (comLock.has(l.gid)) continue;
      } else if (typeof l.em === 'number' && typeof agora === 'number') {
        const faltaMs = RECENTE_S * 1000 - (agora - l.em);
        if (faltaMs > 0) { voltarEmMs = voltarEmMs == null ? faltaMs : Math.min(voltarEmMs, faltaMs); continue; }
      }
      itens.push({ gid: l.gid, pedacos: l.pedacos, mime: l.mime, iniciadaEm: l.iniciadaEm || 0 });
    }
    itens.sort((a, b) => a.iniciadaEm - b.iniciadaEm || (a.gid < b.gid ? -1 : 1));
    return { itens, voltarEmMs };
  }

  /** Dos índices dos pedaços guardados: quantos formam o prefixo contíguo a partir do 0 e se há buraco depois dele. */
  function contiguidade(indices) {
    const idx = (indices || []).filter((i) => Number.isInteger(i) && i >= 0).sort((a, b) => a - b);
    let usados = 0;
    for (const i of idx) { if (i !== usados) break; usados += 1; }
    return { usados, lacuna: usados < idx.length, total: idx.length };
  }

  /**
   * Do que o IndexedDB devolveu ([{ i, blob }], em qualquer ordem) separa o prefixo contíguo a partir do 0: um áudio com
   * buraco no meio não toca depois dele (o primeiro pedaço leva o cabeçalho e os seguintes dependem dos anteriores).
   * Devolve { blobs, usados, lacuna, total }.
   */
  function prefixoContiguo(pares) {
    const lista = (pares || []).filter((p) => p && Number.isInteger(p.i) && p.i >= 0).sort((a, b) => a.i - b.i);
    const c = contiguidade(lista.map((p) => p.i));
    return { blobs: lista.slice(0, c.usados).map((p) => p.blob), usados: c.usados, lacuna: c.lacuna, total: c.total };
  }

  /** "09/12/2026 14:05", na hora do aparelho. */
  function dataHora(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    const d = new Date(ms);
    const p2 = (n) => String(n).padStart(2, '0');
    return p2(d.getDate()) + '/' + p2(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
  }

  /**
   * O texto da faixa, antes do toque: quanto áudio será recuperado, de qual agente e de quando, e o buraco, se houver.
   * `g`: { pedacos, iniciadaEm }; `ctx`: { agente, usados (pedaços do prefixo contíguo), lacuna, total (quantas gravações abertas) }.
   * Um pedaço por segundo: a duração é o número de pedaços.
   */
  function textoFaixa(g, ctx) {
    const c = ctx || {};
    const usados = Number.isInteger(c.usados) ? c.usados : g.pedacos;
    const quando = dataHora(g.iniciadaEm);
    let t = 'Recuperar áudio de ' + rotuloDuracao(usados) + (c.agente ? ' do agente ' + c.agente : '') + (quando ? ', gravado em ' + quando : '') + '? ' +
      'A gravação foi interrompida e ficou guardada neste aparelho. O texto vai para o campo de mensagem, e você revisa antes de enviar.';
    if (c.lacuna) t += ' Atenção: ' + textoLacuna(usados) + '.';
    if (c.total > 1) t += ' (mais ' + (c.total - 1) + ' depois desta)';
    return t;
  }

  /** O aviso de que o áudio tem um buraco no meio: `usados` pedaços (segundos) foram recuperados. */
  function textoLacuna(usados) {
    return 'falta um trecho no meio; vou recuperar só até ' + rotuloDuracao(usados);
  }

  /**
   * Quando a cópia do aparelho é apagada. Só: a mensagem que contém o áudio foi enviada com sucesso ('envio-ok'), a
   * pessoa tocou em Descartar, passaram os 7 dias ('retencao') ou a pessoa saiu da conta de propósito ('sair').
   * Transcrição que falha, texto recuperado para o campo, campo esvaziado, envio que falha e sessão expirada NÃO apagam.
   */
  const APAGAM_A_COPIA = new Set(['envio-ok', 'descartar', 'retencao', 'sair']);
  function eventoApagaCopia(evento) { return APAGAM_A_COPIA.has(evento); }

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

  return { ESPERA_MAX_MS, RECENTE_S, PREFIXO_RECUPERADO, PREFIXO_RECUPERADO_COM_LACUNA, PREFIXO_LOCK, LIMITE_CLIENTE_ID, clienteIdDaGravacao, rotuloDuracao, textoRecuperado, nomeDoLock, gidsComLock, gravacoesRecuperaveis, contiguidade, prefixoContiguo, dataHora, textoFaixa, textoLacuna, eventoApagaCopia, decideRecarregar, falandoDeVerdade, ocupadaAgora };
});

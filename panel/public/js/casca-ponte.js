// casca-ponte.js: no painel isolado (iframe sandbox dentro da moldura do Web, X-DGClaw-Base) o cabeçalho e o menu da
// casca não são montados aqui: moram na moldura, na origem do Web. Este arquivo define window.DGCasca com a mesma
// interface que o app.js usa (monta, ativa, extras, tutorialMenu) e repassa tudo à moldura por postMessage.
//
// Também é a ponte da credencial da API. O endereço do painel (/pv/<token>/) só lê página e arquivo; para chamar a API
// o painel precisa do segredo de 5 minutos que a moldura entrega aqui por um MessagePort: ao carregar, este arquivo avisa
// 'pronto' com o nonce e uma das portas de um MessageChannel criado aqui (a credencial e as confirmações só andam por ela,
// nunca por window.postMessage, que iria a qualquer página que um link tivesse posto no iframe). A porta nasce neste documento,
// o que prova que ele é o dono do nonce; a moldura só responde por ela. Ele fica SÓ em memória: este arquivo
// embrulha window.fetch para as URLs sob BASE + '/api/', espera a credencial, acrescenta o cabeçalho X-DGClaw-Painel e, se o
// Web responder 401 painel_credencial, pede outra e tenta uma vez. Se o Web responder 428 "confirmar" (cofre, provedor,
// reinício), pede à moldura o diálogo de confirmação do dono e repete o pedido com o bilhete de uso único. Imagem, áudio,
// vídeo e PDF não mandam cabeçalho: viram blob (fetch com a credencial) e o objectURL é revogado quando o elemento sai.
//
// Só dados sem segredo saem daqui: a chave da aba, o título, a lista de itens extras, o NOME de um destino da lista fechada e,
// para a confirmação, o método, o caminho e os efeitos do pedido (nome da chave, se reinicia, modo, provedor), nunca o valor. A moldura trata tudo como não confiável e só responde a mensagens
// vindas deste iframe. Este arquivo precisa carregar ANTES dos outros scripts do painel (index.html).
(function () {
  'use strict';
  const pai = window.parent;
  // Prova de que este é o documento inicial da abertura: a moldura pôs um nonce de 128 bits no fim do fragmento do endereço.
  // Lido aqui, antes de qualquer outro script do painel, e apagado do fragmento (o resto, como #aba=..., fica) para não vazar.
  let nonce = null;
  try {
    const partes = String(location.hash || '').replace(/^#/, '').split('&');
    const achado = partes.find((p) => /^dgnonce=[A-Za-z0-9_-]{16,64}$/.test(p));
    if (achado) {
      const resto = partes.filter((p) => p !== achado && p !== '').join('&');
      window.history.replaceState(null, '', location.pathname + location.search + (resto ? '#' + resto : ''));
      nonce = achado.slice('dgnonce='.length);
    }
  } catch (e) { console.warn('[painel] não consegui ler a prova da abertura no endereço (' + e.message + '); a moldura não vai abrir o canal da credencial.'); }
  const ESPERA_CREDENCIAL_MS = 15000;
  const ESPERA_CONFIRMACAO_MS = 5 * 60 * 1000;
  let aoTutorial = null;
  let credencial = null;                 // o segredo de API: só em memória
  let porta = null;                      // o MessagePort da moldura (credencial e confirmações)
  let aguardandoCredencial = [];         // { res, rej, timer }
  const confirmacoes = new Map();        // id -> { res, rej, timer }
  let seqConfirmacao = 0;

  function envia(msg, transferir) {
    if (!pai || pai === window) return;
    try { pai.postMessage(Object.assign({ dgclaw: 1 }, msg), '*', transferir || []); } catch (e) {
      console.warn('[painel] não consegui falar com a moldura do painel (' + e.message + '). A página fica sem cabeçalho e menu.');
    }
  }

  const texto = (v, max) => String(v == null ? '' : v).slice(0, max);

  window.DGCasca = {
    monta(o) {
      const opcoes = o || {};
      aoTutorial = typeof opcoes.aoTutorial === 'function' ? opcoes.aoTutorial : null;
      envia({ tipo: 'ativa', pagina: texto(opcoes.pagina, 40), titulo: texto(opcoes.titulo, 120) });
      return Promise.resolve();
    },
    ativa(pagina, titulo) {
      envia({ tipo: 'ativa', pagina: texto(pagina, 40), titulo: titulo == null ? null : texto(titulo, 120) });
    },
    extras(lista) {
      const itens = (Array.isArray(lista) ? lista : []).filter((x) => x && x.chave).slice(0, 20)
        .map((x) => ({ chave: texto(x.chave, 40), ico: texto(x.ico, 8), nome: texto(x.nome, 60) }));
      envia({ tipo: 'extras', lista: itens });
    },
    tutorialMenu() { envia({ tipo: 'tutorial-menu' }); },
    /**
     * Pede à moldura para abrir uma página do Web: o sandbox não deixa o iframe navegar o topo. Só o NOME de um destino
     * da lista fechada (conversa, mesa, lembretes, avisos, seguranca, manual, conectar, colaboradores, anonimizar, logs,
     * painel-aba); a moldura monta o endereço, sempre do agente dela, e descarta qualquer texto ou query daqui.
     */
    ir(destino, chave) {
      const m = { tipo: 'ir', destino: texto(destino, 30) };
      if (chave != null && chave !== '') m.chave = texto(chave, 60);
      envia(m);
    },
  };

  // ── credencial da API ───────────────────────────────────────────────────────
  const fetchOriginal = window.fetch ? window.fetch.bind(window) : null;
  const origemDaPagina = () => { try { return new URL(location.href).origin; } catch (_) { return ''; } };

  /** A URL é da API do painel (BASE + '/api/...') na origem do Web? Devolve o URL resolvido ou null. */
  function urlDaApi(entrada) {
    const base = window.DGCLAW_BASE || '';
    if (!base) return null;
    try {
      const u = new URL(typeof entrada === 'string' ? entrada : (entrada && entrada.url) || String(entrada), location.href);
      return u.origin === origemDaPagina() && u.pathname.startsWith(base + '/api/') ? u : null;
    } catch (_) { return null; }
  }

  function esperaCredencial() {
    if (credencial) return Promise.resolve(credencial);
    return new Promise((res, rej) => {
      const espera = { res, rej, timer: null };
      espera.timer = setTimeout(() => {
        aguardandoCredencial = aguardandoCredencial.filter((x) => x !== espera);
        rej(new Error('A moldura do painel não entregou a credencial da API em 15 segundos. Recarregue a página.'));
      }, ESPERA_CREDENCIAL_MS);
      aguardandoCredencial.push(espera);
    });
  }

  /** Descarta a credencial atual e pede outra à moldura (ela responde por mensagem 'credencial'). */
  function renovaCredencial() {
    credencial = null;
    if (porta) porta.postMessage({ dgclaw: 1, tipo: 'credencial' });
    return esperaCredencial();
  }

  function respostaDeErro(status, motivo, codigo) {
    return new Response(JSON.stringify({ ok: false, erro: motivo, error: motivo, codigo }), { status, headers: { 'Content-Type': 'application/json' } });
  }

  const ehCodigo = (r, codigo) => r.clone().json().then((j) => !!j && j.codigo === codigo, () => false);

  const CAMPOS_DOS_EFEITOS = ['envName', 'aplicar', 'avisar', 'provedor', 'auth', 'modelo', 'modo'];
  const CAMPOS_SEGREDOS = ['valor', 'chave', 'codigo'];   // só a PRESENÇA de valor sai daqui: o valor nunca vai à moldura

  /** Do pedido real, só os campos que o dono confirma (a moldura descarta os que a operação não usa). O valor secreto não sai daqui. */
  function efeitosDoPedido(alvo, corpo) {
    const ef = {};
    try {
      const b = JSON.parse(corpo);
      if (b && typeof b === 'object') {
        for (const c of CAMPOS_DOS_EFEITOS) if (c in b) ef[c] = b[c];
        for (const c of CAMPOS_SEGREDOS) if (c in b) ef[c] = typeof b[c] === 'string' && b[c].trim() !== '';
      }
    } catch (_) { /* sem corpo JSON: só a query conta */ }
    const q = alvo.searchParams.get('envName');
    if (q !== null) ef.envName = q;
    return ef;
  }

  function pedeConfirmacao(metodo, caminho, efeitos) {
    return new Promise((res, rej) => {
      const id = 'c' + (++seqConfirmacao) + '-' + Math.random().toString(36).slice(2, 8);
      const timer = setTimeout(() => { confirmacoes.delete(id); rej(new Error('A confirmação não foi respondida a tempo. Nada foi feito.')); }, ESPERA_CONFIRMACAO_MS);
      confirmacoes.set(id, { res, rej, timer });
      envia({ tipo: 'confirmar', id, metodo: texto(metodo, 8).toUpperCase(), caminho: texto(caminho, 200), efeitos });
    });
  }

  async function chamaApi(entrada, init, alvo) {
    const base = window.DGCLAW_BASE || '';
    const molde = typeof Request !== 'undefined' && entrada instanceof Request ? entrada.clone() : null;
    const metodo = ((init && init.method) || (molde && molde.method) || 'GET').toUpperCase();
    const caminho = alvo.pathname.slice(base.length);
    const tenta = (cred, bilhete) => {
      const h = new Headers((init && init.headers) || (molde && molde.headers) || undefined);
      h.set('X-DGClaw-Painel', cred);
      if (bilhete) h.set('X-DGClaw-Confirmacao', bilhete);
      return fetchOriginal(molde ? molde.clone() : entrada, Object.assign({}, init, { headers: h }));
    };
    let cred = await esperaCredencial();
    let r = await tenta(cred);
    if (r.status === 401 && await ehCodigo(r, 'painel_credencial')) { cred = await renovaCredencial(); r = await tenta(cred); }
    if (r.status === 428 && await ehCodigo(r, 'confirmar')) {
      let bilhete;
      let corpo = '';
      try { corpo = typeof (init && init.body) === 'string' ? init.body : (molde ? await molde.clone().text() : ''); } catch (_) { /* corpo ilegível: segue sem efeitos de corpo */ }
      try { bilhete = await pedeConfirmacao(metodo, caminho, efeitosDoPedido(alvo, corpo)); } catch (e) { return respostaDeErro(403, e.message, 'cancelado'); }
      r = await tenta(cred, bilhete);
      if (r.status === 401 && await ehCodigo(r, 'painel_credencial')) { cred = await renovaCredencial(); r = await tenta(cred, bilhete); }
    }
    return r;
  }

  if (fetchOriginal) {
    window.fetch = function (entrada, init) {
      const alvo = urlDaApi(entrada);
      return alvo ? chamaApi(entrada, init, alvo) : fetchOriginal(entrada, init);
    };
  }

  // ── mídia e arquivos: sem cabeçalho possível, vira blob ────────────────────
  const blobsDe = new WeakMap();   // elemento -> objectURL
  const URLS_DE_ARQUIVO = ['IMG', 'AUDIO', 'VIDEO', 'IFRAME'];

  /** Baixa a URL da API com a credencial e devolve um objectURL. Quem recebe deve revogar (URL.revokeObjectURL). */
  async function urlDeMidia(url) {
    const r = await window.fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error('o painel respondeu ' + r.status + ' ao baixar o arquivo');
    return URL.createObjectURL(await r.blob());
  }

  /** Baixa o arquivo (fetch com a credencial + download por blob, que o sandbox com allow-downloads permite). */
  async function baixar(url, nome) {
    const obj = await urlDeMidia(url);
    const a = document.createElement('a');
    a.href = obj; a.download = nome || '';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(obj), 60000);
  }

  function ligaElemento(el, url) {
    if (blobsDe.has(el) && el.dataset.dgFonte === url) return;
    el.dataset.dgFonte = url;
    urlDeMidia(url).then((obj) => {
      if (!el.isConnected || el.dataset.dgFonte !== url) { URL.revokeObjectURL(obj); return; }
      const velho = blobsDe.get(el);
      blobsDe.set(el, obj);
      el.src = obj;
      if (velho) URL.revokeObjectURL(velho);
    }).catch((e) => console.warn('[painel] não consegui carregar ' + url.slice(url.indexOf('/api/'), url.indexOf('/api/') + 60) + ' (' + e.message + ').'));
  }

  const lazy = typeof IntersectionObserver === 'function' ? new IntersectionObserver((itens) => {
    for (const it of itens) if (it.isIntersecting) { lazy.unobserve(it.target); ligaElemento(it.target, it.target.dataset.dgFonte); }
  }, { rootMargin: '200px' }) : null;

  function examina(el) {
    if (!el || el.nodeType !== 1) return;
    let url = null;
    if (URLS_DE_ARQUIVO.includes(el.tagName)) {
      const fonte = el.getAttribute('data-dgclaw-fonte') || el.getAttribute('src');
      if (fonte && !fonte.startsWith('blob:') && urlDaApi(fonte)) url = new URL(fonte, location.href).href;
    }
    if (url) {
      if (el.tagName === 'IMG' && el.loading === 'lazy' && lazy) { el.dataset.dgFonte = url; el.removeAttribute('src'); lazy.observe(el); } else ligaElemento(el, url);
    }
    if (el.children) for (const f of el.children) examina(f);
  }

  function liberaDe(el) {
    if (!el || el.nodeType !== 1) return;
    const obj = blobsDe.get(el);
    if (obj) { URL.revokeObjectURL(obj); blobsDe.delete(el); }
    if (lazy) lazy.unobserve(el);
    if (el.children) for (const f of el.children) liberaDe(f);
  }

  function observaMidia() {
    if (typeof MutationObserver !== 'function') return;
    new MutationObserver((lista) => {
      for (const m of lista) {
        if (m.type === 'attributes') { if (!(m.attributeName === 'src' && blobsDe.get(m.target) === m.target.getAttribute('src'))) examina(m.target); continue; }
        for (const n of m.addedNodes) examina(n);
        for (const n of m.removedNodes) if (!n.isConnected) liberaDe(n);
      }
    }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'data-dgclaw-fonte'] });
    examina(document.documentElement);
  }
  window.DGCasca.urlDeMidia = urlDeMidia;
  window.DGCasca.baixar = baixar;
  window.DGCasca.liberarMidia = (el) => liberaDe(el);

  // Links do painel que levam a páginas do Web: <a data-dgclaw-ir="conversa"> (e data-dgclaw-chave="..." onde a lista aceita).
  // E links de arquivo da API com download (ex.: "baixar" do visualizador): vão por fetch com a credencial e baixam como blob.
  document.addEventListener('click', (ev) => {
    const alvo = ev.target && ev.target.closest ? ev.target.closest('[data-dgclaw-ir]') : null;
    if (alvo) {
      ev.preventDefault();
      window.DGCasca.ir(alvo.getAttribute('data-dgclaw-ir'), alvo.getAttribute('data-dgclaw-chave'));
      return;
    }
    const a = ev.target && ev.target.closest ? ev.target.closest('a[href][download]') : null;
    if (a && urlDaApi(a.getAttribute('href'))) {
      ev.preventDefault();
      baixar(a.href, a.getAttribute('download')).catch((e) => console.warn('[painel] não consegui baixar o arquivo (' + e.message + ').'));
    }
  });

  // O que chega pelo port da moldura: a credencial e a resposta das confirmações.
  function aoReceberDoPort(ev) {
    const m = ev.data;
    if (!m || m.dgclaw !== 1) return;
    if (m.tipo === 'credencial' && typeof m.api === 'string' && m.api.length > 20 && m.api.length <= 400) {
      credencial = m.api;
      const fila = aguardandoCredencial; aguardandoCredencial = [];
      for (const e of fila) { clearTimeout(e.timer); e.res(credencial); }
    } else if (m.tipo === 'confirmacao' && typeof m.id === 'string' && confirmacoes.has(m.id)) {
      const e = confirmacoes.get(m.id); confirmacoes.delete(m.id); clearTimeout(e.timer);
      if (typeof m.bilhete === 'string' && m.bilhete) e.res(m.bilhete); else e.rej(new Error(typeof m.erro === 'string' && m.erro ? m.erro.slice(0, 300) : 'A operação não foi confirmada. Nada foi feito.'));
    }
  }

  // O que a moldura manda pela janela (sem segredo): só vale se vier da janela de cima. Nenhuma mensagem de janela traz porta nem credencial.
  window.addEventListener('message', (ev) => {
    if (ev.source !== pai) return;
    const m = ev.data;
    if (!m || m.dgclaw !== 1) return;
    if (m.tipo === 'aba' && typeof m.chave === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(m.chave)) {
      // O app.js já ouve o hashchange e abre a aba.
      location.hash = '#aba=' + m.chave;
    } else if (m.tipo === 'tutorial') {
      if (aoTutorial) aoTutorial(); else window.DGCasca.tutorialMenu();
    } else if (m.tipo === 'tema' && (m.valor === 'claro' || m.valor === 'escuro')) {
      document.documentElement.dataset.tema = m.valor;
    }
  });

  // Avisa que está de pé: a moldura responde com o tema e, se o nonce bater, a credencial pela porta que vai junto.
  if (pai && pai !== window && typeof MessageChannel === 'function') {
    const canal = new MessageChannel();
    porta = canal.port1;
    porta.onmessage = aoReceberDoPort;
    envia({ tipo: 'pronto', nonce }, [canal.port2]);
  } else envia({ tipo: 'pronto', nonce });
  if (document.documentElement) observaMidia(); else document.addEventListener('DOMContentLoaded', observaMidia);
})();

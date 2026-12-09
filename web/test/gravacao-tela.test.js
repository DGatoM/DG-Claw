'use strict';
// A tela da gravação à prova de queda: as partes puras (gravacao-puro.js, trava.js) e a ligação delas no conversa.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const G = require('../public/gravacao-puro');
const T = require('../public/trava');

const PUBLICO = path.join(__dirname, '..', 'public');
const le = (n) => fs.readFileSync(path.join(PUBLICO, n), 'utf8');

test('falandoDeVerdade: só conta com o player tocando; pausado pelo cadeado ou terminado não é uso', () => {
  assert.equal(G.falandoDeVerdade({ falando: true, pausado: false, terminou: false }), true);
  assert.equal(G.falandoDeVerdade({ falando: true, pausado: true, terminou: false }), false);
  assert.equal(G.falandoDeVerdade({ falando: true, pausado: false, terminou: true }), false);
  assert.equal(G.falandoDeVerdade({ falando: false, pausado: false, terminou: false }), false);
  // e o que o cadeado enxerga: pausado, só a espera da resposta (até 20 min) ou a gravação seguram
  const base = { gravando: false, micAbrindo: false, esperando: false, esperandoDesde: 0, agora: 10_000_000_000 };
  assert.equal(G.ocupadaAgora({ ...base, falando: G.falandoDeVerdade({ falando: true, pausado: true, terminou: false }) }), false);
  assert.equal(G.ocupadaAgora({ ...base, falando: G.falandoDeVerdade({ falando: true, pausado: false, terminou: false }) }), true);
});

test('decideRecarregar: só com a tela escondida e ociosa', () => {
  assert.equal(G.decideRecarregar({ visivel: 'hidden', ociosa: true }), true);
  assert.equal(G.decideRecarregar({ visivel: 'visible', ociosa: true }), false, 'à vista, espera');
  assert.equal(G.decideRecarregar({ visivel: 'hidden', ociosa: false }), false, 'gravando ou enviando, espera');
  assert.equal(G.decideRecarregar({ visivel: 'visible', ociosa: false }), false);
  assert.equal(G.decideRecarregar({ visivel: undefined, ociosa: true }), false);
});

test('trava.js: o batimento de 30 s só vale com a tela visível, destravada e a conversa ocupada', () => {
  assert.equal(T.BATIDA_MS, 30000);
  assert.equal(T.deveBater({ visivel: 'visible', aberto: false, ocupada: true }), true);
  assert.equal(T.deveBater({ visivel: 'hidden', aberto: false, ocupada: true }), false);
  assert.equal(T.deveBater({ visivel: 'visible', aberto: true, ocupada: true }), false, 'travada: nada de avisar uso');
  assert.equal(T.deveBater({ visivel: 'visible', aberto: false, ocupada: false }), false, 'parada, o cadeado conta normalmente');
  assert.equal(T.deveBater(null), false);
});

test('trava.js: sessão expirada vira aviso com a tela à vista ou gravando, e só redireciona escondida e sem gravação', () => {
  assert.equal(T.decideExpirada({ visivel: 'visible', gravando: false }), 'aviso');
  assert.equal(T.decideExpirada({ visivel: 'visible', gravando: true }), 'aviso');
  assert.equal(T.decideExpirada({ visivel: 'hidden', gravando: true }), 'aviso', 'gravando nunca redireciona');
  assert.equal(T.decideExpirada({ visivel: 'hidden', gravando: false }), 'redireciona');
});

test('trava.js: destravar nunca recarrega com a tela à vista; reload só escondida e ociosa; a falha da retomada tenta de novo', () => {
  assert.equal(T.decideRetomada({ modoPagina: true, temGancho: true, ocupada: true, visivel: 'visible' }), 'navega', 'a página /cadeado existe para isso');
  assert.equal(T.decideRetomada({ modoPagina: false, temGancho: true, ocupada: false, visivel: 'visible' }), 'retoma');
  assert.equal(T.decideRetomada({ modoPagina: false, temGancho: true, ocupada: true, visivel: 'visible' }), 'retoma');
  assert.equal(T.decideRetomada({ modoPagina: false, temGancho: false, ocupada: false, visivel: 'visible' }), 'esconde', 'à vista, sem gancho: só tira a cobertura');
  assert.equal(T.decideRetomada({ modoPagina: false, temGancho: false, ocupada: true, visivel: 'hidden' }), 'esconde');
  assert.equal(T.decideRetomada({ modoPagina: false, temGancho: false, ocupada: false, visivel: 'hidden' }), 'recarrega');
  assert.equal(T.decideRetomada({ modoPagina: false, temGancho: false, ocupada: false }), 'esconde', 'sem saber se está escondida, não recarrega');
  assert.equal(T.decideFalhaRetomada({ ocupada: false, visivel: 'visible' }), 'tenta', 'à vista: não recarrega, tenta de novo em alguns segundos');
  assert.equal(T.decideFalhaRetomada({ ocupada: true, visivel: 'visible' }), 'tenta');
  assert.equal(T.decideFalhaRetomada({ ocupada: true, visivel: 'hidden' }), 'esconde');
  assert.equal(T.decideFalhaRetomada({ ocupada: false, visivel: 'hidden' }), 'recarrega');
  assert.equal(T.decideFalhaRetomada(undefined), 'esconde');
  // a sessão expirada: só escondida, sem gravação e com a página livre
  assert.equal(T.decideExpirada({ visivel: 'hidden', gravando: false, podeSair: true }), 'redireciona');
  assert.equal(T.decideExpirada({ visivel: 'hidden', gravando: false, podeSair: false }), 'aviso', 'texto no campo ou cópia de gravação em uso: avisa');
  assert.equal(T.decideExpirada({ visivel: 'visible', gravando: false, podeSair: true }), 'aviso');
});

test('toda navegação ou recarga automática do conversa.js, do trava.js e do onboarding.js está numa lista conhecida (uma nova falha o teste)', () => {
  // cada linha com location.reload( / location.href = / location.replace( , aparada, e quantas vezes pode aparecer
  const PERMITIDAS = {
    'conversa.js': {
      "location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search);": 1,   // vaiPraLogin sem o trava.js: só escondida e página livre
      'if (livre()) { location.href = alvo; return; }': 1,                                              // "Entrar de novo" da cobertura mínima, sem nada a preservar
      'e.preventDefault(); if (cacheMidias) await cacheMidias.limpar(); location.href = a.href;': 1,     // o link Sair, toque da pessoa
      "if (!slug) { location.replace('/a/' + encodeURIComponent(lista[0].id)); return; }": 1,          // a partida: "/" sem agente vai ao primeiro
      'location.reload();': 1,                                                                          // tentaRecarregar: escondida e podeRecarregar()
      "location.href = 'x-safari-' + u.href;": 1,                                                       // toque da pessoa em "abrir no Safari"
    },
    'trava.js': {
      "if (acao === 'navega') { location.replace(destino()); return; }": 1,                              // a página /cadeado depois do Face ID
      "if (acao === 'recarrega') { location.reload(); return; }": 1,                                      // decideRetomada: só escondida e ociosa
      "if (dec === 'recarrega') location.reload();": 1,                                                   // decideFalhaRetomada: idem
      "if (decideExpirada({ visivel: visivel, gravando: conversaGravando(), podeSair: conversaPodeSair() }) === 'redireciona') { location.href = alvo; return; }": 1,   // 401 escondida, sem gravação, página livre
      "if (conversaPodeSair()) { location.href = alvo; return; }": 1,                                    // "Entrar de novo" sem nada a preservar
      "location.href = '/login?next=' + encodeURIComponent(destino());   // pedido explícito da pessoa: vai direto": 1,   // "Entrar com a senha"
    },
    'onboarding.js': {
      "else location.href = '/login?next=' + encodeURIComponent(location.pathname);": 1,                 // só se o trava.js não carregou
    },
  };
  for (const [arq, lista] of Object.entries(PERMITIDAS)) {
    const achadas = {};
    for (const linha of le(arq).split('\n')) {
      if (!/location\.(reload\(|replace\(|assign\(|href\s*=[^=])/.test(linha)) continue;
      const k = linha.trim();
      achadas[k] = (achadas[k] || 0) + 1;
    }
    assert.deepEqual(achadas, lista, `${arq}: apareceu (ou sumiu) uma navegação automática fora da lista conhecida`);
  }
  // e as que agem sozinhas passam pela regra: escondida e livre
  const conv = le('conversa.js');
  assert.match(conv, /PUROG\.decideRecarregar\(\{ visivel: document\.visibilityState, ociosa: podeRecarregar\(\) \}\)/);
  assert.match(conv, /if \(document\.visibilityState === 'hidden' && typeof window\.DGConversaPodeSair === 'function' && window\.DGConversaPodeSair\(\)\) \{/);
  assert.match(conv, /if \(gravando \|\| gravacao \|\| audioSemTexto\) return false;/, 'podeRecarregar protege a gravação e o áudio ainda sem texto');
  assert.match(conv, /window\.DGConversaPodeSair = \(\) => podeRecarregar\(\);/);
  assert.match(le('trava.js'), /else if \(dec === 'tenta'\) setTimeout\(retoma, 5000\);/);
  assert.match(le('onboarding.js'), /if \(window\.DGTrava && typeof window\.DGTrava\.vaiPraLogin === 'function'\) window\.DGTrava\.vaiPraLogin\(\);/);
});

test('conversa.js: nenhum 401 redireciona direto, os ganchos do cadeado existem, o recarregar passa pela regra e o áudio sem texto fica em memória', () => {
  const fonte = le('conversa.js');
  assert.match(fonte, /function vaiPraLogin\(\) \{\n\s+if \(window\.DGTrava && typeof window\.DGTrava\.vaiPraLogin === 'function'\)/);
  assert.equal((fonte.match(/vaiPraLogin\(\);/g) || []).length >= 6, true, 'todos os 401 usam a função central');
  for (const g of ['DGConversaOcupada', 'DGConversaGravando', 'DGConversaRetoma', 'DGConversaPodeSair', 'DGConversaSilencia']) assert.match(fonte, new RegExp(`window\\.${g} =`));
  assert.match(fonte, /PUROG\.falandoDeVerdade\(\{ falando: falando, pausado: player\.paused, terminou: player\.ended \}\)/, 'falando só vale com o player tocando');
  assert.match(fonte, /PUROG\.ocupadaAgora\(\{ gravando: gravando, micAbrindo: micAbrindo, falando: tocando, esperando: esperando, esperandoDesde: esperandoDesde/);
  assert.match(fonte, /window\.DGConversaGravando = \(\) => !!\(gravando \|\| gravacao\);/);
  assert.doesNotMatch(fonte.slice(fonte.indexOf('function tentaRecarregar'), fonte.indexOf('function tentaRecarregar') + 700), /if \(podeRecarregar\(\)\) \{/);
  // o player pausado por fora (cadeado) encerra a espera do pedaço, e nenhum play() acontece com a cobertura na tela
  assert.match(fonte, /player\.onpause = \(\) => \{\n\s+if \(pronto \|\| player\.ended\) return;/);
  assert.equal((fonte.match(/if \(coberturaAtiva\(\)\)/g) || []).length, 2, 'os dois play() conferem a cobertura antes');
  assert.match(fonte, /window\.DGConversaSilencia = \(\) => pararTudoFila\(\);/);
  // nada de cópia fora da memória da página
  assert.doesNotMatch(fonte, /indexedDB|IndexedDB|DGGravacaoLocal|localStorage\.setItem\([^)]*grav|api\/v1\/gravacoes|DGLimpaGravacoes|navigator\.locks/);
  // o áudio parado que ainda não virou texto fica em memória (o "Tentar de novo" reaproveita o MESMO item e o blob) e segura o reload
  assert.match(fonte, /audioSemTexto = item;/);
  assert.match(fonte, /texto = await transcreveAudio\(item\);\n\s+audioSemTexto = null;/);
  assert.match(fonte, /fn: \(\) => \{ if \(!transcrevendo && !gravando\) transcreveEEntrega\(item\); \}/, 'tentar de novo reusa o item (blob em memória)');
});

test('ocupadaAgora: só gravando de verdade, ouvindo ou esperando a resposta por até 20 min; pedir o microfone e transcrever não contam', () => {
  const base = { gravando: false, micAbrindo: false, falando: false, esperando: false, esperandoDesde: 0, agora: 10_000_000_000 };
  assert.equal(G.ocupadaAgora(base), false);
  assert.equal(G.ocupadaAgora({ ...base, gravando: true }), true);
  assert.equal(G.ocupadaAgora({ ...base, gravando: true, micAbrindo: true }), false, 'o gravador ainda não começou');
  assert.equal(G.ocupadaAgora({ ...base, falando: true }), true);
  assert.equal(G.ocupadaAgora({ ...base, esperando: true, esperandoDesde: base.agora - 19 * 60 * 1000 }), true);
  assert.equal(G.ocupadaAgora({ ...base, esperando: true, esperandoDesde: base.agora - 21 * 60 * 1000 }), false, 'espera velha demais não segura o cadeado');
  assert.equal(G.ocupadaAgora({ ...base, esperando: true }), false, 'sem o instante do envio, não vale');
});

test('trava.js: duas travas e destravas na mesma página funcionam (o botão não fica preso em "ocupado")', async () => {
  const vm = require('node:vm');
  const codigo = le('trava.js');
  const el = (id) => { const e = { id, textContent: '', hidden: false, disabled: false, innerHTML: '', style: {}, classList: { add() {}, remove() {} }, handlers: {}, addEventListener(t, f) { e.handlers[t] = f; }, setAttribute() {}, querySelector: (sel) => elementos[sel] || (elementos[sel] = el(sel)), blur() {} }; return e; };
  const elementos = {};
  const document = { readyState: 'complete', visibilityState: 'visible', documentElement: { classList: { add() {}, remove() {} } }, activeElement: null, head: { appendChild() {} }, body: { appendChild() {}, hasAttribute: () => false, children: [] }, createElement: () => (elementos.raiz = elementos.raiz || el('raiz')), addEventListener() {}, querySelectorAll: () => [] };
  let verificacoes = 0;
  const resp = (status, corpo) => Promise.resolve({ status, ok: status < 400, json: () => Promise.resolve(corpo), clone: () => resp(status, corpo) });
  const janela = {
    document, console, URLSearchParams, Promise, Date, TypeError, atob, btoa, Uint8Array,
    navigator: { userAgent: 'Mozilla/5.0 (iPhone)', maxTouchPoints: 5, credentials: { get: async () => ({ id: 'a', rawId: new Uint8Array([1]).buffer, type: 'public-key', response: { clientDataJSON: new Uint8Array([1]).buffer, authenticatorData: new Uint8Array([1]).buffer, signature: new Uint8Array([1]).buffer } }) } },
    PublicKeyCredential: function () {}, location: { search: '', pathname: '/a/ana', host: 'x.com', reload() { janela.recarregou = true; } },
    addEventListener() {}, setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {},
    DGConversaOcupada: () => true, DGConversaRetoma: async () => {},
    fetch: (url, init) => {
      if (url.endsWith('/verificar/opcoes')) return resp(200, { ok: true, publicKey: { challenge: 'AQ', rpId: 'x.com', timeout: 1, allowCredentials: [] } });
      if (url.endsWith('/verificar')) { verificacoes += 1; return resp(200, { ok: true, estado: { ativo: true, travado: false, resta_s: 60, trava_min: 1 } }); }
      return resp(200, { ok: true, ativo: true, travado: false, resta_s: 60, trava_min: 1 });
    },
  };
  janela.window = janela;
  vm.createContext(janela);
  vm.runInContext(codigo, janela, { filename: 'trava.js' });
  const vazio = () => new Promise((r) => setImmediate(r));
  await vazio(); await vazio();
  for (let ciclo = 1; ciclo <= 2; ciclo++) {
    janela.DGTrava.mostra('travou');
    await vazio(); await vazio();
    const botao = elementos['#dgclawTravaBtn'];
    assert.equal(botao.disabled, false, `ciclo ${ciclo}: o botão está livre`);
    botao.handlers.click();
    for (let i = 0; i < 8; i++) await vazio();
    assert.equal(verificacoes, ciclo, `ciclo ${ciclo}: o toque chegou ao servidor`);
    assert.equal(elementos.raiz.hidden, true, `ciclo ${ciclo}: a cobertura saiu`);
  }
  assert.ok(!janela.recarregou, 'nenhum dos dois ciclos recarregou a página');
});

test('trava.js: a cobertura de sessão expirada pausa todo áudio e vídeo, cancela a voz e para a fila de leitura da conversa', () => {
  const pausados = [];
  const midia = (n) => ({ pause() { pausados.push(n); } });
  let cancelou = 0; let parouFila = 0;
  T.silenciaMidia({ querySelectorAll: (sel) => { assert.equal(sel, 'audio,video'); return [midia('a'), midia('v')]; } }, { cancel() { cancelou += 1; } }, () => { parouFila += 1; });
  assert.deepEqual(pausados, ['a', 'v']); assert.equal(cancelou, 1); assert.equal(parouFila, 1);
  T.silenciaMidia({ querySelectorAll: () => [{ pause() { throw new Error('x'); } }, midia('depois')] }, null, () => { throw new Error('fila'); });
  assert.ok(pausados.includes('depois'), 'uma mídia que não pausa, ou a fila que falha, não impede as outras');
  assert.match(le('trava.js'), /silenciaMidia\(document, janela\.speechSynthesis, janela\.DGConversaSilencia\);/);
});

// Um DOM de mentira o bastante para a cobertura de sessão expirada (a do trava.js e a mínima do conversa.js).
function domFalso({ iframes = [], visibilidade = 'visible' } = {}) {
  const classes = new Set();
  const novo = () => {
    const e = {
      children: [], style: {}, hidden: false, disabled: false, textContent: '', attrs: {}, handlers: {}, parentNode: null, id: '',
      setAttribute(k, v) { this.attrs[k] = String(v); }, removeAttribute(k) { delete this.attrs[k]; }, getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }, hasAttribute(k) { return k in this.attrs; },
      addEventListener(t, f) { this.handlers[t] = f; }, focus() {}, blur() {},
      appendChild(c) { this.children.push(c); c.parentNode = this; c.isConnected = true; return c; },
      append(...cs) { cs.forEach((c) => this.appendChild(c)); },
      remove() { if (this.parentNode) { this.parentNode.children = this.parentNode.children.filter((x) => x !== this); this.isConnected = false; this.parentNode = null; } },
    };
    Object.defineProperty(e, 'onclick', { set(f) { e.handlers.click = f; }, get() { return e.handlers.click; } });
    return e;
  };
  const corpo = novo(); const cabeca = novo();
  corpo.removeChild = (c) => c.remove();
  const filhoDeCorpo = novo(); corpo.appendChild(filhoDeCorpo);
  const doc = {
    visibilityState: visibilidade, readyState: 'complete', body: corpo, head: cabeca, activeElement: null,
    documentElement: { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) } },
    createElement: (tag) => { const e = novo(); e.tag = tag; return e; }, addEventListener() {},
    getElementById: (id) => { const ach = (n) => (n.id === id ? n : (n.children || []).map(ach).find(Boolean)); return ach(corpo) || null; },
    querySelectorAll: (sel) => (sel === 'iframe' ? iframes : []),
  };
  return { doc, classes, corpo, filhoDeCorpo };
}
const achaBotao = (raiz, rotulo) => { const f = (n) => (n.textContent === rotulo && n.handlers && n.handlers.click ? n : (n.children || []).map(f).find(Boolean)); return f(raiz); };
const achaTexto = (raiz) => { const f = (n) => (n.tag === 'p' ? n : (n.children || []).map(f).find(Boolean)); return f(raiz); };
const tick = () => new Promise((r) => setImmediate(r));

test('trava.js: com algo a preservar, "Entrar de novo" abre o login em ABA NOVA, pede "Continuar" e só tira a cobertura com a sessão renovada', async () => {
  const vm = require('node:vm');
  const { doc, classes, corpo, filhoDeCorpo } = domFalso({ iframes: [] });
  const quadro = doc.createElement('iframe'); quadro.setAttribute('src', 'https://visual.exemplo/video'); const quadros = [quadro];
  doc.querySelectorAll = (sel) => (sel === 'iframe' ? quadros : []);
  let podeSair = false; let status = 401; const aberturas = []; let retomou = 0; let silenciou = 0; let href = null;
  const resp = (st) => Promise.resolve({ status: st, ok: st < 400, json: () => Promise.resolve({ ok: true, ativo: false }), clone() { return resp(st); } });
  const janela = {
    document: doc, console, Promise, Date, TypeError, URLSearchParams, atob, btoa, Uint8Array, encodeURIComponent,
    navigator: { userAgent: 'x', maxTouchPoints: 0 }, location: { search: '', pathname: '/a/ana', host: 'x.com', reload() { janela.recarregou = true; }, set href(v) { href = v; } },
    addEventListener() {}, setInterval: () => 1, setTimeout: () => 1, clearTimeout() {},
    open: (...a) => { aberturas.push(a); return null; },
    DGConversaPodeSair: () => podeSair, DGConversaGravando: () => true, DGConversaOcupada: () => true, DGConversaSilencia: () => { silenciou += 1; },
    DGConversaRetoma: async () => { retomou += 1; },
    speechSynthesis: { cancel() {} },
    fetch: (url) => (url === '/api/v1/agents' ? resp(status) : resp(200)),
  };
  janela.window = janela; janela.self = janela; janela.top = janela;
  vm.createContext(janela);
  vm.runInContext(le('trava.js'), janela, { filename: 'trava.js' });
  await tick();
  janela.DGTrava.vaiPraLogin();
  const cob = doc.getElementById('dgclawLoginExpirou');
  assert.ok(cob, 'a cobertura apareceu');
  assert.equal(classes.has('dgclaw-expirou'), true); assert.equal(silenciou, 1, 'a fila de voz foi cancelada');
  assert.equal(quadro.getAttribute('src'), 'about:blank', 'o quadro do visual foi esvaziado');
  assert.equal(filhoDeCorpo.attrs.inert, '');
  assert.match(achaTexto(cob).textContent, /continua aqui/);
  const entrar = achaBotao(cob, 'Entrar de novo'); const seguir = achaBotao(cob, 'Continuar');
  assert.equal(seguir.hidden, true, 'Continuar só aparece depois de abrir o login');
  entrar.handlers.click();
  assert.deepEqual(aberturas, [['/login?next=/', '_blank', 'noopener']], 'aba nova, com noopener');
  assert.equal(href, null, 'esta aba NÃO navega');
  assert.match(achaTexto(cob).textContent, /Depois de entrar na outra aba, volte aqui e toque em Continuar/);
  assert.equal(seguir.hidden, false);
  // 401 de novo: a cobertura fica, com a mensagem
  seguir.handlers.click(); for (let i = 0; i < 6; i++) await tick();
  assert.ok(doc.getElementById('dgclawLoginExpirou')); assert.match(achaTexto(cob).textContent, /ainda não foi renovada/); assert.equal(retomou, 0);
  // sessão renovada: tira a cobertura, devolve o quadro e a conversa se religa
  status = 200;
  seguir.handlers.click(); for (let i = 0; i < 8; i++) await tick();
  assert.equal(doc.getElementById('dgclawLoginExpirou'), null, 'a cobertura saiu');
  assert.equal(classes.has('dgclaw-expirou'), false); assert.equal(filhoDeCorpo.attrs.inert, undefined);
  assert.equal(quadro.getAttribute('src'), 'https://visual.exemplo/video', 'o quadro voltou');
  assert.equal(retomou, 1, 'a conversa se religou sem recarregar'); assert.ok(!janela.recarregou);
  // sem nada a preservar o botão navega esta aba como sempre
  podeSair = true;
  janela.DGTrava.vaiPraLogin('/a/ana?x=1');
  achaBotao(doc.getElementById('dgclawLoginExpirou'), 'Entrar de novo').handlers.click();
  assert.equal(href, '/login?next=' + encodeURIComponent('/a/ana?x=1'));
  assert.equal(aberturas.length, 1, 'e não abre aba nova');
});

test('conversa.js: sem o trava.js a cobertura mínima existe (opaca, sem mostraErro), com a mesma saída em aba nova', async () => {
  const vm = require('node:vm');
  const fonte = le('conversa.js');
  const trecho = fonte.slice(fonte.indexOf('function coberturaMinimaDeSessao'), fonte.indexOf('/* Regras puras da conversa (gravacao-puro.js)'));
  assert.doesNotMatch(trecho, /mostraErro/, 'o fallback nunca depende da tela');
  assert.match(trecho, /z-index:2147483647;background:#12251b/);
  const { doc, filhoDeCorpo } = domFalso();
  let podeSair = false; const aberturas = []; let retomou = 0; let status = 401; let href = null;
  const janela = {
    document: doc, console, Array, encodeURIComponent,
    location: { search: '', pathname: '/a/ana', set href(v) { href = v; } },
    open: (...a) => { aberturas.push(a); return null; },
    DGConversaPodeSair: () => podeSair, DGConversaRetoma: async () => { retomou += 1; },
    fetch: () => Promise.resolve({ status, ok: status < 400 }),
  };
  janela.window = janela;
  vm.createContext(janela);
  vm.runInContext(trecho, janela, { filename: 'conversa-fallback.js' });   // sem DGTrava
  janela.vaiPraLogin();
  const cob = doc.getElementById('dgclawLoginExpirou');
  assert.ok(cob, 'a cobertura mínima apareceu, sem o trava.js');
  assert.equal(filhoDeCorpo.attrs.inert, '');
  achaBotao(cob, 'Entrar de novo').handlers.click();
  assert.equal(aberturas.length, 1); assert.equal(aberturas[0][2], 'noopener'); assert.equal(href, null);
  achaBotao(cob, 'Continuar').handlers.click(); for (let i = 0; i < 6; i++) await tick();
  assert.ok(doc.getElementById('dgclawLoginExpirou'), '401 de novo: a cobertura fica'); assert.equal(retomou, 0);
  status = 200;
  achaBotao(cob, 'Continuar').handlers.click(); for (let i = 0; i < 8; i++) await tick();
  assert.equal(doc.getElementById('dgclawLoginExpirou'), null); assert.equal(retomou, 1); assert.equal(filhoDeCorpo.attrs.inert, undefined);
  // escondida e com a página livre: vai ao login
  const v2 = domFalso({ visibilidade: 'hidden' });
  const j2 = { document: v2.doc, console, Array, encodeURIComponent, location: { search: '?a=1', pathname: '/a/ana', set href(v) { href = v; } }, DGConversaPodeSair: () => true };
  j2.window = j2; vm.createContext(j2); vm.runInContext(trecho, j2);
  j2.vaiPraLogin();
  assert.equal(href, '/login?next=' + encodeURIComponent('/a/ana?a=1'));
});

test('o 401 da mesa ao lado sobe pelo trava.js (sem tirar a conversa da tela durante a gravação)', () => {
  const fonte = le('mesa-lado.js');
  assert.match(fonte, /raiz\.DGTrava\.vaiPraLogin\(raiz\.location\.pathname \+ raiz\.location\.search\)/);
  const trava = le('trava.js');
  assert.match(trava, /if \(r\.status === 401\) \{ vaiPraLogin\(\); throw new Error\(''\); \}/, 'o 401 do desafio usa o aviso');
  assert.match(trava, /if \(r\.status === 401\) \{ vaiPraLogin\(\); return; \}/, 'o 401 do /estado também');
});

test('a conversa carrega o gravacao-puro.js antes do conversa.js, o service worker o guarda e nada de persistência existe', () => {
  const html = le('conversa.html');
  const i = (n) => html.indexOf(`<script src="/${n}"></script>`);
  assert.ok(i('gravacao-puro.js') > 0 && i('gravacao-puro.js') < i('conversa.js'));
  assert.match(le('sw.js'), /'\/gravacao-puro\.js'/);
  for (const n of ['gravacao-local.js', 'limpa-gravacoes.js']) assert.equal(fs.existsSync(path.join(PUBLICO, n)), false, `${n} não existe mais`);
  for (const f of ['casca.js', 'cadeado.html', 'trocar-senha.html']) assert.doesNotMatch(le(f), /limpa-gravacoes|gravacao-local|dg-gravacoes/, f);
});

test('sem travessão nos textos novos da tela', () => {
  for (const n of ['gravacao-puro.js', 'trava.js', 'conversa.js', 'onboarding.js']) assert.doesNotMatch(le(n), /[—–]/, n);
});

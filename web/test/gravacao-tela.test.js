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
  assert.equal(T.decideFalhaRetomada({ ocupada: true, visivel: 'hidden' }), 'tenta', 'escondida mas com algo a preservar: não recarrega');
  assert.equal(T.decideFalhaRetomada({ ocupada: false, visivel: 'hidden' }), 'recarrega');
  assert.equal(T.decideFalhaRetomada(undefined), 'tenta');
});

test('toda navegação ou recarga automática do conversa.js e do trava.js está numa lista conhecida (uma nova falha o teste)', () => {
  // cada linha com location.reload( / location.href = / location.replace( , aparada, e quantas vezes pode aparecer
  const PERMITIDAS = {
    'conversa.js': {
      "location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search);": 1,   // 401 do primeiro carregamento (como na main)
      "location.href = '/login?next=' + encodeURIComponent(AQUI);": 4,                                  // 401 de api, anexo, transcrição e voz (como na main)
      'e.preventDefault(); if (cacheMidias) await cacheMidias.limpar(); location.href = a.href;': 1,     // o link Sair, toque da pessoa
      "if (!slug) { location.replace('/a/' + encodeURIComponent(lista[0].id)); return; }": 1,          // a partida: "/" sem agente vai ao primeiro
      'location.reload();': 1,                                                                          // tentaRecarregar: escondida e podeRecarregar()
      "location.href = 'x-safari-' + u.href;": 1,                                                       // toque da pessoa em "abrir no Safari"
    },
    'trava.js': {
      "if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(destino()); throw new Error(''); }": 1,   // 401 do desafio (como na main)
      "if (acao === 'navega') { location.replace(destino()); return; }": 1,                              // a página /cadeado depois do Face ID
      "if (acao === 'recarrega') { location.reload(); return; }": 1,                                      // decideRetomada: só escondida e ociosa
      "if (dec === 'recarrega') location.reload();": 1,                                                   // decideFalhaRetomada: idem
      "location.href = '/login?next=' + encodeURIComponent(destino());": 1,                               // "Entrar com a senha", pedido explícito (como na main)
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
  assert.match(conv, /if \(gravando \|\| gravacao \|\| audioSemTexto\) return false;/, 'podeRecarregar protege a gravação e o áudio ainda sem texto');
  assert.match(conv, /window\.DGConversaPodeSair = \(\) => podeRecarregar\(\);/);
  assert.match(le('trava.js'), /else if \(dec === 'tenta'\) setTimeout\(retoma, 5000\);/);
});

test('conversa.js: os ganchos do cadeado existem, o recarregar passa pela regra e o áudio sem texto fica em memória', () => {
  const fonte = le('conversa.js');
  for (const g of ['DGConversaOcupada', 'DGConversaRetoma', 'DGConversaPodeSair']) assert.match(fonte, new RegExp(`window\\.${g} =`));
  assert.match(fonte, /PUROG\.falandoDeVerdade\(\{ falando: falando, pausado: player\.paused, terminou: player\.ended \}\)/, 'falando só vale com o player tocando');
  assert.match(fonte, /PUROG\.ocupadaAgora\(\{ gravando: gravando, micAbrindo: micAbrindo, falando: tocando, esperando: esperando, esperandoDesde: esperandoDesde/);
  assert.doesNotMatch(fonte.slice(fonte.indexOf('function tentaRecarregar'), fonte.indexOf('function tentaRecarregar') + 700), /if \(podeRecarregar\(\)\) \{/);
  // o player pausado por fora (cadeado) encerra a espera do pedaço
  assert.match(fonte, /player\.onpause = \(\) => \{\n\s+if \(pronto \|\| player\.ended\) return;/);
  // o tratamento de 401 não foi tocado
  assert.doesNotMatch(fonte, /vaiPraLogin|coberturaMinimaDeSessao|DGConversaSilencia|DGConversaGravando/);
  assert.doesNotMatch(le('trava.js'), /vaiPraLogin|decideExpirada|silenciaMidia|suspendeIframes/);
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

test('a conversa carrega o gravacao-puro.js antes do conversa.js, o service worker o guarda e nada de persistência existe', () => {
  const html = le('conversa.html');
  const i = (n) => html.indexOf(`<script src="/${n}"></script>`);
  assert.ok(i('gravacao-puro.js') > 0 && i('gravacao-puro.js') < i('conversa.js'));
  assert.match(le('sw.js'), /'\/gravacao-puro\.js'/);
  for (const n of ['gravacao-local.js', 'limpa-gravacoes.js']) assert.equal(fs.existsSync(path.join(PUBLICO, n)), false, `${n} não existe mais`);
  for (const f of ['casca.js', 'cadeado.html', 'trocar-senha.html']) assert.doesNotMatch(le(f), /limpa-gravacoes|gravacao-local|dg-gravacoes/, f);
});

test('sem travessão nos textos novos da tela', () => {
  for (const n of ['gravacao-puro.js', 'trava.js', 'conversa.js']) assert.doesNotMatch(le(n), /[—–]/, n);
});

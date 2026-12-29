'use strict';
/* Gravação e cadeado: destravar recarrega a página, menos quando um áudio que só está na memória se perderia. Aí o
   trava.js reconfere estado, página e conta antes de descobrir a tela. O trava.js roda inteiro num vm com DOM falso e o
   conversa.js entra por trechos reais, também num vm. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PUBLICO = path.join(__dirname, '..', 'public');
const le = (n) => fs.readFileSync(path.join(PUBLICO, n), 'utf8');
const TRAVA = le('trava.js');
const CONVERSA = le('conversa.js');
const PURO = require('../public/conversa-puro');
const T = require('../public/trava');

const EU = { ok: true, papel: 'dono', usuario: 'ana', agente: 'ana' };
const ESTADO = { ok: true, ativo: true, travado: false, resta_s: 600, trava_min: 10 };
const assenta = async () => { for (let i = 0; i < 25; i++) await new Promise((r) => setImmediate(r)); };

const resposta = (status, corpo, extra) => ({
  status, ok: status >= 200 && status < 300, type: 'basic',
  json: () => (corpo === undefined ? Promise.reject(new SyntaxError('JSON ilegível')) : Promise.resolve(corpo)),
  clone() { return this; }, ...extra,
});
const rota = (status, corpo, extra) => () => Promise.resolve(resposta(status, corpo, extra));
const caiu = () => Promise.reject(new TypeError('Failed to fetch'));
const pendura = () => new Promise(() => {});
function adiada(valor) {
  let solta;
  const p = new Promise((r) => { solta = () => r(valor); });
  return { rota: () => p, solta };
}

function elemento(id) {
  const filhos = {};
  const e = {
    id, textContent: '', hidden: false, disabled: false, innerHTML: '', style: {}, handlers: {},
    classList: { add() {}, remove() {} }, setAttribute() {}, appendChild() {}, blur() {},
    addEventListener(t, f) { e.handlers[t] = f; },
    querySelector: (sel) => filhos[sel] || (filhos[sel] = elemento(sel)),
  };
  return e;
}

/* Carrega o trava.js inteiro numa página falsa. `rotas` troca respostas já no carregamento. */
async function monta({ audio = true, rotas = {}, quadros = [] } = {}) {
  const corpo = [];
  const classes = new Set();
  const timers = [];
  const eventos = [];
  const ouvintesDoc = {};
  const n = { reload: 0, replace: 0, pedidos: [], passkey: 0 };
  const servidor = {
    '/api/v1/cadeado/estado': rota(200, ESTADO),
    '/api/v1/cadeado/uso': rota(200, { ok: true, resta_s: 600, trava_min: 10 }),
    '/api/v1/cadeado/verificar/opcoes': rota(200, { ok: true, publicKey: { challenge: 'AQ', rpId: 'x.com', timeout: 1, allowCredentials: [] } }),
    '/api/v1/cadeado/verificar': rota(200, { ok: true }),
    '/api/v1/eu': rota(200, EU),
    '/a/ana': rota(200, undefined),
    ...rotas,
  };
  const document = {
    readyState: 'complete', visibilityState: 'visible', activeElement: null,
    documentElement: { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) }, appendChild() {} },
    head: { appendChild() {} },
    body: { appendChild: (e) => corpo.push(e), hasAttribute: () => false },
    createElement: () => elemento('novo'),
    addEventListener: (t, f) => { ouvintesDoc[t] = f; },
    querySelectorAll: () => [],
  };
  const bytes = () => new Uint8Array([1]).buffer;
  const janela = {
    document, console: { warn() {}, log() {} }, URLSearchParams, Promise, Date, TypeError, Event, AbortController,
    atob, btoa, Uint8Array, frames: quadros,
    navigator: {
      userAgent: 'Mozilla/5.0 (iPhone)', maxTouchPoints: 5,
      credentials: { get: async () => { n.passkey += 1; return { id: 'a', rawId: bytes(), type: 'public-key', response: { clientDataJSON: bytes(), authenticatorData: bytes(), signature: bytes() } }; } },
    },
    PublicKeyCredential: function () {},
    location: { search: '', pathname: '/a/ana', host: 'x.com', reload() { n.reload += 1; }, replace() { n.replace += 1; } },
    addEventListener() {},
    dispatchEvent: (ev) => { eventos.push(ev.type); return true; },
    setInterval: () => 1, clearInterval() {},
    setTimeout: (fn, ms) => { timers.push({ fn, ms, vivo: true }); return timers.length; },
    clearTimeout: (i) => { if (timers[i - 1]) timers[i - 1].vivo = false; },
    fetch: (url, init) => {
      n.pedidos.push(url);
      assert.ok(servidor[url], 'pedido inesperado: ' + url);
      const sinal = init && init.signal;
      return new Promise((resolve, reject) => {
        if (sinal) sinal.addEventListener('abort', () => { const e = new Error('abortado'); e.name = 'AbortError'; reject(e); });
        servidor[url]().then(resolve, reject);
      });
    },
  };
  janela.window = janela; janela.self = janela; janela.top = janela;
  if (audio !== null) janela.DGConversaFalaAPerder = () => audio;
  vm.createContext(janela);
  vm.runInContext(TRAVA, janela, { filename: 'trava.js' });
  await assenta();

  const p = {
    janela, servidor, n, eventos, classes, document,
    get tela() { return corpo[0]; },
    get botao() { return p.tela.querySelector('#dgclawTravaBtn'); },
    get msg() { return p.tela.querySelector('#dgclawTravaMsg').textContent; },
    coberta: () => !p.tela.hidden && classes.has('dgclaw-travado'),
    trava: async () => { janela.DGTrava.mostra('travou'); await assenta(); },
    toca: async () => { p.botao.handlers.click(); await assenta(); },
    estouraPrazo: async () => {
      for (const t of timers.filter((x) => x.vivo && x.ms === 15000)) { t.vivo = false; t.fn(); }
      await assenta();
    },
    // a pergunta inicial da conta falhou: solta as esperas de 2 s entre as tentativas
    novasTentativas: async () => {
      for (let i = 0; i < 3; i++) {
        for (const t of timers.filter((x) => x.vivo && x.ms === 2000)) { t.vivo = false; t.fn(); }
        await assenta();
      }
    },
    pediuPagina: () => n.pedidos.filter((u) => u === '/a/ana').length,
    destravou: () => eventos.filter((x) => x === 'dgclaw-destravou').length,
  };
  return p;
}

function continuaCoberta(p, botao = 'Destravar com Face ID') {
  assert.equal(p.coberta(), true, 'a tela continua coberta');
  assert.equal(p.n.reload, 0, 'sem recarga sozinha');
  assert.equal(p.destravou(), 0);
  assert.equal(p.botao.disabled, false, 'o botão fica livre');
  assert.equal(p.botao.textContent, botao);
}

/* ── a) sem áudio ───────────────────────────────────────────────────────── */
test('sem áudio: destravar recarrega uma vez, não reconfere a página e não descobre antes', async () => {
  const p = await monta({ audio: false });
  await p.trava();
  const eu = p.n.pedidos.filter((u) => u === '/api/v1/eu').length;
  await p.toca();
  assert.equal(p.n.reload, 1);
  assert.equal(p.pediuPagina(), 0);
  assert.equal(p.n.pedidos.filter((u) => u === '/api/v1/eu').length, eu);
  assert.equal(p.coberta(), true, 'a cobertura só some com a página nova');
  assert.equal(p.destravou(), 0);
});

/* ── b) com áudio ───────────────────────────────────────────────────────── */
test('com áudio: não recarrega e só descobre depois de estado, página e /eu responderem', async () => {
  const p = await monta();
  await p.trava();
  const estado = adiada(resposta(200, ESTADO));
  const pagina = adiada(resposta(200, undefined));
  const eu = adiada(resposta(200, EU));
  Object.assign(p.servidor, { '/api/v1/cadeado/estado': estado.rota, '/a/ana': pagina.rota, '/api/v1/eu': eu.rota });
  await p.toca();
  for (const passo of [estado, pagina, eu]) {
    assert.equal(p.tela.hidden, false, 'ainda falta resposta');
    assert.equal(p.botao.textContent, 'Conferindo o acesso...');
    assert.equal(p.destravou(), 0);
    passo.solta();
    await assenta();
  }
  assert.equal(p.tela.hidden, true);
  assert.equal(p.classes.has('dgclaw-travado'), false);
  assert.equal(p.destravou(), 1);
  assert.equal(p.n.reload, 0);
});

/* ── c) falha passageira: coberta, botão livre ──────────────────────────── */
const PASSAGEIRAS = {
  '/estado 200 com JSON ilegível': { '/api/v1/cadeado/estado': rota(200, undefined) },
  '/estado sem o campo travado': { '/api/v1/cadeado/estado': rota(200, { ok: true }) },
  '/estado com travado true': { '/api/v1/cadeado/estado': rota(200, { ...ESTADO, travado: true }) },
  '/estado 500': { '/api/v1/cadeado/estado': rota(500, {}) },
  'rede caída': { '/api/v1/cadeado/estado': caiu },
  'página 500': { '/a/ana': rota(500, undefined) },
  '/eu ilegível': { '/api/v1/eu': rota(200, undefined) },
};
for (const [nome, rotas] of Object.entries(PASSAGEIRAS)) {
  test('com áudio, ' + nome + ': continua coberta, sem recarga, e o botão fica livre', async () => {
    const p = await monta();
    await p.trava();
    Object.assign(p.servidor, rotas);
    await p.toca();
    continuaCoberta(p);
    assert.match(p.msg, /O áudio continua nesta tela/);
  });
}

test('com áudio, prazo estourado: continua coberta, avisa a demora e o botão fica livre', async () => {
  const p = await monta();
  await p.trava();
  p.servidor['/api/v1/cadeado/estado'] = pendura;
  await p.toca();
  assert.equal(p.botao.disabled, true);
  await p.estouraPrazo();
  continuaCoberta(p);
  assert.match(p.msg, /demorou a responder/);
});

/* ── d) sem acesso: só o toque recarrega ────────────────────────────────── */
async function semAcesso(p) {
  await p.trava();
  await p.toca();
  continuaCoberta(p, 'Recarregar e perder o áudio');
  assert.match(p.msg, /^Não consegui confirmar que a conta que está entrada agora é a mesma/);
  const passkeys = p.n.passkey;
  await p.toca();
  assert.equal(p.n.reload, 1, 'o toque recarrega');
  assert.equal(p.n.passkey, passkeys, 'sem pedir o Face ID de novo');
}
const SEM_ACESSO = {
  'página redirecionada': { '/a/ana': rota(0, undefined, { type: 'opaqueredirect' }) },
  'página 401': { '/a/ana': rota(401, undefined) },
  'página 403': { '/a/ana': rota(403, undefined) },
  'página 404': { '/a/ana': rota(404, undefined) },
  '/eu 401': { '/api/v1/eu': rota(401, {}) },
  '/estado 401': { '/api/v1/cadeado/estado': rota(401, {}) },
  'outra conta': { '/api/v1/eu': rota(200, { ...EU, usuario: 'bia' }) },
  'outro papel': { '/api/v1/eu': rota(200, { ...EU, papel: 'colaborador' }) },
};
for (const [nome, rotas] of Object.entries(SEM_ACESSO)) {
  test('com áudio, ' + nome + ': continua coberta e só o toque em "Recarregar" recarrega', async () => {
    const p = await monta();
    Object.assign(p.servidor, rotas);
    await semAcesso(p);
  });
}

test('pergunta inicial da conta: uma falha passageira é repetida e o áudio não se perde depois', async () => {
  let vez = 0;
  const p = await monta({ rotas: { '/api/v1/eu': () => (++vez === 1 ? caiu() : Promise.resolve(resposta(200, EU))) } });
  await p.novasTentativas();
  assert.equal(vez, 2, 'para de perguntar assim que sabe');
  await p.trava(); await p.toca();
  assert.equal(p.coberta(), false);
  assert.equal(p.n.reload, 0);
});

test('com áudio e conta inicial desconhecida: não descobre a tela sem recarregar', async () => {
  const p = await monta({ rotas: { '/api/v1/eu': rota(500, {}) } });
  await p.novasTentativas();
  p.servidor['/api/v1/eu'] = rota(200, EU);
  await semAcesso(p);
});

test('pergunta inicial da conta pendurada: estoura o prazo e a tela não fica presa em "Conferindo o acesso..."', async () => {
  let vez = 0;
  const p = await monta({ rotas: { '/api/v1/eu': () => (++vez <= 3 ? pendura() : Promise.resolve(resposta(200, EU))) } });
  for (let i = 0; i < 2; i++) { await p.estouraPrazo(); await p.novasTentativas(); }
  await p.trava();
  await p.toca();
  assert.equal(p.botao.textContent, 'Conferindo o acesso...');
  await p.estouraPrazo();
  continuaCoberta(p, 'Recarregar e perder o áudio');
});

test('Face ID recusado porque a conta mudou em outra aba: continua coberta e o botão termina livre com "Recarregar"', async () => {
  const p = await monta();
  await p.trava();
  Object.assign(p.servidor, {
    '/api/v1/cadeado/verificar': rota(403, { ok: false, erro: 'passkey de outra conta' }),
    '/api/v1/cadeado/verificar/opcoes': rota(404, { ok: false, motivo: 'sem_passkey' }),
    '/api/v1/eu': rota(200, { ...EU, usuario: 'bia' }),
  });
  await p.toca();
  continuaCoberta(p, 'Recarregar e perder o áudio');
  assert.match(p.msg, /^Não consegui confirmar que a conta/);
  await p.toca();
  assert.equal(p.n.reload, 1);
});

test('cancelamento comum do Face ID com a sessão ainda travada: coberta, mensagem preservada e sem recarga', async () => {
  const p = await monta();
  await p.trava();
  p.servidor['/api/v1/cadeado/estado'] = rota(200, { ...ESTADO, travado: true });
  p.janela.navigator.credentials.get = async () => { const e = new Error('cancelado'); e.name = 'NotAllowedError'; throw e; };
  const antes = p.n.pedidos.filter((u) => u === '/api/v1/cadeado/estado').length;
  await p.toca();
  assert.equal(p.n.pedidos.filter((u) => u === '/api/v1/cadeado/estado').length, antes + 1, 'reconferiu o estado');
  continuaCoberta(p);
  assert.match(p.msg, /foi cancelado/);
  assert.equal(p.pediuPagina(), 0);
});

/* ── e) duas vezes seguidas ─────────────────────────────────────────────── */
test('duas travas e destravas na mesma página funcionam', async () => {
  const p = await monta();
  for (let ciclo = 1; ciclo <= 2; ciclo++) {
    await p.trava();
    assert.equal(p.coberta(), true);
    assert.equal(p.botao.disabled, false, `ciclo ${ciclo}: botão livre`);
    await p.toca();
    assert.equal(p.n.passkey, ciclo, `ciclo ${ciclo}: o toque chegou ao Face ID`);
    assert.equal(p.tela.hidden, true, `ciclo ${ciclo}: descobriu`);
    assert.equal(p.destravou(), ciclo);
  }
  assert.equal(p.n.reload, 0);
});

/* ── f) confere() com a tela coberta ────────────────────────────────────── */
test('confere() coberta: resposta ilegível não descobre a tela', async () => {
  for (const corpo of [undefined, { ok: true }]) {
    const p = await monta({ audio: false });
    await p.trava();
    p.servidor['/api/v1/cadeado/estado'] = rota(200, corpo);
    await p.janela.DGTrava.confere();
    await assenta();
    assert.equal(p.coberta(), true);
    assert.match(p.msg, /ilegível/);
  }
});

test('confere() coberta, destravada em outra aba, com áudio: passa pela reconferência', async () => {
  const p = await monta();
  await p.trava();
  await p.janela.DGTrava.confere();
  await assenta();
  assert.equal(p.pediuPagina(), 1);
  assert.equal(p.tela.hidden, true);
  assert.equal(p.destravou(), 1);

  const q = await monta();
  await q.trava();
  q.servidor['/api/v1/eu'] = rota(200, { ...EU, usuario: 'bia' });
  await q.janela.DGTrava.confere();
  await assenta();
  continuaCoberta(q, 'Recarregar e perder o áudio');
});

test('confere() coberta, sem áudio: descobre como antes, sem pedir a página', async () => {
  const p = await monta({ audio: false });
  await p.trava();
  await p.janela.DGTrava.confere();
  await assenta();
  assert.equal(p.tela.hidden, true);
  assert.equal(p.pediuPagina(), 0);
  assert.equal(p.n.reload, 0);
});

/* ── g) quadros ─────────────────────────────────────────────────────────── */
test('quadro filho com áudio: o topo não recarrega e chama o confere do filho depois de liberar', async () => {
  const chamadas = [];
  let p = null;
  const filho = { document: {}, DGConversaFalaAPerder: () => true, DGTrava: { confere: () => chamadas.push(p.tela.hidden) } };
  p = await monta({ audio: null, quadros: [filho] });
  await p.trava();
  const pagina = adiada(resposta(200, undefined));
  p.servidor['/a/ana'] = pagina.rota;
  await p.toca();
  assert.deepEqual(chamadas, [], 'o filho não é chamado antes da confirmação');
  pagina.solta();
  await assenta();
  assert.deepEqual(chamadas, [true]);
  assert.equal(p.n.reload, 0);
});

test('quadro de outra origem que lança exceção é ignorado', async () => {
  const deFora = {};
  Object.defineProperty(deFora, 'document', { get() { throw new Error('SecurityError'); } });
  Object.defineProperty(deFora, 'DGConversaFalaAPerder', { get() { throw new Error('SecurityError'); } });
  const p = await monta({ audio: null, quadros: [deFora] });
  await p.trava();
  await p.toca();
  assert.equal(p.n.reload, 1);
});

/* ── h) partes puras ────────────────────────────────────────────────────── */
test('chaveDaConta: só com resposta legível, separando papel, usuário e agente', () => {
  for (const d of [null, undefined, {}, { ok: false, usuario: 'ana' }, { ok: true }, { usuario: 'ana' }]) assert.equal(T.chaveDaConta(d), null);
  const base = T.chaveDaConta(EU);
  assert.equal(base, T.chaveDaConta({ ...EU, extra: 1 }));
  for (const d of [{ ...EU, usuario: 'bia' }, { ...EU, papel: 'colaborador' }, { ...EU, agente: 'bia' }]) assert.notEqual(T.chaveDaConta(d), base);
});

test('avaliaAcesso: tabela de casos', () => {
  const quem = T.chaveDaConta(EU);
  const eu = (status, d) => ({ status, ok: status < 400, d });
  const casos = [
    [200, 'basic', eu(200, EU), quem, ''],
    [0, 'opaqueredirect', eu(200, EU), quem, 'sem-acesso'],
    [401, 'basic', eu(200, EU), quem, 'sem-acesso'],
    [403, 'basic', eu(200, EU), quem, 'sem-acesso'],
    [404, 'basic', eu(200, EU), quem, 'sem-acesso'],
    [200, 'basic', eu(401, {}), quem, 'sem-acesso'],
    [200, 'basic', eu(403, {}), quem, 'sem-acesso'],
    [500, 'basic', eu(200, EU), quem, 'falhou'],
    [423, 'basic', eu(200, EU), quem, 'falhou'],
    [200, 'basic', eu(500, {}), quem, 'falhou'],
    [200, 'basic', eu(200, {}), quem, 'falhou'],
    [200, 'basic', eu(200, { ...EU, usuario: 'bia' }), quem, 'sem-acesso'],
    [200, 'basic', eu(200, EU), null, 'sem-acesso'],
  ];
  for (const [status, type, e, quemAbriu, esperado] of casos) {
    assert.equal(T.avaliaAcesso({ pagina: { status, type }, eu: e, quemAbriu }), esperado, `página ${status} ${type}, /eu ${e.status}, abriu ${quemAbriu}`);
  }
});

/* ── i) conversa.js: o que é áudio a perder ─────────────────────────────── */
const entre = (a, b) => {
  const i = CONVERSA.indexOf(a);
  const j = CONVERSA.indexOf(b, i);
  assert.ok(i >= 0 && j > i, `trecho não encontrado: ${a}`);
  return CONVERSA.slice(i, j);
};
function conversaParada() {
  const ctx = {
    PURO, window: {}, gravando: false, gravacao: null, transcrevendo: false, audiosParados: [], vozNoCampo: false,
    entrada: { value: '' }, pendentes: [], anexos: [], telaOciosa: () => true,
  };
  vm.createContext(ctx);
  vm.runInContext(entre('function falaAPerder', 'window.DGConversaFalaAPerder') + entre('function podeRecarregar', 'function tentaRecarregar'), ctx);
  return ctx;
}

test('falaAPerder: gravando, gravação, transcrição, áudio parado, texto de voz e envio de voz não entregue', () => {
  const casos = {
    gravando: { gravando: true },
    'com gravação aberta': { gravacao: {} },
    transcrevendo: { transcrevendo: true },
    'áudio parado': { audiosParados: [{}] },
    'texto de voz no campo': { entrada: { value: 'oi' }, vozNoCampo: true },
    'texto marcado como áudio no campo': { entrada: { value: PURO.MARCA_AUDIO + 'oi' } },
  };
  for (const estado of ['enviando', 'fila', 'falhou']) casos['voz ' + estado] = { pendentes: [{ estado, texto: PURO.textoDaFala('oi', true) }] };
  for (const [nome, muda] of Object.entries(casos)) {
    const ctx = Object.assign(conversaParada(), muda);
    assert.equal(ctx.falaAPerder(), true, nome);
    assert.equal(ctx.podeRecarregar(), false, nome);
  }
});

test('falaAPerder: falso com tudo vazio, texto digitado sem voz ou envio de voz já entregue', () => {
  const casos = {
    vazio: {},
    'voz no campo já apagada': { entrada: { value: '  ' }, vozNoCampo: true },
    'texto digitado': { entrada: { value: 'oi' } },
    'voz enviada': { pendentes: [{ estado: 'enviada', texto: PURO.textoDaFala('oi', true) }] },
    'envio de texto que falhou': { pendentes: [{ estado: 'falhou', texto: 'oi' }] },
  };
  for (const [nome, muda] of Object.entries(casos)) assert.equal(Object.assign(conversaParada(), muda).falaAPerder(), false, nome);
  assert.equal(conversaParada().podeRecarregar(), true);
});

/* ── j) conversa.js: transcrição que falha ──────────────────────────────── */
function no(tag) {
  const e = {
    tag, id: '', className: '', textContent: '', children: [], pai: null, style: {}, classes: new Set(),
    appendChild(f) { f.pai = e; e.children.push(f); },
    remove() { if (e.pai) e.pai.children = e.pai.children.filter((x) => x !== e); },
    querySelector(sel) {
      for (const f of e.children) {
        if (sel[0] === '.' ? f.className === sel.slice(1) : f.id === sel.slice(1)) return f;
        const fundo = f.querySelector(sel);
        if (fundo) return fundo;
      }
      return null;
    },
  };
  e.classList = {
    add: (c) => e.classes.add(c), remove: (c) => e.classes.delete(c),
    toggle: (c, v) => (v ? e.classes.add(c) : e.classes.delete(c)),
  };
  return e;
}
function faixaNo() {
  const f = no('div');
  const txt = no('span'); txt.className = 'txt';
  f.appendChild(txt);
  return f;
}
function conversaDeAudio() {
  const fErro = faixaNo();
  const faixaAudio = faixaNo();
  const c = { blobs: [], falhas: [], confirma: true, perguntas: 0, enviados: [] };
  const ctx = {
    fErro, $: (id) => { assert.equal(id, 'faixaAudio'); return faixaAudio; }, document: { createElement: no },
    window: { confirm: () => { c.perguntas += 1; return c.confirma; } },
    transcrevendo: false, gravando: false, audiosParados: [], vozNoCampo: false, PURO,
    entrada: { value: '', focus() {}, setSelectionRange() {} },
    micTxt: no('span'), btnMic: no('button'),
    respiroDasFaixas() {}, setEstado() {}, pintaMic() {}, estadoOcioso() {}, telaOciosa: () => true, ajustaCampo() {},
    enviarTexto: async (t) => { c.enviados.push(t); },
    transcreveAudio: async (item) => {
      c.blobs.push(item.blob);
      const erro = c.falhas.shift();
      if (erro) throw new Error(erro);
      return 'texto falado';
    },
  };
  vm.createContext(ctx);
  vm.runInContext(entre('function faixa(el, txt)', '/* As faixas flutuam') +
    entre('const mostraErro', '\n') + '\nthis.mostraErro = mostraErro;\n' +
    entre('async function transcreveEEntrega', '/* ── Mandar e esperar'), ctx);
  Object.assign(c, {
    ctx, fErro, faixaAudio,
    botao: (id) => faixaAudio.querySelector('#' + id),
    texto: () => faixaAudio.querySelector('.txt').textContent,
    clica: async (id) => { faixaAudio.querySelector('#' + id).onclick({ stopPropagation() {} }); await assenta(); },
  });
  return c;
}
const fala = (nome) => ({ blob: { nome }, clienteId: nome, manda: false });

test('transcrição que falha guarda o mesmo item e mostra a faixa com os dois botões, que outro erro não apaga', async () => {
  const c = conversaDeAudio();
  const item = fala('a');
  c.falhas.push('sem rede');
  await c.ctx.transcreveEEntrega(item);
  assert.equal(c.ctx.audiosParados.length, 1);
  assert.equal(c.ctx.audiosParados[0], item);
  assert.equal(c.faixaAudio.classes.has('aparece'), true);
  assert.match(c.texto(), /sem rede/);
  assert.ok(c.botao('audioTentar') && c.botao('audioDescartar'));
  c.ctx.mostraErro('outro aviso');
  c.ctx.mostraErro('');
  assert.equal(c.faixaAudio.classes.has('aparece'), true);
  assert.ok(c.botao('audioTentar') && c.botao('audioDescartar'));
});

test('tentar de novo usa o mesmo blob e limpa tudo quando dá certo', async () => {
  const c = conversaDeAudio();
  const item = fala('a');
  c.falhas.push('sem rede', 'sem rede de novo');
  await c.ctx.transcreveEEntrega(item);
  await c.clica('audioTentar');
  assert.equal(c.ctx.audiosParados.length, 1, 'não duplica o item');
  await c.clica('audioTentar');
  assert.equal(c.blobs.length, 3);
  assert.ok(c.blobs.every((b) => b === item.blob));
  assert.equal(c.ctx.audiosParados.length, 0);
  assert.equal(c.faixaAudio.classes.has('aparece'), false);
  assert.equal(c.botao('audioTentar'), null);
  assert.equal(c.ctx.entrada.value, 'texto falado');
});

test('descartar pede confirmação e só apaga com o sim', async () => {
  const c = conversaDeAudio();
  c.falhas.push('sem rede');
  await c.ctx.transcreveEEntrega(fala('a'));
  c.confirma = false;
  await c.clica('audioDescartar');
  assert.equal(c.perguntas, 1);
  assert.equal(c.ctx.audiosParados.length, 1);
  c.confirma = true;
  await c.clica('audioDescartar');
  assert.equal(c.perguntas, 2);
  assert.equal(c.ctx.audiosParados.length, 0);
  assert.equal(c.faixaAudio.classes.has('aparece'), false);
});

test('dois áudios parados não se sobrescrevem', async () => {
  const c = conversaDeAudio();
  const a = fala('a'); const b = fala('b');
  c.falhas.push('falha do primeiro', 'falha do segundo');
  await c.ctx.transcreveEEntrega(a);
  await c.ctx.transcreveEEntrega(b);
  assert.equal(c.ctx.audiosParados.length, 2);
  assert.match(c.texto(), /falha do primeiro.*faltam mais 1/);
  await c.clica('audioTentar');
  assert.equal(c.blobs.at(-1), a.blob);
  assert.equal(c.ctx.audiosParados.length, 1);
  assert.equal(c.ctx.audiosParados[0], b);
  assert.match(c.texto(), /falha do segundo/);
});

/* ── k) nada fora da memória ────────────────────────────────────────────── */
test('o áudio não vai para IndexedDB nem localStorage, e o desenho antigo não voltou', () => {
  for (const n of ['conversa.js', 'trava.js', 'conversa-puro.js']) assert.doesNotMatch(le(n), /indexedDB/i, n);
  const guardados = CONVERSA.split('\n').filter((l) => /localStorage(\.setItem\(|\[)/.test(l)).map((l) => l.match(/setItem\((\w+)/)?.[1]);
  assert.deepEqual(guardados.sort(), ['CHAVE_CACHE', 'CHAVE_DESCANSO'], 'escrita nova no localStorage: confira que não é áudio');
  assert.doesNotMatch(TRAVA, /localStorage|sessionStorage/);
  for (const n of fs.readdirSync(PUBLICO).filter((x) => /\.(js|html)$/.test(x))) {
    assert.doesNotMatch(le(n), /DGConversaOcupada|gravacao-puro/, n);
  }
  assert.equal(fs.existsSync(path.join(PUBLICO, 'gravacao-puro.js')), false);
});

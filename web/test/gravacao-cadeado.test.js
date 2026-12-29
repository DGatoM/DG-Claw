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

const EU = { ok: true, papel: 'dono', usuario: 'ana', agente: 'ana', conta: 'hash-da-conta-1' };
const OUTRA = { ...EU, usuario: 'bia', conta: 'hash-da-conta-2' };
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
async function monta({ audio = true, rotas = {}, quadros = [], readyState = 'complete', mesmoAgente } = {}) {
  const relogio = { agora: 1_000_000 };
  class DataFalsa extends Date { static now() { return relogio.agora; } }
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
    readyState, visibilityState: 'visible', activeElement: null,
    documentElement: { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) }, appendChild() {} },
    head: { appendChild() {} },
    body: { appendChild: (e) => corpo.push(e), hasAttribute: () => false },
    createElement: () => elemento('novo'),
    addEventListener: (t, f) => { ouvintesDoc[t] = f; },
    querySelectorAll: () => [],
  };
  const bytes = () => new Uint8Array([1]).buffer;
  const janela = {
    document, console: { warn() {}, log() {} }, URLSearchParams, Promise, Date: DataFalsa, TypeError, Event, AbortController,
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
  if (mesmoAgente) janela.DGConversaMesmoAgente = mesmoAgente;
  vm.createContext(janela);
  vm.runInContext(TRAVA, janela, { filename: 'trava.js' });
  await assenta();

  const p = {
    janela, servidor, n, eventos, classes, document, relogio, ouvintesDoc,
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
    prazos: () => timers.filter((x) => x.vivo).map((x) => x.ms),
    pediu: (url) => n.pedidos.filter((u) => u === url).length,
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
  '/eu sem `conta` depois da abertura': { '/api/v1/eu': rota(200, { ...EU, conta: null }) },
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
  'outra conta': { '/api/v1/eu': rota(200, OUTRA) },
  'mesmo usuário, papel e agente mas outra `conta`': { '/api/v1/eu': rota(200, { ...EU, conta: 'hash-da-conta-2' }) },
};
for (const [nome, rotas] of Object.entries(SEM_ACESSO)) {
  test('com áudio, ' + nome + ': continua coberta e só o toque em "Recarregar" recarrega', async () => {
    const p = await monta();
    Object.assign(p.servidor, rotas);
    await semAcesso(p);
  });
}

test('com áudio, `conta` ausente na abertura: segue coberta mesmo que venha depois', async () => {
  const p = await monta({ rotas: { '/api/v1/eu': rota(200, { ...EU, conta: undefined }) } });
  p.servidor['/api/v1/eu'] = rota(200, EU);
  await semAcesso(p);
});

/* ── mesmo agente ───────────────────────────────────────────────────────── */
test('com áudio, agente trocado no mesmo endereço: segue coberta com "Recarregar e perder o áudio"', async () => {
  const prazos = [];
  await semAcesso(await monta({ mesmoAgente: async (ms) => { prazos.push(ms); return false; } }));
  assert.deepEqual(prazos, [15000]);
});

test('com áudio, mesmo agente: descobre', async () => {
  const p = await monta({ mesmoAgente: async () => true });
  await p.trava(); await p.toca();
  assert.equal(p.tela.hidden, true);
});

test('com áudio, a conferência do agente rejeita: falha passageira, segue coberta e o botão tenta de novo', async () => {
  let vez = 0;
  const p = await monta({ mesmoAgente: async () => { if (++vez === 1) throw new Error('sem rede'); return true; } });
  await p.trava(); await p.toca();
  continuaCoberta(p);
  assert.match(p.msg, /sem rede/);
  await p.toca();
  assert.equal(p.tela.hidden, true);
  assert.equal(p.n.reload, 0);
});

function mesmoAgente(instanciaNaAbertura, responde) {
  const ctx = {
    window: {}, AGENTE: { id: 'ana', instancia: instanciaNaAbertura }, API: '/api/v1/agents/ana', AQUI: '/a/ana',
    AbortController, setTimeout, clearTimeout, irParaLogin() {}, fetch: responde,
  };
  vm.createContext(ctx);
  vm.runInContext(entre('async function api(url, opt)', '/* ── Thread') + entre('window.DGConversaMesmoAgente = ', '\n};\n') + '\n};\n', ctx);
  return ctx.window.DGConversaMesmoAgente(15000);
}
test('DGConversaMesmoAgente: só a mesma instancia é true; diferente, ausente e 404 são false; rede caída rejeita', async () => {
  const agente = (instancia) => rota(200, { ok: true, agente: { id: 'ana', instancia } });
  assert.equal(await mesmoAgente('h1', agente('h1')), true);
  assert.equal(await mesmoAgente('h1', agente('h2')), false);
  assert.equal(await mesmoAgente('h1', agente(null)), false);
  assert.equal(await mesmoAgente(null, agente(null)), false);
  assert.equal(await mesmoAgente(undefined, agente('h1')), false);
  assert.equal(await mesmoAgente('h1', rota(200, { ok: true })), false);
  assert.equal(await mesmoAgente('h1', rota(404, { ok: false })), false);
  assert.equal(await mesmoAgente('h1', rota(403, { ok: false })), false);
  await assert.rejects(mesmoAgente('h1', caiu), /sem rede|não respondeu/);
  await assert.rejects(mesmoAgente('h1', rota(500, { ok: false })));
});

test('a pergunta inicial da conta é uma só e sai assim que o trava.js carrega, antes de DOMContentLoaded', async () => {
  const p = await monta({ readyState: 'loading' });
  assert.equal(p.pediu('/api/v1/eu'), 1);
  assert.equal(p.pediu('/api/v1/cadeado/estado'), 0, 'o resto ainda espera o DOM');
  p.ouvintesDoc.DOMContentLoaded();
  await assenta();
  assert.equal(p.pediu('/api/v1/eu'), 1);
});

test('pergunta inicial da conta falhou e depois outra conta entra: não repete e o áudio não é descoberto', async () => {
  let vez = 0;
  const p = await monta({ rotas: { '/api/v1/eu': () => (++vez === 1 ? caiu() : Promise.resolve(resposta(200, OUTRA))) } });
  assert.equal(p.prazos().includes(2000), false, 'nenhuma nova tentativa agendada');
  assert.equal(vez, 1);
  await semAcesso(p);
  assert.equal(vez, 2, 'só a reconferência perguntou de novo');
});

test('com áudio e conta inicial desconhecida: não descobre a tela sem recarregar, mesmo sendo a mesma conta', async () => {
  const p = await monta({ rotas: { '/api/v1/eu': rota(500, {}) } });
  p.servidor['/api/v1/eu'] = rota(200, EU);
  await semAcesso(p);
});

test('pergunta inicial da conta pendurada: estoura o prazo e a tela não fica presa em "Conferindo o acesso..."', async () => {
  let vez = 0;
  const p = await monta({ rotas: { '/api/v1/eu': () => (++vez === 1 ? pendura() : Promise.resolve(resposta(200, EU))) } });
  await p.trava();
  await p.toca();
  assert.equal(p.botao.textContent, 'Conferindo o acesso...');
  await p.estouraPrazo();
  continuaCoberta(p, 'Recarregar e perder o áudio');
});

/* ── reconferência atrasada ─────────────────────────────────────────────── */
const CURTO = { ...ESTADO, resta_s: 2 };
/* A rota responde, mas o relógio anda `segundos` antes, nas primeiras `vezes` chamadas. */
function demorada(p, corpo, segundos, vezes = Infinity) {
  let feitas = 0;
  return () => { if (++feitas <= vezes) p.relogio.agora += segundos * 1000; return Promise.resolve(resposta(200, corpo)); };
}
for (const [nome, url, corpo] of [['a página', '/a/ana', undefined], ['o /eu', '/api/v1/eu', EU]]) {
  test(`reconferência: ${nome} responde com o prazo já vencido, pergunta até 3 vezes e segue coberta`, async () => {
    const p = await monta();
    await p.trava();
    Object.assign(p.servidor, { '/api/v1/cadeado/estado': rota(200, CURTO), [url]: demorada(p, corpo, 3) });
    const antes = p.pediu('/api/v1/cadeado/estado');
    await p.toca();
    assert.equal(p.pediu('/api/v1/cadeado/estado') - antes, 3);
    continuaCoberta(p);
    assert.match(p.msg, /travou de novo durante a conferência/);
  });

  test(`reconferência: ${nome} atrasa só na primeira vez, pergunta de novo e então descobre`, async () => {
    const p = await monta();
    await p.trava();
    Object.assign(p.servidor, { '/api/v1/cadeado/estado': rota(200, CURTO), [url]: demorada(p, corpo, 3, 1) });
    const antes = p.pediu('/api/v1/cadeado/estado');
    await p.toca();
    assert.equal(p.pediu('/api/v1/cadeado/estado') - antes, 2);
    assert.equal(p.tela.hidden, true);
    assert.equal(p.destravou(), 1);
  });
}

test('reconferência: um novo mostra() durante a espera invalida a resposta em curso e faz perguntar de novo', async () => {
  const p = await monta();
  await p.trava();
  const primeira = adiada(resposta(200, undefined));
  const segunda = adiada(resposta(200, undefined));
  let vez = 0;
  p.servidor['/a/ana'] = () => (++vez === 1 ? primeira : segunda).rota();
  await p.toca();
  await p.trava();
  primeira.solta();
  await assenta();
  assert.equal(vez, 2, 'perguntou de novo');
  assert.equal(p.coberta(), true);
  assert.equal(p.destravou(), 0);
  segunda.solta();
  await assenta();
  assert.equal(p.tela.hidden, true);
  assert.equal(p.destravou(), 1);
});

test('reconferência: o prazo local depois de descobrir desconta o tempo que as respostas levaram', async () => {
  const p = await monta();
  await p.trava();
  Object.assign(p.servidor, { '/api/v1/cadeado/estado': rota(200, { ...ESTADO, resta_s: 60 }), '/a/ana': demorada(p, undefined, 40) });
  await p.toca();
  assert.equal(p.tela.hidden, true);
  assert.ok(p.prazos().includes(20050), 'relógio agendado para os 20 s que sobram, veio: ' + p.prazos());
  assert.equal(p.prazos().includes(60050), false);
});

test('Face ID recusado porque a conta mudou em outra aba: continua coberta e o botão termina livre com "Recarregar"', async () => {
  const p = await monta();
  await p.trava();
  Object.assign(p.servidor, {
    '/api/v1/cadeado/verificar': rota(403, { ok: false, erro: 'passkey de outra conta' }),
    '/api/v1/cadeado/verificar/opcoes': rota(404, { ok: false, motivo: 'sem_passkey' }),
    '/api/v1/eu': rota(200, OUTRA),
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
  q.servidor['/api/v1/eu'] = rota(200, OUTRA);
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
test('chaveDaConta: só o hash `conta` de uma resposta legível', () => {
  for (const d of [null, undefined, {}, { ok: false, conta: 'h' }, { ok: true }, { conta: 'h' }, { ...EU, conta: null }, { ...EU, conta: '' }, { ...EU, conta: 7 }]) {
    assert.equal(T.chaveDaConta(d), null);
  }
  assert.equal(T.chaveDaConta(EU), EU.conta);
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
    [200, 'basic', eu(200, OUTRA), quem, 'sem-acesso'],
    [200, 'basic', eu(200, { ...EU, conta: null }), quem, 'falhou'],
    [200, 'basic', eu(200, EU), null, 'sem-acesso'],
  ];
  for (const [status, type, e, quemAbriu, esperado] of casos) {
    assert.equal(T.avaliaAcesso({ pagina: { status, type }, eu: e, quemAbriu, mesmoAgente: true }), esperado, `página ${status} ${type}, /eu ${e.status}, abriu ${quemAbriu}`);
  }
  assert.equal(T.avaliaAcesso({ pagina: { status: 200, type: 'basic' }, eu: eu(200, EU), quemAbriu: quem, mesmoAgente: false }), 'sem-acesso');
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
function conversaDeAudio(extra = {}) {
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
    ...extra,
  };
  vm.createContext(ctx);
  vm.runInContext(entre('function faixa(el, txt)', '/* As faixas flutuam') +
    entre('const mostraErro', '\n') + '\nthis.mostraErro = mostraErro;\n' +
    entre('async function esperaDescobrir', 'window.DGConversaFalaAPerder') +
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

/* ── tela coberta: nada de voz sai ──────────────────────────────────────── */
function coberta() {
  const tela = { coberta: true, ouvintes: [] };
  const window = {
    DGTrava: { coberta: () => tela.coberta },
    addEventListener: (tipo, fn) => { assert.equal(tipo, 'dgclaw-destravou'); tela.ouvintes.push(fn); },
  };
  const c = conversaDeAudio({
    window, gravacao: null, micAbrindo: false, continua: false, pendentes: [],
    paraGravacao: async () => ({ size: 4096, nome: 'g' }), filaRetoma() {}, novoClienteId: () => 'c1',
  });
  vm.runInContext(entre('function falaAPerder', '/* Com a tela coberta') +
    entre('async function paraEEnvia', 'async function cancelaGravacao'), c.ctx);
  c.tela = tela;
  c.destrava = async () => { tela.coberta = false; tela.ouvintes.splice(0).forEach((fn) => fn()); await assenta(); };
  return c;
}

for (const direto of [false, true]) {
  const como = direto ? 'envio direto' : 'texto no campo';
  test(`gravação que para com a tela coberta só é transcrita depois do dgclaw-destravou (${como})`, async () => {
    const c = coberta();
    c.ctx.gravando = true;
    c.ctx.paraEEnvia(direto);
    await assenta();
    assert.equal(c.blobs.length, 0, 'nada em /transcribe');
    assert.equal(c.ctx.falaAPerder(), true);
    await c.destrava();
    assert.equal(c.blobs.length, 1);
    assert.equal(c.enviados.length, direto ? 1 : 0);
    assert.equal(c.ctx.entrada.value, direto ? '' : 'texto falado');
  });

  test(`transcrição que termina com a tela coberta segura a entrega até o dgclaw-destravou (${como})`, async () => {
    const c = coberta();
    c.tela.coberta = false;
    let solta;
    c.ctx.transcreveAudio = () => new Promise((r) => { solta = r; });
    c.ctx.transcreveEEntrega({ ...fala('a'), manda: direto });
    await assenta();
    c.tela.coberta = true;
    solta('texto falado');
    await assenta();
    assert.deepEqual(c.enviados, []);
    assert.equal(c.ctx.entrada.value, '');
    assert.equal(c.ctx.falaAPerder(), true);
    assert.equal(c.ctx.audiosParados.length, 1, 'o áudio continua guardado');
    await c.destrava();
    assert.equal(c.enviados.length, direto ? 1 : 0);
    assert.equal(c.ctx.entrada.value, direto ? '' : 'texto falado');
    assert.equal(c.ctx.audiosParados.length, 0);
  });
}

test('gravação parada com a tela coberta para sempre: nada sai', async () => {
  const c = coberta();
  c.ctx.gravando = true;
  c.ctx.paraEEnvia(true);
  for (let i = 0; i < 4; i++) await assenta();
  assert.equal(c.blobs.length, 0);
  assert.deepEqual(c.enviados, []);
  assert.equal(c.ctx.entrada.value, '');
  assert.equal(c.ctx.falaAPerder(), true);
});

/* ── texto de voz revisado no campo ─────────────────────────────────────── */
function envio({ erro = null, anexo = false, bloqueio = false } = {}) {
  const ctx = {
    PURO, gravando: false, gravacao: null, transcrevendo: false, audiosParados: [], vozNoCampo: true,
    entrada: { value: 'texto revisado', focus() {} }, pendentes: [],
    anexos: anexo ? [{ id: 'x', kind: 'image', nome: 'f.png', estado: 'pronto' }] : [],
    enviarQuandoSubir: false, gestoAnexosEm: 0, NA_TELA: false, API: '/api', lerRespostas: false, esperando: true,
    btnEnviar: {}, URL: { revokeObjectURL() {} },
    bloqueioDaTela: () => bloqueio, lcInterceptaLogin: () => false, leAbreAoRecusar() {}, atvAgoraMs: () => 0,
    ajustaCampo() {}, estadoOcioso() {}, telaOciosa: () => true, pintaAnexos() {}, render() {}, setEstado() {}, mostraErro() {},
    novoPendente: (texto) => ({ n: 1, texto, estado: 'enviando', cid: 'c' }),
    comecaTentativa: (pend) => { pend.tentativa = 1; return 1; },
    marcaFalhou: (pend) => { pend.estado = 'falhou'; },
    falhouTentativa: (pend) => { pend.estado = 'falhou'; },
    entregue: (pend) => { pend.estado = 'enviada'; return true; },
    esperaResposta: async () => {},
    api: async () => { if (erro) throw Object.assign(new Error('recusado'), { codigo: erro }); return {}; },
  };
  ctx.enviarComAnexos = (gesto) => ctx.despachaAnexos(gesto);
  vm.createContext(ctx);
  vm.runInContext(entre('function falaAPerder', '/* Com a tela coberta') +
    entre('function despachaAnexos', 'btnAnexo.onclick') +
    entre('async function enviarTexto', '/* Reenviar:') +
    entre('function soltaPrevias', "wrap.addEventListener('click'") +
    entre('function enviarDoCampo', 'btnEnviar.onclick'), ctx);
  return ctx;
}

for (const anexo of [false, true]) {
  const com = anexo ? 'com anexo' : 'sem anexo';
  test(`texto de voz revisado e enviado ${com}: falhou, segue a perder; entregue, não`, async () => {
    const falhou = envio({ anexo, erro: 'QUALQUER' });
    falhou.enviarDoCampo();
    await assenta();
    assert.equal(falhou.entrada.value, '');
    assert.equal(falhou.pendentes[0].estado, 'falhou');
    assert.equal(falhou.falaAPerder(), true);

    const foi = envio({ anexo });
    foi.enviarDoCampo();
    await assenta();
    assert.equal(foi.pendentes[0].estado, 'enviada');
    assert.equal(foi.falaAPerder(), false);
  });
}

for (const [nome, opcoes] of [['PERGUNTA_PENDENTE', { erro: 'PERGUNTA_PENDENTE' }], ['LOGIN_EXPIRADO', { erro: 'LOGIN_EXPIRADO' }], ['bloqueio da Tela', { bloqueio: true }]]) {
  test(`texto de voz que volta ao campo (${nome}) volta marcado como voz`, async () => {
    const c = envio(opcoes);
    c.enviarDoCampo();
    await assenta();
    assert.equal(c.entrada.value, 'texto revisado');
    assert.equal(c.pendentes.length, 0);
    assert.equal(c.vozNoCampo, true);
    assert.equal(c.falaAPerder(), true);
  });
}

/* ── limite de áudio parado ─────────────────────────────────────────────── */
test('com mais de 64 MB de áudio parado, comecaGravar avisa e não abre o microfone; até o limite, abre', async () => {
  const MAX = 64 * 1024 * 1024;
  for (const [tamanhos, abre] of [[[MAX], true], [[MAX, 1], false], [[MAX / 2, MAX / 2 + 1], false], [[], true]]) {
    const avisos = [];
    let pedidos = 0;
    const ctx = {
      PURO, caps: { microfone: true }, gravando: false, pedindoMic: false, gravacao: null,
      audiosParados: tamanhos.map((size) => ({ blob: { size } })),
      destravarAudio() {}, setEstado() {}, pausaPelaGravacao() {}, filaRetoma() {},
      mostraErro: (t) => { if (t) avisos.push(t); }, melhorMime: () => 'audio/webm', location: { host: 'x.com' },
      navigator: { mediaDevices: { getUserMedia: async () => { pedidos += 1; const e = new Error('x'); e.name = 'NotFoundError'; throw e; } } },
    };
    vm.createContext(ctx);
    vm.runInContext(entre('const AUDIO_PARADO_MAX', '\n') + '\n' + entre('async function comecaGravar', '/* Termina a gravação'), ctx);
    await ctx.comecaGravar();
    assert.equal(pedidos, abre ? 1 : 0, 'tamanhos ' + tamanhos);
    assert.equal(avisos.some((a) => /muito áudio esperando/.test(a)), !abre);
  }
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

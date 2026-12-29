'use strict';
/* Gravar um áudio na conversa conta como uso do cadeado, para a trava não vencer no meio e a recarga não apagar o áudio.
   O trava.js roda inteiro num vm com DOM falso; o gancho do conversa.js entra pelo trecho real. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const le = (n) => fs.readFileSync(path.join(__dirname, '..', 'public', n), 'utf8');
const assenta = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

function elemento() {
  const filhos = {};
  return { textContent: '', hidden: false, disabled: false, innerHTML: '', classList: { add() {}, remove() {} }, setAttribute() {}, appendChild() {}, addEventListener() {}, querySelector: (s) => filhos[s] || (filhos[s] = elemento()) };
}

/* A página falsa: relógio ajustável, intervalos que só andam quando o teste manda e a contagem dos avisos de uso. */
async function monta({ gancho, ativo = true, uso = () => ({ status: 200, corpo: { ok: true, resta_s: 60, trava_min: 1 } }) } = {}) {
  const p = { agora: 1_000_000, cont: 0, usos: 0, detalhes: [], eventos: [], corpo: [], intervalos: [], ouvintes: {}, vence: 1_060_000 };
  const responde = (status, corpo) => Promise.resolve({ status, ok: status < 400, json: () => Promise.resolve(corpo), clone() { return this; } });
  const janela = {
    document: {
      readyState: 'complete', visibilityState: 'visible', activeElement: null, documentElement: elemento(), head: elemento(),
      body: { appendChild: (e) => p.corpo.push(e), hasAttribute: () => false }, createElement: elemento, addEventListener() {}, querySelectorAll: () => [],
    },
    console: { warn() {} }, URLSearchParams, Promise, TypeError, Date: { now: () => p.agora }, performance: { now: () => p.cont }, CustomEvent,
    BroadcastChannel: function (nome) { p.canal = this; this.nome = nome; }, atob, btoa, Uint8Array,
    navigator: { userAgent: 'Mozilla/5.0 (iPhone)', maxTouchPoints: 5, credentials: {} }, PublicKeyCredential: function () {},
    location: { search: '', pathname: '/a/ana', host: 'x.com', reload() {} },
    addEventListener: (t, f) => { p.ouvintes[t] = f; }, dispatchEvent: (ev) => { p.eventos.push(ev.type); p.detalhes.push(ev.detail); }, Event, setTimeout: () => 1, clearTimeout() {}, clearInterval() {},
    setInterval: (fn, ms) => { p.intervalos.push({ fn, ms }); return p.intervalos.length; },
    fetch: (url) => {
      if (url.endsWith('/uso')) { p.usos++; const r = uso(); if (r.status === 200) p.vence = p.agora + 60000; return responde(r.status, r.corpo); }
      if (url.endsWith('/estado')) return responde(200, { ok: true, ativo, travado: ativo && p.agora >= p.vence, resta_s: Math.max(0, (p.vence - p.agora) / 1000), trava_min: 1 });
      return responde(200, { ok: true, publicKey: {} });
    },
  };
  janela.window = janela; janela.self = janela; janela.top = janela;
  if (gancho) janela.DGConversaGravando = gancho;
  vm.createContext(janela);
  vm.runInContext(le('trava.js'), janela, { filename: 'trava.js' });
  await assenta();
  p.janela = janela;
  p.coberta = () => p.corpo.length > 0 && !p.corpo[0].hidden;
  /* 30 s se passam: anda o relógio, a batida (30 s) e a conferência do prazo local (5 s). */
  p.passa30s = async () => {
    p.agora += 30000; p.cont += 30000;
    for (const ms of [30000, 5000]) for (const i of p.intervalos.filter((x) => x.ms === ms)) i.fn();
    await assenta();
  };
  p.usos = 0;   // o aviso do carregamento não interessa aqui
  return p;
}

test('gravando: avisa o uso a cada 30 s e a trava de 1 min não vence em 10 min sem toque', async () => {
  const p = await monta({ gancho: () => true });
  for (let i = 0; i < 20; i++) { await p.passa30s(); assert.equal(p.coberta(), false, `aos ${(i + 1) * 30} s`); }
  assert.equal(p.usos, 20);
});

test('sem gravação (ou sem o gancho, nas outras telas): nenhum aviso sozinho e a trava vence no prazo', async () => {
  for (const gancho of [() => false, undefined, () => { throw new Error('quebrou'); }, () => 'sim']) {
    const p = await monta({ gancho });
    await p.passa30s(); await p.passa30s(); await p.passa30s();
    assert.equal(p.usos, 0);
    assert.equal(p.coberta(), true);
  }
});

test('tela já coberta: a gravação não avisa uso nem descobre a tela', async () => {
  const p = await monta({ gancho: () => true });
  p.janela.DGTrava.mostra('travou');
  await p.passa30s(); await p.passa30s();
  assert.equal(p.usos, 0);
  assert.equal(p.coberta(), true);
});

test('o servidor recusa o aviso com 423: a tela cobre mesmo gravando', async () => {
  const p = await monta({ gancho: () => true, uso: () => ({ status: 423, corpo: { ok: false, travado: true } }) });
  await p.passa30s();
  assert.equal(p.coberta(), true);
});

test('sem Face ID neste aparelho a gravação não gera pedido nenhum', async () => {
  const p = await monta({ gancho: () => true, ativo: false });
  await p.passa30s();
  assert.equal(p.usos, 0);
});

test('teto: 30 min sem toque e a gravação para de segurar a trava; o aviso vem uma vez, aos 25 min', async () => {
  const p = await monta({ gancho: () => true });
  for (let i = 0; i < 49; i++) await p.passa30s();
  assert.deepEqual(p.eventos, [], 'antes dos 25 min nada');
  await p.passa30s();
  assert.deepEqual(p.eventos, ['dgclaw-gravando-limite']);
  assert.equal(p.detalhes[0].ate, p.agora + 5 * 60000, 'o aviso leva a hora em que o prazo acaba');
  for (let i = 0; i < 9; i++) await p.passa30s();
  assert.equal(p.coberta(), false, 'aos 29 min e meio');
  assert.equal(p.usos, 59);
  for (let i = 0; i < 4; i++) await p.passa30s();
  assert.equal(p.usos, 59, 'depois do teto nenhum aviso sai');
  assert.equal(p.coberta(), true, 'a trava vence no prazo dela');
  assert.equal(p.eventos.length, 1);
});

test('gravar de novo sem toque não renova o teto; um toque renova', async () => {
  let gravando = true;
  const p = await monta({ gancho: () => gravando });
  for (let i = 0; i < 58; i++) await p.passa30s();
  gravando = false; await p.passa30s(); gravando = true;   // terminou uma e começou outra sozinha
  for (let i = 0; i < 4; i++) await p.passa30s();
  assert.equal(p.coberta(), true);
  const q = await monta({ gancho: () => true });
  for (let i = 0; i < 55; i++) await q.passa30s();
  q.ouvintes.pointerdown();
  for (let i = 0; i < 55; i++) await q.passa30s();
  assert.equal(q.coberta(), false, 'o toque valeu por mais 30 min');
  assert.deepEqual(q.eventos, ['dgclaw-gravando-limite', 'dgclaw-gravando-renovado', 'dgclaw-gravando-limite'], 'e o aviso volta a valer');
});

test('acertar o relógio do aparelho para trás não estica o teto', async () => {
  const p = await monta({ gancho: () => true });
  for (let i = 0; i < 40; i++) await p.passa30s();
  p.agora -= 15 * 60000; p.vence -= 15 * 60000;
  for (let i = 0; i < 19; i++) await p.passa30s();
  const usos = p.usos;
  assert.equal(usos, 59, 'a gravação continua avisando depois do ajuste');
  for (let i = 0; i < 10; i++) await p.passa30s();
  assert.equal(p.usos, usos, 'nenhum aviso depois de 30 min de verdade');
});

test('o microfone abre entre duas batidas: o aviso sai na hora, menos com a tela coberta', async () => {
  let gravando = false;
  const p = await monta({ gancho: () => gravando });
  await p.passa30s();
  p.agora += 20000; p.cont += 20000; gravando = true;
  p.ouvintes['dgclaw-gravando']();
  assert.equal(p.usos, 1);
  p.agora += 25000; p.janela.DGTrava.mostra('travou');
  p.ouvintes['dgclaw-gravando']();
  assert.equal(p.usos, 1);
});

test('login em outra aba: a gravação desta não renova a sessão nova, nem depois de um toque', async () => {
  const p = await monta({ gancho: () => true });
  await p.passa30s();
  assert.equal(p.usos, 1);
  assert.equal(p.canal.nome, 'dgclaw-login');
  p.canal.onmessage({ data: 1 });
  await p.passa30s();
  assert.equal(p.usos, 1);
  p.ouvintes.pointerdown();
  assert.equal(p.usos, 2, 'o toque é da pessoa e continua contando');
  await p.passa30s(); await p.passa30s();
  assert.equal(p.usos, 2);
  for (const n of ['login.js', 'primeiro-acesso.js']) {
    const f = le(n); const i = f.indexOf("new BroadcastChannel('dgclaw-login').postMessage(");
    assert.ok(i > f.indexOf("addEventListener('submit'"), n + ' avisa ao mandar a senha');
  }
});

test('conversa.js: conta o microfone gravando de verdade e a transcrição, e mais nada', () => {
  const fonte = le('conversa.js');
  const i = fonte.indexOf('window.DGConversaGravando =');
  const c = { window: {}, gravacao: null, transcrevendo: false };
  vm.createContext(c);
  vm.runInContext(fonte.slice(i, fonte.indexOf('\n', i)), c);
  const conta = () => c.window.DGConversaGravando();
  assert.equal(conta(), false, 'parada');
  c.gravacao = { inicio: 0, rec: { state: 'recording' } }; assert.equal(conta(), false, 'o gravador ainda não avisou que começou');
  c.gravacao = { inicio: 5, rec: { state: 'recording' } }; assert.equal(conta(), true);
  c.gravacao = { inicio: 5, rec: { state: 'inactive' } }; assert.equal(conta(), false, 'o gravador parou');
  c.gravacao = null; c.transcrevendo = true; assert.equal(conta(), true);
});

test('conversa.js: o aviso do teto tem faixa própria, diz a hora e só sai com o toque que renova', () => {
  const fonte = le('conversa.js');
  const i = fonte.indexOf("window.addEventListener('dgclaw-gravando-limite'");
  const textos = {}; const ouvintes = {};
  const c = { $: (id) => id, faixa: (el, t) => { textos[el] = t; }, window: { addEventListener: (t, f) => { ouvintes[t] = f; } } };
  vm.createContext(c);
  vm.runInContext(fonte.slice(i, fonte.indexOf('let timerGravando', i)), c);
  const ate = new Date(2026, 0, 5, 14, 32).getTime();
  ouvintes['dgclaw-gravando-limite']({ detail: { ate } });
  assert.deepEqual(Object.keys(textos), ['faixaAudio']);
  assert.match(textos.faixaAudio, /Às 14:32 .*este áudio se perde.*toque em qualquer lugar/);
  ouvintes['dgclaw-gravando-renovado']();
  assert.equal(textos.faixaAudio, '');
  assert.match(fonte, /g\.inicio = Date\.now\(\);\n\s*if \(gravacao !== g\) return;\n\s*window\.dispatchEvent\(new Event\('dgclaw-gravando'\)\)/, 'o onstart avisa a trava');
});

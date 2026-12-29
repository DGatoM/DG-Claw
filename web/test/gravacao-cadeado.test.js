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
  const p = { agora: 1_000_000, usos: 0, eventos: [], corpo: [], intervalos: [], ouvintes: {}, vence: 1_060_000 };
  const responde = (status, corpo) => Promise.resolve({ status, ok: status < 400, json: () => Promise.resolve(corpo), clone() { return this; } });
  const janela = {
    document: {
      readyState: 'complete', visibilityState: 'visible', activeElement: null, documentElement: elemento(), head: elemento(),
      body: { appendChild: (e) => p.corpo.push(e), hasAttribute: () => false }, createElement: elemento, addEventListener() {}, querySelectorAll: () => [],
    },
    console: { warn() {} }, URLSearchParams, Promise, TypeError, Date: { now: () => p.agora }, atob, btoa, Uint8Array,
    navigator: { userAgent: 'Mozilla/5.0 (iPhone)', maxTouchPoints: 5, credentials: {} }, PublicKeyCredential: function () {},
    location: { search: '', pathname: '/a/ana', host: 'x.com', reload() {} },
    addEventListener: (t, f) => { p.ouvintes[t] = f; }, dispatchEvent: (ev) => { p.eventos.push(ev.type); }, Event, setTimeout: () => 1, clearTimeout() {}, clearInterval() {},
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
    p.agora += 30000;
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
  assert.equal(q.eventos.length, 2, 'e o aviso volta a valer');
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

test('conversa.js: o aviso do teto aparece na faixa e some no próximo toque, sem apagar outro aviso', () => {
  const fonte = le('conversa.js');
  const i = fonte.indexOf("window.addEventListener('dgclaw-gravando-limite'");
  const txt = { textContent: '' };
  const c = { ouvintes: {}, fAviso: { querySelector: () => txt }, mostraSempre: (el, t) => { txt.textContent = t; }, faixa: (el, t) => { txt.textContent = t; } };
  c.window = { addEventListener: (t, f) => { c.ouvintes[t] = f; }, removeEventListener: (t) => { delete c.ouvintes[t]; } };
  vm.createContext(c);
  vm.runInContext(fonte.slice(i, fonte.indexOf('let timerGravando', i)), c);
  c.ouvintes['dgclaw-gravando-limite']();
  assert.match(txt.textContent, /5 minutos.*este áudio se perde.*toque em qualquer lugar/);
  c.ouvintes.pointerdown();
  assert.equal(txt.textContent, '');
  assert.equal(c.ouvintes.keydown, undefined);
  c.ouvintes['dgclaw-gravando-limite'](); txt.textContent = 'outro aviso'; c.ouvintes.keydown();
  assert.equal(txt.textContent, 'outro aviso');
});

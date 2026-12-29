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

/* A página falsa: relógio, intervalos e agendamentos que só andam quando o teste manda, e a contagem dos avisos de uso. */
async function monta({ gancho, ativo = true, sessao = () => 'sessao-a', uso = () => ({ status: 200, corpo: { ok: true, resta_s: 60, trava_min: 1 } }) } = {}) {
  const p = { agora: 1_000_000, cont: 0, usos: 0, detalhes: [], eventos: [], corpo: [], cabecalhos: [], relogios: [], ouvintes: {}, vence: 1_060_000 };
  const responde = (status, corpo) => Promise.resolve({ status, ok: status < 400, json: () => Promise.resolve(corpo), clone() { return this; } });
  const janela = {
    document: {
      readyState: 'complete', visibilityState: 'visible', activeElement: null, documentElement: elemento(), head: elemento(),
      body: { appendChild: (e) => p.corpo.push(e), hasAttribute: () => false }, createElement: elemento, addEventListener() {}, querySelectorAll: () => [],
    },
    console: { warn() {} }, URLSearchParams, Promise, TypeError, Date: { now: () => p.agora }, performance: { now: () => p.cont }, CustomEvent, atob, btoa, Uint8Array,
    navigator: { userAgent: 'Mozilla/5.0 (iPhone)', maxTouchPoints: 5, credentials: {} }, PublicKeyCredential: function () {},
    location: { search: '', pathname: '/a/ana', host: 'x.com', reload() {} },
    addEventListener: (t, f) => { p.ouvintes[t] = f; }, dispatchEvent: (ev) => { p.eventos.push(ev.type); p.detalhes.push(ev.detail); }, Event, clearInterval() {},
    setTimeout: (fn, ms) => p.relogios.push({ fn, em: p.cont + Math.max(0, ms) }), clearTimeout: (id) => { if (p.relogios[id - 1]) p.relogios[id - 1].fn = null; },
    setInterval: (fn, ms) => p.relogios.push({ fn, em: p.cont + ms, cada: ms }),
    fetch: (url, opt) => {
      if (url.endsWith('/uso')) { p.usos++; p.cabecalhos.push((opt.headers || {})['X-DGClaw-Sessao']); const r = uso(p); if (r.status === 200) p.vence = p.agora + 60000; return responde(r.status, r.corpo); }
      if (url.endsWith('/estado')) return responde(200, { ok: true, ativo, travado: ativo && p.agora >= p.vence, resta_s: Math.max(0, (p.vence - p.agora) / 1000), trava_min: 1, sessao: sessao() });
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
  /* O tempo anda de segundo em segundo, e cada relógio dispara na hora dele. */
  p.passa = async (seg) => {
    for (let t = 0; t < seg; t++) {
      p.agora += 1000; p.cont += 1000;
      for (const x of [...p.relogios]) {
        if (!x.fn || x.em > p.cont) continue;
        const fn = x.fn;
        if (x.cada) x.em += x.cada; else x.fn = null;
        fn();
      }
      await new Promise((f) => setImmediate(f));
    }
    await assenta();
  };
  p.usos = 0; p.cabecalhos = [];   // o aviso do carregamento não interessa aqui
  return p;
}

test('gravando: a trava de 1 min não vence em 10 min sem toque, e todo aviso leva a sessão da página', async () => {
  const p = await monta({ gancho: () => true });
  for (let i = 0; i < 20; i++) { await p.passa(30); assert.equal(p.coberta(), false, `aos ${(i + 1) * 30} s`); }
  assert.equal(p.usos, 30, 'um a cada 20 s');
  assert.ok(p.cabecalhos.every((c) => c === 'sessao-a'));
});

test('um aviso perdido na rede não derruba a gravação com a trava de 1 min', async () => {
  let n = 0;
  const p = await monta({ gancho: () => true, uso: () => (++n % 2 ? { status: 502, corpo: { ok: false } } : { status: 200, corpo: { ok: true, resta_s: 60, trava_min: 1 } }) });
  await p.passa(300);
  assert.equal(p.coberta(), false);
});

test('sem gravação (ou sem o gancho, nas outras telas): nenhum aviso sozinho e a trava vence no prazo', async () => {
  for (const gancho of [() => false, undefined, () => { throw new Error('quebrou'); }, () => 'sim']) {
    const p = await monta({ gancho });
    await p.passa(90);
    assert.equal(p.usos, 0);
    assert.equal(p.coberta(), true);
  }
});

test('tela já coberta: a gravação não avisa uso nem descobre a tela', async () => {
  const p = await monta({ gancho: () => true });
  p.vence = 0; p.janela.DGTrava.mostra('travou');
  await p.passa(60);
  assert.equal(p.usos, 0);
  assert.equal(p.coberta(), true);
});

test('o servidor recusa o aviso com 423: a tela cobre mesmo gravando', async () => {
  const p = await monta({ gancho: () => true, uso: () => ({ status: 423, corpo: { ok: false, travado: true } }) });
  await p.passa(21);
  assert.equal(p.coberta(), true);
});

test('sem Face ID neste aparelho a gravação não gera pedido nenhum', async () => {
  const p = await monta({ gancho: () => true, ativo: false });
  await p.passa(60);
  assert.equal(p.usos, 0);
});

test('teto: 30 min sem toque e nenhum aviso sai depois; o aviso na tela vem uma vez, aos 25 min', async () => {
  const p = await monta({ gancho: () => true });
  await p.passa(25 * 60 - 1);
  assert.deepEqual(p.eventos, [], 'antes dos 25 min nada');
  await p.passa(1);
  assert.deepEqual(p.eventos, ['dgclaw-gravando-limite']);
  assert.equal(p.detalhes[0].ate, p.agora + 5 * 60000, 'o aviso leva a hora em que o prazo acaba');
  await p.passa(5 * 60 - 1);
  assert.equal(p.coberta(), false, 'quase aos 30 min');
  const usos = p.usos;
  await p.passa(120);
  assert.equal(p.usos, usos, 'depois do teto nenhum aviso sai');
  assert.equal(p.coberta(), true, 'a trava vence no prazo dela');
  assert.equal(p.eventos.length, 1);
});

test('microfone aberto aos 29 min 55 s: nenhum aviso fica agendado para depois do teto', async () => {
  const p = await monta({ gancho: () => true });
  await p.passa(29 * 60 + 41);
  p.ouvintes['dgclaw-gravando']();
  await p.passa(14);
  p.ouvintes['dgclaw-gravando']();
  await p.passa(4);
  const usos = p.usos;
  await p.passa(50);
  assert.equal(p.usos, usos);
});

test('gravar de novo sem toque não renova o teto; um toque renova', async () => {
  let gravando = true;
  const p = await monta({ gancho: () => gravando });
  await p.passa(29 * 60);
  gravando = false; await p.passa(20); gravando = true;   // terminou uma e começou outra sozinha
  await p.passa(120);
  assert.equal(p.coberta(), true);
  const q = await monta({ gancho: () => true });
  await q.passa(28 * 60);
  q.ouvintes.pointerdown();
  await q.passa(28 * 60);
  assert.equal(q.coberta(), false, 'o toque valeu por mais 30 min');
  assert.deepEqual(q.eventos, ['dgclaw-gravando-limite', 'dgclaw-gravando-renovado', 'dgclaw-gravando-limite'], 'e o aviso volta a valer');
});

test('acertar o relógio do aparelho para trás não estica o teto', async () => {
  const p = await monta({ gancho: () => true });
  await p.passa(20 * 60);
  p.agora -= 15 * 60000; p.vence -= 15 * 60000;
  const antes = p.usos;
  await p.passa(10 * 60 - 1);
  const usos = p.usos;
  assert.ok(usos - antes >= 28, 'a gravação continua avisando depois do ajuste');
  await p.passa(5 * 60);
  assert.equal(p.usos, usos, 'nenhum aviso depois de 30 min de verdade');
});

test('o microfone abre entre duas batidas: o aviso sai na hora, menos com a tela coberta', async () => {
  let gravando = false;
  const p = await monta({ gancho: () => gravando });
  await p.passa(50); gravando = true;
  p.ouvintes['dgclaw-gravando']();
  assert.equal(p.usos, 1);
  gravando = false; await p.passa(15); gravando = true;
  p.janela.DGTrava.mostra('travou');
  p.ouvintes['dgclaw-gravando']();
  assert.equal(p.usos, 1);
});

test('a sessão mudou em outra aba: a página não adota a nova, o 409 encerra os avisos sozinhos e o toque segue valendo', async () => {
  let atual = 'sessao-a';
  const p = await monta({ gancho: () => true, sessao: () => atual, uso: (q) => {
    const c = q.cabecalhos.at(-1);
    return c && c !== atual ? { status: 409, corpo: { ok: false, motivo: 'sessao_mudou' } } : { status: 200, corpo: { ok: true, resta_s: 60, trava_min: 1 } };
  } });
  await p.passa(25);
  p.ouvintes.keydown();   // dentro dos 20 s do último aviso: fica agendado
  atual = 'sessao-b';
  await p.passa(20);
  assert.ok(p.cabecalhos.every((c) => c === 'sessao-a'), 'até o aviso agendado do toque leva a sessão desta página');
  const usos = p.usos;
  p.vence = p.agora + 600000;
  await p.passa(120);   // a consulta de 60 s já respondeu com a sessão nova
  assert.equal(p.usos, usos, 'nenhum aviso sozinho depois do 409');
  p.ouvintes.pointerdown();
  assert.equal(p.usos, usos + 1);
  assert.equal(p.cabecalhos.at(-1), undefined, 'o toque na hora é uso de quem está ali');
});

test('a consulta de estado responde com a sessão nova antes do aviso: a gravação continua mandando a sessão em que a página abriu', async () => {
  let atual = 'sessao-a';
  const p = await monta({ gancho: () => true, sessao: () => atual });
  await p.passa(25);
  atual = 'sessao-b';
  p.janela.DGTrava.confere();
  await p.passa(20);
  assert.deepEqual(p.cabecalhos, ['sessao-a', 'sessao-a']);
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

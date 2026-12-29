'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const P = require('../public/repasses');

const pub = (n) => fs.readFileSync(path.join(__dirname, '../public', n), 'utf8');
const MAU = '<script>alert(1)</script><img src=x onerror=alert(2)>';

function repasse(extra) {
  return Object.assign({
    id: 12, de: 'coordenadora', de_nome: 'Coordenadora', para: 'revisor', para_nome: 'Revisor', para_admin: false,
    titulo: 'Revisar o login', estado: 'aguardando_dono', parado: false, categoria: null, corrente: [], pendente: 1,
    sempre_permitido: true, sempre_motivo: null, acoes: ['liberar', 'negar', 'interromper'],
    atualizado_em: '2026-12-29T19:58:00-03:00', recado: { situacao: 'entregue', erro: null },
    mensagens: [{ n: 1, por: 'coordenadora', por_tipo: 'agente', por_nome: 'Coordenadora', tipo: 'pedido', texto: 'revise', link: null, em: '2026-12-29T19:40:00-03:00', liberada: false, admin_ve: false, oculta: false }],
  }, extra || {});
}

test('rótulos do estado em português, com a categoria no bloqueio', () => {
  const r = (estado, categoria) => P.rotuloEstado({ estado, categoria }).texto;
  assert.equal(r('aguardando_dono'), 'esperando você');
  assert.equal(r('enviado'), 'enviado');
  assert.equal(r('aceito'), 'fazendo');
  assert.equal(r('bloqueado', 'falta_arquivo'), 'bloqueado: falta arquivo');
  assert.equal(r('devolvido'), 'devolvido');
  assert.equal(r('concluido'), 'concluído');
  for (const e of ['recusado', 'cancelado', 'interrompido', 'expirado']) assert.equal(r(e), e);
  assert.equal(r('abacaxi'), 'abacaxi');
  for (const c of ['falta_arquivo', 'falta_acesso', 'falta_informacao', 'decisao_do_dono', 'erro_tecnico', 'depende_de_outro']) assert.ok(P.CATEGORIAS[c], c);
});

test('ordem: esperando o dono, bloqueado, parado, em andamento, encerrados', () => {
  const l = [{ id: 1, estado: 'concluido' }, { id: 2, estado: 'aceito' }, { id: 3, estado: 'aceito', parado: true },
    { id: 4, estado: 'bloqueado' }, { id: 5, estado: 'aguardando_dono' }, { id: 6, estado: 'devolvido' }, { id: 7, estado: 'enviado' }];
  assert.deepEqual(P.ordena(l).map((x) => x.id), [5, 4, 3, 2, 6, 7, 1]);
});

test('botões saem de acoes e não do estado; sem sempre_permitido ou sem texto, o botão some', () => {
  assert.deepEqual(P.botoes(repasse()), ['liberar-este', 'liberar-sempre', 'negar', 'interromper']);
  assert.deepEqual(P.botoes(repasse({ sempre_permitido: false })), ['liberar-este', 'negar', 'interromper']);
  assert.deepEqual(P.botoes(repasse({ acoes: [] })), []);
  assert.deepEqual(P.botoes(repasse({ estado: 'aceito', acoes: ['responder', 'reabrir', 'concluir', 'aceitar'] })), ['responder', 'reabrir', 'concluir']);
  assert.deepEqual(P.botoes(repasse({ pendente: 9 })), ['negar', 'interromper'], 'sem a mensagem na tela não se libera');
});

test('frases: tempo, recado, link, Admin e bolinha', () => {
  const t0 = Date.parse('2026-12-29T20:00:00-03:00');
  assert.equal(P.haTempo('2026-12-29T19:55:00-03:00', t0), 'há 5 min');
  assert.equal(P.haTempo('lixo'), 'sem registro de horário');
  assert.match(P.textoRecado({ situacao: 'falhou', erro: 'runner fora' }), /falhou: runner fora/);
  assert.match(P.textoRecado({ situacao: 'incerta' }), /não há certeza/i);
  assert.equal(P.textoRecado({ situacao: 'entregue' }), '');
  assert.equal(P.linkSeguro('https://exemplo.com/a'), 'https://exemplo.com/a');
  for (const ruim of ['javascript:alert(1)', '//x.example', '/a/luna', 'data:text/html,1', null]) assert.equal(P.linkSeguro(ruim), null);
  const m = { por: 'revisor', por_tipo: 'agente', admin_ve: false, liberada: true };
  assert.equal(P.podeMostrarAdmin(m), true);
  assert.equal(P.podeMostrarAdmin({ ...m, liberada: false }), false);
  assert.equal(P.podeMostrarAdmin({ ...m, admin_ve: true }), false);
  for (const por_tipo of ['dono', 'admin', 'sistema', undefined]) assert.equal(P.podeMostrarAdmin({ ...m, por_tipo }), false, String(por_tipo));
  assert.equal(P.bolinhaLigada({ aguardando_dono: 1 }), true);
  assert.equal(P.bolinhaLigada({ aguardando_dono: 0, abertos: 3 }), false);
  assert.equal(P.fraseErro({ erro: 'não dá', erros: { texto: 'longo' } }, 400), 'não dá (texto: longo)');
});

test('tutorial: cada passo responde o que é, como e por que', () => {
  for (const p of Object.values(P.PASSOS).flat()) for (const k of ['alvo', 'titulo', 'oque', 'como', 'porque']) assert.ok(p[k], `${p.titulo}: falta ${k}`);
});

test('arquivos: mesa.html inclui a aba, sem innerHTML, sem travessão e sem cortar texto', () => {
  const h = pub('mesa.html');
  assert.match(h, /<link rel="stylesheet" href="\/repasses\.css">/);
  assert.ok(h.indexOf('<script src="/mesa.js">') < h.indexOf('<script src="/repasses.js">'));
  assert.doesNotMatch(pub('repasses.js'), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  for (const f of ['repasses.js', 'repasses.css']) assert.doesNotMatch(pub(f), /[—–]/, f);
  assert.doesNotMatch(pub('repasses.css'), /text-overflow|max-height/);
  assert.deepEqual(pub('repasses.css').split('\n').filter((l) => l.includes('line-clamp')).map((l) => l.split('{')[0]), ['.rp-recorte']);
  assert.match(pub('repasses.css'), /\.rp-texto\{white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:isolate\}/);
});

/* ── tela montada num DOM de mentira ── */

class No {
  constructor(tag) { this.tag = tag; this.filhos = []; this.atrib = {}; this.ouvintes = {}; this.className = ''; this.texto = ''; this.pai = null; }
  get classList() { return { add: (c) => { this.className += ' ' + c; }, contains: (c) => this.className.split(' ').includes(c) }; }
  set textContent(v) { this.filhos = []; this.texto = String(v); }
  get textContent() { return this.texto + this.filhos.map((f) => f.textContent).join(''); }
  setAttribute(k, v) { this.atrib[k] = String(v); }
  getAttribute(k) { return k in this.atrib ? this.atrib[k] : null; }
  append(...f) { for (const x of f) { x.pai = this; this.filhos.push(x); } }
  replaceChildren(...f) { this.filhos = []; this.texto = ''; this.append(...f); }
  addEventListener(t, fn) { this.ouvintes[t] = fn; }
  closest() { return this.atrib['data-rp-acao'] ? this : null; }
  todos() { return this.filhos.flatMap((f) => [f, ...f.todos()]); }
  querySelector(sel) {
    const m = /^\[([\w-]+)="(.*)"\]$/.exec(sel);
    return m ? this.todos().find((n) => n.atrib[m[1]] === m[2]) || null : null;
  }
}

async function monta(estado) {
  const chamadas = [];
  const relogios = [];
  const ctx = {
    console: { warn() {} },
    document: {
      createElement: (t) => new No(t), createTextNode: (t) => { const n = new No('#texto'); n.texto = String(t); return n; },
      getElementById: () => null, addEventListener() {}, visibilityState: 'visible', readyState: 'complete',
    },
    setInterval: (fn, ms) => { relogios.push({ fn, ms }); return relogios.length; }, clearInterval() {}, scrollY: 0, scrollTo() {},
    fetch: async (url, o = {}) => {
      chamadas.push({ url, metodo: o.method || 'GET', corpo: o.body ? JSON.parse(o.body) : null });
      const status = o.method === 'POST' ? estado.statusPost || 200 : 200;
      const corpo = status === 200 ? { ok: true, pausado: estado.pausado || false, contagem: { aguardando_dono: 1 }, encerrados_fora: estado.encerrados_fora, repasses: JSON.parse(JSON.stringify(estado.repasses)) } : { ok: false, erro: 'a mensagem mudou' };
      return { ok: status === 200, status, headers: { get: () => null }, json: async () => corpo };
    },
  };
  ctx.window = ctx;
  let aba;
  ctx.DGMesaAbas = { registrar: (def) => { aba = def; } };
  vm.runInNewContext(pub('repasses.js'), ctx);
  assert.equal(aba.id, 'repasses');
  assert.equal(aba.titulo, 'Entre agentes');
  const el = new No('div');
  el.isConnected = true;
  aba.montar(el);
  const espera = () => new Promise((r) => setImmediate(() => setImmediate(r)));
  await espera();
  const botoes = (acao) => el.todos().filter((n) => n.atrib['data-rp-acao'] === acao);
  const toca = async (acao) => { el.ouvintes.click({ target: botoes(acao)[0] }); await espera(); };
  const envia = async () => { el.ouvintes.submit({ target: el.todos().find((n) => n.atrib['data-rp-form']), preventDefault() {} }); await espera(); };
  const relogio = async () => { await relogios.find((r) => r.ms === 15000).fn(); await espera(); };
  return { el, chamadas, botoes, toca, envia, relogio, posts: () => chamadas.filter((c) => c.metodo === 'POST') };
}

test('o texto pendente aparece inteiro, sem abrir nada, e HTML nele continua sendo texto', async () => {
  const longo = MAU + '\nlinha dois ' + 'x'.repeat(1800) + ' FIM';
  const r = repasse({ titulo: MAU, de_nome: MAU, para_admin: true });
  r.mensagens[0].texto = longo;
  r.mensagens[0].link = 'javascript:alert(1)';
  const t = await monta({ repasses: [r] });
  const textos = t.el.todos().filter((n) => n.className === 'rp-texto');
  assert.equal(textos.length, 1);
  assert.equal(textos[0].texto, longo);
  assert.equal(t.el.todos().filter((n) => ['script', 'img', 'a'].includes(n.tag)).length, 0);
  assert.match(t.el.textContent, /Leia antes de liberar/);
  assert.match(t.el.textContent, /acesso ao servidor inteiro/);
});

test('liberar só este manda o número da mensagem que está na tela; 409 mostra o motivo e recarrega', async () => {
  const estado = { repasses: [repasse()], statusPost: 409 };
  const t = await monta(estado);
  const antes = t.chamadas.length;
  await t.toca('liberar-este');
  assert.deepEqual(t.posts()[0].corpo, { modo: 'este', mensagem: 1 });
  assert.equal(t.posts()[0].url, '/api/v1/repasses/12/liberar');
  assert.ok(t.chamadas.length > antes + 1, 'recarregou depois do 409');
  assert.match(t.el.textContent, /a mensagem mudou/);
});

test('liberar sempre pede confirmação, a atualização de 15 s não troca o cartão e vai a mensagem lida', async () => {
  const estado = { repasses: [repasse()] };
  const t = await monta(estado);
  await t.toca('liberar-sempre');
  assert.equal(t.posts().length, 0);
  assert.match(t.el.textContent, /seguem sem passar por você/);
  assert.match(t.el.textContent, /WhatsApp, e-mail ou páginas/);
  estado.repasses = [repasse({ pendente: 2 })];
  estado.repasses[0].mensagens.push({ ...estado.repasses[0].mensagens[0], n: 2, texto: 'outro texto' });
  const n = t.chamadas.length;
  await t.relogio();
  assert.equal(t.chamadas.length, n, 'com confirmação aberta a lista não é relida');
  await t.toca('ajuda-lista');
  await t.envia();
  assert.deepEqual(t.posts()[0].corpo, { modo: 'sempre', mensagem: 1 });
});

test('sem sempre: o botão some e o motivo aparece; pausa mostra a faixa e Retomar', async () => {
  const t = await monta({ pausado: true, repasses: [repasse({ sempre_permitido: false, sempre_motivo: 'Este agente tem restrição.' })] });
  assert.equal(t.botoes('liberar-sempre').length, 0);
  assert.match(t.el.textContent, /Este agente tem restrição\./);
  assert.match(t.el.textContent, /não podem criar nem responder/);
  assert.equal(t.botoes('pausa')[0].textContent, 'Retomar');
});

test('o cartão mostra todos os elos da corrente, e a lista diz quantos encerrados ficaram fora', async () => {
  const corrente = [{ id: 3, de: 'gerente', de_nome: 'Gerente', para: 'luna', para_nome: 'Luna', resposta: false },
    { id: 5, de: 'restrito', de_nome: MAU, para: 'coordenadora', para_nome: 'Coordenadora', resposta: true }];
  const t = await monta({ repasses: [repasse({ corrente })], encerrados_fora: 7 });
  assert.match(t.el.textContent, /#3 · Gerente pediu a Luna/);
  assert.ok(t.el.textContent.includes('#5 · ' + MAU + ' respondeu a Coordenadora'));
  assert.doesNotMatch(t.el.textContent, /Outros 7/);
  await t.toca('encerrados');
  assert.match(t.el.textContent, /Outros 7 encerrados mais antigos/);
});

test('vazio explica a aba e como pedir', async () => {
  const t = await monta({ repasses: [] });
  assert.match(t.el.textContent, /passe isto para o Revisor e me avise quando voltar/);
});

test('bloqueado e devolvido mostram o texto sem abrir a conversa; texto longo ganha Ver tudo', async () => {
  const msg = (n, tipo, texto) => ({ n, por: 'revisor', por_tipo: 'agente', por_nome: 'Revisor', tipo, texto, link: 'https://exemplo.com/r', em: '2026-12-29T19:50:00-03:00', liberada: true, admin_ve: true, oculta: false });
  const bloqueado = repasse({ estado: 'bloqueado', pendente: null, acoes: ['responder'], mensagens: [msg(1, 'bloqueio', 'antigo'), msg(2, 'bloqueio', 'Faltam sete arquivos')] });
  let t = await monta({ repasses: [bloqueado] });
  assert.match(t.el.textContent, /Faltam sete arquivos/);
  assert.match(t.el.textContent, /https:\/\/exemplo\.com\/r/);
  assert.doesNotMatch(t.el.textContent, /antigo|Ver tudo/);
  const longo = 'linha\n'.repeat(9) + 'FIM';
  t = await monta({ repasses: [repasse({ estado: 'devolvido', pendente: null, acoes: ['concluir'], mensagens: [msg(1, 'resultado', longo)] })] });
  assert.equal(t.el.todos().find((n) => n.className === 'rp-texto rp-recorte').texto, longo);
  await t.toca('conversa');
  assert.equal(t.el.todos().filter((n) => n.className === 'rp-texto rp-recorte').length, 0, 'aberta, a conversa mostra inteiro');
  assert.equal(t.el.todos().find((n) => n.className === 'rp-texto').texto, longo);
});

test('o Tutorial do cabeçalho usa a visita que a aba registrou', () => {
  assert.match(pub('mesa.js'), /const propria = abas\.find\(a => a\.id === abaAtual && a\.tour\);\s+if \(propria\) \{ propria\.tour\(\); return; \}/);
  assert.match(pub('repasses.js'), /bolinha, tour: \(\) => tour\('pagina'\) \}/);
  assert.doesNotMatch(pub('repasses.js'), /DGMesaTutorial/);
});

test('agente de nome curto "dono" não aparece como Você, e o dono de verdade aparece', async () => {
  const base = { texto: 't', link: null, em: '2026-12-29T19:50:00-03:00', liberada: true, admin_ve: false, oculta: false };
  const r = repasse({ de: 'dono', de_nome: 'Agente Dono', estado: 'aceito', pendente: null, acoes: [],
    mensagens: [{ ...base, n: 1, por: 'dono', por_tipo: 'agente', por_nome: 'Agente Dono', tipo: 'pedido' },
      { ...base, n: 2, por: 'dono', por_tipo: 'dono', por_nome: 'Dono', tipo: 'resposta', admin_ve: false }] });
  const t = await monta({ repasses: [r] });
  await t.toca('conversa');
  const cabs = t.el.todos().filter((n) => n.className === 'rp-msg-cab').map((n) => n.textContent);
  assert.match(cabs[0], /^Agente Dono · /);
  assert.match(cabs[1], /^Você · /);
  assert.deepEqual(t.botoes('mostrar-admin').map((b) => b.getAttribute('data-n')), ['1']);
});

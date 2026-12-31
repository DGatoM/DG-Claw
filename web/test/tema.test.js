'use strict';
require('./pasta-temporaria');
// Temas (claro, classico, escuro, auto): ds/tema.js num navegador de mentira, a ordem nas páginas e a
// disputa de especificidade entre os blocos de tema e o marca.css.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { criarMarca } = require('../lib/marca');
const { pastaTemp } = require('./ajuda');

const PUB = path.join(__dirname, '..', 'public');
const PAINEL = path.join(__dirname, '..', '..', 'panel', 'public');
const ler = (rel) => fs.readFileSync(path.join(PUB, rel), 'utf8');

/** Roda o tema.js. `marca` é o data-tema que veio do servidor; `guardado` é o localStorage. */
function abre({ marca, guardado, escuro = false, semArmazenamento = false, corDoTema } = {}) {
  const attrs = new Map(marca === undefined ? [] : [['data-tema', marca]]);
  const armazem = new Map(guardado === undefined ? [] : [['dgclaw-tema', guardado]]);
  const midia = { matches: escuro, ouvintes: [], addEventListener(_, fn) { this.ouvintes.push(fn); } };
  const meta = { conteudo: '#abcdef', setAttribute(_, v) { this.conteudo = v; } };
  const avisos = [];
  const eventos = {};
  const barrado = () => { throw new Error('acesso negado'); };
  const window = {
    matchMedia: () => midia,
    localStorage: semArmazenamento ? { getItem: barrado, setItem: barrado }
      : { getItem: (k) => (armazem.has(k) ? armazem.get(k) : null), setItem: (k, v) => armazem.set(k, v) },
    getComputedStyle: () => ({ getPropertyValue: () => (corDoTema ? corDoTema(attrs.get('data-tema')) : '') }),
    addEventListener: (nome, fn) => { eventos[nome] = fn; },
  };
  const document = {
    readyState: 'loading',
    documentElement: { getAttribute: (n) => (attrs.has(n) ? attrs.get(n) : null), setAttribute: (n, v) => attrs.set(n, v) },
    querySelector: () => meta,
    getElementById: () => null,
    addEventListener: (nome, fn) => { eventos[nome] = fn; },
  };
  vm.runInNewContext(ler('ds/tema.js'), { window, document, console: { warn: (...a) => avisos.push(a.join(' ')) } });
  return { api: window.DGTema, tema: () => attrs.get('data-tema'), armazem, midia, meta, avisos, eventos,
    aparelho(valor) { midia.matches = valor; midia.ouvintes.forEach((f) => f()); } };
}

test('prioridade: a escolha da pessoa ganha da marca, que ganha do claro', () => {
  assert.equal(abre().tema(), 'claro');
  assert.equal(abre({ marca: 'classico' }).tema(), 'classico');
  assert.equal(abre({ marca: 'escuro', guardado: 'classico' }).tema(), 'classico');
  assert.equal(abre({ marca: '{{MARCA_TEMA}}' }).tema(), 'claro');
});

test('valor desconhecido no armazenamento é como se não houvesse nada', () => {
  const t = abre({ marca: 'escuro', guardado: 'roxo' });
  assert.equal(t.tema(), 'escuro');
  assert.equal(t.api.escolha(), 'escuro');
  assert.equal(t.api.define('roxo'), false);
  assert.equal(t.armazem.get('dgclaw-tema'), 'roxo', 'define recusado não grava');
  assert.match(t.avisos.join(' '), /desconhecido/);
});

test('armazenamento que lança erro: vale a marca, a troca funciona na página e o motivo vai pro console', () => {
  const t = abre({ marca: 'classico', semArmazenamento: true });
  assert.equal(t.tema(), 'classico');
  assert.equal(t.api.define('escuro'), true);
  assert.equal(t.tema(), 'escuro');
  assert.match(t.avisos.join(' '), /acesso negado/);
});

test('auto segue o aparelho ao vivo; escolha fixa não se mexe', () => {
  const t = abre({ marca: 'auto' });
  const vistos = [];
  t.api.aoMudar((tema, escolha) => vistos.push([tema, escolha]));
  assert.equal(t.tema(), 'claro');
  t.aparelho(true);
  assert.equal(t.tema(), 'escuro');
  t.aparelho(false);
  assert.equal(t.tema(), 'claro');
  assert.deepEqual(vistos, [['escuro', 'auto'], ['claro', 'auto']]);
  t.api.define('classico');
  t.aparelho(true);
  assert.equal(t.tema(), 'classico');
});

test('o aparelho escuro não muda nada sem Automático', () => {
  assert.equal(abre({ escuro: true }).tema(), 'claro');
  assert.equal(abre({ escuro: true, marca: 'classico' }).tema(), 'classico');
});

test('outra aba trocou o tema: esta acompanha', () => {
  const t = abre();
  t.armazem.set('dgclaw-tema', 'escuro');
  t.eventos.storage({ key: 'dgclaw-tema' });
  assert.equal(t.tema(), 'escuro');
});

test('a barra do navegador acompanha o --cor-fundo, e sem CSS fica a da página', () => {
  assert.equal(abre().meta.conteudo, '#abcdef');
  const t = abre({ corDoTema: (tema) => (tema === 'escuro' ? ' #101010' : ' #fcfcfc') });
  t.api.define('escuro');
  assert.equal(t.meta.conteudo, '#101010');
});

test('tema.js é o primeiro script, antes de qualquer CSS, em toda página', () => {
  const paginas = [...fs.readdirSync(PUB).filter((n) => n.endsWith('.html')).map((n) => path.join(PUB, n)),
    path.join(PAINEL, 'index.html'), path.join(PAINEL, 'login.html')];
  for (const arq of paginas) {
    const t = fs.readFileSync(arq, 'utf8');
    const primeiro = t.indexOf('<script');
    assert.ok(t.startsWith('<script src="/ds/tema.js"></script>', primeiro), `${arq}: o primeiro script não é o tema.js`);
    for (const css of ['rel="stylesheet"', '<style']) {
      const i = t.indexOf(css);
      assert.ok(i < 0 || i > primeiro, `${arq}: CSS antes do tema.js`);
    }
  }
});

// Especificidade [ids, classes/atributos/pseudo-classes, elementos] dos seletores simples usados aqui.
function peso(seletor) {
  const s = seletor.replace(/:not\(([^)]*)\)/g, ' $1');
  const meio = (s.match(/\[[^\]]*\]|\.[\w-]+|:(?!not)[a-z-]+/g) || []).length;
  return meio * 100 + (s.match(/(^|\s)[a-z]+/g) || []).length;
}

test('marca.css ganha dos blocos de tema (claro, classico, auto e escuro)', () => {
  const dir = pastaTemp('tema-marca');
  fs.writeFileSync(path.join(dir, 'marca.json'), JSON.stringify({ cores: { 'cor-fundo': '#111122' }, cores_escuro: { 'cor-fundo': '#221111' } }));
  const css = criarMarca({ dir, padraoJson: path.join(__dirname, '..', 'marca-padrao.json'), padraoDir: path.join(PUB, 'ds', 'marca-padrao'), log: () => {} }).css();
  const claro = /^(html:root:not\(\[data-tema="escuro"\]\))\{/m.exec(css)[1];
  const escuro = /^(html\[data-tema="escuro"\]:root)\{/m.exec(css)[1];
  const tokens = ler('ds/tokens.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const blocos = [...tokens.matchAll(/^((?:(?::root|html\[data-tema="[a-z]+"\]),?\s*)+)\{/gm)].flatMap((m) => m[1].split(',').map((x) => x.trim()));
  assert.ok(blocos.includes('html[data-tema="auto"]') && blocos.includes('html[data-tema="classico"]'));
  for (const b of blocos) {
    assert.ok(peso(claro) > peso(b), `${claro} precisa ganhar de ${b}`);
    assert.ok(peso(escuro) > peso(b), `${escuro} precisa ganhar de ${b}`);
  }
});

test('marca: os quatro temas valem, a barra usa o fundo do tema e respeita a cor da marca', () => {
  const de = (json) => {
    const dir = pastaTemp('tema-cor');
    fs.writeFileSync(path.join(dir, 'marca.json'), JSON.stringify(json));
    const m = criarMarca({ dir, padraoJson: path.join(__dirname, '..', 'marca-padrao.json'), padraoDir: path.join(PUB, 'ds', 'marca-padrao'), log: () => {} });
    return m.html('{{MARCA_TEMA}} {{MARCA_COR_TEMA}}');
  };
  assert.equal(de({}), 'claro #fcfcfc');
  assert.equal(de({ tema: 'classico' }), 'classico #f3f5f8');
  assert.equal(de({ tema: 'escuro' }), 'escuro #101010');
  assert.equal(de({ tema: 'auto' }), 'auto #fcfcfc');
  assert.equal(de({ tema: 'roxo' }), 'claro #fcfcfc');
  assert.equal(de({ cores: { 'cor-fundo': '#112233' } }), 'claro #112233');
  assert.equal(de({ tema: 'escuro', cores: { 'cor-fundo': '#112233' } }), 'escuro #101010');
  assert.equal(de({ tema: 'escuro', cores_escuro: { 'cor-fundo': '#221111' } }), 'escuro #221111');
});

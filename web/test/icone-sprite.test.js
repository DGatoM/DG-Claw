'use strict';
// dsIcone usa o sprite embutido quando o painel isolado o declarou (window.DS_SPRITE = ''), para o navegador não tentar o
// sprite externo, que a origem opaca do iframe não carrega.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const codigo = fs.readFileSync(path.join(__dirname, '..', 'public', 'ds', 'icone.js'), 'utf8');
const carrega = (extra) => { const window = Object.assign({}, extra); vm.runInNewContext(codigo, { window }); return window; };

test('dsIcone: sem sprite embutido aponta para /ds/icones.svg', () => {
  assert.match(carrega().dsIcone('lock'), /<use href="\/ds\/icones\.svg#i-lock"\/>/);
});

test('dsIcone: com o sprite embutido declarado gera href interno', () => {
  const w = carrega({ DS_SPRITE: '' });
  assert.match(w.dsIcone('lock'), /<use href="#i-lock"\/>/);
  assert.doesNotMatch(w.dsIcone('lock'), /icones\.svg/);
});

test('sprite-inline declara o sprite embutido', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', '..', 'panel', 'public', 'js', 'sprite-inline.js'), 'utf8');
  assert.match(s, /globalThis\.DS_SPRITE = '';/);
});

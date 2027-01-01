'use strict';
// Regressão: o cartão das telas de entrada era centralizado pela altura da janela, e no celular cada mudança de altura
// (barra de endereço, degraus do teclado, barra de sugestões) movia os campos, com a senha podendo ficar atrás do teclado.
require('./pasta-temporaria');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLICO = path.join(__dirname, '..', 'public');
const ler = (nome) => fs.readFileSync(path.join(PUBLICO, nome), 'utf8');
const semComentario = (css) => css.split('/*').map((p, i) => (i ? p.slice(p.indexOf('*/') + 2) : p)).join('');

// separa as regras soltas dos blocos @media, contando chaves
function separa(css) {
  const t = semComentario(css);
  const blocos = [];
  let fora = '';
  let i = 0;
  for (let ini = t.indexOf('@media'); ini >= 0; ini = t.indexOf('@media', i)) {
    const abre = t.indexOf('{', ini);
    let fim = abre + 1;
    for (let nivel = 1; nivel > 0 && fim < t.length; fim++) nivel += t[fim] === '{' ? 1 : t[fim] === '}' ? -1 : 0;
    fora += t.slice(i, ini);
    blocos.push({ condicao: t.slice(ini, abre), corpo: t.slice(abre + 1, fim - 1) });
    i = fim;
  }
  return { fora: fora + t.slice(i), blocos };
}

test('as telas de entrada pedem que o teclado encolha a página', () => {
  for (const nome of ['login.html', 'primeiro-acesso.html', 'trocar-senha.html']) {
    const meta = ler(nome).split('\n').find((l) => l.includes('name="viewport"'));
    assert.ok(meta.includes('interactive-widget=resizes-content'), nome);
  }
});

test('login.css: em aparelho de toque o cartão fica preso no alto', () => {
  const toque = separa(ler('login.css')).blocos.filter((b) => b.condicao.includes('pointer:coarse'));
  const geral = toque.find((b) => b.condicao.trim() === '@media (pointer:coarse)' && b.corpo.includes('body{'));
  assert.ok(geral && geral.corpo.includes('align-items:flex-start'), 'body preso no alto');
  assert.ok(geral.corpo.includes('padding-top:'), 'recuo fixo no alto');
  assert.ok(toque.some((b) => b.condicao.includes('min-device-height:1000px') && b.corpo.includes('padding-top:96px')));
  assert.ok(toque.some((b) => b.condicao.includes('max-device-height:999px')));
});

test('regras de toque não dependem da altura da janela, que muda com o teclado', () => {
  for (const nome of ['login.css', 'trocar-senha.css']) {
    for (const b of separa(ler(nome)).blocos.filter((x) => x.condicao.includes('pointer:coarse'))) {
      assert.ok(!b.condicao.split('device-height').join('').includes('height'), `${nome}: media por height em ${b.condicao}`);
      assert.doesNotMatch(b.corpo, /\d[dsl]?vh/, `${nome}: unidade de altura da janela em ${b.condicao}`);
    }
  }
});

test('trocar-senha.css: nome de marca comprido quebra em vez de passar por baixo do Tutorial', () => {
  const baixa = separa(ler('trocar-senha.css')).blocos.find((b) => b.condicao.includes('max-device-height:999px'));
  assert.ok(baixa.corpo.includes('.marca-nome{min-width:0;overflow-wrap:anywhere}'));
});

test('login.css: no computador o cartão continua centralizado', () => {
  const { fora } = separa(ler('login.css'));
  const ini = fora.indexOf('\nbody{');
  const corpo = fora.slice(ini, fora.indexOf('}', ini));
  for (const regra of ['display:flex', 'align-items:center', 'justify-content:center', 'min-height:100dvh']) {
    assert.ok(corpo.includes(regra), regra);
  }
  assert.ok(!fora.includes('align-items:flex-start'), 'prender no alto só vale dentro de @media');
});

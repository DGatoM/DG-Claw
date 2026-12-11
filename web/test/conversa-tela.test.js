'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const T = require('../public/conversa-tela');
const pub = (n) => fs.readFileSync(path.join(__dirname, '..', 'public', n), 'utf8');

test('o modo da Tela só liga dentro de um quadro, com embutida=1 E contexto=tela', () => {
  assert.equal(T.ehModoTela('?embutida=1&contexto=tela', true), true);
  assert.equal(T.ehModoTela('?contexto=tela&embutida=1&x=2', true), true);
  assert.equal(T.ehModoTela('?embutida=1&contexto=tela', false), false, 'aba própria com os parâmetros: tudo à mostra');
  assert.equal(T.ehModoTela('?embutida=1', true), false);
  assert.equal(T.ehModoTela('?contexto=tela', true), false);
  assert.equal(T.ehModoTela('?embutida=0&contexto=tela', true), false);
  assert.equal(T.ehModoTela('?embutida=1&contexto=outro', true), false);
  assert.equal(T.ehModoTela('', true), false);
  assert.equal(T.ehModoTela(undefined, true), false);
});

test('o aviso de ocupado só sai quando o estado muda', () => {
  assert.equal(T.deveAvisar(null, false), true, 'o primeiro estado sempre sai');
  assert.equal(T.deveAvisar(null, true), true);
  assert.equal(T.deveAvisar(false, false), false);
  assert.equal(T.deveAvisar(true, true), false);
  assert.equal(T.deveAvisar(false, true), true);
  assert.equal(T.deveAvisar(true, false), true);
  assert.equal(T.deveAvisar(false, undefined), false, 'valor que não é booleano não vira aviso');
  assert.equal(T.deveAvisar(false, 'sim'), false);
});

test('fora de um quadro o módulo fica inativo e não manda nada', () => {
  assert.equal(T.ativo, false);
  T.avisaOcupado(true);
});

test('login de cima leva a página de cima no next, nunca o quadro', () => {
  assert.equal(T.urlLoginDeCima('/p/ana/', '?aba=tela'), '/login?next=' + encodeURIComponent('/p/ana/?aba=tela'));
  assert.equal(T.urlLoginDeCima('//evil.com', ''), '/login?next=' + encodeURIComponent('/'));
});

test('só links de telas do app, da mesma origem, navegam a janela de cima', () => {
  const o = 'https://x.exemplo';
  const b = o + '/a/ana?embutida=1&contexto=tela';
  assert.equal(T.destinoDeCima('/mesa', b, o), '/mesa');
  assert.equal(T.destinoDeCima('/lembretes?x=1', b, o), '/lembretes?x=1');
  assert.equal(T.destinoDeCima('/a/bob', b, o), '/a/bob');
  assert.equal(T.destinoDeCima('/api/v1/media/abc', b, o), null, 'mídia segue o visor');
  assert.equal(T.destinoDeCima('https://outro.site/mesa', b, o), null);
  assert.equal(T.destinoDeCima('//outro.site/mesa', b, o), null);
  assert.equal(T.destinoDeCima('#topo', b, o), null);
  assert.equal(T.destinoDeCima('/mesaX', b, o), null);
});

test('a página carrega o script e o CSS novos, e o conversa.js manda tela:true só no modo ativo', () => {
  const html = pub('conversa.html');
  assert.ok(html.indexOf('/conversa-tela.js') < html.indexOf('/conversa.js"'), 'o módulo carrega antes do conversa.js');
  assert.match(html, /href="\/conversa-tela\.css"/);
  assert.match(pub('conversa.js'), /DGConversaTela\.ativo\) corpo\.tela = true/);
  const css = pub('conversa-tela.css');
  for (const alvo of ['#cabecalho', '#menuPonto', '#trocaBaixo']) assert.ok(css.includes('html.conversa-na-tela ' + alvo), alvo);
});

'use strict';
// Regressão: a troca de senha carregava o tour.js sem nenhum CSS da visita guiada, e a explicação saía ao lado do formulário.
require('./pasta-temporaria');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLICO = path.join(__dirname, '..', 'public');
const ler = (nome) => fs.readFileSync(path.join(PUBLICO, nome), 'utf8');
// folha citada dentro de comentário não é carregada pelo navegador
const semComentario = (html) => html.split('<!--').map((p, i) => (i ? p.split('-->').slice(1).join('-->') : p)).join('');
const lerPagina = (nome) => semComentario(ler(nome));

test('toda página com visita guiada carrega o estilo dela', () => {
  const paginas = fs.readdirSync(PUBLICO).filter((n) => n.endsWith('.html') && lerPagina(n).includes('src="/tour.js"'));
  assert.ok(paginas.includes('trocar-senha.html'));
  for (const pagina of paginas) {
    const folhas = lerPagina(pagina).split('href="/').slice(1).map((p) => p.slice(0, p.indexOf('"')))
      .filter((n) => n.endsWith('.css') && fs.existsSync(path.join(PUBLICO, n)));
    const css = folhas.map(ler).join('\n');
    for (const id of ['#tourFundo', '#tourLuz', '#tourCaixa']) {
      assert.ok(css.includes(`${id}{position:fixed`), `${pagina}: falta a regra de ${id}`);
    }
  }
});

test('troca de senha: os botões da visita não herdam o tamanho nem a exibição dos botões do login', () => {
  const css = ler('trocar-senha.css');
  assert.ok(css.includes('#tourCaixa button{width:auto;margin-top:0;'));
  assert.ok(css.includes('#tourCaixa button[hidden]{display:none}'));
});

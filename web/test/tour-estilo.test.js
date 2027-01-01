'use strict';
// Regressão: a troca de senha carregava o tour.js sem nenhum CSS da visita guiada, e a explicação saía ao lado do formulário.
require('./pasta-temporaria');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// o que está comentado não vale para o navegador
const ler = (nome, abre, fecha) => fs.readFileSync(path.join(__dirname, '..', 'public', nome), 'utf8')
  .split(abre).map((p, i) => (i ? p.split(fecha).slice(1).join(fecha) : p)).join('');

test('troca de senha: a visita guiada tem estilo, e os botões dela não seguem os do login', () => {
  const html = ler('trocar-senha.html', '<!--', '-->');
  assert.ok(html.includes('src="/tour.js"') && html.includes('href="/trocar-senha.css"'));
  const css = ler('trocar-senha.css', '/*', '*/');
  for (const regra of ['#tourFundo{position:fixed', '#tourLuz{position:fixed', '#tourCaixa{position:fixed',
    '#tourCaixa button{width:auto;margin-top:0;', '#tourCaixa button[hidden]{display:none}']) {
    assert.ok(css.includes(regra), `falta ${regra}`);
  }
});

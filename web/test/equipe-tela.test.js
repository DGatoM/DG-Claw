'use strict';
// A tela /equipe: casca, tutorial, celular e texto sempre por textContent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../public/menu-lado');

const pub = (n) => fs.readFileSync(path.join(__dirname, '../public', n), 'utf8');

test('equipe.html: viewport sem zoom, casca, tutorial e scripts na ordem certa', () => {
  const h = pub('equipe.html');
  assert.match(h, /maximum-scale=1, user-scalable=no/);
  assert.match(h, /<script src="\/sem-zoom\.js">/);
  assert.ok(h.indexOf('/tour.js') < h.indexOf('/casca.js') && h.indexOf('/casca.js') < h.indexOf('/equipe.js'));
  assert.match(h, /data-eq="ajuda" data-secao="pessoas"/);
  assert.match(h, /data-eq="ajuda" data-secao="form"/);
  assert.match(h, /data-eq="ajuda" data-secao="funcoes"/);
});

test('equipe.js: nada do servidor entra por innerHTML, e todo passo do tutorial responde o que é, como e por quê', () => {
  const j = pub('equipe.js');
  assert.doesNotMatch(j, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(j, /DGCasca\.monta\(\{ pagina: 'equipe'/);
  const passos = j.match(/\{ alvo: [^}]*?porque: '[^']*'|\{ alvo: [^}]*?porque: [^}]*?\}/g) || [];
  assert.ok(passos.length >= 6, `só achei ${passos.length} passos`);
  for (const p of passos) for (const c of ['titulo', 'oque', 'como', 'porque']) assert.match(p, new RegExp(c + ':'), p.slice(0, 60));
  assert.match(j, /faixa\.instalar\(d\.texto\)/, 'Pedir ao Admin abre a conversa do Admin com o texto, sem enviar');
});

test('equipe.js: o desligamento mostra as contas de IA e os avisos, e o convite sem e-mail se vê uma vez', () => {
  const j = pub('equipe.js');
  assert.match(j, /d\.contas_de_ia/);
  assert.match(j, /d\.avisos/);
  assert.match(j, /\/convite'/);
  assert.match(j, /refazer_vinculo/);
  assert.doesNotMatch(j, /senha_temporaria/, 'a tela mostra o texto do convite, nunca monta a senha por conta própria');
});

test('equipe.css: celular sem rolagem horizontal, alvos de toque e campos de 16 px', () => {
  const c = pub('equipe.css');
  assert.match(c, /@media \(max-width:820px\)/);
  assert.match(c, /display:none/, 'o cabeçalho da tabela some no celular');
  assert.match(c, /\.eq-btn\{[^}]*min-height:44px/);
  assert.match(c, /\.eq-ajuda\{width:36px;height:36px/);
  assert.match(c, /\.eq-campo input,\.eq-campo select\{[^}]*font-size:16px/);
  assert.match(c, /overflow-wrap:anywhere/);
});

test('menu: Equipe fica no grupo Segurança, só para o dono, e o sw guarda os arquivos', () => {
  assert.equal(M.chaveDoHref('/equipe'), 'equipe');
  assert.equal(M.grupoDaChave('equipe'), 'seguranca');
  assert.equal(M.LINK_EQUIPE.href, '/equipe');
  const chaves = (colab) => M.montaItens({ id: 'ana', tipo: 'agente', tem_painel: false }, colab).map((i) => i.chave);
  assert.ok(chaves(false).includes('equipe'));
  assert.ok(!chaves(true).includes('equipe'));
  assert.match(pub('sw.js'), /'\/equipe\.js', '\/equipe\.css'/);
});

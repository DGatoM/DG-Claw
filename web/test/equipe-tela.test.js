'use strict';
// A tela /equipe: casca, tutorial, celular e texto sempre por textContent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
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
  assert.doesNotMatch(j, /pedido-ao-admin|faixa\.instalar|Pedir ao Admin/, 'a Equipe não escreve pedido ao Admin');
});

test('equipe.js: o desligamento mostra a orientação, e religar é um botão próprio', () => {
  const j = pub('equipe.js');
  assert.match(j, /d\.orientacao/);
  assert.match(j, /Ligar ao agente atual/);
  assert.match(j, /religar-agente/);
  assert.doesNotMatch(j, /refazer_vinculo|convite|senha_temporaria/, 'a tela não pede nem mostra convite');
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

/** DOM de mentira, só com o que o formulário usa; devolve o corpo que a tela mandou no PATCH depois de \`mexe\`. */
async function corpoDoPatch(pessoa, mexe) {
  const no = (tag) => ({
    tag, filhos: [], value: '', checked: false, hidden: false, textContent: '', ouvintes: {},
    append(...f) { this.filhos.push(...f); }, replaceChildren(...f) { this.filhos = f; },
    addEventListener(t, fn) { this.ouvintes[t] = fn; }, setAttribute() {}, focus() {}, scrollIntoView() {},
    querySelectorAll() { return todos(this).filter((x) => x.tag === 'input' && x.checked); },
  });
  const todos = (n) => (n && n.filhos ? n.filhos.flatMap((f) => [f, ...todos(f)]) : []);
  const ids = {};
  const document = { getElementById: (id) => ids[id] || (ids[id] = no('div')), createElement: no, createTextNode: (t) => ({ textContent: t }), addEventListener() {}, querySelector: () => null };
  const enviados = [];
  const dados = {
    ok: true, pessoas: [pessoa], funcoes: [{ id: 'outro', nome: 'Outro', integracoes: [] }],
    integracoes_catalogo: [{ id: 'gmail', nome: 'Gmail' }, { id: 'crm', nome: 'CRM' }], agentes: [{ id: 'bob', nome: 'Bob', instancia: 'i:bob-1' }],
  };
  const fetch = async (url, o) => {
    if (o.method === 'PATCH') enviados.push(JSON.parse(o.body));
    return { ok: true, status: 200, json: async () => dados };
  };
  vm.runInNewContext(pub('equipe.js'), { document, fetch, window: { DGCasca: { monta() {} } }, location: {} });
  const espera = () => new Promise((r) => setImmediate(r));
  await espera();
  todos(ids.eqCorpo).find((x) => x.tag === 'button' && x.textContent === 'Editar').ouvintes.click();
  const campos = todos(ids.eqForm);
  const inputs = campos.filter((x) => x.tag === 'input');
  const selects = campos.filter((x) => x.tag === 'select');
  mexe({ nome: inputs[0], agente: selects[2], marca: (id) => inputs.find((x) => x.type === 'checkbox' && x.value === id) });
  await ids.eqForm.onsubmit({ preventDefault() {} });
  await espera();
  return enviados[0];
}

test('equipe.js: religar envia o agente e a instância mostrados', () => {
  assert.match(pub('equipe.js'), /religar-agente', \{ agente: p\.agente, instancia: p\.instancia_atual \}/);
});

test('equipe.js: editar manda só o que mudou e preserva o que o formulário não representa', async () => {
  const pessoa = {
    id: 'aB3dE5gH7jKl', nome: 'Maria', email: 'maria@x.com', funcao: 'outro', funcao_nome: 'Outro', motor: 'claude', motor_nome: 'Claude',
    agente: 'sumiu', agente_nome: null, integracoes_extra: ['gmail', 'sistema-proprio'], desligado_em: null,
    estado: { codigo: 'sem_agente', texto: 'Sem agente', detalhe: null }, integracoes: [], falta: [],
  };
  const igual = (a, b) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b);
  igual(await corpoDoPatch(pessoa, (f) => { f.nome.value = 'Maria S.'; }), { nome: 'Maria S.' });
  igual(await corpoDoPatch(pessoa, (f) => { f.marca('crm').checked = true; }), { integracoes_extra: ['gmail', 'crm', 'sistema-proprio'] });
  igual(await corpoDoPatch(pessoa, (f) => { f.agente.value = ''; }), { agente: null });
  igual(await corpoDoPatch(pessoa, (f) => { f.agente.value = 'bob'; }), { agente: 'bob', instancia: 'i:bob-1' });
});

test('equipe.js: salvar funções manda a revisão lida ao abrir, e o conflito oferece recarregar sem apagar o digitado', () => {
  const j = pub('equipe.js');
  assert.match(j, /est\.revisao = est\.dados\.funcoes_revisao/);
  assert.match(j, /funcoes: est\.funcoes, revisao: est\.revisao/);
  assert.match(j, /catalogo_mudou'\) \{ est\.conflito = true; desenhaFuncoes\(\); \}/);
  assert.match(j, /Recarregar funções/);
});

test('tela: não afirma nada sobre login ou acesso, e aponta onde conferir', () => {
  const j = pub('equipe.js');
  assert.doesNotMatch(j, /Já entrou|Ainda sem login|senha temporária|pronta\(o\) para trabalhar|p\.colaborador/);
  assert.match(j, /Nenhuma pendência medida aqui/);
  const h = pub('equipe.html');
  assert.match(h, /O acesso ao painel é conferido em <a href="\/colaboradores">Colaboradores<\/a>/);
  assert.match(h, /<a href="\/conectar">Conectar conta<\/a>/);
});

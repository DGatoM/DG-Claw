'use strict';
// Pop-up do + da conversa (public/anexos-menu.js), rodando sobre um DOM mínimo.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ler = (n) => fs.readFileSync(path.join(__dirname, '..', 'public', n), 'utf8');

function elemento(tag, doc) {
  const e = {
    tag, hidden: false, style: {}, getBoundingClientRect: () => ({ top: 150 }), filhos: [], dataset: {}, atributos: {}, ouvintes: {}, cliques: 0,
    setAttribute(n, v) { this.atributos[n] = String(v); },
    addEventListener(ev, fn) { (this.ouvintes[ev] = this.ouvintes[ev] || []).push(fn); },
    emite(ev, dados) { (this.ouvintes[ev] || []).forEach((fn) => fn(dados || { preventDefault() {} })); },
    click() { this.cliques++; this.emite('click'); },
    focus() { doc.activeElement = this; },
    append(...f) { this.filhos.push(...f); },
    appendChild(f) { this.filhos.push(f); },
    after(f) { doc.criados.push(f); },
    contains(x) { return this.filhos.includes(x); },
    querySelectorAll() { return this.filhos.filter((f) => f.tag === 'button' && !f.hidden); },
  };
  return e;
}

function monta({ semBotao = false, ponteiroFino = false } = {}) {
  const doc = { criados: [], activeElement: null, ouvintes: {} };
  const linha = elemento('div', doc);
  const botao = elemento('button', doc);
  botao.parentElement = linha;
  const porId = { btnAnexo: semBotao ? null : botao, arquivo: elemento('input', doc), entrada: elemento('textarea', doc) };
  porId.arquivo.id = 'arquivo';
  doc.getElementById = (id) => porId[id] || null;
  doc.createElement = (tag) => elemento(tag, doc);
  doc.addEventListener = (ev, fn) => { doc.ouvintes[ev] = fn; };
  const anexados = [], avisos = [];
  const janela = { addEventListener() {}, matchMedia: () => ({ matches: ponteiroFino }) };
  vm.runInNewContext(ler('anexos-menu.js'), {
    window: janela, document: doc, navigator: { userAgent: 'teste' }, matchMedia: janela.matchMedia,
    console: { warn: (m) => avisos.push(m), error: (m) => avisos.push(m) },
  });
  const menu = linha.filhos.find((f) => f.id === 'menuAnexo');
  return { doc, botao, porId, menu, anexados, recebe: (f) => anexados.push(f), avisos, api: janela.DGAnexosMenu };
}

const itens = (menu) => menu.filhos.filter((f) => f.tag === 'button');

test('pop-up do +: quatro itens, abre e fecha, e o item abre o seletor dele', () => {
  const { botao, porId, menu, api } = monta();
  assert.deepEqual(itens(menu).map((b) => b.dataset.anexo), ['arquivoCamera', 'arquivoFotos', 'arquivoVideos', 'arquivo']);
  assert.equal(menu.hidden, true);
  api.alterna(false);
  assert.equal(api.aberto(), true);
  assert.equal(botao.atributos['aria-expanded'], 'true');
  itens(menu)[3].emite('click');
  assert.equal(porId.arquivo.cliques, 1);
  assert.equal(api.aberto(), false);
  api.alterna(false);
  api.alterna(false);
  assert.equal(api.aberto(), false);
});

test('pop-up do +: o arquivo escolhido vai para a função passada em alterna e o input é limpo', () => {
  const { doc, anexados, recebe, api } = monta();
  api.alterna(false, recebe);
  const fotos = doc.criados.find((i) => i.id === 'arquivoFotos');
  assert.equal(fotos.multiple, true);
  fotos.files = [{ name: 'a.png' }];
  fotos.value = 'a.png';
  fotos.emite('change');
  assert.equal(anexados[0][0].name, 'a.png');
  assert.equal(fotos.value, '');
});

test('pop-up do +: Enter no campo com o pop-up aberto não chega ao envio; fechado, chega', () => {
  const { doc, porId, api, recebe } = monta();
  const tecla = () => {
    const ev = { key: 'Enter', barrado: 0, preventDefault() { this.barrado++; }, stopPropagation() { this.barrado++; } };
    doc.ouvintes.keydown(ev);
    return ev.barrado;
  };
  doc.activeElement = porId.entrada;
  assert.equal(tecla(), 0);
  api.alterna(false, recebe);
  assert.equal(tecla(), 2);
  assert.equal(api.aberto(), true);
  doc.activeElement = doc.criados[0];
  assert.equal(tecla(), 0);
});

test('pop-up do +: a altura não passa do espaço acima do campo', () => {
  const { menu, api, recebe } = monta();
  api.alterna(false, recebe);
  assert.equal(menu.style.maxHeight, '134px');
  assert.match(ler('forma.css'), /\.anx-menu\{[^}]*overflow-y:auto/);
});

test('pop-up do +: o aviso da anonimização só some com a certeza de que ela está desligada', () => {
  const { menu, api, recebe } = monta();
  const nota = menu.filhos.find((f) => f.className === 'anx-nota');
  assert.equal(menu.atributos['aria-describedby'], nota.id);
  for (const [avisa, escondida, texto] of [[undefined, false, /Não deu para confirmar/], ['duvida', false, /Não deu para confirmar/], ['ligada', false, /não lê fotos/], ['desligada', true, /./]]) {
    api.alterna(false, recebe, avisa);
    assert.equal(nota.hidden, escondida, String(avisa));
    assert.match(nota.textContent, texto);
    api.fecha();
  }
});

// roda o trecho real do conversa.js que lê a configuração, com respostas controladas
function montaConfig() {
  const c = ler('conversa.js');
  const i = c.indexOf('let anonLigado = false;');
  const trecho = c.slice(i, c.indexOf('})();\n', i) + 6);
  const pedidos = [], ouvintes = {}, selo = { hidden: true }, conta = { fechou: 0 };
  const doc = { visibilityState: 'visible', addEventListener: (ev, fn) => { ouvintes[ev] = fn; } };
  const ctx = { $: () => selo, AGENTE: { id: 'ana' }, window: { DGMenuLado: { comAgente: (h) => h }, DGAnexosMenu: { fecha() { conta.fechou++; } } }, document: doc, render() {}, console: { warn() {} },
    fetch: () => new Promise((ok, erro) => pedidos.push({ ok: (status, d) => ok({ ok: status === 200, status, json: async () => d }), erro })) };
  vm.runInNewContext(trecho + '\nthis.estado = () => anonEstado; this.vistos = anonVistos;', ctx);
  return { pedidos, selo, conta, vistos: ctx.vistos, volta: () => ouvintes.visibilitychange(), estado: ctx.estado, espera: () => new Promise((r) => setImmediate(r)) };
}

test('conversa: o selo de anonimização só aparece com a resposta mais recente do servidor', async () => {
  const t = montaConfig();
  assert.equal(t.estado(), 'duvida');
  t.pedidos[0].ok(200, { config: { ligado: true } }); await t.espera();
  assert.deepEqual([t.estado(), t.selo.hidden], ['ligada', false]);
  t.vistos.set('1', 'texto com dados reais');
  const fechou = t.conta.fechou;
  t.volta();
  assert.equal(t.conta.fechou, fechou + 1, 'o menu aberto fecha ao reler a configuração');
  assert.deepEqual([t.estado(), t.selo.hidden], ['duvida', true], 'some durante a consulta');
  t.pedidos[1].ok(503, { erro: 'x' }); await t.espera();
  assert.deepEqual([t.estado(), t.selo.hidden], ['duvida', true], 'erro não devolve o selo antigo');
  t.volta(); t.volta();
  t.pedidos[3].ok(200, { config: { ligado: false } }); await t.espera();
  t.pedidos[2].ok(200, { config: { ligado: true } }); await t.espera();
  assert.deepEqual([t.estado(), t.selo.hidden], ['desligada', true], 'a resposta antiga não vale');
  assert.equal(t.vistos.size, 0, 'desligar apaga o que foi revelado');
  t.volta(); t.pedidos[4].ok(403, null); await t.espera();
  assert.equal(t.estado(), 'duvida');
});

test('anonimização: a tela e os dois tutoriais dizem o limite do filtro com a mesma frase', () => {
  const frase = 'O filtro só lê documentos com texto. Fotos, vídeos, áudios e formatos sem leitor instalado são bloqueados, ou vão como estão se a opção "Enviar assim mesmo" estiver ligada neste agente. O arquivo sobe para o servidor ao ser escolhido, antes de você tocar em Enviar.';
  for (const f of ['conversa.js', 'anonimizar.js', 'anonimizar.html']) assert.ok(ler(f).includes(frase), f);
});

test('pop-up do +: sem câmera no computador; sem o botão na página, avisa e não monta', () => {
  assert.equal(itens(monta({ ponteiroFino: true }).menu)[0].hidden, true);
  const sem = monta({ semBotao: true });
  assert.equal(sem.api, undefined);
  assert.equal(sem.avisos.length, 1);
});

test('conversa: o + abre o pop-up, cancela a gravação e, sem o script, abre o seletor direto', () => {
  const c = ler('conversa.js');
  assert.match(c, /if \(gravando\) \{ cancelaGravacao\(\); return; \}/);
  assert.ok(c.includes('window.DGAnexosMenu.alterna(ev.detail === 0, anexaArquivos, anonEstado)'));
  assert.match(c, /if \(anonEstado === 'desligada' \|\| confirm\([^)]*\)\) inputArquivo\.click\(\);/);
  const h = ler('conversa.html');
  assert.ok(h.indexOf('src="/anexos-menu.js"') > h.indexOf('src="/conversa.js'), 'anexos-menu.js vem depois do conversa.js');
});

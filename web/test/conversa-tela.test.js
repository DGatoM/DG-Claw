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

test('não existe mais o protocolo de visibilidade: o painel remove o quadro em vez de escondê-lo', () => {
  assert.equal(T.visibilidadeDaMensagem, undefined);
  assert.equal(T.visivel, undefined);
  assert.equal(T.TIPO_VISIVEL, undefined);
  for (const arq of ['conversa-tela.js', 'conversa.js']) {
    const js = pub(arq);
    assert.ok(!/tela-visivel/.test(js), arq + ' não fala mais dgclaw:tela-visivel');
    assert.ok(!/conversaVisivelNaTela|DGConversaTelaAoEsconder|descartaPedidoMic/.test(js), arq);
  }
  assert.ok(!/tela-visivel/.test(fs.readFileSync(path.join(__dirname, '..', '..', 'panel', 'public', 'js', 'tela.js'), 'utf8')));
});

function armazemFalso() {
  const m = new Map();
  return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

test('rascunho: chave por agente, guarda, restaura e apaga quando o campo esvazia', () => {
  assert.equal(T.chaveRascunho('/a/ana'), 'dgclaw:tela-rascunho:ana');
  assert.equal(T.chaveRascunho('/a/meu-agente_2/'), 'dgclaw:tela-rascunho:meu-agente_2');
  assert.equal(T.chaveRascunho('/mesa'), null);
  assert.equal(T.chaveRascunho(''), null);
  assert.notEqual(T.chaveRascunho('/a/ana'), T.chaveRascunho('/a/bob'), 'cada agente tem o seu');
  const arm = armazemFalso(), k = T.chaveRascunho('/a/ana');
  assert.equal(T.lerRascunho(arm, k), '');
  T.guardaRascunho(arm, k, 'texto pela metade');
  assert.equal(T.lerRascunho(arm, k), 'texto pela metade');
  assert.deepEqual([...arm.m.entries()], [[k, 'texto pela metade']], 'só o texto é guardado');
  T.guardaRascunho(arm, k, '');
  assert.equal(arm.m.has(k), false, 'campo vazio (enviado) apaga o rascunho');
  assert.equal(T.lerRascunho(arm, k), '');
});

test('rascunho: sem armazenamento, sem chave ou com armazenamento quebrado não derruba a conversa', () => {
  const avisos = [];
  const antes = console.warn; console.warn = (...a) => avisos.push(a.join(' '));
  try {
    T.guardaRascunho(null, 'k', 'x'); T.guardaRascunho(armazemFalso(), null, 'x');
    assert.equal(T.lerRascunho(null, 'k'), '');
    const quebrado = { getItem() { throw new Error('bloqueado'); }, setItem() { throw new Error('cheio'); }, removeItem() { throw new Error('bloqueado'); } };
    T.guardaRascunho(quebrado, 'k', 'x');
    assert.equal(T.lerRascunho(quebrado, 'k'), '');
  } finally { console.warn = antes; }
  assert.equal(avisos.length, 2, 'cada falha real explica o que houve');
});

test('rascunho: o conversa.js apaga depois da entrega, e o módulo grava a cada digitação', () => {
  const js = pub('conversa.js');
  const trecho = js.slice(js.indexOf('const ficou = entregue(pend, d);'));
  assert.match(trecho.slice(0, 400), /DGConversaTela\.sincronizaRascunho\(\)/);
  const mod = pub('conversa-tela.js');
  assert.match(mod, /addEventListener\('input'/);
  assert.match(mod, /sessionStorage/);
  assert.equal(typeof T.sincronizaRascunho, 'function');
  T.sincronizaRascunho();   // fora do quadro não faz nada
});

test('conversa.js: /vendo, /lido e o microfone seguem a conversa normal, sem depender do painel; irParaLogin está no escopo de topo', () => {
  const js = pub('conversa.js');
  for (const f of ['avisaVendo', 'avisaAbriu']) {
    const trecho = js.slice(js.indexOf('function ' + f + '('));
    assert.match(trecho.slice(0, 300), /visibilityState/, f);
  }
  // irParaLogin no topo do arquivo: a posição da declaração vem antes de boot e sem recuo
  const decl = js.search(/^function irParaLogin\(/m);
  assert.ok(decl >= 0, 'declarada sem recuo, no escopo de topo');
  assert.ok(decl < js.indexOf('async function boot()'), 'antes do boot');
  assert.ok(decl < js.indexOf('function iniciaTela('), 'fora do iniciaTela');
  assert.equal((js.match(/function irParaLogin\(/g) || []).length, 1);
});

test('o CSS embutido esconde o cabeçalho, mas deixa o botão do olho (modo sigilo) à mostra', () => {
  const css = pub('conversa-tela.css');
  const regras = css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').map((r) => r.trim()).filter(Boolean);
  const escondidos = regras.filter((r) => /display:\s*none/.test(r)).map((r) => r.split('{')[0]).join(',');
  assert.ok(!/#btnSigilo/.test(escondidos.replace(/:not\(#btnSigilo\)/g, '')), 'nenhuma regra esconde #btnSigilo');
  assert.ok(!/#cabecalho\s*(,|$)/.test(escondidos.replace(/\s+/g, ' ').trim().replace(/#cabecalho > :not\(\.ferr\)/g, '')), '#cabecalho inteiro não pode ser escondido');
  assert.match(escondidos, /#tools > :not\(#btnSigilo\)/, 'só os outros botões de #tools somem');
  assert.match(escondidos, /#cabecalho > :not\(\.ferr\)/, 'o resto do cabeçalho some, menos o grupo que guarda #tools');
});

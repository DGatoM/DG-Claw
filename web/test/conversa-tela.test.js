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
  assert.ok(html.indexOf('/conversa-tela.js') < html.indexOf('/conversa.js?v='), 'o módulo carrega antes do conversa.js');
  assert.match(html, /href="\/conversa-tela\.css"/);
  assert.match(pub('conversa.js'), /if \(NA_TELA\) corpo\.tela = true/);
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

test('conversa.js: tela:true vem da URL, e sem o módulo o envio é bloqueado com aviso que não se silencia', () => {
  const js = pub('conversa.js');
  assert.match(js, /NA_TELA = window\.self !== window\.top && \(q => q\.get\('embutida'\) === '1' && q\.get\('contexto'\) === 'tela'\)\(new URLSearchParams\(location\.search\)\)/);
  assert.ok(!/DGConversaTela\.ativo\) corpo\.tela/.test(js), 'tela:true não depende mais do módulo');
  assert.match(js, /if \(!window\.DGConversaTela\) \{\s*mostraSempre\(fAviso, 'A conversa da Tela não carregou por completo\. Recarregue a página\.'\);\s*return true;/);
  assert.match(js, /mostraSempre\(fAviso, 'O envio demorou\. Confira a página na Tela e envie de novo\.'\);\s*return true;/);
  assert.ok(!/mostraAviso\('(O envio demorou|A conversa da Tela não carregou)/.test(js), 'os dois avisos não passam pelo histórico de dispensados');
});

test('conversa.js: o bloqueio e o prazo de 60 s valem no caminho comum (enviarTexto), com o gesto do dono como referência', () => {
  const js = pub('conversa.js');
  assert.match(js, /LIMITE_ENVIO_TELA_MS = 60000/);
  assert.match(js, /Date\.now\(\) - enviouNaTelaEm > LIMITE_ENVIO_TELA_MS/);
  // gestos: Enter e seta passam por enviarDoCampo; o enviar da gravação e o parar passam por paraEEnvia
  const campo = /function enviarDoCampo\(\) \{([\s\S]*?)\n\}/.exec(js);
  assert.ok(campo && /if \(NA_TELA\) enviouNaTelaEm = Date\.now\(\);/.test(campo[1]), 'enviarDoCampo registra o gesto');
  assert.ok(!/bloqueioDaTela/.test(campo[1]), 'a checagem não fica mais só no campo');
  const voz = /async function paraEEnvia\(direto\) \{([\s\S]*?)\n\}/.exec(js);
  assert.ok(voz && /if \(NA_TELA\) enviouNaTelaEm = Date\.now\(\);/.test(voz[1]), 'paraEEnvia registra o gesto');
  // caminho comum: antes de criar o pendente (e do POST /send), e o texto volta para o campo
  const env = /async function enviarTexto\(texto, anexosMsg, opts\) \{([\s\S]*?)\n\}/.exec(js);
  assert.ok(env, 'achou enviarTexto');
  assert.ok(env[1].indexOf('bloqueioDaTela()') > 0 && env[1].indexOf('bloqueioDaTela()') < env[1].indexOf('novoPendente(texto)'));
  assert.match(env[1], /entrada\.value = entrada\.value\.trim\(\) \? entrada\.value\.trim\(\) \+ ' ' \+ texto : texto;/);
  // anexos: o bloqueio vem antes de limpar o campo e os cartões
  const m = /function despachaAnexos\(\) \{([\s\S]*?)\n  const lista =/.exec(js);
  assert.ok(m && /if \(bloqueioDaTela\(\)\)/.test(m[1]), 'despachaAnexos checa antes de despachar');
  assert.ok(!/entrada\.value = ''/.test(m[1]), 'o campo não é limpo antes do bloqueio');
});

test('conversa.html: o script do emissor leva sufixo de versão, para o service worker não servir a cópia antiga', () => {
  assert.match(pub('conversa.html'), /<script src="\/conversa\.js\?v=tela1"><\/script>/);
});

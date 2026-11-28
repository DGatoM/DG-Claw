'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const MesaLado = require('../public/mesa-lado');
const MesaEmbutida = require('../public/mesa-embutida');
const pub = (n) => fs.readFileSync(path.join(__dirname, '..', 'public', n), 'utf8');

test('o endereço do quadro sai só do caminho fixo /mesa, do slug codificado e de embutida=1', () => {
  assert.equal(MesaLado.urlQuadro('luna'), '/mesa?a=luna&embutida=1');
  assert.equal(MesaLado.urlQuadro('a b&c=d/../x'), '/mesa?a=a%20b%26c%3Dd%2F..%2Fx&embutida=1');
  assert.ok(MesaLado.urlQuadro('//evil.com').startsWith('/mesa?a='), 'nunca vira outro destino');
  assert.equal(MesaLado.urlTelaCheia('luna'), '/mesa?a=luna');
});

test('a Mesa só é embutida com embutida=1 E dentro de um quadro', () => {
  assert.equal(MesaEmbutida.ehEmbutida('?a=luna&embutida=1', true), true);
  assert.equal(MesaEmbutida.ehEmbutida('?a=luna&embutida=1', false), false, 'aba própria com o parâmetro: tudo à mostra');
  assert.equal(MesaEmbutida.ehEmbutida('?a=luna', true), false, 'quadro sem o parâmetro: tudo à mostra');
  assert.equal(MesaEmbutida.ehEmbutida('?embutida=0', true), false);
  assert.equal(MesaEmbutida.ehEmbutida('', true), false);
});

test('o CSS esconde menu e cabeçalho só sob html.embutida, e o painel só existe de 720x480 para cima', () => {
  const mesa = pub('mesa.css');
  assert.match(mesa, /html\.embutida #cabecalho,html\.embutida #menu,html\.embutida #overlayMenu\{display:none/);
  assert.ok(!/^#cabecalho|^#menu\b/m.test(mesa), 'nada esconde o cabeçalho fora de html.embutida');
  const lado = pub('mesa-lado.css');
  assert.match(lado, /^#mesaLado\{display:none\}/m, 'fechado por padrão, também em tela estreita');
  assert.match(lado, /@media \(min-width:720px\) and \(min-height:480px\)\{\s*body\.mesa-lado-aberta\{--lado-w:clamp\(300px,32vw,420px\)/);
  assert.equal(MesaLado.CONSULTA, '(min-width:720px) and (min-height:480px)');
});

test('menu-lado.css: fixo de 720px a 1099px com 480px de altura, gaveta com a Mesa aberta abaixo de 900px', () => {
  const css = pub('menu-lado.css');
  assert.match(css, /@media \(min-width:1100px\), \(min-width:900px\) and \(min-height:480px\)\{/);
  assert.match(css, /@media \(min-width:720px\) and \(max-width:899px\) and \(min-height:480px\)\{\s*body:not\(\.mesa-lado-aberta\)\{--menu-w:220px/);
  assert.match(css, /--menu-w:240px/);
  assert.match(css, /body\.menu-recolhido\{--menu-w:0px\}/);
});

test('conversa.html carrega o painel, o quadro nasce sem src e o colaborador fica sem painel', () => {
  const h = pub('conversa.html');
  assert.match(h, /<iframe id="mesaLadoQuadro"[^>]*title="[^"]+"[^>]*><\/iframe>/);
  assert.ok(!/<iframe id="mesaLadoQuadro"[^>]*\ssrc=/.test(h), 'o quadro só ganha src na primeira abertura');
  assert.match(h, /aria-label="Fechar a Mesa"/);
  assert.ok(h.indexOf('/mesa-lado.js') < h.indexOf('/conversa.js'));
  assert.match(pub('conversa.js'), /DGMesaLado\.inicia\(\{ slug: AGENTE\.id, colaborador: COLAB \}\)/);
  assert.match(pub('mesa.html'), /<script src="\/mesa-embutida\.js"><\/script>/);
});

test('modo sigilo: a tampa cobre o quadro por CSS (body.sigilo) e o JS não carrega nem mantém o quadro', () => {
  const css = pub('mesa-lado.css');
  assert.match(css, /body\.sigilo \.mlado-tampa:not\(\.mlado-tampa-ausente\)\{display:block\}/);
  assert.match(css, /body\.sigilo \.mlado-quadro,body\.mesa-lado-sem-sigilo \.mlado-quadro\{display:none\}/);
  assert.match(pub('conversa.html'), /A Mesa fica escondida enquanto o modo sigilo está ligado\./);
  const js = pub('mesa-lado.js');
  assert.match(js, /classList\.contains\('sigilo'\)/, 'não monta o src com o sigilo ligado (reabertura automática)');
  assert.match(js, /MutationObserver\(aoMudar\)\.observe\(raiz\.document\.body, \{ attributes: true, attributeFilter: \['class'\] \}\)/, 'reage ao sigilo ligado com a Mesa aberta');
});

test('fechar a Mesa ou sair da faixa descarrega o quadro', () => {
  const js = pub('mesa-lado.js');
  assert.match(js, /setAttribute\('src', 'about:blank'\); quadro\.removeAttribute\('src'\)/);
});

test('login embutido volta para a página de cima, não para a /mesa', () => {
  assert.equal(MesaEmbutida.urlLoginDeCima('/a/luna', '?x=1'), '/login?next=' + encodeURIComponent('/a/luna?x=1'));
  assert.equal(MesaEmbutida.urlLoginDeCima('//evil.com', ''), '/login?next=' + encodeURIComponent('/'));
  assert.equal(MesaEmbutida.urlLoginDeCima('', ''), '/login?next=' + encodeURIComponent('/'));
});

test('cabeçalho compacto pela largura da coluna: regras sob body.col-estreita', () => {
  assert.match(pub('mesa-lado.css'), /body\.col-estreita header\{flex-wrap:wrap/);
});

test('sigilo ausente ou ligado: o quadro não carrega; só carrega com o sigilo pronto e desligado', () => {
  const base = { aberta: true, cabe: true };
  assert.equal(MesaLado.podeCarregarQuadro({ ...base, sigiloPronto: false, sigiloLigado: false }), false, 'sem o módulo, não carrega');
  assert.equal(MesaLado.podeCarregarQuadro({ ...base, sigiloPronto: true, sigiloLigado: true }), false);
  assert.equal(MesaLado.podeCarregarQuadro({ ...base, sigiloPronto: true, sigiloLigado: false }), true);
  assert.equal(MesaLado.podeCarregarQuadro({ aberta: false, cabe: true, sigiloPronto: true, sigiloLigado: false }), false);
  assert.match(pub('conversa.html'), /o modo sigilo não carregou/);
});

test('o login dentro do quadro sobe para a janela principal', () => {
  assert.equal(MesaLado.deveSubirLogin('/login'), true);
  assert.equal(MesaLado.deveSubirLogin('/login/'), true);
  assert.equal(MesaLado.deveSubirLogin('/mesa'), false);
  assert.equal(MesaLado.deveSubirLogin('/loginx'), false);
  assert.equal(MesaLado.urlLoginDaConversa('/a/luna', '?q=1'), '/login?next=' + encodeURIComponent('/a/luna?q=1'));
});

test('rascunho na Mesa: dobrar não descarrega; sigilo ou ausência descarregam sempre', () => {
  const txt = (value, defaultValue) => ({ tipo: 'text', value, defaultValue });
  assert.equal(MesaLado.temRascunho({ formAberto: false, campos: [txt('', '')] }), false, 'campo igual ao padrão');
  assert.equal(MesaLado.temRascunho({ formAberto: false, campos: [txt('digitei', '')] }), true);
  assert.equal(MesaLado.temRascunho({ formAberto: false, campos: [txt('', 'título antigo')] }), true, 'campo esvaziado');
  assert.equal(MesaLado.temRascunho({ formAberto: false, campos: [{ tipo: 'checkbox', checked: true, defaultChecked: false }] }), true, 'checkbox alterado');
  assert.equal(MesaLado.temRascunho({ formAberto: false, campos: [{ tipo: 'checkbox', checked: false, defaultChecked: false }] }), false);
  assert.equal(MesaLado.temRascunho({ formAberto: false, campos: [{ tipo: 'select', opcoes: [{ selected: false, defaultSelected: true }, { selected: true, defaultSelected: false }] }] }), true, 'select alterado');
  assert.equal(MesaLado.temRascunho({ formAberto: false, campos: [{ tipo: 'select', opcoes: [{ selected: true, defaultSelected: true }] }] }), false);
  assert.equal(MesaLado.temRascunho({ formAberto: true, campos: [txt('', '')] }), true, 'formulário aberto sem mudança');
  assert.equal(MesaLado.temRascunho({}), false);
  const ok = { sigiloPronto: true, sigiloLigado: false };
  assert.equal(MesaLado.deveDescarregar({ ...ok, aberta: true, cabe: false, rascunho: true }), false);
  assert.equal(MesaLado.deveDescarregar({ ...ok, aberta: false, cabe: true, rascunho: true }), false, 'fechar com rascunho só esconde');
  assert.equal(MesaLado.deveDescarregar({ ...ok, aberta: false, cabe: true, rascunho: false }), true);
  assert.equal(MesaLado.deveDescarregar({ sigiloPronto: true, sigiloLigado: true, aberta: true, cabe: true, rascunho: true }), true);
  assert.equal(MesaLado.deveDescarregar({ sigiloPronto: false, sigiloLigado: false, aberta: false, cabe: true, rascunho: true }), true);
});

test('título do quadro e Esc de dentro do quadro', () => {
  assert.match(pub('conversa.html'), /title="Mesa de tarefas de todos os agentes"/);
  assert.match(pub('mesa-embutida.js'), /window\.parent\.DGMesaLado\.fecha\(\)/);
  assert.match(pub('mesa-lado.js'), /const fecha = \(\) => abre\(false, true\)/);
});

test('recarga por versão nova espera o rascunho da Mesa; cabeçalho compacto vale com a Mesa fechada', () => {
  assert.match(pub('conversa.js'), /DGMesaLado\.rascunhoNoQuadro\(\)\) return false/);
  assert.match(pub('mesa-lado.js'), /toggle\('col-estreita', cabe\(\) && col > 0 && col < 700\)/);
});

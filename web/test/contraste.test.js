'use strict';
// Regra geral de "cor sobre cor": o utilitário (ds/contraste.js), a varredura dos tokens (claro e escuro),
// a marca configurável (marca.css) e a conferência de que o botão de gravar usa a regra.
require('./pasta-temporaria');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const c = require('../public/ds/contraste.js');
const { criarMarca } = require('../lib/marca');
const { pastaTemp } = require('./ajuda');

const DS = path.join(__dirname, '..', 'public', 'ds');
const TOKENS = fs.readFileSync(path.join(DS, 'tokens.css'), 'utf8');

test('utilitário: vermelho e cores escuras pedem branco; amarelo claro e azul-céu pedem escuro', () => {
  assert.equal(c.corSobre('#C62828'), c.BRANCO);
  assert.equal(c.corSobre('#c0392b'), c.BRANCO);
  assert.equal(c.corSobre('#000000'), c.BRANCO);
  assert.equal(c.corSobre('#1B7F4B'), c.BRANCO);
  assert.equal(c.corSobre('#FFE066'), c.ESCURO);
  assert.equal(c.corSobre('#00B4FF'), c.ESCURO);
  assert.equal(c.corSobre('#FFFFFF'), c.ESCURO);
  assert.equal(c.corSobre('#fa0'), c.ESCURO);
});

test('utilitário: a escolha sempre dá pelo menos 4,5:1 em uma varredura de cores', () => {
  let pior = 99;
  for (let r = 0; r < 256; r += 17) for (let g = 0; g < 256; g += 17) for (let b = 0; b < 256; b += 17) {
    const f = [r, g, b];
    const razao = c.razao(f, c.corSobre(f));
    pior = Math.min(pior, razao);
    assert.ok(razao >= c.MIN_TEXTO, `fundo rgb(${f}) deu só ${razao.toFixed(2)}:1`);
  }
  assert.ok(pior >= 4.5);
});

test('utilitário: lê rgb(), recusa lixo e transparente', () => {
  assert.deepEqual(c.lerCor('rgb(198, 40, 40)'), [198, 40, 40]);
  assert.deepEqual(c.lerCor('rgba(10 20 30 / 0.5)'), [10, 20, 30]);
  assert.equal(c.lerCor('rgba(0, 0, 0, 0)'), null);
  assert.equal(c.lerCor('vermelho'), null);
  assert.throws(() => c.luminancia('vermelho'), /não entendi a cor/);
  assert.ok(Math.abs(c.razao('#000', '#fff') - 21) < 0.001);
});

// ---- varredura dos tokens ----
function bloco(inicio) {
  const i = TOKENS.indexOf(inicio);
  assert.ok(i >= 0, `bloco ${inicio} não achado em tokens.css`);
  return TOKENS.slice(TOKENS.indexOf('{', i) + 1, TOKENS.indexOf('\n}', i));
}
function vars(texto) {
  const m = {};
  for (const x of texto.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) m[x[1]] = x[2].trim();
  return m;
}
const CLASSICO = vars(bloco(':root,\nhtml[data-tema="classico"]{'));
const COMUM = vars(bloco('html[data-tema="claro"],\nhtml[data-tema="auto"],\nhtml[data-tema="escuro"]{'));
const CLARO = { ...CLASSICO, ...vars(bloco('html[data-tema="claro"],\nhtml[data-tema="auto"]{')), ...COMUM };
const ESCURO = { ...CLASSICO, ...vars(bloco('html[data-tema="escuro"]{')), ...COMUM };
function resolve(mapa, nome, fundo = 0) {
  assert.ok(fundo < 8, `var(${nome}) circular ou funda demais`);
  const v = mapa[nome];
  assert.ok(v !== undefined, `token ${nome} não existe em tokens.css`);
  const ref = /^var\((--[a-z0-9-]+)\)$/.exec(v);
  return ref ? resolve(mapa, ref[1], fundo + 1) : v;
}

// [fundo, texto/ícone, mínimo]. Texto 4,5:1. Os pares de ícone sozinho (sem texto) valem 3:1, e aqui exigimos o de texto.
const PARES = [
  ['--cor-acento', '--cor-sobre-acento'],
  ['--cor-perigo', '--cor-sobre-perigo'],
  ['--cor-sucesso', '--cor-sobre-sucesso'],
  ['--cor-aviso', '--cor-sobre-aviso'],
  ['--cor-gravando', '--cor-sobre-gravando'],
  ['--cor-atencao', '--cor-sobre-atencao'],
  ['--botao-fundo', '--botao-texto'],
  ['--botao-perigo-fundo', '--botao-perigo-texto'],
  ['--botao2-fundo', '--botao2-texto'],
  ['--campo-fundo', '--campo-texto'],
  ['--cor-fundo', '--cor-texto'],
  ['--cor-superficie', '--cor-texto'],
  ['--cor-superficie', '--cor-texto-2'],
  ['--cor-superficie', '--cor-link'],
  ['--cor-perigo-fundo', '--cor-perigo'],
  ['--cor-sucesso-fundo', '--cor-sucesso'],
  ['--cor-aviso-fundo', '--cor-aviso'],
  ['--balao-meu-fundo', '--balao-meu-texto'],
  ['--balao-agente-fundo', '--balao-agente-texto'],
  ['--cor-superficie-2', '--cor-texto'],
  ['--cor-superficie-3', '--cor-texto'],
  ['--cor-fundo', '--cor-texto-2'],
  ['--cor-fundo', '--cor-link'],
  ['--cor-info-fundo', '--cor-texto'],
  ['--cor-inverso', '--cor-sobre-inverso'],
  ['--cor-midia', '--cor-sobre-midia'],
  ['--cor-midia', '--cor-midia-texto'],
  ['--cor-perigo-solido', '--cor-sobre-midia'],
  ['--cor-aviso-solido', '--cor-sobre-atencao'],
];

for (const [nome, mapa] of [['claro', CLARO], ['classico', CLASSICO], ['escuro', ESCURO]]) {
  test(`tokens (${nome}): todo par fundo/sobre passa de 4,5:1 (texto) e portanto de 3:1 (ícone)`, () => {
    for (const [f, t] of PARES) {
      const rf = resolve(mapa, f);
      const rt = resolve(mapa, t);
      const razao = c.razao(rf, rt);
      assert.ok(razao >= c.MIN_TEXTO, `${nome}: ${t} (${rt}) sobre ${f} (${rf}) dá ${razao.toFixed(2)}:1; o mínimo é ${c.MIN_TEXTO}:1. Troque o token "sobre" pelo que a regra escolhe (${c.corSobre(rf)}).`);
      assert.ok(razao >= c.MIN_ICONE);
    }
  });
}

test('tokens: todo --cor-sobre-X tem um fundo --cor-X e está na tabela de pares (nenhum fundo forte fica sem regra)', () => {
  const tabela = new Set(PARES.map((p) => p[1]));
  // --cor-sobre-midia e --cor-sobre-inverso usam o mesmo nome do fundo (--cor-midia, --cor-inverso)
  for (const nome of Object.keys(CLARO).filter((k) => k.startsWith('--cor-sobre-'))) {
    const fundo = '--cor-' + nome.slice('--cor-sobre-'.length);
    assert.ok(CLARO[fundo] !== undefined, `${nome} não tem o fundo ${fundo} em tokens.css`);
    assert.ok(tabela.has(nome), `${nome} existe mas não está na tabela de pares deste teste: acrescente [${fundo}, ${nome}]`);
    assert.ok(ESCURO[nome] !== undefined);
  }
});

test('o navegador confere os mesmos pares que o teste (PARES_TOKENS cobre todos os fundos fortes)', () => {
  const navegador = new Set(c.PARES_TOKENS.map((p) => p.join('|')));
  for (const [f, t] of PARES.slice(0, 8)) assert.ok(navegador.has(f + '|' + t), `${f}/${t} não está em PARES_TOKENS de contraste.js`);
});

test('botão de gravar: o estado gravando usa fundo e cor "sobre" dos tokens, e o ícone herda currentColor', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'conversa.css'), 'utf8');
  assert.match(css, /#btnMic\.gravando\{background:var\(--cor-gravando\);color:var\(--cor-sobre-gravando\)\}/);
  assert.match(fs.readFileSync(path.join(DS, 'componentes.css'), 'utf8'), /\.ds-ico\{[^}]*stroke:currentColor/);
  const sprite = fs.readFileSync(path.join(DS, 'icones.svg'), 'utf8');
  assert.ok(!/(?:fill|stroke)="#[0-9a-fA-F]{3,6}"/.test(sprite), 'o sprite de ícones tem cor fixa: use currentColor');
});

test('as páginas que carregam o tokens.css também carregam o contraste.js', () => {
  const pub = path.join(__dirname, '..', 'public');
  for (const f of fs.readdirSync(pub).filter((n) => n.endsWith('.html'))) {
    const h = fs.readFileSync(path.join(pub, f), 'utf8');
    if (h.includes('/ds/tokens.css')) assert.ok(h.includes('/ds/contraste.js'), `${f} usa o design system mas não carrega /ds/contraste.js`);
  }
});

// ---- marca configurável ----
function cssDaMarca(json) {
  const dir = pastaTemp('marca-contraste');
  fs.writeFileSync(path.join(dir, 'marca.json'), JSON.stringify(json));
  const m = criarMarca({ dir, padraoJson: path.join(__dirname, '..', 'marca-padrao.json'), padraoDir: path.join(DS, 'marca-padrao'), log: () => {} });
  return m.css();
}

test('marca: fundo escuro sem "sobre" ganha branco; fundo claro ganha escuro; escolha explícita boa é mantida', () => {
  let css = cssDaMarca({ cores: { 'botao-fundo': '#0b1f4d', 'cor-gravando': '#ffe066' } });
  assert.match(css, /--botao-texto:#ffffff;/);
  assert.match(css, /--cor-sobre-gravando:#1b2430;/);
  css = cssDaMarca({ cores: { 'botao-fundo': '#0b1f4d', 'botao-texto': '#f0f0f0' } });
  assert.match(css, /--botao-texto:#f0f0f0;/, 'uma escolha explícita que passa de 4,5:1 não pode ser trocada');
  css = cssDaMarca({ cores: { 'botao-fundo': '#0b1f4d', 'botao-texto': '#222222' } });
  assert.match(css, /--botao-texto:#ffffff;/, 'uma escolha explícita que reprova é corrigida');
});

test('marca: o escuro também recebe a regra', () => {
  const css = cssDaMarca({ cores_escuro: { 'cor-perigo': '#ff9999' } });
  assert.match(css, /html\[data-tema="escuro"\]:root\{[^}]*--cor-sobre-perigo:#1b2430;/);
});

test('marca que inverte texto e fundo: balões, linhas e superfícies secundárias acompanham', () => {
  const claro = bloco('html[data-tema="claro"],\nhtml[data-tema="auto"]{'), escuro = bloco('html[data-tema="escuro"]{');
  for (const [b, sup2] of [[claro, '#F0F0F0'], [escuro, '#242424']]) {
    const v = vars(b);
    assert.equal(v['--balao-meu-texto'], 'var(--cor-texto)');
    assert.equal(v['--balao-agente-texto'], 'var(--cor-texto)');
    assert.equal(v['--cor-linha'], 'var(--cor-borda)');
    assert.equal(v['--cor-superficie-2'], sup2, 'SUPERFICIE_2 em web/lib/marca.js precisa do mesmo valor');
  }
  const inverte = cssDaMarca({ cores: { 'cor-texto': '#ffffff', 'cor-superficie': '#111111', 'balao-agente-fundo': '#111111' } });
  assert.match(inverte, /--cor-superficie-2:color-mix\(in srgb,var\(--cor-texto\) 7%,var\(--cor-superficie\)\);/);
  assert.doesNotMatch(cssDaMarca({ cores: { 'cor-texto': '#202020' } }), /cor-superficie-2/, 'marca que já se lê não muda');
});

test('marca que inverte o Claro: o cartão de permissão e os de erro continuam legíveis', () => {
  const { ESTADOS, SUPERFICIE_2 } = require('../lib/marca');
  const temas = { claro: vars(bloco('html[data-tema="claro"],\nhtml[data-tema="auto"]{')), escuro: vars(bloco('html[data-tema="escuro"]{')) };
  for (const t of ['claro', 'escuro']) {
    assert.equal(temas[t]['--cor-superficie-2'].toLowerCase(), SUPERFICIE_2[t]);
    for (const [k, v] of Object.entries(ESTADOS[t])) assert.equal(temas[t]['--' + k].toLowerCase(), v, `${t} ${k}`);
  }
  const v = vars(cssDaMarca({ cores: { 'cor-texto': '#ffffff', 'cor-superficie': '#111111', 'cor-fundo': '#000000' } }));
  for (const e of ['aviso', 'perigo', 'sucesso', 'info']) {
    assert.ok(c.razao(v[`--cor-${e}-fundo`], '#ffffff') >= 4.5, `texto sobre ${e}-fundo`);
    if (e !== 'info') assert.ok(c.razao(v[`--cor-${e}-fundo`], v[`--cor-${e}`]) >= 4.5, `${e} sobre ${e}-fundo`);
  }
});

test('marca: o texto do balão se lê sobre o fundo real dele, e só a marca invertida troca de paleta', () => {
  const { BALAO, TEXTO } = require('../lib/marca');
  const lado = (cores, chave = 'cores') => {
    const css = cssDaMarca({ [chave]: cores });
    return vars(css.slice(css.indexOf(chave === 'cores' ? 'html:root:not' : 'html[data-tema="escuro"]:root')));
  };
  for (const [t, ini] of [['claro', 'html[data-tema="claro"],\nhtml[data-tema="auto"]{'], ['escuro', 'html[data-tema="escuro"]{']]) {
    const v = vars(bloco(ini));
    assert.equal(v['--cor-texto'].toLowerCase(), TEXTO[t]);
    for (const q of ['meu', 'agente']) assert.equal(v[`--balao-${q}-fundo`].toLowerCase(), BALAO[t][q]);
  }
  // cores_escuro com superfície branca e texto escuro, sem balão próprio
  let v = lado({ 'cor-superficie': '#ffffff', 'cor-texto': '#242424' }, 'cores_escuro');
  for (const q of ['meu', 'agente']) assert.ok(c.razao(BALAO.escuro[q], v[`--balao-${q}-texto`]) >= 4.5, q);
  // texto branco com só um balão escuro: cada balão ganha o texto do fundo dele
  v = lado({ 'cor-texto': '#ffffff', 'balao-agente-fundo': '#111111' });
  assert.equal(v['--balao-agente-texto'], '#ffffff');
  assert.ok(c.razao(BALAO.claro.meu, v['--balao-meu-texto']) >= 4.5);
  // cinza médio sobre branco não é marca invertida
  v = lado({ 'cor-texto': '#707070', 'cor-superficie': '#ffffff' });
  assert.equal(v['--cor-aviso-fundo'], undefined);
  assert.equal(v['--cor-superficie-2'], undefined);
});

test('marca parcial: o texto do cartão de permissão se lê sobre o fundo dele', () => {
  const { ESTADOS } = require('../lib/marca');
  const v = vars(cssDaMarca({ cores: { 'cor-fundo': '#111111', 'cor-texto': '#fff4dd' } }));
  for (const e of ['aviso', 'perigo', 'sucesso', 'info']) assert.ok(c.razao(ESTADOS.claro[`cor-${e}-fundo`], v['--cor-texto-em-estado']) >= 4.5, e);
  assert.doesNotMatch(cssDaMarca({ cores: { 'cor-texto': '#202020' } }), /cor-texto-em-estado/);
  assert.match(fs.readFileSync(path.join(DS, '..', 'conversa.css'), 'utf8'), /\.pc\{[^}]*color:var\(--cor-texto-em-estado\)/);
  assert.match(fs.readFileSync(path.join(DS, '..', 'conversa.css'), 'utf8'), /\.pc-nega\{background:var\(--cor-perigo-fundo\);color:var\(--cor-texto-em-estado\)/);
});

test('conversa: gravando com o campo vazio, o enviar entra à esquerda e o microfone fica no lugar', () => {
  assert.match(fs.readFileSync(path.join(DS, '..', 'forma.css'), 'utf8'), /#btnMic\.fixo\{order:1\}/);
  assert.match(fs.readFileSync(path.join(DS, '..', 'conversa.js'), 'utf8'), /function ajustaCampo\(\) \{\n  if \(!entrada\.value && !gravando && !micAbrindo && !micTxt\.textContent\) btnMic\.classList\.remove\('fixo'\);/);
  assert.match(fs.readFileSync(path.join(DS, '..', 'conversa.js'), 'utf8'), /if \(getComputedStyle\(btnEnviar\)\.display === 'none'\) btnMic\.classList\.add\('fixo'\)/);
});

test('marca: cor de estado se lê sobre o fundo do próprio estado, e a que já se lê fica como veio', () => {
  const { ESTADOS } = require('../lib/marca');
  const bruta = { 'cor-perigo': '#fde2e2', 'cor-aviso': '#e8890c', 'cor-sucesso': '#28a745' };
  const claro = vars(cssDaMarca({ cores: bruta }));
  for (const e of ['perigo', 'aviso', 'sucesso']) {
    assert.ok(c.razao(ESTADOS.claro[`cor-${e}-fundo`], claro[`--cor-${e}`]) >= 4.5, e);
    assert.ok(c.razao(claro[`--cor-${e}`], claro[`--cor-sobre-${e}`]) >= 4.5, 'sobre ' + e);
  }
  assert.equal(claro['--botao-perigo-fundo'], '#fde2e2', 'o botão guarda a cor da marca');
  assert.ok(c.razao('#fde2e2', claro['--botao-perigo-texto']) >= 4.5);
  const esc = vars(cssDaMarca({ cores_escuro: { 'cor-perigo': '#990000' } }));
  assert.ok(c.razao(ESTADOS.escuro['cor-perigo-fundo'], esc['--cor-perigo']) >= 4.5);
  assert.equal(vars(cssDaMarca({ cores: { 'cor-perigo': '#990000' } }))['--cor-perigo'], '#990000');
});

test('marca: o que se escreve na cápsula se lê, com campo-fundo próprio, texto claro sozinho ou marca invertida', () => {
  const de = (cores, k = 'cores') => vars(cssDaMarca({ [k]: cores }));
  let v = de({ 'cor-texto': '#f4f8f4', 'campo-fundo': '#111111' });
  assert.deepEqual([v['--campo-capsula'], v['--capsula-texto']], ['#111111', '#f4f8f4']);
  v = de({ 'cor-texto': '#ffffff' });
  assert.equal(v['--campo-capsula'], undefined);
  assert.ok(c.razao('#f0f0f0', v['--capsula-texto']) >= 4.5);
  v = de({ 'campo-fundo': '#ffffff' }, 'cores_escuro');
  assert.ok(c.razao('#ffffff', v['--capsula-texto']) >= 4.5);
  v = de({ 'cor-texto': '#ffffff', 'cor-superficie': '#111111' });
  assert.equal(v['--campo-capsula'], 'var(--cor-superficie-2)', 'vale também no Clássico, que tem cápsula própria');
  assert.equal(de({ 'cor-acento': '#8b1e9b' })['--capsula-texto'], undefined);
  const f = fs.readFileSync(path.join(DS, '..', 'forma.css'), 'utf8');
  assert.match(f, /#entrada,#entrada:focus\{background:transparent;color:var\(--capsula-texto,var\(--cor-texto\)\)/);
});

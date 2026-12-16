'use strict';
// Telas dos lembretes: arquivos ligados, menu, service worker e as funções puras da faixa e da página.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../public/menu-lado');
const Faixa = require('../public/lembretes-faixa');
const Tela = require('../public/lembretes');

const pub = (n) => fs.readFileSync(path.join(__dirname, '../public', n), 'utf8');

test('o menu lateral tem a entrada de Lembretes (ícone de relógio) apontando para /lembretes', () => {
  assert.deepEqual(M.LINK_LEMBRETES, { nome: 'Lembretes', ico: 'i-clock', href: '/lembretes' });
  assert.match(pub('menu-lado.js'), /fixo\('lembretes', LINK_LEMBRETES/);
});

test('conversa.html inclui a faixa com uma linha de script e uma de css', () => {
  const h = pub('conversa.html');
  assert.equal(h.split('/lembretes-faixa.js').length - 1, 1);
  assert.equal(h.split('/lembretes.css').length - 1, 1);
  assert.ok(h.indexOf('/tour.js') < h.indexOf('/lembretes-faixa.js'), 'a faixa usa o DGTour');
});

test('sw.js guarda os estáticos dos lembretes e está na v19 ou mais', () => {
  const s = pub('sw.js');
  assert.match(s, /dgclaw-estaticos-v(1[9]|[2-9][0-9])\b/);
  for (const u of ['/lembretes-faixa.js', '/lembretes.js', '/lembretes.css']) assert.ok(s.includes(`'${u}'`), u);
});

test('lembretes.html carrega avisos, tour e a tela, com Tutorial e ? por seção', () => {
  const h = pub('lembretes.html');
  for (const src of ['/avisos-aparelho.js', '/tour.js', '/lembretes.js']) assert.ok(h.includes(`<script src="${src}">`), src);
  assert.ok(h.includes('href="/lembretes.css"'));
  // o Tutorial e o título agora vêm do cabeçalho da casca; a página não tem mais cabeçalho próprio
  assert.match(h, /DGCasca\.monta\(\{ pagina: 'lembretes'/);
  assert.doesNotMatch(h, /lp-voltar|lp-topo/);
  assert.ok(h.indexOf('href="/casca.css"') < h.indexOf('href="/menu-lado.css"'), 'casca.css vem antes do menu-lado.css');
  assert.equal((h.match(/data-ajuda="/g) || []).length, 3);
  assert.match(h, /Ativar avisos neste aparelho/);
  assert.match(h, /Mandar aviso de teste/);
  assert.match(h, /name="viewport"[^>]*width=device-width/);
});

test('faixa: linha com agente, texto, "aviso n de teto" e os botões; HTML do texto é escapado', () => {
  const html = Faixa.linhaHtml({ id: 'oc_1', agente: 'luna', agente_nome: 'Luna', texto: '<b>x</b>', envio: 3, teto: 12 });
  assert.match(html, /<b>Luna<\/b>/);
  assert.match(html, /aviso 3 de 12/);
  assert.match(html, /data-feito="oc_1"/);
  for (const min of [10, 30, 60]) assert.match(html, new RegExp(`data-min="${min}"`));
  assert.doesNotMatch(html, /<b>x<\/b>/);
  assert.equal(Faixa.rotuloAviso({ teto: 5 }), 'aviso 1 de 5');
  for (const campo of ['oque', 'como', 'porque']) assert.ok(Faixa.PASSO[campo].length > 20, campo);
});

test('página: o formulário vira o corpo certo de cada tipo de regra', () => {
  const base = { texto: ' ligar ', agente: 'luna', intervalo: '5', teto: '12', peloAgente: true };
  assert.deepEqual(Tela.montaCorpo({ ...base, quando: 'daqui', daqui: '20' }).corpo,
    { texto: 'ligar', agente: 'luna', daqui_min: 20, intervalo_min: 5, teto_envios: 12, pelo_agente: true });
  assert.deepEqual(Tela.montaCorpo({ ...base, quando: 'unico', data: '2026-10-20', hora: '14:30' }).corpo.regra,
    { tipo: 'unico', data: '2026-10-20', hora: '14:30' });
  const sem = Tela.montaCorpo({ ...base, quando: 'semanal', dias: ['seg', 'qua'], hora: '09:00', fim: '2026-12-31' }).corpo;
  assert.deepEqual(sem.regra, { tipo: 'semanal', dias: ['seg', 'qua'], hora: '09:00' });
  assert.equal(sem.fim, '2026-12-31');
  assert.deepEqual(Tela.montaCorpo({ ...base, quando: 'a_cada_n_dias', n: '3', inicio: '2026-10-17', hora: '20:00' }).corpo.regra,
    { tipo: 'a_cada_n_dias', n: 3, inicio: '2026-10-17', hora: '20:00' });
  assert.equal(Tela.montaCorpo({ ...base, quando: 'diario', hora: '08:00', peloAgente: false }).corpo.pelo_agente, false);
});

test('página: campos faltando dão a frase do que fazer, nunca um corpo pela metade', () => {
  assert.match(Tela.montaCorpo({ texto: '  ', quando: 'daqui' }).erro, /Escreva o que lembrar/);
  assert.match(Tela.montaCorpo({ texto: 'x', quando: 'daqui', daqui: '0' }).erro, /1 a 10080/);
  assert.match(Tela.montaCorpo({ texto: 'x', quando: 'unico', hora: '08:00' }).erro, /data/);
  assert.match(Tela.montaCorpo({ texto: 'x', quando: 'semanal', hora: '08:00', dias: [] }).erro, /dia da semana/);
  assert.match(Tela.montaCorpo({ texto: 'x', quando: 'diario', hora: '08:00', intervalo: '500' }).erro, /1 a 120/);
});

test('página: cada estado dos avisos no aparelho tem frase e botões, inclusive iPhone sem instalar', () => {
  assert.equal(Tela.fraseAvisos('ativo').desativar, true);
  assert.equal(Tela.fraseAvisos('inativo').ativar, true);
  assert.match(Tela.fraseAvisos('iphone-precisa-instalar').texto, /Adicionar à Tela de Início/);
  assert.equal(Tela.fraseAvisos('iphone-precisa-instalar').ativar, false);
  assert.match(Tela.fraseAvisos('negado').texto, /bloqueou/);
  assert.match(Tela.fraseAvisos('sem-suporte').texto, /não aceita avisos/);
  assert.equal(Tela.fmt('2026-10-20T14:30:00-03:00'), '20/10/2026 14:30');
  assert.equal(Tela.fmt(null), '-');
});

test('faixa: falha de rede no polling só aparece na 2ª seguida; HTTP aparece na hora; sucesso zera', () => {
  const rede = { ok: false, rede: true, erro: 'x' };
  const http = { ok: false, erro: 'O servidor respondeu 500' };
  let d = Faixa.decideErroPolling(rede, 0);
  assert.deepEqual(d, { mostra: false, falhasRede: 1 });
  d = Faixa.decideErroPolling(rede, d.falhasRede);
  assert.deepEqual(d, { mostra: true, falhasRede: 2 });
  d = Faixa.decideErroPolling({ ok: true }, d.falhasRede);
  assert.deepEqual(d, { mostra: false, falhasRede: 0 });
  assert.equal(Faixa.decideErroPolling(rede, d.falhasRede).mostra, false, 'depois do sucesso volta a tolerar a 1ª');
  assert.deepEqual(Faixa.decideErroPolling(http, 0), { mostra: true, falhasRede: 0 });
  assert.deepEqual(Faixa.decideErroPolling(http, 1), { mostra: true, falhasRede: 0 });
});

test('faixa: chamar devolve rede:true no catch do fetch; o clique do usuário não usa o filtro', () => {
  const src = pub('lembretes-faixa.js');
  assert.match(src, /ok: false, rede: true/);
  assert.match(src, /decideErroPolling\(r, falhasRede\)/);
  assert.match(src, /mostraErro\(r\.erro\);\s*return;/, 'aoClicar mostra o erro na hora');
});

test('faixa: chamar tem prazo de 20 s (AbortController) cobrindo fetch e leitura do corpo', () => {
  const src = pub('lembretes-faixa.js');
  const chamar = src.slice(src.indexOf('async function chamar'), src.indexOf('async function atualiza'));
  assert.match(chamar, /new AbortController\(\)/);
  assert.match(chamar, /20000/);
  assert.match(chamar, /signal: ctl\.signal/);
  assert.match(chamar, /clearTimeout\(timer\)/);
  assert.match(src, /sem resposta em 20 s/);
});

test('faixa: chamar com HTTP ok e corpo interrompido devolve erro de rede, não lista vazia', async () => {
  const fonte = pub('lembretes-faixa.js');
  const ini = fonte.indexOf('async function chamar');
  const fim = fonte.indexOf('async function atualiza');
  const vm = require('node:vm');
  const ctx = { AbortController, setTimeout, clearTimeout, console: { warn() {} } };
  ctx.fetch = async () => ({ ok: true, status: 200, json: async () => { throw new TypeError('x'); } });
  vm.createContext(ctx);
  vm.runInContext(fonte.slice(ini, fim) + '\nthis.chamar = chamar;', ctx);
  const r = await ctx.chamar('GET', '/api/v1/lembretes');
  assert.equal(r.ok, false);
  assert.equal(r.rede, true);
});

test('faixa: HTTP 502 com corpo fora de JSON é erro HTTP, não falha de rede', async () => {
  const fonte = pub('lembretes-faixa.js');
  const ini = fonte.indexOf('async function chamar');
  const fim = fonte.indexOf('async function atualiza');
  const vm = require('node:vm');
  const ctx = { AbortController, setTimeout, clearTimeout, console: { warn() {} }, Response };
  ctx.fetch = async () => new Response(null, { status: 502 });
  vm.createContext(ctx);
  vm.runInContext(fonte.slice(ini, fim) + '\nthis.chamar = chamar;', ctx);
  const r = await ctx.chamar('GET', '/api/v1/lembretes');
  assert.equal(r.ok, false);
  assert.ok(!r.rede, 'não é falha de rede');
  assert.match(r.erro, /502/);
});

test('faixa: listaValida só aceita ok com o array insistindo; atualiza usa ela antes de zerar o contador', () => {
  assert.equal(Faixa.listaValida({ ok: true, json: { insistindo: [] } }), true);
  assert.equal(Faixa.listaValida({ ok: true, json: {} }), false);
  assert.equal(Faixa.listaValida({ ok: true, json: { insistindo: null } }), false);
  assert.equal(Faixa.listaValida({ ok: true }), false);
  assert.equal(Faixa.listaValida({ ok: false, rede: true }), false);
  const src = pub('lembretes-faixa.js');
  const atualiza = src.slice(src.indexOf('async function atualiza'), src.indexOf('async function aoClicar'));
  assert.ok(atualiza.indexOf('listaValida(r)') < atualiza.indexOf('decideErroPolling('), 'valida antes de decidir');
  assert.match(atualiza, /resposta sem a lista insistindo/);
});

test('aoClicar: bloqueia a ocorrência antes do POST e o ramo incerto não reabilita os botões', () => {
  const f = pub('lembretes-faixa.js');
  const i = f.indexOf('async function aoClicar');
  const corpo = f.slice(i, f.indexOf('function inicia', i));
  assert.ok(corpo.indexOf('bloqueadas.set(id, Infinity)') > 0 && corpo.indexOf('bloqueadas.set(id, Infinity)') < corpo.indexOf("chamar('POST'"), 'bloqueia antes do POST');
  const inc = corpo.indexOf('if (incerto(r))');
  const resto = corpo.indexOf('bloqueadas.delete(id);', inc);
  assert.ok(inc > 0 && resto > inc);
  const ramo = corpo.slice(inc, resto);
  assert.match(ramo, /bloqueadas\.set\(id, seqConsulta\)/);
  assert.match(ramo, /Não deu para confirmar se a ação foi registrada/);
  assert.match(ramo, /atualiza\(\)/);
  assert.doesNotMatch(ramo, /disabled = false/);
  assert.match(corpo.slice(resto), /disabled = false/);
  const ok = corpo.slice(corpo.indexOf('if (r.ok) {'), inc);
  assert.match(ok, /bloqueadas\.set\(id, seqConsulta\)/, 'sucesso também só libera com consulta nova');
  assert.doesNotMatch(ok, /bloqueadas\.delete/);
  assert.doesNotMatch(f, /seqFalhaPost/);
});

test('incerto: rede e 502/503/504 são incertos; erros HTTP certos e sucesso não', () => {
  assert.equal(Faixa.incerto({ ok: false, rede: true }), true);
  for (const s of [502, 503, 504]) assert.equal(Faixa.incerto({ ok: false, status: s }), true);
  for (const s of [400, 404, 409]) assert.equal(Faixa.incerto({ ok: false, status: s }), false);
  assert.equal(Faixa.incerto({ ok: true }), false);
});

test('liberaBloqueios: libera só limite menor que a consulta; Infinity nunca sai', () => {
  const m = new Map([['a', 3], ['b', Infinity]]);
  assert.equal(Faixa.liberaBloqueios(m, 3), m);
  assert.ok(m.has('a'));
  Faixa.liberaBloqueios(m, 4);
  assert.ok(!m.has('a'));
  Faixa.liberaBloqueios(m, 1e9);
  assert.ok(m.has('b'));
});

test('linhaHtml: com bloqueada todos os botões saem disabled; sem o parâmetro, nenhum', () => {
  const item = { id: 'x1', agente: 'ag', texto: 't', teto: 12 };
  const bloq = Faixa.linhaHtml(item, true);
  const n = (bloq.match(/<button/g) || []).length;
  assert.ok(n > 2);
  assert.equal((bloq.match(/ disabled/g) || []).length, n);
  const livre = Faixa.linhaHtml(item);
  assert.equal((livre.match(/<button/g) || []).length, n);
  assert.ok(!livre.includes('disabled'));
  assert.equal(Faixa.linhaHtml(item, false), livre);
});

test('chamar: HTTP 502 devolve status 502', async () => {
  const fonte = pub('lembretes-faixa.js');
  const vm = require('node:vm');
  const ctx = { AbortController, setTimeout, clearTimeout, console: { warn() {} }, Response };
  ctx.fetch = async () => new Response(null, { status: 502 });
  vm.createContext(ctx);
  vm.runInContext(fonte.slice(fonte.indexOf('async function chamar'), fonte.indexOf('async function atualiza')) + '\nthis.chamar = chamar;', ctx);
  assert.equal((await ctx.chamar('POST', '/x', {})).status, 502);
});

test('carregar(): com #audioTentar na faixa de erro a falha não sobrescreve a faixa', () => {
  const c = pub('conversa.js');
  const i = c.indexOf("if (fErro.querySelector('#audioTentar'))");
  assert.ok(i > 0);
  const bloco = c.slice(i, c.indexOf('if (!carregouUmaVez)', i));
  const [com, sem] = bloco.split('} else {');
  assert.doesNotMatch(com, /mostraErro\(/);
  assert.match(com, /erroDoCarregar = null/);
  assert.match(com, /console\.warn/);
  assert.match(sem, /mostraErro\(erroDoCarregar/);
});

test('atualiza: libera os bloqueios no sucesso antes de repintar', () => {
  const f = pub('lembretes-faixa.js');
  const atualiza = f.slice(f.indexOf('async function atualiza'), f.indexOf('async function aoClicar'));
  assert.match(atualiza, /const minha = \+\+seqConsulta;/);
  assert.ok(atualiza.indexOf('liberaBloqueios(bloqueadas, minha)') < atualiza.indexOf('pinta()'));
});

test('carregar(): resposta sem a lista msgs é falha e não limpa a faixa de erro', () => {
  const c = pub('conversa.js');
  const i = c.indexOf('async function carregar(');
  const corpo = c.slice(i, c.indexOf('async function carregaAntigas', i));
  const val = corpo.indexOf('!Array.isArray(d.msgs)) throw');
  assert.ok(val > 0 && val < corpo.indexOf("mostraErro('')"), 'valida antes de aplicar e limpar a faixa');
  assert.doesNotMatch(corpo, /d\.msgs \|\| \[\]/);
});

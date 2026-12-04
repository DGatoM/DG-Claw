'use strict';
// Aviso único de segurança: regras puras (o que conta, texto, ordem, quando reabre) e a janela com um DOM simulado.
require('./_ds-stub');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const S = require('../public/seguranca-resumo');

const pub = (n) => fs.readFileSync(path.join(__dirname, '../public', n), 'utf8');
const AGORA = Date.parse('2026-10-31T12:00:00Z');
const HORA = 3600 * 1000;
const memoria = () => { const m = {}; return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, m }; };
const bol = (extra) => Object.assign({ id: 'GHSA-1', severidade: 'HIGH', componente: 'Pillow', titulo: 'Falha no Pillow', pendente: true, dispensado: false }, extra || {});
const achado = (extra) => Object.assign({ id: 'UBUNTU-CVE-1', aliases: [], nivel: 2, severidade: 'CRITICAL', nome_simples: 'Falha no kernel', estado: 'aberto' }, extra || {});
const ronda = (...a) => ({ niveis: { 1: [], 2: a, 3: [] } });
const item = (id, severidade) => ({ tipo: 'boletim', id, nome: id, severidade });

test('conta boletins não dispensados e achados nível 2 abertos; ignora dispensado, agendado, fora do ar e níveis 1 e 3', () => {
  const st = memoria();
  const itens = S.pontosEmRisco({
    boletins: [bol(), bol({ id: 'GHSA-2', dispensado: true }), bol({ id: 'GHSA-3', adiado_ate: '2026-11-01T00:00:00Z', severidade: 'LOW' })],
    ronda: { niveis: { 1: [achado({ id: 'N1', nivel: 1 })], 2: [achado(), achado({ id: 'AGEND', estado: 'agendado' })], 3: [achado({ id: 'N3', nivel: 3 })] } },
    emergencia: null, storage: st, agora: AGORA,
  });
  assert.deepEqual(itens.map((i) => i.id), ['UBUNTU-CVE-1', 'GHSA-1', 'GHSA-3'], 'mais graves primeiro; adiado ainda conta');
  assert.deepEqual(S.pontosEmRisco({ boletins: [bol()], ronda: ronda(achado()), emergencia: { estado: { cortado: true } }, storage: st, agora: AGORA }).map((i) => i.id), ['GHSA-1'], 'fora do ar: só o boletim conta');
  R_decidido(st, 'UBUNTU-CVE-1');
  assert.deepEqual(S.pontosEmRisco({ boletins: [], ronda: ronda(achado()), storage: st, agora: AGORA }), [], 'achado já decidido neste aparelho não conta');
});

function R_decidido(st, id) { require('../public/ronda-comum').marcaDecidido(st, id, AGORA); }

test('o mesmo problema como boletim e como achado (id ou alias) conta uma vez só', () => {
  const itens = S.pontosEmRisco({ boletins: [bol({ id: 'GHSA-1' })], ronda: ronda(achado({ id: 'CVE-9', aliases: ['GHSA-1'] }), achado({ id: 'GHSA-1' })), storage: memoria(), agora: AGORA });
  assert.deepEqual(itens.map((i) => i.id), ['GHSA-1']);
});

test('mesmo problema nas duas fontes fica com a gravidade maior, e isso reabre a janela', () => {
  const itens = S.pontosEmRisco({ boletins: [bol({ id: 'GHSA-1', severidade: 'HIGH' })], ronda: ronda(achado({ id: 'CVE-9', aliases: ['GHSA-1'], severidade: 'CRITICAL' })), storage: memoria(), agora: AGORA });
  assert.deepEqual(itens.map((i) => [i.id, i.severidade]), [['GHSA-1', 'CRITICAL']]);
  const antes = S.assinaturaDe(S.pontosEmRisco({ boletins: [bol({ id: 'GHSA-1', severidade: 'HIGH' })], ronda: ronda(), storage: memoria(), agora: AGORA }), AGORA);
  assert.equal(S.deveReabrir(itens, antes, AGORA + 1000), true);
});

test('fontes ausentes (null, sem rede) não derrubam: lista vazia', () => {
  assert.deepEqual(S.pontosEmRisco({ boletins: null, ronda: null, emergencia: null, storage: memoria(), agora: AGORA }), []);
  assert.deepEqual(S.pontosEmRisco({}), []);
  assert.deepEqual(S.pontosEmRisco({ boletins: [null, { id: 5 }], ronda: { nunca_rodou: true }, storage: memoria() }), []);
});

test('texto da contagem e do selo: singular e plural', () => {
  assert.equal(S.textoContagem(1), 'Encontramos 1 ponto que vale a pena revisar.');
  assert.equal(S.textoContagem(3), 'Encontramos 3 pontos que vale a pena revisar.');
  assert.equal(S.textoContagem(1, true), 'Encontramos 1 ponto de segurança que precisa da sua atenção.');
  assert.equal(S.textoContagem(3, true), 'Encontramos 3 pontos de segurança que precisam da sua atenção.');
  assert.equal(S.textoSelo(1), '1 ponto de segurança');
  assert.equal(S.textoSelo(4), '4 pontos de segurança');
  assert.equal(S.textoResto(1), 'e mais 1 ponto');
  assert.equal(S.textoResto(3), 'e mais 3 pontos');
});

test('lista da janela: no máximo 5, com "e mais X"', () => {
  const sete = Array.from({ length: 7 }, (_, i) => item('ID-' + i, 'HIGH'));
  const h = S.modalHtml(sete);
  assert.equal((h.match(/class="sr-item"/g) || []).length, 5);
  assert.match(h, /e mais 2 pontos/);
  assert.match(h, /Encontramos 7 pontos que vale a pena revisar/);
  assert.doesNotMatch(S.modalHtml(sete.slice(0, 5)), /e mais/);
  assert.match(S.modalHtml([item('A', 'LOW')]), /Encontramos 1 ponto que vale a pena revisar/);
});

test('janela: título, botões e escape do que vem da API', () => {
  const ruim = '<img src=x onerror=alert(1)>';
  const h = S.modalHtml([{ tipo: 'boletim', id: ruim, nome: ruim, severidade: ruim }]);
  assert.match(h, /Pontos de segurança para revisar/);
  assert.doesNotMatch(h, /em risco|explorada/);
  assert.match(h, /sr-caixa sr-normal/);
  assert.match(h, /data-sr="ver"[^>]*>Ver na Segurança</);
  assert.match(h, /id="srAgoraNao" data-sr="fechar">Agora não</);
  assert.match(h, /data-sr="ajuda"/);
  assert.doesNotMatch(h, /<img/i);
  assert.doesNotMatch(h, /[—–]/);
});

test('reabertura: lista vazia nunca abre; sem assinatura abre', () => {
  assert.equal(S.deveReabrir([], null, AGORA), false);
  assert.equal(S.deveReabrir([], S.assinaturaDe([item('A', 'HIGH')], AGORA), AGORA + 99 * HORA), false);
  assert.equal(S.deveReabrir([item('A', 'HIGH')], null, AGORA), true);
});

test('reabertura: mesmo conjunto dentro de 24 h não reabre; id novo, gravidade pior e 24 h reabrem', () => {
  const vistos = [item('A', 'HIGH'), item('B', 'LOW')];
  const ass = S.assinaturaDe(vistos, AGORA);
  assert.equal(S.deveReabrir(vistos, ass, AGORA + 23 * HORA), false);
  assert.equal(S.deveReabrir([item('B', 'LOW')], ass, AGORA + HORA), false, 'um ponto a menos não reabre');
  assert.equal(S.deveReabrir(vistos.concat(item('C', 'LOW')), ass, AGORA + HORA), true, 'id novo');
  assert.equal(S.deveReabrir([item('A', 'CRITICAL'), item('B', 'LOW')], ass, AGORA + HORA), true, 'gravidade pior');
  assert.equal(S.deveReabrir(vistos, ass, AGORA + 24 * HORA), true, '24 h depois');
  assert.equal(S.deveReabrir([item('A', 'MEDIUM')], ass, AGORA + HORA), false, 'gravidade menor não reabre');
});

test('assinatura: grava e lê do aparelho; lixo ou storage quebrado valem como "nunca fechou"', () => {
  const st = memoria();
  S.gravaAssinatura(st, [item('A', 'HIGH'), item('B', 'CRITICAL')], AGORA);
  assert.deepEqual(S.lerAssinatura(st), { ids: ['A', 'B'], pior: 0, exploradas: [], paradas: [], em: AGORA });
  st.setItem(S.CHAVE_ASSINATURA, '{lixo');
  assert.equal(S.lerAssinatura(st), null);
  assert.equal(S.lerAssinatura({ getItem() { throw new Error('sem acesso'); } }), null);
  assert.doesNotThrow(() => S.gravaAssinatura({ setItem() { throw new Error('sem acesso'); } }, [item('A', 'HIGH')], AGORA));
});

test('tutorial: cada passo diz o que é, como funciona e por que está aqui, sem travessão', () => {
  const passos = S.passosDoModal(null);
  for (const a of ['#srTexto', '#srLista', '#srVer', '#srAgoraNao']) assert.ok(passos.some((p) => p.alvo === a), a);
  for (const p of passos.concat([S.PASSO_SELO])) {
    for (const k of ['titulo', 'oque', 'como', 'porque']) assert.ok(p[k] && p[k].length > 3, `${p.alvo} ${k}`);
    assert.doesNotMatch(JSON.stringify(p), /[—–]/);
  }
  assert.equal(S.PASSO_SELO.alvo, '#seloSeguranca');
});

test('ligação nas telas: casca, conversa, service worker, tour da conversa e CSS de celular', () => {
  assert.match(pub('casca.js'), /\/seguranca-resumo\.js/);
  assert.match(pub('conversa.html'), /<script src="\/seguranca-resumo\.js"><\/script>/);
  assert.match(pub('sw.js'), /'\/seguranca-resumo\.js'/);
  assert.match(pub('sw.js'), /'\/seguranca-resumo\.css'/);
  assert.match(pub('conversa.js'), /DGSegurancaResumo\.passoSelo\(\)/);
  const css = pub('seguranca-resumo.css');
  assert.match(css, /@media \(max-width:420px\)/);
  assert.match(css, /overflow-y:auto/);
  assert.match(css, /min-height:3[2-9]px/);
});

/* ── a janela com um DOM simulado ──────────────────────────────────────── */
function elemento() {
  const el = {
    dataset: {}, hidden: false, textContent: '', innerHTML: '', removido: false, ouvintes: {}, filhos: [], attrs: {},
    setAttribute(k, v) { el.attrs[k] = v; }, focus() {},
    appendChild(f) { el.filhos.push(f); },
    insertBefore(f) { el.filhos.push(f); },
    addEventListener(tipo, fn) { el.ouvintes[tipo] = fn; },
    remove() { el.removido = true; },
    querySelector() { return null; },
  };
  return el;
}

function montaPagina({ boletins, ronda: r, caminho = '/', storage = memoria(), semRede = false, emergencia = null, storageBloqueado = false }) {
  const corpo = elemento();
  const teclas = [];
  const selos = [];
  const documento = {
    readyState: 'complete', head: elemento(), body: corpo,
    createElement: () => { const e = elemento(); selos.push(e); return e; },
    querySelector: () => null, getElementById: () => null,
    addEventListener() {}, removeEventListener(tipo, fn) { teclas.push(['rm', tipo]); },
  };
  const resposta = (json) => ({ ok: true, status: 200, json: async () => json });
  const ctx = {
    document: documento, localStorage: storage, location: { pathname: caminho, href: caminho },
    fetch: async (url) => {
      if (semRede) throw new Error('sem rede');
      if (url.endsWith('/boletins')) return resposta({ boletins });
      if (url.endsWith('/emergencia')) return emergencia ? emergencia() : resposta({ estado: { cortado: false } });
      const rr = typeof r === 'function' ? r() : r;
      if (rr && rr.__falha) return { ok: false, status: 500, json: async () => ({ erro: 'quebrou' }) };
      return resposta(rr);
    },
    dsIcone: (n) => '<svg class="ds-ico" data-ico="' + n + '"></svg>',
    setInterval() {}, console: { warn() {}, log() {}, error() {} },
  };
  if (storageBloqueado) Object.defineProperty(ctx, 'localStorage', { get() { throw new Error('SecurityError: acesso negado'); } });
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(pub('ronda-comum.js'), ctx);
  vm.runInContext(pub('seguranca-resumo.js'), ctx);
  return { ctx, corpo, selos, storage };
}

const janelas = (corpo) => corpo.filhos.filter((f) => f.id === 'srFundo');
async function espera(corpo) {
  for (let i = 0; i < 40; i++) await new Promise((res) => setImmediate(res));
}
const clique = (fundo, acao) => fundo.ouvintes.click({ target: { closest: () => ({ dataset: { sr: acao } }) } });

test('DOM: com 3 pontos abre UMA janela só; "Agora não" fecha tudo, grava a assinatura e a janela não volta sozinha', async () => {
  const { corpo, storage, ctx } = montaPagina({ boletins: [bol(), bol({ id: 'GHSA-2' })], ronda: ronda(achado()) });
  await espera(corpo);
  assert.equal(janelas(corpo).length, 1, 'uma janela só');
  const fundo = janelas(corpo)[0];
  assert.match(fundo.innerHTML, /Encontramos 3 pontos que vale a pena revisar/);
  assert.equal(fundo.attrs.role, 'dialog', 'no uso normal é dialog, não alertdialog');
  assert.match(fundo.innerHTML, /Pontos de segurança para revisar/);
  clique(fundo, 'fechar');
  assert.equal(fundo.removido, true);
  const ass = JSON.parse(storage.getItem(S.CHAVE_ASSINATURA));
  assert.deepEqual(ass.ids.sort(), ['GHSA-1', 'GHSA-2', 'UBUNTU-CVE-1']);
  assert.equal(ass.pior, 0);
  corpo.filhos.length = 0;
  await ctx.DGSegurancaResumo.atualiza();
  assert.equal(janelas(corpo).length, 0, 'mesmo conjunto dentro de 24 h: não reabre sozinha');
});

test('DOM: clique fora da caixa fecha como "Agora não"; "Ver na Segurança" grava e vai para /seguranca', async () => {
  const a = montaPagina({ boletins: [bol()], ronda: ronda() });
  await espera(a.corpo);
  const fundoA = janelas(a.corpo)[0];
  fundoA.ouvintes.click({ target: fundoA });
  assert.equal(fundoA.removido, true);
  assert.ok(a.storage.getItem(S.CHAVE_ASSINATURA));

  const b = montaPagina({ boletins: [bol()], ronda: ronda() });
  await espera(b.corpo);
  const fundoB = janelas(b.corpo)[0];
  clique(fundoB, 'ver');
  assert.equal(fundoB.removido, true);
  assert.equal(b.ctx.location.href, '/seguranca');
  assert.ok(b.storage.getItem(S.CHAVE_ASSINATURA));
});

test('DOM: na tela /seguranca a janela não abre sozinha; com falha de rede nada abre nem quebra; sem pontos nada abre', async () => {
  const naTela = montaPagina({ boletins: [bol()], ronda: ronda(achado()), caminho: '/seguranca' });
  await espera(naTela.corpo);
  assert.equal(janelas(naTela.corpo).length, 0);
  const semRede = montaPagina({ boletins: [bol()], ronda: ronda(), semRede: true });
  await espera(semRede.corpo);
  assert.equal(janelas(semRede.corpo).length, 0);
  const vazio = montaPagina({ boletins: [bol({ dispensado: true })], ronda: ronda() });
  await espera(vazio.corpo);
  assert.equal(janelas(vazio.corpo).length, 0);
});

test('DOM: assinatura antiga com id novo reabre; assinatura de 25 h atrás reabre', async () => {
  const st = memoria();
  S.gravaAssinatura(st, [item('GHSA-1', 'HIGH')], Date.now());
  const novo = montaPagina({ boletins: [bol(), bol({ id: 'GHSA-NOVO' })], ronda: ronda(), storage: st });
  await espera(novo.corpo);
  assert.equal(janelas(novo.corpo).length, 1, 'id novo');

  const velho = memoria();
  S.gravaAssinatura(velho, [item('GHSA-1', 'HIGH')], Date.now() - 25 * HORA);
  const dia = montaPagina({ boletins: [bol()], ronda: ronda(), storage: velho });
  await espera(dia.corpo);
  assert.equal(janelas(dia.corpo).length, 1, '25 h depois');
});

test('DOM: alerta que chega com a janela aberta não vira "visto" ao fechar e reabre na consulta seguinte', async () => {
  const boletins = [bol({ id: 'GHSA-BAIXO', severidade: 'LOW' })];
  const { corpo, storage, ctx } = montaPagina({ boletins, ronda: ronda() });
  await espera(corpo);
  const fundo = janelas(corpo)[0];
  assert.ok(fundo, 'abriu com o primeiro alerta');
  boletins.push(bol({ id: 'GHSA-CRITICO', severidade: 'CRITICAL' }));
  await ctx.DGSegurancaResumo.atualiza();
  assert.equal(janelas(corpo).length, 1, 'continua uma janela só');
  clique(fundo, 'fechar');
  const ass = JSON.parse(storage.getItem(S.CHAVE_ASSINATURA));
  assert.deepEqual(ass.ids, ['GHSA-BAIXO'], 'grava só o que a janela mostrou');
  corpo.filhos.length = 0;
  await ctx.DGSegurancaResumo.atualiza();
  assert.equal(janelas(corpo).length, 1, 'o alerta novo reabre a janela');
  assert.match(janelas(corpo)[0].innerHTML, /2 pontos que vale a pena revisar/);
});

test('DOM: emergência que deixa de responder não segura mais os alertas críticos escondidos', async () => {
  let falha = false;
  const emergencia = () => (falha
    ? { ok: false, status: 500, json: async () => ({ erro: 'quebrou' }) }
    : { ok: true, status: 200, json: async () => ({ estado: { cortado: true } }) });
  const { corpo, ctx } = montaPagina({ boletins: [], ronda: ronda(achado()), emergencia });
  await espera(corpo);
  assert.equal(janelas(corpo).length, 0, 'sistema fora do ar: a ronda não conta');
  falha = true;
  await ctx.DGSegurancaResumo.atualiza();
  assert.equal(janelas(corpo).length, 1, 'sem leitura boa da emergência, a falha crítica volta a aparecer');
});

test('DOM: navegador que bloqueia o localStorage ainda mostra o aviso', async () => {
  const { corpo } = montaPagina({ boletins: [bol({ severidade: 'CRITICAL' })], ronda: ronda(), storageBloqueado: true });
  await espera(corpo);
  assert.equal(janelas(corpo).length, 1);
  clique(janelas(corpo)[0], 'fechar');
  assert.equal(janelas(corpo)[0].removido, true);
});

/* ── boas-vindas e exceção da falha explorada ──────────────────────────── */
const explorado = (extra) => achado(Object.assign({ id: 'UBUNTU-CVE-KEV', explorada_ativamente: true, nome_simples: 'Falha no kernel explorada' }, extra || {}));
const ATE = new Date(AGORA + 3 * 24 * HORA).toISOString();
const cisa = (ok) => ({ fontes: [{ nome: 'CISA KEV', ok, motivo: null }], rodada_valida: ok });
const rondaCisa = (...a) => Object.assign(ronda(...a), cisa(true));
const ATE_VENCIDO = new Date(AGORA - HORA).toISOString();

test('boas-vindas: só vale com boas_vindas_ate no futuro em alguma fonte; ausente, null, vencido e lixo não valem', () => {
  assert.equal(S.emBoasVindas({ boletins: { boas_vindas_ate: ATE }, ronda: rondaCisa() }, AGORA), true);
  assert.equal(S.emBoasVindas({ boletins: null, ronda: Object.assign(rondaCisa(), { boas_vindas_ate: ATE }) }, AGORA), true);
  assert.equal(S.emBoasVindas({ boletins: { boas_vindas_ate: ATE }, ronda: null }, AGORA), false, 'ronda sem leitura válida: normal');
  const fimNunca = (h, aguardando) => ({ boletins: { boas_vindas_ate: new Date(AGORA + h * 3600 * 1000).toISOString() }, ronda: { nunca_rodou: true, aguardando_primeira_ronda: aguardando } });
  assert.equal(S.emBoasVindas(fimNunca(167, true), AGORA), true, 'primeira hora, ronda ainda por rodar: silêncio');
  assert.equal(S.emBoasVindas(fimNunca(167), AGORA), false, 'sem o campo do servidor: normal');
  assert.equal(S.emBoasVindas(fimNunca(143, false), AGORA), false, 'ronda que nunca rodou depois de 24 h (decisão do servidor): normal');
  assert.equal(S.emBoasVindas({ boletins: { boas_vindas_ate: ATE }, ronda: Object.assign(ronda(), cisa(false)) }, AGORA), false, 'CISA fora do ar: normal');
  assert.equal(S.emBoasVindas({ boletins: { boas_vindas_ate: ATE }, ronda: ronda() }, AGORA), false, 'sem a CISA na lista de fontes: normal');
  assert.equal(S.emBoasVindas({ boletins: { boletins: [] }, ronda: { niveis: {} } }, AGORA), false, 'cliente sem o campo: normal');
  assert.equal(S.emBoasVindas({ boletins: { boas_vindas_ate: null }, ronda: { boas_vindas_ate: null } }, AGORA), false);
  assert.equal(S.emBoasVindas({ boletins: { boas_vindas_ate: ATE_VENCIDO }, ronda: rondaCisa() }, AGORA), false, 'fim do período');
  assert.equal(S.emBoasVindas({ boletins: { boas_vindas_ate: ATE }, ronda: rondaCisa() }, Date.parse(ATE)), false, 'no instante exato do fim já acabou');
  assert.equal(S.emBoasVindas({ boletins: { boas_vindas_ate: 'ontem' }, ronda: { boas_vindas_ate: 5 } }, AGORA), false);
  assert.equal(S.emBoasVindas({ boletins: null, ronda: null }, AGORA), false, 'leitura que falhou não deduz período');
  assert.equal(S.emBoasVindas(null, AGORA), false);
});

test('exceção: achado explorado (ou boletim com o mesmo id ou alias) marca o ponto; sem o sinal, nada é explorado', () => {
  const a = S.pontosEmRisco({ boletins: [], ronda: ronda(explorado(), achado()), storage: memoria(), agora: AGORA });
  assert.deepEqual(a.map((i) => [i.id, !!i.explorada]).sort(), [['UBUNTU-CVE-1', false], ['UBUNTU-CVE-KEV', true]]);
  assert.equal(S.temExplorada(a), true);
  assert.equal(S.temExplorada(S.pontosEmRisco({ boletins: [bol()], ronda: ronda(achado()), storage: memoria(), agora: AGORA })), false);
  const porAlias = S.pontosEmRisco({ boletins: [bol({ id: 'GHSA-1' })], ronda: ronda(explorado({ id: 'CVE-9', aliases: ['GHSA-1'], exploradas_ids: ['GHSA-1'] })), storage: memoria(), agora: AGORA });
  assert.deepEqual(porAlias.map((i) => [i.id, i.explorada]), [['GHSA-1', true]]);
  const semConfirmar = S.pontosEmRisco({ boletins: [bol({ id: 'GHSA-1' })], ronda: ronda(explorado({ id: 'CVE-9', aliases: ['GHSA-1'] })), storage: memoria(), agora: AGORA });
  assert.deepEqual(semConfirmar.map((i) => [i.id, i.explorada]).sort(), [['CVE-9', true], ['GHSA-1', undefined]], 'sem exploradas_ids só o id do achado é confirmado; o boletim não o cobre, então os dois ficam');
  const porRelacionado = S.pontosEmRisco({ boletins: [bol({ id: 'GHSA-7', relacionados: ['CVE-9'] })], ronda: ronda(explorado({ id: 'CVE-9' })), storage: memoria(), agora: AGORA });
  assert.equal(porRelacionado.find((i) => i.id === 'GHSA-7').explorada, true, 'o boletim cujo relacionado bate com um achado explorado conta');
  const decidido = memoria();
  R_decidido(decidido, 'CVE-9');
  const soBoletim = S.pontosEmRisco({ boletins: [bol({ id: 'GHSA-7', relacionados: ['CVE-9'] })], ronda: ronda(explorado({ id: 'CVE-9' })), storage: decidido, agora: AGORA });
  assert.equal(soBoletim.find((i) => i.id === 'GHSA-7').explorada, true, 'decidido neste aparelho não apaga o fato de estar explorada');
  assert.equal(S.pontosEmRisco({ boletins: [bol({ id: 'GHSA-7', relacionados: ['CVE-9'] })], ronda: ronda(explorado({ id: 'CVE-9' })), emergencia: { estado: { cortado: true } }, storage: memoria(), agora: AGORA })[0].explorada, undefined, 'sistema fora do ar: nada é explorado');
  assert.equal(S.pontosEmRisco({ boletins: [bol({ id: 'GHSA-8' })], ronda: ronda(explorado({ id: 'GHSA-8', estado: 'agendado' })), storage: memoria(), agora: AGORA })[0].explorada, undefined, 'só o explorado ainda aberto conta');
});

test('podeAbrirSozinha: em boas-vindas só com falha explorada; fora delas sempre', () => {
  assert.equal(S.podeAbrirSozinha([item('A', 'HIGH')], true), false);
  assert.equal(S.podeAbrirSozinha([Object.assign(item('A', 'HIGH'), { explorada: true })], true), true);
  assert.equal(S.podeAbrirSozinha([item('A', 'HIGH')], false), true);
});

test('exceção na janela: título, texto e borda de alerta; no uso normal, título calmo e sem vermelho', () => {
  assert.equal(S.titulo(false), 'Pontos de segurança para revisar');
  assert.equal(S.titulo(true), 'Uma falha que afeta o seu sistema está sendo explorada');
  const h = S.modalHtml([Object.assign(item('A', 'CRITICAL'), { explorada: true }), item('B', 'LOW')]);
  assert.match(h, /sr-caixa sr-critica/);
  assert.match(h, /Uma falha que afeta o seu sistema está sendo explorada/);
  assert.match(h, /Encontramos 2 pontos de segurança que precisam da sua atenção/);
  const css = pub('seguranca-resumo.css');
  assert.match(css, /\.sr-critica\{border-top-color:#b3261e\}/);
  assert.doesNotMatch(css.split('.sr-critica')[0], /border-top:6px solid #b3261e/, 'o padrão não é vermelho');
});

test('reabertura: ponto que passa a ser explorado reabre mesmo dentro de 24 h; já visto como explorado não', () => {
  const antes = S.assinaturaDe([item('A', 'CRITICAL')], AGORA);
  const depois = [Object.assign(item('A', 'CRITICAL'), { explorada: true })];
  assert.equal(S.deveReabrir(depois, antes, AGORA + HORA), true);
  assert.equal(S.deveReabrir(depois, S.assinaturaDe(depois, AGORA), AGORA + HORA), false);
  assert.equal(S.deveReabrir(depois, { ids: ['A'], pior: 0, em: AGORA }, AGORA + HORA), true, 'assinatura antiga, sem o campo, conta como "não vista como explorada"');
});

test('tutorial do selo explica as boas-vindas e a exceção', () => {
  assert.match(S.PASSO_SELO.como, /7 primeiros dias/);
  assert.match(S.PASSO_SELO.como, /explorada/);
});

test('DOM: em boas-vindas a janela não abre sozinha e o selo aparece; fim do período: abre', async () => {
  const dentro = montaPagina({ boletins: [bol()], ronda: Object.assign(rondaCisa(achado()), { boas_vindas_ate: new Date(Date.now() + 3 * 24 * HORA).toISOString() }) });
  await espera(dentro.corpo);
  assert.equal(janelas(dentro.corpo).length, 0, 'nada de janela no primeiro acesso');
  assert.ok(dentro.selos.some((e) => e.id === 'seloSeguranca' && e.hidden === false && /2 pontos de segurança/.test(e.innerHTML)), 'o selo discreto continua');
  const fim = montaPagina({ boletins: [bol()], ronda: Object.assign(ronda(), { boas_vindas_ate: new Date(Date.now() - HORA).toISOString() }) });
  await espera(fim.corpo);
  assert.equal(janelas(fim.corpo).length, 1, 'período encerrado: comportamento normal');
  const semCampo = montaPagina({ boletins: [bol()], ronda: ronda() });
  await espera(semCampo.corpo);
  assert.equal(janelas(semCampo.corpo).length, 1, 'cliente sem o campo: normal');
});

test('DOM: em boas-vindas, a falha explorada abre a janela de exceção (alertdialog) mesmo assim', async () => {
  const ate = new Date(Date.now() + 3 * 24 * HORA).toISOString();
  const { corpo } = montaPagina({ boletins: [], ronda: Object.assign(rondaCisa(explorado()), { boas_vindas_ate: ate }) });
  await espera(corpo);
  assert.equal(janelas(corpo).length, 1);
  assert.equal(janelas(corpo)[0].attrs.role, 'alertdialog');
  assert.match(janelas(corpo)[0].innerHTML, /Uma falha que afeta o seu sistema está sendo explorada/);
});

test('DOM: leitura da ronda que falha não deduz boas-vindas (a janela abre como sempre)', async () => {
  const { corpo } = montaPagina({ boletins: [bol()], ronda: ronda() });
  await espera(corpo);
  assert.equal(janelas(corpo).length, 1);
});

test('DOM: boletim em boas-vindas com a ronda sem leitura ou sem a CISA não é silenciado (a janela abre)', async () => {
  const ate = new Date(Date.now() + 3 * 24 * HORA).toISOString();
  const b = montaPagina({ boletins: [bol()], ronda: Object.assign(ronda(), { boas_vindas_ate: ate }) });
  await espera(b.corpo);
  assert.equal(janelas(b.corpo).length, 1, 'ronda sem a CISA: normal');
  const c = montaPagina({ boletins: [bol()], ronda: Object.assign(ronda(), cisa(false), { boas_vindas_ate: ate }) });
  await espera(c.corpo);
  assert.equal(janelas(c.corpo).length, 1, 'CISA indisponível numa ronda parcial: normal');
  const d = montaPagina({ boletins: [bol()], ronda: Object.assign(rondaCisa(), { boas_vindas_ate: ate }) });
  await espera(d.corpo);
  assert.equal(janelas(d.corpo).length, 0, 'ronda boa com a CISA: silencia');
});

test('DOM: leitura antiga da ronda não autoriza o silêncio quando a consulta atual falha', async () => {
  const ate = new Date(Date.now() + 3 * 24 * HORA).toISOString();
  let falha = false;
  const boletins = [];
  const { corpo, ctx } = montaPagina({ boletins, ronda: () => (falha ? { __falha: true } : Object.assign(rondaCisa(), { boas_vindas_ate: ate })) });
  await espera(corpo);
  assert.equal(janelas(corpo).length, 0);
  // um boletim crítico chega na consulta em que /ronda quebra: o cache da ronda não pode segurar a janela
  boletins.push(bol());
  falha = true;
  await ctx.DGSegurancaResumo.atualiza();
  assert.equal(janelas(corpo).length, 1);
});

test('achado explorado que voltou a ficar aberto prevalece sobre a decisão local antiga', () => {
  const st = memoria();
  R_decidido(st, 'UBUNTU-CVE-KEV');
  const itens = S.pontosEmRisco({ boletins: [], ronda: ronda(explorado()), storage: st, agora: AGORA });
  assert.deepEqual(itens.map((i) => [i.id, i.explorada]), [['UBUNTU-CVE-KEV', true]]);
  assert.deepEqual(S.pontosEmRisco({ boletins: [], ronda: ronda(achado({ id: 'COMUM' })), storage: (() => { const m = memoria(); R_decidido(m, 'COMUM'); return m; })(), agora: AGORA }), [], 'sem exploração, a decisão segue valendo');
});

test('falha explorada vem antes das mais graves, entra na lista cortada e é identificada na linha', () => {
  const boletins = [1, 2, 3, 4, 5].map(n => ({ id: 'B-' + n, titulo: 'Boletim ' + n, severidade: 'CRITICAL' }))
    .concat([{ id: 'B-exp', titulo: 'Explorada', severidade: 'HIGH', relacionados: ['X-1'] }]);
  const ronda = { niveis: { 1: [], 2: [], 3: [{ id: 'X-1', estado: 'aberto', explorada_ativamente: true, severidade: 'HIGH' }] } };
  const itens = S.pontosEmRisco({ boletins, ronda, storage: memoria(), agora: AGORA });
  assert.equal(itens[0].id, 'B-exp');
  assert.match(S.modalHtml(itens), /Explorada<\/span>[^]*sendo explorada/);
  assert.equal(S.modalHtml(itens).split('sendo explorada</span>').length, 2, 'só a linha da falha explorada');
});

test('boas-vindas: quem decide se a rodada vale é o servidor (rodada_valida), não o relógio do aparelho', () => {
  const base = Object.assign(rondaCisa(), { boas_vindas_ate: ATE });
  assert.equal(S.emBoasVindas({ boletins: null, ronda: base }, AGORA), true);
  assert.equal(S.emBoasVindas({ boletins: null, ronda: Object.assign({}, base, { rodada_valida: false }) }, AGORA), false);
  const sem = Object.assign({}, base); delete sem.rodada_valida;
  assert.equal(S.emBoasVindas({ boletins: null, ronda: sem }, AGORA), false, 'campo ausente: normal');
  assert.equal(S.emBoasVindas({ boletins: null, ronda: Object.assign({}, base, { proxima_em: '2000-01-01T00:00:00Z' }) }, AGORA), true, 'o relógio do aparelho não entra na conta');
});

test('dedupe: a CVE que só aparece em relacionados do boletim não vira uma segunda linha', () => {
  const itens = S.pontosEmRisco({ boletins: [bol({ id: 'GHSA-7', relacionados: ['CVE-9'] })], ronda: ronda(explorado({ id: 'CVE-9' })), storage: memoria(), agora: AGORA });
  assert.deepEqual(itens.map((i) => [i.id, i.explorada]), [['GHSA-7', true]]);
});

test('boletim que pede parar um serviço abre a janela mesmo em boas-vindas, no tom normal', () => {
  const itens = S.pontosEmRisco({ boletins: [bol({ acao: 'parar-servico' })], ronda: null, storage: memoria(), agora: AGORA });
  assert.equal(itens[0].parar, true);
  assert.equal(S.podeAbrirSozinha(itens, true), true);
  assert.equal(S.temExplorada(itens), false, 'sem exploração o título segue o tom normal');
  assert.equal(S.titulo(S.temExplorada(itens)), S.TITULO_NORMAL);
  const outros = S.pontosEmRisco({ boletins: [bol({ acao: 'atualizar-dgclaw' })], ronda: null, storage: memoria(), agora: AGORA });
  assert.equal(S.podeAbrirSozinha(outros, true), false);
});

test('a assinatura guarda os ids explorados que o boletim agrupa: uma segunda CVE explorada reabre a janela', () => {
  const b = bol({ id: 'GHSA-1', relacionados: ['CVE-A', 'CVE-B'] });
  const antes = S.pontosEmRisco({ boletins: [b], ronda: ronda(achado({ id: 'CVE-A', explorada_ativamente: true })), storage: memoria(), agora: AGORA });
  const ass = S.assinaturaDe(antes, AGORA);
  assert.deepEqual(ass.exploradas, ['CVE-A']);
  const depois = S.pontosEmRisco({ boletins: [b], ronda: ronda(achado({ id: 'CVE-A', explorada_ativamente: true }), achado({ id: 'CVE-B', explorada_ativamente: true })), storage: memoria(), agora: AGORA + HORA });
  assert.equal(depois.length, 1, 'uma linha por boletim');
  assert.equal(S.deveReabrir(depois, ass, AGORA + HORA), true);
  assert.equal(S.deveReabrir(antes, ass, AGORA + HORA), false);
});

test('so os ids confirmados pela CISA (exploradas_ids) contam como explorados; sem o campo, so o id do achado', () => {
  const usn = bol({ id: 'USN-1', relacionados: ['CVE-A', 'CVE-B'] });
  const comCampo = S.pontosEmRisco({ boletins: [usn], ronda: ronda(achado({ id: 'CVE-A', aliases: ['CVE-B'], explorada_ativamente: true, exploradas_ids: ['CVE-A'] })), storage: memoria(), agora: AGORA });
  assert.deepEqual(S.assinaturaDe(comCampo, AGORA).exploradas, ['CVE-A'], 'o alias CVE-B nao foi confirmado');
  const segundoBoletim = bol({ id: 'USN-2', relacionados: ['CVE-B'] });
  const itens = S.pontosEmRisco({ boletins: [segundoBoletim], ronda: ronda(achado({ id: 'CVE-A', aliases: ['CVE-B'], explorada_ativamente: true, exploradas_ids: ['CVE-A'] })), storage: memoria(), agora: AGORA });
  assert.equal(itens.find((i) => i.id === 'USN-2').explorada, undefined, 'boletim da CVE nao confirmada nao recebe o rotulo');
  assert.equal(itens.find((i) => i.id === 'CVE-A').explorada, true, 'a CVE confirmada que nenhum boletim cobre continua na lista');
  assert.equal(S.podeAbrirSozinha(itens, true), true, 'em boas-vindas a janela abre');
  const coberto = S.pontosEmRisco({ boletins: [bol({ id: 'USN-3', relacionados: ['CVE-A'] })], ronda: ronda(achado({ id: 'CVE-A', aliases: ['CVE-B'], explorada_ativamente: true, exploradas_ids: ['CVE-A'] })), storage: memoria(), agora: AGORA });
  assert.deepEqual(coberto.map((i) => [i.id, i.explorada]), [['USN-3', true]], 'tudo coberto: uma linha so');
  const semCampo = S.pontosEmRisco({ boletins: [], ronda: ronda(achado({ id: 'CVE-A', aliases: ['CVE-B'], explorada_ativamente: true })), storage: memoria(), agora: AGORA });
  assert.deepEqual(S.assinaturaDe(semCampo, AGORA).exploradas, ['CVE-A']);
});

test('pedido de parada: vem antes no recorte, tem rotulo proprio e a mudanca de acao reabre a janela', () => {
  const cinco = [1, 2, 3, 4, 5].map((n) => bol({ id: 'GHSA-C' + n, severidade: 'CRITICAL' }));
  const itens = S.pontosEmRisco({ boletins: cinco.concat([bol({ id: 'GHSA-P', severidade: 'HIGH', acao: 'parar-servico' })]), ronda: null, storage: memoria(), agora: AGORA });
  assert.equal(itens[0].id, 'GHSA-P', 'entra na frente do corte de cinco linhas');
  assert.ok(S.recorta(itens).mostrados.some((i) => i.id === 'GHSA-P'));
  const paradas = [1, 2, 3, 4, 5].map((n) => bol({ id: 'GHSA-S' + n, severidade: 'CRITICAL', acao: 'parar-servico' }));
  const comExplorada = S.pontosEmRisco({ boletins: paradas, ronda: ronda(achado({ id: 'CVE-X', severidade: 'HIGH', explorada_ativamente: true })), storage: memoria(), agora: AGORA });
  assert.equal(comExplorada[0].id, 'CVE-X', 'a explorada motiva o título e nunca fica fora do corte');
  const antes = S.pontosEmRisco({ boletins: [bol({ acao: 'aguardar' })], ronda: null, storage: memoria(), agora: AGORA });
  const ass = S.assinaturaDe(antes, AGORA);
  const depois = S.pontosEmRisco({ boletins: [bol({ acao: 'parar-servico' })], ronda: null, storage: memoria(), agora: AGORA + HORA });
  assert.equal(S.deveReabrir(antes, ass, AGORA + HORA), false);
  assert.equal(S.deveReabrir(depois, ass, AGORA + HORA), true, 'passou a pedir parada');
  assert.equal(S.deveReabrir(depois, S.assinaturaDe(depois, AGORA), AGORA + HORA), false);
});

test('o id confirmado que ficou fora dos aliases publicados casa com o boletim e não vira segunda linha', () => {
  const usn = bol({ id: 'USN-9', relacionados: ['CVE-A'] });
  const itens = S.pontosEmRisco({ boletins: [usn], ronda: ronda(achado({ id: 'USN-9-RONDA', aliases: [], explorada_ativamente: true, exploradas_ids: ['CVE-A'] })), storage: memoria(), agora: AGORA });
  assert.deepEqual(itens.map((i) => [i.id, i.explorada]), [['USN-9', true]], 'uma CVE, uma linha');
});

test('recorta: explorada e pedido de parada nunca são cortados, mesmo passando de cinco', () => {
  const exp = [1, 2, 3, 4, 5].map((n) => Object.assign(item('E' + n, 'HIGH'), { explorada: true }));
  const par = Object.assign(item('P', 'MEDIUM'), { parar: true });
  const comuns = [item('C1', 'CRITICAL'), item('C2', 'CRITICAL')];
  const r = S.recorta(exp.concat([par], comuns));
  assert.deepEqual(r.mostrados.map((i) => i.id), ['E1', 'E2', 'E3', 'E4', 'E5', 'P']);
  assert.equal(r.resto, 2);
  const folga = S.recorta([item('C1', 'LOW'), item('C2', 'LOW'), Object.assign(item('P', 'LOW'), { parar: true })], 2);
  assert.deepEqual(folga.mostrados.map((i) => i.id), ['P', 'C1']);
});

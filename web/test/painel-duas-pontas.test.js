'use strict';
// As duas pontas do painel isolado JUNTAS: os scripts REAIS (a moldura, na origem do Web, e a ponte, dentro do iframe) ligados por
// MessageChannel do Node, com DOM e servidores simulados. Cada ponta tem testes próprios, e foi assim que uma delas deixou de
// mandar o campo que a outra exige sem nenhum teste perceber: aqui o teste NÃO acrescenta nada que a ponta real omita.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const pub = (n) => fs.readFileSync(path.join(__dirname, '../public', n), 'utf8');
const PONTE = fs.readFileSync(path.join(__dirname, '../../panel/public/js/casca-ponte.js'), 'utf8');
const TOKEN = 'u'.repeat(24) + '.' + 'm'.repeat(43);
const ORIGEM = 'https://web.exemplo.test';
// Porta com ouvinte mantém o Node vivo: as do teste são fechadas no fim.
const portasAbertas = [];
class CanalDeTeste extends MessageChannel { constructor() { super(); portasAbertas.push(this.port1, this.port2); } }
test.after(() => { for (const p of portasAbertas) p.close(); });
const dorme = (ms) => new Promise((r) => setTimeout(r, ms));
async function espera(cond, motivo, ms = 2000) {
  const fim = Date.now() + ms;
  while (Date.now() < fim) { if (cond()) return; await dorme(5); }
  assert.fail('não aconteceu a tempo: ' + motivo);
}

class Elemento {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.ouvintes = {}; this.textContent = ''; this.id = ''; this.disabled = false; }
  setAttribute(n, v) { this.attrs[n] = v; }
  getAttribute(n) { return this.attrs[n] === undefined ? null : this.attrs[n]; }
  append(...f) { this.children.push(...f); }
  appendChild(f) { this.children.push(f); return f; }
  addEventListener(t, f) { this.ouvintes[t] = f; }
  focus() { this.doc.activeElement = this; }
  remove() { this.removido = true; if (this.doc) this.doc.body.children = this.doc.body.children.filter((x) => x !== this); }
  achar(id) { if (this.id === id) return this; for (const f of this.children) { const r = f.achar && f.achar(id); if (r) return r; } return null; }
}

/** A moldura real (painel-operacoes.js + painel-moldura.js) numa janela de topo simulada. */
function montaMoldura(servidor) {
  const doc = { activeElement: null, visibilityState: 'visible', ouvintes: {}, body: null };
  const mk = (tag, id) => { const e = new Elemento(tag); e.id = id || ''; e.doc = doc; return e; };
  doc.createElement = (t) => mk(t);
  doc.addEventListener = (t, f) => { doc.ouvintes[t] = f; };
  doc.removeEventListener = (t) => { delete doc.ouvintes[t]; };
  doc.body = mk('body');
  const quadro = mk('iframe', 'painelQuadro'); quadro.attrs.sandbox = 'allow-scripts allow-forms allow-downloads';
  const erro = mk('p', 'painelErro'); const nome = mk('span', 'nomeAgente'); nome.textContent = 'Agente de Teste';
  doc.getElementById = (id) => ({ painelQuadro: quadro, painelErro: erro, nomeAgente: nome })[id] || null;
  const ouvintes = {}; const intervalos = [];
  const casca = { monta() {}, ativa() {}, extras() {}, tutorialMenu() {} };
  const loc = { pathname: '/p/ana', hash: '', search: '', assign() {} };
  const janela = {
    document: doc, location: loc, history: { replaceState() {} }, crypto: require('node:crypto').webcrypto, navigator: {}, localStorage: { getItem: () => null },
    MessageChannel: CanalDeTeste, console, Promise, Object, Array, String, JSON, Set, Error, Uint8Array, encodeURIComponent, decodeURIComponent, clearTimeout,
    setTimeout: (f, ms) => setTimeout(f, ms >= 500 ? 5 : ms),   // o Confirmar só habilita 500 ms depois: aqui, 5
    setInterval: (f, ms) => { intervalos.push({ f, ms }); return intervalos.length; },
    DGCasca: casca, fetch: servidor.fetchDoWeb,
    addEventListener: (t, f) => { ouvintes[t] = f; },
  };
  janela.window = janela;
  quadro.contentWindow = null;
  Object.defineProperty(quadro, 'src', { get() { return this._src; }, set(v) { this._src = v; servidor.aoNovoSrc(v); } });
  const ctx = vm.createContext(janela);
  vm.runInContext(pub('painel-operacoes.js'), ctx);
  vm.runInContext(pub('painel-moldura.js'), ctx);
  return { janela, quadro, doc, ouvintes, intervalos, nome };
}

/** O iframe: um documento com a ponte REAL carregada. `pai` entrega ao topo como a janela dele veria (source = esta janela). */
function montaDocumento(moldura, srcDoIframe, servidor) {
  const hash = srcDoIframe.includes('#') ? srcDoIframe.slice(srcDoIframe.indexOf('#')) : '';
  const ouvintes = {};
  const loc = { hash, pathname: '/pv/' + TOKEN + '/index.html', search: '', href: ORIGEM + '/pv/' + TOKEN + '/index.html' };
  const filho = { DGCLAW_BASE: '/pv/' + TOKEN, location: loc, history: { replaceState(_a, _b, url) { loc.hash = url.includes('#') ? url.slice(url.indexOf('#')) : ''; } } };
  const pai = {
    postMessage(dados, _alvo, transferidos) {
      const copia = structuredClone(dados);
      setImmediate(() => moldura.ouvintes.message({ source: filho, data: copia, ports: transferidos || [] }));
    },
  };
  filho.parent = pai;
  filho.window = filho;
  filho.addEventListener = (t, f) => { ouvintes[t] = f; };
  filho.document = { addEventListener() {}, documentElement: { dataset: {} } };
  filho.fetch = servidor.fetchDaApi;
  // a moldura fala com o iframe por quadro.contentWindow.postMessage: source é o pai desta janela
  filho.postMessage = (dados, _alvo, transferidos) => {
    const copia = structuredClone(dados);
    setImmediate(() => ouvintes.message && ouvintes.message({ source: pai, data: copia, ports: transferidos || [] }));
  };
  const naoUnref = (f, ms) => { const t = setTimeout(f, ms); if (t.unref) t.unref(); return t; };
  const ctx = vm.createContext(Object.assign(filho, {
    console, Promise, Object, Array, String, JSON, URL, Headers, Response, Math, MessageChannel: CanalDeTeste, setTimeout: naoUnref, clearTimeout, Request: undefined,
  }));
  vm.runInContext(PONTE, ctx);
  return filho;
}

/** O Web e a API simulados. `api` é o segredo que a API aceita no momento. */
function montaServidor() {
  const s = {
    emissoes: 0, api: null, chamadasApi: [], confirmacoesPedidas: [], bilhetesValidos: new Set(), srcs: [], moldura: null,
    fetchDoWeb: async (url, init) => {
      const json = (status, corpo) => new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });
      if (url.endsWith('/painel-token')) { s.emissoes++; s.api = 'api-' + s.emissoes + '-' + 'z'.repeat(30); return json(200, { ok: true, token: TOKEN, api: s.api }); }
      if (url.endsWith('/painel-confirmacao')) {
        const corpo = JSON.parse(init.body);
        s.confirmacoesPedidas.push(corpo);
        const bilhete = 'bilhete-' + s.confirmacoesPedidas.length + '-' + 'k'.repeat(20);
        s.bilhetesValidos.add(bilhete);
        return json(200, { ok: true, bilhete });
      }
      return json(404, { ok: false, erro: 'rota inesperada: ' + url });
    },
    aoNovoSrc: (v) => { s.srcs.push(v); },
    fetchDaApi: async (url, init) => {
      const h = new Headers((init && init.headers) || undefined);
      const u = new URL(String(url), ORIGEM);
      const metodo = ((init && init.method) || 'GET').toUpperCase();
      s.chamadasApi.push({ caminho: u.pathname.slice(('/pv/' + TOKEN).length), metodo, painel: h.get('x-dgclaw-painel'), confirmacao: h.get('x-dgclaw-confirmacao') });
      const json = (status, corpo) => new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });
      if (h.get('x-dgclaw-painel') !== s.api) return json(401, { ok: false, codigo: 'painel_credencial' });
      if (u.pathname.endsWith('/api/cofre/aplicar')) {
        const b = h.get('x-dgclaw-confirmacao');
        if (!b) return json(428, { ok: false, codigo: 'confirmar', operacao: 'cofre-aplicar' });
        if (!s.bilhetesValidos.has(b)) return json(403, { ok: false, erro: 'bilhete inválido' });
        s.bilhetesValidos.delete(b);
        return json(200, { ok: true, aplicado: true });
      }
      return json(200, { ok: true, config: true });
    },
  };
  return s;
}

/** Sobe a moldura e o documento inicial do painel (o que a moldura abriu: o src leva o nonce). */
async function abrePainel() {
  const servidor = montaServidor();
  const moldura = montaMoldura(servidor);
  await espera(() => servidor.srcs.length === 1, 'a moldura pôr o endereço do iframe');
  let documento = montaDocumento(moldura, servidor.srcs[0], servidor);
  moldura.quadro.contentWindow = documento;
  moldura.quadro.ouvintes.load();   // o load que a própria moldura provocou
  const aberto = { servidor, moldura, documento, recarrega() {} };
  return aberto;
}

const lerConfig = (doc) => doc.fetch('/pv/' + TOKEN + '/api/config');

test('a primeira leitura de /api/config chega à API com o X-DGClaw-Painel entregue pela moldura', async () => {
  const { servidor, documento } = await abrePainel();
  const r = await Promise.race([lerConfig(documento), dorme(2000).then(() => null)]);
  assert.ok(r, 'a leitura venceu o prazo: a credencial não chegou à ponte');
  assert.equal(r.status, 200);
  assert.equal(servidor.chamadasApi.length, 1, 'uma chamada, e já com o segredo');
  assert.equal(servidor.chamadasApi[0].painel, servidor.api);
});

test('renovação: a API recusa o segredo vencido, a ponte pede outro pelo canal e repete; a renovação periódica da moldura também chega', async () => {
  const { servidor, moldura, documento } = await abrePainel();
  assert.equal((await lerConfig(documento)).status, 200);
  const antes = servidor.api;
  servidor.api = 'api-vencida-trocada-' + 'q'.repeat(20);   // o segredo que a ponte tem deixou de valer
  servidor.emissoes = 10;
  // a próxima emissão da moldura passa a ser a que a API aceita: o segredo novo
  const emiteOriginal = servidor.fetchDoWeb;
  servidor.fetchDoWeb = async (url, init) => { const r = await emiteOriginal(url, init); return r; };
  const r = await lerConfig(documento);
  assert.equal(r.status, 200, 'depois do 401 painel_credencial a ponte pediu outro e repetiu');
  const c = servidor.chamadasApi.filter((x) => x.caminho === '/api/config');
  assert.equal(c.length, 3, 'primeira, a recusada e a repetida');
  assert.equal(c[1].painel, antes);
  assert.equal(c[2].painel, servidor.api);
  assert.notEqual(c[2].painel, antes);
  // renovação periódica (4 min, aba visível)
  const quatroMin = moldura.intervalos.find((i) => i.ms === 4 * 60 * 1000);
  assert.ok(quatroMin, 'a moldura agenda a renovação de 4 minutos');
  quatroMin.f();
  await espera(() => servidor.emissoes === 12 || servidor.api !== c[2].painel, 'a moldura renovar sozinha');
  await dorme(30);
  const r2 = await lerConfig(documento);
  assert.equal(r2.status, 200);
  assert.equal(servidor.chamadasApi.at(-1).painel, servidor.api, 'a leitura seguinte já usa o segredo da renovação periódica');
});

test('confirmação: o 428 vira diálogo na moldura, o bilhete volta pelo canal e o pedido é repetido com ele; cancelar devolve o motivo e não repete', async () => {
  const { servidor, moldura, documento } = await abrePainel();
  const p = documento.fetch('/pv/' + TOKEN + '/api/cofre/aplicar', { method: 'POST' });
  await espera(() => moldura.doc.body.children.some((f) => !f.removido), 'o diálogo de confirmação abrir na moldura');
  const caixa = moldura.doc.body.children.find((f) => !f.removido);
  const confirmar = caixa.achar('pmConfirmar');
  await espera(() => confirmar.disabled === false, 'o botão Confirmar habilitar');
  confirmar.ouvintes.click();
  const r = await Promise.race([p, dorme(2000).then(() => null)]);
  assert.ok(r, 'o pedido não voltou: o bilhete não chegou à ponte');
  assert.equal(r.status, 200);
  const aplica = servidor.chamadasApi.filter((x) => x.caminho === '/api/cofre/aplicar');
  assert.equal(aplica.length, 2, 'o pedido original e a repetição');
  assert.equal(aplica[0].confirmacao, null);
  assert.match(aplica[1].confirmacao, /^bilhete-1-/, 'a repetição leva o bilhete que a moldura pediu ao servidor');
  assert.equal(servidor.confirmacoesPedidas.length, 1);

  const q = documento.fetch('/pv/' + TOKEN + '/api/cofre/aplicar', { method: 'POST' });
  await espera(() => moldura.doc.body.children.some((f) => !f.removido), 'o segundo diálogo');
  moldura.doc.body.children.find((f) => !f.removido).achar('pmCancelar').ouvintes.click();
  const rq = await Promise.race([q, dorme(2000).then(() => null)]);
  assert.ok(rq, 'o cancelamento não voltou à ponte');
  assert.equal(rq.status, 403);
  const corpo = await rq.json();
  assert.equal(corpo.codigo, 'cancelado');
  assert.match(corpo.erro, /cancelou/);
  assert.equal(servidor.chamadasApi.filter((x) => x.caminho === '/api/cofre/aplicar').length, 3, 'cancelar não repete o pedido (um só pedido novo, sem repetição)');
  assert.equal(servidor.confirmacoesPedidas.length, 1, 'e nenhum bilhete foi pedido');
});

test('documento trocado no iframe não recebe a credencial: nem o que não conhece o nonce, nem o que chega depois do load', async () => {
  const { servidor, moldura, documento } = await abrePainel();
  assert.equal((await lerConfig(documento)).status, 200);
  // um link leva o iframe a outro documento (sem o nonce): o load que a moldura não provocou fecha o canal
  const intruso = montaDocumento(moldura, ORIGEM + '/pagina-externa', servidor);
  moldura.quadro.contentWindow = intruso;
  const chamadasAntes = servidor.chamadasApi.length;
  moldura.quadro.ouvintes.load();
  const pendente = lerConfig(intruso).then(() => 'resolveu', () => 'rejeitou');
  await dorme(150);
  assert.equal(servidor.chamadasApi.length, chamadasAntes, 'o documento sem o nonce não conseguiu chamar a API (nenhuma credencial chegou)');
  assert.equal(await Promise.race([pendente, dorme(10).then(() => 'esperando')]), 'esperando');
  // a moldura expulsou a página e reabriu o painel: o documento legítimo da nova abertura ganha o canal
  await espera(() => servidor.srcs.length >= 3, 'a moldura reabrir o painel com acesso novo');
  const novo = montaDocumento(moldura, servidor.srcs.at(-1), servidor);
  moldura.quadro.contentWindow = novo;
  moldura.quadro.ouvintes.load();
  assert.equal((await Promise.race([lerConfig(novo), dorme(2000).then(() => ({ status: 0 }))])).status, 200);
});

test('cadeado: ao travar a moldura fecha o canal e descarrega o iframe; ao destravar abre de novo com acesso e nonce novos', async () => {
  const { servidor, moldura, documento } = await abrePainel();
  assert.equal((await lerConfig(documento)).status, 200);
  const emissoes = servidor.emissoes; const srcsAntes = servidor.srcs.length;
  const dispara = (tipo) => moldura.doc.ouvintes[tipo]();
  dispara('dgclaw:travou');
  assert.equal(servidor.srcs.at(-1), 'about:blank', 'o iframe foi descarregado');
  assert.equal(servidor.srcs.length, srcsAntes + 1);
  // o canal fechou: a renovação periódica não pede nada, e um pedido de confirmação do documento antigo não abre diálogo
  moldura.intervalos.find((i) => i.ms === 4 * 60 * 1000).f();
  const p = documento.fetch('/pv/' + TOKEN + '/api/cofre/aplicar', { method: 'POST' }).catch(() => null);
  await dorme(120);
  assert.equal(servidor.emissoes, emissoes, 'travado, a moldura não pede credencial nova');
  assert.ok(!moldura.doc.body.children.some((f) => !f.removido), 'travado, nenhum diálogo abre');
  moldura.quadro.ouvintes.load();   // o load do about:blank que a própria moldura provocou
  await dorme(30);
  assert.equal(servidor.srcs.length, srcsAntes + 1, 'o load do about:blank não reabre o painel');
  dispara('dgclaw:travou');
  assert.equal(servidor.srcs.length, srcsAntes + 1, 'travar de novo não faz nada');
  // destravou: o painel abre de novo, com token e nonce novos, e o documento novo ganha o canal
  dispara('dgclaw:destravou');
  await espera(() => servidor.srcs.length === srcsAntes + 2, 'a moldura reabrir o painel');
  assert.ok(servidor.srcs.at(-1).startsWith('/pv/'));
  assert.notEqual(servidor.srcs.at(-1), servidor.srcs[srcsAntes - 1], 'o nonce é outro');
  const novo = montaDocumento(moldura, servidor.srcs.at(-1), servidor);
  moldura.quadro.contentWindow = novo;
  moldura.quadro.ouvintes.load();
  assert.equal((await Promise.race([lerConfig(novo), dorme(2000).then(() => ({ status: 0 }))])).status, 200);
  void p;
});

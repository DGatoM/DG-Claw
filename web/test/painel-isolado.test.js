'use strict';
// Painel isolado: o painel do agente roda numa origem opaca (iframe sandbox) e fala com a própria API por um token
// no caminho (/pv/<token>/...). Estes testes provam a fronteira: o cookie do dono não vale fora da origem do Web,
// o token só abre o agente dele, e tudo o que o /p/ nega o /pv/ também nega.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { pastaTemp, cliente } = require('./ajuda');
const { cenario, colaboradorAtivo } = require('./colab-ajuda');
const { criarPainelToken } = require('../lib/painel-token');
const OPS = require('../public/painel-operacoes');

const SEGREDO_DO_PROXY = 'segredo-do-proxy-so-para-teste-4321';

/** Painel falso: guarda o que recebeu e responde com cabeçalhos "hostis" (cookie, CORS aberto, CSP própria). */
function painelFalso() {
  const visto = [];
  const sockets = new Set();
  const servidor = http.createServer((req, res) => {
    const partes = [];
    req.on('data', (c) => partes.push(c));
    req.on('end', () => {
      visto.push({ metodo: req.method, url: req.url, headers: req.headers, corpo: Buffer.concat(partes).toString('utf8') });
      if (req.url.includes('/redir-ok')) { res.writeHead(302, { Location: req.headers['x-dgclaw-base'] ? `${req.headers['x-dgclaw-base']}/login.html` : '/p/ana/login.html' }); res.end(); return; }
      if (req.url.includes('/redir-mal')) { res.writeHead(302, { Location: 'https://mal.example/roubo' }); res.end(); return; }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        // cabeçalhos de controle que um painel comprometido tentaria mandar ao navegador ou ao nginx (nenhum passa)
        'Clear-Site-Data': '"cookies", "storage"', 'X-Accel-Redirect': '/interno', Refresh: '0;url=https://mal.example', Link: '<https://mal.example>; rel=preload', 'X-Do-Painel': 'sim',
        ETag: 'W/"abc"', 'Content-Language': 'pt-BR',
        'Set-Cookie': 'dash=1; Path=/',
        'Access-Control-Allow-Origin': 'https://mal.example',
        'Access-Control-Allow-Credentials': 'true',
        'Content-Security-Policy': "default-src 'self'",
        'Referrer-Policy': 'same-origin',
        'Cache-Control': 'public, max-age=31536000, immutable',
        Expires: 'Wed, 01 Jan 2031 00:00:00 GMT',
      });
      res.end(JSON.stringify({ ok: true, do_painel: true }));
    });
  });
  servidor.on('upgrade', (req, socket) => {
    visto.push({ metodo: 'UPGRADE', url: req.url, headers: req.headers });
    sockets.add(socket);
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.on('data', (d) => socket.write(Buffer.concat([Buffer.from('eco:'), d])));
    socket.on('error', () => socket.destroy());
  });
  return {
    visto,
    ouvir: () => new Promise((r) => servidor.listen(0, '127.0.0.1', () => r(servidor.address().port))),
    fechar: () => new Promise((r) => { for (const x of sockets) x.destroy(); servidor.closeAllConnections(); servidor.close(() => r()); }),
  };
}

// Credenciais dos tokens que o teste já pediu: o segredo de API (5 min) e o cliente com cookie que o pediu. Os auxiliares de
// pedido abaixo acrescentam sozinhos o X-DGClaw-Painel, o bilhete de confirmação das operações de host e o bilhete do WebSocket,
// como a moldura e a ponte fazem no navegador. Os testes da fronteira usam as opções semApi / semConfirmacao para tirá-los.
const CRED = new Map(); // token de URL -> { api, cli, slug, web, porta }
const partesDoPv = (caminho) => { const mm = /^\/pv\/([^/?]+)(\/[^?]*)?(\?.*)?$/.exec(caminho); return mm ? { tok: mm[1], resto: mm[2] || '/', busca: mm[3] || '' } : null; };

/** Cabeçalhos que a ponte da moldura mandaria para este pedido a /pv/. */
async function cabecalhosPv(porta, caminho, metodo, o) {
  const x = partesDoPv(caminho);
  const c = x && CRED.get(x.tok);
  if (!c) return {};
  const h = {};
  let decod = x.resto; try { decod = decodeURIComponent(x.resto); } catch (_) { /* fica como veio */ }
  if ((/^\/api(\/|$)/i.test(x.resto) || /^\/api(\/|$)/i.test(decod)) && !(o && o.semApi)) h['X-DGClaw-Painel'] = c.api;
  const operacao = OPS.classificar(metodo, x.resto);
  if (operacao && !(o && o.semConfirmacao)) {
    // Como a moldura: os efeitos que o dono vê são os do pedido que o painel vai mandar (corpo e query).
    const corpo = o && o.corpo !== undefined ? o.corpo : (o && o.json !== undefined ? JSON.stringify(o.json) : '');
    const real = OPS.extrair(operacao, { busca: x.busca, corpo });
    const r = await c.cli.post(`/api/v1/agents/${c.slug}/painel-confirmacao`, { json: { metodo, caminho: x.resto, efeitos: real.ok ? real.efeitos : {} } });
    assert.equal(r.status, 200, r.texto);
    h['X-DGClaw-Confirmacao'] = r.json.bilhete;
  }
  return h;
}

/** Acrescenta ?dgbilhete=... a um caminho de WebSocket /pv/ (o da Tela pelo caminho real; outros, direto no armazém do servidor). */
async function comBilheteWs(porta, caminho) {
  const x = partesDoPv(caminho);
  const c = x && CRED.get(x.tok);
  if (!c || /(?:^\?|&)dgbilhete=/.test(x.busca)) return caminho;
  let bil;
  if (/^\/tela\/websockify$/i.test(x.resto)) {
    const r = await cliente(porta).pedir('POST', `/pv/${x.tok}/api/dgclaw/bilhete-tela`, { semCookie: true, origin: 'null', headers: { 'X-DGClaw-Painel': c.api } });
    if (r.status === 200) bil = r.json.bilhete;
  }
  if (!bil) {
    // Sem rota real (colaborador não pede bilhete da Tela, e só a Tela tem bilhete): emite direto no armazém, para provar as outras defesas.
    const d = JSON.parse(Buffer.from(x.tok.split('.')[0], 'base64url').toString('utf8'));
    bil = c.web.bilhetes.emitir('ws', { slug: c.slug, instancia: d.n, id: d.i, caminho: OPS.normaliza(x.resto) });
  }
  return `/pv/${x.tok}${x.resto}${x.busca ? `${x.busca}&` : '?'}dgbilhete=${bil}`;
}

async function montar(extra) {
  const painel = painelFalso();
  const porta = await painel.ouvir();
  const arq = path.join(pastaTemp('proxy'), 'proxy.txt');
  fs.writeFileSync(arq, `${SEGREDO_DO_PROXY}\n`);
  const s = await cenario(Object.assign({ painelAna: Object.assign({ porta_painel: porta, proxy_segredo_arquivo: arq }, (extra && extra.painelAna) || {}) }, Object.fromEntries(Object.entries(extra || {}).filter(([k]) => k !== 'painelAna'))));
  // A moldura é um arquivo de web/public: o teste usa o verdadeiro.
  for (const f of ['painel.html']) fs.copyFileSync(path.join(__dirname, '..', 'public', f), path.join(s.t.publico, f));
  const dono = s.dono;
  const mintar = async (cli, slug) => {
    const r = await cli.post(`/api/v1/agents/${slug}/painel-token`);
    assert.equal(r.status, 200, r.texto);
    CRED.set(r.json.token, { api: r.json.api, cli, slug, web: s.t.web, porta: s.t.porta });
    return r.json.token;
  };
  // Cliente do painel isolado: sem cookie, com a origem opaca.
  const anonimo = cliente(s.t.porta);
  const pv = async (metodo, token, resto, o) => {
    const extra2 = await cabecalhosPv(s.t.porta, `/pv/${token}${resto}`, metodo, o);
    const opcoes = Object.assign({ semCookie: true, origin: 'null' }, o || {});
    opcoes.headers = Object.assign({}, extra2, opcoes.headers || {});
    return anonimo.pedir(metodo, `/pv/${token}${resto}`, opcoes);
  };
  const fechar = async () => { await s.fechar(); await painel.fechar(); };
  return { s, painel, dono, mintar, pv, fechar, porta: s.t.porta };
}

const ORIGEM = (porta) => `http://127.0.0.1:${porta}`;

test('a API do Web não aceita o cookie do dono vindo de origem opaca nem de outro site; a tela do Web segue funcionando', async () => {
  const m = await montar();
  try {
    const h = (o) => ({ headers: o });
    assert.equal((await m.dono.get('/api/v1/agents', { origin: 'null' })).status, 403, 'Origin null');
    assert.equal((await m.dono.get('/api/v1/agents', { origin: 'https://mal.example' })).status, 403, 'outro Origin');
    assert.equal((await m.dono.get('/api/v1/agents', h({ 'Sec-Fetch-Site': 'cross-site' }))).status, 403, 'cross-site');
    assert.equal((await m.dono.get('/api/v1/agents', h({ 'Sec-Fetch-Site': 'same-site' }))).status, 403, 'same-site');
    // escrita: mandar mensagem ao Admin
    for (const extra of [{ origin: 'null' }, { headers: { 'Sec-Fetch-Site': 'cross-site' } }, { origin: false, headers: { 'Sec-Fetch-Site': 'same-site' } }]) {
      const r = await m.dono.post('/api/v1/agents/admin/send', Object.assign({ json: { text: 'oi' } }, extra));
      assert.equal(r.status, 403, JSON.stringify(extra));
      assert.ok(r.json && r.json.erro, 'o motivo vem em português');
    }
    // o que continua valendo: mesma origem (sem cabeçalhos de busca, ou same-origin) e o dono que digitou o endereço (none)
    assert.equal((await m.dono.get('/api/v1/agents')).status, 200);
    assert.equal((await m.dono.get('/api/v1/agents', h({ 'Sec-Fetch-Site': 'same-origin' }))).status, 200);
    assert.equal((await m.dono.get('/api/v1/agents', { origin: false, headers: { 'Sec-Fetch-Site': 'none' } })).status, 200);
    assert.equal((await m.dono.get('/api/v1/agents', { origin: false })).status, 200, 'GET da própria tela não manda Origin');
    // rotas públicas não mudam
    assert.equal((await cliente(m.porta).get('/api/saude', { origin: 'null' })).status, 200);
    assert.equal((await cliente(m.porta).get('/api/login-estado', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 200);
    // quem pede o token precisa estar na própria tela
    assert.equal((await m.dono.post('/api/v1/agents/ana/painel-token', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
    assert.equal((await m.dono.post('/api/v1/agents/ana/painel-token', { origin: 'null' })).status, 403);
  } finally { await m.fechar(); }
});

test('/p/<agente>/api com o cookie do dono: origem opaca ou outro site levam 403 e nada chega ao painel; mesma origem passa', async () => {
  const m = await montar();
  try {
    assert.equal((await m.dono.get('/p/ana/api/estado', { origin: 'null' })).status, 403);
    assert.equal((await m.dono.get('/p/ana/api/estado', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
    assert.equal((await m.dono.get('/p/ana/api/estado', { headers: { 'Sec-Fetch-Site': 'same-site' } })).status, 403);
    assert.equal((await m.dono.get('/p/ana/api/estado', { headers: { 'Sec-Fetch-Site': 'none' } })).status, 403, 'em /p/ o none só vale para navegação');
    assert.equal((await m.dono.post('/p/ana/api/acao', { json: {}, origin: 'null' })).status, 403);
    assert.equal(m.painel.visto.length, 0);
    const ok = await m.dono.get('/p/ana/api/estado', { headers: { 'Sec-Fetch-Site': 'same-origin', Accept: 'application/json' } });
    assert.equal(ok.status, 200);
    assert.equal(m.painel.visto.length, 1);
  } finally { await m.fechar(); }
});

test('navegação a /p/<agente>/... devolve a moldura (iframe sandbox sem allow-same-origin), nunca o HTML do painel', async () => {
  const m = await montar();
  try {
    for (const cab of [{ Accept: 'text/html,application/xhtml+xml' }, { 'Sec-Fetch-Dest': 'document', Accept: '*/*' }]) {
      const r = await m.dono.get('/p/ana/x?y=1', { headers: cab });
      assert.equal(r.status, 200);
      assert.match(r.headers['content-type'], /text\/html/);
      assert.match(r.texto, /<iframe id="painelQuadro"/);
      const sandbox = /sandbox="([^"]*)"/.exec(r.texto)[1];
      assert.ok(sandbox.includes('allow-scripts') && !sandbox.includes('allow-same-origin') && !sandbox.includes('allow-top-navigation'), sandbox);
      assert.match(r.texto, /referrerpolicy="no-referrer"/);
      assert.equal(r.headers['x-frame-options'], 'SAMEORIGIN');
      assert.ok(!r.texto.includes('do_painel'));
    }
    assert.equal(m.painel.visto.length, 0, 'a navegação não chega ao painel');
    // sem sessão: continua mandando para o login
    const anon = await cliente(m.porta).get('/p/ana/', { headers: { Accept: 'text/html' } });
    assert.equal(anon.status, 302);
    // o link velho /p/<agente> sem barra continua indo para /p/<agente>/
    assert.equal((await m.dono.get('/p/ana', { headers: { Accept: 'text/html' } })).status, 302);
  } finally { await m.fechar(); }
});

test('/pv/<token>: chega ao painel com a base nova, sem nenhum cookie, e aceita POST com Origin null ou sem Origin', async () => {
  const m = await montar();
  try {
    const tok = await m.mintar(m.dono, 'ana');
    assert.match(tok, /^[A-Za-z0-9_.-]+$/);
    const r = await m.pv('GET', tok, '/api/estado?x=1', { headers: { Cookie: `dgclaw_sessao=${m.dono.jar.dgclaw_sessao}; outro=1`, 'X-DGClaw-Base': '/pv/forjado', 'X-DGClaw-Proxy': 'forjado', Accept: 'application/json' } });
    assert.equal(r.status, 200, r.texto);
    assert.equal(r.json.do_painel, true);
    const v = m.painel.visto[0];
    assert.equal(v.url, '/p/ana/api/estado?x=1');
    assert.equal(v.headers['x-dgclaw-base'], `/pv/${tok}`);
    assert.equal(v.headers['x-dgclaw-proxy'], SEGREDO_DO_PROXY);
    assert.equal(v.headers.cookie, undefined, 'nenhum cookie vai ao painel isolado, nem o dele');
    const post = await m.pv('POST', tok, '/api/acao', { json: { a: 1 } });
    assert.equal(post.status, 200);
    assert.equal(m.painel.visto[1].corpo, '{"a":1}');
    assert.equal((await m.pv('POST', tok, '/api/acao', { json: { a: 2 }, origin: false })).status, 200, 'sem Origin');
    // raiz do painel e caminho com barra final
    assert.equal((await m.pv('GET', tok, '/', { headers: { Accept: 'text/html' } })).status, 200);
    assert.equal(m.painel.visto.at(-1).url, '/p/ana/');
    // outro Origin (inclusive o do próprio Web) não escreve por aqui
    for (const origem of ['https://mal.example', ORIGEM(m.porta)]) {
      const mal = await m.pv('POST', tok, '/api/acao', { json: { a: 3 }, origin: origem });
      assert.equal(mal.status, 403, origem);
    }
    assert.ok(!m.painel.visto.some((x) => x.corpo.includes('"a":3')));
  } finally { await m.fechar(); }
});

test('/pv/: token adulterado, de outro agente, sem MAC, expirado ou de sessão encerrada leva 401 com o motivo', async () => {
  const m = await montar();
  try {
    const tok = await m.mintar(m.dono, 'ana');
    const [corpo, mac] = tok.split('.');
    const dados = JSON.parse(Buffer.from(corpo, 'base64url').toString('utf8'));
    const reescrito = Buffer.from(JSON.stringify({ ...dados, s: 'bob' })).toString('base64url');
    const estendido = Buffer.from(JSON.stringify({ ...dados, e: dados.e + 99999 })).toString('base64url');
    const ruins = [
      `${reescrito}.${mac}`, `${estendido}.${mac}`, `${corpo}.${mac.slice(0, -2)}AA`, `${corpo}.`, corpo, `${corpo}.${mac}x`,
      'a'.repeat(40), `${'A'.repeat(30)}.${'B'.repeat(43)}`,
    ];
    for (const t of ruins) {
      const r = await m.pv('GET', t, '/api/estado');
      assert.equal(r.status, 401, t.slice(0, 30));
      assert.match(r.json.erro, /expirou|não é válido|malformado/);
    }
    assert.equal((await m.pv('GET', tok, '/api/estado', { headers: { Accept: 'text/html' } })).status, 200);
    // pedido de navegação com token ruim: página curta com o motivo e o aviso à moldura
    const pag = await m.pv('GET', ruins[0], '/', { headers: { Accept: 'text/html' } });
    assert.equal(pag.status, 401);
    assert.match(pag.texto, /O acesso deste painel expirou|não é válido/);
    assert.match(pag.texto, /postMessage/);
    assert.ok(!/allow-same-origin/.test(pag.headers['content-security-policy']));
    assert.equal(m.painel.visto.filter((x) => x.url.includes('estado')).length, 1, 'só o token bom chegou ao painel');
  } finally { await m.fechar(); }
});

test('/pv/: logout, expiração e agente sem painel invalidam o token na hora', async () => {
  const m = await montar();
  try {
    const outro = cliente(m.porta);
    await m.s.t.login(outro);
    const tok = await m.mintar(outro, 'ana');
    assert.equal((await m.pv('GET', tok, '/api/estado')).status, 200);
    await outro.post('/sair', { origin: ORIGEM(m.porta) });
    const r = await m.pv('GET', tok, '/api/estado');
    assert.equal(r.status, 401);
    assert.equal(r.json.erro, 'O acesso deste painel expirou. Recarregue a página.');

    // expirado: 12 h depois o token deixa de valer mesmo com a sessão de pé
    const tok2 = await m.mintar(m.dono, 'ana');
    assert.equal((await m.pv('GET', tok2, '/api/estado')).status, 200);
    m.s.relogio.t += 12 * 3600 * 1000 + 5000;
    assert.equal((await m.pv('GET', tok2, '/api/estado')).status, 401);
    m.s.relogio.t -= 12 * 3600 * 1000 + 5000;

    // token assinado para um agente sem painel (ou que não existe) não abre nada
    const pt = criarPainelToken({ dataDir: m.s.t.dados, agora: () => m.s.relogio.t });
    const id = m.s.t.web.auth.idPainelDe(m.dono.jar.dgclaw_sessao ? { headers: { cookie: `dgclaw_sessao=${m.dono.jar.dgclaw_sessao}` } } : null);
    assert.ok(id, 'o dono tem identificador de painel');
    for (const slug of ['bob', 'nao-existe', '../x']) {
      const t = pt.emitir({ slug, id, sessaoExpiraMs: m.s.relogio.t + 3600 * 1000, instancia: 'i:teste' }).token;
      const x = await m.pv('GET', t, '/api/estado');
      assert.equal(x.status, 404, slug);
    }
    // o endpoint também recusa agente sem painel
    assert.equal((await m.dono.post('/api/v1/agents/bob/painel-token')).status, 404);
    assert.equal((await m.dono.get('/api/v1/agents/ana/painel-token')).status, 405);
    assert.equal((await cliente(m.porta).post('/api/v1/agents/ana/painel-token')).status, 401);
    assert.equal(m.painel.visto.filter((x) => x.url.includes('estado')).length, 2);
  } finally { await m.fechar(); }
});

function trocaInstanciaAna(m, instancia) {
  const j = JSON.parse(fs.readFileSync(m.s.t.agentesPath, 'utf8'));
  for (const a of j.agentes) if (a.slug === 'ana') a.instancia = instancia;
  fs.writeFileSync(m.s.t.agentesPath, JSON.stringify(j));
  const futuro = new Date(Date.now() + 5000); fs.utimesSync(m.s.t.agentesPath, futuro, futuro);
}

test('/pv/: token de agente removido e recriado com o mesmo nome (instância nova) é recusado', async () => {
  const m = await montar();
  try {
    trocaInstanciaAna(m, 'primeira-1');
    const tok = await m.mintar(m.dono, 'ana');
    assert.equal((await m.pv('GET', tok, '/api/estado')).status, 200);
    trocaInstanciaAna(m, 'segunda-2');
    const r = await m.pv('GET', tok, '/api/estado');
    assert.equal(r.status, 401);
    assert.equal(r.json.erro, 'O acesso deste painel expirou. Recarregue a página.');
    assert.equal((await m.pv('GET', await m.mintar(m.dono, 'ana'), '/api/estado')).status, 200, 'o token novo vale');
  } finally { await m.fechar(); }
});

/** POST em duas metades: manda o começo, espera `entre()` (que mexe no estado) e só então manda o resto. */
async function postEmPartes(porta, caminho, metade1, metade2, entre) {
  const extra = await cabecalhosPv(porta, caminho, 'POST', { corpo: metade1 + metade2 });
  return new Promise((resolve, reject) => {
    const total = metade1 + metade2;
    const req = http.request({ host: '127.0.0.1', port: porta, method: 'POST', path: caminho, headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(total)), Origin: 'null' }, extra) }, (res) => {
      const partes = [];
      res.on('data', (c) => partes.push(c));
      res.on('end', () => resolve({ status: res.statusCode, texto: Buffer.concat(partes).toString('utf8') }));
    });
    req.on('error', reject);
    req.write(metade1);
    setTimeout(() => { Promise.resolve(entre()).then(() => req.end(metade2)).catch(reject); }, 100);
  });
}

for (const [rotulo, caminho, corpo] of [
  ['rota de escrita comum', '/api/enviar', JSON.stringify({ texto: 'ola' })],
  ['cofre de agente legado', '/api/cofre', JSON.stringify({ envName: 'CHAVE_X', valor: 'valor-secreto-123' })],
]) {
  test(`/pv/ do DONO, ${rotulo}: agente recriado enquanto o corpo chega leva 401 e nada chega ao painel; sem troca, o pedido passa`, async () => {
    const m = await montar();
    try {
      trocaInstanciaAna(m, 'primeira-1');
      const tok = await m.mintar(m.dono, 'ana');
      const meio = Math.floor(corpo.length / 2);
      const antes = m.painel.visto.length;
      const ok = await postEmPartes(m.porta, `/pv/${tok}${caminho}`, corpo.slice(0, meio), corpo.slice(meio), () => {});
      assert.equal(ok.status, 200, ok.texto);
      assert.equal(m.painel.visto.length, antes + 1, 'o controle chegou ao painel');

      const r = await postEmPartes(m.porta, `/pv/${tok}${caminho}`, corpo.slice(0, meio), corpo.slice(meio), () => trocaInstanciaAna(m, 'segunda-2'));
      assert.equal(r.status, 401, r.texto);
      assert.match(r.texto, /Nada foi feito\. Recarregue a página/);
      assert.equal(r.texto.includes('valor-secreto-123'), false);
      assert.equal(m.painel.visto.length, antes + 1, 'nada novo foi encaminhado ao painel');
    } finally { await m.fechar(); }
  });
}

test('WebSocket por /pv/ fecha na revalidação quando o agente é recriado (instância muda)', async () => {
  const m = await montar();
  try {
    trocaInstanciaAna(m, 'primeira-1');
    const tok = await m.mintar(m.dono, 'ana');
    const w = await wsAberto(m.porta, `/pv/${tok}/tela/websockify`);
    assert.equal(w.status, 101);
    m.s.t.web.proxy.revalidar();
    assert.equal(await caiu(w), false);
    trocaInstanciaAna(m, 'segunda-2');
    m.s.t.web.proxy.revalidar();
    assert.equal(await caiu(w), true);
  } finally { await m.fechar(); }
});

test('/pv/: trocar a senha do dono derruba o token na hora', async () => {
  const m = await montar();
  try {
    const tok = await m.mintar(m.dono, 'ana');
    assert.equal((await m.pv('GET', tok, '/api/estado')).status, 200);
    const novo = require('./ajuda').gerarHash('outra-senha-bem-longa-9');
    assert.equal(m.s.t.web.auth.definirHash(novo).ok, true);
    assert.equal((await m.pv('GET', tok, '/api/estado')).status, 401);
  } finally { await m.fechar(); }
});

test('/pv/: caminhos com desvio (.., %2e, contrabarra) são recusados antes de chegar ao painel', async () => {
  const m = await montar();
  try {
    const tok = await m.mintar(m.dono, 'ana');
    for (const resto of ['/../api/v1/agents', '/x/../../api/v1/agents', '/%2e%2e/api/v1/agents', '/x/%2E%2e/y', '/x\\y', '/x%5cy', '/./x']) {
      const r = await new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port: m.porta, method: 'GET', path: `/pv/${tok}${resto}`, headers: {} }, (res) => {
          const p = []; res.on('data', (d) => p.push(d)); res.on('end', () => resolve({ status: res.statusCode, texto: Buffer.concat(p).toString('utf8') }));
        });
        req.on('error', reject); req.end();
      });
      assert.equal(r.status, 400, resto);
    }
    assert.equal(m.painel.visto.length, 0);
  } finally { await m.fechar(); }
});

test('cabeçalhos de /pv/: CSP sandbox sem allow-same-origin (e a do painel preservada), CORS sem credencial, sem Set-Cookie; preflight responde', async () => {
  const m = await montar();
  try {
    const tok = await m.mintar(m.dono, 'ana');
    const r = await m.pv('GET', tok, '/api/estado');
    const csp = String(r.headers['content-security-policy']);
    assert.match(csp, /default-src 'self'/, 'a CSP do painel fica');
    assert.match(csp, /sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads/, 'a nossa entra');
    assert.ok(!/frame-ancestors/.test(csp), 'sem frame-ancestors: a Tela (iframe aninhado) precisa enquadrar sob origem opaca');
    assert.ok(csp.indexOf("default-src 'self'") < csp.indexOf('sandbox allow-scripts'), 'a nossa é o segundo cabeçalho');
    assert.ok(!/allow-same-origin|allow-top-navigation/.test(csp));
    assert.equal(r.headers['access-control-allow-origin'], '*');
    assert.equal(r.headers['access-control-allow-credentials'], undefined);
    assert.equal(r.headers['set-cookie'], undefined);
    assert.equal(r.headers['referrer-policy'], 'no-referrer');
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['cache-control'], 'no-store', 'o cache imutável do painel não vale: o endereço leva o token');
    assert.equal(r.headers.expires, undefined);

    const pre = await m.pv('OPTIONS', tok, '/api/acao', { headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers['access-control-allow-origin'], '*');
    assert.match(pre.headers['access-control-allow-methods'], /POST/);
    assert.match(pre.headers['access-control-allow-headers'].toLowerCase(), /content-type/);
    assert.equal(pre.headers['access-control-allow-credentials'], undefined);
    assert.equal(pre.headers['cache-control'], 'no-store');
    assert.equal(m.painel.visto.length, 1, 'o preflight não chega ao painel');

    // as respostas do próprio Web em /pv/ (erro de escopo, 401) levam o mesmo conjunto
    const neg = await m.pv('GET', tok, '/logs');
    assert.equal(neg.status, 403);
    assert.equal(neg.headers['access-control-allow-origin'], '*');
    assert.match(String(neg.headers['content-security-policy']), /^sandbox allow-scripts/);
    const inv = await m.pv('GET', 'x'.repeat(30), '/api/estado');
    assert.equal(inv.headers['access-control-allow-origin'], '*');
    assert.equal(inv.headers['cache-control'], 'no-store');
    assert.equal(neg.headers['cache-control'], 'no-store');
  } finally { await m.fechar(); }
});

test('/p/ repassado: CSP sandbox com default-src none, sem Set-Cookie nem CORS do painel', async () => {
  const m = await montar();
  try {
    const r = await m.dono.get('/p/ana/api/estado', { headers: { Accept: 'application/json' } });
    assert.equal(r.status, 200);
    const csp = String(r.headers['content-security-policy']);
    assert.match(csp, /sandbox; default-src 'none'/);
    assert.match(csp, /default-src 'self'/, 'a do painel fica');
    assert.equal(r.headers['set-cookie'], undefined);
    assert.equal(r.headers['access-control-allow-origin'], undefined);
    assert.equal(r.headers['access-control-allow-credentials'], undefined);
  } finally { await m.fechar(); }
});

test('colaborador: o que o escopo nega em /p/ também é negado em /pv/, logs inclusive; o que passa em /p/ passa em /pv/', async () => {
  const m = await montar();
  try {
    const x = await colaboradorAtivo(m.s);
    const tok = await m.mintar(x.c, 'ana');
    assert.equal((await x.c.post('/api/v1/agents/bob/painel-token')).status, 403, 'o colaborador não pede o token de outro agente');
    for (const [metodo, resto] of [['GET', '/api/cofre'], ['POST', '/api/chat/mensagem'], ['GET', '/api/chaves-api'], ['POST', '/api/provedor'], ['GET', '/api/tela'],
      ['POST', '/api/sessoes'], ['POST', '/api/sessoes/abc/decidir'], ['POST', '/api/canais/telegram'], ['PUT', '/api/memoria/arquivo'], ['GET', '/api%2fcofre'], ['GET', '/logs'], ['GET', '/api/v1/logs/x']]) {
      const r = await m.pv(metodo, tok, resto, metodo === 'GET' ? {} : { json: {}, semConfirmacao: true });
      assert.equal(r.status, 403, `${metodo} ${resto}: ${r.status} ${r.texto}`);
    }
    assert.equal(m.painel.visto.length, 0, `nada disso chega ao painel: ${JSON.stringify(m.painel.visto.map((v) => v.url))}`);
    for (const resto of ['/api/memory', '/api/sessoes', '/']) {
      const r = await m.pv('GET', tok, resto);
      assert.equal(r.status, 200, resto);
    }
    assert.equal((await m.pv('POST', tok, '/api/sessoes/abc/arquivar', { json: {} })).status, 200);
    const antes = m.painel.visto.length;
    // os logs também são fechados para o dono: nenhum painel os serve
    const dono = await m.mintar(m.dono, 'ana');
    for (const resto of ['/logs', '/api/v1/logs', '/LOGS/x', '/%6cogs']) {
      assert.equal((await m.pv('GET', dono, resto)).status, 403, resto);
    }
    assert.equal(m.painel.visto.length, antes);
    // colaborador revogado: o token cai na hora
    assert.equal((await m.dono.pedir('DELETE', `/api/v1/colaboradores/${x.id}`)).status, 200);
    const r = await m.pv('GET', tok, '/api/memory');
    assert.equal(r.status, 401);
  } finally { await m.fechar(); }
});

test('autoria: o envio do painel do dono por /pv/ conta como do dono, como em /p/', async () => {
  const m = await montar();
  try {
    const tok = await m.mintar(m.dono, 'ana');
    const r = await m.pv('POST', tok, '/api/chat/mensagem', { json: { texto: 'oi' } });
    assert.equal(r.status, 200);
    const v = m.painel.visto.at(-1);
    assert.equal(v.headers['x-dgclaw-papel'], 'dono');
    assert.equal(v.url, '/p/ana/api/chat/mensagem');
  } finally { await m.fechar(); }
});

async function abreWs(porta, caminho0, headers) {
  const caminho = await comBilheteWs(porta, caminho0);
  return new Promise((resolve) => {
    const limite = setTimeout(() => resolve({ erro: 'sem resposta' }), 3000);
    limite.unref();
    const req = http.request({ host: '127.0.0.1', port: porta, path: caminho, headers: Object.assign({ Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13' }, headers || {}) }); // gitleaks:allow
    req.on('upgrade', (res, socket) => {
      socket.write('ping');
      socket.once('data', (d) => { socket.destroy(); clearTimeout(limite); resolve({ status: res.statusCode, eco: d.toString() }); });
    });
    req.on('response', (res) => { res.resume(); clearTimeout(limite); resolve({ status: res.statusCode }); });
    req.on('error', (e) => resolve({ erro: e.code }));
    req.end();
  });
}

test('WebSocket por /pv/<token>: aceito com Origin null, recusado com token ruim, outro Origin ou escopo de colaborador', async () => {
  const m = await montar();
  try {
    const tok = await m.mintar(m.dono, 'ana');
    const ok = await abreWs(m.porta, `/pv/${tok}/tela/websockify?x=1`, { Origin: 'null' });
    assert.equal(ok.status, 101);
    assert.equal(ok.eco, 'eco:ping');
    const v = m.painel.visto.at(-1);
    assert.equal(v.url, '/p/ana/tela/websockify?x=1');
    assert.equal(v.headers.cookie, undefined);
    assert.equal(v.headers['x-dgclaw-base'], `/pv/${tok}`);
    assert.equal((await abreWs(m.porta, `/pv/${tok}/tela/websockify`)).status, 101, 'sem Origin');
    assert.notEqual((await abreWs(m.porta, `/pv/${tok.slice(0, -3)}AAA/tela/websockify`, { Origin: 'null' })).status, 101, 'token adulterado');
    assert.notEqual((await abreWs(m.porta, `/pv/${'z'.repeat(40)}/tela/websockify`, { Origin: 'null' })).status, 101, 'token inventado');
    assert.equal((await abreWs(m.porta, `/pv/${tok}/tela/websockify`, { Origin: 'https://mal.example' })).status, 403);
    assert.equal((await abreWs(m.porta, `/pv/${tok}/tela/websockify`, { Origin: ORIGEM(m.porta) })).status, 403, 'nem o Origin do Web: o cookie não é a credencial aqui');
    // com o cookie do dono mas sem token, de origem opaca: nada
    const cookie = `dgclaw_sessao=${m.dono.jar.dgclaw_sessao}`;
    assert.notEqual((await abreWs(m.porta, '/p/ana/tela/websockify', { Origin: 'null', Cookie: cookie })).status, 101);

    const x = await colaboradorAtivo(m.s);
    const tokC = await m.mintar(x.c, 'ana');
    assert.equal((await abreWs(m.porta, `/pv/${tokC}/tela/websockify`, { Origin: 'null' })).status, 403, 'a Tela é do dono');
  } finally { await m.fechar(); }
});

test('o WebSocket de colaborador por /pv/ fecha quando o acesso é revogado', async () => {
  const m = await montar();
  try {
    const x = await colaboradorAtivo(m.s);
    const tok = await m.mintar(x.c, 'ana');
    // a Tela é fechada ao colaborador; o escopo de WebSocket só abre /p/<dele>/** que não seja Tela: usa um caminho do painel
    const caminhoWs = await comBilheteWs(m.porta, `/pv/${tok}/api/eventos`);
    const ws = await new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: m.porta, path: caminhoWs, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', Origin: 'null' } }); // gitleaks:allow
      req.on('upgrade', (res, socket) => { resolve({ socket, status: res.statusCode }); });
      req.on('response', (res) => { res.resume(); resolve({ status: res.statusCode }); });
      req.on('error', (e) => resolve({ erro: e.code }));
      req.end();
    });
    assert.equal(ws.status, 101);
    const fechou = new Promise((r) => ws.socket.on('close', r));
    assert.equal((await m.dono.pedir('DELETE', `/api/v1/colaboradores/${x.id}`)).status, 200);
    const limite = new Promise((r) => setTimeout(() => r('aberto'), 4000));
    m.s.t.web.proxy.revalidar();
    assert.notEqual(await Promise.race([fechou.then(() => 'fechou'), limite]), 'aberto', 'a conexão devia ter caído');
  } finally { await m.fechar(); }
});

async function wsAberto(porta, caminho0) {
  const caminho = await comBilheteWs(porta, caminho0);
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: porta, path: caminho, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', Origin: 'null' } }); // gitleaks:allow
    req.on('upgrade', (res, socket) => resolve({ status: res.statusCode, socket, fechou: new Promise((r) => socket.on('close', r)) }));
    req.on('response', (res) => { res.resume(); resolve({ status: res.statusCode }); });
    req.on('error', (e) => resolve({ erro: e.code }));
    req.end();
  });
}
const caiu = (ws) => Promise.race([ws.fechou.then(() => true), new Promise((r) => setTimeout(() => r(false), 1500))]);

test('WebSocket por /pv/ do DONO fecha na revalidação: logout, troca de senha e prazo do token', async () => {
  const m = await montar();
  try {
    const revalida = () => m.s.t.web.proxy.revalidar();
    // logout
    const outro = cliente(m.porta);
    await m.s.t.login(outro);
    const t1 = await m.mintar(outro, 'ana');
    const w1 = await wsAberto(m.porta, `/pv/${t1}/tela/websockify`);
    assert.equal(w1.status, 101);
    revalida();
    assert.equal(await caiu(w1), false, 'com a sessão de pé, segue aberto');
    await outro.post('/sair', { origin: ORIGEM(m.porta) });
    revalida();
    assert.equal(await caiu(w1), true, 'logout fecha o socket');
    // prazo do token (relógio falso)
    const t2 = await m.mintar(m.dono, 'ana');
    const w2 = await wsAberto(m.porta, `/pv/${t2}/tela/websockify`);
    assert.equal(w2.status, 101);
    m.s.relogio.t += 12 * 3600 * 1000 + 5000;
    revalida();
    assert.equal(await caiu(w2), true, 'token vencido fecha o socket');
    m.s.relogio.t -= 12 * 3600 * 1000 + 5000;
    // troca de senha
    const t3 = await m.mintar(m.dono, 'ana');
    const w3 = await wsAberto(m.porta, `/pv/${t3}/tela/websockify`);
    assert.equal(w3.status, 101);
    m.s.t.web.auth.definirHash(require('./ajuda').gerarHash('outra-senha-bem-longa-9'));
    revalida();
    assert.equal(await caiu(w3), true, 'troca de senha fecha o socket');
  } finally { await m.fechar(); }
});

test('WebSocket por /pv/ de COLABORADOR também fecha quando o prazo do token vence', async () => {
  const m = await montar();
  try {
    const x = await colaboradorAtivo(m.s);
    const tok = await m.mintar(x.c, 'ana');
    const w = await wsAberto(m.porta, `/pv/${tok}/api/eventos`);
    assert.equal(w.status, 101);
    m.s.t.web.proxy.revalidar();
    assert.equal(await caiu(w), false);
    m.s.relogio.t += 12 * 3600 * 1000 + 5000;
    m.s.t.web.proxy.revalidar();
    assert.equal(await caiu(w), true);
  } finally { await m.fechar(); }
});

test('o token nunca aparece em linha de log', async () => {
  const m = await montar();
  try {
    const x = await colaboradorAtivo(m.s);
    const tokens = [await m.mintar(m.dono, 'ana'), await m.mintar(x.c, 'ana')];
    for (const tk of tokens) {
      await m.pv('POST', tk, '/api/acao', { json: {}, origin: 'https://mal.example' });   // CSRF recusado: loga o caminho
      await m.pv('GET', tk, '/api/cofre');                                                  // negado ao colaborador: loga o caminho
      await m.pv('GET', tk, '/logs');
      await abreWs(m.porta, `/pv/${tk}/tela/websockify`, { Origin: 'https://mal.example' });
      await abreWs(m.porta, `/pv/${tk}/tela/websockify`, { Origin: 'null' });
      await m.pv('GET', `${tk}xx`, '/api/estado');                                          // token ruim
    }
    await m.pv('GET', 'curto', '/api/estado');
    const log = m.s.t.log.texto();
    assert.match(log, /Pedido POST \/p\/ana\/api\/acao recusado/, 'o log tem a linha do caminho, sem o token');
    assert.match(log, /barrado em GET \/p\/ana\/api\/cofre/);
    for (const tk of tokens) {
      assert.ok(!log.includes(tk), 'o token inteiro está no log');
      assert.ok(!log.includes(tk.split('.')[0]) && !log.includes(tk.split('.')[1]), 'um pedaço do token está no log');
    }
    assert.ok(!/\/pv\//.test(log.replace(/\/pv\/\[token\]/g, '')), 'qualquer /pv/ no log precisa estar com o token oculto');
  } finally { await m.fechar(); }
});

test('sw.js deixa /pv/ fora do cache', () => {
  const sw = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
  assert.match(sw, /const PROIBIDOS = \[[^\]]*\/\^\\\/pv\\\//);
});

/** POST com o corpo incompleto: devolve { termina(), resposta } para fechar o corpo depois. */
function postAberto(porta, caminho, metade1, metade2) {
  let termina;
  const resposta = cabecalhosPv(porta, caminho, 'POST').then((extra) => new Promise((resolve, reject) => {
    const total = metade1 + metade2;
    const req = http.request({ host: '127.0.0.1', port: porta, method: 'POST', path: caminho, headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(total)), Origin: 'null' }, extra) }, (res) => {
      const partes = [];
      res.on('data', (c) => partes.push(c));
      res.on('end', () => resolve({ status: res.statusCode, texto: Buffer.concat(partes).toString('utf8') }));
    });
    req.on('error', reject);
    req.write(metade1);
    termina = () => req.end(metade2);
  }));
  // `termina` só existe depois do bilhete (assíncrono): quem chama já esperou o corpo começar.
  return { termina: () => termina(), resposta };
}

test('/pv/ do DONO no login e no provedor: agente recriado enquanto os corpos chegam leva 401 nos dois e não deixa reserva na instância nova', async () => {
  const m = await montar({ runnerAna: { status: 'errored', statusReason: 'runner:sem-login', provedor: { provedor: 'claude', auth: 'assinatura', conferido: { ok: false, motivo: 'sem_credencial' } } } });
  try {
    const { colaboradorAtivo: ativo } = require('./colab-ajuda');
    trocaInstanciaAna(m, 'primeira-1');
    const tok = await m.mintar(m.dono, 'ana');
    const corpo = JSON.stringify({ provedor: 'claude' });
    const meio = Math.floor(corpo.length / 2);
    const antes = m.painel.visto.length;
    const a = postAberto(m.porta, `/pv/${tok}/api/provedor`, corpo.slice(0, meio), corpo.slice(meio));
    const b = postAberto(m.porta, `/pv/${tok}/api/provedor/login`, '{', '}');
    await new Promise((r) => setTimeout(r, 150));
    trocaInstanciaAna(m, 'segunda-2');
    a.termina(); b.termina();
    const [ra, rb] = await Promise.all([a.resposta, b.resposta]);
    assert.equal(ra.status, 401, ra.texto);
    assert.equal(rb.status, 401, rb.texto);
    assert.match(rb.texto, /Nada foi feito\. Recarregue a página/);
    assert.equal(m.painel.visto.length, antes, 'nada chegou ao painel');
    const x = await ativo(m.s, 'joao@x.com');   // colaborador da instância nova
    const l = await x.c.post('/api/v1/agents/ana/login', { json: {} });
    assert.notEqual(l.status, 409, `sobrou reserva do dono: ${l.texto}`);
    assert.equal(l.status, 202, l.texto);
  } finally { await m.fechar(); }
});

test('/pv/ do DONO, POST /api/provedor/login sem recriação: passa e chega ao painel com o corpo intacto', async () => {
  const m = await montar();
  try {
    trocaInstanciaAna(m, 'primeira-1');
    const tok = await m.mintar(m.dono, 'ana');
    const corpo = JSON.stringify({ provedor: 'claude', marca: 'corpo-intacto-42' });
    const meio = Math.floor(corpo.length / 2);
    const antes = m.painel.visto.length;
    const r = await postEmPartes(m.porta, `/pv/${tok}/api/provedor/login`, corpo.slice(0, meio), corpo.slice(meio), () => {});
    assert.equal(r.status, 200, r.texto);
    assert.equal(m.painel.visto.length, antes + 1);
    assert.equal(m.painel.visto[antes].corpo, corpo);
    const vazio = await m.pv('POST', tok, '/api/provedor/login');
    assert.equal(vazio.status, 200, vazio.texto);
    assert.equal(m.painel.visto[antes + 1].corpo, '');
    const prov = await postEmPartes(m.porta, `/pv/${tok}/api/provedor`, corpo.slice(0, meio), corpo.slice(meio), () => {});
    assert.equal(prov.status, 200, prov.texto);
    assert.equal(m.painel.visto[antes + 2].corpo, corpo);
  } finally { await m.fechar(); }
});

// ---- /pv/ do DONO em agente com cofre no host: o Web (cofre-rotas) trata /api/provedor e lê o corpo de novo ----
const CHAVE_COFRE = 'sk-teste-valor-secreto-de-teste-9999aaaa';
const OUTRA_COFRE = 'sk-teste-outro-valor-secreto-de-teste-7777bbbb';

/** Runner falso mínimo: só o POST /api/provedor que o cofre-rotas usa depois de guardar a chave. */
function runnerProvedor() {
  const visto = [];
  const servidor = http.createServer((req, res) => {
    const partes = [];
    req.on('data', (c) => partes.push(c));
    req.on('end', () => {
      visto.push({ metodo: req.method, url: req.url, corpo: Buffer.concat(partes).toString('utf8') });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, rotulo: 'Codex, pela chave de API' }));
    });
  });
  return {
    visto,
    ouvir: () => new Promise((r) => servidor.listen(0, '127.0.0.1', () => r(servidor.address().port))),
    fechar: () => new Promise((r) => { servidor.closeAllConnections(); servidor.close(() => r()); }),
  };
}

/** Agente "ana" com cofre no host (cofre_arquivo) e runner que atende a troca de motor. */
async function montarComCofre() {
  const runner = runnerProvedor();
  const pRunner = await runner.ouvir();
  const casa = pastaTemp('casa-cofre');
  fs.mkdirSync(path.join(casa, 'cofre'), { recursive: true }); fs.mkdirSync(path.join(casa, 'config'));
  fs.chmodSync(casa, 0o711); fs.chmodSync(path.join(casa, 'cofre'), 0o700); fs.chmodSync(path.join(casa, 'config'), 0o755);
  const cofreEnv = path.join(casa, 'cofre', 'cofre.env');
  const reinicios = [];
  const m = await montar({
    painelAna: { cofre_arquivo: cofreEnv, runner: `http://127.0.0.1:${pRunner}` },
    opcoesServidor: { reiniciarCofre: async (a) => { reinicios.push(a.slug); } },
  });
  const fecharMontagem = m.fechar;
  const fechar = async () => { await fecharMontagem(); await runner.fechar(); };
  return Object.assign(m, { runner, cofreEnv, reinicios, fechar });
}

/** Falha em vez de esperar para sempre se o pedido pendurar. */
function semPendurar(promessa, ms) {
  let t;
  const limite = new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`o pedido ficou pendurado por mais de ${ms || 4000} ms`)), ms || 4000); });
  return Promise.race([promessa, limite]).finally(() => clearTimeout(t));
}

const lerCofre = (m) => (fs.existsSync(m.cofreEnv) ? fs.readFileSync(m.cofreEnv, 'utf8') : '');

for (const [rotulo, corpo] of [
  ['Claude por assinatura', { provedor: 'claude', auth: 'assinatura', modelo: '' }],
  ['Codex por assinatura', { provedor: 'codex', auth: 'assinatura', modelo: '' }],
]) {
  test(`/pv/ do DONO, agente com cofre: trocar para ${rotulo} sem chave responde sem pendurar, igual ao /p/, e chega ao painel`, async () => {
    const m = await montarComCofre();
    try {
      const tok = await m.mintar(m.dono, 'ana');
      const texto = JSON.stringify(corpo);
      const viaP = await semPendurar(m.dono.post('/p/ana/api/provedor', { corpo: texto, headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' } }));
      assert.equal(viaP.status, 200, viaP.texto);
      assert.equal(m.painel.visto.length, 1, '/p/ repassou ao painel');
      const meio = Math.floor(texto.length / 2);
      const viaPv = await semPendurar(postEmPartes(m.porta, `/pv/${tok}/api/provedor`, texto.slice(0, meio), texto.slice(meio), () => {}));
      assert.equal(viaPv.status, viaP.status, viaPv.texto);
      assert.equal(m.painel.visto.length, 2, '/pv/ também repassou ao painel');
      assert.equal(m.painel.visto[1].corpo, texto, 'o corpo chegou inteiro');
      assert.equal(m.painel.visto[1].corpo, m.painel.visto[0].corpo);
      assert.equal(m.runner.visto.length, 0, 'sem chave o cofre não fala com o runner');
      assert.equal(lerCofre(m), '', 'nada foi gravado no cofre');
    } finally { await m.fechar(); }
  });
}

test('/pv/ do DONO, agente com cofre: trocar de motor COM chave responde sem pendurar, guarda a chave como no /p/ e não a devolve', async () => {
  const m = await montarComCofre();
  try {
    const tok = await m.mintar(m.dono, 'ana');
    const viaP = await semPendurar(m.dono.post('/p/ana/api/provedor', { json: { provedor: 'codex', auth: 'api', modelo: '', chave: CHAVE_COFRE }, headers: { 'Sec-Fetch-Site': 'same-origin' } }));
    assert.equal(viaP.status, 200, viaP.texto);
    assert.equal(lerCofre(m), `OPENAI_API_KEY='${CHAVE_COFRE}'\n`);

    const texto = JSON.stringify({ provedor: 'codex', auth: 'api', modelo: '', chave: OUTRA_COFRE });
    const meio = Math.floor(texto.length / 2);
    const viaPv = await semPendurar(postEmPartes(m.porta, `/pv/${tok}/api/provedor`, texto.slice(0, meio), texto.slice(meio), () => {}));
    assert.equal(viaPv.status, viaP.status, viaPv.texto);
    assert.equal(JSON.parse(viaPv.texto).ok, true);
    assert.equal(lerCofre(m), `OPENAI_API_KEY='${OUTRA_COFRE}'\n`, 'a chave nova foi guardada');
    assert.equal(viaPv.texto.includes(OUTRA_COFRE), false, 'a chave não volta na resposta');
    assert.equal(m.painel.visto.length, 0, 'a chave não chegou ao painel');
    assert.equal(m.runner.visto.length, 2);
    for (const v of m.runner.visto) assert.equal(v.corpo.includes('sk-teste'), false, 'a chave não foi ao runner');
    assert.deepEqual(m.reinicios, ['ana', 'ana']);
    assert.equal(m.s.t.log.texto().includes(OUTRA_COFRE), false);
  } finally { await m.fechar(); }
});

test('/pv/ do DONO, agente com cofre: corpo acima de 64 KB em /api/provedor leva 413 sem pendurar e sem gravar', async () => {
  const m = await montarComCofre();
  try {
    const tok = await m.mintar(m.dono, 'ana');
    const r = await semPendurar(m.pv('POST', tok, '/api/provedor', { json: { provedor: 'codex', auth: 'api', chave: 'x'.repeat(70 * 1024) } }));
    assert.equal(r.status, 413, r.texto);
    assert.equal(m.painel.visto.length, 0);
    assert.equal(m.runner.visto.length, 0);
    assert.equal(lerCofre(m), '');
  } finally { await m.fechar(); }
});

test('/pv/ do DONO, agente com cofre: instância trocada no meio do corpo leva 401 e nada é gravado', async () => {
  const m = await montarComCofre();
  try {
    trocaInstanciaAna(m, 'primeira-1');
    const tok = await m.mintar(m.dono, 'ana');
    const texto = JSON.stringify({ provedor: 'codex', auth: 'api', modelo: '', chave: CHAVE_COFRE });
    const meio = Math.floor(texto.length / 2);
    const r = await semPendurar(postEmPartes(m.porta, `/pv/${tok}/api/provedor`, texto.slice(0, meio), texto.slice(meio), () => trocaInstanciaAna(m, 'segunda-2')));
    assert.equal(r.status, 401, r.texto);
    assert.equal(r.texto.includes(CHAVE_COFRE), false);
    assert.equal(lerCofre(m), '', 'nada foi gravado no cofre');
    assert.equal(m.runner.visto.length, 0);
    assert.equal(m.painel.visto.length, 0);
    assert.deepEqual(m.reinicios, []);
    assert.equal(fs.existsSync(path.join(m.s.t.dados, 'cofre', 'ana.json')), false, 'nem metadado de chave');
  } finally { await m.fechar(); }
});

// ════════════════════════════════════════════════════════════════════════════
// Revisão de c263064e: a credencial da API sai da URL, o que é do host pede confirmação, cabeçalhos em lista de permissão,
// identidade verificável, bilhetes de uso único e o limite do corpo do provedor.
// ════════════════════════════════════════════════════════════════════════════

const pedirSemAuxiliar = (porta, metodo, caminho, headers, corpo) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: porta, method: metodo, path: caminho, headers: Object.assign({ Origin: 'null' }, headers || {}) }, (res) => {
    const partes = [];
    res.on('data', (c) => partes.push(c));
    res.on('end', () => { const texto = Buffer.concat(partes).toString('utf8'); let json = null; try { json = JSON.parse(texto); } catch (_) { /* não é JSON */ } resolve({ status: res.statusCode, headers: res.headers, texto, json }); });
  });
  req.on('error', reject);
  if (corpo) req.write(corpo);
  req.end();
});

test('pontos 1 e 2: o token do endereço só lê página e arquivo; a API exige o segredo de 5 min no cabeçalho, do mesmo agente, instância e sessão', async () => {
  const m = await montar();
  try {
    const tok = await m.mintar(m.dono, 'ana');
    const { api } = CRED.get(tok);
    const sem = (metodo, resto, o) => m.pv(metodo, tok, resto, Object.assign({ semApi: true, semConfirmacao: true }, o || {}));
    // sem o segredo: a API responde 401 JSON com o código que a ponte entende, e nada chega ao painel
    const antes = m.painel.visto.length;
    for (const [metodo, resto] of [['GET', '/api/estado'], ['POST', '/api/acao'], ['GET', '/API/estado'], ['GET', '/%61pi/estado'], ['GET', '/api'], ['GET', '//api/estado'], ['GET', '/api%2fcofre']]) {
      const r = await sem(metodo, resto, metodo === 'POST' ? { json: {} } : {});
      assert.equal(r.status, 401, `${metodo} ${resto}: ${r.texto}`);
      assert.equal(r.json.codigo, 'painel_credencial');
      assert.match(r.json.erro, /segredo de API/);
    }
    assert.equal(m.painel.visto.length, antes, 'nada chegou ao painel');
    // página e arquivo estático: só o token do endereço, GET e HEAD
    assert.equal((await sem('GET', '/', { headers: { Accept: 'text/html' } })).status, 200);
    assert.equal((await sem('GET', '/js/app.js')).status, 200);
    assert.equal((await sem('HEAD', '/js/app.js')).status, 200);
    // tudo o que não é leitura e não é API fica barrado com o motivo
    for (const metodo of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const r = await sem(metodo, '/tela/novnc/vnc.html', { json: {} });
      assert.equal(r.status, 405, metodo);
      assert.match(r.json.erro, /só autoriza ler páginas e arquivos/);
    }
    // com o segredo certo passa
    assert.equal((await m.pv('GET', tok, '/api/estado')).status, 200);
    // o segredo de API e o token de URL não trocam de lugar
    assert.equal((await sem('GET', '/api/estado', { headers: { 'X-DGClaw-Painel': tok } })).status, 401, 'token de URL no cabeçalho');
    const comoUrl = await pedirSemAuxiliar(m.porta, 'GET', `/pv/${api}/api/estado`, { 'X-DGClaw-Painel': api });
    assert.equal(comoUrl.status, 401, 'segredo de API no endereço');
    // segredo de OUTRA sessão, OUTRO agente ou OUTRA instância: recusado
    const outro = cliente(m.porta); await m.s.t.login(outro);
    const tokOutro = await m.mintar(outro, 'ana');
    assert.equal((await sem('GET', '/api/estado', { headers: { 'X-DGClaw-Painel': CRED.get(tokOutro).api } })).status, 401, 'outra sessão');
    const forja = (o) => { const pt = criarPainelToken({ dataDir: m.s.t.dados, agora: () => m.s.relogio.t }); return pt.emitirApi(Object.assign({ slug: 'ana', id: JSON.parse(Buffer.from(tok.split('.')[0], 'base64url')).i, sessaoExpiraMs: m.s.relogio.t + 3600_000, instancia: JSON.parse(Buffer.from(tok.split('.')[0], 'base64url')).n }, o)).token; };
    assert.equal((await sem('GET', '/api/estado', { headers: { 'X-DGClaw-Painel': forja({}) } })).status, 200, 'a forja de teste certa passa');
    assert.equal((await sem('GET', '/api/estado', { headers: { 'X-DGClaw-Painel': forja({ slug: 'bob' }) } })).status, 401, 'outro agente');
    assert.equal((await sem('GET', '/api/estado', { headers: { 'X-DGClaw-Painel': forja({ instancia: 'i:outra' }) } })).status, 401, 'outra instância');
    assert.equal((await sem('GET', '/api/estado', { headers: { 'X-DGClaw-Painel': `${api}x` } })).status, 401, 'adulterado');
    // vence em 5 minutos; o token do endereço segue lendo páginas
    m.s.relogio.t += 301_000;
    assert.equal((await m.pv('GET', tok, '/api/estado')).status, 401, 'segredo vencido');
    assert.equal((await m.pv('GET', tok, '/api/estado')).json.codigo, 'painel_credencial');
    assert.equal((await sem('GET', '/js/app.js')).status, 200, 'o endereço ainda lê arquivo');
    // o painel nunca vê as credenciais do navegador
    m.s.relogio.t -= 301_000;
    const novo = await m.mintar(m.dono, 'ana');
    await m.pv('POST', novo, '/api/acao', { json: {}, headers: { 'X-DGClaw-Confirmacao': 'qualquer-coisa-aqui-123456' } });
    for (const v of m.painel.visto) { assert.equal(v.headers['x-dgclaw-painel'], undefined); assert.equal(v.headers['x-dgclaw-confirmacao'], undefined); }
    // preflight não exige o cabeçalho e o anuncia
    const pre = await sem('OPTIONS', '/api/acao', { headers: { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-dgclaw-painel,content-type' } });
    assert.equal(pre.status, 204);
    assert.match(String(pre.headers['access-control-allow-headers']), /X-DGClaw-Painel/);
    assert.match(String(pre.headers['access-control-allow-headers']), /X-DGClaw-Confirmacao/);
    // o painel-token devolve os dois
    const t = await m.dono.post('/api/v1/agents/ana/painel-token');
    assert.equal(typeof t.json.api, 'string'); assert.notEqual(t.json.api, t.json.token);
    assert.equal(t.json.api_expira - t.json.expira < 0, true, 'o segredo de API vence antes do endereço');
  } finally { await m.fechar(); }
});

test('ponto 3: só cabeçalhos da lista de permissão saem do painel, em /pv/ e em /p/; Location só relativo da mesma base', async () => {
  const m = await montar();
  try {
    const tok = await m.mintar(m.dono, 'ana');
    for (const r of [await m.pv('GET', tok, '/api/estado'), await m.dono.get('/p/ana/api/estado', { headers: { 'Sec-Fetch-Site': 'same-origin', Accept: 'application/json' } })]) {
      assert.equal(r.status, 200);
      for (const proibido of ['clear-site-data', 'x-accel-redirect', 'refresh', 'link', 'x-do-painel', 'set-cookie', 'access-control-allow-credentials']) assert.equal(r.headers[proibido], undefined, proibido);
      assert.equal(r.headers.etag, 'W/"abc"'); assert.equal(r.headers['content-language'], 'pt-BR');
      assert.match(String(r.headers['content-type']), /application\/json/);
    }
    // cache-control/expires/pragma do painel só em /p/; /pv/ é sempre no-store
    const viaP = await m.dono.get('/p/ana/api/estado', { headers: { 'Sec-Fetch-Site': 'same-origin', Accept: 'application/json' } });
    assert.match(String(viaP.headers['cache-control']), /immutable/); assert.ok(viaP.headers.expires);
    assert.equal(viaP.headers['x-content-type-options'], 'nosniff', 'os de segurança são do Web');
    const viaPv = await m.pv('GET', tok, '/api/estado');
    assert.equal(viaPv.headers['cache-control'], 'no-store'); assert.equal(viaPv.headers.expires, undefined);
    // Location
    const ok = await m.pv('GET', tok, '/redir-ok');
    assert.equal(ok.status, 302); assert.equal(ok.headers.location, `/pv/${tok}/login.html`);
    const mal = await m.pv('GET', tok, '/redir-mal');
    assert.equal(mal.status, 302); assert.equal(mal.headers.location, undefined, 'Location de fora é descartado');
    assert.match(m.s.t.log.texto(), /Location|location/);
  } finally { await m.fechar(); }
});

test('ponto 3: a resposta 101 do WebSocket leva só upgrade, connection e sec-websocket-*', async () => {
  const m = await montar();
  try {
    const tok = await m.mintar(m.dono, 'ana');
    const caminho = await comBilheteWs(m.porta, `/pv/${tok}/tela/websockify`);
    const cabecalhos = await new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: m.porta, path: caminho, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', Origin: 'null' } }); // gitleaks:allow
      req.on('upgrade', (res, socket) => { socket.destroy(); resolve(res.headers); });
      req.on('response', (res) => { res.resume(); resolve({ status: res.statusCode }); });
      req.end();
    });
    assert.ok(cabecalhos.upgrade, 'o upgrade passou');
    for (const k of Object.keys(cabecalhos)) assert.match(k, /^(upgrade|connection|sec-websocket-[a-z-]+)$/, k);
  } finally { await m.fechar(); }
});

test('bilhete do WebSocket: uso único, 30 s, amarrado a agente, sessão e caminho; sai da URL antes de chegar ao painel', async () => {
  const m = await montar();
  try {
    const tok = await m.mintar(m.dono, 'ana');
    const { api } = CRED.get(tok);
    const pedirBilhete = (t, a) => pedirSemAuxiliar(m.porta, 'POST', `/pv/${t}/api/dgclaw/bilhete-tela`, a ? { 'X-DGClaw-Painel': a } : {});
    assert.equal((await pedirBilhete(tok, null)).status, 401, 'sem o segredo de API não há bilhete');
    const b1 = (await pedirBilhete(tok, api)).json.bilhete;
    assert.equal(typeof b1, 'string');
    const ws = (bil, tk, resto) => abreWs(m.porta, `/pv/${tk || tok}${resto || '/tela/websockify'}?x=1&dgbilhete=${bil}`, { Origin: 'null' });
    const antes = m.painel.visto.length;
    assert.equal((await ws(b1)).status, 101, 'o bilhete abre');
    const up = m.painel.visto.filter((v) => v.metodo === 'UPGRADE').pop();
    assert.equal(up.url, '/p/ana/tela/websockify?x=1', 'o bilhete foi retirado da URL antes de repassar ao painel');
    assert.ok(m.painel.visto.length > antes);
    assert.notEqual((await ws(b1)).status, 101, 'a segunda vez falha (uso único)');
    assert.notEqual((await ws('')).status, 101, 'sem bilhete');
    assert.notEqual((await ws('naoexiste'.repeat(4))).status, 101, 'inventado');
    // outra sessão não usa o bilhete desta; outro caminho tampouco
    const outro = cliente(m.porta); await m.s.t.login(outro);
    const tokOutro = await m.mintar(outro, 'ana');
    const b2 = (await pedirBilhete(tok, api)).json.bilhete;
    assert.notEqual((await ws(b2, tokOutro)).status, 101, 'bilhete de outra sessão');
    const b3 = (await pedirBilhete(tok, api)).json.bilhete;
    assert.notEqual((await ws(b3, tok, '/api/eventos')).status, 101, 'bilhete de outro caminho');
    // vence em 30 s
    const b4 = (await pedirBilhete(tok, api)).json.bilhete;
    m.s.relogio.t += 31_000;
    assert.notEqual((await ws(b4)).status, 101, 'bilhete vencido');
    assert.equal((await pedirBilhete(tok, api)).status, 200, 'o segredo de API (5 min) ainda vale e pede um bilhete novo');
    // um bilhete não usado não sobrevive ao fim da sessão
    const b5 = (await pedirBilhete(tok, api)).json.bilhete;
    await m.dono.post('/sair', { origin: ORIGEM(m.porta) });
    assert.notEqual((await ws(b5)).status, 101, 'sessão encerrada');
  } finally { await m.fechar(); }
});

test('ponto 16: operação de host por /pv/ (cofre, provedor, login, reinício) pede bilhete de confirmação de uso único, amarrado a método e caminho', async () => {
  const m = await montarComCofre();
  try {
    const tok = await m.mintar(m.dono, 'ana');
    const sem = (metodo, resto, o) => m.pv(metodo, tok, resto, Object.assign({ semConfirmacao: true }, o || {}));
    const pedeBilhete = async (metodo, caminho, cli) => (cli || m.dono).post('/api/v1/agents/ana/painel-confirmacao', { json: { metodo, caminho } });
    const casos = [
      ['POST', '/api/cofre', 'cofre-guardar', { envName: 'CHAVE_X', valor: 'valor-secreto-123' }],
      ['PUT', '/api/cofre', 'cofre-guardar', { envName: 'CHAVE_X', valor: 'valor-secreto-123' }],
      ['DELETE', '/api/cofre?envName=CHAVE_X', 'cofre-revogar', null],
      ['POST', '/api/cofre/aplicar', 'cofre-aplicar', {}],
      ['POST', '/api/provedor', 'provedor-trocar', { provedor: 'codex', auth: 'assinatura', modelo: '' }],
      ['POST', '/api/provedor/login', 'provedor-login', {}],
      ['POST', '/API/Provedor/login/', 'provedor-login', {}],
    ];
    for (const [metodo, resto, operacao, corpo] of casos) {
      const r = await sem(metodo, resto, corpo ? { json: corpo } : {});
      assert.equal(r.status, 428, `${metodo} ${resto}: ${r.texto}`);
      assert.equal(r.json.codigo, 'confirmar');
      assert.equal(r.json.operacao, operacao);
      assert.equal(r.json.metodo, metodo);
      assert.equal(r.json.caminho, OPS.normaliza(resto));
      assert.match(r.json.erro, /confirmação/);
    }
    assert.equal(m.painel.visto.length, 0, 'sem confirmação nada chega ao painel');
    assert.equal(m.runner.visto.length, 0);
    assert.equal(lerCofre(m), '');
    // leitura não pede confirmação
    assert.equal((await sem('GET', '/api/cofre')).status, 200);
    // com o bilhete passa (uma vez)
    const b = (await pedeBilhete('POST', '/api/cofre/aplicar')).json;
    assert.equal(b.operacao, 'cofre-aplicar'); assert.equal(typeof b.bilhete, 'string');
    const ok = await sem('POST', '/api/cofre/aplicar', { json: {}, headers: { 'X-DGClaw-Confirmacao': b.bilhete } });
    assert.equal(ok.status, 200, ok.texto);
    assert.deepEqual(m.reinicios, ['ana']);
    const de_novo = await sem('POST', '/api/cofre/aplicar', { json: {}, headers: { 'X-DGClaw-Confirmacao': b.bilhete } });
    assert.equal(de_novo.status, 403, 'uso único'); assert.equal(de_novo.json.codigo, 'confirmacao_invalida');
    assert.deepEqual(m.reinicios, ['ana'], 'a segunda tentativa não reiniciou nada');
    // amarrado a método e caminho
    const bm = (await pedeBilhete('POST', '/api/cofre/aplicar')).json.bilhete;
    assert.equal((await sem('POST', '/api/provedor/login', { json: {}, headers: { 'X-DGClaw-Confirmacao': bm } })).status, 403, 'outro caminho');
    const bm2 = (await pedeBilhete('POST', '/api/cofre')).json.bilhete;
    assert.equal((await sem('DELETE', '/api/cofre?envName=X', { headers: { 'X-DGClaw-Confirmacao': bm2 } })).status, 403, 'outro método');
    // amarrado à sessão: o bilhete de outra sessão não vale
    const outro = cliente(m.porta); await m.s.t.login(outro);
    const bo = (await pedeBilhete('POST', '/api/cofre/aplicar', outro)).json.bilhete;
    assert.equal((await sem('POST', '/api/cofre/aplicar', { json: {}, headers: { 'X-DGClaw-Confirmacao': bo } })).status, 403, 'outra sessão');
    // vence em 60 s
    const bv = (await pedeBilhete('POST', '/api/cofre/aplicar')).json.bilhete;
    m.s.relogio.t += 61_000;
    const tok2 = await m.mintar(m.dono, 'ana');
    assert.equal((await m.pv('POST', tok2, '/api/cofre/aplicar', { json: {}, semConfirmacao: true, headers: { 'X-DGClaw-Confirmacao': bv } })).status, 403, 'vencido');
    // o pedido do bilhete: só a moldura (cookie, Origin do Web), só operação de host
    assert.equal((await pedeBilhete('GET', '/api/cofre')).status, 400);
    assert.equal((await pedeBilhete('POST', '/api/estado')).status, 400);
    assert.equal((await pedeBilhete('POST', '/api/cofre?x=1')).status, 400, 'sem query');
    assert.equal((await m.dono.post('/api/v1/agents/ana/painel-confirmacao', { json: { metodo: 'POST', caminho: '/api/cofre' }, origin: 'null' })).status, 403, 'a origem opaca não pede');
    assert.equal((await cliente(m.porta).post('/api/v1/agents/ana/painel-confirmacao', { json: { metodo: 'POST', caminho: '/api/cofre' } })).status, 401, 'sem login');
    assert.equal((await pedirSemAuxiliar(m.porta, 'POST', `/pv/${tok}/api/v1/agents/ana/painel-confirmacao`, { 'X-DGClaw-Painel': CRED.get(tok).api, 'Content-Type': 'application/json' }, '{}')).status, 200, 'por /pv/ isto é só uma rota do painel, que o Web repassa sem emitir nada');
  } finally { await m.fechar(); }
});

test('ponto 16: colaborador não chega ao diálogo (o escopo nega antes) e a lista fechada tem a mesma chave nos dois lados', async () => {
  const M = require('../public/painel-moldura');
  assert.deepEqual(Object.keys(M.OPERACOES_TEXTO).sort(), Object.keys(OPS.OPERACOES).sort(), 'a moldura tem texto para cada operação do servidor');
  const m = await montarComCofre();
  try {
    const x = await colaboradorAtivo(m.s);
    const tok = await m.mintar(x.c, 'ana');
    const r = await m.pv('POST', tok, '/api/cofre/aplicar', { json: {}, semConfirmacao: true });
    assert.equal(r.status, 403, 'o escopo do colaborador vem antes da confirmação');
  } finally { await m.fechar(); }
});

test('ponto 4: sem identidade verificável o painel isolado não emite nem aceita token; legado usa a identidade do arquivo do segredo', async () => {
  const m = await montar();
  try {
    const mexe = (fn) => { const j = JSON.parse(fs.readFileSync(m.s.t.agentesPath, 'utf8')); for (const a of j.agentes) if (a.slug === 'ana') fn(a); fs.writeFileSync(m.s.t.agentesPath, JSON.stringify(j)); const f = new Date(Date.now() + 5000 + Math.random() * 1000); fs.utimesSync(m.s.t.agentesPath, f, f); };
    const segredo = JSON.parse(fs.readFileSync(m.s.t.agentesPath, 'utf8')).agentes.find((a) => a.slug === 'ana').proxy_segredo_arquivo;
    // registro legado: sem instancia e sem home_host, mas com o arquivo do segredo do painel
    mexe((a) => { delete a.instancia; delete a.home_host; });
    const tok = await m.mintar(m.dono, 'ana');
    assert.equal((await m.pv('GET', tok, '/api/estado')).status, 200, 'o arquivo do segredo dá a identidade');
    // o painel é substituído por outro com o mesmo slug e os mesmos campos ausentes: outro arquivo de segredo, outro inode
    fs.unlinkSync(segredo); fs.writeFileSync(segredo, `${SEGREDO_DO_PROXY}\n`);
    const r = await m.pv('GET', tok, '/api/estado');
    assert.equal(r.status, 401, 'o token antigo não abre o painel substituto');
    assert.equal((await m.pv('GET', await m.mintar(m.dono, 'ana'), '/api/estado')).status, 200, 'o token novo vale');
    // sem nenhuma identidade (sem instancia, sem home_host, sem arquivo de segredo): nem emite, nem aceita
    const tokAntes = await m.mintar(m.dono, 'ana');
    fs.unlinkSync(segredo);
    const emite = await m.dono.post('/api/v1/agents/ana/painel-token');
    assert.equal(emite.status, 409, emite.texto);
    assert.match(emite.json.erro, /instancia/); assert.match(emite.json.erro, /dgclaw atualizar/);
    assert.equal((await m.dono.post('/api/v1/agents/ana/painel-confirmacao', { json: { metodo: 'POST', caminho: '/api/cofre' } })).status, 409);
    const aceita = await m.pv('GET', tokAntes, '/api/estado');
    assert.equal(aceita.status, 401, 'nem aceita o token de antes');
    assert.match(aceita.json.erro, /dgclaw atualizar/);
    assert.match(m.s.t.log.texto(), /não tem identidade verificável/);
    // os dois registros sem identidade, lado a lado, nunca se confundem: o token de 'ana' não abre 'bob'
    mexe((a) => { a.proxy_segredo_arquivo = segredo; fs.writeFileSync(segredo, `${SEGREDO_DO_PROXY}\n`); });
    const tokAna = await m.mintar(m.dono, 'ana');
    assert.equal((await m.pv('GET', tokAna, '/api/estado')).status, 200);
  } finally { await m.fechar(); }
});

test('ponto 5: corpo acima de 64 KiB em /api/provedor e /api/provedor/login por /pv/ leva 413 antes da fila e sem apagar o registro de autoria', async () => {
  const m = await montar();
  try {
    const x = await colaboradorAtivo(m.s);
    // o colaborador deixa uma autoria registrada na conta do agente
    const arq = path.join(m.s.t.dados, 'conta-agentes.json');
    const { instanciaDe } = require('../lib/instancia');
    const agente = m.s.t.web.registro.obter('ana');
    const reg = { ana: { instancia: instanciaDe(agente), por: 'colaborador', colaborador_id: x.id, email: x.email, provedor: 'codex' } };
    fs.writeFileSync(arq, JSON.stringify({ versao: 1, agentes: reg }), { mode: 0o600 });
    const tok = await m.mintar(m.dono, 'ana');
    const grande = JSON.stringify({ provedor: 'codex', auth: 'api', chave: 'x'.repeat(70 * 1024) });
    for (const resto of ['/api/provedor', '/api/provedor/login']) {
      const t0 = Date.now();
      const r = await m.pv('POST', tok, resto, { corpo: grande, headers: { 'Content-Type': 'application/json' } });
      assert.equal(r.status, 413, `${resto}: ${r.texto}`);
      assert.match(r.json.erro, /64 KB/);
      assert.ok(Date.now() - t0 < 4000);
    }
    assert.equal(m.painel.visto.length, 0, 'nada chegou ao painel');
    assert.deepEqual(JSON.parse(fs.readFileSync(arq, 'utf8')).agentes, reg, 'o registro anterior foi preservado');
    // um corpo normal segue o caminho de sempre e aí sim apaga a autoria do colaborador
    const ok = await m.pv('POST', tok, '/api/provedor', { json: { provedor: 'codex', auth: 'assinatura', modelo: '' } });
    assert.equal(ok.status, 200, ok.texto);
    assert.equal(m.painel.visto.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(arq, 'utf8')).agentes.ana, undefined, 'só depois da leitura do corpo a autoria foi apagada');
  } finally { await m.fechar(); }
});

// ---- Revisão do Codex em 5f276efd: o que o dono confirma é o que o painel executa; prazo da credencial; cota por sessão ----
const BIL = 'X-DGClaw-Confirmacao';

/** Pede o bilhete de confirmação como a moldura (cookie do dono), com os efeitos que o diálogo mostrou. */
const bilheteCom = async (m, metodo, caminho, efeitos, cli) => (cli || m.dono).post('/api/v1/agents/ana/painel-confirmacao', { json: { metodo, caminho, efeitos } });

test('ponto 1: o bilhete amarra a chave e o reinício; o pedido real diferente do diálogo é recusado antes de chegar ao cofre, ao painel e ao runner', async () => {
  const m = await montarComCofre();
  try {
    const tok = await m.mintar(m.dono, 'ana');
    const sem = (metodo, resto, o) => m.pv(metodo, tok, resto, Object.assign({ semConfirmacao: true }, o || {}));
    const nada = (rotulo) => {
      assert.equal(m.painel.visto.length, 0, `${rotulo}: nada chegou ao painel`);
      assert.equal(m.runner.visto.length, 0, `${rotulo}: nada chegou ao runner`);
      assert.deepEqual(m.reinicios, [], `${rotulo}: ninguém reiniciou`);
      assert.equal(lerCofre(m), '', `${rotulo}: o cofre continua vazio`);
    };
    // o dono confirmou "guardar CHAVE_X_API_KEY sem reiniciar", e o painel manda aplicar:true (reinício)
    let b = (await bilheteCom(m, 'POST', '/api/cofre', { envName: 'CHAVE_X_API_KEY', aplicar: false })).json.bilhete;
    let r = await sem('POST', '/api/cofre', { json: { envName: 'CHAVE_X_API_KEY', valor: 'valor-secreto-123', aplicar: true }, headers: { [BIL]: b } });
    assert.equal(r.status, 403, r.texto); assert.equal(r.json.codigo, 'confirmacao_invalida'); nada('aplicar escondido');
    assert.equal(r.texto.includes('valor-secreto-123'), false, 'o valor não volta na resposta');
    // outra chave
    b = (await bilheteCom(m, 'POST', '/api/cofre', { envName: 'CHAVE_X_API_KEY', aplicar: false })).json.bilhete;
    r = await sem('POST', '/api/cofre', { json: { envName: 'OUTRA_API_KEY', valor: 'valor-secreto-123' }, headers: { [BIL]: b } });
    assert.equal(r.status, 403, r.texto); nada('outra chave');
    // revogação: a chave vem da query e também é amarrada
    b = (await bilheteCom(m, 'DELETE', '/api/cofre', { envName: 'CHAVE_X_API_KEY' })).json.bilhete;
    r = await sem('DELETE', '/api/cofre?envName=OUTRA_API_KEY', { headers: { [BIL]: b } });
    assert.equal(r.status, 403, r.texto); nada('revogar outra');
    // query repetida, JSON repetido, corpo que não é JSON e campo em formato inesperado: recusados sem gastar nada
    b = (await bilheteCom(m, 'DELETE', '/api/cofre', { envName: 'CHAVE_X_API_KEY' })).json.bilhete;
    r = await sem('DELETE', '/api/cofre?envName=CHAVE_X_API_KEY&envName=OUTRA_API_KEY', { headers: { [BIL]: b } });
    assert.equal(r.status, 400, r.texto); assert.match(r.json.erro, /repete o parâmetro/); nada('query repetida');
    b = (await bilheteCom(m, 'POST', '/api/cofre', { envName: 'CHAVE_X_API_KEY', aplicar: false })).json.bilhete;
    r = await sem('POST', '/api/cofre', { corpo: '{"envName":"CHAVE_X_API_KEY","aplicar":false,"aplicar":true,"valor":"v-secreto-1234"}', headers: { 'Content-Type': 'application/json', [BIL]: b } });
    assert.equal(r.status, 400, r.texto); assert.match(r.json.erro, /repete um campo/); nada('json repetido');
    r = await sem('POST', '/api/cofre', { corpo: '{"envName":"CHAVE_X_API_KEY","aplicar":false,"apl\\u0069car":true}', headers: { 'Content-Type': 'application/json', [BIL]: b } });
    assert.equal(r.status, 400, r.texto); nada('json repetido com escape');
    r = await sem('POST', '/api/cofre', { corpo: 'envName=CHAVE_X_API_KEY&valor=v', headers: { 'Content-Type': 'application/x-www-form-urlencoded', [BIL]: b } });
    assert.equal(r.status, 400, r.texto); assert.match(r.json.erro, /JSON/); nada('corpo não JSON');
    r = await sem('POST', '/api/cofre', { json: { envName: 'CHAVE_X_API_KEY', aplicar: 'sim', valor: 'v-secreto-1234' }, headers: { [BIL]: b } });
    assert.equal(r.status, 400, r.texto); nada('aplicar não booleano');
    r = await sem('POST', '/api/cofre', { json: { envName: ['CHAVE_X_API_KEY'], valor: 'v-secreto-1234' }, headers: { [BIL]: b } });
    assert.equal(r.status, 400, r.texto); nada('envName não texto');
    // a emissão também valida o formato dos efeitos
    assert.equal((await bilheteCom(m, 'POST', '/api/cofre', { envName: 'x y' })).status, 400);
    assert.equal((await bilheteCom(m, 'POST', '/api/cofre', { envName: 'CHAVE_X_API_KEY', aplicar: 'sim' })).status, 400);
    assert.equal((await bilheteCom(m, 'POST', '/api/cofre', { envName: 'CHAVE_X_API_KEY', aplicar: false, extra: 1 })).status, 200, 'campo que a operação não usa é ignorado, não confirmado');
    // o pedido igual ao diálogo passa, com reinício só quando o dono viu "reinicia"
    b = (await bilheteCom(m, 'POST', '/api/cofre', { envName: 'CHAVE_X_API_KEY', aplicar: false })).json.bilhete;
    r = await sem('POST', '/api/cofre', { json: { envName: 'chave_x_api_key', valor: 'valor-secreto-123' }, headers: { [BIL]: b } });
    assert.equal(r.status, 200, r.texto); assert.deepEqual(m.reinicios, [], 'sem aplicar não reinicia');
    b = (await bilheteCom(m, 'POST', '/api/cofre', { envName: 'CHAVE_X_API_KEY', aplicar: true })).json.bilhete;
    r = await sem('POST', '/api/cofre', { json: { envName: 'CHAVE_X_API_KEY', valor: 'valor-secreto-456', aplicar: true }, headers: { [BIL]: b } });
    assert.equal(r.status, 200, r.texto); assert.deepEqual(m.reinicios, ['ana']);
    // troca de provedor: provedor e forma de pagar são amarrados
    const antes = m.painel.visto.length;
    b = (await bilheteCom(m, 'POST', '/api/provedor', { provedor: 'claude', auth: 'assinatura' })).json.bilhete;
    r = await sem('POST', '/api/provedor', { json: { provedor: 'codex', auth: 'api', modelo: '', chave: CHAVE_COFRE }, headers: { [BIL]: b } });
    assert.equal(r.status, 403, r.texto);
    assert.equal(m.painel.visto.length, antes, 'a troca escondida não chegou ao painel');
    assert.equal(m.runner.visto.length, 0, 'nem ao runner');
    assert.equal(lerCofre(m).includes(CHAVE_COFRE), false, 'nem guardou a chave');
  } finally { await m.fechar(); }
});

test('ponto 3: o reinício da aba Saúde exige confirmação, com o modo amarrado ao bilhete, antes de chegar ao painel', async () => {
  const m = await montar();
  try {
    const tok = await m.mintar(m.dono, 'ana');
    const sem = (o) => m.pv('POST', tok, '/api/saude/reiniciar', Object.assign({ semConfirmacao: true }, o || {}));
    const r0 = await sem({ json: { modo: 'seguro' } });
    assert.equal(r0.status, 428, r0.texto); assert.equal(r0.json.operacao, 'saude-reiniciar');
    assert.equal(m.painel.visto.length, 0, 'sem confirmação nada chega ao painel');
    for (const [dono, painel] of [['normal', 'seguro'], ['seguro', 'normal']]) {
      const b = (await bilheteCom(m, 'POST', '/api/saude/reiniciar', { modo: dono })).json.bilhete;
      const r = await sem({ json: { modo: painel }, headers: { [BIL]: b } });
      assert.equal(r.status, 403, `${dono} confirmado, ${painel} pedido: ${r.texto}`);
      assert.equal(m.painel.visto.length, 0, 'o modo trocado não chegou ao painel');
    }
    for (const modo of ['normal', 'seguro']) {
      const b = (await bilheteCom(m, 'POST', '/api/saude/reiniciar', { modo })).json.bilhete;
      const antes = m.painel.visto.length;
      const r = await sem({ json: { modo }, headers: { [BIL]: b } });
      assert.equal(r.status, 200, r.texto);
      assert.equal(m.painel.visto.length, antes + 1);
      assert.equal(JSON.parse(m.painel.visto[antes].corpo).modo, modo, 'o painel recebeu exatamente o modo confirmado');
    }
    assert.equal((await bilheteCom(m, 'POST', '/api/saude/reiniciar', { modo: 'x y' })).status, 400, 'modo em formato inesperado');
    assert.equal((await m.pv('GET', tok, '/api/saude')).status, 200, 'ler a saúde não pede confirmação');
  } finally { await m.fechar(); }
});

test('ponto 8: o segredo de API de 5 minutos vence no meio do corpo: o envio é recusado antes de chegar ao painel, mesmo com o token do endereço no prazo', async () => {
  const m = await montar();
  try {
    const tok = await m.mintar(m.dono, 'ana');
    const corpo = JSON.stringify({ texto: 'ola mundo' });
    const meio = Math.floor(corpo.length / 2);
    const ok = await postEmPartes(m.porta, `/pv/${tok}/api/enviar`, corpo.slice(0, meio), corpo.slice(meio), () => {});
    assert.equal(ok.status, 200, ok.texto);
    const antes = m.painel.visto.length;
    const r = await postEmPartes(m.porta, `/pv/${tok}/api/enviar`, corpo.slice(0, meio), corpo.slice(meio), () => { m.s.relogio.t += 6 * 60 * 1000; });
    assert.equal(r.status, 401, r.texto);
    assert.match(r.texto, /Nada foi feito/);
    assert.equal(m.painel.visto.length, antes, 'nada novo foi encaminhado ao painel');
    // o token do endereço continua valendo para ler página e arquivo
    assert.equal((await m.pv('GET', tok, '/', { semApi: true })).status, 200);
  } finally { await m.fechar(); }
});

test('ponto 9: a cota é por sessão e cheia recusa com 429 sem expulsar os bilhetes válidos; colaborador não emite confirmação', async () => {
  const m = await montar();
  try {
    const primeiro = (await bilheteCom(m, 'POST', '/api/cofre/aplicar', {})).json.bilhete;
    for (let i = 1; i < 20; i++) assert.equal((await bilheteCom(m, 'POST', '/api/cofre/aplicar', {})).status, 200, `bilhete ${i + 1}`);
    const cheia = await bilheteCom(m, 'POST', '/api/cofre/aplicar', {});
    assert.equal(cheia.status, 429, cheia.texto);
    assert.match(cheia.json.erro, /bilhetes pendentes nesta sessão/);
    // outra sessão do dono continua emitindo
    const outro = cliente(m.porta); await m.s.t.login(outro);
    assert.equal((await bilheteCom(m, 'POST', '/api/cofre/aplicar', {}, outro)).status, 200, 'a cota é por sessão');
    // o primeiro bilhete, emitido antes da cota encher, continua valendo
    const tok = await m.mintar(m.dono, 'ana');
    const r = await m.pv('POST', tok, '/api/cofre/aplicar', { json: {}, semConfirmacao: true, headers: { [BIL]: primeiro } });
    assert.notEqual(r.status, 403, `o bilhete mais antigo não pode ter sido expulso: ${r.texto}`);
    // a Tela também respeita a cota por sessão, sem expulsar
    for (let i = 0; i < 20; i++) assert.equal((await m.pv('POST', tok, '/api/dgclaw/bilhete-tela')).status, 200);
    assert.equal((await m.pv('POST', tok, '/api/dgclaw/bilhete-tela')).status, 429);
    // colaborador: o escopo o deixa chegar à rota do bilhete, mas ele não confirma operação de host e não ocupa a tabela
    const x = await colaboradorAtivo(m.s);
    const antes = m.s.t.web.bilhetes.tamanho();
    const c = await x.c.post('/api/v1/agents/ana/painel-confirmacao', { json: { metodo: 'POST', caminho: '/api/cofre/aplicar', efeitos: {} } });
    assert.equal(c.status, 403, c.texto); assert.match(c.json.erro, /Só o dono confirma/);
    assert.equal(m.s.t.web.bilhetes.tamanho(), antes, 'nada foi emitido');
  } finally { await m.fechar(); }
});

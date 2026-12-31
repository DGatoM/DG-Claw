'use strict';
require('./pasta-temporaria');
// Apps com tela própria: as regras do Web que não precisam do painel (o caminho inteiro está em panel/test-apps-web.mjs).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const A = require('../lib/apps-web');
const { EventEmitter } = require('node:events');
const { prazoDeEnvio } = require('../lib/prazo-envio');
const { subirWeb, pastaTemp, cliente } = require('./ajuda');

const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const UM = [{ slug: 'ana', nome: 'Ana', runner: 'http://127.0.0.1:1', agente_id: 'a1', instancia: 'i1' }];
const ID = 'aaaaaaaaaaaa';
const HOST = 'loja-ana.exemplo.org';
const publica = (t, apps) => fs.writeFileSync(path.join(t.dados, 'apps-web.json'), JSON.stringify({
  versao: 1, apps: apps.map(([id, host]) => ({ id, agente: 'ana', instancia: 'i:i1', key: 'loja', porta: 3000, host })),
}));

test('endereço sugerido: um rótulo <app>-<agente> junto do domínio do painel', () => {
  assert.equal(A.enderecoSugerido('painel.empresa.com.br', 'loja', 'ana'), 'loja-ana.empresa.com.br');
  assert.equal(A.enderecoSugerido('empresa.com.br', 'loja', 'ana'), 'loja-ana.empresa.com.br');
  assert.equal(A.enderecoSugerido('painel.exemplo.org', 'Meu_App', 'ana'), 'meu-app-ana.exemplo.org');
  assert.equal(A.enderecoSugerido('10-0-0-1.sslip.io', 'loja', 'ana'), 'loja-ana.10-0-0-1.sslip.io');
  assert.equal(A.enderecoSugerido('srv1.hstgr.cloud', 'loja', 'ana'), 'loja-ana.srv1.hstgr.cloud');
  assert.ok(A.enderecoSugerido('painel.exemplo.org', 'a'.repeat(90), 'ana').split('.')[0].length <= 63);
  for (const d of ['empresa.com.ar', 'empresa.edu.br', 'empresa.co.uk']) assert.equal(A.enderecoSugerido(d, 'loja', 'ana'), `loja-ana.${d}`);
  for (const d of ['escritorio.adv.br', 'a.b.exemplo.org', 'painel.empresa.pt', 'x.com.ai']) assert.equal(A.enderecoSugerido(d, 'loja', 'ana'), `loja-ana.${d}`);
  for (const d of ['meunome.duckdns.org', 'painel.meunome.duckdns.org', '10-0-0-1.nip.io', 'painel.github.io', 'painel.vercel.app', 'x.trycloudflare.com', 'painel.br.com', 'com.br']) {
    assert.equal(A.enderecoSugerido(d, 'loja', 'ana'), `loja-ana.${d}`, d);
  }
  assert.equal(A.enderecoSugerido('', 'loja', 'ana'), '');
});

test('portas de sistema e cookies', () => {
  for (const p of [80, 1023, 4001, 4300, 4399, 5901, 6080, 8300, 9222, 65536, '3000', 3000.5]) assert.equal(A.portaValida(p), false, String(p));
  assert.equal(A.portaValida(3000), true);
  assert.equal(A.cookiesDoApp('a=1; __Host-app_a=1; __Host-a=1; __Host-oauth2_proxy=x; dgclaw_sessao=x; __Host-dgclaw_app=y; __host-app_c=1; =__Host-app_d=1; CF_Authorization=x'), '__Host-app_a=1');
  assert.equal(A.cookiesDoApp('a=1; __Host-a=1'), null);
  assert.equal(A.setCookiePermitido('__Host-app_a=1; Secure; Path=/'), true);
  for (const v of ['__Host-app_a=1; Domain=exemplo.org', 'a=1; Path=/', '__Host-oauth2_proxy=1; Secure; Path=/', 'dgclaw_sessao=1', '__Host-dgclaw_app=1; Secure', '__Host-app_semvalor']) assert.equal(A.setCookiePermitido(v), false, v);
});

test('cookie falso de outro subdomínio não desloga o dono', async () => {
  const t = await subirWeb({ agentes: UM });
  try {
    await t.login();
    const bom = t.c.jar.dgclaw_sessao;
    const r = await t.c.get('/api/v1/agents', { semCookie: true, headers: { Cookie: `dgclaw_sessao=falso; dgclaw_sessao=${bom}` } });
    assert.equal(r.status, 200, r.texto);
    const depois = await t.c.get('/api/v1/agents', { semCookie: true, headers: { Cookie: `dgclaw_sessao=${bom}; dgclaw_sessao=falso` } });
    assert.equal(depois.status, 200, depois.texto);
    const muitos = Array.from({ length: 40 }, (_, i) => `dgclaw_sessao=falso${i}`).join('; ');
    assert.equal((await t.c.get('/api/v1/agents', { semCookie: true, headers: { Cookie: `${muitos}; dgclaw_sessao=${bom}` } })).status, 200);
  } finally { await t.fechar(); }
});

async function comDominio(opcoes) {
  const env = path.join(pastaTemp('apps'), 'dgclaw.env');
  fs.writeFileSync(env, 'DGCLAW_DOMINIO=painel.exemplo.org\n');
  const t = await subirWeb({ agentes: UM, ...opcoes, opcoesServidor: { dgclawEnvArquivo: env, socketApps: path.join(pastaTemp('s'), 'apps.sock'), ...(opcoes && opcoes.opcoesServidor) } });
  fs.mkdirSync(t.dados, { recursive: true });
  t.apps = cliente(t.socketApps);
  return t;
}
const noApp = (t, host, caminho = '/', headers = {}) => t.apps.get(caminho, { headers: { Host: host, ...headers }, origin: false });
const upgrade = (porta, host, cookie) => new Promise((resolve) => {
  const req = http.request({ ...(typeof porta === 'string' ? { socketPath: porta } : { host: '127.0.0.1', port: porta }), path: '/p/ana/ws', headers: { Host: host, Connection: 'Upgrade', Upgrade: 'websocket', Cookie: cookie || '' } });
  req.on('upgrade', () => resolve(101));
  req.on('response', (res) => resolve(res.statusCode));
  req.on('error', () => resolve('recusado'));
  req.end();
});
const ROTAS_DO_PAINEL = ['/', '/login', '/api/saude', '/api/v1/agents', '/api/apps-web', '/p/ana/', '/apps-entrar?app=aaaaaaaaaaaa', '/sair'];

test('socket dos apps: nenhuma rota do painel, sem WebSocket e 404 para Host desconhecido', async () => {
  const t = await comDominio();
  try {
    await t.login();
    publica(t, [[ID, HOST]]);
    const cookie = `dgclaw_sessao=${t.c.jar.dgclaw_sessao}`;
    for (const caminho of ROTAS_DO_PAINEL) {
      for (const host of ['outro.exemplo.org', 'painel.exemplo.org', '127.0.0.1']) assert.equal((await noApp(t, host, caminho, { Cookie: cookie })).status, 404, `${host}${caminho}`);
      const r = await noApp(t, HOST, caminho, { Cookie: cookie });
      assert.equal(r.status, 401, caminho);
      assert.doesNotMatch(r.texto, /login de teste|conversa de teste|"agentes"/, caminho);
    }
    assert.equal((await t.apps.pedir('POST', '/login', { json: { usuario: 'dono', senha: t.senha }, headers: { Host: HOST }, origin: false })).status, 401);
    for (const host of [HOST, 'outro.exemplo.org']) assert.equal(await upgrade(t.socketApps, host, cookie), 404, host);
  } finally { await t.fechar(); }
});

test('porta do painel: host de app publicado responde 421; despublicado é 404 no socket dos apps', async () => {
  const t = await comDominio();
  try {
    await t.login();
    publica(t, [[ID, HOST]]);
    const errada = await t.c.get('/', { headers: { Host: HOST }, origin: false });
    assert.equal(errada.status, 421);
    assert.match(errada.texto, /socket dos apps/);
    assert.notEqual(await upgrade(t.porta, HOST, `dgclaw_sessao=${t.c.jar.dgclaw_sessao}`), 101);
    assert.equal((await t.c.get('/api/v1/agents', { headers: { Origin: `https://${HOST}` }, origin: false })).status, 403);
    assert.equal((await t.c.pedir('DELETE', `/api/apps-web/${ID}`)).status, 200);
    assert.equal((await noApp(t, HOST)).status, 404);
  } finally { await t.fechar(); }
});

test('X-Forwarded-Host: vale o de proxy confiável, e nomes diferentes nele são recusados', async () => {
  const t = await comDominio();
  try {
    publica(t, [[ID, HOST]]);
    assert.equal((await noApp(t, '127.0.0.1', '/', { 'X-Forwarded-Host': HOST })).status, 401);
    assert.equal((await noApp(t, HOST, '/', { 'X-Forwarded-Host': 'outro.exemplo.org' })).status, 404);
    assert.equal((await noApp(t, HOST, '/', { 'X-Forwarded-Host': `${HOST}, outro.exemplo.org` })).status, 421);
  } finally { await t.fechar(); }
});

test('POST e DELETE só valem com a origem exata do painel, nem as origens extras', async () => {
  const t = await comDominio({ env: { DGCLAW_WEB_ORIGENS: 'https://extra.exemplo.org' } });
  try {
    await t.login();
    publica(t, [[ID, HOST]]);
    for (const origin of ['https://extra.exemplo.org', false]) {
      assert.equal((await t.c.pedir('DELETE', `/api/apps-web/${ID}`, { origin })).status, 403, String(origin));
      assert.equal((await t.c.post('/api/apps-web', { origin, json: {} })).status, 403, String(origin));
    }
    assert.equal((await t.c.pedir('DELETE', `/api/apps-web/${ID}`)).status, 200);
  } finally { await t.fechar(); }
});

test('apps-web.json ilegível suspende os repasses até voltar a ser lido', async () => {
  const t = await comDominio();
  try {
    publica(t, [[ID, HOST]]);
    assert.equal((await noApp(t, HOST)).status, 401);
    fs.writeFileSync(path.join(t.dados, 'apps-web.json'), '{quebrado');
    assert.equal((await noApp(t, HOST)).status, 503);
    assert.match(t.log.texto(), /Suspendi os apps/);
    publica(t, [[ID, HOST]]);
    assert.equal((await noApp(t, HOST)).status, 401);
  } finally { await t.fechar(); }
});

test('falha passageira ao ler o apps-web.json suspende e não fica memorizada', async () => {
  const t = await comDominio();
  const originais = { statSync: fs.statSync, readFileSync: fs.readFileSync };
  const falha = (nome) => { fs[nome] = (p, ...r) => { if (String(p).endsWith('apps-web.json')) throw Object.assign(new Error('EIO'), { code: 'EIO' }); return originais[nome](p, ...r); }; };
  try {
    publica(t, [[ID, HOST]]);
    assert.equal((await noApp(t, HOST)).status, 401);
    // Regravado, o arquivo precisa ser lido de novo.
    publica(t, [[ID, HOST], ['bbbbbbbbbbbb', 'outra-ana.exemplo.org']]);
    falha('readFileSync');
    assert.equal((await noApp(t, HOST)).status, 503);
    Object.assign(fs, originais);
    assert.equal((await noApp(t, HOST)).status, 401);
    falha('statSync');
    assert.equal((await noApp(t, HOST)).status, 503);
    Object.assign(fs, originais);
    assert.equal((await noApp(t, HOST)).status, 401);
    const outro = await noApp(t, 'outro.exemplo.org');
    assert.equal(outro.status, 404);
  } finally { Object.assign(fs, originais); await t.fechar(); }
});

test('agente sem instancia com a casa fora do ar: endereço suspenso, mas guardado', async () => {
  const casa = pastaTemp('casa');
  const t = await comDominio({ agentes: [{ slug: 'ana', nome: 'Ana', runner: 'http://127.0.0.1:1', agente_id: 'a1', home_host: path.join(casa, 'fora') }] });
  try {
    await t.login();
    publica(t, [[ID, HOST]]);
    assert.equal((await noApp(t, HOST)).status, 503);
    assert.equal((await t.c.get('/', { headers: { Host: HOST }, origin: false })).status, 421);
    const lista = await t.c.get('/api/apps-web');
    assert.equal(lista.json.publicados[0].vale, false);
  } finally { await t.fechar(); }
});

test('endereço reaproveitado: a marca de outra publicação faz o navegador apagar o que guardou', async () => {
  const t = await comDominio();
  try {
    await t.login();
    publica(t, [[ID, HOST]]);
    const entra = async (marca) => {
      const ida = await t.c.get(`/apps-entrar?host=${HOST}`);
      const alvo = new URL(ida.headers.location);
      return noApp(t, HOST, alvo.pathname + alvo.search, marca ? { Cookie: `${A.COOKIE_MARCA}=${marca}` } : {});
    };
    const nova = await entra();
    assert.equal(nova.status, 302);
    assert.equal(nova.headers['clear-site-data'], undefined);
    assert.ok(nova.headers['set-cookie'].includes(`${A.COOKIE_MARCA}=${ID}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=31536000`));
    assert.equal((await entra(ID)).headers['clear-site-data'], undefined);
    assert.equal((await entra('bbbbbbbbbbbb')).headers['clear-site-data'], '"storage", "cache"');
  } finally { await t.fechar(); }
});

test('o prefixo do repasse só é recusado como primeiro trecho depois do agente', async () => {
  const t = await comDominio();
  try {
    await t.login();
    for (const c of ['/p/ana/__dgclaw_app__/eco', '/p/ana/%5F%5Fdgclaw_app__/eco', '/p/ana//__dgclaw_app__']) assert.equal((await t.c.get(c)).status, 403, c);
    assert.notEqual((await t.c.get('/p/ana/api/apps/loja__dgclaw_app__v2/conteudos')).status, 403);
  } finally { await t.fechar(); }
});

test('socket dos apps: 0666, toma o lugar do velho e o usuário de fora consegue conectar', async () => {
  const pasta = pastaTemp('s');
  const sock = path.join(pasta, 'apps.sock');
  // Socket deixado por um Web que morreu: o arquivo fica, ninguém escuta.
  const { spawnSync } = require('node:child_process');
  spawnSync(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(sock)}, () => process.kill(process.pid, 'SIGKILL'))`], { timeout: 5000 });
  assert.ok(fs.lstatSync(sock).isSocket(), 'ficou o socket velho');
  const t = await comDominio({ opcoesServidor: { socketApps: sock } });
  try {
    assert.equal(fs.statSync(sock).mode & 0o777, 0o666);
    assert.equal((await noApp(t, HOST)).status, 404);
    if (process.getuid() === 0) {
      fs.chmodSync(pasta, 0o755); // o modo que o RuntimeDirectory dá à pasta
      const filho = spawnSync(process.execPath, ['-e', `require('net').connect(${JSON.stringify(sock)}, () => process.exit(0)).on('error', () => process.exit(1))`], { uid: 65534, gid: 65534, cwd: '/', timeout: 5000 });
      assert.equal(filho.status, 0, String(filho.stderr));
    }
  } finally { await t.fechar(); }
});

test('socket dos apps que não abre: o painel sobe e o log diz por quê', async () => {
  const t = await subirWeb({ agentes: UM, opcoesServidor: { socketApps: path.join(pastaTemp('s'), 'nao-existe', 'apps.sock') } });
  try {
    assert.equal(t.socketApps, null);
    await t.login();
    assert.match(t.log.texto(), /não abri o socket dos apps/);
  } finally { await t.fechar(); }
});

test('trava velha que não sai não prende o Web: responde 503 no prazo', async () => {
  const t = await comDominio({ opcoesServidor: { appsTravaMs: 300 } });
  try {
    await t.login();
    const trava = path.join(t.dados, '.apps-web.json.trava');
    fs.mkdirSync(path.join(trava, 'dentro'), { recursive: true });
    fs.utimesSync(trava, new Date(0), new Date(0));
    const r = await t.c.pedir('DELETE', '/api/apps-web/aaaaaaaaaaaa');
    assert.equal(r.status, 503, r.texto);
  } finally { await t.fechar(); }
});

test('socket dos apps: corpo que não termina é derrubado no prazo', async () => {
  const t = await comDominio({ opcoesServidor: { prazoEnvioMs: 200 } });
  try {
    publica(t, [[ID, HOST]]);
    const fim = await new Promise((resolve) => {
      const s = net.connect(t.socketApps, () => s.write(`POST /x HTTP/1.1\r\nHost: ${HOST}\r\nContent-Length: 100\r\n\r\n{`));
      s.resume();
      s.on('error', () => {});
      s.on('close', () => resolve('derrubado'));
      setTimeout(() => { resolve('continuou aberto'); s.destroy(); }, 3000).unref();
    });
    assert.equal(fim, 'derrubado');
  } finally { await t.fechar(); }
});

test('prazo de envio: o temporizador sai quando o socket fecha ou o pedido é abortado', async () => {
  for (const evento of ['socket', 'aborted']) {
    let destruidos = 0;
    const socket = Object.assign(new EventEmitter(), { destroy: () => { destruidos++; } });
    const req = Object.assign(new EventEmitter(), { socket, headers: { 'content-length': '10' }, complete: false });
    prazoDeEnvio(req, new EventEmitter(), 30);
    if (evento === 'socket') socket.emit('close'); else req.emit('aborted');
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(destruidos, 0, evento);
    assert.equal(socket.listenerCount('close'), 0, evento);
  }
});

test('"instancia" vazia vale o mesmo que ausente: os dois usam a casa', async () => {
  for (const campo of [{ instancia: '' }, {}]) {
    const casa = pastaTemp('casa');
    const t = await comDominio({ agentes: [{ slug: 'ana', nome: 'Ana', runner: 'http://127.0.0.1:1', agente_id: 'a1', home_host: casa, ...campo }] });
    try {
      const st = fs.statSync(casa);
      fs.writeFileSync(path.join(t.dados, 'apps-web.json'), JSON.stringify({ versao: 1, apps: [{ id: ID, agente: 'ana', instancia: `casa:${st.uid}:${st.ino}`, key: 'loja', porta: 3000, host: HOST }] }));
      assert.equal((await noApp(t, HOST)).status, 401, JSON.stringify(campo));
    } finally { await t.fechar(); }
  }
});

test('sem situação gravada a aba pede a sincronização num arquivo à parte, no máximo uma vez por minuto', async () => {
  const t = await comDominio();
  try {
    await t.login();
    const arq = path.join(t.dados, 'apps-web.json');
    const pedido = path.join(t.dados, 'apps-web-pedido');
    publica(t, [[ID, HOST]]);
    fs.writeFileSync(arq, JSON.stringify({ ...JSON.parse(fs.readFileSync(arq, 'utf8')), campo_de_fora: 1 }));
    const antes = fs.readFileSync(arq, 'utf8');
    await t.c.get('/api/apps-web');
    assert.ok(fs.existsSync(pedido));
    assert.equal(fs.readFileSync(arq, 'utf8'), antes);
    fs.unlinkSync(pedido);
    await t.c.get('/api/apps-web');
    assert.equal(fs.existsSync(pedido), false);
  } finally { await t.fechar(); }
});

test('apps-web.json ilegível: a listagem mostra a suspensão e a causa', async () => {
  const t = await comDominio();
  try {
    await t.login();
    publica(t, [[ID, HOST]]);
    assert.equal((await t.c.get('/api/apps-web')).json.aviso, undefined);
    fs.writeFileSync(path.join(t.dados, 'apps-web.json'), '{quebrado');
    const r = await t.c.get('/api/apps-web');
    assert.equal(r.status, 200);
    assert.match(r.json.aviso, /ilegível/);
    assert.equal(r.json.publicados[0].situacao.estado, 'erro');
    assert.match(r.json.publicados[0].situacao.mensagem, /ilegível/);
  } finally { await t.fechar(); }
});

/** Web com um painel de agente falso, para olhar o que o repasse entrega a ele. */
async function comPainelFalso(opcoesServidor, repasse) {
  const painel = http.createServer((req, res) => {
    if (req.url === '/p/ana/api/apps') { res.writeHead(200); return res.end(JSON.stringify({ apps: [{ key: 'loja', tipo: 'web', porta: 3000, suportado: true }] })); }
    return repasse(req, res);
  });
  await new Promise((r) => painel.listen(0, '127.0.0.1', r));
  const segredo = path.join(pastaTemp('segredo'), 'proxy');
  fs.writeFileSync(segredo, crypto.randomBytes(24).toString('hex'), { mode: 0o600 });
  const t = await comDominio({ agentes: [{ ...UM[0], porta_painel: painel.address().port, proxy_segredo_arquivo: segredo }], opcoesServidor });
  await t.login();
  publica(t, [[ID, HOST]]);
  const entra = async () => {
    const alvo = new URL((await t.c.get(`/apps-entrar?host=${HOST}`)).headers.location);
    return (await noApp(t, HOST, alvo.pathname + alvo.search)).headers['set-cookie'][0].split(';')[0];
  };
  const fecha = async () => { painel.closeAllConnections(); painel.close(); await t.fechar(); };
  return { t, entra, fecha };
}

test('sessão encerrada antes do fim do envio: o app não recebe o último byte', async () => {
  let recebidos = 0;
  let completo = false;
  const p = await comPainelFalso({ appsRevalidaMs: 60000 }, (req) => {
    req.on('data', (c) => { recebidos += c.length; });
    req.on('end', () => { completo = true; });
    req.on('error', () => {});
  });
  try {
    const cookie = await p.entra();
    const req = http.request({ socketPath: p.t.socketApps, method: 'POST', path: '/envio', headers: { Host: HOST, Origin: `https://${HOST}`, Cookie: cookie, 'Content-Length': 6 } });
    req.on('error', () => {});
    req.on('response', (res) => res.resume());
    req.write('abc');
    await espera(200);
    assert.equal(recebidos, 3);
    await p.t.c.post('/sair', {});
    req.end('def');
    await espera(300);
    assert.equal(completo, false);
    assert.ok(recebidos < 6, String(recebidos));
  } finally { await p.fecha(); }
});

test('sessão do app descartada pelo limite: a resposta aberta é fechada', async () => {
  const p = await comPainelFalso({ appsRevalidaMs: 100, appsSessoesMax: 1 }, (req, res) => {
    res.writeHead(200, { 'x-dgclaw-app-relay': '1', 'Content-Type': 'text/event-stream' });
    res.write('data: 1\n\n');
  });
  try {
    const cookie = await p.entra();
    let fechada = false;
    await new Promise((resolve) => {
      http.get({ socketPath: p.t.socketApps, path: '/eventos', headers: { Host: HOST, Cookie: cookie } }, (res) => {
        res.once('data', resolve);
        res.on('error', () => {});
        res.on('close', () => { fechada = true; });
      }).on('error', () => {});
    });
    await espera(250);
    assert.equal(fechada, false);
    await p.entra();
    await espera(400);
    assert.equal(fechada, true);
  } finally { await p.fecha(); }
});

test('envio em pedaços chega na hora; sessão encerrada antes do fim não deixa o corpo terminar', async () => {
  let recebido = '';
  let completo = false;
  const p = await comPainelFalso({ appsRevalidaMs: 60000 }, (req) => {
    req.on('data', (c) => { recebido += c; });
    req.on('end', () => { completo = true; });
    req.on('error', () => {});
  });
  try {
    const cookie = await p.entra();
    const req = http.request({ socketPath: p.t.socketApps, method: 'POST', path: '/envio', headers: { Host: HOST, Origin: `https://${HOST}`, Cookie: cookie, 'Transfer-Encoding': 'chunked' } });
    req.on('error', () => {});
    req.write('linha\n');
    await espera(200);
    assert.equal(recebido, 'linha\n');
    await p.t.c.post('/sair', {});
    req.end();
    await espera(300);
    assert.equal(completo, false);
  } finally { await p.fecha(); }
});

test('publicação presa na trava: encerrada a sessão do começo, outro cookie de dono não assume', async () => {
  const p = await comPainelFalso({}, (req, res) => res.end());
  try {
    const primeira = p.t.c.jar.dgclaw_sessao;
    const outro = cliente(p.t.porta);
    await p.t.login(outro);
    const trava = path.join(p.t.dados, '.apps-web.json.trava');
    fs.mkdirSync(trava);
    const antes = fs.readFileSync(path.join(p.t.dados, 'apps-web.json'), 'utf8');
    const dois = { Cookie: `dgclaw_sessao=${primeira}; dgclaw_sessao=${outro.jar.dgclaw_sessao}` };
    const pedido = p.t.c.post('/api/apps-web', { semCookie: true, headers: dois, json: { agente: 'ana', key: 'loja', porta: 3000, host: 'nova-ana.exemplo.org' } });
    await espera(300);
    assert.equal((await p.t.c.post('/sair', { semCookie: true, headers: { Cookie: `dgclaw_sessao=${primeira}` } })).status < 400, true);
    fs.rmdirSync(trava);
    assert.equal((await pedido).status, 401);
    assert.equal(fs.readFileSync(path.join(p.t.dados, 'apps-web.json'), 'utf8'), antes);
  } finally { await p.fecha(); }
});

test('registro inválido suspende, diz qual e não é apagado pela próxima gravação', async () => {
  const t = await comDominio();
  try {
    await t.login();
    const arq = path.join(t.dados, 'apps-web.json');
    const bom = { id: ID, agente: 'ana', instancia: 'i:i1', key: 'loja', porta: 3000, host: HOST };
    const texto = JSON.stringify({ versao: 1, apps: [bom, { ...bom, id: 'bbbbbbbbbbbb', porta: 'x', host: 'torta-ana.exemplo.org' }] });
    fs.writeFileSync(arq, texto);
    assert.match((await t.c.get('/api/apps-web')).json.aviso, /número 2.*torta-ana\.exemplo\.org/);
    assert.equal((await t.c.pedir('DELETE', `/api/apps-web/${ID}`)).status, 503);
    assert.equal(fs.readFileSync(arq, 'utf8'), texto);
  } finally { await t.fechar(); }
});

test('validação: número ou ausência onde se espera texto, e instancia sem identidade, são registro inválido', async () => {
  const t = await comDominio();
  try {
    await t.login();
    const bom = { id: ID, agente: 'ana', instancia: 'i:i1', key: 'loja', porta: 3000, host: HOST };
    for (const ruim of [{ id: 111111111111 }, { key: null }, { key: undefined }, { instancia: '' }, { instancia: 'x' }, { instancia: 'i:' }]) {
      fs.writeFileSync(path.join(t.dados, 'apps-web.json'), JSON.stringify({ versao: 1, apps: [{ ...bom, ...ruim }] }));
      assert.match((await t.c.get('/api/apps-web')).json.aviso || '', /número 1/, JSON.stringify(ruim));
    }
  } finally { await t.fechar(); }
});

test('publicação órfã aparece suspensa e é descartada ao publicar; a causa geral aparece sem nenhum endereço', async () => {
  const p = await comPainelFalso({}, (req, res) => res.end());
  try {
    const arq = path.join(p.t.dados, 'apps-web.json');
    const orfa = (id, host, extra) => ({ id, agente: 'ana', instancia: 'i:antigo', key: 'velho', porta: 3000, host, ...extra });
    fs.writeFileSync(arq, JSON.stringify({ versao: 1, apps: [orfa('bbbbbbbbbbbb', HOST), orfa('cccccccccccc', 'sumiu.exemplo.org', { agente: 'sumiu' })] }));
    const lista = (await p.t.c.get('/api/apps-web')).json.publicados;
    assert.deepEqual(lista.map((a) => a.situacao.estado), ['suspensa', 'suspensa']);
    assert.match(lista[0].situacao.mensagem, /removido ou recriado/);
    const r = await p.t.c.post('/api/apps-web', { json: { agente: 'ana', key: 'loja', porta: 3000, host: HOST } });
    assert.equal(r.status, 201, r.texto);
    assert.deepEqual(JSON.parse(fs.readFileSync(arq, 'utf8')).apps.map((a) => a.host), [HOST]);
    fs.writeFileSync(arq, JSON.stringify({ versao: 1, apps: [] }));
    fs.writeFileSync(path.join(p.t.dados, 'apps-web-status.json'), JSON.stringify({ versao: 1, erro: 'os sites foram tirados', hosts: {} }));
    const vazia = (await p.t.c.get('/api/apps-web')).json;
    assert.deepEqual(vazia.publicados, []);
    assert.equal(vazia.aviso, 'os sites foram tirados');
  } finally { await p.fecha(); }
});

test('só os cabeçalhos: o pedido chega ao painel antes do primeiro byte do envio', async () => {
  let chegou = false;
  const p = await comPainelFalso({}, (req, res) => { chegou = true; req.resume(); req.on('end', () => res.end()); });
  try {
    const cookie = await p.entra();
    const req = http.request({ socketPath: p.t.socketApps, method: 'POST', path: '/envio', headers: { Host: HOST, Origin: `https://${HOST}`, Cookie: cookie, 'Content-Length': 6 } });
    req.on('error', () => {});
    req.flushHeaders();
    await espera(300);
    assert.equal(chegou, true);
    req.destroy();
  } finally { await p.fecha(); }
});

test('publicação de agente com o item do registro estragado não é descartada ao publicar outra', async () => {
  const p = await comPainelFalso({}, (req, res) => res.end());
  try {
    const lista = JSON.parse(fs.readFileSync(p.t.agentesPath, 'utf8')).agentes;
    fs.writeFileSync(p.t.agentesPath, JSON.stringify({ versao: 1, agentes: [...lista, { slug: 'bia' }] })); // sem runner
    const daBia = { id: 'bbbbbbbbbbbb', agente: 'bia', instancia: 'i:b1', key: 'loja', porta: 3000, host: 'loja-bia.exemplo.org' };
    const arq = path.join(p.t.dados, 'apps-web.json');
    fs.writeFileSync(arq, JSON.stringify({ versao: 1, apps: [daBia] }));
    const tomar = await p.t.c.post('/api/apps-web', { json: { agente: 'ana', key: 'loja', porta: 3000, host: daBia.host } });
    assert.equal(tomar.status, 409, tomar.texto);
    const r = await p.t.c.post('/api/apps-web', { json: { agente: 'ana', key: 'loja', porta: 3000, host: HOST } });
    assert.equal(r.status, 201, r.texto);
    assert.deepEqual(JSON.parse(fs.readFileSync(arq, 'utf8')).apps.map((a) => a.host), [daBia.host, HOST]);
  } finally { await p.fecha(); }
});

test('envio em pedaços acima do limite com a resposta já encerrada derruba o socket', async () => {
  const p = await comPainelFalso({ appsEnvioMax: 1024, appsRevalidaMs: 60000 }, (req, res) => {
    req.resume();
    req.on('error', () => {});
    res.writeHead(200, { 'x-dgclaw-app-relay': '1' });
    res.end('ok');
  });
  try {
    const cookie = await p.entra();
    const req = http.request({ socketPath: p.t.socketApps, method: 'POST', path: '/envio', headers: { Host: HOST, Origin: `https://${HOST}`, Cookie: cookie, 'Transfer-Encoding': 'chunked' } });
    req.on('error', () => {});
    let fechado = false;
    req.on('socket', (s) => s.on('close', () => { fechado = true; }));
    const resposta = new Promise((resolve) => req.on('response', (res) => { res.resume(); res.on('end', resolve); }));
    req.write('a');
    await resposta;
    assert.equal(fechado, false);
    req.write(Buffer.alloc(4096));
    await espera(400);
    assert.equal(fechado, true);
  } finally { await p.fecha(); }
});

test('ao app só chegam os cabeçalhos da lista: credencial ou identidade posta por um proxy fica de fora', async () => {
  let h;
  const p = await comPainelFalso({}, (req, res) => { h = req.headers; res.writeHead(200, { 'x-dgclaw-app-relay': '1' }); res.end(); });
  try {
    const Cookie = `${await p.entra()}; __Host-app_meu=1; __Host-meu=2; solto=3`;
    const passam = { accept: 'x/y', 'accept-language': 'pt', range: 'bytes=0-1', 'if-none-match': '"a"', 'user-agent': 'u', 'sec-ch-ua': 's', 'if-range': '"b"', 'if-modified-since': 'd', 'content-disposition': 'inline', 'x-requested-with': 'f', 'content-type': 'a/b' };
    const ficam = { authorization: 'Basic x', 'x-api-key': 'k', 'x-forwarded-access-token': 't', 'x-forwarded-user': 'u', 'x-auth-request-email': 'e', 'remote-user': 'r', 'cf-access-jwt-assertion': 'j', 'x-forwarded-port': '1', 'x-dgclaw-usuario': 'f', 'x-csrf-token': 'c', 'x-xsrf-token': 'x', 'sec-token': 's', 'content-user': 'c', 'if-identidade': 'i' };
    assert.equal((await noApp(p.t, HOST, '/', { Cookie, ...passam, ...ficam })).status, 200);
    for (const [k, v] of Object.entries(passam)) assert.equal(h[k], v, k);
    for (const k of Object.keys(ficam).filter((c) => c !== 'x-dgclaw-usuario')) assert.equal(h[k], undefined, k);
    assert.equal(h['x-dgclaw-usuario'], undefined);
    assert.equal(h.cookie, '__Host-app_meu=1');
    assert.equal(h['x-forwarded-host'], HOST);
  } finally { await p.fecha(); }
});

test('navegação vinda de fora não leva caminho nem query ao app', async () => {
  const pedidos = [];
  const p = await comPainelFalso({}, (req, res) => { pedidos.push(req.url); res.writeHead(200, { 'x-dgclaw-app-relay': '1' }); res.end('do app'); });
  try {
    const Cookie = await p.entra();
    const de = (site, mode, caminho) => noApp(p.t, HOST, caminho, { Cookie, 'Sec-Fetch-Site': site, 'Sec-Fetch-Mode': mode });
    for (const site of ['same-site', 'cross-site']) {
      const r = await de(site, 'navigate', '/apagar?id=1');
      assert.equal(r.status, 200);
      assert.match(r.texto, /http-equiv="refresh" content="0;url=\/"/);
      assert.equal((await de(site, 'no-cors', '/')).status, 403);
    }
    assert.deepEqual(pedidos, []);
    assert.equal((await de('same-origin', 'navigate', '/pagina')).texto, 'do app');
    assert.equal((await de('none', 'navigate', '/pagina')).status, 200);
    assert.deepEqual(pedidos, ['/__dgclaw_app__/pagina', '/__dgclaw_app__/pagina']);
  } finally { await p.fecha(); }
});

test('sem Sec-Fetch-Site, Origin ou Referer de outro endereço não chega ao app', async () => {
  const pedidos = [];
  const p = await comPainelFalso({}, (req, res) => { pedidos.push(req.url); res.writeHead(200, { 'x-dgclaw-app-relay': '1' }); res.end('do app'); });
  try {
    const Cookie = await p.entra();
    const de = (extra) => noApp(p.t, HOST, '/apagar?id=1', { Cookie, ...extra });
    for (const fora of [{ Origin: 'https://mal.exemplo.org' }, { Origin: 'null' }, { Referer: 'https://mal.exemplo.org/x' }, { Referer: `http://${HOST}/` }]) {
      assert.equal((await de(fora)).status, 403, JSON.stringify(fora));
      const r = await de({ ...fora, Accept: 'text/html' });
      assert.match(r.texto, /http-equiv="refresh" content="0;url=\/"/);
    }
    assert.deepEqual(pedidos, []);
    assert.equal((await de({ Referer: `https://${HOST}/x`, Origin: `https://${HOST}` })).texto, 'do app');
    assert.equal((await de({})).status, 200);
  } finally { await p.fecha(); }
});

test('a resposta do app não manda o proxy servir arquivo', async () => {
  const proibidos = ['x-sendfile', 'x-sendfile2', 'x-lighttpd-send-file', 'x-litespeed-location', 'x-accel-redirect', 'x-reproxy-url', 'x-archive-files'];
  const p = await comPainelFalso({}, (req, res) => { res.writeHead(200, { 'x-dgclaw-app-relay': '1', 'x-do-app': '1', ...Object.fromEntries(proibidos.map((k) => [k, '/etc/passwd'])) }); res.end(); });
  try {
    const r = await noApp(p.t, HOST, '/', { Cookie: await p.entra() });
    assert.equal(r.headers['x-do-app'], '1');
    for (const k of proibidos) assert.equal(r.headers[k], undefined, k);
  } finally { await p.fecha(); }
});

test('painel: link de fora sem Origin nem Referer só abre páginas de entrada, por GET', async () => {
  const t = await comDominio();
  try {
    await t.login();
    publica(t, [[ID, HOST]]);
    const de = (site, mode, caminho) => t.c.get(caminho, { origin: false, headers: { 'Sec-Fetch-Site': site, 'Sec-Fetch-Mode': mode } });
    for (const site of ['same-site', 'cross-site']) {
      for (const c of ['/', '/login', '/conectar', '/p/ana/']) assert.notEqual((await de(site, 'navigate', c)).status, 403, `${site} ${c}`);
      for (const c of ['/sair', '/api/v1/agents', '/p/ana/api/x', '/p/ana/arquivo']) assert.equal((await de(site, 'navigate', c)).status, 403, `${site} ${c}`);
      assert.equal((await de(site, 'no-cors', '/')).status, 403, site);
    }
    assert.equal((await t.c.get('/api/v1/agents')).status, 200, 'o /sair recusado não encerrou a sessão');
  } finally { await t.fechar(); }
});

test('401 do app: sem nome, sem publicação, e o link leva só o endereço pedido', async () => {
  const t = await comDominio();
  try {
    publica(t, [[ID, HOST]]);
    const r = await noApp(t, HOST, '/segredo?x=1', { Accept: 'text/html' });
    assert.equal(r.status, 401);
    assert.ok(r.texto.includes(`href="https://painel.exemplo.org/apps-entrar?host=${HOST}"`));
    assert.doesNotMatch(r.texto, new RegExp(`${ID}|loja(?!-ana)|segredo`));
  } finally { await t.fechar(); }
});

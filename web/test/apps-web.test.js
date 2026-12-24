'use strict';
// Apps com tela própria: as regras do Web que não precisam do painel (o caminho inteiro está em panel/test-apps-web.mjs).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const A = require('../lib/apps-web');
const { criarAppsWeb } = A;
const { EventEmitter } = require('node:events');
const { prazoDeEnvio } = require('../lib/prazo-envio');
const { subirWeb, pastaTemp } = require('./ajuda');

const historico = (dados, hosts) => fs.writeFileSync(path.join(dados, 'apps-web-hosts.json'),
  JSON.stringify({ versao: 1, hosts: hosts.map((host) => ({ host, agente: 'ana', key: 'loja' })) }));

const UM = [{ slug: 'ana', nome: 'Ana', runner: 'http://127.0.0.1:1', agente_id: 'a1' }];

test('endereço sugerido: um rótulo <app>-<agente> junto do domínio do painel', () => {
  assert.equal(A.enderecoSugerido('painel.empresa.com.br', 'loja', 'ana'), 'loja-ana.empresa.com.br');
  assert.equal(A.enderecoSugerido('empresa.com.br', 'loja', 'ana'), 'loja-ana.empresa.com.br');
  assert.equal(A.enderecoSugerido('painel.exemplo.org', 'Meu_App', 'ana'), 'meu-app-ana.exemplo.org');
  assert.equal(A.enderecoSugerido('10-0-0-1.sslip.io', 'loja', 'ana'), 'loja-ana.10-0-0-1.sslip.io');
  assert.equal(A.enderecoSugerido('srv1.hstgr.cloud', 'loja', 'ana'), 'loja-ana.srv1.hstgr.cloud');
  assert.ok(A.enderecoSugerido('painel.exemplo.org', 'a'.repeat(90), 'ana').split('.')[0].length <= 63);
  assert.equal(A.enderecoSugerido('', 'loja', 'ana'), '');
});

test('portas de sistema, caminho de volta e cookies', () => {
  for (const p of [80, 1023, 4001, 4300, 4399, 5901, 6080, 8300, 9222, 65536, '3000', 3000.5]) assert.equal(A.portaValida(p), false, String(p));
  assert.equal(A.portaValida(3000), true);
  for (const v of ['//mal.org', '/\\mal.org', 'https://mal.org', '/a\r\nb', '', null]) assert.equal(A.caminhoLocal(v), '/', String(v));
  assert.equal(A.caminhoLocal('/pagina?x=1'), '/pagina?x=1');
  assert.equal(A.cookiesDoApp('a=1; dgclaw_sessao=x; __Host-dgclaw_app=y; __Secure-dgclaw_z=1; DGCLAW_x=1'), 'a=1');
  assert.equal(A.setCookiePermitido('a=1; Path=/'), true);
  for (const v of ['a=1; Domain=exemplo.org', 'dgclaw_sessao=1', '__Host-dgclaw_app=1; Secure', 'semvalor']) assert.equal(A.setCookiePermitido(v), false, v);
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
  } finally { await t.fechar(); }
});

test('endereço despublicado: sem WebSocket e sem painel, mesmo com o dono logado', async () => {
  const dir = pastaTemp('apps');
  const env = path.join(dir, 'dgclaw.env');
  fs.writeFileSync(env, 'DGCLAW_DOMINIO=painel.exemplo.org\n');
  const t = await subirWeb({ agentes: UM, opcoesServidor: { dgclawEnvArquivo: env } });
  try {
    fs.mkdirSync(t.dados, { recursive: true });
    historico(t.dados, ['velho.exemplo.org', 'painel.exemplo.org']);
    await t.login();
    const morto = await t.c.get('/', { headers: { Host: 'velho.exemplo.org' } });
    assert.equal(morto.status, 410);
    // O domínio do painel nunca é tratado como endereço de app, mesmo que apareça na lista.
    assert.equal((await t.c.get('/api/v1/agents', { headers: { Host: 'painel.exemplo.org' }, origin: false })).status, 200);
    const estado = await new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: t.porta, path: '/p/ana/ws', headers: { Host: 'velho.exemplo.org', Connection: 'Upgrade', Upgrade: 'websocket', Cookie: `dgclaw_sessao=${t.c.jar.dgclaw_sessao}` } });
      req.on('upgrade', () => resolve('abriu'));
      req.on('response', (res) => resolve(res.statusCode));
      req.on('error', () => resolve('recusado'));
      req.end();
    });
    assert.notEqual(estado, 'abriu');
    assert.notEqual(estado, 101);
  } finally { await t.fechar(); }
});

async function comDominio(opcoes) {
  const env = path.join(pastaTemp('apps'), 'dgclaw.env');
  fs.writeFileSync(env, 'DGCLAW_DOMINIO=painel.exemplo.org\n');
  const t = await subirWeb({ agentes: UM, ...opcoes, opcoesServidor: { dgclawEnvArquivo: env, ...(opcoes && opcoes.opcoesServidor) } });
  fs.mkdirSync(t.dados, { recursive: true });
  return t;
}
const noEndereco = (t, host) => t.c.get('/', { headers: { Host: host }, origin: false });

test('endereço já usado não volta ao painel: sem apps-web.json, com entrada inválida, sem histórico legível e com mais de 200', async () => {
  const t = await comDominio();
  try {
    await t.login();
    const muitos = Array.from({ length: 250 }, (_, i) => `app${i}.exemplo.org`);
    historico(t.dados, muitos);
    assert.equal((await noEndereco(t, 'app0.exemplo.org')).status, 410);
    // Entrada inválida (porta de sistema) é descartada da lista, mas o endereço continua conhecido.
    fs.writeFileSync(path.join(t.dados, 'apps-web.json'), JSON.stringify({ versao: 1, apps: [{ id: 'aaaaaaaaaaaa', agente: 'ana', instancia: 'x', key: 'loja', porta: 4300, host: 'ruim.exemplo.org' }] }));
    assert.equal((await noEndereco(t, 'ruim.exemplo.org')).status, 410);
    fs.rmSync(path.join(t.dados, 'apps-web.json'));
    fs.rmSync(path.join(t.dados, 'apps-web-hosts.json'));
    assert.equal((await noEndereco(t, 'app249.exemplo.org')).status, 410);
  } finally { await t.fechar(); }
});

test('histórico ilegível: os endereços da situação do servidor continuam fora do painel', async () => {
  const t = await comDominio();
  try {
    fs.writeFileSync(path.join(t.dados, 'apps-web-hosts.json'), '{quebrado');
    fs.writeFileSync(path.join(t.dados, 'apps-web-status.json'), JSON.stringify({ versao: 1, hosts: { 'so-na-situacao.exemplo.org': { estado: 'ativo' } } }));
    assert.equal((await noEndereco(t, 'so-na-situacao.exemplo.org')).status, 410);
    assert.match(t.log.texto(), /apps-web-hosts\.json/);
  } finally { await t.fechar(); }
});

test('X-Forwarded-Host: só vale de proxy confiável, e nomes conflitantes são recusados', async () => {
  const t = await comDominio();
  try {
    historico(t.dados, ['um.exemplo.org', 'dois.exemplo.org']);
    const ver = (headers) => t.c.get('/api/saude', { headers, origin: false });
    assert.equal((await ver({ Host: 'um.exemplo.org', 'X-Forwarded-Host': 'dois.exemplo.org' })).status, 421);
    assert.equal((await ver({ Host: 'um.exemplo.org', 'X-Forwarded-Host': 'painel.exemplo.org' })).status, 421);
    assert.equal((await ver({ Host: '127.0.0.1', 'X-Forwarded-Host': 'um.exemplo.org' })).status, 410);
    assert.equal((await ver({ Host: 'painel.exemplo.org', 'X-Forwarded-Host': 'um.exemplo.org' })).status, 421);
    assert.equal((await ver({ Host: 'um.exemplo.org', 'X-Forwarded-Host': 'painel.exemplo.org' })).status, 421);
    // De fora (conexão que não é de proxy confiável), o cabeçalho não escolhe o endereço, mas também não abre o painel.
    const apps = criarAppsWeb({ config: { dataDir: t.dados, dgclawEnvArquivo: '/nao-existe', proxiesConfiaveis: new Set() }, log: () => {}, registro: { estado: () => ({ ok: true }), obter: () => null } });
    const de = (headers) => apps.doHost({ headers, socket: { remoteAddress: '203.0.113.9' } });
    assert.equal(de({ host: 'painel.exemplo.org', 'x-forwarded-host': 'um.exemplo.org' }).tipo, 'recusado');
    assert.equal(de({ host: 'um.exemplo.org' }).tipo, 'aposentado');
    assert.equal(de({ host: 'painel.exemplo.org' }), null);
  } finally { await t.fechar(); }
});

test('GET /sair vindo de outro endereço é recusado quando já houve app publicado', async () => {
  const t = await comDominio();
  try {
    await t.login();
    const sair = (site) => t.c.get('/sair', { headers: { 'Sec-Fetch-Site': site, 'Sec-Fetch-Mode': 'navigate' }, origin: false });
    historico(t.dados, ['um.exemplo.org']);
    for (const site of ['same-site', 'cross-site']) assert.equal((await sair(site)).status, 403, site);
    assert.equal((await t.c.get('/api/v1/agents')).status, 200);
    assert.equal((await sair('same-origin')).status, 303);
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

test('corpo que não termina é derrubado no prazo; resposta longa não', async () => {
  const t = await comDominio({ opcoesServidor: { prazoEnvioMs: 200 } });
  try {
    const fim = await new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: t.porta, method: 'POST', path: '/login', headers: { 'Content-Type': 'application/json', 'Content-Length': 100, Origin: `http://127.0.0.1:${t.porta}` } });
      req.on('error', () => resolve('derrubado'));
      req.on('response', (res) => resolve(res.statusCode));
      req.write('{');
      setTimeout(() => { resolve('continuou aberto'); req.destroy(); }, 3000).unref();
    });
    assert.equal(fim, 'derrubado');
    await t.login();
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

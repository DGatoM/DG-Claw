'use strict';
// Apps com tela própria: as regras do Web que não precisam do painel (o caminho inteiro está em panel/test-apps-web.mjs).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const A = require('../lib/apps-web');
const { subirWeb, pastaTemp } = require('./ajuda');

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
    fs.writeFileSync(path.join(t.dados, 'apps-web.json'), JSON.stringify({ versao: 1, apps: [], aposentados: ['velho.exemplo.org', 'painel.exemplo.org'] }));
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

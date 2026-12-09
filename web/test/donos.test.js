'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { subirWeb, cliente } = require('./ajuda');

function local(web, dados) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: path.join(web.dados, 'admin.sock'), path: '/api/v1/donos',
      method: dados ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' } }, res => {
      const partes = [];
      res.on('data', b => partes.push(b));
      res.on('end', () => resolve({ status: res.statusCode, dados: JSON.parse(Buffer.concat(partes)) }));
    });
    req.on('error', reject); req.end(dados ? JSON.stringify(dados) : undefined);
  });
}

test('dois donos individuais consultam o Admin e o cofre, trocam a própria senha e são revogados separadamente', async t => {
  const web = await subirWeb({ agentes: [{ slug: 'admin', tipo: 'admin', agente_id: 'admin', runner: 'http://127.0.0.1:1' }] });
  t.after(() => web.fechar());
  await web.login();
  const email = 'segundo@example.invalid';
  const senha = crypto.randomUUID();
  const nova = crypto.randomUUID();
  assert.equal((await local(web, { acao: 'revogar', email: 'dono' })).status, 409);
  assert.equal((await local(web, { acao: 'adicionar', email, senha })).status, 200);
  const sessao = cliente(web.porta);
  assert.equal((await sessao.post('/login', { json: { usuario: email, senha } })).status, 200);
  assert.equal((await sessao.get('/a/admin')).status, 200);
  assert.equal((await sessao.get('/api/v1/empresa')).status, 200);
  assert.equal((await sessao.post('/api/v1/empresa', { json: { acao: 'aplicar' } })).status, 200);
  assert.ok(web.log.texto().includes(email + ' aplicou aplicar'));
  assert.equal((await sessao.post('/api/v1/dono/senha', { json: { atual: senha, nova, confirmacao: nova } })).status, 200);
  assert.equal((await web.c.get('/api/v1/empresa')).status, 200);
  assert.equal((await cliente(web.porta).post('/login', { json: { usuario: email, senha } })).status, 401);
  assert.equal((await local(web, { acao: 'revogar', email })).status, 200);
  assert.equal((await sessao.get('/api/v1/empresa')).status, 401);
  assert.equal((await web.c.get('/api/v1/empresa')).status, 200);
  assert.equal((await local(web, { acao: 'adicionar', email, senha: nova })).status, 200);
  assert.equal((await sessao.get('/api/v1/empresa')).status, 401);
  assert.equal((await sessao.post('/login', { json: { usuario: email, senha: nova } })).status, 200);
  assert.equal((await local(web, { acao: 'revogar', email: 'dono' })).status, 200);
  assert.equal((await web.c.get('/api/v1/empresa')).status, 401);
  assert.equal((await sessao.get('/api/v1/empresa')).status, 200);
  assert.equal((await local(web, { acao: 'revogar', email })).status, 409);
  const arq = path.join(web.dados, 'donos.json');
  assert.equal(fs.statSync(arq).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(arq, 'utf8').includes(nova));
  assert.ok(!web.log.texto().includes(senha) && !web.log.texto().includes(nova));
});

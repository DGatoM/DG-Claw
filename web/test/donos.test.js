'use strict';

require('./pasta-temporaria');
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
  assert.equal((await sessao.post('/login', { json: { usuario: email, senha: nova } })).status, 200);
  assert.equal((await sessao.get('/api/v1/empresa')).status, 200);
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

test('o CLI cadastra pelo terminal com a senha oculta nos dois prompts', async t => {
  const web = await subirWeb();
  t.after(() => web.fechar());
  const { promisify } = require('node:util');
  const executar = promisify(require('node:child_process').execFile);
  const programa = String.raw`
import os, pty, secrets, select, sys
senha = secrets.token_urlsafe(28).encode()
pid, fd = pty.fork()
if pid == 0:
    os.execvp("python3", ["python3", "-I", sys.argv[1], sys.argv[2], "adicionar", "teste-cli@example.invalid"])
def ler_ate(marca):
    dados = b""
    while marca not in dados:
        if not select.select([fd], [], [], 5)[0]:
            raise SystemExit("O terminal nao apresentou a etapa esperada.")
        dados += os.read(fd, 4096)
    if senha in dados:
        raise SystemExit("O terminal exibiu a senha.")
for esperado in [b"novo dono: ", b"a senha: "]:
    ler_ate(esperado)
    os.write(fd, senha + b"\n")
ler_ate(b"teste-cli@example.invalid")
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
`;
  await executar('python3', ['-c', programa, path.resolve(__dirname, '../bin/dono.py'), path.join(web.dados, 'admin.sock')], { timeout: 20000 });
  assert.ok((await local(web)).dados.donos.some(c => c.usuario === 'teste-cli@example.invalid'));
});

test('o segundo dono mantém a senha e a identidade após reiniciar o Web', async t => {
  const agentes = [{ slug: 'admin', tipo: 'admin', agente_id: 'admin', runner: 'http://127.0.0.1:1' }];
  const um = await subirWeb({ agentes });
  const email = 'retorno@example.invalid', senha = crypto.randomUUID();
  try { assert.equal((await local(um, { acao: 'adicionar', email, senha })).status, 200); }
  finally { await um.fechar(); }
  const dois = await subirWeb({ agentes, env: um.env, opcoesServidor: { dataDir: um.dados } });
  t.after(() => dois.fechar());
  const cli = cliente(dois.porta);
  assert.equal((await cli.post('/login', { json: { usuario: email, senha } })).status, 200);
  assert.equal((await cli.get('/api/v1/empresa')).status, 200);
});

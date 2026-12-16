'use strict';
// A rota de mídia só serve a casa do agente e as subpastas de mídia do dataDir; o resto do dataDir
// (sessões, chaves de push, cofre) nunca sai por ela, mesmo que o agente cite o caminho na conversa.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { criarMidia } = require('../lib/media');

function temp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), `dgclaw-${p}-`)); }

test('mídia: arquivo do dataDir fora das subpastas de mídia não é servido; subpasta de mídia e casa do agente continuam', async () => {
  const dados = temp('dados'); const home = temp('casa');
  try {
    fs.mkdirSync(path.join(dados, 'avatares'));
    fs.mkdirSync(path.join(dados, 'push'));
    fs.writeFileSync(path.join(dados, 'sessoes.json'), '{"segredo":1}');
    fs.writeFileSync(path.join(dados, 'push', 'chaves.json'), '{"privada":1}');
    fs.writeFileSync(path.join(dados, 'avatares', 'ana.png'), 'png');
    fs.writeFileSync(path.join(home, 'foto.png'), 'png');
    const agente = { slug: 'ana', nome: 'Ana', home_host: home };
    const midia = criarMidia({ dataDir: dados, log() {}, registro: { obter: () => agente } });

    for (const proibido of [path.join(dados, 'sessoes.json'), path.join(dados, 'push', 'chaves.json')]) {
      const m = midia.registrar('ana', proibido);
      assert.equal(m.disponivel, false, `${proibido} não pode estar disponível`);
      assert.equal(m.url, null, 'sem url');
      assert.equal(midia.obter(m.id), null, 'nem entra no registro');
    }
    const permitida = midia.registrar('ana', path.join(dados, 'avatares', 'ana.png'));
    assert.equal(permitida.disponivel, true);
    assert.match(permitida.url, /^\/api\/v1\/media\//);
    const daCasa = midia.registrar('ana', path.join(home, 'foto.png'));
    assert.equal(daCasa.disponivel, true);

    // atalho dentro de uma subpasta permitida apontando para um arquivo proibido também é recusado
    fs.symlinkSync(path.join(dados, 'sessoes.json'), path.join(dados, 'avatares', 'esperto.png'));
    const atalho = midia.registrar('ana', path.join(dados, 'avatares', 'esperto.png'));
    assert.equal(atalho.disponivel, false);
  } finally { fs.rmSync(dados, { recursive: true, force: true }); fs.rmSync(home, { recursive: true, force: true }); }
});

test('o link arquivado confere política e instância a cada leitura, sem substituir a mídia recebida', async () => {
  const dir = temp('politica-midia');
  try {
    const home = path.join(dir, 'casa');
    const pasta = path.join(dir, 'runner');
    fs.mkdirSync(home); fs.mkdirSync(pasta);
    const agente = { slug: 'teste', home_host: home, instancia: 'primeira' };
    const midia = criarMidia({ dataDir: dir, log() {}, registro: { obter: () => agente } });
    const arquivo = path.join(home, 'roteiro.pdf');
    fs.writeFileSync(arquivo, 'documento de teste');
    const arquivada = midia.registrar(agente.slug, arquivo, { arquivada: true, sha256: midia.digestDe(agente.slug, arquivo) });
    const recebida = midia.registrar(agente.slug, arquivo);
    assert.notEqual(recebida.id, arquivada.id);
    assert.ok(midia.obter(arquivada.id));
    const cab = { writeHead(status, headers) { this.headers = headers; }, end() {} };
    await midia.servir({ method: 'HEAD', headers: {} }, cab, arquivada.id, 'arquivo', false, agente.slug);
    assert.equal(cab.headers['Cache-Control'], 'private, no-store');
    for (const regra of ['{"versao":1,"sem_enviar_arquivo":true}', '{"versao":1,"sem_enviar_arquivo":"true"}', 'ilegível']) {
      fs.writeFileSync(path.join(pasta, 'restricoes.json'), regra);
      midia.registrar(agente.slug, arquivo);
      assert.equal(midia.obter(arquivada.id), null);
      assert.ok(midia.obter(recebida.id));
      const res = { writeHead(status) { this.status = status; }, end() {} };
      await midia.servir({ method: 'GET' }, res, arquivada.id, 'arquivo', false, agente.slug);
      assert.equal(res.status, 404);
    }
    fs.unlinkSync(path.join(pasta, 'restricoes.json'));
    agente.instancia = 'segunda';
    assert.equal(midia.obter(arquivada.id), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('mídia arquivada: sem digest não há id; com digest só sai o arquivo conferido, e o que mudou dá 410', async () => {
  const dir = temp('digest-midia');
  try {
    const home = path.join(dir, 'casa'); fs.mkdirSync(home);
    const agente = { slug: 'teste', home_host: home, instancia: 'primeira' };
    const logs = [];
    const midia = criarMidia({ dataDir: dir, log: (n, t) => logs.push(t), registro: { obter: () => agente } });
    const arquivo = path.join(home, 'relatorio.pdf');
    fs.writeFileSync(arquivo, 'versao compartilhada');
    assert.equal(midia.registrar(agente.slug, arquivo, { arquivada: true }), null, 'sem digest não registra');
    const sha = midia.digestDe(agente.slug, arquivo);
    assert.match(sha, /^[0-9a-f]{64}$/);
    const arq = midia.registrar(agente.slug, arquivo, { arquivada: true, sha256: sha });
    const pedir = async (headers) => {
      const res = { corpo: Buffer.alloc(0), writeHead(status, h) { this.status = status; this.h = h; }, end(b) { if (b) this.corpo = Buffer.from(b); } };
      await midia.servir({ method: 'GET', headers: headers || {} }, res, arq.id, 'arquivo', false, agente.slug);
      return res;
    };
    const ok = await pedir();
    assert.equal(ok.status, 200); assert.equal(ok.corpo.toString(), 'versao compartilhada');
    const faixa = await pedir({ range: 'bytes=0-5' });
    assert.equal(faixa.status, 206); assert.equal(faixa.corpo.toString(), 'versao');
    fs.writeFileSync(arquivo, 'outro relatorio confidencial');
    const mudou = await pedir();
    assert.equal(mudou.status, 410);
    assert.ok(logs.some(t => /mudou depois de ser compartilhado/.test(t)), 'o log explica a recusa');
    assert.ok(!mudou.corpo.toString().includes('confidencial'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('mídia do agente: a política do dono vale para todo id registrado antes dela; o upload da pessoa continua', () => {
  const dir = temp('politica-agente');
  try {
    const home = path.join(dir, 'casa'); const pasta = path.join(dir, 'runner');
    fs.mkdirSync(home); fs.mkdirSync(pasta);
    const agente = { slug: 'teste', home_host: home, instancia: 'primeira' };
    const midia = criarMidia({ dataDir: dir, log() {}, registro: { obter: () => agente } });
    const doAgente = path.join(home, 'agente.pdf'); const daPessoa = path.join(home, 'pessoa.pdf');
    fs.writeFileSync(doAgente, 'a'); fs.writeFileSync(daPessoa, 'b');
    const a = midia.registrar(agente.slug, doAgente, { doAgente: true });
    const p = midia.registrar(agente.slug, daPessoa);
    assert.ok(midia.obter(a.id)); assert.ok(midia.obter(p.id));
    fs.writeFileSync(path.join(pasta, 'restricoes.json'), '{"versao":1,"sem_enviar_arquivo":true}');
    assert.equal(midia.obter(a.id), null, 'arquivo do agente deixa de sair');
    assert.ok(midia.obter(p.id), 'upload da pessoa continua');
    midia.registrar(agente.slug, doAgente);
    assert.equal(midia.obter(a.id), null, 'registrar de novo não solta a trava');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

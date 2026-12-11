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
    const arquivada = midia.registrar(agente.slug, arquivo, { arquivada: true });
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

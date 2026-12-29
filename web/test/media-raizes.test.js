'use strict';
// A rota de mídia só serve a casa do agente e as subpastas de mídia do dataDir; o resto do dataDir
// (sessões, chaves de push, cofre) nunca sai por ela, mesmo que o agente cite o caminho na conversa.
require('./pasta-temporaria');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { criarMidia } = require('../lib/media');

function temp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), `dgclaw-${p}-`)); }

test('mídia: arquivo do dataDir não é servido, nem as fotos de perfil; a casa do agente continua', async () => {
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

    for (const proibido of [path.join(dados, 'sessoes.json'), path.join(dados, 'push', 'chaves.json'), path.join(dados, 'avatares', 'ana.png')]) {
      const m = midia.registrar('ana', proibido);
      assert.equal(m.disponivel, false, `${proibido} não pode estar disponível`);
      assert.equal(m.url, null, 'sem url');
      assert.equal(midia.obter(m.id), null, 'nem entra no registro');
    }
    const daCasa = midia.registrar('ana', path.join(home, 'foto.png'));
    assert.equal(daCasa.disponivel, true);
    assert.match(daCasa.url, /^\/api\/v1\/media\//);

    // atalho dentro da casa apontando para um arquivo proibido também é recusado
    fs.symlinkSync(path.join(dados, 'sessoes.json'), path.join(home, 'esperto.png'));
    const atalho = midia.registrar('ana', path.join(home, 'esperto.png'));
    assert.equal(atalho.disponivel, false);
  } finally { fs.rmSync(dados, { recursive: true, force: true }); fs.rmSync(home, { recursive: true, force: true }); }
});

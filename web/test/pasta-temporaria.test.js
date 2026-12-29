'use strict';
// Nenhum teste do web pode deixar pasta para trás na pasta temporária do computador.
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { raiz } = require('./pasta-temporaria');

test('todo arquivo que cria pasta temporária carrega pasta-temporaria.js (ou ajuda.js, que já carrega)', () => {
  const faltam = fs.readdirSync(__dirname)
    .filter((f) => f.endsWith('.js') && f !== 'pasta-temporaria.js')
    .filter((f) => {
      const texto = fs.readFileSync(path.join(__dirname, f), 'utf8');
      return /mkdtemp|os\.tmpdir\(/.test(texto) && !/require\('\.\/(pasta-temporaria|ajuda)'\)/.test(texto);
    });
  assert.deepStrictEqual(faltam, [], "acrescente require('./pasta-temporaria') como primeira linha de código");
});

for (const [caso, fim, saida] of [
  ['passa', '', 0],
  ['falha', "throw new Error('falha de propósito');", 1],
  ['sai com process.exit', 'process.exit(3);', 3],
]) {
  test(`a pasta do teste some quando ele ${caso}`, () => {
    const base = fs.mkdtempSync(path.join(raiz, 'base-'));
    const r = spawnSync(process.execPath, ['-e', `
      require(${JSON.stringify(path.join(__dirname, 'pasta-temporaria.js'))});
      const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'x-'));
      fs.writeFileSync(path.join(d, 'a'), 'a');
      console.log(d);
      ${fim}`], { env: { ...process.env, TMPDIR: base }, encoding: 'utf8' });
    assert.strictEqual(r.status, saida, r.stderr);
    assert.ok(r.stdout.startsWith(base + path.sep), 'a pasta criada fica dentro do TMPDIR recebido');
    assert.deepStrictEqual(fs.readdirSync(base), []);
  });
}

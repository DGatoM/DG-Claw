'use strict';
// Nenhum teste do web pode deixar pasta para trás na pasta temporária do computador.
const { raiz } = require('./pasta-temporaria');
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

test('todo teste do web carrega pasta-temporaria.js antes de qualquer outra linha de código', () => {
  const primeira = /^(?:\s|'use strict';|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*(?:const \{ raiz \} = )?require\('\.\/pasta-temporaria'\);/;
  const faltam = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js'))
    .filter((f) => !primeira.test(fs.readFileSync(path.join(__dirname, f), 'utf8')));
  assert.deepStrictEqual(faltam, [], "ponha require('./pasta-temporaria'); como primeira linha de código");
});

test('se a pasta não puder ser apagada, o teste termina reprovado', () => {
  const r = spawnSync(process.execPath, ['-e', `
    require(${JSON.stringify(path.join(__dirname, 'pasta-temporaria.js'))});
    process.env.PATH = '/nao-existe';`], { env: { ...process.env, TMPDIR: raiz }, encoding: 'utf8' });
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /Não consegui apagar/);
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

/** Roda um trecho num Node à parte, com a trava. Os alvos ficam numa pasta que não existe: nem sem a trava algo mudaria. */
function comTrava(codigo) {
  return spawnSync(process.execPath, ['-e', `
    require(${JSON.stringify(path.join(__dirname, 'pasta-temporaria.js'))});
    const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), cp = require('node:child_process');
    ${codigo}`], { env: { ...process.env, TMPDIR: raiz }, encoding: 'utf8' });
}
const FORA = '/etc/dgclaw-nao-existe/x/web.env';
for (const [nome, codigo] of [
  ['writeFileSync', `fs.writeFileSync('${FORA}', 'a')`],
  ['promises.writeFile', `fs.promises.writeFile('${FORA}', 'a').catch(() => {})`],
  ['openSync para escrever', `fs.openSync('${FORA}', 'a')`],
  ['rename para dentro', `fs.renameSync(os.tmpdir() + '/a', '${FORA}')`],
  ['apagar', `fs.rmSync('${FORA}', { force: true })`],
  ['caminho com ..', "fs.writeFileSync('/tmp/../etc/dgclaw-nao-existe/x/web.env', 'a')"],
  ['link para /etc', "const l = path.join(os.tmpdir(), 'l'); fs.symlinkSync('/etc', l); fs.writeFileSync(l + '/dgclaw-nao-existe/x/web.env', 'a')"],
  ['erro engolido pelo código', `try { fs.writeFileSync('${FORA}', 'a'); } catch (_) { /* engole */ }`],
  ['programa Node aberto pelo teste', `const r = cp.spawnSync(process.execPath, ['-e', "require('fs').writeFileSync('${FORA}', 'a')"], { encoding: 'utf8' }); process.stderr.write(r.stderr); process.exit(r.status)`],
]) {
  test(`a trava reprova escrita em /etc: ${nome}`, () => {
    const r = comTrava(codigo);
    assert.strictEqual(r.status, 1, r.stderr);
    assert.match(r.stderr, /tentou escrever/);
  });
}
test('apagar ou renomear um link que aponta para /etc é permitido, e a pasta some no fim', () => {
  const base = fs.mkdtempSync(path.join(raiz, 'link-'));
  const r = spawnSync(process.execPath, ['-e', `
    require(${JSON.stringify(path.join(__dirname, 'pasta-temporaria.js'))});
    const fs = require('node:fs'), l = require('node:os').tmpdir() + '/l';
    fs.symlinkSync('/etc', l); fs.renameSync(l, l + '2'); fs.unlinkSync(l + '2'); fs.symlinkSync('/etc', l);`], { env: { ...process.env, TMPDIR: base }, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(fs.readdirSync(base), []);
});
test('a trava deixa ler do sistema e escrever na pasta temporária', () => {
  const r = comTrava("fs.readFileSync('/etc/passwd'); fs.closeSync(fs.openSync('/etc/passwd', 'r')); const f = path.join(os.tmpdir(), 'a'); fs.writeFileSync(f, 'a'); fs.rmSync(f);");
  assert.strictEqual(r.status, 0, r.stderr);
});
test('subirWeb recusa o web.env da máquina', async () => {
  const { subirWeb } = require('./ajuda');
  for (const v of ['/etc/dgclaw/web.env', '']) await assert.rejects(subirWeb({ env: { DGCLAW_WEB_ENV: v } }), /aponta para a instalação/);
});

'use strict';
// Nenhum teste do web pode deixar pasta para trás na pasta temporária do computador.
const { raiz } = require('./pasta-temporaria');
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

test('todo teste do web carrega pasta-temporaria.js antes de qualquer outra linha de código', () => {
  // Tira do começo espaços, 'use strict' e comentários, um por vez: uma expressão só, com repetição dentro de repetição,
  // fica exponencial num arquivo que comece com muitos comentários.
  const semCabecalho = (t) => {
    for (;;) {
      t = t.trimStart();
      if (t.startsWith("'use strict';")) t = t.slice("'use strict';".length);
      else if (t.startsWith('//')) t = t.includes('\n') ? t.slice(t.indexOf('\n')) : '';
      else if (t.startsWith('/*') && t.includes('*/', 2)) t = t.slice(t.indexOf('*/', 2) + 2);
      else return t;
    }
  };
  const primeira = /^(?:const \{ raiz \} = )?require\('\.\/pasta-temporaria'\);/;
  const faltam = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js'))
    .filter((f) => !primeira.test(semCabecalho(fs.readFileSync(path.join(__dirname, f), 'utf8'))));
  assert.deepStrictEqual(faltam, [], "ponha require('./pasta-temporaria'); como primeira linha de código");
});

test('se a pasta não puder ser apagada, o teste termina reprovado', { skip: process.getuid() === 0 && 'root apaga mesmo sem permissão' }, () => {
  const semEscrita = fs.mkdtempSync(path.join(raiz, 'fixa-'));
  const r = spawnSync(process.execPath, ['-e', `
    require(${JSON.stringify(path.join(__dirname, 'pasta-temporaria.js'))});
    require('node:fs').chmodSync(${JSON.stringify(semEscrita)}, 0o555);`], { env: { ...process.env, TMPDIR: semEscrita }, encoding: 'utf8' });
  fs.chmodSync(semEscrita, 0o755);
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

test('subirWeb usa um web.env da pasta temporária quando o teste não informa outro', async () => {
  const { subirWeb } = require('./ajuda');
  for (const opcoes of [{}, { opcoesServidor: { env: {} } }]) {
    const w = await subirWeb(opcoes);
    try { assert.ok(w.env.DGCLAW_WEB_ENV.startsWith(raiz + path.sep)); } finally { await w.fechar(); }
  }
});
test('a pasta temporária com caminho relativo também some', () => {
  const base = fs.mkdtempSync(path.join(raiz, 'rel-'));
  fs.mkdirSync(path.join(base, 't'));
  const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(__dirname, 'pasta-temporaria.js'))});`], { cwd: base, env: { ...process.env, TMPDIR: 't' }, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(fs.readdirSync(path.join(base, 't')), []);
});
test('a limpeza não usa o rm do PATH', () => {
  const base = fs.mkdtempSync(path.join(raiz, 'rm-'));
  fs.mkdirSync(path.join(base, 't')); fs.mkdirSync(path.join(base, 'bin'));
  fs.writeFileSync(path.join(base, 'bin/rm'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const r = spawnSync(process.execPath, ['-e', `
    require(${JSON.stringify(path.join(__dirname, 'pasta-temporaria.js'))});
    process.env.PATH = ${JSON.stringify(path.join(base, 'bin'))};`], { env: { ...process.env, TMPDIR: path.join(base, 't') }, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(fs.readdirSync(path.join(base, 't')), []);
});
test('a suíte recusa root fora de container, e também num container que tem o DG Claw', () => {
  const modulo = JSON.stringify(path.join(__dirname, 'pasta-temporaria.js'));
  for (const [id, existe] of [['getuid', []], ['geteuid', []], ['getuid', ['/.dockerenv', '/etc/dgclaw']], ['getuid', ['/run/.containerenv', '/var/lib/dgclaw']]]) {
    const r = spawnSync(process.execPath, ['-e', `
      process.${id} = () => 0;
      require('node:fs').existsSync = (p) => ${JSON.stringify(existe)}.includes(p);
      require(${modulo});`], { encoding: 'utf8' });
    assert.strictEqual(r.status, 1, existe.join());
    assert.match(r.stderr, /não rodam como root/);
  }
});
test('como root, a suíte recusa uma pasta de cima em que outro usuário pode trocar entradas', () => {
  const base = fs.mkdtempSync(path.join(raiz, 'aberta-'));
  for (const [modo, uid, recusa] of [[0o777, 0, true], [0o1777, 0, false], [0o755, 0, false], [0o755, 1234, true], [0o1777, 1234, true]]) {
    fs.chmodSync(base, modo);
    const r = spawnSync(process.execPath, ['-e', `
      process.getuid = () => 0;
      const fs = require('node:fs'), real = fs.statSync;
      fs.statSync = (p) => ({ mode: real(p).mode, uid: ${uid} });
      fs.existsSync = (p) => p === '/.dockerenv';
      require(${JSON.stringify(path.join(__dirname, 'pasta-temporaria.js'))});`], { env: { ...process.env, TMPDIR: base }, encoding: 'utf8' });
    assert.strictEqual(/outros usuários podem trocar/.test(r.stderr), recusa, modo.toString(8) + r.stderr);
    assert.strictEqual(r.status, recusa ? 1 : 0);
    assert.deepStrictEqual(fs.readdirSync(base), []);
  }
});
for (const sinal of ['SIGTERM', 'SIGINT']) {
  test(`a pasta some quando o teste é interrompido com ${sinal}`, () => {
    const base = fs.mkdtempSync(path.join(raiz, 'sinal-'));
    const r = spawnSync(process.execPath, ['-e', `
      require(${JSON.stringify(path.join(__dirname, 'pasta-temporaria.js'))});
      setInterval(() => {}, 1000);
      process.kill(process.pid, '${sinal}');`], { env: { ...process.env, TMPDIR: base }, encoding: 'utf8', timeout: 20000 });
    assert.strictEqual(r.signal, sinal, r.stderr);
    assert.deepStrictEqual(fs.readdirSync(base), []);
  });
}

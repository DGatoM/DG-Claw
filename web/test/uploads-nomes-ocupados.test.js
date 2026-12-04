'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { gravaSemSobrescrever } = require('../lib/uploads');

test('grava com sufixo quando o nome já existe e não sobrescreve', () => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'uploads-'));
  try {
    fs.writeFileSync(path.join(pasta, 'a.txt'), 'velho');
    const alvo = gravaSemSobrescrever(pasta, 'a.txt', Buffer.from('novo'));
    assert.equal(path.basename(alvo), 'a-1.txt');
    assert.equal(fs.readFileSync(path.join(pasta, 'a.txt'), 'utf8'), 'velho');
  } finally { fs.rmSync(pasta, { recursive: true, force: true }); }
});

test('com os 1000 nomes ocupados dá erro claro com pasta e nome, não ReferenceError', () => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'uploads-'));
  try {
    fs.writeFileSync(path.join(pasta, 'a.txt'), 'x');
    for (let i = 1; i < 1000; i += 1) fs.writeFileSync(path.join(pasta, `a-${i}.txt`), 'x');
    assert.throws(() => gravaSemSobrescrever(pasta, 'a.txt', Buffer.from('y')), (e) => {
      assert.ok(!(e instanceof ReferenceError));
      assert.match(e.message, /"a\.txt"/);
      assert.ok(e.message.includes(path.basename(pasta)));
      assert.ok(!e.message.includes(os.tmpdir()), "não expõe o caminho completo");
      assert.match(e.message, /1000 nomes/);
      assert.match(e.message, /Limpe a pasta/);
      return true;
    });
  } finally { fs.rmSync(pasta, { recursive: true, force: true }); }
});

'use strict';
require('./pasta-temporaria');
const test = require('node:test');
const assert = require('node:assert/strict');
const { criarFiltroRfb } = require('../lib/tela-rfb');

const quadro = (payload, { op = 2, fin = true, mascara = false, rsv = 0 } = {}) => {
  const p = Buffer.from(payload);
  let cab;
  if (p.length < 126) cab = Buffer.from([(fin ? 0x80 : 0) | rsv | op, p.length | (mascara ? 0x80 : 0)]);
  else { cab = Buffer.alloc(4); cab[0] = (fin ? 0x80 : 0) | rsv | op; cab[1] = 126 | (mascara ? 0x80 : 0); cab.writeUInt16BE(p.length, 2); }
  return Buffer.concat([cab, p]);
};
const V38 = Buffer.from('RFB 003.008\n');
const versao = (t) => Buffer.from(t);

test('aceita 3.8 com [2] e [2,2]', () => {
  for (const lista of [[1, 2], [2, 2, 2]]) {
    const f = criarFiltroRfb();
    const a = f(Buffer.concat([quadro(V38), quadro(lista)]));
    assert.equal(a.fim, 'ok');
    assert.deepEqual(a.liberar, Buffer.concat([quadro(V38), quadro(lista)]));
    const b = f(Buffer.from('mais'));
    assert.equal(b.fim, 'ok');
    assert.equal(b.liberar.toString(), 'mais');
  }
});

test('lista vazia de tipos de login e recusada e nada depois dela sai', () => {
  for (const depois of [quadro([1, 2]), quadro('qualquer coisa'), Buffer.alloc(0)]) {
    const f = criarFiltroRfb();
    const a = f(Buffer.concat([quadro(V38), quadro([0]), depois]));
    assert.ok(a.fim && a.fim !== 'ok', 'recusou');
    assert.equal(a.liberar.length, 0);
    const b = f(quadro([1, 2]));
    assert.ok(b.fim && b.fim !== 'ok');
    assert.equal(b.liberar.length, 0);
  }
});

test('recusa versao diferente de 3.8', () => {
  for (const v of ['RFB 003.003\n', 'RFB 003.007\n', 'RFB 003.889\n', 'RFB 004.001\n']) {
    const r = criarFiltroRfb()(Buffer.concat([quadro(versao(v)), quadro([1, 2])]));
    assert.match(r.fim, /versao do protocolo/, v);
    assert.equal(r.liberar.length, 0);
  }
});

test('recusa tipos de login diferentes de 2', () => {
  for (const lista of [[1, 1], [2, 2, 19], [1, 19]]) {
    const r = criarFiltroRfb()(Buffer.concat([quadro(V38), quadro(lista)]));
    assert.match(r.fim, /tipo de login/);
    assert.equal(r.liberar.length, 0, 'nem a versao sai na mesma chamada, o quadro da lista nao sai');
  }
});

test('recusa texto, mascara, RSV e quadro grande', () => {
  assert.match(criarFiltroRfb()(quadro(V38, { op: 1 })).fim, /binario/);
  assert.match(criarFiltroRfb()(quadro(V38, { op: 3 })).fim, /binario/);
  assert.match(criarFiltroRfb()(quadro(V38, { mascara: true })).fim, /mascara/);
  assert.match(criarFiltroRfb()(quadro(V38, { rsv: 0x40 })).fim, /reservados/);
  const grande = Buffer.from([0x82, 127, 0, 0, 0, 0, 0, 0x10, 0, 0]); // 1 MB declarado
  assert.match(criarFiltroRfb()(grande).fim, /grande demais/);
  const f = criarFiltroRfb();
  let fim = null;
  for (let i = 0; i < 100 && !fim; i++) fim = f(quadro(Buffer.alloc(100, 7))).fim;
  assert.ok(fim, 'passou de 4096 bytes sem decidir');
});

test('versao sai antes da lista; versao e lista em quadros separados', () => {
  const f = criarFiltroRfb();
  const a = f(quadro(V38));
  assert.equal(a.fim, null);
  assert.deepEqual(a.liberar, quadro(V38));
  const b = f(quadro([1, 2]));
  assert.equal(b.fim, 'ok');
  assert.deepEqual(b.liberar, quadro([1, 2]));
});

test('lista partida em dois quadros so sai depois de validar', () => {
  const f = criarFiltroRfb();
  f(quadro(V38));
  const a = f(quadro([2, 2]));
  assert.equal(a.fim, null);
  assert.equal(a.liberar.length, 0);
  const b = f(quadro([2]));
  assert.equal(b.fim, 'ok');
  assert.deepEqual(b.liberar, Buffer.concat([quadro([2, 2]), quadro([2])]));
  const g = criarFiltroRfb();
  g(quadro(V38)); g(quadro([2, 2]));
  assert.match(g(quadro([19])).fim, /tipo de login/);
});

test('quadro com versao e lista juntos so sai depois de validar', () => {
  const junto = quadro(Buffer.concat([V38, Buffer.from([2, 2, 2])]));
  const f = criarFiltroRfb();
  const a = f(junto.subarray(0, 10));
  assert.equal(a.fim, null); assert.equal(a.liberar.length, 0);
  const b = f(junto.subarray(10, 16));
  assert.equal(b.fim, null); assert.equal(b.liberar.length, 0, 'lista ainda incompleta');
  const c = f(junto.subarray(16));
  assert.equal(c.fim, 'ok');
  assert.deepEqual(c.liberar, junto);
});

test('pedacos de TCP cortando o cabecalho do quadro', () => {
  const tudo = Buffer.concat([quadro(V38), quadro([1, 2])]);
  const f = criarFiltroRfb();
  const saida = []; let fim = null;
  for (const byte of tudo) { const r = f(Buffer.from([byte])); saida.push(r.liberar); fim = r.fim; }
  assert.equal(fim, 'ok');
  assert.deepEqual(Buffer.concat(saida), tudo);
});

test('ping antes da versao sai; ping fragmentado ou grande e recusado', () => {
  const f = criarFiltroRfb();
  const a = f(quadro('x', { op: 9 }));
  assert.equal(a.fim, null);
  assert.deepEqual(a.liberar, quadro('x', { op: 9 }));
  assert.match(criarFiltroRfb()(quadro('x', { op: 9, fin: false })).fim, /controle/);
  assert.match(criarFiltroRfb()(Buffer.from([0x89, 126, 0, 200])).fim, /controle/);
});

test('depois da recusa nada mais sai', () => {
  const f = criarFiltroRfb();
  f(quadro(versao('RFB 003.003\n')));
  const r = f(quadro([1]));
  assert.equal(r.liberar.length, 0);
  assert.ok(r.fim && r.fim !== 'ok');
});

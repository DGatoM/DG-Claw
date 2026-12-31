'use strict';
require('./pasta-temporaria');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { subirWeb, pastaTemp } = require('./ajuda');

const UIDS = [process.getuid()]; // o arquivo do teste é do usuário que roda o teste; em produção só o uid 0 vale
const IMP = Array.from({ length: 32 }, (_, i) => (i * 7 % 256).toString(16).toUpperCase().padStart(2, '0')).join(':');
const REL = 'delegate_permission/common.handle_all_urls';
const entrada = (extra) => ({ relation: [REL], target: Object.assign({ namespace: 'android_app', package_name: 'br.com.exemplo.claw.twa', sha256_cert_fingerprints: [IMP] }, extra) });

async function subir(conteudo) {
  const dir = pastaTemp('assetlinks');
  const arquivo = path.join(dir, 'assetlinks.json');
  if (conteudo !== undefined) fs.writeFileSync(arquivo, typeof conteudo === 'string' ? conteudo : JSON.stringify(conteudo), { mode: 0o644 });
  const t = await subirWeb({ opcoesServidor: { assetlinksArquivo: arquivo, assetlinksUidsAceitos: UIDS } });
  return t;
}
const errosDe = (t) => t.log.linhas.filter((l) => l.startsWith('[erro]') && l.includes('assetlinks'));
function pedir(t, metodo) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: t.porta, method: metodo, path: '/.well-known/assetlinks.json' }, (res) => {
      const partes = [];
      res.on('data', (c) => partes.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, texto: Buffer.concat(partes).toString('utf8') }));
    });
    req.on('error', reject); req.end();
  });
}

test('assetlinks: sem arquivo responde 404 e não registra erro', async () => {
  const t = await subir();
  try {
    const r = await pedir(t, 'GET');
    assert.equal(r.status, 404);
    assert.equal(errosDe(t).length, 0);
  } finally { await t.fechar(); }
});

test('assetlinks: arquivo válido responde 200 com o JSON normalizado, sem cookie de sessão', async () => {
  const t = await subir([entrada()]);
  try {
    const r = await pedir(t, 'GET');
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(r.headers['cache-control'], 'no-cache');
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['set-cookie'], undefined);
    assert.deepEqual(JSON.parse(r.texto), [entrada()]);
    assert.equal(Number(r.headers['content-length']), Buffer.byteLength(r.texto));
  } finally { await t.fechar(); }
});

test('assetlinks: HEAD responde 200 sem corpo e com o Content-Length', async () => {
  const t = await subir([entrada()]);
  try {
    const r = await pedir(t, 'HEAD');
    assert.equal(r.status, 200);
    assert.equal(r.texto, '');
    assert.ok(Number(r.headers['content-length']) > 0);
  } finally { await t.fechar(); }
});

test('assetlinks: campo extra malicioso vira 404 com erro em português, sem despejar o conteúdo', async () => {
  const t = await subir([entrada({ x: '<script>alert(1)</script>' })]);
  try {
    const r = await pedir(t, 'GET');
    assert.equal(r.status, 404);
    const erros = errosDe(t);
    assert.equal(erros.length, 1);
    assert.match(erros[0], /APP-ANDROID\.md/);
    assert.doesNotMatch(erros[0], /alert/);
  } finally { await t.fechar(); }
});

test('assetlinks: campo extra na entrada, relation diferente e namespace diferente são recusados', async () => {
  for (const lista of [
    [Object.assign(entrada(), { extra: 1 })],
    [{ relation: ['delegate_permission/common.get_login_creds'], target: entrada().target }],
    [{ relation: [REL, REL], target: entrada().target }],
    [entrada({ namespace: 'web' })],
    [entrada({ package_name: 'semponto' })],
    [entrada({ package_name: 'a.' + 'b'.repeat(150) })],
    [],
    Array.from({ length: 11 }, () => entrada()),
    { relation: [REL] },
  ]) {
    const t = await subir(lista);
    try {
      assert.equal((await pedir(t, 'GET')).status, 404, JSON.stringify(lista).slice(0, 80));
      assert.equal(errosDe(t).length, 1);
    } finally { await t.fechar(); }
  }
});

test('assetlinks: impressão minúscula, curta ou em excesso é recusada', async () => {
  for (const f of [[IMP.toLowerCase()], ['AA:BB'], [], Array.from({ length: 6 }, () => IMP), [IMP, 'zz'], [123]]) {
    const t = await subir([entrada({ sha256_cert_fingerprints: f })]);
    try { assert.equal((await pedir(t, 'GET')).status, 404); } finally { await t.fechar(); }
  }
});

test('assetlinks: JSON quebrado e arquivo maior que 64 KB são recusados', async () => {
  for (const conteudo of ['{nao e json', JSON.stringify([entrada({ sha256_cert_fingerprints: [IMP] })]) + ' '.repeat(65 * 1024)]) {
    const t = await subir(conteudo);
    try {
      assert.equal((await pedir(t, 'GET')).status, 404);
      assert.equal(errosDe(t).length, 1);
    } finally { await t.fechar(); }
  }
});

async function subirCom(preparar) {
  const dir = pastaTemp('assetlinks');
  const arquivo = path.join(dir, 'assetlinks.json');
  preparar(dir, arquivo);
  return subirWeb({ opcoesServidor: { assetlinksArquivo: arquivo, assetlinksUidsAceitos: UIDS } });
}

test('assetlinks: link simbólico para um arquivo válido é recusado (o painel não segue link)', async () => {
  const t = await subirCom((dir, arquivo) => {
    const alvo = path.join(dir, 'outro.json');
    fs.writeFileSync(alvo, JSON.stringify([entrada()]), { mode: 0o644 });
    fs.symlinkSync(alvo, arquivo);
  });
  try {
    assert.equal((await pedir(t, 'GET')).status, 404);
    assert.equal(errosDe(t).length, 1);
  } finally { await t.fechar(); }
});

test('assetlinks: FIFO no lugar do arquivo responde 404 na hora, sem travar o painel', async () => {
  const { execFileSync } = require('node:child_process');
  const t = await subirCom((_dir, arquivo) => { execFileSync('mkfifo', [arquivo]); });
  try {
    const r = await pedir(t, 'GET');
    assert.equal(r.status, 404);
    assert.equal(errosDe(t).length, 1);
  } finally { await t.fechar(); }
});

test('assetlinks: arquivo válido com escrita para grupo ou outros é recusado', async () => {
  const t = await subirCom((_dir, arquivo) => { fs.writeFileSync(arquivo, JSON.stringify([entrada()])); fs.chmodSync(arquivo, 0o666); });
  try {
    assert.equal((await pedir(t, 'GET')).status, 404);
    const erros = errosDe(t);
    assert.equal(erros.length, 1);
    assert.match(erros[0], /Não conserte a permissão/);
  } finally { await t.fechar(); }
});

test('assetlinks: o mesmo erro repetido entra no log uma vez só', async () => {
  const t = await subir('{nao e json');
  try {
    for (let i = 0; i < 5; i++) assert.equal((await pedir(t, 'GET')).status, 404);
    assert.equal(errosDe(t).length, 1);
  } finally { await t.fechar(); }
});

test('assetlinks: arquivo de dono diferente do root é recusado em produção (uid 0 obrigatório)', async () => {
  const dir = pastaTemp('assetlinks');
  const arquivo = path.join(dir, 'assetlinks.json');
  fs.writeFileSync(arquivo, JSON.stringify([entrada()]), { mode: 0o644 });
  const { lerAssetlinks } = require('../lib/assetlinks');
  assert.ok(lerAssetlinks(arquivo, { uidsAceitos: [process.getuid()] }).corpo, 'com o dono na lista aceita');
  const r = lerAssetlinks(arquivo, { uidsAceitos: [process.getuid() + 12345] });
  assert.equal(r.corpo, undefined);
  assert.match(r.erro, /uid 0/);
  // Sem a opção, o padrão é só o uid 0: um processo comum cria arquivo que não é do root e é recusado.
  if (process.getuid() !== 0) assert.match(lerAssetlinks(arquivo).erro, /uid 0/);
  else assert.ok(lerAssetlinks(arquivo).corpo);
});

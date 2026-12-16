'use strict';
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

async function subir(conteudo, extra) {
  const dir = pastaTemp('assetlinks');
  const arquivo = path.join(dir, 'assetlinks.json');
  if (conteudo !== undefined) fs.writeFileSync(arquivo, typeof conteudo === 'string' ? conteudo : JSON.stringify(conteudo), { mode: 0o644 });
  const t = await subirWeb({ opcoesServidor: { assetlinksArquivo: arquivo, assetlinksUidsAceitos: UIDS, appOficial: false } });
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
  return subirWeb({ opcoesServidor: { assetlinksArquivo: arquivo, assetlinksUidsAceitos: UIDS, appOficial: false } });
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

// ---- App oficial (um app só para todas as instâncias) ----
const { APP_OFICIAL_PACOTE, APP_OFICIAL_IMPRESSOES, APP_OFICIAL_IMPRESSOES_TESTE, entradaOficial } = require('../lib/assetlinks');

async function subirOficial(conteudo, opcoes) {
  const dir = pastaTemp('assetlinks-oficial');
  const arquivo = path.join(dir, 'assetlinks.json');
  if (conteudo !== undefined) fs.writeFileSync(arquivo, typeof conteudo === 'string' ? conteudo : JSON.stringify(conteudo), { mode: 0o644 });
  return subirWeb({ opcoesServidor: Object.assign({ assetlinksArquivo: arquivo, assetlinksUidsAceitos: UIDS, appOficialTeste: true }, opcoes) });
}
function pedirCaminho(t, metodo, caminho) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: t.porta, method: metodo, path: caminho }, (res) => {
      const partes = [];
      res.on('data', (c) => partes.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, texto: Buffer.concat(partes).toString('utf8') }));
    });
    req.on('error', reject); req.end();
  });
}

test('app oficial: a entrada fixa tem o pacote ai.cpdf.dgclaw e impressões SHA-256 no formato certo', () => {
  assert.equal(APP_OFICIAL_PACOTE, 'ai.cpdf.dgclaw');
  assert.ok(APP_OFICIAL_IMPRESSOES_TESTE.length >= 1);
  for (const f of APP_OFICIAL_IMPRESSOES.concat(APP_OFICIAL_IMPRESSOES_TESTE)) assert.match(f, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  assert.deepEqual(require('../lib/assetlinks').normalizar([entradaOficial(true)]), [entradaOficial(true)]);
});

test('app oficial: sem arquivo local, o assetlinks publica só a entrada oficial e não registra erro', async () => {
  const t = await subirOficial();
  try {
    const r = await pedirCaminho(t, 'GET', '/.well-known/assetlinks.json');
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.texto), [entradaOficial(true)]);
    assert.equal(errosDe(t).length, 0);
  } finally { await t.fechar(); }
});

test('app oficial: soma a entrada oficial às do arquivo local, sem repetir idêntica', async () => {
  const t = await subirOficial([entrada(), entradaOficial(true)]);
  try {
    const r = await pedirCaminho(t, 'GET', '/.well-known/assetlinks.json');
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.texto), [entradaOficial(true), entrada()]);
  } finally { await t.fechar(); }
});

test('app oficial: arquivo local recusado não derruba o selo oficial e o erro é registrado uma vez', async () => {
  const t = await subirOficial([entrada({ x: 1 })]);
  try {
    for (let i = 0; i < 3; i++) {
      const r = await pedirCaminho(t, 'GET', '/.well-known/assetlinks.json');
      assert.equal(r.status, 200);
      assert.deepEqual(JSON.parse(r.texto), [entradaOficial(true)]);
    }
    assert.equal(errosDe(t).length, 1);
  } finally { await t.fechar(); }
});

test('app oficial: DGCLAW_APP_OFICIAL=nao desliga o selo oficial e a identificação, e o arquivo local continua valendo', async () => {
  const t = await subirOficial([entrada()], { appOficial: undefined, env: { DGCLAW_APP_OFICIAL: 'nao' } });
  try {
    const a = await pedirCaminho(t, 'GET', '/.well-known/assetlinks.json');
    assert.equal(a.status, 200);
    assert.deepEqual(JSON.parse(a.texto), [entrada()]);
    assert.equal((await pedirCaminho(t, 'GET', '/.well-known/dgclaw.json')).status, 404);
  } finally { await t.fechar(); }
  const sem = await subirOficial(undefined, { appOficial: false });
  try {
    assert.equal((await pedirCaminho(sem, 'GET', '/.well-known/assetlinks.json')).status, 404);
  } finally { await sem.fechar(); }
});

test('app oficial: /.well-known/dgclaw.json é público e só diz que aqui tem um DG Claw', async () => {
  const t = await subirOficial();
  try {
    for (const metodo of ['GET', 'HEAD']) {
      const r = await pedirCaminho(t, metodo, '/.well-known/dgclaw.json');
      assert.equal(r.status, 200);
      assert.equal(r.headers['content-type'], 'application/json; charset=utf-8');
      assert.equal(r.headers['cache-control'], 'no-store');
      assert.equal(r.headers['set-cookie'], undefined);
      if (metodo === 'GET') assert.deepEqual(JSON.parse(r.texto), { produto: 'dgclaw', identificacao: 1 });
    }
    assert.equal((await pedirCaminho(t, 'POST', '/.well-known/dgclaw.json')).status === 200, false);
  } finally { await t.fechar(); }
});

test('app oficial: por padrão a impressão da chave de teste NÃO é publicada', async () => {
  for (const f of APP_OFICIAL_IMPRESSOES_TESTE) assert.equal(APP_OFICIAL_IMPRESSOES.includes(f), false, 'a chave de teste não pode estar na lista oficial');
  const padrao = entradaOficial(false);
  if (padrao) assert.ok(padrao.target.sha256_cert_fingerprints.every((f) => !APP_OFICIAL_IMPRESSOES_TESTE.includes(f)));
  const t = await subirOficial(undefined, { appOficialTeste: undefined });
  try {
    const r = await pedirCaminho(t, 'GET', '/.well-known/assetlinks.json');
    if (padrao) assert.equal(JSON.parse(r.texto)[0].target.sha256_cert_fingerprints.some((f) => APP_OFICIAL_IMPRESSOES_TESTE.includes(f)), false);
    else assert.equal(r.status, 404);
    // a identificação pública continua respondendo, com ou sem impressão a publicar
    assert.equal((await pedirCaminho(t, 'GET', '/.well-known/dgclaw.json')).status, 200);
  } finally { await t.fechar(); }
});

test('app oficial: DGCLAW_APP_OFICIAL_TESTE=sim no web.env publica também a chave de teste', async () => {
  const t = await subirOficial(undefined, { appOficialTeste: undefined, env: { DGCLAW_APP_OFICIAL_TESTE: 'sim' } });
  try {
    const r = await pedirCaminho(t, 'GET', '/.well-known/assetlinks.json');
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.texto), [entradaOficial(true)]);
  } finally { await t.fechar(); }
});

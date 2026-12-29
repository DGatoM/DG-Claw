'use strict';
require('./pasta-temporaria');
// Escritas do Web em pasta usada pelo agente: a pasta que muda no meio da operação não leva a escrita para outro lugar.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { gravaArquivoSeguro, ErroGravacao } = require('../lib/grava-seguro');
const { criarCaixaAgente } = require('../lib/caixa-agente');

const souRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const UID = souRoot ? 65534 : process.getuid();
const GID = souRoot ? 65534 : process.getgid();
const dar = (p) => { if (souRoot) fs.chownSync(p, UID, GID); };
const temp = (p) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `${p}-`))); fs.chmodSync(d, 0o755); return d; };
const limpa = (...ds) => { for (const d of ds) fs.rmSync(d, { recursive: true, force: true }); };
/** Descritores deste processo que apontam para dentro das pastas do teste. */
const abertos = (...bases) => fs.readdirSync('/proc/self/fd').map((n) => { try { return fs.readlinkSync(`/proc/self/fd/${n}`); } catch (_) { return ''; } })
  .filter((alvo) => bases.some((b) => alvo === b || alvo.startsWith(`${b}/`))).sort();
const pasta = (...partes) => { const p = path.join(...partes); fs.mkdirSync(p); dar(p); return p; };

/** Antes da primeira chamada de fs[nome] que casar com `quando`, a pasta `p` vira um link para `alvo`. */
function trocaAntesDe(t, nome, quando, p, alvo) {
  const original = fs[nome];
  let trocou = false;
  t.mock.method(fs, nome, (caminho, ...resto) => {
    if (!trocou && quando(String(caminho))) {
      trocou = true;
      fs.renameSync(p, `${p}.antiga`);
      fs.symlinkSync(alvo, p);
    }
    return original(caminho, ...resto);
  });
  return () => trocou;
}

test('gravação: pasta que vira link na hora de criar o temporário não leva o arquivo para fora', (t) => {
  const casa = temp('grava-casa'); const fora = temp('grava-fora');
  try {
    const sub = pasta(casa, 'sub');
    const trocou = trocaAntesDe(t, 'openSync', (c) => c.endsWith('.tmp'), sub, fora);
    gravaArquivoSeguro(path.join(sub, 'x.env'), 'A=1\n', { raiz: casa, uid: UID, gid: GID });
    assert.ok(trocou());
    assert.deepEqual(fs.readdirSync(fora), [], 'nada foi criado fora');
    assert.equal(fs.readFileSync(path.join(`${sub}.antiga`, 'x.env'), 'utf8'), 'A=1\n');
    assert.deepEqual(abertos(casa, fora), []);
  } finally { limpa(casa, fora); }
});

test('gravação: pasta que vira link na hora de criar a subpasta não cria nada fora', (t) => {
  const casa = temp('grava-casa'); const fora = temp('grava-fora');
  try {
    const sub = pasta(casa, 'sub');
    const trocou = trocaAntesDe(t, 'mkdirSync', (c) => c.endsWith('/nova'), sub, fora);
    const opc = { raiz: casa, uid: UID, gid: GID, pasta: { modo: 0o700, uid: UID, gid: GID, recursiva: true } };
    gravaArquivoSeguro(path.join(sub, 'nova', 'x.env'), 'A=1\n', opc);
    assert.ok(trocou());
    assert.deepEqual(fs.readdirSync(fora), []);
  } finally { limpa(casa, fora); }
});

test('gravação: descritores são fechados também quando recusa', () => {
  const casa = temp('grava-casa'); const fora = temp('grava-fora');
  try {
    pasta(casa, 'a');
    fs.symlinkSync(fora, path.join(casa, 'a', 'link'));
    fs.writeFileSync(path.join(casa, 'a', 'arq'), 'x');
    const recusa = (rel, code, opc) => assert.throws(() => gravaArquivoSeguro(path.join(casa, rel), 'x', { raiz: casa, ...opc }), (e) => e instanceof ErroGravacao && e.code === code, `${rel} ${code}`);
    recusa('a/link/x', 'ATALHO', { uid: UID, gid: GID });
    recusa('a/arq/x', 'FALHA_ESCRITA');
    recusa('a/nao/x', 'PASTA_AUSENTE');
    recusa('a/nao/x', 'PASTA_AUSENTE', { uid: UID, gid: GID });
    recusa('a/nao/mais/x', 'PASTA_AUSENTE', { pasta: { modo: 0o700, uid: UID, gid: GID } });
    recusa('a/arq', 'JA_EXISTE', { exclusivo: true, uid: UID, gid: GID });
    recusa('a', 'NAO_E_ARQUIVO');
    assert.deepEqual(abertos(casa, fora), []);
  } finally { limpa(casa, fora); }
});

test('gravação: com outro processo trocando a pasta por link em laço, nada é criado nem alterado fora', async () => {
  const casa = temp('laco-casa'); const fora = temp('laco-fora');
  const sub = pasta(casa, 'sub');
  const parar = path.join(casa, 'parar'); const contagem = path.join(casa, 'trocas');
  fs.chmodSync(fora, 0o711);
  const filho = spawn(process.execPath, ['-e', `
    const fs = require('node:fs');
    const [p, fora, parar, contagem] = process.argv.slice(1);
    let n = 0;
    while (!fs.existsSync(parar)) {
      fs.renameSync(p, p + '.real'); fs.symlinkSync(fora, p);
      for (let i = 0; i < 20; i++) fs.lstatSync(p);
      fs.unlinkSync(p); fs.renameSync(p + '.real', p);
      for (let i = 0; i < 20; i++) fs.lstatSync(p);
      if (++n % 50 === 0) fs.writeFileSync(contagem, String(n));
    }
    fs.writeFileSync(contagem, String(n));
  `, sub, fora, parar, contagem], { stdio: 'inherit' });
  try {
    const fim = new Promise((r) => filho.on('close', r));
    for (const prazo = Date.now() + 30000; !fs.existsSync(contagem);) {
      assert.ok(filho.exitCode === null && Date.now() < prazo, 'o processo que troca a pasta não começou');
      await new Promise((r) => setTimeout(r, 10));
    }
    let certas = 0;
    const opc = { raiz: casa, uid: UID, gid: GID };
    const comPasta = { ...opc, pasta: { modo: 0o700, uid: UID, gid: GID } };
    for (let i = 0; i < 3000; i += 1) {
      try { gravaArquivoSeguro(path.join(sub, `g${i}`), 'x', opc); certas += 1; } catch (e) { assert.ok(e instanceof ErroGravacao, e.stack); }
      try { gravaArquivoSeguro(path.join(sub, `p${i}`, 'x'), 'x', comPasta); } catch (e) { assert.ok(e instanceof ErroGravacao, e.stack); }
    }
    assert.deepEqual(abertos(casa, fora), []);
    fs.writeFileSync(parar, '');
    assert.equal(await fim, 0);
    assert.ok(Number(fs.readFileSync(contagem, 'utf8')) > 0, 'a pasta foi trocada durante o laço');
    assert.ok(certas > 0, 'ao menos uma gravação deu certo');
    assert.deepEqual(fs.readdirSync(fora), []);
    assert.equal(fs.statSync(fora).mode & 0o777, 0o711);
  } finally { filho.kill(); limpa(casa, fora); }
});

// ── caixa do agente ──

async function cenarioCaixa() {
  const casa = temp('caixa-casa'); dar(casa);
  const entrada = pasta(pasta(pasta(casa, '.dgclaw'), 'caixa'), 'entrada');
  const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const agente = { slug: 'ana', tipo: 'agente', home_host: casa };
  const registro = { estado: () => ({ ok: true, agentes: [agente] }), obter: () => agente };
  const linhas = [];
  const caixa = criarCaixaAgente({ config: {}, registro, log: (n, m) => linhas.push(`[${n}] ${m}`), porta: () => srv.address().port });
  caixa.permitir('/api/v1/ok');
  const id = 'pedido-000001';
  const arq = path.join(entrada, `${id}.json`);
  fs.writeFileSync(arq, JSON.stringify({ v: 1, id, metodo: 'GET', rota: '/api/v1/ok' })); dar(arq);
  return { casa, entrada, agente, caixa, id, arq, linhas, fim: async () => { caixa.parar(); await new Promise((r) => srv.close(r)); limpa(casa); } };
}

test('caixa: entrada que vira link na hora de apagar o pedido não apaga arquivo de fora', async (t) => {
  const s = await cenarioCaixa(); const fora = temp('caixa-fora');
  try {
    const alheio = path.join(fora, `${s.id}.json`);
    fs.writeFileSync(alheio, 'de fora');
    const trocou = trocaAntesDe(t, 'unlinkSync', (c) => c.endsWith(`${s.id}.json`), s.entrada, fora);
    await s.caixa.volta();
    assert.ok(trocou());
    assert.equal(fs.readFileSync(alheio, 'utf8'), 'de fora');
    assert.ok(!fs.existsSync(path.join(`${s.entrada}.antiga`, `${s.id}.json`)), 'apagou o pedido que leu');
  } finally { await s.fim(); limpa(fora); }
});

test('caixa: atender um pedido não deixa descritor aberto', async () => {
  const s = await cenarioCaixa();
  try {
    await s.caixa.volta();
    await new Promise((r) => setTimeout(r, 50));
    for (let i = 0; i < 5; i += 1) await s.caixa.volta();
    assert.deepEqual(abertos(s.casa), []);
  } finally { await s.fim(); }
});

test('gravaNaCasa: pasta que vira link na hora de criar a subpasta não cria nada fora', async (t) => {
  const s = await cenarioCaixa(); const fora = temp('caixa-fora');
  try {
    const trocou = trocaAntesDe(t, 'mkdirSync', (c) => c.endsWith('/retratos'), path.join(s.casa, '.dgclaw'), fora);
    s.caixa.gravaNaCasa(s.agente, 'retratos/foco.json', { v: 1 });
    assert.ok(trocou());
    assert.deepEqual(fs.readdirSync(fora), []);
  } finally { await s.fim(); limpa(fora); }
});

test('gravaNaCasa: pasta que vira link na hora de criar o temporário não grava fora', async (t) => {
  const s = await cenarioCaixa(); const fora = temp('caixa-fora');
  try {
    s.caixa.gravaNaCasa(s.agente, 'retratos/foco.json', { v: 1 });
    const trocou = trocaAntesDe(t, 'openSync', (c) => c.endsWith('.tmp'), path.join(s.casa, '.dgclaw', 'retratos'), fora);
    s.caixa.gravaNaCasa(s.agente, 'retratos/foco.json', { v: 2 });
    assert.ok(trocou());
    assert.deepEqual(fs.readdirSync(fora), []);
  } finally { await s.fim(); limpa(fora); }
});

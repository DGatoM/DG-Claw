'use strict';
/* `conta` (GET /api/v1/eu) e `instancia` (GET /api/v1/agents): hashes que a tela só compara, para não descobrir um áudio
   depois que a conta ou o agente do endereço mudou. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { subirWeb, cliente, pastaTemp, entregaAoAgente } = require('./ajuda');
const { cenario, colaboradorAtivo } = require('./colab-ajuda');

const HASH = /^[0-9a-f]{64}$/;

async function eu(c) {
  const r = await c.get('/api/v1/eu');
  assert.equal(r.status, 200, r.texto);
  return r;
}
async function agente(c, slug) {
  const r = await c.get('/api/v1/agents/' + slug);
  assert.equal(r.status, 200, r.texto);
  return r.json.agente;
}
async function entra(porta, usuario, senha) {
  const c = cliente(porta);
  const r = await c.post('/login', { json: { usuario, senha } });
  assert.equal(r.status, 200, r.texto);
  return c;
}
/* Troca os campos de um agente no agentes.json (o registro relê quando mtime ou tamanho mudam). */
let passo = 0;
function muda(s, slug, campos) {
  const j = JSON.parse(fs.readFileSync(s.t.agentesPath, 'utf8'));
  Object.assign(j.agentes.find((a) => a.slug === slug), campos);
  fs.writeFileSync(s.t.agentesPath, JSON.stringify(j));
  const quando = new Date(Date.now() + (++passo) * 2000);
  fs.utimesSync(s.t.agentesPath, quando, quando);
}
const semBruto = (texto, brutos) => { for (const b of brutos) assert.equal(texto.includes(String(b)), false, 'a resposta traz o valor bruto: ' + b); };

test('conta: estável entre pedidos, sessões e reinício do servidor; dono e colaborador são diferentes', async () => {
  const s = await cenario();
  let outro = null;
  try {
    const col = await colaboradorAtivo(s);
    const dono = (await eu(s.dono)).json.conta;
    const dela = (await eu(col.c)).json.conta;
    assert.match(dono, HASH);
    assert.match(dela, HASH);
    assert.notEqual(dono, dela);
    assert.equal((await eu(s.dono)).json.conta, dono);
    assert.equal((await eu(await entra(s.t.porta, 'dono', s.t.senha))).json.conta, dono);
    assert.equal((await eu(await entra(s.t.porta, col.email, col.nova))).json.conta, dela);

    await s.t.fechar();
    outro = await subirWeb({
      env: { DGCLAW_PANEL_PASSWORD_HASH: s.t.env.DGCLAW_PANEL_PASSWORD_HASH },
      opcoesServidor: { dataDir: s.t.dados, agentesPath: s.t.agentesPath, agora: () => s.relogio.t },
    });
    assert.equal((await eu(await entra(outro.porta, 'dono', s.t.senha))).json.conta, dono);
    assert.equal((await eu(await entra(outro.porta, col.email, col.nova))).json.conta, dela);
  } finally {
    if (outro) await outro.fechar();
    await s.fechar().catch((e) => { if (e.code !== 'ERR_SERVER_NOT_RUNNING') throw e; });
  }
});

test('conta: revogar e convidar de novo o mesmo e-mail no mesmo agente dá outra conta, e a resposta não traz o id do convite', async () => {
  const s = await cenario();
  try {
    const antes = await colaboradorAtivo(s);
    const r1 = await eu(antes.c);
    semBruto(r1.texto, [antes.id, `colaborador:${antes.id}`]);
    const del = await s.dono.pedir('DELETE', '/api/v1/colaboradores/' + antes.id);
    assert.equal(del.status, 200, del.texto);
    const depois = await colaboradorAtivo(s);
    assert.notEqual(depois.id, antes.id);
    const r2 = await eu(depois.c);
    assert.match(r2.json.conta, HASH);
    assert.notEqual(r2.json.conta, r1.json.conta);
    semBruto(r2.texto, [depois.id]);
  } finally { await s.fechar(); }
});

test('instancia: muda quando o agente é recriado com o mesmo slug (campo instancia do agentes.json), sem expor o valor', async () => {
  const s = await cenario();
  try {
    muda(s, 'ana', { instancia: 'bruto-primeira-criacao' });
    const um = await agente(s.dono, 'ana');
    assert.match(um.instancia, HASH);
    assert.equal((await agente(s.dono, 'ana')).instancia, um.instancia);
    muda(s, 'ana', { instancia: 'bruto-segunda' });
    const dois = await agente(s.dono, 'ana');
    assert.match(dois.instancia, HASH);
    assert.notEqual(dois.instancia, um.instancia);
    for (const url of ['/api/v1/agents', '/api/v1/agents/ana']) {
      const r = await s.dono.get(url);
      semBruto(r.texto, ['bruto-segunda', 'i:bruto', s.homeAna]);
    }
    const lista = (await s.dono.get('/api/v1/agents')).json.agentes;
    assert.equal(lista.find((a) => a.id === 'ana').instancia, dois.instancia);
  } finally { await s.fechar(); }
});

test('instancia: agente antigo (sem o campo) muda quando a casa é outra (outro inode), sem expor uid:inode nem o caminho', async () => {
  const s = await cenario();
  try {
    const um = await agente(s.dono, 'ana');
    assert.match(um.instancia, HASH);
    const velha = fs.statSync(s.homeAna);
    // a casa antiga continua existindo (como em aposentados/), então a nova não reaproveita o inode
    fs.renameSync(s.homeAna, s.homeAna + '-aposentada');
    fs.mkdirSync(s.homeAna);
    entregaAoAgente(s.homeAna);
    const nova = fs.statSync(s.homeAna);
    assert.notEqual(nova.ino, velha.ino);
    const dois = await agente(s.dono, 'ana');
    assert.match(dois.instancia, HASH);
    assert.notEqual(dois.instancia, um.instancia);
    for (const url of ['/api/v1/agents', '/api/v1/agents/ana']) {
      semBruto((await s.dono.get(url)).texto, [s.homeAna, `${nova.uid}:${nova.ino}`, 'casa:']);
    }
  } finally { await s.fechar(); }
});

test('instancia: null quando o agente não tem identidade (sem o campo e sem casa)', async () => {
  const s = await cenario();
  try {
    muda(s, 'ana', { home_host: pastaTemp('some') + '/nao-existe' });
    const r = await s.dono.get('/api/v1/agents/ana');
    assert.equal(r.status, 200, r.texto);
    assert.strictEqual(r.json.agente.instancia, null);
  } finally { await s.fechar(); }
});

test('o colaborador só recebe o agente dele em /agents, a própria conta em /eu e é barrado nos outros agentes', async () => {
  const s = await cenario();
  try {
    const col = await colaboradorAtivo(s);
    const lista = (await col.c.get('/api/v1/agents')).json.agentes;
    assert.deepEqual(lista.map((a) => a.id), ['ana']);
    assert.equal(lista[0].instancia, (await agente(s.dono, 'ana')).instancia);
    assert.equal((await agente(col.c, 'ana')).instancia, lista[0].instancia);
    const meu = (await eu(col.c)).json;
    assert.equal(meu.agente, 'ana');
    assert.notEqual(meu.conta, (await eu(s.dono)).json.conta);
    const doBob = (await agente(s.dono, 'bob')).instancia;
    for (const slug of ['bob', 'admin', 'nao-existe']) {
      const r = await col.c.get('/api/v1/agents/' + slug);
      assert.ok([403, 404].includes(r.status), slug + ': ' + r.status);
      if (doBob) assert.equal(r.texto.includes(doBob), false);
      assert.equal(/"instancia"/.test(r.texto), false);
    }
  } finally { await s.fechar(); }
});

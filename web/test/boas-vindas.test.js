'use strict';
// Período de boas-vindas do aviso de segurança: o arquivo instalado-em, as regras de "encerrado" e o campo
// boas_vindas_ate nas duas rotas que a tela lê (GET /boletins e GET /ronda).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { boasVindasAte } = require('../lib/boas-vindas');
const { subirWeb } = require('./ajuda');

const DIA = 24 * 3600 * 1000;
const AGORA = Date.parse('2026-12-03T12:00:00Z');
const iso = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
const AGENTES = [{ slug: 'admin', nome: 'Admin', tipo: 'admin', runner: 'http://x', agente_id: 'admin' }];

function pasta() { return fs.mkdtempSync(path.join(os.tmpdir(), 'dgclaw-bv-')); }
const calcula = (dir) => boasVindasAte({ dataDir: dir, agora: () => AGORA });

test('boasVindasAte: 7 dias a partir da primeira instalação', () => {
  const d = pasta();
  fs.writeFileSync(path.join(d, 'instalado-em'), `${iso(AGORA - 2 * DIA)}\n`, { mode: 0o600 });
  assert.equal(calcula(d), new Date(AGORA + 5 * DIA).toISOString());
});

test('boasVindasAte: fim do período, instalação antiga, data futura, lixo e link simbólico valem como encerrado', () => {
  const d = pasta();
  const arq = path.join(d, 'instalado-em');
  assert.equal(calcula(d), null, 'instalação antiga: sem o arquivo');
  fs.writeFileSync(arq, iso(AGORA - 7 * DIA));
  assert.equal(calcula(d), null, 'passaram 7 dias');
  fs.writeFileSync(arq, iso(AGORA - 7 * DIA + 1000));
  assert.notEqual(calcula(d), null, 'falta 1 segundo');
  fs.writeFileSync(arq, iso(AGORA + DIA));
  assert.equal(calcula(d), null, 'data futura');
  for (const lixo of ['', 'ontem', iso(AGORA - 2 * DIA).replace(/-\d\d-\d\d/, '-11-31'), '2026-02-30T12:00:00Z', '2026-12-01', '2026-12-01T10:00:00+00:00', '2026-13-45T10:00:00Z', `${iso(AGORA)}\nextra`, 'x'.repeat(500)]) {
    fs.writeFileSync(arq, lixo);
    assert.equal(calcula(d), null, JSON.stringify(lixo).slice(0, 30));
  }
  fs.unlinkSync(arq);
  const alvo = path.join(d, 'alvo');
  fs.writeFileSync(alvo, iso(AGORA - DIA));
  fs.symlinkSync(alvo, arq);
  assert.equal(calcula(d), null, 'link simbólico');
  fs.unlinkSync(arq);
  fs.mkdirSync(arq);
  assert.equal(calcula(d), null, 'pasta no lugar do arquivo');
});

test('GET /ronda sem rodada: aguardando_primeira_ronda vale so nas primeiras 24 h da instalacao, pelo relogio do servidor', async () => {
  const w = await subirWeb({ agentes: AGENTES, opcoesServidor: { agora: () => AGORA } });
  try {
    await w.login();
    const arq = path.join(w.dados, 'instalado-em');
    const le = async () => (await w.c.get('/api/v1/seguranca/ronda')).json;
    fs.writeFileSync(arq, `${iso(AGORA - 2 * 3600 * 1000)}\n`, { mode: 0o600 });
    assert.equal((await le()).aguardando_primeira_ronda, true);
    fs.writeFileSync(arq, `${iso(AGORA - 2 * DIA)}\n`, { mode: 0o600 });
    assert.equal((await le()).aguardando_primeira_ronda, false);
    fs.unlinkSync(arq);
    assert.equal((await le()).aguardando_primeira_ronda, false, 'sem o arquivo');
  } finally { await w.fechar(); }
});

test('boasVindasAte: data valida seguida de espacos ate o byte 64 e lixo depois e recusada', () => {
  const d = pasta();
  fs.writeFileSync(path.join(d, 'instalado-em'), iso(AGORA - DIA).padEnd(64, ' ') + 'x');
  assert.equal(calcula(d), null);
  fs.writeFileSync(path.join(d, 'instalado-em'), iso(AGORA - DIA).padEnd(64, ' '));
  assert.notEqual(calcula(d), null, 'exatamente 64 bytes vale');
});

test('boasVindasAte: FIFO sem escritor no lugar do arquivo não trava e vale como encerrado', () => {
  const d = pasta();
  require('node:child_process').execFileSync('mkfifo', [path.join(d, 'instalado-em')]);
  assert.equal(calcula(d), null);
});

test('rotas: GET /boletins e GET /ronda levam boas_vindas_ate (ISO no período, null depois); sem o arquivo é null', async () => {
  const w = await subirWeb({ agentes: AGENTES, opcoesServidor: { agora: () => AGORA } });
  try {
    await w.login();
    for (const rota of ['/api/v1/seguranca/boletins', '/api/v1/seguranca/ronda']) {
      const r = await w.c.get(rota);
      assert.equal(r.status, 200);
      assert.equal(r.json.boas_vindas_ate, null, `${rota} sem o arquivo`);
    }
    const arq = path.join(w.dados, 'instalado-em');
    fs.writeFileSync(arq, iso(AGORA - DIA), { mode: 0o600 });
    for (const rota of ['/api/v1/seguranca/boletins', '/api/v1/seguranca/ronda']) {
      const r = await w.c.get(rota);
      assert.equal(r.json.boas_vindas_ate, new Date(AGORA + 6 * DIA).toISOString(), `${rota} no período`);
    }
    fs.writeFileSync(arq, iso(AGORA - 8 * DIA));
    for (const rota of ['/api/v1/seguranca/boletins', '/api/v1/seguranca/ronda']) {
      assert.equal((await w.c.get(rota)).json.boas_vindas_ate, null, `${rota} depois do período`);
    }
  } finally { await w.fechar(); }
});

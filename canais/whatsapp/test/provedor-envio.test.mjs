// provedor-envio.test.mjs - O WAHA so vale se endereco e chave (e acesso do Cloudflare) estao no mesmo cofre.
// Tudo com fetch falso: nenhum teste toca a rede.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { criarAdaptadorEnvio } from '../lib/provedor-envio.mjs';

const BASE = 'https://waha-cofre.exemplo.com';
const CHAVE = 'CHAVE-WAHA-SECRETA-123';
const CF_ID = 'CF-ID-SECRETO-456';
const CF_SEG = 'CF-SEGREDO-SECRETO-789';
const NUMERO = '5511900000000';
const ZAPI_ENV = { ZAPI_INSTANCE: 'INST123', ZAPI_TOKEN: 'TOK456', ZAPI_CLIENT_TOKEN: 'CLI789' };
const WAHA_ENV = { WHATSAPP_PROVEDOR_ENVIO: 'waha', WAHA_BASE_URL: BASE, WAHA_API_KEY: CHAVE };
const CF_ENV = { WAHA_CF_ACCESS_CLIENT_ID: CF_ID, WAHA_CF_ACCESS_CLIENT_SECRET: CF_SEG };

function falso() {
  const chamadas = [];
  const fetchImpl = async (url, init) => {
    chamadas.push({ url: String(url), init });
    return { ok: true, status: 200, json: async () => ({ id: 'X1', messageId: 'X1' }) };
  };
  return { fetchImpl, chamadas };
}
const por = (mapa) => (nome) => mapa[nome] || 'desconhecida';
const avisos = () => { const l = []; return { l, registrar: (m) => l.push(m) }; };
const SEGREDOS = [BASE, CHAVE, CF_ID, CF_SEG, 'INST123', 'TOK456', 'CLI789'];
const semValores = (texto) => SEGREDOS.every((v) => !texto.includes(v));

test('cofres: endereco e chave os dois no global cria o WAHA', async () => {
  const { fetchImpl, chamadas } = falso();
  const { l, registrar } = avisos();
  const a = criarAdaptadorEnvio({ env: WAHA_ENV, fetchImpl, registrar, origens: por({ WAHA_BASE_URL: 'global', WAHA_API_KEY: 'global' }) });
  await a.enviarTexto(NUMERO, 'oi');
  assert.equal(chamadas[0].url, `${BASE}/api/sendText`);
  assert.deepEqual(l, []);
});

test('cofres: endereco e chave os dois no agente cria o WAHA', async () => {
  const { fetchImpl, chamadas } = falso();
  const a = criarAdaptadorEnvio({ env: WAHA_ENV, fetchImpl, origens: por({ WAHA_BASE_URL: 'agente', WAHA_API_KEY: 'agente' }) });
  await a.enviarTexto(NUMERO, 'oi');
  assert.equal(chamadas[0].url, `${BASE}/api/sendText`);
});

test('cofres: um em cada, com Z-API configurada, cai para a Z-API, avisa e nunca toca o WAHA', async () => {
  const { fetchImpl, chamadas } = falso();
  const { l, registrar } = avisos();
  const a = criarAdaptadorEnvio({ env: { ...ZAPI_ENV, ...WAHA_ENV }, fetchImpl, registrar, origens: por({ WAHA_BASE_URL: 'agente', WAHA_API_KEY: 'global' }) });
  assert.equal(chamadas.length, 0);
  await a.enviarTexto(NUMERO, 'oi');
  assert.equal(chamadas.length, 1);
  assert.ok(chamadas[0].url.startsWith('https://api.z-api.io/'));
  assert.ok(chamadas.every((c) => !c.url.includes('waha-cofre.exemplo.com')));
  assert.equal(l.length, 1);
  assert.match(l[0], /caiu para a Z-API/);
  assert.match(l[0], /endereco e chave do WAHA precisam estar no mesmo cofre: ambos no global ou ambos no agente/);
  assert.match(l[0], /WAHA_BASE_URL: agente, WAHA_API_KEY: global/);
  assert.ok(semValores(l[0]));
});

test('cofres: um em cada, sem Z-API, lanca WAHA_COFRES_MISTURADOS sem tocar a rede', () => {
  const { fetchImpl, chamadas } = falso();
  const { l, registrar } = avisos();
  assert.throws(
    () => criarAdaptadorEnvio({ env: WAHA_ENV, fetchImpl, registrar, origens: por({ WAHA_BASE_URL: 'global', WAHA_API_KEY: 'agente' }) }),
    (e) => e.codigo === 'WAHA_COFRES_MISTURADOS' && /WAHA_BASE_URL: global, WAHA_API_KEY: agente/.test(e.message) && /nada foi enviado/.test(e.message) && /mesmo cofre/.test(e.message) && semValores(e.message),
  );
  assert.equal(chamadas.length, 0);
  assert.deepEqual(l, []);
});

test('cofres: nome em nenhum arquivo (origem desconhecida) recusa igual', async () => {
  const { fetchImpl, chamadas } = falso();
  const { l, registrar } = avisos();
  const origens = por({ WAHA_API_KEY: 'global' });
  const a = criarAdaptadorEnvio({ env: { ...ZAPI_ENV, ...WAHA_ENV }, fetchImpl, registrar, origens });
  await a.enviarTexto(NUMERO, 'oi');
  assert.ok(chamadas[0].url.startsWith('https://api.z-api.io/'));
  assert.match(l[0], /WAHA_BASE_URL: desconhecida, WAHA_API_KEY: global/);
  assert.throws(() => criarAdaptadorEnvio({ env: WAHA_ENV, fetchImpl, registrar, origens }), (e) => e.codigo === 'WAHA_COFRES_MISTURADOS');
  assert.equal(chamadas.length, 1);
});

test('cofres: acesso do Cloudflare em cofre diferente da chave recusa; no mesmo cofre passa', async () => {
  const env = { ...WAHA_ENV, ...CF_ENV };
  const { fetchImpl, chamadas } = falso();
  const { l, registrar } = avisos();
  const misturado = por({ WAHA_BASE_URL: 'global', WAHA_API_KEY: 'global', WAHA_CF_ACCESS_CLIENT_ID: 'global', WAHA_CF_ACCESS_CLIENT_SECRET: 'agente' });
  assert.throws(() => criarAdaptadorEnvio({ env, fetchImpl, registrar, origens: misturado }), (e) => e.codigo === 'WAHA_COFRES_MISTURADOS' && /WAHA_CF_ACCESS_CLIENT_SECRET: agente/.test(e.message) && semValores(e.message));
  const a = criarAdaptadorEnvio({ env: { ...env, ...ZAPI_ENV }, fetchImpl, registrar, origens: misturado });
  assert.match(l[0], /WAHA_CF_ACCESS_CLIENT_ID: global, WAHA_CF_ACCESS_CLIENT_SECRET: agente/);
  assert.ok(semValores(l[0]));
  await a.enviarTexto(NUMERO, 'oi');
  assert.ok(chamadas.every((c) => c.url.startsWith('https://api.z-api.io/')));
  const todos = por({ WAHA_BASE_URL: 'agente', WAHA_API_KEY: 'agente', WAHA_CF_ACCESS_CLIENT_ID: 'agente', WAHA_CF_ACCESS_CLIENT_SECRET: 'agente' });
  const b = criarAdaptadorEnvio({ env, fetchImpl, origens: todos });
  await b.enviarTexto(NUMERO, 'oi');
  assert.equal(chamadas.at(-1).url, `${BASE}/api/sendText`);
  // CF vazio nao conta: so endereco e chave importam.
  criarAdaptadorEnvio({ env: { ...WAHA_ENV, WAHA_CF_ACCESS_CLIENT_ID: '  ' }, fetchImpl, origens: por({ WAHA_BASE_URL: 'global', WAHA_API_KEY: 'global' }) });
});

test('cofres: leitura real dos arquivos de nomes (pessoais vence, ausente vira vazio, linhas alheias ignoradas)', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cofres-')));
  try {
    const todos = path.join(dir, 'nomes');
    const pessoais = path.join(dir, 'pessoais');
    fs.writeFileSync(todos, 'ZAPI_TOKEN=\nWAHA_BASE_URL=\nWAHA_API_KEY=\nlixo sem igual\n# comentario\n');
    fs.writeFileSync(pessoais, 'WAHA_API_KEY=\n');
    const { fetchImpl, chamadas } = falso();
    const { l, registrar } = avisos();
    // URL no global, chave no agente: recusa.
    assert.throws(() => criarAdaptadorEnvio({ env: WAHA_ENV, fetchImpl, registrar, arquivosNomes: { todos, pessoais } }), (e) => e.codigo === 'WAHA_COFRES_MISTURADOS' && /WAHA_BASE_URL: global, WAHA_API_KEY: agente/.test(e.message));
    // As duas no agente: ok.
    fs.writeFileSync(pessoais, 'WAHA_API_KEY=\nWAHA_BASE_URL=\n');
    await criarAdaptadorEnvio({ env: WAHA_ENV, fetchImpl, arquivosNomes: { todos, pessoais } }).enviarTexto(NUMERO, 'oi');
    assert.equal(chamadas[0].url, `${BASE}/api/sendText`);
    // As duas so no global (pessoais ausente): ok.
    await criarAdaptadorEnvio({ env: WAHA_ENV, fetchImpl, arquivosNomes: { todos, pessoais: path.join(dir, 'nao-existe') } }).enviarTexto(NUMERO, 'oi');
    // Os dois ausentes: desconhecida, recusa.
    const ausente = { todos: path.join(dir, 'a'), pessoais: path.join(dir, 'b') };
    assert.throws(() => criarAdaptadorEnvio({ env: WAHA_ENV, fetchImpl, registrar, arquivosNomes: ausente }), (e) => e.codigo === 'WAHA_COFRES_MISTURADOS' && /desconhecida/.test(e.message));
    assert.equal(chamadas.length, 2);
    assert.deepEqual(l, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

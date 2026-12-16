// provedor-envio.test.mjs - O WAHA so vale se endereco e chave (e acesso do Cloudflare) estao no mesmo cofre.
// Tudo com fetch falso: nenhum teste toca a rede.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { criarAdaptadorEnvio } from '../lib/provedor-envio.mjs';
import { executar } from '../enviar-zapi.mjs';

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
const SEGREDOS = [BASE, CHAVE, CF_ID, CF_SEG, 'INST123', 'TOK456', 'CLI789'];
const semValores = (texto) => SEGREDOS.every((v) => !texto.includes(v));

test('cofres: endereco e chave os dois no global cria o WAHA', async () => {
  const { fetchImpl, chamadas } = falso();
  const a = criarAdaptadorEnvio({ env: WAHA_ENV, fetchImpl, origens: por({ WAHA_BASE_URL: 'global', WAHA_API_KEY: 'global' }) });
  await a.enviarTexto(NUMERO, 'oi');
  assert.equal(chamadas[0].url, `${BASE}/api/sendText`);
});

test('cofres: endereco e chave os dois no agente cria o WAHA', async () => {
  const { fetchImpl, chamadas } = falso();
  const a = criarAdaptadorEnvio({ env: WAHA_ENV, fetchImpl, origens: por({ WAHA_BASE_URL: 'agente', WAHA_API_KEY: 'agente' }) });
  await a.enviarTexto(NUMERO, 'oi');
  assert.equal(chamadas[0].url, `${BASE}/api/sendText`);
});

const RECUSA = (e) => e.codigo === 'WAHA_COFRES_MISTURADOS' && /nenhum outro provedor foi tentado/.test(e.message) && /mesmo cofre/.test(e.message) && semValores(e.message);

test('cofres: um em cada, com Z-API configurada, recusa com WAHA_COFRES_MISTURADOS e nao toca nenhuma rede', () => {
  const { fetchImpl, chamadas } = falso();
  assert.throws(
    () => criarAdaptadorEnvio({ env: { ...ZAPI_ENV, ...WAHA_ENV }, fetchImpl, origens: por({ WAHA_BASE_URL: 'agente', WAHA_API_KEY: 'global' }) }),
    (e) => RECUSA(e) && /WAHA_BASE_URL: agente, WAHA_API_KEY: global/.test(e.message),
  );
  assert.equal(chamadas.length, 0);
});

test('cofres: um em cada, sem Z-API, lanca WAHA_COFRES_MISTURADOS sem tocar a rede', () => {
  const { fetchImpl, chamadas } = falso();
  assert.throws(
    () => criarAdaptadorEnvio({ env: WAHA_ENV, fetchImpl, origens: por({ WAHA_BASE_URL: 'global', WAHA_API_KEY: 'agente' }) }),
    (e) => RECUSA(e) && /WAHA_BASE_URL: global, WAHA_API_KEY: agente/.test(e.message) && /nada foi enviado/.test(e.message),
  );
  assert.equal(chamadas.length, 0);
});

test('cofres: nome em nenhum arquivo (origem desconhecida) recusa igual, mesmo com Z-API', () => {
  const { fetchImpl, chamadas } = falso();
  const origens = por({ WAHA_API_KEY: 'global' });
  for (const env of [{ ...ZAPI_ENV, ...WAHA_ENV }, WAHA_ENV]) {
    assert.throws(() => criarAdaptadorEnvio({ env, fetchImpl, origens }), (e) => RECUSA(e) && /WAHA_BASE_URL: desconhecida, WAHA_API_KEY: global/.test(e.message));
  }
  assert.equal(chamadas.length, 0);
});

test('cofres: acesso do Cloudflare em cofre diferente da chave recusa (com ou sem Z-API); no mesmo cofre passa', async () => {
  const env = { ...WAHA_ENV, ...CF_ENV };
  const { fetchImpl, chamadas } = falso();
  const misturado = por({ WAHA_BASE_URL: 'global', WAHA_API_KEY: 'global', WAHA_CF_ACCESS_CLIENT_ID: 'global', WAHA_CF_ACCESS_CLIENT_SECRET: 'agente' });
  for (const e2 of [env, { ...env, ...ZAPI_ENV }]) {
    assert.throws(() => criarAdaptadorEnvio({ env: e2, fetchImpl, origens: misturado }), (e) => RECUSA(e) && /WAHA_CF_ACCESS_CLIENT_ID: global, WAHA_CF_ACCESS_CLIENT_SECRET: agente/.test(e.message));
  }
  assert.equal(chamadas.length, 0);
  const todos = por({ WAHA_BASE_URL: 'agente', WAHA_API_KEY: 'agente', WAHA_CF_ACCESS_CLIENT_ID: 'agente', WAHA_CF_ACCESS_CLIENT_SECRET: 'agente' });
  const b = criarAdaptadorEnvio({ env, fetchImpl, origens: todos });
  await b.enviarTexto(NUMERO, 'oi');
  assert.equal(chamadas.at(-1).url, `${BASE}/api/sendText`);
  // CF vazio nao conta: so endereco e chave importam.
  criarAdaptadorEnvio({ env: { ...WAHA_ENV, WAHA_CF_ACCESS_CLIENT_ID: '  ' }, fetchImpl, origens: por({ WAHA_BASE_URL: 'global', WAHA_API_KEY: 'global' }) });
});

test('cofres pela CLI: enviar e grupos recusam com WAHA_COFRES_MISTURADOS, saida diferente de 0 e zero rede', async () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cofres-cli-')));
  try {
    const { fetchImpl, chamadas } = falso();
    const env = { ...ZAPI_ENV, ...WAHA_ENV, WHATSAPP_PROVEDOR_ENVIO: 'waha' };
    const origens = por({ WAHA_BASE_URL: 'agente', WAHA_API_KEY: 'global' });
    for (const argv of [['enviar', '--para', `+${NUMERO}`, '--texto', 'oi, tudo bem por ai?'], ['grupos']]) {
      const r = await executar(argv, { env, home, fetchImpl, dormir: async () => {}, origens, uid: 1000 });
      assert.notEqual(r.codigoSaida, 0, argv[0]);
      assert.equal(r.resposta.ok, false, argv[0]);
      assert.equal(r.resposta.codigo, 'WAHA_COFRES_MISTURADOS', argv[0]);
      assert.ok(semValores(JSON.stringify(r.resposta)), argv[0]);
    }
    assert.equal(chamadas.length, 0);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('cofres: leitura real dos arquivos de nomes (pessoais vence, lista ausente vira origem desconhecida, linhas alheias ignoradas)', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cofres-')));
  try {
    const todos = path.join(dir, 'nomes');
    const pessoais = path.join(dir, 'pessoais');
    fs.writeFileSync(todos, 'ZAPI_TOKEN=\nWAHA_BASE_URL=\nWAHA_API_KEY=\nlixo sem igual\n# comentario\n');
    fs.writeFileSync(pessoais, 'WAHA_API_KEY=\n');
    const { fetchImpl, chamadas } = falso();
    // URL no global, chave no agente: recusa.
    assert.throws(() => criarAdaptadorEnvio({ env: WAHA_ENV, fetchImpl, arquivosNomes: { todos, pessoais } }), (e) => e.codigo === 'WAHA_COFRES_MISTURADOS' && /WAHA_BASE_URL: global, WAHA_API_KEY: agente/.test(e.message));
    // As duas no agente: ok.
    fs.writeFileSync(pessoais, 'WAHA_API_KEY=\nWAHA_BASE_URL=\n');
    await criarAdaptadorEnvio({ env: WAHA_ENV, fetchImpl, arquivosNomes: { todos, pessoais } }).enviarTexto(NUMERO, 'oi');
    assert.equal(chamadas[0].url, `${BASE}/api/sendText`);
    // As duas so no global (pessoais vazio, como o cofre-nomes.sh grava quando o cofre do agente nao existe): ok.
    fs.writeFileSync(pessoais, '');
    await criarAdaptadorEnvio({ env: WAHA_ENV, fetchImpl, arquivosNomes: { todos, pessoais } }).enviarTexto(NUMERO, 'oi');
    // Lista pessoal ausente (falha da geracao): tudo desconhecido, recusa sem rede, mesmo com as duas na lista combinada.
    assert.throws(() => criarAdaptadorEnvio({ env: WAHA_ENV, fetchImpl, arquivosNomes: { todos, pessoais: path.join(dir, 'nao-existe') } }), (e) => e.codigo === 'WAHA_COFRES_MISTURADOS' && /WAHA_BASE_URL: desconhecida, WAHA_API_KEY: desconhecida/.test(e.message));
    // Lista pessoal acima de 256 KiB (WAHA_BASE_URL depois do teto): toda origem desconhecida, recusa sem rede.
    const grande = path.join(dir, 'pessoais-grande');
    fs.writeFileSync(grande, 'X_PREENCHE='.padEnd(256 * 1024, 'a') + '\nWAHA_BASE_URL=\n');
    assert.throws(() => criarAdaptadorEnvio({ env: WAHA_ENV, fetchImpl, arquivosNomes: { todos, pessoais: grande } }), (e) => e.codigo === 'WAHA_COFRES_MISTURADOS' && /WAHA_BASE_URL: desconhecida, WAHA_API_KEY: desconhecida/.test(e.message));
    // Os dois ausentes: desconhecida, recusa.
    const ausente = { todos: path.join(dir, 'a'), pessoais: path.join(dir, 'b') };
    assert.throws(() => criarAdaptadorEnvio({ env: WAHA_ENV, fetchImpl, arquivosNomes: ausente }), (e) => e.codigo === 'WAHA_COFRES_MISTURADOS' && /desconhecida/.test(e.message));
    assert.equal(chamadas.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

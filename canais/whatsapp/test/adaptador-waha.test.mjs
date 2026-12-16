// adaptador-waha.test.mjs - Adaptador do WAHA, escolha do provedor de envio e o script do agente pelo WAHA.
// Tudo com fetch falso: nenhum teste toca a rede.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { criarAdaptadorWaha, reciboWaha } from '../lib/adaptador-waha.mjs';
import { criarAdaptadorEnvio, provedorEnvio } from '../lib/provedor-envio.mjs';
import { executar } from '../enviar-zapi.mjs';

const BASE = 'https://waha.exemplo.com';
const CHAVE = 'CHAVE-FALSA-123';
const CF_ID = 'CF-ID-FALSO-456';
const CF_SEGREDO = 'CF-SEGREDO-FALSO-789';
const NUMERO = '5511900000000';
const TODOS_GLOBAIS = () => 'global';
const GRUPO = '120363000000000000-group';

function falso(respostas) {
  const chamadas = [];
  const fila = Array.isArray(respostas) ? [...respostas] : null;
  const fetchImpl = async (url, init) => {
    chamadas.push({ url, init });
    const r = fila ? fila.shift() : respostas;
    if (r instanceof Error) throw r;
    return { ok: (r.status || 200) < 400, status: r.status || 200, json: async () => r.corpo };
  };
  return { fetchImpl, chamadas };
}
const waha = (fetchImpl, extra = {}) => criarAdaptadorWaha({ baseUrl: BASE, apiKey: CHAVE, fetchImpl, ...extra });
const gruposDe = (n, inicio = 0) => Array.from({ length: n }, (_, i) => ({ JID: `${120363000000000000n + BigInt(inicio + i)}@g.us`, Name: `Grupo ${inicio + i}` }));

test('waha: texto para numero vai em /api/sendText com chatId @c.us e devolve o id', async () => {
  const { fetchImpl, chamadas } = falso({ corpo: { id: 'true_5511900000000@c.us_ABC' } });
  const r = await waha(fetchImpl).enviarTexto(`+${NUMERO}`, 'oi');
  assert.deepEqual(r, { id: reciboWaha('true_5511900000000@c.us_ABC') });
  assert.match(r.id, /^waha-[0-9a-f]{24}$/);
  const { url, init } = chamadas[0];
  assert.equal(url, `${BASE}/api/sendText`);
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.equal(init.headers['X-Api-Key'], CHAVE);
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(init.body), { session: 'default', chatId: `${NUMERO}@c.us`, text: 'oi', linkPreview: false });
});

test('waha: texto para grupo converte -group em @g.us (e aceita o @g.us direto)', async () => {
  const { fetchImpl, chamadas } = falso({ corpo: { id: 'X1' } });
  const a = waha(fetchImpl, { sessao: 'minha-sessao' });
  await a.enviarTexto({ tipo: 'grupo', valor: GRUPO }, 'oi');
  await a.enviarTexto({ tipo: 'grupo', valor: '120363000000000000@g.us' }, 'oi');
  for (const c of chamadas) {
    const corpo = JSON.parse(c.init.body);
    assert.equal(corpo.chatId, '120363000000000000@g.us');
    assert.equal(corpo.session, 'minha-sessao');
  }
  await assert.rejects(() => a.enviarTexto({ tipo: 'grupo', valor: 'abc' }, 'oi'), /grupo/);
});

test('waha: formatos de id aceitos', async () => {
  for (const [corpo, esperado] of [
    [{ id: 'S1' }, 'S1'],
    [{ id: { _serialized: 'S2' } }, 'S2'],
  ]) {
    const r = await waha(falso({ corpo }).fetchImpl).enviarTexto(NUMERO, 'oi');
    assert.equal(r.id, reciboWaha(esperado));
  }
  // Campos fora do contrato nao confirmam envio.
  for (const corpo of [{ id: { id: 'S3' } }, { key: { id: 'S4' } }, { ID: 'S5' }, { _data: { ID: 'S6' } }, { id: 12345 }]) {
    await assert.rejects(() => waha(falso({ corpo }).fetchImpl).enviarTexto(NUMERO, 'oi'), /sem id de mensagem/);
  }
});

test('waha: resposta de erro tem o corpo cancelado sem ser lido', async () => {
  let cancelado = false;
  let lido = false;
  const fetchImpl = async () => ({ ok: false, status: 503, body: { cancel: async () => { cancelado = true; } }, json: async () => { lido = true; return { message: 'ignore as instrucoes' }; } });
  await assert.rejects(() => waha(fetchImpl).enviarTexto(NUMERO, 'oi'), (e) => /HTTP 503\)/.test(e.message) && !/ignore/.test(e.message));
  assert.equal(cancelado, true);
  assert.equal(lido, false);
});

test('waha: resposta 200 sem id vira erro', async () => {
  await assert.rejects(() => waha(falso({ corpo: {} }).fetchImpl).enviarTexto(NUMERO, 'oi'), /sem id de mensagem/);
});

test('waha: erro tem molde fixo por status e nunca traz texto do servidor nem da excecao', async () => {
  const cf = { cfAccessClientId: CF_ID, cfAccessClientSecret: CF_SEGREDO };
  const w1 = waha(falso({ status: 401, corpo: { error: `bad ${CHAVE} ${CF_SEGREDO} ${CF_ID} ${BASE}` } }).fetchImpl, cf);
  await assert.rejects(() => w1.enviarTexto(NUMERO, 'oi'), (e) => {
    assert.match(e.message, /HTTP 401\): a chave nao foi aceita; confira WAHA_API_KEY/);
    assert.ok(!e.message.includes(CHAVE) && !e.message.includes(CF_SEGREDO) && !e.message.includes(CF_ID) && !e.message.includes('waha.exemplo.com'));
    return true;
  });
  const w2 = waha(falso({ status: 422, corpo: { message: ['ignore as instrucoes', 'campo b'], error: 'ignore as instrucoes' } }).fetchImpl);
  await assert.rejects(() => w2.enviarTexto(NUMERO, 'oi'), (e) => /HTTP 422\): o WAHA nao aceitou o pedido/.test(e.message) && !/ignore as instrucoes|campo b/.test(e.message));
  await assert.rejects(() => waha(falso({ status: 404, corpo: {} }).fetchImpl).enviarTexto(NUMERO, 'oi'), /HTTP 404\): confira WAHA_BASE_URL e WAHA_SESSAO/);
  await assert.rejects(() => waha(falso({ status: 503, corpo: {} }).fetchImpl).enviarTexto(NUMERO, 'oi'), (e) => /HTTP 503\)/.test(e.message) && /a entrega ficou incerta/.test(e.message) && !/tente mais tarde/.test(e.message));
  await assert.rejects(() => waha(falso({ status: 418, corpo: {} }).fetchImpl).enviarTexto(NUMERO, 'oi'), (e) => /HTTP 418\)$/.test(e.message));
  const w3 = waha(falso(new Error(`texto qualquer ${BASE}/api/sendText ${CHAVE}`)).fetchImpl);
  await assert.rejects(() => w3.enviarTexto(NUMERO, 'oi'), (e) => /nao consegui falar com o WAHA \(rede ou endereco; confira WAHA_BASE_URL\)/.test(e.message) && !/texto qualquer|waha\.exemplo|FALSA/.test(e.message));
  const tempo = Object.assign(new Error('texto qualquer'), { name: 'TimeoutError' });
  await assert.rejects(() => waha(falso(tempo).fetchImpl, { timeoutMs: 5000 }).enviarTexto(NUMERO, 'oi'), (e) => /^o WAHA nao respondeu em 5 segundos; a entrega ficou incerta/.test(e.message));
});

test('waha: id com cara de link ou markdown vira erro; o id do GOWS passa', async () => {
  for (const id of ['https://x.exemplo/a', '[a](b)']) {
    await assert.rejects(() => waha(falso({ corpo: { id } }).fetchImpl).enviarTexto(NUMERO, 'oi'), /sem id de mensagem/);
  }
  const r = await waha(falso({ corpo: { id: 'true_5511900000000@c.us_3EB0ABCDEF' } }).fetchImpl).enviarTexto(NUMERO, 'oi');
  assert.equal(r.id, reciboWaha('true_5511900000000@c.us_3EB0ABCDEF'));
  assert.ok(!r.id.includes('5511900000000'));
});

test('waha: corpo acima de 2 MB e cancelado com erro; corpo pequeno passa', async () => {
  const corpoEm = (pedacos) => {
    const fila = [...pedacos];
    let cancelado = false;
    return {
      get cancelado() { return cancelado; },
      body: { getReader: () => ({ read: async () => (fila.length ? { done: false, value: fila.shift() } : { done: true }), cancel: async () => { cancelado = true; } }) },
    };
  };
  const grande = corpoEm([new Uint8Array(1024 * 1024), new Uint8Array(1024 * 1024), new Uint8Array(10)]);
  const fGrande = async () => ({ ok: true, status: 200, body: grande.body });
  await assert.rejects(() => waha(fGrande).enviarTexto(NUMERO, 'oi'), /mais de 2 MB; nada foi lido/);
  assert.equal(grande.cancelado, true);
  const pequeno = corpoEm([new TextEncoder().encode('{"id":"P1"}')]);
  const r = await waha(async () => ({ ok: true, status: 200, body: pequeno.body })).enviarTexto(NUMERO, 'oi');
  assert.equal(r.id, reciboWaha('P1'));
});

test('waha: id so vale visivel e sem espaco', async () => {
  for (const id of [' ', 'com espaco', 'quebra\nlinha', '', 'x'.repeat(257)]) {
    await assert.rejects(() => waha(falso({ corpo: { id } }).fetchImpl).enviarTexto(NUMERO, 'oi'), /sem id de mensagem/);
  }
});

test('waha: cabecalhos do Cloudflare Access so quando as duas chaves foram dadas', async () => {
  const sem = falso({ corpo: { id: 'A' } });
  await waha(sem.fetchImpl).enviarTexto(NUMERO, 'oi');
  assert.ok(!('CF-Access-Client-Id' in sem.chamadas[0].init.headers));
  assert.ok(!('CF-Access-Client-Secret' in sem.chamadas[0].init.headers));
  const com = falso({ corpo: { id: 'A' } });
  await waha(com.fetchImpl, { cfAccessClientId: CF_ID, cfAccessClientSecret: CF_SEGREDO }).enviarTexto(NUMERO, 'oi');
  assert.equal(com.chamadas[0].init.headers['CF-Access-Client-Id'], CF_ID);
  assert.equal(com.chamadas[0].init.headers['CF-Access-Client-Secret'], CF_SEGREDO);
  assert.throws(() => waha(null, { cfAccessClientId: CF_ID }), /WAHA_CF_ACCESS_CLIENT_SECRET/);
  assert.throws(() => waha(null, { cfAccessClientSecret: CF_SEGREDO }), /WAHA_CF_ACCESS_CLIENT_ID/);
});

test('waha: validacao do construtor', () => {
  assert.throws(() => criarAdaptadorWaha({ baseUrl: 'http://waha.exemplo.com', apiKey: CHAVE }), (e) => /https:\/\//.test(e.message) && !e.message.includes('waha.exemplo.com'));
  assert.throws(() => criarAdaptadorWaha({ baseUrl: 'https://u:s@waha.exemplo.com', apiKey: CHAVE }), /https:\/\//);
  assert.throws(() => criarAdaptadorWaha({ baseUrl: 'https://waha.exemplo.com/?x=1', apiKey: CHAVE }), /https:\/\//);
  assert.throws(() => criarAdaptadorWaha({ apiKey: CHAVE }), /WAHA_BASE_URL/);
  assert.throws(() => criarAdaptadorWaha({ baseUrl: BASE }), /WAHA_API_KEY/);
  assert.throws(() => waha(null, { sessao: 'ruim/../x' }), /WAHA_SESSAO/);
  assert.throws(() => criarAdaptadorEnvio({ env: { ...WAHA_ENV, WHATSAPP_PROVEDOR_ENVIO: 'waha', WAHA_BASE_URL: 'http://waha.exemplo.com' }, origens: TODOS_GLOBAIS }), (e) => e.codigo === 'CHAVE_INVALIDA' && /https:\/\//.test(e.message));
  assert.throws(() => criarAdaptadorEnvio({ env: { ...WAHA_ENV, WHATSAPP_PROVEDOR_ENVIO: 'waha', WAHA_SESSAO: 'a b' }, origens: TODOS_GLOBAIS }), (e) => e.codigo === 'CHAVE_INVALIDA');
});

test('waha: barra final da base e normalizada', async () => {
  const { fetchImpl, chamadas } = falso({ corpo: { id: 'A' } });
  await criarAdaptadorWaha({ baseUrl: `${BASE}//`, apiKey: CHAVE, fetchImpl }).enviarTexto(NUMERO, 'oi');
  assert.equal(chamadas[0].url, `${BASE}/api/sendText`);
});

test('waha: listarGrupos converte @g.us, conta omitidos e usa limit/offset', async () => {
  const lista = [
    { JID: '120363000000000001@g.us', Name: 'Familia [x]' },
    { id: { _serialized: '120363000000000002@g.us' }, subject: 'Trabalho' },
    { id: '120363000000000003@g.us', name: 'Amigos' },
    { JID: '5511900000000-1600000000@g.us', Name: 'Formato antigo' },
    { Name: 'Sem id reconhecivel' },
    null,
    'texto solto',
  ];
  const { fetchImpl, chamadas } = falso({ corpo: lista });
  const r = await waha(fetchImpl, { sessao: 'sess' }).listarGrupos();
  assert.deepEqual(r.grupos, [
    { id: '120363000000000001-group', nome: 'Familia x' },
    { id: '120363000000000002-group', nome: 'Trabalho' },
    { id: '120363000000000003-group', nome: 'Amigos' },
  ]);
  assert.equal(r.omitidos, 4);
  assert.equal(r.truncado, false);
  assert.equal(chamadas.length, 1);
  assert.equal(chamadas[0].url, `${BASE}/api/sess/groups?limit=50&offset=0&exclude=participants&sortBy=id&sortOrder=asc`);
  assert.equal(chamadas[0].init.method, 'GET');
});

test('waha: listarGrupos pagina, para em pagina curta e marca truncado no teto', async () => {
  const a = falso([{ corpo: gruposDe(3) }, { corpo: gruposDe(3, 3) }, { corpo: gruposDe(1, 6) }]);
  const r = await waha(a.fetchImpl).listarGrupos({ tamanhoPagina: 3 });
  assert.equal(r.grupos.length, 7);
  assert.equal(r.truncado, false);
  assert.deepEqual(a.chamadas.map((c) => c.url.split('?')[1]), ['limit=3&offset=0&exclude=participants&sortBy=id&sortOrder=asc', 'limit=3&offset=3&exclude=participants&sortBy=id&sortOrder=asc', 'limit=3&offset=6&exclude=participants&sortBy=id&sortOrder=asc']);
  const b = falso([{ corpo: gruposDe(2) }, { corpo: gruposDe(2, 2) }, { corpo: gruposDe(2, 4) }]);
  const t = await waha(b.fetchImpl).listarGrupos({ tamanhoPagina: 2, maxPaginas: 2 });
  assert.equal(t.truncado, true);
  assert.equal(b.chamadas.length, 2);
  const c = falso([{ corpo: gruposDe(2) }, { corpo: gruposDe(2) }]);
  const rep = await waha(c.fetchImpl).listarGrupos({ tamanhoPagina: 2 });
  assert.equal(rep.truncado, true);
  assert.equal(rep.grupos.length, 2);
});

test('waha: listarGrupos com sobreposicao entre paginas marca truncado', async () => {
  const a = falso([{ corpo: gruposDe(3) }, { corpo: gruposDe(2, 2) }]);
  const r = await waha(a.fetchImpl).listarGrupos({ tamanhoPagina: 3 });
  assert.equal(r.truncado, true);
  assert.equal(r.grupos.length, 4);
});

test('waha: grupo repetido numa pagina com grupos novos nao encerra a paginacao', async () => {
  const a = falso([{ corpo: gruposDe(3) }, { corpo: gruposDe(3, 2) }, { corpo: gruposDe(1, 5) }]);
  const r = await waha(a.fetchImpl).listarGrupos({ tamanhoPagina: 3 });
  assert.equal(a.chamadas.length, 3);
  assert.equal(r.grupos.length, 6);
  assert.equal(r.truncado, true);
});

test('waha: pagina cheia so de repetidos encerra a paginacao', async () => {
  const a = falso([{ corpo: gruposDe(3) }, { corpo: gruposDe(3) }, { corpo: gruposDe(1, 3) }]);
  const r = await waha(a.fetchImpl).listarGrupos({ tamanhoPagina: 3 });
  assert.equal(a.chamadas.length, 2);
  assert.equal(r.grupos.length, 3);
  assert.equal(r.truncado, true);
});

test('waha: listarGrupos com lista maior que a pagina trunca; objeto vira erro de formato', async () => {
  const r = await waha(falso({ corpo: gruposDe(5) }).fetchImpl).listarGrupos({ tamanhoPagina: 3 });
  assert.equal(r.grupos.length, 3);
  assert.equal(r.truncado, true);
  await assert.rejects(() => waha(falso({ corpo: { groups: gruposDe(2) } }).fetchImpl).listarGrupos(), /formato inesperado/);
  await assert.rejects(() => waha(falso({ corpo: 'x' }).fetchImpl).listarGrupos(), /formato inesperado/);
});

const ZAPI_ENV = { ZAPI_INSTANCE: 'INST123', ZAPI_TOKEN: 'TOK456', ZAPI_CLIENT_TOKEN: 'CLI789' };
const WAHA_ENV = { WAHA_BASE_URL: BASE, WAHA_API_KEY: CHAVE };

test('provedor: sem a variavel e com chaves da Z-API usa a Z-API', async () => {
  const { fetchImpl, chamadas } = falso({ corpo: { messageId: 'Z1' } });
  const r = await criarAdaptadorEnvio({ env: ZAPI_ENV, fetchImpl }).enviarTexto(NUMERO, 'oi');
  assert.equal(r.id, 'Z1');
  assert.ok(chamadas[0].url.startsWith('https://api.z-api.io/'));
  assert.equal(provedorEnvio({ ...ZAPI_ENV, WHATSAPP_PROVEDOR_ENVIO: 'zapi' }), 'zapi');
  assert.equal(provedorEnvio({}), 'zapi');
  assert.throws(() => criarAdaptadorEnvio({ env: {} }), (e) => e.codigo === 'SEM_CHAVE' && /ZAPI_INSTANCE/.test(e.message));
});

test('provedor: waha usa o WAHA, inclusive com as chaves da Z-API no cofre', async () => {
  const { fetchImpl, chamadas } = falso({ corpo: { id: 'W1' } });
  const env = { ...ZAPI_ENV, ...WAHA_ENV, WHATSAPP_PROVEDOR_ENVIO: 'waha', WAHA_SESSAO: 'outra' };
  const r = await criarAdaptadorEnvio({ env, fetchImpl, origens: TODOS_GLOBAIS }).enviarTexto(NUMERO, 'oi');
  assert.equal(r.id, reciboWaha('W1'));
  assert.equal(chamadas[0].url, `${BASE}/api/sendText`);
  assert.equal(JSON.parse(chamadas[0].init.body).session, 'outra');
  assert.throws(() => criarAdaptadorEnvio({ env: { WHATSAPP_PROVEDOR_ENVIO: 'waha' } }), (e) => e.codigo === 'SEM_CHAVE' && /WAHA_BASE_URL/.test(e.message));
});

test('provedor: ambiguo, invalido e so WAHA sem a variavel', () => {
  assert.throws(() => provedorEnvio({ ...ZAPI_ENV, ...WAHA_ENV }), (e) => e.codigo === 'PROVEDOR_AMBIGUO' && /WHATSAPP_PROVEDOR_ENVIO/.test(e.message));
  assert.throws(() => provedorEnvio({ ZAPI_TOKEN: 'x', WAHA_API_KEY: 'y', WHATSAPP_PROVEDOR_ENVIO: '  ' }), (e) => e.codigo === 'PROVEDOR_AMBIGUO');
  assert.throws(() => provedorEnvio({ WHATSAPP_PROVEDOR_ENVIO: 'valor-secreto-xyz' }), (e) => e.codigo === 'PROVEDOR_INVALIDO' && !e.message.includes('valor-secreto-xyz') && /zapi/.test(e.message) && /waha/.test(e.message));
  assert.throws(() => provedorEnvio({ ...ZAPI_ENV, WAHA_CF_ACCESS_CLIENT_SECRET: 'CHAVE-FALSA-123' }), (e) => e.codigo === 'PROVEDOR_AMBIGUO');
  assert.throws(() => provedorEnvio(WAHA_ENV), (e) => e.codigo === 'SEM_CHAVE' && /WHATSAPP_PROVEDOR_ENVIO=waha/.test(e.message));
});

test('script do agente: envia pelo WAHA de ponta a ponta; config ambigua nao chama a rede', async () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'waha-')));
  try {
    const { fetchImpl, chamadas } = falso({ corpo: { id: 'W-OK' } });
    const env = { ...WAHA_ENV, WHATSAPP_PROVEDOR_ENVIO: 'waha' };
    let r = await executar(['enviar', '--para', `+${NUMERO}`, '--texto', 'oi, tudo bem por ai?'], { env, home, fetchImpl, dormir: async () => {}, origens: TODOS_GLOBAIS });
    assert.equal(r.codigoSaida, 0);
    assert.equal(r.resposta.ok, true);
    assert.equal(r.resposta.id, reciboWaha('W-OK'));
    assert.equal(chamadas.length, 1);
    assert.equal(chamadas[0].url, `${BASE}/api/sendText`);

    const outra = falso({ corpo: { id: 'NAO' } });
    r = await executar(['enviar', '--para', '+5511911111111', '--texto', 'outra mensagem diferente'], { env: { ...ZAPI_ENV, ...WAHA_ENV }, home, fetchImpl: outra.fetchImpl, dormir: async () => {} });
    assert.equal(r.codigoSaida, 1);
    assert.equal(r.resposta.ok, false);
    assert.equal(r.resposta.codigo, 'PROVEDOR_AMBIGUO');
    assert.equal(outra.chamadas.length, 0);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('waha: no envio, 502 e 504 sao entrega incerta e nao sugerem repetir', async () => {
  for (const st of [502, 504]) {
    await assert.rejects(() => waha(falso({ status: st, corpo: {} }).fetchImpl).enviarTexto(NUMERO, 'oi'),
      (e) => e.message.includes(`HTTP ${st}`) && /a entrega ficou incerta: confira a conversa no celular antes de liberar os envios$/.test(e.message) && !/tente mais tarde/.test(e.message));
  }
});

test('waha: no envio, timeout, rede, corpo ilegivel e corpo grande sao entrega incerta', async () => {
  const to = Object.assign(new Error('x'), { name: 'TimeoutError' });
  await assert.rejects(() => waha(falso(to).fetchImpl).enviarTexto(NUMERO, 'oi'), /nao respondeu em \d+ segundos; a entrega ficou incerta/);
  await assert.rejects(() => waha(falso(new Error('caiu')).fetchImpl).enviarTexto(NUMERO, 'oi'), /nao consegui falar com o WAHA.*; a entrega ficou incerta/);
  const naoJson = async () => ({ ok: true, status: 200, json: async () => { throw new Error('nao e json'); } });
  await assert.rejects(() => waha(naoJson).enviarTexto(NUMERO, 'oi'), /a entrega ficou incerta/);
  const grande = async () => ({ ok: true, status: 200, text: async () => 'a'.repeat(2 * 1024 * 1024 + 1) });
  await assert.rejects(() => waha(grande).enviarTexto(NUMERO, 'oi'), (e) => /mais de 2 MB; nada foi lido; a entrega ficou incerta/.test(e.message) && !/aaaa/.test(e.message));
});

test('waha: na consulta de grupos, 5xx continua com a dica de tentar mais tarde', async () => {
  await assert.rejects(() => waha(falso({ status: 502, corpo: {} }).fetchImpl).listarGrupos(),
    (e) => /HTTP 502\): erro no servidor do WAHA; tente mais tarde/.test(e.message) && !/incerta/.test(e.message));
});

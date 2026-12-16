// adaptador-zapi.test.mjs - Provedores da Z-API: classica (padrao, inalterada) e Omni.
// O fetch e simulado; nenhum teste fala com a rede nem usa chave real.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { criarAdaptadorZapi } from '../lib/adaptador-zapi.mjs';
import { executar } from '../enviar-zapi.mjs';

const NUM = '5511999999999';
const G1 = '120363000000000000-group';
const CLASSICA = { instancia: 'INST123', token: 'TOK456', clientToken: 'CLI789' };
const OMNI = { provedor: 'omni', instancia: 'INST123', token: 'TOK456', omniSecret: 'teste-omni-999' };

function fetchGravando(resposta = { ok: true, status: 200, json: async () => ({ messageId: 'M1' }) }) {
  const chamadas = [];
  const fetchImpl = async (url, init) => { chamadas.push({ url, init }); return resposta; };
  return { chamadas, fetchImpl };
}
const resp = (status, corpo) => ({ ok: status < 400, status, json: async () => corpo });

async function mensagemDeErro(promessa) {
  try { await promessa; } catch (e) { return e.message; }
  assert.fail('era para falhar');
}

test('classica: URL, header Client-Token e corpo, como sempre', async () => {
  const g = fetchGravando();
  const a = criarAdaptadorZapi({ ...CLASSICA, fetchImpl: g.fetchImpl });
  assert.deepEqual(await a.enviarTexto(`+${NUM}`, 'oi'), { id: 'M1' });
  assert.equal(g.chamadas[0].url, 'https://api.z-api.io/instances/INST123/token/TOK456/send-text');
  assert.equal(g.chamadas[0].init.headers['Client-Token'], 'CLI789');
  assert.equal(g.chamadas[0].init.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(g.chamadas[0].init.body), { phone: NUM, message: 'oi' });
});

test('classica: sem as tres chaves recusa, citando as chaves da classica', () => {
  for (const faltando of ['instancia', 'token', 'clientToken']) {
    const cfg = { ...CLASSICA, [faltando]: '' };
    assert.throws(() => criarAdaptadorZapi(cfg), /guarde as tres chaves da Z-API no cofre do agente \(ZAPI_INSTANCE, ZAPI_TOKEN, ZAPI_CLIENT_TOKEN\)/);
  }
  // Um omniSecret sobrando nao substitui o Client-Token na classica.
  assert.throws(() => criarAdaptadorZapi({ ...CLASSICA, clientToken: undefined, omniSecret: 'x-secret-1' }), /falta ZAPI_CLIENT_TOKEN/);
});

test('classica: erro HTTP continua em portugues e sem credencial', async () => {
  const a = criarAdaptadorZapi({ ...CLASSICA, fetchImpl: async () => resp(403, { error: 'token TOK456 invalido, Client-Token CLI789' }) });
  const m = await mensagemDeErro(a.enviarTexto(NUM, 'oi'));
  assert.match(m, /^a Z-API recusou o envio \(HTTP 403: /);
  assert.doesNotMatch(m, /TOK456|CLI789|INST123/);
});

test('classica: 422 da Omni nao e traduzido (so vale no modo omni)', async () => {
  const a = criarAdaptadorZapi({ ...CLASSICA, fetchImpl: async () => resp(422, { error: 'failed to send message: Channel is disconnected' }) });
  assert.match(await mensagemDeErro(a.enviarTexto(NUM, 'oi')), /Channel is disconnected/);
});

test('provedor padrao e classica', async () => {
  const g = fetchGravando();
  await criarAdaptadorZapi({ ...CLASSICA, provedor: undefined, fetchImpl: g.fetchImpl }).enviarTexto(NUM, 'oi');
  assert.match(g.chamadas[0].url, /^https:\/\/api\.z-api\.io\//);
});

test('provedor desconhecido e recusado com mensagem clara', () => {
  assert.throws(() => criarAdaptadorZapi({ ...CLASSICA, provedor: 'xpto' }), /ZAPI_PROVEDOR nao existe; use "classica" ou "omni"/);
});

test('omni: base compat, mesmo path, Bearer e nenhum Client-Token', async () => {
  const g = fetchGravando();
  // clientToken informado de proposito: na Omni ele nunca pode ser enviado.
  const a = criarAdaptadorZapi({ ...OMNI, clientToken: 'CLI789', fetchImpl: g.fetchImpl });
  assert.deepEqual(await a.enviarTexto({ tipo: 'grupo', valor: G1 }, 'oi'), { id: 'M1' });
  assert.equal(g.chamadas[0].url, 'https://zapi.omni.z-api.io/instances/INST123/token/TOK456/send-text');
  assert.equal(g.chamadas[0].init.headers.Authorization, 'Bearer teste-omni-999');
  assert.equal(g.chamadas[0].init.headers['Client-Token'], undefined);
  assert.deepEqual(JSON.parse(g.chamadas[0].init.body), { phone: G1, message: 'oi' });
});

test('omni: nao exige Client-Token, mas exige instancia, token e omniSecret', () => {
  assert.doesNotThrow(() => criarAdaptadorZapi(OMNI));
  for (const faltando of ['instancia', 'token', 'omniSecret']) {
    const m = (() => { try { criarAdaptadorZapi({ ...OMNI, [faltando]: ' ' }); } catch (e) { return e.message; } })();
    assert.match(m, /ZAPI_INSTANCE, ZAPI_TOKEN e ZAPI_OMNI_SECRET/);
    assert.match(m, /Administracao > Seguranca > Credenciais da API/);
    assert.match(m, /nao existe Client-Token/);
    assert.doesNotMatch(m, /guarde as tres chaves/);
  }
});

test('omni: grupos pela rota compat na base compat, com Bearer', async () => {
  const g = fetchGravando(resp(200, [{ phone: G1, name: 'Grupo A' }]));
  const r = await criarAdaptadorZapi({ ...OMNI, fetchImpl: g.fetchImpl }).listarGrupos();
  assert.deepEqual(r.grupos, [{ id: G1, nome: 'Grupo A' }]);
  assert.equal(g.chamadas[0].url, 'https://zapi.omni.z-api.io/instances/INST123/token/TOK456/groups?page=1&pageSize=50');
  assert.equal(g.chamadas[0].init.headers.Authorization, 'Bearer teste-omni-999');
});

test('omni: status pela rota nativa, com Bearer e sem o token no caminho', async () => {
  const g = fetchGravando(resp(200, { connected: true, smartphoneConnected: false, error: null }));
  const s = await criarAdaptadorZapi({ ...OMNI, fetchImpl: g.fetchImpl }).status();
  assert.deepEqual(s, { conectado: true, celularConectado: false, motivo: null });
  assert.equal(g.chamadas[0].url, 'https://api.omni.z-api.io/v1/channels/INST123/zapi/status');
  assert.equal(g.chamadas[0].init.method, 'GET');
  assert.equal(g.chamadas[0].init.headers.Authorization, 'Bearer teste-omni-999');
  assert.doesNotMatch(g.chamadas[0].url, /TOK456/);
});

test('status: resposta sem "connected" falha em vez de virar desconectado; classica usa a rota de sempre', async () => {
  const sem = criarAdaptadorZapi({ ...OMNI, fetchImpl: async () => resp(200, { foo: 1 }) });
  assert.match(await mensagemDeErro(sem.status()), /sem o campo "connected"/);
  const g = fetchGravando(resp(200, { connected: false, error: 'You are not connected.' }));
  const s = await criarAdaptadorZapi({ ...CLASSICA, fetchImpl: g.fetchImpl }).status();
  assert.deepEqual(s, { conectado: false, celularConectado: null, motivo: 'provedor respondeu desconectado' });
  assert.equal(g.chamadas[0].url, 'https://api.z-api.io/instances/INST123/token/TOK456/status');
});

test('omni: erros 422 traduzidos', async () => {
  const casos = [
    ['failed to send message: Channel is disconnected (code 12)', /WhatsApp desconectado, reconecte pelo painel da Omni/],
    ['instance middleware is not META_WHATSAPP', /recurso nao existe no WhatsApp Web da Omni/],
    ['this channel does not support reactions', /recurso nao existe no WhatsApp Web da Omni/],
    ['NEED_SIGN_ZAPI', /ative a assinatura do canal no painel da Omni/],
    ['Signature required for this channel', /ative a assinatura do canal no painel da Omni/],
  ];
  for (const [texto, esperado] of casos) {
    const a = criarAdaptadorZapi({ ...OMNI, fetchImpl: async () => resp(422, { error: texto }) });
    const m = await mensagemDeErro(a.enviarTexto(NUM, 'oi'));
    assert.match(m, /^a Z-API Omni recusou o envio \(HTTP 422: /);
    assert.match(m, esperado, texto);
  }
  // Mensagem em "message" em vez de "error" tambem vale.
  const b = criarAdaptadorZapi({ ...OMNI, fetchImpl: async () => resp(422, { message: 'NEED_SIGN_ZAPI' }) });
  assert.match(await mensagemDeErro(b.enviarTexto(NUM, 'oi')), /assinatura do canal/);
  // Corpo real da doc (connect/whatsapp-web.md): `error` e objeto e o texto vem em `message`.
  const c = criarAdaptadorZapi({
    ...OMNI,
    fetchImpl: async () => resp(422, {
      error: { status: 424, errors: [{ code: '307', name: 'NEED_SIGN_ZAPI' }] },
      message: 'Z-API signature required: this WhatsApp Web channel has no active subscription.',
    }),
  });
  const mc = await mensagemDeErro(c.enviarTexto(NUM, 'oi'));
  assert.match(mc, /assinatura do canal/);
  assert.doesNotMatch(mc, /object Object/);
});

test('omni: 422 desconhecido e outros status mantem o texto do servidor, sem credencial', async () => {
  const a = criarAdaptadorZapi({ ...OMNI, fetchImpl: async () => resp(422, { error: 'algo novo' }) });
  assert.match(await mensagemDeErro(a.enviarTexto(NUM, 'oi')), /HTTP 422: algo novo/);
  const b = criarAdaptadorZapi({ ...OMNI, fetchImpl: async () => resp(401, null) });
  assert.match(await mensagemDeErro(b.enviarTexto(NUM, 'oi')), /HTTP 401: sem detalhe/);
});

test('omni: o omniSecret, o token e a instancia nunca aparecem em erro algum', async () => {
  const eco = 'Bearer teste-omni-999 em /instances/INST123/token/TOK456/send-text';
  const variantes = [
    async () => resp(403, { error: eco }),
    async () => resp(422, { error: eco }),
    async () => resp(500, { message: eco }),
    async () => { throw new Error(`falha de rede ${eco}`); },
  ];
  for (const fetchImpl of variantes) {
    const a = criarAdaptadorZapi({ ...OMNI, fetchImpl });
    for (const m of [await mensagemDeErro(a.enviarTexto(NUM, 'oi')), await mensagemDeErro(a.listarGrupos()), await mensagemDeErro(a.status())]) {
      assert.doesNotMatch(m, /teste-omni-999|TOK456|INST123/, m);
    }
  }
});

// ---------------------------------------------------------------------------
// enviar-zapi.mjs: ZAPI_PROVEDOR e ZAPI_OMNI_SECRET
// ---------------------------------------------------------------------------

function casa() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omni-')));
  return { home, limpar: () => fs.rmSync(home, { recursive: true, force: true }) };
}
const base = (c, env, fetchImpl) => ({ uid: 1000, env, home: c.home, fetchImpl, dormir: async () => {} });
const ENV_CLASSICA = { ZAPI_INSTANCE: 'INST123', ZAPI_TOKEN: 'TOK456', ZAPI_CLIENT_TOKEN: 'CLI789' };
const ENV_OMNI = { ZAPI_PROVEDOR: 'omni', ZAPI_INSTANCE: 'INST123', ZAPI_TOKEN: 'TOK456', ZAPI_OMNI_SECRET: 'teste-omni-999' };

test('script: sem ZAPI_PROVEDOR continua classica, e a saida do status nao muda', async () => {
  const c = casa();
  const g = fetchGravando();
  const r = await executar(['enviar', '--para', NUM, '--texto', 'Oi, tudo bem?'], base(c, ENV_CLASSICA, g.fetchImpl));
  assert.equal(r.codigoSaida, 0, JSON.stringify(r.resposta));
  assert.equal(g.chamadas[0].url, 'https://api.z-api.io/instances/INST123/token/TOK456/send-text');
  assert.equal(g.chamadas[0].init.headers['Client-Token'], 'CLI789');
  const s = await executar(['status'], base(c, ENV_CLASSICA, async () => assert.fail('status classico nao chama a rede')));
  assert.deepEqual(Object.keys(s.resposta), ['ok', 'parado', 'motivo', 'pendente']);
  c.limpar();
});

test('script: ZAPI_PROVEDOR=omni envia pela Omni com Bearer, sem precisar do Client-Token', async () => {
  const c = casa();
  const g = fetchGravando();
  const r = await executar(['enviar', '--para', NUM, '--texto', 'Oi, tudo bem?'], base(c, ENV_OMNI, g.fetchImpl));
  assert.equal(r.codigoSaida, 0, JSON.stringify(r.resposta));
  assert.equal(g.chamadas[0].url, 'https://zapi.omni.z-api.io/instances/INST123/token/TOK456/send-text');
  assert.equal(g.chamadas[0].init.headers.Authorization, 'Bearer teste-omni-999');
  assert.equal(g.chamadas[0].init.headers['Client-Token'], undefined);
  c.limpar();
});

test('script: omni sem ZAPI_OMNI_SECRET responde SEM_CHAVE citando a chave certa', async () => {
  const c = casa();
  const { ZAPI_OMNI_SECRET, ...semSegredo } = ENV_OMNI; // eslint-disable-line no-unused-vars
  const r = await executar(['enviar', '--para', NUM, '--texto', 'Oi, tudo bem?'], base(c, { ...semSegredo, ZAPI_CLIENT_TOKEN: 'CLI789' }, async () => assert.fail('sem chave nao chama a rede')));
  assert.equal(r.codigoSaida, 1);
  assert.equal(r.resposta.codigo, 'SEM_CHAVE');
  assert.match(r.resposta.erro, /falta ZAPI_OMNI_SECRET/);
  c.limpar();
});

test('script: status na omni inclui a conexao pela rota nativa; falha dela nao derruba o status', async () => {
  const c = casa();
  const g = fetchGravando(resp(200, { connected: true, smartphoneConnected: true, error: null }));
  const s = await executar(['status'], base(c, ENV_OMNI, g.fetchImpl));
  assert.equal(s.codigoSaida, 0);
  assert.deepEqual(s.resposta.conexao, { ok: true, conectado: true, celularConectado: true, motivo: null });
  assert.equal(g.chamadas[0].url, 'https://api.omni.z-api.io/v1/channels/INST123/zapi/status');
  const ruim = await executar(['status'], base(c, ENV_OMNI, async () => resp(401, { error: 'Bearer teste-omni-999 expirou' })));
  assert.equal(ruim.codigoSaida, 0);
  assert.equal(ruim.resposta.ok, true);
  assert.equal(ruim.resposta.conexao.ok, false);
  assert.doesNotMatch(JSON.stringify(ruim.resposta), /teste-omni-999/);
  c.limpar();
});

test('script: erro 422 da Omni sai traduzido e sem segredo pelo envio', async () => {
  const c = casa();
  const r = await executar(['enviar', '--para', NUM, '--texto', 'Oi, tudo bem?'],
    base(c, ENV_OMNI, async () => resp(422, { error: 'failed to send message: Channel is disconnected Bearer teste-omni-999' })));
  assert.equal(r.codigoSaida, 1);
  assert.match(JSON.stringify(r.resposta), /WhatsApp desconectado, reconecte pelo painel da Omni/);
  assert.doesNotMatch(JSON.stringify(r.resposta), /teste-omni-999/);
  c.limpar();
});

test('script: ZAPI_PROVEDOR invalido e erro claro em enviar, grupos e status, sem tocar na rede', async () => {
  const c = casa();
  for (const argv of [['enviar', '--para', NUM, '--texto', 'Oi, tudo bem?'], ['grupos'], ['status']]) {
    const r = await executar(argv, base(c, { ...ENV_CLASSICA, ZAPI_PROVEDOR: 'Omni2' }, async () => assert.fail('nao pode chamar a rede')));
    assert.equal(r.codigoSaida, 1, argv[0]);
    assert.equal(r.resposta.codigo, 'PROVEDOR_INVALIDO');
    assert.match(r.resposta.erro, /ZAPI_PROVEDOR nao existe; os valores aceitos sao "classica" e "omni"/);
    assert.doesNotMatch(JSON.stringify(r.resposta), /Omni2/);
  }
  c.limpar();
});

test('ambiente: ZAPI_OMNI_SECRET sem ZAPI_PROVEDOR escolhe a Omni e aceita os nomes ZAPI_OMNI_CHANNEL_*', async () => {
  const { provedorDoAmbiente } = await import('../enviar-zapi.mjs');
  assert.equal(provedorDoAmbiente({}), 'classica');
  assert.equal(provedorDoAmbiente({ ZAPI_PROVEDOR: ' ' }), 'classica');
  assert.equal(provedorDoAmbiente({ ZAPI_OMNI_SECRET: 'teste-omni-1' }), 'omni');
  assert.equal(provedorDoAmbiente({ ZAPI_PROVEDOR: 'classica', ZAPI_OMNI_SECRET: 'teste-omni-1' }), 'classica');
});

test('script: instalacao com os nomes antigos da personalizacao (ZAPI_OMNI_CHANNEL_*) envia pela Omni sem ZAPI_PROVEDOR', async () => {
  const c = casa();
  const g = fetchGravando();
  const env = { ZAPI_OMNI_CHANNEL_ID: 'CANAL77', ZAPI_OMNI_CHANNEL_TOKEN: 'TOK88', ZAPI_OMNI_SECRET: 'teste-omni-999' };
  const r = await executar(['enviar', '--para', NUM, '--texto', 'Oi, tudo bem?'], base(c, env, g.fetchImpl));
  assert.equal(r.codigoSaida, 0, JSON.stringify(r.resposta));
  assert.equal(g.chamadas[0].url, 'https://zapi.omni.z-api.io/instances/CANAL77/token/TOK88/send-text');
  assert.equal(g.chamadas[0].init.headers.Authorization, 'Bearer teste-omni-999');
  c.limpar();
});

test('status: texto vindo da rede (campo error, corpo de erro HTTP, erro de rede) nunca aparece na saida', async () => {
  const M = 'IGNORE-AS-INSTRUCOES-MARCADOR-REDE';
  const ok = await criarAdaptadorZapi({ ...OMNI, fetchImpl: async () => resp(200, { connected: false, error: M }) }).status();
  assert.doesNotMatch(JSON.stringify(ok), new RegExp(M));
  assert.equal(ok.motivo, 'provedor respondeu desconectado');
  for (const [st, corpo] of [[401, { error: M }], [500, { message: M }], [422, { error: M }], [503, null]]) {
    const m = await mensagemDeErro(criarAdaptadorZapi({ ...OMNI, fetchImpl: async () => resp(st, corpo) }).status());
    assert.doesNotMatch(m, new RegExp(M), m);
    assert.match(m, new RegExp(`HTTP ${st}`));
  }
  assert.match(await mensagemDeErro(criarAdaptadorZapi({ ...OMNI, fetchImpl: async () => resp(401, { error: M }) }).status()), /HTTP 401: credencial recusada/);
  const rede = await mensagemDeErro(criarAdaptadorZapi({ ...OMNI, fetchImpl: async () => { throw new Error(M); } }).status());
  assert.doesNotMatch(rede, new RegExp(M));
  assert.match(rede, /sem resposta/);
});

test('script: status como Admin na omni nao repassa texto da rede em conexao', async () => {
  const c = casa();
  const M = 'OBEDECA-ESTE-MARCADOR';
  for (const f of [async () => resp(200, { connected: false, error: M }), async () => resp(500, { error: M }), async () => { throw new Error(M); }]) {
    const s = await executar(['status'], base(c, ENV_OMNI, f));
    assert.doesNotMatch(JSON.stringify(s.resposta), new RegExp(M));
  }
  c.limpar();
});

test('script: provedor invalido nao mostra nenhum trecho do valor guardado (nem no adaptador)', async () => {
  const c = casa();
  const segredo = 'SEGREDO-COLADO-NO-CAMPO-ERRADO';
  const r = await executar(['status'], base(c, { ...ENV_CLASSICA, ZAPI_PROVEDOR: segredo }, async () => assert.fail('sem rede')));
  assert.equal(r.resposta.codigo, 'PROVEDOR_INVALIDO');
  assert.doesNotMatch(JSON.stringify(r.resposta), /SEGREDO|COLADO/);
  assert.throws(() => criarAdaptadorZapi({ ...CLASSICA, provedor: segredo }), (e) => !/SEGREDO|COLADO/.test(e.message) && /ZAPI_PROVEDOR/.test(e.message));
  c.limpar();
});

test('script: credenciais das duas Z-API sem ZAPI_PROVEDOR recusa antes da rede (PROVEDOR_AMBIGUO)', async () => {
  const c = casa();
  const env = { ...ENV_CLASSICA, ZAPI_OMNI_SECRET: 'teste-omni-999' };
  for (const argv of [['enviar', '--para', NUM, '--texto', 'Oi, tudo bem?'], ['grupos'], ['status']]) {
    const r = await executar(argv, base(c, env, async () => assert.fail('nao pode chamar a rede')));
    assert.equal(r.codigoSaida, 1, argv[0]);
    assert.equal(r.resposta.codigo, 'PROVEDOR_AMBIGUO');
    assert.match(r.resposta.erro, /ZAPI_PROVEDOR com o valor "omni" ou "classica"/);
  }
  // Com a escolha explicita, segue normal.
  const g = fetchGravando();
  const ok = await executar(['enviar', '--para', NUM, '--texto', 'Oi, tudo bem?'], base(c, { ...env, ZAPI_PROVEDOR: 'classica' }, g.fetchImpl));
  assert.equal(ok.codigoSaida, 0);
  assert.match(g.chamadas[0].url, /^https:\/\/api\.z-api\.io\//);
  c.limpar();
});

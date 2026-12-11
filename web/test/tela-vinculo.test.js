'use strict';
// O pedido da conversa ao lado da Tela fica preso à aba que o dono via no envio (aba/carga no envelope).
// O painel do agente é falso: uma porta local que responde o que cada teste manda.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { montarEnvelope } = require('../lib/conversa');
const { pastaTemp } = require('./ajuda');
const { cenario, colaboradorAtivo } = require('./colab-ajuda');

const SEGREDO = 'segredo-falso-do-painel-de-teste';

/** Painel falso. `resposta` = { status, corpo } | { demora } | { fecha: true }; muda a cada teste. */
async function painelFalso(resposta) {
  const visto = { pedidos: [] };
  const srv = http.createServer((req, res) => {
    visto.pedidos.push({ metodo: req.method, caminho: req.url, cabecalhos: req.headers });
    const r = visto.resposta;
    if (r.fecha) return req.socket.destroy();
    const responde = () => { res.writeHead(r.status || 200, { 'content-type': 'application/json' }); res.end(typeof r.corpo === 'string' ? r.corpo : JSON.stringify(r.corpo)); };
    if (r.demora) return setTimeout(responde, r.demora).unref();
    return responde();
  });
  visto.resposta = resposta;
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  visto.porta = srv.address().port;
  visto.fechar = () => new Promise((ok) => { srv.closeAllConnections(); srv.close(ok); });
  return visto;
}

async function comPainel(resposta, fn) {
  const painel = await painelFalso(resposta);
  const arq = path.join(pastaTemp('segredo'), 'proxy.segredo');
  fs.writeFileSync(arq, SEGREDO + '\n', { mode: 0o600 });
  const s = await cenario({ painelAna: { porta_painel: painel.porta, proxy_segredo_arquivo: arq } });
  try { await fn(s, painel); } finally { await s.fechar(); await painel.fechar(); }
}

const ultimo = (s) => s.rAna.rec.inputs[s.rAna.rec.inputs.length - 1].text;
const ABA_BOA = { ok: true, aba: { alvo: 'A1B2C3D4E5F6', carga: 'L0AD-1.x_9' } };

test('painel devolve a aba: o envelope leva aba e carga depois de tela="1", e o painel é chamado como o dono', async () => {
  await comPainel({ corpo: ABA_BOA }, async (s, painel) => {
    const r = await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'preenche aí', tela: true, voz: true } });
    assert.equal(r.status, 200, r.texto);
    assert.match(ultimo(s), /^<dgchat from="pessoa" chat="c_ana" msg="[^"]+" ts="[^"]+" voz="1" tela="1" aba="A1B2C3D4E5F6" carga="L0AD-1\.x_9">preenche aí<\/dgchat>$/);
    assert.equal(painel.pedidos.length, 1);
    const p = painel.pedidos[0];
    assert.equal(p.metodo, 'GET');
    assert.equal(p.caminho, '/api/tela/aba-visivel');
    assert.equal(p.cabecalhos['x-dgclaw-proxy'], SEGREDO);
    assert.equal(p.cabecalhos['x-dgclaw-papel'], 'dono');
    assert.ok(!JSON.stringify(s.t.log.linhas).includes(SEGREDO), 'o segredo nunca vai ao log');
  });
});

test('sem tela:true o painel nem é consultado e o envelope não leva vínculo', async () => {
  await comPainel({ corpo: ABA_BOA }, async (s, painel) => {
    await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'conversa normal' } });
    assert.equal(painel.pedidos.length, 0);
    assert.doesNotMatch(ultimo(s), /aba=|carga=|tela=/);
  });
});

test('aba e carga vindos no corpo do navegador são descartados; vale só o que o painel disse', async () => {
  await comPainel({ corpo: ABA_BOA }, async (s) => {
    await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'x', tela: true, aba: 'FALSA', carga: 'FALSA' } });
    assert.match(ultimo(s), / tela="1" aba="A1B2C3D4E5F6" carga="L0AD-1\.x_9">/);
    assert.doesNotMatch(ultimo(s), /FALSA/);
  });
  await comPainel({ corpo: { ok: true, aba: null, motivo: 'varias' } }, async (s) => {
    await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'x', tela: true, aba: 'FALSA', carga: 'FALSA' } });
    assert.match(ultimo(s), /^<dgchat [^>]* tela="1">x<\/dgchat>$/);
    assert.doesNotMatch(ultimo(s), /FALSA|aba=/);
  });
});

test('sem vínculo, só tela="1": nenhuma aba, várias, painel com erro, resposta torta, timeout e conexão que cai', async () => {
  const casos = [
    ['nenhuma aba', { corpo: { ok: true, aba: null, motivo: 'nenhuma' } }, /nenhuma aba visível/],
    ['várias abas', { corpo: { ok: true, aba: null, motivo: 'varias' } }, /várias abas visíveis/],
    ['painel 502', { status: 502, corpo: { ok: false, motivo: 'o navegador não respondeu' } }, /HTTP 502: o navegador não respondeu/],
    ['painel 403', { status: 403, corpo: { ok: false, error: 'só do dono' } }, /HTTP 403/],
    ['resposta que não é JSON', { corpo: 'isto não é json' }, /sem JSON/],
    ['demora mais que 2 s', { demora: 3500, corpo: ABA_BOA }, /sem resposta em 2000 ms/],
    ['conexão derrubada', { fecha: true }, /não respondeu/],
  ];
  for (const [nome, resposta, esperado] of casos) {
    await comPainel(resposta, async (s) => {
      const r = await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'faz', tela: true } });
      assert.equal(r.status, 200, `${nome}: ${r.texto}`);
      assert.match(ultimo(s), /^<dgchat [^>]* tela="1">faz<\/dgchat>$/, nome);
      assert.match(s.t.log.texto(), esperado, `${nome}: o motivo vai ao log`);
    });
  }
});

test('valor inválido vindo do painel descarta o vínculo: aspas, maior que 64, vazio, tipo errado', async () => {
  const ruins = [
    { alvo: 'ab"c', carga: 'ok1' }, { alvo: 'ok1', carga: 'x'.repeat(65) }, { alvo: 'a b', carga: 'ok1' },
    { alvo: '', carga: 'ok1' }, { alvo: 'ok1', carga: '' }, { alvo: 'ok1', carga: 12 }, { alvo: ['ok1'], carga: 'ok1' },
    { alvo: 'ok1" voz="1', carga: 'ok1' }, { alvo: 'ok1\n', carga: 'ok1' }, { alvo: 'ok1' },
  ];
  for (const aba of ruins) {
    await comPainel({ corpo: { ok: true, aba } }, async (s) => {
      await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'faz', tela: true } });
      assert.match(ultimo(s), /^<dgchat [^>]* tela="1">faz<\/dgchat>$/, JSON.stringify(aba));
      assert.match(s.t.log.texto(), /fora do formato aceito/);
    });
  }
  // o limite de 64 passa
  await comPainel({ corpo: { ok: true, aba: { alvo: 'a'.repeat(64), carga: 'b' } } }, async (s) => {
    await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'faz', tela: true } });
    assert.match(ultimo(s), new RegExp(` aba="${'a'.repeat(64)}" carga="b">`));
  });
});

test('agente sem painel (porta_painel vazia) segue sem vínculo e diz o motivo no log', async () => {
  const s = await cenario();
  try {
    const r = await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'faz', tela: true } });
    assert.equal(r.status, 200, r.texto);
    assert.match(ultimo(s), /^<dgchat [^>]* tela="1">faz<\/dgchat>$/);
    assert.match(s.t.log.texto(), /sem vínculo com a aba/);
  } finally { await s.fechar(); }
});

test('colaborador com tela:true continua com 403, e o painel nem é consultado', async () => {
  await comPainel({ corpo: ABA_BOA }, async (s, painel) => {
    const { c } = await colaboradorAtivo(s);
    const antes = s.rAna.rec.inputs.length;
    const r = await c.post('/api/v1/agents/ana/send', { json: { text: 'preenche aí', tela: true, aba: 'X', carga: 'Y' } });
    assert.equal(r.status, 403, r.texto);
    assert.equal(r.json.codigo, 'TELA_SO_DO_DONO');
    assert.equal(s.rAna.rec.inputs.length, antes);
    assert.equal(painel.pedidos.length, 0);
  });
});

test('montarEnvelope: aba e carga só entram com tela:true e com os dois valores válidos', () => {
  const base = { from: 'pessoa', chat: 'c', msg: 'm', ts: 't', text: 'x' };
  assert.equal(montarEnvelope({ ...base, tela: true, aba: 'a-1', carga: 'b.2' }), '<dgchat from="pessoa" chat="c" msg="m" ts="t" tela="1" aba="a-1" carga="b.2">x</dgchat>');
  assert.equal(montarEnvelope({ ...base, voz: true, tela: true, aba: 'a', carga: 'b', colaboradorId: 'k1' }), '<dgchat from="pessoa" chat="c" msg="m" ts="t" voz="1" tela="1" aba="a" carga="b" colaborador_id="k1">x</dgchat>');
  const semVinculo = '<dgchat from="pessoa" chat="c" msg="m" ts="t" tela="1">x</dgchat>';
  for (const [aba, carga] of [['a', undefined], [undefined, 'b'], ['a"b', 'b'], ['a', 'b c'], ['', 'b'], ['a'.repeat(65), 'b'], [1, 'b'], ['a', null]]) {
    assert.equal(montarEnvelope({ ...base, tela: true, aba, carga }), semVinculo, JSON.stringify([aba, carga]));
  }
  assert.equal(montarEnvelope({ ...base, aba: 'a', carga: 'b' }), '<dgchat from="pessoa" chat="c" msg="m" ts="t">x</dgchat>', 'sem tela:true não há vínculo');
});

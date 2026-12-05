'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { subirWeb, pastaTemp } = require('./ajuda');
const { criarRunnerFalso } = require('./runner-falso');
const { chaveAtividade } = require('../lib/sse');
const http = require('node:http');
const colab = require('./colab-ajuda');

async function cenario(opRunner, { login = true } = {}) {
  const runner = criarRunnerFalso(Object.assign({ agenteId: 'ana1' }, opRunner));
  const porta = await runner.ouvir();
  const agentes = [{ slug: 'ana', nome: 'Ana', tipo: 'agente', runner: `http://127.0.0.1:${porta}`, agente_id: 'ana1', chat_id: 'c_ana', provedor: 'claude', modelo: 'sonnet', transcripts_dir: pastaTemp('tr'), home_host: pastaTemp('home') }];
  const t = await subirWeb({ agentes });
  if (login) await t.login();
  return { t, runner, agente: t.web.registro.obter('ana'), fechar: async () => { await t.fechar(); await runner.fechar(); } };
}
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

test('retidos: a atividade leva id e chegada do pedido retido, e nunca o texto dele', async () => {
  const s = await cenario({ status: 'idle' });
  try {
    const r = await s.t.web.conversa.entregar(s.agente, 'pedido grande', { cru: false, from: 'pessoa' });
    assert.equal(r.status, 200);
    const msg = r.corpo.msg;
    s.runner.opcoes.retidosLista = [{ id: 'aaaa0001', em: 1000, msg, chegou: 'nao' }, { id: 'aaaa0002', em: 2000, msg: null, chegou: 'incerto' }, { id: 'ruim', em: 1, msg: null, chegou: 'nao' }];
    s.runner.opcoes.digitacaoSuspensa = true;
    s.runner.opcoes.naFila = [];
    await espera(2100);            // o estado do runner fica 2 s em cache
    const a = await s.t.web.conversa.atividade(s.agente);
    assert.deepEqual(a.retidos, [{ id: 'aaaa0001', msg, em: 1000, chegou: 'nao' }, { id: 'aaaa0002', msg: null, em: 2000, chegou: 'incerto' }]);
    assert.equal(a.digitacao_suspensa, true);
    assert.equal(JSON.stringify(a).includes('pedido grande'), false, 'o texto do pedido retido não vai para a tela');
    const b = a;
    // O reenvio muda a chave do stream: os outros aparelhos abertos precisam receber.
    const antes = chaveAtividade(Object.assign({}, b, { retidos: [], digitacao_suspensa: false }));
    assert.notEqual(chaveAtividade(b), antes);
    assert.notEqual(chaveAtividade(Object.assign({}, b, { digitacao_suspensa: false })), chaveAtividade(b));
  } finally { await s.fechar(); }
});

test('retidos: runner antigo não inventa retidos nem digitacao_suspensa', async () => {
  const s = await cenario({ status: 'idle' });
  try {
    const r = await s.t.web.conversa.entregar(s.agente, 'segredo do colega', { cru: false, from: 'colaborador', colaboradorId: 'c1' });
    s.runner.opcoes.retidosLista = [{ id: 'aaaa0003', em: 1, msg: r.corpo.msg, chegou: 'incerto' }];
    await espera(2100);
    const a = await s.t.web.conversa.atividade(s.agente);
    assert.equal(a.retidos[0].texto, undefined);
  } finally { await s.fechar(); }
  const antigo = await cenario({ status: 'idle' });
  try {
    const a = await antigo.t.web.conversa.atividade(antigo.agente);
    assert.equal(a.retidos, undefined);
    assert.equal(a.digitacao_suspensa, undefined);
  } finally { await antigo.fechar(); }
});

test('envio: a resposta diz que a mensagem entrou na fila (entrega) e o log não diz "entregue"', async () => {
  const s = await cenario({ status: 'idle' });
  try {
    const r = await s.t.web.conversa.entregar(s.agente, 'oi', { cru: false, from: 'pessoa' });
    assert.equal(r.corpo.entrega, 'na_fila');
    const linhas = s.t.log.texto();
    assert.match(linhas, /Mensagem aceita na fila de ana/);
    assert.doesNotMatch(linhas, /Mensagem entregue a ana/);
  } finally { await s.fechar(); }
});

test('destravar: repassa os ids ao runner como pedidos a DESCARTAR e devolve os descartados (nada é reenviado)', async () => {
  const s = await cenario({ status: 'idle' });
  try {
    const r = await s.t.c.post('/api/v1/agents/ana/destravar', { json: { descartar: ['aaaa0001'], aceitarDuplicar: true, reenviar: ['aaaa0001'] } });
    assert.equal(r.status, 200, r.texto);
    assert.deepEqual(r.json, { ok: true, agente: 'ana', descartados: ['aaaa0001'], estados: { aaaa0001: 'incerto' } });
    assert.deepEqual(s.runner.rec.destravares, [{ descartar: ['aaaa0001'] }], 'só o campo de descarte segue ao runner: campos antigos de reenvio são ignorados');
    const so = await s.t.c.post('/api/v1/agents/ana/destravar', { json: {} });
    assert.equal(so.status, 200, so.texto);
    assert.deepEqual(s.runner.rec.destravares[1], { descartar: [] });
  } finally { await s.fechar(); }
});

test('destravar: ids inválidos são 400 e nada vai ao runner', async () => {
  const s = await cenario({ status: 'idle' });
  try {
    for (const json of [{ descartar: 'aaaa0001' }, { descartar: ['../x'] }, { descartar: ['aaaa0001', 'aaaa0001'] }, { descartar: Array(21).fill('aaaa0001') }]) {
      const r = await s.t.c.post('/api/v1/agents/ana/destravar', { json });
      assert.equal(r.status, 400, JSON.stringify(json).slice(0, 40));
      assert.match(r.json.erro, /descartar/);
    }
    assert.equal(s.runner.rec.destravares.length, 0);
  } finally { await s.fechar(); }
});

test('destravar: runner que recusa (409) volta com motivo e o que fazer; runner antigo (404) volta com mensagem clara', async () => {
  const s = await cenario({ status: 'idle', falhaDestravar: { status: 409, corpo: { success: false, error: 'O terminal está com um diálogo aberto.', howToFix: 'responder o diálogo.', code: 'DIALOGO_ABERTO' } } });
  try {
    const r = await s.t.c.post('/api/v1/agents/ana/destravar', { json: { descartar: ['aaaa0001'] } });
    assert.equal(r.status, 409);
    assert.equal(r.json.codigo, 'DIALOGO_ABERTO');
    assert.match(r.json.erro, /diálogo ou pergunta aberto/);
    assert.doesNotMatch(r.json.erro, /responder o diálogo\./, 'a mensagem é do Web, não o texto que o runner mandou');
    assert.match(r.json.erro, /continuam guardados/);
  } finally { await s.fechar(); }
  const antigo = await cenario({ status: 'idle', semRotaDestravar: true });
  try {
    const r = await antigo.t.c.post('/api/v1/agents/ana/destravar', { json: { descartar: ['aaaa0001'] } });
    assert.equal(r.status, 501);
    assert.match(r.json.erro, /versão antiga/);
    assert.match(r.json.erro, /Reiniciar/);
  } finally { await antigo.fechar(); }
});

test('destravar: sem sessão é recusado e nada vai ao runner', async () => {
  const s = await cenario({ status: 'idle' }, { login: false });
  try {
    const r = await s.t.c.post('/api/v1/agents/ana/destravar', { json: { descartar: ['aaaa0001'] } });
    assert.ok(r.status === 401 || r.status === 403, `status ${r.status}`);
    assert.equal(s.runner.rec.destravares.length, 0);
  } finally { await s.fechar(); }
});

test('colaborador: o stream não leva retidos nem digitacao_suspensa (trazem o texto do dono); o do dono leva', async () => {
  const retidosLista = [{ id: 'aaaa0009', em: 1000, msg: null, chegou: 'incerto' }];
  const s = await colab.cenario({ runnerAna: { retidosLista, digitacaoSuspensa: true } });
  const ler = (cookie) => new Promise((resolve) => {
    let txt = '';
    const req = http.get({ host: '127.0.0.1', port: s.t.porta, path: '/api/v1/agents/ana/stream', headers: { Cookie: cookie, Accept: 'text/event-stream' } }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (d) => { txt += d; });
      setTimeout(() => { req.destroy(); resolve(txt); }, 1200);
    });
    req.on('error', () => undefined);
  });
  const cookieDe = (c) => Object.entries(c.jar).map(([k, v]) => `${k}=${v}`).join('; ');
  try {
    const x = await colab.colaboradorAtivo(s);
    const doDono = await ler(cookieDe(s.dono));
    assert.match(doDono, /event: atividade/);
    assert.match(doDono, /"retidos":\[\{"id":"aaaa0009"/);
    assert.match(doDono, /"digitacao_suspensa":true/);
    const doColab = await ler(cookieDe(x.c));
    assert.match(doColab, /event: atividade/, 'o colaborador recebe a atividade');
    assert.doesNotMatch(doColab, /retidos|digitacao_suspensa|aaaa0009/);
  } finally { await s.fechar(); }
});

test('destravar: código desconhecido, formato errado de sucesso ou texto do runner nunca viram "nada foi feito" nem vazam para a tela', async () => {
  const casos = [
    { status: 409, corpo: { success: false, error: 'TEXTO-LIVRE-DO-RUNNER', code: 'CODIGO_QUE_NAO_CONHECO' } },
    { status: 200, corpo: { success: true, data: { destravado: false } } },
    { status: 500, corpo: 'pagina de erro' },
  ];
  for (const respostaDestravar of casos) {
    const s = await cenario({ status: 'idle', respostaDestravar });
    try {
      const r = await s.t.c.post('/api/v1/agents/ana/destravar', { json: { descartar: ['aaaa0001'] } });
      assert.equal(r.status, 504, r.texto);
      assert.equal(r.json.codigo, 'INCERTO');
      assert.match(r.json.erro, /Não sei se/);
      assert.doesNotMatch(r.json.erro, /Nada foi feito|TEXTO-LIVRE-DO-RUNNER/);
    } finally { await s.fechar(); }
  }
});

test('destravar: a fila que o runner não conseguiu gravar volta com o motivo em português e o código', async () => {
  const s = await cenario({ status: 'idle', respostaDestravar: { status: 503, corpo: { success: false, error: 'x', code: 'FILA_NAO_GRAVADA' } } });
  try {
    const r = await s.t.c.post('/api/v1/agents/ana/destravar', { json: { descartar: ['aaaa0001'] } });
    assert.equal(r.status, 502, r.texto);
    assert.equal(r.json.codigo, 'FILA_NAO_GRAVADA');
    assert.match(r.json.erro, /Os pedidos continuam guardados/);
  } finally { await s.fechar(); }
});

test('destravar: runner fora do ar antes do envio é 503 RUNNER_FORA; conexão que cai depois do envio é "não sei se foi feito"', async () => {
  const s = await cenario({ status: 'idle' });
  try {
    await s.runner.fechar();
    const r = await s.t.c.post('/api/v1/agents/ana/destravar', { json: { descartar: ['aaaa0001'] } });
    assert.ok(r.status === 503 || r.status === 504, r.texto);
    if (r.status === 503) assert.match(r.json.erro, /Nada foi feito/);
    else assert.match(r.json.erro, /Não sei se/);
  } finally { await s.t.fechar(); }
});

test('destravar: ids confirmados pelo runner diferentes dos pedidos (a mais, a menos, outro ou repetido) viram resultado incerto, nunca "reenviado"', async () => {
  const casos = [
    ['bbbb0002'],
    [],
    ['aaaa0001', 'bbbb0002'],
    ['aaaa0001', 'aaaa0001'],
    [7],
  ];
  for (const descartados of casos) {
    const s = await cenario({ status: 'idle', respostaDestravar: { status: 200, corpo: { success: true, data: { destravado: true, descartados } } } });
    try {
      const r = await s.t.c.post('/api/v1/agents/ana/destravar', { json: { descartar: ['aaaa0001'] } });
      assert.equal(r.status, 504, `${JSON.stringify(descartados)}: ${r.texto}`);
      assert.equal(r.json.codigo, 'INCERTO');
      assert.doesNotMatch(r.texto, /descartados/);
    } finally { await s.fechar(); }
  }
  // Sem pedido (só liberar a caixa): o runner não pode confirmar pedido nenhum.
  const s = await cenario({ status: 'idle', respostaDestravar: { status: 200, corpo: { success: true, data: { destravado: true, descartados: ['aaaa0001'] } } } });
  try {
    const r = await s.t.c.post('/api/v1/agents/ana/destravar', { json: {} });
    assert.equal(r.status, 504, r.texto);
  } finally { await s.fechar(); }
});

test('destravar: o estado de entrega de cada descartado vem do runner; só naoEnviado vira "nao", qualquer outro valor ou ausência é "incerto"', async () => {
  const casos = [
    [{ aaaa0001: 'naoEnviado', aaaa0002: 'incerto' }, { aaaa0001: 'nao', aaaa0002: 'incerto' }],
    [{ aaaa0001: 'naoEnviado' }, { aaaa0001: 'nao', aaaa0002: 'incerto' }],
    [{ aaaa0001: 'chegou', aaaa0002: 7 }, { aaaa0001: 'incerto', aaaa0002: 'incerto' }],
    [undefined, { aaaa0001: 'incerto', aaaa0002: 'incerto' }],
    [['naoEnviado'], { aaaa0001: 'incerto', aaaa0002: 'incerto' }],
  ];
  for (const [estados, esperado] of casos) {
    const s = await cenario({ status: 'idle', respostaDestravar: { status: 200, corpo: { success: true, data: { destravado: true, descartados: ['aaaa0001', 'aaaa0002'], estados } } } });
    try {
      const r = await s.t.c.post('/api/v1/agents/ana/destravar', { json: { descartar: ['aaaa0001', 'aaaa0002'] } });
      assert.equal(r.status, 200, r.texto);
      assert.deepEqual(r.json.estados, esperado, JSON.stringify(estados));
    } finally { await s.fechar(); }
  }
});

test('destravar: DESCARTE_INCERTO e FILA_ILEGIVEL do runner não viram sucesso nem "nada foi feito" sem motivo conhecido', async () => {
  for (const code of ['DESCARTE_INCERTO', 'FILA_ILEGIVEL']) {
    const s = await cenario({ status: 'idle', falhaDestravar: { status: 503, corpo: { success: false, error: 'texto do runner', howToFix: 'x', code } } });
    try {
      const r = await s.t.c.post('/api/v1/agents/ana/destravar', { json: { descartar: ['aaaa0001'] } });
      assert.notEqual(r.status, 200, code);
      assert.doesNotMatch(r.texto, /texto do runner/);
      if (code === 'DESCARTE_INCERTO') assert.equal(r.json.codigo, 'INCERTO', 'sem motivo conhecido, o Web trata como resultado incerto');
    } finally { await s.fechar(); }
  }
});

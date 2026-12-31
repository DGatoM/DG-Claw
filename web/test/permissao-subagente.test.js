'use strict';
// Permissão respondida pelo hook: o cartão vem do `pendentePermissao` do runner; a autoria de um pedido de subagente
// é provada pelo lançamento dele na conversa principal.
require('./pasta-temporaria');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { cenario, colaboradorAtivo } = require('./colab-ajuda');
const { pastaTemp } = require('./ajuda');
const { criarSubagentes } = require('../lib/subagente');
const { provaAutoria } = require('../lib/thread');

const TS = '2026-10-12T15:00:00.000Z';
const msg = (n, colab) => ({
  type: 'user', timestamp: TS,
  message: { role: 'user', content: `<dgchat from="${colab ? 'colaborador: Maria (maria@x.com)' : 'pessoa'}" chat="c_ana" msg="m${n}" ts="${TS}"${colab ? ` colaborador_id="${colab}"` : ''}>pedido ${n}</dgchat>` },
});
const uso = (id, nome, input) => ({ type: 'assistant', timestamp: TS, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: nome, input }] } });
const bash = (id, comando) => uso(id, 'Bash', { command: comando || 'echo oi > /tmp/x', description: 'Grava um arquivo' });
const lancamento = (id, nome) => uso(id, nome || 'Agent', { description: 'Tarefa em segundo plano', prompt: 'faz' });
const resultado = (id) => ({ type: 'user', timestamp: TS, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
// resultado do lançamento em segundo plano, como o Claude Code grava na principal
const lancado = (id, agentId) => Object.assign(resultado(id), { toolUseResult: { isAsync: true, status: 'async_launched', agentId: agentId || 'abc123' } });
const pedidoDe = (extra) => Object.assign({ pedido: 'ped-1', toolUseId: 'tuSub', subagentId: 'abc123', ferramenta: 'Bash', titulo: 'Grava um arquivo', comando: 'touch /tmp/do-subagente', pasta: '/home/agente/projeto' }, extra);
// runner novo esperando um pedido (ou, com null, um que ele não identificou)
const novo = (p) => ({ status: 'waiting_input', motivo: 'permissao', pendenteId: p && p.toolUseId, pendentePermissao: p });

const linhaUser = (content, extra) => Object.assign({ type: 'user', timestamp: TS, message: { role: 'user', content } }, extra);
const jsonl = (linhas) => linhas.map((l) => JSON.stringify(l)).join('\n') + '\n';

function arquivos(s) {
  const pasta = path.join(s.trAna, '-home-agente', 'sess-ana-00001', 'subagents');
  fs.mkdirSync(pasta, { recursive: true });
  return { meta: path.join(pasta, 'agent-abc123.meta.json'), conversa: path.join(pasta, 'agent-abc123.jsonl') };
}
const meta = (toolUseId) => JSON.stringify({ agentType: 'general-purpose', description: 'x', toolUseId, spawnDepth: 1 });

/** Colaboradora manda o pedido, o agente lança um subagente e ele para numa permissão. */
async function montar(opcoes) {
  const o = opcoes || {};
  const s = await cenario();
  const x = await colaboradorAtivo(s);
  assert.equal((await x.c.post('/api/v1/agents/ana/send', { json: { text: 'faz em segundo plano' } })).status, 200);
  const principal = o.principal ? o.principal(x.id) : [msg(1, x.id), lancamento('tuAg'), lancado('tuAg')];
  s.escreveTranscript(principal);
  const a = arquivos(s);
  fs.writeFileSync(a.meta, meta('tuAg'));
  fs.writeFileSync(a.conversa, jsonl([linhaUser('faz'), bash('tuSub'), ...(o.noSubagente || [])]));
  Object.assign(s.rAna.opcoes, novo(pedidoDe(o.pedido)));
  s.relogio.t += 3000;
  return { s, x, a };
}

function atividade(s) {
  const cookie = Object.entries(s.dono.jar).map(([k, v]) => `${k}=${v}`).join('; ');
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: s.t.porta, path: '/api/v1/agents/ana/stream', headers: { Cookie: cookie, Accept: 'text/event-stream' } }, (res) => {
      res.setEncoding('utf8');
      let buf = '';
      const fim = setTimeout(() => { req.destroy(); reject(new Error('sem evento de atividade')); }, 5000);
      res.on('data', (d) => {
        buf += d;
        const m = /event: atividade\ndata: (.*)\n/.exec(buf);
        if (m) { clearTimeout(fim); req.destroy(); resolve(JSON.parse(m[1]).agentes.ana); }
      });
    });
    req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
    req.end();
  });
}
const aprova = (c, id) => c.post('/api/v1/agents/ana/permissao', { json: Object.assign({ decisao: 'aprovar', pedido_id: 'ped-1' }, id && { tool_use_id: id }) });
const manda = (c, corpo) => c.post('/api/v1/agents/ana/permissao', { json: Object.assign({ decisao: 'aprovar' }, corpo) });

test('subagente: a atividade mostra o comando que o runner mandou, sem ler o arquivo do subagente', async () => {
  const { s } = await montar();
  try {
    const a = await atividade(s);
    assert.equal(a.alerta, 'permissao');
    assert.equal(a.pedido_id, 'ped-1');
    assert.equal(a.sem_pedido, undefined);
    assert.deepEqual(a.permissao, { id: 'tuSub', ferramenta: 'Bash', titulo: 'Grava um arquivo', comando: 'touch /tmp/do-subagente', pasta: '/home/agente/projeto' });
  } finally { await s.fechar(); }
});

test('principal: o cartão traz o comando do runner, não o palpite do transcript', async () => {
  const s = await cenario();
  try {
    s.escreveTranscript([msg(1), bash('tu1', 'echo primeiro'), bash('tu2', 'echo segundo')]);
    Object.assign(s.rAna.opcoes, novo(pedidoDe({ toolUseId: 'tu1', subagentId: null, comando: 'echo do-runner' })));
    const a = await atividade(s);
    assert.equal(a.permissao.id, 'tu1');
    assert.equal(a.permissao.comando, 'echo do-runner');
  } finally { await s.fechar(); }
});

test('ferramenta fora da trilha, sem pasta: o cartão mostra o que o runner mandou, inteiro', async () => {
  const s = await cenario();
  try {
    s.escreveTranscript([msg(1)]);
    const comando = 'x '.repeat(3000) + '… (cortado)';
    Object.assign(s.rAna.opcoes, novo(pedidoDe({ subagentId: null, ferramenta: 'WebFetch', titulo: 'WebFetch', comando, pasta: null })));
    const a = await atividade(s);
    assert.deepEqual(a.permissao, { id: 'tuSub', ferramenta: 'WebFetch', titulo: 'WebFetch', comando });
  } finally { await s.fechar(); }
});

test('subagente: quem originou o trabalho aprova, e o runner recebe o tool_use_id e o pedido', async () => {
  const { s, x } = await montar();
  try {
    const corpos = [];
    s.rAna.opcoes.aoDecidir = (c) => corpos.push(c);
    const r = await manda(x.c, { tool_use_id: 'tuSub', pedido_id: 'ped-1' });
    assert.equal(r.status, 200, r.texto);
    assert.deepEqual(corpos, [{ decisao: 'aprovar', tool_use_id: 'tuSub', pedido: 'ped-1' }]);
  } finally { await s.fechar(); }
});

test('subagente: outra mensagem da mesma pessoa depois do lançamento não tira a autoria', async () => {
  const { s, x } = await montar({ principal: (id) => [msg(1, id), lancamento('tuAg'), lancado('tuAg'), msg(2, id)] });
  try {
    const r = await aprova(x.c, 'tuSub');
    assert.equal(r.status, 200, r.texto);
  } finally { await s.fechar(); }
});

test('subagente: lançamento pela ferramenta Task também vale', async () => {
  const { s, x } = await montar({ principal: (id) => [msg(1, id), lancamento('tuAg', 'Task'), lancado('tuAg')] });
  try {
    assert.equal((await aprova(x.c, 'tuSub')).status, 200);
  } finally { await s.fechar(); }
});

const AVISO = '<task-notification>\n<task-id>outro999</task-id>\n<status>completed</status>\n</task-notification>';
const retornoDoStop = linhaUser('Stop hook feedback:\n[trava]: responda antes de encerrar', { isMeta: true });
const avisoNaFila = { type: 'queue-operation', operation: 'enqueue', timestamp: TS, content: AVISO };
const avisoAnexo = { type: 'attachment', timestamp: TS, attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: AVISO } };
const avisoUser = linhaUser(AVISO, { origin: { kind: 'task-notification' } });

test('subagente: as linhas automáticas do Claude Code depois do lançamento não tiram a autoria', async () => {
  const { s, x } = await montar({ principal: (id) => [msg(1, id), lancamento('tuAg'), lancado('tuAg'), retornoDoStop, avisoNaFila, avisoAnexo, avisoUser],
    noSubagente: [resultado('tuX'), retornoDoStop, avisoAnexo, avisoUser, linhaUser('This session is being continued', { isCompactSummary: true })] });
  try {
    const r = await aprova(x.c, 'tuSub');
    assert.equal(r.status, 200, r.texto);
  } finally { await s.fechar(); }
});

const depoisDoLancamento = (linha) => ({ principal: (id) => [msg(1, id), lancamento('tuAg'), lancado('tuAg'), linha] });
const recusas = {
  'mensagem de canal depois do lançamento': depoisDoLancamento(linhaUser('<channel source="whatsapp">oi</channel>', { isMeta: true, origin: { kind: 'channel' } })),
  'canal que imita o retorno do hook': depoisDoLancamento(linhaUser('Stop hook feedback: oi', { isMeta: true, origin: { kind: 'channel' } })),
  'mensagem de outra sessão depois do lançamento': depoisDoLancamento(linhaUser('oi', { isMeta: true, origin: { kind: 'peer' } })),
  'pessoa que digita o texto do hook': depoisDoLancamento(linhaUser('Stop hook feedback: oi')),
  'pessoa que digita o aviso de tarefa': depoisDoLancamento(linhaUser(AVISO)),
  'instrução dada direto ao subagente': { noSubagente: [linhaUser('edite o arquivo')] },
  'instrução digitada pelo dono no terminal do subagente (formato medido no 2.1.296)': { noSubagente: [{ type: 'attachment', timestamp: TS, attachment: { type: 'queued_command', isMeta: true, origin: { kind: 'human' }, prompt: 'edite' } }] },
  'instrução ao subagente com origem': { noSubagente: [linhaUser('edite', { isMeta: true, origin: { kind: 'coordinator' } })] },
  'conversa principal cortada no meio de uma linha': { depois: (a) => fs.appendFileSync(path.join(path.dirname(a.meta), '..') + '.jsonl', '{"parentUuid":"x","ty') },
  'conversa do subagente ausente': { depois: (a) => fs.rmSync(a.conversa) },
  'conversa do subagente com linha inválida': { depois: (a) => fs.appendFileSync(a.conversa, '{"type":"user"') },
  'conversa do subagente cortada antes do tipo da linha': { depois: (a) => fs.appendFileSync(a.conversa, '{"parentUuid":"x","ty') },
  'conversa do subagente ainda sem a chamada do pedido': { depois: (a) => fs.writeFileSync(a.conversa, jsonl([linhaUser('faz')])) },
  'conversa do subagente trocada por atalho': { depois: (a) => { fs.renameSync(a.conversa, a.conversa + '.real'); fs.symlinkSync(a.conversa + '.real', a.conversa); } },
  'lançamento motivado pelo fim de outra tarefa': { principal: (id) => [msg(1, id), avisoUser, lancamento('tuAg'), lancado('tuAg')] },
  'trabalho lançado pelo dono': { principal: () => [msg(1), lancamento('tuAg'), lancado('tuAg')] },
  'resultado com outro agentId': { principal: (id) => [msg(1, id), lancamento('tuAg'), lancado('tuAg', 'outro999')] },
  'lançamento sem resultado': { principal: (id) => [msg(1, id), lancamento('tuAg')] },
  'mensagem do dono depois do lançamento': { principal: (id) => [msg(1, id), lancamento('tuAg'), lancado('tuAg'), msg(2)] },
  'mensagem sem envelope depois do lançamento': { principal: (id) => [msg(1, id), lancamento('tuAg'), lancado('tuAg'), { type: 'user', timestamp: TS, message: { role: 'user', content: 'digitado no terminal' } }] },
  'subagente de subagente (o lançamento não está na principal)': { principal: (id) => [msg(1, id), lancamento('tuOutro'), resultado('tuOutro')] },
  'meta.json apontando para um uso que não é Agent nem Task': { principal: (id) => [msg(1, id), bash('tuAg'), lancado('tuAg')] },
  'id do lançamento repetido na principal': { principal: (id) => [msg(1, id), lancamento('tuAg'), lancado('tuAg'), lancamento('tuAg')] },
  'id de subagente com "../"': { pedido: { subagentId: '../../fora' } },
  'meta.json ausente': { depois: (a) => fs.rmSync(a.meta) },
  'meta.json gigante': { depois: (a) => fs.writeFileSync(a.meta, JSON.stringify({ toolUseId: 'tuAg', description: 'x'.repeat(70 * 1024) })) },
  'meta.json inválido': { depois: (a) => fs.writeFileSync(a.meta, '{"toolUseId":') },
  'meta.json apontando para id inexistente': { depois: (a) => fs.writeFileSync(a.meta, meta('tuNaoExiste')) },
  'meta.json sem toolUseId': { depois: (a) => fs.writeFileSync(a.meta, 'null') },
  'meta.json trocado por atalho': { depois: (a) => { fs.renameSync(a.meta, a.meta + '.real'); fs.symlinkSync(a.meta + '.real', a.meta); } },
  'FIFO no lugar do meta.json': { depois: (a) => { fs.rmSync(a.meta); execFileSync('mkfifo', [a.meta]); } },
};
for (const [nome, caso] of Object.entries(recusas)) {
  test(`subagente: 403 para o colaborador com ${nome}; o dono aprova`, async () => {
    const { s, x, a } = await montar(caso);
    try {
      if (caso.depois) caso.depois(a);
      const r = await aprova(x.c, 'tuSub');
      assert.equal(r.status, 403, r.texto);
      assert.equal(s.rAna.rec.permissoes.length, 0);
      assert.equal((await aprova(s.dono, 'tuSub')).status, 200);
    } finally { await s.fechar(); }
  });
}

test('colaborador: id que não é o do pedido aberto é recusado', async () => {
  const { s, x } = await montar();
  try {
    assert.equal((await aprova(x.c, 'tuOutro')).status, 409);
    assert.equal(s.rAna.rec.permissoes.length, 0);
  } finally { await s.fechar(); }
});

test('colaborador sem id recebe 400 que diz o que fazer', async () => {
  const { s, x } = await montar();
  try {
    const r = await aprova(x.c);
    assert.equal(r.status, 400);
    assert.match(r.json.erro, /só o dono do DG Claw pode decidir\. Peça a ele para abrir esta conversa/);
    assert.match(r.json.erro, /"tool_use_id", que vem em "permissao\.id" ou "pergunta\.id"/);
  } finally { await s.fechar(); }
});

test('pedido sem tool_use_id: o cartão vem com o comando e só o dono decide, pelo pedido_id', async () => {
  const { s, x } = await montar({ pedido: { toolUseId: null } });
  try {
    const a = await atividade(s);
    assert.equal(a.permissao.id, null);
    assert.equal(a.permissao.comando, 'touch /tmp/do-subagente');
    assert.equal((await manda(x.c, { pedido_id: 'ped-1' })).status, 400);
    assert.equal((await manda(s.dono, { pedido_id: 'ped-1' })).status, 200);
  } finally { await s.fechar(); }
});

test('pendentePermissao null: sem comando, sem_pedido, e o colaborador não aprova nem nega', async () => {
  const { s, x } = await montar();
  try {
    Object.assign(s.rAna.opcoes, novo(null));
    s.relogio.t += 3000;
    const a = await atividade(s);
    assert.equal(a.alerta, 'permissao');
    assert.equal(a.permissao, null);
    assert.equal(a.pedido_id, null);
    assert.equal(a.sem_pedido, true);
    assert.equal((await manda(x.c, { decisao: 'negar' })).status, 400);
    assert.equal((await manda(x.c, { decisao: 'negar', tool_use_id: 'tuSub' })).status, 409);
    assert.equal(s.rAna.rec.permissoes.length, 0);
    const corpos = [];
    s.rAna.opcoes.aoDecidir = (c) => corpos.push(c);
    assert.equal((await manda(s.dono, { decisao: 'negar' })).status, 200);
    assert.deepEqual(corpos, [{ decisao: 'negar' }]);
  } finally { await s.fechar(); }
});

test('RESPONDER_NO_TERMINAL vira mensagem que oferece negar', async () => {
  const s = await cenario({ runnerAna: { falhaPermissao: { status: 409, corpo: { success: false, error: 'só terminal', code: 'RESPONDER_NO_TERMINAL' } } } });
  try {
    Object.assign(s.rAna.opcoes, novo(null));
    const r = await aprova(s.dono);
    assert.equal(r.status, 409, r.texto);
    assert.equal(r.json.codigo, 'RESPONDER_NO_TERMINAL');
    assert.match(r.json.erro, /não dá para aprovar por aqui\. Você pode negar/);
    assert.doesNotMatch(r.json.erro + r.json.howToFix, /terminal|Sessões/);
  } finally { await s.fechar(); }
});

test('clique com o pedido antigo recebe o 409 do runner', async () => {
  const s = await cenario();
  try {
    Object.assign(s.rAna.opcoes, novo(pedidoDe({ pedido: 'ped-2', toolUseId: 'tu2', subagentId: null })));
    const r = await manda(s.dono, { pedido_id: 'ped-1', tool_use_id: 'tu1' });
    assert.equal(r.status, 409, r.texto);
    assert.match(r.json.erro, /o pedido aberto é outro/);
    assert.equal(s.rAna.rec.permissoes.length, 0);
  } finally { await s.fechar(); }
});

test('runner antigo, sem pendentePermissao: o último sem resultado, como antes; o dono aprova sem id', async () => {
  const s = await cenario();
  try {
    s.escreveTranscript([msg(1), bash('tu1'), bash('tu2')]);
    Object.assign(s.rAna.opcoes, { status: 'waiting_input', motivo: 'permissao' });
    const a = await atividade(s);
    assert.equal(a.permissao.id, 'tu2');
    assert.ok(!('pedido_id' in a) && !('sem_pedido' in a));
    assert.equal((await manda(s.dono, {})).status, 200);
    assert.deepEqual(s.rAna.rec.permissaoIds, [null]);
  } finally { await s.fechar(); }
});

test('stream: dois pedidos seguidos com a mesma descrição geram dois eventos', async () => {
  const s = await cenario();
  let req;
  try {
    s.escreveTranscript([msg(1)]);
    Object.assign(s.rAna.opcoes, novo(pedidoDe({ subagentId: null })));
    const cookie = Object.entries(s.dono.jar).map(([k, v]) => `${k}=${v}`).join('; ');
    const vistos = await new Promise((resolve, reject) => {
      const lista = [];
      const fim = setTimeout(() => reject(new Error(`só vieram ${lista.length} eventos de permissão`)), 5000);
      req = http.request({ host: '127.0.0.1', port: s.t.porta, path: '/api/v1/agents/ana/stream', headers: { Cookie: cookie, Accept: 'text/event-stream' } }, (res) => {
        res.setEncoding('utf8');
        let buf = '';
        res.on('data', (d) => {
          buf += d;
          const blocos = buf.split('\n\n');
          buf = blocos.pop();
          for (const bloco of blocos) {
            const m = /event: atividade\ndata: (.*)/.exec(bloco);
            const a = m && JSON.parse(m[1]).agentes.ana;
            if (!a || a.alerta !== 'permissao') continue;
            lista.push(a);
            if (lista.length === 1) { s.rAna.opcoes.pendentePermissao = pedidoDe({ pedido: 'ped-2', subagentId: null }); s.relogio.t += 3000; }
            if (lista.length === 2) { clearTimeout(fim); resolve(lista); }
          }
        });
      });
      req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
      req.end();
    });
    assert.equal(vistos[0].detalhe, vistos[1].detalhe);
    assert.deepEqual(vistos.map((a) => a.pedido_id), ['ped-1', 'ped-2']);
  } finally { if (req) req.destroy(); await s.fechar(); }
});

test('permissão: o pedido_id vai ao runner como "pedido"; sem ele o runner recusa e o Web não preenche', async () => {
  const s = await cenario();
  try {
    Object.assign(s.rAna.opcoes, novo(pedidoDe({ subagentId: null })));
    const corpos = [];
    s.rAna.opcoes.aoDecidir = (corpo) => corpos.push(corpo);
    assert.equal((await manda(s.dono, { pedido_id: 'ped-1' })).status, 200);
    const sem = await manda(s.dono, { tool_use_id: 'tuSub' });
    assert.equal(sem.status, 409, sem.texto);
    assert.equal(sem.json.codigo, 'PEDIDO_NAO_INFORMADO');
    assert.deepEqual(corpos, [{ decisao: 'aprovar', pedido: 'ped-1' }, { decisao: 'aprovar', tool_use_id: 'tuSub' }]);
    assert.equal(s.rAna.rec.permissoes.length, 1);
    for (const ruim of [5, {}, '', 'x'.repeat(101)]) assert.equal((await manda(s.dono, { pedido_id: ruim })).status, 400, JSON.stringify(ruim));
  } finally { await s.fechar(); }
});

test('permissão: PEDIDO_NAO_INFORMADO pede para atualizar a página', async () => {
  const s = await cenario({ runnerAna: { falhaPermissao: { status: 409, corpo: { success: false, error: 'sem pedido', code: 'PEDIDO_NAO_INFORMADO' } } } });
  try {
    Object.assign(s.rAna.opcoes, novo(pedidoDe({ subagentId: null })));
    const r = await manda(s.dono, {});
    assert.equal(r.status, 409, r.texto);
    assert.equal(r.json.codigo, 'PEDIDO_NAO_INFORMADO');
    assert.match(r.json.erro, /Atualize a página/);
  } finally { await s.fechar(); }
});

const vinculos = {
  'resultado do lançamento cita o subagente': [true, (id) => [msg(1, id), lancamento('tuAg'), lancado('tuAg')]],
  'resultado do lançamento cita outro subagente': [false, (id) => [msg(1, id), lancamento('tuAg'), lancado('tuAg', 'outro999')]],
  'resultado do lançamento sem agentId': [false, (id) => [msg(1, id), lancamento('tuAg'), resultado('tuAg')]],
  'primeiro plano, sem resultado ainda': [false, (id) => [msg(1, id), lancamento('tuAg')]],
};
for (const [nome, [vale, principal]] of Object.entries(vinculos)) {
  test(`autoria do lançamento: ${nome} => ${vale ? 'é dele' : 'só o dono'}`, () => {
    const arquivo = path.join(pastaTemp('tr'), 'sess.jsonl');
    fs.writeFileSync(arquivo, jsonl(principal('col1')));
    assert.equal(provaAutoria(arquivo, 'tuAg', 'c_ana', 'abc123'), vale ? 'col1' : null);
  });
}

test('meta.json: pasta do meio trocada por atalho entre a conferência e a abertura: nada é lido', (t) => {
  const raiz = fs.realpathSync(pastaTemp('tr'));
  const sessao = path.join(raiz, 'sess');
  for (const pasta of ['subagents', 'outra']) {
    fs.mkdirSync(path.join(sessao, pasta), { recursive: true });
    fs.writeFileSync(path.join(sessao, pasta, 'agent-abc123.meta.json'), meta('tuAg'));
  }
  const avisos = [];
  const sub = criarSubagentes({ avisaUmaVez: (chave, nivel, texto) => avisos.push(texto) });
  const agente = { slug: 'ana', nome: 'Ana', transcripts_dir: raiz };
  const ler = () => sub.lancamento(agente, path.join(raiz, 'sess.jsonl'), 'abc123');
  assert.equal(ler(), 'tuAg', 'sem a troca, lê');
  const abrir = fs.openSync;
  t.mock.method(fs, 'openSync', (caminho, ...resto) => {
    fs.renameSync(path.join(sessao, 'subagents'), path.join(sessao, 'antiga'));
    fs.symlinkSync(path.join(sessao, 'outra'), path.join(sessao, 'subagents'));
    return abrir(caminho, ...resto);
  });
  const leituras = t.mock.method(fs, 'readSync');
  assert.equal(ler(), null);
  assert.equal(leituras.mock.callCount(), 0);
  assert.match(avisos.join('\n'), /não é o que foi conferido/);
});

test('meta.json inválido: o log não traz o conteúdo do arquivo', () => {
  const raiz = fs.realpathSync(pastaTemp('tr'));
  fs.mkdirSync(path.join(raiz, 'sess', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(raiz, 'sess', 'subagents', 'agent-abc123.meta.json'), 'SEGREDO-DO-CLIENTE');
  const avisos = [];
  const sub = criarSubagentes({ avisaUmaVez: (chave, nivel, texto) => avisos.push(texto) });
  assert.equal(sub.lancamento({ slug: 'ana', nome: 'Ana', transcripts_dir: raiz }, path.join(raiz, 'sess.jsonl'), 'abc123'), null);
  assert.match(avisos.join('\n'), /não é um JSON válido/);
  assert.doesNotMatch(avisos.join('\n'), /SEGREDO/);
});

// ── tela ──
function telaDoCartao(colab) {
  const fonte = fs.readFileSync(path.join(__dirname, '../public/conversa.js'), 'utf8');
  const bloco = fonte.slice(fonte.indexOf('const TR = window.DGTrilha;'), fonte.indexOf('/* ── Cartão "O agente fez uma pergunta'));
  const no = () => ({
    filhos: [], textContent: '', className: '', disabled: false, ouvintes: {},
    appendChild(f) { this.filhos.push(f); }, addEventListener(t, f) { this.ouvintes[t] = f; }, setAttribute() {}, classList: { add() {}, remove() {} },
  });
  const cartao = no();
  Object.defineProperty(cartao, 'textContent', { set() { this.filhos = []; }, get() { return ''; } });
  const envios = [];
  const ctx = vm.createContext({
    window: { DGTrilha: require('../public/trilha-tela'), atividadeFoto: null },
    $: () => cartao, document: { createElement: no }, AGENTE: { id: 'ana', nome: 'Ana' }, API: '/api', NA_TELA: false, streamAberto: true,
    api: (u, o) => new Promise((ok, falha) => { envios.push({ corpo: o.body, ok, falha }); }), COLAB: !!colab,
  });
  vm.runInContext(bloco, ctx);
  const foto = (a) => { ctx.window.atividadeFoto = { agentes: { ana: Object.assign({ alerta: 'permissao', desde: 1 }, a) } }; };
  // `pedido` é o pedido_id (undefined: runner antigo); `comando` é o que vem em permissao
  const pede = (pedido, comando = pedido, pasta) => { foto({ pedido_id: pedido, permissao: { id: 'tu-' + comando, ferramenta: 'Bash', titulo: 't', comando, pasta } }); ctx.pcSincroniza(); };
  const semPedido_ = () => { foto({ pedido_id: null, permissao: null, sem_pedido: true }); ctx.pcSincroniza(); };
  const achar = (n, classe) => (n.className.includes(classe) ? n : n.filhos.map((f) => achar(f, classe)).find(Boolean));
  const tudo = (n) => [n, ...n.filhos.flatMap(tudo)];
  return {
    pede, pasta: () => achar(cartao, 'pc-pasta'), semPedido: semPedido_, foto, envios, ctx, texto: () => achar(cartao, 'pc-pedido').textContent,
    textos: () => tudo(cartao).map((n) => n.textContent).join(' '), nos: () => tudo(cartao),
    botao: () => achar(cartao, 'pc-aprova'), nega: () => achar(cartao, 'pc-nega'), erro: () => achar(cartao, 'pc-erro'),
  };
}
const passo = () => new Promise((r) => setImmediate(r));

test('tela: dois pedidos seguidos reabilitam os botões e limpam o erro', async () => {
  const t = telaDoCartao();
  t.pede('ped-1', 'ls');
  t.botao().ouvintes.click();
  t.envios[0].ok(); await passo();
  assert.equal(t.botao().disabled, true);
  t.pede('ped-2', 'ls');
  assert.equal(t.botao().disabled, false);
  t.botao().ouvintes.click();
  t.envios[1].falha(new Error('sem rede')); await passo();
  assert.ok(t.erro());
  t.pede('ped-3', 'ls');
  assert.equal(t.erro(), undefined);
});

test('tela: pedido que só o dono decide aparece sem botões para o colaborador', () => {
  const colab = telaDoCartao(true);
  colab.foto({ pedido_id: 'ped-1', permissao: null }); colab.ctx.pcSincroniza();
  assert.equal(colab.botao(), undefined);
  assert.equal(colab.nega(), undefined);
  assert.match(colab.textos(), /Peça ao dono para responder/);
  const dono = telaDoCartao();
  dono.foto({ pedido_id: 'ped-1', permissao: { id: null, ferramenta: 'mcp__loja__x', titulo: 't', comando: 'c' } }); dono.ctx.pcSincroniza();
  assert.ok(dono.botao() && dono.nega());
});

test('tela: resposta que chega depois de o pedido mudar não desativa o cartão novo', async () => {
  const t = telaDoCartao();
  t.pede('ped-1');
  t.botao().ouvintes.click();
  t.pede('ped-2');
  t.envios[0].ok(); await passo();
  assert.equal(t.botao().disabled, false);
});

test('tela: envia o pedido_id desenhado no clique, mesmo que a atividade já traga outro', () => {
  const t = telaDoCartao();
  t.pede('ped-1', 'a');
  const clica = t.botao().ouvintes.click;
  t.foto({ pedido_id: 'ped-2', permissao: null });
  clica();
  assert.deepEqual({ ...t.envios[0].corpo }, { decisao: 'aprovar', tool_use_id: 'tu-a', pedido_id: 'ped-1' });
});

test('tela: runner antigo não manda pedido_id', async () => {
  const t = telaDoCartao();
  t.pede(undefined, 'a');
  t.botao().ouvintes.click();
  assert.deepEqual({ ...t.envios[0].corpo }, { decisao: 'aprovar', tool_use_id: 'tu-a' });
});

test('tela: sem pedido, o dono só nega, sem pedido_id, e o erro aparece', async () => {
  const t = telaDoCartao();
  t.pede('ped-1');
  t.semPedido();
  assert.equal(t.botao(), undefined);
  assert.match(t.textos(), /Ana parou num pedido de permissão que o painel não conseguiu identificar\. Você pode negar/);
  t.nega().ouvintes.click();
  assert.deepEqual({ ...t.envios[0].corpo }, { decisao: 'negar' });
  t.envios[0].falha(new Error('espere 3 s')); await passo();
  assert.match(t.erro().textContent, /espere 3 s/);
  t.pede('ped-2');
  assert.ok(t.botao(), 'o pedido seguinte volta com os dois botões');
});

test('tela: sem pedido, o colaborador não vê botão', () => {
  const t = telaDoCartao(true);
  t.semPedido();
  assert.equal(t.botao(), undefined);
  assert.equal(t.nega(), undefined);
  assert.match(t.textos(), /Peça ao dono para responder\./);
});

test('tela: HTML no comando e na pasta aparece como texto, e sem pasta não há linha', () => {
  const t = telaDoCartao();
  const html = '<img src=x onerror=alert(1)>';
  t.pede('ped-1', html, html);
  assert.equal(t.texto(), 'Bash: ' + html);
  assert.equal(t.pasta().textContent, 'Pasta: ' + html);
  assert.ok(t.nos().every((n) => !('innerHTML' in n)));
  t.pede('ped-2', 'ls');
  assert.equal(t.pasta(), undefined);
});

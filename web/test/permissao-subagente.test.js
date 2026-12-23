'use strict';
// Permissão pedida por um subagente: o tool_use fica em <sessão>/subagents/agent-<id>.jsonl, não na conversa principal.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { cenario, colaboradorAtivo } = require('./colab-ajuda');

const TS = '2026-10-12T15:00:00.000Z';
const msg = (n, colab) => ({
  type: 'user', timestamp: TS,
  message: { role: 'user', content: `<dgchat from="${colab ? 'colaborador: Maria (maria@x.com)' : 'pessoa'}" chat="c_ana" msg="m${n}" ts="${TS}"${colab ? ` colaborador_id="${colab}"` : ''}>pedido ${n}</dgchat>` },
});
const uso = (id, nome, input) => ({ type: 'assistant', timestamp: TS, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: nome, input }] } });
const bash = (id, comando) => uso(id, 'Bash', { command: comando || 'echo oi > /tmp/x', description: 'Grava um arquivo' });
const lancamento = (id) => uso(id, 'Agent', { description: 'Tarefa em segundo plano', prompt: 'faz' });
const resultado = (id) => ({ type: 'user', timestamp: TS, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
const lado = (l) => Object.assign({ isSidechain: true, agentId: 'abc123' }, l);
const doSubagente = () => [lado({ type: 'user', timestamp: TS, message: { role: 'user', content: 'faz' } }), lado(bash('tuSub', 'touch /tmp/do-subagente'))];
const jsonl = (linhas) => linhas.map((l) => JSON.stringify(l)).join('\n') + '\n';

function arquivos(s, id) {
  const pasta = path.join(s.trAna, '-home-agente', 'sess-ana-00001', 'subagents');
  fs.mkdirSync(pasta, { recursive: true });
  return { pasta, jsonl: path.join(pasta, `agent-${id || 'abc123'}.jsonl`), meta: path.join(pasta, `agent-${id || 'abc123'}.meta.json`) };
}
const meta = (toolUseId) => JSON.stringify({ agentType: 'general-purpose', description: 'x', toolUseId, spawnDepth: 1 });

/** Colaboradora manda o pedido, o agente lança um subagente e ele para numa permissão. */
async function montar(opcoes) {
  const o = opcoes || {};
  const s = await cenario();
  const x = await colaboradorAtivo(s);
  assert.equal((await x.c.post('/api/v1/agents/ana/send', { json: { text: 'faz em segundo plano' } })).status, 200);
  const principal = o.principal ? o.principal(x.id) : [msg(1, x.id), lancamento('tuAg'), resultado('tuAg')];
  s.escreveTranscript(principal);
  const a = arquivos(s);
  fs.writeFileSync(a.jsonl, jsonl(o.sub || doSubagente()));
  fs.writeFileSync(a.meta, meta('tuAg'));
  Object.assign(s.rAna.opcoes, { status: 'waiting_input', motivo: 'permissao', pendenteId: 'tuSub', pendenteSubagente: 'abc123' });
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
const aprova = (c, id) => c.post('/api/v1/agents/ana/permissao', { json: id ? { decisao: 'aprovar', tool_use_id: id } : { decisao: 'aprovar' } });

test('subagente: a atividade mostra o pedido dele, com id, ferramenta e comando', async () => {
  const { s } = await montar();
  try {
    const a = await atividade(s);
    assert.equal(a.alerta, 'permissao');
    assert.deepEqual(a.permissao, { id: 'tuSub', ferramenta: 'Bash', titulo: 'Grava um arquivo', comando: 'touch /tmp/do-subagente' });
  } finally { await s.fechar(); }
});

test('subagente: quem originou o trabalho aprova, e o runner recebe o tool_use_id dele', async () => {
  const { s, x } = await montar();
  try {
    const r = await aprova(x.c, 'tuSub');
    assert.equal(r.status, 200, r.texto);
    assert.deepEqual(s.rAna.rec.permissaoIds, ['tuSub']);
  } finally { await s.fechar(); }
});

test('subagente: outra mensagem da mesma pessoa depois do lançamento não tira a autoria', async () => {
  const { s, x } = await montar({ principal: (id) => [msg(1, id), lancamento('tuAg'), resultado('tuAg'), msg(2, id)] });
  try {
    const r = await aprova(x.c, 'tuSub');
    assert.equal(r.status, 200, r.texto);
    assert.deepEqual(s.rAna.rec.permissaoIds, ['tuSub']);
  } finally { await s.fechar(); }
});

const recusas = {
  'trabalho lançado pelo dono': { principal: () => [msg(1), lancamento('tuAg'), resultado('tuAg')] },
  'mensagem do dono depois do lançamento': { principal: (id) => [msg(1, id), lancamento('tuAg'), resultado('tuAg'), msg(2)] },
  'mensagem sem envelope depois do lançamento': { principal: (id) => [msg(1, id), lancamento('tuAg'), resultado('tuAg'), { type: 'user', timestamp: TS, message: { role: 'user', content: 'digitado no terminal' } }] },
  'subagente de subagente (o lançamento não está na principal)': { principal: (id) => [msg(1, id), lancamento('tuOutro'), resultado('tuOutro')] },
  'meta.json ausente': { depois: (a) => fs.rmSync(a.meta) },
  'meta.json gigante': { depois: (a) => fs.writeFileSync(a.meta, JSON.stringify({ toolUseId: 'tuAg', description: 'x'.repeat(70 * 1024) })) },
  'meta.json inválido': { depois: (a) => fs.writeFileSync(a.meta, '{"toolUseId":') },
  'meta.json apontando para id inexistente': { depois: (a) => fs.writeFileSync(a.meta, meta('tuNaoExiste')) },
  'meta.json sem toolUseId': { depois: (a) => fs.writeFileSync(a.meta, 'null') },
  'meta.json trocado por atalho': { depois: (a) => { fs.renameSync(a.meta, a.meta + '.real'); fs.symlinkSync(a.meta + '.real', a.meta); } },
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

/** O arquivo do subagente não serve: sem detalhe na atividade, 409 para o colaborador, e o Web não trava. */
async function semPedido(estraga, opcoes) {
  const { s, x, a } = await montar(opcoes);
  try {
    if (estraga) estraga(a, s);
    assert.equal((await atividade(s)).permissao, null);
    assert.equal((await aprova(x.c, 'tuSub')).status, 409);
    assert.equal(s.rAna.rec.permissoes.length, 0);
  } finally { await s.fechar(); }
}

test('subagente: jsonl trocado por atalho não é lido', () => semPedido((a) => { fs.renameSync(a.jsonl, a.jsonl + '.real'); fs.symlinkSync(a.jsonl + '.real', a.jsonl); }));
test('subagente: id com "../" não sai da pasta', () => semPedido((a, s) => {
  fs.writeFileSync(path.join(s.trAna, '-home-agente', 'fora.jsonl'), jsonl(doSubagente()));
  s.rAna.opcoes.pendenteSubagente = '../../fora';
}));
test('subagente: FIFO no lugar do arquivo não trava', () => semPedido((a) => { fs.rmSync(a.jsonl); execFileSync('mkfifo', [a.jsonl]); }));
test('subagente: pedido que já tem resultado é null', () => semPedido(null, { sub: [...doSubagente(), lado(resultado('tuSub'))] }));
test('subagente: linha quebrada que cita o pedido deixa em dúvida (null)', () => semPedido((a) => fs.appendFileSync(a.jsonl, '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"tuSub"')));
test('subagente: arquivo ausente não cai no palpite da conversa principal', () => semPedido((a) => fs.rmSync(a.jsonl), { principal: (id) => [msg(1, id), lancamento('tuAg'), bash('tuPrincipal')] }));

test('principal: com dois pedidos abertos, vale o pendenteId do runner, não o mais recente', async () => {
  const s = await cenario();
  try {
    s.escreveTranscript([msg(1), bash('tu1', 'echo primeiro'), bash('tu2', 'echo segundo')]);
    Object.assign(s.rAna.opcoes, { status: 'waiting_input', motivo: 'permissao', pendenteId: 'tu1', pendenteSubagente: null });
    assert.equal((await atividade(s)).permissao.id, 'tu1');
  } finally { await s.fechar(); }
});

test('runner antigo, sem os campos: o último sem resultado, como antes; o dono aprova sem id', async () => {
  const s = await cenario();
  try {
    s.escreveTranscript([msg(1), bash('tu1'), bash('tu2')]);
    Object.assign(s.rAna.opcoes, { status: 'waiting_input', motivo: 'permissao' });
    assert.equal((await atividade(s)).permissao.id, 'tu2');
    assert.equal((await aprova(s.dono)).status, 200);
    assert.deepEqual(s.rAna.rec.permissaoIds, [null]);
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

// ── tela ──
function telaDoCartao() {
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
    window: { DGTrilha: { descricaoPedido: (p) => String(p && p.comando) }, atividadeFoto: null },
    $: () => cartao, document: { createElement: no }, AGENTE: { id: 'ana', nome: 'Ana' }, API: '/api', NA_TELA: false, streamAberto: true,
    api: (u, o) => new Promise((ok, falha) => { envios.push({ corpo: o.body, ok, falha }); }),
  });
  vm.runInContext(bloco, ctx);
  const pede = (id) => { ctx.window.atividadeFoto = { agentes: { ana: { alerta: 'permissao', desde: 1, permissao: id ? { id, comando: id } : null } } }; ctx.pcSincroniza(); };
  const achar = (n, classe) => (n.className.includes(classe) ? n : n.filhos.map((f) => achar(f, classe)).find(Boolean));
  return { pede, envios, botao: () => achar(cartao, 'pc-aprova'), erro: () => achar(cartao, 'pc-erro') };
}
const passo = () => new Promise((r) => setImmediate(r));

test('tela: pedido novo com o cartão aberto reabilita os botões e limpa o erro', async () => {
  const t = telaDoCartao();
  t.pede('tu1');
  t.botao().ouvintes.click();
  t.envios[0].ok(); await passo();
  assert.equal(t.botao().disabled, true);
  t.pede('tu2');
  assert.equal(t.botao().disabled, false);
  t.botao().ouvintes.click();
  t.envios[1].falha(new Error('sem rede')); await passo();
  assert.ok(t.erro());
  t.pede('tu3');
  assert.equal(t.erro(), undefined);
});

test('tela: resposta que chega depois de o pedido mudar não desativa o cartão novo', async () => {
  const t = telaDoCartao();
  t.pede('tu1');
  t.botao().ouvintes.click();
  t.pede('tu2');
  t.envios[0].ok(); await passo();
  assert.equal(t.botao().disabled, false);
});

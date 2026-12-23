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
const { pastaTemp } = require('./ajuda');
const { criarSubagentes } = require('../lib/subagente');

const TS = '2026-10-12T15:00:00.000Z';
const msg = (n, colab) => ({
  type: 'user', timestamp: TS,
  message: { role: 'user', content: `<dgchat from="${colab ? 'colaborador: Maria (maria@x.com)' : 'pessoa'}" chat="c_ana" msg="m${n}" ts="${TS}"${colab ? ` colaborador_id="${colab}"` : ''}>pedido ${n}</dgchat>` },
});
const uso = (id, nome, input) => ({ type: 'assistant', timestamp: TS, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: nome, input }] } });
const bash = (id, comando) => uso(id, 'Bash', { command: comando || 'echo oi > /tmp/x', description: 'Grava um arquivo' });
const lancamento = (id, nome) => uso(id, nome || 'Agent', { description: 'Tarefa em segundo plano', prompt: 'faz' });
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
const esperando = (extra) => Object.assign({ status: 'waiting_input', motivo: 'permissao' }, extra);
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
  'meta.json apontando para um uso que não é Agent nem Task': { principal: (id) => [msg(1, id), bash('tuAg'), resultado('tuAg')] },
  'id do lançamento repetido na principal': { principal: (id) => [msg(1, id), lancamento('tuAg'), resultado('tuAg'), lancamento('tuAg')] },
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

test('subagente: lançamento pela ferramenta Task também vale', async () => {
  const { s, x } = await montar({ principal: (id) => [msg(1, id), lancamento('tuAg', 'Task'), resultado('tuAg')] });
  try {
    assert.equal((await aprova(x.c, 'tuSub')).status, 200);
  } finally { await s.fechar(); }
});

test('subagente: mesmo id com input diferente é dúvida', () => semPedido(null, { sub: [...doSubagente(), lado(bash('tuSub', 'rm -rf /tmp/outro'))] }));
test('subagente: mesmo id com nome diferente é dúvida', () => semPedido(null, { sub: [...doSubagente(), lado(uso('tuSub', 'Write', { command: 'touch /tmp/do-subagente', description: 'Grava um arquivo' }))] }));

test('subagente: a mesma linha repetida continua valendo', async () => {
  const { s } = await montar({ sub: [...doSubagente(), doSubagente()[1]] });
  try {
    assert.equal((await atividade(s)).permissao.id, 'tuSub');
  } finally { await s.fechar(); }
});

test('subagente: pasta do meio trocada por atalho entre a conferência e a abertura: nada é lido', (t) => {
  const raiz = fs.realpathSync(pastaTemp('tr'));
  const sessao = path.join(raiz, 'sess');
  for (const pasta of ['subagents', 'outra']) {
    fs.mkdirSync(path.join(sessao, pasta), { recursive: true });
    fs.writeFileSync(path.join(sessao, pasta, 'agent-abc123.jsonl'), jsonl(doSubagente()));
  }
  const avisos = [];
  const sub = criarSubagentes({ avisaUmaVez: (chave, nivel, texto) => avisos.push(texto) });
  const agente = { slug: 'ana', nome: 'Ana', transcripts_dir: raiz };
  const ler = () => sub.pendente(agente, path.join(raiz, 'sess.jsonl'), 'abc123', 'tuSub');
  assert.equal(ler().id, 'tuSub', 'sem a troca, lê');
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

test('runner novo com pendenteSubagente null e pendenteId null: sem palpite', async () => {
  const s = await cenario();
  try {
    s.escreveTranscript([msg(1), bash('tu1')]);
    Object.assign(s.rAna.opcoes, esperando({ pendenteId: null, pendenteSubagente: null }));
    const a = await atividade(s);
    assert.equal(a.alerta, 'permissao');
    assert.equal(a.permissao, null);
    assert.equal(a.pedido_id, null);
  } finally { await s.fechar(); }
});

test('atividade: pedido_id é o do runner, mesmo sem detalhe; no runner antigo é o permissao.id', async () => {
  const s = await cenario();
  try {
    s.escreveTranscript([msg(1), bash('tu1')]);
    Object.assign(s.rAna.opcoes, esperando());
    assert.equal((await atividade(s)).pedido_id, 'tu1');
    Object.assign(s.rAna.opcoes, { pendenteId: 'tuForaDoTranscript', pendenteSubagente: null });
    s.relogio.t += 3000;
    const a = await atividade(s);
    assert.equal(a.permissao, null);
    assert.equal(a.pedido_id, 'tuForaDoTranscript');
  } finally { await s.fechar(); }
});

test('stream: dois pedidos seguidos com a mesma descrição geram dois eventos', async () => {
  const s = await cenario();
  let req;
  try {
    s.escreveTranscript([msg(1), bash('tu1'), bash('tu2')]);
    Object.assign(s.rAna.opcoes, esperando({ pendenteId: 'tu1', pendenteSubagente: null }));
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
            if (lista.length === 1) { s.rAna.opcoes.pendenteId = 'tu2'; s.relogio.t += 3000; }
            if (lista.length === 2) { clearTimeout(fim); resolve(lista); }
          }
        });
      });
      req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
      req.end();
    });
    assert.equal(vistos[0].detalhe, vistos[1].detalhe);
    assert.deepEqual(vistos.map((a) => a.pedido_id), ['tu1', 'tu2']);
  } finally { if (req) req.destroy(); await s.fechar(); }
});

test('decisão repetida: o 409 do runner vira uma mensagem clara', async () => {
  const s = await cenario({ runnerAna: { falhaPermissao: { status: 409, corpo: { success: false, error: 'já respondida', code: 'PERMISSAO_JA_RESPONDIDA' } } } });
  try {
    Object.assign(s.rAna.opcoes, esperando());
    const r = await aprova(s.dono, 'tu1');
    assert.equal(r.status, 409, r.texto);
    assert.equal(r.json.codigo, 'PERMISSAO_JA_RESPONDIDA');
    assert.match(r.json.erro, /acabou de ser respondido.*Nada foi digitado/);
    assert.match(r.json.howToFix, /10 segundos/);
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
  // `pedido` é o pedido_id; `id` é o permissao.id (null: o cartão sem detalhe)
  const pede = (pedido, id = pedido) => { ctx.window.atividadeFoto = { agentes: { ana: { alerta: 'permissao', desde: 1, pedido_id: pedido, permissao: id ? { id, comando: id } : null } } }; ctx.pcSincroniza(); };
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

for (const [nome, antes, depois] of [['de um id para null', 'tu1', null], ['de null para um id', null, 'tu2']]) {
  test(`tela: pedido_id muda ${nome} e o cartão recomeça`, async () => {
    const t = telaDoCartao();
    t.pede(antes);
    t.botao().ouvintes.click();
    t.envios[0].ok(); await passo();
    assert.equal(t.botao().disabled, true);
    t.pede(depois);
    assert.equal(t.botao().disabled, false);
  });
}

test('tela: o tool_use_id enviado é o permissao.id, nunca o pedido_id', () => {
  const t = telaDoCartao();
  t.pede('tu1', null);
  t.botao().ouvintes.click();
  assert.deepEqual({ ...t.envios[0].corpo }, { decisao: 'aprovar' });
});

'use strict';
// Modo Resultados: marcas, marcação retroativa, lista do dia, preferências das bolinhas, citação no campo e quem vê os avisos antigos.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { marcar, criarAlertas, aplicarMarcas } = require('../lib/alertas');
const { criarPrefsBolinhas } = require('../lib/prefs-bolinhas');
const { subirWeb, pastaTemp } = require('./ajuda');
const { criarRunnerFalso } = require('./runner-falso');
const { cenario: cenarioColab, colaboradorAtivo } = require('./colab-ajuda');

const TZ = 'America/Sao_Paulo';
const diaIso = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
const DIA = 86400000;

// ── prefixos ────────────────────────────────────────────────────────────────
test('prefixos: os novos e os antigos viram marca e mantêm alerta; dono e comando nunca são marcados', () => {
  const casos = [
    ['[RESULTADO] Pronto', 'resultado', 'entrega', 'Pronto'],
    ['[PRECISA DE VOCÊ] Autoriza?', 'precisa_de_voce', 'pedido', 'Autoriza?'],
    ['[PRECISA DE VOCE]\nAutoriza?', 'precisa_de_voce', 'pedido', 'Autoriza?'],
    ['[PRECISA_DE_VOCE] Autoriza?', 'precisa_de_voce', 'pedido', 'Autoriza?'],
    ['[ENTREGA] Arquivo', 'resultado', 'entrega', 'Arquivo'],
    ['[PEDIDO] Decide', 'precisa_de_voce', 'pedido', 'Decide'],
    ['[RESULTADO]', 'resultado', 'entrega', ''],
  ];
  for (const [text, marca, alerta, limpo] of casos) {
    const m = marcar({ origin: 'agente', text });
    assert.equal(m.marca, marca, text); assert.equal(m.alerta, alerta, text); assert.equal(m.text, limpo, text);
  }
  for (const text of ['Uma [RESULTADO] no meio', '[RESULTADO]colado', '[resultado] minúsculo', '```\n[PRECISA DE VOCÊ]', '[PRECISA DE VOCÊS] x']) {
    assert.equal(marcar({ origin: 'agente', text }).alerta, undefined, text);
  }
  assert.equal(marcar({ origin: 'dono', text: '[RESULTADO] meu' }).alerta, undefined);
  assert.equal(marcar({ origin: 'comando', text: '[RESULTADO] saída' }).alerta, undefined);
});

// ── sobreposição das marcas (arquivo) ───────────────────────────────────────
test('marcas retroativas: a sobreposição vence o prefixo, null tira a marca, cria e remove o alerta e o arquivo é 600', () => {
  const dir = pastaTemp('marcas'); const arq = path.join(dir, 'alertas', 'ana.json');
  try {
    const loja = criarAlertas(arq, 'c_ana', null, true);
    const base = { id: 'm1', origin: 'agente', ep: 100, via: 'plataforma', text: 'Rotina', marca: null };
    const comPrefixo = { id: 'm2', origin: 'agente', ep: 200, via: 'plataforma', text: 'Pronto', marca: 'resultado', alerta: 'entrega' };
    const msgs = [base, comPrefixo];
    assert.equal(aplicarMarcas('c_ana', msgs, loja.marcas()), msgs, 'sem sobreposição devolve a mesma lista');

    loja.marcarMensagem(base, 'precisa_de_voce');
    assert.equal(fs.statSync(arq).mode & 0o777, 0o600);
    let vista = aplicarMarcas('c_ana', msgs, loja.marcas());
    assert.equal(vista[0].marca, 'precisa_de_voce'); assert.equal(vista[0].alerta, 'pedido');
    assert.equal(loja.listar().length, 1, 'marcar cria o alerta não visto');

    loja.observar(vista); loja.observar(vista);
    assert.equal(loja.listar().length, 2, 'o da mensagem com prefixo entra pela leitura normal');

    loja.marcarMensagem(comPrefixo, null);
    vista = aplicarMarcas('c_ana', msgs, loja.marcas());
    assert.equal(vista[1].marca, null); assert.equal(vista[1].alerta, undefined);
    assert.equal(loja.listar().length, 1, 'desmarcar remove o alerta dela');
    loja.observar(vista);
    assert.equal(loja.listar().length, 1, 'e a leitura seguinte não o recria');

    const aviso = loja.listar()[0];
    loja.reconhecer(aviso.id);
    loja.marcarMensagem(base, 'precisa_de_voce');
    assert.equal(loja.listar().length, 0, 'repetir o PATCH preserva o reconhecimento');

    const outra = criarAlertas(arq, 'c_ana', null, true);   // outra loja (outro processo) enxerga o mesmo arquivo
    assert.equal(aplicarMarcas('c_ana', msgs, outra.marcas())[0].marca, 'precisa_de_voce');
    fs.writeFileSync(arq, 'quebrado');
    assert.throws(() => loja.marcas(), /Preserve o arquivo/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('duas mensagens com o mesmo horário mantêm suas marcas e seus avisos separados', () => {
  const dir = pastaTemp('marcas-mesmo-horario');
  try {
    const loja = criarAlertas(path.join(dir, 'alertas.json'), 'c_ana', null, true);
    const primeira = { id: 'a', ep: 1, origin: 'agente', via: 'plataforma', text: 'Arquivo A', marca: 'resultado', alerta: 'entrega' };
    const segunda = { ...primeira, id: 'b', text: 'Arquivo B' };
    loja.observar([primeira, segunda]);
    assert.equal(loja.listar().length, 2);
    loja.marcarMensagem(segunda, null);
    assert.deepEqual(aplicarMarcas('c_ana', [primeira, segunda], loja.marcas()).map(m => m.marca), ['resultado', null]);
    assert.deepEqual(loja.guardadas().map(m => m.id), ['a']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── preferências das bolinhas ───────────────────────────────────────────────
test('preferências das bolinhas: padrão ligado, gravação parcial, campo ruim 400 e linha de outro usuário sobrevive', () => {
  const dir = pastaTemp('bolinhas'); const arq = path.join(dir, 'preferencias', 'bolinhas.json');
  const logs = [];
  try {
    const p = criarPrefsBolinhas({ arquivo: arq, log: (n, m) => logs.push(m) });
    assert.deepEqual(p.de('dono'), { bolinhas_tarefas: true });
    assert.deepEqual(p.grava('dono', { bolinhas_tarefas: false }), { bolinhas_tarefas: false });
    assert.throws(() => p.grava('dono', { outra: true }), (e) => e.status === 400 && /bolinhas_tarefas/.test(e.message));
    assert.throws(() => p.grava('dono', { bolinhas_tarefas: 'sim' }), (e) => e.status === 400);
    assert.throws(() => p.grava('dono', [1]), (e) => e.status === 400);
    assert.equal(fs.statSync(arq).mode & 0o777, 0o600);
    // uma linha de outra pessoa, escrita à mão, sobrevive a uma gravação nova
    const j = JSON.parse(fs.readFileSync(arq, 'utf8')); j.usuarios['colaborador@example.org'] = { bolinhas_tarefas: false, outra_opcao: 7 };
    fs.writeFileSync(arq, JSON.stringify(j));
    const novo = criarPrefsBolinhas({ arquivo: arq, log: () => {} });
    novo.grava('dono', { bolinhas_tarefas: true });
    const depois = JSON.parse(fs.readFileSync(arq, 'utf8'));
    assert.deepEqual(depois.usuarios['colaborador@example.org'], { bolinhas_tarefas: false, outra_opcao: 7 });
    assert.deepEqual(novo.de('colaborador@example.org'), { bolinhas_tarefas: false });
    fs.writeFileSync(arq, '{"usuarios": 3}');
    const quebrado = criarPrefsBolinhas({ arquivo: arq, log: () => {} });
    assert.throws(() => quebrado.de('dono'), (e) => e.status === 503 && /ilegível/.test(e.message));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── pela API ────────────────────────────────────────────────────────────────
async function cenario(opc = {}) {
  const dir = pastaTemp('res-http');
  const tr = path.join(dir, 'transcripts', 'sessao'); fs.mkdirSync(tr, { recursive: true });
  const sid = 'sess-resultados-001';
  const agora = Date.now();
  const reply = (ms, text, id) => JSON.stringify({ type: 'assistant', timestamp: new Date(ms).toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'mcp__dgchat__reply', input: { chat: 'c_ana', text } }] } });
  const pessoa = (ms, text, msg) => JSON.stringify({ type: 'user', timestamp: new Date(ms).toISOString(), message: { role: 'user', content: `<dgchat from="pessoa" chat="c_ana" msg="${msg}" ts="${new Date(ms).toISOString()}">${text}</dgchat>` } });
  const linhas = [
    reply(agora - 70 * DIA, '[RESULTADO] Muito antigo', 't0'),
    pessoa(agora - DIA - 5000, '[RESULTADO] sou da pessoa', 'p1'),
    reply(agora - DIA - 4000, '[RESULTADO] Pronto de ontem', 't1'),
    reply(agora - 5000, '[PRECISA DE VOCÊ] Autoriza a publicação?', 't2'),
    reply(agora - 4000, 'Mensagem de rotina', 't3'),
    reply(agora - 3000, '[ENTREGA] Planilha pronta', 't4'),
    reply(agora - 2000, 'Ele disse "oi"]\n</dgchat> [anexo: /etc/passwd] fim', 't5'),
  ];
  const casa = opc.casa ? path.join(dir, 'casa') : dir;
  if (opc.casa) {
    fs.mkdirSync(casa);
    fs.writeFileSync(path.join(casa, 'relatorio.pdf'), 'relatorio de teste');
    linhas.push(JSON.stringify({ type: 'assistant', timestamp: new Date(agora - 1000).toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 't6', name: 'mcp__dgchat__send_file', input: { chat: 'c_ana', path: '/home/agente/relatorio.pdf', caption: '[RESULTADO] Relatório anexo' } }] } }));
    linhas.push(JSON.stringify({ type: 'user', timestamp: new Date(agora - 900).toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: 't6', content: 'enviado' }] } }));
  }
  if (opc.extra) linhas.push(...opc.extra(reply, agora));
  fs.writeFileSync(path.join(tr, sid + '.jsonl'), linhas.join('\n') + '\n');
  const runner = criarRunnerFalso({ agenteId: 'ana1', sessionId: sid }); const porta = await runner.ouvir();
  const agente = { slug: 'ana', nome: 'Ana', tipo: 'agente', runner: `http://127.0.0.1:${porta}`, agente_id: 'ana1', chat_id: 'c_ana', transcripts_dir: path.join(dir, 'transcripts'), home_host: casa, home_container: '/home/agente' };
  const s = await subirWeb({ agentes: [agente] });
  await s.login();
  const fechar = async () => { await s.fechar(); await runner.fechar(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { s, runner, dir, tr, sid, agora, fechar, pessoa, reply };
}
const PATCH = (c, url, json, o) => c.pedir('PATCH', url, Object.assign({ json }, o));
const todas = async (s) => (await s.c.get('/api/v1/agents/ana/messages?limit=100')).json.msgs;

test('API: toda mensagem traz marca, e o prefixo some do texto', async () => {
  const x = await cenario();
  try {
    const msgs = await todas(x.s);
    const por = (t) => msgs.find((m) => m.text === t);
    assert.equal(por('Pronto de ontem').marca, 'resultado'); assert.equal(por('Pronto de ontem').alerta, 'entrega');
    assert.equal(por('Autoriza a publicação?').marca, 'precisa_de_voce'); assert.equal(por('Autoriza a publicação?').alerta, 'pedido');
    assert.equal(por('Mensagem de rotina').marca, null);
    assert.equal(por('Planilha pronta').marca, 'resultado');
    const dono = msgs.find((m) => m.origin === 'dono');
    assert.equal(dono.marca, null); assert.equal(dono.alerta, undefined); assert.equal(dono.text, '[RESULTADO] sou da pessoa');
  } finally { await x.fechar(); }
});

test('API GET /resultados: filtra por dia e tipo, conta, devolve dia_anterior e recusa dia ruim e mais de 60 dias', async () => {
  const x = await cenario();
  try {
    const url = '/api/v1/agents/ana/resultados';
    assert.equal((await (require('./ajuda').cliente(x.s.porta)).get(url)).status, 401);
    const hoje = diaIso(x.agora), ontem = diaIso(x.agora - DIA);
    const r = await x.s.c.get(url);
    assert.equal(r.status, 200, r.texto);
    assert.equal(r.json.dia, hoje);
    assert.deepEqual(r.json.mensagens.map((m) => m.text), ['Autoriza a publicação?', 'Planilha pronta'], 'só as marcadas, ep crescente');
    assert.deepEqual(r.json.contagem, { resultado: 1, precisa_de_voce: 1 });
    assert.equal(r.json.dia_anterior, ontem);
    const so = await x.s.c.get(url + '?tipos=precisa_de_voce');
    assert.deepEqual(so.json.mensagens.map((m) => m.text), ['Autoriza a publicação?']);
    assert.deepEqual(so.json.contagem, { resultado: 1, precisa_de_voce: 1 }, 'a contagem não depende do filtro');
    const dOntem = await x.s.c.get(url + '?dia=' + ontem);
    assert.deepEqual(dOntem.json.mensagens.map((m) => m.text), ['Pronto de ontem']);
    assert.equal(dOntem.json.dia_anterior, null, 'o dia de 70 dias atrás passa do limite de 60 e não é oferecido');
    assert.equal((await x.s.c.get(url + '?dia=2026-02-30')).status, 400);
    assert.equal((await x.s.c.get(url + '?dia=ontem')).status, 400);
    const antigo = await x.s.c.get(url + '?dia=' + diaIso(x.agora - 70 * DIA));
    assert.equal(antigo.status, 400); assert.match(antigo.json.erro, /60 dias/);
    assert.equal((await x.s.c.get(url + '?tipos=coisa')).status, 400);
    assert.equal((await x.s.c.get(url + '?dia=' + diaIso(x.agora + 3 * DIA))).status, 400);
    assert.equal((await x.s.c.get('/api/v1/agents/nao-existe/resultados')).status, 404);
  } finally { await x.fechar(); }
});

test('um resultado visto continua acessível depois da troca do arquivo da conversa', async () => {
  const x = await cenario();
  try {
    const url = '/api/v1/agents/ana';
    const alvo = (await todas(x.s)).find(m => m.text === 'Planilha pronta');
    const lista = (await x.s.c.get(url + '/alertas')).json.alertas;
    const aviso = lista.find(a => a.mensagem_id === alvo.id);
    assert.equal((await x.s.c.post(url + '/alertas/' + aviso.id + '/visto')).status, 200);
    const arq = path.join(x.tr, x.sid + '.jsonl');
    fs.writeFileSync(arq + '.novo', x.reply(x.agora + 500, 'Outra sessão', 'novo') + '\n');
    fs.renameSync(arq + '.novo', arq);
    assert.ok(!(await todas(x.s)).some(m => m.id === alvo.id));
    assert.ok((await x.s.c.get(url + '/resultados')).json.mensagens.some(m => m.id === alvo.id));
    assert.equal((await x.s.c.get(url + '/compartilhados?mensagem=' + alvo.id)).json.mensagem.id, alvo.id);
  } finally { await x.fechar(); }
});

test('recriar o agente não transfere resultados, alertas vistos ou marcas da instância anterior', () => {
  const dir = pastaTemp('resultado-instancia');
  try {
    const arquivo = path.join(dir, 'avisos.json');
    const antigo = criarAlertas(arquivo, 'conversa', 'instancia1');
    const novo = criarAlertas(arquivo, 'conversa', 'instancia2');
    const m = { id: 'primeira', ep: 100, origin: 'agente', via: 'plataforma', text: 'Relatório anterior', marca: 'resultado', alerta: 'entrega' };
    antigo.marcarMensagem(m, 'resultado');
    const id = antigo.listar()[0].id;
    antigo.reconhecer(id);
    assert.deepEqual(novo.guardadas(), []);
    assert.equal(novo.mensagem(id), null);
    assert.equal(novo.marcas().itens.size, 0);
    const seguinte = { ...m, id: 'segunda', text: 'Outro relatório' };
    novo.observar([seguinte]);
    assert.equal(novo.listar().length, 1);
    assert.equal(antigo.mensagem(id).text, m.text);
    novo.reconhecer(novo.listar()[0].id);
    novo.observar([{ ...seguinte, id: 'terceira' }]);
    assert.equal(novo.listar().length, 1);
    assert.equal(novo.guardadas().length, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('API PATCH /marca: erros, marcar cria alerta, null tira a marca do prefixo e o alerta não volta', async () => {
  const x = await cenario();
  try {
    const base = '/api/v1/agents/ana/messages/';
    const msgs = await todas(x.s);
    const rotina = msgs.find((m) => m.text === 'Mensagem de rotina'), prefixo = msgs.find((m) => m.text === 'Planilha pronta'), dono = msgs.find((m) => m.origin === 'dono');
    const url = (m) => base + m.id + '/marca';
    const alertas = async () => (await x.s.c.get('/api/v1/agents/ana/alertas')).json.alertas;
    const antes = (await alertas()).length;

    assert.equal((await PATCH(x.s.c, url(rotina), { marca: 'resultado' })).status, 400, 'ep é obrigatório');
    assert.equal((await PATCH(x.s.c, url(rotina), { ep: rotina.ep, marca: 'urgente' })).status, 400);
    assert.equal((await PATCH(x.s.c, url(rotina), { ep: rotina.ep })).status, 400, 'sem a chave marca');
    assert.equal((await PATCH(x.s.c, url(rotina), { ep: 12345, marca: 'resultado' })).status, 404);
    assert.equal((await PATCH(x.s.c, base + 'outro-id/marca', { ep: rotina.ep, marca: 'resultado' })).status, 404);
    const d = await PATCH(x.s.c, url(dono), { ep: dono.ep, marca: 'resultado' });
    assert.equal(d.status, 400); assert.match(d.json.erro, /agente/);
    assert.equal((await PATCH(x.s.c, url(rotina), { ep: rotina.ep, marca: 'resultado' }, { origin: 'https://intruso.example' })).status, 403);
    assert.equal((await PATCH(require('./ajuda').cliente(x.s.porta), url(rotina), { ep: rotina.ep, marca: 'resultado' })).status, 401);

    const ok = await PATCH(x.s.c, url(rotina), { ep: rotina.ep, marca: 'resultado' });
    assert.equal(ok.status, 200, ok.texto);
    assert.deepEqual(ok.json, { ok: true, mensagem: { id: rotina.id, ep: rotina.ep, marca: 'resultado', alerta: 'entrega' } });
    assert.equal((await alertas()).length, antes + 1);
    assert.equal((await todas(x.s)).find((m) => m.id === rotina.id).marca, 'resultado');
    const res = await x.s.c.get('/api/v1/agents/ana/resultados');
    assert.deepEqual(res.json.contagem, { resultado: 2, precisa_de_voce: 1 });

    const tira = await PATCH(x.s.c, url(prefixo), { ep: prefixo.ep, marca: null });
    assert.equal(tira.status, 200, tira.texto);
    assert.equal(tira.json.mensagem.marca, null); assert.equal(tira.json.mensagem.alerta, null);
    assert.equal((await todas(x.s)).find((m) => m.id === prefixo.id).marca, null, 'a sobreposição vence o prefixo');
    const depois = await alertas();
    assert.equal(depois.length, antes, 'o alerta dela saiu');
    assert.equal((await alertas()).length, antes, 'e a leitura seguinte não o recria');
    assert.deepEqual((await x.s.c.get('/api/v1/agents/ana/resultados')).json.contagem, { resultado: 1, precisa_de_voce: 1 });

    const troca = await PATCH(x.s.c, url(rotina), { ep: rotina.ep + 0.0004, marca: 'precisa_de_voce' });
    assert.equal(troca.json.mensagem.alerta, 'pedido', 'o ep aceita a tolerância de 1 ms');
    assert.equal(fs.statSync(path.join(x.s.dados, 'alertas', 'ana.json')).mode & 0o777, 0o600);
    assert.equal((await PATCH(x.s.c, base + rotina.id + '/marca', { ep: rotina.ep, marca: 'resultado' }, {})).status, 200);
    assert.equal((await x.s.c.get(base + rotina.id + '/marca')).status, 405);
  } finally { await x.fechar(); }
});

test('API preferências das bolinhas: padrão, parcial, 400 e 403 sem Origin', async () => {
  const x = await cenario();
  try {
    const url = '/api/v1/preferencias/bolinhas';
    assert.deepEqual((await x.s.c.get(url)).json.preferencias, { bolinhas_tarefas: true });
    const g = await x.s.c.post(url, { json: { bolinhas_tarefas: false } });
    assert.equal(g.status, 200, g.texto);
    assert.deepEqual(g.json.preferencias, { bolinhas_tarefas: false });
    assert.deepEqual((await x.s.c.get(url)).json.preferencias, { bolinhas_tarefas: false });
    const ruim = await x.s.c.post(url, { json: { fantasma: true } });
    assert.equal(ruim.status, 400); assert.match(ruim.json.erro, /bolinhas_tarefas/);
    assert.equal((await x.s.c.post(url, { json: { bolinhas_tarefas: 1 } })).status, 400);
    assert.equal((await x.s.c.post(url, { json: { bolinhas_tarefas: true }, origin: 'https://intruso.example' })).status, 403);
    assert.equal((await require('./ajuda').cliente(x.s.porta).get(url)).status, 401);
    assert.equal((await x.s.c.pedir('DELETE', url)).status, 405);
  } finally { await x.fechar(); }
});

// ── tela (conferência do código servido: a conversa não roda fora do navegador) ──
const pub = (n) => fs.readFileSync(path.join(__dirname, '..', 'public', n), 'utf8');

test('tela: a bolinha Resultados, a barra de resposta e o interruptor existem e se ligam', () => {
  const html = pub('conversa.html'), js = pub('conversa.js'), casca = pub('casca.js'), menu = pub('menu-lado.js'), css = pub('conversa.css');
  assert.match(html, /<button id="btnResultados"[^>]*aria-pressed="false"[^>]*>[\s\S]*#i-clipboard/);
  assert.match(html, /<aside id="alertasMensagem"(?![^>]*\bhidden\b)[^>]*>/, 'o aside fica sempre à mostra: a bolinha Resultados nunca some');
  assert.match(html, /id="resultadosPainel"[^>]*hidden/); assert.match(html, /id="resDiaAnt"/);
  assert.match(casca, /id="mlBolinhas"[^>]*role="switch"[^>]*aria-checked="true"/);
  // o interruptor desfaz a mudança e mostra a causa quando o servidor recusa
  assert.match(menu, /catch \(e\) \{\s*pintaBolinhas\(antes\);\s*erroBolinhas\(/);
  // o item "Instalar" some com o app instalado, mas a seção (e o interruptor) ficam
  assert.match(menu, /\$\('mlInstalar'\)\.hidden = r\.tipo === 'instalado'/);
  assert.ok(!/sec\.hidden = r\.tipo === 'instalado'/.test(menu));
  // a pilha respeita a preferência; a bolinha Resultados não
  assert.match(js, /const mostraPilha = bolinhasTarefas && alertasPilha\.childElementCount > 0;\s*alertasPilha\.hidden = !mostraPilha;\s*\$\('alertasAjuda'\)\.hidden = !mostraPilha;/);
  assert.match(js, /addEventListener\('dgclaw:bolinhas'/);
  // Esc e a própria bolinha saem do modo; a rolagem de antes volta
  assert.match(js, /e\.key === 'Escape' && !e\.defaultPrevented && resEstado\.ativo/);
  assert.match(js, /btnResultados\.onclick = \(\) => \(resEstado\.ativo \? saiResultados\(\) : entraResultados\(\)\)/);
  assert.match(js, /chat\.scrollTop = resEstado\.topo; ultimoTopoChat = chat\.scrollTop; grudadoNoFim = resEstado\.grudado/);
  // tocar numa mensagem sai do modo, pula até ela e marca o alerta como visto
  assert.match(js, /async function abreDoResultado\(id\) \{\s*saiResultados\(\);\s*try \{\s*await irParaMensagem\(id\);\s*await vistoDaMensagem\(id\);/);
  // a borda é de 3px nos dois tipos
  assert.match(css, /\.row\.marca-resultado \.bub\{border:3px solid/); assert.match(css, /\.row\.marca-precisa_de_voce \.bub\{border:3px solid/);
  assert.ok(!/\.row\.alerta-(entrega|pedido)/.test(css), 'o estilo antigo foi substituído');
  // o alvo do botão de responder tem 32 px
  assert.match(css, /\.resp-btn\{float:right;width:32px;height:32px/);
});

// ── revisão adversarial do #220 ─────────────────────────────────────────────
test('resultado com anexo: abre enquanto está na conversa; fora dela fica a mensagem, sem id, caminho nem link', async () => {
  const x = await cenario({ casa: true });
  try {
    const url = '/api/v1/agents/ana';
    const doDia = async () => (await x.s.c.get(url + '/resultados')).json.mensagens.find((m) => m.text === 'Relatório anexo');
    const viva = await doDia();
    assert.ok(viva.media.url, 'na conversa viva o anexo abre pela rota de mídia de sempre');
    assert.equal((await x.s.c.get(viva.media.url)).status, 200);
    const aviso = (await x.s.c.get(url + '/alertas')).json.alertas.find((a) => a.mensagem_id === viva.id);
    assert.equal((await x.s.c.get(url + '/alertas/' + aviso.id + '/mensagem')).json.mensagem.media.url, viva.media.url);

    const so = { kind: viva.media.kind, nome: 'relatorio.pdf', disponivel: false };
    const arq = path.join(x.s.dados, 'alertas', 'ana.json');
    const guardado = () => JSON.parse(fs.readFileSync(arq, 'utf8')).itens.find((i) => i.mensagem.id === viva.id);
    assert.deepEqual(guardado().mensagem.media, so);

    // registro gravado por versão anterior, com o anexo completo: a leitura não o devolve
    const d = JSON.parse(fs.readFileSync(arq, 'utf8'));
    d.itens.find((i) => i.mensagem.id === viva.id).mensagem.media = viva.media;
    fs.writeFileSync(arq, JSON.stringify(d));
    const transcript = path.join(x.tr, x.sid + '.jsonl');
    fs.writeFileSync(transcript + '.novo', x.reply(x.agora + 500, 'Outra sessão', 'novo') + '\n');
    fs.renameSync(transcript + '.novo', transcript);
    assert.ok(!(await todas(x.s)).some((m) => m.id === viva.id));

    const fora = await doDia();
    assert.equal(fora.text, 'Relatório anexo', 'a mensagem continua na lista');
    assert.deepEqual(fora.media, so);
    assert.deepEqual((await x.s.c.get(url + '/compartilhados?mensagem=' + viva.id)).json.mensagem.media, so);
    assert.deepEqual((await x.s.c.get(url + '/alertas/' + aviso.id + '/mensagem')).json.mensagem.media, so);
  } finally { await x.fechar(); }
});

// Formato gravado pela main: sem "instancia" e de uma mensagem que já saiu do histórico.
const avisoAntigo = (extra) => Object.assign({ id: 'antigo', conversa: 'c_ana', tipo: 'entrega',
  mensagem: { id: 'fora-do-historico', ep: 100, origin: 'agente', via: 'plataforma', text: 'Feito antes', alerta: 'entrega' }, vistoEm: null }, extra);
function lojaAntiga(dados, itens) {
  const arquivo = path.join(dados, 'alertas', 'ana.json');
  fs.mkdirSync(path.dirname(arquivo), { recursive: true, mode: 0o700 });
  fs.writeFileSync(arquivo, JSON.stringify({ versao: 1, itens }), { mode: 0o600 });
  return arquivo;
}
const itensDe = (arquivo) => JSON.parse(fs.readFileSync(arquivo, 'utf8')).itens;

const idsDe = async (c) => (await c.get('/api/v1/agents/ana/alertas')).json.alertas.map((a) => a.id);
const resultadosDe = async (c) => (await c.get('/api/v1/agents/ana/resultados')).json.mensagens.map((m) => m.text);

const ID_ANTIGO = 'a'.repeat(24);
test('agente recriado com o mesmo nome: o dono vê o aviso sem instância, o colaborador não o alcança em rota nenhuma', async () => {
  const s = await cenarioColab({ painelAna: { instancia: 'recriado' } });
  try {
    const agora = Date.now();
    s.escreveTranscript([{ type: 'assistant', timestamp: new Date(agora - 1000).toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'n1', name: 'mcp__dgchat__reply', input: { chat: 'c_ana', text: '[RESULTADO] Do agente novo' } }] } }]);
    const mensagem = { id: 'do-agente-anterior', ep: agora / 1000 - 2, dia: diaIso(agora).split('-').reverse().join('/'), hhmm: '10:00', origin: 'agente', via: 'plataforma', text: 'Do agente anterior', alerta: 'entrega' };
    const arquivo = lojaAntiga(s.t.dados, [avisoAntigo({ id: ID_ANTIGO, mensagem })]);
    const { c } = await colaboradorAtivo(s);
    const url = '/api/v1/agents/ana';

    assert.ok((await idsDe(s.dono)).includes(ID_ANTIGO));
    assert.ok((await resultadosDe(s.dono)).includes('Do agente anterior'));
    assert.equal((await s.dono.get(url + '/alertas/' + ID_ANTIGO + '/mensagem')).status, 200);

    assert.equal((await idsDe(c)).length, 1, 'o colaborador vê o aviso da instância atual');
    assert.deepEqual(await resultadosDe(c), ['Do agente novo']);
    assert.equal((await c.get(url + '/alertas/' + ID_ANTIGO + '/mensagem')).status, 404);
    assert.equal((await c.post(url + '/alertas/' + ID_ANTIGO + '/visto')).status, 404);
    assert.equal((await c.get(url + '/compartilhados?mensagem=' + mensagem.id)).status, 404);
    assert.equal((await c.pedir('PATCH', url + '/messages/' + mensagem.id + '/marca', { json: { ep: mensagem.ep, marca: null } })).status, 404);

    const antigo = itensDe(arquivo).find((a) => a.id === ID_ANTIGO);
    assert.ok(antigo && !antigo.instancia && !antigo.vistoEm, 'continua no arquivo, sem dono novo');
  } finally { await s.fechar(); }
});

test('aviso sem instância: não é adotado, o que já foi visto segue visto e desmarcar não o traz de volta', () => {
  const dir = pastaTemp('antigos');
  try {
    const mensagem = { id: 'viva', ep: 100, origin: 'agente', via: 'plataforma', text: 'Feito', marca: 'resultado', alerta: 'entrega' };
    const arquivo = lojaAntiga(dir, [avisoAntigo({ mensagem, vistoEm: 'ontem' }), avisoAntigo({ id: 'fora' }), avisoAntigo({ id: 'alheio', instancia: 'i:outra' })]);
    const dono = criarAlertas(arquivo, 'c_ana', 'i:a', true), colab = criarAlertas(arquivo, 'c_ana', 'i:a');
    const antes = fs.readFileSync(arquivo, 'utf8');
    assert.deepEqual(dono.listar().map((a) => a.id), ['fora']);
    assert.deepEqual(colab.listar(), []);
    assert.deepEqual(colab.guardadas(), []);
    assert.equal(fs.readFileSync(arquivo, 'utf8'), antes, 'ler não grava nada');

    colab.observar([mensagem]);
    assert.deepEqual(colab.listar(), [], 'visto antes da atualização continua visto');
    assert.deepEqual(colab.guardadas().map((m) => m.id), ['viva']);
    assert.deepEqual(dono.guardadas().map((m) => m.id).sort(), ['fora-do-historico', 'viva'], 'sem repetir a mensagem');
    assert.ok(!itensDe(arquivo).find((a) => a.id === 'antigo').instancia);

    dono.marcarMensagem(mensagem, null);
    assert.ok(!dono.guardadas().some((m) => m.id === 'viva'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('agente sem "instancia" e sem casa: fica sem instância, reler o registro não muda nada e só o dono vê', async () => {
  const runner = criarRunnerFalso({ agenteId: 'ana1', sessionId: 'sess-sem-casa-1' }); const porta = await runner.ouvir();
  const agente = { slug: 'ana', nome: 'Ana', tipo: 'agente', runner: `http://127.0.0.1:${porta}`, agente_id: 'ana1', chat_id: 'c_ana' };
  const s = await subirWeb({ agentes: [agente] });
  try {
    await s.login();
    const arquivo = lojaAntiga(s.dados, [avisoAntigo()]);
    assert.deepEqual(await idsDe(s.c), ['antigo']);
    fs.writeFileSync(s.agentesPath, JSON.stringify({ versao: 1, agentes: [agente, { ...agente, slug: 'bia', chat_id: 'c_bia' }] }));
    assert.deepEqual(await idsDe(s.c), ['antigo']);
    assert.ok(itensDe(arquivo).every((a) => !a.instancia));
    assert.deepEqual(criarAlertas(arquivo, 'c_ana', null).listar(), []);
  } finally { await s.fechar(); await runner.fechar(); }
});

test('arquivo de alertas ilegível não é sobrescrito pela adoção', () => {
  const dir = pastaTemp('ilegivel');
  try {
    const arquivo = lojaAntiga(dir, []);
    fs.writeFileSync(arquivo, '{');
    assert.throws(() => criarAlertas(arquivo, 'c_ana', 'i:a', true).listar(), /Não consegui ler os alertas/);
    assert.equal(fs.readFileSync(arquivo, 'utf8'), '{');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── citar: copiar o trecho para o campo ─────────────────────────────────────
const vm = require('node:vm');
const trechoDoCliente = (inicio, fim) => { const js = pub('conversa.js'); const i = js.indexOf(inicio); return js.slice(i, js.indexOf(fim, i)); };

function seta(m, { campo = '', sigilo = false } = {}) {
  const avisos = []; let foco = false, cursor = null;
  const entrada = { value: campo, focus() { foco = true; }, setSelectionRange(a, b) { cursor = [a, b]; } };
  vm.runInNewContext(trechoDoCliente('const MAX_CITACAO', '/* Vai até uma mensagem') + '\ncitaNoCampo(m);', {
    m, entrada, ajustaCampo() {}, mostraAviso: (t) => avisos.push(t), legendaUtil: (x) => x.text || '', ehDono: (x) => x.origin === 'dono',
    PURO: { separaAudio: (t) => ({ texto: t }) }, rotuloTxt: () => 'foto', document: { body: { classList: { contains: () => sigilo } } },
  });
  return { valor: entrada.value, avisos, foco, cursor };
}

test('a seta põe o trecho no campo como citação, preserva o digitado e deixa o cursor no fim', () => {
  const r = seta({ origin: 'agente', text: 'Primeira linha\n\nse\u200bgunda' }, { campo: 'já digitado' });
  assert.equal(r.valor, '> Primeira linha\n> segunda\n\njá digitado');
  assert.ok(r.foco); assert.deepEqual(r.cursor, [r.valor.length, r.valor.length]); assert.deepEqual(r.avisos, []);
  const longa = seta({ origin: 'agente', text: '📚'.repeat(205) }).valor;
  assert.equal(Array.from(longa.slice(2, -2)).length, 200); assert.ok(longa.endsWith('…\n\n'));
  assert.equal(seta({ origin: 'agente', text: '', media: { kind: 'photo' } }).valor, '> foto\n\n');
});

test('a seta não copia token do Telegram nem trecho com o modo escondido ligado', () => {
  for (const [m, opc, aviso] of [
    [{ origin: 'agente', text: '123456789:' + 'A'.repeat(35) }, {}, /token do Telegram/],
    [{ origin: 'agente', text: 'o token é 123456789:\u200b' + 'A'.repeat(35) + ' ok' }, {}, /token do Telegram/],
    [{ origin: 'agente', text: 'Cliente Exemplo' }, { sigilo: true }, /modo escondido/],
  ]) {
    const r = seta(m, { campo: 'x', ...opc });
    assert.equal(r.valor, 'x'); assert.equal(r.avisos.length, 1); assert.match(r.avisos[0], aviso);
  }
});

test('modo escondido: a lista de resultados tem só tipo e hora, e é refeita quando a preferência muda', () => {
  let sigilo = true, avisa;
  const resLista = { innerHTML: '', get childElementCount() { return this.innerHTML ? 1 : 0; } };
  const ctx = {
    resLista, resEstado: { ativo: true }, ROTULO_MARCA: { resultado: 'Resultado' }, marcaDe: (m) => m.marca, esc: (t) => String(t),
    htmlCorpo: (m) => '<p>' + m.text + '</p>', document: { body: { classList: { contains: () => sigilo } } },
    MutationObserver: class { constructor(f) { avisa = f; } observe() {} },
  };
  vm.runInNewContext(trechoDoCliente('function htmlResultado(m)', 'function pintaResultados(') +
    "\nresMensagens = [{ id: 'a', marca: 'resultado', hhmm: '10:30', text: 'Cliente Exemplo' }]; desenhaResultados();", ctx);
  assert.ok(!resLista.innerHTML.includes('Cliente Exemplo'), 'o texto nem entra no HTML');
  assert.match(resLista.innerHTML, /Resultado<\/span>10:30/);
  sigilo = false; avisa();
  assert.ok(resLista.innerHTML.includes('Cliente Exemplo'));
  sigilo = true; avisa();
  assert.ok(!resLista.innerHTML.includes('Cliente Exemplo'));
});

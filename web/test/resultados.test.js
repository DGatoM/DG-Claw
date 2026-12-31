'use strict';
require('./pasta-temporaria');
// Modo Resultados: marcas, marcação retroativa, lista do dia, preferências das bolinhas, e o que sai da conversa não entra na lista.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { marcar, criarMarcas, filtrarAvisos, aplicarMarcas } = require('../lib/alertas');
const { instanciaDe } = require('../lib/instancia');
const { criarPrefsBolinhas } = require('../lib/prefs-bolinhas');
const { subirWeb, pastaTemp } = require('./ajuda');
const { criarRunnerFalso } = require('./runner-falso');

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
const base = { id: 'm1', origin: 'agente', ep: 100, via: 'plataforma', text: 'Texto reservado do cliente', marca: null };
const comPrefixo = { id: 'm2', origin: 'agente', ep: 200, via: 'plataforma', text: 'Pronto', marca: 'resultado', alerta: 'entrega' };

test('marcas feitas à mão: só a referência vai para o arquivo, a sobreposição vence o prefixo e outra instância não vale', () => {
  const dir = pastaTemp('marcas'); const arq = path.join(dir, 'marcas', 'ana.json');
  try {
    const loja = criarMarcas(arq, 'i:um');
    const msgs = [base, comPrefixo];
    assert.equal(aplicarMarcas(msgs, loja.ler()), msgs, 'sem sobreposição devolve a mesma lista');
    loja.gravar(base.id, 'precisa_de_voce');
    loja.gravar(comPrefixo.id, null);
    assert.equal(fs.statSync(arq).mode & 0o777, 0o600);
    const gravado = fs.readFileSync(arq, 'utf8');
    assert.ok(!gravado.includes('Texto reservado') && !gravado.includes('Pronto'), 'nenhum texto da conversa');
    assert.deepEqual(JSON.parse(gravado).itens.map((e) => Object.keys(e).sort()), [['em', 'id', 'instancia', 'marca'], ['em', 'id', 'instancia', 'marca']]);
    const vista = aplicarMarcas(msgs, loja.ler());
    assert.deepEqual(vista.map((m) => [m.marca, m.alerta]), [['precisa_de_voce', 'pedido'], [null, undefined]]);
    const chave = loja.ler().chave; loja.gravar(base.id, 'resultado'); assert.notEqual(loja.ler().chave, chave);

    const recriado = criarMarcas(arq, 'i:dois');
    assert.equal(aplicarMarcas(msgs, recriado.ler()), msgs, 'o agente recriado não herda marca');
    assert.equal(criarMarcas(arq, null).ler().itens.size, 0);
    assert.throws(() => criarMarcas(arq, null).gravar('m1', 'resultado'), /instância/);

    const avisos = [{ id: 'x', mensagem_id: 'm1', tipo: 'pedido' }, { id: 'y', mensagem_id: 'm9', tipo: 'pedido' }];
    assert.deepEqual(filtrarAvisos(avisos, loja.ler()).map((a) => a.tipo), ['entrega', 'pedido']);
    loja.gravar('m1', null);
    assert.deepEqual(filtrarAvisos(avisos, loja.ler()).map((a) => a.id), ['y']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('marcas em memória: o arquivo só é relido quando muda', () => {
  const dir = pastaTemp('marcas-memoria'); const arq = path.join(dir, 'marcas', 'ana.json');
  const original = fs.readFileSync; let leituras = 0;
  try {
    criarMarcas(arq, 'i:um').gravar('m1', 'resultado');
    fs.readFileSync = (...a) => { if (typeof a[0] === 'number') leituras += 1; return original(...a); };
    for (let i = 0; i < 20; i += 1) assert.equal(criarMarcas(arq, 'i:um').ler().itens.get('m1'), 'resultado');
    assert.equal(leituras, 1, 'depois de gravar, uma leitura só');
    const d = JSON.parse(original(arq, 'utf8')); d.itens.push({ ...d.itens[0], id: 'm2' });
    fs.writeFileSync(arq, JSON.stringify(d));
    for (let i = 0; i < 20; i += 1) assert.equal(criarMarcas(arq, 'i:um').ler().itens.size, 2);
    assert.equal(leituras, 2, 'mudança por fora: uma releitura só');
  } finally { fs.readFileSync = original; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('marcas: entrada inválida é descartada sozinha, e arquivo quebrado recusa sem ser regravado e se recupera', () => {
  const dir = pastaTemp('marcas-ruins'); const arq = path.join(dir, 'marcas.json');
  const logs = [];
  try {
    const loja = criarMarcas(arq, 'i:um', (nivel, msg) => logs.push(msg));
    loja.gravar('m1', 'resultado');
    const d = JSON.parse(fs.readFileSync(arq, 'utf8'));
    d.itens.unshift({ id: 'm2', instancia: 'i:um', marca: 'urgente', em: 'x' }, null);
    fs.writeFileSync(arq, JSON.stringify(d));
    assert.deepEqual([...loja.ler().itens], [['m1', 'resultado']]);
    loja.ler();
    assert.equal(logs.length, 1, 'registra uma vez por versão do arquivo');
    assert.match(logs[0], /descartei 2 entrada/);
    fs.writeFileSync(arq, 'quebrado segredo');
    assert.throws(() => loja.ler(), (e) => /Preserve o arquivo/.test(e.message) && !e.message.includes('segredo'));
    assert.throws(() => loja.gravar('m3', 'resultado'), /Preserve o arquivo/);
    assert.equal(fs.readFileSync(arq, 'utf8'), 'quebrado segredo');
    fs.writeFileSync(arq, JSON.stringify(d));
    assert.equal(loja.ler().itens.get('m1'), 'resultado');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('marcas: a gravação não segue atalho na pasta e deixa o arquivo só para o serviço', () => {
  const dir = pastaTemp('marcas-atalho'), arq = path.join(dir, 'marcas', 'ana.json');
  try {
    criarMarcas(arq, 'i1', () => {}).gravar('m1', 'resultado');
    assert.equal(fs.statSync(arq).mode & 0o777, 0o600); assert.equal(fs.statSync(path.dirname(arq)).mode & 0o777, 0o700);
    assert.deepEqual(fs.readdirSync(path.dirname(arq)), ['ana.json'], 'nenhum temporário sobra');
    const fora = path.join(dir, 'fora'); fs.renameSync(path.dirname(arq), fora); fs.symlinkSync(fora, path.dirname(arq));
    const antes = fs.readFileSync(path.join(fora, 'ana.json'), 'utf8');
    assert.throws(() => criarMarcas(arq, 'i1', () => {}).gravar('m2', 'resultado'), /Não consegui (ler|guardar)/);
    assert.equal(fs.readFileSync(path.join(fora, 'ana.json'), 'utf8'), antes);
    // a leitura segue a mesma regra, e um arquivo especial não prende o servidor
    assert.throws(() => criarMarcas(arq, 'i1', () => {}).ler(), /Não consegui ler as marcas/);
    fs.unlinkSync(path.dirname(arq)); fs.mkdirSync(path.dirname(arq), { mode: 0o700 });
    fs.symlinkSync(path.join(fora, 'ana.json'), arq);
    assert.throws(() => criarMarcas(arq, 'i1', () => {}).ler(), /Não consegui ler as marcas/);
    fs.unlinkSync(arq); assert.equal(spawnSync('mkfifo', [arq]).status, 0);
    assert.throws(() => criarMarcas(arq, 'i1', () => {}).ler(), /Não consegui ler as marcas/);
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
    // a pasta de dados pode ser um link simbólico; a pasta de dentro, não
    const real = path.join(dir, 'real'), atalho = path.join(dir, 'atalho'); fs.mkdirSync(real); fs.symlinkSync(real, atalho);
    const porAtalho = criarPrefsBolinhas({ arquivo: path.join(atalho, 'preferencias', 'bolinhas.json'), log: () => {} });
    porAtalho.grava('dono', { bolinhas_tarefas: false });
    assert.deepEqual(porAtalho.de('dono'), { bolinhas_tarefas: false });
    assert.ok(fs.existsSync(path.join(real, 'preferencias', 'bolinhas.json')));
    fs.renameSync(path.join(real, 'preferencias'), path.join(dir, 'fora')); fs.symlinkSync(path.join(dir, 'fora'), path.join(real, 'preferencias'));
    assert.throws(() => porAtalho.grava('dono', { bolinhas_tarefas: true }), (e) => e.status === 503);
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

test('resultados vêm só da conversa viva; o aviso guardado segue abrindo pela pilha, como antes', async () => {
  const x = await cenario();
  try {
    const url = '/api/v1/agents/ana';
    const alvo = (await todas(x.s)).find(m => m.text === 'Planilha pronta');
    const aviso = (await x.s.c.get(url + '/alertas')).json.alertas.find(a => a.mensagem_id === alvo.id);
    assert.ok((await x.s.c.get(url + '/resultados')).json.mensagens.some(m => m.id === alvo.id));
    const arq = path.join(x.tr, x.sid + '.jsonl');
    fs.writeFileSync(arq + '.novo', x.reply(x.agora + 500, 'Outra sessão', 'novo') + '\n');
    fs.renameSync(arq + '.novo', arq);
    assert.ok(!(await todas(x.s)).some(m => m.id === alvo.id));
    const r = (await x.s.c.get(url + '/resultados')).json;
    assert.deepEqual(r.mensagens, []); assert.equal(r.dia_anterior, null);
    assert.equal((await x.s.c.get(url + '/compartilhados?mensagem=' + alvo.id)).status, 404);
    assert.equal((await PATCH(x.s.c, url + '/messages/' + alvo.id + '/marca', { ep: alvo.ep, marca: null })).status, 404);
    assert.equal((await x.s.c.get(url + '/alertas/' + aviso.id + '/mensagem')).json.mensagem.id, alvo.id);
  } finally { await x.fechar(); }
});

test('API PATCH /marca: erros, marca muda o balão e a lista, não cria aviso, e null esconde o aviso do prefixo', async () => {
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
    assert.equal((await alertas()).length, antes, 'marca feita à mão não entra na pilha');
    assert.equal((await todas(x.s)).find((m) => m.id === rotina.id).marca, 'resultado');
    const res = await x.s.c.get('/api/v1/agents/ana/resultados');
    assert.deepEqual(res.json.contagem, { resultado: 2, precisa_de_voce: 1 });

    const tira = await PATCH(x.s.c, url(prefixo), { ep: prefixo.ep, marca: null });
    assert.equal(tira.status, 200, tira.texto);
    assert.equal(tira.json.mensagem.marca, null); assert.equal(tira.json.mensagem.alerta, null);
    assert.equal((await todas(x.s)).find((m) => m.id === prefixo.id).marca, null, 'a sobreposição vence o prefixo');
    const depois = await alertas();
    assert.equal(depois.length, antes - 1, 'o alerta dela saiu da pilha');
    assert.ok(!(await alertas()).some((a) => a.mensagem_id === prefixo.id), 'e a leitura seguinte não o traz de volta');
    assert.deepEqual((await x.s.c.get('/api/v1/agents/ana/resultados')).json.contagem, { resultado: 1, precisa_de_voce: 1 });

    const troca = await PATCH(x.s.c, url(rotina), { ep: rotina.ep + 0.0004, marca: 'precisa_de_voce' });
    assert.equal(troca.json.mensagem.alerta, 'pedido', 'o ep aceita a tolerância de 1 ms');
    assert.equal(fs.statSync(path.join(x.s.dados, 'marcas', 'ana.json')).mode & 0o777, 0o600);
    assert.equal((await PATCH(x.s.c, base + rotina.id + '/marca', { ep: rotina.ep, marca: 'resultado' }, {})).status, 200);
    assert.equal((await x.s.c.get(base + rotina.id + '/marca')).status, 405);
  } finally { await x.fechar(); }
});

const URL_ANA = '/api/v1/agents/ana';
const ler = (f) => fs.readFileSync(f, 'utf8');

test('API PATCH /marca: o arquivo de avisos não muda, a referência não tem texto e o tipo da pilha segue a marca', async () => {
  const x = await cenario();
  try {
    const msgs = await todas(x.s);
    const rotina = msgs.find((m) => m.text === 'Mensagem de rotina'), prefixo = msgs.find((m) => m.text === 'Planilha pronta');
    const arq = path.join(x.s.dados, 'alertas', 'ana.json');
    const antes = ler(arq);
    for (const m of [rotina, prefixo]) assert.equal((await PATCH(x.s.c, `${URL_ANA}/messages/${m.id}/marca`, { ep: m.ep, marca: 'precisa_de_voce' })).status, 200);
    await todas(x.s);
    assert.equal(ler(arq), antes, 'o PR não grava no arquivo de avisos');
    const marcas = ler(path.join(x.s.dados, 'marcas', 'ana.json'));
    assert.ok(!/rotina|Planilha/.test(marcas));
    const aviso = (await x.s.c.get(URL_ANA + '/alertas')).json.alertas.find((a) => a.mensagem_id === prefixo.id);
    assert.equal(aviso.tipo, 'pedido');
    const origem = (await x.s.c.get(`${URL_ANA}/alertas/${aviso.id}/mensagem`)).json;
    assert.equal(origem.mensagem.marca, 'precisa_de_voce', 'abrir pela pilha não devolve a cor antiga');
  } finally { await x.fechar(); }
});

const trocaInstancia = (x, instancia) => {
  const d = JSON.parse(ler(x.s.agentesPath)); d.agentes[0].instancia = instancia;
  fs.writeFileSync(x.s.agentesPath, JSON.stringify(d, null, 2));
};

test('API: agente recriado com o mesmo nome não herda marca', async () => {
  const x = await cenario();
  try {
    trocaInstancia(x, 'primeira');
    const rotina = (await todas(x.s)).find((m) => m.text === 'Mensagem de rotina');
    assert.equal((await PATCH(x.s.c, `${URL_ANA}/messages/${rotina.id}/marca`, { ep: rotina.ep, marca: 'resultado' })).status, 200);
    assert.equal((await todas(x.s)).find((m) => m.id === rotina.id).marca, 'resultado');
    trocaInstancia(x, 'segunda-instancia');
    assert.equal((await todas(x.s)).find((m) => m.id === rotina.id).marca, null);
    assert.ok(!(await x.s.c.get(URL_ANA + '/resultados')).json.mensagens.some((m) => m.id === rotina.id));
  } finally { await x.fechar(); }
});

test('API: acesso que muda enquanto a conversa é lida não recebe os resultados nem grava marca', async () => {
  const depois = async (mudar, status, pedido) => {
    const x = await cenario();
    try {
      trocaInstancia(x, 'primeira');
      const rotina = (await todas(x.s)).find((m) => m.text === 'Mensagem de rotina');
      const original = x.s.web.conversa.thread;
      x.s.web.conversa.thread = async (a) => { const t = await original(a); x.s.web.conversa.thread = original; await mudar(x); return t; };
      const r = pedido ? await pedido(x, rotina) : await x.s.c.get(URL_ANA + '/resultados');
      assert.equal(r.status, status, r.texto);
      assert.ok(!r.texto.includes('Planilha'));
      assert.ok(!fs.existsSync(path.join(x.s.dados, 'marcas', 'ana.json')));
    } finally { await x.fechar(); }
  };
  const sair = async (x) => { const r = await x.s.c.post('/sair'); assert.ok(r.status < 400, r.texto); };
  const travar = (x) => { x.s.web.cadeado.travada = () => true; };
  const recriar = (x) => trocaInstancia(x, 'segunda-instancia');
  const marcar_ = (x, m) => PATCH(x.s.c, `${URL_ANA}/messages/${m.id}/marca`, { ep: m.ep, marca: 'resultado' });
  await depois(sair, 401);
  await depois(travar, 423);
  await depois(recriar, 409);
  await depois(travar, 423, marcar_);
  await depois(recriar, 409, marcar_);
});

test('API: arquivo de marcas quebrado avisa, o aviso do agente entra assim mesmo e a recuperação preserva as desmarcações', async () => {
  const x = await cenario();
  try {
    const prefixo = (await todas(x.s)).find((m) => m.text === 'Planilha pronta');
    const pilha = async () => (await x.s.c.get(URL_ANA + '/alertas')).json;
    assert.equal((await PATCH(x.s.c, `${URL_ANA}/messages/${prefixo.id}/marca`, { ep: prefixo.ep, marca: null })).status, 200);
    const arq = path.join(x.s.dados, 'marcas', 'ana.json'); const bom = ler(arq);
    const avisos = path.join(x.s.dados, 'alertas', 'ana.json'); const antes = ler(avisos);
    fs.writeFileSync(arq, 'quebrado');
    fs.appendFileSync(path.join(x.tr, x.sid + '.jsonl'), x.reply(Date.now(), '[RESULTADO] Chegou com o arquivo quebrado', 'novo') + '\n');
    const ruim = (await x.s.c.get(URL_ANA + '/messages?limit=100')).json;
    assert.match(ruim.avisos.join(' '), /marcas/);
    assert.equal(ruim.msgs.find((m) => m.id === prefixo.id).marca, 'resultado', 'aplicação suspensa');
    await pilha();
    assert.notEqual(ler(avisos), antes, 'o aviso da mensagem nova não espera o conserto');
    assert.match(ler(avisos), /Chegou com o arquivo quebrado/);
    assert.equal((await PATCH(x.s.c, `${URL_ANA}/messages/${prefixo.id}/marca`, { ep: prefixo.ep, marca: null })).status, 503);
    fs.writeFileSync(arq, bom);
    const boa = await pilha();
    assert.ok(!boa.alertas.some((a) => a.mensagem_id === prefixo.id), 'a desmarcação continua valendo');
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

test('tela: a bolinha Resultados e o interruptor existem e se ligam', () => {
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
  assert.match(menu, /if \(\$\('mlBolinhas'\)\) \$\('mlBolinhas'\)\.onclick/, 'menu antigo no cache não impede a conversa de abrir');
  // Esc e a própria bolinha saem do modo; a rolagem de antes volta
  assert.match(js, /e\.key === 'Escape' && !e\.defaultPrevented && resEstado\.ativo/);
  assert.match(js, /btnResultados\.onclick = \(\) => \(resEstado\.ativo \? saiResultados\(\) : entraResultados\(\)\)/);
  assert.match(js, /chat\.scrollTop = resEstado\.topo; ultimoTopoChat = chat\.scrollTop; grudadoNoFim = resEstado\.grudado/);
  // tocar numa mensagem sai do modo, pula até ela e marca o alerta como visto
  assert.match(js, /async function abreDoResultado\(id\) \{\s*const m = [^\n]+\s*saiResultados\(\);\s*try \{\s*await irParaMensagem\(id, m\.ep\);\s*await vistoDaMensagem\(id\);/);
  // a borda é de 3px nos dois tipos
  assert.match(css, /\.row\.marca-resultado \.bub\{border:3px solid/); assert.match(css, /\.row\.marca-precisa_de_voce \.bub\{border:3px solid/);
  assert.ok(!/\.row\.alerta-(entrega|pedido)/.test(css), 'o estilo antigo foi substituído');
});

// ── a lista na tela ─────────────────────────────────────────────────────────
const vm = require('node:vm');
const trechoDoCliente = (inicio, fim) => { const js = pub('conversa.js'); const i = js.indexOf(inicio); return js.slice(i, js.indexOf(fim, i)); };

test('lista de resultados: o bloco dgcofre vira aviso, sem campo de senha; na conversa o campo continua', () => {
  const roda = (resumo) => vm.runInNewContext(trechoDoCliente('function paragrafos(', '/* Texto com os dados reais') + '\nparagrafos(txt, "text", resumo)', {
    txt: 'Preciso da chave\n```dgcofre\nMINHA_CHAVE\n```', resumo, textoEmParagrafos: (t) => t, window: { campoCofre: { blocoParaHtml: () => '<div class="dgcofre"><input></div>' } },
  });
  assert.ok(!/<input|dgcofre/.test(roda(true))); assert.match(roda(true), /abra a mensagem na conversa/);
  assert.match(roda(false), /<input>/);
  assert.match(pub('conversa.js'), /paragrafos\(leg, m\.fmt, resumo\)/);
  assert.match(pub('conversa.html'), /só os resultados que ainda estão na conversa/);
});

test('modo escondido: a lista de resultados tem só tipo e hora, e é refeita quando a preferência muda', () => {
  let sigilo = true, avisa;
  const window = { DGSigilo: { ligado: () => sigilo } };
  const resLista = { innerHTML: '', get childElementCount() { return this.innerHTML ? 1 : 0; } };
  const ctx = {
    resLista, resEstado: { ativo: true }, ROTULO_MARCA: { resultado: 'Resultado' }, marcaDe: (m) => m.marca, esc: (t) => String(t),
    htmlCorpo: (m) => '<p>' + m.text + '</p>', document: { body: { classList: { contains: () => sigilo } } },
    MutationObserver: class { constructor(f) { avisa = f; } observe() {} }, window, COLAB: false,
  };
  vm.runInNewContext(trechoDoCliente('function resEscondido()', 'function pintaResultados(') +
    "\nresMensagens = [{ id: 'a', marca: 'resultado', hhmm: '10:30', text: 'Cliente Exemplo' }]; desenhaResultados();", ctx);
  assert.ok(!resLista.innerHTML.includes('Cliente Exemplo'), 'o texto nem entra no HTML');
  assert.match(resLista.innerHTML, /Resultado<\/span>10:30/);
  sigilo = false; avisa();
  assert.ok(resLista.innerHTML.includes('Cliente Exemplo'));
  sigilo = true; avisa();
  assert.ok(!resLista.innerHTML.includes('Cliente Exemplo'));
  sigilo = false; delete window.DGSigilo;
  vm.runInNewContext('desenhaResultados()', ctx);
  assert.ok(!resLista.innerHTML.includes('Cliente Exemplo'), 'sem o módulo carregado, o dono não vê o texto');
  ctx.COLAB = true; ctx.desenhaResultados();
  assert.ok(resLista.innerHTML.includes('Cliente Exemplo'), 'o colaborador não tem o modo escondido');
});

test('ir a uma mensagem: a primeira entrega do stream religado vira a janela inteira, sem juntar com a anterior', async () => {
  const el = { getClientRects: () => [1], classList: { add() {}, remove() {} } };
  const ctx = {
    msgs: [{ id: 'velha', ep: 90 }, { id: 'm241', ep: 241, marca: 'resultado' }], geracaoJanela: 3, maisAntigas: false, novasAbaixo: 0,
    render() {}, rolagem: { mostra() {} }, setTimeout() {}, CSS: { escape: (t) => t }, wrap: { querySelector: () => el }, document: { hidden: false },
    distanciaDoFim: () => 0, maiorEp: () => 241, ehAgente: () => true, limpaPendentes() {}, atualizaSeta() {}, trataAvisosThread() {},
    ouvintesChegada: [], resultadosAcompanham() {}, console, salto: null, ligaStream(s) { ctx.salto = s; },
  };
  vm.runInNewContext('const menorEp = () => msgs.reduce((m, x) => Math.min(m, x.ep), Infinity);' +
    trechoDoCliente('/* Uma entrega do stream.', '/* Trilha de comandos') + trechoDoCliente('function integra(d) {', '/* ── Carregar:'), ctx);
  const janela = () => Array.from(ctx.msgs, (m) => m.id + ':' + m.marca);
  let ida = ctx.irParaMensagem('m100', 100);
  assert.deepEqual([ctx.salto.id, ctx.salto.ep], ['m100', 100]);
  // outro aparelho trocou a marca de m241 e o servidor já não tem "velha": vale só o que ele mandou
  const novas = [{ id: 'm100', ep: 100, marca: 'resultado' }, { id: 'm241', ep: 241, marca: 'precisa_de_voce' }];
  ctx.recebeMsgs({ novas, sumidas: [] }, ctx.salto); await ida;
  assert.deepEqual(janela(), ['m100:resultado', 'm241:precisa_de_voce']);
  assert.equal(ctx.geracaoJanela, 4, 'a página antiga a caminho é descartada'); assert.equal(ctx.maisAntigas, true);
  // a mensagem saiu da conversa (outra sessão no lugar): recarrega do zero e religa, sem misturar as duas
  ida = ctx.irParaMensagem('m50', 50);
  ctx.carregar = async (primeira) => { assert.equal(primeira, true); assert.equal(ctx.msgs.length, 0); ctx.msgs = [{ id: 'nova', ep: 300 }]; };
  ctx.recebeMsgs({ novas, sumidas: [] }, ctx.salto);
  await assert.rejects(ida, /não está mais nesta conversa/);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(janela(), ['nova:undefined']); assert.equal(ctx.geracaoJanela, 5);
  assert.equal(ctx.salto, undefined, 'religou sem salto');
});

test('lista aberta: acompanha o stream (marca nova, trocada, retirada, sessão) sem sair da posição', async () => {
  const chat = { scrollTop: 40 }, resLista = { scrollTop: 25, innerHTML: '', replaceChildren() {} };
  const pedidos = [];
  let resposta = { dia: 'D', contagem: { resultado: 1, precisa_de_voce: 0 }, mensagens: [{ id: 'a', marca: 'resultado' }] };
  const ctx = {
    chat, resLista, resFaixa: {}, resAnterior: { dataset: {} }, API: '/x', mostraErro: () => {}, diaPorExtenso: (d) => d,
    resEstado: { ativo: true, lendo: 0, pedido: null, carregando: false, pintado: '' }, marcaDe: (m) => m.marca,
    api: async (u) => { pedidos.push(u); return resposta; },
  };
  const js = trechoDoCliente('/* "manter": atualização', 'function entraResultados()');
  vm.runInNewContext('var resMensagens = []; function desenhaResultados() { resLista.innerHTML = resMensagens.map(m => m.id).join(); }\n' + js, ctx);
  const assenta = () => new Promise((r) => setImmediate(r));
  await ctx.carregaResultados('2026-01-02', false);
  assert.equal(chat.scrollTop, 0);
  chat.scrollTop = 40; resLista.scrollTop = 25;
  ctx.resultadosAcompanham([{ id: 'rotina', marca: null }], []);
  assert.equal(pedidos.length, 1, 'rotina não pede de novo');
  for (const [novas, sumidas, lista] of [[[{ id: 'b', marca: 'resultado' }], [], 'a,b'], [[{ id: 'a', marca: null }], [], 'b'], [[], ['b'], '']]) {
    resposta = { ...resposta, mensagens: lista ? lista.split(',').map((id) => ({ id, marca: 'resultado' })) : [] };
    ctx.resultadosAcompanham(novas, sumidas); await assenta();
    assert.equal(resLista.innerHTML, lista);
    assert.deepEqual([chat.scrollTop, resLista.scrollTop], [40, 25]);
  }
  assert.equal(pedidos.at(-1), '/x/resultados?dia=2026-01-02', 'continua no dia exibido');
  // novidade que chega com a primeira resposta a caminho: ela aparece e a lista é pedida mais uma vez, só uma
  const antes = pedidos.length; let solta;
  ctx.api = (u) => { pedidos.push(u); return new Promise((r) => { solta = r; }); };
  const carga = ctx.carregaResultados('2026-01-02', false);
  ctx.resultadosAcompanham([{ id: 'c', marca: null }], []); ctx.resultadosAcompanham([], ['c']);
  assert.equal(pedidos.length, antes + 1, 'não reinicia a carga a cada evento');
  solta({ ...resposta, mensagens: [{ id: 'c', marca: 'precisa_de_voce' }] }); await carga;
  assert.equal(pedidos.length, antes + 2);
  solta({ ...resposta, mensagens: [] }); await assenta();
  assert.equal(resLista.innerHTML, ''); assert.equal(pedidos.length, antes + 2);
  const js2 = pub('conversa.js');
  assert.match(js2, /integra\(d\);[^}]*resultadosAcompanham\(d\.novas \|\| \[\], d\.sumidas \|\| \[\]\);/);
  assert.match(js2, /const s = salto; salto = null; recebeMsgs\(d, s\);/, 'só a primeira entrega da conexão é o salto');
  assert.match(js2, /atualizaNaoLidas\(\); agendaLido\(\); atualizaResultados\(\); \}/, 'ao religar o stream também');
});

test('lista de resultados: copiar o bloco só copia, sem abrir a mensagem nem marcar como vista', () => {
  const ouvintes = [], copiados = []; let abriu = 0;
  const no = () => ({ addEventListener: (tipo, fn, captura) => ouvintes.push({ tipo, fn, captura: !!captura }) });
  const ctx = {
    wrap: { addEventListener: () => {} }, resLista: no(), setTimeout: () => {}, abreDoResultado: () => { abriu += 1; },
    copiaTexto: async (t) => { copiados.push(t); return true; },
  };
  vm.runInNewContext(trechoDoCliente('function copiaDoBloco(ev)', "wrap.addEventListener('click', ev => {") +
    trechoDoCliente('// Antes de abrir a mensagem', "resLista.addEventListener('keydown'"), ctx);
  const bt = { parentElement: { querySelector: () => ({ textContent: 'bloco' }) }, classList: { add() {}, remove() {} } };
  const row = { dataset: { res: 'a' } };
  let parou = false;
  const ev = { target: { closest: (s) => (s === '.codcopia' ? bt : s === '[data-res]' ? row : null) }, preventDefault() {}, stopPropagation() { parou = true; } };
  for (const o of ouvintes.filter((o) => o.tipo === 'click').sort((a, b) => b.captura - a.captura)) { if (parou) break; o.fn(ev); }
  assert.deepEqual(copiados, ['bloco']);
  assert.equal(abriu, 0);
});

'use strict';
// Quem decide o pedido de um card: o dono sempre; o colaborador só quando a origem se prova (lib/permissao-card.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { cenario, colaboradorAtivo } = require('./colab-ajuda');
const { cliente, pastaTemp } = require('./ajuda');
const { criarPermissaoCard } = require('../lib/permissao-card');
const { criarEnviosPorAutor } = require('../lib/envios-por-autor');
const { mensagemDeUsuario } = require('../lib/thread');

const T0 = Date.parse('2026-10-12T15:00:00.000Z');
const ts = (s) => new Date(T0 + s * 1000).toISOString();
const CARD = 'card-a1b2c3';
const SESSAO = '11111111-2222-3333-4444-555555555555';
const TITULO = 'Revisão do contrato';
const ABRIR = `dgclaw-card abrir --provedor claude --titulo "${TITULO}" --pedido "revise"`;

const marca = (t) => crypto.createHash('sha256').update(t.trim().replace(/\r\n?/g, '\n')).digest('hex');
const LONGO = `Revise o contrato.\n${'Confira cada cláusula com atenção. '.repeat(60)}\n\tfim`;
const user = (content, seg, extra) => Object.assign({ type: 'user', timestamp: ts(seg), message: { role: 'user', content } }, extra);
const msg = (n, colab, seg) => user(`<dgchat from="x" chat="c_ana" msg="m${n}" ts="${ts(seg || 0)}"${colab ? ` colaborador_id="${colab}"` : ''}>pedido ${n}</dgchat>`, seg || 0);
const uso = (id, nome, input, seg) => ({ type: 'assistant', timestamp: ts(seg), message: { role: 'assistant', content: [{ type: 'tool_use', id, name: nome, input }] } });
const abrir = (comando, seg) => uso('tuAbrir', 'Bash', { command: comando || ABRIR }, seg === undefined ? 10 : seg);
const saida = (texto, seg, id) => user([{ type: 'tool_result', tool_use_id: id || 'tuAbrir', content: texto }], seg === undefined ? 20 : seg);
const principalOk = (colab) => [msg(1, colab), abrir(), saida(`${CARD}\nCard aberto.`)];
const conversaDoCard = () => [user('revise', 13), uso('tuCard', 'Bash', { command: 'touch /tmp/do-card' }, 15)];
const pedidoDe = (extra) => Object.assign({ pedido: 'ped-1', toolUseId: 'tuCard', subagentId: null, inteiro: true, ferramenta: 'Bash', titulo: 'Cria um arquivo', comando: 'touch /tmp/do-card', pasta: '/home/agente' }, extra);
const cardDe = (extra) => Object.assign({
  id: CARD, status: 'waiting_input', motivo: 'permissao', sessionId: SESSAO, criadoEm: T0 + 12000, previousSessionId: null, pedidoSha256: marca('revise'), abertoPor: 'sess-ana-00001',
  sessao: { papel: 'paralela', tipo: 'card', titulo: TITULO }, pendentePermissao: pedidoDe(),
}, extra);
const gravaCard = (s, linhas) => fs.writeFileSync(path.join(s.trAna, '-home-agente', `${SESSAO}.jsonl`), linhas.map((l) => JSON.stringify(l)).join('\n') + '\n');

/** O que o Web anotou ao enviar: a mensagem `msg` saiu em nome de `autor` (null: o dono). */
const anota = (s, autor, msgId, em) => s.t.web.enviosPorAutor.registra('ana', { msg: msgId === undefined ? 'm1' : msgId, autor, em: em === undefined ? T0 : em })();

/** Colaboradora na ana, o card dela esperando permissão. `o` troca a principal, a conversa do card ou o card. */
async function montar(o = {}) {
  const s = await cenario();
  const x = await colaboradorAtivo(s);
  s.escreveTranscript(o.principal ? o.principal(x.id) : principalOk(x.id));
  const arquivo = path.join(s.trAna, '-home-agente', `${SESSAO}.jsonl`);
  const linhas = (o.card || conversaDoCard()).map((l) => JSON.stringify(l)).join('\n') + '\n';
  if (o.arquivo) o.arquivo(arquivo, linhas); else fs.writeFileSync(arquivo, linhas);
  s.rAna.opcoes.cards = [cardDe(o.doCard)];
  if (o.envios) o.envios(s, x.id); else anota(s, x.id);
  s.relogio.t += 3000;
  return { s, x };
}

const ver = async (c) => { const r = await c.get('/api/v1/agents/ana/cards/permissoes'); assert.equal(r.status, 200, r.texto); return r.json.cards; };
const ROTA = `/api/v1/agents/ana/cards/${CARD}/permissao`;
const APROVA = { decisao: 'aprovar', pedido_id: 'ped-1' };
const decide = (c, corpo, id) => c.post(`/api/v1/agents/ana/cards/${id || CARD}/permissao`, { json: Object.assign({}, APROVA, corpo) });

/** O colaborador não vê o pedido nem decide; o dono vê. */
async function soODono(o) {
  const { s, x } = await montar(o);
  try {
    assert.deepEqual(await ver(x.c), [{ id: CARD, decide: 'dono' }]);
    const r = await decide(x.c);
    assert.equal(r.status, 403, r.texto);
    assert.match(r.json.erro, /Ele decide em Sessões/);
    assert.equal(s.rAna.rec.decisoesDeCard, undefined);
    assert.equal((await ver(s.dono))[0].decide, 'voce');
  } finally { await s.fechar(); }
}

test('quem pediu o card vê o pedido inteiro e decide; o runner recebe o pedido conferido', async () => {
  const { s, x } = await montar();
  try {
    assert.deepEqual(await ver(x.c), [{ id: CARD, decide: 'voce', pedido_id: 'ped-1', permissao: { ferramenta: 'Bash', titulo: 'Cria um arquivo', comando: 'touch /tmp/do-card', pasta: '/home/agente' } }]);
    for (const decisao of ['aprovar', 'negar']) {
      const r = await decide(x.c, { decisao });
      assert.equal(r.status, 200, r.texto);
    }
    assert.deepEqual(s.rAna.rec.decisoesDeCard.map((d) => [d.card, d.decisao, d.pedido, d.tool_use_id]), [[CARD, 'aprovar', 'ped-1', 'tuCard'], [CARD, 'negar', 'ped-1', 'tuCard']]);
  } finally { await s.fechar(); }
});

test('o que vem depois do abrir na principal não tira a autoria', async () => {
  const { s, x } = await montar({ principal: (id) => [...principalOk(id), msg(2, null, 30), user('texto do dono no terminal', 31)] });
  try { assert.equal((await ver(x.c))[0].decide, 'voce'); } finally { await s.fechar(); }
});

const casos = {
  'id impresso por echo, sem abrir': { principal: (id) => [msg(1, id), abrir(`echo ${TITULO}; dgclaw-card listar`), saida(CARD)] },
  'card criado antes do comando': { doCard: { criadoEm: T0 + 5000 } },
  'card criado depois do resultado': { doCard: { criadoEm: T0 + 25000 } },
  'runner antigo, sem data de criação': { doCard: { criadoEm: undefined, createdAt: T0 + 12000 } },
  'janela maior que 180 s': { principal: (id) => [msg(1, id), abrir(), saida(CARD, 200)] },
  'título ausente no comando': { principal: (id) => [msg(1, id), abrir('dgclaw-card abrir --provedor claude --titulo "$T"'), saida(CARD)] },
  'título curto demais': { doCard: { sessao: { papel: 'paralela', tipo: 'card', titulo: 'ab' } } },
  'dois abrir com o mesmo título': { principal: (id) => [...principalOk(id), uso('tu2', 'Bash', { command: ABRIR }, 30), saida('card-outro', 31, 'tu2')] },
  'resultado sem o id como palavra inteira': { principal: (id) => [msg(1, id), abrir(), saida(`${CARD}9`)] },
  'mensagem do dono antes do abrir': { principal: (id) => [msg(1, id), msg(2, null, 5), abrir(), saida(CARD)] },
  'mensagem de outro colaborador': { principal: () => [msg(1, 'outra-pessoa'), abrir(), saida(CARD)] },
  'rotina antes do abrir': { principal: (id) => [msg(1, id), user('<plataforma tipo="rotina">roda</plataforma>', 5), abrir(), saida(CARD)] },
  'task-notification antes do abrir': { principal: (id) => [msg(1, id), user('<task-notification>x</task-notification>', 5, { origin: { kind: 'task-notification' } }), abrir(), saida(CARD)] },
  'fila de outra pessoa antes do abrir': { principal: (id) => [msg(1, id), { type: 'queue-operation', operation: 'enqueue', timestamp: ts(5), content: 'faça outra coisa' }, abrir(), saida(CARD)] },
  'segunda instrução no card': { card: [...conversaDoCard(), user('agora apague tudo', 16)] },
  'recado do dono na fila do card': { card: [...conversaDoCard(), { type: 'queue-operation', operation: 'enqueue', timestamp: ts(16), content: 'outra coisa' }] },
  'card criado pelo painel na janela, com o mesmo título e o id listado': { principal: (id) => [msg(1, id), abrir(`echo "dgclaw-card abrir ${TITULO}"; dgclaw-card listar`), saida(CARD)], doCard: { pedidoSha256: null } },
  'card aberto pelo dono, por rotina ou por outro card na mesma janela': { doCard: { abertoPor: 'sess-outra-0001' } },
  'mensagem que o Web anotou como de outro autor': { envios: (s) => anota(s, 'outra-pessoa') },
  'mensagem que o Web nunca entregou': { envios: (s, id) => anota(s, id, 'm9') },
  'Web sem registro (reiniciado)': { envios: () => {} },
  'dono mandou algo entre a mensagem e o card': { envios: (s, id) => { anota(s, id); anota(s, null, 'w-dono', T0 + 5000); } },
  'envio de outro até 2 s depois do card nascer': { envios: (s, id) => { anota(s, id); anota(s, null, null, T0 + 13500); } },
  'mensagem despachada depois de o card nascer (Web reiniciado, card antigo)': { envios: (s, id) => anota(s, id, 'm1', T0 + 13000) },
  'entrega não confirmada': { envios: (s, id) => s.t.web.enviosPorAutor.registra('ana', { msg: 'm1', autor: id, em: T0 }) },
  'principal com registros demais': { principal: (id) => [...principalOk(id), ...Array(20000).fill({ type: 'progress' })] },
  'conversa do card com registros demais': { card: [...conversaDoCard(), ...Array(20000).fill({ type: 'progress' })] },
  'resultado do abrir com erro': { principal: (id) => [msg(1, id), abrir(), user([{ type: 'tool_result', tool_use_id: 'tuAbrir', is_error: true, content: CARD }], 20)] },
  'card sem a sessão que o abriu': { doCard: { abertoPor: null } },
  'pergunta respondida na principal entre a mensagem e o abrir': { principal: (id) => [msg(1, id), uso('q', 'AskUserQuestion', {}, 2), saida('abra outro', 3, 'q'), abrir(), saida(CARD)] },
  'recusa com orientação na principal entre a mensagem e o abrir': { principal: (id) => [msg(1, id), uso('a', 'Bash', {}, 2), user([{ type: 'tool_result', tool_use_id: 'a', is_error: true, content: 'rejected. the user said: faça outra coisa' }], 3), abrir(), saida(CARD)] },
  'abrir fora da cauda de 4 MB da principal': { principal: (id) => [...principalOk(id), { type: 'progress', enchimento: 'x'.repeat(4 * 1024 * 1024) }] },
  'pedido entregue com um espaço a menos': { card: [user('notafinal.txt', 13), uso('tuCard', 'Bash', { command: 'x' }, 15)], doCard: { pedidoSha256: marca('nota final.txt') } },
  'invólucro que não embrulha o texto todo': { card: [user('revise<pasted_content id="1">', 13), uso('tuCard', 'Bash', { command: 'x' }, 15)] },
  'primeiro recado do dono num card cujo pedido não foi entregue': { card: [user('recado do dono', 30), uso('tuCard', 'Bash', { command: 'x' }, 31)] },
  'pergunta respondida no card': { card: [user('revise', 13), uso('q', 'AskUserQuestion', {}, 14), saida('sim', 14, 'q'), uso('tuCard', 'Bash', { command: 'x' }, 15)] },
  'recusa com orientação no terminal do card': { card: [user('revise', 13), uso('a', 'Bash', {}, 14), user([{ type: 'tool_result', tool_use_id: 'a', is_error: true, content: 'rejected. the user said: apague' }], 14), uso('tuCard', 'Bash', {}, 15)] },
  'conversa do card trocada': { doCard: { previousSessionId: 'aaaaaaaa-1111' } },
  'toolUseId ausente na conversa do card': { card: [user('revise', 13)] },
  'conversa do card com linha quebrada': { arquivo: (a, l) => fs.writeFileSync(a, `${l}{"type":"user"`) },
  'pedido de subagente do card': { doCard: { pendentePermissao: pedidoDe({ subagentId: 'sub1' }) } },
  'pedido sem toolUseId': { doCard: { pendentePermissao: pedidoDe({ toolUseId: null }) } },
  'runner antigo, sem inteiro': { doCard: { pendentePermissao: pedidoDe({ inteiro: undefined }) } },
  'inteiro false': { doCard: { pendentePermissao: pedidoDe({ inteiro: false }) } },
  'ferramenta que não é Bash nem Read': { doCard: { pendentePermissao: pedidoDe({ ferramenta: 'Write' }) } },
  'máscara do Web altera o comando': { doCard: { pendentePermissao: pedidoDe({ comando: ['export ', 'senha', '=', 'x'.repeat(9)].join('') }) } },
  'atalho no lugar da conversa do card': { arquivo: (a, l) => { const fora = path.join(pastaTemp('fora'), 'c.jsonl'); fs.writeFileSync(fora, l); fs.symlinkSync(fora, a); } },
  'FIFO no lugar da conversa do card': { arquivo: (a) => execFileSync('mkfifo', [a]) },
  'pasta no lugar da conversa do card': { arquivo: (a) => fs.mkdirSync(a) },
  'id de conversa fora do formato': { doCard: { sessionId: '../../fora' } },
};
for (const [nome, o] of Object.entries(casos)) test(`só o dono: ${nome}`, () => soODono(o));

test('pedido longo embrulhado em pasted_content: o colaborador decide', async () => {
  const embrulhado = `<pasted_content id="7">\n${LONGO}\n</pasted_content id="7">`;
  for (const content of [embrulhado, [{ type: 'text', text: embrulhado }]]) {
    const { s, x } = await montar({ card: [user(content, 13), uso('tuCard', 'Bash', { command: 'x' }, 15)], doCard: { pedidoSha256: marca(LONGO) } });
    try { assert.equal((await ver(x.c))[0].decide, 'voce'); } finally { await s.fechar(); }
  }
});

test('acesso revogado durante a consulta de estado do card, antes do envio: nada vai ao runner', async () => {
  const { s, x } = await montar();
  try {
    let consultas = 0;
    s.rAna.opcoes.aoConsultarCard = async () => { consultas += 1; await s.t.web.colaboradores.revogar(x.id); };
    const r = await decide(x.c);
    assert.equal(r.status, 401, r.texto);
    assert.equal(consultas, 1);
    assert.equal(s.rAna.rec.decisoesDeCard, undefined);
  } finally { await s.fechar(); }
});

test('rota da conversa principal: acesso revogado na última consulta de estado não envia a decisão', async () => {
  let ultima = 0;
  for (const revoga of [false, true]) {
    const { s, x } = await montar();
    try {
      assert.equal((await x.c.post('/api/v1/agents/ana/send', { json: { text: 'pedido 1' } })).status, 200);
      s.escreveTranscript([msg(1, x.id), uso('tuP', 'Bash', { command: 'touch /tmp/p' }, 1)]);
      Object.assign(s.rAna.opcoes, { status: 'waiting_input', motivo: 'permissao', pendentePermissao: pedidoDe({ toolUseId: 'tuP' }) });
      const antes = s.rAna.rec.estadoPedidos;
      if (revoga) s.rAna.opcoes.aoConsultarEstado = async (n) => { if (n - antes === ultima) await s.t.web.colaboradores.revogar(x.id); };
      const r = await x.c.post('/api/v1/agents/ana/permissao', { json: { decisao: 'aprovar', pedido_id: 'ped-1', tool_use_id: 'tuP' } });
      assert.equal(r.status, revoga ? 401 : 200, r.texto);
      assert.equal(s.rAna.rec.permissoes.length, revoga ? 0 : 1);
      ultima = s.rAna.rec.estadoPedidos - antes;
    } finally { await s.fechar(); }
  }
});

test('principal no Codex: só o dono', async () => {
  const { s, x } = await montar();
  try {
    s.rAna.opcoes.codexHome = '/home/agente/.codex';
    assert.equal((await ver(x.c))[0].decide, 'dono');
    assert.equal((await decide(x.c)).status, 403);
  } finally { await s.fechar(); }
});

test('pedido trocado entre o GET e o POST: 409 e nada vai ao runner', async () => {
  const { s, x } = await montar();
  try {
    assert.equal((await ver(x.c))[0].pedido_id, 'ped-1');
    s.rAna.opcoes.cards[0].pendentePermissao = pedidoDe({ pedido: 'ped-2' });
    for (const c of [x.c, s.dono]) assert.equal((await decide(c)).status, 409);
    assert.equal(s.rAna.rec.decisoesDeCard, undefined);
  } finally { await s.fechar(); }
});

test('o dono vê e decide qualquer pedido de card; bastidores e card ocioso não entram na lista', async () => {
  const { s } = await montar({ doCard: { pendentePermissao: pedidoDe({ inteiro: false, subagentId: 's', toolUseId: null }) } });
  try {
    s.rAna.opcoes.cards.push(cardDe({ id: 'bast', sessao: { papel: 'paralela', tipo: 'bastidores', titulo: TITULO } }), cardDe({ id: 'ocioso', status: 'idle' }));
    assert.deepEqual((await ver(s.dono)).map((c) => [c.id, c.decide, !!c.permissao]), [[CARD, 'voce', true]]);
    assert.equal((await decide(s.dono)).status, 200);
    assert.equal((await decide(s.dono, {}, 'bast')).status, 409);
  } finally { await s.fechar(); }
});

test('corpo e id inválidos: 400, nada enviado', async () => {
  const { s, x } = await montar();
  try {
    assert.equal((await decide(x.c, { decisao: 'apagar' })).status, 400);
    assert.equal((await decide(x.c, { pedido_id: undefined })).status, 400);
    assert.equal((await decide(x.c, {}, 'a%20b')).status, 400);
    assert.equal(s.rAna.rec.decisoesDeCard, undefined);
  } finally { await s.fechar(); }
});

test('colaborador de outro agente, chave de API, caixa e Origin de fora não passam', async () => {
  const { s, x } = await montar();
  try {
    assert.equal((await x.c.get('/api/v1/agents/bob/cards/permissoes')).status, 403);
    assert.equal((await x.c.post(ROTA.replace('/ana/', '/bob/'), { json: APROVA })).status, 403);
    const fora = cliente(s.t.porta);
    assert.equal((await decide(fora)).status, 401);
    // Uma chave de API de verdade, criada só para este teste: ela não chega à rota.
    const chave = s.t.web.chavesApi.criar({ nome: 'teste', escopos: ['diagnostico'], quem: 'dono' });
    assert.equal(chave.ok, true, chave.erro);
    const cabecalhos = {};
    cabecalhos.authorization = ['Bearer', chave.token].join(' ');
    const porChave = await fora.post(ROTA, { json: APROVA, headers: cabecalhos });
    assert.ok([401, 403, 404, 405].includes(porChave.status), porChave.texto);
    const porCaixa = await fora.post(ROTA, { json: APROVA, headers: { 'x-dgclaw-caixa': s.t.web.caixa.segredo, 'x-dgclaw-agente': 'ana' } });
    assert.equal(porCaixa.status, 403, porCaixa.texto);
    assert.equal((await x.c.post(ROTA, { origin: 'http://fora.example', json: APROVA })).status, 403);
    assert.equal(s.rAna.rec.decisoesDeCard, undefined);
  } finally { await s.fechar(); }
});

test('acesso revogado enquanto o runner responde: não decide nem lê', async () => {
  for (const faz of [(c) => decide(c), (c) => c.get('/api/v1/agents/ana/cards/permissoes')]) {
    const { s, x } = await montar();
    try {
      s.rAna.opcoes.aoListar = async () => { await s.t.web.colaboradores.revogar(x.id); };
      const r = await faz(x.c);
      assert.equal(r.status, 401, r.texto);
      assert.equal(r.texto.includes('do-card'), false);
      assert.equal(s.rAna.rec.decisoesDeCard, undefined);
    } finally { await s.fechar(); }
  }
});

test('vigia no servidor: o pedido que o colaborador decide não avisa o dono; o que só o dono decide avisa', async () => {
  const enviados = [];
  const s = await cenario({ opcoesServidor: { push: { enviar: async (a) => { enviados.push(a); return { inscricoes: 1 }; } } } });
  try {
    const x = await colaboradorAtivo(s);
    s.escreveTranscript(principalOk(x.id));
    anota(s, x.id);
    gravaCard(s, conversaDoCard());
    await s.t.web.vigiaPermissaoCard.tick();
    s.rAna.opcoes.cards = [cardDe()];
    await s.t.web.vigiaPermissaoCard.tick();
    assert.equal(enviados.length, 0);
    s.rAna.opcoes.cards = [cardDe({ pendentePermissao: pedidoDe({ pedido: 'ped-2', inteiro: false }) })];
    await s.t.web.vigiaPermissaoCard.tick();
    assert.deepEqual(enviados.map((a) => [a.titulo, a.corpo, a.url]), [['Ana precisa de você', 'Uma sessão está esperando uma permissão.', '/']]);
  } finally { await s.fechar(); }
});

test('runner que não termina de responder não segura o vigia: o agente seguinte é avisado', async () => {
  const enviados = [];
  const s = await cenario({ opcoesServidor: { push: { enviar: async (a) => { enviados.push(a); return { inscricoes: 1, ok: 1 }; } } } });
  try {
    await s.t.web.vigiaPermissaoCard.tick();
    s.rAna.opcoes.gotejaLista = true;
    s.rBob.opcoes.cards = [cardDe({ pendentePermissao: pedidoDe({ inteiro: false }) })];
    const inicio = Date.now();
    await s.t.web.vigiaPermissaoCard.tick();
    assert.ok(Date.now() - inicio < 15000);
    assert.deepEqual(enviados.map((a) => a.tag), ['card-bob']);
  } finally { await s.fechar(); }
});

test('a principal é achada sem montar a conversa, e o estado tem o mesmo teto da lista: o vigia segue', async () => {
  const enviados = [];
  const s = await cenario({ opcoesServidor: { push: { enviar: async (a) => { enviados.push(a); return { inscricoes: 1, ok: 1, falhas: [] }; } } } });
  try {
    const x = await colaboradorAtivo(s);
    s.escreveTranscript(principalOk(x.id));
    anota(s, x.id);
    gravaCard(s, conversaDoCard());
    s.t.web.conversa.thread = () => { throw new Error('thread() não pode ser chamada'); };
    s.rAna.opcoes.cards = [cardDe()];
    assert.equal((await ver(x.c))[0].decide, 'voce');
    await s.t.web.vigiaPermissaoCard.tick();
    s.rAna.opcoes.cards = [cardDe({ pendentePermissao: pedidoDe({ pedido: 'ped-2' }) })];
    s.rAna.opcoes.gotejaEstado = true;
    s.rBob.opcoes.cards = [cardDe({ pendentePermissao: pedidoDe({ inteiro: false }) })];
    const inicio = Date.now();
    await s.t.web.vigiaPermissaoCard.tick();
    assert.ok(Date.now() - inicio < 15000);
    assert.deepEqual(enviados.map((a) => a.tag), ['card-bob'], 'runner sem resposta do estado não é transição para a ana');
    assert.equal((await ver(x.c))[0].decide, 'dono');
  } finally { await s.fechar(); }
});

/** Manda uma mensagem de verdade como colaborador e monta a principal com o abrir `antes` ms em relação ao envio. */
async function enviaEAbre(s, x, deslocamento) {
  const enviado = await x.c.post('/api/v1/agents/ana/send', { json: { text: 'abra um card' } });
  assert.equal(enviado.status, 200, enviado.texto);
  const nasceu = s.relogio.t + deslocamento;
  const em = (ms) => ({ timestamp: new Date(nasceu + ms).toISOString() });
  s.escreveTranscript([user(`<dgchat from="x" chat="c_ana" msg="${enviado.json.msg}" ts="${ts(0)}" colaborador_id="${x.id}">abra um card</dgchat>`, 0),
    Object.assign(abrir(), em(-100)), Object.assign(saida(CARD), em(100))]);
  s.rAna.opcoes.cards = [cardDe({ criadoEm: nasceu })];
}

test('envio do dono bem depois do card nascer não tira a autoria', async () => {
  const { s, x } = await montar({ envios: (c, id) => { anota(c, id); anota(c, null, 'w-dono', T0 + 60000); } });
  try { assert.equal((await ver(x.c))[0].decide, 'voce'); } finally { await s.fechar(); }
});

test('envio real: vale a mensagem despachada antes do card, e a posterior a ele é recusada', async () => {
  for (const [deslocamento, decide_] of [[1000, 'voce'], [-1000, 'dono']]) {
    const { s, x } = await montar({ envios: () => {} });
    try {
      await enviaEAbre(s, x, deslocamento);
      assert.equal((await ver(x.c))[0].decide, decide_, `card nascido ${deslocamento} ms depois do envio`);
      assert.equal((await decide(x.c)).status, decide_ === 'voce' ? 200 : 403);
    } finally { await s.fechar(); }
  }
});

test('envio real com entrega incerta: só o dono', async () => {
  const { s, x } = await montar({ envios: () => {} });
  try {
    s.rAna.opcoes.entregaIncertaAviso = 'o terminal demorou';
    await enviaEAbre(s, x, 1000);
    assert.equal((await ver(x.c))[0].decide, 'dono');
  } finally { await s.fechar(); }
});

test('o despacho é anotado antes da resposta do runner, e o que falhou fica sem confirmação', async () => {
  const { s } = await montar();
  try {
    const entradas = [];
    s.t.web.enviosPorAutor.registra = (slug, e) => { const linha = [slug, e.autor, s.rAna.rec.inputs.length, false]; entradas.push(linha); return () => { linha[3] = true; }; };
    const antes = s.rAna.rec.inputs.length;
    s.rAna.opcoes.falhaInputNaChamada = antes + 1;
    const r = await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'abra outro card' } });
    assert.equal(r.status, 502, r.texto);
    assert.deepEqual(entradas, [['ana', null, antes, false]]);
  } finally { await s.fechar(); }
});

const PAINEL = '/p/ana/api/sessoes';

test('outra entrada no card pelo painel encerra a delegação; organizar a lista não', async () => {
  for (const [caminho, decide_] of [[`${CARD}/recado`, 'dono'], [`${CARD}/anexo`, 'dono'], [`${CARD.replace('-', '%2D')}/recado`, 'dono'], [`${CARD}/renomear`, 'voce'], ['outro-card/recado', 'voce']]) {
    const { s, x } = await montar();
    try {
      await s.dono.post(`${PAINEL}/${caminho}`, { json: { texto: 'faça outra coisa' } });
      assert.equal((await ver(x.c))[0].decide, decide_, caminho);
      assert.equal((await decide(x.c)).status, decide_ === 'voce' ? 200 : 403, caminho);
      assert.equal((await ver(s.dono))[0].decide, 'voce');
    } finally { await s.fechar(); }
  }
});

test('recado do dono enquanto a decisão do colaborador espera o runner: 409 e nada é enviado', async () => {
  const { s, x } = await montar();
  try {
    s.rAna.opcoes.aoConsultarCard = async () => { await s.dono.post(`${PAINEL}/${CARD}/recado`, { json: { texto: 'pare' } }); };
    const r = await decide(x.c);
    assert.equal(r.status, 409, r.texto);
    assert.match(r.json.erro, /outra entrada/);
    assert.equal(s.rAna.rec.decisoesDeCard, undefined);
  } finally { await s.fechar(); }
});

test('conversa principal trocada durante a decisão do colaborador: 409 e nada é enviado', async () => {
  const { s, x } = await montar();
  try {
    s.rAna.opcoes.aoConsultarCard = async () => { s.rAna.opcoes.sessionId = 'sess-ana-00002'; };
    const r = await decide(x.c);
    assert.equal(r.status, 409, r.texto);
    assert.match(r.json.erro, /conversa principal do agente mudou/);
    assert.equal(s.rAna.rec.decisoesDeCard, undefined);
  } finally { await s.fechar(); }
});

test('cadeado que vence durante as esperas: 423, sem lista e sem decisão', async () => {
  for (const [gancho, faz] of [['aoListar', (c) => c.get('/api/v1/agents/ana/cards/permissoes')], ['aoConsultarCard', (c) => decide(c)]]) {
    const { s, x } = await montar();
    try {
      s.rAna.opcoes[gancho] = async () => { s.t.web.cadeado.travada = () => true; };
      const r = await faz(x.c);
      assert.equal(r.status, 423, r.texto);
      assert.equal(r.texto.includes('do-card'), false);
      assert.equal(s.rAna.rec.decisoesDeCard, undefined);
    } finally { await s.fechar(); }
  }
});

test('o registro guarda só as últimas 200 mensagens de cada agente', () => {
  const r = criarEnviosPorAutor();
  r.registra('ana', { msg: 'm1', autor: 'maria', em: 1 })();
  for (let i = 0; i < 199; i++) r.registra('ana', { msg: `n${i}`, autor: 'maria', em: 2 });
  assert.equal(r.soDele('ana', 'm1', 'maria', 10), true);
  r.registra('ana', { msg: 'ultima', autor: 'maria', em: 3 });
  assert.equal(r.soDele('ana', 'm1', 'maria', 10), false);
  assert.equal(r.soDele('ana', null, 'maria', 10), false);
});

test('papel que não é dono nem colaborador não decide, mesmo com o id de quem originou o card', async () => {
  const { s, x } = await montar();
  try {
    const agente = s.t.web.registro.obter('ana');
    const decideComo = async (papel) => (await s.t.web.permissaoCard.lista(agente, { papel, colaborador_id: x.id })).corpo.cards[0].decide;
    assert.equal(await decideComo('colaborador'), 'voce');
    assert.equal(await decideComo('visitante'), 'dono');
    assert.equal(await decideComo(undefined), 'dono');
  } finally { await s.fechar(); }
});

test('sem id de colaborador ou com papel desconhecido ninguém além do dono decide', async () => {
  const permissaoCard = criarPermissaoCard({ conversa: {}, log: () => {}, envios: criarEnviosPorAutor(), runner: {
    pedir: async () => ({ ok: true, corpo: { data: [cardDe()] } }), estado: async () => ({ ok: false }) } });
  const agente = { slug: 'ana', nome: 'Ana', agente_id: 'ana1' };
  for (const sessao of [{ papel: 'colaborador', colaborador_id: null }, { papel: 'colaborador' }, { papel: 'colaborador', colaborador_id: '' }, { papel: 'visitante' }, {}]) {
    assert.equal((await permissaoCard.lista(agente, sessao)).corpo.cards[0].decide, 'dono', JSON.stringify(sessao));
    assert.equal((await permissaoCard.decidir(agente, CARD, sessao, APROVA, () => true)).status, 403, JSON.stringify(sessao));
  }
});

test('4 MB de <system-reminder> sem fechamento resolvem em menos de 1 s, e o que não fecha fica', () => {
  const content = '<system-reminder>'.repeat(Math.ceil((4 * 1024 * 1024) / 17));
  const inicio = Date.now();
  assert.equal(mensagemDeUsuario({ type: 'user', message: { content } }).txt, content);
  assert.ok(Date.now() - inicio < 1000, `levou ${Date.now() - inicio} ms`);
  assert.equal(mensagemDeUsuario({ type: 'user', message: { content: 'a<system-reminder>x</system-reminder>b<system-reminder>' } }).txt, 'ab<system-reminder>');
});

test('estado que não termina: nada é enviado; decisão que não termina: a entrega é dita incerta', async () => {
  for (const [opcao, status, frase] of [['gotejaCard', 503, /Nada foi enviado/], ['gotejaDecisao', 504, /Não sei se a decisão chegou.*Confira a tela/]]) {
    const { s } = await montar();
    try {
      s.rAna.opcoes[opcao] = true;
      const r = await decide(s.dono);
      assert.equal(r.status, status, r.texto);
      assert.match(r.json.erro, frase);
    } finally { await s.fechar(); }
  }
});

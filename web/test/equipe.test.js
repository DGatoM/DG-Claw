'use strict';
// Equipe: pessoas, funções, integrações por função, pedido ao Admin, desligamento e isolamento.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const { cenario, colaboradorAtivo } = require('./colab-ajuda');
const { limpaTexto } = require('../lib/equipe-rotas');

const FABRICA = path.join(__dirname, '..', '..', 'templates', 'implantacao', 'funcoes.json');
const sha = (arq) => crypto.createHash('sha256').update(fs.readFileSync(arq)).digest('hex');

/** Cenário com a leitura de integrações trocada por uma função que o teste controla. */
async function comEquipe(opcoes) {
  const leitura = { porAgente: {} };
  const s = await cenario(Object.assign({ opcoesServidor: { lerIntegracoesEquipe: (ag) => leitura.porAgente[ag.slug] || { medido: true, itens: [] } } }, opcoes || {}));
  const cria = async (extra) => {
    const r = await s.dono.post('/api/v1/equipe/pessoas', { json: Object.assign({ nome: 'Maria Souza', email: 'maria@x.com', funcao: 'atendimento', motor: 'claude' }, extra || {}) });
    return r;
  };
  return Object.assign(s, { leitura, cria });
}

test('API: dono lista vazia e vê as funções de fábrica', async () => {
  const s = await comEquipe();
  try {
    const r = await s.dono.get('/api/v1/equipe');
    assert.equal(r.status, 200, r.texto);
    assert.deepEqual(r.json.pessoas, []);
    assert.equal(r.json.funcoes_origem, 'fabrica');
    assert.deepEqual(r.json.funcoes.map((f) => f.id), ['atendimento', 'comercial', 'financeiro', 'administrativo', 'gestao', 'marketing', 'outro']);
    assert.deepEqual(r.json.funcoes.find((f) => f.id === 'financeiro').integracoes, ['banco', 'nota-fiscal', 'gmail']);
    assert.deepEqual(r.json.funcoes.find((f) => f.id === 'outro').integracoes, []);
    assert.ok(r.json.integracoes_catalogo.some((i) => i.id === 'whatsapp' && i.nome === 'WhatsApp'));
    assert.deepEqual(r.json.agentes.map((a) => a.id), ['ana', 'bob']);
  } finally { await s.fechar(); }
});

test('cadastro: grava com modo 600 e devolve a pessoa; e-mail duplicado ativo é 409', async () => {
  const s = await comEquipe();
  try {
    const r = await s.cria({ email: ' Maria@X.com ', agente: 'ana', integracoes_extra: ['gmail', 'gmail'] });
    assert.equal(r.status, 201, r.texto);
    const p = r.json.pessoa;
    assert.equal(p.email, 'maria@x.com');
    assert.equal(p.agente, 'ana');
    assert.deepEqual(p.integracoes_extra, ['gmail']);
    assert.equal(p.desligado_em, null);
    assert.ok(p.criado_em && p.atualizado_em);
    const arq = path.join(s.t.dados, 'equipe', 'equipe.json');
    assert.equal(fs.statSync(arq).mode & 0o777, 0o600);
    assert.equal(JSON.parse(fs.readFileSync(arq, 'utf8')).pessoas.length, 1);
    const dup = await s.cria({ email: 'MARIA@x.com' });
    assert.equal(dup.status, 409); assert.match(dup.json.erro, /e-mail/);
  } finally { await s.fechar(); }
});

test('cadastro: validações estritas com motivo em português', async () => {
  const s = await comEquipe();
  try {
    const casos = [
      [{ nome: '' }, /nome/], [{ nome: 'x'.repeat(81) }, /limite é 80/], [{ nome: 'Ana <b>' }, /não pode ter/], [{ nome: 'Ana\nBob' }, /não pode ter/],
      [{ nome: 'Ana `id`' }, /não pode ter/], [{ nome: 'Ana "x"' }, /não pode ter/], [{ nome: 'Ana $(id)' }, /não pode ter/],
      [{ email: 'sem-arroba' }, /e-mail/], [{ email: 'a@b.com\r\nBcc: x@y.com' }, /e-mail/],
      [{ funcao: 'inexistente' }, /função/], [{ funcao: 'ATENDIMENTO' }, /função/], [{ motor: 'gpt' }, /claude/], [{ motor: undefined }, /motor/],
      [{ agente: 'fantasma' }, /Não existe agente/], [{ agente: 'admin' }, /Admin/], [{ agente: '../x' }, /formato/],
      [{ integracoes_extra: 'gmail' }, /lista/], [{ integracoes_extra: ['Gmail'] }, /não é um id/], [{ integracoes_extra: ['a'.repeat(33)] }, /não é um id/],
    ];
    for (const [parte, rx] of casos) {
      const r = await s.cria(parte);
      assert.equal(r.status, parte.agente === 'fantasma' ? 404 : 400, JSON.stringify(parte) + ' ' + r.texto);
      assert.match(r.json.erro, rx, JSON.stringify(parte));
    }
    assert.equal((await s.dono.get('/api/v1/equipe')).json.pessoas.length, 0);
  } finally { await s.fechar(); }
});

test('cadastro: o limite é de 200 pessoas ativas', async () => {
  const s = await comEquipe();
  try {
    for (let i = 0; i < 200; i++) await s.t.web.equipe.criar({ nome: `Pessoa ${i}`, email: `p${i}@x.com`, funcao: 'outro', motor: 'claude' });
    const r = await s.cria({ email: 'extra@x.com' });
    assert.equal(r.status, 400); assert.match(r.json.erro, /200/);
  } finally { await s.fechar(); }
});

test('edição (PATCH): troca função, motor e extras; valida e não deixa e-mail repetir', async () => {
  const s = await comEquipe();
  try {
    const a = (await s.cria()).json.pessoa;
    const b = (await s.cria({ nome: 'João', email: 'joao@x.com' })).json.pessoa;
    const r = await s.dono.pedir('PATCH', `/api/v1/equipe/pessoas/${a.id}`, { json: { funcao: 'financeiro', motor: 'codex', integracoes_extra: ['crm'] } });
    assert.equal(r.status, 200, r.texto);
    assert.equal(r.json.pessoa.funcao, 'financeiro'); assert.equal(r.json.pessoa.motor, 'codex'); assert.deepEqual(r.json.pessoa.integracoes_extra, ['crm']);
    assert.equal(r.json.pessoa.nome, 'Maria Souza', 'o que não veio não muda');
    assert.equal((await s.dono.pedir('PATCH', `/api/v1/equipe/pessoas/${a.id}`, { json: { email: 'joao@x.com' } })).status, 409);
    assert.equal((await s.dono.pedir('PATCH', `/api/v1/equipe/pessoas/${a.id}`, { json: { funcao: 'xx' } })).status, 400);
    assert.equal((await s.dono.pedir('PATCH', `/api/v1/equipe/pessoas/${b.id}`, { json: { agente: 'bob' } })).json.pessoa.agente, 'bob');
    assert.equal((await s.dono.pedir('PATCH', '/api/v1/equipe/pessoas/naoexiste1', { json: {} })).status, 404);
    assert.equal((await s.dono.pedir('PATCH', '/api/v1/equipe/pessoas/' + a.id, { json: { agente: '' } })).json.pessoa.agente, null);
  } finally { await s.fechar(); }
});

test('desligar é datar: o registro fica, o login de colaborador é revogado e o agente é mantido', async () => {
  const s = await comEquipe();
  try {
    const p = (await s.cria({ agente: 'ana' })).json.pessoa;
    const conv = await s.convida({ agente: 'ana', email: 'maria@x.com', nome: 'Maria' });
    assert.equal(conv.status, 201);
    let lista = (await s.dono.get('/api/v1/equipe')).json.pessoas;
    assert.equal(lista[0].colaborador.convidado, true);
    assert.equal(lista[0].colaborador.entrou, false);

    const r = await s.dono.post(`/api/v1/equipe/pessoas/${p.id}/desligar`);
    assert.equal(r.status, 200, r.texto);
    assert.ok(r.json.pessoa.desligado_em);
    assert.equal(r.json.colaborador_revogado, true);
    assert.match(r.json.agente_mantido, /agente remover ana/);
    const colab = (await s.dono.get('/api/v1/colaboradores')).json.colaboradores;
    assert.equal(colab[0].estado, 'revogado');

    const arq = JSON.parse(fs.readFileSync(path.join(s.t.dados, 'equipe', 'equipe.json'), 'utf8'));
    assert.equal(arq.pessoas.length, 1, 'o registro não é apagado');
    assert.ok(arq.pessoas[0].desligado_em);
    assert.equal((await s.dono.get('/api/v1/equipe')).json.pessoas.length, 0, 'por padrão só as ativas');
    lista = (await s.dono.get('/api/v1/equipe?desligadas=1')).json.pessoas;
    assert.equal(lista[0].estado.codigo, 'desligada');
    assert.equal((await s.dono.post(`/api/v1/equipe/pessoas/${p.id}/desligar`)).status, 409);
    assert.equal((await s.dono.pedir('PATCH', `/api/v1/equipe/pessoas/${p.id}`, { json: { nome: 'Outro' } })).status, 409);
    assert.equal((await s.dono.get(`/api/v1/equipe/pessoas/${p.id}/pedido-ao-admin`)).status, 409);
    assert.equal((await s.cria({ agente: 'ana' })).status, 201, 'o e-mail de quem saiu pode ser cadastrado de novo');
  } finally { await s.fechar(); }
});

test('desligar sem colaborador ligado funciona e diz que não havia login', async () => {
  const s = await comEquipe();
  try {
    const p = (await s.cria()).json.pessoa;
    const r = await s.dono.post(`/api/v1/equipe/pessoas/${p.id}/desligar`);
    assert.equal(r.status, 200);
    assert.equal(r.json.colaborador_revogado, false);
    assert.equal(r.json.agente_mantido, undefined);
  } finally { await s.fechar(); }
});

test('funções: a da instalação vence, a de fábrica nunca é gravada e a da instalação nunca é apagada', async () => {
  const s = await comEquipe();
  const antes = sha(FABRICA);
  try {
    const nova = [{ id: 'recepcao', nome: 'Recepção', descricao: 'Recebe visitas.', integracoes: ['whatsapp', 'agenda'] }, { id: 'outro', nome: 'Outro', descricao: '', integracoes: [] }];
    const r = await s.dono.pedir('PUT', '/api/v1/equipe/funcoes', { json: { funcoes: nova } });
    assert.equal(r.status, 200, r.texto);
    assert.equal(r.json.origem, 'instalacao');
    const g = (await s.dono.get('/api/v1/equipe/funcoes')).json;
    assert.equal(g.origem, 'instalacao'); assert.deepEqual(g.funcoes.map((f) => f.id), ['recepcao', 'outro']);
    const arq = path.join(s.t.dados, 'equipe', 'funcoes.json');
    assert.equal(fs.statSync(arq).mode & 0o777, 0o600);
    assert.equal(sha(FABRICA), antes, 'a de fábrica não muda');
    assert.equal((await s.cria({ funcao: 'recepcao' })).status, 201);
    assert.equal((await s.cria({ email: 'b@x.com', funcao: 'atendimento' })).status, 400, 'função de fábrica removida da instalação não vale mais');

    // arquivo da instalação ilegível: valem as de fábrica, com aviso, e o PUT não sobrescreve
    fs.writeFileSync(arq, '{ quebrado');
    const g2 = (await s.dono.get('/api/v1/equipe/funcoes')).json;
    assert.equal(g2.origem, 'fabrica'); assert.match(g2.aviso, /ilegíveis/);
    const put = await s.dono.pedir('PUT', '/api/v1/equipe/funcoes', { json: { funcoes: nova } });
    assert.equal(put.status, 500); assert.match(put.json.erro, /não o sobrescrevo/);
    assert.equal(fs.readFileSync(arq, 'utf8'), '{ quebrado');
  } finally { await s.fechar(); }
});

test('funções: validação do PUT', async () => {
  const s = await comEquipe();
  try {
    const put = (funcoes) => s.dono.pedir('PUT', '/api/v1/equipe/funcoes', { json: { funcoes } });
    const f = (o) => Object.assign({ id: 'a', nome: 'A', descricao: '', integracoes: [] }, o);
    for (const [corpo, rx] of [
      [[], /pelo menos uma/], ['x', /pelo menos uma/], [[f({ id: 'A' })], /id inválido/], [[f(), f()], /mais de uma/], [[f({ nome: '' })], /nome/],
      [[f({ nome: 'x<y' })], /não pode ter/], [[f({ integracoes: ['Mau Id'] })], /não é um id/], [[f({ integracoes: 'gmail' })], /lista/],
      [Array.from({ length: 51 }, (_, i) => f({ id: 'f' + i })), /limite é 50/],
    ]) {
      const r = await put(corpo);
      assert.equal(r.status, 400, JSON.stringify(corpo).slice(0, 60) + r.texto);
      assert.match(r.json.erro, rx);
    }
    assert.equal(fs.existsSync(path.join(s.t.dados, 'equipe', 'funcoes.json')), false, 'nada foi gravado');
  } finally { await s.fechar(); }
});

test('arquivo da Equipe ilegível: o Web recusa, explica e não sobrescreve', async () => {
  const s = await comEquipe();
  try {
    assert.equal((await s.cria()).status, 201);
    const arq = path.join(s.t.dados, 'equipe', 'equipe.json');
    fs.writeFileSync(arq, '{ nao e json');
    const g = await s.dono.get('/api/v1/equipe');
    assert.equal(g.status, 500); assert.match(g.json.erro, /ilegível/);
    const c = await s.cria({ email: 'outro@x.com' });
    assert.equal(c.status, 500);
    assert.equal(fs.readFileSync(arq, 'utf8'), '{ nao e json');
    assert.match(s.t.log.texto(), /ilegível/);
  } finally { await s.fechar(); }
});

test('integrações por função refletem o estado do agente e o que falta', async () => {
  const s = await comEquipe();
  try {
    s.leitura.porAgente.ana = { medido: true, itens: [
      { id: 'whatsapp', estado: 'verde' }, { id: 'crm', estado: 'vermelho' }, { id: 'agenda', estado: 'amarelo' }, { id: 'groq', estado: 'sem_uso_recente' },
    ] };
    await s.cria({ agente: 'ana', integracoes_extra: ['gmail', 'groq'] });
    const p = (await s.dono.get('/api/v1/equipe')).json.pessoas[0];
    const por = Object.fromEntries(p.integracoes.map((i) => [i.id, i]));
    assert.equal(por.whatsapp.estado, 'conectada'); assert.equal(por.whatsapp.texto, 'Conectada'); assert.equal(por.whatsapp.origem, 'funcao');
    assert.equal(por.crm.estado, 'com_defeito'); assert.equal(por.crm.texto, 'Com defeito');
    assert.equal(por.agenda.estado, 'atencao'); assert.equal(por.agenda.texto, 'Atenção');
    assert.equal(por.gmail.estado, 'falta_conectar'); assert.equal(por.gmail.origem, 'extra');
    assert.equal(por.groq.estado, 'sem_uso_recente');
    assert.deepEqual(p.integracoes.map((i) => i.id), ['whatsapp', 'crm', 'agenda', 'gmail', 'groq']);
    assert.ok(p.falta.includes('Conectar Gmail.'), JSON.stringify(p.falta));
    assert.ok(p.falta.includes('Consertar CRM, que está com defeito.'));
    assert.ok(p.falta.includes('Convidar a pessoa como colaboradora, para ela ter login próprio.'));
    assert.ok(!p.falta.some((x) => /WhatsApp|Agenda/.test(x)));
    assert.equal(p.estado.codigo, 'ok');
    assert.equal(p.agente_nome, 'Ana');
  } finally { await s.fechar(); }
});

test('sem agente tudo falta conectar; sem leitura não vira "falta" nem "conectada"', async () => {
  const s = await comEquipe();
  try {
    await s.cria();
    let p = (await s.dono.get('/api/v1/equipe')).json.pessoas[0];
    assert.equal(p.estado.codigo, 'sem_agente');
    assert.ok(p.integracoes.every((i) => i.estado === 'falta_conectar'));
    assert.ok(p.falta.includes('Criar o agente da pessoa.'));
    await s.dono.pedir('PATCH', `/api/v1/equipe/pessoas/${p.id}`, { json: { agente: 'ana' } });
    s.leitura.porAgente.ana = { medido: false, motivo: 'o estado.json está com o JSON quebrado' };
    p = (await s.dono.get('/api/v1/equipe')).json.pessoas[0];
    assert.ok(p.integracoes.every((i) => i.estado === 'nao_medida' && /JSON quebrado/.test(i.detalhe)));
    assert.ok(!p.falta.some((x) => /^Conectar /.test(x)));
  } finally { await s.fechar(); }
});

test('estado do agente: precisa de você, login da conta e motor diferente do agente', async () => {
  const s = await comEquipe({ runnerAna: { status: 'waiting_input', motivo: 'pergunta' } });
  try {
    await s.cria({ agente: 'ana', motor: 'codex' });
    const p = (await s.dono.get('/api/v1/equipe')).json.pessoas[0];
    assert.equal(p.estado.codigo, 'precisa_de_voce');
    assert.ok(p.falta.some((x) => /usa Claude, mas a pessoa está marcada com ChatGPT/.test(x)), JSON.stringify(p.falta));
  } finally { await s.fechar(); }
  const s2 = await comEquipe({ runnerAna: { status: 'errored', statusReason: 'runner:sem-login' } });
  try {
    await s2.cria({ agente: 'ana' });
    const p = (await s2.dono.get('/api/v1/equipe')).json.pessoas[0];
    assert.equal(p.estado.codigo, 'sem_login');
    assert.ok(p.falta.some((x) => /Conectar a conta de IA/.test(x)));
  } finally { await s2.fechar(); }
});

/** Chamada pelo socket do host (o que o `dgclaw` usa): { status, json, texto }. */
function porSocket(s, metodo, rota, corpo) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath: s.t.web.caminhoSocketAdmin, method: metodo, path: rota, headers: corpo ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      const partes = []; res.on('data', (c) => partes.push(c));
      res.on('end', () => { const t = Buffer.concat(partes).toString('utf8'); let json = null; try { json = JSON.parse(t); } catch (_) { /* texto */ } resolve({ status: res.statusCode, json, texto: t }); });
    });
    req.on('error', reject); if (corpo) req.write(JSON.stringify(corpo)); req.end();
  });
}
const lerEquipe = (s) => JSON.parse(fs.readFileSync(path.join(s.t.dados, 'equipe', 'equipe.json'), 'utf8'));
const gravaEquipe = (s, j) => fs.writeFileSync(path.join(s.t.dados, 'equipe', 'equipe.json'), JSON.stringify(j));

test('pedido ao Admin: só o id da pessoa e um comando fixo, nada do cadastro', async () => {
  const s = await comEquipe();
  try {
    const p = (await s.cria({ nome: 'José da Conceição', email: 'a&b|c$HOME@x.com', motor: 'codex', funcao: 'financeiro', integracoes_extra: ['instagram', 'sistema-x'], agente: 'ana' })).json.pessoa;
    const r = await s.dono.get(`/api/v1/equipe/pessoas/${p.id}/pedido-ao-admin`);
    assert.equal(r.status, 200, r.texto);
    const t = r.json.texto;
    assert.match(t, new RegExp(`^1\\. Rode: sudo dgclaw pessoa convidar ${p.id}$`, 'm'));
    for (const proibido of ['José', 'Conceição', 'a&b', 'HOME', 'x.com', 'Financeiro', 'financeiro', 'Instagram', 'sistema-x', 'ana', 'ChatGPT', 'codex', 'implantacao/integracoes', 'http', '--email', '--nome']) {
      assert.ok(!t.includes(proibido), `o pedido não pode citar "${proibido}": ${t}`);
    }
    assert.ok(t.length < 1200, 'o texto é curto o bastante para a URL do chat');
    assert.match(t, /não deve pedir nem repetir senha/);
  } finally { await s.fechar(); }
  assert.equal(limpaTexto('a\r\nb<c>`d`"e"$f\\g'), 'a b c d e f g');
});

test('GET /pessoas/:id entrega ao comando os dados da pessoa e as integrações (função e extras) com nome', async () => {
  const s = await comEquipe();
  try {
    const p = (await s.cria({ funcao: 'financeiro', integracoes_extra: ['instagram', 'gmail'] })).json.pessoa;
    const r = await porSocket(s, 'GET', `/api/v1/equipe/pessoas/${p.id}`);
    assert.equal(r.status, 200, r.texto);
    assert.equal(r.json.pessoa.email, 'maria@x.com');
    assert.equal(r.json.funcao_nome, 'Financeiro');
    assert.deepEqual(r.json.integracoes.map((i) => i.id), ['banco', 'nota-fiscal', 'gmail', 'instagram']);
    assert.equal(r.json.integracoes[0].nome, 'Banco');
    assert.equal((await porSocket(s, 'GET', '/api/v1/equipe/pessoas/naoexiste1')).status, 404);
  } finally { await s.fechar(); }
});

test('vínculo: o agente é guardado com a instância, e a mesma edição não a refaz sozinha', async () => {
  const s = await comEquipe();
  try {
    const p = (await s.cria({ agente: 'ana' })).json.pessoa;
    assert.match(p.agente_instancia, /^(i:|casa:)/);
    const gravado = lerEquipe(s); gravado.pessoas[0].agente_instancia = 'casa:1:1'; gravaEquipe(s, gravado);
    const l1 = (await s.dono.get('/api/v1/equipe')).json.pessoas[0];
    assert.equal(l1.vinculo, 'desatualizado');
    assert.ok(l1.falta.some((x) => /foi removido e criado de novo/.test(x)), JSON.stringify(l1.falta));
    await s.dono.pedir('PATCH', `/api/v1/equipe/pessoas/${p.id}`, { json: { nome: 'Maria S.', agente: 'ana' } });
    assert.equal(lerEquipe(s).pessoas[0].agente_instancia, 'casa:1:1', 'editar o nome não religa ao agente de hoje');
    await s.dono.pedir('PATCH', `/api/v1/equipe/pessoas/${p.id}`, { json: { agente: 'ana', refazer_vinculo: true } });
    assert.equal(lerEquipe(s).pessoas[0].agente_instancia, p.agente_instancia);
    assert.equal((await s.dono.get('/api/v1/equipe')).json.pessoas[0].vinculo, 'ok');
  } finally { await s.fechar(); }
});

test('reserva do nome curto: homônimos não colidem, repetir devolve a mesma e o registro é respeitado', async () => {
  const s = await comEquipe();
  try {
    const a = (await s.cria({ nome: 'Maria Souza', email: 'm1@x.com' })).json.pessoa;
    const b = (await s.cria({ nome: 'Maria Souza', email: 'm2@x.com' })).json.pessoa;
    const [ra, rb] = await Promise.all([porSocket(s, 'POST', `/api/v1/equipe/pessoas/${a.id}/reservar-agente`), porSocket(s, 'POST', `/api/v1/equipe/pessoas/${b.id}/reservar-agente`)]);
    assert.equal(ra.status, 200, ra.texto); assert.equal(rb.status, 200, rb.texto);
    const nomes = [ra.json.pessoa.agente_reservado, rb.json.pessoa.agente_reservado].sort();
    assert.deepEqual(nomes, ['maria-souza', 'maria-souza-2']);
    const de = (id) => lerEquipe(s).pessoas.find((x) => x.id === id).agente_reservado;
    assert.equal((await porSocket(s, 'POST', `/api/v1/equipe/pessoas/${a.id}/reservar-agente`)).json.pessoa.agente_reservado, de(a.id), 'repetir reusa a reserva');
    const c = (await s.cria({ nome: 'Ana', email: 'ana@x.com' })).json.pessoa;
    assert.equal((await porSocket(s, 'POST', `/api/v1/equipe/pessoas/${c.id}/reservar-agente`)).json.pessoa.agente_reservado, 'ana-2', 'o agente ana já existe no registro');
    // vincular: só o nome reservado ou um agente livre, e nunca o de outra pessoa
    const v1 = await porSocket(s, 'POST', `/api/v1/equipe/pessoas/${a.id}/vincular-agente`, { agente: 'bob' });
    assert.equal(v1.status, 409); assert.match(v1.json.erro, /reservado/);
    const v2 = await porSocket(s, 'POST', `/api/v1/equipe/pessoas/${a.id}/vincular-agente`, { agente: de(a.id) });
    assert.equal(v2.status, 404, 'o agente reservado ainda não existe no registro');
    const d = (await s.cria({ nome: 'Dora', email: 'd@x.com', agente: 'bob' })).json.pessoa;
    const v3 = await porSocket(s, 'POST', `/api/v1/equipe/pessoas/${c.id}/vincular-agente`, { agente: 'bob' });
    assert.equal(v3.status, 409); assert.match(v3.json.erro, /já é de Dora/);
    assert.ok(d.id);
  } finally { await s.fechar(); }
});

test('convidar: o login nasce no Web, o e-mail vai inteiro (88 caracteres) e nenhuma senha volta ao comando', async () => {
  const s = await comEquipe();
  try {
    const longo = `${'a'.repeat(73)}@exemplo.com.br`;
    assert.equal(longo.length, 88);
    const p = (await s.cria({ email: longo, agente: 'ana' })).json.pessoa;
    const r = await porSocket(s, 'POST', `/api/v1/equipe/pessoas/${p.id}/convidar`, {});
    assert.equal(r.status, 200, r.texto);
    assert.equal(r.json.estado, 'enviado_por_email');
    assert.doesNotMatch(r.texto, /senha|Senha/i);
    assert.equal(s.enviados.length, 1);
    assert.equal(s.enviados[0].para, longo, 'o destinatário é o e-mail integral do cadastro');
    const colab = (await s.dono.get('/api/v1/colaboradores')).json.colaboradores[0];
    assert.equal(colab.email, longo);
    assert.equal(lerEquipe(s).pessoas[0].colaborador_id, colab.id);
    const lista = (await s.dono.get('/api/v1/equipe')).json.pessoas[0];
    assert.equal(lista.colaborador.convidado, true); assert.equal(lista.colaborador.convite_para_ver, false);
    const de_novo = await porSocket(s, 'POST', `/api/v1/equipe/pessoas/${p.id}/convidar`, {});
    assert.equal(de_novo.status, 200); assert.equal(de_novo.json.estado, 'ja_preparado');
    assert.equal(s.enviados.length, 1, 'repetir não manda outra senha');
    assert.equal((await s.dono.get('/api/v1/colaboradores')).json.colaboradores.length, 1);
  } finally { await s.fechar(); }
});

test('convidar sem e-mail configurado: a senha só aparece uma vez, no painel do dono, nunca pelo socket', async () => {
  const s = await comEquipe({ emailFalha: 'sem e-mail configurado' });
  try {
    const p = (await s.cria({ agente: 'ana' })).json.pessoa;
    const r = await porSocket(s, 'POST', `/api/v1/equipe/pessoas/${p.id}/convidar`, {});
    assert.equal(r.status, 200, r.texto);
    assert.equal(r.json.estado, 'na_tela'); assert.match(r.json.email_motivo, /sem e-mail/);
    assert.doesNotMatch(r.texto, /senha_temporaria|Senha temporária/);
    assert.equal((await s.dono.get('/api/v1/equipe')).json.pessoas[0].colaborador.convite_para_ver, true);
    const host = await porSocket(s, 'GET', `/api/v1/equipe/pessoas/${p.id}/convite`);
    assert.equal(host.status, 403); assert.doesNotMatch(host.texto, /senha_temporaria/);
    const v = await s.dono.get(`/api/v1/equipe/pessoas/${p.id}/convite`);
    assert.equal(v.status, 200, v.texto);
    assert.equal(v.json.convite.usuario, 'maria@x.com'); assert.ok(v.json.convite.senha_temporaria); assert.match(v.json.convite.texto, /Senha temporária/);
    assert.equal((await s.dono.get(`/api/v1/equipe/pessoas/${p.id}/convite`)).status, 404, 'só se vê uma vez');
    assert.equal((await s.dono.get('/api/v1/equipe')).json.pessoas[0].colaborador.convite_para_ver, false);
  } finally { await s.fechar(); }
});

test('convidar recusa antes de alterar o vínculo: instância trocada, e-mail de outro agente, sem agente, desligada', async () => {
  const s = await comEquipe();
  try {
    const sem = (await s.cria({ email: 'sem@x.com' })).json.pessoa;
    const r0 = await porSocket(s, 'POST', `/api/v1/equipe/pessoas/${sem.id}/convidar`, {});
    assert.equal(r0.status, 409); assert.match(r0.json.erro, /ainda não tem agente/);

    const p = (await s.cria({ agente: 'ana' })).json.pessoa;
    const j = lerEquipe(s); j.pessoas[1].agente_instancia = 'casa:9:9'; gravaEquipe(s, j);
    const r1 = await porSocket(s, 'POST', `/api/v1/equipe/pessoas/${p.id}/convidar`, {});
    assert.equal(r1.status, 409); assert.match(r1.json.erro, /não é o mesmo/);
    assert.equal((await s.dono.get('/api/v1/colaboradores')).json.colaboradores.length, 0, 'nenhum login foi criado');
    j.pessoas[1].agente_instancia = p.agente_instancia; gravaEquipe(s, j);

    assert.equal((await s.convida({ agente: 'bob', email: 'maria@x.com', nome: 'Maria' })).status, 201);
    const r2 = await porSocket(s, 'POST', `/api/v1/equipe/pessoas/${p.id}/convidar`, {});
    assert.equal(r2.status, 409); assert.match(r2.json.erro, /outro agente \(bob\)/);
    const depois = lerEquipe(s).pessoas[1];
    assert.equal(depois.agente, 'ana'); assert.equal(depois.colaborador_id, null); assert.equal(depois.agente_instancia, p.agente_instancia);

    await porSocket(s, 'POST', `/api/v1/equipe/pessoas/${sem.id}/desligar`);
    const r3 = await porSocket(s, 'POST', `/api/v1/equipe/pessoas/${sem.id}/convidar`, {});
    assert.equal(r3.status, 409); assert.match(r3.json.erro, /desligada/);
  } finally { await s.fechar(); }
});

test('desligar revoga pelo id guardado, mesmo se o agente e o e-mail da pessoa mudaram depois do convite', async () => {
  const s = await comEquipe();
  try {
    const p = (await s.cria({ agente: 'ana' })).json.pessoa;
    assert.equal((await porSocket(s, 'POST', `/api/v1/equipe/pessoas/${p.id}/convidar`, {})).status, 200);
    await s.dono.pedir('PATCH', `/api/v1/equipe/pessoas/${p.id}`, { json: { agente: 'bob', email: 'outro@x.com' } });
    const r = await s.dono.post(`/api/v1/equipe/pessoas/${p.id}/desligar`);
    assert.equal(r.status, 200, r.texto);
    assert.equal(r.json.colaborador_revogado, true);
    assert.equal((await s.dono.get('/api/v1/colaboradores')).json.colaboradores[0].estado, 'revogado');
  } finally { await s.fechar(); }
});

test('desligar recusa quando não consegue confirmar a revogação (colaborador sumiu ou arquivo ilegível)', async () => {
  const s = await comEquipe();
  try {
    const p = (await s.cria({ agente: 'ana' })).json.pessoa;
    await porSocket(s, 'POST', `/api/v1/equipe/pessoas/${p.id}/convidar`, {});
    const arq = path.join(s.t.dados, 'colaboradores.json');
    const original = fs.readFileSync(arq, 'utf8');
    fs.writeFileSync(arq, '{ quebrado');
    const r = await s.dono.post(`/api/v1/equipe/pessoas/${p.id}/desligar`);
    assert.equal(r.status, 500); assert.match(r.json.erro, /não consigo confirmar/);
    assert.equal(lerEquipe(s).pessoas[0].desligado_em, null, 'não foi desligada');
    assert.equal(fs.readFileSync(arq, 'utf8'), '{ quebrado', 'o arquivo não foi tocado');

    fs.writeFileSync(arq, JSON.stringify({ versao: 1, colaboradores: [] }));
    const r2 = await s.dono.post(`/api/v1/equipe/pessoas/${p.id}/desligar`);
    assert.equal(r2.status, 409); assert.match(r2.json.erro, /não consigo confirmar que o acesso foi revogado/);
    assert.equal(lerEquipe(s).pessoas[0].desligado_em, null);

    fs.writeFileSync(arq, original);
    assert.equal((await s.dono.post(`/api/v1/equipe/pessoas/${p.id}/desligar`)).status, 200, 'com o arquivo de volta, desliga e revoga');
  } finally { await s.fechar(); }
});

test('convidar e desligar ao mesmo tempo: quem sai nunca fica com login ativo', async () => {
  for (let i = 0; i < 4; i++) {
    const s = await comEquipe();
    try {
      const p = (await s.cria({ agente: 'ana' })).json.pessoa;
      const pares = i % 2 ? [porSocket(s, 'POST', `/api/v1/equipe/pessoas/${p.id}/convidar`, {}), porSocket(s, 'POST', `/api/v1/equipe/pessoas/${p.id}/desligar`)]
        : [porSocket(s, 'POST', `/api/v1/equipe/pessoas/${p.id}/desligar`), porSocket(s, 'POST', `/api/v1/equipe/pessoas/${p.id}/convidar`, {})];
      await Promise.all(pares);
      assert.ok(lerEquipe(s).pessoas[0].desligado_em, 'a pessoa saiu');
      const ativos = (await s.dono.get('/api/v1/colaboradores')).json.colaboradores.filter((c) => c.estado !== 'revogado');
      assert.equal(ativos.length, 0, 'nenhum login ativo para quem saiu');
    } finally { await s.fechar(); }
  }
});

test('arquivo da Equipe com registro estragado: bloqueia a leitura e a gravação e aponta o registro', async () => {
  const s = await comEquipe();
  try {
    await s.cria();
    const j = lerEquipe(s);
    j.pessoas.push({ nome: 'Sem Id', email: 'sem@x.com', funcao: 'outro', motor: 'claude' });
    gravaEquipe(s, j);
    const antes = fs.readFileSync(path.join(s.t.dados, 'equipe', 'equipe.json'), 'utf8');
    const g = await s.dono.get('/api/v1/equipe');
    assert.equal(g.status, 500); assert.match(g.json.erro, /registro 2.*sem@x\.com.*"id"/);
    assert.equal((await s.cria({ email: 'novo@x.com' })).status, 500);
    assert.equal(fs.readFileSync(path.join(s.t.dados, 'equipe', 'equipe.json'), 'utf8'), antes, 'nada foi regravado nem perdido');
  } finally { await s.fechar(); }
});

test('catálogo de funções com registro inválido: o PUT não sobrescreve e diz qual registro reparar', async () => {
  const s = await comEquipe();
  try {
    const arq = path.join(s.t.dados, 'equipe', 'funcoes.json');
    fs.mkdirSync(path.dirname(arq), { recursive: true });
    const velho = JSON.stringify({ versao: 1, funcoes: [{ id: 'ok', nome: 'Ok', descricao: '', integracoes: [] }, { id: 'Mau Id', nome: 'Ruim', descricao: '', integracoes: [] }] });
    fs.writeFileSync(arq, velho);
    const nova = [{ id: 'recepcao', nome: 'Recepção', descricao: '', integracoes: [] }];
    const put = await s.dono.pedir('PUT', '/api/v1/equipe/funcoes', { json: { funcoes: nova } });
    assert.equal(put.status, 500); assert.match(put.json.erro, /função 2 tem id inválido/); assert.match(put.json.erro, /não o sobrescrevo/);
    assert.equal(fs.readFileSync(arq, 'utf8'), velho);
  } finally { await s.fechar(); }
});

test('desligar mostra contas de IA e avisos devolvidos pela API (a tela exibe os dois)', async () => {
  const s = await comEquipe();
  try {
    const p = (await s.cria({ agente: 'ana' })).json.pessoa;
    await s.convida({ agente: 'ana', email: 'maria@x.com', nome: 'Maria' });
    const r = await s.dono.post(`/api/v1/equipe/pessoas/${p.id}/desligar`);
    assert.ok(Array.isArray(r.json.contas_de_ia)); assert.ok(Array.isArray(r.json.avisos));
  } finally { await s.fechar(); }
});

test('colaborador não vê a Equipe: API, docs e página negadas', async () => {
  const s = await comEquipe();
  try {
    await s.cria({ agente: 'ana' });
    const col = await colaboradorAtivo(s, 'rita@x.com');
    for (const [m, rota] of [['GET', '/api/v1/equipe'], ['POST', '/api/v1/equipe/pessoas'], ['PUT', '/api/v1/equipe/funcoes'], ['GET', '/api/v1/equipe/funcoes'], ['GET', '/api/v1/equipe/docs.md'], ['PATCH', '/api/v1/equipe/pessoas/abcdefgh1'], ['POST', '/api/v1/equipe/pessoas/abcdefgh1/desligar'], ['GET', '/api/v1/equipe/pessoas/abcdefgh1/pedido-ao-admin']]) {
      const r = await col.c.pedir(m, rota, { json: m === 'GET' ? undefined : {} });
      assert.equal(r.status, 403, `${m} ${rota} ${r.texto}`);
      assert.ok(r.json && typeof (r.json.erro || r.json.motivo) === 'string');
    }
    const pg = await col.c.get('/equipe');
    assert.equal(pg.status, 302); assert.match(pg.headers.location, /^\/a\/ana/);
    fs.writeFileSync(path.join(s.t.publico, 'equipe.html'), '<html>equipe</html>');
    assert.equal((await s.dono.get('/equipe')).status, 200);
  } finally { await s.fechar(); }
});

test('a caixa do agente recebe 403 na Equipe', async () => {
  const s = await comEquipe();
  try {
    await s.cria({ agente: 'ana' });
    const pedir = (rota, metodo) => new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: s.t.porta, method: metodo || 'GET', path: rota, headers: { 'x-dgclaw-caixa': s.t.web.caixa.segredo, 'x-dgclaw-agente': 'ana' } }, (res) => {
        const partes = []; res.on('data', (c) => partes.push(c)); res.on('end', () => resolve({ status: res.statusCode, texto: Buffer.concat(partes).toString('utf8') }));
      });
      req.on('error', reject); req.end();
    });
    for (const rota of ['/api/v1/equipe', '/api/v1/equipe/funcoes', '/api/v1/equipe/docs.md']) {
      const r = await pedir(rota);
      assert.equal(r.status, 403, rota + ' ' + r.texto);
      assert.doesNotMatch(r.texto, /Maria/);
    }
  } finally { await s.fechar(); }
});

test('documentação: GET /api/v1/equipe/docs.md é a fonte única, e o Origin é exigido nas escritas', async () => {
  const s = await comEquipe();
  try {
    const d = await s.dono.get('/api/v1/equipe/docs.md');
    assert.equal(d.status, 200); assert.match(d.headers['content-type'], /markdown/);
    assert.equal(d.texto, fs.readFileSync(path.join(__dirname, '..', 'docs', 'EQUIPE.md'), 'utf8'));
    const sem = await s.dono.pedir('POST', '/api/v1/equipe/pessoas', { json: { nome: 'X' }, origin: 'http://evil.example' });
    assert.ok(sem.status === 403 || sem.status === 400, String(sem.status));
    assert.equal((await s.dono.get('/api/v1/equipe')).json.pessoas.length, 0);
  } finally { await s.fechar(); }
});

test('socket do host: atende /api/v1/equipe e continua recusando o resto', async () => {
  const s = await comEquipe();
  try {
    const sock = (metodo, rota, corpo) => new Promise((resolve, reject) => {
      const req = http.request({ socketPath: s.t.web.caminhoSocketAdmin, method: metodo, path: rota, headers: corpo ? { 'Content-Type': 'application/json' } : {} }, (res) => {
        const partes = []; res.on('data', (c) => partes.push(c)); res.on('end', () => { const t = Buffer.concat(partes).toString('utf8'); let json = null; try { json = JSON.parse(t); } catch (_) { /* texto */ } resolve({ status: res.statusCode, json, texto: t }); });
      });
      req.on('error', reject); if (corpo) req.write(JSON.stringify(corpo)); req.end();
    });
    const c = await sock('POST', '/api/v1/equipe/pessoas', { nome: 'Via Socket', email: 'socket@x.com', funcao: 'gestao', motor: 'claude' });
    assert.equal(c.status, 201, c.texto);
    const l = await sock('GET', '/api/v1/equipe');
    assert.equal(l.json.pessoas[0].email, 'socket@x.com');
    const d = await sock('POST', `/api/v1/equipe/pessoas/${c.json.pessoa.id}/desligar`);
    assert.equal(d.status, 200);
    assert.equal((await sock('GET', '/api/v1/agents')).status, 404);
  } finally { await s.fechar(); }
});

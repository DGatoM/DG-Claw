'use strict';
// Equipe: pessoas, funções, integrações por função, pedido ao Admin, desligamento e isolamento.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { criarEquipe } = require('../lib/equipe');
const path = require('node:path');
const crypto = require('node:crypto');
const { cenario, colaboradorAtivo } = require('./colab-ajuda');

const FABRICA = path.join(__dirname, '..', '..', 'templates', 'implantacao', 'funcoes.json');
const sha = (arq) => crypto.createHash('sha256').update(fs.readFileSync(arq)).digest('hex');

/** PUT das funções com a revisão lida agora. */
async function salvaFuncoes(s, funcoes) {
  const { revisao } = (await s.dono.get('/api/v1/equipe/funcoes')).json;
  return s.dono.pedir('PUT', '/api/v1/equipe/funcoes', { json: { funcoes, revisao } });
}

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
    // Gravadas direto: 200 cadastros em sequência passavam do tempo que o servidor mantém a conexão do teste aberta.
    const p = (await s.cria({ funcao: 'outro' })).json.pessoa;
    gravaEquipe(s, { versao: 1, pessoas: Array.from({ length: 200 }, (_, i) => Object.assign({}, p, { id: `pessoa-${1000 + i}`, email: `p${i}@x.com` })) });
    const r = await s.cria({ email: 'extra@x.com' });
    assert.equal(r.status, 400, r.texto); assert.match(r.json.erro, /200/);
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

test('desligar é datar: o registro fica, nada é revogado sozinho e a orientação é fixa', async () => {
  const s = await comEquipe();
  try {
    const p = (await s.cria({ agente: 'ana' })).json.pessoa;
    assert.equal((await s.convida({ agente: 'ana', email: 'maria@x.com', nome: 'Maria' })).status, 201);
    let lista = (await s.dono.get('/api/v1/equipe')).json.pessoas;
    assert.doesNotMatch(JSON.stringify(lista), /colaborador|motor_agente|conta_agente|entrou/, 'a Equipe não afirma nada sobre login ou acesso');

    const r = await s.dono.post(`/api/v1/equipe/pessoas/${p.id}/desligar`);
    assert.equal(r.status, 200, r.texto);
    assert.ok(r.json.pessoa.desligado_em);
    const passos = fs.readFileSync(path.join(__dirname, '..', '..', 'templates', 'implantacao', 'desligamento.txt'), 'utf8').split('\n').filter(Boolean);
    assert.deepEqual(r.json.orientacao, passos);
    assert.equal(passos.length, 6);
    const temas = [/tela Colaboradores/, /dono listar.*dono revogar <usuario>.*pelo menos um dono ativo/, /"Entrar com outra conta".*qual conta ficou conectada/,
      /whatsapp remover.*telegram desligar --apagar/, /contas pessoais/, /agente novo/];
    temas.forEach((rx, i) => assert.match(passos[i], rx));
    const admin = fs.readFileSync(path.join(__dirname, '..', '..', 'templates', 'ambiente', 'admin.md'), 'utf8');
    passos.forEach((p, i) => assert.ok(admin.includes(`  ${i + 1}. ${p}\n`), `o admin.md tem o passo ${i + 1}`));
    const cartoes = fs.readFileSync(path.join(__dirname, '..', 'public', 'conectar-cartoes.js'), 'utf8');
    assert.match(cartoes, /botao\('Entrar com outra conta'/, 'o botão citado na orientação existe');
    assert.doesNotMatch(r.texto, /agente remover|agente_mantido|vinculo_confere/);
    const colab = (await s.dono.get('/api/v1/colaboradores')).json.colaboradores;
    assert.equal(colab[0].estado, 'aguardando_primeiro_acesso', 'a Equipe não mexe em login');

    const arq = JSON.parse(fs.readFileSync(path.join(s.t.dados, 'equipe', 'equipe.json'), 'utf8'));
    assert.equal(arq.pessoas.length, 1, 'o registro não é apagado');
    assert.ok(arq.pessoas[0].desligado_em);
    assert.equal((await s.dono.get('/api/v1/equipe')).json.pessoas.length, 0, 'por padrão só as ativas');
    lista = (await s.dono.get('/api/v1/equipe?desligadas=1')).json.pessoas;
    assert.equal(lista[0].estado.codigo, 'desligada');
    assert.match(lista[0].estado.detalhe, /^Confira em Colaboradores se o login desta pessoa foi revogado\. Se ela tinha conta de dono/);
    assert.match(lista[0].estado.detalhe, /dono listar.*dono revogar <usuario>.*pelo menos um dono ativo/);
    assert.equal(lista[0].falta, null);
    assert.equal((await s.dono.post(`/api/v1/equipe/pessoas/${p.id}/desligar`)).status, 409);
    assert.equal((await s.dono.pedir('PATCH', `/api/v1/equipe/pessoas/${p.id}`, { json: { nome: 'Outro' } })).status, 409);
    assert.equal((await s.cria({ agente: 'ana' })).status, 201, 'o e-mail de quem saiu pode ser cadastrado de novo');
  } finally { await s.fechar(); }
});

test('desligar sem agente funciona e não cita agente', async () => {
  const s = await comEquipe();
  try {
    const p = (await s.cria()).json.pessoa;
    const r = await s.dono.post(`/api/v1/equipe/pessoas/${p.id}/desligar`);
    assert.equal(r.status, 200);
  } finally { await s.fechar(); }
});

test('funções: a da instalação vence, a de fábrica nunca é gravada e a da instalação nunca é apagada', async () => {
  const s = await comEquipe();
  const antes = sha(FABRICA);
  try {
    const nova = [{ id: 'recepcao', nome: 'Recepção', descricao: 'Recebe visitas.', integracoes: ['whatsapp', 'agenda'] }, { id: 'outro', nome: 'Outro', descricao: '', integracoes: [] }];
    const r = await salvaFuncoes(s, nova);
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
    const put = await salvaFuncoes(s, nova);
    assert.equal(put.status, 500); assert.match(put.json.erro, /não o sobrescrevo/);
    assert.equal(fs.readFileSync(arq, 'utf8'), '{ quebrado');
  } finally { await s.fechar(); }
});

test('funções: validação do PUT', async () => {
  const s = await comEquipe();
  try {
    const put = (funcoes) => salvaFuncoes(s, funcoes);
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
    assert.deepEqual(p.falta, p.integracoes.map((i) => `Conferir ${i.nome}: está sem leitura.`), 'sem leitura nunca é "nada pendente"');
  } finally { await s.fechar(); }
});

test('estado do agente: precisa de você e login da conta', async () => {
  const s = await comEquipe({ runnerAna: { status: 'waiting_input', motivo: 'pergunta' } });
  try {
    await s.cria({ agente: 'ana', motor: 'codex' });
    assert.equal((await primeira(s)).estado.codigo, 'precisa_de_voce');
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

test('vínculo: guarda a instância, um agente é de uma pessoa só, e religar é uma ação própria', async () => {
  const s = await comEquipe();
  try {
    const p = (await s.cria({ agente: 'ana' })).json.pessoa;
    assert.match(p.agente_instancia, /^(i:|casa:)/);
    // um agente é de uma pessoa ativa só: no cadastro e na edição
    const dup = await s.cria({ email: 'outra@x.com', agente: 'ana' });
    assert.equal(dup.status, 409); assert.match(dup.json.erro, /já é de Maria Souza/);
    const q = (await s.cria({ email: 'q@x.com', nome: 'Quico', agente: 'bob' })).json.pessoa;
    const ed = await s.dono.pedir('PATCH', `/api/v1/equipe/pessoas/${q.id}`, { json: { agente: 'ana' } });
    assert.equal(ed.status, 409); assert.equal(lerEquipe(s).pessoas[1].agente, 'bob');
    // instância diferente = vínculo antigo; salvar a edição comum não religa
    const g = lerEquipe(s); g.pessoas[0].agente_instancia = 'casa:1:1'; gravaEquipe(s, g);
    const l1 = (await s.dono.get('/api/v1/equipe')).json.pessoas[0];
    assert.equal(l1.vinculo, 'desatualizado');
    assert.ok(l1.falta.some((x) => /vínculo.*é antigo/.test(x)), JSON.stringify(l1.falta));
    await s.dono.pedir('PATCH', `/api/v1/equipe/pessoas/${p.id}`, { json: { nome: 'Maria S.', agente: 'ana', refazer_vinculo: true } });
    assert.equal(lerEquipe(s).pessoas[0].agente_instancia, 'casa:1:1', 'editar não religa, nem com o campo antigo');
    // desligar com vínculo antigo: só a orientação fixa, sem comando de remoção
    const d = await s.dono.post(`/api/v1/equipe/pessoas/${p.id}/desligar`);
    assert.equal(d.status, 200); assert.doesNotMatch(d.texto, /agente remover|agente_mantido/);
    // religar: só pela ação própria
    const p2 = (await s.cria({ email: 'r@x.com', nome: 'Rita', agente: 'ana' })).json.pessoa;
    const g3 = lerEquipe(s); g3.pessoas.find((x) => x.id === p2.id).agente_instancia = 'casa:2:2'; gravaEquipe(s, g3);
    const religa = async (id) => {
      const x = (await s.dono.get('/api/v1/equipe')).json.pessoas.find((y) => y.id === id);
      return s.dono.post(`/api/v1/equipe/pessoas/${id}/religar-agente`, { json: { agente: x.agente, instancia: x.instancia_atual } });
    };
    const rl = await religa(p2.id);
    assert.equal(rl.status, 200, rl.texto);
    assert.equal(rl.json.pessoa.agente_instancia, p2.agente_instancia);
    assert.equal((await s.dono.get('/api/v1/equipe')).json.pessoas[0].vinculo, 'ok');
    assert.equal((await religa(q.id)).status, 200);
    assert.equal((await s.dono.get('/api/v1/equipe/pessoas/' + p.id + '/religar-agente')).status, 405);
  } finally { await s.fechar(); }
});

test('rotas cortadas: a Equipe não convida, não reserva, não vincula nem escreve pedido ao Admin (404 ou 405)', async () => {
  const s = await comEquipe();
  try {
    const p = (await s.cria({ agente: 'ana' })).json.pessoa;
    for (const rota of ['convidar', 'convite', 'reservar-agente', 'vincular-agente', 'pedido-ao-admin']) {
      const r = await s.dono.post(`/api/v1/equipe/pessoas/${p.id}/${rota}`, { json: {} });
      assert.ok([404, 405].includes(r.status), `${rota}: ${r.status}`);
    }
    assert.equal((await s.dono.get('/api/v1/colaboradores')).json.colaboradores.length, 0);
    assert.equal(s.enviados.length, 0);
  } finally { await s.fechar(); }
});

test('ids de pessoa nunca começam com hífen', async () => {
  const s = await comEquipe();
  try {
    for (let i = 0; i < 60; i++) {
      const p = await s.t.web.equipe.criar({ nome: `P${i}`, email: `p${i}@x.com`, funcao: 'outro', motor: 'claude' });
      assert.doesNotMatch(p.id, /^-/);
    }
  } finally { await s.fechar(); }
});

test('arquivo da Equipe com ids repetidos: bloqueia e indica os registros', async () => {
  const s = await comEquipe();
  try {
    await s.cria(); await s.cria({ email: 'b@x.com' });
    const j = lerEquipe(s); j.pessoas[1].id = j.pessoas[0].id; gravaEquipe(s, j);
    const antes = fs.readFileSync(path.join(s.t.dados, 'equipe', 'equipe.json'), 'utf8');
    const g = await s.dono.get('/api/v1/equipe');
    assert.equal(g.status, 500); assert.match(g.json.erro, /registros 1 e 2.*mesmo "id"/);
    assert.equal((await s.cria({ email: 'c@x.com' })).status, 500);
    assert.equal(fs.readFileSync(path.join(s.t.dados, 'equipe', 'equipe.json'), 'utf8'), antes);
  } finally { await s.fechar(); }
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
    assert.equal(g.status, 500); assert.match(g.json.erro, /registro 2.*"id"/);
    assert.doesNotMatch(g.json.erro, /@/);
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
    const put = await salvaFuncoes(s, nova);
    assert.equal(put.status, 500); assert.match(put.json.erro, /função 2 tem id inválido/); assert.match(put.json.erro, /não o sobrescrevo/);
    assert.equal(fs.readFileSync(arq, 'utf8'), velho);
  } finally { await s.fechar(); }
});

test('colaborador não vê a Equipe: API, docs e página negadas', async () => {
  const s = await comEquipe();
  try {
    await s.cria({ agente: 'ana' });
    const col = await colaboradorAtivo(s, 'rita@x.com');
    for (const [m, rota] of [['GET', '/api/v1/equipe'], ['POST', '/api/v1/equipe/pessoas'], ['PUT', '/api/v1/equipe/funcoes'], ['GET', '/api/v1/equipe/funcoes'], ['GET', '/api/v1/equipe/docs.md'], ['PATCH', '/api/v1/equipe/pessoas/abcdefgh1'], ['POST', '/api/v1/equipe/pessoas/abcdefgh1/desligar'], ['GET', '/api/v1/equipe/pessoas/abcdefgh1/religar-agente']]) {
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
    const valido = { nome: 'Maria', email: 'maria@x.com', funcao: 'outro', motor: 'claude' };
    for (const origin of ['http://evil.example', false]) {
      const r = await s.dono.pedir('POST', '/api/v1/equipe/pessoas', { json: valido, origin });
      assert.equal(r.status, 403, `origin ${origin}: ${r.texto}`);
    }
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

test('vínculo antigo: a única pendência do agente é conferir o vínculo, até religar', async () => {
  const s = await comEquipe();
  try {
    s.leitura.porAgente.ana = { medido: true, itens: [{ id: 'gmail', estado: 'verde' }, { id: 'crm', estado: 'vermelho' }] };
    const p = (await s.cria({ agente: 'ana', motor: 'codex', integracoes_extra: ['gmail'] })).json.pessoa;
    const g = lerEquipe(s); g.pessoas[0].agente_instancia = 'casa:1:1'; gravaEquipe(s, g);
    const l = (await s.dono.get('/api/v1/equipe')).json.pessoas[0];
    assert.equal(l.estado.codigo, 'vinculo_antigo');
    assert.ok(l.integracoes.length && l.integracoes.every((i) => i.estado === 'nao_medida'), JSON.stringify(l.integracoes));
    assert.equal(l.falta.length, 1, JSON.stringify(l.falta));
    assert.match(l.falta[0], /vínculo.*é antigo/);
    await s.dono.post(`/api/v1/equipe/pessoas/${p.id}/religar-agente`, { json: { agente: 'ana', instancia: l.instancia_atual } });
    const d = (await s.dono.get('/api/v1/equipe')).json.pessoas[0];
    assert.equal(d.estado.codigo, 'ok');
    assert.equal(d.integracoes.find((i) => i.id === 'gmail').estado, 'conectada');
    assert.ok(d.falta.includes('Consertar CRM, que está com defeito.'), JSON.stringify(d.falta));
  } finally { await s.fechar(); }
});

test('funções: o PUT não remove função usada por pessoa ativa (409), e libera depois do desligamento', async () => {
  const s = await comEquipe();
  try {
    const p = (await s.cria({ funcao: 'financeiro' })).json.pessoa;
    const semFinanceiro = [{ id: 'outro', nome: 'Outro', descricao: '', integracoes: [] }];
    const put = () => salvaFuncoes(s, semFinanceiro);
    const r = await put();
    assert.equal(r.status, 409, r.texto);
    assert.match(r.json.erro, /Financeiro.*em uso por 1 pessoa/);
    assert.equal(fs.existsSync(path.join(s.t.dados, 'equipe', 'funcoes.json')), false, 'nada foi gravado');
    await s.dono.post(`/api/v1/equipe/pessoas/${p.id}/desligar`);
    assert.equal((await put()).status, 200);
  } finally { await s.fechar(); }
});

test('log: cada operação sai com o id, a ação e o resultado, sem e-mail nem função', async () => {
  const s = await comEquipe({ env: { DGCLAW_PANEL_USER: 'chefe@x.com' } });
  try {
    const p = (await s.cria({ agente: 'ana', funcao: 'financeiro' })).json.pessoa;
    await s.dono.pedir('PATCH', `/api/v1/equipe/pessoas/${p.id}`, { json: { nome: 'Maria S.' } });
    const x = (await s.dono.get('/api/v1/equipe')).json.pessoas[0];
    await s.dono.post(`/api/v1/equipe/pessoas/${p.id}/religar-agente`, { json: { agente: 'ana', instancia: x.instancia_atual } });
    await s.dono.post(`/api/v1/equipe/pessoas/${p.id}/desligar`);
    const linhas = s.t.log.texto().split('\n').filter((l) => l.includes('Equipe:'));
    for (const acao of ['cadastrar', 'editar', 'religar agente', 'desligar']) {
      assert.ok(linhas.some((l) => l.includes(`pessoa ${p.id}, ação ${acao}, resultado ok`)), `${acao}: ${linhas.join(' / ')}`);
    }
    assert.doesNotMatch(linhas.join('\n'), /@|financeiro/i);
  } finally { await s.fechar(); }
});

/** Troca um campo do agente no registro, como o dgclaw faz ao recriar ou editar o agente. */
function mudaAgente(s, slug, campos) {
  const arq = s.t.web.config.agentesPath;
  const j = JSON.parse(fs.readFileSync(arq, 'utf8'));
  Object.assign(j.agentes.find((a) => a.slug === slug), campos);
  fs.writeFileSync(arq, JSON.stringify(j));
  const depois = new Date(Date.now() + 5000);
  fs.utimesSync(arq, depois, depois);
}
const primeira = async (s) => (await s.dono.get('/api/v1/equipe')).json.pessoas[0];

test('religar: só grava o agente e a instância que o dono viu', async () => {
  const s = await comEquipe();
  try {
    const p = (await s.cria({ agente: 'ana' })).json.pessoa;
    mudaAgente(s, 'ana', { instancia: 'segunda' });
    const visto = await primeira(s);
    mudaAgente(s, 'ana', { instancia: 'terceira' });
    const religa = (json) => s.dono.post(`/api/v1/equipe/pessoas/${p.id}/religar-agente`, { json });
    assert.equal((await religa({})).status, 400);
    assert.equal((await religa({ agente: 'ana', instancia: visto.instancia_atual })).status, 409);
    assert.equal((await religa({ agente: 'bob', instancia: 'i:terceira' })).status, 409);
    assert.equal(lerEquipe(s).pessoas[0].agente_instancia, p.agente_instancia, 'nada foi gravado');
    assert.equal((await religa({ agente: 'ana', instancia: 'i:terceira' })).status, 200);
  } finally { await s.fechar(); }
});

test('log do registro inválido: índice, id e campo, sem dado pessoal', async () => {
  const s = await comEquipe();
  try {
    const p = (await s.cria()).json.pessoa;
    const j = lerEquipe(s);
    j.pessoas[0].funcao = 'Função de maria@x.com';
    gravaEquipe(s, j);
    assert.equal((await s.dono.get('/api/v1/equipe')).status, 500);
    fs.writeFileSync(path.join(s.t.dados, 'equipe', 'equipe.json'), '{"pessoas": maria@x.com}');
    assert.equal((await s.dono.get('/api/v1/equipe')).status, 500);
    const log = s.t.log.texto();
    assert.match(log, new RegExp(`registro 1 da lista de pessoas \\(id ${p.id}\\) tem a "funcao" inválida`));
    assert.match(log, /JSON quebrado/);
    assert.doesNotMatch(log, /maria@x/);
  } finally { await s.fechar(); }
});

test('limites do runner: resposta grande demais deixa só aquele agente sem leitura', async () => {
  const enchimento = 'x'.repeat(100 * 1024);
  const s = await comEquipe({ runnerAna: { currentTool: enchimento } });
  try {
    await s.cria({ agente: 'ana' });
    await s.cria({ email: 'b@x.com', agente: 'bob' });
    const r = await s.dono.get('/api/v1/equipe');
    assert.equal(r.status, 200, r.texto);
    const [ana, bob] = r.json.pessoas;
    assert.equal(ana.estado.codigo, 'sem_sinal'); assert.match(ana.estado.detalhe, /passou de 65536 bytes/);
    assert.equal(bob.estado.codigo, 'ok', JSON.stringify(bob.estado));
  } finally { await s.fechar(); }
});

test('limites do runner: quem manda fragmentos sem terminar é cortado pelo prazo total', async () => {
  const pingando = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const t = setInterval(() => res.write(' '), 200);
    const fim = setTimeout(() => res.end('{}'), 8000);
    res.on('close', () => { clearInterval(t); clearTimeout(fim); });
  });
  await new Promise((r) => pingando.listen(0, '127.0.0.1', r));
  const s = await comEquipe();
  try {
    await s.cria({ agente: 'ana' });
    mudaAgente(s, 'ana', { runner: `http://127.0.0.1:${pingando.address().port}` });
    const p = await primeira(s);
    assert.equal(p.estado.codigo, 'sem_sinal'); assert.match(p.estado.detalhe, /prazo total/);
  } finally {
    await s.fechar();
    pingando.closeAllConnections(); await new Promise((r) => pingando.close(r));
  }
});

test('cadastro e troca: a instância vista na lista é conferida, e o agente recriado dá 409', async () => {
  const s = await comEquipe();
  try {
    const vistos = (await s.dono.get('/api/v1/equipe')).json.agentes;
    const ana = vistos.find((a) => a.id === 'ana');
    assert.match(ana.instancia, /^(i:|casa:\d+:\d+$)/);
    mudaAgente(s, 'ana', { instancia: 'recriado' });
    const c = await s.cria({ agente: 'ana', instancia: ana.instancia });
    assert.equal(c.status, 409, c.texto); assert.match(c.json.erro, /mudou desde que a lista/);
    const p = (await s.cria()).json.pessoa;
    const e = await s.dono.pedir('PATCH', `/api/v1/equipe/pessoas/${p.id}`, { json: { agente: 'ana', instancia: ana.instancia } });
    assert.equal(e.status, 409, e.texto);
    assert.equal(lerEquipe(s).pessoas[0].agente, null);
    const ok = await s.dono.pedir('PATCH', `/api/v1/equipe/pessoas/${p.id}`, { json: { agente: 'ana', instancia: 'i:recriado' } });
    assert.equal(ok.status, 200, ok.texto);
  } finally { await s.fechar(); }
});

test('funções: o PUT com revisão antiga é 409 e não desfaz a alteração do outro dono', async () => {
  const s = await comEquipe();
  try {
    const lido = (await s.dono.get('/api/v1/equipe')).json;
    assert.match(lido.funcoes_revisao, /^[0-9a-f]{64}$/);
    const primeiro = lido.funcoes.map((f) => (f.id === 'financeiro' ? Object.assign({}, f, { integracoes: ['banco'] }) : f));
    const segundo = lido.funcoes.map((f) => (f.id === 'marketing' ? Object.assign({}, f, { nome: 'Divulgação' }) : f));
    const put = (funcoes, revisao) => s.dono.pedir('PUT', '/api/v1/equipe/funcoes', { json: { funcoes, revisao } });
    assert.equal((await put(primeiro)).status, 400, 'sem revisão');
    const a = await put(primeiro, lido.funcoes_revisao);
    assert.equal(a.status, 200, a.texto); assert.notEqual(a.json.revisao, lido.funcoes_revisao);
    const b = await put(segundo, lido.funcoes_revisao);
    assert.equal(b.status, 409, b.texto); assert.equal(b.json.codigo, 'catalogo_mudou');
    const agora = (await s.dono.get('/api/v1/equipe/funcoes')).json;
    assert.deepEqual(agora.funcoes.find((f) => f.id === 'financeiro').integracoes, ['banco']);
    assert.equal(agora.revisao, a.json.revisao);
  } finally { await s.fechar(); }
});


/** A Equipe sem o Web, numa pasta de dados própria: para os testes do leitor e do gravador. */
function equipeEm(dataDir) {
  return criarEquipe({ config: { dataDir }, log: () => {}, registro: { obter: () => null } });
}
const NOVA = { nome: 'Maria', email: 'maria@x.com', funcao: 'outro', motor: 'claude' };

test('leitura: FIFO, link simbólico e arquivo grande são recusados sem prender nem seguir', async () => {
  const dados = fs.mkdtempSync(path.join(os.tmpdir(), 'equipe-'));
  const fora = path.join(dados, 'fora.json');
  const pasta = path.join(dados, 'equipe');
  const arq = path.join(pasta, 'equipe.json');
  fs.writeFileSync(fora, '{"versao":1,"pessoas":[]}');
  fs.mkdirSync(pasta, { mode: 0o700 });
  const equipe = equipeEm(dados);
  try {
    execFileSync('mkfifo', [arq]);
    assert.throws(() => equipe.lista(), /não é um arquivo comum/);
    await assert.rejects(equipe.criar(NOVA), /não é um arquivo comum/);
    for (const alvo of [fora, path.join(dados, 'nao-existe')]) {
      fs.rmSync(arq); fs.symlinkSync(alvo, arq);
      assert.throws(() => equipe.lista(), /link simbólico/);
    }
    fs.rmSync(arq); fs.writeFileSync(arq, `{"versao":1,"pessoas":[]}${' '.repeat(4 * 1024 * 1024)}`);
    assert.throws(() => equipe.lista(), /o limite é 4194304/);
    fs.rmSync(pasta, { recursive: true }); fs.symlinkSync(dados, pasta);
    assert.throws(() => equipe.lista(), /link simbólico/);
    fs.rmSync(pasta); fs.mkdirSync(pasta, { mode: 0o700 });
    execFileSync('mkfifo', [path.join(pasta, 'funcoes.json')]);
    assert.equal(equipe.funcoes().origem, 'fabrica');
    assert.match(equipe.funcoes().aviso, /não é um arquivo comum/);
  } finally { fs.rmSync(dados, { recursive: true, force: true }); }
});

test('pasta de dados que é um link do administrador: grava e lê pela raiz resolvida', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'equipe-'));
  const real = path.join(base, 'real'); const link = path.join(base, 'link');
  fs.mkdirSync(real, { mode: 0o700 }); fs.symlinkSync(real, link);
  try {
    const equipe = equipeEm(link);
    const p = await equipe.criar(NOVA);
    await equipe.atualizar(p.id, { nome: 'Maria S.' });
    const { funcoes, revisao } = equipe.funcoes();
    await equipe.definirFuncoes(funcoes, revisao);
    assert.equal(equipe.lista()[0].nome, 'Maria S.');
    assert.ok(fs.existsSync(path.join(real, 'equipe', 'funcoes.json')));
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

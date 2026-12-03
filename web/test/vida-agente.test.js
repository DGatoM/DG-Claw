'use strict';
// Situação de vida do agente (web/lib/vida-agente.js): texto de lista fechada, causa e botão de reiniciar.
const test = require('node:test');
const assert = require('node:assert/strict');
const { vidaDoAgente, SITUACOES } = require('../lib/vida-agente');
const { estadoBase } = require('../lib/estados');
const { sse, chaveAtividade } = require('../lib/sse');

const ana = { nome: 'Ana', tipo: 'agente', provedor: 'claude' };
const admin = { nome: 'Admin', tipo: 'admin', provedor: 'claude' };
const codex = { nome: 'Caio', tipo: 'agente', provedor: 'codex' };
const AGORA = 1_800_000_000_000;
const ok = (estado) => ({ ok: true, estado });
const v = (ag, estado) => vidaDoAgente(ag, ok(estado), AGORA);

test('toda situação devolvida está na lista e o objeto tem sempre os mesmos campos', () => {
  const casos = [ok({ status: 'idle' }), ok({ status: 'working' }), ok({ status: 'spawning' }), ok({ status: 'xyz' }), { ok: false, erro: 'x' }];
  for (const c of casos) {
    const r = vidaDoAgente(ana, c, AGORA);
    assert.ok(SITUACOES.includes(r.situacao), r.situacao);
    assert.deepEqual(Object.keys(r).sort(), ['causa', 'detalhe', 'pode_reiniciar', 'proxima_em', 'situacao', 'titulo']);
  }
});

test('sem foto do runner é sem_contato, nunca ociosa; o texto não traz o erro cru', () => {
  const r = vidaDoAgente(ana, { ok: false, erro: 'connect ECONNREFUSED http://10.1.2.3:8080' }, AGORA);
  assert.equal(r.situacao, 'sem_contato');
  assert.equal(r.pode_reiniciar, false);
  assert.match(r.detalhe, /costuma voltar sozinho/);
  assert.match(r.detalhe, /peça ao Admin/);
  assert.ok(!/ECONNREFUSED|10\.1\.2\.3/.test(JSON.stringify(r)));
  assert.equal(vidaDoAgente(ana, null, AGORA).situacao, 'sem_contato');
});

test('runner fora do Admin: dá o comando em vez de mandar pedir ao Admin', () => {
  const r = vidaDoAgente(admin, { ok: false, erro: 'x' }, AGORA);
  assert.equal(r.situacao, 'sem_contato');
  assert.match(r.detalhe, /systemctl restart dgclaw-admin/);
  assert.ok(!/peça ao Admin/.test(r.detalhe));
});

test('status desconhecido é sem_contato e não repete o texto do runner', () => {
  const r = v(ana, { status: 'segredo-sk-abc' });
  assert.equal(r.situacao, 'sem_contato');
  assert.ok(!/segredo/.test(JSON.stringify(r)));
});

test('(d) spawning e resumable têm causa própria, sem cair no genérico', () => {
  assert.equal(v(ana, { status: 'spawning', statusReason: 'runner:resume' }).causa, 'retomando');
  assert.equal(v(ana, { status: 'spawning', statusReason: 'runner:sessao-nova' }).causa, 'sessao_nova');
  const lig = v(ana, { status: 'spawning', statusReason: 'runner:preparando' });
  assert.equal(lig.situacao, 'ligando');
  assert.equal(lig.titulo, 'Ligando Ana');
  const susp = v(ana, { status: 'resumable' });
  assert.equal(susp.situacao, 'parada');
  assert.equal(susp.causa, 'suspensa');
  assert.equal(susp.pode_reiniciar, true);
  const par = v(ana, { status: 'stopped' });
  assert.equal(par.causa, 'parada');
  assert.match(par.detalhe, /de propósito/);
});

test('queda com tentativa marcada: reinicia em N s, com o botão', () => {
  const r = v(ana, { status: 'errored', statusReason: 'x', vida: { situacao: 'esperando', causa: 'caiu', codigo: 1, sinal: null, tentativas: 1, maximo: 3, proximaEm: AGORA + 12_300, em: AGORA - 1000 } });
  assert.equal(r.situacao, 'reiniciando');
  assert.equal(r.proxima_em, 13);
  assert.equal(r.titulo, 'Ana caiu e vai reiniciar');
  assert.match(r.detalhe, /Tentativa 2 de 3/);
  assert.equal(r.pode_reiniciar, true);
  assert.equal(r.causa, 'caiu');
});

test('proximaEm aceita segundos e texto ISO, e nunca fica negativo', () => {
  const base = { status: 'stopped', vida: { situacao: 'esperando', causa: 'caiu' } };
  assert.equal(v(ana, { ...base, vida: { ...base.vida, proximaEm: (AGORA + 5000) / 1000 } }).proxima_em, 5);
  assert.equal(v(ana, { ...base, vida: { ...base.vida, proximaEm: new Date(AGORA + 7000).toISOString() } }).proxima_em, 7);
  assert.equal(v(ana, { ...base, vida: { ...base.vida, proximaEm: AGORA - 9000 } }).proxima_em, 0);
  const sem = v(ana, { ...base });
  assert.equal(sem.proxima_em, null);
  assert.equal(sem.titulo, 'Ana caiu e vai reiniciar');
});

test('só o sinal 9 vira "falta de memória provável"; outro sinal fica no genérico', () => {
  const q = (sinal) => v(ana, { status: 'stopped', vida: { situacao: 'esperando', causa: 'caiu', sinal, codigo: null, tentativas: 0, maximo: 3, proximaEm: AGORA + 1000 } });
  const nove = q(9);
  assert.equal(nove.causa, 'encerrada_pelo_sistema');
  assert.match(nove.detalhe, /foi encerrada pelo sistema, em geral por falta de memória/);
  const quinze = q(15);
  assert.equal(quinze.causa, 'caiu');
  assert.ok(!/memória/.test(quinze.detalhe));
});

test('desistiu: parada com botão; congelou e não abriu têm o seu texto', () => {
  const d = v(ana, { status: 'errored', vida: { situacao: 'desistiu', causa: 'caiu', tentativas: 3, maximo: 3 } });
  assert.equal(d.situacao, 'parada');
  assert.equal(d.pode_reiniciar, true);
  assert.match(d.detalhe, /3 vezes/);
  const c = v(ana, { status: 'idle', vida: { situacao: 'congelado', causa: 'congelado' } });
  assert.equal(c.situacao, 'parada');
  assert.equal(c.causa, 'congelou');
  const n = v(ana, { status: 'errored', vida: { situacao: 'reiniciando', causa: 'nao_abriu' } });
  assert.equal(n.situacao, 'reiniciando');
  assert.equal(n.causa, 'nao_abriu');
  assert.equal(n.pode_reiniciar, false);
});

test('com o agente trabalhando uma vida velha não vence', () => {
  assert.equal(v(ana, { status: 'working', vida: { situacao: 'desistiu', causa: 'caiu' } }).situacao, 'trabalhando');
});

test('(e) StopFailure: o código vira texto fechado e a última mensagem não foi respondida, sem botão', () => {
  const casos = { rate_limit: ['limite', /limite de uso da assinatura/], server_error: ['sobrecarga', /sobrecarregado/], billing_error: ['cobranca', /cobrança/], invalid_request: ['pedido_recusado', /recusou/], max_output_tokens: ['resposta_longa', /tamanho máximo/], coisa_nova: ['erro_api', /devolveu um erro/] };
  for (const [codigo, [causa, rx]] of Object.entries(casos)) {
    const r = v(ana, { status: 'idle', statusReason: `hook:StopFailure ${codigo}` });
    assert.equal(r.situacao, 'nao_respondeu', codigo);
    assert.equal(r.titulo, 'A última mensagem não foi respondida');
    assert.equal(r.causa, causa);
    assert.match(r.detalhe, rx);
    assert.equal(r.pode_reiniciar, false);
  }
  const comPergunta = v(ana, { status: 'idle', statusReason: 'hook:StopFailure com pergunta aberta rate_limit' });
  assert.equal(comPergunta.causa, 'limite');
});

test('StopFailure com texto estranho não passa para a tela', () => {
  const r = v(ana, { status: 'idle', statusReason: 'hook:StopFailure rate_limit sk-ant-api03-SEGREDO' });
  assert.notEqual(r.situacao, 'nao_respondeu');
  assert.ok(!/SEGREDO/.test(JSON.stringify(r)));
});

test('(f) ocioso só por boot-timer, sem hook, é "não confirmada" no Claude; com hook é ociosa; Codex não é afetado', () => {
  const nm = v(ana, { status: 'idle', statusReason: 'runner:boot-timer 8s', hookActive: false });
  assert.equal(nm.situacao, 'nao_confirmada');
  assert.equal(nm.causa, 'nao_medido');
  assert.equal(v(ana, { status: 'idle', statusReason: 'pty:? for shortcuts (sem hooks)', hookActive: false }).situacao, 'nao_confirmada');
  assert.equal(v(ana, { status: 'idle', statusReason: 'runner:boot-timer 8s', hookActive: true }).situacao, 'ociosa');
  assert.equal(v(ana, { status: 'idle', statusReason: 'hook:Stop', hookActive: true }).situacao, 'ociosa');
  assert.equal(v(codex, { status: 'idle', statusReason: 'runner:boot-timer 8s', hookActive: false }).situacao, 'ociosa');
});

test('(a) ocioso com recibo pendente ou mensagem na fila não é "ociosa": é recebida / na fila', () => {
  const rec = v(ana, { status: 'idle', statusReason: 'hook:Stop', hookActive: true, reciboPendente: true, naFila: [] });
  assert.equal(rec.situacao, 'nao_confirmada');
  assert.equal(rec.causa, 'recibo_pendente');
  assert.equal(rec.titulo, 'Recebida, Ana vai começar');
  const fila = v(ana, { status: 'idle', hookActive: true, reciboPendente: false, naFila: [{ em: 1, msg: 'a' }, { em: 2, msg: 'b' }] });
  assert.equal(fila.titulo, 'Na fila');
  assert.match(fila.detalhe, /2 mensagens na fila/);
  assert.equal(v(ana, { status: 'working', naFila: [{ em: 1, msg: 'a' }] }).detalhe, '1 mensagem na fila');
});

test('espera da pessoa: permissão, pergunta, login; restrição e sem chave', () => {
  assert.equal(v(ana, { status: 'waiting_input', motivo: 'pergunta' }).causa, 'pergunta');
  assert.equal(v(ana, { status: 'waiting_input' }).causa, 'permissao');
  assert.equal(v(codex, { status: 'waiting_input' }).causa, 'espera');
  assert.equal(v(ana, { status: 'errored', statusReason: 'runner:login-expirado' }).causa, 'login');
  assert.equal(v(ana, { status: 'errored', statusReason: 'runner:sem-login' }).situacao, 'esperando_voce');
  const rest = v(ana, { status: 'errored', statusReason: 'runner:restricao-conta', error: 'texto do provedor' });
  assert.equal(rest.causa, 'restricao');
  assert.ok(!/texto do provedor/.test(JSON.stringify(rest)));
  assert.equal(v(ana, { status: 'errored', statusReason: 'runner:sem-chave' }).causa, 'sem_chave');
  const generico = v(ana, { status: 'errored', statusReason: 'x', error: 'Boom sk-ant-api03-XYZ' });
  assert.equal(generico.situacao, 'parada');
  assert.ok(!/XYZ|Boom/.test(JSON.stringify(generico)));
});

// A chave que o gancho do sse.js passa a usar: mesma de hoje mais o motivo e a vida (causa, título, contagem).
function chaveProposta(a) {
  const vida = a.vida ? [a.vida.situacao, a.vida.causa, a.vida.titulo].join('~') : '';
  return [chaveAtividade(a), a.motivo || '', vida].join('|');
}

test('(g) hoje a chave da atividade ignora motivo e vida (a troca de causa não é enviada); a proposta distingue', () => {
  const a = { estado: 'sem_sinal', acao: null, alerta: null, desde: 't', detalhe: null, motivo: 'x', vida: { situacao: 'parada', causa: 'caiu', titulo: 'Ana parou', proxima_em: null } };
  const b = { ...a, motivo: 'y' };
  const c = { ...a, vida: { ...a.vida, causa: 'congelou' } };
  const d = { ...a, vida: { ...a.vida, situacao: 'reiniciando', titulo: 'Ana caiu e vai reiniciar', proxima_em: 9 } };
  // Quando o gancho do sse.js entrar, estes três assert.equal viram notEqual e chaveProposta sai deste arquivo.
  assert.equal(chaveAtividade(a), chaveAtividade(b), 'hoje: motivo não entra na chave');
  assert.equal(chaveAtividade(a), chaveAtividade(c), 'hoje: causa da vida não entra na chave');
  assert.equal(chaveAtividade(a), chaveAtividade(d), 'hoje: troca de situação não entra na chave');
  assert.notEqual(chaveProposta(a), chaveProposta(b));
  assert.notEqual(chaveProposta(a), chaveProposta(c));
  assert.notEqual(chaveProposta(a), chaveProposta(d));
  const contagem = { ...d, vida: { ...d.vida, proxima_em: 8 } };
  assert.equal(chaveProposta(d), chaveProposta(contagem), 'a contagem regressiva não gera um evento por segundo');
  assert.equal(chaveProposta(a), chaveProposta({ ...a }));
});

test('estados.js (selo do menu) concorda com a faixa: ligando, suspenso e caído não são "trabalhando" nem "ocioso"', () => {
  const base = (estado) => estadoBase(ana, ok(estado));
  const lig = base({ status: 'spawning', statusReason: 'runner:resume' });
  assert.equal(lig.estado, 'sem_sinal');
  assert.equal(lig.motivo, 'retomando');
  assert.equal(lig.resumo, 'está retomando a conversa');
  assert.equal(lig.erro, null);
  assert.equal(base({ status: 'resumable' }).motivo, 'suspensa');
  assert.equal(base({ status: 'stopped' }).motivo, 'parada');
  const caiu = base({ status: 'errored', vida: { situacao: 'esperando', causa: 'caiu', proximaEm: AGORA + 5000 } });
  assert.equal(caiu.estado, 'sem_sinal');
  assert.equal(caiu.motivo, 'caiu');
  assert.equal(base({ status: 'working' }).estado, 'trabalhando');
  assert.equal(base({ status: 'idle' }).estado, 'ocioso');
});

test('sse: o evento escreve no formato de sempre (guarda do módulo carregado)', () => {
  let saida = '';
  sse({ write: (s) => { saida += s; } }, 'pulso', { agora: 1 });
  assert.equal(saida, 'event: pulso\ndata: {"agora":1}\n\n');
});

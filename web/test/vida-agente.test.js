'use strict';
// Situação de vida do agente (web/lib/vida-agente.js): texto de lista fechada, causa e botão de reiniciar.
const test = require('node:test');
const assert = require('node:assert/strict');
const { vidaDoAgente, vidaVale, paraColaborador, SITUACOES } = require('../lib/vida-agente');
const { estadoBase } = require('../lib/estados');
const { normaliza } = require('../lib/registro');
const fs = require('node:fs');
const path = require('node:path');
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
    assert.deepEqual(Object.keys(r).sort(), ['causa', 'detalhe', 'pode_reiniciar', 'proxima_em', 'proxima_em_ms', 'situacao', 'tentativa', 'titulo']);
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

test('(d) spawning tem causa própria; resumable e stopped só dizem "suspensa" ou "parada a pedido" quando o motivo prova', () => {
  assert.equal(v(ana, { status: 'spawning', statusReason: 'runner:resume' }).causa, 'retomando');
  assert.equal(v(ana, { status: 'spawning', statusReason: 'runner:sessao-nova' }).causa, 'sessao_nova');
  const lig = v(ana, { status: 'spawning', statusReason: 'runner:preparando' });
  assert.equal(lig.situacao, 'ligando');
  assert.equal(lig.titulo, 'Ligando Ana');
  const susp = v(ana, { status: 'resumable', statusReason: 'runner:suspensa memória' });
  assert.equal(susp.causa, 'suspensa');
  assert.equal(susp.titulo, 'A sessão de Ana está suspensa');
  const par = v(ana, { status: 'stopped', statusReason: 'runner:parado a pedido do painel' });
  assert.equal(par.causa, 'parada');
  assert.equal(par.titulo, 'A sessão de Ana foi parada');
  for (const r of [susp, par]) assert.equal(r.pode_reiniciar, true);
});

test('(1) pty-saiu sem vida é QUEDA, nunca "suspensa" nem "de propósito"', () => {
  for (const status of ['resumable', 'stopped']) {
    const c1 = v(ana, { status, statusReason: 'runner:pty-saiu codigo=1' });
    assert.equal(c1.causa, 'caiu');
    assert.equal(c1.titulo, 'A sessão de Ana caiu');
    assert.equal(v(ana, { status, statusReason: 'runner:pty-saiu codigo=0 sinal=15' }).causa, 'caiu');
    const nove = v(ana, { status, statusReason: 'runner:pty-saiu codigo=0 sinal=9' });
    assert.equal(nove.causa, 'encerrada_pelo_sistema');
    assert.match(nove.detalhe, /falta de memória/);
    const zero = v(ana, { status, statusReason: 'runner:pty-saiu codigo=0' });
    assert.equal(zero.causa, 'encerrada');
    assert.equal(zero.titulo, 'A sessão de Ana foi encerrada');
    assert.ok(!/memória|caiu|propósito|suspens/.test(JSON.stringify(zero).replace('"suspensa"', '')), 'sem afirmar quem encerrou');
    assert.equal(zero.pode_reiniciar, true);
  }
  const sem = v(ana, { status: 'stopped' });
  assert.equal(sem.causa, 'parada_sem_motivo');
  assert.equal(sem.titulo, 'A sessão de Ana está parada');
  assert.ok(!/propósito|suspens/.test(JSON.stringify(sem)));
  assert.equal(v(ana, { status: 'resumable', statusReason: 'texto qualquer' }).causa, 'parada_sem_motivo');
});

test('(3) o sujeito é "A sessão de <nome>": nenhum texto de parada usa "suspensa", "parada" ou "Ela" para o agente', () => {
  const razoes = ['runner:pty-saiu codigo=1', 'runner:suspensa x', 'runner:parado x', 'zzz', 'runner:restricao-conta', 'runner:restricao-sem-contencao', 'runner:antigo-vivo', 'runner:spawn-falhou', 'runner:preparo-falhou', 'runner:dialogo-bypass', 'runner:tela-de-confianca', 'runner:sem-chave', 'outro'];
  for (const status of ['resumable', 'stopped', 'errored']) {
    for (const razao of razoes) {
      const t = JSON.stringify(v(ana, { status, statusReason: razao }));
      assert.ok(!/\bEla\b|(?<!de )Ana (está|foi) (suspensa|parada|encerrada)|(?<!de )Ana (parou|congelou|caiu)/.test(t), `${status} ${razao}: ${t}`);
    }
  }
});

test('(2) errored: frases fiéis por motivo; restrição é do dono do DG Claw; reinício só onde resolve', () => {
  const e = (statusReason) => v(ana, { status: 'errored', statusReason, error: 'texto cru sk-ant-api03-XYZ' });
  const rest = e('runner:restricao-conta');
  assert.equal(rest.causa, 'restricao');
  assert.match(rest.detalhe, /restrições que o dono do DG Claw definiu/);
  assert.ok(!/provedor restringiu/.test(rest.detalhe));
  assert.equal(rest.pode_reiniciar, false);
  assert.equal(e('runner:restricao-sem-contencao').pode_reiniciar, false);
  assert.match(e('runner:restricao-sem-contencao').detalhe, /não confirmou que o processo antigo parou/);
  assert.equal(e('runner:antigo-vivo').pode_reiniciar, false);
  assert.match(e('runner:antigo-vivo').titulo, /processo antigo/);
  assert.equal(e('runner:dialogo-bypass').pode_reiniciar, false);
  assert.match(e('runner:dialogo-bypass').detalhe, /Reiniciar não resolve/);
  assert.equal(e('runner:tela-de-confianca').pode_reiniciar, true);
  assert.match(e('runner:tela-de-confianca').titulo, /confiança de pasta/);
  assert.equal(e('runner:spawn-falhou').causa, 'spawn_falhou');
  assert.equal(e('runner:spawn-falhou').pode_reiniciar, true);
  assert.equal(e('runner:preparo-falhou').causa, 'preparo_falhou');
  assert.equal(e('runner:sem-chave').causa, 'sem_chave');
  const outro = e('runner:qualquer');
  assert.equal(outro.causa, 'erro');
  for (const r of ['runner:restricao-conta', 'runner:restricao-sem-contencao', 'runner:antigo-vivo', 'runner:spawn-falhou', 'runner:preparo-falhou', 'runner:dialogo-bypass', 'runner:tela-de-confianca', 'runner:qualquer']) {
    assert.ok(!/sk-ant|texto cru/.test(JSON.stringify(e(r))), r);
  }
});

test('queda com tentativa marcada: reinicia em N s, com o botão', () => {
  const r = v(ana, { status: 'errored', statusReason: 'x', vida: { situacao: 'esperando', causa: 'caiu', codigo: 1, sinal: null, tentativas: 1, maximo: 3, proximaEm: AGORA + 12_300, em: AGORA - 1000 } });
  assert.equal(r.situacao, 'reiniciando');
  assert.equal(r.proxima_em, 13);
  assert.equal(r.titulo, 'A sessão de Ana caiu e vai reiniciar');
  assert.match(r.detalhe, /Tentativa 1 de 3/, 'o ordinal que o runner mandou, sem somar um');
  assert.equal(r.tentativa, 1);
  assert.equal(r.proxima_em_ms, AGORA + 12_300);
  assert.equal(r.pode_reiniciar, true);
  assert.equal(r.causa, 'caiu');
});

test('proximaEm é epoch em ms: vira segundos restantes, nunca negativo, e só number vale', () => {
  const base = { status: 'stopped', vida: { situacao: 'esperando', causa: 'caiu' } };
  assert.equal(v(ana, { ...base, vida: { ...base.vida, proximaEm: AGORA + 5000 } }).proxima_em, 5);
  assert.equal(v(ana, { ...base, vida: { ...base.vida, proximaEm: AGORA - 9000 } }).proxima_em, 0);
  assert.equal(v(ana, { ...base, vida: { ...base.vida, proximaEm: (AGORA + 5000) / 1000 } }).proxima_em, 0, 'segundos não são adivinhados');
  assert.equal(v(ana, { ...base, vida: { ...base.vida, proximaEm: new Date(AGORA + 7000).toISOString() } }).proxima_em, null, 'texto ISO não vale');
  const sem = v(ana, { ...base });
  assert.equal(sem.proxima_em, null);
  assert.equal(sem.titulo, 'A sessão de Ana caiu e vai reiniciar');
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
  // Codex: sem evento do rollout e sem id de conversa só há o temporizador (sessão nova, rollout vazio): causa própria, que a faixa
  // não anuncia sozinha. Com id da conversa ou com evento, é ociosa e nunca fica presa em "não confirmada".
  const cx = v(codex, { status: 'idle', statusReason: 'runner:boot-timer 8s', hookActive: false });
  assert.equal(cx.situacao, 'nao_confirmada');
  assert.equal(cx.causa, 'nao_medido_codex');
  // O id da conversa é herdado da sessão anterior antes do processo abrir: não prova que o processo atual está pronto.
  const herdado = v(codex, { status: 'idle', statusReason: 'runner:boot-timer 8s', hookActive: false, sessionId: 'abc' });
  assert.equal(herdado.situacao, 'nao_confirmada');
  assert.equal(herdado.causa, 'nao_medido_codex');
  assert.equal(v(codex, { status: 'idle', statusReason: 'runner:boot-timer 8s', hookActive: true }).situacao, 'ociosa');
  assert.equal(v(codex, { status: 'idle', statusReason: 'hook:Stop', hookActive: false }).situacao, 'ociosa');
});

test('congelamento confirmado manda mesmo com working; outras vidas não vencem o working', () => {
  const desistiu = v(ana, { status: 'working', vida: { situacao: 'desistiu', causa: 'congelado', tentativas: 3, maximo: 3 } });
  assert.equal(desistiu.situacao, 'parada');
  assert.equal(desistiu.pode_reiniciar, true);
  assert.equal(desistiu.causa, 'congelou');
  assert.equal(v(ana, { status: 'working', vida: { situacao: 'congelado', causa: 'congelado' } }).situacao, 'parada');
  assert.equal(v(ana, { status: 'working', vida: { situacao: 'desistiu', causa: 'caiu' } }).situacao, 'trabalhando');
  assert.equal(v(ana, { status: 'working', vida: { situacao: 'esperando', causa: 'caiu', proximaEm: AGORA + 1000 } }).situacao, 'trabalhando');
  // a vida limpa pelo runner: volta ao trabalho
  assert.equal(v(ana, { status: 'working', vida: null }).situacao, 'trabalhando');
});

test('StopFailure sem código é falha conhecida, com o texto genérico; o conteúdo cru nunca aparece', () => {
  const r = v(ana, { status: 'idle', statusReason: 'hook:StopFailure', hookActive: true });
  assert.equal(r.situacao, 'nao_respondeu');
  assert.equal(r.causa, 'erro_api');
  assert.equal(v(ana, { status: 'idle', statusReason: 'hook:StopFailure com pergunta aberta', hookActive: true }).situacao, 'nao_respondeu');
  assert.equal(v(ana, { status: 'idle', statusReason: 'hook:StopFailure ' + 'x'.repeat(80), hookActive: true }).situacao, 'ociosa');
});

test('selo do menu concorda com a faixa: ocioso sem prova no Claude é sem_sinal; Codex de sessão nova não vira terminou', () => {
  const { estadoBase } = require('../lib/estados');
  const claude = estadoBase(ana, ok({ status: 'idle', statusReason: 'runner:boot-timer 8s', hookActive: false }));
  assert.equal(claude.estado, 'sem_sinal');
  assert.equal(claude.motivo, 'nao_medido');
  const novo = estadoBase(codex, ok({ status: 'idle', statusReason: 'runner:boot-timer 8s', hookActive: false }));
  assert.equal(novo.estado, 'ocioso');
  assert.equal(novo.nao_confirmado, true);
  assert.equal(estadoBase(ana, ok({ status: 'working', vida: { situacao: 'desistiu', causa: 'congelado' } })).estado, 'sem_sinal');
});

test('(6) fila e recibo pendente não entram na vida (a faixa decide pelas mensagens do próprio navegador)', () => {
  const rec = v(ana, { status: 'idle', statusReason: 'hook:Stop', hookActive: true, reciboPendente: true, naFila: [{ em: 1, msg: 'a' }, { em: 2, msg: 'b' }] });
  assert.equal(rec.situacao, 'ociosa');
  const trab = v(ana, { status: 'working', naFila: [{ em: 1, msg: 'a' }, { em: 2, msg: 'b' }, { em: 3, msg: 'c' }] });
  assert.equal(trab.detalhe, null);
  for (const r of [rec, trab]) assert.ok(!/fila|\b[0-9]+ mensage/i.test(JSON.stringify(r)), JSON.stringify(r));
});

test('(6) vida para colaborador: sem comando de servidor e sem "peça ao Admin"', () => {
  const dono = vidaDoAgente(admin, { ok: false, erro: 'x' }, AGORA);
  assert.match(dono.detalhe, /systemctl/);
  const colab = paraColaborador(dono);
  assert.ok(!/systemctl|dgclaw|sudo/.test(JSON.stringify(colab)));
  assert.match(colab.detalhe, /avise o dono do DG Claw/);
  const comum = paraColaborador(vidaDoAgente(ana, { ok: false }, AGORA));
  assert.ok(!/Admin/.test(comum.detalhe));
  for (const razao of ['runner:restricao-sem-contencao', 'runner:dialogo-bypass', 'runner:spawn-falhou', 'runner:antigo-vivo']) {
    const c = paraColaborador(v(ana, { status: 'errored', statusReason: razao }));
    assert.ok(!/systemctl|dgclaw agente|dgclaw status|\bps -o|sudo/.test(JSON.stringify(c)), razao);
    assert.ok(!/Admin/.test(JSON.stringify(c)), razao);
  }
  assert.equal(paraColaborador(null), null);
});

test('(7) o Admin é agente.tipo === "admin" no registro', () => {
  const a = normaliza({ slug: 'admin', runner: 'http://127.0.0.1:4300', agente_id: 'x1' }, 0, () => {});
  assert.equal(a.agente.tipo, 'admin');
  const b = normaliza({ slug: 'ana', runner: 'http://127.0.0.1:4301', agente_id: 'x2' }, 1, () => {});
  assert.equal(b.agente.tipo, 'agente');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'lib', 'registro.js'), 'utf8'), /slug === 'admin' \? 'admin' : 'agente'/);
});

test('(8) com waiting_input ou working a vida não vence: a pergunta e a permissão aparecem', () => {
  const vida = { situacao: 'esperando', causa: 'caiu', tentativas: 0, maximo: 3, proximaEm: AGORA + 1000 };
  assert.equal(v(ana, { status: 'waiting_input', motivo: 'pergunta', vida }).causa, 'pergunta');
  assert.equal(v(ana, { status: 'waiting_input', motivo: 'permissao', vida }).causa, 'permissao');
  assert.equal(vidaVale({ status: 'waiting_input', vida }), false);
  for (const status of ['idle', 'spawning', 'resumable', 'stopped', 'errored']) assert.equal(vidaVale({ status, vida }), true, status);
  assert.equal(v(ana, { status: 'errored', statusReason: 'runner:login-expirado', vida }).causa, 'login');
});

test('(9) os motivos novos nunca viram "precisa_de_voce" no selo (então a vigia de atenção não manda push)', () => {
  const razoes = ['runner:pty-saiu codigo=1', 'runner:suspensa x', 'runner:parado x', 'runner:restricao-conta', 'runner:antigo-vivo', 'runner:spawn-falhou', 'runner:tela-de-confianca', 'runner:dialogo-bypass'];
  for (const status of ['resumable', 'stopped', 'errored', 'spawning']) {
    for (const statusReason of razoes) {
      const b = estadoBase(ana, ok({ status, statusReason }));
      assert.notEqual(b.estado, 'precisa_de_voce', `${status} ${statusReason}`);
    }
  }
  // errored sem vida segue com o erro de antes
  const antes = estadoBase(ana, ok({ status: 'errored', statusReason: 'runner:restricao-conta', error: 'texto' }));
  assert.equal(antes.estado, 'sem_sinal');
  assert.match(antes.erro, /O runner informa erro/);
  // e quem era precisa_de_voce continua sendo
  assert.equal(estadoBase(ana, ok({ status: 'errored', statusReason: 'runner:login-expirado' })).estado, 'precisa_de_voce');
  const vig = fs.readFileSync(path.join(__dirname, '..', 'lib', 'vigia-atencao.js'), 'utf8');
  assert.match(vig, /if \(base\.estado === 'sem_sinal'\) return;/);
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

test('(g) a chave da atividade distingue motivo, causa e situação da vida; a contagem regressiva não gera evento', () => {
  const a = { estado: 'sem_sinal', acao: null, alerta: null, desde: 't', detalhe: null, motivo: 'x', vida: { situacao: 'parada', causa: 'caiu', titulo: 'Ana parou', proxima_em: null } };
  const b = { ...a, motivo: 'y' };
  const c = { ...a, vida: { ...a.vida, causa: 'congelou' } };
  const d = { ...a, vida: { ...a.vida, situacao: 'reiniciando', titulo: 'Ana caiu e vai reiniciar', proxima_em: 9 } };
  assert.notEqual(chaveAtividade(a), chaveAtividade(b), 'motivo entra na chave');
  assert.notEqual(chaveAtividade(a), chaveAtividade(c), 'causa da vida entra na chave');
  assert.notEqual(chaveAtividade(a), chaveAtividade(d), 'troca de situação entra na chave');
  const contagem = { ...d, vida: { ...d.vida, proxima_em: 8 } };
  assert.equal(chaveAtividade(d), chaveAtividade(contagem), 'a contagem regressiva não gera um evento por segundo');
  assert.equal(chaveAtividade(a), chaveAtividade({ ...a }));
});

test('estados.js (selo do menu) concorda com a faixa: ligando, suspenso e caído não são "trabalhando" nem "ocioso"', () => {
  const base = (estado) => estadoBase(ana, ok(estado));
  const lig = base({ status: 'spawning', statusReason: 'runner:resume' });
  assert.equal(lig.estado, 'sem_sinal');
  assert.equal(lig.motivo, 'retomando');
  assert.equal(lig.resumo, 'está retomando a conversa');
  assert.equal(lig.erro, null);
  assert.equal(base({ status: 'resumable', statusReason: 'runner:suspensa x' }).motivo, 'suspensa');
  assert.equal(base({ status: 'stopped', statusReason: 'runner:parado x' }).motivo, 'parada');
  assert.equal(base({ status: 'resumable', statusReason: 'runner:pty-saiu codigo=1' }).motivo, 'caiu');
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

test('401 e 403 do runner viram causa própria de chave recusada, sem oferecer reinício', () => {
  for (const status of [401, 403]) {
    const r = vidaDoAgente(ana, { ok: false, status, erro: 'O runner recusou: Bearer sk-ant-SEGREDO em 10.0.0.5' }, 0);
    assert.equal(r.situacao, 'sem_contato');
    assert.equal(r.causa, 'chave_recusada');
    assert.equal(r.pode_reiniciar, false);
    assert.match(r.titulo, /não conseguiu se autenticar/);
    assert.match(r.detalhe, /peça ao Admin para conferir a chave do painel/);
    assert.ok(!/SEGREDO|10\.0\.0\.5/.test(JSON.stringify(r)));
    assert.match(paraColaborador(r).detalhe, /avise o dono do DG Claw/);
  }
  const adm = vidaDoAgente({ nome: 'Admin', tipo: 'admin', provedor: 'claude' }, { ok: false, status: 401, erro: 'x' }, 0);
  assert.equal(adm.causa, 'chave_recusada');
  assert.doesNotMatch(adm.detalhe, /peça ao Admin/);
  assert.equal(vidaDoAgente(ana, { ok: false, status: 500, erro: 'x' }, 0).causa, 'runner_fora', 'outro status segue como serviço fora');
});

test('rodada 3, item 8: falha local ao ler o token vira causa própria, sem sugerir reiniciar', () => {
  for (const ag of [ana, admin]) {
    const r = vidaDoAgente(ag, { ok: false, erro: 'O arquivo do token do runner (/x) está vazio.', antesDoEnvio: true, local: 'credencial' }, 0);
    assert.equal(r.causa, 'credencial_local');
    assert.equal(r.pode_reiniciar, false);
    assert.match(r.detalhe, /arquivo do token/);
    assert.doesNotMatch(JSON.stringify(r), /systemctl|\/x/);
  }
});

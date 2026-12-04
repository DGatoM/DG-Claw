'use strict';
// A ligação da vida do agente: atividade() devolve est.vida, o stream manda o pulso (e mantém o ping), a tela
// repinta com a decisão do estado-agente.js e o colaborador continua sem receber o que é só do dono.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { abrirStream } = require('../lib/sse');
const EA = require('../public/estado-agente');
const colab = require('./colab-ajuda');
const { subirWeb, pastaTemp } = require('./ajuda');
const { criarRunnerFalso } = require('./runner-falso');

const PUBLICO = path.join(__dirname, '..', 'public');
const FONTE = fs.readFileSync(path.join(PUBLICO, 'conversa.js'), 'utf8');
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

test('o stream manda o evento pulso e mantém o ": ping" de comentário', async () => {
  const res = new EventEmitter();
  let saida = '';
  res.writeHead = () => {}; res.flushHeaders = () => {}; res.end = () => {};
  res.write = (s) => { saida += s; };
  const encerra = abrirStream({ req: {}, res, agente: { slug: 'ana' }, since: 0, tickMs: 5, pulsoMs: 20, pingMs: 20,
    fontes: { versaoJs: () => '', atividade: async () => ({ estado: 'ocioso' }), thread: async () => ({ versao: 1, avisos: [], msgs: [] }) }, log: () => {} });
  try { await espera(150); } finally { encerra(); }
  assert.match(saida, /event: pulso\ndata: \{"agora":\d/);
  assert.match(saida, /: ping\n/);
});

test('atividade() traz est.vida: queda do runner vira sem_contato, nunca ocioso', async () => {
  const runner = criarRunnerFalso({ agenteId: 'ana1', status: 'stopped', statusReason: 'runner:pty-saiu codigo=1' });
  const porta = await runner.ouvir();
  const agentes = [{ slug: 'ana', nome: 'Ana', tipo: 'agente', runner: `http://127.0.0.1:${porta}`, agente_id: 'ana1', chat_id: 'c_ana', provedor: 'claude', modelo: 'sonnet', transcripts_dir: pastaTemp('tr'), home_host: pastaTemp('home') }];
  const t = await subirWeb({ agentes });
  try {
    await t.login();
    const a = await t.web.conversa.atividade(t.web.registro.obter('ana'));
    assert.equal(a.vida.situacao, 'parada');
    assert.equal(a.vida.pode_reiniciar, true);
    assert.notEqual(a.estado, 'ocioso');
  } finally { await t.fechar(); await runner.fechar(); }
});

test('colaborador: o stream leva a vida sem "peça ao Admin" e continua sem retidos nem digitacao_suspensa', async () => {
  const retidosLista = [{ id: 'bbbb0001', em: 1000, msg: null, chegou: 'incerto' }];
  const s = await colab.cenario({ runnerAna: { status: 'errored', statusReason: 'runner:spawn-falhou', retidosLista, digitacaoSuspensa: true } });
  const ler = (cookie) => new Promise((resolve) => {
    let txt = '';
    const req = http.get({ host: '127.0.0.1', port: s.t.porta, path: '/api/v1/agents/ana/stream', headers: { Cookie: cookie, Accept: 'text/event-stream' } }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (d) => { txt += d; });
      setTimeout(() => { req.destroy(); resolve(txt); }, 1200);
    });
    req.on('error', () => undefined);
  });
  const cookieDe = (c) => Object.entries(c.jar).map(([k, v]) => `${k}=${v}`).join('; ');
  try {
    const x = await colab.colaboradorAtivo(s);
    const doDono = await ler(cookieDe(s.dono));
    assert.match(doDono, /"vida":\{"situacao":"parada"/);
    assert.match(doDono, /peça ao Admin/);
    assert.match(doDono, /retidos/);
    const doColab = await ler(cookieDe(x.c));
    assert.match(doColab, /"vida":\{"situacao":"parada"/, 'o colaborador vê a situação');
    assert.doesNotMatch(doColab, /peça ao Admin|o Admin precisa/);
    assert.match(doColab, /avise o dono do DG Claw/);
    assert.doesNotMatch(doColab, /retidos|digitacao_suspensa|bbbb0001/);
  } finally { await s.fechar(); }
});

// pintaAtividade() de verdade, tirada do conversa.js e rodada com elementos de mentira.
function montaTela(extra) {
  const trecho = FONTE.slice(FONTE.indexOf('function pintaAtividade() {'), FONTE.indexOf('function integraAtividade(d) {'));
  const el = (o) => Object.assign({ hidden: true, className: '', title: '', textContent: '', dataset: {}, classList: { add() {}, remove() {} } }, o);
  const ctx = {
    AGENTE: { id: 'ana', nome: 'Ana' },
    atividadeEl: el(), atvNomeEl: el(), atvSepEl: el(), atvAcaoEl: el(), atvPararEl: el({ hidden: false }),
    demoAtividade: false, atvBase: null, atvFadeTimer: null, atvContagemTimer: null, atvDetalheAte: 0,
    atividadeFotoEm: null, ultimoPulsoEm: null, streamAberto: true, pendentes: [], EA,
    faixaReiniciar: { chamadas: [], atualiza(d) { this.chamadas.push(d); } },
    window: { atividadeFoto: null }, Date, setTimeout: () => 0, clearTimeout: () => {},
    atvFrase: (est) => ({ nome: 'Ana está trabalhando', acao: est.acao, classe: '', titulo: '' }),
    atvAgoraMs: () => Date.now(), atvDuracao: () => '1 s', isFinite,
  };
  Object.assign(ctx, extra);
  vm.createContext(ctx);
  vm.runInContext(trecho + '\nthis.pinta = pintaAtividade;', ctx);
  return ctx;
}
const foto = (est) => ({ agentes: { ana: est } });

test('tela: foto velha sem pulso vira "Sem conexão", nunca "pronto" nem trabalho', () => {
  const agora = Date.now();
  const c = montaTela({ atividadeFotoEm: agora - 60000, ultimoPulsoEm: agora - 50000 });
  c.window.atividadeFoto = foto({ estado: 'trabalhando', acao: 'Bash', alerta: null });
  c.pinta();
  assert.equal(c.atividadeEl.hidden, false);
  assert.match(c.atvNomeEl.textContent, /Sem conexão/);
  assert.equal(c.atvPararEl.hidden, true, 'o Parar some fora da faixa padrão');
  assert.equal(c.atividadeEl.dataset.situacao, 'sem_conexao');
});

test('tela: agente parado mostra a faixa com o botão Reiniciar e esconde o Parar; trabalhando mantém o Parar', () => {
  const agora = Date.now();
  const c = montaTela({ atividadeFotoEm: agora, ultimoPulsoEm: agora });
  c.window.atividadeFoto = foto({ estado: 'sem_sinal', vida: { situacao: 'parada', titulo: 'A sessão de Ana caiu', detalhe: 'Use o botão.', pode_reiniciar: true, proxima_em: null } });
  c.pinta();
  assert.equal(c.atvNomeEl.textContent, 'A sessão de Ana caiu');
  assert.equal(c.atvPararEl.hidden, true);
  const ultima = c.faixaReiniciar.chamadas.at(-1);
  assert.equal(ultima.reiniciar, true);
  c.window.atividadeFoto = foto({ estado: 'trabalhando', acao: 'Bash', alerta: null, vida: { situacao: 'trabalhando' } });
  c.pinta();
  assert.equal(c.atvPararEl.hidden, false);
  assert.equal(c.atividadeEl.dataset.situacao, undefined);
});

test('tela: ocioso sem nada em voo esconde a faixa; ocioso com mensagem retida mostra só a contagem', () => {
  const agora = Date.now();
  const c = montaTela({ atividadeFotoEm: agora, ultimoPulsoEm: agora });
  c.window.atividadeFoto = foto({ estado: 'ocioso', vida: { situacao: 'ociosa' } });
  c.pinta();
  assert.equal(c.atividadeEl.hidden, true);
  c.window.atividadeFoto = foto({ estado: 'ocioso', vida: { situacao: 'ociosa' }, retidos: [{ id: 'a', msg: 'm1', chegou: 'nao' }], digitacao_suspensa: true });
  c.pinta();
  assert.equal(c.atvNomeEl.textContent, '1 mensagem não chegou');
  assert.doesNotMatch(c.atvAcaoEl.textContent, /terminal|texto|caixa/);
});

test('tela: o estado não medido não vira pronto e sem contato mostra a faixa de erro', () => {
  const agora = Date.now();
  const c = montaTela({ atividadeFotoEm: agora, ultimoPulsoEm: agora });
  c.window.atividadeFoto = foto({ estado: 'sem_sinal', vida: { situacao: 'nao_confirmada', titulo: 'Ainda não confirmei se Ana está pronto', detalhe: 'x' } });
  c.pinta();
  assert.equal(c.atividadeEl.hidden, false);
  assert.equal(c.atvNomeEl.textContent, 'Ainda não confirmei se Ana está pronto', 'nunca "pronto"');
  c.window.atividadeFoto = foto({ estado: 'sem_sinal', vida: { situacao: 'sem_contato', titulo: 'Sem contato com Ana', detalhe: 'x', pode_reiniciar: false } });
  c.pinta();
  assert.equal(c.atvNomeEl.textContent, 'Sem contato com Ana');
});

test('conversa.js: foto e pulso são guardados, o stream religa sem pulso e o reinício devolve Promise ao botão', () => {
  assert.match(FONTE, /atividadeFotoEm = Date\.now\(\)/);
  assert.match(FONTE, /ouve\('pulso'/);
  assert.match(FONTE, /Date\.now\(\) - ultimoPulsoEm <= EA\.SEM_PULSO_MS\) return;\n\s*console\.warn\([^\n]*\n\s*ligaStream\(\)/);
  assert.match(FONTE, /EA\.montaReiniciar\(atividadeEl, \{ nome: AGENTE\.nome, reinicia: dispara/);
  assert.match(FONTE, /throw e;   \/\/ o botão da faixa/);
  assert.match(FONTE, /'ligando o agente…', 'reiniciando o agente…'/);
});

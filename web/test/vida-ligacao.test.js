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
  const trecho = FONTE.slice(FONTE.indexOf('function pendentesDaFaixa() {'), FONTE.indexOf('function integraAtividade(d) {'));
  const el = (o) => Object.assign({ hidden: true, className: '', title: '', textContent: '', dataset: {}, classList: { add() {}, remove() {} } }, o);
  const ctx = {
    AGENTE: { id: 'ana', nome: 'Ana' },
    atividadeEl: el(), atvNomeEl: el(), atvSepEl: el(), atvAcaoEl: el(), atvPararEl: el({ hidden: false }), atvAvisoEl: el(),
    demoAtividade: false, atvBase: null, atvFadeTimer: null, atvContagemTimer: null, atvDetalheAte: 0,
    atividadeFotoEm: null, ultimoPulsoEm: null, streamAberto: true, jaConectou: true, pendentes: [], acompanhados: [], msgs: [], EA,
    ehDono: (m) => !!m && m.origin === 'dono', normaliza: (t) => String(t || '').trim(),
    faixaReiniciar: { chamadas: [], atualiza(d) { this.chamadas.push(d); } },
    window: { atividadeFoto: null }, Date, setTimeout: () => 0, clearTimeout: () => {},
    atvFrase: (est) => ({ nome: 'Ana está trabalhando', acao: est.acao, classe: '', titulo: '' }),
    atvAgoraMs: () => Date.now(), atvDuracao: () => '1 s', isFinite,
  };
  Object.assign(ctx, extra);
  vm.createContext(ctx);
  vm.runInContext(trecho + '\nthis.pinta = pintaAtividade; this.sincroniza = acompanhadosSincroniza;', ctx);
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
  assert.match(c.atvAvisoEl.textContent, /Sem conexão/, 'a região de leitor de tela anuncia a situação');
});

test('tela: agente parado mostra a faixa com o botão Reiniciar e esconde o Parar; trabalhando mantém o Parar', () => {
  const agora = Date.now();
  const c = montaTela({ atividadeFotoEm: agora, ultimoPulsoEm: agora });
  c.window.atividadeFoto = foto({ estado: 'sem_sinal', vida: { situacao: 'parada', titulo: 'A sessão de Ana caiu', detalhe: 'Use o botão.', pode_reiniciar: true, proxima_em: null } });
  c.pinta();
  assert.equal(c.atvNomeEl.textContent, 'A sessão de Ana caiu');
  assert.equal(c.atvPararEl.hidden, true);
  assert.equal(c.faixaReiniciar.chamadas.at(-1).reiniciar, true);
  c.window.atividadeFoto = foto({ estado: 'trabalhando', acao: 'Bash', alerta: null, vida: { situacao: 'trabalhando' } });
  c.pinta();
  assert.equal(c.atvPararEl.hidden, false);
  assert.equal(c.atividadeEl.dataset.situacao, undefined);
  assert.equal(c.atvAvisoEl.textContent, '', 'a faixa de trabalho de sempre não anuncia');
});

test('tela: ocioso sem nada em voo esconde a faixa; retido incerto vira "sem confirmação de entrega"', () => {
  const agora = Date.now();
  const c = montaTela({ atividadeFotoEm: agora, ultimoPulsoEm: agora });
  c.window.atividadeFoto = foto({ estado: 'ocioso', vida: { situacao: 'ociosa' } });
  c.pinta();
  assert.equal(c.atividadeEl.hidden, true);
  c.window.atividadeFoto = foto({ estado: 'ocioso', vida: { situacao: 'ociosa' }, retidos: [{ id: 'a', msg: 'm1', chegou: 'incerto' }], digitacao_suspensa: true });
  c.pinta();
  assert.equal(c.atvNomeEl.textContent, '1 mensagem sem confirmação de entrega');
  assert.doesNotMatch(c.atvAcaoEl.textContent, /terminal|caixa/);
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

test('tela: o acompanhamento mantém "Recebida" depois de o balão sumir e acaba com a prova de início, resposta ou retido', () => {
  const agora = Date.now();
  const ac = () => ({ estado: 'enviada', msgId: 'm1', aceitoEm: agora - 20000, criadoEm: agora - 20000, ep: 100, comandoCru: false, casa: 'oi' });
  const c = montaTela({ atividadeFotoEm: agora - 19000, ultimoPulsoEm: agora, acompanhados: [ac()] });
  c.window.atividadeFoto = foto({ estado: 'ocioso', vida: { situacao: 'ociosa' } });
  c.sincroniza();
  c.pinta();
  assert.equal(c.atvNomeEl.textContent, 'Recebida, Ana vai começar', 'a cópia chegou, o balão sumiu, e a faixa segue');
  // o agente trabalha, a lista da fila é completa e o pedido não está nela (já passou a folga): início provado
  c.atividadeFotoEm = agora;
  c.window.atividadeFoto = foto({ estado: 'trabalhando', acao: 'Bash', vida: { situacao: 'trabalhando' }, na_fila: [] });
  c.sincroniza();
  assert.equal(c.acompanhados.length, 0);
  // trabalhando por causa de OUTRO pedido, com este na fila: não é prova
  const d = montaTela({ atividadeFotoEm: agora, ultimoPulsoEm: agora, acompanhados: [ac()] });
  d.window.atividadeFoto = foto({ estado: 'trabalhando', acao: 'Bash', vida: { situacao: 'trabalhando' }, na_fila: [{ msg: 'm1', em: 1 }] });
  d.sincroniza();
  assert.equal(d.acompanhados.length, 1);
  d.pinta();
  assert.equal(d.atvNomeEl.textContent, 'Na fila');
  // resposta do agente depois da cópia do pedido
  const e = montaTela({ atividadeFotoEm: agora, ultimoPulsoEm: agora, acompanhados: [ac()], msgs: [{ origin: 'dono', ep: 101, text: 'oi' }, { origin: 'agente', ep: 102 }] });
  e.sincroniza();
  assert.equal(e.acompanhados.length, 0);
});

test('tela (item 3): a resposta do turno anterior não encerra o acompanhamento, e ausência numa fila parcial ou oculta não prova início', () => {
  const agora = Date.now();
  const ac = () => ({ estado: 'enviada', msgId: 'm1', aceitoEm: agora - 20000, criadoEm: agora - 20000, ep: 100, comandoCru: false, casa: 'oi' });
  // fala do agente publicada depois do ep_enviado, mas ANTES da cópia deste pedido: era a resposta do turno anterior
  const a = montaTela({ atividadeFotoEm: agora, acompanhados: [ac()], msgs: [{ origin: 'agente', ep: 101 }, { origin: 'dono', ep: 105, text: 'oi' }] });
  a.window.atividadeFoto = foto({ estado: 'ocioso' });
  a.sincroniza();
  assert.equal(a.acompanhados.length, 1, 'sem fala do agente depois da cópia, nada foi respondido');
  // sem cópia na conversa, fala nenhuma pode ser ligada ao pedido
  const b = montaTela({ atividadeFotoEm: agora, acompanhados: [ac()], msgs: [{ origin: 'agente', ep: 101 }] });
  b.window.atividadeFoto = foto({ estado: 'ocioso' });
  b.sincroniza();
  assert.equal(b.acompanhados.length, 1);
  // fila parcial: ausência não prova nada
  const c = montaTela({ atividadeFotoEm: agora, acompanhados: [ac()] });
  c.window.atividadeFoto = foto({ estado: 'trabalhando', na_fila: [{ msg: 'outra', em: 1 }], na_fila_parcial: true });
  c.sincroniza();
  assert.equal(c.acompanhados.length, 1, 'fila parcial');
  // colaborador: a fila não vem, e a ausência não prova nada
  const d = montaTela({ atividadeFotoEm: agora, acompanhados: [ac()] });
  d.window.atividadeFoto = foto({ estado: 'trabalhando' });
  d.sincroniza();
  assert.equal(d.acompanhados.length, 1, 'sem lista de fila');
  // lista completa, mas a foto é recente demais (folga de lista atrasada)
  const e = montaTela({ atividadeFotoEm: agora, acompanhados: [Object.assign(ac(), { aceitoEm: agora - 2000 })] });
  e.window.atividadeFoto = foto({ estado: 'trabalhando', na_fila: [] });
  e.sincroniza();
  assert.equal(e.acompanhados.length, 1, 'dentro da folga');
});

test('tela (item 5): o Parar aparece com o agente trabalhando mesmo com outro pedido na fila (a faixa diz "Na fila")', () => {
  const agora = Date.now();
  const c = montaTela({ atividadeFotoEm: agora, ultimoPulsoEm: agora, pendentes: [{ estado: 'enviada', msgId: 'm2', fila: 'resposta', aceitoEm: agora - 1000 }] });
  c.window.atividadeFoto = foto({ estado: 'trabalhando', acao: 'Bash', alerta: null, vida: { situacao: 'trabalhando' }, na_fila: [{ msg: 'm2', em: 1 }] });
  c.pinta();
  assert.equal(c.atvNomeEl.textContent, 'Na fila');
  assert.equal(c.atvPararEl.hidden, false, 'o agente executa o turno atual: dá para parar');
  c.window.atividadeFoto = foto({ estado: 'trabalhando', acao: 'Bash', alerta: 'permissao', vida: { situacao: 'trabalhando' } });
  c.pinta();
  assert.equal(c.atvPararEl.hidden, true, 'com permissão aberta há botões próprios');
  c.window.atividadeFoto = foto({ estado: 'trabalhando', alerta: null, vida: { situacao: 'parada', titulo: 'x', pode_reiniciar: true } });
  c.pinta();
  assert.equal(c.atvPararEl.hidden, true, 'congelado confirmado não é trabalho');
  c.streamAberto = false;
  c.window.atividadeFoto = foto({ estado: 'trabalhando', alerta: null, vida: { situacao: 'trabalhando' } });
  c.pinta();
  assert.equal(c.atvPararEl.hidden, true, 'sem conexão a foto é velha');
});

test('tela (item 4): o envio acompanhado passa pela mesma reconciliação de fila dos balões', () => {
  const trecho = FONTE.slice(FONTE.indexOf('function filaSincroniza() {'), FONTE.indexOf('let filaReavalia = null;'));
  const agora = Date.now();
  const a = { estado: 'enviada', msgId: 'm1', fila: 'resposta', filaEm: agora - 10000, aceitoEm: agora - 10000, ep: 1 };
  let pintou = 0;
  const ctx = { window: { atividadeFoto: { agentes: { ana: { estado: 'ocioso', na_fila: [] } } } }, AGENTE: { id: 'ana' }, pendentes: [], acompanhados: [a], atvAgoraMs: () => agora,
    seqPendente: 0, novoClienteId: () => 'x', render() {}, pintaAtividade() { pintou++; }, avisoDestravarSincroniza() {}, filaReavalia: null, setTimeout: () => 1, Date, JSON };
  vm.createContext(ctx);
  vm.runInContext(trecho + '\nthis.fila = filaSincroniza;', ctx);
  ctx.fila();
  assert.equal(a.fila, null, 'saiu da fila e o agente não começou: o "Na fila" acaba');
  assert.ok(pintou >= 1, 'a faixa é repintada');
  // lista parcial: ausência não apaga o aviso
  const b = { estado: 'enviada', msgId: 'm1', fila: 'resposta', filaEm: agora - 10000, aceitoEm: agora - 10000, ep: 1 };
  ctx.acompanhados = [b];
  ctx.window.atividadeFoto = { agentes: { ana: { estado: 'trabalhando', na_fila: [], na_fila_parcial: true } } };
  ctx.fila();
  assert.equal(b.fila, 'resposta');
});

test('tela (item 10): sem o estado-agente.js a conversa usa a decisão mínima, sem botão e sem lançar exceção', () => {
  const trecho = FONTE.slice(FONTE.indexOf('const EA_OK = '), FONTE.indexOf('function atvAgoraMs()'));
  const avisos = [];
  const ctx = { window: {}, console: { warn: (m) => avisos.push(String(m)) } };
  vm.createContext(ctx);
  vm.runInContext(trecho + '\nthis.EA = EA; this.ok = EA_OK;', ctx);
  assert.equal(ctx.ok, false);
  assert.match(avisos[0], /estado-agente\.js não carregou/);
  assert.equal(ctx.EA.SEM_PULSO_MS, 40000);
  assert.equal(ctx.EA.decideFaixa({ est: null }).mostra, false);
  assert.equal(ctx.EA.decideFaixa({ est: { estado: 'ocioso' } }).mostra, false);
  const d = ctx.EA.decideFaixa({ est: { estado: 'trabalhando' }, pendentes: [{ estado: 'enviando' }] });
  assert.deepEqual([d.mostra, d.padrao, d.reiniciar], [true, true, false]);
  assert.equal(ctx.EA.montaReiniciar(), null);
  assert.match(FONTE, /if \(atividadeEl && EA_OK\) faixaReiniciar = EA\.montaReiniciar/);
});

// O trecho do stream de verdade (invalidaFoto ... watchdog), com EventSource e relógio falsos.
function montaStream(opcoes = {}) {
  const trecho = FONTE.slice(FONTE.indexOf('function invalidaFoto() {'), FONTE.indexOf('/* O iPhone mata a conexão com o app'));
  const relogio = { t: 1_000_000 };
  const abertas = [];
  class FalsoEventSource {
    constructor(url) { this.url = url; this.ouvintes = {}; this.readyState = 1; this.fechada = false; abertas.push(this); }
    addEventListener(nome, fn) { this.ouvintes[nome] = fn; }
    close() { this.fechada = true; this.readyState = 2; }
    emite(nome, dados) { this.ouvintes[nome]({ data: JSON.stringify(dados) }); }
  }
  FalsoEventSource.CLOSED = 2;
  const intervalos = [];
  const avisos = [];
  const ctx = {
    window: { atividadeFoto: { agentes: { ana: { estado: 'ocioso' } } } },
    atividadeFotoEm: relogio.t, ultimoPulsoEm: null, pulsoSuportado: false, streamAberto: false, jaConectou: false,
    fonte: null, religaTimer: null, religaEspera: 3000, versaoVista: null, precisaRecarregar: false,
    EventSource: FalsoEventSource, EA, API: '/api/v1/agents/ana', msgs: [],
    Date: { now: () => relogio.t }, Math, JSON, console: { warn: (m) => avisos.push(String(m)), log() {} },
    setTimeout: () => 1, clearTimeout: () => {}, setInterval: (fn) => { intervalos.push(fn); return 1; },
    pintaAtividade() {}, estadoOcioso() {}, telaOciosa: () => false, ESTADOS_CONEXAO: [], estadoEl: { textContent: '' },
    gravando: false, esperando: false, falando: false,
    atualizaNaoLidas() {}, agendaLido() {}, tentaRecarregar() {}, carregar: () => Promise.resolve(),
    integra() {}, integraAtividade() {}, maiorEp: () => 0, ...opcoes.extra,
  };
  vm.createContext(ctx);
  vm.runInContext(trecho + '\nthis.liga = ligaStream; this.mudou = mudouStream;', ctx);
  return { ctx, relogio, abertas, intervalos, avisos };
}

test('stream: servidor que anuncia pulso e para de mandar é religado depois de 40 s; a foto da conexão velha é invalidada', () => {
  const { ctx, relogio, abertas, intervalos } = montaStream();
  ctx.liga();
  assert.equal(abertas.length, 1);
  assert.equal(ctx.window.atividadeFoto, null, 'conexão nova começa sem foto');
  abertas[0].emite('ola', { versao_js: 'v1', pulso: true });
  assert.equal(ctx.streamAberto, true);
  ctx.window.atividadeFoto = { agentes: { ana: { estado: 'ocioso' } } };
  const vigia = intervalos[0];
  relogio.t += 30_000; vigia();
  assert.equal(abertas.length, 1, 'com 30 s ainda não religa');
  abertas[0].emite('pulso', { agora: 1 });
  relogio.t += 30_000; vigia();
  assert.equal(abertas.length, 1, 'o pulso reiniciou a contagem');
  relogio.t += 15_000; vigia();
  assert.equal(abertas.length, 2, 'passaram 45 s sem pulso: conexão nova');
  assert.equal(abertas[0].fechada, true);
  assert.equal(ctx.window.atividadeFoto, null);
});

test('stream: servidor antigo (ola sem pulso) nunca é religado por falta de pulso, mesmo com minutos de silêncio', () => {
  const { ctx, relogio, abertas, intervalos } = montaStream();
  ctx.liga();
  abertas[0].emite('ola', { versao_js: 'v1' });
  assert.equal(ctx.pulsoSuportado, false);
  assert.equal(ctx.ultimoPulsoEm, null);
  relogio.t += 300_000; intervalos[0]();
  assert.equal(abertas.length, 1);
  abertas[0].emite('pulso', { agora: 1 });
  assert.equal(ctx.ultimoPulsoEm, null, 'sem anúncio, um pulso solto também não arma');
});

test('stream: a queda do EventSource invalida a foto e a faixa mostra a perda até a nova conexão', () => {
  const { ctx, abertas } = montaStream();
  ctx.liga();
  abertas[0].emite('ola', { pulso: true });
  ctx.window.atividadeFoto = { agentes: { ana: { estado: 'ocioso' } } };
  abertas[0].readyState = 0;
  abertas[0].onerror();
  assert.equal(ctx.streamAberto, false);
  assert.equal(ctx.window.atividadeFoto, null);
  assert.equal(ctx.atividadeFotoEm, null);
  assert.equal(ctx.jaConectou, true);
});

test('conversa.js: o reinício devolve Promise ao botão, perda de resposta é incerta e o acompanhamento consulta a atividade', () => {
  assert.match(FONTE, /throw e;   \/\/ o botão da faixa/);
  assert.match(FONTE, /if \(!e\.status\) return acompanha\(/);
  assert.match(FONTE, /api\(API \+ '\/atividade'/);
  assert.match(FONTE, /EA\.montaReiniciar\(atividadeEl, \{ nome: AGENTE\.nome, reinicia: dispara/);
});

test('reinício: um por agente de cada vez (409 em português), a falha comprovada libera na hora e o lock expira em 60 s', async () => {
  const s = await colab.cenario({ opcoesServidor: {} });
  try {
    const a = await s.dono.post('/api/v1/agents/ana/reiniciar', { json: {} });
    assert.equal(a.status, 202, a.texto);
    const b = await s.dono.post('/api/v1/agents/ana/reiniciar', { json: {} });
    assert.equal(b.status, 409);
    assert.equal(b.json.codigo, 'REINICIO_EM_ANDAMENTO');
    assert.match(b.json.erro, /Já há um reinício de Ana em andamento/);
    assert.equal(s.rAna.rec.reinicios, 1, 'o runner recebeu um pedido só');
    // outro agente não é afetado
    const c = await s.dono.post('/api/v1/agents/bob/reiniciar', { json: {} });
    assert.equal(c.status, 202);
    // passados 60 s o pedido vale de novo
    s.relogio.t += 61_000;
    const d = await s.dono.post('/api/v1/agents/ana/reiniciar', { json: {} });
    assert.equal(d.status, 202);
  } finally { await s.fechar(); }
});

test('reinício: a recusa do runner libera o lock e o colaborador recebe só uma causa de lista fechada', async () => {
  const s = await colab.cenario({ runnerAna: { falhaReiniciar: { status: 500, corpo: { success: false, error: 'ENOENT /srv/segredo/token.txt em 10.0.0.5' } } } });
  try {
    const x = await colab.colaboradorAtivo(s);
    const dono = await s.dono.post('/api/v1/agents/ana/reiniciar', { json: {} });
    assert.equal(dono.status, 502);
    assert.match(dono.json.erro, /não reiniciou/);
    const doColab = await x.c.post('/api/v1/agents/ana/reiniciar', { json: {} });
    assert.equal(doColab.status, 502, 'a falha comprovada liberou o lock, então o pedido chegou ao runner de novo');
    assert.doesNotMatch(doColab.texto, /segredo|token|10\.0\.0\.5|runner/i);
    assert.match(doColab.json.erro, /dono do DG Claw/);
  } finally { await s.fechar(); }
});

test('atividade por consulta: o colaborador não recebe retidos, digitação suspensa, fila parcial nem comando de servidor', async () => {
  const retidosLista = [{ id: 'bbbb0002', em: 1000, msg: null, chegou: 'incerto' }];
  const s = await colab.cenario({ runnerAna: { status: 'errored', statusReason: 'runner:spawn-falhou', retidosLista, digitacaoSuspensa: true, naFila: [{ em: 1, msg: 'x' }], naFilaTotal: 40 } });
  try {
    const x = await colab.colaboradorAtivo(s);
    const dono = await s.dono.get('/api/v1/agents/ana/atividade');
    assert.equal(dono.status, 200);
    assert.equal(dono.json.agentes.ana.vida.situacao, 'parada');
    assert.deepEqual(Object.keys(dono.json.agentes.ana).sort(), ['alerta', 'estado', 'iniciada_em', 'motivo', 'vida'], 'só o necessário para acompanhar o reinício');
    assert.equal(typeof dono.json.agora, 'number');
    const colaborador = await x.c.get('/api/v1/agents/ana/atividade');
    assert.equal(colaborador.status, 200);
    const a = colaborador.json.agentes.ana;
    assert.equal(a.vida.situacao, 'parada');
    for (const k of ['retidos', 'digitacao_suspensa', 'na_fila', 'na_fila_parcial', 'permissao', 'pergunta', 'detalhe']) assert.equal(a[k], undefined, k);
    assert.doesNotMatch(colaborador.texto, /peça ao Admin|bbbb0002/);
  } finally { await s.fechar(); }
});

test('SSE: o ola anuncia o pulso; a chave leva a tentativa e o prazo absoluto', () => {
  const { chaveAtividade } = require('../lib/sse');
  const base = { estado: 'sem_sinal', desde: 't', vida: { situacao: 'reiniciando', causa: 'caiu', titulo: 'x', tentativa: 1, proxima_em_ms: 5000, proxima_em: 9 } };
  assert.notEqual(chaveAtividade(base), chaveAtividade({ ...base, vida: { ...base.vida, tentativa: 2 } }));
  assert.notEqual(chaveAtividade(base), chaveAtividade({ ...base, vida: { ...base.vida, proxima_em_ms: 35000 } }));
  assert.equal(chaveAtividade(base), chaveAtividade({ ...base, vida: { ...base.vida, proxima_em: 4 } }));
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'lib', 'sse.js'), 'utf8'), /versao_js: fontes\.versaoJs\(\), pulso: true/);
});

test('atividade por consulta (item 1): acesso revogado ou tela travada durante a consulta ao runner não devolve nada', async () => {
  const s = await colab.cenario({ runnerAna: { status: 'waiting_input' } });
  try {
    const x = await colab.colaboradorAtivo(s);
    const web = s.t.web;
    const original = web.conversa.atividade;
    // o colaborador é revogado enquanto o Web espera o runner
    web.conversa.atividade = async (a) => { const r = await original(a); await s.dono.pedir('DELETE', `/api/v1/colaboradores/${x.id}`); return r; };
    const r = await x.c.get('/api/v1/agents/ana/atividade');
    assert.equal(r.status, 401, r.texto);
    assert.doesNotMatch(r.texto, /permissao|pergunta|detalhe|na_fila/);
    // o dono com o cadeado (Face ID) que trava durante a consulta
    web.conversa.atividade = async (a) => { const r2 = await original(a); web.cadeado.travada = () => true; return r2; };
    const original2 = web.cadeado.travada;
    const t = await s.dono.get('/api/v1/agents/ana/atividade');
    assert.equal(t.status, 423, t.texto);
    assert.equal(t.json.travado, true);
    assert.doesNotMatch(t.texto, /agentes/);
    web.cadeado.travada = original2;
    web.conversa.atividade = original;
  } finally { await s.fechar(); }
});

test('atividade (item 6): traz iniciada_em, o início do processo atual, ou null quando o runner não informa', async () => {
  const s = await colab.cenario({ runnerAna: { status: 'idle', spawnEm: 1_700_000_123_456 } });
  try {
    const r = await s.dono.get('/api/v1/agents/ana/atividade');
    assert.equal(r.json.agentes.ana.iniciada_em, 1_700_000_123_456);
    const b = await s.dono.get('/api/v1/agents/bob/atividade');
    assert.equal(b.json.agentes.bob.iniciada_em, null, 'runner antigo ou processo que ainda não abriu');
  } finally { await s.fechar(); }
});

test('reinício (item 12): o colaborador recebe o código REINICIO_EM_ANDAMENTO do pedido que o dono já fez, sem texto do runner', async () => {
  const s = await colab.cenario();
  try {
    const x = await colab.colaboradorAtivo(s);
    assert.equal((await s.dono.post('/api/v1/agents/ana/reiniciar', { json: {} })).status, 202);
    const c = await x.c.post('/api/v1/agents/ana/reiniciar', { json: {} });
    assert.equal(c.status, 409);
    assert.equal(c.json.codigo, 'REINICIO_EM_ANDAMENTO');
    assert.match(c.json.erro, /Já há um reinício de Ana em andamento/);
    // o inverso: o dono pede depois do colaborador
    const s2 = await colab.cenario();
    try {
      const y = await colab.colaboradorAtivo(s2);
      assert.equal((await y.c.post('/api/v1/agents/ana/reiniciar', { json: {} })).status, 202);
      const d = await s2.dono.post('/api/v1/agents/ana/reiniciar', { json: {} });
      assert.equal(d.json.codigo, 'REINICIO_EM_ANDAMENTO');
    } finally { await s2.fechar(); }
  } finally { await s.fechar(); }
});

test('envio (item 2): resposta do runner perdida depois do envio vira ENTREGA_INCERTA, sem "não consegui entregar"; recusa comprovada segue 502 comum', async () => {
  const s = await colab.cenario({ runnerAna: { derrubaInput: true } });
  try {
    const r = await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'faça isto uma vez só', cliente_id: 'tela-incerta-0001' } });
    assert.equal(r.status, 502, r.texto);
    assert.equal(r.json.codigo, 'ENTREGA_INCERTA');
    assert.match(r.json.erro, /Não sei se a mensagem chegou a Ana/);
    assert.doesNotMatch(r.json.erro, /Não consegui entregar|127\.0\.0\.1/);
    assert.equal(s.rAna.rec.inputs.length, 1, 'o pedido chegou ao runner');
  } finally { await s.fechar(); }
  const t = await colab.cenario({ runnerAna: { falhaInput: { status: 500, corpo: { success: false, error: 'o terminal sumiu' } } } });
  try {
    const r = await t.dono.post('/api/v1/agents/ana/send', { json: { text: 'oi', cliente_id: 'tela-recusa-00001' } });
    assert.equal(r.status, 502);
    assert.equal(r.json.codigo, undefined, 'recusa comprovada não é incerta');
    assert.match(r.json.erro, /Não consegui entregar a mensagem a Ana/);
  } finally { await t.fechar(); }
});

test('conversa.js (item 2): o balão de envio incerto diz "sem confirmação de entrega" e o reenvio pede confirmação', () => {
  assert.match(FONTE, /e\.codigo === 'ENTREGA_INCERTA'/);
  assert.match(FONTE, /pend\.semConfirmacao = true; marcaFalhou\(pend, e\.message\)/);
  assert.match(FONTE, /p\.semConfirmacao \? 'sem confirmação de entrega' : 'não foi enviada'/);
  assert.match(FONTE, /if \(p\.semConfirmacao\) \{\n    if \(!window\.confirm\(/);
  assert.match(FONTE, /p\.cid = novoClienteId\(\);   \/\/ reenvio deliberado/);
  const dec = EA.decideFaixa({ est: { estado: 'ocioso' }, streamAberto: true, jaConectou: true, fotoEm: Date.now(), ultimoPulsoEm: null, agora: Date.now(), nome: 'Ana',
    pendentes: [{ estado: 'falhou', semConfirmacao: true, msgId: 'm1' }] });
  assert.equal(dec.nome, '1 mensagem sem confirmação de entrega');
  assert.equal(dec.situacao, 'sem_confirmacao');
  const semFoto = EA.decideFaixa({ est: null, streamAberto: true, jaConectou: true, fotoEm: null, ultimoPulsoEm: null, agora: Date.now(), nome: 'Ana', pendentes: [{ estado: 'falhou', semConfirmacao: true }] });
  assert.equal(semFoto.situacao, 'sem_confirmacao');
  const recusada = EA.decideFaixa({ est: { estado: 'ocioso' }, streamAberto: true, jaConectou: true, fotoEm: Date.now(), ultimoPulsoEm: null, agora: Date.now(), nome: 'Ana', pendentes: [{ estado: 'falhou' }] });
  assert.equal(recusada.nome, '1 mensagem não chegou');
});

test('conversa.js (itens 6, 11 e 12): o reinício guarda o processo de antes, o modo devolvido e trata "só contato" como incerto', () => {
  assert.match(FONTE, /const iniciadaAntes = estAntes && typeof estAntes\.iniciada_em === 'number'/);
  assert.match(FONTE, /avaliaVolta\(\{[^}]*processoNovo, processo \}\)/);
  assert.match(FONTE, /modoReinicio = d && \(d\.modo === 'nova'/);
  assert.match(FONTE, /modoReinicio === 'nova' \? 'A conversa anterior não pôde ser retomada, então ele abriu uma conversa nova\.' : 'Ele tentou retomar a conversa de onde estava\.'/);
  assert.match(FONTE, /Não consegui confirmar o reinício de .*não vi sinal de um processo novo/);
  assert.match(FONTE, /if \(e\.codigo === 'REINICIO_EM_ANDAMENTO'\) return acompanha\(e\.message, pedidoMs, ref\)/);
  assert.doesNotMatch(FONTE, /A conversa continua daqui, de onde estava/);
});

test('rodada 3, item 1: o resultado incerto fica sob o cliente_id e nunca vira uma segunda chamada a input; chave nova é reenvio deliberado', async () => {
  const s = await colab.cenario({ runnerAna: { derrubaInput: true } });
  try {
    const um = await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'executa uma vez', cliente_id: 'tela-incerta-0002' } });
    assert.equal(um.json.codigo, 'ENTREGA_INCERTA');
    const dois = await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'executa uma vez', cliente_id: 'tela-incerta-0002' } });
    assert.equal(dois.status, 502);
    assert.equal(dois.json.codigo, 'ENTREGA_INCERTA');
    assert.equal(dois.json.repetido, true);
    assert.equal(s.rAna.rec.inputs.length, 1, 'a repetição com a mesma chave não chegou ao runner');
    const novo = await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'executa uma vez', cliente_id: 'tela-incerta-0003' } });
    assert.equal(novo.json.codigo, 'ENTREGA_INCERTA');
    assert.equal(s.rAna.rec.inputs.length, 2, 'chave nova: o reenvio confirmado pela pessoa');
  } finally { await s.fechar(); }
});

test('rodada 3, item 2: exceção sem status depois do POST e volta do segundo plano viram "sem confirmação", e o reenvio usa chave nova', () => {
  assert.match(FONTE, /if \(!e\.status && pendentes\.includes\(pend\) && pend\.tentativa === tentativa && pend\.estado === 'enviando'\) pend\.semConfirmacao = true;/);
  assert.match(FONTE, /p\.semConfirmacao = true;   \/\/ o POST pode ter chegado/);
});

test('rodada 3, item 4: o 202 e o 409 do reinício devolvem a mesma referência (início do processo de antes), inclusive ao colaborador', async () => {
  const s = await colab.cenario({ runnerAna: { spawnEm: 1_700_000_000_777 } });
  try {
    const x = await colab.colaboradorAtivo(s);
    const a = await s.dono.post('/api/v1/agents/ana/reiniciar', { json: {} });
    assert.equal(a.status, 202);
    assert.equal(a.json.iniciada_antes, 1_700_000_000_777);
    const b = await s.dono.post('/api/v1/agents/ana/reiniciar', { json: {} });
    assert.equal(b.status, 409);
    assert.equal(b.json.iniciada_antes, 1_700_000_000_777);
    const c = await x.c.post('/api/v1/agents/ana/reiniciar', { json: {} });
    assert.equal(c.json.codigo, 'REINICIO_EM_ANDAMENTO');
    assert.equal(c.json.iniciada_antes, 1_700_000_000_777);
  } finally { await s.fechar(); }
});

test('rodada 3, item 5: iniciada_em e na_fila_parcial mudam a chave da atividade', () => {
  const { chaveAtividade } = require('../lib/sse');
  const base = { estado: 'ocioso', iniciada_em: 1000 };
  assert.notEqual(chaveAtividade(base), chaveAtividade({ ...base, iniciada_em: 2000 }));
  assert.notEqual(chaveAtividade(base), chaveAtividade({ ...base, na_fila: [], na_fila_parcial: true }));
});

test('rodada 3, item 7: aviso do sistema não encerra o acompanhamento, e dois pedidos iguais não dividem a mesma cópia', () => {
  const agora = Date.now();
  const ac = (id, ep) => ({ estado: 'enviada', msgId: id, aceitoEm: agora - 20000, criadoEm: agora - 20000, ep, comandoCru: false, casa: 'oi' });
  const a = montaTela({ atividadeFotoEm: agora, acompanhados: [ac('m1', 100)], msgs: [{ id: 'c1', origin: 'dono', ep: 101, text: 'oi' }, { id: 's1', origin: 'agente', sistema: 'compactacao', ep: 102 }, { id: 'r1', origin: 'rotina', ep: 103 }, { id: 'k1', origin: 'comando', ep: 104 }] });
  a.window.atividadeFoto = foto({ estado: 'ocioso' });
  a.sincroniza();
  assert.equal(a.acompanhados.length, 1);
  // dois pedidos iguais, uma só cópia na conversa e uma resposta depois dela: só o mais antigo encerra
  const b = montaTela({ atividadeFotoEm: agora, acompanhados: [ac('m1', 100), ac('m2', 100)], msgs: [{ id: 'c1', origin: 'dono', ep: 101, text: 'oi' }, { id: 'r2', origin: 'agente', ep: 105 }] });
  b.window.atividadeFoto = foto({ estado: 'ocioso' });
  b.sincroniza();
  assert.deepEqual(b.acompanhados.map(x => x.msgId), ['m2']);
});

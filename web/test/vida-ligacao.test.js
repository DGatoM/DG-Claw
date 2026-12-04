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

test('conversa.js: o reinício devolve Promise ao botão, perda de resposta é incerta e a tela não acompanha a volta', () => {
  assert.match(FONTE, /throw e;   \/\/ o botão da faixa/);
  assert.match(FONTE, /if \(!recusado\) return enviado\(/);
  assert.doesNotMatch(FONTE, /API \+ '\/atividade'|iniciada_em|iniciada_antes|modoReinicio|processoNovo/);
  assert.match(FONTE, /Pedido de reinício enviado\. A faixa abaixo mostra o estado do agente assim que ele responder\./);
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
  const s = await colab.cenario({ runnerAna: { falhaReiniciar: { status: 400, corpo: { success: false, error: 'ENOENT /srv/segredo/token.txt em 10.0.0.5' } } } });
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

test('SSE: o ola anuncia o pulso; a chave leva a tentativa e o prazo absoluto', () => {
  const { chaveAtividade } = require('../lib/sse');
  const base = { estado: 'sem_sinal', desde: 't', vida: { situacao: 'reiniciando', causa: 'caiu', titulo: 'x', tentativa: 1, proxima_em_ms: 5000, proxima_em: 9 } };
  assert.notEqual(chaveAtividade(base), chaveAtividade({ ...base, vida: { ...base.vida, tentativa: 2 } }));
  assert.notEqual(chaveAtividade(base), chaveAtividade({ ...base, vida: { ...base.vida, proxima_em_ms: 35000 } }));
  assert.equal(chaveAtividade(base), chaveAtividade({ ...base, vida: { ...base.vida, proxima_em: 4 } }));
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'lib', 'sse.js'), 'utf8'), /versao_js: fontes\.versaoJs\(\), pulso: true/);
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
  const t = await colab.cenario({ runnerAna: { falhaInput: { status: 503, corpo: { success: false, error: 'sem capacidade', code: 'SEM_CAPACIDADE' } } } });
  try {
    const r = await t.dono.post('/api/v1/agents/ana/send', { json: { text: 'oi', cliente_id: 'tela-recusa-00001' } });
    assert.equal(r.status, 502);
    assert.notEqual(r.json.codigo, 'ENTREGA_INCERTA', 'recusa comprovada não é incerta');
    assert.match(r.json.erro, /Não consegui entregar a mensagem a Ana/);
  } finally { await t.fechar(); }
});

test('conversa.js (item 2): o balão de envio incerto diz "sem confirmação de entrega" e o reenvio pede confirmação', () => {
  assert.match(FONTE, /e\.codigo === 'ENTREGA_INCERTA'/);
  assert.match(FONTE, /pend\.semConfirmacao = true; marcaFalhou\(pend, e\.message\)/);
  assert.match(FONTE, /p\.semConfirmacao \? 'sem confirmação de entrega' : 'não foi enviada'/);
  assert.match(FONTE, /if \(\(p\.semConfirmacao \|\| incertaAceita\) && !window\.confirm\(/);
  assert.doesNotMatch(FONTE, /chaveIncerta/);
  assert.equal((FONTE.match(/p\.cid = novoClienteId/g) || []).length, 1, 'só uma ação gera chave nova');
  assert.ok(FONTE.slice(FONTE.indexOf('async function enviarComoNova')).startsWith('async function enviarComoNova') && FONTE.indexOf('p.cid = novoClienteId') > FONTE.indexOf('async function enviarComoNova'));
  const dec = EA.decideFaixa({ est: { estado: 'ocioso' }, streamAberto: true, jaConectou: true, fotoEm: Date.now(), ultimoPulsoEm: null, agora: Date.now(), nome: 'Ana',
    pendentes: [{ estado: 'falhou', semConfirmacao: true, msgId: 'm1' }] });
  assert.equal(dec.nome, '1 mensagem sem confirmação de entrega');
  assert.equal(dec.situacao, 'sem_confirmacao');
  const semFoto = EA.decideFaixa({ est: null, streamAberto: true, jaConectou: true, fotoEm: null, ultimoPulsoEm: null, agora: Date.now(), nome: 'Ana', pendentes: [{ estado: 'falhou', semConfirmacao: true }] });
  assert.equal(semFoto.situacao, 'sem_confirmacao');
  const recusada = EA.decideFaixa({ est: { estado: 'ocioso' }, streamAberto: true, jaConectou: true, fotoEm: Date.now(), ultimoPulsoEm: null, agora: Date.now(), nome: 'Ana', pendentes: [{ estado: 'falhou' }] });
  assert.equal(recusada.nome, '1 mensagem não chegou');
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

test('rodada 4, item 2: só é recusa a resposta do runner que prova rejeição; 504 de intermediário e 500 sem código são incertos e preservam a chave', async () => {
  for (const falha of [{ status: 504, corpo: {} }, { status: 500, corpo: { success: false, error: 'quebrou' } }, { status: 502, corpo: { success: false, error: 'x', } }]) {
    const s = await colab.cenario({ runnerAna: { falhaInput: falha } });
    try {
      const um = await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'faz', cliente_id: 'tela-intermed-001' } });
      assert.equal(um.json.codigo, 'ENTREGA_INCERTA', 'status ' + falha.status);
      const dois = await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'faz', cliente_id: 'tela-intermed-001' } });
      assert.equal(dois.json.repetido, true);
      assert.equal(s.rAna.rec.inputs.length, 1, 'nunca segunda chamada com a mesma chave');
    } finally { await s.fechar(); }
  }
  // recusas reconhecidas do runner (status de rejeição, ou um code dele) seguem como recusa
  for (const falha of [{ status: 409, corpo: { success: false, error: 'x' } }, { status: 500, corpo: { success: false, error: 'x', code: 'NAO_ACORDOU' } }]) {
    const s = await colab.cenario({ runnerAna: { falhaInput: falha } });
    try {
      const r = await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'faz', cliente_id: 'tela-recusa-00002' } });
      assert.notEqual(r.json.codigo, 'ENTREGA_INCERTA', 'status ' + falha.status);
    } finally { await s.fechar(); }
  }
});

test('rodada 4, item 1: o reinício revalida o acesso imediatamente antes do POST; se caiu, o runner não é chamado e a trava sai', async () => {
  const s = await colab.cenario();
  try {
    const ag = s.t.web.registro.obter('ana');
    const barrado = await s.t.web.conversa.reiniciar(ag, () => 'velha');
    assert.equal(barrado.sessaoCaiu, 'velha');
    assert.equal(s.rAna.rec.reinicios, 0, 'nada foi enviado ao runner');
    const ok = await s.t.web.conversa.reiniciar(ag, () => null);
    assert.equal(ok.status, 202, 'a trava foi liberada');
    assert.equal(s.rAna.rec.reinicios, 1);
    // pela rota: o colaborador revogado não reinicia
    const x = await colab.colaboradorAtivo(s);
    s.relogio.t += 61_000;
    await s.dono.pedir('DELETE', `/api/v1/colaboradores/${x.id}`);
    const r = await x.c.post('/api/v1/agents/ana/reiniciar', { json: {} });
    assert.ok(r.status === 401 || r.status === 403, String(r.status));
    assert.equal(s.rAna.rec.reinicios, 1);
  } finally { await s.fechar(); }
});

test('rodada 4, item 6: as cópias já consumidas persistem entre sincronizações (duas chamadas sobre a mesma conversa)', () => {
  const agora = Date.now();
  const ac = (id) => ({ estado: 'enviada', msgId: id, aceitoEm: agora - 20000, criadoEm: agora - 20000, ep: 100, comandoCru: false, casa: 'oi' });
  const c = montaTela({ atividadeFotoEm: agora, acompanhados: [ac('m1'), ac('m2')], msgs: [{ id: 'c1', origin: 'dono', ep: 101, text: 'oi' }, { id: 'r1', origin: 'agente', ep: 105 }] });
  c.window.atividadeFoto = foto({ estado: 'ocioso' });
  c.sincroniza();
  assert.deepEqual(c.acompanhados.map(x => x.msgId), ['m2']);
  c.sincroniza();
  assert.deepEqual(c.acompanhados.map(x => x.msgId), ['m2'], 'a segunda chamada não reaproveita a cópia já consumida');
});

test('rodada 4, item 7: a prova de resposta ou início também resolve o balão (texto anonimizado na cópia)', () => {
  const agora = Date.now();
  const balao = { estado: 'enviada', msgId: 'm1', texto: 'meu cpf 123', aceitoEm: agora - 20000, criadoEm: agora - 20000, ep: 100 };
  const c = montaTela({ atividadeFotoEm: agora, pendentes: [balao], acompanhados: [{ estado: 'enviada', msgId: 'm1', aceitoEm: agora - 20000, criadoEm: agora - 20000, ep: 100, comandoCru: false, casa: 'meu cpf 123' }],
    msgs: [{ id: 'c1', origin: 'dono', ep: 101, text: 'meu cpf [CPF]' }, { id: 'r1', origin: 'agente', ep: 105 }] });
  // a cópia anonimizada não casa por texto: o início provado pela fila é que encerra
  c.window.atividadeFoto = foto({ estado: 'trabalhando', na_fila: [] });
  c.sincroniza();
  assert.equal(c.acompanhados.length, 0);
  assert.equal(balao.resolvido, true);
  c.window.atividadeFoto = foto({ estado: 'ocioso', na_fila: [], digitacao_suspensa: false });
  c.pinta();
  assert.equal(c.atividadeEl.hidden, true, 'a faixa não recomenda reiniciar um pedido concluído');
});

test('rodada 4, item 8: depois de 10 min sem evidência o pedido não some: vira "sem confirmação de que começou", sem reinício, e o × dispensa', () => {
  const agora = Date.now();
  const velho = { estado: 'enviada', msgId: 'm1', aceitoEm: agora - 11 * 60000, criadoEm: agora - 11 * 60000, ep: 100, comandoCru: false, casa: 'oi' };
  const c = montaTela({ atividadeFotoEm: agora, ultimoPulsoEm: agora, acompanhados: [velho] });
  c.window.atividadeFoto = foto({ estado: 'ocioso', vida: { situacao: 'ociosa' }, na_fila: [{ msg: 'outro', em: 1 }], digitacao_suspensa: false });
  c.sincroniza();
  assert.equal(c.acompanhados.length, 1);
  c.pinta();
  assert.match(c.atvNomeEl.textContent, /Sem confirmação de que Ana começou/);
  assert.equal(c.atividadeEl.dataset.situacao, 'sem_inicio');
  assert.equal(c.faixaReiniciar.chamadas.at(-1).reiniciar, false);
  // chega evidência: sai
  c.atividadeFotoEm = agora + 10000;
  c.window.atividadeFoto = foto({ estado: 'trabalhando', vida: { situacao: 'trabalhando' }, na_fila: [] });
  c.sincroniza();
  assert.equal(c.acompanhados.length, 0);
});

test('rodada 5, item 1: ERRO_INTERNO, código desconhecido e 5xx sem código são incertos; só a lista fechada é recusa', async () => {
  for (const falha of [{ status: 500, corpo: { success: false, error: 'x', code: 'ERRO_INTERNO' } }, { status: 500, corpo: { success: false, error: 'x', code: 'QUALQUER' } }, { status: 503, corpo: { success: false, error: 'x' } }]) {
    const s = await colab.cenario({ runnerAna: { falhaInput: falha } });
    try {
      const um = await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'faz', cliente_id: 'tela-erro-interno-1' } });
      assert.equal(um.json.codigo, 'ENTREGA_INCERTA', falha.corpo.code || String(falha.status));
      assert.notEqual(um.json.nao_entregue, true);
      await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'faz', cliente_id: 'tela-erro-interno-1' } });
      assert.equal(s.rAna.rec.inputs.length, 1);
    } finally { await s.fechar(); }
  }
  for (const falha of [{ status: 507, corpo: { success: false, error: 'x', code: 'FILA_NAO_GRAVADA' } }, { status: 503, corpo: { success: false, error: 'x', code: 'FILA_NAO_GRAVADA' } }, { status: 500, corpo: { success: false, error: 'x', code: 'NAO_ACORDOU' } }, { status: 413, corpo: { success: false, error: 'x' } }]) {
    const s = await colab.cenario({ runnerAna: { falhaInput: falha } });
    try {
      const r = await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'faz', cliente_id: 'tela-recusa-lista-1' } });
      assert.notEqual(r.json.codigo, 'ENTREGA_INCERTA', `${falha.status} ${falha.corpo.code}`);
      assert.equal(r.json.nao_entregue, true);
    } finally { await s.fechar(); }
  }
});

test('rodada 5, itens 2 e 3: só "nao_entregue" do Web vira "não foi enviada"; o resto é sem confirmação, e o reenvio sempre confirma com a chave original', () => {
  assert.match(FONTE, /const comprovada = !!\(e\.dados && e\.dados\.nao_entregue === true\);/);
  assert.match(FONTE, /if \(!comprovada && pendentes\.includes\(pend\)[^\n]*pend\.semConfirmacao = true;/);
  assert.match(FONTE, /if \(\(p\.semConfirmacao \|\| incertaAceita\) && !window\.confirm\(/);
});

test('rodada 5, item 4: no reinício, 5xx e 504 mantêm a trava e dão resultado incerto; só a recusa anterior à parada libera', async () => {
  const s = await colab.cenario({ runnerAna: { falhaReiniciar: { status: 500, corpo: { success: false, error: 'ERRO_INTERNO', code: 'ERRO_INTERNO' } } } });
  try {
    const a = await s.dono.post('/api/v1/agents/ana/reiniciar', { json: {} });
    assert.equal(a.status, 504);
    assert.equal(a.json.codigo, 'REINICIO_INCERTO');
    const b = await s.dono.post('/api/v1/agents/ana/reiniciar', { json: {} });
    assert.equal(b.status, 409, 'a trava segue');
    assert.equal(s.rAna.rec.reinicios, 1 - 1, 'o runner falso não conta a chamada que falhou');
  } finally { await s.fechar(); }
});

test('rodada 5, item 5: o botão da faixa mostra o mesmo texto de dispara(): "enviado" só no 202; incerto e em andamento levam a mensagem', () => {
  assert.match(FONTE, /return texto \? \{ incerto: true, mensagem: texto \} : \(d \|\| \{ ok: true \}\);/);
  assert.match(FONTE, /if \(emCurso\) return \{ incerto: true, mensagem:/);
});

test('rodada 5, item 6: o prazo de 10 min vale a cada pintura da faixa, sem sincronizar', () => {
  const agora = Date.now();
  const velho = { estado: 'enviada', msgId: 'm1', aceitoEm: agora - 11 * 60000, criadoEm: agora - 11 * 60000, ep: 100, comandoCru: false, casa: 'oi' };
  const c = montaTela({ atividadeFotoEm: agora, ultimoPulsoEm: agora, acompanhados: [velho] });
  c.window.atividadeFoto = foto({ estado: 'ocioso', vida: { situacao: 'ociosa' }, na_fila: [], digitacao_suspensa: false });
  c.pinta();
  assert.equal(c.atividadeEl.dataset.situacao, 'sem_inicio');
  assert.equal(c.faixaReiniciar.chamadas.at(-1).reiniciar, false);
});

test('rodada 5, item 7: o pedido na fila e a digitação parada têm prioridade sobre nao_respondeu e sobre o aviso de 10 min', () => {
  const T = Date.now();
  const f = (est, pendentes) => EA.decideFaixa({ est, streamAberto: true, jaConectou: true, fotoEm: T, ultimoPulsoEm: T, pendentes, agora: T, nome: 'Ana' });
  const falhou = { situacao: 'nao_respondeu', titulo: 'A última mensagem não foi respondida', detalhe: 'x' };
  const p = { estado: 'enviada', msgId: 'm9', criadoEm: T - 5000, aceitoEm: T - 5000 };
  assert.equal(f({ estado: 'ocioso', vida: falhou, na_fila: [{ msg: 'm9', em: 1 }], digitacao_suspensa: false }, [p]).situacao, 'na_fila');
  assert.equal(f({ estado: 'ocioso', vida: falhou, na_fila: [], digitacao_suspensa: true }, [p]).situacao, 'parada_ate_destravar');
  assert.equal(f({ estado: 'ocioso', vida: falhou, na_fila: [], digitacao_suspensa: false }, []).situacao, 'nao_respondeu', 'sem pedido novo, a falha do turno anterior aparece');
  const velho = Object.assign({}, p, { semInicio: true, aceitoEm: T - 700000 });
  assert.equal(f({ estado: 'ocioso', vida: { situacao: 'ociosa' }, na_fila: [], digitacao_suspensa: true }, [velho]).situacao, 'parada_ate_destravar');
  assert.equal(f({ estado: 'ocioso', vida: { situacao: 'ociosa' }, na_fila: [{ msg: 'm9', em: 1 }], digitacao_suspensa: false }, [velho]).situacao, 'na_fila');
});

test('rodada 5, item 8: entrega incerta chega ao onboarding como terceiro resultado e não reabilita o botão', () => {
  assert.match(FONTE, /avisaEntrega\(pend, 'incerto', e\.message\)/);
  assert.match(FONTE, /if \(ok === 'incerto'\) \{ e\.incerto = true; e\.reenviar = \(\) => reenviar\(pend\); \}/);
  const ONB = fs.readFileSync(path.join(PUBLICO, 'onboarding.js'), 'utf8');
  assert.match(ONB, /if \(!pedeReenvio\(teste, e\)\) teste\.disabled=false;/);
  assert.match(ONB, /if \(!pedeReenvio\(reparar, e\)\) reparar\.disabled=false;/);
  assert.match(ONB, /Pode ter chegado ao Admin\. Reenviar/);
});

// ---- rodada 6 ----

test('rodada 6, item 2: a dúvida é do pedido; uma recusa na tentativa seguinte não apaga "sem confirmação"', () => {
  const ini = FONTE.indexOf('function comecaTentativa(p) {');
  const corpo = FONTE.slice(ini, FONTE.indexOf('function marcaFalhou', ini));
  assert.doesNotMatch(corpo, /semConfirmacao\s*=\s*false/, 'comecaTentativa não zera a dúvida');
  // só o recibo válido (entregue) a desfaz
  const ent = FONTE.slice(FONTE.indexOf('function entregue(p, d) {'));
  assert.match(ent.slice(0, 400), /p\.semConfirmacao = false;/);
  // a recusa seguinte não vira "false" para o onboarding quando já havia dúvida
  assert.match(FONTE, /avisaEntrega\(pend, comprovada && !pend\.semConfirmacao \? false : 'incerto', e\.message\);/);
});

test('rodada 6, item 3: limite e sobrecarga mandam conferir a ação antes de repetir, sem "é só mandar de novo"', () => {
  const VA = fs.readFileSync(path.join(__dirname, '..', 'lib', 'vida-agente.js'), 'utf8');
  assert.doesNotMatch(VA, /é só mandar de novo|Tente de novo em instantes/);
  for (const cod of ['rate_limit', 'server_error', 'overloaded_error']) {
    const linha = VA.split('\n').find((l) => l.includes(`${cod}:`));
    assert.match(linha, /turno terminou sem resposta final/, cod);
    assert.match(linha, /confira se a ação já foi feita/, cod);
  }
});

test('rodada 6, item 4: 2xx do runner sem { success:true } no /send é incerto e preserva a chave; o navegador só aceita ok === true', async () => {
  for (const resposta of [{ status: 200, corpo: '<html>manutenção</html>' }, { status: 202, corpo: { enfileirado: true } }]) {
    const s = await colab.cenario({ runnerAna: { respostaInput: resposta } });
    try {
      const um = await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'faz', cliente_id: 'tela-sem-recibo-1' } });
      assert.equal(um.json.codigo, 'ENTREGA_INCERTA', JSON.stringify(resposta));
      assert.notEqual(um.json.nao_entregue, true);
      await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'faz', cliente_id: 'tela-sem-recibo-1' } });
      assert.equal(s.rAna.rec.inputs.length, 1, 'a chave foi preservada: um só input');
    } finally { await s.fechar(); }
  }
  assert.match(FONTE, /if \(!d \|\| typeof d !== 'object' \|\| d\.ok !== true\) \{\s*\n\s*const motivo = 'O servidor respondeu sem confirmar o envio/);
  assert.match(FONTE, /if \(!d \|\| d\.status !== 202 \|\| !d\.corpo \|\| d\.corpo\.ok !== true\) return enviado\('Não recebi a confirmação do pedido de reinício/);
});

test('rodada 6, item 5: no reinício, 404 e erro de intermediário (HTML) mantêm a trava e dão incerto; a recusa reconhecida libera', async () => {
  for (const falha of [{ status: 404, corpo: '<html>404</html>' }, { status: 502, corpo: '<html>bad gateway</html>' }, { status: 400, corpo: { error: 'sem success' } }]) {
    const s = await colab.cenario({ runnerAna: { falhaReiniciar: falha } });
    try {
      const a = await s.dono.post('/api/v1/agents/ana/reiniciar', { json: {} });
      assert.equal(a.status, 504, JSON.stringify(falha));
      assert.equal(a.json.codigo, 'REINICIO_INCERTO');
      assert.notEqual(a.json.nao_reiniciado, true);
      const b = await s.dono.post('/api/v1/agents/ana/reiniciar', { json: {} });
      assert.equal(b.status, 409, 'a trava segue');
    } finally { await s.fechar(); }
  }
  const s = await colab.cenario({ runnerAna: { falhaReiniciar: { status: 409, corpo: { success: false, error: 'ocupado' } } } });
  try {
    const a = await s.dono.post('/api/v1/agents/ana/reiniciar', { json: {} });
    assert.equal(a.json.nao_reiniciado, true);
    const b = await s.dono.post('/api/v1/agents/ana/reiniciar', { json: {} });
    assert.notEqual(b.json.codigo, 'REINICIO_EM_ANDAMENTO', 'a recusa reconhecida liberou a trava');
  } finally { await s.fechar(); }
  // no navegador, "Tentar de novo" só com a marca do Web ou recusa de acesso
  assert.match(FONTE, /const recusado = \(e\.dados && e\.dados\.nao_reiniciado === true\) \|\| \[401, 403, 423\]\.includes\(e\.status\);/);
});

test('rodada 6, itens 6 e 8: só ok === true marca o visual e o onboarding; incerto e descarte não são sucesso', () => {
  assert.match(FONTE, /if \(ok === true\) enviaAoVisual\(alvo, \{ tipo: 'pergunta-ok', id \}\);/);
  assert.doesNotMatch(FONTE, /\n\s*if \(ok\) enviaAoVisual/);
  // /send com entrega_incerta: o onboarding recebe 'incerto' (nunca true) e o balão aceito pode ser reenviado com confirmação
  assert.match(FONTE, /const certa = d\.entrega_incerta !== true;/);
  assert.match(FONTE, /avisaEntrega\(pend, certa \? true : 'incerto'/);
  assert.match(FONTE, /const incertaAceita = p\.estado === 'enviada' && p\.incerta === true;/);
  assert.match(FONTE, /return p\.descartado \? 'descartado' : true;/);
  assert.match(FONTE, /function descartar\(p\) \{\n  p\.descartado = true;/);
  const ONB = fs.readFileSync(path.join(PUBLICO, 'onboarding.js'), 'utf8');
  assert.match(ONB, /if \(chegou === true\) botao\.textContent = 'Avisei o Admin\. Aguarde\.'/);
});

test('rodada 6, item 7: o acompanhamento é reconciliado ao ser registrado e depois do /messages', () => {
  const ent = FONTE.slice(FONTE.indexOf('function entregue(p, d) {'));
  assert.match(ent.slice(0, 1800), /limpaPendentes\(\);\s*render\(\);[^]*acompanhadosSincroniza\(\);\s*pintaAtividade\(\);\s*return true;/);
  assert.match(FONTE, /carregouUmaVez = true;\n    limpaPendentes\(\);\n    render\(\);\n    acompanhadosSincroniza\(\);/);
});

// ---- rodada 7 ----

function montaEnvio(erroDaApi) {
  const ini = FONTE.indexOf('function comecaTentativa(p) {');
  const fim = FONTE.indexOf('/* Reenviar: antes confere');
  const trecho = FONTE.slice(ini, fim);
  const reg = { descartes: [], avisos: [], logins: 0, erros: [] };
  const ctx = {
    console, Date, Math, Promise, pendentes: [], acompanhados: [], reg, API: '/api/x', lerRespostas: false, esperando: false,
    btnEnviar: {}, btnAnexo: {}, entrada: { value: '' }, ajustaCampo() {}, render() {}, pintaAtividade() {}, setEstado() {},
    mostraErro(m) { reg.erros.push(m); }, limpaPendentes() {}, acompanhadosSincroniza() {}, atvAgoraMs: () => 0, esperaResposta: async () => {},
    leAbreAoRecusar() { reg.logins += 1; }, descartar(p) { reg.descartes.push(p); ctx.pendentes = ctx.pendentes.filter((x) => x !== p); },
    api: async () => { throw erroDaApi; }, novoClienteId: () => 'nova',
  };
  vm.createContext(ctx);
  vm.runInContext(trecho + '\nthis.manda = mandaTexto;', ctx);
  return ctx;
}
function erroApi(codigo, extra) { return Object.assign(new Error('recusa ' + codigo), { codigo, status: 409, dados: { codigo } }, extra || {}); }

test('rodada 7, item 1 (vm): com semConfirmacao, PERGUNTA_PENDENTE e LOGIN_EXPIRADO não descartam o balão nem devolvem o texto, e comunicam incerto', async () => {
  for (const codigo of ['PERGUNTA_PENDENTE', 'LOGIN_EXPIRADO', 'COMANDO_INVALIDO']) {
    const ctx = montaEnvio(erroApi(codigo));
    const resultados = [];
    const pend = { n: 1, texto: 'faz', cid: 'orig', tentativa: 0, estado: 'falhou', semConfirmacao: true, aoEntregar: (ok) => resultados.push(ok) };
    ctx.pendentes.push(pend);
    const r = await ctx.manda(pend);
    assert.equal(r, false, codigo);
    assert.deepEqual(resultados, ['incerto'], codigo);
    assert.equal(ctx.reg.descartes.length, 0, codigo + ': não descartou');
    assert.equal(ctx.entrada.value, '', codigo + ': o texto não voltou ao campo');
    assert.ok(ctx.pendentes.includes(pend));
    assert.equal(pend.estado, 'falhou');
    assert.equal(pend.semConfirmacao, true, 'a dúvida segue');
    assert.equal(pend.cid, 'orig', 'a chave original segue');
    assert.equal(ctx.reg.logins, codigo === 'LOGIN_EXPIRADO' ? 1 : 0);
  }
  // sem dúvida anterior, o comportamento de antes se mantém (PERGUNTA_PENDENTE devolve o texto ao campo)
  const ctx = montaEnvio(erroApi('PERGUNTA_PENDENTE'));
  const pend = { n: 2, texto: 'oi', cid: 'c', tentativa: 0, estado: 'enviando', semConfirmacao: false, aoEntregar: () => {} };
  ctx.pendentes.push(pend);
  await ctx.manda(pend);
  assert.equal(ctx.reg.descartes.length, 1);
});

test('rodada 7, item 3: JSON com success/ok mas sem o recibo específico da operação é incerto (envio e reinício)', async () => {
  for (const resposta of [{ status: 200, corpo: { success: true } }, { status: 202, corpo: { success: true, data: { aguardando: 'idle' } } }]) {
    const s = await colab.cenario({ runnerAna: { respostaInput: resposta } });
    try {
      const r = await s.dono.post('/api/v1/agents/ana/send', { json: { text: 'faz', cliente_id: 'tela-recibo-especifico-1' } });
      assert.equal(r.json.codigo, 'ENTREGA_INCERTA', JSON.stringify(resposta));
    } finally { await s.fechar(); }
  }
  const bom = await colab.cenario({ runnerAna: { respostaInput: { status: 202, corpo: { success: true, data: { enviado: true } } } } });
  try {
    const r = await bom.dono.post('/api/v1/agents/ana/send', { json: { text: 'faz', cliente_id: 'tela-recibo-especifico-2' } });
    assert.equal(r.status, 200, r.texto);
    assert.equal(r.json.ok, true);
  } finally { await bom.fechar(); }
  // reinício: 200 com { ok:true } não é o 202 do runner
  const s = await colab.cenario({ runnerAna: { falhaReiniciar: { status: 200, corpo: { ok: true } } } });
  try {
    const a = await s.dono.post('/api/v1/agents/ana/reiniciar', { json: {} });
    assert.equal(a.status, 504);
    assert.equal(a.json.codigo, 'REINICIO_INCERTO');
  } finally { await s.fechar(); }
  // o navegador preserva o status e só aceita 202 com ok === true
  assert.match(FONTE, /comStatus: true/);
  assert.match(FONTE, /d\.status !== 202 \|\| !d\.corpo \|\| d\.corpo\.ok !== true/);
});

test('rodada 7, item 4 (vm): ENTREGA_INCERTA repetido liga a ação "nova mensagem", que é a única a trocar a chave', async () => {
  const ctx = montaEnvio(erroApi('ENTREGA_INCERTA', { status: 502, dados: { codigo: 'ENTREGA_INCERTA', repetido: true } }));
  const pend = { n: 1, texto: 'faz', cid: 'orig', tentativa: 0, estado: 'falhou', semConfirmacao: true, aoEntregar: () => {} };
  ctx.pendentes.push(pend);
  await ctx.manda(pend);
  assert.equal(pend.repetidoIncerto, true);
  assert.equal(pend.cid, 'orig');
  assert.match(FONTE, /p\.semConfirmacao && p\.repetidoIncerto \? `<button class="mini novachave"/);
  assert.match(FONTE, /Enviar de novo como nova mensagem/);
  assert.match(FONTE, /bt\.classList\.contains\('novachave'\)\) enviarComoNova\(p\)/);
});

test('rodada 7, item 5: o reinício da faixa leva condicao e o Web recusa com 409 se o agente já está trabalhando; o menu segue como antes', async () => {
  const a = await colab.cenario({ runnerAna: { status: 'working' } });
  try {
    const r = await a.dono.post('/api/v1/agents/ana/reiniciar', { json: { condicao: 'sem_inicio' } });
    assert.equal(r.status, 409);
    assert.equal(r.json.codigo, 'AGENTE_COMECOU');
    assert.match(r.json.erro, /não reiniciei/);
    assert.equal(a.rAna.rec.reinicios, 0);
    const livre = await a.dono.post('/api/v1/agents/ana/reiniciar', { json: {} });
    assert.equal(livre.status, 202, 'a trava foi liberada e o menu (sem condição) reinicia');
  } finally { await a.fechar(); }
  const b = await colab.cenario({ runnerAna: { status: 'idle' } });
  try {
    const r = await b.dono.post('/api/v1/agents/ana/reiniciar', { json: { condicao: 'sem_inicio' } });
    assert.equal(r.status, 202, r.texto);
  } finally { await b.fechar(); }
  const T = Date.now();
  const dec = EA.decideFaixa({ est: { estado: 'ocioso', vida: { situacao: 'ociosa' }, na_fila: [], digitacao_suspensa: false }, streamAberto: true, jaConectou: true, fotoEm: T, ultimoPulsoEm: T, agora: T, nome: 'Ana',
    pendentes: [{ estado: 'enviada', msgId: 'm1', aceitoEm: T - 61000, criadoEm: T - 61000 }] });
  assert.equal(dec.reiniciar, true);
  assert.equal(dec.condicao, 'sem_inicio');
  assert.match(FONTE, /body: condicao \? \{ condicao \} : \{\}/);
  assert.match(FONTE, /if \(e\.codigo === 'AGENTE_COMECOU'\) return enviado\(e\.message\)/);
});

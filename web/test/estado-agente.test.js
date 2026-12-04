'use strict';
// A faixa depois de enviar (web/public/estado-agente.js): primeiro a decisão de hoje, que esconde a faixa em
// cada causa, depois a nova decisão.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { decideFaixa, montaReiniciar } = require('../public/estado-agente');
const { vidaDoAgente } = require('../lib/vida-agente');

const T = 1_800_000_000_000;
const NOME = 'Ana';

// Cópia da decisão de web/public/conversa.js, pintaAtividade(): `est.estado !== 'ocioso' && streamAberto`.
const decisaoDeHoje = (est, streamAberto) => !!est && est.estado !== 'ocioso' && streamAberto;

const ocioso = (extra) => Object.assign({ estado: 'ocioso', acao: null, alerta: null, desde: null, na_fila: [], digitacao_suspensa: false }, extra);
const comVida = (estado, ag) => vidaDoAgente({ nome: NOME, tipo: 'agente', provedor: 'claude' }, { ok: true, estado }, T);
const enviada = (extra) => Object.assign({ estado: 'enviada', criadoEm: T - 2000, msgId: 'm1', texto: 'oi' }, extra);
const faixa = (o) => decideFaixa(Object.assign({ est: null, streamAberto: true, fotoEm: T - 500, ultimoPulsoEm: T - 500, pendentes: [], agora: T, nome: NOME }, o));

test('(a) hoje: entre o envio e o hook o runner diz ocioso e a faixa some; agora diz "Recebida"', () => {
  const est = ocioso();
  assert.equal(decisaoDeHoje(est, true), false);
  const f = faixa({ est, pendentes: [enviada()] });
  assert.equal(f.mostra, true);
  assert.equal(f.nome, 'Recebida, Ana vai começar');
  assert.equal(f.reiniciar, false);
});

test('(a) a vigia do Enter (até ~75 s): passou de 60 s sem começar e sem fila vira aviso com o botão', () => {
  const est = ocioso();
  const f = faixa({ est, pendentes: [enviada({ criadoEm: T - 61_000 })] });
  assert.equal(f.nome, 'Ana ainda não começou a responder');
  assert.equal(f.reiniciar, true);
  assert.equal(f.classe, 'atv-alerta');
  assert.equal(faixa({ est, pendentes: [enviada({ criadoEm: T - 59_000 })] }).nome, 'Recebida, Ana vai começar');
  // as outras mensagens recentes não escondem a mais antiga
  const duas = faixa({ est, pendentes: [enviada({ criadoEm: T - 70_000, msgId: 'a' }), enviada({ criadoEm: T - 1000, msgId: 'b' })] });
  assert.equal(duas.reiniciar, true);
});

test('na fila: por p.fila ou pela lista do agente, nunca com botão', () => {
  const porLocal = faixa({ est: ocioso(), pendentes: [enviada({ fila: 'resposta', criadoEm: T - 90_000 })] });
  assert.equal(porLocal.nome, 'Na fila');
  assert.equal(porLocal.reiniciar, false);
  const porLista = faixa({ est: ocioso({ na_fila: [{ em: T, msg: 'm1' }] }), pendentes: [enviada({ criadoEm: T - 90_000 })] });
  assert.equal(porLista.nome, 'Na fila');
});

test('a mensagem que já tem cópia na conversa não conta como recebida', () => {
  assert.equal(faixa({ est: ocioso(), pendentes: [enviada({ copia: true })] }).mostra, false);
  assert.equal(faixa({ est: ocioso(), pendentes: [{ estado: 'enviando', criadoEm: T - 100, copia: true }] }).mostra, false);
});

test('(b) hoje: stream fechado esconde a faixa; agora mostra "Sem conexão" e nunca "pronto"', () => {
  const est = { estado: 'trabalhando', acao: 'Bash', alerta: null };
  assert.equal(decisaoDeHoje(est, false), false);
  const f = faixa({ est, streamAberto: false });
  assert.equal(f.mostra, true);
  assert.equal(f.nome, 'Sem conexão com o painel, reconectando');
  assert.equal(f.reiniciar, false);
  assert.equal(faixa({ est: ocioso(), streamAberto: false }).nome, 'Sem conexão com o painel, reconectando');
  // antes da primeira foto não há o que dizer: a tela mostra "conectando…" no cabeçalho
  assert.equal(faixa({ est: null, fotoEm: null, ultimoPulsoEm: null, streamAberto: false }).mostra, false);
});

test('(c) hoje: conexão meio aberta (o ping é comentário) mantém a foto velha; agora 40 s sem pulso é sem conexão', () => {
  const est = { estado: 'trabalhando', acao: 'Bash', alerta: null };
  assert.equal(decisaoDeHoje(est, true), true, 'hoje a foto de 5 min atrás ainda pinta "trabalhando"');
  const velha = faixa({ est, streamAberto: true, fotoEm: T - 300_000, ultimoPulsoEm: T - 41_000 });
  assert.equal(velha.nome, 'Sem conexão com o painel, reconectando');
  const viva = faixa({ est, streamAberto: true, fotoEm: T - 300_000, ultimoPulsoEm: T - 39_000 });
  assert.equal(viva.padrao, true);
  // servidor antigo, que não manda pulso: não acusa conexão morta por falta dele
  assert.equal(faixa({ est, streamAberto: true, fotoEm: T - 300_000, ultimoPulsoEm: null }).padrao, true);
});

test('(d) hoje: spawning e resumable caem no ramo genérico; agora cada um tem a sua faixa', () => {
  const lig = comVida({ status: 'spawning', statusReason: 'runner:resume' });
  const estLig = { estado: 'sem_sinal', alerta: null, motivo: 'genérico', vida: lig };
  assert.equal(decisaoDeHoje(estLig, true), true, 'hoje aparece, mas com o texto genérico do sem_sinal');
  const f = faixa({ est: estLig });
  assert.equal(f.nome, 'Retomando a conversa de Ana');
  assert.equal(f.classe, 'atv-cinza');
  const susp = comVida({ status: 'resumable' });
  const g = faixa({ est: { estado: 'sem_sinal', alerta: null, vida: susp } });
  assert.equal(g.nome, 'A sessão de Ana está parada');
  assert.equal(g.reiniciar, true);
});

test('(e) hoje: StopFailure volta a ocioso em silêncio; agora avisa que a última mensagem não foi respondida, sem botão', () => {
  const vida = comVida({ status: 'idle', statusReason: 'hook:StopFailure rate_limit', hookActive: true });
  const est = ocioso({ vida });
  assert.equal(decisaoDeHoje(est, true), false);
  const f = faixa({ est });
  assert.equal(f.mostra, true);
  assert.equal(f.nome, 'A última mensagem não foi respondida');
  assert.match(f.acao, /limite de uso da assinatura/);
  assert.equal(f.reiniciar, false);
});

test('(f) hoje: ocioso por boot-timer é "ocioso"; agora é "ainda não confirmei"', () => {
  const vida = comVida({ status: 'idle', statusReason: 'runner:boot-timer 8s', hookActive: false });
  const est = ocioso({ vida });
  assert.equal(decisaoDeHoje(est, true), false);
  const f = faixa({ est });
  assert.equal(f.mostra, true);
  assert.equal(f.nome, 'Ainda não confirmei se Ana está pronto');
  assert.equal(f.classe, 'atv-cinza');
});

test('queda: contagem regressiva a partir da foto, botão; desistiu: botão; congelou: botão', () => {
  const vida = comVida({ status: 'stopped', vida: { situacao: 'esperando', causa: 'caiu', tentativas: 0, maximo: 3, proximaEm: T + 10_000 } });
  assert.equal(vida.proxima_em, 10);
  const est = { estado: 'sem_sinal', alerta: null, vida };
  assert.equal(faixa({ est, fotoEm: T - 3000, ultimoPulsoEm: T - 500 }).nome, 'A sessão de Ana caiu e vai reiniciar em 7 s');
  const f = faixa({ est, fotoEm: T - 30_000, ultimoPulsoEm: T - 500 });
  assert.equal(f.nome, 'A sessão de Ana caiu e vai reiniciar em 0 s');
  assert.equal(f.reiniciar, true);
  const des = faixa({ est: { estado: 'sem_sinal', vida: comVida({ status: 'errored', vida: { situacao: 'desistiu', causa: 'caiu', tentativas: 3, maximo: 3 } }) } });
  assert.equal(des.nome, 'A sessão de Ana parou');
  assert.equal(des.reiniciar, true);
  assert.equal(des.classe, 'atv-erro');
  const con = faixa({ est: { estado: 'trabalhando', vida: comVida({ status: 'idle', vida: { situacao: 'congelado', causa: 'congelado' } }) } });
  assert.equal(con.nome, 'A sessão de Ana congelou');
  assert.equal(con.reiniciar, true);
});

test('trabalhando, esperando você e login seguem na faixa de trabalho de sempre', () => {
  const trab = { estado: 'trabalhando', acao: 'Bash', alerta: null, vida: comVida({ status: 'working' }) };
  assert.deepEqual([faixa({ est: trab }).mostra, faixa({ est: trab }).padrao], [true, true]);
  const perm = { estado: 'trabalhando', alerta: 'permissao', vida: comVida({ status: 'waiting_input', motivo: 'permissao' }) };
  assert.equal(faixa({ est: perm }).padrao, true);
  // servidor antigo, sem vida: o que não é ocioso continua com a faixa de sempre
  assert.equal(faixa({ est: { estado: 'sem_sinal', alerta: 'sem_login' } }).padrao, true);
  // trabalhando com mensagem recebida: a faixa é a de trabalho, não "Recebida"
  assert.equal(faixa({ est: trab, pendentes: [enviada()] }).padrao, true);
});

test('ocioso de verdade e sem nada em voo: a faixa fica escondida', () => {
  const vida = comVida({ status: 'idle', statusReason: 'hook:Stop', hookActive: true });
  assert.equal(faixa({ est: ocioso({ vida }) }).mostra, false);
  assert.equal(faixa({ est: ocioso() }).mostra, false);
});

test('"Não chegou" só para falha comprovada; retido incerto e entrega incerta são "sem confirmação de entrega"', () => {
  const incerto = faixa({ est: ocioso({ retidos: [{ id: 'r1', em: T - 5000, msg: 'm9', chegou: 'incerto', texto: 'conteúdo secreto' }] }) });
  assert.equal(incerto.nome, '1 mensagem sem confirmação de entrega');
  assert.equal(incerto.reiniciar, false);
  assert.ok(!/secreto/.test(JSON.stringify(incerto)));
  const nao = faixa({ est: ocioso({ retidos: [{ id: 'r1', msg: 'm9', chegou: 'nao' }] }) });
  assert.equal(nao.nome, '1 mensagem não chegou');
  assert.equal(faixa({ est: ocioso({ retidos: 2 }) }).nome, '2 mensagens sem confirmação de entrega');
  assert.equal(faixa({ est: ocioso({ retidos: [] }) }).mostra, false);
  assert.equal(faixa({ est: ocioso({ digitacao_suspensa: true }) }).mostra, false, 'o aviso de digitação suspensa é da bolha');
  // o balão que falhou e o retido da mesma mensagem não contam duas vezes
  const dup = faixa({ est: ocioso({ retidos: [{ id: 'r1', msg: 'm1', chegou: 'nao' }] }), pendentes: [{ estado: 'falhou', msgId: 'm1' }, { estado: 'falhou', msgId: 'm2' }] });
  assert.equal(dup.nome, '2 mensagens não chegaram');
  // /send com entrega_incerta: não é "recebida" nem "não chegou"
  const via = faixa({ est: ocioso(), pendentes: [enviada({ incerta: true })] });
  assert.equal(via.nome, '1 mensagem sem confirmação de entrega');
  assert.equal(via.situacao, 'sem_confirmacao');
});

test('a conexão vence tudo: com a queda na foto e sem pulso, o aviso é de conexão', () => {
  const est = { estado: 'sem_sinal', vida: comVida({ status: 'errored', vida: { situacao: 'desistiu', causa: 'caiu' } }) };
  assert.equal(faixa({ est, fotoEm: T - 60_000, ultimoPulsoEm: T - 60_000 }).nome, 'Sem conexão com o painel, reconectando');
});

test('(4) comando cru vem do servidor (entregue_como): sem id ou marcado cru não vira "não começou"; texto com "/" entregue como envelope é mensagem', () => {
  const velho = T - 120_000;
  for (const p of [enviada({ criadoEm: velho, msgId: null, texto: '/context' }), enviada({ criadoEm: velho, comandoCru: true })]) {
    const f = faixa({ est: ocioso(), pendentes: [p] });
    assert.equal(f.mostra, false, JSON.stringify(p));
    assert.equal(f.reiniciar, false);
  }
  const envelope = faixa({ est: ocioso(), pendentes: [enviada({ criadoEm: velho, texto: '//texto com barra' })] });
  assert.equal(envelope.reiniciar, true, 'um texto que só começa por barra mas tem id e não é cru é mensagem');
  const junto = faixa({ est: ocioso(), pendentes: [enviada({ criadoEm: velho, msgId: null, texto: '/context' }), enviada({ criadoEm: velho })] });
  assert.equal(junto.reiniciar, true);
});

test('os 60 s contam do aceite da tentativa corrente, e a falha local aparece mesmo sem foto', () => {
  const reenvio = faixa({ est: ocioso(), pendentes: [enviada({ criadoEm: T - 600_000, aceitoEm: T - 1000 })] });
  assert.equal(reenvio.nome, 'Recebida, Ana vai começar');
  assert.equal(reenvio.reiniciar, false);
  const semFoto = faixa({ est: null, pendentes: [{ estado: 'falhou', msgId: null, criadoEm: T - 1000 }] });
  assert.equal(semFoto.mostra, true);
  assert.equal(semFoto.nome, '1 mensagem não chegou');
});

test('pedido na fila atrás de outro: "Na fila" antes de "trabalhando"; com a digitação suspensa, "parada até destravar"', () => {
  const trab = { estado: 'trabalhando', acao: 'Bash', alerta: null, vida: { situacao: 'trabalhando' } };
  const naFila = faixa({ est: { ...trab, na_fila: [{ msg: 'm1', em: T }] }, pendentes: [enviada()] });
  assert.equal(naFila.nome, 'Na fila');
  assert.equal(naFila.padrao, false);
  const parada = faixa({ est: { ...trab, na_fila: [{ msg: 'm1', em: T }], digitacao_suspensa: true }, pendentes: [enviada()] });
  assert.equal(parada.nome, 'Na fila, parada até destravar');
  // o pedido que não está na fila é o do turno corrente: faixa de trabalho
  assert.equal(faixa({ est: trab, pendentes: [enviada()] }).padrao, true);
  const ociosaParada = faixa({ est: ocioso({ digitacao_suspensa: true }), pendentes: [enviada()] });
  assert.equal(ociosaParada.nome, 'Parada até destravar');
});

test('servidor antigo (sem pulso anunciado): ultimoPulsoEm nulo nunca vira "sem conexão"; foto invalidada com conexão já feita mostra a queda', () => {
  const est = { estado: 'trabalhando', acao: 'Bash', alerta: null };
  assert.equal(faixa({ est, fotoEm: T - 300_000, ultimoPulsoEm: null }).padrao, true);
  const queda = decideFaixa({ est: null, streamAberto: false, jaConectou: true, fotoEm: null, ultimoPulsoEm: null, pendentes: [], agora: T, nome: NOME });
  assert.equal(queda.situacao, 'sem_conexao');
  assert.equal(decideFaixa({ est: null, streamAberto: true, jaConectou: true, fotoEm: null, ultimoPulsoEm: null, pendentes: [], agora: T, nome: NOME }).mostra, false);
});

test('o texto da região de leitor de tela não leva os segundos da contagem', () => {
  const est = { estado: 'sem_sinal', vida: { situacao: 'reiniciando', titulo: 'A sessão de Ana caiu e vai reiniciar', detalhe: 'x', pode_reiniciar: true, proxima_em: 20 } };
  const f = faixa({ est, fotoEm: T - 5000, ultimoPulsoEm: T - 5000 });
  assert.match(f.nome, / em 15 s$/);
  assert.equal(f.anuncio, 'A sessão de Ana caiu e vai reiniciar');
  assert.equal(faixa({ est: { estado: 'trabalhando', vida: { situacao: 'trabalhando' } } }).anuncio, '');
});

test('(5) depois de enviar sempre há estado: sem foto ou sem stream é "Conferindo", nunca escondida', () => {
  const conf = faixa({ est: null, fotoEm: null, ultimoPulsoEm: null, pendentes: [enviada()] });
  assert.equal(conf.mostra, true);
  assert.equal(conf.nome, 'Conferindo Ana');
  const semStream = faixa({ est: null, fotoEm: null, ultimoPulsoEm: null, streamAberto: false, pendentes: [{ estado: 'enviando', criadoEm: T }] });
  assert.equal(semStream.nome, 'Conferindo Ana');
  assert.equal(faixa({ est: null, pendentes: [] }).mostra, false);
  // com foto e stream fechado, é sem conexão
  assert.equal(faixa({ est: ocioso(), streamAberto: false, pendentes: [enviada()] }).nome, 'Sem conexão com o painel, reconectando');
  const env = faixa({ est: ocioso(), pendentes: [{ estado: 'enviando', criadoEm: T - 500 }] });
  assert.equal(env.nome, 'Enviando');
  assert.equal(env.reiniciar, false);
});

// ── botão "Reiniciar o agente" ─────────────────────────────────────────────
function elemento(tag) {
  const ouvintes = {};
  const e = {
    tag, className: '', textContent: '', hidden: false, disabled: false, title: '', filhos: [], atributos: {}, focado: 0,
    append(...fs) { this.filhos.push(...fs); }, appendChild(f) { this.filhos.push(f); },
    setAttribute(k, v) { this.atributos[k] = v; }, addEventListener(n, fn) { ouvintes[n] = fn; },
    focus() { this.focado++; },
    async clica() { await ouvintes.click({ stopPropagation() {} }); },
  };
  return e;
}
const doc = { createElement: elemento };
function monta(reinicia) {
  const el = elemento('div');
  const c = montaReiniciar(el, { nome: NOME, reinicia, doc });
  const caixa = el.filhos[0];
  const [abre, confirma, resultado] = caixa.filhos;
  const [pergunta, sim, nao] = confirma.filhos;
  return { c, caixa, abre, confirma, resultado, sim, nao, pergunta };
}

test('botão: só aparece quando a decisão pede; confirmação curta; foco; alvo de toque', async () => {
  let chamadas = 0;
  const m = monta(async () => { chamadas++; });
  assert.equal(m.caixa.hidden, true);
  m.c.atualiza({ mostra: true, reiniciar: true });
  assert.equal(m.caixa.hidden, false);
  assert.equal(m.abre.textContent, 'Reiniciar o agente');
  await m.abre.clica();
  assert.equal(chamadas, 0, 'abrir não reinicia');
  assert.equal(m.confirma.hidden, false);
  assert.equal(m.abre.hidden, true);
  assert.equal(m.nao.focado, 1, 'o foco vai para o Cancelar');
  await m.nao.clica();
  assert.equal(m.confirma.hidden, true);
  assert.equal(m.abre.focado, 1);
  assert.equal(chamadas, 0);
  m.c.atualiza({ mostra: true, reiniciar: false });
  assert.equal(m.caixa.hidden, true);
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'estado-agente.css'), 'utf8');
  assert.match(css, /\.atv-reiniciar\{[^}]*min-height:32px/);
});

test('botão: desabilita enquanto corre, não dispara duas vezes e mostra o resultado', async () => {
  let solta; let chamadas = 0;
  const m = monta(() => new Promise((r) => { chamadas++; solta = r; }));
  m.c.atualiza({ mostra: true, reiniciar: true });
  await m.abre.clica();
  const voo = m.sim.clica();
  assert.equal(m.sim.disabled, true);
  assert.equal(m.nao.disabled, true);
  assert.equal(m.sim.textContent, 'Reiniciando…');
  await m.sim.clica();
  assert.equal(chamadas, 1, 'segundo toque no meio do voo não reinicia de novo');
  m.c.atualiza({ mostra: true, reiniciar: false });
  assert.equal(m.caixa.hidden, false, 'a caixa não some no meio do pedido');
  solta();
  await voo;
  assert.equal(m.sim.disabled, false);
  assert.match(m.resultado.textContent, /Pedi o reinício de Ana/);
  assert.equal(m.resultado.hidden, false);
  assert.equal(m.resultado.atributos.role, 'status');
});

test('botão: falha do pedido aparece com a causa, sem esconder', async () => {
  const m = monta(async () => { throw new Error('O runner de Ana não reiniciou a sessão: ocupado'); });
  m.c.atualiza({ mostra: true, reiniciar: true });
  await m.abre.clica();
  await m.sim.clica();
  assert.match(m.resultado.textContent, /Não consegui pedir o reinício de Ana: O runner de Ana não reiniciou a sessão: ocupado\./);
  assert.equal(m.sim.disabled, false);
});

test('conversa.html e sw.js carregam o estado-agente antes do conversa.js', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'conversa.html'), 'utf8');
  assert.ok(html.indexOf('/estado-agente.js') > 0 && html.indexOf('/estado-agente.js') < html.indexOf('/conversa.js'));
  assert.match(html, /href="\/estado-agente\.css"/);
  const sw = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
  assert.match(sw, /'\/estado-agente\.js'/);
  assert.match(sw, /'\/estado-agente\.css'/);
});

test('botão (item 11): a confirmação diz que o agente tenta retomar e o resultado usa o modo devolvido', async () => {
  const m = monta(async () => ({ ok: true, modo: 'retomar' }));
  assert.doesNotMatch(m.pergunta.textContent, /continua de onde estava/);
  assert.match(m.pergunta.textContent, /tenta retomar a conversa/);
  assert.doesNotMatch(m.abre.title, /continua de onde estava/);
  m.c.atualiza({ mostra: true, reiniciar: true });
  await m.abre.clica();
  await m.sim.clica();
  assert.doesNotMatch(m.resultado.textContent, /conversa nova/);
  const n = monta(async () => ({ ok: true, modo: 'nova' }));
  n.c.atualiza({ mostra: true, reiniciar: true });
  await n.abre.clica();
  await n.sim.clica();
  assert.match(n.resultado.textContent, /vai tentar abrir uma sessão nova/);
  assert.doesNotMatch(n.resultado.textContent, /abriu uma conversa nova/, 'o aceite não afirma que abriu');
});

test('item 6: o colaborador (sem fila nem digitação à vista) não recebe oferta de reinício aos 60 s, só "aguardando confirmação"', () => {
  const est = { estado: 'ocioso', acao: null, alerta: null, desde: null };
  const f = faixa({ est, pendentes: [enviada({ criadoEm: T - 61_000 })] });
  assert.equal(f.reiniciar, false);
  assert.equal(f.situacao, 'aguardando_confirmacao');
  assert.match(f.nome, /Aguardando confirmação de que Ana começou/);
  // com a fila e a digitação à vista a decisão de antes vale
  assert.equal(faixa({ est: Object.assign({}, est, { na_fila: [], digitacao_suspensa: false }), pendentes: [enviada({ criadoEm: T - 61_000 })] }).reiniciar, true);
});

'use strict';
// Usabilidade da conversa (05/12/2026): erro de entrega sem login, Parar, alertas, barra de atividade,
// hora local. As funções puras de conversa.js são recortadas do arquivo real e rodam em vm.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { subirWeb, pastaTemp } = require('./ajuda');
const { criarRunnerFalso } = require('./runner-falso');

const FONTE = fs.readFileSync(path.join(__dirname, '../public/conversa.js'), 'utf8');
const HTML = fs.readFileSync(path.join(__dirname, '../public/conversa.html'), 'utf8');
const CSS = fs.readFileSync(path.join(__dirname, '../public/conversa.css'), 'utf8');

/** Recorta `function nome(...) { ... }` de nível raiz (termina em "\n}\n"). */
function funcao(nome) {
  let i = FONTE.indexOf('\nfunction ' + nome + '(');
  if (i < 0) i = FONTE.indexOf('\nasync function ' + nome + '(');
  assert.ok(i >= 0, 'função ' + nome + ' não encontrada');
  const f = FONTE.indexOf('\n}\n', i);
  return FONTE.slice(i, f + 3);
}
function carrega(nomes, extra) {
  const ctx = Object.assign({ console }, extra || {});
  vm.createContext(ctx);
  vm.runInContext(nomes.map(funcao).join('\n'), ctx);
  return ctx;
}

// ── F: ferramentas em palavras de gente ──────────────────────────────────────
test('atvAcaoGente traduz as ferramentas do Claude e do Codex', () => {
  const { atvAcaoGente } = carrega(['atvAcaoGente']);
  const casos = {
    Bash: 'rodando um comando', shell: 'rodando um comando', exec_command: 'rodando um comando', local_shell: 'rodando um comando',
    Read: 'lendo arquivos', Glob: 'lendo arquivos', Grep: 'lendo arquivos',
    Edit: 'escrevendo', Write: 'escrevendo', MultiEdit: 'escrevendo', apply_patch: 'escrevendo',
    WebFetch: 'pesquisando na internet', WebSearch: 'pesquisando na internet', web_search: 'pesquisando na internet',
    Task: 'pedindo ajuda a um ajudante', Agent: 'pedindo ajuda a um ajudante',
    TodoWrite: 'organizando as tarefas', update_plan: 'organizando as tarefas',
    mcp__loja__lista: 'usando uma conexão',
    FerramentaNova: 'trabalhando', '': 'trabalhando', pensando: 'pensando',
  };
  for (const [k, v] of Object.entries(casos)) assert.equal(atvAcaoGente(k), v, k);
  assert.equal(atvAcaoGente(null), 'trabalhando');
  assert.equal(atvAcaoGente(undefined), 'trabalhando');
});

// ── H e I ─────────────────────────────────────────────────────────────────────
test('conversa vazia sem artigo antes do nome e dica de comandos escondida no celular', () => {
  assert.match(FONTE, /<b>\$\{esc\(AGENTE\.nome\)\} está acordando/);
  assert.doesNotMatch(FONTE, /O \$\{esc\(AGENTE\.nome\)\}/);
  assert.match(CSS, /@media \(max-width:899px\)\{#avisoAdmin\{display:none\}\}/);
});

// ── C e D: o botão do agente com o nome, aviso curto que some ────────────────
test('Parar: o botão do agente leva o nome, no celular também, e o aviso some em 5 s', () => {
  assert.match(FONTE, /rotulo\.textContent = 'Parar ' \+ AGENTE\.nome/);
  assert.match(FONTE, /setTimeout\(\(\) => \{ if \(fAviso\.querySelector\('\.txt'\)\.textContent === aviso\) mostraSempre\(fAviso, ''\); \}, 5000\)/);
  assert.doesNotMatch(CSS, /atv-parar span\{display:none\}/);
});

// ── E: um botão de alertas com contador ───────────────────────────────────────
test('alertas: um botão com contador e a ajuda dentro da lista', () => {
  assert.match(HTML, /id="alertasBotao"/);
  const lista = HTML.slice(HTML.indexOf('id="alertasPilha"'), HTML.indexOf('id="alertasBotao"'));
  assert.match(lista, /id="alertasAjuda"/, 'o ? de ajuda fica dentro da lista');
  assert.match(FONTE, /alertasLista\.filter\(a => !alertasEmCurso\.has\(a\.id\)\)/);
  assert.match(FONTE, /alertasLista = alertasLista\.filter\(x => x\.id !== a\.id\)/, 'alerta resolvido sai da contagem');
});

// ── A: servidor ───────────────────────────────────────────────────────────────
async function cenarioSend(falhaInput) {
  const runner = criarRunnerFalso({ agenteId: 'ana1', falhaInput });
  const porta = await runner.ouvir();
  const agentes = [{ slug: 'ana', nome: 'Ana', tipo: 'agente', runner: `http://127.0.0.1:${porta}`, agente_id: 'ana1', chat_id: 'c_ana', provedor: 'claude', modelo: 'sonnet', transcripts_dir: pastaTemp('tr'), home_host: pastaTemp('home') }];
  const t = await subirWeb({ agentes });
  await t.login();
  return { t, fechar: async () => { await t.fechar(); await runner.fechar(); } };
}
const CRU = 'Sem login: /home/agente/.claude/.credentials.json não existe (POST /api/provedor/login ou lib/login-agente.sh).';

test('send sem login: frase de gente, código estável e o técnico só em "detalhe"', async () => {
  const s = await cenarioSend({ status: 409, corpo: { success: false, error: CRU, code: 'SEM_LOGIN' } });
  try {
    const r = await s.t.c.post('/api/v1/agents/ana/send', { json: { text: 'oi' } });
    assert.equal(r.status, 409);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.erro, 'Falta conectar Ana à sua conta da IA.');
    assert.equal(r.json.codigo, 'SEM_LOGIN');
    assert.equal(r.json.detalhe, CRU);
    assert.doesNotMatch(r.json.erro, /credentials|POST|runner|login-agente|\.\./);
  } finally { await s.fechar(); }
});

test('send com login expirado: continua como na main (frase de envio e código LOGIN_EXPIRADO, sem detalhe)', async () => {
  const s = await cenarioSend({ status: 409, corpo: { success: false, error: 'A credencial venceu.', code: 'LOGIN_EXPIRADO' } });
  try {
    const r = await s.t.c.post('/api/v1/agents/ana/send', { json: { text: 'oi' } });
    assert.equal(r.status, 409);
    assert.match(r.json.erro, /Não consegui entregar a mensagem a Ana: A credencial venceu\./);
    assert.equal(r.json.codigo, 'LOGIN_EXPIRADO');
    assert.equal(r.json.detalhe, undefined);
  } finally { await s.fechar(); }
});

test('send recusado por outro motivo continua com o texto antigo e sem "detalhe"', async () => {
  const s = await cenarioSend({ status: 409, corpo: { success: false, error: 'terminal vivo ausente', code: 'NO_PTY' } });
  try {
    const r = await s.t.c.post('/api/v1/agents/ana/send', { json: { text: 'oi' } });
    assert.match(r.json.erro, /Não consegui entregar a mensagem a Ana/);
    assert.equal(r.json.detalhe, undefined);
  } finally { await s.fechar(); }
});

// ── A: cliente ────────────────────────────────────────────────────────────────
test('cliente: faixa de uma linha, detalhe escondido e escapado, sem botão de reenvio pós-login', () => {
  assert.match(FONTE, /b\.textContent = 'Conectar agora'/);
  assert.match(FONTE, /r\.textContent = 'ver detalhes'/);
  assert.match(FONTE, /t\.textContent = String\(detalhe\)/, 'o detalhe técnico entra como texto, nunca como HTML');
  assert.doesNotMatch(FONTE, /Enviar minha mensagem|conectar-conta|enviar-guardada|slSincroniza|slLoginPronto|marcaSemLogin|viuSemLogin/);
  assert.match(FONTE, /e\.codigo === 'SEM_LOGIN'\) \{/);
  assert.doesNotMatch(FONTE, /CHAVE_RECUSADA|Abrir o Cofre|lcNovoLink/);
});

/** Roda o trecho dos alertas da conversa.js com um pedido pendente e devolve o que a pessoa vê. */
async function telaDeAlertas(comBotao) {
  const ini = FONTE.indexOf('/* Alertas de mensagem.');
  const fim = FONTE.indexOf('/* ── Reiniciar sessão do agente', ini);
  assert.ok(ini > 0 && fim > ini);
  const el = (hidden) => ({ hidden, style: {}, itens: [], attrs: {}, contains: () => false,
    setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; },
    replaceChildren() { this.itens = []; }, append(x) { this.itens.push(x); } });
  const els = { alertasPilha: el(false), alertasMensagem: el(true), alertasAjuda: el(false), alertasBotao: comBotao ? el(true) : null };
  const erros = [];
  const ctx = {
    $: (id) => els[id], fundoLivre: () => 0, API: '', msgs: [], document: { hidden: false, addEventListener() {}, createElement: () => el(false) },
    window: { addEventListener() {} }, setInterval() {}, setTimeout() {}, mostraAviso() {}, dsIcone: () => '', esc: String,
    mostraErro: (t) => erros.push(t), api: async () => ({ alertas: [{ id: 'a', tipo: 'pedido' }] }),
  };
  vm.createContext(ctx);
  vm.runInContext(FONTE.slice(ini, fim), ctx);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(erros, []);
  assert.equal(els.alertasMensagem.hidden, false);
  assert.equal(els.alertasPilha.itens.filter((x) => x.className === 'alerta-item').length, 1, 'o pedido está na lista');
  return els;
}

test('alertas: com o botão, a lista começa recolhida e um toque abre', async () => {
  const els = await telaDeAlertas(true);
  assert.equal(els.alertasBotao.hidden, false);
  assert.equal(els.alertasPilha.hidden, true);
  els.alertasBotao.onclick();
  assert.equal(els.alertasPilha.hidden, false);
});

test('alertas: página e script de versões diferentes não escondem um pedido', async () => {
  // página antiga, script novo: sem o botão, a lista fica aberta
  assert.equal((await telaDeAlertas(false)).alertasPilha.hidden, false);
  // página nova, script antigo: ele só desenha dentro da lista, então ela não pode nascer escondida; o botão, sim
  assert.doesNotMatch(HTML, /id="alertasPilha"[^>]*hidden/);
  assert.match(HTML, /id="alertasBotao"[^>]* hidden/);
});

test('Conectar agora fecha a faixa de erro antes de abrir o cartão, para não cobrir os botões dele', () => {
  const ordem = [];
  const ctx = carrega(['conectarAgora'], {
    leEstAtual: () => null, LE: null, lc: { dispensado: true }, lcAbre: () => ordem.push('cartao'),
    mostraErro: (t) => ordem.push('erro:' + t), rolagem: { aoFim: () => ordem.push('fim') },
  });
  ctx.conectarAgora();
  assert.deepEqual(ordem, ['erro:', 'cartao', 'fim']);
  assert.equal(ctx.lc.dispensado, false);
});

test('marcaFalhou não duplica a frase "Não consegui" nem termina em ".."', () => {
  const erros = [];
  const ctx = carrega(['marcaFalhou'], {
    render() {}, setEstado() {}, mostraErro: (t) => erros.push(t), btnEnviar: {}, btnAnexo: {},
  });
  ctx.marcaFalhou({}, 'Não consegui entregar a mensagem a Ana: o terminal sumiu.', 'Não consegui entregar a mensagem: ');
  assert.equal(erros[0], 'Não consegui entregar a mensagem a Ana: o terminal sumiu. Toque em "reenviar" no balão.');
  ctx.marcaFalhou({}, 'o app não respondeu', undefined);
  assert.equal(erros[1], 'Não consegui entregar a mensagem: o app não respondeu. Toque em "reenviar" no balão.');
});

/** Roda mandaTexto recortada do arquivo real, com a API recusando por falta de login. */
async function mandaRecusada(codigo, { campo = '', anexos = null, texto = 'oi, tudo bem?' } = {}) {
  const log = { descartou: 0, erroLogin: null, expirado: 0, falhou: 0 };
  const pend = { n: 1, texto, tentativa: 1, anexos, estado: 'enviando' };
  const ctx = carrega(['mandaTexto'], {
    pendentes: [pend], comecaTentativa: () => 1, render() {}, setEstado() {}, lerRespostas: false,
    btnEnviar: {}, entrada: { value: campo }, ajustaCampo() {}, NA_TELA: false, corteFala: 0,
    api: async () => { throw Object.assign(new Error('Falta conectar.'), { codigo, dados: { detalhe: 'det' } }); },
    descartar() { log.descartou++; }, leAbreAoRecusar() { log.expirado++; },
    mostraErroLogin: (d) => { log.erroLogin = [d]; },
    avisaEntrega() {}, falhouTentativa() { log.falhou++; }, API: '/a', mostraErro() {},
  });
  await ctx.mandaTexto(pend);
  return { log, entrada: ctx.entrada };
}

test('mensagem recusada por falta de login: campo intacto, balão de falha com reenviar e faixa "Conectar agora"', async () => {
  const r = await mandaRecusada('SEM_LOGIN', { campo: 'token 123:abc digitado agora' });
  assert.equal(r.entrada.value, 'token 123:abc digitado agora', 'o campo de digitar nunca é alterado');
  assert.equal(r.log.descartou, 0, 'o balão fica (com o reenviar da falha comum)');
  assert.equal(r.log.falhou, 1);
  assert.deepEqual(r.log.erroLogin, ['det'], 'faixa com Conectar agora');
  assert.equal(r.log.expirado, 0);
});

test('LOGIN_EXPIRADO segue o caminho da main: texto volta ao campo se vazio e abre o pop-up', async () => {
  let r = await mandaRecusada('LOGIN_EXPIRADO');
  assert.equal(r.log.descartou, 1);
  assert.equal(r.entrada.value, 'oi, tudo bem?');
  assert.equal(r.log.expirado, 1);
  assert.equal(r.log.erroLogin, null);
  r = await mandaRecusada('LOGIN_EXPIRADO', { campo: 'outra coisa' });
  assert.equal(r.entrada.value, 'outra coisa', 'não sobrescreve o que já havia');
});

test('mensagem recusada por falta de login com anexo: segue o caminho comum de falha', async () => {
  const r = await mandaRecusada('SEM_LOGIN', { anexos: [{ id: 'a' }] });
  assert.equal(r.log.falhou, 1);
  assert.equal(r.log.descartou, 0);
  assert.equal(r.entrada.value, '');
});

test('colaborador: "Conectar agora" é um link para /conectar; o dono tem o botão que abre o login', () => {
  const faz = (colab) => {
    const mk = () => { const el = { children: [], append(...c) { this.children.push(...c); }, addEventListener(ev, fn) { this.ev = ev; this.fn = fn; } }; return el; };
    const fErro = mk();
    const ctx = carrega(['mostraErroLogin'], {
      COLAB: colab, fErro, conectarAgora() {}, respiroDasFaixas() {},
      document: { createElement: (t) => Object.assign(mk(), { tag: t }) },
    });
    ctx.mostraErroLogin('');
    return fErro.children[0].children[0];
  };
  const c = faz(true);
  assert.equal(c.tag, 'a'); assert.equal(c.href, '/conectar'); assert.equal(c.textContent, 'Conectar agora');
  const d = faz(false);
  assert.equal(d.tag, 'button'); assert.equal(d.ev, 'click');
});

test('"Conectar agora" do colaborador abre em outra aba, sem perder a mensagem recusada', () => {
  const mk = () => ({ children: [], append(...c) { this.children.push(...c); }, addEventListener() {} });
  const fErro = mk();
  const ctx = carrega(['mostraErroLogin'], {
    COLAB: true, fErro, conectarAgora() {}, respiroDasFaixas() {}, document: { createElement: () => mk() },
  });
  ctx.mostraErroLogin('');
  const link = fErro.children[0].children[0];
  assert.equal(link.target, '_blank');
  assert.equal(link.rel, 'noopener');
});

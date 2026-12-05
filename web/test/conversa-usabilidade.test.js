'use strict';
// Usabilidade da conversa (05/12/2026): erro de entrega sem login, Parar, alertas, barra de atividade,
// itálico, hora local. As funções puras de conversa.js são recortadas do arquivo real e rodam em vm.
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

// ── G: itálico ────────────────────────────────────────────────────────────────
test('formata: itálico com _x_ e *x* em mensagem normal, sem quebrar snake_case, URL nem negrito', () => {
  const { formata } = carrega(['formata']);
  assert.equal(formata('veja _isto_ agora', 'texto'), 'veja <i>isto</i> agora');
  assert.equal(formata('veja *isto* agora', 'texto'), 'veja <i>isto</i> agora');
  assert.equal(formata('_(entre parênteses)_', 'texto'), '<i>(entre parênteses)</i>');
  assert.equal(formata('_Pronto._ Segue', undefined), '<i>Pronto.</i> Segue');
  assert.equal(formata('use nome_com_sublinhado e snake_case_aqui', 'texto'), 'use nome_com_sublinhado e snake_case_aqui');
  assert.equal(formata('**negrito** e *itálico*', 'texto'), '<b>negrito</b> e <i>itálico</i>');
  assert.equal(formata('2 * 3 * 4', 'texto'), '2 * 3 * 4');
  const url = '<a href="https://x.com/a_b_c" target="_blank" rel="noopener">https://x.com/a_b_c</a>';
  assert.equal(formata(url, 'texto'), url);
  assert.equal(formata('<a href="https://x.com/_a_">_a_</a>', 'texto'), '<a href="https://x.com/_a_">_a_</a>');
  assert.equal(formata('`_x_`', 'texto'), '<code>_x_</code>');
});

// ── J: hora no fuso do aparelho ───────────────────────────────────────────────
test('hora da conversa: nenhum fuso fixo e nenhum toTimeString solto', () => {
  assert.doesNotMatch(FONTE, /America\/Sao_Paulo/);
  assert.doesNotMatch(FONTE, /toTimeString/);
});

// ── H e I ─────────────────────────────────────────────────────────────────────
test('conversa vazia sem artigo antes do nome e dica de comandos escondida no celular', () => {
  assert.match(FONTE, /<b>\$\{esc\(AGENTE\.nome\)\} está acordando/);
  assert.doesNotMatch(FONTE, /O \$\{esc\(AGENTE\.nome\)\}/);
  assert.match(CSS, /@media \(max-width:899px\)\{#avisoAdmin\{display:none\}\}/);
});

// ── C e D: um botão Parar com o nome, aviso curto que some ───────────────────
test('Parar: o botão do agente leva o nome, a espera deixa de ser botão e o aviso some em 5 s', () => {
  assert.match(FONTE, /rotulo\.textContent = 'Parar ' \+ AGENTE\.nome/);
  assert.doesNotMatch(FONTE, /parar de esperar'/);
  assert.match(FONTE, /btnParar\.textContent = 'parar de falar'/);   // o de falar continua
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

test('send com login expirado: frase curta e código LOGIN_EXPIRADO', async () => {
  const s = await cenarioSend({ status: 409, corpo: { success: false, error: 'A credencial venceu.', code: 'LOGIN_EXPIRADO' } });
  try {
    const r = await s.t.c.post('/api/v1/agents/ana/send', { json: { text: 'oi' } });
    assert.equal(r.status, 409);
    assert.equal(r.json.erro, 'O login de Ana expirou.');
    assert.equal(r.json.codigo, 'LOGIN_EXPIRADO');
    assert.equal(r.json.detalhe, 'A credencial venceu.');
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
  assert.match(FONTE, /e\.codigo === 'SEM_LOGIN' \|\| e\.codigo === 'LOGIN_EXPIRADO'/);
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
  const log = { descartou: 0, erroLogin: null, expirado: 0 };
  const pend = { n: 1, texto, tentativa: 1, anexos };
  const ctx = carrega(['mandaTexto'], {
    pendentes: [pend], comecaTentativa: () => 1, render() {}, setEstado() {}, lerRespostas: false,
    btnEnviar: {}, entrada: { value: campo }, ajustaCampo() {},
    api: async () => { throw Object.assign(new Error('Falta conectar.'), { codigo, dados: { detalhe: 'det' } }); },
    descartar() { log.descartou++; }, leAbreAoRecusar() { log.expirado++; },
    mostraErroLogin: (m, d, chave) => { log.erroLogin = [m, d, chave]; },
    avisaEntrega() {}, falhouTentativa() { log.falhou = true; }, API: '/a', mostraErro() {},
  });
  await ctx.mandaTexto(pend);
  return { log, entrada: ctx.entrada };
}

test('mensagem recusada por falta de login: o balão sai e o texto volta ao campo, sem sobrescrever o que já havia', async () => {
  let r = await mandaRecusada('SEM_LOGIN');
  assert.equal(r.log.descartou, 1);
  assert.equal(r.entrada.value, 'oi, tudo bem?');
  assert.deepEqual(r.log.erroLogin, ['Falta conectar.', 'det', false]);
  assert.equal(r.log.expirado, 0);
  r = await mandaRecusada('LOGIN_EXPIRADO', { campo: 'outra coisa' });
  assert.equal(r.entrada.value, 'oi, tudo bem?\noutra coisa', 'junta, nunca sobrescreve');
  assert.equal(r.log.expirado, 1, 'LOGIN_EXPIRADO continua abrindo o pop-up');
  r = await mandaRecusada('CHAVE_RECUSADA');
  assert.equal(r.log.erroLogin[2], true, 'chave recusada leva ao Cofre');
  assert.equal(r.log.expirado, 0);
});

test('mensagem recusada por falta de login com anexo: segue o caminho comum de falha', async () => {
  const r = await mandaRecusada('SEM_LOGIN', { anexos: [{ id: 'a' }] });
  assert.equal(r.log.falhou, true);
  assert.equal(r.log.descartou, 0);
  assert.equal(r.entrada.value, '');
});

test('chave de API recusada: a faixa mostra o link do Cofre em vez de "Conectar agora"', () => {
  assert.match(FONTE, /Abrir o Cofre/);
  assert.match(FONTE, /#aba=cofre/);
});

test('"Gerar link novo" limpa o código no campo antes do redesenho (o redesenho copia o campo para lc.codigo)', async () => {
  const campo = { value: '999999' };
  const lc = { ocupado: false, erro: '', erroCodigo: '', codigo: '999999', enviouEm: 5 };
  let valorNoRedesenho = null;
  const ctx = carrega(['lcNovoLink', 'lcLimpaCampoCodigo'], {
    lc, LOGIN_API: '/x', window: {}, document: { getElementById: () => campo },
    lcDesenha() { valorNoRedesenho = campo.value; if (campo.value) lc.codigo = campo.value; },
    api: async () => ({}), lcAbre() {}, lcInicia() {}, lcComeca() {}, mostraErro() {},
  });
  await ctx.lcNovoLink().catch(() => {});
  assert.equal(valorNoRedesenho, '', 'o campo já estava vazio no primeiro redesenho');
  assert.equal(lc.codigo, '');
});

// ── Código do login: o módulo real de tradução de erros (window.DGConectar) é o que a conversa usa ───────────
test('cartão de login: resposta 503 ao enviar o código mostra a falha de servidor, não "Esse código não foi aceito"', async () => {
  const ctxMod = vm.createContext({ console });
  for (const f of ['provedores.js', 'login-cartao.js', 'conectar-puro.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../public', f), 'utf8'), ctxMod);
  const win = ctxMod;
  assert.equal(typeof win.DGConectar.traduzErro, 'function', 'o módulo real publica window.DGConectar');
  assert.doesNotMatch(FONTE, /DGConectarPuro/);
  const erro = Object.assign(new Error('o programa não respondeu'), { status: 503 });
  const lc = { ocupado: false, erro: '', erroCodigo: '', codigo: '', enviouEm: 0 };
  const ctx = carrega(['lcEnviaCodigo'], {
    window: win, lc, AGENTE: { nome: 'Ana' }, COLAB: false, LOGIN_API: '/x',
    document: { getElementById: () => ({ value: '123456', focus() {} }) },
    api: async () => { throw erro; }, lcDesenha() {}, lcConfere() {},
  });
  await ctx.lcEnviaCodigo();
  assert.doesNotMatch(lc.erroCodigo, /Esse código não foi aceito/);
  assert.match(lc.erroCodigo, /não respondeu/);
});

test('token do Telegram com o aviso ao agente falho: o balão fica só com a máscara, sem botão de reenviar', () => {
  assert.match(FONTE, /e\.dados && e\.dados\.token_guardado && e\.dados\.mascarado/);
  assert.match(FONTE, /pend\.texto = e\.dados\.mascarado;/);
  assert.match(FONTE, /p\.estado === 'falhou' && p\.tokenGuardado/);
});

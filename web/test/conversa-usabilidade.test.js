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
test('Parar: o botão do agente leva o nome, para o dono a espera deixa de ser botão e o aviso some em 5 s', () => {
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

// ── Código do login: o módulo real de tradução de erros (window.DGConectar) é o que a conversa usa ───────────
test('cartão de login: resposta 503 ao enviar o código mostra a falha de servidor, não "Esse código não foi aceito"', async () => {
  const ctxMod = vm.createContext({ console });
  for (const f of ['provedores.js', 'login-cartao.js', 'conectar-puro.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../public', f), 'utf8'), ctxMod);
  const win = ctxMod;
  assert.equal(typeof win.DGConectar.traduzErro, 'function', 'o módulo real publica window.DGConectar');
  assert.doesNotMatch(FONTE, /DGConectarPuro/);
  const erro = Object.assign(new Error('o programa não respondeu'), { status: 503 });
  const lc = { ocupado: false, erro: '', erroCodigo: '', codigo: '', enviouEm: 0 };
  const campo = { value: '123456', focus() {} };
  const desenhos = [];
  const ctx = carrega(['lcEnviaCodigo', 'lcLimpaCampoCodigo'], {
    window: win, lc, AGENTE: { nome: 'Ana' }, COLAB: false, LOGIN_API: '/x',
    document: { getElementById: () => campo },
    api: async () => { throw erro; }, lcDesenha() { desenhos.push(campo.value); }, lcConfere() {},
  });
  await ctx.lcEnviaCodigo();
  assert.doesNotMatch(lc.erroCodigo, /Esse código não foi aceito/);
  assert.match(lc.erroCodigo, /não respondeu/);
  // o redesenho depois da falha não recebe o código de volta
  assert.equal(lc.codigo, '');
  assert.equal(campo.value, '');
  assert.equal(desenhos[desenhos.length - 1], '');
});

test('token isolado recusado pelo servidor mostra o motivo dele; sem resposta, diz que não sabe se guardou', async () => {
  const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw_x9';
  const roda = async (erro) => {
    const faixa = [];
    const pend = { n: 1, texto: 'mascara', cru: TOKEN, tentativa: 1, estado: 'enviando' };
    const ctx = carrega(['mandaTexto'], {
      pendentes: [pend], comecaTentativa: () => 1, render() {}, setEstado() {}, lerRespostas: false,
      btnEnviar: {}, NA_TELA: false, corteFala: 0, api: async () => { throw erro; }, avisaEntrega() {}, API: '/a',
      marcaFalhou() {}, mostraErro: (t) => faixa.push(t),
    });
    await ctx.mandaTexto(pend);
    assert.equal(pend.cru, null);
    return { pend, texto: faixa[faixa.length - 1] };
  };
  const motivo = 'O Admin não tem canal externo.';
  let r = await roda(Object.assign(new Error(motivo), { status: 400, dados: { ok: false, erro: motivo } }));
  assert.equal(r.pend.tokenIncerto, false);
  assert.equal(r.texto, motivo);
  r = await roda(new Error('o app não respondeu (sem rede)'));
  assert.equal(r.pend.tokenIncerto, true);
  assert.match(r.texto, /Não sei se o token foi guardado/);
});

test('token do Telegram com o aviso ao agente falho: o balão fica só com a máscara, sem botão de reenviar', () => {
  assert.match(FONTE, /e\.dados && e\.dados\.token_guardado && e\.dados\.mascarado/);
  assert.match(FONTE, /pend\.texto = e\.dados\.mascarado;/);
  assert.match(FONTE, /p\.estado === 'falhou' && p\.tokenGuardado/);
});

test('token isolado: o balão nasce mascarado e o texto cru não sobrevive à falha de conexão', () => {
  const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw_x9';
  const ctx = carrega(['ehTokenTelegram', 'mascaraTokenTelegram']);
  assert.equal(ctx.ehTokenTelegram(TOKEN), true);
  assert.equal(ctx.ehTokenTelegram('  ' + TOKEN + '\n'), true);
  assert.equal(ctx.ehTokenTelegram('aqui ' + TOKEN), false);
  assert.equal(ctx.mascaraTokenTelegram(TOKEN), '123456789:••••••' + TOKEN.slice(-4));
  assert.doesNotMatch(ctx.mascaraTokenTelegram(TOKEN), /AAHdqTcv/);
  // antes da primeira renderização o pendente já tem só a máscara; o cru vai em pend.cru
  assert.match(FONTE, /pend\.cru = texto;\s*\n\s*pend\.texto = mascaraTokenTelegram\(texto\);/);
  assert.match(FONTE, /text: cru \|\| pend\.texto/);
  // falha sem confirmação do servidor: sem "reenviar", e o texto diz que o estado é desconhecido
  assert.match(FONTE, /Não sei se o token foi guardado/);
  assert.match(FONTE, /p\.estado === 'falhou' && p\.tokenIncerto/);
});

// ── Token isolado: o cru vai uma vez só e a gravação só vale confirmada ──────
const TOKEN_EXEMPLO = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw_x9';

function cenarioToken(api) {
  const log = { corpos: [], faixa: [], entregues: 0 };
  const pend = { n: 1, texto: 'mascara', cru: TOKEN_EXEMPLO, tentativa: 0, estado: 'enviando' };
  const ctx = carrega(['mandaTexto', 'comecaTentativa', 'marcaFalhou', 'venceEnviosPendurados'], {
    pendentes: [pend], render() {}, setEstado() {}, lerRespostas: false, btnEnviar: {}, btnAnexo: {},
    NA_TELA: false, corteFala: 0, AGENTE: { nome: 'Ana' }, API: '/a', avisaEntrega() {}, esperando: false,
    api: (url, o) => { log.corpos.push(o.body); return api(); },
    entregue() { log.entregues++; pend.estado = 'enviada'; return true; }, async esperaResposta() {},
    mostraErro: (t) => log.faixa.push(t),
  });
  return { ctx, pend, log };
}

test('token isolado: sucesso sem token_guardado não confirma a gravação', async () => {
  const s = cenarioToken(async () => ({ ok: true, ep_enviado: 1 }));
  assert.equal(await s.ctx.mandaTexto(s.pend), false);
  assert.equal(s.log.entregues, 0);
  assert.equal(s.pend.estado, 'falhou');
  assert.equal(s.pend.tokenIncerto, true);
  assert.match(s.log.faixa.at(-1), /não confirmou que guardou o token/);
});

test('token isolado: com token_guardado o balão é entregue', async () => {
  const s = cenarioToken(async () => ({ ok: true, ep_enviado: 1, token_guardado: true, mascarado: 'm' }));
  assert.equal(await s.ctx.mandaTexto(s.pend), true);
  assert.equal(s.log.entregues, 1);
});

test('token isolado pendurado no segundo plano: cru já apagado e só "descartar"', async () => {
  const s = cenarioToken(() => new Promise(() => {}));
  s.ctx.mandaTexto(s.pend);
  assert.equal(s.log.corpos[0].text, TOKEN_EXEMPLO);
  assert.equal(s.pend.cru, null, 'o token só existe na primeira requisição');
  s.pend.tentouEm = Date.now() - 91000;
  s.ctx.venceEnviosPendurados();
  assert.equal(s.pend.estado, 'falhou');
  assert.equal(s.pend.tokenIncerto, true);
  assert.match(s.log.faixa.at(-1), /Não sei se o token foi guardado/);
  assert.doesNotMatch(s.log.faixa.at(-1), /reenviar/);
  const tela = carrega(['metaPendente'], { esc: (t) => String(t) });
  const meta = tela.metaPendente(s.pend);
  assert.match(meta, /descartar/);
  assert.doesNotMatch(meta, /reenviar/);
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

// ── Parar: o navegador encerra sem esperar o runner ──────────────────────────
test('Parar: espera, escuta e fila de fala encerram no clique, com o runner mudo', () => {
  const i = FONTE.indexOf("atvPararEl.addEventListener('click'");
  const trecho = FONTE.slice(i, FONTE.indexOf('\n  }\n  /* "há 3 min"', i));
  let clique; let cancelou = 0;
  const ctx = carrega(['paraNoNavegador'], {
    pararPedido: false, paradaDoAgente: false, escuta: { since: 1 }, cancelaFala() { cancelou++; },
    atvPararEl: { disabled: false, addEventListener: (ev, fn) => { clique = fn; } }, demoAtividade: false,
    api: () => new Promise(() => {}), API: '/a',
  });
  vm.runInContext(trecho, ctx);
  clique({ stopPropagation() {} });
  assert.equal(ctx.pararPedido, true);
  assert.equal(ctx.paradaDoAgente, true);
  assert.equal(ctx.escuta, null);
  assert.equal(cancelou, 1);
});

test('Parar com o envio ainda no ar: a resposta do /send não reabre a espera', async () => {
  let esperou = 0; let ocioso = 0;
  const pend = { n: 1, texto: 'oi', tentativa: 1, estado: 'enviando' };
  const ctx = carrega(['mandaTexto'], {
    pendentes: [pend], comecaTentativa: () => 1, render() {}, setEstado() {}, lerRespostas: false,
    btnEnviar: {}, NA_TELA: false, corteFala: 0, API: '/a', avisaEntrega() {}, esperando: false,
    api: async () => { ctx.corteFala++; return { ok: true, ep_enviado: 1 }; },
    entregue: () => true, async esperaResposta() { esperou++; }, estadoOcioso() { ocioso++; },
  });
  await ctx.mandaTexto(pend);
  assert.equal(esperou, 0);
  assert.equal(ocioso, 1);
});

// ── A: token guardado e aviso recusado, orientação pelo código, nos dois motores ──
for (const provedor of ['claude', 'codex']) {
  test(`token guardado e aviso recusado: orientação segue o código da falha (${provedor})`, async () => {
    const casos = [
      [{ status: 'waiting_input', motivo: 'pergunta' }, null, 'PERGUNTA_PENDENTE', /cartão da pergunta/],
      [{}, { status: 409, corpo: { success: false, error: 'x', code: 'SEM_LOGIN' } }, 'SEM_LOGIN', /conectar a conta da IA/],
      [{}, { status: 409, corpo: { success: false, error: 'x', code: 'NO_PTY' } }, 'NO_PTY', /Daqui a alguns minutos/],
      [{}, { status: 500, corpo: {} }, undefined, /Não sei se o aviso chegou a Ana\. Olhe a conversa/],
    ];
    for (const [estado, falhaInput, codigo, esperado] of casos) {
      const runner = criarRunnerFalso(Object.assign({ agenteId: 'ana1', falhaInput }, estado));
      const porta = await runner.ouvir();
      const home = pastaTemp('home');
      if (process.getuid && process.getuid() === 0) fs.chownSync(home, 65534, 65534);   // o Web recusa casa do root
      const agentes = [{ slug: 'ana', nome: 'Ana', tipo: 'agente', runner: `http://127.0.0.1:${porta}`, agente_id: 'ana1', chat_id: 'c_ana', provedor, modelo: 'x', transcripts_dir: pastaTemp('tr'), home_host: home }];
      const t = await subirWeb({ agentes, opcoesServidor: { gravaToken: async () => {} } });
      try {
        await t.login();
        const r = await t.c.post('/api/v1/agents/ana/send', { json: { text: TOKEN_EXEMPLO } });
        assert.equal(r.json.codigo, codigo, r.texto);
        assert.equal(r.json.token_guardado, true);
        assert.match(r.json.erro, esperado);
        if (codigo !== 'SEM_LOGIN') assert.doesNotMatch(r.json.erro, /conectar a conta/);
      } finally { await t.fechar(); await runner.fechar(); }
    }
  });
}

// ── SEM_CHAVE: a chave vai no Cofre, não é "conectar a conta" ────────────────
for (const [provedor, variavel] of [['claude', 'ANTHROPIC_API_KEY'], ['codex', 'OPENAI_API_KEY']]) {
  test(`token guardado e agente sem chave: aponta o Cofre com o nome da chave (${provedor})`, async () => {
    const error = `O agente ana está configurado para a API, mas a variável ${variavel} não está no ambiente dele (ausente ou vazia).`;
    const runner = criarRunnerFalso({ agenteId: 'ana1', falhaInput: { status: 409, corpo: { success: false, error, code: 'SEM_CHAVE' } } });
    const porta = await runner.ouvir();
    const home = pastaTemp('home');
    if (process.getuid && process.getuid() === 0) fs.chownSync(home, 65534, 65534);
    const agentes = [{ slug: 'ana', nome: 'Ana', tipo: 'agente', runner: `http://127.0.0.1:${porta}`, agente_id: 'ana1', chat_id: 'c_ana', provedor, modelo: 'x', transcripts_dir: pastaTemp('tr'), home_host: home }];
    const t = await subirWeb({ agentes, opcoesServidor: { gravaToken: async () => {} } });
    try {
      await t.login();
      const r = await t.c.post('/api/v1/agents/ana/send', { json: { text: TOKEN_EXEMPLO } });
      assert.equal(r.json.codigo, 'SEM_CHAVE', r.texto);
      assert.ok(r.json.erro.startsWith('O token do Telegram foi guardado.'));
      assert.ok(r.json.erro.includes(`no Cofre do painel de Ana, com o nome ${variavel},`), r.json.erro);
      assert.doesNotMatch(r.json.erro, /conectar a conta/);
    } finally { await t.fechar(); await runner.fechar(); }
  });
}

// ── Colaborador: sem o Parar do agente, sobra "Parar de esperar" ─────────────
test('espera: sem o Parar do agente aparece "Parar de esperar" e some no fim; com ele, não aparece', async () => {
  for (const [atvPararEl, cai] of [[null, false], [{}, false], [{}, true]]) {
    const btnParar = { style: { display: 'none' }, textContent: 'parar' };
    let durante;
    const ctx = carrega(['pintaPararEspera', 'esperaResposta'], {
      atvPararEl, btnParar, esperando: false, falando: false, pararPedido: false, paradaDoAgente: false,
      setEstado() {}, estadoOcioso() {}, mostraAviso() {}, AGENTE: { nome: 'Ana' }, LIMITE_ESPERA_MS: 1000,
      msgs: [], ehResposta: () => false, streamAberto: true, lerRespostas: false,
      // cai: o stream cai com a espera já começada; quem repinta é a pintaAtividade, chamada pela mudouStream
      esperaPeloStream: async () => { if (cai) { ctx.streamAberto = false; ctx.pintaPararEspera(); } durante = [btnParar.style.display, btnParar.textContent]; return false; },
    });
    await ctx.esperaResposta(1);
    assert.equal(durante[0], atvPararEl && !cai ? 'none' : '');
    if (!durante[0]) assert.equal(durante[1], 'Parar de esperar');
    assert.equal(btnParar.style.display, 'none');
  }
  assert.match(FONTE, /btnParar\.onclick = \(\) => \{\s*paraNoNavegador\(\);/);
  assert.match(FONTE, /function pintaAtividade\(\) \{[\s\S]{0,1500}?pintaPararEspera\(\);\s*if \(!mostra\)/);
});

// ── Confirmação tardia do token ──────────────────────────────────────────────
for (const [nome, resposta] of [
  ['aviso ao agente recusado', async () => { throw Object.assign(new Error('O token do Telegram foi guardado.'), { status: 409, dados: { token_guardado: true, mascarado: 'm' } }); }],
  ['entrega com sucesso', async () => ({ ok: true, ep_enviado: 1, token_guardado: true, mascarado: 'm' })],
]) {
  test(`token confirmado depois do segundo plano (${nome}): sai a dúvida do balão e da faixa`, async () => {
    let solta;
    const espera = new Promise((r) => { solta = r; });
    const s = cenarioToken(() => espera.then(resposta));
    const envio = s.ctx.mandaTexto(s.pend);
    s.pend.tentouEm = Date.now() - 91000;
    s.ctx.venceEnviosPendurados();
    assert.equal(s.pend.tokenIncerto, true);
    solta();
    await envio;
    assert.equal(s.pend.tokenIncerto, false);
    assert.doesNotMatch(s.log.faixa.at(-1), /Não sei/);
  });
}

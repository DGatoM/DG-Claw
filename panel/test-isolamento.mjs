// test-isolamento.mjs - o painel dentro da moldura do Web (iframe sandbox, origem opaca).
//
// O Web serve o painel por /pv/<token>/... e avisa o painel em X-DGClaw-Base. Aqui se confere que:
//   1. o painel só usa essa base quando o segredo do proxy confere E a base tem o formato /pv/<token> (senão ignora);
//   2. dentro da moldura o HTML não carrega a casca do Web (/casca.js, /menu-lado.js, /tour.js) e carrega o casca-ponte.js;
//   3. sem o cabeçalho (ou painel solto) o HTML é o de sempre;
//   4. o casca-ponte.js fala com a moldura só por postMessage, com dados sem segredo, e só ouve a janela de cima;
//   5. nenhum acesso a localStorage/sessionStorage do painel fica fora de try/catch (origem opaca lança erro).
// Tudo que parece segredo aqui é falso. Uso: node test-isolamento.mjs (precisa do express: NODE_PATH ou panel/node_modules).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';

const AQUI = path.dirname(new URL(import.meta.url).pathname);
let falhas = 0;
const ok = (cond, msg) => { console.log(cond ? `  ok   ${msg}` : `  FALHOU  ${msg}`); if (!cond) falhas++; };

const RAIZ = fs.mkdtempSync(path.join(os.tmpdir(), 'isolamento-'));
const PORTA = 19300 + Math.floor(Math.random() * 300);
const CHAVE_DO_PROXY = 'valor-do-proxy-so-para-teste-isolamento';
// Preenchimento óbvio no lugar do identificador: o formato (/pv/ + 20 a 400 caracteres de caminho) é o que o painel confere.
const BASE_PV = `/pv/${'t'.repeat(24)}.${'m'.repeat(43)}`;
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

const arquivoDoProxy = path.join(RAIZ, 'proxy.valor');
fs.writeFileSync(arquivoDoProxy, `${CHAVE_DO_PROXY}\n`, { mode: 0o600 });

async function comPainel(base, env, fn) {
  const pasta = path.join(RAIZ, `p-${Math.random().toString(36).slice(2)}`);
  fs.mkdirSync(pasta, { recursive: true });
  const cfg = path.join(pasta, 'config.json');
  fs.writeFileSync(cfg, JSON.stringify({
    agentName: 'Agente de Teste', agentSlug: 'ana', agentDir: pasta, authSalt: 'sal-de-teste', creatorName: 'Dono de Teste',
    cofreDir: path.join(pasta, 'cofre'), cofreChaveMestra: path.join(pasta, 'cofre.chave'), cofreRuntimeDir: path.join(pasta, 'run'), cofreUnidade: 'dgclaw-teste-que-nao-existe-000',
  }));
  const penv = {
    ...process.env, HOME: pasta, DGCLAW_PANEL_PORT: String(PORTA), DGCLAW_PANEL_HOST: '127.0.0.1', DGCLAW_PANEL_PASSWORD: `senha-${'x'.repeat(24)}`,
    DGCLAW_PANEL_PASSWORD_HASH: '', DGCLAW_PANEL_USER: '', DGCLAW_PANEL_BASE: base, DGCLAW_PANEL_CONFIG: cfg, DGCLAW_SAUDE_CHECAR_LOGIN: 'off',
    DGCLAW_PANEL_PROXY_SECRET: '', DGCLAW_PANEL_PROXY_SECRET_FILE: '', ...env,
  };
  if (process.env.DGCLAW_TEST_NODE_PATH) penv.NODE_PATH = process.env.DGCLAW_TEST_NODE_PATH;
  const filho = spawn('node', ['server.js'], { cwd: AQUI, env: penv, stdio: 'ignore' });
  try {
    let pronto = false;
    for (let i = 0; i < 60 && !pronto; i++) {
      try { const r = await fetch(`http://127.0.0.1:${PORTA}${base}/login.html`); pronto = r.status > 0; } catch { await dormir(250); }
    }
    if (!pronto) return false;
    const pedir = async (caminho, { cab = {}, metodo = 'GET' } = {}) => {
      const r = await fetch(`http://127.0.0.1:${PORTA}${base}${caminho}`, { method: metodo, redirect: 'manual', headers: cab });
      return { status: r.status, headers: r.headers, texto: await r.text() };
    };
    await fn(pedir);
    return true;
  } finally { filho.kill(); await dormir(300); }
}

const doProxy = { 'x-dgclaw-proxy': CHAVE_DO_PROXY };
let isolado; let normal; let loginIsolado; let logout; let solto;
const outras = {};
const subiu = await comPainel('/p/ana', { DGCLAW_PANEL_PROXY_SECRET_FILE: arquivoDoProxy }, async (pedir) => {
  isolado = (await pedir('/', { cab: { ...doProxy, 'x-dgclaw-base': BASE_PV } })).texto;
  normal = (await pedir('/', { cab: doProxy })).texto;
  const ruins = {
    'segredo errado': { 'x-dgclaw-proxy': 'valor-errado', 'x-dgclaw-base': BASE_PV },
    'sem segredo': { 'x-dgclaw-base': BASE_PV },
    'token curto demais': { ...doProxy, 'x-dgclaw-base': '/pv/curto' },
    'caminho depois do token': { ...doProxy, 'x-dgclaw-base': `${BASE_PV}/x` },
    'barra dupla': { ...doProxy, 'x-dgclaw-base': '//evil.example' },
    'prefixo errado': { ...doProxy, 'x-dgclaw-base': `/p/${'t'.repeat(30)}` },
    'aspas e tag': { ...doProxy, 'x-dgclaw-base': `/pv/${'a'.repeat(30)}"><script>alert(1)</script>` },
    'barra final': { ...doProxy, 'x-dgclaw-base': `${BASE_PV}/` },
    'longo demais': { ...doProxy, 'x-dgclaw-base': `/pv/${'a'.repeat(401)}` },
  };
  for (const [nome, cab] of Object.entries(ruins)) outras[nome] = (await pedir('/', { cab })).texto;
  loginIsolado = (await pedir('/login.html', { cab: { ...doProxy, 'x-dgclaw-base': BASE_PV } })).texto;
  logout = await pedir('/logout', { metodo: 'POST', cab: { ...doProxy, 'x-dgclaw-base': BASE_PV } });
});
if (!subiu) { console.log('  pulado: o painel não subiu (falta express? use NODE_PATH ou npm i em panel/)'); process.exit(3); }

console.log('\nHTML dentro da moldura (segredo do proxy certo + X-DGClaw-Base válido)');
ok(isolado.includes(`window.DGCLAW_BASE="${BASE_PV}"`), 'DGCLAW_BASE é a base do pedido');
ok(isolado.includes('window.DGCLAW_ISOLADO={"slug":"ana"}'), 'DGCLAW_ISOLADO diz o agente');
const links = [...isolado.matchAll(/(?:href|src)="([^"]*\/(?:css|js|assets)\/[^"]+)"/g)].map((m) => m[1]);
ok(links.length >= 20 && links.every((u) => u.startsWith(`${BASE_PV}/`)), `os ${links.length} css/js/assets usam a base do token`);
ok(!isolado.includes('/p/ana'), 'nenhum caminho /p/ana sobrou no HTML');
ok(!/\{\{[A-Z_]+\}\}/.test(isolado), 'nenhum marcador sobrou sem trocar');
ok(!/\/(casca|menu-lado|tour)\.(css|js)/.test(isolado), 'a casca do Web (/casca.js, /menu-lado.js, /tour.js e os css) não entra');
ok(isolado.includes(`src="${BASE_PV}/js/casca-ponte.js?v=`), 'entra o casca-ponte.js, com ?v=');
ok(isolado.indexOf('casca-ponte.js') < isolado.indexOf('/js/app.js'), 'o casca-ponte vem antes do app.js');
ok(isolado.includes(`src="${BASE_PV}/js/sprite-inline.js?v=`), 'entra o sprite-inline.js (sprite de ícones inline), com ?v=');
ok(!/<use[^>]*href="\/ds\/icones\.svg/.test(isolado) && /<use href="#i-message"/.test(isolado), 'nenhum <use> aponta para o sprite externo: os ícones estáticos usam href="#..."');
ok(/<html lang="pt-BR" class="casca carregando">/.test(isolado), 'a classe da casca fica (esconde o menu antigo do painel)');
ok(isolado.includes('data-dgclaw-ir="conversa"') && !isolado.includes('data-dgclaw-ir="/a/') && !/class="btn-voltar" href="\/a\/ana"/.test(isolado), 'o link "voltar para a conversa" pede à moldura só o NOME do destino em vez de navegar');
ok(loginIsolado.includes(`${BASE_PV}/`) && !loginIsolado.includes('/p/ana'), 'a tela de login também usa a base do pedido');
ok(logout.status === 302 && logout.headers.get('location') === `${BASE_PV}/login.html`, 'sair redireciona para a base do pedido');

console.log('\nSem o cabeçalho, ou com cabeçalho que o painel não aceita, tudo fica como era');
ok(normal.includes('window.DGCLAW_BASE="/p/ana"') && normal.includes('window.DGCLAW_ISOLADO=null'), 'sem X-DGClaw-Base: base fixa e não isolado');
ok(/<use href="\/ds\/icones\.svg#i-message"/.test(normal) && !normal.includes('sprite-inline'), 'sem X-DGClaw-Base: o sprite segue externo, sem o script inline (controle positivo)');
ok(/\/casca\.js/.test(normal) && /\/menu-lado\.js/.test(normal) && /\/tour\.js/.test(normal) && !normal.includes('casca-ponte'), 'sem X-DGClaw-Base: a casca do Web, sem a ponte');
ok(/class="btn-voltar" href="\/a\/ana"/.test(normal) && !normal.includes('data-dgclaw-ir'), 'sem X-DGClaw-Base: o link de voltar é o de sempre');
for (const [nome, html] of Object.entries(outras)) {
  // Sem o segredo certo o painel nem autentica o pedido (vai ao login): o que importa é a base nunca aparecer.
  if (nome === 'segredo errado' || nome === 'sem segredo') ok(!html.includes(BASE_PV) && !html.includes('DGCLAW_ISOLADO={"'), `X-DGClaw-Base sem o segredo certo (${nome}): ignorado, nada da base na resposta`);
  else ok(html === normal, `X-DGClaw-Base ignorado (${nome}): o HTML é o de sempre`);
}

console.log('\nPainel solto (sem plataforma)');
await comPainel('', { DGCLAW_PANEL_PROXY_SECRET_FILE: arquivoDoProxy }, async (pedir) => { solto = (await pedir('/', { cab: { ...doProxy, 'x-dgclaw-base': BASE_PV } })).texto; });
ok(solto.includes('window.DGCLAW_BASE=""') && solto.includes('window.DGCLAW_ISOLADO=null') && !/\/(casca|menu-lado)\./.test(solto) && /<html lang="pt-BR">/.test(solto), 'sem BASE: igual a antes, mesmo que mandem o cabeçalho com o segredo certo');

// ── sprite-inline.js ────────────────────────────────────────────────────────
console.log('\nsprite-inline.js: o sprite de ícones entra inline e os <use> passam a href="#..."');
{
  const uso = (href) => { const at = { href }; return { nodeType: 1, localName: 'use', getAttribute: (k) => at[k] ?? null, setAttribute: (k, v) => { at[k] = v; }, at }; };
  const inicial = [uso('/ds/icones.svg#i-folder'), uso('#i-ja-inline'), uso('https://outro.exemplo/x.svg#i-y')];
  const raiz = { nodeType: 1, localName: 'html', querySelectorAll: () => inicial };
  let observador = null; const buscas = []; const avisos = []; const inseridos = [];
  const ctx = vm.createContext({
    document: { documentElement: raiz, readyState: 'complete', body: { insertBefore: (n) => inseridos.push(n), firstChild: null }, importNode: (n) => ({ ...n, setAttribute() {} }) },
    MutationObserver: class { constructor(f) { observador = f; } observe() {} },
    DOMParser: class { parseFromString() { return { documentElement: { localName: 'svg' }, querySelector: () => null }; } },
    fetch: async (u, o) => { buscas.push({ u, o }); return { ok: true, text: async () => '<svg/>' }; },
    console: { warn: (m) => avisos.push(m) },
  });
  vm.runInContext(fs.readFileSync(path.join(AQUI, 'public/js/sprite-inline.js'), 'utf8'), ctx);
  await new Promise((r) => setTimeout(r, 20));
  ok(inicial[0].at.href === '#i-folder', 'o <use> que já existia passa a href="#i-folder"');
  ok(inicial[1].at.href === '#i-ja-inline' && inicial[2].at.href === 'https://outro.exemplo/x.svg#i-y', 'controle positivo: o que não é do sprite externo fica como estava');
  const novo = uso('/ds/icones.svg#i-brain');
  observador([{ type: 'childList', addedNodes: [novo] }]);
  ok(novo.at.href === '#i-brain', 'o <use> criado depois (pelo JavaScript do painel) também é reescrito');
  ok(buscas.length === 1 && buscas[0].u === '/ds/icones.svg' && buscas[0].o.credentials === 'omit', 'o sprite é buscado uma vez, sem credenciais');
  ok(inseridos.length === 1 && avisos.length === 0, 'o sprite entra inline no documento');
}

// ── casca-ponte.js ───────────────────────────────────────────────────────────
console.log('\ncasca-ponte.js');
const BASE_API = `/pv/${'t'.repeat(24)}.${'m'.repeat(43)}`;
const ORIGEM_WEB = 'https://dgclaw.exemplo.com';
const CRED_A = 'a'.repeat(30);
const CRED_B = 'b'.repeat(30);
function montaAmbiente(comPai, fetchFalso, extra) {
  const enviadas = []; const ouvintes = {}; const docOuvintes = {};
  const pai = { postMessage: (m, alvo, transferidos) => enviadas.push({ m, alvo, transferidos }) };
  // O MessageChannel que a ponte cria: a porta 1 fica com ela e a 2 vai à moldura no 'pronto'.
  const porta = { onmessage: null, enviadas: [], postMessage(m) { this.enviadas.push(m); } };
  const outraPonta = { id: 'porta-2' };
  class CanalFalso { constructor() { this.port1 = porta; this.port2 = outraPonta; } }
  const loc = { hash: (extra && extra.hash) || '', pathname: `${BASE_API}/index.html`, search: '?x=1', href: `${ORIGEM_WEB}${BASE_API}/` };
  const janela = {
    location: loc, addEventListener: (t, f) => { ouvintes[t] = f; }, DGCLAW_BASE: BASE_API,
    document: { addEventListener: (t, f) => { docOuvintes[t] = f; }, documentElement: { dataset: {} } },
  };
  if (fetchFalso) janela.fetch = fetchFalso;
  if (extra && extra.history) janela.history = extra.history;
  janela.window = janela;
  janela.parent = comPai ? pai : janela;
  const ctx = vm.createContext({ window: janela, document: janela.document, location: loc, console, Promise, Object, Array, String, JSON, URL, Headers, Response, setTimeout, clearTimeout, Math, MessageChannel: CanalFalso });
  vm.runInContext(fs.readFileSync(path.join(AQUI, 'public/js/casca-ponte.js'), 'utf8'), ctx);
  return {
    janela, enviadas, ouvintes, docOuvintes, pai, loc, porta, outraPonta,
    recebe: (dados, fonte, portas) => ouvintes.message({ source: fonte === undefined ? pai : fonte, data: dados, ports: portas || [] }),
    doPort: (dados) => porta.onmessage({ data: dados }),
  };
}
// o nonce da abertura: lido do fragmento, apagado de lá (o resto fica) e mandado em 'pronto'
{
  const NONCE = 'c3'.repeat(16);
  const trocas = [];
  const history = { replaceState: (...args) => { trocas.push(args); } };
  const a = montaAmbiente(true, undefined, { hash: `#aba=costs&dgnonce=${NONCE}`, history });
  ok(a.enviadas.length === 1 && a.enviadas[0].m.tipo === 'pronto' && a.enviadas[0].m.nonce === NONCE, "o 'pronto' leva o nonce do fragmento");
  ok(trocas.length === 1 && trocas[0][2] === `${BASE_API}/index.html?x=1#aba=costs`, 'o nonce sai do endereço e o #aba= fica');
  const b = montaAmbiente(true, undefined, { hash: `#dgnonce=${NONCE}`, history: { replaceState: (...args) => { trocas.push(args); } } });
  ok(trocas[1][2] === `${BASE_API}/index.html?x=1`, 'sem outras partes, o fragmento some inteiro');
  const c = montaAmbiente(true, undefined, { hash: '#aba=costs', history });
  ok(c.enviadas[0].m.nonce === null && trocas.length === 2, 'sem nonce, o pronto sai com nonce nulo e o endereço não é mexido');
  const d = montaAmbiente(true, undefined, { hash: '#dgnonce=curto', history });
  ok(d.enviadas[0].m.nonce === null && trocas.length === 2, 'nonce fora do formato é ignorado');
  const avisos = []; const avisoOriginal = console.warn; console.warn = (m) => avisos.push(String(m));
  try {
    const e = montaAmbiente(true, undefined, { hash: `#dgnonce=${NONCE}`, history: { replaceState: () => { throw new Error('bloqueado'); } } });
    ok(e.enviadas[0].m.nonce === null && avisos.length === 1 && !avisos[0].includes(NONCE), 'se não der para apagar o nonce, não abre canal e o aviso não expõe o valor');
  } finally { console.warn = avisoOriginal; }
}
{
  const a = montaAmbiente(true);
  ok(a.enviadas.length === 1 && a.enviadas[0].m.tipo === 'pronto' && a.enviadas[0].m.dgclaw === 1 && a.enviadas[0].alvo === '*', 'ao carregar, avisa a moldura que está pronto');
  const C = a.janela.DGCasca;
  ok(['monta', 'ativa', 'extras', 'tutorialMenu', 'ir'].every((f) => typeof C[f] === 'function'), 'tem a interface que o app.js usa (monta, ativa, extras, tutorialMenu, ir)');
  let tutoriais = 0;
  C.monta({ pagina: 'status', titulo: 'Status', aoTutorial: () => { tutoriais++; } });
  C.ativa('memory', 'Memória'); C.ativa('memory');
  C.extras([{ chave: 'posts', ico: '📷', nome: 'Posts', outro: 'não vai' }, null, { nome: 'sem chave' }]);
  C.tutorialMenu();
  const tipos = a.enviadas.slice(1).map((e) => e.m);
  ok(tipos[0].tipo === 'ativa' && tipos[0].pagina === 'status' && tipos[0].titulo === 'Status', 'monta repassa a página e o título');
  ok(tipos[1].pagina === 'memory' && tipos[1].titulo === 'Memória' && tipos[2].titulo === null, 'ativa repassa a página e o título (ou null quando não vem)');
  ok(tipos[3].tipo === 'extras' && JSON.stringify(tipos[3].lista) === JSON.stringify([{ chave: 'posts', ico: '📷', nome: 'Posts' }]), 'extras manda só chave, ícone e nome');
  ok(tipos[4].tipo === 'tutorial-menu', 'tutorialMenu pede o tutorial do menu à moldura');
  C.ir('conversa');
  ok(a.enviadas.at(-1).m.tipo === 'ir' && a.enviadas.at(-1).m.destino === 'conversa' && !('chave' in a.enviadas.at(-1).m) && !('para' in a.enviadas.at(-1).m), 'ir pede à moldura só o NOME do destino (sem endereço)');
  C.ir('manual', 'inicio.md');
  ok(a.enviadas.at(-1).m.destino === 'manual' && a.enviadas.at(-1).m.chave === 'inicio.md', 'ir leva a chave quando há');
  const alvo = { getAttribute: (n) => ({ 'data-dgclaw-ir': 'painel-aba', 'data-dgclaw-chave': 'status' }[n] || null) };
  let evitou = false;
  a.docOuvintes.click({ target: { closest: (s) => (s === '[data-dgclaw-ir]' ? alvo : null) }, preventDefault: () => { evitou = true; } });
  ok(evitou && a.enviadas.at(-1).m.destino === 'painel-aba' && a.enviadas.at(-1).m.chave === 'status', 'clique em [data-dgclaw-ir] vira pedido de destino à moldura, sem navegar');
  const n = a.enviadas.length;
  a.docOuvintes.click({ target: { closest: () => null }, preventDefault: () => { throw new Error('não devia'); } });
  ok(a.enviadas.length === n, 'clique em outro lugar não faz nada');

  a.recebe({ dgclaw: 1, tipo: 'aba', chave: 'costs' });
  ok(a.loc.hash === '#aba=costs', "mensagem 'aba' da moldura troca o #aba= (o app.js ouve o hashchange)");
  a.loc.hash = '';
  a.recebe({ dgclaw: 1, tipo: 'aba', chave: 'costs' }, { outra: 1 });
  a.recebe({ dgclaw: 1, tipo: 'aba', chave: '../x' });
  a.recebe({ dgclaw: 1, tipo: 'aba', chave: 'a b' });
  a.recebe({ tipo: 'aba', chave: 'costs' });
  a.recebe('texto');
  ok(a.loc.hash === '', 'mensagem de outra janela, sem formato ou com chave inválida é ignorada');
  a.recebe({ dgclaw: 1, tipo: 'tutorial' });
  ok(tutoriais === 1, "mensagem 'tutorial' chama o tutorial da página");
  a.recebe({ dgclaw: 1, tipo: 'tema', valor: 'escuro' });
  ok(a.janela.document.documentElement.dataset.tema === 'escuro', "mensagem 'tema' aplica o tema");
  a.recebe({ dgclaw: 1, tipo: 'tema', valor: '<x>' });
  ok(a.janela.document.documentElement.dataset.tema === 'escuro', 'tema fora de claro/escuro é ignorado');
}
{
  // aberta direto, sem janela de cima: não quebra e não manda nada
  const b = montaAmbiente(false);
  b.janela.DGCasca.ativa('status', 'x');
  b.janela.DGCasca.ir('conversa');
  ok(b.enviadas.length === 0, 'sem janela de cima, a ponte fica calada em vez de quebrar');
}

console.log('\ncasca-ponte.js: a credencial da API, o 401 que renova, o 428 que pede confirmação e o blob');
{
  const chamadas = [];
  let respostas = [];   // fila de respostas do servidor falso
  const json = (status, corpo) => new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });
  const fetchFalso = async (entrada, init) => { chamadas.push({ url: String(entrada), init: init || {}, h: new Headers((init && init.headers) || undefined) }); return respostas.length ? respostas.shift() : json(200, { ok: true }); };
  const a = montaAmbiente(true, fetchFalso);
  const f = a.janela.fetch;
  ok(a.enviadas[0].transferidos.length === 1 && a.enviadas[0].transferidos[0] === a.outraPonta && typeof a.porta.onmessage === 'function', "a ponte cria o canal e transfere uma porta no 'pronto'; fica com a outra");
  const estranha = { onmessage: undefined };
  a.recebe({ dgclaw: 1, tipo: 'canal' }, undefined, [estranha]);
  ok(estranha.onmessage === undefined && a.porta.onmessage !== estranha.onmessage, "uma mensagem 'canal' da janela não troca a porta: a credencial só vai pela que a ponte criou");
  ok(f !== fetchFalso, 'window.fetch foi embrulhado');
  // fora da API: passa direto, sem cabeçalho e sem esperar a credencial
  await f(`${BASE_API}/js/app.js`);
  await f('https://outro.example/api/x');
  await f(`${BASE_API}/apinao`);
  ok(chamadas.length === 3 && chamadas.every((c) => !c.h.get('x-dgclaw-painel')), 'URL fora de BASE/api/ passa direto, sem cabeçalho');
  // dentro da API: espera a credencial, que a moldura entrega por mensagem
  chamadas.length = 0;
  const p1 = f(`${BASE_API}/api/estado`);
  await new Promise((r) => setTimeout(r, 20));
  ok(chamadas.length === 0, 'sem credencial a chamada espera (não vai sem o cabeçalho)');
  a.recebe({ dgclaw: 1, tipo: 'credencial', api: CRED_A });
  await new Promise((r) => setTimeout(r, 10));
  ok(chamadas.length === 0, 'credencial por window.postMessage (de qualquer janela, até a de cima) não vale: só pelo port');
  a.doPort({ dgclaw: 1, tipo: 'credencial', api: CRED_A });
  await p1;
  ok(chamadas.length === 1 && chamadas[0].h.get('x-dgclaw-painel') === CRED_A, 'a chamada sai com o X-DGClaw-Painel');
  await f(new URL(`${ORIGEM_WEB}${BASE_API}/api/outra`), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  ok(chamadas.at(-1).h.get('x-dgclaw-painel') === CRED_A && chamadas.at(-1).h.get('content-type') === 'application/json', 'preserva os outros cabeçalhos e o método');
  // 401 painel_credencial: pede outra e tenta UMA vez
  chamadas.length = 0; const enviadasAntes = a.enviadas.length;
  respostas = [json(401, { ok: false, codigo: 'painel_credencial' }), json(200, { ok: true, segunda: true })];
  const p2 = f(`${BASE_API}/api/estado`);
  await new Promise((r) => setTimeout(r, 20));
  ok(a.enviadas.length === enviadasAntes && a.porta.enviadas.at(-1).tipo === 'credencial', 'em 401 painel_credencial pede credencial nova à moldura, pelo port e não pela janela');
  a.doPort({ dgclaw: 1, tipo: 'credencial', api: CRED_B });
  const r2 = await p2;
  ok(chamadas.length === 2 && chamadas[1].h.get('x-dgclaw-painel') === CRED_B && (await r2.json()).segunda === true, 'repete uma vez com a credencial nova');
  respostas = [json(401, { ok: false, codigo: 'painel_credencial' }), json(401, { ok: false, codigo: 'painel_credencial' }), json(200, { nao: 'devia' })];
  chamadas.length = 0;
  const p3 = f(`${BASE_API}/api/estado`);
  await new Promise((r) => setTimeout(r, 20));
  a.doPort({ dgclaw: 1, tipo: 'credencial', api: CRED_A });
  const r3 = await p3;
  ok(chamadas.length === 2 && r3.status === 401, 'só tenta uma vez: o segundo 401 volta para quem chamou');
  respostas = [json(401, { ok: false, erro: 'outro motivo' })];
  chamadas.length = 0;
  ok((await f(`${BASE_API}/api/estado`)).status === 401 && chamadas.length === 1, '401 sem o código painel_credencial não renova nada');
  // 428: pede confirmação à moldura, com método e caminho, e repete com o bilhete
  chamadas.length = 0;
  respostas = [json(428, { ok: false, codigo: 'confirmar', operacao: 'cofre-aplicar' }), json(200, { ok: true, confirmado: true })];
  const p4 = f(`${BASE_API}/api/cofre`, { method: 'POST', body: JSON.stringify({ envName: 'chave_api_key', valor: 'valor-que-nao-sai-daqui', aplicar: true, provedor: 'outro', extra: 1 }) });
  await new Promise((r) => setTimeout(r, 20));
  const pedido = a.enviadas.at(-1).m;
  ok(pedido.tipo === 'confirmar' && pedido.metodo === 'POST' && pedido.caminho === '/api/cofre' && /^[A-Za-z0-9_-]+$/.test(pedido.id), 'em 428 manda à moldura {tipo:confirmar, id, metodo, caminho, efeitos}');
  ok(JSON.stringify(pedido.efeitos) === JSON.stringify({ envName: 'chave_api_key', aplicar: true, provedor: 'outro', valor: true }), 'os efeitos saem do pedido real: a chave, se reinicia e o provedor, e do segredo só a presença');
  ok(!JSON.stringify(a.enviadas).includes('valor-que-nao-sai-daqui'), 'o valor da chave não sai do painel para a moldura');
  a.doPort({ dgclaw: 1, tipo: 'confirmacao', id: 'outro-id', bilhete: 'x'.repeat(30) });
  a.recebe({ dgclaw: 1, tipo: 'confirmacao', id: pedido.id, bilhete: 'bilhete-de-uso-unico-123456' });
  await new Promise((r) => setTimeout(r, 10));
  ok(chamadas.length === 1, 'confirmação de outro id, ou que não veio pelo port, é ignorada');
  a.doPort({ dgclaw: 1, tipo: 'confirmacao', id: pedido.id, bilhete: 'bilhete-de-uso-unico-123456' });
  const r4 = await p4;
  ok(chamadas.length === 2 && chamadas[1].h.get('x-dgclaw-confirmacao') === 'bilhete-de-uso-unico-123456' && chamadas[1].h.get('x-dgclaw-painel') === CRED_A && (await r4.json()).confirmado, 'repete com o bilhete no X-DGClaw-Confirmacao');
  // cancelar devolve erro (403 com o motivo), sem repetir
  chamadas.length = 0;
  respostas = [json(428, { ok: false, codigo: 'confirmar' })];
  const p5 = f(`${BASE_API}/api/cofre?envName=OUTRA_API_KEY`, { method: 'DELETE' });
  await new Promise((r) => setTimeout(r, 20));
  ok(a.enviadas.at(-1).m.efeitos.envName === 'OUTRA_API_KEY', 'na revogação a chave vem da query');
  a.doPort({ dgclaw: 1, tipo: 'confirmacao', id: a.enviadas.at(-1).m.id, erro: 'Você cancelou a operação. Nada foi feito.' });
  const r5 = await p5; const c5 = await r5.json();
  ok(r5.status === 403 && c5.codigo === 'cancelado' && /cancelou/.test(c5.erro) && c5.error === c5.erro && chamadas.length === 1, 'cancelar devolve um erro com o motivo e não repete o pedido');
  // o segredo nunca vai a log nem a console
  ok(!fs.readFileSync(path.join(AQUI, 'public/js/casca-ponte.js'), 'utf8').match(/console\.\w+\([^)]*(?:credencial|bilhete)\b[^)]*\+/), 'nenhum log concatena a credencial ou o bilhete');
  // blob: baixa com a credencial e devolve um objectURL
  let revogadas = [];
  const URLfalso = Object.assign(function (...x) { return new URL(...x); }, { createObjectURL: () => 'blob:falso-1', revokeObjectURL: (u) => revogadas.push(u) });
  ok(typeof a.janela.DGCasca.urlDeMidia === 'function' && typeof a.janela.DGCasca.baixar === 'function' && typeof a.janela.DGCasca.liberarMidia === 'function', 'a ponte oferece urlDeMidia, baixar e liberarMidia');
}

// ── storage em origem opaca ──────────────────────────────────────────────────
console.log('\nlocalStorage e sessionStorage (lançam erro em origem opaca)');
{
  const dirJs = path.join(AQUI, 'public/js');
  const soltos = [];
  for (const nome of fs.readdirSync(dirJs).filter((n) => n.endsWith('.js'))) {
    const linhas = fs.readFileSync(path.join(dirJs, nome), 'utf8').split('\n');
    linhas.forEach((l, i) => {
      if (!/\b(?:localStorage|sessionStorage)\b/.test(l) || /^\s*(?:\/\/|\*)/.test(l)) return;
      const janela = linhas.slice(Math.max(0, i - 3), i + 1).join('\n');
      if (!/\btry\b/.test(janela)) soltos.push(`${nome}:${i + 1}`);
    });
  }
  ok(soltos.length === 0, `todo acesso a storage está em try/catch${soltos.length ? ` (soltos: ${soltos.join(', ')})` : ''}`);
  const app = fs.readFileSync(path.join(dirJs, 'app.js'), 'utf8');
  ok(!/credentials: 'include'/.test(app), "nenhum fetch do painel usa credentials 'include' (CORS com origem * não aceita)");
}

fs.rmSync(RAIZ, { recursive: true, force: true });
process.exit(falhas ? 1 : 0);

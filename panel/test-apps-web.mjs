// test-apps-web.mjs: um app do agente publicado só abre para o dono, e nunca alcança o painel?
//
// Ponta a ponta de verdade: o DG Claw Web (neste processo), o painel (processo à parte, com BASE e segredo do
// proxy) e um app de exemplo (tests/fixtures/app-web). O que se quer provar está em docs/APPS-WEB.md.
//
// `node test-apps-web.mjs` na pasta do painel.

import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const AQUI = path.dirname(new URL(import.meta.url).pathname);
const require = createRequire(import.meta.url);
try { require.resolve('express'); } catch {
  console.log('  pulado: o painel não sobe sem o express (use NODE_PATH ou npm i em panel/)');
  process.exit(3);
}
const { subirWeb, cliente } = require('../web/test/ajuda');
const { colaboradorAtivo } = require('../web/test/colab-ajuda');

let falhas = 0;
const ok = (cond, oQue) => {
  console.log(`  ${cond ? 'ok  ' : 'FALHOU'}  ${oQue}`);
  if (!cond) falhas++;
};
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

const PAINEL = 'painel.exemplo.org';
const HOST = 'loja-ana.exemplo.org';
const RAIZ = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'apps-web-')));
// Gerado a cada execução: nenhum valor fixo de credencial no repositório.
const SEGREDO = crypto.randomBytes(24).toString('hex');
const arqSegredo = path.join(RAIZ, 'proxy.segredo');
fs.writeFileSync(arqSegredo, `${SEGREDO}\n`, { mode: 0o600 });
const arqEnv = path.join(RAIZ, 'dgclaw.env');
fs.writeFileSync(arqEnv, `DGCLAW_DOMINIO=${PAINEL}\n`);
const casa = path.join(RAIZ, 'casa');
fs.mkdirSync(path.join(casa, '.dgclaw'), { recursive: true });

const portaRecusada = (p) => p === 4001 || (p >= 4300 && p <= 4399) || (p >= 5900 && p <= 6099) || (p >= 8300 && p <= 8399) || (p >= 9222 && p <= 9229);
async function portaLivre() {
  for (;;) {
    const porta = await new Promise((resolve) => {
      const s = net.createServer();
      s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    });
    if (!portaRecusada(porta)) return porta;
  }
}

const processos = [];
async function subir(script, env, pronto) {
  const proc = spawn(process.execPath, [script], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  processos.push(proc);
  let saida = '';
  proc.stdout.on('data', (d) => { saida += d; });
  proc.stderr.on('data', (d) => { saida += d; });
  for (let i = 0; i < 100 && !pronto.test(saida); i++) await espera(100);
  if (!pronto.test(saida)) throw new Error(`não subiu: ${script}\n${saida}`);
  return () => saida;
}

const portaApp = await portaLivre();
const declara = (porta) => fs.writeFileSync(path.join(casa, '.dgclaw', 'apps.json'), JSON.stringify({
  versao: 1,
  apps: [
    { key: 'loja', nome: 'Loja', icone: '🛒', tipo: 'web', porta, fixar: true },
    { key: 'agenda', nome: 'Agenda', tipo: 'web', porta },
    { key: 'sistema', nome: 'Porta do sistema', tipo: 'web', porta: 4300 },
    { key: 'c'.repeat(70), nome: 'Nome longo', tipo: 'web', porta },
  ],
}));
declara(portaApp);
await subir(path.join(AQUI, '..', 'tests', 'fixtures', 'app-web', 'server.js'), { PORT: String(portaApp) }, /rodando/);

const portaPainel = await portaLivre();
const cfgPath = path.join(RAIZ, 'painel.json');
fs.writeFileSync(cfgPath, JSON.stringify({ agentName: 'Ana', agentSlug: 'ana', agentDir: casa, authSalt: 'sal-de-teste' }));
const saidaPainel = await subir(path.join(AQUI, 'server.js'), {
  DGCLAW_PANEL_CONFIG: cfgPath, DGCLAW_PANEL_PORT: String(portaPainel), DGCLAW_PANEL_HOST: '127.0.0.1',
  DGCLAW_PANEL_PASSWORD: crypto.randomBytes(12).toString('hex'), DGCLAW_PANEL_BASE: '/p/ana',
  DGCLAW_PANEL_PROXY_SECRET_FILE: arqSegredo, HOME: casa, DGCLAW_PANEL_PRAZO_ENVIO_MS: '400',
}, /rodando/);

const agente = {
  slug: 'ana', nome: 'Ana', tipo: 'agente', runner: 'http://127.0.0.1:1', agente_id: 'a1', instancia: 'inst-ana',
  home_host: casa, porta_painel: portaPainel, proxy_segredo_arquivo: arqSegredo,
};
const t = await subirWeb({
  agentes: [agente],
  opcoesServidor: { dgclawEnvArquivo: arqEnv, socketApps: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "s-")), "apps.sock"), appsRevalidaMs: 150, appsCacheMs: 0, prazoEnvioMs: 400, email: { enviar: async () => ({ enviado: true }) } },
});
const dono = t.c;

/** Pedido ao Web como se viesse no endereço `host`. */
const noHost = (host) => {
  const c = cliente(t.socketApps);
  return (metodo, caminho, op = {}) => c.pedir(metodo, caminho, { origin: false, ...op, headers: { Host: host, ...(op.headers || {}) } });
};
const app = noHost(HOST);

try {
  await t.login();
  const cookieDono = `dgclaw_sessao=${dono.jar.dgclaw_sessao}`;

  // ─── publicar ─────────────────────────────────────────────────────────────
  const lista = await dono.get('/api/apps-web?agente=ana');
  const loja = lista.json?.declarados?.find((d) => d.key === 'loja');
  ok(lista.status === 200 && loja?.suportado === true && loja.endereco_sugerido === 'loja-ana.exemplo.org', 'lista o app declarado com o endereço sugerido');
  const sistema = lista.json.declarados.find((d) => d.key === 'sistema');
  ok(sistema?.suportado === false && /reservada|sistema/i.test(sistema.motivo || ''), 'o painel recusa a porta de sistema e diz por quê');
  const longo = lista.json.declarados.find((d) => d.nome === 'Nome longo');
  ok(longo?.suportado === false && /64/.test(longo.motivo || ''), 'nome de app comprido aparece com o motivo, sem sumir');
  const nope = await dono.post('/api/apps-web', { json: { agente: 'ana', key: 'sistema', porta: 4300, host: 'x-ana.exemplo.org' } });
  ok(nope.status === 400, 'o Web também recusa a porta de sistema');
  ok((await dono.post('/api/apps-web', { json: { agente: 'ana', key: 'loja', porta: portaApp, host: PAINEL } })).status === 409, 'o endereço do painel não vira app');
  ok((await dono.post('/api/apps-web', { json: { agente: 'ana', key: 'loja', porta: portaApp + 1, host: HOST } })).status === 409, 'porta diferente da declarada não é publicada');
  ok((await dono.pedir('POST', '/api/apps-web', { json: {}, origin: 'https://outro.exemplo.org' })).status === 403, 'publicar exige a origem do painel');

  const pub = await dono.post('/api/apps-web', { json: { agente: 'ana', key: 'loja', porta: portaApp, host: HOST } });
  ok(pub.status === 201 && pub.json.app.url === `https://${HOST}/`, 'publica o app');
  const id = pub.json.app.id;
  ok((fs.statSync(path.join(t.dados, 'apps-web.json')).mode & 0o777) === 0o600, 'o estado é gravado com modo 600');
  const agentes = await dono.get('/api/v1/agents');
  ok(agentes.json.agentes[0].apps_fixos?.[0]?.url === `https://${HOST}/`, 'o app fixado aparece para o dono no menu');

  // ─── sem entrada ──────────────────────────────────────────────────────────
  const semLogin = await app('GET', '/', { headers: { Accept: 'text/html' } });
  ok(semLogin.status === 401 && semLogin.texto.includes(`https://${PAINEL}/apps-entrar?host=${HOST}`) && !semLogin.texto.includes('App de exemplo'), 'sem entrada: 401 com o caminho para entrar');
  ok((await app('GET', '/eco')).status === 401, 'sem entrada: 401 em JSON');
  const comCookieDoPainel = await app('GET', '/eco', { headers: { Cookie: cookieDono } });
  ok(comCookieDoPainel.status === 401, 'o cookie do painel sozinho não abre o app');
  const rotaDoPainel = await app('GET', '/api/v1/agents', { headers: { Cookie: cookieDono } });
  ok(rotaDoPainel.status === 401 && !rotaDoPainel.json?.agentes, 'no endereço do app nenhuma rota do painel responde');

  // ─── entrada do dono ──────────────────────────────────────────────────────
  const semSessao = await cliente(t.porta).get(`/apps-entrar?host=${HOST}`, { headers: { Accept: 'text/html' } });
  ok(semSessao.status === 302 && String(semSessao.headers.location).startsWith('/login?next=') && decodeURIComponent(semSessao.headers.location).includes(`/apps-entrar?host=${HOST}`), 'sem sessão: vai ao login e volta para a entrada');

  const ida = await dono.get(`/apps-entrar?host=${HOST}&volta=%2Fapagar`);
  ok(ida.status === 302 && ida.headers.location.startsWith(`https://${HOST}/__dgclaw/entrar?c=`) && !ida.headers.location.includes('volta'), 'o dono recebe um código, e quem iniciou a entrada não escolhe o caminho');
  const alvo = new URL(ida.headers.location);
  const outroHost = await noHost('outro-ana.exemplo.org')('GET', alvo.pathname + alvo.search);
  ok(!outroHost.headers['set-cookie'], 'o código não vale em outro endereço');
  const entrada = await app('GET', alvo.pathname + alvo.search);
  const biscoito = (entrada.headers['set-cookie'] || [])[0] || '';
  ok(entrada.status === 302 && /^__Host-dgclaw_app=[\w-]{43}; HttpOnly; Secure; SameSite=Lax; Path=\//.test(biscoito), 'o código vira o cookie do app');
  ok((await app('GET', alvo.pathname + alvo.search)).status === 401, 'o código só vale uma vez');
  const cookieApp = biscoito.split(';')[0];
  const autenticado = (metodo, caminho, op = {}) => app(metodo, caminho, { ...op, headers: { Cookie: `${cookieApp}; ${cookieDono}; dgclaw_outra=1; do_app=2; __Host-do_app=2; __Host-app_do=2`, ...(op.headers || {}) } });

  // ─── o que chega ao app ───────────────────────────────────────────────────
  const pagina = await autenticado('GET', '/');
  ok(pagina.status === 200 && pagina.texto.includes('getUserMedia'), 'com a entrada, o app abre');
  ok(!pagina.headers['content-security-policy'] && !pagina.headers['permissions-policy'] && pagina.headers['x-frame-options'] === 'SAMEORIGIN', 'sem CSP nem Permissions-Policy (câmera e microfone livres)');
  const eco = await autenticado('POST', '/eco?x=1', { origin: `https://${HOST}`, corpo: Buffer.alloc(3 * 1024 * 1024, 'a'), headers: { 'X-DGClaw-Usuario': 'forjado', 'Content-Type': 'application/octet-stream' } });
  const h = eco.json?.headers || {};
  ok(eco.status === 200 && eco.json.bytes === 3 * 1024 * 1024 && eco.json.url === '/eco?x=1', 'o envio passa inteiro, no mesmo caminho');
  ok(h.cookie === '__Host-app_do=2', 'o cookie do painel (e todo cookie do DG Claw) não chega ao app');
  ok(!JSON.stringify(h).includes(SEGREDO), 'o segredo do proxy não chega ao app');
  ok(Object.keys(h).filter((k) => k.startsWith('x-dgclaw-')).join() === 'x-dgclaw-app', 'dos cabeçalhos do DG Claw, só o nome do app chega');
  ok(h.host === HOST && h['x-forwarded-proto'] === 'https' && h.origin === `https://${HOST}`, 'o app vê o endereço e a origem dele');
  const faixa = await autenticado('GET', '/faixa', { headers: { Range: 'bytes=2-4' } });
  ok(faixa.status === 206 && faixa.texto === 'cde', 'Range é preservado');
  const resp = await autenticado('GET', '/biscoitos');
  ok(JSON.stringify(resp.headers['set-cookie']) === JSON.stringify(['__Host-app_meu=1; Secure; Path=/']), 'o app não grava cookie de domínio nem com nome do DG Claw');
  ok(!resp.headers['clear-site-data'] && !resp.headers['strict-transport-security'] && !resp.headers['service-worker-allowed'] && !resp.headers['x-dgclaw-app-relay'], 'cabeçalhos que afetam o navegador são cortados');

  const cred = await autenticado('GET', '/eco', { headers: {
    Authorization: 'Basic ZG9ubzp4', 'Cf-Access-Jwt-Assertion': 'x.y.z', 'Cf-Access-Authenticated-User-Email': 'a@exemplo.org',
    Cookie: `${cookieApp}; CF_Authorization=a; CF_AppSession=b; __Host-app_do=2`,
  } });
  const hc = cred.json?.headers || {};
  ok(cred.status === 200 && !hc.authorization && !Object.keys(hc).some((k) => k.startsWith('cf-access-')) && hc.cookie === '__Host-app_meu=1; __Host-app_do=2', 'credenciais do proxy de fora não chegam ao app');
  const cache = await autenticado('GET', '/cache');
  ok(cache.headers['cache-control'] === 'private, no-store' && !['cdn-cache-control', 'cloudflare-cdn-cache-control', 'surrogate-control', 'expires', 'x-accel-expires', 'x-accel-redirect'].some((k) => cache.headers[k]), 'o app não manda nenhum cache guardar a resposta');

  const picado = await new Promise((resolve) => {
    const req = http.request({ socketPath: t.socketApps, method: 'DELETE', path: '/eco', headers: { Host: HOST, Origin: `https://${HOST}`, Cookie: cookieApp, 'Transfer-Encoding': 'chunked' } }, (res) => {
      let corpo = '';
      res.on('data', (d) => { corpo += d; });
      res.on('end', () => resolve(corpo));
    });
    req.on('error', () => resolve(''));
    req.end('abc');
  });
  ok(/"metodo":"DELETE"/.test(picado) && /"bytes":3\b/.test(picado), 'DELETE com corpo em pedaços chega inteiro ao app');

  // ─── prazo de envio ───────────────────────────────────────────────────────
  const lento = (porta, headers, caminho) => new Promise((resolve) => {
    const req = http.request({ ...(typeof porta === 'string' ? { socketPath: porta } : { host: '127.0.0.1', port: porta }), method: 'POST', path: caminho, headers: { 'Content-Length': 6, ...headers } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', () => resolve('derrubada'));
    req.write('abc');
    setTimeout(() => req.end('def'), 1000);
  });
  ok((await lento(t.socketApps, { Host: HOST, Origin: `https://${HOST}`, Cookie: cookieApp }, '/eco')) === 200, 'envio autenticado ao app passa do prazo curto, no Web e no painel');
  ok((await lento(t.socketApps, { Host: HOST, Origin: `https://${HOST}` }, '/eco')) !== 200, 'sem entrada, o envio não ganha prazo longo');
  ok((await lento(portaPainel, { 'Content-Type': 'application/json' }, '/p/ana/login')) === 'derrubada', 'no painel, os outros pedidos caem no prazo');
  const longa = await autenticado('GET', '/aos-poucos');
  ok(longa.status === 200 && longa.texto.includes('fim'), 'resposta longa não é cortada pelo prazo');

  // ─── CSRF e service worker ────────────────────────────────────────────────
  ok((await autenticado('POST', '/eco', { origin: 'https://mal.exemplo.org' })).status === 403, 'escrita de outra origem é recusada');
  ok((await autenticado('POST', '/eco')).status === 403, 'escrita sem Origin é recusada');
  ok((await autenticado('GET', '/eco', { headers: { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'no-cors' } })).status === 403, 'leitura disparada por outro endereço é recusada');
  ok((await autenticado('GET', '/eco', { headers: { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'navigate' } })).texto.includes('url=/'), 'navegar de fora reabre o app na raiz, sem levar o caminho');
  ok((await autenticado('GET', '/sw.js', { headers: { 'Service-Worker': 'script' } })).status === 403, 'service worker é recusado');

  // ─── o app contra o painel ────────────────────────────────────────────────
  ok((await dono.pedir('GET', '/api/v1/agents', { origin: `https://${HOST}` })).status === 403, 'Origin do app não acessa a API');
  ok((await dono.pedir('POST', '/api/apps-web', { origin: `https://${HOST}`, json: {} })).status === 403, 'Origin do app não publica nada');
  ok((await dono.pedir('GET', '/api/v1/agents', { origin: false, headers: { Referer: `https://${HOST}/x` } })).status === 403, 'Referer do app não acessa a API');
  ok((await dono.pedir('GET', '/api/v1/agents', { origin: false, headers: { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'no-cors' } })).status === 403, 'pedido same-site sem origem é recusado');

  // ─── o repasse só atende o Web ────────────────────────────────────────────
  const direto = (cabecalhos, caminho = '/__dgclaw_app__/eco') => fetch(`http://127.0.0.1:${portaPainel}${caminho}`, { headers: cabecalhos });
  const bons = { 'x-dgclaw-proxy': SEGREDO, 'x-dgclaw-app': 'loja', 'x-dgclaw-app-porta': String(portaApp) };
  ok((await direto({ ...bons, 'x-dgclaw-proxy': 'errado' })).status === 403, 'painel: segredo errado não repassa');
  ok((await direto({ ...bons, 'x-dgclaw-app-porta': String(portaPainel) })).status === 403, 'painel: porta não declarada não repassa');
  ok((await direto({ ...bons, 'x-dgclaw-app': 'sistema', 'x-dgclaw-app-porta': '4300' })).status === 403, 'painel: porta de sistema não repassa');
  const peloProxy = await dono.get('/p/ana/__dgclaw_app__/eco', { headers: { 'X-DGClaw-App': 'loja', 'X-DGClaw-App-Porta': String(portaApp) } });
  ok(peloProxy.status === 403, '/p/<agente>/ não alcança o repasse de apps');
  const peloProxy2 = await dono.get('/p/ana/%5F%5Fdgclaw_app__/eco');
  ok(peloProxy2.status === 403, '/p/<agente>/ também recusa o prefixo codificado');

  // ─── colaborador e chave de API ───────────────────────────────────────────
  const colab = await colaboradorAtivo({ t, convida: (corpo) => dono.post('/api/v1/colaboradores', { json: corpo }) });
  ok((await colab.c.get('/api/apps-web?agente=ana')).status === 403, 'colaborador não vê a API de apps');
  ok((await colab.c.post('/api/apps-web', { json: { agente: 'ana', key: 'loja', porta: portaApp, host: HOST } })).status === 403, 'colaborador não publica');
  const colabEntra = await colab.c.get(`/apps-entrar?host=${HOST}`);
  ok(!String(colabEntra.headers.location || '').includes('__dgclaw/entrar'), 'colaborador não ganha código de entrada');
  ok((await app('GET', '/eco', { semCookie: true, headers: { Cookie: `dgclaw_sessao=${colab.c.jar.dgclaw_sessao}` } })).status === 401, 'sessão de colaborador não abre o app');
  const escopos = (await dono.get('/api/v1/chaves-api')).json.escopos;
  const chave = await dono.post('/api/v1/chaves-api', { json: { nome: 'teste', escopos: Array.isArray(escopos) ? escopos.map((e) => e.id || e) : Object.keys(escopos) } });
  const bearer = cliente(t.porta);
  const auth = { Authorization: `Bearer ${chave.json?.token}` };
  ok(chave.status === 201 && (await bearer.get('/api/apps-web', { headers: auth })).status === 403, 'chave de API não vê a API de apps');
  const comChave = await bearer.get(`/apps-entrar?host=${HOST}`, { headers: auth });
  ok(!String(comChave.headers.location || '').includes('__dgclaw/entrar'), 'chave de API não ganha código de entrada');

  // ─── painel antigo e porta que mudou ──────────────────────────────────────
  const antigo = http.createServer((req, res) => {
    if (req.url === '/p/ana/api/apps') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ apps: [{ key: 'loja', tipo: 'web', porta: portaApp, suportado: true }] })); }
    res.writeHead(404); return res.end('nada');
  });
  await new Promise((r) => antigo.listen(0, '127.0.0.1', r));
  const registro = (porta) => fs.writeFileSync(t.agentesPath, JSON.stringify({ versao: 1, agentes: [{ ...agente, porta_painel: porta }] }, null, porta === portaPainel ? 1 : 2));
  registro(antigo.address().port);
  ok((await autenticado('GET', '/')).status === 502, 'painel sem o repasse vira 502, sem devolver a página dele');
  registro(portaPainel);
  antigo.close();
  declara(portaApp + 1);
  ok((await autenticado('GET', '/')).status === 409, 'porta trocada pelo agente não é seguida');
  declara(portaApp);
  ok((await autenticado('GET', '/')).status === 200, 'com a porta aprovada de volta, o app abre');

  // ─── apps.json hostil ─────────────────────────────────────────────────────
  const arqApps = path.join(casa, '.dgclaw', 'apps.json');
  const bom = fs.readFileSync(arqApps, 'utf8');
  const hostil = async (oQue, monta) => {
    fs.rmSync(arqApps);
    monta();
    const r = await autenticado('GET', '/');
    ok(r.status === 409, `apps.json ${oQue} não é lido, e o painel segue respondendo`);
    fs.rmSync(arqApps);
    fs.writeFileSync(arqApps, bom);
  };
  await hostil('como link', () => { fs.writeFileSync(`${arqApps}.alvo`, bom); fs.symlinkSync(`${arqApps}.alvo`, arqApps); });
  await hostil('como FIFO', () => execFileSync('mkfifo', [arqApps]));
  await hostil('grande demais', () => fs.writeFileSync(arqApps, bom + ' '.repeat(300 * 1024)));
  ok((await autenticado('GET', '/')).status === 200, 'com o arquivo de volta, o app abre');

  // ─── sessão encerrada ─────────────────────────────────────────────────────
  const envio = new Promise((resolve) => {
    const req = http.request({ socketPath: t.socketApps, method: 'POST', path: '/eco', headers: { Host: HOST, Origin: `https://${HOST}`, Cookie: cookieApp } }, (res) => { res.resume(); resolve(`status ${res.statusCode}`); });
    req.on('error', () => resolve('derrubada'));
    req.write('começo');
    setTimeout(async () => { await dono.post('/sair', {}); }, 200);
    setTimeout(() => { resolve('continuou aberta'); req.destroy(); }, 4000);
  });
  ok((await envio) === 'derrubada', 'sair do painel derruba um envio em andamento');
  await t.login();
  const volta2 = new URL((await dono.get(`/apps-entrar?host=${HOST}`)).headers.location);
  const cookie2 = (await app('GET', volta2.pathname + volta2.search)).headers['set-cookie'][0].split(';')[0];
  const cedo = await new Promise((resolve) => {
    let resposta = '';
    const s = net.connect(t.socketApps, () => s.write(`POST /cedo HTTP/1.1\r\nHost: ${HOST}\r\nOrigin: https://${HOST}\r\nCookie: ${cookie2}\r\nContent-Length: 100\r\n\r\n`));
    s.on('data', async (d) => {
      const primeira = !resposta.includes('recebendo');
      resposta += d;
      if (primeira && resposta.includes('recebendo')) await dono.post('/sair', {});
    });
    s.on('error', () => {});
    s.on('close', () => resolve(resposta.includes('recebendo') ? 'derrubada' : resposta));
    setTimeout(() => { resolve('continuou aberta'); s.destroy(); }, 4000).unref();
  });
  ok(cedo === 'derrubada', 'sair do painel derruba o envio que continua depois da resposta do app');
  ok((await autenticado('GET', '/eco')).status === 401, 'sair do painel derruba o app');

  // ─── despublicar ──────────────────────────────────────────────────────────
  await t.login();
  ok((await dono.pedir('GET', '/', { origin: false, headers: { Host: HOST } })).status === 421, 'porta do painel: host de app publicado responde 421');
  ok((await dono.pedir('DELETE', `/api/apps-web/${id}`)).status === 200, 'despublica');
  const morto = await app('GET', '/', { headers: { Accept: 'text/html', Cookie: `${cookieApp}; dgclaw_sessao=${dono.jar.dgclaw_sessao}` } });
  ok(morto.status === 404 && !morto.texto.includes('login'), 'endereço despublicado é 404 no socket dos apps');

  // ─── reaproveitar o endereço ──────────────────────────────────────────────
  declara(portaApp);
  const novo = await dono.post('/api/apps-web', { json: { agente: 'ana', key: 'agenda', porta: portaApp, host: HOST } });
  ok(novo.status === 201, 'endereço livre pode ser usado por outro app');
  ok((await app('GET', '/eco', { headers: { Cookie: cookieApp } })).status === 401, 'a entrada da publicação anterior não abre a nova');
  ok((await dono.post('/api/apps-web', { json: { agente: 'ana', key: 'loja', porta: portaApp, host: HOST } })).status === 409, 'endereço de app publicado não é tomado por outro');
  const volta = new URL((await dono.get(`/apps-entrar?host=${HOST}`)).headers.location);
  const limpa = await app('GET', volta.pathname + volta.search, { headers: { Cookie: `__Host-dgclaw_pub=${id}` } });
  ok(limpa.status === 302 && limpa.headers['clear-site-data'] === '"storage", "cache"', 'a marca do app anterior manda o navegador apagar o que ele guardou');

  // ─── logout enquanto o painel do agente responde ──────────────────────────
  await dono.pedir('DELETE', `/api/apps-web/${novo.json.app.id}`);
  let chegou;
  let solta;
  const pedida = new Promise((r) => { chegou = r; });
  const lerdo = http.createServer((req, res) => {
    solta = () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ apps: [{ key: 'loja', tipo: 'web', porta: portaApp, suportado: true }] })); };
    chegou();
  });
  await new Promise((r) => lerdo.listen(0, '127.0.0.1', r));
  registro(lerdo.address().port);
  const atrasada = dono.post('/api/apps-web', { json: { agente: 'ana', key: 'loja', porta: portaApp, host: HOST } });
  await pedida;
  await dono.post('/sair', {});
  solta();
  ok((await atrasada).status === 401, 'sair durante a publicação impede a gravação');
  ok(JSON.parse(fs.readFileSync(path.join(t.dados, 'apps-web.json'), 'utf8')).apps.length === 0, 'nada foi publicado');
  registro(portaPainel);
  lerdo.close();

  ok(!t.log.texto().includes(SEGREDO) && !saidaPainel().includes(SEGREDO), 'o segredo não aparece em log');
} catch (e) {
  falhas++;
  console.log(`  FALHOU  o teste parou: ${e.stack}`);
} finally {
  await t.fechar();
  for (const p of processos) p.kill();
  fs.rmSync(RAIZ, { recursive: true, force: true });
}

console.log(falhas ? `\n${falhas} FALHA(S)` : '\nTUDO CERTO');
process.exit(falhas ? 1 : 0);

// test-tela.mjs: a aba Tela: senha no formato rfbauth, API de status e de troca de senha, e o
// proxy autenticado do noVNC (arquivos por HTTP e WebSocket em bytes crus).
//
// Nada aqui toca um agente de verdade: o "websockify" é um servidor falso numa porta livre, que
// responde HTTP, aceita o upgrade e devolve em eco o que recebe. O painel sobe de verdade
// (server.js) com pasta temporária, como no test-auth.mjs. Todo segredo abaixo é falso.
// `node test-tela.mjs` na pasta do painel (precisa do `npm i` feito).

import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const { validarSenha, gerarRfbauth, gravarRfbauth } = require('./lib/tela-senha.js');
const { buildChavesApi } = require('./lib/chaves-api.js');

let falhas = 0;
function ok(condicao, oQue) {
  if (condicao) console.log(`  ok   ${oQue}`);
  else { console.log(`  FALHOU  ${oQue}`); falhas++; }
}

const RAIZ = fs.mkdtempSync(path.join(os.tmpdir(), 'tela-teste-'));
const SENHA_PAINEL = 'senha-de-teste-bem-longa';
const SEGREDO_PROXY = 'segredo-do-proxy-de-teste';
const modo = (f) => (fs.statSync(f).mode & 0o777).toString(8);

// ─── O formato rfbauth ───────────────────────────────────────────────────────
console.log('\nO arquivo rfbauth (vetores gerados pelo x11vnc -storepasswd)');
ok(gerarRfbauth('Ab3$xY7!').toString('hex') === 'a8efe10f95b88508', "'Ab3$xY7!' -> a8efe10f95b88508");
ok(gerarRfbauth('abc123').toString('hex') === '275ea8d255b012f2', "'abc123' -> 275ea8d255b012f2 (completada com zeros)");
ok(gerarRfbauth('abc123').length === 8, 'sempre 8 bytes');

console.log('\nValidação da senha');
ok(validarSenha('abc123').ok && validarSenha('12345678').ok, '6 e 8 caracteres passam');
ok(!validarSenha('abc12').ok, '5 caracteres: recusa');
{
  const v = validarSenha('123456789');
  ok(!v.ok && /no máximo 8/.test(v.erro) && /só olha os 8 primeiros/.test(v.erro) && v.howToFix, '9 caracteres: recusa e explica o porquê, sem truncar');
}
ok(!validarSenha('senhaçã1').ok && /sem acento/.test(validarSenha('senhaçã1').erro), 'acento: recusa com motivo');
ok(!validarSenha(undefined).ok && !validarSenha('').ok && !validarSenha(123456).ok, 'ausente, vazia e não-texto: recusa');
ok(validarSenha('ab cd 1').ok, 'espaço é caractere imprimível e passa');

console.log('\nGravação atômica');
{
  const arq = path.join(RAIZ, 'g', 'tela', 'vnc.senha');
  gravarRfbauth(arq, 'abc123');
  ok(fs.readFileSync(arq).toString('hex') === '275ea8d255b012f2', 'o arquivo tem os 8 bytes certos');
  ok(modo(arq) === '600', 'o arquivo é modo 600');
  ok(modo(path.dirname(arq)) === '700', 'a pasta criada é modo 700');
  gravarRfbauth(arq, 'Ab3$xY7!');
  ok(fs.readFileSync(arq).toString('hex') === 'a8efe10f95b88508', 'regravar troca o conteúdo');
  ok(fs.readdirSync(path.dirname(arq)).join() === 'vnc.senha', 'nenhum temporário sobra');
  ok(!fs.readFileSync(arq).includes('abc123') && !fs.readFileSync(arq).includes('Ab3$xY7!'), 'a senha em claro não está no disco');
  let msg = '';
  const comum = path.join(RAIZ, 'arquivo-comum');
  fs.writeFileSync(comum, 'x');
  try { gravarRfbauth(path.join(comum, 'vnc.senha'), 'abc123'); } catch (e) { msg = e.message; }
  ok(/Não consegui gravar/.test(msg) && !msg.includes('abc123'), 'falha de gravação diz o que houve, sem a senha');
}

console.log('\nbin/tela-senha.js');
{
  const arq = path.join(RAIZ, 'cli', 'vnc.senha');
  const rodar = (entrada, args) => spawnSync(process.execPath, [path.join(AQUI, 'bin/tela-senha.js'), ...args], { input: entrada, encoding: 'utf8' });
  let r = rodar('abc123\n', ['--arquivo', arq]);
  ok(r.status === 0 && fs.readFileSync(arq).toString('hex') === '275ea8d255b012f2' && modo(arq) === '600', 'lê do STDIN e grava (modo 600)');
  r = rodar('123456789\n', ['--arquivo', arq]);
  ok(r.status === 1 && /no máximo 8/.test(r.stderr), '9 caracteres: sai com 1 e explica');
  ok(fs.readFileSync(arq).toString('hex') === '275ea8d255b012f2', 'a recusa não mexe no arquivo');
  r = rodar('abc123\n', []);
  ok(r.status === 2 && /uso:/.test(r.stderr), 'sem --arquivo: sai com 2 e mostra o uso');
  r = rodar('abc123\n', ['--arquivo', arq, 'abc123']);
  ok(r.status === 2, 'senha como argumento é recusada');
}

// ─── A conta dos caminhos no navegador ───────────────────────────────────────
console.log('\nO caminho do websockify calculado da URL da página (js/tela.js)');
{
  const fonte = fs.readFileSync(path.join(AQUI, 'public/js/tela.js'), 'utf-8');
  const janela = { DGCLAW_BASE: '' };
  new Function('window', 'document', fonte)(janela, { readyState: 'complete', querySelector: () => null });
  const { contaDosCaminhos: conta, passosDoTutorial } = janela.DGTela;
  let c = conta('/');
  ok(c.path === 'tela/websockify' && c.websockify === '/tela/websockify', 'na raiz: path tela/websockify, sem barra no começo');
  ok(c.novnc === '/tela/novnc/vnc.html?path=tela%2Fwebsockify&autoconnect=1&resize=scale&reconnect=1&reconnect_delay=2000', 'na raiz: a URL do noVNC, com reconexão automática');
  c = conta('/p/ana/');
  ok(c.path === 'p/ana/tela/websockify' && c.novnc.startsWith('/p/ana/tela/novnc/vnc.html?path=p%2Fana%2Ftela%2Fwebsockify&'), 'atrás do /p/<agente>/: o prefixo entra no path');
  c = conta('/agente/ana/painel/index.html');
  ok(c.prefixo === '/agente/ana/painel' && c.path === 'agente/ana/painel/tela/websockify', 'com BASE e index.html: o prefixo é o do painel');
  ok(conta('/p/ana').path === 'p/ana/tela/websockify', 'sem barra no fim dá o mesmo caminho');
  // Isolado: o bilhete de uso único vai na query do websockify (dentro do `path` do noVNC), e o noVNC não reconecta sozinho
  c = conta('/pv/tok.mac/', 'BIL_unico-1');
  ok(c.websockifyComBilhete === '/pv/tok.mac/tela/websockify?dgbilhete=BIL_unico-1' && c.websockify === '/pv/tok.mac/tela/websockify', 'com bilhete: o caminho do WebSocket leva ?dgbilhete=, o websockify puro não');
  ok(c.novnc === '/pv/tok.mac/tela/novnc/vnc.html?path=pv%2Ftok.mac%2Ftela%2Fwebsockify&autoconnect=1&resize=scale#dgbilhete=BIL_unico-1', 'com bilhete: a URL do noVNC leva o bilhete só no FRAGMENTO (que o navegador não manda no GET do vnc.html) e SEM reconnect');
  ok(!c.novnc.split('#')[0].includes('dgbilhete'), 'com bilhete: a parte da URL que vai pela rede (caminho e query) não tem o bilhete');
  ok(!conta('/pv/tok.mac/', 'BIL_unico-1').novnc.split('#')[0].includes('BIL_unico-1'), 'o valor do bilhete não aparece fora do fragmento');
  ok(conta('/p/ana/').websockifyComBilhete === '/p/ana/tela/websockify', 'sem bilhete (fora do isolamento): o caminho é o de sempre');

  // A aba abre no formulário da senha quando ainda não há senha.
  const { htmlDaAba } = janela.DGTela;
  const semSenha = htmlDaAba({ ok: true, instalada: true, senha_definida: false, vnc: false, cdp: true, problemas: [{ codigo: 'senha-nao-definida', nivel: 'erro', texto: 'A senha da tela ainda não foi definida.', como_resolver: 'Defina a senha no formulário.' }] });
  ok(semSenha.primeiro === 'senha', 'sem senha: o formulário vem antes de tudo');
  ok(/Defina a senha da tela/.test(semSenha.senha) && /tela-primeira-senha/.test(semSenha.senha) && /porque|protegida por uma senha própria/.test(semSenha.senha), 'sem senha: o título é "Defina a senha da tela" e vem a explicação do porquê');
  ok(semSenha.abrir === '' && !/tela-abrir-btn/.test(semSenha.abrir), 'sem senha: não há botão "Abrir a tela" que levaria a uma conexão que falha');
  ok(/A senha da tela ainda não foi definida\./.test(semSenha.status) && /Defina a senha no formulário\./.test(semSenha.status), 'sem senha: a situação mostra o problema e o que fazer');
  const comSenha = htmlDaAba({ ok: true, instalada: true, senha_definida: true, vnc: true, cdp: true, problemas: [] });
  ok(comSenha.primeiro === 'status' && /tela-abrir-btn/.test(comSenha.abrir) && /Trocar a senha da tela/.test(comSenha.senha) && !/tela-primeira-senha/.test(comSenha.senha), 'com senha: ordem de sempre, botão para abrir e "Trocar a senha da tela"');
  const semTela = htmlDaAba({ ok: true, instalada: false, senha_definida: false, vnc: false, cdp: false, problemas: [{ codigo: 'sem-navegador', nivel: 'erro', texto: 'Este agente foi criado com uma imagem sem a Tela.', como_resolver: 'Peça ao Admin.' }] });
  ok(/imagem sem a Tela/.test(semTela.status) && /Peça ao Admin\./.test(semTela.status), 'imagem sem a Tela: o problema aparece em linguagem de dono');
  const fonteTela = fonte;
  ok(/reconnect=1&reconnect_delay=2000/.test(fonteTela), 'o iframe reconecta sozinho depois que o x11vnc reinicia');
  ok(/bilheteDaTela/.test(fonteTela) && /ISOLADO \? await bilheteDaTela\(\)/.test(fonteTela) && /\/api\/dgclaw\/bilhete-tela/.test(fonteTela), 'isolado: a sonda e o noVNC pedem bilhete de uso único (um para cada)');
  ok(/tela-caiu/.test(fonteTela) && /REABRIR_MAX/.test(fonteTela) && /ev\.source !== quadro\.contentWindow/.test(fonteTela), 'isolado: quando o noVNC avisa que caiu, a aba reabre com bilhete novo (só da janela do noVNC, com limite por minuto)');

  const passos = passosDoTutorial();
  ok(passos.length >= 4 && passos[0].alvo === null && passos.every((p) => p.titulo && p.corpo && p.porque), 'o tutorial: todo passo responde o que é, como funciona e por que está aqui');
  ok(passos.some((p) => /nunca passa pela conversa/.test(p.corpo)), 'o tutorial diz o porquê da tela (a senha nunca passa pela conversa)');
  const html = fs.readFileSync(path.join(AQUI, 'public/index.html'), 'utf-8');
  ok(html.includes('data-tab="tela"') && html.includes('id="panel-tela"') && html.includes('js/tela.js') && html.includes('css/tela.css'), 'o menu, o painel, o script e o css estão no index.html');
  const alvos = [...fonte.matchAll(/alvo: '#([^']+)'/g)].map((m) => m[1]);
  ok(alvos.length === 3 && alvos.every((id) => fonte.includes(`id="${id}"`)), 'todo alvo de passo existe no HTML que o js desenha');
  const dados = [...fonte.matchAll(/data-tutorial="([^"]+)"/g)].map((m) => m[1]);
  ok(dados.every((k) => passos.some((p) => p.chave === k)), 'todo "?" abre um passo que existe');
  ok(!/[—–]/.test(fonte), 'sem travessão no texto da tela');
}

// ─── O websockify falso ──────────────────────────────────────────────────────
async function livre() {
  return new Promise((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
}

const visto = { cabecalhos: null, caminho: null, http: [] };
const conexoesFalsas = new Set();
let vncGrande = false; // o vnc.html falso passa a mandar sem parar, sem Content-Length
const falso = http.createServer((req, res) => {
  visto.http.push({ url: req.url, cabecalhos: req.headers });
  if (vncGrande && req.url.startsWith('/vnc.html')) {
    res.writeHead(200, { 'content-type': 'text/html' });
    const bloco = Buffer.alloc(256 * 1024, 'a');
    const mandar = () => { while (!res.destroyed && res.write(bloco)); if (!res.destroyed) res.once('drain', mandar); };
    res.on('error', () => {});
    mandar();
    return;
  }
  res.writeHead(req.url === '/' ? 200 : (req.url.startsWith('/vnc.html') ? 200 : 404), { 'content-type': 'text/html' });
  res.end(req.url.startsWith('/vnc.html') ? '<html><head><title>x</title></head><body>NOVNC-FALSO</body></html>' : 'ok');
});
falso.on('upgrade', (req, socket) => {
  visto.cabecalhos = req.headers;
  visto.caminho = req.url;
  conexoesFalsas.add(socket);
  const aceite = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${aceite}\r\n\r\n`);
  socket.on('data', (d) => socket.write(d)); // eco de bytes crus
  socket.on('error', () => {});
});
await new Promise((r) => falso.listen(0, '127.0.0.1', r));
const PORTA_FALSA = falso.address().port;
const cdpFalso = http.createServer((req, res) => {
  if (req.url === '/json/version') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"Browser":"Chrome/falso"}'); } else { res.writeHead(404); res.end(); }
});
await new Promise((r) => cdpFalso.listen(0, '127.0.0.1', r));
const PORTA_CDP = cdpFalso.address().port;
const PORTA_VNC_FECHADA = await (async () => { const s = net.createServer().listen(0, '127.0.0.1'); await new Promise((r) => s.once('listening', r)); const pt = s.address().port; await new Promise((r) => s.close(r)); return pt; })();

async function subir(env, nome) {
  const pasta = path.join(RAIZ, nome);
  fs.mkdirSync(pasta, { recursive: true });
  const cfg = path.join(pasta, 'config.json');
  fs.writeFileSync(cfg, JSON.stringify({
    agentName: 'Agente de Teste', agentSlug: 'teste', agentDir: pasta, authSalt: 'sal-de-teste', creatorName: 'Dono de Teste',
    cofreDir: path.join(pasta, 'cofre'), cofreChaveMestra: path.join(pasta, 'cofre.chave'),
    cofreRuntimeDir: path.join(pasta, 'run'), cofreUnidade: 'dgclaw-teste-que-nao-existe-000',
  }));
  const p = await livre();
  const proc = spawn(process.execPath, [path.join(AQUI, 'server.js')], {
    cwd: AQUI,
    env: {
      ...process.env,
      DGCLAW_PANEL_PASSWORD: SENHA_PAINEL, DGCLAW_PANEL_PASSWORD_HASH: '', DGCLAW_PANEL_USER: '',
      DGCLAW_PANEL_PROXY_SECRET: SEGREDO_PROXY, DGCLAW_PANEL_PROXY_SECRET_FILE: '', DGCLAW_PANEL_BASE: '',
      DGCLAW_PANEL_CONFIG: cfg, DGCLAW_PANEL_PORT: String(p), DGCLAW_PANEL_HOST: '127.0.0.1',
      DGCLAW_TELA_NOVNC: `127.0.0.1:${PORTA_FALSA}`, DGCLAW_TELA_CDP: `127.0.0.1:${PORTA_CDP}`,
      DGCLAW_TELA_SENHA_ARQUIVO: path.join(pasta, 'tela', 'vnc.senha'), DGCLAW_TELA_URL_EXTERNA: '',
      DGCLAW_TELA_VNC: `127.0.0.1:${PORTA_VNC_FECHADA}`, DGCLAW_TELA_UNIDADE: path.join(pasta, 'unidade-vnc'), DGCLAW_TELA_CHROME: path.join(pasta, 'chrome'),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const painel = { pasta, porta: p, host: `127.0.0.1:${p}`, saida: '', proc, arquivoSenha: path.join(pasta, 'tela', 'vnc.senha'), fechar: () => proc.kill() };
  painel.url = `http://${painel.host}`;
  proc.stdout.on('data', (d) => { painel.saida += d; });
  proc.stderr.on('data', (d) => { painel.saida += d; });
  for (let i = 0; i < 100 && !/rodando|NÃO SUBI/.test(painel.saida); i++) await new Promise((r) => setTimeout(r, 100));
  return painel;
}

async function entrar(p, base = '') {
  const r = await fetch(`${p.url}${base}/login`, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password: SENHA_PAINEL }).toString(),
  });
  return (r.headers.get('set-cookie') || '').split(';')[0];
}

/** Um cliente WebSocket cru: manda o pedido de upgrade e devolve { status, resto, socket }. */
function upgrade(p, caminho, cabecalhos = {}) {
  return new Promise((resolve) => {
    const s = net.connect(p.porta, '127.0.0.1');
    let buf = Buffer.alloc(0);
    let respondeu = false;
    const extra = Object.entries(cabecalhos).map(([k, v]) => `${k}: ${v}\r\n`).join('');
    s.on('connect', () => s.write(`GET ${caminho} HTTP/1.1\r\nHost: ${p.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n${extra}\r\n`));
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      const fim = buf.indexOf('\r\n\r\n');
      if (fim === -1 || respondeu) return;
      respondeu = true;
      const cab = buf.subarray(0, fim).toString();
      // O corpo da recusa chega num segundo pacote: espera um instante antes de entregar.
      setTimeout(() => resolve({ status: Number(/^HTTP\/1.1 (\d+)/.exec(cab)[1]), cab, corpo: buf.subarray(fim + 4).toString(), socket: s }), 150);
    });
    s.on('error', () => { if (!respondeu) { respondeu = true; resolve({ status: 0, cab: '', corpo: '', socket: s }); } });
    s.on('close', () => { if (!respondeu) { respondeu = true; resolve({ status: 0, cab: '', corpo: buf.toString(), socket: s }); } });
    setTimeout(() => { if (!respondeu) { respondeu = true; resolve({ status: -1, cab: '', corpo: '', socket: s }); } }, 4000);
  });
}

function eco(socket, texto) {
  return new Promise((resolve) => {
    let got = '';
    const t = setTimeout(() => resolve(got), 3000);
    socket.on('data', (d) => { got += d.toString(); if (got.includes(texto)) { clearTimeout(t); resolve(got); } });
    socket.write(texto);
  });
}

// ─── O painel de verdade ─────────────────────────────────────────────────────
const p = await subir({}, 'com-tela');
try {
  console.log('\nGET /api/tela');
  let r = await fetch(`${p.url}/api/tela`);
  ok(r.status === 401, 'sem login: 401');
  const cookie = await entrar(p);
  ok(cookie.startsWith('dash_token='), 'o login do teste funcionou');
  r = await fetch(`${p.url}/api/tela`, { headers: { cookie } });
  let corpo = await r.json();
  ok(r.status === 200 && corpo.ok === true && corpo.instalada === true && corpo.cdp === true, 'websockify e CDP falsos: instalada e cdp verdadeiros');
  ok(corpo.senha_definida === false && corpo.url_externa === null && corpo.caminho_websockify === '/tela/websockify', 'sem rfbauth: senha_definida falso; sem URL externa; caminho do websockify');

  console.log('\nO diagnóstico em GET /api/tela (problemas)');
  ok(Array.isArray(corpo.problemas) && corpo.problemas.every((x) => x.codigo && x.texto && x.como_resolver), 'problemas: lista de { codigo, texto, como_resolver }');
  ok(corpo.problemas.some((x) => x.codigo === 'senha-nao-definida' && /formulário/.test(x.como_resolver)), 'sem senha: o problema senha-nao-definida diz onde definir');
  ok(corpo.problemas.some((x) => x.codigo === 'navegador-alternativo' && x.nivel === 'aviso') && corpo.navegador === 'chromium', 'sem o Google Chrome: aviso do navegador alternativo (Chromium)');
  fs.writeFileSync(path.join(p.pasta, 'chrome'), '');
  corpo = await (await fetch(`${p.url}/api/tela`, { headers: { cookie } })).json();
  ok(!corpo.problemas.some((x) => x.codigo === 'navegador-alternativo') && corpo.navegador === 'google-chrome', 'com o Google Chrome presente: sem aviso, navegador google-chrome');
  ok(!corpo.problemas.some((x) => x.codigo === 'vnc-parado'), 'sem senha, o VNC parado não vira problema (a causa é a senha)');

  console.log('\nPUT /api/tela/senha');
  const put = (senha, extra) => fetch(`${p.url}/api/tela/senha`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', ...extra }, body: JSON.stringify({ senha }),
  });
  r = await put('abc123');
  ok(r.status === 401, 'sem login: 401');
  ok(!fs.existsSync(p.arquivoSenha), 'e nada foi gravado');
  r = await put('123456789', { cookie });
  corpo = await r.json();
  ok(r.status === 400 && /no máximo 8/.test(corpo.error) && corpo.howToFix, '9 caracteres: 400 com o motivo em português');
  ok(!fs.existsSync(p.arquivoSenha), 'a recusa não grava nada');
  r = await put('abc123', { cookie });
  corpo = await r.json();
  ok(r.status === 200 && corpo.ok === true && /desconectado/.test(corpo.aviso), 'senha válida: 200 com o aviso de desconexão');
  ok(fs.readFileSync(p.arquivoSenha).toString('hex') === '275ea8d255b012f2' && modo(p.arquivoSenha) === '600', 'o rfbauth foi gravado, modo 600');
  ok(modo(path.dirname(p.arquivoSenha)) === '700', 'a pasta nasceu com modo 700');
  ok(!p.saida.includes('abc123'), 'a senha não está no log do painel');
  r = await fetch(`${p.url}/api/tela`, { headers: { cookie } });
  ok((await r.json()).senha_definida === true, 'o status passa a dizer senha_definida');
  {
    const c2 = await (await fetch(`${p.url}/api/tela`, { headers: { cookie } })).json();
    ok(c2.vnc === false && c2.problemas.some((x) => x.codigo === 'vnc-parado') && !c2.problemas.some((x) => x.codigo === 'senha-nao-definida'), 'com senha e o x11vnc parado: problema vnc-parado, e a senha deixa de ser problema');
    const vncFalso = net.createServer((s) => s.destroy()).listen(PORTA_VNC_FECHADA, '127.0.0.1');
    await new Promise((res) => vncFalso.once('listening', res));
    const c3 = await (await fetch(`${p.url}/api/tela`, { headers: { cookie } })).json();
    vncFalso.close();
    ok(c3.vnc === true && c3.problemas.length === 0, 'com o x11vnc respondendo: nenhum problema');
  }

  const chaves = buildChavesApi({ agentDir: p.pasta, creatorName: 'Dono de Teste' });
  const chave = chaves.criar({ nome: 'Teste da tela', quem: 'teste' }).token;
  r = await put('outra123', { Authorization: `Bearer ${chave}` });
  corpo = await r.json();
  ok(r.status === 403 && /chave de API/.test(corpo.error) && corpo.howToFix, 'com chave de API Bearer: 403 com motivo');
  ok(fs.readFileSync(p.arquivoSenha).toString('hex') === '275ea8d255b012f2', 'e a senha não mudou');
  r = await fetch(`${p.url}/api/tela`, { headers: { Authorization: `Bearer ${chave}` } });
  ok(r.status === 200, 'a chave de API LÊ o status (só não troca a senha)');

  console.log('\nO substituto de armazenamento (painel em sandbox)');
  {
    const { SHIM } = require('./lib/tela-armazenamento.js');
    const vm = require('node:vm');
    const bloqueada = {};
    for (const n of ['localStorage', 'sessionStorage']) Object.defineProperty(bloqueada, n, { get() { throw new Error('SecurityError: sandboxed'); }, configurable: true });
    bloqueada.console = console;
    vm.runInNewContext(SHIM.replace(/window/g, 'W'), { W: bloqueada, console });
    bloqueada.localStorage.setItem('a', 1);
    ok(bloqueada.localStorage.getItem('a') === '1' && bloqueada.localStorage.getItem('b') === null && bloqueada.localStorage.length === 1 && bloqueada.localStorage.key(0) === 'a', 'sem armazenamento: localStorage vira memória');
    bloqueada.localStorage.removeItem('a'); bloqueada.sessionStorage.setItem('x', 'y'); bloqueada.sessionStorage.clear();
    ok(bloqueada.localStorage.length === 0 && bloqueada.sessionStorage.length === 0, 'removeItem e clear funcionam');
    const normal = { localStorage: { getItem: () => null }, location: { hash: '' } };
    vm.runInNewContext(SHIM.replace(/window/g, 'W'), { W: normal, console });
    ok(normal.localStorage.getItem.toString() === '() => null', 'com armazenamento normal: o script não troca nada');
    // No sandbox o WebSocket do noVNC avisa o painel quando cai (o bilhete é de uso único: a aba reabre com bilhete novo)
    {
      const avisos = []; const ouvintes = [];
      class WSFalso { constructor(url, prot) { this.url = url; this.prot = prot; } addEventListener(t, f) { ouvintes.push([t, f]); } }
      WSFalso.OPEN = 1; WSFalso.CLOSED = 3;
      const sand = { WebSocket: WSFalso, location: { hash: '', pathname: '/pv/t/tela/novnc/vnc.html', search: '?path=x' }, history: { replaceState() {} }, parent: { postMessage: (m, alvo) => avisos.push({ m, alvo }) } };
      for (const n of ['localStorage', 'sessionStorage']) Object.defineProperty(sand, n, { get() { throw new Error('SecurityError: sandboxed'); }, configurable: true });
      vm.runInNewContext(SHIM.replace(/window/g, 'W'), { W: sand, console });
      const ws = new sand.WebSocket('wss://x/y?dgbilhete=b', ['binary']);
      ok(ws instanceof WSFalso && ws.url === 'wss://x/y?dgbilhete=b' && ws.prot[0] === 'binary' && sand.WebSocket.OPEN === 1 && sand.WebSocket.CLOSED === 3, 'no sandbox o WebSocket embrulhado continua sendo um WebSocket (instanceof, url, protocolos, constantes)');
      ouvintes.find(([t]) => t === 'close')[1]();
      ok(avisos.length === 1 && avisos[0].m.tipo === 'tela-caiu' && avisos[0].m.dgclaw === 1 && Object.keys(avisos[0].m).length === 2, 'quando a conexão cai, avisa a janela de cima só com { dgclaw, tipo: tela-caiu }');
      const normalWs = { WebSocket: WSFalso, location: { hash: '' }, localStorage: { getItem: () => null }, sessionStorage: { getItem: () => null }, parent: { postMessage: () => { throw new Error('não devia'); } } };
      vm.runInNewContext(SHIM.replace(/window/g, 'W'), { W: normalWs, console });
      ok(normalWs.WebSocket === WSFalso, 'fora do sandbox o WebSocket não é trocado');
    }
    // O bilhete chega no fragmento: o vnc.html servido o lê, o tira da barra e o acrescenta ao PRIMEIRO WebSocket do websockify
    {
      const trocas = [];
      class WSFalso2 { constructor(url, prot) { this.url = url; this.prot = prot; } addEventListener() {} }
      const sand = { WebSocket: WSFalso2, location: { hash: '#dgbilhete=BIL_unico-1', pathname: '/pv/t/tela/novnc/vnc.html', search: '?path=pv%2Ft%2Ftela%2Fwebsockify&autoconnect=1' }, history: { replaceState: (a, b, url) => trocas.push(url) }, parent: { postMessage() {} } };
      for (const n of ['localStorage', 'sessionStorage']) Object.defineProperty(sand, n, { get() { throw new Error('SecurityError: sandboxed'); }, configurable: true });
      vm.runInNewContext(SHIM.replace(/window/g, 'W'), { W: sand, console });
      ok(trocas.length === 1 && trocas[0] === '/pv/t/tela/novnc/vnc.html?path=pv%2Ft%2Ftela%2Fwebsockify&autoconnect=1', 'o fragmento com o bilhete sai da barra de endereço');
      const outro = new sand.WebSocket('wss://x/pv/t/tela/websockify', ['binary']);
      ok(outro.url === 'wss://x/pv/t/tela/websockify?dgbilhete=BIL_unico-1', 'o primeiro WebSocket do websockify leva o bilhete na query');
      const seg = new sand.WebSocket('wss://x/pv/t/tela/websockify');
      ok(seg.url === 'wss://x/pv/t/tela/websockify', 'o bilhete é de uso único: o segundo WebSocket não o leva');
      // fragmento com lixo ou sem bilhete: nada é acrescentado
      const lixo = { WebSocket: WSFalso2, location: { hash: '#dgbilhete=<x>', pathname: '/a', search: '' }, history: { replaceState() { throw new Error('não devia'); } }, parent: { postMessage() {} } };
      for (const n of ['localStorage', 'sessionStorage']) Object.defineProperty(lixo, n, { get() { throw new Error('SecurityError: sandboxed'); }, configurable: true });
      vm.runInNewContext(SHIM.replace(/window/g, 'W'), { W: lixo, console });
      ok(new lixo.WebSocket('wss://x/tela/websockify').url === 'wss://x/tela/websockify', 'fragmento fora do formato do bilhete é ignorado');
    }
  }

  console.log('\nOs arquivos do noVNC por HTTP');
  r = await fetch(`${p.url}/tela/novnc/vnc.html?autoconnect=1`, { redirect: 'manual' });
  ok(r.status === 302, 'sem login: não entrega o noVNC (redireciona para o login)');
  r = await fetch(`${p.url}/tela/novnc/vnc.html?autoconnect=1`, { headers: { cookie } });
  const htmlNovnc = await r.text();
  ok(r.status === 200 && htmlNovnc.includes('NOVNC-FALSO'), 'com login: o arquivo vem do noVNC falso');
  ok(htmlNovnc.indexOf('<script>') > htmlNovnc.indexOf('<head>') && htmlNovnc.indexOf('<script>') < htmlNovnc.indexOf('<title>') && htmlNovnc.includes('sessionStorage'), 'o vnc.html leva o substituto de localStorage antes de tudo (painel em sandbox)');
  visto.http.length = 0;
  const FICHA_HTTP = 'ficha-do-endereco-so-de-teste.assinatura-so-de-teste';
  r = await fetch(`${p.url}/tela/novnc/vnc.html?path=pv%2F${FICHA_HTTP}%2Ftela%2Fwebsockify&autoconnect=1`, { headers: { cookie, Referer: `${p.url}/pv/${FICHA_HTTP}/`, 'X-DGClaw-Base': `/pv/${FICHA_HTTP}` } });
  ok(r.status === 200 && (await r.text()).includes('NOVNC-FALSO'), 'controle positivo: o vnc.html com a query do navegador abre normalmente');
  await fetch(`${p.url}/tela/novnc/app/ui.js?v=${FICHA_HTTP}`, { headers: { cookie } });
  ok(visto.http.length === 2 && visto.http[0].url === '/vnc.html' && visto.http[1].url === '/app/ui.js', `o noVNC buscou o vnc.html e o estático SEM query (viu: ${visto.http.map((h) => h.url).join(' e ')})`);
  ok(visto.http.every((h) => Object.keys(h.cabecalhos).every((k) => ['accept', 'host', 'connection'].includes(k))) && !JSON.stringify(visto.http).includes(FICHA_HTTP), 'e só com accept e host (e o connection do próprio Node): sem cookie, Referer, X-DGClaw-Base nem a ficha do endereço');
  vncGrande = true;
  r = await fetch(`${p.url}/tela/novnc/vnc.html`, { headers: { cookie } });
  const textoGrande = await r.text();
  vncGrande = false;
  ok(r.status === 502 && /grande demais/.test(textoGrande), 'vnc.html que passa de 2 MB sem Content-Length: 502 com motivo fixo, sem acumular a resposta');
  r = await fetch(`${p.url}/tela/novnc/vnc.html`, { headers: { cookie } });
  ok(r.status === 200 && (await r.text()).includes('NOVNC-FALSO'), 'controle positivo: depois do corte, a página pequena passa');
  r = await fetch(`${p.url}/tela/novnc/%2e%2e%2f%2e%2e%2fetc/passwd`, { headers: { cookie } });
  ok(r.status === 400, 'caminho com .. codificado: 400');
  r = await fetch(`${p.url}/tela/novnc/vnc.html`, { headers: { Authorization: `Bearer ${chave}` }, redirect: 'manual' });
  ok(r.status === 302 || r.status === 401, 'chave de API não abre o noVNC');

  console.log('\nO WebSocket');
  let u = await upgrade(p, '/tela/websockify');
  ok(u.status === 401 && /entrar no painel/.test(u.corpo), 'sem login: 401 com motivo escrito no socket');
  u.socket.destroy();
  u = await upgrade(p, '/tela/websockify', { Authorization: `Bearer ${chave}` });
  ok(u.status === 401, 'com chave de API Bearer: 401 (chave não abre a tela)');
  u.socket.destroy();
  u = await upgrade(p, '/tela/websockify', { Cookie: cookie, Origin: 'https://site-do-mal.exemplo.com' });
  ok(u.status === 403 && /outro|não do endereço/.test(u.corpo), 'cookie com Origin de outro site: 403');
  u.socket.destroy();
  u = await upgrade(p, '/tela/websockify', { Cookie: cookie, 'Sec-Fetch-Site': 'cross-site' });
  ok(u.status === 403, 'cookie com Sec-Fetch-Site cross-site: 403');
  u.socket.destroy();
  u = await upgrade(p, '/outra/coisa', { Cookie: cookie });
  ok(u.status === 404, 'outro caminho de upgrade: 404');
  u.socket.destroy();
  u = await upgrade(p, '/tela/websockify', { 'X-DGClaw-Proxy': 'segredo-errado' });
  ok(u.status === 401, 'segredo do proxy errado: 401');
  u.socket.destroy();

  u = await upgrade(p, '/tela/websockify', { Cookie: cookie, Origin: p.url });
  ok(u.status === 101, 'cookie com Origin da mesma origem: 101');
  ok(visto.caminho === '/websockify', 'o websockify recebeu o caminho /websockify');
  ok(!visto.cabecalhos.cookie && !visto.cabecalhos.origin && !visto.cabecalhos['x-dgclaw-proxy'], 'e não recebeu cookie, Origin nem segredo');
  u.socket.destroy();
  // O noVNC pode ser um servidor à parte: ele recebe só o handshake. Nada de ficha do endereço, cookie, Referer, X-DGClaw-* nem query.
  const FICHA_WS = 'ficha-do-endereco-so-de-teste.assinatura-so-de-teste';
  const VALOR_API = 'valor-de-api-so-de-teste';
  u = await upgrade(p, '/tela/websockify?dgbilhete=bilhete-so-de-teste&x=1', {
    Cookie: cookie, Origin: p.url, Referer: `${p.url}/pv/${FICHA_WS}/tela/novnc/vnc.html`, 'X-DGClaw-Base': `/pv/${FICHA_WS}`, 'X-DGClaw-Qualquer': 'valor',
    'X-DGClaw-Painel': VALOR_API, 'User-Agent': 'navegador-de-teste', 'Sec-WebSocket-Protocol': 'binary', 'Sec-WebSocket-Extensions': 'permessage-deflate', 'X-Forwarded-For': '203.0.113.9',
  });
  ok(u.status === 101, 'o upgrade com todos esses cabeçalhos passa');
  const recebidos = Object.keys(visto.cabecalhos).sort();
  ok(recebidos.every((k) => ['host', 'upgrade', 'connection', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol'].includes(k)), `o noVNC recebeu só cabeçalhos do handshake (recebeu: ${recebidos.join(', ')})`);
  ok(visto.cabecalhos['sec-websocket-protocol'] === 'binary' && !!visto.cabecalhos['sec-websocket-key'] && visto.cabecalhos.upgrade === 'websocket', 'controle positivo: o handshake chegou completo (key, versão, protocolo binary)');
  ok(visto.caminho === '/websockify', 'e o caminho é só /websockify, sem a query com o bilhete');
  ok(!JSON.stringify(visto.cabecalhos).includes(FICHA_WS) && !JSON.stringify(visto.cabecalhos).includes(VALOR_API), 'nada do endereço nem da API chegou ao noVNC');
  const bytes = 'bytes-crus-\x00\x01\x02-do-vnc';
  ok((await eco(u.socket, bytes)).includes(bytes), 'os bytes vão e voltam em eco, pelo repasse');
  u.socket.destroy();
  u = await upgrade(p, '/tela/websockify', { 'X-DGClaw-Proxy': SEGREDO_PROXY, 'X-DGClaw-Usuario': 'Dono' });
  ok(u.status === 101 && (await eco(u.socket, 'via-proxy')).includes('via-proxy'), 'pelo segredo do proxy do DG Claw Web: 101 e eco');
  u.socket.destroy();
  u = await upgrade(p, '/tela/websockify', { Cookie: cookie });
  ok(u.status === 101, 'cookie sem Origin (cliente que não é navegador): 101');
  // Quando o lado de lá cai, o do navegador fecha.
  const fechou = new Promise((res) => u.socket.once('close', () => res(true)));
  for (const c of conexoesFalsas) c.destroy(); // o http.Server não fecha sozinho as conexões já promovidas a WebSocket
  ok(await Promise.race([fechou, new Promise((res) => setTimeout(() => res(false), 3000))]), 'quando o websockify cai, a conexão do navegador fecha também');
  ok(/WebSocket de .* recusado \(401\)/.test(p.saida) && !p.saida.includes(cookie.split('=')[1]), 'a recusa foi registrada no log, sem o cookie');
} finally {
  p.fechar();
}

console.log('\nAtrás de um prefixo (DGCLAW_PANEL_BASE=/p/ana)');
const pb = await subir({ DGCLAW_PANEL_BASE: '/p/ana', DGCLAW_TELA_URL_EXTERNA: 'https://tela-ana.exemplo.com' }, 'com-base');
try {
  const cookie = await entrar(pb, '/p/ana');
  let r = await fetch(`${pb.url}/p/ana/api/tela`, { headers: { cookie } });
  const corpo = await r.json();
  ok(r.status === 200 && corpo.caminho_websockify === '/p/ana/tela/websockify' && corpo.url_externa === 'https://tela-ana.exemplo.com', 'a API responde sob o prefixo, com caminho e URL externa');
  r = await fetch(`${pb.url}/p/ana/tela/novnc/vnc.html`, { headers: { cookie } });
  ok(r.status === 200, 'os arquivos do noVNC saem sob o prefixo');
  let u = await upgrade(pb, '/p/ana/tela/websockify', { Cookie: cookie, Origin: pb.url });
  ok(u.status === 101 && (await eco(u.socket, 'com-base')).includes('com-base'), 'o WebSocket sob o prefixo repassa em eco');
  u.socket.destroy();
  u = await upgrade(pb, '/tela/websockify', { Cookie: cookie });
  ok(u.status === 404, 'o caminho sem o prefixo não existe: 404');
  u.socket.destroy();
} finally {
  pb.fechar();
}

console.log('\nSem websockify (a tela não está instalada)');
const sem = await subir({ DGCLAW_TELA_NOVNC: `127.0.0.1:${await livre()}`, DGCLAW_TELA_CDP: `127.0.0.1:${await livre()}`, DGCLAW_TELA_URL_EXTERNA: 'javascript:alert(1)' }, 'sem-tela');
try {
  const cookie = await entrar(sem);
  const r = await fetch(`${sem.url}/api/tela`, { headers: { cookie } });
  const corpo = await r.json();
  ok(r.status === 200 && corpo.instalada === false && corpo.cdp === false && corpo.senha_definida === false, 'instalada, cdp e senha_definida falsos');
  ok(corpo.url_externa === null && /DGCLAW_TELA_URL_EXTERNA/.test(sem.saida), 'URL externa que não é http(s) é ignorada, com aviso no log');
  const u = await upgrade(sem, '/tela/websockify', { Cookie: cookie });
  ok(u.status === 502 && /não respondeu/.test(u.corpo), 'WebSocket sem tela: 502 com motivo');
  u.socket.destroy();
  const h = await fetch(`${sem.url}/tela/novnc/vnc.html`, { headers: { cookie } });
  ok(h.status === 502 && /ainda não tem tela/.test(await h.text()), 'arquivo do noVNC sem tela: 502 com motivo');
} finally {
  sem.fechar();
}

console.log('\nDiagnóstico: imagem sem a Tela, websockify e CDP parados');
{
  const fechado = async () => `127.0.0.1:${await livre()}`;
  const d1 = await subir({ DGCLAW_TELA_NOVNC: await fechado(), DGCLAW_TELA_CDP: await fechado() }, 'diag-sem-navegador');
  try {
    const ck = await entrar(d1);
    const c = await (await fetch(`${d1.url}/api/tela`, { headers: { cookie: ck } })).json();
    ok(c.problemas.length === 1 && c.problemas[0].codigo === 'sem-navegador' && /Admin/.test(c.problemas[0].como_resolver), 'sem as unidades da Tela: um único problema, sem-navegador, com o que fazer');
    fs.writeFileSync(path.join(d1.pasta, 'unidade-vnc'), '');
    const c2 = await (await fetch(`${d1.url}/api/tela`, { headers: { cookie: ck } })).json();
    const cods = c2.problemas.map((x) => x.codigo);
    ok(cods.includes('websockify-parado') && cods.includes('cdp-parado') && cods.includes('senha-nao-definida') && !cods.includes('sem-navegador'), 'com as unidades e nada respondendo: websockify-parado, cdp-parado e senha-nao-definida');
  } finally { d1.fechar(); }
}

// ─── A atualização automática não derruba a tela (issue #108) ────────────────
// O painel chama refreshCurrentPanel a cada minuto. Aqui o refresh de verdade (recortado do
// app.js) roda contra o tela.js de verdade, num DOM mínimo feito à mão (não há jsdom). O que
// importa: o iframe é o MESMO objeto depois do refresh e a vaga dele não foi movida, porque
// remover ou mover um iframe no documento o recarrega e desconecta quem usa a tela.
console.log('\nAtualização automática não derruba a tela (issue #108)');
{
  const VOID = new Set(['input', 'br', 'img', 'hr']);
  class No {
    constructor(doc, tag, attrs = '') {
      this.doc = doc; this.tag = tag; this.pai = null; this.filhos = [];
      this.id = (/\bid="([^"]*)"/.exec(attrs) || [])[1] || '';
      this.ouvintes = {}; this.value = ''; this.hidden = /\bhidden\b/.test(attrs); this.disabled = false;
      this.dataset = {}; this._html = '';
    }
    get children() { return this.filhos; }
    get innerHTML() { return this._html; }
    set innerHTML(html) {
      this.filhos.forEach((f) => { f.pai = null; this.doc.removidos++; });
      this.filhos = []; this._html = String(html);
      const pilha = [this];
      for (const m of this._html.matchAll(/<(\/)?([a-zA-Z0-9]+)([^>]*)>/g)) {
        const [, fecha, tag, attrs] = m;
        const t = tag.toLowerCase();
        if (fecha) { if (pilha.length > 1) pilha.pop(); continue; }
        const no = new No(this.doc, t, attrs);
        no.pai = pilha[pilha.length - 1]; no.pai.filhos.push(no);
        if (!VOID.has(t) && !attrs.trim().endsWith('/')) pilha.push(no);
      }
    }
    appendChild(f) {
      this.doc.appends.push(f.id);
      if (f.pai) f.pai.filhos = f.pai.filhos.filter((x) => x !== f);
      f.pai = this; this.filhos.push(f); return f;
    }
    contains(n) { for (let x = n; x; x = x.pai) if (x === this) return true; return false; }
    addEventListener(ev, fn) { (this.ouvintes[ev] = this.ouvintes[ev] || []).push(fn); }
    disparar(ev) { (this.ouvintes[ev] || []).forEach((fn) => fn({ preventDefault() {} })); }
    descendentes() { return this.filhos.flatMap((f) => [f, ...f.descendentes()]); }
    querySelector(sel) { return sel === 'iframe' ? (this.descendentes().find((n) => n.tag === 'iframe') || null) : null; }
    get conectado() { let x = this; while (x.pai) x = x.pai; return x === this.doc.corpo; }
  }
  function montarAmbiente(fonteTela, appJs) {
    const doc = { readyState: 'complete', removidos: 0, appends: [], activeElement: null };
    doc.corpo = new No(doc, 'body');
    const raiz = new No(doc, 'div', 'id="tela-root"'); raiz.pai = doc.corpo; doc.corpo.filhos.push(raiz);
    doc.getElementById = (id) => doc.corpo.descendentes().find((n) => n.id === id) || null;
    doc.querySelector = (sel) => (sel === 'iframe' ? doc.corpo.querySelector('iframe') : null);
    doc.querySelectorAll = () => [];
    doc.addEventListener = () => {};
    const resp = { status: 200, corpo: { ok: true, instalada: true, senha_definida: true, vnc: true, cdp: true, problemas: [] } };
    const chamadas = [];
    const fetchFalso = async (url) => {
      chamadas.push(url);
      return { status: resp.status, ok: resp.status < 400, json: async () => resp.corpo };
    };
    const sockets = [];
    class WebSocketFalso { constructor(url) { this.url = url; sockets.push(this); } close() {} }
    const janela = { DGCLAW_BASE: '', location: { pathname: '/', protocol: 'http:', host: 'painel.teste' } };
    new Function('window', 'document', 'fetch', 'WebSocket', fonteTela)(janela, doc, fetchFalso, WebSocketFalso);
    // O refreshCurrentPanel REAL do app.js, com currentTab='tela' e um loadPanel que replica o caso 'tela'.
    const trecho = /async function refreshCurrentPanel\(\) \{[\s\S]*?\n\}\n/.exec(appJs);
    if (!trecho) throw new Error('não achei refreshCurrentPanel no app.js');
    const tabLoaded = {};
    const loadPanel = async (tab, force) => {
      if (tabLoaded[tab] && !force) return;
      tabLoaded[tab] = true;
      if (tab === 'tela') await janela.DGTela.carregar();
    };
    const refresh = new Function('currentTab', 'tabLoaded', 'loadPanel', `${trecho[0]}\nreturn refreshCurrentPanel;`)('tela', tabLoaded, loadPanel);
    return { doc, resp, chamadas, sockets, refresh, carregar: () => loadPanel('tela'), vaga: (v) => doc.getElementById(`tela-vaga-${v}`) };
  }
  const fonte = fs.readFileSync(path.join(AQUI, 'public/js/tela.js'), 'utf-8');
  const appJs = fs.readFileSync(path.join(AQUI, 'public/js/app.js'), 'utf-8');

  async function abrirPeloClique(env) {
    await env.carregar();
    env.doc.getElementById('tela-abrir-btn').disparar('click');
    ok(env.sockets.length === 1 && /\/tela\/websockify$/.test(env.sockets[0].url), 'o clique em "Abrir a tela" testa o WebSocket');
    env.sockets[0].onopen();
  }

  // (a) a tela aberta atravessa três atualizações automáticas.
  {
    const env = montarAmbiente(fonte, appJs);
    await abrirPeloClique(env);
    const iframe = env.doc.querySelector('iframe');
    const vagaAbrir = env.vaga('abrir');
    ok(!!iframe && iframe.conectado, 'a tela abriu pelo clique: há um iframe no documento');
    env.doc.removidos = 0; env.doc.appends.length = 0;
    const antes = env.chamadas.length;
    for (let i = 1; i <= 3; i++) {
      env.resp.corpo = { ok: true, instalada: true, senha_definida: true, vnc: true, cdp: false, problemas: [{ codigo: 'x', nivel: 'erro', texto: `Situação nova ${i}`, como_resolver: 'Aguarde.' }] };
      await env.refresh();
    }
    ok(env.doc.querySelector('iframe') === iframe && iframe.conectado, 'depois de 3 atualizações o MESMO iframe continua no documento');
    ok(env.vaga('abrir') === vagaAbrir && vagaAbrir.contains(iframe), 'a vaga do iframe é o mesmo elemento e ainda o contém');
    ok(!env.doc.appends.includes('tela-vaga-abrir') && env.doc.appends.length === 0, 'nenhuma vaga foi movida (appendChild) nas atualizações');
    ok(env.chamadas.length === antes + 3 && env.chamadas.every((u) => u === '/api/tela'), 'o GET /api/tela foi chamado de novo a cada atualização');
    ok(/Situação nova 3/.test(env.vaga('status').innerHTML) && /não/.test(env.vaga('status').innerHTML), 'a situação mudou no status');
  }

  // (b) resposta com erro, ou "sem senha", com a tela aberta: o iframe não sai do lugar.
  for (const [rotulo, status, corpo] of [
    ['resposta 500', 500, { error: 'falha interna' }],
    ['senha_definida:false', 200, { ok: true, instalada: true, senha_definida: false, vnc: false, cdp: true, problemas: [] }],
  ]) {
    const env = montarAmbiente(fonte, appJs);
    await abrirPeloClique(env);
    const iframe = env.doc.querySelector('iframe');
    const vagaAbrir = env.vaga('abrir');
    env.doc.appends.length = 0;
    env.resp.status = status; env.resp.corpo = corpo;
    await env.refresh();
    ok(env.doc.querySelector('iframe') === iframe && iframe.conectado, `${rotulo} com a tela aberta: o mesmo iframe continua no documento`);
    ok(env.vaga('abrir') === vagaAbrir && env.doc.appends.length === 0, `${rotulo} com a tela aberta: a vaga não foi movida`);
  }

  // (c) a pessoa está digitando a senha nova.
  {
    const env = montarAmbiente(fonte, appJs);
    await env.carregar();
    const campo = env.doc.getElementById('tela-senha-nova');
    campo.value = 'abc123';
    await env.refresh();
    ok(env.doc.getElementById('tela-senha-nova') === campo && campo.conectado && campo.value === 'abc123', 'digitou na senha nova: a atualização preserva o elemento e o valor');
    campo.value = '';
    await env.refresh();
    const novo = env.doc.getElementById('tela-senha-nova');
    ok(novo && novo !== campo && !campo.conectado, 'sem uso, o formulário de senha é redesenhado');
  }

  // Cadeado travado (423) e acesso perdido (403): fecha a tela e limpa a senha digitada.
  for (const status of [401, 423, 403, 404, 'redirecionada', 'nula', 'incompleta']) {
    const env = montarAmbiente(fonte, appJs);
    await abrirPeloClique(env);
    const campo = env.doc.getElementById('tela-senha-nova');
    campo.value = 'abc123';
    const corpos = { redirecionada: {}, nula: null, incompleta: { ok: true } };
    env.resp.status = status in corpos ? 200 : status;
    env.resp.corpo = status in corpos ? corpos[status] : { ok: false, erro: 'recusado' };
    await env.refresh();
    ok(!env.doc.querySelector('iframe'), `resposta ${status}: a tela é fechada`);
    ok(!campo.conectado && env.doc.getElementById('tela-senha-nova').value === '', `resposta ${status}: a senha digitada some do formulário`);
  }

  // A senha foi definida em outro aparelho: o formulário passa a ser o de troca.
  {
    const env = montarAmbiente(fonte, appJs);
    env.resp.corpo = { ok: true, instalada: true, senha_definida: false, vnc: false, cdp: true, problemas: [] };
    await env.carregar();
    env.doc.getElementById('tela-senha-nova').value = 'abc123';
    env.resp.corpo = { ...env.resp.corpo, senha_definida: true, vnc: true };
    await env.refresh();
    ok(/Trocar a senha da tela/.test(env.vaga('senha').innerHTML) && env.doc.getElementById('tela-senha-nova').value === '', 'senha definida em outro aparelho: o formulário vira o de troca, vazio');
  }

  // O clique em "Abrir" durante uma atualização que volta travada não monta a tela.
  {
    const env = montarAmbiente(fonte, appJs);
    await env.carregar();
    env.resp.status = 423; env.resp.corpo = { ok: false, erro: 'recusado' };
    const atualizando = env.refresh();
    env.doc.getElementById('tela-abrir-btn').disparar('click');
    await atualizando;
    if (env.sockets[0].onopen) env.sockets[0].onopen();
    ok(!env.doc.querySelector('iframe'), 'travou enquanto a tela abria: a abertura é cancelada');
  }

  // Primeira senha gravada e a consulta seguinte negada: nenhuma conexão é pedida.
  {
    const env = montarAmbiente(fonte, appJs);
    env.resp.corpo = { ok: true, instalada: true, senha_definida: false, vnc: false, cdp: true, problemas: [] };
    await env.carregar();
    for (const id of ['tela-senha-nova', 'tela-senha-repetir']) env.doc.getElementById(id).value = 'abc123';
    env.doc.getElementById('tela-form-senha').disparar('submit');
    env.resp.corpo = { ok: true };
    await Promise.resolve();
    env.resp.status = 423; env.resp.corpo = { ok: false, erro: 'recusado' };
    await new Promise((r) => setTimeout(r, 50));
    ok(env.sockets.length === 0, 'senha gravada e consulta negada: nenhuma conexão é pedida');
  }

  // Negativa no meio da espera pelo x11vnc: a abertura automática termina ali.
  {
    const env = montarAmbiente(fonte, appJs);
    env.resp.corpo = { ok: true, instalada: true, senha_definida: false, vnc: false, cdp: true, problemas: [] };
    await env.carregar();
    for (const id of ['tela-senha-nova', 'tela-senha-repetir']) env.doc.getElementById(id).value = 'abc123';
    env.resp.corpo = { ...env.resp.corpo, senha_definida: true };
    env.doc.getElementById('tela-form-senha').disparar('submit');
    await new Promise((r) => setTimeout(r, 200));
    env.resp.status = 423; env.resp.corpo = { ok: false, erro: 'recusado' };
    await new Promise((r) => setTimeout(r, 1600));
    const n = env.chamadas.length;
    await new Promise((r) => setTimeout(r, 1700));
    ok(env.sockets.length === 0 && env.chamadas.length === n, 'negativa durante a espera do x11vnc: a abertura termina');
  }

  // Um 502 no meio da espera é passageiro: a consulta se repete e a tela abre.
  {
    const env = montarAmbiente(fonte, appJs);
    const corpo = { ok: true, instalada: true, senha_definida: false, vnc: false, cdp: true, problemas: [] };
    env.resp.corpo = corpo;
    await env.carregar();
    for (const id of ['tela-senha-nova', 'tela-senha-repetir']) env.doc.getElementById(id).value = 'abc123';
    env.resp.corpo = { ...corpo, senha_definida: true };
    env.doc.getElementById('tela-form-senha').disparar('submit');
    await new Promise((r) => setTimeout(r, 200));
    env.resp.status = 502; env.resp.corpo = {};
    await new Promise((r) => setTimeout(r, 1600));
    ok(env.sockets.length === 0, '502 durante a espera: ainda não abre');
    env.resp.status = 200; env.resp.corpo = { ...corpo, senha_definida: true, vnc: true };
    await new Promise((r) => setTimeout(r, 1600));
    ok(env.sockets.length === 1, '502 durante a espera: a consulta se repete e a tela abre');
    env.sockets[0].onopen();
  }

  // A senha deixou de existir com a tela aberta: fechar tira o botão "Abrir".
  {
    const env = montarAmbiente(fonte, appJs);
    await abrirPeloClique(env);
    env.resp.corpo = { ok: true, instalada: true, senha_definida: false, vnc: false, cdp: true, problemas: [] };
    await env.refresh();
    env.doc.getElementById('tela-abrir-btn').disparar('click');
    ok(env.sockets.length === 1, 'sem senha, o botão de abrir não pede outra conexão');
    env.doc.getElementById('tela-fechar-btn').disparar('click');
    ok(!env.doc.getElementById('tela-abrir-btn'), 'sem senha, fechar a tela tira o botão de abrir');
  }

  // (d) abrindo (WebSocket sem onopen): a atualização não chama a API nem desmonta nada.
  {
    const env = montarAmbiente(fonte, appJs);
    await env.carregar();
    env.doc.getElementById('tela-abrir-btn').disparar('click');
    const filhos = [...env.vaga('abrir').filhos]; const botao = env.doc.getElementById('tela-abrir-btn');
    const chamadasAntes = env.chamadas.length; env.doc.removidos = 0; env.doc.appends.length = 0;
    await env.refresh();
    ok(env.chamadas.length === chamadasAntes, 'abrindo a tela: a atualização não chama a API');
    ok(env.doc.removidos === 0 && env.doc.appends.length === 0 && env.doc.getElementById('tela-abrir-btn') === botao && env.vaga('abrir').filhos.every((f, i) => f === filhos[i]), 'abrindo a tela: nada foi desmontado');
    env.sockets[0].onopen();
  }
}

falso.close(); cdpFalso.close();
fs.rmSync(RAIZ, { recursive: true, force: true });
console.log(`\n${falhas === 0 ? 'TUDO CERTO' : `${falhas} FALHA(S)`}\n`);
process.exit(falhas === 0 ? 0 : 1);

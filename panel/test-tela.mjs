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

  // A aba abre no formulário da senha quando ainda não há senha.
  const { htmlDaAba } = janela.DGTela;
  const semSenha = htmlDaAba({ ok: true, instalada: true, senha_definida: false, vnc: false, cdp: true, problemas: [{ codigo: 'senha-nao-definida', nivel: 'erro', texto: 'A senha da tela ainda não foi definida.', como_resolver: 'Defina a senha no formulário.' }] });
  ok(semSenha.primeiro === 'senha', 'a senha vem sempre primeiro');
  ok(/Primeiro acesso\? Crie a senha da Tela/.test(semSenha.senha) && /tela-form-senha/.test(semSenha.senha) && !/tela-senha-alterar/.test(semSenha.senha), 'sem senha: cartão de destaque com o formulário já aberto');
  ok(/Primeiro acesso\? Crie a senha da Tela/.test(semSenha.senha) && /tela-primeira-senha/.test(semSenha.senha) && /porque|protegida por uma senha própria/.test(semSenha.senha), 'sem senha: vem a explicação do porquê');
  ok(semSenha.abrir === '' && !/tela-abrir-btn/.test(semSenha.abrir), 'sem senha: não há botão "Abrir a tela" que levaria a uma conexão que falha');
  ok(/A senha da tela ainda não foi definida\./.test(semSenha.status) && /Defina a senha no formulário\./.test(semSenha.status), 'sem senha: a situação mostra o problema e o que fazer');
  const comSenha = htmlDaAba({ ok: true, instalada: true, senha_definida: true, vnc: true, cdp: true, problemas: [] });
  ok(/tela-abrir-btn/.test(comSenha.abrir) && /tela-cheia-btn/.test(comSenha.abrir) && !/tela-primeira-senha/.test(comSenha.senha), 'com senha: botões de abrir e de tela cheia, sem o texto de primeiro acesso');
  ok(/Senha da Tela definida\. Ao abrir a Tela, digite essa senha \(é diferente da senha do painel\)\./.test(comSenha.senha) && /Alterar senha/.test(comSenha.senha) && !/tela-form-senha/.test(comSenha.senha), 'com senha: cartão compacto e formulário oculto atrás de "Alterar senha"');
  ok((comSenha.status.match(/class="tela-chip /g) || []).length === 3 && /Instalada: <b>sim/.test(comSenha.status) && /id="tela-status"/.test(comSenha.status), 'a situação são 3 selos curtos e mantém o id #tela-status');
  ok(/Navegador: <b>não consegui ver/.test(htmlDaAba({ ok: true, instalada: true, senha_definida: true, vnc: true, cdp: null, problemas: [] }).status), 'valor nulo continua como "não consegui ver"');
  const semTela = htmlDaAba({ ok: true, instalada: false, senha_definida: false, vnc: false, cdp: false, problemas: [{ codigo: 'sem-navegador', nivel: 'erro', texto: 'Este agente foi criado com uma imagem sem a Tela.', como_resolver: 'Peça ao Admin.' }] });
  ok(/imagem sem a Tela/.test(semTela.status) && /Peça ao Admin\./.test(semTela.status), 'imagem sem a Tela: o problema aparece em linguagem de dono');
  const fonteTela = fonte;
  ok(/reconnect=1&reconnect_delay=2000/.test(fonteTela), 'o iframe reconecta sozinho depois que o x11vnc reinicia');

  const { slugDoCaminho: slugDe, urlConversaLado: urlConv, mensagemDaConversa: msgConv } = janela.DGTela;
  ok(slugDe('/p/ana/') === 'ana' && slugDe('/p/ana') === 'ana' && slugDe('/p/ana/index.html') === 'ana' && slugDe('/p/meu-agente-2/x/y') === 'meu-agente-2', 'slug: caminhos /p/<slug>/... válidos');
  ok(slugDe('/p/ana%2D1/') === 'ana-1', 'slug: codificado é decodificado');
  ok(slugDe('/p/ana//') === 'ana' && slugDe('/p//ana/') === null, 'slug: barra extra depois vale, segmento vazio não');
  ok(['/p/Ana/', '/p/a.b/', '/p//', '/p/../x', '/p/./', '/p/%2e%2e/', '/p/-ana/', '/p/%E0%A4%A/', '/p/' + 'a'.repeat(64) + '/'].every((c) => slugDe(c) === null), 'slug: maiúscula, ponto, vazio, "..", hífen no começo, % quebrado e 64 caracteres são recusados');
  ok(['/', '/agente/ana/painel/', '/x/p/ana/', '/pp/ana/', '', null, undefined].every((c) => slugDe(c) === null), 'slug: sem /p/ no começo devolve null');
  ok(urlConv('ana') === '/a/ana?embutida=1&contexto=tela' && urlConv('Ana') === null && urlConv('a/b') === null && urlConv(null) === null, 'urlConversaLado: monta a URL e recusa slug inválido');
  const urlValida = janela.DGTela.urlDaConversaValida;
  ok(urlValida('/a/ana', '?embutida=1&contexto=tela', 'ana') && urlValida('/a/ana/', '?contexto=tela&embutida=1', 'ana'), 'urlDaConversaValida: aceita /a/<slug> com os dois parâmetros');
  ok(!urlValida('/a/ana', '', 'ana') && !urlValida('/a/ana', '?embutida=1', 'ana') && !urlValida('/conectar', '?embutida=1&contexto=tela', 'ana') && !urlValida('/a/ana/x', '?embutida=1&contexto=tela', 'ana') && !urlValida('/a/bia', '?embutida=1&contexto=tela', 'ana'), 'urlDaConversaValida: recusa sem parâmetros, outra página ou outro agente');
  const destino = janela.DGTela.destinoDoQuadro;
  ok(destino('/a/ana', '?embutida=1&contexto=tela', 'ana') === 'manter' && destino('/login', '', 'ana') === 'manter' && destino('/cadeado', '?next=x', 'ana') === 'manter', 'destinoDoQuadro: conversa válida, login e cadeado ficam');
  ok(destino('/a/ana', '', 'ana') === 'repor' && destino('/a/ana/', '?x=1', 'ana') === 'repor', 'destinoDoQuadro: a conversa sem os parâmetros é reposta');
  ok(destino('/a/admin', '?texto=x', 'ana') === 'janela' && destino('/conectar', '', 'ana') === 'janela', 'destinoDoQuadro: outra página abre na janela principal');
  {
    const w = {}; const o = 'https://painel.teste';
    const boa = { origin: o, source: w, data: { tipo: 'dgclaw:tela-conversa', ocupado: true } };
    ok(msgConv(boa, o, w).ocupado === true && msgConv({ ...boa, data: { tipo: 'dgclaw:tela-conversa', ocupado: false } }, o, w).ocupado === false, 'mensagem válida devolve { ocupado }');
    ok(msgConv({ ...boa, origin: 'https://outro.teste' }, o, w) === null, 'mensagem: origem errada');
    ok(msgConv({ ...boa, source: {} }, o, w) === null && msgConv(boa, o, null) === null && msgConv(boa, o, undefined) === null, 'mensagem: janela de origem errada ou ausente');
    ok(msgConv({ ...boa, data: { tipo: 'outra', ocupado: true } }, o, w) === null && msgConv({ ...boa, data: { tipo: 'dgclaw:tela-conversa ', ocupado: true } }, o, w) === null, 'mensagem: tipo errado');
    ok(['sim', 1, 0, null, undefined].every((v) => msgConv({ ...boa, data: { tipo: 'dgclaw:tela-conversa', ocupado: v } }, o, w) === null), 'mensagem: ocupado que não é booleano');
    ok([null, undefined, 'texto', 5, [], [1]].every((d) => msgConv({ ...boa, data: d }, o, w) === null) && msgConv(null, o, w) === null, 'mensagem: data nula, não objeto ou evento ausente');
  }

  const passos = passosDoTutorial();
  ok(passos.length >= 6 && passos.some((p) => p.chave === 'cheia') && passos.some((p) => p.chave === 'conversa') && passos.find((p) => p.chave === 'cheia').alvo === null && passos[0].alvo === null && passos.every((p) => p.titulo && p.corpo && p.porque), 'o tutorial: todo passo responde o que é, como funciona e por que está aqui');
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

const visto = { cabecalhos: null, caminho: null };
const conexoesFalsas = new Set();
const falso = http.createServer((req, res) => {
  res.writeHead(req.url === '/' ? 200 : (req.url.startsWith('/vnc.html') ? 200 : 404), { 'content-type': 'text/html' });
  res.end(req.url.startsWith('/vnc.html') ? 'NOVNC-FALSO' : 'ok');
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

  console.log('\nOs arquivos do noVNC por HTTP');
  r = await fetch(`${p.url}/tela/novnc/vnc.html?autoconnect=1`, { redirect: 'manual' });
  ok(r.status === 302, 'sem login: não entrega o noVNC (redireciona para o login)');
  r = await fetch(`${p.url}/tela/novnc/vnc.html?autoconnect=1`, { headers: { cookie } });
  ok(r.status === 200 && (await r.text()) === 'NOVNC-FALSO', 'com login: o arquivo vem do noVNC falso');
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
      this.dataset = {}; this._html = ''; this.classes = new Set(/\bclass="([^"]*)"/.exec(attrs) ? /\bclass="([^"]*)"/.exec(attrs)[1].split(/\s+/) : []);
      this.classList = { toggle: (n, on) => { if (on) this.classes.add(n); else this.classes.delete(n); }, contains: (n) => this.classes.has(n) };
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
    remove() { if (this.pai) { this.pai.filhos = this.pai.filhos.filter((x) => x !== this); this.doc.removidos++; this.pai = null; } }
    contains(n) { for (let x = n; x; x = x.pai) if (x === this) return true; return false; }
    addEventListener(ev, fn) { (this.ouvintes[ev] = this.ouvintes[ev] || []).push(fn); }
    disparar(ev, dados) { (this.ouvintes[ev] || []).forEach((fn) => fn({ preventDefault() {}, ...dados })); }
    descendentes() { return this.filhos.flatMap((f) => [f, ...f.descendentes()]); }
    querySelector(sel) { return sel === 'iframe' ? (this.descendentes().find((n) => n.tag === 'iframe') || null) : null; }
    get conectado() { let x = this; while (x.pai) x = x.pai; return x === this.doc.corpo; }
  }
  function montarAmbiente(fonteTela, appJs, opcoes = {}) {
    const doc = { readyState: 'complete', removidos: 0, appends: [], activeElement: null };
    doc.corpo = new No(doc, 'body');
    const raiz = new No(doc, 'div', 'id="tela-root"'); raiz.pai = doc.corpo; doc.corpo.filhos.push(raiz);
    doc.getElementById = (id) => doc.corpo.descendentes().find((n) => n.id === id) || null;
    doc.querySelector = (sel) => (sel === 'iframe' ? doc.corpo.querySelector('iframe') : null);
    doc.querySelectorAll = () => [];
    const ouvidos = { doc: {}, janela: {}, media: {} };
    doc.addEventListener = (t, fn) => { ouvidos.doc[t] = fn; };
    const resp = { status: 200, corpo: { ok: true, instalada: true, senha_definida: true, vnc: true, cdp: true, problemas: [] } };
    const chamadas = [];
    const fetchFalso = async (url) => {
      chamadas.push(url);
      return { status: resp.status, ok: resp.status < 400, json: async () => resp.corpo };
    };
    const sockets = [];
    class WebSocketFalso { constructor(url) { this.url = url; sockets.push(this); } close() {} }
    const janela = { DGCLAW_BASE: '', location: { pathname: opcoes.pathname || '/', protocol: 'http:', host: 'painel.teste', origin: 'http://painel.teste' } };
    janela.addEventListener = (t, fn) => { ouvidos.janela[t] = fn; };
    if (opcoes.larga !== undefined) janela.matchMedia = () => ({ get matches() { return opcoes.larga; }, addEventListener(t, fn) { ouvidos.media[t] = fn; }, removeEventListener() {} });
    doc.body = doc.corpo; doc.corpo.style = {};
    // A seção Tela do painel (no index.html ela existe desde o começo) e o vigia dela.
    const secao = new No(doc, 'section', 'id="panel-tela" class="panel active"'); secao.pai = doc.corpo; doc.corpo.filhos.push(secao);
    const vigias = [];
    class MutationObserverFalso { constructor(fn) { this.fn = fn; vigias.push(this); } observe() {} }
    new Function('window', 'document', 'fetch', 'WebSocket', 'MutationObserver', fonteTela)(janela, doc, fetchFalso, WebSocketFalso, MutationObserverFalso);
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
    return { doc, janela, ouvidos, opcoes, secao, vigias, resp, chamadas, sockets, refresh, carregar: () => loadPanel('tela'), vaga: (v) => doc.getElementById(`tela-vaga-${v}`) };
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
    ok(!env.doc.getElementById('tela-form-senha') && !!env.doc.getElementById('tela-senha-alterar'), 'com senha definida, o formulário começa oculto');
    env.doc.getElementById('tela-senha-alterar').disparar('click');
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
    env.doc.getElementById('tela-senha-alterar').disparar('click');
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
    ok(/Alterar senha/.test(env.vaga('senha').innerHTML) && !env.doc.getElementById('tela-senha-nova'), 'senha definida em outro aparelho: o cartão vira o compacto, sem o que foi digitado');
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

  // Tela cheia e conversa ao lado: nada é movido, e o iframe da tela sobrevive a tudo.
  for (const larga of [true, false]) {
    const env = montarAmbiente(fonte, appJs, { pathname: '/p/ana/', larga });
    await abrirPeloClique(env);
    const iframe = env.doc.querySelector('iframe');
    const janelaEl = env.doc.getElementById('tela-janela');
    const eh = (c) => janelaEl.classList.contains(c);
    const rotulo = larga ? 'larga' : 'estreita';
    ok(!env.doc.getElementById('tela-cheia-btn').hidden && !eh('tela-cheia'), `${rotulo}: com a tela aberta o botão "Tela cheia" aparece`);
    env.doc.appends.length = 0; env.doc.removidos = 0;
    env.doc.getElementById('tela-cheia-btn').disparar('click');
    ok(eh('tela-cheia') && env.doc.corpo.style.overflow === 'hidden', `${rotulo}: tela cheia liga a classe e trava a rolagem`);
    const conv = () => env.doc.getElementById('tela-conversa-iframe');
    ok(!conv() && eh('conv-recolhida') && !eh('conv-gaveta'), `${rotulo}: ao entrar em tela cheia a conversa começa recolhida e sem iframe`);
    env.doc.getElementById('tela-conversa-btn').disparar('click');
    if (larga) ok(!!conv() && !eh('conv-recolhida') && /^\/a\/ana\?embutida=1&contexto=tela$/.test(env.doc.getElementById('tela-conversa-corpo').innerHTML.match(/src="([^"]+)"/)[1].replace(/&amp;/g, '&')), 'larga: o botão Conversa abre a coluna, com a URL do agente');
    else ok(!!conv() && eh('conv-gaveta'), 'estreita: o botão abre a gaveta e cria o iframe da conversa');
    const ifc = conv();
    const msg = (ocupado, source = ifc.contentWindow, origin = 'http://painel.teste') => env.ouvidos.janela.message({ origin, source, data: { tipo: 'dgclaw:tela-conversa', ocupado } });
    ifc.contentWindow = {};
    msg(true);
    ok(eh('tela-agente-ativo') && !env.doc.getElementById('tela-barra-ocupado').hidden, `${rotulo}: ocupado liga o brilho e o texto da barra`);
    msg(false);
    ok(!eh('tela-agente-ativo') && env.doc.getElementById('tela-barra-ocupado').hidden, `${rotulo}: ocupado false desliga`);
    msg(true, {}); msg(true, ifc.contentWindow, 'http://outro.teste');
    ok(!eh('tela-agente-ativo'), `${rotulo}: mensagem de outra janela ou origem é ignorada`);
    ok(!/tela-visivel/.test(fonte), `${rotulo}: o aviso dgclaw:tela-visivel não existe mais`);
    // recolher a coluna ou fechar a gaveta: o iframe sai do documento
    msg(true);
    env.doc.getElementById('tela-conversa-btn').disparar('click');
    ok(!conv() && !ifc.conectado && ifc.src === 'about:blank', `${rotulo}: esconder a conversa remove o iframe (src em branco antes)`);
    ok(!eh('tela-agente-ativo') && env.doc.getElementById('tela-barra-ocupado').hidden, `${rotulo}: sem iframe o brilho e o texto de ocupado somem`);
    env.doc.getElementById('tela-conversa-btn').disparar('click');
    ok(!!conv() && conv() !== ifc && conv().conectado, `${rotulo}: reabrir cria um iframe novo`);
    {
      // load do quadro com caminho iniciado por "//": a janela principal não pode ir para outro host
      const q = conv();
      const quadro = (pathname, href) => { q.contentWindow = { location: { pathname, search: '', hash: '', href } }; q.disparar('load'); };
      env.janela.location.href = undefined;
      quadro('//evil.example/login', 'http://painel.teste//evil.example/login');
      ok(env.janela.location.href === 'http://painel.teste//evil.example/login', `${rotulo}: caminho com duas barras navega na mesma origem, nunca para outro host`);
      env.janela.location.href = undefined;
      quadro('/conectar', 'http://outro.teste/conectar');
      ok(env.janela.location.href === undefined, `${rotulo}: quadro em outra origem não navega a janela principal`);
      env.janela.location.href = undefined;
      quadro('/conectar', 'http://painel.teste/conectar');
      ok(env.janela.location.href === 'http://painel.teste/conectar', `${rotulo}: outra página da mesma origem abre na janela principal`);
    }
    if (!larga) {
      env.doc.getElementById('tela-conversa-fechar').disparar('click');
      ok(!conv(), 'estreita: "Voltar para a Tela" fecha a gaveta e remove o iframe');
      env.doc.getElementById('tela-conversa-btn').disparar('click');
      env.doc.getElementById('tela-conversa-fundo').disparar('click');
      ok(!conv(), 'estreita: clicar no fundo fecha a gaveta e remove o iframe');
      env.doc.getElementById('tela-conversa-btn').disparar('click');
      ok(!!conv(), 'estreita: a gaveta reabre com iframe');
    }
    const ifc2 = conv();
    ifc2.contentWindow = {};
    env.ouvidos.janela.message({ origin: 'http://painel.teste', source: ifc2.contentWindow, data: { tipo: 'dgclaw:tela-conversa', ocupado: true } });
    await env.refresh();
    ok(eh('tela-cheia') && env.doc.querySelector('iframe') === iframe && iframe.conectado && conv() === ifc2 && ifc2.conectado, `${rotulo}: a atualização periódica não derruba a tela cheia nem a conversa à vista`);
    env.ouvidos.doc.keydown({ key: 'Enter' });
    ok(eh('tela-cheia'), `${rotulo}: outra tecla não sai`);
    env.ouvidos.doc.keydown({ key: 'Escape' });
    ok(!eh('tela-cheia') && env.doc.corpo.style.overflow === '' && env.doc.querySelector('iframe') === iframe, `${rotulo}: Esc sai da tela cheia, destrava a rolagem e mantém a tela`);
    ok(!conv() && !ifc2.conectado, `${rotulo}: sair da tela cheia remove o iframe da conversa`);
    ok(!eh('tela-agente-ativo'), `${rotulo}: fora da tela cheia o brilho não aparece`);
    env.doc.getElementById('tela-cheia-btn').disparar('click');
    ok(!conv() && !eh('tela-agente-ativo') && eh('conv-recolhida') && !eh('conv-gaveta'), `${rotulo}: ao voltar à tela cheia o estado ocupado antigo não vale, e a conversa volta recolhida e sem iframe`);
    env.doc.getElementById('tela-sair-cheia-btn').disparar('click');
    ok(!eh('tela-cheia'), `${rotulo}: o botão X sai da tela cheia`);

    // documento do painel oculto (outra aba do navegador): recolhe e remove o iframe; ao voltar, segue recolhida
    env.doc.getElementById('tela-cheia-btn').disparar('click');
    env.doc.getElementById('tela-conversa-btn').disparar('click');
    ok(!!conv(), `${rotulo}: conversa aberta antes de o documento ficar oculto`);
    env.doc.visibilityState = 'visible'; env.ouvidos.doc.visibilitychange();
    ok(!!conv(), `${rotulo}: visibilitychange para visível não recolhe`);
    const ifcOculto = conv();
    env.doc.visibilityState = 'hidden'; env.ouvidos.doc.visibilitychange();
    ok(!conv() && !ifcOculto.conectado && eh('conv-recolhida') && !eh('conv-gaveta'), `${rotulo}: documento oculto recolhe a conversa e remove o iframe`);
    env.doc.visibilityState = 'visible'; env.ouvidos.doc.visibilitychange();
    ok(!conv() && eh('conv-recolhida') && !eh('conv-gaveta'), `${rotulo}: ao voltar ela continua recolhida, sem iframe`);
    env.doc.getElementById('tela-sair-cheia-btn').disparar('click');

    // trocar de seção do painel por #aba= sai da tela cheia e remove a conversa
    const abrirConversa = () => {
      env.doc.getElementById('tela-cheia-btn').disparar('click');
      env.doc.getElementById('tela-conversa-btn').disparar('click');
    };
    abrirConversa();
    ok(eh('tela-cheia') && !!conv(), `${rotulo}: tela cheia e conversa abertas de novo`);
    env.janela.location.hash = '#aba=tela';
    env.ouvidos.janela.hashchange();
    ok(eh('tela-cheia') && !!conv(), `${rotulo}: #aba=tela não mexe em nada`);
    env.janela.location.hash = '#aba=status';
    env.ouvidos.janela.hashchange();
    ok(!eh('tela-cheia') && !conv() && env.doc.corpo.style.overflow === '', `${rotulo}: trocar para outra seção por #aba= sai da tela cheia e remove o iframe`);
    abrirConversa();
    // trocar de seção sem hash (clique no menu): a seção perde a classe active e o vigia avisa
    env.secao.classes.delete('active');
    env.vigias.forEach((v) => v.fn());
    ok(!eh('tela-cheia') && !conv(), `${rotulo}: a seção Tela deixar de estar ativa sai da tela cheia e remove o iframe`);
    env.secao.classes.add('active');
    env.doc.getElementById('tela-cheia-btn').disparar('click');
    env.doc.getElementById('tela-fechar-btn').disparar('click');
    ok(!env.doc.querySelector('iframe') && !conv() && env.doc.corpo.style.overflow === '' && env.doc.getElementById('tela-cheia-btn').hidden, `${rotulo}: fechar a tela remove as duas telas e destrava a rolagem`);
  }

  // Cruzar os 900px (larga, estreita, larga) com a conversa aberta termina recolhida e sem iframe.
  {
    const env = montarAmbiente(fonte, appJs, { pathname: '/p/ana/', larga: true });
    await abrirPeloClique(env);
    const janelaEl = env.doc.getElementById('tela-janela');
    const conv = () => env.doc.getElementById('tela-conversa-iframe');
    env.doc.getElementById('tela-cheia-btn').disparar('click');
    env.doc.getElementById('tela-conversa-btn').disparar('click');
    ok(!!conv(), 'largura: coluna aberta com iframe');
    env.opcoes.larga = false; env.ouvidos.media.change();
    ok(!conv() && !janelaEl.classList.contains('conv-gaveta') && janelaEl.classList.contains('conv-recolhida'), 'largura: larga para estreita recolhe, sem gaveta nem iframe');
    env.doc.getElementById('tela-conversa-btn').disparar('click');
    ok(!!conv() && janelaEl.classList.contains('conv-gaveta'), 'largura: a gaveta abre pelo botão');
    env.opcoes.larga = true; env.ouvidos.media.change();
    ok(!conv() && janelaEl.classList.contains('conv-recolhida') && !janelaEl.classList.contains('conv-gaveta'), 'largura: estreita para larga termina recolhida e sem iframe');
  }

  // Painel aberto fora de /p/<slug>/: sem conversa ao lado.
  {
    const env = montarAmbiente(fonte, appJs, { pathname: '/', larga: true });
    await abrirPeloClique(env);
    env.doc.getElementById('tela-cheia-btn').disparar('click');
    ok(env.doc.getElementById('tela-conversa-btn').hidden && !env.doc.getElementById('tela-barra-aviso').hidden && !env.doc.getElementById('tela-conversa-iframe'), 'sem /p/<slug>/: o botão Conversa some, a barra explica e nenhum iframe de conversa nasce');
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

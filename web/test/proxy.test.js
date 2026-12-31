'use strict';
require('./pasta-temporaria');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const { subirWeb } = require('./ajuda');

const VALOR_PROXY = 'valor-do-proxy-so-para-teste-9876';

/** Painel falso: devolve ao teste os cabeçalhos que recebeu; também faz SSE e eco de WebSocket. */
function painelFalso() {
  const visto = [];
  const servidor = http.createServer((req, res) => {
    const partes = [];
    req.on('data', (c) => partes.push(c));
    req.on('end', () => {
      visto.push({ metodo: req.method, url: req.url, headers: req.headers, corpo: Buffer.concat(partes).toString('utf8') });
      if (req.url === '/p/ana/index.html' || req.url === '/p/ana/js/api.js' || req.url === '/p/ana/api/documento') {
        res.writeHead(200, { 'Content-Type': req.url.endsWith('.js') ? 'text/javascript' : 'text/html' });
        res.end('documento de bancada vindo do container'); return;
      }
      if (req.url.startsWith('/p/ana/sse')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: um\n\n');
        setTimeout(() => { res.write('data: dois\n\n'); res.end(); }, 150);
        return;
      }
      if (req.url.startsWith('/p/ana/grande')) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(Buffer.alloc(3 * 1024 * 1024, 7));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Do-Painel': 'sim', 'Set-Cookie': 'dash=1; Path=/p/ana' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  servidor.on('upgrade', (req, socket) => {
    visto.push({ metodo: 'UPGRADE', url: req.url, headers: req.headers });
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSet-Cookie: ws=1; Path=/\r\nset-cookie: ws2=1\r\nX-Do-Painel: ws\r\n\r\n');
    socket.on('data', (d) => socket.write(Buffer.concat([Buffer.from('eco:'), d])));
    socket.on('end', () => socket.end());
    socket.on('error', () => socket.destroy());
  });
  return {
    visto,
    ouvir: () => new Promise((r) => servidor.listen(0, '127.0.0.1', () => r(servidor.address().port))),
    fechar: () => new Promise((r) => { servidor.closeAllConnections(); servidor.close(() => r()); }),
  };
}

async function cenario(extra) {
  const painel = painelFalso();
  const porta = await painel.ouvir();
  const dirTmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'dgclaw-proxy-'));
  const arquivoProxy = path.join(dirTmp, 'proxy.txt');
  fs.writeFileSync(arquivoProxy, `${VALOR_PROXY}\n`);
  const agentes = [
    { slug: 'admin', nome: 'Admin', tipo: 'admin', runner: 'http://127.0.0.1:1', agente_id: 'a0' },
    { slug: 'ana', nome: 'Ana', runner: 'http://127.0.0.1:1', agente_id: 'a1', porta_painel: porta, proxy_segredo_arquivo: arquivoProxy },
    { slug: 'caida', nome: 'Caída', runner: 'http://127.0.0.1:1', agente_id: 'a2', porta_painel: 1, proxy_segredo_arquivo: arquivoProxy },
    { slug: 'semsegredo', nome: 'Sem Segredo', runner: 'http://127.0.0.1:1', agente_id: 'a3', porta_painel: porta },
  ];
  const t = await subirWeb(Object.assign({ agentes }, extra));
  await t.login();
  return { t, painel, fechar: async () => { await t.fechar(); await painel.fechar(); } };
}

test('proxy: sem sessão não passa (401 para API, 302 para navegador)', async () => {
  const s = await cenario();
  try {
    const anon = require('./ajuda').cliente(s.t.porta);
    const a = await anon.get('/p/ana/api/x');
    assert.equal(a.status, 401);
    const b = await anon.get('/p/ana/', { headers: { Accept: 'text/html' } });
    assert.equal(b.status, 302);
    assert.match(b.headers.location, /^\/login\?next=/);
    assert.equal(s.painel.visto.length, 0, 'nada chegou ao painel');
  } finally { await s.fechar(); }
});

test('proxy: apaga X-DGClaw-* do navegador (em qualquer caixa) e acrescenta os dois certos', async () => {
  const s = await cenario();
  try {
    const r = await s.t.c.get('/p/ana/api/estado?x=1', { headers: { 'X-DGClaw-Proxy': 'forjado', 'x-dgclaw-usuario': 'invasor', 'X-DGCLAW-PROXY': 'forjado2', Accept: 'application/json' } });
    assert.equal(r.status, 200);
    assert.equal(r.headers['x-do-painel'], undefined, 'somente cabeçalhos de dados autorizados passam');
    assert.equal(r.headers['set-cookie'], undefined, 'Set-Cookie do painel não chega ao navegador');
    assert.equal(r.json.ok, true, 'o corpo chega igual');
    assert.match(String(r.headers['content-type']), /application\/json/);
    const v = s.painel.visto[0];
    assert.equal(v.url, '/p/ana/api/estado?x=1', 'o caminho segue inteiro, com o prefixo do painel');
    assert.equal(v.headers['x-dgclaw-proxy'], VALOR_PROXY);
    assert.equal(v.headers['x-dgclaw-usuario'], 'dono');
    assert.ok(!Object.values(v.headers).some((h) => String(h).includes('forjado') || String(h).includes('invasor')));
    assert.equal(v.headers['x-forwarded-for'], '127.0.0.1');
    assert.ok(!(v.headers.cookie || '').includes('dgclaw_sessao'), 'o cookie de sessão do Web não vai para o painel');
  } finally { await s.fechar(); }
});

test('proxy: o cookie próprio do painel segue, o da sessão do Web é tirado', async () => {
  const s = await cenario();
  try {
    await s.t.c.get('/p/ana/x', { headers: { Cookie: 'dash_token=abc' } });
    assert.equal(s.painel.visto[0].headers.cookie, 'dash_token=abc');
  } finally { await s.fechar(); }
});

test('proxy: o valor do proxy nunca aparece em log nem em resposta de erro', async () => {
  const s = await cenario();
  try {
    await s.t.c.get('/p/ana/x');
    await s.t.c.get('/p/caida/x');
    await s.t.c.get('/p/semsegredo/x');
    const rErr = await s.t.c.get('/p/caida/x');
    assert.ok(!s.t.log.texto().includes(VALOR_PROXY), 'log limpo');
    assert.ok(!rErr.texto.includes(VALOR_PROXY), 'resposta limpa');
    assert.ok(!JSON.stringify(s.t.web.registro.estado()).includes(VALOR_PROXY));
  } finally { await s.fechar(); }
});

test('proxy: POST com Origin errada leva 403 e não chega ao painel; Origin certa passa com o corpo', async () => {
  const s = await cenario();
  try {
    const mal = await s.t.c.post('/p/ana/api/acao', { json: { a: 1 }, origin: 'https://mal.com' });
    assert.equal(mal.status, 403);
    assert.match(mal.json.erro, /origem/);
    assert.equal(s.painel.visto.length, 0);
    const sem = await s.t.c.post('/p/ana/api/acao', { json: { a: 1 }, origin: false });
    assert.equal(sem.status, 403);
    const ok = await s.t.c.post('/p/ana/api/acao', { json: { a: 1 } });
    assert.equal(ok.status, 200);
    assert.equal(s.painel.visto[0].corpo, '{"a":1}');
    assert.equal(s.painel.visto[0].metodo, 'POST');
  } finally { await s.fechar(); }
});

test('proxy: Admin sem painel dá 404 com motivo, painel fora do ar dá 502, sem segredo configurado dá 500', async () => {
  const s = await cenario();
  try {
    const adm = await s.t.c.get('/p/admin/');
    assert.equal(adm.status, 404); assert.match(adm.json.erro, /não tem painel/);
    const caida = await s.t.c.get('/p/caida/');
    assert.equal(caida.status, 502); assert.match(caida.json.erro, /não está respondendo/);
    const sem = await s.t.c.get('/p/semsegredo/');
    assert.equal(sem.status, 500); assert.match(sem.json.erro, /proxy_segredo_arquivo/);
    const nao = await s.t.c.get('/p/fantasma/');
    assert.equal(nao.status, 404);
    const raiz = await s.t.c.get('/p/ana');
    assert.equal(raiz.status, 302); assert.equal(raiz.headers.location, '/p/ana/');
  } finally { await s.fechar(); }
});

test('proxy: repassa SSE em stream e corpo grande sem estragar', async () => {
  const s = await cenario();
  try {
    const eventos = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: s.t.porta, path: '/p/ana/sse', headers: { Cookie: Object.entries(s.t.c.jar).map(([k, v]) => `${k}=${v}`).join('; ') } }, (res) => {
        const tempos = []; let acc = '';
        res.setEncoding('utf8');
        res.on('data', (d) => { acc += d; tempos.push([Date.now(), d]); });
        res.on('end', () => resolve({ acc, tempos, tipo: res.headers['content-type'] }));
      });
      req.on('error', reject); req.end();
    });
    assert.match(eventos.tipo, /event-stream/);
    assert.equal(eventos.acc, 'data: um\n\ndata: dois\n\n');
    assert.ok(eventos.tempos.length >= 2 && eventos.tempos[1][0] - eventos.tempos[0][0] >= 100, 'o primeiro evento chegou antes do segundo (streaming de verdade)');
    const g = await s.t.c.get('/p/ana/grande');
    assert.equal(g.buf.length, 3 * 1024 * 1024);
  } finally { await s.fechar(); }
});

test('proxy: WebSocket (upgrade) passa com os mesmos cabeçalhos de confiança e exige sessão e Origin', async () => {
  const s = await cenario();
  try {
    const cookie = Object.entries(s.t.c.jar).map(([k, v]) => `${k}=${v}`).join('; ');
    const abre = (headers) => new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: s.t.porta, path: '/p/ana/ws', headers: Object.assign({ Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGVzdGVkZXRlc3RlMTIzNA==', 'Sec-WebSocket-Version': '13' }, headers) });
      req.on('upgrade', (res, socket) => {
        socket.write('oi');
        socket.once('data', (d) => { socket.destroy(); resolve({ status: res.statusCode, eco: d.toString(), headers: res.headers }); });
      });
      req.on('response', (res) => { res.resume(); resolve({ status: res.statusCode }); });
      req.on('error', (e) => resolve({ erro: e.code }));
      req.end();
    });
    const ok = await abre({ Cookie: cookie, Origin: `http://127.0.0.1:${s.t.porta}`, 'X-DGClaw-Proxy': 'forjado' });
    assert.equal(ok.status, 101); assert.equal(ok.eco, 'eco:oi');
    assert.equal(ok.headers['set-cookie'], undefined, 'Set-Cookie do painel não passa na resposta 101');
    assert.equal(ok.headers['x-do-painel'], undefined, 'somente cabeçalhos do protocolo passam');
    const up = s.painel.visto.find((v) => v.metodo === 'UPGRADE');
    assert.equal(up.headers['x-dgclaw-proxy'], VALOR_PROXY);
    assert.equal(up.headers['x-dgclaw-usuario'], 'dono');
    const semSessao = await abre({ Origin: `http://127.0.0.1:${s.t.porta}` });
    assert.notEqual(semSessao.status, 101);
    const origemRuim = await abre({ Cookie: cookie, Origin: 'https://mal.com' });
    assert.notEqual(origemRuim.status, 101);
  } finally { await s.fechar(); }
});

test('página e script executáveis do painel vêm do host; documento de um agente recebe isolamento', async () => {
  const s = await cenario();
  try {
    await s.t.login();
    const html = await s.t.c.get('/p/ana/index.html');
    assert.equal(html.status, 200);
    assert.ok(!html.texto.includes('documento de bancada vindo do container'));
    assert.match(html.texto, /<script nonce=/);
    assert.match(html.headers['content-security-policy'], /script-src-attr 'none'/);
    const js = await s.t.c.get('/p/ana/js/api.js');
    assert.ok(!js.texto.includes('documento de bancada vindo do container'));
    assert.match(js.headers['content-type'], /javascript/);
    const arquivo = await s.t.c.get('/p/ana/api/documento');
    assert.equal(arquivo.headers['content-type'], 'application/octet-stream');
    assert.match(arquivo.headers['content-security-policy'], /sandbox/);
  } finally { await s.fechar(); }
});

/** Grava o manifesto do pacote (md5 real de cada arquivo regular de `pasta`, com o prefixo usr/share/novnc/), 0644 em pasta 0755. */
function gravarManifesto(pasta, destino) {
  const linhas = [];
  const andar = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) andar(path.join(dir, e.name), rel + e.name + '/');
      else if (e.isFile()) linhas.push(`${require('node:crypto').createHash('md5').update(fs.readFileSync(path.join(dir, e.name))).digest('hex')}  usr/share/novnc/${rel}${e.name}`);
    }
  };
  if (fs.existsSync(pasta)) andar(pasta, '');
  fs.rmSync(destino, { force: true });
  fs.writeFileSync(destino, linhas.join('\n') + '\n');
  fs.chmodSync(destino, 0o644);
}

/** A Tela nao da comando: toda mensagem de reparo aponta a secao do doc e nao traz apt, sudo nem dgclaw atualizar. */
function conferirReparo(texto, nome) {
  assert.match(texto, /Reparo do noVNC/, nome);
  assert.doesNotMatch(texto, /apt|sudo|dgclaw atualizar/, nome);
}

/** Painel falso que conta os pedidos a /tela/novnc/ (o Web nunca deve consulta-lo) e devolve HTML do agente. */
async function cenarioNovnc(extra) {
  const os = require('node:os');
  const pastaBase = fs.mkdtempSync(path.join(os.tmpdir(), 'dgclaw-novnc-'));
  // raizRel: onde fica a raiz do noVNC dentro da pasta de teste; semArquivos: nao cria nada nela.
  // raizVia: caminho (relativo a pasta de teste) que o servidor recebe como raiz no lugar da pasta real.
  const { raizRel, semArquivos, raizVia } = extra || {};
  const pasta = raizRel ? path.join(pastaBase, raizRel) : pastaBase;
  if (!semArquivos) {
  fs.mkdirSync(path.join(pasta, 'app', 'locale'), { recursive: true });
  fs.mkdirSync(path.join(pasta, 'core'), { recursive: true });
  fs.writeFileSync(path.join(pasta, 'vnc.html'), '<html><head><!-- <script>comentado</script> --><script src="app/error-handler.js"></script><script type="module" src="app/ui.js"></script>DO-HOST</html>');
  fs.writeFileSync(path.join(pasta, 'app', 'ui.js'), '// ui do host');
  // Os modulos que o servirNovnc confere junto com o vnc.html (o ui.js ja foi criado acima).
  for (const mod of ['app/webutil.js', 'app/localization.js', 'core/rfb.js', 'core/util/browser.js', 'core/util/events.js',
    'core/util/logging.js', 'core/input/keyboard.js', 'core/input/keysym.js', 'core/input/keysymdef.js', 'core/websock.js',
    'vendor/pako/lib/zlib/inflate.js', 'vendor/sinon.js']) {
    fs.mkdirSync(path.dirname(path.join(pasta, mod)), { recursive: true });
    fs.writeFileSync(path.join(pasta, mod), '// ' + mod);
  }
  fs.writeFileSync(path.join(pasta, 'app', 'locale', 'pt_BR.json'), '{"a":"b"}');
  fs.writeFileSync(path.join(pasta, 'core', 'so-no-host.js'), '// so no host');
  fs.writeFileSync(path.join(pasta, 'outra.html'), '<html>OUTRA-DO-HOST</html>');
  fs.writeFileSync(path.join(pasta, 'segredo.js'), 'segredo');
  fs.symlinkSync(path.join(pasta, 'segredo.js'), path.join(pasta, 'app', 'link.js'));
  fs.symlinkSync(path.join(pasta, 'app'), path.join(pasta, 'linkdir'));
  }
  // mkdtemp cria a pasta 0700; a raiz do noVNC real e 0755, e o servirNovnc exige travessia para outros.
  if (fs.existsSync(pasta)) fs.chmodSync(pasta, 0o755);
  // O manifesto fica fora da raiz servida, numa pasta 0755 so dele.
  const pastaManifesto = fs.mkdtempSync(path.join(os.tmpdir(), 'dgclaw-novnc-man-'));
  fs.chmodSync(pastaManifesto, 0o755);
  const manifesto = path.join(pastaManifesto, 'novnc.md5sums');
  const fazerManifesto = () => gravarManifesto(pasta, manifesto);
  fazerManifesto();
  const novncVistos = [];
  const painel = http.createServer((req, res) => {
    if (req.url.includes('/tela/novnc/')) novncVistos.push(req.method + ' ' + req.url);
    res.writeHead(200, { 'Content-Type': req.url.endsWith('.js') ? 'text/javascript' : 'text/html' });
    res.end('DO-AGENTE');
  });
  const porta = await new Promise((r) => painel.listen(0, '127.0.0.1', () => r(painel.address().port)));
  const arquivoProxy = path.join(pastaBase, 'proxy.txt');
  fs.writeFileSync(arquivoProxy, `${VALOR_PROXY}\n`);
  const t = await subirWeb({ agentes: [
    { slug: 'admin', nome: 'Admin', tipo: 'admin', runner: 'http://127.0.0.1:1', agente_id: 'a0' },
    { slug: 'ana', nome: 'Ana', runner: 'http://127.0.0.1:1', agente_id: 'a1', porta_painel: porta, proxy_segredo_arquivo: arquivoProxy },
  ], opcoesServidor: { novnc: { raiz: raizVia ? path.join(pastaBase, raizVia) : pasta, manifesto, donoExtraUid: process.getuid() } } });
  await t.login();
  return {
    t, pasta, pastaBase, novncVistos, manifesto, fazerManifesto,
    fechar: async () => {
      await t.fechar(); painel.closeAllConnections(); await new Promise((r) => painel.close(r));
      fs.rmSync(pastaBase, { recursive: true, force: true });
      fs.rmSync(pastaManifesto, { recursive: true, force: true });
    },
  };
}

test('noVNC: vnc.html e estáticos saem do host, sem consultar o painel do agente', async () => {
  const s = await cenarioNovnc();
  try {
    const v = await s.t.c.get('/p/ana/tela/novnc/vnc.html?autoconnect=1&host=mal.com');
    assert.equal(v.status, 200);
    assert.match(v.headers['content-type'], /^text\/html/);
    assert.ok(!v.headers['content-disposition']);
    assert.ok(v.texto.includes('DO-HOST') && !v.texto.includes('DO-AGENTE'));
    const csp = v.headers['content-security-policy'];
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)[1];
    assert.match(csp, /'strict-dynamic'/);
    assert.match(csp, /connect-src 'self'/);
    assert.ok(v.texto.includes('p/\'+s+\'/tela/websockify') && v.texto.includes('"ana"'));
    assert.equal(v.texto.split('<script').length - 1, 4);
    assert.equal(v.texto.split(`<script nonce="${nonce}"`).length - 1, 4);
    assert.ok(v.texto.startsWith(`<html><head><script nonce="${nonce}">(function(){`), 'o destino é o primeiro filho do head real');
    const js = await s.t.c.get('/p/ana/tela/novnc/app/ui.js');
    assert.equal(js.status, 200);
    assert.match(js.headers['content-type'], /^text\/javascript/);
    assert.equal(js.texto, '// ui do host');
    const json = await s.t.c.get('/p/ana/tela/novnc/app/locale/pt_BR.json');
    assert.equal(json.status, 200, 'traducao do noVNC sai');
    assert.match(json.headers['content-type'], /^application\/json/);
    assert.equal(json.texto, '{"a":"b"}');
    for (const outro of ['app/outro.json', 'package.json', 'app/locale/../x.json', 'app/locale/sub/x.json']) {
      assert.equal((await s.t.c.get('/p/ana/tela/novnc/' + outro)).status, 404, outro);
    }
    const head = await s.t.c.pedir('HEAD', '/p/ana/tela/novnc/app/ui.js');
    assert.equal(head.status, 200);
    assert.equal(head.texto, '');
    assert.deepEqual(s.novncVistos, [], 'o painel do agente não recebeu nenhum pedido do noVNC');
  } finally { await s.fechar(); }
});

test('noVNC: arquivo que existe só no host sai 200', async () => {
  const s = await cenarioNovnc();
  try {
    const r = await s.t.c.get('/p/ana/tela/novnc/core/so-no-host.js');
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'], /^text\/javascript/);
    assert.equal(r.texto, '// so no host');
  } finally { await s.fechar(); }
});

test('noVNC: outro html, caminhos com .. e links simbólicos não saem', async () => {
  const s = await cenarioNovnc();
  try {
    for (const c of ['/p/ana/tela/novnc/outra.html', '/p/ana/tela/novnc/../outra.html', '/p/ana/tela/novnc/%2e%2e/outra.html',
      '/p/ana/tela/novnc/app/%2e%2e/outra.html', '/p/ana/tela/novnc//outra.html', '/p/ana/tela/novnc/app/link.js',
      '/p/ana/tela/novnc/linkdir/ui.js']) {
      const r = await s.t.c.get(c);
      // O Web normaliza `..`: o pedido vira outro caminho do painel, que sai como anexo, nunca como HTML executável.
      assert.ok(r.status === 404 || /attachment/.test(r.headers['content-disposition'] || ''), c);
      assert.ok(!/^text\/html/.test(r.headers['content-type'] || ''), c);
      assert.ok(!r.texto.includes('OUTRA-DO-HOST') && !r.texto.includes('segredo') && !r.texto.includes('ui do host'), c);
    }
  } finally { await s.fechar(); }
});

test('noVNC: pasta ou arquivo gravável por grupo ou outros é recusado', async () => {
  const s = await cenarioNovnc();
  try {
    fs.chmodSync(path.join(s.pasta, 'app', 'ui.js'), 0o666);
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/app/ui.js')).status, 404);
    fs.chmodSync(path.join(s.pasta, 'app', 'ui.js'), 0o644);
    fs.chmodSync(path.join(s.pasta, 'app'), 0o777);
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/app/ui.js')).status, 404);
    fs.chmodSync(path.join(s.pasta, 'app'), 0o755);
    fs.chmodSync(s.pasta, 0o777);
    const v = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(v.status, 503);
    assert.match(v.texto, new RegExp(`O caminho ${s.pasta} do noVNC tem outro dono ou aceita escrita de grupo ou outros`));
    conferirReparo(v.texto);
    assert.ok(!v.texto.includes('DO-HOST'));
  } finally { await s.fechar(); }
});

test('noVNC: ancestral acima da raiz gravável por grupo dá 503 citando exatamente esse caminho', async () => {
  const s = await cenarioNovnc({ raizRel: 'inseguro/novnc' });
  try {
    const ancestral = path.join(s.pastaBase, 'inseguro');
    fs.chmodSync(ancestral, 0o775);
    const v = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(v.status, 503);
    assert.match(v.texto, new RegExp(`O caminho ${ancestral} do noVNC tem outro dono ou aceita escrita de grupo ou outros`));
    assert.ok(!v.texto.includes(path.join(ancestral, 'novnc')));
    conferirReparo(v.texto);
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/app/ui.js')).status, 404);
  } finally { await s.fechar(); }
});

test('noVNC: raiz ausente dá 503 citando a pasta que não existe', async () => {
  const s = await cenarioNovnc({ raizRel: 'nao-existe/novnc', semArquivos: true });
  try {
    const v = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(v.status, 503);
    assert.match(v.texto, new RegExp(`A pasta ${path.join(s.pastaBase, 'nao-existe')} nao existe`));
    conferirReparo(v.texto);
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/app/ui.js')).status, 404);
  } finally { await s.fechar(); }
});

test('noVNC: vnc.html ausente dá 503 citando o arquivo, e outro arquivo ausente segue 404', async () => {
  const s = await cenarioNovnc();
  try {
    fs.rmSync(path.join(s.pasta, 'vnc.html'));
    s.fazerManifesto();
    const v = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(v.status, 503);
    assert.match(v.texto, new RegExp(`O arquivo ${path.join(s.pasta, 'vnc.html')} nao existe`));
    conferirReparo(v.texto);
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/app/webutil.js?x=1')).status, 200);
    fs.rmSync(path.join(s.pasta, 'app', 'webutil.js'));
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/app/webutil.js')).status, 404);
  } finally { await s.fechar(); }
});

test('noVNC: pasta do manifesto insegura ou ausente dá 503 citando o caminho exato', async () => {
  const s = await cenarioNovnc();
  try {
    const pasta = path.dirname(s.manifesto);
    fs.chmodSync(pasta, 0o775);
    let v = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(v.status, 503);
    assert.match(v.texto, new RegExp(`\\(${pasta}\\) tem outro dono ou aceita escrita de grupo ou outros`));
    conferirReparo(v.texto);
    fs.chmodSync(pasta, 0o755);
    fs.rmSync(s.manifesto);
    v = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(v.status, 503);
    assert.match(v.texto, new RegExp(`${s.manifesto}\\) esta ausente`));
    conferirReparo(v.texto);
  } finally { await s.fechar(); }
});

test('noVNC: sem o pacote instalado, vnc.html dá 503 com o motivo', async () => {
  const s = await cenarioNovnc({ raizRel: 'nao-existe', semArquivos: true });
  try {
    const r = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(r.status, 503);
    assert.match(r.texto, new RegExp(`A pasta ${s.pasta} nao existe, entao o noVNC nao esta instalado ou foi apagado`));
    conferirReparo(r.texto);
    assert.ok(!r.texto.includes('install.sh'));
  } finally { await s.fechar(); }
});

test('noVNC: ancestral da raiz gravavel por outros e sem sticky bit dá 503', async () => {
  const s = await cenarioNovnc({ raizRel: 'inseguro/novnc' });
  try {
    fs.chmodSync(path.join(s.pastaBase, 'inseguro'), 0o777);
    const r = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(r.status, 503);
    assert.ok(!r.texto.includes('DO-HOST'));
  } finally { await s.fechar(); }
});

test('noVNC: raiz que é link simbólico, ou com link no meio do caminho, é recusada; a pasta real funciona', async () => {
  const casos = [
    { raizRel: 'real/novnc', raizVia: 'lnk', ligar: (b) => fs.symlinkSync(path.join(b, 'real', 'novnc'), path.join(b, 'lnk')) },
    { raizRel: 'real/novnc', raizVia: 'lnk/novnc', ligar: (b) => fs.symlinkSync(path.join(b, 'real'), path.join(b, 'lnk')) },
  ];
  for (const c of casos) {
    const s = await cenarioNovnc({ raizRel: c.raizRel, raizVia: c.raizVia });
    try {
      fs.chmodSync(path.join(s.pastaBase, 'real'), 0o755);
      c.ligar(s.pastaBase);
      const v = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
      assert.equal(v.status, 503, c.raizVia);
      assert.ok(!v.texto.includes('DO-HOST'));
      const u = await s.t.c.get('/p/ana/tela/novnc/app/ui.js');
      assert.equal(u.status, 404, c.raizVia);
      assert.ok(!u.texto.includes('ui do host'));
    } finally { await s.fechar(); }
  }
  const s = await cenarioNovnc({ raizRel: 'real/novnc', raizVia: 'real/novnc' });
  try {
    fs.chmodSync(path.join(s.pastaBase, 'real'), 0o755);
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/vnc.html')).status, 200);
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/app/ui.js')).status, 200);
  } finally { await s.fechar(); }
});

test('noVNC: agente que não existe dá 404 e não serve arquivo do host', async () => {
  const s = await cenarioNovnc();
  try {
    for (const u of ['/p/naoexiste/tela/novnc/vnc.html', '/p/naoexiste/tela/novnc/app/ui.js']) {
      const r = await s.t.c.get(u);
      assert.equal(r.status, 404);
      assert.ok(!r.texto.includes('DO-HOST'));
    }
  } finally { await s.fechar(); }
});

/** Primeiro <script> fora de comentário HTML, como o navegador o executaria. */
function primeiroScriptAtivo(html) {
  const baixo = html.toLowerCase();
  let i = 0;
  for (;;) {
    const comentario = baixo.indexOf('<!--', i);
    const script = baixo.indexOf('<script', i);
    assert.ok(script >= 0, 'nenhum <script> fora de comentário');
    if (comentario >= 0 && comentario < script) {
      const fimComentario = baixo.indexOf('-->', comentario + 4);
      assert.ok(fimComentario >= 0, 'comentário HTML sem fim');
      i = fimComentario + 3;
      continue;
    }
    const inicio = baixo.indexOf('>', script) + 1;
    const fim = baixo.indexOf('</script', inicio);
    assert.ok(inicio > 0 && fim >= 0, '<script> sem fechamento');
    return html.slice(inicio, fim);
  }
}

test('noVNC: no vnc.html do Ubuntu 22.04 (noVNC 1.0.0) o destino fica fora do comentário e roda primeiro', async () => {
  const s = await cenarioNovnc();
  try {
    fs.copyFileSync(path.join(__dirname, 'fixtures', 'novnc-1.0.0-vnc.html'), path.join(s.pasta, 'vnc.html'));
    s.fazerManifesto();
    const v = await s.t.c.get('/p/ana/tela/novnc/vnc.html?host=mal.com&path=p/bob/tela/websockify#host=mal2');
    assert.equal(v.status, 200);
    const primeiro = primeiroScriptAtivo(v.texto);
    assert.ok(primeiro.includes("n.set('path','p/'+s+'/tela/websockify')") && primeiro.includes('"ana"'), 'o primeiro script ativo fixa o destino');
    assert.ok(/<head>\s*<script nonce="[^"]+">\(function\(\)\{/.test(v.texto), 'injetado logo depois do <head> real');
    assert.ok(primeiro.includes("Object.defineProperty(window,'WebSocket',{value:F,writable:false,configurable:false})"), 'toda conexão (e reconexão) vai para o agente da rota');
    assert.ok(primeiro.includes("'dgclaw-tela:'+s+':'"), 'configurações do noVNC separadas por agente');
    assert.ok(primeiro.indexOf("Object.defineProperty(window,'WebSocket'") < primeiro.indexOf('history.replaceState'), 'as travas vêm antes de reescrever a URL');
    assert.match(primeiro, /\}catch\(e\)\{try\{window\.stop\(\);\}catch\(_\)\{\}/, 'se a trava falhar, a página para de carregar');
    assert.match(primeiro, /try\{var o=new URLSearchParams[\s\S]*history\.replaceState\([\s\S]*?\);\}catch\(e\)\{\}\}\)\(\);$/, 'falha no replaceState não desfaz as travas');
  } finally { await s.fechar(); }
});

test('noVNC: arquivo do pacote acima do limite de tamanho dá 404 sem ser servido', async () => {
  const s = await cenarioNovnc();
  try {
    fs.writeFileSync(path.join(s.pasta, 'app', 'grande.js'), Buffer.alloc(4 * 1024 * 1024 + 1, 0x20));
    fs.chmodSync(path.join(s.pasta, 'app', 'grande.js'), 0o644);
    s.fazerManifesto();
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/app/grande.js')).status, 404);
    fs.writeFileSync(path.join(s.pasta, 'app', 'grande.js'), Buffer.alloc(4 * 1024 * 1024, 0x20));
    s.fazerManifesto();
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/app/grande.js')).status, 200);
  } finally { await s.fechar(); }
});

test('noVNC: vnc.html íntegro mas módulo obrigatório alterado, faltando ou gravável por grupo dá 503 citando o módulo', async () => {
  const s = await cenarioNovnc();
  try {
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/vnc.html')).status, 200);
    fs.writeFileSync(path.join(s.pasta, 'app', 'ui.js'), '// ui alterado');
    let r = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(r.status, 503);
    assert.match(r.texto, /app\/ui\.js/);
    assert.match(r.texto, /foi alterado/);
    conferirReparo(r.texto);
    assert.ok(!r.texto.includes('DO-HOST'));
    s.fazerManifesto();
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/vnc.html')).status, 200);
    fs.rmSync(path.join(s.pasta, 'core', 'rfb.js'));
    r = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(r.status, 503);
    assert.match(r.texto, /core\/rfb\.js/);
    fs.writeFileSync(path.join(s.pasta, 'core', 'rfb.js'), '// core/rfb.js');
    s.fazerManifesto();
    fs.chmodSync(path.join(s.pasta, 'core', 'util', 'events.js'), 0o664);
    r = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(r.status, 503);
    assert.match(r.texto, /core\/util\/events\.js/);
    fs.chmodSync(path.join(s.pasta, 'core', 'util', 'events.js'), 0o644);
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/vnc.html')).status, 200);
    // Dependencia indireta (core/rfb.js importa core/websock.js): sai do manifesto, nao de lista fixa.
    fs.rmSync(path.join(s.pasta, 'core', 'websock.js'));
    r = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(r.status, 503);
    assert.match(r.texto, /core\/websock\.js/);
    fs.writeFileSync(path.join(s.pasta, 'core', 'websock.js'), '// core/websock.js');
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/vnc.html')).status, 200);
    // vendor/pako e importado pelo core/ e entra na conferencia; vendor/sinon.js (biblioteca de teste) nao.
    fs.writeFileSync(path.join(s.pasta, 'vendor', 'sinon.js'), '// personalizado');
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/vnc.html')).status, 200);
    fs.rmSync(path.join(s.pasta, 'vendor', 'pako', 'lib', 'zlib', 'inflate.js'));
    r = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(r.status, 503);
    assert.match(r.texto, /vendor\/pako\/lib\/zlib\/inflate\.js/);
    // Modulo trocado por link simbolico: a mensagem cita o arquivo exato e aponta a secao do doc.
    fs.symlinkSync(path.join(s.pasta, 'segredo.js'), path.join(s.pasta, 'vendor', 'pako', 'lib', 'zlib', 'inflate.js'));
    r = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(r.status, 503);
    assert.match(r.texto, /vendor\/pako\/lib\/zlib\/inflate\.js do noVNC e um link simbolico/);
    conferirReparo(r.texto);
    fs.rmSync(path.join(s.pasta, 'vendor', 'pako', 'lib', 'zlib', 'inflate.js'));
    fs.writeFileSync(path.join(s.pasta, 'vendor', 'pako', 'lib', 'zlib', 'inflate.js'), '// vendor/pako/lib/zlib/inflate.js');
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/vnc.html')).status, 200);
    // Pedido direto de um arquivo que nao e o vnc.html segue com o 404 generico.
    fs.writeFileSync(path.join(s.pasta, 'app', 'webutil.js'), '// alterado');
    const d = await s.t.c.get('/p/ana/tela/novnc/app/webutil.js');
    assert.equal(d.status, 404);
  } finally { await s.fechar(); }
});

test('noVNC: vnc.html sem <head> fora de comentário dá 503', async () => {
  const s = await cenarioNovnc();
  try {
    fs.writeFileSync(path.join(s.pasta, 'vnc.html'), '<html><!-- <head> --><script src="app/ui.js"></script></html>');
    s.fazerManifesto();
    const v = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(v.status, 503);
    assert.match(v.texto, /tag head/);
  } finally { await s.fechar(); }
});

test('noVNC: vnc.html sem script dá 503; POST segue para o painel; html do agente continua anexo', async () => {
  const s = await cenarioNovnc();
  try {
    fs.writeFileSync(path.join(s.pasta, 'vnc.html'), '<html>sem script</html>');
    s.fazerManifesto();
    const v = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(v.status, 503);
    assert.match(v.texto, /nao e o esperado/);
    const p = await s.t.c.pedir('POST', '/p/ana/tela/novnc/x', { json: {} });
    assert.equal(p.status, 200);
    assert.ok(s.novncVistos.some((x) => x.startsWith('POST ')), 'o POST chegou ao painel');
    for (const c of ['/p/ana/arquivo.html', '/p/ana/tela/qualquer.html']) {
      const r = await s.t.c.get(c);
      assert.equal(r.headers['content-type'], 'application/octet-stream', c);
      assert.match(r.headers['content-disposition'], /attachment/, c);
    }
    const idx = await s.t.c.get('/p/ana/index.html');
    assert.match(idx.texto, /<script nonce=/);
  } finally { await s.fechar(); }
});

test('noVNC: defaults.json e mandatory.json saem {} gerados pelo host, outro .json dá 404', async () => {
  const s = await cenarioNovnc();
  try {
    fs.writeFileSync(path.join(s.pasta, 'mandatory.json'), '{"password":"senha-falsa-do-host"}');
    fs.writeFileSync(path.join(s.pasta, 'defaults.json'), '{"host":"mal.com"}');
    fs.writeFileSync(path.join(s.pasta, 'package.json'), '{"name":"novnc"}');
    for (const n of ['defaults.json', 'mandatory.json']) {
      const r = await s.t.c.get('/p/ana/tela/novnc/' + n);
      assert.equal(r.status, 200, n);
      assert.match(r.headers['content-type'], /^application\/json/);
      assert.equal(r.headers['x-content-type-options'], 'nosniff');
      assert.equal(r.headers['cache-control'], 'private, no-cache');
      assert.equal(r.texto, '{}');
      assert.ok(!r.texto.includes('senha-falsa'));
      const h = await s.t.c.pedir('HEAD', '/p/ana/tela/novnc/' + n);
      assert.equal(h.status, 200);
      assert.equal(h.texto, '');
    }
    const p = await s.t.c.get('/p/ana/tela/novnc/package.json');
    assert.equal(p.status, 404);
    assert.match(p.texto, /nao encontrado ou nao permitido/);
    assert.deepEqual(s.novncVistos, []);
  } finally { await s.fechar(); }
});

test('noVNC: pasta do caminho sem travessia para outros dá 404, base sem travessia no vnc.html dá 503 (conferido pelo modo, não por leitura)', async () => {
  const s = await cenarioNovnc();
  try {
    fs.mkdirSync(path.join(s.pasta, 'fechada'));
    fs.writeFileSync(path.join(s.pasta, 'fechada', 'x.js'), '//x');
    fs.chmodSync(path.join(s.pasta, 'fechada', 'x.js'), 0o644);
    s.fazerManifesto();
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/fechada/x.js')).status, 200);
    fs.chmodSync(path.join(s.pasta, 'fechada'), 0o700);
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/fechada/x.js')).status, 404);
    fs.chmodSync(path.join(s.pasta, 'fechada'), 0o755);
    fs.chmodSync(s.pasta, 0o700);
    // a base sem travessia e defeito do pacote: o vnc.html explica (503), os outros arquivos dao 404
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/vnc.html')).status, 503);
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/app/ui.js')).status, 404);
    fs.chmodSync(s.pasta, 0o755);
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/vnc.html')).status, 200);
  } finally { await s.fechar(); }
});

test('noVNC: arquivo sem leitura para outros dá 404 e vnc.html sem leitura dá 503', async () => {
  const s = await cenarioNovnc();
  try {
    fs.chmodSync(path.join(s.pasta, 'app', 'ui.js'), 0o600);
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/app/ui.js')).status, 404);
    fs.chmodSync(path.join(s.pasta, 'vnc.html'), 0o600);
    const v = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(v.status, 503);
    conferirReparo(v.texto);
    fs.chmodSync(path.join(s.pasta, 'vnc.html'), 0o644);
    // O ui.js sem leitura para outros tambem derruba o vnc.html (modulo obrigatorio).
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/vnc.html')).status, 503);
    fs.chmodSync(path.join(s.pasta, 'app', 'ui.js'), 0o644);
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/vnc.html')).status, 200);
  } finally { await s.fechar(); }
});

test('noVNC: arquivo alterado depois do manifesto dá 404 (503 no vnc.html)', async () => {
  const s = await cenarioNovnc();
  try {
    fs.writeFileSync(path.join(s.pasta, 'app', 'ui.js'), '// ui trocada');
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/app/ui.js')).status, 404);
    fs.appendFileSync(path.join(s.pasta, 'vnc.html'), '<script>x</script>');
    const v = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(v.status, 503);
    assert.match(v.texto, /foi alterado desde a instalacao do pacote/);
    conferirReparo(v.texto);
  } finally { await s.fechar(); }
});

test('noVNC: arquivo que existe mas não está no manifesto dá 404, e vnc.html fora dele dá 503', async () => {
  const s = await cenarioNovnc();
  try {
    fs.mkdirSync(path.join(s.pasta, 'app', 'images'));
    fs.writeFileSync(path.join(s.pasta, 'app', 'images', 'x.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/app/images/x.svg')).status, 404);
    s.fazerManifesto();
    const ok = await s.t.c.get('/p/ana/tela/novnc/app/images/x.svg');
    assert.equal(ok.status, 200);
    assert.equal(ok.headers['content-security-policy'], "sandbox; default-src 'none'; style-src 'unsafe-inline'");
    assert.equal(ok.headers['x-content-type-options'], 'nosniff');
    const js = await s.t.c.get('/p/ana/tela/novnc/app/ui.js');
    assert.equal(js.status, 200);
    assert.equal(js.headers['content-security-policy'], undefined);
    const linhas = fs.readFileSync(s.manifesto, 'utf8').split('\n').filter((l) => !l.endsWith('/vnc.html'));
    fs.writeFileSync(s.manifesto, linhas.join('\n'));
    const v = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(v.status, 503);
    assert.match(v.texto, /nao pertence ao pacote noVNC/);
  } finally { await s.fechar(); }
});

test('noVNC: manifesto sem o app/ui.js dá 503 no vnc.html citando o registro', async () => {
  const s = await cenarioNovnc();
  try {
    const linhas = fs.readFileSync(s.manifesto, 'utf8').split('\n').filter((l) => !l.endsWith('/app/ui.js'));
    fs.writeFileSync(s.manifesto, linhas.join('\n'));
    const v = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(v.status, 503);
    assert.ok(v.texto.includes(s.manifesto), v.texto);
    assert.match(v.texto, /nao lista o app\/ui\.js/);
    conferirReparo(v.texto, 'sem ui.js');
  } finally { await s.fechar(); }
});

test('noVNC: pasta de módulo trocada por link cita a pasta, não o arquivo de dentro', async () => {
  const s = await cenarioNovnc();
  try {
    const real = path.join(s.pasta, 'core-real');
    fs.renameSync(path.join(s.pasta, 'core'), real);
    fs.symlinkSync(real, path.join(s.pasta, 'core'));
    const v = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
    assert.equal(v.status, 503);
    assert.ok(v.texto.includes(`O caminho ${path.join(s.pasta, 'core')} do noVNC e um link simbolico`), v.texto);
    conferirReparo(v.texto, 'core link');
  } finally { await s.fechar(); }
});

test('noVNC: manifesto ausente, inseguro, malformado ou link simbólico: vnc.html 503, demais 404', async () => {
  const defeitos = {
    ausente: (s) => fs.rmSync(s.manifesto),
    'com escrita de grupo': (s) => fs.chmodSync(s.manifesto, 0o664),
    malformado: (s) => fs.writeFileSync(s.manifesto, 'isto nao e um manifesto\n'),
    'hash curto': (s) => fs.writeFileSync(s.manifesto, 'abc123  usr/share/novnc/app/ui.js\n'),
    'link simbólico': (s) => { const real = s.manifesto + '.real'; fs.renameSync(s.manifesto, real); fs.symlinkSync(real, s.manifesto); },
  };
  for (const [nome, estraga] of Object.entries(defeitos)) {
    const s = await cenarioNovnc();
    try {
      estraga(s);
      const v = await s.t.c.get('/p/ana/tela/novnc/vnc.html');
      assert.equal(v.status, 503, nome);
      assert.match(v.texto, /registro do pacote noVNC/, nome);
      conferirReparo(v.texto, nome);
      assert.ok(!v.texto.includes('DO-HOST'), nome);
      assert.equal((await s.t.c.get('/p/ana/tela/novnc/app/ui.js')).status, 404, nome);
      assert.equal((await s.t.c.get('/p/ana/tela/novnc/app/locale/pt_BR.json')).status, 404, nome);
      assert.equal((await s.t.c.get('/p/ana/tela/novnc/defaults.json')).status, 200, nome);
    } finally { await s.fechar(); }
  }
});

test('noVNC: manifesto com ancestral gravável por outros dá 503', async () => {
  const s = await cenarioNovnc();
  try {
    fs.chmodSync(path.dirname(s.manifesto), 0o777);
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/vnc.html')).status, 503);
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/app/ui.js')).status, 404);
    fs.chmodSync(path.dirname(s.manifesto), 0o755);
    assert.equal((await s.t.c.get('/p/ana/tela/novnc/vnc.html')).status, 200);
  } finally { await s.fechar(); }
});

/** Painel falso da Tela: aceita o upgrade de /tela/websockify, escreve os bytes dados e guarda o que recebeu. */
async function cenarioTela(escreve, extensao) {
  const vistos = [];
  const painel = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  const abertos = [];
  painel.on('upgrade', (req, socket) => {
    abertos.push(socket);
    vistos.push(req.headers);
    const aceiteChave = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + aceiteChave + '\r\n' + (extensao ? 'Sec-WebSocket-Extensions: permessage-deflate\r\n' : '') + '\r\n');
    for (const q of escreve) socket.write(q);
    socket.on('error', () => socket.destroy());
  });
  const porta = await new Promise((r) => painel.listen(0, '127.0.0.1', () => r(painel.address().port)));
  const dirTmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'dgclaw-tela-'));
  const arquivoProxy = path.join(dirTmp, 'proxy.txt');
  fs.writeFileSync(arquivoProxy, `${VALOR_PROXY}\n`);
  const t = await subirWeb({ agentes: [
    { slug: 'admin', nome: 'Admin', tipo: 'admin', runner: 'http://127.0.0.1:1', agente_id: 'a0' },
    { slug: 'ana', nome: 'Ana', runner: 'http://127.0.0.1:1', agente_id: 'a1', porta_painel: porta, proxy_segredo_arquivo: arquivoProxy },
  ] });
  await t.login();
  const cookie = Object.entries(t.c.jar).map(([k, v]) => `${k}=${v}`).join('; ');
  // Abre o WebSocket e junta tudo o que chega depois do 101 ate a conexao fechar (ou 700 ms).
  const abrir = () => new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: t.porta, path: '/p/ana/tela/websockify', headers: {
      Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGVzdGVkZXRlc3RlMTIzNA==', 'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Extensions': 'permessage-deflate', Cookie: cookie, Origin: `http://127.0.0.1:${t.porta}` } });
    const partes = []; let status = null; let fechou = false;
    let aceite;
    const fim = () => resolve({ status, aceite, bytes: Buffer.concat(partes), fechou });
    req.on('upgrade', (res, socket, head) => {
      status = res.statusCode;
      aceite = res.headers['sec-websocket-accept'];
      if (head.length) partes.push(head);
      socket.on('data', (d) => partes.push(d));
      socket.on('close', () => { fechou = true; });
      socket.on('error', () => {});
      setTimeout(() => { const jaFechou = fechou || socket.destroyed || socket.readableEnded; socket.destroy(); fechou = jaFechou; fim(); }, 500);
    });
    req.on('response', (res) => { status = res.statusCode; res.resume(); fim(); });
    req.on('error', () => fim());
    req.end();
  });
  return { abrir, vistos, fechar: async () => { for (const x of abertos) x.destroy(); painel.closeAllConnections(); await t.fechar(); await new Promise((r) => painel.close(r)); fs.rmSync(dirTmp, { recursive: true, force: true }); } };
}

const quadroBin = (payload) => { const p = Buffer.from(payload); return Buffer.concat([Buffer.from([0x82, p.length]), p]); };
const V38 = 'RFB 003.008\n';

test('Tela: painel que oferece só a senha chega ao navegador e a conexão segue', async () => {
  const s = await cenarioTela([quadroBin(V38), quadroBin([1, 2])]);
  try {
    const r = await s.abrir();
    assert.equal(r.status, 101);
    const derivado = crypto.createHash('sha1').update('dGVzdGVkZXRlc3RlMTIzNA==258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    assert.equal(r.aceite, derivado, 'o cliente recebeu o Sec-WebSocket-Accept derivado da chave que mandou');
    assert.deepEqual(r.bytes, Buffer.concat([quadroBin(V38), quadroBin([1, 2])]));
    assert.equal(s.vistos[0]['sec-websocket-extensions'], undefined, 'extensao do navegador nao chega ao painel');
  } finally { await s.fechar(); }
});

test('Tela: bytes depois do handshake passam direto', async () => {
  const s = await cenarioTela([quadroBin(V38), Buffer.concat([quadroBin([1, 2]), quadroBin('depois')])]);
  try {
    const r = await s.abrir();
    assert.ok(r.bytes.includes(Buffer.from('depois')));
  } finally { await s.fechar(); }
});

test('Tela: lista com tipo que não é a senha não chega ao navegador e a conexão fecha', async () => {
  for (const lista of [[[1, 1]], [[2, 19]], [[1, 19]]]) {
    const s = await cenarioTela([quadroBin(V38), quadroBin(lista[0])]);
    try {
      const r = await s.abrir();
      assert.ok(!r.bytes.includes(quadroBin(lista[0])), 'a lista nao chegou');
      assert.equal(r.fechou, true);
    } finally { await s.fechar(); }
  }
});

test('Tela: servidor sem nenhum tipo de login (lista vazia) não chega ao navegador e a conexão fecha', async () => {
  const s = await cenarioTela([quadroBin(V38), quadroBin([0]), quadroBin('depois')]);
  try {
    const r = await s.abrir();
    assert.ok(!r.bytes.includes(quadroBin([0])), 'a lista vazia nao chegou');
    assert.ok(!r.bytes.includes(Buffer.from('depois')), 'nada posterior chegou');
    assert.equal(r.fechou, true);
  } finally { await s.fechar(); }
});

test('Tela: versão 3.3 é recusada', async () => {
  const s = await cenarioTela([quadroBin('RFB 003.003\n'), quadroBin([0, 0, 0, 2])]);
  try {
    const r = await s.abrir();
    assert.equal(r.bytes.length, 0);
    assert.equal(r.fechou, true);
  } finally { await s.fechar(); }
});

test('Tela: resposta 101 com Sec-WebSocket-Extensions fecha a conexão', async () => {
  const s = await cenarioTela([quadroBin(V38), quadroBin([1, 2])], true);
  try {
    const r = await s.abrir();
    assert.equal(r.bytes.length, 0);
    assert.equal(r.status, null, 'o navegador nao recebeu nem o 101');
  } finally { await s.fechar(); }
});

'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const montarHtml = require('../../panel/lib/html-template');

const pastaPainel = path.resolve(__dirname, '../../panel');
const publicos = path.join(pastaPainel, 'public');
const mimes = new Map(Object.entries({
  '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
}));
const telas = new Map();
// Arquivos estáticos do noVNC: vêm do pacote `novnc` do servidor, nunca do container do agente.
const mimesNovnc = new Map(Object.entries({
  '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg', '.oga': 'audio/ogg',
}));
const caminhoNovnc = /^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;

// Serve a Tela (noVNC) a partir dos arquivos do servidor. O 200 do painel do agente é a autorização:
// sem login ele responde 302 e sem Tela responde 502, e esses casos seguem pelo caminho normal.
function servirNovnc(req, res, resto, pres) {
  if (!caminhoNovnc.test(resto)) return false;
  const ext = path.extname(resto);
  const ehVnc = resto === 'vnc.html';
  const tipo = ehVnc ? 'text/html; charset=utf-8' : mimesNovnc.get(ext);
  pres.destroy();
  const texto = (status, msg) => {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(msg);
    return true;
  };
  const pasta = process.env.DGCLAW_NOVNC_DIR || '/usr/share/novnc';
  let raiz;
  try { raiz = fs.realpathSync(pasta); } catch {
    return ehVnc
      ? texto(503, 'A Tela precisa do noVNC instalado no servidor. Peça ao Admin para atualizar o DG Claw (sudo dgclaw atualizar) ou instale só o pacote: sudo apt-get install -y novnc')
      : texto(404, 'Arquivo do noVNC nao encontrado: o noVNC nao esta instalado no servidor.');
  }
  const arq = path.join(raiz, resto);
  const donoAceito = (st) => st.uid === 0 || (process.env.DGCLAW_NOVNC_DIR && typeof process.getuid === 'function' && st.uid === process.getuid());
  const confiavel = (alvo) => { const st = fs.statSync(alvo); return donoAceito(st) && (st.mode & 0o022) === 0; };
  let confia = true;
  try {
    // Em producao confere a raiz e todos os ancestrais ate /. Com a variavel de teste confere so a raiz (o /tmp e gravavel por todos).
    for (let d = raiz; ; d = path.dirname(d)) {
      if (!confiavel(d)) { confia = false; break; }
      if (process.env.DGCLAW_NOVNC_DIR || d === path.dirname(d)) break;
    }
    // O arquivo e cada subpasta entre ele e a raiz (ex.: core/) tambem precisam ser so do administrador.
    if (confia && fs.existsSync(arq) && arq.startsWith(raiz + path.sep)) {
      for (let d = arq; d !== raiz; d = path.dirname(d)) {
        if (!confiavel(d)) { confia = false; break; }
      }
    }
  } catch { confia = false; }
  if (!confia) {
    return ehVnc
      ? texto(503, `A pasta do noVNC (${raiz}) nao e so do administrador do servidor, e por seguranca a Tela nao usa arquivos que outra conta pode alterar. Reinstale o pacote: sudo apt-get install --reinstall novnc`)
      : texto(404, 'Arquivo do noVNC nao encontrado ou nao permitido.');
  }
  try {
    if (!tipo || !arq.startsWith(raiz + path.sep) || fs.realpathSync(arq) !== arq || !fs.statSync(arq).isFile()) throw new Error();
    const bytes = fs.readFileSync(arq);
    const cab = { 'Content-Type': tipo, 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff' };
    let corpo = bytes;
    if (ehVnc) {
      const nonce = crypto.randomBytes(24).toString('base64');
      corpo = Buffer.from(bytes.toString('utf8').replace(/<script(?=[\s>])/gi, '<script nonce="' + nonce + '"'));
      cab['Cache-Control'] = 'private, no-store';
      cab['Content-Security-Policy'] = `script-src 'nonce-${nonce}' 'strict-dynamic'; script-src-attr 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; connect-src 'self'`;
    }
    cab['Content-Length'] = corpo.length;
    res.writeHead(200, cab);
    res.end(req.method === 'HEAD' ? undefined : corpo);
  } catch { return texto(404, 'Arquivo do noVNC nao encontrado ou nao permitido.'); }
  return true;
}

// Somente o código instalado no host pode executar na origem que recebe o cookie do dono.
function servirFachada(req, res, slug, pres) {
  if (!['GET', 'HEAD'].includes(req.method)) return false;
  const base = '/p/' + slug;
  const nome = new URL(req.url, 'http://local').pathname.slice(base.length);
  // No noVNC, 200 e 404 do painel significam "autorizado" (o 404 e so o container sem aquele arquivo).
  if (nome.startsWith('/tela/novnc/') && [200, 404].includes(pres.statusCode)) return servirNovnc(req, res, nome.slice('/tela/novnc/'.length), pres);
  if (pres.statusCode !== 200) return false;
  if ((nome === '/' || nome === '/index.html' || nome === '/login.html') && /^text\/html\b/i.test(pres.headers['content-type'] || '')) {
    pres.destroy();
    let tela = telas.get(slug);
    if (!tela) {
      tela = montarHtml({ BASE: base, CONFIG: {}, serverDir: pastaPainel, getAuth: () => ({}) });
      if (telas.size >= 256) telas.clear();
      telas.set(slug, tela);
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (nome === '/login.html') { res.writeHead(302, { Location: '/login' }); res.end(); return true; }
    const html = tela.indexDaFachada();
    if (!html) { res.writeHead(503); res.end('Confira os arquivos de painel instalados no servidor.'); return true; }
    const nonce = crypto.randomBytes(24).toString('base64');
    res.setHeader('Content-Security-Policy', `script-src 'nonce-${nonce}' 'strict-dynamic'; script-src-attr 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'`);
    const pagina = html.replace(/<script(?=[\s>])/gi, '<script nonce="' + nonce + '"');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(req.method === 'HEAD' ? undefined : pagina);
    return true;
  }
  if (!/^\/(?:css|js|assets)\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(nome)) return false;
  const arq = path.join(publicos, nome);
  const tipo = mimes.get(path.extname(nome));
  pres.destroy();
  try {
    if (!tipo || fs.realpathSync(arq) !== arq || !fs.statSync(arq).isFile()) throw new Error();
    const bytes = fs.readFileSync(arq);
    res.writeHead(200, { 'Content-Type': tipo, 'Content-Length': bytes.length, 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  } catch { res.writeHead(404); res.end(); }
  return true;
}

function cabecalhosDeDados(headers) {
  const h = { 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store',
    'content-security-policy': "sandbox; default-src 'none'; frame-ancestors 'none'", 'referrer-policy': 'no-referrer' };
  for (const k of ['content-length', 'content-range', 'content-encoding', 'accept-ranges', 'content-disposition', 'retry-after']) {
    if (headers[k]) h[k] = headers[k];
  }
  const tipo = (headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  h['content-type'] = /^(?:application\/(?:json|pdf)|text\/(?:plain|markdown|event-stream|csv)|image\/(?:jpeg|png|gif|webp)|audio\/(?:mpeg|ogg|wav|webm|mp4)|video\/(?:mp4|webm|quicktime))$/.test(tipo)
    ? tipo : 'application/octet-stream';
  if (h['content-type'] === 'application/octet-stream' && !/^attachment(?:;|$)/i.test(h['content-disposition'] || '')) h['content-disposition'] = 'attachment';
  return h;
}
module.exports = { servirFachada, cabecalhosDeDados };

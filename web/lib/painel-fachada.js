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

// Somente o código instalado no host pode executar na origem que recebe o cookie do dono.
function servirFachada(req, res, slug, pres) {
  if (!['GET', 'HEAD'].includes(req.method) || pres.statusCode !== 200) return false;
  const base = '/p/' + slug;
  const nome = new URL(req.url, 'http://local').pathname.slice(base.length);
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

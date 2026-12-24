'use strict';
// App de exemplo com tela própria, para os testes e para conferir um app publicado à mão.
// Escuta só em 127.0.0.1:$PORT. A página pede a câmera, que só funciona com HTTPS e endereço próprio.

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const porta = Number(process.env.PORT || 3000);
const pagina = fs.readFileSync(path.join(__dirname, 'index.html'));
const DADOS = 'abcdefghijklmnopqrstuvwxyz';

const servidor = http.createServer((req, res) => {
  const caminho = req.url.split('?')[0];
  if (caminho === '/eco') {
    let bytes = 0;
    req.on('data', (c) => { bytes += c.length; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ metodo: req.method, url: req.url, headers: req.headers, bytes }));
    });
    return undefined;
  }
  if (caminho === '/cedo') {
    // Responde antes de terminar de receber o envio.
    req.resume();
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('recebendo');
  }
  if (caminho === '/faixa') {
    const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
    if (!m) { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end(DADOS); }
    const [de, ate] = [Number(m[1]), Number(m[2])];
    res.writeHead(206, { 'Content-Type': 'text/plain', 'Content-Range': `bytes ${de}-${ate}/${DADOS.length}` });
    return res.end(DADOS.slice(de, ate + 1));
  }
  if (caminho === '/cache') {
    res.writeHead(200, {
      'Cache-Control': 'public, max-age=86400', 'CDN-Cache-Control': 'max-age=86400', 'Cloudflare-CDN-Cache-Control': 'max-age=86400',
      'Surrogate-Control': 'max-age=86400', 'X-Accel-Expires': '86400', 'X-Accel-Redirect': '/interno', Expires: 'Fri, 01 Jan 2100 00:00:00 GMT', 'Content-Type': 'text/plain',
    });
    return res.end('privado');
  }
  if (caminho === '/aos-poucos') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: 1\n\n');
    return setTimeout(() => res.end('data: fim\n\n'), 700);
  }
  if (caminho === '/biscoitos') {
    // O que o Web deve cortar e o que deve deixar passar.
    res.writeHead(200, {
      'Set-Cookie': ['__Host-app_meu=1; Secure; Path=/', 'solto=1; Path=/', '__Host-app_largo=2; Domain=exemplo.org; Secure; Path=/', 'dgclaw_sessao=falso; Path=/', '__Host-dgclaw_app=falso; Secure; Path=/'],
      'Clear-Site-Data': '"cookies"', 'Strict-Transport-Security': 'max-age=1', 'Service-Worker-Allowed': '/', 'Content-Type': 'text/plain',
    });
    return res.end('ok');
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  return res.end(pagina);
});

servidor.listen(porta, '127.0.0.1', () => console.log(`app de exemplo rodando em 127.0.0.1:${porta}`));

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
  '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg', '.oga': 'audio/ogg',
}));
// Aviso mostrado quando a Tela do agente oferece um tipo de login que o DG Claw nao usa (acentos como escapes \u para o script injetado).
const avisoRfb = JSON.stringify('A Tela recusou a conexão: o agente pediu um tipo de login que o DG Claw não usa (só a senha da Tela é aceita). Reinicie a Tela do agente pelo painel; se o aviso voltar, peça ao Admin para conferir o container do agente.')
  .replace(/[^\x20-\x7e]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
const caminhoNovnc = /^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;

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

// Responde /p/<slug>/tela/novnc/* sempre aqui, sem consultar o container. Quem chega já passou pela sessão do Web.
function servirNovnc(req, res, slug, opcoes) {
  const cfg = opcoes || {};
  const base = '/p/' + slug + '/tela/novnc/';
  let resto;
  try { resto = new URL(req.url, 'http://local').pathname.slice(base.length); } catch { resto = ''; }
  const texto = (status, msg) => {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(msg);
  };
  if (!caminhoNovnc.test(resto)) return texto(404, 'Arquivo do noVNC nao encontrado ou nao permitido.');
  // defaults.json e mandatory.json sao gerados aqui, vazios: o noVNC do pacote nao escolhe senha nem servidor por eles.
  if (resto === 'defaults.json' || resto === 'mandatory.json') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff', 'Content-Length': 2 });
    return res.end(req.method === 'HEAD' ? undefined : '{}');
  }
  const ehVnc = resto === 'vnc.html';
  const tipo = ehVnc ? 'text/html; charset=utf-8' : mimesNovnc.get(path.extname(resto));
  if (!tipo) return texto(404, 'Arquivo do noVNC nao encontrado ou nao permitido.');
  const donoAceito = (st) => st.uid === 0 || (cfg.donoExtraUid !== undefined && st.uid === cfg.donoExtraUid);
  const seguro = (st) => donoAceito(st) && (st.mode & 0o022) === 0;
  // Ancestral: mesma regra, ou pasta do root com sticky bit (como /tmp), onde ninguem troca o que e dos outros.
  const ancestralSeguro = (st) => seguro(st) || (st.uid === 0 && (st.mode & 0o1000) !== 0);
  const msgPermissao = (raiz) => `A pasta do noVNC (${raiz}) nao e so do administrador do servidor, e por seguranca a Tela nao usa arquivos que outra conta pode alterar. Reinstale o pacote: sudo apt-get install --reinstall novnc`;
  let raiz;
  try { raiz = fs.realpathSync(cfg.raiz || '/usr/share/novnc'); } catch {
    return ehVnc
      ? texto(503, 'A Tela precisa do noVNC instalado no servidor. Peça ao Admin para atualizar o DG Claw (sudo dgclaw atualizar) ou instale só o pacote: sudo apt-get install -y novnc')
      : texto(404, 'Arquivo do noVNC nao encontrado: o noVNC nao esta instalado no servidor.');
  }
  const recusa = (permissao) => (ehVnc && permissao ? texto(503, msgPermissao(raiz)) : texto(404, 'Arquivo do noVNC nao encontrado ou nao permitido.'));
  // A raiz e todos os ancestrais dela, ate '/', precisam ser confiaveis.
  try {
    for (let d = raiz; ; d = path.dirname(d)) {
      const st = fs.statSync(d);
      if (!st.isDirectory() || !(d === raiz ? seguro(st) : ancestralSeguro(st))) return recusa(true);
      if (d === path.dirname(d)) break;
    }
  } catch { return recusa(true); }
  // Percorre o caminho pedido um componente por vez, sem seguir link simbolico.
  const partes = resto.split('/');
  let atual = raiz;
  for (let i = 0; i < partes.length; i++) {
    atual = path.join(atual, partes[i]);
    let st;
    try { st = fs.lstatSync(atual); } catch { return recusa(false); }
    const ultimo = i === partes.length - 1;
    if (st.isSymbolicLink() || (ultimo ? !st.isFile() : !st.isDirectory())) return recusa(false);
    if (!seguro(st)) return recusa(true);
  }
  let fd;
  try {
    const antes = fs.lstatSync(atual);
    fd = fs.openSync(atual, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const st = fs.fstatSync(fd);
    if (st.dev !== antes.dev || st.ino !== antes.ino || !st.isFile() || !seguro(st) || (st.mode & 0o004) === 0) return recusa(true);
    let corpo = fs.readFileSync(fd);
    const cab = { 'Content-Type': tipo, 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff' };
    if (ehVnc) {
      let html = corpo.toString('utf8');
      if (!/<script(?=[\s>])/i.test(html)) return texto(503, 'O vnc.html instalado no servidor nao e o esperado (nao tem nenhum script). Reinstale o pacote: sudo apt-get install --reinstall novnc');
      const nonce = crypto.randomBytes(24).toString('base64');
      // Fixa o destino do WebSocket antes do ui.js: hash, query e localStorage nao escolhem outro servidor nem outro agente.
      // Ordem: primeiro as travas (WebSocket e localStorage); se alguma falhar, a pagina para de carregar (window.stop) e o
      // ui.js nunca roda. So depois reescreve a URL, e uma falha ali nao desfaz as travas.
      const destino = `(function(){var l=location,s=${JSON.stringify(slug).replace(/</g, '\\u003c')},h=l.protocol==='https:';`
        + `try{`
        // Toda conexao (inclusive reconexao) vai para este agente. F devolve um WebSocket nativo (o noVNC 1.3 confere send
        // no prototipo imediato; uma subclasse quebraria a sessao).
        // Inspetor do handshake RFB: so aceita o login por senha (tipo 2) ou sem login (1); o addEventListener roda antes do onmessage do noVNC.
        + `var M=${avisoRfb},I=function(w){var b=new Uint8Array(0),d=0,bad=0;`
        + `var D=function(){if(b.length<12)return 0;var v=String.fromCharCode.apply(null,b.subarray(0,12)),i,n,k;`
        + `if(v==='RFB 003.003\\n'){if(b.length<16)return 0;k=((b[12]*256+b[13])*256+b[14])*256+b[15];return(k===0||k===1||k===2)?1:-1;}`
        + `if(b.length<13)return 0;n=b[12];if(n===0)return 1;if(b.length<13+n)return 0;`
        + `for(i=0;i<n;i++){if(b[13+i]!==1&&b[13+i]!==2)return -1;}return 1;};`
        + `var X=function(e){bad=1;e.stopImmediatePropagation();try{w.close();}catch(_){}`
        + `var a=document.createElement('div');a.setAttribute('role','alert');`
        + `a.style.cssText='position:fixed;left:0;right:0;top:0;z-index:2147483647;padding:12px 16px;background:#b00020;color:#fff;font:16px sans-serif';`
        + `a.textContent=M;(document.body||document.documentElement).appendChild(a);};`
        + `w.addEventListener('message',function(e){if(bad){e.stopImmediatePropagation();return;}if(d)return;`
        + `var x=e.data;if(Object.prototype.toString.call(x)!=='[object ArrayBuffer]'){X(e);return;}`
        + `var y=new Uint8Array(x),z=new Uint8Array(b.length+y.length);z.set(b,0);z.set(y,b.length);b=z;`
        + `var r=D();if(r===1)d=1;else if(r<0)X(e);});};`
        + `var u=(h?'wss://':'ws://')+l.host+'/p/'+s+'/tela/websockify',W=window.WebSocket,F=function(_,p){var w=p===undefined?new W(u):new W(u,p);I(w);return w;};`
        + `F.prototype=W.prototype;['CONNECTING','OPEN','CLOSING','CLOSED'].forEach(function(k){F[k]=W[k];});`
        + `Object.defineProperty(window,'WebSocket',{value:F,writable:false,configurable:false});`
        + `if(window.WebSocket!==F)throw new Error('trava');`
        // Configuracoes do noVNC separadas por agente: a mesma origem serve todos, e o localStorage e compartilhado entre abas.
        + `var P=Storage.prototype,g=P.getItem,t=P.setItem,r=P.removeItem,x='dgclaw-tela:'+s+':';`
        + `[['getItem',function(k){return g.call(this,x+k);}],['setItem',function(k,v){return t.call(this,x+k,v);}],['removeItem',function(k){return r.call(this,x+k);}]]`
        + `.forEach(function(e){Object.defineProperty(P,e[0],{value:e[1],writable:false,configurable:false});});`
        + `}catch(e){try{window.stop();}catch(_){}document.documentElement.textContent='A Tela n\\u00e3o abriu: este navegador n\\u00e3o deixou proteger a conex\\u00e3o com o agente. Atualize o navegador e abra a Tela de novo.';throw e;}`
        // Campo de senha da Tela: x11vnc so le 8 caracteres e o navegador nao deve guardar a senha como login.
        + `try{var Q=function(){try{var i=document.getElementById('noVNC_password_input');if(i){i.maxLength=8;i.autocomplete='new-password';}}catch(e){}};`
        + `if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',Q);else Q();}catch(e){}`
        + `try{var o=new URLSearchParams(l.search),n=new URLSearchParams();`
        + `['autoconnect','resize','reconnect','reconnect_delay'].forEach(function(k){if(o.has(k))n.set(k,o.get(k));});`
        + `n.set('host',l.hostname);n.set('port',l.port||(h?'443':'80'));n.set('encrypt',h?'1':'0');n.set('path','p/'+s+'/tela/websockify');`
        + `history.replaceState(null,'',l.pathname+'?'+n.toString());}catch(e){}})();`;
      // Primeiro <head> fora de comentario HTML (no noVNC 1.0 do Ubuntu 22.04 o primeiro <script> esta comentado).
      let fimHead = -1;
      for (const m of html.matchAll(/<!--[\s\S]*?(?:-->|$)|<head(?:\s[^>]*)?>/gi)) {
        if (m[0].startsWith('<!--')) continue;
        fimHead = m.index + m[0].length;
        break;
      }
      if (fimHead < 0) return texto(503, 'O vnc.html instalado no servidor nao e o esperado (nao tem a tag head). Reinstale o pacote: sudo apt-get install --reinstall novnc');
      html = html.slice(0, fimHead) + '<script>' + destino + '</script>' + html.slice(fimHead);
      html = html.replace(/<script(?=[\s>])/gi, '<script nonce="' + nonce + '"');
      corpo = Buffer.from(html);
      cab['Cache-Control'] = 'private, no-store';
      cab['Content-Security-Policy'] = `script-src 'nonce-${nonce}' 'strict-dynamic'; script-src-attr 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; connect-src 'self'`;
    }
    cab['Content-Length'] = corpo.length;
    res.writeHead(200, cab);
    return res.end(req.method === 'HEAD' ? undefined : corpo);
  } catch { return recusa(false); } finally { if (fd !== undefined) fs.closeSync(fd); }
}

module.exports = { servirFachada, cabecalhosDeDados, servirNovnc };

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
// Maior arquivo do noVNC 1.0 e do 1.3 fica perto de 2,3 MB; o manifesto do pacote, perto de 9 KB.
const LIMITE_ARQUIVO_NOVNC = 4 * 1024 * 1024;
const LIMITE_MANIFESTO_NOVNC = 256 * 1024;
// Modulos que a pagina da Tela carrega: todo .js do pacote em app/, core/ e vendor/pako/ (o unico vendor importado
// por core/), tirado do manifesto. Inclui dependencias indiretas, como core/websock.js, e deixa de fora o que a
// pagina nao usa (vendor/sinon.js, o carregador antigo de modulos).
const moduloObrigatorioNovnc = /^(?:app|core|vendor\/pako)\/.+\.js$/;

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
  // Traducoes: so app/locale/<nome>.json, o unico .json do pacote que o noVNC pede.
  const ehLocale = /^app\/locale\/[A-Za-z0-9_-]+\.json$/.test(resto);
  const tipo = ehVnc ? 'text/html; charset=utf-8' : ehLocale ? 'application/json' : mimesNovnc.get(path.extname(resto));
  if (!tipo) return texto(404, 'Arquivo do noVNC nao encontrado ou nao permitido.');
  const donoAceito = (st) => st.uid === 0 || (cfg.donoExtraUid !== undefined && st.uid === cfg.donoExtraUid);
  const seguro = (st) => donoAceito(st) && (st.mode & 0o022) === 0;
  // Ancestral: mesma regra, ou pasta do root com sticky bit (como /tmp), onde ninguem troca o que e dos outros.
  const ancestralSeguro = (st) => seguro(st) || (st.uid === 0 && (st.mode & 0o1000) !== 0);
  const AVISO_REINSTALAR = ' Reinstalar repoe o pacote inteiro: se voce personalizou algum arquivo do noVNC para outro servico, guarde uma copia antes.';
  // Caminho inseguro nao leva a reinstalar direto: o apt segue link de pasta e poderia gravar fora do noVNC.
  const msgPermissao = (raiz) => `Algum caminho do noVNC em ${raiz} nao e so do administrador do servidor (e um link, tem outro dono ou aceita escrita de grupo ou outros), e por seguranca a Tela nao abre. Nao reinstale o pacote com a pasta nesse estado, porque o apt pode gravar fora dela seguindo um link. Quem administra o servidor precisa primeiro deixar ${raiz} como pasta comum do root, sem links e sem escrita de grupo ou outros, e depois rodar: sudo apt-get install --reinstall novnc.${AVISO_REINSTALAR}`;
  // Nenhum componente do caminho configurado pode ser link simbolico: o caminho e conferido como foi escrito,
  // sem resolver nada antes. Pasta ausente em qualquer ponto = noVNC nao instalado.
  const raiz = path.resolve(cfg.raiz || '/usr/share/novnc');
  const recusa = (permissao) => (ehVnc && permissao ? texto(503, msgPermissao(raiz)) : texto(404, 'Arquivo do noVNC nao encontrado ou nao permitido.'));
  const naoInstalado = () => (ehVnc
    ? texto(503, 'A Tela precisa do noVNC instalado no servidor. Peça ao Admin para atualizar o DG Claw (sudo dgclaw atualizar) ou instale só o pacote: sudo apt-get install -y novnc. Se ja existe uma pasta /usr/share/novnc feita a mao, guarde uma copia antes: o apt pode sobrescreve-la.')
    : texto(404, 'Arquivo do noVNC nao encontrado: o noVNC nao esta instalado no servidor.'));
  // Do '/' ate a raiz: cada componente tem que existir, ser pasta e nao ser link; a raiz e os ancestrais, confiaveis.
  const componentes = [];
  for (let d = raiz; ; d = path.dirname(d)) {
    componentes.unshift(d);
    if (d === path.dirname(d)) break;
  }
  for (const d of componentes) {
    let st;
    try { st = fs.lstatSync(d); } catch (e) { return e && e.code === 'ENOENT' ? naoInstalado() : recusa(true); }
    if (st.isSymbolicLink() || !st.isDirectory() || !(d === raiz ? seguro(st) : ancestralSeguro(st))) return recusa(true);
  }
  // Manifesto do pacote (md5 de cada arquivo instalado pelo dpkg), lido a cada pedido, sem cache: so serve o que
  // o pacote instalou e que continua igual. Conferido como a raiz: nenhum link simbolico, dono e permissao seguros.
  const caminhoManifesto = path.resolve(cfg.manifesto || '/var/lib/dpkg/info/novnc.md5sums');
  const msgManifesto = `O registro do pacote noVNC no servidor (${caminhoManifesto}) esta ausente ou nao e confiavel. Reinstale o pacote: sudo apt-get install --reinstall novnc.${AVISO_REINSTALAR}`;
  const falhaPacote = (msg) => (ehVnc ? texto(503, msg) : texto(404, 'Arquivo do noVNC nao encontrado ou nao permitido.'));
  const lerManifesto = () => {
    let mfd;
    try {
      const mcomp = [];
      for (let d = caminhoManifesto; ; d = path.dirname(d)) {
        mcomp.unshift(d);
        if (d === path.dirname(d)) break;
      }
      for (const d of mcomp) {
        const st = fs.lstatSync(d);
        if (st.isSymbolicLink()) return null;
        if (d === caminhoManifesto ? !st.isFile() : (!st.isDirectory() || !ancestralSeguro(st))) return null;
      }
      const antesM = fs.lstatSync(caminhoManifesto);
      mfd = fs.openSync(caminhoManifesto, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const st = fs.fstatSync(mfd);
      if (st.dev !== antesM.dev || st.ino !== antesM.ino || !st.isFile() || !seguro(st) || st.size > LIMITE_MANIFESTO_NOVNC) return null;
      const mapa = new Map();
      for (const linha of fs.readFileSync(mfd, 'utf8').split('\n')) {
        if (linha === '') continue;
        const m = /^([0-9a-f]{32}) {2}(.+)$/.exec(linha);
        if (!m) return null;
        if (m[2].startsWith('usr/share/novnc/')) mapa.set(m[2].slice('usr/share/novnc/'.length), m[1]);
      }
      return mapa;
    } catch { return null; } finally { if (mfd !== undefined) fs.closeSync(mfd); }
  };
  // Confere um arquivo do pacote com todas as regras: caminho sem link simbolico, pastas seguras e com travessia
  // para outros, abertura sem seguir link, dono/permissao, presente no manifesto, tamanho e MD5. Devolve { corpo, st }
  // ou { falha: 'recusa' | 'pacote', permissao, motivo, msg }. `motivo` cita so o nome da lista fixa, nunca conteudo do disco.
  const semTravessia = (st) => (st.mode & 0o001) === 0;
  const conferirArquivo = (rel, obterManifesto) => {
    // inseguro: link, tipo errado ou permissao; nesses casos a mensagem nao manda reinstalar direto.
    const recusar = (permissao, motivo, inseguro) => ({ falha: 'recusa', permissao, motivo, inseguro: Boolean(permissao || inseguro) });
    const pacote = (motivo, msg) => ({ falha: 'pacote', motivo, msg });
    const partes = rel.split('/');
    let atual = raiz;
    for (let i = 0; i < partes.length; i++) {
      atual = path.join(atual, partes[i]);
      let st;
      try { st = fs.lstatSync(atual); } catch { return recusar(false, 'esta ausente'); }
      const ultimo = i === partes.length - 1;
      if (st.isSymbolicLink() || (ultimo ? !st.isFile() : !st.isDirectory())) return recusar(false, 'nao e um arquivo comum do pacote', true);
      if (!seguro(st)) return recusar(true, 'nao tem dono e permissoes seguras');
      if (!ultimo && semTravessia(st)) return recusar(false, 'esta numa pasta sem acesso');
    }
    let fd;
    try {
      const antes = fs.lstatSync(atual);
      fd = fs.openSync(atual, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const st = fs.fstatSync(fd);
      if (st.dev !== antes.dev || st.ino !== antes.ino || !st.isFile() || !seguro(st) || (st.mode & 0o004) === 0) return recusar(true, 'nao tem dono e permissoes seguras');
      // So o que o pacote instalou e esta igual ao registrado: o manifesto e consultado antes de ler, a leitura tem
      // limite de tamanho, e o mesmo buffer conferido e o que sai.
      const manifesto = obterManifesto();
      if (!manifesto) return pacote('nao pode ser conferido porque o registro do pacote esta ausente ou nao e confiavel', msgManifesto);
      const esperado = manifesto.get(rel);
      if (esperado === undefined) return pacote('nao pertence ao pacote', `O ${rel} instalado nao pertence ao pacote noVNC. Reinstale o pacote: sudo apt-get install --reinstall novnc.${AVISO_REINSTALAR}`);
      if (st.size > LIMITE_ARQUIVO_NOVNC) return pacote('passou do tamanho maximo e nao e o do pacote', `O arquivo ${rel} do noVNC passou de ${LIMITE_ARQUIVO_NOVNC} bytes e nao e o do pacote. Reinstale: sudo apt-get install --reinstall novnc.${AVISO_REINSTALAR}`);
      const corpo = fs.readFileSync(fd);
      if (crypto.createHash('md5').update(corpo).digest('hex') !== esperado) {
        return pacote('foi alterado desde a instalacao do pacote', `O arquivo ${rel} do noVNC foi alterado desde a instalacao do pacote. Reinstale: sudo apt-get install --reinstall novnc.${AVISO_REINSTALAR}`);
      }
      return { corpo };
    } catch { return recusar(false, 'nao pode ser lido'); } finally { if (fd !== undefined) fs.closeSync(fd); }
  };
  // O manifesto e lido uma vez so por pedido.
  let manifestoLido = false;
  let manifestoCache = null;
  const obterManifesto = () => {
    if (!manifestoLido) { manifestoCache = lerManifesto(); manifestoLido = true; }
    return manifestoCache;
  };
  try { if (semTravessia(fs.statSync(raiz))) return recusa(true); } catch { return recusa(true); }
  const principal = conferirArquivo(resto, obterManifesto);
  if (principal.falha === 'recusa') return recusa(principal.inseguro);
  if (principal.falha === 'pacote') return falhaPacote(principal.msg);
  if (ehVnc) {
    // A pagina so abre se todos os modulos do pacote que ela pode carregar estao presentes e iguais ao registrado.
    const obrigatorios = [...obterManifesto().keys()].filter((rel) => moduloObrigatorioNovnc.test(rel) && caminhoNovnc.test(rel)).sort();
    for (const mod of obrigatorios) {
      const r = conferirArquivo(mod, obterManifesto);
      if (r.falha && r.inseguro) return texto(503, `O arquivo ${mod} do noVNC ${r.motivo}. ${msgPermissao(raiz)}`);
      if (r.falha) return texto(503, `O arquivo ${mod} do noVNC ${r.motivo}, e sem ele a Tela nao abre. Reinstale: sudo apt-get install --reinstall novnc.${AVISO_REINSTALAR}`);
    }
  }
  try {
    let corpo = principal.corpo;
    const cab = { 'Content-Type': tipo, 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff' };
    if (path.extname(resto) === '.svg') cab['Content-Security-Policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
    if (ehVnc) {
      let html = corpo.toString('utf8');
      if (!/<script(?=[\s>])/i.test(html)) return texto(503, 'O vnc.html instalado no servidor nao e o esperado (nao tem nenhum script). Reinstale o pacote: sudo apt-get install --reinstall novnc.' + AVISO_REINSTALAR);
      const nonce = crypto.randomBytes(24).toString('base64');
      // Fixa o destino do WebSocket antes do ui.js: hash, query e localStorage nao escolhem outro servidor nem outro agente.
      // Ordem: primeiro as travas (WebSocket e localStorage); se alguma falhar, a pagina para de carregar (window.stop) e o
      // ui.js nunca roda. So depois reescreve a URL, e uma falha ali nao desfaz as travas.
      const destino = `(function(){var l=location,s=${JSON.stringify(slug).replace(/</g, '\\u003c')},h=l.protocol==='https:';`
        + `try{`
        // Toda conexao (inclusive reconexao) vai para este agente. F devolve um WebSocket nativo (o noVNC 1.3 confere send
        // no prototipo imediato; uma subclasse quebraria a sessao).
        + `var u=(h?'wss://':'ws://')+l.host+'/p/'+s+'/tela/websockify',W=window.WebSocket,F=function(_,p){return p===undefined?new W(u):new W(u,p);};`
        + `F.prototype=W.prototype;['CONNECTING','OPEN','CLOSING','CLOSED'].forEach(function(k){F[k]=W[k];});`
        + `Object.defineProperty(window,'WebSocket',{value:F,writable:false,configurable:false});`
        + `if(window.WebSocket!==F)throw new Error('trava');`
        // Configuracoes do noVNC separadas por agente: a mesma origem serve todos, e o localStorage e compartilhado entre abas.
        + `var P=Storage.prototype,g=P.getItem,t=P.setItem,r=P.removeItem,x='dgclaw-tela:'+s+':';`
        + `[['getItem',function(k){return g.call(this,x+k);}],['setItem',function(k,v){return t.call(this,x+k,v);}],['removeItem',function(k){return r.call(this,x+k);}]]`
        + `.forEach(function(e){Object.defineProperty(P,e[0],{value:e[1],writable:false,configurable:false});});`
        + `}catch(e){try{window.stop();}catch(_){}document.documentElement.textContent='A Tela n\\u00e3o abriu: este navegador n\\u00e3o deixou proteger a conex\\u00e3o com o agente. Atualize o navegador e abra a Tela de novo.';throw e;}`
        // Campo de senha da Tela: x11vnc so le 8 caracteres e o navegador nao deve guardar a senha como login.
        // Host, porta, caminho e criptografia somem da tela: o destino e fixo, e trocar o caminho so faria o dono digitar a
        // senha de outro agente para este (o noVNC reativa os campos ao desconectar, por isso a linha inteira fica escondida).
        + `try{var Q=function(){try{var i=document.getElementById('noVNC_password_input');if(i){i.maxLength=8;i.autocomplete='new-password';}}catch(e){}`
        + `['host','port','path','encrypt'].forEach(function(k){try{var c=document.getElementById('noVNC_setting_'+k),li=c&&c.closest('li');if(li)li.style.setProperty('display','none','important');}catch(e){}});};`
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
      if (fimHead < 0) return texto(503, 'O vnc.html instalado no servidor nao e o esperado (nao tem a tag head). Reinstale o pacote: sudo apt-get install --reinstall novnc.' + AVISO_REINSTALAR);
      html = html.slice(0, fimHead) + '<script>' + destino + '</script>' + html.slice(fimHead);
      html = html.replace(/<script(?=[\s>])/gi, '<script nonce="' + nonce + '"');
      corpo = Buffer.from(html);
      cab['Cache-Control'] = 'private, no-store';
      cab['Content-Security-Policy'] = `script-src 'nonce-${nonce}' 'strict-dynamic'; script-src-attr 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; connect-src 'self'`;
    }
    cab['Content-Length'] = corpo.length;
    res.writeHead(200, cab);
    return res.end(req.method === 'HEAD' ? undefined : corpo);
  } catch { return recusa(false); }
}

module.exports = { servirFachada, cabecalhosDeDados, servirNovnc };

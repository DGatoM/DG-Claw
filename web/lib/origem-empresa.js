'use strict';
const H = require('./http');

// O mesmo processo pode atender os dois endereços atrás do HTTPS. Apenas
// recursos do host são servidos no endereço que aceita o cookie do cofre.
const PAGINAS = new Set(['/empresa', '/login', '/sair', '/face-id', '/cadeado', '/api/login-estado', '/api/v1/agents', '/api/v1/uso']);
const ESTATICOS = new Set(('empresa.css empresa.js login.css login.js face-id.css face-id.js cadeado.css cadeado.js casca.css casca.js colaboradores.css '
  + 'menu-lado.css menu-lado.js tour.js atualizacao-faixa.js sentinela-faixa.js sem-zoom.css sem-zoom.js trava.js marca.css').split(' ').map(n => '/' + n));
const apiEmpresa = p => p === '/api/v1/empresa' || p.startsWith('/api/v1/empresa/');
function limiteEmpresa(req, config) {
  if (!req?.headers || !config.env?.DGCLAW_EMPRESA_ORIGEM) return {};
  let url;
  try { url = new URL(config.env.DGCLAW_EMPRESA_ORIGEM); } catch { return {}; }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash
    || !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) return {};
  const host = String(req.headers.host || '').toLowerCase();
  const encaminhado = String(req.headers['x-forwarded-host'] || host).toLowerCase();
  function corresponde(autoridade) {
    try { return new URL('http://' + autoridade).hostname === url.hostname; } catch { return false; }
  }
  const reservado = corresponde(host) || corresponde(encaminhado);
  const seguro = reservado && host === url.host && encaminhado === host
    && H.origemPropria(req, config.proxiesConfiaveis).toLowerCase() === url.origin
    && (url.protocol === 'https:' || ['::1','127.0.0.1'].includes(H.normalizaIp(req.socket.remoteAddress)));
  let painel;
  try {
    const u = new URL(config.env.DGCLAW_PAINEL_ORIGEM);
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
    if (u.hostname !== url.hostname && !u.username && !u.password && u.pathname === '/' && !u.search && !u.hash
        && (u.protocol === 'https:' || (loopback && u.protocol === 'http:'))) painel = u.origin;
  } catch { /* Um acesso direto ao cofre pode não ter um painel de retorno configurado. */ }
  return { origem: url.origin, reservado, seguro, painel };
}
function permitirNaEmpresa(p, metodo) {
  if (PAGINAS.has(p) || apiEmpresa(p) || p === '/api/v1/cadeado' || p.startsWith('/api/v1/cadeado/')) return true;
  return ['GET', 'HEAD'].includes(metodo) && (ESTATICOS.has(p) || /^\/ds\/[A-Za-z0-9_.-]+\.(?:css|js|svg|woff2)$/.test(p));
}
module.exports = { apiEmpresa, limiteEmpresa, permitirNaEmpresa };

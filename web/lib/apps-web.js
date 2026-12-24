'use strict';
// Apps do agente com tela própria: publicação, roteamento pelo endereço (Host), entrada do dono e repasse ao painel.
// Desenho e garantias em docs/APPS-WEB.md. O estado fica em <dataDir>/apps-web.json e é mudado sob a mesma trava
// (pasta) que o `dgclaw app` usa no servidor, para um não apagar o que o outro gravou.

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const H = require('./http');
const { instanciaDe } = require('./instancia');
const { lerEnvArquivo } = require('./config');

const ARQUIVO = 'apps-web.json';
const ARQUIVO_SITUACAO = 'apps-web-status.json';
const COOKIE = '__Host-dgclaw_app';
const PREFIXO_APP = '/__dgclaw_app__';
const PREFIXO_HOST_APP = '/__dgclaw/';
const COOKIE_MS = 12 * 3600 * 1000;
const CODIGO_MS = 60 * 1000;
const CODIGOS_MAX = 100;
const SESSOES_MAX = 500;
const APOSENTADOS_MAX = 200;
const ENVIO_MAX = 1024 * 1024 * 1024;
const PRAZO_PEDIDO_APP_MS = 60 * 60 * 1000;
const RX_HOST = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const RX_CHAVE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const RX_ID = /^[0-9a-f]{12}$/;
const RX_SLUG = /^[a-z0-9][a-z0-9-]{0,31}$/;
const SUFIXOS_DUPLOS = new Set(['com.br', 'net.br', 'org.br', 'co.uk', 'com.au']);
// Mesma lista de panel/lib/apps.js: portas de serviço do sistema dentro do container.
const FAIXAS_RECUSADAS = [[4001, 4001], [4300, 4399], [5900, 6099], [8300, 8399], [9222, 9229]];
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'proxy-connection']);

const sha256hex = (v) => crypto.createHash('sha256').update(v).digest('hex');
const portaValida = (p) => Number.isInteger(p) && p >= 1024 && p <= 65535 && !FAIXAS_RECUSADAS.some(([de, ate]) => p >= de && p <= ate);
const limpaTexto = (v, max) => String(typeof v === 'string' ? v : '').replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, max);

/** Host como se compara: minúsculo, sem porta e sem ponto final. */
function normalizaHost(v) {
  return String(v || '').trim().toLowerCase().replace(/:\d*$/, '').replace(/\.$/, '');
}

function hostDaUrl(v) {
  if (!v || v === 'null') return '';
  try { return normalizaHost(new URL(String(v)).hostname); } catch (_) { return ''; }
}

/** `volta` só vale como caminho do próprio app. */
function caminhoLocal(v) {
  const s = typeof v === 'string' ? v : '';
  return s.startsWith('/') && !s.startsWith('//') && !/[\\\x00-\x20\x7f]/.test(s) && /^[\x21-\x7e]*$/.test(s) && s.length <= 2000 ? s : '/';
}

/** Endereço que o dono vê preenchido: um rótulo <app>-<agente> junto do domínio do painel. */
function enderecoSugerido(dominio, chave, slug) {
  const rotulo = `${chave}-${slug}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+/, '').slice(0, 63).replace(/-+$/, '') || 'app';
  const d = normalizaHost(dominio);
  if (!d) return '';
  const partes = d.split('.');
  if (/(^|\.)(sslip\.io|hstgr\.cloud)$/.test(d)) return `${rotulo}.${d}`;
  if (partes.length >= 3 && !SUFIXOS_DUPLOS.has(partes.slice(1).join('.'))) return [rotulo, ...partes.slice(1)].join('.');
  return `${rotulo}.${d}`;
}

function nomeDeCookie(par) {
  const i = par.indexOf('=');
  return (i < 0 ? par : par.slice(0, i)).trim().toLowerCase();
}
const cookieDoSistema = (nome) => /^(?:__host-|__secure-)?dgclaw/.test(nome);

/** O que vai ao app: os cookies dele, sem nenhum do DG Claw. */
function cookiesDoApp(cabecalho) {
  const resto = String(cabecalho || '').split(';').map((p) => p.trim()).filter((p) => p && !cookieDoSistema(nomeDeCookie(p)) && !/^(?:__host-|__secure-)?dgclaw/i.test(p.replace(/^=+/, '')));
  return resto.length ? resto.join('; ') : null;
}

/** O app não grava cookie para o domínio de cima nem com nome do DG Claw. */
function setCookiePermitido(valor) {
  const partes = String(valor).split(';');
  const nome = nomeDeCookie(partes[0]);
  if (!nome || partes[0].indexOf('=') < 0 || cookieDoSistema(nome)) return false;
  return !partes.slice(1).some((a) => nomeDeCookie(a) === 'domain');
}

function criarAppsWeb({ config, log, auth, registro, proxy, agora, opcoes }) {
  const o = opcoes || {};
  const relogio = agora || (() => Date.now());
  const arquivo = path.join(config.dataDir, ARQUIVO);
  const trava = path.join(config.dataDir, `.${ARQUIVO}.trava`);
  const revalidaMs = o.appsRevalidaMs || 5000;
  const cacheDeclaradosMs = o.appsCacheMs == null ? 5000 : o.appsCacheMs;
  const envioMax = o.appsEnvioMax || ENVIO_MAX;
  const codigos = new Map(); // código -> { id, host, pai, exp }
  const sessoesApp = new Map(); // sha256(token) -> { host, pai, exp }
  const declarados = new Map(); // slug -> { ts, promessa }
  let cache = { assinatura: null, estado: { apps: [], aposentados: [] } };

  // ── ambiente da instalação ───────────────────────────────────────────────
  function ambiente() {
    const r = lerEnvArquivo(config.dgclawEnvArquivo);
    const v = r.vars || {};
    const dominio = normalizaHost(v.DGCLAW_DOMINIO);
    return {
      dominio: RX_HOST.test(dominio) ? dominio : '',
      tunel: v.DGCLAW_ATRAS_DE_TUNEL === '1',
      proxyExistente: v.DGCLAW_PROXY_EXISTENTE === '1',
      porta: Number(v.DGCLAW_PORTA_PAINEL) || config.porta,
    };
  }

  // ── estado em disco ──────────────────────────────────────────────────────
  function valida(a) {
    return a && typeof a === 'object' && RX_ID.test(a.id) && RX_SLUG.test(a.agente) && typeof a.instancia === 'string'
      && RX_CHAVE.test(a.key) && portaValida(a.porta) && typeof a.host === 'string' && RX_HOST.test(a.host);
  }
  function interpreta(texto) {
    const d = JSON.parse(texto);
    if (!d || typeof d !== 'object' || !Array.isArray(d.apps)) throw new Error('falta a lista "apps"');
    return {
      apps: d.apps.filter(valida).map((a) => ({ ...a, nome: limpaTexto(a.nome, 60) || a.key, icone: limpaTexto(a.icone, 8), fixar: a.fixar === true })),
      aposentados: (Array.isArray(d.aposentados) ? d.aposentados : []).filter((h) => typeof h === 'string' && RX_HOST.test(h)),
    };
  }
  function hostsDaSituacao() {
    try {
      const d = JSON.parse(fs.readFileSync(path.join(config.dataDir, ARQUIVO_SITUACAO), 'utf8'));
      return Object.keys(d.hosts || {}).filter((h) => RX_HOST.test(h));
    } catch (_) { return []; }
  }
  function estado() {
    let st;
    try { st = fs.statSync(arquivo); } catch (e) {
      if (e.code === 'ENOENT') cache = { assinatura: null, estado: { apps: [], aposentados: [] } };
      return cache.estado;
    }
    const assinatura = `${st.ino}:${st.mtimeMs}:${st.size}`;
    if (assinatura === cache.assinatura) return cache.estado;
    try {
      cache = { assinatura, estado: interpreta(fs.readFileSync(arquivo, 'utf8')) };
    } catch (e) {
      log('erro', `Apps: não consegui ler ${arquivo} (${e.message}). Fico com o que já tinha; os endereços conhecidos continuam sem mostrar o painel. Conserte o arquivo ou apague-o.`);
      // Sem nada na memória, os endereços que o servidor já configurou ficam como despublicados (nunca mostram o painel).
      if (cache.assinatura === null) cache.estado = { apps: [], aposentados: hostsDaSituacao() };
      cache.assinatura = assinatura;
    }
    return cache.estado;
  }

  async function comTrava(fn) {
    const inicio = Date.now();
    for (;;) {
      try { fs.mkdirSync(trava); break; } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        try { if (Date.now() - fs.statSync(trava).mtimeMs > 30000) { fs.rmdirSync(trava); continue; } } catch (_) { continue; }
        if (Date.now() - inicio > 10000) throw Object.assign(new Error('Outra mudança nos apps está em andamento no servidor. Tente de novo em instantes.'), { status: 503 });
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    try { return fn(); } finally { try { fs.rmdirSync(trava); } catch (_) { /* já saiu */ } }
  }

  function grava(e) {
    const tmp = `${arquivo}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ versao: 1, apps: e.apps, aposentados: e.aposentados.slice(-APOSENTADOS_MAX) }), { mode: 0o600 });
    fs.renameSync(tmp, arquivo);
  }

  /** Lê, muda e grava sob a trava. Arquivo ilegível não é regravado. */
  function mutar(fn) {
    return comTrava(() => {
      let atual = { apps: [], aposentados: [] };
      try { atual = interpreta(fs.readFileSync(arquivo, 'utf8')); } catch (e) {
        if (e.code !== 'ENOENT') throw Object.assign(new Error(`O arquivo dos apps (${arquivo}) está ilegível: ${e.message}. Nada foi gravado.`), { status: 503 });
      }
      const r = fn(atual);
      grava(atual);
      return r;
    });
  }

  /** O agente da publicação ainda é o mesmo (não foi removido nem recriado)? */
  function aindaVale(app) {
    const a = registro.obter(app.agente);
    return !!a && a.tipo !== 'admin' && instanciaDe(a) === app.instancia;
  }

  /** { ativos: host -> app, mortos: Set de hosts }. O domínio do painel nunca entra em nenhum dos dois. */
  function hosts() {
    const e = estado();
    // Sem app publicado nem despublicado, não há o que ler do disco a cada pedido.
    if (!e.apps.length && !e.aposentados.length) return { ativos: new Map(), mortos: new Set() };
    const { dominio } = ambiente();
    const ativos = new Map();
    const mortos = new Set(e.aposentados);
    const registroOk = registro.estado().ok;
    for (const app of e.apps) {
      // Registro ilegível: o endereço continua do app (indisponível), nunca vira do painel.
      if (!registroOk || aindaVale(app)) { ativos.set(app.host, app); mortos.delete(app.host); } else mortos.add(app.host);
    }
    ativos.delete(dominio); mortos.delete(dominio);
    return { ativos, mortos };
  }

  /** O pedido chegou num endereço de app (publicado ou despublicado)? */
  function doHost(req) {
    const nomes = [req.headers.host, ...String(req.headers['x-forwarded-host'] || '').split(',')].map(normalizaHost).filter(Boolean);
    const { ativos, mortos } = hosts();
    for (const h of nomes) if (ativos.has(h)) return { tipo: 'app', host: h, app: ativos.get(h) };
    for (const h of nomes) if (mortos.has(h)) return { tipo: 'aposentado', host: h };
    return null;
  }

  /** Pedido ao PAINEL vindo do endereço de um app: devolve o motivo da recusa, ou null. */
  function recusaNoPainel(req, pathname) {
    const { ativos, mortos } = hosts();
    if (!ativos.size && !mortos.size) return null;
    const modo = String(req.headers['sec-fetch-mode'] || '').toLowerCase();
    if (req.method === 'GET' && pathname === '/apps-entrar' && !req.headers.upgrade && (!modo || modo === 'navigate')) return null;
    const conhecido = (h) => !!h && (ativos.has(h) || mortos.has(h));
    const origem = hostDaUrl(req.headers.origin);
    const referencia = hostDaUrl(req.headers.referer);
    const motivo = 'Pedido recusado: ele veio do endereço de um app, que não tem acesso ao painel do DG Claw.';
    if (conhecido(origem) || conhecido(referencia)) return motivo;
    if (!origem && !referencia && String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'same-site' && modo !== 'navigate') return motivo;
    return null;
  }

  // ── sessões dos apps ─────────────────────────────────────────────────────
  function limpa(mapa, max) {
    const t = relogio();
    for (const [k, v] of mapa) if (v.exp <= t) mapa.delete(k);
    while (mapa.size >= max) mapa.delete(mapa.keys().next().value);
  }

  function sessaoDoApp(req, host) {
    for (const par of String(req.headers.cookie || '').split(';')) {
      const i = par.indexOf('=');
      if (i < 0 || par.slice(0, i).trim() !== COOKIE) continue;
      const chave = sha256hex(par.slice(i + 1).trim());
      const s = sessoesApp.get(chave);
      if (!s || s.host !== host) continue;
      if (s.exp > relogio() && auth.donoPorHash(s.pai)) return { chave, ...s };
      sessoesApp.delete(chave);
    }
    return null;
  }

  const SEM_CACHE = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN' };

  function pedeEntrada(req, res, app, volta) {
    const { dominio } = ambiente();
    const destino = `https://${dominio}/apps-entrar?app=${app.id}&volta=${encodeURIComponent(volta)}`;
    const navegacao = req.method === 'GET' && /\btext\/html\b/.test(String(req.headers.accept || ''));
    if (!navegacao || !dominio) return H.erroJson(res, 401, 'Entre pelo DG Claw para abrir este app.', undefined, SEM_CACHE);
    const html = '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
      + `<meta http-equiv="refresh" content="0;url=${H.escapaHtml(destino)}"><title>Entrando</title></head>`
      + `<body style="font-family:system-ui,sans-serif;max-width:30rem;margin:12vh auto;padding:0 1rem"><p>Abrindo ${H.escapaHtml(app.nome)}.</p>`
      + `<p><a href="${H.escapaHtml(destino)}" style="display:inline-block;padding:.6rem 0">Entrar pelo DG Claw</a></p></body></html>`;
    res.writeHead(401, { ...SEM_CACHE, 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html) });
    return res.end(html);
  }

  /** GET /apps-entrar, no endereço do painel, com o dono já conferido (sessão, escopo e cadeado). */
  function entrar(req, res, url, sessao) {
    if (!sessao || sessao.via || sessao.papel !== 'dono') return H.paginaErro(res, 403, 'Acesso não liberado', 'Só o dono do DG Claw abre os apps.', SEM_CACHE);
    const app = [...hosts().ativos.values()].find((a) => a.id === url.searchParams.get('app'));
    if (!app) return H.paginaErro(res, 404, 'App não publicado', 'Este app não está mais publicado. Publique de novo pela aba Apps do agente.', SEM_CACHE);
    limpa(codigos, CODIGOS_MAX);
    const codigo = crypto.randomBytes(32).toString('base64url');
    codigos.set(codigo, { id: app.id, host: app.host, pai: auth.hashDaSessao(req), exp: relogio() + CODIGO_MS });
    const volta = caminhoLocal(url.searchParams.get('volta'));
    res.writeHead(302, { ...SEM_CACHE, Location: `https://${app.host}${PREFIXO_HOST_APP}entrar?c=${codigo}&volta=${encodeURIComponent(volta)}` });
    return res.end();
  }

  function consomeCodigo(req, res, url, host, app) {
    const c = url.searchParams.get('c') || '';
    const dados = codigos.get(c);
    codigos.delete(c);
    if (req.method !== 'GET' || !dados || dados.host !== host || dados.id !== app.id || dados.exp <= relogio() || !auth.donoPorHash(dados.pai)) {
      return H.paginaErro(res, 401, 'Entrada vencida', 'Este link de entrada já foi usado ou venceu. Abra o app de novo pelo DG Claw.', SEM_CACHE);
    }
    limpa(sessoesApp, SESSOES_MAX);
    const token = crypto.randomBytes(32).toString('base64url');
    sessoesApp.set(sha256hex(token), { host, pai: dados.pai, exp: relogio() + COOKIE_MS });
    res.writeHead(302, {
      ...SEM_CACHE, Location: caminhoLocal(url.searchParams.get('volta')),
      'Set-Cookie': `${COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${COOKIE_MS / 1000}`,
    });
    return res.end();
  }

  // ── repasse ──────────────────────────────────────────────────────────────
  /** Os apps que o painel do agente declara agora (cache curto). */
  function declaradosDoAgente(slug, usar) {
    const c = declarados.get(slug);
    if (usar && c && Date.now() - c.ts < cacheDeclaradosMs) return c.promessa;
    const promessa = new Promise((resolve, reject) => {
      const d = proxy.destino(slug);
      if (d.status) return reject(Object.assign(new Error(d.motivo), { status: d.status }));
      const req = http.request({
        host: '127.0.0.1', port: d.agente.porta_painel, path: `/p/${slug}/api/apps`, method: 'GET', timeout: 10000,
        headers: { 'x-dgclaw-proxy': d.segredo, 'x-dgclaw-usuario': 'DG Claw', 'x-dgclaw-papel': 'dono' },
      }, (res) => {
        const partes = []; let total = 0;
        res.on('data', (p) => { total += p.length; if (total > 256 * 1024) req.destroy(new Error('resposta grande demais')); else partes.push(p); });
        res.on('error', reject);
        res.on('end', () => {
          try {
            const j = JSON.parse(Buffer.concat(partes).toString('utf8'));
            if (res.statusCode !== 200 || !Array.isArray(j.apps)) throw new Error(`resposta ${res.statusCode}`);
            resolve(j.apps.filter((a) => a && a.tipo === 'web' && typeof a.key === 'string' && RX_CHAVE.test(a.key)));
          } catch (e) { reject(Object.assign(new Error(`O painel do agente não devolveu a lista de apps (${e.message}).`), { status: 502 })); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('tempo esgotado')));
      req.on('error', (e) => reject(Object.assign(new Error(`O painel do agente não respondeu (${e.code || e.message}).`), { status: 502 })));
      return req.end();
    });
    declarados.set(slug, { ts: Date.now(), promessa });
    promessa.catch(() => declarados.delete(slug));
    return promessa;
  }

  const DESATUALIZADO = 'O painel deste agente é de uma versão sem apps com tela própria. Atualize o DG Claw e recrie o agente (sudo dgclaw atualizar).';

  async function repassar(req, res, host, app, sessao) {
    let lista;
    try { lista = await declaradosDoAgente(app.agente, true); } catch (e) { return H.paginaErro(res, e.status || 502, 'App fora do ar', e.message, SEM_CACHE); }
    const d = lista.find((a) => a.key === app.key);
    if (d && d.porta === undefined) return H.paginaErro(res, 502, 'Atualize o agente', DESATUALIZADO, SEM_CACHE);
    if (!d || !d.suportado || d.porta !== app.porta) {
      return H.paginaErro(res, 409, 'App mudou', 'O agente não declara mais este app nesta porta. Publique de novo pela aba Apps dele.', SEM_CACHE);
    }
    const dest = proxy.destino(app.agente);
    if (dest.status) return H.paginaErro(res, dest.status, 'App fora do ar', dest.motivo, SEM_CACHE);
    const declarado = Number(req.headers['content-length']);
    const grande = () => H.erroJson(res, 413, 'O envio passou do limite de 1 GB.', undefined, { ...SEM_CACHE, Connection: 'close' });
    if (Number.isFinite(declarado) && declarado > envioMax) return grande();

    const conexao = new Set(String(req.headers.connection || '').toLowerCase().split(',').map((s) => s.trim()));
    const h = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (HOP.has(k) || conexao.has(k) || k.startsWith('x-dgclaw-') || k === 'cookie' || k === 'expect') continue;
      h[k] = v;
    }
    const ck = cookiesDoApp(req.headers.cookie);
    if (ck) h.cookie = ck;
    // Sem tamanho declarado e com corpo, o Node precisa saber que vai em pedaços.
    if (req.headers['transfer-encoding']) h['transfer-encoding'] = 'chunked';
    Object.assign(h, {
      host, 'x-forwarded-host': host, 'x-forwarded-proto': 'https', 'x-forwarded-for': H.ipDoPedido(req, config.proxiesConfiaveis),
      'x-dgclaw-proxy': dest.segredo, 'x-dgclaw-app': app.key, 'x-dgclaw-app-porta': String(app.porta),
    });

    const vale = () => {
      const atual = hosts().ativos.get(host);
      return !!atual && atual.id === app.id && atual.porta === app.porta && !!auth.donoPorHash(sessao.pai) && sessao.exp > relogio();
    };
    // A sessão pode ter sido encerrada enquanto o painel respondia a lista.
    if (!vale()) return pedeEntrada(req, res, app, '/');

    let preq;
    const derruba = () => { if (preq) preq.destroy(); res.destroy(); };
    const relogioRevalida = setInterval(() => { if (!vale()) { log('aviso', `Apps: fechei uma conexão de ${host}, a sessão ou a publicação deixou de valer.`); derruba(); } }, revalidaMs);
    if (relogioRevalida.unref) relogioRevalida.unref();
    res.on('close', () => { clearInterval(relogioRevalida); if (!res.writableFinished && preq) preq.destroy(); });

    preq = http.request({ host: '127.0.0.1', port: dest.agente.porta_painel, method: req.method, path: PREFIXO_APP + req.url, headers: h }, (pres) => {
      if (pres.headers['x-dgclaw-app-relay'] !== '1') {
        pres.destroy();
        return H.paginaErro(res, 502, 'Atualize o agente', DESATUALIZADO, SEM_CACHE);
      }
      const doApp = new Set(String(pres.headers.connection || '').toLowerCase().split(',').map((s) => s.trim()));
      const saida = {};
      for (const [k, v] of Object.entries(pres.headers)) {
        if (HOP.has(k) || doApp.has(k) || ['x-dgclaw-app-relay', 'clear-site-data', 'strict-transport-security', 'service-worker-allowed', 'set-cookie'].includes(k)) continue;
        saida[k] = v;
      }
      const cookies = (pres.headers['set-cookie'] || []).filter(setCookiePermitido);
      if (cookies.length) saida['set-cookie'] = cookies;
      saida['x-content-type-options'] = 'nosniff';
      saida['x-frame-options'] = 'SAMEORIGIN';
      res.writeHead(pres.statusCode, saida);
      res.flushHeaders();
      pres.pipe(res);
      pres.on('error', () => res.destroy());
      return undefined;
    });
    preq.on('error', (e) => {
      if (res.headersSent || res.destroyed) return res.destroy();
      log('erro', `Apps: o painel do agente ${app.agente} não respondeu ao app ${app.key} (${e.code || e.message}).`);
      return H.paginaErro(res, 502, 'App fora do ar', `O agente não respondeu (${e.code || e.message}). Confira se ele está ligado.`, SEM_CACHE);
    });

    let total = 0;
    let estourou = false;
    req.on('data', (c) => {
      total += c.length;
      if (total <= envioMax || estourou) return;
      estourou = true;
      req.unpipe(preq);
      preq.destroy();
      if (!res.headersSent) grande(); else res.destroy();
      req.resume();
    });
    req.on('end', () => {
      if (estourou) return;
      // Sessão revogada durante um envio longo: o app não recebe o fim do corpo.
      if (!vale()) derruba(); else preq.end();
    });
    req.on('error', derruba);
    req.pipe(preq, { end: false });
    return undefined;
  }

  /** Todo pedido num endereço de app. Nunca chega a uma rota do painel. */
  async function atender(req, res, alvo) {
    if (alvo.tipo === 'aposentado') {
      // Sem "cookies": ele apagaria os cookies do domínio inteiro, inclusive os do painel.
      return H.paginaErro(res, 410, 'App despublicado', 'Este endereço não tem mais app publicado.', { ...SEM_CACHE, 'Clear-Site-Data': '"storage", "cache"' });
    }
    const { host, app } = alvo;
    if (req.headers['service-worker']) return H.erroJson(res, 403, 'Service worker não é aceito nos apps do DG Claw.', undefined, SEM_CACHE);
    let url;
    if (!String(req.url).startsWith('/')) return H.erroJson(res, 400, 'Endereço inválido.', undefined, SEM_CACHE);
    try { url = new URL(`http://local${req.url}`); } catch (_) { return H.erroJson(res, 400, 'Endereço inválido.', undefined, SEM_CACHE); }
    if (req.url.startsWith(PREFIXO_HOST_APP)) {
      if (url.pathname === `${PREFIXO_HOST_APP}entrar`) return consomeCodigo(req, res, url, host, app);
      return H.erroJson(res, 404, 'Endereço reservado ao DG Claw.', undefined, SEM_CACHE);
    }
    const sessao = sessaoDoApp(req, host);
    if (!sessao) return pedeEntrada(req, res, app, caminhoLocal(req.url));
    const leitura = req.method === 'GET' || req.method === 'HEAD';
    if (!leitura && req.headers.origin !== `https://${host}`) return H.erroJson(res, 403, 'Pedido recusado: a origem não é a deste app.', undefined, SEM_CACHE);
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (leitura && site && site !== 'same-origin' && site !== 'none' && String(req.headers['sec-fetch-mode'] || '').toLowerCase() !== 'navigate') {
      return H.erroJson(res, 403, 'Pedido recusado: ele veio de outro endereço.', undefined, SEM_CACHE);
    }
    return repassar(req, res, host, app, sessao);
  }

  // ── API do dono ──────────────────────────────────────────────────────────
  function situacoes() {
    try { return JSON.parse(fs.readFileSync(path.join(config.dataDir, ARQUIVO_SITUACAO), 'utf8')).hosts || {}; } catch (_) { return {}; }
  }

  function instrucoes(host, amb) {
    if (amb.proxyExistente) {
      return `No seu proxy, crie um site para ${host} que repasse tudo para http://127.0.0.1:${amb.porta}, mantendo o cabeçalho Host, `
        + 'com X-Forwarded-Proto https e HTTPS ligado. Depois de publicar, o trecho pronto para nginx aparece aqui.';
    }
    if (amb.tunel) return `No seu túnel, crie o nome público ${host} apontando para https://127.0.0.1:443, com Origin Server Name ${host} e No TLS Verify.`;
    if (/(^|\.)(sslip\.io|hstgr\.cloud)$/.test(host)) return 'Nada a fazer: o endereço já aponta para o servidor.';
    return `No DNS do seu domínio, crie um registro tipo A para ${host} com o mesmo IP do painel.`;
  }

  function publico(app, amb, situacao) {
    const s = situacao[app.host];
    return {
      id: app.id, agente: app.agente, key: app.key, porta: app.porta, host: app.host, url: `https://${app.host}/`, nome: app.nome, icone: app.icone, fixar: app.fixar,
      vale: aindaVale(app), situacao: s ? { estado: String(s.estado), mensagem: String(s.mensagem || '') } : { estado: 'aguardando', mensagem: 'O servidor ainda está configurando o endereço.' },
      instrucoes: instrucoes(app.host, amb),
    };
  }

  /** Botões fixos do menu de um agente. */
  function fixos(slug) {
    return [...hosts().ativos.values()].filter((a) => a.agente === slug && a.fixar).map((a) => ({ id: a.id, nome: a.nome, url: `https://${a.host}/` }));
  }

  /** Endereço ainda sem DNS: regravar o estado faz o servidor conferir de novo (dgclaw-apps.path). */
  function reconferir(situacao) {
    const pendente = Object.values(situacao).some((s) => s && s.estado === 'aguardando_dns');
    if (!pendente) return;
    let mtime = 0;
    try { mtime = fs.statSync(path.join(config.dataDir, ARQUIVO_SITUACAO)).mtimeMs; } catch (_) { return; }
    if (Date.now() - mtime < 60000) return;
    mutar(() => {}).catch((e) => log('aviso', `Apps: não pedi a nova conferência do DNS (${e.message}).`));
  }

  async function publicar(req, corpo) {
    const falha = (status, motivo) => Object.assign(new Error(motivo), { status });
    const slug = String(corpo.agente || '');
    const chave = String(corpo.key || '');
    const host = String(corpo.host || '').trim().toLowerCase();
    const porta = corpo.porta;
    const amb = ambiente();
    if (!amb.dominio) throw falha(409, 'O painel ainda não tem um domínio com HTTPS. Configure um (sudo dgclaw dominio trocar <nome>) antes de publicar apps.');
    const agente = RX_SLUG.test(slug) ? registro.obter(slug) : null;
    if (!agente) throw falha(404, 'Não existe esse agente.');
    if (agente.tipo === 'admin') throw falha(403, 'O Admin roda no próprio servidor e não publica apps.');
    if (!RX_CHAVE.test(chave)) throw falha(400, 'Nome de app inválido.');
    if (!portaValida(porta)) throw falha(400, 'Porta inválida ou reservada ao sistema.');
    if (!RX_HOST.test(host)) throw falha(400, 'Endereço inválido: use só o nome, em minúsculas, sem https://, sem porta e sem barra.');
    const doPainel = [amb.dominio, normalizaHost(H.hostDoPedido(req, config.proxiesConfiaveis)), ...[...config.origensExtras].map(hostDaUrl)];
    if (doPainel.includes(host)) throw falha(409, 'Esse é o endereço do próprio painel. O app precisa de um endereço só dele.');
    const instancia = instanciaDe(agente);
    if (!instancia) throw falha(409, 'Não consegui identificar este agente no servidor. Rode: sudo dgclaw agente reparar ' + slug);
    const lista = await declaradosDoAgente(slug, false);
    const d = lista.find((a) => a.key === chave);
    if (d && d.porta === undefined) throw falha(502, DESATUALIZADO);
    if (!d || !d.suportado || d.porta !== porta) throw falha(409, 'O agente não declara esse app nessa porta. Atualize a tela e confira.');
    return mutar((e) => {
      const outro = e.apps.find((a) => a.host === host && !(a.agente === slug && a.key === chave) && aindaVale(a));
      if (outro) throw falha(409, `O endereço ${host} já é do app "${outro.nome}".`);
      const antes = e.apps.filter((a) => a.host === host || (a.agente === slug && a.key === chave));
      e.apps = e.apps.filter((a) => !antes.includes(a));
      const app = { id: crypto.randomBytes(6).toString('hex'), agente: slug, instancia, key: chave, porta, nome: limpaTexto(d.nome, 60) || chave, icone: limpaTexto(d.icone, 8), fixar: d.fixar === true, host, aprovado_em: new Date(relogio()).toISOString() };
      e.apps.push(app);
      e.aposentados = [...new Set([...e.aposentados, ...antes.map((a) => a.host)])].filter((h) => h !== host);
      return app;
    });
  }

  function despublicar(id) {
    return mutar((e) => {
      const app = e.apps.find((a) => a.id === id);
      if (!app) return null;
      e.apps = e.apps.filter((a) => a !== app);
      e.aposentados = [...new Set([...e.aposentados, app.host])];
      return app;
    });
  }

  /** /api/apps-web[/<id>]: só o dono, pela tela (o server.js confere a Origin de toda escrita). */
  async function api(req, res, url, sessao) {
    const p = url.pathname;
    if (!sessao || sessao.via || sessao.papel !== 'dono') return H.erroJson(res, 403, 'Só o dono do DG Claw, pela tela, publica apps.');
    try {
      if (p === '/api/apps-web' && req.method === 'GET') {
        const amb = ambiente();
        const situacao = situacoes();
        reconferir(situacao);
        const slug = url.searchParams.get('agente');
        const publicados = estado().apps.filter((a) => (!slug || a.agente === slug) && aindaVale(a)).map((a) => publico(a, amb, situacao));
        const corpo = { ok: true, painel_dominio: amb.dominio || null, publicados };
        if (slug) {
          const agente = RX_SLUG.test(slug) ? registro.obter(slug) : null;
          if (!agente) return H.erroJson(res, 404, 'Não existe esse agente.');
          try {
            const lista = agente.tipo === 'admin' ? [] : await declaradosDoAgente(slug, false);
            corpo.declarados = lista.map((d) => {
              const sugerido = amb.dominio ? enderecoSugerido(amb.dominio, d.key, slug) : '';
              return {
                key: d.key, nome: limpaTexto(d.nome, 60) || d.key, icone: limpaTexto(d.icone, 8), porta: Number.isInteger(d.porta) ? d.porta : null, fixar: d.fixar === true,
                suportado: d.suportado === true && portaValida(d.porta), motivo: d.porta === undefined ? DESATUALIZADO : limpaTexto(d.motivo, 200) || null,
                endereco_sugerido: sugerido, instrucoes: sugerido ? instrucoes(sugerido, amb) : '',
              };
            });
          } catch (e) { corpo.declarados = []; corpo.aviso = e.message; }
        }
        return H.enviaJson(res, 200, corpo);
      }
      if (p === '/api/apps-web' && req.method === 'POST') {
        const corpo = await H.lerJson(req, 4 * 1024);
        const app = await publicar(req, corpo);
        log('info', `Apps: ${sessao.usuario} publicou o app ${app.key} do agente ${app.agente} (porta ${app.porta}) em ${app.host}.`);
        return H.enviaJson(res, 201, { ok: true, app: publico(app, ambiente(), situacoes()) });
      }
      const um = /^\/api\/apps-web\/([0-9a-f]{12})$/.exec(p);
      if (um && req.method === 'DELETE') {
        const app = await despublicar(um[1]);
        if (!app) return H.erroJson(res, 404, 'Esse app não está publicado.');
        log('info', `Apps: ${sessao.usuario} despublicou ${app.host} (app ${app.key} do agente ${app.agente}).`);
        return H.enviaJson(res, 200, { ok: true });
      }
      return H.erroJson(res, um || p === '/api/apps-web' ? 405 : 404, 'Use GET /api/apps-web, POST /api/apps-web ou DELETE /api/apps-web/<id>. Veja /api/v1/apps-web/docs.md.');
    } catch (e) {
      if (!e.status) log('erro', `Apps: falha em ${req.method} ${p.slice(0, 80)}: ${e.message}`);
      return H.erroJson(res, e.status || 500, e.status ? e.message : 'Não consegui mudar os apps. O detalhe está no log do servidor.');
    }
  }

  return { doHost, atender, recusaNoPainel, entrar, api, fixos, PRAZO_PEDIDO_APP_MS };
}

module.exports = { criarAppsWeb, enderecoSugerido, cookiesDoApp, setCookiePermitido, caminhoLocal, portaValida, normalizaHost, COOKIE, PREFIXO_APP };

'use strict';
// Apps do agente com tela própria: publicação, a porta própria dos apps (roteada pelo Host), entrada do dono e repasse ao painel.
// Desenho e garantias em docs/APPS-WEB.md. O estado fica em <dataDir>/apps-web.json e é mudado sob a mesma trava
// (pasta) que o `dgclaw app` usa no servidor, para um não apagar o que o outro gravou.

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { Transform } = require('node:stream');
const H = require('./http');
const { instanciaDe } = require('./instancia');
const { lerEnvArquivo } = require('./config');

const ARQUIVO = 'apps-web.json';
const ARQUIVO_SITUACAO = 'apps-web-status.json';
// Gravado para pedir uma sincronização sem tocar no cadastro (vigiado pelo dgclaw-apps.path).
const ARQUIVO_PEDIDO = 'apps-web-pedido';
const PRAZO_TRAVA_MS = 10000;
const COOKIE = '__Host-dgclaw_app';
// Qual publicação este navegador viu por último neste endereço (ver consomeCodigo).
const COOKIE_MARCA = '__Host-dgclaw_pub';
const MARCA_SEG = 365 * 24 * 3600;
const PREFIXO_APP = '/__dgclaw_app__';
const PREFIXO_HOST_APP = '/__dgclaw/';
const COOKIE_MS = 12 * 3600 * 1000;
const CODIGO_MS = 60 * 1000;
const CODIGOS_MAX = 100;
const SESSOES_MAX = 500;
const ENVIO_MAX = 1024 * 1024 * 1024;
const PRAZO_PEDIDO_APP_MS = 60 * 60 * 1000;
const RX_HOST = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const RX_CHAVE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const RX_ID = /^[0-9a-f]{12}$/;
const RX_INSTANCIA = /^(?:i:.+|casa:\d+:\d+)$/;
const RX_SLUG = /^[a-z0-9][a-z0-9-]{0,31}$/;
const CHAVE_INVALIDA = 'o "key" do app precisa ter até 64 letras, números, ponto, hífen ou sublinhado, começando por letra ou número. Peça ao agente para encurtar ou trocar o nome no .dgclaw/apps.json.';
// Só se tira o primeiro rótulo do domínio do painel quando o que sobra é claramente registrável; na dúvida, nada se tira.
const RESTO_REGISTRAVEL = /^(?!(?:com|net|org|gov|edu|co)\.)[a-z0-9-]+\.(?:com|net|org|io|app|dev|ai|co)$|^[a-z0-9-]+\.(?:com|net|org|gov|edu|co)\.[a-z]{2}$/;
// Domínios em que cada nome é de um dono diferente (ou resolve qualquer IP): o "irmão" do painel seria de outra pessoa.
const SUFIXOS_COMPARTILHADOS = new RegExp(`(^|\\.)(${[
  'sslip.io', 'nip.io', 'traefik.me', 'hstgr.cloud', 'duckdns.org', 'ddns.net', 'no-ip.org', 'hopto.org', 'zapto.org', 'dynv6.net', 'dyndns.org',
  'freeddns.org', 'mooo.com', 'eu.org', 'github.io', 'gitlab.io', 'vercel.app', 'netlify.app', 'pages.dev', 'workers.dev', 'fly.dev',
  'onrender.com', 'herokuapp.com', 'ngrok.io', 'ngrok.app', 'ngrok.dev', 'ngrok-free.app', 'trycloudflare.com', 'ts.net', 'azurewebsites.net',
  'contaboserver.net', 'br.com', 'us.com', 'uk.com', 'eu.com', 'de.com', 'blogspot.com', 'blogspot.com.br',
].join('|').replaceAll('.', '\\.')})$`);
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

/** Endereço que o dono vê preenchido: um rótulo <app>-<agente> junto do domínio do painel. */
function enderecoSugerido(dominio, chave, slug) {
  const rotulo = `${chave}-${slug}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+/, '').slice(0, 63).replace(/-+$/, '') || 'app';
  const d = normalizaHost(dominio);
  if (!d) return '';
  const partes = d.split('.');
  if (SUFIXOS_COMPARTILHADOS.test(d)) return `${rotulo}.${d}`;
  if (partes.length >= 3 && RESTO_REGISTRAVEL.test(partes.slice(1).join('.'))) return [rotulo, ...partes.slice(1)].join('.');
  return `${rotulo}.${d}`;
}

function origemDe(v) {
  try { return new URL(String(v)).origin; } catch (_) { return ''; }
}

function nomeDeCookie(par) {
  const i = par.indexOf('=');
  return (i < 0 ? par : par.slice(0, i)).trim().toLowerCase();
}
// Prefixo só dos cookies do app: "__Host-" sozinho também é usado por proxy de autenticação no mesmo endereço.
const COOKIE_DO_APP = '__Host-app_';
const CACHE_DO_APP_FORA = ['cdn-cache-control', 'cloudflare-cdn-cache-control', 'surrogate-control', 'expires'];
// Só estes cabeçalhos do pedido chegam ao app: credencial ou identidade posta por um proxy no caminho fica de fora.
const CABECALHO_DO_APP = new Set([
  'accept', 'accept-charset', 'accept-encoding', 'accept-language', 'cache-control', 'pragma', 'dnt', 'user-agent', 'origin', 'referer',
  'content-disposition', 'content-encoding', 'content-language', 'content-length', 'content-range', 'content-type',
  'range', 'if-match', 'if-none-match', 'if-modified-since', 'if-unmodified-since', 'if-range', 'last-event-id', 'x-requested-with',
  'sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site', 'sec-fetch-user', 'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform',
]);
// Cabeçalhos de resposta com que o app mandaria um proxy no caminho servir um arquivo ou outro endereço.
const ORDEM_AO_PROXY = /^x-(?:accel-|sendfile|lighttpd-|litespeed-|reproxy-|archive-files)/;
// Páginas do painel que se abrem por um link de outro site. O GET delas não muda nada; /sair, por isso, fica de fora.
const PAGINA_POR_LINK = /^\/(?:(?:login|primeiro-acesso|conectar|cadeado|apps-entrar|p\/[^/]+)\/?)?$/;

/** O que vai ao app: só os cookies com o prefixo dele (o navegador garante que nasceram no próprio endereço). */
function cookiesDoApp(cabecalho) {
  const resto = String(cabecalho || '').split(';').map((p) => p.trim()).filter((p) => p.startsWith(COOKIE_DO_APP));
  return resto.length ? resto.join('; ') : null;
}

/** O app só grava cookie com o prefixo dele, e nunca para o domínio de cima. */
function setCookiePermitido(valor) {
  const partes = String(valor).split(';');
  if (!partes[0].trim().startsWith(COOKIE_DO_APP) || partes[0].indexOf('=') < 0) return false;
  return !partes.slice(1).some((a) => nomeDeCookie(a) === 'domain');
}

function criarAppsWeb({ config, log, auth, registro, proxy, agora, opcoes }) {
  const o = opcoes || {};
  const relogio = agora || (() => Date.now());
  const arquivo = path.join(config.dataDir, ARQUIVO);
  const trava = path.join(config.dataDir, `.${ARQUIVO}.trava`);
  const prazoTravaMs = o.appsTravaMs || PRAZO_TRAVA_MS;
  const revalidaMs = o.appsRevalidaMs || 5000;
  const cacheDeclaradosMs = o.appsCacheMs == null ? 5000 : o.appsCacheMs;
  const envioMax = o.appsEnvioMax || ENVIO_MAX;
  const sessoesMax = o.appsSessoesMax || SESSOES_MAX;
  let pedidoSync = 0; // última vez que este processo pediu uma sincronização
  const codigos = new Map(); // código -> { id, host, pai, exp }
  const sessoesApp = new Map(); // sha256(token) -> { host, pai, exp }
  const declarados = new Map(); // slug -> { ts, promessa }
  let cache = { assinatura: null, estado: { apps: [] } };

  // ── ambiente da instalação ───────────────────────────────────────────────
  function ambiente() {
    const r = lerEnvArquivo(config.dgclawEnvArquivo);
    const v = r.vars || {};
    const dominio = normalizaHost(v.DGCLAW_DOMINIO);
    return {
      dominio: RX_HOST.test(dominio) ? dominio : '',
      tunel: v.DGCLAW_ATRAS_DE_TUNEL === '1',
      proxyExistente: v.DGCLAW_PROXY_EXISTENTE === '1',
    };
  }

  // ── estado em disco ──────────────────────────────────────────────────────
  function valida(a) {
    // Só texto entra nas expressões: elas converteriam número ou ausência em string, e o tipo errado ficaria.
    return a && typeof a === 'object' && ['id', 'agente', 'instancia', 'key', 'host'].every((c) => typeof a[c] === 'string')
      && RX_ID.test(a.id) && RX_SLUG.test(a.agente) && RX_INSTANCIA.test(a.instancia) && RX_CHAVE.test(a.key) && portaValida(a.porta) && RX_HOST.test(a.host);
  }
  function interpreta(texto) {
    const d = JSON.parse(texto);
    if (!d || typeof d !== 'object' || !Array.isArray(d.apps)) throw new Error('falta a lista "apps"');
    // Um registro ruim não é descartado: a próxima gravação o apagaria antes de o dono poder consertar.
    const ruim = d.apps.findIndex((a) => !valida(a));
    if (ruim >= 0) throw new Error(`o registro número ${ruim + 1} da lista (endereço "${limpaTexto(d.apps[ruim] && d.apps[ruim].host, 80)}") tem um campo inválido`);
    return {
      apps: d.apps.map((a) => ({ ...a, nome: limpaTexto(a.nome, 60) || a.key, icone: limpaTexto(a.icone, 8), fixar: a.fixar === true })),
    };
  }
  /** Sem leitura boa não há repasse. A lista anterior só serve para o painel continuar recusando os endereços. */
  function suspende(e) {
    if (!cache.estado.ilegivel) log('erro', `Apps: não consegui ler ${arquivo} (${e.message}). Suspendi os apps até o arquivo voltar a ser lido: conserte-o ou apague-o e publique de novo.`);
    // Sem assinatura: a próxima chamada lê de novo, então uma falha passageira não fica memorizada.
    cache = { assinatura: null, estado: { apps: cache.estado.apps, ilegivel: true, motivo: limpaTexto(e.message, 200) } };
    return cache.estado;
  }
  function estado() {
    let st;
    try { st = fs.statSync(arquivo); } catch (e) {
      if (e.code !== 'ENOENT') return suspende(e);
      cache = { assinatura: null, estado: { apps: [] } };
      return cache.estado;
    }
    const assinatura = `${st.ino}:${st.mtimeMs}:${st.size}`;
    if (assinatura === cache.assinatura) return cache.estado;
    try {
      cache = { assinatura, estado: interpreta(fs.readFileSync(arquivo, 'utf8')) };
    } catch (e) {
      return suspende(e);
    }
    return cache.estado;
  }

  async function comTrava(fn) {
    const inicio = Date.now();
    for (;;) {
      try { fs.mkdirSync(trava); break; } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        // O prazo vem antes de tudo: trava velha que não sai (rmdir falhando) não pode prender o processo no laço.
        if (Date.now() - inicio > prazoTravaMs) throw Object.assign(new Error('Outra mudança nos apps está em andamento no servidor. Tente de novo em instantes.'), { status: 503 });
        try { if (Date.now() - fs.statSync(trava).mtimeMs > 30000) fs.rmdirSync(trava); } catch (_) { /* tenta de novo até o prazo */ }
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    try { return fn(); } finally { try { fs.rmdirSync(trava); } catch (_) { /* já saiu */ } }
  }

  function gravaJson(destino, dados) {
    const tmp = `${destino}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(dados), { mode: 0o600 });
    fs.renameSync(tmp, destino);
  }

  /** O arquivo como está no disco, ou `vazio` se não existe. Ilegível não é regravado. */
  function leParaMudar(caminho, extrai, vazio, oQue) {
    try { return extrai(fs.readFileSync(caminho, 'utf8')); } catch (e) {
      if (e.code === 'ENOENT') return vazio;
      throw Object.assign(new Error(`O ${oQue} (${caminho}) está ilegível: ${e.message}. Nada foi gravado.`), { status: 503 });
    }
  }

  /** Lê, muda e grava sob a trava. */
  function mutar(fn) {
    return comTrava(() => {
      const atual = leParaMudar(arquivo, interpreta, { apps: [] }, 'arquivo dos apps');
      const r = fn(atual);
      gravaJson(arquivo, { versao: 1, apps: atual.apps });
      pedidoSync = Date.now();
      return r;
    });
  }

  /** O agente da publicação ainda é o mesmo (não foi removido nem recriado)? */
  function aindaVale(app) {
    const a = registro.obter(app.agente);
    return !!a && a.tipo !== 'admin' && instanciaDe(a) === app.instancia;
  }

  /**
   * A publicação fica guardada (e o endereço, reservado): o agente existe e não foi recriado. Sem "instancia" no
   * registro, a casa desmontada não prova recriação: o app fica suspenso, mas não é descartado.
   */
  function guardada(app) {
    const a = registro.obter(app.agente);
    // Item presente mas estragado no registro não é agente removido: só a remoção ou a recriação confirmada descarta.
    if (!a) return registro.estado().invalidos.includes(app.agente);
    return a.tipo !== 'admin' && (!a.instancia || instanciaDe(a) === app.instancia);
  }

  const ORFA = 'Publicação suspensa: o agente dela foi removido ou recriado. Despublique e, se quiser, publique de novo.';
  const SEM_IDENTIDADE = 'App suspenso: o servidor não consegue confirmar a identidade do agente. Confira se a pasta dele está montada e se o item dele no registro de agentes está completo.';

  /** host -> app publicado. O domínio do painel nunca entra. */
  function publicados() {
    const { apps } = estado();
    const ativos = new Map();
    if (!apps.length) return ativos;
    const registroOk = registro.estado().ok;
    for (const app of apps) {
      // Registro ilegível: o endereço continua do app (indisponível), nunca vira do painel.
      if (!registroOk || guardada(app)) ativos.set(app.host, app);
    }
    ativos.delete(ambiente().dominio);
    return ativos;
  }

  /** O pedido chegou à porta do PAINEL pelo endereço de um app (proxy apontado para a porta errada)? */
  function ehHostDeApp(req) {
    const ativos = publicados();
    return ativos.size > 0 && [req.headers.host, H.hostDoPedido(req, config.proxiesConfiaveis)].some((h) => ativos.has(normalizaHost(h)));
  }

  /** Pedido ao PAINEL vindo do endereço de um app: devolve o motivo da recusa, ou null. */
  function recusaNoPainel(req, pathname) {
    const ativos = publicados();
    if (!ativos.size) return null;
    const modo = String(req.headers['sec-fetch-mode'] || '').toLowerCase();
    if (req.method === 'GET' && pathname === '/apps-entrar' && !req.headers.upgrade && (!modo || modo === 'navigate')) return null;
    const origem = hostDaUrl(req.headers.origin);
    const referencia = hostDaUrl(req.headers.referer);
    const motivo = 'Pedido recusado: ele veio do endereço de um app, que não tem acesso ao painel do DG Claw.';
    if (ativos.has(origem) || ativos.has(referencia)) return motivo;
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (!origem && !referencia && (site === 'same-site' || site === 'cross-site')) {
      const porLink = modo === 'navigate' && (req.method === 'GET' || req.method === 'HEAD') && PAGINA_POR_LINK.test(pathname);
      if (!porLink) return motivo;
    }
    return null;
  }

  // ── sessões dos apps ─────────────────────────────────────────────────────
  function limpa(mapa, max) {
    const t = relogio();
    for (const [k, v] of mapa) if (v.exp <= t) mapa.delete(k);
    while (mapa.size >= max) mapa.delete(mapa.keys().next().value);
  }

  function sessaoDoApp(req, host, id) {
    for (const par of String(req.headers.cookie || '').split(';')) {
      const i = par.indexOf('=');
      if (i < 0 || par.slice(0, i).trim() !== COOKIE) continue;
      const chave = sha256hex(par.slice(i + 1).trim());
      const s = sessoesApp.get(chave);
      if (!s || s.host !== host || s.id !== id) continue;
      if (s.exp > relogio() && auth.donoPorHash(s.pai)) return { chave, ...s };
      sessoesApp.delete(chave);
    }
    return null;
  }

  const SEM_CACHE = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN' };

  /** Recarrega a raiz a partir do próprio endereço: o pedido seguinte chega como "same-origin", redirecionamentos do app inclusos. */
  function reabreNaRaiz(res) {
    const html = '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/"><title>Abrindo</title><p><a href="/">Abrir o app</a></p>';
    res.writeHead(200, { ...SEM_CACHE, 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html) });
    return res.end(html);
  }

  // Quem chega aqui não provou nada: a página não diz o nome do app, a publicação nem mais do que o link exige.
  function pedeEntrada(req, res, host) {
    const { dominio } = ambiente();
    const destino = `https://${dominio}/apps-entrar?host=${encodeURIComponent(host)}`;
    const navegacao = req.method === 'GET' && /\btext\/html\b/.test(String(req.headers.accept || ''));
    if (!navegacao || !dominio) return H.erroJson(res, 401, 'Entre pelo DG Claw para abrir este app.', undefined, SEM_CACHE);
    const html = '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
      + `<meta http-equiv="refresh" content="0;url=${H.escapaHtml(destino)}"><title>Entrando</title></head>`
      + '<body style="font-family:system-ui,sans-serif;max-width:30rem;margin:12vh auto;padding:0 1rem"><p>Abrindo.</p>'
      + `<p><a href="${H.escapaHtml(destino)}" style="display:inline-block;padding:.6rem 0">Entrar pelo DG Claw</a></p></body></html>`;
    res.writeHead(401, { ...SEM_CACHE, 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html) });
    return res.end(html);
  }

  /** GET /apps-entrar, no endereço do painel, com o dono já conferido (sessão, escopo e cadeado). */
  function entrar(req, res, url, sessao) {
    if (!sessao || sessao.via || sessao.papel !== 'dono') return H.paginaErro(res, 403, 'Acesso não liberado', 'Só o dono do DG Claw abre os apps.', SEM_CACHE);
    if (estado().ilegivel) return H.paginaErro(res, 503, 'Apps suspensos', SUSPENSOS, SEM_CACHE);
    const app = [...publicados().values()].find((a) => a.host === url.searchParams.get('host'));
    if (!app) return H.paginaErro(res, 404, 'App não publicado', 'Este app não está mais publicado. Publique de novo pela aba Apps do agente.', SEM_CACHE);
    if (!aindaVale(app)) return H.paginaErro(res, 503, 'App suspenso', SEM_IDENTIDADE, SEM_CACHE);
    limpa(codigos, CODIGOS_MAX);
    const codigo = crypto.randomBytes(32).toString('base64url');
    codigos.set(codigo, { id: app.id, host: app.host, pai: auth.hashDaSessao(req), exp: relogio() + CODIGO_MS });
    res.writeHead(302, { ...SEM_CACHE, Location: `https://${app.host}${PREFIXO_HOST_APP}entrar?c=${codigo}` });
    return res.end();
  }

  function consomeCodigo(req, res, url, host, app) {
    const c = url.searchParams.get('c') || '';
    const dados = codigos.get(c);
    codigos.delete(c);
    if (req.method !== 'GET' || !dados || dados.host !== host || dados.id !== app.id || dados.exp <= relogio() || !auth.donoPorHash(dados.pai)) {
      return H.paginaErro(res, 401, 'Entrada vencida', 'Este link de entrada já foi usado ou venceu. Abra o app de novo pelo DG Claw.', SEM_CACHE);
    }
    limpa(sessoesApp, sessoesMax);
    const token = crypto.randomBytes(32).toString('base64url');
    sessoesApp.set(sha256hex(token), { id: app.id, host, pai: dados.pai, exp: relogio() + COOKIE_MS });
    // O endereço pode ter sido de outro app: aí o navegador apaga o que aquele guardou, sem o servidor lembrar de nada.
    const outra = String(req.headers.cookie || '').split(';').map((p) => p.trim())
      .some((p) => p.startsWith(`${COOKIE_MARCA}=`) && p !== `${COOKIE_MARCA}=${app.id}`);
    const atributos = 'HttpOnly; Secure; SameSite=Lax; Path=/';
    res.writeHead(302, {
      // Sempre a raiz: um endereço vizinho pode iniciar a entrada, e não escolhe o que será pedido ao app.
      ...SEM_CACHE, Location: '/',
      // Sem "cookies": ele apagaria os cookies do domínio inteiro, inclusive os do painel.
      ...(outra ? { 'Clear-Site-Data': '"storage", "cache"' } : {}),
      'Set-Cookie': [`${COOKIE}=${token}; ${atributos}; Max-Age=${COOKIE_MS / 1000}`, `${COOKIE_MARCA}=${app.id}; ${atributos}; Max-Age=${MARCA_SEG}`],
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
            resolve(j.apps.filter((a) => a && a.tipo === 'web' && typeof a.key === 'string')
              .map((a) => (RX_CHAVE.test(a.key) ? a : { ...a, key: limpaTexto(a.key, 130), suportado: false, motivo: CHAVE_INVALIDA })));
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
    // A limpeza é registrada antes do primeiro await: se a conexão cair durante a consulta, nada fica para trás.
    let preq;
    let relogioRevalida;
    res.on('close', () => { if (res.writableFinished) return; clearInterval(relogioRevalida); if (preq) preq.destroy(); });
    let lista;
    try { lista = await declaradosDoAgente(app.agente, true); } catch (e) { return H.paginaErro(res, e.status || 502, 'App fora do ar', e.message, SEM_CACHE); }
    if (res.destroyed) return undefined;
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
    for (const [k, v] of Object.entries(req.headers)) if (CABECALHO_DO_APP.has(k) && !conexao.has(k)) h[k] = v;
    const ck = cookiesDoApp(req.headers.cookie);
    if (ck) h.cookie = ck;
    // Sem tamanho declarado e com corpo, o Node precisa saber que vai em pedaços.
    if (req.headers['transfer-encoding']) h['transfer-encoding'] = 'chunked';
    Object.assign(h, {
      host, 'x-forwarded-host': host, 'x-forwarded-proto': 'https', 'x-forwarded-for': H.ipDoPedido(req, config.proxiesConfiaveis),
      'x-dgclaw-proxy': dest.segredo, 'x-dgclaw-app': app.key, 'x-dgclaw-app-porta': String(app.porta),
    });

    const vale = () => {
      const atual = publicados().get(host);
      return !estado().ilegivel && !!atual && aindaVale(atual) && atual.id === app.id && atual.porta === app.porta && sessoesApp.has(sessao.chave) && !!auth.donoPorHash(sessao.pai) && sessao.exp > relogio();
    };
    // A sessão pode ter sido encerrada enquanto o painel respondia a lista.
    if (!vale()) return pedeEntrada(req, res, host);

    // Resposta já entregue não solta o socket: ele é derrubado também, para o envio que continua.
    const derruba = () => { if (preq) preq.destroy(); res.destroy(); req.socket.destroy(); };
    relogioRevalida = setInterval(() => {
      // Vale enquanto houver tráfego em qualquer direção: o app pode responder antes de o envio terminar.
      if (req.socket.destroyed || (res.writableFinished && (preq.writableFinished || preq.destroyed))) return clearInterval(relogioRevalida);
      if (!vale()) { log('aviso', `Apps: fechei uma conexão de ${host}, a sessão ou a publicação deixou de valer.`); derruba(); }
      return undefined;
    }, revalidaMs);
    if (relogioRevalida.unref) relogioRevalida.unref();

    preq = http.request({ host: '127.0.0.1', port: dest.agente.porta_painel, method: req.method, path: PREFIXO_APP + req.url, headers: h }, (pres) => {
      if (pres.headers['x-dgclaw-app-relay'] !== '1') {
        pres.destroy();
        return H.paginaErro(res, 502, 'Atualize o agente', DESATUALIZADO, SEM_CACHE);
      }
      // A sessão pode ter acabado entre duas revalidações: nada começa a ser entregue depois disso.
      if (!vale()) { pres.destroy(); return derruba(); }
      const doApp = new Set(String(pres.headers.connection || '').toLowerCase().split(',').map((s) => s.trim()));
      const saida = {};
      for (const [k, v] of Object.entries(pres.headers)) {
        if (HOP.has(k) || doApp.has(k) || ['x-dgclaw-app-relay', 'clear-site-data', 'strict-transport-security', 'service-worker-allowed', 'set-cookie'].includes(k) || CACHE_DO_APP_FORA.includes(k) || ORDEM_AO_PROXY.test(k)) continue;
        saida[k] = v;
      }
      const cookies = (pres.headers['set-cookie'] || []).filter(setCookiePermitido);
      if (cookies.length) saida['set-cookie'] = cookies;
      // A resposta é de um pedido autenticado: nenhum cache no caminho pode guardá-la, diga o app o que disser.
      saida['cache-control'] = 'private, no-store';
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
    // Com Content-Length, só o byte que completa o tamanho espera a sessão ser conferida no fim. Em pedaços, tudo passa
    // na hora e a conferência vem antes de encerrar o corpo.
    let visto = 0;
    let retido;
    const fim = new Transform({
      transform(c, _, pronto) {
        visto += c.length;
        if (!(visto >= declarado)) return pronto(null, c);
        retido = c.subarray(-1);
        return pronto(null, c.subarray(0, -1));
      },
      flush(pronto) {
        // Sessão revogada durante um envio longo: o app não recebe o fim do corpo.
        if (!vale()) { derruba(); return pronto(); }
        return pronto(null, retido);
      },
    });
    req.on('data', (c) => {
      total += c.length;
      if (total <= envioMax || estourou) return;
      estourou = true;
      req.unpipe(fim);
      fim.unpipe(preq);
      preq.destroy();
      // Com a resposta ja encerrada o res.destroy() nao solta o socket: o derruba() encerra o envio de vez.
      if (!res.headersSent) grande(); else derruba();
      req.resume();
    });
    req.on('error', derruba);
    // Os cabeçalhos seguem já: o app pode responder antes de o dono mandar o primeiro byte.
    if (req.headers['content-length'] || req.headers['transfer-encoding']) preq.flushHeaders();
    req.pipe(fim).pipe(preq);
    return undefined;
  }

  const SUSPENSOS = 'A lista de apps está ilegível no servidor. Os apps voltam quando ela for consertada.';
  const suspensao = () => `${SUSPENSOS} Causa: ${estado().motivo}.`;

  /** O endereço pedido: o Host, ou o X-Forwarded-Host de um proxy confiável. Nomes diferentes nele: null. */
  function hostDoApp(req) {
    const encaminhados = String(req.headers['x-forwarded-host'] || '').split(',').map(normalizaHost).filter(Boolean);
    if (H.vemDeProxyConfiavel(req, config.proxiesConfiaveis) && new Set(encaminhados).size > 1) return null;
    return normalizaHost(H.hostDoPedido(req, config.proxiesConfiaveis));
  }

  /** Todo pedido que chega ao socket dos apps. Nenhuma rota do painel existe nela. */
  async function atender(req, res) {
    const host = hostDoApp(req);
    if (host === null) return H.erroJson(res, 421, 'Pedido recusado: os cabeçalhos apontam para endereços diferentes.', undefined, SEM_CACHE);
    const app = publicados().get(host);
    if (!app) return H.paginaErro(res, 404, 'Sem app aqui', 'Este endereço não tem app publicado.', SEM_CACHE);
    if (estado().ilegivel) return H.paginaErro(res, 503, 'Apps suspensos', SUSPENSOS, SEM_CACHE);
    if (!aindaVale(app)) return H.paginaErro(res, 503, 'App suspenso', SEM_IDENTIDADE, SEM_CACHE);
    if (req.headers['service-worker']) return H.erroJson(res, 403, 'Service worker não é aceito nos apps do DG Claw.', undefined, SEM_CACHE);
    let url;
    if (!String(req.url).startsWith('/')) return H.erroJson(res, 400, 'Endereço inválido.', undefined, SEM_CACHE);
    try { url = new URL(`http://local${req.url}`); } catch (_) { return H.erroJson(res, 400, 'Endereço inválido.', undefined, SEM_CACHE); }
    if (req.url.startsWith(PREFIXO_HOST_APP)) {
      if (url.pathname === `${PREFIXO_HOST_APP}entrar`) return consomeCodigo(req, res, url, host, app);
      return H.erroJson(res, 404, 'Endereço reservado ao DG Claw.', undefined, SEM_CACHE);
    }
    const sessao = sessaoDoApp(req, host, app.id);
    if (!sessao) return pedeEntrada(req, res, host);
    const leitura = req.method === 'GET' || req.method === 'HEAD';
    if (!leitura && req.headers.origin !== `https://${host}`) return H.erroJson(res, 403, 'Pedido recusado: a origem não é a deste app.', undefined, SEM_CACHE);
    const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    // Sem Sec-Fetch-Site (navegador antigo), a origem vem do Origin e do Referer, quando algum veio.
    const deFora = site ? site !== 'same-origin' && site !== 'none'
      : [req.headers.origin, req.headers.referer].some((v) => v !== undefined && origemDe(v) !== `https://${host}`);
    if (leitura && deFora) {
      const modo = String(req.headers['sec-fetch-mode'] || '').toLowerCase();
      const navegacao = modo === 'navigate' || (!site && !modo && String(req.headers.accept || '').includes('text/html'));
      if (!navegacao) return H.erroJson(res, 403, 'Pedido recusado: ele veio de outro endereço.', undefined, SEM_CACHE);
      // Vindo de fora, nem o caminho nem a query chegam ao app.
      return reabreNaRaiz(res);
    }
    // Só aqui, com o dono conferido, o envio ganha o prazo longo (lib/prazo-envio.js).
    if (req.dgPrazoLongo) req.dgPrazoLongo();
    return repassar(req, res, host, app, sessao);
  }

  // ── API do dono ──────────────────────────────────────────────────────────
  function situacoes() {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(config.dataDir, ARQUIVO_SITUACAO), 'utf8'));
      return { hosts: j.hosts || {}, erro: typeof j.erro === 'string' ? j.erro : '' };
    } catch (_) { return { hosts: {}, erro: '' }; }
  }

  function instrucoes(host, amb) {
    if (amb.proxyExistente) {
      return `No seu proxy, crie um site para ${host} que repasse tudo para o socket unix:${config.socketApps} (o dos apps, não a porta do painel), mantendo o cabeçalho Host, `
        + 'com X-Forwarded-Proto https e HTTPS ligado. Proxy em Docker precisa montar a pasta desse socket. Depois de publicar, o trecho pronto para nginx aparece aqui.';
    }
    if (amb.tunel) return `No seu túnel, crie o nome público ${host} apontando para https://127.0.0.1:443, com Origin Server Name ${host} e No TLS Verify.`;
    if (/(^|\.)(sslip\.io|nip\.io|hstgr\.cloud)$/.test(host)) return 'Nada a fazer: o endereço já aponta para o servidor.';
    return `No DNS do seu domínio, crie um registro tipo A para ${host} com o mesmo IP do painel.`;
  }

  function publico(app, amb, situacao) {
    const vale = aindaVale(app);
    let s = situacao.hosts[app.host] || (situacao.erro ? { estado: 'erro', mensagem: situacao.erro } : null);
    if (estado().ilegivel) s = { estado: 'erro', mensagem: suspensao() };
    else if (!vale) s = { estado: 'suspensa', mensagem: guardada(app) ? SEM_IDENTIDADE : ORFA };
    return {
      id: app.id, agente: app.agente, key: app.key, porta: app.porta, host: app.host, url: `https://${app.host}/`, nome: app.nome, icone: app.icone, fixar: app.fixar,
      vale, situacao: s ? { estado: String(s.estado), mensagem: String(s.mensagem || '') } : { estado: 'aguardando', mensagem: 'O servidor ainda está configurando o endereço.' },
      instrucoes: instrucoes(app.host, amb),
    };
  }

  /** Botões fixos do menu de um agente. */
  function fixos(slug) {
    return [...publicados().values()].filter((a) => a.agente === slug && a.fixar && aindaVale(a)).map((a) => ({ id: a.id, nome: a.nome, url: `https://${a.host}/` }));
  }

  /** Endereço sem DNS, com erro ou sem situação: um pedido faz o servidor conferir de novo (dgclaw-apps.path). */
  function reconferir(situacao) {
    const pendente = situacao.erro || Object.values(situacao.hosts).some((s) => s && (s.estado === 'aguardando_dns' || s.estado === 'erro'))
      || estado().apps.some((a) => aindaVale(a) && !situacao.hosts[a.host]);
    if (!pendente) return;
    let mtime = 0;
    // Sem o arquivo, a primeira sincronização nem chegou a gravar: vale só o intervalo desde o último pedido.
    try { mtime = fs.statSync(path.join(config.dataDir, ARQUIVO_SITUACAO)).mtimeMs; } catch (e) { if (e.code !== 'ENOENT') return; }
    if (Date.now() - Math.max(mtime, pedidoSync) < 60000) return;
    pedidoSync = Date.now();
    try { fs.writeFileSync(path.join(config.dataDir, ARQUIVO_PEDIDO), `${new Date(pedidoSync).toISOString()}\n`, { mode: 0o600 }); }
    catch (e) { log('aviso', `Apps: não pedi a nova conferência dos endereços (${e.message}). Rode: sudo dgclaw app sincronizar.`); }
  }

  const falha = (status, motivo) => Object.assign(new Error(motivo), { status });
  const SESSAO_ENCERRADA = 'A sua sessão foi encerrada enquanto o pedido estava em andamento. Nada foi feito. Entre de novo.';

  /** Chamada já dentro da trava: a espera pelo painel do agente e pela trava pode ter atravessado um logout ou o cadeado. */
  function confereDono(req, pai) {
    // A sessão é a do começo do pedido: com dois cookies de dono, o outro não assume no lugar dela.
    if (auth.hashDaSessao(req) !== pai) throw falha(401, SESSAO_ENCERRADA);
    const v = typeof req.dgRevalidar === 'function' ? req.dgRevalidar() : true;
    if (v && v !== true) throw falha(v.status, v.mensagem);
    if (v === false || !auth.donoPorHash(pai)) throw falha(401, SESSAO_ENCERRADA);
  }

  async function publicar(req, corpo, pai) {
    const slug = String(corpo.agente || '');
    const chave = String(corpo.key || '');
    const host = String(corpo.host || '').trim().toLowerCase();
    const porta = corpo.porta;
    const amb = ambiente();
    if (!amb.dominio) throw falha(409, 'O painel ainda não tem um domínio com HTTPS. Configure um (sudo dgclaw dominio trocar <nome>) antes de publicar apps.');
    const agente = RX_SLUG.test(slug) ? registro.obter(slug) : null;
    if (!agente) throw falha(404, 'Não existe esse agente.');
    if (agente.tipo === 'admin') throw falha(403, 'O Admin roda no próprio servidor e não publica apps.');
    if (!RX_CHAVE.test(chave)) throw falha(400, `Nome de app inválido: ${CHAVE_INVALIDA}`);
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
      confereDono(req, pai);
      const agora_ = registro.obter(slug);
      if (!agora_ || instanciaDe(agora_) !== instancia) throw falha(409, 'O agente foi removido ou recriado enquanto a publicação estava em andamento. Atualize a tela e confira.');
      const outro = e.apps.find((a) => a.host === host && !(a.agente === slug && a.key === chave) && guardada(a));
      if (outro) throw falha(409, `O endereço ${host} já é do app "${outro.nome}".`);
      // Sai o que este app substitui e toda publicação órfã; identidade ilegível não torna ninguém órfão (ver guardada).
      e.apps = e.apps.filter((a) => guardada(a) && a.host !== host && !(a.agente === slug && a.key === chave));
      const app = { id: crypto.randomBytes(6).toString('hex'), agente: slug, instancia, key: chave, porta, nome: limpaTexto(d.nome, 60) || chave, icone: limpaTexto(d.icone, 8), fixar: d.fixar === true, host, aprovado_em: new Date(relogio()).toISOString() };
      e.apps.push(app);
      return app;
    });
  }

  function despublicar(req, id, pai) {
    return mutar((e) => {
      confereDono(req, pai);
      const app = e.apps.find((a) => a.id === id);
      if (!app) return null;
      e.apps = e.apps.filter((a) => a !== app);
      return app;
    });
  }

  /** /api/apps-web[/<id>]: só o dono, pela tela (o server.js confere a Origin de toda escrita). */
  async function api(req, res, url, sessao) {
    const p = url.pathname;
    if (!sessao || sessao.via || sessao.papel !== 'dono') return H.erroJson(res, 403, 'Só o dono do DG Claw, pela tela, publica apps.');
    const pai = auth.hashDaSessao(req);
    try {
      if (p === '/api/apps-web' && req.method === 'GET') {
        const amb = ambiente();
        const situacao = situacoes();
        const suspensos = !!estado().ilegivel;
        if (!suspensos) reconferir(situacao);
        const slug = url.searchParams.get('agente');
        const publicados = estado().apps.filter((a) => !slug || a.agente === slug).map((a) => publico(a, amb, situacao));
        const corpo = { ok: true, painel_dominio: amb.dominio || null, publicados };
        const avisos = [suspensos ? suspensao() : '', situacao.erro].filter(Boolean).join(' ');
        if (avisos) corpo.aviso = avisos;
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
          } catch (e) { corpo.declarados = []; corpo.aviso = corpo.aviso ? `${corpo.aviso} ${e.message}` : e.message; }
        }
        return H.enviaJson(res, 200, corpo);
      }
      if (p === '/api/apps-web' && req.method === 'POST') {
        const corpo = await H.lerJson(req, 4 * 1024);
        const app = await publicar(req, corpo, pai);
        log('info', `Apps: ${sessao.usuario} publicou o app ${app.key} do agente ${app.agente} (porta ${app.porta}) em ${app.host}.`);
        return H.enviaJson(res, 201, { ok: true, app: publico(app, ambiente(), situacoes()) });
      }
      const um = /^\/api\/apps-web\/([0-9a-f]{12})$/.exec(p);
      if (um && req.method === 'DELETE') {
        const app = await despublicar(req, um[1], pai);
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

  return { atender, ehHostDeApp, recusaNoPainel, entrar, api, fixos, PRAZO_PEDIDO_APP_MS };
}

module.exports = { criarAppsWeb, enderecoSugerido, cookiesDoApp, setCookiePermitido, portaValida, normalizaHost, COOKIE, COOKIE_MARCA, PREFIXO_APP };

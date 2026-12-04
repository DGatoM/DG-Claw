'use strict';
// Proxy /p/<slug>/* para o painel do agente em 127.0.0.1:<porta_painel>.
// Só chega aqui quem tem sessão (o server.js confere antes). Acrescenta os cabeçalhos de
// confiança X-DGClaw-Proxy (segredo) e X-DGClaw-Usuario, e apaga os que vieram do navegador.
// O segredo nunca vai para log nem para resposta.
//
// Pedido que chega por /pv/<token>/... (o painel isolado, numa origem opaca; ver painel-token.js) traz `req.dgPv`
// ({ base: '/pv/<token>' }): o Web já trocou o caminho por /p/<slug>/..., e aqui o painel recebe a base nova no
// cabeçalho X-DGClaw-Base, NENHUM cookie, e a resposta sai com a CSP sandbox e o CORS sem credencial.

const fs = require('node:fs');
const http = require('node:http');
const { erroJson, paginaErro, ipDoPedido, esquemaDoPedido, hostDoPedido, lerCorpo } = require('./http');
const { NOME_COOKIE } = require('./auth');

const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'proxy-connection']);
// Os dois últimos são credenciais do navegador para o WEB (segredo de API do painel e bilhete de confirmação): nunca chegam ao container.
const PROIBIDOS_DO_NAVEGADOR = new Set(['x-dgclaw-proxy', 'x-dgclaw-usuario', 'x-dgclaw-papel', 'x-dgclaw-colaborador', 'x-dgclaw-base', 'x-dgclaw-painel', 'x-dgclaw-confirmacao']);

// Cabeçalhos da resposta do painel que passam ao navegador (lista de permissão: o que não está aqui é descartado, porque o
// painel pode estar comprometido e cabeçalho de controle como Clear-Site-Data, X-Accel-Redirect, Refresh ou Link é ordem para o
// navegador ou para o nginx). Os de controle são gerados pelo Web. O Location passa só se for caminho relativo da mesma base.
const RESPOSTA_PERMITIDA = new Set(['content-type', 'content-length', 'content-encoding', 'content-disposition', 'content-range', 'content-language', 'accept-ranges', 'etag', 'last-modified', 'vary']);
const RESPOSTA_SO_EM_P = new Set(['cache-control', 'expires', 'pragma']);
// O 101 de um WebSocket só leva estes (o Sec-WebSocket-Accept, o Upgrade e o Connection bastam para o navegador).
// No painel isolado (/pv/) o pedido ao painel leva só estes cabeçalhos do navegador (lista de permissão): o painel pode estar
// comprometido, e qualquer outro (Cf-Access-Jwt-Assertion, Authorization, Cookie) é credencial do dono para outro serviço.
const PV_PERMITIDO = /^(?:accept|accept-language|accept-encoding|content-type|content-length|range|if-none-match|if-modified-since|cache-control|user-agent|sec-websocket-[a-z-]+)$/;
const UPGRADE_PERMITIDO = /^(?:upgrade|connection|sec-websocket-[a-z-]+)$/;

/**
 * O Location do painel serve? Só caminho relativo dentro da mesma base: sem esquema, sem "//", sem barra invertida,
 * sem caractere de controle. Com barra inicial precisa começar por `base` (/pv/<token> ou /p/<agente>).
 */
function locationValido(valor, base) {
  const v = Array.isArray(valor) ? valor[0] : valor;
  if (typeof v !== 'string' || !v || v.length > 2000) return false;
  if (/[\x00-\x1f\x7f\\]/.test(v) || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(v) || v.startsWith('//')) return false;
  if (/(?:^|\/)(?:\.|%2e){2}(?:\/|$|\?|#)/i.test(v)) return false;
  if (v.startsWith('/')) return v === base || v.startsWith(`${base}/`) || v.startsWith(`${base}?`) || v.startsWith(`${base}#`);
  return true;
}

/**
 * Filtra os cabeçalhos da resposta do painel. `ctx`: { pv: bool (resposta de /pv/), base: prefixo da mesma base }.
 * Devolve { h, csps, descartados } (descartados: nomes, para um aviso de log sem valor).
 */
function filtraCabecalhosDaResposta(cab, ctx) {
  const h = {}; const csps = []; const descartados = [];
  for (const [k, v] of Object.entries(cab)) {
    const nome = k.toLowerCase();
    if (nome === 'content-security-policy') { csps.push(...[].concat(v)); continue; }
    if (nome === 'location') {
      if (locationValido(v, ctx.base)) h.Location = Array.isArray(v) ? v[0] : v; else descartados.push(nome);
      continue;
    }
    if (RESPOSTA_PERMITIDA.has(nome) || (!ctx.pv && RESPOSTA_SO_EM_P.has(nome))) { h[k] = v; continue; }
    // Só os que mandam o navegador ou o nginx fazer algo entram no aviso; o resto (date, x-powered-by...) cai em silêncio.
    if (/^(?:clear-site-data|x-accel-.*|refresh|link|x-sendfile)$/.test(nome)) descartados.push(nome);
  }
  return { h, csps, descartados };
}

// Resposta de /pv/: documento em sandbox sem allow-same-origin (origem opaca, sem cookie, sem storage) e que só o próprio
// Web enquadra. A credencial é o token no caminho, por isso o CORS é aberto e sem Allow-Credentials.
// Sem frame-ancestors: o noVNC da aba Tela é um iframe dentro do painel, e o ancestral do painel tem origem opaca, que nunca casa com 'self'.
// Quem enquadra um /pv/ precisa do token, que é segredo e só a moldura tem.
const CSP_PV = 'sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads';
// Resposta de /p/ (origem do Web) repassada do painel: nenhum script roda se alguém abrir isso como documento.
const CSP_P = "sandbox; default-src 'none'";
const CABECALHOS_PV = {
  // O endereço leva o token: nada de /pv/ fica em cache, nem o que o painel manda como imutável.
  'Cache-Control': 'no-store',
  'Content-Security-Policy': CSP_PV,
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Access-Control-Allow-Origin': '*',
};
const CORS_PREFLIGHT_PV = {
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, X-Requested-With, If-None-Match, Range, X-DGClaw-Painel, X-DGClaw-Confirmacao',
  'Access-Control-Max-Age': '600',
};
const INTERVALO_REVALIDA_MS = 30 * 1000;

/** Tira o cookie de sessão do Web do que vai para o painel (ele não precisa do nosso token). */
function limpaCookie(c) {
  if (!c) return null;
  const resto = String(c).split(';').map((p) => p.trim()).filter((p) => p && !p.startsWith(`${NOME_COOKIE}=`) && !p.startsWith('dgclaw_papel='));
  return resto.length ? resto.join('; ') : null;
}

/** Valor de cabeçalho seguro: só ASCII imprimível; o resto vira percent-encoding. */
function valorSeguro(v) {
  const s = String(v == null ? '' : v);
  return /^[\x20-\x7e]*$/.test(s) ? s : encodeURIComponent(s);
}

function criarProxy({ config, registro, log, cofreRotas }) {
  const cacheSegredo = new Map(); // caminho -> { mtimeMs, valor }
  const socketsAbertos = new Set(); // conexões WebSocket, para fechar junto com o servidor
  const deColaborador = new Set(); // { colaborador_id (ausente no dono), valeAinda() (opcional), sessaoHash, socket, psocket }

  const fechaPar = (r) => { r.socket.destroy(); r.psocket.destroy(); deColaborador.delete(r); };
  /** Revogação, convite novo ou troca de senha: fecha os dois lados dos WebSockets daquele colaborador. */
  function fecharDoColaborador(id) { for (const r of [...deColaborador]) if (r.colaborador_id === id) fechaPar(r); }
  /** Fecha os WebSockets cuja sessão deixou de valer (expirou, foi apagada, o acesso mudou) ou que travou pelo cadeado (Face ID). */
  /** Fecha os WebSockets de uma sessão que foi encerrada por fora (Face ID removido, por exemplo). `hash` vem de auth.hashDaSessao. */
  function fecharDaSessao(hash) { let n = 0; for (const r of [...deColaborador]) if (hash && r.sessaoHash === hash) { fechaPar(r); n++; } return n; }
  function revalidar() {
    for (const r of [...deColaborador]) {
      if (typeof r.valeAinda !== 'function') continue;
      let vale = false;
      try { vale = !!r.valeAinda(); } catch (e) { log('erro', `Proxy: não consegui revalidar a sessão de um WebSocket (${e.message}); fechei a conexão.`); }
      if (!vale) { log('aviso', 'Proxy: fechei um WebSocket cuja sessão deixou de valer ou travou pelo cadeado (Face ID), ou cujo prazo de acesso ao painel venceu.'); fechaPar(r); }
    }
  }
  const relogio = setInterval(revalidar, INTERVALO_REVALIDA_MS);
  if (relogio.unref) relogio.unref();

  function lerSegredo(agente) {
    const arq = agente.proxy_segredo_arquivo;
    if (!arq) return { erro: `O agente ${agente.nome} não tem proxy_segredo_arquivo no registro; sem o segredo o painel não confia no Web. Rode o instalador para configurar o painel.` };
    try {
      const st = fs.statSync(arq);
      const c = cacheSegredo.get(arq);
      if (c && c.mtimeMs === st.mtimeMs) return { segredo: c.valor };
      const valor = fs.readFileSync(arq, 'utf8').trim();
      if (!valor) return { erro: `O arquivo do segredo do painel de ${agente.nome} (${arq}) está vazio.` };
      cacheSegredo.set(arq, { mtimeMs: st.mtimeMs, valor });
      return { segredo: valor };
    } catch (e) {
      return { erro: `Não consegui ler o segredo do painel de ${agente.nome} (${arq}): ${e.code || e.name}. Confira se o arquivo existe e se este serviço roda como root.` };
    }
  }

  /** Resolve o destino. Devolve { agente, segredo } ou { status, motivo }. */
  function destino(slug) {
    const est = registro.estado();
    if (!est.ok) return { status: 503, motivo: est.erro };
    const agente = est.agentes.find((a) => a.slug === slug);
    if (!agente) return { status: 404, motivo: `Não existe agente com o nome "${slug}".` };
    if (!agente.porta_painel) return { status: 404, motivo: `${agente.nome} não tem painel (porta_painel vazia no registro). A conversa fica em /a/${agente.slug}.` };
    const s = lerSegredo(agente);
    if (s.erro) { log('erro', s.erro); return { status: 500, motivo: s.erro }; }
    return { agente, segredo: s.segredo };
  }

  function cabecalhosParaPainel(req, usuario, segredo, agente, quem) {
    const h = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const nome = k.toLowerCase();
      if (HOP.has(nome) || PROIBIDOS_DO_NAVEGADOR.has(nome) || nome === 'cookie') continue;
      if (req.dgPv && !PV_PERMITIDO.test(nome)) continue;
      h[nome] = v;
    }
    // Painel isolado: sem credencial ambiente. Nem o cookie do painel passa (o token no caminho é quem autentica).
    const ck = req.dgPv ? null : limpaCookie(req.headers.cookie);
    if (ck) h.cookie = ck;
    if (req.dgPv) h['x-dgclaw-base'] = req.dgPv.base;
    h['x-forwarded-for'] = ipDoPedido(req, config.proxiesConfiaveis);
    h['x-forwarded-proto'] = esquemaDoPedido(req, config.proxiesConfiaveis);
    h['x-forwarded-host'] = hostDoPedido(req, config.proxiesConfiaveis);
    h['x-dgclaw-proxy'] = segredo;
    h['x-dgclaw-usuario'] = valorSeguro(usuario);
    // Quem é, para o painel decidir no futuro. O navegador nunca consegue mandar estes: são apagados acima.
    h['x-dgclaw-papel'] = quem && quem.colaborador_id ? 'colaborador' : 'dono';
    if (quem && quem.colaborador_id) h['x-dgclaw-colaborador'] = valorSeguro(quem.colaborador_id);
    return h;
  }

  /**
   * Agente da v1 (com cofre_arquivo): as rotas do cofre e a troca de modelo com chave são
   * respondidas pelo Web (./cofre-rotas) e nunca chegam ao painel. Se o Web leu o corpo para
   * decidir e a rota é do painel, o corpo lido segue como Buffer.
   */
  function responder(req, res, slug, usuario, quem, corpoPreLido) {
    const agente = cofreRotas ? registro.obter(slug) : null;
    if (agente && !agente.cofre_arquivo && cofreRotas.casaLegado(req, slug)) {
      legadoComAviso(req, res, slug, usuario, agente, quem);
      return undefined;
    }
    const qual = agente && agente.cofre_arquivo ? cofreRotas.casa(req, slug) : null;
    if (!qual && corpoPreLido) {
      // O Web já leu e revalidou o corpo (painel isolado): encaminhar confere a sessão mais uma vez antes de abrir a conexão.
      encaminhar(req, res, slug, usuario, corpoPreLido.length ? corpoPreLido : null, undefined, quem, false, true);
      return undefined;
    }
    if (!qual) {
      const escrita = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
      if (!(escrita && ((quem && (quem.colaborador_id || quem.lerCorpoAntes)) || req.dgPv))) return encaminhar(req, res, slug, usuario, null, undefined, quem);
      // Colaborador, dono (por cookie, com ou sem Face ID) ou painel isolado: o painel age quando o corpo termina. Lê tudo aqui, confere a sessão e o cadeado
      // (req.dgRevalidar, em lerCorpo) e só então abre a conexão com o painel.
      const limite = config.maxUploadBytes + 64 * 1024;
      lerCorpo(req, limite).then((buf) => {
        encaminhar(req, res, slug, usuario, buf.length ? buf : null, undefined, quem, true);
      }).catch((e) => {
        if (e && e.status === 413) return erroJson(res, 413, `O envio passou do limite de ${Math.round(config.maxUploadBytes / 1048576)} MB. Mande um arquivo menor.`);
        if (e && e.status === 401 && quem && quem.colaborador_id) return recusaSessaoVelha(res, slug, quem);
        if (e && (e.status === 423 || e.status === 401)) return erroJson(res, e.status, e.message);
        log('erro', `Proxy /p/${slug}: não consegui ler o corpo do pedido (${(e && (e.code || e.message)) || 'erro'}).`);
        return erroJson(res, 400, 'Não consegui ler o corpo do pedido. Tente de novo.');
      });
      return undefined;
    }
    cofreRotas.tratar(req, res, agente, usuario, qual).then((repasse) => {
      if (repasse && repasse.corpo) encaminhar(req, res, slug, usuario, repasse.corpo, undefined, quem);
    }).catch((e) => {
      log('erro', `Proxy /p/${slug}: o tratamento do cofre quebrou (${e && e.message}).`);
      if (!res.headersSent) erroJson(res, 500, 'Não consegui atender o pedido do cofre. Veja o registro do DG Claw Web.');
      else res.destroy();
    });
    return undefined;
  }

  /**
   * Agente legado guardando chave: o painel dele grava e ignora `avisar`. Lê o corpo (até 64 KB), repassa
   * igual ao painel e, com a resposta dele em mãos, deixa o cofre-rotas montar o aviso. O corpo nunca vai a log.
   */
  function legadoComAviso(req, res, slug, usuario, agente, quem) {
    lerCorpo(req, 64 * 1024).then((buf) => {
      encaminhar(req, res, slug, usuario, buf, (status, resposta) => cofreRotas.avisarLegado(agente, buf, status, resposta), quem);
    }).catch((e) => {
      if (e && e.status === 401) return recusaSessaoVelha(res, slug, quem);
      if (e && e.status === 413) return erroJson(res, 413, 'O pedido passou de 64 KB, que é muito mais do que uma chave precisa. Mande só o nome e o valor da chave.');
      log('erro', `Proxy /p/${slug}: não consegui ler o corpo do pedido do cofre (${(e && (e.code || e.message)) || 'erro'}).`);
      return erroJson(res, 400, 'Não consegui ler o corpo do pedido. Tente de novo.');
    });
  }

  function recusaSessaoVelha(res, slug, quem) {
    if (!quem.colaborador_id) {
      log('aviso', `Proxy /p/${slug}: pedido do painel isolado recusado, o acesso deixou de valer enquanto o corpo chegava. Nada foi ao painel.`);
      return erroJson(res, 401, 'O acesso do painel mudou enquanto o envio estava em andamento. Nada foi feito. Recarregue a página.');
    }
    log('aviso', `Proxy /p/${slug}: pedido do colaborador ${quem.colaborador_id} recusado, a sessão deixou de valer enquanto o corpo chegava. Nada foi ao painel.`);
    return erroJson(res, 401, 'Seu acesso mudou enquanto o envio estava em andamento (foi revogado ou o convite foi reenviado). Nada foi feito. Entre de novo com o convite mais recente.');
  }

  function encaminhar(req, res, slug, usuario, corpoLido, aoTerminar, quem, corpoJaConferido, corpoConsumido) {
    // Corpo lido por outro caminho (cofre, legado): a sessão é conferida de novo antes de abrir a conexão.
    if (!corpoJaConferido && (corpoLido || corpoConsumido) && quem && (quem.colaborador_id || req.dgPv) && typeof quem.valeAinda === 'function' && !quem.valeAinda()) return recusaSessaoVelha(res, slug, quem);
    const d = destino(slug);
    if (d.status) {
      if (/\btext\/html\b/.test(String(req.headers.accept || ''))) paginaErro(res, d.status, 'Painel indisponível', d.motivo);
      else erroJson(res, d.status, d.motivo);
      return;
    }
    const { agente, segredo } = d;
    const opcoes = {
      host: '127.0.0.1', port: agente.porta_painel, method: req.method, path: req.url,
      headers: cabecalhosParaPainel(req, usuario, segredo, agente, quem),
    };
    if (corpoLido) opcoes.headers['content-length'] = String(corpoLido.length);
    const preq = http.request(opcoes, (pres) => {
      // O painel do agente pode estar comprometido: só passa a lista de permissão (RESPOSTA_PERMITIDA). Set-Cookie, CORS e
      // qualquer cabeçalho de controle do painel nunca chegam ao navegador; o CORS e os de segurança são nossos.
      // A CSP do painel, se houver, fica; a nossa entra como segundo cabeçalho e nunca é trocada.
      const { h, csps, descartados } = filtraCabecalhosDaResposta(pres.headers, { pv: !!req.dgPv, base: req.dgPv ? req.dgPv.base : `/p/${slug}` });
      if (descartados.length) log('aviso', `Proxy /p/${slug}: o painel mandou cabeçalhos que o Web não repassa ao navegador (${[...new Set(descartados)].slice(0, 8).join(', ')}); descartei. Um painel de agente não deveria pedir isso.`);
      csps.push(req.dgPv ? CSP_PV : CSP_P);
      h['Content-Security-Policy'] = csps;
      if (req.dgPv) Object.assign(h, CABECALHOS_PV, { 'Content-Security-Policy': csps });
      else { h['X-Content-Type-Options'] = 'nosniff'; h['Referrer-Policy'] = 'same-origin'; }
      res.writeHead(pres.statusCode, pres.statusMessage, h);
      pres.pipe(res);
      pres.on('error', () => res.destroy());
      if (aoTerminar) {
        const pedacos = []; let tam = 0;
        pres.on('data', (c) => { if (tam < 64 * 1024) { pedacos.push(c); tam += c.length; } });
        pres.on('end', () => {
          try { aoTerminar(pres.statusCode, Buffer.concat(pedacos)); } catch (e) { log('erro', `Proxy /p/${slug}: o aviso da chave quebrou (${e && e.message}).`); }
        });
      }
    });
    preq.on('error', (e) => {
      const motivo = `O painel de ${agente.nome} (porta ${agente.porta_painel}) não está respondendo (${e.code || e.message}). Confira se o serviço do painel está ligado.`;
      log('erro', `Proxy /p/${slug}: ${motivo}`);
      if (res.headersSent) { res.destroy(); return; }
      if (/\btext\/html\b/.test(String(req.headers.accept || ''))) paginaErro(res, 502, 'Painel fora do ar', motivo);
      else erroJson(res, 502, motivo);
    });
    res.on('close', () => { if (!res.writableEnded) preq.destroy(); });
    if (corpoLido) preq.end(corpoLido);
    else if (corpoConsumido || req.readableEnded || req.complete && !req.readable) preq.end();
    else req.pipe(preq);
  }

  /** WebSocket/Upgrade: abre a mesma conexão no painel e liga os dois lados. */
  function upgrade(req, socket, head, slug, usuario, quem) {
    const d = destino(slug);
    if (d.status) {
      socket.write(`HTTP/1.1 ${d.status} Erro\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${d.motivo}`);
      socket.destroy();
      return;
    }
    const { agente, segredo } = d;
    const h = cabecalhosParaPainel(req, usuario, segredo, agente, quem);
    h.connection = 'Upgrade';
    h.upgrade = req.headers.upgrade;
    const preq = http.request({ host: '127.0.0.1', port: agente.porta_painel, method: req.method, path: req.url, headers: h });
    preq.on('upgrade', (pres, psocket, phead) => {
      // A sessão pode ter sido encerrada ou travada enquanto o painel respondia: confere ANTES de qualquer byte chegar ao navegador.
      if (quem && typeof quem.valeAinda === 'function') {
        let vale = false;
        try { vale = !!quem.valeAinda(); } catch (e) { log('erro', `Proxy /p/${slug}: não consegui revalidar a sessão antes de abrir o WebSocket (${e.message}); recusei.`); }
        if (!vale) {
          log('aviso', `Proxy /p/${slug}: a sessão deixou de valer (ou travou) enquanto o painel abria o WebSocket; fechei sem entregar nada ao navegador.`);
          socket.destroy(); psocket.destroy();
          return;
        }
      }
      // O 101 leva só upgrade, connection e sec-websocket-*: o painel não manda nada mais ao navegador nesta resposta.
      let cab = 'HTTP/1.1 101 Switching Protocols\r\n';
      for (let i = 0; i < pres.rawHeaders.length; i += 2) {
        if (UPGRADE_PERMITIDO.test(pres.rawHeaders[i].toLowerCase())) cab += `${String(pres.rawHeaders[i]).replace(/[\r\n]/g, ' ')}: ${String(pres.rawHeaders[i + 1]).replace(/[\r\n]/g, ' ')}\r\n`;
      }
      socket.write(`${cab}\r\n`);
      if (phead && phead.length) socket.write(phead);
      if (head && head.length) psocket.write(head);
      socketsAbertos.add(socket); socketsAbertos.add(psocket);
      // WebSocket com conferência (colaborador, dono com cadeado ligado, ou aberto por /pv/): guardado para fechar quando a sessão deixar de valer ou travar.
      if (quem && (typeof quem.valeAinda === 'function' || quem.sessaoHash)) {
        const reg = { colaborador_id: quem.colaborador_id, valeAinda: quem.valeAinda, sessaoHash: quem.sessaoHash, socket, psocket };
        deColaborador.add(reg);
        socket.on('close', () => deColaborador.delete(reg));
      }
      socket.on('close', () => socketsAbertos.delete(socket));
      psocket.on('close', () => socketsAbertos.delete(psocket));
      psocket.pipe(socket); socket.pipe(psocket);
      psocket.on('error', () => socket.destroy());
      socket.on('error', () => psocket.destroy());
      socket.on('close', () => psocket.destroy());
      psocket.on('close', () => socket.destroy());
    });
    preq.on('response', (pres) => {
      // o painel respondeu sem aceitar o upgrade: repassa o status e fecha
      socket.write(`HTTP/1.1 ${pres.statusCode} ${pres.statusMessage}\r\nConnection: close\r\n\r\n`);
      pres.resume();
      socket.destroy();
    });
    preq.on('error', (e) => {
      log('erro', `Proxy /p/${slug} (WebSocket): o painel de ${agente.nome} não respondeu (${e.code || e.message}).`);
      socket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      socket.destroy();
    });
    preq.end();
  }

  return { responder, upgrade, destino, fecharDoColaborador, fecharDaSessao, revalidar, fecharTudo() { clearInterval(relogio); for (const x of socketsAbertos) x.destroy(); socketsAbertos.clear(); deColaborador.clear(); } };
}

module.exports = { criarProxy, limpaCookie, filtraCabecalhosDaResposta, locationValido, CABECALHOS_PV, CORS_PREFLIGHT_PV, CSP_PV, CSP_P, PROIBIDOS_DO_NAVEGADOR };

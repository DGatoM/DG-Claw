'use strict';
// Repasse do app com tela própria: o DG Claw Web pede "/__dgclaw_app__/<caminho>" e o painel entrega o pedido
// ao app que escuta em 127.0.0.1:<porta> dentro do container. Desenho em docs/APPS-WEB.md.
//
// Este middleware vem ANTES de qualquer parser, cookie ou limite do express: o corpo e a resposta passam em
// streaming, intactos. O prefixo fica na raiz (fora do BASE); um painel antigo responde 404 a ele, de propósito.

const http = require('node:http');
const { iguais, lerSegredoDoProxy } = require('./auth');

const PREFIXO = '/__dgclaw_app__';
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'proxy-connection']);

function semHop(cabecalhos) {
  const extras = new Set(String(cabecalhos.connection || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean));
  const saida = {};
  for (const [k, v] of Object.entries(cabecalhos)) if (!HOP.has(k) && !extras.has(k)) saida[k] = v;
  return saida;
}

function ehPedidoDeApp(url) {
  return String(url || '').startsWith(`${PREFIXO}/`);
}

function criarRepasse({ apps, env, log }) {
  const registrar = log || ((m) => console.error(m));
  const segredo = lerSegredoDoProxy(env || process.env, registrar);

  function responder(res, status, motivo) {
    const corpo = JSON.stringify({ error: motivo });
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(corpo),
      'Cache-Control': 'no-store', 'X-DGClaw-App-Relay': '1', Connection: 'close',
    });
    res.end(corpo);
  }

  return function repasse(req, res, next) {
    if (!ehPedidoDeApp(req.url)) return next();
    res.removeHeader('X-Powered-By');
    const recebido = req.headers['x-dgclaw-proxy'];
    if (!segredo || !recebido || !iguais(recebido, segredo)) {
      return responder(res, 403, 'Este endereço só atende o DG Claw Web.');
    }
    const chave = String(req.headers['x-dgclaw-app'] || '');
    const porta = String(req.headers['x-dgclaw-app-porta'] || '');
    let declarado;
    try {
      declarado = apps.listar().apps.find((a) => a.key === chave && a.tipo === 'web' && a.suportado && String(a.porta) === porta);
    } catch (e) {
      return responder(res, 500, `Não consegui ler a lista de apps: ${e.message}`);
    }
    if (!declarado) {
      return responder(res, 403, `O app "${chave.slice(0, 60)}" não está declarado como app web nessa porta. Confira o .dgclaw/apps.json do agente e publique de novo.`);
    }

    // Segredo do Web e app declarado conferidos: este envio pode passar dos 5 minutos.
    if (req.dgPrazoLongo) req.dgPrazoLongo();

    const cabecalhos = semHop(req.headers);
    for (const k of Object.keys(cabecalhos)) if (k.startsWith('x-dgclaw-') && k !== 'x-dgclaw-app') delete cabecalhos[k];
    delete cabecalhos.expect;
    // Corpo sem tamanho declarado: sem isto o Node não usa pedaços num DELETE, e o app leria um pedido vazio.
    if (req.headers['transfer-encoding']) cabecalhos['transfer-encoding'] = 'chunked';
    if (req.headers['x-forwarded-host']) cabecalhos.host = req.headers['x-forwarded-host'];

    const preq = http.request({
      host: '127.0.0.1', port: declarado.porta, method: req.method,
      path: req.url.slice(PREFIXO.length), headers: cabecalhos,
    }, (pres) => {
      const h = semHop(pres.headers);
      h['x-dgclaw-app-relay'] = '1';
      res.writeHead(pres.statusCode, h);
      res.flushHeaders();
      pres.pipe(res);
      pres.on('error', () => res.destroy());
    });
    preq.on('error', (e) => {
      registrar(`[painel] app "${chave}" (porta ${declarado.porta}) não respondeu: ${e.code || e.message}`);
      if (res.headersSent) return res.destroy();
      return responder(res, 502, `O app "${declarado.nome}" não está respondendo na porta ${declarado.porta}. Peça ao agente para ligar o app.`);
    });
    res.on('close', () => { if (!res.writableFinished) preq.destroy(); });
    req.on('error', () => preq.destroy());
    // Os cabeçalhos seguem já: o app pode responder antes do primeiro byte do envio.
    if (req.headers['content-length'] || req.headers['transfer-encoding']) preq.flushHeaders();
    req.pipe(preq);
    return undefined;
  };
}

module.exports = { criarRepasse, ehPedidoDeApp, PREFIXO };

'use strict';
/**
 * tela-aba.js: descobre qual aba do Chrome do agente o dono está vendo na Tela, para o DG Claw Web
 * prender o pedido àquela aba (atributos aba/carga do envelope <dgchat ... tela="1">).
 *
 *   GET /api/tela/aba-visivel  ->  { ok:true, aba:{ alvo, carga} }              exatamente uma página visível
 *                                  { ok:true, aba:null, motivo:'nenhuma'|'varias' }
 *                                  { ok:false, motivo, error, howToFix }        não consegui perguntar ao navegador
 *
 * `alvo` é o targetId da página e `carga` o loaderId do frame principal: o alvo identifica a aba e a carga muda
 * quando ela navega para outra página. NUNCA sai daqui URL nem título (iriam parar no chat e podem carregar token).
 *
 * Fala com o Chrome pelo CDP (DGCLAW_TELA_CDP), por HTTP (/json/list) e pelo WebSocket de cada página, usando o
 * WebSocket global do Node 22 (sem dependência nova). Só segue webSocketDebuggerUrl do MESMO host:porta do CDP.
 * As funções de rede entram por parâmetro para o teste não precisar de um Chrome.
 */

const http = require('http');

const PRAZO_TOTAL_MS = 1500;
const MAX_LISTA_BYTES = 1024 * 1024;

/** GET /json/list no CDP -> array de alvos. Lança com a causa. */
function listarAlvos(cdp, prazoMs) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: cdp.host, port: cdp.port, path: '/json/list', method: 'GET', timeout: prazoMs, headers: { host: `${cdp.host}:${cdp.port}` } }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`o navegador respondeu HTTP ${res.statusCode} em /json/list`)); }
      const pedacos = []; let tam = 0;
      res.on('data', (c) => {
        tam += c.length;
        if (tam > MAX_LISTA_BYTES) { req.destroy(new Error('a lista de abas veio grande demais')); return; }
        pedacos.push(c);
      });
      res.on('end', () => {
        try {
          const lista = JSON.parse(Buffer.concat(pedacos).toString('utf8'));
          if (!Array.isArray(lista)) throw new Error('a lista de abas não é uma lista');
          resolve(lista);
        } catch (e) { reject(new Error(`não entendi a lista de abas (${e.message})`)); }
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('o navegador demorou a responder /json/list')));
    req.on('error', reject);
    req.end();
  });
}

/** Abre o WebSocket de uma página. Devolve { enviar(metodo, params) -> Promise<result>, fechar() }. */
function conectarPagina(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    // Sem este corte, uma abertura que nunca termina deixaria o socket pendurado depois que a sonda desistiu.
    const corte = setTimeout(() => { try { ws.close(); } catch { /* já fechado */ } reject(new Error('a aba não aceitou a conexão a tempo')); }, PRAZO_TOTAL_MS);
    let proximo = 0;
    const esperando = new Map();
    const falhaTudo = (e) => { for (const [, p] of esperando) p.reject(e); esperando.clear(); };
    ws.addEventListener('message', (ev) => {
      let m;
      try { m = JSON.parse(String(ev.data)); } catch { return; }
      const p = m && esperando.get(m.id);
      if (!p) return;
      esperando.delete(m.id);
      if (m.error) p.reject(new Error(`o navegador recusou ${p.metodo}: ${String(m.error.message || m.error.code || 'erro').slice(0, 80)}`));
      else p.resolve(m.result || {});
    });
    ws.addEventListener('close', () => falhaTudo(new Error('a conexão com a aba fechou')));
    ws.addEventListener('error', () => { clearTimeout(corte); const e = new Error('não consegui abrir a conexão com a aba'); falhaTudo(e); reject(e); });
    ws.addEventListener('open', () => { clearTimeout(corte); resolve({
      enviar(metodo, params) {
        return new Promise((res, rej) => {
          proximo += 1;
          esperando.set(proximo, { resolve: res, reject: rej, metodo });
          ws.send(JSON.stringify({ id: proximo, method: metodo, params: params || {} }));
        });
      },
      fechar() { try { ws.close(); } catch { /* já fechado */ } },
    }); });
  });
}

/** O endereço do WebSocket de uma aba só vale se for ws://<o mesmo host:porta do CDP>/... */
function mesmoDestino(url, cdp) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'ws:' || u.username || u.password) return false;
  return u.hostname.replace(/^\[|\]$/g, '') === cdp.host && Number(u.port || 80) === cdp.port;
}

const RX_ID = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * @param {object} o
 * @param {{host:string, port:number, erro?:string}} o.cdp
 * @param {function} o.log
 * @param {function} [o.listar]    async (cdp, prazoMs) => alvos[]
 * @param {function} [o.conectar]  async (url) => { enviar, fechar }
 * @param {number}   [o.prazoMs]
 * @returns {function} async () => { ok, aba?, motivo?, status? }
 */
function criarSondaAba({ cdp, log, listar, conectar, prazoMs }) {
  const prazo = prazoMs || PRAZO_TOTAL_MS;
  const listaDe = listar || listarAlvos;
  const conectaA = conectar || conectarPagina;

  async function consultar(ctx) {
    const alvos = await listaDe(cdp, prazo);
    const paginas = alvos.filter((a) => a && a.type === 'page' && typeof a.id === 'string');
    const lidas = await Promise.all(paginas.map(async (a) => {
      if (typeof a.webSocketDebuggerUrl !== 'string' || !mesmoDestino(a.webSocketDebuggerUrl, cdp)) {
        throw new Error('uma aba apontou para um endereço que não é o do navegador do agente; não segui');
      }
      const c = await conectaA(a.webSocketDebuggerUrl);
      ctx.abertos.add(c);
      if (ctx.fim) { try { c.fechar(); } catch { /* já fechado */ } throw new Error('a consulta já tinha terminado'); }
      const [vis, arvore] = await Promise.all([
        c.enviar('Runtime.evaluate', { expression: 'document.visibilityState', returnByValue: true }),
        c.enviar('Page.getFrameTree', {}),
      ]);
      const visivel = !!vis && !!vis.result && vis.result.value === 'visible';
      const quadro = arvore && arvore.frameTree && arvore.frameTree.frame;
      return { id: a.id, visivel, carga: quadro && typeof quadro.loaderId === 'string' ? quadro.loaderId : '' };
    }));
    const vistas = lidas.filter((p) => p.visivel);
    if (vistas.length === 0) return { ok: true, aba: null, motivo: 'nenhuma' };
    if (vistas.length > 1) return { ok: true, aba: null, motivo: 'varias' };
    const { id, carga } = vistas[0];
    if (!RX_ID.test(id) || !RX_ID.test(carga)) throw new Error('a aba visível não trouxe uma identificação que eu aceite');
    return { ok: true, aba: { alvo: id, carga } };
  }

  return async function sondar() {
    if (cdp.erro) return { ok: false, status: 503, motivo: `o endereço do navegador do agente está errado na configuração: ${cdp.erro}` };
    const ctx = { abertos: new Set(), fim: false };
    let relogio;
    const estourou = new Promise((_, rej) => { relogio = setTimeout(() => rej(new Error(`o navegador não respondeu em ${prazo} ms`)), prazo); });
    try {
      return await Promise.race([consultar(ctx), estourou]);
    } catch (err) {
      log(`[painel] Tela: não consegui descobrir a aba visível em ${cdp.host}:${cdp.port}: ${err.message}. O pedido da conversa segue sem vínculo com a aba.`);
      return { ok: false, status: 502, motivo: `não consegui descobrir a aba visível: ${err.message}` };
    } finally {
      ctx.fim = true;
      clearTimeout(relogio);
      estourou.catch(() => {});
      for (const c of ctx.abertos) { try { c.fechar(); } catch { /* já fechado */ } }
    }
  };
}

module.exports = { criarSondaAba, mesmoDestino, listarAlvos, conectarPagina };

'use strict';
// Cliente do runner do agente (HTTP em loopback). Manda Bearer quando há arquivo de token.

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');

const ERROS_ANTES_DO_ENVIO = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN']);

function criarRunner({ log, timeoutMs }) {
  const limite = timeoutMs || 6000;
  const cacheToken = new Map(); // caminho -> { mtimeMs, valor }

  /** Lê o token. Devolve { token } (pode ser null) ou { erro }. O valor nunca vai para log. */
  function lerToken(agente) {
    const arq = agente.runner_token_arquivo;
    if (!arq) return { token: null };
    try {
      const st = fs.statSync(arq);
      const c = cacheToken.get(arq);
      if (c && c.mtimeMs === st.mtimeMs) return { token: c.valor };
      const valor = fs.readFileSync(arq, 'utf8').trim();
      if (!valor) return { erro: `O arquivo do token do runner (${arq}) está vazio.` };
      cacheToken.set(arq, { mtimeMs: st.mtimeMs, valor });
      return { token: valor };
    } catch (e) {
      return { erro: `Não consegui ler o arquivo do token do runner de ${agente.nome} (${arq}): ${e.code || e.name}. Confira se o arquivo existe e se este serviço roda como root.` };
    }
  }

  /**
   * Faz uma chamada. Devolve { ok, status, corpo } quando o runner respondeu (qualquer status)
   * ou { ok:false, erro } quando nem chegou lá.
   */
  function chamar(agente, metodo, caminho, corpo, timeoutPedido, opcoes) {
    // opcoes (só o diagnóstico usa): { signal, prazoMs, maxBytes }. O prazo é TOTAL (o timeout do http só mede
    // inatividade, e um runner que manda fragmentos sem parar nunca o dispara); o signal cancela de fora.
    const op = opcoes || {};
    return new Promise((resolve) => {
      const t = lerToken(agente);
      if (t.erro) { log('erro', t.erro); resolve({ ok: false, erro: t.erro, antesDoEnvio: true, local: 'credencial' }); return; }
      let url;
      try { url = new URL(agente.runner + caminho); } catch (e) {
        resolve({ ok: false, erro: `A URL do runner de ${agente.nome} (${agente.runner}) é inválida.`, antesDoEnvio: true });
        return;
      }
      const dados = corpo == null ? null : Buffer.from(JSON.stringify(corpo));
      const headers = { Accept: 'application/json' };
      if (dados) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = dados.length; }
      if (t.token) headers.Authorization = `Bearer ${t.token}`;
      const lib = url.protocol === 'https:' ? https : http;
      let terminou = false;
      let timerTotal = null;
      let aoAbortar = null;
      let req = null;
      const fim = (r) => {
        if (terminou) return;
        terminou = true;
        if (timerTotal) clearTimeout(timerTotal);
        if (aoAbortar && op.signal) op.signal.removeEventListener('abort', aoAbortar);
        resolve(r);
      };
      const derrubar = (erro) => { fim({ ok: false, erro }); if (req) req.destroy(); };
      if (op.signal && op.signal.aborted) { derrubar(`A consulta ao runner de ${agente.nome} foi cancelada porque o prazo do diagnóstico acabou.`); return; }
      req = lib.request(url, { method: metodo, headers, timeout: timeoutPedido || limite }, (res) => {
        const partes = [];
        let bytes = 0;
        res.on('data', (c) => {
          bytes += c.length;
          if (op.maxBytes && bytes > op.maxBytes) {
            res.destroy();
            derrubar(`A resposta do runner de ${agente.nome} passou de ${op.maxBytes} bytes e foi descartada.`);
            return;
          }
          partes.push(c);
        });
        res.on('end', () => {
          const texto = Buffer.concat(partes).toString('utf8');
          let json = null;
          try { json = texto ? JSON.parse(texto) : null; } catch (_) { /* resposta que não é JSON fica em `texto` */ }
          fim({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, corpo: json, texto });
        });
        res.on('error', (e) => fim({ ok: false, erro: `A resposta do runner de ${agente.nome} foi interrompida (${e.code || e.message}).` }));
      });
      req.on('timeout', () => { req.destroy(); fim({ ok: false, erro: `O runner de ${agente.nome} (${agente.runner}) não respondeu em ${Math.round((timeoutPedido || limite) / 100) / 10} s.` }); });
      // antesDoEnvio: a conexão nem abriu, então o pedido com certeza não chegou. Timeout e conexão
      // derrubada no meio (ECONNRESET, EPIPE) ficam sem a marca: o runner pode ter recebido.
      req.on('error', (e) => fim({ ok: false, antesDoEnvio: ERROS_ANTES_DO_ENVIO.has(e.code), erro: `Não consegui falar com o runner de ${agente.nome} em ${agente.runner} (${e.code || e.message}). Confira se o serviço do agente está rodando.` }));
      if (op.prazoMs > 0) {
        timerTotal = setTimeout(() => derrubar(`O runner de ${agente.nome} não terminou de responder em ${Math.round(op.prazoMs / 100) / 10} s (prazo total da consulta).`), op.prazoMs);
        timerTotal.unref();
      }
      if (op.signal) {
        aoAbortar = () => derrubar(`A consulta ao runner de ${agente.nome} foi cancelada porque o prazo do diagnóstico acabou.`);
        op.signal.addEventListener('abort', aoAbortar, { once: true });
      }
      if (dados) req.write(dados);
      req.end();
    });
  }

  return {
    /** Estado do agente: { ok, estado:{status,sessionId,currentTool,...} } ou { ok:false, erro }. */
    async estado(agente, opcoes) {
      const r = await chamar(agente, 'GET', `/api/agents/${encodeURIComponent(agente.agente_id)}`, null, undefined, opcoes);
      if (!r.ok && r.erro) return r;
      if (!r.ok) return { ok: false, status: r.status, erro: motivoDoRunner(agente, r) };
      const dados = r.corpo && (r.corpo.data || r.corpo);
      if (!dados || typeof dados !== 'object') return { ok: false, erro: `O runner de ${agente.nome} respondeu sem o estado do agente.` };
      return { ok: true, estado: dados };
    },
    /** GET /api/provedor do runner (sessão principal). Devolve { ok, dados } ou { ok:false, erro }. */
    async provedor(agente, timeoutMs, fresco, opcoes) {
      const r = await chamar(agente, 'GET', fresco ? '/api/provedor?fresco=1' : '/api/provedor', null, timeoutMs, opcoes);
      if (!r.ok && r.erro) return r;
      if (!r.ok) return { ok: false, status: r.status, erro: r.status === 404 ? `O runner de ${agente.nome} não tem a rota /api/provedor (versão antiga).` : motivoDoRunner(agente, r) };
      const dados = r.corpo && (r.corpo.data && typeof r.corpo.data === 'object' ? r.corpo.data : r.corpo);
      if (!dados || typeof dados !== 'object') return { ok: false, erro: `O runner de ${agente.nome} respondeu /api/provedor sem corpo útil.` };
      return { ok: true, dados };
    },
    /** GET /api/agents/<id>/uso: o uso da assinatura. Devolve { ok, uso, motivo? } ou { ok:false, erro }. */
    async uso(agente, timeoutMs) {
      const r = await chamar(agente, 'GET', `/api/agents/${encodeURIComponent(agente.agente_id)}/uso`, null, timeoutMs, { maxBytes: 64 * 1024, prazoMs: timeoutMs });
      if (!r.ok && r.erro) return r;
      if (!r.ok) return { ok: false, status: r.status, erro: r.status === 404 && !(r.corpo && r.corpo.code) ? `O runner de ${agente.nome} não tem a rota de uso da assinatura (versão antiga). Atualize o DG Claw.` : motivoDoRunner(agente, r) };
      const c = r.corpo;
      if (!c || typeof c !== 'object' || !c.uso || typeof c.uso !== 'object') return { ok: false, erro: `O runner de ${agente.nome} respondeu o uso da assinatura sem o campo "uso".` };
      return { ok: true, uso: c.uso, motivo: typeof c.motivo === 'string' ? c.motivo : undefined };
    },
    /**
     * Chamada genérica (para rotas que o Web só repassa, como POST /api/provedor). Devolve
     * { ok, status, corpo, texto } quando o runner respondeu, ou { ok:false, erro } quando nem chegou lá.
     */
    pedir(agente, metodo, caminho, corpo, timeoutPedido, opcoes) { return chamar(agente, metodo, caminho, corpo, timeoutPedido, opcoes); },
    /** Digita no agente. Devolve { ok, status, enfileirado } ou { ok:false, status, erro }. */
    async input(agente, corpo) {
      const r = await chamar(agente, 'POST', `/api/agents/${encodeURIComponent(agente.agente_id)}/input`, corpo);
      if (!r.ok && r.erro) return r;
      // `recusa`: LISTA FECHADA do que prova que o pedido não entrou na fila. O runner mesmo respondeu (JSON { success:false, error })
      // com 400, 401, 403, 404, 409, 413 ou 429, ou com um destes pares (status, code), todos antes de gravar o pedido:
      // 500 NAO_ACORDOU, 507 FILA_NAO_GRAVADA, 503 FILA_NAO_GRAVADA (nada foi escrito no terminal) e 503 SEM_CAPACIDADE (recusa antes de aceitar).
      // O resto (ERRO_INTERNO, código desconhecido, 5xx sem código, um 504 de intermediário) pode ter acontecido depois de gravar.
      if (!r.ok) {
        const c = r.corpo;
        const dele = !!c && typeof c === 'object' && c.success === false && typeof c.error === 'string';
        const par = `${r.status} ${c && c.code}`;
        const recusa = dele && ([400, 401, 403, 404, 409, 413, 429].includes(r.status) || ['500 NAO_ACORDOU', '507 FILA_NAO_GRAVADA', '503 FILA_NAO_GRAVADA', '503 SEM_CAPACIDADE'].includes(par));
        return { ok: false, status: r.status, erro: motivoDoRunner(agente, r), code: c && typeof c.code === 'string' ? c.code : undefined, recusa };
      }
      // 2xx só vale com o recibo do runner ({ success:true, data:{ enfileirado:true } ou { enviado:true } }; o 202 de entrega incerta é um recibo que diz que não sabe). HTML de manutenção ou corpo vazio não prova que o pedido entrou na fila:
      // fica incerto (sem `recusa`, e quem chama guarda a chave).
      const rec = r.corpo && typeof r.corpo === 'object' && r.corpo.data && typeof r.corpo.data === 'object' ? r.corpo.data : null;
      if (!r.corpo || typeof r.corpo !== 'object' || r.corpo.success !== true || !rec || !(rec.enfileirado === true || rec.enviado === true || rec.entregaIncerta === true)) {
        return { ok: false, status: r.status, erro: `O runner de ${agente.nome} respondeu HTTP ${r.status} sem o recibo esperado.`, recusa: false };
      }
      const dados = r.corpo && r.corpo.data;
      // 202 com entregaIncerta: o texto PODE ter sido digitado e o runner não sabe se o agente o recebeu. Não é "enfileirado".
      const incerta = r.status === 202 && !!dados && dados.entregaIncerta === true;
      // Só o booleano atravessa: o texto `aviso` do runner nunca chega ao log nem ao cliente (o runner pode estar comprometido).
      const { aviso: _descartado, ...dadosSemAviso } = dados && typeof dados === 'object' ? dados : {};
      return { ok: true, status: r.status, dados: dados && typeof dados === 'object' ? dadosSemAviso : dados, ...(incerta ? { entregaIncerta: true, aviso: AVISO_ENTREGA_INCERTA } : {}) };
    },
  };
}

const AVISO_ENTREGA_INCERTA = 'Não sei se o agente recebeu o texto.';

function motivoDoRunner(agente, r) {
  const c = r.corpo || {};
  const partes = [];
  if (c.error) partes.push(String(c.error));
  if (c.howToFix) partes.push(String(c.howToFix));
  if (!partes.length) partes.push(`O runner de ${agente.nome} respondeu HTTP ${r.status}.`);
  if (r.status === 401 || r.status === 403) partes.push('Confira o arquivo de token do runner no registro de agentes.');
  return partes.join(' ');
}

module.exports = { criarRunner, motivoDoRunner };

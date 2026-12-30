'use strict';

/** Responde um byte de cada vez e nunca termina. */
function goteja(res) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  const t = setInterval(() => res.write(' '), 200);
  res.on('close', () => clearInterval(t));
}
// Runner FALSO para os testes: imita o que o Web usa do runner (estado, input, provedor).
// Guarda tudo o que recebeu para o teste conferir.

const http = require('node:http');

function criarRunnerFalso(opcoes) {
  const o = Object.assign({ agenteId: 'ag1', token: null, sessionId: 'sess-0001-aaaa', status: 'idle', currentTool: null, provedor: null, naFila: undefined, naFilaTotal: undefined, codexHome: null, atrasoProvedorMs: 0, falhaInput: null,
    statusReason: null, erroEstado: null,
    // login assistido: o estado que GET/POST /api/provedor/login devolvem (o teste muda à vontade)
    login: { estado: 'nenhum' }, loginRecusa: null }, opcoes || {});
  const rec = { reinicios: 0, interrupcoes: 0, permissoes: [], permissaoIds: [], perguntas: [], inputs: [], cabecalhos: [], estadoPedidos: 0, provedorPedidos: 0, loginPosts: 0, loginDeletes: 0, codigos: [] };
  const servidor = http.createServer((req, res) => {
    const json = (status, corpo) => { const t = JSON.stringify(corpo); res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(t); };
    rec.cabecalhos.push({ metodo: req.method, url: req.url, authorization: req.headers.authorization || null });
    if (o.token && req.headers.authorization !== `Bearer ${o.token}`) return json(401, { success: false, error: 'token ausente ou errado' });
    const rota = req.url.split('?')[0];
    // sessões paralelas (cards): a lista, o estado e a decisão de cada uma
    if (rota === '/api/agents' && req.method === 'GET') {
      rec.listas = (rec.listas || 0) + 1;
      if (o.falhaLista) return json(503, { success: false, error: 'runner indisponível no teste' });
      // Responde um byte de cada vez e nunca termina.
      if (o.gotejaLista) return goteja(res);
      const responde = () => json(200, { success: true, data: [{ id: o.agenteId, status: o.status, sessao: { papel: 'principal' } }, ...(o.cards || [])] });
      return o.aoListar ? Promise.resolve(o.aoListar()).then(responde) : responde();
    }
    const card = (o.cards || []).find((c) => rota === `/api/agents/${c.id}` || rota === `/api/agents/${c.id}/permissao`);
    if (card && req.method === 'GET') {
      if (o.gotejaCard) return goteja(res);
      const responde = () => json(200, { success: true, data: card });
      return o.aoConsultarCard ? Promise.resolve(o.aoConsultarCard()).then(responde) : responde();
    }
    if (card && req.method === 'POST') {
      if (o.gotejaDecisao) return goteja(res);
      const partes = [];
      req.on('data', (c) => partes.push(c));
      req.on('end', () => {
        const corpo = JSON.parse(Buffer.concat(partes).toString('utf8'));
        (rec.decisoesDeCard = rec.decisoesDeCard || []).push({ card: card.id, ...corpo });
        return json(200, { success: true, data: { decisao: corpo.decisao } });
      });
      return undefined;
    }
    if (rota === `/api/agents/${o.agenteId}` && req.method === 'GET') {
      rec.estadoPedidos += 1;
      if (o.gotejaEstado) return goteja(res);
      if (o.falhaEstado) return json(503, { success: false, error: 'runner indisponível no teste' });
      const responde = () => json(200, { success: true, data: { id: o.agenteId, status: o.status, sessionId: o.sessionId, currentTool: o.currentTool, updatedAt: Date.now(), codexHome: o.codexHome, statusReason: o.statusReason, error: o.erroEstado, motivo: o.motivo, pendenteId: o.pendenteId, pendentePermissao: o.pendentePermissao, naFila: o.naFila, naFilaTotal: o.naFilaTotal, filaTravada: o.filaTravada } });
      return o.aoConsultarEstado ? Promise.resolve(o.aoConsultarEstado(rec.estadoPedidos)).then(responde) : responde();
    }
    if (rota === `/api/agents/${o.agenteId}/uso` && req.method === 'GET') {
      rec.usoPedidos = (rec.usoPedidos || 0) + 1;
      if (o.falhaUso) return json(o.falhaUso.status, o.falhaUso.corpo);
      if (o.atrasoUsoMs) return setTimeout(() => json(200, { ok: true, uso: o.uso }), o.atrasoUsoMs);
      if (!o.uso) return json(200, { ok: true, uso: { provedor: 'claude', sessao_5h: null, semanal: null, plano: null, medido_em: null, fonte: null }, motivo: 'Ainda não houve resposta desde que o medidor foi instalado; o número aparece depois da próxima resposta do agente.' });
      return json(200, { ok: true, uso: o.uso });
    }
    if (rota === `/api/agents/${o.agenteId}/input` && req.method === 'POST') {
      const partes = [];
      req.on('data', (c) => partes.push(c));
      req.on('end', () => {
        const corpo = JSON.parse(Buffer.concat(partes).toString('utf8'));
        rec.inputs.push(corpo);
        if (o.falhaInputNaChamada === rec.inputs.length) return json(500, { success: false, error: 'o terminal sumiu no meio', howToFix: 'reinicie o agente' });
        if (o.falhaInput) return json(o.falhaInput.status, o.falhaInput.corpo);
        if (o.entregaIncertaAviso !== undefined) return json(202, { success: true, data: { enviado: false, entregaIncerta: true, aviso: o.entregaIncertaAviso } });
        const resposta = () => json(202, { success: true, data: { enfileirado: true, aguardando: 'idle' } });
        if (o.seguraInput) return o.seguraInput.then(resposta);
        return resposta();
      });
      return undefined;
    }
    if (rota === `/api/agents/${o.agenteId}/permissao` && req.method === 'POST') {
      const partes = [];
      req.on('data', (c) => partes.push(c));
      req.on('end', () => {
        const corpo = JSON.parse(Buffer.concat(partes).toString('utf8'));
        if (o.semRotaPermissao) return json(404, { success: false, error: 'sem rota' });
        if (o.falhaPermissao) return json(o.falhaPermissao.status, o.falhaPermissao.corpo);
        if (o.aoDecidir) o.aoDecidir(corpo);
        // como o runner novo: a decisão vale só para o pedido que está aberto
        const p = o.pendentePermissao;
        if (p && !corpo.pedido) return json(409, { success: false, error: 'faltou o pedido', code: 'PEDIDO_NAO_INFORMADO' });
        if (p && ((corpo.pedido !== p.pedido) || (corpo.tool_use_id && corpo.tool_use_id !== p.toolUseId))) {
          return json(409, { success: false, error: 'o pedido aberto é outro', code: 'PERMISSAO_DIFERENTE' });
        }
        rec.permissoes.push(corpo.decisao);
        rec.permissaoIds.push(corpo.tool_use_id === undefined ? null : corpo.tool_use_id);
        return json(200, { success: true, data: { decisao: corpo.decisao } });
      });
      return undefined;
    }
    if (rota === `/api/agents/${o.agenteId}/pergunta` && req.method === 'POST') {
      const partes = [];
      req.on('data', (c) => partes.push(c));
      req.on('end', () => {
        const corpo = JSON.parse(Buffer.concat(partes).toString('utf8'));
        if (o.semRotaPergunta) return json(404, { success: false, error: 'sem rota' });
        rec.perguntas.push(corpo);
        if (o.falhaPergunta) return json(o.falhaPergunta.status, o.falhaPergunta.corpo);
        return json(200, { success: true, data: { teclas: corpo.teclas.length } });
      });
      return undefined;
    }
    if (rota === `/api/agents/${o.agenteId}/reiniciar` && req.method === 'POST') {
      if (o.semRotaReiniciar) return json(404, { success: false, error: 'sem rota' });
      if (o.derrubaReiniciar) { req.socket.destroy(); return undefined; }
      if (o.falhaReiniciar) return json(o.falhaReiniciar.status, o.falhaReiniciar.corpo);
      rec.reinicios += 1;
      return json(202, { ok: true, sessao: o.sessionId, modo: 'retomar' });
    }
    if (rota === `/api/agents/${o.agenteId}/interromper` && req.method === 'POST') {
      if (o.semRotaInterromper) return json(404, { success: false, error: 'sem rota', code: 'ROTA_INEXISTENTE' });
      if (o.derrubaInterromper) { rec.interrupcoes += 1; req.socket.destroy(); return undefined; }
      if (o.vazioInterromper) { rec.interrupcoes += 1; res.writeHead(204); res.end(); return undefined; }
      if (o.falhaInterromper) return json(o.falhaInterromper.status, o.falhaInterromper.corpo);
      rec.interrupcoes += 1;
      if (o.grandeInterromper) return json(200, { success: true, data: { enviado: true, statusAntes: o.status, enchimento: 'x'.repeat(40 * 1024) } });
      return json(200, { success: true, data: { enviado: true, enviadoEm: '2020-01-01T00:00:00.000Z', statusAntes: o.statusAntesInterromper !== undefined ? o.statusAntesInterromper : o.status, provedor: 'claude' } });
    }
    if (rota === '/api/provedor' && req.method === 'GET') {
      rec.provedorPedidos += 1;
      if (!o.provedor) return json(404, { success: false, error: 'rota inexistente' });
      // ?fresco=1: o runner novo refaz a conferência sem cache e responde `fresco:true` (o antigo ignora o pedido).
      const fresco = /[?&]fresco=1(&|$)/.test(req.url);
      if (fresco) rec.provedorFrescos = (rec.provedorFrescos || 0) + 1;
      const corpo = fresco && !o.runnerAntigo ? Object.assign({}, o.provedorFresco || o.provedor, { fresco: true }) : o.provedor;
      return setTimeout(() => json(200, corpo), o.atrasoProvedorMs);
    }
    if (rota === '/api/provedor/login' && ['GET', 'POST', 'DELETE'].includes(req.method)) {
      if (req.method === 'GET') return json(200, o.login);
      if (o.loginRecusa) return json(o.loginRecusa.status, o.loginRecusa.corpo);
      if (req.method === 'DELETE') { rec.loginDeletes += 1; o.login = { estado: 'nenhum' }; if (o.aoCancelarLogin) o.aoCancelarLogin(o); return json(200, { ok: true, estado: 'nenhum' }); }
      rec.loginPosts += 1;
      if (o.login.estado === 'nenhum' || o.login.estado === 'falhou' || o.login.estado === 'concluido') o.login = { estado: 'aguardando_link' };
      return json(202, o.login);
    }
    if (rota === '/api/provedor/login/codigo' && req.method === 'POST') {
      const partes = [];
      req.on('data', (c) => partes.push(c));
      req.on('end', () => {
        const corpo = JSON.parse(Buffer.concat(partes).toString('utf8'));
        rec.codigos.push(corpo.codigo);
        if (o.loginRecusa) return json(o.loginRecusa.status, o.loginRecusa.corpo);
        return json(200, { ok: true });
      });
      return undefined;
    }
    return json(404, { success: false, error: `sem rota ${req.method} ${rota}` });
  });
  return {
    opcoes: o, rec,
    ouvir() { return new Promise((r) => servidor.listen(0, '127.0.0.1', () => r(servidor.address().port))); },
    fechar() { return new Promise((r) => { servidor.closeAllConnections(); servidor.close(() => r()); }); },
  };
}

module.exports = { criarRunnerFalso };

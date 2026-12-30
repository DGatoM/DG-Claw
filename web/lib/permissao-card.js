'use strict';
// Quem pode decidir o pedido de permissão de um card (sessão paralela aberta com `dgclaw-card abrir`).
// O dono, sempre. O colaborador, só quando tudo abaixo se prova; qualquer dúvida deixa o pedido com o dono:
//   1. o card é do agente dele e o pedido está inteiro na tela (`inteiro`, do runner, e nada a mascarar aqui);
//   2. a conversa principal mostra UM `dgclaw-card abrir` com o título do card, pedido por ele, cujo resultado cita o id do
//      card, e o card nasceu entre o comando e o resultado;
//   3. o card recebeu UMA instrução só, na única conversa que já teve, e é nela que está a chamada pendente.
// Os arquivos lidos são escritos pelo agente. Ver docs/SEGURANCA.md.

const fs = require('node:fs');
const path = require('node:path');
const { mensagemDeUsuario, abreRegistro } = require('./thread');
const { instrucao, lerDoAgente } = require('./subagente');
const { ehRollout } = require('./rollout');
const { mascarar } = require('./mascara');

const RX_CARD = /^[A-Za-z0-9._-]{1,100}$/;
const RX_SESSAO = /^[A-Za-z0-9-]{8,64}$/;
const CAUDA_PRINCIPAL = 16 * 1024 * 1024;
const MAX_PRINCIPAL = 256 * 1024 * 1024;
const MAX_CARD = 16 * 1024 * 1024;
const JANELA_ABRIR_MS = 180000;
const TITULO_MIN = 4;

const texto = (v) => (typeof v === 'string' ? v : '');
const blocos = (o) => (Array.isArray(o.message && o.message.content) ? o.message.content : []);
const usosDe = (o) => (o.type === 'assistant' ? blocos(o).filter((b) => b && b.type === 'tool_use') : []);
const escapaRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** O texto do cartão com a máscara do Web por cima, e se ela mudou alguma coisa. */
function cartaoDe(p) {
  const cru = { ferramenta: texto(p.ferramenta), titulo: texto(p.titulo), comando: texto(p.comando), pasta: texto(p.pasta) };
  const visto = Object.fromEntries(Object.entries(cru).map(([k, v]) => [k, mascarar(v)]));
  return { visto, alterado: Object.keys(cru).some((k) => cru[k] !== visto[k]) };
}

/** As linhas do fim da conversa principal, com a posição de cada uma no arquivo. A linha ainda sendo escrita fica de fora. */
function caudaDaPrincipal(caminho, casa) {
  const { fd, st } = abreRegistro(caminho, casa);
  try {
    if (st.size > MAX_PRINCIPAL) throw new Error(`a conversa principal passa de ${MAX_PRINCIPAL} bytes`);
    const ini = Math.max(0, st.size - CAUDA_PRINCIPAL);
    const buf = Buffer.alloc(st.size - ini);
    if (fs.readSync(fd, buf, 0, buf.length, ini) !== buf.length) throw new Error('leitura incompleta');
    const linhas = [];
    let de = ini > 0 ? buf.indexOf(0x0a) + 1 : 0;
    if (ini > 0 && de === 0) return linhas;
    for (let ate = buf.indexOf(0x0a, de); ate >= 0; de = ate + 1, ate = buf.indexOf(0x0a, de)) {
      const l = buf.toString('utf8', de, ate);
      if (!l.trim()) continue;
      const o = JSON.parse(l);
      if (o && o.isSidechain !== true) linhas.push({ o, pos: ini + de });
    }
    return linhas;
  } finally { fs.closeSync(fd); }
}

/** `agulha` aparece em algum ponto do arquivo antes da posição `ate`? Lê em pedaços, sobrepondo o tamanho dela. */
function apareceAntes(caminho, casa, agulha, ate) {
  const { fd } = abreRegistro(caminho, casa);
  try {
    const alvo = Buffer.from(agulha);
    const buf = Buffer.alloc(4 * 1024 * 1024);
    for (let pos = 0; pos < ate; pos += buf.length - alvo.length) {
      const lidos = fs.readSync(fd, buf, 0, Math.min(buf.length, ate - pos), pos);
      if (buf.subarray(0, lidos).includes(alvo)) return true;
      if (lidos < buf.length) return false;
    }
    return false;
  } finally { fs.closeSync(fd); }
}

/**
 * O `dgclaw-card abrir` da conversa principal que criou o card: { colaborador_id, tUso } ou null. O que vem depois do
 * resultado dele na principal não importa: o card é uma conversa à parte.
 */
function aberturaDoCard(linhas, { id, titulo, criadoEm, chat }) {
  const abrir = [];
  linhas.forEach((l, i) => {
    for (const b of usosDe(l.o)) {
      const comando = b.name === 'Bash' && b.input ? texto(b.input.command) : '';
      if (comando.includes('dgclaw-card abrir') && comando.includes(titulo)) abrir.push({ i, id: b.id });
    }
  });
  if (abrir.length !== 1 || !abrir[0].id) return null;
  const uso = abrir[0];
  const resultados = [];
  for (const l of linhas.slice(uso.i + 1)) {
    if (l.o.type !== 'user') continue;
    for (const b of blocos(l.o)) if (b && b.type === 'tool_result' && b.tool_use_id === uso.id) resultados.push({ l, b });
  }
  if (resultados.length !== 1) return null;
  const { l: res, b } = resultados[0];
  const saida = typeof b.content === 'string' ? b.content : (Array.isArray(b.content) ? b.content.map((x) => texto(x && x.text)).join('\n') : '');
  if (!new RegExp(`(?<![A-Za-z0-9_.-])${escapaRx(id)}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`).test(saida)) return null;
  const tUso = Date.parse(linhas[uso.i].o.timestamp);
  const tRes = Date.parse(res.o.timestamp);
  if (!(tRes - tUso >= 0 && tRes - tUso <= JANELA_ABRIR_MS && criadoEm >= tUso && criadoEm <= tRes)) return null;

  const antes = linhas.slice(0, uso.i).map((l) => mensagemDeUsuario(l.o)).filter(Boolean);
  // Só o que foi entregue ao agente diz de quem é o turno; o que está na fila de outra pessoa, na dúvida, impede.
  let k = antes.length - 1;
  while (k >= 0 && antes[k].fila) k--;
  const env = k >= 0 ? antes[k].env : null;
  if (!env || env.chat !== chat || !env.colaborador_id) return null;
  if (antes.slice(k + 1).some((m) => !m.env || m.env.colaborador_id !== env.colaborador_id)) return null;
  return { colaborador_id: env.colaborador_id, tUso, posResultado: res.pos };
}

/** O card tem uma instrução só, a da abertura, e é nesta conversa que está a chamada pendente? */
function umaInstrucaoSo(conteudo, { toolUseId, ferramenta, tUso }) {
  const instrucoes = [];
  const enfileiradas = [];
  let chamou = false;
  for (const l of conteudo.split('\n')) {
    if (!l.trim()) continue;
    const o = JSON.parse(l);
    if (instrucao(o)) instrucoes.push(o);
    if (o.type === 'queue-operation' && o.operation === 'enqueue' && !texto(o.content).startsWith('<task-notification>')) enfileiradas.push(o);
    for (const b of usosDe(o)) {
      // A resposta a uma pergunta volta como resultado de ferramenta, e também orienta o card.
      if (b.name === 'AskUserQuestion') return false;
      if (b.id === toolUseId && b.name === ferramenta) chamou = true;
    }
    // Recusa com orientação digitada no terminal também volta como resultado de ferramenta.
    if (o.type === 'user' && blocos(o).some((b) => b && b.type === 'tool_result' && b.is_error && /the user said:/i.test(JSON.stringify(b.content)))) return false;
  }
  if (!chamou || instrucoes.length !== 1) return false;
  const [unica] = instrucoes;
  const corpo = (o) => (o.type === 'attachment' ? o.attachment.prompt : (o.message && o.message.content));
  if (enfileiradas.some((e) => JSON.stringify(e.content) !== JSON.stringify(corpo(unica)))) return false;
  // Sem isto, um `abrir` que não entregou o pedido deixaria o primeiro recado de outra pessoa passar por ele.
  const t = Date.parse(unica.timestamp);
  return t >= tUso && t <= tUso + JANELA_ABRIR_MS;
}

function criarPermissaoCard({ conversa, runner, log }) {
  const avisados = new Set();
  function falha(agente, chave, motivo) {
    const k = `${agente.slug}|${chave}`;
    if (!avisados.has(k)) {
      if (avisados.size > 500) avisados.clear();
      avisados.add(k);
      log('aviso', `Permissão de card de ${agente.nome}: ${motivo} Só o dono decide este pedido.`);
    }
    return null;
  }

  /** Os cards do agente esperando permissão: { ok, cards } ou { ok:false, erro }. */
  async function esperando(agente) {
    const r = await runner.pedir(agente, 'GET', '/api/agents?todas=1');
    const lista = r.ok && r.corpo && r.corpo.data;
    if (!Array.isArray(lista)) return { ok: false, erro: r.erro || `O runner de ${agente.nome} não devolveu a lista de sessões.` };
    return {
      ok: true,
      cards: lista.filter((c) => c && typeof c.id === 'string' && RX_CARD.test(c.id) && c.id !== agente.agente_id
        && c.sessao && c.sessao.papel === 'paralela' && c.sessao.tipo === 'card'
        && c.status === 'waiting_input' && c.motivo === 'permissao'),
    };
  }

  /** A conversa principal de agora (Claude), já confinada pela thread; null em qualquer outro caso. */
  async function principalDe(agente) {
    try {
      const r = await runner.estado(agente);
      if (!r.ok || r.estado.codexHome || !r.estado.sessionId) return null;
      const t = await conversa.thread(agente);
      if (!t.arquivo || ehRollout(t.arquivo) || path.basename(t.arquivo) !== `${r.estado.sessionId}.jsonl`) return null;
      return { arquivo: t.arquivo, linhas: caudaDaPrincipal(t.arquivo, agente.home_host) };
    } catch (e) {
      return falha(agente, 'principal', `não consegui ler a conversa principal (${e.code || 'linha inválida ou leitura incompleta'}).`);
    }
  }

  /** O colaborador_id que pode decidir o pedido deste card, ou null (só o dono). Sem cache: confere tudo na hora. */
  function autorDoCard(agente, principal, card) {
    const p = card.pendentePermissao;
    if (!principal || !p || typeof p.pedido !== 'string' || !p.pedido || typeof p.toolUseId !== 'string' || !p.toolUseId) return null;
    if (p.subagentId !== null || p.inteiro !== true || !['Bash', 'Read'].includes(p.ferramenta) || cartaoDe(p).alterado) return null;
    const titulo = texto(card.sessao.titulo).trim();
    // Conversa trocada (a anterior fica guardada): a instrução única de agora pode ser de outra pessoa.
    if (titulo.length < TITULO_MIN || !Number.isFinite(card.criadoEm) || card.previousSessionId
      || !RX_SESSAO.test(texto(card.sessionId))) return null;
    try {
      const abertura = aberturaDoCard(principal.linhas, { id: card.id, titulo, criadoEm: card.criadoEm, chat: agente.chat_id });
      if (!abertura || apareceAntes(principal.arquivo, agente.home_host, card.id, abertura.posResultado)) return null;
      const caminho = path.join(path.dirname(principal.arquivo), `${card.sessionId}.jsonl`);
      if (caminho === principal.arquivo) return null;
      const so = lerDoAgente(agente, caminho, MAX_CARD, (chave, motivo) => falha(agente, chave, motivo), (conteudo, recusa) => {
        try {
          return umaInstrucaoSo(conteudo(), { toolUseId: p.toolUseId, ferramenta: p.ferramenta, tUso: abertura.tUso });
        } catch (_) { return recusa('está incompleto ou tem uma linha que não é um JSON válido.'); }
      });
      return so === true ? abertura.colaborador_id : null;
    } catch (e) {
      return falha(agente, card.id, `não consegui conferir a origem (${e.code || 'erro inesperado'}).`);
    }
  }

  const ehColab = (sessao) => sessao.papel === 'colaborador';
  const semRunner = (agente, erro) => ({ status: 503, corpo: { ok: false, erro: `Não consegui ver as sessões de ${agente.nome}: ${erro} Tente de novo em instantes.` } });

  /** GET /cards/permissoes. */
  async function lista(agente, sessao) {
    const e = await esperando(agente);
    if (!e.ok) return semRunner(agente, e.erro);
    const principal = ehColab(sessao) && e.cards.length ? await principalDe(agente) : null;
    const cards = e.cards.map((card) => {
      const p = card.pendentePermissao;
      const decide = !ehColab(sessao) || autorDoCard(agente, principal, card) === sessao.colaborador_id ? 'voce' : 'dono';
      if (decide === 'dono' || !p) return { id: card.id, decide };
      return { id: card.id, decide, pedido_id: p.pedido, permissao: cartaoDe(p).visto };
    });
    return { status: 200, corpo: { ok: true, cards } };
  }

  /** POST /cards/<id>/permissao. `vale()` confere a sessão depois das esperas. */
  async function decidir(agente, id, sessao, corpo, vale) {
    const erro = (status, motivo) => ({ status, corpo: { ok: false, erro: `${motivo} Nada foi enviado.` } });
    const { decisao, pedido_id: pedido } = corpo || {};
    if (!RX_CARD.test(id)) return erro(400, 'O id da sessão não é válido. Recarregue a lista.');
    if (decisao !== 'aprovar' && decisao !== 'negar') return erro(400, 'A "decisao" precisa ser "aprovar" ou "negar".');
    if (typeof pedido !== 'string' || !pedido || pedido.length > 100) return erro(400, 'Mande o "pedido_id" que veio em GET /cards/permissoes.');
    const e = await esperando(agente);
    if (!e.ok) return semRunner(agente, e.erro);
    const card = e.cards.find((c) => c.id === id);
    const p = card && card.pendentePermissao;
    if (!p || p.pedido !== pedido) return erro(409, 'Esse pedido mudou ou já foi decidido. Atualize a lista e confira o que está esperando agora.');
    if (ehColab(sessao) && autorDoCard(agente, await principalDe(agente), card) !== sessao.colaborador_id) {
      log('aviso', `Pedido de card ${id} de ${agente.slug} negado ao colaborador ${sessao.usuario}: só o dono decide.`);
      return erro(403, 'Este pedido espera o dono do DG Claw. Ele decide em Sessões.');
    }
    if (!vale()) return { sessaoVelha: true };
    const r = await conversa.permissao(Object.assign({}, agente, { agente_id: id }), decisao, p.toolUseId, pedido);
    log(r.status === 200 ? 'info' : 'aviso', `Pedido de card ${id} de ${agente.slug}: ${sessao.usuario} mandou ${decisao}, resposta ${r.status}.`);
    return r;
  }

  return { esperando, principalDe, autorDoCard, lista, decidir };
}

module.exports = { criarPermissaoCard, RX_CARD };

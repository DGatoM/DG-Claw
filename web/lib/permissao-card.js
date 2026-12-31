'use strict';
// Quem pode decidir o pedido de permissão de um card (sessão paralela aberta com `dgclaw-card abrir`). O dono, sempre. O
// colaborador, só quando tudo abaixo se prova; qualquer dúvida deixa o pedido com o dono:
//   1. o card é do agente dele e o pedido está inteiro na tela (`inteiro`, do runner, e nada a mascarar aqui);
//   2. o card foi aberto pela sessão principal atual (`abertoPor`), e a conversa dela mostra UM `dgclaw-card abrir` com o
//      título do card, cujo resultado cita o id dele, com o card nascido entre o comando e o resultado;
//   3. a mensagem antes do comando é do colaborador, e o Web a enviou em nome dele sem ninguém no meio (envios-por-autor.js);
//   4. o card recebeu UMA instrução só, na única conversa que já teve, igual ao pedido gravado na criação dele
//      (`pedidoSha256`), e é nela que está a chamada pendente; e o Web não aceitou outra entrada para ele.
// Os arquivos lidos são escritos pelo agente. Ver docs/SEGURANCA.md.

const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { mensagemDeUsuario, abreRegistro } = require('./thread');
const { instrucao, lerDoAgente } = require('./subagente');
const { mascarar } = require('./mascara');

const RX_CARD = /^[A-Za-z0-9._-]{1,100}$/;
const RX_SESSAO = /^[A-Za-z0-9-]{8,64}$/;
const CAUDA_PRINCIPAL = 4 * 1024 * 1024;
const MAX_CARD = 4 * 1024 * 1024;
const TETO_LISTA = { maxBytes: 4 * 1024 * 1024, prazoMs: 5000 };
const JANELA_ABRIR_MS = 180000;
const TITULO_MIN = 4;
// Linhas examinadas por arquivo: a leitura é síncrona e o agente escreve nele.
const MAX_REGISTROS = 20000;

const texto = (v) => (typeof v === 'string' ? v : '');
const blocos = (o) => (Array.isArray(o.message && o.message.content) ? o.message.content : []);
const usosDe = (o) => (o.type === 'assistant' ? blocos(o).filter((b) => b && b.type === 'tool_use') : []);
const pontas = (s) => s.replace(/^[ \t\n\r\f\v]+/, '').replace(/(?<![ \t\n\r\f\v])[ \t\n\r\f\v]+$/, '');
const EMBRULHO = /^<pasted_content((?: id="[^"<>]*")?)>\n?([\s\S]*?)\n?<\/pasted_content\1>$/;

/**
 * Resumo do pedido, com a mesma regra do `dgclaw-card abrir`: sem os espaços ASCII das pontas e com as quebras como LF. A
 * colagem grande chega embrulhada em <pasted_content>, que só sai quando abre e fecha em volta de tudo.
 */
function marcaDoPedido(conteudo) {
  const inteiro = Array.isArray(conteudo) ? conteudo.map((b) => (b && b.type === 'text' ? texto(b.text) : '\u0000')).join('') : texto(conteudo);
  let limpo = pontas(inteiro);
  const dentro = EMBRULHO.exec(limpo);
  if (dentro) limpo = pontas(dentro[2]);
  return crypto.createHash('sha256').update(limpo.replace(/\r\n?/g, '\n'), 'utf8').digest('hex');
}
/** A linha traz a orientação de uma pessoa sem dizer qual: pergunta feita na tela, ou recusa digitada no terminal. */
const respostaHumana = (o) => usosDe(o).some((b) => b.name === 'AskUserQuestion')
  || (o.type === 'user' && blocos(o).some((b) => b && b.type === 'tool_result' && b.is_error && /the user said:/i.test(JSON.stringify(b.content))));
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
    const ini = Math.max(0, st.size - CAUDA_PRINCIPAL);
    const buf = Buffer.alloc(st.size - ini);
    if (fs.readSync(fd, buf, 0, buf.length, ini) !== buf.length) throw new Error('leitura incompleta');
    const linhas = [];
    let de = ini > 0 ? buf.indexOf(0x0a) + 1 : 0;
    if (ini > 0 && de === 0) return linhas;
    let n = 0;
    for (let ate = buf.indexOf(0x0a, de); ate >= 0; de = ate + 1, ate = buf.indexOf(0x0a, de)) {
      n += 1;
      if (n > MAX_REGISTROS) throw Object.assign(new Error('registros demais'), { code: 'registros demais' });
      const l = buf.toString('utf8', de, ate);
      if (!l.trim()) continue;
      const o = JSON.parse(l);
      // Só o que a prova lê fica na memória.
      const interessa = o && o.isSidechain !== true && (o.type === 'user' || o.type === 'assistant' || o.type === 'queue-operation'
        || (o.type === 'attachment' && o.attachment && o.attachment.type === 'queued_command'));
      if (interessa) linhas.push({ o, pos: ini + de });
    }
    return linhas;
  } finally { fs.closeSync(fd); }
}

/**
 * O `dgclaw-card abrir` da conversa principal que criou o card: { colaborador_id, msg } ou null. O que vem depois do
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
  if (b.is_error) return null;
  const saida = typeof b.content === 'string' ? b.content : (Array.isArray(b.content) ? b.content.map((x) => texto(x && x.text)).join('\n') : '');
  if (!new RegExp(`(?<![A-Za-z0-9_.-])${escapaRx(id)}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`).test(saida)) return null;
  const tUso = Date.parse(linhas[uso.i].o.timestamp);
  const tRes = Date.parse(res.o.timestamp);
  if (!(tRes - tUso >= 0 && tRes - tUso <= JANELA_ABRIR_MS && criadoEm >= tUso && criadoEm <= tRes)) return null;

  // De trás para a frente, até a primeira mensagem entregue: ela diz de quem é o turno. O que está na fila de outra pessoa,
  // na dúvida, impede.
  const fila = [];
  for (let i = uso.i - 1; i >= 0; i -= 1) {
    const m = mensagemDeUsuario(linhas[i].o);
    if (m && !m.fila) {
      const { env } = m;
      if (!env || env.chat !== chat || !env.colaborador_id) return null;
      if (fila.some((f) => !f.env || f.env.colaborador_id !== env.colaborador_id)) return null;
      return { colaborador_id: env.colaborador_id, msg: env.msg };
    }
    if (m) fila.push(m);
    if (respostaHumana(linhas[i].o)) return null;
  }
  return null;
}

/** O card tem uma instrução só, a da abertura, e é nesta conversa que está a chamada pendente? */
function umaInstrucaoSo(conteudo, { toolUseId, ferramenta, pedidoSha256 }) {
  const instrucoes = [];
  const enfileiradas = [];
  let chamou = false;
  for (let de = 0, n = 1; de < conteudo.length; n += 1) {
    if (n > MAX_REGISTROS) return false;
    let ate = conteudo.indexOf('\n', de);
    if (ate < 0) ate = conteudo.length;
    const l = conteudo.slice(de, ate);
    de = ate + 1;
    if (!l.trim()) continue;
    const o = JSON.parse(l);
    if (instrucao(o) && instrucoes.push(o) > 1) return false;
    if (o.type === 'queue-operation' && o.operation === 'enqueue' && !texto(o.content).startsWith('<task-notification>')) enfileiradas.push(o);
    if (respostaHumana(o)) return false;
    if (usosDe(o).some((b) => b.id === toolUseId && b.name === ferramenta)) chamou = true;
  }
  if (!chamou || instrucoes.length !== 1) return false;
  const [unica] = instrucoes;
  const corpo = (o) => (o.type === 'attachment' ? o.attachment.prompt : (o.message && o.message.content));
  if (enfileiradas.some((e) => JSON.stringify(e.content) !== JSON.stringify(corpo(unica)))) return false;
  // Sem isto, um `abrir` que não entregou o pedido deixaria o primeiro recado de outra pessoa passar por ele.
  return marcaDoPedido(corpo(unica)) === pedidoSha256;
}

function criarPermissaoCard({ conversa, runner, log, envios }) {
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
    const r = await runner.pedir(agente, 'GET', '/api/agents?todas=1', null, undefined, TETO_LISTA);
    const lista = r.ok && r.corpo && r.corpo.data;
    if (!Array.isArray(lista)) return { ok: false, erro: r.erro || `O runner de ${agente.nome} não devolveu a lista de sessões.` };
    return {
      ok: true,
      cards: lista.filter((c) => c && typeof c.id === 'string' && RX_CARD.test(c.id) && c.id !== agente.agente_id
        && c.sessao && c.sessao.papel === 'paralela' && c.sessao.tipo === 'card'
        && c.status === 'waiting_input' && c.motivo === 'permissao'),
    };
  }

  /**
   * A conversa principal de agora (Claude): { sessionId, arquivo, linhas }. null: não há prova possível. { indisponivel }:
   * o runner não respondeu agora. Nos dois casos, na tela e na decisão, o pedido é do dono.
   */
  async function principalDe(agente) {
    try {
      const r = await runner.estado(agente, TETO_LISTA);
      if (!r.ok) return { indisponivel: true };
      const { codexHome, sessionId } = r.estado;
      if (codexHome || !RX_SESSAO.test(texto(sessionId))) return null;
      const arquivo = conversa.arquivoDoClaude(agente, sessionId);
      if (!arquivo || path.basename(arquivo) !== `${sessionId}.jsonl`) return null;
      return { sessionId, arquivo, linhas: caudaDaPrincipal(arquivo, agente.home_host) };
    } catch (e) {
      return falha(agente, 'principal', `não consegui ler a conversa principal (${e.code || 'linha inválida ou leitura incompleta'}).`);
    }
  }

  /** O colaborador_id que pode decidir o pedido deste card, ou null (só o dono). Sem cache: confere tudo na hora. */
  function autorDoCard(agente, principal, card) {
    const p = card.pendentePermissao;
    if (!principal || principal.indisponivel || !p || typeof p.pedido !== 'string' || !p.pedido || typeof p.toolUseId !== 'string' || !p.toolUseId) return null;
    if (envios.cardTocado(agente.slug, card.id)) return null;
    if (p.subagentId !== null || p.inteiro !== true || !['Bash', 'Read'].includes(p.ferramenta) || cartaoDe(p).alterado) return null;
    const titulo = texto(card.sessao.titulo).trim();
    // Conversa trocada (a anterior fica guardada): a instrução única de agora pode ser de outra pessoa.
    if (titulo.length < TITULO_MIN || !Number.isFinite(card.criadoEm) || card.previousSessionId
      || typeof card.pedidoSha256 !== 'string' || card.abertoPor !== principal.sessionId || !RX_SESSAO.test(texto(card.sessionId))) return null;
    try {
      const abertura = aberturaDoCard(principal.linhas, { id: card.id, titulo, criadoEm: card.criadoEm, chat: agente.chat_id });
      // A segunda prova: o Web precisa ter enviado essa mensagem em nome desse colaborador, sem ninguém no meio.
      if (!abertura || !envios.soDele(agente.slug, abertura.msg, abertura.colaborador_id, card.criadoEm)) return null;
      const caminho = path.join(path.dirname(principal.arquivo), `${card.sessionId}.jsonl`);
      if (caminho === principal.arquivo) return null;
      const so = lerDoAgente(agente, caminho, MAX_CARD, (chave, motivo) => falha(agente, chave, motivo), (conteudo, recusa) => {
        try {
          return umaInstrucaoSo(conteudo(), { toolUseId: p.toolUseId, ferramenta: p.ferramenta, pedidoSha256: card.pedidoSha256 });
        } catch (_) { return recusa('está incompleto ou tem uma linha que não é um JSON válido.'); }
      });
      return so === true ? abertura.colaborador_id : null;
    } catch (e) {
      return falha(agente, card.id, `não consegui conferir a origem (${e.code || 'erro inesperado'}).`);
    }
  }

  const ehColab = (sessao) => sessao.papel === 'colaborador';
  /** O dono, sempre. O colaborador, só com id próprio e igual ao de quem a origem prova. Outro papel não decide. */
  const podeDecidir = (agente, sessao, principal, card) => sessao.papel === 'dono' || (ehColab(sessao)
    && typeof sessao.colaborador_id === 'string' && sessao.colaborador_id !== ''
    && autorDoCard(agente, principal, card) === sessao.colaborador_id);
  const semRunner = (agente, erro) => ({ status: 503, corpo: { ok: false, erro: `Não consegui ver as sessões de ${agente.nome}: ${erro} Tente de novo em instantes.` } });

  /** GET /cards/permissoes. */
  async function lista(agente, sessao) {
    const e = await esperando(agente);
    if (!e.ok) return semRunner(agente, e.erro);
    const principal = ehColab(sessao) && e.cards.length ? await principalDe(agente) : null;
    const cards = e.cards.map((card) => {
      const p = card.pendentePermissao;
      const decide = podeDecidir(agente, sessao, principal, card) ? 'voce' : 'dono';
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
    const principal = ehColab(sessao) ? await principalDe(agente) : null;
    if (!podeDecidir(agente, sessao, principal, card)) {
      log('aviso', `Pedido de card ${id} de ${agente.slug} negado a ${sessao.usuario}: só o dono decide.`);
      return erro(403, 'Este pedido espera o dono do DG Claw. Ele decide em Sessões.');
    }
    // O runner não tem campo de versão na decisão: a conversa principal da prova é conferida de novo logo antes do envio.
    const confere = ehColab(sessao) ? async () => {
      const agora = await runner.estado(agente, TETO_LISTA);
      if (!agora.ok) return semRunner(agente, agora.erro);
      if (agora.estado.codexHome || agora.estado.sessionId !== principal.sessionId) return erro(409, 'A conversa principal do agente mudou durante a conferência. Atualize a lista.');
      if (envios.cardTocado(agente.slug, id)) return erro(409, 'Este card recebeu outra entrada durante a conferência, e agora só o dono decide.');
      return null;
    } : null;
    const r = await conversa.permissao(Object.assign({}, agente, { agente_id: id }), decisao, p.toolUseId, pedido, vale, confere);
    if (r.sessaoVelha) return r;
    log(r.status === 200 ? 'info' : 'aviso', `Pedido de card ${id} de ${agente.slug}: ${sessao.usuario} mandou ${decisao}, resposta ${r.status}.`);
    return r;
  }

  return { esperando, principalDe, autorDoCard, lista, decidir };
}

module.exports = { criarPermissaoCard, marcaDoPedido, RX_CARD };

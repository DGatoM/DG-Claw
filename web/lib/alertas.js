// Estado dos lembretes de mensagem, isolado pelo workspace e pela conversa.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { gravaArquivoSeguro } = require('./grava-seguro');

// Marcas que o agente põe no começo do texto. Os dois nomes antigos (ENTREGA e PEDIDO) continuam valendo.
const MARCAS = ['resultado', 'precisa_de_voce'];
const ALERTA_DA_MARCA = { resultado: 'entrega', precisa_de_voce: 'pedido' };
const PREFIXO_MARCA = /^\[(RESULTADO|PRECISA[ _]DE[ _]VOC[EÊ]|ENTREGA|PEDIDO)\](?:\s+|$)/;

function marcaDoRotulo(rotulo) {
  return rotulo === 'RESULTADO' || rotulo === 'ENTREGA' ? 'resultado' : 'precisa_de_voce';
}

/** Chave estável de uma mensagem marcada: serve de id do alerta e da sobreposição (marcação retroativa). */
function chaveDaMensagem(conversa, m, comId = false) {
  const partes = [conversa, m.ep, m.origin, m.via];
  if (comId) partes.push(m.id);
  return crypto.createHash('sha256').update(JSON.stringify(partes)).digest('hex').slice(0, 24);
}

function marcar(m) {
  if (!aceitaMarca(m)) return m;
  const tag = PREFIXO_MARCA.exec(m.text || '');
  if (!tag) return m;
  const marca = marcaDoRotulo(tag[1]);
  return { ...m, text: m.text.slice(tag[0].length), marca, alerta: ALERTA_DA_MARCA[marca] };
}

/** Mensagem que aceita marca: nada do dono, de comando de barra nem aviso de sistema. */
const aceitaMarca = (m) => m.origin !== 'dono' && m.origin !== 'comando' && !m.sistema;

/**
 * Aplica a sobreposição (marcação retroativa) por cima do que o prefixo já marcou. A sobreposição vence,
 * e `null` tira até a marca que veio do prefixo. Sem nada a aplicar devolve a MESMA lista (os consumidores comparam por identidade).
 */
function aplicarMarcas(conversa, msgs, marcas) {
  if (!marcas || !marcas.itens.size) return msgs;
  let mudou = false;
  const saida = msgs.map((m) => {
    if (!aceitaMarca(m)) return m;
    const ov = marcas.itens.get(chaveDaMensagem(marcas.escopo, m, true));
    if (!ov || (ov.marca || null) === (m.marca || null)) return m;
    mudou = true;
    const nova = { ...m, marca: ov.marca };
    if (ov.marca) nova.alerta = ALERTA_DA_MARCA[ov.marca];
    else delete nova.alerta;
    return nova;
  });
  return mudou ? saida : msgs;
}

/**
 * O que o alerta guarda: o suficiente para mostrar a mensagem. Do anexo ficam só o tipo e o nome, sem id, caminho
 * nem URL: o arquivo abre apenas enquanto a mensagem está na conversa.
 */
function paraGuardar(m) {
  if (!m.media) return m;
  return { ...m, media: { kind: m.media.kind, nome: m.media.nome, disponivel: false } };
}

// Cache da sobreposição por arquivo, validado pelo stat: a thread é lida várias vezes por segundo.
const cacheMarcas = new Map();

function criarAlertas(arquivo, conversa, instancia = null) {
  const escopo = JSON.stringify([instancia, conversa]);
  const pertence = a => a.conversa === conversa && (a.instancia || null) === instancia;
  function ler() {
    try {
      const d = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
      if (d.versao !== 1 || !Array.isArray(d.itens)) throw new Error('formato inválido');
      return d;
    } catch (e) {
      if (e.code === 'ENOENT') return { versao: 1, itens: [] };
      throw new Error(`Não consegui ler os alertas em ${arquivo}: ${e.message}. Preserve o arquivo e confira o backup.`);
    }
  }
  function salvar(d) {
    const pasta = path.dirname(arquivo);
    try {
      fs.mkdirSync(pasta, { recursive: true, mode: 0o700 });
      gravaArquivoSeguro(arquivo, JSON.stringify(d), { raiz: pasta, modo: 0o600 });
    } catch (e) {
      throw new Error(`Não consegui guardar os alertas em ${arquivo}: ${e.message}. Confira espaço e permissões e tente novamente.`);
    }
  }
  function observar(mensagens, fontes = new Map(), ambiguas = new Set()) {
    const marcadas = mensagens.filter(m => m.alerta);
    if (!marcadas.length) return;
    const d = ler();
    let mudou = false;
    const conhecidos = new Map(d.itens.filter(pertence).map(a => [a.mensagem.id, a]));
    const legados = new Map(d.itens.filter(a => !a.instancia && a.conversa === conversa).map(a => [a.mensagem.id, a]));
    for (const m of marcadas) {
      const fonte = fontes.get(m.id) || null;
      let antigo = conhecidos.get(m.id) || legados.get(m.id);
      if (!antigo && m.editada && fonte) {
        const anteriores = d.itens.filter(a => pertence(a) && a.fonte === fonte && a.mensagem.ep === m.ep
          && a.mensagem.via === m.via && a.mensagem.origin === m.origin);
        if (anteriores.length === 1 && !mensagens.some(x => x.id === anteriores[0].mensagem.id)) antigo = anteriores[0];
      }
      if (!antigo) {
        d.itens.push({ id: chaveDaMensagem(escopo, m, true), conversa, instancia, fonte, tipo: m.alerta, mensagem: paraGuardar(m), vistoEm: null, ...(ambiguas.has(m.id) ? { ambigua: true } : {}) });
        mudou = true;
      } else {
        const nova = paraGuardar(m);
        // A sessão de origem é gravada uma vez. A mesma mensagem lida de outra sessão (histórico copiado) fica ambígua,
        // e a citação dela é recusada: trocar a origem levaria a quarentena a conferir a sessão errada.
        const trocou = !!(antigo.fonte && fonte && antigo.fonte !== fonte);
        const origem = antigo.fonte || fonte;
        const ficouAmbigua = (trocou || ambiguas.has(m.id)) && !antigo.ambigua;
        if (!pertence(antigo) || antigo.fonte !== origem || ficouAmbigua || JSON.stringify(antigo.mensagem) !== JSON.stringify(nova)) {
          // Só migra um alerta antigo depois de encontrar seu ID no transcript atual.
          Object.assign(antigo, { instancia, fonte: origem, mensagem: nova, tipo: m.alerta });
          if (ficouAmbigua) antigo.ambigua = true;
          mudou = true;
        }
      }
    }
    if (mudou) salvar(d);
  }
  function recuperarLegados(mensagens, sessao) {
    const d = ler();
    const fontes = new Map(mensagens.filter(m => m.alerta).map(m => [m.id, m]));
    let recuperados = 0;
    for (const a of d.itens) {
      if (a.instancia || a.conversa !== conversa) continue;
      const m = fontes.get(a.mensagem.id);
      if (!m || m.ep !== a.mensagem.ep || m.origin !== a.mensagem.origin || m.via !== a.mensagem.via) continue;
      Object.assign(a, { instancia, fonte: sessao, mensagem: paraGuardar(m), tipo: m.alerta });
      recuperados++;
    }
    if (recuperados) salvar(d);
    return recuperados;
  }
  function listar() {
    return ler().itens.filter(a => pertence(a) && !a.vistoEm)
      .map(a => ({ id: a.id, mensagem_id: a.mensagem.id, tipo: a.tipo, ep: a.mensagem.ep }));
  }
  function guardadas() {
    return ler().itens.filter(pertence).map(a => ({
      ...paraGuardar(a.mensagem), marca: a.tipo === 'entrega' ? 'resultado' : 'precisa_de_voce', alerta: a.tipo,
    }));
  }
  function mensagem(id) {
    const m = ler().itens.find(a => pertence(a) && a.id === id)?.mensagem;
    return m ? paraGuardar(m) : null;
  }
  function reconhecer(id) {
    const d = ler(), a = d.itens.find(a => pertence(a) && a.id === id);
    if (!a) return false;
    if (!a.vistoEm) { a.vistoEm = new Date().toISOString(); salvar(d); }
    return true;
  }
  // ── sobreposição das marcas (PATCH .../marca) ─────────────────────────────
  function marcas() {
    let st;
    try { st = fs.statSync(arquivo); } catch (e) {
      if (e.code === 'ENOENT') return { chave: 0, itens: new Map() };
      throw e;
    }
    const stat = `${st.ino}|${st.size}|${st.mtimeMs}`;
    const anterior = cacheMarcas.get(arquivo);
    if (anterior && anterior.stat === stat && anterior.escopo === escopo) return anterior;
    const d = ler();
    const itens = new Map(Object.entries(d.marcas || {}).filter(([, v]) => v?.escopo === escopo));
    if ([...itens.values()].some(v => !v || (v.marca !== null && !MARCAS.includes(v.marca)))) {
      throw new Error('O arquivo de alertas contém uma marca inválida. Preserve o arquivo e confira o backup.');
    }
    const lido = { stat, escopo, chave: JSON.stringify([escopo, d.revisaoMarcas || 0]), itens };
    cacheMarcas.set(arquivo, lido);
    return lido;
  }
  /** Uma única troca de arquivo publica a marca e o aviso correspondente. */
  function marcarMensagem(m, marca, fonte = null) {
    const id = chaveDaMensagem(escopo, m, true);
    const d = ler();
    const anterior = d.marcas && d.marcas[id];
    if (anterior?.escopo === escopo && anterior.marca === marca) return;
    d.marcas = { ...d.marcas, [id]: { marca, escopo } };
    d.revisaoMarcas = (d.revisaoMarcas || 0) + 1;
    const alertaAnterior = d.itens.find(a => pertence(a) && a.mensagem.id === m.id);
    // A origem fica também na marca: desmarcar apaga o alerta, e a citação continua precisando dela.
    const guardada = alertaAnterior?.fonte || anterior?.fonte;
    const origem = guardada || fonte || null;
    const ambigua = !!(alertaAnterior?.ambigua || anterior?.ambigua || (guardada && fonte && guardada !== fonte));
    Object.assign(d.marcas[id], { mensagem_id: m.id, fonte: origem, ambigua });
    d.itens = d.itens.filter(a => a !== alertaAnterior);
    if (marca) {
      const tipo = ALERTA_DA_MARCA[marca];
      d.itens.push({ id: alertaAnterior?.id || id, conversa, instancia, fonte: origem, tipo, mensagem: paraGuardar({ ...m, marca, alerta: tipo }), vistoEm: null, ...(ambigua ? { ambigua: true } : {}) });
    }
    salvar(d);
  }
  /** O alerta e a marca da mensagem: qualquer um dos dois guarda de que sessão ela veio. */
  function origens(id) {
    const d = ler();
    return [d.itens.find(a => pertence(a) && a.mensagem.id === id),
      Object.values(d.marcas || {}).find(v => v?.escopo === escopo && v.mensagem_id === id)].filter(Boolean);
  }
  return { observar, recuperarLegados, listar, mensagem, reconhecer, marcas, marcarMensagem, guardadas,
    fonteDe: id => origens(id).find(o => o.fonte)?.fonte,
    ambiguaDe: id => origens(id).some(o => o.ambigua) };
}

/** Acha a mensagem pelo ep (tolerância de 1 ms). Com mais de uma no mesmo instante, vale a de mesmo id; sem id igual, nenhuma. */
function achaMensagem(msgs, ep, id) {
  return msgs.find(x => x.id === id && Math.abs(x.ep - ep) < 0.001) || null;
}

module.exports = { achaMensagem, marcar, criarAlertas, aplicarMarcas, aceitaMarca, chaveDaMensagem, MARCAS };

// Estado dos lembretes de mensagem, isolado pelo workspace e pela conversa.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Marcas que o agente põe no começo do texto. Os dois nomes antigos (ENTREGA e PEDIDO) continuam valendo.
const MARCAS = ['resultado', 'precisa_de_voce'];
const ALERTA_DA_MARCA = { resultado: 'entrega', precisa_de_voce: 'pedido' };
const PREFIXO_MARCA = /^\[(RESULTADO|PRECISA[ _]DE[ _]VOC[EÊ]|ENTREGA|PEDIDO)\](?:\s+|$)/;

/** Mensagem que aceita marca: nada do dono, de comando de barra nem aviso de sistema. */
const aceitaMarca = (m) => m.origin !== 'dono' && m.origin !== 'comando' && !m.sistema;

function marcar(m) {
  if (!aceitaMarca(m)) return m;
  const tag = PREFIXO_MARCA.exec(m.text || '');
  if (!tag) return m;
  const marca = tag[1] === 'RESULTADO' || tag[1] === 'ENTREGA' ? 'resultado' : 'precisa_de_voce';
  return { ...m, text: m.text.slice(tag[0].length), marca, alerta: ALERTA_DA_MARCA[marca] };
}

/**
 * Aplica a sobreposição (marcação retroativa) por cima do que o prefixo já marcou. A sobreposição vence,
 * e `null` tira até a marca que veio do prefixo. Sem nada a aplicar devolve a MESMA lista (os consumidores comparam por identidade).
 */
function aplicarMarcas(msgs, marcas) {
  if (!marcas.itens.size) return msgs;
  let mudou = false;
  const saida = msgs.map((m) => {
    if (!aceitaMarca(m) || !marcas.itens.has(m.id)) return m;
    const marca = marcas.itens.get(m.id);
    if (marca === (m.marca || null)) return m;
    mudou = true;
    const nova = { ...m, marca };
    if (marca) nova.alerta = ALERTA_DA_MARCA[marca];
    else delete nova.alerta;
    return nova;
  });
  return mudou ? saida : msgs;
}

function criarAlertas(arquivo, conversa) {
  const idDoAlerta = m => crypto.createHash('sha256').update(JSON.stringify([conversa, m.ep, m.origin, m.via])).digest('hex').slice(0, 24);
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
    fs.mkdirSync(path.dirname(arquivo), { recursive: true });
    const tmp = arquivo + '.' + process.pid + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(d), { mode: 0o600 });
      fs.renameSync(tmp, arquivo);
    } catch (e) {
      throw new Error(`Não consegui guardar os alertas em ${arquivo}: ${e.message}. Confira espaço e permissões e tente novamente.`);
    }
  }
  function observar(mensagens) {
    const marcadas = mensagens.filter(m => m.alerta);
    if (!marcadas.length) return;
    const d = ler();
    let mudou = false;
    const porId = new Map(d.itens.filter(a => a.conversa === conversa).map(a => [a.id, a]));
    for (const m of marcadas) {
      const id = idDoAlerta(m);
      const antigo = porId.get(id);
      if (!antigo) {
        const item = { id, conversa, tipo: m.alerta, mensagem: m, vistoEm: null };
        d.itens.push(item); porId.set(id, item); mudou = true;
      } else if (JSON.stringify(antigo.mensagem) !== JSON.stringify(m)) {
        antigo.mensagem = m; antigo.tipo = m.alerta; mudou = true;
      }
    }
    if (mudou) salvar(d);
  }
  function listar() {
    return ler().itens.filter(a => a.conversa === conversa && !a.vistoEm)
      .map(a => ({ id: a.id, mensagem_id: a.mensagem.id, tipo: a.tipo, ep: a.mensagem.ep }));
  }
  function mensagem(id) {
    return ler().itens.find(a => a.conversa === conversa && a.id === id)?.mensagem || null;
  }
  function reconhecer(id) {
    const d = ler(), a = d.itens.find(a => a.conversa === conversa && a.id === id);
    if (!a) return false;
    if (!a.vistoEm) { a.vistoEm = new Date().toISOString(); salvar(d); }
    return true;
  }
  // ── sobreposição das marcas (PATCH .../marca), pelo id da mensagem dentro da conversa ──
  function marcas() {
    const d = ler();
    const itens = new Map(Object.entries(d.marcas?.[conversa] || {}));
    if ([...itens.values()].some(v => v !== null && !MARCAS.includes(v))) {
      throw new Error('O arquivo de alertas contém uma marca inválida. Preserve o arquivo e confira o backup.');
    }
    return { chave: itens.size ? JSON.stringify([conversa, ...itens]) : 0, itens };
  }
  /** Uma única troca de arquivo publica a marca e o aviso correspondente. */
  function marcarMensagem(m, marca) {
    const d = ler();
    if (d.marcas?.[conversa]?.[m.id] === marca) return;
    d.marcas = { ...d.marcas, [conversa]: { ...d.marcas?.[conversa], [m.id]: marca } };
    const id = idDoAlerta(m);
    const antigo = d.itens.find(a => a.conversa === conversa && a.id === id);
    if (marca) {
      const tipo = ALERTA_DA_MARCA[marca];
      const item = { id, conversa, tipo, mensagem: { ...m, marca, alerta: tipo }, vistoEm: null };
      if (!antigo) d.itens.push(item);
      else Object.assign(antigo, item, { vistoEm: antigo.mensagem.id === m.id && antigo.tipo === tipo ? antigo.vistoEm : null });
    } else {
      d.itens = d.itens.filter(a => !(a.conversa === conversa && a.mensagem.id === m.id));
    }
    salvar(d);
  }
  return { observar, listar, mensagem, reconhecer, marcas, marcarMensagem };
}

module.exports = { marcar, criarAlertas, aplicarMarcas, aceitaMarca, MARCAS };

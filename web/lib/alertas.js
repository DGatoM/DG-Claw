// Estado dos lembretes de mensagem, isolado pelo workspace e pela conversa.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Marcas que o agente põe no começo do texto. Os dois nomes antigos (ENTREGA e PEDIDO) continuam valendo.
const MARCAS = ['resultado', 'precisa_de_voce'];
const ALERTA_DA_MARCA = { resultado: 'entrega', precisa_de_voce: 'pedido' };
const PREFIXO_MARCA = /^\[(RESULTADO|PRECISA[ _]DE[ _]VOC[EÊ]|ENTREGA|PEDIDO)\](?:\s+|$)/;

function marcaDoRotulo(rotulo) {
  return rotulo === 'RESULTADO' || rotulo === 'ENTREGA' ? 'resultado' : 'precisa_de_voce';
}

/** Chave estável de uma mensagem marcada: serve de id do alerta e da sobreposição (marcação retroativa). */
function chaveDaMensagem(conversa, m) {
  return crypto.createHash('sha256').update(JSON.stringify([conversa, m.ep, m.origin, m.via])).digest('hex').slice(0, 24);
}

function marcar(m) {
  if (m.origin === 'dono' || m.origin === 'comando') return m;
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
    const ov = marcas.itens.get(chaveDaMensagem(conversa, m));
    if (!ov || (ov.marca || null) === (m.marca || null)) return m;
    mudou = true;
    const { alerta, ...resto } = m;
    return ov.marca ? { ...resto, marca: ov.marca, alerta: ALERTA_DA_MARCA[ov.marca] } : { ...resto, marca: null };
  });
  return mudou ? saida : msgs;
}

// Cache da sobreposição por arquivo, validado pelo stat: a thread é lida várias vezes por segundo.
const cacheMarcas = new Map();

function criarAlertas(arquivo, conversa) {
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
      const id = chaveDaMensagem(conversa, m);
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
  // ── sobreposição das marcas (PATCH .../marca) ─────────────────────────────
  const arquivoMarcas = arquivo.replace(/\.json$/, '') + '.marcas.json';
  function lerMarcas() {
    let st;
    try { st = fs.statSync(arquivoMarcas); } catch (e) {
      if (e.code === 'ENOENT') return { chave: 'ausente', itens: new Map() };
      throw new Error(`Não consegui ler as marcas em ${arquivoMarcas}: ${e.message}. Confira as permissões da pasta.`);
    }
    const chave = `${st.ino}|${st.size}|${st.mtimeMs}`;
    const guardado = cacheMarcas.get(arquivoMarcas);
    if (guardado && guardado.chave === chave) return guardado;
    let itens;
    try {
      const d = JSON.parse(fs.readFileSync(arquivoMarcas, 'utf8'));
      if (d.versao !== 1 || !d.itens || typeof d.itens !== 'object' || Array.isArray(d.itens)) throw new Error('formato inválido');
      itens = new Map(Object.entries(d.itens).filter(([, v]) => v && (v.marca === null || MARCAS.includes(v.marca))));
    } catch (e) {
      throw new Error(`Não consegui ler as marcas em ${arquivoMarcas}: ${e.message}. Preserve o arquivo e confira o backup.`);
    }
    const lido = { chave, itens };
    cacheMarcas.set(arquivoMarcas, lido);
    return lido;
  }
  function salvarMarcas(itens) {
    fs.mkdirSync(path.dirname(arquivoMarcas), { recursive: true });
    const tmp = arquivoMarcas + '.' + process.pid + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify({ versao: 1, itens: Object.fromEntries(itens) }), { mode: 0o600 });
      fs.renameSync(tmp, arquivoMarcas);
    } catch (e) {
      throw new Error(`Não consegui guardar as marcas em ${arquivoMarcas}: ${e.message}. Confira espaço e permissões e tente novamente.`);
    }
  }
  /** Grava a marca (ou `null`, que tira inclusive a do prefixo) de uma mensagem e acerta o alerta dela. */
  function marcarMensagem(m, marca) {
    const itens = new Map(lerMarcas().itens);
    itens.set(chaveDaMensagem(conversa, m), { ep: m.ep, marca });
    salvarMarcas(itens);
    // Mesmo que a marca mude de tipo, o alerta vira novo e não visto; desmarcar apaga o item inteiro.
    const d = ler(), id = chaveDaMensagem(conversa, m);
    const antes = d.itens.length;
    d.itens = d.itens.filter((a) => !(a.conversa === conversa && a.id === id));
    if (marca) {
      const final = aplicarMarcas(conversa, [m], { itens })[0];
      d.itens.push({ id, conversa, tipo: final.alerta, mensagem: final, vistoEm: null });
      salvar(d);
    } else if (d.itens.length !== antes) salvar(d);
  }
  function marcas() { return lerMarcas(); }
  return { observar, listar, mensagem, reconhecer, marcas, marcarMensagem };
}

/** Acha a mensagem pelo ep (tolerância de 1 ms). Com mais de uma no mesmo instante, vale a de mesmo id; sem id igual, nenhuma. */
function achaMensagem(msgs, ep, id) {
  const candidatas = msgs.filter((x) => Math.abs(x.ep - ep) < 0.001);
  if (candidatas.length === 1) return candidatas[0];
  return candidatas.find((x) => x.id === id) || null;
}

module.exports = { achaMensagem, marcar, criarAlertas, aplicarMarcas, aceitaMarca, chaveDaMensagem, MARCAS };

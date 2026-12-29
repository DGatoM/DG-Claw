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

/**
 * `dono` é quem lê. Aviso gravado sem instância (versão anterior) não diz de qual agente de mesmo nome ele é: fica
 * no arquivo e só o dono o vê. Os demais veem apenas os da instância atual.
 */
function criarAlertas(arquivo, conversa, instancia = null, dono = false) {
  const escopo = JSON.stringify([instancia, conversa]);
  const daInstancia = a => a.conversa === conversa && (a.instancia || null) === instancia;
  const antigoSemInstancia = a => a.conversa === conversa && !a.instancia;
  function visiveis(d) {
    if (!instancia) return dono ? d.itens.filter(daInstancia) : [];
    const atuais = d.itens.filter(daInstancia);
    if (!dono) return atuais;
    const repetidas = new Set(atuais.map(a => a.mensagem.id));
    return [...atuais, ...d.itens.filter(a => antigoSemInstancia(a) && !repetidas.has(a.mensagem.id))];
  }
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
  function observar(mensagens) {
    const marcadas = mensagens.filter(m => m.alerta);
    if (!marcadas.length) return;
    const d = ler();
    let mudou = false;
    const conhecidos = new Map(d.itens.filter(daInstancia).map(a => [a.mensagem.id, a]));
    for (const m of marcadas) {
      let antigo = conhecidos.get(m.id);
      if (!antigo && m.editada) {
        const anteriores = d.itens.filter(a => daInstancia(a) && a.mensagem.ep === m.ep
          && a.mensagem.via === m.via && a.mensagem.origin === m.origin);
        if (anteriores.length === 1 && !mensagens.some(x => x.id === anteriores[0].mensagem.id)) antigo = anteriores[0];
      }
      if (!antigo) {
        // A mensagem está na conversa desta instância: o aviso dela é desta instância, e o que já foi visto continua visto.
        const vistoEm = d.itens.find(a => antigoSemInstancia(a) && a.mensagem.id === m.id)?.vistoEm || null;
        d.itens.push({ id: chaveDaMensagem(escopo, m, true), conversa, instancia, tipo: m.alerta, mensagem: paraGuardar(m), vistoEm });
        mudou = true;
      } else {
        const nova = paraGuardar(m);
        if (JSON.stringify(antigo.mensagem) !== JSON.stringify(nova)) {
          Object.assign(antigo, { mensagem: nova, tipo: m.alerta });
          mudou = true;
        }
      }
    }
    if (mudou) salvar(d);
  }
  function listar() {
    return visiveis(ler()).filter(a => !a.vistoEm)
      .map(a => ({ id: a.id, mensagem_id: a.mensagem.id, tipo: a.tipo, ep: a.mensagem.ep }));
  }
  function guardadas() {
    return visiveis(ler()).map(a => ({
      ...paraGuardar(a.mensagem), marca: a.tipo === 'entrega' ? 'resultado' : 'precisa_de_voce', alerta: a.tipo,
    }));
  }
  function mensagem(id) {
    const m = visiveis(ler()).find(a => a.id === id)?.mensagem;
    return m ? paraGuardar(m) : null;
  }
  function reconhecer(id) {
    const d = ler(), a = visiveis(d).find(a => a.id === id);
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
  function marcarMensagem(m, marca) {
    const id = chaveDaMensagem(escopo, m, true);
    const d = ler();
    const anterior = d.marcas && d.marcas[id];
    if (anterior?.escopo === escopo && anterior.marca === marca) return;
    d.marcas = { ...d.marcas, [id]: { marca, escopo } };
    d.revisaoMarcas = (d.revisaoMarcas || 0) + 1;
    const mesmas = d.itens.filter(a => (daInstancia(a) || antigoSemInstancia(a)) && a.mensagem.id === m.id);
    const alertaAnterior = mesmas.find(daInstancia) || mesmas[0];
    d.itens = d.itens.filter(a => !mesmas.includes(a));
    if (marca) {
      const tipo = ALERTA_DA_MARCA[marca];
      d.itens.push({ id: alertaAnterior?.id || id, conversa, instancia: alertaAnterior ? alertaAnterior.instancia || null : instancia, tipo, mensagem: paraGuardar({ ...m, marca, alerta: tipo }), vistoEm: null });
    }
    salvar(d);
  }
  return { observar, listar, mensagem, reconhecer, marcas, marcarMensagem, guardadas };
}

/** Acha a mensagem pelo ep (tolerância de 1 ms). Com mais de uma no mesmo instante, vale a de mesmo id; sem id igual, nenhuma. */
function achaMensagem(msgs, ep, id) {
  return msgs.find(x => x.id === id && Math.abs(x.ep - ep) < 0.001) || null;
}

module.exports = { achaMensagem, marcar, criarAlertas, aplicarMarcas, aceitaMarca, chaveDaMensagem, MARCAS };

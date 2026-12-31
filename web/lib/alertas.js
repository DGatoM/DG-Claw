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
      const id = crypto.createHash('sha256').update(JSON.stringify([conversa, m.ep, m.origin, m.via])).digest('hex').slice(0, 24);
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
  return { observar, listar, mensagem, reconhecer };
}

// ── marcas feitas à mão (PATCH .../marca) ─────────────────────────────────
// Só a referência (id da mensagem, instância do agente, marca e hora), nunca o texto: ele é sempre lido da conversa.
const emMemoria = new Map(); // arquivo -> { selo, lista, porInstancia, erro }
const SEM_MARCAS = { itens: new Map(), chave: 0 };
const entradaValida = e => !!e && typeof e === 'object' && typeof e.id === 'string' && !!e.id
  && typeof e.instancia === 'string' && !!e.instancia && typeof e.em === 'string' && (e.marca === null || MARCAS.includes(e.marca));

function criarMarcas(arquivo, instancia, log) {
  const falha = (motivo) => new Error(`Não consegui ler as marcas em ${arquivo}: ${motivo}. Preserve o arquivo e confira o backup.`);
  const selo = () => { const st = fs.statSync(arquivo); return `${st.mtimeMs}:${st.size}`; };

  /** Só relê quando mtime ou tamanho mudam. Falha de acesso não é guardada: consertar a permissão não muda o mtime. */
  function carregar() {
    let atual; let texto;
    try {
      atual = selo();
      const guardado = emMemoria.get(arquivo);
      if (guardado && guardado.selo === atual) {
        if (guardado.erro) throw guardado.erro;
        return guardado;
      }
      texto = fs.readFileSync(arquivo, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') { emMemoria.delete(arquivo); return { lista: [], porInstancia: new Map() }; }
      throw e.code ? falha(e.code) : e;
    }
    let d;
    try {
      d = JSON.parse(texto);
      if (!d || d.versao !== 1 || !Array.isArray(d.itens)) throw new Error('formato inválido');
    } catch (e) {
      // Sem o texto do JSON.parse, que cita um pedaço do arquivo.
      const erro = falha(e instanceof SyntaxError ? 'o JSON está quebrado' : e.message);
      emMemoria.set(arquivo, { selo: atual, erro });
      throw erro;
    }
    const lista = d.itens.filter(entradaValida);
    if (lista.length !== d.itens.length) {
      const ruins = d.itens.map((e, i) => (entradaValida(e) ? null : i)).filter(i => i !== null);
      if (log) log('erro', `Marcas em ${arquivo}: descartei ${ruins.length} entrada(s) inválida(s), nas posições ${ruins.slice(0, 10).join(', ')}. As outras continuam valendo; confira o backup se faltar alguma marca.`);
    }
    const novo = { selo: atual, lista, porInstancia: new Map() };
    emMemoria.set(arquivo, novo);
    return novo;
  }

  /** { itens: Map(id da mensagem -> marca ou null), chave } desta instância. A chave muda quando o conteúdo muda. */
  function ler() {
    const d = carregar();
    if (!instancia) return SEM_MARCAS;
    let r = d.porInstancia.get(instancia);
    if (!r) {
      const itens = new Map(d.lista.filter(e => e.instancia === instancia).map(e => [e.id, e.marca]));
      r = itens.size ? { itens, chave: crypto.createHash('sha256').update(JSON.stringify([instancia, ...itens])).digest('hex') } : SEM_MARCAS;
      d.porInstancia.set(instancia, r);
    }
    return r;
  }

  function gravar(id, marca) {
    if (!instancia) throw new Error('Não consegui identificar a instância do agente (falta "instancia" ou a casa dele). Peça ao Admin para conferir o registro de agentes.');
    const d = carregar();
    const mesma = e => e.id === id && e.instancia === instancia;
    if (d.lista.some(e => mesma(e) && e.marca === marca)) return;
    const lista = [...d.lista.filter(e => !mesma(e)), { id, instancia, marca, em: new Date().toISOString() }];
    const tmp = arquivo + '.' + process.pid + '.tmp';
    try {
      fs.mkdirSync(path.dirname(arquivo), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({ versao: 1, itens: lista }), { mode: 0o600 });
      fs.renameSync(tmp, arquivo);
    } catch (e) {
      throw new Error(`Não consegui guardar a marca em ${arquivo}: ${e.message}. Confira espaço e permissões e tente novamente.`);
    }
    emMemoria.set(arquivo, { selo: selo(), lista, porInstancia: new Map() });
  }
  return { ler, gravar };
}

/** A pilha é a dos avisos automáticos; a marca feita à mão só esconde ou troca o tipo do que já está nela. */
function filtrarAvisos(avisos, marcas) {
  return avisos.flatMap((a) => {
    if (!marcas.itens.has(a.mensagem_id)) return [a];
    const marca = marcas.itens.get(a.mensagem_id);
    return marca ? [{ ...a, tipo: ALERTA_DA_MARCA[marca] }] : [];
  });
}

module.exports = { marcar, criarAlertas, criarMarcas, filtrarAvisos, aplicarMarcas, aceitaMarca, MARCAS };

// Adaptador da Z-API (https://developer.z-api.io/message/send-text): manda UM texto por chamada.
// Quem decide se pode mandar, e quando, e o envio-seguro.mjs; aqui so se fala com a Z-API.
//
// Dois provedores, escolhidos por `provedor`:
//   classica (padrao): api.z-api.io, autenticacao pelo header Client-Token da conta.
//   omni: contas novas da Z-API caem na Z-API Omni. O envio usa a camada de compatibilidade
//     (zapi.omni.z-api.io, mesmo caminho /instances/{id}/token/{t}/...) e a autenticacao e o header
//     Authorization: Bearer com a Chave de API do workspace. Na Omni o Client-Token nao existe e nunca e enviado.
//
// Credenciais (nunca no log, nunca no erro): instancia, token da instancia e Client-Token da conta (classica)
// ou a Chave de API da Omni (omni).
//
// Na Omni, HTTP 200 no envio so quer dizer "aceito pela fila", nao "entregue": o id devolvido prova que a
// Omni recebeu o pedido, e nao que o WhatsApp entregou a mensagem.
import { idDeGrupoValido, limparNome } from './grupos.mjs';

const BASE_CLASSICA = 'https://api.z-api.io';
const BASE_OMNI_COMPAT = 'https://zapi.omni.z-api.io';
const BASE_OMNI_NATIVA = 'https://api.omni.z-api.io';

export const PROVEDORES = ['classica', 'omni'];

const ONDE_ACHAR_OMNI = 'a Chave de API fica no painel da Omni, em Administracao > Seguranca > Credenciais da API';

export function criarAdaptadorZapi({ provedor = 'classica', instancia, token, clientToken, omniSecret, fetchImpl = globalThis.fetch, timeoutMs = 30000 }) {
  if (!PROVEDORES.includes(provedor)) {
    throw new Error('o valor de ZAPI_PROVEDOR nao existe; use "classica" ou "omni"');
  }
  const omni = provedor === 'omni';
  const exigidas = omni
    ? [['ZAPI_INSTANCE', instancia], ['ZAPI_TOKEN', token], ['ZAPI_OMNI_SECRET', omniSecret]]
    : [['ZAPI_INSTANCE', instancia], ['ZAPI_TOKEN', token], ['ZAPI_CLIENT_TOKEN', clientToken]];
  for (const [nome, v] of exigidas) {
    if (typeof v !== 'string' || !v.trim()) {
      throw new Error(omni
        ? `falta ${nome}; no modo omni guarde no cofre do agente ZAPI_INSTANCE, ZAPI_TOKEN e ZAPI_OMNI_SECRET (${ONDE_ACHAR_OMNI}); na Omni nao existe Client-Token`
        : `falta ${nome}; guarde as tres chaves da Z-API no cofre do agente (ZAPI_INSTANCE, ZAPI_TOKEN, ZAPI_CLIENT_TOKEN)`);
    }
  }
  // O token vai no caminho da URL, entao nada que volte daqui pode conter a URL nem o token.
  // Na omni o Client-Token nao e usado, mas se existir no ambiente tambem nao pode vazar.
  const limpar = (s) => [token, clientToken, omniSecret, instancia]
    .filter((v) => typeof v === 'string' && v)
    .reduce((t, v) => t.split(v).join('***'), String(s))
    .replace(/\s+/g, ' ').slice(0, 300);

  // Grupos: a rota compat `groups` na Omni e atendida no WhatsApp Web, entao segue pela mesma base de envio.
  const raiz = `${omni ? BASE_OMNI_COMPAT : BASE_CLASSICA}/instances/${encodeURIComponent(instancia)}/token/${encodeURIComponent(token)}`;
  const cabecalhos = omni
    ? { Authorization: `Bearer ${omniSecret}`, 'Content-Type': 'application/json' }
    : { 'Client-Token': clientToken, 'Content-Type': 'application/json' };
  const nomeApi = omni ? 'a Z-API Omni' : 'a Z-API';

  // Erros 422 da Omni que valem uma orientacao propria. So no modo omni: a classica mantem a mensagem de sempre.
  function traduzirOmni(status, motivoBruto) {
    if (status !== 422) return null;
    const m = String(motivoBruto).toLowerCase();
    if (m.includes('failed to send message: channel is disconnected')) return 'WhatsApp desconectado, reconecte pelo painel da Omni';
    if (m.includes('instance middleware is not meta_whatsapp') || m.includes('this channel does not support')) return 'recurso nao existe no WhatsApp Web da Omni';
    if (m.includes('need_sign_zapi') || m.includes('signature required')) return 'ative a assinatura do canal no painel da Omni';
    return null;
  }

  /** Chama a Z-API (ou a Omni) e devolve o corpo JSON; erro sai em portugues e sem credencial. */
  // `textoFixo`: o erro so leva texto escrito aqui (nunca texto vindo da rede). Usado no status, que o Admin root le.
  async function chamarUrl(url, init, oQue, textoFixo = false) {
    let resp;
    try {
      resp = await fetchImpl(url, { ...init, headers: cabecalhos, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      throw new Error(textoFixo
        ? `nao consegui falar com ${nomeApi} (sem resposta)`
        : `nao consegui falar com ${nomeApi} (${limpar(e && e.message ? e.message : e)})`);
    }
    let corpo = null;
    try { corpo = await resp.json(); } catch { /* corpo nao e JSON */ }
    if (!resp.ok && textoFixo) {
      const fixo = resp.status === 401 || resp.status === 403 ? 'credencial recusada' : null;
      throw new Error(`${nomeApi} recusou ${oQue} (HTTP ${Number(resp.status) || 0}${fixo ? `: ${fixo}` : ''})`);
    }
    if (!resp.ok) {
      // `error` pode vir como objeto (ex.: NEED_SIGN_ZAPI da Omni); so os campos de texto entram no motivo.
      const textos = corpo && !Array.isArray(corpo) && typeof corpo === 'object'
        ? [corpo.error, corpo.message].filter((v) => typeof v === 'string' && v)
        : [];
      const bruto = textos.length ? textos.join(' | ') : null;
      const orientacao = omni && bruto ? traduzirOmni(resp.status, bruto) : null;
      const motivo = orientacao || (bruto ? limpar(bruto) : 'sem detalhe');
      throw new Error(`${nomeApi} recusou ${oQue} (HTTP ${resp.status}: ${motivo})`);
    }
    return corpo;
  }
  const chamar = (caminho, init, oQue) => chamarUrl(`${raiz}/${caminho}`, init, oQue);

  /**
   * `destino`: um numero (texto; so os digitos vao) ou { tipo: 'numero' | 'grupo', valor }.
   * O ID de grupo vai intacto no campo phone (a Z-API aceita o ID do grupo ali).
   */
  async function enviarTexto(destino, texto) {
    const d = destino && typeof destino === 'object' ? destino : { tipo: 'numero', valor: destino };
    const phone = d.tipo === 'grupo' ? String(d.valor) : String(d.valor).replace(/\D/g, '');
    const corpo = await chamar('send-text', { method: 'POST', body: JSON.stringify({ phone, message: texto }) }, 'o envio');
    // Resposta de sucesso traz zaapId/messageId. Sem nenhum dos dois, nao se sabe se saiu.
    const id = corpo && (corpo.messageId || corpo.zaapId || corpo.id);
    if (!id) throw new Error(`${nomeApi} respondeu sem id de mensagem; nao da para confirmar que saiu`);
    return { id: String(id) };
  }

  /**
   * Lista os grupos da instancia (GET groups, paginado). Avanca pelo tamanho da pagina recebida, com ou sem filtro.
   * Para ao receber pagina curta, pagina so de repetidos ou no teto de paginas.
   * `omitidos` conta os grupos que nao tem o ID no formato novo (sufixo -group) e por isso ficam de fora.
   */
  async function listarGrupos({ tamanhoPagina = 50, maxPaginas = 20 } = {}) {
    const vistos = new Map();
    const crus = new Set();
    let omitidos = 0;
    let truncado = false;
    for (let pagina = 1; pagina <= maxPaginas; pagina++) {
      const corpo = await chamar(`groups?page=${pagina}&pageSize=${tamanhoPagina}`, { method: 'GET' }, 'a lista de grupos');
      if (!Array.isArray(corpo)) throw new Error(`${nomeApi} respondeu a lista de grupos num formato inesperado (esperava uma lista)`);
      let novos = 0;
      for (const g of corpo) {
        const id = g && typeof g.phone === 'string' ? g.phone : null;
        if (id === null || crus.has(id)) continue;
        crus.add(id);
        novos += 1;
        if (!idDeGrupoValido(id)) { omitidos += 1; continue; }
        vistos.set(id, limparNome(g.name));
      }
      if (corpo.length < tamanhoPagina) break;
      if (novos === 0 || pagina === maxPaginas) { truncado = true; break; }
    }
    return { grupos: [...vistos].map(([id, nome]) => ({ id, nome })), truncado, omitidos };
  }

  /**
   * Estado da conexao do numero. Na Omni usa a rota nativa (a rota compat de status da 422 no WhatsApp Web),
   * que fica em outra base e leva o canal no caminho, sem o token. Devolve { conectado, celularConectado, motivo }
   * com null onde a resposta nao trouxe o campo (nao medido nunca vira false).
   */
  async function status() {
    const url = omni
      ? `${BASE_OMNI_NATIVA}/v1/channels/${encodeURIComponent(instancia)}/zapi/status`
      : `${raiz}/status`;
    const corpo = await chamarUrl(url, { method: 'GET' }, 'a consulta de status', true);
    if (!corpo || typeof corpo !== 'object' || typeof corpo.connected !== 'boolean') {
      throw new Error(`${nomeApi} respondeu o status sem o campo "connected"; nao da para saber se o numero esta conectado`);
    }
    return {
      conectado: corpo.connected,
      celularConectado: typeof corpo.smartphoneConnected === 'boolean' ? corpo.smartphoneConnected : null,
      // So texto local: o que o provedor escreve em `error` nao sai daqui (o Admin root le esta saida).
      motivo: corpo.connected ? null : 'provedor respondeu desconectado',
    };
  }

  return { enviarTexto, listarGrupos, status };
}

// Adaptador do WAHA (https://waha.devlike.pro), engine GOWS: manda UM texto por chamada e lista os grupos.
// Mesma interface do adaptador da Z-API (enviarTexto e listarGrupos, mesmos formatos de retorno).
// Quem decide se pode mandar, e quando, e o envio-seguro.mjs; aqui so se fala com o WAHA.
//
// Formatos conferidos no fonte do WAHA (repo devlikeapro/waha, branch core):
//  - src/core/engines/gows/session.gows.core.ts, messageResponse(): sendText devolve { id, _data },
//    onde id e o texto montado por buildMessageId (o GOWS nao devolve objeto).
//  - GET /api/{sessao}/groups aceita limit e offset (PaginationParams). No GOWS o corpo e uma lista
//    dos objetos crus do GOWS, com JID e Name (getGroups, ordenacao por 'JID' e 'Name').
//
// Credenciais (nunca no log, nunca no erro): apiKey e, se houver, as duas chaves do Cloudflare Access.
import { createHash } from 'node:crypto';
import { idDeGrupoValido, limparNome } from './grupos.mjs';

const SESSAO_OK = /^[A-Za-z0-9_-]{1,64}$/;
// O GOWS monta o id como algo do tipo true_5511900000000@c.us_3EB0ABCDEF; sem barra, colchete, parentese nem espaco.
const ID_OK = /^[A-Za-z0-9@._:-]{1,256}$/;
const LIMITE_CORPO = 2 * 1024 * 1024;
const ERRO_CORPO_GRANDE = 'o WAHA respondeu mais de 2 MB; nada foi lido';
// Sufixo dos erros de envio em que a mensagem pode ja ter saido (o dono confere no celular antes de repetir).
const INCERTA = 'a entrega ficou incerta: confira a conversa no celular antes de liberar os envios';
const GRUPO_WAHA = /^(\d{10,30})@g\.us$/;

/** Recibo local do envio: waha- seguido de 24 hex do SHA-256 do id remoto. */
export const reciboWaha = (id) => `waha-${createHash('sha256').update(String(id)).digest('hex').slice(0, 24)}`;

/** Le o corpo com teto de bytes (so chamado com resposta ok); corpo que nao e JSON vira null. */
async function lerJson(resp) {
  let texto;
  if (resp.body && typeof resp.body.getReader === 'function') {
    const leitor = resp.body.getReader();
    const partes = [];
    let total = 0;
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) break;
      total += value.byteLength;
      if (total > LIMITE_CORPO) {
        await leitor.cancel().catch(() => {});
        throw new Error(ERRO_CORPO_GRANDE);
      }
      partes.push(value);
    }
    texto = new TextDecoder().decode(Buffer.concat(partes));
  } else if (typeof resp.text === 'function') {
    texto = await resp.text();
    if (Buffer.byteLength(texto) > LIMITE_CORPO) throw new Error(ERRO_CORPO_GRANDE);
  } else {
    try { return await resp.json(); } catch { return null; }
  }
  try { return JSON.parse(texto); } catch { return null; }
}

/** Chave guardada no formato errado (diferente de chave ausente): codigo CHAVE_INVALIDA. */
const chaveInvalida = (m) => Object.assign(new Error(m), { codigo: 'CHAVE_INVALIDA' });

export function criarAdaptadorWaha({ baseUrl, apiKey, sessao, cfAccessClientId, cfAccessClientSecret, fetchImpl = globalThis.fetch, timeoutMs = 30000 }) {
  const vazio = (v) => typeof v !== 'string' || !v.trim();
  for (const [nome, v] of [['WAHA_BASE_URL', baseUrl], ['WAHA_API_KEY', apiKey]]) {
    if (vazio(v)) throw new Error(`falta ${nome}; guarde as chaves do WAHA no cofre do agente (WAHA_BASE_URL e WAHA_API_KEY)`);
  }
  const sessaoNome = vazio(sessao) ? 'default' : sessao.trim();
  if (!SESSAO_OK.test(sessaoNome)) throw chaveInvalida('WAHA_SESSAO invalida: use so letras, numeros, hifen e sublinhado (ate 64 caracteres)');
  let url;
  try { url = new URL(baseUrl.trim()); } catch { url = null; }
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw chaveInvalida('WAHA_BASE_URL invalida: o endereco precisa comecar com https://, sem usuario, senha, parametros ou ancora');
  }
  const base = `${url.origin}${url.pathname}`.replace(/\/+$/, '');
  const temId = !vazio(cfAccessClientId);
  const temSegredo = !vazio(cfAccessClientSecret);
  if (temId !== temSegredo) {
    throw new Error(`falta ${temId ? 'WAHA_CF_ACCESS_CLIENT_SECRET' : 'WAHA_CF_ACCESS_CLIENT_ID'}; as duas chaves do Cloudflare Access andam juntas: guarde as duas no cofre do agente, ou nenhuma`);
  }

  const cabecalhos = {
    'X-Api-Key': apiKey,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...(temId ? { 'CF-Access-Client-Id': cfAccessClientId, 'CF-Access-Client-Secret': cfAccessClientSecret } : {}),
  };

  /** Chama o WAHA e devolve o corpo JSON; erro sai em portugues e sem credencial. */
  async function chamar(caminho, init, oQue, { envio = false } = {}) {
    let resp;
    try {
      // Fronteira de confianca (decidida no PR #236, conselho de 16/12/2026): a chave e as credenciais do Cloudflare
      // Access vao para a origem que esta em WAHA_BASE_URL, sem vinculo extra. Quem grava o cofre e so o dono
      // (/api/cofre da 403 a qualquer outro chamador, inclusive o agente; escrita exige a Origin do painel), e o dono
      // tambem le e troca a chave pelo Admin. Trocar so a URL nao da a ninguem uma chave que ele ja nao tenha.
      // Uma trava de origem, se vier, pertence ao cofre e vale para todos os pares _URL + chave, nao so ao WAHA.
      resp = await fetchImpl(`${base}${caminho}`, {
        ...init,
        headers: cabecalhos,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      // Nada do texto da excecao entra na mensagem: ele pode trazer endereco, chave ou texto de fora.
      if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) {
        throw new Error(`o WAHA nao respondeu em ${Math.round(timeoutMs / 1000)} segundos${envio ? `; ${INCERTA}` : ''}`);
      }
      throw new Error(`nao consegui falar com o WAHA (rede ou endereco; confira WAHA_BASE_URL)${envio ? `; ${INCERTA}` : ''}`);
    }
    if (!resp.ok) {
      // O corpo do erro nao e lido: cancela para nao prender a conexao.
      try { await resp.body?.cancel?.(); } catch { /* corpo ja fechado */ }
      // Mensagem de molde fixo por status: o texto que o servidor mandou nunca chega ao erro (ele vai para o PARADO e para o Admin).
      const st = resp.status;
      // No envio, 5xx pode vir depois de o WAHA ja ter entregue (ex.: 502/504 de proxy): entrega incerta, sem sugerir repetir.
      if (envio && st >= 500) throw new Error(`o WAHA respondeu erro ao envio (HTTP ${st}); ${INCERTA}`);
      let dica = '';
      if (st === 401 || st === 403) dica = ': a chave nao foi aceita; confira WAHA_API_KEY (e as chaves do Cloudflare Access, se o servidor estiver atras dele)';
      else if (st === 404) dica = ': confira WAHA_BASE_URL e WAHA_SESSAO';
      else if (st === 400 || st === 422) dica = ': o WAHA nao aceitou o pedido; confira se a sessao esta conectada e o destino existe';
      else if (st >= 500) dica = ': erro no servidor do WAHA; tente mais tarde';
      throw new Error(`o WAHA recusou ${oQue} (HTTP ${st})${dica}`);
    }
    if (!envio) return lerJson(resp);
    try { return await lerJson(resp); } catch (e) {
      // Corpo grande ou conexao caida no meio da leitura: o pedido ja foi aceito, entao a entrega e incerta.
      throw new Error(`${e && e.message === ERRO_CORPO_GRANDE ? ERRO_CORPO_GRANDE : 'a resposta do WAHA ao envio nao pode ser lida'}; ${INCERTA}`);
    }
  }

  function chatId(d) {
    if (d.tipo === 'grupo') {
      const v = String(d.valor);
      const m = GRUPO_WAHA.exec(v);
      if (m) return `${m[1]}@g.us`;
      if (idDeGrupoValido(v)) return `${v.slice(0, -'-group'.length)}@g.us`;
      throw new Error('o grupo nao esta no formato esperado (digitos seguidos de -group)');
    }
    return `${String(d.valor).replace(/\D/g, '')}@c.us`;
  }

  /** `destino`: um numero (texto; so os digitos vao) ou { tipo: 'numero' | 'grupo', valor }. */
  async function enviarTexto(destino, texto) {
    const d = destino && typeof destino === 'object' ? destino : { tipo: 'numero', valor: destino };
    const corpo = await chamar('/api/sendText', {
      method: 'POST', body: JSON.stringify({ session: sessaoNome, chatId: chatId(d), text: texto, linkPreview: false }),
    }, 'o envio', { envio: true });
    const c = corpo && typeof corpo === 'object' ? corpo : {};
    // So os campos do contrato: id em texto (GOWS) ou id._serialized (WEBJS/NOWEB).
    const id = [c.id, c.id && c.id._serialized].find((v) => typeof v === 'string' && ID_OK.test(v));
    if (id === undefined) throw new Error(`o WAHA respondeu sem id de mensagem; nao da para confirmar que saiu; ${INCERTA}`);
    // O id remoto nunca volta ao agente: devolve um recibo local opaco, derivado dele (o mesmo id gera o mesmo recibo).
    return { id: reciboWaha(id) };
  }

  /**
   * Lista os grupos da sessao (GET groups com limit e offset). Para ao receber pagina curta,
   * pagina so de repetidos ou no teto de paginas.
   * `omitidos` conta os grupos cujo ID nao vira o formato do DG Claw (digitos seguidos de -group).
   */
  async function listarGrupos({ tamanhoPagina = 50, maxPaginas = 20 } = {}) {
    const vistos = new Map();
    const crus = new Set();
    let omitidos = 0;
    let truncado = false;
    const juntar = (g, idCru) => {
      const bruto = typeof idCru === 'string' ? idCru : null;
      if (bruto === null) { omitidos += 1; return false; }
      if (crus.has(bruto)) { truncado = true; return false; }
      crus.add(bruto);
      const m = GRUPO_WAHA.exec(bruto);
      const id = m ? `${m[1]}-group` : null;
      if (!idDeGrupoValido(id)) { omitidos += 1; return true; }
      vistos.set(id, limparNome(g.name ?? g.subject ?? g.Name));
      return true;
    };
    for (let pagina = 0; pagina < maxPaginas; pagina++) {
      const corpo = await chamar(`/api/${encodeURIComponent(sessaoNome)}/groups?limit=${tamanhoPagina}&offset=${pagina * tamanhoPagina}&exclude=participants&sortBy=id&sortOrder=asc`, { method: 'GET' }, 'a lista de grupos');
      if (!Array.isArray(corpo)) throw new Error('o WAHA respondeu a lista de grupos num formato inesperado (esperava uma lista)');
      let novos = 0;
      // Pagina maior que o pedido: o servidor ignorou o limite, o excesso fica de fora e a consulta para.
      const excedeu = corpo.length > tamanhoPagina;
      if (excedeu) truncado = true;
      for (const g of corpo.slice(0, tamanhoPagina)) {
        if (!g || typeof g !== 'object') { omitidos += 1; continue; }
        if (juntar(g, [g.id && g.id._serialized, g.id, g.JID].find((v) => typeof v === 'string' && v))) novos += 1;
      }
      // Grupo repetido entre paginas so marca o aviso (truncado); a consulta segue enquanto a pagina trouxer id novo.
      if (corpo.length < tamanhoPagina || excedeu) break;
      if (novos === 0 || pagina === maxPaginas - 1) { truncado = true; break; }
    }
    return { grupos: [...vistos].map(([id, nome]) => ({ id, nome })), truncado, omitidos };
  }

  return { enviarTexto, listarGrupos };
}

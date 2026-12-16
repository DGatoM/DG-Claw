// Escolha do provedor de envio de WhatsApp num ponto so. Padrao: Z-API (WHATSAPP_PROVEDOR_ENVIO vazio).
// Erros carregam `codigo`; nenhuma mensagem repete o valor guardado no cofre.
import fs from 'node:fs';
import { criarAdaptadorZapi } from './adaptador-zapi.mjs';
import { criarAdaptadorWaha } from './adaptador-waha.mjs';

const ZAPI = ['ZAPI_INSTANCE', 'ZAPI_TOKEN', 'ZAPI_CLIENT_TOKEN'];
const WAHA = ['WAHA_BASE_URL', 'WAHA_API_KEY', 'WAHA_SESSAO', 'WAHA_CF_ACCESS_CLIENT_ID', 'WAHA_CF_ACCESS_CLIENT_SECRET'];

const erro = (codigo, mensagem) => Object.assign(new Error(mensagem), { codigo });
const tem = (env, nomes) => nomes.some((n) => typeof env[n] === 'string' && env[n].trim());

/** Devolve 'zapi' ou 'waha', ou lanca erro com codigo PROVEDOR_INVALIDO, PROVEDOR_AMBIGUO ou SEM_CHAVE. */
export function provedorEnvio(env = {}) {
  const v = typeof env.WHATSAPP_PROVEDOR_ENVIO === 'string' ? env.WHATSAPP_PROVEDOR_ENVIO.trim() : '';
  if (v === 'zapi' || v === 'waha') return v;
  if (v) throw erro('PROVEDOR_INVALIDO', 'WHATSAPP_PROVEDOR_ENVIO tem um valor que nao conheco; os valores aceitos sao zapi e waha. Nada foi enviado. Avise o dono, que corrige no cofre do agente');
  const z = tem(env, ZAPI);
  const w = tem(env, WAHA);
  if (z && w) {
    throw erro('PROVEDOR_AMBIGUO', 'o cofre tem chaves da Z-API e do WAHA ao mesmo tempo e WHATSAPP_PROVEDOR_ENVIO nao esta definido; nada foi enviado. Avise o dono: ele define WHATSAPP_PROVEDOR_ENVIO com o valor zapi ou waha no cofre do agente');
  }
  if (w && !z) {
    throw erro('SEM_CHAVE', 'o cofre tem chaves do WAHA, mas WHATSAPP_PROVEDOR_ENVIO nao esta definido; para enviar pelo WAHA, o dono define WHATSAPP_PROVEDOR_ENVIO=waha no cofre do agente');
  }
  return 'zapi';
}

// Arquivos gerados pela unidade do runner, como root, so com NOMES ("NOME=" por linha, sem valor).
// Caminhos fixos de proposito: nao ha variavel de ambiente para troca-los, o agente nao pode apontar para um arquivo dele.
const ARQ_NOMES = { todos: '/run/dgclaw-cofre-nomes', pessoais: '/run/dgclaw-cofre-pessoais' };
const TETO_ARQ_NOMES = 256 * 1024;

function lerNomes(caminho) {
  const nomes = new Set();
  let fd;
  try {
    fd = fs.openSync(caminho, 'r');
    // Le um byte alem do teto: arquivo maior que o teto nao e lista completa, e a origem fica desconhecida.
    const buf = Buffer.alloc(TETO_ARQ_NOMES + 1);
    let n = 0;
    for (let lidos; n < buf.length && (lidos = fs.readSync(fd, buf, n, buf.length - n, n)) > 0;) n += lidos;
    if (n > TETO_ARQ_NOMES) return null;
    for (const linha of buf.subarray(0, n).toString('utf8').split('\n')) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/.exec(linha);
      if (m) nomes.add(m[1]);
    }
  } catch {
    // Ausente ou ilegivel: null. O cofre-nomes.sh grava arquivo vazio quando o cofre nao existe, entao faltar o arquivo e falha da geracao.
    return null;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* nada a fazer */ }
  }
  return nomes;
}

/** Devolve uma funcao nome -> 'global' | 'agente' | 'desconhecida', lendo so os nomes dos dois arquivos. */
function origensDosArquivos(arquivos = ARQ_NOMES) {
  const todos = lerNomes(arquivos.todos);
  const pessoais = lerNomes(arquivos.pessoais);
  // Sem uma das listas nao da para separar global de agente: toda origem fica desconhecida.
  if (todos === null || pessoais === null) return () => 'desconhecida';
  return (nome) => (pessoais.has(nome) ? 'agente' : todos.has(nome) ? 'global' : 'desconhecida');
}

const presente = (env, n) => typeof env[n] === 'string' && env[n].trim() !== '';

/** Endereco, chave (e o acesso do Cloudflare, se houver) do WAHA tem de vir do mesmo cofre. Devolve null se ok, ou o texto dos nomes e origens. */
function conflitoDeCofres(env, origemDe) {
  if (!presente(env, 'WAHA_BASE_URL') || !presente(env, 'WAHA_API_KEY')) return null; // falta de chave: quem avisa e o adaptador
  const nomes = ['WAHA_BASE_URL', 'WAHA_API_KEY', ...['WAHA_CF_ACCESS_CLIENT_ID', 'WAHA_CF_ACCESS_CLIENT_SECRET'].filter((n) => presente(env, n))];
  const origens = nomes.map((n) => [n, origemDe(n)]);
  const primeira = origens[0][1];
  if (primeira !== 'desconhecida' && origens.every(([, o]) => o === primeira)) return null;
  return origens.map(([n, o]) => `${n}: ${o}`).join(', ');
}

/**
 * `arquivosNomes` ({ todos, pessoais }) e `origens` (nome -> origem) existem para teste.
 * Cofres misturados nunca trocam de provedor sozinhos: a escolha do dono vale, e o envio para com WAHA_COFRES_MISTURADOS.
 */
export function criarAdaptadorEnvio({ env = {}, fetchImpl, origens, arquivosNomes } = {}) {
  const provedor = provedorEnvio(env);
  if (provedor === 'waha') {
    // Os arquivos so sao lidos quando endereco e chave existem (sem eles, quem avisa e o adaptador).
    let lidas;
    const conflito = conflitoDeCofres(env, origens || ((n) => (lidas ||= origensDosArquivos(arquivosNomes))(n)));
    if (conflito) {
      throw erro('WAHA_COFRES_MISTURADOS', `o WAHA nao foi usado porque o endereco e as chaves dele nao vieram do mesmo cofre (${conflito}); nada foi enviado e nenhum outro provedor foi tentado. "desconhecida" quer dizer que o nome nao esta em nenhum cofre do agente. Avise o dono: ele guarda WAHA_BASE_URL, WAHA_API_KEY e, se usar, as duas chaves do Cloudflare Access no mesmo cofre (todas no global ou todas no cofre do agente) e reinicia o agente`);
    }
  }
  try {
    if (provedor === 'waha') {
      return criarAdaptadorWaha({
        baseUrl: env.WAHA_BASE_URL, apiKey: env.WAHA_API_KEY, sessao: env.WAHA_SESSAO,
        cfAccessClientId: env.WAHA_CF_ACCESS_CLIENT_ID, cfAccessClientSecret: env.WAHA_CF_ACCESS_CLIENT_SECRET, fetchImpl,
      });
    }
    return criarAdaptadorZapi({ instancia: env.ZAPI_INSTANCE, token: env.ZAPI_TOKEN, clientToken: env.ZAPI_CLIENT_TOKEN, fetchImpl });
  } catch (e) {
    throw erro(e && e.codigo ? e.codigo : 'SEM_CHAVE', e && e.message ? e.message : String(e));
  }
}

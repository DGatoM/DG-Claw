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
    const buf = Buffer.alloc(TETO_ARQ_NOMES);
    const n = fs.readSync(fd, buf, 0, TETO_ARQ_NOMES, 0);
    for (const linha of buf.subarray(0, n).toString('utf8').split('\n')) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/.exec(linha);
      if (m) nomes.add(m[1]);
    }
  } catch { /* ausente ou ilegivel: conjunto vazio, e as origens ficam "desconhecida" */ } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* nada a fazer */ }
  }
  return nomes;
}

/** Devolve uma funcao nome -> 'global' | 'agente' | 'desconhecida', lendo so os nomes dos dois arquivos. */
function origensDosArquivos(arquivos = ARQ_NOMES) {
  const todos = lerNomes(arquivos.todos);
  const pessoais = lerNomes(arquivos.pessoais);
  return (nome) => (pessoais.has(nome) ? 'agente' : todos.has(nome) ? 'global' : 'desconhecida');
}

const presente = (env, n) => typeof env[n] === 'string' && env[n].trim() !== '';
const registrarPadrao = (m) => process.stderr.write(`whatsapp-zapi: ${String(m).replace(/[\r\n]+/g, ' ')}\n`);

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
 * `arquivosNomes` ({ todos, pessoais }) e `origens` (nome -> origem) existem para teste. `registrar` recebe o aviso de queda para a Z-API.
 */
export function criarAdaptadorEnvio({ env = {}, fetchImpl, origens, arquivosNomes, registrar = registrarPadrao } = {}) {
  let provedor = provedorEnvio(env);
  if (provedor === 'waha') {
    // Os arquivos so sao lidos quando endereco e chave existem (sem eles, quem avisa e o adaptador).
    let lidas;
    const conflito = conflitoDeCofres(env, origens || ((n) => (lidas ||= origensDosArquivos(arquivosNomes))(n)));
    if (conflito) {
      if (!ZAPI.every((n) => presente(env, n))) {
        throw erro('WAHA_COFRES_MISTURADOS', `o endereco e a chave do WAHA estao em cofres diferentes (${conflito}), ou o cofre de origem nao foi identificado, e a Z-API nao esta configurada; nada foi enviado. Avise o dono: ele guarda o endereco e a chave do WAHA no mesmo cofre, ambos no global ou ambos no cofre do agente`);
      }
      registrar(`WAHA recusado, caiu para a Z-API: endereco e chave do WAHA precisam estar no mesmo cofre: ambos no global ou ambos no agente (${conflito})`);
      provedor = 'zapi';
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

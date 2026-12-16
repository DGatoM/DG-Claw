// Escolha do provedor de envio de WhatsApp num ponto so. Padrao: Z-API (WHATSAPP_PROVEDOR_ENVIO vazio).
// Erros carregam `codigo`; nenhuma mensagem repete o valor guardado no cofre.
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

export function criarAdaptadorEnvio({ env = {}, fetchImpl } = {}) {
  const provedor = provedorEnvio(env);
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

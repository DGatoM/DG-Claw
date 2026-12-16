#!/usr/bin/env node
// enviar-zapi.mjs - o agente manda WhatsApp pela Z-API, SEMPRE com as travas contra banimento.
//
//   node enviar-zapi.mjs enviar --para +5511999999999 [--texto "..." | --texto-stdin]
//   node enviar-zapi.mjs enviar --grupo 120363000000000000-group --texto-stdin < arquivo   (so grupo que o dono liberou)
//   node enviar-zapi.mjs grupos       (lista os grupos da instancia: id, nome e se o dono liberou)
//   node enviar-zapi.mjs status
//   node enviar-zapi.mjs retomar      (so o dono, pelo comando dgclaw-agente canal whatsapp retomar)
//
// Saida: uma linha JSON. {"ok":true,"para":"+55...","id":"...","disparo":false,"esperou_ms":0}
//        (para grupo, "grupo":"<id>" no lugar de "para")
//        ou {"ok":false,"codigo":"...","erro":"motivo em portugues, com o que fazer"}.
// Codigo de saida 0 quando enviou, 1 quando recusou ou falhou, 2 quando o comando foi mal usado.
// Chaves no ambiente (vem do cofre do agente): ZAPI_INSTANCE, ZAPI_TOKEN e, conforme o provedor,
// ZAPI_CLIENT_TOKEN (classica, o padrao) ou ZAPI_OMNI_SECRET (omni). ZAPI_PROVEDOR escolhe: classica | omni.
// Estado e config ficam em ~/.dgclaw/whatsapp/envio/ e ~/.dgclaw/whatsapp/envio.json, os mesmos da ponte:
// ponte e Z-API contam como UM so remetente (mesmo ritmo, mesmo teto, mesma trava).
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { criarAdaptadorZapi, PROVEDORES } from './lib/adaptador-zapi.mjs';
import { criarEnvioSeguro } from './lib/envio-seguro.mjs';
import { LIMITE_TEXTO } from './lib/limites.mjs';
import { idDeGrupoValido, lerGruposLiberados, motivoGrupoInvalido } from './lib/grupos.mjs';
import { motivoNumeroInvalido, normalizar } from './lib/numeros.mjs';
import { falha, motivoErro } from './lib/util.mjs';

/**
 * Qual provedor vale: ZAPI_PROVEDOR quando preenchido; sem ele, a presenca de ZAPI_OMNI_SECRET (sem as credenciais
 * classicas completas; com as duas, a execucao recusa antes de tocar na rede) indica a Omni
 * (assim continuam funcionando as instalacoes que ja usavam a Omni por personalizacao local, sem ZAPI_PROVEDOR);
 * sem nenhum dos dois, a classica.
 */
export function provedorDoAmbiente(env) {
  const pedido = (env.ZAPI_PROVEDOR || '').trim();
  if (pedido) return pedido;
  return (env.ZAPI_OMNI_SECRET || '').trim() ? 'omni' : 'classica';
}

/**
 * Configuracao ambigua: credenciais das duas Z-API completas e ZAPI_PROVEDOR sem valor. Trocar de provedor em
 * silencio mandaria o envio para o host errado, entao a escolha tem que ser explicita.
 */
export function provedorAmbiguo(env) {
  if ((env.ZAPI_PROVEDOR || '').trim()) return false;
  const tem = (v) => typeof v === 'string' && v.trim() !== '';
  return tem(env.ZAPI_OMNI_SECRET) && tem(env.ZAPI_INSTANCE) && tem(env.ZAPI_TOKEN) && tem(env.ZAPI_CLIENT_TOKEN);
}

/**
 * Monta o adaptador conforme o provedor. Lanca erro em portugues, sem chave.
 * Na Omni tambem valem os nomes ZAPI_OMNI_CHANNEL_ID e ZAPI_OMNI_CHANNEL_TOKEN (usados por personalizacoes
 * locais anteriores a esta versao) quando ZAPI_INSTANCE e ZAPI_TOKEN nao existem.
 */
function adaptadorDoAmbiente(env, fetchImpl) {
  const provedor = provedorDoAmbiente(env);
  const omni = provedor === 'omni';
  return criarAdaptadorZapi({
    provedor,
    instancia: env.ZAPI_INSTANCE || (omni ? env.ZAPI_OMNI_CHANNEL_ID : undefined),
    token: env.ZAPI_TOKEN || (omni ? env.ZAPI_OMNI_CHANNEL_TOKEN : undefined),
    clientToken: env.ZAPI_CLIENT_TOKEN,
    omniSecret: env.ZAPI_OMNI_SECRET,
    fetchImpl,
  });
}

function lerArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    if (v === '--texto-stdin') a.textoStdin = true;
    else if (v === '--para' || v === '--grupo' || v === '--texto') {
      if (i + 1 >= argv.length) return { erro: `${v} precisa de um valor` };
      if (a[v.slice(2)] !== undefined) return { erro: `${v} apareceu mais de uma vez; informe um unico destino e um unico texto` };
      a[v.slice(2)] = argv[++i];
    } else if (v.startsWith('--')) return { erro: `opcao desconhecida: ${v.slice(0, 30)}` };
    else a._.push(v);
  }
  if (a._.length > 1) return { erro: `argumento a mais: ${String(a._[1]).slice(0, 30)}; informe um unico destino` };
  return a;
}

async function lerStdin(entrada) {
  const partes = [];
  for await (const p of entrada) partes.push(p);
  return Buffer.concat(partes).toString('utf8');
}

/** Funcao testavel: devolve { codigoSaida, resposta }. */
export async function executar(argv, { env = process.env, home = os.homedir(), stdin = process.stdin, uid = process.getuid?.(), fetchImpl, agora, dormir, aleatorio } = {}) {
  const a = lerArgs(argv);
  if (a.erro) return { codigoSaida: 2, resposta: falha('USO_INVALIDO', `${a.erro}; uso: enviar --para <numero> --texto "..." | enviar --grupo <id> --texto-stdin < arquivo | grupos | status`) };
  // Um provedor que nao existe e erro de configuracao: recusa clara antes de qualquer outra coisa, sem tocar na rede.
  const provedorPedido = (env.ZAPI_PROVEDOR || '').trim();
  if (['enviar', 'grupos', 'status'].includes(a._[0]) && provedorPedido && !PROVEDORES.includes(provedorPedido)) {
    return { codigoSaida: 1, resposta: falha('PROVEDOR_INVALIDO', 'o valor guardado em ZAPI_PROVEDOR nao existe; os valores aceitos sao "classica" e "omni". Avise o dono, que corrige no cofre do agente') };
  }
  if (['enviar', 'grupos', 'status'].includes(a._[0]) && provedorAmbiguo(env)) {
    return { codigoSaida: 1, resposta: falha('PROVEDOR_AMBIGUO', 'o cofre tem as credenciais da Z-API classica (ZAPI_CLIENT_TOKEN) e da Omni (ZAPI_OMNI_SECRET) ao mesmo tempo, e ZAPI_PROVEDOR nao esta definido; nada foi enviado. Avise o dono: ele define ZAPI_PROVEDOR com o valor "omni" ou "classica" no cofre do agente') };
  }
  // Grupos: a lista traz nomes escolhidos por terceiros e o envio usa a lista liberada pelo dono. O Admin
  // nao faz nenhum dos dois (mesmo criterio de bin/dgclaw-agente), e a recusa vem antes de criar estado ou tocar na rede.
  const ehOperacaoDeGrupo = a._[0] === 'grupos' || (a._[0] === 'enviar' && a.grupo !== undefined);
  if (ehOperacaoDeGrupo && (env.DGCLAW_TIPO === 'admin' || uid === 0)) {
    return { codigoSaida: 2, resposta: falha('SO_AGENTE', 'grupos so sao consultados e recebem envio pelos agentes de trabalho, nao pelo Admin') };
  }
  if (a._[0] === 'enviar' && a.grupo !== undefined && (a.texto !== undefined || !a.textoStdin)) {
    return { codigoSaida: 2, resposta: falha('USO_INVALIDO', 'para grupo use somente --texto-stdin com o texto em um arquivo (enviar --grupo <id> --texto-stdin < arquivo); --texto deixaria a mensagem na linha de comando do processo') };
  }
  const dirBase = path.join(home, '.dgclaw', 'whatsapp');
  const arqGrupos = path.join(dirBase, 'grupos-liberados.json');
  // Consultar grupos so le: despachado antes de preparar o estado de envio, para nao criar a pasta.
  if (a._[0] === 'grupos') return listarGrupos({ env, fetchImpl, arqGrupos });
  const registrar = (m) => process.stderr.write(`whatsapp-zapi: ${String(m).replace(/[\r\n]+/g, ' ')}\n`);
  const envio = criarEnvioSeguro({
    dir: path.join(dirBase, 'envio'), arqConfig: path.join(dirBase, 'envio.json'), agora, dormir, aleatorio, registrar,
  });
  const cmd = a._[0];

  if (cmd === 'status') {
    const p = envio.paradoMotivo();
    const resposta = { ok: true, parado: !!p, motivo: p, pendente: envio.pendente() };
    // So na Omni o status tambem pergunta a conexao do numero: na classica a saida continua exatamente a de sempre.
    // Falha aqui nao derruba o comando (a trava local continua valendo); o motivo vai no campo conexao.
    if (provedorDoAmbiente(env) === 'omni') {
      try {
        resposta.conexao = { ok: true, ...(await adaptadorDoAmbiente(env, fetchImpl).status()) };
      } catch (e) {
        resposta.conexao = { ok: false, erro: motivoErro(e) };
      }
    }
    return { codigoSaida: 0, resposta };
  }
  if (cmd === 'retomar') {
    const r = await envio.liberarComTrava();
    return { codigoSaida: r.ok ? 0 : 1, resposta: r };
  }
  if (cmd !== 'enviar') return { codigoSaida: 2, resposta: falha('USO_INVALIDO', 'use "enviar --para <numero> --texto ...", "enviar --grupo <id> --texto-stdin < arquivo", "grupos" ou "status"') };

  const ehGrupo = a.grupo !== undefined;
  if (ehGrupo && a.para !== undefined) return { codigoSaida: 2, resposta: falha('PEDIDO_INVALIDO', 'use --para (um numero) ou --grupo (um grupo), nunca os dois na mesma chamada') };
  let numero = null;
  if (ehGrupo) {
    if (!idDeGrupoValido(a.grupo)) return { codigoSaida: 2, resposta: falha('PEDIDO_INVALIDO', motivoGrupoInvalido(a.grupo)) };
  } else {
    numero = normalizar(a.para);
    if (!numero) return { codigoSaida: 2, resposta: falha('PEDIDO_INVALIDO', motivoNumeroInvalido(a.para)) };
  }
  const texto = a.textoStdin ? await lerStdin(stdin) : a.texto;
  if (typeof texto !== 'string' || !texto.trim()) return { codigoSaida: 2, resposta: falha('PEDIDO_INVALIDO', 'o texto esta vazio; use --texto "..." ou --texto-stdin') };
  if (texto.length > LIMITE_TEXTO) return { codigoSaida: 2, resposta: falha('PEDIDO_INVALIDO', `o texto tem ${texto.length} caracteres e o limite e ${LIMITE_TEXTO}; divida em mensagens menores`) };

  // A trava vem antes de qualquer outra coisa, ate das chaves: o motivo certo e o primeiro a aparecer.
  const parado = envio.paradoMotivo();
  if (parado) {
    return { codigoSaida: 1, resposta: falha('PARADO', `os envios estao travados: ${parado}. Nao tente de novo: avise o dono, que confere o numero no celular e libera com "dgclaw-agente canal whatsapp retomar"`) };
  }
  // So o grupo que o dono liberou. A lista e relida a cada envio (e de novo depois da espera do ritmo).
  const grupoLiberado = () => {
    const l = lerGruposLiberados(arqGrupos);
    if (l.erro) return falha('LISTA_DE_GRUPOS_ILEGIVEL', l.erro);
    if (!l.grupos.some((g) => g.id === a.grupo)) {
      return falha('GRUPO_NAO_LIBERADO', `o grupo ${a.grupo} nao foi liberado pelo dono. Nao tente de novo: avise o dono, que libera com "dgclaw-agente canal whatsapp grupo liberar ${a.grupo}"`);
    }
    return null;
  };
  if (ehGrupo) {
    const negado = grupoLiberado();
    if (negado) return { codigoSaida: 1, resposta: negado };
  }
  let adaptador;
  try {
    adaptador = adaptadorDoAmbiente(env, fetchImpl);
  } catch (e) {
    return { codigoSaida: 1, resposta: falha('SEM_CHAVE', motivoErro(e)) };
  }
  const r = ehGrupo
    ? await envio.enviar({ para: `grupo:${a.grupo}`, texto, conferir: grupoLiberado, executar: () => adaptador.enviarTexto({ tipo: 'grupo', valor: a.grupo }, texto) })
    : await envio.enviar({ para: numero, texto, executar: () => adaptador.enviarTexto(numero, texto) });
  if (!r.ok) return { codigoSaida: 1, resposta: r };
  return { codigoSaida: 0, resposta: { ok: true, ...(ehGrupo ? { grupo: a.grupo } : { para: numero }), id: r.resultado.id, disparo: r.disparo, esperou_ms: r.esperou_ms, ...(r.aviso ? { aviso: r.aviso } : {}) } };
}

/** Saida da CLI: escreve a resposta e define o codigo sem process.exit, para o pipe esvaziar por inteiro. */
export function emitir(resposta, codigoSaida) {
  process.stdout.write(JSON.stringify(resposta) + '\n');
  process.exitCode = codigoSaida;
}

async function listarGrupos({ env, fetchImpl, arqGrupos }) {
  let adaptador;
  try {
    adaptador = adaptadorDoAmbiente(env, fetchImpl);
  } catch (e) {
    return { codigoSaida: 1, resposta: falha('SEM_CHAVE', motivoErro(e)) };
  }
  let lista;
  try {
    lista = await adaptador.listarGrupos();
  } catch (e) {
    return { codigoSaida: 1, resposta: falha('FALHA_LISTA', `${motivoErro(e)}`) };
  }
  const liberados = lerGruposLiberados(arqGrupos);
  const ids = new Set((liberados.grupos || []).map((g) => g.id));
  return {
    codigoSaida: 0,
    resposta: {
      ok: true,
      grupos: lista.grupos.map((g) => ({ id: g.id, nome: g.nome, liberado: ids.has(g.id) })),
      ...(lista.omitidos ? { omitidos: lista.omitidos, aviso_omitidos: `${lista.omitidos} grupo(s) ficaram de fora por terem o ID no formato antigo (sem o sufixo -group), que o envio nao aceita` } : {}),
      ...(lista.truncado ? { aviso: 'a lista foi cortada (limite de paginas ou pagina repetida da Z-API); pode haver mais grupos' } : {}),
      ...(liberados.erro ? { aviso_liberados: liberados.erro } : {}),
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  // Na linha de comando o UID e sempre o real do sistema; a simulacao de uid so existe no parametro de executar().
  const { codigoSaida, resposta } = await executar(process.argv.slice(2), { uid: process.getuid?.() });
  emitir(resposta, codigoSaida);
}

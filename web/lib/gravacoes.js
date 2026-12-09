'use strict';
// Gravações à prova de queda: a tela manda os pedaços do MediaRecorder ao servidor enquanto grava; se a página
// morrer no meio (cadeado, sessão expirada, aba descarregada), o áudio já está aqui e pode ser recuperado.
// Este módulo só cuida de disco, montagem e entrega. As rotas, o login e o cadeado ficam no server.js.
// Nada é entregue ao agente sem a pessoa pedir: a gravação órfã fica "gravando" e a tela a oferece (Recuperar / Descartar).
//
// Disco (dentro de <dados>/gravacoes, pastas 0700 e arquivos 0600):
//   <gid>/meta.json   quem gravou (titular, agente, ator), estado, até que pedaço o servidor tem, bytes
//   <gid>/audio.<ext> os lotes, um depois do outro; só vale o que o meta.json conta (bytes)
// Estados: gravando -> entregando -> entregue | falhou; finalizada e descartada também são finais. Ao chegar num estado
// final o meta.json é gravado primeiro (é ele que impede qualquer entrega) e só depois o áudio é apagado; o meta.json fica
// como marca até a retenção (7 dias), quando a varredura apaga a pasta.
//
// Dono: o titular da sessão ('dono' ou 'colaborador:<id>'). Outra sessão do mesmo titular enxerga e recupera
// (é o caso de reabrir o app). O colaborador só enxerga o que gravou, e só com o agente dele (`agenteFixo`).
// Nada daqui lista, abre ou apaga gravação de outro titular: para quem não é dono, a gravação "não existe" (404).

const fs = require('node:fs');
const path = require('node:path');

const RX_GID = /^[A-Za-z0-9_-]{8,64}$/;
const MARCA_AUDIO = '[áudio transcrito] ';   // a mesma de web/public/conversa-puro.js (teste confere)
const AVISO_RECUPERADO = '(áudio recuperado após o app fechar) ';
const ABERTAS = ['gravando', 'entregando', 'falhou'];
const FINAIS = ['entregue', 'finalizada', 'descartada'];
const MIMES = {
  'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/webm': 'webm', 'video/webm': 'webm',
  'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
};
const MIN_BYTES = 1024;   // abaixo disso é gravação vazia (o mesmo piso do /transcribe)

const validaGid = (g) => typeof g === 'string' && RX_GID.test(g);

/** O tipo do cabeçalho sem os parâmetros ("audio/webm;codecs=opus" vira "audio/webm"). null se não é um tipo de áudio aceito. */
function mimeAceito(cabecalho) {
  const base = String(cabecalho || '').split(';')[0].trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(MIMES, base) ? base : null;
}

function criarGravacoes({ dataDir, log, agora, voz, entregarTexto, conferirEntrega, abrirArquivo, intervaloMs, orfaMs, retencaoMs, maxBytes, maxLoteBytes, maxAbertas }) {
  const raiz = path.join(dataDir, 'gravacoes');
  const relogio = () => (typeof agora === 'function' ? +agora() : Date.now());
  const abre = abrirArquivo || fs.promises.open;
  const LIM = {
    intervalo: intervaloMs || 60 * 1000,
    orfa: orfaMs || 10 * 60 * 1000,                 // uma entrega sem terminar há tanto tempo virou entrega perdida
    retencao: retencaoMs || 7 * 24 * 3600 * 1000,   // nada fica guardado além disto, qualquer que seja o estado
    bytes: maxBytes || 25 * 1024 * 1024,            // o teto de áudio que o serviço de transcrição aceita
    lote: maxLoteBytes || 8 * 1024 * 1024,
    abertas: maxAbertas || 5,
  };
  let timer = null;
  let varrendo = false;
  const trilhos = new Map();   // gid -> fim da fila de operações dessa gravação

  const dirDe = (gid) => path.join(raiz, gid);

  /** Uma operação por gravação de cada vez: dois lotes ou uma entrega e um lote nunca se cruzam. */
  function comTrava(gid, fn) {
    const anterior = trilhos.get(gid) || Promise.resolve();
    const atual = anterior.then(fn, fn);
    const cauda = atual.catch(() => {});
    trilhos.set(gid, cauda);
    cauda.then(() => { if (trilhos.get(gid) === cauda) trilhos.delete(gid); });
    return atual;
  }

  async function garantePasta() {
    await fs.promises.mkdir(raiz, { recursive: true, mode: 0o700 });
    await fs.promises.chmod(raiz, 0o700);
  }

  async function lerMeta(gid) {
    let texto;
    try { texto = await fs.promises.readFile(path.join(dirDe(gid), 'meta.json'), 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
    try { return JSON.parse(texto); } catch (e) {
      log('erro', `Gravação ${gid}: o meta.json está ilegível (${e.message}). A pasta fica em ${dirDe(gid)} até o prazo de retenção; o áudio dela não pode ser recuperado por aqui.`);
      return null;
    }
  }

  async function gravaMeta(meta) {
    const alvo = path.join(dirDe(meta.gid), 'meta.json');
    const tmp = `${alvo}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(meta), { mode: 0o600 });
    await fs.promises.rename(tmp, alvo);
  }

  /** Estado final: grava o meta primeiro (impede qualquer entrega), depois apaga só o áudio. O meta fica como marca. */
  async function terminar(meta, estado, motivo) {
    meta.estado = estado; meta.motivo = null; meta.ultimoEm = relogio();
    await gravaMeta(meta);
    try {
      await fs.promises.rm(path.join(dirDe(meta.gid), meta.arquivo), { force: true });
    } catch (e) {
      log('erro', `Gravação ${meta.gid}: está "${estado}" (${motivo}), mas não consegui apagar o áudio ${path.join(dirDe(meta.gid), meta.arquivo)} (${e.code || e.message}). Ele não será entregue; a varredura apaga a pasta em ${Math.round(LIM.retencao / 86400000)} dias, ou apague o arquivo à mão.`);
    }
  }

  async function apaga(gid, motivo) {
    try {
      await fs.promises.rm(dirDe(gid), { recursive: true, force: true });
    } catch (e) {
      log('erro', `Gravação ${gid}: não consegui apagar ${dirDe(gid)} (${e.code || e.message}) depois de ${motivo}. Apague a pasta à mão para não acumular áudio.`);
    }
  }

  const doTitular = (meta, quem) => meta && quem && meta.titular === quem.titular && (!quem.agenteFixo || meta.agente === quem.agenteFixo);

  function visao(meta) {
    return {
      gid: meta.gid, agente: meta.agente, estado: meta.estado, mime: meta.mime,
      pedacos: meta.ate + 1, bytes: meta.bytes, duracao_s: meta.ate + 1,   // a tela pede um pedaço por segundo
      iniciada_em: meta.criadaEm, ultimo_lote_em: meta.ultimoEm,
      parado_ha_s: Math.max(0, Math.round((relogio() - meta.ultimoEm) / 1000)),   // a tela não sabe a hora do servidor
      motivo: meta.motivo || null,
    };
  }

  async function metasDoTitular(quem) {
    let nomes;
    try { nomes = await fs.promises.readdir(raiz); } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
    const metas = [];
    for (const nome of nomes) {
      if (!validaGid(nome)) continue;
      const m = await lerMeta(nome);
      if (m && doTitular(m, quem)) metas.push(m);
    }
    return metas;
  }

  /** Um lote contíguo de pedaços: `de` a `ate` (inclusive, a partir de 0). Devolve { status, corpo }. */
  function receberLote({ gid, quem, agente, instancia, mime, de, ate, dados }) {
    if (!validaGid(gid)) return Promise.resolve({ status: 400, corpo: { ok: false, erro: 'O código da gravação (gid) precisa ter de 8 a 64 caracteres entre letras, números, "-" e "_". Nada foi guardado.' } });
    if (!Number.isInteger(de) || de < 0 || !Number.isInteger(ate) || ate < de) {
      return Promise.resolve({ status: 400, corpo: { ok: false, erro: 'Mande "de" e "ate" como números inteiros, com "ate" igual ou maior que "de" (o índice do primeiro e do último pedaço do lote, contando de 0). Nada foi guardado.' } });
    }
    if (!dados || !dados.length) return Promise.resolve({ status: 400, corpo: { ok: false, erro: 'O lote chegou vazio. Mande os bytes dos pedaços no corpo do pedido.' } });
    if (dados.length > LIM.lote) {
      return Promise.resolve({ status: 413, corpo: { ok: false, erro: `O lote tem ${dados.length} bytes e o limite por lote é ${LIM.lote}. Mande menos pedaços por vez.` } });
    }
    return comTrava(gid, async () => {
      await garantePasta();
      let meta = await lerMeta(gid);
      if (meta && !doTitular(meta, quem)) {
        log('aviso', `Gravação ${gid}: ${quem.titular} tentou mandar um lote para uma gravação que não é dele (o código já existe com outro dono). Recusado.`);
        return { status: 404, corpo: { ok: false, erro: 'Não achei essa gravação.' } };
      }
      if (!meta) {
        if (de !== 0) return { status: 409, corpo: { ok: false, erro: 'O servidor não tem essa gravação (ou ela já foi entregue). Reenvie desde o pedaço 0.', ate: -1 } };
        const tipo = mimeAceito(mime);
        if (!tipo) return { status: 415, corpo: { ok: false, erro: `O tipo ${JSON.stringify(String(mime || '').slice(0, 60))} não é um áudio que eu aceite. Mande o corpo com o Content-Type do MediaRecorder (por exemplo audio/webm ou audio/mp4).` } };
        // Contar, criar a pasta e gravar o meta é uma operação só por titular: sem isto, vários primeiros lotes ao mesmo
        // tempo passariam todos pela contagem antes de qualquer um existir.
        const barrado = await comTrava(`t:${quem.titular}`, async () => {
          const abertas = (await metasDoTitular(quem)).filter((m) => ABERTAS.includes(m.estado)).length;
          if (abertas >= LIM.abertas) {
            return { status: 429, corpo: { ok: false, erro: `Já existem ${abertas} gravações abertas para você e o limite é ${LIM.abertas}. Recupere ou descarte as antigas antes de gravar outra.` } };
          }
          await fs.promises.mkdir(dirDe(gid), { recursive: true, mode: 0o700 });
          const t = relogio();
          meta = { gid, titular: quem.titular, agente, instancia: instancia || null, ator: quem.ator || null, mime: tipo, arquivo: `audio.${MIMES[tipo]}`, estado: 'gravando', ate: -1, bytes: 0, criadaEm: t, ultimoEm: t };
          await fs.promises.writeFile(path.join(dirDe(gid), meta.arquivo), '', { mode: 0o600 });
          await gravaMeta(meta);
          return null;
        });
        if (barrado) return barrado;
      }
      if (meta.agente !== agente) return { status: 400, corpo: { ok: false, erro: `Essa gravação é do agente ${meta.agente}, não de ${agente}.` } };
      if (meta.estado !== 'gravando') {
        return { status: 409, corpo: { ok: false, erro: `Essa gravação já está em "${meta.estado}" e não aceita mais pedaços.`, ate: meta.ate, estado: meta.estado, final: true } };
      }
      if (ate <= meta.ate) return { status: 200, corpo: { ok: true, repetido: true, ate: meta.ate } };
      if (de !== meta.ate + 1) {
        return { status: 409, corpo: { ok: false, erro: `O servidor tem os pedaços até ${meta.ate} e o lote começa em ${de}. Reenvie a partir do ${meta.ate + 1}.`, ate: meta.ate } };
      }
      if (meta.bytes + dados.length > LIM.bytes) {
        log('aviso', `Gravação ${gid}: passou de ${LIM.bytes} bytes (teria ${meta.bytes + dados.length}). O que já está guardado (até o pedaço ${meta.ate}) continua recuperável.`);
        return { status: 413, corpo: { ok: false, erro: `A gravação passou de ${Math.round(LIM.bytes / 1048576)} MB, o máximo que o serviço de transcrição aceita. O que já está guardado (até o pedaço ${meta.ate}) continua recuperável.`, ate: meta.ate } };
      }
      let fh;
      try {
        fh = await abre(path.join(dirDe(gid), meta.arquivo), fs.constants.O_RDWR | fs.constants.O_CREAT, 0o600);
        let gravado = 0;
        while (gravado < dados.length) {
          const r = await fh.write(dados, gravado, dados.length - gravado, meta.bytes + gravado);
          if (!r || !(r.bytesWritten > 0)) throw Object.assign(new Error('o disco não aceitou mais bytes'), { code: 'EIO' });
          gravado += r.bytesWritten;
        }
      } catch (e) {
        // Lote pela metade nunca vale: volta o arquivo ao que o meta.json conta e não avança.
        try { if (fh) await fh.truncate(meta.bytes); } catch (e2) { log('erro', `Gravação ${gid}: não consegui desfazer o lote pela metade (${e2.code || e2.message}). O áudio é truncado em ${meta.bytes} bytes na hora de montar, então nada se perde.`); }
        log('erro', `Gravação ${gid}: não consegui gravar o lote ${de} a ${ate} (${dados.length} bytes) em ${dirDe(gid)} (${e.code || e.message}). Confira o espaço em disco e a permissão da pasta de dados.`);
        return { status: e.code === 'ENOSPC' ? 507 : 500, corpo: { ok: false, erro: `O servidor não conseguiu gravar o lote (${e.code || e.message}). O que já estava guardado (até o pedaço ${meta.ate}) não foi alterado.`, ate: meta.ate } };
      } finally { if (fh) { try { await fh.close(); } catch (_) { /* já fechado */ } } }
      meta.ate = ate; meta.bytes += dados.length; meta.ultimoEm = relogio();
      await gravaMeta(meta);
      return { status: 200, corpo: { ok: true, ate: meta.ate } };
    });
  }

  async function listar(quem, agente) {
    const metas = (await metasDoTitular(quem)).filter((m) => ABERTAS.includes(m.estado) && (!agente || m.agente === agente));
    metas.sort((a, b) => a.criadaEm - b.criadaEm);
    return metas.map(visao);
  }

  /** A tela já enviou o texto desta gravação, ou a pessoa desistiu: estado final e o áudio some. Repetir não dá erro. */
  function encerrar(gid, quem, estado) {
    if (!validaGid(gid)) return Promise.resolve({ status: 400, corpo: { ok: false, erro: 'Código de gravação inválido.' } });
    return comTrava(gid, async () => {
      const meta = await lerMeta(gid);
      if (!meta) return { status: 200, corpo: { ok: true, existia: false } };
      if (!doTitular(meta, quem)) return { status: 404, corpo: { ok: false, erro: 'Não achei essa gravação.' } };
      if (FINAIS.includes(meta.estado)) return { status: 200, corpo: { ok: true, existia: false, estado: meta.estado } };
      await terminar(meta, estado, estado === 'finalizada' ? 'a tela enviou o texto' : 'descartada pela pessoa');
      return { status: 200, corpo: { ok: true, existia: true } };
    });
  }
  const finalizar = (gid, quem) => encerrar(gid, quem, 'finalizada');
  const descartar = (gid, quem) => encerrar(gid, quem, 'descartada');

  async function lerAudio(meta) {
    const arq = path.join(dirDe(meta.gid), meta.arquivo);
    await fs.promises.truncate(arq, meta.bytes);   // sobra de uma queda no meio de um lote não entra
    return arq;
  }

  /** { dados, mime, nome }: os lotes juntados na ordem, sem reprocessar (o arquivo já é a junção, truncada em meta.bytes). */
  async function montar(meta) {
    const entrada = await lerAudio(meta);
    return { dados: await fs.promises.readFile(entrada), mime: meta.mime, nome: `gravacao.${MIMES[meta.mime]}` };
  }

  async function marcaFalha(meta, motivo) {
    meta.estado = 'falhou'; meta.motivo = motivo;
    await gravaMeta(meta);
  }

  /** Monta, transcreve e entrega ao agente. Já dentro da trava da gravação. */
  async function entregaDentroDaTrava(gid, quem, porQue) {
    const meta = await lerMeta(gid);
    if (!meta || (quem && !doTitular(meta, quem)) || FINAIS.includes(meta.estado)) return { status: 404, corpo: { ok: false, erro: 'Não achei essa gravação.' } };
    if (meta.estado !== 'gravando' && meta.estado !== 'falhou') {
      return { status: 409, corpo: { ok: false, erro: `Essa gravação está em "${meta.estado}" e não pode ser recuperada agora.`, estado: meta.estado } };
    }
    if (meta.bytes < MIN_BYTES) {
      await terminar(meta, 'descartada', 'vazia');
      log('aviso', `Gravação ${gid}: tinha só ${meta.bytes} bytes (${meta.ate + 1} pedaços), então foi descartada em vez de entregue (${porQue}).`);
      return { status: 422, corpo: { ok: false, erro: `A gravação guardada tem só ${meta.bytes} bytes: veio vazia, então foi descartada. Grave de novo.`, descartada: true } };
    }
    // O agente, a instância dele e o titular precisam ser os da gravação, agora e de novo logo antes de entregar.
    const confere = async (momento) => {
      const v = typeof conferirEntrega === 'function' ? await conferirEntrega(meta) : { ok: true };
      if (v && v.ok) return null;
      const motivo = (v && v.motivo) || 'o agente ou o titular mudou';
      await terminar(meta, 'descartada', `${momento}: ${motivo}`);
      log('aviso', `Gravação ${gid}: descartada sem entregar (${momento}): ${motivo}.`);
      return { status: 409, corpo: { ok: false, erro: `Não entreguei o áudio: ${motivo}. A gravação foi descartada.`, descartada: true, estado: 'descartada', final: true } };
    };
    const antes = await confere('antes de transcrever');
    if (antes) return antes;
    meta.estado = 'entregando'; meta.motivo = null; meta.ultimoEm = relogio();
    await gravaMeta(meta);
    let audio;
    try { audio = await montar(meta); } catch (e) {
      const motivo = `não consegui montar o áudio (${e.code || e.message})`;
      log('erro', `Gravação ${gid}: ${motivo}. Pedaços guardados: ${meta.ate + 1}. Tente Recuperar de novo ou descarte.`);
      await marcaFalha(meta, motivo);
      return { status: 500, corpo: { ok: false, erro: `Não consegui montar o áudio recuperado (${e.code || e.message}). Ele continua guardado: tente de novo ou descarte.`, estado: 'falhou' } };
    }
    const t = await voz.transcrever(audio.dados, audio.nome, audio.mime);
    if (t.erro) {
      log('erro', `Gravação ${gid}: a transcrição falhou (HTTP ${t.status}: ${t.erro}). Áudio de ${audio.dados.length} bytes. O áudio fica guardado; tente Recuperar de novo.`);
      await marcaFalha(meta, t.erro);
      return { status: t.status || 502, corpo: { ok: false, erro: `Não consegui transcrever o áudio recuperado: ${t.erro}`, estado: 'falhou' } };
    }
    const depois = await confere('antes de entregar');
    if (depois) return depois;
    const r = await entregarTexto(meta, `${AVISO_RECUPERADO}${MARCA_AUDIO}${t.texto}`);
    if (!r || !r.ok) {
      const motivo = (r && r.erro) || 'o envio ao agente falhou sem explicação';
      log('erro', `Gravação ${gid}: transcrevi, mas não consegui entregar ao agente ${meta.agente} (HTTP ${(r && r.status) || '?'}: ${motivo}). O áudio fica guardado; tente Recuperar de novo.`);
      await marcaFalha(meta, `a entrega ao agente falhou: ${motivo}`);
      return { status: (r && r.status) || 502, corpo: { ok: false, erro: `Transcrevi o áudio, mas não consegui entregá-lo ao agente: ${motivo}`, estado: 'falhou' } };
    }
    await terminar(meta, 'entregue', 'entregue ao agente');
    log('info', `Gravação ${gid} entregue ao agente ${meta.agente} (${porQue}; ${meta.ate + 1} pedaços, ${meta.bytes} bytes).`);
    return { status: 200, corpo: { ok: true, entregue: true, agente: meta.agente, pedacos: meta.ate + 1 } };
  }

  function recuperar(gid, quem) {
    if (!validaGid(gid)) return Promise.resolve({ status: 400, corpo: { ok: false, erro: 'Código de gravação inválido.' } });
    return comTrava(gid, () => entregaDentroDaTrava(gid, quem, 'pedido pela tela'));
  }

  /** Visão de uma gravação do titular (para a tela comparar com o IndexedDB). */
  async function obter(gid, quem) {
    if (!validaGid(gid)) return { status: 400, corpo: { ok: false, erro: 'Código de gravação inválido.' } };
    const meta = await lerMeta(gid);
    if (!meta || !doTitular(meta, quem) || FINAIS.includes(meta.estado)) return { status: 404, corpo: { ok: false, erro: 'Não achei essa gravação.' } };
    return { status: 200, corpo: { ok: true, gravacao: visao(meta) } };
  }

  /** Uma passada. NÃO entrega nada: só desfaz entregas penduradas e apaga o que passou da retenção (inclusive as marcas de estado final). */
  async function varrer() {
    if (varrendo) return;
    varrendo = true;
    try {
      let nomes;
      try { nomes = await fs.promises.readdir(raiz); } catch (e) {
        if (e.code === 'ENOENT') return;
        throw e;
      }
      const t = relogio();
      for (const gid of nomes) {
        if (!validaGid(gid)) continue;
        try {
          await comTrava(gid, async () => {
            const meta = await lerMeta(gid);
            if (!meta) {
              let st = null;
              try { st = await fs.promises.stat(dirDe(gid)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
              if (st && t - st.mtimeMs > LIM.retencao) await apaga(gid, 'retenção (sem meta.json legível)');
              return;
            }
            if (t - meta.ultimoEm > LIM.retencao) {
              if (!FINAIS.includes(meta.estado)) log('aviso', `Gravação ${gid} (${meta.estado}) passou de ${Math.round(LIM.retencao / 86400000)} dias guardada e foi apagada.`);
              await apaga(gid, 'retenção');
              return;
            }
            if (meta.estado === 'entregando' && t - meta.ultimoEm > LIM.orfa) {
              // o servidor caiu no meio da entrega: não repete sozinho (poderia chegar em dobro), a pessoa decide
              await marcaFalha(meta, 'o servidor reiniciou no meio da entrega; confira a conversa e recupere de novo se a mensagem não chegou');
              log('aviso', `Gravação ${gid}: ficou "entregando" sem terminar. Virou "falhou"; a pessoa decide se recupera de novo (confira a conversa antes).`);
              return;
            }
          });
        } catch (e) {
          log('erro', `Gravação ${gid}: a varredura falhou (${e.code || e.message}). Vou tentar de novo na próxima passada.`);
        }
      }
    } catch (e) {
      log('erro', `Gravações: a varredura não conseguiu ler ${raiz} (${e.code || e.message}). Confira a permissão da pasta de dados.`);
    } finally { varrendo = false; }
  }

  function iniciar() {
    if (timer) return;
    timer = setInterval(() => { varrer(); }, LIM.intervalo);
    if (timer.unref) timer.unref();
  }
  function parar() { if (timer) { clearInterval(timer); timer = null; } }
  /** Espera o que está em andamento (testes e fechamento do servidor). */
  async function aguardar() { await Promise.all([...trilhos.values()]); }

  return { receberLote, listar, obter, finalizar, descartar, recuperar, varrer, iniciar, parar, aguardar, raiz, LIM };
}

module.exports = { criarGravacoes, validaGid, mimeAceito, RX_GID, MARCA_AUDIO, AVISO_RECUPERADO };

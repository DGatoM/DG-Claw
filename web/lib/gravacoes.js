'use strict';
// Gravações à prova de queda: a tela manda os pedaços do MediaRecorder ao servidor enquanto grava; se a página
// morrer no meio (cadeado, sessão expirada, aba descarregada), o áudio já está aqui e pode ser recuperado.
// Este módulo só cuida de disco, montagem e entrega. As rotas, o login e o cadeado ficam no server.js.
//
// Disco (dentro de <dados>/gravacoes, pastas 0700 e arquivos 0600):
//   <gid>/meta.json   quem gravou (titular, agente, ator), estado, até que pedaço o servidor tem, bytes
//   <gid>/audio.<ext> os lotes, um depois do outro; só vale o que o meta.json conta (bytes)
// Estados: gravando -> entregando -> (apagada) | falhou. Entregue, finalizada e descartada apagam a pasta na hora.
//
// Dono: o titular da sessão ('dono' ou 'colaborador:<id>'). Outra sessão do mesmo titular enxerga e recupera
// (é o caso de reabrir o app). O colaborador só enxerga o que gravou, e só com o agente dele (`agenteFixo`).
// Nada daqui lista, abre ou apaga gravação de outro titular: para quem não é dono, a gravação "não existe" (404).

const fs = require('node:fs');
const path = require('node:path');
const { execFile: execFileCb } = require('node:child_process');
const { promisify } = require('node:util');

const RX_GID = /^[A-Za-z0-9_-]{8,64}$/;
const MARCA_AUDIO = '[áudio transcrito] ';   // a mesma de web/public/conversa-puro.js (teste confere)
const AVISO_RECUPERADO = '(áudio recuperado após o app fechar) ';
const ABERTAS = ['gravando', 'entregando', 'falhou'];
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

function criarGravacoes({ dataDir, log, agora, voz, entregarTexto, titularVale, execFile, ffmpeg, intervaloMs, orfaMs, retencaoMs, maxBytes, maxLoteBytes, maxAbertas, timeoutFfmpegMs }) {
  const raiz = path.join(dataDir, 'gravacoes');
  const relogio = () => (typeof agora === 'function' ? +agora() : Date.now());
  const executar = execFile || promisify(execFileCb);
  const bin = ffmpeg || 'ffmpeg';
  const LIM = {
    intervalo: intervaloMs || 60 * 1000,
    orfa: orfaMs || 10 * 60 * 1000,                 // sem lote novo há tanto tempo: a página morreu
    retencao: retencaoMs || 7 * 24 * 3600 * 1000,   // nada fica guardado além disto, qualquer que seja o estado
    bytes: maxBytes || 25 * 1024 * 1024,            // o teto de áudio que o serviço de transcrição aceita
    lote: maxLoteBytes || 8 * 1024 * 1024,
    abertas: maxAbertas || 5,
    ffmpegMs: timeoutFfmpegMs || 60 * 1000,
  };
  let semFfmpeg = false;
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
  function receberLote({ gid, quem, agente, mime, de, ate, dados }) {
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
        const abertas = (await metasDoTitular(quem)).filter((m) => ABERTAS.includes(m.estado)).length;
        if (abertas >= LIM.abertas) {
          return { status: 429, corpo: { ok: false, erro: `Já existem ${abertas} gravações abertas para você e o limite é ${LIM.abertas}. Recupere ou descarte as antigas antes de gravar outra.` } };
        }
        await fs.promises.mkdir(dirDe(gid), { recursive: true, mode: 0o700 });
        const t = relogio();
        meta = { gid, titular: quem.titular, agente, ator: quem.ator || null, mime: tipo, arquivo: `audio.${MIMES[tipo]}`, estado: 'gravando', ate: -1, bytes: 0, criadaEm: t, ultimoEm: t };
        await fs.promises.writeFile(path.join(dirDe(gid), meta.arquivo), '', { mode: 0o600 });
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
      const fh = await fs.promises.open(path.join(dirDe(gid), meta.arquivo), fs.constants.O_RDWR | fs.constants.O_CREAT, 0o600);
      try { await fh.write(dados, 0, dados.length, meta.bytes); } finally { await fh.close(); }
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

  /** O que o /send fez com o texto transcrito: o áudio some do disco. */
  function finalizar(gid, quem) {
    if (!validaGid(gid)) return Promise.resolve({ status: 400, corpo: { ok: false, erro: 'Código de gravação inválido.' } });
    return comTrava(gid, async () => {
      const meta = await lerMeta(gid);
      // Sem gravação (já entregue, já finalizada) a resposta é a mesma: a tela pode repetir sem medo.
      if (!meta) return { status: 200, corpo: { ok: true, existia: false } };
      if (!doTitular(meta, quem)) return { status: 404, corpo: { ok: false, erro: 'Não achei essa gravação.' } };
      await apaga(gid, 'finalizar');
      return { status: 200, corpo: { ok: true, existia: true } };
    });
  }

  function descartar(gid, quem) { return finalizar(gid, quem); }

  /** O /transcribe com este código já devolveu o texto à tela: não entregar de novo. Só apaga se for dele e ainda estiver gravando. */
  function completar(gid, quem) {
    if (!validaGid(gid)) return Promise.resolve(false);
    return comTrava(gid, async () => {
      const meta = await lerMeta(gid);
      if (!meta || !doTitular(meta, quem) || meta.estado !== 'gravando') return false;
      await apaga(gid, 'o /transcribe da própria tela');
      return true;
    });
  }

  async function lerAudio(meta) {
    const arq = path.join(dirDe(meta.gid), meta.arquivo);
    await fs.promises.truncate(arq, meta.bytes);   // sobra de uma queda no meio de um lote não entra
    return arq;
  }

  const ehAusente = (e) => e && (e.code === 'ENOENT' || /ENOENT/.test(String(e.message)));

  /** { dados, mime, nome, via } com o áudio inteiro: remux com ffmpeg, depois reencode, depois a concatenação crua. */
  async function montar(meta) {
    const entrada = await lerAudio(meta);
    const crua = async (via) => ({ dados: await fs.promises.readFile(entrada), mime: meta.mime, nome: `gravacao.${MIMES[meta.mime]}`, via });
    if (semFfmpeg) return crua('concatenacao');
    const dir = dirDe(meta.gid);
    const tentativas = [
      { saida: path.join(dir, `remux.${MIMES[meta.mime]}`), mime: meta.mime, args: ['-c', 'copy'], via: 'remux' },
      { saida: path.join(dir, 'recodificada.ogg'), mime: 'audio/ogg', args: ['-c:a', 'libopus', '-b:a', '32k'], via: 'recodificacao' },
    ];
    for (const t of tentativas) {
      try {
        await executar(bin, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', entrada, '-vn', ...t.args, t.saida], { timeout: LIM.ffmpegMs, maxBuffer: 65536 });
        const dados = await fs.promises.readFile(t.saida);
        if (dados.length >= MIN_BYTES) return { dados, mime: t.mime, nome: path.basename(t.saida), via: t.via };
        log('aviso', `Gravação ${meta.gid}: o ffmpeg (${t.via}) devolveu só ${dados.length} bytes. Tentei o próximo jeito.`);
      } catch (e) {
        if (ehAusente(e)) {
          semFfmpeg = true;
          log('aviso', `Gravação ${meta.gid}: o ffmpeg não está instalado neste servidor, então montei o áudio juntando os pedaços sem reprocessar. Instale o ffmpeg para o áudio recuperado sair mais limpo.`);
          return crua('concatenacao');
        }
        log('aviso', `Gravação ${meta.gid}: o ffmpeg (${t.via}) falhou (${String(e.message).split('\n')[0].slice(0, 200)}). Tentei o próximo jeito.`);
      }
    }
    log('aviso', `Gravação ${meta.gid}: o ffmpeg não conseguiu remontar o áudio; usei a junção crua dos pedaços.`);
    return crua('concatenacao');
  }

  async function marcaFalha(meta, motivo) {
    meta.estado = 'falhou'; meta.motivo = motivo;
    await gravaMeta(meta);
  }

  /** Monta, transcreve e entrega ao agente. Já dentro da trava da gravação. */
  async function entregaDentroDaTrava(gid, quem, porQue) {
    const meta = await lerMeta(gid);
    if (!meta || (quem && !doTitular(meta, quem))) return { status: 404, corpo: { ok: false, erro: 'Não achei essa gravação.' } };
    if (meta.estado !== 'gravando' && meta.estado !== 'falhou') {
      return { status: 409, corpo: { ok: false, erro: `Essa gravação está em "${meta.estado}" e não pode ser recuperada agora.`, estado: meta.estado } };
    }
    if (meta.bytes < MIN_BYTES) {
      await apaga(gid, 'recuperar vazia');
      log('aviso', `Gravação ${gid}: tinha só ${meta.bytes} bytes (${meta.ate + 1} pedaços), então foi descartada em vez de entregue (${porQue}).`);
      return { status: 422, corpo: { ok: false, erro: `A gravação guardada tem só ${meta.bytes} bytes: veio vazia, então foi descartada. Grave de novo.`, descartada: true } };
    }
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
      log('erro', `Gravação ${gid}: a transcrição falhou (HTTP ${t.status}: ${t.erro}). Montagem: ${audio.via}, ${audio.dados.length} bytes. O áudio fica guardado; tente Recuperar de novo.`);
      await marcaFalha(meta, t.erro);
      return { status: t.status || 502, corpo: { ok: false, erro: `Não consegui transcrever o áudio recuperado: ${t.erro}`, estado: 'falhou' } };
    }
    const r = await entregarTexto(meta, `${AVISO_RECUPERADO}${MARCA_AUDIO}${t.texto}`);
    if (!r || !r.ok) {
      const motivo = (r && r.erro) || 'o envio ao agente falhou sem explicação';
      log('erro', `Gravação ${gid}: transcrevi, mas não consegui entregar ao agente ${meta.agente} (HTTP ${(r && r.status) || '?'}: ${motivo}). O áudio fica guardado; tente Recuperar de novo.`);
      await marcaFalha(meta, `a entrega ao agente falhou: ${motivo}`);
      return { status: (r && r.status) || 502, corpo: { ok: false, erro: `Transcrevi o áudio, mas não consegui entregá-lo ao agente: ${motivo}`, estado: 'falhou' } };
    }
    await apaga(gid, 'a entrega');
    log('info', `Gravação ${gid} entregue ao agente ${meta.agente} (${porQue}; ${meta.ate + 1} pedaços, ${meta.bytes} bytes, montagem por ${audio.via}).`);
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
    if (!meta || !doTitular(meta, quem)) return { status: 404, corpo: { ok: false, erro: 'Não achei essa gravação.' } };
    return { status: 200, corpo: { ok: true, gravacao: visao(meta) } };
  }

  /** Uma passada: entrega as órfãs, desfaz entregas que ficaram penduradas e apaga o que passou da retenção. */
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
              log('aviso', `Gravação ${gid} (${meta.estado}) passou de ${Math.round(LIM.retencao / 86400000)} dias guardada e foi apagada.`);
              await apaga(gid, 'retenção');
              return;
            }
            if (meta.estado === 'entregando' && t - meta.ultimoEm > LIM.orfa) {
              // o servidor caiu no meio da entrega: não repete sozinho (poderia chegar em dobro), a pessoa decide
              await marcaFalha(meta, 'o servidor reiniciou no meio da entrega; confira a conversa e recupere de novo se a mensagem não chegou');
              log('aviso', `Gravação ${gid}: ficou "entregando" sem terminar. Virou "falhou"; a pessoa decide se recupera de novo (confira a conversa antes).`);
              return;
            }
            if (meta.estado !== 'gravando' || t - meta.ultimoEm <= LIM.orfa) return;
            if (typeof titularVale === 'function' && !titularVale(meta)) {
              log('aviso', `Gravação ${gid}: o titular ${meta.titular} não tem mais acesso. Descartada sem entregar.`);
              await apaga(gid, 'titular sem acesso');
              return;
            }
            const r = await entregaDentroDaTrava(gid, null, `órfã há mais de ${Math.round(LIM.orfa / 60000)} min, entregue pela varredura`);
            if (r.status !== 200) log('aviso', `Gravação ${gid}: a varredura não conseguiu entregar (HTTP ${r.status}: ${r.corpo.erro}).`);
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

  return { receberLote, listar, obter, finalizar, descartar, completar, recuperar, varrer, iniciar, parar, aguardar, raiz, LIM };
}

module.exports = { criarGravacoes, validaGid, mimeAceito, RX_GID, MARCA_AUDIO, AVISO_RECUPERADO };

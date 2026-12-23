'use strict';
// Pedido de permissão feito por um subagente. O tool_use dele não entra no transcript da conversa principal
// (<sessão>.jsonl): fica em <sessão>/subagents/agent-<id>.jsonl, e o agent-<id>.meta.json ao lado diz qual
// tool_use da conversa que o lançou. Os dois arquivos são escritos pelo agente e o Web tem mais privilégio do
// que ele: nada aqui segue atalho, espera por FIFO ou lê sem teto, e qualquer dúvida vira null.

const fs = require('node:fs');
const path = require('node:path');
const { confinar } = require('./rollout');
const { descreveUso } = require('./trilha');

const RX_ID = /^[A-Za-z0-9_-]{1,100}$/;
const CAUDA = 4 * 1024 * 1024;
const MAX_META = 64 * 1024;
const MAX_CACHE = 100;

function criarSubagentes({ avisaUmaVez }) {
  const cache = new Map(); // caminho -> { chave, valor }

  /**
   * Abre <sessão>/subagents/agent-<id><extensao> e devolve o que `ler(fd, stat, caminho)` devolver, ou null.
   * `transcript` é o caminho real do transcript principal, já confinado.
   */
  function abre(agente, transcript, id, extensao, ler) {
    const falha = (chave, motivo) => { avisaUmaVez(`sub|${agente.slug}|${chave}`, 'aviso', `Permissão de subagente de ${agente.nome}: ${motivo} O pedido fica sem detalhe e só o dono decide.`); return null; };
    if (typeof id !== 'string' || !RX_ID.test(id)) return falha('id', `o runner informou um id de subagente que não vale (${JSON.stringify(String(id).slice(0, 80))}).`);
    const caminho = path.join(path.dirname(transcript), path.basename(transcript, '.jsonl'), 'subagents', `agent-${id}${extensao}`);
    const c = confinar(caminho, agente.transcripts_dir, 'um arquivo de subagente');
    if (c.erro) return falha(caminho, c.erro);
    if (c.real !== caminho) return falha(caminho, `recusei ${caminho}: há um atalho no caminho. Nada foi lido.`);
    let fd;
    try {
      // O_NONBLOCK: sem ele, um FIFO no lugar do arquivo prenderia o Web na abertura.
      fd = fs.openSync(caminho, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      // O_NOFOLLOW só protege o último componente: uma pasta do meio trocada por atalho depois do confinar aparece aqui.
      if (fs.readlinkSync(`/proc/self/fd/${fd}`) !== caminho) return falha(caminho, `recusei ${caminho}: o arquivo aberto não é o que foi conferido. Nada foi lido.`);
      const st = fs.fstatSync(fd);
      if (!st.isFile()) return falha(caminho, `${caminho} não é um arquivo comum. Nada foi lido.`);
      return ler(fd, st, caminho, falha);
    } catch (e) {
      return falha(caminho, `não consegui ler ${caminho} (${e.code || 'erro inesperado'}).`);
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  function leTrecho(fd, inicio, tamanho) {
    const buf = Buffer.alloc(tamanho);
    let lido = 0;
    while (lido < tamanho) {
      const n = fs.readSync(fd, buf, lido, tamanho - lido, inicio + lido);
      if (!n) break;
      lido += n;
    }
    return buf.toString('utf8', 0, lido);
  }

  /** O comando do tool_use `toolUseId`, se ele existe no arquivo do subagente e ainda não tem resultado. */
  function procura(texto, toolUseId, cortado) {
    const linhas = texto.split('\n');
    if (cortado) linhas.shift();
    let achado = null;
    let visto = null; // nome e input do uso: o mesmo id com outro conteúdo é dúvida
    for (const linha of linhas) {
      if (!linha.includes(toolUseId)) continue;
      let o;
      // Linha quebrada que cita o pedido pode ser o resultado dele sendo gravado: dúvida.
      try { o = JSON.parse(linha); } catch (_) { return null; }
      const blocos = o && o.message && o.message.content;
      if (!Array.isArray(blocos)) continue;
      for (const b of blocos) {
        if (!b) continue;
        if (b.type === 'tool_result' && b.tool_use_id === toolUseId) return null;
        if (b.type !== 'tool_use' || b.id !== toolUseId) continue;
        const este = JSON.stringify([b.name, b.input]);
        if (visto !== null && este !== visto) return null;
        visto = este;
        achado = descreveUso(String(b.name || ''), b.input);
      }
    }
    return achado ? { id: toolUseId, ferramenta: achado.ferramenta, titulo: achado.titulo, comando: achado.comando } : null;
  }

  /** { id, ferramenta, titulo, comando } do pedido aberto pelo subagente, ou null. */
  function pendente(agente, transcript, subagente, toolUseId) {
    if (typeof toolUseId !== 'string' || !toolUseId || toolUseId.length > 200) return null;
    return abre(agente, transcript, subagente, '.jsonl', (fd, st, caminho) => {
      const chave = `${st.size}|${st.mtimeMs}|${toolUseId}`;
      const guardado = cache.get(caminho);
      if (guardado && guardado.chave === chave) return guardado.valor;
      const inicio = Math.max(0, st.size - CAUDA);
      const valor = procura(leTrecho(fd, inicio, st.size - inicio), toolUseId, inicio > 0);
      cache.delete(caminho);
      cache.set(caminho, { chave, valor });
      if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
      return valor;
    });
  }

  /** O tool_use que lançou o subagente (na conversa que o lançou), ou null. */
  function lancamento(agente, transcript, subagente) {
    return abre(agente, transcript, subagente, '.meta.json', (fd, st, caminho, falha) => {
      if (st.size > MAX_META) return falha(caminho, `${caminho} tem ${st.size} bytes, acima do limite de ${MAX_META}.`);
      let meta;
      // A mensagem do JSON.parse cita o conteúdo do arquivo: não vai para o log.
      try { meta = JSON.parse(leTrecho(fd, 0, st.size)); } catch (_) { return falha(caminho, `${caminho}: o arquivo não é um JSON válido.`); }
      return meta && typeof meta.toolUseId === 'string' && meta.toolUseId ? meta.toolUseId : falha(caminho, `${caminho} não diz o "toolUseId" de quem o lançou.`);
    });
  }

  return { pendente, lancamento };
}

module.exports = { criarSubagentes };

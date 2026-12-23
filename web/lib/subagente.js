'use strict';
// Quem lançou o subagente que pediu permissão: <sessão>/subagents/agent-<id>.meta.json diz qual tool_use da
// conversa o lançou. O arquivo é escrito pelo agente e o Web tem mais privilégio do que ele: nada aqui segue
// atalho, espera por FIFO ou lê sem teto, e qualquer dúvida vira null.

const fs = require('node:fs');
const path = require('node:path');
const { confinar } = require('./rollout');

const RX_ID = /^[A-Za-z0-9_-]{1,100}$/;
const MAX_META = 64 * 1024;

function criarSubagentes({ avisaUmaVez }) {
  /**
   * O tool_use que lançou o subagente (na conversa que o lançou), ou null. `transcript` é o caminho real do
   * transcript principal, já confinado.
   */
  function lancamento(agente, transcript, id) {
    const falha = (chave, motivo) => { avisaUmaVez(`sub|${agente.slug}|${chave}`, 'aviso', `Permissão de subagente de ${agente.nome}: ${motivo} Só o dono decide este pedido.`); return null; };
    if (typeof id !== 'string' || !RX_ID.test(id)) return falha('id', `o runner informou um id de subagente que não vale (${JSON.stringify(String(id).slice(0, 80))}).`);
    const caminho = path.join(path.dirname(transcript), path.basename(transcript, '.jsonl'), 'subagents', `agent-${id}.meta.json`);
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
      if (st.size > MAX_META) return falha(caminho, `${caminho} tem ${st.size} bytes, acima do limite de ${MAX_META}.`);
      const buf = Buffer.alloc(st.size);
      const lido = fs.readSync(fd, buf, 0, st.size, 0);
      let meta;
      // A mensagem do JSON.parse cita o conteúdo do arquivo: não vai para o log.
      try { meta = JSON.parse(buf.toString('utf8', 0, lido)); } catch (_) { return falha(caminho, `${caminho}: o arquivo não é um JSON válido.`); }
      return meta && typeof meta.toolUseId === 'string' && meta.toolUseId ? meta.toolUseId : falha(caminho, `${caminho} não diz o "toolUseId" de quem o lançou.`);
    } catch (e) {
      return falha(caminho, `não consegui ler ${caminho} (${e.code || 'erro inesperado'}).`);
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  return { lancamento };
}

module.exports = { criarSubagentes };

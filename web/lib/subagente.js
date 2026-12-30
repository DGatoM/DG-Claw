'use strict';
// De quem é o trabalho do subagente que pediu permissão: <sessão>/subagents/agent-<id>.meta.json diz qual tool_use da
// conversa o lançou, e agent-<id>.jsonl diz se ele recebeu outra instrução depois. Os arquivos são escritos pelo agente, e o Web tem mais privilégio do que ele: nada aqui segue
// atalho, espera por FIFO ou lê sem teto, e qualquer dúvida vira null.

const fs = require('node:fs');
const path = require('node:path');
const { confinar } = require('./rollout');

const RX_ID = /^[A-Za-z0-9_-]{1,100}$/;
const MAX_META = 64 * 1024;
const MAX_CONVERSA = 16 * 1024 * 1024;

/** A linha é uma instrução ao subagente? O que o próprio Claude Code grava não é: na dúvida, conta como instrução. */
function instrucao(o) {
  if (o.type !== 'user' && !(o.type === 'attachment' && o.attachment && o.attachment.type === 'queued_command')) return false;
  if (o.type === 'attachment') return o.attachment.commandMode !== 'task-notification';
  const c = o.message && o.message.content;
  if (Array.isArray(c) && c.length && c.every((b) => b && b.type === 'tool_result')) return false;
  if (o.origin) return o.origin.kind !== 'task-notification';
  return o.isMeta !== true && o.isCompactSummary !== true;
}

/**
 * Abre um registro escrito pelo agente, só se for um arquivo comum dentro de transcripts_dir, sem atalho e até `teto`
 * bytes, e devolve `ler(conteudo, falha, versao)`. `falha(chave, motivo)` é quem registra e devolve null.
 */
function lerDoAgente(agente, caminho, teto, falha, ler) {
  const c = confinar(caminho, agente.transcripts_dir, 'um registro de sessão');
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
    if (st.size > teto) return falha(caminho, `${caminho} tem ${st.size} bytes, acima do limite de ${teto}.`);
    const conteudo = () => { const buf = Buffer.alloc(st.size); if (fs.readSync(fd, buf, 0, st.size, 0) !== st.size) throw new Error('leitura incompleta'); return buf.toString('utf8'); };
    return ler(conteudo, (motivo) => falha(caminho, `${caminho} ${motivo}`), `${caminho}|${st.size}|${st.mtimeMs}`);
  } catch (e) {
    return falha(caminho, `não consegui ler ${caminho} (${e.code || 'erro inesperado'}).`);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function criarSubagentes({ avisaUmaVez }) {
  const conferidas = new Map(); // slug -> { chave, valor }: a conversa não muda enquanto o pedido espera

  /** Abre `agent-<id><sufixo>` com as conferências e devolve `ler(conteudo, falha)`; qualquer dúvida vira null. */
  function comArquivo(agente, transcript, id, sufixo, teto, ler) {
    const falha = (chave, motivo) => { avisaUmaVez(`sub|${agente.slug}|${chave}`, 'aviso', `Permissão de subagente de ${agente.nome}: ${motivo} Só o dono decide este pedido.`); return null; };
    if (typeof id !== 'string' || !RX_ID.test(id)) return falha('id', `o runner informou um id de subagente que não vale (${JSON.stringify(String(id).slice(0, 80))}).`);
    const caminho = path.join(path.dirname(transcript), path.basename(transcript, '.jsonl'), 'subagents', `agent-${id}${sufixo}`);
    return lerDoAgente(agente, caminho, teto, falha, ler);
  }

  /**
   * O tool_use que lançou o subagente (na conversa que o lançou), ou null. `transcript` é o caminho real do
   * transcript principal, já confinado.
   */
  function lancamento(agente, transcript, id) {
    return comArquivo(agente, transcript, id, '.meta.json', MAX_META, (conteudo, falha) => {
      let meta;
      // A mensagem do JSON.parse cita o conteúdo do arquivo: não vai para o log.
      try { meta = JSON.parse(conteudo()); } catch (_) { return falha('não é um JSON válido.'); }
      return meta && typeof meta.toolUseId === 'string' && meta.toolUseId ? meta.toolUseId : falha('não diz o "toolUseId" de quem o lançou.');
    });
  }

  /**
   * O subagente fez a chamada `toolUseId` tendo recebido só a instrução que o lançou? Pelo terminal dá para falar direto com
   * ele, e a conversa principal não registra. Sem a chamada no arquivo, uma instrução recente também pode faltar: não prova.
   */
  function soOLancamento(agente, transcript, id, toolUseId) {
    return comArquivo(agente, transcript, id, '.jsonl', MAX_CONVERSA, (conteudo, falha, arquivo) => {
      const chave = `${arquivo}|${toolUseId}`;
      const guardado = conferidas.get(agente.slug);
      if (guardado && guardado.chave === chave) return guardado.valor;
      let instrucoes = 0;
      let chamou = false;
      try {
        for (const l of conteudo().split('\n')) {
          if (!l.trim()) continue;
          const o = JSON.parse(l);
          if (instrucao(o)) instrucoes++;
          const c = o.type === 'assistant' && o.message && o.message.content;
          if (Array.isArray(c) && c.some((b) => b && b.type === 'tool_use' && b.id === toolUseId)) chamou = true;
        }
      } catch (_) { return falha('está incompleto ou tem uma linha que não é um JSON válido.'); }
      const valor = chamou && instrucoes === 1;
      conferidas.set(agente.slug, { chave, valor });
      return valor;
    }) === true;
  }

  return { lancamento, soOLancamento };
}

module.exports = { criarSubagentes, instrucao, lerDoAgente };

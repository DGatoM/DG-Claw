'use strict';
// "Responder a uma mensagem antiga": a primeira linha do texto que vai ao agente diz a qual mensagem a pessoa responde.
//
//   [respondendo a <id> (ep <ep>, DD/MM HH:MM, <autor>): "<trecho>"]
//   <o texto da pessoa>
//
// O trecho vem da conversa e é dado não confiável: o montador o reduz a uma linha, sem aspas duplas e sem
// caracteres de controle, para que nada nele feche a linha antes da hora ou imite outra. O leitor da thread
// (thread.js) faz o caminho de volta e devolve `responde_a` à tela. Claude e Codex passam pelo mesmo leitor.

const { semInvisiveis } = require('./invisiveis');

const MAX_TRECHO = 200;
const RX_PREFIXO = /^\[respondendo a ([0-9a-f]{8,32}) \(ep (\d{1,16}(?:\.\d{1,9})?), (\d{2}\/\d{2} \d{2}:\d{2}), ([^()[\]"\n]{1,60})\): "([^"\n]{0,200})"\](?:\n|$)/u;

/** O rótulo de quem falou: a pessoa é "pessoa" (o mesmo que o envelope usa), o agente é o nome dele. */
function autorDe(msg, agente) {
  if (msg.origin === 'dono') {
    if (msg.via === 'whatsapp') return 'contato do WhatsApp';
    if (msg.via === 'telegram') return 'contato do Telegram';
    return /^colaborador:/i.test(msg.quem || '') ? 'colaborador do painel' : 'pessoa';
  }
  return String(agente && agente.nome ? agente.nome : 'agente').replace(/[\u0000-\u001f\u007f-\u009f()[\]"]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'agente';
}

/** Uma linha só, sem controle, com "'" no lugar de aspas duplas, até 200 caracteres. */
function trechoDe(texto) {
  const limpo = semInvisiveis(texto)
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/"/g, "'")
    // Marcação como <system-reminder> não chega ao runner como tag: vira ‹…›, e o painel mostra a mesma citação que o agente recebe.
    .replace(/</g, '\u2039').replace(/>/g, '\u203a')
    .replace(/\s+/g, ' ')
    .trim();
  const letras = Array.from(limpo);
  return letras.length > MAX_TRECHO ? letras.slice(0, MAX_TRECHO - 1).join('').trimEnd() + '…' : limpo;
}

/** A linha de citação (sem a quebra de linha final) para a mensagem `msg` da thread. */
function linhaDe(msg, agente) {
  const dm = String(msg.dia || '').slice(0, 5);
  return `[respondendo a ${msg.id} (ep ${msg.ep}, ${dm} ${msg.hhmm}, ${autorDe(msg, agente)}): "${trechoDe(msg.text)}"]`;
}

/** Tira a linha de citação do começo do texto. Devolve { texto, responde_a } (responde_a é null se não havia). */
function extrai(texto) {
  const t = String(texto || '');
  const m = RX_PREFIXO.exec(t);
  if (!m) return { texto: t, responde_a: null };
  return {
    texto: t.slice(m[0].length).trim(),
    responde_a: { id: m[1], ep: Number(m[2]), hora: m[3], autor: m[4].trim(), trecho: m[5] },
  };
}

module.exports = { linhaDe, extrai, trechoDe, autorDe, MAX_TRECHO };

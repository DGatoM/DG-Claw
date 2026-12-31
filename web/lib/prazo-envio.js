'use strict';
// Prazo para RECEBER o corpo de um pedido. O requestTimeout do servidor fica em 1 hora por causa do envio de até
// 1 GB a um app (docs/APPS-WEB.md); todo o resto continua com 5 minutos, por este temporizador. Ele só olha o
// recebimento: resposta longa (SSE, download) não é afetada. Quem já conferiu o dono chama req.dgPrazoLongo().

const PRAZO_ENVIO_MS = 5 * 60 * 1000;

function prazoDeEnvio(req, res, ms) {
  if (!req.headers['transfer-encoding'] && !(Number(req.headers['content-length']) > 0)) return;
  const { socket } = req;
  let relogio;
  // Sem socket (ou pedido abortado) não há mais o que receber: o temporizador não pode segurar o pedido por 5 minutos.
  const cancela = () => { clearTimeout(relogio); socket.removeListener('close', cancela); };
  relogio = setTimeout(() => { cancela(); if (!req.complete) socket.destroy(); }, ms || PRAZO_ENVIO_MS);
  if (relogio.unref) relogio.unref();
  socket.once('close', cancela);
  req.once('aborted', cancela);
  req.dgPrazoLongo = cancela;
  res.once('close', () => { if (req.complete) cancela(); });
}

module.exports = { prazoDeEnvio, PRAZO_ENVIO_MS };

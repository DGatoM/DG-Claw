'use strict';
// Prazo para RECEBER o corpo de um pedido. O requestTimeout do servidor fica em 1 hora por causa do envio de até
// 1 GB a um app (docs/APPS-WEB.md); todo o resto continua com 5 minutos, por este temporizador. Ele só olha o
// recebimento: resposta longa (SSE, download) não é afetada. Quem já conferiu o dono chama req.dgPrazoLongo().

const PRAZO_ENVIO_MS = 5 * 60 * 1000;

function prazoDeEnvio(req, res, ms) {
  if (!req.headers['transfer-encoding'] && !(Number(req.headers['content-length']) > 0)) return;
  const relogio = setTimeout(() => { if (!req.complete) req.socket.destroy(); }, ms || PRAZO_ENVIO_MS);
  if (relogio.unref) relogio.unref();
  req.dgPrazoLongo = () => clearTimeout(relogio);
  res.once('close', () => { if (req.complete) clearTimeout(relogio); });
}

module.exports = { prazoDeEnvio, PRAZO_ENVIO_MS };

'use strict';
// Período de boas-vindas do aviso de segurança: os 7 primeiros dias da PRIMEIRA instalação. O install.sh grava
// <dataDir>/instalado-em (data ISO, modo 600) uma vez, só em instalação nova. Neste período a janela de segurança
// não abre sozinha (o selo continua). Docs: docs/RONDA-DE-SEGURANCA.md.
//
// Qualquer dúvida vale como "período encerrado": instalação antiga (sem o arquivo), arquivo ilegível, fora do formato,
// link simbólico ou data no futuro. Assim o aviso nunca fica mudo por engano.

const fs = require('node:fs');
const path = require('node:path');

const DIAS = 7;
const RX_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** ISO do fim do período, ou null quando ele já acabou (ou nunca existiu). */
function boasVindasAte({ dataDir, agora, log }) {
  const arq = path.join(dataDir, 'instalado-em');
  let bruto;
  try {
    const st = fs.lstatSync(arq);
    if (!st.isFile() || st.size > 64) return null;
    bruto = fs.readFileSync(arq, 'utf8').trim();
  } catch (e) {
    if (e.code !== 'ENOENT' && log) log('aviso', `Segurança: não consegui ler ${arq} (${e.code || e.message}); o período de boas-vindas vale como encerrado.`);
    return null;
  }
  const inicio = RX_ISO.test(bruto) ? Date.parse(bruto) : NaN;
  if (Number.isNaN(inicio)) return null;
  const t = typeof agora === 'function' ? agora() : Date.now();
  const fim = inicio + DIAS * 24 * 3600 * 1000;
  if (inicio > t || fim <= t) return null;
  return new Date(fim).toISOString();
}

module.exports = { boasVindasAte, DIAS };

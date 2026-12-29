'use strict';
// Citação e modo seguro: agente com qualquer registro de incidente em .dgclaw não cita mensagem antiga. Só a existência
// importa, o conteúdo nunca é aberto e nenhum atalho é seguido. A casa é gravável pelo agente, então o incidente visto
// vira uma marca permanente na pasta de dados do Web, que o container não alcança.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

/** Devolve 'incidente', 'duvida' (não deu para conferir) ou null (sem incidente). */
function olharCasa(casa) {
  const tipo = (alvo) => {
    try { return fs.lstatSync(alvo); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  };
  try {
    if (!casa || !fs.lstatSync(casa).isDirectory()) return 'duvida';
    const dg = path.join(casa, '.dgclaw');
    const raiz = tipo(dg);
    if (!raiz) return null;
    if (!raiz.isDirectory()) return 'duvida';
    const marca = tipo(path.join(dg, 'modo-seguro.json'));
    if (marca) return marca.isFile() ? 'incidente' : 'duvida';
    for (const nome of ['quarentena', 'modo-seguro']) {
      const pasta = path.join(dg, nome);
      const st = tipo(pasta);
      if (!st) continue;
      if (!st.isDirectory()) return 'duvida';
      const aberta = fs.opendirSync(pasta);
      try { if (aberta.readSync()) return 'incidente'; } finally { aberta.closeSync(); }
    }
    return null;
  } catch (_) { return 'duvida'; }
}

// Incidente visto cuja marca não coube no disco: vale enquanto o Web estiver de pé.
const semMarca = new Set();

/** 'incidente', 'duvida' ou null, consultando antes a marca guardada da instância e gravando-a ao ver um incidente. */
function bloqueioDeCitacao({ dataDir, instancia, casa, log }) {
  const pasta = path.join(dataDir, 'citacao-bloqueada');
  const marca = path.join(pasta, crypto.createHash('sha256').update(String(instancia)).digest('hex'));
  if (semMarca.has(marca)) return 'incidente';
  try { fs.lstatSync(marca); return 'incidente'; } catch (e) {
    if (e.code !== 'ENOENT') { log('erro', `Citação: não consegui conferir a marca de modo seguro em ${marca}: ${e.message}. Confira a pasta de dados do Web.`); return 'duvida'; }
  }
  const visto = olharCasa(casa);
  if (visto === 'incidente') {
    try {
      fs.mkdirSync(pasta, { recursive: true, mode: 0o700 });
      fs.writeFileSync(marca, '', { flag: 'wx', mode: 0o600 });
    } catch (e) {
      if (e.code !== 'EEXIST') { semMarca.add(marca); log('erro', `Citação: não consegui gravar a marca de modo seguro em ${marca}: ${e.message}. A citação foi recusada; confira a pasta de dados do Web.`); }
    }
  }
  return visto;
}

module.exports = { bloqueioDeCitacao };

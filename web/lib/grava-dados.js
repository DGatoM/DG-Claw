'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { gravaArquivoSeguro } = require('./grava-seguro');
const { abreArquivoConfinado, fecha } = require('./casa-fd');

/**
 * Grava <pasta de dados do Web>/<subpasta>/<arquivo> de forma atômica, só para o usuário do serviço.
 * A pasta de dados pode ser um link simbólico do administrador: vale o caminho real dela. Abaixo dele nenhum link é seguido.
 */
function gravaNosDados(arquivo, texto) {
  const pasta = path.dirname(arquivo), raiz = fs.realpathSync.native(path.dirname(pasta));
  const uid = process.getuid(), gid = process.getgid();
  gravaArquivoSeguro(path.join(raiz, path.basename(pasta), path.basename(arquivo)), texto, {
    raiz, pasta: { modo: 0o700, uid, gid }, uid, gid, modo: 0o600,
  });
}

/**
 * Lê um arquivo gravado por gravaNosDados, com a mesma regra de links, e só se for um arquivo comum.
 * Com `selo` igual ao atual, não lê de novo e devolve só { selo }. Senão, { selo, texto }.
 */
function leDosDados(arquivo, selo) {
  const pasta = path.dirname(arquivo), raiz = fs.realpathSync.native(path.dirname(pasta));
  const { fd, st } = abreArquivoConfinado(path.join(raiz, path.basename(pasta), path.basename(arquivo)), raiz);
  try {
    const atual = `${st.mtimeMs}:${st.size}`;
    return atual === selo ? { selo: atual } : { selo: atual, texto: fs.readFileSync(fd, 'utf8') };
  } finally { fecha(fd); }
}

module.exports = { gravaNosDados, leDosDados };

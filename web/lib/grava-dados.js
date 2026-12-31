'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { gravaArquivoSeguro } = require('./grava-seguro');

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

module.exports = { gravaNosDados };

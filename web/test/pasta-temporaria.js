'use strict';
// Cada arquivo de teste roda num processo próprio. Aqui o processo ganha uma pasta temporária só dele, que passa a
// ser o TMPDIR: tudo o que o teste (ou um programa que ele abre) cria com os.tmpdir() cai dentro dela, e ela é
// apagada na saída, com o teste passando ou falhando. Sem isto, cada rodada da suíte deixava milhares de pastas.
// O nome é curto porque os testes abrem sockets aí dentro, e o caminho de um socket tem limite de tamanho.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'dgt-'));
fs.chmodSync(raiz, 0o755); // há teste que roda parte do trabalho com o uid do agente e precisa atravessar a pasta
process.env.TMPDIR = raiz;
process.on('exit', () => {
  try { fs.rmSync(raiz, { recursive: true, force: true, maxRetries: 3 }); } catch (e) {
    process.stderr.write(`Não consegui apagar a pasta temporária do teste (${raiz}): ${e.code || e.message}\n`);
  }
});

module.exports = { raiz };

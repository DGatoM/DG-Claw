'use strict';
// Cada arquivo de teste roda num processo próprio. Aqui o processo ganha uma pasta temporária só dele, que passa a
// ser o TMPDIR: tudo o que o teste (ou um programa que ele abre) cria com os.tmpdir() cai dentro dela, e ela é
// apagada na saída, com o teste passando ou falhando. Sem isto, cada rodada da suíte deixava milhares de pastas.
// O nome é curto porque os testes abrem sockets aí dentro, e o caminho de um socket tem limite de tamanho.
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

// Como root, um teste com o caminho errado poderia trocar a senha do painel ou mudar outro arquivo do servidor. Com um usuário
// comum, quem recusa é o próprio sistema. Como root, só num container em que não exista nada do DG Claw.
const emContainer = ['/.dockerenv', '/run/.containerenv'].some((f) => fs.existsSync(f));
const temDgClaw = ['/etc/dgclaw', '/var/lib/dgclaw', '/opt/dgclaw'].some((p) => fs.existsSync(p));
if (process.getuid && process.getuid() === 0 && (!emContainer || temDgClaw)) {
  throw new Error('Os testes do Web não rodam como root. Copie o repositório para uma pasta temporária e rode com um usuário comum, ou use um container descartável sem o DG Claw.');
}

const raiz = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'dgt-'));
fs.chmodSync(raiz, 0o755); // há teste que roda parte do trabalho com o uid do agente e precisa atravessar a pasta
process.env.TMPDIR = raiz;
process.on('exit', () => {
  // O rm do sistema percorre a árvore por descritor de pasta: trocar uma subpasta por link no meio da limpeza não o leva
  // para fora daqui. O fs.rmSync percorre por caminho e não dá essa garantia quando a suíte roda como root.
  const r = spawnSync('/bin/rm', ['-rf', '--', raiz], { encoding: 'utf8', cwd: '/' });
  if (r.status === 0) return;
  process.stderr.write(`Não consegui apagar a pasta temporária do teste (${raiz}): ${r.error ? r.error.code : r.stderr.trim()}\n`);
  if (!process.exitCode) process.exitCode = 1;
});

module.exports = { raiz };

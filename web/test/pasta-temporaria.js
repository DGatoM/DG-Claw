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
const root = Boolean(process.getuid) && (process.getuid() === 0 || process.geteuid() === 0); // o efetivo é o que abre os arquivos
if (root && (!emContainer || temDgClaw)) {
  throw new Error('Os testes do Web não rodam como root. Copie o repositório para uma pasta temporária e rode com um usuário comum, ou use um container descartável sem o DG Claw.');
}

const base = fs.realpathSync(os.tmpdir());
const st = fs.statSync(base);
// O dono da pasta de cima pode trocar a nossa por um link, e sem o sticky bit (o do /tmp) quem escreve nela também.
if (root && (st.uid !== 0 || ((st.mode & 0o022) && !(st.mode & 0o1000)))) {
  throw new Error(`Como root, os testes não usam ${base}: outros usuários podem trocar as pastas criadas ali. Aponte o TMPDIR para uma pasta só sua.`);
}
const raiz = fs.mkdtempSync(path.join(base, 'dgt-'));
const fd = fs.openSync(raiz, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
fs.fchmodSync(fd, 0o755); // há teste que roda parte do trabalho com o uid do agente e precisa atravessar a pasta
fs.closeSync(fd);
process.env.TMPDIR = raiz;
function limpa() {
  // O rm do sistema percorre a árvore por descritor de pasta: trocar uma subpasta por link no meio da limpeza não o leva
  // para fora daqui. O fs.rmSync percorre por caminho e não dá essa garantia quando a suíte roda como root.
  const r = spawnSync('/bin/rm', ['-rf', '--', raiz], { encoding: 'utf8', cwd: '/' });
  if (r.status === 0) return;
  process.stderr.write(`Não consegui apagar a pasta temporária do teste (${raiz}): ${r.error ? r.error.code : r.stderr.trim()}\n`);
  if (!process.exitCode) process.exitCode = 1;
}
process.on('exit', limpa);
// Interrompido (Ctrl+C, rodada cancelada), o Node não emite 'exit': limpa e termina pelo mesmo sinal.
for (const sinal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sinal, () => { limpa(); process.kill(process.pid, sinal); });

module.exports = { raiz };

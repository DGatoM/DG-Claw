'use strict';

const fs = require('node:fs');
const { lerEnvTexto } = require('../lib/config');

try {
  const [arquivo, pid] = process.argv.slice(2);
  let fonte = arquivo === '-' ? 0 : arquivo;
  let pasta;
  if (/^[1-9][0-9]*$/.test(pid)) {
    const ambiente = fs.readFileSync('/proc/' + pid + '/environ', 'utf8').split('\0');
    for (const linha of ambiente) {
      if (linha.startsWith('DGCLAW_WEB_DATA=')) pasta = linha.slice('DGCLAW_WEB_DATA='.length);
      if (linha.startsWith('DGCLAW_WEB_ENV=')) fonte = linha.slice('DGCLAW_WEB_ENV='.length) || fonte;
    }
  }
  if (pasta === undefined) {
    try { pasta = lerEnvTexto(fs.readFileSync(fonte, 'utf8')).DGCLAW_WEB_DATA; }
    catch (erro) { if (erro.code !== 'ENOENT') throw erro; }
  }
  process.stdout.write(pasta || '/var/lib/dgclaw/web');
} catch { process.exitCode = 1; }

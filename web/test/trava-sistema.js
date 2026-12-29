'use strict';
// Teste nunca escreve na instalação da máquina. Numa VPS com o DG Claw instalado, um teste rodado como root pode trocar
// a senha real do painel. Aqui toda escrita do Node em /etc, /opt/dgclaw, /var/lib/dgclaw e /run falha na hora com o
// motivo, e o arquivo de teste termina reprovado mesmo que o código testado engula o erro.
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { syncBuiltinESMExports } = require('node:module');

// A trava cobre as escritas do Node, não as de um shell aberto pelo teste. Onde o DG Claw está instalado, root não roda a suíte.
if (process.getuid && process.getuid() === 0 && fs.existsSync('/etc/dgclaw/web.env')) {
  throw new Error('Os testes do Web não rodam como root numa máquina com o DG Claw instalado. Copie o repositório para uma pasta temporária e rode com um usuário comum.');
}

const PROIBIDOS = ['/etc', '/opt/dgclaw', '/var/lib/dgclaw', '/run'];
const lstat = fs.lstatSync; const readlink = fs.readlinkSync;
const texto = (alvo) => (alvo instanceof URL ? fileURLToPath(alvo) : String(alvo));

/** O caminho a que o sistema chega: anda parte por parte, segue cada link (mesmo com destino que ainda não existe) e só
    então aplica o "..". Com `noLink`, a última parte não é seguida: a função mexe no próprio link (apagar, renomear). */
function resolve(alvo, noLink) {
  const bruto = texto(alvo);
  const faltam = (path.isAbsolute(bruto) ? bruto : `${process.cwd()}/${bruto}`).split('/');
  let p = '/'; let links = 0;
  while (faltam.length) {
    const parte = faltam.shift();
    if (!parte || parte === '.') continue;
    if (parte === '..') { p = path.dirname(p); continue; }
    const q = path.join(p, parte);
    let link = null;
    if (!(noLink && !faltam.some(Boolean))) { try { if (lstat(q).isSymbolicLink()) link = readlink(q); } catch (_) { /* ainda não existe */ } }
    if (link === null) { p = q; continue; }
    if (++links > 40) return p; // laço de links: o sistema também recusa
    if (path.isAbsolute(link)) p = '/';
    faltam.unshift(...link.split('/'));
  }
  return p;
}
function doSistema(alvo, noLink) {
  if (typeof alvo === 'number' || alvo === undefined || alvo === null) return false;
  const p = resolve(alvo, noLink);
  return PROIBIDOS.some((d) => p === d || p.startsWith(`${d}/`));
}

const escritas = [];
function barra(funcao, alvo) {
  escritas.push(`${funcao}(${alvo})`);
  throw Object.assign(new Error(`O teste tentou escrever em ${alvo} (${funcao}), que é da instalação da máquina. Use um caminho dentro da pasta temporária (DGCLAW_WEB_ENV, no caso do web.env).`), { code: 'ETESTE_NO_SISTEMA' });
}
const { O_WRONLY, O_RDWR, O_CREAT, O_TRUNC } = fs.constants;
const abreParaEscrever = (flags) => (typeof flags === 'number'
  ? (flags & (O_WRONLY | O_RDWR | O_CREAT | O_TRUNC)) !== 0
  : typeof flags === 'string' && /[wa+]/.test(flags));

// nome da função -> posições dos argumentos que são destino de escrita
const DESTINOS = {
  writeFile: [0], appendFile: [0], truncate: [0], rm: [0], rmdir: [0], unlink: [0], mkdir: [0], mkdtemp: [0],
  chmod: [0], lchmod: [0], chown: [0], lchown: [0], utimes: [0], lutimes: [0], createWriteStream: [0],
  rename: [0, 1], copyFile: [1], cp: [1], link: [1], symlink: [1],
};
const NO_LINK = new Set(['rm', 'rmdir', 'unlink', 'mkdir', 'lchmod', 'lchown', 'lutimes', 'rename', 'link', 'symlink']);
function troca(obj, nome, posicoes) {
  const noLink = NO_LINK.has(nome.replace(/Sync$/, ''));
  const original = obj[nome];
  if (typeof original !== 'function') return;
  const comTrava = function comTrava(...args) {
    for (const i of posicoes(args)) if (doSistema(args[i], noLink)) barra(nome, args[i]);
    return original.apply(this, args);
  };
  obj[nome] = Object.assign(comTrava, original);
}
for (const [nome, pos] of Object.entries(DESTINOS)) {
  troca(fs, nome, () => pos);
  troca(fs, `${nome}Sync`, () => pos);
  // a versão com promessa recusa pela promessa, como a original
  const naPromessa = fs.promises[nome];
  if (typeof naPromessa === 'function') { troca(fs.promises, nome, () => pos); const t = fs.promises[nome]; fs.promises[nome] = async (...a) => t(...a); }
}
troca(fs, 'open', (a) => (abreParaEscrever(a[1]) ? [0] : []));
troca(fs, 'openSync', (a) => (abreParaEscrever(a[1]) ? [0] : []));
troca(fs.promises, 'open', (a) => (abreParaEscrever(a[1]) ? [0] : []));
const abreNaPromessa = fs.promises.open;
fs.promises.open = async (...a) => abreNaPromessa(...a);
syncBuiltinESMExports();

process.on('exit', () => {
  if (!escritas.length) return;
  process.stderr.write(`Teste reprovado: tentou escrever na instalação da máquina: ${[...new Set(escritas)].join(', ')}\n`);
  if (!process.exitCode) process.exitCode = 1;
});

// Programas Node abertos pelo teste com o ambiente dele levam a mesma trava.
const opcao = `--require=${JSON.stringify(__filename)}`; // entre aspas: a pasta do repositório pode ter espaço no nome
if (!String(process.env.NODE_OPTIONS || '').includes(opcao)) {
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS || ''} ${opcao}`.trim();
}

module.exports = { doSistema };

'use strict';
// Acesso a arquivos por descritor, para o Web (root no host) operar em pastas que também são usadas pelos agentes.
//   - abrePasta desce da raiz confiável um componente por vez, sempre relativo ao descritor anterior
//     (/proc/self/fd/<fd>/<nome>, o equivalente a um openat), sem seguir link;
//   - abreArquivoConfinado abre um arquivo comum dentro da raiz, descendo do mesmo jeito.
// Sem /proc não há como garantir isso, e a operação é recusada.

const fs = require('node:fs');
const path = require('node:path');

const C = fs.constants;
const FLAGS_PASTA = C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW;
const FLAGS_ARQUIVO = C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK;

let temProc = false;
function exigeProc() {
  if (!temProc) temProc = fs.existsSync('/proc/self/fd');
  if (!temProc) throw erro('SEM_PROC', 'este sistema não tem /proc, então o acesso seguro a arquivos não é possível');
}

function erro(codigo, mensagem) {
  const e = new Error(mensagem);
  e.code = codigo;
  return e;
}

/** Caminho de `nome` relativo à pasta aberta em `fd`. */
const viaFd = (fd, nome) => `/proc/self/fd/${fd}/${nome}`;

const fecha = (fd) => { try { fs.closeSync(fd); } catch (_) { /* já fechado */ } };

/** Abre a subpasta `nome` da pasta aberta em `fdPai`. Se `nome` for um link, o erro sai com code 'ELOOP'. */
function abreFilho(fdPai, nome) {
  try {
    return fs.openSync(viaFd(fdPai, nome), FLAGS_PASTA);
  } catch (e) {
    if (e.code === 'ENOTDIR' || e.code === 'ELOOP') {
      let link = false;
      try { link = fs.lstatSync(viaFd(fdPai, nome)).isSymbolicLink(); } catch (_) { /* sumiu: fica o erro original */ }
      e.code = link ? 'ELOOP' : 'ENOTDIR';
    }
    throw e;
  }
}

/** Cria a pasta `nome` dentro de `fdPai`, acerta dono e modo pelo descritor e devolve o descritor. */
function criaFilho(fdPai, nome, { modo, uid, gid }) {
  fs.mkdirSync(viaFd(fdPai, nome), { mode: 0o700 });
  const fd = abreFilho(fdPai, nome);
  try {
    // A pasta acabou de nascer: se o que abriu já tem algo dentro, é outra, e o dono dela não muda.
    const d = fs.opendirSync(`/proc/self/fd/${fd}`);
    let algo;
    try { algo = d.readSync(); } finally { d.closeSync(); }
    if (algo) throw erro('EEXIST', 'a pasta recém-criada foi substituída por outra');
    fs.fchownSync(fd, uid, gid);
    fs.fchmodSync(fd, modo);
  } catch (e) {
    fecha(fd);
    throw e;
  }
  return fd;
}

/**
 * Abre a pasta <raizReal>/<partes...> e devolve o descritor (quem chama fecha). `raizReal` é uma pasta confiável, já sem
 * links. Com `criar` ({ modo, uid, gid }), cria o que faltar.
 */
function abrePasta(raizReal, partes, { criar } = {}) {
  exigeProc();
  let fd = fs.openSync(raizReal, FLAGS_PASTA);
  try {
    for (const nome of partes) {
      if (!nome || nome === '.' || nome === '..' || nome.includes('/')) throw erro('EINVAL', `componente de caminho inválido: ${JSON.stringify(nome)}`);
      let proximo;
      try { proximo = abreFilho(fd, nome); } catch (e) {
        if (e.code !== 'ENOENT' || !criar) throw e;
        proximo = criaFilho(fd, nome, criar);
      }
      fecha(fd);
      fd = proximo;
    }
    return fd;
  } catch (e) {
    fecha(fd);
    throw e;
  }
}

/**
 * Abre para leitura um arquivo comum que tem de estar dentro de `raizReal`. Devolve { fd, st, onde }; quem chama fecha o fd.
 * `onde` é o caminho do arquivo que foi de fato aberto. Erros com code: 'ENOENT', 'ELOOP' (o nome final é um link),
 * 'NAO_E_ARQUIVO', 'FORA_DA_RAIZ', 'SEM_PROC' ou o do sistema.
 */
function abreArquivoConfinado(caminhoReal, raizReal) {
  exigeProc();
  const rel = path.relative(raizReal, caminhoReal);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`)) throw erro('FORA_DA_RAIZ', 'o arquivo está fora da pasta permitida');
  const partes = rel.split(path.sep);
  const nome = partes.pop();
  const pasta = abrePasta(raizReal, partes);
  let fd;
  try { fd = fs.openSync(viaFd(pasta, nome), FLAGS_ARQUIVO); } finally { fecha(pasta); }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw erro('NAO_E_ARQUIVO', 'não é um arquivo comum');
    let onde = fs.readlinkSync(`/proc/self/fd/${fd}`);
    if (onde.endsWith(' (deleted)')) onde = onde.slice(0, -10); // substituído por outro logo depois de aberto
    if (!onde.startsWith(raizReal.endsWith('/') ? raizReal : `${raizReal}/`)) throw erro('FORA_DA_RAIZ', 'o arquivo está fora da pasta permitida');
    return { fd, st, onde };
  } catch (e) {
    fecha(fd);
    throw e;
  }
}

module.exports = { abrePasta, abreFilho, criaFilho, abreArquivoConfinado, viaFd, fecha, exigeProc };

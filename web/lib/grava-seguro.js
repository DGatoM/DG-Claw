'use strict';
// Escrita de arquivo de segredo pelo DG Claw Web, que roda como root no host.
//
// Quem escreve como root numa pasta que outra pessoa alcança corre um risco
// conhecido: trocar uma pasta (ou o próprio arquivo) por um atalho e fazer o root
// gravar em outro lugar. Por isso esta função:
//   1. só grava dentro de `raiz` (o caminho real, já sem atalhos, tem de ficar lá dentro);
//   2. recusa atalho em qualquer pasta entre a raiz e o destino, e no destino;
//   3. recusa pasta que outra pessoa possa alterar (dono tem de ser o root ou o dono
//      do próprio arquivo, sem escrita para grupo e outros);
//   4. escreve num temporário na MESMA pasta (O_EXCL + O_NOFOLLOW), faz fsync, ajusta
//      dono e modo no temporário aberto e só então troca pelo nome final (rename);
//   5. confere as pastas de novo logo antes da troca.
// O conteúdo nunca vai para mensagem de erro.
//
// Cada pasta entre a raiz e o destino é aberta uma vez, relativa à anterior e sem seguir
// link (./casa-fd). As conferências usam esses descritores, e criar, abrir, ligar, trocar
// o nome e apagar são sempre relativos à pasta aberta, nunca pelo caminho completo.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { abreFilho, criaFilho, viaFd, fecha, exigeProc } = require('./casa-fd');

class ErroGravacao extends Error {
  constructor(mensagem, codigo) {
    super(mensagem);
    this.name = 'ErroGravacao';
    this.code = codigo || 'RECUSADO';
  }
}

function inteiroOuNull(v, nome) {
  if (v == null) return null;
  if (!Number.isInteger(v) || v < 0) throw new ErroGravacao(`A opção ${nome} precisa ser um número inteiro (recebi ${JSON.stringify(v)}).`, 'OPCAO_INVALIDA');
  return v;
}

function erroCriarPasta(caminho, e) {
  return new ErroGravacao(`Não consegui criar a pasta ${caminho} (${e.code || e.name}). Se ela virou um atalho, o dono deve conferir o que o agente fez ali.`, 'FALHA_ESCRITA');
}

/**
 * Cria UMA pasta (a pasta-mãe tem de existir) e acerta dono e modo pelo descritor aberto com
 * O_NOFOLLOW, e não pelo caminho. Lança ErroGravacao (FALHA_ESCRITA) em português.
 */
function criaPastaSemAtalho(caminho, modo, uid, gid) {
  let pai = null;
  try {
    pai = fs.openSync(path.dirname(caminho), fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
    fecha(criaFilho(pai, path.basename(caminho), { modo, uid, gid }));
  } catch (e) {
    throw erroCriarPasta(caminho, e);
  } finally {
    if (pai != null) fecha(pai);
  }
}

/** Confere uma pasta aberta (`fd`), ou explica por que `p` não abriu (`falha`): só root ou `uidPermitido` alteram. */
function conferePasta(p, fd, falha, uidPermitido) {
  if (fd === undefined) {
    const codigo = falha && falha.code;
    if (codigo === 'ELOOP') throw new ErroGravacao(`${p} é um atalho (link simbólico). Por segurança não gravo segredo passando por atalho.`, 'ATALHO');
    if (codigo === 'ENOTDIR') throw new ErroGravacao(`${p} existe mas não é uma pasta.`, 'NAO_E_PASTA');
    throw new ErroGravacao(`A pasta ${p} não existe ou não pôde ser lida (${codigo || 'ENOENT'}).`, 'PASTA_AUSENTE');
  }
  const st = fs.fstatSync(fd);
  if (st.uid !== 0 && st.uid !== uidPermitido) {
    throw new ErroGravacao(`A pasta ${p} é do usuário ${st.uid}, que não é o root nem o dono do arquivo (${uidPermitido}). Outra pessoa poderia trocar o que tem dentro.`, 'PASTA_DE_OUTRO');
  }
  if (st.mode & 0o022) {
    throw new ErroGravacao(`A pasta ${p} aceita escrita de grupo ou de outros (modo ${(st.mode & 0o777).toString(8)}). Deixe 700 ou 755 antes de gravar segredo nela.`, 'PASTA_ABERTA');
  }
  return st;
}

/** Lista as pastas de `raizReal` (inclusive) até `pasta` (inclusive). */
function pastasDoCaminho(raizReal, pasta) {
  const rel = path.relative(raizReal, pasta);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const lista = [raizReal];
  let atual = raizReal;
  for (const parte of rel ? rel.split(path.sep) : []) {
    atual = path.join(atual, parte);
    lista.push(atual);
  }
  return lista;
}

/**
 * Grava `conteudo` em `caminho` de forma atômica e segura. Síncrona.
 *
 * opcoes:
 *   raiz   (obrigatória) pasta que tem de conter o destino.
 *   uid, gid  dono do arquivo. Sem eles: o dono do arquivo que já existe; se não existe,
 *             o dono da pasta onde ele fica.
 *   modo   modo do arquivo. Sem ele: o do arquivo que já existe; se não existe, 0o600.
 *   pasta  { modo, uid, gid, recursiva } para criar a pasta do arquivo se ela faltar. Sem
 *          `recursiva`, só um nível (a pasta-mãe tem de existir). Com `recursiva: true`, cria
 *          cada pasta que faltar entre a raiz e o arquivo, conferindo (lstat) a anterior antes
 *          de cada criação, sem seguir atalho. Pasta que já existe tem dono e modo conferidos,
 *          não alterados.
 *   exclusivo  true: nunca sobrescreve. Se o destino já existe (inclusive atalho), lança
 *          ErroGravacao com code 'JA_EXISTE' e nada é alterado (usa link(), que é atômico).
 *
 * Devolve { caminho, uid, gid, modo, bytes }. Lança ErroGravacao (mensagem em português,
 * `code` estável) quando recusa ou quando a escrita falha.
 */
function gravaArquivoSeguro(caminho, conteudo, opcoes) {
  const o = opcoes || {};
  if (typeof caminho !== 'string' || !path.isAbsolute(caminho)) {
    throw new ErroGravacao(`O destino precisa ser um caminho absoluto (recebi ${JSON.stringify(caminho)}).`, 'OPCAO_INVALIDA');
  }
  if (typeof o.raiz !== 'string' || !path.isAbsolute(o.raiz)) {
    throw new ErroGravacao('Faltou a opção raiz (caminho absoluto da pasta que tem de conter o arquivo).', 'OPCAO_INVALIDA');
  }
  const dados = Buffer.isBuffer(conteudo) ? conteudo : Buffer.from(String(conteudo == null ? '' : conteudo), 'utf8');
  let uid = inteiroOuNull(o.uid, 'uid');
  let gid = inteiroOuNull(o.gid, 'gid');
  let modo = inteiroOuNull(o.modo, 'modo');
  if (modo != null && modo > 0o777) throw new ErroGravacao(`O modo ${modo.toString(8)} não vale para um arquivo de segredo.`, 'OPCAO_INVALIDA');

  let raizReal;
  try { raizReal = fs.realpathSync.native(o.raiz); } catch (e) {
    throw new ErroGravacao(`A raiz ${o.raiz} não existe ou não pôde ser lida (${e.code || e.name}).`, 'PASTA_AUSENTE');
  }
  const destino = path.resolve(caminho);
  const pasta = path.dirname(destino);
  const nome = path.basename(destino);
  const pastas = pastasDoCaminho(raizReal, pasta);
  if (!pastas || destino === raizReal) {
    throw new ErroGravacao(`O destino ${destino} fica fora da raiz permitida (${raizReal}).`, 'FORA_DA_RAIZ');
  }

  try { exigeProc(); } catch (e) {
    throw new ErroGravacao(`Não consegui gravar ${destino}: ${e.message}.`, 'FALHA_ESCRITA');
  }
  const fds = []; // fds[i] é a pasta pastas[i] aberta
  try {
    // Abre o que já existe, da raiz até a pasta do arquivo, parando no primeiro que não abrir.
    let falha = null;
    for (let i = 0; i < pastas.length; i += 1) {
      try {
        fds.push(i === 0 ? fs.openSync(raizReal, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW) : abreFilho(fds[i - 1], path.basename(pastas[i])));
      } catch (e) { falha = e; break; }
    }
    const ultima = pastas.length - 1;
    if (falha && falha.code !== 'ENOENT' && falha.code !== 'ELOOP') {
      throw new ErroGravacao(`Não consegui conferir ${destino} (${falha.code || falha.name}).`, 'FALHA_ESCRITA');
    }

    // O destino que já existe manda no dono e no modo que faltaram.
    let atual = null;
    if (fds[ultima] !== undefined) {
      try { atual = fs.lstatSync(viaFd(fds[ultima], nome)); } catch (e) {
        if (e.code !== 'ENOENT') throw new ErroGravacao(`Não consegui conferir ${destino} (${e.code || e.name}).`, 'FALHA_ESCRITA');
      }
    }
    if (atual) {
      if (atual.isSymbolicLink()) throw new ErroGravacao(`${destino} é um atalho (link simbólico). Por segurança não gravo segredo nele.`, 'ATALHO');
      if (!atual.isFile()) throw new ErroGravacao(`${destino} existe mas não é um arquivo comum.`, 'NAO_E_ARQUIVO');
      if (uid == null) uid = atual.uid;
      if (gid == null) gid = atual.gid;
      if (modo == null) modo = atual.mode & 0o777;
    }

    // Pasta do arquivo: cria se pedido e se faltar (um nível, ou todos os que faltam se recursiva).
    const criar = o.pasta || null;
    if (criar) {
      const pm = inteiroOuNull(criar.modo, 'pasta.modo');
      const pu = inteiroOuNull(criar.uid, 'pasta.uid');
      const pg = inteiroOuNull(criar.gid, 'pasta.gid');
      const candidatas = criar.recursiva ? pastas.map((_, i) => i).slice(1) : [ultima];
      for (const i of candidatas) {
        if (fds[i] !== undefined) continue;
        if (falha && falha.code === 'ELOOP') break; // a conferência abaixo diz qual pasta é o atalho
        if (pm == null || pu == null || pg == null) throw new ErroGravacao('Para criar a pasta preciso de pasta.modo, pasta.uid e pasta.gid.', 'OPCAO_INVALIDA');
        for (let j = 0; j < i; j += 1) conferePasta(pastas[j], fds[j], falha, pu);
        try { fds[i] = criaFilho(fds[i - 1], path.basename(pastas[i]), { modo: pm, uid: pu, gid: pg }); } catch (e) {
          throw erroCriarPasta(pastas[i], e);
        }
      }
    }

    if (uid == null || gid == null) {
      let sp = null;
      if (fds[ultima] !== undefined) sp = fs.fstatSync(fds[ultima]);
      // A própria pasta do arquivo é um atalho: vale o dono do atalho (lstat), e a conferência abaixo recusa.
      else if (falha && falha.code === 'ELOOP' && fds.length === ultima) sp = fs.lstatSync(viaFd(fds[ultima - 1], path.basename(pasta)));
      else if (falha && falha.code === 'ELOOP') sp = fs.fstatSync(fds[fds.length - 1]); // atalho mais acima: a conferência recusa
      else throw new ErroGravacao(`A pasta ${pasta} não existe (ENOENT).`, 'PASTA_AUSENTE');
      if (uid == null) uid = sp.uid;
      if (gid == null) gid = sp.gid;
    }
    if (modo == null) modo = 0o600;

    const confereTodas = () => { for (let i = 0; i < pastas.length; i += 1) conferePasta(pastas[i], fds[i], falha, uid); };
    confereTodas();

    const dirFd = fds[ultima];
    const final = viaFd(dirFd, nome);
    const tmp = viaFd(dirFd, `.${nome}.${crypto.randomBytes(6).toString('hex')}.tmp`);
    let fd = null;
    try {
      fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      // writeSync pode gravar menos do que o pedido (disco cheio, limite de tamanho): repete até o fim.
      let escrito = 0;
      while (escrito < dados.length) {
        const n = fs.writeSync(fd, dados, escrito, dados.length - escrito, escrito);
        if (!(n > 0)) {
          throw new ErroGravacao(`Não consegui gravar ${destino} por inteiro: escrevi ${escrito} de ${dados.length} bytes e o sistema parou de aceitar dados (disco cheio ou limite de tamanho). O arquivo não foi publicado; libere espaço e tente de novo.`, 'FALHA_ESCRITA');
        }
        escrito += n;
      }
      fs.fsyncSync(fd);
      fs.fchownSync(fd, uid, gid);
      fs.fchmodSync(fd, modo);
      fs.closeSync(fd);
      fd = null;
      confereTodas();
      if (o.exclusivo) {
        try { fs.linkSync(tmp, final); } catch (e) {
          if (e.code === 'EEXIST') throw new ErroGravacao(`${destino} já existe; não sobrescrevi.`, 'JA_EXISTE');
          throw e;
        }
        fs.unlinkSync(tmp);
      } else {
        fs.renameSync(tmp, final);
      }
    } catch (e) {
      if (fd != null) fecha(fd);
      try { fs.unlinkSync(tmp); } catch (_) { /* não chegou a existir ou já foi trocado */ }
      if (e instanceof ErroGravacao) throw e;
      throw new ErroGravacao(`Não consegui gravar ${destino} (${e.code || e.name}). Nada foi alterado no arquivo.`, 'FALHA_ESCRITA');
    }
    // fsync da pasta: sem ele a troca de nome pode se perder numa queda de energia.
    try { fs.fsyncSync(dirFd); } catch (_) { /* o arquivo já está no lugar; o fsync da pasta é só reforço */ }

    return { caminho: destino, uid, gid, modo, bytes: dados.length };
  } finally {
    for (const aberto of fds) if (aberto !== undefined) fecha(aberto);
  }
}

module.exports = { gravaArquivoSeguro, criaPastaSemAtalho, ErroGravacao };

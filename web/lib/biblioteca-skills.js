'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

class ErroEmpresa extends Error {}

function exigir(condicao, mensagem, status = 400) {
  if (!condicao) throw Object.assign(new ErroEmpresa(mensagem), { status });
}

function validarId(id) {
  exigir(typeof id === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(id)
    && !Object.hasOwn(Object.prototype, id), 'Use um identificador de até 32 caracteres com letras minúsculas, números e hífen.');
  return id;
}

function caminhoValido(nome) {
  return typeof nome === 'string' && nome.length <= 180
    && nome.split('/').every(p => /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(p));
}

function validarArquivos(arquivos) {
  exigir(arquivos && typeof arquivos === 'object' && !Array.isArray(arquivos)
    && Object.hasOwn(arquivos, 'SKILL.md'), 'Inclua o roteiro SKILL.md no pacote.');
  const itens = Object.entries(arquivos);
  exigir(itens.length <= 128, 'Cada skill pode ter até 128 arquivos.');
  let bytes = 0;
  for (const [nome, conteudo] of itens) {
    exigir(caminhoValido(nome)
      && typeof conteudo === 'string' && !conteudo.includes('\0'), 'Use arquivos de texto e caminhos relativos sem atalhos.');
    bytes += Buffer.byteLength(conteudo);
  }
  exigir(bytes <= 1024 * 1024, 'A skill excede 1 MiB. Reduza o tamanho dos arquivos.');
  exigir(arquivos['SKILL.md'].trim(), 'O roteiro SKILL.md está vazio.');
}

function criarBibliotecaSkills(raiz) {
  function pasta(id, revisao) {
    exigir(typeof revisao.codigo === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(revisao.codigo),
      'O identificador da versão é inválido.', 409);
    return path.join(raiz, 'versoes', validarId(id), revisao.codigo);
  }
  function arquivosDoMestre(id, revisao) {
    const dir = pasta(id, revisao);
    exigir(Array.isArray(revisao.arquivos) && revisao.arquivos.length <= 128 && revisao.arquivos.includes('SKILL.md'),
      'O catálogo aponta para uma versão incompleta.', 409);
    let bytes = 0;
    return revisao.arquivos.map(nome => {
      exigir(caminhoValido(nome), 'O catálogo contém um caminho inválido.', 409);
      const arquivo = path.join(dir, nome);
      const st = fs.lstatSync(arquivo);
      exigir(fs.realpathSync(arquivo) === arquivo && st.isFile() && st.uid === process.getuid() && st.size <= 1024 * 1024,
        'Confira os arquivos da versão antes de publicar.', 409);
      bytes += st.size;
      exigir(bytes <= 1024 * 1024, 'O pacote restaurado excede 1 MiB.', 409);
      return [nome, arquivo];
    });
  }
  function publicar(id, arquivos, executaveis = []) {
    validarArquivos(arquivos);
    exigir(Array.isArray(executaveis) && executaveis.length <= 128
      && executaveis.every(nome => typeof nome === 'string' && Object.hasOwn(arquivos, nome)),
    'Indique apenas caminhos executáveis que existem nesta versão.');
    const executam = new Set(executaveis);
    const revisao = { codigo: crypto.randomUUID(), data: new Date().toISOString(), arquivos: Object.keys(arquivos).sort(), executaveis: [...executam].sort() };
    const destino = pasta(id, revisao);
    fs.mkdirSync(destino, { recursive: true, mode: 0o700 });
    try {
      for (const [nome, conteudo] of Object.entries(arquivos)) {
        const arquivo = path.join(destino, nome);
        fs.mkdirSync(path.dirname(arquivo), { recursive: true, mode: 0o700 });
        const modo = executam.has(nome) ? 0o555 : 0o444;
        fs.writeFileSync(arquivo, conteudo, { mode: modo, flag: 'wx' });
        fs.chmodSync(arquivo, modo);
      }
    } catch (e) {
      fs.rmSync(destino, { recursive: true, force: true });
      throw e;
    }
    return revisao;
  }
  function ler(id, revisao) {
    return Object.fromEntries(arquivosDoMestre(id, revisao).map(([nome, arquivo]) => [nome, fs.readFileSync(arquivo, 'utf8')]));
  }

  // A pasta runner é do host e já entra somente leitura no container. Cada publicação
  // troca a árvore inteira. Os hard links compartilham os mesmos inodes do mestre.
  function distribuir(casa, selecao, gidDoAgente) {
    const runner = path.join(casa, 'runner');
    for (const dir of [casa, runner]) {
      const st = fs.lstatSync(dir);
      exigir(st.isDirectory() && st.uid === process.getuid() && !(st.mode & 0o022) && fs.realpathSync(dir) === dir,
        'Confira o dono e a permissão da casa e da pasta runner antes de aplicar.', 409);
    }
    const temp = fs.mkdtempSync(path.join(casa, '.biblioteca-'));
    try {
      for (const [id, revisao] of selecao) {
        const executam = new Set(revisao.executaveis || []);
        for (const [nome, mestre] of arquivosDoMestre(id, revisao)) {
          const alvo = path.join(temp, id, nome);
          fs.mkdirSync(path.dirname(alvo), { recursive: true, mode: 0o755 });
          fs.chmodSync(mestre, executam.has(nome) ? 0o555 : 0o444);
          fs.linkSync(mestre, alvo);
        }
      }
      // A umask do serviço pode ser 0077. Só a projeção tem leitura pública dentro do container.
      function abrirDiretorios(dir) {
        fs.chmodSync(dir, 0o755);
        for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
          if (item.isDirectory()) abrirDiretorios(path.join(dir, item.name));
        }
      }
      // A UID do host só atravessa esta raiz se pertencer ao GID mapeado do agente.
      for (const entrada of fs.readdirSync(temp)) abrirDiretorios(path.join(temp, entrada));
      fs.chownSync(temp, process.getuid(), gidDoAgente);
      fs.chmodSync(temp, 0o750);
      const alvo = path.join(runner, 'biblioteca');
      if (fs.existsSync(alvo)) {
        execFileSync('python3', ['-I', path.join(__dirname, 'trocar-diretorios.py'), temp, alvo], { stdio: 'ignore' });
      } else fs.renameSync(temp, alvo);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }
  return { publicar, ler, distribuir };
}
module.exports = { ErroEmpresa, criarBibliotecaSkills, exigir, validarId };

'use strict';

const fs = require('node:fs');
const { gravaNosDados } = require('./grava-dados');

function criarPrefsBolinhas({ arquivo, log }) {
  const objeto = (valor) => valor !== null && typeof valor === 'object' && !Array.isArray(valor);

  function carrega() {
    try {
      const dados = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
      if (!objeto(dados) || !objeto(dados.usuarios) || !Object.values(dados.usuarios).every(objeto)) {
        throw new Error('formato inválido');
      }
      return dados;
    } catch (e) {
      if (e.code === 'ENOENT') return { versao: 1, usuarios: {} };
      log('erro', 'Falha ao ler as preferências das bolinhas: ' + (e.code || e.name));
      throw Object.assign(new Error('O arquivo de preferências está ilegível. Confira as permissões e o backup.'), { status: 503 });
    }
  }

  function de(usuario) {
    const { usuarios } = carrega();
    return { bolinhas_tarefas: !Object.hasOwn(usuarios, usuario) || usuarios[usuario].bolinhas_tarefas !== false };
  }

  function grava(usuario, valores) {
    if (!objeto(valores) || Object.keys(valores).some(k => k !== 'bolinhas_tarefas') ||
        (Object.hasOwn(valores, 'bolinhas_tarefas') && typeof valores.bolinhas_tarefas !== 'boolean')) {
      throw Object.assign(new Error('Use somente bolinhas_tarefas, com o valor true ou false.'), { status: 400 });
    }
    if (!Object.hasOwn(valores, 'bolinhas_tarefas')) return de(usuario);
    const dados = carrega();
    const anteriores = Object.hasOwn(dados.usuarios, usuario) ? dados.usuarios[usuario] : {};
    dados.usuarios = { ...dados.usuarios, [usuario]: { ...anteriores, ...valores } };
    try {
      gravaNosDados(arquivo, JSON.stringify(dados, null, 2) + '\n');
    } catch (e) {
      log('erro', 'Falha ao gravar as preferências das bolinhas: ' + (e.code || e.name));
      throw Object.assign(new Error('Não consegui guardar sua escolha. Confira o espaço e as permissões da pasta de dados.'), { status: 503 });
    }
    return { bolinhas_tarefas: valores.bolinhas_tarefas };
  }

  return { de, grava };
}

module.exports = { criarPrefsBolinhas };

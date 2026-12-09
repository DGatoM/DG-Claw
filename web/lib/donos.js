'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { normalizaEmail } = require('./colaboradores');
const { gravaArquivoSeguro } = require('./grava-seguro');

function exigir(ok, status, mensagem) {
  if (!ok) throw Object.assign(new Error(mensagem), { status });
}

// Único escritor: o Web. O CLI usa o socket privado do serviço.
function criarDonos(dataDir, principal) {
  const arquivo = path.join(dataDir, 'donos.json');
  let estado;
  try {
    estado = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
    if (estado.versao !== 1 || typeof estado.principalRevogado !== 'boolean' || !Array.isArray(estado.contas)
        || estado.contas.length > 100 || (estado.principalRevogado && !estado.contas.length)) throw new Error();
    const ids = new Set(), emails = new Set([principal.toLowerCase()]);
    for (const c of estado.contas) {
      if (typeof c.id !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(c.id)
          || typeof c.email !== 'string' || c.email !== normalizaEmail(c.email)
          || typeof c.hash !== 'string' || !/^scrypt\$16384\$8\$1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/.test(c.hash)
          || ids.has(c.id) || emails.has(c.email)) throw new Error();
      ids.add(c.id); emails.add(c.email);
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw new Error('O cadastro de donos está ilegível. Restaure o cadastro antes de iniciar o Web.');
    estado = { versao: 1, contas: [], principalRevogado: false };
  }
  const igual = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const obter = nome => typeof nome === 'string' ? estado.contas.find(c => igual(c.email, nome)) : null;
  const doPrincipal = nome => typeof nome === 'string' && igual(nome, principal);
  function gravar(novo) {
    gravaArquivoSeguro(arquivo, JSON.stringify(novo), { raiz: dataDir, modo: 0o600 });
    estado = novo;
  }
  function lista() {
    const contas = estado.contas.map(c => ({ usuario: c.email, principal: false }));
    if (!estado.principalRevogado && principal) contas.unshift({ usuario: principal, principal: true });
    return contas;
  }
  function adicionar(nome, hash) {
    const email = normalizaEmail(nome);
    exigir(!/[\x00-\x1f\x7f]/.test(email), 400, 'Use um e-mail sem caracteres de controle.');
    exigir(!doPrincipal(email) && !obter(email), 409, 'Este usuário já pertence a um dono.');
    exigir(estado.contas.length < 100, 409, 'A instalação atingiu o limite de donos.');
    gravar({ ...estado, contas: [...estado.contas, { id: crypto.randomUUID(), email, hash }] });
  }
  function revogar(nome) {
    const conta = obter(nome);
    const bootstrap = doPrincipal(nome) && !estado.principalRevogado;
    exigir(bootstrap || conta, 404, 'Dono não encontrado.');
    exigir(lista().length > 1, 409, 'Cadastre outro dono antes de revogar o último acesso.');
    gravar(bootstrap ? { ...estado, principalRevogado: true }
      : { ...estado, contas: estado.contas.filter(c => c.id !== conta.id) });
    return conta?.id || null;
  }
  function trocar(esperado, hash) {
    exigir(obter(esperado.email) === esperado, 409, 'A conta mudou durante a troca. Entre novamente.');
    gravar({ ...estado, contas: estado.contas.map(c => c === esperado ? { ...c, hash } : c) });
    return obter(esperado.email);
  }
  return { obter, lista, adicionar, revogar, trocar, doPrincipal, get principalAtivo() { return !estado.principalRevogado; } };
}
module.exports = { criarDonos };

'use strict';
// Preferências das bolinhas da conversa, por usuário: { bolinhas_tarefas, bolinhas_midias }.
// Padrão: as duas ligadas. Arquivo em <dados>/preferencias/bolinhas.json (modo 600), no mesmo formato de prefs-atencao.js.
// bolinhas_tarefas controla a pilha de alertas (resultados e pedidos). bolinhas_midias fica guardada para os atalhos de
// mídia e de link anterior: o DG Claw ainda não os tem, então hoje o valor não esconde nada.

const fs = require('node:fs');
const path = require('node:path');
const { gravaArquivoSeguro } = require('./grava-seguro');

const CAMPOS = ['bolinhas_tarefas', 'bolinhas_midias'];

function criarPrefsBolinhas({ arquivo, log }) {
  const pasta = path.dirname(arquivo);
  let dados = null; // { <usuario>: { bolinhas_tarefas?, bolinhas_midias? } }

  function erro503(msg) { const e = new Error(msg); e.status = 503; log('erro', msg); return e; }

  function carrega() {
    if (dados) return dados;
    let bruto;
    try { bruto = fs.readFileSync(arquivo, 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') { dados = {}; return dados; }
      throw erro503(`Não consegui ler ${arquivo} (${e.code || e.message}). Não gravei nada para não apagar suas preferências. Confira as permissões da pasta ${pasta}.`);
    }
    let novo;
    try {
      const j = JSON.parse(bruto);
      if (!j || typeof j !== 'object' || Array.isArray(j) || !j.usuarios || typeof j.usuarios !== 'object' || Array.isArray(j.usuarios)) throw new Error('falta o campo "usuarios"');
      novo = {};
      for (const u of Object.keys(j.usuarios)) {
        const prefs = j.usuarios[u];
        if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) throw new Error(`as preferências de "${u}" não são um objeto`);
        novo[u] = {};
        for (const c of CAMPOS) if (typeof prefs[c] === 'boolean') novo[u][c] = prefs[c];
      }
    } catch (e) {
      throw erro503(`O arquivo ${arquivo} está ilegível (${e.message}). Não o apaguei: conserte-o ou renomeie-o e as preferências voltam ao padrão (tudo ligado).`);
    }
    dados = novo;
    return dados;
  }

  function de(usuario) {
    const d = carrega();
    const meu = Object.hasOwn(d, usuario) ? d[usuario] : {};
    return { bolinhas_tarefas: meu.bolinhas_tarefas !== false, bolinhas_midias: meu.bolinhas_midias !== false };
  }

  /** `parcial` só com as chaves booleanas conhecidas; qualquer outra coisa lança 400 dizendo o que mandar. */
  function grava(usuario, parcial) {
    if (!parcial || typeof parcial !== 'object' || Array.isArray(parcial)) {
      const e = new Error('Mande um objeto como {"bolinhas_tarefas": true, "bolinhas_midias": false}.'); e.status = 400; throw e;
    }
    const novas = {};
    for (const k of Object.keys(parcial)) {
      if (!CAMPOS.includes(k)) { const e = new Error(`A preferência "${k}" não existe. As que existem: ${CAMPOS.join(', ')}.`); e.status = 400; throw e; }
      if (typeof parcial[k] !== 'boolean') { const e = new Error(`"${k}" precisa ser true ou false. Recebi: ${JSON.stringify(parcial[k])}.`); e.status = 400; throw e; }
      novas[k] = parcial[k];
    }
    const d = carrega();
    const copia = {};
    for (const u of Object.keys(d)) copia[u] = { ...d[u] };
    copia[usuario] = { ...(copia[usuario] || {}), ...novas };
    try {
      fs.mkdirSync(pasta, { recursive: true, mode: 0o700 });
      gravaArquivoSeguro(arquivo, `${JSON.stringify({ versao: 1, usuarios: copia }, null, 2)}\n`, { raiz: pasta, modo: 0o600 });
    } catch (e) {
      throw erro503(`Não consegui gravar ${arquivo} (${e.message}). A preferência não mudou. Confira o espaço e as permissões da pasta ${pasta}.`);
    }
    dados = copia;
    return de(usuario);
  }

  return { de, grava };
}

module.exports = { criarPrefsBolinhas, CAMPOS };

'use strict';
// Digital Asset Links do app Android (TWA): /.well-known/assetlinks.json.
// O arquivo é gerado por scripts/app-android/gerar-apk.sh e fica fora da instalação. Aqui ele é lido a cada pedido,
// validado campo a campo e reconstruído: o que sai nunca são os bytes crus do arquivo.

const fs = require('node:fs');

const TETO_BYTES = 64 * 1024;
const RELACAO = 'delegate_permission/common.handle_all_urls';
const RX_PACOTE = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;
const RX_IMPRESSAO = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const DICA = 'Gere o arquivo de novo com scripts/app-android/gerar-apk.sh.';

function mesmasChaves(obj, esperadas) {
  const chaves = Object.keys(obj).sort();
  return chaves.length === esperadas.length && esperadas.slice().sort().every((c, i) => c === chaves[i]);
}
function ehObjeto(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }

/** Valida o JSON já lido e devolve a lista reconstruída. Lança Error com o motivo (sem o conteúdo do arquivo). */
function normalizar(dados) {
  if (!Array.isArray(dados)) throw new Error('o conteúdo não é uma lista');
  if (dados.length < 1 || dados.length > 10) throw new Error('a lista precisa ter de 1 a 10 entradas');
  return dados.map((e, i) => {
    const n = `entrada ${i + 1}`;
    if (!ehObjeto(e) || !mesmasChaves(e, ['relation', 'target'])) throw new Error(`${n}: precisa ter exatamente "relation" e "target"`);
    if (!Array.isArray(e.relation) || e.relation.length !== 1 || e.relation[0] !== RELACAO) throw new Error(`${n}: "relation" diferente do esperado`);
    const t = e.target;
    if (!ehObjeto(t) || !mesmasChaves(t, ['namespace', 'package_name', 'sha256_cert_fingerprints'])) throw new Error(`${n}: "target" com campos diferentes do esperado`);
    if (t.namespace !== 'android_app') throw new Error(`${n}: "namespace" diferente de android_app`);
    if (typeof t.package_name !== 'string' || t.package_name.length > 150 || !RX_PACOTE.test(t.package_name)) throw new Error(`${n}: "package_name" inválido`);
    const f = t.sha256_cert_fingerprints;
    if (!Array.isArray(f) || f.length < 1 || f.length > 5 || !f.every((x) => typeof x === 'string' && RX_IMPRESSAO.test(x))) {
      throw new Error(`${n}: "sha256_cert_fingerprints" precisa ter de 1 a 5 impressões SHA-256 em maiúsculas, no formato AA:BB:...`);
    }
    return { relation: [RELACAO], target: { namespace: 'android_app', package_name: t.package_name, sha256_cert_fingerprints: f.slice() } };
  });
}

/**
 * Lê e valida o arquivo. Devolve { corpo } (texto JSON reconstruído), { ausente: true } (ENOENT, o normal de quem
 * não gerou o app) ou { erro } (mensagem em português, sem despejar o conteúdo).
 */
function lerAssetlinks(arquivo) {
  let buf;
  try {
    const st = fs.statSync(arquivo);
    if (!st.isFile()) return { erro: `O caminho ${arquivo} não é um arquivo. ${DICA}` };
    if (st.size > TETO_BYTES) return { erro: `O arquivo ${arquivo} passa de 64 KB e foi ignorado. ${DICA}` };
    buf = fs.readFileSync(arquivo);
  } catch (e) {
    if (e.code === 'ENOENT') return { ausente: true };
    return { erro: `Não consegui ler o arquivo ${arquivo} (${e.code || e.message}). Confira a permissão dele (644). ${DICA}` };
  }
  if (buf.length > TETO_BYTES) return { erro: `O arquivo ${arquivo} passa de 64 KB e foi ignorado. ${DICA}` };
  let dados;
  try { dados = JSON.parse(buf.toString('utf8')); } catch (_) {
    return { erro: `O arquivo ${arquivo} não é um JSON válido. ${DICA}` };
  }
  try { return { corpo: JSON.stringify(normalizar(dados)) }; } catch (e) {
    return { erro: `O arquivo ${arquivo} foi recusado: ${e.message}. ${DICA}` };
  }
}

module.exports = { lerAssetlinks, normalizar, TETO_BYTES };

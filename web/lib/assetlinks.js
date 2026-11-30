'use strict';
// Digital Asset Links do app Android (TWA): /.well-known/assetlinks.json.
// O arquivo é gravado pelo dono (passo a passo em docs/APP-ANDROID.md) e fica fora da instalação. Aqui ele é lido a cada pedido,
// validado campo a campo e reconstruído: o que sai nunca são os bytes crus do arquivo.

const fs = require('node:fs');

const TETO_BYTES = 64 * 1024;
const RELACAO = 'delegate_permission/common.handle_all_urls';
const RX_PACOTE = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;
const RX_IMPRESSAO = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const DICA = 'Monte o arquivo de novo como root, a partir do identificador do app e das impressões confirmados pelo dono, e substitua o antigo (docs/APP-ANDROID.md, seção "Ligar o selo do domínio").';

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
function lerAssetlinks(arquivo, opcoes) {
  // Em produção só o root (uid 0) é dono aceito, mesmo que o Web rode com outro usuário. A opção existe só para os testes.
  const uidsAceitos = (opcoes && Array.isArray(opcoes.uidsAceitos)) ? opcoes.uidsAceitos : [0];
  // Um descritor só: abre sem seguir link e sem bloquear (FIFO), confere o mesmo descritor com fstat e lê no
  // máximo o teto mais um byte. Assim uma troca do arquivo entre a conferência e a leitura não trava o painel.
  let buf;
  let fd;
  try {
    fd = fs.openSync(arquivo, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { erro: `O caminho ${arquivo} não é um arquivo comum. ${DICA}` };
    if (st.size > TETO_BYTES) return { erro: `O arquivo ${arquivo} passa de 64 KB e foi ignorado. ${DICA}` };
    // Só publica o que só o root consegue alterar: dono uid 0 e sem escrita de grupo ou outros.
    if (!uidsAceitos.includes(st.uid)) return { erro: `O arquivo ${arquivo} pertence ao usuário ${st.uid}, e só um arquivo do root (uid 0) é publicado. Não conserte o dono deste arquivo: o conteúdo pode ter sido trocado. ${DICA}` };
    if ((st.mode & 0o022) !== 0) return { erro: `O arquivo ${arquivo} aceita escrita de grupo ou de outros usuários (modo ${(st.mode & 0o777).toString(8)}). Não conserte a permissão deste arquivo: o conteúdo pode ter sido trocado. ${DICA}` };
    const tmp = Buffer.alloc(TETO_BYTES + 1);
    let lidos = 0;
    while (lidos < tmp.length) {
      const n = fs.readSync(fd, tmp, lidos, tmp.length - lidos, null);
      if (n === 0) break;
      lidos += n;
    }
    buf = tmp.subarray(0, lidos);
  } catch (e) {
    if (e.code === 'ENOENT') return { ausente: true };
    if (e.code === 'ELOOP') return { erro: `O caminho ${arquivo} é um link simbólico, e o DG Claw só lê o arquivo direto. ${DICA}` };
    return { erro: `Não consegui ler o arquivo ${arquivo} (${e.code || e.message}). Confira a permissão dele (644). ${DICA}` };
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch (_) { /* nada a fechar */ } }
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

// App oficial do DG Claw na Google Play (um app só para todas as instâncias; cada pessoa digita o endereço do próprio DG Claw).
// Pacote e impressões ficam fixos aqui, no código revisado, e não em arquivo da instância: o dono só pode desligar o selo.
const APP_OFICIAL_PACOTE = 'ai.cpdf.dgclaw';
// TODO antes do primeiro lançamento: colocar aqui a impressão SHA-256 da chave de ASSINATURA de apps do Google Play
// (Play Console, Configuração, Integridade do app). A chave de upload NÃO entra aqui. Enquanto a lista estiver vazia, o painel não
// publica o selo do app oficial por padrão.
const APP_OFICIAL_IMPRESSOES = [];
// Chave de TESTE do APK de teste (fora da loja). Só é publicada quando o dono da instância liga DGCLAW_APP_OFICIAL_TESTE=sim
// no web.env: quem tem essa chave não consegue um selo em painel nenhum que não tenha pedido por ela. Apagar esta
// constante junto com o TODO acima quando as impressões da Play entrarem.
const APP_OFICIAL_IMPRESSOES_TESTE = [
  '86:2C:4A:39:DE:9C:1D:A1:9E:D1:F5:07:0F:30:C1:36:49:98:E0:71:A8:74:BA:AA:63:81:9F:F9:9D:46:B6:50',
];

/** A entrada do app oficial, no mesmo formato que `normalizar` devolve, ou null se não há impressão a publicar. */
function entradaOficial(incluirTeste) {
  const impressoes = APP_OFICIAL_IMPRESSOES.concat(incluirTeste ? APP_OFICIAL_IMPRESSOES_TESTE : []);
  if (!impressoes.length) return null;
  return { relation: [RELACAO], target: { namespace: 'android_app', package_name: APP_OFICIAL_PACOTE, sha256_cert_fingerprints: impressoes } };
}

/**
 * O que a rota publica: a entrada do app oficial (se `incluirOficial`) somada às entradas do arquivo local, sem repetir
 * uma entrada idêntica. Arquivo local ausente ou recusado não derruba o selo do app oficial: o motivo vai em `erro`.
 * Devolve { corpo, erro? } ou, sem nada a publicar, { erro? } sem `corpo`.
 */
function publicarAssetlinks(arquivo, opcoes) {
  const incluirOficial = !opcoes || opcoes.incluirOficial !== false;
  const local = lerAssetlinks(arquivo, opcoes);
  const entradas = [];
  const oficial = incluirOficial ? entradaOficial(!!(opcoes && opcoes.incluirTeste)) : null;
  if (oficial) entradas.push(oficial);
  let localLista = [];
  if (local.corpo !== undefined) localLista = JSON.parse(local.corpo);
  const vistos = new Set(entradas.map((e) => JSON.stringify(e)));
  for (const e of localLista) {
    const chave = JSON.stringify(e);
    if (!vistos.has(chave)) { vistos.add(chave); entradas.push(e); }
  }
  const saida = {};
  if (entradas.length) saida.corpo = JSON.stringify(entradas);
  if (local.erro) saida.erro = local.erro;
  return saida;
}

module.exports = { lerAssetlinks, normalizar, publicarAssetlinks, entradaOficial, APP_OFICIAL_PACOTE, APP_OFICIAL_IMPRESSOES, APP_OFICIAL_IMPRESSOES_TESTE, TETO_BYTES };

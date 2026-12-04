'use strict';
// Token do painel isolado (/pv/<token>/...). O painel de cada agente roda numa origem opaca, dentro de um iframe
// sandbox, e fala com a própria API por este token no caminho: ele é a credencial, porque a origem opaca não leva cookie.
//
// Formato: base64url(JSON {t: tipo, s: slug, n: instanciaDoAgente, i: idDaSessao, e: expiraEpochSeg}) + "." + base64url(HMAC-SHA256 do primeiro pedaço).
// Só letras, números, "_", "-" e ".": seguro para caminho de URL.
//
// Há dois tipos, e um nunca serve no lugar do outro (o `t` entra no que o HMAC assina):
//   'u' (URL): vai no caminho /pv/<token>/ e vale até 12 h. Autoriza só GET/HEAD de página e arquivo estático, e é o que
//       segura o prazo do acesso, a sessão e os WebSockets já abertos. Pode aparecer em log de proxy e na barra de endereço.
//   'a' (API): vale 5 min, nunca aparece em endereço: o navegador só o manda no cabeçalho X-DGClaw-Painel. É ele que
//       abre /pv/<u>/api/..., junto do 'u', com o mesmo agente, a mesma instância e a mesma sessão.
//
// `n` é a instância do agente (lib/instancia.js, ou a identidade do arquivo do segredo do painel quando o registro é
// legado): remover e recriar o agente com o mesmo nome devolve o mesmo slug, mas outra instância, e o token antigo deixa
// de valer no agente novo. Sem identidade verificável o token não é emitido nem aceito (n vazio é recusado).
//
// O token não prova a sessão sozinho: `i` é um identificador derivado (HMAC da chave do mapa de sessões, nunca o valor do
// cookie nem o hash dele) e o servidor resolve de volta a sessão a CADA pedido (auth.sessaoPorIdPainel). Logout, troca de
// senha, revogação de colaborador e expiração da sessão invalidam o token na hora.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const TAM_CHAVE = 32;
const VIDA_MAX_S = 12 * 3600;
const VIDA_API_S = 5 * 60;
const TAM_MAX_TOKEN = 400;
const RX_TOKEN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function criarPainelToken({ dataDir, agora }) {
  const relogio = agora || (() => Date.now());
  const arquivo = path.join(dataDir, 'painel-token.chave');
  let chave = null; // { id, mac }: duas subchaves derivadas da chave do arquivo

  function derivar(base) {
    return {
      id: crypto.createHmac('sha256', base).update('dgclaw painel id').digest(),
      mac: crypto.createHmac('sha256', base).update('dgclaw painel mac').digest(),
    };
  }

  /** Lê a chave; cria no primeiro uso. Arquivo que existe com tamanho errado NÃO é recriado: erro com o motivo. */
  function carregaChave() {
    if (chave) return chave;
    let bruto;
    try {
      bruto = fs.readFileSync(arquivo);
    } catch (e) {
      if (e.code !== 'ENOENT') throw new Error(`Não consegui ler a chave dos painéis isolados em ${arquivo} (${e.code || e.message}). Confira a permissão da pasta de dados do DG Claw Web.`);
      const nova = crypto.randomBytes(TAM_CHAVE);
      try {
        fs.writeFileSync(arquivo, nova, { mode: 0o600, flag: 'wx' });
        bruto = nova;
      } catch (e2) {
        if (e2.code !== 'EEXIST') throw new Error(`Não consegui criar a chave dos painéis isolados em ${arquivo} (${e2.code || e2.message}). Confira se a pasta de dados do DG Claw Web aceita gravação.`);
        bruto = fs.readFileSync(arquivo); // outro processo criou entre a leitura e a gravação
      }
    }
    if (bruto.length !== TAM_CHAVE) {
      throw new Error(`A chave dos painéis isolados (${arquivo}) tem ${bruto.length} bytes e deveria ter ${TAM_CHAVE}. Não vou recriar sozinho, porque isso derrubaria os painéis abertos sem aviso. Apague o arquivo, de propósito, e reinicie o DG Claw Web.`);
    }
    chave = derivar(bruto);
    return chave;
  }

  const assina = (corpo) => crypto.createHmac('sha256', carregaChave().mac).update(corpo).digest('base64url');

  /** Identificador da sessão para uso no token: derivado da chave do mapa de sessões, truncado em 16 bytes. */
  function idDaSessao(chaveDoMapa) {
    return crypto.createHmac('sha256', carregaChave().id).update(String(chaveDoMapa)).digest().subarray(0, 16).toString('base64url');
  }

  function emiteTipo(tipo, vidaS, { slug, id, sessaoExpiraMs, instancia }) {
    if (typeof instancia !== 'string' || !instancia) throw new Error(`Recusei emitir o acesso do painel de ${slug}: o agente não tem identidade verificável (instância).`);
    const agoraS = Math.floor(relogio() / 1000);
    const e = Math.min(Math.floor(sessaoExpiraMs / 1000), agoraS + vidaS);
    const corpo = Buffer.from(JSON.stringify({ t: tipo, s: slug, n: instancia, i: id, e }), 'utf8').toString('base64url');
    return { token: `${corpo}.${assina(corpo)}`, expira: e };
  }

  /** `sessaoExpiraMs` é a expiração da sessão (epoch ms); o token de URL vale no máximo 12 h e nunca mais que a sessão. */
  function emitir(o) { return emiteTipo('u', VIDA_MAX_S, o); }

  /** O segredo de API do painel: 5 min, só no cabeçalho X-DGClaw-Painel. Devolve { token, expira }. */
  function emitirApi(o) { return emiteTipo('a', VIDA_API_S, o); }

  /**
   * { ok:true, slug, id, expira, instancia } ou { ok:false, motivo }. `tipo` é 'u' (padrão) ou 'a'. Lança só se a chave
   * estiver ilegível ou corrompida.
   */
  function verificar(token, tipo) {
    const quer = tipo || 'u';
    if (typeof token !== 'string' || token.length > TAM_MAX_TOKEN || !RX_TOKEN.test(token)) return { ok: false, motivo: 'O endereço do painel está malformado.' };
    const [corpo, mac] = token.split('.');
    const esperado = Buffer.from(assina(corpo));
    const recebido = Buffer.from(mac);
    if (esperado.length !== recebido.length || !crypto.timingSafeEqual(esperado, recebido)) return { ok: false, motivo: 'O endereço do painel não é válido.' };
    let dados;
    try { dados = JSON.parse(Buffer.from(corpo, 'base64url').toString('utf8')); } catch (_) { return { ok: false, motivo: 'O endereço do painel não é válido.' }; }
    if (!dados || typeof dados.s !== 'string' || typeof dados.n !== 'string' || typeof dados.i !== 'string' || !Number.isInteger(dados.e)) return { ok: false, motivo: 'O endereço do painel não é válido.' };
    if (dados.t !== quer) return { ok: false, motivo: 'O endereço do painel não é válido.' };
    if (!dados.n) return { ok: false, motivo: 'O endereço do painel não tem a identidade do agente.' };
    if (dados.e <= Math.floor(relogio() / 1000)) return { ok: false, motivo: 'O acesso deste painel expirou.' };
    return { ok: true, slug: dados.s, instancia: dados.n, id: dados.i, expira: dados.e };
  }

  return { idDaSessao, emitir, emitirApi, verificar };
}

module.exports = { criarPainelToken, VIDA_MAX_S, VIDA_API_S };

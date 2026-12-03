'use strict';
/* painel-operacoes.js: a lista fechada das operações de HOST que o Web faz em nome do painel de um agente (cofre, troca de
   provedor e login do provedor, reinício do runner). A transcrição de voz fica de fora: ela não muda nada no servidor e uma
   confirmação por áudio tornaria o microfone do painel inutilizável.

   Roda nos dois lados: o servidor (web/server.js) classifica o pedido vindo por /pv/ e responde 428 sem o bilhete de
   confirmação; a moldura (painel-moldura.js) usa a MESMA classificação para montar o texto do diálogo. O texto é dela, nunca
   do iframe. Teste: web/test/painel-moldura.test.js e web/test/painel-isolado.test.js.

   Cada operação também tem os EFEITOS que o dono confirma (a chave, se reinicia, o modo, o provedor): o diálogo os mostra, o
   bilhete os amarra e o servidor os extrai do pedido real (corpo e query) para comparar antes de qualquer efeito. O valor de
   uma chave nunca é um efeito: não entra no diálogo, no bilhete nem em log. */
(function (raiz, fabrica) {
  const m = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else raiz.DGPainelOperacoes = m;
})(this, function () {
  const ESCRITA = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

  // A descrição entra na frase "O painel de <agente> quer <descrição>." montada pela moldura.
  const OPERACOES = {
    'cofre-guardar': 'guardar uma chave no cofre do agente',
    'cofre-revogar': 'revogar uma chave do cofre do agente',
    'cofre-aplicar': 'reiniciar o agente para aplicar as chaves do cofre',
    'provedor-trocar': 'trocar a IA do agente ou a forma de pagar por ela',
    'provedor-login': 'iniciar, continuar ou cancelar o login da conta de IA do agente',
    'saude-reiniciar': 'reiniciar o agente pela aba Saúde',
  };

  // Os campos que cada operação confirma, em formato fechado. Ausente vira null (aplicar ausente vira false).
  const CAMPOS = {
    'cofre-guardar': ['envName', 'aplicar'],
    'cofre-revogar': ['envName'],
    'cofre-aplicar': [],
    'provedor-trocar': ['provedor', 'auth'],
    'provedor-login': [],
    'saude-reiniciar': ['modo'],
  };
  const RX_ENV = /^[A-Z][A-Z0-9_]{0,63}$/;
  const RX_ESCOLHA = /^[a-z][a-z0-9_-]{0,29}$/;
  const RX_MODO = /^[a-z]{1,12}$/;

  /** Normaliza como o Express do painel enxerga o caminho: sem query, sem maiúsculas, sem barras repetidas ou finais. */
  function normaliza(caminho) {
    return String(caminho == null ? '' : caminho).split('?')[0].split('#')[0].toLowerCase().replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  }

  /** Devolve a chave da operação de host (uma das de OPERACOES) ou null. `caminho` é o do painel, ex. "/api/cofre". */
  function classificar(metodo, caminho) {
    const m = String(metodo || '').toUpperCase();
    if (!ESCRITA.has(m)) return null;
    const c = normaliza(caminho);
    if (c === '/api/saude/reiniciar') return m === 'POST' ? 'saude-reiniciar' : null;
    if (c === '/api/cofre/aplicar') return m === 'POST' ? 'cofre-aplicar' : null;
    if (c === '/api/cofre') return m === 'DELETE' ? 'cofre-revogar' : 'cofre-guardar';
    if (c.startsWith('/api/cofre/')) return m === 'DELETE' ? 'cofre-revogar' : 'cofre-guardar';
    if (/^\/api\/provedor\/login(?:\/codigo)?$/.test(c)) return 'provedor-login';
    if (c === '/api/provedor' || c.startsWith('/api/provedor/')) return 'provedor-trocar';
    return null;
  }

  /** Um campo no formato fechado do cofre e do painel: devolve o valor normalizado, null (ausente) ou undefined (formato inesperado). */
  function campoValido(campo, v) {
    if (v == null) return campo === 'aplicar' ? false : null;
    if (campo === 'aplicar') return typeof v === 'boolean' ? v : undefined;
    if (typeof v !== 'string') return undefined;
    if (campo === 'envName') { const n = v.trim().toUpperCase(); return RX_ENV.test(n) ? n : undefined; }   // o cofre normaliza assim
    if (campo === 'modo') return RX_MODO.test(v) ? v : undefined;
    return RX_ESCOLHA.test(v) ? v : undefined;
  }

  /** Os efeitos de `operacao` na forma canônica (todos os campos dela, nada além), ou null se algum campo tem formato inesperado. */
  function validaEfeitos(operacao, efeitos) {
    if (!Object.prototype.hasOwnProperty.call(CAMPOS, operacao)) return null;
    if (efeitos != null && (typeof efeitos !== 'object' || Array.isArray(efeitos))) return null;
    const dado = efeitos || {};
    const saida = {};
    for (const campo of CAMPOS[operacao]) {
      const v = campoValido(campo, Object.prototype.hasOwnProperty.call(dado, campo) ? dado[campo] : null);
      if (v === undefined) return null;
      saida[campo] = v;
    }
    return saida;
  }

  /** A forma de comparar dois conjuntos de efeitos (vai no bilhete): campos na ordem fixa da operação. */
  function canonico(operacao, efeitos) {
    const e = validaEfeitos(operacao, efeitos);
    return e ? JSON.stringify(CAMPOS[operacao].map((c) => e[c])) : null;
  }

  /** Há nome de campo repetido em algum objeto do JSON (inclusive escrito com \u)? Só chamar com JSON que já passou no JSON.parse. */
  function temCampoRepetido(texto) {
    const pilha = [];
    for (let i = 0; i < texto.length; i++) {
      const c = texto[i];
      if (c === '"') {
        let j = i + 1;
        while (texto[j] !== '"') j += texto[j] === '\\' ? 2 : 1;
        let k = j + 1;
        while (/\s/.test(texto[k])) k++;
        const dono = pilha[pilha.length - 1];
        if (dono && texto[k] === ':') {
          const nome = JSON.parse(texto.slice(i, j + 1));
          if (dono.has(nome)) return true;
          dono.add(nome);
        }
        i = j;
      } else if (c === '{') pilha.push(new Set());
      else if (c === '[') pilha.push(null);
      else if (c === '}' || c === ']') pilha.pop();
    }
    return false;
  }

  /**
   * Extrai os efeitos do PEDIDO REAL: `busca` é a query ("?envName=X") e `corpo` o Buffer ou texto já lido por inteiro.
   * Devolve { ok:true, efeitos } (canônicos) ou { ok:false, motivo }. Query com parâmetro repetido, corpo que não é um objeto JSON,
   * campo repetido no JSON e campo em formato inesperado são recusados.
   */
  function extrair(operacao, { busca, corpo } = {}) {
    if (!Object.prototype.hasOwnProperty.call(CAMPOS, operacao)) return { ok: false, motivo: 'Operação desconhecida.' };
    const params = new URLSearchParams(String(busca || ''));
    const nomes = [...params.keys()];
    const repetido = nomes.find((n, i) => nomes.indexOf(n) !== i);
    if (repetido !== undefined) return { ok: false, motivo: `O endereço repete o parâmetro "${repetido.slice(0, 30)}", e não dá para saber qual vale.` };
    const bruto = {};
    if (operacao === 'cofre-revogar') {
      if (params.has('envName')) bruto.envName = params.get('envName');
    } else if (CAMPOS[operacao].length) {
      const texto = corpo == null ? '' : String(Buffer.isBuffer(corpo) ? corpo.toString('utf8') : corpo);
      if (texto.trim()) {
        let b;
        try { b = JSON.parse(texto); } catch (_) { return { ok: false, motivo: 'O corpo do pedido não é um JSON válido.' }; }
        if (!b || typeof b !== 'object' || Array.isArray(b)) return { ok: false, motivo: 'O corpo do pedido precisa ser um objeto JSON.' };
        if (temCampoRepetido(texto)) return { ok: false, motivo: 'O corpo do pedido repete um campo, e não dá para saber qual vale.' };
        for (const c of CAMPOS[operacao]) if (Object.prototype.hasOwnProperty.call(b, c)) bruto[c] = b[c];
      }
    }
    const efeitos = validaEfeitos(operacao, bruto);
    if (!efeitos) return { ok: false, motivo: 'Um campo do pedido está em formato inesperado (nome de chave, modo ou provedor).' };
    return { ok: true, efeitos };
  }

  /** As frases do diálogo sobre os efeitos: só texto fixo e valores já validados pelo formato fechado. */
  function descreveEfeitos(operacao, efeitos) {
    const e = validaEfeitos(operacao, efeitos);
    if (!e) return [];
    const linhas = [];
    if (e.envName) linhas.push('Chave: ' + e.envName + '.');
    if (operacao === 'cofre-guardar') linhas.push(e.aplicar ? 'Depois de guardar, o agente será reiniciado.' : 'O agente não será reiniciado agora.');
    if (operacao === 'provedor-trocar') linhas.push('IA: ' + (e.provedor || 'não informada') + ', forma de pagar: ' + (e.auth || 'não informada') + '. O agente será reiniciado.');
    if (operacao === 'saude-reiniciar') linhas.push('Modo: ' + (e.modo || 'não informado') + '. O que o agente estiver fazendo será interrompido.');
    return linhas;
  }

  return { OPERACOES, CAMPOS, classificar, normaliza, validaEfeitos, canonico, extrair, descreveEfeitos };
});

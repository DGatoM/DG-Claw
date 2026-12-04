'use strict';
/* painel-operacoes.js: a lista fechada das operações de HOST que o Web faz em nome do painel de um agente (cofre, troca de
   provedor, login do provedor, reinício do runner e reinícios da aba Saúde). A transcrição de voz fica de fora: ela não muda
   nada no servidor e uma confirmação por áudio tornaria o microfone do painel inutilizável.

   Roda nos dois lados: o servidor (web/server.js) classifica o pedido vindo por /pv/ e responde 428 sem o bilhete de
   confirmação; a moldura (painel-moldura.js) usa a MESMA classificação para montar o texto do diálogo. O texto é dela, nunca
   do iframe. Teste: web/test/painel-moldura.test.js e web/test/painel-isolado.test.js.

   ESQUEMA FECHADO. A tabela ESQUEMAS tem TODOS os campos que cada operação usa (o que o painel, o cofre-rotas e o runner leem de
   fato). Cada campo é um EFEITO (aparece no diálogo e amarra o bilhete) ou um SEGREDO (o valor nunca aparece no diálogo, no
   bilhete nem em log; a PRESENÇA de valor é o efeito: "grava uma chave nova" x "usa a chave que já está guardada"). Campo fora
   da tabela, query fora da tabela, corpo onde a operação não tem corpo e corpo que não é JSON UTF-8 são recusados.

   O servidor extrai os efeitos do pedido REAL, compara com o bilhete e encaminha SÓ a representação canônica (os campos da
   tabela, em JSON do Web, com o tipo definido pelo Web, e a query reconstruída): o que o Web conferiu é o que o painel recebe. */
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
    'provedor-login': 'iniciar o login da conta de IA do agente',
    'provedor-login-cancelar': 'cancelar o login da conta de IA do agente, interrompendo a tentativa em andamento',
    'provedor-codigo': 'enviar o código do login da conta de IA do agente',
    'saude-reiniciar': 'reiniciar o agente pela aba Saúde',
  };

  // [nome, tipo, obrigatório]. Tipos: env (nome de variável, normalizado como o cofre faz), escolha (provedor e forma de pagar),
  // modelo, modo, bool e segredo.
  const ESQUEMAS = {
    'cofre-guardar': { corpo: true, query: [], campos: [
      ['envName', 'env', true], ['valor', 'segredo', true], ['provedor', 'escolha', false], ['aplicar', 'bool', false], ['avisar', 'bool', false],
    ] },
    'cofre-revogar': { corpo: false, query: ['envName'], campos: [['envName', 'env', true]] },
    'cofre-aplicar': { corpo: false, query: [], campos: [] },
    'provedor-trocar': { corpo: true, query: [], campos: [
      ['provedor', 'escolha', true], ['auth', 'escolha', true], ['modelo', 'modelo', false], ['chave', 'segredo', false],
    ] },
    'provedor-login': { corpo: false, query: [], campos: [] },
    'provedor-login-cancelar': { corpo: false, query: [], campos: [] },
    'provedor-codigo': { corpo: true, query: [], campos: [['codigo', 'segredo', true]] },
    'saude-reiniciar': { corpo: true, query: [], campos: [['modo', 'modo', true]] },
  };
  const RX_ENV = /^[A-Z][A-Z0-9_]{0,63}$/;
  const RX_ESCOLHA = /^[a-z][a-z0-9_-]{0,29}$/;
  const RX_MODELO = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
  const RX_MODO = /^[a-z]{1,12}$/;
  const RX_JSON_UTF8 = /^application\/json(?:\s*;\s*charset="?utf-8"?)?\s*$/i;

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
    if (c === '/api/provedor/login/codigo') return m === 'POST' ? 'provedor-codigo' : null;
    if (c === '/api/provedor/login') return m === 'DELETE' ? 'provedor-login-cancelar' : m === 'POST' ? 'provedor-login' : null;
    if (c === '/api/provedor' || c.startsWith('/api/provedor/')) return 'provedor-trocar';
    return null;
  }

  /** Escrita num caminho de operação de host (cofre, provedor, reinício) com método que não é nenhuma operação conhecida: o Web
   *  recusa antes do diálogo, da fila e de qualquer efeito (um DELETE no código do login não pode virar cancelamento). */
  function naoPrevista(metodo, caminho) {
    const m = String(metodo || '').toUpperCase();
    if (!ESCRITA.has(m) || classificar(m, caminho)) return false;
    const c = normaliza(caminho);
    return c === '/api/cofre' || c.startsWith('/api/cofre/') || c === '/api/provedor' || c.startsWith('/api/provedor/') || c === '/api/saude/reiniciar';
  }

  const temEsquema = (operacao) => Object.prototype.hasOwnProperty.call(ESQUEMAS, operacao);

  /** Valor de um campo de EFEITO no formato fechado: o normalizado, null (ausente) ou undefined (formato inesperado). */
  function efeitoValido(tipo, v) {
    if (v == null) return tipo === 'bool' ? false : null;
    if (tipo === 'bool') return typeof v === 'boolean' ? v : undefined;
    if (typeof v !== 'string' || v.length > 100) return undefined;
    if (tipo === 'env') { const n = v.trim().toUpperCase(); return RX_ENV.test(n) ? n : undefined; }   // o cofre normaliza assim
    if (tipo === 'modo') return RX_MODO.test(v) ? v : undefined;
    if (tipo === 'modelo') return v === '' || RX_MODELO.test(v) ? v : undefined;
    return RX_ESCOLHA.test(v) ? v : undefined;
  }

  /**
   * Os efeitos de `operacao` na forma canônica: um valor por campo da tabela, na ordem dela (efeito: o valor normalizado ou null;
   * segredo: true se há valor, false se não). Null se faltar campo obrigatório ou algum estiver em formato inesperado.
   * Chaves que não são da tabela são ignoradas aqui (a moldura só conhece o que a operação confirma); o servidor as recusa em extrair().
   */
  function validaEfeitos(operacao, efeitos) {
    if (!temEsquema(operacao)) return null;
    if (efeitos != null && (typeof efeitos !== 'object' || Array.isArray(efeitos))) return null;
    const dado = efeitos || {};
    const saida = {};
    for (const [nome, tipo, obrig] of ESQUEMAS[operacao].campos) {
      const bruto = Object.prototype.hasOwnProperty.call(dado, nome) ? dado[nome] : null;
      if (tipo === 'segredo') {
        if (bruto != null && typeof bruto !== 'boolean') return null;
        saida[nome] = bruto === true;
        if (obrig && !saida[nome]) return null;
        continue;
      }
      const v = efeitoValido(tipo, bruto);
      if (v === undefined || (obrig && v === null)) return null;
      saida[nome] = v;
    }
    return saida;
  }

  /** A forma de comparar dois conjuntos de efeitos (vai no bilhete): valores na ordem fixa da tabela. */
  function canonico(operacao, efeitos) {
    const e = validaEfeitos(operacao, efeitos);
    return e ? JSON.stringify(ESQUEMAS[operacao].campos.map(([nome]) => e[nome])) : null;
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

  // O nome que o painel mandou entra só na resposta ao painel, limpo de caractere de controle e curto; o log do Web leva o `codigo` fixo.
  const limpa = (v) => String(v).replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, ' ').slice(0, 30);
  const recusa = (motivo, codigo) => ({ ok: false, motivo, codigo });

  /** O corpo da operação: JSON UTF-8 puro, objeto, sem campo repetido e só com campos da tabela. Devolve { b } ou { motivo }. */
  function lerCorpoFechado(esq, buf, contentType, contentEncoding) {
    if (contentEncoding) return { motivo: 'O corpo do pedido vem com Content-Encoding, e só JSON puro é aceito.', codigo: 'corpo_encoding' };
    if (!RX_JSON_UTF8.test(String(contentType || ''))) return { motivo: 'O corpo do pedido precisa ter Content-Type application/json (UTF-8).', codigo: 'corpo_tipo' };
    let texto;
    try { texto = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (_) { return { motivo: 'O corpo do pedido não é UTF-8 válido.', codigo: 'corpo_utf8' }; }
    let b;
    try { b = JSON.parse(texto); } catch (_) { return { motivo: 'O corpo do pedido não é um JSON válido.', codigo: 'corpo_json' }; }
    if (!b || typeof b !== 'object' || Array.isArray(b)) return { motivo: 'O corpo do pedido precisa ser um objeto JSON.', codigo: 'corpo_nao_objeto' };
    if (temCampoRepetido(texto)) return { motivo: 'O corpo do pedido repete um campo, e não dá para saber qual vale.', codigo: 'corpo_campo_repetido' };
    const fora = Object.keys(b).find((k) => !esq.campos.some((c) => c[0] === k));
    if (fora !== undefined) return { motivo: `O corpo traz o campo "${limpa(fora)}", que esta operação não usa.`, codigo: 'corpo_campo_fora' };
    return { b };
  }

  /**
   * Extrai os efeitos do PEDIDO REAL. `busca` é a query ("?envName=X"), `corpo` o Buffer já lido por inteiro, `contentType` e
   * `contentEncoding` os cabeçalhos. Devolve { ok:true, efeitos, canonico } ou { ok:false, motivo }.
   * `canonico` é o que o Web encaminha no lugar do pedido: { corpo: Buffer|null (JSON do Web), busca: '' ou '?envName=...' }.
   */
  function extrair(operacao, { busca, corpo, contentType, contentEncoding } = {}) {
    if (!temEsquema(operacao)) return recusa('Operação desconhecida.', 'operacao_desconhecida');
    const esq = ESQUEMAS[operacao];
    const params = new URLSearchParams(String(busca || ''));
    const nomes = [...params.keys()];
    const estranho = nomes.find((n) => !esq.query.includes(n));
    if (estranho !== undefined) return recusa(`O endereço traz o parâmetro "${limpa(estranho)}", que esta operação não usa.`, 'query_parametro_fora');
    const repetido = nomes.find((n, i) => nomes.indexOf(n) !== i);
    if (repetido !== undefined) return recusa(`O endereço repete o parâmetro "${limpa(repetido)}", e não dá para saber qual vale.`, 'query_parametro_repetido');
    const buf = corpo == null ? Buffer.alloc(0) : Buffer.from(corpo);
    const bruto = {};   // o que vira efeito
    let original = {};  // o corpo como veio (só para o corpo canônico levar os segredos)
    if (!esq.corpo) {
      if (buf.length) return recusa('Esta operação não tem corpo, e o pedido trouxe um.', 'corpo_inesperado');
      if (params.has('envName')) bruto.envName = params.get('envName');
    } else {
      const lido = lerCorpoFechado(esq, buf, contentType, contentEncoding);
      if (!lido.b) return recusa(lido.motivo, lido.codigo);
      original = lido.b;
      for (const [nome, tipo] of esq.campos) {
        if (!Object.prototype.hasOwnProperty.call(original, nome)) continue;
        if (tipo === 'segredo') {
          if (typeof original[nome] !== 'string') return recusa(`O campo "${nome}" precisa ser texto.`, 'campo_nao_texto');
          if (original[nome].trim()) bruto[nome] = true;
        } else bruto[nome] = original[nome];
      }
    }
    const efeitos = validaEfeitos(operacao, bruto);
    if (!efeitos) return recusa('Faltou um campo obrigatório da operação, ou um campo está em formato inesperado (nome da chave, modo, provedor, modelo).', 'campo_invalido');
    let corpoCanonico = null;
    if (esq.corpo) {
      const saida = {};
      for (const [nome, tipo] of esq.campos) {
        if (tipo === 'segredo') { if (efeitos[nome]) saida[nome] = original[nome]; continue; }
        if (Object.prototype.hasOwnProperty.call(original, nome) && original[nome] != null) saida[nome] = efeitos[nome];
      }
      corpoCanonico = Buffer.from(JSON.stringify(saida), 'utf8');
    }
    return { ok: true, efeitos, canonico: { corpo: corpoCanonico, busca: operacao === 'cofre-revogar' ? `?envName=${encodeURIComponent(efeitos.envName)}` : '' } };
  }

  /** As frases do diálogo sobre os efeitos: só texto fixo e valores já validados pelo formato fechado. */
  function descreveEfeitos(operacao, efeitos) {
    const e = validaEfeitos(operacao, efeitos);
    if (!e) return [];
    const linhas = [];
    if (e.envName) linhas.push('Chave: ' + e.envName + '.');
    if (operacao === 'cofre-guardar') {
      linhas.push('Grava uma chave nova com o valor digitado no painel (o valor não aparece aqui).');
      if (e.provedor) linhas.push('Tipo da chave: ' + e.provedor + '.');
      linhas.push(e.aplicar ? 'Depois de guardar, o agente será reiniciado.' : 'O agente não será reiniciado agora.');
      if (e.avisar) linhas.push('O agente receberá uma mensagem com o nome da chave e os quatro últimos caracteres dela.');
    }
    if (operacao === 'provedor-trocar') {
      linhas.push('IA: ' + e.provedor + ', forma de pagar: ' + e.auth + ', modelo: ' + (e.modelo || 'o padrão') + '. O agente será reiniciado.');
      linhas.push(e.chave ? 'Grava uma chave nova no cofre com o valor digitado no painel (o valor não aparece aqui).' : 'Usa a chave que já está guardada no cofre, sem gravar nenhuma nova.');
    }
    if (operacao === 'provedor-codigo') linhas.push('Envia o código digitado no painel (ele não aparece aqui).');
    if (operacao === 'saude-reiniciar') linhas.push('Modo: ' + e.modo + '. O que o agente estiver fazendo será interrompido.');
    return linhas;
  }

  return { OPERACOES, ESQUEMAS, classificar, naoPrevista, normaliza, validaEfeitos, canonico, extrair, descreveEfeitos, RX_JSON_UTF8 };
});

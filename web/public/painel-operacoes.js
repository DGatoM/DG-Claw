'use strict';
/* painel-operacoes.js: a lista fechada das operações de HOST que o Web faz em nome do painel de um agente (cofre, troca de
   provedor e login do provedor, reinício do runner, transcrição de voz com a chave da plataforma).

   Roda nos dois lados: o servidor (web/server.js) classifica o pedido vindo por /pv/ e responde 428 sem o bilhete de
   confirmação; a moldura (painel-moldura.js) usa a MESMA classificação para montar o texto do diálogo. O texto é dela, nunca
   do iframe. Teste: web/test/painel-moldura.test.js e web/test/painel-isolado.test.js. */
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
    transcrever: 'enviar um áudio para transcrição com a chave de voz da plataforma',
  };

  /** Normaliza como o Express do painel enxerga o caminho: sem query, sem maiúsculas, sem barras repetidas ou finais. */
  function normaliza(caminho) {
    return String(caminho == null ? '' : caminho).split('?')[0].split('#')[0].toLowerCase().replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  }

  /** Devolve a chave da operação de host (uma das de OPERACOES) ou null. `caminho` é o do painel, ex. "/api/cofre". */
  function classificar(metodo, caminho) {
    const m = String(metodo || '').toUpperCase();
    if (!ESCRITA.has(m)) return null;
    const c = normaliza(caminho);
    if (c === '/api/cofre/aplicar') return m === 'POST' ? 'cofre-aplicar' : null;
    if (c === '/api/cofre') return m === 'DELETE' ? 'cofre-revogar' : 'cofre-guardar';
    if (c.startsWith('/api/cofre/')) return m === 'DELETE' ? 'cofre-revogar' : 'cofre-guardar';
    if (/^\/api\/provedor\/login(?:\/codigo)?$/.test(c)) return 'provedor-login';
    if (c === '/api/provedor' || c.startsWith('/api/provedor/')) return 'provedor-trocar';
    if (c === '/api/chat/transcrever') return m === 'POST' ? 'transcrever' : null;
    return null;
  }

  return { OPERACOES, classificar, normaliza };
});

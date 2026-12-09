'use strict';
/* limpa-gravacoes.js: a limpeza das gravações guardadas no aparelho quando a pessoa SAI da conta de propósito (botão
   Sair, link /sair, "Entrar com a senha"). É a única função dessa limpeza: o menu da casca, a conversa, a troca de senha e
   o cadeado a chamam. Sessão expirada, 401 ou abrir o login NÃO apagam nada (a gravação no meio é justamente o que se
   protege; depois de entrar de novo com a mesma conta a conversa oferece recuperá-la).

   Passos: (1) avisa as outras abas pelo BroadcastChannel 'dg-gravacoes' ({ tipo: 'sair' }) para pararem de gravar no
   banco; (2) pede indexedDB.deleteDatabase('dg-gravacoes'). Só o onsuccess vale como apagado; onblocked espera até 3 s e
   a saída segue mesmo assim, com um aviso no console: sair não fica preso por causa disto. */
(function (raiz, fabrica) {
  const m = fabrica(raiz);
  if (typeof module === 'object' && module.exports) module.exports = m;
  else { raiz.DGLimpaGravacoes = m; if (raiz.document) m.instala(raiz.document); }
})(typeof window !== 'undefined' ? window : globalThis, function (raiz) {
  const NOME_BANCO = 'dg-gravacoes';
  const NOME_CANAL = 'dg-gravacoes';
  const ESPERA_MS = 3000;

  /** Avisa as outras abas que a conta saiu. */
  function avisaAbas(amb) {
    try {
      if (typeof amb.BroadcastChannel !== 'function') return;
      const canal = new amb.BroadcastChannel(NOME_CANAL);
      canal.postMessage({ tipo: 'sair' });
      canal.close();
    } catch (e) { console.warn('limpa-gravacoes: não consegui avisar as outras abas da saída (' + e.message + ')'); }
  }

  /** Quem guarda gravações escuta a saída de outra aba: `aoSair()` roda quando uma aba sai da conta. Devolve a função que para de escutar. */
  function escutaSaida(aoSair, amb) {
    amb = amb || raiz;
    try {
      if (typeof amb.BroadcastChannel !== 'function') return function () {};
      const canal = new amb.BroadcastChannel(NOME_CANAL);
      canal.onmessage = function (ev) { if (ev && ev.data && ev.data.tipo === 'sair') aoSair(); };
      return function () { canal.close(); };
    } catch (e) { console.warn('limpa-gravacoes: não consegui escutar a saída das outras abas (' + e.message + ')'); return function () {}; }
  }

  /** Resolve true só no onsuccess; false em erro, bloqueio que não solta no prazo ou sem indexedDB. Nunca rejeita. */
  function apagaBanco(amb, esperaMs) {
    return new Promise(function (resolve) {
      if (!amb.indexedDB || typeof amb.indexedDB.deleteDatabase !== 'function') { resolve(false); return; }
      let fim = false; let prazo = null;
      const acaba = function (ok, aviso) { if (fim) return; fim = true; clearTimeout(prazo); if (aviso) console.warn(aviso); resolve(ok); };
      let r;
      try { r = amb.indexedDB.deleteDatabase(NOME_BANCO); } catch (e) { acaba(false, 'limpa-gravacoes: não consegui pedir para apagar as gravações do aparelho (' + e.message + ')'); return; }
      r.onsuccess = function () { acaba(true); };
      r.onerror = function () { acaba(false, 'limpa-gravacoes: o navegador recusou apagar as gravações do aparelho (' + ((r.error && r.error.message) || 'sem motivo') + ')'); };
      r.onblocked = function () { console.warn('limpa-gravacoes: outra janela ainda usa as gravações do aparelho; o apagar vale quando ela soltar'); };
      prazo = setTimeout(function () { acaba(false, 'limpa-gravacoes: as gravações do aparelho não foram apagadas a tempo (outra janela as segura); a saída segue'); }, esperaMs == null ? ESPERA_MS : esperaMs);
    });
  }

  /** A limpeza da saída. Resolve true se o banco foi apagado. */
  function sair(amb, esperaMs) {
    amb = amb || raiz;
    avisaAbas(amb);
    return apagaBanco(amb, esperaMs);
  }

  /** Todo formulário de Sair (action="/sair") da página passa pela limpeza antes de enviar. Quem já tratou o envio (preventDefault) fica por conta própria. */
  function instala(doc) {
    doc.addEventListener('submit', function (ev) {
      const f = ev.target;
      if (ev.defaultPrevented || !f || typeof f.matches !== 'function' || !f.matches('form[action="/sair"]')) return;
      ev.preventDefault();
      sair().then(function () { f.submit(); }, function () { f.submit(); });
    });
  }

  return { NOME_BANCO, NOME_CANAL, ESPERA_MS, sair, escutaSaida, apagaBanco, avisaAbas, instala };
});

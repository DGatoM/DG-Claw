// sprite-inline.js: no painel isolado (iframe sandbox, origem opaca) o navegador não deixa um <use> apontar para um sprite SVG
// externo (/ds/icones.svg). Aqui o sprite é buscado uma vez, sem credenciais (o Web o serve com CORS aberto, por ser público),
// entra inline no documento e todo <use href="/ds/icones.svg#i-x"> passa a <use href="#i-x">, os que já existem e os que o painel
// criar depois. Só entra na página quando o painel roda dentro da moldura (index.html, bloco da casca-ponte).
(function () {
  'use strict';
  const PREFIXO = '/ds/icones.svg#';
  // Quem monta ícone (dsIcone, sessões, integrações) passa a gerar "#i-x" direto: assim o navegador nem tenta o sprite externo.
  globalThis.DS_SPRITE = '';

  function reescreve(no) {
    if (!no || no.nodeType !== 1) return;
    const usos = no.localName === 'use' ? [no] : Array.from(no.querySelectorAll('use'));
    for (const u of usos) {
      const h = u.getAttribute('href');
      if (h && h.startsWith(PREFIXO)) u.setAttribute('href', '#' + h.slice(PREFIXO.length));
    }
  }

  reescreve(document.documentElement);
  new MutationObserver((lista) => {
    for (const m of lista) {
      if (m.type === 'attributes') reescreve(m.target);
      else m.addedNodes.forEach(reescreve);
    }
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });

  function injeta(texto) {
    const doc = new DOMParser().parseFromString(texto, 'image/svg+xml');
    const svg = doc.documentElement;
    if (!svg || svg.localName !== 'svg' || doc.querySelector('parsererror')) throw new Error('o arquivo não é um SVG válido');
    const no = document.importNode(svg, true);
    no.setAttribute('aria-hidden', 'true');
    no.setAttribute('style', 'position:absolute;width:0;height:0;overflow:hidden');
    document.body.insertBefore(no, document.body.firstChild);
  }

  async function carrega() {
    try {
      const r = await fetch('/ds/icones.svg', { credentials: 'omit', cache: 'force-cache' });
      if (!r.ok) throw new Error('o servidor respondeu ' + r.status);
      injeta(await r.text());
    } catch (e) {
      console.warn('[painel] não consegui carregar o sprite de ícones (' + e.message + '). Os ícones não vão aparecer; recarregue a página e, se repetir, avise quem instalou o DG Claw.');
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', carrega);
  else carrega();
})();

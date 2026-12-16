'use strict';
/* mesa-embutida.js: a Mesa (/mesa) aberta dentro do painel lateral da Conversa (conversa.html, mesa-lado.js).

   A Mesa só se considera embutida quando a URL traz embutida=1 E a página está de fato dentro de um quadro
   (window.self !== window.top). Fora disso (aba própria, ou ?embutida=1 digitado na barra de endereço) ela fica
   exatamente como sempre. Embutida, o CSS esconde o cabeçalho e o menu (o painel já tem o dele) e todo link
   que sai da Mesa para outra tela do app navega a janela de cima, porque o quadro é pequeno demais para elas.
   As partes puras têm teste em web/test/mesa-lado.test.js. */
(function (raiz, fabrica) {
  const m = fabrica(raiz);
  if (typeof module === 'object' && module.exports) module.exports = m;
  else raiz.DGMesaEmbutida = m;
})(this, function (raiz) {
  /* search: location.search; dentroDeQuadro: window.self !== window.top */
  function ehEmbutida(search, dentroDeQuadro) {
    if (!dentroDeQuadro) return false;
    return new URLSearchParams(String(search || '')).get('embutida') === '1';
  }

  /* Login embutido: o "next" é a página de cima (caminho + busca, mesma origem), nunca a /mesa do quadro. */
  function urlLoginDeCima(pathname, search) {
    const p = String(pathname || '/'), q = String(search || '');
    const caminho = p.startsWith('/') && !p.startsWith('//') ? p : '/';
    return '/login?next=' + encodeURIComponent(caminho + q);
  }

  let dentro = false;
  try { dentro = !!raiz.window && raiz.window.self !== raiz.window.top; }
  catch (e) { console.warn('mesa: não consegui saber se a Mesa está dentro de um quadro (sigo como tela inteira):', e.message); }
  const embutida = !!raiz.location && ehEmbutida(raiz.location.search, dentro);
  if (embutida && raiz.document) raiz.document.documentElement.classList.add('embutida');

  /* Vai para outra tela do app. Embutida, quem navega é a janela de cima (mesmo domínio); se ela não deixar,
     a navegação cai no próprio quadro, que ao menos mostra a tela em vez de não fazer nada. */
  function navega(url) {
    if (embutida) {
      try {
        const topo = raiz.window.top.location;
        topo.href = /^\/login(\?|$)/.test(String(url)) ? urlLoginDeCima(topo.pathname, topo.search) : url;
        return;
      }
      catch (e) { console.warn('mesa: a janela de cima não deixou navegar, abro no próprio quadro:', e.message); }
    }
    raiz.location.href = url;
  }

  /* Esc dentro do quadro fecha o painel (o foco do teclado está na Mesa, não na conversa). Não age se a visita guiada, um
     diálogo ou um formulário aberto da Mesa já estiver tratando o Esc. */
  if (embutida && raiz.document) {
    raiz.document.addEventListener('keydown', ev => {
      if (ev.key !== 'Escape' || ev.defaultPrevented) return;
      if (raiz.document.getElementById('tourCaixa') || raiz.document.querySelector('dialog[open], form.mz-form')) return;
      try { raiz.window.parent.DGMesaLado.fecha(); }
      catch (e) { console.warn('mesa: não consegui fechar o painel da Mesa pelo Esc:', e.message); }
    });
  }

  return { ehEmbutida, urlLoginDeCima, navega, embutida };
});

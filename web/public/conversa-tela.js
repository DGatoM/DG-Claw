'use strict';
/* conversa-tela.js: a conversa do agente aberta dentro do painel dele, ao lado da Tela (/p/<slug>/, aba Tela, tela cheia).

   O modo só liga quando a página está de fato dentro de um quadro (window.self !== window.top) E a URL traz
   embutida=1 e contexto=tela. Fora disso (aba própria, ou os parâmetros digitados na barra de endereço) a
   conversa fica exatamente como sempre. Ligado, o CSS (conversa-tela.css) esconde o cabeçalho, o menu e a troca
   de agente; o conversa.js manda `tela: true` no /send; os links para outras telas do app e o login navegam a
   janela de cima; e o estado "agente trabalhando" sobe para o painel por postMessage (sem nenhum texto de
   mensagem). As partes puras têm teste em web/test/conversa-tela.test.js. */
(function (raiz, fabrica) {
  const m = fabrica(raiz);
  if (typeof module === 'object' && module.exports) module.exports = m;
  else raiz.DGConversaTela = m;
})(this, function (raiz) {
  const TIPO_MENSAGEM = 'dgclaw:tela-conversa';
  const TIPO_VISIVEL = 'dgclaw:tela-visivel';
  /* Telas do app que não cabem num quadro estreito: quem clica nelas navega a janela de cima. */
  const TELAS_DO_APP = /^\/(?:a|p|mesa|lembretes|anonimizar|login|sair|empresa|admin)(?:[/?#]|$)|^\/$/;

  function ehModoTela(search, dentroDeQuadro) {
    if (!dentroDeQuadro) return false;
    const q = new URLSearchParams(String(search || ''));
    return q.get('embutida') === '1' && q.get('contexto') === 'tela';
  }

  /* Só manda quando o estado muda. `ultimo` é o que já foi mandado (null: nada ainda). */
  function deveAvisar(ultimo, atual) {
    return typeof atual === 'boolean' && ultimo !== atual;
  }

  /* O que o painel manda ao quadro: {tipo:'dgclaw:tela-visivel', visivel:<bool>}, só da janela de cima e da
     mesma origem. Devolve o booleano, ou null para qualquer outra coisa. */
  function visibilidadeDaMensagem(ev, origem, janelaDeCima) {
    if (!ev || ev.origin !== origem || ev.source !== janelaDeCima) return null;
    const d = ev.data;
    if (!d || typeof d !== 'object' || d.tipo !== TIPO_VISIVEL || typeof d.visivel !== 'boolean') return null;
    return d.visivel;
  }

  function urlLoginDeCima(pathname, search) {
    const p = String(pathname || '/'), q = String(search || '');
    const caminho = p.startsWith('/') && !p.startsWith('//') ? p : '/';
    return '/login?next=' + encodeURIComponent(caminho + q);
  }

  /* O destino (caminho + busca) se o link é de uma tela do app na mesma origem; null para o resto
     (mídia, download, link de fora, âncora), que segue o comportamento normal. */
  function destinoDeCima(href, base, origem) {
    let u;
    try { u = new URL(String(href), String(base)); } catch (e) { return null; }
    if (u.origin !== origem) return null;
    if (!TELAS_DO_APP.test(u.pathname)) return null;
    let b;
    try { b = new URL(String(base)); } catch (e) { return null; }
    if (u.pathname === b.pathname && u.search === b.search) return null;   // âncora da própria página
    return u.pathname + u.search + u.hash;
  }

  let dentro = false;
  try { dentro = !!raiz.window && raiz.window.self !== raiz.window.top; }
  catch (e) { console.warn('conversa-tela: não consegui saber se a conversa está dentro de um quadro (sigo como tela inteira):', e.message); }
  const ativo = !!raiz.location && ehModoTela(raiz.location.search, dentro);

  let visivel = true;
  let ultimoOcupado = null;
  function avisaOcupado(ocupado) {
    if (!ativo || !deveAvisar(ultimoOcupado, ocupado)) return;
    try {
      raiz.window.parent.postMessage({ tipo: TIPO_MENSAGEM, ocupado }, raiz.location.origin);
      ultimoOcupado = ocupado;
    } catch (e) { console.warn('conversa-tela: não consegui avisar o painel se o agente está ocupado:', e.message); }
  }

  /* Vai para outra tela do app pela janela de cima. Se ela não deixar, cai no próprio quadro. */
  function navega(url) {
    if (!ativo) { raiz.location.href = url; return; }
    try {
      const topo = raiz.window.top.location;
      topo.href = /^\/login(\?|$)/.test(String(url)) ? urlLoginDeCima(topo.pathname, topo.search) : url;
    } catch (e) {
      console.warn('conversa-tela: a janela de cima não deixou navegar, abro no próprio quadro:', e.message);
      raiz.location.href = url;
    }
  }

  if (ativo && raiz.document) {
    const doc = raiz.document;
    doc.documentElement.classList.add('conversa-na-tela');
    const faixa = doc.createElement('div');
    faixa.id = 'faixaTelaConversa';
    faixa.className = 'tela-faixa';
    faixa.textContent = 'Conversa na Tela: o que você mandar daqui chega ao agente marcado como vindo da Tela.';
    const poe = () => doc.body.insertBefore(faixa, doc.body.firstChild);
    if (doc.body) poe(); else doc.addEventListener('DOMContentLoaded', poe);

    doc.addEventListener('click', ev => {
      if (ev.defaultPrevented || ev.button || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
      const a = ev.target.closest ? ev.target.closest('a[href]') : null;
      if (!a || a.hasAttribute('download')) return;
      const destino = destinoDeCima(a.getAttribute('href'), raiz.location.href, raiz.location.origin);
      if (!destino) return;
      ev.preventDefault();
      navega(destino);
    });

    raiz.window.addEventListener('message', ev => {
      const v = visibilidadeDaMensagem(ev, raiz.location.origin, raiz.window.parent);
      if (v === null || v === visivel) return;
      visivel = v;
      if (!v && typeof raiz.DGConversaTelaAoEsconder === 'function') {
        try { raiz.DGConversaTelaAoEsconder(); }
        catch (e) { console.warn('conversa-tela: não consegui parar o microfone ao esconder a conversa:', e.message); }
      }
    });

    avisaOcupado(false);
  }

  return { ehModoTela, deveAvisar, visibilidadeDaMensagem, visivel: () => visivel, urlLoginDeCima, destinoDeCima, avisaOcupado, navega, ativo, TIPO_MENSAGEM, TIPO_VISIVEL };
});

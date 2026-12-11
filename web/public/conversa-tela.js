'use strict';
/* conversa-tela.js: a conversa do agente aberta dentro do painel dele, ao lado da Tela (/p/<slug>/, aba Tela, tela cheia).

   O modo só liga quando a página está de fato dentro de um quadro (window.self !== window.top) E a URL traz
   embutida=1 e contexto=tela. Fora disso (aba própria, ou os parâmetros digitados na barra de endereço) a
   conversa fica exatamente como sempre. Ligado, o CSS (conversa-tela.css) esconde o cabeçalho, o menu e a troca
   de agente; o conversa.js manda `tela: true` no /send; os links para outras telas do app e o login navegam a
   janela de cima; o estado "agente trabalhando" sobe para o painel por postMessage (sem nenhum texto de
   mensagem); e o texto do campo é guardado como rascunho, porque o painel remove este quadro quando a conversa
   deixa de estar visível. As partes puras têm teste em web/test/conversa-tela.test.js. */
(function (raiz, fabrica) {
  const m = fabrica(raiz);
  if (typeof module === 'object' && module.exports) module.exports = m;
  else raiz.DGConversaTela = m;
})(this, function (raiz) {
  const TIPO_MENSAGEM = 'dgclaw:tela-conversa';
  const PREFIXO_RASCUNHO = 'dgclaw:tela-rascunho:';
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

  /* A chave do rascunho, por agente (/a/<slug>); null se o caminho não é de uma conversa. */
  function chaveRascunho(pathname) {
    const m = /^\/a\/([a-z0-9][a-z0-9_-]*)(?:[/?#]|$)/i.exec(String(pathname || ''));
    return m ? PREFIXO_RASCUNHO + m[1] : null;
  }

  /* Guarda o texto; texto vazio apaga a chave. Só o texto, nada mais. */
  function guardaRascunho(storage, chave, texto) {
    if (!storage || !chave) return;
    try {
      if (texto) storage.setItem(chave, String(texto));
      else storage.removeItem(chave);
    } catch (e) { console.warn('conversa-tela: não consegui guardar o rascunho do campo (ele se perde se o painel fechar a conversa):', e.message); }
  }

  function lerRascunho(storage, chave) {
    if (!storage || !chave) return '';
    try { return storage.getItem(chave) || ''; }
    catch (e) { console.warn('conversa-tela: não consegui ler o rascunho guardado:', e.message); return ''; }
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

  let ultimoOcupado = null;
  let sincronizaRascunho = () => {};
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

    const chave = chaveRascunho(raiz.location.pathname);
    let armazem = null;
    try { armazem = raiz.window.sessionStorage; }
    catch (e) { console.warn('conversa-tela: o navegador não deixa guardar o rascunho do campo:', e.message); }
    const campo = () => doc.getElementById('entrada');
    /* Grava o que está no campo agora. Chamada também pelo conversa.js depois que o envio é entregue: o campo
       já foi esvaziado e o rascunho velho some (se a pessoa já digitou outra coisa, vale o que está lá). */
    sincronizaRascunho = () => { const c = campo(); if (c) guardaRascunho(armazem, chave, c.value); };
    doc.addEventListener('input', ev => { if (ev.target && ev.target.id === 'entrada') sincronizaRascunho(); });
    const restaura = () => {
      const c = campo(), texto = lerRascunho(armazem, chave);
      if (!c || !texto || c.value) return;
      c.value = texto;
      c.dispatchEvent(new raiz.window.Event('input', { bubbles: true }));   // o conversa.js reajusta a altura
    };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', restaura); else restaura();

    avisaOcupado(false);
  }

  return { ehModoTela, deveAvisar, chaveRascunho, guardaRascunho, lerRascunho, sincronizaRascunho: () => sincronizaRascunho(), urlLoginDeCima, destinoDeCima, avisaOcupado, navega, ativo, TIPO_MENSAGEM };
});

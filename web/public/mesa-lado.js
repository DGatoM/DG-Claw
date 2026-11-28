'use strict';
/* mesa-lado.js: a Mesa de tarefas aberta AO LADO da conversa, em tela larga (tablet, dobrável aberto, computador).

   Vale quando a janela tem pelo menos 720px de largura e 480px de altura (mesma regra do mesa-lado.css; nunca
   por aparelho). Nessa faixa o botão Mesa e o item "Mesa de tarefas" do menu abrem e fecham um painel à direita
   com a própria /mesa dentro de um quadro (iframe). Fora dela eles navegam para /mesa, como sempre.

   O endereço do quadro é montado SÓ aqui, a partir do caminho fixo /mesa, do slug do agente (codificado) e de
   embutida=1. Nada vem de URL, hash ou mensagem. O quadro nasce na primeira abertura. O aberto/fechado fica em
   localStorage (dgclaw.mesaLado). As partes puras têm teste em web/test/mesa-lado.test.js. */
(function (raiz, fabrica) {
  const m = fabrica(raiz);
  if (typeof module === 'object' && module.exports) module.exports = m;
  else raiz.DGMesaLado = m;
})(this, function (raiz) {
  const CHAVE = 'dgclaw.mesaLado';
  const CONSULTA = '(min-width:720px) and (min-height:480px)';

  /* O que o quadro carrega: /mesa?a=<slug>&embutida=1 (o slug sempre codificado). */
  function urlQuadro(slug) {
    return '/mesa?a=' + encodeURIComponent(String(slug == null ? '' : slug)) + '&embutida=1';
  }
  /* O link "Abrir em tela cheia": o mesmo /mesa?a=<slug> do botão Mesa. */
  function urlTelaCheia(slug) {
    return '/mesa?a=' + encodeURIComponent(String(slug == null ? '' : slug));
  }

  /* O quadro só carrega se o módulo do sigilo carregou (sigiloPronto) E diz que está desligado. Sem o módulo, na dúvida, não carrega. */
  function podeCarregarQuadro(e) {
    return !!(e && e.aberta && e.cabe && e.sigiloPronto && !e.sigiloLigado);
  }
  /* A /mesa do quadro caiu no login (sessão expirada): quem deve ir ao login é a janela principal. */
  function deveSubirLogin(pathname) {
    return /^\/login(\/|$)/.test(String(pathname || ''));
  }
  function urlLoginDaConversa(pathname, search) {
    const p = String(pathname || '/');
    return '/login?next=' + encodeURIComponent((p.startsWith('/') && !p.startsWith('//') ? p : '/') + String(search || ''));
  }
  /* valores: o que a pessoa digitou (campos de formulário da Mesa que mudaram do valor original). */
  function temRascunho(valores) {
    return Array.isArray(valores) && valores.some(v => String(v == null ? '' : v).trim() !== '');
  }
  /* Descarrega o quadro? Sigilo ligado ou ausente sempre (segurança vence rascunho); fora de cena só se não houver rascunho. */
  function deveDescarregar(e) {
    if (!e.sigiloPronto || e.sigiloLigado) return true;
    if (e.aberta && e.cabe) return false;
    return !e.rascunho;
  }

  if (!raiz.document) return { CHAVE, CONSULTA, urlQuadro, urlTelaCheia, podeCarregarQuadro, deveSubirLogin, urlLoginDaConversa, temRascunho, deveDescarregar };

  const $ = id => raiz.document.getElementById(id);
  let slugAtual = '', painel = null, quadro = null, mq = null, aberta = false, iniciada = false;

  const lePref = () => {
    try { return raiz.localStorage.getItem(CHAVE) === '1'; }
    catch (e) { console.warn('mesa: não consegui ler se a Mesa ao lado estava aberta (começo fechada):', e.message); return false; }
  };
  const guardaPref = v => {
    try { raiz.localStorage.setItem(CHAVE, v ? '1' : '0'); }
    catch (e) { console.warn('mesa: não consegui guardar se a Mesa ao lado está aberta (vale só nesta aba):', e.message); }
  };

  const cabe = () => !!mq && mq.matches;

  /* Põe o estado na tela: classe no corpo (o CSS decide se o painel aparece), botões e o quadro (só na 1ª vez). */
  function pinta() {
    const corpo = raiz.document.body;
    corpo.classList.toggle('mesa-lado-aberta', aberta);
    const b = $('btnMesa');
    if (b) {
      b.classList.toggle('on', aberta && cabe());
      if (cabe()) b.setAttribute('aria-pressed', aberta ? 'true' : 'false'); else b.removeAttribute('aria-pressed');
    }
    /* Cabeçalho compacto pela largura da COLUNA da conversa (não da janela): com o painel à vista ela pode ficar bem
       mais estreita que a janela, e os botões finais do cabeçalho sumiriam atrás da Mesa. */
    const col = $('chat') ? $('chat').clientWidth : 0;
    corpo.classList.toggle('col-estreita', aberta && cabe() && col > 0 && col < 700);
    if (!quadro) return;
    /* Só carrega com o painel à vista e com o sigilo carregado e desligado. Fora de cena o quadro é descarregado (a /mesa não
       fica consultando em segundo plano), exceto se houver texto digitado num formulário da Mesa: aí só fica escondido. */
    const sig = raiz.DGSigilo;
    const sigiloPronto = !!sig && typeof sig.ligado === 'function';
    const sigiloLigado = corpo.classList.contains('sigilo') || (sigiloPronto && sig.ligado() === true);
    corpo.classList.toggle('mesa-lado-sem-sigilo', !sigiloPronto && !sigiloLigado);
    const estado = { aberta, cabe: cabe(), sigiloPronto, sigiloLigado };
    if (podeCarregarQuadro(estado)) { if (!quadro.getAttribute('src')) quadro.setAttribute('src', urlQuadro(slugAtual)); }
    else if (quadro.getAttribute('src') && deveDescarregar(Object.assign({ rascunho: temRascunho(valoresDigitados()) }, estado))) {
      quadro.setAttribute('src', 'about:blank'); quadro.removeAttribute('src');
    }
  }

  /* O que foi digitado nos formulários da Mesa (mesmo domínio): campos que mudaram do valor original. */
  function valoresDigitados() {
    try {
      const d = quadro && quadro.contentDocument;
      if (!d || !quadro.getAttribute('src')) return [];
      return Array.from(d.querySelectorAll('form input, form textarea'))
        .filter(c => !['hidden', 'checkbox', 'radio', 'button', 'submit'].includes(c.type) && c.value !== c.defaultValue)
        .map(c => c.value);
    } catch (e) { console.warn('mesa: não consegui conferir se há texto digitado na Mesa (descarrego o quadro normalmente):', e.message); return []; }
  }

  /* Sessão expirada: a /mesa do quadro redireciona para o login. Quem vai ao login é a janela principal. */
  function aoCarregarQuadro() {
    try {
      const l = quadro.contentWindow.location;
      if (deveSubirLogin(l.pathname)) raiz.location.href = urlLoginDaConversa(raiz.location.pathname, raiz.location.search);
    } catch (e) { console.warn('mesa: não consegui ver a página do quadro da Mesa (sigo sem checar o login):', e.message); }
  }

  function abre(sim, foco) {
    aberta = !!sim;
    guardaPref(aberta);
    pinta();
    if (!aberta && foco) { const b = $('btnMesa'); if (b) b.focus(); }
    if (aberta && foco) { const f = $('mesaLadoFecha'); if (f) f.focus(); }
  }

  /* No botão Mesa e no item do menu: em tela larga alterna o painel; senão deixa o link navegar. */
  function aoClicarLink(ev) {
    if (!cabe()) return;
    if (ev.button !== 0 || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey) return;   // abrir em nova aba continua valendo
    ev.preventDefault();
    abre(!aberta, false);
    if (aberta) { const f = $('mesaLadoFecha'); if (f) f.focus(); }
  }

  /* slug: o agente desta conversa. colaborador: não existe Mesa para ele, então não cria painel nenhum. */
  function inicia(opcoes) {
    if (iniciada) return;
    const o = opcoes || {};
    painel = $('mesaLado');
    if (o.colaborador || !painel || !raiz.matchMedia) { if (painel) painel.remove(); return; }
    iniciada = true;
    slugAtual = o.slug || '';
    quadro = $('mesaLadoQuadro');
    mq = raiz.matchMedia(CONSULTA);
    const cheia = $('mesaLadoAbrir');
    if (cheia) cheia.setAttribute('href', urlTelaCheia(slugAtual));
    quadro.addEventListener('load', aoCarregarQuadro);
    $('mesaLadoFecha').addEventListener('click', () => abre(false, true));
    painel.addEventListener('keydown', ev => { if (ev.key === 'Escape' && !raiz.document.getElementById('tourCaixa')) { ev.stopPropagation(); abre(false, true); } });
    const btn = $('btnMesa');
    if (btn) btn.addEventListener('click', aoClicarLink);
    const item = raiz.document.querySelector('#mlTabs a[href^="/mesa"]');
    if (item) item.addEventListener('click', aoClicarLink);
    /* dobrar ou desdobrar: o CSS esconde ou mostra o painel; aqui só se cria o quadro, se faltar */
    const aoMudar = () => pinta();
    /* o sigilo liga e desliga pela classe do corpo: o quadro descarrega ou volta junto */
    if (raiz.MutationObserver) new raiz.MutationObserver(aoMudar).observe(raiz.document.body, { attributes: true, attributeFilter: ['class'] });
    if (mq.addEventListener) mq.addEventListener('change', aoMudar); else mq.addListener(aoMudar);
    if (raiz.ResizeObserver && $('chat')) new raiz.ResizeObserver(aoMudar).observe($('chat'));
    aberta = lePref();
    pinta();
  }

  /* Para a visita guiada: o painel está à vista agora? */
  const visivel = () => !!painel && aberta && cabe();

  /* Para o Esc de dentro do quadro (mesa-embutida.js): fecha o painel e devolve o foco ao botão Mesa. */
  const fecha = () => abre(false, true);

  return { CHAVE, CONSULTA, urlQuadro, urlTelaCheia, podeCarregarQuadro, deveSubirLogin, urlLoginDaConversa, temRascunho, deveDescarregar, inicia, visivel, fecha };
});

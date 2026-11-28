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
  /* Rascunho, de forma conservadora: há rascunho se um formulário da Mesa está aberto e à vista, OU se algum campo de
     formulário difere do padrão. Cada campo: { tipo, value, defaultValue, checked, defaultChecked, opcoes:[{selected, defaultSelected}] }. */
  function temRascunho(quadroInfo) {
    const q = quadroInfo || {};
    if (q.formAberto) return true;
    return (q.campos || []).some(c => {
      if (c.tipo === 'checkbox' || c.tipo === 'radio') return !!c.checked !== !!c.defaultChecked;
      if (c.tipo === 'select') return (c.opcoes || []).some(o => !!o.selected !== !!o.defaultSelected);
      return String(c.value == null ? '' : c.value) !== String(c.defaultValue == null ? '' : c.defaultValue);
    });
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

  /* Cabeçalho compacto pela largura da COLUNA da conversa (não da janela), com ou sem a Mesa aberta: com o menu fixo ou a
     Mesa ao lado ela fica bem mais estreita que a janela, e os botões finais do cabeçalho sumiriam. Só na faixa de
     largura e altura do menu fixo e do painel (720x480 para cima); abaixo disso valem as regras de sempre por janela. */
  function ajustaColuna() {
    const chat = $('chat');
    const col = chat ? chat.clientWidth : 0;
    raiz.document.body.classList.toggle('col-estreita', cabe() && col > 0 && col < 700);
  }

  /* Põe o estado na tela: classe no corpo (o CSS decide se o painel aparece), botões e o quadro (só na 1ª vez). */
  function pinta() {
    const corpo = raiz.document.body;
    corpo.classList.toggle('mesa-lado-aberta', aberta);
    const b = $('btnMesa');
    if (b) {
      b.classList.toggle('on', aberta && cabe());
      if (cabe()) b.setAttribute('aria-pressed', aberta ? 'true' : 'false'); else b.removeAttribute('aria-pressed');
    }
    ajustaColuna();
    if (!quadro) return;
    /* Só carrega com o painel à vista e com o sigilo carregado e desligado. Fora de cena o quadro é descarregado (a /mesa não
       fica consultando em segundo plano), exceto se houver texto digitado num formulário da Mesa: aí só fica escondido. */
    const sig = raiz.DGSigilo;
    const sigiloPronto = !!sig && typeof sig.ligado === 'function';
    const sigiloLigado = corpo.classList.contains('sigilo') || (sigiloPronto && sig.ligado() === true);
    corpo.classList.toggle('mesa-lado-sem-sigilo', !sigiloPronto && !sigiloLigado);
    const estado = { aberta, cabe: cabe(), sigiloPronto, sigiloLigado };
    if (podeCarregarQuadro(estado)) { if (!quadro.getAttribute('src')) quadro.setAttribute('src', urlQuadro(slugAtual)); }
    else if (quadro.getAttribute('src') && deveDescarregar(Object.assign({ rascunho: temRascunho(lerQuadro()) }, estado))) {
      quadro.setAttribute('src', 'about:blank'); quadro.removeAttribute('src');
    }
  }

  /* Lê o quadro (mesmo domínio): há formulário aberto à vista? quais campos mudaram do padrão? Sem conseguir ler, sem rascunho. */
  function lerQuadro() {
    try {
      const d = quadro && quadro.contentDocument;
      if (!d || !quadro.getAttribute('src')) return { formAberto: false, campos: [] };
      const formAberto = Array.from(d.querySelectorAll('form.mz-form')).some(f => f.getClientRects().length > 0);
      const campos = Array.from(d.querySelectorAll('form input, form textarea, form select'))
        .filter(c => !['hidden', 'button', 'submit'].includes(c.type))
        .map(c => c.tagName === 'SELECT'
          ? { tipo: 'select', opcoes: Array.from(c.options).map(o => ({ selected: o.selected, defaultSelected: o.defaultSelected })) }
          : { tipo: c.type, value: c.value, defaultValue: c.defaultValue, checked: c.checked, defaultChecked: c.defaultChecked });
      return { formAberto, campos };
    } catch (e) { console.warn('mesa: não consegui conferir se há texto digitado na Mesa (trato como sem rascunho):', e.message); return { formAberto: false, campos: [] }; }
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
    if (raiz.matchMedia) {
      mq = raiz.matchMedia(CONSULTA);
      if (raiz.ResizeObserver && $('chat')) new raiz.ResizeObserver(ajustaColuna).observe($('chat'));
      if (mq.addEventListener) mq.addEventListener('change', ajustaColuna);
      ajustaColuna();
    }
    if (o.colaborador || !painel || !raiz.matchMedia) { if (painel) painel.remove(); return; }
    iniciada = true;
    slugAtual = o.slug || '';
    quadro = $('mesaLadoQuadro');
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
    aberta = lePref();
    pinta();
  }

  /* Para a visita guiada: o painel está à vista agora? */
  const visivel = () => !!painel && aberta && cabe();

  /* Para o Esc de dentro do quadro (mesa-embutida.js): fecha o painel e devolve o foco ao botão Mesa. */
  const fecha = () => abre(false, true);
  /* Para o recarregar-por-versão do conversa.js: há texto digitado ou formulário aberto na Mesa? */
  const rascunhoNoQuadro = () => !!quadro && temRascunho(lerQuadro());

  return { CHAVE, CONSULTA, urlQuadro, urlTelaCheia, podeCarregarQuadro, deveSubirLogin, urlLoginDaConversa, temRascunho, deveDescarregar, inicia, visivel, fecha, rascunhoNoQuadro };
});

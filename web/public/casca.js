'use strict';
/* casca.js: o cabeçalho e o menu do agente (os mesmos da tela de Conversa) para as outras telas:
   Mesa, Lembretes, Avisos e o painel do agente (/p/<slug>/).

   Uso: DGCasca.monta({ pagina, titulo, aoTutorial })
     pagina     chave do item ativo do menu: 'mesa', 'lembretes', 'avisos' ou a de uma aba do painel
     titulo     o que aparece sob o nome do agente, no cabeçalho
     aoTutorial função chamada pelo botão Tutorial do cabeçalho (o tutorial da página)
   Depois: DGCasca.ativa(pagina, titulo) troca o item ativo e o título (o painel faz isso a cada aba);
           DGCasca.extras([{chave, ico, nome}]) acrescenta itens do painel que dependem do que está ligado.

   Quem é o agente: o caminho (/p/<slug>/), senão ?a=<slug>, senão o último aberto (localStorage
   'dgclaw:agente', gravado pela Conversa), senão o primeiro agente que não é o Admin.
   O visual mora em casca.css (não depende do chat.css nem do conversa.css); o menu, em menu-lado.js/css. */
(function (raiz, fabrica) {
  const m = fabrica(raiz);
  if (typeof module === 'object' && module.exports) module.exports = m;
  else raiz.DGCasca = m;
})(this, function (raiz) {
  const esc = s => String(s == null ? '' : s)
    .replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  /* Nome da marca (white label): vem do <meta name="marca-nome"> (ds/marca.js); sem ele, DG Claw. */
  const NOME = (raiz.dsMarca && raiz.dsMarca.nome) || 'DG Claw';
  /* Ícone do sprite; só com nome literal do código. */
  const ico = n => '<svg class="ds-ico" aria-hidden="true"><use href="/ds/icones.svg#i-' + n + '"/></svg>';

  /* ctx = { caminho, busca, guardado }. Devolve o agente da lista ou null (lista vazia). */
  function escolheAgente(lista, ctx) {
    lista = Array.isArray(lista) ? lista : [];
    const c = ctx || {};
    const doCaminho = /^\/p\/([^/]+)/.exec(c.caminho || '');
    let doParam = null;
    try { const q = new URLSearchParams(c.busca || ''); doParam = q.get('a') || q.get('agente'); } catch (_) { /* busca ilegível: segue */ }
    let slug = null;
    try { slug = doCaminho ? decodeURIComponent(doCaminho[1]) : null; } catch (_) { /* caminho ilegível: segue */ }
    for (const id of [slug, doParam, c.guardado]) {
      const a = id && lista.find(x => x.id === id);
      if (a) return a;
    }
    return lista.find(a => a.tipo !== 'admin') || lista[0] || null;
  }

  const MARCACAO_CABECALHO =
    '<header data-tour="casca-cabecalho" id="cabecalho">' +
    '<button class="btn ghost" id="btnMenu" type="button" aria-label="Abrir o menu" data-tour="casca-menu">' + ico('menu') + '</button>' +
    '<div class="av" id="av" aria-hidden="true"></div>' +
    '<div class="who" id="who" data-tour="casca-titulo"><b id="nomeAgente">' + esc(NOME) + '</b><span id="estado"></span></div>' +
    '<a class="btn" id="btnSessoes" href="#" hidden data-tour="casca-sessoes" aria-label="Abrir as Sessões deste agente" title="Sessões de trabalho deste agente">' + ico('monitor') + ' <span class="lbl">Sessões</span></a>' +
    '<button class="btn" id="btnTutorial" type="button" title="Visita guiada desta tela: o que é cada parte e por que está aqui">Tutorial</button>' +
    '</header>';

  /* O seletor de agentes do menu. Colaborador não recebe: o elemento nem entra na página (MARCACAO_MENU_COLAB). */
  const MARCACAO_TROCA =
    '<div class="ml-troca" id="mlTroca" data-tour="agentes" hidden>' +
    '<button type="button" id="mlTrocaBtn" aria-haspopup="true" aria-expanded="false"><span>trocar de agente</span><span class="ml-seta" aria-hidden="true">' + ico('chevron-down') + '</span></button>' +
    '<div class="ml-lista" id="mlLista" role="menu"></div></div>';


  /* Seletor de tema. Os botões são ligados por ds/tema.js (DGTema.ligaControle). */
  const opcaoTema = (valor, nome, explica) =>
    '<button type="button" class="ml-tema-op" role="radio" aria-checked="false" data-tema-op="' + valor + '">' +
    '<span class="ml-tema-am ml-tema-am-' + valor + '" aria-hidden="true"><i></i><i></i></span>' +
    '<span class="ml-tx">' + nome + '<small>' + explica + '</small></span></button>';
  const MARCACAO_TEMA =
    '<div class="ml-tema" id="mlTema" data-tour="ml-tema"><div class="ml-tema-tit" id="mlTemaTit">Tema</div>' +
    '<div role="radiogroup" aria-labelledby="mlTemaTit">' +
    opcaoTema('claro', 'Claro', 'fundo branco, balões cinza e azul') +
    opcaoTema('classico', 'Clássico', 'o visual verde de antes') +
    opcaoTema('escuro', 'Escuro', 'para ambiente com pouca luz') +
    opcaoTema('auto', 'Automático', 'segue o aparelho') +
    '</div></div>';

  /* A única marcação do menu: a Conversa (conversa.html) e as outras telas (monta) usam esta (menu-lado.js mexe nestes ids). */
  const montaMenu = troca =>
    '<div id="overlayMenu"></div>' +
    '<aside id="menu" aria-label="Menu do agente">' +
    '<button class="fechar" id="btnFechaMenu" type="button" aria-label="Fechar o menu">' + ico('x') + '</button>' +
    '<div class="ml-marca" data-tour="gm-marca">' +
    '<div class="ml-moldura" id="mlMoldura" aria-hidden="true"></div>' +
    '<div class="ml-nome" id="mlNome">' + esc(NOME) + '</div>' +
    '<div class="ml-sub" id="mlSub"></div>' +
    '<button type="button" class="gm-tut" id="gmTutorial" aria-label="Tutorial do menu" title="Tutorial: o que é cada parte e por que está aqui">?</button>' +
    troca +
    '</div>' +
    '<section class="ml-uso-bloco" id="mlUso" data-tour="gm-uso" aria-label="Uso da assinatura" role="status" aria-live="polite"><div class="ml-uso-card"><div class="ml-uso-tit">Uso da assinatura</div><div class="ml-uso-rodape">conferindo...</div></div></section>' +
    '<nav class="ml-tabs" id="mlTabs" aria-label="Páginas do agente">' +
    '<div data-tour="gm-conversa"><button type="button" class="ml-tab ativo" id="gmIrConversa" aria-current="page"><span class="ml-ico" aria-hidden="true">' + ico('message') + '</span>Conversa</button></div>' +
    '<div data-tour="gm-mesa"><a class="ml-tab" href="/mesa"><span class="ml-ico" aria-hidden="true">' + ico('board') + '</span>Mesa de tarefas</a></div>' +
    '<div id="mlPainel" data-tour="gm-painel" hidden></div></nav>' +
    '<section class="ml-config" id="mlConfig" data-tour="gm-config" aria-label="Configurações"><h3>Configurações</h3>' +
    '<button type="button" class="ml-tab" id="mlInstalar"><span class="ml-ico" aria-hidden="true">' + ico('download') + '</span><span class="ml-tx">Instalar o app<small id="mlInstalarSub"></small></span></button>' +
    '<p class="ml-ajuda" id="mlInstalarAjuda" role="status" hidden></p>' +
    MARCACAO_TEMA +
    '<button type="button" class="ml-tab ml-chave" id="mlBolinhas" role="switch" aria-checked="true" title="Mostra ou esconde a pilha de bolinhas de resultados e pedidos na conversa"><span class="ml-ico" aria-hidden="true">' + ico('check-circle') + '</span><span class="ml-tx">Bolinhas de tarefas finalizadas<small id="mlBolinhasSub">ligadas</small></span></button>' +
    '<p class="ml-ajuda" id="mlBolinhasErro" role="alert" hidden></p></section>' +
    '<section class="ml-config" id="mlSessao" data-tour="gm-reiniciar" aria-label="Sessão do agente" hidden><h3>Sessão</h3>' +
    '<button type="button" class="ml-tab" id="gmReiniciar" title="Reinicia o processo do agente quando ele trava. A conversa continua de onde estava."><span class="ml-ico" aria-hidden="true">' + ico('refresh') + '</span>Reiniciar sessão</button></section>' +
    '<div class="pe"><div class="conta"><form method="post" action="/sair" id="formSair"><button type="submit" class="sair">Sair</button></form></div></div>' +
    '</aside>';
  const MARCACAO_MENU = montaMenu(MARCACAO_TROCA);
  const MARCACAO_MENU_COLAB = montaMenu('');
  const marcacaoMenu = () => (raiz.DGPapel && raiz.DGPapel.colaborador ? MARCACAO_MENU_COLAB : MARCACAO_MENU);

  /* Cookie não sensível com o último agente aberto: o servidor usa na rota "/" (localStorage ele não enxerga). */
  function guardaAgente(id) {
    if (!id) return;
    try { localStorage.setItem('dgclaw:agente', id); } catch (_) { /* sem armazenamento: o cookie ainda vale */ }
    try {
      document.cookie = 'dgclaw_agente=' + encodeURIComponent(id) + '; Path=/; Max-Age=31536000; SameSite=Lax' +
        (location.protocol === 'https:' ? '; Secure' : '');
    } catch (e) { console.warn('casca: não consegui gravar o cookie do último agente:', e.message); }
  }

  if (!raiz.document) return { escolheAgente, MARCACAO_CABECALHO, MARCACAO_MENU, MARCACAO_MENU_COLAB };

  /* ── Parte com DOM ─────────────────────────────────────────────────────── */
  const $ = id => document.getElementById(id);
  const est = { pagina: '', titulo: '', aoTutorial: null, pronto: false, extras: null, agente: null, lista: [] };

  const abreMenu = sim => {
    const menu = $('menu'), ov = $('overlayMenu');
    if (menu) menu.classList.toggle('abre', !!sim);
    if (ov) ov.classList.toggle('abre', !!sim);
  };

  function pintaCabecalho(ag) {
    document.documentElement.style.setProperty('--accent', ag.cor || 'var(--cor-acento)');
    $('nomeAgente').textContent = ag.nome || NOME;
    const av = $('av');
    const img = ag.avatar_img || (/^https:\/\//i.test(ag.avatar || '') ? ag.avatar : '');
    av.innerHTML = img ? `<img src="${esc(img)}" alt="">` : esc(ag.avatar || (ag.nome || '?').slice(0, 1));
    av.style.background = ag.cor || 'var(--cor-acento)';
  }

  function pintaTitulo() {
    const e = $('estado');
    if (e) e.textContent = est.titulo || '';
  }

  function comTour(fn) {
    if (raiz.DGTour) { fn(); return; }
    const s = document.createElement('script');
    s.src = '/tour.js';
    s.onload = fn;
    s.onerror = () => alert('A visita guiada não carregou. Recarregue a página e tente de novo.');
    document.head.appendChild(s);
  }

  function passosCasca() {
    const nome = (est.agente && est.agente.nome) || 'o agente';
    return [
      { alvo: '#cabecalho', antes: () => abreMenu(false), titulo: 'O cabeçalho',
        oque: 'A foto e o nome do agente, e embaixo o nome da página em que você está. O botão Tutorial, aqui no cabeçalho, explica a página.',
        como: 'O cabeçalho é o mesmo em todas as telas: Conversa, Mesa, Lembretes e as páginas do painel. A cor e a foto são as de ' + nome + '.',
        porque: 'Assim você sabe de quem é a tela e nunca fica sem saber onde está.' },
      ...($('btnSessoes') && !$('btnSessoes').hidden ? [{ alvo: '#btnSessoes', antes: () => abreMenu(false), titulo: 'O botão Sessões',
        oque: 'Um atalho para as sessões de trabalho de ' + nome + ': os cards que andam em paralelo com a conversa principal. Uma bolinha vermelha avisa quando alguma espera uma decisão sua.',
        como: 'Toque nele e a tela de Sessões abre dentro do painel do agente, na mesma janela. No celular o texto some e fica só o ícone do monitor.',
        porque: 'É o mini-Bunker do agente: você acompanha e cria trabalhos longos sem sair procurando no menu.' }] : []),
      { alvo: '#btnMenu', antes: () => abreMenu(false), titulo: 'O botão do menu',
        oque: 'O botão de menu (as três linhas) abre o menu do agente. Em tela larga (computador, tablet ou dobrável aberto) o menu já fica fixo à esquerda, e o botão serve para recolhê-lo e trazê-lo de volta.',
        como: 'No celular, toque nele para ir a outra página, trocar de agente ou sair, e toque fora do menu, no X ou na tecla Esc para fechar. Em tela larga, toque nele para esconder o menu e deixar a página com mais espaço; toque de novo para ele voltar. A escolha fica guardada neste aparelho.',
        porque: 'Mantém a tela limpa no celular e dá mais espaço à página quando você quer, sem perder o caminho de volta.' },
      ...raiz.DGMenuLado.passosMenu({ nome, abre: () => abreMenu(true), fecha: () => abreMenu(false),
        comTroca: est.lista.filter(a => a.tipo === 'admin').concat(est.lista.filter(a => a.tipo !== 'admin')).length > 1,
        naConversa: false, colaborador: !!(raiz.DGPapel && raiz.DGPapel.colaborador) }),
    ];
  }

  function tutorialMenu() {
    comTour(() => {
      const volta = raiz.DGMenuLado.mostraMenuParaTour();
      raiz.DGTour.inicia({ passos: passosCasca(), aoFechar: () => { abreMenu(false); volta(); } });
    });
  }

  function tutorialPagina() {
    if (typeof est.aoTutorial === 'function') {
      try { est.aoTutorial(); } catch (e) { console.warn('casca: o tutorial da página falhou:', e); }
    } else tutorialMenu();
  }

  async function buscaLista() {
    const r = await fetch('/api/v1/agents', { cache: 'no-store', credentials: 'same-origin' });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || d.ok === false) throw new Error((d && d.erro) || ('a API respondeu ' + r.status));
    return Array.isArray(d.agentes) ? d.agentes : [];
  }

  /* A Conversa tem o próprio cabeçalho, mas o menu é este: troca o ponto <div id="menuPonto"> do conversa.html pela marcação. */
  function injetaMenu(idPonto) {
    const ponto = $(idPonto || 'menuPonto');
    if (!ponto) { console.error('casca: o conversa.html não tem o ponto de montagem do menu (#' + (idPonto || 'menuPonto') + '); o menu não foi criado.'); return; }
    ponto.insertAdjacentHTML('beforebegin', marcacaoMenu());
    ponto.remove();
    if (raiz.DGTema) raiz.DGTema.ligaControle();
  }

  /* A faixa de "nova versão" aparece em todas as telas que usam a casca (a Conversa a carrega no próprio HTML). */
  function carregaFaixaAtualizacao() {
    if (raiz.DGAtualizacaoFaixa) return;
    const s = document.createElement('script');
    s.src = '/atualizacao-faixa.js';
    s.onerror = () => console.warn('casca: a faixa de nova versão (/atualizacao-faixa.js) não carregou; as telas seguem sem ela.');
    document.head.appendChild(s);
  }

  /* A faixa de alerta da saúde do servidor (disco, memória, agente fora do ar) também aparece em todas as telas da casca. */
  function carregaFaixaSentinela() {
    if (raiz.DGSentinelaFaixa) return;
    const s = document.createElement('script');
    s.src = '/sentinela-faixa.js';
    s.onerror = () => console.warn('casca: a faixa de alerta do servidor (/sentinela-faixa.js) não carregou; as telas seguem sem ela.');
    document.head.appendChild(s);
  }

  /* A faixa de "integração com defeito" (só do dono) entra do mesmo jeito. */
  function carregaFaixaIntegracoes() {
    if (raiz.DGIntegracoesFaixa) return;
    const s = document.createElement('script');
    s.src = '/integracoes-faixa.js';
    s.onerror = () => console.warn('casca: a faixa de integrações (/integracoes-faixa.js) não carregou; as telas seguem sem ela.');
    document.head.appendChild(s);
  }

  /* O aviso único de segurança (uma janela e um selo) também aparece em todas as telas que usam a casca. */
  function carregaAvisoSeguranca() {
    if (raiz.DGSegurancaResumo) return;
    const carrega = (src, depois) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = depois || null;
      s.onerror = () => console.warn('casca: ' + src + ' não carregou; as telas seguem sem o aviso de segurança.');
      document.head.appendChild(s);
    };
    if (raiz.DGRondaComum) carrega('/seguranca-resumo.js');
    else carrega('/ronda-comum.js', () => carrega('/seguranca-resumo.js'));
  }

  /* O cadeado (Face ID) também precisa estar nas páginas do painel (/p/<agente>/), que só carregam este arquivo.
     Sem a tag no HTML e sem o objeto já carregado, entra aqui; nas telas que já têm a tag, não duplica. */
  function carregaTrava() {
    if (raiz.DGTrava || document.querySelector('script[src="/trava.js"]')) return;
    const s = document.createElement('script');
    s.src = '/trava.js';
    s.onerror = () => console.warn('casca: /trava.js não carregou; esta tela fica sem o aviso de uso e sem o cadeado do Face ID.');
    document.head.appendChild(s);
  }

  function monta(opcoes) {
    const o = opcoes || {};
    est.pagina = o.pagina || '';
    est.titulo = o.titulo || '';
    est.aoTutorial = o.aoTutorial || null;
    if (!document.body) { document.addEventListener('DOMContentLoaded', () => monta(o)); return Promise.resolve(); }
    if ($('cabecalho')) return Promise.resolve();   // já montada
    carregaTrava();
    document.documentElement.classList.add('casca');
    document.body.insertAdjacentHTML('afterbegin', MARCACAO_CABECALHO + marcacaoMenu());
    if (raiz.DGTema) raiz.DGTema.ligaControle();
    pintaTitulo();
    // Faixa de versão, alerta do servidor e aviso de segurança são só do dono.
    /* Mesa dentro do painel lateral da Conversa (html.embutida): as faixas ficam por conta da Conversa, que já as mostra. */
    if (!(raiz.DGPapel && raiz.DGPapel.colaborador) && !document.documentElement.classList.contains('embutida')) {
      carregaFaixaAtualizacao();
      carregaFaixaSentinela();
      carregaFaixaIntegracoes();
      carregaAvisoSeguranca();
    }
    $('btnMenu').onclick = () => { if (!raiz.DGMenuLado.alternaMenuFixo()) abreMenu(true); };
    $('btnFechaMenu').onclick = () => abreMenu(false);
    $('overlayMenu').onclick = () => abreMenu(false);
    $('btnTutorial').onclick = tutorialPagina;
    $('gmTutorial').onclick = tutorialMenu;
    document.addEventListener('keydown', ev => {
      if (ev.key === 'Escape' && $('menu').classList.contains('abre') && !$('tourCaixa')) abreMenu(false);
    });

    let guardado = null;
    try { guardado = localStorage.getItem('dgclaw:agente'); } catch (_) { /* sem armazenamento */ }
    const ctx = { caminho: location.pathname, busca: location.search, guardado };
    return buscaLista().then(lista => ({ lista, erro: null }), e => ({ lista: [], erro: e.message }))
      .then(({ lista, erro }) => {
        est.lista = lista;
        let ag = escolheAgente(lista, ctx);
        const colab = !!(raiz.DGPapel && raiz.DGPapel.colaborador);
        const slug = (/^\/[pa]\/([^/]+)/.exec(location.pathname) || [])[1] || (colab ? '' : (new URLSearchParams(location.search).get('a') || new URLSearchParams(location.search).get('agente') || guardado || ''));
        if (!ag) ag = { id: erro ? slug : '', nome: NOME, cor: '', avatar: NOME.slice(0, 1) };
        est.agente = ag;
        pintaCabecalho(ag);
        if (!erro) guardaAgente(ag.id);
        if (!raiz.DGMenuLado) {
          console.warn('casca: menu-lado.js não carregou; o menu fica sem conteúdo. Carregue /menu-lado.js antes de /casca.js.');
          return;
        }
        raiz.DGMenuLado.inicia({
          agente: ag, agentes: erro ? undefined : lista, erroLista: erro ? 'o servidor respondeu: ' + erro : undefined,
          fecha: () => abreMenu(false), ativo: est.pagina, extras: est.extras || undefined,
        });
        est.pronto = true;
        raiz.DGMenuLado.marca(est.pagina);
      });
  }

  /* Troca o item ativo e o título (o painel chama a cada aba). */
  function ativa(pagina, titulo) {
    est.pagina = pagina || '';
    if (titulo != null) est.titulo = titulo;
    pintaTitulo();
    if (est.pronto && raiz.DGMenuLado) raiz.DGMenuLado.marca(est.pagina);
  }

  /* Itens do painel que dependem do que está ligado (Sessões, Posts, Seguidores, Reuniões). */
  function extras(lista) {
    est.extras = lista;
    if (est.pronto && raiz.DGMenuLado) raiz.DGMenuLado.extras(lista);
  }

  return { monta, ativa, extras, escolheAgente, abreMenu, tutorialMenu, injetaMenu, guardaAgente, carregaTrava };
});

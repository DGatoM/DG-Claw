'use strict';
/* menu-lado.js: o menu do agente na tela de conversa (gaveta no celular, barra fixa no computador).

   Mostra a foto do agente, o seletor para trocar de agente (cada item com a PRÓPRIA foto), a
   Conversa, as páginas do painel daquele agente e a seção Configurações (instalar o app).
   As partes que só montam texto (itemAgente, linksPainel, instrucaoInstalar) ficam fora do DOM e
   têm teste em web/test/menu-lado.test.js. Quem chama é o conversa.js, que já buscou a lista de
   /api/v1/agents: aqui ela não é buscada de novo, a não ser para o botão "recarregar". */
(function (raiz, fabrica) {
  const m = fabrica(raiz);
  if (typeof module === 'object' && module.exports) module.exports = m;
  else raiz.DGMenuLado = m;
})(this, function (raiz) {
  const esc = s => String(s == null ? '' : s)
    .replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  /* Ícone de item: 'i-<nome>' vira o ícone do sprite (/ds/icones.svg); qualquer outro texto (os itens que o painel
     acrescenta trazem um símbolo) sai escapado, como antes. */
  const icoHtml = v => /^i-[a-z0-9-]+$/.test(String(v)) ? '<svg class="ds-ico" aria-hidden="true"><use href="/ds/icones.svg#' + v + '"/></svg>' : esc(v);

  /* chave = o que vai depois de #aba= (o painel abre a aba por ela) */
  const ABAS_PAINEL = [
    ['status', 'i-activity', 'Status'], ['skills', 'i-sparkle', 'Skills'], ['rotinas', 'i-repeat', 'Rotinas'],
    ['cofre', 'i-vault', 'Cofre (chaves)'], ['arquivos', 'i-folder', 'Pasta do agente'],
    ['memory', 'i-layers', 'Memória'], ['operations', 'i-settings', 'Operações'], ['costs', 'i-gem', 'Custos'],
    ['como', 'i-info', 'Como funciona'], ['identity', 'i-id', 'Identidade'], ['personality', 'i-smile', 'Personalidade'],
    ['apps', 'i-layout', 'Apps'], ['integracoes', 'i-link', 'Integrações'], ['socorro', 'i-lifebuoy', 'Socorro'],
  ];


  /* Entradas fixas do menu: a tela de lembretes e a de avisos (valem para qualquer agente). */
  const LINK_LEMBRETES = { nome: 'Lembretes', ico: 'i-clock', href: '/lembretes' };
  const LINK_AVISOS = { nome: 'Avisos', ico: 'i-bell', href: '/avisos' };
  const LINK_SUPORTE = { nome: 'Suporte remoto', ico: 'i-lifebuoy', href: '/suporte' };
  const LINK_MANUAL = { nome: 'Manual', ico: 'i-book', href: '/manual' };
  const LINK_SEGURANCA = { nome: 'Segurança', ico: 'i-shield', href: '/seguranca' };
  const LINK_CONECTAR = { nome: 'Conectar conta', ico: 'i-key', href: '/conectar' };
  const LINK_FACEID = { nome: 'Face ID', ico: 'i-lock', href: '/face-id' };
  const LINK_SENHA = { nome: 'Trocar senha', ico: 'i-key', href: '/trocar-senha' };
  const LINK_COLABORADOR = { nome: 'Convidar colaborador', ico: 'i-users', href: '/colaboradores' };
  const ehColaborador = () => !!(raiz.DGPapel && raiz.DGPapel.colaborador);
  const LINK_ANONIMIZAR = { nome: 'Anonimizar', ico: 'i-glasses', href: '/anonimizar' };
  const LINK_LOGS = { nome: 'Logs', ico: 'i-scroll', href: '/logs' };

  /* Sessões é item fixo para todo agente com painel (a tela fica no painel dele). Devolve o link do menu e os
     endereços que o menu consulta (config: a aba está ligada? pedidos: quantas sessões esperam o dono), ou null. */
  function linkSessoes(a) {
    if (!a || !a.tem_painel) return null;
    const base0 = a.painel_url || ('/p/' + encodeURIComponent(a.id) + '/');
    const base = base0.replace(/\/*$/, '/');
    return { nome: 'Sessões', ico: 'i-monitor', href: base + '#aba=sessoes',
      config: base + 'api/sessoes-config', pedidos: base + 'api/sessoes?grupo=esperando_voce&limite=1' };
  }

  /* Navegador: abre em outra aba o painel do agente já na Tela (VNC interativo), onde o dono faz os logins. O Admin não tem. */
  function linkTela(a) {
    if (!a || !a.tem_painel || a.tipo === 'admin') return null;
    const base = (a.painel_url || ('/p/' + encodeURIComponent(a.id) + '/')).replace(/\/*$/, '/');
    return { nome: 'Navegador', ico: 'i-globe', href: base + '#aba=tela', alvo: '_blank' };
  }

  /* Páginas fora do painel (Mesa, Lembretes) não têm o agente no caminho: levam ?a=<slug> para a
     tela saber de quem é o menu. */
  function comAgente(href, id) {
    if (!id) return href;
    return href + (href.indexOf('?') >= 0 ? '&' : '?') + 'a=' + encodeURIComponent(id);
  }

  /* Qual item do menu o link representa: 'mesa', 'lembretes', a chave de #aba=... ou '' (outro). */
  function chaveDoHref(href) {
    const h = String(href || '');
    const aba = /#aba=([^&]*)/.exec(h);
    if (aba) return decodeURIComponent(aba[1]);
    const caminho = h.split(/[?#]/)[0].replace(/\/+$/, '');
    if (caminho === '/mesa') return 'mesa';
    if (caminho === '/lembretes') return 'lembretes';
    if (caminho === '/avisos') return 'avisos';
    if (caminho === '/suporte') return 'suporte';
    if (caminho === '/seguranca') return 'seguranca';
    if (caminho === '/manual' || caminho.startsWith('/manual/')) return 'manual';
    if (caminho === '/conectar') return 'conectar';
    if (caminho === '/face-id') return 'face-id';
    if (caminho === '/empresa') return 'empresa';
    if (caminho === '/colaboradores') return 'colaboradores';
    if (caminho === '/trocar-senha') return 'senha';
    if (caminho === '/anonimizar') return 'anonimizar';
    if (caminho === '/logs') return 'logs';
    if (/^\/a\/[^/]+$/.test(caminho)) return 'conversa';
    return '';
  }

  /* Ícones dos itens extras que o painel conhece; qualquer outro usa o ponto. */
  const ICONES_EXTRAS = { posts: 'i-image', followers: 'i-users', reunioes: 'i-video' };
  /* Logs: o histórico de todos os agentes, só para o dono e só no menu do Admin. */
  function mostraLogs(ag, colab) { return !colab && !!ag && ag.tipo === 'admin'; }

  /* Itens extras do painel que dependem do que está ligado (Sessões e os poderes). Cada um: { chave, ico, nome }. */
  function linksExtras(a, extras) {
    if (!a || !a.tem_painel || !Array.isArray(extras)) return [];
    const base = a.painel_url || ('/p/' + encodeURIComponent(a.id) + '/');
    // Sessões é item fixo (linkSessoes): um painel de versão antiga que ainda a mande como extra não a duplica
    return extras.filter(x => x && x.chave && x.chave !== 'sessoes' && x.nome).map(x => ({ nome: x.nome, ico: ICONES_EXTRAS[x.chave] || (/^i-[a-z0-9-]+$/.test(String(x.ico)) ? x.ico : 'i-dot'), href: base + '#aba=' + x.chave }));
  }

  /* ── Grupos do menu ─────────────────────────────────────────────────────────────────────────────────────
     Conversa e Mesa ficam fixas no alto (casca.js), seguidas de Pasta do agente. As outras páginas ficam em acordeões;
     Como funciona, Manual e Socorro ficam soltos no fim. O que não está nesta tabela (Navegador, Posts, Seguidores, Reuniões e os
     itens que o painel acrescentar) vai para o grupo "Conexões", que só existe quando há pelo menos um deles.
     Conectar conta, Face ID e Anonimizar entram em Ferramentas, e Convidar colaborador em Segurança (quem tem acesso ao quê). */
  const GRUPOS_MENU = [
    { id: 'perfil', nome: 'Perfil do agente', ico: 'i-id', chaves: ['identity', 'personality', 'memory'] },
    { id: 'dia', nome: 'Dia a dia', ico: 'i-calendar', chaves: ['rotinas', 'lembretes', 'sessoes'] },
    { id: 'ferramentas', nome: 'Ferramentas', ico: 'i-package', chaves: ['skills', 'apps', 'integracoes', 'conectar', 'faceid', 'anonimizar'] },
    { id: 'operacao', nome: 'Operação', ico: 'i-activity', chaves: ['status', 'operations', 'costs', 'logs'] },
    { id: 'seguranca', nome: 'Segurança', ico: 'i-shield', chaves: ['seguranca', 'cofre', 'empresa', 'avisos', 'suporte', 'colaboradores', 'senha'] },
  ];
  const GRUPO_CONEXOES = { id: 'conexoes', nome: 'Conexões', ico: 'i-globe' };
  const CHAVES_FIXAS = ['arquivos'];
  const CHAVES_RODAPE = ['como', 'manual', 'socorro'];
  const CHAVE_ABERTOS = 'dgclaw:menu-grupos';

  /* Todos os itens que este agente tem no menu (fora Conversa e Mesa, que vêm no HTML). Cada um: { chave, nome, ico, href, id?, alvo?, tour? }. */
  function montaItens(ag, colab) {
    const itens = linksPainel(ag).filter(l => !colab || chaveDoHref(l.href) !== 'cofre')
      .map(l => ({ chave: chaveDoHref(l.href), nome: l.nome, ico: l.ico, href: l.href }));
    const id = ag && ag.id;
    const fixo = (chave, l, tour) => itens.push({ chave, nome: l.nome, ico: l.ico, href: comAgente(l.href, id), tour });
    if (!colab) { fixo('lembretes', LINK_LEMBRETES, 'gm-lembretes'); fixo('avisos', LINK_AVISOS, 'gm-avisos'); fixo('suporte', LINK_SUPORTE, 'gm-suporte'); fixo('seguranca', LINK_SEGURANCA, 'gm-seguranca'); itens.push({ chave: 'manual', nome: LINK_MANUAL.nome, ico: LINK_MANUAL.ico, href: LINK_MANUAL.href, tour: 'gm-manual' }); }
    fixo('conectar', LINK_CONECTAR, 'gm-conectar');
    fixo('faceid', LINK_FACEID, 'gm-faceid');
    if (!colab) fixo('anonimizar', LINK_ANONIMIZAR, 'gm-anonimizar');
    if (!colab) itens.push({ chave: 'senha', nome: LINK_SENHA.nome, ico: LINK_SENHA.ico, href: LINK_SENHA.href, tour: 'gm-senha' });
    if (mostraLogs(ag, colab)) itens.push({ chave: 'empresa', nome: 'Recursos da empresa', ico: 'i-vault', href: '/empresa?agente=admin' });
    if (mostraLogs(ag, colab)) fixo('logs', LINK_LOGS, 'gm-logs');
    // Convidar colaborador: só o dono, e nunca para o Admin (o Admin mexe no servidor inteiro)
    if (!colab && ag && ag.tipo !== 'admin' && id) {
      itens.push({ chave: 'colaboradores', nome: LINK_COLABORADOR.nome, ico: LINK_COLABORADOR.ico, href: LINK_COLABORADOR.href + '?agente=' + encodeURIComponent(id), tour: 'gm-colaborador' });
    }
    const sess = linkSessoes(ag);
    if (sess) itens.push({ chave: 'sessoes', nome: sess.nome, ico: sess.ico, href: sess.href, id: 'mlSessoes', tour: 'gm-sessoes' });
    // Colaborador não vê a Tela do agente: o navegador logado é do dono.
    const tela = colab ? null : linkTela(ag);
    if (tela) itens.push({ chave: 'tela', nome: tela.nome, ico: tela.ico, href: tela.href, id: 'mlTela', alvo: tela.alvo, tour: 'gm-tela' });
    // Apps do agente publicados com "fixar": o Web só manda a lista para o dono.
    if (!colab) for (const app of (ag && ag.apps_fixos) || []) itens.push({ chave: 'app:' + app.id, nome: app.nome, ico: 'i-layout', href: app.url, alvo: '_blank' });
    return itens;
  }

  /* Reparte os itens: { fixos, grupos: [{ id, nome, ico, itens }], conexoes, rodape }. Grupo sem item não aparece. */
  function organizaMenu(itens) {
    const por = new Map();
    for (const i of itens) if (i && i.chave && !por.has(i.chave)) por.set(i.chave, i);
    const usados = new Set();
    const pega = chaves => chaves.map(c => por.get(c)).filter(Boolean).map(i => { usados.add(i.chave); return i; });
    const fixos = pega(CHAVES_FIXAS.concat((itens || []).filter(i => i && /^app:/.test(i.chave)).map(i => i.chave)));
    const grupos = GRUPOS_MENU.map(g => ({ id: g.id, nome: g.nome, ico: g.ico, itens: pega(g.chaves) })).filter(g => g.itens.length);
    const rodape = pega(CHAVES_RODAPE);
    const conexoes = (itens || []).filter(i => i && !usados.has(i.chave));
    return { fixos, grupos, conexoes, rodape };
  }

  function itemMenuHtml(it) {
    const a = `<a class="ml-tab"${it.id ? ` id="${esc(it.id)}"` : ''}${it.extra ? ' data-extra="1"' : ''} href="${esc(it.href)}"` +
      `${it.alvo ? ` target="${esc(it.alvo)}" rel="noopener"` : ''}>` +
      `<span class="ml-ico" aria-hidden="true">${icoHtml(it.ico)}</span>${esc(it.nome)}</a>`;
    return it.tour ? `<div data-tour="${esc(it.tour)}">${a}</div>` : a;
  }

  /* Um acordeão. aberto: boolean. O cabeçalho é um botão com aria-expanded e aria-controls; o conteúdo fechado fica invisível
     (visibility:hidden no CSS) e sai da ordem do Tab. Os selos de atenção entram em [data-selos], sempre visíveis no cabeçalho. */
  function grupoHtml(g, aberto) {
    const idLista = 'mlG-' + g.id;
    return `<div class="ml-grupo${aberto ? ' aberto' : ''}" data-grupo="${esc(g.id)}" data-tour="gm-grupo-${esc(g.id)}"${g.vazio ? ' hidden' : ''}>` +
      `<button type="button" class="ml-grupo-cab" id="${idLista}-b" aria-expanded="${aberto ? 'true' : 'false'}" aria-controls="${idLista}">` +
      `<span class="ml-ico" aria-hidden="true">${icoHtml(g.ico)}</span><span class="ml-grupo-nome">${esc(g.nome)}</span>` +
      `<span class="ml-grupo-selos" data-selos></span>` +
      `<span class="ml-grupo-seta" aria-hidden="true">${icoHtml('i-chevron-down')}</span></button>` +
      `<div class="ml-grupo-itens" id="${idLista}" role="group" aria-labelledby="${idLista}-b"><div class="ml-grupo-lista" data-itens>` +
      g.itens.map(i => itemMenuHtml(i)).join('') + `</div></div></div>`;
  }

  /* O miolo do #mlPainel. abertos: { [idDoGrupo]: boolean } (o que a pessoa deixou aberto, vindo do aparelho). */
  function menuHtml(org, abertos) {
    const ab = abertos || {};
    const cx = Object.assign({ itens: org.conexoes, vazio: !org.conexoes.length }, GRUPO_CONEXOES);
    return org.fixos.map(i => itemMenuHtml(i)).join('') +
      org.grupos.map(g => grupoHtml(g, ab[g.id] === true)).join('') +
      grupoHtml(cx, ab[GRUPO_CONEXOES.id] === true) +
      (org.rodape.length ? `<div class="ml-solto">${org.rodape.map(i => itemMenuHtml(i)).join('')}</div>` : '');
  }

  /* Qual grupo guarda o item dessa chave ('' se for fixo, solto ou não existir). */
  function grupoDaChave(chave) {
    if (!chave) return '';
    const g = GRUPOS_MENU.find(x => x.chaves.indexOf(chave) >= 0);
    if (g) return g.id;
    return CHAVES_FIXAS.indexOf(chave) >= 0 || CHAVES_RODAPE.indexOf(chave) >= 0 || chave === 'conversa' || chave === 'mesa' ? '' : GRUPO_CONEXOES.id;
  }

  /* Passos da visita guiada do menu, os mesmos na Conversa e nas outras telas.
     o = { nome, abre(), fecha(), comTroca, naConversa } */
  function passosMenu(o) {
    const nome = o.nome;
    const abre = o.abre || function () {};
    const passoTema = {
      alvo: '[data-tour="ml-tema"]', antes: abre, titulo: 'O tema da tela',
      oque: 'As cores do app: Claro, Clássico (o verde de antes), Escuro e Automático.',
      como: 'Toque em um deles e a tela muda na hora. A escolha fica guardada só neste aparelho. No Automático, a tela acompanha o claro ou escuro do próprio aparelho.',
      porque: 'Cada pessoa enxerga melhor de um jeito, e o mesmo app é usado de dia e de noite.',
    };
    if (o.colaborador) {
      return [{
        alvo: '#mlMoldura', antes: abre, titulo: 'O menu',
        oque: 'A foto e o nome de ' + nome + ', o agente com quem você conversa, e as páginas dele: a Conversa, as Sessões de trabalho, as páginas do painel (Rotinas, Memória, Pasta e as outras, reunidas em grupos que abrem e fecham) e Conectar conta.',
        como: (o.naConversa ? 'O item Conversa (esta tela) fica no alto.' : 'O item Conversa, no alto, leva de volta ao chat.') + ' Cada página do painel abre na mesma janela. Conectar conta serve para ligar a sua conta de IA ao agente, quando ele ainda não tem uma. Face ID liga a trava do app neste aparelho. No fim do menu, o botão Sair encerra a sua sessão.',
        porque: 'Você tem acesso a tudo deste agente. Os outros agentes e as configurações do sistema inteiro (chaves, colaboradores, cofre) ficam com o dono.',
      }, passoTema];
    }
    const passos = [{
      alvo: '#mlMoldura', antes: abre, titulo: 'O menu do agente',
      oque: 'A foto, o nome e as páginas de ' + nome + ', sempre no lado esquerdo. No computador ele fica aberto o tempo todo; no celular abre pelo botão de menu (as três linhas).',
      como: (o.naConversa ? 'O item Conversa (esta tela) fica no alto.' : 'O item Conversa, no alto, leva de volta ao chat.') +
        ' Os outros itens levam à Mesa, às Sessões de trabalho dele, à Tela (o navegador dele, onde você faz os logins), aos Lembretes, aos Avisos, ao Suporte remoto, à Segurança, à Anonimizar (documentos sem dados pessoais), aos Logs (só no Admin: o histórico do que cada agente fez), a Conectar conta (onde você conecta a conta do Claude de cada agente), ao Face ID (a trava do app com o rosto ou a digital, ligada aparelho por aparelho), a Trocar senha (a senha com que você entra no painel; exige a atual) e às páginas do painel dele. O Tutorial, aqui em cima, repete esta visita.',
      porque: 'Assim a conversa e o painel de cada agente ficam no mesmo lugar, sem link escondido.',
    }];
    if (o.comTroca) {
      passos.push({
        alvo: '#mlTroca', antes: abre, titulo: 'Trocar de agente',
        oque: 'Um seletor com todos os agentes que trabalham para você, cada um com a sua foto. O Admin vem primeiro, com o selo "admin"; o agente em que você está aparece marcado com "aqui".',
        como: 'Toque em "trocar de agente" e escolha um da lista: a conversa e o menu passam a ser dele. Cada agente tem a própria conversa e a própria memória.',
        porque: 'Você escolhe com quem falar sem sair desta tela. O Admin cuida da instalação e dos ajustes; os outros fazem o trabalho do dia a dia.',
      });
    }
    if (raiz.document && raiz.document.getElementById('mlUso')) {
      passos.push({
        alvo: '#mlUso', antes: abre, titulo: 'Uso da assinatura',
        oque: 'Quanto da sua assinatura de IA já foi gasto: a janela de 5 horas e a da semana, com o horário em que cada uma zera.',
        como: 'O número vem do próprio Claude ou Codex a cada resposta do agente. Verde abaixo de 70%, âmbar de 70% a 89% e vermelho a partir de 90%. "Sem dado" quer dizer que ainda não foi medido, não que está zerado.',
        porque: 'A assinatura é da conta, não de cada agente. Assim você vê de relance se ainda dá para pedir trabalho pesado.',
      });
    }
    // Os grupos: o passo seguinte aponta para um item que fica dentro de um grupo e abre esse grupo antes de apontar.
    const abreGrupo = id => {
      abre();
      const f = typeof o.abreGrupo === 'function' ? o.abreGrupo : (raiz.DGMenuLado && raiz.DGMenuLado.abreGrupo);
      if (typeof f === 'function') f(id);
    };
    passos.push({
      alvo: '[data-tour="gm-painel"]', antes: abre, titulo: 'Os grupos do menu',
      oque: 'As páginas de ' + nome + ' estão reunidas em grupos que abrem e fecham: Perfil do agente, Dia a dia, Ferramentas, Operação e Segurança. Conversa, Mesa e Pasta do agente ficam sempre à vista, e Como funciona e Socorro ficam soltos no fim.',
      como: 'Toque no nome de um grupo para abrir ou fechar. O grupo da página em que você está abre sozinho, e o menu lembra neste aparelho quais você deixou abertos. Uma bolinha no nome do grupo avisa que há algo esperando você lá dentro, mesmo com ele fechado. Um grupo só aparece se ele tiver algo para você.',
      porque: 'Eram mais de vinte itens em fila. Agrupados, o que você usa todo dia fica à mão e o resto fica a um toque.',
    });
    passos.push({
      alvo: '[data-tour="gm-lembretes"]', antes: () => abreGrupo('dia'), titulo: 'Um item dentro de um grupo',
      oque: 'Os Lembretes ficam no grupo Dia a dia, junto com as Rotinas e as Sessões. Esta visita abriu o grupo para apontar o item.',
      como: 'Quando a visita precisa mostrar um item de um grupo fechado, ela abre o grupo sozinha. Fora da visita, você abre o grupo tocando no nome dele.',
      porque: 'Assim nenhum item fica escondido de quem está aprendendo o menu.',
    });
    passos.push(passoTema);
    return passos;
  }

  /* A foto vem SEMPRE do próprio agente do item. Sem foto, círculo com a cor dele e a letra. */
  function fotoDe(a) {
    const img = a.avatar_img || (/^https:\/\//i.test(a.avatar || '') ? a.avatar : '');
    if (img) return `<img src="${esc(img)}" alt="">`;
    return esc(a.avatar || (a.nome || '?').slice(0, 1));
  }

  /* Hora da última mensagem: "hh:mm" se foi hoje, "ontem" ou "dd/mm". ts em epoch ms; sem ts (null,
     0 ou inválido) devolve '' e o item fica sem hora, porque "não sei" não é "meia-noite de 1970". */
  function horaCurta(ts, agora) {
    if (typeof ts !== 'number' || !isFinite(ts) || ts <= 0) return '';
    const d = new Date(ts), hoje = agora ? new Date(agora) : new Date();
    const dia = x => x.getFullYear() * 10000 + x.getMonth() * 100 + x.getDate();
    const p2 = n => String(n).padStart(2, '0');
    if (dia(d) === dia(hoje)) return p2(d.getHours()) + ':' + p2(d.getMinutes());
    const ontem = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() - 1);
    if (dia(d) === dia(ontem)) return 'ontem';
    return p2(d.getDate()) + '/' + p2(d.getMonth() + 1);
  }

  /* O selo de atenção de um agente. `a` traz o que o servidor diz (GET /api/v1/estados): estado, resumo,
     nao_lidas, marcada_nao_lida. Prioridade: precisa de você > não lido > trabalhando. O agente em que a pessoa
     já está não ganha selo (a própria conversa mostra o que ele faz). Devolve { tipo, rotulo, resumo } ou null.
     `nao_lidas` null (não medido) não vira bolinha; "sem sinal" também não vira selo nenhum. */
  function seloDe(a, aqui) {
    if (!a || aqui) return null;
    if (a.estado === 'precisa_de_voce') {
      return { tipo: 'precisa', rotulo: 'precisa de você' + (a.resumo ? ': ' + a.resumo : ''), resumo: a.resumo || '' };
    }
    const n = a.nao_lidas;
    const temN = typeof n === 'number' && isFinite(n) && n > 0;
    if (temN) return { tipo: 'nao_lido', rotulo: n + (n === 1 ? ' mensagem não lida' : ' mensagens não lidas') + (a.mais ? ' ou mais' : ''), n };
    if (a.marcada_nao_lida === true) return { tipo: 'marcada', rotulo: 'marcada como não lida' };
    if (a.estado === 'trabalhando') return { tipo: 'trabalhando', rotulo: 'trabalhando' };
    return null;
  }

  function seloMenu(a, aqui) {
    const s = seloDe(a, aqui);
    if (!s) return '';
    if (s.tipo === 'precisa') return `<span class="ml-aten" role="img" aria-label="${esc(s.rotulo)}">!</span>`;
    if (s.tipo === 'nao_lido') return bolinhaMenu(a, aqui);
    if (s.tipo === 'marcada') return `<span class="ml-nl ml-nl-ponto" role="img" aria-label="${esc(s.rotulo)}"></span>`;
    return `<span class="ml-trab" role="img" aria-label="${esc(s.rotulo)}"><i></i><i></i><i></i></span>`;
  }

  function itemAgente(a, atualId) {
    const aqui = a.id === atualId;
    const selo = seloDe(a, aqui);
    // quem precisa de você mostra o motivo no lugar do subtítulo: é a razão de olhar para ele agora
    const sub = selo && selo.tipo === 'precisa' && selo.resumo ? selo.resumo
      : (a.subtitulo || [a.provedor, a.modelo].filter(Boolean).join(' · '));
    const link = `<a class="ml-ag${aqui ? ' atual' : ''}${selo && selo.tipo === 'precisa' ? ' precisa' : ''}" role="menuitem" href="/a/${encodeURIComponent(a.id)}"` +
      `${aqui ? ' aria-current="page"' : ''}>` +
      `<span class="ml-mini" style="background:${esc(a.cor || '#2f9e5e')}">${fotoDe(a)}</span>` +
      `<span class="ml-quem"><b>${esc(a.nome)}</b><small>${esc(sub)}</small></span>` +
      `${aqui ? '<span class="ml-aqui">aqui</span>' : ''}` +
      `${horaCurta(a.ultima_ts) ? `<span class="ml-hora">${esc(horaCurta(a.ultima_ts))}</span>` : ''}` +
      `${seloMenu(a, aqui)}</a>`;
    if (aqui) return link;
    // O ⋯ é a via acessível para marcar como não lida (o toque longo no item faz o mesmo).
    const marcada = a.marcada_nao_lida === true;
    const id = esc(a.id);
    return `<div class="ml-linha">${link}` +
      `<button type="button" class="ml-mais" data-mais="${id}" aria-haspopup="true" aria-expanded="${a.acoes_abertas ? 'true' : 'false'}" ` +
      `aria-label="Mais ações de ${esc(a.nome)}" title="Mais ações">⋯</button>` +
      `<div class="ml-acoes"${a.acoes_abertas ? '' : ' hidden'}>` +
      `<button type="button" data-nao-lida="${id}" data-ligar="${marcada ? '0' : '1'}">${marcada ? 'Desmarcar como não lida' : 'Marcar como não lida'}</button></div></div>`;
  }

  /* Bolinha de não lidas. `a.nao_lidas` é número (a contagem do servidor), `a.mais` marca "passou do teto".
     null (não medido), 0 e o agente em que a pessoa já está não mostram nada: sumir é melhor que mentir. */
  function bolinhaMenu(a, aqui) {
    const n = a.nao_lidas;
    if (aqui || typeof n !== 'number' || !isFinite(n) || n <= 0) return '';
    const texto = (a.mais || n > 99) ? '99+' : String(n);
    const rot = n + (n === 1 ? ' mensagem não lida' : ' mensagens não lidas') + (a.mais ? ' ou mais' : '');
    return `<span class="ml-nl" role="img" aria-label="${esc(rot)}">${texto}</span>`;
  }

  /* Soma das não lidas dos OUTROS agentes. null (não medido) entra como nada, nunca como número.
     Conversa marcada como não lida, sem mensagem nova, conta como 1. */
  function totalNaoLidas(lista, contagens, atualId) {
    let total = 0;
    for (const a of lista || []) {
      const c = contagens && contagens[a.id];
      const n = c && c.nao_lidas;
      if (a.id === atualId) continue;
      if (typeof n === 'number' && isFinite(n) && n > 0) total += n;
      else if (c && c.marcada_nao_lida === true) total += 1;
    }
    return total;
  }

  /* Quantos dos OUTROS agentes precisam de você agora (liga o selo âmbar do menu). */
  function totalPrecisam(lista, contagens, atualId) {
    let total = 0;
    for (const a of lista || []) {
      const c = contagens && contagens[a.id];
      if (a.id !== atualId && c && c.estado === 'precisa_de_voce') total += 1;
    }
    return total;
  }


  /* Uso da assinatura: bloco compacto, sempre à mostra logo abaixo do seletor de agentes. Verde abaixo de 70, âmbar de 70 a 89, vermelho a partir de 90. */
  function corUso(pct) { return pct >= 90 ? 'vermelho' : pct >= 70 ? 'ambar' : 'verde'; }

  const DIAS_USO = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

  /* "14h" quando os minutos são 00, senão "18h40". */
  function horaUso(d) {
    const m = d.getMinutes();
    return d.getHours() + 'h' + (m ? String(m).padStart(2, '0') : '');
  }

  /* "hoje às 18h40", "amanhã às 14h", "sáb às 9h" (até 6 dias) ou "25/10 às 9h", no horário do aparelho. */
  function quandoZeraUso(iso, agora) {
    const d = new Date(iso), hoje = agora ? new Date(agora) : new Date();
    if (!isFinite(d.getTime())) return '';
    const dia0 = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const dias = Math.round((dia0(d) - dia0(hoje)) / 86400000);
    const hora = 'às ' + horaUso(d);
    if (dias === 0) return 'hoje ' + hora;
    if (dias === 1) return 'amanhã ' + hora;
    if (dias > 1 && dias <= 6) return DIAS_USO[d.getDay()] + ' ' + hora;
    return String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + ' ' + hora;
  }

  /* "medido agora", "medido há 1 minuto", "medido há 3 horas"... Devolve { texto, velho } (velho: mais de 30 minutos). */
  function tempoMedidoUso(iso, agora) {
    const t = new Date(iso).getTime();
    if (!isFinite(t)) return null;
    const seg = Math.max(0, ((agora == null ? Date.now() : agora) - t) / 1000);
    const min = Math.floor(seg / 60), h = Math.floor(min / 60);
    const velho = min > 30;
    if (min < 1) return { texto: 'medido agora', velho };
    if (min < 60) return { texto: 'medido há ' + (min === 1 ? '1 minuto' : min + ' minutos'), velho };
    if (h <= 47) return { texto: 'medido há ' + (h === 1 ? '1 hora' : h + ' horas'), velho };
    const dias = Math.floor(h / 24);
    return { texto: 'medido há ' + dias + ' dias', velho };
  }

  /* Percentual com vírgula decimal: 37,5%; inteiro sem casa. */
  function pctTextoUso(pct) { return (Number.isInteger(pct) ? String(pct) : pct.toFixed(1).replace('.', ',')) + '%'; }

  /* Uma janela = linha "5h [barra] 37,5%" e, embaixo, "zera hoje às 18h40" (largura toda).
     Sem dado: "sem dado" e nenhuma frase (null nunca vira 0%). Vencida: 0% com a barra vazia e a frase "zerou às 14h". */
  function janelaUso(rotulo, j, agora) {
    const ini = `<div class="ml-uso-lin"><span class="ml-uso-rot">${esc(rotulo)}</span>`;
    if (!j || typeof j.usado_pct !== 'number' || !isFinite(j.usado_pct)) {
      return `${ini}<span class="ml-uso-bar"><i style="width:0"></i></span><span class="ml-uso-pct sem">sem dado</span></div>`;
    }
    let pct = 0, frase = '';
    if (j.vencida) {
      const d = new Date(j.zera_em);
      frase = isFinite(d.getTime()) ? 'zerou às ' + horaUso(d) : 'zerou';
    } else {
      pct = Math.max(0, Math.min(100, j.usado_pct));
      const q = j.zera_em ? quandoZeraUso(j.zera_em, agora) : '';
      frase = q ? 'zera ' + q : '';
    }
    const txt = pctTextoUso(pct), cor = corUso(pct);
    return `${ini}<span class="ml-uso-bar ${cor}" role="img" aria-label="${esc(rotulo)}: ${esc(j.vencida ? 'zerou' : txt + ' usado')}"><i style="width:${pct}%"></i></span>` +
      `<span class="ml-uso-pct ${cor}">${esc(txt)}</span></div>` + (frase ? `<div class="ml-uso-zera">${esc(frase)}</div>` : '');
  }

  /* Um cartão de uso. dados = { titulo, uso (ou null), dica, rodape: {texto, classe} }. */
  function cartaoUso(dados, agora) {
    const u = dados.uso;
    const r = dados.rodape;
    return `<div class="ml-uso-card"${dados.dica ? ` title="${esc(dados.dica)}"` : ''}>` +
      `<div class="ml-uso-tit">${esc(dados.titulo)}</div>` +
      janelaUso('5 horas', u && u.sessao_5h, agora) + janelaUso('Semana', u && u.semanal, agora) +
      `<div class="ml-uso-rodape${r.classe ? ' ' + r.classe : ''}"${r.dica ? ` title="${esc(r.dica)}"` : ''}>${esc(r.texto)}</div></div>`;
  }

  /* O HTML de dentro do #mlUso para uma resposta boa de GET /api/v1/uso.
     Com atualId (o slug do agente selecionado) presente na resposta, o bloco mostra UM cartão com a medição do próprio
     agente (nunca a de outro agente do grupo). Se ele não tem medição, mostra "sem medição ainda" com a causa dele,
     mesmo quando outros agentes têm medição. O título leva o provedor do agente quando a instalação tem agentes em
     mais de um provedor (variosProvedores, calculado da lista de agentes, porque a resposta vem só com o selecionado)
     ou quando a própria medição é do ChatGPT, mesmo que o cadastro ainda diga Claude. Se o agente tem erro, o rodapé
     diz "não consegui ler o uso" e a dica é o erro; se só tem motivo,
     "sem medição ainda" com o motivo. Com atualId que não está na resposta, mostra "agente indisponível". A visão
     agrupada não existe: sem atualId, o cartão pede para escolher um agente. */
  function usoHtml(agentes, nomesPorSlug, agora, atualId, variosProvedores) {
    const rotulo = { claude: 'Claude', codex: 'ChatGPT' };
    const semMedicao = (dica) => cartaoUso({ titulo: 'Uso da assinatura', uso: null,
      rodape: { texto: 'sem medição ainda', dica: dica || '' } }, agora);
    if (atualId && !(agentes && Object.prototype.hasOwnProperty.call(agentes, atualId))) {
      return cartaoUso({ titulo: 'Uso da assinatura', uso: null,
        rodape: { texto: 'agente indisponível', dica: 'Este agente não está no registro; recarregue a página.' } }, agora);
    }
    if (atualId && agentes && Object.prototype.hasOwnProperty.call(agentes, atualId)) {
      const e = agentes[atualId], u = e && e.uso;
      if (u && u.medido_em && isFinite(new Date(u.medido_em).getTime())) {
        const m = tempoMedidoUso(u.medido_em, agora);
        // O provedor é o da medição: o cadastro pode estar velho se o agente trocou de motor. ChatGPT aparece sempre.
        const sufixo = (variosProvedores || u.provedor === 'codex') && rotulo[u.provedor] ? ' ' + rotulo[u.provedor] : '';
        const nome = (nomesPorSlug && nomesPorSlug[atualId]) || atualId;
        return cartaoUso({
          titulo: 'Uso da assinatura' + sufixo, uso: u,
          dica: 'Medido pelo agente: ' + nome,
          rodape: { texto: m ? m.texto : 'medido', classe: m && m.velho ? 'velho' : '' },
        }, agora);
      }
      if (e && e.erro) {
        return cartaoUso({ titulo: 'Uso da assinatura', uso: null,
          rodape: { texto: 'não consegui ler o uso', classe: 'erro', dica: e.erro } }, agora);
      }
      return semMedicao(e ? e.motivo : '');
    }
    return cartaoUso({ titulo: 'Uso da assinatura', uso: null,
      rodape: { texto: 'escolha um agente', dica: 'O uso mostrado é o da assinatura do agente selecionado.' } }, agora);
  }

  /* Falha ao ler o uso: cartão vazio com o motivo curto no rodapé e a causa inteira no title. */
  function usoErroHtml(curto, causa) {
    return cartaoUso({ titulo: 'Uso da assinatura', uso: null, rodape: { texto: curto, classe: 'erro', dica: causa } });
  }

  /* Barra fixa: visível se não está recolhida. Gaveta: visível só com a classe `abre`. */
  function menuVisivel(fixo, recolhido, gavetaAberta) { return fixo ? !recolhido : gavetaAberta; }

  /* Devolve a função a chamar a cada mudança: ela chama `fn` só quando o menu passa de escondido a visível. */
  function aoReaparecer(visivel, fn) {
    let estava = visivel();
    return () => {
      const agora = visivel();
      if (agora && !estava) fn();
      estava = agora;
    };
  }

  const USO_CARREGANDO = cartaoUso({ titulo: 'Uso da assinatura', uso: null, rodape: { texto: 'conferindo...', classe: '' } });

  function linksPainel(a) {
    if (!a || !a.tem_painel) return [];
    const base = a.painel_url || ('/p/' + encodeURIComponent(a.id) + '/');
    return ABAS_PAINEL.map(([chave, ico, nome]) => ({ nome, ico, href: base + '#aba=' + chave }));
  }

  /* env = { standalone, ios, promptGuardado }. Devolve { tipo, texto }:
     'instalado' (esconde o item), 'prompt' (chama o prompt do navegador), 'ios' ou 'sem' (só explica). */
  function instrucaoInstalar(env) {
    if (env.standalone) return { tipo: 'instalado', texto: '' };
    if (env.promptGuardado) return { tipo: 'prompt', texto: '' };
    if (env.ios) {
      return { tipo: 'ios', texto: 'Toque em Compartilhar (o quadrado com a seta para cima) e depois em Adicionar à Tela de Início.' };
    }
    return { tipo: 'sem', texto: 'Este navegador não oferece a instalação por aqui. No Chrome ou no Edge, abra o menu do navegador e procure Instalar app. No Firefox para computador, o recurso não existe.' };
  }

  if (!raiz.document) return { GRUPOS_MENU, GRUPO_CONEXOES, montaItens, organizaMenu, menuHtml, grupoHtml, grupoDaChave, corUso, quandoZeraUso, tempoMedidoUso, horaUso, janelaUso, usoHtml, usoErroHtml, aoReaparecer, menuVisivel, ABAS_PAINEL, LINK_LEMBRETES, LINK_AVISOS, LINK_SUPORTE, LINK_MANUAL, LINK_SEGURANCA, LINK_CONECTAR, LINK_FACEID, LINK_COLABORADOR, LINK_ANONIMIZAR, LINK_LOGS, mostraLogs, linkSessoes, linkTela, itemAgente, bolinhaMenu, seloDe, totalNaoLidas, totalPrecisam, horaCurta, linksPainel, linksExtras, comAgente, chaveDoHref, passosMenu, instrucaoInstalar };

  /* ── Parte com DOM ─────────────────────────────────────────────────────── */
  const $ = id => document.getElementById(id);
  let promptGuardado = null;
  // O Chrome dispara isto uma vez, cedo; sem guardar aqui o toque no item não teria o que chamar.
  window.addEventListener('beforeinstallprompt', ev => {
    ev.preventDefault();
    promptGuardado = ev;
    pintaInstalar();
  });
  window.addEventListener('appinstalled', () => { promptGuardado = null; pintaInstalar(); });

  const ehStandalone = () => navigator.standalone === true ||
    (window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  const ehIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent || '') ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  function pintaInstalar() {
    const sec = $('mlConfig');
    if (!sec) return;
    const r = instrucaoInstalar({ standalone: ehStandalone(), ios: ehIos(), promptGuardado: !!promptGuardado });
    // só o item de instalar some no app instalado: a seção continua, por causa do seletor de tema
    $('mlInstalar').hidden = r.tipo === 'instalado';
    if (r.tipo === 'instalado') mostraCaixa('');
    $('mlInstalarSub').textContent = r.tipo === 'prompt' ? 'atalho na tela, abre sem barra do navegador'
      : 'como colocar na tela inicial';
  }

  /* Interruptor "Bolinhas de tarefas finalizadas": a escolha é de cada pessoa e fica no servidor
     (GET e POST /api/v1/preferencias/bolinhas). A conversa escuta o evento dgclaw:bolinhas. */
  const PREF_BOLINHAS = '/api/v1/preferencias/bolinhas';
  function pintaBolinhas(ligada) {
    const b = $('mlBolinhas');
    if (!b) return;
    b.setAttribute('aria-checked', String(ligada));
    $('mlBolinhasSub').textContent = ligada ? 'ligadas' : 'desligadas';
  }
  function erroBolinhas(texto) {
    const c = $('mlBolinhasErro');
    if (!c) return;
    c.textContent = texto || '';
    c.hidden = !texto;
  }
  async function pedePrefBolinhas(opcoesFetch) {
    const r = await fetch(PREF_BOLINHAS, Object.assign({ cache: 'no-store', credentials: 'same-origin' }, opcoesFetch));
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || d.ok === false || !d.preferencias) throw new Error((d && d.erro) || ('a API respondeu ' + r.status));
    return d.preferencias;
  }
  async function carregaBolinhas() {
    const botao = $('mlBolinhas');
    if (!botao) return;
    botao.disabled = true;
    try {
      const p = await pedePrefBolinhas();
      pintaBolinhas(p.bolinhas_tarefas !== false);
      erroBolinhas('');
      window.dispatchEvent(new CustomEvent('dgclaw:bolinhas', { detail: p }));
    } catch (e) {
      console.warn('menu-lado: não consegui ler as preferências das bolinhas:', e.message);
      erroBolinhas('Não consegui ler a sua escolha sobre as bolinhas (' + e.message + '). Elas ficam ligadas até isso voltar.');
    } finally { botao.disabled = false; }
  }
  async function aoAlternarBolinhas() {
    const b = $('mlBolinhas');
    if (!b || b.disabled) return;
    const antes = b.getAttribute('aria-checked') !== 'false';
    pintaBolinhas(!antes);
    b.disabled = true;
    try {
      const p = await pedePrefBolinhas({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bolinhas_tarefas: !antes }) });
      pintaBolinhas(p.bolinhas_tarefas !== false);
      erroBolinhas('');
      window.dispatchEvent(new CustomEvent('dgclaw:bolinhas', { detail: p }));
    } catch (e) {
      pintaBolinhas(antes);
      erroBolinhas('Não consegui guardar a sua escolha (' + e.message + '). O interruptor voltou ao que era.');
    } finally { b.disabled = false; }
  }

  function mostraCaixa(texto) {
    const c = $('mlInstalarAjuda');
    c.textContent = texto;
    c.hidden = !texto;
  }

  async function aoInstalar() {
    const r = instrucaoInstalar({ standalone: ehStandalone(), ios: ehIos(), promptGuardado: !!promptGuardado });
    if (r.tipo !== 'prompt') { mostraCaixa($('mlInstalarAjuda').hidden ? r.texto : ''); return; }
    const p = promptGuardado;
    promptGuardado = null;
    try {
      await p.prompt();
      const esc_ = await p.userChoice;
      mostraCaixa(esc_ && esc_.outcome === 'accepted' ? '' : 'Tudo bem. Se mudar de ideia, o item continua aqui no menu.');
    } catch (e) {
      console.warn('menu-lado: o navegador recusou abrir a instalação:', e.message);
      mostraCaixa('O navegador não abriu a instalação (' + e.message + '). Tente pelo menu do navegador, em Instalar app.');
    }
    pintaInstalar();
  }

  function pintaLista(ag, lista, erro) {
    if (!$('mlTroca')) return;   // colaborador: sem seletor de agentes
    const caixa = $('mlLista'), troca = $('mlTroca');
    if (erro) {
      troca.hidden = false;
      caixa.innerHTML = `<div class="ml-vazio" role="alert">Não consegui listar os agentes: ${esc(erro)}. ` +
        '<button type="button" id="mlRecarrega">Recarregar a lista</button></div>';
      $('mlRecarrega').onclick = recarrega.bind(null, ag);
      return;
    }
    // sem outro agente para onde ir, o seletor só atrapalha
    troca.hidden = lista.length < 2;
    const ordem = lista.filter(a => a.tipo === 'admin').concat(lista.filter(a => a.tipo !== 'admin'));
    ultimaLista = { ag, lista };
    caixa.innerHTML = ordem.map(a => {
      const c = contagens[a.id];
      const base = c ? Object.assign({}, a, { nao_lidas: c.nao_lidas, mais: c.mais, estado: c.estado, resumo: c.resumo, marcada_nao_lida: c.marcada_nao_lida }) : a;
      return itemAgente(Object.assign(base, { acoes_abertas: acoesAbertaDe === a.id }), ag.id);
    }).join('');
    pintaTotalTroca(totalNaoLidas(lista, contagens, ag.id), totalPrecisam(lista, contagens, ag.id));
  }

  /* A lista vem recolhida: sem o total no botão, a bolinha de cada agente só aparece depois do toque. */
  function pintaTotalTroca(total, precisam) {
    const btn = $('mlTrocaBtn');
    if (!btn) return;
    let aten = $('mlTrocaAten');
    if (!aten) {
      aten = document.createElement('span');
      aten.id = 'mlTrocaAten'; aten.className = 'ml-aten'; aten.setAttribute('role', 'img'); aten.textContent = '!';
      btn.insertBefore(aten, btn.querySelector('.ml-seta'));
    }
    aten.style.display = precisam > 0 ? '' : 'none';
    aten.setAttribute('aria-label', precisam + (precisam === 1 ? ' agente precisa de você' : ' agentes precisam de você'));
    let marca = $('mlTrocaNl');
    if (!marca) {
      marca = document.createElement('span');
      marca.id = 'mlTrocaNl'; marca.className = 'ml-nl'; marca.setAttribute('role', 'img');
      btn.insertBefore(marca, btn.querySelector('.ml-seta'));
    }
    marca.style.display = total > 0 ? '' : 'none';
    marca.textContent = total > 99 ? '99+' : String(total);
    marca.setAttribute('aria-label', total + (total === 1 ? ' mensagem não lida' : ' mensagens não lidas') + ' em outros agentes');
  }

  /* Contagens de não lidas por agente (slug -> objeto do servidor). Guardadas aqui para a lista de 30 s
     também pintar a bolinha, e repintada quando a tela entrega uma contagem nova. */
  let contagens = {}, ultimaLista = null, acoesAbertaDe = null;
  function defineNaoLidas(mapa) {
    contagens = mapa && typeof mapa === 'object' ? mapa : {};
    if (ultimaLista) pintaLista(ultimaLista.ag, ultimaLista.lista, null);
  }

  /* silencioso: nas buscas automáticas uma falha de rede passageira não troca a lista por um erro. */
  async function recarrega(ag, silencioso) {
    try {
      const r = await fetch('/api/v1/agents', { cache: 'no-store' });
      const d = await r.json().catch(() => null);
      if (!r.ok || !d || d.ok === false) throw new Error((d && d.erro) || ('a API respondeu ' + r.status));
      pintaLista(ag, Array.isArray(d.agentes) ? d.agentes : [], null);
    } catch (e) {
      if (silencioso) console.warn('menu-lado: não consegui atualizar a lista de agentes (mantive a anterior):', e.message);
      else pintaLista(ag, [], e.message);
    }
  }


  /* ── Uso da assinatura: o bloco fica sempre à mostra; busca ao montar, ao abrir o menu e a cada 60 s enquanto o menu está na tela ── */
  let timerUso = null, buscandoUso = false;

  /* "Está na tela", pelo estado e nunca pela posição (a gaveta leva 220 ms para sair da tela depois de fechada). */
  function menuNaTela() {
    const menu = $('menu');
    if (!menu) return false;
    return menuVisivel(menuFixo(), document.body.classList.contains('menu-recolhido'), menu.classList.contains('abre'));
  }

  async function carregaUso() {
    const caixa = $('mlUso');
    if (!caixa || buscandoUso) return;
    if (!(agenteAtual && agenteAtual.id)) { caixa.innerHTML = usoHtml({}, {}, Date.now(), null); return; }
    buscandoUso = true;
    const ctl = new AbortController();
    const prazo = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch('/api/v1/uso?agente=' + encodeURIComponent(agenteAtual.id), { cache: 'no-store', credentials: 'same-origin', signal: ctl.signal });
      const d = await r.json().catch(() => null);
      if (!r.ok || !d || d.ok === false) {
        const e = new Error((d && d.erro) || ('a API respondeu ' + r.status));
        e.curto = 'não consegui ler o uso (resposta ' + r.status + ')';
        throw e;
      }
      const nomes = {}, provedores = new Set();
      (ultimaLista ? ultimaLista.lista : []).forEach(a => { nomes[a.id] = a.nome || a.id; provedores.add(a.provedor || 'claude'); });
      const slugAtual = agenteAtual && agenteAtual.id;
      const ea = slugAtual && d.agentes ? d.agentes[slugAtual] : null;
      if (ea && ea.erro) console.warn('menu-lado: não consegui ler o uso da assinatura do agente selecionado (HTTP ' + r.status + ')');
      // Guarda como redesenhar a mesma medição: ao reabrir o menu, a idade ("medido há...") é recalculada na hora.
      caixa._redesenha = () => { caixa.innerHTML = usoHtml(d.agentes || {}, nomes, Date.now(), slugAtual, provedores.size > 1); };
      caixa._redesenha();
    } catch (e) {
      console.warn('menu-lado: falha ao buscar o uso da assinatura' + (e && e.name ? ' (' + e.name + ')' : ''));
      caixa._redesenha = null;
      caixa.innerHTML = usoErroHtml(e.curto || 'sem conexão com o servidor', e.message);
    } finally { clearTimeout(prazo); buscandoUso = false; }
  }

  /* Só busca com a aba visível e o menu na tela. */
  function atualizaUso() {
    if (document.visibilityState === 'visible' && menuNaTela()) carregaUso();
  }

  function ligaUso() {
    const caixa = $('mlUso');
    if (!caixa || caixa._ligado) return;
    caixa._ligado = true;
    caixa.innerHTML = USO_CARREGANDO;
    carregaUso();
    timerUso = setInterval(atualizaUso, 60000);
    document.addEventListener('visibilitychange', atualizaUso);
    const menu = $('menu');
    if (menu && typeof MutationObserver === 'function') {
      // A gaveta abre por uma classe do #menu; a barra fixa volta por uma classe do body (menu-recolhido, mesa-lado-aberta).
      const obs = new MutationObserver(aoReaparecer(menuNaTela, () => { if (caixa._redesenha) caixa._redesenha(); atualizaUso(); }));
      const soClasse = { attributes: true, attributeFilter: ['class'] };
      obs.observe(menu, soClasse);
      obs.observe(document.body, soClasse);
    }
  }

  let agenteAtual = null;

  /* ── Sessões: o item do menu e o botão monitor do cabeçalho ──────────────────────
     Perguntamos UMA vez por agente se a aba está ligada (GET <painel>/api/sessoes-config), sem travar a tela.
     Só ligado:false esconde o item e o botão. Erro de rede ou resposta estranha NÃO esconde: o item fica e o
     motivo vai para o console, porque sumir com a porta por causa de um tropeço seria pior que mostrá-la. */
  const consultaSessoes = new Map();   // id do agente -> Promise<{ ligado: boolean|null }>
  function configSessoes(l, id) {
    if (!consultaSessoes.has(id)) {
      consultaSessoes.set(id, fetch(l.config, { cache: 'no-store', credentials: 'same-origin' })
        .then(async r => {
          const d = await r.json().catch(() => null);
          if (!r.ok || !d) throw new Error('o painel respondeu ' + r.status + ' a ' + l.config);
          return { ligado: d.ligado === false ? false : true };
        })
        .catch(e => {
          console.warn('menu-lado: não consegui saber se a aba Sessões está ligada (' + e.message + '). Deixei o item no menu.');
          return { ligado: null };
        }));
    }
    return consultaSessoes.get(id);
  }

  /* Bolinha de pedidos: quantas sessões esperam uma decisão do dono. Sem contagem na resposta, sem bolinha. */
  async function contaPedidos(l) {
    const r = await fetch(l.pedidos, { cache: 'no-store', credentials: 'same-origin' });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || !d.contagem) throw new Error('o painel respondeu ' + r.status + ' a ' + l.pedidos);
    return Number(d.contagem.esperando_voce) || 0;
  }

  function ligaSessoes(ag) {
    const l = linkSessoes(ag);
    if (!l) return;
    const itens = [$('mlSessoes'), $('btnSessoes')].filter(Boolean);
    const btn = $('btnSessoes');
    if (btn) { btn.href = l.href; btn.hidden = true; }
    const pinta = n => itens.forEach(el => {
      let b = el.querySelector('.sx-bol');
      if (n > 0 && !b) { b = document.createElement('i'); b.className = 'sx-bol'; b.setAttribute('aria-hidden', 'true'); el.appendChild(b); }
      if (b) b.hidden = !(n > 0);
      if (el.id === 'mlSessoes') seloDoGrupo(el, n, n + (n === 1 ? ' pedido esperando você nas Sessões' : ' pedidos esperando você nas Sessões'));
      el.title = n > 0 ? 'Sessões (' + n + (n === 1 ? ' pedido esperando você)' : ' pedidos esperando você)') : 'Sessões de trabalho deste agente';
    });
    let avisouPedidos = false;
    const atualiza = () => {
      if (document.visibilityState !== 'visible') return;
      contaPedidos(l).then(pinta, e => {
        if (!avisouPedidos) { avisouPedidos = true; console.warn('menu-lado: sem a contagem de pedidos das Sessões (' + e.message + '); a bolinha fica apagada.'); }
      });
    };
    configSessoes(l, ag.id).then(c => {
      if (c.ligado === false) {
        const item = $('mlSessoes');
        if (item) item.parentElement.remove();
        if (btn) btn.remove();
        marca(chaveAtiva);
        return;
      }
      if (btn) btn.hidden = false;
      atualiza();
      document.addEventListener('visibilitychange', atualiza);
      setInterval(atualiza, 45000);
    });
  }

  /* Marca o item da página aberta (.ativo e aria-current). chave: 'conversa', 'mesa', 'lembretes' ou a de uma aba do painel.
     Chave sem item no menu (ex.: 'avisos') não marca nenhum. */
  let chaveAtiva = '';
  function marca(chave) {
    chaveAtiva = chave;
    document.querySelectorAll('#mlTabs .ml-tab').forEach(el => {
      const ativo = !!chave && chaveDoHref(el.getAttribute('href') || (el.id === 'gmIrConversa' ? '/a/x' : '')) === chave;
      el.classList.toggle('ativo', ativo);
      if (ativo) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current');
    });
    const g = grupoDaChave(chave);
    if (g) { const el = document.querySelector('#mlPainel [data-grupo="' + g + '"]'); if (el && !el.hidden) alternaGrupo(el, true, false); }
  }

  /* Troca os itens extras do painel (Posts, Seguidores, Reuniões...): chamado de novo quando o que está ligado muda.
     Eles vão para o grupo Conexões, ao lado do Navegador; o grupo só aparece com pelo menos um item. */
  function extras(lista) {
    const painel = $('mlPainel');
    if (!painel || !agenteAtual) return;
    painel.querySelectorAll('[data-extra]').forEach(el => el.remove());
    const grupo = painel.querySelector('[data-grupo="conexoes"]');
    if (!grupo) return;
    const links = linksExtras(agenteAtual, lista).map(l => ({ chave: 'extra-' + chaveDoHref(l.href), nome: l.nome, ico: l.ico, href: l.href, extra: true }));
    grupo.querySelector('[data-itens]').insertAdjacentHTML('beforeend', links.map(l => itemMenuHtml(l)).join(''));
    grupo.hidden = !grupo.querySelector('[data-itens]').children.length;
    marca(chaveAtiva);
  }

  /* ── Acordeões ─────────────────────────────────────────────────────────────────────────────────────────
     O que a pessoa deixou aberto fica neste aparelho (localStorage). Sem armazenamento (navegação privada, bloqueio), o menu
     funciona igual e só não lembra. O grupo da página em que a pessoa está abre sozinho, sem gravar nada. */
  function abertosGuardados() {
    try {
      const v = JSON.parse(localStorage.getItem(CHAVE_ABERTOS) || '{}');
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch (e) {
      console.warn('menu-lado: não consegui ler quais grupos do menu estavam abertos (' + e.message + '); eles começam fechados.');
      return {};
    }
  }
  function guardaAberto(id, sim) {
    try {
      const v = abertosGuardados();
      v[id] = sim;
      localStorage.setItem(CHAVE_ABERTOS, JSON.stringify(v));
    } catch (e) {
      console.warn('menu-lado: não consegui guardar o grupo "' + id + '" do menu como ' + (sim ? 'aberto' : 'fechado') + ' (' + e.message + '); ele vale só até recarregar a página.');
    }
  }
  function alternaGrupo(el, sim, guardar) {
    el.classList.toggle('aberto', sim);
    const b = el.querySelector('.ml-grupo-cab');
    if (b) b.setAttribute('aria-expanded', String(sim));
    if (guardar) guardaAberto(el.dataset.grupo, sim);
  }
  function ligaGrupos(painel) {
    painel.addEventListener('click', ev => {
      const b = ev.target.closest('.ml-grupo-cab');
      if (!b) return;
      const g = b.closest('.ml-grupo');
      alternaGrupo(g, !g.classList.contains('aberto'), true);
    });
  }
  /* Abre um grupo sem gravar (a visita guiada usa, para apontar um item que está dentro dele). */
  function abreGrupo(id) {
    const g = document.querySelector('#mlPainel [data-grupo="' + String(id).replace(/[^a-z0-9-]/g, '') + '"]');
    if (g && !g.hidden) alternaGrupo(g, true, false);
  }
  /* Selo de atenção no cabeçalho do grupo (visível com o grupo fechado). n = 0 tira o selo. */
  function seloDoGrupo(el, n, rotulo) {
    const g = el && el.closest && el.closest('.ml-grupo');
    const alvo = g && g.querySelector('[data-selos]');
    if (!alvo) return;
    alvo.innerHTML = n > 0 ? `<span class="ml-nl" role="img" aria-label="${esc(rotulo)}">${n > 99 ? '99+' : n}</span>` : '';
  }

  /* O ⋯ de cada item e o toque longo abrem "Marcar como não lida". A lista é repintada a cada contagem nova,
     então qual item está com as ações abertas fica guardado (acoesAbertaDe) e a repintura o mantém aberto. */
  function ligaAcoes(opcoes, troca) {
    const caixa = $('mlLista');
    const repinta = () => { if (ultimaLista) pintaLista(ultimaLista.ag, ultimaLista.lista, null); };
    caixa.addEventListener('click', async ev => {
      const mais = ev.target.closest('[data-mais]');
      if (mais) { acoesAbertaDe = acoesAbertaDe === mais.dataset.mais ? null : mais.dataset.mais; repinta(); return; }
      const acao = ev.target.closest('[data-nao-lida]');
      if (!acao) return;
      const slug = acao.dataset.naoLida, ligar = acao.dataset.ligar === '1';
      acao.disabled = true;
      try {
        if (typeof opcoes.marcarNaoLida !== 'function') throw new Error('esta tela não sabe marcar como não lida');
        await opcoes.marcarNaoLida(slug, ligar);
        acoesAbertaDe = null;
      } catch (e) {
        console.warn('menu-lado: não consegui ' + (ligar ? 'marcar' : 'desmarcar') + ' ' + slug + ' como não lida:', e.message);
        acao.disabled = false;
        acao.textContent = 'Não consegui: ' + e.message;
        return;
      }
      repinta();
    });
    /* Toque longo (~0,5 s) no item: abre as ações em vez de navegar. O clique que vem logo depois do
       soltar é engolido uma vez, senão a pessoa seria levada para a conversa. */
    let timer = null, longo = false;
    const cancela = () => { clearTimeout(timer); timer = null; };
    caixa.addEventListener('pointerdown', ev => {
      const item = ev.target.closest('a.ml-ag'); if (!item || item.classList.contains('atual')) return;
      longo = false; cancela();
      timer = setTimeout(() => {
        longo = true;
        const m = item.parentElement && item.parentElement.querySelector('[data-mais]');
        if (m) { acoesAbertaDe = m.dataset.mais; repinta(); }
      }, 500);
    });
    for (const nome of ['pointerup', 'pointerleave', 'pointercancel', 'scroll']) caixa.addEventListener(nome, cancela, true);
    caixa.addEventListener('click', ev => { if (longo && ev.target.closest('a.ml-ag')) { ev.preventDefault(); ev.stopPropagation(); } longo = false; }, true);
    caixa.addEventListener('contextmenu', ev => { if (ev.target.closest('a.ml-ag')) ev.preventDefault(); });
  }

  /* opcoes: { agente, agentes (a lista já carregada), fecha() (fecha a gaveta), ativo (chave da página aberta; padrão 'conversa'), extras (itens extras do painel), erroLista (texto: a lista de agentes falhou) } */
  function inicia(opcoes) {
    restauraRecolhido();
    const ag = opcoes.agente;
    const colab = ehColaborador();
    $('mlMoldura').innerHTML = `<span class="ml-foto" style="background:${esc(ag.cor || '#2f9e5e')}">${fotoDe(ag)}</span>`;
    $('mlNome').textContent = ag.nome;
    $('mlSub').textContent = ag.tipo === 'admin' ? 'administrador do servidor'
      : (ag.subtitulo || [ag.provedor, ag.modelo].filter(Boolean).join(' · '));
    document.documentElement.classList.add('ml-ativo');

    // Colaborador: a troca de agente nem existe na página (casca.js não injeta o bloco), então não há o que ligar.
    if (!colab) {
      const troca = $('mlTroca'), btn = $('mlTrocaBtn');
      const abre = sim => { troca.classList.toggle('aberto', sim); btn.setAttribute('aria-expanded', String(sim)); };
      btn.onclick = () => abre(!troca.classList.contains('aberto'));
      document.addEventListener('keydown', ev => {
        if (ev.key === 'Escape' && troca.classList.contains('aberto')) { abre(false); ev.stopPropagation(); }
      }, true);
      ligaAcoes(opcoes, troca);
      if (opcoes.erroLista) { pintaLista(ag, [], opcoes.erroLista); abre(true); }   // a lista não veio: o erro aparece já aberto
      else if (Array.isArray(opcoes.agentes)) pintaLista(ag, opcoes.agentes, null);
      else recarrega(ag);
      /* Agente criado ou apagado em outra aba aparece sem recarregar a página: a cada 30 s e quando a aba volta a ficar visível. */
      const atualiza = () => { if (document.visibilityState === 'visible') recarrega(ag, true); };
      document.addEventListener('visibilitychange', atualiza);
      setInterval(atualiza, 30000);
    }

    // Os itens do menu, repartidos em grupos (montaItens/organizaMenu). O cofre do agente é do dono: o colaborador não vê a entrada.
    const painel = $('mlPainel');
    const itens = montaItens(ag, colab);
    painel.innerHTML = menuHtml(organizaMenu(itens), abertosGuardados());
    painel.hidden = !painel.children.length;
    ligaGrupos(painel);
    // A Mesa já está no HTML com href="/mesa": passa a levar o agente junto (e some para o colaborador).
    const mesa = document.querySelector('#mlTabs a[href="/mesa"]');
    if (mesa) {
      if (colab) mesa.parentElement.remove();
      else mesa.setAttribute('href', comAgente('/mesa', ag.id));
    }
    ligaSessoes(ag);
    agenteAtual = ag;
    if (Array.isArray(opcoes.extras)) extras(opcoes.extras);
    if (colab) mostraQuem();

    /* Fora da Conversa, o item Conversa vira link para ela; na Conversa, só fecha a gaveta. */
    const irConversa = $('gmIrConversa');
    if (opcoes.ativo && opcoes.ativo !== 'conversa') {
      const a = document.createElement('a');
      a.className = 'ml-tab'; a.id = 'gmIrConversa';
      a.href = ag.id ? '/a/' + encodeURIComponent(ag.id) : '/';
      a.innerHTML = '<span class="ml-ico" aria-hidden="true">'+icoHtml('i-message')+'</span>Conversa';
      irConversa.replaceWith(a);
    } else {
      irConversa.onclick = () => opcoes.fecha();
    }
    marca(opcoes.ativo || 'conversa');
    $('mlInstalar').onclick = aoInstalar;
    // Menu guardado de uma versão anterior não tem o interruptor: a conversa abre do mesmo jeito.
    if ($('mlBolinhas')) $('mlBolinhas').onclick = aoAlternarBolinhas;
    carregaBolinhas();
    // escolher uma página fecha a gaveta (a navegação em seguida troca a tela)
    $('mlTabs').addEventListener('click', ev => { if (ev.target.closest('a')) opcoes.fecha(); });
    if (colab) { const uso = $('mlUso'); if (uso) uso.remove(); } else ligaUso();
    pintaInstalar();
  }

  /* Colaborador: mostra quem está logado, debaixo do nome do agente. O nome vem de GET /api/v1/eu (rota que ele tem). */
  function mostraQuem() {
    const marca = document.querySelector('.ml-marca');
    if (!marca || $('mlQuem')) return;
    const p = document.createElement('div');
    p.className = 'ml-sub'; p.id = 'mlQuem';
    marca.insertBefore(p, $('mlSub').nextSibling);
    fetch('/api/v1/eu', { cache: 'no-store', credentials: 'same-origin' })
      .then(async r => { const d = await r.json().catch(() => null); if (!r.ok || !d) throw new Error('a API respondeu ' + r.status); return d; })
      .then(d => { p.textContent = 'Você: ' + (d.nome ? d.nome + ' (' + d.usuario + ')' : d.usuario); })
      .catch(e => { console.warn('menu-lado: não consegui saber quem está logado (' + e.message + '); o menu segue sem o nome.'); });
  }

  /* Menu fixo ao lado ou gaveta? Decidido por largura e altura (as mesmas faixas do menu-lado.css), nunca por aparelho.
     Fixo: 900px ou mais de largura com 480px ou mais de altura, ou 1100px ou mais; entre 720 e 899px também,
     menos quando a Mesa está aberta ao lado (aí o menu volta a ser gaveta, para a conversa não ficar espremida). */
  const CHAVE_RECOLHIDO = 'dgclaw.menuRecolhido';
  const menuFixo = () => {
    if (!raiz.matchMedia) return false;
    if (!raiz.matchMedia('(min-width:1100px), (min-width:720px) and (min-height:480px)').matches) return false;
    const corpo = raiz.document && raiz.document.body;
    const mesaAoLado = !!corpo && corpo.classList.contains('mesa-lado-aberta');
    return !(mesaAoLado && raiz.matchMedia('(max-width:899.98px)').matches);
  };
  const lePref = () => { try { return raiz.localStorage.getItem(CHAVE_RECOLHIDO) === '1'; } catch (e) { console.warn('não consegui ler se o menu estava recolhido (sigo com o menu à mostra):', e.message); return false; } };
  const guardaPref = v => { try { raiz.localStorage.setItem(CHAVE_RECOLHIDO, v ? '1' : '0'); } catch (e) { console.warn('não consegui guardar se o menu está recolhido (vale só nesta aba):', e.message); } };
  /* Põe a classe no corpo conforme o que ficou guardado. A classe só tem efeito nas telas largas (o CSS decide). */
  const restauraRecolhido = () => { if (raiz.document && raiz.document.body) raiz.document.body.classList.toggle('menu-recolhido', lePref()); };
  /* O botão do menu, no modo fixo, recolhe ou traz de volta a barra. Devolve true se tratou o toque. */
  const alternaMenuFixo = () => {
    if (!menuFixo()) return false;
    const corpo = raiz.document.body;
    const recolhe = !corpo.classList.contains('menu-recolhido');
    corpo.classList.toggle('menu-recolhido', recolhe);
    guardaPref(recolhe);
    return true;
  };
  /* A visita guiada precisa do menu à vista: desfaz o recolhido sem guardar e devolve a função que volta ao que estava. */
  const mostraMenuParaTour = () => {
    const corpo = raiz.document && raiz.document.body;
    if (!corpo || !corpo.classList.contains('menu-recolhido')) return () => {};
    corpo.classList.remove('menu-recolhido');
    return () => corpo.classList.toggle('menu-recolhido', lePref());
  };

  return { menuFixo, alternaMenuFixo, restauraRecolhido, mostraMenuParaTour, GRUPOS_MENU, GRUPO_CONEXOES, montaItens, organizaMenu, menuHtml, grupoHtml, grupoDaChave, abreGrupo, corUso, quandoZeraUso, tempoMedidoUso, horaUso, janelaUso, usoHtml, usoErroHtml, aoReaparecer, menuVisivel, ABAS_PAINEL, LINK_LEMBRETES, LINK_AVISOS, LINK_SUPORTE, LINK_MANUAL, LINK_SEGURANCA, LINK_CONECTAR, LINK_FACEID, LINK_COLABORADOR, LINK_ANONIMIZAR, LINK_LOGS, mostraLogs, linkSessoes, linkTela, itemAgente, linksPainel, linksExtras, comAgente, chaveDoHref, passosMenu, instrucaoInstalar, inicia, marca, extras, defineNaoLidas, totalNaoLidas, totalPrecisam, seloDe };
});

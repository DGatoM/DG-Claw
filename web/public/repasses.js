'use strict';
/* repasses.js: a aba "Entre agentes" da Mesa (/mesa#repasses). Contrato em docs/PEDIDOS-ENTRE-AGENTES.md.

   Parte pura (sem DOM, com teste em web/test/repasses-tela.test.js): rótulos, ordem, frases, quais
   botões aparecem e passos do tutorial. Parte com DOM: registro da aba em DGMesaAbas.

   Todo texto que vem da API (título, mensagem, motivo, link, nome de agente) entra por textContent.
   O dono libera exatamente a mensagem que está na tela: o número dela vai no botão que ele toca, e o
   cartão com confirmação ou campo de texto aberto é desenhado a partir de uma foto tirada na hora. */
(function (raiz, fabrica) {
  const m = fabrica(raiz);
  if (typeof module === 'object' && module.exports) module.exports = m;
  else {
    raiz.DGRepasses = m;
    m.registra();
  }
})(this, function (raiz) {
  const INTERVALO_MS = 15000;
  const ESPIA_MS = 60000;
  const API = '/api/v1/repasses';

  /* ───────────── partes puras ───────────── */

  const CATEGORIAS = {
    falta_arquivo: 'falta arquivo', falta_acesso: 'falta acesso', falta_informacao: 'falta informação',
    decisao_do_dono: 'decisão sua', erro_tecnico: 'erro técnico', depende_de_outro: 'depende de outro',
  };
  const ESTADOS = {
    aguardando_dono: ['esperando você', 'esperando'], enviado: ['enviado', 'outro'], aceito: ['fazendo', 'fazendo'],
    bloqueado: ['bloqueado', 'travada'], devolvido: ['devolvido', 'entregue'], concluido: ['concluído', 'concluida'],
    recusado: ['recusado', 'cancelada'], cancelado: ['cancelado', 'cancelada'], interrompido: ['interrompido', 'cancelada'],
    expirado: ['expirado', 'outro'],
  };
  const ENCERRADOS = ['concluido', 'recusado', 'cancelado', 'interrompido', 'expirado'];
  const TIPOS = {
    pedido: 'pedido', bloqueio: 'bloqueio', resposta: 'resposta', resultado: 'resultado', reabertura: 'reabertura',
    recusa: 'recusa', cancelamento: 'cancelamento', interrupcao: 'interrupção', sistema: 'sistema',
  };

  const categoria = c => (c ? CATEGORIAS[c] || String(c) : '');

  function rotuloEstado(r) {
    const par = r && ESTADOS[r.estado];
    if (!par) return { texto: String((r && r.estado) || 'sem estado'), classe: 'outro' };
    let texto = par[0];
    if (r.estado === 'bloqueado' && r.categoria) texto += ': ' + categoria(r.categoria);
    return { texto, classe: par[1] };
  }

  const encerrado = r => ENCERRADOS.includes(r.estado);

  /* 0 esperando você, 1 bloqueado, 2 parado, 3 em andamento, 4 encerrado. */
  function grupo(r) {
    if (encerrado(r)) return 4;
    if (r.estado === 'aguardando_dono') return 0;
    if (r.estado === 'bloqueado') return 1;
    return r.parado ? 2 : 3;
  }

  /* Ordem estável: dentro de cada grupo vale a ordem do servidor. */
  function ordena(lista) {
    return (lista || []).map((r, i) => [r, i]).sort((a, b) => grupo(a[0]) - grupo(b[0]) || a[1] - b[1]).map(x => x[0]);
  }

  function haTempo(iso, agoraMs) {
    const t = Date.parse(iso);
    if (!isFinite(t)) return 'sem registro de horário';
    const min = Math.max(0, Math.floor(((agoraMs == null ? Date.now() : agoraMs) - t) / 60000));
    if (min < 1) return 'agora mesmo';
    if (min < 60) return 'há ' + min + ' min';
    if (min < 1440) return 'há ' + Math.floor(min / 60) + ' h';
    return 'há ' + Math.floor(min / 1440) + ' d';
  }

  function quando(iso) {
    const d = new Date(iso);
    if (!iso || isNaN(d.getTime())) return 'sem horário';
    const p = n => String(n).padStart(2, '0');
    return p(d.getDate()) + '/' + p(d.getMonth() + 1) + ' ' + p(d.getHours()) + 'h' + p(d.getMinutes());
  }

  /* Só http(s). Qualquer outra coisa aparece como texto, sem virar link. */
  const linkSeguro = u => (typeof u === 'string' && /^https?:\/\/[^\s]+$/i.test(u) ? u : null);

  /* A mensagem que espera o dono, só se der para ler o texto dela. */
  function mensagemPendente(r) {
    if (!r || r.pendente == null) return null;
    const m = (r.mensagens || []).find(x => x.n === r.pendente);
    return m && !m.oculta && typeof m.texto === 'string' ? m : null;
  }

  /* Os botões saem de `acoes`, nunca do estado. */
  function botoes(r) {
    const a = new Set((r && r.acoes) || []);
    const lista = [];
    if (a.has('liberar') && mensagemPendente(r)) {
      lista.push('liberar-este');
      if (r.sempre_permitido === true) lista.push('liberar-sempre');
    }
    for (const x of ['negar', 'responder', 'reabrir', 'concluir', 'interromper']) if (a.has(x)) lista.push(x);
    return lista;
  }

  /* Quem escreveu vem de por_tipo, nunca do nome curto: um agente pode se chamar "dono". */
  const doDono = m => !!m && m.por_tipo === 'dono';
  const podeMostrarAdmin = m => !!m && m.por_tipo === 'agente' && m.admin_ve === false && m.liberada === true;

  /* O que o cartão fechado mostra sem abrir a conversa: o motivo do bloqueio ou o resultado devolvido. */
  function destaque(r) {
    const tipo = r && { bloqueado: 'bloqueio', devolvido: 'resultado' }[r.estado];
    if (!tipo) return null;
    const m = (r.mensagens || []).filter(x => x.tipo === tipo).pop();
    return m && !m.oculta && typeof m.texto === 'string' ? m : null;
  }

  /* Passa de umas 6 linhas? Conta pela largura do celular: na dúvida, aparece o "Ver tudo". */
  const textoLongo = t => String(t).split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 45)), 0) > 6;

  function textoRecado(recado) {
    if (!recado) return '';
    if (recado.situacao === 'falhou') return 'O aviso ao agente falhou' + (recado.erro ? ': ' + recado.erro : '.');
    if (recado.situacao === 'incerta') return 'Não há certeza de que o aviso chegou ao agente. Ele não é repetido, para não duplicar.';
    return '';
  }

  function bolinhaLigada(contagem) {
    return !!contagem && (contagem.aguardando_dono || 0) > 0;
  }

  function fraseErro(dados, status) {
    const campos = dados && dados.erros && typeof dados.erros === 'object' ? dados.erros : {};
    let texto = dados && dados.erro ? String(dados.erro) : '';
    const detalhes = Object.keys(campos).map(k => k + ': ' + campos[k]).join('; ');
    if (!texto) texto = detalhes ? 'Alguns campos precisam de ajuste.' : 'O servidor recusou o pedido (código ' + status + ').';
    return detalhes ? texto + ' (' + detalhes + ')' : texto;
  }

  const PASSOS = {
    pagina: [
      { alvo: '[data-rp-tour="titulo"]', titulo: 'Pedidos entre agentes',
        oque: 'As tarefas que um agente passou a outro: quem pediu, para quem, o que aconteceu e o que foi devolvido.',
        como: 'Cada passo (aceitar, bloquear, devolver) é o próprio agente que registra no servidor. A tela mostra o registro e se atualiza a cada 15 segundos enquanto está visível.',
        porque: 'Você deixa de levar recado de um agente para o outro e ainda vê tudo o que eles combinaram.' },
    ],
    contagem: [
      { alvo: '[data-rp-tour="contagem"]', titulo: 'A contagem do topo',
        oque: 'Quantos pedidos esperam você, quantos estão bloqueados, quantos estão parados e quantos continuam abertos.',
        como: 'O servidor conta os pedidos abertos. Parado é o destinatário que passou tempo demais sem aceitar ou sem terminar. A bolinha na aba acende quando algum pedido espera você.',
        porque: 'Você sabe de relance se precisa agir.' },
      { alvo: '[data-rp-tour="pausa"]', titulo: 'Pausar tudo',
        oque: 'Um freio para todos os pedidos entre agentes.',
        como: 'Com a pausa ligada, agentes e Admin não criam nem respondem pedidos, e os avisos ficam guardados até você tocar em Retomar.',
        porque: 'Se algo estranho acontecer, um toque para tudo sem apagar o histórico.' },
    ],
    lista: [
      { alvo: '[data-rp-tour="cartao"]', titulo: 'O cartão do pedido',
        oque: 'Quem pediu, para quem, o assunto, o estado, há quanto tempo mudou e a conversa completa.',
        como: 'Primeiro vêm os que esperam você, depois os bloqueados, os parados, os em andamento e os encerrados. Os botões são só os que o servidor permite agora.',
        porque: 'Você lê o texto antes de liberar e pode interromper quando quiser.' },
      { alvo: '[data-rp-tour="encerrados"]', titulo: 'Ver encerrados',
        oque: 'Os pedidos concluídos, recusados, cancelados, interrompidos ou expirados.',
        como: 'A lista normal traz só os abertos. Este botão pede ao servidor também os encerrados, até os 100 mais recentes.',
        porque: 'A tela fica curta no dia a dia e o histórico continua à mão.' },
    ],
    liberacoes: [
      { alvo: '[data-rp-tour="liberacoes"]', titulo: 'Liberações',
        oque: 'Os pares de agentes em que um pede ao outro sem passar por você.',
        como: 'Um par entra aqui quando você toca em "Liberar sempre". Vale em um sentido só. Revogar faz o próximo pedido voltar a esperar você, sem encerrar o que já está aberto.',
        porque: 'Você confere e desfaz a confiança que deu.' },
    ],
  };

  const puros = { CATEGORIAS, categoria, rotuloEstado, encerrado, grupo, ordena, haTempo, quando, linkSeguro,
    mensagemPendente, botoes, doDono, podeMostrarAdmin, destaque, textoLongo, textoRecado, bolinhaLigada, fraseErro, PASSOS };
  if (typeof document === 'undefined') return Object.assign({ registra() {}, montar() {} }, puros);

  /* ───────────── navegador ───────────── */

  const vai = url => { if (raiz.DGMesaEmbutida) raiz.DGMesaEmbutida.navega(url); else raiz.location.href = url; };

  let setBolinha = null;
  let timerLista = null;
  let timerEspia = null;
  let raizEl = null;
  const E = {
    repasses: [], contagem: null, pausado: false, etag: null, todos: false, jaCarregou: false,
    conversas: new Set(), ocupados: new Set(), msg: {}, assinatura: '', seq: 0,
    form: null, // { id, tipo, foto, msg, texto }
    lib: { aberto: false, lista: null, erro: '' },
  };

  function no(tag, classe, texto, atrib) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto != null) e.textContent = texto;
    if (atrib) for (const k of Object.keys(atrib)) e.setAttribute(k, atrib[k]);
    return e;
  }

  /* Texto fixo em string; texto vindo da API como { api: valor }, isolado para não inverter a frase. */
  function frase(tag, classe, partes, atrib) {
    const e = no(tag, classe, null, atrib);
    for (const p of partes) {
      e.append(typeof p === 'string' ? document.createTextNode(p) : no('span', 'rp-iso', String(p.api == null ? '' : p.api)));
    }
    return e;
  }

  function botao(rotulo, acao, extra, classe) {
    const atrib = Object.assign({ type: 'button', 'data-rp-acao': acao }, extra || {});
    atrib['data-rp-chave'] = acao + ':' + (atrib['data-id'] || '') + ':' + (atrib['data-n'] || '');
    const cl = 'mz-btn' + (classe ? ' ' + classe : '');
    return Array.isArray(rotulo) ? frase('button', cl, rotulo, atrib) : no('button', cl, rotulo, atrib);
  }

  async function lerJson(r) {
    try { return await r.json(); } catch (e) { console.warn('repasses: resposta sem JSON (código ' + r.status + '):', e.message); return null; }
  }

  const vaiParaLogin = () => { vai('/login?next=' + encodeURIComponent('/mesa')); };

  async function chama(metodo, url, corpo) {
    const h = { Accept: 'application/json' };
    if (corpo != null) h['Content-Type'] = 'application/json';
    let r;
    try {
      r = await fetch(url, { method: metodo, headers: h, credentials: 'same-origin', cache: 'no-store', body: corpo == null ? undefined : JSON.stringify(corpo) });
    } catch (e) {
      console.warn('repasses: ' + metodo + ' ' + url + ' falhou:', e);
      return { ok: false, status: 0, texto: 'Não consegui falar com o servidor (' + e.message + '). Confira se a ação foi gravada antes de repetir.' };
    }
    if (r.status === 401) vaiParaLogin();
    const d = await lerJson(r);
    const ok = r.ok && !(d && d.ok === false);
    return { ok, status: r.status, dados: d, texto: ok ? '' : fraseErro(d, r.status) };
  }

  function setErroCarga(texto) {
    if (!raizEl) return;
    const el = raizEl.querySelector('[data-rp="erro"]');
    el.replaceChildren();
    if (!texto) return;
    const caixa = no('div', 'mz-erro mz-erro-carga', null, { role: 'alert' });
    caixa.append(no('p', 'rp-iso', texto), botao('Tentar de novo', 'recarregar', null, 'pri'));
    el.append(caixa);
  }

  /* O que se vê na tela: se nada disso mudou, não redesenha (e não tira o foco de quem está lendo). */
  const assina = () => JSON.stringify([E.repasses.map(r => [r, haTempo(r.atualizado_em)]), E.contagem, E.pausado, E.todos, E.fora]);

  /* forca = pedido do dono: ignora o ETag e atualiza mesmo com formulário aberto. */
  async function atualiza(forca) {
    if (!forca && (E.form || E.ocupados.size)) return;
    const seq = ++E.seq;
    const h = { Accept: 'application/json' };
    if (E.etag && !forca) h['If-None-Match'] = E.etag;
    let r;
    let d = null;
    try {
      r = await fetch(API + '?estado=' + (E.todos ? 'todos' : 'abertos'), { credentials: 'same-origin', headers: h, cache: 'no-store' });
      if (r.status !== 304 && r.status !== 401) d = await lerJson(r);
    } catch (e) {
      console.warn('repasses: falha de rede ao carregar:', e);
      setErroCarga('Não consegui falar com o servidor (' + e.message + '). Verifique a conexão.');
      return;
    }
    // resposta velha, ou o dono abriu um formulário enquanto ela vinha: descarta
    if (seq !== E.seq || (!forca && (E.form || E.ocupados.size))) return;
    if (r.status === 401) { vaiParaLogin(); return; }
    if (r.status !== 304) {
      if (!r.ok || !d || !Array.isArray(d.repasses)) {
        const texto = fraseErro(d, r.status);
        console.warn('repasses: falha ao carregar:', r.status, texto);
        setErroCarga('Não consegui carregar os pedidos entre agentes: ' + texto);
        return;
      }
      E.repasses = d.repasses; E.contagem = d.contagem || null; E.pausado = !!d.pausado; E.fora = d.encerrados_fora || 0;
      E.etag = r.headers.get('ETag'); E.jaCarregou = true;
    }
    setErroCarga('');
    if (E.form && !E.repasses.some(x => x.id === E.form.id)) E.form = null;
    if (forca || assina() !== E.assinatura) render();
  }

  function acende() {
    const aba = document.getElementById('mzAba-repasses');
    if (setBolinha) setBolinha(!(aba && aba.classList.contains('ativa')) && bolinhaLigada(E.contagem));
  }

  /* ── desenho ── */
  function contador(n, rotulo, classe) {
    const s = no('span', 'mz-cont ' + classe + (n ? ' tem' : ''));
    s.append(no('b', null, String(n || 0)), document.createTextNode(' ' + rotulo));
    return s;
  }

  function renderTopo() {
    const el = raizEl.querySelector('[data-rp="contagem"]');
    el.replaceChildren();
    const c = E.contagem;
    if (!c) el.append(no('span', 'mz-vazio', 'Carregando os pedidos...'));
    else {
      el.append(contador(c.aguardando_dono, 'esperando você', 'esperando'), contador(c.bloqueados, 'bloqueados', 'travada'),
        contador(c.parados, 'parados', 'parada'), contador(c.abertos, 'abertos', 'abertas'));
    }
    const p = raizEl.querySelector('[data-rp-acao="pausa"]');
    p.textContent = E.pausado ? 'Retomar' : 'Pausar tudo';
    p.disabled = !E.jaCarregou || E.ocupados.has('pausa');
    const faixa = raizEl.querySelector('[data-rp="pausa"]');
    faixa.replaceChildren();
    if (E.pausado) faixa.append(no('p', 'rp-faixa', 'Pausa ligada: os agentes não podem criar nem responder pedidos até você retomar.', { role: 'status' }));
    if (E.msg.pausa) faixa.append(no('p', 'mz-erro rp-iso', E.msg.pausa, { role: 'alert' }));
  }

  function linkNo(url) {
    const p = no('p', 'rp-link');
    const u = linkSeguro(url);
    if (u) p.append(no('a', 'rp-iso', u, { href: u, target: '_blank', rel: 'noopener noreferrer' }));
    else p.append(no('span', 'rp-iso', String(url)));
    return p;
  }

  const autor = m => (doDono(m) ? 'Você' : { api: m.por_nome || m.por });

  function destaqueNo(r, m) {
    const caixa = no('div', 'rp-destaque');
    caixa.append(frase('p', 'rp-msg-cab', [m.tipo === 'bloqueio' ? 'Por que parou, segundo ' : 'Resultado devolvido por ', autor(m), ' · ' + quando(m.em)]));
    const longo = textoLongo(m.texto);
    caixa.append(no('p', 'rp-texto' + (longo ? ' rp-recorte' : ''), m.texto));
    if (longo) caixa.append(botao('Ver tudo', 'conversa', { 'data-id': String(r.id), 'data-n': 'tudo' }));
    if (m.link) caixa.append(linkNo(m.link));
    return caixa;
  }

  function mensagemNo(r, m) {
    const li = no('li', 'rp-msg');
    li.append(frase('p', 'rp-msg-cab', [autor(m), ' · ' + quando(m.em) + ' · ',
      { api: (TIPOS[m.tipo] || m.tipo) + (m.categoria ? ' (' + categoria(m.categoria) + ')' : '') }]));
    if (m.oculta) li.append(no('p', 'mz-vazio', 'Texto não disponível.'));
    else {
      if (m.texto) li.append(no('p', 'rp-texto', m.texto));
      if (m.link) li.append(linkNo(m.link));
    }
    if (m.liberada === false) li.append(no('p', 'mz-dica', m.n === r.pendente ? 'Esperando a sua liberação.' : 'Não foi liberada.'));
    if (podeMostrarAdmin(m)) {
      const b = botao('Mostrar ao Admin', 'mostrar-admin', { 'data-id': String(r.id), 'data-n': String(m.n) }, 'rp-discreto');
      b.disabled = E.ocupados.has(r.id);
      li.append(b);
    }
    return li;
  }

  function pendenteNo(r, m) {
    const caixa = no('div', 'rp-pendente');
    caixa.append(no('h4', null, 'Leia antes de liberar'));
    caixa.append(frase('p', 'rp-msg-cab', [autor(m), ' escreveu em ' + quando(m.em)]));
    caixa.append(no('p', 'rp-texto', m.texto));
    if (m.link) caixa.append(linkNo(m.link));
    if (r.para_admin) caixa.append(no('p', 'rp-aviso', 'Atenção: o destinatário é o Admin, que tem acesso ao servidor inteiro.'));
    return caixa;
  }

  const ROTULO_BOTAO = { 'liberar-este': 'Liberar só este', negar: 'Negar', responder: 'Responder', reabrir: 'Reabrir', concluir: 'Concluir', interromper: 'Interromper' };

  function formNo(r) {
    const f = E.form;
    const form = no('form', 'mz-form', null, { 'data-rp-form': f.tipo, 'data-id': String(r.id) });
    let ok;
    if (f.tipo === 'liberar-sempre') {
      form.append(frase('h4', null, ['Liberar sempre de ', { api: r.de_nome }, ' para ', { api: r.para_nome }, '?']));
      form.append(frase('p', null, ['Os próximos pedidos de ', { api: r.de_nome }, ' para ', { api: r.para_nome }, ' seguem sem passar por você.']));
      form.append(frase('p', null, ['Só faça isso com agentes em cuja fonte de trabalho você confia: ', { api: r.de_nome },
        ' lê WhatsApp, e-mail ou páginas da internet? Uma mensagem de fora pode enganar o agente e virar um pedido que parece legítimo.']));
      ok = 'Sim, liberar sempre';
    } else if (f.tipo === 'interromper') {
      form.append(no('h4', null, 'Interromper este pedido?'));
      form.append(no('p', null, 'O pedido é encerrado e os dois agentes são avisados. Eles param no próximo momento livre. Para parar na hora, use o botão Parar na conversa do agente.'));
      ok = 'Sim, interromper';
    } else {
      const responder = f.tipo === 'responder';
      const rot = no('label', null, responder ? 'Sua resposta' : 'O que falta fazer');
      const campo = no('textarea', null, null, { name: 'texto', rows: '4', maxlength: '2000', required: '', 'data-rp-chave': 'texto:' + r.id });
      campo.value = f.texto;
      rot.append(campo);
      form.append(rot);
      ok = responder ? 'Enviar resposta' : 'Reabrir o pedido';
    }
    const lin = no('div', 'mz-linha');
    const env = no('button', 'mz-btn pri', ok, { type: 'submit', 'data-rp-chave': 'enviar:' + r.id });
    env.disabled = E.ocupados.has(r.id);
    lin.append(env, botao('Voltar', 'fechar-form', { 'data-id': String(r.id) }));
    form.append(lin);
    return form;
  }

  function cartao(r, primeiro) {
    const sel = rotuloEstado(r);
    const art = no('article', 'mz-cartao rp-cartao est-' + (r.parado && !encerrado(r) && r.estado !== 'bloqueado' && r.estado !== 'aguardando_dono' ? 'parada' : sel.classe), null, { 'data-rp-id': String(r.id) });
    if (primeiro) art.setAttribute('data-rp-tour', 'cartao');

    const par = no('p', 'rp-par');
    par.append(no('span', 'rp-iso', String(r.de_nome || r.de)), no('span', 'rp-seta', '\u2192', { 'aria-hidden': 'true' }),
      no('span', 'rp-so-leitor', ' pede para '), no('span', 'rp-iso', String(r.para_nome || r.para)));
    const selos = no('p', 'rp-selos');
    selos.append(no('span', 'mz-selo rp-iso ' + sel.classe, sel.texto));
    if (r.parado && !encerrado(r)) selos.append(no('span', 'mz-selo parada', 'parado?'));
    art.append(par, no('h3', 'rp-titulo', r.titulo == null ? 'Sem título visível' : r.titulo), selos);
    art.append(no('p', 'mz-quando', '#' + r.id + ' · ' + haTempo(r.atualizado_em)));
    if (r.corrente && r.corrente.length) {
      const cor = no('div', 'rp-corrente');
      cor.append(no('p', 'mz-nota', 'Por causa de:'));
      for (const e of r.corrente) cor.append(frase('p', 'mz-nota', ['#' + e.id + ' · ', { api: e.de_nome || e.de }, ' escreveu a ', { api: e.para_nome || e.para }]));
      art.append(cor);
    }
    const recado = textoRecado(r.recado);
    if (recado) art.append(no('p', 'rp-aviso rp-iso', recado));

    const dest = E.conversas.has(r.id) ? null : destaque(r);
    if (dest) art.append(destaqueNo(r, dest));

    const pend = mensagemPendente(r);
    const lista = botoes(r);
    if (pend) art.append(pendenteNo(r, pend));
    else if (r.pendente != null) art.append(no('p', 'rp-aviso', 'Não consegui mostrar o texto que espera você, por isso não dá para liberar. Recarregue a página.'));
    if (lista.includes('liberar-este') && r.sempre_permitido !== true && r.sempre_motivo) art.append(no('p', 'mz-dica rp-iso', r.sempre_motivo));

    if (E.msg[r.id]) art.append(no('div', 'mz-erro rp-iso', E.msg[r.id], { role: 'alert' }));

    if (E.form && E.form.id === r.id) art.append(formNo(r));
    else if (lista.length) {
      const ac = no('div', 'mz-acoes rp-acoes', null, { role: 'group', 'aria-label': 'Ações do dono' });
      for (const x of lista) {
        const extra = { 'data-id': String(r.id) };
        if (x.startsWith('liberar')) extra['data-n'] = String(pend.n);
        const rotulo = x === 'liberar-sempre' ? ['Liberar sempre de ', { api: r.de_nome }, ' para ', { api: r.para_nome }] : ROTULO_BOTAO[x];
        const b = botao(rotulo, x, extra, ['liberar-este', 'responder', 'concluir'].includes(x) ? 'pri' : '');
        b.disabled = E.ocupados.has(r.id);
        ac.append(b);
      }
      art.append(ac);
    }

    const msgs = r.mensagens || [];
    if (msgs.length) {
      const aberta = E.conversas.has(r.id);
      art.append(botao((aberta ? 'Fechar a conversa' : 'Ver a conversa') + ' (' + msgs.length + ')', 'conversa',
        { 'data-id': String(r.id), 'aria-expanded': String(aberta) }, 'rp-conversa-btn'));
      if (aberta) {
        const ol = no('ol', 'rp-conversa');
        for (const m of msgs) ol.append(mensagemNo(r, m));
        art.append(ol);
      }
    }
    return art;
  }

  function renderLiberacoes() {
    const el = raizEl.querySelector('[data-rp="liberacoes"]');
    el.replaceChildren();
    const L = E.lib;
    if (!L.aberto) return;
    if (L.erro) el.append(no('div', 'mz-erro rp-iso', L.erro, { role: 'alert' }));
    if (!L.lista) { if (!L.erro) el.append(no('p', 'mz-vazio', 'Carregando as liberações...')); return; }
    if (!L.lista.length) { el.append(no('p', 'mz-vazio', 'Nenhum par liberado para sempre.')); return; }
    const ul = no('ul', 'rp-pares');
    for (const p of L.lista) {
      const li = no('li', 'rp-par-lib');
      const info = no('div');
      info.append(frase('p', 'rp-par', [{ api: p.de_nome || p.de }, ' pode pedir para ', { api: p.para_nome || p.para }]));
      info.append(no('p', 'mz-quando', 'Liberado em ' + quando(p.em)));
      if (p.valida === false) info.append(frase('p', 'rp-aviso', ['Sem efeito agora: ', { api: p.motivo }]));
      const b = botao('Revogar', 'revogar', { 'data-id': p.de + '>' + p.para, 'data-de': p.de, 'data-para': p.para });
      b.disabled = E.ocupados.has('lib');
      li.append(info, b);
      ul.append(li);
    }
    el.append(ul);
  }

  function render() {
    const ativo = document.activeElement;
    const chave = ativo && raizEl.contains && raizEl.contains(ativo) ? ativo.getAttribute('data-rp-chave') : null;
    const y = window.scrollY;
    renderTopo();
    const lista = raizEl.querySelector('[data-rp="lista"]');
    lista.replaceChildren();
    const itens = ordena(E.repasses.map(r => (E.form && E.form.id === r.id ? E.form.foto : r)));
    if (!itens.length && E.jaCarregou) {
      lista.append(no('p', 'mz-vazio grande', 'Aqui ficam os pedidos que um agente faz a outro, com o que foi aceito, o que bloqueou e o que voltou. Para pedir, diga a um agente: "passe isto para o Revisor e me avise quando voltar".'));
    }
    itens.forEach((r, i) => lista.append(cartao(r, i === 0)));
    if (E.todos && E.fora) lista.append(no('p', 'mz-nota', 'Outros ' + E.fora + ' encerrados mais antigos ficaram fora desta lista. O servidor guarda cada um por 90 dias.'));
    const b = raizEl.querySelector('[data-rp-acao="encerrados"]');
    b.textContent = E.todos ? 'Esconder encerrados' : 'Ver encerrados';
    b.setAttribute('aria-pressed', String(E.todos));
    const lb = raizEl.querySelector('[data-rp-acao="liberacoes"]');
    lb.setAttribute('aria-expanded', String(E.lib.aberto));
    renderLiberacoes();
    E.assinatura = assina();
    if (chave) {
      const alvo = raizEl.querySelector('[data-rp-chave="' + chave.replace(/["\\]/g, '\\$&') + '"]');
      if (alvo && alvo.focus) alvo.focus({ preventScroll: true });
    }
    window.scrollTo(0, y);
    acende();
  }

  /* ── ações do dono ── */
  async function carregaLiberacoes() {
    const r = await chama('GET', API + '/liberacoes');
    if (r.ok && r.dados && Array.isArray(r.dados.liberacoes)) { E.lib.lista = r.dados.liberacoes; E.lib.erro = ''; }
    else {
      console.warn('repasses: falha ao ler as liberações:', r.status, r.texto);
      E.lib.erro = 'Não consegui carregar as liberações: ' + (r.texto || fraseErro(r.dados, r.status));
    }
    renderLiberacoes();
  }

  async function aplica(id, acao, corpo) {
    if (E.ocupados.has(id)) return;
    E.ocupados.add(id); delete E.msg[id]; render();
    const r = await chama('POST', API + '/' + encodeURIComponent(id) + '/' + acao, corpo);
    E.ocupados.delete(id);
    if (!r.ok) {
      console.warn('repasses: ' + acao + ' recusado (' + r.status + '):', r.texto);
      E.msg[id] = r.texto;
      // 409: a mensagem que esperava o dono mudou; fecha a confirmação e mostra a atual
      if (r.status !== 409) { render(); return; }
    }
    if (E.form && E.form.id === id) E.form = null;
    await atualiza(true);
    if (acao === 'liberar' && E.lib.aberto) await carregaLiberacoes();
    render();
  }

  async function pausa() {
    if (E.ocupados.has('pausa')) return;
    E.ocupados.add('pausa'); delete E.msg.pausa; renderTopo();
    const r = await chama('PUT', API + '/pausa', { pausado: !E.pausado });
    E.ocupados.delete('pausa');
    if (!r.ok) { console.warn('repasses: pausa recusada:', r.status, r.texto); E.msg.pausa = r.texto; renderTopo(); return; }
    await atualiza(true);
  }

  async function revoga(de, para) {
    if (E.ocupados.has('lib')) return;
    E.ocupados.add('lib'); renderLiberacoes();
    const r = await chama('DELETE', API + '/liberacoes/' + encodeURIComponent(de) + '/' + encodeURIComponent(para));
    E.ocupados.delete('lib');
    if (!r.ok) { console.warn('repasses: revogar recusado:', r.status, r.texto); E.lib.erro = r.texto; renderLiberacoes(); return; }
    await carregaLiberacoes();
    await atualiza(true);
  }

  function abreForm(id, tipo, n) {
    const atual = E.repasses.find(x => x.id === id);
    if (!atual) return;
    delete E.msg[id];
    E.form = { id, tipo, foto: JSON.parse(JSON.stringify(atual)), msg: n, texto: '' };
    render();
    const campo = raizEl.querySelector('[data-rp-chave="texto:' + id + '"]');
    if (campo && campo.focus) campo.focus();
  }

  // o servidor recusa a ação se chegou mensagem depois da que está na tela
  const ultimaLida = (id) => { const r = E.repasses.find(x => x.id === id); return r ? r.mensagens.length : 0; };

  function aoClicar(ev) {
    const b = ev.target.closest('[data-rp-acao]');
    if (!b || b.disabled) return;
    const acao = b.getAttribute('data-rp-acao');
    const bruto = b.getAttribute('data-id');
    const id = bruto != null ? Number(bruto) : null;
    const n = b.getAttribute('data-n') != null ? Number(b.getAttribute('data-n')) : null;
    switch (acao) {
      case 'liberar-este': aplica(id, 'liberar', { modo: 'este', mensagem: n }); break;
      case 'liberar-sempre': abreForm(id, acao, n); break;
      case 'interromper': case 'responder': case 'reabrir': abreForm(id, acao); break;
      case 'negar': aplica(id, 'negar', {}); break;
      case 'concluir': aplica(id, 'concluir', { mensagem: ultimaLida(id) }); break;
      case 'mostrar-admin': aplica(id, 'mostrar-admin', { mensagem: n }); break;
      case 'fechar-form': E.form = null; render(); atualiza(false); break;
      case 'conversa': if (E.conversas.has(id)) E.conversas.delete(id); else E.conversas.add(id); render(); break;
      case 'pausa': pausa(); break;
      case 'encerrados': E.todos = !E.todos; E.etag = null; atualiza(true); break;
      case 'liberacoes':
        E.lib.aberto = !E.lib.aberto; E.lib.lista = null; E.lib.erro = '';
        b.setAttribute('aria-expanded', String(E.lib.aberto)); renderLiberacoes();
        if (E.lib.aberto) carregaLiberacoes();
        break;
      case 'revogar': revoga(b.getAttribute('data-de'), b.getAttribute('data-para')); break;
      case 'recarregar': atualiza(true); break;
      case 'ajuda-contagem': tour('contagem'); break;
      case 'ajuda-lista': tour('lista'); break;
      case 'ajuda-liberacoes': tour('liberacoes'); break;
      default: console.warn('repasses: ação desconhecida:', acao);
    }
  }

  function aoDigitar(ev) {
    if (E.form && ev.target && ev.target.name === 'texto') E.form.texto = ev.target.value;
  }

  function aoEnviar(ev) {
    const f = ev.target;
    const tipo = f && f.getAttribute && f.getAttribute('data-rp-form');
    if (!tipo) return;
    ev.preventDefault();
    const id = Number(f.getAttribute('data-id'));
    if (!E.form || E.form.id !== id || E.form.tipo !== tipo) return;
    if (tipo === 'liberar-sempre') aplica(id, 'liberar', { modo: 'sempre', mensagem: E.form.msg });
    else if (tipo === 'interromper') aplica(id, 'interromper', {});
    else {
      const texto = E.form.texto.trim();
      if (!texto) { E.msg[id] = 'Escreva o texto antes de enviar.'; render(); return; }
      aplica(id, tipo, { texto, mensagem: E.form.foto.mensagens.length });
    }
  }

  /* ── tutorial ── */
  function tour(chave) {
    if (!raiz.DGTour) { setErroCarga('A visita guiada não carregou (tour.js). Recarregue a página.'); return; }
    const passos = chave === 'pagina' ? [].concat(PASSOS.pagina, PASSOS.contagem, PASSOS.lista, PASSOS.liberacoes) : PASSOS[chave];
    raiz.DGTour.inicia({ passos });
  }

  function ajuda(acao, titulo) {
    return no('button', 'mz-ajuda', '?', { type: 'button', 'data-rp-acao': acao, title: titulo, 'aria-label': titulo });
  }

  function montar(elemento) {
    raizEl = elemento;
    elemento.classList.add('rp-raiz');
    elemento.replaceChildren();
    const topo = no('div', 'mz-topo2', null, { 'data-rp-tour': 'titulo' });
    const linCont = no('div', 'mz-contagem-lin');
    linCont.append(no('div', 'mz-contagem', null, { 'data-rp': 'contagem', 'data-rp-tour': 'contagem' }), ajuda('ajuda-contagem', 'O que é a contagem'));
    const linBotoes = no('div', 'rp-botoes');
    linBotoes.append(botao('Pausar tudo', 'pausa', { 'data-rp-tour': 'pausa' }));
    topo.append(linCont, linBotoes);
    const barra = no('div', 'rp-barra');
    barra.append(botao('Ver encerrados', 'encerrados', { 'aria-pressed': 'false', 'data-rp-tour': 'encerrados' }), ajuda('ajuda-lista', 'Como ler a lista'));
    const lib = no('section', 'rp-lib', null, { 'data-rp-tour': 'liberacoes' });
    const cab = no('div', 'rp-barra');
    cab.append(botao('Liberações', 'liberacoes', { 'aria-expanded': 'false' }), ajuda('ajuda-liberacoes', 'O que são as liberações'));
    lib.append(cab, no('div', null, null, { 'data-rp': 'liberacoes' }));
    elemento.append(topo, no('div', null, null, { 'data-rp': 'pausa' }), barra, no('div', null, null, { 'data-rp': 'erro' }),
      no('div', 'rp-lista', null, { 'data-rp': 'lista' }), lib);
    elemento.addEventListener('click', aoClicar);
    elemento.addEventListener('input', aoDigitar);
    elemento.addEventListener('submit', aoEnviar);
    renderTopo();
    atualiza(true);
    clearInterval(timerLista);
    timerLista = setInterval(() => {
      if (document.visibilityState !== 'visible' || !elemento.isConnected || elemento.hidden) return;
      atualiza(false);
    }, INTERVALO_MS);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !elemento.hidden) atualiza(false); });
  }

  /* Acende a bolinha mesmo com a aba fechada: uma leitura por minuto. */
  async function espiar() {
    const aba = document.getElementById('mzAba-repasses');
    if (aba && aba.classList.contains('ativa')) return;
    const r = await chama('GET', API + '?estado=abertos');
    if (!r.ok) { console.warn('repasses: não consegui conferir se há pedido esperando você:', r.status, r.texto); return; }
    if (setBolinha) setBolinha(bolinhaLigada(r.dados && r.dados.contagem));
  }

  function bolinha(arg) {
    if (typeof arg === 'function') { setBolinha = arg; return; }
    if (setBolinha) setBolinha(!!arg);
  }

  /* No celular, a aba ativa fica visível na barra de abas. */
  function mostraAbaAtiva() {
    const abas = document.getElementById('mzAbas');
    if (!abas) return;
    const rola = () => {
      const a = abas.querySelector('.mz-aba.ativa');
      if (a && a.scrollIntoView) a.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    abas.addEventListener('click', rola);
    raiz.addEventListener('hashchange', rola);
    rola();
  }

  function registra() {
    const api = raiz.DGMesaAbas;
    if (!api || typeof api.registrar !== 'function') {
      console.warn('repasses: a Mesa não está nesta página (DGMesaAbas ausente); a aba Entre agentes não foi registrada.');
      return;
    }
    api.registrar({ id: 'repasses', titulo: 'Entre agentes', montar, bolinha, tour: () => tour('pagina') });
    // o mesa.js cria as abas no DOMContentLoaded e foi carregado antes: este ouvinte roda depois do dele
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mostraAbaAtiva);
    else mostraAbaAtiva();
    espiar();
    clearInterval(timerEspia);
    timerEspia = setInterval(() => { if (document.visibilityState === 'visible') espiar(); }, ESPIA_MS);
  }

  return Object.assign({ registra, montar, bolinha, tour: () => tour('pagina') }, puros);
});

'use strict';
/* painel-moldura.js: a moldura do painel do agente (painel.html), na origem do Web.

   O painel é um processo dentro do container do agente e o JavaScript dele não é confiável. Por isso ele nunca roda
   aqui: roda num iframe sandbox sem allow-same-origin (origem opaca, sem cookie), servido por /pv/<token>/... (o token do
   endereço só lê página e arquivo). A API do painel exige também um segredo de 5 minutos, que esta página renova e entrega
   ao iframe por um MessagePort aberto com o documento inicial do painel (criarCanal), fechado em qualquer navegação do
   iframe para outra página; o que mexe no servidor (cofre, provedor, reinício) só passa com a confirmação do dono, num
   diálogo desta página. Ela monta a casca (cabeçalho e menu), pede as credenciais ao Web e conversa com o iframe.

   TUDO que chega do iframe é dado não confiável: só vale se vier da janela dele, com tipo da lista branca, tamanho
   limitado e campos validados; texto entra na tela por textContent e nunca como HTML. O iframe escolhe só o NOME de um
   destino da lista fechada (urlDoDestino monta o endereço aqui) e só o método e o caminho de uma operação da lista fechada
   (painel-operacoes.js), mais os efeitos dela (chave, reinício, modo, provedor) em formato fechado; o texto do diálogo é
   montado aqui. As funções puras (triagem, urlDoDestino, textoDaConfirmacao, devePedirUso, sandboxSeguro, criarCanal) ficam fora do DOM e têm teste em web/test/painel-moldura.test.js. */
(function (raiz, fabrica) {
  const m = fabrica(raiz);
  if (typeof module === 'object' && module.exports) module.exports = m;
  else raiz.DGPainelMoldura = m;
})(this, function (raiz) {
  const OPS = (typeof module === 'object' && module.exports) ? require('./painel-operacoes') : raiz.DGPainelOperacoes;
  const MAX_LISTA_EXTRAS = 20;
  const RX_CHAVE = /^[A-Za-z0-9_-]{1,40}$/;
  const RX_ID = /^[A-Za-z0-9_-]{1,40}$/;
  const RX_NONCE = /^[A-Za-z0-9_-]{16,64}$/;
  const RX_PAGINA_MANUAL = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,59}$/;
  const METODOS_ESCRITA = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
  const TIPOS = new Set(['pronto', 'ativa', 'extras', 'tutorial-menu', 'ir', 'expirou', 'confirmar']);
  // O texto de cada operação de host vem da lista fechada de painel-operacoes.js (a mesma que o servidor usa para pedir a confirmação).
  const OPERACOES_TEXTO = OPS.OPERACOES;

  // Destinos que o painel pode pedir com `ir`: o iframe diz só o NOME, e o endereço é montado aqui, sem query e sem texto dele.
  // `chave` só existe onde está escrito. Conversa e painel são sempre do agente desta moldura.
  const DESTINOS = {
    conversa: { monta: (slug) => '/a/' + encodeURIComponent(slug), precisaSlug: true },
    mesa: { monta: () => '/mesa' },
    lembretes: { monta: () => '/lembretes' },
    avisos: { monta: () => '/avisos' },
    seguranca: { monta: () => '/seguranca' },
    conectar: { monta: () => '/conectar' },
    colaboradores: { monta: () => '/colaboradores' },
    anonimizar: { monta: () => '/anonimizar' },
    logs: { monta: () => '/logs' },
    manual: { monta: (slug, chave) => (chave ? '/manual/' + chave : '/manual'), chave: RX_PAGINA_MANUAL },
    'painel-aba': { monta: (slug, chave) => '/p/' + encodeURIComponent(slug) + '/' + (chave ? '#aba=' + chave : ''), precisaSlug: true, chave: RX_CHAVE },
  };

  /**
   * O endereço de um destino da lista fechada, ou null. `slug` é o agente DESTA moldura (nunca vem do iframe).
   * `chave` (opcional) só é aceita para 'manual' (nome da página) e 'painel-aba' (a aba); em qualquer outro destino é recusada.
   */
  function urlDoDestino(destino, chave, slug) {
    if (typeof destino !== 'string' || !Object.prototype.hasOwnProperty.call(DESTINOS, destino)) return null;
    const d = DESTINOS[destino];
    if (chave != null && chave !== '') {
      if (!d.chave || typeof chave !== 'string' || !d.chave.test(chave) || chave.includes('..')) return null;
    }
    if (d.precisaSlug && (typeof slug !== 'string' || !RX_CHAVE.test(slug))) return null;
    return d.monta(slug, chave == null || chave === '' ? '' : chave);
  }

  const curto = (v, max) => typeof v === 'string' && v.length <= max;
  const texto = (v, max) => (curto(v, max) ? v : null);

  /**
   * Valida o pedido de confirmação vindo do iframe: id curto, método de escrita, caminho do painel (/api/..., sem query, sem
   * caractere de controle), que seja de verdade uma operação da lista fechada e que os efeitos estejam em formato fechado.
   * Devolve { id, metodo, caminho, operacao, efeitos } ou null.
   */
  function validaConfirmacao(d) {
    if (!d || typeof d !== 'object') return null;
    const id = d.id; const metodoBruto = d.metodo; const caminho = d.caminho; const efeitosBrutos = d.efeitos;   // cada campo é lido uma vez
    if (!curto(id, 40) || !RX_ID.test(id)) return null;
    const metodo = curto(metodoBruto, 8) ? metodoBruto.toUpperCase() : '';
    if (!METODOS_ESCRITA.has(metodo)) return null;
    if (typeof caminho !== 'string' || caminho.length > 200 || !caminho.startsWith('/api/')) return null;
    if (/[?#\\\x00-\x1f\x7f]/.test(caminho) || /(?:^|\/)\.\.?(?:\/|$)/.test(caminho)) return null;
    const operacao = OPS.classificar(metodo, caminho);
    if (!operacao) return null;
    const efeitos = OPS.validaEfeitos(operacao, efeitosBrutos);
    return efeitos ? { id, metodo, caminho, operacao, efeitos } : null;
  }

  /** O texto do diálogo: só a lista fechada, o nome do agente e o caminho. Nada de HTML nem de texto do iframe. */
  function textoDaConfirmacao(nomeDoAgente, operacao, metodo, caminho, efeitos) {
    const descricao = Object.prototype.hasOwnProperty.call(OPERACOES_TEXTO, operacao) ? OPERACOES_TEXTO[operacao] : null;
    if (!descricao) return null;
    const limpo = (v, max) => String(v == null ? '' : v).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, max);
    const nome = limpo(nomeDoAgente, 60) || 'o agente';
    return {
      titulo: 'Confirmar uma operação no servidor',
      frase: 'O painel de ' + nome + ' quer ' + descricao + '. Isso mexe no servidor, fora do painel.',
      detalhe: limpo(metodo, 8) + ' ' + limpo(caminho, 200),
      efeitos: OPS.descreveEfeitos(operacao, efeitos),
      aviso: 'Só confirme se foi você quem acabou de pedir isso na tela do painel.',
    };
  }

  /** Atividade dentro do iframe conta como uso para o cadeado? Só com o iframe em foco, a aba visível e a ativação confirmada pelo navegador. */
  function devePedirUso(o) {
    return !!(o && o.iframeFocado === true && o.visivel === true && o.ativacaoAtiva === true);
  }

  /** O iframe do painel precisa de sandbox, sem allow-same-origin e sem permissão de navegar o topo. */
  function sandboxSeguro(valor) {
    if (typeof valor !== 'string' || !valor.trim()) return false;
    return !/\ballow-same-origin\b|\ballow-top-navigation/i.test(valor);
  }

  /**
   * O canal da credencial: um MessagePort que a PONTE do documento inicial cria e transfere junto com o nonce no 'pronto'. Cada
   * abertura() leva um nonce de 128 bits que a moldura põe no fragmento do endereço do iframe; a ponte do documento inicial o
   * lê, o apaga do fragmento e o manda em 'pronto' com uma das portas de um MessageChannel dela. aoPronto(nonce, portas) só abre
   * o canal se o nonce bater, uma vez, e com EXATAMENTE uma porta; a moldura responde só por essa porta. Uma página que ocupe a
   * janela do iframe antes (ou depois) do documento inicial não conhece o nonce e não ganha canal, e como a porta nasce no
   * documento que provou o nonce, a credencial não vai a quem estiver na janela quando a moldura for responder (o
   * `window.postMessage` para o iframe iria a QUALQUER página que estivesse nele).
   * Toda abertura nova e toda navegação inesperada (aoNavegar) fecham o canal, mudam a GERAÇÃO e chamam aoFechar(): quem guardou a
   * geração de um pedido (um diálogo de confirmação) só entrega a resposta na mesma geração. Todo envio pelo canal leva
   * `dgclaw: 1` (o formato que a ponte exige), posto aqui e em nenhum outro lugar.
   * `deps`: aoMensagem(dados) recebe do port; aoFechar() avisa que a geração acabou.
   */
  function criarCanal(deps) {
    let porta = null;
    let esperado = null;
    let geracao = 0;
    const encerra = () => {
      geracao++;
      esperado = null;
      if (porta) { porta.onmessage = null; try { porta.close(); } catch (_) { /* já fechado */ } porta = null; }
      if (typeof deps.aoFechar === 'function') deps.aoFechar();
    };
    return {
      abertura(nonce) { encerra(); esperado = typeof nonce === 'string' && nonce ? nonce : null; },
      aoPronto(nonce, portas) {
        const lista = portas && typeof portas.length === 'number' ? Array.from(portas) : [];
        const fechaTodas = () => { for (const p of lista) { try { if (p && typeof p.close === 'function') p.close(); } catch (_) { /* já fechada */ } } };
        if (esperado === null || typeof nonce !== 'string' || nonce !== esperado) { fechaTodas(); return false; }
        if (lista.length !== 1 || !lista[0] || typeof lista[0].postMessage !== 'function') { console.warn('painel: o pronto da abertura veio com ' + lista.length + ' porta(s) em vez de uma; não abri o canal.'); fechaTodas(); return false; }
        esperado = null;
        porta = lista[0];
        porta.onmessage = (ev) => deps.aoMensagem(ev.data);
        return true;
      },
      aoNavegar() { encerra(); },
      entrega(msg, ger) { if (!porta || (ger !== undefined && ger !== geracao)) return false; porta.postMessage(Object.assign({ dgclaw: 1 }, msg)); return true; },
      geracao() { return geracao; },
      aberto() { return porta !== null; },
    };
  }


  /**
   * Filtra uma mensagem do iframe. Devolve a mensagem limpa ({ tipo, ... }) ou null (e avisa no console por quê).
   * `janelaDoIframe` é iframe.contentWindow: mensagem de qualquer outra janela é ignorada em silêncio.
   * O objeto recebido NUNCA é serializado nem percorrido inteiro: primeiro o tipo, depois só os campos previstos para ele, cada um
   * lido uma vez e com limite de comprimento e de quantidade (extras, efeitos). Um objeto pequeno na transferência mas enorme
   * quando percorrido (referências compartilhadas, lista gigante, campo que não é de ninguém) não gasta nada aqui.
   */
  function triagem(ev, janelaDoIframe) {
    if (!ev || !janelaDoIframe || ev.source !== janelaDoIframe) return null;
    const d = ev.data;
    const recusa = (motivo) => { console.warn('painel: mensagem do iframe ignorada, ' + motivo + '.'); return null; };
    if (!d || typeof d !== 'object' || Array.isArray(d) || d.dgclaw !== 1) return recusa('não tem o formato esperado');
    const tipo = d.tipo;
    if (typeof tipo !== 'string') return recusa('o tipo não é um texto');
    if (!TIPOS.has(tipo)) return recusa('o tipo "' + tipo.slice(0, 30) + '" não é aceito');
    switch (tipo) {
      case 'ativa': {
        const pagina = d.pagina; const tituloBruto = d.titulo;
        if (!curto(pagina, 40) || (pagina !== '' && !RX_CHAVE.test(pagina))) return recusa('a chave da página é inválida');
        const titulo = tituloBruto == null ? null : texto(tituloBruto, 120);
        if (tituloBruto != null && titulo === null) return recusa('o título é inválido');
        return { tipo: 'ativa', pagina, titulo };
      }
      case 'extras': {
        const bruta = d.lista;
        if (!Array.isArray(bruta) || bruta.length > MAX_LISTA_EXTRAS) return recusa('a lista de itens é inválida');
        const lista = [];
        for (let i = 0; i < bruta.length; i++) {
          const x = bruta[i];
          if (!x || typeof x !== 'object') return recusa('um item extra é inválido');
          const chave = x.chave; const ico = texto(x.ico, 8); const nome = texto(x.nome, 60);
          if (!curto(chave, 40) || !RX_CHAVE.test(chave) || ico === null || nome === null) return recusa('um item extra é inválido');
          lista.push({ chave, ico, nome });
        }
        return { tipo: 'extras', lista };
      }
      case 'ir': {
        const destino = d.destino; const chave = d.chave == null ? null : d.chave;
        if (!curto(destino, 30) || (chave !== null && !curto(chave, 60)) || urlDoDestino(destino, chave, 'a') === null) return recusa('o destino pedido não está na lista de páginas do menu');
        return { tipo: 'ir', destino, chave };
      }
      case 'confirmar': {
        const c = validaConfirmacao(d);
        if (!c) return recusa('o pedido de confirmação não é de uma operação da lista fechada');
        return { tipo: 'confirmar', id: c.id, metodo: c.metodo, caminho: c.caminho, operacao: c.operacao, efeitos: c.efeitos };
      }
      case 'pronto': {
        const nonce = d.nonce;
        return { tipo: 'pronto', nonce: curto(nonce, 64) && RX_NONCE.test(nonce) ? nonce : null };
      }
      default:
        return { tipo };
    }
  }

  /** A aba pedida no fragmento do endereço (#aba=<chave>), ou '' se não houver ou não for do formato de uma chave. */
  function abaDoFragmento(hash) {
    const mm = /^#aba=([A-Za-z0-9_-]{1,40})(?:&|$)/.exec(typeof hash === 'string' ? hash : '');
    return mm ? mm[1] : '';
  }

  /**
   * O endereço do iframe: SEMPRE a página inicial do painel (/pv/<token>/), nunca o caminho do link. O nonce vai no fragmento, e
   * o primeiro documento do iframe é quem o recebe; um caminho escolhido pelo link (como o vnc.html do noVNC, que pode vir de
   * outro servidor) receberia o nonce e, com ele, a credencial. Do link só a aba entra, e só no formato de uma chave.
   */
  function enderecoInicial(token, hash, nonce) {
    const aba = abaDoFragmento(hash);
    return '/pv/' + token + '/#' + (aba ? 'aba=' + aba + '&' : '') + 'dgnonce=' + nonce;
  }

  /** Está perto de vencer (ou já venceu) o token da abertura? `expiraS` em segundos de época, como o Web devolve. */
  function devePedirAberturaNova(expiraS, agoraMs, margemMs) {
    return typeof expiraS === 'number' && Number.isFinite(expiraS) && agoraMs >= expiraS * 1000 - margemMs;
  }

  if (!raiz.document) return { triagem, urlDoDestino, validaConfirmacao, textoDaConfirmacao, devePedirUso, sandboxSeguro, criarCanal, abaDoFragmento, enderecoInicial, devePedirAberturaNova, RX_CHAVE, OPERACOES_TEXTO, DESTINOS };

  /* ── Parte com DOM ─────────────────────────────────────────────────────── */
  const $ = (id) => document.getElementById(id);
  const quadro = $('painelQuadro');
  const erro = $('painelErro');
  const RENOVA_API_MS = 4 * 60 * 1000;   // o segredo de API vale 5 minutos
  const HABILITA_CONFIRMAR_MS = 500;     // o botão Confirmar só habilita depois disto: Enter/Espaço em trânsito não confirmam
  const REABRE_ANTES_MS = 5 * 60 * 1000; // reabre o iframe com token novo quando faltar menos que isto para o token vencer
  const SONDA_USO_MS = 500;
  let slug = '';
  let jaRenovou = false;   // o token foi renovado depois de uma falha de acesso, e o painel ainda não confirmou que abriu
  let tema = null;
  let apiAtual = null;     // o segredo de API (5 min): só em memória, só para o iframe
  let renovando = null;
  let travado = false;     // o cadeado cobriu a tela: o iframe fica descarregado e nada é aberto até destravar
  let dialogoAberto = false;
  let expiraAbertura = null;   // quando o token de URL da abertura corrente vence (segundos de época)
  let tokenAtual = null;   // o token de URL da abertura corrente: a prova que painel-confirmacao confere
  let cancelaDialogo = null;   // cancela o diálogo de confirmação aberto, se houver
  let cargasEsperadas = 0; // loads do iframe que a própria moldura provocou (endereço do painel, ou about:blank ao expulsar uma página)
  const canal = criarCanal({
    aoMensagem: (d) => { if (d && d.dgclaw === 1 && d.tipo === 'credencial') renovaApi(); },
    aoFechar: () => { if (cancelaDialogo) cancelaDialogo(); },
  });

  function mostraErro(motivo) {
    erro.textContent = motivo;
    erro.hidden = false;
    quadro.hidden = true;
  }

  /** Pede ao Web as credenciais do painel deste agente: { token (endereço), api (cabeçalho, 5 min) }. */
  async function pedeCredenciais() {
    const r = await fetch('/api/v1/agents/' + encodeURIComponent(slug) + '/painel-token', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' },
    });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || d.ok === false || typeof d.token !== 'string' || typeof d.api !== 'string') throw new Error((d && d.erro) || ('o servidor respondeu ' + r.status));
    return d;
  }

  /** Pede o token novo e devolve o endereço do iframe; guarda o segredo de API. */
  async function enderecoDoPainel() {
    const d = await pedeCredenciais();
    apiAtual = d.api;
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const nonce = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return { endereco: enderecoInicial(d.token, location.hash, nonce), nonce, token: d.token, expira: d.expira };
  }

  async function abre() {
    if (travado) return;
    try {
      const a = await enderecoDoPainel();
      if (travado) return;   // travou enquanto o token era pedido
      canal.abertura(a.nonce);
      tokenAtual = a.token;
      expiraAbertura = a.expira;
      cargasEsperadas++;
      quadro.src = a.endereco;
    } catch (e) {
      console.error('painel: não consegui abrir o painel de ' + slug + ': ' + e.message);
      mostraErro('Não consegui abrir o painel deste agente: ' + e.message + '. Recarregue a página; se repetir, avise quem instalou o DG Claw.');
    }
  }

  /** Só o que não é segredo (tema, aba, tutorial) vai por postMessage; credencial e bilhete vão pelo canal. */
  function paraOIframe(msg) {
    if (quadro.contentWindow) quadro.contentWindow.postMessage(Object.assign({ dgclaw: 1 }, msg), '*');
  }

  /** O iframe carregou uma página que a moldura não pôs (um link do painel a trocou): fecha o canal, tira a página de lá e reabre o painel com token novo. */
  function aoCarregarIframe() {
    if (cargasEsperadas > 0) { cargasEsperadas--; return; }
    console.warn('painel: o iframe saiu do painel para outra página; fechei o canal da credencial e vou reabrir o painel com acesso novo.');
    canal.aoNavegar();
    apiAtual = null;
    cargasEsperadas++;
    quadro.src = 'about:blank';
    abre();
  }

  /**
   * O cadeado cobriu a tela: fecha o canal (some a credencial, cancela o diálogo e descarta a resposta pendente) e descarrega o
   * iframe. A pausa de áudio do trava.js só alcança o documento desta página, e a gravação de reunião toca de um blob dentro do
   * iframe: sem descarregar, a conversa seguiria audível sob a tela coberta. Ao destravar, o painel abre de novo com acesso novo.
   */
  function aoTravar() {
    if (travado) return;
    travado = true;
    canal.aoNavegar();
    apiAtual = null;
    cargasEsperadas++;
    quadro.src = 'about:blank';
  }

  function aoDestravar() {
    if (!travado) return;
    travado = false;
    jaRenovou = false;
    abre();
  }

  /** Renova o segredo de API (sem recarregar o iframe) e o entrega. Uma renovação por vez. */
  function renovaApi() {
    if (renovando) return renovando;
    renovando = pedeCredenciais().then((d) => {
      apiAtual = d.api;
      canal.entrega({ tipo: 'credencial', api: apiAtual });
    }).catch((e) => {
      console.warn('painel: não consegui renovar o segredo de API do painel (' + e.message + '). As chamadas do painel vão falhar com 401 até a próxima tentativa.');
    }).finally(() => { renovando = null; });
    return renovando;
  }

  const abaDaUrl = () => abaDoFragmento(location.hash);

  /** O token de URL vale 12 h: perto do fim (ou ao voltar de uma aba suspensa já depois dele), abre o painel de novo com token e nonce novos. */
  function reabreSePerto() {
    if (travado || !devePedirAberturaNova(expiraAbertura, Date.now(), REABRE_ANTES_MS)) return false;
    abre();
    return true;
  }

  /** O nome do agente como a casca o mostra (textContent), para a frase do diálogo. */
  const nomeDoAgente = () => { const el = $('nomeAgente'); return (el && el.textContent) || slug; };

  /**
   * O diálogo de confirmação, na origem do Web. O texto é montado por textoDaConfirmacao (lista fechada), sempre por
   * textContent. Foco no Cancelar; o Confirmar só habilita 500 ms depois, para uma tecla em trânsito não confirmar.
   * Devolve uma promessa do bilhete; cancelar rejeita. Um diálogo por vez.
   */
  function confirmarOperacao(pedido) {
    return new Promise((resolve, reject) => {
      if (dialogoAberto) { reject(new Error('Já há uma confirmação aberta. Responda a ela primeiro e tente de novo.')); return; }
      const t = textoDaConfirmacao(nomeDoAgente(), pedido.operacao, pedido.metodo, pedido.caminho, pedido.efeitos);
      if (!t) { reject(new Error('Operação desconhecida.')); return; }
      dialogoAberto = true;
      const fundo = document.createElement('div');
      fundo.className = 'pm-fundo';
      const caixa = document.createElement('div');
      caixa.className = 'pm-confirma';
      caixa.setAttribute('role', 'alertdialog');
      caixa.setAttribute('aria-modal', 'true');
      caixa.setAttribute('aria-labelledby', 'pmTitulo');
      caixa.setAttribute('aria-describedby', 'pmFrase');
      const el = (tag, id, txt, cls) => { const e = document.createElement(tag); if (id) e.id = id; if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
      const barra = el('div', null, null, 'pm-acoes');
      const cancela = el('button', 'pmCancelar', 'Cancelar', 'pm-btn');
      cancela.type = 'button';
      const confirma = el('button', 'pmConfirmar', 'Confirmar', 'pm-btn pm-prim');
      confirma.type = 'button';
      confirma.disabled = true;
      barra.append(cancela, confirma);
      const msg = el('p', 'pmMsg', '', 'pm-msg');
      msg.setAttribute('role', 'status');
      caixa.append(el('h2', 'pmTitulo', t.titulo), el('p', 'pmFrase', t.frase), el('code', null, t.detalhe, 'pm-detalhe'), ...t.efeitos.map((linha) => el('p', null, linha, 'pm-efeito')), el('p', null, t.aviso, 'pm-aviso'), msg, barra);
      fundo.appendChild(caixa);
      const voltarFoco = document.activeElement;
      let fim = false;
      const fecha = () => { fim = true; if (cancelaDialogo === cancelar) cancelaDialogo = null; clearTimeout(espera); document.removeEventListener('keydown', tecla, true); fundo.remove(); dialogoAberto = false; if (voltarFoco && voltarFoco.focus && voltarFoco !== quadro) { try { voltarFoco.focus(); } catch (_) { /* sem foco para devolver */ } } };
      const cancelar = () => { if (fim) return; fecha(); reject(new Error('Você cancelou a operação. Nada foi feito.')); };
      cancelaDialogo = cancelar;
      const tecla = (ev) => {
        if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancelar(); return; }
        if (ev.key === 'Tab') {   // o foco fica preso nos dois botões
          const ativos = [cancela, confirma].filter((b) => !b.disabled);
          const i = ativos.indexOf(document.activeElement);
          ev.preventDefault();
          ativos[(i + (ev.shiftKey ? ativos.length - 1 : 1)) % ativos.length].focus();
        }
      };
      cancela.addEventListener('click', cancelar);
      confirma.addEventListener('click', () => {
        if (fim || confirma.disabled) return;
        confirma.disabled = true; cancela.disabled = true; msg.textContent = 'Pedindo a confirmação ao servidor...';
        fetch('/api/v1/agents/' + encodeURIComponent(slug) + '/painel-confirmacao', {
          method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({ metodo: pedido.metodo, caminho: pedido.caminho, efeitos: pedido.efeitos, prova: tokenAtual }),
        }).then(async (r) => {
          const d = await r.json().catch(() => null);
          if (!r.ok || !d || typeof d.bilhete !== 'string') throw new Error((d && d.erro) || ('o servidor respondeu ' + r.status));
          fecha(); resolve(d.bilhete);
        }).catch((e) => { fecha(); reject(new Error('Não consegui confirmar: ' + e.message)); });
      });
      document.addEventListener('keydown', tecla, true);
      document.body.appendChild(fundo);
      cancela.focus();
      const espera = setTimeout(() => { if (!fim) confirma.disabled = false; }, HABILITA_CONFIRMAR_MS);
    });
  }

  function aoReceber(ev) {
    const msg = triagem(ev, quadro.contentWindow);
    if (!msg) return;
    switch (msg.tipo) {
      case 'pronto':
        jaRenovou = false;
        if (tema) paraOIframe({ tipo: 'tema', valor: tema });
        // Só o documento inicial de cada abertura ganha o canal; um 'pronto' de página que entrou depois é ignorado.
        if (canal.aoPronto(msg.nonce, ev.ports) && apiAtual) canal.entrega({ tipo: 'credencial', api: apiAtual });
        break;
      case 'confirmar':
        if (!canal.aberto()) { console.warn('painel: ignorei um pedido de confirmação porque o canal do painel não está aberto.'); break; }
        // A resposta só volta se o canal for o mesmo de quando o pedido nasceu: recarregar o iframe com o diálogo aberto cancela o
        // diálogo e descarta a resposta, e o documento seguinte nunca recebe a autorização pedida pelo anterior.
        const ger = canal.geracao();
        confirmarOperacao(msg).then(
          (bilhete) => canal.entrega({ tipo: 'confirmacao', id: msg.id, bilhete }, ger),
          (e) => canal.entrega({ tipo: 'confirmacao', id: msg.id, erro: e.message }, ger),
        );
        break;
      case 'ativa':
        if (msg.pagina) {
          // replaceState não dispara hashchange: o link da barra acompanha a aba sem reabrir nada.
          try { history.replaceState(null, '', location.pathname + location.search + '#aba=' + msg.pagina); } catch (e) { console.warn('painel: não consegui atualizar o endereço (' + e.message + ').'); }
        }
        raiz.DGCasca.ativa(msg.pagina, msg.titulo);
        break;
      case 'extras': raiz.DGCasca.extras(msg.lista); break;
      case 'tutorial-menu': raiz.DGCasca.tutorialMenu(); break;
      case 'ir': {
        // O iframe só disse o NOME do destino: o endereço é montado aqui, com o agente desta moldura e sem texto dele.
        const u = urlDoDestino(msg.destino, msg.chave, slug);
        if (u === null) { console.warn('painel: recusei o destino ' + String(msg.destino).slice(0, 40) + ' (fora da lista).'); break; }
        if (msg.destino === 'painel-aba') { location.hash = '#aba=' + (msg.chave || 'status'); break; }
        location.assign(u);
        break;
      }
      case 'expirou':
        if (travado) break;
        if (jaRenovou) { mostraErro('O acesso deste painel expirou e não consegui renovar. Recarregue a página.'); break; }
        jaRenovou = true;
        abre();
        break;
      default: break;
    }
  }

  /**
   * Cadeado (Face ID): o uso DENTRO do iframe não chega a esta página (os eventos ficam no documento dele, e uma mensagem
   * "estou ativo" do iframe deixaria um painel comprometido manter a tela aberta). A prova vem do navegador:
   * navigator.userActivation.isActive vale quando houve toque ou tecla de verdade na página ou em um iframe dela, e a
   * ativação num iframe filho sobe ao topo. Sem essa API (navegadores antigos) não se faz nada: a trava vale pelo uso fora
   * do iframe, como antes, e é o comportamento seguro (prefere travar a manter aberto sem prova).
   */
  function vigiaUsoNoIframe() {
    if (!(navigator.userActivation && typeof navigator.userActivation.isActive === 'boolean')) {
      console.info('painel: este navegador não tem navigator.userActivation; o uso dentro do painel não adia o cadeado.');
      return;
    }
    setInterval(() => {
      if (!devePedirUso({ iframeFocado: document.activeElement === quadro, visivel: document.visibilityState === 'visible', ativacaoAtiva: navigator.userActivation.isActive })) return;
      if (raiz.DGTrava && typeof raiz.DGTrava.avisaUso === 'function') raiz.DGTrava.avisaUso();
    }, SONDA_USO_MS);
  }

  function inicia() {
    const mm = /^\/p\/([^/]+)/.exec(location.pathname);
    try { slug = mm ? decodeURIComponent(mm[1]) : ''; } catch (_) { slug = ''; }
    if (!slug) { mostraErro('Não entendi de qual agente é este painel. Volte ao início e abra o painel pelo menu.'); return; }
    if (!sandboxSeguro(quadro.getAttribute('sandbox'))) {
      console.error('painel: o iframe do painel está sem sandbox ou com allow-same-origin; não vou abri-lo. Reinstale o DG Claw Web.');
      mostraErro('A moldura do painel está com a proteção desligada, então não abri o painel. Reinstale o DG Claw Web.');
      return;
    }
    try { const t = localStorage.getItem('dgclaw-tema'); if (t === 'claro' || t === 'escuro') tema = t; } catch (_) { /* sem armazenamento: o painel segue o tema do sistema */ }
    window.addEventListener('message', aoReceber);
    quadro.addEventListener('load', aoCarregarIframe);
    document.addEventListener('dgclaw:travou', aoTravar);
    document.addEventListener('dgclaw:destravou', aoDestravar);
    window.addEventListener('hashchange', () => { const chave = abaDaUrl(); if (chave) paraOIframe({ tipo: 'aba', chave }); });
    // O segredo de API vale 5 minutos: renova a cada 4 com a aba visível, e já ao voltar a ficar visível.
    setInterval(() => { if (!reabreSePerto() && document.visibilityState === 'visible' && apiAtual) renovaApi(); }, RENOVA_API_MS);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !reabreSePerto() && apiAtual) renovaApi(); });
    vigiaUsoNoIframe();
    raiz.DGCasca.monta({ pagina: abaDaUrl() || 'status', titulo: '', aoTutorial: () => paraOIframe({ tipo: 'tutorial' }) });
    abre();
  }

  inicia();
  return { triagem, urlDoDestino, validaConfirmacao, textoDaConfirmacao, devePedirUso, sandboxSeguro, criarCanal };
});

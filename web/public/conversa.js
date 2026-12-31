'use strict';
/* conversa.js: a tela de conversa do DG Claw Web.

   O que o servidor entrega por rota (nada mais é chamado daqui):
   GET /api/v1/agents, /messages, /stream (SSE), /wait, POST /send, /upload,
   GET /media/:id, /media/:id/thumb, POST /transcribe, /tts, GET /tts/cota.

   O ciclo de voz (só quando o servidor libera microfone e voz): grava -> o
   servidor transcreve -> o texto vai como mensagem -> a tela espera a resposta
   aparecer na conversa -> lê em voz alta no MESMO <audio> que foi destravado no
   primeiro toque.

   Duas coisas do iPhone mandam no desenho deste arquivo:
   1) som só toca depois de um gesto, e só no elemento que foi tocado dentro do
      gesto. Daí o destravarAudio() e o #player reusado pra sempre.
   2) quem usa "Reduzir Movimento" não pode depender de animação: tudo que muda
      vira TEXTO em #estado ou em #micTxt. */

const $ = id => document.getElementById(id);

/* Regras puras da conversa (conversa-puro.js). Se o arquivo não carregar, a tela segue de pé com
   versões mínimas que não separam nada: o render não pode quebrar por causa de um arquivo auxiliar. */
const PURO = (() => {
  const reserva = {
    avisoDescansando: () => false,
    registraFechamento: mapa => mapa || {},
    separaAudio: texto => ({ audio: false, texto: String(texto == null ? '' : texto) }),
    textoDaFala: texto => String(texto),
    avaliaVolta: () => ({ acao: 'indeterminado' }),
    opcoesGravador: mime => [mime ? { mimeType: mime } : null, null],
    falhaTranscricao: ({ tipo, status, erro } = {}) => ({
      msg: erro || (tipo === 'http' ? 'a API respondeu ' + status + ' sem explicar o motivo' : 'falha no envio do áudio (' + tipo + ')'),
    }),
    baixarNoPwaIos: async url => { window.open(url + (url.includes('?') ? '&' : '?') + 'baixar=1', '_blank', 'noopener'); return { via: 'aba' }; },
  };
  // a reserva vale função por função: um conversa-puro.js antigo no cache não derruba as funções novas
  if (!window.DGConversaPuro) {
    console.warn('conversa-puro.js não carregou (a página não encontrou /conversa-puro.js). A conversa abre, mas o áudio transcrito aparece sem o ícone de microfone, os avisos fechados não descansam e o Reiniciar não confirma a volta do agente. Recarregue a página; se persistir, confira se o arquivo existe em web/public.');
  } else {
    const faltam = Object.keys(reserva).filter(k => !(k in window.DGConversaPuro));
    if (faltam.length) console.warn('conversa-puro.js está sem: ' + faltam.join(', ') + '. Essas funções usaram a versão mínima de reserva (provável arquivo antigo no cache do navegador; recarregar a página resolve).');
  }
  return Object.assign({}, reserva, window.DGConversaPuro || {});
})();

/* ── Partida: quem é o agente desta página? ───────────────────────────────
   O endereço é /a/<slug>. A lista de agentes vem da API; o agente da página é o
   da lista com esse id. Sem lista ou sem agente, a tela explica o que houve. */
function slugDaUrl() {
  const m = /^\/a\/([^/]+)\/?$/.exec(location.pathname);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
}

function mostraErroTela(titulo, texto, agentes) {
  const caixa = $('erroTela');
  $('erroTelaTit').textContent = titulo;
  $('erroTelaTxt').textContent = texto;
  const links = $('erroTelaLinks');
  links.textContent = '';
  for (const a of agentes || []) {
    const l = document.createElement('a');
    l.href = '/a/' + encodeURIComponent(a.id);
    l.textContent = 'Abrir ' + a.nome;
    links.appendChild(l);
    links.appendChild(document.createTextNode('  '));
  }
  caixa.hidden = false;
  for (const id of ['cabecalho', 'chat']) { const e = $(id); if (e) e.hidden = true; }
  const barra = document.querySelector('.barra');
  if (barra) barra.hidden = true;
}

/* O histórico inicial sai junto com a lista de agentes (o slug já está na URL), em vez de esperar
   por ela. carregar(true) consome a promessa; se ela falhou ou o agente não existe, carregar() pede de
   novo pelo caminho normal, que mostra o erro de sempre (e leva ao login num 401). */
let historicoAntecipado = null;
const PAGINA_INICIAL = 60;   // o mesmo PAGINA de iniciaTela

function antecipaHistorico(slug) {
  historicoAntecipado = fetch('/api/v1/agents/' + encodeURIComponent(slug) + '/messages?limit=' + PAGINA_INICIAL, { cache: 'no-store' })
    .then(async r => {
      let corpo = null;
      try { corpo = await r.json(); } catch (e) { corpo = null; }
      if (!r.ok || !corpo || corpo.ok === false) throw new Error('a API respondeu ' + r.status);
      return corpo;
    });
  // quem consome trata a falha; aqui só evita "unhandled rejection" se ninguém chegar a consumir
  historicoAntecipado.catch(() => {});
}

/* Ida ao login: embutida na Tela, quem navega é a janela de cima. */
function irParaLogin(url) { const t = window.DGConversaTela; if (t && t.ativo) t.navega(url); else location.href = url; }

async function boot() {
  let d = null;
  const slugCedo = slugDaUrl();
  if (slugCedo) antecipaHistorico(slugCedo);
  try {
    const r = await fetch('/api/v1/agents', { cache: 'no-store' });
    if (r.status === 401) {
      irParaLogin('/login?next=' + encodeURIComponent(location.pathname + location.search));
      return;
    }
    try { d = await r.json(); } catch (e) { d = null; }
    if (!r.ok || !d || d.ok === false) {
      throw new Error((d && d.erro) || ('a API respondeu ' + r.status));
    }
  } catch (e) {
    mostraErroTela('Não consegui listar os agentes',
                   e.message + '. Recarregue a página; se continuar, avise quem cuida do servidor.');
    return;
  }
  const lista = Array.isArray(d.agentes) ? d.agentes : [];
  if (!lista.length) {
    mostraErroTela('Nenhum agente por aqui ainda',
                   'O servidor não devolveu nenhum agente. Peça para cadastrarem um e recarregue.');
    return;
  }
  const slug = slugDaUrl();
  if (!slug) { location.replace('/a/' + encodeURIComponent(lista[0].id)); return; }
  const ag = lista.find(a => a.id === slug);
  if (!ag) {
    mostraErroTela('Não achei o agente "' + slug + '"',
                   'Esse endereço não corresponde a nenhum agente cadastrado. Escolha um da lista:',
                   lista);
    return;
  }
  // voz e microfone: o servidor diz por agente (ou, se preferir, uma vez para todos)
  const cap = nome => (ag[nome] !== undefined ? ag[nome] : d[nome]) === true;
  iniciaTela(ag, lista, { voz: cap('voz'), microfone: cap('microfone'), conta: d.usuario, limiteUpload: d.limite_upload_bytes });
}

function iniciaTela(AGENTE, agentesLista, caps) {
const dormir = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s == null ? '' : s)
  .replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* Admin primeiro (com selo "admin"); o resto na ordem que o servidor mandou. */
const agentesMenu = agentesLista.filter(a => a.tipo === 'admin')
  .concat(agentesLista.filter(a => a.tipo !== 'admin'));

const chat = $('chat'), wrap = $('wrap'), estadoEl = $('estado'), entrada = $('entrada');

/* ── Rolagem que não pula ────────────────────────────────────────────────────
   Tudo que muda a altura do #chat (mensagem nova, faixa de atividade, cartão de login,
   imagem que carregou, teclado do iPhone, o formulário "criar meu agente") passa por aqui,
   em vez de cada ponto fazer a sua conta DEPOIS da mudança (quando o "estou no fim?" já dá
   errado). Guardamos o estado da última posição que a pessoa viu: se estava no fim (80 px),
   o fim novo é seguido; se não, o primeiro balão visível volta para o mesmo lugar da tela.
   O Safari do iPhone não tem overflow-anchor, por isso a âncora é feita à mão. O
   ResizeObserver roda depois do layout e antes de pintar: nenhum quadro sai fora do lugar. */
const rolagem = (() => {
  const R = window.DGRolagem;
  const est = { noFim: true, ancora: null, top: 0 };
  const nosVistos = new WeakSet();
  const itens = () => {
    const l = Array.from(wrap.children);
    for (const f of chat.children) if (f !== wrap) l.push(f);
    return l.filter(e => !e.hidden && e.offsetHeight > 0);
  };
  function captura() {
    est.top = chat.scrollTop;
    est.noFim = R.estaNoFim(chat.scrollTop, chat.scrollHeight, chat.clientHeight);
    est.ancora = null;
    if (est.noFim) return;
    const l = itens();
    let i = R.primeiroVisivel(l.length, k => l[k].offsetTop + l[k].offsetHeight, chat.scrollTop);
    // prefere um balão com id (sobrevive a ser refeito); sem isso, o próprio elemento
    for (let j = i; i >= 0 && j < l.length && j < i + 6; j++) {
      if (l[j].dataset && l[j].dataset.msg) { i = j; break; }
    }
    if (i >= 0) {
      const e = l[i];
      est.ancora = { el: e, id: e.dataset ? e.dataset.msg : '', desvio: e.offsetTop - chat.scrollTop };
    }
  }
  function acha(a) {
    if (a.el.isConnected) return a.el;
    return a.id ? wrap.querySelector('[data-msg="' + CSS.escape(a.id) + '"]') : null;
  }
  function aplica() {
    if (!chat.clientHeight) return;      // tela escondida: não é medida de verdade
    let alvo = null;
    if (!est.noFim && est.ancora) {
      const e = acha(est.ancora);
      if (e) alvo = e.offsetTop - est.ancora.desvio;
    }
    const nova = R.novaPosicao({ estavaNoFim: est.noFim, scrollTopAgora: chat.scrollTop,
      scrollHeight: chat.scrollHeight, clientHeight: chat.clientHeight, alvoAncora: alvo });
    if (Math.abs(nova - chat.scrollTop) > 0.5) chat.scrollTop = nova;
    captura();
  }
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(aplica) : null;
  function observa(e) { if (ro && e.nodeType === 1 && !nosVistos.has(e)) { nosVistos.add(e); ro.observe(e); } }
  if (ro) {
    ro.observe(chat);
    for (const f of chat.children) observa(f);
    // o cartão de login e o formulário de criação entram em #chat depois
    new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) observa(n); })
      .observe(chat, { childList: true });
  }
  // passivo: só mede. A posição de quem está rolando nunca é tocada aqui. O evento de scroll chega
  // um quadro DEPOIS do scrollTop que nós mesmos pusemos (aoFim, aplica); se o conteúdo cresceu nesse
  // meio tempo (visual, imagem), medir de novo daria "não estou no fim" e a conversa ficaria para trás.
  // Por isso só mede quando o scrollTop mudou de verdade desde a última captura.
  chat.addEventListener('scroll', () => { if (R.moveuDeVerdade(est.top, chat.scrollTop)) captura(); }, { passive: true });
  captura();
  return {
    captura,
    /** Rola ao fim de propósito (a pessoa pediu, ou a conversa abriu). */
    aoFim() { chat.scrollTop = chat.scrollHeight; captura(); },
    /** Traz um elemento à vista por ação explícita. */
    mostra(e, opcoes) { e.scrollIntoView(Object.assign({ block: 'nearest', behavior: 'instant' }, opcoes)); captura(); },
    noFim: () => R.estaNoFim(chat.scrollTop, chat.scrollHeight, chat.clientHeight),
  };
})();
const btnEnviar = $('btnEnviar'), btnMic = $('btnMic'), micTxt = $('micTxt');
const btnParar = $('btnParar'), btnContinua = $('btnContinua');
const btnLer = $('btnLer'), player = $('player'), avEl = $('av');
const menu = $('menu'), overlayMenu = $('overlayMenu');
const fErro = $('faixaErro'), fAviso = $('faixaAviso');
const btnAnexo = $('btnAnexo'), inputArquivo = $('arquivo');
const anexoChip = $('anexoChip'), anexoLista = $('anexoLista'), anexoInfo = $('anexoInfo');
const lightbox = $('lightbox'), lbCorpo = $('lbCorpo'), lbNome = $('lbNome'),
      lbBaixar = $('lbBaixar');
const btnFim = $('btnFim'), fimNovas = $('fimNovas');

const API = '/api/v1/agents/' + encodeURIComponent(AGENTE.id);
const AQUI = location.pathname + location.search;
const EH_ADMIN = AGENTE.tipo === 'admin';
/* Colaborador: só este agente. Tira da tela o que é do dono (o servidor também barra; aqui é para não sobrar botão que não leva a lugar nenhum). */
const COLAB = !!(window.DGPapel && window.DGPapel.colaborador);
if (COLAB) for (const id of ['btnMesa', 'btnLembretes', 'btnNaoLida', 'trocaBaixo', 'btnPararAgente']) { const e = $(id); if (e) e.remove(); }
/* A Mesa e os Lembretes levam o agente junto (?a=), para o menu deles ser o deste agente. */
(function () {
  // localStorage para a casca das outras telas; o cookie é o que o servidor lê na rota "/" (abre o último agente usado)
  window.DGCasca.guardaAgente(AGENTE.id);
  [['btnMesa', '/mesa'], ['btnLembretes', '/lembretes']].forEach(([id, href]) => {
    const el = $(id);
    if (el) el.href = window.DGMenuLado.comAgente(href, AGENTE.id);
  });
})();
/* Em tela larga a Mesa abre AO LADO da conversa (mesa-lado.js); em tela estreita o botão navega como sempre. */
if (window.DGMesaLado) window.DGMesaLado.inicia({ slug: AGENTE.id, colaborador: COLAB });
if (window.campoCofre) window.campoCofre.configurar({ agente: AGENTE.id, nome: AGENTE.nome });

/* Anonimizar documentos (docs/ANONIMIZAR.md). Com a opção ligada para este agente: o selo no cabeçalho leva à tela,
   o anexo que o agente manda ganha "Baixar versão final" e a resposta com marcadores ganha "Ver com dados reais".
   anonVistos guarda, por mensagem, o texto já revertido: só existe na memória desta aba. */
let anonLigado = false;
const anonVistos = new Map();
const API_ANON = '/api/v1/anonimizar/' + encodeURIComponent(AGENTE.id);
(function () {
  const selo = $('btnAnon');
  if (selo) selo.href = window.DGMenuLado.comAgente('/anonimizar', AGENTE.id);
  fetch(API_ANON + '/config', { credentials: 'same-origin', cache: 'no-store' })
    .then(r => r.json().catch(() => null).then(d => ({ r, d })))
    .then(({ r, d }) => {
      if (!r.ok || !d || !d.config) { console.warn('anonimizar: não consegui ler a configuração (' + ((d && d.erro) || r.status) + '); os botões de dados reais ficam escondidos.'); return; }
      anonLigado = !!d.config.ligado;
      if (selo) selo.hidden = !anonLigado;
      if (anonLigado) render({ semRolar: true });
    })
    .catch(e => console.warn('anonimizar: não consegui ler a configuração (' + e.message + ').'));
})();
if (window.DGOnboarding) window.DGOnboarding.iniciar({ agente: AGENTE, enviar: texto => new Promise((resolve, reject) => { enviarTexto(texto, null, { gestoEm: Date.now(), aoEntregar: (ok, motivo) => ok ? resolve() : reject(new Error(motivo || 'O Admin não recebeu a mensagem.')) }); }), refazer: () => render({ semRolar: true }) });
if (window.DGBarra && !COLAB) window.DGBarra.liga(entrada, { url: API + '/comandos' });   // lista de comandos ao digitar /
let novasAbaixo = 0, setaVisivel = false;   // a seta pro fim e o contador dela
/* mp3 de 0,08s em silêncio: é o que destrava o áudio no iOS dentro do gesto. */
const SILENCIO = 'data:audio/mpeg;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjYwLjE2LjEwMAAAAAAAAAAAAAAA//NwwAAAAAAAAAAAAEluZm8AAAAPAAAABgAAAVMAnZ2dnZ2dnZ2dnZ2dnZ2dnbGxsbGxsbGxsbGxsbGxsbGxxcXFxcXFxcXFxcXFxcXFxdjY2NjY2NjY2NjY2NjY2NjY7Ozs7Ozs7Ozs7Ozs7Ozs7Oz/////////////////////AAAAAExhdmM2MC4zMQAAAAAAAAAAAAAAACQEUQAAAAAAAAFTx3TIuwAAAAAAAAAAAAAAAAD/8xDEAAAAA0gAAAAATEFNRTMuMTAwVVVVVf/zEsQNAAADSAAAAABVVVVVVVVVVVVVVVVVVf/zEMQbAAADSAAAAABVVVVVVVVVVVVVVVVV//MQxCgAAANIAAAAAFVVVVVVVVVVVVVVVVX/8xDENQAAA0gAAAAAVVVVVVVVVVVVVVVVVf/zEMRCAAADSAAAAABVVVVVVVVVVVVVVVVV';

/* Quem escreveu cada mensagem, pelo campo `origin` que o servidor manda:
   "dono" é quem conversa com o agente; "agente" e "rotina" são as falas do agente. */
const ehDono = m => !!m && m.origin === 'dono';
const ehAgente = m => !!m && (m.origin === 'agente' || m.origin === 'rotina');

let msgs = [];          // thread que veio da API
let pendentes = [];     // balões otimistas de quem escreve, ainda não confirmados
let lerRespostas = false;   // sempre desligada ao abrir; só o toque no botão liga
let continua = false;
let gravando = false, esperando = false, falando = false;
let pararPedido = false;
let resyncTimer = null;
let audioDestravado = false, ctxAudio = null;
let fonte = null;                   // EventSource do /stream
let streamAberto = false, jaConectou = false;
let religaTimer = null, religaEspera = 3000;
let avisoThread = null;             // último aviso da THREAD posto na faixa amarela
const ouvintesChegada = [];         // chamados no fim de cada integra()
let anexos = [];                    // arquivos colados/arrastados/escolhidos esperando o Enter
let carregouUmaVez = false;         // a primeira página já chegou (ou falhou)
let demoAtividade = false;         // o tutorial mostra um exemplo da faixa de atividade

/* Cabeçalho, título da aba e campo de texto com o nome do agente. */
function pintaAvatar(el, a) {
  if (!el) return;
  const img = a.avatar_img || (/^https:\/\//i.test(a.avatar || '') ? a.avatar : '');
  el.innerHTML = img ? `<img src="${esc(img)}" alt="">` : esc(a.avatar || (a.nome || '?').slice(0, 1));
  el.style.background = a.cor || '#2f9e5e';
}
document.documentElement.style.setProperty('--accent', AGENTE.cor || '#2f9e5e');
document.title = AGENTE.nome + ' - ' + dsMarca.nome;
$('nomeAgente').textContent = AGENTE.nome;
pintaAvatar(avEl, AGENTE);
entrada.placeholder = 'Escrever para ' + AGENTE.nome;
if (EH_ADMIN) $('avisoAdmin').hidden = false;
if (!caps.microfone) document.documentElement.classList.add('sem-mic');
if (!caps.voz) document.documentElement.classList.add('sem-voz');

/* ── Texto de estado, faixas, utilidades ──────────────────────────────────── */
function setEstado(txt, ehErro) {
  estadoEl.textContent = txt;
  estadoEl.style.color = ehErro ? 'var(--cor-perigo)' : '';
  pintaAtividade();
}

/* ── Indicador "O agente está trabalhando · rodando um comando" ────────────
   O evento SSE "atividade" traz a foto de todos os agentes; aqui vale a deste.
   Fica numa faixa entre a última mensagem e o campo de digitar (#atividade) e
   aparece sempre que o agente trabalha e o stream está aberto; o #estado do
   cabeçalho segue contando o que o app faz (gravando, enviando, erro). A foto
   fica em window.atividadeFoto. */
const atividadeEl = $('atividade');
const atvNomeEl = atividadeEl && atividadeEl.querySelector('.atv-nome');
const atvSepEl = atividadeEl && atividadeEl.querySelector('.atv-sep');
const atvAcaoEl = atividadeEl && atividadeEl.querySelector('.atv-acao');
const atvPararEl = $('btnPararAgente');
window.atividadeFoto = null;
let atvDeslocaMs = 0;          // relógio do servidor menos o do aparelho
let atvDetalheAte = 0;         // até quando o toque mostra o detalhe no lugar do texto
let atvBase = null;            // a ação mostrada, pra fazer a troca com fade só quando ela muda
let atvFadeTimer = null;

function atvAgoraMs() { return Date.now() + atvDeslocaMs; }
function atvDuracao(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return s + ' s';
  const m = Math.floor(s / 60);
  return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
}
function atvHora(iso) {
  const t = Date.parse(iso || '');
  if (!isFinite(t)) return '';
  return new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit',
    timeZone: 'America/Sao_Paulo' }).replace(':', 'h');
}
/* {nome, acao, classe, titulo}: as duas metades da linha e o estilo */
function atvFrase(est) {
  const nome = AGENTE.nome;
  const ha = iso => { const t = Date.parse(iso || ''); return isFinite(t) ? atvDuracao(atvAgoraMs() - t) : null; };
  if (est.alerta === 'sem_login') {
    return { nome: nome + ' sem sinal: falta conectar a conta', acao: '', classe: 'atv-cinza',
             titulo: est.motivo || '' };
  }
  if (est.alerta === 'login_expirado') {
    const h = atvHora(est.expirou_em || est.desde);
    return { nome: nome + ' parado: o login expirou' + (h ? ' às ' + h : ''), acao: '', classe: 'atv-cinza',
             titulo: est.motivo || '' };
  }
  if (est.alerta === 'fila_travada') {
    return { nome: nome + ' sem receber mensagens', acao: est.motivo || '', classe: 'atv-alerta atv-travada', titulo: est.motivo || '' };
  }
  if (est.estado === 'sem_sinal') {
    const h = atvHora(est.ultimo_sinal);
    return { nome: nome + ' sem sinal' + (h ? ' desde ' + h : ''), acao: '', classe: 'atv-cinza',
             titulo: est.motivo || '' };
  }
  const d = ha(est.desde);
  if (est.alerta === 'permissao') {
    return { nome: nome + ' esperando a sua permissão', acao: est.detalhe ? est.detalhe.split('\n')[0].slice(0, 80) : '',
             classe: 'atv-alerta', titulo: est.detalhe || '' };
  }
  if (est.alerta === 'pergunta') {
    return { nome: nome + ' fez uma pergunta para você', acao: '', classe: 'atv-alerta', titulo: 'O agente abriu uma pergunta de escolha e está parado até ela ser respondida' };
  }
  if (est.alerta === 'ferramenta_longa') {
    return { nome: nome, acao: (est.detalhe || est.acao) + ' rodando' + (d ? ' há ' + d : ''), classe: 'atv-alerta',
             titulo: est.detalhe || '' };
  }
  if (est.alerta === 'sem_escrita') {
    const sem = ha(est.ultimo_sinal);
    return { nome: nome + ' sem escrever' + (sem ? ' há ' + sem : ''), acao: '', classe: 'atv-alerta',
             titulo: 'Sem nada escrito no registro da sessão' };
  }
  const longa = est.acao !== 'pensando' && est.desde &&
    atvAgoraMs() - Date.parse(est.desde) >= 60000;
  const oQue = est.detalhe || est.acao;
  return { nome: nome + ' está trabalhando',
           acao: oQue + (longa && d ? ', há ' + d : ''),
           base: oQue, classe: longa ? 'atv-longa' : '', titulo: est.detalhe || '' };
}
function pintaAtividade() {
  if (!atividadeEl || demoAtividade) return;
  const foto = window.atividadeFoto;
  const est = foto && foto.agentes ? foto.agentes[AGENTE.id] : null;
  // sem o stream aberto a foto está velha: não acusa trabalho
  const mostra = !!est && est.estado !== 'ocioso' && streamAberto;
  // sem sinal, sem login ou login vencido não é trabalho: o brilho azul da Tela fica apagado
  const trabalhando = mostra && est.estado !== 'sem_sinal' && est.alerta !== 'sem_login' && est.alerta !== 'login_expirado';
  if (window.DGConversaTela) window.DGConversaTela.avisaOcupado(trabalhando);
  if (atividadeEl.hidden === mostra) {
    // a faixa entra e sai do fluxo e a área de mensagens muda de altura: o
    // observador de rolagem (acima) mantém quem estava no fim no fim e quem lia lá em cima parado
    atividadeEl.hidden = !mostra;
  }
  if (!mostra) { atvBase = null; if (atvPararEl) atvPararEl.hidden = true; return; }
  const f = atvFrase(est);
  // Parar só quando está trabalhando de verdade: com permissão ou pergunta abertas já há botões próprios
  if (atvPararEl) atvPararEl.hidden = !(est.estado === 'trabalhando' && est.alerta !== 'permissao' && est.alerta !== 'pergunta');
  atividadeEl.className = f.classe;
  atividadeEl.title = f.titulo;
  if (Date.now() < atvDetalheAte) {
    // toque: o detalhe (ex.: "Bash: npm test, há 40 s") no lugar da linha
    const d = Date.parse(est.desde || '');
    const detalhe = est.detalhe || est.acao || est.motivo || f.nome;
    atvNomeEl.textContent = detalhe + (est.detalhe && isFinite(d) ? ', há ' + atvDuracao(atvAgoraMs() - d) : '');
    atvSepEl.hidden = true;
    atvAcaoEl.textContent = '';
    return;
  }
  atvNomeEl.textContent = f.nome;
  atvSepEl.hidden = !f.acao;
  const base = f.base || f.acao;
  if (atvBase !== null && atvBase !== base && f.acao) {
    // ação nova: some e volta em 150 ms. O texto só entra quando o fade-out acaba
    atvAcaoEl.classList.add('troca');
    clearTimeout(atvFadeTimer);
    atvFadeTimer = setTimeout(() => { pintaAtividade(); atvAcaoEl.classList.remove('troca'); }, 150);
    atvBase = base;
    return;
  }
  atvBase = base;
  atvAcaoEl.textContent = f.acao;
}
function integraAtividade(d) {
  if (!d || !d.agentes) return;
  if (typeof d.agora === 'number') atvDeslocaMs = d.agora * 1000 - Date.now();
  window.atividadeFoto = d;
  if (telaOciosa()) estadoOcioso();
  else pintaAtividade();
  lcSincroniza();
  leSincroniza();
  pcSincroniza();
  pqSincroniza();
  filaSincroniza();
}
if (atividadeEl) {
  atividadeEl.addEventListener('click', ev => {
    ev.stopPropagation();           // o #who em volta abre as mídias
    atvDetalheAte = Date.now() + 4000;
    pintaAtividade();
    setTimeout(pintaAtividade, 4100);
  });
  /* Botão Parar: um Esc na sessão do agente (POST /parar). Sem confirmação; reabilita depois de 3 s (a trava do runner). */
  if (atvPararEl) {
    atvPararEl.addEventListener('click', async ev => {
      ev.stopPropagation();         // não abre o detalhe da faixa nem as mídias
      if (atvPararEl.disabled || demoAtividade) return;
      atvPararEl.disabled = true;
      // Fica desabilitado até a resposta chegar E a trava de 3 s (ou a espera do 429) passar: nunca dois Esc em voo.
      const inicio = Date.now();
      let esperaMs = 3000;
      try {
        const d = await api(API + '/parar', { method: 'POST', body: {}, timeoutMs: 15000 });
        if (d && d.ok === true) mostraSempre(fAviso, d.mensagem || ('Mandei um Esc para ' + AGENTE.nome + '.'));
        else mostraSempre(fErro, 'A resposta do Parar de ' + AGENTE.nome + ' veio incompleta. Olhe a conversa antes de apertar de novo: dois Esc seguidos podem travar a sessão.');
      } catch (e) {
        const espere = e.dados && typeof e.dados.espere_s === 'number' ? e.dados.espere_s : null;
        if (e.status === 429 && espere !== null) esperaMs = Math.ceil(espere * 1000) + 100;
        // Sem status HTTP (rede, corte, prazo) ou 504 INCERTO: o Esc pode ter chegado; não diga que falhou.
        const reconhecido = ['MUITO_RAPIDO', 'NO_PTY', 'NAO_TRABALHANDO', 'COMPACTANDO', 'ESPERANDO_DECISAO', 'RESPOSTA_EM_ANDAMENTO', 'SO_O_DONO', 'RUNNER_FORA', 'RUNNER_ANTIGO', 'AGENTE_DE_OUTRO_RUNNER', 'RECUSADO'].includes(e.codigo);
        if (!e.status || (e.status === 504 && e.codigo === 'INCERTO') || (e.status >= 500 && !reconhecido)) mostraSempre(fErro, 'Não sei se o pedido de parar chegou a ' + AGENTE.nome + '. Olhe a conversa antes de apertar de novo.');
        else mostraSempre(fErro, 'Não consegui parar ' + AGENTE.nome + ': ' + e.message);
      } finally {
        // A trava de 3 s conta desde o clique; a espera do 429 conta desde a resposta.
        const atraso = esperaMs === 3000 ? Math.max(0, 3000 - (Date.now() - inicio)) : esperaMs;
        setTimeout(() => { atvPararEl.disabled = false; }, atraso);
      }
    });
  }
  /* "há 3 min" anda sozinho, sem evento: um timer local. */
  setInterval(() => {
    if (document.visibilityState !== 'visible' || !window.atividadeFoto) return;
    pintaAtividade();
  }, 15000);
}

/* ── Cartão "Conectar o seu Claude/Codex" ──────────────────────────────────
   Aparece no fim da conversa quando a foto de atividade traz alerta 'sem_login'
   (o agente não tem conta conectada) ou quando a pessoa envia "/login" no campo
   (nada disso vai ao agente). O runner faz o login de verdade; aqui só se mostra
   o passo a passo, se confere de 2 em 2 s e, ao conectar, se pede o "primeiro oi".
   O que cada estado mostra vem de login-cartao.js (parte pura, com teste).
   O código colado e o link nunca vão para console nem para log. */
const LC = window.DGLoginCartao;
const lcEl = $('loginCartao');
const lc = { aberto: false, manual: false, iniciado: false, demo: false, dispensado: false,
             carregando: false, ocupado: false, dados: null, erro: '', codigo: '', copiado: false,
             timer: null, conferindo: false, chave: '', fechaTimer: null, expirado: false };
const LOGIN_API = API + '/login';

function lcVisao() {
  return LC.visao(lc.dados, { iniciado: lc.iniciado, agente: AGENTE.nome });
}
function lcBotao(texto, classe, aoClicar) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'lc-btn ' + classe; b.textContent = texto;
  b.disabled = lc.ocupado;
  b.addEventListener('click', aoClicar);
  return b;
}
function lcEl_(tag, classe, texto) {
  const e = document.createElement(tag);
  if (classe) e.className = classe;
  if (texto != null) e.textContent = texto;
  return e;
}

function lcDesenha() {
  if (!lc.aberto) { lcEl.hidden = true; lc.chave = ''; return; }
  if (!LC) { mostraErro('O cartão de login não carregou. Recarregue a página.'); lcEl.hidden = true; return; }
  const v = lc.carregando
    ? { fase: 'carregando', provedor: LC.nomeProvedor(lc.dados && lc.dados.provedor), titulo: 'Conferindo a conta…', texto: '', passos: [], aviso: 'Conferindo a conta' }
    : lcVisao();
  const chave = JSON.stringify([v, lc.erro, lc.ocupado, lc.copiado]);
  if (chave === lc.chave && !lcEl.hidden) return;
  lc.chave = chave;
  const tinhaFoco = lcEl.contains(document.activeElement);
  const antes = document.getElementById('lcCodigo');
  if (antes) lc.codigo = antes.value;
  // o campo é refeito a cada desenho: sem devolver o foco a ele, o teclado fecha no meio da digitação
  const codigoFocado = !!antes && document.activeElement === antes;
  const selIni = codigoFocado ? antes.selectionStart : 0, selFim = codigoFocado ? antes.selectionEnd : 0;
  const abrindo = lcEl.hidden;

  const topo = lcEl_('div', 'lc-topo');
  const tit = lcEl_('b', 'lc-titulo', v.titulo);
  tit.id = 'lcTitulo';
  topo.append(tit);
  lcEl.setAttribute('aria-label', v.titulo);
  const corpo = [topo];
  if (v.texto) corpo.push(lcEl_('p', 'lc-texto', v.texto));
  if (v.passos && v.passos.length) {
    const ol = lcEl_('ol', 'lc-passos');
    for (const p of v.passos) ol.append(lcEl_('li', '', p));
    corpo.push(ol);
  }
  if (v.link) {
    const a = lcEl_('a', 'lc-btn lc-link', 'Abrir a página de login');
    a.href = v.link; a.target = '_blank'; a.rel = 'noopener noreferrer';
    corpo.push(a);
  }
  if (v.codigoDispositivo) {
    const linha = lcEl_('div', 'lc-disp');
    linha.append(lcEl_('code', 'lc-disp-cod', v.codigoDispositivo));
    linha.append(lcBotao(lc.copiado ? 'Copiado' : 'Copiar', 'lc-leve', () => lcCopia(v.codigoDispositivo)));
    corpo.push(linha);
  }
  if (v.campoCodigo) {
    const rot = lcEl_('label', 'lc-rotulo', 'Cole aqui o código que aparece no fim');
    rot.htmlFor = 'lcCodigo';
    const campo = document.createElement('input');
    campo.type = 'text'; campo.id = 'lcCodigo'; campo.className = 'lc-campo';
    campo.autocomplete = 'off'; campo.spellcheck = false; campo.value = lc.codigo;
    campo.setAttribute('autocapitalize', 'off');
    campo.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); lcEnviaCodigo(); } });
    campo.addEventListener('focus', () => lcTrazCampo(campo));
    const linha = lcEl_('div', 'lc-linha');
    linha.append(campo, lcBotao('Enviar código', 'lc-principal', lcEnviaCodigo));
    corpo.push(rot, linha);
  }
  if (lc.erro) {
    const e = lcEl_('p', 'lc-erro', lc.erro);
    e.setAttribute('role', 'alert');
    corpo.push(e);
  }
  const pe = lcEl_('div', 'lc-pe');
  if (v.botao) pe.append(lcBotao(lc.ocupado && v.fase === 'inicio' ? 'Conectando…' : v.botao, 'lc-principal', lcComeca));
  if (v.entrarDeNovo) pe.append(lcBotao('Entrar de novo', 'lc-leve', lcComeca));
  if (v.cancelar) pe.append(lcBotao('Cancelar', 'lc-leve', lcCancela));
  if (v.fechar) pe.append(lcBotao('Fechar', 'lc-leve', () => lcFecha(true)));
  if (pe.childElementCount) corpo.push(pe);
  const vivo = lcEl_('p', 'lc-vivo', v.aviso || '');
  vivo.setAttribute('aria-live', 'polite');
  corpo.push(vivo);

  lcEl.replaceChildren(...corpo);
  lcEl.hidden = false;
  if (abrindo) {
    // entrada leve (desligada em prefers-reduced-motion pelo CSS) e foco no botão principal
    lcEl.classList.remove('entra'); void lcEl.offsetWidth; lcEl.classList.add('entra');
    // só vai ao cartão quem o pediu (/login) ou já estava no fim; quem lê mais acima não é puxado
    if (lc.manual) rolagem.aoFim();
    // aberto sozinho, não rouba o foco de quem está digitando; pelo /login, vai para o botão
    if (!lc.demo && (lc.manual || !/^(INPUT|TEXTAREA)$/.test(document.activeElement ? document.activeElement.tagName : ''))) lcFoco();
  } else if (codigoFocado) {
    const novo = document.getElementById('lcCodigo');
    if (novo) {
      novo.focus({ preventScroll: true });
      try { novo.setSelectionRange(selIni, selFim); } catch (e) { console.warn('cartão de login: não restaurei o cursor:', e.message); }
    } else lcFoco();
  } else if (tinhaFoco && (!lcEl.contains(document.activeElement) || document.activeElement === lcEl)) lcFoco();
}

/* O campo do código fica no fim do #chat. No iPhone o teclado sobe DEPOIS do foco e encolhe a
   área visível, então o campo precisa ser trazido para a vista de novo quando isso acontece.
   A conta é feita só no #chat (scrollIntoView poderia deslocar a página inteira no iOS) e
   nunca anima, o que também vale para "Reduzir Movimento". */
function lcTrazCampo(campo) {
  const traz = () => {
    if (!campo.isConnected || document.activeElement !== campo || !chat.clientHeight) return;
    const alvo = campo.parentElement || campo;
    const r = alvo.getBoundingClientRect(), c = chat.getBoundingClientRect();
    if (r.bottom > c.bottom - 12) chat.scrollTop += r.bottom - c.bottom + 12;
    else if (r.top < c.top + 12) chat.scrollTop -= c.top + 12 - r.top;
    rolagem.captura();
  };
  const vv = window.visualViewport;
  const aoRedimensionar = () => setTimeout(traz, 120);
  if (vv) {
    vv.addEventListener('resize', aoRedimensionar);
    campo.addEventListener('blur', () => vv.removeEventListener('resize', aoRedimensionar), { once: true });
  }
  setTimeout(traz, 350);
}
function lcFoco() {
  const alvo = lcEl.querySelector('.lc-link, .lc-principal') || lcEl.querySelector('.lc-btn') || lcEl;
  try { alvo.focus({ preventScroll: true }); } catch (e) { /* elemento saiu do documento */ }
}

function lcPara() { if (lc.timer) { clearInterval(lc.timer); lc.timer = null; } }
function lcFecha(dispensar) {
  lcPara();
  clearTimeout(lc.fechaTimer);
  if (dispensar) lc.dispensado = true;
  Object.assign(lc, { aberto: false, manual: false, iniciado: false, demo: false, carregando: false,
                      ocupado: false, erro: '', codigo: '', copiado: false, expirado: false });
  const era = !lcEl.hidden;
  lcDesenha();
  if (era) estadoOcioso();
  leAoFecharCartao();
}
function lcEmAndamento() {
  const e = lc.dados && lc.dados.estado;
  return e === 'aguardando_link' || e === 'aguardando_codigo' || e === 'aguardando_navegador';
}
function lcAgenda() {
  if (lc.timer || !lc.aberto) return;
  lc.timer = setInterval(() => { if (document.visibilityState === 'visible') lcConfere(); }, 2000);
}

/* Lê o estado do login no runner. Erro de rede aparece no cartão e a conferência continua. */
async function lcConfere() {
  if (!lc.aberto || lc.conferindo || lc.demo) return;
  lc.conferindo = true;
  try {
    const d = await api(LOGIN_API, { timeoutMs: 15000 });
    if (!lc.aberto) return;
    lc.erro = '';
    const eraEmAndamento = lcEmAndamento();
    lc.dados = d;
    lc.carregando = false;
    if (lcEmAndamento()) { lc.iniciado = true; lcAgenda(); }
    else if (d.estado === 'concluido' && (lc.iniciado || eraEmAndamento)) { lc.iniciado = true; lcConcluiu(); }
    else if (!lc.iniciado || d.estado === 'falhou') lcPara();
    lcDesenha();
  } catch (e) {
    if (!lc.aberto) return;
    lc.carregando = false;
    lc.erro = 'Não consegui conferir o login: ' + e.message;
    lcDesenha();
  } finally { lc.conferindo = false; }
}

function lcConcluiu() {
  if (lc.fechaTimer) return;
  lcPara();
  leLoginConcluido();
  // O oi é pedido já: o servidor espera o agente subir (até 60 s) e entrega uma vez só. Com o login
  // EXPIRADO não há oi: o runner reinicia a mesma sessão e entrega o recado "login-reconectado".
  if (!lc.expirado) {
    api(LOGIN_API + '/oi', { method: 'POST', body: {}, timeoutMs: 75000 })
      .catch(e => mostraAviso('A conta foi conectada, mas não consegui pedir o oi do agente: ' + e.message + '. Escreva um oi na conversa.'));
  }
  lc.fechaTimer = setTimeout(() => { lc.fechaTimer = null; lcFecha(false); }, 1500);
}

async function lcComeca() {
  if (lc.ocupado) return;
  lc.ocupado = true; lc.erro = ''; lcDesenha();
  try {
    const d = await api(LOGIN_API, { method: 'POST', body: {}, timeoutMs: 20000 });
    lc.dados = d; lc.iniciado = true; lc.carregando = false;
    lcAgenda();
  } catch (e) {
    lc.erro = 'Não consegui começar o login: ' + e.message;
  } finally { lc.ocupado = false; lcDesenha(); }
}

async function lcEnviaCodigo() {
  if (lc.ocupado) return;
  const campo = document.getElementById('lcCodigo');
  const codigo = campo ? campo.value.trim() : '';
  if (!codigo) { lc.erro = 'Cole o código que a página mostrou no fim do login.'; lcDesenha(); if (campo) campo.focus(); return; }
  lc.codigo = codigo; lc.ocupado = true; lc.erro = ''; lcDesenha();
  try {
    await api(LOGIN_API + '/codigo', { method: 'POST', body: { codigo }, timeoutMs: 20000 });
    lc.codigo = '';
  } catch (e) {
    lc.erro = 'Não consegui enviar o código: ' + e.message;
  } finally { lc.ocupado = false; lcDesenha(); }
  if (!lc.erro) lcConfere();
}

async function lcCancela() {
  if (lc.ocupado) return;
  lc.ocupado = true; lc.erro = ''; lcDesenha();
  try {
    await api(LOGIN_API, { method: 'DELETE', timeoutMs: 20000 });
  } catch (e) {
    lc.ocupado = false;
    lc.erro = 'Não consegui cancelar o login: ' + e.message;
    lcDesenha();
    return;
  }
  lcFecha(true);
}

async function lcCopia(texto) {
  try {
    await navigator.clipboard.writeText(texto);
    lc.copiado = true; lc.erro = '';
    setTimeout(() => { lc.copiado = false; lcDesenha(); }, 2000);
  } catch (e) {
    lc.erro = 'Não consegui copiar sozinho (' + e.message + '). Toque no código, segure e escolha copiar.';
  }
  lcDesenha();
}

/* Abre o cartão. `manual`: veio do /login (fica mesmo com a conta conectada). */
let lcAvisouColab = false;
function lcAbre(manual, semConferir) {
  // Colaborador conecta a conta pela página Conectar conta (que confere no servidor se o agente está sem conta).
  // Aqui só avisa, uma vez, em vez de abrir o cartão do dono.
  if (window.DGPapel && window.DGPapel.colaborador) {
    if (!lcAvisouColab) { lcAvisouColab = true; mostraAviso('O agente ainda não tem uma conta de IA conectada. Você pode conectar a sua em Conectar conta, no menu. Se o login expirou e a conta não é sua, avise o dono do ' + dsMarca.nome + '.'); }
    return;
  }
  if (lc.aberto) { if (manual) { lc.manual = true; lc.dispensado = false; } lcDesenha(); return; }
  Object.assign(lc, { aberto: true, manual: !!manual, iniciado: false, erro: '', codigo: '', carregando: !semConferir,
                      dados: { estado: 'nenhum', provedor: AGENTE.provedor, precisa_login: !manual } });
  lcDesenha();
  if (!semConferir) lcConfere();
}

/* Chamado a cada foto de atividade: abre o cartão quando falta conta e o fecha quando a falta some. */
function lcSincroniza() {
  if (lc.demo) return;
  const est = window.atividadeFoto && window.atividadeFoto.agentes ? window.atividadeFoto.agentes[AGENTE.id] : null;
  const expirado = !!est && est.alerta === 'login_expirado';
  const semLogin = !!est && (est.alerta === 'sem_login' || expirado);
  if (!semLogin) lc.dispensado = false;
  if (expirado) lc.expirado = true;
  if (semLogin && !lc.aberto && !lc.dispensado) lcAbre(false);
  else if (!semLogin && lc.aberto && !lc.manual && !lc.iniciado) lcFecha(false);
}

/* O comando /login digitado no campo: abre o cartão e não manda nada ao agente. */
function lcInterceptaLogin(texto) {
  if (!LC || !LC.ehComandoLogin(texto)) return false;
  lcAbre(true);
  return true;
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') lcConfere(); });

/* ── Pop-up "Seu login do Claude expirou" ──────────────────────────────────
   A conta ESTAVA conectada e a credencial morreu (alerta 'login_expirado' da foto de atividade):
   o agente parou de responder e nada aparecia na conversa. Este <dialog> modal explica o que houve
   e oferece o caminho: reconectar (o cartão de login, que é levado para dentro do pop-up, em vez
   de reescrito), reiniciar a sessão (o Reiniciar do menu, com a mesma faixa de acompanhamento) ou
   "Agora não" (dispensa só ESTE incidente, guardado por agente + instante em sessionStorage; o
   cartão no fim da conversa continua). Depois do login o runner reinicia a MESMA sessão sozinho: o
   pop-up só espera o agente voltar. Quando decide e o que diz vem de login-expirado.js (com teste). */
const LE = window.DGLoginExpirado;
const leDlg = $('dlgLoginExpirado');
const le = { aberto: false, fase: 'aviso', est: null, erro: '', timer: null, concluiu: false, origemCartao: null };
const LE_DISPENSADOS = 'dgclaw-login-expirado-dispensados';
let reiniciaSessao = null;   // ligado pelo bloco "Reiniciar sessão do agente", mais abaixo

function leEstAtual() {
  return window.atividadeFoto && window.atividadeFoto.agentes ? window.atividadeFoto.agentes[AGENTE.id] || null : null;
}
function leDispensados() {
  try { return JSON.parse(sessionStorage.getItem(LE_DISPENSADOS) || '{}') || {}; }
  catch (e) { console.warn('pop-up de login: não consegui ler os incidentes dispensados (' + e.message + '); mostro o pop-up de novo.'); return {}; }
}
function leDispensa() {
  try { sessionStorage.setItem(LE_DISPENSADOS, JSON.stringify(LE.dispensar(leDispensados(), AGENTE.id, le.est || {}))); }
  catch (e) { console.warn('pop-up de login: não guardei o "Agora não" (' + e.message + '); ele volta se a página recarregar.'); }
}
function leTextos() {
  const est = le.est || leEstAtual() || {};
  return LE.textos({ nome: AGENTE.nome, provedor: est.provedor || AGENTE.provedor, expirouEm: est.expirou_em, motivo: le.erro });
}

function leDesenha() {
  if (!leDlg) return;
  const t = leTextos(), f = le.fase;
  $('leTit').textContent = f === 'pronto' ? t.pronto : t.titulo;
  const txt = $('leTxt');
  txt.textContent = t.corpo;
  txt.hidden = f !== 'aviso';
  $('leCartao').hidden = f !== 'cartao';
  const estado = $('leEstado');
  estado.textContent = f === 'reiniciando' ? t.reiniciando : f === 'pronto' ? t.pronto : '';
  estado.hidden = !estado.textContent;
  const erro = $('leErro');
  erro.textContent = f === 'nao_voltou' ? t.naoVoltou : le.erro;
  erro.hidden = !erro.textContent;
  const prim = $('lePrimario'), sec = $('leSecundario'), nao = $('leAgoraNao');
  prim.textContent = t.primario; sec.textContent = t.secundario;
  prim.hidden = f !== 'aviso';
  sec.hidden = !(f === 'aviso' || f === 'nao_voltou');
  nao.hidden = f === 'pronto';
  nao.textContent = f === 'aviso' || f === 'cartao' ? t.agoraNao : 'Fechar';
  $('leConectar').hidden = f === 'pronto';
}

/* O modal "Faça o login nos seus agentes" (modal-login.js) substitui este pop-up: se ele está aberto, ou se já
   abriu nesta carga da página, o pop-up não abre (nada de dois avisos sobre a mesma coisa). */
function leModalLoginAtivo() {
  const m = window.DGModalLogin;
  return !!m && (m.aberto() || m.abriuNestaCarga());
}
function leAbre() {
  if (!LE || !leDlg || le.aberto || leModalLoginAtivo()) return;
  le.est = leEstAtual();
  Object.assign(le, { aberto: true, fase: 'aviso', erro: '', concluiu: false });
  leDesenha();
  if (leDlg.showModal) leDlg.showModal(); else leDlg.setAttribute('open', '');
  try { $('lePrimario').focus({ preventScroll: true }); } catch (e) { console.warn('pop-up de login: não consegui pôr o foco no botão:', e.message); }
}

function leFecha(dispensar) {
  if (!le.aberto) return;
  clearTimeout(le.timer);
  if (dispensar) leDispensa();
  leDevolveCartao();
  le.aberto = false;
  if (leDlg.close) leDlg.close(); else leDlg.removeAttribute('open');
}

/* O cartão de login muda de lugar (do fim da conversa para dentro do pop-up) e volta depois. */
function leLevaCartao() {
  if (le.origemCartao || !lcEl) return;
  le.origemCartao = { pai: lcEl.parentNode, depois: lcEl.nextSibling };
  $('leCartao').appendChild(lcEl);
}
function leDevolveCartao() {
  const o = le.origemCartao;
  if (!o) return;
  le.origemCartao = null;
  o.pai.insertBefore(lcEl, o.depois && o.depois.parentNode === o.pai ? o.depois : null);
}

async function leReconectar() {
  le.erro = '';
  le.fase = 'cartao';
  le.concluiu = false;
  leLevaCartao();
  leDesenha();
  lc.expirado = true;
  if (!lc.aberto) lcAbre(false, true);
  else lcDesenha();
  await lcComeca();
}

/* O cartão fechou: ou o login terminou (segue para esperar a volta) ou a pessoa cancelou (volta à pergunta). */
function leAoFecharCartao() {
  if (!le.aberto || le.fase !== 'cartao') return;
  leDevolveCartao();
  if (le.concluiu) leComecaVolta();
  else { le.fase = 'aviso'; leDesenha(); try { $('lePrimario').focus({ preventScroll: true }); } catch (e) { /* o botão acabou de ser mostrado */ } }
}
function leLoginConcluido() {
  if (le.aberto && le.fase === 'cartao') le.concluiu = true;
}

/* Espera o agente voltar a responder. Reaproveita a mesma regra do Reiniciar (avaliaVolta). */
function leComecaVolta() {
  clearTimeout(le.timer);
  le.fase = 'reiniciando'; le.erro = '';
  leDesenha();
  const ini = Date.now();
  const marco = atvAgoraMs() / 1000;
  let vivas = 0, ultimoAgora = null;
  const olha = () => {
    if (!le.aberto || le.fase !== 'reiniciando') return;
    const v = PURO.avaliaVolta({ marco, ultimoAgora, vivas, foto: window.atividadeFoto, agenteId: AGENTE.id, streamAberto, decorridoMs: Date.now() - ini });
    vivas = v.vivas; ultimoAgora = v.ultimoAgora;
    if (v.acao === 'voltou') return lePronto();
    if (v.acao === 'login_expirado' || v.acao === 'sem_login') return leNaoVoltou(v.motivo || 'A conta continua sem login. Reconecte de novo.');
    if (v.acao === 'indeterminado') return leNaoVoltou('A tela não consegue confirmar a volta (conversa-puro.js não carregou). Recarregue a página.');
    if (Date.now() - ini > LE.PRAZO_VOLTA_MS) return leNaoVoltou('');
    le.timer = setTimeout(olha, 2000);
  };
  le.timer = setTimeout(olha, 2000);
}
function leNaoVoltou(motivo) {
  le.fase = 'nao_voltou'; le.erro = motivo;
  leDesenha();
  try { $('leSecundario').focus({ preventScroll: true }); } catch (e) { /* botão recém-mostrado */ }
}
function lePronto() {
  le.fase = 'pronto'; le.erro = '';
  leDesenha();
  le.timer = setTimeout(() => leFecha(false), LE.FECHA_PRONTO_MS);
}

function leReiniciar() {
  if (!reiniciaSessao) {
    le.erro = 'O botão de reiniciar não carregou nesta página. Recarregue a página ou use o menu da conversa, "Reiniciar a sessão".';
    leDesenha();
    return;
  }
  leFecha(true);
  reiniciaSessao();
}

/* A cada foto de atividade: abre quando o alerta aparece; com o alerta sumido (login feito pelo
   terminal, ou o runner reiniciou sozinho) passa a esperar o "voltou". */
function leSincroniza() {
  if (!LE || !leDlg) return;
  const est = leEstAtual();
  if (LE.expirado(est)) le.est = est;
  const d = LE.decisao({ aberto: le.aberto, fase: le.fase, agenteId: AGENTE.id, est, dispensados: leDispensados() });
  if (d === 'abrir') leAbre();
  else if (d === 'aguardar_volta') { leDevolveCartao(); leComecaVolta(); }
}

/* Mensagem recusada com LOGIN_EXPIRADO: a pessoa acabou de tentar falar, então abre mesmo se dispensou. */
function leAbreAoRecusar() {
  if (!LE || !leDlg) { mostraErro('O login da conta expirou, mas o pop-up de reconectar não carregou. Recarregue a página e use o cartão de login.'); return; }
  const est = leEstAtual();
  if (le.aberto) return;
  if (est && LE.expirado(est)) { lc.expirado = true; }
  if (leModalLoginAtivo()) { mostraErro('O login da conta expirou. Reconecte pelo cartão de login no fim da conversa ou pela página Conectar conta, no menu.'); return; }
  leAbre();
}

// o modal de login abriu depois do pop-up: ele toma o lugar do pop-up, que fecha sem dispensar nada
document.addEventListener('dgmodallogin:abriu', () => leFecha(false));

if (leDlg && LE) {
  $('lePrimario').onclick = () => { leReconectar(); };
  $('leSecundario').onclick = leReiniciar;
  $('leAgoraNao').onclick = () => leFecha(true);
  leDlg.addEventListener('cancel', ev => { ev.preventDefault(); leFecha(true); });
} else {
  console.warn('pop-up de login expirado: ' + (!LE ? 'login-expirado.js não carregou' : 'falta #dlgLoginExpirado na página') + '. O cartão de login no fim da conversa continua funcionando.');
}

/* ── Cartão "O agente está esperando a sua permissão" ─────────────────────
   Aparece quando a foto de atividade traz alerta 'permissao' (o runner está em waiting_input).
   Mostra o que o agente quer fazer (o último comando sem resultado no transcript, calculado no
   servidor) e dois botões. A decisão vai para POST /permissao, que confere no runner que o agente
   ainda espera. O cartão some sozinho quando o estado sai de waiting_input. */
const TR = window.DGTrilha;
const pcEl = $('permCartao');
const pc = { aberto: false, ocupado: false, decidido: '', erro: '', chave: '', id: '', pedidoId: '' };

function pcSincroniza() {
  if (!pcEl || !TR) return;
  const est = window.atividadeFoto && window.atividadeFoto.agentes ? window.atividadeFoto.agentes[AGENTE.id] : null;
  const pede = !!est && est.alerta === 'permissao' && streamAberto;
  if (!pede) {
    if (pc.aberto) { Object.assign(pc, { aberto: false, ocupado: false, decidido: '', erro: '', chave: '' }); pcEl.hidden = true; }
    return;
  }
  // Dois pedidos em fila: o segundo chega com o cartão aberto e não pode herdar a decisão do primeiro.
  const pedidoId = est.pedido_id || '';
  if (pc.aberto && pedidoId !== pc.pedidoId) { pc.decidido = ''; pc.erro = ''; }
  pc.pedidoId = pedidoId;
  const chave = JSON.stringify([est.desde, est.permissao, est.sem_pedido, pedidoId, pc.ocupado, pc.decidido, pc.erro]);
  if (pc.aberto && chave === pc.chave) return;
  const novo = !pc.aberto;
  if (novo) { pc.decidido = ''; pc.erro = ''; }
  pc.aberto = true;
  pc.chave = JSON.stringify([est.desde, est.permissao, est.sem_pedido, pedidoId, pc.ocupado, pc.decidido, pc.erro]);
  pcDesenha(est.permissao, novo, est.sem_pedido);
}

function pcDesenha(pedido, abrindo, semPedido) {
  // O id do tool_use que a tela mostra vai junto da decisão: o runner recusa se o pedido de agora for outro.
  pc.id = (pedido && typeof pedido.id === 'string') ? pedido.id : '';
  const filho = (tag, classe, texto) => {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto != null) e.textContent = texto;
    return e;
  };
  pcEl.textContent = '';
  pcEl.appendChild(filho('strong', 'pc-titulo', 'O agente está esperando a sua permissão'));
  // Sem o id, o pedido não é comprovadamente dele (ou não dá para mostrar): o colaborador só espera.
  if (COLAB && !pc.id) {
    pcEl.appendChild(filho('p', 'pc-texto', 'Peça ao dono para responder.'));
    pcMostra(abrindo);
    return;
  }
  // Sem pedido identificado não há o que aprovar: o dono só nega.
  if (semPedido) {
    pcEl.appendChild(filho('p', 'pc-texto', AGENTE.nome + ' parou num pedido de permissão que o painel não conseguiu identificar. Você pode negar: ele segue e pode pedir de novo.'));
  } else {
    pcEl.appendChild(filho('p', 'pc-texto', AGENTE.nome + ' quer fazer isto e parou até você decidir:'));
    pcEl.appendChild(filho('pre', 'pc-pedido', TR.descricaoPedido(pedido)));
    // a mesma linha de comando apaga coisas diferentes conforme a pasta
    if (pedido && pedido.pasta) pcEl.appendChild(filho('p', 'pc-pasta', 'Pasta: ' + pedido.pasta));
  }
  if (pc.erro) pcEl.appendChild(filho('p', 'pc-erro', pc.erro));
  const linha = filho('div', 'pc-botoes');
  const botao = (texto, classe, decisao) => {
    const b = filho('button', 'pc-btn ' + classe, texto);
    b.type = 'button';
    b.disabled = pc.ocupado || !!pc.decidido;
    b.addEventListener('click', () => pcDecide(decisao));
    return b;
  };
  if (!semPedido) linha.appendChild(botao('Aprovar', 'pc-aprova', 'aprovar'));
  linha.appendChild(botao('Negar', 'pc-nega', 'negar'));
  pcEl.appendChild(linha);
  const msg = pc.decidido ? (pc.decidido === 'aprovar' ? 'Aprovado. Aguardando o agente continuar…' : 'Negado. Aguardando o agente continuar…')
    : (pc.ocupado ? 'Enviando a sua decisão…' : '');
  const vivo = filho('p', 'pc-status', msg);
  vivo.setAttribute('role', 'status');
  pcEl.appendChild(vivo);
  pcMostra(abrindo);
}

function pcMostra(abrindo) {
  pcEl.hidden = false;
  if (abrindo) pcEl.classList.add('entra');
  else pcEl.classList.remove('entra');
}

async function pcDecide(decisao) {
  if (pc.ocupado || pc.decidido) return;
  if (NA_TELA) { mostraSempre(fAviso, 'Responda a esse pedido de permissão na conversa principal do agente, fora da Tela.'); return; }
  pc.ocupado = true; pc.erro = '';
  // o que está desenhado no clique: o redesenho abaixo já pode trazer outro pedido
  const alvo = pc.pedidoId;
  const corpo = Object.assign({ decisao }, pc.id && { tool_use_id: pc.id }, alvo && { pedido_id: alvo });
  pcSincroniza();
  try {
    await api(API + '/permissao', { method: 'POST', body: corpo, timeoutMs: 20000 });
    if (pc.pedidoId === alvo) pc.decidido = decisao;
  } catch (e) {
    if (pc.pedidoId === alvo) pc.erro = 'Não consegui enviar a decisão: ' + e.message;
  } finally {
    pc.ocupado = false;
    pcSincroniza();
  }
}

/* ── Cartão "O agente fez uma pergunta de escolha" ───────────────────────
   Aparece quando a foto de atividade traz alerta 'pergunta' (o agente chamou AskUserQuestion e a tela dele espera
   a resposta). Com `pergunta` na foto desenha as escolhas (única: botões de rádio + "Outra resposta"; múltipla:
   caixinhas) e manda POST /pergunta com o tool_use_id; o servidor digita as teclas no terminal. Sem `pergunta`
   (formato que o servidor não conseguiu ler) o cartão só manda a pessoa para o terminal na aba Sessões.
   As escolhas ficam em `pq` e os eventos mexem no DOM direto: a foto chega a cada poucos segundos e redesenhar
   apagaria o que a pessoa está digitando. */
const pqEl = $('perguntaCartao');
const pq = { aberto: false, ocupado: false, feito: '', erro: '', noTerminal: false, id: '', chave: '', sel: [], texto: [], btnEnvia: null };

function pqReinicia() {
  Object.assign(pq, { aberto: false, ocupado: false, feito: '', erro: '', id: '', chave: '', sel: [], texto: [], btnEnvia: null });
  if (pqEl) { pqEl.hidden = true; pqEl.textContent = ''; }
}

function pqSincroniza() {
  if (!pqEl) return;
  const est = window.atividadeFoto && window.atividadeFoto.agentes ? window.atividadeFoto.agentes[AGENTE.id] : null;
  const pede = !!est && est.alerta === 'pergunta' && streamAberto;
  if (!pede) { if (pq.aberto) pqReinicia(); return; }
  const perg = est.pergunta || null;
  const id = perg ? perg.id : '';
  if (pq.aberto && pq.id !== id) pqReinicia();   // outra pergunta no lugar da anterior: começa limpo
  const chave = JSON.stringify([est.desde, id, pq.ocupado, pq.feito, pq.erro, pq.noTerminal]);
  if (pq.aberto && chave === pq.chave) return;
  const novo = !pq.aberto;
  if (novo) {
    pq.id = id; pq.feito = ''; pq.erro = ''; pq.noTerminal = false;
    pq.sel = perg ? perg.perguntas.map(q => (q.multipla ? [] : null)) : [];
    pq.texto = perg ? perg.perguntas.map(() => '') : [];
  }
  pq.aberto = true;
  pq.chave = chave;
  pqDesenha(perg, novo);
}

/* Cada pergunta tem uma resposta quando: múltipla com pelo menos uma caixinha; única com opção ou texto. */
function pqCompleto(perg) {
  return perg.perguntas.every((q, i) => (q.multipla ? pq.sel[i].length > 0 : (pq.sel[i] != null || pq.texto[i].trim() !== '')));
}

function pqDesenha(perg, abrindo) {
  const filho = (tag, classe, texto) => {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto != null) e.textContent = texto;
    return e;
  };
  const travado = pq.ocupado || !!pq.feito;
  pqEl.textContent = '';
  pqEl.appendChild(filho('strong', 'pc-titulo', AGENTE.nome + ' fez uma pergunta para você'));
  if (!perg) {
    pqEl.appendChild(filho('p', 'pc-texto', 'Não consegui ler a pergunta para mostrar as escolhas aqui. Responda pelo terminal do agente, na aba Sessões.'));
    const sess = $('btnSessoes');
    if (sess && !sess.hidden && sess.getAttribute('href') && sess.getAttribute('href') !== '#') {
      const a = filho('a', 'pc-btn pc-nega pq-link', 'Abrir a aba Sessões');
      a.href = sess.getAttribute('href');
      pqEl.appendChild(a);
    }
    pqEl.hidden = false;
    pqEl.classList.toggle('entra', !!abrindo);
    return;
  }
  pqEl.appendChild(filho('p', 'pc-texto', 'Ele parou até você responder. Mensagens enviadas pelo chat ficam bloqueadas enquanto isso.'));
  const atualizaEnvio = () => { if (pq.btnEnvia) pq.btnEnvia.disabled = travado || !pqCompleto(perg); };
  perg.perguntas.forEach((q, i) => {
    const caixa = filho('fieldset', 'pq-bloco');
    caixa.disabled = travado;
    const leg = filho('legend', 'pq-pergunta');
    if (q.cabecalho) leg.appendChild(filho('span', 'pq-cabecalho', q.cabecalho));
    leg.appendChild(document.createTextNode(q.pergunta));
    caixa.appendChild(leg);
    const campoTexto = q.multipla ? null : filho('input', 'pq-texto');
    q.opcoes.forEach((o, k) => {
      const num = k + 1;
      const rot = filho('label', 'pq-opcao');
      const inp = document.createElement('input');
      inp.type = q.multipla ? 'checkbox' : 'radio';
      inp.name = 'pq-' + i;
      inp.checked = q.multipla ? pq.sel[i].includes(num) : pq.sel[i] === num;
      inp.addEventListener('change', () => {
        if (q.multipla) {
          pq.sel[i] = inp.checked ? pq.sel[i].concat(num).sort((a, b) => a - b) : pq.sel[i].filter(x => x !== num);
        } else {
          pq.sel[i] = num; pq.texto[i] = ''; campoTexto.value = '';
        }
        atualizaEnvio();
      });
      rot.appendChild(inp);
      const txt = filho('span', 'pq-rotulo');
      txt.appendChild(filho('span', 'pq-nome', o.rotulo));
      if (o.descricao) txt.appendChild(filho('span', 'pq-desc', o.descricao));
      rot.appendChild(txt);
      caixa.appendChild(rot);
    });
    if (campoTexto) {
      campoTexto.type = 'text';
      campoTexto.maxLength = 2000;
      campoTexto.placeholder = 'Outra resposta (escreva em uma linha)';
      campoTexto.setAttribute('aria-label', 'Outra resposta para a pergunta ' + (i + 1));
      campoTexto.value = pq.texto[i];
      campoTexto.addEventListener('input', () => {
        pq.texto[i] = campoTexto.value;
        if (campoTexto.value.trim()) {
          pq.sel[i] = null;
          for (const r of caixa.querySelectorAll('input[type=radio]')) r.checked = false;
        }
        atualizaEnvio();
      });
      caixa.appendChild(campoTexto);
    }
    pqEl.appendChild(caixa);
  });
  if (pq.erro) pqEl.appendChild(filho('p', 'pc-erro', pq.erro));
  if (pq.noTerminal) {
    const sess = $('btnSessoes');
    if (sess && !sess.hidden && sess.getAttribute('href') && sess.getAttribute('href') !== '#') {
      const a = filho('a', 'pc-btn pc-nega pq-link', 'Abrir a aba Sessões');
      a.href = sess.getAttribute('href');
      pqEl.appendChild(a);
    }
  }
  const linha = filho('div', 'pc-botoes');
  const envia = filho('button', 'pc-btn pc-aprova', 'Enviar resposta');
  envia.type = 'button';
  envia.addEventListener('click', () => pqEnvia(perg, false));
  const cancela = filho('button', 'pc-btn pc-nega', 'Cancelar pergunta');
  cancela.type = 'button';
  cancela.disabled = travado;
  cancela.addEventListener('click', () => pqEnvia(perg, true));
  pq.btnEnvia = envia;
  linha.appendChild(envia);
  linha.appendChild(cancela);
  pqEl.appendChild(linha);
  atualizaEnvio();
  const msg = pq.feito === 'cancelada' ? 'Pergunta cancelada. Aguardando o agente continuar…'
    : pq.feito ? 'Resposta enviada. Aguardando o agente continuar…'
    : (pq.ocupado ? 'Enviando a sua resposta (leva alguns segundos)…' : '');
  const vivo = filho('p', 'pc-status', msg);
  vivo.setAttribute('role', 'status');
  pqEl.appendChild(vivo);
  pqEl.hidden = false;
  pqEl.classList.toggle('entra', !!abrindo);
}

async function pqEnvia(perg, cancelar) {
  if (pq.ocupado || pq.feito) return;
  if (NA_TELA) { mostraSempre(fAviso, 'Responda a essa pergunta na conversa principal do agente, fora da Tela.'); return; }
  if (!cancelar && !pqCompleto(perg)) return;
  const body = cancelar ? { tool_use_id: pq.id, cancelar: true } : {
    tool_use_id: pq.id,
    respostas: perg.perguntas.map((q, i) => (q.multipla ? { opcoes: pq.sel[i] }
      : pq.sel[i] != null ? { opcao: pq.sel[i] } : { texto: pq.texto[i].trim() })),
  };
  pq.ocupado = true; pq.erro = ''; pq.noTerminal = false;
  pqSincroniza();
  try {
    // o servidor espera ~350 ms entre as teclas; várias perguntas somam alguns segundos
    await api(API + '/pergunta', { method: 'POST', body, timeoutMs: 45000 });
    pq.feito = cancelar ? 'cancelada' : 'respondida';
  } catch (e) {
    pq.erro = 'Não consegui ' + (cancelar ? 'cancelar' : 'enviar') + ' a resposta: ' + e.message;
    // Terminal já mexeu na pergunta: o chat não pode mais responder, só o terminal.
    pq.noTerminal = e.codigo === 'PERGUNTA_JA_MEXIDA';
    if (pq.noTerminal && e.dados && e.dados.howToFix) pq.erro += ' ' + e.dados.howToFix;
  } finally {
    pq.ocupado = false;
    pq.chave = '';   // força o redesenho com o resultado
    pqSincroniza();
  }
}

/* Aviso de fila no balão: a mensagem foi entregue ao runner mas o agente ainda não a leu. Quem manda é o runner
   (lista `na_fila` da atividade): o aviso fica até a mensagem sair de lá, e uma mensagem que está na fila e não tem
   balão nesta página (a página foi recarregada, ou o envio veio de outro aparelho) ganha um. Runner que não informa
   a fila cai na regra antiga: o aviso some quando o agente fica ocioso. */
function filaSincroniza() {
  let mudou = false;
  const est = window.atividadeFoto && window.atividadeFoto.agentes ? window.atividadeFoto.agentes[AGENTE.id] : null;
  // lista cortada pelo servidor (muitas mensagens na fila): ausência nela não prova que a mensagem saiu
  const lista = est && Array.isArray(est.na_fila) ? est.na_fila : null;
  const completa = !(est && est.na_fila_parcial);   // lista parcial: presença vale, ausência não prova nada
  if (lista) {
    const ids = new Set(lista.map(x => x.msg).filter(Boolean));
    for (const p of pendentes) {
      // lista atrasada (o runner ainda não tinha a mensagem quando foi consultado) não apaga o aviso: 6 s de folga
      if (completa && p.fila && p.msgId && !ids.has(p.msgId) && atvAgoraMs() - (p.filaEm || 0) > 6000) { p.fila = null; mudou = true; }
      else if (!p.fila && p.msgId && ids.has(p.msgId) && p.estado === 'enviada') { p.fila = 'resposta'; mudou = true; }
    }
    // balão que só existia por causa da fila (reconstruído do servidor) sai quando a mensagem sai dela: a cópia
    // de verdade já está chegando na thread
    const antes = pendentes.length;
    if (completa) pendentes = pendentes.filter(p => !(p.daFila && p.msgId && !ids.has(p.msgId) && atvAgoraMs() - (p.filaEm || 0) > 6000));
    if (pendentes.length !== antes) mudou = true;
    // o evento da fila chegou antes da resposta do envio: o balão reconstruído cede ao otimista
    const ids2 = new Set(pendentes.filter(p => !p.daFila && p.msgId).map(p => p.msgId));
    const antes2 = pendentes.length;
    pendentes = pendentes.filter(p => !(p.daFila && ids2.has(p.msgId)));
    if (pendentes.length !== antes2) mudou = true;
    for (const x of lista) {
      if (!x.msg || pendentes.some(p => p.msgId === x.msg)) continue;
      const quando = new Date(x.em);
      const horaItem = quando.toTimeString().slice(0, 5);
      pendentes.push({
        n: ++seqPendente, texto: x.texto || ('Mensagem enviada às ' + horaItem + ' ainda na fila. O texto não está disponível nesta tela agora.'), estado: 'enviada', erro: null, cid: novoClienteId(),
        criadoEm: x.em, epLocal: x.em / 1000, ep: x.em / 1000 - 2, tentativa: 1,
        hhmm: quando.toTimeString().slice(0, 5), dia: quando.toLocaleDateString('pt-BR'),
        fila: 'resposta', filaEm: x.em, msgId: x.msg, daFila: true,
      });
      mudou = true;
    }
    // comando sem id (ex.: /context): com a fila vazia, o aviso sai depois da folga
    if (completa && !lista.length) for (const p of pendentes) {
      if (p.fila && !p.msgId && atvAgoraMs() - (p.filaEm || 0) > 6000) { p.fila = null; mudou = true; }
    }
    for (const p of pendentes) {
      if (!p.fila || !p.msgId) continue;
      const x = lista.find(y => y.msg === p.msgId);
      if (x && p.filaEm !== x.em) { p.filaEm = x.em; mudou = true; }
    }
  }
  for (const p of pendentes) {
    if (!p.fila) continue;
    // runner sem a lista: agente ocioso e a cópia ainda não apareceu, o aviso já não vale
    if (!lista && est && est.estado === 'ocioso') { p.fila = null; mudou = true; }
    else mudou = true;   // o tempo de espera no balão anda sozinho
  }
  // balão ainda dentro da folga: olha de novo quando ela acabar (o servidor não repete uma atividade idêntica)
  if (!filaReavalia && pendentes.some(p => p.fila && p.msgId && atvAgoraMs() - (p.filaEm || 0) <= 6000)) {
    filaReavalia = setTimeout(() => { filaReavalia = null; filaSincroniza(); }, 6500);
  }
  if (mudou) render();
}
let filaReavalia = null;

/* O estado de descanso da tela depende do stream: sem ele as mensagens novas
   não chegam sozinhas, e a pessoa precisa ler isso (sem animação nenhuma). */
const ESTADOS_CONEXAO = ['pronto', 'conectando…', 'reconectando…', 'conferindo agente…', 'agente sem sinal', 'esperando a sua permissão', 'esperando a sua resposta', 'sem receber mensagens'];
function estadoOcioso() {
  if (!streamAberto) return setEstado(jaConectou ? 'reconectando…' : 'conectando…');
  const est = window.atividadeFoto?.agentes?.[AGENTE.id];
  if (!est) return setEstado('conferindo agente…');
  if (est.alerta === 'permissao') return setEstado('esperando a sua permissão');
  if (est.alerta === 'pergunta') return setEstado('esperando a sua resposta');
  if (est.alerta === 'fila_travada') return setEstado('sem receber mensagens', true);
  setEstado(est.estado === 'sem_sinal' ? 'agente sem sinal' : 'pronto', est.estado === 'sem_sinal');
}

/* Ociosa = nada do ciclo em curso. Os estados de trabalho terminam em
   reticências ("gravando…", "esperando o agente…", "transcrevendo…") ou em
   porcentagem ("enviando 40%"); os de conexão também têm reticências, por isso
   entram como exceção. Assim o "reconectando…" nunca pisa num estado de trabalho. */
function telaOciosa() {
  if (gravando || esperando || falando) return false;
  const t = estadoEl.textContent;
  return ESTADOS_CONEXAO.includes(t) || !/(…|%)$/.test(t);
}

function faixa(el, txt) {
  el.classList.remove('ok');
  // botões de uma faixa anterior (ex.: "Tentar de novo") não valem pro texto novo
  const acoes = el.querySelector('.acoes');
  if (acoes) acoes.remove();
  el.querySelector('.txt').textContent = txt || '';
  el.classList.toggle('aparece', !!txt);
  respiroDasFaixas();
}

/* As faixas flutuam sobre o fim da thread e escondiam o balão de baixo (no
   celular, o botão "reenviar" ficava embaixo da faixa de erro). O #wrap ganha
   um respiro do tamanho das faixas visíveis, e a thread desce junto se já
   estava no fim. */
function respiroDasFaixas() {
  let altura = 0;
  for (const f of [fErro, fAviso]) {
    if (f.classList.contains('aparece')) altura += f.offsetHeight + 8;
  }
  // a faixa do áudio pendente (05/10/2026) fica em cima das outras duas
  const fa = document.getElementById('faixaAudio');
  if (fa) {
    fa.style.bottom = '';
    if (fa.classList.contains('aparece')) {
      let topo = Infinity;
      for (const f of [fErro, fAviso]) {
        if (f.classList.contains('aparece')) topo = Math.min(topo, f.getBoundingClientRect().top);
      }
      if (topo !== Infinity) fa.style.bottom = Math.round(window.innerHeight - topo + 8) + 'px';
      altura += fa.offsetHeight + 8;
    }
  }
  wrap.style.paddingBottom = altura ? altura + 'px' : '';
  posicionaSeta();
}
const mostraErro = t => faixa(fErro, t);
fErro.querySelector('.x').onclick = () => faixa(fErro, '');

/* Aviso amarelo fechado no X descansa 48 h (a cota de voz voltava toda hora). Passou o prazo
   e o problema continua, ele volta. Sem localStorage, o aviso só deixa de ser silenciado.
   Não confundir com fechaAviso, que é outra coisa. */
const CHAVE_DESCANSO = 'dgclaw:avisos-fechados';
function avisosFechados() {
  try { return JSON.parse(localStorage.getItem(CHAVE_DESCANSO) || '{}') || {}; }
  catch (e) { return {}; }
}
function fechaFaixaAviso() {
  const t = fAviso.querySelector('.txt').textContent;
  if (t) {
    try { localStorage.setItem(CHAVE_DESCANSO, JSON.stringify(PURO.registraFechamento(avisosFechados(), t, Date.now()))); }
    catch (e) { console.warn('aviso: não consegui guardar o fechamento (' + e.message + ')'); }
  }
  faixa(fAviso, '');
}
/* Resultado de uma ação do dono (ex.: Parar): sempre aparece, sem passar pelo histórico de avisos dispensados. */
const mostraSempre = (el, t) => faixa(el, t);
/* Conversa ao lado da Tela: decidido pela própria URL, não pelo módulo conversa-tela.js. Se a URL é de Tela e o
   módulo não carregou, o envio é bloqueado em vez de sair como conversa normal (sem tela="1" no envelope). */
const NA_TELA = window.self !== window.top && (q => q.get('embutida') === '1' && q.get('contexto') === 'tela')(new URLSearchParams(location.search));
const LIMITE_ENVIO_TELA_MS = 60000;
/* Vale para todo envio da conversa ao lado da Tela (campo, anexos, voz). `gestoEm` é o instante do gesto do dono
   (Enter, seta, enviar a gravação) que originou ESTE item, guardado no próprio item: o dono pode ter mudado de
   página enquanto o envio esperava, e um gesto de outro item não renova o prazo deste. */
function bloqueioDaTela(gestoEm) {
  if (!NA_TELA) return false;
  if (!window.DGConversaTela) {
    mostraSempre(fAviso, 'A conversa da Tela não carregou por completo. Recarregue a página.');
    return true;
  }
  if (Date.now() - (gestoEm || 0) > LIMITE_ENVIO_TELA_MS) {
    mostraSempre(fAviso, 'O envio demorou. Confira a página na Tela e envie de novo.');
    return true;
  }
  return false;
}
const mostraAviso = t => {
  if (t && PURO.avisoDescansando(avisosFechados(), t, Date.now())) return;
  faixa(fAviso, t);
};
fAviso.querySelector('.x').onclick = fechaFaixaAviso;

/* Avisos que vêm da thread (ex.: "Nenhum transcript...") valem enquanto o
   servidor manda. Lista vazia limpa a faixa, mas só se o que está nela é o aviso
   da thread: aviso de TTS ou de cota fica. O mesmo aviso repetido não reabre a
   faixa que foi fechada no X. */
function trataAvisosThread(avisos) {
  if (!Array.isArray(avisos)) return;
  if (avisos.length) {
    if (avisos[0] !== avisoThread) { avisoThread = avisos[0]; mostraAviso(avisoThread); }
    return;
  }
  if (avisoThread !== null && fAviso.querySelector('.txt').textContent === avisoThread) {
    mostraAviso('');
  }
  avisoThread = null;
}

/* Link na mensagem. O ponto, a vírgula ou o parêntese que fecham a frase não
   são do endereço: antes entravam no link e ele abria quebrado ("...mc83T.").
   Parêntese só fica se abriu dentro da própria URL (Wikipédia). Roda sobre
   texto já escapado, por isso o &quot; é tratado como uma aspa só. */
const linkify = s => s.replace(/https?:\/\/[^\s<]+/g, url => {
  let fim = '';
  for (;;) {
    if (url.endsWith('&quot;')) { fim = '&quot;' + fim; url = url.slice(0, -6); continue; }
    const c = url.slice(-1);
    if (!/[.,;:!?'\])}*_]/.test(c)) break;
    if (c === ')' && url.split('(').length > url.split(')').length - 1) break;
    fim = c + fim;
    url = url.slice(0, -1);
  }
  if (/^https?:\/\/$/.test(url)) return url + fim;
  return `<a href="${url}" target="_blank" rel="noopener">${url}</a>${fim}`;
});

/* Formatação em texto simples: **x** vira negrito, e o formato markdownv2 usa *x*, _x_ e
   `x`.
   Tudo é escapado ANTES: o que vira tag aqui é só o que eu mesmo escrevo.
   O `código` vale em qualquer formato. */
function formata(htmlSeguro, fmt) {
  let s = htmlSeguro.replace(/\*\*([^*\n][^*]*?)\*\*/g, '<b>$1</b>')
    // [texto](url): o linkify já fez o <a> da url, aqui ele ganha o texto
    .replace(/\[([^\]\n]+)\]\((<a href="([^"]+)"[^>]*>[^<]*<\/a>)\)/g,
             '<a href="$3" target="_blank" rel="noopener">$1</a>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>');
  if (fmt === 'markdownv2') {
    s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<b>$2</b>')
         .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/g, '$1<i>$2</i>')
         .replace(/\\([_*\[\]()~`>#+\-=|{}.!\\])/g, '$1');
  }
  return s;
}

const ICONE_COPIAR = '<svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">' +
  '<rect x="8" y="8" width="12" height="12" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/>' +
  '<path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" fill="none" ' +
  'stroke="currentColor" stroke-width="2"/></svg>';

function textoEmParagrafos(txt, fmt) {
  return txt.split(/\n[ \t]*\n+/).filter(p => p.trim() !== '')
    .map(p => `<div class="p">${formata(linkify(esc(p.trim())), fmt)}</div>`).join('');
}

/* ```bloco``` vira a "caixa de texto" com fundo mais escuro e o botão de
   copiar: o agente põe ali o texto pronto pra colar em outro
   lugar, e um toque copia só ele, sem a introdução. Separado ANTES dos
   parágrafos, porque bloco com linha em branco no meio se partia em dois. */
function paragrafos(txt, fmt, resumo) {
  const partes = String(txt).split('```');
  let html = '';
  for (let i = 0; i < partes.length; i++) {
    const fechado = i % 2 === 1 && i < partes.length - 1;
    if (!fechado) {
      // ``` sem par fica como texto, com as crases
      const t = i % 2 === 1 ? '```' + partes[i] : partes[i];
      html += textoEmParagrafos(t, fmt);
      continue;
    }
    // ```dgcofre: campo de senha (campo-cofre.js); nome inválido cai no bloco normal
    const cofre = window.campoCofre && window.campoCofre.blocoParaHtml(partes[i], txt);
    // na lista de resultados não há campo de senha ativo: só na conversa
    if (cofre) { html += resumo ? '<div class="p">Pedido de senha ou chave: abra a mensagem na conversa para preencher.</div>' : cofre; continue; }
    let cod = partes[i].replace(/^[A-Za-z0-9_+.-]{1,20}\n/, '')
                         .replace(/^\n+/, '').replace(/\s+$/, '');
    // no MarkdownV2, dentro do bloco só a crase e a barra vêm escapadas
    if (fmt === 'markdownv2') cod = cod.replace(/\\([`\\])/g, '$1');
    if (!cod) continue;
    html += `<div class="cod"><button type="button" class="codcopia" ` +
            `aria-label="Copiar o texto do bloco" title="Copiar o texto do bloco">` +
            `${ICONE_COPIAR}</button><pre>${esc(cod)}</pre></div>`;
  }
  return html;
}

/* Texto com os dados reais: só escapado, em parágrafos. Sem linkify e sem markdown, para um dado real que pareça URL
   (ou traga ](...)) não virar link nem imagem. */
function textoPuroEmParagrafos(txt) {
  return String(txt).split(/\n{2,}/).filter(p => p.trim())
    .map(p => `<div class="p">${esc(p.trim()).replace(/\n/g, '<br>')}</div>`).join('');
}

/* Rótulo de cada tipo de mídia: o ícone (do sprite) e o texto. `rotuloHtml` sai pronto para entrar em HTML; `rotuloTxt`,
   para atributos (alt, aria-label). Os textos antigos que o servidor guardava como legenda ("foto") ficam em
   LEGENDAS_ANTIGAS, só para reconhecer e esconder a legenda repetida. */
const ROTULO_MIDIA = { photo: { ico: 'camera', txt: 'foto' }, video: { ico: 'video', txt: 'vídeo' },
                       document: { ico: 'file', txt: 'arquivo' }, voice: { ico: 'mic', txt: 'áudio' },
                       audio: { ico: 'mic', txt: 'áudio' } };
const rotuloDe = (kind) => ROTULO_MIDIA[kind] || ROTULO_MIDIA.document;
const rotuloHtml = (kind) => { const r = rotuloDe(kind); return dsIcone(r.ico) + ' ' + r.txt; };
const rotuloTxt = (kind) => rotuloDe(kind).txt;
const LEGENDAS_ANTIGAS = ['\u{1F4F7} foto', '\u{1F3AC} vídeo', '\u{1F4C4} arquivo', '\u{1F3A4} áudio'];

/* Mídia da thread por id, pro lightbox achar o que abrir sem reconsultar a API. */
const midias = {};

function tamanhoHumano(n) {
  if (!n && n !== 0) return '';
  const mb = n / (1024 * 1024);
  if (mb < 0.1) return Math.round(n / 1024) + ' KB';
  return (mb < 1 ? mb.toFixed(2) : mb.toFixed(1)).replace('.', ',') + ' MB';
}

/* O balão da mídia. Áudio toca ali mesmo (é o uso número um: ouvir o que o agente
   mandou); foto, vídeo e PDF abrem no lightbox ao toque. */
function htmlMidia(m) {
  const md = m.media;
  if (!md) return '';
  midias[md.id] = md;
  const rot = rotuloHtml(md.kind);
  const rotT = rotuloTxt(md.kind);
  if (!md.disponivel) {
    return `<span class="midoff">${rot} (o arquivo não está mais disponível)` +
           `<br><small>${esc(md.nome || '')}</small></span>`;
  }
  if (ehVisual(md)) return htmlVisual(m, md);
  if (md.kind === 'audio' || md.kind === 'voice') {
    // data-aud: é por ele que o render reconhece o player que já está tocando e
    // reaproveita o mesmo nó, em vez de criar outro do zero a cada poll.
    return `<span class="midaudio combx"><audio controls playsinline preload="none" ` +
           `data-aud="${esc(md.id)}" src="${esc(md.url)}"></audio>${botaoBaixaMidia(md, rotT)}</span>`;
  }
  if (md.kind === 'document' && !md.thumb && !/\.pdf$/i.test(md.nome || '')) {
    return `<span class="midcx cxarq">${cartaoArquivo(md, md.id)}${botaoBaixaMidia(md, rotT)}</span>`;
  }
  const legenda = esc(md.nome || '') + (md.bytes ? ' (' + tamanhoHumano(md.bytes) + ')' : '');
  if (md.thumb) {
    return `<span class="midcx"><button class="mid" data-mid="${esc(md.id)}" aria-label="Abrir ${rotT}">` +
           `<img loading="lazy" alt="${rotT}" src="${esc(md.thumb)}" ` +
           `onerror="semThumb(this)">` +
           `<span class="midfb">${rot} ${legenda}</span>` +
           (md.kind === 'video' ? `<span class="play" aria-hidden="true">${dsIcone('play')}</span>` : '') +
           `<span class="lupa">${md.kind === 'video' ? 'vídeo' : 'toque para abrir'}</span></button>` +
           `${botaoBaixaMidia(md, rotT)}</span>`;
  }
  return `<span class="midcx"><button class="mid semthumb" data-mid="${esc(md.id)}">` +
         `<img alt="" src="" hidden><span class="midfb">${rot} ${legenda}</span></button>` +
         `${botaoBaixaMidia(md, rotT)}</span>`;
}

/* Cartão de arquivo que não é mídia (zip, planilha, texto, código...): ícone pelo tipo,
   nome como texto comum (outras partes da tela leem e mascaram o texto do balão, então
   o nome não pode ficar só em atributo) e "tamanho · TIPO". */
const ICONES_ARQ = [
  ['archive', /^(zip|rar|7z|tar|gz|tgz|bz2|xz)$/],
  ['chart', /^(xlsx|xls|csv|tsv|ods|numbers)$/],
  ['file-text', /^(docx?|odt|rtf|txt|md|pages)$/],
  ['presentation', /^(pptx?|key|odp)$/],
  ['code', /^(js|mjs|cjs|ts|tsx|jsx|py|sh|bash|json|html?|css|ya?ml|xml|sql|toml|ini|rb|go|rs|java|c|cpp|h|php|ipynb)$/],
];
function extDe(nome) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(nome || '');
  return m ? m[1].toLowerCase() : '';
}
function cartaoArquivo(md, mid) {
  const ext = extDe(md.nome);
  const ic = dsIcone((ICONES_ARQ.find(i => i[1].test(ext)) || ['file'])[0]);
  const info = [md.bytes ? tamanhoHumano(md.bytes) : '', ext ? ext.toUpperCase() : 'ARQUIVO']
    .filter(Boolean).join(' · ');
  const abre = mid ? ` data-mid="${esc(mid)}"` : '';
  const tag = mid ? 'button' : 'span';
  return `<${tag} class="cartaoarq"${abre}>` +
         `<span class="cartaoarq-ic" aria-hidden="true">${ic}</span>` +
         `<span class="cartaoarq-txt"><span class="cartaoarq-nome">${esc(md.nome || 'arquivo')}</span>` +
         `<span class="cartaoarq-info">${esc(info)}</span></span></${tag}>`;
}

/* O botão de baixar de todo anexo da thread: um link com `download`, FORA do botão da mídia
   (botão dentro de botão não vale). */
function botaoBaixaMidia(md, rot) {
  return `<a class="midbx" href="${esc(md.url)}" download="${esc(md.nome || '')}" ` +
         `title="Baixar ${esc(md.nome || '')}" aria-label="Baixar ${esc(rot)}">${dsIcone('download')}</a>`;
}

/* Miniatura que não veio (documento que não é PDF, ou geração falhou): o balão
   vira uma linha com o nome do arquivo, e o toque continua abrindo. */
function semThumb(img) {
  const caixa = img.closest('.mid');
  if (caixa) caixa.classList.add('semthumb');
}
window.semThumb = semThumb;

/* As prévias do balão otimista com vários anexos (já subiram; falta a mensagem
   sair e a cópia de verdade voltar na thread). */
function htmlAnexosLocal(lista) {
  const itens = lista.map(a => {
    if (a.previa && a.kind === 'photo') {
      return `<span class="mid"><img alt="${esc(a.nome)}" src="${a.previa}"></span>`;
    }
    if (a.previa && a.kind === 'video') {
      return `<span class="mid"><video src="${a.previa}" muted playsinline ` +
             `preload="metadata"></video></span>`;
    }
    if (a.kind === 'document' && !/\.pdf$/i.test(a.nome || '')) {
      return cartaoArquivo({ nome: a.nome, bytes: a.bytes }, null);
    }
    return `<span class="midoff">${rotuloHtml(a.kind)} ` +
           `${esc(a.nome || '')} (${tamanhoHumano(a.bytes)})</span>`;
  });
  return `<span class="midgrade${lista.length > 1 ? ' varios' : ''}">${itens.join('')}</span>`;
}

/* Chama a API e traduz falha em mensagem que se lê. Nunca deixa erro mudo.
   opt.timeoutMs: no iPhone em segundo plano o fetch pode ficar pendurado pra
   sempre sem erro nenhum; o AbortController transforma isso em falha legível. */
async function api(url, opt) {
  opt = opt || {};
  const init = { cache: 'no-store', method: opt.method || 'GET' };
  if (opt.body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(opt.body);
  }
  let ctl = null, relogio = null;
  if (opt.timeoutMs) {
    ctl = new AbortController();
    init.signal = ctl.signal;
    relogio = setTimeout(() => ctl.abort(), opt.timeoutMs);
  }
  const estourou = () => ctl && ctl.signal.aborted;
  const msgEstouro = () => 'o app não respondeu em ' + Math.round(opt.timeoutMs / 1000) + ' s';
  try {
    let r;
    try {
      r = await fetch(url, init);
    } catch (e) {
      if (estourou()) throw new Error(msgEstouro());
      throw new Error('o app não respondeu (' + (e.message || 'sem rede') + ')');
    }
    if (r.status === 401) {
      irParaLogin('/login?next=' + encodeURIComponent(AQUI));
      throw new Error('sessão expirada');
    }
    let d = null;
    try { d = await r.json(); } catch (e) { d = null; }
    // o corpo pode ter sido cortado pelo abort no meio da leitura
    if (estourou()) throw new Error(msgEstouro());
    if (!r.ok || (d && d.ok === false)) {
      const erro = new Error((d && d.erro) || ('a API respondeu ' + r.status));
      erro.status = r.status; erro.codigo = d && d.codigo; erro.dados = d;   // comandos de barra leem isto
      throw erro;
    }
    return d || {};
  } finally {
    if (relogio) clearTimeout(relogio);
  }
}

/* ── Thread ───────────────────────────────────────────────────────────────── */
/* Renderização por chave: cada nó da thread (separador de dia, mensagem,
   balão otimista) guarda o HTML com que foi montado. Nó com o mesmo HTML é o
   MESMO elemento de antes, então o <audio> que está tocando nem sabe que houve
   render (foi o bug de 20/09: trocar o innerHTML inteiro matava o áudio). */
const nosThread = new Map();   // chave -> { html, el }
const modelo = document.createElement('template');

function criaNo(html) {
  modelo.innerHTML = html;
  return modelo.content.firstElementChild;
}

/* Nó refeito (a mensagem mudou) com um áudio em uso dentro: o player vivo vai
   pro nó novo no lugar do player recém-criado. Um <audio> fora do documento
   continua tocando, então a troca não interrompe o som. */
function transplantaAudio(velho, novo) {
  for (const el of velho.querySelectorAll('audio[data-aud]')) {
    if (el.ended || (el.paused && el.currentTime === 0)) continue;
    const alvo = novo.querySelector('audio[data-aud="' + CSS.escape(el.dataset.aud) + '"]');
    if (alvo) alvo.replaceWith(el);
  }
}

/* Três estados do balão otimista. 'enviada' fica como "visto + hh:mm" até a cópia
   real aparecer (e para sempre, se ela não vier: a mensagem foi entregue).
   'falhou' não some sozinho: a pessoa decide se reenvia ou descarta. */
function metaPendente(p) {
  if (p.estado === 'enviada') {
    if (p.fila && TR) {
      const est = window.atividadeFoto && window.atividadeFoto.agentes ? window.atividadeFoto.agentes[AGENTE.id] : null;
      const travada = est && est.alerta === 'fila_travada' ? { podeReiniciar: est.travada_pode_reiniciar } : null;
      const t = TR.textoFila(p.fila, !!est && est.alerta === 'permissao', p.filaEm, atvAgoraMs(), travada);
      if (t) return `<span class="meta fila" title="entregue ao agente, que ainda não chegou nela">${dsIcone('check')} ${esc(p.hhmm)} · ${esc(t)}</span>`;
    }
    return `<span class="meta" title="entregue">${dsIcone('check')} ${esc(p.hhmm)}</span>`;
  }
  if (p.estado === 'falhou' && p.recusado) {   // comando recusado: reenviar daria o mesmo erro
    return `<span class="meta"><span style="color:var(--cor-perigo);font-weight:600">recusado</span> ` +
           `${esc(p.erro || 'motivo desconhecido')} ` +
           `<button class="mini descartar" data-pend="${p.n}">descartar</button></span>`;
  }
  if (p.estado === 'falhou') {
    const ocupado = p.conferindo ? ' disabled' : '';
    return `<span class="meta"><span style="color:var(--cor-perigo);font-weight:600" ` +
           `title="${esc(p.erro || 'motivo desconhecido')}">não foi enviada</span> ` +
           `<button class="mini reenviar" data-pend="${p.n}"${ocupado}>reenviar</button> ` +
           `<button class="mini descartar" data-pend="${p.n}"${ocupado}>descartar</button></span>`;
  }
  if (p.estado === 'fila') {
    return '<span class="meta" title="sai assim que a parte anterior chegar">na fila…</span>';
  }
  return '<span class="meta">enviando…</span>';
}

/* A legenda que só repete o tipo (a antiga "foto" com ícone, embaixo da foto) não aparece. */
function legendaUtil(m) {
  if (!m.text) return '';
  if (m.media && LEGENDAS_ANTIGAS.includes(m.text)) return '';
  return m.text;
}

/* Selo do canal: só WhatsApp e Telegram levam; "plataforma" (o próprio painel) é o normal e fica sem. */
const CANAIS_SELO = { whatsapp: 'WhatsApp', telegram: 'Telegram' };
function htmlSelo(m) {
  const nome = CANAIS_SELO[m.via];
  if (!nome) return '';
  const dono = ehDono(m);
  const num = dono && m.via === 'whatsapp' && m.quem && /^\+?\d[\d ()-]*$/.test(m.quem) ? ' (número ' + m.quem + ')' : '';
  const dica = dono ? 'Mensagem que veio pelo ' + nome + num : 'Resposta enviada pelo ' + nome;
  return `<span class="selo-canal ${esc(m.via)}" title="${esc(dica)}">${esc(nome)}</span>`;
}

/* Mensagem que o dono mandou pelo toque num visual começa com
   "[do visual <titulo>] ". Na tela vira uma etiqueta e o texto sem o prefixo; o
   texto bruto (m.text) não muda, porque o casamento com o pendente compara ele. */
function separaDoVisual(txt) {
  const r = /^\[do visual ([^\]\n]*)\] ([\s\S]*)$/.exec(String(txt || ''));
  return r ? { titulo: r[1].trim(), texto: r[2] } : null;
}

/* Aviso do cofre ("[cofre] NOME guardada (final 1a2b)."): a mensagem que o campo de senha manda ao
   agente depois de guardar. Na tela vira a etiqueta "do cofre" e o texto sem o prefixo; nunca
   leva o valor da chave, só o nome e o final. */
function separaDoCofre(txt) {
  const r = /^\[cofre\] ([\s\S]*)$/.exec(String(txt || ''));
  return r ? { texto: r[1] } : null;
}

function htmlCorpo(m, resumo = false) {
  let midia = '';
  if (m.local && m.local.anexos) {
    midia = htmlAnexosLocal(m.local.anexos);
  } else if (resumo && m.media?.disponivel && ehVisual(m.media)) {
    midias[m.media.id] = m.media;
    midia = `<button type="button" data-res-visual="${esc(m.media.id)}">Abrir visual: ${esc(m.media.nome)}</button>`;
  } else if (m.media) {
    midia = htmlMidia(m);
  } else if (m.kind && m.kind !== 'text' && ROTULO_MIDIA[m.kind]) {
    // veio marcado como mídia e o arquivo não chegou até aqui: o rótulo explica o que era
    midia = `<span class="midia">${rotuloHtml(m.kind)} (não baixada)</span>`;
  }
  // a marca de áudio transcrito é para o agente: na tela vira um ícone de microfone no rodapé do balão
  const citaDono = !!m.cita && ehDono({ origin: m.cita.origin });
  const cita = m.cita ? `<div class="cita"><b>${citaDono ? 'Você' :
      esc(AGENTE.nome)}</b>${esc(citaDono ? PURO.separaAudio(m.cita.texto).texto : m.cita.texto)}</div>` : '';
  let leg = legendaUtil(m);
  let viaAudio = false;
  if (leg && ehDono(m)) {
    const sa = PURO.separaAudio(leg);
    viaAudio = sa.audio;
    leg = sa.texto;
  }
  let doVisual = '';
  const dv = ehDono(m) ? separaDoVisual(leg) : null;
  if (dv) {
    leg = dv.texto;
    doVisual = `<div class="dovisual">${dsIcone('chart')} do visual${dv.titulo ? ': ' + esc(dv.titulo) : ''}</div>`;
  }
  const dc = !dv && ehDono(m) ? separaDoCofre(leg) : null;
  if (dc) {
    leg = dc.texto;
    doVisual = `<div class="dovisual">${dsIcone('key')} do cofre</div>`;
  }
  // [ver a criação] só vira botão em mensagem de quem não é o dono (o texto já sai escapado de paragrafos)
  let htmlLeg = leg ? paragrafos(leg, m.fmt, resumo) : '';
  if (htmlLeg && !ehDono(m) && window.DGOnboarding && window.DGOnboarding.marcadorParaBotao) htmlLeg = window.DGOnboarding.marcadorParaBotao(htmlLeg);
  // Anonimizar: texto revertido (só na memória desta aba) e os botões de dados reais, só para o dono e só nas mensagens do agente
  let anonBotoes = '';
  if (!resumo && anonLigado && ehAgente(m) && !m.pendente) {
    if (m.id && leg && /\[[A-Z]+_\d+\]/.test(leg)) {
      const ver = anonVistos.has(String(m.id));
      if (ver) htmlLeg = textoPuroEmParagrafos(anonVistos.get(String(m.id)));
      anonBotoes += `<button type="button" class="anon-btn" data-anon-ver="${esc(m.id)}" aria-pressed="${ver}">` +
        `${ver ? 'Esconder os dados reais' : 'Ver com dados reais'}</button>`;
    }
    if (m.media && m.media.disponivel && m.media.kind === 'document') {
      anonBotoes += `<button type="button" class="anon-btn" data-anon-final="${esc(m.media.id)}" ` +
        `title="Baixa o arquivo com os dados reais no lugar dos marcadores">Baixar versão final</button>`;
    }
  }
  const corpo = (leg ? doVisual + htmlLeg : doVisual) + (anonBotoes ? `<div class="anon-linha">${anonBotoes}</div>` : '');
  const reac = (m.reacoes && m.reacoes.length)
    ? `<span class="reac">${m.reacoes.map(esc).join(' ')}</span>` : '';
  // fone: ouvir esta fala de novo (só aparece com o modo de ouvir ligado, pelo CSS)
  const fone = !resumo && ehAgente(m) && !m.pendente && m.id && leg && !ehVisual(m.media)
    ? `<button class="fone" type="button" data-fone="${esc(m.id)}" aria-label="Ouvir de novo" title="Ouvir de novo">${dsIcone('headphones')}</button> ` : '';
  let meta = m.pendente ? metaPendente(m.local)
    : `<span class="meta">${fone}${m.editada ? 'editada · ' : ''}${esc(m.hhmm)}</span>`;
  if (viaAudio) meta = meta.replace(/^<span class="meta"[^>]*>/, '$&<span title="Falado e transcrito automaticamente">' + dsIcone('mic') + '</span> · ');
  return htmlSelo(m) + cita + midia + corpo + reac + meta;
}

/* ── Marca de resultado ─────────────────── */
/* A marca vem do servidor (resultado ou precisa_de_voce). Mensagem guardada antes da atualização só traz
   `alerta` (entrega ou pedido), e a tradução evita balão sem cor até a próxima leitura. */
const MARCA_DO_ALERTA = { entrega: 'resultado', pedido: 'precisa_de_voce' };
const marcaDe = m => (m && (m.marca === 'resultado' || m.marca === 'precisa_de_voce' ? m.marca : MARCA_DO_ALERTA[m && m.alerta])) || null;

/* Uma entrega do stream. Com `salto`, é a primeira da conexão aberta por irParaMensagem e traz a mensagem pedida e tudo
   o que veio depois: ela passa a ser a janela inteira, e as novidades seguintes chegam por essa mesma conexão. */
function recebeMsgs(d, salto) {
  const ids = salto && new Set((d.novas || []).map(m => m.id));
  const trocou = !!ids && ids.has(salto.id);
  if (salto && !trocou) {
    // A mensagem saiu da conversa (outra sessão, por exemplo): o que está na tela pode ser da sessão anterior. Começa do zero.
    geracaoJanela++; msgs = [];
    carregar(true).then(() => ligaStream());
    salto.falha(new Error('ela não está mais nesta conversa, que foi recarregada.'));
    return;
  }
  if (trocou) { geracaoJanela++; msgs = msgs.filter(m => ids.has(m.id)); maisAntigas = false; }
  integra(d);
  if (trocou) maisAntigas = true;   // acima da mensagem pode haver mais: vem pela rolagem
  resultadosAcompanham(d.novas || [], d.sumidas || []);
  if (trocou) salto.ok();
}
/* Vai até uma mensagem que pode estar fora da janela carregada, religando o stream a partir dela. */
async function irParaMensagem(id, ep) {
  await new Promise((ok, falha) => {
    ligaStream({ id, ep, ok, falha });
    setTimeout(() => falha(new Error('o servidor demorou a responder. Tente de novo.')), 15000);
  });
  render({ semRolar: true });
  const el = wrap.querySelector('[data-msg="' + CSS.escape(id) + '"]');
  if (!el || !el.getClientRects().length || document.hidden) throw new Error('A mensagem não apareceu na tela. Atualize a conversa.');
  rolagem.mostra(el, { block: 'center' });
  el.classList.add('alerta-destaque');
  setTimeout(() => el.classList.remove('alerta-destaque'), 3000);
}
/* Trilha de comandos: uma linha discreta e recolhível por sequência de comandos entre duas mensagens.
   Fechada por padrão; o que a pessoa abriu continua aberto quando o grupo cresce (trilhaAbertas).
   O texto vem do servidor já mascarado e cortado, e entra sempre escapado. */
const trilhaAbertas = new Set();
function htmlComando(i, aberto) {
  const t = i.trilha;
  const saida = t.saida ? `<pre class="tl-saida${t.erro ? ' erro' : ''}">${esc(t.saida)}${t.cortado ? '\n…' : ''}</pre>`
    : `<div class="tl-vazio">${t.erro ? 'falhou, sem texto de saída' : 'sem saída'}</div>`;
  return `<details class="tl-cmd${t.erro ? ' erro' : ''}" data-tl="${esc(i.id)}"${aberto ? ' open' : ''}>` +
    `<summary>${t.erro ? 'falhou: ' : 'rodou: '}${esc(t.titulo)}<span class="tl-hora">${esc(i.hhmm)}</span></summary>` +
    `<pre class="tl-cmdtxt">${esc(t.comando)}</pre>${saida}</details>`;
}
function htmlTrilha(itens) {
  const id = itens[0].id;
  if (itens.length === 1) {
    return `<div class="row her trilha" data-msg="${esc(id)}">${htmlComando(itens[0], trilhaAbertas.has(itens[0].id))}</div>`;
  }
  const erros = itens.some(i => i.trilha.erro);
  const aberto = trilhaAbertas.has(id);
  return `<div class="row her trilha" data-msg="${esc(id)}"><details class="tl-grupo${erros ? ' erro' : ''}" data-tl="${esc(id)}"${aberto ? ' open' : ''}>` +
    `<summary>${esc(TR.rotuloGrupo(itens))}</summary>` +
    itens.map(i => htmlComando(i, trilhaAbertas.has(i.id))).join('') + '</details></div>';
}
/* Resultado de um comando de barra (/context, /cost...): o que o terminal respondeu, num bloco fechado
   do lado do agente. O texto vem do servidor e entra sempre escapado. */
const comandoAbertos = new Set();
function htmlResultadoComando(m) {
  const erro = m.comando && m.comando.saida === 'stderr';
  const texto = String(m.text || '').trim();
  return `<div class="row her comando" data-msg="${esc(m.id)}"><details data-cmd="${esc(m.id)}"${comandoAbertos.has(m.id) ? ' open' : ''}>` +
    `<summary>resultado do comando<span class="tl-hora">${esc(m.hhmm)}</span></summary>` +
    `<pre class="cmd-saida${erro ? ' erro' : ''}">${texto ? esc(texto) : 'sem texto de saída'}</pre></details></div>`;
}
wrap.addEventListener('toggle', ev => {
  const d = ev.target;
  if (!d || !d.dataset || !d.dataset.cmd) return;
  if (d.open) comandoAbertos.add(d.dataset.cmd); else comandoAbertos.delete(d.dataset.cmd);
}, true);
wrap.addEventListener('toggle', ev => {
  const d = ev.target;
  if (!d || !d.dataset || !d.dataset.tl) return;
  if (d.open) trilhaAbertas.add(d.dataset.tl); else trilhaAbertas.delete(d.dataset.tl);
}, true);

/* Conversa vazia: nunca tela em branco. */
function htmlVazio() {
  return '<div class="vazio"><div class="vz-ico" aria-hidden="true">' + dsIcone('message') + '</div>' +
    `<b>O ${esc(AGENTE.nome)} está acordando...</b>` +
    '<small>Ele ainda não escreveu nada por aqui. Assim que responder, a conversa ' +
    'aparece nesta tela sozinha. Você já pode mandar a primeira mensagem.</small></div>';
}

/* Dia e hora de cada mensagem no fuso de QUEM ESTÁ LENDO, a partir do ep. O servidor formata no
   fuso dele (a KVM de teste roda em UTC): depois das 21h de Brasília a mensagem virava "dia
   seguinte" e o separador de dia caía no meio da conversa. Recalcular aqui deixa o separador
   antes da primeira mensagem de cada dia local, também quando o histórico antigo chega por
   paginação (a lista inteira é reordenada e reagrupada a cada render). */
const fmtLocal = (() => {
  const cache = new Map();
  const z = n => String(n).padStart(2, '0');
  return ep => {
    const seg = Math.floor(ep);
    let r = cache.get(seg);
    if (!r) {
      const d = new Date(seg * 1000);
      r = { dia: z(d.getDate()) + '/' + z(d.getMonth() + 1) + '/' + d.getFullYear(), hhmm: z(d.getHours()) + ':' + z(d.getMinutes()) };
      if (cache.size > 5000) cache.clear();
      cache.set(seg, r);
    }
    return r;
  };
})();
function horaLocal(m) {
  if (typeof m.ep !== 'number' || !isFinite(m.ep)) return;
  const f = fmtLocal(m.ep);
  m.dia = f.dia; m.hhmm = f.hhmm;
}

/* Grudado no fundo. Ao abrir a conversa, a tela ia pro fim e logo depois os
   visuais (iframes) terminavam de carregar e cresciam: o fim se afastava e a tela
   ficava parada no visual, com mensagens abaixo. Enquanto a pessoa está no fim,
   qualquer crescimento do #wrap (visual, imagem, fonte) leva a tela junto. Só sai
   do fim quando ela mesma rola pra cima; volta a grudar ao chegar de novo no fundo. */
let grudadoNoFim = true;
let ultimoTopoChat = 0;
chat.addEventListener('scroll', () => {
  if (!chat.clientHeight) { ultimoTopoChat = chat.scrollTop; return; }   // tela escondida
  const dist = chat.scrollHeight - chat.scrollTop - chat.clientHeight;
  if (dist < 8) grudadoNoFim = true;
  else if (chat.scrollTop < ultimoTopoChat - 2) grudadoNoFim = false;     // subiu: quer ler o de cima
  ultimoTopoChat = chat.scrollTop;
}, { passive: true });
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(() => {
    if (!grudadoNoFim || !chat.clientHeight) return;
    if (chat.scrollHeight - chat.scrollTop - chat.clientHeight > 1) {
      chat.scrollTop = chat.scrollHeight; ultimoTopoChat = chat.scrollTop;
    }
  }).observe(wrap);
}

function render(opt) {
  opt = opt || {};
  for (const m of msgs) horaLocal(m);
  const todas = msgs.slice();
  // o pendente entra na posição cronológica dele (hora local da criação), e
  // não colado no fim, por baixo das respostas que chegaram depois
  for (const p of pendentes) {
    todas.push({ id: 'pend-' + p.n, ep: p.epLocal, dia: p.dia,
                 hhmm: p.hhmm, origin: 'dono', text: p.texto,
                 kind: p.kind || 'text', pendente: true, local: p });
  }
  // cartões "X nasceu às HH:MM" (onboarding.js): entram na ordem cronológica como qualquer item
  if (window.DGOnboarding && window.DGOnboarding.cartoes) {
    for (const c of window.DGOnboarding.cartoes()) todas.push({ id: 'nasc-' + c.id, ep: c.ep, dia: c.dia, cartaoNasc: c });
  }
  todas.sort((a, b) => a.ep - b.ep);
  const itens = [];            // [chave, html]
  if (todas.length) {
    itens.push(['topo', maisAntigas
      ? `<div class="topo">${carregandoAntigas ? 'carregando mensagens antigas…'
                                              : 'role para ver as antigas'}</div>`
      : '<div class="topo">início da conversa</div>']);
  }
  let dia = '', anterior = null;
  for (const bloco of (TR ? TR.agrupa(todas) : todas.map(x => ({ msg: x })))) {
    const m = bloco.msg || bloco.trilha[0];
    if (m.dia !== dia) {
      dia = m.dia;
      itens.push(['dia:' + dia, `<div class="dia"><span>${esc(dia)}</span></div>`]);
      anterior = null;
    }
    if (bloco.trilha) {
      itens.push(['trilha:' + m.id, htmlTrilha(bloco.trilha)]);
      continue;
    }
    if (m.origin === 'comando') { itens.push([m.id, htmlResultadoComando(m)]); continue; }
    if (m.cartaoNasc) { itens.push([m.id, window.DGOnboarding.htmlCartao(m.cartaoNasc)]); anterior = null; continue; }
    const lado = ehDono(m) ? 'me' : 'her';
    const marca = marcaDe(m);
    const troca = (anterior !== null && anterior !== lado ? ' gap' : '') + (marca ? ' marca-' + marca : '');
    itens.push([m.id, `<div class="row ${lado}${ehVisual(m.media) ? ' vis' : ''}${troca}" data-msg="${esc(m.id)}">` +
                      `<div class="bub">${htmlCorpo(m)}</div></div>`]);
    anterior = lado;
  }
  if (!itens.length && carregouUmaVez) itens.push(['vazio', htmlVazio()]);

  const usadas = new Set(), nos = [];
  for (let [chave, html] of itens) {
    // chave repetida não pode reusar o mesmo elemento duas vezes no wrap
    while (usadas.has(chave)) chave += '+';
    usadas.add(chave);
    const velho = nosThread.get(chave);
    let el;
    if (velho && velho.html === html) {
      el = velho.el;
    } else {
      el = criaNo(html);
      if (velho) transplantaAudio(velho.el, el);
      nosThread.set(chave, { html: html, el: el });
    }
    nos.push(el);
  }
  for (const chave of Array.from(nosThread.keys())) {
    if (!usadas.has(chave)) nosThread.delete(chave);
  }
  // mesma lista de nós na mesma ordem: não encosta no DOM
  const atuais = wrap.children;
  const igual = atuais.length === nos.length && nos.every((el, i) => atuais[i] === el);
  if (igual) { pintaFilaLeitura(); return; }
  // Mensagens antigas entrando no topo, mensagem nova no fim, balão refeito: a posição
  // fica por conta do observador de rolagem (no fim acompanha, lendo mais acima não mexe).
  aplicaNos(nos);
  visuaisAposRender();
  respiroDasFaixas();
  guardaCache();
  atualizaSeta();
  pintaFilaLeitura();   // os balões foram refeitos: o selo da fila volta
}

/* Põe a lista de nós no #wrap mexendo só no que mudou. O replaceChildren
   recolocava TODOS: com milhares de balões (depois de um pulo da busca), cada
   cartão de prévia que chegava custava 300 ms de tela travada. Os nós que
   ficam já estão na ordem certa entre si (a thread é ordenada por ep), então
   basta tirar os que saíram e inserir os novos no lugar. */
function aplicaNos(nos) {
  const ficam = new Set(nos);
  for (const el of Array.from(wrap.children)) if (!ficam.has(el)) el.remove();
  let atual = wrap.firstElementChild;
  for (const el of nos) {
    if (el === atual) { atual = atual.nextElementSibling; continue; }
    wrap.insertBefore(el, atual);
  }
}

/* ── Visuais na conversa (12/10/2026, docs/ESPEC-VISUAIS.md) ──────────────
   A agente manda um vis-<assunto>.html e o balão vira o visual desenhado num
   <iframe sandbox="allow-scripts"> (origem opaca: sem cookie, sem storage, sem
   acesso ao app). O iframe é território inimigo: tudo o que ele manda por
   postMessage é conferido (fonte, número preso, texto cortado) e nada dele vira
   HTML. O <iframe> NÃO entra na string de HTML do render: é criado aqui, quando
   o balão chega perto da tela, e fica no nó enquanto o nó existir (o render
   reaproveita o nó quando o HTML é o mesmo, então os polls não recarregam nada).
   Se o nó for refeito (mensagem editada, destaque da busca), o visual recarrega
   na altura que já tinha, para a conversa não pular. */
const RX_VISUAL = /^vis-[^\/]*\.html?$/i;
const ehVisual = md => !!(md && md.kind === 'document' && RX_VISUAL.test(md.nome || ''));
const VIS_PRONTO_MS = 12000;
const VIS_ALT_MIN = 40;
const visuais = new Map();          // contentWindow -> estado (balão e tela cheia)
const visEstados = new Set();       // estados dos balões na conversa
const visPorCaixa = new WeakMap();  // .visq -> estado
const visAlturas = new Map();       // id da mídia -> última altura (sobrevive ao nó refeito)

// claro, classico ou escuro (ds/tema.js); é o que a rota do visual recebe
const temaApp = () => window.DGTema ? window.DGTema.atual() : 'claro';
// o iframe só conhece claro e escuro: o Clássico vai como claro com a marca `classico`
const msgTema = () => ({ tipo: 'tema', valor: temaApp() === 'escuro' ? 'escuro' : 'claro', classico: temaApp() === 'classico' });
/* Teto alto de propósito (12/10/2026): com 80% da tela, o relatório inteiro rolava
   DENTRO do balão, e no iPhone o dedo em cima do visual rolava o visual e não a
   conversa. O visual ocupa a altura que precisa; só um gigante rola por dentro. */
const tetoVisual = () => Math.max(2400, Math.floor(window.innerHeight * 3));

/* O que se vê no balão até o <title> chegar: o nome do arquivo sem "vis-" e sem
   extensão, hífen e sublinhado viram espaço. */
function tituloProvisorio(nome) {
  const t = String(nome || '').replace(/^vis-/i, '').replace(/\.html?$/i, '')
    .replace(/[-_]+/g, ' ').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : 'Visual';
}

function urlVisual(md) {
  let v = '';
  try { v = new URL(md.url, location.href).searchParams.get('v') || ''; }
  catch (e) { console.warn('visual: url de mídia ilegível:', md.url, e.message); }
  return '/api/v1/media/' + encodeURIComponent(md.id) + '/visual?tema=' + temaApp() +
         (v ? '&v=' + encodeURIComponent(v) : '');
}

function htmlVisual(m, md) {
  const tit = tituloProvisorio(md.nome);
  return `<div class="visb"><div class="vish">` +
    `<span class="vist">${dsIcone('chart')} <span class="visn" data-visn="${esc(md.id)}">${esc(tit)}</span></span>` +
    `<button type="button" class="visfull" data-visfull="${esc(md.id)}" ` +
    `title="Abrir em tela cheia" aria-label="Abrir o visual em tela cheia">${dsIcone('expand')}</button>` +
    `${botaoBaixaMidia(md, rotuloTxt('document'))}</div>` +
    `<div class="visq" data-vis="${esc(md.id)}"><span class="visq-msg">carregando o visual…</span></div>` +
    `</div>`;
}

function enviaAoVisual(est, obj) {
  if (!est.win) return;
  try { est.win.postMessage(Object.assign({ dgvis: 1 }, obj), '*'); }
  catch (e) { console.warn('visual: não consegui avisar o iframe (' + obj.tipo + '):', e.message); }
}
// trocou o tema com a conversa aberta: os visuais abertos acompanham sem recarregar
if (window.DGTema) window.DGTema.aoMudar(() => visuais.forEach(est => enviaAoVisual(est, msgTema())));
function enviaVisivel(est) {
  enviaAoVisual(est, { tipo: 'visivel',
    v: !!(est.noViewport && document.visibilityState === 'visible') });
}

function mostraTarjaVisual(est, texto) {
  if (est.tarja) { est.tarja.textContent = texto; est.tarja.hidden = !texto; return; }
  if (!texto) return;
  const t = document.createElement('div');
  t.className = 'vistarja';
  t.setAttribute('role', 'alert');
  t.textContent = texto;      // texto do iframe: nunca HTML
  est.tarja = t;
  if (est.cheia) est.caixa.parentElement.insertBefore(t, est.caixa);
  else (est.barraEl || est.caixa).after(t);   // a barrinha de envio fica entre a caixa e a tarja
}

function semPronto(est) {
  if (est.pronto || est.falhou) return;
  mostraTarjaVisual(est, 'O visual não respondeu em ' + (VIS_PRONTO_MS / 1000) +
    ' s: o script dele travou ou o arquivo não é um visual. Use o botão de baixar para ver o arquivo.');
  est.semPronto = true;
  console.warn('visual ' + est.md.id + ' (' + est.md.nome + '): sem "pronto" em ' +
               (VIS_PRONTO_MS / 1000) + ' s depois do load');
}

/* Cria o iframe dentro da caixa (balão ou tela cheia). Só aqui, nunca no HTML. */
function carregaVisual(est) {
  if (est.iframe) return;
  const f = document.createElement('iframe');
  f.setAttribute('sandbox', 'allow-scripts');       // NUNCA allow-same-origin
  f.setAttribute('referrerpolicy', 'no-referrer');
  f.setAttribute('allow', '');
  f.setAttribute('title', 'Visual: ' + tituloProvisorio(est.md.nome));
  f.className = 'visf';
  f.addEventListener('load', () => {
    clearTimeout(est.relogio);
    est.relogio = setTimeout(() => semPronto(est), VIS_PRONTO_MS);
  });
  f.src = urlVisual(est.md);
  est.iframe = f;
  est.caixa.appendChild(f);
  est.win = f.contentWindow;
  if (est.win) visuais.set(est.win, est);
  else console.warn('visual ' + est.md.id + ': o iframe não tem janela depois de inserido');
}

function desmontaVisual(est) {
  clearTimeout(est.relogio);
  fechaBarraDe(est);
  if (est.win) visuais.delete(est.win);
  if (est.caixa) { ioVisCarrega.unobserve(est.caixa); ioVisVisivel.unobserve(est.caixa); }
  if (est.iframe) est.iframe.remove();
  if (est.tarja) est.tarja.remove();
  est.iframe = null; est.win = null;
  visEstados.delete(est);
}

const ioVisCarrega = new IntersectionObserver(es => {
  for (const e of es) {
    if (!e.isIntersecting) continue;
    const est = visPorCaixa.get(e.target);
    ioVisCarrega.unobserve(e.target);
    if (est) carregaVisual(est);
  }
}, { root: chat, rootMargin: '600px 0px' });
const ioVisVisivel = new IntersectionObserver(es => {
  for (const e of es) {
    const est = visPorCaixa.get(e.target);
    if (!est) continue;
    est.noViewport = e.isIntersecting;
    enviaVisivel(est);
  }
}, { root: chat, rootMargin: '0px' });

/* Chamado depois de cada render que mexeu no DOM: dá estado e observadores às
   caixas novas e solta as que saíram da conversa. */
function visuaisAposRender() {
  for (const cx of wrap.querySelectorAll('.visq[data-vis]')) {
    if (visPorCaixa.has(cx)) continue;
    const md = midias[cx.getAttribute('data-vis')];
    if (!md) { console.warn('visual: mídia desconhecida na caixa', cx.getAttribute('data-vis')); continue; }
    const est = { md, caixa: cx, iframe: null, win: null, pronto: false, falhou: false,
                  noViewport: false, relogio: null, tarja: null, cheia: false };
    visPorCaixa.set(cx, est);
    visEstados.add(est);
    const h = visAlturas.get(md.id);
    if (h) cx.style.height = Math.min(h, tetoVisual()) + 'px';
    ioVisCarrega.observe(cx);
    ioVisVisivel.observe(cx);
  }
  for (const est of Array.from(visEstados)) if (!est.caixa.isConnected) desmontaVisual(est);
}

function aplicaAlturaVisual(est, h) {
  est.h = h;
  est.caixa.style.height = Math.min(h, tetoVisual()) + 'px';
  visAlturas.set(est.md.id, h);
}

/* ── Pergunta do visual (BL-544, docs/VISUAIS.md) ──────────
   O iframe é território inimigo e o app não tem como saber se houve toque de
   verdade dentro dele. Por isso o visual NUNCA manda mensagem sozinho: ele só
   PEDE (tipo 'pergunta'). O pedido abre uma barrinha no DOM do app, fora do
   iframe, com o texto exato; só o toque do dono em "Enviar" manda. O ramo da
   mensagem abaixo não chama enviarTexto: o envio fica no handler do botão. */
const VIS_PERG_MAX = 500;            // caracteres, depois da limpeza (acima disso recusa, não corta)
const VIS_PERG_RAPIDO_MS = 3000;     // entre dois pedidos aceitos do mesmo visual
const VIS_PERG_LIMITE = 5;           // pedidos aceitos sem nenhum toque do dono na barrinha
const VIS_PERG_ARMA_MS = 400;        // Enviar nasce desligado: um toque que era para o visual não cai nele
const RX_HTML_PERG = /<\s*[a-z!\/?]/i;
/* Estado por id da mídia (não por nó): sobrevive ao balão refeito, e o balão e a
   tela cheia do mesmo visual dividem o mesmo contador. */
const visLimites = new Map();       // id da mídia -> { ultimo, pedidos, avisou, barra }

function limitesDe(mediaId) {
  let l = visLimites.get(mediaId);
  if (!l) { l = { ultimo: 0, pedidos: 0, avisou: false, barra: null }; visLimites.set(mediaId, l); }
  return l;
}

/* Devolve { texto } limpo ou { motivo, msg } quando recusa. */
function limpaPergunta(bruto) {
  if (typeof bruto !== 'string') return { motivo: 'vazio', msg: 'O visual não mandou texto nenhum.' };
  const t = bruto.replace(/\r\n/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '')
    .replace(/\n{3,}/g, '\n\n').trim();
  if (!t) return { motivo: 'vazio', msg: 'O pedido veio sem texto.' };
  if (t.length > VIS_PERG_MAX) {
    return { motivo: 'longo', msg: 'O texto passa de ' + VIS_PERG_MAX + ' caracteres.' };
  }
  if (RX_HTML_PERG.test(t)) return { motivo: 'html', msg: 'O texto não pode ter HTML.' };
  return { texto: t };
}

const tituloDoEnvio = est => (est.titulo || tituloProvisorio(est.md.nome))
  .replace(/[\[\]]/g, '').replace(/\s*[\r\n]+\s*/g, ' ').trim().slice(0, 60) || 'Visual';

function recusaPergunta(est, id, motivo, msg) {
  enviaAoVisual(est, { tipo: 'pergunta-erro', id, motivo, msg });
}

function fechaBarra(lim) {
  const b = lim.barra;
  if (!b) return;
  clearTimeout(b.relogio);
  b.est.barraEl = null;
  b.el.remove();
  lim.barra = null;
}
/* ── Caixa de cofre da peça .dv-cofre (campo-cofre.js) ──────────────────
   O iframe só PEDE (postMessage 'cofre'). O cartão com o campo de senha é do app, desenhado abaixo do
   visual (ou na tela cheia) fora do iframe: o valor nunca passa por ele. Uma caixa por visual. */
const visCofres = new Map();        // id da mídia -> { est, el, relogio }
const VIS_COFRE_FECHA_MS = 4000;

function alvoDoVisual(est) {
  return est.win && visuais.get(est.win) === est ? est
    : Array.from(visEstados).find(e => e.md.id === est.md.id && e.win);
}
function recusaCofre(est, id, motivo, msg) {
  enviaAoVisual(est, { tipo: 'cofre-erro', id, motivo, msg });
}
function fechaCofre(mediaId) {
  const c = visCofres.get(mediaId);
  if (!c) return;
  clearTimeout(c.relogio);
  c.el.remove();
  visCofres.delete(mediaId);
}
function fechaCofreDe(est) {
  const c = est.md && visCofres.get(est.md.id);
  if (c && c.est === est) fechaCofre(est.md.id);
}

function tratarCofre(est, d, id) {
  const v = window.campoCofre ? window.campoCofre.validaPedido(d) : null;
  if (!v) return recusaCofre(est, id, 'indisponivel', 'A caixa de cofre não carregou. Recarregue a conversa.');
  if (v.erro) return recusaCofre(est, id, v.erro.motivo, v.erro.msg);
  if (document.visibilityState !== 'visible' || (!est.cheia && !est.noViewport)) {
    return recusaCofre(est, id, 'fora', 'O visual não está à vista agora.');
  }
  if (visCofres.has(est.md.id)) return recusaCofre(est, id, 'ocupado', 'Já tem uma caixa de cofre aberta neste visual.');
  const { nome, rotulo, ajuda } = v.ok;
  const el = document.createElement('div');
  el.className = 'viscofre' + (est.cheia ? ' viscofre-cheia' : '');
  const reg = { est, el, relogio: 0 };
  visCofres.set(est.md.id, reg);
  if (est.cheia) visTelaEl.appendChild(el); else est.caixa.after(el);
  window.campoCofre.montar(el, {
    envName: nome, rotulo, ajuda,
    aoGuardar: ({ final }) => {
      const alvo = alvoDoVisual(est);
      if (alvo) enviaAoVisual(alvo, { tipo: 'cofre-ok', id, nome });  // sem o final: o visual não é confiável
      reg.relogio = setTimeout(() => fechaCofre(est.md.id), VIS_COFRE_FECHA_MS);
    },
    aoErro: ({ motivo, msg }) => { const alvo = alvoDoVisual(est); if (alvo) recusaCofre(alvo, id, motivo, msg); },
    aoCancelar: () => {
      fechaCofre(est.md.id);
      const alvo = alvoDoVisual(est);
      if (alvo) recusaCofre(alvo, id, 'cancelado', 'Você cancelou.');
    },
  });
  if (!est.cheia) {
    // rola só o #chat (scrollIntoView poderia mexer na página inteira no iPhone)
    const r = el.getBoundingClientRect(), c = chat.getBoundingClientRect();
    if (r.bottom > c.bottom - 8) { chat.scrollTop += r.bottom - c.bottom + 8; rolagem.captura(); }
  }
  enviaAoVisual(est, { tipo: 'cofre-espera', id });
}

/* O visual pergunta, ao carregar, quais nomes já estão guardados. Resposta: só {guardada: bool} por nome,
   nunca o final da chave (o visual é código não confiável). Só responde com o visual à vista, no máximo
   1 vez a cada 3 s e até 20 nomes por pedido; o excesso é ignorado, com um único aviso por visual. */
const visCofreEstado = new Map();   // id da mídia -> { ultimo, avisou }
function tratarCofreEstado(est, d) {
  if (!window.campoCofre) return;
  if (document.visibilityState !== 'visible' || (!est.cheia && !est.noViewport)) return;
  const bruto = Array.isArray(d.nomes) ? d.nomes.filter(n => typeof n === 'string') : [];
  let reg = visCofreEstado.get(est.md.id);
  if (!reg) { reg = { ultimo: 0, avisou: false }; visCofreEstado.set(est.md.id, reg); }
  const f = window.campoCofre.freioEstado(reg, Date.now(), bruto.length);
  if (!f.ok) {
    if (f.avisar) console.warn('visual ' + est.md.id + ' (' + est.md.nome + '): pedidos de estado do cofre demais ou rápidos demais; ignorando o excesso (máximo 1 a cada 3 s e 20 nomes).');
    return;
  }
  const v = bruto.filter(n => window.campoCofre.validaPedido({ nome: n }).ok);
  if (!v.length) return;
  window.campoCofre.estados(v).then(
    estados => enviaAoVisual(est, { tipo: 'cofre-estado', estados }),
    e => console.warn('visual ' + est.md.id + ': não consegui consultar o cofre para o visual:', e && e.message));
}

/* Balão desmontado ou tela cheia fechada: a barrinha some sem mandar nada. */
function fechaBarraDe(est) {
  fechaCofreDe(est);
  const lim = est.md && visLimites.get(est.md.id);
  if (lim && lim.barra && lim.barra.est === est) fechaBarra(lim);
}

function abreBarra(est, lim, id, texto) {
  const el = document.createElement('div');
  el.className = 'vispede' + (est.cheia ? ' vispede-cheia' : '');
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', 'Confirmar envio do visual');
  const rot = document.createElement('div');
  rot.className = 'vispede-rot';
  rot.textContent = 'Mandar para o ' + AGENTE.nome + ':';
  const tx = document.createElement('div');
  tx.className = 'vispede-txt';
  tx.textContent = '“' + texto + '”';        // texto do iframe: nunca HTML
  const bts = document.createElement('div');
  bts.className = 'vispede-bts';
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.className = 'vispede-ok';
  ok.textContent = 'Enviar';
  ok.disabled = true;
  const nao = document.createElement('button');
  nao.type = 'button';
  nao.className = 'vispede-nao';
  nao.innerHTML = dsIcone('x');
  nao.setAttribute('aria-label', 'Cancelar');
  bts.append(ok, nao);
  el.append(rot, tx, bts);
  const b = { el, est, id, texto, relogio: setTimeout(() => { ok.disabled = false; }, VIS_PERG_ARMA_MS) };
  lim.barra = b;
  est.barraEl = el;
  if (est.cheia) visTelaEl.appendChild(el);
  else {
    est.caixa.after(el);
    // QA de 12/10: com a conversa rolada para cima, a barrinha nascia abaixo da borda
    // do #chat e o "confirme no app" apontava para um Enviar invisível. Rola só o
    // #chat (scrollIntoView poderia mexer na página inteira no iPhone).
    const r = el.getBoundingClientRect(), c = chat.getBoundingClientRect();
    if (r.bottom > c.bottom - 8) { chat.scrollTop += r.bottom - c.bottom + 8; rolagem.captura(); }
  }
  ok.addEventListener('click', () => enviaPergunta(lim, b));
  nao.addEventListener('click', () => {
    if (lim.barra !== b) return;
    lim.pedidos = 0; lim.avisou = false;
    fechaBarra(lim);
    recusaPergunta(est, id, 'cancelado', 'Você cancelou o envio.');
  });
}

/* Único lugar onde a pergunta de um visual vira mensagem: o toque do dono. */
function enviaPergunta(lim, b) {
  if (lim.barra !== b || b.el.querySelector('.vispede-ok').disabled) return;
  const { est, id, texto } = b;
  lim.pedidos = 0; lim.avisou = false;
  fechaBarra(lim);
  const aoEntregar = (ok, motivo) => {
    // se a tela cheia já fechou, quem recebe a resposta é o balão do mesmo visual
    const alvo = est.win && visuais.get(est.win) === est ? est
      : Array.from(visEstados).find(e => e.md.id === est.md.id && e.win);
    if (!alvo) return;
    if (ok) enviaAoVisual(alvo, { tipo: 'pergunta-ok', id });
    else recusaPergunta(alvo, id, 'envio', 'Não consegui mandar: ' + motivo);
  };
  // a pergunta do visual nasce de um clique do dono agora
  enviarTexto('[do visual ' + tituloDoEnvio(est) + '] ' + texto, null, { aoEntregar, gestoEm: Date.now() })
    .catch(e => console.warn('visual ' + est.md.id + ': o envio da pergunta falhou:', e));
  if (est.cheia) fechaTelaVisual();
}

/* Trata o pedido. `d.id` já veio validado (inteiro >= 0). */
function tratarPergunta(est, d, id) {
  const v = limpaPergunta(d.texto);
  if (!v.texto) return recusaPergunta(est, id, v.motivo, v.msg);
  if (document.visibilityState !== 'visible' || (!est.cheia && !est.noViewport)) {
    return recusaPergunta(est, id, 'fora', 'O visual não está à vista agora.');
  }
  const lim = limitesDe(est.md.id);
  if (lim.barra) return recusaPergunta(est, id, 'ocupado', 'Já tem um pedido esperando sua confirmação.');
  if (lim.pedidos >= VIS_PERG_LIMITE) {
    if (!lim.avisou) {
      lim.avisou = true;
      console.warn('visual ' + est.md.id + ' (' + est.md.nome + '): ' + VIS_PERG_LIMITE +
                   ' pedidos sem nenhum toque do dono; recusando os próximos até ele tocar');
    }
    return recusaPergunta(est, id, 'limite', 'Muitos pedidos sem resposta sua. Toque no visual de novo mais tarde.');
  }
  if (Date.now() - lim.ultimo < VIS_PERG_RAPIDO_MS) {
    return recusaPergunta(est, id, 'rapido', 'Espere alguns segundos entre um pedido e outro.');
  }
  lim.ultimo = Date.now();
  lim.pedidos++;
  abreBarra(est, lim, id, v.texto);
  enviaAoVisual(est, { tipo: 'pergunta-espera', id });
}

/* O único ouvinte de mensagens do iframe. `origin` vem "null" (origem opaca) e não
   prova nada: quem vale é `ev.source` ser a janela de um iframe que EU criei. */
window.addEventListener('message', ev => {
  const d = ev.data;
  if (!d || typeof d !== 'object' || d.dgvis !== 1 || typeof d.tipo !== 'string') return;
  const est = visuais.get(ev.source);
  if (!est) return;
  if (d.tipo === 'pronto') {
    est.pronto = true;
    clearTimeout(est.relogio);
    if (est.semPronto) { est.semPronto = false; mostraTarjaVisual(est, ''); }
    est.caixa.classList.add('on');
    const tit = typeof d.titulo === 'string' ? d.titulo.trim().slice(0, 120) : '';
    const desc = typeof d.descricao === 'string' ? d.descricao.trim().slice(0, 300) : '';
    if (tit) {
      est.titulo = tit;
      if (est.cheia) { if (visTelaNome) visTelaNome.innerHTML = dsIcone('chart') + ' ' + esc(tit); }
      else {
        const n = est.caixa.parentElement.querySelector('.visn');
        if (n) n.textContent = tit;
        est.iframe.setAttribute('title', 'Visual: ' + tit);
      }
    }
    if (desc && !est.cheia) est.caixa.parentElement.querySelector('.vist').setAttribute('title', desc);
    enviaAoVisual(est, msgTema());
    if (est.cheia) enviaAoVisual(est, { tipo: 'tela', cheia: true });
    enviaVisivel(est);
  } else if (d.tipo === 'altura') {
    if (est.cheia) return;
    const n = Number(d.h);
    if (!isFinite(n)) return;
    est.caixa.classList.add('on');
    aplicaAlturaVisual(est, Math.max(VIS_ALT_MIN, Math.ceil(n)));
  } else if (d.tipo === 'pergunta') {
    const id = Number(d.id);
    if (!isFinite(id) || id < 0 || Math.floor(id) !== id) return;
    tratarPergunta(est, d, id);
  } else if (d.tipo === 'cofre') {
    const id = Number(d.id);
    if (!isFinite(id) || id < 0 || Math.floor(id) !== id) return;
    tratarCofre(est, d, id);
  } else if (d.tipo === 'cofre-estado?') {
    tratarCofreEstado(est, d);
  } else if (d.tipo === 'erro') {
    est.caixa.classList.add('on');
    const msg = typeof d.msg === 'string' ? d.msg.slice(0, 400) : 'erro sem mensagem';
    const linha = Number(d.linha);
    const doServidor = isFinite(Number(d.status)) && d.status !== undefined && d.status !== null;
    if (doServidor) est.falhou = true;      // a página de erro da rota já explica dentro do iframe
    clearTimeout(est.relogio);
    console.warn('visual ' + est.md.id + ' (' + est.md.nome + '): ' + msg +
                 (isFinite(linha) && linha > 0 ? ' (linha ' + linha + ')' : ''));
    if (doServidor) return;
    if (d.vazio === true) { est.falhou = true; mostraTarjaVisual(est, 'O visual chegou vazio: o arquivo não desenhou nada.'); return; }
    mostraTarjaVisual(est, 'O visual teve um erro: ' + msg +
                           (isFinite(linha) && linha > 0 ? ' (linha ' + linha + ')' : ''));
  }
});

document.addEventListener('visibilitychange', () => {
  for (const est of visEstados) enviaVisivel(est);
  if (visTelaEst) enviaVisivel(visTelaEst);
});
window.addEventListener('resize', () => {
  for (const est of visEstados) if (est.h) est.caixa.style.height = Math.min(est.h, tetoVisual()) + 'px';
});

/* Tela cheia: camada por cima da conversa com um SEGUNDO iframe (mesma rota, mesmo
   sandbox). O voltar do sistema fecha, no mesmo padrão do visor de arquivos. */
let visTelaEl = null, visTelaCorpo = null, visTelaNome = null, visTelaBaixa = null;
let visTelaEst = null, visTelaNoHist = false, visTelaVoltaPend = false, visTelaVoltaRelogio = null;
const visTelaAberta = () => !!(visTelaEl && visTelaEl.classList.contains('abre'));

function montaTelaVisual() {
  if (visTelaEl) return;
  visTelaEl = document.createElement('div');
  visTelaEl.id = 'visTela';
  visTelaEl.setAttribute('role', 'dialog');
  visTelaEl.setAttribute('aria-label', 'Visual em tela cheia');
  visTelaEl.innerHTML = '<div class="vtctopo"><span class="vtcnome" id="visTelaNome"></span>' +
    '<span id="visTelaBaixa"></span>' +
    '<button type="button" class="vtcfecha" id="visTelaFecha" aria-label="Fechar">' + dsIcone('x') + '</button></div>' +
    '<div class="vtccorpo" id="visTelaCorpo"></div>';
  document.body.appendChild(visTelaEl);
  visTelaCorpo = document.getElementById('visTelaCorpo');
  visTelaNome = document.getElementById('visTelaNome');
  visTelaBaixa = document.getElementById('visTelaBaixa');
  document.getElementById('visTelaFecha').onclick = () => fechaTelaVisual();
}

function limpaTelaVisual() {
  if (!visTelaEst) return;
  clearTimeout(visTelaEst.relogio);
  fechaBarraDe(visTelaEst);
  if (visTelaEst.win) {
    enviaAoVisual(visTelaEst, { tipo: 'tela', cheia: false });
    visuais.delete(visTelaEst.win);
  }
  if (visTelaEst.tarja) visTelaEst.tarja.remove();
  visTelaCorpo.innerHTML = '';
  visTelaEst = null;
}

function abreTelaVisual(md) {
  montaTelaVisual();
  const jaAberta = visTelaAberta();
  limpaTelaVisual();
  midias[md.id] = md;
  visTelaNome.innerHTML = dsIcone('chart') + ' ' + esc(tituloProvisorio(md.nome));
  visTelaBaixa.innerHTML = botaoBaixaMidia(md, rotuloTxt('document'));
  const est = { md, caixa: visTelaCorpo, iframe: null, win: null, pronto: false, falhou: false,
                noViewport: true, relogio: null, tarja: null, cheia: true };
  visTelaEst = est;
  visTelaEl.classList.add('abre');
  if (!jaAberta) {
    try {
      history.pushState(Object.assign({}, history.state || {}, { dgtgVisual: 1 }), '');
      visTelaNoHist = true;
    } catch (e) {
      visTelaNoHist = false;
      console.warn('tela cheia do visual sem entrada no histórico:', e.message);
    }
  }
  carregaVisual(est);
}

function fechaTelaVisual(peloHistorico) {
  if (!visTelaAberta()) return;
  visTelaEl.classList.remove('abre');
  limpaTelaVisual();
  if (peloHistorico !== true && visTelaNoHist) {
    visTelaNoHist = false;
    visTelaVoltaPend = true;
    clearTimeout(visTelaVoltaRelogio);
    visTelaVoltaRelogio = setTimeout(() => { visTelaVoltaPend = false; }, 1500);
    history.back();
  }
}
/* Registrado antes do popstate do visor de arquivos: se o visor estiver aberto por
   cima (ex.: o botão de baixar no celular), este voltar é DELE e a tela cheia continua. */
window.addEventListener('popstate', () => {
  if (visTelaVoltaPend) { visTelaVoltaPend = false; clearTimeout(visTelaVoltaRelogio); return; }
  if (visTelaAberta() && visTelaNoHist && !visorAberto()) {
    visTelaNoHist = false;
    fechaTelaVisual(true);
  }
});
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && visTelaAberta() && !visorAberto()) { ev.preventDefault(); fechaTelaVisual(); }
});

wrap.addEventListener('click', ev => {
  const bt = ev.target.closest ? ev.target.closest('button[data-visfull]') : null;
  if (!bt) return;
  const md = midias[bt.getAttribute('data-visfull')];
  if (md) abreTelaVisual(md);
  else mostraErro('Não reconheci este visual para abrir em tela cheia. Recarregue a conversa.');
});

const normaliza = s => String(s == null ? '' : s).trim().replace(/\s+/g, ' ');

/* Some com o balão otimista quando a mensagem de verdade aparece na thread.
   Casa pendente 'enviada' e também 'falhou' (um envio dado como perdido pode
   ter ido: timeout do lado de cá com o relay tendo entregado). Nunca casa
   'enviando', pra prévia de upload não sumir no meio. Só vale mensagem de
   quem escreve mais nova que o envio (ep do servidor, ou a hora local de criação
   quando o servidor não chegou a responder), pra um "ok" antigo não apagar um
   "ok" novo. Cada mensagem real consome um pendente só. */
function limpaPendentes() {
  if (!pendentes.length) return;
  const consumidas = new Set();
  pendentes = pendentes.filter(p => {
    if (p.estado !== 'enviada' && p.estado !== 'falhou') return true;
    const piso = (p.ep != null ? p.ep : p.epLocal) - 60;
    const achou = msgs.find(m => ehDono(m) && !consumidas.has(m.id) &&
      m.ep >= piso &&
      ((p.path && m.media && m.media.path === p.path) ||
       (p.anexos && m.media && p.anexos.some(a => a.path === m.media.path)) ||
       (p.texto && normaliza(m.text) === normaliza(p.casa || p.texto))));
    if (!achou) return true;
    consumidas.add(achou.id);
    soltaPrevias(p);
    return false;
  });
}

/* Recebe o evento "msgs" do stream ({novas, sumidas, avisos}) ou, por
   compatibilidade, uma lista simples de mensagens (/wait). */
function integra(d) {
  if (!d) return;
  const lista = Array.isArray(d);
  const novas = lista ? d : (d.novas || []);
  const sumidas = lista ? [] : (d.sumidas || []);
  if (sumidas.length) {
    // o id muda quando a mídia é resolvida depois: a versão velha sai
    const fora = new Set(sumidas);
    msgs = msgs.filter(m => !fora.has(m.id));
  }
  // Mais velha que a janela, com histórico ainda por trazer: entra pela rolagem. Sozinha, faria a próxima página pular o meio.
  // Janela que ficou vazia (outra sessão no lugar) aceita tudo.
  const piso = maisAntigas && msgs.length ? menorEp() : -Infinity;
  const vistos = new Set(msgs.map(m => m.id));
  const posicoes = new Map(msgs.map((m, i) => [m.id, i]));
  // a seta conta a resposta que chegou com a pessoa lendo lá em cima
  const longe = distanciaDoFim() >= 160, topoAntes = maiorEp();
  for (const m of novas) {
    if (posicoes.has(m.id)) { msgs[posicoes.get(m.id)] = m; continue; }
    if (!vistos.has(m.id) && m.ep >= piso) {
      msgs.push(m);
      vistos.add(m.id);
      if (longe && m.ep > topoAntes && ehAgente(m)) novasAbaixo++;
    }
  }
  msgs.sort((a, b) => a.ep - b.ep);
  limpaPendentes();
  render();
  atualizaSeta();
  if (!lista) trataAvisosThread(d.avisos);
  for (const f of ouvintesChegada.slice()) {
    try { f(novas); } catch (e) { console.warn('ouvinte de chegada falhou:', e); }
  }
}

/* ── Carregar: a página mais nova, e as antigas quando rola pra cima ─────── */
/* A tela pede só as últimas 60. Rolar até perto do topo traz mais 80, quantas
   vezes precisar, até o começo da conversa. */
const PAGINA = 60, PAGINA_ANTIGAS = 80;
let maisAntigas = true, carregandoAntigas = false;
/* Sobe a cada troca inteira de `msgs`: uma página pedida antes da troca chega
   depois e não pode ser colada na janela nova. */
let geracaoJanela = 0;

const menorEp = () => msgs.reduce((m, x) => Math.min(m, x.ep), Infinity);

/* Texto da faixa de erro posto pelo último carregar() que falhou (null se não há). */
let erroDoCarregar = null;

/* Devolve true se a página chegou e foi aplicada. */
async function carregar(primeiraVez) {
  let ok = false;
  try {
    let d = null;
    if (primeiraVez && historicoAntecipado) {
      const promessa = historicoAntecipado;
      historicoAntecipado = null;
      try { d = await promessa; } catch (e) {
        console.warn('histórico antecipado falhou (' + e.message + '); peço de novo pelo caminho normal');
      }
    }
    if (!d) d = await api(API + '/messages?limit=' + PAGINA);
    // resposta sem a lista (corpo interrompido no meio) é falha: não aplica nem limpa a faixa de erro
    if (!d || !Array.isArray(d.msgs)) throw new Error('a resposta do histórico chegou incompleta');
    const novas = d.msgs;
    if (primeiraVez || !msgs.length) {
      geracaoJanela++;
      msgs = novas;
      maisAntigas = !!d.mais_antigas;
    } else if (novas.length) {
      // a página nova manda em tudo do primeiro ep dela pra frente; o que veio
      // rolando pra cima (mais velho que isso) fica
      const piso = novas[0].ep;
      msgs = msgs.filter(m => m.ep < piso).concat(novas);
    }
    msgs.sort((a, b) => a.ep - b.ep);
    carregouUmaVez = true;
    limpaPendentes();
    render();
    if (primeiraVez) {
      rolagem.aoFim();
      // conversa curta ou página que não encheu a tela: já pede as antigas
      verificaBordas();
    }
    trataAvisosThread(d.avisos || []);
    for (const f of ouvintesChegada.slice()) {
      try { f([]); } catch (e) { console.warn('ouvinte de chegada falhou:', e); }
    }
    ok = true;
    // a conexão voltou: tira a faixa de erro, mas só se ainda for a que o carregar() pôs
    if (erroDoCarregar && (fErro.querySelector('.txt').textContent || '').indexOf(erroDoCarregar) === 0) mostraErro('');
    erroDoCarregar = null;
  } catch (e) {
    const jaCarregou = carregouUmaVez;
    if (fErro.querySelector('#audioTentar')) {
      // a faixa é a do áudio pendente: sobrescrever apagaria o único caminho para reenviar
      erroDoCarregar = null;
      console.warn('Não consegui carregar a conversa (' + e.message + '); a faixa do áudio com "Tentar de novo" foi preservada.');
    } else {
      erroDoCarregar = 'Não consegui carregar a conversa: ' + e.message;
      mostraErro(erroDoCarregar + (jaCarregou ? ' Tento de novo sozinho quando a conexão voltar.' : ''));
    }
    if (!carregouUmaVez) { carregouUmaVez = true; render(); }
  }
  return ok;
}

async function carregaAntigas() {
  if (carregandoAntigas || !maisAntigas || !msgs.length) return;
  carregandoAntigas = true;
  const geracao = geracaoJanela;
  let ok = false;
  render({ segurarPosicao: true });
  try {
    const d = await api(API + '/messages?limit=' + PAGINA_ANTIGAS + '&before=' +
                        encodeURIComponent(menorEp()));
    // a janela foi trocada no meio do pedido: esta página é de outro trecho
    if (geracao === geracaoJanela) {
      const ids = new Set(msgs.map(m => m.id));
      const antigas = (d.msgs || []).filter(m => !ids.has(m.id));
      msgs = antigas.concat(msgs);
      maisAntigas = !!d.mais_antigas && antigas.length > 0;
      ok = true;
    }
  } catch (e) {
    mostraErro('Não consegui trazer as mensagens antigas: ' + e.message);
  } finally {
    carregandoAntigas = false;
    render({ segurarPosicao: true });
  }
  // A página nova pode não ter enchido a tela e, com o scrollTop reposicionado,
  // o iPhone não dispara mais scroll: sem este encadeamento a rolagem parava.
  if (ok || geracao !== geracaoJanela) requestAnimationFrame(verificaBordas);
}

/* Leva ao fim da conversa. */
function voltaAoFim() {
  rolagem.aoFim();
  atualizaSeta();
}

function verificaBordas() {
  if (!chat.clientHeight || wrap.hidden) return;      // tela escondida (ou a lista de Resultados no lugar): não é rolagem de verdade
  if (chat.scrollTop < 600) carregaAntigas();
}
chat.addEventListener('scroll', verificaBordas, { passive: true });

/* Sentinelas fora do #wrap (o aplicaNos só mexe nos filhos dele). O evento de
   scroll sozinho falha no iPhone: com a inércia e o scrollTop reposicionado ele
   deixa de disparar, e o observador pega o mesmo caso por outro caminho. */
const sentTopo = document.createElement('div');
const sentFim = document.createElement('div');
for (const el of [sentTopo, sentFim]) {
  el.setAttribute('aria-hidden', 'true');
  el.style.cssText = 'height:1px;pointer-events:none';
}
chat.insertBefore(sentTopo, wrap);
chat.appendChild(sentFim);
if (typeof IntersectionObserver !== 'undefined') {
  const io = new IntersectionObserver(es => {
    if (es.some(e => e.isIntersecting)) verificaBordas();
  }, { root: chat, rootMargin: '600px 0px 600px 0px' });
  io.observe(sentTopo);
  io.observe(sentFim);
}

/* Cache no aparelho: ao abrir, a conversa aparece NA HORA com o que estava na
   tela da última vez, e a página nova chega por cima em seguida. Sai no logout. */
const CHAVE_CACHE = 'dgclaw:' + AGENTE.id + ':ultimas';
let cacheTimer = null;
function guardaCache() {
  if (cacheTimer) return;
  cacheTimer = setTimeout(() => {
    cacheTimer = null;
    try {
      const ultimas = msgs.slice(-PAGINA);
      localStorage.setItem(CHAVE_CACHE, JSON.stringify({ em: Date.now(), msgs: ultimas }));
    } catch (e) {
      console.warn('não consegui guardar a conversa no aparelho:', e.message);
    }
  }, 1500);
}
function leCache() {
  try {
    const d = JSON.parse(localStorage.getItem(CHAVE_CACHE) || 'null');
    if (d && Array.isArray(d.msgs) && d.msgs.length) return d.msgs;
  } catch (e) {
    console.warn('cache da conversa ilegível, ignorado:', e.message);
  }
  return null;
}
/* Sair apaga o que ficou guardado neste aparelho. */
$('formSair').addEventListener('submit', async ev => {
  ev.preventDefault();
  try {
    for (const k of Object.keys(localStorage)) if (k.indexOf('dgclaw:') === 0) localStorage.removeItem(k);
  } catch (e) { console.warn('não consegui limpar o aparelho ao sair:', e.message); }
  if (cacheMidias) await cacheMidias.limpar();
  ev.target.submit();
});

/* ── Stream: as mensagens chegam sozinhas (SSE) ──────────────────────────── */
/* Um EventSource só. Queda simples (rede, o servidor fechando depois de ~50
   min) o próprio navegador religa mandando Last-Event-ID. Se ele desistir
   (CLOSED: 401, 5xx, servidor fora), religo com espera crescente até 30 s. */
function maiorEp() {
  let ep = 0;
  for (const m of msgs) if (m.ep > ep) ep = m.ep;
  return ep;
}

function mudouStream() {
  pintaAtividade();
  if (streamAberto) {
    // só troca de volta pra "pronto" o que era estado de conexão
    if (ESTADOS_CONEXAO.includes(estadoEl.textContent) && !gravando && !esperando &&
        !falando) estadoOcioso();
  } else if (telaOciosa()) {
    estadoOcioso();
  }
}

let versaoVista = null;     // versao_js do primeiro "ola"; se mudar, o servidor foi atualizado

function ligaStream(salto) {
  if (religaTimer) { clearTimeout(religaTimer); religaTimer = null; }
  if (fonte) fonte.close();
  streamAberto = false;
  const ep = maiorEp();
  const since = salto ? Math.floor(salto.ep) - 1 : ep ? Math.floor(ep - 120) : 0;
  const es = new EventSource(API + '/stream?since=' + since);
  fonte = es;
  mudouStream();
  const abriu = () => {
    religaEspera = 3000;
    if (!streamAberto) {
      const religou = jaConectou;
      streamAberto = true; jaConectou = true; mudouStream();
      if (religou) { atualizaNaoLidas(); agendaLido(); atualizaResultados(); }
    }
  };
  /* Cada evento traz JSON; JSON ruim vira aviso no console com o começo do
     texto, nunca erro mudo. */
  const ouve = (nome, fn, marcaAberto) => es.addEventListener(nome, ev => {
    if (fonte !== es) return;
    if (marcaAberto) abriu();
    let d;
    try {
      d = JSON.parse(ev.data);
    } catch (e) {
      console.warn('stream: evento ' + nome + ' com JSON inválido (' + e.message + '):',
                   String(ev.data).slice(0, 200));
      return;
    }
    fn(d);
  });
  ouve('ola', d => {
    if (d && d.versao_js) {
      if (versaoVista === null) versaoVista = d.versao_js;
      else if (versaoVista !== d.versao_js) {
        console.warn('versão da tela mudou no servidor (' + versaoVista + ' -> ' + d.versao_js +
                     '): recarrego a página assim que a tela estiver ociosa');
        precisaRecarregar = true;
        tentaRecarregar();
      }
    }
  }, true);
  ouve('msgs', d => { const s = salto; salto = null; recebeMsgs(d, s); }, true);
  ouve('atividade', integraAtividade, false);
  ouve('foco', d => window.DGFoco && window.DGFoco.recebe(d), false);
  es.onerror = () => {
    if (fonte !== es) return;
    if (streamAberto) { streamAberto = false; mudouStream(); }
    if (es.readyState !== EventSource.CLOSED) return;   // o navegador religa sozinho
    console.warn('stream: conexão encerrada em ' + API + '/stream, religo em ' +
                 (religaEspera / 1000) + ' s');
    const espera = religaEspera;
    religaEspera = Math.min(religaEspera * 2, 30000);
    religaTimer = setTimeout(() => {
      religaTimer = null;
      // carregar() primeiro: se a sessão caiu, é ele que leva pro login
      carregar(false).then(() => ligaStream());
    }, espera);
  };
}

/* O iPhone mata a conexão com o app em segundo plano: ao voltar, conexão nova
   e a thread recarregada. */
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  /* O fetch que estava no ar quando o app foi pro fundo pode nunca voltar.
     Passados 90 s, o balão vira 'falhou' (com reenviar); se a resposta ainda
     chegar depois, mandaTexto promove pra 'enviada'. */
  for (const p of pendentes) {
    if (p.estado === 'enviando' && Date.now() - p.tentouEm > 90000) {
      marcaFalhou(p, 'o envio ficou pendurado enquanto o app estava em segundo plano');
    }
  }
  ligaStream();
  carregar(false);
});

/* ── Página velha: o servidor avisa no "ola" que o JS mudou ─────────────── */
/* Recarregar joga fora o que só existe na memória desta página: gravação,
   espera, chip de anexo, texto no campo e balão ainda não resolvido. Então só
   recarrega com tudo isso vazio, e tenta de novo a cada 5 s. */
let precisaRecarregar = false, recargaTimer = null;

function podeRecarregar() {
  // texto digitado ou formulário aberto na Mesa ao lado também se perderia na recarga
  if (window.DGMesaLado && window.DGMesaLado.rascunhoNoQuadro()) return false;
  return telaOciosa() && !anexos.length && !entrada.value.trim() &&
         !pendentes.some(p => p.estado === 'enviando' || p.estado === 'falhou' ||
                              p.estado === 'fila');
}

function tentaRecarregar() {
  if (!precisaRecarregar) return;
  if (podeRecarregar()) {
    console.warn('recarregando a página pra pegar o JS novo');
    location.reload();
    return;
  }
  if (!recargaTimer) recargaTimer = setInterval(tentaRecarregar, 5000);
}

/* Rede de segurança: o stream é a via principal; isto só pega o que ele
   perder por algum motivo que eu não previ. */
function ligaResync() {
  if (resyncTimer) return;
  resyncTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && !gravando) carregar(false);
  }, 90000);
}

/* ── Visor de arquivos ────────────────────────────────────────────────────
   Foto, vídeo e áudio abrem direto do arquivo. PDF abre numa moldura (no
   computador) e todo o resto vira um cartão com "abrir" e "baixar". O X fica
   sempre no topo (abaixo do notch), e o "voltar" do sistema fecha o visor em
   vez de sair da conversa (pushState ao abrir, popstate fecha). */
let lbMid = null;
let visorNoHistorico = false, voltaPendente = false, voltaRelogio = null;
const visorAberto = () => lightbox.classList.contains('abre');
const btnLbFechar = $('lbFechar');
const lbTopo = lightbox.querySelector('.lbtopo');
// o X vai pra esquerda, onde o polegar procura o "voltar" no iPhone
if (lbTopo && lbTopo.firstElementChild !== btnLbFechar) lbTopo.prepend(btnLbFechar);
btnLbFechar.setAttribute('aria-label', 'Fechar o arquivo e voltar pra conversa');

function marcaHistorico() {
  try {
    history.pushState(Object.assign({}, history.state || {}, { dgVisor: 1 }), '');
    visorNoHistorico = true;
  } catch (e) {
    visorNoHistorico = false;
    console.warn('visor sem entrada no histórico:', e.message);
  }
}
window.addEventListener('popstate', () => {
  if (voltaPendente) {
    voltaPendente = false;
    clearTimeout(voltaRelogio);
    // abriu outro arquivo antes do back terminar: empilha agora
    if (visorAberto() && !visorNoHistorico) marcaHistorico();
    return;
  }
  if (visorAberto() && visorNoHistorico) {
    visorNoHistorico = false;
    fechaLightbox(true);
  }
});

const ICONE_DOC = { document: 'file', photo: 'image', video: 'video', audio: 'mic', voice: 'mic' };

function cartaoDoc(md) {
  const ico = dsIcone(ICONE_DOC[md.kind] || 'package');
  const tam = md.bytes ? tamanhoHumano(md.bytes) : '';
  return `<div class="vcard"><div class="ico" aria-hidden="true">${ico}</div>` +
    `<b>${esc(md.nome || 'arquivo')}</b>` +
    `<small>${esc(tam)}${tam ? ' · ' : ''}Esse tipo de arquivo não abre aqui dentro.</small>` +
    `<a href="${esc(md.url)}" target="_blank" rel="noopener">Abrir em outra aba</a>` +
    `<a class="sec" href="${esc(md.url)}" download="${esc(md.nome || '')}">Baixar</a></div>`;
}

/* Zoom só da FOTO aberta no visor (a página nunca amplia; ver sem-zoom.js).
   Pinça de dois dedos de 1x a 4x, um dedo arrasta quando ampliada, duplo toque
   alterna 1x/2x. Cada abertura cria uma <img> nova, então volta a 1x ao fechar. */
function ativaZoomImagem(img) {
  img.dataset.zoomProprio = '1';
  img.draggable = false;
  img.style.touchAction = 'none';
  img.style.transformOrigin = 'center center';
  let esc = 1, tx = 0, ty = 0;
  let dist0 = 0, esc0 = 1, ini = null, ultimoToque = 0, moveu = false;
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const aplica = () => {
    if (esc <= 1.02) { esc = 1; tx = 0; ty = 0; }
    const mx = img.offsetWidth * (esc - 1) / 2, my = img.offsetHeight * (esc - 1) / 2;
    tx = Math.max(-mx, Math.min(mx, tx));
    ty = Math.max(-my, Math.min(my, ty));
    img.style.transform = esc === 1 ? '' : 'translate(' + tx + 'px,' + ty + 'px) scale(' + esc + ')';
  };
  const alterna = () => { esc = esc > 1 ? 1 : 2; tx = 0; ty = 0; aplica(); };
  img.addEventListener('touchstart', ev => {
    moveu = false;
    if (ev.touches.length === 2) { dist0 = dist(ev.touches) || 1; esc0 = esc; ini = null; }
    else if (ev.touches.length === 1) ini = { x: ev.touches[0].clientX, y: ev.touches[0].clientY, tx, ty };
  }, { passive: true });
  img.addEventListener('touchmove', ev => {
    ev.preventDefault();
    if (ev.touches.length === 2 && dist0) {
      moveu = true;
      esc = Math.max(1, Math.min(4, esc0 * dist(ev.touches) / dist0));
      aplica();
    } else if (ev.touches.length === 1 && ini && esc > 1) {
      const dx = ev.touches[0].clientX - ini.x, dy = ev.touches[0].clientY - ini.y;
      if (Math.abs(dx) + Math.abs(dy) > 6) moveu = true;
      tx = ini.tx + dx; ty = ini.ty + dy;
      aplica();
    }
  }, { passive: false });
  img.addEventListener('touchend', ev => {
    if (ev.touches.length) { ini = null; return; }
    ini = null;
    if (moveu) { ultimoToque = 0; return; }
    const agora = Date.now();
    if (agora - ultimoToque < 300) { ultimoToque = 0; ev.preventDefault(); alterna(); }
    else ultimoToque = agora;
  }, { passive: false });
  if (!ehToque) img.addEventListener('dblclick', alterna);
}

function abreLightbox(mid, opt) {
  const md = midias[mid];
  if (!md) return;
  // visual (vis-*.html) abre desenhado, em tela cheia; `texto` pede o visor de arquivo
  if (ehVisual(md) && !(opt && opt.texto)) { abreTelaVisual(md); return; }
  const jaAberto = visorAberto();
  lbCorpo.innerHTML = '';
  lbMid = mid;
  lbNome.textContent = md.nome || 'arquivo';
  lbBaixar.href = md.url;
  lbBaixar.setAttribute('download', md.nome || '');
  const ehPdf = /\.pdf$/i.test(md.nome || '');
  if (md.kind === 'photo') {
    const img = document.createElement('img');
    img.alt = md.nome || 'foto';
    img.src = md.url;
    img.onerror = () => { lbCorpo.innerHTML = cartaoDoc(md); };
    ativaZoomImagem(img);
    lbCorpo.appendChild(img);
  } else if (md.kind === 'video') {
    const v = document.createElement('video');
    v.controls = true; v.autoplay = true; v.playsInline = true; v.src = md.url;
    v.onerror = () => { lbCorpo.innerHTML = cartaoDoc(md); };
    lbCorpo.appendChild(v);
  } else if (md.kind === 'audio' || md.kind === 'voice') {
    const a = document.createElement('audio');
    a.controls = true; a.autoplay = true; a.src = md.url;
    lbCorpo.appendChild(a);
  } else if (ehPdf && !ehToque) {
    const f = document.createElement('iframe');
    f.src = md.url;
    f.title = md.nome || 'PDF';
    lbCorpo.appendChild(f);
  } else {
    lbCorpo.innerHTML = cartaoDoc(md);
  }
  lightbox.classList.add('abre');
  if (!jaAberto) {
    if (!voltaPendente) marcaHistorico();
    else visorNoHistorico = false;      // empilha quando o back pendente chegar
  }
}

function fechaLightbox(peloHistorico) {
  if (!visorAberto()) return;
  lightbox.classList.remove('abre');
  lbCorpo.innerHTML = '';       // para o vídeo/áudio de tocar ao fechar
  lbMid = null;
  if (peloHistorico !== true && visorNoHistorico) {
    // tira do histórico a entrada que o abrir empilhou
    visorNoHistorico = false;
    voltaPendente = true;
    clearTimeout(voltaRelogio);
    voltaRelogio = setTimeout(() => { voltaPendente = false; }, 1500);
    history.back();
  }
}
btnLbFechar.onclick = () => fechaLightbox();
lightbox.addEventListener('click', ev => {
  // tocar fora da foto fecha; no cartão não, que o toque ali é nos botões
  if (ev.target === lightbox || ev.target === lbCorpo) fechaLightbox();
});
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && visorAberto()) { ev.preventDefault(); fechaLightbox(); }
});

/* Link pra um arquivo do próprio app (o agente escreveu a URL na mensagem):
   abre no visor em vez de navegar. */
const RE_URL_MIDIA = /^\/api\/v1\/media\/([^/?#]+)(?:\/.*)?$/;
document.addEventListener('click', ev => {
  const a = ev.target.closest ? ev.target.closest('a[href]') : null;
  if (!a || a === lbBaixar || a.hasAttribute('download') || a.closest('#lightbox')) return;
  let u;
  try { u = new URL(a.getAttribute('href'), location.href); } catch (e) { return; }
  if (u.host !== location.host) return;
  const m = RE_URL_MIDIA.exec(u.pathname);
  if (!m || !midias[m[1]]) return;
  ev.preventDefault();
  ev.stopPropagation();
  destravarAudio();
  abreLightbox(m[1]);
}, true);

/* App instalado no iPhone: link de fora abria numa janela do sistema POR CIMA
   do app, e a pessoa ficava presa nela. O esquema x-safari-https (iOS 17 em
   diante) entrega o endereço pro Safari de verdade. No navegador comum e fora
   do iPhone nada muda: o target=_blank já abre aba nova. */
const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
document.addEventListener('click', ev => {
  if (!IOS || !document.documentElement.classList.contains('pwa')) return;
  if (ev.defaultPrevented) return;
  const a = ev.target.closest ? ev.target.closest('a[href]') : null;
  if (!a || a.hasAttribute('download')) return;
  let u;
  try { u = new URL(a.getAttribute('href'), location.href); } catch (e) { return; }
  if (u.origin === location.origin || !/^https?:$/.test(u.protocol)) return;
  ev.preventDefault();
  location.href = 'x-safari-' + u.href;
});

/* Baixar no app instalado no iPhone: o link com `download` levava a janela do app para o arquivo, sem volta.
   Aqui o app não navega (ver baixarNoPwaIos em conversa-puro.js). Fora do app instalado nada muda. */
const baixaCache = {};
function baixaNoPwaIos(url, nome) {
  // modo escondido ligado: a folha do iPhone mostraria o nome e a prévia do arquivo, que a tela esconde
  if (document.body.classList.contains('sigilo')) { mostraAviso('Desligue o modo escondido (o olho) para baixar o arquivo.'); return Promise.resolve({ via: 'bloqueado' }); }
  return PURO.baixarNoPwaIos(url, nome, {
    fetch: (u, o) => fetch(u, o), nav: navigator, cache: baixaCache,
    criarArquivo: (blob, n, tipo) => new File([blob], n, { type: tipo }),
    bloqueado: () => document.body.classList.contains('sigilo'),
    semArquivoEmMemoria: /\/final\//.test(url),
    abrir: u => window.open(u, '_blank', 'noopener'),
  }).then(r => {
    if (r.via === 'segundo-toque') mostraAviso('O arquivo está pronto. Toque em Baixar mais uma vez para salvar.');
    else if (r.via === 'erro') mostraAviso('Não consegui baixar o arquivo (' + r.erro + ').');
    else if (r.via === 'bloqueado') mostraAviso('O modo escondido foi ligado: o arquivo não foi aberto. Desligue o olho e baixe de novo.');
    return r;
  });
}
document.addEventListener('click', ev => {
  if (!IOS || !document.documentElement.classList.contains('pwa')) return;
  const a = ev.target.closest ? ev.target.closest('a[download][href]') : null;
  if (!a) return;
  let u;
  try { u = new URL(a.getAttribute('href'), location.href); } catch (e) { return; }
  if (u.origin !== location.origin) return;
  ev.preventDefault();
  ev.stopPropagation();
  baixaNoPwaIos(u.href, a.getAttribute('download') || '');
}, true);

async function copiaTexto(t) {
  try {
    await navigator.clipboard.writeText(t);
    setEstado('texto copiado');
    return true;
  } catch (e) {
    mostraErro('O navegador não deixou copiar (' + e.message + '). Segure o texto ' +
               'no balão e use o "Copiar" do sistema.');
    return false;
  }
}

/* O quadradinho do bloco copia só o que está dentro dele. */
function copiaDoBloco(ev) {
  const bt = ev.target.closest ? ev.target.closest('.codcopia') : null;
  if (!bt) return;
  ev.preventDefault();
  ev.stopPropagation();
  const pre = bt.parentElement ? bt.parentElement.querySelector('pre') : null;
  if (!pre) return;
  copiaTexto(pre.textContent).then(ok => {
    if (!ok) return;
    bt.classList.add('ok');
    setTimeout(() => bt.classList.remove('ok'), 1600);
  });
}
wrap.addEventListener('click', copiaDoBloco, true);

wrap.addEventListener('click', ev => {
  const alvo = ev.target.closest ? ev.target.closest('.mid[data-mid], .cartaoarq[data-mid]') : null;
  if (alvo) { destravarAudio(); abreLightbox(alvo.getAttribute('data-mid')); }
});

const ehToque = !!(window.matchMedia && matchMedia('(pointer: coarse)').matches) ||
  /iPhone|iPad|iPod|Android/i.test(navigator.userAgent || '');

/* ── Mandar arquivo (qualquer tipo: foto, vídeo, áudio, PDF, zip, planilha, código...) ── */
/* Um arquivo por pedido (POST /upload, multipart). O limite real é o do servidor
   (DGCLAW_WEB_MAX_UPLOAD_MB) e vem em /api/v1/agents; recusar aqui, antes de subir, evita
   gastar o 4G do celular num envio que o servidor ia devolver com 413. */
const TETO_UPLOAD = caps.limiteUpload > 0 ? caps.limiteUpload : 50 * 1024 * 1024;

function kindLocal(file) {
  const t = (file.type || '').toLowerCase();
  const n = (file.name || '').toLowerCase();
  if (t.startsWith('image/') || /\.(jpe?g|png|gif|webp|heic|heif|bmp)$/.test(n)) return 'photo';
  if (t.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv|3gp)$/.test(n)) return 'video';
  if (t.startsWith('audio/') || /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac)$/.test(n)) return 'audio';
  return 'document';
}

/* Vários anexos numa mensagem. Cada arquivo colado, arrastado ou escolhido ENTRA na
   fila do chip, na ordem, e já começa a subir (upload com enviar=0: fica
   guardado no servidor, nada sai pra agente). O Enter manda o texto e os ids
   de todos juntos pelo /send. Se um não sobe, a mensagem não sai: o cartão dele
   mostra o erro com "tentar de novo", e a pessoa decide. */
const MAX_ANEXOS = 10;          // teto de arquivos por mensagem
const SUBIDAS_JUNTAS = 2;       // em paralelo, sem afogar o 4G do iPhone
let seqAnexo = 0;
let enviarQuandoSubir = false;  // Enter apertado com anexo ainda subindo
let gestoAnexosEm = 0;           // instante desse Enter: pertence aos anexos que esperam, não à janela

/* Sobe um anexo (ou tenta de novo). Resposta de tentativa velha, ou de anexo
   já removido, não mexe em nada. */
function subirAnexo(a) {
  const tentativa = ++a.tentativa;
  a.estado = 'subindo';
  a.pct = 0;
  a.erro = null;
  atualizaCartao(a);
  const fd = new FormData();
  fd.append('file', a.file, a.nome);
  fd.append('enviar', '0');
  fd.append('cliente_id', a.cid);
  const xhr = new XMLHttpRequest();
  a.xhr = xhr;
  xhr.open('POST', API + '/upload');
  xhr.timeout = 600000;
  const vale = () => anexos.includes(a) && a.tentativa === tentativa;
  xhr.upload.onprogress = ev => {
    if (!ev.lengthComputable || !vale()) return;
    // 100% do envio ainda não é "pronto": falta o servidor gravar (e transcrever áudio)
    const pct = Math.min(99, Math.round(100 * ev.loaded / ev.total));
    if (pct !== a.pct) { a.pct = pct; atualizaCartao(a); pintaInfoAnexos(); }
  };
  const acaba = () => { if (a.xhr === xhr) a.xhr = null; };
  const falha = motivo => {
    acaba();
    if (!vale()) return;
    falhaAnexo(a, motivo);
  };
  xhr.onload = () => {
    if (xhr.status === 401) {
      irParaLogin('/login?next=' + encodeURIComponent(AQUI));
      return;
    }
    let d = null;
    try {
      d = JSON.parse(xhr.responseText);
    } catch (e) {
      console.warn('upload de anexo: resposta não é JSON (status ' + xhr.status + '):',
                   String(xhr.responseText).slice(0, 200));
    }
    if (xhr.status < 200 || xhr.status >= 300 || !d || d.ok === false || !d.anexo) {
      falha((d && d.erro) || ('o app respondeu ' + xhr.status));
      return;
    }
    acaba();
    if (!vale()) return;
    prontoAnexo(a, d);
  };
  xhr.onerror = () => falha('a rede caiu no meio do upload');
  xhr.ontimeout = () => falha('o app não respondeu em 10 min');
  xhr.onabort = () => acaba();
  xhr.send(fd);
}

function falhaAnexo(a, motivo) {
  a.estado = 'falhou';
  a.erro = motivo;
  a.pct = null;
  atualizaCartao(a);
  pintaInfoAnexos();
  const quem = '"' + a.nome + '"';
  if (enviarQuandoSubir) {
    enviarQuandoSubir = false;
    mostraErro('A mensagem NÃO saiu: o anexo ' + quem + ' não subiu (' + motivo +
               '). Toque em "tentar de novo" no cartão dele, ou tire ele no X, ' +
               'e envie de novo.');
    setEstado('anexo não subiu', true);
  } else {
    mostraErro('O anexo ' + quem + ' não subiu (' + motivo + '). Toque em ' +
               '"tentar de novo" no cartão dele ou tire ele no X.');
  }
  tocaSubidas();
}

function prontoAnexo(a, d) {
  if (d.media) midias[d.media.id] = d.media;
  a.estado = 'pronto';
  a.pct = null;
  a.id = d.anexo.id;
  a.path = d.anexo.path;
  if (d.anonimizado) {
    const n = d.anonimizado.contagem || 0;
    a.anonTexto = d.anonimizado.id ? 'Anonimizado: ' + n + (n === 1 ? ' dado trocado' : ' dados trocados') : 'Enviado SEM anonimizar';
    const tam = a.el && a.el.querySelector('.anxtam');
    if (tam) { tam.textContent = a.anonTexto; tam.classList.add('anon'); }
    if (Array.isArray(d.anonimizado.avisos) && d.anonimizado.avisos.length) mostraAviso(d.anonimizado.avisos.join(' '));
  }
  atualizaCartao(a);
  pintaInfoAnexos();
  tocaSubidas();
  if (enviarQuandoSubir && anexos.every(x => x.estado === 'pronto')) despachaAnexos();
}

/* Põe pra subir os que estão na fila, até SUBIDAS_JUNTAS de cada vez. */
function tocaSubidas() {
  while (anexos.filter(a => a.estado === 'subindo').length < SUBIDAS_JUNTAS) {
    const prox = anexos.find(a => a.estado === 'espera');
    if (!prox) break;
    subirAnexo(prox);
  }
}

/* Enter com anexos. Tudo pronto: manda já. Algum falhou: não manda, explica.
   Algum ainda subindo: manda sozinho quando o último terminar. */
function enviarComAnexos(gestoEm) {
  const falhos = anexos.filter(a => a.estado === 'falhou');
  if (falhos.length) {
    mostraErro('A mensagem não saiu: ' + (falhos.length === 1
      ? 'o anexo "' + falhos[0].nome + '" não subiu'
      : falhos.length + ' anexos não subiram (' + falhos.map(a => a.nome).join(', ') + ')') +
      '. Toque em "tentar de novo" no cartão, ou tire no X, e envie de novo.');
    return;
  }
  if (anexos.every(a => a.estado === 'pronto')) { despachaAnexos(gestoEm); return; }
  enviarQuandoSubir = true;
  gestoAnexosEm = gestoEm;
  mostraErro('');
  pintaInfoAnexos();
  setEstado('esperando os anexos subirem…');
}

/* Tudo subiu: o chip esvazia e vira um balão com o texto e as prévias. As URLs
   locais das prévias passam pro balão (ele é que as libera depois). */
function despachaAnexos(gestoEm) {
  if (gestoEm === undefined) gestoEm = gestoAnexosEm;   // veio do fim do upload
  enviarQuandoSubir = false;
  gestoAnexosEm = 0;
  if (bloqueioDaTela(gestoEm)) {
    // o texto e os anexos ficam no campo, e o dono envia de novo
    estadoOcioso();
    return;
  }
  const lista = anexos.map(a => ({ id: a.id, kind: a.kind, nome: a.nome, path: a.path,
                                   bytes: a.bytes, previa: a.semPrevia ? null : a.url }));
  for (const a of anexos) if (a.semPrevia && a.url) URL.revokeObjectURL(a.url);
  anexos = [];
  pintaAnexos();
  const t = entrada.value.trim();
  entrada.value = '';
  ajustaCampo();
  vozNoCampo = false;
  enviarTexto(t, lista, { gestoEm });
}

btnAnexo.innerHTML = dsIcone('plus');   // o botão abre o pop-up do +
btnAnexo.onclick = ev => {
  if (gravando) { cancelaGravacao(); return; }   // durante a gravação o + vira X
  destravarAudio();
  // o pop-up do + (anexos-menu.js); sem ele, o seletor de arquivos direto
  if (window.DGAnexosMenu) { window.DGAnexosMenu.alterna(ev.detail === 0, anexaArquivos); return; }
  inputArquivo.click();
};
/* O + também passa pelo chip: anexa, mostra a prévia, a legenda vai no campo
   e só o Enter (ou seta de enviar) manda, tudo numa mensagem só. O input
   tem `multiple`: no iPhone dá pra marcar várias fotos de uma vez. */
inputArquivo.onchange = () => {
  const fs = Array.from(inputArquivo.files || []);
  inputArquivo.value = '';     // escolher o MESMO arquivo de novo tem que disparar
  anexaArquivos(fs);
};

/* ── Anexo pendente: colar (Ctrl+V) ou arrastar ───────────────────────────── */
/* Print colado ou arquivo solto na thread não vai na hora: vira um cartão no
   chip acima do campo (sobe em segundo plano), a pessoa escreve a legenda se
   quiser, e o Enter (ou seta de enviar) manda tudo junto. */
const PLACEHOLDER_ORIGINAL = entrada.placeholder;
const raiz = document.documentElement;

/* O chip aumenta a barra de baixo, e as faixas de aviso (e o #chat fora do modo
   app) se posicionam por --barra-h: sem isto o chip ficaria por cima da faixa. */
function ajustaBarra() {
  // a faixa de miniaturas tem uns 150 px: o observador de rolagem mantém quem estava
  // no fim no fim, em vez de empurrar a última mensagem pra baixo da barra
  raiz.style.removeProperty('--barra-h');
  // o campo crescido (texto longo) também aumenta a barra
  const extra = (anexoChip.hidden ? 0 : anexoChip.offsetHeight + 6) +
                Math.max(0, entrada.offsetHeight - CAMPO_MIN);
  if (extra) {
    const base = parseFloat(getComputedStyle(raiz).getPropertyValue('--barra-h')) || 104;
    raiz.style.setProperty('--barra-h', Math.ceil(base + extra) + 'px');
  }
}

/* O campo cresce de 1 até 4 linhas com o texto (colar um texto longo agora dá
   pra ver o que vai sair, pedido de 03/10/2026); dali pra frente rola por
   dentro. Chamado a cada digitação e sempre que o código muda o valor. */
const CAMPO_MIN = 46, CAMPO_LINHAS = 4;
function ajustaCampo() {
  if (!entrada.value && !gravando && !micAbrindo && !micTxt.textContent) btnMic.classList.remove('fixo');
  const antes = entrada.offsetHeight;
  entrada.style.height = CAMPO_MIN + 'px';
  const cs = getComputedStyle(entrada);
  const linha = parseFloat(cs.lineHeight) || 20;
  const max = Math.ceil(linha * CAMPO_LINHAS + parseFloat(cs.paddingTop) +
                        parseFloat(cs.paddingBottom) + 2);
  // vazio: 1 linha (o placeholder comprido no celular não conta)
  const quer = entrada.value ? entrada.scrollHeight + 2 : CAMPO_MIN;
  const h = Math.max(CAMPO_MIN, Math.min(quer, max));
  entrada.style.height = h + 'px';
  entrada.style.overflowY = quer > max ? 'auto' : 'hidden';
  const l1 = entrada.parentElement;
  if (l1) l1.classList.toggle('cresceu', h > CAMPO_MIN);
  if (h !== antes) {
    ajustaBarra();
    if (typeof posicionaSeta === 'function') posicionaSeta();
  }
}
entrada.addEventListener('input', ajustaCampo);

/* O cartão de cada anexo é montado uma vez (a miniatura não pisca a cada 1% de
   progresso); depois só o estado dele muda. */
function criaCartao(a) {
  const el = document.createElement('div');
  el.className = 'anx';
  el.setAttribute('role', 'listitem');
  el.dataset.anx = String(a.n);
  let mid;
  if (a.url && a.kind === 'photo') {
    mid = `<img alt="${esc(a.nome)}" src="${a.url}">`;
  } else if (a.url && a.kind === 'video') {
    mid = `<video src="${a.url}" muted playsinline preload="metadata"></video>` +
          '<span class="anxplay" aria-hidden="true">' + dsIcone('play') + '</span>';
  } else {
    mid = `<span class="anxico">${dsIcone(rotuloDe(a.kind).ico)}</span>`;
  }
  el.innerHTML =
    `<div class="anxmid">${mid}<span class="anxest"></span></div>` +
    `<div class="anxnome" title="${esc(a.nome)}">${esc(a.nome)}</div>` +
    `<div class="anxtam">${esc(tamanhoHumano(a.bytes))}</div>` +
    `<button class="anxde" type="button" hidden>tentar de novo</button>` +
    `<button class="anxx" type="button" aria-label="Tirar ${esc(a.nome)} da mensagem">${dsIcone('x')}</button>`;
  // imagem que o navegador não desenha (HEIC no Chrome): fica o ícone, o envio segue
  const img = el.querySelector('img');
  if (img) {
    img.onerror = () => {
      a.semPrevia = true;
      img.replaceWith(Object.assign(document.createElement('span'),
                                    { className: 'anxico', innerHTML: dsIcone('camera') }));
    };
  }
  a.el = el;
  return el;
}

function atualizaCartao(a) {
  if (!a.el) return;
  const est = a.el.querySelector('.anxest');
  a.el.dataset.estado = a.estado;
  if (a.estado === 'subindo') a.el.style.setProperty('--pct', (a.pct || 0) + '%');
  est.innerHTML = a.estado === 'subindo' ? a.pct + '%'
    : a.estado === 'espera' ? 'na fila'
    : a.estado === 'falhou' ? dsIcone('alert') + ' não subiu' : dsIcone('check');
  a.el.title = a.estado === 'falhou' ? a.nome + ': ' + a.erro : a.nome;
  a.el.querySelector('.anxde').hidden = a.estado !== 'falhou';
}

/* A linha embaixo das miniaturas: quantos, quanto falta e o que deu errado. */
function pintaInfoAnexos() {
  pintaInfoAnexosTexto();
  // o cartão que falhou ganha o botão "tentar de novo" e a linha pode quebrar:
  // a barra cresce, e as faixas de aviso sobem junto (senão cobrem o X)
  ajustaBarra();
}

function pintaInfoAnexosTexto() {
  if (!anexos.length) { anexoInfo.textContent = ''; anexoInfo.classList.remove('erro'); return; }
  const n = anexos.length;
  const falhos = anexos.filter(a => a.estado === 'falhou');
  const faltam = anexos.filter(a => a.estado === 'subindo' || a.estado === 'espera').length;
  let t = n === 1 ? '1 anexo' : n + ' anexos';
  if (falhos.length) {
    t += ' · ' + falhos.map(a => a.nome + ': ' + a.erro).join(' · ');
  } else if (faltam) {
    t += ' · ' + (n - faltam) + ' de ' + n + ' prontos, subindo o resto' +
         (enviarQuandoSubir ? ' (a mensagem sai sozinha quando terminar)' : '');
    // arquivo grande (em pedaços): quanto já foi, em MB, que 1% de 500 MB demora
    const gr = anexos.find(a => a.estado === 'subindo' && a.subidos != null);
    if (gr) t += ' · ' + gr.nome + ': ' + tamanhoHumano(gr.subidos) + ' de ' + tamanhoHumano(gr.bytes);
  } else {
    t += ' · prontos, Enter envia tudo junto';
  }
  if (n >= MAX_ANEXOS) t += ' (máximo de ' + MAX_ANEXOS + ')';
  anexoInfo.textContent = t;
  anexoInfo.classList.toggle('erro', falhos.length > 0);
}

/* Põe os cartões na ordem da fila e mostra ou esconde o chip. */
function pintaAnexos() {
  for (const el of Array.from(anexoLista.children)) {
    if (!anexos.some(a => a.el === el)) el.remove();
  }
  for (const a of anexos) {
    anexoLista.appendChild(a.el || criaCartao(a));   // appendChild reordena se já existe
    atualizaCartao(a);
  }
  anexoChip.hidden = !anexos.length;
  entrada.placeholder = anexos.length ? 'Legenda (opcional), Enter envia'
                                      : PLACEHOLDER_ORIGINAL;
  pintaInfoAnexos();
}

function tiraAnexo(a) {
  if (a.xhr) { try { a.xhr.abort(); } catch (e) { /* já acabou */ } }
  a.xhr = null;
  if (a.url) URL.revokeObjectURL(a.url);
  anexos = anexos.filter(x => x !== a);
  pintaAnexos();
  tocaSubidas();
  if (!anexos.length) {
    if (enviarQuandoSubir) { enviarQuandoSubir = false; estadoOcioso(); }
    mostraErro('');
  } else if (enviarQuandoSubir && anexos.every(x => x.estado === 'pronto')) {
    despachaAnexos();
  } else if (!anexos.some(x => x.estado === 'falhou')) {
    mostraErro('');
  }
}

/* Acrescenta (nunca substitui) os arquivos ao chip, na ordem em que vieram. */
function anexaArquivos(lista) {
  const fs = Array.from(lista || []).filter(Boolean);
  if (!fs.length) return;
  const recusados = [], deFora = [];
  for (const f of fs) {
    const nome = f.name || 'sem nome';
    if (f.size === 0) { recusados.push('"' + nome + '" tem 0 byte'); continue; }
    if (f.size > TETO_UPLOAD) {
      recusados.push('"' + nome + '" tem ' + tamanhoHumano(f.size) +
                     ' e o limite aqui é ' + Math.round(TETO_UPLOAD / 1048576) + ' MB');
      continue;
    }
    if (anexos.length >= MAX_ANEXOS) { deFora.push(nome); continue; }
    const kind = kindLocal(f);
    anexos.push({
      n: ++seqAnexo, file: f, kind: kind, nome: nome, bytes: f.size,
      url: (kind === 'photo' || kind === 'video') ? URL.createObjectURL(f) : null,
      estado: 'espera', pct: null, erro: null, id: null, path: null, xhr: null,
      tentativa: 0, el: null, semPrevia: false, cid: novoClienteId(),
    });
  }
  const avisos = [];
  if (recusados.length) avisos.push('Não anexei: ' + recusados.join('; ') + '.');
  if (deFora.length) {
    avisos.push('Cabem até ' + MAX_ANEXOS + ' anexos por mensagem e ' +
                (deFora.length === 1 ? 'ficou de fora "' + deFora[0] + '"'
                                     : 'ficaram de fora ' + deFora.length + ' (' +
                                       deFora.join(', ') + ')') +
                '. Envie esta e mande o resto na próxima.');
  }
  if (avisos.length) mostraErro(avisos.join(' '));
  pintaAnexos();
  tocaSubidas();
  entrada.focus();
}

anexoLista.addEventListener('click', ev => {
  const bt = ev.target.closest ? ev.target.closest('button') : null;
  const card = bt && bt.closest('.anx');
  if (!card) return;
  const a = anexos.find(x => String(x.n) === card.dataset.anx);
  if (!a) return;
  if (bt.classList.contains('anxx')) {
    tiraAnexo(a);
    entrada.focus();
  } else if (bt.classList.contains('anxde')) {
    mostraErro('');
    a.estado = 'espera';
    atualizaCartao(a);
    pintaInfoAnexos();
    tocaSubidas();
  }
});

/* Todos os arquivos do que foi colado: print, várias imagens copiadas de uma
   vez, ou arquivos copiados no Finder/Explorer. */
function arquivosColados(ev) {
  const dt = ev.clipboardData;
  if (!dt) return [];
  const doItens = [];
  for (const it of Array.from(dt.items || [])) {
    if (it.kind === 'file') {
      const f = it.getAsFile();
      if (f) doItens.push(f);
    }
  }
  return doItens.length ? doItens : Array.from(dt.files || []);
}

/* O campo é um <textarea> comum: o evento paste nativo já entrega a imagem, sem
   precisar do navigator.clipboard.read(). O listener no document cobre o colar
   com o foco fora do campo. */
function aoColar(ev) {
  const fs = arquivosColados(ev);
  if (!fs.length) return;       // texto colado segue o caminho normal
  ev.preventDefault();
  ev.stopPropagation();
  anexaArquivos(fs);
}
entrada.addEventListener('paste', aoColar);
document.addEventListener('paste', ev => { if (ev.target !== entrada) aoColar(ev); });

const temArquivo = ev => ev.dataTransfer &&
  Array.from(ev.dataTransfer.types || []).includes('Files');
chat.addEventListener('dragover', ev => {
  if (!temArquivo(ev)) return;
  ev.preventDefault();
  ev.dataTransfer.dropEffect = 'copy';
});
chat.addEventListener('drop', ev => {
  if (!temArquivo(ev)) return;
  ev.preventDefault();
  const fs = Array.from((ev.dataTransfer.files) || []);
  if (fs.length) anexaArquivos(fs);
  else console.warn('drop na thread sem arquivo legível:', ev.dataTransfer.types);
});

/* ── Menu lateral (gaveta do menu) ───────────────────────────────────────────── */
function abreMenu(abrir) {
  if (abrir) atualizaNaoLidas();
  menu.classList.toggle('abre', abrir);
  overlayMenu.classList.toggle('abre', abrir);
}
$('btnMenu').onclick = () => { destravarAudio(); if (!window.DGMenuLado.alternaMenuFixo()) abreMenu(true); };
$('btnFechaMenu').onclick = () => abreMenu(false);
overlayMenu.onclick = () => abreMenu(false);
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && !ev.defaultPrevented && menu.classList.contains('abre') && !document.getElementById('tourCaixa')) {
    ev.preventDefault();
    abreMenu(false);
  }
});

/* Foto, seletor de agentes, páginas do painel e Configurações: tudo no menu-lado.js.
   A lista já veio do boot, então não é buscada de novo. */
window.DGMenuLado.inicia({ agente: AGENTE, agentes: agentesMenu, fecha: () => abreMenu(false), marcarNaoLida: (slug, ligar) => marcaNaoLida(slug, ligar) });

/* ── Bolinha de não lidas ────────────────────────────────────────────────────
   Quem guarda o "visto" é o servidor (por usuário e por agente), então o celular e o computador
   concordam. Aqui a tela só pede a contagem, pinta e avisa até onde esta conversa foi vista. */
/* Desde o selo de atenção, a contagem vem de GET /api/v1/estados, que traz por agente também o estado
   (trabalhando / precisa_de_voce / terminou / ocioso / sem_sinal), o resumo e a marca "não lida". */
let naoLidas = {};              // slug -> { estado, resumo, nao_lidas, mais, marcada_nao_lida, visto_ep, ultima_ep, marco_novo, erro }
let naoLidasEmVoo = null;
function textoBolinha(n) { return n && (n.mais || n.nao_lidas > 99) ? '99+' : String(n.nao_lidas); }
/* Marca (ligar=true) ou desmarca a conversa de um agente como não lida. O servidor guarda por usuário;
   a tela repinta com o estado que ele devolver na contagem seguinte. */
function marcaNaoLida(slug, ligar) {
  return api('/api/v1/agents/' + encodeURIComponent(slug) + '/nao-lido', ligar ? { method: 'POST', body: {}, timeoutMs: 15000 } : { method: 'DELETE', timeoutMs: 15000 })
    .then(() => atualizaNaoLidas());
}
/* No cabeçalho da conversa aberta: marca e leva a pessoa para fora (abre o menu), porque ficar nesta tela
   a faria "ler" de novo e o objetivo é voltar a isto depois. A marca só sai quando ela abrir a conversa. */
const btnNaoLida = $('btnNaoLida');
if (btnNaoLida) btnNaoLida.onclick = () => {
  btnNaoLida.disabled = true;
  marcaNaoLida(AGENTE.id, true)
    .then(() => { abreMenu(true); })
    .catch(e => mostraErro('Não consegui marcar a conversa como não lida: ' + e.message))
    .finally(() => { btnNaoLida.disabled = false; });
};
function atualizaNaoLidas() {
  if (COLAB) return Promise.resolve();   // /api/v1/estados é do dono; o colaborador tem só uma conversa
  if (naoLidasEmVoo) return naoLidasEmVoo;
  naoLidasEmVoo = api('/api/v1/estados', { timeoutMs: 15000 }).then(d => {
    if (!d || typeof d.agentes !== 'object' || !d.agentes) throw new Error('a resposta não trouxe o campo "agentes"');
    const novo = {};
    for (const slug of Object.keys(d.agentes)) {
      const n = d.agentes[slug];
      // falha pontual de um agente (nao_lidas null) não apaga a contagem que já tínhamos dele,
      // mas o estado novo (trabalhando, precisa de você, sem sinal) vale sempre
      novo[slug] = (n && typeof n.nao_lidas !== 'number' && naoLidas[slug])
        ? Object.assign({}, naoLidas[slug], { estado: n.estado, motivo: n.motivo, resumo: n.resumo, marcada_nao_lida: n.marcada_nao_lida })
        : n;
    }
    naoLidas = novo;
    window.DGMenuLado.defineNaoLidas(naoLidas);
    pintaTrocaBaixo();
    pintaBolinhaMenu();
  }).catch(e => {
    console.warn('não consegui atualizar o estado dos agentes e as não lidas (mantive o que a tela já tinha):', e.message);
  }).finally(() => { naoLidasEmVoo = null; });
  return naoLidasEmVoo;
}

/* Bolinha no menu com a soma dos outros agentes: no computador a fileira de avatares não aparece. */
function pintaBolinhaMenu() {
  const btn = $('btnMenu');
  if (!btn) return;
  const total = window.DGMenuLado.totalNaoLidas(agentesMenu, naoLidas, AGENTE.id);
  let b = btn.querySelector('.bolinha-menu');
  const precisam = window.DGMenuLado.totalPrecisam(agentesMenu, naoLidas, AGENTE.id);
  /* Quem precisa de você ganha o selo âmbar com "!" (vale mais que a bolinha vermelha de não lidas). */
  btn.classList.toggle('precisa', precisam > 0);
  let partes = [];
  if (precisam) partes.push(precisam + (precisam === 1 ? ' agente precisa de você' : ' agentes precisam de você'));
  if (total) partes.push(total + (total === 1 ? ' mensagem não lida' : ' mensagens não lidas') + ' em outros agentes');
  if (!total && !precisam) { if (b) b.remove(); btn.setAttribute('aria-label', 'Abrir o menu'); return; }
  if (!b) { b = document.createElement('span'); b.className = 'bolinha-menu'; b.setAttribute('aria-hidden', 'true'); btn.appendChild(b); }
  b.textContent = precisam ? '!' : '';
  btn.setAttribute('aria-label', 'Abrir o menu, ' + partes.join(', '));
}

let epLidoEnviado = 0, lidoTimer = null;
/* Só conta como lida a conversa que a pessoa está vendo no fim: rolar lá em cima relendo o passado
   não pode marcar como lidas as respostas novas que ainda estão abaixo. */
const pertoDoFim = () => distanciaDoFim() < 160;
function agendaLido() {
  if (wrap.hidden || document.visibilityState !== 'visible' || !msgs.length || !pertoDoFim()) return;
  const ep = maiorEp();
  if (!(ep > epLidoEnviado)) return;
  clearTimeout(lidoTimer);
  lidoTimer = setTimeout(() => {
    lidoTimer = null;
    if (wrap.hidden || document.visibilityState !== 'visible' || !pertoDoFim()) return;
    const alvo = maiorEp();
    if (!(alvo > epLidoEnviado)) return;
    api(API + '/lido', { method: 'POST', body: { ep: alvo }, timeoutMs: 15000 })
      .then(() => { epLidoEnviado = Math.max(epLidoEnviado, alvo); })
      .catch(e => console.warn('não consegui avisar o servidor que a conversa foi lida (tento de novo na próxima mensagem):', e.message));
  }, 1000);
}
/* "Abri a conversa": só isto limpa a marca "não lida" (o lido automático da rolagem não limpa, senão desfaria
   a marca na hora). Uma vez por carregamento da página, quando ela está visível. */
let abriuAvisado = false;
function avisaAbriu() {
  if (wrap.hidden || abriuAvisado || document.visibilityState !== 'visible') return;
  abriuAvisado = true;
  api(API + '/lido', { method: 'POST', body: { abriu: true }, timeoutMs: 15000 })
    .catch(e => { abriuAvisado = false; console.warn('não consegui avisar o servidor que abri a conversa (a marca de não lida pode continuar):', e.message); });
}
/* "Estou vendo": a cada 20 s com a aba visível. O servidor deixa de mandar aviso no celular de uma conversa
   que a pessoa está olhando agora. */
function avisaVendo() {
  if (wrap.hidden || document.visibilityState !== 'visible') return;
  api(API + '/vendo', { method: 'POST', body: {}, timeoutMs: 10000 })
    .catch(e => console.warn('não consegui avisar que estou vendo esta conversa (o celular pode avisar à toa):', e.message));
}
avisaAbriu(); avisaVendo();
setInterval(avisaVendo, 20000);
ouvintesChegada.push(agendaLido);
// voltar a rolar até o fim reavalia (o debounce de agendaLido junta a rolagem toda)
chat.addEventListener('scroll', agendaLido, { passive: true });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  avisaAbriu(); avisaVendo();
  agendaLido();
  atualizaNaoLidas();
});
// quem fica parado nesta conversa também vê chegar mensagem e mudança de estado em outro agente:
// a cada 10 s com a aba visível, a cada 60 s escondida
let ultimoEstados = 0;
setInterval(() => {
  const agora = Date.now();
  if (document.visibilityState !== 'visible' && agora - ultimoEstados < 60000) return;
  ultimoEstados = agora;
  atualizaNaoLidas();
}, 10000);
atualizaNaoLidas();

/* Celular: a mesma lista do menu vira uma fileira de avatares embaixo, com a agente atual
   destacada. O link é o mesmo do menu (/a/<id>). Com uma agente só, a fileira fica vazia e o CSS a esconde. */
function pintaTrocaBaixo() {
  const baixo = $('trocaBaixo');
  if (!baixo) return;
  document.body.classList.toggle('com-troca', agentesMenu.length >= 2);
  if (agentesMenu.length < 2) { baixo.innerHTML = ''; return; }
  baixo.innerHTML = agentesMenu.map(a => {
    const atual = a.id === AGENTE.id;
    const foto = a.avatar_img || (/^https:\/\//i.test(a.avatar || '') ? a.avatar : '');
    const av = foto ? `<img src="${esc(foto)}" alt="">` : esc(a.avatar || (a.nome || '?').slice(0, 1));
    const rot = a.nome + (a.subtitulo ? ', ' + a.subtitulo : '');
    const selo = window.DGMenuLado.seloDe(naoLidas[a.id], atual);
    const aviso = selo ? ', ' + selo.rotulo : '';
    const marcaSelo = !selo ? ''
      : selo.tipo === 'precisa' ? '<span class="selo-aten" aria-hidden="true">!</span>'
      : selo.tipo === 'nao_lido' ? `<span class="bolinha-nl" aria-hidden="true">${textoBolinha(naoLidas[a.id])}</span>`
      : selo.tipo === 'marcada' ? '<span class="bolinha-nl ponto" aria-hidden="true"></span>'
      : '<span class="selo-trab" aria-hidden="true"></span>';
    return `<a href="/a/${encodeURIComponent(a.id)}" title="${esc(rot)}" ` +
      (atual ? `class="atual" aria-current="page" style="--cor-troca:${esc(a.cor || '#2f9e5e')}" ` : '') +
      `aria-label="Abrir a conversa com ${esc(rot + aviso)}"><div class="av" style="background:${esc(a.cor || '#2f9e5e')}">${av}</div>` +
      `${marcaSelo}</a>`;
  }).join('');
  centralizaTrocaBaixo();
}
// sem scrollIntoView: ele rolaria a página toda
function centralizaTrocaBaixo() {
  const baixo = $('trocaBaixo'), atual = baixo && baixo.querySelector('.atual');
  if (atual && baixo.clientWidth) baixo.scrollLeft = atual.offsetLeft - (baixo.clientWidth - atual.offsetWidth) / 2;
  if (baixo) confereSombraTroca();
}
// sombra na borda do lado que ainda tem agente escondido (mesmo padrão .tem-esq/.tem-dir da faixa de ferramentas)
function confereSombraTroca() {
  const baixo = $('trocaBaixo');
  if (!baixo) return;
  const max = baixo.scrollWidth - baixo.clientWidth;
  baixo.classList.toggle('tem-esq', baixo.scrollLeft > 2);
  baixo.classList.toggle('tem-dir', max > 2 && baixo.scrollLeft < max - 2);
}
// roda do mouse vertical vira rolagem para o lado, só quando há overflow horizontal e o deltaY domina
function rodaViraLado(el) {
  if (!el) return;
  el.addEventListener('wheel', ev => {
    // Ctrl + roda é o zoom do navegador; deltaMode 1 = linhas, 2 = páginas
    if (ev.ctrlKey || el.scrollWidth <= el.clientWidth + 1 || Math.abs(ev.deltaY) <= Math.abs(ev.deltaX)) return;
    ev.preventDefault();
    el.scrollLeft += ev.deltaY * (ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? el.clientWidth : 1);
  }, { passive: false });
}
pintaTrocaBaixo();
window.addEventListener('resize', centralizaTrocaBaixo);
if ($('trocaBaixo')) {
  $('trocaBaixo').addEventListener('scroll', confereSombraTroca, { passive: true });
  rodaViraLado($('trocaBaixo'));
}
rodaViraLado($('tools'));
// ?texto=... chega do painel (ex.: "editar" numa rotina): o pedido já vem escrito no campo, sem
// enviar sozinho, e o parâmetro sai da barra para não reaparecer ao recarregar.
try {
  const u = new URL(location.href);
  const pronto = u.searchParams.get('texto');
  if (pronto) {
    entrada.value = pronto.slice(0, 2000);
    entrada.dispatchEvent(new Event('input'));
    entrada.focus();
    u.searchParams.delete('texto');
    history.replaceState(null, '', u.pathname + u.search + u.hash);
  }
} catch (e) { console.warn('[conversa] não consegui preencher o texto vindo do link:', e.message); }

/* O Safari só deixa tocar som num <audio> que já tocou dentro de um gesto do
   dedo. Então no PRIMEIRO toque da tela eu toco um mp3 em silêncio nesse mesmo
   elemento, e daí pra frente o play() assíncrono do TTS passa. Trocar de
   elemento quebra tudo, por isso o #player é um só pra toda a sessão. */
function destravarAudio() {
  if (audioDestravado) return;
  audioDestravado = true;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) {
      ctxAudio = ctxAudio || new AC();
      if (ctxAudio.state === 'suspended') ctxAudio.resume();
    }
  } catch (e) {
    console.warn('AudioContext:', e.message);
  }
  try {
    player.src = SILENCIO;
    const p = player.play();
    if (p && p.catch) p.catch(e => console.warn('destrave:', e.message));
  } catch (e) {
    console.warn('destrave:', e.message);
  }
}
document.addEventListener('pointerdown', destravarAudio, { once: true, capture: true });
document.addEventListener('touchstart', destravarAudio, { once: true, capture: true });

/* ── Gravar e transcrever (só quando o servidor libera o microfone) ───────── */
function melhorMime() {
  if (!window.MediaRecorder) return null;
  const cands = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg'];
  for (const c of cands) {
    if (!MediaRecorder.isTypeSupported || MediaRecorder.isTypeSupported(c)) return c;
  }
  return '';
}

function extensaoDe(mime) {
  if (!mime) return 'bin';
  if (mime.indexOf('mp4') >= 0) return 'm4a';
  if (mime.indexOf('webm') >= 0) return 'webm';
  if (mime.indexOf('ogg') >= 0) return 'ogg';
  if (mime.indexOf('wav') >= 0) return 'wav';
  return 'bin';
}

/* Parar a gravação ESCREVE a transcrição no campo pra revisar; a seta verde
   durante a gravação transcreve e manda direto. Na conversa contínua, parar já
   manda. */
let vozNoCampo = false;    // o texto do campo veio de uma transcrição
let micAbrindo = false;
let gravacao = null;       // { stream, rec, pedacos, mime, inicio, parado }
let pedindoMic = false;    // getUserMedia em voo: o segundo toque espera
let transcrevendo = false;
let timerGravando = null;

function tempoGravando() {
  const t0 = gravacao && gravacao.inicio;
  const s = t0 ? Math.max(0, Math.floor((Date.now() - t0) / 1000)) : 0;
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

function pintaMic() {
  // o lugar do microfone é decidido ao começar e vale até o campo esvaziar: gravando, transcrevendo e revendo (forma.css)
  if ((micAbrindo || gravando) && !micTxt.textContent && !btnMic.classList.contains('gravando')) {
    if (getComputedStyle(btnEnviar).display === 'none') btnMic.classList.add('fixo');
  }
  btnMic.classList.toggle('gravando', gravando);
  btnMic.innerHTML = gravando ? dsIcone('stop') : dsIcone('mic');
  btnMic.setAttribute('aria-label', gravando
    ? (continua ? 'Parar e enviar' : 'Parar e escrever no campo')
    : 'Gravar áudio');
  btnEnviar.classList.toggle('direto', gravando);
  btnEnviar.setAttribute('aria-label', gravando ? 'Parar e enviar direto' : 'Enviar');
  /* O estado vai dentro do campo (#micTxt) e o + vira um X que cancela a gravação. */
  if (micAbrindo) micTxt.textContent = 'abrindo o microfone…';
  else if (gravando) micTxt.textContent = '● ' + tempoGravando();
  else micTxt.textContent = '';
  micTxt.classList.toggle('vivo', gravando && !micAbrindo);
  btnAnexo.classList.toggle('cancela', gravando);
  btnAnexo.innerHTML = gravando ? dsIcone('x') : dsIcone('plus');
  if (gravando && window.DGAnexosMenu) window.DGAnexosMenu.fecha();
  btnAnexo.setAttribute('aria-label', gravando ? 'Cancelar a gravação'
    : 'Anexar fotos, vídeos, áudios ou PDFs');
  btnAnexo.title = gravando ? 'Cancelar a gravação (nada é enviado)'
    : 'Anexar fotos, vídeos, áudios ou PDFs (vários de uma vez)';
  clearInterval(timerGravando);
  timerGravando = gravando && !micAbrindo ? setInterval(pintaMic, 500) : null;
}

function soltaMicrofone(g) {
  try {
    if (g && g.stream) g.stream.getTracks().forEach(t => t.stop());
  } catch (e) {
    console.warn('não consegui parar as trilhas do microfone:', e.message);
  }
  if (g) g.stream = null;
}

async function comecaGravar() {
  destravarAudio();
  if (!caps.microfone) return;
  if (gravando || pedindoMic || gravacao) return;
  const mime = melhorMime();
  if (mime === null) {
    mostraErro('Este navegador não grava áudio (sem MediaRecorder). ' +
               'No iPhone use o Safari, ou escreva no campo de texto.');
    return;
  }
  // a lista de opções sai antes de abrir o microfone: se der erro aqui, não sobra trilha aberta
  let opcoes;
  try { opcoes = PURO.opcoesGravador(mime); } catch (e) {
    mostraErro('Não consegui preparar a gravação (' + e.message + ').');
    setEstado('erro no microfone', true);
    return;
  }
  mostraErro('');
  setEstado('pedindo o microfone…');
  let stream;
  pedindoMic = true;
  // a leitura em curso é pausada (não cancelada) e a fila espera a gravação acabar
  pausaPelaGravacao();
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    const nome = e && e.name;
    if (nome === 'NotAllowedError' || nome === 'SecurityError') {
      mostraErro('Microfone negado: libere o microfone para ' + location.host +
                 ' nas permissões do navegador e recarregue esta página.');
    } else if (nome === 'NotFoundError') {
      mostraErro('Nenhum microfone encontrado neste aparelho.');
    } else {
      mostraErro('Não consegui abrir o microfone (' + (nome || 'erro') + ': ' +
                 (e && e.message) + ').');
    }
    setEstado('erro no microfone', true);
    return;
  } finally {
    pedindoMic = false;
    if (!stream) filaRetoma();    // o microfone não abriu: a leitura volta
  }
  const g = { stream: stream, rec: null, pedacos: [], mime: mime, inicio: 0, parado: false,
              erro: null, blob: null, aoParar: null };
  let r = null, erroGravador = null;
  // 48 kbps (voz): o áudio sem limite chegava a 16 MB e o 4G do iPhone não terminava de subir.
  // Se o navegador recusar a opção, tenta de novo sem ela, e só então cai no erro.
  for (const op of opcoes) {
    try { r = op ? new MediaRecorder(stream, op) : new MediaRecorder(stream); erroGravador = null; break; }
    catch (e) { erroGravador = e; }
  }
  if (!r) {
    const e = erroGravador || new Error('erro desconhecido');
    soltaMicrofone(g);
    mostraErro('Não consegui iniciar a gravação (' + e.message + ').');
    setEstado('erro no microfone', true);
    filaRetoma();
    return;
  }
  g.rec = r;
  gravacao = g;
  // cada gravação enxerga só os pedaços dela (um pedaço atrasado da anterior
  // no começo da seguinte corrompe o arquivo)
  r.ondataavailable = ev => {
    if (!ev.data || !ev.data.size || g.parado) return;
    g.pedacos.push(ev.data);
  };
  r.onerror = ev => {
    g.erro = (ev.error && ev.error.name) || 'erro';
    mostraErro('A gravação falhou no meio (' + g.erro + '). O que já foi gravado vai ser enviado.');
    setEstado('erro na gravação', true);
  };
  r.onstop = () => {
    if (g.parado) return;
    g.parado = true;
    soltaMicrofone(g);
    g.blob = g.pedacos.length
      ? new Blob(g.pedacos, { type: (g.rec && g.rec.mimeType) || g.mime || 'audio/mp4' }) : null;
    if (g.aoParar) { g.aoParar(); return; }
    // Parou sem ninguém pedir (o aparelho tomou o microfone pra uma ligação):
    // o que foi gravado segue o caminho normal em vez de sumir.
    if (gravacao === g && gravando) paraEEnvia(false);
  };
  /* "Gravando" só aparece quando o gravador avisa que começou de verdade: antes
     o começo da frase se perdia no iPhone. */
  micAbrindo = true;
  gravando = true;
  pintaMic();
  setEstado('abrindo o microfone…');
  r.onstart = () => {
    g.inicio = Date.now();
    if (gravacao !== g) return;
    micAbrindo = false;
    pintaMic();
    setEstado('gravando…');
  };
  try {
    r.start(1000);
  } catch (e) {
    micAbrindo = false;
    gravando = false;
    gravacao = null;
    soltaMicrofone(g);
    pintaMic();
    mostraErro('Não consegui começar a gravar (' + e.message + ').');
    setEstado('erro no microfone', true);
    filaRetoma();
  }
}

/* Termina a gravação e devolve o blob (ou null se não sobrou nada). */
function paraGravacao() {
  const g = gravacao;
  gravacao = null;
  if (!g) return Promise.resolve(null);
  return new Promise(resolve => {
    const fim = () => { soltaMicrofone(g); resolve(g.blob || null); };
    if (g.parado) { fim(); return; }
    g.aoParar = fim;
    try {
      if (g.rec.state !== 'inactive') g.rec.stop();
    } catch (e) {
      console.warn('stop() falhou:', e.message);
    }
    // o Safari às vezes não dispara o onstop: em 4 s fica com o que já chegou
    setTimeout(() => {
      if (g.parado) return;
      console.warn('o onstop não veio em 4 s; sigo com ' + g.pedacos.length + ' pedaços');
      g.parado = true;
      g.blob = g.pedacos.length ? new Blob(g.pedacos, { type: g.mime || 'audio/mp4' }) : null;
      fim();
    }, 4000);
  });
}

/* Para e transcreve. `direto`: manda na hora; senão o texto vai pro campo. */
async function paraEEnvia(direto) {
  micAbrindo = false;
  if (!gravando && !gravacao) return;   // dois toques no parar: o segundo não faz nada
  const gestoEm = Date.now();
  const blob = await paraGravacao();
  gravando = false;
  pintaMic();
  filaRetoma();    // na hora, sem esperar a transcrição
  if (!blob || blob.size < 1024) {
    mostraErro('A gravação saiu vazia (' + (blob ? blob.size : 0) + ' bytes). ' +
               'Toque no microfone, espere aparecer "gravando", fale, e toque de novo.');
    estadoOcioso();
    return;
  }
  const item = { blob: blob, manda: direto || continua, clienteId: novoClienteId(), gestoEm };
  await transcreveEEntrega(item);
}

async function cancelaGravacao() {
  await paraGravacao();
  gravando = false;
  micAbrindo = false;
  pintaMic();
  estadoOcioso();
  filaRetoma();
}

btnMic.onclick = () => {
  destravarAudio();
  if (transcrevendo) return;
  if (gravando) paraEEnvia(false); else comecaGravar();
};

/* Vigias da transcrição: sem progresso de upload por 25 s o envio está parado (o Caddy corta
   com 502 após 1 min sem bytes); depois do envio, o servidor tem 60 s com o Groq. */
const TRANSCR_PARADO_MS = 25000;
const TRANSCR_RESPOSTA_MS = 90000;

/* Uma ida ao /transcribe por XHR (mostra o progresso do upload e tem prazo). Resolve com
   { status, texto } quando o servidor respondeu, ou { falha: 'rede'|'parado'|'prazo' }. Sempre
   leva `subiu` (o navegador terminou de enviar o áudio inteiro, por upload.onload ou por um
   progresso com loaded >= total). Todos os ouvintes são registrados antes do open(), para nenhum
   evento se perder. */
function umaIdaTranscricao(item, fd) {
  return new Promise(resolve => {
    const xhr = new XMLHttpRequest();
    let fim = false, subiu = false, vigia = null, statusErro = 0;
    const acaba = r => {
      if (fim) return;
      // o erro HTTP já veio nos cabeçalhos: vale ele, não a queda do corpo (um 413 continua 413)
      if (r.falha && statusErro) r = { status: statusErro, texto: '' };
      fim = true;
      clearTimeout(vigia);
      resolve({ ...r, subiu });
    };
    const armaVigia = (ms, falha) => {
      clearTimeout(vigia);
      // acaba() antes do abort(): o onabort dispara na hora e marcaria 'rede' no lugar do motivo certo
      vigia = setTimeout(() => { acaba({ falha }); try { xhr.abort(); } catch (e) { /* já encerrou */ } }, ms);
    };
    xhr.upload.onprogress = ev => {
      if (fim || subiu) return;
      if (ev.lengthComputable) {
        if (ev.loaded >= ev.total) {
          subiu = true;
          micTxt.textContent = 'transcrevendo…';
          armaVigia(TRANSCR_RESPOSTA_MS, 'prazo');
          return;
        }
      }
      armaVigia(TRANSCR_PARADO_MS, 'parado');
      if (ev.lengthComputable) {
        const pct = Math.min(99, Math.round(100 * ev.loaded / ev.total));
        micTxt.textContent = 'enviando o áudio ' + pct + '%…';
      }
    };
    xhr.upload.onload = () => {
      subiu = true;
      micTxt.textContent = 'transcrevendo…';
      armaVigia(TRANSCR_RESPOSTA_MS, 'prazo');
    };
    // erro já nos cabeçalhos: guardado para o caso de o corpo não chegar inteiro depois.
    // O 401 encerra na hora (a sessão expirou, o corpo não importa).
    xhr.onreadystatechange = () => {
      if (xhr.readyState === 2 && xhr.status >= 300) statusErro = xhr.status;
      if (xhr.readyState === 2 && xhr.status === 401) {
        acaba({ status: 401, texto: '' });
        try { xhr.abort(); } catch (e) { /* já encerrou */ }
      }
    };
    xhr.onload = () => acaba({ status: xhr.status, texto: String(xhr.responseText || '') });
    xhr.onerror = () => acaba({ falha: 'rede' });
    xhr.onabort = () => acaba({ falha: 'rede' });
    xhr.open('POST', '/api/v1/transcribe');
    micTxt.textContent = 'enviando o áudio 0%…';
    armaVigia(TRANSCR_PARADO_MS, 'parado');
    xhr.send(fd);
  });
}

/* Uma ida ao /transcribe: multipart com o áudio (`audio`) e o `cliente_id`.
   Devolve o texto; erro leva a mensagem pronta pra tela. O envio nunca se repete sozinho: toda
   falha vai para o "Tentar de novo" manual, porque o servidor não deduplica por cliente_id e
   repetir poderia transcrever o mesmo áudio duas vezes. A repetição fica com a pessoa. */
async function transcreveAudio(item) {
  const fd = new FormData();
  fd.append('audio', item.blob, 'fala.' + extensaoDe(item.blob.type));
  fd.append('cliente_id', item.clienteId);
  fd.append('agent_id', AGENTE.id);
  const r = await umaIdaTranscricao(item, fd);
  let d = null;
  if (!r.falha) {
    if (r.status === 401) {
      irParaLogin('/login?next=' + encodeURIComponent(AQUI));
      throw new Error('a sessão expirou');
    }
    try { d = JSON.parse(r.texto); } catch (e) {
      console.warn('transcrição: a resposta veio em formato errado (status ' + r.status + ', não é JSON)');
    }
    if (r.status >= 200 && r.status < 300 && d && d.ok !== false) return (d.text || '').trim();
    // o XHR não passa pelo fetch que o trava.js vigia: o 423 do cadeado cobre a tela por aqui
    if (r.status === 423 && d && d.travado === true) {
      if (window.DGTrava && typeof window.DGTrava.mostra === 'function') window.DGTrava.mostra('A tela travou por falta de uso.');
      const err = new Error('a tela travou por falta de uso. Ao destravar, a página recarrega e este áudio se perde: grave de novo depois de destravar');
      err.travou = true;
      throw err;
    }
    if (r.status === 413) throw new Error('o áudio passou do limite de tamanho (413)');
  }
  const f = PURO.falhaTranscricao(r.falha
    ? { tipo: r.falha, subiu: r.subiu }
    : { tipo: 'http', status: r.status, erro: d && d.erro, subiu: r.subiu });
  throw new Error(f.msg);
}

/* Transcreve e entrega o texto pelo caminho de sempre (campo ou envio direto). */
async function transcreveEEntrega(item) {
  if (transcrevendo) return;
  transcrevendo = true;
  mostraErro('');
  setEstado('transcrevendo…');
  micTxt.textContent = 'transcrevendo…';
  micTxt.classList.add('vivo');
  btnMic.disabled = true;
  let texto = '';
  try {
    texto = await transcreveAudio(item);
  } catch (e) {
    if (e && e.travou) {
      // sem "Tentar de novo": destravar recarrega a página e o áudio não sobrevive
      mostraErro('Não consegui transcrever: ' + e.message + '.');
    } else {
      erroComTentarDeNovo('Não consegui transcrever: ' + e.message +
                          '. O áudio ficou guardado nesta tela até você sair dela.', item);
    }
    setEstado('erro na transcrição', true);
    return;
  } finally {
    transcrevendo = false;
    btnMic.disabled = false;
    pintaMic();
  }
  await entregaTranscricao(texto, item.manda, item.gestoEm);
}

async function entregaTranscricao(texto, manda, gestoEm) {
  if (!texto) {
    mostraErro('A transcrição voltou vazia: não ouvi fala nenhuma nesse áudio. ' +
               'Fale mais perto do microfone.');
    estadoOcioso();
    return;
  }
  if (!manda) {
    // escreve no campo, somando ao que já estava lá; a pessoa revisa e manda
    const atual = entrada.value.trim();
    entrada.value = atual ? atual + ' ' + texto : texto;
    ajustaCampo();
    entrada.focus();
    try { entrada.setSelectionRange(entrada.value.length, entrada.value.length); }
    catch (e) { /* campo sem seleção (raro): segue */ }
    vozNoCampo = true;
    setEstado('transcrição no campo: revise e envie');
    return;
  }
  // envio direto sem revisão: o agente fica sabendo que pode haver erro de transcrição
  await enviarTexto(PURO.textoDaFala(texto, true), null, { gestoEm });
}

/* Botões dentro de uma faixa. A faixa() limpa os botões a cada texto novo,
   então um aviso que chega depois nunca herda o "Tentar de novo" de outro. */
function faixaComAcoes(el, txt, acoes) {
  faixa(el, txt);
  const caixa = document.createElement('span');
  caixa.className = 'acoes';
  for (const a of acoes) {
    const b = document.createElement('button');
    b.className = 'mini';
    b.type = 'button';
    b.textContent = a.rotulo;
    if (a.id) b.id = a.id;
    b.onclick = ev => { ev.stopPropagation(); a.fn(b); };
    caixa.appendChild(b);
  }
  el.appendChild(caixa);
  respiroDasFaixas();
}

function erroComTentarDeNovo(msg, item) {
  faixaComAcoes(fErro, msg, [{
    rotulo: 'Tentar de novo', id: 'audioTentar',
    fn: () => { if (!transcrevendo && !gravando) transcreveEEntrega(item); },
  }]);
}

/* ── Mandar e esperar ─────────────────────────────────────────────────────── */
let seqPendente = 0;

/* Id do balão (ou do anexo) que o servidor usa pra não mandar duas vezes: o
   "reenviar" leva o MESMO id, e se a tentativa antiga ainda está no ar o
   servidor espera ela e devolve a mesma resposta (05/10/2026). */
function novoClienteId() {
  return 'tela-' + Date.now() + '-' + Math.random().toString(16).slice(2, 10);
}

function novoPendente(texto) {
  const agora = new Date();
  return {
    n: ++seqPendente, texto: texto, estado: 'enviando', erro: null, cid: novoClienteId(),
    criadoEm: Date.now(), epLocal: Date.now() / 1000, tentativa: 0,
    hhmm: agora.toTimeString().slice(0, 5),
    dia: agora.toLocaleDateString('pt-BR'),
  };
}

/* Cada envio ganha um número: é assim que uma resposta atrasada sabe se ainda
   é a tentativa corrente. tentouEm mede os 90 s do segundo plano. */
function comecaTentativa(p) {
  p.tentativa += 1;
  p.estado = 'enviando';
  p.erro = null;
  p.tentouEm = Date.now();
  return p.tentativa;
}

function marcaFalhou(p, motivo, prefixo) {
  p.estado = 'falhou';
  p.erro = motivo;
  render();
  mostraErro((prefixo || 'Não consegui entregar a mensagem: ') + motivo +
             '. Toque em "reenviar" no balão.');
  setEstado('erro no envio', true);
  btnEnviar.disabled = false;
  btnAnexo.disabled = false;
}

function falhouTentativa(p, tentativa, prefixo, motivo) {
  if (pendentes.includes(p) && p.tentativa === tentativa && p.estado === 'enviando') {
    marcaFalhou(p, motivo, prefixo);
  } else {
    console.warn('envio antigo do pendente ' + p.n + ' falhou depois de substituído ' +
                 'ou descartado:', motivo);
  }
}

/* O servidor confirmou a entrega. Vale até pra resposta atrasada de um
   pendente já dado como 'falhou'. Devolve false se o balão foi descartado. */
function entregue(p, d) {
  if (!pendentes.includes(p)) {
    console.warn('pendente ' + p.n + ' foi descartado, mas o envio foi entregue');
    return false;
  }
  p.estado = 'enviada';
  p.erro = null;
  p.ep = d.ep_enviado;
  limpaPendentes();
  render();
  return true;
}

/* `anexosMsg`: arquivos que já subiram e vão juntos com o texto. `opts.aoEntregar(ok, motivo)`
   (visuais) é chamado assim que o /send responde, sem esperar a agente. */
async function enviarTexto(texto, anexosMsg, opts) {
  texto = (texto || '').trim();
  const comAnexos = !!(anexosMsg && anexosMsg.length);
  if (!texto && !comAnexos) return;
  if (bloqueioDaTela(opts && opts.gestoEm)) {
    // o texto (inclusive a transcrição da voz) volta para o campo, para o dono revisar
    if (opts && opts.aoEntregar) avisaEntrega({ aoEntregar: opts.aoEntregar }, false, 'O envio foi bloqueado na conversa da Tela.');
    else if (texto) {
      entrada.value = entrada.value.trim() ? entrada.value.trim() + ' ' + texto : texto;
      ajustaCampo();
    }
    estadoOcioso();
    return;
  }
  if (NA_TELA && /^[0-9]{6,12}:[A-Za-z0-9_-]{30,}$/.test(texto)) {
    // token do BotFather não passa pela Tela: o servidor também recusa (TELA_TOKEN)
    if (opts && opts.aoEntregar) avisaEntrega({ aoEntregar: opts.aoEntregar }, false, 'Cole o token do Telegram na conversa principal do agente, fora da Tela.');
    mostraErro('Cole o token do Telegram na conversa principal do agente, fora da Tela.');
    estadoOcioso();
    return;
  }
  mostraErro('');
  const pend = novoPendente(texto);
  if (comAnexos) pend.anexos = anexosMsg;
  if (opts && opts.aoEntregar) pend.aoEntregar = opts.aoEntregar;
  pendentes.push(pend);
  await mandaTexto(pend);
}

/* O relay do servidor desiste em 60 s; 75 s aqui cobre isso com folga.
   Devolve true se a mensagem foi entregue. `semEsperar`: não fica esperando
   a resposta depois do envio. */
function avisaEntrega(pend, ok, motivo) {
  if (!pend.aoEntregar) return;
  try { pend.aoEntregar(ok, motivo); }
  catch (e) { console.warn('aoEntregar do pendente ' + pend.n + ' falhou:', e); }
}

async function mandaTexto(pend, semEsperar) {
  const tentativa = comecaTentativa(pend);
  render();
  setEstado('enviando…');
  btnEnviar.disabled = true;
  let d;
  // com anexos o servidor pode mandar mais de uma mensagem (marcador não se corta)
  const corpo = pend.anexos ? { text: pend.texto, anexos: pend.anexos.map(a => a.id) }
                            : { text: pend.texto };
  corpo.cliente_id = pend.cid;
  if (lerRespostas) corpo.voz = true;   // o agente sabe que a resposta vai ser ouvida e responde curto
  if (NA_TELA) corpo.tela = true;   // conversa ao lado da Tela do painel (decidido pela URL): o agente age na página que o dono está vendo
  try {
    d = await api(API + '/send', { method: 'POST', body: corpo,
                                   timeoutMs: pend.anexos ? 120000 : 75000 });
  } catch (e) {
    if (e.codigo && /^COMANDO_/.test(e.codigo)) {   // o servidor recusou o comando: sem "reenviar"
      let motivo = e.message;
      const sug = e.dados && e.dados.sugestoes;
      if (sug && sug.length) motivo += ' Parecidos: ' + sug.join(', ') + '.';
      if (pendentes.includes(pend) && pend.tentativa === tentativa) {
        pend.recusado = true;
        marcaFalhou(pend, motivo, 'Comando recusado: ');
        mostraErro('Comando recusado: ' + motivo + ' Toque em "descartar" no balão.');
      }
      avisaEntrega(pend, false, motivo);
      return false;
    }
    if (e.codigo === 'PERGUNTA_PENDENTE') {
      // O agente espera a resposta de uma pergunta de escolha e a mensagem NÃO foi enviada: o texto volta ao campo
      // (antes de qualquer coisa que a pessoa já tenha digitado) e o erro diz o que fazer.
      const quando = pendentes.includes(pend) && pend.tentativa === tentativa;
      if (quando && !pend.anexos) {
        descartar(pend);
        const novo = entrada.value.trim();
        entrada.value = novo ? pend.texto + '\n' + entrada.value : pend.texto;
        ajustaCampo();
      } else if (quando) {
        marcaFalhou(pend, e.message, 'Não consegui entregar a mensagem: ');
      }
      const how = e.dados && e.dados.howToFix ? ' ' + e.dados.howToFix : '';
      mostraErro(e.message + how);
      avisaEntrega(pend, false, e.message);
      return false;
    }
    if (e.codigo === 'LOGIN_EXPIRADO' && !pend.anexos) {
      // O texto não se perde: sai do balão de erro e volta ao campo (se a pessoa já não escreveu outra coisa).
      if (pendentes.includes(pend) && pend.tentativa === tentativa) {
        descartar(pend);
        if (!entrada.value.trim()) { entrada.value = pend.texto; ajustaCampo(); }
      }
      leAbreAoRecusar();
      avisaEntrega(pend, false, e.message);
      return false;
    }
    falhouTentativa(pend, tentativa, 'Não consegui entregar a mensagem: ', e.message);
    if (e.codigo === 'LOGIN_EXPIRADO') leAbreAoRecusar();
    avisaEntrega(pend, false, e.message);
    return false;
  } finally {
    btnEnviar.disabled = false;
  }
  // o /send respondeu: a mensagem foi entregue, falta só a cópia na thread
  if (d && d.mascarado) {   // era um token: o balão passa a mostrar só a versão mascarada
    pend.texto = d.mascarado;
    pend.casa = d.marca || null;   // o que vai aparecer na thread, para o balão otimista sumir
    pend.anexos = null;
  }
  if (d && d.msg) pend.msgId = d.msg;
  if (d && d.fila && d.fila.motivo) { pend.fila = d.fila.motivo; pend.msgId = d.fila.msg || pend.msgId || null; pend.filaEm = atvAgoraMs(); }
  const ficou = entregue(pend, d);
  avisaEntrega(pend, true);
  if (!ficou) return true;
  // comando que não responde com fala (/compact, /context...): não fica no "esperando a resposta"
  const semResposta = !!(d && d.comando && d.comando.espera_resposta === false);
  if (!semEsperar && !semResposta && !esperando) await esperaResposta(d.ep_enviado);
  return true;
}

/* Reenviar: antes confere a thread, porque o envio dado como perdido pode ter
   ido. Se a cópia está lá, o balão some e pronto; senão, manda de novo pelo
   mesmo caminho, no MESMO balão. */
async function reenviar(p) {
  if (p.estado !== 'falhou' || p.conferindo) return;
  p.conferindo = true;
  render();
  setEstado('conferindo se já foi…');
  await carregar(false);
  p.conferindo = false;
  limpaPendentes();
  render();
  if (!pendentes.includes(p)) { estadoOcioso(); return; }
  if (p.estado !== 'falhou') return;   // a resposta atrasada chegou enquanto eu conferia
  mostraErro('');
  // com anexos os arquivos já estão no servidor: reenviar não sobe nada de novo
  await mandaTexto(p);
}

/* As prévias locais (URL.createObjectURL) do balão otimista. */
function soltaPrevias(p) {
  for (const a of p.anexos || []) if (a.previa) URL.revokeObjectURL(a.previa);
}

function descartar(p) {
  pendentes = pendentes.filter(x => x !== p);
  soltaPrevias(p);
  mostraErro('');
  render();
  if (telaOciosa()) estadoOcioso();
}

wrap.addEventListener('click', ev => {
  const bt = ev.target.closest ? ev.target.closest('button[data-pend]') : null;
  if (!bt) return;
  const p = pendentes.find(x => String(x.n) === bt.getAttribute('data-pend'));
  if (!p) return;
  if (bt.classList.contains('reenviar')) reenviar(p);
  else if (bt.classList.contains('descartar')) descartar(p);
});

const LIMITE_ESPERA_MS = 180000;   // 3 minutos, com botão de parar

/* Espera a resposta pelo stream: um ouvinte de chegada olha a thread a cada
   integra(), e um relógio de 500 ms confere o limite e o "parar de esperar".
   Devolve true (chegou), false (desistiu) ou 'reserva' (o stream caiu de vez
   no meio da espera e o resto é com o /wait). */
function esperaPeloStream(temResposta, limite) {
  return new Promise(resolve => {
    let feito = false, relogio = null;
    const ouvinte = () => { if (temResposta()) acaba(true); };
    function acaba(v) {
      if (feito) return;
      feito = true;
      clearInterval(relogio);
      const i = ouvintesChegada.indexOf(ouvinte);
      if (i >= 0) ouvintesChegada.splice(i, 1);
      resolve(v);
    }
    ouvintesChegada.push(ouvinte);
    relogio = setInterval(() => {
      if (temResposta()) acaba(true);
      else if (pararPedido || Date.now() >= limite) acaba(false);
      else if (!streamAberto && fonte && fonte.readyState === EventSource.CLOSED) {
        acaba('reserva');
      }
    }, 500);
    ouvinte();    // a resposta pode ter chegado antes do /send responder
  });
}

/* Reserva: long-poll no /wait, só quando o stream não está no ar. O /wait
   devolve msgs também quando estoura o timeout, então sempre integra. */
async function esperaPeloWait(since, limite) {
  while (!pararPedido && Date.now() < limite) {
    let d;
    try {
      d = await api(API + '/wait?since=' + encodeURIComponent(since) + '&timeout=25');
    } catch (e) {
      mostraErro('Parei de esperar a resposta: ' + e.message);
      return false;
    }
    integra(d.msgs);
    if (!d.timeout) return true;
  }
  return false;
}

/* Resposta = qualquer fala nova do agente depois do envio. */
const ehResposta = (m, since) => ehAgente(m) && m.ep > since;
/* Só a conversa normal (origin 'agente') entra na fila de voz automática. A rotina também
   conta como resposta para a espera, mas só toca em voz se a pessoa apertar o fone do balão. */
const ehRespostaFalavel = (m, since) => !!m && m.origin === 'agente' && m.ep > since;

/* Depois da pergunta por voz, por 5 minutos, toda resposta nova dele também é
   lida (ele costuma mandar "vou fazer" e, um tempo depois, o resultado). */
const ESCUTA_MS = 5 * 60000;
let escuta = null;            // { since, ate }
const faladas = new Set();
/* ── Fila de leitura ──────────────────────────────────────────────────────
   Regra do Danilo (21/10/2026): resposta nova NUNCA derruba a que ele está
   ouvindo. Ela entra no fim da fila e é lida depois, uma por vez. Com o
   microfone aberto nada toca; a leitura em curso é pausada e guardada
   (`retomadaLeitura`), e quando a gravação termina ela continua de onde parou,
   seguida do resto da fila. O fone de um balão pula pra ele e segue dali.
   Parada pedida pela pessoa (cancelaFala) descarta tudo, e `corteFala` registra
   isso para o fim da fila não reabrir o microfone depois de um "parar".
   Este bloco só decide a ordem. Quem fala de verdade vem de fora, por estas
   dependências (o teste em test/voz-fila-leitura.test.js injeta versões de mentira):
     gravando, pedindoMic, gravacao (via microfoneOcupado), esperando, transcrevendo,
     msgs, continua, pararPedido, mostraAviso, estadoOcioso, comecaGravar,
     pintaFilaLeitura, posicaoDoPlayer(), pararSomAtual(),
     tocarMensagemNaFila(item, desde) -> Promise que resolve quando acaba, OU quando
     pararSomAtual() a interrompe, OU com `false` se o aparelho NÃO tocou o som. */
const LIMITE_REINICIO = 0.20;   // pausada antes de 20% do 1º pedaço: recomeça do início
const filaLeitura = [];         // pendentes, em ordem de chegada: { id, texto, desde? }
let tocandoAgora = null;        // { id, texto, parte, tempo, duracao }
let retomadaLeitura = null;     // a que a gravação pausou: { id, texto, parte, tempo, duracao }
let drenoAtivo = false;
let geracaoFila = 0;            // sobe a cada pausa, parada ou pulo: o dreno antigo se aposenta sozinho
// Sobe a cada parada pedida pela pessoa. É separado de faloGeracao, que cada mensagem
// sobe ao começar a tocar.
let corteFala = 0;
// O fone não reabre o microfone no fim (ouvir de novo não é a vez da pessoa falar). Uma
// resposta nova do agente chegando devolve o fluxo normal da conversa contínua.
let fimSemMic = false;
/* `filaFala` é a promessa do dreno em curso (ou uma já resolvida, se não há
   dreno). esperaResposta faz `await filaFala` para só soltar a tela quando a
   leitura acabou. Com o microfone aberto NÃO há dreno, então a promessa já
   está resolvida e o await nunca fica pendurado esperando a gravação. */
let filaFala = Promise.resolve();

const filaTemTrabalho = () => !!(retomadaLeitura || filaLeitura.length);
const mesmoId = (a, b) => String(a) === String(b);

/* De onde recomeçar a mensagem pausada: do início se mal tinha começado
   (menos de 20% do primeiro pedaço), senão do pedaço e do segundo em que parou. */
function decideInicio(r) {
  const ratio = r.duracao > 0 ? r.tempo / r.duracao : (r.tempo > 0 ? 1 : 0);
  if ((r.parte || 0) === 0 && ratio < LIMITE_REINICIO) return { parte: 0, tempo: 0 };
  return { parte: r.parte || 0, tempo: r.tempo || 0 };
}

function enfileiraFala(item) {
  if (!item || !item.id || !item.texto) {
    console.warn('fila de leitura: mensagem sem id ou sem texto, ignorada:', item);
    return false;
  }
  const jaTem = (tocandoAgora && mesmoId(tocandoAgora.id, item.id)) ||
                (retomadaLeitura && mesmoId(retomadaLeitura.id, item.id)) ||
                filaLeitura.some(p => mesmoId(p.id, item.id));
  if (jaTem) return false;
  filaLeitura.push({ id: item.id, texto: item.texto });
  fimSemMic = false;
  pintaFilaLeitura();
  iniciaDreno();
  return true;
}

function iniciaDreno() {
  if (drenoAtivo || microfoneOcupado() || !filaTemTrabalho()) return;
  drenoAtivo = true;
  filaFala = drena(++geracaoFila, corteFala);
}

async function drena(g, corte) {
  const minha = () => g === geracaoFila;
  while (minha() && !microfoneOcupado()) {
    let item, desde;
    if (retomadaLeitura) {
      item = retomadaLeitura;
      desde = decideInicio(item);
      retomadaLeitura = null;
    } else if (filaLeitura.length) {
      item = filaLeitura.shift();
      desde = item.desde || { parte: 0, tempo: 0 };
    } else break;
    tocandoAgora = { id: item.id, texto: item.texto, parte: desde.parte, tempo: desde.tempo, duracao: 0 };
    pintaFilaLeitura();
    let resultado;
    try {
      resultado = await tocarMensagemNaFila(tocandoAgora, desde);
    } catch (e) {
      console.warn('fila de leitura: a leitura da mensagem ' + item.id + ' falhou:', e);
      mostraAviso('Não consegui ler uma resposta em voz alta (' + e.message +
                  '). O texto está na tela. Toque no fone do balão para tentar de novo.');
    }
    if (!minha()) return;          // pausaram, pararam ou pularam: o novo dreno cuida do resto
    if (resultado === false) {
      // o aparelho não tocou (o aviso com o motivo já saiu): tentar as outras só
      // gastaria cota de voz à toa. Para a fila inteira; o texto segue na tela.
      pararTudoFila();
      estadoOcioso();
      return;
    }
    tocandoAgora = null;
  }
  if (!minha()) return;
  drenoAtivo = false;
  pintaFilaLeitura();
  const semMic = fimSemMic;
  fimSemMic = false;
  // fim da fila inteira: só agora a conversa contínua reabre o microfone.
  // Se a pergunta dele ainda está sendo transcrita ou esperando resposta, não
  // reabre: a leitura da resposta (esperaResposta) é que fecha esse ciclo.
  if (!microfoneOcupado() && !filaTemTrabalho() && continua && !pararPedido &&
      corte === corteFala && !semMic && !esperando && !transcrevendo) {
    mostraAviso('');
    await comecaGravar();
  }
}

/* O microfone vai abrir: o que estava tocando é pausado e guardado. Se não há
   nada tocando nem dreno em curso, não mexe em nada (nem no estado da tela).
   `pos` só é passado quando o player não reflete o pedaço atual (ainda não tocou). */
function pausaPelaGravacao(pos) {
  if (!tocandoAgora && !drenoAtivo) return;
  if (tocandoAgora) {
    // `tocando` só fica true entre o play() e o fim do pedaço: antes disso o player ainda
    // guarda a posição da mensagem ANTERIOR e usá-la pularia o começo desta
    pos = pos || (tocandoAgora.tocando ? posicaoDoPlayer() : { tempo: 0, duracao: 0 });
    retomadaLeitura = { id: tocandoAgora.id, texto: tocandoAgora.texto,
                        parte: tocandoAgora.parte || 0, tempo: pos.tempo, duracao: pos.duracao };
    tocandoAgora = null;
  }
  geracaoFila++;
  drenoAtivo = false;
  pararSomAtual();
  pintaFilaLeitura();
}

/* A gravação acabou (enviou, cancelou, saiu vazia, deu erro): retoma na hora,
   sem esperar a transcrição. */
function filaRetoma() {
  iniciaDreno();
}

/* fone: toca esta e depois as que vêm depois dela na conversa. O que estava
   tocando é descartado (ele pediu). Pendente mais antigo que a escolhida é
   descartado (ele pulou); mais novo fica. */
function ouvirAPartirDe(item) {
  if (microfoneOcupado()) {
    mostraAviso('Termine a gravação antes de ouvir de novo: o som entraria no áudio que você está gravando.');
    return false;
  }
  const pos = id => msgs.findIndex(x => mesmoId(x.id, id));
  const alvo = pos(item.id);
  // posição desconhecida (-1): na dúvida mantém, melhor repetir do que perder
  const depois = p => alvo < 0 || pos(p.id) < 0 || pos(p.id) > alvo;
  const mantidos = filaLeitura.filter(p => !mesmoId(p.id, item.id) && depois(p));
  if (retomadaLeitura && !mesmoId(retomadaLeitura.id, item.id) && depois(retomadaLeitura)) {
    mantidos.unshift({ id: retomadaLeitura.id, texto: retomadaLeitura.texto,
                       desde: decideInicio(retomadaLeitura) });
  }
  geracaoFila++;
  drenoAtivo = false;
  tocandoAgora = null;
  retomadaLeitura = null;
  pararSomAtual();
  filaLeitura.length = 0;
  filaLeitura.push({ id: item.id, texto: item.texto }, ...mantidos);
  fimSemMic = true;
  pintaFilaLeitura();
  iniciaDreno();
  return true;
}

/* Parar de falar, pedido pela pessoa: para a atual E esvazia tudo. */
function pararTudoFila() {
  geracaoFila++;
  drenoAtivo = false;
  tocandoAgora = null;
  retomadaLeitura = null;
  filaLeitura.length = 0;
  fimSemMic = false;
  pararSomAtual();
  pintaFilaLeitura();
}

/* Retrato do estado, pro selo dos balões e pro teste. */
function estadoFilaLeitura() {
  return { tocando: tocandoAgora ? tocandoAgora.id : null,
           pausada: retomadaLeitura ? retomadaLeitura.id : null,
           fila: filaLeitura.map(p => p.id) };
}
/* ── fim da fila de leitura ── */

/* Selo no balão: "tocando agora", "na fila (n)" ou "continua quando você enviar". */
function pintaFilaLeitura() {
  if (typeof wrap === 'undefined' || !wrap.querySelectorAll) return;
  const e = estadoFilaLeitura();
  for (const row of wrap.querySelectorAll('.row.fila-tocando, .row.fila-espera, .row.fila-pausada')) {
    row.classList.remove('fila-tocando', 'fila-espera', 'fila-pausada');
  }
  for (const s of wrap.querySelectorAll('.selo-fila')) s.remove();
  const marca = (id, classe, icone, texto) => {
    if (id == null) return;
    const row = wrap.querySelector('.row[data-msg="' + CSS.escape(String(id)) + '"]');
    const bub = row && row.querySelector('.bub');
    if (!bub) return;
    row.classList.add(classe);
    const s = document.createElement('span');
    s.className = 'selo-fila';
    s.innerHTML = dsIcone(icone) + ' ' + esc(texto);
    bub.appendChild(s);
  };
  marca(e.tocando, 'fila-tocando', 'volume', 'tocando agora');
  marca(e.pausada, 'fila-pausada', 'pause', 'continua quando você enviar');
  e.fila.forEach((id, i) => marca(id, 'fila-espera', 'hourglass', 'na fila (' + (i + 1) + ')'));
}

function falaNovas() {
  if (!escuta || !lerRespostas || Date.now() > escuta.ate) return;
  // visual (vis-*.html) é desenho: não tem o que ler em voz alta. Rotina não entra
  // sozinha na fila: só toca se a pessoa apertar o fone.
  const novas = msgs.filter(m => ehRespostaFalavel(m, escuta.since) && !faladas.has(m.id) &&
                              !ehVisual(m.media));
  if (!novas.length) return;
  for (const m of novas) {
    faladas.add(m.id);
    enfileiraFala({ id: m.id, texto: legendaUtil(m) || m.text });
  }
}

ouvintesChegada.push(() => { if (!esperando) falaNovas(); });

/* Pergunta nova: antes de trocar a janela de escuta, enfileira o que já chegou
   na antiga (inclusive durante a gravação), senão uma resposta que veio entre
   as duas perguntas ficaria sem ser lida. */
function armaEscuta(since) {
  falaNovas();
  escuta = { since: since, ate: Date.now() + ESCUTA_MS };
}

async function esperaResposta(since) {
  esperando = true;
  pararPedido = false;
  btnParar.style.display = '';
  btnParar.textContent = 'parar de esperar';
  setEstado('esperando a ' + AGENTE.nome + '…');
  const limite = Date.now() + LIMITE_ESPERA_MS;
  const temResposta = () => msgs.some(m => ehResposta(m, since));

  let chegou = streamAberto ? await esperaPeloStream(temResposta, limite) : 'reserva';
  if (chegou === 'reserva') {
    console.warn('esperaResposta: stream fora do ar, esperando pelo /wait');
    chegou = await esperaPeloWait(since, limite);
  }

  if (chegou && !pararPedido) {
    // ela costuma mandar 2 ou 3 balões seguidos: espera até 5 s sem balão
    // novo (no máximo 40 s) antes de começar a ler
    setEstado('recebendo…');
    const teto = Date.now() + 40000;
    let qtd = -1, quieto = Date.now();
    while (!pararPedido && Date.now() < teto) {
      const n = msgs.filter(m => ehResposta(m, since)).length;
      if (n !== qtd) { qtd = n; quieto = Date.now(); }
      if (Date.now() - quieto >= 5000) break;
      await dormir(500);
    }
  }

  esperando = false;
  btnParar.style.display = 'none';
  const respostas = msgs.filter(m => ehResposta(m, since));
  if (pararPedido) {
    setEstado('parei de esperar');
    mostraAviso('Parei de esperar. A mensagem foi entregue: a resposta aparece ' +
                'aqui sozinha quando ela mandar.');
  } else if (!respostas.length) {
    // sem faixa de propósito: a resposta chega sozinha pelo stream, e a escuta continua
    estadoOcioso();
    if (lerRespostas) armaEscuta(since);
  } else if (lerRespostas) {
    armaEscuta(since);
    falaNovas();
    await filaFala;
  } else {
    estadoOcioso();
  }
}

btnParar.onclick = () => {
  pararPedido = true;
  escuta = null;                     // parar também encerra a escuta automática
  cancelaFala();
  btnParar.textContent = 'parando…';
};

/* ── Falar a resposta ─────────────────────────────────────────────────────── */
let faloGeracao = 0;      // sobe a cada parada ou fala nova: a leitura antiga morre sozinha
let faloAbort = null;     // cancela o pedido de voz em voo
let fimToque = null;      // resolve o pedaço que está tocando (parar não deixa a fila pendurada)
const vozCache = new Map();   // texto -> { partes, blobs[] }: ouvir de novo sem gerar de novo
const VOZ_CACHE_MAX = 12;

/* Parada pedida pela pessoa: além de calar o que toca, descarta o que espera na fila. */
function cancelaFala() {
  corteFala++;
  pararFala();
}

/* Parar de falar, pedido pela pessoa: para a atual e esvazia a fila inteira. */
function pararFala() {
  pararTudoFila();
  estadoOcioso();
}

/* Só silencia o que está no ar; a fila decide o que fazer depois. Usada ao começar
   a gravar (a leitura pausa, não é cancelada) e dentro da própria fila. */
function pararSomAtual() {
  faloGeracao++;
  if (faloAbort) { faloAbort.abort(); faloAbort = null; }
  try {
    player.pause();
  } catch (e) {
    console.warn('pararSomAtual: player.pause() falhou:', e.message);
  }
  if (fimToque) fimToque();
  falando = false;
  btnParar.style.display = 'none';
}

/* Onde o player está (para retomar depois de uma pausa). duration é NaN antes do
   metadata carregar: vira 0, e a regra dos 20% trata 0 como "recomeça". */
function posicaoDoPlayer() {
  const d = player.duration;
  return { tempo: player.currentTime || 0, duracao: Number.isFinite(d) ? d : 0 };
}

/* Um pedaço da voz. O servidor fatia o texto (parágrafo, frase) e devolve o pedaço `i`,
   com o total em X-TTS-Partes. Pedaço já gerado fica na memória: o blob é solto junto com
   o texto mais antigo quando o cache enche, e a URL de cada toque é revogada ao fim dele. */
async function pegaPedacoVoz(texto, i, sinal) {
  let c = vozCache.get(texto);
  if (c && c.blobs[i]) return { blob: c.blobs[i], partes: c.partes };
  const r = await fetch('/api/v1/tts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: sinal,
    body: JSON.stringify({ agent_id: AGENTE.id, text: texto, parte: i }),
  });
  if (r.status === 401) {
    irParaLogin('/login?next=' + encodeURIComponent(AQUI));
    throw new Error('sessão expirada');
  }
  if (!r.ok) {
    let motivo = 'a API respondeu ' + r.status;
    try { const d = await r.json(); if (d && d.erro) motivo = d.erro; }
    catch (e) { console.warn('tts: a resposta de erro não veio em JSON:', e.message); }
    throw new Error(motivo);
  }
  const partes = parseInt(r.headers.get('X-TTS-Partes') || '1', 10) || 1;
  const blob = await r.blob();
  if (!c) {
    c = { partes, blobs: [] };
    vozCache.set(texto, c);
    if (vozCache.size > VOZ_CACHE_MAX) vozCache.delete(vozCache.keys().next().value);
  }
  c.blobs[i] = blob;
  return { blob, partes };
}

/* Resolve true se o pedaço tocou até o fim (ou foi parado) e false se o aparelho não tocou. */
function tocaPedaco(blob, inicio) {
  return new Promise(resolve => {
    const url = URL.createObjectURL(blob);
    let pronto = false;
    const fim = (tocou = true) => {
      if (pronto) return;
      pronto = true;
      fimToque = null;
      URL.revokeObjectURL(url);
      resolve(tocou);
    };
    fimToque = fim;
    player.onended = fim;
    player.onerror = () => {
      mostraAviso('O iPhone não tocou o áudio da resposta. O texto está na tela.');
      fim(false);
    };
    player.src = url;
    // o iOS ignora currentTime antes do metadata: posiciona só depois dele
    if (inicio > 0) {
      player.addEventListener('loadedmetadata', () => {
        try {
          player.currentTime = inicio;
        } catch (e) {
          console.warn('retomada: não consegui posicionar o áudio em ' + inicio +
                       's (' + e.message + '); o pedaço começa do início.');
        }
      }, { once: true });
    }
    const p = player.play();
    if (p && p.catch) {
      p.catch(e => {
        mostraAviso('O iPhone bloqueou o som (' + e.message + '). Toque no ' +
                    'microfone uma vez para liberar o áudio e tente de novo.');
        fim(false);
      });
    }
  });
}

/* Pedaço já gerado, sem esperar nada: a retomada depois da gravação chama
   player.play() colada no toque, sem await no caminho (o iPhone exige). */
function pedacoEmCache(texto, i) {
  const c = vozCache.get(texto);
  return c && c.blobs[i] ? { blob: c.blobs[i], partes: c.partes } : null;
}

/* Microfone abrindo ou gravando: tocar agora faria o alto-falante entrar na gravação, e a fala
   do agente voltaria a ele como se fosse da pessoa. */
function microfoneOcupado() {
  return !!(gravando || pedindoMic || gravacao);
}

/* Toca UMA mensagem, a partir do pedaço `desde.parte` e do segundo `desde.tempo`, sem
   interromper ninguém (quem decide a ordem é a fila). Lê a resposta INTEIRA: toca o pedaço
   inicial assim que chega e já pede o seguinte enquanto ele toca. `item.parte` acompanha o
   pedaço em curso (a pausa da gravação lê). Resolve false se o aparelho NÃO tocou. */
async function tocarMensagemNaFila(item, desde) {
  const texto = item.texto;
  const minha = ++faloGeracao;
  const viva = () => minha === faloGeracao;
  const ctl = new AbortController();
  faloAbort = ctl;
  let i = desde.parte || 0;
  let atual = pedacoEmCache(texto, i);
  if (!atual) {
    setEstado('preparando a voz…');
    try {
      atual = await pegaPedacoVoz(texto, i, ctl.signal);
    } catch (e) {
      if (!viva()) return;
      // a resposta JÁ está na tela: isto é aviso, não é falha do ciclo
      mostraAviso(e.name === 'TypeError' ? 'A resposta está na tela, mas não consegui gerar a voz: ' + e.message : e.message);
      setEstado('resposta só em texto');
      return;
    }
    if (!viva()) return;
  }

  falando = true;
  btnParar.style.display = '';
  btnParar.textContent = 'parar de falar';
  setEstado('falando…');
  const total = atual.partes;
  let inicio = desde.tempo || 0;
  for (; i < total && viva(); i++) {
    item.parte = i;
    // pré-gera o próximo enquanto o atual toca
    const proximo = i + 1 < total ? pegaPedacoVoz(texto, i + 1, ctl.signal) : null;
    if (proximo) proximo.catch(() => {});   // o erro é tratado quando a vez dele chega
    if (microfoneOcupado()) {
      // o microfone abriu enquanto a voz era gerada: guarda este pedaço para a retomada
      pausaPelaGravacao({ tempo: inicio, duracao: 0 });
      return;
    }
    // aparelho que não toca não gasta mais cota: avisa a fila, que para e cancela o próximo já pedido
    item.tocando = true;
    const tocou = await tocaPedaco(atual.blob, inicio);
    item.tocando = false;
    if (!tocou) {
      if (!viva()) return;
      pararSomAtual();
      return false;
    }
    inicio = 0;
    if (!viva() || !proximo) break;
    try {
      atual = await proximo;
    } catch (e) {
      if (!viva()) return;
      mostraAviso('A voz parou no pedaço ' + (i + 2) + ' de ' + total + ': ' + e.message +
                  ' O texto completo está na tela.');
      break;
    }
  }
  if (!viva()) return;               // pararam ou pausaram: quem fez isso arrumou a tela
  faloAbort = null;
  falando = false;
  btnParar.style.display = 'none';
  estadoOcioso();
}

/* Fone no balão: pula para esta mensagem e segue dali pelas seguintes. */
wrap.addEventListener('click', ev => {
  const bt = ev.target.closest ? ev.target.closest('button[data-fone]') : null;
  if (!bt) return;
  const m = msgs.find(x => String(x.id) === bt.getAttribute('data-fone'));
  const texto = m && legendaUtil(m);
  if (!texto) {
    mostraAviso('Não achei o texto desta mensagem para ler de novo. Recarregue a conversa.');
    return;
  }
  destravarAudio();
  // pula para esta mensagem e segue pelas seguintes; recusa com o microfone aberto
  ouvirAPartirDe({ id: m.id, texto: texto });
});

/* Anonimizar: "Ver com dados reais" troca o texto da mensagem pelo texto revertido (entra pelo mesmo
   caminho de sempre, paragrafos(), que escapa tudo) e "Baixar versão final" baixa o arquivo com os dados reais. */
wrap.addEventListener('click', async ev => {
  const ver = ev.target.closest ? ev.target.closest('button[data-anon-ver]') : null;
  const fin = ev.target.closest ? ev.target.closest('button[data-anon-final]') : null;
  if (!ver && !fin) return;
  const bt = ver || fin;
  if (bt.disabled) return;
  bt.disabled = true;
  try {
    if (ver) {
      const id = ver.getAttribute('data-anon-ver');
      if (anonVistos.has(id)) { anonVistos.delete(id); render({ semRolar: true }); return; }
      const m = msgs.find(x => String(x.id) === id);
      if (!m || !m.text) { mostraAviso('Não achei o texto desta mensagem. Recarregue a conversa.'); return; }
      const r = await fetch(API_ANON + '/reverter-texto', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ texto: m.text }) });
      const d = await r.json().catch(() => null);
      if (!r.ok || !d || d.ok === false || typeof d.texto !== 'string') { mostraAviso('Não consegui mostrar os dados reais: ' + ((d && d.erro) || ('o app respondeu ' + r.status)) + '.'); return; }
      anonVistos.set(id, d.texto);
      render({ semRolar: true });
      return;
    }
    const urlFinal = API_ANON + '/final/' + encodeURIComponent(fin.getAttribute('data-anon-final'));
    if (IOS && document.documentElement.classList.contains('pwa')) {
      // app instalado no iPhone: compartilha o arquivo em vez de navegar a janela do app
      await baixaNoPwaIos(urlFinal, '');
      return;
    }
    const r = await fetch(urlFinal, { credentials: 'same-origin', cache: 'no-store' });
    if (!r.ok) {
      const d = await r.json().catch(() => null);
      mostraAviso('Não consegui gerar a versão final: ' + ((d && d.erro) || ('o app respondeu ' + r.status)));
      return;
    }
    const nome = (/filename\*=UTF-8''([^;]+)/i.exec(r.headers.get('Content-Disposition') || '') || [])[1];
    const blob = await r.blob();
    const nomeFinal = nome ? decodeURIComponent(nome) : 'versao-final';
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = nomeFinal;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch (e) {
    mostraAviso('Não consegui falar com o app para ' + (ver ? 'mostrar os dados reais' : 'gerar a versão final') + ' (' + e.message + ').');
  } finally {
    bt.disabled = false;
  }
});

/* ── Modo texto e toggles ─────────────────────────────────────────────────── */
function enviarDoCampo() {
  if (anexos.length) {
    // a legenda é o texto do campo: despachaAnexos lê e limpa o campo sozinho
    enviarComAnexos(Date.now());
    return;
  }
  const t = entrada.value.trim();
  if (!t) { entrada.focus(); return; }
  const gestoEm = Date.now();
  entrada.value = '';
  ajustaCampo();
  vozNoCampo = false;
  if (lcInterceptaLogin(t)) return;   // /login abre o cartão e não vai ao agente
  enviarTexto(t, null, { gestoEm });
}
btnEnviar.onclick = () => {
  destravarAudio();
  if (gravando) { paraEEnvia(true); return; }
  enviarDoCampo();
};
// Enter manda (é a tecla "enviar" do teclado do iPhone); Shift+Enter, no
// computador, quebra a linha. Durante a composição de acento não manda.
entrada.addEventListener('keydown', ev => {
  if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing) return;
  ev.preventDefault(); destravarAudio(); enviarDoCampo();
});

/* Botão Voz: fica destacado quando ler OU contínua está ligado; o popover (#menuVoz) guarda os dois controles */
const btnVoz = $('btnVoz'), menuVoz = $('menuVoz');
// ler e contínua nascem dentro de #tools (o sigilo.js usa a faixa como referência ao montar o botão dele);
// aqui, já depois do sigilo.js, eles vão para o quadro da Voz
if (btnVoz && menuVoz) { menuVoz.append(btnLer, btnContinua); btnVoz.hidden = false; }
/* Com o quadro fechado, o botão diz qual modo está ligado: a contínua (que reabre o microfone)
   tem ícone próprio e o nome avisa que ele volta a gravar. */
function pintaVoz() {
  if (!btnVoz) return;
  btnVoz.classList.toggle('on', !!(lerRespostas || continua));
  const u = btnVoz.querySelector('use');
  if (u) u.setAttribute('href', '/ds/icones.svg#' + (continua ? 'i-repeat' : lerRespostas ? 'i-volume' : 'i-volume-off'));
  const nome = continua ? 'Voz: conversa contínua ligada, o microfone volta a gravar depois de cada resposta'
    : lerRespostas ? 'Voz: leitura em voz alta ligada' : 'Voz: leitura em voz alta e conversa contínua desligadas';
  btnVoz.title = nome; btnVoz.setAttribute('aria-label', nome);
}
function posicionaMenuVoz() {
  // fixo, calculado: a faixa de ferramentas rola e cortaria um popover absoluto
  const r = btnVoz.getBoundingClientRect(), larg = Math.min(menuVoz.offsetWidth || 280, window.innerWidth - 16);
  const esq = Math.max(8, Math.min(r.left, window.innerWidth - larg - 8));
  menuVoz.style.left = esq + 'px';
  menuVoz.style.top = (r.bottom + 6) + 'px';
  // janela baixa: o quadro cabe no que sobra abaixo do botão e rola por dentro, para o controle
  // da conversa contínua nunca ficar fora de alcance
  menuVoz.style.maxHeight = Math.max(44, window.innerHeight - r.bottom - 14) + 'px';
  menuVoz.style.overflowY = 'auto';
}
function abreMenuVoz(abre, devolveFoco) {
  if (!btnVoz || !menuVoz) return;
  menuVoz.hidden = !abre;
  btnVoz.setAttribute('aria-expanded', String(abre));
  if (abre) posicionaMenuVoz();
  else if (devolveFoco) btnVoz.focus();
}
if (btnVoz && menuVoz) {
  btnVoz.onclick = ev => {
    abreMenuVoz(menuVoz.hidden);
    // pelo teclado (Enter/Espaço chegam com detail 0) o foco entra no quadro; Esc devolve ao Voz
    if (!menuVoz.hidden && ev.detail === 0) { const b = menuVoz.querySelector('button'); if (b) b.focus(); }
  };
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && !menuVoz.hidden) { ev.stopPropagation(); abreMenuVoz(false, true); }
  });
  // captura na window (antes de qualquer tratador do document): o toque de fora fecha o quadro. Ele só é
  // consumido quando cai na conversa (#chat) fora de um botão: tocar num balão ou num link poderia revelar
  // um balão mascarado ou abrir uma mídia sem querer. Botão é ação explícita, com rótulo (esconder de novo,
  // esconder ou ver dados reais), e recebe o toque; o cabeçalho e a barra de digitação também.
  const conversaEl = $('chat');
  window.addEventListener('click', ev => {
    if (menuVoz.hidden) return;
    // composedPath: pintaLer/pintaContinua trocam o innerHTML e o span tocado já saiu do DOM
    const caminho = ev.composedPath();
    if (caminho.includes(menuVoz) || caminho.includes(btnVoz)) return;
    abreMenuVoz(false);
    if (!conversaEl || !caminho.includes(conversaEl)) return;
    // o botão de mídia (.mid) abre o visor: esse continua consumido, como no PASSA_CLIQUE do sigilo.js
    if (caminho.some(n => n && n.tagName === 'BUTTON' && !n.classList.contains('mid'))) return;
    ev.preventDefault(); ev.stopPropagation();
  }, true);
  window.addEventListener('resize', () => { if (!menuVoz.hidden) posicionaMenuVoz(); });
}

function pintaLer() {
  document.body.classList.toggle('ler-on', lerRespostas);   // mostra os fones dos balões
  btnLer.classList.toggle('on', lerRespostas);
  btnLer.title = lerRespostas ? 'Ler respostas em voz alta: ligado'
                              : 'Ler respostas em voz alta: desligado';
  btnLer.setAttribute('aria-pressed', String(lerRespostas));
  btnLer.setAttribute('aria-label', 'Leitura em voz alta: ' + (lerRespostas ? 'ligada' : 'desligada'));
  btnLer.innerHTML = (lerRespostas ? dsIcone('volume') : dsIcone('volume-off')) +
    ' <span class="lbl">Ler respostas em voz alta: ' + (lerRespostas ? 'ligado' : 'desligado') + '</span>';
  pintaVoz();
}
btnLer.onclick = () => {
  destravarAudio();
  lerRespostas = !lerRespostas;
  // desligou a leitura: o que ainda esperava na fila não pode falar depois
  if (!lerRespostas && (falando || tocandoAgora || retomadaLeitura || filaLeitura.length)) pararFala();
  pintaLer();
};

function pintaContinua() {
  btnContinua.classList.toggle('on', continua);
  btnContinua.setAttribute('aria-pressed', String(continua));
  btnContinua.setAttribute('aria-label', 'Conversa contínua: ' + (continua ? 'ligada' : 'desligada'));
  btnContinua.innerHTML = dsIcone('repeat') + ' <span class="lbl">Conversa contínua: ' + (continua ? 'ligada' : 'desligada') + '</span>';
  pintaVoz();
}
btnContinua.onclick = () => {
  destravarAudio();
  continua = !continua;
  if (continua && !lerRespostas) { lerRespostas = true; pintaLer(); }
  pintaContinua();
};

/* ── Cota da voz (custo é assunto sensível: avisa antes de falhar) ── */
async function conferecota() {
  try {
    const d = await api('/api/v1/tts/cota');
    if (d.pct == null) {
      if (d.aviso) console.warn('cota:', d.aviso);
      return;
    }
    if (d.pct >= (d.teto_pct || 97)) {
      mostraAviso('A cota de voz está no limite (' + d.usado + ' de ' + d.limite +
                  ' caracteres, ' + d.pct + '%). As respostas ficam só em texto ' +
                  'até o mês virar.');
    } else if (d.pct >= 90) {
      mostraAviso('A cota de voz está em ' + d.pct + '% (' + d.usado + ' de ' +
                  d.limite + ' caracteres). Perto do teto de ' +
                  (d.teto_pct || 97) + '%, quando a voz para sozinha.');
    }
  } catch (e) {
    console.warn('cota:', e.message);
  }
}

/* ── Seta pro fim ─────────────────────────────────────────────────────────
   Rolou mais de uma tela pra cima: aparece a seta; o toque leva ao fim NA HORA
   (nada de rolagem animada), e o número em cima dela é quantas respostas
   chegaram enquanto a pessoa lia lá em cima. */
function distanciaDoFim() { return chat.scrollHeight - chat.scrollTop - chat.clientHeight; }

/* Quanto do fundo da janela está ocupado: a barra de baixo e as faixas de
   aviso, que mudam de altura. A seta fica acima disso. */
function fundoLivre() {
  let fundo = window.innerHeight - chat.getBoundingClientRect().bottom;
  for (const f of [fErro, fAviso, document.getElementById('faixaAudio')]) {
    if (!f) continue;
    if (f.classList.contains('aparece')) {
      fundo = Math.max(fundo, window.innerHeight - f.getBoundingClientRect().top);
    }
  }
  return Math.max(fundo, 0);
}

function posicionaSeta() {
  // a pílula "trabalhando" do celular (forma.css) tem a base na mesma linha da seta, inclusive acima das faixas
  if (atividadeEl) atividadeEl.style.setProperty('--pilula-y',
    Math.round(fundoLivre() - Math.max(0, window.innerHeight - chat.getBoundingClientRect().bottom) + 12) + 'px');
  if (!btnFim || btnFim.hidden) return;
  btnFim.style.bottom = Math.round(fundoLivre() + 12) + 'px';
}

function atualizaSeta() {
  const d = distanciaDoFim();
  if (d < 160) { novasAbaixo = 0; setaVisivel = false; }
  else if (d > chat.clientHeight || novasAbaixo > 0) setaVisivel = true;
  const apareceu = setaVisivel && btnFim.hidden;
  btnFim.hidden = !setaVisivel;
  const txt = novasAbaixo > 99 ? '99+' : String(novasAbaixo);
  if (fimNovas.textContent !== txt) fimNovas.textContent = txt;
  fimNovas.hidden = !novasAbaixo;
  const rot = novasAbaixo
    ? 'Ir para o fim: ' + novasAbaixo + (novasAbaixo === 1 ? ' resposta nova' : ' respostas novas')
    : 'Ir para a mensagem mais nova';
  if (btnFim.getAttribute('aria-label') !== rot) btnFim.setAttribute('aria-label', rot);
  if (apareceu) posicionaSeta();
}
btnFim.onclick = () => {
  novasAbaixo = 0;
  voltaAoFim();
};
chat.addEventListener('scroll', atualizaSeta, { passive: true });
window.addEventListener('resize', () => { atualizaSeta(); posicionaSeta(); });

/* ── Visita guiada (Tutorial) ─────────────────────────────────────────────
   O tour em si mora no tour.js (holofote, Anterior/Próximo/Fechar). Aqui ficam
   os passos desta tela: cada um responde o que é, como funciona e por que está
   ali, em linguagem de quem nunca viu o sistema. */

function passosTutorial() {
  const abreM = () => abreMenu(true), fechaM = () => abreMenu(false);
  const nome = AGENTE.nome;
  const passos = [
    ...window.DGMenuLado.passosMenu({ nome, abre: abreM, fecha: fechaM, comTroca: !COLAB && agentesMenu.length > 1, naConversa: true, colaborador: COLAB }),
    { alvo: '#chat', antes: fechaM, titulo: 'A conversa',
      oque: 'Aqui aparece tudo o que você e ' + nome + ' já escreveram, na ordem, como num aplicativo de mensagens.',
      como: 'As respostas chegam sozinhas, sem precisar atualizar a página. Role para cima para ver as mensagens mais antigas; a seta no canto leva de volta para a mais nova. Quando uma mensagem veio ou foi respondida pelo WhatsApp ou pelo Telegram, ela ganha um selinho com o nome do canal; passe o dedo ou o mouse nele para ver os detalhes.',
      porque: 'É o histórico do seu trabalho com o agente. Nada se perde quando você fecha a tela.' },
    { alvo: '.campo', titulo: 'O campo de mensagem',
      oque: 'O lugar onde você escreve para ' + nome + '.',
      como: 'Escreva e aperte Enter (ou o botão de enviar, que aparece quando há o que mandar). Para pular de linha no computador, use Shift+Enter.',
      porque: 'Falar com o agente por texto é o jeito mais direto de pedir alguma coisa. Se o envio falhar, o balão fica marcado e você escolhe entre reenviar e descartar.' },
    { alvo: '.campo', titulo: 'Comandos com a barra',
      oque: 'Quando a mensagem começa com / (uma barra), aparece uma lista de comandos que ' + nome + ' entende, como /compact, /context e as skills que ele tem instaladas.',
      como: 'Digite / e a lista abre acima do campo; continue digitando para filtrar. Use as setas e Enter, ou toque no item: o nome vai para o campo e você só acrescenta o que falta e envia. Os que não rodam por aqui aparecem apagados, com o motivo. Para mandar um texto que começa com barra, escreva // no começo.',
      porque: 'Assim você não precisa decorar os nomes. O que o terminal responde (por exemplo o /context) volta na conversa, num bloco fechado "resultado do comando".' },
    { alvo: '#btnAnexo', titulo: 'Anexos',
      oque: 'O botão + serve para mandar fotos, vídeos, áudios e PDFs para o agente.',
      como: 'Toque nele, escolha Câmera, Fotos, Vídeos ou Arquivos e marque o que quiser (até 10 por mensagem), ou cole uma imagem direto no campo. Cada arquivo sobe em segundo plano e a mensagem sai quando todos estiverem prontos.',
      porque: 'Muita coisa é mais fácil de mostrar do que de explicar: um print de erro, um documento, uma foto.' },
    { alvo: document.querySelector('.dgcofre') ? '.dgcofre' : '#chat', titulo: 'A caixa de cofre',
      oque: 'Quando ' + nome + ' precisa de uma senha ou chave de um serviço (OpenAI, Hostinger, Groq...), ele mostra aqui um cartão com um campo de senha, em vez de pedir para você colar a chave na conversa.',
      como: 'Cole a chave no campo e toque em Salvar no cofre. O valor vai direto para o cofre de ' + nome + ' e não entra na conversa nem chega a ele; só o nome e o final da chave são avisados. Salvar reinicia ' + nome + ' para a chave valer, e a conversa continua de onde parou. O olho mostra o que você colou, e o Esc limpa o campo.',
      porque: 'Tudo o que passa pela conversa fica guardado no histórico. Aqui a chave nunca passa por ele, e você pode trocar a chave quando quiser: o cartão avisa se já existe uma guardada.' },
  ];
  if (caps.microfone) {
    passos.push({ alvo: '#btnMic', titulo: 'O microfone',
      oque: 'Em vez de escrever, você pode falar.',
      como: 'Toque uma vez para começar a gravar e outra para parar: o texto aparece no campo para você revisar antes de enviar. A seta verde durante a gravação transcreve e já envia.',
      porque: 'Quando você está com as mãos ocupadas ou no celular, falar é bem mais rápido do que digitar.' });
  }
  passos.push({ alvo: '#atividade', titulo: 'O indicador de atividade',
    antes: () => {
      demoAtividade = true;
      const el = $('atividade');
      el.hidden = false;
      el.className = '';
      el.querySelector('.atv-nome').textContent = nome + ' está trabalhando';
      el.querySelector('.atv-sep').hidden = false;
      el.querySelector('.atv-acao').textContent = 'lendo um arquivo (exemplo)';
    },
    depois: () => { demoAtividade = false; pintaAtividade(); },
    oque: 'Uma faixa que aparece sozinha quando o agente está trabalhando. O que você vê agora é só um exemplo.',
    como: 'Ela mostra o que ele está fazendo naquele momento. Fica amarela se ele estiver esperando uma autorização sua, e cinza se a conexão com ele cair ("sem sinal").',
    porque: 'Alguns pedidos demoram. Com a faixa você sabe que o agente não travou, e sabe quando precisa agir.' });
  if (!COLAB) passos.push({ alvo: '#btnPararAgente', titulo: 'O botão Parar',
    antes: () => {
      demoAtividade = true;
      const el = $('atividade');
      el.hidden = false;
      el.className = '';
      el.querySelector('.atv-nome').textContent = nome + ' está trabalhando';
      el.querySelector('.atv-sep').hidden = false;
      el.querySelector('.atv-acao').textContent = 'lendo um arquivo (exemplo)';
      $('btnPararAgente').hidden = false;
    },
    depois: () => { demoAtividade = false; pintaAtividade(); },
    oque: 'Um botão que aparece na faixa de atividade enquanto o agente está trabalhando.',
    como: 'Ao tocar, ele manda um Esc para a sessão do agente, igual ao teclado do terminal. Se o agente estava no meio de um turno, o turno costuma parar em instantes, mas um comando que estava rodando pode continuar executando. Espere 3 segundos entre um toque e outro.',
    porque: 'Para cortar um trabalho que foi pelo caminho errado sem reiniciar o agente e sem perder a conversa.' });
  passos.push({ alvo: '#btnMenu', antes: fechaM, titulo: 'O botão do menu',
    oque: 'O botão de menu (as três linhas) abre o menu do agente. Em tela larga (computador, tablet ou dobrável aberto) o menu já fica fixo à esquerda, e o botão serve para recolhê-lo e trazê-lo de volta.',
    como: 'No celular, toque nele para trocar de agente, abrir uma página do painel ou sair, e toque fora do menu, no X ou na tecla Esc para fechar. Em tela larga, toque nele para esconder o menu e dar mais espaço à conversa; toque de novo para ele voltar. A escolha fica guardada neste aparelho.',
    porque: 'Mantém a tela da conversa limpa no celular e dá mais espaço ao texto quando você quer, sem perder o caminho de volta.' });
  if ($('trocaBaixo') && $('trocaBaixo').offsetParent !== null) {
    passos.push({ alvo: '#trocaBaixo', antes: fechaM, titulo: 'A fileira de agentes',
      oque: 'Um avatar por agente, logo abaixo da barra de escrever. A conversa em que você está fica com um anel na cor dela.',
      como: 'Toque no avatar de outro agente para abrir a conversa com ele. Arraste para o lado se não couberem todos. Ela some enquanto o teclado está aberto.',
      porque: 'Trocar de agente com o polegar, sem abrir o menu.' });
  }
  if (!EH_ADMIN) {
    passos.push({ alvo: '#mlPainel', antes: abreM, titulo: 'As páginas do painel de ' + nome,
      oque: 'Status, Memória, Operações, Custos e as outras páginas que mostram como ' + nome + ' está, o que ele guarda e quanto gasta.',
      como: 'Toque numa página e ela abre na mesma janela. Para voltar à conversa, use o item Conversa do menu do painel ou o voltar do navegador.',
      porque: 'A conversa serve para pedir coisas; as páginas do painel servem para acompanhar e ajustar o agente.' });
  }
  if (!$('mlConfig').hidden) {
    passos.push({ alvo: '#mlConfig', antes: abreM, titulo: 'Configurações',
      oque: 'Aqui ficam o Tema (Claro, Clássico, Escuro ou seguindo o aparelho), o item Instalar o app, que coloca o ' + dsMarca.nome + ' como aplicativo na tela inicial do aparelho, e o interruptor "Bolinhas de tarefas finalizadas", que mostra ou esconde a pilha de resultados e pedidos da conversa.',
      como: 'Toque num tema para trocar na hora; a escolha fica guardada neste aparelho. Para instalar, no Android e no computador, com Chrome ou Edge, o toque abre o pedido de instalação do navegador. No iPhone e no iPad, o item mostra o caminho: Compartilhar e depois Adicionar à Tela de Início. Esse item some sozinho quando o app já está instalado. O interruptor das bolinhas vale só para você e fica guardado no servidor, então vale em todos os seus aparelhos. A bolinha Resultados continua à mostra mesmo com ele desligado.',
      porque: 'Cada pessoa escolhe o visual que lê melhor, e o app instalado abre sem a barra do navegador. Já o interruptor existe para quem prefere uma conversa sem pilha de avisos: os resultados continuam a um toque, na bolinha Resultados.' });
  }
  if ($('mlSessao') && !$('mlSessao').hidden) {
    passos.push({ alvo: '#mlSessao', antes: abreM, titulo: 'Reiniciar a sessão',
      oque: 'O botão que reinicia o processo de ' + nome + ' quando ele trava, sem você abrir terminal.',
      como: 'Pede a sua confirmação, reinicia e mostra uma faixa no topo até ele voltar. A conversa continua de onde estava, porque o agente retoma a mesma sessão.',
      porque: 'Quando o agente para de responder, reiniciar costuma resolver, e aqui é um toque.' });
  }
  // O cartão de login da conversa é do dono; o colaborador conecta pela página Conectar conta (ver conectar.js).
  if (!COLAB) passos.push({ alvo: '#loginCartao', titulo: 'Conectar a sua conta',
    antes: () => {
      if (lc.aberto) return;
      lc.demo = true; lc.aberto = true; lc.manual = true; lc.carregando = false; lc.iniciado = false;
      lc.dados = { estado: 'nenhum', provedor: AGENTE.provedor, precisa_login: true };
      lcDesenha();
    },
    depois: () => { if (lc.demo) lcFecha(false); },
    oque: 'Um cartão que aparece no fim da conversa quando ' + nome + ' ainda não tem a sua conta do Claude ou do Codex conectada. O que você vê agora é só um exemplo.',
    como: 'Toque em Conectar, abra a página de login, entre com a sua conta e, no Claude, cole aqui o código que ela mostrar no fim. A tela confere sozinha e avisa quando terminar. Para abrir o cartão a qualquer hora, escreva /login no campo de mensagem e envie: nada vai para o agente. Se a conta JÁ estava conectada e o login expirou, a tela abre na frente um aviso "Seu login do Claude expirou" com os botões Reconectar conta, Reiniciar a sessão e Agora não; depois do login, ' + nome + ' volta sozinho, na mesma conversa.',
    porque: 'Sem conta conectada o agente não consegue responder. Assim você resolve aqui mesmo, sem abrir terminal, e o que você mandou durante a queda não se perde: o campo guarda o texto e ' + nome + ' responde o que ficou pendente.' });
  if ($('btnSessoes') && !$('btnSessoes').hidden) {
    passos.push({ alvo: '#btnSessoes', titulo: 'O botão Sessões',
      oque: 'Um atalho para as sessões de trabalho de ' + nome + ': os cards que andam em paralelo com esta conversa. Uma bolinha vermelha avisa quando alguma espera uma decisão sua.',
      como: 'Toque nele e a tela de Sessões abre dentro do painel do agente, na mesma janela. No celular o texto some e fica só o ícone do monitor.',
      porque: 'É o mini-Bunker do agente: você acompanha e cria trabalhos longos sem sair procurando no menu, e o botão fica no topo, em todas as telas.' });
  }
  if (!COLAB) {
  passos.push({ alvo: '#btnMesa', titulo: 'O botão Mesa',
    oque: 'Um atalho para a Mesa de tarefas, onde ficam as tarefas de todos os agentes.',
    como: 'No celular, toque nele e a Mesa abre na mesma janela. Em tela larga (tablet ou dobrável aberto) ela abre ao lado da conversa, sem cobrir o texto, e o mesmo botão fecha de novo. Lá você acompanha o que está pendente e o que já foi feito.',
    porque: 'Você confere o andamento do trabalho sem sair procurando no menu e, em tela larga, sem largar a conversa.' });
  if (window.DGMesaLado && window.DGMesaLado.visivel()) passos.push({ alvo: '#mesaLadoFecha', titulo: 'Fechar a Mesa ao lado',
    oque: 'O botão com o X no alto do painel da Mesa, que está aberto ao lado da conversa.',
    como: 'Toque no X (ou aperte Esc com o foco no painel) e a conversa volta a ocupar o espaço todo. A Mesa lembra se estava aberta: na próxima vez que você entrar numa tela larga, ela reabre sozinha.',
    porque: 'Você escolhe quando ver a Mesa, e fechá-la devolve a largura para a conversa sem perder nada.' });
  passos.push({ alvo: '#btnNaoLida', titulo: 'Os selos dos agentes e o "não lida"',
    oque: 'Cada agente do menu e da fileira de avatares ganha um selo: pontinhos verdes quando está trabalhando, bolinha vermelha quando terminou e você ainda não leu, e um "!" laranja quando ele precisa de você (pede permissão, fez uma pergunta ou perdeu o login). Este botão marca a conversa de ' + nome + ' como não lida.',
    como: 'O selo vem do estado que o runner de cada agente informa, atualizado a cada 10 segundos com a tela aberta. A bolinha conta as respostas depois da última que você viu. Quem pede a sua atenção também pode mandar um aviso ao celular (ligue em "Ativar avisos neste aparelho"). Ao tocar em "não lida", o menu abre e a bolinha fica até você abrir a conversa de novo; nos outros agentes, use o ⋯ ou segure o dedo no nome.',
    porque: 'Com vários agentes trabalhando, você vê de relance quem espera por você e deixa para depois uma resposta que não quer ler agora, sem perder o fio.' });
  passos.push({ alvo: '#btnLembretes', titulo: 'O botão Lembretes',
    oque: 'Um atalho para a tela de lembretes.',
    como: 'Toque nele e a lista abre na mesma janela. Lá você cria, confirma e apaga lembretes.',
    porque: 'Lembrete que insiste até você confirmar só ajuda se for fácil de achar, por isso fica no topo.' });
  }
  if (!document.documentElement.classList.contains('sem-voz')) passos.push({ alvo: '#btnVoz', titulo: 'O botão Voz',
    oque: 'Um botão com o ícone de alto-falante que guarda os dois controles de voz: "Ler respostas em voz alta" e "Conversa contínua". Ele fica destacado quando qualquer um dos dois está ligado.',
    como: 'Toque nele e abre um quadro com os dois controles, cada um dizendo por escrito se está ligado ou desligado. Ligando a leitura, as respostas de ' + nome + ' são faladas. Ligando a conversa contínua, o painel volta a gravar o seu microfone quando termina de tocar a resposta. Esc ou um toque fora fecha o quadro.',
    porque: 'Os dois controles ficam juntos num botão só para sobrar espaço no topo; o nome de cada um aparece por escrito quando você abre.' });
  if ($('btnAnon') && !$('btnAnon').hidden) passos.push({ alvo: '#btnAnon', titulo: 'Documentos anonimizados',
    oque: 'Um selo que aparece só quando a anonimização de documentos está ligada para ' + nome + '. Ele leva à tela Anonimizar.',
    como: 'O filtro troca, nos documentos que você manda pelo botão +, nomes, CPF, telefone e outros dados por marcadores como [PESSOA_1], e o agente recebe a versão trocada. O filtro só lê documentos com texto. Fotos, vídeos, áudios e formatos sem leitor instalado são bloqueados, ou vão como estão se a opção "Enviar assim mesmo" estiver ligada neste agente. O arquivo sobe para o servidor ao ser escolhido, antes de você tocar em Enviar. Nas respostas dele, o botão "Ver com dados reais" mostra o texto de verdade e "Baixar versão final" entrega o arquivo com os dados reais.',
    porque: 'O agente e o modelo na nuvem trabalham sem receber os dados pessoais dos seus clientes, e você continua lendo tudo completo.' });
  if (window.DGSigilo) passos.push(window.DGSigilo.passoTour());
  passos.push(passoAlertas());
  passos.push(passoResultados());
  if (window.DGFoco && !COLAB) passos.push(window.DGFoco.passoTutorial());
  passos.push(passoAcervo());
  if (window.DGSegurancaResumo) passos.push(window.DGSegurancaResumo.passoSelo());
  return passos;
}

function iniciaTutorial() {
  if (!window.DGTour) {
    mostraErro('A visita guiada não carregou. Recarregue a página e tente de novo.');
    return;
  }
  const voltaMenu = window.DGMenuLado.mostraMenuParaTour();   // com o menu recolhido, a visita o mostra e depois devolve
  window.DGTour.inicia({ passos: passosTutorial(), aoFechar: () => { abreMenu(false); voltaMenu(); } });
}
$('btnTutorial').onclick = iniciaTutorial;
$('gmTutorial').onclick = iniciaTutorial;

/* ── Faixa de ferramentas: sombra só do lado que ainda tem ícone escondido ──
   A faixa (#tools) rola para o lado no celular; .tem-esq / .tem-dir no #ferr
   acendem a sombra da borda. */
(function () {
  const ferr = $('ferr'), tools = $('tools');
  if (!ferr || !tools) return;
  function confere() {
    const max = tools.scrollWidth - tools.clientWidth;
    ferr.classList.toggle('tem-esq', tools.scrollLeft > 2);
    ferr.classList.toggle('tem-dir', max > 2 && tools.scrollLeft < max - 2);
  }
  tools.addEventListener('scroll', confere, { passive: true });
  window.addEventListener('resize', confere);
  if (window.ResizeObserver) new ResizeObserver(confere).observe(tools);
  new MutationObserver(confere).observe(tools, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['hidden', 'style'] });
  confere();
})();

/* Acervo: a lista local aparece antes da revalidação da rede. */
const acPainel = $('acervoPainel'), acLista = $('acervoLista');
let acAba = 'midias';
// O HTML pode vir do cache do app de antes de uma atualização, sem o módulo de mídias: isso
// nunca pode derrubar a conversa inteira. Sem o módulo, só o acervo avisa para recarregar.
const cacheMidias = typeof DGMidias !== 'undefined'
  ? DGMidias.criar({ conta: caps.conta, agente: AGENTE.id, base: API,
    mudou: aba => { if (aba === acAba) pintaAcervo(); } })
  : null;
const ACERVO_SEM_MODULO = 'A página foi atualizada. Recarregue.';
function dadosAcervo(aba) {
  return cacheMidias ? cacheMidias.estado(aba)
    : { itens: [], carregou: true, carregando: false, proximo: null, erro: ACERVO_SEM_MODULO };
}
function pintaAcervo() {
  if (acPainel.hidden) return;
  const d = dadosAcervo(acAba);
  $('acervoEstado').textContent = !cacheMidias ? ACERVO_SEM_MODULO : d.erro ? 'Não consegui atualizar: ' + d.erro :
    (!d.carregou ? 'Carregando os itens recentes…' : d.itens.length + ' itens carregados' + (d.carregando ? ' · atualizando…' : '')) +
    (d.avisoCache ? ' · ' + d.avisoCache : '');
  let html = acAba === 'midias' ? '<div class="acgrade">' : '';
  for (const it of d.itens) {
    let corpo;
    if (acAba === 'links') corpo = `<a class="aclinha" href="${esc(it.url)}" target="_blank" rel="noopener">${esc(it.dominio)}<small>${esc(it.url)}</small></a>`;
    else {
      const md = it.media; midias[md.id] = md;
      const img = md.disponivel && md.thumb ? `<img src="${esc(md.thumb)}" loading="lazy" decoding="async" width="320" height="320" alt="${esc(md.nome)}" onerror="this.hidden=true">` : '';
      corpo = `<button class="${acAba === 'midias' ? 'acfoto' : 'aclinha'}" data-midia="${esc(md.id)}">${dsIcone(md.kind === 'video' ? 'play' : 'paperclip')} ${esc(md.nome)}${img}</button>`;
    }
    html += `<div class="acitem">${corpo}<button class="acir" data-origem="${esc(it.msg_id)}" title="Ir para a mensagem de origem">${esc(it.dia || '')} ${esc(it.hhmm || '')} ${dsIcone('reply')}</button></div>`;
  }
  if (acAba === 'midias') html += '</div>';
  if (d.erro && cacheMidias) html += '<button class="acmais" data-tentar>Atualizar novamente</button>';
  if (d.proximo) html += `<button class="acmais" data-mais ${d.carregando ? 'disabled' : ''}>${d.carregando ? 'Carregando…' : 'Carregar anteriores'}</button>`;
  else if (cacheMidias && d.carregou && !d.itens.length) html += '<p>Nenhum item deste tipo na conversa disponível.</p>';
  acLista.innerHTML = html;
}
function abreAcervo(aba = acAba) {
  acAba = aba; acPainel.hidden = false;
  for (const b of acPainel.querySelectorAll('[data-aba]')) b.setAttribute('aria-selected', String(b.dataset.aba === aba));
  pintaAcervo(); if (cacheMidias) cacheMidias.abrir(aba);
}
function fechaAcervo() { acPainel.hidden = true; if (cacheMidias) cacheMidias.fechar(); }
$('who').addEventListener('click', () => abreAcervo());
$('who').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); abreAcervo(); } });
$('av').addEventListener('click', () => abreAcervo());
$('acervoFechar').onclick = fechaAcervo;
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !e.defaultPrevented && !acPainel.hidden) { e.preventDefault(); fechaAcervo(); }
});
acPainel.querySelector('nav').onclick = e => { const b = e.target.closest('[data-aba]'); if (b) { acLista.scrollTop = 0; abreAcervo(b.dataset.aba); } };
acLista.addEventListener('scroll', () => {
  if (cacheMidias && acLista.scrollHeight - acLista.scrollTop - acLista.clientHeight < 250) cacheMidias.mais(acAba);
}, { passive: true });
acLista.onclick = async e => {
  if (!cacheMidias) return;
  if (e.target.closest('[data-mais]')) return cacheMidias.mais(acAba);
  if (e.target.closest('[data-tentar]')) return cacheMidias.abrir(acAba);
  const md = e.target.closest('[data-midia]'); if (md) return abreLightbox(md.dataset.midia);
  const origem = e.target.closest('[data-origem]'); if (!origem) return;
  try {
    const d = await api(API + '/compartilhados?mensagem=' + encodeURIComponent(origem.dataset.origem));
    const porId = new Map([...(d.msgs || []), ...msgs].map(m => [m.id, m]));
    msgs = [...porId.values()].sort((a, b) => a.ep - b.ep); fechaAcervo(); saiResultados(); render({ semRolar: true });
    const el = wrap.querySelector('[data-msg="' + CSS.escape(d.mensagem.id) + '"]');
    if (!el || !el.getClientRects().length || document.hidden) throw new Error('A mensagem não apareceu. Atualize a conversa.');
    rolagem.mostra(el, { block: 'center' }); el.classList.add('alerta-destaque');
    setTimeout(() => el.classList.remove('alerta-destaque'), 3000);
  } catch (err) { mostraErro(err.message); }
};
function passoAcervo() {
  return { alvo: '#acervoLista', antes: () => abreAcervo(), titulo: 'Mídias, links e arquivos',
    oque: 'Tudo o que foi compartilhado na conversa disponível, separado por tipo.',
    como: 'O aparelho mostra o que já guardou e busca novidades em segundo plano. Carrega 20 por vez, até 60 itens ou 30 dias; role para buscar os anteriores. Só miniaturas aparecem na grade.',
    porque: 'Reabrir o painel fica rápido e economiza dados. O arquivo completo só abre quando você toca nele.' };
}
$('acervoAjuda').onclick = () => window.DGTour.inicia({ passos: [passoAcervo()] });
document.addEventListener('click', async e => {
  const a = e.target.closest('a[href="/sair"]'); if (!a) return;
  e.preventDefault(); if (cacheMidias) await cacheMidias.limpar(); location.href = a.href;
});

/* ── Partida ──────────────────────────────────────────────────────────────── */
pintaLer();
pintaContinua();
pintaMic();
estadoOcioso();
const emCache = leCache();
if (emCache) {
  msgs = emCache;
  carregouUmaVez = true;
  render();
  rolagem.aoFim();
}
/* Link da fila de pedidos: /a/<agente>?msg=<id> abre a conversa rolada até a mensagem da entrega. */
async function pulaParaMensagemDoLink() {
  const id = new URLSearchParams(location.search).get('msg');
  if (!id || !/^[a-f0-9]{16}$/.test(id)) return;
  try {
    const d = await api(API + '/compartilhados?mensagem=' + encodeURIComponent(id));
    const porId = new Map([...(d.msgs || []), ...msgs].map(m => [m.id, m]));
    msgs = [...porId.values()].sort((a, b) => a.ep - b.ep);
    render({ semRolar: true });
    const el = wrap.querySelector('[data-msg="' + CSS.escape(d.mensagem.id) + '"]');
    if (!el || !el.getClientRects().length || document.hidden) throw new Error('A mensagem não apareceu na tela. Atualize a conversa.');
    rolagem.mostra(el, { block: 'center' });
    el.classList.add('alerta-destaque');
    setTimeout(() => el.classList.remove('alerta-destaque'), 3000);
  } catch (err) { mostraErro('Não consegui ir até a mensagem da entrega: ' + err.message); }
}
carregar(true).then(() => ligaStream()).then(pulaParaMensagemDoLink);
ligaResync();
if (caps.voz) conferecota();
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(e => console.warn('sw:', e.message));
}
/* Alertas de mensagem. O servidor guarda o reconhecimento entre aparelhos. */
const alertasPilha = $('alertasPilha'), alertasCaixa = $('alertasMensagem'), btnResultados = $('btnResultados');
let alertasLista = [], alertasLendo = false, alertasRevisao = 0;
const alertasEmCurso = new Set();
/* A escolha "Bolinhas de tarefas finalizadas" (menu, Configurações) é por usuário e vive no servidor. Ligada até provar o contrário. */
let bolinhasTarefas = true;
function posicionaAlertas() {
  alertasCaixa.style.bottom = Math.round(fundoLivre() + 74) + 'px';
}
/* Marca o alerta de uma mensagem como visto (em todos os aparelhos). Sem alerta aberto para ela, não faz nada. */
async function vistoDaMensagem(msgId) {
  let a = alertasLista.find(x => x.mensagem_id === msgId);
  alertasRevisao++;
  try {
    // O aviso de uma mensagem que acabou de chegar pode não estar na lista desta tela, que se atualiza a cada 10 s.
    if (!a) {
      alertasLista = (await api(API + '/alertas')).alertas || [];
      a = alertasLista.find(x => x.mensagem_id === msgId);
      if (!a) return;
    }
    await api(API + '/alertas/' + encodeURIComponent(a.id) + '/visto', { method: 'POST', body: {} });
    alertasLista = alertasLista.filter(x => x.id !== a.id);
  } catch (e) { mostraErro('O alerta foi mantido: ' + e.message); }
  finally { alertasRevisao++; desenhaAlertas(); }
}
function desenhaAlertas() {
  alertasPilha.replaceChildren();
  for (const a of alertasLista) {
    if (alertasEmCurso.has(a.id)) continue;
    const b = document.createElement('button');
    b.type = 'button'; b.innerHTML = a.tipo === 'entrega' ? dsIcone('check-circle') : dsIcone('alert');
    b.title = (a.tipo === 'entrega' ? 'Resultado pronto' : 'Precisa de você') + ': ir até a mensagem e retirar o aviso';
    b.setAttribute('aria-label', b.title);
    b.onclick = async () => {
      saiResultados();
      alertasRevisao++; alertasEmCurso.add(a.id); desenhaAlertas();
      try {
        const d = await api(API + '/alertas/' + encodeURIComponent(a.id) + '/mensagem');
        if (resEstado.ativo) return;
        // Mescla também o que chegou pelo SSE enquanto a origem era carregada.
        const porId = new Map([...(d.msgs || []), ...msgs].map(m => [m.id, m]));
        porId.set(d.mensagem.id, d.mensagem);
        msgs = Array.from(porId.values()).sort((a, b) => a.ep - b.ep);
        maisAntigas = !!d.mais_antigas;
        render({ semRolar: true });
        const el = wrap.querySelector('[data-msg="' + CSS.escape(d.mensagem.id) + '"]');
        if (!el || !el.getClientRects().length || document.hidden) throw new Error('A mensagem não foi encontrada na tela. Tente novamente.');
        el.classList.add('alerta-destaque');
        rolagem.mostra(el, { block: 'center' });
        setTimeout(() => el.classList.remove('alerta-destaque'), 3000);
        await api(API + '/alertas/' + encodeURIComponent(a.id) + '/visto', { method: 'POST', body: {} });
        alertasLista = alertasLista.filter(x => x.id !== a.id);
      } catch (e) { mostraErro('O alerta foi mantido: ' + e.message); }
      finally { alertasRevisao++; alertasEmCurso.delete(a.id); desenhaAlertas(); }
    };
    alertasPilha.append(b);
  }
  // A pilha e o "?" dela somem com a preferência desligada ou sem alertas; a bolinha Resultados fica sempre.
  const mostraPilha = bolinhasTarefas && alertasPilha.childElementCount > 0;
  alertasPilha.hidden = !mostraPilha;
  $('alertasAjuda').hidden = !mostraPilha;
  const n = alertasLista.length;
  const contador = $('resultadosN');
  contador.hidden = n === 0;
  contador.textContent = n > 99 ? '99+' : String(n);
  btnResultados.setAttribute('aria-label', 'Resultados do dia' + (n ? ': ' + n + (n === 1 ? ' aviso não visto' : ' avisos não vistos') : ''));
  posicionaAlertas();
}
function passoAlertas() {
  return { alvo: '[data-tour="alertas"]', titulo: 'Resultados e pedidos',
    oque: 'Um ícone de visto indica que um resultado importante ficou pronto. Um ícone de alerta indica que o agente precisa de você: parou esperando uma decisão, uma aprovação ou um dado.',
    como: 'Cada ícone corresponde a uma mensagem marcada pelo agente. Toque para ir até ela e retirar o aviso em todos os aparelhos. A borda colorida do balão permanece. Retirar um aviso de "precisa de você" não significa autorizá-lo: responda na conversa. Se essa pilha atrapalhar, desligue "Bolinhas de tarefas finalizadas" nas Configurações do menu.',
    porque: 'A pilha lembra o que merece atenção, mesmo depois de fechar o app. Você limpa um aviso por vez, sem uma tela de gestão.' };
}
$('alertasAjuda').onclick = () => window.DGTour.inicia({ passos: [passoAlertas()] });
async function consultaAlertas() {
  if (alertasLendo || document.hidden) return;
  alertasLendo = true;
  const revisao = alertasRevisao;
  try {
    const d = await api(API + '/alertas');
    if (revisao === alertasRevisao) { alertasLista = d.alertas || []; desenhaAlertas(); }
    if (d.avisos && d.avisos.length) mostraAviso(d.avisos.join(' '));
  } catch (e) { mostraErro('Não consegui atualizar os alertas: ' + e.message); }
  finally { alertasLendo = false; }
}
consultaAlertas(); setInterval(consultaAlertas, 10000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) consultaAlertas(); });
window.addEventListener('resize', posicionaAlertas);

/* Preferência das bolinhas: o menu avisa na primeira leitura e quando a pessoa muda a escolha. */
window.addEventListener('dgclaw:bolinhas', ev => {
  bolinhasTarefas = !(ev.detail && ev.detail.bolinhas_tarefas === false);
  desenhaAlertas();
});
/* ── Modo Resultados ─────────────────────────────────────────────────────────
   A lista de mensagens marcadas do dia (GET /resultados) ocupa o lugar da conversa. Tocar na bolinha de novo, o
   Esc ou tocar numa mensagem sai do modo; a conversa volta com a rolagem de antes. */
const resPainel = $('resultadosPainel'), resLista = $('resLista'), resFaixa = $('resFaixa'), resAnterior = $('resDiaAnt');
const resEstado = { ativo: false, anterior: null, topo: 0, grudado: true, lendo: 0, pedido: null, carregando: false, emVoo: false, refazer: false, pintado: '' };
const ROTULO_MARCA = { resultado: 'Resultado', precisa_de_voce: 'Precisa de você' };
function diaPorExtenso(iso) {
  const g = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  return g ? g[3] + '/' + g[2] + '/' + g[1] : '';
}
/* Na tela do dono, o texto só entra com o modo escondido confirmado como desligado: se o módulo dele não carregou, a
   preferência não foi aplicada. O colaborador não tem o modo. */
function resEscondido() {
  if (document.body.classList.contains('sigilo')) return true;
  return !COLAB && !(window.DGSigilo && window.DGSigilo.ligado() === false);
}
function htmlResultado(m) {
  const marca = marcaDe(m);
  // com o modo escondido, o texto nem entra no HTML
  const conteudo = resEscondido() ? esc(m.hhmm) : `<div class="res-conteudo">${htmlCorpo(m, true)}</div>`;
  return `<div class="row her marca-${marca}" data-res="${esc(m.id)}" role="button" tabindex="0">` +
    `<div class="bub"><span class="res-rotulo">${esc(ROTULO_MARCA[marca] || '')}</span>${conteudo}</div></div>`;
}
let resMensagens = [], resSigilo = resEscondido();
function desenhaResultados() {
  resSigilo = resEscondido();
  resLista.innerHTML = resMensagens.length ? resMensagens.map(htmlResultado).join('')
    : '<p class="res-vazio">Nenhuma mensagem marcada neste dia.</p>';
}
new MutationObserver(() => {
  const agora = resEscondido();
  if (agora === resSigilo) return;
  resSigilo = agora;
  if (resEstado.ativo && resLista.childElementCount) desenhaResultados();
}).observe(document.body, { attributes: true, attributeFilter: ['class'] });
/* "manter": atualização de um dia que já está na tela, sem mexer na posição de quem lê. */
function pintaResultados(d, hoje, manter) {
  const chegou = JSON.stringify(d);
  if (manter && chegou === resEstado.pintado) return;
  resEstado.pintado = chegou;
  const topo = chat.scrollTop, topoLista = resLista.scrollTop;
  const c = d.contagem || { resultado: 0, precisa_de_voce: 0 };
  const titulo = hoje ? 'Resultados de hoje' : 'Resultados de ' + diaPorExtenso(d.dia);
  const nR = c.resultado, nP = c.precisa_de_voce;
  resFaixa.textContent = titulo + ' · ' + nR + (nR === 1 ? ' resultado' : ' resultados') + ' · ' + nP + (nP === 1 ? ' precisa de você' : ' precisam de você');
  resAnterior.hidden = !d.dia_anterior;
  resAnterior.dataset.dia = d.dia_anterior || '';
  resMensagens = d.mensagens;
  desenhaResultados();
  resLista.scrollTop = manter ? topoLista : 0;
  chat.scrollTop = manter ? topo : 0;
}
async function carregaResultados(dia, hoje, manter) {
  const volta = ++resEstado.lendo;
  resEstado.pedido = { dia, hoje };
  resEstado.carregando = !manter; resEstado.emVoo = true; resEstado.refazer = false;
  if (!manter) resFaixa.textContent = 'Carregando os resultados…';
  try {
    const d = await api(API + '/resultados' + (dia ? '?dia=' + encodeURIComponent(dia) : ''));
    if (volta !== resEstado.lendo || !resEstado.ativo) return;
    resEstado.anterior = d.dia_anterior || null;
    resEstado.carregando = resEstado.emVoo = false;
    pintaResultados(d, hoje, manter);
    if (resEstado.refazer) atualizaResultados();
  } catch (e) {
    if (volta !== resEstado.lendo || !resEstado.ativo) return;
    resFaixa.textContent = 'Não consegui carregar os resultados: ' + e.message;
    resLista.replaceChildren();
    resEstado.carregando = resEstado.emVoo = false; resEstado.pintado = ''; resMensagens = [];
    mostraErro('Não consegui carregar os resultados: ' + e.message);
  }
}
/* Pede de novo o dia aberto. Se ele ainda está sendo carregado, o pedido novo substitui o anterior. */
function atualizaResultados() {
  const p = resEstado.ativo && resEstado.pedido;
  if (p) carregaResultados(p.dia, p.hoje, !resEstado.carregando);
}
/* O que o stream trouxe mexe na lista aberta? Marca nova, trocada ou retirada, e mensagem que saiu da conversa. */
function resultadosAcompanham(novas, sumidas) {
  if (!resEstado.ativo) return;
  // Com uma resposta a caminho não dá para saber se ela já traz a novidade: ela aparece e a lista é pedida de novo.
  if (resEstado.emVoo) { if (novas.length || sumidas.length) resEstado.refazer = true; return; }
  if (sumidas.length || novas.some(m => marcaDe(m) || resMensagens.some(x => x.id === m.id))) atualizaResultados();
}
function entraResultados() {
  if (resEstado.ativo) return;
  resEstado.ativo = true;
  resMensagens = []; resEstado.pintado = '';
  resEstado.topo = chat.scrollTop; resEstado.grudado = grudadoNoFim;
  clearTimeout(lidoTimer);
  wrap.hidden = true; resPainel.hidden = false;
  btnResultados.setAttribute('aria-pressed', 'true');
  carregaResultados(null, true);
}
function saiResultados() {
  if (!resEstado.ativo) return;
  resEstado.ativo = false; resEstado.lendo++;
  resPainel.hidden = true; wrap.hidden = false;
  btnResultados.setAttribute('aria-pressed', 'false');
  chat.scrollTop = resEstado.topo; ultimoTopoChat = chat.scrollTop; grudadoNoFim = resEstado.grudado;
  resLista.replaceChildren();
  avisaVendo(); agendaLido(); verificaBordas();
}
btnResultados.onclick = () => (resEstado.ativo ? saiResultados() : entraResultados());
resAnterior.onclick = () => { if (resEstado.anterior) carregaResultados(resEstado.anterior, false); };
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !e.defaultPrevented && resEstado.ativo && acPainel.hidden) saiResultados();
});
async function abreDoResultado(id) {
  const m = resMensagens.find(x => x.id === id);
  saiResultados();
  try {
    await irParaMensagem(id, m.ep);
    await vistoDaMensagem(id);
  } catch (e) { mostraErro('Não consegui ir até a mensagem: ' + e.message); }
}
// Antes de abrir a mensagem: copiar o bloco só copia (a captura para a propagação).
resLista.addEventListener('click', copiaDoBloco, true);
resLista.addEventListener('click', ev => {
  const visual = ev.target.closest('[data-res-visual]');
  if (visual) { abreTelaVisual(midias[visual.dataset.resVisual]); return; }
  const midia = ev.target.closest('[data-mid]');
  if (midia) { destravarAudio(); abreLightbox(midia.dataset.mid); return; }
  if (ev.target.closest('a,audio,video,iframe,summary')) return;
  const r = ev.target.closest('[data-res]');
  if (r) abreDoResultado(r.dataset.res);
});
resLista.addEventListener('keydown', ev => {
  if (ev.key !== 'Enter' && ev.key !== ' ') return;
  const r = ev.target.closest('[data-res]');
  if (r && ev.target === r) { ev.preventDefault(); abreDoResultado(r.dataset.res); }
});
function passoResultados() {
  return { alvo: '#btnResultados', titulo: 'A bolinha Resultados',
    oque: 'A bolinha com o ícone de prancheta abre a lista de resultados do dia: só as mensagens que o agente marcou como resultado pronto ou como "precisa de você". O número é de avisos que você ainda não viu.',
    como: 'Toque nela e a lista substitui a conversa, com a faixa "Resultados de hoje" contando quantas mensagens são de cada tipo. "Dia anterior" volta um dia de cada vez, até 60 dias. Toque numa mensagem para ir até ela na conversa e tirar o aviso dela. Toque na bolinha de novo ou aperte Esc para voltar exatamente de onde estava.',
    porque: 'No fim do dia você confere o que ficou pronto e o que ficou esperando você sem rolar a conversa inteira.' };
}
/* ── Reiniciar sessão do agente ─────────────────────────────────────────────
   O item #gmReiniciar mora no menu (casca.js) e nasce escondido: só a Conversa o mostra.
   Fluxo: diálogo de confirmação, POST /reiniciar (o runner refaz o processo e retoma a MESMA
   conversa), faixa no topo e acompanhamento pela foto de atividade que o stream já traz.
   "De volta" = o agente deixou de estar sem sinal por 2 leituras seguidas. Teto de 150 s. */
(function () {
  const faixaR = $('faixaReinicio'), dlg = $('dlgReinicio'), item = $('gmReiniciar');
  if (!faixaR || !dlg || !item) { console.warn('reinício: faltam elementos na página (faixa, diálogo ou item do menu); o botão não foi ligado.'); return; }
  const URL_REINICIO = API + '/reiniciar';
  const txt = faixaR.querySelector('.rtxt'), ico = faixaR.querySelector('.rico');
  let tempo = null, sumir = null, emCurso = false;
  item.closest('section').hidden = false;

  function mostra(tipo, texto, acoes) {
    clearTimeout(sumir);
    faixaR.className = tipo;
    faixaR.hidden = false;
    ico.innerHTML = tipo === 'ok' ? dsIcone('check') : tipo === 'erro' ? dsIcone('alert') : dsIcone('refresh');
    txt.textContent = texto;
    faixaR.querySelectorAll('.racoes').forEach(e => e.remove());
    if (acoes && acoes.length) {
      const caixa = document.createElement('div');
      caixa.className = 'racoes';
      for (const a of acoes) {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = a.rotulo; b.onclick = a.fn;
        caixa.appendChild(b);
      }
      faixaR.appendChild(caixa);
    }
  }
  const esconde = () => { clearTimeout(sumir); clearTimeout(tempo); faixaR.hidden = true; faixaR.className = ''; };
  const falha = causa => mostra('erro', 'Não consegui reiniciar a sessão de ' + AGENTE.nome + ': ' + causa, [
    { rotulo: 'Fechar', fn: esconde }, { rotulo: 'Tentar de novo', fn: dispara }]);

  function acompanha(textoInicial) {
    clearTimeout(tempo);
    const ini = Date.now();
    // Só vale retrato do servidor posterior ao pedido: a foto que já estava na tela pode ser antiga
    // e ainda mostrar o agente "vivo" (ou "sem login") de antes do reinício.
    const marco = atvAgoraMs() / 1000;
    let vivas = 0, ultimoAgora = null;
    mostra('rodando', textoInicial || 'Reiniciando a sessão de ' + AGENTE.nome + '…');
    const volta = () => {
      const v = PURO.avaliaVolta({ marco, ultimoAgora, vivas, foto: window.atividadeFoto, agenteId: AGENTE.id, streamAberto, decorridoMs: Date.now() - ini });
      vivas = v.vivas; ultimoAgora = v.ultimoAgora;
      if (v.acao === 'indeterminado') {
        emCurso = false;
        mostra('ok', 'Pedi o reinício da sessão de ' + AGENTE.nome + ', mas não consigo confirmar quando ele volta (o arquivo conversa-puro.js não carregou). Recarregue a página para conferir.');
        sumir = setTimeout(esconde, 12000);
        return;
      }
      if (v.acao === 'sem_login' || v.acao === 'login_expirado') {
        emCurso = false;
        return falha('o agente voltou, mas está sem a conta do Claude/Codex conectada. ' + (v.motivo || 'Conecte a conta pelo cartão que aparece na conversa.'));
      }
      if (v.acao === 'voltou') {
        emCurso = false;
        mostra('ok', AGENTE.nome + ' voltou. A conversa continua daqui, de onde estava.');
        sumir = setTimeout(esconde, 8000);
        return;
      }
      if (Date.now() - ini > 150000) {
        emCurso = false;
        return falha('passaram 150 s e o agente não voltou a responder. Peça ao Admin para conferir o serviço dele (dgclaw status).');
      }
      tempo = setTimeout(volta, 2000);
    };
    tempo = setTimeout(volta, 2000);
  }

  async function dispara() {
    if (emCurso) return;
    emCurso = true;
    mostra('rodando', 'Reiniciando a sessão de ' + AGENTE.nome + '…');
    try {
      await api(URL_REINICIO, { method: 'POST', body: {}, timeoutMs: 40000 });
    } catch (e) {
      // 504: o pedido pode ter chegado ao runner. Oferecer "Tentar de novo" já reiniciaria duas vezes,
      // então a faixa mostra o aviso e passa a acompanhar até o agente responder.
      if (e.status === 504) return acompanha(e.message);
      emCurso = false;
      return falha(e.message);
    }
    acompanha();
  }

  function abreDialogo() {
    abreMenu(false);
    if (emCurso) return;
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
    $('dlgReinicioNao').focus();
  }
  const fechaDialogo = () => { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); };
  $('dlgReinicioNao').onclick = fechaDialogo;
  $('dlgReinicioSim').onclick = () => { fechaDialogo(); dispara(); };
  item.onclick = abreDialogo;
  reiniciaSessao = dispara;   // o pop-up de login expirado usa o mesmo reinício e a mesma faixa
})();

}   // fim de iniciaTela

boot();

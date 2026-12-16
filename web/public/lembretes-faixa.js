'use strict';
/* lembretes-faixa.js: a faixa de lembretes no alto da conversa com os lembretes que estão tocando agora.

   Lê GET /api/v1/lembretes (campo "insistindo") a cada 15 s e quando a aba volta ao foco. Cada
   ocorrência vira uma linha com o agente, o texto, "aviso n de teto" e os botões Feito e Adiar
   (10 min, 30 min, 1 h). Erro do servidor aparece na própria faixa, com a frase que ele mandou.
   Contrato das rotas: web/docs/LEMBRETES.md. As funções que só montam texto ficam fora do DOM e
   têm teste em web/test/lembretes-tela.test.js. */
(function (raiz, fabrica) {
  const m = fabrica(raiz);
  if (typeof module === 'object' && module.exports) module.exports = m;
  else raiz.DGLembretesFaixa = m;
})(this, function (raiz) {
  const POLL_MS = 15000;
  const ADIAR = [[10, '10 min'], [30, '30 min'], [60, '1 h']];

  const esc = s => String(s == null ? '' : s)
    .replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* "aviso 3 de 12" */
  function rotuloAviso(item) {
    return 'aviso ' + (item.envio || 1) + ' de ' + item.teto;
  }

  function linhaHtml(item, bloqueada) {
    const id = esc(item.id);
    const dis = bloqueada ? ' disabled' : '';
    const menu = ADIAR.map(([min, nome]) =>
      `<button type="button" class="lf-min" data-adiar="${id}" data-min="${min}"${dis}>${nome}</button>`).join('');
    return `<li class="lf-item" data-oc="${id}">` +
      `<div class="lf-txt"><b>${esc(item.agente_nome || item.agente)}</b> ${esc(item.texto)} ` +
      `<small>${esc(rotuloAviso(item))}</small></div>` +
      `<div class="lf-acoes"><button type="button" class="lf-feito" data-feito="${id}"${dis}>Feito</button>` +
      `<button type="button" class="lf-adiar" data-menu="${id}" aria-expanded="false"${dis}>Adiar</button></div>` +
      `<div class="lf-menu" hidden>${menu}</div></li>`;
  }

  const PASSO = {
    alvo: '#faixaLembretes',
    titulo: 'Faixa de lembretes',
    oque: 'Os lembretes que estão tocando agora, de qualquer agente. Cada linha mostra quem lembra, o que é e quantos avisos já saíram.',
    como: 'O ' + (typeof dsMarca !== 'undefined' ? dsMarca.nome : 'DG Claw') + ' confere a cada 15 segundos e repete o aviso no intervalo do lembrete (5 minutos, se você não mudou) até o teto. Feito encerra a ocorrência em todos os aparelhos. Adiar traz o aviso de volta no prazo que você escolher, com a contagem de avisos zerada.',
    porque: 'Para você não esquecer de algo que pediu para ser lembrado, mesmo que tenha deixado passar o primeiro aviso.',
  };

  /* Falha de rede no polling (15 s) só aparece na tela a partir da 2ª seguida: a conexão do
     celular cai e volta sozinha, e acusar erro na primeira vez era alarme falso. Erro de HTTP
     (o servidor respondeu) e ação do usuário aparecem na hora. Sucesso zera o contador. */
  const FALHAS_REDE_PARA_AVISAR = 2;

  // só uma resposta ok COM a lista "insistindo" é sucesso (zera o contador e repinta a faixa)
  function listaValida(r) {
    return !!(r && r.ok && r.json && Array.isArray(r.json.insistindo));
  }
  function decideErroPolling(r, falhasRede) {
    if (r.ok) return { mostra: false, falhasRede: 0 };
    if (r.rede) {
      const n = falhasRede + 1;
      return { mostra: n >= FALHAS_REDE_PARA_AVISAR, falhasRede: n };
    }
    return { mostra: true, falhasRede: 0 };
  }

  // resultado em que o servidor pode ter aplicado a ação sem a resposta chegar
  function incerto(r) {
    return !!(r && (r.rede || r.status === 502 || r.status === 503 || r.status === 504));
  }
  // libera as ocorrências cujo limite é anterior à consulta que acabou de dar certo (Infinity nunca sai)
  function liberaBloqueios(bloqueadas, minha) {
    for (const [id, limite] of Array.from(bloqueadas)) {
      if (limite < minha) bloqueadas.delete(id);
    }
    return bloqueadas;
  }

  if (!raiz.document) return { rotuloAviso, linhaHtml, PASSO, ADIAR, decideErroPolling, listaValida, incerto, liberaBloqueios };

  /* ── Parte com DOM ─────────────────────────────────────────────────────── */
  let faixa = null;
  let lista = null;
  let erroEl = null;
  let atual = [];
  let ocupado = false;
  let falhasRede = 0;   // falhas de rede seguidas do polling

  function monta() {
    faixa = document.createElement('section');
    faixa.id = 'faixaLembretes';
    faixa.className = 'lf';
    faixa.setAttribute('role', 'region');
    faixa.setAttribute('aria-live', 'polite');
    faixa.setAttribute('aria-label', 'Lembretes tocando agora');
    faixa.hidden = true;
    faixa.innerHTML = '<div class="lf-topo"><span class="lf-tit">' + dsIcone('clock') + ' Lembretes</span>' +
      '<a class="lf-ver" href="/lembretes">ver todos</a>' +
      '<button type="button" class="lf-ajuda" id="faixaLembretesAjuda" aria-label="Tutorial da faixa de lembretes" ' +
      'title="O que é esta faixa">?</button></div><ul class="lf-lista" id="faixaLembretesLista"></ul>' +
      '<p class="lf-erro" id="faixaLembretesErro" role="alert" hidden></p>';
    const cab = document.querySelector('header');
    if (cab && cab.parentNode) cab.parentNode.insertBefore(faixa, cab.nextSibling);
    else document.body.insertBefore(faixa, document.body.firstChild);
    lista = faixa.querySelector('#faixaLembretesLista');
    erroEl = faixa.querySelector('#faixaLembretesErro');
    faixa.querySelector('#faixaLembretesAjuda').onclick = () => {
      if (!window.DGTour) { mostraErro('A visita guiada não carregou. Recarregue a página e tente de novo.'); return; }
      window.DGTour.inicia({ passos: [PASSO] });
    };
    lista.addEventListener('click', aoClicar);
  }

  function mostraErro(texto) {
    erroEl.textContent = texto || '';
    erroEl.hidden = !texto;
    if (texto) faixa.hidden = false;
  }

  function pinta() {
    lista.innerHTML = atual.map(i => linhaHtml(i, bloqueadas.has(String(i.id)))).join('');
    faixa.hidden = !atual.length && erroEl.hidden;
  }

  /* Ocorrência com ação enviada fica com os botões desligados (bloqueadas: id -> limite). Se o
     resultado é certo ou incerto (rede, 502/503/504), só uma consulta iniciada depois da ação libera;
     erro HTTP certo (ex.: 400, 404, 409) libera na hora. */
  let seqConsulta = 0;
  const bloqueadas = new Map();

  async function chamar(metodo, caminho, corpo) {
    // prazo de 20 s cobrindo o fetch e a leitura do corpo: sem ele, uma consulta pendente deixava
    // `ocupado` ligado e o polling parava em silêncio
    const ctl = new AbortController();
    let venceu = false;
    const timer = setTimeout(() => { venceu = true; ctl.abort(); }, 20000);
    try {
      let r;
      try {
        r = await fetch(caminho, {
          method: metodo, credentials: 'same-origin', cache: 'no-store', signal: ctl.signal,
          headers: corpo === undefined ? {} : { 'Content-Type': 'application/json' },
          body: corpo === undefined ? undefined : JSON.stringify(corpo),
        });
      } catch (e) {
        return erroRede(venceu, e);
      }
      let json = null;
      try { json = await r.json(); } catch (e) {
        console.warn('lembretes-faixa: a resposta de ' + caminho + ' não veio em JSON:', e.message);
        // HTTP de erro com corpo fora de JSON (ex.: 502 do proxy): erro HTTP, não falha de rede
        if (!r.ok && !venceu) return { ok: false, status: r.status, erro: 'O servidor respondeu ' + r.status + ' em ' + caminho + '.' };
        // HTTP ok com o corpo interrompido ou fora de JSON: tratar como falha de rede, nunca como lista vazia
        return erroRede(venceu, e);
      }
      if (!r.ok) return { ok: false, status: r.status, erro: (json && json.erro) || ('O servidor respondeu ' + r.status + ' em ' + caminho + '.') };
      return { ok: true, json: json || {} };
    } finally {
      clearTimeout(timer);
    }
  }

  function erroRede(venceu, e) {
    const causa = venceu ? 'sem resposta em 20 s' : e.message;
    return { ok: false, rede: true, erro: 'Não consegui falar com o servidor (' + causa + '). Confira a conexão; tento de novo em instantes.' };
  }

  async function atualiza() {
    if (ocupado) return;
    ocupado = true;
    const minha = ++seqConsulta;
    try {
      const r = await chamar('GET', '/api/v1/lembretes');
      // ok sem a lista "insistindo" (corpo vazio ou de outro formato) conta como falha: não zera o contador
      const valida = listaValida(r);
      const dec = decideErroPolling(valida ? r : (r.ok ? { ok: false, rede: true } : r), falhasRede);
      falhasRede = dec.falhasRede;
      if (r.ok && !valida) {
        console.warn('lembretes-faixa: resposta sem a lista insistindo; mantendo a última lista na tela');
        if (dec.mostra) mostraErro('Não consegui ler os lembretes: o servidor respondeu sem a lista.');
        return;
      }
      if (!r.ok) {
        if (dec.mostra) mostraErro('Não consegui ler os lembretes: ' + r.erro);
        else console.warn('lembretes-faixa: falha de rede na leitura dos lembretes (1ª seguida, não aviso ainda):', r.erro);
        return;
      }
      liberaBloqueios(bloqueadas, minha);
      mostraErro('');
      atual = r.json.insistindo;
      pinta();
    } finally { ocupado = false; }
  }

  async function aoClicar(ev) {
    const b = ev.target.closest('button');
    if (!b) return;
    const li = b.closest('.lf-item');
    if (b.dataset.menu) {
      const menu = li.querySelector('.lf-menu');
      menu.hidden = !menu.hidden;
      b.setAttribute('aria-expanded', String(!menu.hidden));
      return;
    }
    let caminho; let corpo;
    if (b.dataset.feito) { caminho = '/api/v1/lembretes/ocorrencias/' + encodeURIComponent(b.dataset.feito) + '/feito'; corpo = { origem: 'tela' }; }
    else if (b.dataset.adiar) { caminho = '/api/v1/lembretes/ocorrencias/' + encodeURIComponent(b.dataset.adiar) + '/adiar'; corpo = { minutos: Number(b.dataset.min) }; }
    else return;
    const id = String(b.dataset.feito || b.dataset.adiar);
    bloqueadas.set(id, Infinity);
    li.querySelectorAll('button').forEach(x => { x.disabled = true; });
    const r = await chamar('POST', caminho, corpo);
    if (r.ok) {
      // um GET antigo ainda em voo traria a ocorrência de antes da ação: só uma consulta nova libera
      bloqueadas.set(id, seqConsulta);
      mostraErro('');
      atualiza();
      return;
    }
    if (incerto(r)) {
      // o servidor pode ter aplicado a ação: não reabilita; só uma consulta iniciada depois libera
      bloqueadas.set(id, seqConsulta);
      mostraErro('Não deu para confirmar se a ação foi registrada (' + (r.status ? 'HTTP ' + r.status : 'sem resposta do servidor') + '). Conferindo a lista de novo.');
      atualiza();
      return;
    }
    bloqueadas.delete(id);
    li.querySelectorAll('button').forEach(x => { x.disabled = false; });
    mostraErro(r.erro);
    return;
  }

  function inicia() {
    monta();
    atualiza();
    setInterval(atualiza, POLL_MS);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') atualiza(); });
  }

  // Colaborador não vê lembretes: o servidor negaria a chamada.
  if (raiz.DGPapel && raiz.DGPapel.colaborador) return;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', inicia);
  else inicia();

  return { rotuloAviso, linhaHtml, PASSO, ADIAR, decideErroPolling, atualiza };
});

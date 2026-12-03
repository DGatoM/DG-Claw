'use strict';
/* estado-agente.js: o que a faixa da conversa diz depois de enviar (testado em web/test/estado-agente.test.js).
   decideFaixa é pura: recebe a foto do agente, o estado da conexão e as mensagens pendentes e devolve o que
   mostrar. montaReiniciar é o botão "Reiniciar o agente" com confirmação curta, dentro da própria faixa.
   Carregado antes do conversa.js; no navegador vira window.DGEstadoAgente. */
(function (raiz, fabrica) {
  const m = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else raiz.DGEstadoAgente = m;
})(this, function () {
  const SEM_PULSO_MS = 40000;       // o servidor manda um pulso a cada 15 s: 40 s sem ele é conexão morta
  const SEM_COMECAR_MS = 60000;     // recebida e ainda sem começar depois disto vira aviso com botão

  const num = v => typeof v === 'number' && isFinite(v);

  function contaNaoChegou(est, pendentes) {
    const ret = est && est.retidos;
    const lista = Array.isArray(ret) ? ret : null;
    const retidos = lista ? lista.length : (num(ret) && ret > 0 ? Math.floor(ret) : 0);
    const ids = new Set((lista || []).map(x => x && (x.msg || x.id)).filter(Boolean));
    const falhas = (pendentes || []).filter(p => p && p.estado === 'falhou' && !(p.msgId && ids.has(p.msgId))).length;
    return retidos + falhas;
  }

  // O servidor manda os segundos que faltavam na hora da foto; a tela desconta o tempo que passou desde então.
  function contagem(vida, fotoEm, agora) {
    if (!num(vida.proxima_em)) return '';
    const resta = Math.max(0, Math.ceil(vida.proxima_em - (num(fotoEm) ? (agora - fotoEm) / 1000 : 0)));
    return ' em ' + resta + ' s';
  }

  // Comando cru (/context, /compact...) não vira turno: sem id de mensagem ou começando por "/" nunca gera
  // "recebida" nem "ainda não começou a responder".
  const ehComando = p => !p.msgId || /^\s*\//.test(String(p.texto || ''));

  function naFilaDoAgente(est, p) {
    if (p.fila) return true;
    return !!(p.msgId && est && Array.isArray(est.na_fila) && est.na_fila.some(x => x && x.msg === p.msgId));
  }

  /**
   * est: foto deste agente (atividade, com est.vida quando o servidor é novo); streamAberto: o EventSource está aberto;
   * fotoEm e ultimoPulsoEm: quando chegou a última foto e o último pulso (ms, ou null); pendentes: os balões do
   * navegador ainda sem cópia na conversa; agora: ms; nome: do agente.
   * Devolve { mostra, padrao, classe, nome, acao, reiniciar, situacao }. `padrao` = a faixa de trabalho de sempre
   * (conversa.js atvFrase) cuida do texto; classe: '' | atv-cinza | atv-alerta | atv-erro.
   */
  function decideFaixa({ est, streamAberto, fotoEm, ultimoPulsoEm, pendentes, agora, nome }) {
    const quem = nome || 'O agente';
    const saida = (extra) => Object.assign({ mostra: true, padrao: false, classe: '', nome: '', acao: '', reiniciar: false, situacao: null }, extra);
    const escondida = saida({ mostra: false });

    // Conexão primeiro: com o stream fechado ou sem pulso a foto está velha, e "pronto" seria chute.
    const ultimoSinal = Math.max(num(fotoEm) ? fotoEm : 0, num(ultimoPulsoEm) ? ultimoPulsoEm : 0);
    const semPulso = num(ultimoPulsoEm) && agora - ultimoSinal > SEM_PULSO_MS;
    if ((!streamAberto && (est || num(fotoEm))) || (streamAberto && semPulso)) {
      return saida({ classe: 'atv-cinza', nome: 'Sem conexão com o painel, reconectando', situacao: 'sem_conexao' });
    }
    const emVoo = (pendentes || []).filter(p => p && (p.estado === 'enviando' || p.estado === 'enviada') && !p.copia);
    // Depois de enviar sempre há estado: sem foto ainda, a faixa diz que está conferindo, nunca some.
    if (!est) return emVoo.length ? saida({ classe: 'atv-cinza', nome: 'Conferindo ' + quem, situacao: 'conferindo' }) : escondida;

    const vida = est.vida && typeof est.vida === 'object' ? est.vida : null;
    const sit = vida ? vida.situacao : null;
    if (sit === 'reiniciando') return saida({ classe: 'atv-alerta', nome: vida.titulo + contagem(vida, fotoEm, agora), acao: vida.detalhe || '', reiniciar: !!vida.pode_reiniciar, situacao: sit });
    if (sit === 'parada' || sit === 'sem_contato') return saida({ classe: 'atv-erro', nome: vida.titulo, acao: vida.detalhe || '', reiniciar: !!vida.pode_reiniciar, situacao: sit });
    if (sit === 'nao_respondeu') return saida({ classe: 'atv-alerta', nome: vida.titulo, acao: vida.detalhe || '', reiniciar: false, situacao: sit });
    if (sit === 'ligando') return saida({ classe: 'atv-cinza', nome: vida.titulo, acao: vida.detalhe || '', situacao: sit });
    if (sit === 'trabalhando' || sit === 'esperando_voce') return saida({ padrao: true, situacao: sit });

    // Sem vida (servidor antigo): só o estado de sempre. Qualquer coisa fora de "ocioso" é da faixa de trabalho.
    const ociosa = vida ? (sit === 'ociosa' || sit === 'nao_confirmada') : est.estado === 'ocioso';
    if (!ociosa) return saida({ padrao: true, situacao: null });

    const naoChegou = contaNaoChegou(est, pendentes);
    if (naoChegou > 0) {
      return saida({ classe: 'atv-alerta', nome: naoChegou === 1 ? '1 mensagem não chegou' : naoChegou + ' mensagens não chegaram',
                     acao: 'Veja os balões na conversa.', situacao: 'nao_chegou' });
    }

    if (emVoo.some(p => p.estado === 'enviando')) return saida({ classe: 'atv-cinza', nome: 'Enviando', situacao: 'enviando' });

    const enviadas = emVoo.filter(p => p.estado === 'enviada' && !ehComando(p));
    if (enviadas.length) {
      const filas = enviadas.filter(p => naFilaDoAgente(est, p));
      if (filas.length) return saida({ classe: 'atv-cinza', nome: 'Na fila', acao: quem + ' lê quando terminar o que está fazendo.', situacao: 'na_fila' });
      const maisAntiga = Math.min(...enviadas.map(p => (num(p.criadoEm) ? p.criadoEm : agora)));
      if (agora - maisAntiga > SEM_COMECAR_MS) {
        return saida({ classe: 'atv-alerta', nome: quem + ' ainda não começou a responder',
                       acao: 'A mensagem chegou, mas nada começou. Reiniciar costuma resolver.', reiniciar: true, situacao: 'nao_respondeu' });
      }
      return saida({ classe: 'atv-cinza', nome: 'Recebida, ' + quem + ' vai começar', situacao: 'recebida' });
    }

    // Ocioso sem mensagem em voo: só o que o servidor mediu como "ainda não confirmado" merece faixa.
    if (sit === 'nao_confirmada') return saida({ classe: 'atv-cinza', nome: vida.titulo, acao: vida.detalhe || '', situacao: sit });
    return escondida;
  }

  /**
   * O botão "Reiniciar o agente" dentro da faixa (el): clique abre uma confirmação curta na própria faixa, o "Sim"
   * chama `reinicia()` (o fluxo POST /reiniciar de sempre) e o botão fica desabilitado enquanto corre. O resultado
   * aparece num texto role=status; o acompanhamento da volta continua com a faixa de reinício que já existe.
   * `doc` é o document (injetável nos testes). Devolve { atualiza(decisao) }.
   */
  function montaReiniciar(el, { nome, reinicia, doc }) {
    const d = doc || (typeof document !== 'undefined' ? document : null);
    const quem = nome || 'o agente';
    const cria = (tag, classe, texto) => { const x = d.createElement(tag); x.className = classe; if (texto) x.textContent = texto; return x; };
    const botao = (classe, texto) => { const b = cria('button', classe, texto); b.type = 'button'; return b; };

    const caixa = cria('span', 'atv-reiniciar-caixa');
    const abre = botao('atv-reiniciar', 'Reiniciar o agente');
    abre.title = 'Reinicia a sessão de ' + quem + '. A conversa continua de onde estava.';
    const confirma = cria('span', 'atv-confirma');
    const pergunta = cria('span', 'atv-confirma-txt', 'Reiniciar agora? A conversa continua de onde estava.');
    const sim = botao('atv-reiniciar atv-sim', 'Sim, reiniciar');
    const nao = botao('atv-reiniciar atv-nao', 'Cancelar');
    const resultado = cria('span', 'atv-resultado');
    resultado.setAttribute('role', 'status');
    confirma.append(pergunta, sim, nao);
    caixa.append(abre, confirma, resultado);
    caixa.hidden = true; confirma.hidden = true; resultado.hidden = true;
    el.appendChild(caixa);

    let correndo = false;
    const mostraConfirma = (v) => { confirma.hidden = !v; abre.hidden = v; };
    abre.addEventListener('click', ev => { ev.stopPropagation(); if (correndo) return; resultado.hidden = true; mostraConfirma(true); nao.focus(); });
    nao.addEventListener('click', ev => { ev.stopPropagation(); mostraConfirma(false); abre.focus(); });
    sim.addEventListener('click', async ev => {
      ev.stopPropagation();
      if (correndo) return;
      correndo = true; sim.disabled = true; nao.disabled = true;
      sim.textContent = 'Reiniciando…';
      let texto;
      try {
        await reinicia();
        texto = 'Pedi o reinício de ' + quem + '. Acompanhe o aviso no topo da conversa.';
      } catch (e) {
        texto = 'Não consegui pedir o reinício de ' + quem + ': ' + ((e && e.message) || 'sem detalhe') + '.';
      }
      correndo = false; sim.disabled = false; nao.disabled = false;
      sim.textContent = 'Sim, reiniciar';
      mostraConfirma(false);
      resultado.textContent = texto; resultado.hidden = false;
      abre.focus();
    });

    return {
      atualiza(decisao) {
        const quer = !!(decisao && decisao.mostra && decisao.reiniciar);
        caixa.hidden = !quer && !correndo;
        if (!quer && !correndo) { mostraConfirma(false); resultado.hidden = true; }
      },
    };
  }

  return { decideFaixa, montaReiniciar, SEM_PULSO_MS, SEM_COMECAR_MS };
});

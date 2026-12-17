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

  // "Não chegou" só para falha comprovada: o runner disse que o pedido ficou retido sem ser escrito (chegou: 'nao') ou o envio foi
  // recusado (o balão `falhou` sem `semConfirmacao`). Retido `incerto`, retido sem detalhe (número) e envio com resposta incerta (/send com entrega_incerta) são
  // "sem confirmação de entrega": o pedido pode ter chegado, e dizer o contrário levaria a repeti-lo.
  function contaEntrega(est, pendentes) {
    const ret = est && est.retidos;
    const lista = Array.isArray(ret) ? ret : null;
    const ids = new Set((lista || []).map(x => x && (x.msg || x.id)).filter(Boolean));
    let naoChegou = lista ? lista.filter(x => x && x.chegou === 'nao').length : 0;
    let semConfirmacao = lista ? lista.filter(x => !(x && x.chegou === 'nao')).length : (num(ret) && ret > 0 ? Math.floor(ret) : 0);
    const vistos = new Set();
    for (const p of pendentes || []) {
      if (!p || (p.msgId && ids.has(p.msgId))) continue;
      // Falha com resposta perdida (`semConfirmacao`): o pedido pode ter chegado, então não é "não chegou".
      if (p.estado === 'falhou') { if (p.semConfirmacao) semConfirmacao++; else naoChegou++; }
      else if (p.estado === 'enviada' && p.incerta && !(p.msgId && vistos.has(p.msgId))) { semConfirmacao++; if (p.msgId) vistos.add(p.msgId); }
    }
    return { naoChegou, semConfirmacao };
  }

  // O servidor manda os segundos que faltavam na hora da foto; a tela desconta o tempo que passou desde então.
  function contagem(vida, fotoEm, agora) {
    if (!num(vida.proxima_em)) return '';
    const resta = Math.max(0, Math.ceil(vida.proxima_em - (num(fotoEm) ? (agora - fotoEm) / 1000 : 0)));
    return ' em ' + resta + ' s';
  }

  // Comando cru (/context, /compact...) não vira turno: quem diz é o servidor (`comandoCru`, de entregue_como === 'cru'); um texto que
  // só começa por "/" mas foi entregue como envelope é mensagem. Sem id de mensagem também não há turno a acompanhar.
  const ehComando = p => p.comandoCru === true || !p.msgId;

  function naFilaDoAgente(est, p) {
    if (p.fila) return true;
    return !!(p.msgId && est && Array.isArray(est.na_fila) && est.na_fila.some(x => x && x.msg === p.msgId));
  }

  // Os 60 s contam a partir do aceite da tentativa corrente, não da primeira vez que o balão foi criado.
  const inicioDe = (p, agora) => (num(p.aceitoEm) ? p.aceitoEm : (num(p.criadoEm) ? p.criadoEm : agora));

  const plural = (n, um, varios) => (n === 1 ? '1 ' + um : n + ' ' + varios);

  /**
   * est: foto deste agente (atividade, com est.vida quando o servidor é novo); streamAberto: o EventSource está aberto;
   * jaConectou: houve conexão antes (a foto pode ter sido invalidada na queda); fotoEm: quando chegou a última foto;
   * ultimoPulsoEm: o último pulso, ou null quando o servidor não anunciou pulso (aí o relógio não arma); pendentes: os envios
   * acompanhados (balões do navegador e os já entregues que ainda esperam prova de início, resposta ou falha); agora: ms; nome.
   * Devolve { mostra, padrao, classe, nome, acao, anuncio, reiniciar, situacao }. `padrao` = a faixa de trabalho de sempre
   * (conversa.js atvFrase) cuida do texto; classe: '' | atv-cinza | atv-alerta | atv-erro; `anuncio` é o texto sem a contagem,
   * para a região de leitor de tela.
   */
  function decideFaixa({ est, streamAberto, jaConectou, fotoEm, ultimoPulsoEm, pendentes, agora, nome }) {
    const quem = nome || 'O agente';
    const saida = (extra) => {
      const r = Object.assign({ mostra: true, padrao: false, classe: '', nome: '', acao: '', anuncio: null, reiniciar: false, situacao: null }, extra);
      if (r.anuncio === null) r.anuncio = r.padrao ? '' : r.nome;
      return r;
    };
    const escondida = saida({ mostra: false });

    // Conexão primeiro: com o stream fechado ou sem pulso a foto está velha, e "pronto" seria chute.
    const ultimoSinal = Math.max(num(fotoEm) ? fotoEm : 0, num(ultimoPulsoEm) ? ultimoPulsoEm : 0);
    const semPulso = num(ultimoPulsoEm) && agora - ultimoSinal > SEM_PULSO_MS;
    if ((!streamAberto && (jaConectou || est || num(fotoEm))) || (streamAberto && semPulso)) {
      return saida({ classe: 'atv-cinza', nome: 'Sem conexão com o painel, reconectando', situacao: 'sem_conexao' });
    }
    const emVoo = (pendentes || []).filter(p => p && (p.estado === 'enviando' || p.estado === 'enviada') && !p.copia && !p.resolvido);
    // Depois de enviar sempre há estado: sem foto ainda, a faixa diz que está conferindo, nunca some. A falha local aparece mesmo sem foto.
    if (!est) {
      const falhou = (pendentes || []).filter(p => p && p.estado === 'falhou');
      const falhas = falhou.filter(p => !p.semConfirmacao).length;
      const incertas = falhou.length - falhas;
      if (falhas > 0) return saida({ classe: 'atv-alerta', nome: plural(falhas, 'mensagem não chegou', 'mensagens não chegaram'), acao: 'Veja os balões na conversa.', situacao: 'nao_chegou' });
      if (incertas > 0) return saida({ classe: 'atv-alerta', nome: plural(incertas, 'mensagem sem confirmação de entrega', 'mensagens sem confirmação de entrega'), acao: 'Ela pode ter chegado. Olhe a conversa antes de enviar de novo.', situacao: 'sem_confirmacao' });
      return emVoo.length ? saida({ classe: 'atv-cinza', nome: 'Conferindo ' + quem, situacao: 'conferindo' }) : escondida;
    }

    const vida = est.vida && typeof est.vida === 'object' ? est.vida : null;
    const sit = vida ? vida.situacao : null;
    if (sit === 'reiniciando') return saida({ classe: 'atv-alerta', nome: vida.titulo + contagem(vida, fotoEm, agora), anuncio: vida.titulo, acao: vida.detalhe || '', reiniciar: !!vida.pode_reiniciar, situacao: sit });
    if (sit === 'parada' || sit === 'sem_contato') return saida({ classe: 'atv-erro', nome: vida.titulo, acao: vida.detalhe || '', reiniciar: !!vida.pode_reiniciar, situacao: sit });
    // O que o runner diz AGORA sobre o pedido novo (na fila, ou parado atrás de um rascunho) vale mais que a falha do turno anterior.
    const enviadas = emVoo.filter(p => p.estado === 'enviada' && !ehComando(p));
    const suspensa = est.digitacao_suspensa === true;
    const pedidoVivo = enviadas.some(p => naFilaDoAgente(est, p)) || (suspensa && enviadas.length > 0);
    if (sit === 'nao_respondeu' && !pedidoVivo) return saida({ classe: 'atv-alerta', nome: vida.titulo, acao: vida.detalhe || '', reiniciar: false, situacao: sit });
    if (sit === 'ligando') return saida({ classe: 'atv-cinza', nome: vida.titulo, acao: vida.detalhe || '', situacao: sit });

    // Um pedido enviado que está na fila ou com a digitação parada ainda não começou, mesmo com o agente trabalhando no pedido anterior.
    const trabalhando = sit === 'trabalhando' || (!vida && est.estado !== 'ocioso' && !est.alerta);
    if (trabalhando) {
      const filas = enviadas.filter(p => naFilaDoAgente(est, p));
      if (filas.length) {
        return suspensa
          ? saida({ classe: 'atv-alerta', nome: 'Na fila, parada até destravar', acao: 'A digitação automática está parada. Use o botão Destravar da conversa.', situacao: 'parada_ate_destravar' })
          : saida({ classe: 'atv-cinza', nome: 'Na fila', acao: quem + ' lê quando terminar o que está fazendo.', situacao: 'na_fila' });
      }
    }
    if (sit === 'trabalhando' || sit === 'esperando_voce') return saida({ padrao: true, situacao: sit });

    // Sem vida (servidor antigo): só o estado de sempre. Qualquer coisa fora de "ocioso" é da faixa de trabalho.
    const ociosa = vida ? (sit === 'ociosa' || sit === 'nao_confirmada' || sit === 'nao_respondeu') : est.estado === 'ocioso';
    if (!ociosa) return saida({ padrao: true, situacao: null });

    const { naoChegou, semConfirmacao } = contaEntrega(est, pendentes);
    if (naoChegou > 0) {
      return saida({ classe: 'atv-alerta', nome: plural(naoChegou, 'mensagem não chegou', 'mensagens não chegaram'),
                     acao: 'Veja os balões na conversa.' + (semConfirmacao > 0 ? ' Mais ' + plural(semConfirmacao, 'mensagem sem confirmação de entrega.', 'mensagens sem confirmação de entrega.') : ''), situacao: 'nao_chegou' });
    }
    if (semConfirmacao > 0) {
      return saida({ classe: 'atv-alerta', nome: plural(semConfirmacao, 'mensagem sem confirmação de entrega', 'mensagens sem confirmação de entrega'),
                     acao: 'Ela pode ter chegado. Olhe a conversa antes de enviar de novo.', situacao: 'sem_confirmacao' });
    }

    if (emVoo.some(p => p.estado === 'enviando')) return saida({ classe: 'atv-cinza', nome: 'Enviando', situacao: 'enviando' });

    // Passaram 10 min sem prova de início nem de resposta: não some, e não oferece reinício. Fica até chegar evidência ou a pessoa dispensar.
    // A fila e a digitação parada confirmadas pelo runner vêm antes do aviso de tempo, que só vale para o pedido sem essa evidência.
    const ativas = enviadas.filter(p => !p.semInicio);
    if (enviadas.length) {
      if (suspensa) return saida({ classe: 'atv-alerta', nome: 'Parada até destravar', acao: 'A digitação automática está parada. Use o botão Destravar da conversa.', situacao: 'parada_ate_destravar' });
      const filas = enviadas.filter(p => naFilaDoAgente(est, p));
      if (filas.length) return saida({ classe: 'atv-cinza', nome: 'Na fila', acao: quem + ' lê quando terminar o que está fazendo.', situacao: 'na_fila' });
      if (!ativas.length) {
        return saida({ classe: 'atv-alerta', nome: 'Sem confirmação de que ' + quem + ' começou', acao: 'A mensagem chegou há mais de 10 minutos e não há sinal de que o agente a leu. Olhe a conversa.', situacao: 'sem_inicio' });
      }
      const maisAntiga = Math.min(...ativas.map(p => inicioDe(p, agora)));
      if (agora - maisAntiga > SEM_COMECAR_MS) {
        // Sem a fila e a digitação parada à vista (o colaborador não as recebe) o pedido pode estar guardado atrás de um rascunho do dono:
        // reiniciar o descartaria. Só quem enxerga os dois pode concluir que "nada começou".
        if (!(Array.isArray(est.na_fila) && !est.na_fila_parcial && typeof est.digitacao_suspensa === 'boolean')) {
          return saida({ classe: 'atv-cinza', nome: 'Aguardando confirmação de que ' + quem + ' começou', acao: 'A mensagem chegou, mas ainda não há sinal de que o agente a leu.', situacao: 'aguardando_confirmacao' });
        }
        return saida({ classe: 'atv-alerta', nome: quem + ' ainda não começou a responder',
                       acao: 'A mensagem chegou, mas nada começou. Reiniciar costuma resolver.', reiniciar: true, situacao: 'nao_respondeu', condicao: 'sem_inicio' });
      }
      if (sit === 'nao_confirmada') return saida({ classe: 'atv-cinza', nome: vida.titulo, acao: vida.detalhe || '', situacao: sit });
      return saida({ classe: 'atv-cinza', nome: 'Recebida, ' + quem + ' vai começar', situacao: 'recebida' });
    }

    // Ocioso sem mensagem em voo: só o que o servidor mediu como "ainda não confirmado" merece faixa. No Codex de sessão nova
    // (causa nao_medido_codex) esse é o estado normal até o primeiro turno: só se fala dele com mensagem em voo.
    if (sit === 'nao_confirmada' && vida.causa !== 'nao_medido_codex') return saida({ classe: 'atv-cinza', nome: vida.titulo, acao: vida.detalhe || '', situacao: sit });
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
    abre.title = 'Reinicia a sessão de ' + quem + '. Ele tenta retomar a conversa.';
    const confirma = cria('span', 'atv-confirma');
    const pergunta = cria('span', 'atv-confirma-txt', 'Reiniciar agora? O agente tenta retomar a conversa.');
    const sim = botao('atv-reiniciar atv-sim', 'Sim, reiniciar');
    const nao = botao('atv-reiniciar atv-nao', 'Cancelar');
    const resultado = cria('span', 'atv-resultado');
    resultado.setAttribute('role', 'status');
    confirma.append(pergunta, sim, nao);
    caixa.append(abre, confirma, resultado);
    caixa.hidden = true; confirma.hidden = true; resultado.hidden = true;
    el.appendChild(caixa);

    let correndo = false, condicao = null;   // `condicao`: o estado que justificou o botão; o Web a confere antes de parar o agente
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
        const r = await reinicia(condicao);
        // A mesma mensagem da faixa de reinício: "enviado" só com o 202 válido; incerto e em andamento dizem o que o servidor disse.
        texto = r && r.incerto ? r.mensagem : 'Pedido de reinício enviado. A faixa abaixo mostra o estado do agente assim que ele responder.';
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
        condicao = quer && decisao.condicao ? decisao.condicao : null;
        caixa.hidden = !quer && !correndo;
        if (!quer && !correndo) { mostraConfirma(false); resultado.hidden = true; }
      },
    };
  }

  return { decideFaixa, montaReiniciar, SEM_PULSO_MS, SEM_COMECAR_MS };
});

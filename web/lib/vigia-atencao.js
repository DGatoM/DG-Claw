'use strict';
// Vigia de atenção: olha o estado de cada agente a cada 5 s e manda aviso ao aparelho nas TRANSIÇÕES:
//   * entrou em "precisa de você"  -> "<Nome> precisa de você" (corpo = o resumo seguro do estado)
//   * trabalhava e ficou ocioso, com resposta nova do agente -> "<Nome> terminou" (corpo genérico, nunca o texto da resposta)
//
// Regras que mantêm o aviso útil em vez de chato:
//   * a primeira leitura de cada agente só grava o estado: reiniciar o Web nunca dispara nada;
//   * sem sinal do runner não é transição: vale o último estado que eu soube de fato;
//   * não avisa de uma conversa que a pessoa está olhando agora (o chat manda "vendo" a cada 20 s; < 45 s = olhando);
//   * no máximo 1 aviso por agente e por tipo a cada 60 s;
//   * respeita as preferências (precisa_de_voce / terminou).
//
// Fila travada (o agente parou de receber mensagens): entrar já avisa por "precisa de você". "Voltou a receber
// mensagens" sai UMA vez, só com um turno terminado depois do início da trava (ultimaRespostaEm): processo de pé, card
// ocioso ou fila vazia não provam nada. Runner antigo não manda o campo, então não se anuncia a volta. Com pedido retido
// sem confirmação, o aviso diz quantos conferir em vez de prometer a entrega.
// O Admin não tem watchdog, então é este vigia que o
// reinicia (só o Admin; os outros agentes o watchdog reinicia).
// Não há botão de aprovar ou negar no aviso: aprovar uma permissão exige abrir a conversa já autenticada.
// O relógio e o intervalo são injetados para os testes andarem no tempo sem esperar.


const INTERVALO_MS = 5000;
const VISTO_RECENTE_MS = 45000;
const ANTI_SPAM_MS = 60000;
const FOLGA_RESPOSTA_MS = 2000;
const ESPERA_THREAD_MS = 3000;
const TRAVADA_ADMIN_MS = 3 * 60000;
const MAX_REINICIOS_ADMIN = 3;
const RECAIDA_MS = 5 * 60000;
const JANELA_REINICIOS_MS = 60 * 60000;

// O corpo do "terminou" é sempre genérico (revisão adversarial do PR #58): a tela bloqueada do celular
// não pede login, e o mascarador só reconhece formatos conhecidos de chave, não uma senha ou um dado
// pessoal escrito em texto comum. O conteúdo fica na conversa, atrás da senha do painel.
const CORPO_TERMINOU = 'Respondeu na conversa';

function corpoDaVolta(retidas) {
  if (!retidas) return 'As mensagens que esperavam são entregues na ordem.';
  return retidas === 1
    ? '1 mensagem ficou retida: confira na conversa se foi atendida antes de reenviar.'
    : `${retidas} mensagens ficaram retidas: confira na conversa se foram atendidas antes de reenviar.`;
}

function criarVigiaAtencao({ registro, estados, lerThread, push, prefs, relogio, log, intervaloMs, reiniciar }) {
  const agora = relogio || Date.now;
  const porAgente = new Map(); // slug -> { conhecido, trabalhouDesde, envio: { tipo: ms } }
  const vistos = new Map(); // slug -> ms do último "vendo"
  let timer = null;
  let emCurso = false;

  /** Chamado pelo POST /agents/<slug>/vendo. */
  function vendo(slug) { vistos.set(slug, agora()); }
  const olhando = (slug) => vistos.has(slug) && agora() - vistos.get(slug) < VISTO_RECENTE_MS;

  async function respostaNova(agente, desdeMs) {
    let espera;
    const limite = new Promise((resolve) => { espera = setTimeout(() => resolve(null), ESPERA_THREAD_MS); });
    try {
      const t = await Promise.race([Promise.resolve().then(() => lerThread(agente)), limite]);
      if (!t || !Array.isArray(t.msgs)) {
        log('aviso', `Aviso "terminou" de ${agente.nome}: a conversa não respondeu em ${ESPERA_THREAD_MS / 1000} s, então não sei se há resposta nova e não avisei.`);
        return null;
      }
      for (let i = t.msgs.length - 1; i >= 0; i -= 1) {
        const m = t.msgs[i];
        if (m.origin === 'agente' && !m.sistema && Number.isFinite(m.ep) && m.ep * 1000 >= desdeMs - FOLGA_RESPOSTA_MS) return m;
      }
      return null;
    } catch (e) {
      log('aviso', `Aviso "terminou" de ${agente.nome}: não consegui ler a conversa (${e.message}), então não avisei.`);
      return null;
    } finally { clearTimeout(espera); }
  }

  function cuidaDoAdmin(agente, base, mem) {
    const t = base.filaTravada;
    if (!reiniciar || agente.tipo !== 'admin' || !t || !t.podeReiniciar || agora() - t.desde <= TRAVADA_ADMIN_MS) return;
    if (['permissao', 'pergunta', 'login'].includes(base.motivo) || mem.reiniciadoPor === t.desde) return;
    if (mem.recusadoEm && agora() - mem.recusadoEm < ANTI_SPAM_MS) return;
    if (mem.reinicios.length && agora() - mem.reinicios[mem.reinicios.length - 1] < ANTI_SPAM_MS) return;
    mem.reinicios = mem.reinicios.filter((ms) => agora() - ms < JANELA_REINICIOS_MS);
    if (mem.reinicios.length >= MAX_REINICIOS_ADMIN) {
      if (!mem.tetoLogado) log('erro', `Fila travada de ${agente.nome}: já reiniciei ${MAX_REINICIOS_ADMIN} vezes na última hora e não vou insistir. Confira o serviço do runner do Admin (dgclaw status).`);
      mem.tetoLogado = true;
      return;
    }
    mem.tetoLogado = false;
    mem.reiniciadoPor = t.desde;
    mem.reinicios.push(agora());
    // Travou logo depois de um reinício na mesma conversa: reiniciar de novo não resolve.
    const em = base.reiniciadoEm;
    const recaiu = !!em && em <= t.desde && t.desde <= em + RECAIDA_MS;
    log('aviso', `Fila travada de ${agente.nome}: ele parou de receber mensagens há mais de 3 min, então pedi o reinício${recaiu ? ' em modo de segurança (conversa nova)' : ''} (${mem.reinicios.length}/${MAX_REINICIOS_ADMIN} na última hora).`);
    // Sem esperar: o pedido pode levar 30 s e os outros agentes seguem sendo vigiados. O motivo da recusa o reiniciar() já registra.
    // 503: o pedido nem saiu. 409: o runner conferiu e não parou nada. Nos dois a mesma trava pode ser tentada de novo, com um
    // minuto de intervalo; o 409 não conta no teto, porque nada foi reiniciado.
    Promise.resolve().then(() => reiniciar(agente, base.filaTravada.desde, recaiu))
      .then((r) => { if (!r || (r.status !== 503 && r.status !== 409)) return;
        mem.reiniciadoPor = null;
        if (r.status === 409) { mem.reinicios.pop(); mem.recusadoEm = agora(); }
      })
      .catch((e) => log('erro', `Fila travada de ${agente.nome}: o pedido de reinício falhou (${e.message}).`));
  }

  async function enviar(agente, tipo, aviso, chave = tipo) {
    const mem = porAgente.get(agente.slug);
    if (!prefs.alguemQuer(tipo)) return;
    if (olhando(agente.slug)) return;
    const ultimo = mem.envio[chave];
    if (ultimo !== undefined && agora() - ultimo < ANTI_SPAM_MS) return;
    mem.envio[chave] = agora();
    try {
      const r = await push.enviar(aviso);
      if (!r.inscricoes) log('info', `Aviso "${tipo}" de ${agente.nome}: nenhum aparelho com avisos ativados. Ative em "Ativar avisos neste aparelho", no menu.`);
      else if (r.falhas && r.falhas.length) log('aviso', `Aviso "${tipo}" de ${agente.nome}: ${r.falhas.length} falha(s) ao entregar: ${r.falhas[0].motivo || 'sem motivo'}.`);
    } catch (e) {
      log('erro', `Aviso "${tipo}" de ${agente.nome} não saiu (${e.message}). Confira a tela de avisos do aparelho e o arquivo push/vapid.json na pasta de dados.`);
    }
  }

  async function olha(agente, base) {
    let mem = porAgente.get(agente.slug);
    if (!mem) { mem = { conhecido: null, trabalhouDesde: null, envio: {}, travado: false, reinicios: [], reiniciadoPor: null }; porAgente.set(agente.slug, mem); }
    cuidaDoAdmin(agente, base, mem);
    if (base.estado === 'sem_sinal') return;
    // Respondeu entre a trava já avisada e esta, ou esta é de outra conversa (que começa sem resposta): é outra trava,
    // com aviso próprio, e a volta de antes já passou.
    const outraConversa = !!base.conversa && !!mem.travaConversa && base.conversa !== mem.travaConversa;
    const outraTrava = mem.travado && base.motivo === 'fila_travada' && base.filaTravada.desde > mem.travaDesde
      && (outraConversa || (base.ultimaRespostaEm > mem.travaDesde && base.filaTravada.desde > base.ultimaRespostaEm));
    const jaTravado = mem.travado && !outraTrava;
    if (base.filaTravada) mem.aReenviar = base.filaTravada.aReenviar || 0;
    if (base.motivo === 'fila_travada') { mem.travado = true; mem.travaDesde = base.filaTravada.desde; mem.travaConversa = base.conversa; }
    else if (mem.travado && base.estado !== 'precisa_de_voce') {
      // subindo de novo ou com a fila ainda travada não é volta: guardo o que sabia e espero
      if (base.iniciando || base.filaTravada) return;
      // Sem o campo não há como provar: esqueço a trava sem anunciar, para a próxima ser avisada.
      if (base.ultimaRespostaEm === undefined) mem.travado = false;
      else if (!base.ultimoErro && base.ultimaRespostaEm > mem.travaDesde && (base.estado === 'ocioso' || base.estado === 'trabalhando')) {
        mem.travado = false;
        mem.conhecido = base.estado;
        mem.trabalhouDesde = base.estado === 'trabalhando' ? agora() : null;
        await enviar(agente, 'precisa_de_voce', {
          titulo: `${agente.nome} voltou a receber mensagens`,
          corpo: corpoDaVolta(base.retidosIncertos ?? mem.aReenviar),
          tag: `atencao-${agente.slug}`,
          url: `/a/${agente.slug}`,
        }, 'voltou');
        return;
      }
    }
    // Uma permissão ou pergunta que chega durante a trava é outra pendência, com aviso próprio.
    const outraPendencia = mem.conhecido === 'precisa_de_voce' && mem.motivo === 'fila_travada' && base.motivo !== 'fila_travada';
    const anterior = outraPendencia || outraTrava ? 'ocioso' : mem.conhecido;
    mem.conhecido = base.estado;
    mem.motivo = base.motivo;
    // Primeira leitura: só grava (e já marca o início do trabalho, se for o caso). A fila travada é avisada mesmo assim:
    // o painel pode ter reiniciado no meio dela, e o Admin não tem outro vigia.
    if (anterior === null && base.motivo !== 'fila_travada') {
      if (base.estado !== 'ocioso') mem.trabalhouDesde = agora();
      return;
    }
    if (base.estado === 'trabalhando' || base.estado === 'precisa_de_voce') {
      if (mem.trabalhouDesde === null) mem.trabalhouDesde = agora();
    }
    // Travou de novo sem ter provado a volta: é o mesmo incidente, já avisado.
    if (base.estado === 'precisa_de_voce' && anterior !== 'precisa_de_voce' && !(jaTravado && base.motivo === 'fila_travada')) {
      await enviar(agente, 'precisa_de_voce', {
        titulo: `${agente.nome} precisa de você`,
        corpo: base.resumo || 'Abra a conversa para ver o que ele pede.',
        tag: `atencao-${agente.slug}`,
        url: `/a/${agente.slug}`,
        exigir_interacao: true,
      }, base.motivo === 'fila_travada' ? 'travou' : 'precisa_de_voce');
    } else if (base.estado === 'ocioso' && mem.trabalhouDesde !== null) {
      const desde = mem.trabalhouDesde;
      mem.trabalhouDesde = null;
      const resposta = await respostaNova(agente, desde);
      if (!resposta) return;
      await enviar(agente, 'terminou', {
        titulo: `${agente.nome} terminou`,
        corpo: CORPO_TERMINOU,
        tag: `fim-${agente.slug}`,
        url: `/a/${agente.slug}`,
      });
    }
  }

  async function tick() {
    if (emCurso) return;
    emCurso = true;
    try {
      const est = registro.estado();
      if (!est.ok) return;
      const bases = await Promise.all(est.agentes.map(async (a) => [a, await estados.doRunner(a)]));
      for (const [a, base] of bases) {
        try { await olha(a, base); } catch (e) {
          log('erro', `Vigia de atenção: falha inesperada ao olhar ${a.nome} (${e.message}). Os outros agentes seguem sendo vigiados.`);
        }
      }
    } finally { emCurso = false; }
  }

  function iniciar() {
    if (timer) return;
    timer = setInterval(() => { tick().catch((e) => log('erro', `Vigia de atenção: ${e.message}`)); }, intervaloMs || INTERVALO_MS);
    timer.unref();
  }
  function parar() { if (timer) { clearInterval(timer); timer = null; } }

  return { tick, iniciar, parar, vendo };
}

module.exports = { criarVigiaAtencao, CORPO_TERMINOU, INTERVALO_MS, VISTO_RECENTE_MS, ANTI_SPAM_MS };

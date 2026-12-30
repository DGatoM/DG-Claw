'use strict';
// Avisa o dono quando um card para num pedido de permissão que só ele decide. Se a origem prova que um colaborador ativo
// decide, não há aviso, e a prova é refeita a cada volta enquanto o pedido estiver aberto. A primeira leitura de cada agente só
// grava: reiniciar o Web não dispara nada. Sem resposta do runner não é transição. No máximo 1 aviso por agente a cada 60 s; o
// que cair no intervalo sai depois, se ainda estiver aberto.

const INTERVALO_MS = 10000;
const ANTI_SPAM_MS = 60000;

function criarVigiaPermissaoCard({ registro, permissaoCard, colaboradorAtivo, push, prefs, relogio, log, intervaloMs }) {
  const agora = relogio || Date.now;
  const porAgente = new Map(); // slug -> { vistos:Map(pedido -> colaborador que decide, ou null), pendentes:Set, ultimo }
  let timer = null;
  let emCurso = false;

  async function olha(agente) {
    const r = await permissaoCard.esperando(agente);
    if (!r.ok) return;
    const abertos = new Map(r.cards.map((c) => [`${c.id}|${(c.pendentePermissao && c.pendentePermissao.pedido) || '-'}`, c]));
    let mem = porAgente.get(agente.slug);
    const primeira = !mem;
    if (primeira) { mem = { vistos: new Map(), pendentes: new Set(), ultimo: null }; }
    for (const conjunto of [mem.vistos, mem.pendentes]) for (const k of conjunto.keys()) if (!abertos.has(k)) conjunto.delete(k);
    const paraDono = (k) => { mem.vistos.delete(k); mem.pendentes.add(k); };
    // Os novos e os que estavam com um colaborador: o que já é do dono não se reavalia.
    const conferir = [...abertos.keys()].filter((k) => !mem.pendentes.has(k) && (!mem.vistos.has(k) || mem.vistos.get(k)));
    const principal = conferir.length ? await permissaoCard.principalDe(agente) : null;
    for (const k of conferir) {
      const antes = mem.vistos.get(k);
      if (antes && !colaboradorAtivo(antes, agente.slug)) { paraDono(k); continue; }
      // Runner sem resposta não é transição: fica como está e volta a ser conferido na próxima rodada.
      if (principal && principal.indisponivel) continue;
      const autor = permissaoCard.autorDoCard(agente, principal, abertos.get(k));
      if (autor && colaboradorAtivo(autor, agente.slug)) mem.vistos.set(k, autor);
      else if (primeira) mem.vistos.set(k, null);
      else paraDono(k);
    }
    // Sem conseguir classificar, a primeira leitura não conta.
    if (primeira && principal && principal.indisponivel) return;
    porAgente.set(agente.slug, mem);
    if (!mem.pendentes.size) return;
    const chave = mem.pendentes.values().next().value;
    const quer = prefs.alguemQuer('precisa_de_voce');
    if (quer && mem.ultimo !== null && agora() - mem.ultimo < ANTI_SPAM_MS) return;
    if (quer) {
      mem.ultimo = agora();
      // Se o envio falhar, o pedido continua pendente e sai na próxima janela.
      const envio = await push.enviar({
        titulo: `${agente.nome} precisa de você`,
        corpo: 'Uma sessão está esperando uma permissão.',
        tag: `card-${agente.slug}`,
        // Sem painel (o Admin, na instalação padrão) o endereço /p/ responde 404.
        url: agente.porta_painel ? `/p/${agente.slug}/#aba=sessoes` : '/',
        exigir_interacao: true,
      });
      // Falha (inclusive ao ler as inscrições) sem nenhuma entrega: fica pendente. Lista vazia lida com sucesso encerra.
      if (envio && envio.ok === 0 && envio.falhas && envio.falhas.length) return;
    }
    mem.pendentes.delete(chave);
    mem.vistos.set(chave, null);
  }

  async function tick() {
    if (emCurso) return;
    emCurso = true;
    try {
      const est = registro.estado();
      if (!est.ok) return;
      for (const agente of est.agentes) {
        try { await olha(agente); } catch (e) {
          log('erro', `Aviso de permissão de card de ${agente.nome}: não saiu (${e.message}). Confira os avisos do aparelho; os outros agentes seguem sendo vigiados.`);
        }
      }
    } finally { emCurso = false; }
  }

  function iniciar() {
    if (timer) return;
    timer = setInterval(() => { tick().catch((e) => log('erro', `Vigia de permissão de card: ${e.message}`)); }, intervaloMs || INTERVALO_MS);
    timer.unref();
  }
  function parar() { if (timer) { clearInterval(timer); timer = null; } }

  return { tick, iniciar, parar };
}

module.exports = { criarVigiaPermissaoCard };

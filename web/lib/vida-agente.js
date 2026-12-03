'use strict';
// Situação de vida do agente, em português, para a faixa da conversa e para o selo do menu.
//
// Entra a foto do runner (conversa.estado(): { ok, estado } ou { ok:false, erro }) e sai uma situação
// com título, detalhe, se vale oferecer "Reiniciar o agente" e a causa. Todo texto sai de lista FECHADA:
// o texto cru do runner (erro, statusReason, mensagem do terminal ou da API) nunca chega à tela.
// "Não medido" nunca vira "ocioso": sem foto, com status desconhecido ou ocioso sem nenhum hook, a
// situação é sem_contato ou nao_confirmada.
//
// Contrato de `estado.vida` (runner novo; ausente em runner antigo):
//   null | { situacao: 'esperando'|'reiniciando'|'desistiu'|'congelado', causa: 'caiu'|'congelado'|'nao_abriu',
//            codigo, sinal, tentativas, maximo, proximaEm, em }
// `proximaEm` e `em` aceitam milissegundos, segundos ou texto ISO.

const SITUACOES = ['ligando', 'ociosa', 'trabalhando', 'esperando_voce', 'parada', 'reiniciando', 'sem_contato', 'nao_respondeu', 'nao_confirmada'];

// Código do StopFailure (vem em statusReason "hook:StopFailure <codigo>") -> texto fechado.
const ERROS_DA_API = {
  rate_limit: { causa: 'limite', detalhe: 'Chegou ao limite de uso da assinatura. Quando o limite renovar, é só mandar de novo.' },
  billing_error: { causa: 'cobranca', detalhe: 'O provedor recusou por um problema de cobrança na conta.' },
  server_error: { causa: 'sobrecarga', detalhe: 'O provedor está sobrecarregado ou com erro. Tente de novo em instantes.' },
  overloaded_error: { causa: 'sobrecarga', detalhe: 'O provedor está sobrecarregado. Tente de novo em instantes.' },
  invalid_request: { causa: 'pedido_recusado', detalhe: 'O provedor recusou o pedido.' },
  max_output_tokens: { causa: 'resposta_longa', detalhe: 'A resposta passou do tamanho máximo que o provedor aceita.' },
};
const ERRO_DA_API_OUTRO = { causa: 'erro_api', detalhe: 'O provedor devolveu um erro.' };
const RX_STOPFAILURE = /^hook:StopFailure(?: com pergunta aberta)? ([a-z_]{1,40})\s*$/;

const COMANDO_ADMIN = 'systemctl restart dgclaw-admin';

function paraMs(v) {
  if (typeof v === 'number' && isFinite(v)) return v < 1e11 ? v * 1000 : v;
  if (typeof v === 'string') { const t = Date.parse(v); return isFinite(t) ? t : null; }
  return null;
}

function situacao(sit, titulo, detalhe, extra) {
  return Object.assign({ situacao: sit, titulo, detalhe: detalhe || null, pode_reiniciar: false, proxima_em: null, causa: null }, extra || {});
}

function oQueAconteceu(vida, nome) {
  if (vida.causa === 'congelado') return { causa: 'congelou', quedaTitulo: `${nome} congelou`, detalhe: 'A sessão parou de responder.' };
  if (vida.causa === 'nao_abriu') return { causa: 'nao_abriu', quedaTitulo: `${nome} não abriu`, detalhe: 'A sessão não chegou a abrir.' };
  // Sinal 9 (SIGKILL): o sistema encerrou o processo, quase sempre por falta de memória. Outro sinal ou
  // código de saída não permite afirmar a causa, então o texto fica no genérico.
  if (vida.sinal === 9 || vida.sinal === 'SIGKILL') {
    return { causa: 'encerrada_pelo_sistema', quedaTitulo: `${nome} caiu`, detalhe: 'A sessão foi encerrada pelo sistema, em geral por falta de memória.' };
  }
  return { causa: 'caiu', quedaTitulo: `${nome} caiu`, detalhe: 'A sessão encerrou sem ninguém pedir.' };
}

function daVida(vida, nome, agoraMs) {
  const o = oQueAconteceu(vida, nome);
  const tent = Number.isInteger(vida.tentativas) && Number.isInteger(vida.maximo) && vida.maximo > 0 ? ` Tentativa ${Math.min(vida.tentativas + 1, vida.maximo)} de ${vida.maximo}.` : '';
  if (vida.situacao === 'esperando') {
    const alvo = paraMs(vida.proximaEm);
    const seg = alvo === null ? null : Math.max(0, Math.ceil((alvo - agoraMs) / 1000));
    // O título não leva os segundos: ele não muda a cada tique (a tela refaz a contagem a partir de proxima_em).
    return situacao('reiniciando', `${o.quedaTitulo} e vai reiniciar`, o.detalhe + tent, { pode_reiniciar: true, proxima_em: seg, causa: o.causa });
  }
  if (vida.situacao === 'reiniciando') {
    return situacao('reiniciando', `Reiniciando ${nome}`, o.detalhe + tent, { causa: o.causa });
  }
  if (vida.situacao === 'desistiu') {
    const n = Number.isInteger(vida.tentativas) && vida.tentativas > 0 ? `Tentei reiniciar ${vida.tentativas} ${vida.tentativas === 1 ? 'vez' : 'vezes'} e não deu. ` : '';
    return situacao('parada', `${nome} parou`, `${o.detalhe} ${n}Use o botão para tentar de novo.`.trim(), { pode_reiniciar: true, causa: o.causa });
  }
  if (vida.situacao === 'congelado') {
    return situacao('parada', `${nome} congelou`, 'A sessão parou de responder. Reiniciar costuma resolver, e a conversa continua de onde estava.', { pode_reiniciar: true, causa: 'congelou' });
  }
  return null;
}

function semContato(agente) {
  const nome = agente.nome;
  if (agente.tipo === 'admin') {
    return situacao('sem_contato', `Sem contato com ${nome}`,
      `O serviço do Admin não respondeu. No terminal do servidor, rode: ${COMANDO_ADMIN}`, { causa: 'runner_fora' });
  }
  return situacao('sem_contato', `Sem contato com ${nome}`,
    'O serviço do agente não respondeu. Ele costuma voltar sozinho em instantes. Se não voltar, peça ao Admin para conferir.', { causa: 'runner_fora' });
}

function filaTexto(naFila) {
  const n = Array.isArray(naFila) ? naFila.length : 0;
  return n > 0 ? (n === 1 ? '1 mensagem na fila' : `${n} mensagens na fila`) : null;
}

/**
 * agente: { nome, tipo, provedor }; r: retorno de conversa.estado(); agora: ms (relógio injetável).
 * Devolve { situacao, titulo, detalhe, pode_reiniciar, proxima_em (segundos ou null), causa }.
 */
function vidaDoAgente(agente, r, agora) {
  const nome = (agente && agente.nome) || 'O agente';
  const agoraMs = typeof agora === 'number' ? agora : Date.now();
  if (!r || !r.ok || !r.estado || typeof r.estado !== 'object') return semContato(Object.assign({ nome }, agente || {}));
  const e = r.estado;

  if (e.vida && typeof e.vida === 'object' && e.status !== 'working') {
    const v = daVida(e.vida, nome, agoraMs);
    if (v) return v;
  }

  const fila = filaTexto(e.naFila);
  switch (e.status) {
    case 'working':
      return situacao('trabalhando', `${nome} está trabalhando`, fila);
    case 'waiting_input': {
      const codex = /codex/i.test(String((agente && agente.provedor) || ''));
      const motivo = e.motivo === 'pergunta' || e.motivo === 'permissao' ? e.motivo : (codex ? null : 'permissao');
      const detalhe = motivo === 'pergunta' ? 'Fez uma pergunta e espera a sua resposta.' : motivo === 'permissao' ? 'Pede a sua permissão para continuar.' : 'Está esperando você.';
      return situacao('esperando_voce', `${nome} espera por você`, detalhe, { causa: motivo || 'espera' });
    }
    case 'spawning': {
      const razao = String(e.statusReason || '');
      if (razao === 'runner:resume') return situacao('ligando', `Retomando a conversa de ${nome}`, 'A sessão está abrindo e a conversa continua de onde estava.', { causa: 'retomando' });
      if (razao === 'runner:sessao-nova') return situacao('ligando', `Abrindo uma sessão nova para ${nome}`, 'A sessão anterior não pôde ser retomada, então começa uma nova.', { causa: 'sessao_nova' });
      return situacao('ligando', `Ligando ${nome}`, 'A sessão está abrindo. Costuma levar alguns segundos.', { causa: 'ligando' });
    }
    case 'resumable':
      return situacao('parada', `${nome} está suspensa`, 'A conversa está guardada. Reinicie para continuar de onde parou.', { pode_reiniciar: true, causa: 'suspensa' });
    case 'stopped':
      return situacao('parada', `${nome} está parada`, 'Ela foi parada de propósito. Reinicie quando quiser que volte.', { pode_reiniciar: true, causa: 'parada' });
    case 'errored': {
      const razao = String(e.statusReason || '');
      if (razao === 'runner:login-expirado' || e.motivo === 'login') return situacao('esperando_voce', `${nome} precisa do login da conta`, 'O login da conta expirou. Conecte de novo pelo cartão da conversa.', { causa: 'login' });
      if (razao === 'runner:sem-login') return situacao('esperando_voce', `${nome} precisa do login da conta`, 'Falta conectar a conta do Claude ou do Codex.', { causa: 'login' });
      if (razao === 'runner:restricao-conta') return situacao('parada', `${nome} está com restrição de conta`, 'O provedor restringiu a conta. Veja o aviso da conta no painel.', { causa: 'restricao' });
      if (razao === 'runner:sem-chave') return situacao('parada', `${nome} está sem chave`, 'Falta a chave de acesso do provedor. Cadastre a chave e reinicie.', { pode_reiniciar: true, causa: 'sem_chave' });
      return situacao('parada', `${nome} parou com um erro`, 'A sessão terminou com erro. O detalhe está no log do agente. Reiniciar costuma resolver.', { pode_reiniciar: true, causa: 'erro' });
    }
    case 'idle':
    case 'completed': {
      const razao = String(e.statusReason || '');
      const falha = RX_STOPFAILURE.exec(razao);
      if (falha) {
        const info = ERROS_DA_API[falha[1]] || ERRO_DA_API_OUTRO;
        return situacao('nao_respondeu', 'A última mensagem não foi respondida', info.detalhe, { causa: info.causa });
      }
      const codex = /codex/i.test(String((agente && agente.provedor) || ''));
      // Ocioso só por temporizador de boot ou pela tela do terminal, sem nenhum hook: o runner não mediu.
      if (!codex && e.hookActive === false && /^(runner:boot-timer|pty:)/.test(razao)) {
        return situacao('nao_confirmada', `Ainda não confirmei se ${nome} está pronto`, 'A sessão abriu, mas ainda não mandou sinal de que está pronta.', { causa: 'nao_medido' });
      }
      if (fila) return situacao('nao_confirmada', 'Na fila', `${fila}. ${nome} lê quando terminar o que está fazendo.`, { causa: 'na_fila' });
      if (e.reciboPendente === true) return situacao('nao_confirmada', `Recebida, ${nome} vai começar`, 'A mensagem chegou e o agente ainda não confirmou que começou.', { causa: 'recibo_pendente' });
      return situacao('ociosa', `${nome} está pronto`, null);
    }
    default:
      return situacao('sem_contato', `Não sei o estado de ${nome}`, 'O serviço do agente respondeu com um estado que este painel não conhece, então não dá para dizer se ele está trabalhando.', { causa: 'estado_desconhecido' });
  }
}

module.exports = { vidaDoAgente, SITUACOES, COMANDO_ADMIN };

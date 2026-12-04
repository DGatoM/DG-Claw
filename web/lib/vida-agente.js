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
// `proximaEm` e `em` são epoch em milissegundos (number); `sinal` é number ou null.

const SITUACOES = ['ligando', 'ociosa', 'trabalhando', 'esperando_voce', 'parada', 'reiniciando', 'sem_contato', 'nao_respondeu', 'nao_confirmada'];

// Código do StopFailure (vem em statusReason "hook:StopFailure <codigo>") -> texto fechado.
const ERROS_DA_API = {
  rate_limit: { causa: 'limite', detalhe: 'Chegou ao limite de uso da assinatura e o turno terminou sem resposta final. Antes de repetir o pedido, confira se a ação já foi feita.' },
  billing_error: { causa: 'cobranca', detalhe: 'O provedor recusou por um problema de cobrança na conta.' },
  server_error: { causa: 'sobrecarga', detalhe: 'O provedor está sobrecarregado ou com erro e o turno terminou sem resposta final. Antes de repetir o pedido, confira se a ação já foi feita.' },
  overloaded_error: { causa: 'sobrecarga', detalhe: 'O provedor está sobrecarregado e o turno terminou sem resposta final. Antes de repetir o pedido, confira se a ação já foi feita.' },
  invalid_request: { causa: 'pedido_recusado', detalhe: 'O provedor recusou o pedido.' },
  max_output_tokens: { causa: 'resposta_longa', detalhe: 'A resposta passou do tamanho máximo que o provedor aceita.' },
};
const ERRO_DA_API_OUTRO = { causa: 'erro_api', detalhe: 'O provedor devolveu um erro.' };
// O código é opcional: o Claude pode emitir o StopFailure sem ele, e a falha continua sendo uma falha conhecida.
const RX_STOPFAILURE = /^hook:StopFailure(?: com pergunta aberta)?(?: ([a-z_]{1,40}))?\s*$/;

const COMANDO_ADMIN = 'systemctl restart dgclaw-admin';

const paraMs = (v) => (typeof v === 'number' && isFinite(v) ? v : null);

// Só estes status deixam a vida mandar: com working ou waiting_input o agente voltou e a faixa mostra o trabalho,
// a pergunta ou a permissão. Única exceção: o congelamento confirmado pelo runner (o processo segue de pé com o status
// working, e é justamente aí que o botão de reiniciar faz falta).
const STATUS_COM_VIDA = ['idle', 'completed', 'spawning', 'resumable', 'stopped', 'errored'];
const congeladoConfirmado = (v) => v.situacao === 'congelado' || (v.situacao === 'desistiu' && v.causa === 'congelado');
const RX_PTY_SAIU = /^runner:pty-saiu codigo=(-?\d+)(?: sinal=(\d+))?\s*$/;
const RX_LOGIN_PARADO = (e) => e.status === 'errored' && (e.statusReason === 'runner:login-expirado' || e.statusReason === 'runner:sem-login' || e.motivo === 'login');

/** O estado do runner traz uma vida que vale mostrar? */
function vidaVale(e) {
  if (!(e && e.vida && typeof e.vida === 'object' && !RX_LOGIN_PARADO(e))) return false;
  return STATUS_COM_VIDA.includes(e.status) || (e.status === 'working' && congeladoConfirmado(e.vida));
}

function situacao(sit, titulo, detalhe, extra) {
  return Object.assign({ situacao: sit, titulo, detalhe: detalhe || null, pode_reiniciar: false, proxima_em: null, proxima_em_ms: null, tentativa: null, causa: null }, extra || {});
}

function oQueAconteceu(vida, nome) {
  const sessao = `A sessão de ${nome}`;
  if (vida.causa === 'congelado') return { causa: 'congelou', sujeito: `${sessao} congelou`, detalhe: 'A sessão parou de responder.' };
  if (vida.causa === 'nao_abriu') return { causa: 'nao_abriu', sujeito: `${sessao} não abriu`, detalhe: 'A sessão não chegou a abrir.' };
  // Sinal 9 (SIGKILL): o sistema encerrou o processo, quase sempre por falta de memória. Outro sinal ou
  // código de saída não permite afirmar a causa, então o texto fica no genérico.
  if (vida.sinal === 9) {
    return { causa: 'encerrada_pelo_sistema', sujeito: `${sessao} foi encerrada pelo sistema`, detalhe: 'A sessão foi encerrada pelo sistema, em geral por falta de memória.' };
  }
  return { causa: 'caiu', sujeito: `${sessao} caiu`, detalhe: 'A sessão encerrou sem ninguém pedir.' };
}

function daVida(vida, nome, agoraMs) {
  const o = oQueAconteceu(vida, nome);
  // `tentativas` já é o ordinal da tentativa agendada (a primeira chega como 1): mostra o que o runner mandou, sem somar.
  const ordinal = Number.isInteger(vida.tentativas) && Number.isInteger(vida.maximo) && vida.maximo > 0 ? Math.min(Math.max(vida.tentativas, 1), vida.maximo) : null;
  const tent = ordinal === null ? '' : ` Tentativa ${ordinal} de ${vida.maximo}.`;
  if (vida.situacao === 'esperando') {
    const alvo = paraMs(vida.proximaEm);
    const seg = alvo === null ? null : Math.max(0, Math.ceil((alvo - agoraMs) / 1000));
    // O título não leva os segundos: ele não muda a cada tique (a tela refaz a contagem a partir de proxima_em).
    return situacao('reiniciando', `${o.sujeito} e vai reiniciar`, o.detalhe + tent, { pode_reiniciar: true, proxima_em: seg, proxima_em_ms: alvo, tentativa: ordinal, causa: o.causa });
  }
  if (vida.situacao === 'reiniciando') {
    return situacao('reiniciando', `Reiniciando a sessão de ${nome}`, o.detalhe + tent, { tentativa: ordinal, causa: o.causa });
  }
  if (vida.situacao === 'desistiu') {
    const n = Number.isInteger(vida.tentativas) && vida.tentativas > 0 ? `Tentei reiniciar ${vida.tentativas} ${vida.tentativas === 1 ? 'vez' : 'vezes'} e não deu. ` : '';
    return situacao('parada', `A sessão de ${nome} parou`, `${o.detalhe} ${n}Use o botão para tentar de novo.`.trim(), { pode_reiniciar: true, causa: o.causa });
  }
  if (vida.situacao === 'congelado') {
    return situacao('parada', `A sessão de ${nome} congelou`, 'A sessão parou de responder. Reiniciar costuma resolver, e o agente tenta retomar a conversa.', { pode_reiniciar: true, causa: 'congelou' });
  }
  return null;
}

// Runner antigo, sem `vida`: quem saiu, quem parou e quem suspendeu vem só no statusReason. Só se diz "caiu",
// "suspensa" ou "parada a pedido" quando o motivo prova; no resto, "parada" sem inventar causa.
function dePtyOuParada(e, nome) {
  const sessao = `A sessão de ${nome}`;
  const razao = String(e.statusReason || '');
  const saiu = RX_PTY_SAIU.exec(razao);
  if (saiu) {
    const codigo = Number(saiu[1]);
    const sinal = saiu[2] === undefined ? null : Number(saiu[2]);
    if (sinal === 9) return situacao('parada', `${sessao} foi encerrada pelo sistema`, 'A sessão foi encerrada pelo sistema, em geral por falta de memória. A conversa continua guardada.', { pode_reiniciar: true, causa: 'encerrada_pelo_sistema' });
    if (codigo !== 0 || sinal !== null) return situacao('parada', `${sessao} caiu`, 'A sessão encerrou sem ninguém pedir. A conversa continua guardada.', { pode_reiniciar: true, causa: 'caiu' });
    return situacao('parada', `${sessao} foi encerrada`, 'A sessão fechou e o painel não registrou quem pediu. A conversa continua guardada.', { pode_reiniciar: true, causa: 'encerrada' });
  }
  if (razao.startsWith('runner:suspensa')) return situacao('parada', `${sessao} está suspensa`, 'A conversa está guardada e a sessão volta quando for preciso.', { pode_reiniciar: true, causa: 'suspensa' });
  if (razao.startsWith('runner:parado')) return situacao('parada', `${sessao} foi parada`, 'Alguém pediu para parar. Reinicie quando quiser que ela volte.', { pode_reiniciar: true, causa: 'parada' });
  return situacao('parada', `${sessao} está parada`, 'O painel não sabe dizer por quê. Você pode reiniciar, e o agente tenta retomar a conversa.', { pode_reiniciar: true, causa: 'parada_sem_motivo' });
}

// errored: uma frase fechada por motivo, fiel ao que o runner quis dizer. Reiniciar só é oferecido onde resolve.
function doErro(e, nome) {
  const sessao = `A sessão de ${nome}`;
  switch (String(e.statusReason || '')) {
    case 'runner:restricao-conta':
      return situacao('parada', `${sessao} não abriu por causa das restrições`, 'A conta conectada não é compatível com as restrições que o dono do DG Claw definiu para este agente. Quem administra o DG Claw precisa conectar outra conta ou rever as restrições.', { causa: 'restricao' });
    case 'runner:restricao-sem-contencao':
      return situacao('parada', `${sessao} pode ainda estar rodando`, 'O painel recusou a conta, mas não confirmou que o processo antigo parou. Quem administra o DG Claw precisa reiniciar o agente pelo servidor.', { causa: 'restricao_sem_contencao' });
    case 'runner:antigo-vivo':
      return situacao('parada', `O processo antigo de ${nome} ainda não encerrou`, 'Ele segura a sessão, e abrir outra por cima corromperia a conversa. Quem administra o DG Claw precisa encerrá-lo pelo servidor.', { causa: 'antigo_vivo' });
    case 'runner:spawn-falhou':
      return situacao('parada', `${sessao} não conseguiu abrir`, 'O programa do agente não subiu. O motivo está no log do agente. Reiniciar pode resolver; se repetir, peça ao Admin.', { pode_reiniciar: true, causa: 'spawn_falhou' });
    case 'runner:preparo-falhou':
      return situacao('parada', `O preparo da sessão de ${nome} falhou`, 'Algo antes de abrir a sessão deu erro. O motivo está no log do agente. Reiniciar pode resolver; se repetir, peça ao Admin.', { pode_reiniciar: true, causa: 'preparo_falhou' });
    case 'runner:dialogo-bypass':
      return situacao('parada', `${sessao} parou num aviso do Claude Code`, 'O Claude Code abriu o aviso do modo Bypass Permissions e espera uma resposta que o painel não dá sozinho. Reiniciar não resolve: o Admin precisa ajustar a configuração do Claude.', { causa: 'dialogo_bypass' });
    case 'runner:tela-de-confianca':
      return situacao('parada', `${sessao} parou num pedido de confiança de pasta`, 'O Claude Code pergunta se confia na pasta e o painel não responde sozinho. Reiniciar costuma resolver, porque o painel marca a pasta como confiável antes de abrir.', { pode_reiniciar: true, causa: 'tela_de_confianca' });
    case 'runner:sem-chave':
      return situacao('parada', `${sessao} não abriu: falta a chave de acesso`, 'Cadastre a chave do provedor e reinicie.', { pode_reiniciar: true, causa: 'sem_chave' });
    default:
      return situacao('parada', `${sessao} parou com um erro`, 'O motivo está no log do agente. Reiniciar pode resolver; se repetir, peça ao Admin.', { pode_reiniciar: true, causa: 'erro' });
  }
}

// 401 e 403: o runner está de pé e recusou a chave do painel. Reiniciar o agente não conserta, e interromperia o trabalho dele.
function recusouAChave(agente) {
  const nome = agente.nome;
  const quem = agente.tipo === 'admin' ? 'quem administra o servidor precisa conferir a chave do painel' : 'peça ao Admin para conferir a chave do painel';
  return situacao('sem_contato', `O painel não conseguiu se autenticar em ${nome}`,
    `O agente respondeu, mas recusou a chave do painel. Ele pode estar trabalhando normalmente. Para resolver, ${quem}. Reiniciar o agente não adianta.`, { causa: 'chave_recusada' });
}

// Falha local do painel ao ler o arquivo do token (vazio, ilegível): nem chegou a falar com o agente, então reiniciá-lo não ajuda.
function credencialLocal(agente) {
  const nome = agente.nome;
  const quem = agente.tipo === 'admin' ? 'quem administra o servidor precisa conferir' : 'peça ao Admin para conferir';
  return situacao('sem_contato', `O painel não conseguiu ler a chave de acesso de ${nome}`,
    `O arquivo do token do agente está vazio ou o painel não tem permissão para lê-lo. Para resolver, ${quem} esse arquivo e a permissão dele. Reiniciar o agente não adianta.`, { causa: 'credencial_local' });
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

/**
 * agente: { nome, tipo, provedor }; r: retorno de conversa.estado(); agora: ms (relógio injetável).
 * Devolve { situacao, titulo, detalhe, pode_reiniciar, proxima_em (segundos ou null), causa }.
 */
function vidaDoAgente(agente, r, agora) {
  const nome = (agente && agente.nome) || 'O agente';
  const agoraMs = typeof agora === 'number' ? agora : Date.now();
  if (r && !r.ok && r.local === 'credencial') return credencialLocal(Object.assign({ nome }, agente || {}));
  if (r && !r.ok && (r.status === 401 || r.status === 403)) return recusouAChave(Object.assign({ nome }, agente || {}));
  if (!r || !r.ok || !r.estado || typeof r.estado !== 'object') return semContato(Object.assign({ nome }, agente || {}));
  const e = r.estado;

  if (RX_LOGIN_PARADO(e)) {
    const expirou = e.statusReason === 'runner:login-expirado';
    return situacao('esperando_voce', `${nome} precisa do login da conta`, expirou ? 'O login da conta expirou. Conecte de novo pelo cartão da conversa.' : 'Falta conectar a conta do Claude ou do Codex.', { causa: 'login' });
  }
  if (vidaVale(e)) {
    const v = daVida(e.vida, nome, agoraMs);
    if (v) return v;
  }

  switch (e.status) {
    case 'working':
      return situacao('trabalhando', `${nome} está trabalhando`, null);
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
    case 'stopped':
      return dePtyOuParada(e, nome);
    case 'errored':
      return doErro(e, nome);
    case 'idle':
    case 'completed': {
      const razao = String(e.statusReason || '');
      const falha = RX_STOPFAILURE.exec(razao);
      if (falha) {
        const info = (falha[1] && ERROS_DA_API[falha[1]]) || ERRO_DA_API_OUTRO;
        return situacao('nao_respondeu', 'A última mensagem não foi respondida', info.detalhe, { causa: info.causa });
      }
      const codex = /codex/i.test(String((agente && agente.provedor) || ''));
      // Ocioso só por temporizador de boot ou pela tela do terminal, sem nenhum hook: o runner não mediu.
      // No Codex a prova é um evento do rollout (hookActive), que o runner zera a cada processo novo. O id da conversa
      // não vale: o runner o herda da sessão anterior antes de abrir o processo. Sem evento o temporizador é tudo o que
      // há, e esse é o estado normal até o primeiro turno, por isso a causa é própria: a faixa só fala dele quando há
      // mensagem em voo (a pessoa continua podendo mandar o primeiro pedido), e o menu não o trata como "sem sinal".
      if (/^(runner:boot-timer|pty:)/.test(razao) && e.hookActive !== true) {
        if (!codex && e.hookActive === false) return situacao('nao_confirmada', `Ainda não confirmei se ${nome} está pronto`, 'A sessão abriu, mas ainda não mandou sinal de que está pronta.', { causa: 'nao_medido' });
        if (codex) return situacao('nao_confirmada', `Ainda não confirmei se ${nome} está pronto`, 'A sessão abriu, mas o Codex ainda não mostrou sinal de que está pronto.', { causa: 'nao_medido_codex' });
      }
      // Fila e recibo pendente não entram aqui: revelariam o que o dono mandou a quem só vê a própria conversa.
      // A faixa decide "recebida" e "na fila" pelas mensagens do próprio navegador.
      return situacao('ociosa', `${nome} está pronto`, null);
    }
    default:
      return situacao('sem_contato', `Não sei o estado de ${nome}`, 'O serviço do agente respondeu com um estado que este painel não conhece, então não dá para dizer se ele está trabalhando.', { causa: 'estado_desconhecido' });
  }
}

const DETALHE_RUNNER_FORA_COLAB = 'O serviço do agente não respondeu. Ele costuma voltar sozinho em instantes. Se não voltar, avise o dono do DG Claw.';

/** A vida que o colaborador recebe: sem comando de servidor (o do Admin) e sem pedir para falar com o Admin. */
function paraColaborador(vida) {
  if (!vida || typeof vida !== 'object') return vida;
  const copia = Object.assign({}, vida);
  if (copia.causa === 'runner_fora') copia.detalhe = DETALHE_RUNNER_FORA_COLAB;
  else if (typeof copia.detalhe === 'string') copia.detalhe = copia.detalhe.replace(/peça ao Admin/g, 'avise o dono do DG Claw').replace(/o Admin precisa/g, 'o dono do DG Claw precisa');
  return copia;
}

module.exports = { vidaDoAgente, vidaVale, paraColaborador, SITUACOES, COMANDO_ADMIN };

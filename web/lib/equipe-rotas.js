'use strict';
// Rotas da Equipe (/api/v1/equipe...): só do dono, pelo painel ou pelo socket do host. Referência: web/docs/EQUIPE.md.
// A Equipe é só um registro: não cria login, não emite convite, não cria agente e não escreve pedido ao Admin. O dono liga a
// pessoa a um agente que já existe.

const fs = require('node:fs');
const path = require('node:path');
const H = require('./http');
const { instanciaDe } = require('./instancia');
const { lerProvedor, naoConectado } = require('./login');

const SO_DONO = 'A Equipe é só do dono do DG Claw, pelo painel.';
const RX_ID = /^[A-Za-z0-9_-]{8,64}$/;
const ARQUIVO_CATALOGO = path.join(__dirname, '..', '..', 'templates', 'integracoes', 'catalogo.json');

const CONFERE_DONO = 'confira com "sudo dgclaw dono listar" e revogue com "sudo dgclaw dono revogar <usuario>", mantendo pelo menos um dono ativo.';
const AVISO_LOGIN_DESLIGADA = `Confira em Colaboradores se o login desta pessoa foi revogado. Se ela tinha conta de dono, ${CONFERE_DONO}`;
const ORIENTACAO_DESLIGAR = [
  'Revogue o login desta pessoa na tela Colaboradores (/colaboradores) e confira lá: a Equipe não revoga nada.',
  `Se ela também tem conta de dono, no terminal do servidor ${CONFERE_DONO}`,
  'Se ela conectou a conta de IA dela no agente, essa conta continua lá até ser trocada: abra Conectar conta, no menu, toque em "Entrar com outra conta" no cartão do agente, entre com a conta que vai ficar e confira na página de login qual conta ficou conectada.',
  'Antes de passar este agente a outra pessoa, confira as integrações dele (e-mail, agenda, WhatsApp e as demais) e desconecte as contas pessoais de quem saiu. Se o histórico, os arquivos ou as credenciais precisarem ficar separados, peça ao Admin um agente novo para quem vai assumir.',
];
// A Equipe consulta todos os agentes de uma vez: tamanho e prazo total por resposta, para um runner não segurar o Web.
const LIMITES_RUNNER = { maxBytes: 64 * 1024, prazoMs: 5000 };
// Falhas da conferência que não provam ausência de conta (ver runner/src/provedores/conferido.ts).
const CONFERENCIA_EM_DUVIDA = ['tempo', 'ilegivel', 'sem_binario'];
const MOTOR_NOME = { claude: 'Claude (assinatura Claude)', codex: 'ChatGPT (assinatura ChatGPT, Codex)' };
const TEXTO_INTEGRACAO = {
  conectada: 'Conectada', atencao: 'Atenção', com_defeito: 'Com defeito',
  sem_uso_recente: 'Sem uso recente', falta_conectar: 'Falta conectar', nao_medida: 'Sem leitura',
};
const DO_ESTADO_LIDO = { verde: 'conectada', amarelo: 'atencao', vermelho: 'com_defeito', sem_uso_recente: 'sem_uso_recente' };

function lerCatalogo(log) {
  try {
    const j = JSON.parse(fs.readFileSync(ARQUIVO_CATALOGO, 'utf8'));
    const out = {};
    for (const [id, v] of Object.entries((j && j.integracoes) || {})) if (v && typeof v.nome === 'string') out[id] = v.nome;
    return out;
  } catch (e) {
    log('aviso', `Equipe: não consegui ler o catálogo de integrações ${ARQUIVO_CATALOGO} (${e.code || e.message}). Os nomes saem como o próprio id.`);
    return {};
  }
}

/**
 * equipe (web/lib/equipe.js), registro, colaboradores (a lista, só para mostrar), estados (todos(usuario)),
 * lerIntegracoes(agente) (o lerEstado de web/lib/integracoes-leitura.js), runner (web/lib/runner.js), log.
 */
function criarEquipeRotas({ equipe, registro, colaboradores, donoRevogado, estados, lerIntegracoes, runner, log }) {
  let catalogo = null;
  const nomeIntegracao = (id) => { if (!catalogo) catalogo = lerCatalogo(log); return catalogo[id] || id; };

  /**
   * Motor e conta que o agente usa agora, da mesma consulta ao runner que web/lib/login.js faz. `motor` é null e `conta`
   * é 'sem_leitura' quando não dá para saber; `conta` é 'ok', 'sem_login' ou 'chave_api' (com `semLogin` à parte).
   */
  async function provedorEmUso(ag) {
    const r = await runner.provedor(ag, LIMITES_RUNNER.prazoMs, false, LIMITES_RUNNER);
    if (!r.ok) return { motor: null, conta: 'sem_leitura' };
    const nome = String(r.dados.provedor || '');
    const motor = /codex/i.test(nome) ? 'codex' : /claude/i.test(nome) ? 'claude' : null;
    const { auth, conferido } = lerProvedor(r.dados);
    const semLogin = naoConectado(conferido) && !CONFERENCIA_EM_DUVIDA.includes(conferido.motivo);
    const chave = auth === 'api' || !!(conferido && conferido.metodo === 'api');
    const conta = chave ? 'chave_api' : semLogin ? 'sem_login' : conferido && conferido.ok === true ? 'ok' : 'sem_leitura';
    return { motor, conta, semLogin };
  }

  const daInstancia = (c, instancia) => (colaboradores.obter(c.id) || {}).instancia === instancia;

  function estadoDoAgente(p, ag, mapa, erroEstados) {
    if (!p.agente || !ag) return { codigo: 'sem_agente', texto: 'Sem agente', detalhe: 'A pessoa ainda não tem um agente. Para criar o agente, fale com o Admin como de costume; depois ligue-o em Editar.' };
    const e = mapa && mapa[p.agente];
    if (!e) return { codigo: 'sem_sinal', texto: 'Sem sinal', detalhe: erroEstados || `Não consegui ler o estado do agente ${ag.nome}.` };
    if (e.estado === 'precisa_de_voce' && e.motivo === 'login') return { codigo: 'sem_login', texto: 'Falta entrar na conta de IA', detalhe: e.resumo || 'O agente ainda não está conectado à conta de IA da pessoa.' };
    if (e.estado === 'precisa_de_voce') return { codigo: 'precisa_de_voce', texto: 'Precisa de você', detalhe: e.resumo || 'O agente parou esperando uma resposta.' };
    if (e.estado === 'sem_sinal') return { codigo: 'sem_sinal', texto: 'Sem sinal', detalhe: e.erro || 'Não consegui falar com o agente.' };
    return { codigo: 'ok', texto: 'Funcionando', detalhe: null };
  }

  /** Só vale o convite da instância de hoje: o de um agente removido e recriado é recusado no login. */
  function colaboradorDe(p, listaColab, ag) {
    const instancia = ag ? instanciaDe(ag) : null;
    const c = instancia && listaColab.find((x) => x.agente === p.agente && x.email === p.email && x.estado !== 'revogado' && daInstancia(x, instancia));
    return c ? { convidado: true, entrou: c.estado === 'ativo', estado: c.estado } : { convidado: false, entrou: false, estado: null };
  }

  /** 'desatualizado' quando o agente de hoje com esse nome não é o que foi ligado à pessoa (foi removido e criado de novo). */
  function vinculoDe(p, ag) {
    if (!p.agente || !ag) return null;
    return p.agente_instancia && instanciaDe(ag) === p.agente_instancia ? 'ok' : 'desatualizado';
  }

  /** Quantos outros colaboradores entram hoje nesta mesma instância do agente. Só a contagem sai daqui. */
  function outrosComAcesso(p, ag, listaColab) {
    const atual = instanciaDe(ag);
    return listaColab.filter((c) => c.agente === p.agente && c.email !== p.email
      && (c.estado === 'ativo' || c.estado === 'aguardando_primeiro_acesso') && daInstancia(c, atual)).length;
  }

  function integracoesDe(p, funcoes, ag, cacheLeitura, vinculoAntigo) {
    const f = funcoes.find((x) => x.id === p.funcao);
    const ids = [];
    const origem = {};
    for (const id of (f ? f.integracoes : [])) if (!ids.includes(id)) { ids.push(id); origem[id] = 'funcao'; }
    for (const id of p.integracoes_extra || []) if (!ids.includes(id)) { ids.push(id); origem[id] = 'extra'; }
    let lido = null;
    if (vinculoAntigo) lido = { medido: false, motivo: 'Confira o vínculo com o agente antes: o agente de hoje não é o que foi ligado à pessoa.' };
    else if (ag) {
      if (!cacheLeitura.has(ag.slug)) cacheLeitura.set(ag.slug, lerIntegracoes(ag));
      lido = cacheLeitura.get(ag.slug);
    }
    return ids.map((id) => {
      const base = { id, nome: nomeIntegracao(id), origem: origem[id] };
      let codigo; let detalhe = null;
      if (!ag) { codigo = 'falta_conectar'; detalhe = 'A pessoa ainda não tem agente.'; }
      else if (!lido || !lido.medido) { codigo = 'nao_medida'; detalhe = (lido && lido.motivo) || 'Não consegui ler o estado das integrações deste agente.'; }
      else {
        const it = lido.itens.find((x) => x.id === id);
        if (!it) { codigo = 'falta_conectar'; detalhe = 'O agente ainda não registrou nenhum uso desta integração.'; }
        else codigo = DO_ESTADO_LIDO[it.estado] || 'nao_medida';
      }
      return Object.assign(base, { estado: codigo, texto: TEXTO_INTEGRACAO[codigo], detalhe });
    });
  }

  function faltaDe(p, estado, colab, integracoes, prov, funcoes, outros) {
    const falta = [];
    const motor = prov && prov.motor;
    // O e-mail do dono principal continua reservado depois de revogado: sem este aviso a pessoa ficaria sem acesso calada.
    const reservado = donoRevogado(p.email);
    if (reservado) falta.push('Ela está sem acesso: este e-mail é o da conta principal de dono, que foi revogada e continua reservada, então não entra como dono nem aceita convite. Em Editar, troque o e-mail dela por outro e convide em Colaboradores.');
    if (!funcoes.some((x) => x.id === p.funcao)) falta.push(`A função "${p.funcao}" não existe mais nesta instalação: escolha outra em Editar.`);
    if (estado.codigo === 'sem_agente') falta.push('Criar o agente da pessoa.');
    else if (estado.codigo === 'vinculo_antigo') falta.push(`O vínculo desta pessoa com o agente ${p.agente} é antigo: hoje esse nome curto é de outro agente. Confira e, se for o agente certo, toque em "Ligar ao agente atual".`);
    else {
      if (motor && motor !== p.motor) falta.push(`O agente usa ${motor === 'codex' ? 'ChatGPT' : 'Claude'}, mas a pessoa está marcada com ${p.motor === 'codex' ? 'ChatGPT' : 'Claude'}.`);
      if (prov && prov.conta === 'chave_api') falta.push(`O agente usa chave de API (o uso é cobrado na chave), mas a pessoa está cadastrada com a assinatura ${p.motor === 'codex' ? 'ChatGPT' : 'Claude'}. Peça ao Admin para trocar a forma de pagar do agente para a assinatura.`);
      if (estado.codigo === 'sem_login' || (prov && prov.semLogin)) falta.push('Conectar a conta de IA do agente (Conectar conta).');
      if (estado.codigo === 'sem_sinal') falta.push('Conferir por que o agente não responde.');
      // Dono já tem login próprio, e o convite dele é recusado: a pendência nunca sairia.
      if (reservado) { /* o convite seria recusado: a orientação é a de cima */ }
      else if (!colab.convidado) { if (!colaboradores.ehDono(p.email)) falta.push('Convidar a pessoa como colaboradora, para ela ter login próprio.'); }
      else if (colab.estado === 'temporaria_vencida') falta.push('A senha temporária dela venceu: mande o convite de novo em Colaboradores.');
      else if (!colab.entrou) falta.push('A pessoa ainda não trocou a senha temporária: peça para ela entrar no painel e escolher a dela.');
      if (outros) falta.push(`${outros === 1 ? '1 outro colaborador também tem' : `${outros} outros colaboradores também têm`} acesso a este agente. Confira em Colaboradores.`);
    }
    for (const i of integracoes) {
      if (i.estado === 'falta_conectar') falta.push(`Conectar ${i.nome}.`);
      else if (i.estado === 'com_defeito') falta.push(`Consertar ${i.nome}, que está com defeito.`);
    }
    return falta;
  }

  async function montaLista(url) {
    const todas = url.searchParams.get('desligadas') === '1';
    const pessoas = equipe.lista().filter((p) => todas || !p.desligado_em);
    const { funcoes, origem, aviso, revisao } = equipe.funcoes();
    const listaColab = colaboradores.lista();
    let mapa = null; let erroEstados = null;
    if (pessoas.some((p) => !p.desligado_em && p.agente)) {
      try { mapa = await estados.todos(null, LIMITES_RUNNER); } catch (e) { erroEstados = `Não consegui ler o estado dos agentes (${e.message}).`; log('erro', `Equipe: ${erroEstados}`); }
    }
    const cache = new Map();
    const trabalho = (registro.estado().agentes || []).filter((a) => a.tipo !== 'admin');
    const provedores = new Map(await Promise.all(trabalho.map(async (a) => [a.slug, await provedorEmUso(a)])));
    const saida = pessoas.map((p) => {
      const ag = p.agente ? registro.obter(p.agente) : null;
      const f = funcoes.find((x) => x.id === p.funcao);
      const base = Object.assign({}, p, {
        funcao_nome: f ? f.nome : p.funcao, agente_nome: ag ? ag.nome : null, motor_nome: MOTOR_NOME[p.motor] || p.motor, vinculo: vinculoDe(p, ag),
        instancia_atual: ag ? instanciaDe(ag) : null,
      });
      if (p.desligado_em) return Object.assign(base, { estado: { codigo: 'desligada', texto: 'Desligada(o)', detalhe: AVISO_LOGIN_DESLIGADA }, colaborador: null, integracoes: [], falta: null });
      // Vínculo antigo: o agente de hoje é outro, então nada dele (estado, login, integrações, convite) vale para a pessoa.
      const antigo = base.vinculo === 'desatualizado';
      let estado = antigo
        ? { codigo: 'vinculo_antigo', texto: 'Conferir o vínculo', detalhe: 'O estado, as integrações e o convite voltam a aparecer depois que o vínculo for refeito.' }
        : estadoDoAgente(p, ag, mapa, erroEstados);
      const colab = antigo ? null : colaboradorDe(p, listaColab, ag);
      const prov = !antigo && ag ? provedores.get(ag.slug) || { motor: null, conta: 'sem_leitura' } : null;
      if (prov && prov.semLogin && estado.codigo === 'ok') estado = { codigo: 'sem_login', texto: 'Falta entrar na conta de IA', detalhe: 'O agente informa que não há conta de IA conectada.' };
      const integracoes = integracoesDe(p, funcoes, ag, cache, antigo);
      const outros = !antigo && ag ? outrosComAcesso(p, ag, listaColab) : 0;
      return Object.assign(base, { estado, colaborador: colab, integracoes, motor_agente: prov ? prov.motor : undefined, conta_agente: prov ? prov.conta : undefined, falta: faltaDe(p, estado, colab, integracoes, prov, funcoes, outros) });
    });
    const agentes = trabalho.map((a) => ({ id: a.slug, nome: a.nome, motor: provedores.get(a.slug).motor, instancia: instanciaDe(a) }));
    if (!catalogo) catalogo = lerCatalogo(log);
    const integracoes_catalogo = Object.entries(catalogo).map(([id, nome]) => ({ id, nome }));
    return { ok: true, pessoas: saida, funcoes, integracoes_catalogo, funcoes_origem: origem, funcoes_revisao: revisao, ...(aviso ? { aviso_funcoes: aviso } : {}), agentes };
  }

  function falha(res, e, contexto) {
    if (e && e.status) return H.erroJson(res, e.status, e.message, e.codigo ? { codigo: e.codigo } : undefined);
    log('erro', `${contexto}: ${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e}`);
    return H.erroJson(res, 500, `${contexto}. O detalhe foi registrado no log do Web.`);
  }

  const ehDono = (sessao) => sessao && sessao.via !== 'caixa' && sessao.papel !== 'colaborador';

  /** Devolve true quando respondeu. */
  async function tratar(req, res, url, sessao) {
    const p = url.pathname;
    const m = req.method;
    if (p !== '/api/v1/equipe' && !p.startsWith('/api/v1/equipe/')) return false;
    if (!ehDono(sessao)) { H.erroJson(res, 403, SO_DONO); return true; }

    if (p === '/api/v1/equipe/docs.md') {
      if (m !== 'GET') { H.erroJson(res, 405, 'Use GET para ler a documentação.'); return true; }
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(fs.readFileSync(path.join(__dirname, '..', 'docs', 'EQUIPE.md'), 'utf8'));
      return true;
    }

    try {
      if (p === '/api/v1/equipe') {
        if (m !== 'GET') { H.erroJson(res, 405, 'Use GET para ver a Equipe.'); return true; }
        H.enviaJson(res, 200, await montaLista(url));
        return true;
      }

      if (p === '/api/v1/equipe/funcoes') {
        if (m === 'GET') { H.enviaJson(res, 200, Object.assign({ ok: true }, equipe.funcoes())); return true; }
        if (m === 'PUT') {
          const corpo = await H.lerJson(req, 64 * 1024);
          const r = await equipe.definirFuncoes(corpo && corpo.funcoes, corpo && corpo.revisao);
          log('info', `Equipe: ação salvar funções, resultado ok (${r.funcoes.length}).`);
          H.enviaJson(res, 200, Object.assign({ ok: true }, r));
          return true;
        }
        H.erroJson(res, 405, 'Use GET para ler e PUT para substituir as funções da instalação.');
        return true;
      }

      if (p === '/api/v1/equipe/pessoas') {
        if (m !== 'POST') { H.erroJson(res, 405, 'Use POST para cadastrar uma pessoa. A lista é GET /api/v1/equipe.'); return true; }
        const corpo = await H.lerJson(req, 16 * 1024);
        const pessoa = await equipe.criar(corpo);
        log('info', `Equipe: pessoa ${pessoa.id}, ação cadastrar, resultado ok.`);
        H.enviaJson(res, 201, { ok: true, pessoa });
        return true;
      }

      const mr = /^\/api\/v1\/equipe\/pessoas\/([^/]+)(?:\/(desligar|religar-agente))?$/.exec(p);
      if (mr) {
        const id = decodeURIComponent(mr[1]);
        if (!RX_ID.test(id)) { H.erroJson(res, 404, `Não existe pessoa com o id "${id.slice(0, 40)}" na Equipe. Veja GET /api/v1/equipe.`); return true; }
        const acao = mr[2];
        if (acao === 'religar-agente') {
          if (m !== 'POST') { H.erroJson(res, 405, 'Use POST para ligar a pessoa ao agente atual.'); return true; }
          const pessoa = await equipe.religarAgente(id, await H.lerJson(req, 4 * 1024));
          log('info', `Equipe: pessoa ${pessoa.id}, ação religar agente, resultado ok.`);
          H.enviaJson(res, 200, { ok: true, pessoa });
          return true;
        }
        if (acao === 'desligar') {
          if (m !== 'POST') { H.erroJson(res, 405, 'Use POST para desligar a pessoa.'); return true; }
          const r = await equipe.desligar(id);
          log('info', `Equipe: pessoa ${r.pessoa.id}, ação desligar, resultado ok.`);
          const resposta = { ok: true, pessoa: r.pessoa, orientacao: ORIENTACAO_DESLIGAR };
          H.enviaJson(res, 200, resposta);
          return true;
        }
        if (m !== 'PATCH') { H.erroJson(res, 405, 'Use PATCH para editar, ou POST em /desligar.'); return true; }
        const corpo = await H.lerJson(req, 16 * 1024);
        const pessoa = await equipe.atualizar(id, corpo);
        log('info', `Equipe: pessoa ${pessoa.id}, ação editar, resultado ok.`);
        H.enviaJson(res, 200, { ok: true, pessoa });
        return true;
      }
    } catch (e) { falha(res, e, 'Não consegui atender o pedido da Equipe'); return true; }

    H.erroJson(res, 404, `Não existe ${m} ${p}. As rotas estão em /api/v1/equipe/docs.md.`);
    return true;
  }

  return { tratar };
}

module.exports = { criarEquipeRotas };

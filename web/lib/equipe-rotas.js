'use strict';
// Rotas da Equipe (/api/v1/equipe...): só do dono, pelo painel ou pelo socket do host. Referência: web/docs/EQUIPE.md.
// A Equipe é só um registro: não cria login, convite nem agente, e não afirma nada sobre login, acesso ou forma de pagamento.

const fs = require('node:fs');
const path = require('node:path');
const H = require('./http');
const { instanciaDe } = require('./instancia');

const SO_DONO = 'A Equipe é só do dono do DG Claw, pelo painel.';
const RX_ID = /^[A-Za-z0-9_-]{8,64}$/;
const ARQUIVO_CATALOGO = path.join(__dirname, '..', '..', 'templates', 'integracoes', 'catalogo.json');
// Fonte única do roteiro de desligamento: o painel e o `dgclaw pessoa` leem este arquivo, e o admin.md repete as linhas (há teste).
const ARQUIVO_DESLIGAMENTO = path.join(__dirname, '..', '..', 'templates', 'implantacao', 'desligamento.txt');

const CONFERE_DONO = 'confira com "sudo dgclaw dono listar" e revogue com "sudo dgclaw dono revogar <usuario>", mantendo pelo menos um dono ativo.';
const AVISO_LOGIN_DESLIGADA = `Confira em Colaboradores se o login desta pessoa foi revogado. Se ela tinha conta de dono, ${CONFERE_DONO}`;
// A Equipe consulta o estado de todos os agentes de uma vez: tamanho e prazo total por resposta, para um runner não segurar o Web.
const LIMITES_RUNNER = { maxBytes: 64 * 1024, prazoMs: 5000 };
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

function roteiroDeDesligamento(log) {
  try {
    return fs.readFileSync(ARQUIVO_DESLIGAMENTO, 'utf8').split('\n').filter(Boolean);
  } catch (e) {
    log('erro', `Equipe: não consegui ler o roteiro de desligamento ${ARQUIVO_DESLIGAMENTO} (${e.code || e.message}). Atualize o DG Claw.`);
    return ['A saída foi datada, mas não consegui ler o roteiro de desligamento: siga o da documentação da Equipe (web/docs/EQUIPE.md).'];
  }
}

/** equipe (web/lib/equipe.js), registro, estados (todos()), lerIntegracoes(agente) (web/lib/integracoes-leitura.js), log. */
function criarEquipeRotas({ equipe, registro, estados, lerIntegracoes, log }) {
  let catalogo = null;
  const nomeIntegracao = (id) => { if (!catalogo) catalogo = lerCatalogo(log); return catalogo[id] || id; };

  function estadoDoAgente(p, ag, mapa, erroEstados) {
    if (!p.agente || !ag) return { codigo: 'sem_agente', texto: 'Sem agente', detalhe: 'A pessoa ainda não tem um agente. Para criar o agente, fale com o Admin como de costume; depois ligue-o em Editar.' };
    const e = mapa && mapa[p.agente];
    if (!e) return { codigo: 'sem_sinal', texto: 'Sem sinal', detalhe: erroEstados || `Não consegui ler o estado do agente ${ag.nome}.` };
    if (e.estado === 'precisa_de_voce' && e.motivo === 'login') return { codigo: 'sem_login', texto: 'Falta entrar na conta de IA', detalhe: e.resumo || 'O agente ainda não está conectado à conta de IA da pessoa.' };
    if (e.estado === 'precisa_de_voce') return { codigo: 'precisa_de_voce', texto: 'Precisa de você', detalhe: e.resumo || 'O agente parou esperando uma resposta.' };
    if (e.estado === 'sem_sinal') return { codigo: 'sem_sinal', texto: 'Sem sinal', detalhe: e.erro || 'Não consegui falar com o agente.' };
    return { codigo: 'ok', texto: 'Funcionando', detalhe: null };
  }

  /** 'desatualizado' quando o agente de hoje com esse nome não é o que foi ligado à pessoa (foi removido e criado de novo). */
  function vinculoDe(p, ag) {
    if (!p.agente || !ag) return null;
    return p.agente_instancia && instanciaDe(ag) === p.agente_instancia ? 'ok' : 'desatualizado';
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

  /** Só o que a própria Equipe mede. Login, acesso e forma de pagamento são conferidos nas telas deles. */
  function faltaDe(p, estado, integracoes, funcoes) {
    const falta = [];
    if (!funcoes.some((x) => x.id === p.funcao)) falta.push(`A função "${p.funcao}" não existe mais nesta instalação: escolha outra em Editar.`);
    if (estado.codigo === 'vinculo_antigo') {
      falta.push(`O vínculo desta pessoa com o agente ${p.agente} é antigo: hoje esse nome curto é de outro agente. Confira e, se for o agente certo, toque em "Ligar ao agente atual".`);
      return falta;
    }
    if (estado.codigo === 'sem_agente') falta.push('Criar o agente da pessoa.');
    if (estado.codigo === 'sem_login') falta.push('Conectar a conta de IA do agente (Conectar conta).');
    if (estado.codigo === 'sem_sinal') falta.push('Conferir por que o agente não responde.');
    for (const i of integracoes) {
      if (i.estado === 'falta_conectar') falta.push(`Conectar ${i.nome}.`);
      else if (i.estado === 'com_defeito') falta.push(`Consertar ${i.nome}, que está com defeito.`);
      else if (i.estado === 'nao_medida') falta.push(`Conferir ${i.nome}: está sem leitura.`);
    }
    return falta;
  }

  async function montaLista(url) {
    const todas = url.searchParams.get('desligadas') === '1';
    const pessoas = equipe.lista().filter((p) => todas || !p.desligado_em);
    const { funcoes, origem, aviso, revisao } = equipe.funcoes();
    let mapa = null; let erroEstados = null;
    if (pessoas.some((p) => !p.desligado_em && p.agente)) {
      try { mapa = await estados.todos(null, LIMITES_RUNNER); } catch (e) { erroEstados = `Não consegui ler o estado dos agentes (${e.message}).`; log('erro', `Equipe: ${erroEstados}`); }
    }
    const cache = new Map();
    const trabalho = (registro.estado().agentes || []).filter((a) => a.tipo !== 'admin');
    const saida = pessoas.map((p) => {
      const ag = p.agente ? registro.obter(p.agente) : null;
      const f = funcoes.find((x) => x.id === p.funcao);
      const base = Object.assign({}, p, {
        funcao_nome: f ? f.nome : p.funcao, agente_nome: ag ? ag.nome : null, motor_nome: MOTOR_NOME[p.motor] || p.motor, vinculo: vinculoDe(p, ag),
        instancia_atual: ag ? instanciaDe(ag) : null,
      });
      if (p.desligado_em) return Object.assign(base, { estado: { codigo: 'desligada', texto: 'Desligada(o)', detalhe: AVISO_LOGIN_DESLIGADA }, integracoes: [], falta: null });
      // Vínculo antigo: o agente de hoje é outro, então nada dele (estado, integrações) vale para a pessoa.
      const antigo = base.vinculo === 'desatualizado';
      const estado = antigo
        ? { codigo: 'vinculo_antigo', texto: 'Conferir o vínculo', detalhe: 'O estado e as integrações voltam a aparecer depois que o vínculo for refeito.' }
        : estadoDoAgente(p, ag, mapa, erroEstados);
      const integracoes = integracoesDe(p, funcoes, ag, cache, antigo);
      return Object.assign(base, { estado, integracoes, falta: faltaDe(p, estado, integracoes, funcoes) });
    });
    const agentes = (registro.estado().agentes || []).filter((a) => a.tipo !== 'admin').map((a) => ({ id: a.slug, nome: a.nome, instancia: instanciaDe(a) }));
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
          const resposta = { ok: true, pessoa: r.pessoa, orientacao: roteiroDeDesligamento(log) };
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

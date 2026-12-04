'use strict';
// Rotas da Equipe (/api/v1/equipe...): só do dono, pelo painel ou pelo socket do host. Referência: web/docs/EQUIPE.md.
// O Web nunca cria agente nem roda comando: o pedido ao Admin é um texto curto (o id da pessoa e um comando fixo) que o dono envia
// na conversa do Admin. A Equipe é só um registro: não cria login, não emite convite e não cria agente.

const fs = require('node:fs');
const path = require('node:path');
const H = require('./http');
const { instanciaDe } = require('./instancia');
const { slugDoNome, RX_SLUG } = require('./equipe');

const SO_DONO = 'A Equipe é só do dono do DG Claw, pelo painel.';
const RX_ID = /^[A-Za-z0-9_-]{8,64}$/;
const RX_INTEGRACAO = /^[a-z0-9][a-z0-9-]{0,31}$/;
const ARQUIVO_CATALOGO = path.join(__dirname, '..', '..', 'templates', 'integracoes', 'catalogo.json');

const MOTOR_NOME = { claude: 'Claude (assinatura Claude)', codex: 'ChatGPT (assinatura ChatGPT, Codex)' };
const TEXTO_INTEGRACAO = {
  conectada: 'Conectada', atencao: 'Atenção', com_defeito: 'Com defeito',
  sem_uso_recente: 'Sem uso recente', falta_conectar: 'Falta conectar', nao_medida: 'Sem leitura',
};
const DO_ESTADO_LIDO = { verde: 'conectada', amarelo: 'atencao', vermelho: 'com_defeito', sem_uso_recente: 'sem_uso_recente' };

/** Tira do texto tudo que não é seguro num pedido que o Admin lê e que cita comandos de shell. */
function limpaTexto(t) {
  return String(t == null ? '' : t).replace(/[\u0000-\u001f\u007f<>`"$\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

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
 * lerIntegracoes(agente) (o lerEstado de web/lib/integracoes-leitura.js), log.
 */
function criarEquipeRotas({ equipe, registro, colaboradores, estados, lerIntegracoes, log }) {
  let catalogo = null;
  const nomeIntegracao = (id) => { if (!catalogo) catalogo = lerCatalogo(log); return catalogo[id] || id; };

  const motorDoAgente = (ag) => (/codex/i.test(String((ag && ag.provedor) || '')) ? 'codex' : 'claude');

  function estadoDoAgente(p, ag, mapa, erroEstados) {
    if (!p.agente || !ag) return { codigo: 'sem_agente', texto: 'Sem agente', detalhe: 'A pessoa ainda não tem um agente. Use "Pedir ao Admin" para criá-lo.' };
    const e = mapa && mapa[p.agente];
    if (!e) return { codigo: 'sem_sinal', texto: 'Sem sinal', detalhe: erroEstados || `Não consegui ler o estado do agente ${ag.nome}.` };
    if (e.estado === 'precisa_de_voce' && e.motivo === 'login') return { codigo: 'sem_login', texto: 'Falta entrar na conta de IA', detalhe: e.resumo || 'O agente ainda não está conectado à conta de IA da pessoa.' };
    if (e.estado === 'precisa_de_voce') return { codigo: 'precisa_de_voce', texto: 'Precisa de você', detalhe: e.resumo || 'O agente parou esperando uma resposta.' };
    if (e.estado === 'sem_sinal') return { codigo: 'sem_sinal', texto: 'Sem sinal', detalhe: e.erro || 'Não consegui falar com o agente.' };
    return { codigo: 'ok', texto: 'Funcionando', detalhe: null };
  }

  function colaboradorDe(p, listaColab) {
    if (!p.agente) return { convidado: false, entrou: false, estado: null };
    const c = listaColab.find((x) => x.agente === p.agente && x.email === p.email && x.estado !== 'revogado');
    return c ? { convidado: true, entrou: !!c.ultimo_login, estado: c.estado } : { convidado: false, entrou: false, estado: null };
  }

  /** 'desatualizado' quando o agente de hoje com esse nome não é o que foi ligado à pessoa (foi removido e criado de novo). */
  function vinculoDe(p, ag) {
    if (!p.agente || !ag) return null;
    return p.agente_instancia && instanciaDe(ag) === p.agente_instancia ? 'ok' : 'desatualizado';
  }

  function integracoesDe(p, funcoes, ag, cacheLeitura) {
    const f = funcoes.find((x) => x.id === p.funcao);
    const ids = [];
    const origem = {};
    for (const id of (f ? f.integracoes : [])) if (!ids.includes(id)) { ids.push(id); origem[id] = 'funcao'; }
    for (const id of p.integracoes_extra || []) if (!ids.includes(id)) { ids.push(id); origem[id] = 'extra'; }
    let lido = null;
    if (ag) {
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

  function faltaDe(p, estado, colab, integracoes, ag, funcoes) {
    const falta = [];
    if (!funcoes.some((x) => x.id === p.funcao)) falta.push(`A função "${p.funcao}" não existe mais nesta instalação: escolha outra em Editar.`);
    if (estado.codigo === 'sem_agente') falta.push('Criar o agente da pessoa.');
    else {
      if (vinculoDe(p, ag) === 'desatualizado') falta.push(`O vínculo desta pessoa com o agente ${p.agente} é antigo: hoje esse nome curto é de outro agente. Confira e, se for o agente certo, toque em "Ligar ao agente atual".`);
      if (ag && motorDoAgente(ag) !== p.motor) falta.push(`O agente usa ${motorDoAgente(ag) === 'codex' ? 'ChatGPT' : 'Claude'}, mas a pessoa está marcada com ${p.motor === 'codex' ? 'ChatGPT' : 'Claude'}.`);
      if (estado.codigo === 'sem_login') falta.push('Conectar a conta de IA do agente (Conectar conta).');
      if (estado.codigo === 'sem_sinal') falta.push('Conferir por que o agente não responde.');
      if (!colab.convidado) falta.push('Convidar a pessoa como colaboradora, para ela ter login próprio.');
      else if (!colab.entrou) falta.push('A pessoa ainda não entrou no painel.');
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
    const { funcoes, origem, aviso } = equipe.funcoes();
    const listaColab = colaboradores.lista();
    let mapa = null; let erroEstados = null;
    if (pessoas.some((p) => !p.desligado_em && p.agente)) {
      try { mapa = await estados.todos(null); } catch (e) { erroEstados = `Não consegui ler o estado dos agentes (${e.message}).`; log('erro', `Equipe: ${erroEstados}`); }
    }
    const cache = new Map();
    const saida = pessoas.map((p) => {
      const ag = p.agente ? registro.obter(p.agente) : null;
      const f = funcoes.find((x) => x.id === p.funcao);
      const base = Object.assign({}, p, {
        funcao_nome: f ? f.nome : p.funcao, agente_nome: ag ? ag.nome : null, motor_nome: MOTOR_NOME[p.motor] || p.motor, vinculo: vinculoDe(p, ag),
      });
      if (p.desligado_em) return Object.assign(base, { estado: { codigo: 'desligada', texto: 'Desligada(o)', detalhe: null }, colaborador: { convidado: false, entrou: false, estado: null }, integracoes: [], falta: [] });
      const estado = estadoDoAgente(p, ag, mapa, erroEstados);
      const colab = colaboradorDe(p, listaColab);
      const integracoes = integracoesDe(p, funcoes, ag, cache);
      return Object.assign(base, { estado, colaborador: colab, integracoes, falta: faltaDe(p, estado, colab, integracoes, ag, funcoes) });
    });
    const agentes = (registro.estado().agentes || []).filter((a) => a.tipo !== 'admin').map((a) => ({ id: a.slug, nome: a.nome, motor: motorDoAgente(a) }));
    if (!catalogo) catalogo = lerCatalogo(log);
    const integracoes_catalogo = Object.entries(catalogo).map(([id, nome]) => ({ id, nome }));
    return { ok: true, pessoas: saida, funcoes, integracoes_catalogo, funcoes_origem: origem, ...(aviso ? { aviso_funcoes: aviso } : {}), agentes };
  }

  /** Nome curto proposto para o agente da pessoa: o do nome dela, com -2, -3... se já estiver no registro ou for de outra pessoa. */
  function slugProposto(p) {
    const usados = new Set(equipe.lista().filter((x) => x.id !== p.id).map((x) => x.agente).filter(Boolean));
    const base = slugDoNome(p.nome);
    for (let n = 1; n <= 50; n++) {
      const cand = n === 1 ? base : `${base.slice(0, 27)}-${n}`;
      if (cand !== 'admin' && !usados.has(cand) && !registro.obter(cand)) return cand;
    }
    return null;
  }

  /**
   * O texto que o dono envia ao Admin: só identificadores validados (nome curto proposto, motor e ids de integração), nunca
   * nome, e-mail nem função em texto livre. Depois de criado o agente, o dono o liga à pessoa na tela.
   */
  function pedidoAoAdmin(p) {
    const { funcoes } = equipe.funcoes();
    const f = funcoes.find((x) => x.id === p.funcao);
    const motor = p.motor === 'codex' ? 'codex' : 'claude';
    const ids = [];
    for (const id of [...(f ? f.integracoes : []), ...(p.integracoes_extra || [])]) if (RX_INTEGRACAO.test(id) && !ids.includes(id)) ids.push(id);
    const linhas = ['Pedido da tela Equipe: preparar o agente de uma pessoa. Este texto só traz identificadores; nenhum dado pessoal vem nele.', '', 'O que fazer, nesta ordem:'];
    let n = 1;
    if (p.agente) {
      linhas.push(`${n++}. O agente ${RX_SLUG.test(p.agente) ? p.agente : '(nome inválido)'} já está ligado a essa pessoa. Não crie nem remova agente.`);
    } else {
      const slug = slugProposto(p);
      if (!slug || !RX_SLUG.test(slug)) throw new Error('não achei um nome curto livre para o agente');
      linhas.push(`${n++}. Se ainda não existir agente com o nome curto ${slug}, rode: sudo dgclaw agente criar ${slug} --provedor ${motor}`);
      linhas.push('   Se já existir, pare e avise o dono: não reaproveite um agente que já existe.');
      linhas.push(`${n++}. Quando o agente estiver criado, avise o dono: ele liga o agente à pessoa na tela Equipe, em Editar.`);
    }
    if (ids.length) linhas.push(`${n++}. Ajude o dono a conectar estas integrações, uma de cada vez: ${ids.join(', ')}.`);
    else linhas.push(`${n++}. Esta função não pede integrações prontas.`);
    linhas.push('', 'Não apague nada nem mude outros agentes. No fim, me diga o que ficou pendente.');
    return linhas.join('\n');
  }

  function falha(res, e, contexto) {
    if (e && e.status) return H.erroJson(res, e.status, e.message);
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
          const r = await equipe.definirFuncoes(corpo && corpo.funcoes);
          log('info', `Equipe: as funções da instalação foram salvas (${r.funcoes.length}), por ${sessao.usuario}.`);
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
        log('info', `Equipe: ${pessoa.email} cadastrada(o) com a função ${pessoa.funcao} (por ${sessao.usuario}).`);
        H.enviaJson(res, 201, { ok: true, pessoa });
        return true;
      }

      const mr = /^\/api\/v1\/equipe\/pessoas\/([^/]+)(?:\/(desligar|pedido-ao-admin|religar-agente))?$/.exec(p);
      if (mr) {
        const id = decodeURIComponent(mr[1]);
        if (!RX_ID.test(id)) { H.erroJson(res, 404, `Não existe pessoa com o id "${id.slice(0, 40)}" na Equipe. Veja GET /api/v1/equipe.`); return true; }
        const acao = mr[2];
        if (acao === 'pedido-ao-admin') {
          if (m !== 'GET') { H.erroJson(res, 405, 'Use GET para ler o pedido ao Admin.'); return true; }
          const pessoa = equipe.obter(id);
          if (!pessoa) { H.erroJson(res, 404, `Não existe pessoa com o id "${id}" na Equipe. Veja GET /api/v1/equipe.`); return true; }
          if (pessoa.desligado_em) { H.erroJson(res, 409, `${limpaTexto(pessoa.nome)} já foi desligada(o): não há o que pedir ao Admin.`); return true; }
          H.enviaJson(res, 200, { ok: true, texto: pedidoAoAdmin(pessoa) });
          return true;
        }
        if (acao === 'religar-agente') {
          if (m !== 'POST') { H.erroJson(res, 405, 'Use POST para ligar a pessoa ao agente atual.'); return true; }
          const pessoa = await equipe.religarAgente(id);
          log('info', `Equipe: ${pessoa.email} religada(o) ao agente atual ${pessoa.agente} (por ${sessao.usuario}).`);
          H.enviaJson(res, 200, { ok: true, pessoa });
          return true;
        }
        if (acao === 'desligar') {
          if (m !== 'POST') { H.erroJson(res, 405, 'Use POST para desligar a pessoa.'); return true; }
          const r = await equipe.desligar(id);
          log('info', `Equipe: ${r.pessoa.email} desligada(o) (por ${sessao.usuario}). Login e conta de IA ficam para o dono: nada foi revogado automaticamente.`);
          const confere = equipe.vinculoConfere(r.pessoa);
          const orientacao = [
            `O login de ${r.pessoa.email} NÃO foi revogado. Revogue na tela Colaboradores (/colaboradores).`,
            'Se a pessoa conectou a conta de IA dela no agente, desconecte: ela continua conectada até alguém trocar (Conectar conta, na tela do agente).',
          ];
          const resposta = { ok: true, pessoa: r.pessoa, vinculo_confere: confere, orientacao };
          if (r.pessoa.agente && confere) resposta.agente_mantido = `O agente ${r.pessoa.agente} continua existindo, com a memória e os arquivos dele. Para apagá-lo, peça ao Admin: dgclaw agente remover ${r.pessoa.agente}.`;
          else if (r.pessoa.agente) resposta.agente_mantido = `O vínculo com o agente ${r.pessoa.agente} era antigo: hoje esse nome curto é de outro agente. Não apague nada por causa desta pessoa.`;
          H.enviaJson(res, 200, resposta);
          return true;
        }
        if (m !== 'PATCH') { H.erroJson(res, 405, 'Use PATCH para editar, ou POST em /desligar.'); return true; }
        const corpo = await H.lerJson(req, 16 * 1024);
        const pessoa = await equipe.atualizar(id, corpo);
        H.enviaJson(res, 200, { ok: true, pessoa });
        return true;
      }
    } catch (e) { falha(res, e, 'Não consegui atender o pedido da Equipe'); return true; }

    H.erroJson(res, 404, `Não existe ${m} ${p}. As rotas estão em /api/v1/equipe/docs.md.`);
    return true;
  }

  return { tratar, pedidoAoAdmin };
}

module.exports = { criarEquipeRotas, limpaTexto };

'use strict';
// Rotas da Equipe (/api/v1/equipe...): só do dono, pelo painel ou pelo socket do host. Referência: web/docs/EQUIPE.md.
// O Web nunca cria agente nem roda comando: o pedido ao Admin é um texto curto (o id da pessoa e um comando fixo) que o dono envia
// na conversa do Admin. O Admin busca o resto aqui, pelo socket do host, e a senha do convite nunca sai para ele.

const fs = require('node:fs');
const path = require('node:path');
const H = require('./http');
const { instanciaDe } = require('./instancia');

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
 * equipe (web/lib/equipe.js), registro, colaboradores (a lista), estados (todos(usuario)), lerIntegracoes(agente) (o lerEstado
 * de web/lib/integracoes-leitura.js), revogaColaborador(id, quem) e concedeConvite(req, sessao, corpo) (de colaboradores-rotas.js),
 * agora (relógio), log.
 */
function criarEquipeRotas({ equipe, registro, colaboradores, estados, lerIntegracoes, revogaColaborador, concedeConvite, agora, log }) {
  const relogio = agora || (() => Date.now());
  // Convites que não saíram por e-mail, só na memória do Web e só para o dono ver UMA vez, no navegador (nunca pelo socket do host).
  const convitesParaVer = new Map();
  const convitePendente = (id) => { const c = convitesParaVer.get(id); if (c && c.expira < relogio()) convitesParaVer.delete(id); return convitesParaVer.get(id) || null; };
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
    if (!p.agente) return { convidado: false, entrou: false, estado: null, convite_para_ver: false };
    const c = (p.colaborador_id && listaColab.find((x) => x.id === p.colaborador_id && x.estado !== 'revogado'))
      || listaColab.find((x) => x.agente === p.agente && x.email === p.email && x.estado !== 'revogado');
    return c ? { convidado: true, entrou: !!c.ultimo_login, estado: c.estado, convite_para_ver: !!convitePendente(p.id) } : { convidado: false, entrou: false, estado: null, convite_para_ver: false };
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
      if (vinculoDe(p, ag) === 'desatualizado') falta.push(`O agente ${p.agente} foi removido e criado de novo depois de ligado a esta pessoa. Toque em Editar e em Salvar para refazer o vínculo com o agente de hoje.`);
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
      if (p.desligado_em) return Object.assign(base, { estado: { codigo: 'desligada', texto: 'Desligada(o)', detalhe: null }, colaborador: { convidado: false, entrou: false, estado: null, convite_para_ver: false }, integracoes: [], falta: [] });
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

  /** As integrações da pessoa (as da função e as extras), como [{ id, nome }]. */
  function integracoesDaPessoa(p) {
    const { funcoes } = equipe.funcoes();
    const f = funcoes.find((x) => x.id === p.funcao);
    const ids = [];
    for (const id of [...(f ? f.integracoes : []), ...(p.integracoes_extra || [])]) if (RX_INTEGRACAO.test(id) && !ids.includes(id)) ids.push(id);
    return { funcao_nome: f ? f.nome : p.funcao, integracoes: ids.map((id) => ({ id, nome: nomeIntegracao(id) })) };
  }

  /**
   * O texto que o dono envia ao Admin: só o id da pessoa (conferido contra RX_ID) e um comando fixo. Nome, e-mail, função e
   * integrações ficam no Web, e o comando os busca pelo socket. Nada do cadastro entra no texto (nem na URL do chat).
   */
  function pedidoAoAdmin(p) {
    if (!RX_ID.test(p.id)) throw new Error(`id de pessoa fora do formato: ${String(p.id).slice(0, 40)}`);
    return [
      `Pedido da tela Equipe: preparar o acesso da pessoa de id ${p.id}. Este texto é só um pedido de trabalho, e os dados dela ficam no DG Claw.`,
      '',
      'O que fazer, nesta ordem:',
      `1. Rode: sudo dgclaw pessoa convidar ${p.id}`,
      '   O comando busca os dados da pessoa, cria o agente dela (se ainda não existir), convida a pessoa como colaboradora, testa se o agente responde e lista as integrações a conectar.',
      '2. O comando não mostra senha, e você também não deve pedir nem repetir senha no chat. Se o convite não sair por e-mail, o dono vê o login e a senha temporária na tela Equipe, em Ver convite.',
      '3. Conecte a conta de IA da pessoa no agente, se faltar, e ajude o dono a conectar as integrações que o comando listou, uma de cada vez.',
      '',
      'Não apague nada nem mude outros agentes. No fim, me diga o que ficou pendente.',
    ].join('\n');
  }

  function falha(res, e, contexto) {
    if (e && e.status) return H.erroJson(res, e.status, e.message);
    log('erro', `${contexto}: ${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e}`);
    return H.erroJson(res, 500, `${contexto}. O detalhe foi registrado no log do Web.`);
  }

  const conflito = (status, mensagem) => { const e = new Error(mensagem); e.status = status; return e; };

  /**
   * Antes de datar o desligamento: revoga o login pelo id guardado na pessoa (ou, se a pessoa nunca foi convidada por aqui,
   * pelo e-mail dela). Se não der para confirmar a revogação, recusa: nunca declara um desligamento que deixou o login vivo.
   */
  async function revogaOuRecusa(pessoa, sessao) {
    const ilegivel = colaboradores.ilegivel();
    if (ilegivel) throw conflito(500, `Não desliguei ${pessoa.nome}: não consigo confirmar se ela tem login, porque o arquivo de colaboradores está ilegível (${ilegivel}). Corrija o arquivo ${colaboradores.arquivo} (ou veja o log do Web) e tente de novo.`);
    let c = null;
    if (pessoa.colaborador_id) {
      c = colaboradores.obter(pessoa.colaborador_id);
      if (!c) throw conflito(409, `Não desliguei ${pessoa.nome}: o login dela (colaborador ${pessoa.colaborador_id}) não está mais em ${colaboradores.arquivo}, então não consigo confirmar que o acesso foi revogado. Confira o arquivo ou a tela Colaboradores e tente de novo.`);
    } else c = colaboradores.porEmailAtivo(pessoa.email);
    if (!c || c.revogado_em) return null;
    return revogaColaborador(c.id, sessao.usuario);
  }

  /**
   * Concede o acesso de colaborador à pessoa, numa só operação da fila da Equipe (a mesma do desligamento): confere que a
   * pessoa está ativa e que o agente e a instância de hoje são os do vínculo, e só então convida. Nada de senha na resposta.
   */
  function convidar(req, sessao, id, corpo) {
    return equipe.operar(id, async (p, salva) => {
      if (p.desligado_em) throw conflito(409, `${p.nome} já foi desligada(o): não há convite a fazer.`);
      if (!p.agente) throw conflito(409, `${p.nome} ainda não tem agente ligado. Crie o agente e ligue-o à pessoa antes de convidar.`);
      const ag = registro.obter(p.agente);
      if (!ag) throw conflito(409, `O agente ${p.agente} de ${p.nome} não existe mais no registro. Em Editar, escolha outro agente.`);
      if (ag.tipo === 'admin') throw conflito(400, 'O Admin nunca pode ser compartilhado: escolha um agente de trabalho.');
      const instancia = instanciaDe(ag);
      if (!instancia) throw conflito(500, `Não consegui identificar a instância do agente ${p.agente} (casa ausente ou ilegível). Rode "dgclaw agente reparar ${p.agente}" e tente de novo.`);
      if (p.agente_instancia !== instancia) throw conflito(409, `O agente ${p.agente} não é o mesmo que foi ligado a ${p.nome} (ele foi removido e criado de novo). Nada foi alterado: em Editar, escolha o agente de novo para refazer o vínculo.`);
      const ilegivel = colaboradores.ilegivel();
      if (ilegivel) throw conflito(500, `Não convidei ${p.nome}: o arquivo de colaboradores está ilegível (${ilegivel}). Corrija ${colaboradores.arquivo} e tente de novo.`);
      let c = null;
      if (p.colaborador_id) {
        c = colaboradores.obter(p.colaborador_id);
        if (!c) throw conflito(409, `Não convidei ${p.nome}: o login guardado para ela (colaborador ${p.colaborador_id}) não está em ${colaboradores.arquivo}. Confira a tela Colaboradores antes de convidar de novo.`);
        if (c.revogado_em) c = null;
      }
      if (!c) c = colaboradores.porEmailAtivo(p.email);
      if (c) {
        if (c.agente !== p.agente || c.instancia !== instancia) throw conflito(409, `O e-mail de ${p.nome} já tem um login ativo para outro agente (${c.agente}) ou para outra instância dele. Nada foi alterado: revogue esse login na tela Colaboradores e convide de novo.`);
        if (p.colaborador_id !== c.id) salva({ colaborador_id: c.id });
        return { ok: true, estado: 'ja_preparado', texto: `O acesso de ${p.nome} já estava preparado (login ${p.email}).` };
      }
      const r = await concedeConvite(req, sessao, { agente: p.agente, email: p.email, nome: p.nome, base: corpo && corpo.base });
      salva({ colaborador_id: r.registro.id });
      const enviado = r.convite.email_enviado === true;
      if (!enviado) convitesParaVer.set(p.id, { convite: r.convite, expira: Math.min(r.registro.temporaria_expira || Infinity, relogio() + 24 * 60 * 60 * 1000) });
      return {
        ok: true, estado: enviado ? 'enviado_por_email' : 'na_tela',
        ...(enviado ? {} : { email_motivo: r.convite.email_motivo }), ...(r.convite.aviso ? { aviso: r.convite.aviso } : {}),
      };
    });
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

      const mr = /^\/api\/v1\/equipe\/pessoas\/([^/]+)(?:\/(desligar|pedido-ao-admin|reservar-agente|vincular-agente|convidar|convite))?$/.exec(p);
      if (mr) {
        const id = decodeURIComponent(mr[1]);
        if (!RX_ID.test(id)) { H.erroJson(res, 404, `Não existe pessoa com o id "${id.slice(0, 40)}" na Equipe. Veja GET /api/v1/equipe.`); return true; }
        const acao = mr[2];
        if (!acao && m === 'GET') {
          const pessoa = equipe.obter(id);
          if (!pessoa) { H.erroJson(res, 404, `Não existe pessoa com o id "${id}" na Equipe. Veja GET /api/v1/equipe.`); return true; }
          H.enviaJson(res, 200, { ok: true, pessoa, ...integracoesDaPessoa(pessoa) });
          return true;
        }
        if (acao === 'pedido-ao-admin') {
          if (m !== 'GET') { H.erroJson(res, 405, 'Use GET para ler o pedido ao Admin.'); return true; }
          const pessoa = equipe.obter(id);
          if (!pessoa) { H.erroJson(res, 404, `Não existe pessoa com o id "${id}" na Equipe. Veja GET /api/v1/equipe.`); return true; }
          if (pessoa.desligado_em) { H.erroJson(res, 409, `${limpaTexto(pessoa.nome)} já foi desligada(o): não há o que pedir ao Admin.`); return true; }
          H.enviaJson(res, 200, { ok: true, texto: pedidoAoAdmin(pessoa) });
          return true;
        }
        if (acao === 'reservar-agente') {
          if (m !== 'POST') { H.erroJson(res, 405, 'Use POST para reservar o nome curto do agente da pessoa.'); return true; }
          H.enviaJson(res, 200, { ok: true, pessoa: await equipe.reservarAgente(id) });
          return true;
        }
        if (acao === 'vincular-agente') {
          if (m !== 'POST') { H.erroJson(res, 405, 'Use POST para ligar o agente à pessoa.'); return true; }
          const corpo = await H.lerJson(req, 4 * 1024);
          H.enviaJson(res, 200, { ok: true, pessoa: await equipe.vincularAgente(id, corpo && corpo.agente) });
          return true;
        }
        if (acao === 'convidar') {
          if (m !== 'POST') { H.erroJson(res, 405, 'Use POST para convidar a pessoa como colaboradora.'); return true; }
          const corpo = await H.lerJson(req, 4 * 1024);
          H.enviaJson(res, 200, await convidar(req, sessao, id, corpo));
          return true;
        }
        if (acao === 'convite') {
          if (m !== 'GET') { H.erroJson(res, 405, 'Use GET para ver o convite.'); return true; }
          if (sessao.via === 'host') { H.erroJson(res, 403, 'O convite com a senha só se vê no painel, com o login do dono. Esta via não mostra senha.'); return true; }
          const c = convitePendente(id);
          if (!c) { H.erroJson(res, 404, 'Não há convite guardado para esta pessoa (ele só fica na memória do Web, aparece uma vez e some se o Web reinicia). Para gerar uma senha nova, use "Mandar convite de novo" na tela Colaboradores.'); return true; }
          convitesParaVer.delete(id);
          H.enviaJson(res, 200, { ok: true, convite: c.convite });
          return true;
        }
        if (acao === 'desligar') {
          if (m !== 'POST') { H.erroJson(res, 405, 'Use POST para desligar a pessoa.'); return true; }
          const r = await equipe.desligar(id, (pessoa) => revogaOuRecusa(pessoa, sessao));
          convitesParaVer.delete(id);
          const revogado = r.resultado;
          log('info', `Equipe: ${r.pessoa.email} desligada(o) (por ${sessao.usuario})${revogado ? '; o acesso de colaborador foi revogado' : ''}.`);
          const resposta = { ok: true, pessoa: r.pessoa, colaborador_revogado: !!revogado, avisos: revogado ? revogado.avisos : [], contas_de_ia: revogado ? revogado.contas_de_ia : [] };
          if (r.pessoa.agente) resposta.agente_mantido = `O agente ${r.pessoa.agente} continua existindo, com a memória e os arquivos dele. Para apagá-lo, peça ao Admin: dgclaw agente remover ${r.pessoa.agente}.`;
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

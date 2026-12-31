'use strict';
require('./pasta-temporaria');
// Pedidos entre agentes (docs/PEDIDOS-ENTRE-AGENTES.md) de ponta a ponta: servidor inteiro, agente pela caixa de
// verdade, Admin pelo socket do host, dono logado no painel e runner falso.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { subirWeb, cliente } = require('./ajuda');
const { criarRunnerFalso } = require('./runner-falso');

const souRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const UID = souRoot ? 65534 : process.getuid();
const GID = souRoot ? 65534 : process.getgid();
const dar = (p) => { if (souRoot) fs.chownSync(p, UID, GID); };
const MIN = 60 * 1000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;
const SLUGS = ['admin', 'ana', 'bia', 'caio', 'davi', 'eva', 'dono'];
let contador = 0;

function casa(raiz, slug) {
  let atual = raiz;
  for (const d of [slug, 'home', '.dgclaw', 'caixa', 'entrada']) {
    atual = path.join(atual, d);
    if (!fs.existsSync(atual)) fs.mkdirSync(atual, { mode: 0o755 });
    dar(atual);
  }
  return path.join(raiz, slug, 'home');
}

async function cenario(reuso) {
  const raiz = reuso ? reuso.raiz : fs.mkdtempSync(path.join(os.tmpdir(), 'repasses-'));
  fs.chmodSync(raiz, 0o755);
  const runners = {}; const homes = {}; const agentes = [];
  for (const slug of SLUGS) {
    runners[slug] = criarRunnerFalso({ agenteId: `${slug}-id`, sessionId: `sess-${slug}-0001` });
    const porta = await runners[slug].ouvir();
    homes[slug] = casa(raiz, slug);
    agentes.push({ slug, nome: slug[0].toUpperCase() + slug.slice(1), tipo: slug === 'admin' ? 'admin' : 'agente', instancia: `inst-${slug}`, runner: `http://127.0.0.1:${porta}`, agente_id: `${slug}-id`, chat_id: `c_${slug}`, provedor: 'claude', modelo: 'sonnet', home_host: homes[slug], home_container: `/home/${slug}` });
  }
  const relogio = reuso ? reuso.relogio : { t: Date.now() };
  const avisosDono = [];
  const t = await subirWeb({
    agentes,
    opcoesServidor: {
      agora: () => relogio.t, email: { enviar: async () => ({ enviado: true }) },
      ...(reuso ? { dataDir: reuso.t.dados } : {}),
    },
  });
  if (reuso) t.dados = reuso.t.dados;
  // o push de verdade precisa de aparelho inscrito: aqui só se guarda o que o módulo pediu para mandar
  t.web.push.enviar = async (a) => { avisosDono.push(a); };
  await t.login();

  const s = { raiz, t, runners, homes, agentes, relogio, avisosDono };

  s.ag = async (slug, metodo, rota, corpo) => {
    const id = `rep-${String(++contador).padStart(6, '0')}`;
    const dir = path.join(homes[slug], '.dgclaw', 'caixa');
    const arq = path.join(dir, 'entrada', `${id}.json`);
    fs.writeFileSync(arq, JSON.stringify({ v: 1, id, metodo, rota: `/api/v1/repasses${rota}`, ...(corpo === undefined ? {} : { corpo }) }));
    dar(arq);
    fs.utimesSync(arq, new Date(relogio.t), new Date(relogio.t));
    const lido = path.join(dir, 'saida', `${id}.json`);
    for (let i = 0; i < 50 && !fs.existsSync(lido); i++) {
      await t.web.caixa.volta();
      if (!fs.existsSync(lido)) await new Promise((r) => setTimeout(r, 50));
    }
    const r = JSON.parse(fs.readFileSync(lido, 'utf8'));
    await t.web.repasses.aguardarRecados();
    return { status: r.status, json: r.corpo, texto: JSON.stringify(r.corpo) };
  };
  s.dono = async (metodo, rota, corpo) => {
    const r = await t.c.pedir(metodo, `/api/v1/repasses${rota}`, corpo === undefined ? {} : { json: corpo });
    await t.web.repasses.aguardarRecados();
    return r;
  };
  s.admin = (metodo, rota, corpo) => new Promise((resolve, reject) => {
    const dados = corpo === undefined ? null : JSON.stringify(corpo);
    const req = http.request({ socketPath: t.web.caminhoSocketAdmin, method: metodo, path: `/api/v1/repasses${rota}`, headers: dados ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      const partes = [];
      res.on('data', (c) => partes.push(c));
      res.on('end', () => {
        const texto = Buffer.concat(partes).toString('utf8');
        let json = null;
        try { json = JSON.parse(texto); } catch (_) { /* documentação */ }
        t.web.repasses.aguardarRecados().then(() => resolve({ status: res.statusCode, headers: res.headers, json, texto }), reject);
      });
    });
    req.on('error', reject);
    req.end(dados || undefined);
  });
  s.recados = (slug) => runners[slug].rec.inputs.filter((i) => i.text.includes('pedido-entre-agentes'));
  s.avanca = async (ms) => {
    relogio.t += ms;
    await t.web.repasses.volta();
    await t.login();
  };
  s.arquivo = () => path.join(t.dados, 'repasses', 'repasses.json');

  s.criar = async (de, para, extra) => {
    const corpo = { para, titulo: `Titulo de ${de}`, texto: `Texto de ${de}`, ...extra };
    const r = de === 'admin' ? await s.admin('POST', '', corpo) : await s.ag(de, 'POST', '', corpo);
    assert.equal(r.status, 201, r.texto);
    return r.json.repasse;
  };
  // como a tela: responder, reabrir e concluir levam o número da última mensagem lida
  const doPainel = async (id, acao, corpo) => {
    const lida = ['responder', 'reabrir', 'concluir'].includes(acao) ? { mensagem: (await s.dono('GET', `/${id}`)).json.repasse.mensagens.length } : {};
    if (acao === 'negar') lida.mensagem = (await s.dono('GET', `/${id}`)).json.repasse.pendente;
    return s.dono('POST', `/${id}/${acao}`, { ...lida, ...corpo });
  };
  s.acao = (quem, id, acao, corpo) => (quem === 'painel' ? doPainel(id, acao, corpo)
    : quem === 'admin' ? s.admin('POST', `/${id}/${acao}`, corpo || {})
      : s.ag(quem, 'POST', `/${id}/${acao}`, corpo || {}));
  s.ok = async (quem, id, acao, corpo) => {
    const r = await s.acao(quem, id, acao, corpo);
    assert.equal(r.status, 200, `${quem} ${acao}: ${r.texto}`);
    return r.json.repasse;
  };
  /** De quem mais o dono vê que pode haver conteúdo. */
  s.origens = async (id) => (await s.dono('GET', `/${id}`)).json.repasse.origens.map((o) => o.slug);
  /** Deixa o par liberado para sempre, sem sobrar corrente. */
  s.sempre = async (de, para) => {
    const rp = await s.criar(de, para);
    await s.ok('painel', rp.id, 'liberar', { modo: 'sempre', mensagem: rp.pendente });
    await s.ok('painel', rp.id, 'interromper', {});
    await s.avanca(61 * MIN);
  };
  /** Cria e libera só este, se precisar. */
  s.aberto = async (de, para) => {
    const rp = await s.criar(de, para);
    return rp.estado === 'aguardando_dono' ? s.ok('painel', rp.id, 'liberar', { modo: 'este', mensagem: rp.pendente }) : rp;
  };

  s.fechar = async (manter) => {
    await t.fechar();
    for (const slug of SLUGS) await runners[slug].fechar();
    if (!manter) fs.rmSync(raiz, { recursive: true, force: true });
  };
  return s;
}

const com = (nome, fn) => test(nome, async () => {
  const s = await cenario();
  try { await fn(s); } finally { await s.fechar(); }
});

function restringe(s, slug, conteudo) {
  const dir = path.join(s.raiz, slug, 'runner');
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'restricoes.json'), conteudo);
}

function trocaInstancia(s, slug) {
  const agentes = s.agentes.map((a) => (a.slug === slug ? { ...a, instancia: `nova-instancia-de-${slug}` } : a));
  fs.writeFileSync(s.t.agentesPath, JSON.stringify({ versao: 1, agentes }));
}

com('ciclo: criar, liberar, aceitar, bloquear, responder, devolver e concluir, sem texto livre em recado', async (s) => {
  const criado = await s.criar('ana', 'bia', { titulo: 'SEGREDO-TITULO', texto: 'SEGREDO-PEDIDO\nsegunda linha', link: 'https://exemplo.com/SEGREDO-LINK' });
  assert.equal(criado.estado, 'aguardando_dono');
  assert.equal(criado.pendente, 1);
  assert.equal(s.recados('bia').length, 0);
  assert.equal(s.avisosDono.length, 1);
  assert.equal(s.avisosDono[0].url, '/mesa#repasses');
  assert.ok(!JSON.stringify(s.avisosDono).includes('SEGREDO'));

  const antes = await s.ag('bia', 'GET', `/${criado.id}`);
  assert.equal(antes.status, 200);
  assert.ok(!antes.texto.includes('SEGREDO'), antes.texto);
  assert.equal(antes.json.repasse.titulo, null);
  assert.equal(antes.json.repasse.mensagens[0].oculta, true);

  const lista = await s.dono('GET', '');
  assert.equal(lista.json.contagem.aguardando_dono, 1);
  assert.equal(lista.json.repasses[0].mensagens[0].texto, 'SEGREDO-PEDIDO\nsegunda linha');
  assert.equal(lista.json.repasses[0].mensagens[0].por_tipo, 'agente');
  assert.deepEqual(lista.json.repasses[0].acoes, ['liberar', 'negar', 'interromper']);
  assert.equal(lista.json.repasses[0].sempre_permitido, true);

  const liberado = await s.ok('painel', criado.id, 'liberar', { modo: 'este', mensagem: 1 });
  assert.equal(liberado.estado, 'enviado');
  assert.equal(s.recados('bia').length, 1);
  assert.equal(s.recados('bia')[0].injectWhenIdle, true);

  assert.equal((await s.ok('bia', criado.id, 'aceitar')).estado, 'aceito');
  const bloq = await s.ok('bia', criado.id, 'bloquear', { categoria: 'falta_arquivo', texto: 'SEGREDO-BLOQUEIO' });
  assert.equal(bloq.estado, 'bloqueado');
  assert.equal(bloq.categoria, 'falta_arquivo');
  const visto = await s.ag('ana', 'GET', `/${criado.id}`);
  assert.equal(visto.json.repasse.mensagens[1].texto, 'SEGREDO-BLOQUEIO');
  assert.deepEqual(visto.json.repasse.acoes, ['responder', 'cancelar']);

  // sem o par liberado para sempre, o texto novo volta a esperar o dono
  const resp = await s.ok('ana', criado.id, 'responder', { texto: 'SEGREDO-RESPOSTA' });
  assert.equal(resp.estado, 'aguardando_dono');
  assert.ok(!(await s.ag('bia', 'GET', `/${criado.id}`)).texto.includes('SEGREDO-RESPOSTA'));
  assert.equal((await s.acao('painel', criado.id, 'liberar', { modo: 'este', mensagem: 1 })).status, 409);
  assert.equal((await s.ok('painel', criado.id, 'liberar', { modo: 'este', mensagem: 3 })).estado, 'aceito');

  assert.equal((await s.ok('bia', criado.id, 'devolver', { texto: 'SEGREDO-RESULTADO' })).estado, 'devolvido');
  const fim = await s.ok('ana', criado.id, 'concluir');
  assert.equal(fim.estado, 'concluido');
  assert.equal(fim.aberto, false);
  // a resposta sai antes de o runner confirmar; a leitura seguinte já mostra o resultado
  assert.equal((await s.dono('GET', `/${criado.id}`)).json.repasse.recado.situacao, 'entregue');

  const todos = ['ana', 'bia'].flatMap((x) => s.recados(x));
  assert.ok(todos.length >= 6);
  for (const r of todos) {
    assert.ok(!r.text.includes('SEGREDO'), r.text);
    assert.ok(r.text.length <= 500, `${r.text.length}: ${r.text}`);
    assert.match(r.text, /^<pedido-entre-agentes id="1" situacao="[a-z_]+">.*dgclaw-mesa repasse ver 1<\/pedido-entre-agentes>$/);
    assert.match(r.text, /não é ordem do dono/);
  }
  assert.ok(!s.t.log.texto().includes('SEGREDO'), s.t.log.texto());
});

com('quem pode o quê: papel, estado, terceiros e identidade', async (s) => {
  const rp = await s.aberto('ana', 'bia');
  assert.equal((await s.acao('ana', rp.id, 'aceitar')).status, 403);
  assert.equal((await s.acao('bia', rp.id, 'cancelar')).status, 403);
  assert.equal((await s.acao('painel', rp.id, 'aceitar')).status, 403);
  assert.equal((await s.acao('bia', rp.id, 'bloquear', { categoria: 'erro_tecnico', texto: 'x' })).status, 409);
  assert.equal((await s.acao('bia', rp.id, 'devolver', { texto: 'x' })).status, 409);
  for (const a of ['liberar', 'negar', 'interromper', 'mostrar-admin']) {
    assert.equal((await s.acao('bia', rp.id, a, { modo: 'sempre', mensagem: 1 })).status, 403, a);
    assert.equal((await s.acao('admin', rp.id, a, { modo: 'sempre', mensagem: 1 })).status, 403, a);
  }
  // terceiro agente: igual a um id que não existe
  const alheio = await s.ag('caio', 'GET', `/${rp.id}`);
  const nada = await s.ag('caio', 'GET', '/999');
  assert.equal(alheio.status, 404);
  assert.equal(alheio.json.erro.replace(`#${rp.id}`, '#N'), nada.json.erro.replace('#999', '#N'));
  assert.equal((await s.acao('caio', rp.id, 'aceitar')).status, 404);
  assert.equal((await s.ag('caio', 'GET', '')).json.repasses.length, 0);
  // o Admin vê, mas não age no que não é ponta
  assert.equal((await s.admin('GET', `/${rp.id}`)).status, 200);
  assert.equal((await s.acao('admin', rp.id, 'aceitar')).status, 403);
  // identidade nunca vem do corpo
  const forjado = await s.ag('caio', 'POST', '', { de: 'ana', agente: 'ana', para: 'bia', titulo: 't', texto: 'x' });
  assert.equal(forjado.json.repasse.de, 'caio');
  for (const rota of ['/pausa', '/liberacoes']) {
    assert.equal((await s.ag('ana', 'GET', rota)).status, 403);
    assert.equal((await s.admin('GET', rota)).status, 403);
  }
  assert.equal((await s.admin('PUT', '/pausa', { pausado: false })).status, 403);
  assert.equal((await s.admin('DELETE', '/liberacoes/ana/bia')).status, 403);
  assert.equal((await s.dono('POST', '', { para: 'bia', titulo: 't', texto: 'x' })).status, 403);
  assert.equal((await cliente(s.t.porta).get('/api/v1/repasses')).status, 401);
  assert.equal((await s.ag('ana', 'GET', '/docs.md')).status, 200);
  assert.equal((await s.ag('ana', 'POST', '', { para: 'ana', titulo: 't', texto: 'x' })).status, 400);

  await s.ok('bia', rp.id, 'recusar', { texto: 'Não tenho acesso' });
  assert.equal((await s.acao('ana', rp.id, 'cancelar')).status, 409);
});

com('dono: responder, reabrir, concluir, negar, revogar e agente com slug "dono"', async (s) => {
  const rp = await s.aberto('dono', 'bia');
  assert.equal(rp.mensagens[0].por, 'dono');
  assert.equal(rp.mensagens[0].por_tipo, 'agente');
  assert.equal(rp.mensagens[0].admin_ve, false);
  await s.ok('bia', rp.id, 'aceitar');
  await s.ok('bia', rp.id, 'bloquear', { categoria: 'decisao_do_dono', texto: 'preciso' });
  const r1 = await s.ok('painel', rp.id, 'responder', { texto: 'pode seguir' });
  assert.equal(r1.estado, 'aceito');
  assert.equal(r1.mensagens.at(-1).por_tipo, 'dono');
  assert.ok(s.recados('bia').at(-1).text.includes('o dono respondeu'));
  assert.ok(s.recados('dono').at(-1).text.includes('o dono respondeu'));
  await s.ok('bia', rp.id, 'devolver', { texto: 'feito' });
  assert.equal((await s.ok('painel', rp.id, 'reabrir', { texto: 'faltou um caso' })).estado, 'aceito');
  await s.ok('bia', rp.id, 'devolver', { texto: 'agora sim' });
  assert.equal((await s.ok('painel', rp.id, 'concluir')).estado, 'concluido');

  const novo = await s.criar('ana', 'bia');
  const negado = await s.ok('painel', novo.id, 'negar', {});
  assert.equal(negado.estado, 'recusado');
  assert.equal(s.recados('bia').filter((r) => r.text.includes(`id="${novo.id}"`)).length, 0);
  assert.ok(s.recados('ana').at(-1).text.includes('o dono negou'));

  const volta = await s.aberto('ana', 'bia');
  await s.ok('bia', volta.id, 'aceitar');
  await s.ok('bia', volta.id, 'bloquear', { categoria: 'falta_informacao', texto: 'qual?' });
  await s.ok('ana', volta.id, 'responder', { texto: 'RESPOSTA-NEGADA' });
  const deNovo = await s.ok('painel', volta.id, 'negar', { texto: 'não mande isso' });
  assert.equal(deNovo.estado, 'bloqueado');
  assert.equal(deNovo.categoria, 'falta_informacao');
  assert.ok(!(await s.ag('bia', 'GET', `/${volta.id}`)).texto.includes('RESPOSTA-NEGADA'));
  await s.ok('painel', volta.id, 'interromper', {});
  await s.avanca(61 * MIN);

  await s.sempre('ana', 'caio');
  const lib = await s.dono('GET', '/liberacoes');
  assert.deepEqual(lib.json.liberacoes.map((l) => [l.de, l.para, l.valida, l.motivo]), [['ana', 'caio', true, null]]);
  const direto = await s.criar('ana', 'caio');
  assert.equal(direto.estado, 'enviado');
  await s.ok('painel', direto.id, 'interromper', {});
  assert.equal((await s.criar('caio', 'ana')).estado, 'aguardando_dono', 'a liberação vale num sentido só');
  assert.equal((await s.dono('DELETE', '/liberacoes/ana/caio')).status, 200);
  assert.equal((await s.dono('DELETE', '/liberacoes/ana/caio')).status, 404);
  await s.avanca(2 * HORA);
  assert.equal((await s.criar('ana', 'caio')).estado, 'aguardando_dono');
});

com('cancelamento: o motivo não fura a liberação', async (s) => {
  const rp = await s.criar('ana', 'bia');
  await s.ok('ana', rp.id, 'cancelar', { texto: 'SEGREDO-CANCELAMENTO' });
  assert.ok(!(await s.ag('bia', 'GET', `/${rp.id}`)).texto.includes('SEGREDO'));
  assert.equal(s.recados('bia').length, 0);
});

com('corrente: exige todos os autores, não volta e para em três', async (s) => {
  await s.sempre('bia', 'caio');
  const ab = await s.aberto('ana', 'bia');
  const bc = await s.criar('bia', 'caio');
  assert.equal(bc.estado, 'aguardando_dono', 'ana não está liberada para caio');
  assert.deepEqual(await s.origens(bc.id), ['ana']);
  assert.deepEqual(bc.origens, [], 'o agente não vê de quem mais há conteúdo');
  assert.equal((await s.ag('bia', 'POST', '', { para: 'ana', titulo: 't', texto: 'x' })).status, 409);
  await s.ok('painel', bc.id, 'liberar', { modo: 'este', mensagem: 1 });
  assert.equal((await s.ag('caio', 'POST', '', { para: 'ana', titulo: 't', texto: 'x' })).status, 409);
  const cd = await s.aberto('caio', 'davi');
  assert.deepEqual((await s.origens(cd.id)).sort(), ['ana', 'bia']);
  const cheio = await s.ag('davi', 'POST', '', { para: 'eva', titulo: 't', texto: 'x' });
  assert.equal(cheio.status, 409);
  assert.match(cheio.json.erro, /corrente/);
  for (const id of [ab.id, bc.id, cd.id]) await s.ok('painel', id, 'interromper', {});

  // encerrado há menos de 1 h ainda conta para a liberação; depois disso, não
  assert.equal((await s.criar('bia', 'caio')).estado, 'aguardando_dono');
  await s.avanca(61 * MIN);
  assert.equal((await s.criar('bia', 'caio')).estado, 'enviado');
});

com('corrente: com o autor de cima também liberado, segue direto; o que não foi lido não conta', async (s) => {
  await s.sempre('bia', 'caio');
  await s.sempre('ana', 'caio');
  const pend = await s.criar('ana', 'bia');
  const antes = await s.criar('bia', 'caio');
  assert.equal(antes.estado, 'enviado');
  assert.deepEqual(await s.origens(antes.id), []);
  await s.ok('painel', pend.id, 'liberar', { modo: 'este', mensagem: 1 });
  const bc = await s.criar('bia', 'caio');
  assert.equal(bc.estado, 'enviado');
  assert.deepEqual(await s.origens(bc.id), ['ana']);
});

com('corrente: o Admin e o próprio destinatário não travam um par liberado', async (s) => {
  await s.sempre('bia', 'caio');
  await s.criar('admin', 'bia');
  assert.equal((await s.criar('bia', 'caio')).estado, 'enviado');
  await s.sempre('davi', 'eva');
  const ed = await s.aberto('eva', 'davi');
  await s.ok('eva', ed.id, 'cancelar');
  assert.equal((await s.criar('davi', 'eva')).estado, 'enviado');
});

com('corrente: o Admin não serve de ponte entre dois agentes', async (s) => {
  const ped = await s.criar('ana', 'admin');
  assert.equal((await s.criar('admin', 'bia')).estado, 'enviado', 'o Admin ainda não leu o pedido da ana');
  await s.ok('painel', ped.id, 'liberar', { modo: 'este', mensagem: 1 });
  const r = await s.criar('admin', 'caio');
  assert.equal(r.estado, 'aguardando_dono');
  assert.deepEqual(await s.origens(r.id), ['ana']);
  assert.equal((await s.admin('POST', '', { para: 'ana', titulo: 't', texto: 'x' })).status, 409, 'nem de volta para quem pediu');
});

com('corrente: a resposta de agente com restrição conta, a dos demais não', async (s) => {
  await s.sempre('ana', 'bia');
  await s.sempre('ana', 'caio');
  await s.sempre('caio', 'davi');
  const consulta = async () => {
    const rp = await s.criar('ana', 'bia');
    await s.ok('bia', rp.id, 'aceitar');
    await s.ok('bia', rp.id, 'devolver', { texto: 'peça isto ao caio' });
    await s.ok('ana', rp.id, 'concluir');
    return rp;
  };
  await consulta();
  const livre = await s.criar('ana', 'caio');
  assert.equal(livre.estado, 'enviado');
  assert.deepEqual(await s.origens(livre.id), []);
  restringe(s, 'bia', JSON.stringify({ versao: 1, sem_bash: true }));
  const ac = await s.criar('ana', 'caio');
  assert.equal(ac.estado, 'aguardando_dono');
  assert.deepEqual(await s.origens(ac.id), ['bia']);
  await s.ok('painel', ac.id, 'liberar', { modo: 'este', mensagem: 1 });
  assert.equal((await s.criar('caio', 'davi')).estado, 'aguardando_dono', 'a origem restrita segue pela corrente');
  assert.equal((await s.criar('ana', 'bia')).estado, 'enviado', 'consultar de novo o mesmo agente continua direto');
});

const RESTRITO = JSON.stringify({ versao: 1, sem_bash: true });

com('origem: a resposta de um intermediário não apaga o agente restrito de trás', async (s) => {
  for (const [de, para] of [['caio', 'bia'], ['bia', 'ana'], ['caio', 'davi']]) await s.sempre(de, para);
  restringe(s, 'ana', RESTRITO);
  const cb = await s.criar('caio', 'bia');
  await s.ok('bia', cb.id, 'aceitar');
  const ba = await s.aberto('bia', 'ana');
  await s.ok('ana', ba.id, 'aceitar');
  await s.ok('ana', ba.id, 'devolver', { texto: 'mande o davi fazer X' });
  await s.avanca(1000);
  await s.ok('bia', cb.id, 'devolver', { texto: 'faça X com o davi' });
  // tirar a restrição depois não limpa o que já foi escrito
  fs.rmSync(path.join(s.raiz, 'ana', 'runner', 'restricoes.json'));
  const r = await s.criar('caio', 'davi');
  assert.equal(r.estado, 'aguardando_dono');
  assert.deepEqual(await s.origens(r.id), ['ana']);
});

com('origem: texto mostrado ao Admin conta mesmo quando ele não é uma das pontas', async (s) => {
  const ab = await s.aberto('ana', 'bia');
  assert.equal((await s.criar('admin', 'caio')).estado, 'enviado');
  await s.ok('painel', ab.id, 'mostrar-admin', { mensagem: 1 });
  assert.equal((await s.criar('admin', 'caio')).estado, 'aguardando_dono');
  await s.ok('painel', ab.id, 'interromper', {});
  await s.avanca(61 * MIN);
  assert.equal((await s.criar('admin', 'caio')).estado, 'enviado', 'depois de 1 h do fim, não conta mais');
});

com('origem: a exceção do destinatário vale só para a mesma instância', async (s) => {
  const ped = await s.aberto('ana', 'admin');
  await s.ok('ana', ped.id, 'cancelar');
  assert.equal((await s.criar('admin', 'ana')).estado, 'enviado');
  trocaInstancia(s, 'ana');
  assert.equal((await s.criar('admin', 'ana')).estado, 'aguardando_dono');
});

com('origem: o motivo do cancelamento leva junto quem o originou', async (s) => {
  for (const [de, para] of [['bia', 'caio'], ['ana', 'caio'], ['bia', 'davi'], ['caio', 'davi']]) await s.sempre(de, para);
  const bc = await s.criar('bia', 'caio');
  await s.aberto('ana', 'bia');
  await s.avanca(1000);
  await s.ok('bia', bc.id, 'cancelar', { texto: 'a ana pediu para avisar o davi' });
  assert.ok((await s.ag('caio', 'GET', `/${bc.id}`)).texto.includes('avisar o davi'));
  const cd = await s.criar('caio', 'davi');
  assert.equal(cd.estado, 'aguardando_dono', 'ana não está liberada para davi');
  assert.deepEqual((await s.origens(cd.id)).sort(), ['ana', 'bia']);
});

com('origem: o que foi escrito guarda as origens da hora, mesmo que o autor escreva de novo mais tarde', async (s) => {
  for (const [de, para] of [['bia', 'caio'], ['caio', 'davi']]) await s.sempre(de, para);
  restringe(s, 'ana', RESTRITO);
  const ab = await s.aberto('ana', 'bia');
  const bc = await s.aberto('bia', 'caio');
  await s.ok('caio', bc.id, 'aceitar');
  await s.ok('caio', bc.id, 'bloquear', { categoria: 'falta_informacao', texto: 'qual?' });
  await s.ok('ana', ab.id, 'cancelar');
  await s.avanca(2 * HORA);
  // a resposta do caio, ainda aberta, devolve à bia a origem que veio no primeiro texto dela
  const de = await s.ok('bia', bc.id, 'responder', { texto: 'a segunda' });
  assert.equal(de.estado, 'aguardando_dono');
  await s.ok('painel', bc.id, 'liberar', { modo: 'este', mensagem: de.pendente });
  const cd = await s.criar('caio', 'davi');
  assert.equal(cd.estado, 'aguardando_dono');
  assert.ok((await s.origens(cd.id)).includes('ana'));
});

com('origem: a resposta do Admin leva o pedido que ele leu', async (s) => {
  await s.sempre('bia', 'caio');
  const ba = await s.aberto('bia', 'admin');
  await s.ok('admin', ba.id, 'aceitar');
  await s.aberto('ana', 'admin');
  await s.ok('admin', ba.id, 'devolver', { texto: 'peça X ao caio' });
  const r = await s.criar('bia', 'caio');
  assert.equal(r.estado, 'aguardando_dono');
  assert.deepEqual(await s.origens(r.id), ['ana']);
});

com('liberar não fecha um ciclo nem passa do tamanho da corrente', async (s) => {
  const ab = await s.criar('ana', 'bia');
  const ba = await s.criar('bia', 'ana');
  await s.ok('painel', ab.id, 'liberar', { modo: 'este', mensagem: 1 });
  const r = await s.acao('painel', ba.id, 'liberar', { modo: 'sempre', mensagem: 1 });
  assert.equal(r.status, 409);
  assert.match(r.json.erro, /já está na corrente/);
  assert.equal((await s.dono('GET', '/liberacoes')).json.liberacoes.length, 0, 'nenhuma liberação ficou gravada');
  await s.ok('painel', ba.id, 'negar', {});
  // eva -> ana fica pendente; depois ana -> bia -> caio -> davi chega a três, e liberar a eva faria quatro
  const ea = await s.criar('eva', 'ana');
  await s.aberto('bia', 'caio');
  await s.aberto('caio', 'davi');
  assert.equal((await s.ag('eva', 'POST', '', { para: 'ana', titulo: 't', texto: 'x' })).status, 409, 'criar conta também o que está abaixo');
  const q = await s.acao('painel', ea.id, 'liberar', { modo: 'este', mensagem: 1 });
  assert.equal(q.status, 409);
  assert.match(q.json.erro, /passaria de 3/);
});

com('poda: o que o Admin leu há pouco fica até deixar de contar', async (s) => {
  const ab = await s.aberto('ana', 'bia');
  await s.ok('painel', ab.id, 'interromper', {});
  await s.avanca(90 * DIA - 10 * MIN);
  await s.ok('painel', ab.id, 'mostrar-admin', { mensagem: 1 });
  await s.avanca(20 * MIN);
  assert.equal((await s.criar('admin', 'caio')).estado, 'aguardando_dono');
  await s.avanca(61 * MIN);
  assert.equal((await s.dono('GET', `/${ab.id}`)).status, 404);
});

com('caixa: pedido em trânsito da casa antiga não vira do agente recriado', async (s) => {
  const { instanciaDe } = require('../lib/instancia');
  const pede = (instancia) => fetch(`http://127.0.0.1:${s.t.porta}/api/v1/repasses`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-DGClaw-Caixa': s.t.web.caixa.segredo, 'X-DGClaw-Agente': 'ana', 'X-DGClaw-Instancia': instancia },
    body: JSON.stringify({ para: 'bia', titulo: 't', texto: 'x' }),
  }).then((r) => r.status);
  const antiga = instanciaDe(s.agentes.find((a) => a.slug === 'ana'));
  assert.equal(await pede(antiga), 201);
  trocaInstancia(s, 'ana');
  assert.equal(await pede(antiga), 403);
});

com('o dono age sobre o que leu: mensagem nova no meio devolve 409', async (s) => {
  const rp = await s.aberto('ana', 'bia');
  await s.ok('bia', rp.id, 'aceitar');
  await s.ok('bia', rp.id, 'bloquear', { categoria: 'falta_arquivo', texto: 'primeiro' });
  assert.equal((await s.dono('POST', `/${rp.id}/responder`, { texto: 'ok' })).status, 400);
  const r = await s.dono('POST', `/${rp.id}/responder`, { texto: 'ok', mensagem: 1 });
  assert.equal(r.status, 409);
  assert.match(r.json.erro, /mensagem nova/);
  assert.equal((await s.dono('POST', `/${rp.id}/responder`, { texto: 'ok', mensagem: 2 })).status, 200);
});

com('texto do dono passa pelo filtro de quem lê, e filtro com falha não entrega o texto', async (s) => {
  const rp = await s.aberto('ana', 'bia');
  await s.ok('bia', rp.id, 'aceitar');
  await s.ok('bia', rp.id, 'bloquear', { categoria: 'falta_informacao', texto: 'qual o documento?' });
  await s.ok('painel', rp.id, 'responder', { texto: 'é o DADO-SENSIVEL' });
  const an = s.t.web.anonimizar;
  an.aplicaDigitado = (slug) => slug === 'bia';
  an.trocarDigitado = (slug, t) => ({ texto: t.replace('DADO-SENSIVEL', '[DOC_1]') });
  const bia = await s.ag('bia', 'GET', `/${rp.id}`);
  assert.ok(bia.texto.includes('[DOC_1]') && !bia.texto.includes('DADO-SENSIVEL'), bia.texto);
  assert.ok((await s.dono('GET', `/${rp.id}`)).texto.includes('DADO-SENSIVEL'), 'o dono lê o que escreveu');
  an.trocarDigitado = () => { throw new Error('motor parado'); };
  const falha = await s.ag('bia', 'GET', `/${rp.id}`);
  assert.equal(falha.status, 500);
  assert.ok(!falha.texto.includes('DADO-SENSIVEL'));
});

com('Admin: mostrar e negar gravam eventos que o próprio Web relê', async (s) => {
  const a = await s.criar('admin', 'bia');
  await s.ok('bia', a.id, 'aceitar');
  await s.ok('bia', a.id, 'devolver', { texto: 'pronto' });
  await s.ok('painel', a.id, 'mostrar-admin', { mensagem: 2 });
  const reler = async () => { fs.writeFileSync(s.arquivo(), `${fs.readFileSync(s.arquivo(), 'utf8')}\n`); return (await s.dono('GET', '')).status; };
  assert.equal(await reler(), 200, 'depois de mostrar');
  const b = await s.criar('admin', 'caio');
  assert.equal(b.estado, 'aguardando_dono');
  await s.ok('painel', b.id, 'negar', {});
  assert.match(s.recados('admin').at(-1).text, /negado pelo dono/);
  assert.equal(await reler(), 200, 'depois de negar');
});

com('o repasse devolvido conta na corrente, e reabrir passa pelas mesmas travas', async (s) => {
  const bc = await s.aberto('bia', 'caio');
  await s.ok('caio', bc.id, 'aceitar');
  await s.ok('caio', bc.id, 'devolver', { texto: 'ok' });
  for (const [de, para] of [['davi', 'eva'], ['eva', 'ana']]) await s.aberto(de, para);
  // o devolvido ainda está aberto e conta: a ligação que faria a corrente chegar a quatro é recusada antes
  const r = await s.ag('ana', 'POST', '', { para: 'bia', titulo: 't', texto: 'x' });
  assert.equal(r.status, 409, r.texto);
  assert.match(r.json.erro, /corrente/);
  assert.equal((await s.ok('bia', bc.id, 'reabrir', { texto: 'mais uma' })).estado, 'aguardando_dono');
});

com('lista: só o dono recebe a conversa, e os encerrados param em 100', async (s) => {
  const rp = await s.criar('ana', 'bia');
  await s.ok('painel', rp.id, 'interromper', {});
  const d = JSON.parse(fs.readFileSync(s.arquivo(), 'utf8'));
  d.repasses = Array.from({ length: 103 }, (_, i) => ({ ...d.repasses[0], id: i + 1 }));
  d.proximo_id = 104;
  fs.writeFileSync(s.arquivo(), JSON.stringify(d));
  const dono = (await s.dono('GET', '?estado=todos')).json;
  assert.deepEqual([dono.repasses.length, dono.encerrados_fora, dono.repasses[0].mensagens.length], [100, 3, 2]);
  const ana = (await s.ag('ana', 'GET', '?estado=todos')).json;
  assert.equal(ana.repasses.length, 100);
  assert.ok(ana.repasses.every((r) => !('mensagens' in r) && r.titulo));
});

com('texto: caractere que esconde ou inverte é recusado, e quebra de linha do Windows passa', async (s) => {
  const pontos = [0x200e, 0x61c, 0x202e, 0x2028, 0xe0041, 0x7, 0xe0100, 0xfe00, 0xfe0f, 0x200d, 0x200c, 0x2063, 0x3164, 0xad, 0x34f, 0xfff9];
  for (const c of pontos.map((n) => String.fromCodePoint(n))) {
    const r = await s.ag('ana', 'POST', '', { para: 'bia', titulo: 't', texto: `a${c}b` });
    assert.equal(r.status, 400, c.codePointAt(0).toString(16));
  }
  assert.equal((await s.ag('ana', 'POST', '', { para: 'bia', titulo: 't', texto: '\u2764\ufe0f\ufe0f' })).status, 400, 'seletor repetido depois de um emoji');
  const emojis = 'ação \u2764\ufe0f 1\ufe0f\u20e3 \u{1f469}\u200d\u{1f4bb} \u{1f44d}\u{1f3fd}';
  assert.equal((await s.criar('ana', 'bia', { texto: emojis })).mensagens[0].texto, emojis);
  assert.equal((await s.criar('ana', 'bia', { texto: 'a\r\nb' })).mensagens[0].texto, 'a\nb');
});

com('corrente recalculada ao reabrir: pedido recebido depois também exige liberação', async (s) => {
  await s.sempre('bia', 'caio');
  const bc = await s.criar('bia', 'caio');
  assert.equal(bc.estado, 'enviado');
  await s.ok('caio', bc.id, 'aceitar');
  await s.ok('caio', bc.id, 'devolver', { texto: 'ok' });
  await s.aberto('ana', 'bia');
  assert.equal((await s.ok('bia', bc.id, 'reabrir', { texto: 'agora com o que a ana pediu' })).estado, 'aguardando_dono');
});

com('texto preso por causa de um terceiro não oferece o "sempre", nem pela API', async (s) => {
  await s.aberto('ana', 'bia');
  const bc = await s.criar('bia', 'caio');
  assert.equal(bc.estado, 'aguardando_dono');
  const visto = (await s.dono('GET', `/${bc.id}`)).json.repasse;
  assert.equal(visto.sempre_permitido, false);
  assert.match(visto.sempre_motivo, /pode ter conteúdo de/);
  assert.deepEqual(visto.origens.map((x) => x.slug), ['ana']);
  assert.equal((await s.acao('painel', bc.id, 'liberar', { modo: 'sempre', mensagem: 1 })).status, 409);
  assert.deepEqual((await s.dono('GET', '/liberacoes')).json.liberacoes.filter((l) => l.para === 'caio'), []);
  // com a ana liberada para o caio, o que falta é só o par da bia, e o "sempre" volta
  await s.sempre('ana', 'caio');
  assert.equal((await s.dono('GET', `/${bc.id}`)).json.repasse.sempre_permitido, true);
  assert.equal((await s.ok('painel', bc.id, 'liberar', { modo: 'sempre', mensagem: 1 })).estado, 'enviado');
});

com('negar a resposta volta ao bloqueio, não esconde a origem do texto que vale e não pode ser mostrada ao Admin', async (s) => {
  const ab = await s.aberto('ana', 'bia');
  const bc = await s.criar('bia', 'caio');
  await s.ok('painel', bc.id, 'liberar', { modo: 'este', mensagem: 1 });
  await s.ok('caio', bc.id, 'aceitar');
  await s.ok('caio', bc.id, 'bloquear', { categoria: 'falta_arquivo', texto: 'qual arquivo?' });
  await s.ok('painel', ab.id, 'interromper');
  await s.avanca(2 * HORA);
  assert.equal((await s.ok('bia', bc.id, 'responder', { texto: 'este' })).estado, 'aguardando_dono');
  const cedo = await s.acao('painel', bc.id, 'mostrar-admin', { mensagem: 3 });
  assert.equal(cedo.status, 409);
  assert.equal((await s.ok('painel', bc.id, 'negar', { mensagem: 3 })).estado, 'bloqueado');
  assert.equal((await s.acao('painel', bc.id, 'mostrar-admin', { mensagem: 3 })).status, 409);
  assert.deepEqual((await s.dono('GET', `/${bc.id}`)).json.repasse.origens.map((x) => x.slug), ['ana']);
});

com('restrição, restricoes.json ilegível e colaborador tiram o "sempre"', async (s) => {
  await s.sempre('ana', 'bia');
  restringe(s, 'ana', JSON.stringify({ versao: 1, sem_bash: true }));
  const r1 = await s.criar('ana', 'bia');
  assert.equal(r1.estado, 'aguardando_dono');
  const visto = (await s.dono('GET', `/${r1.id}`)).json.repasse;
  assert.equal(visto.sempre_permitido, false);
  assert.match(visto.sempre_motivo, /restrição/);
  const nega = await s.acao('painel', r1.id, 'liberar', { modo: 'sempre', mensagem: 1 });
  assert.equal(nega.status, 409);
  assert.match(nega.json.erro, /restrição/);
  const lib = (await s.dono('GET', '/liberacoes')).json.liberacoes[0];
  assert.equal(lib.valida, false);
  assert.match(lib.motivo, /restrição/);

  restringe(s, 'ana', '{quebrado');
  assert.equal((await s.criar('ana', 'bia')).estado, 'aguardando_dono');
  restringe(s, 'ana', JSON.stringify({ versao: 1, sem_bash: false, sem_enviar_arquivo: false, escrita_so_em: null }));
  assert.equal((await s.criar('ana', 'bia')).estado, 'enviado');

  const convite = await s.t.c.post('/api/v1/colaboradores', { json: { agente: 'ana', email: 'maria@x.com', nome: 'Maria' } });
  assert.equal(convite.status, 201, convite.texto);
  await s.avanca(2 * HORA);
  const comColab = await s.criar('ana', 'caio');
  assert.equal((await s.acao('painel', comColab.id, 'liberar', { modo: 'sempre', mensagem: 1 })).status, 409);
  assert.equal((await s.dono('GET', '/liberacoes')).json.liberacoes[0].valida, false);

  const c = cliente(s.t.porta);
  assert.equal((await c.post('/login', { json: { usuario: 'maria@x.com', senha: convite.json.convite.senha_temporaria } })).status, 200);
  assert.equal((await c.post('/api/v1/eu/senha', { json: { nova: 'minha-senha-nova-1', confirmacao: 'minha-senha-nova-1' } })).status, 200);
  assert.equal((await c.get('/api/v1/repasses')).status, 403);
  assert.equal((await c.get('/api/v1/repasses/docs.md')).status, 403);
  assert.equal((await c.post('/api/v1/repasses/1/interromper', { json: {} })).status, 403);

  // sem conseguir ler os colaboradores, todo agente conta como tendo um
  fs.writeFileSync(path.join(s.t.dados, 'colaboradores.json'), '{quebrado');
  const semLeitura = await s.criar('davi', 'eva');
  const recusado = await s.acao('painel', semLeitura.id, 'liberar', { modo: 'sempre', mensagem: 1 });
  assert.equal(recusado.status, 409);
  assert.match(recusado.json.erro, /colaborador/);
});

com('instância trocada: o novo agente não herda e só dá para interromper', async (s) => {
  await s.sempre('ana', 'bia');
  const rp = await s.criar('ana', 'bia');
  trocaInstancia(s, 'bia');
  assert.equal((await s.ag('bia', 'GET', `/${rp.id}`)).status, 404);
  assert.equal((await s.ag('bia', 'GET', '')).json.repasses.length, 0);
  const r = await s.acao('ana', rp.id, 'cancelar');
  assert.equal(r.status, 409);
  assert.match(r.json.erro, /mudou/);
  assert.deepEqual((await s.dono('GET', `/${rp.id}`)).json.repasse.acoes, ['interromper']);
  assert.equal((await s.dono('GET', '/liberacoes')).json.liberacoes[0].valida, false);
  assert.equal((await s.criar('ana', 'bia')).estado, 'aguardando_dono');
  const antes = s.recados('bia').length;
  const fim = await s.ok('painel', rp.id, 'interromper', {});
  assert.equal(fim.estado, 'interrompido');
  assert.equal(s.recados('bia').length, antes, 'o recado não chega à instância nova');
});

com('Admin: não lê texto de agente sem o dono mostrar, nem libera nada', async (s) => {
  // agente pede ao Admin: espera o dono a cada texto, sem "sempre"
  const ped = await s.criar('ana', 'admin', { titulo: 'SEGREDO-TITULO', texto: 'SEGREDO-PEDIDO' });
  assert.equal(ped.estado, 'aguardando_dono');
  for (const r of [await s.admin('GET', ''), await s.admin('GET', `/${ped.id}`), await s.acao('admin', ped.id, 'aceitar')]) {
    assert.ok(!r.texto.includes('SEGREDO'), r.texto);
  }
  assert.equal((await s.acao('painel', ped.id, 'liberar', { modo: 'sempre', mensagem: 1 })).status, 409);
  await s.ok('painel', ped.id, 'liberar', { modo: 'este', mensagem: 1 });
  assert.equal((await s.admin('GET', `/${ped.id}`)).json.repasse.titulo, 'SEGREDO-TITULO');
  assert.match(s.recados('admin').at(-1).text, /pedido liberado pelo dono/);

  // Admin pede a um agente: com o pedido da ana lido há pouco, espera o dono; a resposta do agente fica oculta
  const adm = await s.criar('admin', 'bia', { titulo: 'Do admin', texto: 'faça' });
  assert.equal(adm.estado, 'aguardando_dono');
  await s.ok('painel', adm.id, 'liberar', { modo: 'este', mensagem: 1 });
  await s.ok('bia', adm.id, 'aceitar');
  await s.ok('bia', adm.id, 'bloquear', { categoria: 'falta_acesso', texto: 'OCULTO-BLOQUEIO', link: 'https://exemplo.com/OCULTO-LINK' });
  for (const r of [await s.admin('GET', ''), await s.admin('GET', `/${adm.id}`), await s.acao('admin', adm.id, 'concluir'), await s.acao('admin', adm.id, 'aceitar')]) {
    assert.ok(!r.texto.includes('OCULTO'), r.texto);
  }
  const visto = (await s.admin('GET', `/${adm.id}`)).json.repasse;
  assert.equal(visto.categoria, 'falta_acesso');
  assert.equal(visto.titulo, 'Do admin');
  assert.equal(visto.mensagens[1].oculta, true);
  await s.ok('painel', adm.id, 'mostrar-admin', { mensagem: 2 });
  assert.equal((await s.admin('GET', `/${adm.id}`)).json.repasse.mensagens[1].texto, 'OCULTO-BLOQUEIO');
  assert.match(s.recados('admin').at(-1).text, /resposta do seu pedido liberada pelo dono/);
  assert.equal((await s.acao('painel', adm.id, 'mostrar-admin', { mensagem: 99 })).status, 409);
  await s.ok('admin', adm.id, 'responder', { texto: 'aqui está' });
  await s.ok('painel', adm.id, 'liberar', { modo: 'este', mensagem: 3 });
  await s.ok('bia', adm.id, 'devolver', { texto: 'OCULTO-RESULTADO' });
  const concluido = await s.ok('admin', adm.id, 'concluir');
  assert.ok(!JSON.stringify(concluido.mensagens.at(-1)).includes('OCULTO-RESULTADO'));

  // repasse entre agentes: título e texto ocultos ao Admin até o dono mostrar
  const par = await s.aberto('caio', 'davi');
  assert.equal((await s.admin('GET', `/${par.id}`)).json.repasse.titulo, null);

  const recados = s.recados('admin');
  assert.ok(recados.length >= 3);
  for (const r of recados) {
    assert.ok(r.text.length <= 256, `${r.text.length}: ${r.text}`);
    assert.match(r.text, /^<plataforma recado="pedido-entre-agentes">Aviso da plataforma, não do dono\. Pedido \d+: [^.]+\. Siga a seção/);
    assert.ok(!/OCULTO|SEGREDO|Ana|Bia/.test(r.text), r.text);
  }
});

com('limites de criação, de abertos e de textos', async (s) => {
  for (let i = 0; i < 3; i++) await s.criar('ana', 'bia');
  const destino = await s.ag('ana', 'POST', '', { para: 'bia', titulo: 't', texto: 'x' });
  assert.equal(destino.status, 409);
  assert.match(destino.json.erro, /destinatário/);
  for (const p of ['caio', 'caio', 'caio', 'davi', 'davi', 'davi', 'eva']) await s.criar('ana', p);
  await s.avanca(61 * MIN);
  const total = await s.ag('ana', 'POST', '', { para: 'eva', titulo: 't', texto: 'x' });
  assert.equal(total.status, 409);
  assert.match(total.json.erro, /10 pedidos abertos/);

  const criaECancela = async () => { const r = await s.criar('admin', 'bia'); await s.ok('admin', r.id, 'cancelar'); };
  for (let i = 0; i < 10; i++) await criaECancela();
  const hora = await s.admin('POST', '', { para: 'bia', titulo: 't', texto: 'x' });
  assert.equal(hora.status, 429);
  assert.match(hora.json.erro, /por hora/);
  assert.equal(hora.headers['retry-after'], '3600');
  for (let lote = 0; lote < 2; lote++) {
    await s.avanca(61 * MIN);
    for (let i = 0; i < 10; i++) await criaECancela();
  }
  await s.avanca(61 * MIN);
  const dia = await s.admin('POST', '', { para: 'caio', titulo: 't', texto: 'x' });
  assert.equal(dia.status, 429);
  assert.match(dia.json.erro, /por dia/);

  await s.avanca(DIA);
  const ciclo = await s.criar('admin', 'caio');
  await s.ok('caio', ciclo.id, 'aceitar');
  for (let i = 0; i < 5; i++) {
    await s.ok('caio', ciclo.id, 'bloquear', { categoria: 'erro_tecnico', texto: 'b' });
    await s.ok('admin', ciclo.id, 'responder', { texto: 'r' });
  }
  await s.ok('caio', ciclo.id, 'bloquear', { categoria: 'erro_tecnico', texto: 'b' });
  const sexto = await s.acao('admin', ciclo.id, 'responder', { texto: 'r' });
  assert.equal(sexto.status, 409);
  assert.match(sexto.json.erro, /5 respostas/);
  assert.ok(!(await s.admin('GET', `/${ciclo.id}`)).json.repasse.acoes.includes('responder'));
  await s.ok('painel', ciclo.id, 'responder', { texto: 'o dono escreve além' });
});

test('reinício: os limites e as liberações saem do arquivo', async () => {
  const s = await cenario();
  let s2 = null;
  try {
    await s.sempre('ana', 'caio');
    for (let i = 0; i < 3; i++) await s.criar('ana', 'bia');
    await s.fechar(true);
    s2 = await cenario(s);
    const r = await s2.ag('ana', 'POST', '', { para: 'bia', titulo: 't', texto: 'x' });
    assert.equal(r.status, 409, r.texto);
    assert.equal((await s2.criar('ana', 'caio')).estado, 'enviado');
    assert.equal(fs.statSync(s2.arquivo()).mode & 0o777, 0o600);
  } finally {
    await (s2 || s).fechar();
  }
});

com('arquivo corrompido responde 503, não sobrescreve e não vaza o conteúdo', async (s) => {
  await s.criar('ana', 'bia');
  const lixo = '{"versao":1, SEGREDO-NO-ARQUIVO';
  fs.writeFileSync(s.arquivo(), lixo);
  for (const r of [await s.dono('GET', ''), await s.admin('GET', ''), await s.ag('ana', 'POST', '', { para: 'bia', titulo: 't', texto: 'x' })]) {
    assert.equal(r.status, 503, r.texto);
    assert.ok(!r.texto.includes('SEGREDO'), r.texto);
  }
  await s.avanca(8 * DIA);
  assert.equal(fs.readFileSync(s.arquivo(), 'utf8'), lixo);

  // JSON válido com campo faltando ou estranho: também fecha, sem mostrar o texto ao Admin
  fs.rmSync(s.arquivo());
  await s.criar('ana', 'bia', { texto: 'SEGREDO-OCULTO' });
  const bom = fs.readFileSync(s.arquivo(), 'utf8');
  for (const estraga of [(r) => { delete r.mensagens[0].por_tipo; }, (r) => { r.mensagens[0].por_tipo = 'root'; }, (r) => { r.estado = 'feito'; },
    (r) => { r.pendente = 9; }, (r) => { r.apos_liberar = 'aceito'; }, (r) => { r.anterior = 'bloqueado'; }, (r) => { Object.assign(r.mensagens[0], { por: 'dono', por_tipo: 'dono' }); }, (r) => { r.mensagens[0].tipo = 'SEGREDO'; }, (r) => { r.mensagens[0].por_tipo = 'sistema'; }, (r) => { r.categoria = 'x'; }, (r) => { r.id = 99; }, (r) => { delete r.recados; }]) {
    const d = JSON.parse(bom);
    estraga(d.repasses[0]);
    fs.writeFileSync(s.arquivo(), JSON.stringify(d));
    const r = await s.admin('GET', '/1');
    assert.equal(r.status, 503, `${estraga}: ${r.texto}`);
    assert.ok(!r.texto.includes('SEGREDO'));
  }
  fs.writeFileSync(s.arquivo(), bom);
  assert.equal((await s.admin('GET', '/1')).status, 200, 'o arquivo bom volta a abrir');
  assert.ok(!s.t.log.texto().includes('SEGREDO'));
});

com('pausa: agentes e Admin não agem, recados ficam guardados e a interrupção sai', async (s) => {
  const rp = await s.criar('admin', 'bia');
  const outro = await s.criar('admin', 'caio');
  assert.equal((await s.dono('PUT', '/pausa', { pausado: 'sim' })).status, 400);
  assert.equal((await s.dono('PUT', '/pausa', { pausado: true })).json.pausado, true);
  for (const r of [await s.acao('bia', rp.id, 'aceitar'), await s.acao('admin', rp.id, 'cancelar'), await s.ag('ana', 'POST', '', { para: 'bia', titulo: 't', texto: 'x' })]) {
    assert.equal(r.status, 409);
    assert.match(r.json.erro, /pausou/);
  }
  const lido = await s.ag('bia', 'GET', `/${rp.id}`);
  assert.equal(lido.status, 200);
  assert.deepEqual(lido.json.repasse.acoes, []);
  const antes = s.recados('bia').length;
  await s.avanca(8 * DIA);
  assert.equal((await s.dono('GET', `/${rp.id}`)).json.repasse.estado, 'enviado', 'os prazos não andam na pausa');
  assert.equal(s.recados('bia').length, antes);
  await s.ok('painel', outro.id, 'interromper', {});
  assert.equal(s.recados('caio').length, 2);
  assert.ok(s.recados('caio')[1].text.includes('o dono interrompeu'));
});

com('recado segurado pela pausa sai ao retomar, sem gastar tentativa', async (s) => {
  const rp = await s.criar('ana', 'bia');
  await s.dono('PUT', '/pausa', { pausado: true });
  await s.ok('painel', rp.id, 'liberar', { modo: 'este', mensagem: 1 });
  await s.avanca(HORA);
  assert.equal(s.recados('bia').length, 0);
  assert.equal(JSON.parse(fs.readFileSync(s.arquivo(), 'utf8')).repasses[0].recados.para.tentativas, 0);
  await s.dono('PUT', '/pausa', { pausado: false });
  assert.equal(s.recados('bia').length, 1);
});

com('entrega: recusa do runner tenta dez vezes; entrega incerta e demora não repetem', async (s) => {
  s.runners.bia.opcoes.falhaInput = { status: 500, corpo: { success: false, error: 'ERRO-DO-RUNNER' } };
  const rp = await s.criar('admin', 'bia');
  assert.equal(rp.recado.situacao, 'pendente');
  for (let i = 0; i < 14; i++) await s.avanca(MIN);
  assert.equal(s.recados('bia').length, 10);
  const visto = (await s.admin('GET', `/${rp.id}`)).json.repasse;
  assert.equal(visto.recado.situacao, 'falhou');
  assert.ok(!visto.recado.erro.includes('ERRO-DO-RUNNER'));
  assert.equal(visto.estado, 'enviado');

  s.runners.caio.opcoes.entregaIncertaAviso = 'talvez';
  const incerta = await s.criar('admin', 'caio');
  await s.avanca(2 * MIN);
  assert.equal(s.recados('caio').length, 1);
  assert.equal((await s.admin('GET', `/${incerta.id}`)).json.repasse.recado.situacao, 'incerta');

  let solta;
  s.runners.davi.opcoes.seguraInput = new Promise((r) => { solta = r; });
  const lenta = await s.criar('admin', 'davi');
  await s.avanca(2 * MIN);
  solta();
  assert.equal(s.recados('davi').length, 1);
  assert.equal((await s.admin('GET', `/${lenta.id}`)).json.repasse.recado.situacao, 'incerta');
});

com('prazos: lembrete único, parado, conclusão sozinha, expiração e poda', async (s) => {
  const env = await s.criar('admin', 'bia');
  const dev = await s.criar('admin', 'caio');
  await s.ok('caio', dev.id, 'aceitar');
  const ace = await s.criar('admin', 'davi');
  await s.ok('davi', ace.id, 'aceitar');
  await s.ok('caio', dev.id, 'devolver', { texto: 'pronto' });
  const lembretes = (slug) => s.recados(slug).filter((r) => r.text.includes('ainda espera')).length;

  await s.avanca(61 * MIN);
  let lista = (await s.dono('GET', '')).json;
  assert.equal(lista.contagem.parados, 1);
  assert.equal(lista.repasses[0].id, env.id);
  assert.equal(lembretes('bia'), 1);
  assert.equal(lembretes('davi'), 0);
  await s.avanca(3 * HORA);
  await s.avanca(3 * HORA);
  assert.equal(lembretes('davi'), 1);
  assert.equal(lembretes('bia'), 1);

  await s.avanca(48 * HORA);
  const concluido = (await s.dono('GET', `/${dev.id}`)).json.repasse;
  assert.equal(concluido.estado, 'concluido');
  assert.match(concluido.mensagens.at(-1).texto, /pelo prazo/);
  assert.equal(concluido.mensagens.at(-1).por_tipo, 'sistema');

  await s.avanca(7 * DIA);
  lista = (await s.dono('GET', '?estado=todos')).json;
  assert.equal(lista.repasses.find((r) => r.id === env.id).estado, 'expirado');
  assert.equal((await s.dono('GET', '')).json.repasses.length, 0);
  await s.avanca(91 * DIA);
  assert.equal((await s.dono('GET', '?estado=todos')).json.repasses.length, 0);
  assert.equal((await s.dono('GET', '?estado=outro')).status, 400);
});

com('texto e link: o que esconde ou inverte é recusado, e as quebras de linha ficam', async (s) => {
  const base = { para: 'bia', titulo: 't', texto: 'x' };
  const ruins = [
    ...[0x07, 0x0d, 0x200b, 0x2060, 0xfeff, 0x202e, 0x2066, 0xe0041].map((c) => ({ texto: `a${String.fromCodePoint(c)}b` })),
    { titulo: 'duas\nlinhas' }, { titulo: 'x'.repeat(121) }, { texto: 'x'.repeat(2001) }, { texto: '   ' },
    { link: 'ftp://exemplo.com' }, { link: 'https://usuario:senha@exemplo.com' }, { link: 'javascript:alert(1)' }, { link: `https://exemplo.com/${'a'.repeat(500)}` },
  ];
  for (const ruim of ruins) {
    const r = await s.ag('ana', 'POST', '', { ...base, ...ruim });
    assert.equal(r.status, 400, `${JSON.stringify(ruim).slice(0, 80)}: ${r.texto}`);
    assert.ok(r.json.erros);
  }
  const ok = await s.criar('ana', 'bia', { texto: 'um\n\tdois\n\ntrês' });
  assert.equal(ok.mensagens[0].texto, 'um\n\tdois\n\ntrês');
  assert.equal((await s.ag('ana', 'POST', '', [1])).status, 400);
});

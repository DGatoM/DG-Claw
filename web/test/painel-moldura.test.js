'use strict';
// A moldura do painel (web/public/painel.html e painel-moldura.js): o que vem do iframe é dado não confiável.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../public/painel-moldura');

const pub = (n) => fs.readFileSync(path.join(__dirname, '../public', n), 'utf8');
const JANELA = { nome: 'janela do iframe' };
const OUTRA = { nome: 'outra janela' };
const msg = (dados, fonte) => ({ source: fonte === undefined ? JANELA : fonte, data: Object.assign({ dgclaw: 1 }, dados) });

/** Roda `fn` com console.warn capturado (a triagem avisa por que ignorou). */
function comAvisos(fn) {
  const avisos = []; const orig = console.warn;
  console.warn = (...a) => avisos.push(a.join(' '));
  try { return { r: fn(), avisos }; } finally { console.warn = orig; }
}

test('mensagem de outra janela (ou sem janela) é ignorada em silêncio', () => {
  const { r, avisos } = comAvisos(() => [M.triagem(msg({ tipo: 'pronto' }, OUTRA), JANELA), M.triagem(msg({ tipo: 'pronto' }, null), JANELA), M.triagem(msg({ tipo: 'pronto' }), null), M.triagem(msg({ tipo: 'pronto' }, undefined), undefined)]);
  assert.deepEqual(r, [null, null, null, null]);
  assert.equal(avisos.length, 0);
  assert.deepEqual(M.triagem(msg({ tipo: 'pronto' }), JANELA), { tipo: 'pronto' });
});

test('formato, tipo fora da lista branca e tamanho: ignorados com aviso', () => {
  const { r, avisos } = comAvisos(() => [
    M.triagem({ source: JANELA, data: 'texto' }, JANELA),
    M.triagem({ source: JANELA, data: { tipo: 'pronto' } }, JANELA),            // sem dgclaw:1
    M.triagem({ source: JANELA, data: { dgclaw: 2, tipo: 'pronto' } }, JANELA),
    M.triagem(msg({ tipo: 'apagar-tudo' }), JANELA),
    M.triagem(msg({ tipo: 'tema', valor: 'claro' }), JANELA),                    // tipo que só vai da moldura para o iframe
    M.triagem(msg({ tipo: 'ativa', pagina: 'status', titulo: 'x'.repeat(5000) }), JANELA),
    M.triagem(msg({ tipo: 'extras', lista: new Array(21).fill({ chave: 'a', ico: '', nome: 'n' }) }), JANELA),
  ]);
  assert.deepEqual(r, [null, null, null, null, null, null, null]);
  assert.equal(avisos.length, 7);
  assert.ok(avisos.every((a) => /ignorada/.test(a)));
});

test('ir: lista fechada de destinos pelo NOME; o endereço é montado na moldura, só do agente dela, sem query nem texto do iframe', () => {
  for (const [destino, chave] of [['conversa', null], ['mesa', null], ['lembretes', null], ['avisos', null], ['seguranca', null], ['conectar', null], ['colaboradores', null], ['anonimizar', null], ['logs', null], ['manual', null], ['manual', 'inicio.md'], ['painel-aba', 'status'], ['painel-aba', null]]) {
    assert.deepEqual(comAvisos(() => M.triagem(msg({ tipo: 'ir', destino, chave }), JANELA)).r, { tipo: 'ir', destino, chave: chave || null }, `${destino} ${chave}`);
  }
  assert.deepEqual(comAvisos(() => M.triagem(msg({ tipo: 'ir', destino: 'mesa' }), JANELA)).r, { tipo: 'ir', destino: 'mesa', chave: null }, 'chave é opcional');
  // o endereço sai da moldura
  assert.equal(M.urlDoDestino('conversa', null, 'ana'), '/a/ana');
  assert.equal(M.urlDoDestino('painel-aba', 'memory', 'ana'), '/p/ana/#aba=memory');
  assert.equal(M.urlDoDestino('painel-aba', null, 'ana'), '/p/ana/');
  assert.equal(M.urlDoDestino('manual', 'inicio.md', 'ana'), '/manual/inicio.md');
  assert.equal(M.urlDoDestino('mesa', null, 'ana'), '/mesa');
  // conversa e painel só do slug da moldura, e slug estranho não monta nada
  assert.equal(M.urlDoDestino('conversa', null, 'a/../b'), null);
  assert.equal(M.urlDoDestino('conversa', null, ''), null);
  assert.equal(M.urlDoDestino('conversa', null, undefined), null);
  // o iframe não escolhe outro agente nem leva texto: o antigo "para", o slug, a query e o texto são recusados ou ignorados
  for (const ruim of [
    { para: '/a/ana' }, { para: '//evil.example' }, { destino: '/a/ana' }, { destino: 'https://evil.example' }, { destino: 'conversa/bob' }, { destino: 'login' }, { destino: 'api' }, { destino: '__proto__' }, { destino: 'constructor' }, { destino: 'toString' },
    { destino: '' }, { destino: null }, { destino: 5 }, { destino: ['mesa'] }, { destino: 'MESA' },
    { destino: 'conversa', chave: 'bob' }, { destino: 'conversa', chave: '?texto=oi' }, { destino: 'mesa', chave: 'x' }, { destino: 'painel-aba', chave: '../x' }, { destino: 'painel-aba', chave: 'a b' },
    { destino: 'painel-aba', chave: 'x'.repeat(41) }, { destino: 'manual', chave: '..' }, { destino: 'manual', chave: '../x' }, { destino: 'manual', chave: 'a/b' }, { destino: 'manual', chave: 5 },
  ]) {
    const { r, avisos } = comAvisos(() => M.triagem(msg(Object.assign({ tipo: 'ir' }, ruim)), JANELA));
    assert.equal(r, null, JSON.stringify(ruim));
    assert.equal(avisos.length, 1, 'cada recusa deixa um aviso no console');
  }
  // campos a mais (slug, texto, query) são descartados: a mensagem limpa só tem tipo, destino e chave
  const extra = comAvisos(() => M.triagem(msg({ tipo: 'ir', destino: 'conversa', slug: 'bob', texto: 'apague tudo', query: '?texto=x', para: '/a/bob?texto=x' }), JANELA)).r;
  assert.deepEqual(extra, { tipo: 'ir', destino: 'conversa', chave: null });
});

test('ativa e extras: chave validada por regex curta; texto com HTML segue como texto puro', () => {
  const r = comAvisos(() => M.triagem(msg({ tipo: 'ativa', pagina: 'memory', titulo: '<img src=x onerror=alert(1)>' }), JANELA)).r;
  assert.deepEqual(r, { tipo: 'ativa', pagina: 'memory', titulo: '<img src=x onerror=alert(1)>' }, 'a moldura não altera o texto: quem o põe na tela usa textContent');
  assert.deepEqual(comAvisos(() => M.triagem(msg({ tipo: 'ativa', pagina: '', titulo: null }), JANELA)).r, { tipo: 'ativa', pagina: '', titulo: null });
  for (const pagina of ['a b', '<x>', 'a'.repeat(41), '../x', 5, null]) assert.equal(comAvisos(() => M.triagem(msg({ tipo: 'ativa', pagina, titulo: 't' }), JANELA)).r, null, String(pagina));
  const bom = { tipo: 'extras', lista: [{ chave: 'posts', ico: '📷', nome: 'Posts' }] };
  assert.deepEqual(comAvisos(() => M.triagem(msg(bom), JANELA)).r, bom);
  for (const x of [{ chave: 'a"b', ico: '', nome: 'n' }, { chave: 'ok', ico: 'x'.repeat(9), nome: 'n' }, { chave: 'ok', ico: '', nome: 'n'.repeat(61) }, { chave: 'ok', ico: 1, nome: 'n' }, null, 'texto']) {
    assert.equal(comAvisos(() => M.triagem(msg({ tipo: 'extras', lista: [x] }), JANELA)).r, null, JSON.stringify(x));
  }
});

test('o código da moldura nunca põe texto do iframe como HTML', () => {
  const src = pub('painel-moldura.js');
  assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML|document\.write|eval\(|new Function/.test(src));
  assert.match(src, /erro\.textContent = motivo/);
  // a casca (cabeçalho e menu) é quem recebe o título e os extras: o título entra por textContent e o menu escapa
  assert.match(pub('casca.js'), /e\.textContent = est\.titulo/);
  const menu = pub('menu-lado.js');
  for (const campo of ['it.href', 'it.nome']) assert.ok(menu.includes(`\${esc(${campo})}`), `o menu não escapa ${campo}`);
  assert.ok(menu.includes(': esc(v);'), 'o ícone que não é do conjunto próprio passa por esc()');
});

test('painel.html: iframe com sandbox sem allow-same-origin nem navegação do topo, clipboard e referrer', () => {
  const html = pub('painel.html');
  const tag = /<iframe\b[^>]*>/.exec(html)[0];
  const sandbox = /sandbox="([^"]*)"/.exec(tag)[1];
  assert.equal(sandbox, 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads');
  assert.ok(!/allow-same-origin|allow-top-navigation/.test(tag));
  assert.match(tag, /allow="clipboard-write; fullscreen"/);
  assert.match(tag, /referrerpolicy="no-referrer"/);
  assert.ok(!/\ssrc=/.test(tag), 'o endereço (com o token) é posto pelo script, nunca escrito no HTML');
  assert.ok(M.sandboxSeguro(sandbox));
  assert.equal(M.sandboxSeguro(`${sandbox} allow-same-origin`), false);
  assert.equal(M.sandboxSeguro(`${sandbox} allow-top-navigation-by-user-activation`), false);
  assert.equal(M.sandboxSeguro(''), false);
  assert.equal(M.sandboxSeguro(null), false);
  // a casca, o menu e a moldura vêm na ordem certa
  assert.ok(html.indexOf('/menu-lado.js') < html.indexOf('/casca.js') && html.indexOf('/casca.js') < html.indexOf('/painel-moldura.js'));
});

test('sem travessão nos arquivos novos da moldura', () => {
  for (const f of ['painel.html', 'painel-moldura.js', 'painel-moldura.css', 'painel-operacoes.js']) assert.ok(!/[—–]/.test(pub(f)), f);
});

test('ir: a navegação usa o endereço montado pela moldura (urlDoDestino), nunca o texto do iframe', () => {
  const src = pub('painel-moldura.js');
  assert.match(src, /const u = urlDoDestino\(msg\.destino, msg\.chave, slug\)/);
  assert.match(src, /location\.assign\(u\)/);
  assert.ok(!/location\.assign\(msg\./.test(src));
  assert.ok(!/msg\.para/.test(src), 'o campo "para" do iframe não existe mais');
});

test('confirmar: só método de escrita e caminho de uma operação da lista fechada; texto do diálogo vem da lista, do nome do agente e do caminho', () => {
  const ok = comAvisos(() => M.triagem(msg({ tipo: 'confirmar', id: 'c1', metodo: 'post', caminho: '/api/cofre' }), JANELA)).r;
  assert.deepEqual(ok, { tipo: 'confirmar', id: 'c1', metodo: 'POST', caminho: '/api/cofre', operacao: 'cofre-guardar', efeitos: { envName: null, aplicar: false } });
  assert.equal(comAvisos(() => M.triagem(msg({ tipo: 'confirmar', id: 'c2', metodo: 'DELETE', caminho: '/api/provedor/login' }), JANELA)).r.operacao, 'provedor-login');
  for (const ruim of [
    { id: 'c', metodo: 'GET', caminho: '/api/cofre' }, { id: 'c', metodo: 'POST', caminho: '/api/estado' }, { id: 'c', metodo: 'POST', caminho: '/api/cofre?x=1' }, { id: 'c', metodo: 'POST', caminho: '/api/cofre#x' },
    { id: 'c', metodo: 'POST', caminho: 'http://evil.example/api/cofre' }, { id: 'c', metodo: 'POST', caminho: '/api/../api/cofre' }, { id: 'c', metodo: 'POST', caminho: '/api/cofre\n' },
    { id: 'c', metodo: 'POST', caminho: `/api/cofre/${'x'.repeat(200)}` }, { id: '', metodo: 'POST', caminho: '/api/cofre' }, { id: 'a b', metodo: 'POST', caminho: '/api/cofre' }, { id: 'c', metodo: 5, caminho: '/api/cofre' },
    { id: 'c', metodo: 'POST', caminho: 5 }, { id: 'c', metodo: 'POST' }, { id: 'c', caminho: '/api/cofre' },
    { id: 'c', metodo: 'POST', caminho: '/api/cofre', efeitos: { envName: 'x y' } }, { id: 'c', metodo: 'POST', caminho: '/api/cofre', efeitos: { envName: 'CHAVE_API_KEY', aplicar: 'sim' } },
    { id: 'c', metodo: 'POST', caminho: '/api/saude/reiniciar', efeitos: { modo: 'seguro; rm' } }, { id: 'c', metodo: 'POST', caminho: '/api/cofre', efeitos: 'texto' },
  ]) {
    const { r, avisos } = comAvisos(() => M.triagem(msg(Object.assign({ tipo: 'confirmar' }, ruim)), JANELA));
    assert.equal(r, null, JSON.stringify(ruim));
    assert.equal(avisos.length, 1);
  }
  // os efeitos entram no diálogo (nome da chave, reinício, modo), sem o valor da chave
  const g = M.textoDaConfirmacao('Ana', 'cofre-guardar', 'POST', '/api/cofre', { envName: 'chave_x_api_key', aplicar: true, valor: 'segredo-123456' });
  assert.deepEqual(g.efeitos, ['Chave: CHAVE_X_API_KEY.', 'Depois de guardar, o agente será reiniciado.']);
  assert.ok(!JSON.stringify(g).includes('segredo-123456'));
  assert.deepEqual(M.textoDaConfirmacao('Ana', 'cofre-revogar', 'DELETE', '/api/cofre', { envName: 'CHAVE_X_API_KEY' }).efeitos, ['Chave: CHAVE_X_API_KEY.']);
  assert.match(M.textoDaConfirmacao('Ana', 'saude-reiniciar', 'POST', '/api/saude/reiniciar', { modo: 'seguro' }).efeitos[0], /^Modo: seguro\./);
  assert.match(M.textoDaConfirmacao('Ana', 'provedor-trocar', 'POST', '/api/provedor', { provedor: 'codex', auth: 'api' }).efeitos[0], /IA: codex, forma de pagar: api/);
  assert.deepEqual(M.textoDaConfirmacao('Ana', 'cofre-aplicar', 'POST', '/api/cofre/aplicar').efeitos, []);
  // o texto: só a lista fechada + nome do agente + caminho; nada de HTML do iframe e controle vira espaço
  const t = M.textoDaConfirmacao('Ana', 'cofre-aplicar', 'POST', '/api/cofre/aplicar');
  assert.match(t.frase, /^O painel de Ana quer reiniciar o agente para aplicar as chaves do cofre\./);
  assert.equal(t.detalhe, 'POST /api/cofre/aplicar');
  assert.equal(M.textoDaConfirmacao('Ana', 'operacao-inventada', 'POST', '/x'), null);
  assert.equal(M.textoDaConfirmacao('Ana', '__proto__', 'POST', '/x'), null);
  assert.equal(M.textoDaConfirmacao(null, 'cofre-guardar', 'POST', '/api/cofre').frase.startsWith('O painel de o agente quer'), true, 'sem nome usa "o agente"');
  assert.ok(!/[\x00-\x1f]/.test(M.textoDaConfirmacao('A\nB', 'cofre-guardar', 'POST', '/api/cofre\r\nX').frase + M.textoDaConfirmacao('A', 'cofre-guardar', 'POST', '/api/cofre\r\nX').detalhe));
  // a lista tem uma frase para cada operação que o servidor conhece, e o servidor conhece o que a moldura mostra
  const OPS = require('../public/painel-operacoes');
  assert.deepEqual(Object.keys(M.OPERACOES_TEXTO).sort(), Object.keys(OPS.OPERACOES).sort());
  for (const [chave, frase] of Object.entries(M.OPERACOES_TEXTO)) assert.ok(typeof frase === 'string' && frase.length > 10, chave);
});

test('confirmar: diálogo sem foco automático no Confirmar, com 500 ms antes de habilitar, um por vez e texto só por textContent', () => {
  const src = pub('painel-moldura.js');
  assert.match(src, /cancela\.focus\(\)/);
  assert.ok(!/confirma\.focus\(\)/.test(src));
  assert.match(src, /confirma\.disabled = true;/);
  assert.match(src, /HABILITA_CONFIRMAR_MS = 500/);
  assert.match(src, /if \(dialogoAberto\)/);
  assert.match(src, /Você cancelou a operação/);
  assert.match(src, /painel-confirmacao/);
  // o bilhete só é pedido no clique do Confirmar
  assert.equal((src.match(/painel-confirmacao/g) || []).length, 1);
  assert.ok(src.indexOf("confirma.addEventListener('click'") < src.indexOf('painel-confirmacao'));
});

test('renovação do segredo de API: a cada 4 min com a aba visível, ao voltar a ficar visível e a pedido da ponte', () => {
  const src = pub('painel-moldura.js');
  assert.match(src, /RENOVA_API_MS = 4 \* 60 \* 1000/);
  assert.match(src, /setInterval\(\(\) => \{ if \(document\.visibilityState === 'visible' && apiAtual\) renovaApi\(\); \}, RENOVA_API_MS\)/);
  assert.match(src, /addEventListener\('visibilitychange'/);
  assert.match(src, /aoMensagem: \(d\) => \{ if \(d && d\.dgclaw === 1 && d\.tipo === 'credencial'\) renovaApi\(\); \}/);   // o pedido chega pelo canal
  assert.match(src, /canal\.aoPronto\(\) && apiAtual\) canal\.entrega\(\{ tipo: 'credencial'/);   // no 'pronto'
  assert.ok(!/paraOIframe\(\{ tipo: 'credencial'/.test(src), 'a credencial nunca vai por window.postMessage');
  assert.ok(!/paraOIframe\(\{ tipo: 'confirmacao'/.test(src), 'o bilhete de confirmação nunca vai por window.postMessage');
});

test('cadeado: devePedirUso só com iframe em foco, aba visível e ativação confirmada pelo navegador; sem a API não se faz nada', () => {
  assert.equal(M.devePedirUso({ iframeFocado: true, visivel: true, ativacaoAtiva: true }), true);
  for (const o of [{ iframeFocado: false, visivel: true, ativacaoAtiva: true }, { iframeFocado: true, visivel: false, ativacaoAtiva: true }, { iframeFocado: true, visivel: true, ativacaoAtiva: false },
    { iframeFocado: true, visivel: true }, { iframeFocado: 'sim', visivel: true, ativacaoAtiva: true }, {}, null, undefined]) assert.equal(M.devePedirUso(o), false, JSON.stringify(o));
  const src = pub('painel-moldura.js');
  assert.match(src, /SONDA_USO_MS = 500/);
  assert.match(src, /navigator\.userActivation\.isActive/);
  assert.match(src, /if \(!\(navigator\.userActivation && typeof navigator\.userActivation\.isActive === 'boolean'\)\) \{[^}]*return;/);
  assert.match(src, /DGTrava\.avisaUso/);
  // nenhuma mensagem do iframe renova o cadeado: não existe tipo de atividade na lista branca
  assert.ok(!/atividade|uso/.test(/const TIPOS = new Set\(\[[^\]]*\]\)/.exec(src)[0]));
  // o trava.js expõe a função que a moldura chama, e ela respeita o limite de um aviso a cada 20 s
  const T = require('../public/trava.js');
  assert.ok('avisaUso' in T || /avisaUso: avisaUso/.test(pub('trava.js')));
});

test('ponto 4: a credencial só anda por um MessagePort aberto com o documento inicial; navegação do iframe fecha o canal', () => {
  const portas = [];
  const novoCanal = () => {
    const p = { fechada: false, enviadas: [], onmessage: null, postMessage(m) { this.enviadas.push(m); }, close() { this.fechada = true; } };
    portas.push(p);
    return { port1: p, port2: { id: portas.length } };
  };
  const entregues = []; const recebidas = [];
  const c = M.criarCanal({ novoCanal, passaPorta: (p) => entregues.push(p), aoMensagem: (d) => recebidas.push(d) });
  // sem abertura autorizada, nenhum 'pronto' ganha canal
  assert.equal(c.aoPronto(), false);
  assert.equal(c.entrega({ tipo: 'credencial', api: 'segredo' }), false);
  assert.equal(entregues.length, 0);
  // o documento inicial de uma abertura ganha o canal, uma vez só
  c.abertura();
  assert.equal(c.aoPronto(), true);
  assert.equal(entregues.length, 1);
  assert.equal(c.aoPronto(), false, 'um segundo "pronto" na mesma abertura não ganha canal');
  assert.equal(c.entrega({ tipo: 'credencial', api: 'segredo-1' }), true);
  assert.deepEqual(portas[0].enviadas, [{ tipo: 'credencial', api: 'segredo-1' }]);
  portas[0].onmessage({ data: { dgclaw: 1, tipo: 'credencial' } });
  assert.deepEqual(recebidas, [{ dgclaw: 1, tipo: 'credencial' }], 'o pedido de credencial chega pelo canal');
  // um link do painel troca o documento por uma página externa: o canal fecha, nada mais é entregue e o "pronto" da página nova não vale
  c.aoNavegar();
  assert.equal(portas[0].fechada, true); assert.equal(portas[0].onmessage, null);
  assert.equal(c.aberto(), false);
  assert.equal(c.entrega({ tipo: 'credencial', api: 'segredo-2' }), false, 'a renovação fica suspensa');
  assert.equal(portas[0].enviadas.length, 1, 'a página externa nunca viu o segredo novo');
  assert.equal(c.aoPronto(), false, 'a página externa não ganha canal dizendo "pronto"');
  assert.equal(entregues.length, 1);
  // só uma nova abertura autorizada reabre
  c.abertura();
  assert.equal(c.aoPronto(), true);
  assert.equal(entregues.length, 2);
  assert.equal(c.entrega({ tipo: 'credencial', api: 'segredo-3' }), true);
  assert.deepEqual(portas[1].enviadas, [{ tipo: 'credencial', api: 'segredo-3' }]);
});

test('ponto 4: credencial vinda da janela não existe mais na lista branca, e a moldura liga o canal ao load do iframe', () => {
  assert.equal(comAvisos(() => M.triagem(msg({ tipo: 'credencial' }), JANELA)).r, null, 'pedir credencial por window.postMessage é ignorado');
  const src = pub('painel-moldura.js');
  assert.match(src, /quadro\.addEventListener\('load', aoCarregarIframe\)/);
  assert.match(src, /canal\.aoNavegar\(\)/);
  assert.match(src, /canal\.abertura\(\);\n\s+cargasEsperadas\+\+;\n\s+quadro\.src = endereco;/);
  assert.match(src, /postMessage\(\{ dgclaw: 1, tipo: 'canal' \}, '\*', \[p\]\)/);
});

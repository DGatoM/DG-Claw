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
  assert.deepEqual(M.triagem(msg({ tipo: 'pronto' }), JANELA), { tipo: 'pronto', nonce: null }, 'sem nonce, o pronto passa mas não abre canal');
  assert.deepEqual(M.triagem(msg({ tipo: 'pronto', nonce: 'a'.repeat(32) }), JANELA), { tipo: 'pronto', nonce: 'a'.repeat(32) });
  for (const ruim of ['curto', 'x'.repeat(65), 'tem espaço no meio ok!', 5, {}]) assert.equal(M.triagem(msg({ tipo: 'pronto', nonce: ruim }), JANELA).nonce, null, String(ruim));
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

test('ponto 3 (r6): iniciar e cancelar o login têm frases próprias, e o cancelamento diz que interrompe a tentativa em andamento', () => {
  const OPS = require('../public/painel-operacoes');
  assert.equal(OPS.classificar('POST', '/api/provedor/login'), 'provedor-login');
  assert.equal(OPS.classificar('DELETE', '/api/provedor/login'), 'provedor-login-cancelar');
  assert.equal(OPS.classificar('DELETE', '/api/provedor/login/codigo'), null, 'DELETE no código não vira "enviar código"');
  assert.equal(OPS.naoPrevista('DELETE', '/api/provedor/login/codigo'), true);
  assert.equal(OPS.naoPrevista('PUT', '/api/provedor/login'), true);
  assert.equal(OPS.naoPrevista('POST', '/api/provedor/login/codigo'), false);
  assert.equal(OPS.naoPrevista('GET', '/api/provedor/login/codigo'), false);
  assert.equal(OPS.naoPrevista('POST', '/api/sessoes'), false);
  const ini = M.textoDaConfirmacao('Ana', 'provedor-login', 'POST', '/api/provedor/login');
  const can = M.textoDaConfirmacao('Ana', 'provedor-login-cancelar', 'DELETE', '/api/provedor/login');
  assert.match(ini.frase, /quer iniciar o login da conta de IA do agente/);
  assert.ok(!/cancelar/.test(ini.frase));
  assert.match(can.frase, /quer cancelar o login da conta de IA do agente, interrompendo a tentativa em andamento/);
  assert.notEqual(ini.frase, can.frase);
});

test('confirmar: só método de escrita e caminho de uma operação da lista fechada; texto do diálogo vem da lista, do nome do agente e do caminho', () => {
  const ok = comAvisos(() => M.triagem(msg({ tipo: 'confirmar', id: 'c1', metodo: 'post', caminho: '/api/cofre', efeitos: { envName: 'chave_x_api_key', valor: true } }), JANELA)).r;
  assert.deepEqual(ok, { tipo: 'confirmar', id: 'c1', metodo: 'POST', caminho: '/api/cofre', operacao: 'cofre-guardar', efeitos: { envName: 'CHAVE_X_API_KEY', valor: true, provedor: null, aplicar: false, avisar: false } });
  assert.equal(comAvisos(() => M.triagem(msg({ tipo: 'confirmar', id: 'c2', metodo: 'DELETE', caminho: '/api/provedor/login' }), JANELA)).r.operacao, 'provedor-login-cancelar');
  assert.equal(comAvisos(() => M.triagem(msg({ tipo: 'confirmar', id: 'c2', metodo: 'POST', caminho: '/api/provedor/login' }), JANELA)).r.operacao, 'provedor-login', 'controle positivo: iniciar segue como era');
  assert.equal(comAvisos(() => M.triagem(msg({ tipo: 'confirmar', id: 'c3', metodo: 'POST', caminho: '/api/provedor/login/codigo', efeitos: { codigo: true } }), JANELA)).r.operacao, 'provedor-codigo');
  for (const ruim of [
    { id: 'c', metodo: 'GET', caminho: '/api/cofre' }, { id: 'c', metodo: 'POST', caminho: '/api/estado' }, { id: 'c', metodo: 'POST', caminho: '/api/cofre?x=1' }, { id: 'c', metodo: 'POST', caminho: '/api/cofre#x' },
    { id: 'c', metodo: 'POST', caminho: 'http://evil.example/api/cofre' }, { id: 'c', metodo: 'POST', caminho: '/api/../api/cofre' }, { id: 'c', metodo: 'POST', caminho: '/api/cofre\n' },
    { id: 'c', metodo: 'POST', caminho: `/api/cofre/${'x'.repeat(200)}` }, { id: '', metodo: 'POST', caminho: '/api/cofre' }, { id: 'a b', metodo: 'POST', caminho: '/api/cofre' }, { id: 'c', metodo: 5, caminho: '/api/cofre' },
    { id: 'c', metodo: 'POST', caminho: 5 }, { id: 'c', metodo: 'POST' }, { id: 'c', caminho: '/api/cofre' },
    { id: 'c', metodo: 'POST', caminho: '/api/cofre', efeitos: { envName: 'x y' } }, { id: 'c', metodo: 'POST', caminho: '/api/cofre', efeitos: { envName: 'CHAVE_API_KEY', aplicar: 'sim' } },
    { id: 'c', metodo: 'POST', caminho: '/api/saude/reiniciar', efeitos: { modo: 'seguro; rm' } }, { id: 'c', metodo: 'POST', caminho: '/api/cofre', efeitos: 'texto' }, { id: 'c', metodo: 'POST', caminho: '/api/cofre', efeitos: { envName: 'CHAVE_API_KEY', valor: false } },
    { id: 'c', metodo: 'POST', caminho: '/api/cofre' },
  ]) {
    const { r, avisos } = comAvisos(() => M.triagem(msg(Object.assign({ tipo: 'confirmar' }, ruim)), JANELA));
    assert.equal(r, null, JSON.stringify(ruim));
    assert.equal(avisos.length, 1);
  }
  // os efeitos entram no diálogo (nome da chave, reinício, modo), sem o valor da chave
  const g = M.textoDaConfirmacao('Ana', 'cofre-guardar', 'POST', '/api/cofre', { envName: 'chave_x_api_key', aplicar: true, valor: true });
  assert.match(g.efeitos.join(' '), /Chave: CHAVE_X_API_KEY\..*valor digitado no painel.*Depois de guardar, o agente será reiniciado\./);
  assert.match(M.textoDaConfirmacao('Ana', 'cofre-guardar', 'POST', '/api/cofre', { envName: 'X_API_KEY', valor: true, avisar: true }).efeitos.join(' '), /quatro últimos caracteres/);
  assert.match(M.textoDaConfirmacao('Ana', 'cofre-guardar', 'POST', '/api/cofre', { envName: 'X_API_KEY', valor: true }).efeitos.join(' '), /O agente não será reiniciado agora\./);
  assert.match(M.textoDaConfirmacao('Ana', 'cofre-revogar', 'DELETE', '/api/cofre', { envName: 'CHAVE_X_API_KEY' }).efeitos[0], /^Chave: CHAVE_X_API_KEY\./);
  assert.match(M.textoDaConfirmacao('Ana', 'saude-reiniciar', 'POST', '/api/saude/reiniciar', { modo: 'seguro' }).efeitos[0], /^Modo: seguro\./);
  assert.match(M.textoDaConfirmacao('Ana', 'provedor-trocar', 'POST', '/api/provedor', { provedor: 'codex', auth: 'api', modelo: 'gpt-6.2-sol', chave: false }).efeitos[0], /IA: codex, forma de pagar: api, modelo: gpt-6\.2-sol/);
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
  assert.equal((src.match(/'\/painel-confirmacao'/g) || []).length, 1);
  assert.ok(src.indexOf("confirma.addEventListener('click'") < src.indexOf("'/painel-confirmacao'"));
  assert.match(src, /prova: tokenAtual/, 'o pedido leva o token da abertura corrente');
});

test('renovação do segredo de API: a cada 4 min com a aba visível, ao voltar a ficar visível e a pedido da ponte', () => {
  const src = pub('painel-moldura.js');
  assert.match(src, /RENOVA_API_MS = 4 \* 60 \* 1000/);
  assert.match(src, /setInterval\(\(\) => \{ if \(!reabreSePerto\(\) && document\.visibilityState === 'visible' && apiAtual\) renovaApi\(\); \}, RENOVA_API_MS\)/);
  assert.match(src, /addEventListener\('visibilitychange'/);
  assert.match(src, /aoMensagem: \(d\) => \{ if \(d && d\.dgclaw === 1 && d\.tipo === 'credencial'\) renovaApi\(\); \}/);   // o pedido chega pelo canal
  assert.match(src, /canal\.aoPronto\(msg\.nonce, ev\.ports\) && apiAtual\) canal\.entrega\(\{ tipo: 'credencial'/);   // no 'pronto'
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

test('ponto 4: a credencial só anda pela porta que veio junto com o nonce da abertura (exatamente uma); navegação ou nova abertura fecha o canal; todo envio leva dgclaw:1', () => {
  const nova = () => ({ fechada: false, enviadas: [], onmessage: null, postMessage(m) { this.enviadas.push(m); }, close() { this.fechada = true; } });
  const recebidas = []; let fechou = 0;
  const N1 = 'a1'.repeat(16); const N2 = 'b2'.repeat(16);
  const c = M.criarCanal({ aoMensagem: (d) => recebidas.push(d), aoFechar: () => { fechou++; } });
  const p0 = nova();
  // sem abertura autorizada, nenhum 'pronto' ganha canal (e a porta que veio é fechada)
  assert.equal(c.aoPronto(N1, [p0]), false);
  assert.equal(p0.fechada, true, 'a porta de quem não tinha direito é fechada');
  assert.equal(c.entrega({ tipo: 'credencial', api: 'segredo' }), false);
  // o documento inicial da abertura ganha o canal, uma vez só, e só com o nonce certo e uma porta
  c.abertura(N1);
  const errada = nova(); const semNonce = nova();
  assert.equal(c.aoPronto(N2, [errada]), false, 'nonce de outra abertura');
  assert.equal(c.aoPronto(null, [semNonce]), false, 'sem nonce');
  assert.equal(c.aoPronto(undefined, [nova()]), false);
  assert.equal(c.aberto(), false, 'o pronto errado não abriu canal');
  const { r: semPorta, avisos } = comAvisos(() => [c.aoPronto(N1, []), c.aoPronto(N1), c.aoPronto(N1, [nova(), nova()]), c.aoPronto(N1, [{ sem: 'postMessage' }])]);
  assert.deepEqual(semPorta, [false, false, false, false], 'sem porta, com duas ou com algo que não é porta: nada abre');
  assert.equal(avisos.length, 4);
  assert.match(avisos[0], /0 porta/);
  assert.match(avisos[2], /2 porta/);
  const p1 = nova();
  assert.equal(c.aoPronto(N1, [p1]), true, 'controle positivo: nonce certo e uma porta');
  assert.equal(c.aoPronto(N1, [nova()]), false, 'um segundo "pronto" na mesma abertura não ganha canal, nem com o nonce certo');
  assert.equal(c.entrega({ tipo: 'credencial', api: 'segredo-1' }), true);
  assert.deepEqual(p1.enviadas, [{ dgclaw: 1, tipo: 'credencial', api: 'segredo-1' }], 'o envio leva dgclaw:1, posto pelo canal');
  p1.onmessage({ data: { dgclaw: 1, tipo: 'credencial' } });
  assert.deepEqual(recebidas, [{ dgclaw: 1, tipo: 'credencial' }], 'o pedido de credencial chega pelo canal');
  // um link do painel troca o documento por uma página externa: o canal fecha, nada mais é entregue e o "pronto" da página nova não vale
  const gerAntes = c.geracao();
  c.aoNavegar();
  assert.equal(p1.fechada, true); assert.equal(p1.onmessage, null);
  assert.equal(c.aberto(), false);
  assert.ok(c.geracao() > gerAntes, 'a geração mudou');
  assert.ok(fechou >= 1, 'o diálogo aberto é avisado para cancelar');
  assert.equal(c.entrega({ tipo: 'credencial', api: 'segredo-2' }), false, 'a renovação fica suspensa');
  assert.equal(p1.enviadas.length, 1, 'a página externa nunca viu o segredo novo');
  assert.equal(c.aoPronto(N1, [nova()]), false, 'a página externa não ganha canal repetindo o nonce');
  // só uma nova abertura autorizada reabre, com o nonce novo
  c.abertura(N2);
  assert.equal(c.aoPronto(N1, [nova()]), false, 'o nonce velho não vale mais');
  const p2 = nova();
  assert.equal(c.aoPronto(N2, [p2]), true);
  assert.equal(c.entrega({ tipo: 'credencial', api: 'segredo-3' }), true);
  assert.deepEqual(p2.enviadas, [{ dgclaw: 1, tipo: 'credencial', api: 'segredo-3' }]);
  // a resposta de uma confirmação pedida na geração antiga não é entregue à geração nova
  const gerVelha = c.geracao();
  c.abertura(N1);
  const p3 = nova();
  assert.equal(c.aoPronto(N1, [p3]), true);
  assert.equal(c.entrega({ tipo: 'confirmacao', id: 'c1', bilhete: 'b' }, gerVelha), false, 'bilhete da geração antiga não chega ao documento novo');
  assert.equal(p3.enviadas.length, 0);
  assert.equal(c.entrega({ tipo: 'confirmacao', id: 'c2', bilhete: 'b' }, c.geracao()), true, 'controle positivo: mesma geração entrega');
});

test('ponto 4: credencial vinda da janela não existe mais na lista branca, e a moldura liga o canal ao load do iframe', () => {
  assert.equal(comAvisos(() => M.triagem(msg({ tipo: 'credencial' }), JANELA)).r, null, 'pedir credencial por window.postMessage é ignorado');
  const src = pub('painel-moldura.js');
  assert.match(src, /quadro\.addEventListener\('load', aoCarregarIframe\)/);
  assert.match(src, /canal\.aoNavegar\(\)/);
  assert.match(src, /canal\.abertura\(a\.nonce\);\n\s+tokenAtual = a\.token;\n\s+expiraAbertura = a\.expira;\n\s+cargasEsperadas\+\+;\n\s+quadro\.src = a\.endereco;/);
  assert.match(src, /'dgnonce=' \+ nonce/);
  assert.match(src, /crypto\.getRandomValues\(bytes\)/);
  assert.match(src, /aoFechar: \(\) => \{ if \(cancelaDialogo\) cancelaDialogo\(\); \}/, 'trocar de abertura cancela o diálogo aberto');
  assert.match(src, /const ger = canal\.geracao\(\)/);
  assert.ok(!/tipo: 'canal'/.test(src) && !/passaPorta/.test(src), "a moldura não cria nem entrega porta: responde pela que veio no 'pronto'");
});

test('triagem não serializa nem percorre o objeto recebido: tipo primeiro, só os campos previstos, com limites', () => {
  // referências compartilhadas: pequeno na transferência, exponencial se serializado
  let bomba = {};
  for (let i = 0; i < 45; i++) bomba = { a: bomba, b: bomba };
  let leituras = 0;
  const comGetter = (base) => Object.defineProperty(base, 'espiao', { enumerable: true, get() { leituras++; return 1; } });
  const stringifyOriginal = JSON.stringify;
  const chamadasStringify = [];
  JSON.stringify = function (...a) { chamadasStringify.push(1); return stringifyOriginal.apply(this, a); };
  const ini = Date.now();
  let r;
  try {
    r = comAvisos(() => [
      M.triagem(msg({ tipo: 'ativa', pagina: 'status', titulo: 'Status', extra: bomba }), JANELA),
      M.triagem(msg({ tipo: 'extras', lista: [{ chave: 'posts', ico: 'x', nome: 'Posts', outra: bomba }], depois: bomba }), JANELA),
      M.triagem(msg({ tipo: 'confirmar', id: 'c1-abc', metodo: 'POST', caminho: '/api/cofre/aplicar', efeitos: { envName: null, aplicar: true, intruso: bomba } }), JANELA),
      M.triagem(msg({ tipo: 'ir', destino: 'mesa', chave: null, intruso: bomba }), JANELA),
      M.triagem(msg({ tipo: 'pronto', nonce: 'a'.repeat(32), intruso: bomba }), JANELA),
      M.triagem(msg({ tipo: 'expirou', intruso: bomba }), JANELA),
      M.triagem(comGetter(msg({ tipo: 'ativa', pagina: 'status', titulo: 'x' })), JANELA),
      M.triagem(msg({ tipo: 'extras', lista: new Array(50_000_000) }), JANELA),
      M.triagem(msg({ tipo: 'confirmar', id: 'c1-abc', metodo: 'POST', caminho: '/api/cofre/aplicar', efeitos: new Array(50_000_000) }), JANELA),
      M.triagem(msg({ tipo: 'ativa', pagina: 'status', titulo: 'x'.repeat(50_000_000) }), JANELA),
      M.triagem(msg({ tipo: bomba }), JANELA),
    ]);
  } finally { JSON.stringify = stringifyOriginal; }
  assert.ok(Date.now() - ini < 1000, 'nenhuma mensagem gastou tempo percorrendo o objeto');
  assert.equal(chamadasStringify.length, 0, 'JSON.stringify não é chamado sobre a mensagem recebida');
  const [ativa, extras, confirmar, ir, pronto, expirou, getter, listaGrande, efeitosGrandes, tituloGrande, tipoBomba] = r.r;
  assert.deepEqual(ativa, { tipo: 'ativa', pagina: 'status', titulo: 'Status' }, 'controle positivo: o campo que não é da mensagem some');
  assert.deepEqual(extras, { tipo: 'extras', lista: [{ chave: 'posts', ico: 'x', nome: 'Posts' }] });
  assert.deepEqual(confirmar, { tipo: 'confirmar', id: 'c1-abc', metodo: 'POST', caminho: '/api/cofre/aplicar', operacao: 'cofre-aplicar', efeitos: {} });
  assert.deepEqual(ir, { tipo: 'ir', destino: 'mesa', chave: null });
  assert.deepEqual(pronto, { tipo: 'pronto', nonce: 'a'.repeat(32) });
  assert.deepEqual(expirou, { tipo: 'expirou' });
  assert.equal(leituras, 0, 'o getter de um campo que a mensagem não prevê nunca é lido');
  assert.equal(getter.titulo, 'x');
  assert.equal(listaGrande, null, 'lista de itens maior que o limite é recusada sem percorrer');
  assert.equal(efeitosGrandes, null, 'efeitos que não são um objeto simples são recusados');
  assert.equal(tituloGrande, null, 'título acima do limite é recusado');
  assert.equal(tipoBomba, null, 'tipo que não é texto é recusado antes de qualquer outro campo');
  assert.equal(r.avisos.length, 4);
});

test('ponto 4 (r6): tipo que não é texto é recusado com mensagem fixa, sem converter o valor em texto', () => {
  let bomba = {};
  for (let i = 0; i < 45; i++) bomba = [bomba, bomba];
  const ini = Date.now();
  const r = comAvisos(() => [M.triagem(msg({ tipo: bomba }), JANELA), M.triagem(msg({ tipo: { toString() { throw new Error('não podia converter'); } } }), JANELA), M.triagem(msg({ tipo: 'nada' }), JANELA)]);
  assert.ok(Date.now() - ini < 1000);
  assert.deepEqual(r.r, [null, null, null]);
  assert.equal(r.avisos[0], 'painel: mensagem do iframe ignorada, o tipo não é um texto.');
  assert.match(r.avisos[2], /o tipo "nada" não é aceito/, 'controle positivo: tipo texto fora da lista segue com a mensagem de antes');
  assert.ok(!/String\(tipo\)/.test(pub('painel-moldura.js')));
});

test('ponto 1 (r6): o iframe abre SEMPRE a página inicial do painel; do link só a aba, e o nonce nunca vai a outro documento', () => {
  const N = 'ab'.repeat(16);
  assert.equal(M.enderecoInicial('tok.mac', '#aba=tela', N), '/pv/tok.mac/#aba=tela&dgnonce=' + N, 'controle positivo: link com aba abre a página inicial com a aba no fragmento');
  assert.equal(M.enderecoInicial('tok.mac', '', N), '/pv/tok.mac/#dgnonce=' + N);
  assert.equal(M.enderecoInicial('tok.mac', '#', N), '/pv/tok.mac/#dgnonce=' + N);
  for (const ruim of ['#aba=../vnc.html', '#aba=a/b', '#aba=' + 'a'.repeat(41), '#x=1&aba=tela']) {
    assert.equal(M.enderecoInicial('tok.mac', ruim, N), '/pv/tok.mac/#dgnonce=' + N, ruim);
  }
  // o caminho do link (/p/<agente>/vnc.html ou outro) não entra: o código da moldura nem o lê para montar o endereço
  const src = pub('painel-moldura.js');
  const trecho = /async function enderecoDoPainel\(\) \{[\s\S]*?\n  \}\n/.exec(src)[0];
  assert.ok(!/location\.pathname|location\.search/.test(trecho), 'enderecoDoPainel não usa o caminho nem a busca do link');
  assert.match(trecho, /enderecoInicial\(d\.token, location\.hash, nonce\)/);
});

test('ponto 6 (r6): perto do prazo (ou depois dele, ao voltar de uma aba suspensa) a moldura pede uma abertura nova', () => {
  const MARGEM = 5 * 60 * 1000;
  const expiraS = 1_000_000;
  const em = (msAntes) => expiraS * 1000 - msAntes;
  assert.equal(M.devePedirAberturaNova(expiraS, em(6 * 60 * 1000), MARGEM), false, 'controle: a 6 min do prazo ainda não');
  assert.equal(M.devePedirAberturaNova(expiraS, em(4 * 60 * 1000), MARGEM), true, 'a 4 min do prazo reabre');
  assert.equal(M.devePedirAberturaNova(expiraS, em(-60 * 60 * 1000), MARGEM), true, 'depois do prazo (aba suspensa) reabre');
  assert.equal(M.devePedirAberturaNova(null, em(-1), MARGEM), false, 'sem expira conhecido não faz nada');
  const src = pub('painel-moldura.js');
  assert.match(src, /expiraAbertura = a\.expira/);
  assert.match(src, /function reabreSePerto\(\)[\s\S]*?abre\(\);/, 'reusa o caminho de abertura que já existe');
  assert.match(src, /!reabreSePerto\(\) && document\.visibilityState === 'visible' && apiAtual/, 'no relógio de 4 min');
  assert.match(src, /visibilityState === 'visible' && !reabreSePerto\(\) && apiAtual/, 'ao voltar de aba suspensa');
});

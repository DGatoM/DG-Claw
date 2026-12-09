'use strict';
// A tela da gravação à prova de queda: as partes puras (gravacao-puro.js, trava.js) e a ligação delas no conversa.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const G = require('../public/gravacao-puro');
const T = require('../public/trava');

const PUBLICO = path.join(__dirname, '..', 'public');
const le = (n) => fs.readFileSync(path.join(PUBLICO, n), 'utf8');

test('a faixa diz quantos minutos: segundos abaixo de 1 min, minutos arredondados acima', () => {
  assert.equal(G.rotuloDuracao(40), '40 s');
  assert.equal(G.rotuloDuracao(60), '1 min');
  assert.equal(G.rotuloDuracao(12 * 60 + 20), '12 min');
  assert.equal(G.rotuloDuracao(14 * 60 + 40), '15 min');
  assert.equal(G.rotuloDuracao(undefined), '0 s');
  assert.equal(G.textoFaixa({ pedacos: 720 }, 1), 'Recuperar áudio de 12 min? A gravação foi interrompida e ficou guardada neste aparelho.');
  assert.match(G.textoFaixa({ pedacos: 120 }, 3), /mais 2 depois desta/);
  const enviando = G.textoFaixa({ pedacos: 300, estado: 'enviando' }, 1);
  assert.match(enviando, /Este áudio de 5 min pode já ter sido enviado\. Recuperar mesmo assim\?/);
  assert.equal(G.textoLacuna(150), 'falta um trecho no meio; vou recuperar só até 3 min');
  for (const t of [G.textoFaixa({ pedacos: 9 }, 1), enviando, G.textoLacuna(30)]) assert.doesNotMatch(t, /[—–]/);
});

test('clienteIdDaGravacao: grav-<gid> inteiro, dentro das regras do cliente_id do /send (8 a 64, letras, números, - e _)', () => {
  assert.equal(G.clienteIdDaGravacao('tela-1700000000000-abcd1234'), 'grav-tela-1700000000000-abcd1234');
  assert.equal(G.clienteIdDaGravacao('x'.repeat(59)), 'grav-' + 'x'.repeat(59), 'o limite é 64 contando o prefixo');
  assert.equal(G.clienteIdDaGravacao('x'.repeat(60)), null, 'passou de 64: não vale');
  assert.equal(G.clienteIdDaGravacao('com espaço'), null);
  assert.equal(G.clienteIdDaGravacao(undefined), null);
  // o gid que a tela gera (novoClienteId) cabe com folga
  const gerado = 'tela-' + Date.now() + '-' + Math.random().toString(16).slice(2, 10);
  assert.ok(G.clienteIdDaGravacao(gerado));
  assert.equal(G.PREFIXO_RECUPERADO, '(áudio recuperado após o app fechar) ');
});

test('gravacoesRecuperaveis: só o aparelho, sem a gravação desta página nem a que espera ser enviada, e adia a recente', () => {
  const agora = 10_000_000;
  const local = [
    { gid: 'a', pedacos: 130, mime: 'audio/webm', iniciadaEm: 1000, em: agora - 800000 },
    { gid: 'e', pedacos: 20, mime: 'audio/mp4', iniciadaEm: 500, em: agora - 600000, estado: 'enviando' },
    { gid: 'f', pedacos: 20, mime: 'audio/mp4', iniciadaEm: 600, em: agora - 10000 },    // mexida há 10 s: outra janela
    { gid: 'g', pedacos: 20, iniciadaEm: 700, em: agora - 60000 },                       // mexida há 60 s: ainda recente
    { gid: 'atual', pedacos: 10, iniciadaEm: 800, em: agora - 800000 },
    { gid: 'uso', pedacos: 10, iniciadaEm: 900, em: agora - 800000 },
    { gid: 'vazia', pedacos: 0, iniciadaEm: 950, em: agora - 800000 },
  ];
  const r = G.gravacoesRecuperaveis({ local, gidAtual: 'atual', gidsEmUso: ['uso'], agora });
  assert.deepEqual(r.itens.map((x) => x.gid), ['e', 'a'], 'da mais antiga para a mais nova');
  assert.equal(r.itens[0].estado, 'enviando');
  assert.equal(r.voltarEmMs, 30000, 'a primeira recente vence o prazo de 90 s em 30 s: a tela confere de novo nessa hora');
  assert.equal(G.gravacoesRecuperaveis({ local: [], agora }).voltarEmMs, null);
  assert.deepEqual(G.gravacoesRecuperaveis({ local: undefined, agora }).itens, []);
  const venceu = G.gravacoesRecuperaveis({ local: [{ gid: 'f', pedacos: 20, em: agora - 91000 }], agora });
  assert.deepEqual(venceu.itens.map((x) => x.gid), ['f']); assert.equal(venceu.voltarEmMs, null);
});

test('prefixoContiguo: usa só os pedaços de 0 até o primeiro buraco e avisa da lacuna', () => {
  const par = (i) => ({ i, blob: 'b' + i });
  const inteiro = G.prefixoContiguo([par(2), par(0), par(1)]);
  assert.deepEqual(inteiro.blobs, ['b0', 'b1', 'b2']); assert.equal(inteiro.lacuna, false); assert.equal(inteiro.usados, 3);
  const buraco = G.prefixoContiguo([par(0), par(1), par(3), par(4)]);
  assert.deepEqual(buraco.blobs, ['b0', 'b1']); assert.equal(buraco.lacuna, true); assert.equal(buraco.usados, 2); assert.equal(buraco.total, 4);
  const semOZero = G.prefixoContiguo([par(1), par(2)]);
  assert.equal(semOZero.usados, 0, 'sem o primeiro pedaço (cabeçalho) não há áudio'); assert.equal(semOZero.lacuna, true);
  assert.equal(G.prefixoContiguo([]).usados, 0); assert.equal(G.prefixoContiguo(undefined).lacuna, false);
  assert.deepEqual(G.prefixoContiguo([par(0), { i: 'x', blob: 'z' }, null]).blobs, ['b0'], 'registro torto é ignorado');
});

test('falandoDeVerdade: só conta com o player tocando; pausado pelo cadeado ou terminado não é uso', () => {
  assert.equal(G.falandoDeVerdade({ falando: true, pausado: false, terminou: false }), true);
  assert.equal(G.falandoDeVerdade({ falando: true, pausado: true, terminou: false }), false);
  assert.equal(G.falandoDeVerdade({ falando: true, pausado: false, terminou: true }), false);
  assert.equal(G.falandoDeVerdade({ falando: false, pausado: false, terminou: false }), false);
  // e o que o cadeado enxerga: pausado, só a espera da resposta (até 20 min) ou a gravação seguram
  const base = { gravando: false, micAbrindo: false, esperando: false, esperandoDesde: 0, agora: 10_000_000_000 };
  assert.equal(G.ocupadaAgora({ ...base, falando: G.falandoDeVerdade({ falando: true, pausado: true, terminou: false }) }), false);
  assert.equal(G.ocupadaAgora({ ...base, falando: G.falandoDeVerdade({ falando: true, pausado: false, terminou: false }) }), true);
});

test('decideRecarregar: só com a tela escondida e ociosa', () => {
  assert.equal(G.decideRecarregar({ visivel: 'hidden', ociosa: true }), true);
  assert.equal(G.decideRecarregar({ visivel: 'visible', ociosa: true }), false, 'à vista, espera');
  assert.equal(G.decideRecarregar({ visivel: 'hidden', ociosa: false }), false, 'gravando ou enviando, espera');
  assert.equal(G.decideRecarregar({ visivel: 'visible', ociosa: false }), false);
  assert.equal(G.decideRecarregar({ visivel: undefined, ociosa: true }), false);
});

test('trava.js: o batimento de 30 s só vale com a tela visível, destravada e a conversa ocupada', () => {
  assert.equal(T.BATIDA_MS, 30000);
  assert.equal(T.deveBater({ visivel: 'visible', aberto: false, ocupada: true }), true);
  assert.equal(T.deveBater({ visivel: 'hidden', aberto: false, ocupada: true }), false);
  assert.equal(T.deveBater({ visivel: 'visible', aberto: true, ocupada: true }), false, 'travada: nada de avisar uso');
  assert.equal(T.deveBater({ visivel: 'visible', aberto: false, ocupada: false }), false, 'parada, o cadeado conta normalmente');
  assert.equal(T.deveBater(null), false);
});

test('trava.js: sessão expirada vira aviso com a tela à vista ou gravando, e só redireciona escondida e sem gravação', () => {
  assert.equal(T.decideExpirada({ visivel: 'visible', gravando: false }), 'aviso');
  assert.equal(T.decideExpirada({ visivel: 'visible', gravando: true }), 'aviso');
  assert.equal(T.decideExpirada({ visivel: 'hidden', gravando: true }), 'aviso', 'gravando nunca redireciona');
  assert.equal(T.decideExpirada({ visivel: 'hidden', gravando: false }), 'redireciona');
});

test('trava.js: destravar não recarrega quando a conversa sabe se religar; reload só como último recurso fora de ocupação', () => {
  assert.equal(T.decideRetomada({ modoPagina: true, temGancho: true, ocupada: true }), 'navega', 'a página /cadeado continua navegando');
  assert.equal(T.decideRetomada({ modoPagina: false, temGancho: true, ocupada: false }), 'retoma');
  assert.equal(T.decideRetomada({ modoPagina: false, temGancho: true, ocupada: true }), 'retoma');
  assert.equal(T.decideRetomada({ modoPagina: false, temGancho: false, ocupada: true }), 'esconde');
  assert.equal(T.decideRetomada({ modoPagina: false, temGancho: false, ocupada: false }), 'recarrega');
  assert.equal(T.decideFalhaRetomada({ ocupada: true }), 'esconde');
  assert.equal(T.decideFalhaRetomada({ ocupada: false }), 'recarrega');
});

test('conversa.js: nenhum 401 redireciona direto, os ganchos do cadeado existem e o recarregar passa pela regra', () => {
  const fonte = le('conversa.js');
  const diretos = fonte.split('\n').filter((l) => /location\.href\s*=\s*'\/login\?next=/.test(l));
  assert.equal(diretos.length, 1, 'só o desvio de reserva dentro de vaiPraLogin (se o trava.js não carregou)');
  assert.match(fonte, /function vaiPraLogin\(\) \{\n\s+if \(window\.DGTrava && typeof window\.DGTrava\.vaiPraLogin === 'function'\)/);
  for (const g of ['DGConversaOcupada', 'DGConversaGravando', 'DGConversaRetoma']) assert.match(fonte, new RegExp(`window\\.${g} =`));
  assert.match(fonte, /PUROG\.falandoDeVerdade\(\{ falando: falando, pausado: player\.paused, terminou: player\.ended \}\)/, 'falando só vale com o player tocando');
  assert.match(fonte, /PUROG\.ocupadaAgora\(\{ gravando: gravando, micAbrindo: micAbrindo, falando: tocando, esperando: esperando, esperandoDesde: esperandoDesde/);
  assert.match(fonte, /window\.DGConversaGravando = \(\) => !!\(gravando \|\| gravacao\);/);
  assert.match(fonte, /PUROG\.decideRecarregar\(\{ visivel: document\.visibilityState, ociosa: podeRecarregar\(\) \}\)/);
  assert.doesNotMatch(fonte.slice(fonte.indexOf('function tentaRecarregar'), fonte.indexOf('function tentaRecarregar') + 700), /if \(podeRecarregar\(\)\) \{/);
  // o player pausado por fora (cadeado) encerra a espera do pedaço
  assert.match(fonte, /player\.onpause = \(\) => \{\n\s+if \(pronto \|\| player\.ended\) return;/);
});

test('conversa.js: a gravação é só local, e o envio normal e a recuperação usam o mesmo /send com o mesmo cliente_id', () => {
  const fonte = le('conversa.js');
  assert.doesNotMatch(fonte, /api\/v1\/gravacoes|URL_GRAVACOES|sobeLote|encerraUpload|timerLote/, 'nada de cópia no servidor');
  assert.match(fonte, /guardaPedacoLocal\(g, g\.pedacos\.length - 1, ev\.data\)/);
  assert.match(fonte, /clienteId: novoClienteId\(\), gid: g \? g\.gid : null/, 'o /transcribe segue com o cliente_id de sempre');
  assert.match(fonte, /const cidDaGravacao = gid => \(PUROG && gid && PUROG\.clienteIdDaGravacao\(gid\)\) \|\| null;/);
  // envio direto: cid da gravação, e a cópia só sai quando o /send dá certo
  assert.match(fonte, /enviarTexto\(PURO\.textoDaFala\(texto, true\), null, gid \? \{ cid: cidDaGravacao\(gid\), aoEntregar: ok => \{ if \(ok\) finalizaGravacao\(gid\); \} \} : undefined\)/);
  assert.match(fonte, /if \(opts && opts\.cid\) pend\.cid = opts\.cid;/);
  assert.match(fonte, /if \(item\.gid\) gidsEmUso\.add\(item\.gid\)/, 'a gravação fica fora da faixa até o texto ser enviado');
  assert.doesNotMatch(fonte, /texto = await transcreveAudio\(item\);\n\s+if \(item\.gid\) finalizaGravacao/, 'transcrever não encerra a gravação');
  assert.match(fonte, /aoEntregar: ok => \{ if \(ok\) gids\.forEach\(finalizaGravacao\); \}/, 'o texto revisado encerra quando é enviado');
  assert.match(fonte, /enviarTexto\(t, null, opcoesDeEnvioDoCampo\(\)\)/);
  // recuperação: mesmo /transcribe, marca 'enviando' antes do /send, prefixo + marca de áudio, mesmo cid, apaga só após o /send
  const rec = fonte.slice(fonte.indexOf('async function recuperaGravacao'), fonte.indexOf('async function descartaGravacao(g)'));
  assert.match(rec, /transcreveAudio\(\{ blob: blob, clienteId: novoClienteId\(\) \}\)/);
  assert.match(rec, /PUROG\.prefixoContiguo\(await LOCAL\.pedacosDe\(g\.gid\)\)/);
  assert.match(rec, /PUROG\.textoLacuna\(pre\.usados\)/);
  assert.ok(rec.indexOf("LOCAL.marca(g.gid, 'enviando')") > 0 && rec.indexOf("LOCAL.marca(g.gid, 'enviando')") < rec.indexOf('enviarTexto('), "marca 'enviando' antes do /send");
  assert.match(rec, /enviarTexto\(PUROG\.PREFIXO_RECUPERADO \+ PURO\.textoDaFala\(texto, true\), null, \{\n\s+cid: cid,\n\s+aoEntregar: \(ok, motivo\) => \{ if \(ok\) finalizaGravacao\(g\.gid\); resolve/);
  assert.equal((rec.match(/finalizaGravacao\(/g) || []).length, 1, 'a cópia só sai dentro do aoEntregar com ok');
  // a faixa: recente é ignorada e a checagem é agendada para quando o prazo vencer
  assert.match(fonte, /if \(r\.voltarEmMs != null\) timerGravacoes = setTimeout\(checaGravacoesAbertas, r\.voltarEmMs \+ 500\)/);
  assert.match(fonte, /PUROG\.gravacoesRecuperaveis\(\{ local: local, gidAtual: gravacao && gravacao\.gid, gidsEmUso: Array\.from\(gidsEmUso\)/);
  assert.match(fonte, /rotulo: 'Recuperar'/); assert.match(fonte, /rotulo: 'Descartar'/);
  // limpeza de 7 dias e logout: direto no indexedDB, com a conexão da página fechada antes, e onblocked não é sucesso
  assert.match(fonte, /LOCAL\.limpaAntigas\(LOCAL\.RETENCAO_MS\)/);
  const sair = fonte.slice(fonte.indexOf('async function apagaGravacoesDoAparelho'), fonte.indexOf('/* Sair apaga o que ficou guardado'));
  assert.match(sair, /await LOCAL\.fecha\(\)/); assert.match(sair, /deleteDatabase\('dg-gravacoes'\)/);
  assert.match(sair, /r\.onsuccess = \(\) => \{ clearTimeout\(prazo\); resolve\(true\); \}/);
  assert.match(sair, /r\.onblocked = \(\) => console\.warn\(/, 'blocked só avisa, não vira sucesso');
  assert.equal((fonte.match(/await apagaGravacoesDoAparelho\(\)/g) || []).length, 2, 'os dois pontos de sair apagam o banco');
});

test('ocupadaAgora: só gravando de verdade, ouvindo ou esperando a resposta por até 20 min; pedir o microfone e transcrever não contam', () => {
  const base = { gravando: false, micAbrindo: false, falando: false, esperando: false, esperandoDesde: 0, agora: 10_000_000_000 };
  assert.equal(G.ocupadaAgora(base), false);
  assert.equal(G.ocupadaAgora({ ...base, gravando: true }), true);
  assert.equal(G.ocupadaAgora({ ...base, gravando: true, micAbrindo: true }), false, 'o gravador ainda não começou');
  assert.equal(G.ocupadaAgora({ ...base, falando: true }), true);
  assert.equal(G.ocupadaAgora({ ...base, esperando: true, esperandoDesde: base.agora - 19 * 60 * 1000 }), true);
  assert.equal(G.ocupadaAgora({ ...base, esperando: true, esperandoDesde: base.agora - 21 * 60 * 1000 }), false, 'espera velha demais não segura o cadeado');
  assert.equal(G.ocupadaAgora({ ...base, esperando: true }), false, 'sem o instante do envio, não vale');
});

test('trava.js: duas travas e destravas na mesma página funcionam (o botão não fica preso em "ocupado")', async () => {
  const vm = require('node:vm');
  const codigo = le('trava.js');
  const el = (id) => { const e = { id, textContent: '', hidden: false, disabled: false, innerHTML: '', style: {}, classList: { add() {}, remove() {} }, handlers: {}, addEventListener(t, f) { e.handlers[t] = f; }, setAttribute() {}, querySelector: (sel) => elementos[sel] || (elementos[sel] = el(sel)), blur() {} }; return e; };
  const elementos = {};
  const document = { readyState: 'complete', visibilityState: 'visible', documentElement: { classList: { add() {}, remove() {} } }, activeElement: null, head: { appendChild() {} }, body: { appendChild() {}, hasAttribute: () => false, children: [] }, createElement: () => (elementos.raiz = elementos.raiz || el('raiz')), addEventListener() {}, querySelectorAll: () => [] };
  let verificacoes = 0;
  const resp = (status, corpo) => Promise.resolve({ status, ok: status < 400, json: () => Promise.resolve(corpo), clone: () => resp(status, corpo) });
  const janela = {
    document, console, URLSearchParams, Promise, Date, TypeError, atob, btoa, Uint8Array,
    navigator: { userAgent: 'Mozilla/5.0 (iPhone)', maxTouchPoints: 5, credentials: { get: async () => ({ id: 'a', rawId: new Uint8Array([1]).buffer, type: 'public-key', response: { clientDataJSON: new Uint8Array([1]).buffer, authenticatorData: new Uint8Array([1]).buffer, signature: new Uint8Array([1]).buffer } }) } },
    PublicKeyCredential: function () {}, location: { search: '', pathname: '/a/ana', host: 'x.com', reload() { janela.recarregou = true; } },
    addEventListener() {}, setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {},
    DGConversaOcupada: () => true, DGConversaRetoma: async () => {},
    fetch: (url, init) => {
      if (url.endsWith('/verificar/opcoes')) return resp(200, { ok: true, publicKey: { challenge: 'AQ', rpId: 'x.com', timeout: 1, allowCredentials: [] } });
      if (url.endsWith('/verificar')) { verificacoes += 1; return resp(200, { ok: true, estado: { ativo: true, travado: false, resta_s: 60, trava_min: 1 } }); }
      return resp(200, { ok: true, ativo: true, travado: false, resta_s: 60, trava_min: 1 });
    },
  };
  janela.window = janela;
  vm.createContext(janela);
  vm.runInContext(codigo, janela, { filename: 'trava.js' });
  const vazio = () => new Promise((r) => setImmediate(r));
  await vazio(); await vazio();
  for (let ciclo = 1; ciclo <= 2; ciclo++) {
    janela.DGTrava.mostra('travou');
    await vazio(); await vazio();
    const botao = elementos['#dgclawTravaBtn'];
    assert.equal(botao.disabled, false, `ciclo ${ciclo}: o botão está livre`);
    botao.handlers.click();
    for (let i = 0; i < 8; i++) await vazio();
    assert.equal(verificacoes, ciclo, `ciclo ${ciclo}: o toque chegou ao servidor`);
    assert.equal(elementos.raiz.hidden, true, `ciclo ${ciclo}: a cobertura saiu`);
  }
  assert.ok(!janela.recarregou, 'nenhum dos dois ciclos recarregou a página');
});

test('trava.js: apagaBancoGravacoes só diz que apagou no onsuccess; onblocked não é sucesso e o prazo não prende quem sai', async () => {
  const falso = (comportamento) => ({ pedidos: [], deleteDatabase(nome) { const r = {}; this.pedidos.push(nome); setImmediate(() => comportamento(r)); return r; } });
  const ok = falso((r) => r.onsuccess());
  assert.equal(await T.apagaBancoGravacoes(ok, 50), true);
  assert.deepEqual(ok.pedidos, ['dg-gravacoes']);
  const bloqueado = falso((r) => r.onblocked());
  assert.equal(await T.apagaBancoGravacoes(bloqueado, 30), false, 'só blocked, sem success: não conta como apagado');
  const bloqueadoLiberou = falso((r) => { r.onblocked(); setTimeout(() => r.onsuccess(), 5); });
  assert.equal(await T.apagaBancoGravacoes(bloqueadoLiberou, 200), true, 'blocked e depois success: apagou');
  const erro = falso((r) => { r.error = { message: 'negado' }; r.onerror(); });
  assert.equal(await T.apagaBancoGravacoes(erro, 50), false);
  assert.equal(await T.apagaBancoGravacoes(null, 50), false, 'sem indexedDB, nada a apagar');
  assert.equal(await T.apagaBancoGravacoes({ deleteDatabase() { throw new Error('boom'); } }, 50), false);
});

test('trava.js: a cobertura de sessão expirada pausa todo áudio e vídeo e cancela a voz do navegador', () => {
  const pausados = [];
  const midia = (n) => ({ pause() { pausados.push(n); } });
  let cancelou = 0;
  T.silenciaMidia({ querySelectorAll: (sel) => { assert.equal(sel, 'audio,video'); return [midia('a'), midia('v')]; } }, { cancel() { cancelou += 1; } });
  assert.deepEqual(pausados, ['a', 'v']); assert.equal(cancelou, 1);
  T.silenciaMidia({ querySelectorAll: () => [{ pause() { throw new Error('x'); } }, midia('depois')] }, null);
  assert.ok(pausados.includes('depois'), 'uma mídia que não pausa não impede as outras');
  const fonte = le('trava.js');
  assert.match(fonte, /silenciaMidia\(document, janela\.speechSynthesis\);/);
  assert.match(fonte, /const apagou = apagaBancoGravacoes\(janela\.indexedDB\);/, 'Entrar com a senha apaga o banco direto, sem o gravacao-local.js');
  assert.doesNotMatch(fonte, /DGGravacaoLocal/);
});

test('o 401 da mesa ao lado sobe pelo trava.js (sem tirar a conversa da tela durante a gravação)', () => {
  const fonte = le('mesa-lado.js');
  assert.match(fonte, /raiz\.DGTrava\.vaiPraLogin\(raiz\.location\.pathname \+ raiz\.location\.search\)/);
  const trava = le('trava.js');
  assert.match(trava, /if \(r\.status === 401\) \{ vaiPraLogin\(\); throw new Error\(''\); \}/, 'o 401 do desafio usa o aviso');
  assert.match(trava, /if \(r\.status === 401\) \{ vaiPraLogin\(\); return; \}/, 'o 401 do /estado também');
});

test('as páginas carregam os arquivos novos antes do conversa.js e o service worker os guarda', () => {
  const html = le('conversa.html');
  const i = (n) => html.indexOf(`<script src="/${n}"></script>`);
  assert.ok(i('gravacao-puro.js') > 0 && i('gravacao-local.js') > 0);
  assert.ok(i('gravacao-puro.js') < i('conversa.js') && i('gravacao-local.js') < i('conversa.js'));
  const sw = le('sw.js');
  assert.match(sw, /'\/gravacao-puro\.js', '\/gravacao-local\.js'/);
});

test('gravacao-local.js: o banco tem duas lojas criadas só se faltam (upgrade seguro) e cada gravação leva conta e agente', () => {
  const fonte = le('gravacao-local.js');
  assert.match(fonte, /if \(!db\.objectStoreNames\.contains\('pedacos'\)\) db\.createObjectStore\('pedacos'\)/);
  assert.match(fonte, /if \(!db\.objectStoreNames\.contains\('resumos'\)\) db\.createObjectStore\('resumos'\)/);
  assert.match(fonte, /r\.conta === conta && r\.agente === agente/);
  assert.match(fonte, /db\.onversionchange = \(\) => \{ db\.close\(\); banco = null; \}/, 'a conexão se fecha para não bloquear o apagar do banco');
  assert.match(fonte, /pedacos\.put\(\{ i, blob \}, \[gid, i\]\)/, 'cada pedaço guarda o próprio índice');
  assert.match(fonte, /\.map\(\(r\) => \(\{ i: r\.i, blob: r\.blob \}\)\)/, 'a leitura devolve pares (índice, blob)');
  assert.doesNotMatch(fonte, /[—–]/);
});

test('sem travessão nos textos novos da tela', () => {
  for (const n of ['gravacao-puro.js', 'gravacao-local.js', 'trava.js']) assert.doesNotMatch(le(n), /[—–]/, n);
});

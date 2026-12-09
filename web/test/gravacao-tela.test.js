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

test('planejaLote: leva os pedaços pendentes até o teto de bytes, sempre ao menos um', () => {
  assert.deepEqual(G.planejaLote({ de: 0, tamanhos: [100, 100, 100], maxBytes: 1000 }), { de: 0, ate: 2, bytes: 300 });
  assert.deepEqual(G.planejaLote({ de: 5, tamanhos: [400, 400, 400], maxBytes: 1000 }), { de: 5, ate: 6, bytes: 800 });
  assert.deepEqual(G.planejaLote({ de: 2, tamanhos: [5000, 10], maxBytes: 1000 }), { de: 2, ate: 2, bytes: 5000 }, 'um pedaço maior que o teto vai sozinho');
  assert.equal(G.planejaLote({ de: 3, tamanhos: [], maxBytes: 1000 }), null, 'sem pendência não há lote');
  assert.equal(G.planejaLote({ de: -1, tamanhos: [1] }), null);
  assert.equal(G.planejaLote({ de: 0, tamanhos: [G.LOTE_MAX_BYTES, 1] }).ate, 0, 'o teto padrão é o do módulo');
});

test('trataRespostaLote: 200 avança, 409 recomeça do "ate" do servidor, falha de rede e 401/423 esperam, recusa definitiva para', () => {
  assert.deepEqual(G.trataRespostaLote({ status: 200, corpo: { ok: true, ate: 9 } }, 4), { acao: 'ok', enviado: 9 });
  assert.equal(G.trataRespostaLote({ status: 200, corpo: { ok: true, repetido: true, ate: 3 } }, 9).enviado, 9, 'nunca anda para trás');
  assert.deepEqual(G.trataRespostaLote({ status: 409, corpo: { ate: 6 } }, 9), { acao: 'reenvia', enviado: 6 });
  assert.deepEqual(G.trataRespostaLote({ status: 409, corpo: { ate: -1 } }, 4), { acao: 'reenvia', enviado: -1 }, 'o servidor perdeu a gravação: recomeça do 0');
  assert.equal(G.trataRespostaLote({ status: 409, corpo: {} }, 4).acao, 'espera', '409 sem "ate" não dá para reenviar');
  const final = G.trataRespostaLote({ status: 409, corpo: { ate: 8, final: true, erro: 'já foi entregue' } }, 4);
  assert.equal(final.acao, 'para'); assert.match(final.motivo, /já foi entregue/);
  for (const status of [0, 401, 423, 500, 502, 503]) {
    const d = G.trataRespostaLote({ status, corpo: null }, 4);
    assert.equal(d.acao, 'espera', String(status)); assert.equal(d.enviado, 4);
  }
  assert.match(G.trataRespostaLote({ status: 0 }, 1).motivo, /sem rede/);
  for (const status of [400, 404, 413, 415, 429]) assert.equal(G.trataRespostaLote({ status, corpo: { erro: 'recusado' } }, 4).acao, 'para', String(status));
  assert.equal(G.trataRespostaLote(undefined, 2).acao, 'espera');
});

test('a faixa diz quantos minutos: segundos abaixo de 1 min, minutos arredondados acima', () => {
  assert.equal(G.rotuloDuracao(40), '40 s');
  assert.equal(G.rotuloDuracao(60), '1 min');
  assert.equal(G.rotuloDuracao(12 * 60 + 20), '12 min');
  assert.equal(G.rotuloDuracao(14 * 60 + 40), '15 min');
  assert.equal(G.rotuloDuracao(undefined), '0 s');
  assert.equal(G.textoFaixa({ pedacos: 720, estado: 'gravando' }, 1), 'Recuperar áudio de 12 min? A gravação foi interrompida e ficou guardada.');
  assert.match(G.textoFaixa({ pedacos: 120, estado: 'gravando' }, 3), /mais 2 depois desta/);
  const falhou = G.textoFaixa({ pedacos: 300, estado: 'falhou', motivo: 'sem crédito na transcrição' }, 1);
  assert.match(falhou, /5 min/); assert.match(falhou, /sem crédito na transcrição/); assert.match(falhou, /Tentar de novo\?/);
  for (const t of [G.textoFaixa({ pedacos: 9 }, 1), falhou]) assert.doesNotMatch(t, /[—–]/);
});

test('mesclaGravacoes: junta servidor e aparelho por código, ignora a gravação desta página, as recentes e as em entrega', () => {
  const agora = 10_000_000;
  const servidor = [
    { gid: 'a', pedacos: 100, estado: 'gravando', parado_ha_s: 700, mime: 'audio/webm' },
    { gid: 'b', pedacos: 50, estado: 'gravando', parado_ha_s: 20 },        // outra janela ainda grava
    { gid: 'c', pedacos: 30, estado: 'entregando', parado_ha_s: 900 },     // o servidor está entregando
    { gid: 'd', pedacos: 40, estado: 'falhou', parado_ha_s: 5, motivo: 'x' }, // falhou: aparece mesmo recente
    { gid: 'atual', pedacos: 10, estado: 'gravando', parado_ha_s: 700 },
  ];
  const local = [
    { gid: 'a', pedacos: 130, mime: 'audio/webm', iniciadaEm: 1000, em: agora - 800000 },   // o aparelho tem mais pedaços
    { gid: 'e', pedacos: 20, mime: 'audio/mp4', iniciadaEm: 500, em: agora - 600000 },        // só no aparelho
    { gid: 'f', pedacos: 20, mime: 'audio/mp4', iniciadaEm: 600, em: agora - 10000 },         // mexida há 10 s em outra aba
  ];
  const r = G.mesclaGravacoes({ servidor, local, gidAtual: 'atual', agora });
  assert.deepEqual(r.map((x) => x.gid), ['d', 'e', 'a'].sort((x, y) => (({ d: 0, e: 500, a: 1000 })[x] - ({ d: 0, e: 500, a: 1000 })[y])));
  const a = r.find((x) => x.gid === 'a');
  assert.equal(a.pedacos, 130); assert.equal(a.pedacosServidor, 100); assert.equal(a.pedacosLocal, 130);
  assert.equal(G.planoDeRecuperacao(a), 'subir-e-recuperar');
  assert.equal(G.planoDeRecuperacao({ pedacosServidor: 100, pedacosLocal: 100 }), 'recuperar');
  assert.equal(G.planoDeRecuperacao({ pedacosServidor: 100, pedacosLocal: 0 }), 'recuperar');
  assert.equal(G.planoDeRecuperacao(r.find((x) => x.gid === 'e')), 'subir-e-recuperar', 'só no aparelho: sobe tudo');
  assert.deepEqual(G.mesclaGravacoes({ servidor: [], local: [], agora }), []);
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
  assert.equal((fonte.match(/vaiPraLogin\(\)/g) || []).length >= 9, true, 'os cinco pontos antigos mais os da gravação usam a função central');
  for (const g of ['DGConversaOcupada', 'DGConversaGravando', 'DGConversaRetoma']) assert.match(fonte, new RegExp(`window\\.${g} =`));
  assert.match(fonte, /window\.DGConversaOcupada = \(\) => \(PUROG \? PUROG\.ocupadaAgora\(\{ gravando: gravando, micAbrindo: micAbrindo, falando: falando, esperando: esperando, esperandoDesde: esperandoDesde/);
  assert.match(fonte, /window\.DGConversaGravando = \(\) => !!\(gravando \|\| gravacao\);/);
  assert.match(fonte, /PUROG\.decideRecarregar\(\{ visivel: document\.visibilityState, ociosa: podeRecarregar\(\) \}\)/);
  assert.doesNotMatch(fonte.slice(fonte.indexOf('function tentaRecarregar'), fonte.indexOf('function tentaRecarregar') + 700), /if \(podeRecarregar\(\)\) \{/);
  // a gravação sobe lotes, guarda no aparelho e a transcrição leva o mesmo código
  assert.match(fonte, /clienteId: g \? g\.gid : novoClienteId\(\)/);
  assert.match(fonte, /guardaPedacoLocal\(g, g\.pedacos\.length - 1, ev\.data\)/);
  assert.match(fonte, /g\.timerLote = setInterval\(\(\) => \{ sobeLote\(g\); \}, PUROG \? PUROG\.INTERVALO_LOTE_MS : 6000\)/);
  assert.match(fonte, /if \(item\.gid\) gidsEmUso\.add\(item\.gid\)/, 'a gravação fica aberta e fora da faixa até o texto ser enviado');
  assert.doesNotMatch(fonte, /texto = await transcreveAudio\(item\);\n\s+if \(item\.gid\) finalizaGravacao/, 'transcrever não encerra a gravação');
  assert.match(fonte, /aoEntregar: ok => \{ if \(ok\) finalizaGravacao\(gid\); \}/, 'o envio direto encerra só depois do /send');
  assert.match(fonte, /aoEntregar: ok => \{ if \(ok\) gids\.forEach\(finalizaGravacao\); \}/, 'o texto revisado encerra quando é enviado');
  assert.match(fonte, /enviarTexto\(t, null, opcoesDeEnvioDoCampo\(\)\)/);
  assert.match(fonte, /LOCAL\.limpaAntigas\(LOCAL\.RETENCAO_MS\)/);
  assert.equal((fonte.match(/await apagaGravacoesDoAparelho\(\)/g) || []).length, 2, 'os dois pontos de sair apagam o banco');
  assert.match(fonte, /if \(r\.ok \|\| r\.status === 404 \|\| \(r\.status === 409 && corpo && corpo\.final === true\)\) \{\n\s+if \(LOCAL\) await LOCAL\.apaga/, 'descartar só limpa o aparelho depois do servidor');
  assert.match(fonte, /rotulo: 'Recuperar'/); assert.match(fonte, /rotulo: 'Descartar'/);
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

test('mesclaGravacoes: o texto que ainda espera para ser enviado (gidsEmUso) não é oferecido de novo', () => {
  const r = G.mesclaGravacoes({ servidor: [{ gid: 'x', pedacos: 50, estado: 'gravando', parado_ha_s: 900 }, { gid: 'y', pedacos: 50, estado: 'gravando', parado_ha_s: 900 }], local: [], gidsEmUso: ['x'], agora: 1 });
  assert.deepEqual(r.map((i) => i.gid), ['y']);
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
  assert.doesNotMatch(fonte, /[—–]/);
});

test('sem travessão nos textos novos da tela', () => {
  for (const n of ['gravacao-puro.js', 'gravacao-local.js', 'trava.js']) assert.doesNotMatch(le(n), /[—–]/, n);
});

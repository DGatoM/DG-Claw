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

test('a faixa diz quanto áudio, de qual agente e de quando, e avisa do buraco, antes do toque', () => {
  assert.equal(G.rotuloDuracao(40), '40 s');
  assert.equal(G.rotuloDuracao(60), '1 min');
  assert.equal(G.rotuloDuracao(12 * 60 + 20), '12 min');
  assert.equal(G.rotuloDuracao(14 * 60 + 40), '15 min');
  assert.equal(G.rotuloDuracao(undefined), '0 s');
  const quando = new Date(2026, 11, 9, 14, 5).getTime();
  assert.equal(G.dataHora(quando), '09/12/2026 14:05');
  assert.equal(G.dataHora(undefined), '');
  const t = G.textoFaixa({ pedacos: 720, iniciadaEm: quando }, { agente: 'Ana', usados: 720, lacuna: false, total: 1 });
  assert.equal(t, 'Recuperar áudio de 12 min do agente Ana, gravado em 09/12/2026 14:05? A gravação foi interrompida e ficou guardada neste aparelho. O texto vai para o campo de mensagem, e você revisa antes de enviar.');
  const com = G.textoFaixa({ pedacos: 900, iniciadaEm: quando }, { agente: 'Ana', usados: 300, lacuna: true, total: 3 });
  assert.match(com, /Recuperar áudio de 5 min do agente Ana/, 'mostra quanto será recuperado, não quanto existe');
  assert.match(com, /Atenção: falta um trecho no meio; vou recuperar só até 5 min\./);
  assert.match(com, /mais 2 depois desta/);
  assert.doesNotMatch(G.textoFaixa({ pedacos: 9 }, undefined), /do agente/, 'sem contexto não inventa o nome');
  assert.equal(G.textoLacuna(150), 'falta um trecho no meio; vou recuperar só até 3 min');
  for (const x of [t, com, G.textoLacuna(30)]) assert.doesNotMatch(x, /[—–]/);
});

test('textoRecuperado: o prefixo certo, com e sem buraco, e o texto da transcrição sem espaço sobrando', () => {
  assert.equal(G.textoRecuperado('  oi, tudo bem  ', false), '(áudio recuperado após o app fechar) oi, tudo bem');
  assert.equal(G.textoRecuperado('oi', true), '(áudio recuperado após o app fechar; falta um trecho no meio) oi');
  assert.equal(G.PREFIXO_RECUPERADO, '(áudio recuperado após o app fechar) ');
  assert.equal(G.PREFIXO_RECUPERADO_COM_LACUNA, '(áudio recuperado após o app fechar; falta um trecho no meio) ');
  assert.equal(G.textoRecuperado(undefined, false), '(áudio recuperado após o app fechar) ');
});

test('eventoApagaCopia: a cópia só sai com o envio ok, o Descartar, os 7 dias ou o Sair de propósito', () => {
  for (const e of ['envio-ok', 'descartar', 'retencao', 'sair']) assert.equal(G.eventoApagaCopia(e), true, e);
  for (const e of ['transcricao-falhou', 'recuperado-no-campo', 'campo-esvaziado', 'envio-falhou', 'sessao-expirou', 'login-aberto', '401', undefined]) assert.equal(G.eventoApagaCopia(e), false, String(e));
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

test('gravacoesRecuperaveis: sem a gravação desta página, a que espera ser enviada e a que outra aba segura (lock); sem Web Locks vale a regra dos 90 s', () => {
  const agora = 10_000_000;
  const local = [
    { gid: 'a', pedacos: 130, mime: 'audio/webm', iniciadaEm: 1000, em: agora - 800000 },
    { gid: 'e', pedacos: 20, mime: 'audio/mp4', iniciadaEm: 500, em: agora - 600000 },
    { gid: 'f', pedacos: 20, mime: 'audio/mp4', iniciadaEm: 600, em: agora - 10000 },    // mexida há 10 s
    { gid: 'g', pedacos: 20, iniciadaEm: 700, em: agora - 60000 },                       // mexida há 60 s
    { gid: 'atual', pedacos: 10, iniciadaEm: 800, em: agora - 800000 },
    { gid: 'uso', pedacos: 10, iniciadaEm: 900, em: agora - 800000 },
    { gid: 'vazia', pedacos: 0, iniciadaEm: 950, em: agora - 800000 },
  ];
  // sem Web Locks: 90 s
  const sem = G.gravacoesRecuperaveis({ local, gidAtual: 'atual', gidsEmUso: ['uso'], agora });
  assert.deepEqual(sem.itens.map((x) => x.gid), ['e', 'a'], 'da mais antiga para a mais nova');
  assert.equal(sem.voltarEmMs, 30000, 'a primeira recente vence o prazo em 30 s: a tela confere de novo nessa hora');
  // com Web Locks: lock tomado esconde, lock livre mostra (mesmo mexida há pouco: a página que cai solta o lock na hora)
  const com = G.gravacoesRecuperaveis({ local, gidAtual: 'atual', gidsEmUso: ['uso'], comLock: new Set(['a']), agora });
  assert.deepEqual(com.itens.map((x) => x.gid), ['e', 'f', 'g'].sort((x, y) => ({ e: 500, f: 600, g: 700 })[x] - ({ e: 500, f: 600, g: 700 })[y]), 'a "a" está em uso em outra aba');
  assert.equal(com.voltarEmMs, null, 'com lock não há espera nem nova checagem agendada');
  assert.deepEqual(G.gravacoesRecuperaveis({ local, gidAtual: 'atual', gidsEmUso: ['uso'], comLock: new Set(), agora }).itens.map((x) => x.gid), ['e', 'f', 'g', 'a']);
  assert.equal(G.gravacoesRecuperaveis({ local: [], agora }).voltarEmMs, null);
  assert.deepEqual(G.gravacoesRecuperaveis({ local: undefined, agora }).itens, []);
  // os nomes dos locks
  assert.equal(G.nomeDoLock('tela-1-ab'), 'dg-grav-tela-1-ab');
  assert.deepEqual(Array.from(G.gidsComLock({ held: [{ name: 'dg-grav-x1' }, { name: 'outro' }, { name: 'dg-grav-y2' }, null], pending: [] })).sort(), ['x1', 'y2']);
  assert.equal(G.gidsComLock(undefined).size, 0);
});

test('contiguidade: do que foi guardado, quantos pedaços valem e se há buraco', () => {
  assert.deepEqual(G.contiguidade([0, 1, 2]), { usados: 3, lacuna: false, total: 3 });
  assert.deepEqual(G.contiguidade([2, 0, 1, 5]), { usados: 3, lacuna: true, total: 4 });
  assert.deepEqual(G.contiguidade([1, 2]), { usados: 0, lacuna: true, total: 2 });
  assert.deepEqual(G.contiguidade(undefined), { usados: 0, lacuna: false, total: 0 });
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

test('trava.js: destravar nunca recarrega com a tela à vista; reload só escondida e ociosa; a falha da retomada tenta de novo', () => {
  assert.equal(T.decideRetomada({ modoPagina: true, temGancho: true, ocupada: true, visivel: 'visible' }), 'navega', 'a página /cadeado existe para isso');
  assert.equal(T.decideRetomada({ modoPagina: false, temGancho: true, ocupada: false, visivel: 'visible' }), 'retoma');
  assert.equal(T.decideRetomada({ modoPagina: false, temGancho: true, ocupada: true, visivel: 'visible' }), 'retoma');
  assert.equal(T.decideRetomada({ modoPagina: false, temGancho: false, ocupada: false, visivel: 'visible' }), 'esconde', 'à vista, sem gancho: só tira a cobertura');
  assert.equal(T.decideRetomada({ modoPagina: false, temGancho: false, ocupada: true, visivel: 'hidden' }), 'esconde');
  assert.equal(T.decideRetomada({ modoPagina: false, temGancho: false, ocupada: false, visivel: 'hidden' }), 'recarrega');
  assert.equal(T.decideRetomada({ modoPagina: false, temGancho: false, ocupada: false }), 'esconde', 'sem saber se está escondida, não recarrega');
  assert.equal(T.decideFalhaRetomada({ ocupada: false, visivel: 'visible' }), 'tenta', 'à vista: não recarrega, tenta de novo em alguns segundos');
  assert.equal(T.decideFalhaRetomada({ ocupada: true, visivel: 'visible' }), 'tenta');
  assert.equal(T.decideFalhaRetomada({ ocupada: true, visivel: 'hidden' }), 'esconde');
  assert.equal(T.decideFalhaRetomada({ ocupada: false, visivel: 'hidden' }), 'recarrega');
  assert.equal(T.decideFalhaRetomada(undefined), 'esconde');
  // a sessão expirada: só escondida, sem gravação e com a página livre
  assert.equal(T.decideExpirada({ visivel: 'hidden', gravando: false, podeSair: true }), 'redireciona');
  assert.equal(T.decideExpirada({ visivel: 'hidden', gravando: false, podeSair: false }), 'aviso', 'texto no campo ou cópia de gravação em uso: avisa');
  assert.equal(T.decideExpirada({ visivel: 'visible', gravando: false, podeSair: true }), 'aviso');
});

test('toda navegação ou recarga automática do conversa.js e do trava.js está numa lista conhecida (uma nova falha o teste)', () => {
  // cada linha com location.reload( / location.href = / location.replace( , aparada, e quantas vezes pode aparecer
  const PERMITIDAS = {
    'conversa.js': {
      "location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search);": 1,   // vaiPraLogin sem trava.js: só escondida, sem gravação e página livre
      "if (!slug) { location.replace('/a/' + encodeURIComponent(lista[0].id)); return; }": 1,          // a partida: "/" sem agente vai ao primeiro
      'location.reload();': 1,                                                                          // tentaRecarregar: escondida e podeRecarregar()
      "location.href = 'x-safari-' + u.href;": 1,                                                       // toque da pessoa em "abrir no Safari"
      'e.preventDefault(); if (cacheMidias) await cacheMidias.limpar(); await apagaGravacoesDoAparelho(); location.href = a.href;': 1,   // o link Sair, toque da pessoa
    },
    'trava.js': {
      "if (acao === 'navega') { location.replace(destino()); return; }": 1,                              // a página /cadeado depois do Face ID
      "if (acao === 'recarrega') { location.reload(); return; }": 1,                                      // decideRetomada: só escondida e ociosa
      "if (dec === 'recarrega') location.reload();": 1,                                                   // decideFalhaRetomada: idem
      "if (decideExpirada({ visivel: visivel, gravando: conversaGravando(), podeSair: conversaPodeSair() }) === 'redireciona') { location.href = alvo; return; }": 1,   // 401 escondida, sem gravação, página livre
      "b.addEventListener('click', function () { location.href = alvo; });": 1,                          // o botão "Entrar de novo"
      "return apagou.then(function () { location.href = '/login?next=' + encodeURIComponent(destino()); });   // pedido explícito da pessoa: vai direto": 1,   // "Entrar com a senha"
    },
  };
  for (const [arq, lista] of Object.entries(PERMITIDAS)) {
    const achadas = {};
    for (const linha of le(arq).split('\n')) {
      if (!/location\.(reload\(|replace\(|assign\(|href\s*=[^=])/.test(linha)) continue;
      const k = linha.trim();
      achadas[k] = (achadas[k] || 0) + 1;
    }
    assert.deepEqual(achadas, lista, `${arq}: apareceu (ou sumiu) uma navegação automática fora da lista conhecida`);
  }
  // e as que agem sozinhas passam pela regra: escondida e livre
  const conv = le('conversa.js');
  assert.match(conv, /PUROG\.decideRecarregar\(\{ visivel: document\.visibilityState, ociosa: podeRecarregar\(\) \}\)/);
  assert.match(conv, /if \(document\.visibilityState === 'hidden' && !gravacao && window\.DGConversaPodeSair && window\.DGConversaPodeSair\(\)\)/);
  assert.match(conv, /if \(gravando \|\| gravacao \|\| gidsEmUso\.size \|\| gravacoesDoCampo\.size\) return false;/, 'podeRecarregar protege a gravação e a cópia em uso');
  assert.match(conv, /window\.DGConversaPodeSair = \(\) => podeRecarregar\(\);/);
  const tr = le('trava.js');
  assert.match(tr, /else if \(dec === 'tenta'\) setTimeout\(retoma, 5000\);/);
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

test('conversa.js: a gravação é só local; recuperar põe o texto no campo e NUNCA envia ao agente', () => {
  const fonte = le('conversa.js');
  assert.doesNotMatch(fonte, /api\/v1\/gravacoes|URL_GRAVACOES|sobeLote|encerraUpload|timerLote|LOCAL\.marca/, 'nada de cópia no servidor nem de estado enviando na gravação');
  assert.match(fonte, /guardaPedacoLocal\(g, g\.pedacos\.length - 1, ev\.data\)/);
  assert.match(fonte, /clienteId: novoClienteId\(\), gid: g \? g\.gid : null/, 'o /transcribe segue com o cliente_id de sempre');
  // envio direto do fluxo normal: pode manter o cid grav-<gid>; a cópia só sai quando o /send dá certo
  assert.match(fonte, /enviarTexto\(PURO\.textoDaFala\(texto, true\), null, gid \? \{ cid: cidDaGravacao\(gid\), aoEntregar: aoEntregarGravacoes\(\[gid\]\) \} : undefined\)/);
  assert.match(fonte, /if \(opts && opts\.cid\) pend\.cid = opts\.cid;/);
  assert.match(fonte, /if \(item\.gid\) gidsEmUso\.add\(item\.gid\)/, 'a gravação fica fora da faixa até o texto ser enviado');
  assert.doesNotMatch(fonte, /texto = await transcreveAudio\(item\);\n\s+if \(item\.gid\) finalizaGravacao/, 'transcrever não encerra a gravação');
  assert.match(fonte, /return \{ aoEntregar: aoEntregarGravacoes\(gids\) \};/, 'o campo (revisão e recuperação) apaga quando o envio do campo dá certo');
  assert.match(fonte, /const apaga = PUROG \? PUROG\.eventoApagaCopia\(ok \? 'envio-ok' : 'envio-falhou'\) : !!ok;/);
  assert.match(fonte, /enviarTexto\(t, null, opcoesDeEnvioDoCampo\(\)\)/);
  // o campo esvaziado devolve a gravação à faixa
  assert.match(fonte, /entrada\.addEventListener\('input', \(\) => \{ if \(soltaGravacoesDoCampoSeVazio\(\)\) checaGravacoesAbertas\(\); \}\);/);
  // recuperar: sem /send, sem cid, texto no campo pelo caminho da revisão, prefixo com ou sem buraco
  const rec = fonte.slice(fonte.indexOf('async function recuperaGravacao'), fonte.indexOf('async function descartaGravacao(g)'));
  assert.doesNotMatch(rec, /enviarTexto|cidDaGravacao|finalizaGravacao|LOCAL\.apaga|\/send/, 'recuperar nunca envia e nunca apaga a cópia');
  assert.match(rec, /transcreveAudio\(\{ blob: blob, clienteId: novoClienteId\(\) \}\)/);
  assert.match(rec, /PUROG\.prefixoContiguo\(await LOCAL\.pedacosDe\(g\.gid\)\)/);
  assert.match(rec, /await entregaTranscricao\(PUROG\.textoRecuperado\(texto, pre\.lacuna\), false, g\.gid\);/, 'o texto vai para o campo, somando ao que já havia');
  assert.match(rec, /if \(!noCampo\) soltaGravacaoEmUso\(g\.gid\);/, 'transcrição que falha: a cópia fica e a faixa volta com Recuperar');
  assert.match(rec, /mostraErro\('Não consegui recuperar o áudio: '/);
  // a faixa: contiguidade, agente e data antes do toque; locks; 90 s só sem Web Locks
  assert.match(fonte, /PUROG\.textoFaixa\(g, \{ agente: AGENTE\.nome, usados: c\.usados, lacuna: c\.lacuna, total: r\.itens\.length \}\)/);
  assert.match(fonte, /PUROG\.contiguidade\(await LOCAL\.indicesDe\(g\.gid\)\)/);
  assert.match(fonte, /comLock = PUROG\.gidsComLock\(await navigator\.locks\.query\(\)\)/);
  assert.match(fonte, /navigator\.locks\.request\(PUROG\.nomeDoLock\(gid\), \{ ifAvailable: true \}/);
  assert.match(fonte, /mostraErro\('Esta gravação está em uso em outra aba\.'\)/);
  assert.equal((fonte.match(/Esta gravação está em uso em outra aba/g) || []).length, 2, 'Recuperar e Descartar conferem o lock no toque');
  assert.match(fonte, /pegaGravacao\(g\.gid\);   \/\/ o lock da gravação fica com esta aba/);
  assert.match(fonte, /if \(r\.voltarEmMs != null\) timerGravacoes = setTimeout\(checaGravacoesAbertas, r\.voltarEmMs \+ 500\)/);
  assert.match(fonte, /rotulo: 'Recuperar'/); assert.match(fonte, /rotulo: 'Descartar'/);
  // sair de propósito: encerra o banco desta aba e chama a função única; outras abas são avisadas; nada apaga ao expirar
  assert.match(fonte, /LOCAL\.limpaAntigas\(LOCAL\.RETENCAO_MS\)/);
  const sair = fonte.slice(fonte.indexOf('async function apagaGravacoesDoAparelho'), fonte.indexOf('/* Sair apaga o que ficou guardado'));
  assert.match(sair, /await LOCAL\.encerra\(\)/); assert.match(sair, /window\.DGLimpaGravacoes\.sair\(\)/);
  assert.doesNotMatch(sair, /deleteDatabase/, 'a limpeza é uma função só, em limpa-gravacoes.js');
  assert.equal((fonte.match(/await apagaGravacoesDoAparelho\(\)/g) || []).length, 2, 'os dois pontos de sair da conversa chamam a limpeza');
  assert.match(fonte, /window\.DGLimpaGravacoes\.escutaSaida\(\(\) => \{\n\s+LOCAL\.encerra\(\);/);
  assert.doesNotMatch(fonte.slice(fonte.indexOf('function vaiPraLogin()'), fonte.indexOf('/* Regras puras da gravação')), /apaga|deleteDatabase|LOCAL/, 'o 401 não apaga gravação');
  // a cobertura: nenhum play() com ela ativa
  assert.equal((fonte.match(/if \(coberturaAtiva\(\)\)/g) || []).length, 2, 'os dois play() conferem a cobertura antes');
  assert.match(fonte, /window\.DGConversaSilencia = \(\) => pararTudoFila\(\);/);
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

test('limpa-gravacoes.js: a saída avisa as outras abas, só diz apagado no onsuccess, onblocked não é sucesso e o prazo não prende quem sai', async () => {
  const L = require('../public/limpa-gravacoes');
  const falso = (comportamento) => ({ pedidos: [], deleteDatabase(nome) { const r = {}; this.pedidos.push(nome); setImmediate(() => comportamento(r)); return r; } });
  const canais = [];
  class Canal { constructor(nome) { this.nome = nome; this.enviadas = []; canais.push(this); } postMessage(m) { this.enviadas.push(m); } close() { this.fechou = true; } }
  const ok = falso((r) => r.onsuccess());
  assert.equal(await L.sair({ indexedDB: ok, BroadcastChannel: Canal }, 50), true);
  assert.deepEqual(ok.pedidos, ['dg-gravacoes']);
  assert.equal(canais[0].nome, 'dg-gravacoes'); assert.deepEqual(canais[0].enviadas, [{ tipo: 'sair' }], 'as outras abas são avisadas antes de apagar'); assert.equal(canais[0].fechou, true);
  assert.equal(await L.sair({ indexedDB: falso((r) => r.onblocked()), BroadcastChannel: Canal }, 30), false, 'só blocked, sem success: não conta como apagado, mas a saída segue');
  assert.equal(await L.sair({ indexedDB: falso((r) => { r.onblocked(); setTimeout(() => r.onsuccess(), 5); }), BroadcastChannel: Canal }, 200), true, 'blocked e depois success: apagou');
  assert.equal(await L.sair({ indexedDB: falso((r) => { r.error = { message: 'negado' }; r.onerror(); }) }, 50), false);
  assert.equal(await L.sair({}, 50), false, 'sem indexedDB nem BroadcastChannel: nada a apagar, sem erro');
  assert.equal(await L.sair({ indexedDB: { deleteDatabase() { throw new Error('boom'); } } }, 50), false);
  assert.equal(await L.sair({ indexedDB: ok, BroadcastChannel: class { constructor() { throw new Error('sem canal'); } } }, 50), true, 'falha ao avisar as abas não impede de apagar');
  // quem guarda gravações escuta a saída de outra aba
  let saiu = 0;
  const parar = L.escutaSaida(() => { saiu += 1; }, { BroadcastChannel: Canal });
  const canal = canais[canais.length - 1];
  canal.onmessage({ data: { tipo: 'outra' } }); assert.equal(saiu, 0);
  canal.onmessage({ data: { tipo: 'sair' } }); assert.equal(saiu, 1);
  parar(); assert.equal(canal.fechou, true);
  assert.equal(typeof L.escutaSaida(() => {}, {}), 'function');
  // o formulário de Sair passa pela limpeza antes de enviar, e quem já tratou o envio fica de fora
  let ouvinte = null;
  L.instala({ addEventListener(t, f) { assert.equal(t, 'submit'); ouvinte = f; } });
  const form = (acao) => ({ matches: (sel) => sel === 'form[action="/sair"]' && acao === '/sair', enviou: false, submit() { this.enviou = true; } });
  let evitou = 0;
  const f1 = form('/sair'); ouvinte({ target: f1, defaultPrevented: false, preventDefault() { evitou += 1; } });
  assert.equal(evitou, 1); await new Promise((r) => setImmediate(r)); await new Promise((r) => setTimeout(r, 5));
  const f2 = form('/outro'); ouvinte({ target: f2, defaultPrevented: false, preventDefault() { evitou += 1; } }); assert.equal(evitou, 1, 'outro formulário não é tocado');
  const f3 = form('/sair'); ouvinte({ target: f3, defaultPrevented: true, preventDefault() { evitou += 1; } }); assert.equal(evitou, 1, 'quem já deu preventDefault cuida da própria saída');
});

test('todos os pontos de Sair chamam a limpeza única, e nada apaga por 401, expiração ou login', () => {
  const lim = le('limpa-gravacoes.js');
  assert.match(lim, /deleteDatabase\(NOME_BANCO\)/);
  for (const n of ['conversa.js', 'trava.js', 'casca.js', 'gravacao-local.js', 'gravacao-puro.js']) {
    const f = le(n);
    assert.doesNotMatch(f, /deleteDatabase/, `${n}: só limpa-gravacoes.js apaga o banco`);
  }
  // as páginas que têm Sair carregam a limpeza: a casca (menu) injeta, a conversa, a troca de senha e o cadeado têm a tag
  assert.match(le('casca.js'), /s\.src = '\/limpa-gravacoes\.js';/);
  for (const h of ['conversa.html', 'trocar-senha.html', 'cadeado.html']) assert.match(le(h), /<script src="\/limpa-gravacoes\.js"><\/script>/, h);
  assert.match(le('sw.js'), /'\/limpa-gravacoes\.js'/);
  assert.match(le('trava.js'), /const apagou = janela\.DGLimpaGravacoes \? janela\.DGLimpaGravacoes\.sair\(\) : Promise\.resolve\(false\);/);
  // nenhuma outra tela de login ou de expiração apaga gravação
  for (const n of ['login-cartao.js', 'login-expirado.js', 'login.html', 'mesa-lado.js']) assert.doesNotMatch(le(n), /DGLimpaGravacoes|dg-gravacoes|deleteDatabase/, n);
  // gravacao-local: a conexão se fecha quando alguém quer apagar, e encerra() não reabre o banco
  const loc = le('gravacao-local.js');
  assert.match(loc, /if \(encerrado\) return Promise\.reject\(new Error\('a conta saiu/);
  assert.match(loc, /async function encerra\(\) \{\n\s+encerrado = true;/);
});

test('trava.js: a cobertura de sessão expirada pausa todo áudio e vídeo, cancela a voz e para a fila de leitura da conversa', () => {
  const pausados = [];
  const midia = (n) => ({ pause() { pausados.push(n); } });
  let cancelou = 0; let parouFila = 0;
  T.silenciaMidia({ querySelectorAll: (sel) => { assert.equal(sel, 'audio,video'); return [midia('a'), midia('v')]; } }, { cancel() { cancelou += 1; } }, () => { parouFila += 1; });
  assert.deepEqual(pausados, ['a', 'v']); assert.equal(cancelou, 1); assert.equal(parouFila, 1);
  T.silenciaMidia({ querySelectorAll: () => [{ pause() { throw new Error('x'); } }, midia('depois')] }, null, () => { throw new Error('fila'); });
  assert.ok(pausados.includes('depois'), 'uma mídia que não pausa, ou a fila que falha, não impede as outras');
  assert.match(le('trava.js'), /silenciaMidia\(document, janela\.speechSynthesis, janela\.DGConversaSilencia\);/);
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

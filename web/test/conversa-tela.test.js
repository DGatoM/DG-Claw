'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const T = require('../public/conversa-tela');
const pub = (n) => fs.readFileSync(path.join(__dirname, '..', 'public', n), 'utf8');

test('o modo da Tela só liga dentro de um quadro, com embutida=1 E contexto=tela', () => {
  assert.equal(T.ehModoTela('?embutida=1&contexto=tela', true), true);
  assert.equal(T.ehModoTela('?contexto=tela&embutida=1&x=2', true), true);
  assert.equal(T.ehModoTela('?embutida=1&contexto=tela', false), false, 'aba própria com os parâmetros: tudo à mostra');
  assert.equal(T.ehModoTela('?embutida=1', true), false);
  assert.equal(T.ehModoTela('?contexto=tela', true), false);
  assert.equal(T.ehModoTela('?embutida=0&contexto=tela', true), false);
  assert.equal(T.ehModoTela('?embutida=1&contexto=outro', true), false);
  assert.equal(T.ehModoTela('', true), false);
  assert.equal(T.ehModoTela(undefined, true), false);
});

test('o aviso de ocupado só sai quando o estado muda', () => {
  assert.equal(T.deveAvisar(null, false), true, 'o primeiro estado sempre sai');
  assert.equal(T.deveAvisar(null, true), true);
  assert.equal(T.deveAvisar(false, false), false);
  assert.equal(T.deveAvisar(true, true), false);
  assert.equal(T.deveAvisar(false, true), true);
  assert.equal(T.deveAvisar(true, false), true);
  assert.equal(T.deveAvisar(false, undefined), false, 'valor que não é booleano não vira aviso');
  assert.equal(T.deveAvisar(false, 'sim'), false);
});

test('fora de um quadro o módulo fica inativo e não manda nada', () => {
  assert.equal(T.ativo, false);
  T.avisaOcupado(true);
});

test('login de cima leva a página de cima no next, nunca o quadro', () => {
  assert.equal(T.urlLoginDeCima('/p/ana/', '?aba=tela'), '/login?next=' + encodeURIComponent('/p/ana/?aba=tela'));
  assert.equal(T.urlLoginDeCima('//evil.com', ''), '/login?next=' + encodeURIComponent('/'));
  assert.equal(T.urlLoginDeCima('/p/ana/', '', '#aba=tela'), '/login?next=' + encodeURIComponent('/p/ana/#aba=tela'), 'a volta do login guarda a aba Tela');
  assert.equal(T.urlLoginDeCima('/p/ana/', '', '#x"><script>'), '/login?next=' + encodeURIComponent('/p/ana/'), 'outro fragmento não passa');
});

test('só links de telas do app, da mesma origem, navegam a janela de cima', () => {
  const o = 'https://x.exemplo';
  const b = o + '/a/ana?embutida=1&contexto=tela';
  assert.equal(T.destinoDeCima('/mesa', b, o), '/mesa');
  assert.equal(T.destinoDeCima('/lembretes?x=1', b, o), '/lembretes?x=1');
  assert.equal(T.destinoDeCima('/a/bob', b, o), '/a/bob');
  assert.equal(T.destinoDeCima('/api/v1/media/abc', b, o), null, 'mídia segue o visor');
  assert.equal(T.destinoDeCima('https://outro.site/mesa', b, o), null);
  assert.equal(T.destinoDeCima('//outro.site/mesa', b, o), null);
  assert.equal(T.destinoDeCima('#topo', b, o), null);
  assert.equal(T.destinoDeCima('/mesaX', b, o), null);
});

test('a página carrega o script e o CSS novos, e o conversa.js manda tela:true só no modo ativo', () => {
  const html = pub('conversa.html');
  assert.ok(html.indexOf('/conversa-tela.js') < html.indexOf('/conversa.js?v='), 'o módulo carrega antes do conversa.js');
  assert.match(html, /href="\/conversa-tela\.css"/);
  assert.match(pub('conversa.js'), /if \(NA_TELA\) corpo\.tela = true/);
  assert.match(pub('conversa.js'), /async function pqEnvia\(perg, cancelar\) \{\n  if \(pq\.ocupado \|\| pq\.feito\) return;\n  if \(NA_TELA\) \{ mostraSempre\(fAviso, 'Responda a essa pergunta na conversa principal/, 'na Tela a pergunta não é enviada');
  assert.match(pub('conversa.js'), /if \(NA_TELA && \/\^\[0-9\]\{6,12\}:\[A-Za-z0-9_-\]\{30,\}\$\/\.test\(texto\)\) \{\n[\s\S]*?estadoOcioso\(\);\n    return;\n  \}\n  mostraErro\(''\);\n  const pend = novoPendente\(texto\);/, 'na Tela o token não vira balão nem vai ao /send');
  const css = pub('conversa-tela.css');
  for (const alvo of ['#cabecalho', '#menuPonto', '#trocaBaixo']) assert.ok(css.includes('html.conversa-na-tela ' + alvo), alvo);
});

test('não existe mais o protocolo de visibilidade: o painel remove o quadro em vez de escondê-lo', () => {
  assert.equal(T.visibilidadeDaMensagem, undefined);
  assert.equal(T.visivel, undefined);
  assert.equal(T.TIPO_VISIVEL, undefined);
  for (const arq of ['conversa-tela.js', 'conversa.js']) {
    const js = pub(arq);
    assert.ok(!/tela-visivel/.test(js), arq + ' não fala mais dgclaw:tela-visivel');
    assert.ok(!/conversaVisivelNaTela|DGConversaTelaAoEsconder|descartaPedidoMic/.test(js), arq);
  }
  assert.ok(!/tela-visivel/.test(fs.readFileSync(path.join(__dirname, '..', '..', 'panel', 'public', 'js', 'tela.js'), 'utf8')));
});

test('conversa.js: /vendo, /lido e o microfone seguem a conversa normal, sem depender do painel; irParaLogin está no escopo de topo', () => {
  const js = pub('conversa.js');
  for (const f of ['avisaVendo', 'avisaAbriu']) {
    const trecho = js.slice(js.indexOf('function ' + f + '('));
    assert.match(trecho.slice(0, 300), /visibilityState/, f);
  }
  // irParaLogin no topo do arquivo: a posição da declaração vem antes de boot e sem recuo
  const decl = js.search(/^function irParaLogin\(/m);
  assert.ok(decl >= 0, 'declarada sem recuo, no escopo de topo');
  assert.ok(decl < js.indexOf('async function boot()'), 'antes do boot');
  assert.ok(decl < js.indexOf('function iniciaTela('), 'fora do iniciaTela');
  assert.equal((js.match(/function irParaLogin\(/g) || []).length, 1);
});

test('o CSS embutido esconde o cabeçalho, mas deixa o botão do olho (modo sigilo) à mostra', () => {
  const css = pub('conversa-tela.css');
  const regras = css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').map((r) => r.trim()).filter(Boolean);
  const escondidos = regras.filter((r) => /display:\s*none/.test(r)).map((r) => r.split('{')[0]).join(',');
  assert.ok(!/#btnSigilo/.test(escondidos.replace(/:not\(#btnSigilo\)/g, '')), 'nenhuma regra esconde #btnSigilo');
  assert.ok(!/#cabecalho\s*(,|$)/.test(escondidos.replace(/\s+/g, ' ').trim().replace(/#cabecalho > :not\(\.ferr\)/g, '')), '#cabecalho inteiro não pode ser escondido');
  assert.match(escondidos, /#tools > :not\(#btnSigilo\)/, 'só os outros botões de #tools somem');
  assert.match(escondidos, /#cabecalho > :not\(\.ferr\)/, 'o resto do cabeçalho some, menos o grupo que guarda #tools');
});

test('conversa.js: tela:true vem da URL, e sem o módulo o envio é bloqueado com aviso que não se silencia', () => {
  const js = pub('conversa.js');
  assert.match(js, /NA_TELA = window\.self !== window\.top && \(q => q\.get\('embutida'\) === '1' && q\.get\('contexto'\) === 'tela'\)\(new URLSearchParams\(location\.search\)\)/);
  assert.ok(!/DGConversaTela\.ativo\) corpo\.tela/.test(js), 'tela:true não depende mais do módulo');
  assert.match(js, /if \(!window\.DGConversaTela\) \{\s*mostraSempre\(fAviso, 'A conversa da Tela não carregou por completo\. Recarregue a página\.'\);\s*return true;/);
  assert.match(js, /mostraSempre\(fAviso, 'O envio demorou\. Confira a página na Tela e envie de novo\.'\);\s*return true;/);
  assert.ok(!/mostraAviso\('(O envio demorou|A conversa da Tela não carregou)/.test(js), 'os dois avisos não passam pelo histórico de dispensados');
});

test('conversa.js: o bloqueio e o prazo de 60 s valem no caminho comum (enviarTexto), com o gesto do próprio item como referência', () => {
  const js = pub('conversa.js');
  assert.match(js, /LIMITE_ENVIO_TELA_MS = 60000/);
  assert.match(js, /function bloqueioDaTela\(gestoEm\)/);
  assert.match(js, /Date\.now\(\) - \(gestoEm \|\| 0\) > LIMITE_ENVIO_TELA_MS/);
  assert.ok(!/enviouNaTelaEm/.test(js), 'não há mais instante de gesto da janela inteira');
  // Enter e seta: o gesto só é registrado depois de conferir que há texto (Enter em campo vazio não renova nada)
  const campo = /function enviarDoCampo\(\) \{([\s\S]*?)\n\}/.exec(js);
  assert.ok(campo, 'achou enviarDoCampo');
  assert.ok(campo[1].indexOf('if (!t)') < campo[1].indexOf('const gestoEm = Date.now()'), 'o gesto vem depois de conferir o texto');
  assert.match(campo[1], /enviarTexto\(t, null, \{ gestoEm \}\)/);
  assert.match(campo[1], /enviarComAnexos\(Date\.now\(\)\)/);
  assert.ok(!/bloqueioDaTela/.test(campo[1]), 'a checagem não fica só no campo');
  // voz: o instante fica no item do áudio e vai até o envio da transcrição
  const voz = /async function paraEEnvia\(direto\) \{([\s\S]*?)\n\}/.exec(js);
  assert.ok(voz && /const gestoEm = Date\.now\(\);/.test(voz[1]) && /clienteId: novoClienteId\(\), gestoEm \}/.test(voz[1]), 'paraEEnvia guarda o gesto no item');
  assert.match(js, /await entregaTranscricao\(texto, item\.manda, item\.gestoEm\)/);
  assert.match(js, /await enviarTexto\(PURO\.textoDaFala\(texto, true\), null, \{ gestoEm \}\)/);
  // caminho comum: antes de criar o pendente (e do POST /send), e o texto volta para o campo
  const env = /async function enviarTexto\(texto, anexosMsg, opts\) \{([\s\S]*?)\n\}/.exec(js);
  assert.ok(env, 'achou enviarTexto');
  const i = env[1].indexOf('bloqueioDaTela(opts && opts.gestoEm)');
  assert.ok(i > 0 && i < env[1].indexOf('novoPendente(texto)'));
  assert.match(env[1], /entrada\.value = entrada\.value\.trim\(\) \? entrada\.value\.trim\(\) \+ ' ' \+ texto : texto;/);
  // anexos: o bloqueio vem antes de limpar o campo e os cartões, com o gesto dos anexos que esperavam
  const m = /function despachaAnexos\(gestoEm\) \{([\s\S]*?)\n  const lista =/.exec(js);
  assert.ok(m && /if \(bloqueioDaTela\(gestoEm\)\)/.test(m[1]) && /gestoEm = gestoAnexosEm/.test(m[1]), 'despachaAnexos checa o gesto dos anexos');
  assert.ok(!/entrada\.value = ''/.test(m[1]), 'o campo não é limpo antes do bloqueio');
});

test('conversa.html: o script do emissor leva sufixo de versão, para o service worker não servir a cópia antiga', () => {
  assert.match(pub('conversa.html'), /<script src="\/conversa\.js\?v=tela1"><\/script>/);
});

test('conversa.js: sem sinal, sem login ou login vencido não acendem o "trabalhando" nem o brilho da Tela', () => {
  const js = pub('conversa.js');
  assert.match(js, /const trabalhando = mostra && est\.estado !== 'sem_sinal' && est\.alerta !== 'sem_login' && est\.alerta !== 'login_expirado';/);
  assert.match(js, /window\.DGConversaTela\.avisaOcupado\(trabalhando\)/);
  assert.ok(!/avisaOcupado\(mostra\)/.test(js));
});

test('conversa.js: o cartão de login usa o aviso de modelo dos dados do login, na chave de redesenho, com textContent', () => {
  // Não há DOM nos testes do Web: conferência de leitura do código, não de execução.
  const js = pub('conversa.js');
  assert.match(js, /const avisoDeModelo = lc\.dados && typeof lc\.dados\.avisoDeModelo === 'string' \? lc\.dados\.avisoDeModelo : '';/);
  assert.match(js, /JSON\.stringify\(\[v, lc\.erro, lc\.ocupado, lc\.copiado, avisoDeModelo\]\)/, 'o aviso muda a chave: dois redesenhos com a mesma fase e aviso diferente não se confundem');
  assert.match(js, /if \(avisoDeModelo\) corpo\.push\(lcEl_\('p', 'lc-texto', avisoDeModelo\)\);/);
  assert.match(js, /function lcEl_\(tag, classe, texto\) \{[\s\S]*?e\.textContent = texto;/, 'lcEl_ escreve com textContent');
});

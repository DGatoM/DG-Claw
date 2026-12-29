// test-provedor-login-tela.mjs: os textos do login assistido da aba Status (public/js/provedor.js) e o selo
// "Ainda não conectado" do painel (public/js/app.js). Sem servidor e sem navegador: o provedor.js roda num
// contexto vm com um `window` e um `document` de mentira; o app.js é conferido pelo texto.
//
// `node test-provedor-login-tela.mjs` na pasta do painel.

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const AQUI = path.dirname(new URL(import.meta.url).pathname);
let falhas = 0;
const ok = (cond, oQue) => {
  console.log(`  ${cond ? 'ok  ' : 'FALHOU'}  ${oQue}`);
  if (!cond) falhas++;
};

const fonte = fs.readFileSync(path.join(AQUI, 'public/js/provedor.js'), 'utf8');
const janela = { DGCLAW_BASE: '' };
const contexto = {
  window: janela,
  document: { readyState: 'loading', getElementById: () => null, addEventListener() {}, visibilityState: 'visible' },
  sessionStorage: { getItem: () => null, setItem() {} },
  console,
};
vm.createContext(contexto);
vm.runInContext(fonte, contexto, { filename: 'provedor.js' });
const P = janela.DGProvedor;
ok(P && typeof P.traduzFalhaLogin === 'function' && typeof P.corpoLogin === 'function', 'provedor.js expõe as funções puras do login');

const link = 'https://claude.ai/oauth/authorize?state=X';
const cod = P.corpoLogin({ estado: 'aguardando_codigo', link });
ok(/<b>1\.<\/b> Toque em <a [^>]*>Abrir a página de login<\/a> e entre na sua conta \(Continuar com Google ou o seu e-mail\)\./.test(cod), 'passo 1 do código, com o botão certo');
ok(cod.includes('<b>2.</b> Copie o código que aparece no fim.'), 'passo 2 do código');
ok(cod.includes('<b>3.</b> Cole o código aqui e toque em <b>Enviar</b>.') && cod.includes('>Enviar</button>'), 'passo 3 do código, e o botão se chama Enviar');
const semLink = P.corpoLogin({ estado: 'aguardando_codigo' });
ok(semLink.includes('<b>Abrir a página de login</b>'), 'sem link, o passo ainda cita o botão pelo nome');

const disp = P.corpoLogin({ estado: 'aguardando_navegador', link, codigoDispositivo: 'ABCD-1234' });
ok(disp.includes('ABCD-1234') && /digite este código/.test(disp) && !/Cole o código/.test(disp), 'Codex: passos do código de dispositivo, sem pedir para colar');

ok(P.traduzFalhaLogin('O login não foi concluído em 15 minutos e foi cancelado. Inicie de novo') === 'O prazo de 15 minutos acabou e o login foi cancelado. Gere um link novo e termine em seguida.', 'falha por prazo');
ok(P.traduzFalhaLogin('invalid_grant') === 'Esse código não foi aceito. Gere um link novo e cole o código que aparecer.', 'falha por código ruim');
const codex = P.corpoLogin({ estado: 'falhou', mensagem: 'O login do Ana não terminou. Confira se o código de dispositivo foi digitado na página certa e inicie de novo.' });
ok(codex.includes('digite, na página da OpenAI, o código que o cartão mostrar') && !/cole/i.test(codex), 'Codex: a falha manda digitar na OpenAI, sem pedir para colar');
const f1 = P.corpoLogin({ estado: 'falhou', mensagem: 'O login não deu certo: algo específico.' });
ok(!/O login não deu certo/.test(f1) && f1.includes('algo específico.'), 'a falha nunca repete "O login não deu certo"');
ok(!/O login não deu certo: O login/.test(P.corpoLogin({ estado: 'falhou', mensagem: 'O login não foi concluído em 15 minutos' })), 'sem prefixo duplicado no prazo');
ok(P.corpoLogin({ estado: 'falhou', mensagem: '<img src=x onerror=alert(1)>' }).includes('&lt;img'), 'a mensagem do runner entra escapada');
ok(P.traduzFalhaLogin('') === 'O login terminou sem conectar a conta. Gere um link novo para tentar de novo.', 'falha vazia ainda diz o que fazer');
ok(/Esse código não foi aceito\. Gere um link novo/.test(fonte) && /mostrarErroLogin\(r\.corpo, true\)/.test(fonte), 'código recusado sem motivo mostra a frase padrão');

const app = fs.readFileSync(path.join(AQUI, 'public/js/app.js'), 'utf8');
ok(/Ainda não conectado/.test(app) && /d\.semLogin === true && d\.estado === 'inativo'\) d = \{ \.\.\.d, estado: 'atencao' \}/.test(app), 'app.js: agente que nunca entrou aparece como "Ainda não conectado" em amarelo');
ok(!/[—–]/.test(fonte.replace(/\/\/.*$/gm, '')), 'provedor.js: nenhum travessão em texto');

console.log(`\n${falhas === 0 ? 'TUDO CERTO' : `${falhas} FALHA(S)`}\n`);
process.exit(falhas === 0 ? 0 : 1);

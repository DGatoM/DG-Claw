// test-reserva-css.mjs: a folha reserva.css, que dá cor e medida ao painel instalado sozinho (sem /ds).
// Confere que todo nome usado pelo painel existe nela, que os valores são os do Claro e do Escuro de hoje
// e que, com o /ds na página, nada dela sobra.
// `node test-reserva-css.mjs` na pasta do painel.
import fs from 'node:fs';
import path from 'node:path';

const AQUI = path.dirname(new URL(import.meta.url).pathname);
const ler = (...p) => fs.readFileSync(path.join(AQUI, ...p), 'utf8');
let falhas = 0;
function ok(cond, oQue, extra) {
  console.log(cond ? `  ok   ${oQue}` : `  FALHOU ${oQue}${extra ? `: ${extra}` : ''}`);
  if (!cond) falhas++;
}
function blocos(css) {
  const out = [];
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const vars = {};
    for (const [, n, v] of m[2].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+)/g)) vars[n] = v.replace('!important', '').trim();
    out.push({ seletores: m[1].split(',').map(s => s.trim()), vars });
  }
  return out;
}
const tokens = blocos(ler('..', 'web', 'public', 'ds', 'tokens.css'));
const papeis = blocos(ler('..', 'web', 'public', 'ds', 'ui.css'))[0].vars;
const junta = (...sels) => Object.assign({}, ...tokens.filter(b => b.seletores.some(s => sels.includes(s))).map(b => b.vars), papeis);
const resolve = (d, v) => v.replace(/var\((--[a-z0-9-]+)(?:,[^()]*)?\)/g, (_, n) => resolve(d, d[n]));

const base = junta(':root');
const claro = junta(':root', 'html[data-tema="claro"]');
const escuro = junta(':root', 'html[data-tema="escuro"]');
const [rClaro, rEscuro, rAparelho] = blocos(ler('public', 'css', 'reserva.css').replace(/@media[^{]*\{/, '')).map(b => b.vars);

const usados = new Set();
for (const pasta of ['css', 'js']) {
  for (const f of fs.readdirSync(path.join(AQUI, 'public', pasta))) {
    for (const [, n] of ler('public', pasta, f).matchAll(/var\((--[a-z0-9-]+)/g)) usados.add(n);
  }
}
for (const f of ['index.html', 'login.html']) for (const [, n] of ler('public', f).matchAll(/var\((--[a-z0-9-]+)/g)) usados.add(n);

const faltam = [...usados].filter(n => n in base && !(n in rClaro));
ok(!faltam.length, 'todo nome do /ds usado pelo painel está na reserva', faltam.join(', '));
const velhos = Object.keys(rClaro).filter(n => !(n in claro) || resolve(claro, claro[n]) !== rClaro[n]);
ok(!velhos.length, 'os valores claros são os do tema Claro', velhos.join(', '));
const noEscuro = { ...rClaro, ...rEscuro };
const velhosE = Object.keys(noEscuro).filter(n => !(n in escuro) || resolve(escuro, escuro[n]) !== noEscuro[n]);
ok(!velhosE.length, 'os valores escuros são os do tema Escuro', velhosE.join(', '));
ok(JSON.stringify(rEscuro) === JSON.stringify(rAparelho), 'o Escuro escolhido e o do aparelho têm os mesmos valores');
ok(!/^\s*(html|:root)/m.test(ler('public', 'css', 'reserva.css')), 'toda regra da reserva está em :where, sem peso contra o /ds');
const sobram = Object.keys(noEscuro).filter(n => !(n in base));
ok(!sobram.length, 'com o /ds carregado, todo nome da reserva é redefinido', sobram.join(', '));
for (const f of ['index.html', 'login.html']) {
  const h = ler('public', f), r = h.indexOf('/css/reserva.css');
  ok(r > 0 && r < h.indexOf('/ds/tokens.css'), `${f}: a reserva vem antes do /ds`);
}
process.exit(falhas ? 1 : 0);

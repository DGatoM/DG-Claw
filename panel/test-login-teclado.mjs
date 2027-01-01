// test-login-teclado.mjs - a tela de login do painel não pode mover os campos quando o teclado do celular abre.
// Em aparelho de toque a caixa fica presa no alto, com recuo que não depende da altura da janela; no computador
// ela continua centralizada.
// Uso: node test-login-teclado.mjs

import fs from 'node:fs';
import path from 'node:path';

const AQUI = path.dirname(new URL(import.meta.url).pathname);
let falhas = 0;
const ok = (cond, msg) => { console.log(cond ? `  ok   ${msg}` : `  FALHOU  ${msg}`); if (!cond) falhas++; };

const html = fs.readFileSync(path.join(AQUI, 'public/login.html'), 'utf-8');
const estilo = html.slice(html.indexOf('<style>') + '<style>'.length, html.indexOf('</style>'));
const css = estilo.split('/*').map((p, i) => (i ? p.slice(p.indexOf('*/') + 2) : p)).join('');

// separa as regras soltas dos blocos @media, contando chaves
const blocos = [];
let fora = '';
let i = 0;
for (let ini = css.indexOf('@media'); ini >= 0; ini = css.indexOf('@media', i)) {
  const abre = css.indexOf('{', ini);
  let fim = abre + 1;
  for (let nivel = 1; nivel > 0 && fim < css.length; fim++) nivel += css[fim] === '{' ? 1 : css[fim] === '}' ? -1 : 0;
  fora += css.slice(i, ini);
  blocos.push({ condicao: css.slice(ini, abre), corpo: css.slice(abre + 1, fim - 1) });
  i = fim;
}
fora += css.slice(i);

const meta = html.split('\n').find((l) => l.includes('name="viewport"'));
ok(meta.includes('interactive-widget=resizes-content'), 'o teclado encolhe a página');

const toque = blocos.filter((b) => b.condicao.includes('pointer:coarse'));
const geral = toque.find((b) => b.condicao.trim() === '@media (pointer:coarse)');
ok(!!geral && geral.corpo.includes('align-items:start') && geral.corpo.includes('padding-top:'), 'no toque a caixa fica presa no alto');
ok(toque.some((b) => b.condicao.includes('min-device-height:1000px') && b.corpo.includes('padding-top:96px')), 'tela alta: recuo de 96px');
ok(toque.some((b) => b.condicao.includes('max-device-height:999px')), 'tela baixa: topo enxuto');
ok(toque.every((b) => !b.condicao.split('device-height').join('').includes('height')), 'nenhuma regra de toque usa media por height');
ok(toque.every((b) => !/\d[dsl]?vh/.test(b.corpo)), 'nenhuma regra de toque usa unidade de altura da janela');

const ini = fora.indexOf('body{');
const corpo = fora.slice(ini, fora.indexOf('}', ini));
ok(corpo.includes('display:grid') && corpo.includes('place-items:center') && corpo.includes('min-height:100vh'), 'no computador continua centralizada');
ok(!fora.includes('align-items:start'), 'prender no alto só vale dentro de @media');

console.log(falhas ? `\n${falhas} falha(s)` : '\ntudo certo');
process.exit(falhas ? 1 : 0);

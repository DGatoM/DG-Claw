'use strict';
/* tema.js: o primeiro script do <head> de todas as telas, síncrono, para a tela já nascer no tema certo.
   Escolhas: claro, classico, escuro, auto (segue o aparelho). O que vale, nesta ordem:
   1. localStorage 'dgclaw-tema' deste aparelho (valor desconhecido é o mesmo que nada);
   2. o padrão da marca, que o servidor escreveu em <html data-tema="...">;
   3. claro.
   No <html>: data-tema = claro|classico|escuro (o que está na tela) e data-tema-escolha (inclui auto).
   API: window.DGTema.escolha(), atual(), define(valor), aoMudar(fn), ligaControle(). */
(function () {
  if (window.DGTema) return;   // carregado duas vezes: a segunda leria como marca o tema já resolvido
  const CHAVE = 'dgclaw-tema';
  const VALIDOS = ['claro', 'classico', 'escuro', 'auto'];
  const raiz = document.documentElement;
  const daMarca = raiz.getAttribute('data-tema');
  const escuroDoAparelho = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const ouvintes = [];
  let naMemoria = null;      // a escolha feita nesta página, caso o aparelho não deixe gravar

  function lida() {
    try {
      const v = window.localStorage.getItem(CHAVE);
      return VALIDOS.indexOf(v) >= 0 ? v : null;
    } catch (e) {
      console.warn('tema: não consegui ler o armazenamento deste navegador (' + e.message + '); vale o padrão da marca.');
      return null;
    }
  }
  const escolha = () => naMemoria || lida() || (VALIDOS.indexOf(daMarca) >= 0 ? daMarca : 'claro');
  function resolve(v) {
    if (v !== 'auto') return v;
    return escuroDoAparelho && escuroDoAparelho.matches ? 'escuro' : 'claro';
  }
  const atual = () => resolve(escolha());

  /* A barra do navegador acompanha o fundo do tema, lido do CSS para valer também a cor da marca.
     Sem o token (CSS ainda não carregado, ou tela sem o design system) fica o que a página trouxe. */
  function pintaBarra() {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!meta || !window.getComputedStyle) return;
    const cor = window.getComputedStyle(raiz).getPropertyValue('--cor-fundo').trim();
    if (cor) meta.setAttribute('content', cor);
  }
  function aplica() {
    const v = escolha(), novo = resolve(v), antes = raiz.getAttribute('data-tema');
    const escolhaAntes = raiz.getAttribute('data-tema-escolha');
    raiz.setAttribute('data-tema', novo);
    raiz.setAttribute('data-tema-escolha', v);
    pintaBarra();
    if (escolhaAntes === null || (antes === novo && escolhaAntes === v)) return;
    ouvintes.forEach(fn => {
      try { fn(novo, v); } catch (e) { console.warn('tema: um ouvinte falhou ao trocar para ' + novo + ':', e.message); }
    });
  }

  /* Troca na hora e guarda neste aparelho. Devolve false se o valor não existe. */
  function define(valor) {
    if (VALIDOS.indexOf(valor) < 0) {
      console.warn('tema: valor desconhecido "' + valor + '". Use ' + VALIDOS.join(', ') + '.');
      return false;
    }
    naMemoria = valor;
    try { window.localStorage.setItem(CHAVE, valor); }
    catch (e) { console.warn('tema: não consegui gravar neste aparelho (' + e.message + '); vale até fechar a página.'); }
    aplica();
    return true;
  }

  /* O controle "Tema" do menu. O menu entra depois deste script, então a casca chama isto de novo. */
  function ligaControle() {
    const grupo = document.getElementById('mlTema');
    if (!grupo || grupo.getAttribute('data-ligado')) return;
    grupo.setAttribute('data-ligado', '1');
    const botoes = Array.from(grupo.querySelectorAll('[role="radio"]'));
    function pinta() {
      const v = escolha();
      botoes.forEach(b => {
        const marcado = b.getAttribute('data-tema-op') === v;
        b.setAttribute('aria-checked', marcado ? 'true' : 'false');
        b.tabIndex = marcado ? 0 : -1;
      });
    }
    botoes.forEach((b, i) => {
      b.addEventListener('click', () => { define(b.getAttribute('data-tema-op')); pinta(); });
      b.addEventListener('keydown', e => {
        const passo = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
        if (!passo) return;
        e.preventDefault();
        const alvo = botoes[(i + passo + botoes.length) % botoes.length];
        define(alvo.getAttribute('data-tema-op'));
        pinta();
        alvo.focus();
      });
    });
    ouvintes.push(pinta);
    pinta();
  }

  window.DGTema = { escolha, atual, define, aoMudar: fn => ouvintes.push(fn), ligaControle };
  aplica();

  if (escuroDoAparelho && escuroDoAparelho.addEventListener) escuroDoAparelho.addEventListener('change', aplica);
  window.addEventListener('storage', e => {
    if (e.key !== CHAVE && e.key !== null) return;
    naMemoria = null;
    aplica();
  });
  // As folhas de estilo só existem depois deste script: a cor da barra é relida quando elas chegam.
  window.addEventListener('load', pintaBarra);
  function pronto() { pintaBarra(); ligaControle(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', pronto);
  else pronto();
})();

'use strict';
/* login-cartao.js: a parte pura do cartão "Conectar o seu Claude/Codex" da conversa.

   Sem DOM e sem rede: decide qual provedor o cartão mostra, se o texto digitado é o
   comando /login e o que o cartão exibe em cada estado do login. O desenho e as chamadas
   ficam em conversa.js; aqui fica o que se pode testar com node:test (web/test/login-cartao.test.js). */
(function (raiz, fabrica) {
  const m = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else raiz.DGLoginCartao = m;
})(this, function () {
  /** "/login" sozinho, sem diferenciar maiúsculas nem espaços nas pontas. */
  function ehComandoLogin(texto) {
    return typeof texto === 'string' && texto.trim().toLowerCase() === '/login';
  }

  /** O nome que a pessoa conhece: Codex ou Claude (qualquer outra coisa cai em Claude). */
  function nomeProvedor(provedor) {
    return /codex/i.test(String(provedor || '')) ? 'Codex' : 'Claude';
  }

  /** Só abre a página de autorização do tipo de login em curso: a da Claude (que dá um código para colar) ou a do ChatGPT (onde se
      digita o código). É a regra do runner (runner/src/provedores/login.ts), que aceita qualquer prefixo antes de /oauth/authorize
      porque a Claude já usou mais de um. O link passa pelo container do agente, e outro endereço não pode virar página de login. */
  function linkSeguro(u, estado) {
    let l;
    try { l = new URL(u); } catch { return null; }
    if (l.protocol !== 'https:' || l.port || l.username || l.password) return null;
    const oficial = estado === 'aguardando_navegador'
      ? l.hostname === 'auth.openai.com' && l.pathname === '/codex/device'
      : (l.hostname === 'claude.com' || l.hostname === 'claude.ai') && l.pathname.endsWith('/oauth/authorize');
    return oficial ? l.href : null;
  }

  /** O texto de um login em curso sem link para abrir: rejeitado, ou de outra pessoa. A tela não pede código e deixa cancelar. */
  function textoSemLink(d) {
    return d.link ? 'O link recebido não é a página oficial de login. Cancele e tente de novo.' : 'Um login já está em andamento. Espere terminar ou cancele.';
  }

  /** A mensagem de falha sem repetir o título ("O login não deu certo: ...") e, se a tela passar `ctx.traduzFalha`, em linguagem simples. */
  function textoDaFalha(mensagem, ctx) {
    const bruta = String(mensagem == null ? '' : mensagem).trim().replace(/^O login não deu certo[:.]?\s*/i, '');
    if (ctx && typeof ctx.traduzFalha === 'function') return ctx.traduzFalha(bruta);
    return bruta || 'O login terminou sem conectar a conta.';
  }

  /**
   * O que o cartão mostra. `d` é a resposta de GET .../login (estado, link, codigoDispositivo,
   * mensagem, provedor, conferido, precisa_login). `ctx.iniciado` diz se o login foi começado
   * por este cartão (ou visto em andamento): um "concluido" ou "falhou" que sobrou de antes não deve aparecer como novidade.
   *
   * fase: inicio | ja_conectado | preparando | codigo | navegador | concluido | falhou
   */
  function visao(d, ctx) {
    d = d || {};
    const iniciado = !!(ctx && ctx.iniciado);
    const nome = nomeProvedor(d.provedor);
    const agente = (ctx && ctx.agente) || 'O agente';
    let estado = d.estado || 'nenhum';
    if ((estado === 'concluido' || estado === 'falhou') && !iniciado) estado = 'nenhum';
    const base = {
      fase: 'inicio', provedor: nome, titulo: 'Conectar o seu ' + nome, texto: '', passos: [],
      botao: null, link: null, campoCodigo: false, codigoDispositivo: null,
      cancelar: false, fechar: false, entrarDeNovo: false, aviso: '',
    };
    const link = linkSeguro(d.link, estado);
    if (!link && /^aguardando_(codigo|navegador)$/.test(estado)) {
      return Object.assign(base, { fase: 'preparando', texto: textoSemLink(d), cancelar: true, aviso: textoSemLink(d) });
    }
    switch (estado) {
      case 'aguardando_link':
        return Object.assign(base, { fase: 'preparando', texto: 'Preparando o link…', cancelar: true, aviso: 'Preparando o link de login' });
      case 'aguardando_codigo':
        return Object.assign(base, {
          fase: 'codigo', link, campoCodigo: true, cancelar: true,
          passos: ['Toque em Abrir a página de login e entre na sua conta (Continuar com Google ou o seu e-mail).',
                   'Copie o código que aparece no fim.',
                   'Cole o código aqui e toque em Enviar código.'],
          aviso: 'Falta colar o código que a página mostrou',
        });
      case 'aguardando_navegador':
        return Object.assign(base, {
          fase: 'navegador', link, codigoDispositivo: d.codigoDispositivo || null, cancelar: true,
          passos: ['Abra a página de login e entre com a sua conta.', 'Quando a página pedir, digite o código abaixo.'],
          aviso: 'Esperando você terminar o login na página',
        });
      case 'concluido':
        return Object.assign(base, { fase: 'concluido', titulo: 'Conectado!', texto: 'Tudo certo. ' + agente + ' já pode responder.', aviso: 'Conectado' });
      case 'falhou':
        return Object.assign(base, {
          fase: 'falhou', titulo: 'O login não deu certo',
          texto: textoDaFalha(d.mensagem, ctx),
          botao: 'Tentar de novo', fechar: true, aviso: 'O login falhou',
        });
      default: {
        const jaOk = !!(d.conferido && d.conferido.ok === true) && !d.precisa_login;
        if (jaOk) {
          return Object.assign(base, {
            fase: 'ja_conectado', titulo: 'Esta conta já está conectada',
            texto: agente + ' já usa a sua conta do ' + nome + '. Só entre de novo se quiser trocar de conta.',
            fechar: true, entrarDeNovo: true,
          });
        }
        return Object.assign(base, {
          texto: agente + ' precisa da sua conta do ' + nome + ' para responder. Conecte aqui, sem terminal.',
          botao: 'Conectar', fechar: true,
        });
      }
    }
  }

  return { ehComandoLogin, nomeProvedor, linkSeguro, textoSemLink, visao };
});

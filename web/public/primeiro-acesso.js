'use strict';
/* primeiro-acesso.js: lê o token do fragmento (#token), tira ele da barra de endereço,
   manda senha + confirmação ao servidor e, se der certo, entra no chat do Admin. */
(function () {
  const caixa = document.getElementById('erro');
  const form = document.getElementById('form');
  const botao = document.getElementById('salvar');
  const mostra = (txt) => { caixa.textContent = txt; caixa.hidden = false; };

  const token = decodeURIComponent((location.hash || '').replace(/^#/, '')).trim();
  try { history.replaceState(null, '', location.pathname); } catch (e) { /* sem problema */ }

  fetch('/api/login-estado', { cache: 'no-store' }).then((r) => r.json()).then((j) => {
    if (j && j.usuario) {
      // textContent e nós de texto: o nome vem do servidor e nunca entra como HTML.
      const quem = document.getElementById('quem');
      const nome = document.createElement('strong');
      nome.textContent = String(j.usuario);
      quem.replaceChildren('Seu usuário do painel é ', nome, '. Anote: você vai usar para entrar.');
    }
    if (j && j.sem_senha === false) mostra('Este painel já tem senha. Se o link foi usado, entre pelo login normal. Se não foi você, rode no servidor: sudo dgclaw senha trocar');
  }).catch(() => { /* a tela continua valendo sem o nome do usuário */ });

  if (!token) {
    mostra('Faltou o link completo. Abra o endereço inteiro que apareceu no fim da instalação (ele termina com # e uma sequência de letras e números). Se perdeu, rode no servidor: sudo dgclaw primeiro-acesso');
    form.querySelectorAll('input,button').forEach((e) => { e.disabled = true; });
    return;
  }

  /* Olho: mostra e esconde cada senha (igual ao do login). */
  form.querySelectorAll('.ver-senha').forEach((ver) => {
    ver.addEventListener('click', () => {
      const campo = document.getElementById(ver.dataset.alvo);
      const mostrar = campo.type === 'password';
      campo.type = mostrar ? 'text' : 'password';
      ver.setAttribute('aria-pressed', mostrar ? 'true' : 'false');
      const rot = mostrar ? 'Ocultar senha' : 'Mostrar senha';
      ver.setAttribute('aria-label', rot); ver.title = rot;
      ver.querySelector('use').setAttribute('href', '/ds/icones.svg#' + (mostrar ? 'i-eye-off' : 'i-eye'));
      campo.focus();
    });
  });

  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    caixa.hidden = true;
    const senha = document.getElementById('senha').value;
    const confirmacao = document.getElementById('confirmacao').value;
    // Mesma conta do servidor (web/lib/primeiro-acesso.js): iguais depois do NFKC e tamanho em caracteres, não em unidades UTF-16.
    const nfkc = senha.normalize('NFKC');
    const tamanho = Math.min([...senha].length, [...nfkc].length);
    // Validação do produto, em português (o form tem novalidate: sem os balões do navegador).
    const problema = !senha ? ['Digite a senha que você quer usar.', 'senha']
      : tamanho < 12 ? ['A senha precisa ter pelo menos 12 caracteres.', 'senha']
      : !confirmacao ? ['Repita a senha no campo de baixo.', 'confirmacao']
      : nfkc !== confirmacao.normalize('NFKC') ? ['As duas senhas são diferentes. Digite a mesma nas duas.', 'confirmacao'] : null;
    if (problema) { mostra(problema[0]); document.getElementById(problema[1]).focus(); return; }
    botao.disabled = true;
    fetch('/api/primeiro-acesso', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, senha, confirmacao }),
    }).then((r) => r.json().catch(() => ({ ok: false, erro: 'O servidor respondeu algo que não entendi (código ' + r.status + ').' })))
      .then((j) => {
        if (j && j.ok) { location.replace(j.destino || '/a/admin'); return; }
        mostra((j && j.erro) || 'Não foi possível salvar a senha. Tente de novo.');
        botao.disabled = false;
      })
      .catch(() => { mostra('Não consegui falar com o servidor. Confira a conexão e tente de novo.'); botao.disabled = false; });
  });
  // O botão nasce desligado: sem este script o formulário não envia a senha de nenhum jeito.
  botao.disabled = false;
})();

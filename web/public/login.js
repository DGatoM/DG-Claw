'use strict';
/* login.js: preenche o destino (?next=) e a mensagem de erro (?erro=).
   O destino só vale se for um caminho do próprio site (começa com uma barra
   e não com duas), para o login nunca mandar a pessoa para outro endereço. */
(function () {
  const q = new URLSearchParams(location.search);
  let next = q.get('next') || '/';
  if (next.charAt(0) !== '/' || next.charAt(1) === '/' || next.indexOf('\\') >= 0) next = '/';
  document.getElementById('next').value = next;

  /* O servidor manda um código curto em ?erro=. Códigos conhecidos viram frase;
     qualquer outro vira a frase genérica (texto vindo da barra de endereço
     nunca é mostrado como está). */
  const ERRADO = 'Usuário ou senha incorretos. Confira e tente de novo.';
  const LIMITE = 'Muitas tentativas seguidas. Espere alguns minutos e tente de novo.';
  const FRASES = {
    credenciais: ERRADO,
    invalido: ERRADO,
    senha: ERRADO,
    '1': ERRADO,
    limite: LIMITE,
    bloqueado: LIMITE,
    muitas: LIMITE,
    sessao: 'Sua sessão acabou. Entre de novo para continuar.',
    expirada: 'Sua sessão acabou. Entre de novo para continuar.',
    campos: 'Preencha o usuário e a senha.',
    vencida: 'A senha temporária venceu. Peça ao dono do ' + (typeof dsMarca !== 'undefined' ? dsMarca.nome : 'DG Claw') + ' um convite novo.',
    origem: 'Não deu para confirmar de onde veio o pedido. Recarregue a página e tente de novo.',
  };
  if (q.has('erro')) {
    const cod = (q.get('erro') || '').toLowerCase();
    const caixa = document.getElementById('erro');
    let texto = FRASES[cod] || 'Não foi possível entrar. Confira os dados e tente de novo.';
    /* O servidor manda ?espera=<minutos> no bloqueio; só vale se for um número inteiro pequeno. */
    const espera = /^\d{1,4}$/.test(q.get('espera') || '') ? Number(q.get('espera')) : 0;
    if (cod === 'limite' && espera > 0) texto = 'Muitas tentativas seguidas. Tente de novo em ' + espera + ' min.';
    caixa.textContent = texto;
    caixa.hidden = false;
  }
  /* O link do convite traz ?usuario=<e-mail>: o campo já vem preenchido, e a pessoa só digita a senha temporária. */
  const u = q.get('usuario');
  if (u && u.length < 80) {
    document.getElementById('usuario').value = u;
    document.getElementById('campoSenha').focus();
  }

  /* Lembra só o NOME do último usuário que entrou (nunca a senha). Como o envio é um POST comum, o site só
     fica sabendo que deu certo na volta: no envio o nome vira "pendente"; se a página volta com ?erro, a
     tentativa falhou e o pendente é descartado; se ela volta sem erro (a pessoa saiu e entrou de novo), o
     pendente já tinha entrado e vira o último. */
  const CHAVE_ULTIMO = 'dgclaw-ultimo-usuario', CHAVE_PENDENTE = 'dgclaw-usuario-pendente';
  const guarda = (k, v) => { try { if (v) localStorage.setItem(k, v); } catch (e) { /* sem armazenamento: só não lembra */ } };
  try {
    const pendente = sessionStorage.getItem(CHAVE_PENDENTE);
    sessionStorage.removeItem(CHAVE_PENDENTE);
    if (pendente && !q.has('erro')) guarda(CHAVE_ULTIMO, pendente);
  } catch (e) { /* sem armazenamento: só não lembra */ }
  if (!u) {
    let ultimo = '';
    try { ultimo = localStorage.getItem(CHAVE_ULTIMO) || ''; } catch (e) { /* idem */ }
    if (ultimo && ultimo.length < 80) {
      document.getElementById('usuario').value = ultimo;
      document.getElementById('campoSenha').focus();
    }
  }

  /* Tremida curta no formulário quando o login não passa (respeita "reduzir movimento"). */
  const tremer = () => {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const f = document.getElementById('form');
    if (f.animate) f.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'translateX(-4px)' }, { transform: 'translateX(0)' }], { duration: 300, easing: 'ease-in-out' });
  };
  if (q.has('erro')) tremer();

  /* Olho: mostra e esconde a senha. */
  const ver = document.getElementById('verSenha');
  const campo = document.getElementById('campoSenha');
  ver.addEventListener('click', () => {
    const mostrar = campo.type === 'password';
    campo.type = mostrar ? 'text' : 'password';
    ver.setAttribute('aria-pressed', mostrar ? 'true' : 'false');
    const rot = mostrar ? 'Ocultar senha' : 'Mostrar senha';
    ver.setAttribute('aria-label', rot); ver.title = rot;
    ver.querySelector('use').setAttribute('href', '/ds/icones.svg#' + (mostrar ? 'i-eye-off' : 'i-eye'));
    campo.focus();
  });

  /* Envio: o botão mostra o carregando e fica desabilitado (a página volta pelo bfcache com o botão normal). */
  const form = document.getElementById('form');
  const entrar = document.getElementById('entrar');
  form.addEventListener('submit', (ev) => {
    // Validação do produto, em português (o form tem novalidate: sem os balões do navegador).
    const usuarioEl = document.getElementById('usuario');
    const vazios = (usuarioEl.value.trim() ? 0 : 1) + (campo.value ? 0 : 1);
    if (vazios) {
      ev.preventDefault();
      const caixa = document.getElementById('erro');
      caixa.classList.remove('info');
      caixa.textContent = vazios === 2 ? 'Preencha o usuário e a senha.' : (usuarioEl.value.trim() ? 'Digite a sua senha.' : 'Digite o seu usuário.');
      caixa.hidden = false;
      (usuarioEl.value.trim() ? campo : usuarioEl).focus();
      tremer();
      return;
    }
    try { sessionStorage.setItem(CHAVE_PENDENTE, usuarioEl.value.trim()); } catch (e) { /* sem armazenamento: só não lembra */ }
    setTimeout(() => {
      entrar.disabled = true;
      entrar.innerHTML = window.dsCarregando({ rotulo: 'Entrando', tamanho: 'p' }) + '<span>Entrando…</span>';
    }, 0);
  });
  window.addEventListener('pageshow', (ev) => {
    if (!ev.persisted) return;
    entrar.disabled = false; entrar.textContent = 'Entrar';
  });

  /* Instalação sem senha ainda: avisa (em tom neutro, não de erro) para usar o link de primeiro acesso. */
  fetch('/api/login-estado', { cache: 'no-store' }).then((r) => r.json()).then((j) => {
    if (!j || !j.sem_senha) return;
    const caixa = document.getElementById('erro');
    caixa.textContent = j.mensagem || 'Use o link de primeiro acesso que apareceu no fim da instalação.';
    caixa.classList.add('info');
    caixa.hidden = false;
  }).catch(() => { /* sem aviso, o login segue normal */ });
})();

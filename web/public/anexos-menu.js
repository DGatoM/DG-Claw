'use strict';
/* anexos-menu.js: o pop-up do + (Câmera, Fotos, Vídeos, Arquivos). Carregado depois do conversa.js, que
   passa em alterna() a função que recebe os arquivos escolhidos. Cada input é clicado dentro do próprio toque,
   senão o iPhone bloqueia o seletor.

   Android: no seletor "Arquivos" o toque simples escolhe UM e fecha, mesmo com `multiple`
   (marcar vários ali é segurando o dedo). Um input só de foto ou só de vídeo abre a galeria do sistema,
   que marca várias no toque. */
(function () {
  const botao = document.getElementById('btnAnexo');
  const arquivos = document.getElementById('arquivo');
  const campo = document.getElementById('entrada');
  const linha = botao && botao.parentElement;
  if (!botao || !arquivos || !linha) {
    console.warn('anexos-menu: sem #btnAnexo ou #arquivo nesta página, o pop-up do + não foi montado.');
    return;
  }
  const android = /Android/i.test(navigator.userAgent);
  // computador (ponteiro fino) não tem captura de câmera: o item fica escondido
  const semCamera = !!(window.matchMedia && matchMedia('(pointer:fine)').matches);

  let recebe = null;   // a função do conversa.js que põe os arquivos na prévia

  function criaInput(id, accept, extra) {
    const i = document.createElement('input');
    i.type = 'file'; i.id = id; i.accept = accept; i.hidden = true;
    if (extra === 'multiplos') i.multiple = true;
    if (extra === 'camera') i.setAttribute('capture', 'environment');
    arquivos.after(i);
    i.addEventListener('change', () => {
      const fs = Array.from(i.files || []);
      i.value = '';        // escolher o MESMO arquivo de novo tem que disparar
      if (!recebe) { console.error('anexos-menu: ninguém recebe os arquivos escolhidos; o conversa.js precisa passar a função em alterna().'); return; }
      recebe(fs);
    });
    return i;
  }
  const ITENS = [
    { nome: 'Câmera', ico: 'camera', escondido: semCamera,
      input: criaInput('arquivoCamera', 'image/*,video/*', 'camera') },
    { nome: 'Fotos', ico: 'image', input: criaInput('arquivoFotos', 'image/*', 'multiplos') },
    { nome: 'Vídeos', ico: 'video', input: criaInput('arquivoVideos', 'video/*', 'multiplos') },
    // o input de sempre (foto, vídeo, áudio e PDF): o onchange dele fica no conversa.js
    { nome: 'Arquivos', ico: 'paperclip', input: arquivos, nota: android ? 'segure para marcar várias' : '' },
  ];

  const veu = document.createElement('div');
  veu.className = 'anx-veu'; veu.hidden = true;
  const menu = document.createElement('div');
  menu.className = 'anx-menu'; menu.id = 'menuAnexo'; menu.hidden = true;
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'Anexar');
  // o arquivo sobe ao ser escolhido, então o aviso vem antes; ele só some com a certeza de que o filtro está desligado
  const AVISOS = {
    ligada: 'A anonimização não lê fotos, vídeos, áudios nem formatos sem leitor instalado. Eles podem ir como estão, e sobem ao serem escolhidos.',
    duvida: 'Não deu para confirmar se a anonimização está ligada. Qualquer arquivo, até documento de texto, pode ir como está, e sobe ao ser escolhido.',
  };
  const nota = document.createElement('p');
  nota.className = 'anx-nota'; nota.id = 'anexoNota'; nota.hidden = true;
  menu.appendChild(nota);
  menu.setAttribute('aria-describedby', 'anexoNota');
  for (const item of ITENS) {
    const b = document.createElement('button');
    b.type = 'button'; b.tabIndex = -1;
    b.setAttribute('role', 'menuitem');
    b.dataset.anexo = item.input.id;
    b.hidden = !!item.escondido;
    b.innerHTML = `<svg class="ds-ico" aria-hidden="true"><use href="/ds/icones.svg#i-${item.ico}"/></svg>` +
      `<span>${item.nome}${item.nota ? `<small>${item.nota}</small>` : ''}</span>`;
    b.addEventListener('click', () => { fecha(); item.input.click(); });
    menu.appendChild(b);
  }
  linha.append(veu, menu);
  botao.setAttribute('aria-haspopup', 'menu');
  botao.setAttribute('aria-controls', 'menuAnexo');
  botao.setAttribute('aria-expanded', 'false');

  // o voltar do Android fecha o pop-up, onde o navegador tem CloseWatcher (não mexe no histórico)
  let vigia = null;
  const aberto = () => !menu.hidden;
  const visiveis = () => Array.from(menu.querySelectorAll('button:not([hidden])'));

  // o menu abre para cima do campo: com pouca altura (celular deitado, teclado aberto) ele rola por dentro
  function cabeNaTela() {
    const topo = window.visualViewport ? window.visualViewport.offsetTop : 0;
    menu.style.maxHeight = Math.max(64, linha.getBoundingClientRect().top - topo - 16) + 'px';
  }
  window.addEventListener('resize', () => { if (aberto()) cabeNaTela(); });
  if (window.visualViewport) window.visualViewport.addEventListener('resize', () => { if (aberto()) cabeNaTela(); });

  function abre(peloTeclado, anonimizacao) {
    veu.hidden = menu.hidden = false;
    nota.hidden = anonimizacao === 'desligada';
    nota.textContent = AVISOS[anonimizacao] || AVISOS.duvida;
    cabeNaTela();
    botao.setAttribute('aria-expanded', 'true');
    if (window.CloseWatcher) {
      try { vigia = new CloseWatcher(); vigia.onclose = () => fecha(); }
      catch (e) { console.warn('anexos-menu: sem CloseWatcher, o voltar não fecha o pop-up: ' + e.message); }
    }
    // com o teclado aberto o foco fica no campo, para o teclado não piscar
    if (peloTeclado || document.activeElement !== campo) visiveis()[0].focus({ preventScroll: true });
  }
  function fecha(devolveFoco) {
    if (!aberto()) return;
    const tinhaFoco = menu.contains(document.activeElement);
    veu.hidden = menu.hidden = true;
    botao.setAttribute('aria-expanded', 'false');
    if (vigia) { const v = vigia; vigia = null; v.onclose = null; v.destroy(); }
    if (devolveFoco && tinhaFoco) botao.focus({ preventScroll: true });
  }

  // o toque no +, no véu ou num item não tira o foco do campo (o teclado fica quieto)
  const seguraFoco = ev => { if (document.activeElement === campo) ev.preventDefault(); };
  for (const el of [botao, veu, menu]) el.addEventListener('mousedown', seguraFoco);
  veu.addEventListener('click', () => fecha());

  document.addEventListener('keydown', ev => {
    if (!aberto()) return;
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); fecha(true); return; }
    if (ev.key === 'Tab') { fecha(); return; }
    // com o pop-up aberto o foco pode seguir no campo: Enter ali não envia a mensagem sem o anexo
    if (ev.key === 'Enter' && document.activeElement === campo) { ev.preventDefault(); ev.stopPropagation(); return; }
    const l = visiveis(), i = l.indexOf(document.activeElement);
    let para = null;
    if (ev.key === 'ArrowDown') para = l[(i + 1) % l.length];
    else if (ev.key === 'ArrowUp') para = l[i <= 0 ? l.length - 1 : i - 1];
    else if (ev.key === 'Home') para = l[0];
    else if (ev.key === 'End') para = l[l.length - 1];
    if (para) { ev.preventDefault(); para.focus({ preventScroll: true }); }
  }, true);

  window.DGAnexosMenu = {
    fecha, aberto,
    alterna(peloTeclado, aoEscolher, anonimizacao) { recebe = aoEscolher; if (aberto()) fecha(true); else abre(peloTeclado, anonimizacao); },
  };
})();

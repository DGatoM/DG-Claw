// tela.js: a aba Tela.
//
// O QUE ELA É: o navegador do agente (um Chrome que roda dentro do container dele), aberto
// aqui dentro do painel. O dono entra nos sistemas que o agente vai usar (banco, e-mail,
// plataforma de anúncios) e faz o login com as próprias mãos. Depois o agente usa esse mesmo
// navegador, já logado. A senha do dono não passa pela conversa e não fica guardada no agente.
//
// A aba é desenhada inteira por este arquivo (o mesmo padrão do socorro.js e do cofre.js) e
// se pendura sozinha no botão do menu.
//
// O CAMINHO DO WEBSOCKET É CALCULADO DA URL DA PÁGINA, e não de uma configuração. O painel pode
// estar na raiz (/), atrás de um prefixo (/agente/ana/painel) ou atrás do DG Claw Web
// (/p/<agente>), e só a URL que o navegador está usando sabe qual é. O noVNC recebe esse
// caminho no parâmetro `path`, relativo ao host e SEM a barra do começo.

(function () {
  const BASE = window.DGCLAW_BASE || '';
  const ISOLADO = !!window.DGCLAW_ISOLADO;   // dentro da moldura do Web: o WebSocket usa bilhete de uso único
  const ESPERA_SONDA_MS = 8000;
  const REABRIR_MAX = 4;                     // quedas da tela em 1 minuto antes de desistir de reabrir sozinho
  const REABRIR_ESPERA_MS = 2000;

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /**
   * A conta dos caminhos a partir de location.pathname.
   *   "/"                         -> prefixo ""            path "tela/websockify"
   *   "/p/ana/"                   -> prefixo "/p/ana"      path "p/ana/tela/websockify"
   *   "/agente/ana/painel/"       -> prefixo "/agente/ana/painel"
   *   "/p/ana/index.html"         -> igual a "/p/ana/"
   */
  function contaDosCaminhos(pathname, bilhete) {
    const prefixo = String(pathname || '/').replace(/\/index\.html$/, '').replace(/\/+$/, '');
    const websockify = `${prefixo}/tela/websockify`;
    // Isolado: o navegador não manda cabeçalho num WebSocket, então o bilhete de uso único (30 s) vai na query do websockify.
    // Para a sonda (um WebSocket direto) isso basta. Para o noVNC o bilhete vai no FRAGMENTO da página (#dgbilhete=), que o navegador
    // nunca manda em pedido HTTP: o GET do vnc.html não o leva a nenhum dos dois servidores nem a registro. O vnc.html servido
    // (lib/tela-armazenamento.js) lê o fragmento, o apaga da barra e o acrescenta ao WebSocket do noVNC. Um bilhete vale uma
    // conexão só, então o noVNC NÃO reconecta sozinho (reconnect=1 reusaria o bilhete gasto): quem reabre é a aba (aoCairTela).
    const comBilhete = bilhete ? `${websockify}?dgbilhete=${encodeURIComponent(bilhete)}` : websockify;
    const reconexao = bilhete ? '' : '&reconnect=1&reconnect_delay=2000';
    const params = `path=${encodeURIComponent(websockify.replace(/^\//, ''))}&autoconnect=1&resize=scale${reconexao}`;
    const fragmento = bilhete ? `#dgbilhete=${encodeURIComponent(bilhete)}` : '';
    return {
      prefixo,
      websockify,
      websockifyComBilhete: comBilhete,
      path: websockify.replace(/^\//, ''),
      novnc: `${prefixo}/tela/novnc/vnc.html?${params}${fragmento}`,
    };
  }

  // ─── Tutorial ─────────────────────────────────────────────────

  function passosDoTutorial() {
    return [
      {
        chave: 'tela',
        alvo: null,
        titulo: 'O navegador do seu agente, na sua frente',
        corpo: 'Aqui você vê o navegador que o agente usa. Faça login nos sistemas que ele vai usar: ele usa esse mesmo navegador, já logado, e a sua senha nunca passa pela conversa.',
        porque: 'Entregar uma senha ao agente numa mensagem a deixa gravada na conversa. Fazendo o login você mesmo, na tela, o sistema só guarda o "estou logado" no navegador, e a senha fica com você.',
      },
      {
        chave: 'status',
        alvo: '#tela-status',
        titulo: 'Está tudo pronto?',
        corpo: 'Três verificações: a tela está instalada neste agente, a senha da tela já foi definida, e o navegador do agente está de pé. Cada linha diz sim ou não e, embaixo, uma caixa explica o que houve e o que fazer. O que o painel não conseguiu verificar aparece como "não consegui ver", e não como "não".',
        porque: 'Se a tela não abre, a causa quase sempre é uma destas três. Mostrar as três de uma vez poupa você de adivinhar qual faltou.',
      },
      {
        chave: 'abrir',
        alvo: '#tela-abrir',
        titulo: 'Abrir a tela',
        corpo: 'O botão abre o navegador do agente aqui embaixo. O painel primeiro testa a ligação por até 8 segundos; se a conexão passar, a tela aparece e pede a senha da tela. Se o endereço que você usa não deixa a conexão passar, o painel avisa e mostra o endereço alternativo, quando existir.',
        porque: 'A tela usa uma conexão contínua (WebSocket), e alguns endereços de acesso não a deixam passar. Testar antes evita uma tela preta sem explicação.',
      },
      {
        chave: 'senha',
        alvo: '#tela-senha',
        titulo: 'A senha da tela',
        corpo: 'É a segunda porta: além de entrar no painel, quem abre a tela precisa dessa senha. Tem de 6 a 8 caracteres, porque o VNC (o programa que mostra a tela) só olha os 8 primeiros; o painel recusa mais que isso em vez de cortar sem avisar. Trocar a senha desconecta quem estiver vendo a tela agora.',
        porque: 'O navegador do agente fica logado nos seus sistemas, então abrir a tela é quase como sentar no seu computador. Duas senhas, a do painel e a da tela, protegem isso mesmo se uma delas vazar.',
      },
    ];
  }

  function abrirTutorial(comecarEm) {
    if (window.DGTutorial) window.DGTutorial.abrir(passosDoTutorial(), comecarEm);
  }

  // ─── Estado e chamadas ────────────────────────────────────────

  let estado = null;      // resposta do GET /api/tela, ou { erro }
  let aviso = null;       // { tipo: 'ok'|'erro', texto } do formulário de senha
  let sonda = null;       // WebSocket de teste em andamento
  let relogioSonda = null;
  let abrindo = false;
  let carregou = false;   // a aba já foi desenhada uma vez
  let esperandoVnc = false; // depois de gravar a primeira senha, espera o x11vnc subir para abrir a tela

  function raiz() { return document.getElementById('tela-root'); }

  async function chamar(url, opcoes) {
    let res;
    try {
      // Com este cabeçalho o Cloudflare Access responde 401 à sessão vencida, em vez de redirecionar para outra origem.
      res = await fetch(BASE + url, { ...opcoes, headers: { ...(opcoes && opcoes.headers), 'X-Requested-With': 'XMLHttpRequest' } });
    } catch (e) {
      return { ok: false, status: 0, corpo: { error: `Não alcancei o painel: ${e.message}` } };
    }
    if (res.status === 401) { window.location = BASE + '/login.html'; return { ok: false, status: 401, corpo: {} }; }
    let corpo = {};
    try { corpo = await res.json(); } catch { /* sem json: o status diz o que houve */ }
    return { ok: res.ok, status: res.status, corpo };
  }

  function motivoDoErro(r) {
    const c = r.corpo || {};
    if (c.error && c.howToFix) return `${c.error} ${c.howToFix}`;
    return c.error || `O painel respondeu ${r.status}.`;
  }

  // ─── Desenho ──────────────────────────────────────────────────

  function cabecalho() {
    const ajuda = 'O navegador do seu agente, para você fazer login nos sistemas que ele vai usar.';
    return `<div class="app-cabeca">
        <div class="app-cabeca-linha">
          <h2 title="${esc(ajuda)}">Tela</h2>
          <button type="button" class="app-tutorial-abrir" id="tela-tutorial-abrir"
                  title="Uma visita guiada por esta tela, passo a passo.">Tutorial</button>
          <button type="button" class="app-ajuda-secao" data-tutorial="tela"
                  aria-label="Para que serve a tela" title="Para que serve a tela">?</button>
        </div>
        <p>${esc(ajuda)} Ele usa esse mesmo navegador, já logado, e a sua senha nunca passa pela conversa.</p>
      </div>
      <div id="tela-corpo"></div>`;
  }

  function linhaStatus(rotulo, valor, bom, detalhe) {
    const selo = valor === null ? 'nd' : (bom ? 'sim' : 'nao');
    const texto = valor === null ? 'não consegui ver' : (bom ? 'sim' : 'não');
    return `<li class="tela-linha"><span class="tela-selo ${selo}">${texto}</span>
        <span class="tela-rotulo"><b>${esc(rotulo)}</b>${detalhe ? `<span class="tela-detalhe">${esc(detalhe)}</span>` : ''}</span></li>`;
  }

  // A tela só faz sentido com a senha definida: sem ela o x11vnc nem sobe, e o noVNC abriria
  // para uma falha de conexão sem explicação. Então a aba abre direto no formulário.
  function precisaDefinirSenha(s) {
    return !!(s && !s.erro && s.senha_definida === false);
  }

  function blocoProblemas(s) {
    const lista = (s && Array.isArray(s.problemas)) ? s.problemas : [];
    if (!lista.length) return '';
    const itens = lista.map((p) => `<li class="tela-problema ${p.nivel === 'aviso' ? 'aviso' : 'erro'}">
        <strong>${esc(p.texto)}</strong><p>${esc(p.como_resolver)}</p></li>`).join('');
    return `<ul class="tela-problemas">${itens}</ul>`;
  }

  function blocoStatus() {
    const s = estado;
    let corpo;
    if (!s || s.erro) {
      corpo = `<div class="app-erro"><strong>Não consegui ver o estado da tela.</strong><p>${esc(s ? s.erro : 'sem resposta')}</p></div>`;
    } else {
      corpo = `<ul class="tela-lista">
        ${linhaStatus('Tela instalada', s.instalada, s.instalada, s.instalada ? '' : 'o serviço da tela não respondeu neste agente')}
        ${linhaStatus('Senha da tela definida', s.senha_definida, s.senha_definida, s.senha_definida ? '' : 'defina uma abaixo para poder abrir a tela')}
        ${linhaStatus('Navegador do agente respondendo', s.cdp, s.cdp, s.cdp ? '' : 'o agente ainda não consegue usar o navegador')}
      </ul>
      ${blocoProblemas(s)}`;
    }
    return `<div class="cartao" id="tela-status">
        <div class="section-title">Situação
          <button type="button" class="app-ajuda-secao" data-tutorial="status"
                  aria-label="O que a situação mostra" title="O que a situação mostra">?</button>
        </div>${corpo}</div>`;
  }

  function blocoAbrir() {
    const s = estado || {};
    if (precisaDefinirSenha(s)) return '';
    const pronto = s.instalada && s.senha_definida;
    let motivo = '';
    if (!s.instalada) motivo = 'A tela não está instalada neste agente.';
    else if (!s.senha_definida) motivo = 'Defina a senha da tela primeiro (formulário abaixo).';
    return `<div class="cartao" id="tela-abrir">
        <div class="section-title">Abrir a tela
          <button type="button" class="app-ajuda-secao" data-tutorial="abrir"
                  aria-label="Como a tela abre" title="Como a tela abre">?</button>
        </div>
        <div class="tela-botoes">
          <button type="button" class="btn-principal" id="tela-abrir-btn" ${pronto && !abrindo ? '' : 'disabled'}
                  title="${esc(motivo || 'Testa a ligação e abre o navegador do agente aqui embaixo.')}">Abrir a tela</button>
          <button type="button" class="btn-leve" id="tela-fechar-btn" hidden
                  title="Fecha a tela aqui. O navegador do agente continua ligado, com os seus logins.">Fechar a tela</button>
        </div>
        ${motivo ? `<p class="tela-nota">${esc(motivo)}</p>` : ''}
        <div id="tela-resultado" role="status"></div>
        <div id="tela-janela"></div>
      </div>`;
  }

  function blocoSenha() {
    const definida = !!(estado && estado.senha_definida);
    const titulo = definida ? 'Trocar a senha da tela' : 'Defina a senha da tela';
    const porque = definida ? '' : `<div class="tela-primeira" id="tela-primeira-senha"><p><b>Falta só isto para abrir a tela.</b>
          A tela do navegador do agente é protegida por uma senha própria, além do login do painel, porque ali você fica logado nos seus sistemas.
          Escolha uma agora (de 6 a 8 caracteres): depois de gravar, a tela abre sozinha.</p></div>`;
    const aviso_ = aviso
      ? `<div class="${aviso.tipo === 'ok' ? 'cofre-ok' : 'app-erro'} tela-aviso"><p>${esc(aviso.texto)}</p></div>` : '';
    return `<div class="cartao" id="tela-senha">
        <div class="section-title">${titulo}
          <button type="button" class="app-ajuda-secao" data-tutorial="senha"
                  aria-label="Sobre a senha da tela" title="Sobre a senha da tela">?</button>
        </div>
        ${porque}
        <p class="tela-nota">Use de 6 a 8 caracteres, com letras sem acento, números e símbolos do teclado.
          O VNC, o programa que mostra a tela, só usa 8 caracteres, então o painel não aceita mais que isso.
          ${definida ? '<b>Trocar a senha desconecta quem estiver vendo a tela agora.</b>' : ''}</p>
        ${aviso_}
        <form id="tela-form-senha" autocomplete="off">
          <div class="tela-campo"><label for="tela-senha-nova">${definida ? 'Senha nova' : 'Senha da tela'}</label>
            <input type="password" id="tela-senha-nova" autocomplete="new-password" minlength="6" required spellcheck="false"></div>
          <div class="tela-campo"><label for="tela-senha-repetir">Repita a senha</label>
            <input type="password" id="tela-senha-repetir" autocomplete="new-password" minlength="6" required spellcheck="false"></div>
          <button type="submit" class="btn-principal" id="tela-senha-enviar">${definida ? 'Trocar a senha' : 'Definir a senha'}</button>
        </form>
      </div>`;
  }

  // A pessoa está com o cursor no formulário de senha ou já digitou alguma coisa nele.
  function senhaEmUso() {
    const form = document.getElementById('tela-form-senha');
    if (!form) return false;
    return form.contains(document.activeElement)
      || ['tela-senha-nova', 'tela-senha-repetir'].some((id) => { const c = document.getElementById(id); return !!(c && c.value); });
  }

  // Três vagas fixas. A de "Abrir" só é redesenhada quando não há tela aberta: mover um iframe
  // no documento o recarrega, e isso desconectaria quem está usando a tela.
  // `preservarSenha`: na atualização periódica o formulário fica como está enquanto a pessoa o usa.
  function desenhar(preservarSenha) {
    const corpo = document.getElementById('tela-corpo');
    if (!corpo) return;
    if (!document.getElementById('tela-vaga-status')) {
      corpo.innerHTML = '<div id="tela-vaga-status"></div><div id="tela-vaga-abrir"></div><div id="tela-vaga-senha"></div>';
    }
    document.getElementById('tela-vaga-status').innerHTML = blocoStatus();
    if (!preservarSenha || !senhaEmUso()) document.getElementById('tela-vaga-senha').innerHTML = blocoSenha();
    const vagaAbrir = document.getElementById('tela-vaga-abrir');
    const telaAberta = !!vagaAbrir.querySelector('iframe');
    if (!telaAberta) vagaAbrir.innerHTML = blocoAbrir();
    // Sem senha, o formulário vem antes de tudo; com senha, a ordem de sempre (situação, abrir, senha).
    const ordem = precisaDefinirSenha(estado) ? ['senha', 'status', 'abrir'] : ['status', 'abrir', 'senha'];
    const pai = document.getElementById('tela-corpo');
    // Com a tela aberta a ordem não muda: mover o iframe no documento o recarregaria.
    if (!telaAberta && [...pai.children].map((c) => c.id).join() !== ordem.map((v) => `tela-vaga-${v}`).join()) {
      ordem.forEach((v) => pai.appendChild(document.getElementById(`tela-vaga-${v}`)));
    }
    ligarCorpo();
  }

  function ligarCorpo() {
    // `_ligado` evita empilhar ouvintes nos botões da vaga "Abrir", que nem sempre é redesenhada.
    const uma = (el, evento, fn) => { if (el && !el._ligado) { el._ligado = true; el.addEventListener(evento, fn); } };
    document.querySelectorAll('#tela-corpo .app-ajuda-secao[data-tutorial]').forEach((el) => {
      uma(el, 'click', () => abrirTutorial(el.dataset.tutorial));
    });
    uma(document.getElementById('tela-abrir-btn'), 'click', abrirTela);
    uma(document.getElementById('tela-fechar-btn'), 'click', fecharTela);
    const form = document.getElementById('tela-form-senha');
    uma(form, 'submit', enviarSenha);
  }

  // ─── Abrir e fechar ───────────────────────────────────────────

  function mostrarResultado(html) {
    const el = document.getElementById('tela-resultado');
    if (el) el.innerHTML = html;
  }

  function limparSonda() {
    clearTimeout(relogioSonda);
    if (sonda) {
      sonda.onopen = sonda.onerror = sonda.onclose = null;
      try { sonda.close(); } catch { /* já fechada */ }
      sonda = null;
    }
  }

  function falhouConexao() {
    limparSonda();
    abrindo = false;
    const ext = estado && estado.url_externa;
    if (ext && /^https?:\/\//i.test(ext)) {
      mostrarResultado(`<div class="app-erro"><strong>Este endereço não deixa a tela passar.</strong>
        <p>Abra a tela em outra aba:</p>
        <p><a href="${esc(ext)}" target="_blank" rel="noopener">${esc(ext)}</a></p></div>`);
    } else {
      mostrarResultado(`<div class="app-erro"><strong>A conexão da tela não abriu em 8 segundos.</strong>
        <p>Pode ser que o endereço que você está usando não deixe passar a conexão contínua que a tela precisa,
        que a sua sessão no painel tenha vencido (recarregue a página e entre de novo), ou que o serviço da tela
        tenha caído. Este painel não tem um endereço alternativo configurado: peça a quem instalou para configurar
        um, ou para conferir o serviço da tela.</p></div>`);
    }
    const botao = document.getElementById('tela-abrir-btn');
    if (botao) botao.disabled = false;
  }

  /** Isolado: pede ao Web um bilhete de uso único para um WebSocket da Tela (POST pela API, com a credencial da ponte). */
  async function bilheteDaTela() {
    const r = await chamar('/api/dgclaw/bilhete-tela', { method: 'POST' });
    if (!r.ok || !r.corpo || typeof r.corpo.bilhete !== 'string') throw new Error(motivoDoErro(r));
    return r.corpo.bilhete;
  }

  function falhouBilhete(e) {
    limparSonda();
    abrindo = false;
    mostrarResultado(`<div class="app-erro"><strong>Não consegui pedir a permissão para abrir a tela.</strong>
      <p>${esc(e.message)}</p><p>Recarregue a página e tente de novo; se repetir, avise quem instalou o DG Claw.</p></div>`);
    const botao = document.getElementById('tela-abrir-btn');
    if (botao) botao.disabled = false;
  }

  // Testa o WebSocket ANTES de montar o iframe: o noVNC, quando falha, mostra uma tela preta
  // com um aviso pequeno, e a pessoa não saberia o que fazer. A sonda abre e fecha na hora.
  // Isolado: a sonda e o noVNC usam um bilhete cada (uso único).
  async function abrirTela() {
    if (abrindo || precisaDefinirSenha(estado)) return;
    abrindo = true;
    limparSonda();
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    mostrarResultado('<p class="tela-nota">Testando a ligação com a tela...</p>');
    const botao = document.getElementById('tela-abrir-btn');
    if (botao) botao.disabled = true;
    let c;
    try {
      c = contaDosCaminhos(window.location.pathname, ISOLADO ? await bilheteDaTela() : null);
    } catch (e) {
      falhouBilhete(e);
      return;
    }
    try {
      sonda = new WebSocket(`${proto}//${window.location.host}${c.websockifyComBilhete}`);
    } catch (e) {
      falhouConexao();
      return;
    }
    relogioSonda = setTimeout(falhouConexao, ESPERA_SONDA_MS);
    sonda.onopen = async () => {
      limparSonda();
      let url = c.novnc;
      if (ISOLADO) {
        try { url = contaDosCaminhos(window.location.pathname, await bilheteDaTela()).novnc; } catch (e) { falhouBilhete(e); return; }
      }
      abrindo = false;
      montarJanela(url);
    };
    sonda.onerror = falhouConexao;
    sonda.onclose = falhouConexao;
  }

  // Isolado: o noVNC não reconecta sozinho (o bilhete é de uso único). O vnc.html servido avisa, por postMessage, que a
  // conexão caiu (ver lib/tela-armazenamento.js), e a aba reabre com bilhete novo, no máximo REABRIR_MAX vezes por minuto.
  let reaberturas = [];
  function aoCairTela() {
    const agora = Date.now();
    reaberturas = reaberturas.filter((t) => agora - t < 60000);
    if (reaberturas.length >= REABRIR_MAX) {
      fecharTela();
      mostrarResultado(`<div class="app-erro"><strong>A tela caiu ${REABRIR_MAX} vezes em um minuto.</strong>
        <p>Parei de reconectar sozinho. Clique em "Abrir a tela" quando quiser tentar de novo; se continuar caindo, peça ao Admin para conferir o serviço da tela.</p></div>`);
      reaberturas = [];
      return;
    }
    reaberturas.push(agora);
    setTimeout(() => { if (document.querySelector('#tela-janela iframe') && !abrindo) { fecharTela(); abrirTela(); } }, REABRIR_ESPERA_MS);
  }
  if (ISOLADO) {
    window.addEventListener('message', (ev) => {
      const quadro = document.querySelector('#tela-janela iframe');
      if (!quadro || ev.source !== quadro.contentWindow) return;
      const d = ev.data;
      if (d && d.dgclaw === 1 && d.tipo === 'tela-caiu') aoCairTela();
    });
  }

  function montarJanela(url) {
    mostrarResultado('');
    const janela = document.getElementById('tela-janela');
    if (!janela) return;
    janela.innerHTML = `<iframe class="tela-iframe" src="${esc(url)}" title="Tela do navegador do agente" allow="clipboard-read; clipboard-write"></iframe>`;
    const fechar = document.getElementById('tela-fechar-btn');
    if (fechar) fechar.hidden = false;
    const botao = document.getElementById('tela-abrir-btn');
    if (botao) botao.disabled = false;
  }

  function fecharTela() {
    const janela = document.getElementById('tela-janela');
    if (janela) janela.innerHTML = '';
    const fechar = document.getElementById('tela-fechar-btn');
    if (fechar) fechar.hidden = true;
    mostrarResultado('');
    desenhar(true); // o botão acompanha o estado atual (a vaga fica parada com a tela aberta)
  }

  // ─── Senha ────────────────────────────────────────────────────

  async function enviarSenha(ev) {
    ev.preventDefault();
    const a = document.getElementById('tela-senha-nova');
    const b = document.getElementById('tela-senha-repetir');
    const senha = a.value;
    if (senha !== b.value) {
      aviso = { tipo: 'erro', texto: 'As duas senhas não são iguais. Digite de novo nos dois campos.' };
      desenhar();
      return;
    }
    if (senha.length > 8) {
      aviso = { tipo: 'erro', texto: `A senha tem ${senha.length} caracteres e o máximo é 8: o VNC, o programa que mostra a tela, só olha os 8 primeiros e ignoraria o resto. Escolha uma senha de 6 a 8 caracteres.` };
      desenhar();
      return;
    }
    const botao = document.getElementById('tela-senha-enviar');
    if (botao) botao.disabled = true;
    const r = await chamar('/api/tela/senha', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ senha }),
    });
    // O que a pessoa digitou sai da tela de qualquer jeito.
    a.value = ''; b.value = '';
    if (!r.ok) {
      aviso = { tipo: 'erro', texto: motivoDoErro(r) };
      desenhar();
      return;
    }
    const primeira = precisaDefinirSenha(estado);
    aviso = primeira
      ? { tipo: 'ok', texto: 'Senha da tela gravada. Ligando a tela...' }
      : { tipo: 'ok', texto: `Senha da tela gravada. ${(r.corpo.aviso || '').replace(/^./, (x) => x.toUpperCase())}.` };
    const negado = await atualizar();
    if (primeira && !negado) await abrirQuandoOVncSubir();
  }

  // Na primeira senha o x11vnc ainda não tinha subido (a unidade espera o arquivo) e sobe logo
  // depois da gravação. O painel pergunta de novo a cada 1,5 s, por até 20 s, e abre a tela
  // sozinho quando ele responde; assim o dono não cai numa conexão que falha.
  async function abrirQuandoOVncSubir() {
    if (esperandoVnc) return;
    esperandoVnc = true;
    try {
      const ligando = () => mostrarResultado('<p class="tela-nota">Ligando a tela, só um instante...</p>');
      ligando();
      for (let i = 0; i < 14; i++) {
        if (estado && !estado.erro && estado.vnc !== false) break;
        await new Promise((res) => setTimeout(res, 1500));
        if (await atualizar()) return; // acesso negado: a situação já mostra o motivo
        ligando();
      }
      if (estado && estado.vnc === false) {
        mostrarResultado(`<div class="app-erro"><strong>A tela ainda não ligou.</strong>
          <p>A senha foi gravada, mas o programa que mostra a tela não respondeu em 20 segundos. Atualize a página e clique em
          "Abrir a tela". Se continuar assim, peça ao Admin para rodar "dgclaw agente tela" com o nome deste agente.</p></div>`);
        return;
      }
      if (!estado || estado.erro) return; // a situação já mostra o motivo
      abrirTela();
    } finally {
      esperandoVnc = false;
    }
  }

  // ─── Carregar ─────────────────────────────────────────────────

  /** Devolve true quando o acesso foi negado (e a tela, fechada). */
  async function atualizar(preservarSenha) {
    const r = await chamar('/api/tela');
    const antes = estado && estado.senha_definida;
    const valido = r.ok && !!r.corpo && r.corpo.ok === true && typeof r.corpo.senha_definida === 'boolean';
    estado = valido ? r.corpo : { erro: motivoDoErro(r) };
    // Sessão vencida (401), acesso perdido (403), agente sem painel (404), cadeado travado (423) ou
    // resposta que não é o estado da tela (a fachada redirecionou para outra página): nada fica
    // aberto nem digitado. Um 500 ou uma queda de rede passageira não fecha a tela, só redesenha o
    // formulário.
    const negado = [401, 403, 404, 423].includes(r.status) || (r.ok && !valido);
    if (negado) {
      limparSonda();
      abrindo = false;
      fecharTela();
    }
    desenhar(preservarSenha && valido && estado.senha_definida === antes);
    return negado;
  }

  async function carregar() {
    const el = raiz();
    if (!el) return;
    // O painel recarrega a aba aberta a cada minuto (refreshCurrentPanel, no app.js). Redesenhar a
    // aba inteira apagaria o iframe e derrubaria a tela no meio de um login: aqui só o estado muda.
    if (document.getElementById('tela-vaga-abrir')) {
      // No teste de ligação (até 8 s) não há nada a redesenhar.
      if (!abrindo) await atualizar(true);
      return;
    }
    carregou = true;
    el.innerHTML = cabecalho();
    const t = document.getElementById('tela-tutorial-abrir');
    if (t) t.addEventListener('click', () => abrirTutorial(0));
    document.querySelectorAll('#tela-root .app-cabeca .app-ajuda-secao[data-tutorial]')
      .forEach((b) => b.addEventListener('click', () => abrirTutorial(b.dataset.tutorial)));
    const corpo = document.getElementById('tela-corpo');
    if (corpo) corpo.innerHTML = '<div class="app-carregando">Carregando...</div>';
    await atualizar();
  }

  // ─── A aba se pendura sozinha no menu (ver socorro.js) ────────
  const EXPLICACAO = 'O navegador do seu agente, aberto aqui dentro. Faça login nos sistemas que ele vai usar: '
    + 'ele usa esse mesmo navegador, já logado, e a sua senha nunca passa pela conversa.';
  const SUBTITULO = 'o navegador do agente, para você fazer login';

  function pendurar() {
    const aba = document.querySelector('.tab[data-tab="tela"]');
    if (!aba || aba._tela) return;
    aba._tela = true;
    aba.title = EXPLICACAO;
    // Quem carrega a aba na primeira vez é o loadPanel do app.js (clique ou link #aba=tela);
    // o clique seguinte só atualiza o estado.
    aba.addEventListener('click', () => {
      setTimeout(() => {
        const sub = document.getElementById('subtitulo-aba');
        if (sub) sub.textContent = SUBTITULO;
      }, 0);
      if (carregou) atualizar(true);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', pendurar);
  else pendurar();

  // htmlDaAba: o que a aba desenharia para um estado, sem tocar no documento (usado pelos testes).
  function htmlDaAba(s) {
    const anterior = estado;
    estado = s;
    try {
      const semSenha = precisaDefinirSenha(s);
      return {
        primeiro: semSenha ? 'senha' : 'status',
        status: blocoStatus(),
        senha: blocoSenha(),
        abrir: blocoAbrir(),
      };
    } finally {
      estado = anterior;
    }
  }

  window.DGTela = { carregar, abrirTutorial, passosDoTutorial, contaDosCaminhos, htmlDaAba };
})();

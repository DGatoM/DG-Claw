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
  const ESPERA_SONDA_MS = 8000;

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
  function contaDosCaminhos(pathname) {
    const prefixo = String(pathname || '/').replace(/\/index\.html$/, '').replace(/\/+$/, '');
    const websockify = `${prefixo}/tela/websockify`;
    const params = `path=${encodeURIComponent(websockify.replace(/^\//, ''))}&autoconnect=1&resize=scale&reconnect=1&reconnect_delay=2000`;
    return {
      prefixo,
      websockify,
      path: websockify.replace(/^\//, ''),
      novnc: `${prefixo}/tela/novnc/vnc.html?${params}`,
    };
  }

  const SLUG_VALIDO = /^[a-z0-9][a-z0-9-]{0,62}$/;
  const LARGURA_LARGA = '(min-width: 900px)';

  /** O slug do agente, lido de "/p/<slug>/...". Qualquer outro caminho (ou slug inválido) devolve null. */
  function slugDoCaminho(pathname) {
    const m = /^\/p\/([^/]+)(?:\/|$)/.exec(String(pathname == null ? '' : pathname));
    if (!m) return null;
    let slug;
    try { slug = decodeURIComponent(m[1]); } catch { return null; }
    return SLUG_VALIDO.test(slug) ? slug : null;
  }

  /** A página da conversa do agente, no modo compacto que a Tela embute. */
  function urlConversaLado(slug) {
    if (typeof slug !== 'string' || !SLUG_VALIDO.test(slug)) return null;
    return `/a/${encodeURIComponent(slug)}?embutida=1&contexto=tela`;
  }

  /** O quadro da conversa ainda está em /a/<slug> com embutida=1 e contexto=tela? Fora disso o envio perderia `tela: true`. */
  function urlDaConversaValida(pathname, search, slug) {
    if (typeof slug !== 'string' || !SLUG_VALIDO.test(slug)) return false;
    const caminho = String(pathname == null ? '' : pathname).replace(/\/$/, '');
    if (caminho !== `/a/${encodeURIComponent(slug)}`) return false;
    const q = new URLSearchParams(String(search || ''));
    return q.get('embutida') === '1' && q.get('contexto') === 'tela';
  }

  /**
   * O que fazer quando o quadro da conversa carrega uma página: 'manter' (conversa válida, login ou cadeado,
   * cuja volta já guarda o next), 'repor' (a conversa sem os parâmetros da Tela) ou 'janela' (qualquer outra
   * página da mesma origem, que abre na janela principal).
   */
  function destinoDoQuadro(pathname, search, slug) {
    if (urlDaConversaValida(pathname, search, slug)) return 'manter';
    const caminho = String(pathname == null ? '' : pathname);
    if (caminho === '/login' || caminho === '/cadeado') return 'manter';
    if (typeof slug === 'string' && SLUG_VALIDO.test(slug) && caminho.replace(/\/$/, '') === `/a/${encodeURIComponent(slug)}`) return 'repor';
    return 'janela';
  }

  /**
   * O que a conversa embutida avisou: { ocupado } ou null. Só vale mensagem da mesma origem,
   * vinda da janela do iframe da conversa e com o formato combinado.
   */
  function mensagemDaConversa(ev, origem, janelaEsperada) {
    if (!ev || !janelaEsperada || ev.origin !== origem || ev.source !== janelaEsperada) return null;
    const d = ev.data;
    if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
    if (d.tipo !== 'dgclaw:tela-conversa' || typeof d.ocupado !== 'boolean') return null;
    return { ocupado: d.ocupado };
  }

  // ─── Tutorial ─────────────────────────────────────────────────

  // O botão "Tela cheia" só existe com a tela aberta; sem ele o passo é uma explicação solta.
  function alvoTelaCheia() {
    const b = typeof document.getElementById === 'function' ? document.getElementById('tela-cheia-btn') : null;
    return b && !b.hidden ? '#tela-cheia-btn' : null;
  }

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
        chave: 'senha',
        alvo: '#tela-senha',
        titulo: 'A senha da tela',
        corpo: 'Fica no topo porque é a primeira coisa que você precisa. No primeiro acesso, o cartão "Primeiro acesso? Crie a senha da Tela" pede uma senha de 6 a 8 caracteres (o VNC, o programa que mostra a tela, só olha os 8 primeiros, e o painel recusa mais que isso em vez de cortar sem avisar). Depois que ela existe, o cartão encolhe e o botão "Alterar senha" mostra o formulário de troca. Trocar a senha desconecta quem estiver vendo a tela agora.',
        porque: 'O navegador do agente fica logado nos seus sistemas, então abrir a tela é quase como sentar no seu computador. Duas senhas, a do painel e a da tela, protegem isso mesmo se uma delas vazar.',
      },
      {
        chave: 'status',
        alvo: '#tela-status',
        titulo: 'Está tudo pronto?',
        corpo: 'Três selos numa linha: a tela está instalada neste agente, a senha da tela já foi definida, e o navegador do agente está de pé. O que o painel não conseguiu verificar aparece como "não consegui ver", e não como "não". Se algo estiver errado, uma caixa embaixo explica o que houve e o que fazer.',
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
        chave: 'cheia',
        alvo: alvoTelaCheia(),
        titulo: 'Tela cheia',
        corpo: 'Com a tela aberta, o botão "Tela cheia" faz o navegador do agente ocupar a janela inteira. A barra de cima tem o botão para sair (ou use a tecla Esc). Enquanto o agente trabalha, as bordas da tela brilham em azul e a barra avisa "O agente está trabalhando".',
        porque: 'Serve para mostrar a um cliente o agente mexendo no navegador em tempo real, sem trocar de aba e com tudo bem grande.',
      },
      {
        chave: 'conversa',
        alvo: null,
        titulo: 'Conversa ao lado',
        corpo: 'Na tela cheia, a conversa com o agente começa recolhida, para não aparecer numa apresentação: ela abre pelo botão Conversa, no topo, numa coluna à direita (no celular, numa gaveta). Tudo que você manda dali chega ao agente marcado como vindo da Tela, então dá para dizer "preenche aí pra mim" e ele entende que é sobre o que está na tela. A coluna só aparece quando o painel é aberto pelo DG Claw.',
        porque: 'Você vê o agente trabalhando e conversa com ele no mesmo lugar, sem sair da tela cheia.',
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
  let senhaAberta = false;  // o formulário de troca de senha está aberto (só vale com senha já definida)
  let telaCheia = false;    // a tela ocupa a janela inteira
  let conversaColuna = false; // largura grande: a coluna da conversa está à mostra (começa recolhida a cada tela cheia)
  let conversaGaveta = false; // largura pequena: a gaveta da conversa está aberta
  let agenteOcupado = false;  // a conversa embutida avisou que o agente está trabalhando (vale enquanto o iframe existir)
  let vigiaPainel = null;     // MutationObserver da seção Tela do painel (sair dela desliga a tela cheia)
  let mediaLarga = null;      // matchMedia da largura, com o ouvinte que alterna coluna e gaveta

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

  function seloStatus(rotulo, valor) {
    const classe = valor === null ? 'nd' : (valor ? 'sim' : 'nao');
    const texto = valor === null ? 'não consegui ver' : (valor ? 'sim' : 'não');
    return `<li class="tela-chip ${classe}">${esc(rotulo)}: <b>${texto}</b></li>`;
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
      corpo = `<ul class="tela-chips">
        ${seloStatus('Instalada', s.instalada)}
        ${seloStatus('Senha', s.senha_definida)}
        ${seloStatus('Navegador', s.cdp)}
      </ul>
      ${blocoProblemas(s)}`;
    }
    return `<div class="cartao tela-situacao" id="tela-status">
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
    else if (!s.senha_definida) motivo = 'Defina a senha da tela primeiro (cartão no topo).';
    return `<div class="cartao" id="tela-abrir">
        <div class="section-title">Abrir a tela
          <button type="button" class="app-ajuda-secao" data-tutorial="abrir"
                  aria-label="Como a tela abre" title="Como a tela abre">?</button>
        </div>
        <div class="tela-botoes">
          <button type="button" class="btn-principal" id="tela-abrir-btn" ${pronto && !abrindo ? '' : 'disabled'}
                  title="${esc(motivo || 'Testa a ligação e abre o navegador do agente aqui embaixo.')}">Abrir a tela</button>
          <button type="button" class="btn-leve" id="tela-cheia-btn" hidden
                  title="Abre a tela do agente ocupando a janela inteira, com a conversa ao lado.">Tela cheia</button>
          <button type="button" class="btn-leve" id="tela-fechar-btn" hidden
                  title="Fecha a tela aqui. O navegador do agente continua ligado, com os seus logins.">Fechar a tela</button>
        </div>
        ${motivo ? `<p class="tela-nota">${esc(motivo)}</p>` : ''}
        <div id="tela-resultado" role="status"></div>
        <div id="tela-janela"></div>
      </div>`;
  }

  function formularioSenha(definida) {
    return `<form id="tela-form-senha" autocomplete="off">
          <div class="tela-campo"><label for="tela-senha-nova">${definida ? 'Senha nova' : 'Senha da tela'}</label>
            <input type="password" id="tela-senha-nova" autocomplete="new-password" minlength="6" required spellcheck="false"></div>
          <div class="tela-campo"><label for="tela-senha-repetir">Repita a senha</label>
            <input type="password" id="tela-senha-repetir" autocomplete="new-password" minlength="6" required spellcheck="false"></div>
          <button type="submit" class="btn-principal" id="tela-senha-enviar">${definida ? 'Trocar a senha' : 'Definir a senha'}</button>
        </form>`;
  }

  // Sem senha: cartão de destaque com o formulário sempre à mostra. Com senha: uma linha e um
  // botão que abre o formulário de troca (que também abre sozinho se houver erro para mostrar).
  function blocoSenha() {
    const definida = !!(estado && estado.senha_definida);
    const aviso_ = aviso
      ? `<div class="${aviso.tipo === 'ok' ? 'cofre-ok' : 'app-erro'} tela-aviso"><p>${esc(aviso.texto)}</p></div>` : '';
    const ajuda = `<button type="button" class="app-ajuda-secao" data-tutorial="senha"
                  aria-label="Sobre a senha da tela" title="Sobre a senha da tela">?</button>`;
    const regras = `<p class="tela-nota">Use de 6 a 8 caracteres, com letras sem acento, números e símbolos do teclado.
          O VNC, o programa que mostra a tela, só usa 8 caracteres, então o painel não aceita mais que isso.
          ${definida ? '<b>Trocar a senha desconecta quem estiver vendo a tela agora.</b>' : ''}</p>`;
    if (!definida) {
      return `<div class="cartao tela-destaque" id="tela-senha">
        <div class="section-title">Primeiro acesso? Crie a senha da Tela ${ajuda}</div>
        <div class="tela-primeira" id="tela-primeira-senha"><p><b>Falta só isto para abrir a tela.</b>
          A tela do navegador do agente é protegida por uma senha própria, além do login do painel, porque ali você fica logado nos seus sistemas.
          Escolha uma agora (de 6 a 8 caracteres): depois de gravar, a tela abre sozinha.</p></div>
        ${regras}
        ${aviso_}
        ${formularioSenha(false)}
      </div>`;
    }
    const aberto = senhaAberta || !!(aviso && aviso.tipo === 'erro');
    return `<div class="cartao tela-senha-compacta" id="tela-senha">
        <div class="tela-senha-linha">
          <p>Senha da Tela definida. Ao abrir a Tela, digite essa senha (é diferente da senha do painel).</p>
          <button type="button" class="btn-leve" id="tela-senha-alterar" aria-expanded="${aberto}">${aberto ? 'Cancelar' : 'Alterar senha'}</button>
          ${ajuda}
        </div>
        ${aviso_}
        ${aberto ? `${regras}${formularioSenha(true)}` : ''}
      </div>`;
  }

  // A pessoa está com o cursor no formulário de senha ou já digitou alguma coisa nele.
  function senhaEmUso() {
    const form = document.getElementById('tela-form-senha');
    if (!form) return false;
    return form.contains(document.activeElement)
      || ['tela-senha-nova', 'tela-senha-repetir'].some((id) => { const c = document.getElementById(id); return !!(c && c.value); });
  }

  // Três vagas fixas, sempre nesta ordem: senha, situação, abrir. A de "Abrir" só é redesenhada
  // quando não há tela aberta: mover ou refazer um iframe no documento o recarrega, e isso
  // desconectaria quem está usando a tela.
  // `preservarSenha`: na atualização periódica o formulário fica como está enquanto a pessoa o usa.
  function desenhar(preservarSenha) {
    const corpo = document.getElementById('tela-corpo');
    if (!corpo) return;
    if (!document.getElementById('tela-vaga-status')) {
      corpo.innerHTML = '<div id="tela-vaga-senha"></div><div id="tela-vaga-status"></div><div id="tela-vaga-abrir"></div>';
    }
    document.getElementById('tela-vaga-status').innerHTML = blocoStatus();
    if (!preservarSenha || !senhaEmUso()) document.getElementById('tela-vaga-senha').innerHTML = blocoSenha();
    const vagaAbrir = document.getElementById('tela-vaga-abrir');
    if (!vagaAbrir.querySelector('iframe')) vagaAbrir.innerHTML = blocoAbrir();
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
    uma(document.getElementById('tela-cheia-btn'), 'click', entrarTelaCheia);
    uma(document.getElementById('tela-senha-alterar'), 'click', () => {
      const aberto = senhaAberta || !!(aviso && aviso.tipo === 'erro');
      senhaAberta = !aberto;
      aviso = null;
      desenhar(false);
    });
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

  // Testa o WebSocket ANTES de montar o iframe: o noVNC, quando falha, mostra uma tela preta
  // com um aviso pequeno, e a pessoa não saberia o que fazer. A sonda abre e fecha na hora.
  function abrirTela() {
    if (abrindo || precisaDefinirSenha(estado)) return;
    abrindo = true;
    limparSonda();
    const c = contaDosCaminhos(window.location.pathname);
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    mostrarResultado('<p class="tela-nota">Testando a ligação com a tela...</p>');
    const botao = document.getElementById('tela-abrir-btn');
    if (botao) botao.disabled = true;
    try {
      sonda = new WebSocket(`${proto}//${window.location.host}${c.websockify}`);
    } catch (e) {
      falhouConexao();
      return;
    }
    relogioSonda = setTimeout(falhouConexao, ESPERA_SONDA_MS);
    sonda.onopen = () => {
      limparSonda();
      abrindo = false;
      montarJanela(c.novnc);
    };
    sonda.onerror = falhouConexao;
    sonda.onclose = falhouConexao;
  }

  // Tudo o que a tela cheia precisa (barra, coluna e gaveta da conversa) nasce aqui, junto com o
  // iframe da tela, numa única montagem. Depois disso nada é movido nem refeito dentro de
  // #tela-janela: só classes mudam, e o iframe da conversa é criado e removido dentro do contêiner
  // próprio dele, conforme a conversa esteja à vista ou não.
  function montarJanela(url) {
    mostrarResultado('');
    const janela = document.getElementById('tela-janela');
    if (!janela) return;
    janela.innerHTML = `<div class="tela-barra" id="tela-barra">
        <span class="tela-barra-titulo">Tela do agente</span>
        <span class="tela-barra-ocupado" id="tela-barra-ocupado" hidden>O agente está trabalhando</span>
        <span class="tela-barra-aviso" id="tela-barra-aviso" hidden>A conversa ao lado só aparece quando o painel é aberto pelo DG Claw.</span>
        <span class="tela-barra-espaco"></span>
        <button type="button" class="tela-barra-btn" id="tela-conversa-btn" hidden aria-label="Conversa com o agente" aria-expanded="false"><span aria-hidden="true">&#9776;</span> Conversa</button>
        <button type="button" class="tela-barra-btn" id="tela-sair-cheia-btn" aria-label="Sair da tela cheia" title="Sair da tela cheia (Esc)"><span aria-hidden="true">&#10005;</span></button>
      </div>
      <div class="tela-palco">
        <div class="tela-area"><iframe class="tela-iframe" src="${esc(url)}" title="Tela do navegador do agente" allow="clipboard-read; clipboard-write"></iframe></div>
        <div class="tela-conversa-fundo" id="tela-conversa-fundo"></div>
        <aside class="tela-conversa" id="tela-conversa" aria-label="Conversa com o agente">
          <button type="button" class="tela-barra-btn tela-conversa-fechar" id="tela-conversa-fechar" aria-label="Fechar a conversa e voltar para a Tela"><span aria-hidden="true">&#8250;</span> Voltar para a Tela</button>
          <div class="tela-conversa-corpo" id="tela-conversa-corpo"></div>
        </aside>
      </div>`;
    const dentro = (id) => document.getElementById(id);
    const ligar = (id, fn) => { const el = dentro(id); if (el) el.addEventListener('click', fn); };
    ligar('tela-sair-cheia-btn', sairTelaCheia);
    ligar('tela-conversa-btn', alternarConversa);
    ligar('tela-conversa-fechar', () => { conversaGaveta = false; aplicarModo(); });
    ligar('tela-conversa-fundo', () => { conversaGaveta = false; aplicarModo(); });
    if (window.matchMedia) {
      mediaLarga = window.matchMedia(LARGURA_LARGA);
      if (mediaLarga.addEventListener) mediaLarga.addEventListener('change', aoMudarLargura);
    }
    vigiarSecaoDoPainel();
    for (const id of ['tela-fechar-btn', 'tela-cheia-btn']) {
      const b = document.getElementById(id);
      if (b) b.hidden = false;
    }
    const botao = document.getElementById('tela-abrir-btn');
    if (botao) botao.disabled = false;
  }

  function fecharTela() {
    sairTelaCheia();
    agenteOcupado = false;       // o iframe da conversa some junto: o último estado deixa de valer
    if (mediaLarga && mediaLarga.removeEventListener) mediaLarga.removeEventListener('change', aoMudarLargura);
    mediaLarga = null;
    const janela = document.getElementById('tela-janela');
    if (janela) janela.innerHTML = '';
    for (const id of ['tela-fechar-btn', 'tela-cheia-btn']) {
      const b = document.getElementById(id);
      if (b) b.hidden = true;
    }
    mostrarResultado('');
    desenhar(true); // o botão acompanha o estado atual (a vaga fica parada com a tela aberta)
  }

  // ─── Tela cheia e conversa ao lado ────────────────────────────

  function ehLarga() { return !!(window.matchMedia && window.matchMedia(LARGURA_LARGA).matches); }

  function alternarClasse(el, nome, ligada) {
    if (el && el.classList) el.classList.toggle(nome, !!ligada);
  }

  function mostrar(id, visivel) {
    const el = document.getElementById(id);
    if (el) el.hidden = !visivel;
  }

  // Põe na tela o que as variáveis dizem. Só classes e atributos mudam: nada é movido.
  function aplicarModo() {
    const janela = document.getElementById('tela-janela');
    if (!janela) return;
    sincronizarConversa();
    alternarClasse(janela, 'tela-cheia', telaCheia);
    alternarClasse(janela, 'conv-recolhida', !conversaColuna);
    alternarClasse(janela, 'conv-gaveta', conversaGaveta);
    alternarClasse(janela, 'tela-agente-ativo', telaCheia && agenteOcupado);
    const slug = slugDoCaminho(window.location.pathname);
    mostrar('tela-conversa-btn', slug !== null);
    mostrar('tela-barra-aviso', slug === null);
    mostrar('tela-barra-ocupado', telaCheia && agenteOcupado);
    const btn = document.getElementById('tela-conversa-btn');
    if (btn && btn.setAttribute) btn.setAttribute('aria-expanded', String(conversaVisivel()));
    if (document.body && document.body.style) document.body.style.overflow = telaCheia ? 'hidden' : '';
  }

  function conversaVisivel() { return ehLarga() ? conversaColuna : conversaGaveta; }

  // A conversa só existe enquanto está à vista (tela cheia, coluna ou gaveta aberta, seção Tela ativa).
  // Fora disso o iframe é removido do documento (com src em branco antes, para o navegador descarregar de
  // verdade): sem quadro escondido não há microfone aberto, áudio tocando nem "estou vendo" sem ninguém
  // olhando. O texto ainda não enviado se perde ao recolher.
  function sincronizarConversa() {
    const corpo = document.getElementById('tela-conversa-corpo');
    if (!corpo) return;
    const ifr = document.getElementById('tela-conversa-iframe');
    const aVista = telaCheia && conversaVisivel() && secaoTelaAtiva();
    if (!aVista) {
      if (ifr) {
        ifr.src = 'about:blank';
        if (typeof ifr.remove === 'function') ifr.remove();
        else corpo.innerHTML = '';
      }
      agenteOcupado = false;     // o aviso do quadro que sumiu não vale mais
      return;
    }
    if (ifr) return;
    const url = urlConversaLado(slugDoCaminho(window.location.pathname));
    if (!url) return;
    corpo.innerHTML = `<iframe class="tela-conversa-iframe" id="tela-conversa-iframe" src="${esc(url)}" title="Conversa com o agente"></iframe>`;
    const novo = document.getElementById('tela-conversa-iframe');
    if (novo && typeof novo.addEventListener === 'function') {
      novo.addEventListener('load', () => {
        let destino = 'repor'; let loc = null;
        try {
          loc = novo.contentWindow.location;
          destino = destinoDoQuadro(loc.pathname, loc.search, slugDoCaminho(window.location.pathname));
        } catch { destino = 'repor'; }
        if (destino === 'janela') {
          try {
            const u = new URL(loc.href);
            if (u.origin === window.location.origin && (u.protocol === 'https:' || u.protocol === 'http:')) window.location.href = u.href;
          } catch { /* endereço inválido: não navega a janela; o quadro é reposto abaixo */ }
        }
        if (destino !== 'manter') novo.src = url;
      });
    }
  }

  // A seção Tela do painel está à vista? Sem o elemento da seção (testes, painel fora do padrão) vale como sim.
  function secaoTelaAtiva() {
    const secao = document.getElementById('panel-tela');
    return !secao || !secao.classList || secao.classList.contains('active');
  }

  // Trocar de seção do painel (clique no menu ou #aba=...) tira a tela cheia e, com ela, a conversa.
  function aoSairDaSecao() {
    if (telaCheia && !secaoTelaAtiva()) sairTelaCheia();
  }

  function aoMudarHash() {
    const m = /^#aba=([^&]*)/.exec(window.location.hash || '');
    if (!m) return;
    let aba = m[1];
    try { aba = decodeURIComponent(aba); } catch (e) { /* hash malformado: vale como veio */ }
    if (aba !== 'tela' && telaCheia) sairTelaCheia();
  }

  function vigiarSecaoDoPainel() {
    if (vigiaPainel || typeof MutationObserver !== 'function') return;
    const secao = document.getElementById('panel-tela');
    if (!secao) return;
    vigiaPainel = new MutationObserver(aoSairDaSecao);
    vigiaPainel.observe(secao, { attributes: true, attributeFilter: ['class'] });
  }

  function entrarTelaCheia() {
    if (!document.getElementById('tela-barra')) return;
    telaCheia = true;
    conversaColuna = false;
    conversaGaveta = false;
    aplicarModo();
  }

  function sairTelaCheia() {
    if (!telaCheia) return;
    telaCheia = false;
    conversaGaveta = false;
    aplicarModo();
  }

  function alternarConversa() {
    if (ehLarga()) conversaColuna = !conversaColuna;
    else conversaGaveta = !conversaGaveta;
    aplicarModo();
  }

  function aoMudarLargura() {
    conversaColuna = false;
    conversaGaveta = false;
    aplicarModo();
  }

  // Aba do navegador em segundo plano: a conversa recolhe e o quadro sai do documento. Ao voltar, só abre pelo botão.
  function aoMudarVisibilidade() {
    if (document.visibilityState !== 'hidden') return;
    conversaColuna = false;
    conversaGaveta = false;
    aplicarModo();
  }

  function aoApertarTecla(ev) {
    if (telaCheia && ev && ev.key === 'Escape') sairTelaCheia();
  }

  function aoReceberMensagem(ev) {
    const ifr = document.getElementById('tela-conversa-iframe');
    const m = mensagemDaConversa(ev, window.location.origin, ifr ? ifr.contentWindow : null);
    if (!m) return;
    agenteOcupado = m.ocupado;
    aplicarModo();
  }

  if (typeof document.addEventListener === 'function') document.addEventListener('keydown', aoApertarTecla);
  if (typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', aoMudarVisibilidade);
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('message', aoReceberMensagem);
    window.addEventListener('hashchange', aoMudarHash);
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
    senhaAberta = false;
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
      return {
        primeiro: 'senha',
        status: blocoStatus(),
        senha: blocoSenha(),
        abrir: blocoAbrir(),
      };
    } finally {
      estado = anterior;
    }
  }

  window.DGTela = { carregar, abrirTutorial, passosDoTutorial, contaDosCaminhos, htmlDaAba, slugDoCaminho, urlConversaLado, urlDaConversaValida, destinoDoQuadro, mensagemDaConversa };
})();

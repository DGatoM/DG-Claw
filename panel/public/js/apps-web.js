// apps-web.js: os apps com tela própria, dentro da aba Apps, e os botões dos fixados no menu.
//
// Quem publica é o DG Claw Web, na raiz da origem (/api/apps-web), fora do painel do agente. Sem o Web na frente
// não há o que publicar. Nome, ícone e endereço vêm do agente: entram na tela só por textContent.

(function () {
  const BASE = window.DGCLAW_BASE || '';
  const SLUG = (BASE.match(/^\/p\/([^/]+)/) || [])[1] || '';
  const SEM_WEB = 'Publicar um app com endereço próprio precisa do DG Claw Web na frente deste painel.';
  const ESTADOS = {
    ativo: 'no ar',
    aguardando: 'configurando',
    aguardando_dns: 'esperando o DNS',
    proxy_externo: 'falta o seu proxy',
    erro: 'com erro',
    suspensa: 'suspensa',
  };
  // A aba se redesenha a cada minuto: o que a pessoa digitou e o último aviso sobrevivem aqui.
  const digitado = new Map();
  const avisos = new Map();
  let ultimos = [];

  function no(tag, classe, texto) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto != null) e.textContent = texto;
    return e;
  }

  async function chamar(metodo, caminho, corpo) {
    let res;
    try {
      res = await fetch(caminho, {
        method: metodo,
        credentials: 'same-origin',
        cache: 'no-store',
        headers: corpo ? { 'Content-Type': 'application/json' } : undefined,
        body: corpo ? JSON.stringify(corpo) : undefined,
      });
    } catch (e) {
      return { ok: false, motivo: `Não alcancei o DG Claw: ${e.message}` };
    }
    let dados = null;
    try { dados = await res.json(); } catch { /* resposta sem json: tratada abaixo */ }
    if (res.ok && dados) return { ok: true, dados };
    if (res.status === 403) return { ok: false, motivo: (dados && dados.erro) || 'Só o dono do painel publica apps.' };
    return { ok: false, motivo: (dados && dados.erro) || (res.status === 404 ? SEM_WEB : `O DG Claw respondeu ${res.status}.`) };
  }

  const consultar = () => chamar('GET', '/api/apps-web?agente=' + encodeURIComponent(SLUG));

  function link(url, texto, classe) {
    const a = no('a', classe, texto);
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  }

  function cartao(app, publicado, redesenhar) {
    const c = no('article', 'app-card app-web-card');
    const topo = no('header', 'app-card-topo');
    const titulo = no('div');
    titulo.append(no('h3', null, `${app.icone ? app.icone + ' ' : ''}${app.nome}`));
    titulo.append(no('span', 'app-card-meta', app.porta ? `App com tela própria, na porta ${app.porta} do agente` : 'App com tela própria'));
    topo.append(titulo);
    if (publicado) {
      const estado = publicado.situacao.estado;
      topo.append(no('span', `app-web-estado est-${ESTADOS[estado] ? estado : 'erro'}`, ESTADOS[estado] || estado));
    }
    c.append(topo);

    const aviso = avisos.get(app.key);
    if (publicado) {
      c.append(link(publicado.url, publicado.host, 'app-web-endereco'));
      if (publicado.porta !== app.porta && app.porta) {
        c.append(no('p', 'app-web-aviso', `O agente agora declara a porta ${app.porta}, e a publicada é a ${publicado.porta}. Despublique e publique de novo.`));
      }
      if (publicado.situacao.mensagem) c.append(no('p', 'app-web-texto', publicado.situacao.mensagem));
      else if (publicado.situacao.estado !== 'ativo') c.append(no('p', 'app-web-texto', publicado.instrucoes));
      const acoes = no('div', 'app-web-acoes');
      acoes.append(link(publicado.url, 'Abrir', 'app-web-botao principal'));
      const sair = no('button', 'app-web-botao', 'Despublicar');
      sair.type = 'button';
      sair.addEventListener('click', async () => {
        if (!window.confirm(`Despublicar "${app.nome}"? O endereço https://${publicado.host} deixa de abrir o app. O agente e o app continuam como estão.`)) return;
        sair.disabled = true;
        const r = await chamar('DELETE', '/api/apps-web/' + encodeURIComponent(publicado.id));
        if (r.ok) avisos.delete(app.key); else avisos.set(app.key, r.motivo);
        redesenhar();
      });
      acoes.append(sair);
      c.append(acoes);
    } else if (!app.suportado) {
      c.append(no('p', 'app-web-aviso', app.motivo || 'Este app não pode ser publicado.'));
    } else {
      const rotulo = no('label', 'app-web-rotulo', 'Endereço do app');
      const campo = no('input', 'app-web-campo');
      campo.type = 'text';
      campo.autocapitalize = 'off';
      campo.spellcheck = false;
      campo.value = digitado.has(app.key) ? digitado.get(app.key) : app.endereco_sugerido;
      campo.addEventListener('input', () => digitado.set(app.key, campo.value));
      rotulo.append(campo);
      c.append(rotulo);
      if (app.instrucoes) c.append(no('p', 'app-web-texto', app.instrucoes));
      const publicar = no('button', 'app-web-botao principal', 'Publicar este app');
      publicar.type = 'button';
      publicar.addEventListener('click', async () => {
        const host = campo.value.trim().toLowerCase();
        if (!window.confirm(`Publicar "${app.nome}"?\n\nPorta do agente: ${app.porta}\nEndereço: https://${host}\n\nSó você, logado como dono, consegue abrir.\n\nO app roda como o próprio agente e alcança o que o agente alcança; publique só app em que você confia como no agente.`)) return;
        publicar.disabled = true;
        const r = await chamar('POST', '/api/apps-web', { agente: SLUG, key: app.key, porta: app.porta, host });
        if (r.ok) { avisos.delete(app.key); digitado.delete(app.key); } else avisos.set(app.key, r.motivo);
        redesenhar();
      });
      const acoes = no('div', 'app-web-acoes');
      acoes.append(publicar);
      c.append(acoes);
    }
    if (aviso) c.append(no('p', 'app-web-aviso', aviso));
    return c;
  }

  function secao(declarados) {
    const s = no('section', 'app-web');
    const cab = no('div', 'app-cabeca-linha');
    cab.append(no('h2', null, 'Apps com tela própria'));
    const ajuda = no('button', 'app-ajuda-secao', '?');
    ajuda.type = 'button';
    ajuda.dataset.tutorial = 'web';
    ajuda.title = 'O que são estes apps';
    ajuda.setAttribute('aria-label', ajuda.title);
    cab.append(ajuda);
    s.append(cab);
    s.dataset.total = String(declarados.length);
    return s;
  }

  /** `declarados` são os apps do tipo web que o painel listou; a seção entra no topo de `raiz`. */
  async function desenhar(raiz, declarados) {
    const s = secao(declarados);
    const lista = no('div', 'app-web-lista');
    lista.append(no('div', 'app-carregando', 'Carregando...'));
    s.append(lista);
    // Sem declaração, a seção só aparece se houver publicação para despublicar: não há o que mostrar antes da resposta.
    const antes = raiz.firstElementChild;
    if (declarados.length) raiz.prepend(s);
    ultimos = declarados;

    const r = SLUG ? await consultar() : { ok: false, motivo: SEM_WEB };
    if (!declarados.length) {
      // A aba se redesenhou enquanto a resposta vinha: quem desenha é a chamada nova.
      if (!r.ok || (!r.dados.publicados.length && !r.dados.aviso) || (antes && !antes.isConnected)) return;
      const nada = raiz.querySelector(':scope > .app-vazio');
      if (nada) nada.remove();
      raiz.prepend(s);
    }
    if (!r.ok) {
      lista.replaceChildren(no('p', 'app-web-aviso', r.motivo), ...declarados.map((d) => no('p', 'app-web-texto', `${d.nome}${d.porta ? `, porta ${d.porta}` : ''}`)));
      return;
    }
    const publicados = new Map(r.dados.publicados.map((p) => [p.key, p]));
    const apps = new Map((r.dados.declarados || []).map((d) => [d.key, d]));
    // Publicado que o agente deixou de declarar continua na tela, para poder ser despublicado.
    for (const p of publicados.values()) if (!apps.has(p.key)) apps.set(p.key, { key: p.key, nome: p.nome, icone: p.icone, porta: p.porta, suportado: false });
    const redesenhar = async () => { s.remove(); await desenhar(raiz, ultimos); menu(); };
    lista.replaceChildren(...[...apps.values()].map((a) => cartao(a, publicados.get(a.key), redesenhar)));
    if (r.dados.aviso) lista.prepend(no('p', 'app-web-aviso', r.dados.aviso));
  }

  /** Botões dos apps publicados com "fixar", no menu do painel. */
  async function menu() {
    const caixa = document.getElementById('menu-apps-fixos');
    if (!caixa || !SLUG) return;
    const r = await consultar();
    if (!r.ok) return; // quem não é o dono não tem os botões
    caixa.replaceChildren(...r.dados.publicados.filter((p) => p.fixar).map((p) => link(p.url, `${p.icone || ''} ${p.nome}`.trim(), 'app-fixo')));
  }

  window.DGAppsWeb = { desenhar, menu };
  menu();
})();

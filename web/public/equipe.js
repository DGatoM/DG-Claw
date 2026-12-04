'use strict';
/* equipe.js: a tela /equipe, só do dono. Cadastra as pessoas da empresa, mostra o agente e as integrações de cada uma
   e leva o pedido pronto ao Admin. Consome só a API (/api/v1/equipe...): contrato em web/docs/EQUIPE.md.
   A tela nunca executa comando no servidor: "Pedir ao Admin" abre a conversa do Admin com o texto escrito.
   Todo texto que vem do servidor entra com textContent. */
(function () {
  const $ = id => document.getElementById(id);
  const est = { dados: null, editando: null, funcoes: null };
  const NOME_MARCA = (typeof dsMarca !== 'undefined' && dsMarca.nome) || 'DG Claw';

  function el(tag, classe, texto) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto != null) e.textContent = texto;
    return e;
  }
  const botao = (texto, classe, aoClicar) => {
    const b = el('button', 'eq-btn ' + (classe || ''), texto);
    b.type = 'button';
    if (aoClicar) b.addEventListener('click', aoClicar);
    return b;
  };

  function mostraErro(texto) { const e = $('eqMsg'); e.textContent = texto || ''; e.hidden = !texto; if (texto) $('eqOk').hidden = true; }
  function mostraOk(texto) { const e = $('eqOk'); e.textContent = texto || ''; e.hidden = !texto; if (texto) $('eqMsg').hidden = true; }

  async function chama(metodo, url, corpo) {
    let r;
    try {
      r = await fetch(url, {
        method: metodo, cache: 'no-store', credentials: 'same-origin',
        headers: corpo ? { 'Content-Type': 'application/json' } : undefined, body: corpo ? JSON.stringify(corpo) : undefined,
      });
    } catch (e) {
      throw new Error('Não consegui falar com o servidor (' + e.message + '). Confira a internet e tente de novo.');
    }
    if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search); throw new Error('Sua sessão acabou. Entre de novo.'); }
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || d.ok === false) throw new Error((d && d.erro) || ('O servidor respondeu ' + r.status + '. Tente de novo; se repetir, veja o log do Web.'));
    return d;
  }

  async function carrega() {
    est.dados = await chama('GET', '/api/v1/equipe');
    desenhaLista();
    if (est.funcoes) desenhaFuncoes();
  }

  /* ── Lista ──────────────────────────────────────────────────────────────── */
  function celula(rotulo, classe) {
    const td = el('td', classe || '');
    if (rotulo) td.setAttribute('data-r', rotulo);
    return td;
  }

  function linhaDaPessoa(p) {
    const tr = el('tr', p.desligado_em ? 'eq-deslig' : '');
    const cPessoa = celula('', 'eq-c-pessoa');
    cPessoa.append(el('div', 'eq-nome', p.nome), el('div', 'eq-email', p.email));
    const cFuncao = celula('Função'); cFuncao.textContent = p.funcao_nome;
    const cAgente = celula('Agente'); cAgente.textContent = p.agente ? (p.agente_nome || p.agente) : 'ainda não criado';
    const cMotor = celula('Motor de IA'); cMotor.textContent = p.motor_nome;
    const cEstado = celula('Estado');
    cEstado.append(el('span', 'eq-est ' + p.estado.codigo, p.estado.texto));
    if (p.estado.detalhe) cEstado.append(el('div', 'eq-email', p.estado.detalhe));
    if (p.estado.codigo !== 'desligada') {
      const c = p.colaborador;
      cEstado.append(el('div', 'eq-email', !p.agente ? '' : c.convidado ? (c.entrou ? 'Já entrou no painel' : 'Convidada(o), ainda não entrou') : 'Sem login próprio'));
    }
    const cInt = celula('Integrações');
    if (p.integracoes.length) {
      const box = el('div', 'eq-pilulas');
      for (const i of p.integracoes) {
        const pil = el('span', 'eq-pil ' + i.estado + (i.origem === 'extra' ? ' extra' : ''), i.nome + ': ' + i.texto);
        if (i.detalhe) pil.title = i.detalhe;
        box.append(pil);
      }
      cInt.append(box);
    } else cInt.textContent = p.desligado_em ? '' : 'Nenhuma pedida';
    const cFalta = celula('O que falta');
    if (p.desligado_em) cFalta.textContent = 'Desligada(o) em ' + new Date(p.desligado_em).toLocaleDateString('pt-BR');
    else if (!p.falta.length) cFalta.append(el('span', 'eq-nada', 'Nada: está pronta(o) para trabalhar.'));
    else { const ul = el('ul', 'eq-falta'); for (const f of p.falta) ul.append(el('li', '', f)); cFalta.append(ul); }
    const cAcoes = celula('', 'eq-c-acoes');
    if (!p.desligado_em) cAcoes.append(acoesDa(p));
    tr.append(cPessoa, cFuncao, cAgente, cMotor, cEstado, cInt, cFalta, cAcoes);
    return tr;
  }

  function acoesDa(p) {
    const box = el('div', 'eq-linha-acoes');
    const pedir = botao('Pedir ao Admin', 'eq-pri eq-peq', () => pedirAoAdmin(p, pedir));
    const edita = botao('Editar', 'eq-peq', () => abreForm(p));
    const desl = botao('Desligar', 'eq-perigo eq-peq', () => confirmaDesligar(p, box));
    box.append(pedir, edita, desl);
    return box;
  }

  function desenhaLista() {
    const corpo = $('eqCorpo');
    const d = est.dados;
    const caixa = [];
    if (d.aviso_funcoes) caixa.push(el('p', 'eq-aviso', d.aviso_funcoes));
    if (!d.pessoas.length) {
      caixa.push(el('p', 'eq-fraco', 'Ninguém foi cadastrado ainda. Toque em Nova pessoa para começar: ela ganha um agente com login próprio e as integrações da função dela.'));
      corpo.replaceChildren(...caixa);
      return;
    }
    const tab = el('table', 'eq-tab');
    const cab = el('tr');
    for (const t of ['Pessoa', 'Função', 'Agente', 'Motor de IA', 'Estado', 'Integrações', 'O que falta', 'Ações']) { const th = el('th', '', t); th.scope = 'col'; cab.append(th); }
    const thead = el('thead'); thead.append(cab);
    const tbody = el('tbody');
    const ativas = d.pessoas.filter(p => !p.desligado_em);
    tbody.append(...ativas.map(linhaDaPessoa));
    tab.append(thead, tbody);
    caixa.push(tab);
    corpo.replaceChildren(...caixa);
  }

  async function pedirAoAdmin(p, btn) {
    mostraErro('');
    btn.disabled = true;
    try {
      const d = await chama('GET', '/api/v1/equipe/pessoas/' + encodeURIComponent(p.id) + '/pedido-ao-admin');
      const faixa = window.DGAtualizacaoFaixa;
      if (!faixa || typeof faixa.instalar !== 'function') throw new Error('O atalho para o Admin ainda não carregou. Recarregue a página e toque de novo.');
      faixa.instalar(d.texto);
    } catch (e) { mostraErro(e.message); btn.disabled = false; }
  }

  /* Duas etapas: o primeiro toque pede a confirmação, o segundo desliga. */
  function confirmaDesligar(p, box) {
    const ok = botao('Confirmar: desligar agora', 'eq-perigo eq-confirma eq-peq');
    const cancela = botao('Cancelar', 'eq-peq', () => desenhaLista());
    box.replaceChildren(ok, cancela);
    ok.addEventListener('click', async () => {
      mostraErro('');
      ok.disabled = true; cancela.disabled = true; ok.textContent = 'Desligando…';
      try {
        const d = await chama('POST', '/api/v1/equipe/pessoas/' + encodeURIComponent(p.id) + '/desligar');
        const partes = [p.nome + ' foi desligada(o).'];
        partes.push(d.colaborador_revogado ? 'O login dela(e) foi revogado.' : 'Ela(e) não tinha login de colaborador.');
        if (d.agente_mantido) partes.push(d.agente_mantido);
        mostraOk(partes.join(' '));
        await carrega();
      } catch (e) { mostraErro(e.message); ok.disabled = false; cancela.disabled = false; ok.textContent = 'Confirmar: desligar agora'; }
    });
  }

  /* ── Formulário (nova pessoa e editar) ──────────────────────────────────── */
  function abreForm(p) {
    est.editando = p ? p.id : null;
    $('eqFormTitulo').textContent = p ? 'Editar ' + p.nome : 'Nova pessoa';
    const d = est.dados;
    const f = $('eqForm');
    const campo = (rotulo, no, dica) => { const l = el('label', 'eq-campo', rotulo); l.append(no); if (dica) l.append(el('span', 'eq-dica', dica)); return l; };
    const nome = el('input'); nome.type = 'text'; nome.maxLength = 80; nome.required = true; nome.value = p ? p.nome : '';
    const mail = el('input'); mail.type = 'email'; mail.maxLength = 254; mail.required = true; mail.autocapitalize = 'none'; mail.spellcheck = false; mail.setAttribute('inputmode', 'email'); mail.value = p ? p.email : '';
    const fun = el('select');
    for (const x of d.funcoes) { const o = el('option', '', x.nome); o.value = x.id; fun.append(o); }
    if (p && !d.funcoes.some(x => x.id === p.funcao)) { const o = el('option', '', p.funcao_nome + ' (não existe mais)'); o.value = p.funcao; fun.append(o); }
    fun.value = p ? p.funcao : (d.funcoes[0] ? d.funcoes[0].id : '');
    const dicaFuncao = el('span', 'eq-dica');
    const mostraDica = () => { const x = d.funcoes.find(y => y.id === fun.value); dicaFuncao.textContent = x ? (x.descricao || '') + (x.integracoes.length ? ' Integrações: ' + x.integracoes.map(id => nomeDe(id)).join(', ') + '.' : ' Sem integrações prontas.') : ''; };
    fun.addEventListener('change', mostraDica); mostraDica();
    const mot = el('select');
    for (const [v, t] of [['claude', 'Claude (assinatura Claude)'], ['codex', 'ChatGPT (assinatura ChatGPT)']]) { const o = el('option', '', t); o.value = v; mot.append(o); }
    mot.value = p ? p.motor : 'claude';
    const ag = el('select');
    const novo = el('option', '', 'Criar um agente novo (você pede ao Admin depois)'); novo.value = ''; ag.append(novo);
    for (const a of d.agentes) { const o = el('option', '', a.nome + ' (' + (a.motor === 'codex' ? 'ChatGPT' : 'Claude') + ')'); o.value = a.id; ag.append(o); }
    ag.value = p && p.agente ? p.agente : '';
    const extras = el('fieldset', 'eq-marcas'); extras.append(el('legend', '', 'Integrações extras (além das da função)'));
    for (const i of d.integracoes_catalogo) {
      const l = el('label', 'eq-marca'); const c = el('input'); c.type = 'checkbox'; c.value = i.id;
      c.checked = !!(p && p.integracoes_extra.includes(i.id));
      l.append(c, document.createTextNode(i.nome)); extras.append(l);
    }
    const salvar = el('button', 'eq-btn eq-pri', p ? 'Salvar' : 'Cadastrar'); salvar.type = 'submit';
    const cancela = botao('Cancelar', '', () => { $('eqFormSec').hidden = true; });
    const linha = el('div', 'eq-acoes'); linha.append(salvar, cancela);
    const dicaAgente = el('span', 'eq-dica', 'O Web não cria agentes. Se escolher "criar um agente novo", use depois o botão Pedir ao Admin da pessoa.');
    const lf = campo('Função', fun); lf.append(dicaFuncao);
    const la = campo('Agente', ag); la.append(dicaAgente);
    f.replaceChildren(campo('Nome', nome), campo('E-mail (será o login da pessoa)', mail), lf, campo('Motor de IA (o plano que a pessoa tem)', mot), la, extras, linha);
    f.onsubmit = async ev => {
      ev.preventDefault();
      mostraErro(''); mostraOk('');
      salvar.disabled = true;
      const corpo = { nome: nome.value, email: mail.value, funcao: fun.value, motor: mot.value, agente: ag.value || null, integracoes_extra: [...extras.querySelectorAll('input:checked')].map(c => c.value) };
      try {
        if (est.editando) await chama('PATCH', '/api/v1/equipe/pessoas/' + encodeURIComponent(est.editando), corpo);
        else await chama('POST', '/api/v1/equipe/pessoas', corpo);
        $('eqFormSec').hidden = true;
        mostraOk(est.editando ? 'Dados salvos.' : 'Pessoa cadastrada. Se ela ainda não tem agente, toque em Pedir ao Admin na linha dela para criar o agente, o login e as integrações.');
        await carrega();
      } catch (e) { mostraErro(e.message); } finally { salvar.disabled = false; }
    };
    $('eqFormSec').hidden = false;
    $('eqFormSec').scrollIntoView({ block: 'nearest' });
    nome.focus();
  }
  const nomeDe = id => { const i = est.dados && est.dados.integracoes_catalogo.find(x => x.id === id); return i ? i.nome : id; };

  /* ── Funções ────────────────────────────────────────────────────────────── */
  function slugDe(nome) {
    return String(nome || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '');
  }

  function abreFuncoes() {
    est.funcoes = JSON.parse(JSON.stringify(est.dados.funcoes));
    desenhaFuncoes();
    $('eqFuncoesSec').hidden = false;
    $('eqFuncoesSec').scrollIntoView({ block: 'nearest' });
  }

  function desenhaFuncoes() {
    $('eqFuncoesOrigem').textContent = est.dados.funcoes_origem === 'instalacao'
      ? 'Estas são as funções da sua empresa. As de fábrica continuam guardadas e não mudam.'
      : 'Estas são as funções de fábrica. Ao salvar, o ' + NOME_MARCA + ' guarda uma cópia só da sua empresa, e as de fábrica não mudam.';
    const corpo = $('eqFuncoesCorpo');
    const caixa = est.funcoes.map((fn, i) => {
      const box = el('div', 'eq-fn');
      const nome = el('input'); nome.type = 'text'; nome.maxLength = 60; nome.value = fn.nome;
      nome.addEventListener('input', () => { fn.nome = nome.value; });
      const desc = el('input'); desc.type = 'text'; desc.maxLength = 200; desc.value = fn.descricao || '';
      desc.addEventListener('input', () => { fn.descricao = desc.value; });
      const ln = el('label', 'eq-campo', 'Nome da função'); ln.append(nome);
      const ld = el('label', 'eq-campo', 'O que ela faz'); ld.append(desc);
      const marcas = el('fieldset', 'eq-marcas'); marcas.append(el('legend', '', 'Integrações que essa função pede'));
      for (const c of est.dados.integracoes_catalogo) {
        const l = el('label', 'eq-marca'); const cx = el('input'); cx.type = 'checkbox'; cx.checked = fn.integracoes.includes(c.id);
        cx.addEventListener('change', () => { fn.integracoes = cx.checked ? [...fn.integracoes, c.id] : fn.integracoes.filter(x => x !== c.id); });
        l.append(cx, document.createTextNode(c.nome)); marcas.append(l);
      }
      const rem = botao('Remover função', 'eq-perigo eq-peq', () => {
        const emUso = est.dados.pessoas.filter(p => !p.desligado_em && p.funcao === fn.id);
        if (emUso.length) { mostraErro('A função ' + fn.nome + ' está em uso por ' + emUso.map(p => p.nome).join(', ') + '. Mude a função dessas pessoas antes de removê-la.'); return; }
        est.funcoes.splice(i, 1); desenhaFuncoes();
      });
      box.append(ln, ld, marcas, rem);
      return box;
    });
    const nova = botao('Adicionar função', '', () => { est.funcoes.push({ id: '', nome: '', descricao: '', integracoes: [] }); desenhaFuncoes(); });
    const salva = botao('Salvar funções', 'eq-pri', () => salvaFuncoes(salva));
    const fecha = botao('Fechar', '', () => { $('eqFuncoesSec').hidden = true; });
    const linha = el('div', 'eq-acoes'); linha.append(nova, salva, fecha);
    corpo.replaceChildren(...caixa, linha);
  }

  async function salvaFuncoes(btn) {
    mostraErro(''); mostraOk('');
    const usados = new Set(est.funcoes.map(f => f.id).filter(Boolean));
    for (const fn of est.funcoes) {
      if (!fn.nome.trim()) { mostraErro('Dê um nome a cada função antes de salvar.'); return; }
      if (!fn.id) {
        let base = slugDe(fn.nome) || 'funcao'; let id = base; let n = 2;
        while (usados.has(id)) { id = base.slice(0, 29) + '-' + n; n += 1; }
        fn.id = id; usados.add(id);
      }
    }
    btn.disabled = true;
    try {
      await chama('PUT', '/api/v1/equipe/funcoes', { funcoes: est.funcoes });
      mostraOk('Funções salvas.');
      est.funcoes = null; $('eqFuncoesSec').hidden = true;
      await carrega();
    } catch (e) { mostraErro(e.message); } finally { btn.disabled = false; }
  }

  $('eqNova').addEventListener('click', () => abreForm(null));
  $('eqEditaFuncoes').addEventListener('click', abreFuncoes);

  /* ── Tutorial ───────────────────────────────────────────────────────────── */
  const PASSOS = {
    pessoas: [
      { alvo: '#eqPessoas', titulo: 'Pessoas e agentes',
        oque: 'A lista de quem trabalha na empresa, com o agente de IA de cada pessoa, o plano de IA que ela usa e as integrações que a função dela pede.',
        como: 'Cada linha (ou cartão, no celular) mostra o estado do agente, as integrações como etiquetas com palavra (Conectada, Atenção, Com defeito, Falta conectar) e a lista do que ainda falta. As etiquetas vêm do que o próprio agente registrou ao usar cada sistema.',
        porque: 'Para quem cuida da tecnologia da empresa saber, num lugar só, se cada pessoa já pode trabalhar e o que falta fazer por ela.' },
      { alvo: '[data-tour="eq-nova"]', titulo: 'Nova pessoa',
        oque: 'O cadastro de quem acabou de entrar na empresa: nome, e-mail, função e o plano de IA dela.',
        como: 'Preencha o formulário e cadastre. Depois use Pedir ao Admin na linha da pessoa: ele cria o agente, convida a pessoa com login próprio e ajuda a conectar as integrações. Você só envia o pedido, que já vem escrito.',
        porque: 'O ' + NOME_MARCA + ' não cria agente por esta tela: quem mexe no servidor é o Admin, e você aprova cada passo.' },
      { alvo: '[data-tour="eq-funcoes-btn"]', titulo: 'Funções',
        oque: 'As funções da empresa (atendimento, financeiro...) e as integrações que cada uma costuma pedir.',
        como: 'Já vêm funções prontas. Você pode mudar os nomes, trocar as integrações de cada uma e criar funções novas. A lista de fábrica nunca é alterada.',
        porque: 'Assim, ao cadastrar alguém, as integrações certas aparecem sozinhas e ninguém esquece nenhuma.' },
      { alvo: '[data-tour="eq-lista"]', titulo: 'Lista da equipe',
        oque: 'Uma linha por pessoa ativa, com Pedir ao Admin, Editar e Desligar.',
        como: 'Desligar tira o login da pessoa na hora e guarda a data. O agente dela não é apagado, para você não perder a memória e os arquivos; se quiser apagá-lo, peça ao Admin.',
        porque: 'Quem sai da empresa não pode continuar com acesso, e o histórico fica guardado.' },
    ],
    form: [
      { alvo: '#eqFormSec', titulo: 'Cadastro da pessoa',
        oque: 'Os dados que o ' + NOME_MARCA + ' precisa para preparar o agente: nome, e-mail (que vira o login), função, motor de IA e, se já existir, o agente.',
        como: 'O motor é o plano que a pessoa tem: Claude ou ChatGPT. As integrações extras entram além das que a função já pede.',
        porque: 'Cada pessoa usa a própria assinatura de IA, e cada função precisa de sistemas diferentes.' },
    ],
    funcoes: [
      { alvo: '#eqFuncoesSec', titulo: 'Funções da empresa',
        oque: 'O catálogo de funções que você usa ao cadastrar pessoas, com as integrações de cada uma.',
        como: 'Marque as integrações que a função pede, adicione funções novas e salve. Uma função em uso por alguma pessoa não pode ser removida.',
        porque: 'A cópia salva é só da sua empresa e sobrevive às atualizações; as funções de fábrica continuam intactas.' },
    ],
  };
  function comTour(passos) {
    if (!window.DGTour) { mostraErro('A visita guiada não carregou. Recarregue a página e tente de novo.'); return; }
    window.DGTour.inicia({ passos: passos.filter(p => { const e = document.querySelector(p.alvo); return e && e.offsetParent !== null; }) });
  }
  function tutorial() { comTour([].concat(PASSOS.pessoas, PASSOS.form, PASSOS.funcoes)); }
  document.addEventListener('click', ev => {
    const b = ev.target.closest('button[data-eq="ajuda"]');
    if (b) { ev.preventDefault(); comTour(PASSOS[b.dataset.secao] || []); }
  });

  window.DGCasca.monta({ pagina: 'equipe', titulo: 'Equipe', aoTutorial: tutorial });
  carrega().catch(e => { mostraErro('Não consegui carregar a Equipe. ' + e.message); $('eqCorpo').replaceChildren(); });
})();

'use strict';
(() => {
  const el = id => document.getElementById(id);
  const campo = (id, nome) => el(id).elements.namedItem(nome);
  let estado;
  let arquivos = {};
  let base = null;
  let leitura = 0;
  let gravando = false;
  let carregandoSkill = false;
  const api = '/api/v1/empresa';
  function mensagem(texto) { el('mensagem').textContent = texto; }
  async function pedido(url, opcoes) {
    const res = await fetch(url, { cache: 'no-store', ...opcoes });
    if (!(res.headers.get('content-type') || '').includes('application/json')) {
      throw new Error('O painel devolveu HTTP ' + res.status + '. Confira a conexão e entre novamente.');
    }
    const j = await res.json();
    if (!res.ok) throw new Error(j.erro || 'Não foi possível concluir. Entre novamente e tente outra vez.');
    return j;
  }
  function opcoes(select, itens, valor) {
    select.replaceChildren(...itens.map(([v, t]) => new Option(t, v)));
    if (itens.some(([v]) => v === valor)) select.value = valor;
  }
  function caixas(tipo, opcoes, marcados) {
    const grupo = el(tipo);
    grupo.querySelectorAll('label').forEach(l => l.remove());
    for (const id of [...new Set([...opcoes, ...marcados])]) {
      const l = document.createElement('label');
      const c = document.createElement('input');
      c.type = 'checkbox'; c.value = id; c.checked = marcados.includes(id);
      l.className = 'opcao';
      l.append(c, document.createTextNode(id));
      grupo.append(l);
    }
  }
  function alvoAtual() {
    const [tipo, id] = el('alvo').value.split('/');
    const a = estado.agentes.find(item => item.slug === id);
    return { tipo, id, a, pacote: (tipo === 'agente' ? a?.vinculo : estado.papeis[id]) || {} };
  }
  function mostrarAtribuicao() {
    const { tipo, id, a, pacote } = alvoAtual();
    el('novoPapel').hidden = tipo !== 'novo';
    campo('permissoes', 'id').value = tipo === 'papel' ? id : '';
    campo('permissoes', 'pessoais').value = (pacote.pessoais || []).join(', ');
    el('papeis').hidden = tipo !== 'agente';
    caixas('papeis', Object.keys(estado.papeis), pacote.papeis || []);
    caixas('chaves', estado.chaves, pacote.chaves || []);
    caixas('skills', estado.skills.map(s => s.id), pacote.skills || []);
    caixas('logins', estado.logins.map(s => s.id), pacote.logins || []);
    el('efetivos').textContent = tipo === 'agente' ? 'Acesso com os papéis incluídos: ' +
      [...a.efetivo.chaves, ...a.efetivo.skills, ...a.efetivo.logins].join(', ') : '';
  }
  async function abrirSkill() {
    const turno = ++leitura;
    campo('skill', 'anexos').value = '';
    const id = el('skillEscolhida').value;
    const s = estado.skills.find(item => item.id === id);
    carregandoSkill = !!s;
    campo('skill', 'id').value = id;
    campo('skill', 'id').readOnly = !!id;
    el('historico').hidden = !s;
    campo('historico', 'versao').replaceChildren();
    base = null; arquivos = {}; campo('skill', 'roteiro').value = '';
    campo('skill', 'executaveis').value = '';
    try {
      if (!s) return;
      const j = await pedido(api + '/skill?' + new URLSearchParams({ id, versao: s.atual }));
      if (leitura !== turno) return;
      arquivos = j.arquivos; base = s.atual;
      campo('skill', 'executaveis').value = (s.versoes.find(v => v.codigo === base)?.executaveis || []).join('\n');
      campo('skill', 'roteiro').value = arquivos['SKILL.md'];
      opcoes(campo('historico', 'versao'), s.versoes.map((v, i) =>
        [v.codigo, (i + 1) + ' · ' + new Date(v.data).toLocaleString('pt-BR') + (v.codigo === s.atual ? ' · atual' : '')]), s.atual);
    } catch (e) { mensagem(e.message); }
    finally {
      if (turno === leitura) {
        carregandoSkill = !!s && !base;
        el('skill').querySelector('button').disabled = carregandoSkill;
        el('historico').querySelector('button').disabled = carregandoSkill;
      }
    }
  }
  async function mostrar(j) {
    estado = j;
    el('nomesChaves').textContent = j.chaves.join(', ') || 'Nenhuma chave global cadastrada.';
    el('loginsEstado').textContent = j.logins.map(l => l.id + (l.revisar ? ' · revisar retorno do login' : l.invalida ? ' · senha inválida' : ' · cadastrado')).join(' / ');
    el('revogarLogin').hidden = !j.logins.length;
    opcoes(campo('revogarLogin', 'id'), j.logins.map(l => [l.id, l.id]), campo('revogarLogin', 'id').value);
    el('revogar').hidden = !j.chaves.length;
    opcoes(campo('revogar', 'nome'), j.chaves.map(n => [n, n]), campo('revogar', 'nome').value);
    opcoes(el('skillEscolhida'), [['', 'Nova skill'], ...j.skills.map(s => [s.id, s.id])], el('skillEscolhida').value);
    opcoes(el('alvo'), [...j.agentes.map(a => ['agente/' + a.slug, 'Agente · ' + a.nome]),
      ...Object.keys(j.papeis).map(p => ['papel/' + p, 'Papel · ' + p]), ['novo/', 'Criar papel']], el('alvo').value);
    const pendentes = j.agentes.filter(a => a.pendente);
    el('pendencias').hidden = !pendentes.length;
    el('pendentes').textContent = pendentes.map(a => a.nome).join(', ');
    mostrarAtribuicao();
    await abrirSkill();
  }
  async function enviar(obj) {
    if (gravando) return;
    gravando = true; mensagem('Aplicando…');
    try {
      await mostrar(await pedido(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) }));
      mensagem('Alteração aplicada.');
    } catch (e) {
      mensagem(e.message);
      try { await mostrar(await pedido(api)); } catch { /* preserva o erro da operação */ }
    } finally { gravando = false; }
  }
  function formulario(id, montar) {
    el(id).addEventListener('submit', async ev => {
      ev.preventDefault();
      if (gravando || !estado) return;
      try { const p = await montar(new FormData(ev.target)); if (p) await enviar(p); }
      catch (e) { mensagem(e.message); }
    });
  }
  formulario('chave', f => { campo('chave', 'valor').value = ''; return { acao: 'chave', nome: f.get('nome'), valor: f.get('valor') }; });
  formulario('revogar', f => window.confirm('Revogar ' + f.get('nome') + ' para os agentes que a recebem?') && { acao: 'revogar-chave', nome: f.get('nome') });
  formulario('revogarLogin', f => window.confirm('Excluir a credencial ' + f.get('id') + ' e retirar o acesso dos agentes?') && { acao: 'revogar-login', id: f.get('id') });
  formulario('login', f => { campo('login', 'senha').value = ''; return { acao: 'login', id: f.get('id'), origem: f.get('origem'), usuario: f.get('usuario'), senha: f.get('senha'), invalida: f.has('invalida') }; });
  formulario('skill', async f => {
    if (carregandoSkill) return;
    const turno = leitura;
    const versao = base;
    const pacote = { ...arquivos };
    const anexos = [...campo('skill', 'anexos').files];
    if (anexos.length > 128 || anexos.reduce((soma, f) => soma + f.size, 0) > 1024 * 1024) {
      throw new Error('Escolha até 128 arquivos de texto que somem até 1 MiB.');
    }
    for (const file of anexos) {
      const nome = file.webkitRelativePath.split('/').slice(1).join('/') || file.name;
      if (file.size > 1024 * 1024) throw new Error('Escolha arquivos de até 1 MiB.');
      try { pacote[nome] = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()); }
      catch { throw new Error('O arquivo ' + nome + ' precisa estar em texto UTF-8.'); }
    }
    pacote['SKILL.md'] = f.get('roteiro');
    if (turno !== leitura) throw new Error('A skill aberta mudou durante a leitura dos anexos. Selecione a pasta novamente.');
    const executaveis = String(f.get('executaveis') || '').split(/\r?\n/).map(n => n.trim()).filter(Boolean);
    return { acao: 'skill', id: f.get('id'), base: versao, arquivos: pacote, executaveis };
  });
  formulario('historico', f => !carregandoSkill && { acao: 'restaurar', id: el('skillEscolhida').value, base, versao: f.get('versao') });
  formulario('permissoes', f => {
    const { tipo, id, a, pacote } = alvoAtual();
    const p = tipo === 'agente' ? { acao: 'agente', slug: id, instancia: a.instancia } : { acao: 'papel', id: id || f.get('id') };
    for (const k of ['chaves', 'skills', 'logins', 'papeis']) p[k] = [...el(k).querySelectorAll(':checked')].map(c => c.value);
    p.base = pacote.revisao || null;
    p.pessoais = String(f.get('pessoais')).split(/[\s,]+/).filter(Boolean);
    return p;
  });
  el('aplicar').onclick = () => enviar({ acao: 'aplicar' });
  el('alvo').onchange = mostrarAtribuicao;
  el('skillEscolhida').onchange = abrirSkill;
  window.DGCasca.monta({ pagina: 'empresa', titulo: 'Recursos da empresa', aoTutorial: () => {
    const tutorial = document.querySelector('main details');
    tutorial.open = true;
    tutorial.scrollIntoView({ block: 'center' });
  } });
  let desafio = null;
  let operando = false;
  function fecharTela() {
    desafio = null; el('telaDesafio').hidden = true;
    el('imagemDesafio').removeAttribute('src'); campo('codigoDesafio', 'codigo').value = '';
  }
  async function operarTela(acao, dados = {}) {
    if (!desafio || operando || (acao !== 'ver' && (!desafio.captura || !el('imagemDesafio').naturalWidth || !el('imagemDesafio').hasAttribute('src')))) return;
    const atual = desafio;
    operando = true;
    try {
      const r = await pedido(api + '/tela', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...atual, acao, ...dados }) });
      if (atual !== desafio) return;
      if (r.estado !== 'desafio') { fecharTela(); mensagem('Verificação encerrada. Estado da sessão: ' + r.estado); }
      else if (r.imagem) {
        const img = el('imagemDesafio');
        atual.captura = undefined;
        img.src = 'data:image/jpeg;base64,' + r.imagem;
        await img.decode();
        if (atual === desafio) atual.captura = r.captura;
      }
    } catch (e) {
      if (atual === desafio) {
        if (acao === 'ver') fecharTela();
        else {
          atual.captura = undefined;
          setTimeout(() => { if (atual === desafio) operarTela('ver'); }, 0);
        }
        mensagem(e.message);
      }
    }
    finally { operando = false; }
  }
  async function atualizarDesafios() {
    if (document.hidden) return;
    if (desafio) { await operarTela('ver'); return; }
    try {
      const lista = await pedido(api + '/desafios');
      el('desafios').replaceChildren(...lista.map(d => {
        const b = document.createElement('button'); b.className = 'co-btn';
        b.textContent = 'Abrir Tela · ' + d.id + ' · ' + d.slug;
        b.onclick = () => { if (operando) return; fecharTela(); desafio = d; el('telaDesafio').hidden = false; operarTela('ver'); };
        return b;
      }));
    } catch (e) { mensagem(e.message); }
  }
  el('imagemDesafio').onclick = e => {
    const rect = e.target.getBoundingClientRect();
    operarTela('clicar', { x: Math.floor((e.clientX - rect.left) * e.target.naturalWidth / rect.width),
      y: Math.floor((e.clientY - rect.top) * e.target.naturalHeight / rect.height) });
  };
  el('codigoDesafio').onsubmit = e => {
    e.preventDefault();
    const c = campo('codigoDesafio', 'codigo');
    if (!operando) { operarTela('digitar', { texto: c.value }); c.value = ''; }
  };
  el('fecharDesafio').onclick = fecharTela;
  el('enterDesafio').onclick = () => operarTela('enter');
  window.setInterval(atualizarDesafios, 2500);
  atualizarDesafios();
  pedido(api).then(mostrar).then(() => {
    for (const campo of document.querySelectorAll('[data-sensivel]')) campo.disabled = false;
  }).catch(e => mensagem(e.message));
})();

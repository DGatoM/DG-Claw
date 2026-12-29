'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { criarCifra } = require('../../panel/lib/cofre-cifra');
const { validarChave, linhaDeAmbiente, NOME_FORMA_OK } = require('../../panel/lib/cofre-regras');
const { gravaArquivoSeguro } = require('./grava-seguro');
const { instanciaDe } = require('./instancia');
const { criarBibliotecaSkills, exigir, validarId } = require('./biblioteca-skills');

const CAMPOS = ['chaves', 'skills', 'pessoais', 'logins'];
const vazio = () => ({ chaves: [], skills: [], pessoais: [], logins: [] });
const unico = lista => [...new Set(lista)].sort();

function criarRecursosEmpresa({ config, registro, ativar }) {
  const raiz = path.join(config.dataDir, 'empresa');
  const arquivo = path.join(raiz, 'catalogo.json');
  const transacao = path.join(raiz, 'alteracao.json');
  const biblioteca = criarBibliotecaSkills(raiz);
  const cifra = criarCifra({ slug: 'empresa', DIR: raiz, SEGREDOS: path.join(raiz, 'segredos'),
    CHAVE_MESTRA: path.join(config.dataDir, 'empresa.chave') });
  let ocupado = false;

  function ler() {
    try { return JSON.parse(fs.readFileSync(fs.existsSync(transacao) ? transacao : arquivo, 'utf8')); } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      return { chaves: {}, skills: {}, logins: {}, papeis: {}, agentes: {}, pendentes: {} };
    }
  }
  function salvar(estado, destino = fs.existsSync(transacao) ? transacao : arquivo) {
    fs.mkdirSync(raiz, { recursive: true, mode: 0o700 });
    gravaArquivoSeguro(destino, JSON.stringify(estado), { raiz: config.dataDir, modo: 0o600 });
  }
  function agentes() {
    const r = registro.estado();
    exigir(r.ok, 'O registro de agentes não está disponível. Confira o registro e tente novamente.', 503);
    return r.agentes.filter(a => a.tipo !== 'admin' && a.cofre_arquivo && instanciaDe(a));
  }
  function vinculo(e, a) {
    const v = Object.hasOwn(e.agentes, a.slug) && e.agentes[a.slug];
    return v && v.instancia === instanciaDe(a) ? v : { ...vazio(), papeis: [] };
  }
  function efetivo(e, a) {
    const v = vinculo(e, a);
    const pacotes = [v, ...v.papeis.map(p => e.papeis[p]).filter(Boolean)];
    return Object.fromEntries(CAMPOS.map(c => [c, unico(pacotes.flatMap(p => p[c]))]));
  }
  function ambiente(e, a) {
    return JSON.stringify(efetivo(e, a).chaves.map(n => [n, e.chaves[n]?.versao]));
  }
  function assinatura(e, a) {
    const v = efetivo(e, a);
    return JSON.stringify([v, v.chaves.map(n => e.chaves[n]?.versao), v.skills.map(n => e.skills[n]?.atual),
      v.logins.map(n => e.logins[n]?.versao)]);
  }
  function revisaoEfetiva(e, a) {
    return crypto.createHash('sha256').update(JSON.stringify([instanciaDe(a), assinatura(e, a)])).digest('hex');
  }
  function exigirRevisao(e, a) {
    const casa = path.dirname(path.dirname(a.cofre_arquivo));
    gravaArquivoSeguro(path.join(casa, 'runner/empresa-esperada'), revisaoEfetiva(e, a),
      { raiz: casa, modo: 0o640, gid: fs.lstatSync(path.join(casa, 'home')).gid });
  }
  function painel() {
    const e = ler();
    return { chaves: Object.keys(e.chaves), skills: Object.entries(e.skills).map(([id, s]) => ({ id, ...s })),
      logins: Object.entries(e.logins).map(([id, l]) => ({ id, invalida: l.invalida, revisar: !!l.revisar })), papeis: e.papeis,
      agentes: agentes().map(a => ({ slug: a.slug, nome: a.nome, instancia: instanciaDe(a),
        vinculo: vinculo(e, a), efetivo: efetivo(e, a), pendente: e.pendentes[a.slug]?.instancia === instanciaDe(a) })) };
  }
  function revisao(e, id, codigo) {
    validarId(id);
    const skill = e.skills[id];
    const r = skill?.versoes.find(v => v.codigo === (codigo || skill.atual));
    exigir(r, 'Esta versão não está na biblioteca. Atualize a lista.', 404);
    return r;
  }
  function conteudo(id, codigo) {
    const e = ler();
    return biblioteca.ler(id, revisao(e, id, codigo));
  }
  function pacote(p) {
    const v = vazio();
    for (const c of CAMPOS) {
      exigir(Array.isArray(p[c]) && p[c].length <= 128, 'Envie a lista completa de cada tipo de recurso.');
      for (const id of p[c]) {
        if (c === 'chaves' || c === 'pessoais') exigir(typeof id === 'string' && NOME_FORMA_OK.test(id), 'Confira o nome da chave.');
        else validarId(id);
      }
      v[c] = unico(p[c]);
    }
    return v;
  }
  function cifrar(nome, valor) {
    const { motor, blob } = cifra.cifrar(nome, valor);
    return { motor, cifra: blob.toString('base64'), versao: crypto.randomUUID() };
  }
  function decifrar(nome, item) { return cifra.decifrar(item.motor, Buffer.from(item.cifra, 'base64'), nome); }

  function conferirBase(atual, base) {
    exigir((atual?.revisao || null) === (base || null), 'As permissões mudaram desde a abertura. Recarregue a tela antes de salvar.', 409);
  }
  function alterar(e, p, lista) {
    switch (p.acao) {
    case 'chave': {
      const v = validarChave({ envName: p.nome, valor: p.valor });
      exigir(!v.erro, 'Confira o nome de variável permitido e o valor da chave de serviço.');
      exigir(!/_(?:PASSWORD|SENHA)$/.test(v.nome), 'Guarde senhas de navegador em Logins protegidos.');
      e.chaves[v.nome] = cifrar(v.nome, v.valor);
      break;
    }
    case 'revogar-chave':
      exigir(typeof p.nome === 'string' && Object.hasOwn(e.chaves, p.nome), 'Chave global ausente.', 404);
      delete e.chaves[p.nome];
      for (const pacoteAtual of [...Object.values(e.agentes), ...Object.values(e.papeis)]) {
        if (!pacoteAtual.chaves.includes(p.nome)) continue;
        pacoteAtual.chaves = pacoteAtual.chaves.filter(n => n !== p.nome);
        pacoteAtual.revisao = crypto.randomUUID();
      }
      break;
    case 'revogar-login': {
      const id = validarId(p.id);
      exigir(Object.hasOwn(e.logins, id), 'Login global ausente.', 404);
      delete e.logins[id];
      for (const pacoteAtual of [...Object.values(e.agentes), ...Object.values(e.papeis)]) {
        if (!pacoteAtual.logins.includes(id)) continue;
        pacoteAtual.logins = pacoteAtual.logins.filter(n => n !== id);
        pacoteAtual.revisao = crypto.randomUUID();
      }
      break;
    }
    case 'login': {
      const id = validarId(p.id);
      exigir(typeof p.usuario === 'string' && p.usuario.length > 0 && p.usuario.length <= 512
        && typeof p.senha === 'string' && p.senha.length > 0 && p.senha.length <= 4096, 'Informe o usuário e a senha do serviço.');
      let origem = null;
      if (p.origem) {
        let url;
        try { url = new URL(p.origem); } catch { /* erro de validação abaixo */ }
        exigir(url?.protocol === 'https:' && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash,
          'Informe apenas a origem HTTPS do serviço, sem caminho ou credencial.');
        origem = url.origin;
      }
      exigir(origem || p.invalida === true, 'Confirme a origem HTTPS antes de ativar o login.');
      e.logins[id] = { origem, ...cifrar(id, JSON.stringify([p.usuario, p.senha])), invalida: p.invalida === true };
      break;
    }
    case 'skill': {
      const id = validarId(p.id);
      const skill = e.skills[id] || { atual: null, versoes: [] };
      exigir((p.base || null) === skill.atual, 'A skill mudou desde que foi aberta. Reabra antes de salvar.', 409);
      const versao = biblioteca.publicar(id, p.arquivos, p.executaveis);
      e.skills[id] = { atual: versao.codigo, versoes: [...skill.versoes, versao] };
      break;
    }
    case 'restaurar': {
      const v = revisao(e, p.id, p.versao);
      exigir(p.base === e.skills[p.id].atual, 'A versão atual mudou. Reabra a skill antes de restaurar.', 409);
      e.skills[p.id].atual = v.codigo;
      break;
    }
    case 'papel':
      validarId(p.id);
      conferirBase(e.papeis[p.id], p.base);
      e.papeis[p.id] = { ...pacote(p), revisao: crypto.randomUUID() };
      break;
    case 'agente': {
      const a = lista.find(item => item.slug === p.slug);
      exigir(a && p.instancia === instanciaDe(a), 'O agente mudou. Atualize a lista antes de conceder acesso.', 409);
      exigir(Array.isArray(p.papeis) && p.papeis.every(id => Object.hasOwn(e.papeis, validarId(id))), 'Escolha um papel cadastrado.');
      conferirBase(vinculo(e, a), p.base);
      e.agentes[a.slug] = { ...pacote(p), revisao: crypto.randomUUID(), papeis: unico(p.papeis), instancia: instanciaDe(a) };
      break;
    }
    case 'aplicar': break;
    default: exigir(false, 'Operação desconhecida. Reabra a página da empresa.');
    }
  }

  function materializar(e, a) {
    const casa = path.dirname(path.dirname(a.cofre_arquivo));
    const v = efetivo(e, a);
    const chaves = v.chaves.filter(n => Object.hasOwn(e.chaves, n));
    const skills = v.skills.filter(n => Object.hasOwn(e.skills, n));
    const linhas = chaves.map(n => linhaDeAmbiente(n, decifrar(n, e.chaves[n])) + '\n');
    const pasta = path.dirname(a.cofre_arquivo);
    const st = fs.lstatSync(pasta);
    const arquivo = linhas.join('');
    const opcoes = { raiz: casa, modo: 0o600, uid: st.uid, gid: st.gid };
    gravaArquivoSeguro(path.join(pasta, 'global.env'), arquivo, opcoes);
    const soma = crypto.createHash('sha256').update(arquivo).digest('hex');
    gravaArquivoSeguro(path.join(pasta, 'global.integridade'), revisaoEfetiva(e, a) + ':' + soma, opcoes);
    biblioteca.distribuir(casa, skills.map(id => [id, revisao(e, id)]), fs.lstatSync(path.join(casa, 'home')).gid);
    inventariar(e, a, revisaoEfetiva(e, a));
  }

  function inventariar(e, a, revisaoAplicada) {
    const casa = path.dirname(path.dirname(a.cofre_arquivo));
    const v = efetivo(e, a);
    const chaves = v.chaves.filter(n => Object.hasOwn(e.chaves, n));
    const skills = v.skills.filter(n => Object.hasOwn(e.skills, n));
    const faltam = [...v.chaves.filter(n => !chaves.includes(n)), ...v.skills.filter(n => !skills.includes(n))];
    const logins = v.logins.map(id => ({ id, estado: !e.logins[id] ? 'falta cadastrar'
      : e.logins[id].revisar ? 'revisar o retorno do sistema antes de tentar de novo'
      : e.logins[id].invalida ? 'senha inválida, peça a correção ao responsável' : 'cadastrado' }));
    if (!revisaoAplicada) {
      try { revisaoAplicada = JSON.parse(fs.readFileSync(path.join(casa, 'runner/integrado.json'), 'utf8')).revisaoAplicada; }
      catch { /* nunca confirmar a distribuição numa atualização apenas de estado de login */ }
    }
    gravaArquivoSeguro(path.join(casa, 'runner', 'integrado.json'), JSON.stringify({ revisaoAplicada, instancia: instanciaDe(a), globais: chaves, pessoaisEsperadas: v.pessoais, skills, logins, faltam }),
      { raiz: casa, modo: 0o640, gid: fs.lstatSync(path.join(casa, 'home')).gid });
  }

  function travarAgente(slug) {
    const dir = path.join(path.dirname(config.agentesPath || path.join(config.dataDir, 'agentes.json')), 'travas', 'agentes');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const fd = fs.openSync(path.join(dir, slug + '.lock'), fs.constants.O_NOFOLLOW | fs.constants.O_CREAT | fs.constants.O_RDWR, 0o600);
    try {
      // flock no filho usa a mesma descrição de arquivo aberta no Web. A exclusão
      // dura até closeSync, inclusive durante o reinício e a leitura do registro.
      execFileSync('flock', ['-xn', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] });
      return fd;
    } catch (e) { fs.closeSync(fd); throw e; }
  }

  async function executar(p) {
    exigir(!ocupado, 'Outra alteração está sendo aplicada. Aguarde e atualize a lista.', 409);
    ocupado = true;
    try {
      const lista = agentes();
      const e = ler();
      const antes = lista.map(a => assinatura(e, a));
      const ambientes = lista.map(a => ambiente(e, a));
      // Uma restauração pode trazer arquivos anteriores ao registro ou ao catálogo atual.
      for (const a of lista) {
        const casa = path.dirname(path.dirname(a.cofre_arquivo));
        const marca = path.join(casa, 'runner/integrado.json');
        if (!Object.hasOwn(e.agentes, a.slug) && !fs.existsSync(marca) && !fs.existsSync(path.join(casa, 'runner/empresa-esperada')) && !fs.existsSync(path.join(casa, 'cofre/global.env'))
          && !fs.existsSync(path.join(casa, 'runner/biblioteca'))) continue;
        let instalada, esperada, integra = false;
        try {
          instalada = JSON.parse(fs.readFileSync(marca, 'utf8'));
          esperada = fs.readFileSync(path.join(casa, 'runner/empresa-esperada'), 'utf8');
          const soma = crypto.createHash('sha256').update(fs.readFileSync(path.join(casa, 'cofre/global.env'))).digest('hex');
          integra = fs.readFileSync(path.join(casa, 'cofre/global.integridade'), 'utf8') === esperada + ':' + soma;
        } catch { /* reconciliar */ }
        if (instalada?.instancia !== instanciaDe(a) || instalada.revisaoAplicada !== revisaoEfetiva(e, a)
          || esperada !== instalada.revisaoAplicada || !integra) e.pendentes[a.slug] = { instancia: instanciaDe(a), reiniciar: true };
      }
      alterar(e, p, lista);
      lista.forEach((a, i) => {
        if (antes[i] !== assinatura(e, a)) e.pendentes[a.slug] = { instancia: instanciaDe(a),
          reiniciar: ambientes[i] !== ambiente(e, a) || !!e.pendentes[a.slug]?.reiniciar };
      });
      if (Object.keys(e.pendentes).length) {
        // A intenção sobrevive à queda ou à trava ocupada. Uma revogação
        // passa a valer para o intermediário antes da distribuição física.
        salvar(e, transacao);
      }
      // Sele a revisão de cada casa antes de publicar o ambiente e a biblioteca.
      for (const a of lista) {
        if (e.pendentes[a.slug]?.instancia !== instanciaDe(a)) continue;
        const fd = travarAgente(a.slug);
        try {
          exigir(instanciaDe(registro.obter(a.slug)) === instanciaDe(a), 'A instância mudou. Atualize a lista.', 409);
          exigirRevisao(e, a);
        } finally { fs.closeSync(fd); }
      }
      salvar(e, arquivo);
      if (fs.existsSync(transacao)) fs.unlinkSync(transacao);
      const falhas = [];
      for (const a of lista) {
        const alvo = e.pendentes[a.slug];
        if (!alvo || alvo.instancia !== instanciaDe(a)) continue;
        let fd;
        try {
          fd = travarAgente(a.slug);
          exigir(instanciaDe(registro.obter(a.slug)) === alvo.instancia, 'O agente mudou durante a aplicação.', 409);
          materializar(e, a);
          await ativar(a, alvo.reiniciar);
          const atualizado = ler();
          delete atualizado.pendentes[a.slug];
          salvar(atualizado);
        } catch { falhas.push(a.slug); }
        finally { if (fd !== undefined) fs.closeSync(fd); }
      }
      exigir(!falhas.length, 'Alteração guardada. Aplicação pendente em ' + falhas.join(', ')
        + '. Confira a imagem atualizada, o container ligado, o disco e possíveis skills pessoais de mesmo nome. Use Aplicar pendências.', 503);
      return painel();
    } finally { ocupado = false; }
  }

  function acesso(slug, id) {
    const a = registro.obter(slug);
    if (!a || a.tipo === 'admin' || !instanciaDe(a)) return null;
    const e = ler();
    if (!Object.hasOwn(e.logins, id) || !efetivo(e, a).logins.includes(id)) return null;
    if (e.pendentes[a.slug]?.instancia === instanciaDe(a)) return null;
    const item = e.logins[id];
    return { instancia: instanciaDe(a), versao: item.versao, tentativa: item.tentativa, origem: item.origem || null, invalida: item.invalida, revisar: !!item.revisar,
      abrirCredencial: () => JSON.parse(decifrar(id, item)) };
  }
  function tentativa(id, versao, dono, acao) {
    const e = ler();
    const l = e.logins[id];
    if (!l || l.versao !== versao) return false;
    if (acao === 'reservar') {
      if (l.invalida || l.revisar || l.tentativa) return false;
      l.tentativa = dono;
    } else {
      if (l.tentativa !== dono) return false;
      delete l.tentativa;
      if (acao === 'inconclusiva' && !l.invalida) l.revisar = true;
    }
    salvar(e);
    return true;
  }
  function recusado(id, versao, revisar = false) {
    const e = ler();
    if (e.logins[id]?.versao === versao) {
      delete e.logins[id].tentativa;
      e.logins[id].invalida = !revisar;
      e.logins[id].revisar = revisar;
      salvar(e);
      for (const a of agentes()) {
        if (!efetivo(e, a).logins.includes(id)) continue;
        const fd = travarAgente(a.slug);
        try { if (instanciaDe(registro.obter(a.slug)) === instanciaDe(a)) inventariar(e, a); }
        finally { fs.closeSync(fd); }
      }
    }
  }
  // Chamado pela restauração com o Web e os agentes parados. O catálogo
  // restaurado determina a árvore completa, inclusive as concessões vazias.
  function restaurarProjecoes() {
    const lista = agentes();
    const atuais = new Set(lista.map(a => a.slug));
    for (const destino of [arquivo, transacao]) {
      if (!fs.existsSync(destino)) continue;
      const cadastro = JSON.parse(fs.readFileSync(destino, 'utf8'));
      let mudou = false;
      for (const grupo of [cadastro.agentes, cadastro.pendentes]) {
        for (const slug of Object.keys(grupo)) {
          if (!atuais.has(slug)) { delete grupo[slug]; mudou = true; }
        }
      }
      if (mudou) salvar(cadastro, destino);
    }
    const e = ler();
    for (const a of lista) {
      const casa = path.dirname(path.dirname(a.cofre_arquivo));
      if (!Object.hasOwn(e.agentes, a.slug) && !fs.existsSync(path.join(casa, 'runner/integrado.json'))
          && !fs.existsSync(path.join(casa, 'runner/biblioteca')) && !fs.existsSync(path.join(casa, 'cofre/global.env'))) continue;
      const fd = travarAgente(a.slug);
      try {
        exigir(instanciaDe(registro.obter(a.slug)) === instanciaDe(a), 'A instância mudou durante a restauração.', 409);
        exigirRevisao(e, a);
        materializar(e, a);
      } finally { fs.closeSync(fd); }
    }
  }
  async function comAgente(slug, operacao) {
    const fd = travarAgente(slug);
    try { return await operacao(); } finally { fs.closeSync(fd); }
  }
  async function reconciliar() {
    if (fs.existsSync(arquivo) || fs.existsSync(transacao)) await executar({ acao: 'aplicar' });
  }
  return { painel, conteudo, executar, reconciliar, acesso, recusado, comAgente, restaurarProjecoes, tentativa };
}
module.exports = { criarRecursosEmpresa };

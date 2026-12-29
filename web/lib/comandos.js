'use strict';
// Comandos de barra na conversa (referência completa em web/docs/COMANDOS-DE-BARRA.md).
//
// Este módulo faz três coisas:
//   1. monta o catálogo de um agente: os comandos nativos do motor (Claude Code ou Codex) que rodam
//      pelo runner, os que não rodam (com o motivo) e as skills lidas do disco da casa dele;
//   2. reconhece, no texto que a pessoa mandou, se aquilo é um comando de barra;
//   3. devolve uma DECISÃO para a conversa: seguir como texto, entregar um comando (cru ou dentro do
//      envelope) ou recusar com status, código e o que fazer.
// Não há dependência do panel: o web roda separado, então o leitor de cabeçalho de SKILL.md é uma
// cópia enxuta do de panel/lib/skills.js.

const fs = require('node:fs');
const path = require('node:path');

// A raiz do repositório instalado: onde ficam as skills de fábrica vistas do host.
const RAIZ_REPO = path.resolve(__dirname, '..', '..');
const PREFIXO_APP_CONTAINER = '/opt/dgclaw/app';
const RX_BARRA = /^\/([A-Za-z0-9][A-Za-z0-9:._-]*)(\s+[\s\S]*)?$/;
const RX_NOME = /^[A-Za-z0-9][A-Za-z0-9:._-]*$/;
const MAX_DESCRICAO = 160;
const MAX_LEITURA_SKILL = 16 * 1024;
const TTL_DISCO_MS = 10 * 1000;
const MAX_SUGESTOES = 5;

// ── nativos ────────────────────────────────────────────────────────────────

const MOTIVO_CONFIG = 'Abre uma tela de configuração no terminal. Configure pelo painel do agente ou pelo terminal dele no painel.';
const MOTIVO_EDITOR = 'Abre um editor de texto no terminal. Peça ao agente para editar a memória, em conversa.';
const MOTIVO_MENU = 'Abre um menu de escolha no terminal. Use o terminal do agente no painel.';
const MOTIVO_SAIR = 'Encerraria a sessão do agente. Para reiniciar, use o painel.';
const MOTIVO_TELA = 'Mostra uma tela no terminal que não chega na conversa, ou pede confirmação lá. Use o terminal do agente no painel.';
const MOTIVO_CONTA = 'Gerenciar a conta não funciona pela conversa digitada. Use o cartão de login da tela ou siga /api/v1/login/docs.md.';
const MOTIVO_MODELO_CODEX = 'Abre um menu de escolha no terminal. Troque o modelo pelo painel do agente.';

const roda = (nome, descricao, argumentos, espera, extra) =>
  Object.assign({ nome, tipo: 'nativo', descricao, argumentos, roda: true, espera_resposta: espera }, extra || {});
const naoRoda = (nome, descricao, motivo) =>
  ({ nome, tipo: 'nativo', descricao, argumentos: null, roda: false, motivo, espera_resposta: false });

const TELA_LOGIN = { nome: '/login', tipo: 'tela', descricao: 'Abre o cartão de login da conta do motor', argumentos: null, roda: true, espera_resposta: false };

function nativosClaude() {
  return [
    roda('/compact', 'Resume a conversa para liberar contexto', 'instruções opcionais', false),
    roda('/clear', 'Começa uma conversa limpa (a anterior fica no disco)', null, false),
    roda('/context', 'Mostra quanto do contexto está ocupado', null, false),
    roda('/cost', 'Mostra o gasto e a duração da sessão', null, false),
    roda('/model', 'Troca o modelo da sessão, ex.: /model sonnet', 'nome do modelo (obrigatório)', false, { argumento_obrigatorio: true, exemplo: '/model sonnet' }),
    roda('/init', 'Pede ao agente para escrever o CLAUDE.md da pasta', null, true),
    roda('/review', 'Pede uma revisão de código', 'número do PR opcional', true),
    roda('/security-review', 'Pede uma revisão de segurança das mudanças', null, true),
    ...['/config:Configurações do Claude Code', '/permissions:Regras de permissão das ferramentas', '/hooks:Hooks do Claude Code',
      '/agents:Subagentes do Claude Code', '/mcp:Servidores MCP', '/plugin:Plugins do Claude Code', '/skills:Lista de skills do terminal',
      '/statusline:Linha de status do terminal', '/output-style:Estilo de resposta', '/theme:Tema do terminal', '/vim:Modo vim do campo de texto',
      '/privacy-settings:Configurações de privacidade'].map((s) => naoRoda(s.split(':')[0], s.split(':')[1], MOTIVO_CONFIG)),
    naoRoda('/memory', 'Edita os arquivos de memória', MOTIVO_EDITOR),
    ...['/resume:Retoma uma conversa anterior', '/rewind:Volta a conversa para um ponto anterior', '/export:Exporta a conversa'].map((s) => naoRoda(s.split(':')[0], s.split(':')[1], MOTIVO_MENU)),
    naoRoda('/logout', 'Sai da conta do Claude Code', MOTIVO_CONTA),
    naoRoda('/exit', 'Encerra o Claude Code', MOTIVO_SAIR),
    naoRoda('/quit', 'Encerra o Claude Code', MOTIVO_SAIR),
    ...['/help:Ajuda do terminal', '/status:Status do Claude Code', '/doctor:Diagnóstico da instalação', '/usage:Uso do plano', '/release-notes:Novidades da versão',
      '/bug:Envia um relato de erro', '/feedback:Envia um comentário', '/ide:Integração com o editor', '/terminal-setup:Configura o terminal',
      '/upgrade:Troca de plano', '/install-github-app:Instala o app do GitHub', '/add-dir:Adiciona uma pasta de trabalho', '/bashes:Lista os comandos em segundo plano',
      '/todos:Lista de tarefas do terminal'].map((s) => naoRoda(s.split(':')[0], s.split(':')[1], MOTIVO_TELA)),
  ];
}

function nativosCodex() {
  return [
    roda('/compact', 'Resume a conversa para liberar contexto', null, false),
    roda('/new', 'Começa uma conversa nova', null, false),
    roda('/clear', 'Apelido de /new: o Web troca antes de entregar', null, false, { vira: '/new' }),
    roda('/init', 'Pede ao agente para escrever o AGENTS.md da pasta', null, true),
    roda('/review', 'Pede uma revisão das mudanças', null, true),
    naoRoda('/model', 'Troca o modelo da sessão', MOTIVO_MODELO_CODEX),
    naoRoda('/approvals', 'Muda o nível de aprovação', MOTIVO_CONFIG),
    naoRoda('/mcp', 'Servidores MCP', MOTIVO_CONFIG),
    naoRoda('/status', 'Status do Codex', MOTIVO_TELA),
    naoRoda('/diff', 'Mostra as diferenças do Git', MOTIVO_TELA),
    naoRoda('/mention', 'Escolhe um arquivo para citar', MOTIVO_MENU),
    naoRoda('/logout', 'Sai da conta do Codex', MOTIVO_CONTA),
    naoRoda('/quit', 'Encerra o Codex', MOTIVO_SAIR),
  ];
}

// ── skills do disco ────────────────────────────────────────────────────────

function tiraAspas(v) {
  const t = v.trim();
  if (t.length >= 2 && ((t[0] === '"' && t.endsWith('"')) || (t[0] === "'" && t.endsWith("'")))) return t.slice(1, -1);
  return t;
}

/** Devolve { name, description, ... } do cabeçalho, ou null se o arquivo não abre com `---`. */
function lerFrontmatter(texto) {
  const linhas = texto.replace(/^﻿/, '').split(/\r?\n/);
  if (linhas[0].trim() !== '---') return null;
  const fim = linhas.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (fim < 0) return null;
  const campos = {};
  for (let i = 1; i < fim; i++) {
    // Sem expressão regular no valor: com muitos espaços, ela leva um tempo que cresce ao quadrado.
    const doisPontos = linhas[i].indexOf(':');
    const chave = linhas[i].slice(0, Math.max(doisPontos, 0));
    if (!/^[A-Za-z0-9_-]+$/.test(chave)) continue;
    const resto = linhas[i].slice(doisPontos + 1).trim();
    if (resto === '' || /^[>|][+-]?$/.test(resto)) {
      const partes = [];
      let j = i + 1;
      while (j < fim && (/^\s+\S/.test(linhas[j]) || linhas[j].trim() === '')) { partes.push(linhas[j].trim()); j++; }
      const dobrado = resto.startsWith('|') ? '\n' : ' ';
      campos[chave] = partes.join(dobrado).trimEnd().replace(/ {2,}/g, ' ');
      i = j - 1;
    } else {
      campos[chave] = tiraAspas(resto);
    }
  }
  return campos;
}

function cortaDescricao(d) {
  const t = String(d || '').replace(/\s+/g, ' ').trim();
  return t.length > MAX_DESCRICAO ? `${t.slice(0, MAX_DESCRICAO - 1).trimEnd()}…` : t;
}

const semBarraFinal = (p) => String(p || '').replace(/\/+$/, '');

/**
 * Anda por `caminho` a partir da última pasta de `pilha`, sem sair das `raizes` em nenhum passo, e devolve a pilha nova.
 * O agente escreve na casa dele e o Web lê com mais permissão que ele, então quem segue os atalhos é este código, e não o
 * kernel: cada parte é aberta a partir da anterior, sem seguir atalho, na ordem em que o sistema a resolveria (o ".." volta para
 * a pasta de onde se veio). Trocar o caminho no meio não muda nada.
 * Cada item da pilha é um descritor; os que forem abertos aqui entram em `abertos`, para quem chamou fechar.
 * Uma raiz é { fd, nomes }, com os caminhos absolutos pelos quais ela é conhecida no host e no container. Se ela não abriu, tem
 * `erro` no lugar do `fd`, e o que depende dela falha com `fabrica: true`: não dá para dizer que o atalho está quebrado.
 * O erro traz `atalho: true` quando havia um atalho no caminho. `limite.passos` é o que ainda se pode andar neste catálogo: a
 * leitura é síncrona, e um agente com caminhos enormes não pode segurar o Web dos outros.
 */
const O_PATH = 0x200000; // o Node não traz a constante; o valor é o mesmo em x86-64 e arm64
const MAX_ATALHOS = 10; // por etapa; são quatro até o SKILL.md, e o sistema desiste em 40
const MAX_PASSOS = 10000;
const MAX_ITENS = 10000;
const MAX_SKILLS = 500; // a 16 KB cada, 8 MB por catálogo
const MAX_PASSOS_POR_CAMINHO = 200;
function andar(pilha, caminho, raizes, abertos, limite) {
  let atual = [...pilha]; const partes = caminho.split('/'); let atalhos = 0; let passos = 0;
  try {
    while (partes.length) {
      const nome = partes.shift();
      if (++passos > MAX_PASSOS_POR_CAMINHO || --limite.passos < 0) throw Object.assign(new Error('tem um caminho longo demais'), { longo: true });
      if (!nome || nome === '.' || nome === '..') {
        if (!fs.fstatSync(atual[atual.length - 1]).isDirectory()) throw new Error('passa por algo que não é uma pasta'); // como o sistema faz
        if (nome === '..' && atual.length === 1) throw new Error('sai da casa do agente');
        if (nome === '..') atual.pop();
        continue;
      }
      const aqui = `/proc/self/fd/${atual[atual.length - 1]}/${nome}`;
      const fd = fs.openSync(aqui, O_PATH | fs.constants.O_NOFOLLOW);
      abertos.push(fd);
      if (!fs.fstatSync(fd).isSymbolicLink()) { atual.push(fd); continue; }
      if (++atalhos > MAX_ATALHOS) throw Object.assign(new Error('tem atalhos demais'), { longo: true });
      const bytes = fs.readlinkSync(aqui, { encoding: 'buffer' }); let destino = bytes.toString('utf8');
      if (!Buffer.from(destino).equals(bytes)) throw new Error('tem um nome que não dá para ler'); // senão abriria outro arquivo
      if (path.isAbsolute(destino)) {
        destino = destino.replace(/\/(\.?\/)+/g, '/'); // "//" e "/./" são a mesma pasta; o ".." fica para o laço
        const achado = raizes.flatMap((r) => r.nomes.map((n) => ({ r, n }))).find(({ n }) => destino === n || destino.startsWith(`${n}/`));
        if (!achado) throw new Error('fica fora da casa do agente');
        if (achado.r.erro) throw Object.assign(new Error('depende das skills de fábrica'), { fabrica: true });
        atual = [achado.r.fd]; destino = destino.slice(achado.n.length);
      }
      partes.unshift(...destino.split('/'));
    }
    return atual;
  } catch (e) { e.atalho = atalhos > 0; throw e; }
}

/** O destino do atalho falta ou foi recusado. Outra falha (permissão, disco, descritores) não é culpa do atalho. */
const atalhoRuim = (e) => e.atalho && !e.fabrica && (!e.code || e.code === 'ENOENT' || e.code === 'ENOTDIR');

function fecharTodos(fds) { for (const fd of fds.splice(0)) fs.closeSync(fd); }

/**
 * Abre uma raiz de leitura. `noContainer` é o caminho dela visto pelo agente; quem não tem container a vê pelo caminho do host.
 * Devolve null se ela não existe (nada é lido por ela).
 */
function abrirRaiz(caminho, noContainer, abertos) {
  try {
    const real = fs.realpathSync(caminho); const fd = fs.openSync(real, O_PATH | fs.constants.O_DIRECTORY);
    abertos.push(fd);
    return { fd, nomes: (noContainer ? [noContainer] : [caminho, real]).map(semBarraFinal) };
  } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

/** As pastas e os atalhos de uma pasta, em ordem, até MAX_ITENS itens. Lê aos poucos: uma pasta enorme não vai inteira para a memória. */
function listar(fdPasta) {
  const pasta = fs.opendirSync(`/proc/self/fd/${fdPasta}`, { encoding: 'buffer' }); const itens = []; let vistos = 0; let ent;
  try {
    while ((ent = pasta.readSync()) && ++vistos <= MAX_ITENS) {
      const nome = ent.name.toString('utf8');
      // Um byte que não é UTF-8 viraria outro nome, e abriria outra pasta.
      if (ent.isDirectory() || ent.isSymbolicLink()) itens.push({ nome, legivel: Buffer.from(nome).equals(ent.name) });
    }
  } finally { pasta.closeSync(); }
  return { itens: itens.sort((a, b) => (a.nome < b.nome ? -1 : 1)), sobrou: vistos > MAX_ITENS };
}

/** O começo do arquivo comum que está no topo da pilha. */
function lerComeco(pilha) {
  const alvo = pilha[pilha.length - 1];
  if (!fs.fstatSync(alvo).isFile()) throw new Error('não é um arquivo comum');
  const fd = fs.openSync(`/proc/self/fd/${alvo}`, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const buf = Buffer.alloc(MAX_LEITURA_SKILL);
    return buf.subarray(0, fs.readSync(fd, buf, 0, MAX_LEITURA_SKILL, 0)).toString('utf8');
  } finally { fs.closeSync(fd); }
}

/**
 * Lê as skills de <home_host>/.claude/skills. Nunca lança: problema vira aviso. Só lê arquivo comum que esteja na casa do
 * agente ou nas skills de fábrica; para o resto, o aviso é o mesmo, exista ou não o destino.
 * Devolve { skills:[{nome, pasta, descricao}], pastas:[{caminho, existe, erro?}], avisos:[] }.
 */
function lerSkillsDoDisco(agente, raizRepo) {
  const abertos = [];
  try { return lerSkills(agente, raizRepo, abertos); } finally { fecharTodos(abertos); }
}

function lerSkills(agente, raizRepo, abertos) {
  const avisos = []; const skills = [];
  if (!agente.home_host) {
    avisos.push(`O registro do agente ${agente.nome} não tem home_host, então não sei onde procurar as skills dele. As skills não aparecem na lista.`);
    return { skills, pastas: [], avisos };
  }
  const dir = path.join(agente.home_host, '.claude', 'skills');
  const pasta = { caminho: dir, existe: true };
  let casa; let fabrica; let raizes; let entradas; let pilhaDir; const limite = { passos: MAX_PASSOS };
  const semFabrica = (quais) => avisos.push(`Não consegui abrir as skills de fábrica em ${path.join(raizRepo, 'skills')} (${fabrica.erro}), então não deu para conferir ${quais}. O atalho pode estar certo: não apague. Confira essa pasta no servidor.`);
  const demais = () => avisos.push(`A pasta de skills ${dir} tem itens ou atalhos demais para ler de uma vez, então a lista do menu está incompleta. Tire dela o que não é skill.`);
  // Só o Admin roda fora de container. Sem home_container, o registro repete ali o home_host, e aí vale a montagem padrão.
  const proprio = semBarraFinal(agente.home_container) !== semBarraFinal(agente.home_host) && agente.home_container;
  const emContainer = agente.tipo === 'admin' ? null : proprio || '/home/agente';
  try {
    casa = abrirRaiz(agente.home_host, emContainer, abertos);
    if (!casa) {
      pasta.existe = false;
      avisos.push(`Não achei a casa do agente ${agente.nome} em ${agente.home_host}. As skills dele não aparecem na lista.`);
      return { skills, pastas: [pasta], avisos };
    }
    const dirFabrica = path.join(raizRepo, 'skills'); const fabricaNoContainer = emContainer && `${PREFIXO_APP_CONTAINER}/skills`;
    try { fabrica = abrirRaiz(dirFabrica, fabricaNoContainer, abertos) || { erro: 'ENOENT' }; } catch (e) { fabrica = { erro: e.code || e.message }; }
    if (fabrica.erro) fabrica.nomes = [semBarraFinal(fabricaNoContainer || dirFabrica)];
    raizes = [casa, fabrica];
    pilhaDir = andar([casa.fd], '.claude', raizes, abertos, limite);
    pilhaDir = andar(pilhaDir, 'skills', raizes, abertos, limite);
    entradas = listar(pilhaDir[pilhaDir.length - 1]);
  } catch (e) {
    pasta.existe = false;
    if (e.fabrica) {
      pasta.erro = 'depende das skills de fábrica, que não abriram';
      semFabrica(`a pasta de skills ${dir}`);
    } else if (e.longo) {
      pasta.erro = 'passa por atalhos demais';
      avisos.push(`A pasta de skills ${dir} passa por atalhos demais ou por um caminho longo demais. Aponte o atalho direto para a pasta final.`);
    } else if (atalhoRuim(e)) {
      pasta.erro = 'é um atalho que não posso seguir';
      avisos.push(`A pasta de skills ${dir} passa por um atalho para um lugar que não existe ou que fica fora da casa do agente. As skills dela não aparecem na lista.`);
    } else if (e.code !== 'ENOENT') {
      pasta.erro = `não consegui abrir: ${e.code || e.message}`;
      avisos.push(`Não consegui abrir a pasta de skills ${dir} (${e.code || e.message}). Confira a permissão da pasta; as skills do agente não aparecem na lista.`);
    }
    return { skills, pastas: [pasta], avisos };
  }
  if (entradas.sobrou) demais(); // o que coube na lista ainda é lido
  let lidas = 0; const daFabrica = [];
  for (const ent of entradas.itens) {
    if (!ent.legivel) {
      avisos.push(`A pasta de skill "${ent.nome}" tem um caractere que não dá para ler no nome. Ela não aparece na lista.`);
      continue;
    }
    const arquivo = path.join(dir, ent.nome, 'SKILL.md');
    let texto; let qual = path.dirname(arquivo); const daSkill = [];
    try {
      const pilha = andar(pilhaDir, ent.nome, raizes, daSkill, limite);
      qual = arquivo;
      const achado = andar(pilha, 'SKILL.md', raizes, daSkill, limite);
      if (++lidas > MAX_SKILLS) { demais(); break; }
      texto = lerComeco(achado);
    } catch (e) {
      if (limite.passos < 0) {
        demais();
        break;
      }
      if (e.fabrica) { daFabrica.push(ent.nome); continue; }
      if (e.longo) {
        avisos.push(`A skill "${ent.nome}" passa por atalhos demais ou por um caminho longo demais para o menu. Aponte ${qual} direto para ${qual === arquivo ? 'o arquivo final' : 'a pasta final'}.`);
        continue;
      }
      if (atalhoRuim(e)) {
        avisos.push(`A skill "${ent.nome}" depende de um atalho para um lugar que não existe ou que fica fora da casa do agente. Recrie ou apague só o atalho ${qual}.`);
        continue;
      }
      if (e.code === 'ENOENT') continue; // pasta sem SKILL.md não é skill: não é erro
      avisos.push(`Não consegui ler ${arquivo} (${e.code || e.message}), então a skill "${ent.nome}" não aparece na lista. Confira se o arquivo existe e se dá para ler.`);
      continue;
    } finally { fecharTodos(daSkill); }
    const fm = lerFrontmatter(texto);
    if (!fm) {
      avisos.push(`O SKILL.md da skill "${ent.nome}" (${arquivo}) não começa com o cabeçalho entre "---", então ela não aparece na lista. Peça ao agente para corrigir o arquivo.`);
      continue;
    }
    const nome = (fm.name && fm.name.trim()) || ent.nome;
    if (!RX_NOME.test(nome)) {
      avisos.push(`A skill da pasta "${ent.nome}" tem o nome "${nome}", que não dá para chamar pela barra (use letras, números, "-", "_", ".", ":"). Ela não aparece na lista.`);
      continue;
    }
    skills.push({ nome, pasta: ent.nome, descricao: cortaDescricao(fm.description) || 'Sem descrição no cabeçalho da skill.' });
  }
  if (daFabrica.length) semFabrica(daFabrica.length > 1 ? `as skills ${daFabrica.join(', ')}` : `a skill ${daFabrica[0]}`);
  return { skills, pastas: [pasta], avisos };
}

// ── sugestões ──────────────────────────────────────────────────────────────

function distancia(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]; prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

/** Até 5 nomes parecidos: começa com / contém / pouca distância de edição. */
function sugerir(digitado, itens) {
  const d = digitado.toLowerCase();
  const pontuados = [];
  for (const it of itens) {
    if (!it.roda) continue;
    const n = it.nome.slice(1).toLowerCase();
    let ponto = null;
    if (n.startsWith(d) || d.startsWith(n)) ponto = 0;
    else if (n.includes(d) || d.includes(n)) ponto = 1;
    else {
      const dist = distancia(d, n);
      if (dist <= Math.max(2, Math.ceil(Math.max(d.length, n.length) / 3))) ponto = 2 + dist;
    }
    if (ponto !== null) pontuados.push({ nome: it.nome, ponto });
  }
  pontuados.sort((a, b) => a.ponto - b.ponto || (a.nome < b.nome ? -1 : 1));
  return pontuados.slice(0, MAX_SUGESTOES).map((x) => x.nome);
}

// ── o módulo ───────────────────────────────────────────────────────────────

function provedorNormalizado(p) {
  const t = String(p || '');
  if (/codex|openai/i.test(t)) return 'codex';
  if (/claude|anthropic/i.test(t)) return 'claude';
  return null;
}

function criarComandos({ runner, log, agora, raizRepo }) {
  const relogio = agora || (() => Date.now());
  const raiz = raizRepo || RAIZ_REPO;
  const discos = new Map(); // `${slug}|${home_host}` -> { ts, valor }

  function doDisco(agente) {
    const chave = `${agente.slug}|${agente.home_host || ''}`;
    const c = discos.get(chave);
    if (c && relogio() - c.ts < TTL_DISCO_MS) return c.valor;
    const valor = lerSkillsDoDisco(agente, raiz);
    discos.set(chave, { ts: relogio(), valor });
    return valor;
  }

  /** O provedor do agente agora: runner, depois registro, depois claude. Devolve { provedor, aviso|null }. */
  async function descobreProvedor(agente) {
    let motivo = '';
    try {
      const r = await runner.provedor(agente, 1500);
      if (r.ok) {
        const p = provedorNormalizado(r.dados.provedor);
        if (p) return { provedor: p, aviso: null };
        motivo = `o runner respondeu o provedor ${JSON.stringify(r.dados.provedor == null ? null : String(r.dados.provedor).slice(0, 40))}, que não reconheço`;
      } else motivo = r.erro || 'o runner não respondeu';
    } catch (e) {
      motivo = e.message;
    }
    const doRegistro = provedorNormalizado(agente.provedor);
    if (doRegistro) return { provedor: doRegistro, aviso: `Não consegui saber o motor pelo runner (${motivo}). Usei o do registro do agente (${doRegistro}); se você trocou o motor há pouco, a lista pode estar desatualizada.` };
    const aviso = `Não consegui saber o motor do agente ${agente.nome} (${motivo}) e o registro também não diz. Assumi o Claude Code; se o agente usa Codex, a lista pode estar errada.`;
    if (log) log('aviso', `Comandos de ${agente.slug}: ${aviso}`);
    return { provedor: 'claude', aviso };
  }

  /** O catálogo de um agente: { provedor, comandos, pastas_de_skills, avisos }. */
  async function catalogo(agente) {
    const { provedor, aviso } = await descobreProvedor(agente);
    const avisos = aviso ? [aviso] : [];
    const nativos = provedor === 'codex' ? nativosCodex() : nativosClaude();
    const comandos = [...nativos, Object.assign({}, TELA_LOGIN)];
    const usados = new Set(comandos.map((c) => c.nome.toLowerCase()));
    const disco = doDisco(agente);
    avisos.push(...disco.avisos);
    for (const s of disco.skills) {
      const nome = `/${s.nome}`;
      if (usados.has(nome.toLowerCase())) {
        const nativo = comandos.find((c) => c.nome.toLowerCase() === nome.toLowerCase());
        avisos.push(nativo && nativo.tipo === 'skill'
          ? `Há duas skills chamadas "${s.nome}". A de ${nativo.pasta ? `.claude/skills/${nativo.pasta}` : 'outra pasta'} ficou e a da pasta ".claude/skills/${s.pasta}" foi ignorada. Renomeie uma delas.`
          : `A skill "${s.nome}" (pasta .claude/skills/${s.pasta}) tem o mesmo nome do comando nativo ${nome}, então ela não pode ser chamada pela barra. Renomeie a skill (campo "name" do cabeçalho do SKILL.md).`);
        continue;
      }
      usados.add(nome.toLowerCase());
      comandos.push({ nome, tipo: 'skill', descricao: s.descricao, argumentos: 'o pedido', roda: true, espera_resposta: true, pasta: s.pasta });
    }
    return { provedor, comandos, pastas_de_skills: disco.pastas, avisos };
  }

  const erro = (status, codigo, motivo, extra) => ({ erro: { status, codigo, erro: motivo, ...(extra || {}) } });

  /**
   * Decide o que fazer com o texto que a pessoa mandou.
   * Devolve { tipo:'texto', texto? } | { tipo:'comando', entregue_como, textoParaRunner, comando } | { erro:{status, codigo, erro, ...} }.
   * Com `texto` na decisão, a conversa usa esse texto no lugar do original (caso `//`).
   */
  async function decidir(agente, textoBruto, { temAnexos } = {}) {
    const texto = typeof textoBruto === 'string' ? textoBruto.trim() : '';
    if (temAnexos || !texto.startsWith('/')) return { tipo: 'texto' };
    if (texto.startsWith('//')) return { tipo: 'texto', texto: texto.slice(1) };
    const m = RX_BARRA.exec(texto);
    if (!m) return { tipo: 'texto' };
    const digitado = m[1];
    const args = (m[2] || '').trim();
    const cat = await catalogo(agente);
    const item = cat.comandos.find((c) => c.nome === `/${digitado}`) || cat.comandos.find((c) => c.nome.toLowerCase() === `/${digitado}`.toLowerCase());
    if (!item) {
      const sugestoes = sugerir(digitado, cat.comandos);
      return erro(404, 'COMANDO_INEXISTENTE',
        `O comando /${digitado} não existe para ${agente.nome} (motor ${cat.provedor === 'codex' ? 'Codex' : 'Claude Code'}).` +
        (sugestoes.length ? ` Parecidos: ${sugestoes.join(', ')}.` : ' Digite / no campo para ver a lista do que dá para usar.') +
        ` Se era um texto para o agente e não um comando, comece com duas barras (//${digitado}). Nada foi enviado.`,
        { sugestoes, provedor: cat.provedor });
    }
    if (item.tipo === 'tela') {
      return erro(422, 'COMANDO_DA_TELA',
        `${item.nome} é tratado pela tela (abre o cartão "entrar na conta") e não vai ao agente. Pela API, siga /api/v1/login/docs.md. Nada foi enviado.`,
        { comando: item.nome, docs: '/api/v1/login/docs.md' });
    }
    if (!item.roda) {
      return erro(422, 'COMANDO_NAO_RODA',
        `${item.nome} não roda pela conversa. ${item.motivo} Nada foi enviado.`,
        { comando: item.nome, motivo: item.motivo });
    }
    if (item.argumento_obrigatorio && !args) {
      return erro(400, 'COMANDO_PEDE_ARGUMENTO',
        `${item.nome} sem argumento abre um menu de escolha no terminal, e o terminal do agente ficaria parado nele. Mande com o nome, por exemplo: ${item.exemplo}. Nada foi enviado.`,
        { comando: item.nome, exemplo: item.exemplo });
    }
    const comando = { nome: item.nome, tipo: item.tipo, espera_resposta: item.espera_resposta };
    if (item.tipo === 'skill' && cat.provedor === 'codex') {
      // O Codex do runner não lê ~/.claude/skills: a skill vai como fala normal, com o pedido explícito.
      const texto2 = `Rode a skill "${item.nome.slice(1)}" (arquivo .claude/skills/${item.pasta}/SKILL.md): leia o SKILL.md e siga o roteiro com estes argumentos: ${args || '(nenhum)'}`;
      return { tipo: 'comando', entregue_como: 'envelope', textoParaRunner: texto2, comando };
    }
    const nomeFinal = item.vira || item.nome; // /clear no Codex vira /new
    if (item.vira) comando.executado_como = item.vira;
    // Cru vai digitado no campo do TUI: uma quebra de linha ali pode virar Enter no meio do comando.
    const argsCru = args.replace(/\s+/g, ' ');
    return { tipo: 'comando', entregue_como: 'cru', textoParaRunner: argsCru ? `${nomeFinal} ${argsCru}` : nomeFinal, comando };
  }

  return { catalogo, decidir };
}

module.exports = { criarComandos, lerSkillsDoDisco, lerFrontmatter, sugerir, nativosClaude, nativosCodex, RX_BARRA, RAIZ_REPO };

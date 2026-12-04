'use strict';
// Equipe: as pessoas da empresa, a função de cada uma e o agente dela (docs em web/docs/EQUIPE.md).
// Dados em <dataDir>/equipe/equipe.json (modo 600, gravação atômica por gravaArquivoSeguro, uma gravação por vez).
// Desligar é datar (desligado_em), nunca apagar. As funções vêm de fábrica de templates/implantacao/funcoes.json
// (o arquivo do repositório, nunca gravado pelo Web); a cópia da instalação em <dataDir>/equipe/funcoes.json só nasce
// quando o dono edita as funções e nunca é apagada. Arquivo ilegível nunca é sobrescrito: o Web recusa e explica.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { gravaArquivoSeguro } = require('./grava-seguro');
const { normalizaEmail } = require('./colaboradores');
const { instanciaDe } = require('./instancia');

const RX_SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const RX_INTEGRACAO = /^[a-z0-9][a-z0-9-]{0,31}$/;
const RX_FUNCAO = /^[a-z0-9][a-z0-9-]{0,31}$/;
const RX_ID_PESSOA = /^[A-Za-z0-9_-]{8,64}$/;
const MOTORES = ['claude', 'codex'];
const MAX_PESSOAS = 200;
const MAX_FUNCOES = 50;
const MAX_INTEGRACOES_POR_LISTA = 20;
// Sem controle, < >, crase, aspas duplas, cifrão e contrabarra: o nome entra em texto que o Admin lê e em comando de shell.
const RX_PROIBIDOS_NOME = /[\u0000-\u001f\u007f<>`"$\\]/;
const PASTA = { modo: 0o700, uid: process.getuid(), gid: process.getgid(), recursiva: true };
const ARQUIVO_FABRICA = path.join(__dirname, '..', '..', 'templates', 'implantacao', 'funcoes.json');

function erroStatus(status, mensagem) {
  const e = new Error(mensagem);
  e.status = status;
  return e;
}

function texto(bruto, campo, { obrigatorio, max, proibidos }) {
  if (bruto == null || bruto === '') {
    if (obrigatorio) throw erroStatus(400, `Informe o campo "${campo}".`);
    return '';
  }
  if (typeof bruto !== 'string') throw erroStatus(400, `O campo "${campo}" precisa ser um texto.`);
  const t = bruto.trim().replace(/\s+/g, ' ');
  if (!t && obrigatorio) throw erroStatus(400, `Informe o campo "${campo}".`);
  if (proibidos.test(bruto)) throw erroStatus(400, `O campo "${campo}" não pode ter quebra de linha, aspas duplas, crase, cifrão, contrabarra nem os sinais < e >.`);
  if (t.length > max) throw erroStatus(400, `O campo "${campo}" tem ${t.length} caracteres e o limite é ${max}.`);
  return t;
}

const normalizaNome = (b) => texto(b, 'nome', { obrigatorio: true, max: 80, proibidos: RX_PROIBIDOS_NOME });

function normalizaIntegracoes(bruto, campo) {
  if (bruto == null) return [];
  if (!Array.isArray(bruto)) throw erroStatus(400, `O campo "${campo}" precisa ser uma lista de ids de integração (ex.: ["gmail", "agenda"]).`);
  if (bruto.length > MAX_INTEGRACOES_POR_LISTA) throw erroStatus(400, `O campo "${campo}" tem ${bruto.length} itens e o limite é ${MAX_INTEGRACOES_POR_LISTA}.`);
  const vistos = [];
  for (const id of bruto) {
    if (typeof id !== 'string' || !RX_INTEGRACAO.test(id)) {
      throw erroStatus(400, `"${String(id).slice(0, 40)}" não é um id de integração válido em "${campo}": use letras minúsculas, números e hífen (ex.: gmail, nota-fiscal).`);
    }
    if (!vistos.includes(id)) vistos.push(id);
  }
  return vistos;
}

function normalizaFuncoes(bruto) {
  if (!Array.isArray(bruto) || !bruto.length) throw erroStatus(400, 'Mande a lista de funções no campo "funcoes", com pelo menos uma função.');
  if (bruto.length > MAX_FUNCOES) throw erroStatus(400, `A lista tem ${bruto.length} funções e o limite é ${MAX_FUNCOES}.`);
  const ids = new Set();
  return bruto.map((f, i) => {
    if (!f || typeof f !== 'object' || Array.isArray(f)) throw erroStatus(400, `A função ${i + 1} precisa ser um objeto com id, nome, descricao e integracoes.`);
    if (typeof f.id !== 'string' || !RX_FUNCAO.test(f.id)) throw erroStatus(400, `A função ${i + 1} tem id inválido (${JSON.stringify(f.id)}): use letras minúsculas, números e hífen, até 32 caracteres.`);
    if (ids.has(f.id)) throw erroStatus(400, `O id "${f.id}" aparece em mais de uma função.`);
    ids.add(f.id);
    const nome = texto(f.nome, `funcoes[${i}].nome`, { obrigatorio: true, max: 60, proibidos: RX_PROIBIDOS_NOME });
    const descricao = texto(f.descricao, `funcoes[${i}].descricao`, { obrigatorio: false, max: 200, proibidos: RX_PROIBIDOS_NOME });
    return { id: f.id, nome, descricao, integracoes: normalizaIntegracoes(f.integracoes, `funcoes[${i}].integracoes`) };
  });
}

/** Nome curto (slug) sugerido a partir do nome da pessoa: sem acento, minúsculas, hífen, até 31 caracteres. */
function slugDoNome(nome) {
  const s = String(nome || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 31).replace(/-+$/g, '');
  return s.length >= 2 ? s : 'pessoa';
}

/** config: { dataDir }; registro (agentes); log; agora (relógio). */
function criarEquipe({ config, log, agora, registro }) {
  const relogio = agora || (() => Date.now());
  const pasta = path.join(config.dataDir, 'equipe');
  const arquivo = path.join(pasta, 'equipe.json');
  const arquivoFuncoes = path.join(pasta, 'funcoes.json');
  let fila = Promise.resolve();

  function lerJson(caminho) {
    let bruto;
    try { bruto = fs.readFileSync(caminho, 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') return { ausente: true };
      return { erro: `${e.code || e.message}` };
    }
    try { return { json: JSON.parse(bruto) }; } catch (e) { return { erro: `JSON quebrado (${e.message})` }; }
  }

  /** O que está errado num registro de pessoa, ou null. Registro estragado bloqueia tudo: nada some em silêncio. */
  function problemaDoRegistro(p, i) {
    const quem = `O registro ${i + 1} da lista de pessoas${p && typeof p.email === 'string' ? ` (${p.email.slice(0, 80)})` : ''}`;
    if (!p || typeof p !== 'object' || Array.isArray(p)) return `${quem} não é um objeto`;
    if (typeof p.id !== 'string' || !RX_ID_PESSOA.test(p.id)) return `${quem} não tem um "id" válido`;
    if (typeof p.email !== 'string' || !p.email) return `${quem} não tem "email"`;
    if (typeof p.nome !== 'string' || !p.nome) return `${quem} não tem "nome"`;
    if (typeof p.funcao !== 'string' || !RX_FUNCAO.test(p.funcao)) return `${quem} tem a "funcao" inválida (${JSON.stringify(p.funcao)})`;
    if (!MOTORES.includes(p.motor)) return `${quem} tem o "motor" inválido (${JSON.stringify(p.motor)})`;
    for (const campo of ['agente', 'agente_reservado']) {
      if (p[campo] != null && (typeof p[campo] !== 'string' || !RX_SLUG.test(p[campo]))) return `${quem} tem "${campo}" inválido`;
    }
    if (p.integracoes_extra != null && (!Array.isArray(p.integracoes_extra) || p.integracoes_extra.some((x) => typeof x !== 'string' || !RX_INTEGRACAO.test(x)))) return `${quem} tem "integracoes_extra" inválido`;
    return null;
  }

  function carregaPessoas() {
    const r = lerJson(arquivo);
    if (r.ausente) return { pessoas: [] };
    let motivo = r.erro || ((!r.json || !Array.isArray(r.json.pessoas)) ? 'o conteúdo não tem a lista "pessoas"' : null);
    if (!motivo) {
      for (let i = 0; i < r.json.pessoas.length && !motivo; i++) motivo = problemaDoRegistro(r.json.pessoas[i], i);
    }
    if (motivo) {
      log('erro', `O arquivo ${arquivo} está ilegível ou com um registro inválido (${motivo}). Não apaguei nem vou regravar o arquivo. Corrija o registro (ou renomeie o arquivo para recomeçar) e tente de novo.`);
      return { ilegivel: motivo };
    }
    return { pessoas: r.json.pessoas };
  }

  function exigePessoas() {
    const c = carregaPessoas();
    if (c.ilegivel) throw erroStatus(500, `O arquivo da Equipe (${arquivo}) está ilegível ou com um registro inválido (${c.ilegivel}), então não mostro nem gravo nada para não perder o que está nele. Corrija esse registro no JSON ou renomeie o arquivo para recomeçar.`);
    return c.pessoas;
  }

  function grava(pessoas) {
    try {
      gravaArquivoSeguro(arquivo, `${JSON.stringify({ versao: 1, pessoas }, null, 2)}\n`, { raiz: config.dataDir, modo: 0o600, pasta: PASTA });
    } catch (e) {
      log('erro', `Não consegui gravar ${arquivo} (${e.code || e.message}). Confira o espaço em disco e a permissão de ${config.dataDir}.`);
      throw erroStatus(500, `Não consegui gravar a lista da Equipe (${e.message}). Confira o espaço em disco e a permissão da pasta de dados do Web.`);
    }
  }

  function transacao(fn) {
    const p = fila.then(() => fn());
    fila = p.catch(() => undefined);
    return p;
  }

  // ── funções ──────────────────────────────────────────────────────────────────
  function funcoesDeFabrica() {
    const r = lerJson(ARQUIVO_FABRICA);
    if (r.erro || r.ausente) {
      log('erro', `Não consegui ler as funções de fábrica ${ARQUIVO_FABRICA} (${r.erro || 'o arquivo não existe'}). Reinstale ou atualize o DG Claw.`);
      throw erroStatus(500, 'Não consegui ler o catálogo de funções de fábrica do DG Claw. Peça ao Admin para conferir a instalação (templates/implantacao/funcoes.json).');
    }
    return normalizaFuncoes(r.json && r.json.funcoes);
  }

  /** { origem: 'instalacao' | 'fabrica', funcoes, aviso? }. A cópia da instalação vence; se estiver ilegível, vale a de fábrica e avisa. */
  function funcoes() {
    const r = lerJson(arquivoFuncoes);
    if (r.ausente) return { origem: 'fabrica', funcoes: funcoesDeFabrica() };
    try {
      if (r.erro) throw new Error(r.erro);
      return { origem: 'instalacao', funcoes: normalizaFuncoes(r.json && r.json.funcoes) };
    } catch (e) {
      log('erro', `O arquivo ${arquivoFuncoes} não vale (${e.message}). Usei as funções de fábrica e não mexi no arquivo.`);
      return { origem: 'fabrica', funcoes: funcoesDeFabrica(), aviso: `As funções da sua instalação (${arquivoFuncoes}) estão ilegíveis (${e.message}), então valem as de fábrica. Corrija o arquivo ou renomeie-o; nada foi apagado.` };
    }
  }

  function definirFuncoes(bruto) {
    return transacao(async () => {
      const lista = normalizaFuncoes(bruto);
      const r = lerJson(arquivoFuncoes);
      if (r.erro) throw erroStatus(500, `O arquivo ${arquivoFuncoes} está ilegível (${r.erro}), então não o sobrescrevo. Corrija o JSON ou renomeie o arquivo e tente de novo.`);
      if (!r.ausente) {
        try { normalizaFuncoes(r.json && r.json.funcoes); } catch (e) {
          throw erroStatus(500, `O arquivo ${arquivoFuncoes} tem um registro que não vale (${e.message}), então não o sobrescrevo para não perder o que está nele. Corrija esse registro no JSON ou renomeie o arquivo e tente de novo.`);
        }
      }
      try {
        gravaArquivoSeguro(arquivoFuncoes, `${JSON.stringify({ versao: 1, funcoes: lista }, null, 2)}\n`, { raiz: config.dataDir, modo: 0o600, pasta: PASTA });
      } catch (e) {
        log('erro', `Não consegui gravar ${arquivoFuncoes} (${e.code || e.message}).`);
        throw erroStatus(500, `Não consegui gravar as funções (${e.message}). Confira o espaço em disco e a permissão da pasta de dados do Web.`);
      }
      return { origem: 'instalacao', funcoes: lista };
    });
  }

  // ── pessoas ──────────────────────────────────────────────────────────────────
  /** Valida o agente e devolve { agente, agente_instancia }: o vínculo guarda a instância, para o agente recriado com o mesmo nome não passar por ele. */
  function validaAgente(slug) {
    if (slug == null || slug === '') return { agente: null, agente_instancia: null };
    if (typeof slug !== 'string' || !RX_SLUG.test(slug)) throw erroStatus(400, `O agente "${String(slug).slice(0, 40)}" não tem o formato de um nome curto (letras minúsculas, números e hífen).`);
    const ag = registro.obter(slug);
    if (!ag) throw erroStatus(404, `Não existe agente com o id "${slug}". Veja GET /api/v1/agents, ou deixe o agente em branco para criar um depois.`);
    if (ag.tipo === 'admin') throw erroStatus(400, 'O Admin não pode ser o agente de uma pessoa: ele mexe no servidor inteiro. Escolha um agente de trabalho.');
    const instancia = instanciaDe(ag);
    if (!instancia) throw erroStatus(500, `Não consegui identificar esta instância do agente ${slug} (casa ausente ou ilegível), e o vínculo precisa dela para não valer num agente recriado com o mesmo nome. Rode "dgclaw agente reparar ${slug}" e tente de novo.`);
    return { agente: slug, agente_instancia: instancia };
  }

  function validaFuncao(id) {
    if (typeof id !== 'string' || !RX_FUNCAO.test(id)) throw erroStatus(400, 'Informe a função da pessoa no campo "funcao" (veja GET /api/v1/equipe/funcoes).');
    if (!funcoes().funcoes.some((f) => f.id === id)) throw erroStatus(400, `Não existe a função "${id}" nesta instalação. Veja GET /api/v1/equipe/funcoes.`);
    return id;
  }

  function validaMotor(m) {
    if (!MOTORES.includes(m)) throw erroStatus(400, `O motor precisa ser "claude" (assinatura Claude) ou "codex" (assinatura ChatGPT). Recebi ${JSON.stringify(m)}.`);
    return m;
  }

  const emailIgual = (a, b) => a.email === b;
  const naoExiste = (id) => erroStatus(404, `Não existe pessoa com o id "${String(id).slice(0, 40)}" na Equipe. Veja GET /api/v1/equipe.`);
  const jaDesligada = (p, fim) => erroStatus(409, `${p.nome} já foi desligada(o) em ${new Date(p.desligado_em).toISOString()}. ${fim}`);

  /** Nomes curtos que já têm dono: o de qualquer pessoa (inclusive desligada, que mantém o agente) ou uma reserva. */
  const nomesEmUso = (pessoas, exceto) => new Set(pessoas.filter((x) => x.id !== exceto).flatMap((x) => [x.agente, x.agente_reservado]).filter(Boolean));

  return {
    arquivo, arquivoFuncoes, MOTORES,
    funcoes, definirFuncoes,

    /** Todas as pessoas (desligadas incluídas), da mais antiga para a mais nova. Lança 500 se o arquivo estiver ilegível. */
    lista() { return exigePessoas().slice().sort((a, b) => a.criado_em - b.criado_em); },
    obter(id) { return exigePessoas().find((p) => p.id === id) || null; },

    criar(corpo) {
      return transacao(async () => {
        const b = corpo && typeof corpo === 'object' ? corpo : {};
        const pessoas = exigePessoas();
        const nome = normalizaNome(b.nome);
        const email = normalizaEmail(b.email);
        const funcao = validaFuncao(b.funcao);
        const motor = validaMotor(b.motor);
        const vinculo = validaAgente(b.agente);
        const extras = normalizaIntegracoes(b.integracoes_extra, 'integracoes_extra');
        if (pessoas.filter((p) => !p.desligado_em).length >= MAX_PESSOAS) throw erroStatus(400, `A Equipe já tem ${MAX_PESSOAS} pessoas ativas, que é o limite. Desligue quem saiu da empresa.`);
        if (pessoas.some((p) => !p.desligado_em && emailIgual(p, email))) throw erroStatus(409, `Já existe uma pessoa ativa na Equipe com o e-mail ${email}.`);
        const t = relogio();
        const pessoa = {
          id: crypto.randomBytes(9).toString('base64url'), nome, email, funcao, ...vinculo, agente_reservado: null, colaborador_id: null,
          motor, integracoes_extra: extras, criado_em: t, atualizado_em: t, desligado_em: null,
        };
        grava([...pessoas, pessoa]);
        return pessoa;
      });
    },

    atualizar(id, corpo) {
      return transacao(async () => {
        const b = corpo && typeof corpo === 'object' ? corpo : {};
        const pessoas = exigePessoas();
        const p = pessoas.find((x) => x.id === id);
        if (!p) throw naoExiste(id);
        if (p.desligado_em) throw jaDesligada(p, 'Cadastre a pessoa de novo se ela voltar.');
        const novo = Object.assign({}, p);
        if ('nome' in b) novo.nome = normalizaNome(b.nome);
        if ('email' in b) {
          novo.email = normalizaEmail(b.email);
          if (pessoas.some((x) => x.id !== id && !x.desligado_em && emailIgual(x, novo.email))) throw erroStatus(409, `Já existe outra pessoa ativa na Equipe com o e-mail ${novo.email}.`);
        }
        if ('funcao' in b) novo.funcao = validaFuncao(b.funcao);
        if ('motor' in b) novo.motor = validaMotor(b.motor);
        // O mesmo agente de novo só refaz o vínculo (a instância) quando o dono pede de propósito: sem isso, salvar a
        // edição de um nome religaria a pessoa a um agente que foi removido e criado de novo.
        if ('agente' in b && (b.agente || null) !== (p.agente || null)) Object.assign(novo, validaAgente(b.agente), { agente_reservado: null });
        else if ('agente' in b && b.agente && b.refazer_vinculo === true) Object.assign(novo, validaAgente(b.agente));
        if ('integracoes_extra' in b) novo.integracoes_extra = normalizaIntegracoes(b.integracoes_extra, 'integracoes_extra');
        novo.atualizado_em = relogio();
        grava(pessoas.map((x) => (x.id === id ? novo : x)));
        return novo;
      });
    },

    /**
     * Uma operação sobre a pessoa `id`, na mesma fila de todas as gravações: fn(pessoa, salva, pessoas) roda com a Equipe
     * recém-lida e `salva(campos)` grava e devolve a pessoa nova. Convite e desligamento passam por aqui, então nunca andam juntos.
     */
    operar(id, fn) {
      return transacao(async () => {
        const pessoas = exigePessoas();
        const p = pessoas.find((x) => x.id === id);
        if (!p) throw naoExiste(id);
        const salva = (campos) => {
          const novo = Object.assign({}, p, campos, { atualizado_em: relogio() });
          grava(pessoas.map((x) => (x.id === id ? novo : x)));
          return novo;
        };
        return fn(p, salva, pessoas);
      });
    },

    /**
     * Reserva o nome curto do agente da pessoa, ligado ao id dela: dois cadastros de homônimos nunca escolhem o mesmo,
     * e repetir o pedido devolve a mesma reserva. Quem já tem agente não reserva nada.
     */
    reservarAgente(id) {
      return this.operar(id, (p, salva, pessoas) => {
        if (p.desligado_em) throw jaDesligada(p, 'Não há o que reservar.');
        if (p.agente || p.agente_reservado) return p;
        const usados = nomesEmUso(pessoas, id);
        const base = slugDoNome(p.nome);
        for (let n = 1; n <= 50; n++) {
          const cand = n === 1 ? base : `${base.slice(0, 27)}-${n}`;
          if (cand === 'admin' || usados.has(cand) || registro.obter(cand)) continue;
          return salva({ agente_reservado: cand });
        }
        throw erroStatus(409, `Não achei um nome curto livre a partir de "${base}" (tentei até 50). Escolha um agente que já existe, em Editar.`);
      });
    },

    /** Liga o agente que acabou de nascer da reserva (ou um agente livre) à pessoa, guardando a instância dele. */
    vincularAgente(id, slug) {
      return this.operar(id, (p, salva, pessoas) => {
        if (p.desligado_em) throw jaDesligada(p, 'Não há o que vincular.');
        const v = validaAgente(slug);
        if (!v.agente) throw erroStatus(400, 'Diga qual agente ligar, no campo "agente".');
        if (p.agente && p.agente !== v.agente) throw erroStatus(409, `${p.nome} já tem o agente ${p.agente}. Para trocar, use Editar na tela Equipe.`);
        const dono = pessoas.find((x) => x.id !== id && (x.agente === v.agente || x.agente_reservado === v.agente));
        if (dono) throw erroStatus(409, `O agente ${v.agente} já é de ${dono.nome}. Cada pessoa tem o seu agente: escolha outro, ou deixe o Admin criar um novo.`);
        if (!p.agente && p.agente_reservado && p.agente_reservado !== v.agente) throw erroStatus(409, `O nome curto reservado para ${p.nome} é ${p.agente_reservado}, não ${v.agente}.`);
        return salva({ agente: v.agente, agente_instancia: v.agente_instancia, agente_reservado: null });
      });
    },

    /**
     * Data o desligamento. `antes(pessoa)` roda dentro da operação, antes de gravar (o Web revoga o login ali): se lançar
     * erro, nada é desligado. Devolve { pessoa, antes, resultado } (antes: a pessoa como estava; resultado: o que `antes` devolveu).
     */
    desligar(id, antes) {
      return this.operar(id, async (p, salva) => {
        if (p.desligado_em) throw jaDesligada(p, 'Nada a fazer.');
        const resultado = antes ? await antes(p) : null;
        const t = relogio();
        return { pessoa: salva({ desligado_em: t }), antes: p, resultado };
      });
    },
  };
}

module.exports = { criarEquipe, normalizaNome, normalizaFuncoes, normalizaIntegracoes, slugDoNome, RX_SLUG, RX_INTEGRACAO, MOTORES, MAX_PESSOAS };

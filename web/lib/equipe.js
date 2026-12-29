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
const { lerSeguro } = require('./diagnostico/arquivos');

const RX_SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const RX_INTEGRACAO = /^[a-z0-9][a-z0-9-]{0,31}$/;
const RX_FUNCAO = /^[a-z0-9][a-z0-9-]{0,31}$/;
const RX_ID_PESSOA = /^[A-Za-z0-9_-]{8,64}$/;
const MOTORES = ['claude', 'codex'];
const MAX_PESSOAS = 200;
const MAX_BYTES_ARQUIVO = 4 * 1024 * 1024;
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
  // A raiz configurada pelo administrador (que pode ser um link) é resolvida uma vez; leitura e gravação partem dela.
  let raizReal = null;
  const raiz = () => {
    if (!raizReal) { try { raizReal = fs.realpathSync(config.dataDir); } catch (_) { return config.dataDir; /* ainda não existe */ } }
    return raizReal;
  };
  const caminhoDe = (nome) => path.join(raiz(), 'equipe', nome);
  let fila = Promise.resolve();

  function lerJson(caminho) {
    let bruto;
    try { bruto = fs.readFileSync(caminho, 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') return { ausente: true };
      return { erro: `${e.code || e.message}` };
    }
    return interpreta(bruto);
  }

  function interpreta(bruto) {
    // A mensagem do JSON.parse cita um trecho do arquivo, que pode ter nome e e-mail: sai só a posição.
    try { return { json: JSON.parse(bruto) }; } catch (e) {
      const posicao = /position (\d+)/.exec(e.message);
      return { erro: `JSON quebrado${posicao ? ` (posição ${posicao[1]})` : ''}` };
    }
  }

  /** Como lerJson, para os arquivos de dentro de equipe/: sem seguir link, só arquivo comum e com teto de tamanho. */
  function lerDados(nome) {
    for (const p of [path.dirname(caminhoDe(nome)), caminhoDe(nome)]) {
      try { if (fs.lstatSync(p).isSymbolicLink()) return { erro: `${p} é um link simbólico, e a Equipe não segue links` }; } catch (e) {
        if (e.code === 'ENOENT') return { ausente: true };
        return { erro: `${e.code || e.message}` };
      }
    }
    const r = lerSeguro(raiz(), path.join('equipe', nome), { max: MAX_BYTES_ARQUIVO });
    if (r.estado === 'ausente') return { ausente: true };
    if (r.estado !== 'ok') return { erro: r.motivo };
    if (r.tamanho > MAX_BYTES_ARQUIVO) return { erro: `o arquivo tem ${r.tamanho} bytes e o limite é ${MAX_BYTES_ARQUIVO}` };
    return interpreta(r.texto);
  }

  /** O que está errado num registro de pessoa, ou null. Registro estragado bloqueia tudo: nada some em silêncio. */
  function problemaDoRegistro(p, i) {
    const idValido = !!p && typeof p.id === 'string' && RX_ID_PESSOA.test(p.id);
    const quem = `O registro ${i + 1} da lista de pessoas${idValido ? ` (id ${p.id})` : ''}`;
    if (!p || typeof p !== 'object' || Array.isArray(p)) return `${quem} não é um objeto`;
    if (typeof p.id !== 'string' || !RX_ID_PESSOA.test(p.id)) return `${quem} não tem um "id" válido`;
    if (typeof p.email !== 'string' || !p.email) return `${quem} não tem "email"`;
    if (typeof p.nome !== 'string' || !p.nome) return `${quem} não tem "nome"`;
    if (typeof p.funcao !== 'string' || !RX_FUNCAO.test(p.funcao)) return `${quem} tem a "funcao" inválida`;
    if (!MOTORES.includes(p.motor)) return `${quem} tem o "motor" inválido`;
    for (const campo of ['agente']) {
      if (p[campo] != null && (typeof p[campo] !== 'string' || !RX_SLUG.test(p[campo]))) return `${quem} tem "${campo}" inválido`;
    }
    if (p.integracoes_extra != null && (!Array.isArray(p.integracoes_extra) || p.integracoes_extra.some((x) => typeof x !== 'string' || !RX_INTEGRACAO.test(x)))) return `${quem} tem "integracoes_extra" inválido`;
    return null;
  }

  function carregaPessoas() {
    const r = lerDados('equipe.json');
    const arquivo = caminhoDe('equipe.json');
    if (r.ausente) return { pessoas: [] };
    let motivo = r.erro || ((!r.json || !Array.isArray(r.json.pessoas)) ? 'o conteúdo não tem a lista "pessoas"' : null);
    if (!motivo) {
      for (let i = 0; i < r.json.pessoas.length && !motivo; i++) motivo = problemaDoRegistro(r.json.pessoas[i], i);
      if (!motivo) {
        const vistos = new Map();
        for (let i = 0; i < r.json.pessoas.length && !motivo; i++) {
          const id = r.json.pessoas[i].id;
          if (vistos.has(id)) motivo = `os registros ${vistos.get(id) + 1} e ${i + 1} da lista de pessoas têm o mesmo "id" (${id})`;
          else vistos.set(id, i);
        }
      }
    }
    if (motivo) {
      log('erro', `O arquivo ${arquivo} está ilegível ou com um registro inválido (${motivo}). Não apaguei nem vou regravar o arquivo. Corrija o registro (ou renomeie o arquivo para recomeçar) e tente de novo.`);
      return { ilegivel: motivo };
    }
    return { pessoas: r.json.pessoas };
  }

  function exigePessoas() {
    const c = carregaPessoas();
    if (c.ilegivel) throw erroStatus(500, `O arquivo da Equipe (${caminhoDe('equipe.json')}) está ilegível ou com um registro inválido (${c.ilegivel}), então não mostro nem gravo nada para não perder o que está nele. Corrija esse registro no JSON ou renomeie o arquivo para recomeçar.`);
    return c.pessoas;
  }

  function grava(pessoas) {
    const arquivo = caminhoDe('equipe.json');
    try {
      gravaArquivoSeguro(arquivo, `${JSON.stringify({ versao: 1, pessoas }, null, 2)}\n`, { raiz: raiz(), modo: 0o600, pasta: PASTA });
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

  /** Identifica o conteúdo do catálogo: quem grava precisa mandar a revisão que leu. */
  const revisaoDe = (lista) => crypto.createHash('sha256').update(JSON.stringify(lista)).digest('hex');
  const comRevisao = (r) => Object.assign(r, { revisao: revisaoDe(r.funcoes) });

  /** { origem: 'instalacao' | 'fabrica', funcoes, revisao, aviso? }. A cópia da instalação vence; se estiver ilegível, vale a de fábrica e avisa. */
  function funcoes() {
    const arquivoFuncoes = caminhoDe('funcoes.json');
    const r = lerDados('funcoes.json');
    if (r.ausente) return comRevisao({ origem: 'fabrica', funcoes: funcoesDeFabrica() });
    try {
      if (r.erro) throw new Error(r.erro);
      return comRevisao({ origem: 'instalacao', funcoes: normalizaFuncoes(r.json && r.json.funcoes) });
    } catch (e) {
      log('erro', `O arquivo ${arquivoFuncoes} não vale (${e.message}). Usei as funções de fábrica e não mexi no arquivo.`);
      return comRevisao({ origem: 'fabrica', funcoes: funcoesDeFabrica(), aviso: `As funções da sua instalação (${arquivoFuncoes}) estão ilegíveis (${e.message}), então valem as de fábrica. Corrija o arquivo ou renomeie-o; nada foi apagado.` });
    }
  }

  function definirFuncoes(bruto, revisao) {
    return transacao(async () => {
      const lista = normalizaFuncoes(bruto);
      if (typeof revisao !== 'string' || !revisao) throw erroStatus(400, 'Falta o campo "revisao": mande o valor que veio em GET /api/v1/equipe/funcoes junto da lista que você editou.');
      const arquivoFuncoes = caminhoDe('funcoes.json');
      const r = lerDados('funcoes.json');
      if (r.erro) throw erroStatus(500, `O arquivo ${arquivoFuncoes} está ilegível (${r.erro}), então não o sobrescrevo. Corrija o JSON ou renomeie o arquivo e tente de novo.`);
      if (!r.ausente) {
        try { normalizaFuncoes(r.json && r.json.funcoes); } catch (e) {
          throw erroStatus(500, `O arquivo ${arquivoFuncoes} tem um registro que não vale (${e.message}), então não o sobrescrevo para não perder o que está nele. Corrija esse registro no JSON ou renomeie o arquivo e tente de novo.`);
        }
      }
      const atual = funcoes();
      if (atual.revisao !== revisao) throw Object.assign(erroStatus(409, 'As funções mudaram desde que você as carregou, então nada foi gravado para não desfazer a outra alteração. Recarregue as funções, refaça a sua mudança e salve de novo.'), { codigo: 'catalogo_mudou' });
      // Conferido aqui, na fila: a tela pode estar com uma lista velha e alguém acabou de ser cadastrado na função.
      const novas = new Set(lista.map((f) => f.id));
      const ativas = exigePessoas().filter((p) => !p.desligado_em);
      for (const f of atual.funcoes) {
        const n = novas.has(f.id) ? 0 : ativas.filter((p) => p.funcao === f.id).length;
        if (n) throw erroStatus(409, `A função "${f.nome}" está em uso por ${n === 1 ? '1 pessoa' : `${n} pessoas`} na Equipe. Mude a função de quem a usa antes de removê-la.`);
      }
      try {
        gravaArquivoSeguro(arquivoFuncoes, `${JSON.stringify({ versao: 1, funcoes: lista }, null, 2)}\n`, { raiz: raiz(), modo: 0o600, pasta: PASTA });
      } catch (e) {
        log('erro', `Não consegui gravar ${arquivoFuncoes} (${e.code || e.message}).`);
        throw erroStatus(500, `Não consegui gravar as funções (${e.message}). Confira o espaço em disco e a permissão da pasta de dados do Web.`);
      }
      return comRevisao({ origem: 'instalacao', funcoes: lista });
    });
  }

  // ── pessoas ──────────────────────────────────────────────────────────────────
  /** Valida o agente e devolve { agente, agente_instancia }: o vínculo guarda a instância, para o agente recriado com o mesmo nome não passar por ele. */
  function validaAgente(slug, instanciaVista) {
    if (slug == null || slug === '') return { agente: null, agente_instancia: null };
    if (typeof slug !== 'string' || !RX_SLUG.test(slug)) throw erroStatus(400, `O agente "${String(slug).slice(0, 40)}" não tem o formato de um nome curto (letras minúsculas, números e hífen).`);
    const ag = registro.obter(slug);
    if (!ag) throw erroStatus(404, `Não existe agente com o id "${slug}". Veja GET /api/v1/agents, ou deixe o agente em branco para criar um depois.`);
    if (ag.tipo === 'admin') throw erroStatus(400, 'O Admin não pode ser o agente de uma pessoa: ele mexe no servidor inteiro. Escolha um agente de trabalho.');
    const instancia = instanciaDe(ag);
    if (!instancia) throw erroStatus(500, `Não consegui identificar esta instância do agente ${slug} (casa ausente ou ilegível), e o vínculo precisa dela para não valer num agente recriado com o mesmo nome. Rode "dgclaw agente reparar ${slug}" e tente de novo.`);
    // Quem escolheu numa lista manda a instância que viu: o agente recriado nesse meio tempo não é ligado sem ele saber.
    if (instanciaVista != null && instanciaVista !== instancia) throw erroStatus(409, `O agente ${slug} mudou desde que a lista foi carregada, e nada foi gravado. Feche o formulário, abra de novo, confira o agente e repita.`);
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

  /** Um agente é de uma pessoa só: recusa o que já pertence a outra pessoa ativa (conferido dentro da fila de gravações). */
  function exigeAgenteLivre(pessoas, slug, idDaPessoa) {
    if (!slug) return;
    const dono = pessoas.find((x) => x.id !== idDaPessoa && !x.desligado_em && x.agente === slug);
    if (dono) throw erroStatus(409, `O agente ${slug} já é de ${dono.nome}. Cada pessoa tem o seu agente: escolha outro, ou peça ao Admin para criar um novo.`);
  }

  /** Id novo que nunca começa com hífen (o comando dgclaw e os atalhos de shell o confundiriam com uma opção). */
  function novoId() {
    for (;;) { const id = crypto.randomBytes(9).toString('base64url'); if (!id.startsWith('-')) return id; }
  }

  return {
    MOTORES,
    funcoes, definirFuncoes,

    /** Todas as pessoas (desligadas incluídas), da mais antiga para a mais nova. Lança 500 se o arquivo estiver ilegível. */
    lista() { return exigePessoas().slice().sort((a, b) => a.criado_em - b.criado_em); },
    obter(id) { return exigePessoas().find((p) => p.id === id) || null; },
    /** O agente atual com o nome curto `slug` ainda é o mesmo que foi ligado à pessoa? */
    vinculoConfere(p) {
      const ag = p.agente ? registro.obter(p.agente) : null;
      return !!(ag && p.agente_instancia && instanciaDe(ag) === p.agente_instancia);
    },

    criar(corpo) {
      return transacao(async () => {
        const b = corpo && typeof corpo === 'object' ? corpo : {};
        const pessoas = exigePessoas();
        const nome = normalizaNome(b.nome);
        const email = normalizaEmail(b.email);
        const funcao = validaFuncao(b.funcao);
        const motor = validaMotor(b.motor);
        const vinculo = validaAgente(b.agente, b.instancia);
        const extras = normalizaIntegracoes(b.integracoes_extra, 'integracoes_extra');
        if (pessoas.filter((p) => !p.desligado_em).length >= MAX_PESSOAS) throw erroStatus(400, `A Equipe já tem ${MAX_PESSOAS} pessoas ativas, que é o limite. Desligue quem saiu da empresa.`);
        if (pessoas.some((p) => !p.desligado_em && emailIgual(p, email))) throw erroStatus(409, `Já existe uma pessoa ativa na Equipe com o e-mail ${email}.`);
        exigeAgenteLivre(pessoas, vinculo.agente, null);
        const t = relogio();
        const pessoa = { id: novoId(), nome, email, funcao, ...vinculo, motor, integracoes_extra: extras, criado_em: t, atualizado_em: t, desligado_em: null };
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
        // Só trocar o agente liga a pessoa a outro. Mandar o mesmo agente não muda nada, nem a instância: religar a um
        // agente recriado é uma ação própria (religarAgente).
        if ('agente' in b && (b.agente || null) !== (p.agente || null)) {
          Object.assign(novo, validaAgente(b.agente, b.instancia));
          exigeAgenteLivre(pessoas, novo.agente, id);
        }
        if ('integracoes_extra' in b) novo.integracoes_extra = normalizaIntegracoes(b.integracoes_extra, 'integracoes_extra');
        novo.atualizado_em = relogio();
        grava(pessoas.map((x) => (x.id === id ? novo : x)));
        return novo;
      });
    },

    /** "Ligar ao agente atual": a decisão explícita do dono de religar a pessoa ao agente que hoje tem aquele nome curto. */
    religarAgente(id, corpo) {
      return transacao(async () => {
        const pessoas = exigePessoas();
        const p = pessoas.find((x) => x.id === id);
        if (!p) throw naoExiste(id);
        if (p.desligado_em) throw jaDesligada(p, 'Não há o que religar.');
        if (!p.agente) throw erroStatus(409, `${p.nome} não tem agente ligado. Escolha um em Editar.`);
        const b = corpo && typeof corpo === 'object' ? corpo : {};
        if (typeof b.agente !== 'string' || typeof b.instancia !== 'string') throw erroStatus(400, 'Mande o que foi conferido: "agente" e "instancia", com os valores de "agente" e "instancia_atual" da pessoa em GET /api/v1/equipe.');
        const v = validaAgente(p.agente);
        if (v.agente !== b.agente || v.agente_instancia !== b.instancia) throw erroStatus(409, 'O agente desta pessoa mudou desde que a lista foi carregada. Carregue a Equipe de novo, confira o agente e repita.');
        exigeAgenteLivre(pessoas, v.agente, id);
        const novo = Object.assign({}, p, v, { atualizado_em: relogio() });
        grava(pessoas.map((x) => (x.id === id ? novo : x)));
        return novo;
      });
    },

    /** Data o desligamento. Não mexe em login, agente nem conta de IA: a orientação fica com quem chama. Devolve { pessoa, antes }. */
    desligar(id) {
      return transacao(async () => {
        const pessoas = exigePessoas();
        const p = pessoas.find((x) => x.id === id);
        if (!p) throw naoExiste(id);
        if (p.desligado_em) throw jaDesligada(p, 'Nada a fazer.');
        const t = relogio();
        const novo = Object.assign({}, p, { desligado_em: t, atualizado_em: t });
        grava(pessoas.map((x) => (x.id === id ? novo : x)));
        return { pessoa: novo, antes: p };
      });
    },
  };
}

module.exports = { criarEquipe, normalizaNome, normalizaFuncoes, normalizaIntegracoes, slugDoNome, RX_SLUG, RX_INTEGRACAO, MOTORES, MAX_PESSOAS };

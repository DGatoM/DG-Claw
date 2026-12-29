// "Sessão leve": o que se tira do contexto do Claude por agente, pelo descritor (runner.json).
// As três chaves são opcionais; chave ausente deixa o settings exatamente como era.
//   conectoresClaudeAi   conectores do claude.ai que continuam (nomes sem o prefixo "claude.ai ")
//   pluginsSincronizados plugins "sincronizados do claude.ai" que continuam
//   ferramentasDesligadas ferramentas nativas tiradas do contexto (nome puro, ex.: "Artifact")
// Só o motor Claude usa isto: o Codex não tem conectores do claude.ai nem plugins sincronizados.
import fs from "node:fs";
import path from "node:path";
import { log } from "../logger.js";
import { arquivoClaudeJson, configDirDoClaude } from "../provedores/claude.js";
import { raizDoPlugin } from "../provedores/codex-hooks.js";

const PREFIXO = "claude.ai ";
const LIMITE_JSON = 2 * 1024 * 1024;
const MAX_ENTRADAS_POR_PASTA = 200;
const MAX_BYTES_MANIFESTOS = 8 * 1024 * 1024;
const MAX_CANDIDATOS = 400; // plugins examinados por sessão, somando todas as pastas
export const ARQUIVO_RESUMO = "resumo-compactacao.txt";

export interface ConfigLeve {
  conectoresClaudeAi?: unknown;
  pluginsSincronizados?: unknown;
  ferramentasDesligadas?: unknown;
  envExtra?: Record<string, unknown>;
}

export interface AjustesLeves {
  deniedMcpServers?: Array<{ serverName: string }>;
  disableClaudeAiConnectors?: true;
  enabledPlugins?: Record<string, false>;
  syncClaudeAiPlugins?: false;
  enableArtifact?: false;
  deny: string[];
}

/** Lista de textos do descritor; se vier outra coisa, avisa com o que fazer e devolve null (ignora a chave). */
function listaDe(valor: unknown, chave: string, area: string): string[] | null {
  if (valor === undefined) return null;
  if (!Array.isArray(valor) || valor.some((x) => typeof x !== "string")) {
    const indice = Array.isArray(valor) ? valor.findIndex((x) => typeof x !== "string") : -1;
    log.aviso(
      area,
      `${chave} precisa ser uma lista de textos (${indice >= 0 ? `o item de índice ${indice} não é texto` : "veio outro tipo"}; o valor não vai para o log); ignorei a chave e nada foi tirado do contexto. ` +
        `Corrigir no runner.json do agente`,
    );
    return null;
  }
  return (valor as string[]).map((x) => x.trim()).filter(Boolean);
}

type LeituraJson =
  | { valor: unknown }
  | { causa: "não consegui abrir" | "não é arquivo comum" | "maior que 2 MiB" | "JSON inválido" | "limite de leitura esgotado"; ausente?: boolean };

/** Quanto ainda se pode ler no total, em bytes; cada leitura bem-sucedida de arquivo desconta o tamanho dele. */
interface Orcamento {
  restante: number;
}

/**
 * Lê um JSON da casa do agente (que não é confiável) sem bloquear numa FIFO, sem seguir link e sem estourar a memória.
 * Devolve só uma causa fixa: o texto do erro do JSON.parse traz pedaço do conteúdo e não pode ir para o log.
 */
function lerJsonSeguro(arquivo: string, orcamento?: Orcamento): LeituraJson {
  if (orcamento && orcamento.restante <= 0) return { causa: "limite de leitura esgotado" };
  let fd: number;
  try {
    fd = fs.openSync(arquivo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW);
  } catch (err) {
    return { causa: "não consegui abrir", ausente: (err as NodeJS.ErrnoException).code === "ENOENT" };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { causa: "não é arquivo comum" };
    if (st.size > LIMITE_JSON) return { causa: "maior que 2 MiB" };
    if (orcamento) {
      // Confere o saldo ANTES de ler: o arquivo que não cabe no que resta não é lido.
      if (st.size > orcamento.restante) return { causa: "limite de leitura esgotado" };
      orcamento.restante -= st.size;
    }
    const buf = Buffer.alloc(Math.min(st.size, LIMITE_JSON) + 1);
    let lido = 0;
    while (lido < buf.length) {
      const n = fs.readSync(fd, buf, lido, buf.length - lido, null);
      if (n === 0) break;
      lido += n;
    }
    if (lido > LIMITE_JSON) return { causa: "maior que 2 MiB" };
    try {
      return { valor: JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf.subarray(0, lido))) as unknown };
    } catch {
      return { causa: "JSON inválido" };
    }
  } catch {
    return { causa: "não consegui abrir" };
  } finally {
    fs.closeSync(fd);
  }
}

/** O ambiente que decide onde o motor guarda o `.claude.json`: o do processo, com o `envExtra` do agente por cima. */
function ambienteDoClaudeJson(envExtra?: Record<string, unknown>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const origem of [process.env, envExtra ?? {}]) {
    for (const k of ["HOME", "CLAUDE_CONFIG_DIR"]) {
      const v = (origem as Record<string, unknown>)[k];
      if (typeof v === "string") env[k] = v;
    }
  }
  return env;
}

/**
 * Histórico de conectores do claude.ai. `lista` é null quando não há histórico (arquivo ausente ou sem a chave: segue como
 * se nada fosse conhecido); `falhou` é true quando o arquivo existe mas não deu para ler, e aí quem chama desliga todos.
 */
function conectoresConhecidos(
  envExtra: Record<string, unknown> | undefined,
  area: string,
): { lista: string[] | null; falhou: boolean } {
  const arquivo = arquivoClaudeJson(ambienteDoClaudeJson(envExtra));
  const leitura = lerJsonSeguro(arquivo);
  if (!("valor" in leitura)) {
    if (leitura.ausente) {
      log.aviso(
        area,
        `${JSON.stringify(arquivo)} não existe, então não há histórico de conectores; não bloqueei nenhum conector do claude.ai. ` +
          `Ele nasce quando o agente conecta o primeiro conector; conferir se o agente já usou algum e reiniciar depois`,
      );
      return { lista: null, falhou: false };
    }
    return falhaDeLeitura(area, arquivo, leitura.causa);
  }
  const v = leitura.valor;
  if (v === null || typeof v !== "object" || Array.isArray(v)) return falhaDeLeitura(area, arquivo, "o conteúdo não é um objeto JSON");
  const lista = (v as { claudeAiMcpEverConnected?: unknown }).claudeAiMcpEverConnected;
  if (lista === undefined) {
    log.aviso(
      area,
      `${JSON.stringify(arquivo)} não tem a lista claudeAiMcpEverConnected; não bloqueei nenhum conector do claude.ai. ` +
        `Ela nasce quando o agente conecta o primeiro conector; conferir se o agente já usou algum e reiniciar depois`,
    );
    return { lista: null, falhou: false };
  }
  if (!Array.isArray(lista)) return falhaDeLeitura(area, arquivo, "claudeAiMcpEverConnected não é uma lista");
  const ruim = lista.findIndex((x) => typeof x !== "string");
  if (ruim >= 0) return falhaDeLeitura(area, arquivo, `claudeAiMcpEverConnected tem um item que não é texto, o primeiro no índice ${ruim}; o valor não vai para o log`);
  return { lista: lista as string[], falhou: false };
}

/** Falha real de leitura: sem saber quais conectores existem, a sessão sobe sem nenhum (nem os permitidos). */
function falhaDeLeitura(area: string, arquivo: string, causa: string): { lista: null; falhou: true } {
  log.aviso(
    area,
    `não consegui ler ${JSON.stringify(arquivo)} (${causa}); sem saber quais conectores do claude.ai existem, desliguei todos nesta sessão, ` +
      `até os permitidos na lista (como o Gmail), para não deixar passar um que devia sair. ` +
      `Eles só voltam quando o arquivo estiver legível (existir, ser comum, com JSON válido) e o agente for reiniciado`,
  );
  return { lista: null, falhou: true };
}

function causaDoErro(err: unknown): string {
  const code = (err as NodeJS.ErrnoException).code;
  return code === "ENOENT" ? "não existe" : code === "EACCES" ? "sem permissão" : code === "ENOTDIR" ? "não é uma pasta" : "erro de leitura";
}

/** Lista uma pasta em fluxo, parando em MAX_ENTRADAS_POR_PASTA. Erro: null, já registrado com causa fixa (ENOENT em silêncio se `calar`). */
function listarComTeto(
  pasta: string,
  area: string,
  calar = false,
  falhas?: { n: number },
): { entradas: fs.Dirent[]; estourou: boolean } | null {
  let dir: fs.Dir;
  try {
    dir = fs.opendirSync(pasta);
  } catch (err) {
    if (falhas) falhas.n++;
    else if (!(calar && (err as NodeJS.ErrnoException).code === "ENOENT")) {
      log.aviso(area, `não consegui listar ${JSON.stringify(pasta)} (${causaDoErro(err)}); os plugins dessa pasta ficam como estão`);
    }
    return null;
  }
  const entradas: fs.Dirent[] = [];
  let estourou = false;
  try {
    for (;;) {
      const e = dir.readSync();
      if (!e) break;
      if (entradas.length >= MAX_ENTRADAS_POR_PASTA) {
        estourou = true;
        break;
      }
      entradas.push(e);
    }
  } catch (err) {
    if (falhas) falhas.n++;
    else log.aviso(area, `não consegui listar ${JSON.stringify(pasta)} (${causaDoErro(err)}); os plugins dessa pasta ficam como estão`);
    return null;
  } finally {
    dir.closeSync();
  }
  return { entradas, estourou };
}

/**
 * Nomes (sem o sufixo `~...`) dos plugins sincronizados que existem em <config>/plugins/synced/<bucket>/<pasta>.
 * A pasta não é confiável: no máximo 200 entradas por pasta e 8 MiB somados de manifestos; passou disso, para e registra.
 */
export function pluginsSincronizadosExistentes(configDir: string, area: string): string[] {
  const raiz = path.join(configDir, "plugins", "synced");
  const nomes = new Set<string>();
  const orcamento: Orcamento = { restante: MAX_BYTES_MANIFESTOS };
  const buckets = listarComTeto(raiz, area, true);
  if (!buckets) return []; // sem a pasta não há o que desligar
  let parou = buckets.estourou;
  let candidatos = 0;
  const falhas = { n: 0 }; // pastas e manifestos que não deu para ler: um aviso só, no fim
  for (const b of buckets.entradas) {
    if (!b.isDirectory()) continue;
    const pastas = listarComTeto(path.join(raiz, b.name), area, false, falhas);
    if (!pastas) continue;
    if (pastas.estourou) parou = true;
    for (const p of pastas.entradas) {
      if (!p.isDirectory()) continue;
      if (candidatos >= MAX_CANDIDATOS) {
        parou = true;
        break;
      }
      candidatos++;
      const manifesto = path.join(raiz, b.name, p.name, ".claude-plugin", "plugin.json");
      let nome = p.name.replace(/~.*$/, "");
      const leitura = lerJsonSeguro(manifesto, orcamento);
      if ("valor" in leitura) {
        const n = (leitura.valor as { name?: unknown } | null)?.name;
        if (typeof n === "string" && n.trim()) nome = n.trim();
      } else if (leitura.causa === "limite de leitura esgotado") {
        parou = true;
      } else if (!leitura.ausente) {
        falhas.n++;
      }
      if (nome) nomes.add(nome);
    }
  }
  if (parou || falhas.n) {
    log.aviso(
      area,
      `plugins sincronizados em ${JSON.stringify(raiz)}: ` +
        (parou
          ? `passou do limite de ${MAX_ENTRADAS_POR_PASTA} entradas por pasta, de ${MAX_CANDIDATOS} plugins ou de ${MAX_BYTES_MANIFESTOS / 1048576} MiB de manifestos, parei a leitura e os plugins que não li ficam como estão; `
          : "") +
        (falhas.n ? `${falhas.n} pasta(s) ou plugin.json não deu(ram) para ler e usei o nome da pasta ou deixei como está; ` : "") +
        `conferir a pasta e reiniciar o agente`,
    );
  }
  return [...nomes];
}

/** Calcula o que entra no settings. Nada é gravado em disco aqui. */
export function ajustesDeSessaoLeve(cfg: ConfigLeve, area: string): AjustesLeves {
  const r: AjustesLeves = { deny: [] };

  const conectores = listaDe(cfg.conectoresClaudeAi, "conectoresClaudeAi", area);
  if (conectores && !conectores.includes("*")) {
    // Lista vazia desliga todos os conectores do claude.ai, com ou sem histórico.
    if (conectores.length === 0) r.disableClaudeAiConnectors = true;
    // Lista parcial depende do histórico: um conector conectado depois só sai quando aparecer em claudeAiMcpEverConnected.
    const { lista: conhecidos, falhou } = conectoresConhecidos(cfg.envExtra, area);
    if (falhou) r.disableClaudeAiConnectors = true;
    if (conhecidos) {
      const fica = new Set(conectores);
      const negados = conhecidos
        .filter((c) => c.startsWith(PREFIXO) && !fica.has(c.slice(PREFIXO.length)))
        .map((serverName) => ({ serverName }));
      if (negados.length) r.deniedMcpServers = negados;
    }
  }

  const plugins = listaDe(cfg.pluginsSincronizados, "pluginsSincronizados", area);
  if (plugins && plugins.length === 0) {
    // Lista vazia: syncClaudeAiPlugins false barra os plugins que ainda vão chegar (primeiro login, pasta vazia);
    // a varredura com teto, logo abaixo, desliga os que já estão sincronizados no disco.
    r.syncClaudeAiPlugins = false;
  }
  if (plugins && !plugins.includes("*")) {
    const fica = new Set(plugins);
    const off: Record<string, false> = {};
    for (const nome of pluginsSincronizadosExistentes(configDirDoClaude({ env: ambienteDoClaudeJson(cfg.envExtra) }), area)) {
      if (!fica.has(nome)) off[`${nome}@synced`] = false;
    }
    if (Object.keys(off).length) r.enabledPlugins = off;
  }

  const ferramentas = listaDe(cfg.ferramentasDesligadas, "ferramentasDesligadas", area);
  if (ferramentas) {
    for (const [i, f] of ferramentas.entries()) {
      if (!/^[A-Za-z]+$/.test(f)) {
        log.aviso(
          area,
          `ferramentasDesligadas: o item de índice ${i} (o valor não vai para o log) não é um nome puro de ferramenta (só letras, ex.: "Artifact"); ignorei esse item. ` +
            `Regras com parênteses ou prefixo mcp__ vão em denyTools`,
        );
        continue;
      }
      if (!r.deny.includes(f)) r.deny.push(f);
    }
    if (r.deny.includes("Artifact")) r.enableArtifact = false;
  }
  return r;
}

/** Caminho do templates/resumo-compactacao.txt que vem com a aplicação, ou null (com aviso) se ele não está lá. */
export function caminhoDoResumoDeCompactacao(area: string): string | null {
  // Os testes do runner compilam numa pasta fora do repositório e dizem onde ele está em DGCLAW_REPO_RAIZ.
  const raiz = raizDoPlugin() ?? process.env.DGCLAW_REPO_RAIZ ?? null;
  const arquivo = raiz ? path.join(raiz, "templates", ARQUIVO_RESUMO) : null;
  try {
    if (!arquivo) throw new Error("não achei a raiz do plugin (a pasta com hooks/dispatch.ts) acima do runner");
    if (!fs.statSync(arquivo).isFile()) throw new Error("não é um arquivo comum");
    return arquivo;
  } catch (err) {
    log.aviso(
      area,
      `não achei templates/${ARQUIVO_RESUMO}: ${err instanceof Error ? err.message : err}; ` +
        `a compactação segue com o resumo padrão do Claude. Atualizar a instalação (dgclaw atualizar) para trazer o arquivo`,
    );
    return null;
  }
}

// "Sessão leve": o que se tira do contexto do Claude por agente, pelo descritor (runner.json).
// As três chaves são opcionais; chave ausente deixa o settings exatamente como era.
//   conectoresClaudeAi   conectores do claude.ai que continuam (nomes sem o prefixo "claude.ai ")
//   pluginsSincronizados plugins "sincronizados do claude.ai" que continuam
//   ferramentasDesligadas ferramentas nativas tiradas do contexto (nome puro, ex.: "Artifact")
// Só o motor Claude usa isto: o Codex não tem conectores do claude.ai nem plugins sincronizados.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { log } from "../logger.js";
import { raizDoPlugin } from "../provedores/codex-hooks.js";

const PREFIXO = "claude.ai ";
export const ARQUIVO_RESUMO = "resumo-compactacao.txt";

export interface ConfigLeve {
  conectoresClaudeAi?: unknown;
  pluginsSincronizados?: unknown;
  ferramentasDesligadas?: unknown;
}

export interface AjustesLeves {
  deniedMcpServers?: Array<{ serverName: string }>;
  disableClaudeAiConnectors?: true;
  enabledPlugins?: Record<string, false>;
  enableArtifact?: false;
  deny: string[];
}

/** Lista de textos do descritor; se vier outra coisa, avisa com o que fazer e devolve null (ignora a chave). */
function listaDe(valor: unknown, chave: string, area: string): string[] | null {
  if (valor === undefined) return null;
  if (!Array.isArray(valor) || valor.some((x) => typeof x !== "string")) {
    log.aviso(
      area,
      `${chave} precisa ser uma lista de textos (veio ${JSON.stringify(valor)}); ignorei a chave e nada foi tirado do contexto. ` +
        `Corrigir no runner.json do agente`,
    );
    return null;
  }
  return (valor as string[]).map((x) => x.trim()).filter(Boolean);
}

export function pastaDeConfiguracaoDoClaude(envExtra?: Record<string, string>): string {
  return (
    envExtra?.CLAUDE_CONFIG_DIR?.trim() || process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), ".claude")
  );
}

function conectoresConhecidos(configDir: string, area: string): string[] | null {
  const arquivo = path.join(configDir, ".claude.json");
  try {
    const j = JSON.parse(fs.readFileSync(arquivo, "utf8")) as { claudeAiMcpEverConnected?: unknown };
    const lista = j.claudeAiMcpEverConnected;
    if (!Array.isArray(lista)) {
      log.aviso(
        area,
        `${arquivo} não tem a lista claudeAiMcpEverConnected; não bloqueei nenhum conector do claude.ai. ` +
          `Ela nasce quando o agente conecta o primeiro conector; conferir se o agente já usou algum e reiniciar depois`,
      );
      return null;
    }
    return lista.filter((x): x is string => typeof x === "string");
  } catch (err) {
    log.aviso(
      area,
      `não consegui ler ${arquivo}: ${err instanceof Error ? err.message : err}; não bloqueei nenhum conector do claude.ai. ` +
        `Conferir se o arquivo existe e é um JSON válido (CLAUDE_CONFIG_DIR=${configDir}) e reiniciar o agente`,
    );
    return null;
  }
}

/** Nomes (sem o sufixo `~...`) dos plugins sincronizados que existem em <config>/plugins/synced/<bucket>/<pasta>. */
export function pluginsSincronizadosExistentes(configDir: string, area: string): string[] {
  const raiz = path.join(configDir, "plugins", "synced");
  const nomes = new Set<string>();
  let buckets: fs.Dirent[];
  try {
    buckets = fs.readdirSync(raiz, { withFileTypes: true });
  } catch {
    return []; // sem a pasta não há o que desligar
  }
  for (const b of buckets) {
    if (!b.isDirectory()) continue;
    let pastas: fs.Dirent[];
    try {
      pastas = fs.readdirSync(path.join(raiz, b.name), { withFileTypes: true });
    } catch (err) {
      log.aviso(area, `não consegui listar ${path.join(raiz, b.name)}: ${err instanceof Error ? err.message : err}; os plugins dessa pasta ficam como estão`);
      continue;
    }
    for (const p of pastas) {
      if (!p.isDirectory()) continue;
      const manifesto = path.join(raiz, b.name, p.name, ".claude-plugin", "plugin.json");
      let nome = p.name.replace(/~.*$/, "");
      if (fs.existsSync(manifesto)) {
        try {
          const n = (JSON.parse(fs.readFileSync(manifesto, "utf8")) as { name?: unknown }).name;
          if (typeof n === "string" && n.trim()) nome = n.trim();
        } catch (err) {
          log.aviso(area, `plugin.json ilegível em ${manifesto} (${err instanceof Error ? err.message : err}); usei o nome da pasta, ${nome}`);
        }
      }
      if (nome) nomes.add(nome);
    }
  }
  return [...nomes];
}

/** Calcula o que entra no settings. Nada é gravado em disco aqui. */
export function ajustesDeSessaoLeve(cfg: ConfigLeve, configDir: string, area: string): AjustesLeves {
  const r: AjustesLeves = { deny: [] };

  const conectores = listaDe(cfg.conectoresClaudeAi, "conectoresClaudeAi", area);
  if (conectores && !conectores.includes("*")) {
    // Lista vazia desliga todos os conectores do claude.ai, com ou sem histórico.
    if (conectores.length === 0) r.disableClaudeAiConnectors = true;
    // Lista parcial depende do histórico: um conector conectado depois só sai quando aparecer em claudeAiMcpEverConnected.
    const conhecidos = conectoresConhecidos(configDir, area);
    if (conhecidos) {
      const fica = new Set(conectores);
      const negados = conhecidos
        .filter((c) => c.startsWith(PREFIXO) && !fica.has(c.slice(PREFIXO.length)))
        .map((serverName) => ({ serverName }));
      if (negados.length) r.deniedMcpServers = negados;
    }
  }

  const plugins = listaDe(cfg.pluginsSincronizados, "pluginsSincronizados", area);
  if (plugins && !plugins.includes("*")) {
    const fica = new Set(plugins);
    const off: Record<string, false> = {};
    for (const nome of pluginsSincronizadosExistentes(configDir, area)) {
      if (!fica.has(nome)) off[`${nome}@synced`] = false;
    }
    if (Object.keys(off).length) r.enabledPlugins = off;
  }

  const ferramentas = listaDe(cfg.ferramentasDesligadas, "ferramentasDesligadas", area);
  if (ferramentas) {
    for (const f of ferramentas) {
      if (!/^[A-Za-z]+$/.test(f)) {
        log.aviso(
          area,
          `ferramentasDesligadas: "${f}" não é um nome puro de ferramenta (só letras, ex.: "Artifact"); ignorei esse item. ` +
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

/** O texto que pede um resumo objetivo na compactação (templates/resumo-compactacao.txt do plugin). */
export function lerResumoDeCompactacao(area: string): string | null {
  // Os testes do runner compilam numa pasta fora do repositório e dizem onde ele está em DGCLAW_REPO_RAIZ.
  const raiz = raizDoPlugin() ?? process.env.DGCLAW_REPO_RAIZ ?? null;
  const arquivo = raiz ? path.join(raiz, "templates", ARQUIVO_RESUMO) : null;
  try {
    if (!arquivo) throw new Error("não achei a raiz do plugin (a pasta com hooks/dispatch.ts) acima do runner");
    const texto = fs.readFileSync(arquivo, "utf8").trim();
    if (!texto) throw new Error("o arquivo está vazio");
    return texto;
  } catch (err) {
    log.aviso(
      area,
      `não consegui ler templates/${ARQUIVO_RESUMO}: ${err instanceof Error ? err.message : err}; ` +
        `a compactação segue com o resumo padrão do motor. Atualizar a instalação (dgclaw atualizar) para trazer o arquivo`,
    );
    return null;
  }
}

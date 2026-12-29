import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lerTexto, prepararAmbiente } from "./apoio-teste.js";

const amb = prepararAmbiente("sessao-leve");
const { Sessao } = await import("./sessao.js");
const { escreverSettings } = await import("./sessao/configuracao.js");
const { citarParaShell } = await import("./provedores/codex-hooks.js");

const CONHECIDOS = ["claude.ai Gmail", "claude.ai Google Drive", "claude.ai Adobe for creativity", "claude.ai Google Calendar"];
const arquivoClaudeJson = path.join(amb.claudeDir, ".claude.json");

function gravarPlugin(bucket: string, pasta: string, nome?: string): void {
  const dir = path.join(amb.claudeDir, "plugins", "synced", bucket, pasta);
  fs.mkdirSync(path.join(dir, ".claude-plugin"), { recursive: true });
  if (nome) fs.writeFileSync(path.join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: nome }));
}

let n = 0;
/** Escreve o settings de uma sessão com a config dada e devolve o JSON gravado. */
function settingsCom(config: Record<string, unknown>): any {
  const arquivo = escreverSettingsCom(config);
  assert.ok(arquivo, "o settings é escrito");
  return JSON.parse(fs.readFileSync(arquivo!, "utf8"));
}

function escreverSettingsCom(config: Record<string, unknown>): string | null {
  n += 1;
  const id = `leve-${n}`;
  const pasta = path.join(amb.estado, id);
  fs.mkdirSync(pasta, { recursive: true });
  const s = new Sessao(
    { id, slug: id, config: { name: id, cwd: amb.casa, initialPrompt: "", provider: "local-cli", permissionMode: "bypassPermissions", ...config } as never },
    4300,
    { arquivoDeEstado: path.join(pasta, "runner-state.json"), pastaDeEstado: pasta } as never,
  );
  return escreverSettings(s, "ab".repeat(32));
}

fs.writeFileSync(arquivoClaudeJson, JSON.stringify({ claudeAiMcpEverConnected: CONHECIDOS }));
gravarPlugin("bucket-a", "brand-voice", "brand-voice");
gravarPlugin("bucket-a", "design~g2", "design"); // sem plugin.json de nome: vale a pasta sem o sufixo
gravarPlugin("bucket-b", "legal~g2");
fs.mkdirSync(path.join(amb.claudeDir, "plugins", "synced", "bucket-b", "solto", ".claude-plugin"), { recursive: true });
fs.writeFileSync(path.join(amb.claudeDir, "plugins", "synced", "bucket-b", "solto", ".claude-plugin", "plugin.json"), "{quebrado");

test("sem as três chaves o settings não ganha nada de novo", () => {
  const st = settingsCom({});
  for (const k of ["deniedMcpServers", "disableClaudeAiConnectors", "enabledPlugins", "enableArtifact", "permissions"]) {
    assert.equal(st[k], undefined, k);
  }
});

test("conectoresClaudeAi: bloqueia só os conhecidos que não estão na lista", () => {
  const st = settingsCom({ conectoresClaudeAi: ["Gmail", "Google Drive", "Google Calendar", "Nunca Conectado"] });
  assert.deepEqual(st.deniedMcpServers, [{ serverName: "claude.ai Adobe for creativity" }]);
  assert.equal(st.disableClaudeAiConnectors, undefined);
});

test('conectoresClaudeAi ["*"] libera todos', () => {
  const st = settingsCom({ conectoresClaudeAi: ["*"] });
  assert.equal(st.deniedMcpServers, undefined);
  assert.equal(st.disableClaudeAiConnectors, undefined);
});

test("conectoresClaudeAi [] bloqueia todos os conhecidos e liga disableClaudeAiConnectors", () => {
  const st = settingsCom({ conectoresClaudeAi: [] });
  assert.deepEqual(st.deniedMcpServers.map((x: any) => x.serverName), CONHECIDOS);
  assert.equal(st.disableClaudeAiConnectors, true);
});

test("conectoresClaudeAi com valor que não é lista: avisa e não bloqueia nada", () => {
  const st = settingsCom({ conectoresClaudeAi: "Gmail" });
  assert.equal(st.deniedMcpServers, undefined);
  assert.match(lerTexto(amb.logDoRunner), /conectoresClaudeAi precisa ser uma lista de textos/);
});

test("pluginsSincronizados: desliga só os @synced que não estão na lista (nome do plugin.json ou da pasta sem ~)", () => {
  const st = settingsCom({ pluginsSincronizados: ["design"] });
  assert.deepEqual(st.enabledPlugins, { "brand-voice@synced": false, "legal@synced": false, "solto@synced": false });
  assert.match(lerTexto(amb.logDoRunner), /não deu\(ram\) para ler/);
});

test('pluginsSincronizados ["*"] libera todos; lista que cobre todos não grava nada', () => {
  assert.equal(settingsCom({ pluginsSincronizados: ["*"] }).enabledPlugins, undefined);
  assert.equal(settingsCom({ pluginsSincronizados: ["brand-voice", "design", "legal", "solto"] }).enabledPlugins, undefined);
});

test("ferramentasDesligadas: nome puro vai para permissions.deny, junto do denyTools; Artifact liga enableArtifact=false", () => {
  const st = settingsCom({ denyTools: ["Bash(rm:*)"], ferramentasDesligadas: ["Artifact", "ReportFindings", "ReportFindings"] });
  assert.deepEqual(st.permissions.deny, ["Bash(rm:*)", "Artifact", "ReportFindings"]);
  assert.equal(st.enableArtifact, false);
  const sem = settingsCom({ ferramentasDesligadas: ["SendFeedback"] });
  assert.deepEqual(sem.permissions.deny, ["SendFeedback"]);
  assert.equal(sem.enableArtifact, undefined);
});

test("envExtra.CLAUDE_CONFIG_DIR que não é texto: o settings sai com a regra denyTools mesmo assim", () => {
  const st = settingsCom({ denyTools: ["Bash(rm:*)"], conectoresClaudeAi: ["Gmail"], envExtra: { CLAUDE_CONFIG_DIR: true } as never });
  assert.deepEqual(st.permissions.deny, ["Bash(rm:*)"]);
});

test("ferramentasDesligadas: nome inválido vai para o log e é ignorado", () => {
  const st = settingsCom({ ferramentasDesligadas: ["Bash(rm:*)", "mcp__x__y", "ScheduleWakeup"] });
  assert.deepEqual(st.permissions.deny, ["ScheduleWakeup"]);
  const log = lerTexto(amb.logDoRunner);
  assert.match(log, /item de índice 0 .* não é um nome puro de ferramenta/);
  assert.match(log, /item de índice 1 .* não é um nome puro de ferramenta/);
  assert.ok(!log.includes("Bash(rm:*)") && !log.includes("mcp__x__y"), "o valor rejeitado não vai para o log");
});

test("opção inválida: o log traz a chave e o índice, nunca o valor (segredo fictício)", () => {
  const segredo = "Bearer segredo-ficticio-123";
  settingsCom({ conectoresClaudeAi: segredo });
  settingsCom({ ferramentasDesligadas: ["Artifact", segredo] });
  const log = lerTexto(amb.logDoRunner);
  assert.match(log, /conectoresClaudeAi precisa ser uma lista de textos/);
  assert.match(log, /ferramentasDesligadas: o item de índice 1/);
  assert.ok(!log.includes("segredo-ficticio-123"), "o valor da opção não vai para o log");
});

test(".claude.json ausente ou sem a chave: sem histórico, lista parcial segue sem bloquear nada e sem desligar tudo", () => {
  const guardado = fs.readFileSync(arquivoClaudeJson, "utf8");
  try {
    fs.rmSync(arquivoClaudeJson);
    let st = settingsCom({ conectoresClaudeAi: [] });
    assert.equal(st.deniedMcpServers, undefined);
    assert.equal(st.disableClaudeAiConnectors, true); // lista vazia desliga tudo, mesmo sem histórico
    st = settingsCom({ conectoresClaudeAi: ["Gmail"] });
    assert.equal(st.deniedMcpServers, undefined);
    assert.equal(st.disableClaudeAiConnectors, undefined);
    assert.match(lerTexto(amb.logDoRunner), /não existe, então não há histórico de conectores/);
    fs.writeFileSync(arquivoClaudeJson, JSON.stringify({ outraChave: 1 }));
    st = settingsCom({ conectoresClaudeAi: ["Gmail"] });
    assert.equal(st.deniedMcpServers, undefined);
    assert.equal(st.disableClaudeAiConnectors, undefined);
    assert.match(lerTexto(amb.logDoRunner), /não tem a lista claudeAiMcpEverConnected/);
    // "*" não depende do arquivo
    fs.writeFileSync(arquivoClaudeJson, "{nao e json");
    st = settingsCom({ conectoresClaudeAi: ["*"] });
    assert.equal(st.disableClaudeAiConnectors, undefined);
  } finally {
    fs.writeFileSync(arquivoClaudeJson, guardado);
  }
});

test(".claude.json com JSON bom: lista parcial bloqueia só o que não está na lista e não desliga tudo (controle positivo)", () => {
  const st = settingsCom({ conectoresClaudeAi: ["Gmail"] });
  assert.equal(st.disableClaudeAiConnectors, undefined);
  assert.ok(Array.isArray(st.deniedMcpServers) && st.deniedMcpServers.length > 0);
});

test(".claude.json grande, que não é arquivo comum, com JSON inválido ou com chave de tipo errado: desliga todos os conectores e o log traz só a causa fixa", () => {
  const guardado = fs.readFileSync(arquivoClaudeJson, "utf8");
  const segredo = "SEGREDO-NAO-VAI-PRO-LOG";
  let marca = lerTexto(amb.logDoRunner).length;
  const novoNoLog = (): string => {
    const t = lerTexto(amb.logDoRunner);
    const novo = t.slice(marca);
    marca = t.length;
    return novo;
  };
  const confere = (causa: RegExp): void => {
    const st = settingsCom({ conectoresClaudeAi: ["Gmail"] });
    assert.equal(st.disableClaudeAiConnectors, true);
    assert.equal(st.deniedMcpServers, undefined);
    const log = novoNoLog();
    assert.match(log, causa);
    assert.match(log, /até os permitidos na lista \(como o Gmail\)/);
    assert.match(log, /só voltam quando o arquivo estiver legível/);
  };
  try {
    fs.writeFileSync(arquivoClaudeJson, `{"x":"${"a".repeat(2 * 1024 * 1024 + 10)}"}`);
    confere(/\(maior que 2 MiB\)/);
    fs.writeFileSync(arquivoClaudeJson, `{"x": ${segredo}`);
    confere(/\(JSON inválido\)/);
    // UTF-8 inválido dentro de um nome: não vira nome trocado, vira falha de leitura
    fs.writeFileSync(arquivoClaudeJson, Buffer.concat([Buffer.from('{"claudeAiMcpEverConnected":["claude.ai Sla'), Buffer.from([0xff]), Buffer.from('ck"]}')]));
    confere(/\(JSON inválido\)/);
    assert.ok(!lerTexto(amb.logDoRunner).includes(segredo), "o conteúdo rejeitado não vai para o log");
    fs.writeFileSync(arquivoClaudeJson, JSON.stringify({ claudeAiMcpEverConnected: segredo }));
    confere(/\(claudeAiMcpEverConnected não é uma lista\)/);
    assert.ok(!lerTexto(amb.logDoRunner).includes(segredo), "o valor de tipo errado não vai para o log");
    fs.writeFileSync(arquivoClaudeJson, JSON.stringify({ claudeAiMcpEverConnected: [null] }));
    confere(/\(claudeAiMcpEverConnected tem um item que não é texto, o primeiro no índice 0;/);
    fs.writeFileSync(arquivoClaudeJson, JSON.stringify({ claudeAiMcpEverConnected: ["claude.ai Gmail", 3] }));
    confere(/\(claudeAiMcpEverConnected tem um item que não é texto, o primeiro no índice 1;/);
    fs.writeFileSync(arquivoClaudeJson, JSON.stringify({ claudeAiMcpEverConnected: ["claude.ai Gmail", "claude.ai Outro"] }));
    const ok = settingsCom({ conectoresClaudeAi: ["Gmail"] }); // controle positivo: só textos, lê normalmente
    assert.equal(ok.disableClaudeAiConnectors, undefined);
    assert.deepEqual(ok.deniedMcpServers, [{ serverName: "claude.ai Outro" }]);
    fs.writeFileSync(arquivoClaudeJson, "[1,2]");
    confere(/\(o conteúdo não é um objeto JSON\)/);
    fs.rmSync(arquivoClaudeJson);
    fs.mkdirSync(arquivoClaudeJson);
    confere(/\(não é arquivo comum\)/);
  } finally {
    fs.rmSync(arquivoClaudeJson, { recursive: true, force: true });
    fs.writeFileSync(arquivoClaudeJson, guardado);
  }
  const bom = settingsCom({ conectoresClaudeAi: ["Gmail"] });
  assert.equal(bom.disableClaudeAiConnectors, undefined); // controle positivo: restaurado, volta ao normal
});

test("plugin.json com nome de pasta de quebra de linha e conteúdo inválido: o log escapa o nome e não traz o conteúdo", () => {
  const pasta = "forja\nLINHA-FALSA";
  gravarPlugin("bucket-c", pasta);
  const manifesto = path.join(amb.claudeDir, "plugins", "synced", "bucket-c", pasta, ".claude-plugin", "plugin.json");
  fs.writeFileSync(manifesto, "{segredo-no-manifesto");
  try {
    settingsCom({ pluginsSincronizados: ["design"] });
    const log = lerTexto(amb.logDoRunner);
    assert.ok(!log.includes("segredo-no-manifesto"));
    assert.ok(!log.includes("\nLINHA-FALSA"), "a quebra de linha do nome não vira outra linha do log");
    assert.match(log, /1 pasta\(s\) ou plugin\.json não deu\(ram\) para ler/);
  } finally {
    fs.rmSync(path.join(amb.claudeDir, "plugins", "synced", "bucket-c"), { recursive: true, force: true });
  }
});

test("pluginsSincronizados []: syncClaudeAiPlugins false e os já sincronizados saem", () => {
  const st = settingsCom({ pluginsSincronizados: [] });
  assert.equal(st.syncClaudeAiPlugins, false);
  // os que já estão no disco saem igual a uma lista que não mantém nenhum deles
  const nenhum = settingsCom({ pluginsSincronizados: ["nenhum-destes"] }).enabledPlugins;
  assert.ok(nenhum && Object.keys(nenhum).length > 0);
  assert.deepEqual(st.enabledPlugins, nenhum);
  assert.equal(settingsCom({ pluginsSincronizados: ["design"] }).syncClaudeAiPlugins, undefined);
  assert.equal(settingsCom({}).syncClaudeAiPlugins, undefined);
});

test("plugins sincronizados: mais de 200 entradas numa pasta param a leitura e o log registra a causa", () => {
  const bucket = path.join(amb.claudeDir, "plugins", "synced", "bucket-z");
  for (let i = 0; i < 205; i++) fs.mkdirSync(path.join(bucket, `p${String(i).padStart(3, "0")}`), { recursive: true });
  try {
    const marca = lerTexto(amb.logDoRunner).length;
    const st = settingsCom({ pluginsSincronizados: ["design"] });
    const desligados = Object.keys(st.enabledPlugins).filter((k) => /^p\d{3}@synced$/.test(k));
    assert.equal(desligados.length, 200);
    assert.match(lerTexto(amb.logDoRunner).slice(marca), /passou do limite de 200 entradas por pasta/);
  } finally {
    fs.rmSync(bucket, { recursive: true, force: true });
  }
});

test("plugins sincronizados: no máximo 400 candidatos por sessão, com um aviso só", () => {
  const raiz = path.join(amb.claudeDir, "plugins", "synced");
  const buckets = ["bucket-y1", "bucket-y2", "bucket-y3"].map((b) => path.join(raiz, b));
  for (const b of buckets) for (let i = 0; i < 150; i++) fs.mkdirSync(path.join(b, `q${String(i).padStart(3, "0")}`), { recursive: true });
  try {
    const marca = lerTexto(amb.logDoRunner).length;
    const st = settingsCom({ pluginsSincronizados: ["design"] });
    // os plugins dos buckets de antes (4 reais) também contam no teto; os de q* ficam só até completar 400
    const examinados = Object.keys(st.enabledPlugins).length;
    assert.ok(examinados <= 400, `examinou ${examinados}`);
    const novo = lerTexto(amb.logDoRunner).slice(marca);
    assert.equal(novo.split("passou do limite").length - 1, 1, "um aviso agregado só");
    assert.match(novo, /400 plugins/);
  } finally {
    for (const b of buckets) fs.rmSync(b, { recursive: true, force: true });
  }
});

test("plugins sincronizados: manifesto que não cabe no que resta dos 8 MiB não é lido", () => {
  const bucket = path.join(amb.claudeDir, "plugins", "synced", "bucket-x");
  const pad = "a".repeat(1_800_000);
  for (let i = 0; i < 5; i++) {
    const dir = path.join(bucket, `m${i}`, ".claude-plugin");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({ name: `nome-manifesto-${i}`, pad }));
  }
  try {
    const marca = lerTexto(amb.logDoRunner).length;
    const st = settingsCom({ pluginsSincronizados: ["design"] });
    const chaves = Object.keys(st.enabledPlugins);
    // a ordem de leitura da pasta não é garantida: quatro manifestos cabem (7,2 MiB), o quinto não e vale o nome da pasta
    assert.equal(chaves.filter((k) => /^nome-manifesto-\d@synced$/.test(k)).length, 4);
    assert.equal(chaves.filter((k) => /^m\d@synced$/.test(k)).length, 1);
    assert.match(lerTexto(amb.logDoRunner).slice(marca), /8 MiB de manifestos/);
  } finally {
    fs.rmSync(bucket, { recursive: true, force: true });
  }
});

test("plugins sincronizados: erro ao abrir a pasta vai para o log só com o caminho e a causa fixa, sem o texto do erro", () => {
  const synced = path.join(amb.claudeDir, "plugins", "synced");
  const guardada = `${synced}.guardada`;
  fs.renameSync(synced, guardada);
  fs.writeFileSync(synced, "isto é um arquivo");
  try {
    const marca = lerTexto(amb.logDoRunner).length;
    const st = settingsCom({ pluginsSincronizados: ["design"] });
    assert.equal(st.enabledPlugins, undefined);
    const novo = lerTexto(amb.logDoRunner).slice(marca);
    assert.match(novo, /não consegui listar ".*synced" \(não é uma pasta\)/);
    assert.ok(!/ENOTDIR|not a directory/i.test(novo), "o texto do erro do sistema não vai para o log");
  } finally {
    fs.rmSync(synced, { force: true });
    fs.renameSync(guardada, synced);
  }
});

test("PreCompact: segundo hook faz cat do template que vem com a aplicação, sem copiar nada para a pasta do agente", () => {
  const st = settingsCom({});
  const hooks = st.hooks.PreCompact[0].hooks;
  assert.equal(hooks.length, 2);
  assert.match(hooks[0].command, /runner-hook\.mjs.* --event PreCompact/);
  const raiz = process.env.DGCLAW_REPO_RAIZ ?? fileURLToPath(new URL("../..", import.meta.url));
  assert.equal(hooks[1].command, `cat ${citarParaShell(path.join(raiz, "templates", "resumo-compactacao.txt"))}`);
  assert.equal(hooks[1].timeout, 10);
  assert.match(fs.readFileSync(hooks[1].command.slice(5, -1), "utf8"), /resumo objetivo/);
  assert.ok(!fs.existsSync(path.join(amb.estado, "runner-hooks", "resumo-compactacao.txt")));
});

test("PreCompact: o comando usa citarParaShell e, com caminho de $ e espaço literais, o cat imprime o arquivo certo", () => {
  // A raiz real vem de raizDoPlugin (acima do runner), então o caminho hostil é montado com a mesma função.
  const cmd = settingsCom({}).hooks.PreCompact[0].hooks[1].command as string;
  assert.match(execFileSync("sh", ["-c", cmd], { encoding: "utf8" }), /resumo objetivo/);
  const dir = fs.mkdtempSync(path.join(amb.estado, "raiz $HOME `x` "));
  const arquivo = path.join(dir, "resumo.txt");
  fs.writeFileSync(arquivo, "CONTEUDO-CERTO\n");
  assert.equal(execFileSync("sh", ["-c", `cat ${citarParaShell(arquivo)}`], { encoding: "utf8" }), "CONTEUDO-CERTO\n");
});

test("sem CLAUDE_CONFIG_DIR: o histórico de conectores vem de $HOME/.claude.json, o mesmo arquivo que o motor usa", () => {
  const dirGuardado = process.env.CLAUDE_CONFIG_DIR;
  const arquivoHome = path.join(process.env.HOME as string, ".claude.json");
  try {
    fs.mkdirSync(path.dirname(arquivoHome), { recursive: true });
    fs.writeFileSync(arquivoHome, JSON.stringify({ claudeAiMcpEverConnected: CONHECIDOS }));
    delete process.env.CLAUDE_CONFIG_DIR;
    const st = settingsCom({ conectoresClaudeAi: ["Gmail"] });
    assert.deepEqual(st.deniedMcpServers.map((x: any) => x.serverName), CONHECIDOS.filter((x) => x !== "claude.ai Gmail"));
  } finally {
    fs.rmSync(arquivoHome, { force: true });
    process.env.CLAUDE_CONFIG_DIR = dirGuardado;
  }
});

test("lista parcial de plugins com envExtra.HOME diferente do HOME do processo: a varredura usa a casa do agente", () => {
  const dirGuardado = process.env.CLAUDE_CONFIG_DIR;
  const outraCasa = fs.mkdtempSync(path.join(amb.estado, "outra-casa-"));
  const pasta = path.join(outraCasa, ".claude", "plugins", "synced", "bucket-h", "so-aqui", ".claude-plugin");
  try {
    fs.mkdirSync(pasta, { recursive: true });
    fs.writeFileSync(path.join(pasta, "plugin.json"), JSON.stringify({ name: "so-aqui" }));
    delete process.env.CLAUDE_CONFIG_DIR;
    const st = settingsCom({ pluginsSincronizados: ["design"], envExtra: { HOME: outraCasa } });
    assert.equal(st.enabledPlugins["so-aqui@synced"], false);
    assert.equal(st.enabledPlugins["brand-voice@synced"], undefined, "os plugins da casa do runner não entram");
  } finally {
    if (dirGuardado === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = dirGuardado;
    fs.rmSync(outraCasa, { recursive: true, force: true });
  }
});

test("se só a gravação com a sessão leve falha, o settings básico sai com as permissões; se a básica também falha, volta null como na main", () => {
  const config = { conectoresClaudeAi: ["Gmail"], ferramentasDesligadas: ["Artifact"], denyTools: ["Bash(rm:*)"] };
  const normal = settingsCom(config); // controle positivo: com tudo funcionando entram os dois
  assert.ok(normal.deniedMcpServers);
  assert.deepEqual(normal.permissions.deny, ["Bash(rm:*)", "Artifact"]);

  const original = fs.writeFileSync;
  const gravacoes: string[] = [];
  const falha = (quando: (conteudo: string) => boolean) => {
    (fs as any).writeFileSync = (alvo: unknown, dados: unknown, ...resto: unknown[]) => {
      if (String(alvo).endsWith(".settings.json") && quando(String(dados))) {
        gravacoes.push("falhou");
        throw new Error("disco cheio de mentira");
      }
      return (original as any)(alvo, dados, ...resto);
    };
  };
  try {
    falha((c) => c.includes("deniedMcpServers"));
    const st = settingsCom(config);
    assert.equal(st.deniedMcpServers, undefined);
    assert.equal(st.disableClaudeAiConnectors, true, "a lista detalhada não coube: todos os conectores ficam desligados");
    assert.deepEqual(st.permissions.deny, ["Bash(rm:*)", "Artifact"]);
    assert.equal(gravacoes.length, 1);
    assert.match(lerTexto(amb.logDoRunner), /não consegui gravar o settings com a sessão leve: disco cheio de mentira/);
    // Regressão: --conectores "" (desliga todos) com a config completa grande demais: a segunda tentativa mantém o bloqueio.
    (fs as any).writeFileSync = original;
    let primeira = true;
    falha(() => {
      const f = primeira;
      primeira = false;
      return f;
    });
    const vazio = settingsCom({ conectoresClaudeAi: [], ferramentasDesligadas: ["Artifact"], denyTools: ["Bash(rm:*)"] });
    assert.equal(vazio.disableClaudeAiConnectors, true);
    assert.deepEqual(vazio.permissions.deny, ["Bash(rm:*)", "Artifact"]);
    // Lista parcial de plugins com a primeira gravação falhando: nenhum plugin sincronizado carrega.
    (fs as any).writeFileSync = original;
    primeira = true;
    falha(() => {
      const f = primeira;
      primeira = false;
      return f;
    });
    const plugins = settingsCom({ pluginsSincronizados: ["design"] });
    assert.equal(plugins.enabledPlugins, undefined);
    assert.equal(plugins.syncClaudeAiPlugins, false);
    (fs as any).writeFileSync = original;
    falha(() => true);
    assert.equal(escreverSettingsCom(config), null);
  } finally {
    (fs as any).writeFileSync = original;
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ctxDeTeste, lerTexto, pastaTemporaria, prepararAmbiente } from "./apoio-teste.js";

const amb = prepararAmbiente("auto-compactacao");
const { argsDoCodex, caminhosDoSistema, jsonsDaPasta, janelaDoClaude, lerArquivoDoDono, lerAutoCompactacao, pastaEAncestrais, TETO_AUTO_COMPACTACAO } = await import("./provedores/auto-compactacao.js");
const { motorClaude } = await import("./provedores/claude.js");
const { motorCodex, donoDefiniuLimite, arquivosDeConfigDoCodex } = await import("./provedores/codex.js");

const JANELA = "CLAUDE_CODE_AUTO_COMPACT_WINDOW";

// Os caminhos do sistema apontam para uma pasta de teste: o /etc do host não pode mudar o resultado.
const sistema = pastaTemporaria("sistema");
caminhosDoSistema.claudeManagedSettings = path.join(sistema, "claude-code", "managed-settings.json");
caminhosDoSistema.claudeManagedSettingsD = path.join(sistema, "claude-code", "managed-settings.d");
caminhosDoSistema.codexConfig = path.join(sistema, "codex", "config.toml");

test("o teto padrão é 150 mil e vira 183000 no Claude e -c model_auto_compact_token_limit no Codex", () => {
  assert.equal(TETO_AUTO_COMPACTACAO, 150_000);
  assert.equal(janelaDoClaude(150_000), "183000");
  assert.deepEqual(argsDoCodex(150_000), ["-c", "model_auto_compact_token_limit=150000"]);
});

test("leitura da variável: padrão, valor válido, limites, inválido (com aviso) e desligada", () => {
  assert.deepEqual(lerAutoCompactacao({}, "t"), { ligada: true, teto: 150_000 });
  assert.deepEqual(lerAutoCompactacao({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "200000" }, "t"), { ligada: true, teto: 200_000 });
  assert.equal(lerAutoCompactacao({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "70000" }, "t").teto, 70_000);
  assert.equal(lerAutoCompactacao({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "1000000" }, "t").teto, 1_000_000);
  assert.equal(lerAutoCompactacao({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "0" }, "t").ligada, false);
  assert.equal(lerAutoCompactacao({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "OFF" }, "t").ligada, false);
  for (const ruim of ["69999", "50000", "1000001", "abc", "1e5", "150000.5", "-5"]) {
    assert.deepEqual(lerAutoCompactacao({ DGCLAW_AUTO_COMPACTACAO_TOKENS: ruim }, "area-ruim"), { ligada: true, teto: 150_000 }, ruim);
  }
  assert.match(lerTexto(amb.logDoRunner), /DGCLAW_AUTO_COMPACTACAO_TOKENS tem um valor que não é um inteiro entre 70000 e 1000000/);
});

function ctxClaude(env: Record<string, string> = {}, cwd = amb.casa) {
  return ctxDeTeste({ cwd, env: { CLAUDE_CONFIG_DIR: pastaTemporaria("claude-ac"), HOME: amb.raiz, ...env } });
}

test("Claude: a janela entra no ambiente; a do dono, o valor do dono e o 'off' vencem", async () => {
  const padrao = ctxClaude();
  await motorClaude.preparar(padrao);
  assert.equal(padrao.env[JANELA], "183000");

  const custom = ctxClaude({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "200000" });
  await motorClaude.preparar(custom);
  assert.equal(custom.env[JANELA], "233000");

  const dono = ctxClaude({ [JANELA]: "400000" });
  await motorClaude.preparar(dono);
  assert.equal(dono.env[JANELA], "400000");

  const off = ctxClaude({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "off" });
  await motorClaude.preparar(off);
  assert.equal(off.env[JANELA], undefined);

  const inval = ctxClaude({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "lixo" });
  await motorClaude.preparar(inval);
  assert.equal(inval.env[JANELA], "183000");
});

test("Claude: DISABLE_AUTO_COMPACT do dono desliga o ajuste e fica registrado no log", async () => {
  for (const v of ["DISABLE_AUTO_COMPACT", "DISABLE_COMPACT"]) {
    const ctx = ctxClaude({ [v]: "1" });
    await motorClaude.preparar(ctx);
    assert.equal(ctx.env[JANELA], undefined, v);
    assert.match(lerTexto(amb.logDoRunner), new RegExp(`compactação automática desligada pelo dono \\(${v}\\)`));
  }
});

test("Claude: DISABLE_* com 0, false, no, off ou vazio não contam como desligado; 1, true, yes e on contam", async () => {
  for (const v of ["0", "false", "No", "OFF", ""]) {
    const ctx = ctxClaude({ DISABLE_AUTO_COMPACT: v, DISABLE_COMPACT: v });
    await motorClaude.preparar(ctx);
    assert.equal(ctx.env[JANELA], "183000", `valor "${v}"`);
  }
  for (const v of ["1", "true", "Yes", "on"]) {
    const ctx = ctxClaude({ DISABLE_COMPACT: v });
    await motorClaude.preparar(ctx);
    assert.equal(ctx.env[JANELA], undefined, `valor "${v}"`);
  }
});

function escrever(arquivo: string, conteudo: string) {
  fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  fs.writeFileSync(arquivo, conteudo);
}

test("Claude: autoCompactWindow ou autoCompactEnabled=false do dono, em qualquer arquivo, impedem a variável", async () => {
  const casos: Array<[string, (dir: string, cwd: string) => string, string]> = [
    ["settings do usuário", (dir) => path.join(dir, "settings.json"), '{"autoCompactWindow": 300000}'],
    ["settings do projeto", (_d, cwd) => path.join(cwd, ".claude", "settings.json"), '{"autoCompactWindow": "400000"}'],
    ["settings local por modelo", (_d, cwd) => path.join(cwd, ".claude", "settings.local.json"), '{"modelSettings": {"opus": {"autoCompactWindow": 300000}}}'],
    ["auto explícito por modelo", (_d, cwd) => path.join(cwd, ".claude", "settings.json"), '{"modelSettings": {"opus": {"autoCompactWindow": "auto"}}}'],
    ["env dos settings com a janela", (dir) => path.join(dir, "settings.json"), '{"env": {"CLAUDE_CODE_AUTO_COMPACT_WINDOW": "300000"}}'],
    ["env dos settings com a porcentagem", (dir) => path.join(dir, "settings.json"), '{"env": {"CLAUDE_AUTOCOMPACT_PCT_OVERRIDE": 60}}'],
    ["settings gerenciado do sistema", () => caminhosDoSistema.claudeManagedSettings, '{"autoCompactWindow": 200000}'],
    ["settings gerenciado do sistema (.d)", () => path.join(caminhosDoSistema.claudeManagedSettingsD, "10-janela.json"), '{"autoCompactEnabled": false}'],
    ["settings de pasta ancestral", (_d, cwd) => path.join(path.dirname(cwd), ".claude", "settings.json"), '{"autoCompactWindow": 250000}'],
    ["autoCompactEnabled false", (dir) => path.join(dir, "settings.json"), '{"autoCompactEnabled": false}'],
    [".claude.json", (dir) => path.join(dir, ".claude.json"), '{"autoCompactEnabled": false}'],
  ];
  for (const [nome, onde, texto] of casos) {
    const cwd = path.join(pastaTemporaria("cwd-ac"), "projeto", "sub");
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(path.join(path.dirname(cwd), ".git"));
    const ctx = ctxClaude({}, cwd);
    escrever(onde(ctx.env.CLAUDE_CONFIG_DIR, cwd), texto);
    await motorClaude.preparar(ctx);
    assert.equal(ctx.env[JANELA], undefined, nome);
    fs.rmSync(path.dirname(caminhosDoSistema.claudeManagedSettings), { recursive: true, force: true });
  }
  assert.match(lerTexto(amb.logDoRunner), /escolha do dono mantida \(autoCompactWindow definido em /);
  assert.match(lerTexto(amb.logDoRunner), /escolha do dono mantida \(autoCompactEnabled=false em /);
});

test("Claude: autoCompactWindow 'auto' ou autoCompactEnabled true não impedem; arquivo ausente é silêncio", async () => {
  const cwd = pastaTemporaria("cwd-ac2");
  const a = ctxClaude({}, cwd);
  escrever(path.join(a.env.CLAUDE_CONFIG_DIR, "settings.json"), '{"autoCompactWindow": "auto", "autoCompactEnabled": true}');
  await motorClaude.preparar(a);
  assert.equal(a.env[JANELA], "183000");

  // arquivo do projeto ausente não impede
  const c = ctxClaude({}, cwd);
  await motorClaude.preparar(c);
  assert.equal(c.env[JANELA], "183000");
});

function ctxCodex(env: Record<string, string> = {}, home = pastaTemporaria("codex-ac")) {
  return ctxDeTeste({
    escolha: { provedor: "codex", auth: "assinatura", modelo: "" },
    cwd: amb.casa,
    pastaDeHooks: pastaTemporaria("hooks-ac"),
    pastaDeEstado: amb.estado,
    env: { CODEX_HOME: home, HOME: amb.raiz, ...env },
    config: { name: "x", cwd: amb.casa, initialPrompt: "", provider: "codex-cli", permissionMode: "bypassPermissions" },
  });
}
const limites = (args: string[]) => args.filter((a) => a.startsWith("model_auto_compact_token_limit="));

test("Codex: sessão nova e retomada levam -c model_auto_compact_token_limit=150000", async () => {
  const ctx = ctxCodex();
  await motorCodex.preparar(ctx);
  for (const args of [motorCodex.argsNova(ctx), motorCodex.argsRetomar(ctx, "01a1305e-424b-7700-98b7-332e82b8d09b")]) {
    const i = args.indexOf("model_auto_compact_token_limit=150000");
    assert.ok(i > 0 && args[i - 1] === "-c");
  }
});

test("Codex: valor da variável, 'off' e inválido", async () => {
  const c1 = ctxCodex({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "120000" });
  await motorCodex.preparar(c1);
  assert.deepEqual(limites(motorCodex.argsNova(c1)), ["model_auto_compact_token_limit=120000"]);

  const c2 = ctxCodex({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "off" });
  await motorCodex.preparar(c2);
  assert.deepEqual(limites(motorCodex.argsNova(c2)), []);

  const c3 = ctxCodex({ DGCLAW_AUTO_COMPACTACAO_TOKENS: "xyz" });
  await motorCodex.preparar(c3);
  assert.deepEqual(limites(motorCodex.argsNova(c3)), ["model_auto_compact_token_limit=150000"]);
});

const ID_RETOMADA = "01a1305e-424b-7700-98b7-332e82b8d09b";

/** As linhas originais do arquivo têm de continuar no config.toml, na mesma ordem (o instalador de hooks
 *  pode ACRESCENTAR a confiança da pasta, nunca reescrever o que o dono tem). */
function confereLinhasOriginais(arquivo: string, original: string) {
  const depois = fs.readFileSync(arquivo, "utf8").split("\n");
  let i = 0;
  for (const linha of original.split("\n")) {
    if (linha === "") continue;
    const j = depois.indexOf(linha, i);
    assert.ok(j >= 0, `a linha do dono sumiu ou mudou de ordem: ${linha}`);
    i = j + 1;
  }
}

test("Codex: o limite do dono no config.toml vence, em qualquer posição, inclusive entre aspas, em [tabela] e em texto multilinha", async () => {
  const casos: Record<string, string> = {
    raiz: 'model = "x"\nmodel_auto_compact_token_limit = 300000\n\n[projects."/a"]\ntrust_level = "trusted"\n',
    aspas: '"model_auto_compact_token_limit" = 300000\n',
    aspasSimples: "'model_auto_compact_token_limit'=300000\n",
    tabela: 'model = "x"\n[profiles.p]\nmodel_auto_compact_token_limit = 1\n',
    multilinha: 'notas = """\n[Resumo]\nmodel_auto_compact_token_limit = 5\n"""\n',
  };
  for (const [nome, conteudo] of Object.entries(casos)) {
    const home = pastaTemporaria(`codex-dono-${nome}`);
    const arq = path.join(home, "config.toml");
    fs.writeFileSync(arq, conteudo);
    const ctx = ctxCodex({}, home);
    await motorCodex.preparar(ctx);
    assert.deepEqual(limites(motorCodex.argsNova(ctx)), [], nome);
    assert.deepEqual(limites(motorCodex.argsRetomar(ctx, ID_RETOMADA)), [], nome);
    confereLinhasOriginais(arq, conteudo);
  }
});

test("Codex: o .codex/config.toml do projeto, de uma pasta ancestral ou do sistema também conta (pelo preparar)", async () => {
  const raiz = pastaTemporaria("cwd-codex");
  const cwd = path.join(raiz, "projeto", "sub");
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(path.join(raiz, ".codex"));
  fs.mkdirSync(path.join(raiz, ".git"));
  fs.writeFileSync(path.join(raiz, ".codex", "config.toml"), "model_auto_compact_token_limit = 99999\n");
  const ctx = ctxDeTeste({
    escolha: { provedor: "codex", auth: "assinatura", modelo: "" },
    cwd,
    pastaDeHooks: pastaTemporaria("hooks-ac"),
    pastaDeEstado: amb.estado,
    env: { CODEX_HOME: pastaTemporaria("codex-ac"), HOME: amb.raiz },
    config: { name: "x", cwd, initialPrompt: "", provider: "codex-cli", permissionMode: "bypassPermissions" },
  });
  await motorCodex.preparar(ctx);
  assert.deepEqual(limites(motorCodex.argsNova(ctx)), []);
  assert.ok(arquivosDeConfigDoCodex("/h", cwd).includes(path.join(raiz, ".codex", "config.toml")));
  assert.equal(arquivosDeConfigDoCodex("/h", cwd).at(-1), caminhosDoSistema.codexConfig);
  const cwd2 = path.join(pastaTemporaria("cwd-codex2"), "p");
  fs.mkdirSync(path.join(cwd2, ".codex"), { recursive: true });
  fs.writeFileSync(path.join(cwd2, ".codex", "config.toml"), "model_auto_compact_token_limit = 99999\n");
  assert.equal(donoDefiniuLimite([path.join(cwd2, ".codex", "config.toml")], "teste"), true);
  assert.equal(donoDefiniuLimite([path.join(pastaTemporaria("h2"), "config.toml")], "teste"), false, "sem arquivo o runner ajusta");
});

test("leitura segura: ausente, conteúdo, link para arquivo, diretório, FIFO e arquivo grande", () => {
  const dir = pastaTemporaria("leitura");
  assert.deepEqual(lerArquivoDoDono(path.join(dir, "nao-existe")), { estado: "ausente" });

  const ok = path.join(dir, "ok.json");
  fs.writeFileSync(ok, '{"a":1}');
  assert.deepEqual(lerArquivoDoDono(ok), { estado: "conteudo", texto: '{"a":1}' });
  const link = path.join(dir, "link.json");
  fs.symlinkSync(ok, link);
  assert.deepEqual(lerArquivoDoDono(link), { estado: "conteudo", texto: '{"a":1}' });

  const pasta = path.join(dir, "pasta");
  fs.mkdirSync(pasta);
  assert.equal(lerArquivoDoDono(pasta).estado, "ilegivel");

  const fifo = path.join(dir, "fifo");
  execFileSync("mkfifo", [fifo]);
  assert.equal(lerArquivoDoDono(fifo).estado, "ilegivel", "o FIFO não pode prender o spawn");
  const linkFifo = path.join(dir, "link-fifo");
  fs.symlinkSync(fifo, linkFifo);
  assert.equal(lerArquivoDoDono(linkFifo).estado, "ilegivel", "o alvo do link tem de ser arquivo comum");

  const grande = path.join(dir, "grande.json");
  fs.writeFileSync(grande, Buffer.alloc(1024 * 1024 + 1, 0x20));
  assert.deepEqual(lerArquivoDoDono(grande), { estado: "ilegivel", motivo: "maior que 1 MiB" });
  const limite = path.join(dir, "limite.json");
  fs.writeFileSync(limite, Buffer.alloc(1024 * 1024, 0x20));
  assert.equal(lerArquivoDoDono(limite).estado, "conteudo");
});

test("Codex: config.toml ilegível (diretório ou FIFO) não ajusta e avisa no log", async () => {
  for (const tipo of ["pasta", "fifo"]) {
    const home = pastaTemporaria(`codex-ilegivel-${tipo}`);
    const arq = path.join(home, "config.toml");
    if (tipo === "pasta") fs.mkdirSync(arq);
    else execFileSync("mkfifo", [arq]);
    assert.equal(donoDefiniuLimite([arq], "teste"), true, tipo);
  }
  assert.match(lerTexto(amb.logDoRunner), /não consegui ler .*config\.toml \(não é um arquivo comum\)/);
});

test("Claude: settings ilegível (FIFO), JSON inválido ou --settings no extraArgs: o runner não ajusta e avisa", async () => {
  const fifoCtx = ctxClaude();
  execFileSync("mkfifo", [path.join(fifoCtx.env.CLAUDE_CONFIG_DIR, "settings.json")]);
  await motorClaude.preparar(fifoCtx);
  assert.equal(fifoCtx.env[JANELA], undefined);

  const segredo = "SEGREDO-NO-ARQUIVO-456";
  const cwd = pastaTemporaria("cwd-ac-json");
  const ruim = ctxClaude({}, cwd);
  escrever(path.join(cwd, ".claude", "settings.local.json"), `{"token": "${segredo}", `);
  await motorClaude.preparar(ruim);
  assert.equal(ruim.env[JANELA], undefined);

  for (const extra of [["--settings", "/x/s.json"], ["--settings=/x/s.json"], ["--autocompact=auto"], ["--autocompact", "300000"], ["--project-config-root=/x"], ["--project-config-root", "/x"]]) {
    const ctx = ctxDeTeste({
      cwd: amb.casa,
      env: { CLAUDE_CONFIG_DIR: pastaTemporaria("claude-ac"), HOME: amb.raiz },
      config: { name: "x", cwd: amb.casa, initialPrompt: "", provider: "local-cli", permissionMode: "bypassPermissions", extraArgs: extra },
    });
    await motorClaude.preparar(ctx);
    assert.equal(ctx.env[JANELA], undefined, extra[0]);
  }
  const log = lerTexto(amb.logDoRunner);
  assert.match(log, /settings\.json \(não é um arquivo comum\)/);
  assert.match(log, /não é um objeto JSON válido/);
  assert.match(log, /passa --settings, --autocompact ou --project-config-root no extraArgs/);
  assert.equal(log.includes(segredo), false);
});

test("Claude: CLAUDE_AUTOCOMPACT_PCT_OVERRIDE no ambiente da sessão (inclusive envExtra) impede a janela; vazia não", async () => {
  const com = ctxClaude({ CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "60" });
  await motorClaude.preparar(com);
  assert.equal(com.env[JANELA], undefined);
  const vazia = ctxClaude({ CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: " " });
  await motorClaude.preparar(vazia);
  assert.equal(vazia.env[JANELA], "183000");
});

test("Claude: pasta managed-settings.d ilegível ou com mais de 50 arquivos: não ajusta e avisa; ausente não impede", async () => {
  const d = caminhosDoSistema.claudeManagedSettingsD;
  try {
    assert.deepEqual(jsonsDaPasta(d), { estado: "ok", arquivos: [] });
    // um arquivo comum no lugar da pasta: a listagem falha com ENOTDIR
    fs.mkdirSync(path.dirname(d), { recursive: true });
    fs.writeFileSync(d, "x");
    const a = ctxClaude();
    await motorClaude.preparar(a);
    assert.equal(a.env[JANELA], undefined);
    assert.match(lerTexto(amb.logDoRunner), /não consegui listar .*managed-settings\.d \(ENOTDIR\)/);
    fs.rmSync(d);
    fs.mkdirSync(d);
    for (let i = 0; i < 51; i++) fs.writeFileSync(path.join(d, `${String(i).padStart(2, "0")}.json`), "{}");
    assert.equal(jsonsDaPasta(d).estado, "ilegivel");
    const b = ctxClaude();
    await motorClaude.preparar(b);
    assert.equal(b.env[JANELA], undefined);
    fs.rmSync(path.join(d, "50.json"));
    const lista = jsonsDaPasta(d);
    assert.ok(lista.estado === "ok" && lista.arquivos.length === 50 && lista.arquivos[0].endsWith("00.json"));
    const c = ctxClaude();
    await motorClaude.preparar(c);
    assert.equal(c.env[JANELA], "183000");
  } finally {
    fs.rmSync(path.dirname(d), { recursive: true, force: true });
  }
});

test("pastaEAncestrais resolve links: a raiz real do projeto entra na conferência", () => {
  const raiz = fs.realpathSync(pastaTemporaria("real-ac"));
  fs.mkdirSync(path.join(raiz, "cliente", "app"), { recursive: true });
  fs.symlinkSync(path.join(raiz, "cliente", "app"), path.join(raiz, "atual"));
  fs.mkdirSync(path.join(raiz, "cliente", ".git"));
  assert.deepEqual(pastaEAncestrais(path.join(raiz, "atual")), [path.join(raiz, "cliente", "app"), path.join(raiz, "cliente")]);
  assert.deepEqual(pastaEAncestrais(raiz), [raiz], "fora de um projeto Git, só a própria pasta");
});

test("Codex: chave entre aspas com escape conta como escolha do dono", () => {
  const arq = path.join(pastaTemporaria("escape-ac"), "config.toml");
  fs.writeFileSync(arq, '"model_auto_compact_token_limi\\u0074" = 90000\n');
  assert.equal(donoDefiniuLimite(arq, "teste"), true);
});

test("Codex: project_root_markers no config do dono faz o runner deixar o limite com o Codex", () => {
  const arq = path.join(pastaTemporaria("markers-ac"), "config.toml");
  fs.writeFileSync(arq, 'project_root_markers = [".hg", ".git"]\n');
  assert.equal(donoDefiniuLimite(arq, "teste"), true);
  const outro = path.join(pastaTemporaria("sem-markers-ac"), "config.toml");
  fs.writeFileSync(outro, 'model = "gpt-5"\n');
  assert.equal(donoDefiniuLimite(outro, "teste"), false, "controle: sem a chave o runner ajusta");
});

test("Claude: DISABLE_* no env dos settings vale pelo valor booleano", async () => {
  for (const [valor, ajusta] of [[false, true], [0, true], ["false", true], [true, false], [1, false], ["true", false]] as const) {
    const dir = pastaTemporaria("disable-ac");
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ env: { DISABLE_AUTO_COMPACT: valor } }));
    const ctx = ctxClaude({ CLAUDE_CONFIG_DIR: dir });
    await motorClaude.preparar(ctx);
    assert.equal(ctx.env[JANELA], ajusta ? "183000" : undefined, String(valor));
  }
});

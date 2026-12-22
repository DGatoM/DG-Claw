// Sem rede: as fontes (data de publicacao, avisos oficiais, KEV) sao falsas e o repositorio git e temporario.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { coletarPedidos, conferir, decidir, notaCvss3, lerUrgentes, fontesReais, compararVersoes, ehPreLancamento, dataDoDigest } from "../../scripts/conferir-idade-pacotes.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "conferir-idade-pacotes.mjs");
const AGORA = new Date("2026-12-21T12:00:00Z");
const ha = (dias, horas = 0) => new Date(AGORA.getTime() - (dias * 24 + horas) * 3600_000);
const GHSA = "GHSA-abcd-efgh-ijkl";

const INTEGRIDADE = `sha512-${"A".repeat(86)}==`;
const entradaOk = (n, v) => ({ version: v, resolved: `https://registry.npmjs.org/${n}/-/${n.split("/").pop()}-${v}.tgz`, integrity: INTEGRIDADE });
const lockCom = (versoes, ajustes = {}) => JSON.stringify({
  name: "x", version: "1.0.0", lockfileVersion: 3, requires: true,
  packages: {
    "": { name: "x", version: "1.0.0" },
    ...Object.fromEntries(Object.entries(versoes).map(([n, v]) => [`node_modules/${n}`, { ...entradaOk(n, v), ...(ajustes[n] ?? {}) }])),
  },
});

// Containerfile completo (todos os pinos obrigatorios). `cf` troca so o que o teste quer mudar.
const DIGEST = "a".repeat(64);
const PINOS = { CLAUDE_CODE_VERSAO: "2.1.296", CODEX_VERSAO: "0.167.1", BUN_VERSAO: "1.4.5", NPM_VERSAO: "11.21.3", NODE_VERSAO: "22.24.0", GH_VERSAO: "2.107.0", GH_SHA256_AMD64: "1".repeat(64), GH_SHA256_ARM64: "2".repeat(64) };
const H = (c) => `--hash=sha256:${c.repeat(64)}`;
const req = (...linhas) => linhas.map(([n, v]) => `${n}==${v} ${H("a")} ${H("b")}`).join("\n") + "\n";
const REQ = req(["requests", "2.34.2"], ["numpy", "2.5.4"]);
function cf({ pinos = {}, digest = DIGEST, digest2 = digest, sem = [], extra = "" } = {}) {
  const v = { ...PINOS, ...pinos };
  const args = Object.entries(v).filter(([k]) => !sem.includes(k)).map(([k, x]) => `ARG ${k}=${x}`).join("\n");
  return `FROM docker.io/library/ubuntu:24.04@sha256:${digest} AS runner-build\n${args}\nFROM docker.io/library/ubuntu:24.04@sha256:${digest2} AS base\nRUN pip install --no-cache-dir --require-hashes --no-deps --only-binary=:all: -r /tmp/requisitos-pip.txt\n${extra}FROM base AS final\n`;
}

function git(dir, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.t", ...args], { cwd: dir, encoding: "utf8" });
}

const commita = (dir) => { git(dir, "add", "-A"); git(dir, "commit", "-q", "--allow-empty", "-m", "ajuste"); };

// Repositorio com um commit "base" e depois o working tree alterado.
function repo({ antes, depois, containerAntes, containerDepois, ajustesDepois, reqAntes, reqDepois, extras = {} }) {
  const dir = mkdtempSync(join(tmpdir(), "pacotes-teste-"));
  git(dir, "init", "-q");
  mkdirSync(join(dir, "panel"));
  mkdirSync(join(dir, "container"));
  writeFileSync(join(dir, "panel", "package-lock.json"), lockCom(antes ?? {}));
  writeFileSync(join(dir, "container", "Containerfile"), containerAntes ?? cf());
  writeFileSync(join(dir, "container", "requisitos-pip.txt"), reqAntes ?? REQ);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  writeFileSync(join(dir, "panel", "package-lock.json"), lockCom(depois ?? antes ?? {}, ajustesDepois));
  writeFileSync(join(dir, "container", "Containerfile"), containerDepois ?? containerAntes ?? cf());
  writeFileSync(join(dir, "container", "requisitos-pip.txt"), reqDepois ?? reqAntes ?? REQ);
  for (const [nome, texto] of Object.entries(extras)) { mkdirSync(dirname(join(dir, nome)), { recursive: true }); writeFileSync(join(dir, nome), texto); }
  // A conferencia le a arvore do PR so por blobs do git: o "depois" precisa estar commitado (a base e o commit anterior, HEAD~1).
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "pr");
  return dir;
}

function osv({ id = GHSA, pacote = "foo", eco = "npm", fixed = "1.2.4", introduced = "0", rotulo = "HIGH", retirado = false, aliases = ["CVE-2026-1111"], vetor } = {}) {
  return {
    id, aliases, ...(retirado ? { withdrawn: "2026-12-01T00:00:00Z" } : {}),
    ...(vetor ? { severity: [{ type: "CVSS_V3", score: vetor }] } : {}),
    database_specific: { severity: rotulo },
    affected: [{ package: { ecosystem: eco, name: pacote }, ranges: [{ type: "SEMVER", events: [{ introduced }, { fixed }] }] }],
  };
}

// O que o registro oficial diz de cada versão: o mesmo que `entradaOk` grava no lock.
const distOk = ({ pacote, versao }) => ({ integrity: INTEGRIDADE, tarball: entradaOk(pacote, versao).resolved });

function fontes({ datas = {}, avisos = {}, kev = [], caiu = [] } = {}) {
  const cai = (nome) => { if (caiu.includes(nome)) throw new Error(`${nome} não respondeu (falso)`); };
  return {
    async dist(p) { return distOk(p); },
    async publicadoEm(p) { cai("data"); return datas[`${p.pacote}@${p.versao}`] ?? null; },
    async aviso(_p, id) { cai("aviso"); return avisos[id] ?? null; },
    async kev() { cai("kev"); return new Set(kev); },
  };
}

const pedirUrgente = (versao = "1.2.4", aviso = GHSA, extra = {}) => [{ ecossistema: "npm", pacote: "foo", versao, aviso, ...extra }];

async function roda({ dados, urgentes = [], f }) {
  const dir = repo(dados);
  try {
    const pedidos = coletarPedidos(dir, "HEAD~1");
    return await conferir(pedidos, { fontes: f, agora: AGORA, urgentes });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const subida = { antes: { foo: "1.2.0" }, depois: { foo: "1.2.4" } };
const estado = (r, pacote = "foo") => r.find((x) => x.pedido.pacote === pacote);

test("6 dias e 23 horas e segurada; 7 dias passa", async () => {
  let r = await roda({ dados: subida, f: fontes({ datas: { "foo@1.2.4": ha(6, 23) } }) });
  assert.equal(estado(r).estado, "segurada");
  assert.match(estado(r).motivo, /libera em 2026-12-21 13:00 UTC/);
  r = await roda({ dados: subida, f: fontes({ datas: { "foo@1.2.4": ha(7) } }) });
  assert.equal(estado(r).estado, "ok");
});

test("urgente com GHSA alta e a menor versao corrigida passa", async () => {
  const r = await roda({ dados: subida, urgentes: pedirUrgente(), f: fontes({ datas: { "foo@1.2.4": ha(1) }, avisos: { [GHSA]: osv() } }) });
  assert.equal(estado(r).estado, "urgente");
  assert.match(estado(r).motivo, new RegExp(GHSA));
});

test("urgente pedindo versao mais nova que a menor corrigida reprova", async () => {
  const dados = { antes: { foo: "1.2.0" }, depois: { foo: "1.3.0" } };
  const r = await roda({ dados, urgentes: pedirUrgente("1.3.0"), f: fontes({ datas: { "foo@1.3.0": ha(1) }, avisos: { [GHSA]: osv({ fixed: "1.2.4" }) } }) });
  assert.equal(estado(r).estado, "reprovada");
  assert.match(estado(r).motivo, /menor versão que corrige/);
});

test("com varias linhas afetadas vale a fixed da linha da versao da base", async () => {
  const bruto = osv();
  bruto.affected[0].ranges[0].events = [{ introduced: "0" }, { fixed: "1.2.4" }, { introduced: "2.0.0" }, { fixed: "2.1.1" }];
  const dados = { antes: { foo: "2.0.5" }, depois: { foo: "2.1.1" } };
  const r = await roda({ dados, urgentes: pedirUrgente("2.1.1"), f: fontes({ datas: { "foo@2.1.1": ha(1) }, avisos: { [GHSA]: bruto } }) });
  assert.equal(estado(r).estado, "urgente");
});

test("pacote novo na base: vale uma versao corrigida do aviso, outra reprova", async () => {
  const dados = { antes: {}, depois: { foo: "1.2.4" } };
  let r = await roda({ dados, urgentes: pedirUrgente(), f: fontes({ datas: { "foo@1.2.4": ha(1) }, avisos: { [GHSA]: osv() } }) });
  assert.equal(estado(r).estado, "urgente");
  r = await roda({ dados: { antes: {}, depois: { foo: "1.2.9" } }, urgentes: pedirUrgente("1.2.9"), f: fontes({ datas: { "foo@1.2.9": ha(1) }, avisos: { [GHSA]: osv() } }) });
  assert.equal(estado(r).estado, "reprovada");
});

test("gravidade media reprova, mas media na KEV passa", async () => {
  const f = (kev) => fontes({ datas: { "foo@1.2.4": ha(1) }, avisos: { [GHSA]: osv({ rotulo: "MODERATE" }) }, kev });
  let r = await roda({ dados: subida, urgentes: pedirUrgente(), f: f([]) });
  assert.equal(estado(r).estado, "reprovada");
  assert.match(estado(r).motivo, /gravidade MODERATE/);
  r = await roda({ dados: subida, urgentes: pedirUrgente(), f: f(["CVE-2026-1111"]) });
  assert.equal(estado(r).estado, "urgente");
  assert.match(estado(r).motivo, /KEV/);
});

test("rotulo medio com CVSS v3 de 7.0 ou mais passa", async () => {
  const vetor = "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H";
  assert.equal(notaCvss3(vetor), 9.8);
  assert.equal(notaCvss3("CVSS:3.1/AV:N/AC:L/PR:L/UI:N/S:C/C:L/I:L/A:N"), 6.4);
  assert.equal(notaCvss3("CVSS:4.0/AV:N"), null);
  const r = await roda({ dados: subida, urgentes: pedirUrgente(), f: fontes({ datas: { "foo@1.2.4": ha(1) }, avisos: { [GHSA]: osv({ rotulo: "MODERATE", vetor }) } }) });
  assert.equal(estado(r).estado, "urgente");
});

test("aviso que cita outro pacote, ou outro ecossistema, reprova", async () => {
  for (const bruto of [osv({ pacote: "outro" }), osv({ eco: "PyPI" })]) {
    const r = await roda({ dados: subida, urgentes: pedirUrgente(), f: fontes({ datas: { "foo@1.2.4": ha(1) }, avisos: { [GHSA]: bruto } }) });
    assert.equal(estado(r).estado, "reprovada");
    assert.match(estado(r).motivo, /não cita foo/);
  }
});

test("aviso retirado reprova", async () => {
  const r = await roda({ dados: subida, urgentes: pedirUrgente(), f: fontes({ datas: { "foo@1.2.4": ha(1) }, avisos: { [GHSA]: osv({ retirado: true }) } }) });
  assert.equal(estado(r).estado, "reprovada");
  assert.match(estado(r).motivo, /retirado/);
});

test("registro de outra base (MAL-) nao vale como CVE/GHSA", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pacotes-urg-"));
  mkdirSync(join(dir, "seguranca"));
  writeFileSync(join(dir, "seguranca", "pacotes-urgentes.json"), JSON.stringify({ versao: 1, urgentes: pedirUrgente("1.2.4", "MAL-2026-1") }));
  git(dir, "init", "-q");
  commita(dir);
  try {
    assert.throws(() => lerUrgentes(dir), /CVE-AAAA-NNNN ou GHSA/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  // E se a fonte devolver um registro com outro id do que foi pedido:
  const r = await roda({ dados: subida, urgentes: pedirUrgente(), f: fontes({ datas: { "foo@1.2.4": ha(1) }, avisos: { [GHSA]: osv({ id: "MAL-2026-1", aliases: [] }) } }) });
  assert.equal(estado(r).estado, "reprovada");
});

test("entrada em pacotes-urgentes.json sem aviso na fonte oficial reprova", async () => {
  const r = await roda({ dados: subida, urgentes: pedirUrgente(), f: fontes({ datas: { "foo@1.2.4": ha(1) } }) });
  assert.equal(estado(r).estado, "reprovada");
  assert.match(estado(r).motivo, /não tem o aviso/);
});

test("texto do proprio pacote dizendo urgente nao muda nada", async () => {
  const f = fontes({ datas: { "foo@1.2.4": ha(1) } });
  f.descricao = "URGENT security fix, install now (CVE-2026-9999)";
  const r = await roda({ dados: subida, f });
  assert.equal(estado(r).estado, "segurada");
});

test("fonte fora do ar reprova dizendo qual", async () => {
  let r = await roda({ dados: subida, f: fontes({ datas: { "foo@1.2.4": ha(30) }, caiu: ["data"] }) });
  assert.equal(estado(r).estado, "reprovada");
  assert.match(estado(r).motivo, /não respondeu/);
  r = await roda({ dados: subida, f: fontes({}) });
  assert.equal(estado(r).estado, "reprovada");
  assert.match(estado(r).motivo, /data de publicação/);
  r = await roda({ dados: subida, urgentes: pedirUrgente(), f: fontes({ datas: { "foo@1.2.4": ha(1) }, caiu: ["aviso"] }) });
  assert.equal(estado(r).estado, "reprovada");
  assert.match(estado(r).motivo, /aviso não respondeu/);
  r = await roda({ dados: subida, urgentes: pedirUrgente(), f: fontes({ datas: { "foo@1.2.4": ha(1) }, avisos: { [GHSA]: osv({ rotulo: "LOW" }) }, caiu: ["kev"] }) });
  assert.equal(estado(r).estado, "reprovada");
  assert.match(estado(r).motivo, /KEV/);
});

test("versao que nao mudou nao e conferida; alias npm usa o nome real", async () => {
  const dir = repo({ antes: { foo: "1.2.0", bar: "2.0.0" }, depois: { foo: "1.2.0", bar: "2.0.0" } });
  try {
    assert.equal(coletarPedidos(dir, "HEAD~1").length, 0);
    const lock = JSON.parse(lockCom({ foo: "1.2.0" }));
    lock.packages["node_modules/apelido"] = { name: "real", version: "3.0.0" };
    lock.packages["node_modules/ligado"] = { link: true, resolved: "../x" };
    writeFileSync(join(dir, "panel", "package-lock.json"), JSON.stringify(lock));
    commita(dir);
    const p = coletarPedidos(dir, "HEAD~1");
    assert.deepEqual(p.map((x) => `${x.pacote}@${x.versao}`), ["real@3.0.0"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("pino do Containerfile trocado e conferido (npm, node, gh e Python)", async () => {
  const antes = cf({ pinos: { CLAUDE_CODE_VERSAO: "2.1.296", NODE_VERSAO: "22.23.4", GH_VERSAO: "2.80.0" } });
  const depois = cf({ pinos: { CLAUDE_CODE_VERSAO: "2.1.300", NODE_VERSAO: "22.23.5", GH_VERSAO: "2.81.0" } });
  const dir = repo({ containerAntes: antes, containerDepois: depois, reqAntes: req(["requests", "2.34.2"], ["numpy", "2.5.4"]), reqDepois: req(["requests", "2.34.3"], ["numpy", "2.5.4"]) });
  try {
    const p = coletarPedidos(dir, "HEAD~1");
    assert.deepEqual(p.map((x) => `${x.eco}:${x.pacote}@${x.versao}`).sort(), [
      "PyPI:requests@2.34.3", "gh:cli/cli@2.81.0", "node:node@22.23.5", "npm:@anthropic-ai/claude-code@2.1.300",
    ]);
    const datas = { "@anthropic-ai/claude-code@2.1.300": ha(8), "node@22.23.5": ha(2), "cli/cli@2.81.0": ha(9), "requests@2.34.3": ha(3) };
    const r = await conferir(p, { fontes: fontes({ datas }), agora: AGORA });
    const por = Object.fromEntries(r.map((x) => [x.pedido.pacote, x.estado]));
    assert.deepEqual(por, { "@anthropic-ai/claude-code": "ok", node: "segurada", "cli/cli": "ok", requests: "segurada" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Node: urgente confere a linha corrigida no indice do security-wg", async () => {
  const dados = { containerAntes: cf({ pinos: { NODE_VERSAO: "22.23.4" } }), containerDepois: cf({ pinos: { NODE_VERSAO: "22.23.5" } }) };
  const aviso = { cve: ["CVE-2026-5555"], severity: "high", vulnerable: "22.x || 24.x", patched: "^22.23.5 || ^24.22.1" };
  const urg = [{ ecossistema: "node", pacote: "node", versao: "22.23.5", aviso: "CVE-2026-5555" }];
  const datas = { "node@22.23.5": ha(1) };
  let r = await roda({ dados, urgentes: urg, f: fontes({ datas, avisos: { "CVE-2026-5555": aviso } }) });
  assert.equal(estado(r, "node").estado, "urgente");
  r = await roda({ dados, urgentes: urg, f: fontes({ datas, avisos: { "CVE-2026-5555": { ...aviso, severity: "medium" } } }) });
  assert.equal(estado(r, "node").estado, "reprovada");
  r = await roda({ dados, urgentes: urg, f: fontes({ datas, avisos: { "CVE-2026-5555": { ...aviso, patched: "^22.23.4" } } }) });
  assert.equal(estado(r, "node").estado, "reprovada");
});

test("decidir e pura: sem data, reprova sem tocar em fonte nenhuma", () => {
  const pedido = { eco: "npm", pacote: "foo", versao: "1", anteriores: [] };
  assert.equal(decidir({ pedido, agora: AGORA, publicadoEm: null }).estado, "reprovada");
  assert.equal(decidir({ pedido, agora: AGORA, publicadoEm: ha(0, 1) }).estado, "segurada");
});

test("linha de comando: base ausente da erro, e sem mudanca sai 0", () => {
  let r = spawnSync("node", [SCRIPT], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Uso:/);
  r = spawnSync("node", [SCRIPT, "--base", "--exec=x"], { encoding: "utf8" });
  assert.equal(r.status, 2);
  const dir = repo({ antes: { foo: "1.2.0" } });
  try {
    r = spawnSync("node", [SCRIPT, "--base", "HEAD~1"], { encoding: "utf8", cwd: dir });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Nenhuma versão nova/);
    r = spawnSync("node", [SCRIPT, "--base", "nao-existe"], { encoding: "utf8", cwd: dir });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /não achei a base/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Tarball do lock: o npm instala o que esta em `resolved`, entao a data so vale se ele for o oficial.
const antigas = { "foo@1.2.4": ha(30) };
const reprovaLock = async (ajuste, esperaMotivo) => {
  const r = await roda({ dados: { ...subida, ajustesDepois: { foo: ajuste } }, f: fontes({ datas: antigas }) });
  assert.equal(estado(r).estado, "reprovada", JSON.stringify(ajuste));
  assert.match(estado(r).motivo, esperaMotivo);
};

test("lock: tarball de outro host, de git, de outro nome, sem resolved ou sem integrity reprova", async () => {
  await reprovaLock({ resolved: "https://exemplo.invalido/foo/-/foo-1.2.4.tgz" }, /outro host/);
  await reprovaLock({ resolved: "git+ssh://git@github.com/x/foo.git#abc123" }, /tarball de git/);
  await reprovaLock({ resolved: "https://registry.npmjs.org/outro/-/outro-1.2.4.tgz" }, /esperado para foo@1.2.4/);
  await reprovaLock({ resolved: "https://registry.npmjs.org/foo/-/foo-1.2.4.tgz?x=1" }, /esperado/);
  await reprovaLock({ resolved: undefined }, /não tem `resolved`/);
  await reprovaLock({ integrity: undefined }, /integrity/);
  await reprovaLock({ integrity: "sha1-abcdef=" }, /integrity/);
});

test("lock: entrada correta passa", async () => {
  const r = await roda({ dados: subida, f: fontes({ datas: antigas }) });
  assert.equal(estado(r).estado, "ok");
});

// inBundle: todo `resolved` presente e conferido; a ausencia so vale com um pacote pai que declara bundleDependencies.
async function comEmbutido({ pai, filho }) {
  const dir = repo({ antes: {} });
  try {
    const lock = JSON.parse(lockCom({}));
    lock.packages["node_modules/pai"] = { ...entradaOk("pai", "1.0.0"), ...pai };
    lock.packages["node_modules/pai/node_modules/filho"] = { version: "2.0.0", inBundle: true, ...filho };
    writeFileSync(join(dir, "panel", "package-lock.json"), JSON.stringify(lock));
    commita(dir);
    const r = await conferir(coletarPedidos(dir, "HEAD~1"), { fontes: fontes({ datas: { "pai@1.0.0": ha(30), "filho@2.0.0": ha(30) } }), agora: AGORA });
    return estado(r, "filho");
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("lock inBundle: sem resolved passa so se o pai declara bundleDependencies", async () => {
  assert.equal((await comEmbutido({ pai: { bundleDependencies: ["filho"] }, filho: {} })).estado, "ok");
  let r = await comEmbutido({ pai: {}, filho: {} });
  assert.equal(r.estado, "reprovada");
  assert.match(r.motivo, /nenhum pacote pai do lock a declara/);
  r = await comEmbutido({ pai: { bundleDependencies: ["outro"] }, filho: {} });
  assert.equal(r.estado, "reprovada");
});

test("lock inBundle: resolved presente e conferido mesmo com o pai declarando", async () => {
  const pai = { bundleDependencies: ["filho"] };
  const externo = await comEmbutido({ pai, filho: { resolved: "https://exemplo.invalido/filho/-/filho-2.0.0.tgz", integrity: INTEGRIDADE } });
  assert.equal(externo.estado, "reprovada");
  assert.match(externo.motivo, /outro host/);
  const semIntegridade = await comEmbutido({ pai, filho: { resolved: "https://registry.npmjs.org/filho/-/filho-2.0.0.tgz" } });
  assert.equal(semIntegridade.estado, "reprovada");
  const certo = await comEmbutido({ pai, filho: { resolved: "https://registry.npmjs.org/filho/-/filho-2.0.0.tgz", integrity: INTEGRIDADE } });
  assert.equal(certo.estado, "ok");
});

test("lock inBundle: entrada de topo que diz inBundle, sem pai, reprova", async () => {
  const r = await roda({ dados: { ...subida, ajustesDepois: { foo: { resolved: undefined, integrity: undefined, inBundle: true } } }, f: fontes({ datas: antigas }) });
  assert.equal(estado(r).estado, "reprovada");
});

test("lock: alias e pacote com escopo usam o nome real na URL oficial", async () => {
  const dir = repo({ antes: {} });
  try {
    const lock = JSON.parse(lockCom({}));
    lock.packages["node_modules/apelido"] = { name: "real", ...entradaOk("real", "3.0.0") };
    lock.packages["node_modules/@esc/pac"] = entradaOk("@esc/pac", "1.0.0");
    lock.packages["node_modules/falso"] = { name: "real", ...entradaOk("falso", "3.0.1") };
    writeFileSync(join(dir, "panel", "package-lock.json"), JSON.stringify(lock));
    commita(dir);
    const r = await conferir(coletarPedidos(dir, "HEAD~1"), { fontes: fontes({ datas: { "real@3.0.0": ha(30), "@esc/pac@1.0.0": ha(30), "real@3.0.1": ha(30) } }), agora: AGORA });
    const por = Object.fromEntries(r.map((x) => [`${x.pedido.pacote}@${x.pedido.versao}`, x.estado]));
    assert.deepEqual(por, { "real@3.0.0": "ok", "@esc/pac@1.0.0": "ok", "real@3.0.1": "reprovada" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("lock: mesma versao da base com resolved ou integrity trocado reprova", async () => {
  const dados = { antes: { foo: "1.2.4" }, depois: { foo: "1.2.4" } };
  for (const ajuste of [{ integrity: `sha512-${"B".repeat(86)}==` }, { resolved: "https://registry.npmjs.org/foo/-/foo-1.2.4.tgz#x" }]) {
    const r = await roda({ dados: { ...dados, ajustesDepois: { foo: ajuste } }, f: fontes({ datas: antigas }) });
    assert.equal(estado(r).estado, "reprovada");
    assert.match(estado(r).motivo, /conteúdo da mesma versão mudou/);
  }
  const r = await roda({ dados, f: fontes({ datas: antigas }) });
  assert.equal(r.length, 0);
});

test("PyPI: vale a data do arquivo MAIS NOVO da versao", async () => {
  const original = globalThis.fetch;
  const corpo = { urls: [{ upload_time_iso_8601: ha(30).toISOString() }, { upload_time_iso_8601: ha(2).toISOString() }] };
  globalThis.fetch = async (url) => ({ ok: true, status: 200, url: String(url), body: [Buffer.from(JSON.stringify(corpo))] });
  try {
    const data = await fontesReais({}).publicadoEm({ eco: "PyPI", pacote: "requests", versao: "2.34.3" });
    assert.equal(data.getTime(), ha(2).getTime());
  } finally { globalThis.fetch = original; }
});

// ---------------------------------------------------------------------------
// Pre-lancamento nunca passa pela via urgente
// ---------------------------------------------------------------------------

test("comparador: PEP 440 e SemVer de verdade (2.0rc1 nao e igual a 2.0)", () => {
  assert.equal(compararVersoes("2.0rc1", "2.0", "PyPI"), -1);
  assert.equal(compararVersoes("2.0", "2.0rc1", "PyPI"), 1);
  assert.equal(compararVersoes("2.0.dev1", "2.0a1", "PyPI"), -1);
  assert.equal(compararVersoes("2.0.post1", "2.0", "PyPI"), 1);
  assert.equal(compararVersoes("1.0", "1.0.0", "PyPI"), 0);
  assert.equal(compararVersoes("1.2.4", "1.2.10", "PyPI"), -1);
  assert.equal(compararVersoes("1.0.0-rc.1", "1.0.0"), -1);
  assert.equal(compararVersoes("1.0.0-alpha", "1.0.0-alpha.1"), -1);
  assert.equal(compararVersoes("1.0.0-alpha.1", "1.0.0-beta"), -1);
  assert.equal(compararVersoes("1.2.4", "1.2.4"), 0);
  assert.throws(() => compararVersoes("banana", "1.0.0"), /SemVer/);
  assert.throws(() => compararVersoes("banana", "1.0", "PyPI"), /PEP 440/);
});

test("ehPreLancamento: npm com sufixo, PyPI com a, b, rc ou dev", () => {
  for (const [eco, v] of [["npm", "1.0.0-beta.1"], ["npm", "2.0.0-rc.1"], ["PyPI", "2.0rc1"], ["PyPI", "2.0a1"], ["PyPI", "2.0b2"], ["PyPI", "2.0.dev3"], ["npm", "banana"]]) {
    assert.equal(ehPreLancamento(eco, v), true, `${eco} ${v}`);
  }
  for (const [eco, v] of [["npm", "1.0.0"], ["PyPI", "2.0"], ["PyPI", "2.0.post1"], ["PyPI", "2026.11.23"], ["PyPI", "1.0+local"], ["node", "22.24.0"]]) {
    assert.equal(ehPreLancamento(eco, v), false, `${eco} ${v}`);
  }
});

test("urgencia: PyPI 2.0rc1 contra aviso corrigido em 2.0 reprova (nao e igual)", async () => {
  const dados = { reqAntes: req(["foo", "1.9"], ["numpy", "2.5.4"]), reqDepois: req(["foo", "2.0rc1"], ["numpy", "2.5.4"]) };
  const aviso = osv({ pacote: "foo", eco: "PyPI", fixed: "2.0", introduced: "0" });
  aviso.affected[0].ranges[0].type = "ECOSYSTEM";
  const urg = [{ ecossistema: "PyPI", pacote: "foo", versao: "2.0rc1", aviso: GHSA }];
  const r = await roda({ dados, urgentes: urg, f: fontes({ datas: { "foo@2.0rc1": ha(1) }, avisos: { [GHSA]: aviso } }) });
  assert.equal(estado(r, "foo").estado, "reprovada");
  assert.match(estado(r, "foo").motivo, /pré-lançamento/);
});

test("urgencia: npm 1.2.4-rc.1 contra aviso corrigido em 1.2.4 reprova", async () => {
  const dados = { antes: { foo: "1.2.0" }, depois: { foo: "1.2.4-rc.1" } };
  const r = await roda({ dados, urgentes: pedirUrgente("1.2.4-rc.1"), f: fontes({ datas: { "foo@1.2.4-rc.1": ha(1) }, avisos: { [GHSA]: osv({ fixed: "1.2.4" }) } }) });
  assert.equal(estado(r).estado, "reprovada");
  assert.match(estado(r).motivo, /pré-lançamento/);
});

test("urgencia: aviso cuja versao corrigida e pre-lancamento tambem reprova", async () => {
  // o pedido da versao final e valido; o que e pre-lancamento e a versao que o aviso diz que corrige
  const r = decidir({
    pedido: { eco: "npm", pacote: "foo", versao: "1.2.4", anteriores: ["1.2.0"] }, agora: AGORA, publicadoEm: ha(1),
    urgente: { versao: "1.2.4", aviso: GHSA }, aviso: { bruto: osv({ fixed: "1.2.4-rc.1" }), erro: null }, kev: new Set(),
  });
  assert.equal(r.estado, "reprovada");
});

test("urgencia: pre-lancamento com 7 dias ou mais passa pela via comum", async () => {
  const dados = { antes: { foo: "1.2.0" }, depois: { foo: "1.3.0-beta.1" } };
  const r = await roda({ dados, f: fontes({ datas: { "foo@1.3.0-beta.1": ha(30) } }) });
  assert.equal(estado(r).estado, "ok");
});

// ---------------------------------------------------------------------------
// Pinos obrigatorios e digest da imagem base
// ---------------------------------------------------------------------------

const quebra = (dados, esperado) => {
  const dir = repo(dados);
  try { assert.throws(() => coletarPedidos(dir, "HEAD~1"), esperado); } finally { rmSync(dir, { recursive: true, force: true }); }
};

test("pinos: pino obrigatorio que sumiu ou nao da para ler derruba a coleta com mensagem", () => {
  quebra({ containerDepois: cf({ sem: ["NODE_VERSAO"] }) }, /pino NODE_VERSAO não está/);
  quebra({ containerDepois: cf({ pinos: { GH_VERSAO: "${OUTRA}" } }) }, /ARG GH_VERSAO tem um valor/);
  quebra({ reqDepois: "" }, /está vazio/);
});

test("pinos: aspas simples e duplas nos ARG sao lidas; o Python vem do arquivo de requisitos", () => {
  const depois = cf().replace("ARG NODE_VERSAO=22.24.0", 'ARG NODE_VERSAO="22.24.1"').replace("ARG GH_VERSAO=2.107.0", "ARG GH_VERSAO='2.107.1'");
  const dir = repo({ containerAntes: cf(), containerDepois: depois, reqAntes: req(["requests", "2.34.2"]), reqDepois: req(["requests", "2.34.3"], ["numpy", "2.5.4"]) });
  try {
    const p = coletarPedidos(dir, "HEAD~1").map((x) => `${x.eco}:${x.pacote}@${x.versao}`).sort();
    assert.deepEqual(p, ["PyPI:numpy@2.5.4", "PyPI:requests@2.34.3", "gh:cli/cli@2.107.1", "node:node@22.24.1"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("pinos: a base sem os pinos (PR que os introduz) nao quebra, e o do PR sempre e exigido", () => {
  const dir = repo({ containerAntes: "FROM ubuntu\n", containerDepois: cf() });
  try {
    const p = coletarPedidos(dir, "HEAD~1");
    assert.ok(p.some((x) => x.eco === "digest"));
    assert.ok(p.some((x) => x.pacote === "node"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("digest: troca do FROM vira pedido de verificacao; mesmo digest nao; FROM sem digest ou diferentes entre si derrubam", () => {
  const novo = "b".repeat(64);
  let dir = repo({ containerAntes: cf(), containerDepois: cf({ digest: novo }) });
  try {
    const p = coletarPedidos(dir, "HEAD~1");
    assert.deepEqual(p.map((x) => `${x.eco}:${x.pacote}@${x.versao}`), [`digest:ubuntu:24.04@${novo}`]);
    assert.deepEqual(p[0].anteriores, [DIGEST]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  dir = repo({ containerAntes: cf(), containerDepois: cf() });
  try { assert.equal(coletarPedidos(dir, "HEAD~1").length, 0); } finally { rmSync(dir, { recursive: true, force: true }); }
  quebra({ containerDepois: cf({ digest2: "c".repeat(64) }) }, /digests \(ou tags\) diferentes/);
  quebra({ containerDepois: cf().replace(`@sha256:${DIGEST} AS runner-build`, " AS runner-build") }, /nem está fixado por digest/);
  quebra({ containerDepois: "ARG X=1\n" }, /pino CLAUDE_CODE_VERSAO não está/);
});

// Formato do repo-info: o índice da tag vem antes das seções "### " de cada plataforma.
const indice = (d, plataformas = ["amd64", "arm64 variant v8"], porPlataforma = "f".repeat(64)) =>
  `## \`ubuntu:24.04\`\n\n$ docker pull ubuntu@sha256:${d}\n\n-\tPlatforms: 2\n${plataformas.map((p) => `\t-\tlinux; ${p}\n`).join("")}\n### \`ubuntu:24.04\` - linux; amd64\n\n$ docker pull ubuntu@sha256:${porPlataforma}\n`;

test("digest: o de uma plataforma só, ou índice sem arm64, não vale", async () => {
  const sha = "1".padStart(40, "0");
  const commits = [{ sha, commit: { committer: { date: ha(20).toISOString() } } }];
  const com = (texto) => ({ listarCommits: async () => commits, lerArquivo: async () => texto });
  const pedido = { pacote: "ubuntu:24.04", versao: DIGEST };
  await assert.rejects(dataDoDigest(pedido, com(indice("d".repeat(64), undefined, DIGEST))), /uma plataforma só não serve/);
  await assert.rejects(dataDoDigest(pedido, com(indice(DIGEST, ["amd64"]))), /não achei/);
  assert.equal((await dataDoDigest(pedido, com(indice(DIGEST)))).getTime(), ha(20).getTime());
});

test("digest: a idade vem do commit do repo-info que trouxe o digest; sem achar, segura", async () => {
  const sha = (n) => String(n).padStart(40, "0");
  const commits = [
    { sha: sha(1), commit: { committer: { date: ha(1).toISOString() } } },   // mais novo: ja tem outro digest
    { sha: sha(2), commit: { committer: { date: ha(3).toISOString() } } },   // tem o digest
    { sha: sha(3), commit: { committer: { date: ha(20).toISOString() } } },  // tem o digest: foi este que o trouxe
    { sha: sha(4), commit: { committer: { date: ha(40).toISOString() } } },  // digest antigo
  ];
  const conteudos = { [sha(1)]: indice("d".repeat(64)), [sha(2)]: indice(DIGEST), [sha(3)]: indice(DIGEST), [sha(4)]: indice("e".repeat(64)) };
  const chamadas = [];
  const f = {
    listarCommits: async (caminho) => { chamadas.push(caminho); return commits; },
    lerArquivo: async (s) => conteudos[s] ?? null,
  };
  const data = await dataDoDigest({ pacote: "ubuntu:24.04", versao: DIGEST }, f);
  assert.equal(data.getTime(), ha(20).getTime());
  assert.deepEqual(chamadas, ["repos/ubuntu/remote/24.04.md"]);
  await assert.rejects(dataDoDigest({ pacote: "ubuntu:24.04", versao: "f".repeat(64) }, f), /não achei/);
  // pela decisao: digest com 20 dias passa; sem data fica SEGURADO (nao aprovado)
  const pedido = { eco: "digest", pacote: "ubuntu:24.04", versao: DIGEST, anteriores: [] };
  assert.equal(decidir({ pedido, agora: AGORA, publicadoEm: data }).estado, "ok");
  assert.equal(decidir({ pedido, agora: AGORA, publicadoEm: ha(2) }).estado, "segurada");
  assert.equal(decidir({ pedido, agora: AGORA, publicadoEm: null, erroData: "nao achei" }).estado, "segurada");
});

test("digest: um digest recente e segurado pela conferencia completa", async () => {
  const novo = "b".repeat(64);
  const dir = repo({ containerAntes: cf(), containerDepois: cf({ digest: novo }) });
  try {
    const f = { async publicadoEm(p) { return p.eco === "digest" ? ha(2) : null; }, async aviso() { return null; }, async kev() { return new Set(); } };
    const r = await conferir(coletarPedidos(dir, "HEAD~1"), { fontes: f, agora: AGORA });
    assert.equal(r[0].estado, "segurada");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// O verificador roda de fora do repositorio (o CI usa o da revisao base)
// ---------------------------------------------------------------------------

test("linha de comando: o script copiado para outra pasta le o repositorio do diretorio atual", () => {
  const fora = mkdtempSync(join(tmpdir(), "verificador-fora-"));
  const dir = repo({ antes: { foo: "1.2.0" } });
  try {
    const copia = join(fora, "conferir-idade-pacotes.mjs");
    writeFileSync(copia, readFileSync(SCRIPT));
    const r = spawnSync("node", [copia, "--base", "HEAD~1"], { encoding: "utf8", cwd: dir });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Nenhuma versão nova/);
  } finally { rmSync(dir, { recursive: true, force: true }); rmSync(fora, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// Rodada 2: shrinkwrap, FROM, requisitos do pip, base ilegivel
// ---------------------------------------------------------------------------

test("shrinkwrap: npm-shrinkwrap.json em qualquer projeto reprova (o npm o prefere ao lock)", () => {
  quebra({ extras: { "panel/npm-shrinkwrap.json": "{}" } }, /npm-shrinkwrap\.json.*precedência/);
  quebra({ extras: { "npm-shrinkwrap.json": "{}" } }, /precedência/);
});

test("FROM: so estagio ja declarado dispensa o digest (caixa, --platform e ARG)", () => {
  const dois = (cabeca) => cf().replace("FROM base AS final\n", cabeca);
  quebra({ containerDepois: dois("FROM ubuntu AS final\n") }, /não é um estágio já declarado/);
  quebra({ containerDepois: dois("FROM final2 AS final\n") }, /não é um estágio já declarado/);
  quebra({ containerDepois: dois("FROM docker.io/library/ubuntu:24.04 AS final\n") }, /não é um estágio já declarado/);
  quebra({ containerDepois: dois("FROM --platform=linux/amd64 ubuntu:24.04 AS final\n") }, /não é um estágio já declarado/);
  quebra({ containerDepois: dois("FROM ${BASE} AS final\n") }, /usa variável/);
  quebra({ containerDepois: dois("FROM final AS x\nFROM Base AS y2\nFROM ubuntu\n") }, /não é um estágio já declarado/);
  // referencia a um nome que so e declarado DEPOIS tambem reprova
  quebra({ containerDepois: dois("FROM depois AS a1\nFROM base AS depois\n") }, /não é um estágio já declarado/);
  const bom = (cab) => { const d = repo({ containerAntes: cf(), containerDepois: dois(cab) }); try { return coletarPedidos(d, "HEAD~1").length; } finally { rmSync(d, { recursive: true, force: true }); } };
  assert.equal(bom("from BASE as final\n"), 0);
  assert.equal(bom(`FROM --platform=linux/amd64 docker.io/library/ubuntu:24.04@sha256:${DIGEST} AS final\n`), 0);
});

test("pip: requisitos vem de arquivo; pip install direto, requisito sem versao fixa ou arquivo ausente reprovam", () => {
  quebra({ containerDepois: cf({ extra: "RUN pip install requests\n" }) }, /instala um pacote direto/);
  quebra({ containerDepois: cf({ extra: "RUN /opt/venv/bin/pip3 install --upgrade 'foo==1.0'\n" }) }, /direto/);
  quebra({ containerDepois: cf({ extra: "RUN pip install -r /outra/pasta/req.txt\n" }) }, /usa um arquivo que não é \/tmp/);
  quebra({ containerDepois: cf({ extra: "RUN pip install --no-cache-dir\n" }) }, /não usa -r/);
  quebra({ containerDepois: cf({ extra: "RUN pip install -r /tmp/nao-existe.txt\n" }) }, /nao-existe\.txt, que não existe/);
  quebra({ reqDepois: req(["requests", "2.34.2"]) + "numpy\n" }, /requisitos-pip\.txt, linha 2: não está no formato nome==versão/);
  quebra({ reqDepois: "requests>=2.0\n" }, /linha 1: não está no formato nome==versão/);
  quebra({ reqDepois: req(["requests", "2.34.2"]) + "-e git+https://exemplo.invalido/x.git\n" }, /linha 2: não está no formato/);
  // comentario que fala de pip install nao conta
  const dir = repo({ containerAntes: cf(), containerDepois: "# o agente usa \"pip install\" normal\n" + cf() });
  try { assert.equal(coletarPedidos(dir, "HEAD~1").length, 0); } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("base: erro do git ao ler a base nao vira 'arquivo ausente'", () => {
  const dir = repo({ antes: { foo: "1.2.0" } });
  try {
    // objeto da base corrompido: ls-tree acha o arquivo, mas o git nao consegue le-lo
    const hash = git(dir, "rev-parse", "HEAD:container/Containerfile").trim();
    rmSync(join(dir, ".git", "objects", hash.slice(0, 2), hash.slice(2)), { force: true });
    assert.throws(() => coletarPedidos(dir, "HEAD~1"), /./);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// Rodada 3: a arvore do PR so se le por blobs do git; o erro mostra caminho e linha, nunca o conteudo
// ---------------------------------------------------------------------------

const SEGREDO = "TOKEN-SECRETO-DO-RUNNER-123";

function comLink(alvo, caminhoLink) {
  const dir = repo({ antes: { foo: "1.2.0" } });
  const fora = mkdtempSync(join(tmpdir(), "alvo-fora-"));
  writeFileSync(join(fora, "conf"), `${SEGREDO}\nrequests==1.0\n`);
  rmSync(join(dir, caminhoLink), { force: true });
  symlinkSync(join(fora, "conf"), join(dir, caminhoLink));
  commita(dir);
  return { dir, fora };
}

for (const caminho of ["panel/package-lock.json", "container/requisitos-pip.txt", "container/Containerfile"]) {
  test(`B: ${caminho} como link simbolico no PR reprova e nao vaza o conteudo do destino`, () => {
    const { dir, fora } = comLink(SEGREDO, caminho);
    try {
      assert.throws(() => coletarPedidos(dir, "HEAD~1"), (e) => /link simbólico/.test(e.message) && e.message.includes(caminho) && !e.message.includes(SEGREDO));
    } finally { rmSync(dir, { recursive: true, force: true }); rmSync(fora, { recursive: true, force: true }); }
  });
}

test("B: pacotes-urgentes.json como link simbolico reprova sem vazar o destino", () => {
  const dir = repo({ antes: {}, extras: { "seguranca/pacotes-urgentes.json": "{}" } });
  const fora = mkdtempSync(join(tmpdir(), "alvo-fora-"));
  writeFileSync(join(fora, "conf"), SEGREDO);
  try {
    rmSync(join(dir, "seguranca", "pacotes-urgentes.json"));
    symlinkSync(join(fora, "conf"), join(dir, "seguranca", "pacotes-urgentes.json"));
    commita(dir);
    assert.throws(() => lerUrgentes(dir), (e) => /link simbólico/.test(e.message) && !e.message.includes(SEGREDO));
  } finally { rmSync(dir, { recursive: true, force: true }); rmSync(fora, { recursive: true, force: true }); }
});

test("B: submodulo (gitlink) no lugar de arquivo lido reprova", () => {
  const dir = repo({ antes: { foo: "1.2.0" } });
  try {
    git(dir, "update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},panel/package-lock.json`);
    git(dir, "commit", "-q", "-m", "submodulo");
    assert.throws(() => coletarPedidos(dir, "HEAD~1"), /panel\/package-lock\.json é um submódulo/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("B: erro de formato mostra o caminho e a linha, nunca o texto da linha", () => {
  quebra({ reqDepois: req(["requests", "2.34.2"]) + `${SEGREDO}\n` }, (e) => /requisitos-pip\.txt, linha 2/.test(e.message) && !e.message.includes(SEGREDO));
  quebra({ extras: { "panel/package-lock.json": `{${SEGREDO}` } }, (e) => /package-lock\.json não é um JSON válido/.test(e.message) && !e.message.includes(SEGREDO));
  quebra({ extras: { "panel/package-lock.json": JSON.stringify({ lockfileVersion: SEGREDO, packages: {} }) } }, (e) => /lockfileVersion 2 ou 3/.test(e.message) && !e.message.includes(SEGREDO));
  quebra({ containerDepois: cf({ extra: `RUN pip install ${SEGREDO}\n` }) }, (e) => /linha \d+: o pip install instala um pacote direto/.test(e.message) && !e.message.includes(SEGREDO));
  quebra({ containerDepois: cf({ pinos: { GH_VERSAO: `${SEGREDO}$` } }) }, (e) => /linha \d+: o ARG GH_VERSAO/.test(e.message) && !e.message.includes(SEGREDO));
  quebra({ containerDepois: cf().replace("FROM base AS final", `FROM ${SEGREDO} AS final`) }, (e) => /linha \d+: o FROM não é um estágio/.test(e.message) && !e.message.includes(SEGREDO));
});

test("lockfile sem `packages` reprova no PR, e na base so conta como sem versoes anteriores", () => {
  const legado = { name: "x", version: "1.0.0", lockfileVersion: 2, requires: true, dependencies: { foo: { version: "1.0.0" } } };
  for (const packages of [undefined, {}, [], { "node_modules/foo": entradaOk("foo", "1.0.0") }]) {
    quebra({ extras: { "panel/package-lock.json": JSON.stringify({ ...legado, packages }) } }, (e) => /não tem a lista `packages`/.test(e.message));
  }
  const dir = repo({ antes: {}, extras: { "panel/package-lock.json": JSON.stringify(legado) } });
  try {
    writeFileSync(join(dir, "panel", "package-lock.json"), lockCom({ foo: "1.0.0" }));
    commita(dir);
    assert.deepEqual(coletarPedidos(dir, "HEAD~1").map((p) => [p.pacote, p.versao, p.anteriores]), [["foo", "1.0.0", []]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("B: so o commit do PR vale; mudanca solta no diretorio de trabalho nao entra", () => {
  const dir = repo({ antes: { foo: "1.2.0" }, depois: { foo: "1.2.0" } });
  try {
    writeFileSync(join(dir, "panel", "package-lock.json"), lockCom({ foo: "9.9.9" }));
    writeFileSync(join(dir, "panel", "outro-lock.json"), "x");
    assert.equal(coletarPedidos(dir, "HEAD~1").length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("B: link dentro de node_modules nao e lido nem derruba a conferencia", () => {
  const dir = repo({ antes: { foo: "1.2.0" } });
  try {
    mkdirSync(join(dir, "panel", "node_modules", "x"), { recursive: true });
    symlinkSync("/nao/existe", join(dir, "panel", "node_modules", "x", "package-lock.json"));
    symlinkSync("/nao/existe", join(dir, "panel", "node_modules", "npm-shrinkwrap.json"));
    git(dir, "add", "-f", "-A");
    git(dir, "commit", "-q", "-m", "node_modules");
    assert.equal(coletarPedidos(dir, "HEAD~2").length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("B: blob acima do limite de tamanho reprova sem ler", () => {
  const dir = repo({ antes: { foo: "1.2.0" } });
  try {
    writeFileSync(join(dir, "panel", "package-lock.json"), " ".repeat(17 * 1024 * 1024));
    commita(dir);
    assert.throws(() => coletarPedidos(dir, "HEAD~1"), /panel\/package-lock\.json tem mais de 16 MB/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("B: o modo de linha de comando le o commit atual (HEAD), nao o disco", () => {
  const dir = repo({ antes: { foo: "1.2.0" } });
  try {
    const r = spawnSync("node", [SCRIPT, "--base", "HEAD~1"], { encoding: "utf8", cwd: dir });
    assert.equal(r.status, 0, r.stderr);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// F: o aviso do Node usa `vulnerable` e `patched` do indice oficial
// ---------------------------------------------------------------------------

// [rotulo, base, proposta, vulnerable, patched, esperado, trecho do motivo]
const CASOS_NODE = [
  ["base e proposta dentro das faixas, menor da linha", "22.23.4", "22.23.5", "22.x || 24.x", "^22.23.5 || ^24.22.1", "urgente"],
  ["base fora de vulnerable (outra linha)", "22.23.4", "22.23.5", "24.x || 26.x", "^22.23.5 || ^24.22.1", "reprovada", /não está entre as vulneráveis/],
  ["regressao no meio da serie: base anterior a ela nao precisa da correcao", "22.20.0", "22.23.5", ">=22.23.0 <22.23.5", "^22.23.5", "reprovada", /não está entre as vulneráveis/],
  ["regressao no meio da serie: base dentro da faixa recebe a dispensa", "22.23.1", "22.23.5", ">=22.23.0 <22.23.5", "^22.23.5", "urgente"],
  ["linha 22.23.x: base fora da faixa", "22.22.9", "22.23.5", "22.23.x", "^22.23.5", "reprovada", /não está entre as vulneráveis/],
  ["linha 22.23.x: base dentro", "22.23.0", "22.23.5", "22.23.x", "^22.23.5", "urgente"],
  ["proposta mais nova que a menor corrigida da linha", "22.23.4", "22.23.9", "22.x", "^22.23.5", "reprovada", /menor versão que corrige.*22\.23\.5/],
  ["proposta fora de patched", "22.23.4", "22.23.5", "22.x", "^22.23.6", "reprovada", /não está entre as corrigidas/],
  ["patched em forma de >=: a menor e o piso", "22.23.4", "22.23.5", "22.x", ">= 22.23.5", "urgente"],
  ["patched em forma de >=: versao acima do piso nao e a menor", "22.23.4", "22.24.0", "22.x", ">= 22.23.5", "reprovada", /menor versão que corrige/],
  ["patched exato", "22.23.4", "22.23.5", "22.23.x", "22.23.5", "urgente"],
  ["corrigida so em outra linha: nao serve para a minha", "22.23.4", "24.22.1", "22.x || 24.x", "^22.23.5 || ^24.22.1", "reprovada", /menor versão que corrige/],
  ["vulnerable com limite superior parcial (<= 22)", "22.23.4", "22.23.5", "<= 22", "^22.23.5", "urgente"],
  ["vulnerable ausente", "22.23.4", "22.23.5", undefined, "^22.23.5", "reprovada", /faixa de versões/],
  ["vulnerable que nao sei ler", "22.23.4", "22.23.5", "talvez", "^22.23.5", "reprovada", /faixa de versões/],
  ["patched que nao sei ler", "22.23.4", "22.23.5", "22.x", "banana", "reprovada", /faixa de versões/],
  ["vulnerable do tipo errado (lista)", "22.23.4", "22.23.5", ["22.x"], "^22.23.5", "reprovada", /faixa de versões/],
];

for (const [rotulo, base, proposta, vulnerable, patched, esperado, trecho] of CASOS_NODE) {
  test(`F (Node): ${rotulo}`, async () => {
    const dados = { containerAntes: cf({ pinos: { NODE_VERSAO: base } }), containerDepois: cf({ pinos: { NODE_VERSAO: proposta } }) };
    const aviso = { cve: ["CVE-2026-5555"], severity: "high", patched, ...(vulnerable === undefined ? {} : { vulnerable }) };
    const urg = [{ ecossistema: "node", pacote: "node", versao: proposta, aviso: "CVE-2026-5555" }];
    const r = await roda({ dados, urgentes: urg, f: fontes({ datas: { [`node@${proposta}`]: ha(1) }, avisos: { "CVE-2026-5555": aviso } }) });
    assert.equal(estado(r, "node").estado, esperado, estado(r, "node").motivo);
    if (trecho) assert.match(estado(r, "node").motivo, trecho);
  });
}

test("F: falha ao consultar o aviso ou a data nunca dispensa a espera (npm, PyPI e Node)", async () => {
  for (const [eco, antes, depois, pacote] of [["npm", { foo: "1.2.0" }, { foo: "1.2.4" }, "foo"]]) {
    const r = await roda({ dados: { antes, depois }, urgentes: [{ ecossistema: eco, pacote, versao: "1.2.4", aviso: GHSA }], f: fontes({ datas: { "foo@1.2.4": ha(1) }, caiu: ["aviso"] }) });
    assert.equal(estado(r, pacote).estado, "reprovada");
  }
  const dados = { containerAntes: cf({ pinos: { NODE_VERSAO: "22.23.4" } }), containerDepois: cf({ pinos: { NODE_VERSAO: "22.23.5" } }) };
  const urg = [{ ecossistema: "node", pacote: "node", versao: "22.23.5", aviso: "CVE-2026-5555" }];
  let r = await roda({ dados, urgentes: urg, f: fontes({ datas: { "node@22.23.5": ha(1) }, caiu: ["aviso"] }) });
  assert.equal(estado(r, "node").estado, "reprovada");
  r = await roda({ dados, urgentes: urg, f: fontes({ caiu: ["data"] }) });
  assert.equal(estado(r, "node").estado, "reprovada");
});

test("F: PyPI e npm tambem exigem a MENOR versao que corrige a partir da base", async () => {
  const req2 = (v) => req(["requests", v], ["numpy", "2.5.4"]);
  const dados = (v) => ({ reqAntes: req2("2.30.0"), reqDepois: req2(v) });
  const aviso = osv({ pacote: "requests", eco: "PyPI", fixed: "2.32.0", introduced: "2.0.0" });
  const urg = (v) => [{ ecossistema: "PyPI", pacote: "requests", versao: v, aviso: GHSA }];
  let r = await roda({ dados: dados("2.32.0"), urgentes: urg("2.32.0"), f: fontes({ datas: { "requests@2.32.0": ha(1) }, avisos: { [GHSA]: aviso } }) });
  assert.equal(estado(r, "requests").estado, "urgente");
  r = await roda({ dados: dados("2.34.2"), urgentes: urg("2.34.2"), f: fontes({ datas: { "requests@2.34.2": ha(1) }, avisos: { [GHSA]: aviso } }) });
  assert.equal(estado(r, "requests").estado, "reprovada");
  assert.match(estado(r, "requests").motivo, /menor versão que corrige/);
});

// ---------------------------------------------------------------------------
// C: arquivo de requisitos travado (diretas e transitivas, hashes) e pip no modo estrito
// ---------------------------------------------------------------------------

test("C: linha com hashes em varias linhas continuadas com barra e lida (formato do pip-compile e do uv)", () => {
  const travado = `# cabecalho\nrequests==2.34.3 \\\n    ${H("a")} \\\n    ${H("b")}\nidna==3.22 \\\n    ${H("c")}\n`;
  const dir = repo({ reqAntes: req(["requests", "2.34.2"]), reqDepois: travado });
  try {
    const p = coletarPedidos(dir, "HEAD~1").map((x) => `${x.pacote}@${x.versao}`).sort();
    assert.deepEqual(p, ["idna@3.22", "requests@2.34.3"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("C: requisito sem hash reprova (o arquivo travado precisa do hash de cada pacote)", () => {
  quebra({ reqDepois: "requests==2.34.2\n" }, /linha 1: falta o --hash=sha256/);
  quebra({ reqDepois: req(["requests", "2.34.2"]) + "idna==3.22\n" }, /linha 2: falta o --hash/);
});

test("C: pip install sem --require-hashes, --no-deps ou --only-binary reprova", () => {
  for (const faltando of ["--require-hashes", "--no-deps", "--only-binary=:all:"]) {
    const cfSem = cf().replace(` ${faltando}`, "");
    quebra({ containerDepois: cfSem }, new RegExp(`o pip install precisa de ${faltando.replace(/[\\\-.=:]/g, "\\$&")}`));
  }
});

test("C: transitiva nova nao herda a dispensa da direta: ou tem 7 dias, ou tem aviso proprio", async () => {
  const antes = req(["requests", "2.34.2"]);
  const depois = req(["requests", "2.34.3"], ["idna", "3.22"]);
  const urgentes = [{ ecossistema: "PyPI", pacote: "requests", versao: "2.34.3", aviso: GHSA }];
  const aviso = osv({ pacote: "requests", eco: "PyPI", fixed: "2.34.3", introduced: "2.0.0" });
  const datas = { "requests@2.34.3": ha(1), "idna@3.22": ha(2) };
  let r = await roda({ dados: { reqAntes: antes, reqDepois: depois }, urgentes, f: fontes({ datas, avisos: { [GHSA]: aviso } }) });
  assert.equal(estado(r, "requests").estado, "urgente");
  assert.equal(estado(r, "idna").estado, "segurada", "a transitiva de 2 dias continua segurada");
  // com 7 dias passa; com aviso proprio (entrada propria, aviso que cita o pacote dela) tambem
  r = await roda({ dados: { reqAntes: antes, reqDepois: depois }, urgentes, f: fontes({ datas: { ...datas, "idna@3.22": ha(8) }, avisos: { [GHSA]: aviso } }) });
  assert.equal(estado(r, "idna").estado, "ok");
  const proprio = [...urgentes, { ecossistema: "PyPI", pacote: "idna", versao: "3.22", aviso: "GHSA-wxyz-wxyz-wxyz" }];
  const avisoIdna = osv({ id: "GHSA-wxyz-wxyz-wxyz", pacote: "idna", eco: "PyPI", fixed: "3.22", introduced: "0" });
  r = await roda({ dados: { reqAntes: antes, reqDepois: depois }, urgentes: proprio, f: fontes({ datas, avisos: { [GHSA]: aviso, "GHSA-wxyz-wxyz-wxyz": avisoIdna } }) });
  assert.equal(estado(r, "idna").estado, "urgente");
});

// ---------------------------------------------------------------------------
// Hash novo em versão antiga, GitHub CLI e isenções do npm
// ---------------------------------------------------------------------------

const travadoCom = (v, ...hs) => `requests==${v} ${hs.map(H).join(" ")}\n`;

test("hash acrescentado numa versão igual vira pedido só com o hash novo; a data é a do arquivo", async () => {
  const dados = { reqAntes: travadoCom("2.34.2", "a"), reqDepois: travadoCom("2.34.2", "a", "c") };
  const f = fontes();
  let vistos = null;
  f.publicadoEm = async (p) => { vistos = p.hashes; return ha(1); };
  let r = await roda({ dados, f });
  assert.equal(estado(r, "requests").estado, "segurada");
  assert.deepEqual(vistos, ["c".repeat(64)]);
  // aviso oficial que cita a versão não dispensa o arquivo novo: a correção já estava instalada
  const aviso = osv({ pacote: "requests", eco: "PyPI", fixed: "2.34.2", introduced: "2.0.0" });
  r = await roda({ dados, urgentes: [{ ecossistema: "PyPI", pacote: "requests", versao: "2.34.2", aviso: GHSA }], f: fontes({ datas: { "requests@2.34.2": ha(1) }, avisos: { [GHSA]: aviso } }) });
  assert.equal(estado(r, "requests").estado, "segurada", estado(r, "requests").motivo);
  assert.match(estado(r, "requests").motivo, /não passa pela via urgente/);
  r = await roda({ dados, f: fontes({ datas: { "requests@2.34.2": ha(8) } }) });
  assert.equal(estado(r, "requests").estado, "ok");
});

test("PyPI: a data vale pelos arquivos travados, e hash que o PyPI não tem sempre reprova", async () => {
  const original = globalThis.fetch;
  const arquivo = (c, dias) => ({ digests: { sha256: c.repeat(64) }, upload_time_iso_8601: ha(dias).toISOString() });
  globalThis.fetch = async (url) => ({ ok: true, status: 200, url: String(url), body: [Buffer.from(JSON.stringify({ urls: [arquivo("a", 40), arquivo("b", 30), arquivo("c", 1)] }))] });
  try {
    const f = fontesReais({});
    const p = { eco: "PyPI", pacote: "requests", versao: "2.34.2" };
    assert.equal((await f.publicadoEm({ ...p, hashes: ["a".repeat(64), "b".repeat(64)] })).toISOString(), ha(30).toISOString());
    await assert.rejects(f.publicadoEm({ ...p, hashes: ["d".repeat(64)] }), /não tem, em requests 2.34.2, um arquivo com o hash/);
  } finally { globalThis.fetch = original; }
});

test("GitHub CLI urgente: aviso do módulo Go github.com/cli/cli/v2, na menor versão que corrige", async () => {
  const dados = (v) => ({ containerAntes: cf(), containerDepois: cf({ pinos: { GH_VERSAO: v } }) });
  const aviso = osv({ eco: "Go", pacote: "github.com/cli/cli/v2", fixed: "2.107.1", introduced: "0" });
  const urg = (v) => [{ ecossistema: "gh", pacote: "cli/cli", versao: v, aviso: GHSA }];
  let r = await roda({ dados: dados("2.107.1"), urgentes: urg("2.107.1"), f: fontes({ datas: { "cli/cli@2.107.1": ha(1) }, avisos: { [GHSA]: aviso } }) });
  assert.equal(estado(r, "cli/cli").estado, "urgente", estado(r, "cli/cli").motivo);
  r = await roda({ dados: dados("2.108.0"), urgentes: urg("2.108.0"), f: fontes({ datas: { "cli/cli@2.108.0": ha(1) }, avisos: { [GHSA]: aviso } }) });
  assert.equal(estado(r, "cli/cli").estado, "reprovada");
});

test("hash novo do .deb do GitHub CLI abre conferência, mesmo na mesma versão, e não herda urgência", async () => {
  const dados = { containerAntes: cf(), containerDepois: cf({ pinos: { GH_SHA256_AMD64: "3".repeat(64) } }) };
  let visto = null;
  const f = fontes({ avisos: { [GHSA]: osv({ eco: "Go", pacote: "github.com/cli/cli/v2", fixed: "2.107.0", introduced: "0" }) } });
  f.publicadoEm = async (p) => { visto = p.hashes; return ha(1); };
  const r = await roda({ dados, urgentes: [{ ecossistema: "gh", pacote: "cli/cli", versao: "2.107.0", aviso: GHSA }], f });
  assert.deepEqual(visto, [`amd64:${"3".repeat(64)}`]);
  assert.equal(estado(r, "cli/cli").estado, "segurada", estado(r, "cli/cli").motivo);
  assert.match(estado(r, "cli/cli").motivo, /não passa pela via urgente/);
});

test("GitHub CLI: o hash tem de ser o digest do asset, e a idade é a do arquivo", async () => {
  const original = globalThis.fetch;
  const asset = (arq, c, criado, mudado = criado) => ({ name: `gh_2.107.0_linux_${arq}.deb`, ...(c ? { digest: `sha256:${c.repeat(64)}` } : {}), created_at: ha(criado).toISOString(), updated_at: ha(mudado).toISOString() });
  let assets = [asset("amd64", "1", 40), asset("arm64", "2", 40, 2)];
  let publicada = 39;
  globalThis.fetch = async (url) => ({ ok: true, status: 200, url: String(url), body: [Buffer.from(JSON.stringify({ published_at: ha(publicada).toISOString(), assets }))] });
  try {
    const f = fontesReais({});
    const p = { eco: "gh", pacote: "cli/cli", versao: "2.107.0", hashes: [`amd64:${"1".repeat(64)}`, `arm64:${"2".repeat(64)}`] };
    assert.equal((await f.publicadoEm(p)).toISOString(), ha(2).toISOString());
    publicada = 1;
    assert.equal((await f.publicadoEm(p)).toISOString(), ha(1).toISOString(), "rascunho publicado depois do envio dos arquivos");
    await assert.rejects(f.publicadoEm({ ...p, hashes: [`amd64:${"2".repeat(64)}`] }), /não é o do arquivo oficial/);
    assets = [asset("amd64", null, 40)];
    await assert.rejects(f.publicadoEm({ ...p, hashes: [`amd64:${"1".repeat(64)}`] }), /não informa o digest/);
  } finally { globalThis.fetch = original; }
});

const comIsencoes = (nomes, pinos = {}) => cf({ pinos, extra: `RUN npm install -g ${nomes.map((n) => `--min-release-age-exclude=${n}`).join(" ")} x\n` });
function fontesBin({ datas = {}, avisos = {}, opcionais = {} }) {
  return { ...fontes({ datas, avisos }), async opcionais({ pacote }) { return opcionais[pacote] ?? {}; } };
}

test("binário por plataforma do pino isento tem a idade conferida e só herda a dispensa do principal urgente", async () => {
  const dados = { containerAntes: comIsencoes(["bun", "@oven/bun-linux-x64"]), containerDepois: comIsencoes(["bun", "@oven/bun-linux-x64"], { BUN_VERSAO: "1.4.6" }) };
  const opcionais = { bun: { "@oven/bun-linux-x64": "1.4.6" } };
  const datas = { "bun@1.4.6": ha(10), "@oven/bun-linux-x64@1.4.6": ha(1) };
  let r = await roda({ dados, f: fontesBin({ datas, opcionais }) });
  assert.equal(estado(r, "@oven/bun-linux-x64").estado, "segurada");
  const urg = [{ ecossistema: "npm", pacote: "bun", versao: "1.4.6", aviso: GHSA }];
  r = await roda({ dados, urgentes: urg, f: fontesBin({ datas: { ...datas, "bun@1.4.6": ha(1) }, opcionais, avisos: { [GHSA]: osv({ pacote: "bun", fixed: "1.4.6" }) } }) });
  assert.equal(estado(r, "bun").estado, "urgente", estado(r, "bun").motivo);
  assert.equal(estado(r, "@oven/bun-linux-x64").estado, "urgente");
});

test("alias npm: (binários do Codex) é conferido como versão do próprio pacote", async () => {
  const dados = { containerAntes: cf(), containerDepois: comIsencoes(["@openai/codex"]) };
  const r = await roda({ dados, f: fontesBin({ datas: { "@openai/codex@0.167.1-linux-x64": ha(9) }, opcionais: { "@openai/codex": { "@openai/codex-linux-x64": "npm:@openai/codex@0.167.1-linux-x64" } } }) });
  assert.deepEqual(r.map((x) => `${x.pedido.pacote}@${x.pedido.versao} ${x.estado}`), ["@openai/codex@0.167.1 reprovada", "@openai/codex@0.167.1-linux-x64 ok"]);
});

test("isenção com curinga ou de nome que não foi conferido reprova", async () => {
  quebra({ containerDepois: comIsencoes(["'@oven/*'"]) }, /sem curinga/);
  const r = await roda({ dados: { containerAntes: cf(), containerDepois: comIsencoes(["bun", "left-pad"]) }, f: fontesBin({ datas: { "bun@1.4.5": ha(30) } }) });
  assert.equal(estado(r, "left-pad").estado, "reprovada");
  assert.match(estado(r, "left-pad").motivo, /não foi conferido/);
});

test("lock: integrity e resolved têm de ser os do registro oficial; registro sem o campo reprova", async () => {
  const com = (dist) => ({ ...fontes({ datas: antigas }), dist });
  for (const [dist, motivo] of [
    [async (p) => ({ ...distOk(p), integrity: `sha512-${"B".repeat(86)}==` }), /`integrity` do lock é diferente/],
    [async (p) => ({ ...distOk(p), tarball: "https://registry.npmjs.org/foo/-/outro.tgz" }), /`resolved` do lock é diferente/],
    [async (p) => ({ tarball: distOk(p).tarball }), /não informa/],
    [async () => null, /não informa/],
    [async () => { throw new Error("registro fora"); }, /registro fora/],
  ]) {
    const r = await roda({ dados: subida, f: com(dist) });
    assert.equal(estado(r).estado, "reprovada");
    assert.match(estado(r).motivo, motivo);
  }
});

test("lock: o manifesto do registro traz o dist usado na comparação", async () => {
  const original = globalThis.fetch;
  const corpo = { versions: { "1.2.4": { dist: { integrity: INTEGRIDADE, tarball: entradaOk("foo", "1.2.4").resolved } } } };
  globalThis.fetch = async (url) => ({ ok: true, status: 200, url: String(url), body: [Buffer.from(JSON.stringify(corpo))] });
  try {
    assert.deepEqual(await fontesReais({}).dist({ pacote: "foo", versao: "1.2.4" }), distOk({ pacote: "foo", versao: "1.2.4" }));
  } finally { globalThis.fetch = original; }
});

// A lista de isenções de verdade, lida do Containerfile do repositório.
const ISENTOS_REAIS = [...readFileSync(join(dirname(SCRIPT), "..", "container", "Containerfile"), "utf8").matchAll(/--min-release-age-exclude=(\S+)/g)].map((m) => m[1]);
const bins = (nome, versao, sufixos) => Object.fromEntries(sufixos.map((s) => [`${nome}-${s}`, versao]));
const OPCIONAIS_REAIS = {
  "@anthropic-ai/claude-code": bins("@anthropic-ai/claude-code", PINOS.CLAUDE_CODE_VERSAO, ["linux-x64", "linux-arm64", "linux-x64-musl", "linux-arm64-musl"]),
  "@openai/codex": Object.fromEntries(["x64", "arm64"].map((a) => [`@openai/codex-linux-${a}`, `npm:@openai/codex@0.168.0-linux-${a}`])),
  bun: Object.fromEntries(["x64", "aarch64", "x64-musl", "aarch64-musl"].map((a) => [`@oven/bun-linux-${a}`, PINOS.BUN_VERSAO])),
};

test("isenções reais: trocar só o Codex não reprova as outras CLIs, e a idade é só do que é novo", async () => {
  assert.ok(ISENTOS_REAIS.includes("bun"));
  const dados = { containerAntes: comIsencoes(ISENTOS_REAIS), containerDepois: comIsencoes(ISENTOS_REAIS, { CODEX_VERSAO: "0.168.0" }) };
  const datas = { "@openai/codex@0.168.0": ha(10), "@openai/codex@0.168.0-linux-x64": ha(10), "@openai/codex@0.168.0-linux-arm64": ha(10) };
  const r = await roda({ dados, f: fontesBin({ datas, opcionais: OPCIONAIS_REAIS }) });
  assert.deepEqual(r.filter((x) => x.estado !== "ok").map((x) => `${x.pedido.pacote}: ${x.motivo}`), []);
  assert.equal(r.length, 3);
});

test("isenção nova de nome alheio reprova mesmo sem pino novo", async () => {
  const dados = { containerAntes: comIsencoes(["bun"]), containerDepois: comIsencoes(["bun", "left-pad"]) };
  const r = await roda({ dados, f: fontesBin({ datas: { "bun@1.4.5": ha(30) } }) });
  assert.equal(estado(r, "left-pad").estado, "reprovada");
  const so = await roda({ dados: { containerAntes: cf(), containerDepois: comIsencoes(["left-pad"]) }, f: fontesBin({}) });
  assert.deepEqual(so.map((x) => `${x.pedido.pacote} ${x.estado}`), ["left-pad reprovada"]);
});

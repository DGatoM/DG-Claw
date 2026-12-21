// Sem rede: as fontes (data de publicacao, avisos oficiais, KEV) sao falsas e o repositorio git e temporario.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { coletarPedidos, conferir, decidir, notaCvss3, lerUrgentes, fontesReais } from "../../scripts/conferir-idade-pacotes.mjs";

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

function git(dir, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t.t", ...args], { cwd: dir, encoding: "utf8" });
}

// Repositorio com um commit "base" e depois o working tree alterado.
function repo({ antes, depois, containerAntes, containerDepois, ajustesDepois }) {
  const dir = mkdtempSync(join(tmpdir(), "pacotes-teste-"));
  git(dir, "init", "-q");
  mkdirSync(join(dir, "panel"));
  mkdirSync(join(dir, "container"));
  writeFileSync(join(dir, "panel", "package-lock.json"), lockCom(antes ?? {}));
  writeFileSync(join(dir, "container", "Containerfile"), containerAntes ?? "FROM ubuntu\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  writeFileSync(join(dir, "panel", "package-lock.json"), lockCom(depois ?? antes ?? {}, ajustesDepois));
  writeFileSync(join(dir, "container", "Containerfile"), containerDepois ?? containerAntes ?? "FROM ubuntu\n");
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

function fontes({ datas = {}, avisos = {}, kev = [], caiu = [] } = {}) {
  const cai = (nome) => { if (caiu.includes(nome)) throw new Error(`${nome} não respondeu (falso)`); };
  return {
    async publicadoEm(p) { cai("data"); return datas[`${p.pacote}@${p.versao}`] ?? null; },
    async aviso(_p, id) { cai("aviso"); return avisos[id] ?? null; },
    async kev() { cai("kev"); return new Set(kev); },
  };
}

const pedirUrgente = (versao = "1.2.4", aviso = GHSA, extra = {}) => [{ ecossistema: "npm", pacote: "foo", versao, aviso, ...extra }];

async function roda({ dados, urgentes = [], f }) {
  const dir = repo(dados);
  try {
    const pedidos = coletarPedidos(dir, "HEAD");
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
    assert.equal(coletarPedidos(dir, "HEAD").length, 0);
    const lock = JSON.parse(lockCom({ foo: "1.2.0" }));
    lock.packages["node_modules/apelido"] = { name: "real", version: "3.0.0" };
    lock.packages["node_modules/ligado"] = { link: true, resolved: "../x" };
    writeFileSync(join(dir, "panel", "package-lock.json"), JSON.stringify(lock));
    const p = coletarPedidos(dir, "HEAD");
    assert.deepEqual(p.map((x) => `${x.pacote}@${x.versao}`), ["real@3.0.0"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("pino do Containerfile trocado e conferido (npm, node, gh e Python)", async () => {
  const antes = "ARG CLAUDE_CODE_VERSAO=2.1.296\nARG NODE_VERSAO=22.23.4\nARG GH_VERSAO=2.80.0\nARG BUN_VERSAO=1.4.5\nRUN pip install 'requests==2.34.2' 'numpy==2.5.4'\n";
  const depois = "ARG CLAUDE_CODE_VERSAO=2.1.300\nARG NODE_VERSAO=22.23.5\nARG GH_VERSAO=2.81.0\nARG BUN_VERSAO=1.4.5\nRUN pip install 'requests==2.34.3' 'numpy==2.5.4'\n";
  const dir = repo({ containerAntes: antes, containerDepois: depois });
  try {
    const p = coletarPedidos(dir, "HEAD");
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
  const dados = { containerAntes: "ARG NODE_VERSAO=22.23.4\n", containerDepois: "ARG NODE_VERSAO=22.23.5\n" };
  const aviso = { cve: ["CVE-2026-5555"], severity: "high", patched: "^22.23.5 || ^24.22.1" };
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
    r = spawnSync("node", [SCRIPT, "--base", "HEAD"], { encoding: "utf8", cwd: dir });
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

test("lock: entrada correta passa, e inBundle sem resolved e tratada de forma explicita", async () => {
  let r = await roda({ dados: subida, f: fontes({ datas: antigas }) });
  assert.equal(estado(r).estado, "ok");
  r = await roda({ dados: { ...subida, ajustesDepois: { foo: { resolved: undefined, integrity: undefined, inBundle: true } } }, f: fontes({ datas: antigas }) });
  assert.equal(estado(r).estado, "ok");
});

test("lock: alias e pacote com escopo usam o nome real na URL oficial", async () => {
  const dir = repo({ antes: {} });
  try {
    const lock = JSON.parse(lockCom({}));
    lock.packages["node_modules/apelido"] = { name: "real", ...entradaOk("real", "3.0.0") };
    lock.packages["node_modules/@esc/pac"] = entradaOk("@esc/pac", "1.0.0");
    lock.packages["node_modules/falso"] = { name: "real", ...entradaOk("falso", "3.0.1") };
    writeFileSync(join(dir, "panel", "package-lock.json"), JSON.stringify(lock));
    const r = await conferir(coletarPedidos(dir, "HEAD"), { fontes: fontes({ datas: { "real@3.0.0": ha(30), "@esc/pac@1.0.0": ha(30), "real@3.0.1": ha(30) } }), agora: AGORA });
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

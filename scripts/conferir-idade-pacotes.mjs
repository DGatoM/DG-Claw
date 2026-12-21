#!/usr/bin/env node
// Confere a idade das versões novas de pacotes (regra de docs/ATUALIZACAO-DE-PACOTES.md).
//
//   node scripts/conferir-idade-pacotes.mjs --base <ref git>
//
// Compara a árvore atual com a base e olha só o que ENTROU de novo: pacotes dos package-lock.json
// versionados e os pinos do container/Containerfile (Claude Code, Codex, Bun, npm, Node, GitHub CLI e
// pacotes Python). Versão publicada há 7 dias ou mais passa. Versão mais nova só passa como urgente:
// precisa de entrada em seguranca/pacotes-urgentes.json E de um aviso oficial (CVE ou GHSA, lido na
// hora no OSV.dev ou, para o Node, no nodejs/security-wg) que cite o pacote, traga a versão
// corrigida, seja de gravidade alta ou crítica (ou esteja na lista KEV da CISA) e peça a MENOR
// versão que corrige. Texto do próprio pacote nunca é lido: quem invade um pacote escreve o texto dele.
//
// Saída 0: tudo passou. Saída 1: algo foi segurado ou reprovado. Saída 2: uso errado ou arquivo ilegível.
// Só biblioteca padrão do Node 22.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const DIAS_DE_ESPERA = 7;
const DIA_MS = 86_400_000;
const LIMITE_RESPOSTA = 64 * 1024 * 1024;
const TEMPO_LIMITE_MS = 20_000;
const SIMULTANEOS = 6;
const AGENTE = "dgclaw-conferir-idade-pacotes/1.0 (+https://github.com/DGatoM/DG-Claw)";

const RE_NPM = /^(@[A-Za-z0-9~][A-Za-z0-9._~-]*\/)?[A-Za-z0-9~][A-Za-z0-9._~-]*$/;
const RE_PYPI = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const RE_VERSAO = /^[0-9][0-9A-Za-z.+!_-]{0,63}$/;
const RE_AVISO = /^(CVE-\d{4}-\d{4,}|GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4})$/;
const RE_REF = /^[A-Za-z0-9._/~^@-]{1,200}$/;

const ECOSSISTEMAS_URGENTES = ["npm", "PyPI", "node"];

// Pinos do Containerfile: ARG -> onde a data de publicação é consultada.
const PINOS_ARG = {
  CLAUDE_CODE_VERSAO: { eco: "npm", pacote: "@anthropic-ai/claude-code" },
  CODEX_VERSAO: { eco: "npm", pacote: "@openai/codex" },
  BUN_VERSAO: { eco: "npm", pacote: "bun" },
  NPM_VERSAO: { eco: "npm", pacote: "npm" },
  NODE_VERSAO: { eco: "node", pacote: "node" },
  GH_VERSAO: { eco: "gh", pacote: "cli/cli" },
};

// ---------------------------------------------------------------------------
// Versões e CVSS
// ---------------------------------------------------------------------------

/** Compara versões estilo semver ou PEP 440 simples. Pré-lançamento (após "-") vale menos que a final. */
export function compararVersoes(a, b) {
  const partir = (v) => {
    const [principal, ...resto] = String(v).replace(/^v/, "").split(/(?=-)/);
    return { nums: principal.split("+")[0].split(".").map((p) => parseInt(p, 10) || 0), pre: resto.join("") };
  };
  const x = partir(a);
  const y = partir(b);
  const n = Math.max(x.nums.length, y.nums.length);
  for (let i = 0; i < n; i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

function arredondaCima(x) {
  const i = Math.round(x * 100000);
  return i % 10000 === 0 ? i / 100000 : (Math.floor(i / 10000) + 1) / 10;
}

/** Nota base do CVSS v3.0/v3.1 a partir do vetor, ou null se o vetor não for v3. */
export function notaCvss3(vetor) {
  if (typeof vetor !== "string" || !/^CVSS:3\.[01]\//.test(vetor)) return null;
  const m = Object.fromEntries(vetor.split("/").slice(1).map((p) => p.split(":")));
  const AV = { N: 0.85, A: 0.62, L: 0.55, P: 0.2 }[m.AV];
  const AC = { L: 0.77, H: 0.44 }[m.AC];
  const mudou = m.S === "C";
  const PR = { N: 0.85, L: mudou ? 0.68 : 0.62, H: mudou ? 0.5 : 0.27 }[m.PR];
  const UI = { N: 0.85, R: 0.62 }[m.UI];
  const cia = { H: 0.56, L: 0.22, N: 0 };
  const [C, I, A] = [cia[m.C], cia[m.I], cia[m.A]];
  if ([AV, AC, PR, UI, C, I, A].some((v) => v === undefined) || !["U", "C"].includes(m.S)) return null;
  const iss = 1 - (1 - C) * (1 - I) * (1 - A);
  const impacto = mudou ? 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15 : 6.42 * iss;
  if (impacto <= 0) return 0;
  const explorabilidade = 8.22 * AV * AC * PR * UI;
  return arredondaCima(Math.min((mudou ? 1.08 : 1) * (impacto + explorabilidade), 10));
}

// ---------------------------------------------------------------------------
// Avisos oficiais
// ---------------------------------------------------------------------------

const normalizaPypi = (n) => String(n).toLowerCase().replace(/[-_.]+/g, "-");

function nomesIguais(eco, a, b) {
  return eco === "PyPI" ? normalizaPypi(a) === normalizaPypi(b) : a === b;
}

/** Aviso do OSV visto como: id, aliases, retirado, gravidade e intervalos {introduzida, corrigida} do pacote. */
export function lerAvisoOsv(bruto, pedido) {
  const r = bruto && typeof bruto === "object" ? bruto : {};
  const ids = [r.id, ...(Array.isArray(r.aliases) ? r.aliases : [])].filter((x) => typeof x === "string");
  const afetados = (Array.isArray(r.affected) ? r.affected : []).filter(
    (a) => a?.package?.ecosystem === pedido.eco && typeof a.package.name === "string" && nomesIguais(pedido.eco, a.package.name, pedido.pacote),
  );
  const intervalos = [];
  for (const a of afetados) {
    for (const faixa of Array.isArray(a.ranges) ? a.ranges : []) {
      if (faixa?.type !== "SEMVER" && faixa?.type !== "ECOSYSTEM") continue;
      let atual = null;
      for (const ev of Array.isArray(faixa.events) ? faixa.events : []) {
        if (typeof ev?.introduced === "string") atual = ev.introduced;
        else if (typeof ev?.fixed === "string" && atual !== null) {
          intervalos.push({ introduzida: atual, corrigida: ev.fixed });
          atual = null;
        }
      }
    }
  }
  let nota = null;
  for (const s of Array.isArray(r.severity) ? r.severity : []) {
    const n = notaCvss3(s?.score);
    if (n !== null && (nota === null || n > nota)) nota = n;
  }
  const rotulo = typeof r.database_specific?.severity === "string" ? r.database_specific.severity.toUpperCase() : null;
  return { id: r.id, ids, retirado: Boolean(r.withdrawn), citaPacote: afetados.length > 0, intervalos, nota, rotulo };
}

/** Entrada do índice do nodejs/security-wg vista como o aviso do OSV. */
export function lerAvisoNode(bruto) {
  const r = bruto && typeof bruto === "object" ? bruto : {};
  const ids = Array.isArray(r.cve) ? r.cve.filter((x) => typeof x === "string") : [];
  const corrigidas = String(r.patched ?? "")
    .split("||")
    .map((p) => /^\s*[\^~]?(\d+\.\d+\.\d+)\s*$/.exec(p)?.[1])
    .filter(Boolean);
  return {
    id: ids[0], ids, retirado: false, citaPacote: corrigidas.length > 0,
    intervalos: corrigidas.map((c) => ({ introduzida: `${c.split(".")[0]}.0.0`, corrigida: c })),
    nota: null, rotulo: typeof r.severity === "string" ? r.severity.toUpperCase() : null,
  };
}

/** Confere uma entrada urgente contra o aviso já lido. Devolve { ok, motivo, detalhe }. */
function validarUrgencia(pedido, id, aviso, kev) {
  if (!aviso.ids.some((x) => x.toLowerCase() === id.toLowerCase())) {
    return { ok: false, motivo: `a fonte oficial devolveu um registro que não é ${id}` };
  }
  if (aviso.retirado) return { ok: false, motivo: `o aviso ${id} foi retirado na fonte oficial` };
  if (!aviso.citaPacote || aviso.intervalos.length === 0) {
    return { ok: false, motivo: `o aviso ${id} não cita ${pedido.pacote} (${pedido.eco}) com versão corrigida` };
  }
  const gravidadeAlta = ["HIGH", "CRITICAL"].includes(aviso.rotulo) || (aviso.nota !== null && aviso.nota >= 7);
  const naKev = aviso.ids.some((x) => /^CVE-/i.test(x) && kev?.has(x.toUpperCase()));
  if (!gravidadeAlta && !naKev) {
    const dado = aviso.rotulo ?? (aviso.nota !== null ? `CVSS ${aviso.nota}` : "sem gravidade");
    return { ok: false, motivo: `o aviso ${id} tem gravidade ${dado}: precisa ser alta ou crítica, ou estar na lista KEV da CISA` };
  }
  const corrigida = (c) => compararVersoes(c, pedido.versao) === 0;
  let fixaEsperada;
  if (pedido.anteriores.length > 0) {
    const faixas = pedido.anteriores.map((ant) => aviso.intervalos.find(
      (i) => compararVersoes(i.introduzida, ant) <= 0 && compararVersoes(ant, i.corrigida) < 0));
    if (faixas.every((f) => !f)) {
      return { ok: false, motivo: `a versão ${pedido.anteriores.join(", ")} que estava na base não é afetada pelo aviso ${id}, então ele não justifica a troca` };
    }
    const alvos = faixas.filter(Boolean).map((f) => f.corrigida);
    if (!alvos.some(corrigida)) {
      return { ok: false, motivo: `pede ${pedido.versao}, mas a menor versão que corrige ${id} a partir da base é ${alvos.join(" ou ")}` };
    }
    fixaEsperada = pedido.versao;
  } else {
    const todas = aviso.intervalos.map((i) => i.corrigida);
    if (!todas.some(corrigida)) {
      return { ok: false, motivo: `${pedido.versao} não é uma versão corrigida pelo aviso ${id} (corrigidas: ${todas.join(", ")})` };
    }
    fixaEsperada = pedido.versao;
  }
  const gravidade = aviso.rotulo ?? (aviso.nota !== null ? `CVSS ${aviso.nota}` : "KEV");
  return { ok: true, detalhe: `${id}, corrige em ${fixaEsperada}, gravidade ${gravidade}${naKev ? ", na lista KEV" : ""}` };
}

// ---------------------------------------------------------------------------
// Decisão (pura)
// ---------------------------------------------------------------------------

/**
 * Decide o destino de UMA versão nova, sem rede.
 * @param {object} p
 * @param {{eco:string,pacote:string,versao:string,anteriores:string[]}} p.pedido
 * @param {Date} p.agora
 * @param {Date|null} p.publicadoEm      data lida da fonte, ou null se não veio
 * @param {string|null} p.erroData       texto do erro ao ler a data
 * @param {{versao:string,aviso:string}|null} p.urgente  entrada de pacotes-urgentes.json
 * @param {{bruto:object|null,erro:string|null}|null} p.aviso  resposta da fonte oficial
 * @param {Set<string>|null} p.kev       CVEs da lista KEV, ou null se não carregou
 * @param {string|null} p.erroKev
 * @returns {{estado:"ok"|"segurada"|"urgente"|"reprovada", motivo:string, libera?:Date}}
 */
export function decidir({ pedido, agora, publicadoEm, erroData = null, urgente = null, aviso = null, kev = null, erroKev = null }) {
  if (!publicadoEm || Number.isNaN(publicadoEm.getTime())) {
    return { estado: "reprovada", motivo: erroData ?? "a fonte não informou a data de publicação desta versão; confira à mão antes de aceitar" };
  }
  const idade = agora.getTime() - publicadoEm.getTime();
  const dias = Math.floor(idade / DIA_MS);
  if (idade >= DIAS_DE_ESPERA * DIA_MS) return { estado: "ok", motivo: `publicada há ${dias} dias` };
  const libera = new Date(publicadoEm.getTime() + DIAS_DE_ESPERA * DIA_MS);
  const quando = `publicada há ${dias} dias, libera em ${libera.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  if (!urgente) return { estado: "segurada", motivo: quando, libera };
  if (!aviso || aviso.erro || !aviso.bruto) {
    return { estado: "reprovada", libera, motivo: `${quando}; urgência pedida (${urgente.aviso}), mas ${aviso?.erro ?? `a fonte oficial não tem o aviso ${urgente.aviso}`}` };
  }
  const leitura = pedido.eco === "node" ? lerAvisoNode(aviso.bruto) : lerAvisoOsv(aviso.bruto, pedido);
  const gravidadeBasta = ["HIGH", "CRITICAL"].includes(leitura.rotulo) || (leitura.nota !== null && leitura.nota >= 7);
  if (!gravidadeBasta && !kev && erroKev) {
    return { estado: "reprovada", libera, motivo: `${quando}; urgência pedida (${urgente.aviso}), mas a lista KEV não respondeu: ${erroKev}` };
  }
  const r = validarUrgencia(pedido, urgente.aviso, leitura, kev);
  return r.ok
    ? { estado: "urgente", motivo: `${quando}; urgente: ${r.detalhe}`, libera }
    : { estado: "reprovada", libera, motivo: `${quando}; urgência recusada: ${r.motivo}` };
}

// ---------------------------------------------------------------------------
// Coleta do que mudou
// ---------------------------------------------------------------------------

function git(raiz, args) {
  return execFileSync("git", args, { cwd: raiz, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

function lerNaBase(raiz, sha, caminho) {
  try {
    return git(raiz, ["show", `${sha}:${caminho}`]);
  } catch {
    return null; // arquivo não existia na base
  }
}

function pacotesDoLock(texto, caminho) {
  let lock;
  try {
    lock = JSON.parse(texto);
  } catch (e) {
    throw new Error(`${caminho} não é um JSON válido (${e.message}). Regere com 'npm install --package-lock-only'.`);
  }
  if (lock.lockfileVersion !== 2 && lock.lockfileVersion !== 3) {
    throw new Error(`${caminho} usa lockfileVersion ${lock.lockfileVersion}; só 2 e 3 são conferidos. Regere com o npm 11.`);
  }
  const saida = [];
  for (const [chave, e] of Object.entries(lock.packages ?? {})) {
    if (chave === "" || e.link || typeof e.version !== "string") continue;
    const nome = e.name ?? chave.slice(chave.lastIndexOf("node_modules/") + "node_modules/".length);
    saida.push({
      pacote: nome, versao: e.version, resolved: e.resolved ?? null, integrity: e.integrity ?? null,
      embutido: e.inBundle === true,
    });
  }
  return saida;
}

const RE_INTEGRIDADE = /(^|\s)sha512-[A-Za-z0-9+/]+={0,2}(\s|$)/;

/**
 * O npm instala o que está em `resolved`, não o que o nome e a versão do lock dizem. Por isso a data
 * só vale se o tarball vier do registro oficial, com o nome e a versão conferidos, e com sha512.
 * Entrada `inBundle` não tem `resolved` por desenho do npm: o conteúdo vem dentro do tarball do pacote
 * que a embute, e esse tarball tem a própria entrada, conferida por este mesmo teste.
 * Devolve o motivo do problema, ou null se a entrada está certa.
 */
export function problemaDoTarball(p) {
  if (p.embutido) return null;
  if (!p.resolved) return "a entrada do lock não tem `resolved`, então não dá para saber de onde o npm baixa o pacote";
  const barra = p.pacote.lastIndexOf("/");
  const sem = barra >= 0 ? p.pacote.slice(barra + 1) : p.pacote;
  const esperado = `https://registry.npmjs.org/${p.pacote}/-/${sem}-${p.versao}.tgz`;
  if (p.resolved !== esperado) {
    return `o lock manda baixar de ${p.resolved.slice(0, 200)}, e o esperado para ${p.pacote}@${p.versao} é ${esperado} (outro host, outro pacote ou tarball de git)`;
  }
  if (typeof p.integrity !== "string" || !RE_INTEGRIDADE.test(p.integrity)) {
    return "a entrada do lock não tem `integrity` sha512; regere o lock com o npm 11";
  }
  return null;
}

function pinosDoContainerfile(texto) {
  const pinos = [];
  for (const m of texto.matchAll(/^ARG ([A-Z_]+)=(\S+)$/gm)) {
    const alvo = PINOS_ARG[m[1]];
    if (alvo && !m[2].includes("$")) pinos.push({ ...alvo, versao: m[2].replace(/^v/, ""), rotulo: m[1] });
  }
  for (const m of texto.matchAll(/'([A-Za-z0-9][A-Za-z0-9._-]*)==([0-9][0-9A-Za-z.!+_-]*)/g)) {
    pinos.push({ eco: "PyPI", pacote: m[1], versao: m[2], rotulo: "Python" });
  }
  return pinos;
}

/** Lista as versões que existem na árvore atual e não existiam na base. */
export function coletarPedidos(raiz, base) {
  if (!RE_REF.test(base) || base.startsWith("-")) {
    throw new Error(`a base '${base}' não parece uma referência do git. Use algo como origin/main ou um SHA.`);
  }
  let sha;
  try {
    sha = git(raiz, ["rev-parse", "--verify", "--end-of-options", `${base}^{commit}`]).trim();
  } catch {
    throw new Error(`não achei a base '${base}' neste repositório. No CI use fetch-depth: 0; local, rode 'git fetch origin'.`);
  }
  const novos = new Map();
  const registra = (eco, pacote, versao, anteriores, onde, problema = null) => {
    const chave = `${eco}\0${pacote}\0${versao}`;
    const e = novos.get(chave) ?? { eco, pacote, versao, anteriores: [], onde: new Set(), problemas: new Set() };
    if (problema) e.problemas.add(problema);
    for (const a of anteriores) if (!e.anteriores.includes(a)) e.anteriores.push(a);
    e.onde.add(onde);
    novos.set(chave, e);
  };

  const arquivos = git(raiz, ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "package-lock.json", "*/package-lock.json"])
    .split("\0").filter((f) => f && !f.split("/").includes("node_modules"));
  for (const arq of arquivos) {
    if (!existsSync(join(raiz, arq))) continue;
    const agora = pacotesDoLock(readFileSync(join(raiz, arq), "utf8"), arq);
    const antes = lerNaBase(raiz, sha, arq);
    const jaTinha = new Map();
    for (const p of antes ? pacotesDoLock(antes, `${arq} (base)`) : []) {
      jaTinha.set(p.pacote, [...(jaTinha.get(p.pacote) ?? []), p]);
    }
    for (const p of agora) {
      const daBase = jaTinha.get(p.pacote) ?? [];
      const igual = daBase.filter((b) => b.versao === p.versao);
      const versoesBase = daBase.map((b) => b.versao);
      if (igual.length > 0) {
        // Mesma versão: se o endereço ou o hash do conteúdo mudou, a data publicada não vale mais.
        if (!igual.some((b) => b.resolved === p.resolved && b.integrity === p.integrity)) {
          registra("npm", p.pacote, p.versao, versoesBase, arq, "o conteúdo da mesma versão mudou: `resolved` ou `integrity` é diferente do que estava na base");
        }
        continue;
      }
      registra("npm", p.pacote, p.versao, versoesBase, arq, problemaDoTarball(p));
    }
  }

  const cf = "container/Containerfile";
  if (existsSync(join(raiz, cf))) {
    const antes = lerNaBase(raiz, sha, cf);
    const pinosAntes = antes ? pinosDoContainerfile(antes) : [];
    for (const p of pinosDoContainerfile(readFileSync(join(raiz, cf), "utf8"))) {
      const mesmos = pinosAntes.filter((a) => a.eco === p.eco && nomesIguais(p.eco, a.pacote, p.pacote));
      if (mesmos.some((a) => a.versao === p.versao)) continue;
      registra(p.eco, p.pacote, p.versao, mesmos.map((a) => a.versao), `${cf} (${p.rotulo})`);
    }
  }
  return [...novos.values()].map((e) => ({ ...e, onde: [...e.onde], problemas: [...e.problemas] }));
}

export function lerUrgentes(raiz) {
  const caminho = join(raiz, "seguranca", "pacotes-urgentes.json");
  if (!existsSync(caminho)) return [];
  let j;
  try {
    j = JSON.parse(readFileSync(caminho, "utf8"));
  } catch (e) {
    throw new Error(`seguranca/pacotes-urgentes.json não é um JSON válido (${e.message}). Corrija o arquivo.`);
  }
  if (j?.versao !== 1 || !Array.isArray(j.urgentes)) {
    throw new Error('seguranca/pacotes-urgentes.json precisa ser {"versao":1,"urgentes":[...]}.');
  }
  j.urgentes.forEach((u, i) => {
    const bom = u && ECOSSISTEMAS_URGENTES.includes(u.ecossistema) && typeof u.pacote === "string" && RE_VERSAO.test(String(u.versao)) && RE_AVISO.test(String(u.aviso));
    if (!bom) {
      throw new Error(`seguranca/pacotes-urgentes.json, item ${i + 1}: use ecossistema (${ECOSSISTEMAS_URGENTES.join("|")}), pacote, versao e aviso no formato CVE-AAAA-NNNN ou GHSA-xxxx-xxxx-xxxx.`);
    }
  });
  return j.urgentes;
}

// ---------------------------------------------------------------------------
// Fontes reais (rede)
// ---------------------------------------------------------------------------

async function baixarJson(fonte, url, cabecalhos = {}) {
  let ultimo = "";
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    try {
      const r = await fetch(url, {
        headers: { "user-agent": AGENTE, accept: "application/json", ...cabecalhos },
        signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
      });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      if (!r.url.startsWith("https://")) throw new Error("redirecionou para fora de HTTPS");
      const partes = [];
      let total = 0;
      for await (const pedaco of r.body) {
        total += pedaco.length;
        if (total > LIMITE_RESPOSTA) throw new Error(`resposta maior que ${LIMITE_RESPOSTA / 1024 / 1024} MB`);
        partes.push(pedaco);
      }
      return JSON.parse(Buffer.concat(partes).toString("utf8"));
    } catch (e) {
      ultimo = e.cause?.code ? `${e.message} (${e.cause.code})` : e.message;
    }
  }
  throw new Error(`${fonte} não respondeu (${ultimo}). Tente de novo; se persistir, confira a data à mão.`);
}

function memoriza(fn) {
  const cache = new Map();
  return (chave) => {
    if (!cache.has(chave)) cache.set(chave, fn(chave));
    return cache.get(chave);
  };
}

export function fontesReais(env = process.env) {
  const npm = memoriza((pacote) => baixarJson("registro do npm", `https://registry.npmjs.org/${encodeURIComponent(pacote)}`));
  const indiceNode = memoriza(() => baixarJson("lista de versões do Node (nodejs.org)", "https://nodejs.org/dist/index.json"));
  const avisosNode = memoriza(() => baixarJson("avisos do Node (nodejs/security-wg)", "https://raw.githubusercontent.com/nodejs/security-wg/main/vuln/core/index.json"));
  const kev = memoriza(() => baixarJson("lista KEV da CISA", "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json"));
  const token = env.GITHUB_TOKEN ? { authorization: `Bearer ${env.GITHUB_TOKEN}` } : {};
  return {
    async publicadoEm({ eco, pacote, versao }) {
      let texto = null;
      if (eco === "npm") {
        texto = (await npm(pacote))?.time?.[versao] ?? null;
      } else if (eco === "PyPI") {
        const j = await baixarJson("PyPI", `https://pypi.org/pypi/${encodeURIComponent(pacote)}/${encodeURIComponent(versao)}/json`);
        // A mais NOVA: um arquivo (wheel) pode ser acrescentado depois a uma versão antiga.
        const datas = (j?.urls ?? []).map((u) => u.upload_time_iso_8601).filter(Boolean).sort();
        texto = datas.at(-1) ?? null;
      } else if (eco === "node") {
        const item = ((await indiceNode("x")) ?? []).find((v) => v.version === `v${versao}`);
        // O índice só traz o dia: conta do fim dele, para nunca liberar antes da hora.
        return item?.date ? new Date(Date.parse(`${item.date}T00:00:00Z`) + DIA_MS) : null;
      } else if (eco === "gh") {
        texto = (await baixarJson("GitHub (cli/cli)", `https://api.github.com/repos/cli/cli/releases/tags/${encodeURIComponent(`v${versao}`)}`, token))?.published_at ?? null;
      }
      return texto ? new Date(texto) : null;
    },
    async aviso({ eco }, id) {
      if (eco === "node") {
        const todos = await avisosNode("x");
        const lista = Array.isArray(todos) ? todos : Object.values(todos ?? {});
        return lista.find((a) => Array.isArray(a?.cve) && a.cve.some((c) => c.toUpperCase() === id.toUpperCase())) ?? null;
      }
      return baixarJson("OSV.dev", `https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`);
    },
    async kev() {
      const j = await kev("x");
      return new Set((j?.vulnerabilities ?? []).map((v) => String(v.cveID).toUpperCase()));
    },
  };
}

// ---------------------------------------------------------------------------
// Conferência
// ---------------------------------------------------------------------------

async function emParalelo(itens, limite, fn) {
  const saida = new Array(itens.length);
  let proximo = 0;
  await Promise.all(Array.from({ length: Math.min(limite, itens.length) }, async () => {
    while (proximo < itens.length) {
      const i = proximo++;
      saida[i] = await fn(itens[i]);
    }
  }));
  return saida;
}

function nomeValido(p) {
  if (!RE_VERSAO.test(p.versao)) return `a versão '${p.versao}' tem formato estranho`;
  if (p.eco === "npm" && !RE_NPM.test(p.pacote)) return `o nome '${p.pacote}' não é um nome de pacote npm válido`;
  if (p.eco === "PyPI" && !RE_PYPI.test(p.pacote)) return `o nome '${p.pacote}' não é um nome de pacote Python válido`;
  return null;
}

/** Confere todos os pedidos. Devolve [{pedido, estado, motivo}] na mesma ordem. */
export async function conferir(pedidos, { fontes, agora = new Date(), urgentes = [] }) {
  let kevCarregado;
  const carregaKev = () => (kevCarregado ??= fontes.kev().then((s) => ({ kev: s, erroKev: null }), (e) => ({ kev: null, erroKev: e.message })));
  return emParalelo(pedidos, SIMULTANEOS, async (pedido) => {
    if (pedido.problemas?.length) return { pedido, estado: "reprovada", motivo: pedido.problemas.join("; ") };
    const invalido = nomeValido(pedido);
    if (invalido) return { pedido, estado: "reprovada", motivo: `${invalido}; não dá para consultar a data com segurança` };
    let publicadoEm = null;
    let erroData = null;
    try {
      publicadoEm = await fontes.publicadoEm(pedido);
    } catch (e) {
      erroData = e.message;
    }
    const urgente = urgentes.find((u) => u.ecossistema === pedido.eco && u.pacote === pedido.pacote && u.versao === pedido.versao) ?? null;
    let aviso = null;
    let kev = null;
    let erroKev = null;
    const recente = publicadoEm && agora.getTime() - publicadoEm.getTime() < DIAS_DE_ESPERA * DIA_MS;
    if (urgente && recente) {
      try {
        aviso = { bruto: await fontes.aviso(pedido, urgente.aviso), erro: null };
      } catch (e) {
        aviso = { bruto: null, erro: e.message };
      }
      ({ kev, erroKev } = await carregaKev());
    }
    return { pedido, ...decidir({ pedido, agora, publicadoEm, erroData, urgente, aviso, kev, erroKev }) };
  });
}

const ROTULOS = { ok: "ok       ", segurada: "SEGURADA ", urgente: "URGENTE  ", reprovada: "REPROVADA" };

export function formatar(resultados) {
  return resultados.map((r) => {
    const { eco, pacote, versao, onde } = r.pedido;
    return `${ROTULOS[r.estado]} ${eco} ${pacote} ${versao}: ${r.motivo} [${onde.join(", ")}]`;
  });
}

async function principal(argv) {
  const i = argv.indexOf("--base");
  const base = i >= 0 ? argv[i + 1] : undefined;
  if (!base || argv.length !== 2) {
    console.error("Uso: node scripts/conferir-idade-pacotes.mjs --base <ref git>   (exemplo: --base origin/main)");
    return 2;
  }
  let raiz;
  let pedidos;
  let urgentes;
  try {
    raiz = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
    pedidos = coletarPedidos(raiz, base);
    urgentes = lerUrgentes(raiz);
  } catch (e) {
    console.error(`ERRO: ${e.message}`);
    return 2;
  }
  if (pedidos.length === 0) {
    console.log(`Nenhuma versão nova de pacote em relação a ${base}.`);
    return 0;
  }
  const resultados = await conferir(pedidos, { fontes: fontesReais(), urgentes });
  console.log(formatar(resultados).join("\n"));
  const ruins = resultados.filter((r) => r.estado === "segurada" || r.estado === "reprovada");
  const urg = resultados.filter((r) => r.estado === "urgente").length;
  console.log(`\n${resultados.length} versões novas: ${resultados.length - ruins.length - urg} ok, ${urg} urgentes com aviso oficial, ${ruins.length} seguradas ou reprovadas.`);
  if (ruins.length > 0) {
    console.error(`Falhou: ${ruins.length} versão(ões) com menos de ${DIAS_DE_ESPERA} dias ou sem confirmação. Espere a data de liberação ou, se for correção de vulnerabilidade, registre o aviso em seguranca/pacotes-urgentes.json (veja docs/ATUALIZACAO-DE-PACOTES.md).`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  principal(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => {
    console.error(`ERRO inesperado: ${e.stack ?? e.message}`);
    process.exitCode = 2;
  });
}

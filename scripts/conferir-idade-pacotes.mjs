#!/usr/bin/env node
// Confere a idade das versões novas de pacotes (regra de docs/ATUALIZACAO-DE-PACOTES.md).
//
//   node scripts/conferir-idade-pacotes.mjs --base <ref git>
//
// Compara a árvore atual com a base e olha só o que ENTROU de novo: pacotes dos package-lock.json
// versionados e os pinos do container/Containerfile (Claude Code, Codex, Bun, npm, Node, GitHub CLI e
// pacotes Python). Versão publicada há 7 dias ou mais passa. Versão mais nova só passa como urgente:
// precisa de entrada em seguranca/pacotes-urgentes.json E de um aviso oficial (CVE ou GHSA, lido na
// hora no OSV.dev ou, para o Node, no nodejs/security-wg; o do GitHub CLI é o do pacote Go github.com/cli/cli/v2) que cite o pacote, traga a versão
// corrigida, seja de gravidade alta ou crítica (ou esteja na lista KEV da CISA) e peça a MENOR
// versão que corrige. Texto do próprio pacote nunca é lido: quem invade um pacote escreve o texto dele.
//
// Pré-lançamento (npm: sufixo "-"; PyPI: a, b, rc, dev) nunca passa pela via urgente. Os pinos obrigatórios
// do Containerfile (ARG de versão e digest da imagem base) têm de existir e ser legíveis no commit do PR;
// o digest novo da base tem a idade medida pelo commit do docker-library/repo-info que o trouxe.
//
// A árvore do PR (o commit HEAD) é dado não confiável e só é lida por blobs do git (ls-tree e cat-file): link simbólico, submódulo e
// arquivo grande demais nos caminhos lidos reprovam, e os erros mostram o caminho e a linha, nunca o conteúdo.
//
// Saída 0: tudo passou. Saída 1: algo foi segurado ou reprovado. Saída 2: uso errado ou arquivo ilegível.
// Só biblioteca padrão do Node 22.
import { execFileSync } from "node:child_process";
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

const ECOSSISTEMAS_URGENTES = ["npm", "PyPI", "node", "gh"];
// O aviso do GitHub CLI é publicado para o módulo Go dele.
const PACOTE_DO_AVISO = { gh: { eco: "Go", pacote: "github.com/cli/cli/v2" } };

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

const RE_SEMVER = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const RE_PEP440 = new RegExp(
  "^v?(?:(\\d+)!)?(\\d+(?:\\.\\d+)*)" +
    "(?:[-_.]?(a|b|c|rc|alpha|beta|pre|preview)[-_.]?(\\d*))?" +
    "(?:-(\\d+)|[-_.]?(post|rev|r)[-_.]?(\\d*))?" +
    "(?:[-_.]?dev[-_.]?(\\d*))?" +
    "(?:\\+[a-z0-9]+(?:[-_.][a-z0-9]+)*)?$",
  "i",
);
const RANK_PRE = { a: 0, alpha: 0, b: 1, beta: 1, c: 2, rc: 2, pre: 2, preview: 2 };

function lerSemver(v) {
  const m = RE_SEMVER.exec(String(v).trim());
  if (!m) throw new Error(`a versão '${v}' não é uma versão SemVer que eu saiba comparar`);
  return { nums: [m[1], m[2], m[3]].map((x) => parseInt(x ?? "0", 10)), pre: m[4] ?? "" };
}

function lerPep440(v) {
  const m = RE_PEP440.exec(String(v).trim());
  if (!m) throw new Error(`a versão '${v}' não é uma versão PEP 440 que eu saiba comparar`);
  const num = (x) => (x === undefined || x === "" ? 0 : parseInt(x, 10));
  const temPost = m[5] !== undefined || m[6] !== undefined;
  return {
    epoca: num(m[1]),
    nums: m[2].split(".").map((x) => parseInt(x, 10)),
    pre: m[3] !== undefined ? [RANK_PRE[m[3].toLowerCase()], num(m[4])] : null,
    post: temPost ? num(m[5] ?? m[7]) : null,
    dev: m[8] !== undefined ? num(m[8]) : null,
  };
}

/** Pré-lançamento: npm e demais (SemVer) com sufixo "-"; PyPI (PEP 440) com a, b, rc ou dev. Se não consigo ler, conta como pré-lançamento. */
export function ehPreLancamento(eco, versao) {
  try {
    if (eco === "PyPI") {
      const v = lerPep440(versao);
      return v.pre !== null || v.dev !== null;
    }
    return lerSemver(versao).pre !== "";
  } catch {
    return true;
  }
}

function cmpListas(x, y) {
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

function cmpPreSemver(x, y) {
  if (x === y) return 0;
  if (x === "") return 1;
  if (y === "") return -1;
  const px = x.split(".");
  const py = y.split(".");
  for (let i = 0; i < Math.max(px.length, py.length); i++) {
    if (px[i] === undefined) return -1;
    if (py[i] === undefined) return 1;
    const nx = /^\d+$/.test(px[i]);
    const ny = /^\d+$/.test(py[i]);
    if (nx && ny) {
      const d = parseInt(px[i], 10) - parseInt(py[i], 10);
      if (d !== 0) return d < 0 ? -1 : 1;
    } else if (nx !== ny) {
      return nx ? -1 : 1;
    } else if (px[i] !== py[i]) {
      return px[i] < py[i] ? -1 : 1;
    }
  }
  return 0;
}

/** Compara versões: PEP 440 para "PyPI", SemVer para o resto. Levanta erro se não conseguir ler uma das duas. */
export function compararVersoes(a, b, eco = "npm") {
  if (eco === "PyPI") {
    const x = lerPep440(a);
    const y = lerPep440(b);
    if (x.epoca !== y.epoca) return x.epoca < y.epoca ? -1 : 1;
    const r = cmpListas(x.nums, y.nums);
    if (r !== 0) return r;
    // Chave de ordenação da PEP 440: dev sem pré nem post vem antes de tudo; sem pré, depois de qualquer pré.
    const chavePre = (v) => (v.pre === null && v.post === null && v.dev !== null ? [-Infinity, 0] : v.pre ?? [Infinity, 0]);
    for (const [kx, ky] of [[chavePre(x), chavePre(y)], [[x.post ?? -Infinity], [y.post ?? -Infinity]], [[x.dev ?? Infinity], [y.dev ?? Infinity]]]) {
      for (let i = 0; i < kx.length; i++) if (kx[i] !== ky[i]) return kx[i] < ky[i] ? -1 : 1;
    }
    return 0;
  }
  const x = lerSemver(a);
  const y = lerSemver(b);
  return cmpListas(x.nums, y.nums) || cmpPreSemver(x.pre, y.pre);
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

// Faixas do índice do nodejs/security-wg ("vulnerable" e "patched"): "22.x", "22.23.x", "22", "22.23.4", "^22.23.4",
// ">=20.0.0 <20.5.1", "<= 4", ">= 22.23.4", separadas por "||". Cada cláusula é um conjunto de comparadores (todos valem).
// Faixa que não consigo ler levanta erro: sem ler, a urgência é recusada e a espera de 7 dias continua.
const cmpTriplas = (x, y) => cmpListas(x, y);

function comparadorNode(ficha) {
  const caret = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(ficha);
  if (caret) {
    const [M, m, p] = caret.slice(1).map(Number);
    const teto = M > 0 ? [M + 1, 0, 0] : m > 0 ? [0, m + 1, 0] : [0, 0, p + 1];
    return { piso: [M, m, p], vale: (v) => cmpTriplas(v, [M, m, p]) >= 0 && cmpTriplas(v, teto) < 0 };
  }
  const g = /^(>=|<=|>|<|=)?(\d+)(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?$/.exec(ficha);
  if (!g) throw new Error("faixa de versões do aviso do Node que não sei ler");
  const op = g[1] ?? "=";
  const dados = [g[2], g[3], g[4]];
  const prefixo = [];
  for (const d of dados) { if (d === undefined || /^[xX*]$/.test(d)) break; prefixo.push(Number(d)); }
  const baixo = [...prefixo, 0, 0, 0].slice(0, 3);
  const alto = [...prefixo, 0, 0, 0].slice(0, 3);
  alto[prefixo.length - 1] += 1;   // prefixo nunca é vazio: a faixa começa por um número
  const exato = prefixo.length === 3;
  const tabela = {
    "=": { vale: (v) => cmpTriplas(v, baixo) >= 0 && cmpTriplas(v, alto) < 0, piso: baixo },
    ">=": { vale: (v) => cmpTriplas(v, baixo) >= 0, piso: baixo },
    ">": { vale: (v) => cmpTriplas(v, exato ? baixo : alto) > (exato ? 0 : -1), piso: exato ? null : alto },
    "<": { vale: (v) => cmpTriplas(v, baixo) < 0, piso: null },
    "<=": { vale: (v) => cmpTriplas(v, alto) < 0, piso: null },
  };
  return tabela[op];
}

/** Lê "a || b || c" em cláusulas {vale(v), piso} (piso = menor versão que a cláusula aceita; null se não tem piso próprio). */
function faixasNode(texto) {
  if (typeof texto !== "string" || !texto.trim()) throw new Error("o aviso do Node não traz a faixa de versões");
  return texto.split("||").map((c) => {
    const fichas = c.replace(/(>=|<=|>|<|=|\^)\s+/g, "$1").trim().split(/\s+/).filter(Boolean);
    if (fichas.length === 0) throw new Error("o aviso do Node traz uma faixa de versões vazia");
    const comps = fichas.map(comparadorNode);
    return { vale: (v) => comps.every((x) => x.vale(v)), piso: comps.map((x) => x.piso).filter(Boolean).sort(cmpTriplas).at(-1) ?? null };
  });
}

const triplaDe = (versao) => {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(versao).replace(/^v/, ""));
  if (!m) throw new Error(`a versão '${String(versao).slice(0, 40)}' do Node não é major.minor.patch`);
  return m.slice(1).map(Number);
};

/** Entrada do índice do nodejs/security-wg: `vulnerable` e `patched` do índice oficial viram funções de versão. */
export function lerAvisoNode(bruto) {
  const r = bruto && typeof bruto === "object" ? bruto : {};
  const ids = Array.isArray(r.cve) ? r.cve.filter((x) => typeof x === "string") : [];
  let faixas = null;
  let erroFaixas = null;
  try {
    faixas = { vulneravel: faixasNode(r.vulnerable), corrigida: faixasNode(r.patched) };
  } catch (e) {
    erroFaixas = e.message;
  }
  return {
    id: ids[0], ids, retirado: false, citaPacote: faixas !== null, intervalos: [], node: faixas, erroFaixas,
    nota: null, rotulo: typeof r.severity === "string" ? r.severity.toUpperCase() : null,
  };
}

/**
 * Regra do Node: a versão da base precisa estar em `vulnerable`, a proposta em `patched`, e a proposta tem de ser a MENOR versão de
 * `patched` acima da instalada na mesma linha (mesmo major). Devolve { ok, motivo } e, se ok, a versão corrigida.
 */
function validarFaixaNode(pedido, id, aviso) {
  if (!aviso.node) return { ok: false, motivo: `o aviso ${id} não traz uma faixa de versões que eu consiga ler (${aviso.erroFaixas})` };
  const { vulneravel, corrigida } = aviso.node;
  const proposta = triplaDe(pedido.versao);
  if (!corrigida.some((f) => f.vale(proposta))) {
    return { ok: false, motivo: `a versão ${pedido.versao} não está entre as corrigidas (patched) do aviso ${id}` };
  }
  if (pedido.anteriores.length === 0) return { ok: true, versao: pedido.versao };
  let alguma = false;
  for (const ant of pedido.anteriores) {
    const base = triplaDe(ant);
    if (!vulneravel.some((f) => f.vale(base))) continue;
    alguma = true;
    // menor versão corrigida acima da base, na mesma linha: o piso de cada faixa de `patched` que alcança a linha, subido ao piso da linha
    const candidatas = corrigida
      .map((f) => {
        if (f.piso === null) return null;
        const doMesmoMajor = f.piso[0] === base[0];
        if (f.piso[0] > base[0]) return null;
        const piso = doMesmoMajor ? f.piso : [base[0], 0, 0];
        return f.vale([piso[0], piso[1], piso[2]]) ? piso : null;
      })
      .filter((c) => c && cmpTriplas(c, base) > 0)
      .sort(cmpTriplas);
    if (candidatas.length === 0) continue;
    if (cmpTriplas(candidatas[0], proposta) === 0) return { ok: true, versao: pedido.versao };
    return { ok: false, motivo: `pede ${pedido.versao}, mas a menor versão que corrige ${id} a partir de ${ant} é ${candidatas[0].join(".")}` };
  }
  return alguma
    ? { ok: false, motivo: `o aviso ${id} não tem versão corrigida acima de ${pedido.anteriores.join(", ")} na mesma linha do Node` }
    : { ok: false, motivo: `a versão ${pedido.anteriores.join(", ")} que estava na base não está entre as vulneráveis (vulnerable) do aviso ${id}, então ele não justifica a troca` };
}

/** Confere uma entrada urgente contra o aviso já lido. Devolve { ok, motivo, detalhe }. */
function validarUrgencia(pedido, id, aviso, kev) {
  if (!aviso.ids.some((x) => x.toLowerCase() === id.toLowerCase())) {
    return { ok: false, motivo: `a fonte oficial devolveu um registro que não é ${id}` };
  }
  if (aviso.retirado) return { ok: false, motivo: `o aviso ${id} foi retirado na fonte oficial` };
  if (pedido.eco === "node") {
    const r = validarFaixaNode(pedido, id, aviso);
    if (!r.ok) return r;
    const rotulo = ["HIGH", "CRITICAL"].includes(aviso.rotulo) || (aviso.nota !== null && aviso.nota >= 7);
    const naKevNode = aviso.ids.some((x) => /^CVE-/i.test(x) && kev?.has(x.toUpperCase()));
    if (!rotulo && !naKevNode) return { ok: false, motivo: `o aviso ${id} tem gravidade ${aviso.rotulo ?? "sem gravidade"}: precisa ser alta ou crítica, ou estar na lista KEV da CISA` };
    return { ok: true, detalhe: `${id}, corrige em ${r.versao}, gravidade ${aviso.rotulo ?? "KEV"}${naKevNode ? ", na lista KEV" : ""}` };
  }
  if (!aviso.citaPacote || aviso.intervalos.length === 0) {
    return { ok: false, motivo: `o aviso ${id} não cita ${pedido.pacote} (${pedido.eco}) com versão corrigida` };
  }
  const gravidadeAlta = ["HIGH", "CRITICAL"].includes(aviso.rotulo) || (aviso.nota !== null && aviso.nota >= 7);
  const naKev = aviso.ids.some((x) => /^CVE-/i.test(x) && kev?.has(x.toUpperCase()));
  if (!gravidadeAlta && !naKev) {
    const dado = aviso.rotulo ?? (aviso.nota !== null ? `CVSS ${aviso.nota}` : "sem gravidade");
    return { ok: false, motivo: `o aviso ${id} tem gravidade ${dado}: precisa ser alta ou crítica, ou estar na lista KEV da CISA` };
  }
  const corrigida = (c) => compararVersoes(c, pedido.versao, pedido.eco) === 0;
  let fixaEsperada;
  if (pedido.anteriores.length > 0) {
    const faixas = pedido.anteriores.map((ant) => aviso.intervalos.find(
      (i) => compararVersoes(i.introduzida, ant, pedido.eco) <= 0 && compararVersoes(ant, i.corrigida, pedido.eco) < 0));
    if (faixas.every((f) => !f)) {
      return { ok: false, motivo: `a versão ${pedido.anteriores.join(", ")} que estava na base não é afetada pelo aviso ${id}, então ele não justifica a troca` };
    }
    const alvos = faixas.filter(Boolean).map((f) => f.corrigida);
    if (alvos.every((c) => ehPreLancamento(pedido.eco, c))) {
      return { ok: false, motivo: `a versão que corrige ${id} (${alvos.join(" ou ")}) é um pré-lançamento, que nunca passa pela via urgente` };
    }
    if (!alvos.some(corrigida)) {
      return { ok: false, motivo: `pede ${pedido.versao}, mas a menor versão que corrige ${id} a partir da base é ${alvos.join(" ou ")}` };
    }
    fixaEsperada = pedido.versao;
  } else {
    const todas = aviso.intervalos.map((i) => i.corrigida);
    if (todas.every((c) => ehPreLancamento(pedido.eco, c))) {
      return { ok: false, motivo: `a versão que corrige ${id} (${todas.join(" ou ")}) é um pré-lançamento, que nunca passa pela via urgente` };
    }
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
    if (pedido.eco === "digest") {
      return { estado: "segurada", motivo: erroData ?? "não achei a data em que este digest da imagem base foi publicado; segurado até conseguir conferir" };
    }
    return { estado: "reprovada", motivo: erroData ?? "a fonte não informou a data de publicação desta versão; confira à mão antes de aceitar" };
  }
  const idade = agora.getTime() - publicadoEm.getTime();
  const dias = Math.floor(idade / DIA_MS);
  if (idade >= DIAS_DE_ESPERA * DIA_MS) return { estado: "ok", motivo: `publicada há ${dias} dias` };
  const libera = new Date(publicadoEm.getTime() + DIAS_DE_ESPERA * DIA_MS);
  const quando = `publicada há ${dias} dias, libera em ${libera.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  if (!urgente) return { estado: "segurada", motivo: quando, libera };
  if (ehPreLancamento(pedido.eco, pedido.versao)) {
    return { estado: "reprovada", libera, motivo: `${quando}; urgência recusada: ${pedido.versao} é um pré-lançamento (versão de teste), que nunca passa pela via urgente. Espere os 7 dias ou use a versão final` };
  }
  if (!aviso || aviso.erro || !aviso.bruto) {
    return { estado: "reprovada", libera, motivo: `${quando}; urgência pedida (${urgente.aviso}), mas ${aviso?.erro ?? `a fonte oficial não tem o aviso ${urgente.aviso}`}` };
  }
  const leitura = pedido.eco === "node" ? lerAvisoNode(aviso.bruto) : lerAvisoOsv(aviso.bruto, PACOTE_DO_AVISO[pedido.eco] ?? pedido);
  const gravidadeBasta = ["HIGH", "CRITICAL"].includes(leitura.rotulo) || (leitura.nota !== null && leitura.nota >= 7);
  if (!gravidadeBasta && !kev && erroKev) {
    return { estado: "reprovada", libera, motivo: `${quando}; urgência pedida (${urgente.aviso}), mas a lista KEV não respondeu: ${erroKev}` };
  }
  let r;
  try {
    r = validarUrgencia(pedido, urgente.aviso, leitura, kev);
  } catch (e) {
    r = { ok: false, motivo: e.message };
  }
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

// A árvore do PR é dado não confiável: só se lê por blobs do git (ls-tree e cat-file num commit), nunca pelo disco. Assim um
// link simbólico no PR não leva a leitura para fora do repositório, e o erro mostra só o caminho e a linha, nunca o conteúdo.
const LIMITE_BLOB = 16 * 1024 * 1024;

/** Entradas da árvore do commit: Map caminho -> { modo, tipo, oid }. `caminhos` vazio lista tudo (recursivo). */
function arvore(raiz, sha, caminhos = []) {
  const saida = git(raiz, ["ls-tree", "-r", "-z", "--full-tree", sha, ...(caminhos.length ? ["--", ...caminhos] : [])]);
  const mapa = new Map();
  for (const item of saida.split("\0")) {
    if (!item) continue;
    const t = item.indexOf("\t");
    const [modo, tipo, oid] = item.slice(0, t).split(" ");
    mapa.set(item.slice(t + 1), { modo, tipo, oid });
  }
  return mapa;
}

/** Conteúdo (texto) do arquivo no commit; null só quando o caminho NÃO existe nele. Link simbólico, submódulo, tamanho acima do limite e qualquer erro do git levantam (erro não é "ausente"). */
function lerDoCommit(raiz, sha, caminho, entrada = undefined) {
  const e = entrada === undefined ? arvore(raiz, sha, [caminho]).get(caminho) : entrada;
  if (!e) return null;
  if (e.modo === "120000") throw new Error(`${caminho} é um link simbólico no commit; a conferência não segue links. Troque por um arquivo comum.`);
  if (e.modo === "160000" || e.tipo === "commit") throw new Error(`${caminho} é um submódulo no commit; a conferência não lê submódulos. Troque por um arquivo comum.`);
  if (e.tipo !== "blob" || (e.modo !== "100644" && e.modo !== "100755")) throw new Error(`${caminho} não é um arquivo comum no commit (modo ${e.modo}).`);
  const tamanho = Number(git(raiz, ["cat-file", "-s", e.oid]).trim());
  if (!Number.isFinite(tamanho) || tamanho > LIMITE_BLOB) throw new Error(`${caminho} tem mais de ${LIMITE_BLOB / 1024 / 1024} MB; a conferência não lê arquivo desse tamanho.`);
  return git(raiz, ["cat-file", "blob", e.oid]);
}

/** Linha (a partir de 1) de um deslocamento no texto. */
const linhaDe = (texto, indice) => texto.slice(0, indice).split("\n").length;

function pacotesDoLock(texto, caminho, { daBase = false } = {}) {
  let lock;
  try {
    lock = JSON.parse(texto);
  } catch {
    throw new Error(`${caminho} não é um JSON válido. Regere com 'npm install --package-lock-only'.`);
  }
  // Na base, um lock antigo sem `packages` só quer dizer que não há versões anteriores para comparar.
  if (daBase && lock && typeof lock === "object" && lock.packages === undefined) return [];
  if (!lock || typeof lock !== "object" || (lock.lockfileVersion !== 2 && lock.lockfileVersion !== 3)) {
    throw new Error(`${caminho} não tem lockfileVersion 2 ou 3; só essas são conferidas. Regere com o npm 11.`);
  }
  const todos = lock.packages;
  // Sem `packages` o npm remonta a árvore pela seção antiga `dependencies`, que esta conferência não lê.
  if (!todos || typeof todos !== "object" || Array.isArray(todos) || !Object.hasOwn(todos, "")) {
    throw new Error(`${caminho} não tem a lista \`packages\` com a entrada raiz "", e sem ela o npm instala uma árvore que esta conferência não vê. Regere com 'npm install --package-lock-only' no npm 11.`);
  }
  // `inBundle` é uma declaração da própria entrada: só vale se um pacote pai do lock a embute (bundleDependencies).
  const paiEmbute = (chave, nome) => {
    const i = chave.lastIndexOf("/node_modules/");
    const pai = i < 0 ? null : todos[chave.slice(0, i)];
    if (!pai || typeof pai !== "object") return false;
    const lista = [pai.bundleDependencies, pai.bundledDependencies].flatMap((l) => (Array.isArray(l) ? l : []));
    const tudo = pai.bundleDependencies === true || pai.bundledDependencies === true;
    return lista.includes(nome) || (tudo && Object.keys(pai.dependencies ?? {}).includes(nome));
  };
  const saida = [];
  for (const [chave, e] of Object.entries(todos)) {
    if (chave === "" || e.link || typeof e.version !== "string") continue;
    const pasta = chave.slice(chave.lastIndexOf("node_modules/") + "node_modules/".length);
    const nome = e.name ?? pasta;
    saida.push({
      pacote: nome, versao: e.version, resolved: e.resolved ?? null, integrity: e.integrity ?? null,
      embutido: e.inBundle === true, paiEmbute: e.inBundle === true && paiEmbute(chave, pasta),
    });
  }
  return saida;
}

const RE_INTEGRIDADE = /(^|\s)sha512-[A-Za-z0-9+/]+={0,2}(\s|$)/;

/**
 * O npm instala o que está em `resolved`, não o que o nome e a versão do lock dizem. Por isso a data
 * só vale se o tarball vier do registro oficial, com o nome e a versão conferidos, e com sha512.
 * Todo `resolved` presente é conferido, inclusive o de entrada `inBundle`. A ausência de `resolved`
 * só é aceita quando a entrada diz `inBundle` E um pacote pai do lock a declara em bundleDependencies:
 * o conteúdo dela vem dentro do tarball do pai, que tem a própria entrada, conferida por este mesmo teste.
 * Devolve o motivo do problema, ou null se a entrada está certa.
 */
export function problemaDoTarball(p) {
  if (!p.resolved) {
    if (p.embutido && p.paiEmbute) return null;
    return p.embutido
      ? "a entrada diz `inBundle`, mas nenhum pacote pai do lock a declara em `bundleDependencies`, e ela não tem `resolved`: não dá para saber de onde vem"
      : "a entrada do lock não tem `resolved`, então não dá para saber de onde o npm baixa o pacote";
  }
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

const RE_FROM_DIGEST = /^docker\.io\/library\/([a-z0-9][a-z0-9-]*):([A-Za-z0-9][A-Za-z0-9._-]*)@sha256:([0-9a-f]{64})$/;
const RE_REQUISITO = /^([A-Za-z0-9][A-Za-z0-9._-]*)==([0-9][0-9A-Za-z.!+_-]*)((?:\s+--hash=sha256:[0-9a-f]{64})*)$/;

/**
 * Linhas de um arquivo de requisitos do pip: cada uma precisa ser nome==versão. Com `exigirHash`, cada linha também precisa
 * de pelo menos um --hash=sha256 (o arquivo travado da imagem, instalado com --require-hashes). Uma linha pode continuar na
 * seguinte com barra invertida (o formato do pip-compile e do uv). Erro mostra o caminho e o número da linha, nunca o texto.
 */
export function pinosDeRequisitos(texto, nome, { exigirHash = false } = {}) {
  const pinos = [];
  const problemas = [];
  const linhas = texto.split(/\r?\n/);
  for (let i = 0; i < linhas.length; i++) {
    const inicio = i + 1;
    let linha = linhas[i].trim();
    while (linha.endsWith("\\") && i + 1 < linhas.length) linha = `${linha.slice(0, -1).trimEnd()} ${linhas[++i].trim()}`;
    if (!linha || linha.startsWith("#")) continue;
    const m = RE_REQUISITO.exec(linha);
    if (!m) problemas.push(`${nome}, linha ${inicio}: não está no formato nome==versão`);
    else if (exigirHash && !/--hash=sha256:/.test(m[3])) problemas.push(`${nome}, linha ${inicio}: falta o --hash=sha256 (o arquivo travado precisa do hash de cada pacote)`);
    else pinos.push({ eco: "PyPI", pacote: m[1], versao: m[2], rotulo: `Python (${nome})`, hashes: [...m[3].matchAll(/--hash=sha256:([0-9a-f]{64})/g)].map((h) => h[1]) });
  }
  if (pinos.length === 0 && problemas.length === 0) problemas.push(`${nome} está vazio`);
  return { pinos, problemas };
}

/**
 * Pinos do Containerfile: versões dos ARG, digest da imagem base (todo FROM que não é um estágio já declarado) e
 * os arquivos de requisitos do pip. Todo `pip install` do Containerfile tem de ser `-r /tmp/<arquivo>`, sem pacote
 * direto: assim cada pacote Python vem de uma linha nome==versão que este verificador lê.
 * Devolve `problemas`: pino obrigatório que sumiu ou que não consigo ler. Para o commit do PR problema é erro; para a
 * base só quer dizer que o pino ainda não existia.
 */
export function pinosDoContainerfile(texto) {
  const pinos = [];
  const problemas = [];
  const vistos = new Set();
  // O .deb do GitHub CLI é travado por arquitetura e hash: cada um vai no pino como "arquitetura:sha256".
  const hashesGh = [];
  for (const arq of ["amd64", "arm64"]) {
    const nome = `GH_SHA256_${arq.toUpperCase()}`;
    const hash = new RegExp(`^ARG ${nome}=["']?([0-9a-f]{64})["']?[ \\t]*$`, "m").exec(texto)?.[1];
    if (hash) hashesGh.push(`${arq}:${hash}`);
    else problemas.push(`o ARG ${nome} não está no Containerfile (ou não é um sha256 legível)`);
  }
  for (const m of texto.matchAll(/^ARG ([A-Z_]+)=(?:"([^"\n]*)"|'([^'\n]*)'|(\S*))[ \t]*$/gm)) {
    const alvo = PINOS_ARG[m[1]];
    if (!alvo) continue;
    const valor = (m[2] ?? m[3] ?? m[4] ?? "").replace(/^v/, "");
    if (!valor || /[$`\\]/.test(valor)) {
      problemas.push(`linha ${linhaDe(texto, m.index)}: o ARG ${m[1]} tem um valor que não consigo ler como versão fixa`);
      continue;
    }
    vistos.add(m[1]);
    pinos.push({ ...alvo, versao: valor, rotulo: m[1], ...(alvo.eco === "gh" ? { hashes: hashesGh } : {}) });
  }
  for (const arg of Object.keys(PINOS_ARG)) {
    if (!vistos.has(arg)) problemas.push(`o pino ${arg} não está no Containerfile (ou não tem valor legível)`);
  }

  // pip: só `-r /tmp/<arquivo>`, no modo de hashes, sem dependências e só wheel. As linhas continuadas com barra se juntam, e
  // cada caractere guarda a linha de origem para o erro dizer a linha e não o texto.
  const origem = [];
  let junto = "";
  texto.split(/\r?\n/).forEach((l, i) => {
    if (/^\s*#/.test(l)) return;
    const cont = /\\\s*$/.test(l);
    const parte = cont ? l.replace(/\\\s*$/, " ") : `${l}\n`;
    junto += parte;
    for (let k = 0; k < parte.length; k++) origem.push(i + 1);
  });
  const requisitos = new Set();
  for (const m of junto.matchAll(/(?<![\w-])pip3?\s+install\b([^&;|\n]*)/g)) {
    const onde = `linha ${origem[m.index] ?? "?"}`;
    const fichas = m[1].trim().split(/\s+/).filter(Boolean);
    let achouR = false;
    for (let i = 0; i < fichas.length; i++) {
      const f = fichas[i];
      let arq = null;
      if (f === "-r" || f === "--requirement") arq = fichas[++i] ?? "";
      else if (f.startsWith("--requirement=")) arq = f.slice("--requirement=".length);
      else if (f.startsWith("-")) continue;
      else { problemas.push(`${onde}: o pip install instala um pacote direto; use só -r /tmp/<arquivo de requisitos de container/>`); continue; }
      const nome = /^\/tmp\/([A-Za-z0-9][A-Za-z0-9._-]*)$/.exec(arq)?.[1];
      if (nome) { requisitos.add(nome); achouR = true; } else problemas.push(`${onde}: o pip install usa um arquivo que não é /tmp/<arquivo>`);
    }
    if (!achouR) problemas.push(`${onde}: um pip install não usa -r com um arquivo de requisitos`);
    for (const exigida of ["--require-hashes", "--no-deps", "--only-binary=:all:"]) {
      if (!fichas.includes(exigida)) problemas.push(`${onde}: o pip install precisa de ${exigida}`);
    }
  }
  if (requisitos.size === 0) problemas.push("não achei nenhum pip install -r com arquivo de requisitos em container/");

  // Isenção da espera do npm: um nome exato por vez. Quem confere se o nome é um pino ou um binário dele é `conferir`.
  const isentos = [];
  for (const m of junto.matchAll(/min-release-age-exclude(=?)("[^"]*"|'[^']*'|[^\s;&|]*)/g)) {
    const nome = m[2].replace(/^["']|["']$/g, "");
    if (m[1] !== "=" || !RE_NPM.test(nome)) {
      problemas.push(`linha ${origem[m.index] ?? "?"}: a isenção min-release-age-exclude tem de ser =<nome exato do pacote>, sem curinga`);
    } else isentos.push(nome);
  }

  // FROM: tudo que não é um estágio já declarado precisa de digest
  const digests = [];
  const declarados = new Set();
  for (const m of texto.matchAll(/^FROM\s+(.+?)\s*$/gim)) {
    const fichas = m[1].split(/\s+/);
    const sem = fichas.filter((f) => !f.startsWith("--"));
    const ref = sem[0] ?? "";
    const como = sem[1]?.toLowerCase() === "as" ? sem[2] : undefined;
    const ondeFrom = `linha ${linhaDe(texto, m.index)}`;
    if (ref.includes("$")) problemas.push(`${ondeFrom}: o FROM usa variável (ARG); a imagem base tem de aparecer inteira, com digest`);
    else if (declarados.has(ref.toLowerCase())) { /* estágio anterior */ }
    else {
      const d = RE_FROM_DIGEST.exec(ref);
      if (d) digests.push({ nome: d[1], tag: d[2], digest: d[3] });
      else problemas.push(`${ondeFrom}: o FROM não é um estágio já declarado nem está fixado por digest (esperado docker.io/library/<nome>:<tag>@sha256:<64 hex>)`);
    }
    if (como) declarados.add(como.toLowerCase());
  }
  if (digests.length === 0) problemas.push("não achei nenhum FROM da imagem base fixado por digest (sha256)");
  if (new Set(digests.map((d) => `${d.nome}:${d.tag}@${d.digest}`)).size > 1) {
    problemas.push("os FROM da imagem base usam digests (ou tags) diferentes entre si; todos os estágios têm de usar o mesmo");
  }
  return { pinos, digests, requisitos: [...requisitos], isentos: [...new Set(isentos)].sort(), problemas };
}

/**
 * Lista as versões que existem na árvore do PR (o commit `commit`, lido só por blobs do git) e não existiam na base.
 * Nada é lido do disco: o que está no diretório de trabalho e fora do commit não conta.
 */
export function coletarPedidos(raiz, base, commit = "HEAD") {
  if (!RE_REF.test(base) || base.startsWith("-")) {
    throw new Error(`a base '${base}' não parece uma referência do git. Use algo como origin/main ou um SHA.`);
  }
  const resolve = (ref, o) => {
    try {
      return git(raiz, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).trim();
    } catch {
      throw new Error(o);
    }
  };
  const sha = resolve(base, `não achei a base '${base}' neste repositório. No CI use fetch-depth: 0; local, rode 'git fetch origin'.`);
  const shaPr = resolve(commit, `não achei o commit '${commit}' do PR neste repositório.`);
  const novos = new Map();
  const registra = (eco, pacote, versao, anteriores, onde, problema = null, extra = {}) => {
    const chave = `${eco}\0${pacote}\0${versao}`;
    const e = novos.get(chave) ?? { eco, pacote, versao, anteriores: [], onde: new Set(), problemas: new Set() };
    const hashes = extra.hashes ? [...new Set([...(e.hashes ?? []), ...extra.hashes])] : null;
    const lock = extra.lock ? [...(e.lock ?? []), extra.lock] : null;
    Object.assign(e, extra, hashes ? { hashes } : {}, lock ? { lock } : {});
    if (problema) e.problemas.add(problema);
    for (const a of anteriores) if (!e.anteriores.includes(a)) e.anteriores.push(a);
    e.onde.add(onde);
    novos.set(chave, e);
  };

  // Só os locks e shrinkwraps fora de node_modules são lidos (o que está dentro de node_modules nunca é).
  const todos = arvore(raiz, shaPr);
  const fora = (c) => !c.split("/").includes("node_modules");
  const shrink = [...todos.keys()].filter((c) => fora(c) && c.split("/").pop() === "npm-shrinkwrap.json");
  if (shrink.length > 0) {
    throw new Error(`${shrink.join(", ")}: o npm dá precedência ao npm-shrinkwrap.json sobre o package-lock.json, então ele instalaria uma árvore que esta conferência não vê. Apague o arquivo e use só o package-lock.json.`);
  }
  const arquivos = [...todos.keys()].filter((c) => fora(c) && c.split("/").pop() === "package-lock.json").sort();
  for (const arq of arquivos) {
    const agora = pacotesDoLock(lerDoCommit(raiz, shaPr, arq, todos.get(arq)), arq);
    const antes = lerDoCommit(raiz, sha, arq);
    const jaTinha = new Map();
    for (const p of antes ? pacotesDoLock(antes, `${arq} (base)`, { daBase: true }) : []) {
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
      // entrada embutida (inBundle) sem `resolved` não baixa nada: não há o que comparar com o registro
      registra("npm", p.pacote, p.versao, versoesBase, arq, problemaDoTarball(p), p.resolved ? { lock: { resolved: p.resolved, integrity: p.integrity } } : {});
    }
  }

  let isencoes = null;
  const cf = "container/Containerfile";
  const textoCf = lerDoCommit(raiz, shaPr, cf, todos.get(cf));
  if (textoCf !== null) {
    const depois = pinosDoContainerfile(textoCf);
    const baseTexto = lerDoCommit(raiz, sha, cf);
    const antes = baseTexto ? pinosDoContainerfile(baseTexto) : { pinos: [], digests: [], requisitos: [], isentos: [] };
    const python = [];
    const pythonAntes = [];
    for (const nome of depois.requisitos) {
      const caminho = `container/${nome}`;
      const conteudo = lerDoCommit(raiz, shaPr, caminho, todos.get(caminho));
      if (conteudo === null) { depois.problemas.push(`o Containerfile usa ${caminho}, que não existe`); continue; }
      const r = pinosDeRequisitos(conteudo, caminho, { exigirHash: true });
      python.push(...r.pinos);
      depois.problemas.push(...r.problemas);
      const velho = lerDoCommit(raiz, sha, caminho);
      if (velho) pythonAntes.push(...pinosDeRequisitos(velho, caminho).pinos);
    }
    if (depois.problemas.length > 0) {
      throw new Error(`${cf}: ${depois.problemas.join("; ")}. A conferência de idade não consegue ver todos os pinos, então não aprova. Restaure os pinos ou ajuste scripts/conferir-idade-pacotes.mjs se o formato mudou de propósito.`);
    }
    // requisitos que a base ainda tinha dentro do próprio Containerfile (formato antigo) não contam como pino anterior: o pacote é conferido como novo
    const mudouIsencao = JSON.stringify(depois.isentos) !== JSON.stringify(antes.isentos);
    let conferirIsencoes = mudouIsencao;
    for (const p of [...depois.pinos, ...python]) {
      const base = [...antes.pinos, ...pythonAntes];
      const mesmos = base.filter((a) => a.eco === p.eco && nomesIguais(p.eco, a.pacote, p.pacote));
      const onde = `${cf} (${p.rotulo})`;
      const iguais = mesmos.filter((a) => a.versao === p.versao);
      // Pino npm fora da espera: os binários por plataforma dele são conferidos junto (e de novo se a lista de isenções mudar).
      const isento = p.eco === "npm" && depois.isentos.includes(p.pacote);
      if (iguais.length === 0) {
        const olhaBinarios = p.eco === "npm" && depois.isentos.length > 0;
        conferirIsencoes ||= olhaBinarios;
        registra(p.eco, p.pacote, p.versao, mesmos.map((a) => a.versao), onde, null, { ...(p.hashes ? { hashes: p.hashes } : {}), ...(olhaBinarios ? { isentos: depois.isentos } : {}) });
      } else if (p.hashes) {
        // Mesma versão com hash que a base não tinha: o PyPI e o GitHub aceitam arquivo novo em versão antiga. Sem versão de base: o aviso tem de citar esta.
        const novosHashes = p.hashes.filter((h) => !iguais.some((a) => a.hashes?.includes(h)));
        if (novosHashes.length > 0) registra(p.eco, p.pacote, p.versao, [], onde, null, { hashes: novosHashes, arquivoNovo: true });
      } else if (isento && mudouIsencao) {
        registra(p.eco, p.pacote, p.versao, [], onde, null, { isentos: depois.isentos });
      }
    }
    if (conferirIsencoes && depois.isentos.length > 0) {
      isencoes = { nomes: depois.isentos, pinos: depois.pinos.filter((p) => p.eco === "npm").map(({ pacote, versao }) => ({ pacote, versao })) };
    }
    const novo = depois.digests[0];
    const digestsBase = antes.digests.filter((d) => d.nome === novo.nome && d.tag === novo.tag).map((d) => d.digest);
    if (!digestsBase.includes(novo.digest)) {
      registra("digest", `${novo.nome}:${novo.tag}`, novo.digest, digestsBase, `${cf} (FROM)`);
    }
  } else {
    throw new Error(`não achei ${cf} no commit do PR; a conferência dos pinos da imagem não tem o que ler.`);
  }
  const pedidos = [...novos.values()].map((e) => ({ ...e, onde: [...e.onde], problemas: [...e.problemas] }));
  // A lista de isenções vale para a imagem inteira: é conferida contra todos os pinos npm, não só contra os novos.
  if (isencoes) pedidos.isencoes = isencoes;
  return pedidos;
}

export function lerUrgentes(raiz, commit = "HEAD") {
  const caminho = "seguranca/pacotes-urgentes.json";
  const sha = git(raiz, ["rev-parse", "--verify", "--end-of-options", `${commit}^{commit}`]).trim();
  const texto = lerDoCommit(raiz, sha, caminho);
  if (texto === null) return [];
  let j;
  try {
    j = JSON.parse(texto);
  } catch {
    throw new Error(`${caminho} não é um JSON válido. Corrija o arquivo.`);
  }
  if (j?.versao !== 1 || !Array.isArray(j.urgentes)) {
    throw new Error(`${caminho} precisa ser {"versao":1,"urgentes":[...]}.`);
  }
  j.urgentes.forEach((u, i) => {
    const bom = u && ECOSSISTEMAS_URGENTES.includes(u.ecossistema) && typeof u.pacote === "string" && RE_VERSAO.test(String(u.versao)) && RE_AVISO.test(String(u.aviso));
    if (!bom) {
      throw new Error(`${caminho}, item ${i + 1}: use ecossistema (${ECOSSISTEMAS_URGENTES.join("|")}), pacote, versao e aviso no formato CVE-AAAA-NNNN ou GHSA-xxxx-xxxx-xxxx.`);
    }
  });
  return j.urgentes;
}

// ---------------------------------------------------------------------------
// Fontes reais (rede)
// ---------------------------------------------------------------------------

async function baixarCorpo(fonte, url, cabecalhos = {}, aceita = "application/json") {
  let ultimo = "";
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    try {
      const r = await fetch(url, {
        headers: { "user-agent": AGENTE, accept: aceita, ...cabecalhos },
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
      return Buffer.concat(partes).toString("utf8");
    } catch (e) {
      ultimo = e.cause?.code ? `${e.message} (${e.cause.code})` : e.message;
    }
  }
  throw new Error(`${fonte} não respondeu (${ultimo}). Tente de novo; se persistir, confira a data à mão.`);
}

async function baixarJson(fonte, url, cabecalhos = {}) {
  const corpo = await baixarCorpo(fonte, url, cabecalhos);
  return corpo === null ? null : JSON.parse(corpo);
}

const baixarTexto = (fonte, url) => baixarCorpo(fonte, url, {}, "text/plain");

const MAX_COMMITS_DIGEST = 60;

/** O digest é o do índice multi-arquitetura: está antes da primeira seção por plataforma ("### "), que lista amd64 e arm64. */
function indiceTem(texto, versao) {
  const indice = texto?.split(/^### /m)[0] ?? "";
  return indice.includes(`sha256:${versao}`) && /^\s*-\s+linux; amd64\s*$/m.test(indice) && /^\s*-\s+linux; arm64( variant v8)?\s*$/m.test(indice);
}

/**
 * Data em que um digest da imagem base chegou ao docker-library/repo-info: o commit mais antigo da corrida
 * ininterrupta de commits do arquivo repos/<imagem>/remote/<tag>.md que mostram esse digest. Se a corrida
 * vai até o fim da janela examinada, vale a data do commit mais antigo examinado (o digest tem pelo menos
 * essa idade). Levanta erro se não achar o digest em nenhum commit da janela.
 */
export async function dataDoDigest({ pacote, versao }, { listarCommits, lerArquivo }) {
  const [nome, tag] = pacote.split(":");
  const commits = (await listarCommits(`repos/${nome}/remote/${tag}.md`)).slice(0, MAX_COMMITS_DIGEST);
  let achado = null;
  for (const c of commits) {
    if (!/^[0-9a-f]{40}$/.test(c?.sha ?? "")) continue;
    const texto = await lerArquivo(c.sha, `repos/${nome}/remote/${tag}.md`);
    if (indiceTem(texto, versao)) achado = c;
    else if (achado) break;
  }
  const data = achado?.commit?.committer?.date ?? achado?.commit?.author?.date;
  if (!data) {
    throw new Error(`não achei, nos ${commits.length} commits mais recentes de docker-library/repo-info (repos/${nome}/remote/${tag}.md), o commit que trouxe o digest sha256:${versao.slice(0, 12)}... como índice da tag, com linux/amd64 e linux/arm64 (digest de uma plataforma só não serve); sem a data da publicação ele fica segurado`);
  }
  return new Date(data);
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
    /** `dist` (integrity e tarball) do manifesto oficial de uma versão npm. */
    async dist({ pacote, versao }) {
      return (await npm(pacote))?.versions?.[versao]?.dist ?? null;
    },
    /** optionalDependencies (os binários por plataforma) de uma versão npm, lidas do registro. */
    async opcionais({ pacote, versao }) {
      const manifesto = (await npm(pacote))?.versions?.[versao];
      if (!manifesto) throw new Error(`o registro do npm não tem o manifesto de ${pacote}@${versao}`);
      return manifesto.optionalDependencies ?? {};
    },
    async publicadoEm({ eco, pacote, versao, hashes }) {
      let texto = null;
      if (eco === "npm") {
        texto = (await npm(pacote))?.time?.[versao] ?? null;
      } else if (eco === "PyPI") {
        const j = await baixarJson("PyPI", `https://pypi.org/pypi/${encodeURIComponent(pacote)}/${encodeURIComponent(versao)}/json`);
        // A mais NOVA entre os arquivos travados: uma wheel pode ser acrescentada depois a uma versão antiga.
        const arquivos = j?.urls ?? [];
        const travados = (hashes ?? []).map((h) => {
          const a = arquivos.find((u) => u.digests?.sha256 === h);
          if (!a?.upload_time_iso_8601) throw new Error(`o PyPI não tem, em ${pacote} ${versao}, um arquivo com o hash sha256:${h.slice(0, 12)}...; regere o arquivo travado`);
          return a;
        });
        const datas = (hashes ? travados : arquivos).map((u) => u.upload_time_iso_8601).filter(Boolean).sort();
        texto = datas.at(-1) ?? null;
      } else if (eco === "node") {
        const item = ((await indiceNode("x")) ?? []).find((v) => v.version === `v${versao}`);
        // O índice só traz o dia: conta do fim dele, para nunca liberar antes da hora.
        return item?.date ? new Date(Date.parse(`${item.date}T00:00:00Z`) + DIA_MS) : null;
      } else if (eco === "digest") {
        return dataDoDigest({ pacote, versao }, {
          listarCommits: async (caminho) => baixarJson("GitHub (docker-library/repo-info)",
            `https://api.github.com/repos/docker-library/repo-info/commits?path=${encodeURIComponent(caminho)}&per_page=100`, token) ?? [],
          lerArquivo: (sha, caminho) => baixarTexto("GitHub (docker-library/repo-info)", `https://raw.githubusercontent.com/docker-library/repo-info/${sha}/${caminho}`),
        });
      } else if (eco === "gh") {
        const j = await baixarJson("GitHub (cli/cli)", `https://api.github.com/repos/cli/cli/releases/tags/${encodeURIComponent(`v${versao}`)}`, token);
        if (!hashes?.length) throw new Error(`o GitHub CLI ${versao} está sem o hash do .deb no Containerfile; preencha GH_SHA256_AMD64 e GH_SHA256_ARM64`);
        // Vale a data mais recente entre o arquivo e a release: um .deb pode ser trocado numa release antiga, ou esperar num rascunho.
        const datas = hashes.map((h) => {
          const [arq, sha256] = h.split(":");
          const nome = `gh_${versao}_linux_${arq}.deb`;
          const a = j?.assets?.find((x) => x.name === nome);
          if (!a) throw new Error(`a release v${versao} do cli/cli não tem o arquivo ${nome}`);
          if (!a.digest) throw new Error(`o GitHub não informa o digest de ${nome}, então não dá para conferir o hash do Containerfile`);
          if (a.digest !== `sha256:${sha256}`) throw new Error(`o hash de ${nome} no Containerfile (sha256:${sha256.slice(0, 12)}...) não é o do arquivo oficial; use o hash do checksums.txt da release`);
          const quando = [a.created_at, a.updated_at, j.published_at].map((d) => Date.parse(d));
          if (!quando.every(Number.isFinite)) throw new Error(`o GitHub não informa a data de ${nome}`);
          return Math.max(...quando);
        });
        return new Date(Math.max(...datas));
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
  if (p.eco === "digest") {
    if (!/^[0-9a-f]{64}$/.test(p.versao)) return `o digest '${p.versao.slice(0, 80)}' não é um sha256 de 64 caracteres hexadecimais`;
    if (!/^[a-z0-9][a-z0-9-]*:[A-Za-z0-9][A-Za-z0-9._-]*$/.test(p.pacote)) return `o nome da imagem '${p.pacote.slice(0, 80)}' tem formato estranho`;
    return null;
  }
  if (!RE_VERSAO.test(p.versao)) return `a versão '${p.versao}' tem formato estranho`;
  if (p.eco === "npm" && !RE_NPM.test(p.pacote)) return `o nome '${p.pacote}' não é um nome de pacote npm válido`;
  if (p.eco === "PyPI" && !RE_PYPI.test(p.pacote)) return `o nome '${p.pacote}' não é um nome de pacote Python válido`;
  return null;
}

/** Por que o lock de uma versão npm nova não bate com o registro oficial, ou null. */
async function problemaDoRegistro(pedido, fontes) {
  let dist;
  try {
    dist = await fontes.dist(pedido);
  } catch (e) {
    return `não consegui comparar o lock com o registro do npm: ${e.message}`;
  }
  if (typeof dist?.integrity !== "string" || typeof dist?.tarball !== "string") {
    return `o registro do npm não informa \`dist.integrity\` e \`dist.tarball\` de ${pedido.pacote}@${pedido.versao}, então não dá para conferir o lock`;
  }
  if (pedido.lock.some((l) => l.integrity !== dist.integrity)) return "o `integrity` do lock é diferente do `dist.integrity` do registro oficial; regere o lock com o npm 11";
  if (pedido.lock.some((l) => l.resolved !== dist.tarball)) return "o `resolved` do lock é diferente do `dist.tarball` do registro oficial; regere o lock com o npm 11";
  return null;
}

/** Confere todos os pedidos. Devolve [{pedido, estado, motivo}] na mesma ordem. */
export async function conferir(pedidos, { fontes, agora = new Date(), urgentes = [] }) {
  let kevCarregado;
  const carregaKev = () => (kevCarregado ??= fontes.kev().then((s) => ({ kev: s, erroKev: null }), (e) => ({ kev: null, erroKev: e.message })));
  const um = async (pedido) => {
    if (pedido.problemas?.length) return { pedido, estado: "reprovada", motivo: pedido.problemas.join("; ") };
    const invalido = nomeValido(pedido);
    if (invalido) return { pedido, estado: "reprovada", motivo: `${invalido}; não dá para consultar a data com segurança` };
    if (pedido.lock) {
      const problema = await problemaDoRegistro(pedido, fontes);
      if (problema) return { pedido, estado: "reprovada", motivo: problema };
    }
    let publicadoEm = null;
    let erroData = null;
    try {
      publicadoEm = await fontes.publicadoEm(pedido);
    } catch (e) {
      erroData = e.message;
    }
    const pedida = urgentes.find((u) => u.ecossistema === pedido.eco && u.pacote === pedido.pacote && u.versao === pedido.versao) ?? null;
    // Arquivo novo numa versão que a base já tinha nunca herda urgência: a correção já estava instalada.
    const urgente = pedido.arquivoNovo ? null : pedida;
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
    const r = decidir({ pedido, agora, publicadoEm, erroData, urgente, aviso, kev, erroKev });
    if (pedida && !urgente && r.estado === "segurada") r.motivo += "; arquivo novo numa versão que a base já tinha não passa pela via urgente";
    return { pedido, ...r };
  };
  const resultados = await emParalelo(pedidos, SIMULTANEOS, um);

  // Binários por plataforma dos pinos isentos: cada um novo tem a idade conferida e só herda a dispensa de um pino principal urgente.
  const comIsencao = resultados.filter((r) => r.pedido.isentos);
  const filhos = [];
  const naoConferida = (pacote, versao, onde, motivo) => filhos.push({ pedido: { eco: "npm", pacote, versao, anteriores: [], onde }, estado: "reprovada", motivo });
  const binarios = async ({ pacote, versao }) => Object.entries(await fontes.opcionais({ pacote, versao })).map(([nome, spec]) => {
    const alias = /^npm:((?:@[^@/]+\/)?[^@]+)@(.+)$/.exec(String(spec));
    return { pacote: alias?.[1] ?? nome, versao: alias?.[2] ?? String(spec) };
  });
  const semLista = (pacote, versao, onde, e) => naoConferida(`${pacote} (binários)`, versao, onde, `não consegui listar os binários por plataforma de ${pacote}@${versao}: ${e.message}`);
  for (const principal of comIsencao) {
    const { pacote, versao, onde, isentos } = principal.pedido;
    let lista;
    try {
      lista = await binarios(principal.pedido);
    } catch (e) {
      semLista(pacote, versao, onde, e);
      continue;
    }
    for (const b of lista) {
      if (!isentos.includes(pacote) && !isentos.includes(b.pacote)) continue;
      const filho = { eco: "npm", ...b, anteriores: [], onde: [...onde, `binário de ${pacote}`], problemas: [] };
      const r = await um(filho);
      if (r.estado === "segurada" && principal.estado === "urgente") {
        filhos.push({ pedido: filho, estado: "urgente", motivo: `${r.motivo}; acompanha ${pacote} ${versao}, urgente com aviso oficial` });
      } else filhos.push(r);
    }
  }
  if (pedidos.isencoes) {
    const { nomes, pinos } = pedidos.isencoes;
    const onde = ["container/Containerfile (min-release-age-exclude)"];
    const conhecidos = new Set(pinos.map((p) => p.pacote));
    let falhou = false;
    for (const pino of pinos) {
      try {
        for (const b of await binarios(pino)) conhecidos.add(b.pacote);
      } catch (e) {
        falhou = true;
        semLista(pino.pacote, pino.versao, onde, e);
      }
    }
    for (const nome of falhou ? [] : nomes) {
      if (!conhecidos.has(nome)) naoConferida(nome, "-", onde, "está isento da espera, mas não é um pino do Containerfile nem um binário por plataforma dele, então não foi conferido; tire a isenção");
    }
  }
  return [...resultados, ...filhos];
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
  if (pedidos.length === 0 && !pedidos.isencoes) {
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

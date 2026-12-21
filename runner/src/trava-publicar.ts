// Detecção de "publicar" para a trava da conversa (ver docs/TRAVA-DE-PUBLICACAO.md). Módulo sem efeito colateral na
// importação: recebe os comandos já separados por `comandosDe` (aspas tiradas, espaço de dentro de aspas virado
// NEUTRO) e diz se algum deles publica. Não executa nenhum processo: o branch atual, o upstream e o branch padrão do
// remoto são lidos dos arquivos do .git, e só quando o comando é mesmo um push.
//
// Não é um parser de shell. Um script que faz o envio por dentro, `bash -c "git push ..."` e a API do GitHub por
// outro caminho passam: a trava existe para o descuido, e a barreira que não depende do agente é a proteção do
// branch no GitHub.
import fs from "node:fs";
import path from "node:path";

export const NEUTRO = "\u0001";

export interface Publicacao {
  regra: string;
  /** O que foi segurado, em uma frase para a mensagem. */
  oQue: string;
  /** Não deu para saber o destino: a mensagem pede a forma explícita do comando. */
  indefinido?: boolean;
}

const LEITURA_MAX = 256 * 1024;

function lerTexto(arquivo: string): string | null {
  try {
    const fd = fs.openSync(arquivo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    try {
      if (!fs.fstatSync(fd).isFile()) return null;
      const buf = Buffer.alloc(LEITURA_MAX);
      const n = fs.readSync(fd, buf, 0, LEITURA_MAX, 0);
      return buf.subarray(0, n).toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

const semNeutro = (s: string) => s.split(NEUTRO).join(" ");

// ── prefixos e tokens ───────────────────────────────────────────────────────

interface Comando { nome: string; args: string[]; atribuicoes: string[] }

const PALAVRAS_DE_PREFIXO = new Set(["exec", "nohup", "time", "command", "builtin", "!", "then", "do", "else", "elif", "if", "while", "until"]);
const SUDO_COM_VALOR = new Set(["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U", "-T", "-R"]);

function desembrulhar(texto: string): Comando | null {
  const t = texto.split(/\s+/).filter(Boolean);
  const atribuicoes: string[] = [];
  while (t.length) {
    t[0] = t[0].replace(/^(?:\$\(|[({`])+/, "");
    if (!t[0]) { t.shift(); continue; }
    const k = t[0];
    if (PALAVRAS_DE_PREFIXO.has(k)) { t.shift(); continue; }
    if (k === "sudo" || k === "doas" || k === "env" || k === "nice") {
      t.shift();
      while (t.length && t[0].startsWith("-")) {
        const o = t.shift()!;
        if (SUDO_COM_VALOR.has(o) || (k === "env" && o === "-u") || (k === "nice" && o === "-n")) t.shift();
      }
      continue;
    }
    if (k === "timeout") {
      t.shift();
      while (t.length && t[0].startsWith("-")) t.shift();
      t.shift();
      continue;
    }
    if (/^[A-Za-z_]\w*=/.test(k)) { atribuicoes.push(k); t.shift(); continue; }
    break;
  }
  if (!t.length) return null;
  return { nome: path.basename(t[0]), args: t.slice(1), atribuicoes };
}

// ── leitura do .git ─────────────────────────────────────────────────────────

interface Repo { gitDir: string; comum: string }

function resolverGitDir(cwd: string, gitDirExplicito: string | null): Repo | null {
  let gitDir: string | null = null;
  if (gitDirExplicito) gitDir = gitDirExplicito;
  else {
    let d = cwd;
    for (let i = 0; i < 64; i++) {
      const g = path.join(d, ".git");
      try {
        const l = fs.lstatSync(g);
        if (l.isDirectory()) { gitDir = g; break; }
        if (l.isFile()) {
          const m = /^gitdir:\s*(.+)$/m.exec(lerTexto(g) ?? "");
          if (!m) return null;
          gitDir = path.resolve(d, m[1].trim());
          break;
        }
      } catch { /* sem .git neste nível */ }
      const pai = path.dirname(d);
      if (pai === d) break;
      d = pai;
    }
  }
  if (!gitDir) return null;
  const cd = lerTexto(path.join(gitDir, "commondir"));
  const comum = cd ? path.resolve(gitDir, cd.trim()) : gitDir;
  return { gitDir, comum };
}

function branchAtual(r: Repo): string | null {
  const m = /^ref:\s*refs\/heads\/(\S+)/.exec(lerTexto(path.join(r.gitDir, "HEAD")) ?? "");
  return m ? m[1] : null;
}

type Config = Map<string, string[]>;

// INI mínimo do .git/config: [secao], [secao "sub"], chave = valor. Nomes de seção e de chave sem diferença de caixa.
function lerConfig(r: Repo): Config {
  const cfg: Config = new Map();
  const txt = lerTexto(path.join(r.comum, "config")) ?? "";
  let prefixo = "";
  for (const bruta of txt.split("\n")) {
    const l = bruta.trim();
    if (!l || l[0] === "#" || l[0] === ";") continue;
    const s = /^\[\s*([^\s\]"]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(l);
    if (s) { prefixo = s[1].toLowerCase() + (s[2] !== undefined ? "." + s[2] : "") + "."; continue; }
    const kv = /^([A-Za-z][\w-]*)\s*(?:=\s*(.*))?$/.exec(l);
    if (!kv || !prefixo) continue;
    const valor = (kv[2] ?? "true").replace(/\s+[#;].*$/, "").trim().replace(/^"(.*)"$/, "$1");
    const chave = prefixo + kv[1].toLowerCase();
    cfg.set(chave, [...(cfg.get(chave) ?? []), valor]);
  }
  return cfg;
}

function padraoDoRemoto(r: Repo | null, remoto: string): string | null {
  if (!r || !/^[\w.-]+$/.test(remoto)) return null;
  const m = new RegExp("^ref:\\s*refs/remotes/" + remoto.replace(/\./g, "\\.") + "/(\\S+)").exec(lerTexto(path.join(r.comum, "refs", "remotes", remoto, "HEAD")) ?? "");
  return m ? m[1] : null;
}

// ── git push ────────────────────────────────────────────────────────────────

const GIT_GLOBAL_COM_VALOR = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env", "--exec-path"]);
const PUSH_COM_VALOR = new Set(["-o", "--push-option", "--receive-pack", "--exec", "--repo"]);
const REGRA_PUSH = "publicar-git-push";
const NOME_DE_TAG = /^v\d+\.\d+/;

interface Globais { i: number; cwd: string | null; gitDirExplicito: string | null; sobrescritas: Map<string, string> }

// Opções globais do git antes do subcomando (-C, -c, --git-dir, GIT_DIR=): `i` é o índice do subcomando em c.args.
function globaisDoGit(c: Comando, cwdEntrada: string | null): Globais {
  let cwd = cwdEntrada;
  let gitDirExplicito: string | null = null;
  const sobrescritas = new Map<string, string>();
  const a = c.args;
  let i = 0;
  const g = c.atribuicoes.find((x) => x.startsWith("GIT_DIR="));
  if (g) gitDirExplicito = semNeutro(g.slice(8));
  while (i < a.length && a[i].startsWith("-")) {
    const o = a[i];
    const [nome, valorColado] = o.includes("=") ? [o.slice(0, o.indexOf("=")), o.slice(o.indexOf("=") + 1)] : [o, null];
    let valor = valorColado;
    if (GIT_GLOBAL_COM_VALOR.has(nome) && valor === null && nome !== "--exec-path") { valor = a[++i] ?? ""; }
    if (nome === "-C") cwd = cwd === null ? null : path.resolve(cwd, semNeutro(valor ?? ""));
    else if (nome === "-c" && valor) { const k = semNeutro(valor); const e = k.indexOf("="); if (e > 0) sobrescritas.set(k.slice(0, e).toLowerCase(), k.slice(e + 1)); }
    else if (nome === "--git-dir" && valor) gitDirExplicito = path.resolve(cwd ?? "/", semNeutro(valor));
    i++;
  }
  return { i, cwd, gitDirExplicito, sobrescritas };
}

const COM_VARIAVEL = /[$`]/;

/** Branches que um checkout ou switch anterior, na mesma chamada, passou a ter como atual, por repositório (gitDir). null = não dá para saber. */
type Trocas = Map<string, string | null>;

function analisarTroca(c: Comando, cwdEntrada: string | null, trocas: Trocas): void {
  const g = globaisDoGit(c, cwdEntrada);
  const sub = c.args[g.i];
  if (sub !== "checkout" && sub !== "switch") return;
  const resto = c.args.slice(g.i + 1);
  if (resto.includes("--")) return; // `git checkout -- arquivo` não troca de branch
  let alvo: string | null | undefined;
  const posicionais: string[] = [];
  for (let k = 0; k < resto.length; k++) {
    const o = resto[k];
    if (["-b", "-B", "-c", "-C", "--create", "--force-create"].includes(o)) { alvo = resto[k + 1] ?? null; posicionais.length = 0; break; }
    if (o === "--detach" || o === "-d") { alvo = null; break; }
    if (o.startsWith("-") && o !== "-") continue;
    posicionais.push(o);
  }
  if (alvo === undefined) {
    if (!posicionais.length) return;
    if (sub === "checkout" && posicionais.length > 1) return; // `git checkout <origem> <arquivo>` restaura arquivo
    alvo = posicionais[0];
  }
  if (alvo !== null) { alvo = semNeutro(alvo); if (alvo === "-" || COM_VARIAVEL.test(alvo) || alvo.includes("@{")) alvo = null; }
  const repo = g.cwd === null && !g.gitDirExplicito ? null : resolverGitDir(g.cwd ?? "/", g.gitDirExplicito);
  if (repo) trocas.set(repo.gitDir, alvo);
}

function analisarPush(c: Comando, cwdEntrada: string | null, trocas: Trocas): Publicacao | null {
  const { i, cwd, gitDirExplicito, sobrescritas } = globaisDoGit(c, cwdEntrada);
  const a = c.args;
  if (a[i] !== "push") return null;
  const resto = a.slice(i + 1);

  let todos = false;
  let tags = false;
  let remoto: string | null = null;
  const posicionais: string[] = [];
  for (let j = 0; j < resto.length; j++) {
    const o = resto[j];
    if (o === "--") { posicionais.push(...resto.slice(j + 1)); break; }
    if (o.startsWith("--")) {
      const [nome, v] = o.includes("=") ? [o.slice(0, o.indexOf("=")), o.slice(o.indexOf("=") + 1)] : [o, null];
      if (nome === "--dry-run") return null;
      if (nome === "--all" || nome === "--mirror") todos = true;
      else if (nome === "--tags" || nome === "--follow-tags") tags = true;
      if (PUSH_COM_VALOR.has(nome)) {
        const valor = v ?? resto[++j] ?? "";
        if (nome === "--repo") remoto = semNeutro(valor);
      }
      continue;
    }
    if (o.startsWith("-") && o.length > 1) {
      if (/^-[A-Za-z0-9]*n/.test(o)) return null;
      if (o === "-o") j++;
      continue;
    }
    posicionais.push(o);
  }
  if (todos) return { regra: REGRA_PUSH, oQue: "git push de todos os branches (--all ou --mirror), que inclui o principal" };
  if (tags) return { regra: REGRA_PUSH, oQue: "git push de tags (--tags ou --follow-tags)" };

  let refspecs: string[];
  if (remoto !== null) refspecs = posicionais.map(semNeutro);
  else { remoto = posicionais.length ? semNeutro(posicionais[0]) : null; refspecs = posicionais.slice(1).map(semNeutro); }

  const repo = cwd === null && !gitDirExplicito ? null : resolverGitDir(cwd ?? "/", gitDirExplicito);
  const cfg = repo ? lerConfig(repo) : new Map<string, string[]>();
  const atual = repo ? (trocas.has(repo.gitDir) ? trocas.get(repo.gitDir)! : branchAtual(repo)) : null;
  const cfgUm = (k: string) => sobrescritas.get(k) ?? cfg.get(k)?.[cfg.get(k)!.length - 1];

  const remotoEfetivo = remoto ?? (atual ? cfgUm(`branch.${atual}.pushremote`) ?? cfgUm("remote.pushdefault") ?? cfgUm(`branch.${atual}.remote`) : null) ?? "origin";
  const protegidos = new Set(["main", "master"]);
  const padrao = padraoDoRemoto(repo, remotoEfetivo);
  if (padrao) protegidos.add(padrao);
  const indefinido = (): Publicacao => ({ regra: REGRA_PUSH + "-indefinido", oQue: "git push sem destino explícito, e não consegui saber para qual branch ele vai", indefinido: true });

  // Variável, substituição ou crase: o valor só existe na hora de rodar.
  if (COM_VARIAVEL.test(remoto ?? "") || refspecs.some((x) => COM_VARIAVEL.test(x))) return indefinido();

  // `tag <nome>` depois do remoto.
  const iTag = refspecs.indexOf("tag");
  if (iTag >= 0 && refspecs[iTag + 1] !== undefined) return { regra: REGRA_PUSH, oQue: "git push de uma tag" };

  if (!refspecs.length) {
    const doConfig = sobrescritas.has(`remote.${remotoEfetivo}.push`) ? [sobrescritas.get(`remote.${remotoEfetivo}.push`)!] : cfg.get(`remote.${remotoEfetivo}.push`);
    if (doConfig?.length) refspecs = doConfig;
    else {
      if (!repo) return indefinido();
      const modo = (cfgUm("push.default") ?? "simple").toLowerCase();
      if (modo === "nothing") return null;
      if (modo === "matching") return { regra: REGRA_PUSH, oQue: "git push com push.default=matching, que envia todos os branches iguais, inclusive o principal" };
      if (!atual) return indefinido();
      const m = /^refs\/heads\/(.+)$/.exec(cfgUm(`branch.${atual}.merge`) ?? "");
      const upstream = m ? m[1] : null;
      const candidatos = modo === "upstream" || modo === "tracking" ? (upstream ? [upstream] : []) : modo === "current" ? [atual] : [atual, ...(upstream ? [upstream] : [])];
      const alvo = candidatos.find((b) => protegidos.has(b));
      return alvo ? { regra: REGRA_PUSH, oQue: `git push sem destino explícito, que vai para o branch principal (${alvo})` } : null;
    }
  }

  for (const bruto of refspecs) {
    let r = bruto.replace(/^\+/, "");
    let dst: string;
    const dois = r.indexOf(":");
    if (dois >= 0) dst = r.slice(dois + 1);
    else if (r === "HEAD" || r === "@") {
      if (!atual) return indefinido();
      dst = atual;
    } else dst = r;
    if (!dst) return indefinido();
    if (dst.includes("*")) return { regra: REGRA_PUSH, oQue: "git push com padrão de refs (*), que pode alcançar o branch principal" };
    if (dst === "HEAD" || dst === "@") { if (!atual) return indefinido(); dst = atual; }
    if (dst.startsWith("refs/tags/")) return { regra: REGRA_PUSH, oQue: "git push de uma tag" };
    if (dst.startsWith("refs/")) {
      if (!dst.startsWith("refs/heads/")) continue;
      dst = dst.slice("refs/heads/".length);
    } else if (NOME_DE_TAG.test(dst) && dois < 0) {
      return { regra: REGRA_PUSH, oQue: "git push de um nome que parece tag (" + dst.split(/[^\w.+-]/)[0] + ")" };
    }
    if (protegidos.has(dst)) return { regra: REGRA_PUSH, oQue: `git push para o branch principal (${dst})` };
  }
  return null;
}

// ── gh ──────────────────────────────────────────────────────────────────────

const GH_COM_VALOR = new Set(["-R", "--repo", "-X", "--method", "-f", "--raw-field", "-F", "--field", "-H", "--header", "--input", "-q", "--jq", "-t", "--template", "--hostname", "--cache", "-p", "--preview"]);

function analisarGh(c: Comando, cwd: string | null): Publicacao | null {
  const pos: string[] = [];
  const campos: string[] = [];
  let metodo = "";
  let temInput = false;
  let temCampo = false;
  let desligaAuto = false;
  const a = c.args;
  for (let i = 0; i < a.length; i++) {
    const o = a[i];
    if (!o.startsWith("-") || o === "-") { pos.push(o); continue; }
    const igual = o.indexOf("=");
    const nome = o.startsWith("--") && igual > 0 ? o.slice(0, igual) : o;
    let valor: string | null = o.startsWith("--") && igual > 0 ? o.slice(igual + 1) : null;
    if (nome === "--disable-auto") desligaAuto = true;
    if (!GH_COM_VALOR.has(nome)) continue;
    if (valor === null) valor = a[++i] ?? "";
    if (nome === "-X" || nome === "--method") metodo = semNeutro(valor).toUpperCase();
    else if (nome === "--input") temInput = true;
    else if (nome === "-f" || nome === "-F" || nome === "--field" || nome === "--raw-field") { temCampo = true; campos.push(semNeutro(valor)); }
  }
  const [grupo, sub] = pos;
  if (grupo === "pr" && sub === "merge") return desligaAuto ? null : { regra: "publicar-gh-pr-merge", oQue: "gh pr merge (junta o pull request)" };
  if (grupo === "release" && ["create", "edit", "upload", "delete", "delete-asset"].includes(sub ?? "")) return { regra: "publicar-gh-release", oQue: `gh release ${sub}` };
  if (grupo !== "api" || !sub) return null;

  if (/^\/?graphql$/.test(semNeutro(sub)) && /\b(?:mergePullRequest|enablePullRequestAutoMerge|createRelease|updateRef|createCommitOnBranch)\b/.test(semNeutro(a.join(" ")))) {
    return { regra: "publicar-gh-api", oQue: "gh api graphql com uma mutação que publica (merge, release ou alteração de ref)" };
  }
  const escrita = metodo ? !["GET", "HEAD"].includes(metodo) : (temCampo || temInput);
  if (!escrita) return null;
  let p = semNeutro(sub).replace(/^https?:\/\/[^/]+/, "").replace(/\?.*$/, "").replace(/^\/+/, "");
  p = p.replace(/^repos\/[^/]+\/[^/]+\//, "").replace(/^repositories\/[^/]+\//, "");
  const api = (oQue: string): Publicacao => ({ regra: "publicar-gh-api", oQue });
  if (/^pulls\/[^/]+\/merge$/.test(p)) return api("gh api que junta um pull request");
  if (p === "merges") return api("gh api que faz merge de branches (/merges)");
  if (/^releases(\/|$)/.test(p)) return api("gh api que mexe numa release");
  const repo = cwd === null ? null : resolverGitDir(cwd, null);
  const protegidos = new Set(["main", "master"]);
  const padrao = padraoDoRemoto(repo, "origin");
  if (padrao) protegidos.add(padrao);
  const ref = (nome: string): Publicacao | null => {
    if (nome.startsWith("tags/") || nome.startsWith("refs/tags/")) return api("gh api que cria ou altera uma tag");
    const b = nome.replace(/^refs\//, "").replace(/^heads\//, "");
    return protegidos.has(b) ? api(`gh api que altera o branch principal (${b})`) : null;
  };
  if (p === "git/refs") {
    const f = campos.map((x) => /^ref=(.*)$/.exec(x)).find(Boolean);
    if (!f) return api("gh api em /git/refs sem o campo ref visível, que pode mexer no branch principal ou numa tag");
    return ref(f[1].replace(/^refs\/(?=heads\/|tags\/)/, ""));
  }
  const m = /^git\/refs\/(.+)$/.exec(p);
  if (m) return ref(m[1]);
  return null;
}

// ── npm, pnpm, yarn, bun ────────────────────────────────────────────────────

function analisarPublish(c: Comando): Publicacao | null {
  if (!["npm", "pnpm", "yarn", "bun"].includes(c.nome)) return null;
  let pendente = false;
  let achou = false;
  for (const k of c.args) {
    if (k.startsWith("-")) { pendente = !k.includes("="); continue; }
    if (k === "publish") { achou = true; break; }
    if (pendente) { pendente = false; continue; }
    if (c.nome === "yarn" && k === "npm") continue;
    break;
  }
  if (!achou || c.args.some((k) => k === "--dry-run")) return null;
  return { regra: "publicar-npm", oQue: `${c.nome} publish` };
}

// ── entrada ─────────────────────────────────────────────────────────────────

const PARECE_PUBLICAR = /git|gh|npm|pnpm|yarn|bun/;

/**
 * O primeiro comando da chamada que publica, ou null. `cwd` é a pasta do evento; um `cd` antes vale para os seguintes, e um
 * `git checkout|switch` antes muda o branch atual que o push vai considerar. `separar` divide um texto em comandos (o
 * `comandosDe` da trava): serve para o argumento de `bash -c`, reanalisado um nível só.
 */
export function acharPublicacao(comandos: string[], cwdDoEvento: string, separar: (texto: string) => string[]): Publicacao | null {
  return varrer(comandos, cwdDoEvento, new Map(), 0, separar);
}

const SHELLS = new Set(["bash", "sh", "zsh", "dash"]);

function varrer(comandos: string[], cwdInicial: string | null, trocas: Trocas, nivel: number, separar: (texto: string) => string[]): Publicacao | null {
  if (!comandos.some((x) => PARECE_PUBLICAR.test(x))) return null;
  let cwd = cwdInicial;
  for (const texto of comandos) {
    const c = desembrulhar(texto);
    if (!c) continue;
    if (c.nome === "cd" || c.nome === "pushd") {
      const alvo = c.args.find((x) => !x.startsWith("-"));
      if (!alvo || /[$`~]|^-$/.test(alvo) || cwd === null) cwd = null;
      else cwd = path.resolve(cwd, semNeutro(alvo));
      continue;
    }
    if (SHELLS.has(c.nome) && nivel === 0) {
      // bash -c "...", sh -lc '...': o primeiro argumento depois de um grupo de opções com `c` é o comando.
      const ic = c.args.findIndex((x) => /^-[A-Za-z]*c[A-Za-z]*$/.test(x));
      if (ic >= 0 && c.args[ic + 1] !== undefined) {
        const r = varrer(separar(semNeutro(c.args[ic + 1])), cwd, new Map(trocas), 1, separar);
        if (r) return r;
      }
      continue;
    }
    if (c.nome === "git") analisarTroca(c, cwd, trocas);
    const r = c.nome === "git" ? analisarPush(c, cwd, trocas) : c.nome === "gh" ? analisarGh(c, cwd) : analisarPublish(c);
    if (r) return r;
  }
  return null;
}

export function ehFerramentaMcpDePublicar(nome: unknown): boolean {
  return typeof nome === "string" && nome.startsWith("mcp__") && /(?:merge_pull_request|create_release)$/.test(nome);
}

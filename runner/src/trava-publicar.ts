// Detecção de "publicar" para a trava da conversa (ver docs/TRAVA-DE-PUBLICACAO.md). Módulo sem efeito colateral na
// importação: recebe os comandos já separados por `comandosDe` (aspas tiradas, espaço de dentro de aspas virado
// NEUTRO) e diz se algum deles publica. Não executa nenhum processo: o padrão do remoto e o push.followTags são
// lidos dos arquivos do .git, e só quando o comando é mesmo um push.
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

// Padrão do remoto, lido do .git quando o clone o gravou. Sem esse arquivo vale só a lista fixa.
function padraoDoRemoto(r: Repo | null, remoto: string): string | null {
  if (!r || !/^[\w.-]+$/.test(remoto)) return null;
  const txt = (lerTexto(path.join(r.comum, "refs", "remotes", remoto, "HEAD")) ?? "").trim();
  const prefixo = `ref: refs/remotes/${remoto}/`;
  return txt.startsWith(prefixo) && txt.length > prefixo.length ? txt.slice(prefixo.length).split(/\s/)[0] : null;
}

const PROTEGIDOS = ["main", "master", "trunk"];
const protegidosDe = (r: Repo | null, remoto: string): Set<string> => {
  const s = new Set(PROTEGIDOS);
  const padrao = padraoDoRemoto(r, remoto);
  if (padrao) s.add(padrao.toLowerCase());
  return s;
};

// `push.followTags` ligado no .git/config ou no ~/.gitconfig: o push levaria tags junto, a não ser com --no-follow-tags.
function followTagsLigado(r: Repo | null): boolean {
  const arquivos = [process.env.HOME ? path.join(process.env.HOME, ".gitconfig") : "", r ? path.join(r.comum, "config") : ""].filter(Boolean);
  for (const f of arquivos) {
    let secao = "";
    for (const bruta of (lerTexto(f) ?? "").split("\n")) {
      const l = bruta.trim();
      const s = /^\[\s*([^\s\]"]+)/.exec(l);
      if (s) { secao = s[1].toLowerCase(); continue; }
      const kv = /^followtags\s*(?:=\s*(.*))?$/i.exec(l);
      if (secao === "push" && kv && !/^(?:false|no|off|0)\b/i.test((kv[1] ?? "true").trim())) return true;
    }
  }
  return false;
}

// ── git push ────────────────────────────────────────────────────────────────

const GIT_GLOBAL_COM_VALOR = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env", "--exec-path"]);
const REGRA_PUSH = "publicar-git-push";
// Opções que não mudam o destino nem o que é enviado. Toda outra opção nega.
const OPCOES_PUSH = new Set(["-u", "--set-upstream", "-v", "--verbose", "-q", "--quiet", "--progress", "-f", "--force", "--no-verify", "--no-follow-tags", "--dry-run", "-n"]);
const OPCAO_CURTA = /^-[ufvqn]+$/;
const FORCE_LEASE = /^--force-with-lease(?:=[\w./:@^~-]*)?$/;
const REFSPEC = /^\+?([\w./@^~-]*):refs\/heads\/([\w./-]+)$/;

const NEGA_PUSH: Publicacao = {
  regra: REGRA_PUSH,
  oQue: "um git push fora da única forma aceita sem o dono: git push <remoto> <origem>:refs/heads/<seu-branch>, com um branch que não seja main, master, trunk nem o padrão do remoto",
};

// Opções globais do git antes do subcomando (-C, --git-dir, GIT_DIR=): `i` é o índice do subcomando em c.args.
// `-c` e `--config-env` mudam a configuração do git só para esta chamada: o push com eles nega.
function globaisDoGit(c: Comando, cwdEntrada: string | null): { i: number; cwd: string | null; gitDirExplicito: string | null; comConfig: boolean } {
  let cwd = cwdEntrada;
  let gitDirExplicito: string | null = null;
  let comConfig = false;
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
    else if (nome === "-c" || nome === "--config-env") comConfig = true;
    else if (nome === "--git-dir" && valor) gitDirExplicito = path.resolve(cwd ?? "/", semNeutro(valor));
    i++;
  }
  return { i, cwd, gitDirExplicito, comConfig };
}

function analisarPush(c: Comando, cwdEntrada: string | null): Publicacao | null {
  const { i, cwd, gitDirExplicito, comConfig } = globaisDoGit(c, cwdEntrada);
  const a = c.args;
  if (a[i] !== "push") return null;
  if (comConfig) return NEGA_PUSH;

  let semFollowTags = false;
  const posicionais: string[] = [];
  for (const bruto of a.slice(i + 1)) {
    const o = semNeutro(bruto);
    if (o.startsWith("-")) {
      if (o === "--no-follow-tags") semFollowTags = true;
      if (!OPCOES_PUSH.has(o) && !OPCAO_CURTA.test(o) && !FORCE_LEASE.test(o)) return NEGA_PUSH;
    } else posicionais.push(o);
  }
  const [remoto, ...refspecs] = posicionais;
  if (!remoto || !/^\w[\w.-]*$/.test(remoto) || !refspecs.length) return NEGA_PUSH;

  const repo = cwd === null && !gitDirExplicito ? null : resolverGitDir(cwd ?? "/", gitDirExplicito);
  if (!semFollowTags && followTagsLigado(repo)) return NEGA_PUSH;
  const protegidos = protegidosDe(repo, remoto);
  for (const r of refspecs) {
    const m = REFSPEC.exec(r);
    if (!m || protegidos.has(m[2].toLowerCase()) || m[2] === "HEAD") return NEGA_PUSH;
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
  // A consulta vem de arquivo ou da entrada padrão: não dá para saber se publica.
  if (/^\/?graphql$/.test(semNeutro(sub)) && (temInput || campos.some((x) => /^[^=]+=@/.test(x)))) {
    return { regra: "publicar-gh-api", oQue: "gh api graphql com a consulta em arquivo ou na entrada padrão, que não consigo conferir" };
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
  const protegidos = protegidosDe(repo, "origin");
  const ref = (nome: string): Publicacao | null => {
    if (nome.startsWith("tags/") || nome.startsWith("refs/tags/")) return api("gh api que cria ou altera uma tag");
    const b = nome.replace(/^refs\//, "").replace(/^heads\//, "");
    return protegidos.has(b.toLowerCase()) ? api(`gh api que altera o branch principal (${b})`) : null;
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
 * O primeiro comando da chamada que publica, ou null. `cwd` é a pasta do evento; um `cd` antes vale para os seguintes.
 * `separar` divide um texto em comandos (o `comandosDe` da trava): serve para o argumento de `bash -c`, reanalisado um nível só.
 */
export function acharPublicacao(comandos: string[], cwdDoEvento: string, separar: (texto: string) => string[]): Publicacao | null {
  return varrer(comandos, cwdDoEvento, 0, separar);
}

const SHELLS = new Set(["bash", "sh", "zsh", "dash"]);

function varrer(comandos: string[], cwdInicial: string | null, nivel: number, separar: (texto: string) => string[]): Publicacao | null {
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
        const r = varrer(separar(semNeutro(c.args[ic + 1])), cwd, 1, separar);
        if (r) return r;
      }
      continue;
    }
    const r = c.nome === "git" ? analisarPush(c, cwd) : c.nome === "gh" ? analisarGh(c, cwd) : analisarPublish(c);
    if (r) return r;
  }
  return null;
}

export function ehFerramentaMcpDePublicar(nome: unknown): boolean {
  return typeof nome === "string" && nome.startsWith("mcp__") && /(?:merge_pull_request|create_release)$/.test(nome);
}

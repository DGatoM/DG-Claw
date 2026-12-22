// Detecção de "publicar" para a trava da conversa (ver docs/TRAVA-DE-PUBLICACAO.md). Módulo sem efeito colateral na
// importação e sem leitura de disco: recebe os comandos já separados por `comandosDe` (aspas tiradas, espaço de dentro
// de aspas virado NEUTRO) e diz se algum deles publica.
//
// A regra é aceitar só a forma conhecida, nunca listar o que é perigoso: uma lista de proibidos nunca fecha. Fora da
// forma aceita, o comando espera o dono. Não é um parser de shell, e a trava segura o descuido; um script que faz o
// envio por dentro, xargs, curl na API do GitHub ou uma mensagem forjada ficam para a proteção do branch no GitHub e
// para o token sem permissão de publicar.
export const NEUTRO = "\u0001";

export interface Publicacao {
  regra: string;
  /** O que foi segurado, em uma frase para a mensagem. */
  oQue: string;
}

const semNeutro = (s: string) => s.split(NEUTRO).join(" ");

/** Texto que pode ser o começo de uma publicação: sem ele a análise nem começa. */
export const PARECE_PUBLICAR = /git|gh|npm|pnpm|yarn|bun|publicar-sozinho/;

// ── prefixos e tokens ───────────────────────────────────────────────────────

/** O que fica no lugar de uma substituição de comando (ver `dividirSubstituicoes`). */
const MARCADOR = "$()";

interface Comando { nome: string; args: string[]; atribuicoes: string[] }

const PALAVRAS_DE_PREFIXO = new Set(["exec", "nohup", "time", "command", "builtin", "!", "then", "do", "else", "elif", "if", "while", "until"]);
const REDIRECIONAMENTO = /^\d*(?:>>?\|?|<)(.*)$/;
const SUDO_COM_VALOR = new Set(["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U", "-T", "-R"]);

function desembrulhar(texto: string): Comando | null {
  // `push>log` é `push > log` para o shell: o operador colado a uma palavra vira outro token.
  const t = texto.replace(/([^\s<>\d])([<>])/g, "$1 $2").split(/\s+/).filter(Boolean);
  const atribuicoes: string[] = [];
  while (t.length) {
    if (t[0] === MARCADOR) { t.shift(); continue; } // uma substituição vazia no começo deixa o próximo token virar o comando
    t[0] = t[0].replace(/^(?:\$\(|[({`])+/, "");
    if (!t[0]) { t.shift(); continue; }
    // `/usr/bin/env git push` é o mesmo que `env git push`: o prefixo vale pelo nome do programa.
    const k = /^\/[^=\s]*\/(?:sudo|doas|env|nice|nohup|time|timeout)$/.test(t[0]) ? t[0].slice(t[0].lastIndexOf("/") + 1) : t[0];
    if (PALAVRAS_DE_PREFIXO.has(k)) { t.shift(); continue; }
    // Redirecionamento antes do comando (`2>/dev/null git push`): sai ele e, quando vem separado, o arquivo. O `&` de `2>&1`
    // divide comandos, então sobra só o número.
    const redir = REDIRECIONAMENTO.exec(k);
    if (redir) { t.shift(); if (!redir[1]) t.shift(); continue; }
    if (/^\d+$/.test(k)) { t.shift(); continue; }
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
  const nome = t[0].slice(t[0].lastIndexOf("/") + 1);
  const args = argumentosDe(t.slice(1));
  // `corepack pnpm publish` e `corepack pnpm@9.1.0 publish` rodam o pnpm: quem conta é ele.
  if (nome === "corepack" && args.length) return { nome: args[0].split("@")[0], args: args.slice(1), atribuicoes };
  return { nome, args, atribuicoes };
}

/** As palavras que o comando recebe de verdade. O shell tira o redirecionamento antes de rodar o comando, onde quer que ele esteja (`git 2>erros.log push`). */
function argumentosDe(tokens: string[]): string[] {
  const saida: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const redir = REDIRECIONAMENTO.exec(tokens[i]);
    // Em `(cd repo && git push)` o parêntese que fecha o subshell vem colado à última palavra.
    if (!redir) saida.push(tokens[i].endsWith(MARCADOR) || tokens[i].includes("(") ? tokens[i] : tokens[i].replace(/\)+$/, ""));
    else if (!redir[1]) i++;
  }
  return saida;
}

// ── substituição de comando ─────────────────────────────────────────────────

interface Quadro { texto: string; aspa: string; parenteses: number; tipo: "raiz" | "parentese" | "crase" }

const quadro = (tipo: Quadro["tipo"]): Quadro => ({ texto: "", aspa: "", parenteses: 0, tipo });

// Um percurso só, com pilha: o hook tem 3 s e, passado o prazo, a chamada passa.
// `corpo`: o texto é o corpo de um heredoc, onde `#`, `<(` e `>(` de fora de uma substituição são texto comum.
function percorrer(t: string, corpo = false): string[] {
  const pilha = [quadro("raiz")];
  const fechados: string[] = [];
  for (let i = 0; i < t.length; i++) {
    const q = pilha[pilha.length - 1];
    const ch = t[i];
    const literal = corpo && q.tipo === "raiz";
    if (q.aspa === "'") {
      q.texto += ch;
      if (ch === "'") q.aspa = "";
    } else if (ch === "\\") {
      q.texto += t.slice(i, i + 2);
      i++;
    } else if (ch === "`" && q.tipo === "crase" && !q.aspa) {
      fechados.push(pilha.pop()!.texto);
    } else if (ch === "`" || (t[i + 1] === "(" && (ch === "$" || (!q.aspa && !literal && (ch === "<" || ch === ">"))))) {
      q.texto += MARCADOR;
      if (ch !== "`") i++;
      pilha.push(quadro(ch === "`" ? "crase" : "parentese"));
    } else if (q.aspa) {
      q.texto += ch;
      if (ch === q.aspa) q.aspa = "";
    } else if (ch === "#" && !literal && (!q.texto || /\s/.test(t[i - 1]))) {
      // Um apóstrofo dentro do comentário não pode abrir aspas. Dentro de crases, a crase encerra o comentário.
      const emCrase = pilha.some((x) => x.tipo === "crase");
      while (i + 1 < t.length && t[i + 1] !== "\n" && !(emCrase && t[i + 1] === "`")) i++;
    } else if (ch === ")" && q.tipo === "parentese" && !q.parenteses) {
      fechados.push(pilha.pop()!.texto);
    } else {
      if (ch === "'" || ch === '"') q.aspa = ch;
      else if (ch === "(") q.parenteses++;
      else if (ch === ")") q.parenteses--;
      q.texto += ch;
    }
  }
  const [raiz, ...abertos] = pilha;
  return [raiz.texto, ...fechados, ...abertos.map((q) => q.texto)];
}

const LINHA_COM_SHELL = /(?:^|[\s;&|(])(?:[\w./-]*\/)?(?:bash|sh|zsh|dash)(?=[\s;&|)]|$)/;

/**
 * O texto de fora (cada substituição trocada por `$()`) seguido do conteúdo de cada `$( )`, crase, `<( )` e `>( )`,
 * em qualquer profundidade. As aspas ficam: quem as tira é o separador de comandos.
 */
export function dividirSubstituicoes(texto: string): string[] {
  const doCorpo: string[] = [];
  // O corpo de heredoc não é comando. Com o delimitador sem aspas o shell roda as substituições dele; o resto da linha
  // do cabeçalho fica, porque pode ter outro comando.
  const semCorpo = texto.replace(/<<-?\s*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n([\s\S]*?)\n[ \t]*\2[ \t]*(?=\n|$)/g,
    (_tudo, aspa: string, _fim: string, resto: string, corpo: string, onde: number) => {
      // Entregue a um shell (`bash <<EOF`, `cat <<EOF | sh`), o corpo é o programa: cada linha dele é comando.
      const linha = texto.slice(texto.lastIndexOf("\n", onde) + 1, onde) + " " + resto;
      if (LINHA_COM_SHELL.test(linha)) doCorpo.push(...percorrer(corpo));
      else if (!aspa) for (const dentro of percorrer(corpo.replace(/['"]/g, ""), true).slice(1)) doCorpo.push(dentro);
      return resto + "\n";
    });
  return [...percorrer(semCorpo), ...doCorpo];
}

// ── git push ────────────────────────────────────────────────────────────────

// A única forma aceita: git push [-u] --no-follow-tags --no-recurse-submodules <remoto> HEAD:refs/heads/agente/<nome>.
// O prefixo fixo `agente/` nunca é o branch principal, seja qual for o nome dele, e não atinge o branch de outra pessoa.
const OPCOES_PUSH = new Set(["-u", "--set-upstream", "-v", "--verbose", "-q", "--quiet", "--progress", "--no-verify", "--no-follow-tags", "--no-recurse-submodules", "--dry-run", "-n"]);
const OPCAO_CURTA = /^-[uvqn]+$/;
const REFSPEC = /^HEAD:refs\/heads\/agente\/[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const GIT_GLOBAL_COM_VALOR = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env"]);

const NEGA_PUSH: Publicacao = {
  regra: "publicar-git-push",
  oQue: "um git push fora da única forma aceita sem o dono: git push [-u] --no-follow-tags --no-recurse-submodules <remoto> HEAD:refs/heads/agente/<nome>, com um refspec só, sem força e sem exclusão",
};

function analisarPush(c: Comando): Publicacao | null {
  const a = c.args;
  let i = 0;
  let comConfig = false;
  // Opções globais antes do subcomando. `-c` e `--config-env` mudam a configuração do git só para esta chamada.
  while (i < a.length && a[i].startsWith("-")) {
    const nome = a[i].split("=")[0];
    if (nome === "-c" || nome === "--config-env") comConfig = true;
    if (GIT_GLOBAL_COM_VALOR.has(nome) && !a[i].includes("=")) i++;
    i++;
  }
  if (a[i]?.includes(MARCADOR)) return NEGA_PUSH; // não dá para saber qual é o subcomando
  if (a[i] !== "push") return null;
  if (comConfig || c.atribuicoes.some((x) => x.startsWith("GIT_"))) return NEGA_PUSH;

  let semFollowTags = false;
  let semSubmodulos = false;
  const posicionais: string[] = [];
  for (const bruto of a.slice(i + 1)) {
    const o = semNeutro(bruto);
    if (o.startsWith("-")) {
      if (o === "--no-follow-tags") semFollowTags = true;
      if (o === "--no-recurse-submodules") semSubmodulos = true;
      if (!OPCOES_PUSH.has(o) && !OPCAO_CURTA.test(o)) return NEGA_PUSH;
    } else posicionais.push(o);
  }
  if (!semFollowTags || !semSubmodulos || posicionais.length !== 2) return NEGA_PUSH;
  const [remoto, refspec] = posicionais;
  if (!/^\w[\w.-]*$/.test(remoto) || !REFSPEC.test(refspec) || refspec.includes("..")) return NEGA_PUSH;
  return null;
}

// ── gh ──────────────────────────────────────────────────────────────────────

// O que o gh pode fazer sem o dono. Todo o resto espera. `pr ready` fica de fora: com o auto-merge ligado ele junta o PR.
const GH_LIVRE: Record<string, string[] | "*"> = {
  pr: ["create", "view", "list", "diff", "checks", "status", "comment", "edit", "checkout"],
  issue: ["list", "view", "status", "create", "comment", "edit", "close", "reopen"],
  run: ["view", "list", "watch"],
  workflow: ["view", "list", "watch"],
  release: ["view", "list", "download"],
  repo: ["view", "list", "clone"],
  auth: ["status"],
  search: "*",
};
const GH_API_COM_VALOR = new Set(["--jq", "-q", "--cache", "-R", "--hostname"]);

const ghNega = (oQue: string): Publicacao => ({ regra: "publicar-gh", oQue });

// `gh api` só de leitura: um caminho REST e as opções --jq/-q, --paginate, --cache, -R, --hostname. Qualquer outra opção
// (método, campo, entrada, opção curta colada) ou o graphql nega.
function analisarApi(a: string[]): Publicacao | null {
  let caminho: string | null = null;
  for (let i = 0; i < a.length; i++) {
    const t = a[i];
    if (!t.startsWith("-")) {
      if (caminho !== null) return ghNega("gh api com mais de um caminho");
      caminho = t;
      continue;
    }
    if (t === "--paginate") continue;
    const igual = t.indexOf("=");
    const nome = t.startsWith("--") && igual > 0 ? t.slice(0, igual) : t;
    if (!GH_API_COM_VALOR.has(nome)) return ghNega(`gh api com a opção ${nome.startsWith("--") ? nome : nome.slice(0, 2)}, que só passa sem o dono se for --jq, -q, --paginate, --cache, -R ou --hostname`);
    if (nome === t && ++i >= a.length) return ghNega(`gh api com a opção ${nome} sem valor`);
  }
  if (caminho === null) return ghNega("gh api sem um caminho para conferir");
  const p = caminho.replace(/^https?:\/\/[^/]+/, "").replace(/\?.*$/, "").replace(/^\/+/, "");
  if (/^graphql(?:\/|$)/i.test(p)) return ghNega("gh api graphql, que não consigo conferir");
  return null;
}

// `gh pr create` sem --head pode oferecer e fazer um push do branch atual, que o gancho não examina. Sem o dono só passa
// com o branch dado (--head <branch> ou --head=<branch>), no prefixo agente/: com --head o gh não faz push nenhum.
const BRANCH_DO_AGENTE = /^agente\/[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const PR_CREATE_NEGA = ghNega("gh pr create fora da forma aceita sem o dono: gh pr create --head agente/<nome> (ou --head=agente/<nome>), com o branch já enviado por git push, para o gh não fazer push por conta própria");

function analisarPrCreate(a: string[]): Publicacao | null {
  const heads: string[] = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] === "--head") { if (i + 1 >= a.length) return PR_CREATE_NEGA; heads.push(a[++i]); }
    else if (a[i].startsWith("--head=")) heads.push(a[i].slice(7));
    else if (/^-[A-Za-z]*H/.test(a[i])) return PR_CREATE_NEGA; // -H, a forma curta do --head: só a longa é conferida
  }
  return heads.length && heads.every((h) => BRANCH_DO_AGENTE.test(h) && !h.includes("..")) ? null : PR_CREATE_NEGA;
}

function analisarGh(c: Comando): Publicacao | null {
  const a = c.args.map(semNeutro);
  if (!a.length) return null;
  // Ajuda e versão só valem quando nenhuma outra opção vem junto (uma opção pode ter "--help" como valor).
  if (a.some((t) => t === "--help" || t === "--version") && a.every((t) => t === "--help" || t === "--version" || !t.startsWith("-"))) return null;
  if (a[0] === "api") return analisarApi(a.slice(1));
  if (a[0] === "pr" && a[1] === "create") return analisarPrCreate(a.slice(2));
  if (a[0] === "auth" && a.some((t) => t.startsWith("--show-token") || /^-[A-Za-z]*t/.test(t))) return ghNega("gh auth status que mostra o token");
  const livre = GH_LIVRE[a[0]];
  if (livre === "*" || (Array.isArray(livre) && a[1] !== undefined && livre.includes(a[1]))) return null;
  return ghNega(`gh ${a.slice(0, 2).join(" ")}, que não está entre os comandos do gh que passam sem o dono (pr create|view|list|diff|checks|status|comment|edit|checkout, issue, run e workflow view|list|watch, release view|list|download, repo view|list|clone, auth status, search, e gh api só de leitura)`);
}

// ── npm, pnpm, yarn, bun ────────────────────────────────────────────────────

// O npm (e os parecidos) resolve abreviação inequívoca do subcomando: pu, pub, publ, publi, publis e publish publicam.
const SUBCOMANDO_PUBLISH = /^pu(?:b(?:l(?:i(?:s(?:h)?)?)?)?)?$/;

function analisarPublish(c: Comando): Publicacao | null {
  if (!["npm", "pnpm", "yarn", "bun"].includes(c.nome)) return null;
  // `npm dist-tag add pacote@versao latest` (ou `yarn npm tag add`, `yarn tag add`) muda a versão que todo mundo instala.
  const s = c.args.map(semNeutro);
  if (s.some((k, i) => /^(?:dist-tags?|tag)$/.test(k) && /^(?:add|set|rm|remove)$/.test(s[i + 1] ?? ""))) return { regra: "publicar-npm", oQue: `${c.nome} dist-tag, que muda a versão que as pessoas instalam` };
  if (!c.args.some((k) => SUBCOMANDO_PUBLISH.test(semNeutro(k)))) return null;
  // Simulação só com --dry-run sozinho: --dry-run=false e --no-dry-run publicam de verdade.
  // `--dry-run false`, com o valor separado, também publica: não vale como simulação.
  const simula = c.args.includes("--dry-run") && !c.args.some((k, i) => k === "--dry-run" && c.args[i + 1] === "false") && !c.args.some((k) => k === "--no-dry-run" || k.startsWith("--dry-run="));
  return simula ? null : { regra: "publicar-npm", oQue: `${c.nome} publish (também na forma abreviada), que só passa como simulação com --dry-run sozinho` };
}

// `dgclaw agente publicar-sozinho <agente> ligar` concede a um agente o direito de publicar sem o dono: só com ele presente.
// `desligar` e a consulta ficam livres. No terminal do host (fora de uma sessão de agente) o gancho não existe.
function analisarLiberacao(c: Comando): Publicacao | null {
  if (c.nome !== "dgclaw") return null;
  const a = c.args.map(semNeutro);
  return a.includes("publicar-sozinho") && a.includes("ligar") ? { regra: "publicar-liberar", oQue: "dgclaw agente publicar-sozinho ... ligar, que libera um agente a publicar sozinho" } : null;
}

// ── entrada ─────────────────────────────────────────────────────────────────

const SHELLS = new Set(["bash", "sh", "zsh", "dash"]);

/**
 * O primeiro comando da chamada que publica, ou null.
 * `separar` divide um texto em comandos (o `comandosDe` da trava): serve para o argumento de `bash -c`, reanalisado um nível só.
 */
export function acharPublicacao(comandos: string[], separar: (texto: string) => string[]): Publicacao | null {
  return varrer(comandos, 0, separar);
}

/** Num ramo de `case` (`a) git push`) ou numa função (`f() { git push; }`), o comando vem depois de um `)`. O `$()` do marcador não conta. */
const comRamos = (texto: string) => [texto, ...texto.split(/(?<!\$\()\)\s+/).slice(1)];

function varrer(comandos: string[], nivel: number, separar: (texto: string) => string[]): Publicacao | null {
  if (!comandos.some((x) => PARECE_PUBLICAR.test(x))) return null;
  for (const texto of comandos.flatMap(comRamos)) {
    const c = desembrulhar(texto);
    if (!c) continue;
    if (SHELLS.has(c.nome) && nivel === 0) {
      // bash -c "...", sh -lc '...': o primeiro argumento depois de um grupo de opções com `c` é o comando.
      const ic = c.args.findIndex((x) => /^-[A-Za-z]*c[A-Za-z]*$/.test(x));
      if (ic >= 0 && c.args[ic + 1] !== undefined) {
        const r = varrer(separar(semNeutro(c.args[ic + 1])), 1, separar);
        if (r) return r;
      }
      continue;
    }
    const r = c.nome === "git" ? analisarPush(c) : c.nome === "gh" ? analisarGh(c) : analisarPublish(c) ?? analisarLiberacao(c);
    if (r) return r;
  }
  return null;
}

// ── ferramentas MCP ─────────────────────────────────────────────────────────

// Servidor com github ou gitlab no nome: só passa o que lê, abre pull request ou merge request, cria branch ou comenta.
const MCP_GIT_LIVRE = new Set(["create_pull_request", "create_merge_request", "create_branch", "add_issue_comment", "create_issue"]);
// Outros servidores: só estas ferramentas esperam o dono. Ampliar para "deploy" ou "publish" quebraria rotina legítima de post.
const MCP_NEGADAS = /(?:merge_pull_request|merge_merge_request|create_release|push_files|create_or_update_file|delete_file)$/;

export function analisarMcp(nome: unknown): Publicacao | null {
  if (typeof nome !== "string" || !nome.startsWith("mcp__")) return null;
  const resto = nome.slice(5);
  const corte = resto.indexOf("__");
  const servidor = corte >= 0 ? resto.slice(0, corte) : resto;
  const ferramenta = corte >= 0 ? resto.slice(corte + 2) : "";
  if (/github|gitlab/i.test(servidor)) {
    if (/^(?:get_|list_|search_)/.test(ferramenta) || /_read$/.test(ferramenta) || MCP_GIT_LIVRE.has(ferramenta)) return null;
    return { regra: "publicar-mcp", oQue: `a ferramenta ${nome}, de um servidor do GitHub ou do GitLab, que não está entre as que passam sem o dono (ler, buscar, abrir pull request ou merge request, criar branch, comentar e abrir issue)` };
  }
  return MCP_NEGADAS.test(ferramenta) ? { regra: "publicar-mcp", oQue: `a ferramenta ${nome}, que publica` } : null;
}

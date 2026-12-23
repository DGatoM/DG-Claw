// O handler de hook, como TEXTO, para ser gravado ao lado do agente.
//
// Cópia deliberada de `apps/server/src/hook-handler-source.ts`. Duplicar em vez
// de importar é decisão, não descuido: o runner tem que compilar e rodar numa
// máquina onde `apps/server` não existe (a VPS do cliente), e um import
// cruzando os dois apps devolveria ao produto exatamente a dependência do
// Bunker que este trabalho veio cortar.
//
// O contrato que os dois lados precisam manter igual é pequeno e está todo
// aqui: agentId, nonce e event vão por ARGUMENTO (o stdin do Stop chega vazio
// em alguns ambientes), o resto vem do JSON do evento, e o POST vai para
// `/api/agent-hook` do processo que spawnou. Se um dia o Bunker mudar o formato
// do payload, é este arquivo que precisa mudar junto.
//
// Duas invariantes que não podem ser perdidas numa futura edição: ele SEMPRE
// sai com código 0, e nunca segura o turno do agente por mais de ~2,5s. Um hook
// que falha barulhento, ou que demora, trava a conversa de um cliente.
//
// A exceção é o PermissionRequest: ele espera a decisão da pessoa no painel e a escreve no stdout.
// Qualquer falha sai sem escrever nada, e aí o Claude Code mostra o diálogo no terminal.
export const HOOK_HANDLER_SOURCE = String.raw`import fs from "node:fs";
import http from "node:http";
import { createHash, randomUUID } from "node:crypto";

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

// Cinto de segurança, armado ANTES de qualquer leitura e SEM unref: ele precisa conseguir matar o
// processo. Nunca segura o turno do agente além de ~2,5s.
const cinto = setTimeout(() => process.exit(0), 2500);

const event = arg("--event") || "?";
const agentId = arg("--agent") || "";
const port = parseInt(arg("--port") || "0", 10);
// O PermissionRequest fica horas esperando, com os argumentos visíveis na lista de processos: o nonce dele vem de arquivo.
function lerNonce(caminho) {
  try { return fs.readFileSync(caminho, "utf8").trim(); } catch { return ""; }
}
const nonce = arg("--nonce") || lerNonce(arg("--nonce-arquivo") || "");

// Lê o JSON do evento do stdin (best-effort; pode vir vazio no Stop). Leitura ASSÍNCRONA com teto
// próprio: a síncrona (readFileSync(0)) bloqueava o processo inteiro quando o stdin não fechava, e o
// cinto de segurança, armado depois, nunca disparava (Layla, 30/10/2026: PreToolUse parado 3m25s).
function lerStdin(tetoMs) {
  return new Promise((resolve) => {
    let dados = "";
    let feito = false;
    const fim = () => {
      if (feito) return;
      feito = true;
      resolve(dados);
    };
    const t = setTimeout(fim, tetoMs);
    try {
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (c) => { dados += c; });
      process.stdin.on("end", () => { clearTimeout(t); fim(); });
      process.stdin.on("error", () => { clearTimeout(t); fim(); });
    } catch { clearTimeout(t); fim(); }
  });
}

const stdin = await lerStdin(1000);
let ev = {};
try { ev = JSON.parse(stdin) || {}; } catch { /* corpo que não é JSON: segue sem os campos extras do evento */ }

// Só o hash sai daqui: casa o PermissionRequest (que não traz tool_use_id) com o PreToolUse sem mandar o comando.
const entradaHash = (event === "PreToolUse" || event === "PermissionRequest") && ev.tool_input != null
  ? createHash("sha256").update(JSON.stringify(ev.tool_input)).digest("hex").slice(0, 32)
  : null;

// A pergunta de escolha tem caminho próprio; sem o nome da ferramenta não há o que mostrar para a pessoa.
const espera = event === "PermissionRequest" && typeof ev.tool_name === "string" && ev.tool_name !== "AskUserQuestion"
  && ev.tool_input !== null && typeof ev.tool_input === "object";

const payload = JSON.stringify({
  agentId,
  nonce,
  event,
  // Um por execução: no PermissionRequest é a identidade do pedido.
  eventoId: randomUUID(),
  cwd: ev.cwd || null,
  sessionId: ev.session_id || process.env.CLAUDE_CODE_SESSION_ID || null,
  toolName: ev.tool_name || null,
  toolUseId: typeof ev.tool_use_id === "string" ? ev.tool_use_id : null,
  entradaHash,
  // O runner monta o texto do cartão e precisa do tamanho real; acima de 1 MB de evento, só avisa que não deu.
  ...(espera ? { toolInput: Buffer.byteLength(stdin) > 1024 * 1024 ? null : ev.tool_input } : {}),
  // Só vêm em evento disparado de dentro de um subagente; o session_id dele é o mesmo da principal.
  subagentId: typeof ev.agent_id === "string" ? ev.agent_id.slice(0, 100) : null,
  subagentType: typeof ev.agent_type === "string" ? ev.agent_type.slice(0, 100) : null,
  source: ev.source || null,
  error: ev.error || null,
  lastAssistantMessage: typeof ev.last_assistant_message === "string" ? ev.last_assistant_message.slice(0, 500) : null,
});

// Sem destino válido, não faz nada e sai limpo.
if (!agentId || !port) process.exit(0);

// Um POST perdido deixa o runner achando que o turno nunca acabou. Erro de conexão
// ou timeout ganham UMA segunda tentativa depois de ~300ms; o cinto abaixo manda
// em tudo e continua em 2,5s.
function enviar(tentativa) {
  const req = http.request(
    {
      host: "127.0.0.1",
      port,
      path: "/api/agent-hook",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
      },
      timeout: 1000,
    },
    (res) => {
      res.resume();
      res.on("end", () => process.exit(0));
    },
  );
  const falhou = () => {
    try { req.destroy(); } catch { /* a conexão já caiu: não há o que destruir */ }
    if (tentativa === 1) setTimeout(() => enviar(2), 300);
    else process.exit(0);
  };
  let tratado = false;
  const uma = () => { if (tratado) return; tratado = true; falhou(); };
  req.on("error", uma);
  req.on("timeout", uma);
  req.write(payload);
  req.end();
}
function esperarDecisao() {
  clearTimeout(cinto);
  const sair = () => process.exit(0);
  const req = http.request(
    {
      host: "127.0.0.1",
      port,
      path: "/api/agent-hook",
      method: "POST",
      // Sem o agente global, que tem timeout próprio de socket.
      agent: false,
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) },
    },
    (res) => {
      let corpo = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { corpo += c; });
      res.on("aborted", sair);
      res.on("error", sair);
      res.on("end", () => {
        let decisao = null;
        try { decisao = JSON.parse(corpo).decisao; } catch { /* resposta ilegível: sem decisão */ }
        if (res.statusCode !== 200 || (decisao !== "aprovar" && decisao !== "negar")) return sair();
        const decision = decisao === "aprovar"
          // Sair do modo de plano pede a entrada de volta: só com o allow o terminal continuaria perguntando.
          ? { behavior: "allow", ...(ev.tool_name === "ExitPlanMode" ? { updatedInput: ev.tool_input } : {}) }
          : { behavior: "deny", message: "A pessoa negou este pedido pelo painel." };
        process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } }), sair);
      });
    },
  );
  req.on("error", sair);
  req.end(payload);
}

if (espera) esperarDecisao();
// Pedido que não vai para o cartão (pergunta, ou evento que não chegou inteiro): sem aviso ao runner, o diálogo abre no terminal.
else if (event === "PermissionRequest") process.exit(0);
else enviar(1);

`;

// Restrições do dono x conta de IA: o runner recusa abrir sessão quando há restrição ativa e a conta é de
// uma organização (política remota vence a trava local). Usa o Claude falso (FAKE_CLAUDE_STATUS).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { abrirServidorDeHooks, esperarAte, lerLinhasJson, lerTexto, logarClaude, logarCodex, prepararAmbiente } from "./apoio-teste.js";

const amb = prepararAmbiente("restricoes-conta");
const { Sessao } = await import("./sessao.js");
const { gravarProvedorJson } = await import("./provedores/escolha.js");
const { lerRestricoes, classificarSaidaDaConta } = await import("./restricoes-conta.js");

const ARQ_RESTRICOES = path.join(path.dirname(amb.descritor), "restricoes.json");
const CONTA_PESSOAL = JSON.stringify({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "max" });
const CONTA_DE_ORG = JSON.stringify({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "team", orgName: "Org Exemplo" });

function restringir(conteudo: string | null): void {
  if (conteudo === null) fs.rmSync(ARQ_RESTRICOES, { force: true });
  else fs.writeFileSync(ARQ_RESTRICOES, conteudo);
}
const COM_TRAVA = '{"versao":1,"sem_bash":true,"sem_enviar_arquivo":false,"escrita_so_em":null}';

let n = 0;
const abertas: Array<{ parar(m: string): void }> = [];
const servidores: Array<{ fechar(): void }> = [];
async function nova(escolha?: { provedor: string; auth: string; modelo: string }, config: Record<string, unknown> = {}) {
  n += 1;
  const id = `rc-${n}`;
  const pasta = path.join(amb.estado, id);
  fs.mkdirSync(pasta, { recursive: true });
  if (escolha) gravarProvedorJson(path.join(pasta, "provedor.json"), escolha as never);
  const ref: { s?: InstanceType<typeof Sessao> } = {};
  const hooks = await abrirServidorDeHooks(() => ref.s);
  const cfg = { name: id, cwd: amb.casa, initialPrompt: "", provider: "local-cli", permissionMode: "bypassPermissions", ...config };
  const s = new Sessao({ id, slug: id, config: cfg as never }, hooks.porta, { arquivoDeEstado: path.join(pasta, "runner-state.json"), pastaDeEstado: pasta } as never);
  ref.s = s;
  abertas.push(s);
  servidores.push(hooks);
  return s;
}
test.after(() => {
  for (const s of abertas) s.parar("fim do arquivo de testes");
  for (const h of servidores) h.fechar();
  restringir(null);
});
test.beforeEach(() => {
  logarClaude(amb);
  restringir(null);
  fs.rmSync(path.join(amb.claudeDir, "remote-settings.json"), { force: true });
  process.env.FAKE_CLAUDE_STATUS = CONTA_PESSOAL + "\n";
});

test("sem restrições a sessão abre, mesmo com conta de organização", async () => {
  process.env.FAKE_CLAUDE_STATUS = CONTA_DE_ORG + "\n";
  const s = await nova();
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000, "abrir sem restrições");
  assert.equal(s.recusaDeEntrada(), null);
});

test("com restrições e conta pessoal a sessão abre", async () => {
  restringir(COM_TRAVA);
  const s = await nova();
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000, "abrir com restrições e conta pessoal");
});

test("com restrições e conta de organização a sessão NÃO abre, com motivo e o que fazer, e registra no log", async () => {
  restringir(COM_TRAVA);
  process.env.FAKE_CLAUDE_STATUS = CONTA_DE_ORG + "\n";
  const s = await nova();
  await s.subir("nova");
  assert.equal(s.estado.status, "errored");
  assert.equal(s.estado.statusReason, "runner:restricao-conta");
  assert.equal(s.temPtyVivo(), false);
  assert.match(s.estado.error ?? "", /Team\/Enterprise/);
  assert.match(s.estado.error ?? "", /conta pessoal \(Pro ou Max\) ou uma chave de API/);
  const r = s.recusaDeEntrada();
  assert.equal(r?.tipo, "restricao");
  assert.ok(lerTexto(amb.logDoRunner).includes("não valem com a conta de IA conectada"));
  assert.ok(!lerTexto(amb.logDoRunner).includes("Org Exemplo"), "a organização não vai para o log");
});

test("com restrições e política remota no disco a sessão NÃO abre; ao retomar também", async () => {
  restringir(COM_TRAVA);
  fs.writeFileSync(path.join(amb.claudeDir, "remote-settings.json"), '{"disableAllHooks":true}');
  const s = await nova();
  await s.subir("nova");
  assert.equal(s.estado.statusReason, "runner:restricao-conta");
  assert.match(s.estado.error ?? "", /política administrada remota/);
  await s.subir("retomar");
  assert.equal(s.estado.statusReason, "runner:restricao-conta");
  assert.equal(s.temPtyVivo(), false);
});

test("com restrições e conta que não dá para classificar a sessão NÃO abre", async () => {
  restringir(COM_TRAVA);
  process.env.FAKE_CLAUDE_STATUS = "isto não é json\n";
  const s = await nova();
  await s.subir("nova");
  assert.equal(s.estado.statusReason, "runner:restricao-conta");
  assert.match(s.estado.error ?? "", /Não consegui confirmar qual é a conta/);
});

test("restricoes.json inválido recusa (falha fechada)", async () => {
  restringir("{isto nao e json");
  const s = await nova();
  await s.subir("nova");
  assert.equal(s.estado.statusReason, "runner:restricao-conta");
  assert.match(s.estado.error ?? "", /não é um JSON válido/);
  restringir("[1,2]");
  await s.subir("nova");
  assert.equal(s.estado.statusReason, "runner:restricao-conta");
  assert.match(s.estado.error ?? "", /não é um objeto/);
});

test("restricoes.json com esquema inválido recusa, dizendo o campo e o que recebeu", () => {
  const casos: Array<[string, RegExp]> = [
    ['{"versao":1,"sem_bash":"true"}', /"sem_bash" precisa ser true ou false, mas recebi "true"/],
    ['{"versao":1,"sem_enviar_arquivo":1}', /"sem_enviar_arquivo" precisa ser true ou false, mas recebi 1/],
    ['{"versao":999}', /"versao" precisa ser 1, mas recebi 999/],
    ['{"sem_bash":true}', /"versao" precisa ser 1, mas recebi nada/],
    ['{"versao":1,"escrita_so_em":[]}', /"escrita_so_em"/],
    ['{"versao":1,"escrita_so_em":["../fora"]}', /"escrita_so_em"/],
  ];
  for (const [conteudo, re] of casos) {
    restringir(conteudo);
    const r = lerRestricoes(ARQ_RESTRICOES);
    assert.equal(r.ativa, true, conteudo);
    assert.match((r as { erro?: string }).erro ?? "", re, conteudo);
  }
  restringir('{"versao":1,"sem_bash":true,"escrita_so_em":["relatorios"]}');
  assert.deepEqual(lerRestricoes(ARQ_RESTRICOES), { ativa: true });
});

test("restricoes.json com tudo desligado não conta como restrição", async () => {
  restringir('{"versao":1,"sem_bash":false,"sem_enviar_arquivo":false,"escrita_so_em":null}');
  assert.deepEqual(lerRestricoes(ARQ_RESTRICOES), { ativa: false });
  process.env.FAKE_CLAUDE_STATUS = CONTA_DE_ORG + "\n";
  const s = await nova();
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000, "abrir com tudo desligado");
});

test("depois do login: conta de organização derruba a sessão aberta; conta pessoal deixa", async () => {
  restringir(COM_TRAVA);
  const s = await nova();
  await s.subir("nova");
  await esperarAte(() => s.estado.status === "idle", 8_000, "abrir");
  s.aposLoginConcluido();
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(s.estado.status, "idle", "conta pessoal: nada muda");

  process.env.FAKE_CLAUDE_STATUS = CONTA_DE_ORG + "\n";
  s.aposLoginConcluido();
  await esperarAte(() => s.estado.statusReason === "runner:restricao-conta", 8_000, "recusar depois do login");
  assert.equal(s.temPtyVivo(), false);
  assert.equal(s.estado.status, "errored");

  // Reconectou uma conta pessoal: o login concluído tenta de novo e a sessão volta.
  process.env.FAKE_CLAUDE_STATUS = CONTA_PESSOAL + "\n";
  s.aposLoginConcluido();
  await esperarAte(() => s.estado.status === "idle", 12_000, "voltar com conta pessoal");
});

test("login incompatível feito pela paralela derruba a principal também (a conta é uma só)", async () => {
  restringir(COM_TRAVA);
  const principal = await nova();
  const paralela = await nova();
  const todas = () => [principal, paralela];
  principal.irmas = todas;
  paralela.irmas = todas;
  await principal.subir("nova");
  await paralela.subir("nova");
  await esperarAte(() => principal.estado.status === "idle" && paralela.estado.status === "idle", 8_000, "abrir as duas");

  // Conta pessoal: nada muda para nenhuma das duas.
  paralela.aposLoginConcluido();
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(principal.estado.status, "idle");
  assert.equal(paralela.estado.status, "idle");

  // Login Team/Enterprise pela paralela: as duas são paradas e recusadas.
  process.env.FAKE_CLAUDE_STATUS = CONTA_DE_ORG + "\n";
  paralela.aposLoginConcluido();
  await esperarAte(
    () => principal.estado.statusReason === "runner:restricao-conta" && paralela.estado.statusReason === "runner:restricao-conta",
    8_000,
    "recusar as duas sessões",
  );
  assert.equal(principal.temPtyVivo(), false);
  assert.equal(paralela.temPtyVivo(), false);
  assert.equal(principal.estado.status, "errored");
});

test("recusa cancela a abertura que ainda conferia a conta: a conferência antiga volta aprovada e não faz spawn", async () => {
  restringir(COM_TRAVA);
  const { recusarPorRestricaoComContencao } = await import("./sessao/ciclo.js");
  const s = await nova();
  process.env.FAKE_CLAUDE_STATUS = CONTA_PESSOAL + "\n";
  process.env.FAKE_CLAUDE_STATUS_ATRASO_MS = "1500";
  const abrindo = s.subir("nova");
  await new Promise((r) => setTimeout(r, 400));
  delete process.env.FAKE_CLAUDE_STATUS_ATRASO_MS;
  // O login incompatível terminou pela irmã enquanto a conferência antiga ainda corria.
  await recusarPorRestricaoComContencao(s, "conta incompatível", "trocar a conta");
  assert.equal(s.estado.statusReason, "runner:restricao-conta");
  await abrindo;
  assert.equal(s.temPtyVivo(), false, "não pode ter spawn depois da recusa");
  assert.equal(s.estado.status, "errored");
  assert.equal(s.estado.statusReason, "runner:restricao-conta");
});

test("classificação da conta: a mesma regra da CLI", () => {
  const c = classificarSaidaDaConta;
  assert.equal(c('{"loggedIn":false,"authMethod":"none"}'), "sem");
  assert.equal(c('{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"Enterprise"}'), "com");
  assert.equal(c('{"loggedIn":true,"authMethod":"claude.ai"}'), "duvida");
  assert.equal(c('{"loggedIn":true,"authMethod":"api_key"}'), "sem");
  assert.equal(c('{"loggedIn":true}'), "duvida");
  // Token OAuth sem plano pessoal comprovado é dúvida (pode ser de organização que recebe política remota depois).
  assert.equal(c('{"loggedIn":true,"authMethod":"oauth_token","apiProvider":"firstParty"}'), "duvida");
  assert.equal(c('{"loggedIn":true,"authMethod":"oauth_token","subscriptionType":null}'), "duvida");
  assert.equal(c('{"loggedIn":true,"authMethod":"oauth_token","subscriptionType":"free"}'), "duvida");
  assert.equal(c('{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"outro"}'), "duvida");
  assert.equal(c('{"loggedIn":true,"authMethod":"oauth_token","subscriptionType":"team"}'), "com");
  assert.equal(c('{"loggedIn":true,"authMethod":"oauth_token","subscriptionType":"Max"}'), "sem");
  assert.equal(c('{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"pro"}'), "sem");
  assert.equal(c("[]"), "duvida");
  assert.equal(c(""), "duvida");
});

// --- Codex: as restrições não valem nele, então com restrição ativa a sessão não abre -----------------------

const CODEX = { provedor: "codex", auth: "assinatura", modelo: "" };
const entradasDoCodex = (id: string) =>
  lerLinhasJson(amb.logDosClis).filter((l) => l.bin === "codex" && l.modo === "interativo" && l.argv.some((a: string) => a.includes(`"--agent","${id}"`)));

test("Codex com restrição ativa NÃO abre: errored, runner:restricao-conta, sem PTY, com o motivo e as duas saídas", async () => {
  logarCodex(amb);
  restringir(COM_TRAVA);
  const s = await nova(CODEX);
  await s.subir("nova");
  assert.equal(s.estado.status, "errored");
  assert.equal(s.estado.statusReason, "runner:restricao-conta");
  assert.equal(s.temPtyVivo(), false);
  assert.match(s.estado.error ?? "", /restrições do dono \(.*\) e o Codex não consegue aplicá-las/);
  assert.match(s.estado.error ?? "", /trocar o provedor desta sessão para o Claude pelo painel/);
  assert.match(s.estado.error ?? "", /dgclaw agente restricoes <nome-do-agente> --sem-bash nao/);
  assert.equal(entradasDoCodex(s.id).length, 0, "o Codex nem foi executado");
  const r = s.recusaDeEntrada();
  assert.equal(r?.tipo, "restricao");
  assert.match(r?.comoResolver ?? "", /Claude pelo painel/);
  assert.doesNotMatch(r?.comoResolver ?? "", /conta pessoal \(Pro ou Max\)/, "a saída do Codex não fala de conta do Claude");
  await s.subir("retomar");
  assert.equal(s.estado.statusReason, "runner:restricao-conta", "retomar também não abre");
});

test("Codex com restricoes.json ilegível NÃO abre (falha fechada)", async () => {
  logarCodex(amb);
  restringir("{isto não é json");
  const s = await nova(CODEX);
  await s.subir("nova");
  assert.equal(s.estado.statusReason, "runner:restricao-conta");
  assert.match(s.estado.error ?? "", /Não consegui conferir as restrições do agente/);
  assert.equal(s.temPtyVivo(), false);
});

test("Codex SEM restrição abre normalmente (também com tudo desligado no arquivo)", async () => {
  logarCodex(amb);
  for (const conteudo of [null, '{"versao":1,"sem_bash":false,"sem_enviar_arquivo":false,"escrita_so_em":null}']) {
    restringir(conteudo);
    const s = await nova(CODEX);
    await s.subir("nova");
    await esperarAte(() => s.estado.status === "idle", 8_000, "o Codex abrir sem restrições");
    assert.equal(s.recusaDeEntrada(), null);
    assert.equal(entradasDoCodex(s.id).length, 1);
  }
});

test("agente do Codex com modelo fora da lista: com restrição não abre, sem restrição abre no Codex (o provedor se mantém)", async () => {
  logarCodex(amb);
  const config = { provider: "codex-cli", model: "modelo-que-nao-existe" };
  restringir(COM_TRAVA);
  const com = await nova(undefined, config);
  await com.subir("nova");
  assert.equal(com.estado.statusReason, "runner:restricao-conta");
  assert.equal(com.escolhaAtual().provedor, "codex", "o modelo inválido não joga o agente para o Claude");
  assert.equal(entradasDoCodex(com.id).length, 0);
  restringir(null);
  const sem = await nova(undefined, config);
  await sem.subir("nova");
  await esperarAte(() => sem.estado.status === "idle", 8_000, "o Codex abrir sem restrições");
  assert.equal(sem.escolhaAtual().provedor, "codex");
  assert.equal(entradasDoCodex(sem.id).length, 1);
});

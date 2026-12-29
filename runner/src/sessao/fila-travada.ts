// Fila travada: há pedido esperando, o agente está ocioso e a entrega automática não sai. Aqui só se DETECTA,
// se guarda um retrato sem texto da tela e se pede um redesenho ao CLI. Nenhuma tecla é escrita e nada é reiniciado (quem reinicia é o
// watchdog e o painel, de fora).
import fs from "node:fs";
import path from "node:path";
import type pty from "node-pty";
import type { Sessao } from "../sessao.js";
import { type ItemDaFila, nomeSeguro } from "../fila-ocioso.js";
import { log } from "../logger.js";
import { COLUNAS_DO_TERMINAL, linhasDoTerminal } from "./constantes.js";
import { espelharFila, talvezSoltarFila } from "./fila.js";
import { caixaIdentificada, caixaVaziaNaTela, haAvisoDeEnterNoRodape, haDialogoNaTela } from "./telas.js";

export type MotivoDaFilaTravada = "aviso-enter" | "sem-caixa" | "caixa-vazia" | "caixa-com-texto" | "dialogo" | "tela-ilegivel";

export interface FilaTravada {
  desde: number;
  motivo: MotivoDaFilaTravada;
  maisAntigoEm: number;
  maisAntigoId: string | null;
  total: number;
  /** Quantos dos pedidos são incertos: não saem sozinhos, mesmo que a caixa volte. */
  aReenviar: number;
  podeReiniciar: boolean;
  captura: string | null;
}

const MAX_DIAS_DE_ROLLOUT = 30;
/** O campo 22 de /proc/<pid>/stat vem em tiques de 1/100 s no Linux. */
const TIQUES_POR_SEGUNDO = 100;
const SUBIDA_DO_CLI_S = 20;
const REDESENHO_VOLTA_MS = 200;
const CAPTURAS_GUARDADAS = 10;
const TENTATIVA_DA_FILA_MS = 5_000;

/** Os pedidos que esperam: a fila, os retidos que com certeza não saíram e, com a digitação suspensa (a caixa ficou ocupada),
 *  os incertos sem resposta de um turno começado depois da tentativa: sem eles, caixa ocupada e fila vazia não seriam percebidas por ninguém. */
function queEsperam(s: Sessao): ItemDaFila[] {
  const semResposta = (it: ItemDaFila): boolean =>
    s.digitacaoSuspensaEm !== null && s.retidosNesteProcesso.has(it) && s.turnoRespondido <= (it.turnosAntes ?? 0);
  return [...s.retidos.filter((it) => it.naoEnviado || semResposta(it)), ...s.filaQuandoIdle];
}

const incertos = (itens: ItemDaFila[]): number => itens.filter((it) => it.incerto && !it.naoEnviado).length;

function maisAntigo(itens: ItemDaFila[]): ItemDaFila {
  return itens.reduce((a, b) => (b.em < a.em ? b : a));
}

/** Reiniciar sozinho só com PROVA de que não há nada a perder: ninguém escreveu neste terminal desde que ele subiu (pode haver
 *  um rascunho), nenhum subagente ficou aberto e nenhum comando roda em segundo plano. Silêncio não é prova. Sem ela o dono é avisado e decide pelo botão Reiniciar. */
function podeReiniciar(s: Sessao): boolean {
  if (s.escritaDeForaEm >= s.spawnEm) return false;
  if (s.subagentesAtivos.size > 0 || s.subagentePerdido) return false;
  // Sem nenhum hook deste terminal, os subagentes do Claude não estão sendo contados.
  if (s.motor.provedor !== "codex" && !s.hooksVivos) return false;
  if (s.motor.provedor === "codex" && codexTeveOutraConversa(s)) return false;
  return !haComandoEmSegundoPlano(s);
}

/** Como cada CLI roda os comandos do agente: o Claude lê o retrato do shell (.../shell-snapshots/...), o Codex usa o sandbox
 *  dele ou `bash -lc`. */
const RE_COMANDO_DO_AGENTE = /\/shell-snapshots\/|codex-linux-sandbox/;
/** Um `sh -c` só é comando do agente quando o pai é o próprio CLI: um servidor MCP aberto por `npx`/`npm exec` também roda por
 *  `sh -c`, um nível abaixo, e tomá-lo por comando impedia o reinício para sempre. */
const RE_SHELL_COM_COMANDO = /(?:^|[\s/])(?:ba|z)?sh\0-l?c\0/;
/** O Codex instalado por npm é um lançador que abre o binário `codex`: os comandos são filhos do binário. */
const RE_BINARIO_DO_CODEX = /^(?:[^\0]*\/)?codex\0/;

/** Algum processo debaixo do CLI é um comando do agente, ou nasceu bem depois dele? Os servidores MCP sobem junto; o que veio
 *  depois pode ser um comando em segundo plano, que o reinício mataria. */
function haComandoEmSegundoPlano(s: Sessao): boolean {
  if (!s.proc) return true;
  try {
    const pais = new Map<number, { pai: number; grupo: number; inicio: number }>();
    for (const nome of fs.readdirSync("/proc")) {
      if (!/^\d+$/.test(nome)) continue;
      let stat: string;
      try {
        stat = fs.readFileSync(`/proc/${nome}/stat`, "utf8");
      } catch {
        continue; // o processo terminou entre a listagem e a leitura
      }
      // O nome do processo fica entre parênteses e pode ter espaços: os campos contam a partir do último ")".
      const campos = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (campos[0] !== "Z") pais.set(Number(nome), { pai: Number(campos[1]), grupo: Number(campos[2]), inicio: Number(campos[19]) });
    }
    const raiz = pais.get(s.proc.pid);
    if (!raiz) return true;
    const descende = (pid: number): boolean => {
      for (let p = pais.get(pid), n = 0; p && n < 64; p = pais.get(p.pai), n += 1) if (p.pai === s.proc!.pid) return true;
      return false;
    };
    const linhaDeComando = (pid: number): string => {
      try {
        return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
      } catch {
        return ""; // terminou agora
      }
    };
    const ehCli = (pid: number): boolean => pid === s.proc!.pid || (s.motor.provedor === "codex" && RE_BINARIO_DO_CODEX.test(linhaDeComando(pid)));
    const ehComando = (pid: number): boolean => {
      const cmd = linhaDeComando(pid);
      return RE_COMANDO_DO_AGENTE.test(cmd) || (RE_SHELL_COM_COMANDO.test(cmd) && ehCli(pais.get(pid)!.pai));
    };
    // O encerramento sinaliza o grupo inteiro. Os servidores MCP são filhos do CLI: quem está no grupo sem descender dele é um
    // comando cujo shell já saiu, com qualquer idade.
    const orfaoNoGrupo = (pid: number, grupo: number): boolean => pid !== s.proc!.pid && grupo === s.proc!.pid && !descende(pid);
    return [...pais].some(([pid, p]) => orfaoNoGrupo(pid, p.grupo) || (descende(pid) && ((p.inicio - raiz.inicio) / TIQUES_POR_SEGUNDO > SUBIDA_DO_CLI_S || ehComando(pid))));
  } catch (err) {
    log.aviso(s.a("fila"), `não consegui ver se há comando em segundo plano (${err instanceof Error ? err.message : err}); não libero o reinício`);
    return true;
  }
}

/** O Codex não avisa quando um subagente começa ou termina, mas cada um grava o próprio rollout na pasta do dia em que nasceu.
 *  Um rollout que não é o da conversa, mexido depois que este terminal subiu, quer dizer que pode haver trabalho em andamento.
 *  Só olha as pastas dos dias de vida do terminal. */
function codexTeveOutraConversa(s: Sessao): boolean {
  const casa = s.codexHome();
  const daConversa = s.estado.sessionId;
  if (!casa || !daConversa) return true;
  const DIA_MS = 24 * 3_600_000;
  const dias = Math.ceil((Date.now() - s.spawnEm) / DIA_MS) + 1;
  if (dias > MAX_DIAS_DE_ROLLOUT) return true;
  try {
    if (!fs.existsSync(path.join(casa, "sessions"))) return true;
    for (let i = 0; i < dias; i += 1) {
      const d = new Date(Date.now() - i * DIA_MS);
      const pasta = path.join(casa, "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
      if (!fs.existsSync(pasta)) continue;
      for (const f of fs.readdirSync(pasta)) {
        if (!f.endsWith(".jsonl") || f.endsWith(`-${daConversa}.jsonl`)) continue;
        if (fs.statSync(path.join(pasta, f)).mtimeMs >= s.spawnEm) return true;
      }
    }
    return false;
  } catch (err) {
    log.aviso(s.a("fila"), `não consegui ver se há subagente do Codex trabalhando (${err instanceof Error ? err.message : err}); não libero o reinício`);
    return true;
  }
}

/** Tira a marca de fila travada, se houver, e avisa quem ouve o estado. */
export function limparFilaTravada(s: Sessao, motivo: string | null = null): void {
  const t = s.filaTravada;
  if (!t) return;
  s.filaTravada = null;
  const minutos = Math.round((Date.now() - t.desde) / 60_000);
  // Sem nenhum pedido aceito desde a marca, a fila não "andou": ela só deixou de ser medida (turno sem pedido, item retido).
  const porque = motivo ?? (s.promptsAceitos > s.promptsNaTrava ? null : "já não há pedido esperando com o agente ocioso, sem nenhuma entrega confirmada");
  log.info(
    s.a("fila"),
    porque === null ? `a fila voltou a andar depois de ${minutos} min` : `a marca de fila travada saiu depois de ${minutos} min porque ${porque}`,
  );
  s.mudar({});
}

/** Um intervalo por PTY. Devolve a função que o para. */
export function vigiarFilaTravada(s: Sessao, esteProc: pty.IPty): () => void {
  // Desde quando está bloqueada, e qual era o pedido mais antigo (se ele mudar, a fila andou).
  let bloqueio: { desde: number; frente: ItemDaFila } | null = null;
  let olhando = false;
  const soltar = (): void => {
    bloqueio = null;
    limparFilaTravada(s);
  };
  const tick = async (): Promise<void> => {
    if (s.proc !== esteProc) return parar();
    if (s.estado.status !== "idle" || s.recusaDeEntrada() !== null) return soltar();
    // Envio em curso: não começa um bloqueio nem zera o relógio.
    if (s.soltandoFila || s.semRecibo.length > 0 || s.barraPendente !== null || s.vigiaDoRecibo !== null) return;
    if (s.digitacaoSuspensaEm !== null) talvezSoltarFila(s);
    const itens = queEsperam(s);
    const espera = s.filaQuandoIdle.length > 0 || (s.digitacaoSuspensaEm !== null && itens.length > 0);
    if (!espera) return soltar();
    const frente = maisAntigo(itens);
    if (bloqueio && bloqueio.frente !== frente) soltar();
    bloqueio ??= { desde: Date.now(), frente };
    if (s.filaTravada) {
      const tela = await s.telaAtualSincronizada();
      if (s.proc === esteProc && s.filaTravada) atualizar(s, itens, tela);
      return;
    }
    if (Date.now() - bloqueio.desde < s.filaTravadaAposMs) return;
    const desde = bloqueio.desde;
    const tela = await s.telaAtualSincronizada();
    // Durante a espera do emulador o mundo pode ter mudado: nesse caso o próximo tick decide.
    if (s.proc !== esteProc || s.estado.status !== "idle" || s.soltandoFila || s.filaTravada) return;
    publicar(s, desde, tela);
    await redesenhar(s, esteProc);
  };
  const intervalo = setInterval(() => {
    if (olhando) return;
    olhando = true;
    tick()
      .catch((err) =>
        log.erro(
          s.a("fila"),
          `a conferência de fila travada falhou: ${err instanceof Error ? err.message : err}`,
          "ver o log do runner; a fila continua tentando sozinha e a conferência se repete no próximo intervalo",
        ),
      )
      .finally(() => {
        olhando = false;
      });
  }, s.vigiaFilaTravadaMs);
  intervalo.unref();
  const parar = (): void => clearInterval(intervalo);
  return parar;
}

/** A fila segue tentando a cada poucos segundos, e durante a tentativa o pedido está fora dela: quem vai conferir uma trava
 *  espera a tentativa terminar. */
export async function esperarEnvioEmCurso(s: Sessao): Promise<void> {
  const limite = Date.now() + TENTATIVA_DA_FILA_MS;
  while ((s.soltandoFila || s.enviosEmCurso > 0) && Date.now() < limite) await new Promise((r) => setTimeout(r, 20));
}

/** Trava `seFilaTravada`: a que o vigia viu (`desde`) ainda é a de agora e o reinício segue liberado? Conferido na hora de parar
 *  o terminal: entre a leitura do card e o pedido a fila pode ter andado e um turno pode ter começado. */
export function mesmaTrava(s: Sessao, desde: number, forcar = false): boolean {
  const t = s.filaTravada;
  const itens = queEsperam(s);
  return (
    t !== null &&
    t.desde === desde &&
    itens.length > 0 &&
    maisAntigo(itens).em === t.maisAntigoEm &&
    s.estado.status === "idle" &&
    !s.soltandoFila &&
    s.enviosEmCurso === 0 &&
    s.semRecibo.length === 0 &&
    s.barraPendente === null &&
    s.vigiaDoRecibo === null &&
    (forcar || podeReiniciar(s))
  );
}

/** Trava `seMudoHa`: trabalhando (nunca esperando o dono) e sem nenhuma saída do terminal há pelo menos `ms`. O CLI redesenha a
 *  tela o tempo todo enquanto trabalha, então mudo quer dizer parado. Sem pedido esperando, o pendente é o próprio turno, que
 *  também precisa ter essa idade. Sem `forcar`, vale o mesmo `podeReiniciar` das outras travas. */
export function estaMudo(s: Sessao, ms: number, forcar = false): boolean {
  // Um pedido sendo digitado agora já é trabalho novo, mesmo com o terminal calado: reiniciar o perderia.
  if (s.soltandoFila || s.enviosEmCurso > 0) return false;
  // O silêncio conta do terminal ou do último evento do CLI, o mais recente: um turno pode emitir eventos sem desenhar nada.
  if (s.estado.status !== "working" || Date.now() - Math.max(s.ultimaSaidaEm ?? s.spawnEm, s.ultimoEventoEm) < ms) return false;
  if (vistosEsperando(s).length === 0 && Date.now() - s.turnoComecouEm < ms) return false;
  return forcar || podeReiniciar(s);
}

/** Trava `seEspera`: o pedido que quem pediu viu esperando (pelo id) continua esperando. */
export function aindaEspera(s: Sessao, id: string): boolean {
  return vistosEsperando(s).some((it) => it.id === id);
}

/** O que quem vigia pode ter visto esperando: o `naFila` do card (que inclui o pedido sendo digitado e o sem recibo) e o da
 *  fila travada (que inclui o incerto). */
function vistosEsperando(s: Sessao): ItemDaFila[] {
  return [...s.pedidosAEspera(), ...queEsperam(s)];
}

/** Trava `seOcioso`: ocioso e sem envio em curso nem recibo por chegar; sem `forcar`, também sem nada esperando e sem nada a
 *  perder no terminal. */
export function estaOcioso(s: Sessao, forcar: boolean): boolean {
  if (s.estado.status !== "idle" || s.soltandoFila || s.enviosEmCurso > 0) return false;
  if (s.semRecibo.length > 0 || s.barraPendente !== null || s.vigiaDoRecibo !== null) return false;
  return forcar || (queEsperam(s).length === 0 && podeReiniciar(s));
}

/** `seOcioso` no /input: ocioso, nada esperando e nenhum envio em curso, sem recibo ou suspenso. Sem `podeReiniciar`: enviar
 *  não mata nada, e a conversa nova do Codex ainda nem tem id. Rascunho e diálogo quem recusa é a conferência da caixa. */
export function estaLivreParaEscrever(s: Sessao): boolean {
  if (s.estado.status !== "idle" || s.soltandoFila || s.enviosEmCurso > 0 || s.digitacaoSuspensaEm !== null) return false;
  return queEsperam(s).length === 0 && s.semRecibo.length === 0 && s.barraPendente === null && s.vigiaDoRecibo === null;
}

function marcar(s: Sessao, itens: ItemDaFila[], desde: number): void {
  for (const it of itens) it.travadaDesde ??= desde;
  espelharFila(s);
}

function motivoDaTela(s: Sessao, tela: string): MotivoDaFilaTravada {
  if (tela.trim() === "") return "tela-ilegivel";
  const ctx = s.contextoDaTela();
  const vazia = caixaVaziaNaTela(tela, ctx);
  const comTexto = caixaIdentificada(tela, ctx) && !vazia;
  if (comTexto && haAvisoDeEnterNoRodape(tela)) return "aviso-enter";
  if (haDialogoNaTela(tela, ctx)) return "dialogo";
  // A caixa está livre e mesmo assim nada sai: a espera é do próprio runner, não da tela.
  if (vazia) return "caixa-vazia";
  return comTexto ? "caixa-com-texto" : "sem-caixa";
}

function publicar(s: Sessao, desde: number, tela: string): void {
  const itens = queEsperam(s);
  if (!itens.length) return;
  const motivo = motivoDaTela(s, tela);
  const captura = gravarCaptura(s, tela, motivo, itens.length);
  s.promptsNaTrava = s.promptsAceitos;
  s.filaTravada = { desde, motivo, maisAntigoEm: maisAntigo(itens).em, maisAntigoId: maisAntigo(itens).id ?? null, total: itens.length, aReenviar: incertos(itens), podeReiniciar: podeReiniciar(s), captura };
  s.mudar({});
  marcar(s, itens, desde);
  log.aviso(
    s.a("fila"),
    `a fila está travada (${motivo}): ${itens.length} pedido(s) esperando há ${Math.round((Date.now() - desde) / 1000)}s com o agente ocioso; ` +
      `retrato da tela em ${captura ?? "(não consegui gravar)"}. Vou pedir um redesenho ao CLI`,
  );
}

function atualizar(s: Sessao, itens: ItemDaFila[], tela: string): void {
  const t = s.filaTravada!;
  marcar(s, itens, t.desde);
  const motivo = motivoDaTela(s, tela);
  const novo = { ...t, motivo, maisAntigoEm: maisAntigo(itens).em, maisAntigoId: maisAntigo(itens).id ?? null, total: itens.length, aReenviar: incertos(itens), podeReiniciar: podeReiniciar(s) };
  if (novo.motivo === t.motivo && novo.maisAntigoEm === t.maisAntigoEm && novo.maisAntigoId === t.maisAntigoId && novo.total === t.total && novo.aReenviar === t.aReenviar && novo.podeReiniciar === t.podeReiniciar) return;
  s.filaTravada = novo;
  s.mudar({});
}

/** Muda a largura em uma coluna e volta: o CLI redesenha a tela inteira, sem nenhuma tecla. */
async function redesenhar(s: Sessao, proc: pty.IPty): Promise<void> {
  const linhas = linhasDoTerminal(s.motor.provedor);
  for (const colunas of [COLUNAS_DO_TERMINAL - 1, COLUNAS_DO_TERMINAL]) {
    if (s.proc !== proc) return;
    // Com o PTY pausado o emulador está atrasado: só se recusa a começar; a volta ao tamanho certo sempre acontece.
    if (colunas !== COLUNAS_DO_TERMINAL && s.ptyPausadoPeloEmulador) return;
    proc.resize(colunas, linhas);
    s.emulador?.resize(colunas, linhas);
    if (colunas !== COLUNAS_DO_TERMINAL) await new Promise((r) => setTimeout(r, REDESENHO_VOLTA_MS));
  }
}

/** O retrato da trava num arquivo só do dono, sem NENHUM texto da tela: só valores de um conjunto fechado. Guarda as
 *  CAPTURAS_GUARDADAS mais novas desta sessão. */
function gravarCaptura(s: Sessao, tela: string, motivo: MotivoDaFilaTravada, total: number): string | null {
  const pasta = path.join(s.pastaDeEstado, "telas-travadas");
  const id = nomeSeguro(s.id);
  const agora = new Date();
  const d = (n: number) => String(n).padStart(2, "0");
  const carimbo = `${agora.getFullYear()}${d(agora.getMonth() + 1)}${d(agora.getDate())}-${d(agora.getHours())}${d(agora.getMinutes())}${d(agora.getSeconds())}`;
  const caminho = path.join(pasta, `${id}-${carimbo}.txt`);
  const ctx = s.contextoDaTela();
  const simNao = (v: boolean): string => (v ? "sim" : "não");
  const retrato = [
    `data: ${agora.toISOString()}`,
    `motor: ${s.motor.provedor}`,
    `status: ${s.estado.status}`,
    `motivo: ${motivo}`,
    `total na fila: ${total}`,
    `linha do cursor: ${ctx.linhaDoCursor ?? "?"}`,
    `terminal: ${COLUNAS_DO_TERMINAL}x${linhasDoTerminal(s.motor.provedor)}`,
    `caixa reconhecida: ${simNao(caixaIdentificada(tela, ctx))}`,
    `caixa vazia: ${simNao(caixaVaziaNaTela(tela, ctx))}`,
    `aviso de Enter: ${simNao(haAvisoDeEnterNoRodape(tela))}`,
    `diálogo: ${simNao(haDialogoNaTela(tela, ctx))}`,
    `linhas não vazias: ${tela.split("\n").filter((l) => l.trim() !== "").length}`,
  ].join("\n");
  try {
    fs.mkdirSync(pasta, { recursive: true, mode: 0o700 });
    // Um link no lugar da pasta levaria a permissão, a gravação e a limpeza para outro lugar.
    if (!fs.lstatSync(pasta).isDirectory()) throw new Error("telas-travadas não é uma pasta de verdade");
    fs.chmodSync(pasta, 0o700);
    const fd = fs.openSync(caminho, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try {
      fs.writeFileSync(fd, `${retrato}\n`);
    } finally {
      fs.closeSync(fd);
    }
    const doId = (f: string) => f.startsWith(`${id}-`) && /^\d{8}-\d{6}\.txt$/.test(f.slice(id.length + 1));
    const antigas = fs.readdirSync(pasta).filter(doId).sort().slice(0, -CAPTURAS_GUARDADAS);
    for (const f of antigas) fs.rmSync(path.join(pasta, f), { force: true });
    return caminho;
  } catch (err) {
    log.erro(
      s.a("fila"),
      `não consegui gravar o retrato da tela em ${caminho}: ${err instanceof Error ? err.message : err}`,
      "conferir espaço em disco e permissões da pasta de estado do runner",
    );
    return fs.existsSync(caminho) ? caminho : null;
  }
}

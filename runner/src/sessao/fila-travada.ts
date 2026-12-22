// Fila travada: há pedido esperando, o agente está ocioso e a entrega automática não sai. Aqui só se DETECTA,
// se guarda a tela e se pede um redesenho ao CLI. Nenhuma tecla é escrita e nada é reiniciado (quem reinicia é o
// watchdog e o painel, de fora).
import fs from "node:fs";
import path from "node:path";
import type pty from "node-pty";
import type { Sessao } from "../sessao.js";
import { type ItemDaFila, nomeSeguro } from "../fila-ocioso.js";
import { log } from "../logger.js";
import { mascarar } from "../mascara.js";
import { COLUNAS_DO_TERMINAL, SUBAGENTE_SEM_SINAL_MAX_MS, linhasDoTerminal } from "./constantes.js";
import { espelharFila } from "./fila.js";
import { caixaIdentificada, caixaVaziaNaTela, haAvisoDeEnterNoRodape, haDialogoNaTela } from "./telas.js";

export type MotivoDaFilaTravada = "aviso-enter" | "sem-caixa" | "caixa-com-texto" | "dialogo" | "tela-ilegivel";

export interface FilaTravada {
  desde: number;
  motivo: MotivoDaFilaTravada;
  maisAntigoEm: number;
  total: number;
  podeReiniciar: boolean;
  captura: string | null;
}

const ESCRITA_DO_DONO_RECENTE_MS = 10 * 60_000;
const REDESENHO_VOLTA_MS = 200;
const CAPTURAS_GUARDADAS = 10;

/** Os pedidos que esperam: a fila e os retidos que com certeza não saíram. */
function queEsperam(s: Sessao): ItemDaFila[] {
  return [...s.retidos.filter((it) => it.naoEnviado), ...s.filaQuandoIdle];
}

function maisAntigo(itens: ItemDaFila[]): ItemDaFila {
  return itens.reduce((a, b) => (b.em < a.em ? b : a));
}

function podeReiniciar(s: Sessao): boolean {
  const agora = Date.now();
  if ([...s.subagentesAtivos.values()].some((sinal) => agora - sinal <= SUBAGENTE_SEM_SINAL_MAX_MS)) return false;
  return s.escritaDeForaEm === 0 || agora - s.escritaDeForaEm >= ESCRITA_DO_DONO_RECENTE_MS;
}

/** Tira a marca de fila travada, se houver, e avisa quem ouve o estado. */
export function limparFilaTravada(s: Sessao, motivo: string | null = null): void {
  const t = s.filaTravada;
  if (!t) return;
  s.filaTravada = null;
  const minutos = Math.round((Date.now() - t.desde) / 60_000);
  log.info(
    s.a("fila"),
    motivo === null ? `a fila voltou a andar depois de ${minutos} min` : `a marca de fila travada saiu depois de ${minutos} min porque ${motivo}`,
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
    const itens = queEsperam(s);
    const espera = s.filaQuandoIdle.length > 0 || (s.digitacaoSuspensaEm !== null && itens.length > 0);
    if (!espera) return soltar();
    const frente = maisAntigo(itens);
    if (bloqueio && bloqueio.frente !== frente) soltar();
    bloqueio ??= { desde: Date.now(), frente };
    if (s.filaTravada) return atualizar(s, itens);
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

function marcar(s: Sessao, itens: ItemDaFila[], desde: number): void {
  for (const it of itens) it.travadaDesde ??= desde;
  espelharFila(s);
}

function motivoDaTela(s: Sessao, tela: string): MotivoDaFilaTravada {
  if (tela.trim() === "") return "tela-ilegivel";
  const ctx = s.contextoDaTela();
  const comTexto = caixaIdentificada(tela, ctx) && !caixaVaziaNaTela(tela, ctx);
  if (comTexto && haAvisoDeEnterNoRodape(tela)) return "aviso-enter";
  if (haDialogoNaTela(tela, ctx)) return "dialogo";
  return comTexto ? "caixa-com-texto" : "sem-caixa";
}

function publicar(s: Sessao, desde: number, tela: string): void {
  const itens = queEsperam(s);
  if (!itens.length) return;
  const motivo = motivoDaTela(s, tela);
  const captura = gravarCaptura(s, tela, motivo, itens.length);
  s.filaTravada = { desde, motivo, maisAntigoEm: maisAntigo(itens).em, total: itens.length, podeReiniciar: podeReiniciar(s), captura };
  s.mudar({});
  marcar(s, itens, desde);
  log.aviso(
    s.a("fila"),
    `a fila está travada (${motivo}): ${itens.length} pedido(s) esperando há ${Math.round((Date.now() - desde) / 1000)}s com o agente ocioso; ` +
      `tela guardada em ${captura ?? "(não consegui gravar)"}. Vou pedir um redesenho ao CLI`,
  );
}

function atualizar(s: Sessao, itens: ItemDaFila[]): void {
  const t = s.filaTravada!;
  marcar(s, itens, t.desde);
  const novo = { ...t, maisAntigoEm: maisAntigo(itens).em, total: itens.length, podeReiniciar: podeReiniciar(s) };
  if (novo.maisAntigoEm === t.maisAntigoEm && novo.total === t.total && novo.podeReiniciar === t.podeReiniciar) return;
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

/** A tela (com os segredos mascarados) num arquivo só do dono; guarda as CAPTURAS_GUARDADAS mais novas desta sessão. */
function gravarCaptura(s: Sessao, tela: string, motivo: MotivoDaFilaTravada, total: number): string | null {
  const pasta = path.join(s.pastaDeEstado, "telas-travadas");
  const id = nomeSeguro(s.id);
  const agora = new Date();
  const d = (n: number) => String(n).padStart(2, "0");
  const carimbo = `${agora.getFullYear()}${d(agora.getMonth() + 1)}${d(agora.getDate())}-${d(agora.getHours())}${d(agora.getMinutes())}${d(agora.getSeconds())}`;
  const caminho = path.join(pasta, `${id}-${carimbo}.txt`);
  const ctx = s.contextoDaTela();
  const cabecalho = [
    `data: ${agora.toISOString()}`,
    `motor: ${s.motor.provedor}`,
    `status: ${s.estado.status}`,
    `motivo: ${motivo}`,
    `total na fila: ${total}`,
    `linha do cursor: ${ctx.linhaDoCursor ?? "?"}`,
    `terminal: ${COLUNAS_DO_TERMINAL}x${linhasDoTerminal(s.motor.provedor)}`,
  ].join("\n");
  try {
    fs.mkdirSync(pasta, { recursive: true, mode: 0o700 });
    fs.chmodSync(pasta, 0o700);
    const fd = fs.openSync(caminho, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try {
      fs.writeFileSync(fd, `${cabecalho}\n\n${mascarar(tela, s.segredosParaMascara())}\n`);
    } finally {
      fs.closeSync(fd);
    }
    const doId = new RegExp(`^${id.replace(/\./g, "\\.")}-\\d{8}-\\d{6}\\.txt$`);
    const antigas = fs.readdirSync(pasta).filter((f) => doId.test(f)).sort().slice(0, -CAPTURAS_GUARDADAS);
    for (const f of antigas) fs.rmSync(path.join(pasta, f), { force: true });
    return caminho;
  } catch (err) {
    log.erro(
      s.a("fila"),
      `não consegui gravar a captura da tela em ${caminho}: ${err instanceof Error ? err.message : err}`,
      "conferir espaço em disco e permissões da pasta de estado do runner",
    );
    return fs.existsSync(caminho) ? caminho : null;
  }
}

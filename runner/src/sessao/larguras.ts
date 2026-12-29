import type xtermHeadless from "@xterm/headless";

/** Largura dos caracteres no emulador de tela, igual à que o Claude Code usa para desenhar.
 *
 *  O emulador vem com a tabela do Unicode 6, em que "✅" e "🩺" ocupam 1 coluna e o seletor de emoji (U+FE0F) não muda nada. O
 *  Claude Code conta 2 colunas por emoji. Como ele redesenha só o que mudou, com movimento de cursor, cada emoji deslocava a tela do
 *  emulador em relação à de verdade: sobravam letras antigas no texto e na caixa de composição, e a leitura da caixa deixava de
 *  valer (a digitação automática ficava suspensa até um redesenho completo). Aqui a conta é por grafema: emoji com U+FE0F, com tom de
 *  pele, com ZWJ (família, profissão) e bandeira ocupam 2 colunas. */
export const VERSAO_DAS_LARGURAS = "dgclaw-grafemas";

type Terminal = InstanceType<typeof xtermHeadless.Terminal>;

const RE_LARGO = /^\p{Emoji_Presentation}$/u;
const RE_PICTOGRAFICO = /^\p{Extended_Pictographic}$/u;
const RE_EXTENSOR = /^[\p{Mn}\p{Me}\p{Cf}]$/u;
const VS16 = 0xfe0f;
const ZWJ = 0x200d;

// O que veio antes, guardado pelo emulador entre um caractere e o seguinte (inclusive entre duas escritas).
const OUTRO = 0;
const PICTO = 1;
const PICTO_ZWJ = 2;
const BANDEIRA_PELA_METADE = 3;
const BASE_DE_TECLA = 4; // 0-9, # e *: viram emoji (1️⃣) com o U+FE0F

/** O formato de `charProperties` do xterm: estado nos bits altos, largura em 2 bits e "junta com o anterior" no bit 0. */
const empacotar = (estado: number, largura: number, junta: boolean): number => (estado << 3) | (largura << 1) | (junta ? 1 : 0);
const estadoDe = (p: number): number => p >> 3;
const larguraDe = (p: number): number => (p >> 1) & 3;

/** Fullwidth e Wide do Unicode que não são emoji (CJK, hangul, kana, formas de largura inteira). */
function ehCjkLargo(c: number): boolean {
  return (
    (c >= 0x1100 && c <= 0x115f) ||
    (c >= 0x2e80 && c <= 0x303e) ||
    (c >= 0x3041 && c <= 0xa4cf) ||
    (c >= 0xa960 && c <= 0xa97c) ||
    (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe6f) ||
    (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) ||
    (c >= 0x20000 && c <= 0x3fffd)
  );
}

export function larguraDoCaractere(c: number): 0 | 1 | 2 {
  if (c < 0x20 || (c >= 0x7f && c < 0xa0)) return 0;
  if (c < 0x300) return c === 0xad ? 0 : 1;
  const t = String.fromCodePoint(c);
  if (RE_EXTENSOR.test(t)) return 0;
  return ehCjkLargo(c) || RE_LARGO.test(t) ? 2 : 1;
}

export function propriedadesDoCaractere(c: number, anterior: number): number {
  if (c >= 0x20 && c < 0x7f) {
    const tecla = (c >= 0x30 && c <= 0x39) || c === 0x23 || c === 0x2a;
    return empacotar(tecla ? BASE_DE_TECLA : OUTRO, 1, false);
  }
  const antes = estadoDe(anterior);
  const larguraAntes = larguraDe(anterior);
  const largura = larguraDoCaractere(c);
  if (c >= 0x1f3fb && c <= 0x1f3ff && antes === PICTO) return empacotar(PICTO, 2, true);
  if (largura === 0) {
    // Sem nada antes (começo de linha, depois de um movimento de cursor) não há com o que juntar.
    if (larguraAntes === 0) return empacotar(OUTRO, 0, false);
    if (c === VS16 && (antes === PICTO || antes === BASE_DE_TECLA)) return empacotar(PICTO, 2, true);
    return empacotar(c === ZWJ && antes === PICTO ? PICTO_ZWJ : antes, larguraAntes, true);
  }
  const t = String.fromCodePoint(c);
  if (c >= 0x1f1e6 && c <= 0x1f1ff) {
    return antes === BANDEIRA_PELA_METADE ? empacotar(OUTRO, 2, true) : empacotar(BANDEIRA_PELA_METADE, largura, false);
  }
  if (RE_PICTOGRAFICO.test(t)) return antes === PICTO_ZWJ ? empacotar(PICTO, 2, true) : empacotar(PICTO, largura, false);
  return empacotar(OUTRO, largura, false);
}

/** Liga a tabela no emulador. Precisa de `allowProposedApi`. */
export function usarLargurasDoClaude(t: Terminal): void {
  t.unicode.register({ version: VERSAO_DAS_LARGURAS, wcwidth: larguraDoCaractere, charProperties: propriedadesDoCaractere } as Parameters<Terminal["unicode"]["register"]>[0]);
  t.unicode.activeVersion = VERSAO_DAS_LARGURAS;
}

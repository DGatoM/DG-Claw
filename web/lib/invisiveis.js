'use strict';
// O CLI remove os caracteres invisíveis antes de enviar o texto ao agente. Quem confere marcação ou segredo tem de
// olhar o texto como ele vai chegar, senão um caractere de largura zero no meio esconde o que se procura.

/** Classe (para montar expressões) do que pode vir entre duas letras sem aparecer. */
const INVISIVEIS = '[\\p{Cf}\\p{Cc}\\p{DI}]*';
// Quebra de linha e tab ficam: separam palavras de verdade.
const RX_INVISIVEL = /(?![\t\n\r])[\p{Cf}\p{Cc}\p{DI}]/gu;

const semInvisiveis = (texto) => String(texto == null ? '' : texto).replace(RX_INVISIVEL, '');

module.exports = { INVISIVEIS, semInvisiveis };

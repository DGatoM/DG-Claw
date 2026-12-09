'use strict';
/* gravacao-puro.js: as regras puras que mantêm a conversa viva com a tela à vista (testadas em
   web/test/gravacao-tela.test.js). Carregado antes do conversa.js; no navegador vira window.DGGravacaoPuro.

   O objetivo: a gravação em andamento (que só existe na memória da página) sobrevive ao cadeado e à sessão expirada.
   Para isso o cadeado precisa contar a conversa ocupada como uso, e a página nunca recarrega nem sai sozinha com a
   tela à vista. Nada da gravação é guardado fora da memória da página. Contrato: web/docs/CADEADO.md. */
(function (raiz, fabrica) {
  const m = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else raiz.DGGravacaoPuro = m;
})(this, function () {
  const ESPERA_MAX_MS = 20 * 60 * 1000;     // esperar a resposta do agente conta como uso por no máximo este tempo

  /**
   * Recarregar a página sozinha (para pegar o JS novo): só com a tela escondida e ociosa. Com a tela à vista a pessoa
   * está olhando para ela, e a página não pode sumir debaixo do dedo.
   */
  function decideRecarregar({ visivel, ociosa }) {
    return visivel === 'hidden' && !!ociosa;
  }

  /** O agente só "fala" para o cadeado enquanto o player toca de verdade: pausado (pelo cadeado, por exemplo) ou terminado não conta. */
  function falandoDeVerdade({ falando, pausado, terminou }) {
    return !!falando && !pausado && !terminou;
  }

  /**
   * A conversa está ocupada, para o cadeado contar como uso sem toque na tela: gravando de verdade (o gravador já
   * começou), ouvindo a voz do agente (`falando` já descontada de pausa e fim, ver falandoDeVerdade), ou esperando a
   * resposta há no máximo 20 min desde o envio. NÃO conta: pedir o microfone, abrir o gravador nem transcrever.
   */
  function ocupadaAgora({ gravando, micAbrindo, falando, esperando, esperandoDesde, agora }) {
    if (gravando && !micAbrindo) return true;
    if (falando) return true;
    return !!esperando && typeof esperandoDesde === 'number' && typeof agora === 'number' && agora - esperandoDesde <= ESPERA_MAX_MS;
  }

  return { ESPERA_MAX_MS, decideRecarregar, falandoDeVerdade, ocupadaAgora };
});

'use strict';

// Filtro do handshake RFB da Tela do agente. O proxy passa os bytes que o container manda (nao confiavel)
// por aqui ate o servidor oferecer so o login por senha (tipo 2); depois disso o proxy volta ao pipe direto.
// Os bytes chegam como quadros WebSocket (RFC 6455) do servidor, sem mascara e sem compressao.

const VERSAO = Buffer.from('RFB 003.008\n', 'latin1');
const LIMITE = 4096;

function criarFiltroRfb() {
  let pend = Buffer.alloc(0); // bytes recebidos que ainda nao formam um quadro completo
  let fila = [];              // quadros completos presos: { bytes, fimRfb }
  let rfb = Buffer.alloc(0);  // payload RFB acumulado dos quadros ja lidos
  let validado = 0;           // quantos bytes do inicio de rfb ja foram validados
  let total = 0;
  let estado = null;          // null | 'ok' | motivo da recusa

  function recusar(motivo) {
    estado = motivo; pend = null; fila = null; rfb = null;
    return { liberar: Buffer.alloc(0), fim: motivo };
  }

  // Confere o que ja chegou do payload RFB. Devolve null (segue), 'ok' ou o motivo da recusa.
  function conferir() {
    const n = Math.min(rfb.length, 12);
    if (!rfb.subarray(0, n).equals(VERSAO.subarray(0, n))) return { recusa: 'versao do protocolo diferente de 3.8' };
    if (rfb.length < 12) return null;
    validado = 12;
    if (rfb.length < 13) return null;
    const qtd = rfb[12];
    if (qtd === 0) return { recusa: 'servidor sem nenhum tipo de login (lista vazia)' };
    for (let i = 13; i < Math.min(rfb.length, 13 + qtd); i++) {
      if (rfb[i] !== 2) return { recusa: 'tipo de login diferente da senha da Tela' };
    }
    if (rfb.length >= 13 + qtd) return { ok: true };
    return null;
  }

  return function filtrar(pedaco) {
    if (estado === 'ok') return { liberar: pedaco, fim: 'ok' };
    if (estado) return { liberar: Buffer.alloc(0), fim: estado };
    total += pedaco.length;
    if (total > LIMITE) return recusar('mais de 4096 bytes sem a lista de tipos de login');
    pend = pend.length ? Buffer.concat([pend, pedaco]) : pedaco;
    let decisao = null;

    while (!decisao) {
      if (pend.length < 2) break;
      const b0 = pend[0], b1 = pend[1];
      if (b0 & 0x70) return recusar('quadro WebSocket com bits reservados ligados (extensao)');
      if (b1 & 0x80) return recusar('quadro WebSocket do servidor com mascara');
      const op = b0 & 0x0f;
      const controle = op >= 8;
      if (op !== 0 && op !== 2 && !(op >= 8 && op <= 10)) return recusar('quadro WebSocket que nao e binario');
      let tam = b1 & 0x7f, cab = 2;
      if (tam === 126) {
        if (pend.length < 4) break;
        tam = pend.readUInt16BE(2); cab = 4;
      } else if (tam === 127) {
        if (pend.length < 10) break;
        if (pend.readUInt32BE(2) !== 0) return recusar('quadro WebSocket grande demais antes da lista de tipos de login');
        tam = pend.readUInt32BE(6); cab = 10;
      }
      if (controle && (tam > 125 || !(b0 & 0x80))) return recusar('quadro de controle WebSocket invalido');
      if (cab + tam > LIMITE) return recusar('quadro WebSocket grande demais antes da lista de tipos de login');
      if (pend.length < cab + tam) break;
      const bytes = pend.subarray(0, cab + tam);
      pend = pend.subarray(cab + tam);
      if (!controle) rfb = Buffer.concat([rfb, bytes.subarray(cab)]);
      fila.push({ bytes, fimRfb: rfb.length });
      const r = conferir();
      if (r && r.recusa) return recusar(r.recusa);
      if (r && r.ok) decisao = 'ok';
    }

    const saida = [];
    if (decisao === 'ok') {
      for (const q of fila) saida.push(q.bytes);
      saida.push(pend);
      estado = 'ok'; pend = null; fila = null; rfb = null;
      return { liberar: Buffer.concat(saida), fim: 'ok' };
    }
    while (fila.length && fila[0].fimRfb <= validado) saida.push(fila.shift().bytes);
    return { liberar: Buffer.concat(saida), fim: null };
  };
}

module.exports = { criarFiltroRfb };

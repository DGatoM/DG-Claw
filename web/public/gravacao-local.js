/* gravacao-local.js: guarda no aparelho (IndexedDB) cada pedaço do áudio que está sendo gravado, para a gravação
   sobreviver a uma página que cai. É a única cópia: nada disto vai ao servidor (ver gravacao-puro.js).
   Banco próprio ("dg-gravacoes"), duas lojas:
     pedacos  chave [gid, índice] -> { i, blob }
     resumos  chave gid           -> { gid, conta, agente, mime, pedacos, iniciadaEm, em, estado? }
   Cada gravação leva o nome da conta e o agente: outra pessoa que use o mesmo navegador não vê o áudio de quem gravou.
   Apagar o banco inteiro (ao sair) é feito por limpa-gravacoes.js, direto no indexedDB, e por isso esta conexão se fecha
   sozinha quando alguém pede para trocar a versão ou apagar o banco (onversionchange): senão ela bloquearia o apagar. */
(function (raiz) {
  'use strict';
  const NOME = 'dg-gravacoes';
  const VERSAO = 1;
  let banco = null;
  let encerrado = false;

  function abre() {
    if (encerrado) return Promise.reject(new Error('a conta saiu: as gravações deste aparelho foram apagadas'));
    if (!banco) {
      banco = new Promise((resolve, reject) => {
        if (!raiz.indexedDB) return reject(new Error('este navegador não guarda dados no aparelho (sem IndexedDB)'));
        const r = raiz.indexedDB.open(NOME, VERSAO);
        r.onupgradeneeded = () => {
          const db = r.result;
          if (!db.objectStoreNames.contains('pedacos')) db.createObjectStore('pedacos');
          if (!db.objectStoreNames.contains('resumos')) db.createObjectStore('resumos');
        };
        r.onsuccess = () => {
          const db = r.result;
          db.onversionchange = () => { db.close(); banco = null; };
          resolve(db);
        };
        r.onerror = () => reject(r.error || new Error('não consegui abrir o banco de gravações'));
        r.onblocked = () => reject(new Error('o banco de gravações está bloqueado por outra janela'));
      });
      banco.catch(() => { banco = null; });   // a próxima chamada tenta abrir de novo
    }
    return banco;
  }

  /** Roda `fn(lojaPedacos, lojaResumos)` numa transação e devolve o que ele pedir via `saida()` quando ela termina. */
  async function transacao(modo, fn) {
    const db = await abre();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['pedacos', 'resumos'], modo);
      let saida;
      try { saida = fn(tx.objectStore('pedacos'), tx.objectStore('resumos')); } catch (e) { try { tx.abort(); } catch (_) { /* já abortada */ } reject(e); return; }
      tx.oncomplete = () => resolve(typeof saida === 'function' ? saida() : saida);
      tx.onerror = () => reject(tx.error || new Error('falha ao gravar no aparelho'));
      tx.onabort = () => reject(tx.error || new Error('a gravação no aparelho foi cancelada (falta de espaço?)'));
    });
  }

  const pedido = (req) => { let v; req.onsuccess = () => { v = req.result; }; return () => v; };

  /** Guarda o pedaço `i` e atualiza o resumo da gravação, na mesma transação. */
  function guarda({ gid, conta, agente, mime, i, blob, iniciadaEm }) {
    return transacao('readwrite', (pedacos, resumos) => {
      pedacos.put({ i, blob }, [gid, i]);
      resumos.put({ gid, conta, agente, mime, pedacos: i + 1, iniciadaEm, em: Date.now() }, gid);
    });
  }

  /** As gravações guardadas desta conta e deste agente: [{ gid, mime, pedacos, iniciadaEm, em, estado }]. */
  function lista(conta, agente) {
    return transacao('readonly', (pedacos, resumos) => pedido(resumos.getAll()))
      .then((todos) => (todos || []).filter((r) => r && r.conta === conta && r.agente === agente));
  }

  /** Os pedaços da gravação, como pares { i, blob } (sem garantia de ordem nem de continuidade: quem usa confere). */
  function pedacosDe(gid) {
    return transacao('readonly', (pedacos) => pedido(pedacos.getAll(raiz.IDBKeyRange.bound([gid, 0], [gid, Infinity]))))
      .then((regs) => (regs || []).filter((r) => r && Number.isInteger(r.i)).map((r) => ({ i: r.i, blob: r.blob })));
  }

  /** Só os índices dos pedaços guardados (sem ler os áudios): para a faixa saber se há buraco antes de recuperar. */
  function indicesDe(gid) {
    return transacao('readonly', (pedacos) => pedido(pedacos.getAllKeys(raiz.IDBKeyRange.bound([gid, 0], [gid, Infinity]))))
      .then((chaves) => (chaves || []).map((k) => k[1]));
  }

  function apaga(gid) {
    return transacao('readwrite', (pedacos, resumos) => {
      pedacos.delete(raiz.IDBKeyRange.bound([gid, 0], [gid, Infinity]));
      resumos.delete(gid);
    });
  }

  /** Apaga as gravações paradas há mais de `idadeMs` (ninguém recupera um áudio de semanas atrás). */
  async function limpaAntigas(idadeMs) {
    const limite = Date.now() - idadeMs;
    const todos = await transacao('readonly', (pedacos, resumos) => pedido(resumos.getAll()));
    for (const r of todos || []) if (r && typeof r.em === 'number' && r.em < limite) await apaga(r.gid);
  }

  /**
   * A conta saiu (nesta aba ou em outra): fecha a conexão e não reabre o banco até a página ser recarregada. Depois disto
   * guarda() recusa, e a gravação em curso segue só na memória da página.
   */
  async function encerra() {
    encerrado = true;
    if (!banco) return;
    const b = banco; banco = null;
    try { (await b).close(); } catch (e) { /* já estava fechado ou nunca abriu */ }
  }

  raiz.DGGravacaoLocal = { guarda, lista, pedacosDe, indicesDe, apaga, limpaAntigas, encerra, RETENCAO_MS: 7 * 24 * 3600 * 1000 };
})(typeof window !== 'undefined' ? window : globalThis);

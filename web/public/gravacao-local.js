/* gravacao-local.js: guarda no aparelho (IndexedDB) cada pedaço do áudio que está sendo gravado, para a gravação
   sobreviver a uma página que cai. É a segunda cópia: a primeira vai ao servidor (ver gravacao-puro.js).
   Banco próprio ("dg-gravacoes"), duas lojas:
     pedacos  chave [gid, índice] -> { blob }
     resumos  chave gid           -> { gid, conta, agente, mime, pedacos, iniciadaEm, em }
   Cada gravação leva o nome da conta e o agente: outra pessoa que use o mesmo navegador não vê o áudio de quem gravou. */
(function (raiz) {
  'use strict';
  const NOME = 'dg-gravacoes';
  const VERSAO = 1;
  let banco = null;

  function abre() {
    if (!banco) {
      banco = new Promise((resolve, reject) => {
        if (!raiz.indexedDB) return reject(new Error('este navegador não guarda dados no aparelho (sem IndexedDB)'));
        const r = raiz.indexedDB.open(NOME, VERSAO);
        r.onupgradeneeded = () => {
          const db = r.result;
          if (!db.objectStoreNames.contains('pedacos')) db.createObjectStore('pedacos');
          if (!db.objectStoreNames.contains('resumos')) db.createObjectStore('resumos');
        };
        r.onsuccess = () => resolve(r.result);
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
      pedacos.put({ blob }, [gid, i]);
      resumos.put({ gid, conta, agente, mime, pedacos: i + 1, iniciadaEm, em: Date.now() }, gid);
    });
  }

  /** As gravações guardadas desta conta e deste agente: [{ gid, mime, pedacos, iniciadaEm, em }]. */
  function lista(conta, agente) {
    return transacao('readonly', (pedacos, resumos) => pedido(resumos.getAll()))
      .then((todos) => (todos || []).filter((r) => r && r.conta === conta && r.agente === agente));
  }

  /** Os pedaços (Blob) de `de` em diante, em ordem. */
  function pedacosDe(gid, de) {
    return transacao('readonly', (pedacos) => pedido(pedacos.getAll(raiz.IDBKeyRange.bound([gid, de], [gid, Infinity]))))
      .then((regs) => (regs || []).map((r) => r.blob));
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

  /** Sair da conta: apaga o banco inteiro (todas as contas e agentes deste aparelho). */
  async function apagaBanco() {
    if (banco) { try { (await banco).close(); } catch (e) { /* já estava fechado */ } banco = null; }
    if (!raiz.indexedDB) return;
    await new Promise((resolve, reject) => {
      const r = raiz.indexedDB.deleteDatabase(NOME);
      r.onsuccess = () => resolve();
      r.onerror = () => reject(r.error || new Error('não consegui apagar o banco de gravações'));
      r.onblocked = () => { console.warn('gravações: outra janela ainda usa o banco; ele some quando ela fechar'); resolve(); };
    });
  }

  raiz.DGGravacaoLocal = { guarda, lista, pedacosDe, apaga, limpaAntigas, apagaBanco, RETENCAO_MS: 7 * 24 * 3600 * 1000 };
})(typeof window !== 'undefined' ? window : globalThis);

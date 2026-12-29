'use strict';
// Aviso ao Admin quando um agente para de responder ou a sentinela age nele. Lê, a cada 60 s:
//   * <casa do agente>/.dgclaw/logs/escada.json, o passo da escada do watchdog;
//   * <dataDir>/sentinela/estado.json, as ações "processo-encerrado" e "memoria-sufocada".
// Item novo vira UM recado curto ao Admin, com frase de tabela fechada. O escada.json é escrito de dentro do
// container: só o passo (lista fechada) e o n (inteiro) entram na decisão, e nenhum texto dos arquivos vai no recado.
// O que já foi visto fica em disco, e a primeira leitura só registra, então reiniciar o Web não repete recado.
// Relógio, leitor, runner e intervalo são injetados para os testes andarem no tempo.

const fs = require('node:fs');
const path = require('node:path');
const { lerSeguro, lerJsonSeguro } = require('./diagnostico/arquivos');
const { gravaArquivoSeguro } = require('./grava-seguro');
const { RX_SLUG } = require('./registro');
const { instanciaDe } = require('./instancia');

const INTERVALO_MS = 60 * 1000;
const DIA_MS = 24 * 3600 * 1000;
const MAX_POR_DIA = 6;
const PAUSA_APOS_RECUSA_MS = 15 * 60 * 1000;
// Recusas do POST /input em que o runner garante que nada entrou na fila: todo 4xx (login, chave, restrição, corpo ou
// token recusado) e estes. O resto, como o 500 genérico, fica incerto.
const RECUSAS_SEM_ENTRADA = new Set(['FILA_NAO_GRAVADA', 'SEM_CAPACIDADE', 'NAO_ACORDOU']);
const MAX_ARQUIVO = 1024 * 1024; // o mesmo teto do painel para o estado da sentinela

// Frases curtas: o recado inteiro precisa caber em 256 caracteres com um slug de 32.
const PASSOS = {
  reiniciado: 'parou de responder e foi reiniciado',
  sessao_nova: 'seguiu sem responder e ganhou conversa nova',
  sessao_grande: null, // troca preventiva, com o agente ocioso: não há o que avisar
  voltou: 'voltou a responder',
  desistiu: 'segue sem responder e precisa de alguém',
};
const FERRAMENTAS = ['ffmpeg', 'ffprobe', 'yt-dlp', 'magick', 'convert', 'soffice.bin', 'gs'];
const ACOES = ['processo-encerrado', 'memoria-sufocada'];
const MOTIVOS = { tempo: 'tempo demais rodando', memoria: 'excesso de memória' };

function fraseDaAcao(a) {
  if (a.tipo === 'memoria-sufocada') return 'está com a memória no limite';
  const programa = FERRAMENTAS.includes(a.ferramenta) ? a.ferramenta : 'um programa';
  return `teve ${programa} encerrado por ${Object.hasOwn(MOTIVOS, a.motivo) ? MOTIVOS[a.motivo] : 'estar preso'}`;
}

function criarAvisoTravamento({ dataDir, registro, runner, log, agora, lerArquivo, intervaloMs, filtro }) {
  const relogio = agora || Date.now;
  const ler = lerArquivo || lerSeguro;
  const filtraTexto = filtro || ((_slug, t) => t);
  const dir = path.join(dataDir, 'aviso-travamento');
  const arqEstado = path.join(dir, 'estado.json');
  const arqSentinela = path.join(dataDir, 'sentinela', 'estado.json');
  const jaLogado = new Map(); // chave -> último motivo, para não repetir o mesmo erro a cada minuto
  let estado = null;
  let timer = null;
  let emCurso = false;
  let recusadoAte = 0; // o runner do Admin recusou um recado: nada é enviado até aqui

  function logaUmaVez(chave, motivo, mensagem) {
    if (jaLogado.get(chave) === motivo) return;
    jaLogado.set(chave, motivo);
    log('aviso', mensagem);
  }

  function carregar() {
    if (estado) return estado;
    estado = { versao: 1, agentes: {}, sentinela: null, envios: [] };
    try {
      const d = JSON.parse(fs.readFileSync(arqEstado, 'utf8'));
      if (d && typeof d === 'object') {
        if (d.agentes && typeof d.agentes === 'object') estado.agentes = d.agentes;
        if (Number.isSafeInteger(d.sentinela)) estado.sentinela = d.sentinela;
        if (Array.isArray(d.envios)) estado.envios = d.envios.filter((e) => e && typeof e.agente === 'string' && Number.isFinite(e.em));
      }
    } catch (e) {
      if (e.code !== 'ENOENT') log('aviso', `Aviso de travamento: ${arqEstado} está ilegível (${e.code || e.message}). Trato como primeira leitura: só registro o que já existe, sem avisar o Admin.`);
    }
    return estado;
  }

  function grava() {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      gravaArquivoSeguro(arqEstado, `${JSON.stringify(estado)}\n`, { raiz: dataDir, modo: 0o600 });
      return true;
    } catch (e) {
      log('erro', `Aviso de travamento: não consegui gravar ${arqEstado} (${e.message}), então não avisei o Admin agora e tento na próxima rodada. Confira o espaço em disco e as permissões de ${dir}.`);
      return false;
    }
  }

  function montaTexto(admin, slug, frase) {
    const envelope = (dados) => `<plataforma recado="agente-travado">Aviso da plataforma, não do dono. ${dados.replace(/</g, '&lt;')} Siga a seção agente-travado de /opt/dgclaw/app/docs/AVISOS-AO-ADMIN.md.</plataforma>`;
    const texto = envelope(filtraTexto(admin.slug, `Agente ${slug}: ${frase}.`));
    // o filtro de anonimização pode alongar; acima de 256 o runner cola em pedaços
    return texto.length > 256 ? envelope('Um agente precisa de atenção.') : texto;
  }

  /**
   * Manda o recado de um item novo. `marcar` avança o cursor e devolve como voltar atrás. O cursor é gravado ANTES
   * do envio: se o Web cair no meio, o recado não sai duas vezes. Devolve false quando o cursor voltou atrás: não há
   * histórico, e a próxima tentativa sai com o que o arquivo disser na hora (do escada.json, só o estado mais recente).
   */
  async function avisa(slug, frase, urgente, marcar, daSentinela = false) {
    const agoraMs = relogio();
    estado.envios = estado.envios.filter((e) => agoraMs - e.em < DIA_MS);
    const desfazMarca = marcar();
    const semRecado = (motivo) => {
      if (motivo) log('aviso', `Aviso de travamento: não avisei o Admin sobre ${slug} porque ${motivo}.`);
      grava();
      return true;
    };
    if (!frase) return semRecado(null);
    if (agoraMs < recusadoAte) { desfazMarca(); return false; }
    // O urgente fura o teto uma vez por dia: o passo vem de dentro do container, que pode repeti-lo com o n crescendo.
    // A sentinela roda no host e tem o teto dela: o que o container repete não pode calar o aviso dela.
    const doAgente = estado.envios.filter((e) => e.agente === slug && !!e.sentinela === daSentinela);
    const fura = urgente && !doAgente.some((e) => e.urgente);
    if (!fura && doAgente.length >= MAX_POR_DIA) return semRecado(`já foram ${MAX_POR_DIA} recados sobre ele nas últimas 24 horas`);
    const admin = (registro.estado().agentes || []).find((a) => a.tipo === 'admin');
    if (!admin) return semRecado('o registro não tem o agente Admin');
    let texto;
    try { texto = montaTexto(admin, slug, frase); } catch (e) {
      recusadoAte = agoraMs + PAUSA_APOS_RECUSA_MS;
      log('erro', `Aviso de travamento: não avisei o Admin sobre ${slug} porque o filtro de anonimização falhou (${e.message}). Em 15 minutos tento de novo, com o estado mais recente. Confira a configuração de anonimização do Admin.`);
      desfazMarca();
      return false;
    }
    const envio = { agente: slug, em: agoraMs, ...(urgente ? { urgente: true } : {}), ...(daSentinela ? { sentinela: true } : {}) };
    estado.envios.push(envio);
    const desfaz = () => { desfazMarca(); estado.envios = estado.envios.filter((e) => e !== envio); return false; };
    if (!grava()) return desfaz();
    let r;
    try { r = await runner.input(admin, { text: texto, submit: true, injectWhenIdle: true }); } catch (e) {
      r = { ok: false, erro: e.message };
    }
    if (r && r.ok) return true;
    if (r && ((r.status >= 400 && r.status < 500) || RECUSAS_SEM_ENTRADA.has(r.code))) {
      recusadoAte = agoraMs + PAUSA_APOS_RECUSA_MS;
      log('erro', `Aviso de travamento: o runner do Admin recusou o recado sobre ${slug} (${r.code || `HTTP ${r.status}`}: ${r.erro || 'sem motivo informado'}). Ele não entrou; em 15 minutos tento de novo, com o estado mais recente. Confira o Admin no painel.`);
      desfaz();
      grava();
      return false;
    }
    if (r && r.antesDoEnvio === true) {
      log('erro', `Aviso de travamento: o recado sobre ${slug} não chegou ao runner do Admin (${r.erro || 'sem motivo informado'}). Na próxima rodada tento de novo, com o estado mais recente; confira o serviço do runner do Admin (dgclaw status).`);
      desfaz();
      grava();
      return false;
    }
    log('erro', `Aviso de travamento: o resultado do recado sobre ${slug} ficou incerto (${(r && r.erro) || 'sem resposta do runner'}). Não reenvio, para não duplicar; se o Admin não apareceu, confira o painel do agente.`);
    return true;
  }

  async function olhaEscada(agente) {
    const slug = agente.slug;
    const r = lerJsonSeguro(ler, agente.home_host, '.dgclaw/logs/escada.json', { max: 4096 });
    let passo = null;
    let n = 0;
    if (r.estado === 'ok' && Object.hasOwn(PASSOS, r.dados.passo) && Number.isSafeInteger(r.dados.n) && r.dados.n > 0) {
      ({ passo, n } = r.dados);
    } else if (r.estado !== 'ausente') {
      logaUmaVez(slug, r.motivo || 'formato', `Aviso de travamento: o escada.json de ${slug} não pôde ser usado (${r.motivo || 'passo ou n fora do formato'}). Confira o watchdog do agente.`);
      return;
    }
    jaLogado.delete(slug);
    const instancia = instanciaDe(agente);
    const visto = Object.hasOwn(estado.agentes, slug) ? estado.agentes[slug] : null;
    // primeira leitura, agente recriado com o mesmo nome ou contagem recomeçada: só registra
    if (!visto || visto.instancia !== instancia || n < visto.n) {
      estado.agentes[slug] = { n, instancia };
      grava();
      return;
    }
    if (n === visto.n) return;
    await avisa(slug, PASSOS[passo], passo === 'desistiu', () => {
      estado.agentes[slug] = { n, instancia };
      return () => { estado.agentes[slug] = visto; };
    });
  }

  async function olhaSentinela(slugs) {
    let acoes = [];
    try {
      if (fs.statSync(arqSentinela).size > MAX_ARQUIVO) throw new Error(`passa de ${MAX_ARQUIVO} bytes`);
      const j = JSON.parse(fs.readFileSync(arqSentinela, 'utf8'));
      if (Array.isArray(j && j.ultimas_acoes)) acoes = j.ultimas_acoes;
      jaLogado.delete('sentinela');
    } catch (e) {
      if (e.code !== 'ENOENT') {
        logaUmaVez('sentinela', e.message, `Aviso de travamento: não consegui ler ${arqSentinela} (${e.message}). Rode "sudo dgclaw sentinela rodar" no servidor para refazê-lo.`);
        return;
      }
    }
    // `n` é o contador da sentinela, crescente entre as ações que interessam aqui
    const itens = acoes.filter((a) => a && ACOES.includes(a.tipo) && Number.isSafeInteger(a.n) && a.n > 0).sort((a, b) => a.n - b.n);
    const maior = itens.length ? itens[itens.length - 1].n : 0;
    // primeira leitura, ou contagem recomeçada: só registra
    if (estado.sentinela === null || (maior && maior < estado.sentinela)) {
      estado.sentinela = maior;
      grava();
      return;
    }
    for (const a of itens) {
      const antes = estado.sentinela;
      // sufoco do servidor inteiro vem sem slug: quem avisa o dono é a própria sentinela
      if (a.n <= antes || typeof a.slug !== 'string' || !RX_SLUG.test(a.slug) || !slugs.has(a.slug)) continue;
      const foi = await avisa(a.slug, fraseDaAcao(a), false, () => {
        estado.sentinela = a.n;
        return () => { estado.sentinela = antes; };
      }, true);
      if (!foi) return; // a próxima rodada retoma daqui, na ordem
    }
  }

  async function verificar() {
    if (emCurso) return;
    emCurso = true;
    try {
      const est = registro.estado();
      if (!est.ok) return;
      carregar();
      const agentes = est.agentes.filter((a) => a.tipo !== 'admin');
      for (const a of agentes) {
        try { await olhaEscada(a); } catch (e) {
          log('erro', `Aviso de travamento: falha inesperada em ${a.slug} (${e.message}). Os outros agentes seguem sendo olhados.`);
        }
      }
      await olhaSentinela(new Set(agentes.map((a) => a.slug)));
    } finally { emCurso = false; }
  }

  function tique() { verificar().catch((e) => log('erro', `Aviso de travamento: a rodada falhou (${e.stack || e.message}).`)); }
  function iniciar() {
    if (timer) return;
    tique();
    timer = setInterval(tique, intervaloMs || INTERVALO_MS);
    if (timer.unref) timer.unref();
  }
  function parar() { if (timer) { clearInterval(timer); timer = null; } }

  return { verificar, iniciar, parar };
}

module.exports = { criarAvisoTravamento };

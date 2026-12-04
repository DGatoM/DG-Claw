#!/usr/bin/env node
'use strict';
// DG Claw Web: login, conversa com os agentes, proxy dos painéis. Node 22, sem dependências.

const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const http = require('node:http');

const H = require('./lib/http');
const { carregaConfig } = require('./lib/config');
const { criarRegistro } = require('./lib/registro');
const { criarRunner } = require('./lib/runner');
const { criarAuth } = require('./lib/auth');
const { criarMidia } = require('./lib/media');
const { criarAvatar } = require('./lib/avatar');
const { criarCompartilhados } = require('./lib/compartilhados');
const { criarLeitor, paraContainer } = require('./lib/thread');
const { criarLeitorRollout } = require('./lib/rollout');
const { criarConversa, RX_CLIENTE_ID } = require('./lib/conversa');
const { criarComandos } = require('./lib/comandos');
const { lerMultipart, nomeSeguro, nomeNeutro } = require('./lib/uploads');
const { gravaAnexo: gravaAnexoReal } = require('./lib/grava-anexo');
const { instanciaDe } = require('./lib/instancia');
const { entregar: entregarSeguro, ErroEntrega } = require('./lib/entrega-segura');
const { abrirStream } = require('./lib/sse');
const { criarProxy, CABECALHOS_PV, CORS_PREFLIGHT_PV } = require('./lib/proxy');
const { criarPainelToken } = require('./lib/painel-token');
const { criarBilhetes } = require('./lib/painel-bilhete');
const OPS_PAINEL = require('./public/painel-operacoes');
const { criarCofreAgente } = require('./lib/cofre-agente');
const { criarCofreRotas } = require('./lib/cofre-rotas');
const { criarAlertas } = require('./lib/alertas');
const { criarFoco } = require('./lib/foco');
const { criarVoz } = require('./lib/voz');
const { criarSigilo } = require('./lib/sigilo');
const { criarAnonimizar } = require('./lib/anonimizar');
const { criarRotasAnonimizar } = require('./lib/anonimizar-rotas');
const { criarOnboarding } = require('./lib/onboarding');
const { criarLogin } = require('./lib/login');
const { criarContaColaborador } = require('./lib/conta-colaborador');
const { criarPrimeiroAcesso } = require('./lib/primeiro-acesso');
const { criarCaixaAgente, quemChamou } = require('./lib/caixa-agente');
const { criarPush } = require('./lib/push');
const { criarLembretes } = require('./lib/lembretes');
const { criarEstados } = require('./lib/estados');
const { criarPrefsAtencao } = require('./lib/prefs-atencao');
const { criarModalLoginPrefs } = require('./lib/modal-login-prefs');
const { criarVigiaAtencao } = require('./lib/vigia-atencao');
const { criarVigiaSaudeRetida } = require('./lib/vigia-saude-retida');
const { lerSeguro } = require('./lib/diagnostico/arquivos');
const { criarMesa } = require('./lib/mesa');
const { criarPedidos } = require('./lib/pedidos');
const { criarManual } = require('./lib/manual');
const { criarAvisos } = require('./lib/avisos');
const { criarAtualizacao } = require('./lib/atualizacao');
const { criarIntegracoesVigia } = require('./lib/integracoes-vigia');
const { criarSeguranca } = require('./lib/seguranca');
const { criarLogsRotas, autorizado: logsAutorizado } = require('./lib/logs-rotas');
const { criarRondaPainel } = require('./lib/ronda-painel');
const { criarNaoLidas } = require('./lib/nao-lidas');
const { criarChavesApi, ESCOPOS } = require('./lib/chaves-api');
const { criarUso } = require('./lib/uso');
const { criarColaboradores } = require('./lib/colaboradores');
const { criarColaboradoresRotas } = require('./lib/colaboradores-rotas');
const { criarEmail } = require('./lib/email');
const { criarCadeado, MSG_TRAVADO } = require('./lib/cadeado');
const { criarMarca } = require('./lib/marca');
const { lerAssetlinks } = require('./lib/assetlinks');
const escopo = require('./lib/escopo');

const METODOS_QUE_ESCREVEM = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const TIPOS_ESTATICOS = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8', '.map': 'application/json', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.mp4': 'video/mp4', '.webm': 'video/webm',
};
const RX_SLUG_ROTA = /^[a-z0-9][a-z0-9-]{0,31}$/;

const loginReserva = (nome) => '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"><title>Entrar</title>' +
  '<style>body{font-family:system-ui,sans-serif;max-width:22rem;margin:14vh auto;padding:0 1rem}input,button{display:block;width:100%;margin:.5rem 0;padding:.6rem;font-size:1rem}</style></head><body>' +
  '<h1>' + nome + '</h1><p id="e" style="color:#b00"></p><form method="post" action="/login"><input name="usuario" placeholder="Usuário" autocomplete="username" required>' +
  '<input name="senha" type="password" placeholder="Senha" autocomplete="current-password" required><input type="hidden" name="next" value=""><button>Entrar</button></form>' +
  '<script>var q=new URLSearchParams(location.search);document.getElementById("e").textContent=q.get("erro")||"";document.querySelector("[name=next]").value=q.get("next")||"/"</script></body></html>';

/** `next` só vale se for caminho relativo do próprio site. */
function proximoSeguro(v) {
  const s = typeof v === 'string' ? v : '';
  if (!s.startsWith('/') || s.startsWith('//') || s.startsWith('/\\') || /[\x00-\x1f]/.test(s) || s.startsWith('/login') || s.startsWith('/sair')) return '/';
  return s;
}

/** O coletor é a Parte B do diagnóstico. Sem o módulo instalado, a rota responde 503 com o motivo em vez de derrubar o Web. */
function montaDiagnostico(deps) {
  let criar;
  try {
    ({ criarDiagnostico: criar } = require('./lib/diagnostico'));
  } catch (e) {
    if (e.code !== 'MODULE_NOT_FOUND' || !/lib[\\/]diagnostico/.test(String(e.message))) throw e;
    deps.log('erro', 'O coletor de diagnóstico não está instalado (falta web/lib/diagnostico). A rota /api/v1/diagnostico vai responder 503 até a instalação ser refeita.');
    return {
      async responder(req, res) {
        H.erroJson(res, 503, 'O coletor de diagnóstico não está instalado neste servidor.', { como_resolver: 'Atualize o DG Claw (sudo dgclaw atualizar) para instalar o coletor.' });
      },
    };
  }
  return criar(deps);
}

/** "20/10/2026" no fuso do Web, para as mensagens que o suporte lê. */
function dataCurta(iso, tz) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  try { return new Intl.DateTimeFormat('pt-BR', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric' }).format(d); } catch (_) { return iso.slice(0, 10); }
}

/**
 * Passa TODA resposta dinâmica de `res` pelo `filtro` (texto a texto) antes de sair: JSON e qualquer text/*.
 * `estatica` (documentação, por nome exato de rota) segue como está. Tipo de conteúdo que não sei filtrar,
 * com corpo, vira 503: para agente com a anonimização ligada, na dúvida não se entrega.
 */
function filtraRespostaDaCaixa(res, filtro, log, estatica) {
  if (estatica) return;
  const writeHead = res.writeHead.bind(res); const end = res.end.bind(res);
  let status = null; let cabecalhos = {}; const pedacos = [];
  res.writeHead = (s, h) => { status = s; cabecalhos = Object.assign({}, h && typeof h === 'object' ? h : {}); return res; };
  res.write = (c) => { pedacos.push(Buffer.from(c)); return true; };
  res.end = (c) => {
    if (c) pedacos.push(Buffer.from(c));
    let corpo = Buffer.concat(pedacos);
    const tipo = String(Object.entries(cabecalhos).find(([k]) => k.toLowerCase() === 'content-type')?.[1] || res.getHeader('content-type') || '');
    let codigo = status || res.statusCode;
    let recusa = null;
    if (corpo.length) {
      try {
        if (/json/i.test(tipo)) corpo = Buffer.from(JSON.stringify(filtro(JSON.parse(corpo.toString('utf8')))), 'utf8');
        else if (/^\s*text\//i.test(tipo)) corpo = Buffer.from(filtro(corpo.toString('utf8')), 'utf8');
        else recusa = `tipo de conteúdo "${tipo || 'desconhecido'}" que não sei filtrar`;
      } catch (e) { recusa = e.message; }
    }
    if (recusa) {
      log('erro', `Anonimizar: não consegui filtrar a resposta da caixa (${recusa}). Respondi 503.`);
      codigo = 503;
      corpo = Buffer.from(JSON.stringify({ ok: false, erro: 'Não consegui trocar os dados pessoais da resposta, então ela não foi entregue. Tente de novo; se repetir, peça ao dono para conferir a tela Anonimizar.' }), 'utf8');
      cabecalhos = {};
      cabecalhos['Content-Type'] = 'application/json; charset=utf-8';
    }
    for (const k of Object.keys(cabecalhos)) if (k.toLowerCase() === 'content-length') delete cabecalhos[k];
    cabecalhos['Content-Length'] = corpo.length;
    writeHead(codigo, cabecalhos);
    return end(corpo);
  };
}

function criarServidor(opcoes) {
  opcoes = opcoes || {};
  const log = opcoes.log || H.logPadrao;
  const config = carregaConfig(opcoes, log);

  try {
    fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(config.dataDir, 0o700);
  } catch (e) {
    log('erro', `Não consegui preparar a pasta de dados ${config.dataDir} (${e.code || e.message}). Crie-a com permissão 700 ou aponte DGCLAW_WEB_DATA para um lugar gravável; as sessões não serão salvas.`);
  }

  const registro = criarRegistro({ caminho: config.agentesPath, log });
  const runner = criarRunner({ log, timeoutMs: opcoes.timeoutRunnerMs });
  const auth = criarAuth({ config, log, agora: opcoes.agora });
  const painelToken = criarPainelToken({ dataDir: config.dataDir, agora: opcoes.agora });
  const bilhetes = criarBilhetes({ agora: opcoes.agora });
  auth.ligarIdPainel((chaveDoMapa) => painelToken.idDaSessao(chaveDoMapa));
  const colaboradores = criarColaboradores({ config, log, agora: opcoes.agora, gerarHash: (senha) => auth.gerarHash(senha) });
  auth.ligarColaboradores(colaboradores);
  // Cadeado com Face ID (opcional, por aparelho): destrava sessão já autenticada, nunca cria sessão. Ver lib/cadeado.js.
  const cadeado = criarCadeado({ config, log, agora: opcoes.agora, encerrarSessao: (hash) => { const r = auth.encerraPorHash(hash); proxy.fecharDaSessao(hash); return r.gravou; }, gravaSessoes: () => auth.gravaSessoes(), sessoesDoCadeado: (tit, hs) => auth.sessoesDoCadeado(tit, hs), existeSessao: (hash) => auth.existeHash(hash), marcarSessao: (h, ap, manter) => auth.marcaCadeado(h, ap, manter), sessaoViva: (req) => !!auth.sessaoDoPedido(req), desmarcarSessao: (h) => auth.desmarcaCadeado(h), lerMarca: (h) => auth.leCadeado(h), estadoMax: opcoes.cadeadoEstadoMax });
  auth.aoCriarSessao((ev) => cadeado.aoCriarSessao(ev));
  auth.antesDeCriarSessao((ev) => cadeado.marcaParaSessaoNova(ev));
  cadeado.limpaOrfaos((id) => { const c = colaboradores.obter(id); return !(c && c.revogado_em); }).catch((e) => log('erro', `Cadeado: não limpei as passkeys de colaboradores revogados (${e.message}).`));
  auth.ligarInstancias((slug) => instanciaDe(registro.obter(slug)));
  log('info', config.smtp.host ? `E-mail dos convites de colaborador: ligado (${config.smtp.host}:${config.smtp.porta}).` : 'E-mail dos convites de colaborador: desligado (opcional; o convite sai pelo texto da tela). Para ligar, defina DGCLAW_SMTP_HOST e as outras DGCLAW_SMTP_* no web.env.');
  // Conexões abertas (stream da conversa) de cada colaborador: ao revogar ou trocar a senha, fecham junto com a sessão.
  const streamsDoColaborador = new Map();
  const fechaStreamsDe = (id) => { for (const r of streamsDoColaborador.get(id) || []) r.destroy(); streamsDoColaborador.delete(id); proxy.fecharDoColaborador(id); };
  const primeiroAcesso = criarPrimeiroAcesso({ config, auth, log, agora: opcoes.agora, revalidarProxy: () => proxy.revalidar(), travaEsperaMs: opcoes.travaEsperaMs });
  const avatares = criarAvatar({ dataDir: config.dataDir, log });
  const marca = criarMarca({ dir: config.marcaDir, padraoJson: path.join(__dirname, 'marca-padrao.json'), padraoDir: path.join(__dirname, 'public', 'ds', 'marca-padrao'), log });
  const midia = criarMidia({ dataDir: config.dataDir, log, registro, publicDir: config.publicDir });
  const leitor = criarLeitor({ log, tz: config.tz, canalTelegram: config.canalTelegram, midia });
  const leitorRollout = criarLeitorRollout({ log, tz: config.tz, midia });
  const alertas = agente => criarAlertas(path.join(config.dataDir, 'alertas', agente.slug + '.json'), agente.chat_id);
  const comandos = criarComandos({ runner, log, agora: opcoes.agora });
  const conversa = criarConversa({ comandos, alertas, config, runner, leitor, leitorRollout, midia, log, agora: opcoes.agora, gravaToken: opcoes.gravaToken });
  const compartilhados = criarCompartilhados(conversa);
  const onboarding = criarOnboarding({ config, registro, conversa, midia, log, imagem: opcoes.imagem });
  const login = criarLogin({ runner, conversa, log, agora: opcoes.agora, oiPrazoMs: opcoes.loginOiPrazoMs, oiPassoMs: opcoes.loginOiPassoMs, provedores: opcoes.provedores });
  const cofreAgente = criarCofreAgente({ config, log, reiniciar: opcoes.reiniciarCofre });
  const voz = opcoes.voz || criarVoz({ env: config.env, log });
  const contaColab = criarContaColaborador({ dataDir: config.dataDir, login, log, agora: opcoes.agora, escreveArquivo: opcoes.escreveContaAgentes });
  const colabRotas = criarColaboradoresRotas({ colaboradores, auth, registro, email: opcoes.email || criarEmail({ config, log }), config, log, agora: opcoes.agora, aoDerrubar: fechaStreamsDe, conta: contaColab, aoRevogar: (id) => cadeado.removerDoTitular(`colaborador:${id}`).catch((e) => log('erro', `Cadeado: não apaguei as passkeys do colaborador ${id} ao revogar (${e.message}). Rode a revogação de novo ou apague-as em passkeys.json.`)) });
  const sigilo = opcoes.sigilo || criarSigilo({ env: config.env, registro, dataDir: config.dataDir, log, timeoutMs: opcoes.timeoutSigiloMs });
  const anonimizar = opcoes.anonimizar || criarAnonimizar({
    env: config.env, dataDir: config.dataDir, registro, log, paraContainer,
    motor: opcoes.anonMotor, systemctl: opcoes.anonSystemctl, ociosoMs: opcoes.anonOciosoMs,
  });
  const cofreRotas = criarCofreRotas({ config, runner, cofre: cofreAgente, voz, log, entregar: (...a) => conversa.entregar(...a), esperaAvisoMs: opcoes.esperaAvisoMs });
  const proxy = criarProxy({ config, registro, log, cofreRotas });
  const caixa = criarCaixaAgente({ config, registro, log, porta: () => servidor.address().port, agora: opcoes.agora, filtroRetrato: (slug, o) => { const f = anonimizar.filtroSaida(slug); return f ? f(o) : o; } });
  const push = criarPush({ dataDir: config.dataDir, log, agora: opcoes.agora, enviarHttp: opcoes.enviarPush });
  try { push.garantirChaves(); } catch (e) { log('erro', e.message); }
  // Texto livre que vai ao agente por outros caminhos (lembrete, mesa, aviso) passa pelo mesmo filtro do /send; lança se a config estiver ilegível.
  const filtroAnon = (slug, t) => (typeof t === 'string' && t && anonimizar.aplicaDigitado(slug) ? anonimizar.trocarDigitado(slug, t).texto : t);
  const lembretes = criarLembretes({ config, registro, runner, push, log, agora: opcoes.agora, filtro: filtroAnon });
  caixa.permitir('/api/v1/lembretes');
  // Modo foco: o agente chega pela caixa (dgclaw-api), o retrato vai para a casa dele e o PUT do agente avisa o celular.
  const foco = criarFoco({ dir: path.join(config.dataDir, 'foco'), tz: config.tz, log, registro, gravaRetrato: opcoes.gravaRetrato || caixa.gravaRetrato, push: opcoes.push || push, quemChamou: opcoes.quemChamou || quemChamou });
  caixa.permitir('/api/v1/foco');
  const mesa = criarMesa({ arquivo: path.join(config.dataDir, 'mesa', 'tarefas.json'), registro, runner, log, agora: opcoes.agora, tz: config.tz, avisarDono: (aviso) => push.enviar(aviso), filtro: filtroAnon });
  // O agente fala com a Mesa pelo dgclaw-mesa, que passa pela caixa: a rota precisa estar liberada.
  caixa.permitir('/api/v1/tarefas');
  // Fila de pedidos: o agente cria e move os próprios itens pelo dgclaw-mesa pedido; o dono acompanha na aba Pedidos da Mesa.
  const pedidos = criarPedidos({ arquivo: path.join(config.dataDir, 'pedidos', 'pedidos.json'), raiz: config.dataDir, registro, conversa, log, agora: opcoes.agora, tz: config.tz });
  caixa.permitir('/api/v1/pedidos');
  const naoLidas = criarNaoLidas({ arquivo: path.join(config.dataDir, 'nao-lidas.json'), conversa, registro, log, relogio: opcoes.agora, lerThread: conversa.threadCompartilhada });
  const uso = criarUso({ registro, runner, log, timeoutMs: opcoes.timeoutUsoMs });
  // O agente consulta o uso da PRÓPRIA assinatura pela caixa (dgclaw-api GET /api/v1/uso); a rota
  // filtra pelo slug da caixa, então ele nunca vê os outros. O Admin, no host, usa a API normal.
  caixa.permitir('/api/v1/uso');
  const avisos = criarAvisos({ config, registro, runner, caixa, log, agora: opcoes.agora, filtro: filtroAnon });
  caixa.permitir('/api/v1/avisos');
  // Só o caminho exato da documentação do cofre (os templates mandam o agente ler); o cofre em si não é rota da caixa.
  caixa.permitir('/api/v1/cofre/docs.md');
  // A doc do Anonimizar é pública; as rotas dele NÃO entram aqui (agente não as chama).
  caixa.permitir('/api/v1/anonimizar/docs.md');
  // O manual (docs/manual) é só leitura: o agente consulta pelo dgclaw-api antes de dizer que algo não existe.
  const manual = criarManual({ dir: opcoes.manualDir || path.join(__dirname, '..', 'docs', 'manual'), log });
  caixa.permitir('/api/v1/manual');
  // Aviso de versão nova: só o dono, pelo painel. De propósito NÃO entra em caixa.permitir (agente em container não usa).
  const estados = criarEstados({ conversa, naoLidas, registro, log });
  const prefsAtencao = criarPrefsAtencao({ arquivo: path.join(config.dataDir, 'push', 'preferencias.json'), log });
  const modalLoginPrefs = criarModalLoginPrefs({ arquivo: path.join(config.dataDir, 'modal-login.json'), log });
  const vigiaAtencao = criarVigiaAtencao({ registro, estados, lerThread: conversa.threadCompartilhada, push: opcoes.push || push, prefs: prefsAtencao, relogio: opcoes.agora, log, intervaloMs: opcoes.vigiaIntervaloMs });
  // Avisa o dono quando um agente com avisos retidos (DGCLAW_AVISOS_RETIDOS=1) para de responder. Só lê a saúde; nada vai à conversa do agente.
  const vigiaSaudeRetida = criarVigiaSaudeRetida({ registro, lerArquivo: lerSeguro, push: opcoes.push || push, relogio: opcoes.agora, log, intervaloMs: opcoes.vigiaSaudeIntervaloMs, primeiraRodadaMs: opcoes.vigiaSaudePrimeiraMs, dataDir: config.dataDir, tz: config.tz, comando: config.equipeAvisoCmd, executor: opcoes.vigiaSaudeExecutor });
  // /api/v1/estados NÃO entra na caixa: ela só atende agentes de trabalho, e um agente não tem por que
  // enxergar o estado (nem o nome) dos vizinhos. O Admin, no host, lê os documentos e a tela.
  const atualizacao = criarAtualizacao({ dataDir: config.dataDir, log });
  // Integrações com defeito: só o dono, pelo painel (fora de caixa.permitir de propósito: agente não chama estas rotas).
  const integracoesVigia = criarIntegracoesVigia({ dataDir: config.dataDir, registro, runner, log, agora: opcoes.agora, leitura: opcoes.leituraIntegracoes, catalogoArquivo: opcoes.catalogoIntegracoes, intervaloMs: opcoes.integracoesIntervaloMs, filtro: filtroAnon });
  // Aviso de segurança: só o dono, pelo painel (mesma regra da faixa de versão), por isso também fora de caixa.permitir.
  const seguranca = criarSeguranca({ dataDir: config.dataDir, log, agora: opcoes.agora });
  // Ronda de fábrica e botão de emergência: também só do dono (fora de caixa.permitir). O Web só grava pedidos; o root executa.
  const rondaPainel = criarRondaPainel({ dataDir: config.dataDir, log, agora: opcoes.agora });
  // Logs do Admin: o histórico de tudo o que cada agente fez, só para o dono e só pela tela. De propósito NÃO entra em caixa.permitir:
  // texto de log não é de confiança e não pode chegar ao contexto de um agente (nem do Admin).
  const logsRotas = criarLogsRotas({ registro, log, agora: opcoes.agora, orcamento: opcoes.logsOrcamento, leitor: opcoes.logsLeitor });

  // Chave de suporte: lê só o diagnóstico (ver docs/interno/PLANO-DIAGNOSTICO-REMOTO.md).
  const chavesApi = criarChavesApi({ config, log, agora: opcoes.agora });
  const diagnostico = opcoes.diagnostico || montaDiagnostico({ config, registro, runner, log, agora: opcoes.agora });
  const vigiaYoutube = diagnostico.vigiarYoutube ? diagnostico.vigiarYoutube({ intervaloMs: opcoes.youtubeIntervaloMs, primeiraMs: opcoes.youtubePrimeiraMs }) : null;

  let versaoJsCache = { ts: 0, valor: '0' };
  /** Versão da tela: mtime de conversa.js. A tela compara com a que carregou e se recarrega sozinha. */
  function versaoJs() {
    if (Date.now() - versaoJsCache.ts < 5000) return versaoJsCache.valor;
    let valor = '0';
    try { valor = Math.round(fs.statSync(path.join(config.publicDir, 'conversa.js')).mtimeMs).toString(36); } catch (_) { /* tela ausente: versão 0 */ }
    versaoJsCache = { ts: Date.now(), valor };
    return valor;
  }

  // ── arquivos estáticos e páginas ─────────────────────────────────────────
  // Conversa do colaborador: o mesmo conversa.html sem a fileira de troca de agente. Devolve false se o arquivo não pôde ser lido.
  function servirConversaColab(res, m) {
    let html;
    try { html = fs.readFileSync(path.join(config.publicDir, 'conversa.html'), 'utf8'); } catch (_) { return false; }
    html = html.replace(/[ \t]*<nav id="trocaBaixo"[^>]*><\/nav>\n?/, '');
    // Mesma troca dos {{MARCA_*}} (com escape) que o servirArquivo faz para o dono.
    try { html = marca.html(html); } catch (e) {
      log('erro', `Falha aplicando a marca na conversa do colaborador (${e.code || e.message}).`); return false;
    }
    const corpoHtml = Buffer.from(html, 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': corpoHtml.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(m === 'HEAD' ? undefined : corpoHtml);
    return true;
  }

  function servirArquivo(req, res, caminho, cache) {
    let st;
    try { st = fs.statSync(caminho); } catch (_) { return false; }
    if (!st.isFile()) return false;
    const etag = `"${st.size.toString(16)}-${Math.round(st.mtimeMs).toString(16)}"`;
    const tipo = TIPOS_ESTATICOS[path.extname(caminho).toLowerCase()] || 'application/octet-stream';
    const cab = { 'Content-Type': tipo, ETag: etag, 'Cache-Control': cache || 'no-cache', 'X-Content-Type-Options': 'nosniff' };
    if (path.basename(caminho) === 'sw.js') cab['Service-Worker-Allowed'] = '/';
    if (tipo.startsWith('text/html')) {
      // Páginas: troca os {{MARCA_*}} (nome, slogan, tema) com escape. Sempre sem cache: a marca pode mudar a qualquer hora.
      let corpoHtml;
      try { corpoHtml = Buffer.from(marca.html(fs.readFileSync(caminho, 'utf8')), 'utf8'); } catch (e) {
        log('erro', `Falha lendo a página ${caminho} (${e.code || e.message}).`); res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Erro ao abrir a página.'); return true;
      }
      res.writeHead(200, { 'Content-Type': tipo, 'Cache-Control': cache || 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Content-Length': corpoHtml.length });
      res.end(req.method === 'HEAD' ? undefined : corpoHtml);
      return true;
    }
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, cab); res.end(); return true; }
    cab['Accept-Ranges'] = 'bytes';
    // Range de um intervalo só (o iPhone só toca vídeo se o servidor responder 206). Vários intervalos: serve inteiro.
    let ini = 0; let fim = st.size - 1; let status = 200;
    const pedido = String(req.headers.range || '');
    if (/^bytes=/i.test(pedido) && !pedido.includes(',')) {
      const mr = /^bytes=(\d*)-(\d*)$/i.exec(pedido.trim());
      let a = NaN; let b = NaN;
      if (mr && (mr[1] !== '' || mr[2] !== '')) {
        if (mr[1] === '') { const n = Number(mr[2]); a = n > 0 ? Math.max(0, st.size - n) : NaN; b = st.size - 1; }
        else { a = Number(mr[1]); b = mr[2] === '' ? st.size - 1 : Math.min(Number(mr[2]), st.size - 1); }
      }
      if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a > b || a >= st.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${st.size}`, 'Cache-Control': 'no-store' });
        res.end();
        return true;
      }
      ini = a; fim = b; status = 206;
      cab['Content-Range'] = `bytes ${ini}-${fim}/${st.size}`;
    }
    cab['Content-Length'] = fim - ini + 1;
    res.writeHead(status, cab);
    if (req.method === 'HEAD') { res.end(); return true; }
    const s = fs.createReadStream(caminho, status === 206 ? { start: ini, end: fim } : undefined);
    s.on('error', (e) => { log('erro', `Falha lendo o arquivo estático ${caminho} (${e.code || e.message}).`); res.destroy(); });
    s.pipe(res);
    return true;
  }

  // O painel isolado tem origem opaca ("null"): para ler a fonte, o manifesto da marca e o sprite de ícones ele precisa de CORS.
  // Só estes públicos (sem dado de sessão) o recebem, com "*" e nunca com Allow-Credentials; /api e /p nunca.
  const CORS_PUBLICO = '*';
  const ESTATICO_COM_CORS = /^\/ds\/(?:fontes\/[A-Za-z0-9._-]+|icones\.svg)$/;

  /** /marca.css, /manifest.webmanifest e /marca/<logo|favicon|icone-app|fonte/base|fonte/mono>. */
  function servirMarca(req, res, p) {
    const texto = (tipo, corpo, cors) => {
      const buf = Buffer.from(corpo, 'utf8');
      const cab = { 'Content-Type': tipo, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Content-Length': buf.length };
      if (cors) cab['Access-Control-Allow-Origin'] = CORS_PUBLICO;
      res.writeHead(200, cab);
      res.end(req.method === 'HEAD' ? undefined : buf);
      return true;
    };
    if (p === '/marca.css') return texto('text/css; charset=utf-8', marca.css());
    if (p === '/manifest.webmanifest') return texto('application/manifest+json; charset=utf-8', marca.manifest(), true);
    const mm = /^\/marca\/(logo|favicon|icone-app|fonte\/(base|mono))$/.exec(p);
    if (!mm) return false;
    const a = mm[1].startsWith('fonte/') ? marca.arquivo('fonte', mm[2]) : marca.arquivo(mm[1]);
    if (!a) return false;
    // O arquivo já foi conferido (sem atalho, extensão e tamanho); aqui só evita servir um atalho trocado depois.
    try { if (fs.lstatSync(a.caminho).isSymbolicLink()) return false; } catch (_) { return false; }
    let st;
    try { st = fs.statSync(a.caminho); } catch (_) { return false; }
    if (!st.isFile()) return false;
    const cab = { 'Content-Type': a.tipo, 'Content-Length': st.size, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', ETag: `"${st.size.toString(16)}-${Math.round(st.mtimeMs).toString(16)}"` };
    if (mm[2]) cab['Access-Control-Allow-Origin'] = CORS_PUBLICO; // fonte da marca: o painel isolado (origem opaca) também a usa
    if (a.tipo === 'image/svg+xml') cab['Content-Security-Policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
    if (req.headers['if-none-match'] === cab.ETag) { res.writeHead(304, cab); res.end(); return true; }
    res.writeHead(200, cab);
    if (req.method === 'HEAD') { res.end(); return true; }
    const rs = fs.createReadStream(a.caminho);
    rs.on('error', (e) => { log('erro', `Falha lendo o arquivo da marca ${mm[1]} (${e.code || e.message}).`); res.destroy(); });
    rs.pipe(res);
    return true;
  }

  function arquivoPublico(urlPath) {
    let rel;
    try { rel = decodeURIComponent(urlPath); } catch (_) { return null; }
    if (rel.includes('\0')) return null;
    const raiz = path.resolve(config.publicDir);
    const alvo = path.resolve(raiz, '.' + rel);
    if (alvo !== raiz && !alvo.startsWith(raiz + path.sep)) return null;
    let real; let raizReal;
    try { real = fs.realpathSync(alvo); raizReal = fs.realpathSync(raiz); } catch (_) { return null; }
    if (!real.startsWith(raizReal + path.sep)) return null;
    return real;
  }

  const ehMutacao = (req) => METODOS_QUE_ESCREVEM.has(req.method);

  function origemOk(req) {
    const o = req.headers.origin;
    if (!o || o === 'null') return false;
    const norm = String(o).replace(/\/+$/, '');
    return norm === H.origemPropria(req, config.proxiesConfiaveis) || config.origensExtras.has(norm);
  }

  // Painel isolado (/pv/): a origem do iframe sandbox é opaca, então o navegador manda `Origin: null` ou nada.
  // Qualquer outra origem num pedido que escreve é outro site tentando usar o token.
  const origemPvOk = (req) => !req.headers.origin || req.headers.origin === 'null';

  // O token do painel nunca vai para log: todo caminho impresso passa por aqui.
  const semToken = (t) => String(t).replace(/\/pv\/[^/?#\s]*/g, '/pv/[token]');

  const PUBLICO_SEM_ORIGEM = /^\/api\/v1\/[a-z-]+\/docs\.md$/;
  /**
   * Pedido de navegação a /p/<slug>/...: quem abre o painel no navegador. Nunca é repassado ao painel (a origem do Web
   * não pode rodar o JavaScript dele): o Web responde a moldura, que abre o painel por /pv/ num iframe sandbox.
   */
  const ehNavegacaoDoPainel = (req) => (req.method === 'GET' || req.method === 'HEAD')
    && (/\btext\/html\b/.test(String(req.headers.accept || '')) || String(req.headers['sec-fetch-dest'] || '').toLowerCase() === 'document');
  /**
   * Pedido que não nasceu na própria tela do Web (outro site, ou uma página em sandbox com origem opaca) não usa o cookie
   * do dono em /api/ nem em /p/. `Sec-Fetch-Site: none` (o dono digitou a URL) só vale em /api/. Devolve o motivo ou null.
   */
  function origemCruzada(req, p) {
    const ehApi = p.startsWith('/api/');
    if (!ehApi && !p.startsWith('/p/')) return null;
    if (ehApi && (p === '/api/saude' || p === '/api/login-estado' || PUBLICO_SEM_ORIGEM.test(p))) return null;
    if (!ehApi && ehNavegacaoDoPainel(req)) return null;
    const sfs = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (sfs && sfs !== 'same-origin' && !(ehApi && sfs === 'none')) return `o navegador disse que o pedido veio de outro site (Sec-Fetch-Site: ${sfs.slice(0, 20)})`;
    if (req.headers.origin !== undefined && !origemOk(req)) return `a origem ${String(req.headers.origin).slice(0, 80)} não é a deste site`;
    return null;
  }

  // Só o dono, pela tela. Fora de caixa.permitir de propósito: agente em container não chama estas rotas.
  const rotasAnonimizar = criarRotasAnonimizar({ anon: anonimizar, registro, midia, log, origemOk });

  const querHtml = (req) => /\btext\/html\b/.test(String(req.headers.accept || ''));

  /** Texto de uma página do manual (nome 'README' = índice). Só leitura; erro com motivo em português. */
  function servirManual(req, res, m, nome) {
    let texto;
    try { texto = manual.ler(nome); } catch (e) {
      if (e.status) return H.erroJson(res, e.status, e.message);
      log('erro', `Manual: falha ao ler a página ${String(nome).slice(0, 60)}: ${e.message}`);
      return H.erroJson(res, 500, `Não consegui ler a página do manual (${e.message}). O detalhe está no log do servidor.`);
    }
    res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.end(m === 'HEAD' ? undefined : texto);
  }

  function semSessaoPagina(req, res, url) {
    res.writeHead(302, { Location: `/login?next=${encodeURIComponent(url.pathname + url.search)}`, 'Cache-Control': 'no-store' });
    res.end();
  }

  /* A rota "/" abre o último agente usado (cookie dgclaw_agente, gravado pela casca), se ele ainda existe no registro;
     senão o primeiro que não é o Admin (é com ele que a pessoa trabalha); senão o Admin. */
  function agenteInicial(req) {
    const agentes = registro.estado().agentes;
    let guardado = H.parseCookies(req.headers.cookie).dgclaw_agente;
    try { guardado = guardado && decodeURIComponent(guardado); } catch (_) { guardado = null; /* cookie ilegível: cai no primeiro agente */ }
    const doCookie = guardado && agentes.find((a) => a.slug === guardado);
    if (doCookie) return doCookie.slug;
    const trabalho = agentes.find((a) => a.tipo !== 'admin');
    return (trabalho || agentes[0]).slug;
  }

  function falhaDoRegistro(req, res, api) {
    const est = registro.estado();
    if (est.ok) return false;
    if (api) H.erroJson(res, 503, est.erro); else H.paginaErro(res, 503, 'Lista de agentes indisponível', est.erro);
    return true;
  }

  /** Para onde a pessoa vai depois de entrar. Colaborador: troca de senha pendente, senão o agente dele (ignora `next` fora do escopo). */
  function destinoDaSessao(sessao, next) {
    if (!sessao || sessao.papel !== 'colaborador') return next;
    if (sessao.trocar_senha) return '/trocar-senha';
    const padrao = `/a/${encodeURIComponent(sessao.agente)}`;
    let alvo;
    try { alvo = new URL(next || '/', 'http://local').pathname; } catch (_) { return padrao; }
    return alvo !== '/' && escopo.avaliar(sessao, 'GET', alvo).ok ? next : padrao;
  }

  function negarEscopo(req, res, sessao, v, p) {
    if (v.redirecionar && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(302, { Location: v.redirecionar, 'Cache-Control': 'no-store' });
      return res.end();
    }
    const status = v.status === 302 ? 403 : v.status;
    log('aviso', `Colaborador ${sessao.usuario} (agente ${sessao.agente}) barrado em ${req.method} ${p.slice(0, 120)}: ${v.motivo}`);
    if (p.startsWith('/api/') || !querHtml(req)) return H.erroJson(res, status, v.motivo, v.extra);
    return H.paginaErro(res, status, 'Acesso não liberado', v.motivo);
  }

  // ── login ────────────────────────────────────────────────────────────────
  // Formulário (navegador): erro volta como 302 para /login?erro=<código>&next=...
  // Códigos: credenciais, limite, origem, campos, bloqueado. JSON (Accept/Content-Type): status e {ok,erro}.
  function voltaAoLogin(res, codigo, next, usuario, espera) {
    let destino = `/login?erro=${codigo}`;
    if (espera > 0) destino += `&espera=${Math.ceil(espera)}`; // minutos que faltam (a tela só mostra se for um número)
    if (next && next !== '/') destino += `&next=${encodeURIComponent(next)}`;
    if (usuario && usuario.length < 80) destino += `&usuario=${encodeURIComponent(usuario)}`;
    res.writeHead(302, { Location: destino, 'Cache-Control': 'no-store' });
    res.end();
  }

  async function postLogin(req, res, url) {
    const ip = H.ipDoPedido(req, config.proxiesConfiaveis);
    const corpoJson = /application\/json/i.test(String(req.headers['content-type'] || ''));
    const json = corpoJson || (/application\/json/i.test(String(req.headers.accept || '')) && !querHtml(req));
    let campos = {};
    try {
      const buf = await H.lerCorpo(req, 16 * 1024);
      const texto = buf.toString('utf8');
      if (corpoJson) campos = JSON.parse(texto || '{}');
      else campos = Object.fromEntries(new URLSearchParams(texto));
    } catch (e) {
      return json ? H.erroJson(res, e.status || 400, 'Não entendi o corpo do login. Mande usuario e senha.') : voltaAoLogin(res, 'campos', '/');
    }
    const next = proximoSeguro(campos.next);
    const usuarioDigitado = String(campos.usuario == null ? '' : campos.usuario);
    if (!usuarioDigitado || !campos.senha) {
      return json ? H.erroJson(res, 400, 'Preencha o usuário e a senha.') : voltaAoLogin(res, 'campos', next, usuarioDigitado);
    }
    const r = await auth.verificaSenha(usuarioDigitado, String(campos.senha), ip);
    if (r.ok) {
      let s;
      try { s = auth.criaSessao(r.usuario, req, r.colaborador); } catch (e) {
        log('aviso', `Login de ${r.usuario} (ip ${ip}) não emitiu sessão: ${e.message}`);
        return json ? H.erroJson(res, e.status || 500, e.message) : voltaAoLogin(res, 'credenciais', next, usuarioDigitado);
      }
      log('info', `Login de ${r.usuario}${r.colaborador ? ` (colaborador do agente ${r.colaborador.agente})` : ''} (ip ${ip}).`);
      const cab = { 'Set-Cookie': s.cookies, 'Cache-Control': 'no-store' };
      const destino = r.colaborador
        ? destinoDaSessao({ papel: 'colaborador', agente: r.colaborador.agente, trocar_senha: !!(colaboradores.obter(r.colaborador.id) || {}).trocar_senha }, next)
        : next;
      if (json) return H.enviaJson(res, 200, { ok: true, destino }, cab);
      res.writeHead(303, Object.assign({ Location: destino }, cab));
      return res.end();
    }
    if (r.limite) {
      log('aviso', `Login bloqueado por excesso de tentativas (ip ${ip}); libera em ${r.retryAfter} s.`);
      if (json) return H.erroJson(res, 429, r.erro, { retryAfter: r.retryAfter }, { 'Retry-After': String(r.retryAfter) });
      res.setHeader('Retry-After', String(r.retryAfter));
      return voltaAoLogin(res, 'limite', next, usuarioDigitado, r.retryAfter / 60);
    }
    if (r.trancado) {
      log('aviso', `Tentativa de login com o acesso trancado (ip ${ip}).`);
      return json ? H.erroJson(res, 403, r.erro, { trancado: true }) : voltaAoLogin(res, 'bloqueado', next);
    }
    if (r.vencida) {
      log('aviso', `Login recusado (ip ${ip}): a senha temporária de um colaborador venceu.`);
      return json ? H.erroJson(res, 401, r.erro) : voltaAoLogin(res, 'vencida', next, usuarioDigitado);
    }
    log('aviso', `Login recusado (ip ${ip}): ${r.campo ? `${r.campo} não confere` : 'usuário ou senha incorretos'}.`);
    if (json) return H.erroJson(res, 401, r.erro);
    return voltaAoLogin(res, 'credenciais', next, usuarioDigitado);
  }

  // ── primeiro acesso (link de uso único, sem sessão) ──────────────────────
  async function postPrimeiroAcesso(req, res) {
    const ip = H.ipDoPedido(req, config.proxiesConfiaveis);
    let campos;
    try {
      const buf = await H.lerCorpo(req, 16 * 1024);
      campos = JSON.parse(buf.toString('utf8') || '{}');
    } catch (e) {
      return H.erroJson(res, e.status || 400, 'Não entendi o pedido. Recarregue a página e tente de novo.');
    }
    const r = await primeiroAcesso.consumir(campos && typeof campos === 'object' ? campos : {}, ip, req);
    const cab = { 'Cache-Control': 'no-store' };
    if (r.cookie) cab['Set-Cookie'] = r.cookie;
    if (r.status === 429 && r.corpo.retryAfter) cab['Retry-After'] = String(r.corpo.retryAfter);
    if (r.status >= 400) return H.erroJson(res, r.status, r.corpo.erro, r.corpo.retryAfter ? { retryAfter: r.corpo.retryAfter } : undefined, cab);
    return H.enviaJson(res, r.status, r.corpo, cab);
  }

  // ── troca da senha do dono (sessão do dono; exige a senha atual) ─────────
  async function postTrocarSenhaDono(req, res, sessao) {
    const ip = H.ipDoPedido(req, config.proxiesConfiaveis);
    let campos;
    try { campos = await H.lerJson(req, 8 * 1024); } catch (e) { return H.erroJson(res, e.status || 400, e.message); }
    const r = await primeiroAcesso.trocarSenhaDono(campos && typeof campos === 'object' ? campos : {}, ip, req, sessao);
    const cab = { 'Cache-Control': 'no-store' };
    if (r.cookies) cab['Set-Cookie'] = r.cookies;
    if (r.status === 429 && r.corpo.retryAfter) cab['Retry-After'] = String(r.corpo.retryAfter);
    if (r.status >= 400) return H.erroJson(res, r.status, r.corpo.erro, r.corpo.retryAfter ? { retryAfter: r.corpo.retryAfter } : undefined, cab);
    return H.enviaJson(res, r.status, r.corpo, cab);
  }

  // ── API ──────────────────────────────────────────────────────────────────
  function avatarDe(a) {
    const foto = onboarding.foto(a.slug);
    if (foto) return { avatar: a.nome.slice(0, 1), avatar_img: foto };
    const av = a.avatar || '';
    if (avatares.ehUrlDeFoto(av)) return { avatar: (a.nome[0] || '?').toUpperCase(), avatar_img: avatares.urlPublica(a.slug, av) };
    return { avatar: av || (a.nome[0] || '?').toUpperCase(), avatar_img: null };
  }

  async function agentePublico(a) {
    const rotulo = await conversa.rotuloProvedor(a);
    return Object.assign({
      id: a.slug, nome: a.nome, subtitulo: a.subtitulo || rotulo, cor: a.cor, tipo: a.tipo,
      provedor: a.provedor, modelo: a.modelo, rotulo_provedor: rotulo,
      tem_painel: !!a.porta_painel, painel_url: a.porta_painel ? `/p/${a.slug}/` : null,
      voz: voz.vozDoAgente(a), tem_voz: voz.vozDoAgente(a), microfone: voz.microfone,
    }, avatarDe(a));
  }

  function agenteOuErro(res, id) {
    const a = registro.obter(id);
    if (!a) { H.erroJson(res, 404, `Não existe agente com o id "${id}". Veja GET /api/v1/agents.`); return null; }
    return a;
  }

  function numeroOuErro(res, nome, bruto, pad, min, max) {
    if (bruto == null || bruto === '') return pad;
    const n = Number(bruto);
    if (!Number.isFinite(n) || (min != null && n < min) || (max != null && n > max)) {
      H.erroJson(res, 400, `O parâmetro "${nome}" precisa ser um número${min != null ? ` entre ${min} e ${max}` : ''}. Recebi: ${String(bruto).slice(0, 40)}.`);
      return undefined;
    }
    return n;
  }

  /** Gestão das chaves: só sessão de navegador. Nenhuma chave (nem a caixa de um agente) gerencia chaves. */
  async function chavesApiRota(req, res, url, sessao) {
    if (sessao.via === 'caixa') return H.erroJson(res, 403, 'A caixa dos agentes não gerencia chaves de API. Isso é do dono, pela tela Suporte remoto.');
    const m = req.method;
    const falha = (r) => H.erroJson(res, r.status, r.erro, r.como_resolver ? { como_resolver: r.como_resolver } : undefined);
    if (m === 'GET') return H.enviaJson(res, 200, { ok: true, chaves: chavesApi.listar(), escopos: ESCOPOS });
    if (m === 'POST') {
      let corpo;
      try { corpo = await H.lerJson(req, 4 * 1024); } catch (e) { return H.erroJson(res, e.status || 400, e.message); }
      const r = chavesApi.criar({ nome: corpo.nome, escopos: corpo.escopos, quem: sessao.usuario });
      if (!r.ok) return falha(r);
      log('info', `Chave de API ${r.chave.id} ("${r.chave.nome}") criada por ${sessao.usuario}, escopos: ${r.chave.escopos.join(', ')}.`);
      return H.enviaJson(res, 201, { ok: true, token: r.token, chave: r.chave, aviso: 'Guarde este token agora: ele não aparece de novo. O sistema guarda só uma marca dele.' });
    }
    if (m === 'DELETE') {
      const r = chavesApi.revogar(url.searchParams.get('id'), sessao.usuario);
      if (!r.ok) return falha(r);
      log('info', `Chave de API ${r.chave.id} ("${r.chave.nome}") revogada por ${sessao.usuario}.`);
      return H.enviaJson(res, 200, { ok: true, chave: r.chave });
    }
    return H.erroJson(res, 405, 'Use GET para listar, POST para criar ou DELETE ?id=<código> para revogar.');
  }

  async function api(req, res, url, sessao) {
    const p = url.pathname;
    const m = req.method;
    if (p === '/api/v1/cadeado' || p.startsWith('/api/v1/cadeado/')) { await cadeado.rotas(req, res, url, sessao); return undefined; }

    if (p.startsWith('/api/v1/tarefas') && await mesa.rota(req, res, url, sessao)) return undefined;

    if (p.startsWith('/api/v1/pedidos') && await pedidos.rota(req, res, url, sessao)) return undefined;

    if (await foco.tratarRota(req, res, url, sessao)) return undefined;

    if ((p === '/api/v1/anonimizar' || p.startsWith('/api/v1/anonimizar/')) && await rotasAnonimizar.rotas(req, res, url, sessao)) return undefined;

    if ((p === '/api/v1/lembretes' || p.startsWith('/api/v1/lembretes/')) && await lembretes.rotas(req, res, url, sessao)) return undefined;

    if ((p === '/api/v1/atualizacao' || p.startsWith('/api/v1/atualizacao/')) && await atualizacao.rotas(req, res, url, sessao)) return undefined;

    if ((p === '/api/v1/integracoes' || p.startsWith('/api/v1/integracoes/')) && await integracoesVigia.rotas(req, res, url, sessao)) return undefined;

    if (p.startsWith('/api/v1/seguranca/') && await rondaPainel.rotas(req, res, url, sessao)) return undefined;

    if ((p === '/api/v1/seguranca' || p.startsWith('/api/v1/seguranca/')) && await seguranca.rotas(req, res, url, sessao)) return undefined;

    if ((p === '/api/v1/logs' || p.startsWith('/api/v1/logs/')) && await logsRotas.rotas(req, res, url, sessao)) return undefined;

    if (p === '/api/v1/onboarding') {
      if (falhaDoRegistro(req, res, true)) return;
      try {
        if (m === 'GET') return H.enviaJson(res, 200, { ok: true, ...await onboarding.estado() });
        if (m === 'POST') {
          const corpo = await H.lerJson(req, 8 * 1024);
          return H.enviaJson(res, 200, { ok: true, ...await onboarding.solicitar(corpo, sessao.usuario) });
        }
        return H.erroJson(res, 405, 'Use GET para acompanhar ou POST para criar pelo Admin.');
      } catch (e) { return H.erroJson(res, e.status || 500, e.status ? e.message : 'Não consegui guardar o pedido. Peça ao Admin para conferir o espaço e as permissões do servidor.'); }
    }

    if (p === '/api/v1/onboarding/animacao-vista') {
      if (falhaDoRegistro(req, res, true)) return;
      if (m !== 'POST') return H.erroJson(res, 405, 'Use POST com o id do pedido para marcar a animação como vista.');
      try {
        const corpo = await H.lerJson(req, 1024);
        return H.enviaJson(res, 200, { ok: true, ...onboarding.animacaoVista(corpo && corpo.id) });
      } catch (e) { return H.erroJson(res, e.status || 500, e.status ? e.message : 'Não consegui guardar que a animação já tocou. Peça ao Admin para conferir o espaço e as permissões do servidor.'); }
    }

    if (p === '/api/v1/onboarding/cartao-dispensado') {
      if (falhaDoRegistro(req, res, true)) return;
      if (m !== 'POST') return H.erroJson(res, 405, 'Use POST com o id do pedido para dispensar o cartão.');
      try {
        const corpo = await H.lerJson(req, 1024);
        return H.enviaJson(res, 200, { ok: true, ...onboarding.dispensarCartao(corpo && corpo.id) });
      } catch (e) { return H.erroJson(res, e.status || 500, e.status ? e.message : 'Não consegui guardar que o cartão foi dispensado. Peça ao Admin para conferir o espaço e as permissões do servidor.'); }
    }

    if (ehRotaDiagnostico(p)) {
      if (sessao.via === 'caixa') return H.erroJson(res, 403, 'O diagnóstico não é lido pela caixa dos agentes: ele é do dono da máquina e de quem tem a chave de suporte.');
      if (m !== 'GET' && m !== 'HEAD') return H.erroJson(res, 405, 'O diagnóstico só se lê: use GET /api/v1/diagnostico.', { como_resolver: 'Troque o método para GET.' });
      return diagnostico.responder(req, res, url, { tipo: 'sessao', usuario: sessao.usuario });
    }

    if (p === '/api/v1/chaves-api') return chavesApiRota(req, res, url, sessao);

    if (p === '/api/v1/colaboradores' || p.startsWith('/api/v1/colaboradores/')) {
      if (await colabRotas.tratar(req, res, url, sessao)) return undefined;
    }

    if (p === '/api/v1/eu' && m === 'GET') return colabRotas.eu(res, sessao);
    if (p === '/api/v1/eu/senha') {
      if (m !== 'POST') return H.erroJson(res, 405, 'Use POST com {"nova": "...", "confirmacao": "...", "atual": "..."}.');
      return colabRotas.trocarSenha(req, res, sessao);
    }

    if (p === '/api/v1/dono/senha') {
      if (m !== 'POST') return H.erroJson(res, 405, 'Use POST com {"atual": "...", "nova": "...", "confirmacao": "..."}.');
      if (sessao.via || sessao.papel === 'colaborador') return H.erroJson(res, 403, 'A senha do dono só é trocada pelo próprio dono, logado no painel.');
      return postTrocarSenhaDono(req, res, sessao);
    }

    if (p === '/api/v1/agents' && m === 'GET') {
      if (falhaDoRegistro(req, res, true)) return undefined;
      // Colaborador enxerga só o agente dele (o escopo já deixou passar a rota; o filtro é aqui, no handler).
      const visiveis = registro.estado().agentes.filter((a) => sessao.papel !== 'colaborador' || a.slug === sessao.agente);
      const lista = await Promise.all(visiveis.map(async (a) => Object.assign(await agentePublico(a), { ultima_ts: await conversa.ultimaMensagemTs(a) })));
      return H.enviaJson(res, 200, { ok: true, agentes: lista, voz: lista.some((a) => a.voz), microfone: voz.microfone, limite_upload_bytes: config.maxUploadBytes, usuario: sessao.usuario });
    }

    if (p === '/api/v1/nao-lidas') {
      if (falhaDoRegistro(req, res, true)) return undefined;
      if (m !== 'GET') return H.erroJson(res, 405, 'Use GET para ver quantas mensagens não lidas cada agente tem.');
      try {
        let contagem = await naoLidas.contar(sessao.usuario);
        if (sessao.papel === 'colaborador') contagem = Object.fromEntries(Object.entries(contagem).filter(([slug]) => slug === sessao.agente));
        return H.enviaJson(res, 200, { ok: true, agentes: contagem });
      } catch (e) {
        return H.erroJson(res, e.status || 500, e.status ? e.message : `Não consegui contar as mensagens não lidas (${e.message}).`);
      }
    }

    if (p === '/api/v1/uso/docs.md' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(__dirname, 'docs', 'USO-DA-ASSINATURA.md'), 'utf8'));
    }

    if (p === '/api/v1/uso') {
      if (falhaDoRegistro(req, res, true)) return undefined;
      if (m !== 'GET') return H.erroJson(res, 405, 'Use GET para ver quanto da assinatura de cada agente já foi usado.');
      // Pedido da caixa: sempre o slug da caixa (a query é ignorada). Senão, `agente=<slug>` mede só aquele agente.
      let soSlug = caixa.ehPedidoDaCaixa(req);
      if (!soSlug) {
        const pedido = new URL(req.url, 'http://x').searchParams.get('agente');
        if (pedido !== null) {
          if (!/^[A-Za-z0-9_-]{1,64}$/.test(pedido)) return H.erroJson(res, 400, 'O parâmetro agente é inválido: use só letras, números, hífen e sublinhado, até 64 caracteres.');
          soSlug = pedido;
        }
      }
      try { return H.enviaJson(res, 200, { ok: true, agentes: await uso.consultar(soSlug) }); } catch (e) {
        return H.erroJson(res, e.status || 500, `Não consegui juntar o uso das assinaturas (${e.message}).`);
      }
    }

    if (p === '/api/v1/estados/docs.md' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(__dirname, 'docs', 'ESTADO-DOS-AGENTES.md'), 'utf8'));
    }
    if (p === '/api/v1/estados') {
      if (falhaDoRegistro(req, res, true)) return undefined;
      if (m !== 'GET') return H.erroJson(res, 405, 'Use GET para ver o estado de cada agente (trabalhando, precisa de você, terminou, ocioso ou sem sinal).');
      if (sessao.via === 'caixa') return H.erroJson(res, 403, 'O estado dos agentes é só do dono, pelo painel. Um agente de trabalho enxerga só a própria casa.');
      try { return H.enviaJson(res, 200, { ok: true, agentes: await estados.todos(sessao.usuario) }); } catch (e) {
        return H.erroJson(res, e.status || 500, e.status ? e.message : `Não consegui montar o estado dos agentes (${e.message}).`);
      }
    }
    if (p === '/api/v1/modal-login/preferencia') {
      if (sessao.via === 'caixa') return H.erroJson(res, 403, 'A escolha sobre o aviso de login dos agentes é só do dono, pelo painel.');
      if (m === 'GET') {
        try { return H.enviaJson(res, 200, { ok: true, ...modalLoginPrefs.de(sessao.usuario) }); } catch (e) { return H.erroJson(res, e.status || 500, e.message); }
      }
      if (m !== 'POST') return H.erroJson(res, 405, 'Use GET para ler e POST com {"vistos": ["id"], "nao_mostrar_mais": true} para guardar.');
      let corpo;
      try { corpo = await H.lerJson(req, 4096); } catch (e) { return H.erroJson(res, e.status || 400, e.message); }
      try { return H.enviaJson(res, 200, { ok: true, ...modalLoginPrefs.grava(sessao.usuario, corpo) }); } catch (e) {
        return H.erroJson(res, e.status || 500, e.status ? e.message : `Não consegui guardar a escolha (${e.message}).`);
      }
    }

    if (p === '/api/v1/push/preferencias') {
      if (sessao.via === 'caixa') return H.erroJson(res, 403, 'As preferências de aviso do aparelho são só do dono, pelo painel.');
      if (m === 'GET') {
        try { return H.enviaJson(res, 200, { ok: true, preferencias: prefsAtencao.de(sessao.usuario) }); } catch (e) { return H.erroJson(res, e.status || 500, e.message); }
      }
      if (m !== 'POST') return H.erroJson(res, 405, 'Use GET para ler e POST com {"precisa_de_voce": true, "terminou": false} para mudar.');
      let corpo;
      try { corpo = await H.lerJson(req, 1024); } catch (e) { return H.erroJson(res, e.status || 400, e.message); }
      try { return H.enviaJson(res, 200, { ok: true, preferencias: prefsAtencao.grava(sessao.usuario, corpo) }); } catch (e) {
        return H.erroJson(res, e.status || 500, e.status ? e.message : `Não consegui guardar a preferência (${e.message}).`);
      }
    }

    if (p === '/api/v1/compartilhados/docs.md' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(__dirname, 'docs', 'MIDIAS-CACHE.md')));
    }

    if (p === '/api/v1/manual' || p.startsWith('/api/v1/manual/')) {
      if (m !== 'GET' && m !== 'HEAD') return H.erroJson(res, 405, `O manual é só para leitura: use GET em ${p.slice(0, 80)}.`, null, { Allow: 'GET, HEAD' });
      if (p === '/api/v1/manual') {
        try { return H.enviaJson(res, 200, Object.assign({ ok: true }, manual.listar())); } catch (e) {
          return H.erroJson(res, e.status || 500, e.status ? e.message : `Não consegui listar o manual (${e.message}).`);
        }
      }
      const mm = /^\/api\/v1\/manual\/([^/]+)\.md$/.exec(p);
      if (!mm) return H.erroJson(res, 404, `O endereço ${p.slice(0, 80)} não existe. Use /api/v1/manual (lista) ou /api/v1/manual/<nome>.md (uma página).`);
      return servirManual(req, res, m, mm[1]);
    }

    if (p === '/api/v1/alertas/docs.md' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(__dirname, 'docs', 'ALERTAS.md'), 'utf8'));
    }
    const pt = /^\/api\/v1\/agents\/([^/]+)\/painel-token$/.exec(p);
    if (pt) {
      if (m !== 'POST') return H.erroJson(res, 405, 'Use POST para pedir o acesso ao painel deste agente.');
      if (falhaDoRegistro(req, res, true)) return undefined;
      const agente = agenteOuErro(res, decodeURIComponent(pt[1]));
      if (!agente) return undefined;
      if (!agente.porta_painel) return H.erroJson(res, 404, `${agente.nome} não tem painel (porta_painel vazia no registro). A conversa fica em /a/${agente.slug}.`);
      const inst = instanciaDoPainel(agente);
      if (!inst) return H.erroJson(res, 409, MOTIVO_SEM_IDENTIDADE(agente));
      try {
        const id = auth.idPainelDe(req);
        if (!id) return H.erroJson(res, 401, 'Sua sessão não vale mais. Faça login em /login.');
        const base = { slug: agente.slug, id, sessaoExpiraMs: sessao.expira, instancia: inst };
        const t = painelToken.emitir(base);
        const a = painelToken.emitirApi(base);
        // `token` vai no endereço do iframe (só GET de página e arquivo); `api` só no cabeçalho X-DGClaw-Painel, 5 minutos.
        return H.enviaJson(res, 200, { ok: true, token: t.token, expira: t.expira, api: a.token, api_expira: a.expira });
      } catch (e) {
        log('erro', `Painel isolado: não consegui emitir o acesso de ${agente.slug} (${e.message})`);
        return H.erroJson(res, 500, 'Não consegui preparar o acesso ao painel. O motivo foi registrado no log do DG Claw Web.');
      }
    }

    // A moldura pede, depois do clique do dono no diálogo dela, o bilhete de confirmação de UMA operação de host do painel.
    const pcf = /^\/api\/v1\/agents\/([^/]+)\/painel-confirmacao$/.exec(p);
    if (pcf) {
      if (m !== 'POST') return H.erroJson(res, 405, 'Use POST para pedir o bilhete de confirmação de uma operação do painel.');
      if (falhaDoRegistro(req, res, true)) return undefined;
      const agente = agenteOuErro(res, decodeURIComponent(pcf[1]));
      if (!agente) return undefined;
      if (!agente.porta_painel) return H.erroJson(res, 404, `${agente.nome} não tem painel (porta_painel vazia no registro).`);
      // O colaborador não confirma operação de host (cofre, provedor, reinício): é decisão do dono, e emitir aqui ocuparia a cota dele.
      if (ehColab(sessao)) return H.erroJson(res, 403, 'Só o dono confirma operações no servidor (cofre, provedor e reinício do agente). Peça a ele.');
      const inst = instanciaDoPainel(agente);
      if (!inst) return H.erroJson(res, 409, MOTIVO_SEM_IDENTIDADE(agente));
      const id = auth.idPainelDe(req);
      if (!id) return H.erroJson(res, 401, 'Sua sessão não vale mais. Faça login em /login.');
      const corpo = await lerEnvio(req, res);
      if (corpo === null) return undefined;
      const metodo = corpo && typeof corpo.metodo === 'string' ? corpo.metodo.toUpperCase() : '';
      const caminho = corpo && typeof corpo.caminho === 'string' ? corpo.caminho : '';
      const operacao = caminho.length <= 200 && !caminho.includes('?') ? OPS_PAINEL.classificar(metodo, caminho) : null;
      if (!operacao) return H.erroJson(res, 400, 'Este método e caminho não são uma operação de host que peça confirmação. Mande { metodo, caminho, efeitos } de uma operação do cofre, do provedor, do reinício do agente ou da aba Saúde.');
      const efeitos = OPS_PAINEL.canonico(operacao, corpo.efeitos);
      if (efeitos === null) return H.erroJson(res, 400, 'Os efeitos da operação (nome da chave, se reinicia, modo, provedor, modelo, se grava chave nova) faltam ou estão em formato inesperado. Nada foi confirmado.');
      // Prova da abertura: o token de URL do painel que está aberto agora. Se o agente foi recriado com o mesmo nome, ou o painel
      // que pediu a confirmação já não é este, o token é de outra instância ou de outra sessão e nada é emitido.
      let prova = { ok: false };
      try { prova = typeof corpo.prova === 'string' ? painelToken.verificar(corpo.prova) : { ok: false }; } catch (e) {
        log('erro', `Painel isolado: não consegui conferir a prova da abertura de ${agente.slug} (${e.message})`);
        return H.erroJson(res, 500, 'Não consegui conferir de qual abertura do painel veio o pedido. O motivo foi registrado no log do DG Claw Web.');
      }
      if (!prova.ok || prova.slug !== agente.slug || prova.id !== id || prova.instancia !== inst) {
        return H.erroJson(res, 409, 'O painel que pediu esta confirmação não é o que está aberto agora (o acesso venceu, a sessão mudou ou o agente foi recriado). Nada foi confirmado. Recarregue a página e peça de novo.', { codigo: 'painel_mudou' });
      }
      try {
        const bilhete = bilhetes.emitir('conf', { slug: agente.slug, instancia: inst, id, metodo, caminho: OPS_PAINEL.normaliza(caminho), efeitos });
        return H.enviaJson(res, 200, { ok: true, bilhete, operacao, expira_s: 60 });
      } catch (e) {
        if (e && e.status === 429) return H.erroJson(res, 429, e.message);
        throw e;
      }
    }

    const ar = /^\/api\/v1\/agents\/([^/]+)\/alertas(?:\/([a-f0-9]{24})\/(visto|mensagem))?$/.exec(p);
    if (ar) {
      if (falhaDoRegistro(req, res, true)) return;
      const agente = agenteOuErro(res, decodeURIComponent(ar[1]));
      if (!agente) return;
      try {
        const loja = alertas(agente);
        if (!ar[2] && m === 'GET') {
          const t = await conversa.thread(agente);
          return H.enviaJson(res, 200, { ok: true, alertas: loja.listar(), avisos: avisosPara(sessao, t.avisos) });
        }
        if (ar[3] === 'visto' && m === 'POST') {
          if (!loja.reconhecer(ar[2])) return H.erroJson(res, 404, 'Esse alerta não existe nesta conversa. Atualize a página.');
          return H.enviaJson(res, 200, { ok: true });
        }
        if (ar[3] === 'mensagem' && m === 'GET') {
          const t = await conversa.thread(agente);
          const mensagem = loja.mensagem(ar[2]);
          if (!mensagem) return H.erroJson(res, 404, 'Esse alerta não existe nesta conversa. Atualize a página.');
          // Carrega a origem e a sequência até o fim, sem lacuna na rolagem.
          const atuais = t.msgs.filter(x => x.ep >= mensagem.ep);
          if (!atuais.some(x => x.id === mensagem.id)) atuais.unshift(mensagem);
          return H.enviaJson(res, 200, { ok: true, mensagem, msgs: atuais, mais_antigas: t.msgs.some(x => x.ep < mensagem.ep), avisos: avisosPara(sessao, t.avisos) });
        }
        return H.erroJson(res, 405, 'Método inválido para este alerta. Use GET para consultar ou POST para reconhecer.');
      } catch (e) {
        log('erro', `Alertas de ${agente.slug}: ${m} ${p} falhou: ${e.message}. Confira a pasta de dados do Web.`);
        return H.erroJson(res, 503, `Não consegui acessar os alertas. Tente novamente: ${e.message}`);
      }
    }

    if (p === '/api/v1/login/docs.md' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(__dirname, 'docs', 'LOGIN-NA-CONVERSA.md'), 'utf8'));
    }
    if (p === '/api/v1/conectar/docs.md' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(__dirname, 'docs', 'CONECTAR-CONTA.md'), 'utf8'));
    }
    const lr = /^\/api\/v1\/agents\/([^/]+)\/login(?:\/(codigo|oi))?$/.exec(p);
    if (lr) {
      if (falhaDoRegistro(req, res, true)) return undefined;
      const agente = agenteOuErro(res, decodeURIComponent(lr[1]));
      if (!agente) return undefined;
      const sub = lr[2];
      const vale = () => sessaoAindaVale(req, sessao);
      let corpo = {};
      if (m === 'POST' && (!sub || sub === 'codigo')) {
        corpo = await lerEnvio(req, res);
        if (!corpo) return undefined;
        // O corpo pode ter demorado: quem foi revogado ou teve o convite reenviado nesse meio tempo não conecta nada.
        if (!vale()) return recusaSessaoVelha(res, sessao);
      }
      let r = null;
      if (!sub && m === 'GET') r = await contaColab.ver(agente, sessao);
      else if (!sub && m === 'POST') r = await contaColab.comecar(agente, sessao, corpo, vale);
      else if (!sub && m === 'DELETE') r = await contaColab.cancelar(agente, sessao);
      else if (sub === 'codigo' && m === 'POST') r = await contaColab.enviarCodigo(agente, sessao, corpo, vale);
      else if (sub === 'oi' && m === 'POST') r = await contaColab.oi(agente, sessao);
      if (!r) return H.erroJson(res, 405, `Método inválido para ${p}. Use GET, POST e DELETE em /login, e POST em /login/codigo e /login/oi.`);
      if (r.sessaoVelha) return recusaSessaoVelha(res, sessao);
      return H.enviaJson(res, r.status, r.corpo);
    }

    if (p === '/api/v1/caixa/docs.md' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(__dirname, '..', 'docs', 'CAIXA-DO-AGENTE.md'), 'utf8'));
    }
    if (p === '/api/v1/cofre/docs.md' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(__dirname, '..', 'docs', 'COFRE-NA-CONVERSA.md'), 'utf8'));
    }
    if (p === '/api/v1/push/docs.md' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(__dirname, 'docs', 'AVISOS-NO-APARELHO.md'), 'utf8'));
    }
    if (p === '/api/v1/avisos' || p.startsWith('/api/v1/avisos/')) {
      if (await avisos.tratar(req, res, url, sessao)) return undefined;
    }
    if (p === '/api/v1/push' || p.startsWith('/api/v1/push/')) {
      if (await push.rotas(req, res, url, sessao)) return undefined;
    }

    if (p === '/api/v1/comandos/docs.md' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(__dirname, 'docs', 'COMANDOS-DE-BARRA.md'), 'utf8'));
    }

    if (p === '/api/v1/trilha/docs.md' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(__dirname, 'docs', 'TRILHA-E-PERMISSAO.md'), 'utf8'));
    }

    if (p === '/api/v1/parar/docs.md' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(__dirname, 'docs', 'PARAR.md'), 'utf8'));
    }

    let mm = /^\/api\/v1\/agents\/([^/]+)(?:\/([a-z-]+))?$/.exec(p);
    if (mm) {
      if (falhaDoRegistro(req, res, true)) return undefined;
      const agente = agenteOuErro(res, decodeURIComponent(mm[1]));
      if (!agente) return undefined;
      const acao = mm[2] || '';
      if (acao === '' && m === 'GET') return H.enviaJson(res, 200, { ok: true, agente: await agentePublico(agente) });
      if (acao === 'avatar' && (m === 'GET' || m === 'HEAD')) {
        const falha = await avatares.servir(req, res, agente);
        return falha ? H.erroJson(res, falha.status, falha.erro) : undefined;
      }
      if (acao === 'compartilhados' && m === 'GET') {
        try {
          if (url.searchParams.has('mensagem')) {
            const t = await conversa.thread(agente), id = url.searchParams.get('mensagem');
            const origem = t.msgs.find(x => x.id === id);
            if (!origem) return H.erroJson(res, 404, 'A mensagem não está nesta sessão. Atualize a lista.');
            return H.enviaJson(res, 200, { ok: true, mensagem: origem, msgs: t.msgs.filter(x => x.ep >= origem.ep) });
          }
          return H.enviaJson(res, 200, await compartilhados(agente, url.searchParams));
        }
        catch (e) { log('aviso', `Acervo de ${agente.slug}: ${e.message}`); return H.erroJson(res, 400, e.message); }
      }
      if (acao === 'messages' && m === 'GET') return mensagens(req, res, url, agente, sessao);
      if (acao === 'stream' && m === 'GET') return stream(req, res, url, agente, sessao);
      if (acao === 'wait' && m === 'GET') return esperar(req, res, url, agente, sessao);
      if (acao === 'send' && m === 'POST') return enviar(req, res, agente, sessao);
      if (acao === 'permissao' && m === 'POST') {
        const corpo = await lerEnvio(req, res);
        if (!corpo) return undefined;
        if (await confirmacaoNegada(res, agente, sessao, corpo.tool_use_id)) return undefined;
        if (!sessaoAindaVale(req, sessao)) return recusaSessaoVelha(res, sessao);
        const r = await conversa.permissao(agente, corpo.decisao, corpo.tool_use_id);
        return H.enviaJson(res, r.status, r.corpo);
      }
      if (acao === 'pergunta' && m === 'POST') {
        const corpo = await lerEnvio(req, res);
        if (!corpo) return undefined;
        if (await confirmacaoNegada(res, agente, sessao, corpo.tool_use_id)) return undefined;
        if (!sessaoAindaVale(req, sessao)) return recusaSessaoVelha(res, sessao);
        // Resposta em texto livre à pergunta do agente também sai do dono para o agente: mesmo filtro do /send.
        try {
          if (Array.isArray(corpo.respostas) && anonimizar.aplicaDigitado(agente.slug)) {
            for (const r of corpo.respostas) if (r && typeof r.texto === 'string') r.texto = anonimizar.trocarDigitado(agente.slug, r.texto).texto;
          }
        } catch (e) {
          log('erro', `Anonimizar: resposta à pergunta de ${agente.slug} recusada (${e.codigo || e.message}).`);
          return H.erroJson(res, e.status || 500, e.message, e.codigo ? { codigo: e.codigo } : undefined);
        }
        const r = await conversa.responderPergunta(agente, corpo);
        return H.enviaJson(res, r.status, r.corpo);
      }
      if (acao === 'reiniciar' && m === 'POST') {
        const r = await conversa.reiniciar(agente);
        return H.enviaJson(res, r.status, r.corpo);
      }
      if (acao === 'parar' && m === 'POST') {
        // O corpo não é usado: o runner recebe um Esc fixo. Só se lê (com limite pequeno) para validar o JSON e drenar.
        try { await H.lerJson(req, 1024); } catch (e) { return H.erroJson(res, e.status || 400, e.message); }
        const quem = sessao.papel === 'colaborador' ? `colaborador:${sessao.colaborador_id} (${sessao.usuario})` : 'dono';
        // Só o dono para o agente: a autoria por turno não enxerga o que veio por Telegram ou canal.
        if (sessao.papel === 'colaborador') {
          log('aviso', `Parar ${agente.slug}: ${quem} barrado, só o dono pode parar.`);
          return H.erroJson(res, 403, 'Só o dono do DG Claw pode parar o agente.', { codigo: 'SO_O_DONO' });
        }
        if (!sessaoAindaVale(req, sessao)) return recusaSessaoVelha(res, sessao);
        const r = await conversa.parar(agente, quem);
        return H.enviaJson(res, r.status, r.corpo);
      }
      if (acao === 'lido' && m === 'POST') {
        let corpo;
        try { corpo = await H.lerJson(req, 1024); } catch (e) { return H.erroJson(res, e.status || 400, e.message); }
        const abriu = !!corpo && corpo.abriu === true;
        const ep = corpo && typeof corpo.ep === 'number' ? corpo.ep : (abriu && (corpo.ep === undefined || corpo.ep === null) ? null : NaN);
        if (ep !== null && (!Number.isFinite(ep) || ep < 0)) {
          return H.erroJson(res, 400, `O campo "ep" precisa ser um número maior ou igual a zero (o ep da última mensagem que apareceu na tela). Recebi: ${JSON.stringify(corpo && corpo.ep === undefined ? null : corpo && corpo.ep).slice(0, 40)}.`);
        }
        try { return H.enviaJson(res, 200, { ok: true, visto_ep: naoLidas.marcar(sessao.usuario, agente.slug, ep, { abriu }) }); } catch (e) {
          return H.erroJson(res, e.status || 500, e.status ? e.message : `Não consegui guardar que a conversa foi lida (${e.message}).`);
        }
      }
      if (acao === 'nao-lido' && (m === 'POST' || m === 'DELETE')) {
        try {
          naoLidas.marcarNaoLida(sessao.usuario, agente.slug, m === 'POST');
          return H.enviaJson(res, 200, { ok: true, marcada_nao_lida: m === 'POST' });
        } catch (e) {
          return H.erroJson(res, e.status || 500, e.status ? e.message : `Não consegui ${m === 'POST' ? 'marcar' : 'desmarcar'} a conversa como não lida (${e.message}).`);
        }
      }
      if (acao === 'vendo' && m === 'POST') {
        vigiaAtencao.vendo(agente.slug);
        return H.enviaJson(res, 200, { ok: true });
      }
      if (acao === 'upload' && m === 'POST') return upload(req, res, agente, sessao);
      if (acao === 'comandos' && m === 'GET') return H.enviaJson(res, 200, Object.assign({ ok: true, agente: agente.slug }, await comandos.catalogo(agente)));
      if (acao === 'comando' && m === 'POST') return comandoPost(req, res, agente, sessao);
      return H.erroJson(res, ['messages', 'stream', 'wait', 'send', 'upload', 'permissao', 'pergunta', 'reiniciar', 'parar', 'lido', 'nao-lido', 'vendo', 'comandos', 'comando', ''].includes(acao) ? 405 : 404, `Não existe ${m} ${p}.`);
    }

    mm = /^\/api\/v1\/media\/([0-9a-f]{16})\/visual$/.exec(p);
    const slugDaMidia = sessao.papel === 'colaborador' ? sessao.agente : null;
    if (mm && (m === 'GET' || m === 'HEAD')) return midia.servirVisual(req, res, mm[1], url.searchParams.get('tema'), slugDaMidia);

    mm = /^\/api\/v1\/media\/([0-9a-f]{16})(?:\/(thumb))?$/.exec(p);
    if (mm && (m === 'GET' || m === 'HEAD')) return midia.servir(req, res, mm[1], mm[2] ? 'thumb' : 'arquivo', url.searchParams.get('baixar') === '1', slugDaMidia);

    if (p === '/api/v1/sigilo/docs.md' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(path.join(__dirname, 'docs', 'SIGILO.md'), 'utf8'));
    }
    if (p === '/api/v1/sigilo/estado' && m === 'GET') return H.enviaJson(res, 200, Object.assign({ ok: true }, sigilo.estado()));
    if (p === '/api/v1/sigilo') {
      if (m !== 'POST') return H.erroJson(res, 405, 'Use POST com {"textos": [...]}. O estado do modo escondido está em GET /api/v1/sigilo/estado.');
      let corpo;
      try { corpo = await H.lerJson(req, 4 * 1024 * 1024); } catch (e) { return H.erroJson(res, e.status || 400, e.message); }
      const v = sigilo.validaEntrada(corpo);
      if (v.erro) return H.erroJson(res, 400, v.erro);
      return H.enviaJson(res, 200, Object.assign({ ok: true }, await sigilo.analisar(v.textos)));
    }

    if (p === '/api/v1/transcribe' && m === 'POST') return transcrever(req, res);
    if (p === '/api/v1/tts' && m === 'POST') return falar(req, res, sessao);
    if (p === '/api/v1/tts/cota' && m === 'GET') {
      const r = await voz.cota();
      if (r.erro) return H.erroJson(res, r.status, r.erro);
      return H.enviaJson(res, 200, Object.assign({ ok: true }, r));
    }
    return H.erroJson(res, 404, `Não existe ${m} ${p}. A lista de rotas está no README do Web.`);
  }

  // O que só o dono deve ver não vai ao colaborador: diagnóstico técnico do runner (avisos da thread, motivo
  // de falha) e o detalhe do pedido de permissão ou pergunta de um turno que não é dele.
  const AVISO_GENERICO = 'Não consegui carregar parte do histórico agora. Se continuar, avise o dono do DG Claw.';
  const ehColab = (sessao) => !!sessao && sessao.papel === 'colaborador';
  const avisosPara = (sessao, avisos) => (ehColab(sessao) ? (avisos && avisos.length ? [AVISO_GENERICO] : []) : avisos);
  async function atividadePara(sessao, agente, ativ) {
    if (!ehColab(sessao)) return ativ;
    const copia = Object.assign({}, ativ);
    delete copia.na_fila;   // o colaborador não vê a fila de mensagens do dono
    vinculaPendencia(agente.slug, sessao, ativ);
    const id = (ativ.permissao && ativ.permissao.id) || (ativ.pergunta && ativ.pergunta.id) || null;
    if (!(await pendenciaEhDele(agente, sessao, id))) { delete copia.permissao; delete copia.pergunta; copia.detalhe = null; }
    // O motivo do runner pode citar link ou código de login: o colaborador só fica sabendo que falta conta, sem link.
    if (copia.motivo) {
      if (copia.alerta === 'sem_login') copia.motivo = 'O agente ainda não tem uma conta de IA conectada. Você pode conectar a sua em Conectar conta, no menu.';
      else if (copia.alerta === 'login_expirado') copia.motivo = 'O login do agente expirou, e só o dono do DG Claw reconecta. Avise o dono.';
      else copia.motivo = 'O agente está sem sinal agora.';
    }
    return copia;
  }

  async function mensagens(req, res, url, agente, sessao) {
    const q = url.searchParams;
    const t = await conversa.thread(agente);
    const todas = t.msgs;
    if (q.get('after') != null) {
      const after = numeroOuErro(res, 'after', q.get('after'), 0);
      if (after === undefined) return undefined;
      const limite = numeroOuErro(res, 'limit', q.get('limit'), 80, 1, 500);
      if (limite === undefined) return undefined;
      const mais = todas.filter((x) => x.ep > after);
      return H.enviaJson(res, 200, { ok: true, msgs: mais.slice(0, limite), avisos: avisosPara(sessao, t.avisos), mais_novas: mais.length > limite, limit: limite, after });
    }
    const limite = numeroOuErro(res, 'limit', q.get('limit'), 60, 1, 500);
    if (limite === undefined) return undefined;
    const before = q.get('before') != null && q.get('before') !== '' ? numeroOuErro(res, 'before', q.get('before'), null) : null;
    if (before === undefined) return undefined;
    const base = before == null ? todas : todas.filter((x) => x.ep < before);
    const msgs = base.slice(Math.max(0, base.length - limite));
    return H.enviaJson(res, 200, { ok: true, msgs, avisos: avisosPara(sessao, t.avisos), mais_antigas: base.length > limite, before, limit: limite });
  }

  async function esperar(req, res, url, agente, sessao) {
    const q = url.searchParams;
    const since = numeroOuErro(res, 'since', q.get('since'), 0);
    if (since === undefined) return undefined;
    if (!(since > 0)) return H.erroJson(res, 400, 'O parâmetro "since" é obrigatório: o epoch (número) a partir do qual procuro mensagem nova. Use o ep_enviado do /send.');
    let timeout = numeroOuErro(res, 'timeout', q.get('timeout'), 25);
    if (timeout === undefined) return undefined;
    timeout = Math.max(1, Math.min(28, timeout));
    const fim = Date.now() + timeout * 1000;
    let fechou = false;
    res.on('close', () => { fechou = true; });
    for (;;) {
      if (!sessaoAindaVale(req, sessao)) return recusaSessaoVelha(res, sessao);
      const t = await conversa.thread(agente);
      if (!sessaoAindaVale(req, sessao)) return recusaSessaoVelha(res, sessao);
      const novas = t.msgs.filter((x) => x.ep > since);
      const doAgente = novas.some((x) => x.origin === 'agente' && !x.sistema); // aviso de sistema (compactação) não é resposta
      if (doAgente || Date.now() >= fim || fechou) {
        if (fechou) return undefined;
        return H.enviaJson(res, 200, { ok: true, msgs: novas, timeout: !doAgente, avisos: avisosPara(sessao, t.avisos) });
      }
      await new Promise((r) => setTimeout(r, 700));
    }
  }

  function stream(req, res, url, agente, sessao) {
    if (sessao && sessao.papel === 'colaborador') {
      const abertos = streamsDoColaborador.get(sessao.colaborador_id) || new Set();
      abertos.add(res);
      streamsDoColaborador.set(sessao.colaborador_id, abertos);
      res.on('close', () => { abertos.delete(res); if (!abertos.size) streamsDoColaborador.delete(sessao.colaborador_id); });
    }
    let since = null;
    const ultimo = req.headers['last-event-id'];
    if (ultimo) { const n = Number(ultimo); if (Number.isFinite(n)) since = n; else log('aviso', `Stream de ${agente.slug}: Last-Event-ID inválido (${String(ultimo).slice(0, 30)}); uso o parâmetro since.`); }
    if (since == null && url.searchParams.get('since') != null && url.searchParams.get('since') !== '') {
      const n = Number(url.searchParams.get('since'));
      if (!Number.isFinite(n)) return H.erroJson(res, 400, `O parâmetro "since" precisa ser o epoch (número) da última mensagem que você já tem. Recebi: ${url.searchParams.get('since').slice(0, 40)}.`);
      since = n;
    }
    if (since == null || since <= 0) since = Date.now() / 1000 - 60;
    abrirStream({
      req, res, agente, since, log, tickMs: opcoes.tickSseMs,
      // Colaborador: a cada tique o stream confere a sessão e fecha quando ela deixou de valer (expirou, saiu, foi revogada).
      // Colaborador confere a cada tique se continua valendo. O dono (sem caixa) fecha quando a sessão é encerrada por fora, como ao remover o Face ID de um aparelho.
      valeAinda: ehColab(sessao) ? () => sessaoAindaVale(req, sessao) : (sessao && !sessao.via ? () => !!auth.sessaoDoPedido(req) : null),
      travadoAgora: sessao && !sessao.via ? () => cadeado.travada(req, sessao) : null,
      fontes: ehColab(sessao)
        // Colaborador: sem a fonte do foco (é a lista do dono) e com os avisos técnicos trocados por um genérico.
        ? { thread: async (a) => { const t = await conversa.thread(a); return Object.assign({}, t, { avisos: avisosPara(sessao, t.avisos) }); }, atividade: async (a) => atividadePara(sessao, a, await conversa.atividade(a)), versaoJs }
        : { thread: conversa.thread, atividade: conversa.atividade, versaoJs, foco: (a) => foco.lista(a.slug) },
    });
    return undefined;
  }

  /**
   * A sessão do colaborador ainda vale AGORA? Repete o que o pedido fez ao entrar (sessão, versão da senha, vínculo
   * com o agente, revogação). O corpo de um pedido pode demorar a chegar: quem foi revogado ou teve o convite
   * reenviado nesse meio tempo não pode concluir o que começou.
   */
  function sessaoAindaVale(req, sessao) {
    // Pedido por /pv/: não há cookie, a sessão volta pelo identificador do token.
    const sessaoAtual = () => (req.dgPv ? auth.sessaoPorIdPainel(req.dgPv.id) : auth.sessaoDoPedido(req));
    if (!ehColab(sessao)) {
      // Caixa do agente e host não têm cookie: não há o que conferir. O dono precisa do pedido (cookie ou token do painel) ainda abrindo a mesma sessão.
      if (!sessao || sessao.via || sessao.papel !== 'dono') return true;
      const d2 = sessaoAtual();
      return !!d2 && d2.papel === 'dono' && d2.usuario === sessao.usuario;
    }
    const s2 = sessaoAtual();
    return !!s2 && s2.papel === 'colaborador' && s2.colaborador_id === sessao.colaborador_id
      && s2.senha_versao === sessao.senha_versao && s2.agente === sessao.agente;
  }
  function recusaSessaoVelha(res, sessao) {
    if (!ehColab(sessao)) {
      log('aviso', `Pedido do dono ${sessao.usuario} recusado: a sessão deixou de valer enquanto o pedido estava em andamento (senha trocada ou sessão encerrada).`);
      return H.erroJson(res, 401, 'Sua sessão foi encerrada (a senha do painel foi trocada). Entre de novo.');
    }
    log('aviso', `Pedido do colaborador ${sessao.usuario} recusado: a sessão deixou de valer enquanto o corpo chegava (acesso revogado ou convite reenviado).`);
    return H.erroJson(res, 401, 'Seu acesso mudou enquanto o envio estava em andamento (foi revogado ou o convite foi reenviado). Nada foi feito. Entre de novo com o convite mais recente.');
  }

  async function lerEnvio(req, res) {
    try { return await H.lerJson(req, 256 * 1024); } catch (e) { H.erroJson(res, e.status || 400, e.message); return null; }
  }

  /** Quem fala na conversa: o dono (sem marca, vira "pessoa" no envelope) ou o colaborador, que o agente precisa distinguir. */
  function atorDa(sessao) {
    if (!sessao || sessao.papel !== 'colaborador') return undefined;
    return { colaborador: true, colaborador_id: sessao.colaborador_id, from: `colaborador: ${sessao.nome ? `${sessao.nome} (${sessao.usuario})` : sessao.usuario}` };
  }

  // Quem iniciou o turno em curso de cada agente, e de quem é cada pendência (permissão ou pergunta) que ele abriu.
  // O colaborador só confirma uma pendência cujo id pertence a um turno que ELE iniciou, sem mensagem de outra
  // pessoa na fila. Um envio que só entrou na fila (o agente estava ocupado ou esperando confirmação) não inicia
  // turno nenhum: se ele trocasse o autor, o colaborador aprovaria a operação que o dono deixou pendente.
  // Sem registro (restart), o turno é do dono.
  const RX_ENVIO_DO_PAINEL = /^\/api\/(?:chat|socorro|sessoes)(?:\/|$)/i;
  const RX_LOGS_NO_PAINEL = /^\/(?:api\/v1\/)?logs(?:\/|$)/i;
  const decodificaSeguro = (t) => { try { return decodeURIComponent(t); } catch (_) { return t; } };
  const turnos = new Map(); // slug -> { autor: { dono:true } | { colaborador_id }, misto: bool }
  const pendencias = new Map(); // slug -> { id, ok } (ok: o colaborador pode responder)
  const autorDe = (sessao) => (sessao && sessao.papel === 'colaborador' ? { colaborador_id: sessao.colaborador_id } : { dono: true });
  const identidadeDe = (sessao) => (sessao && sessao.papel === 'colaborador' ? `colaborador:${sessao.colaborador_id}` : 'dono');
  const mesmoAutor = (a, b) => (a.dono ? !!b.dono : a.colaborador_id === b.colaborador_id);
  /**
   * Só a execução efetiva de um envio chama isto (nunca a devolução do cache de um cliente_id repetido).
   * `r` é a resposta do envio: com `r.corpo.fila` a mensagem só entrou na fila. Turno novo, turno que muda de autor
   * ou que fica misto invalidam as pendências já vinculadas desse agente.
   */
  function marcaAutor(slug, sessao, r) {
    const autor = autorDe(sessao);
    const atual = turnos.get(slug) || { autor: { dono: true }, misto: false };
    if (r && r.corpo && r.corpo.fila) {
      if (!mesmoAutor(atual.autor, autor) && !atual.misto) { atual.misto = true; pendencias.delete(slug); }
      turnos.set(slug, atual);
      return;
    }
    turnos.set(slug, { autor, misto: false });
    pendencias.delete(slug);
  }
  /** Primeira vez que se vê uma pendência com este id: fixa de quem ela é. Chamado só no caminho do colaborador. */
  function vinculaPendencia(slug, sessao, ativ) {
    const id = (ativ && ((ativ.permissao && ativ.permissao.id) || (ativ.pergunta && ativ.pergunta.id))) || null;
    if (!id) { pendencias.delete(slug); return; }
    const p = pendencias.get(slug);
    if (p && p.id === id) return;
    const t = turnos.get(slug) || { autor: { dono: true }, misto: false };
    pendencias.set(slug, { id, colaborador_id: !t.misto && t.autor.colaborador_id ? t.autor.colaborador_id : null });
  }
  /**
   * Duas provas, as duas precisam bater. A memória do Web (turnos e pendências) só enxerga o que passou por aqui;
   * a transcrição é o que o runner de fato executou, inclusive o que veio por Telegram, canal ou rotina. Sem as duas,
   * a pendência é do dono.
   */
  const pendenciaEhDele = async (agente, sessao, id) => {
    const slug = agente.slug;
    const p = pendencias.get(slug);
    const t = turnos.get(slug);
    // Confere de novo o turno de agora: o vínculo sozinho não basta se o turno virou misto ou mudou de autor.
    const memoria = !!(id && p && p.id === id && p.colaborador_id && p.colaborador_id === sessao.colaborador_id
      && t && !t.misto && t.autor.colaborador_id === sessao.colaborador_id);
    if (!memoria) return false;
    return (await conversa.autoriaDaPendencia(agente, id)) === sessao.colaborador_id;
  };
  /**
   * Para o colaborador: a confirmação precisa trazer o id da pendência que está na tela agora, e ela precisa ser de um
   * turno dele. Devolve true depois de ter respondido a recusa. O dono nunca é barrado aqui.
   */
  async function confirmacaoNegada(res, agente, sessao, toolUseId) {
    if (!sessao || sessao.papel !== 'colaborador') return false;
    const recusa = (status, motivo) => { log('aviso', `Confirmação negada ao colaborador ${sessao.usuario} em ${agente.slug}: ${motivo}`); H.erroJson(res, status, motivo); return true; };
    if (typeof toolUseId !== 'string' || !toolUseId) return recusa(400, 'Faltou o "tool_use_id" da confirmação (vem em "permissao.id" ou "pergunta.id" da atividade do agente).');
    const ativ = await conversa.atividade(agente);
    vinculaPendencia(agente.slug, sessao, ativ);
    const idAgora = (ativ.permissao && ativ.permissao.id) || (ativ.pergunta && ativ.pergunta.id) || null;
    if (idAgora !== toolUseId) return recusa(409, 'Essa confirmação já não é a que está pendente. Atualize a conversa.');
    if (!(await pendenciaEhDele(agente, sessao, toolUseId))) {
      return recusa(403, 'Essa confirmação é do dono do DG Claw. Ela é de um pedido que ele fez; aguarde ou fale com ele.');
    }
    return false;
  }

  async function enviar(req, res, agente, sessao) {
    const corpo = await lerEnvio(req, res);
    if (!corpo) return undefined;
    const cid = corpo.cliente_id;
    if (cid != null && cid !== '' && !(typeof cid === 'string' && RX_CLIENTE_ID.test(cid))) {
      return H.erroJson(res, 400, `O "cliente_id" veio como ${JSON.stringify(String(cid).slice(0, 80))}, que não vale: use de 8 a 64 caracteres entre letras, números, "-" e "_". Nada foi enviado.`);
    }
    // Anonimizar: TODO texto que chega ao agente passa pelo filtro, inclusive "//" (vira texto), comando de barra com
    // argumentos e legenda de anexo. Só fica de fora o comando que o Web executa e que não leva texto ao agente.
    // Config ilegível NÃO desliga o filtro em silêncio: a mensagem é recusada com 503.
    try {
      if (typeof corpo.text === 'string' && corpo.text.trim()) {
        const temAnexos = Array.isArray(corpo.anexos) && corpo.anexos.length > 0;
        const d = await comandos.decidir(agente, corpo.text, { temAnexos });
        const chegaAoAgente = !d.erro && (d.tipo === 'texto' || /^\S+\s+\S/.test(corpo.text.trim()));
        if (chegaAoAgente) {
          const comAnexoAnonimizado = temAnexos && corpo.anexos.some((id) => {
            const e = typeof id === 'string' ? midia.obter(id) : null;
            return e && e.slug === agente.slug && /^doc-[0-9a-f]{8}\.anon\./.test(path.basename(e.path));
          });
          if (comAnexoAnonimizado ? anonimizar.estaLigado(agente.slug) : anonimizar.aplicaDigitado(agente.slug)) {
            corpo.text = anonimizar.trocarDigitado(agente.slug, corpo.text).texto;
          }
        }
      }
    } catch (e) {
      log('erro', `Anonimizar: mensagem para ${agente.slug} recusada (${e.codigo || e.message}).`);
      return H.erroJson(res, e.status || 500, e.status ? e.message : `Não enviei a mensagem porque não consegui trocar os dados pessoais dela: ${e.message}`, e.codigo ? { codigo: e.codigo } : undefined);
    }
    // capturado ANTES das esperas do envio: uma entrega marcada durante a espera não é respondida por esta mensagem
    const entreguesAntes = pedidos.entreguesDe(agente.slug);
    const r = await conversa.umaVez(agente, 'send', cid || null, () => conversa.enviar(agente, corpo, atorDa(sessao)), identidadeDe(sessao));
    if (r.status < 300 && !(r.corpo && r.corpo.repetido)) {
      marcaAutor(agente.slug, sessao, r);
      // só o dono fecha os itens entregues respondendo; colaborador não
      if (!(sessao && sessao.papel === 'colaborador')) pedidos.donoRespondeu(agente.slug, opcoes.agora ? +opcoes.agora() : Date.now(), entreguesAntes);
    }
    return H.enviaJson(res, r.status, r.corpo);
  }

  async function comandoPost(req, res, agente, sessao) {
    const corpo = await lerEnvio(req, res);
    if (!corpo) return undefined;
    const cid = corpo.cliente_id;
    if (cid != null && cid !== '' && !(typeof cid === 'string' && RX_CLIENTE_ID.test(cid))) {
      return H.erroJson(res, 400, `O "cliente_id" veio como ${JSON.stringify(String(cid).slice(0, 80))}, que não vale: use de 8 a 64 caracteres entre letras, números, "-" e "_". Nada foi enviado.`);
    }
    // Argumentos de comando também chegam ao agente (skill, /compact foque em...). Monta UMA representação do que vai ao
    // runner, como conversa.comando interpreta ("comando" + "argumentos", senão "text"), filtra esse texto final e o devolve
    // num campo só. Combinação inválida segue para conversa.comando, que recusa com o motivo.
    try {
      const valido = typeof corpo.comando === 'string' && corpo.comando.trim() ? (corpo.argumentos == null || typeof corpo.argumentos === 'string') : (typeof corpo.text === 'string' && corpo.text.trim());
      if (valido) {
        const final = typeof corpo.comando === 'string' && corpo.comando.trim()
          ? corpo.comando.trim() + (typeof corpo.argumentos === 'string' && corpo.argumentos.trim() ? ` ${corpo.argumentos.trim()}` : '')
          : corpo.text.trim();
        if (/^\S+\s+\S/.test(final) && anonimizar.aplicaDigitado(agente.slug)) {
          corpo.text = anonimizar.trocarDigitado(agente.slug, final).texto;
          delete corpo.comando; delete corpo.argumentos;
        }
      }
    } catch (e) {
      log('erro', `Anonimizar: comando para ${agente.slug} recusado (${e.codigo || e.message}).`);
      return H.erroJson(res, e.status || 500, e.message, e.codigo ? { codigo: e.codigo } : undefined);
    }
    const r = await conversa.umaVez(agente, 'comando', cid || null, () => conversa.comando(agente, corpo, atorDa(sessao)), identidadeDe(sessao));
    if (r.status < 300 && !(r.corpo && r.corpo.repetido)) marcaAutor(agente.slug, sessao, r);
    return H.enviaJson(res, r.status, r.corpo);
  }

  const gravaAnexo = opcoes.gravaAnexo || gravaAnexoReal;

  async function upload(req, res, agente, sessao) {
    if (!agente.home_host) return H.erroJson(res, 503, `O agente ${agente.nome} não tem home_host no registro, então não há onde guardar anexos.`);
    let mp;
    try { mp = await lerMultipart(req, config.maxUploadBytes); } catch (e) { return H.erroJson(res, e.status || 400, e.message); }
    const arq = mp.arquivos.find((a) => a.campo === 'file');
    if (!arq || !arq.nome) return H.erroJson(res, 400, 'Mande o arquivo num multipart, no campo "file". Não veio nenhum arquivo.');
    const cid = mp.campos.cliente_id;
    if (cid && !RX_CLIENTE_ID.test(cid)) return H.erroJson(res, 400, 'O "cliente_id" não vale: use de 8 a 64 caracteres entre letras, números, "-" e "_".');
    if (!arq.dados.length) return H.erroJson(res, 400, `O arquivo "${arq.nome}" chegou com 0 byte. Escolha o arquivo de novo.`);
    const soGuardar = /^(0|false|nao|não|no)$/i.test((mp.campos.enviar || '').trim());
    const souColab = ehColab(sessao);
    const nomeLimpo = conversa.validaControle(arq.nome, 'O nome do arquivo');
    if (nomeLimpo.erro) return H.erroJson(res, 400, nomeLimpo.erro);
    const legendaLimpa = conversa.validaControle((mp.campos.legenda || '').trim(), 'A legenda', { normalizarCR: !souColab });
    if (legendaLimpa.erro) return H.erroJson(res, 400, legendaLimpa.erro);
    const legenda = legendaLimpa.texto;
    const r = await conversa.umaVez(agente, 'upload', cid || null, async () => {
      const dia = new Intl.DateTimeFormat('en-CA', { timeZone: config.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      // Colaborador grava numa pasta só dele e com um prefixo aleatório no nome: nunca na pasta dos arquivos do dono.
      const pastas = souColab ? ['uploads', dia, `colaborador-${String(sessao.colaborador_id).replace(/[^A-Za-z0-9_-]/g, '')}`] : ['uploads', dia];
      const pasta = path.join(agente.home_host, 'uploads', dia);
            // Anonimizar documentos: com a opção ligada, o original NUNCA chega à casa do agente; só as saídas com marcadores.
      const anon = await anonimizar.processarUpload(agente, { nome: arq.nome, dados: arq.dados, legenda, dia });
      if (!anon.ok) {
        log('aviso', `Upload para ${agente.slug} barrado pela anonimização (${anon.codigo || anon.status}). Nada foi enviado ao agente.`);
        return { status: anon.status, corpo: { ok: false, erro: anon.erro, codigo: anon.codigo || null, anonimizado: false } };
      }
      let destino; let anonimizado = null; let legendaEnvio = legenda; let notaAnon = ''; let nomeArquivo = arq.nome;
      if (!anon.id) {
        // Sem anonimizar o arquivo (exceção escolhida pelo dono): a legenda e o nome dele também chegam ao agente.
        try {
          if (anonimizar.aplicaDigitado(agente.slug)) {
            legendaEnvio = anonimizar.trocarDigitado(agente.slug, legenda).texto;
            nomeArquivo = anonimizar.trocarDigitado(agente.slug, arq.nome).texto;
          }
        } catch (e) {
          log('aviso', `Upload para ${agente.slug} barrado: não consegui filtrar a legenda e o nome do arquivo (${e.codigo || e.message}). Nada foi enviado ao agente.`);
          return { status: e.status || 503, corpo: { ok: false, erro: `${e.message} O arquivo não foi enviado ao agente.`, codigo: e.codigo || null, anonimizado: false } };
        }
      }
      if (anon.id) {
        destino = anon.principal;
        legendaEnvio = anon.legenda;
        anonimizado = { id: anon.id, contagem: anon.total, por_tipo: anon.contagem, avisos: anon.avisos, nivel: anon.nivel };
        const outras = anon.vistos.filter((v) => v !== paraContainer(destino, agente));
        notaAnon = '[documento anonimizado: os dados pessoais foram trocados por marcadores como [PESSOA_1]. Mantenha os marcadores exatamente como estão.' +
          (outras.length ? ` Outras versões do mesmo documento: ${outras.join(', ')}.` : '') + ']';
      } else {
        if (anon.semAnonimizar) anonimizado = { id: null, contagem: 0, avisos: [anon.aviso], enviado_sem_anonimizar: true };
        const nomeEmDisco = nomeNeutro(nomeSeguro(nomeArquivo));
        try {
          // Sem privilégio: quem grava é um processo com o uid do dono da casa, que não segue atalho para fora dela.
          destino = await gravaAnexo({ agente, pastas, nome: souColab ? `${crypto.randomBytes(4).toString('hex')}-${nomeEmDisco}` : nomeEmDisco, dados: arq.dados });
        } catch (e) {
          log('erro', `Upload para ${agente.slug}: não gravei em ${path.join(agente.home_host, ...pastas)}: ${e.message}`);
          return { status: 500, corpo: { ok: false, erro: `Não consegui gravar o arquivo na casa de ${agente.nome}: ${e.message} Nada foi enviado ao agente.` } };
        }
      }
      const visto = paraContainer(destino, agente);
      const media = midia.registrar(agente.slug, destino, { visto, nome: path.basename(destino) });
      const marcador = `[anexo: ${visto}]`;
      const tamanho = anon.id ? fs.statSync(destino).size : arq.dados.length;
      const anexo = { id: media.id, kind: media.kind, nome: anon.id ? path.basename(destino) : arq.nome, bytes: tamanho, path: visto, url: media.url };
      log('info', `Upload para ${agente.slug}: ${anon.id ? `documento anonimizado ${anon.id}` : arq.nome} (${media.kind}, ${tamanho} bytes) salvo em ${destino}.`);
      const corpoBase = anonimizado ? { anonimizado } : {};
      if (soGuardar) {
        return { status: 201, corpo: Object.assign({ ok: true, enviado: false, agente: agente.slug, anexo, marcador, media }, corpoBase) };
      }
      const ator = atorDa(sessao);
      const e = await conversa.entregar(agente, [legendaEnvio, marcador, notaAnon].filter(Boolean).join('\n'), { cru: false, from: ator && ator.from, colaboradorId: ator && ator.colaborador_id });
      if (e.status >= 300) return Object.assign(e, { corpo: Object.assign({ arquivo_salvo: visto }, e.corpo) });
      marcaAutor(agente.slug, sessao, e);
      return { status: 201, corpo: Object.assign({}, e.corpo, { enviado: true, kind: media.kind, texto: legendaEnvio, anexo, marcador, media }, corpoBase) };
    }, identidadeDe(sessao));
    return H.enviaJson(res, r.status, r.corpo);
  }

  async function transcrever(req, res) {
    if (!voz.microfone) return H.erroJson(res, 503, voz.semChaveMic, { microfone: false });
    let mp;
    try { mp = await lerMultipart(req, 25 * 1024 * 1024); } catch (e) { return H.erroJson(res, e.status || 400, e.message); }
    const a = mp.arquivos.find((x) => x.campo === 'audio');
    if (!a) return H.erroJson(res, 400, 'Mande o áudio num multipart, no campo "audio".');
    if (a.dados.length < 1024) return H.erroJson(res, 400, `O áudio chegou com ${a.dados.length} bytes, que é menos de 1 KB: a gravação veio vazia. Toque para falar, diga algo e toque de novo.`);
    const r = await voz.transcrever(a.dados, a.nome, a.tipo);
    if (r.erro) return H.erroJson(res, r.status, r.erro);
    return H.enviaJson(res, 200, { ok: true, text: r.texto, bytes: a.dados.length, audio_id: null });
  }

  async function falar(req, res, sessao) {
    const corpo = await lerEnvio(req, res);
    if (!corpo) return undefined;
    // Colaborador só fala com a voz do agente dele, qualquer que seja o agent_id pedido.
    const slug = sessao && sessao.papel === 'colaborador' ? sessao.agente
      : (typeof corpo.agent_id === 'string' ? corpo.agent_id : (registro.estado().agentes[0] || {}).slug);
    const agente = registro.obter(slug);
    if (!agente) return H.erroJson(res, 404, `Não existe agente com o id "${String(slug).slice(0, 40)}".`);
    const parte = corpo.parte == null ? 0 : corpo.parte;
    if (!Number.isInteger(parte) || parte < 0) {
      return H.erroJson(res, 400, `O campo "parte" precisa ser um número inteiro a partir de 0 (o pedaço de voz pedido). Recebi ${JSON.stringify(parte).slice(0, 40)}. Nada foi falado.`);
    }
    const r = await voz.falar(agente, corpo.text, typeof corpo.voice_id === 'string' ? corpo.voice_id : null, parte);
    if (r.erro) return H.erroJson(res, r.status, r.erro);
    const cab = { 'Content-Type': 'audio/mpeg', 'Content-Length': r.audio.length, 'Cache-Control': 'no-store', 'X-TTS-Chars': String(r.chars), 'X-TTS-Partes': String(r.partes), 'X-TTS-Parte': String(r.parte) };
    res.writeHead(200, cab);
    return res.end(r.audio);
  }

  // ── porteiro das chaves de API ───────────────────────────────────────────
  const ehRotaDiagnostico = (p) => p === '/api/v1/diagnostico' || p === '/api/v1/diagnostico/';

  function recusaChave(res, status, erro, comoResolver, extraCab) {
    return H.erroJson(res, status, erro, { como_resolver: comoResolver }, Object.assign({ 'Cache-Control': 'no-store' }, extraCab || {}));
  }

  async function porteiroChave(req, res, url) {
    const ip = H.ipDoPedido(req, config.proxiesConfiaveis);
    const b = chavesApi.bloqueio(ip);
    if (b.bloqueado) {
      log('aviso', `Chave de API: IP ${ip} bloqueado por excesso de tentativas inválidas; libera em ${b.retryAfter} s.`);
      return recusaChave(res, 429, `Tentativas demais com chave inválida vindas deste endereço. Libera em ${Math.ceil(b.retryAfter / 60)} min.`,
        'Confira a chave com quem a gerou e espere o prazo antes de tentar de novo.', { 'Retry-After': String(b.retryAfter) });
    }
    const r = chavesApi.julgar(req.headers.authorization);
    if (r.estado !== 'valida') {
      chavesApi.registrarFalha(ip);
      if (r.estado === 'revogada') {
        log('aviso', `Chave de API revogada ("${r.nome}") usada por ${ip}.`);
        return recusaChave(res, 401, `A chave foi revogada em ${dataCurta(r.revogadaEm, config.tz)} pelo dono da máquina.`, 'Peça uma chave nova a ele.');
      }
      log('aviso', `Chave de API recusada de ${ip}: ${r.estado === 'formato' ? 'formato inválido' : 'chave desconhecida'}.`);
      if (r.estado === 'formato') {
        return recusaChave(res, 401, 'O cabeçalho Authorization não está no formato esperado.', 'Mande "Authorization: Bearer dgc_..." com a chave inteira, sem aspas nem espaços extras.');
      }
      return recusaChave(res, 401, 'A chave não é válida.', 'Confira se copiou a chave inteira. Se ela foi perdida, o dono da máquina cria outra na tela Suporte remoto.');
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && ehRotaDiagnostico(url.pathname) && r.escopos.includes('diagnostico')) {
      chavesApi.marcarUso(r.id, ip);
      log('info', `Diagnóstico lido com a chave ${r.id} ("${r.nome}") de ${ip}.`);
      res.setHeader('Cache-Control', 'no-store');
      return diagnostico.responder(req, res, url, { tipo: 'chave', id: r.id, nome: r.nome });
    }
    log('aviso', `Chave de API ${r.id} ("${r.nome}") tentou ${req.method} ${url.pathname.slice(0, 120)} de ${ip}: recusado, a chave só lê o diagnóstico.`);
    return recusaChave(res, 403, 'Esta chave é de diagnóstico: ela só pode ler GET /api/v1/diagnostico. Nenhuma outra rota aceita chave de API.',
      'Use GET /api/v1/diagnostico com esta chave. Para qualquer outra coisa, o dono da máquina entra pelo navegador.');
  }

  /**
   * A identidade do agente para o painel isolado. Primeiro a instância (instancia do registro, ou a casa do agente). Registro
   * legado, sem nenhuma das duas, usa a identidade do arquivo do segredo do painel (dispositivo, inode e ctime): recriar o
   * agente cria outro arquivo. Sem nada disso devolve null e o painel isolado recusa emitir e aceitar token.
   * (Só do painel isolado: o convite de colaborador segue com instanciaDe, que não muda.)
   */
  function instanciaDoPainel(agente) {
    const i = instanciaDe(agente);
    if (i) return i;
    if (agente && agente.proxy_segredo_arquivo) {
      try {
        const st = fs.statSync(agente.proxy_segredo_arquivo);
        return `seg:${st.dev}:${st.ino}:${Math.floor(st.ctimeMs)}`;
      } catch (_) { return null; }
    }
    return null;
  }
  const MOTIVO_SEM_IDENTIDADE = (agente) => `Não consigo abrir o painel isolado de ${agente.nome}: o registro dele não tem "instancia" nem "home_host" e o arquivo do segredo do painel (proxy_segredo_arquivo) não pôde ser lido, então não há como provar que o acesso é desta instância do agente. Rode "sudo dgclaw atualizar" (ou "sudo dgclaw agente recriar ${agente.slug}") para o registro ganhar a identidade e tente de novo.`;

  // ── despacho ─────────────────────────────────────────────────────────────
  const MSG_PV_MUDOU = 'O acesso do painel mudou enquanto o envio estava em andamento (o prazo venceu, a sessão terminou ou o agente foi recriado). Nada foi feito. Recarregue a página.';

  /**
   * O acesso por /pv/ ainda vale AGORA? Repete o que resolverPv conferiu na entrada (prazo, agente e instância, sessão),
   * porque o corpo de um envio lento pode terminar depois que o agente foi removido e recriado com o mesmo nome.
   */
  function pvAindaVale(req, sessao) {
    const pv = req.dgPv;
    const relogio = opcoes.agora || Date.now;
    // O menor prazo entre o token do endereço (12 h) e o segredo de API (5 min, só nos pedidos da API): um envio que termina
    // depois do segredo vencer não vale, mesmo com o token do endereço ainda no prazo.
    const limite = pv.expiraApi ? Math.min(pv.expira, pv.expiraApi) : pv.expira;
    if (limite <= Math.floor(relogio() / 1000)) return false;
    const ag2 = registro.obter(pv.slug);
    if (!ag2 || !pv.instancia || instanciaDoPainel(ag2) !== pv.instancia) return false;
    const s2 = auth.sessaoPorIdPainel(pv.id);
    if (!s2) return false;
    // Cadeado (Face ID): o iframe não traz cookie, então a trava da sessão é conferida pelo registro dela no servidor.
    if (cadeado.travadaPorAuth(auth.hashPorIdPainel(pv.id), s2)) return false;
    if (ehColab(sessao)) return sessaoAindaVale(req, sessao);
    return s2.papel !== 'colaborador';
  }

  function quemDoProxy(sessao, req) {
    const quem = sessao.papel === 'colaborador' ? { colaborador_id: sessao.colaborador_id, valeAinda: () => sessaoAindaVale(req, sessao) } : {};
    if (req.dgPv) quem.valeAinda = () => pvAindaVale(req, sessao);
    return quem;
  }

  // ── painel isolado (/pv/<token>/...) ─────────────────────────────────────
  // O painel do agente roda num iframe sandbox de origem opaca e fala com a própria API por um token no caminho
  // (ver lib/painel-token.js). Aqui o token vira sessão, o caminho volta a ser /p/<slug>/... e o pedido segue as
  // MESMAS regras do /p/ (escopo do colaborador, logs fechados, autoria, cofre).
  const RX_PV = /^\/pv\/([A-Za-z0-9_.-]{20,400})(\/[^?]*)?$/;
  const RX_DESVIO_PV = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)|\\|%5c|%00/i;
  const MOTIVO_PV_EXPIROU = 'O acesso deste painel expirou. Recarregue a página.';

  /** Confere o token do pedido. Devolve { pv, sessao } ou { status, motivo }. Nada aqui escreve o token em log. */
  function resolverPv(req) {
    const bruto = String(req.url);
    const q = bruto.indexOf('?');
    const caminho = q === -1 ? bruto : bruto.slice(0, q);
    const busca = q === -1 ? '' : bruto.slice(q);
    const mm = RX_PV.exec(caminho);
    if (!mm) return { status: 401, motivo: 'O endereço do painel não é válido. Recarregue a página.' };
    let v; let sessao;
    try {
      v = painelToken.verificar(mm[1]);
      if (v.ok) sessao = auth.sessaoPorIdPainel(v.id);
    } catch (e) {
      log('erro', `Painel isolado: não consegui conferir o acesso (${e.message})`);
      return { status: 500, motivo: 'Não consegui conferir o acesso ao painel. O motivo foi registrado no log do DG Claw Web.' };
    }
    if (!v.ok) return { status: 401, motivo: `${v.motivo} Recarregue a página.` };
    if (!sessao) return { status: 401, motivo: MOTIVO_PV_EXPIROU };
    if (cadeado.travadaPorAuth(auth.hashPorIdPainel(v.id), sessao)) return { status: 423, motivo: 'A tela está travada por falta de uso. Destrave com o Face ID ou entre com a senha.' };
    const agente = RX_SLUG_ROTA.test(v.slug) ? registro.obter(v.slug) : null;
    if (!agente || !agente.porta_painel) return { status: 404, motivo: 'Este agente não tem painel. Recarregue a página ou volte à conversa.' };
    const instAtual = instanciaDoPainel(agente);
    if (!instAtual) { log('aviso', `Painel isolado: o agente ${v.slug} não tem identidade verificável (sem instancia, sem home_host e sem arquivo do segredo legível); recusei o acesso.`); return { status: 401, motivo: MOTIVO_SEM_IDENTIDADE(agente) }; }
    if (instAtual !== v.instancia) return { status: 401, motivo: MOTIVO_PV_EXPIROU }; // agente removido e recriado com o mesmo nome
    const resto = mm[2] || '/';
    if (RX_DESVIO_PV.test(resto)) return { status: 400, motivo: 'Este endereço tem caracteres que não são aceitos no painel.' };
    const caminhoPainel = `/p/${v.slug}${resto}`;
    return { pv: { base: `/pv/${mm[1]}`, id: v.id, instancia: v.instancia, expira: v.expira, slug: v.slug, resto, caminho: caminhoPainel, url: caminhoPainel + busca }, sessao };
  }

  function recusaPv(req, res, r) {
    if (r.status !== 401 || !querHtml(req)) return H.erroJson(res, r.status, r.motivo);
    // Navegação dentro do iframe: a página avisa a moldura, que pede um token novo e recarrega.
    const html = '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
      + '<title>Painel indisponível</title><style>body{font-family:system-ui,sans-serif;max-width:34rem;margin:12vh auto;padding:0 1rem;color:#222}h1{font-size:1.3rem}</style></head><body>'
      + `<h1>Painel indisponível</h1><p>${H.escapaHtml(r.motivo)}</p>`
      + '<script>try{parent.postMessage({dgclaw:1,tipo:"expirou"},"*")}catch(e){}</script></body></html>';
    res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html), 'Cache-Control': 'no-store' });
    return res.end(html);
  }

  // Dentro de /pv/ só o que NÃO é API aceita o token do endereço (GET/HEAD de página e arquivo). A API e o que escreve exigem
  // também o segredo de API de 5 minutos, que o navegador manda só no cabeçalho X-DGClaw-Painel.
  const CAMINHO_BILHETE_TELA = '/api/dgclaw/bilhete-tela';
  const CAMINHO_WS_TELA = '/tela/websockify';
  const LIMITE_CORPO_PROVEDOR = 64 * 1024;
  const RX_API_PV = /^\/api(?:\/|$)/i;
  const ehApiPv = (resto) => RX_API_PV.test(String(resto).replace(/\/{2,}/g, '/')) || RX_API_PV.test(decodificaSeguro(String(resto)).replace(/\/{2,}/g, '/'));
  const MOTIVO_CREDENCIAL_API = 'O segredo de API do painel faltou, venceu (vale 5 minutos) ou é de outro agente ou outra sessão. A página renova sozinha; se repetir, recarregue.';

  /** O cabeçalho X-DGClaw-Painel vale para ESTE acesso (mesmo agente, instância e sessão do token do endereço)? */
  function credencialApiOk(req, pv) {
    const h = req.headers['x-dgclaw-painel'];
    if (typeof h !== 'string' || !h) return { ok: false, motivo: MOTIVO_CREDENCIAL_API };
    let v;
    try { v = painelToken.verificar(h, 'a'); } catch (e) {
      log('erro', `Painel isolado: não consegui conferir o segredo de API (${e.message})`);
      return { ok: false, motivo: 'Não consegui conferir o segredo de API do painel. O motivo foi registrado no log do DG Claw Web.' };
    }
    if (!v.ok || v.slug !== pv.slug || v.instancia !== pv.instancia || v.id !== pv.id) return { ok: false, motivo: MOTIVO_CREDENCIAL_API };
    pv.expiraApi = v.expira;
    return { ok: true };
  }

  const MOTIVO_SO_LEITURA = 'O endereço do painel (/pv/<token>/) só autoriza ler páginas e arquivos (GET e HEAD). Para a API e para escrever, o painel manda também o segredo de API no cabeçalho X-DGClaw-Painel.';

  /** A moldura: a página do Web que monta a casca e o iframe sandbox do painel (web/public/painel.html). */
  function servirMoldura(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    const arq = path.join(config.publicDir, 'painel.html');
    if (!servirArquivo(req, res, arq, 'no-store')) {
      log('erro', `A moldura do painel não está instalada: falta ${arq}.`);
      H.paginaErro(res, 500, 'Tela não instalada', 'O arquivo da moldura do painel não foi encontrado no servidor. Reinstale o DG Claw Web.');
    }
  }

  let ultimoErroAssetlinks = null;

  async function tratar(req, res) {
    let url;
    try { url = new URL(req.url, 'http://local'); } catch (_) { return H.paginaErro(res, 400, 'Endereço inválido', 'Não entendi o endereço pedido.'); }
    let p = url.pathname;
    const m = req.method;
    let sessaoPv = null;

    if (p === '/api/saude' && (m === 'GET' || m === 'HEAD')) {
      const est = registro.estado();
      return H.enviaJson(res, 200, { ok: true, agentes: est.ok ? est.agentes.length : null, registro_ok: est.ok, login_trancado: auth.trancado });
    }
    if (p === '/api/login-estado' && m === 'GET') {
      if (auth.semSenha) {
        return H.enviaJson(res, 200, { ok: true, trancado: auth.trancado, sem_senha: true, usuario: auth.usuario, mensagem: 'Use o link de primeiro acesso que apareceu no fim da instalação. Se perdeu, rode no servidor: sudo dgclaw primeiro-acesso' });
      }
      return H.enviaJson(res, 200, { ok: true, trancado: auth.trancado, sem_senha: false, mensagem: auth.trancado ? `O acesso está trancado: ${auth.motivoTrancado} Rode o gerador de hash do instalador e coloque o resultado no web.env.` : null });
    }

    // Documentação do diagnóstico: pública, sem chave nem sessão (só texto, nenhum dado da máquina).
    if ((m === 'GET' || m === 'HEAD') && p === '/api/v1/diagnostico/docs.md') return diagnostico.responder(req, res, url, { tipo: 'publico' });

    // Pedido com chave de API: julgado SÓ pela chave, ignorando cookie e caixa. Fica antes de tudo
    // para que uma chave de suporte nunca chegue a nenhuma rota que não seja a do diagnóstico.
    if (/^\s*Bearer/i.test(String(req.headers.authorization || ''))) return porteiroChave(req, res, url);

    if (String(req.url).startsWith('/pv/')) {
      for (const [k, v] of Object.entries(CABECALHOS_PV)) res.setHeader(k, v);
      const r = resolverPv(req);
      if (!r.pv) return recusaPv(req, res, r);
      if (m === 'OPTIONS') { res.writeHead(204, Object.assign({ 'Cache-Control': 'no-store' }, CORS_PREFLIGHT_PV)); return res.end(); }
      // Daqui em diante o pedido é um /p/<slug>/... comum, feito pela sessão que o token aponta.
      req.dgPv = r.pv; sessaoPv = r.sessao;
      if (ehApiPv(r.pv.resto)) {
        const c = credencialApiOk(req, r.pv);
        if (!c.ok) return H.erroJson(res, 401, c.motivo, { codigo: 'painel_credencial' });
      } else if (m !== 'GET' && m !== 'HEAD') {
        return H.erroJson(res, 405, MOTIVO_SO_LEITURA);
      }
      req.url = r.pv.url;
      url = new URL(req.url, 'http://local');
      p = r.pv.caminho;
    }

    if (!p.startsWith('/p/')) {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'same-origin');
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    }

    // Pedido interno da caixa de um agente: só rotas /api/ liberadas com caixa.permitir().
    const slugCaixa = req.dgPv ? null : caixa.ehPedidoDaCaixa(req);
    if (slugCaixa && !(p.startsWith('/api/') && caixa.rotaPermitida(p))) {
      return H.erroJson(res, 403, `A rota ${p.slice(0, 120)} não está liberada para agentes. Só as rotas que a frente liberou com caixa.permitir() respondem pela caixa.`);
    }

    // Anonimização: tudo que o agente recebe pela caixa (tarefas, lembretes, avisos, foco...) passa pelo filtro dos valores
    // conhecidos dele, campo a campo. Sem poder filtrar (config ou tabela ilegível), a resposta é 503.
    if (slugCaixa) {
      let filtro;
      try { filtro = anonimizar.filtroSaida(slugCaixa); } catch (e) {
        log('erro', `Anonimizar: resposta da caixa para ${slugCaixa} recusada (${e.codigo || e.message}).`);
        return H.erroJson(res, e.status || 503, e.message, e.codigo ? { codigo: e.codigo } : undefined);
      }
      // Só a documentação estática (nome exato de rota, ex.: /api/v1/avisos/docs.md) escapa do filtro.
      if (filtro) filtraRespostaDaCaixa(res, filtro, log, /^\/api\/v1\/[a-z-]+\/docs\.md$/.test(p));
    }

    // CSRF: toda escrita exige Origin igual à do próprio Web (a caixa não vem de navegador).
    if (ehMutacao(req) && !slugCaixa && !(req.dgPv ? origemPvOk(req) : origemOk(req))) {
      const visto = req.headers.origin ? String(req.headers.origin).slice(0, 80) : '(sem Origin)';
      log('aviso', `Pedido ${m} ${p} recusado: Origin ${visto} não é a deste Web (${req.dgPv ? 'o painel isolado só aceita Origin null ou nenhuma' : H.origemPropria(req, config.proxiesConfiaveis)}).`);
      const motivo = `Pedido recusado: a origem ${visto} não é a deste site. Abra o DG Claw pelo endereço normal e tente de novo.`;
      const jsonPedido = /application\/json/i.test(String(req.headers['content-type'] || '')) || /application\/json/i.test(String(req.headers.accept || ''));
      if (p === '/login' && !jsonPedido) return voltaAoLogin(res, 'origem', '/');
      return querHtml(req) && !p.startsWith('/api/') ? H.paginaErro(res, 403, 'Pedido recusado', motivo) : H.erroJson(res, 403, motivo);
    }

    // Origem opaca (painel em sandbox) ou outro site não usam o cookie do dono em /api/ nem em /p/.
    if (!req.dgPv && !slugCaixa) {
      const cruzada = origemCruzada(req, p);
      if (cruzada) {
        log('aviso', `Pedido ${m} ${p.slice(0, 120)} recusado: ${cruzada}.`);
        return H.erroJson(res, 403, `Pedido recusado: ${cruzada}. A API e o painel só atendem pedidos que nascem na própria tela do DG Claw, aberta pelo endereço normal.`);
      }
    }

    // Marca (white label): rotas públicas, só GET/HEAD, sem sessão (o login precisa delas). Tudo vem validado de lib/marca.js.
    if ((m === 'GET' || m === 'HEAD') && (p === '/marca.css' || p === '/manifest.webmanifest' || p.startsWith('/marca/'))) {
      if (servirMarca(req, res, p)) return undefined;
      return H.paginaErro(res, 404, 'Página não encontrada', 'Esse endereço não existe neste servidor.');
    }

    // Digital Asset Links do app Android (TWA): público, sem sessão. Arquivo ausente = 404 sem log (quem não gerou o app).
    if ((m === 'GET' || m === 'HEAD') && p === '/.well-known/assetlinks.json') {
      const r = lerAssetlinks(config.assetlinksArquivo, { uidsAceitos: config.assetlinksUidsAceitos });
      if (r.corpo === undefined) {
        // O mesmo erro só entra no log uma vez (um GET anônimo repetido não enche o log); erro novo entra de novo.
        if (r.erro && r.erro !== ultimoErroAssetlinks) log('erro', r.erro);
        ultimoErroAssetlinks = r.erro || null;
        return H.paginaErro(res, 404, 'Página não encontrada', 'Esse endereço não existe neste servidor.');
      }
      ultimoErroAssetlinks = null;
      const buf = Buffer.from(r.corpo, 'utf8');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Content-Length': buf.length });
      res.end(m === 'HEAD' ? undefined : buf);
      return undefined;
    }

    if (p === '/login' && m === 'GET') {
      const ja = auth.sessaoDoPedido(req);
      if (ja) { res.writeHead(302, { Location: destinoDaSessao(ja, proximoSeguro(url.searchParams.get('next'))) }); return res.end(); }
      if (!servirArquivo(req, res, path.join(config.publicDir, 'login.html'), 'no-store')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(loginReserva(marca.html('{{MARCA_NOME}}')));
      }
      return undefined;
    }
    if (p === '/login' && m === 'POST') return postLogin(req, res, url);
    if (p === '/primeiro-acesso' && (m === 'GET' || m === 'HEAD')) {
      if (!servirArquivo(req, res, path.join(config.publicDir, 'primeiro-acesso.html'), 'no-store')) {
        log('erro', `A tela de primeiro acesso não está instalada: falta ${path.join(config.publicDir, 'primeiro-acesso.html')}.`);
        H.paginaErro(res, 500, 'Tela não instalada', 'O arquivo da tela de primeiro acesso não foi encontrado no servidor. Reinstale o DG Claw Web.');
      }
      return undefined;
    }
    if (p === '/api/primeiro-acesso' && m === 'POST') return postPrimeiroAcesso(req, res);
    if (p === '/sair' && (m === 'GET' || m === 'POST')) {
      auth.encerra(req, res);
      res.writeHead(303, { Location: '/login', 'Set-Cookie': res.getHeader('Set-Cookie'), 'Cache-Control': 'no-store' });
      return res.end();
    }

    const sessao = sessaoPv || (slugCaixa ? { usuario: 'agente:' + slugCaixa, via: 'caixa', agente: slugCaixa } : auth.sessaoDoPedido(req));

    // Única rota do Anonimizar sem sessão: a documentação, estática, para o agente ler sem credencial.
    if (p === '/api/v1/anonimizar/docs.md' && (m === 'GET' || m === 'HEAD')) { rotasAnonimizar.servirDocs(res); return undefined; }
    // O índice do manual também é público (o agente lê sem credencial, como as outras docs.md).
    if (p === '/api/v1/manual/docs.md' && (m === 'GET' || m === 'HEAD')) return servirManual(req, res, m, 'README');
    if (sessao && !sessao.via) {
      // O cookie de papel só serve para a tela esconder o que não é do colaborador; aqui ele se conserta sozinho.
      if (!req.dgPv && H.parseCookies(req.headers.cookie).dgclaw_papel !== sessao.papel) res.setHeader('Set-Cookie', auth.cookiePapel(sessao.papel, req));
      // Isolamento do colaborador: negar por padrão, antes de qualquer rota (ver lib/escopo.js).
      const veredito = escopo.avaliar(sessao, m, p, req.url);
      if (!veredito.ok) return negarEscopo(req, res, sessao, veredito, p);
    }

    // Cadeado: sessão travada por falta de uso não vê tela nem API (só o necessário para destravar). Ver lib/cadeado.js.
    // O painel isolado (/pv/) não traz cookie: o cadeado dele é conferido em resolverPv e em pvAindaVale.
    if (!req.dgPv && sessao && !sessao.via && cadeado.gate(req, res, url, sessao)) return undefined;

    // Conferido quando o corpo termina de chegar (H.lerCorpo, por onde passam todas as leituras de corpo, inclusive o upload e o
    // proxy): a sessão pode ter perdido o acesso (colaborador) ou travado pelo cadeado enquanto o envio estava em andamento.
    if (req.dgPv) {
      req.dgRevalidarMsg = MSG_PV_MUDOU;
      req.dgRevalidar = () => {
        const vale = pvAindaVale(req, sessao);
        if (!vale) log('aviso', `Pedido ${m} ${p.slice(0, 120)} pelo painel isolado recusado: o acesso do painel deixou de valer (ou a tela travou) enquanto o corpo chegava.`);
        return vale;
      };
    } else if (sessao && !sessao.via) {
      req.dgRevalidar = () => {
        if (ehColab(sessao) && !sessaoAindaVale(req, sessao)) {
          log('aviso', `Pedido ${m} ${p.slice(0, 120)} do colaborador ${sessao.usuario} recusado: a sessão deixou de valer enquanto o corpo chegava.`);
          return false;
        }
        // A sessão ainda existe? (o dono pode ter tido o aparelho removido por outra sessão, que encerra esta)
        if (!auth.sessaoDoPedido(req)) {
          log('aviso', `Pedido ${m} ${p.slice(0, 120)} de ${sessao.usuario} recusado: a sessão foi encerrada enquanto o corpo chegava. Nada foi feito.`);
          return { status: 401, mensagem: 'A sua sessão foi encerrada enquanto o envio estava em andamento. Nada foi feito. Entre de novo com a senha.' };
        }
        // O que destrava (verificar) tem de poder ler o corpo com a sessão travada.
        if (!cadeado.livreTravado(m, p) && cadeado.travada(req, sessao)) {
          log('aviso', `Pedido ${m} ${p.slice(0, 120)} de ${sessao.usuario} recusado: a tela travou (Face ID) enquanto o corpo chegava. Nada foi feito.`);
          return { status: 423, mensagem: MSG_TRAVADO };
        }
        return true;
      };
    }

    if (p.startsWith('/api/')) {
      if (!sessao) return H.erroJson(res, 401, 'Você precisa entrar para usar a API. Faça login em /login.');
      return api(req, res, url, sessao);
    }

    const pp = /^\/p\/([^/]+)(\/.*)?$/.exec(p);
    if (pp) {
      if (!sessao) {
        if (querHtml(req)) return semSessaoPagina(req, res, url);
        return H.erroJson(res, 401, 'Você precisa entrar para abrir o painel. Faça login em /login.');
      }
      if (!pp[2]) { res.writeHead(302, { Location: `/p/${pp[1]}/${url.search}` }); return res.end(); }
      // Os logs só existem na tela do Admin: nenhum painel os serve, e nenhum caminho por /p/ chega perto deles.
      if (RX_LOGS_NO_PAINEL.test(pp[2]) || RX_LOGS_NO_PAINEL.test(decodificaSeguro(pp[2]))) {
        return H.erroJson(res, 403, 'Os logs só existem na tela do Admin');
      }
      // Navegação ao painel: quem responde é a moldura (iframe sandbox). O HTML do painel nunca roda na origem do Web.
      if (!req.dgPv && ehNavegacaoDoPainel(req)) return servirMoldura(req, res);
      if (req.dgPv) {
        // Bilhete de uso único do WebSocket da Tela (noVNC): o navegador não manda cabeçalho num WebSocket. É o Web quem
        // responde (nunca o painel), com a credencial de API já conferida, e só se o acesso ainda vale.
        if (m === 'POST' && OPS_PAINEL.normaliza(pp[2]) === CAMINHO_BILHETE_TELA) {
          if (!pvAindaVale(req, sessao)) return H.erroJson(res, 401, MSG_PV_MUDOU, { codigo: 'painel_credencial' });
          try {
            const b = bilhetes.emitir('ws', { slug: req.dgPv.slug, instancia: req.dgPv.instancia, id: req.dgPv.id, caminho: CAMINHO_WS_TELA });
            return H.enviaJson(res, 200, { ok: true, bilhete: b, expira_s: 30 });
          } catch (e) {
            if (e && e.status === 429) return H.erroJson(res, 429, e.message);
            throw e;
          }
        }
        // Operação de host feita pelo Web em nome do painel (cofre, provedor, reinício): o dono confirma na moldura, e o
        // bilhete de 60 s (uso único, amarrado a agente, instância, sessão, método, caminho e efeitos) vem no X-DGClaw-Confirmacao.
        if (OPS_PAINEL.naoPrevista(m, pp[2])) {
          return H.erroJson(res, 405, 'Este método não é uma operação do painel neste caminho (cofre, provedor ou reinício). Nada foi feito.', { codigo: 'operacao_desconhecida', metodo: m });
        }
        const op = OPS_PAINEL.classificar(m, pp[2]);
        if (op) {
          const caminhoNorm = OPS_PAINEL.normaliza(pp[2]);
          const bil = req.headers['x-dgclaw-confirmacao'];
          if (typeof bil !== 'string' || !bil) {
            return H.erroJson(res, 428, 'Esta operação mexe no servidor em nome do painel (cofre, provedor ou reinício do agente) e precisa da sua confirmação na tela do DG Claw. A moldura vai pedir; se nada aparecer, recarregue a página.', { codigo: 'confirmar', operacao: op, metodo: m, caminho: caminhoNorm });
          }
          // O Web lê o corpo por inteiro e extrai do pedido REAL o que o dono confirmou (chave, reinício, modo, provedor) ANTES de
          // gastar o bilhete e de qualquer efeito: o que o painel mandar de diferente do diálogo é recusado sem tocar no painel,
          // no cofre nem no runner.
          let corpoOp;
          try { corpoOp = await H.lerCorpo(req, LIMITE_CORPO_PROVEDOR); } catch (e) {
            if (e && e.status === 413) return H.erroJson(res, 413, 'O pedido passou de 64 KB, que é muito mais do que esta operação precisa. Nada foi feito.');
            if (e && e.status === 401) return H.erroJson(res, 401, e.message);
            log('erro', `Painel isolado /p/${req.dgPv.slug}: não consegui ler o corpo do pedido (${(e && (e.code || e.message)) || 'erro'}).`);
            return H.erroJson(res, 400, 'Não consegui ler o corpo do pedido. Tente de novo.');
          }
          const real = OPS_PAINEL.extrair(op, { busca: url.search, corpo: corpoOp, contentType: req.headers['content-type'], contentEncoding: req.headers['content-encoding'] });
          if (!real.ok) {
            log('aviso', `Pedido ${m} da operação ${op} pelo painel isolado de ${req.dgPv.slug} recusado (${real.codigo}).`);
            return H.erroJson(res, 400, `${real.motivo} Nada foi feito.`, { codigo: 'confirmacao_invalida' });
          }
          const c = bilhetes.consumir('conf', bil, { slug: req.dgPv.slug, instancia: req.dgPv.instancia, id: req.dgPv.id, metodo: m, caminho: caminhoNorm, efeitos: OPS_PAINEL.canonico(op, real.efeitos) });
          if (!c.ok) {
            log('aviso', `Pedido ${m} da operação ${op} pelo painel isolado de ${req.dgPv.slug} recusado (bilhete: ${c.motivo})`);
            return H.erroJson(res, 403, `A confirmação desta operação não valeu: ${c.motivo} Nada foi feito. Peça de novo e confirme na janela que aparece.`, { codigo: 'confirmacao_invalida' });
          }
          // O que segue ao painel (e ao cofre e ao runner) é SÓ a representação canônica do que foi conferido: os campos da tabela,
          // em JSON do Web, com o tipo e o tamanho definidos aqui, e a query reconstruída. O painel nunca interpreta outra coisa.
          req.dgCorpoLido = real.canonico.corpo || Buffer.alloc(0);
          if (real.canonico.corpo) {
            req.headers['content-type'] = 'application/json';
            req.headers['content-length'] = String(real.canonico.corpo.length);
          }
          delete req.headers['content-encoding'];
          req.url = req.url.split('?')[0] + real.canonico.busca;
        }
      }
      // O painel do dono manda texto ao runner por conta própria (chat, recados, sessões): daqui em diante o turno
      // em curso deixa de ser de qualquer colaborador. A transcrição é a prova de verdade; isto é a segunda trava.
      if (!ehColab(sessao) && !sessao.via && m !== 'GET' && m !== 'HEAD' && RX_ENVIO_DO_PAINEL.test(pp[2])) {
        const slugPainel = decodeURIComponent(pp[1]);
        if (RX_SLUG_ROTA.test(slugPainel) && (!req.dgPv || pvAindaVale(req, sessao))) marcaAutor(slugPainel, sessao, null);
      }
      const quemP = quemDoProxy(sessao, req);
      // Dono por cookie (com ou sem Face ID): como o colaborador, o Web lê o corpo antes, confere a sessão (req.dgRevalidar) e só então
      // abre a conexão com o painel. Sem isso, uma escrita iniciada antes da troca de senha terminaria depois dela.
      if (!sessao.via && !quemP.colaborador_id) quemP.lerCorpoAntes = true;
      // O dono também inicia/cancela o login da conta de IA pelo painel do agente, sem passar pelas rotas /login do Web:
      // aqui respeita a reserva do colaborador e invalida a autoria dele (web/lib/conta-colaborador.js).
      if (!ehColab(sessao) && !sessao.via && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(m) && /^\/api\/provedor(\/|$)/i.test(pp[2])) {
        const mp = /^\/api\/provedor\/login(\/codigo)?\/?$/i.exec(pp[2]);
        const slugP = (() => { try { return decodeURIComponent(pp[1]); } catch (_) { return ''; } })();
        const agP = RX_SLUG_ROTA.test(slugP) ? registro.obter(slugP) : null;
        if (agP) {
          // Painel isolado: o corpo é lido e revalidado ANTES de a fila do agente ser tocada; assim um token velho nunca cria reserva.
          let corpoPv;
          if (req.dgPv) {
            // 64 KiB, o mesmo que o cofre aceita: lido ANTES da fila do agente e de mexer na autoria, para um corpo grande demais
            // levar 413 sem apagar o registro de quem conectou a conta.
            try { corpoPv = await H.lerCorpo(req, LIMITE_CORPO_PROVEDOR); req.dgCorpoLido = corpoPv; } catch (e) {
              if (e && e.status === 413) return H.erroJson(res, 413, 'O pedido passou de 64 KB, que é muito mais do que a troca de provedor precisa. Nada foi alterado.');
              if (e && e.status === 401) return H.erroJson(res, 401, e.message);
              log('erro', `Painel isolado /p/${slugP}: não consegui ler o corpo do pedido (${(e && (e.code || e.message)) || 'erro'}).`);
              return H.erroJson(res, 400, 'Não consegui ler o corpo do pedido. Tente de novo.');
            }
          }
          const aindaVale = req.dgPv ? () => pvAindaVale(req, sessao) : undefined;
          if (mp && (m === 'POST' || m === 'DELETE')) {
            const veto = await contaColab.noPainelDoDono(agP, sessao, m, !!mp[1], aindaVale);
            if (veto) return H.erroJson(res, veto.status, veto.corpo.erro);
          } else {
            // Troca de provedor: a fila do login do colaborador fica trancada até a resposta do painel terminar.
            const seg = await contaColab.seguraProvedorNoPainelDoDono(agP, aindaVale);
            if (seg.veto) return H.erroJson(res, seg.veto.status, seg.veto.corpo.erro);
            res.once('close', seg.liberar);
            try { return await proxy.responder(req, res, pp[1], sessao.usuario, quemP, corpoPv); } catch (e) { seg.liberar(); throw e; }
          }
          return proxy.responder(req, res, pp[1], sessao.usuario, quemP, corpoPv);
        }
      }
      return proxy.responder(req, res, pp[1], sessao.usuario, quemP, Buffer.isBuffer(req.dgCorpoLido) ? req.dgCorpoLido : undefined);
    }

    if ((p === '/cadeado' || p === '/cadeado/') && (m === 'GET' || m === 'HEAD')) {
      if (!sessao) return semSessaoPagina(req, res, url);
      const destino = cadeado.destinoSeguro(url.searchParams.get('next'));
      if (sessao.via || !cadeado.travada(req, sessao)) { res.writeHead(302, { Location: destino, 'Cache-Control': 'no-store' }); return res.end(); }
      if (!servirArquivo(req, res, path.join(config.publicDir, 'cadeado.html'), 'no-store')) {
        log('erro', `A tela do cadeado não está instalada: falta ${path.join(config.publicDir, 'cadeado.html')}.`);
        H.paginaErro(res, 500, 'Tela não instalada', 'O arquivo da tela do cadeado não foi encontrado no servidor. Reinstale o DG Claw Web.');
      }
      return undefined;
    }

    if ((p === '/face-id' || p === '/face-id/') && (m === 'GET' || m === 'HEAD')) {
      if (!sessao) return semSessaoPagina(req, res, url);
      if (!servirArquivo(req, res, path.join(config.publicDir, 'face-id.html'), 'no-store')) {
        log('erro', `A tela do Face ID não está instalada: falta ${path.join(config.publicDir, 'face-id.html')}.`);
        H.paginaErro(res, 500, 'Tela não instalada', 'O arquivo da tela do Face ID não foi encontrado no servidor. Reinstale o DG Claw Web.');
      }
      return undefined;
    }

    if (p === '/' && (m === 'GET' || m === 'HEAD')) {
      if (!sessao) return semSessaoPagina(req, res, url);
      if (falhaDoRegistro(req, res, false)) return undefined;
      res.writeHead(302, { Location: `/a/${sessao.papel === 'colaborador' ? encodeURIComponent(sessao.agente) : agenteInicial(req)}`, 'Cache-Control': 'no-store' });
      return res.end();
    }

    if (p === '/trocar-senha' && (m === 'GET' || m === 'HEAD')) {
      if (!sessao) return semSessaoPagina(req, res, url);
      if (sessao.via) { res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' }); return res.end(); }
      if (!servirArquivo(req, res, path.join(config.publicDir, 'trocar-senha.html'), 'no-store')) {
        log('erro', `A tela de trocar senha não está instalada: falta ${path.join(config.publicDir, 'trocar-senha.html')}.`);
        H.paginaErro(res, 500, 'Tela não instalada', 'O arquivo da tela de trocar senha não foi encontrado no servidor. Reinstale o DG Claw Web.');
      }
      return undefined;
    }

    if ((p === '/colaboradores' || p === '/colaboradores/') && (m === 'GET' || m === 'HEAD')) {
      if (!sessao) return semSessaoPagina(req, res, url);
      if (!servirArquivo(req, res, path.join(config.publicDir, 'colaboradores.html'), 'no-store')) {
        log('erro', `A tela de colaboradores não está instalada: falta ${path.join(config.publicDir, 'colaboradores.html')}.`);
        H.paginaErro(res, 500, 'Tela não instalada', 'O arquivo da tela de colaboradores não foi encontrado no servidor. Reinstale o DG Claw Web.');
      }
      return undefined;
    }

    if (p === '/lembretes' && (m === 'GET' || m === 'HEAD')) {
      if (!sessao) return semSessaoPagina(req, res, url);
      if (!servirArquivo(req, res, path.join(config.publicDir, 'lembretes.html'), 'no-store')) {
        log('erro', `A tela de lembretes não está instalada: falta ${path.join(config.publicDir, 'lembretes.html')}.`);
        H.paginaErro(res, 500, 'Tela não instalada', 'O arquivo da tela de lembretes não foi encontrado no servidor. Reinstale o DG Claw Web.');
      }
      return undefined;
    }

    if ((p === '/avisos' || p === '/avisos/') && (m === 'GET' || m === 'HEAD')) {
      if (!sessao) return semSessaoPagina(req, res, url);
      if (!servirArquivo(req, res, path.join(config.publicDir, 'avisos.html'), 'no-store')) {
        log('erro', `A tela do quadro de avisos não está instalada: falta ${path.join(config.publicDir, 'avisos.html')}.`);
        H.paginaErro(res, 500, 'Tela não instalada', 'O arquivo da tela do quadro de avisos não foi encontrado no servidor. Reinstale o DG Claw Web.');
      }
      return undefined;
    }

    if ((p === '/suporte' || p === '/suporte/') && (m === 'GET' || m === 'HEAD')) {
      if (!sessao) return semSessaoPagina(req, res, url);
      if (!servirArquivo(req, res, path.join(config.publicDir, 'suporte.html'), 'no-store')) {
        log('erro', `A tela de suporte remoto não está instalada: falta ${path.join(config.publicDir, 'suporte.html')}.`);
        H.paginaErro(res, 500, 'Tela não instalada', 'O arquivo da tela de suporte remoto não foi encontrado no servidor. Reinstale o DG Claw Web.');
      }
      return undefined;
    }

    const pa = /^\/a\/([^/]+)\/?$/.exec(p);
    if (pa && (m === 'GET' || m === 'HEAD')) {
      if (!sessao) return semSessaoPagina(req, res, url);
      if (falhaDoRegistro(req, res, false)) return undefined;
      const slug = decodeURIComponent(pa[1]);
      if (!RX_SLUG_ROTA.test(slug) || !registro.obter(slug)) {
        return H.paginaErro(res, 404, 'Agente não encontrado', `Não existe agente chamado "${H.escapaHtml(slug.slice(0, 40))}". Volte ao início para ver a lista.`);
      }
      // Colaborador: a fileira de troca de agente (#trocaBaixo) nem é enviada. Ele só tem este agente.
      if (ehColab(sessao) && servirConversaColab(res, m)) return undefined;
      if (!servirArquivo(req, res, path.join(config.publicDir, 'conversa.html'), 'no-store')) {
        log('erro', `A tela da conversa não está instalada: falta ${path.join(config.publicDir, 'conversa.html')}.`);
        H.paginaErro(res, 500, 'Tela não instalada', 'O arquivo da tela da conversa não foi encontrado no servidor. Reinstale o DG Claw Web.');
      }
      return undefined;
    }

    if ((p === '/logs' || p === '/logs/') && (m === 'GET' || m === 'HEAD')) {
      if (!sessao) return semSessaoPagina(req, res, url);
      if (!logsAutorizado(sessao)) return H.paginaErro(res, 403, 'Acesso não liberado', 'Os logs dos agentes são só do dono do DG Claw, pela tela Logs do Admin.');
      if (!servirArquivo(req, res, path.join(config.publicDir, 'logs.html'), 'no-store')) {
        log('erro', `A tela de logs não está instalada: falta ${path.join(config.publicDir, 'logs.html')}.`);
        H.paginaErro(res, 500, 'Tela não instalada', 'O arquivo da tela de logs não foi encontrado no servidor. Reinstale o DG Claw Web.');
      }
      return undefined;
    }

    if ((p === '/seguranca' || p === '/seguranca/') && (m === 'GET' || m === 'HEAD')) {
      if (!sessao) return semSessaoPagina(req, res, url);
      if (!servirArquivo(req, res, path.join(config.publicDir, 'seguranca.html'), 'no-store')) {
        log('erro', `A tela de segurança não está instalada: falta ${path.join(config.publicDir, 'seguranca.html')}.`);
        H.paginaErro(res, 500, 'Tela não instalada', 'O arquivo da tela de segurança não foi encontrado no servidor. Reinstale o DG Claw Web.');
      }
      return undefined;
    }

    if ((p === '/anonimizar' || p === '/anonimizar/') && (m === 'GET' || m === 'HEAD')) {
      if (!sessao) return semSessaoPagina(req, res, url);
      if (!servirArquivo(req, res, path.join(config.publicDir, 'anonimizar.html'), 'no-store')) {
        log('erro', `A tela de anonimizar não está instalada: falta ${path.join(config.publicDir, 'anonimizar.html')}.`);
        H.paginaErro(res, 500, 'Tela não instalada', 'O arquivo da tela de anonimizar documentos não foi encontrado no servidor. Reinstale o DG Claw Web.');
      }
      return undefined;
    }

    if ((p === '/conectar' || p === '/conectar/') && (m === 'GET' || m === 'HEAD')) {
      if (!sessao) return semSessaoPagina(req, res, url);
      if (!servirArquivo(req, res, path.join(config.publicDir, 'conectar.html'), 'no-store')) {
        log('erro', `A tela de conectar conta não está instalada: falta ${path.join(config.publicDir, 'conectar.html')}.`);
        H.paginaErro(res, 500, 'Tela não instalada', 'O arquivo da tela de conectar conta não foi encontrado no servidor. Reinstale o DG Claw Web.');
      }
      return undefined;
    }

    if ((p === '/mesa' || p === '/mesa/') && (m === 'GET' || m === 'HEAD')) {
      if (!sessao) return semSessaoPagina(req, res, url);
      if (!servirArquivo(req, res, path.join(config.publicDir, 'mesa.html'), 'no-store')) {
        log('erro', `A tela da Mesa não está instalada: falta ${path.join(config.publicDir, 'mesa.html')}.`);
        H.paginaErro(res, 500, 'Tela não instalada', 'O arquivo da tela da Mesa de tarefas não foi encontrado no servidor. Reinstale o DG Claw Web.');
      }
      return undefined;
    }

    if ((p === '/manual' || p.startsWith('/manual/')) && (m === 'GET' || m === 'HEAD')) {
      if (!sessao) return semSessaoPagina(req, res, url);
      if (!/^\/manual\/?$|^\/manual\/(?:[a-z0-9-]+|README)\/?$/.test(p)) {
        return H.paginaErro(res, 404, 'Página do manual não encontrada', 'Esse endereço não existe no manual. Abra /manual para ver a lista de páginas.');
      }
      if (!servirArquivo(req, res, path.join(config.publicDir, 'manual.html'), 'no-store')) {
        log('erro', `A tela do Manual não está instalada: falta ${path.join(config.publicDir, 'manual.html')}.`);
        H.paginaErro(res, 500, 'Tela não instalada', 'O arquivo da tela do Manual não foi encontrado no servidor. Reinstale o DG Claw Web.');
      }
      return undefined;
    }

    if (m === 'GET' || m === 'HEAD') {
      const arq = arquivoPublico(p);
      if (arq) {
        const ehHtml = arq.endsWith('.html');
        const livre = ['login.html', 'primeiro-acesso.html'].includes(path.basename(arq));
        if (ehHtml && !livre && !sessao) return semSessaoPagina(req, res, url);
        if (ESTATICO_COM_CORS.test(p)) res.setHeader('Access-Control-Allow-Origin', CORS_PUBLICO);
        if (servirArquivo(req, res, arq)) return undefined;
      }
      return H.paginaErro(res, 404, 'Página não encontrada', 'Esse endereço não existe neste servidor.');
    }
    return H.erroJson(res, 405, `Não existe ${m} ${p}.`);
  }

  const servidor = http.createServer((req, res) => {
    tratar(req, res).catch((e) => {
      log('erro', `Erro inesperado em ${req.method} ${semToken(String(req.url).split('?')[0])}: ${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e}`);
      if (!res.headersSent) H.erroJson(res, 500, 'Erro interno do servidor. O detalhe foi registrado no log; tente de novo e, se repetir, avise quem instalou.');
      else res.destroy();
    });
  });

  servidor.on('upgrade', (req, socket, head) => {
    try {
      const nega = (status, motivo) => { socket.write(`HTTP/1.1 ${status} Recusado\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${motivo}`); socket.destroy(); };
      // Painel isolado: o token do caminho faz o papel do cookie (a origem do iframe é opaca: Origin null ou nenhuma).
      let sessaoPv = null;
      if (String(req.url).startsWith('/pv/')) {
        const r = resolverPv(req);
        if (!r.pv) return nega(r.status, r.motivo);
        req.dgPv = r.pv; sessaoPv = r.sessao;
        // O WebSocket não leva cabeçalho: no lugar do segredo de API entra um bilhete de uso único (30 s), amarrado a agente,
        // instância, sessão e caminho, na query. O Web o consome aqui e o retira antes de repassar o pedido ao painel.
        const busca = r.pv.url.indexOf('?') === -1 ? '' : r.pv.url.slice(r.pv.url.indexOf('?'));
        const bilheteWs = (/(?:^\?|&)dgbilhete=([A-Za-z0-9_-]{1,80})(?:&|$)/.exec(busca) || [])[1];
        const c = bilhetes.consumir('ws', bilheteWs, { slug: r.pv.slug, instancia: r.pv.instancia, id: r.pv.id, caminho: OPS_PAINEL.normaliza(r.pv.resto) });
        if (!c.ok) {
          log('aviso', `WebSocket do painel isolado de ${r.pv.slug} recusado: ${c.motivo}`);
          return nega(401, `O WebSocket do painel precisa de um bilhete de uso único (${c.motivo}) Peça um novo pela própria página do painel.`);
        }
        const semBilhete = busca.replace(/([?&])dgbilhete=[^&]*&?/, '$1').replace(/[?&]$/, '');
        req.url = r.pv.caminho + semBilhete;
      }
      const url = new URL(req.url, 'http://local');
      const pp = /^\/p\/([^/]+)(\/.*)?$/.exec(url.pathname);
      const sessao = sessaoPv || auth.sessaoDoPedido(req);
      if (!pp) return nega(404, 'Só o painel (/p/<agente>/) aceita WebSocket.');
      if (!sessao) return nega(401, 'Você precisa entrar antes.');
      if (!sessao.via && cadeado.travada(req, sessao)) return nega(423, 'A tela está travada por falta de uso. Destrave com o Face ID ou entre com a senha.');
      const veredito = escopo.websocketLiberado(sessao, url.pathname, req.url);
      if (!veredito.ok) {
        log('aviso', `WebSocket em ${url.pathname.slice(0, 120)} recusado para o colaborador ${sessao.usuario}: ${veredito.motivo}`);
        return nega(403, veredito.motivo);
      }
      if (!(req.dgPv ? origemPvOk(req) : origemOk(req))) {
        log('aviso', `WebSocket em ${url.pathname} recusado: Origin ${String(req.headers.origin || '(sem Origin)').slice(0, 80)} não é a deste Web.`);
        return nega(403, 'Origem não permitida.');
      }
      const quem = quemDoProxy(sessao, req);
      if (!sessao.via) quem.sessaoHash = req.dgPv ? auth.hashPorIdPainel(req.dgPv.id) : auth.hashDaSessao(req);
      if (req.dgPv) {
        // Por /pv/ o dono também entra na revalidação (a cada 30 s): logout, troca de senha, sessão que expira, o prazo do token ou o cadeado (Face ID) fecham o socket.
        quem.valeAinda = () => pvAindaVale(req, sessao);
      } else if (quem.colaborador_id) {
        // A conferência repete o login do upgrade: o proxy a chama a cada 30 s e fecha o socket quando a sessão cai.
        quem.valeAinda = () => { const s2 = auth.sessaoDoPedido(req); return !!s2 && s2.papel === 'colaborador' && s2.colaborador_id === quem.colaborador_id && s2.senha_versao === sessao.senha_versao && !cadeado.travada(req, sessao); };
      } else if (!sessao.via) {
        // Dono: entra na conferência mesmo sem Face ID ligado agora (ele pode ligar com a Tela já aberta), e a sessão encerrada por fora
        // (aparelho removido, saída) também fecha a conexão; o proxy repete a conferência antes do 101 chegar ao navegador. travada() usa o
        // registro da sessão no servidor (exige), não o cookie deste req, e devolve falso enquanto a sessão não foi presa a um aparelho.
        // A Tela aberta antes de travar cai na próxima conferência do proxy (até 30 s).
        quem.valeAinda = () => !!auth.sessaoDoPedido(req) && !cadeado.travada(req, sessao);
      }
      return proxy.upgrade(req, socket, head, pp[1], sessao.usuario, quem);
    } catch (e) {
      log('erro', `Falha no upgrade de ${semToken(String(req.url).split('?')[0])}: ${e.message}`);
      socket.destroy();
      return undefined;
    }
  });

  // ── socket de administração do host ──────────────────────────────────────────
  // O comando `dgclaw colaborador` (root, no servidor) fala com o Web por um socket Unix em <dataDir>/admin.sock
  // (pasta 0700, socket 0600). Só atende /api/v1/colaboradores*; a sessão é a do dono, sem cookie. Quem chega por ele já
  // é root no servidor, e nenhum agente, caixa ou colaborador consegue abrir esse arquivo.
  const caminhoSocketAdmin = path.join(config.dataDir, 'admin.sock');
  const sessaoDoHost = () => ({ usuario: auth.usuario, via: 'host', papel: 'dono' });
  const servidorAdmin = http.createServer(async (req, res) => {
    try {
      let url;
      try { url = new URL(req.url, 'http://local'); } catch (_) { return H.erroJson(res, 400, 'Não entendi o endereço pedido.'); }
      const p = url.pathname;
      if (p !== '/api/v1/colaboradores' && !p.startsWith('/api/v1/colaboradores/')) {
        return H.erroJson(res, 404, `Este canal do servidor só atende /api/v1/colaboradores (recebi ${req.method} ${p.slice(0, 120)}). As outras rotas são do painel, no navegador.`);
      }
      if (falhaDoRegistro(req, res, true)) return undefined;
      if (await colabRotas.tratar(req, res, url, sessaoDoHost())) return undefined;
      return H.erroJson(res, 404, `Não existe ${req.method} ${p}.`);
    } catch (e) {
      log('erro', `Socket de administração: ${req.method} ${String(req.url).slice(0, 120)} falhou: ${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e}`);
      if (!res.headersSent) return H.erroJson(res, 500, 'Erro interno do servidor. O detalhe foi registrado no log do Web.');
      res.destroy();
      return undefined;
    }
  });

  /** Abre o socket. Nunca derruba o Web: se não der, o comando `dgclaw colaborador` diz que o Web não responde e o log diz por quê. */
  function abreSocketAdmin() {
    return new Promise((resolve) => {
      const falhou = (motivo) => { log('erro', `Não abri o socket de administração ${caminhoSocketAdmin} (${motivo}). O Web segue funcionando, mas o comando "dgclaw colaborador" não vai conseguir falar com ele até isso ser resolvido. Confira a permissão da pasta ${config.dataDir} e o tamanho do caminho (o limite de um socket Unix é de uns 100 caracteres).`); resolve(false); };
      try {
        let st = null;
        try { st = fs.lstatSync(caminhoSocketAdmin); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        if (st) {
          if (!st.isSocket()) return falhou('já existe um arquivo que não é um socket nesse caminho e eu não o apaguei');
          fs.unlinkSync(caminhoSocketAdmin);
        }
      } catch (e) { return falhou(e.code || e.message); }
      servidorAdmin.once('error', (e) => falhou(e.code || e.message));
      try {
        servidorAdmin.listen(caminhoSocketAdmin, () => {
          try { fs.chmodSync(caminhoSocketAdmin, 0o600); } catch (e) { servidorAdmin.close(); return falhou(`não consegui pôr permissão 600: ${e.code || e.message}`); }
          log('info', `Socket de administração do host em ${caminhoSocketAdmin}.`);
          return resolve(true);
        });
      } catch (e) { falhou(e.code || e.message); }
    });
  }

  return {
    servidor, servidorAdmin, caminhoSocketAdmin, config, registro, auth, bilhetes, colaboradores, cadeado, contaColab, proxy, midia, conversa, anonimizar, filtroAnon, log, caixa, push, lembretes, avisos, chavesApi, diagnostico, estados, vigiaAtencao, vigiaSaudeRetida, prefsAtencao, integracoesVigia,
    ouvir(porta, host) {
      return new Promise((resolve, reject) => {
        servidor.once('error', reject);
        servidor.listen(porta == null ? config.porta : porta, host || config.host, () => {
          servidor.off('error', reject);
          caixa.iniciar();
          lembretes.iniciar();
          avisos.iniciar();
          vigiaAtencao.iniciar();
          vigiaSaudeRetida.iniciar();
          integracoesVigia.iniciar();
          if (vigiaYoutube) vigiaYoutube.iniciar();
          if (opcoes.semSocketAdmin) return resolve(servidor.address());
          return abreSocketAdmin().then(() => resolve(servidor.address()));
        });
      });
    },
    fechar() { return cadeado.aguardar().catch(() => {}).then(() => new Promise((resolve) => { caixa.parar(); lembretes.parar(); avisos.parar(); vigiaAtencao.parar(); vigiaSaudeRetida.parar(); integracoesVigia.parar(); if (vigiaYoutube) vigiaYoutube.parar(); proxy.fecharTudo(); anonimizar.encerrar(); servidorAdmin.closeAllConnections(); servidorAdmin.close(); servidor.closeAllConnections && servidor.closeAllConnections(); servidor.close(() => resolve()); })); },
  };
}

module.exports = { criarServidor, proximoSeguro, filtraRespostaDaCaixa };

if (require.main === module) {
  const s = criarServidor();
  s.ouvir().then((a) => {
    s.log('info', `DG Claw Web escutando em http://${a.address}:${a.port} (agentes: ${s.config.agentesPath}, dados: ${s.config.dataDir}).`);
  }).catch((e) => {
    s.log('erro', `Não consegui escutar em ${s.config.host}:${s.config.porta} (${e.code || e.message}). Veja se outra coisa usa a porta ou mude DGCLAW_WEB_PORT.`);
    process.exit(1);
  });
  for (const sinal of ['SIGINT', 'SIGTERM']) process.on(sinal, () => { s.fechar().then(() => process.exit(0)); });
}

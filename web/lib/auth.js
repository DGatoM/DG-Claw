'use strict';
// Autenticação do Web: verificação de senha (scrypt), sessões em cookie e limite de tentativas.
// Interface pequena de propósito: verificaSenha, criaSessao, sessaoDoPedido, encerra.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ipDoPedido, redeDoIp, esquemaDoPedido } = require('./http');

const { criarDonos } = require('./donos');
const NOME_COOKIE = 'dgclaw_sessao';
const MAX_N = 2 ** 20;
const TENTATIVAS_MAX = 5;
// Teto de erros por IP somando TODAS as identidades (dono, colaboradores, e-mails que nem existem). Nenhum acerto
// zera este contador, só o tempo: sem isso, quem tem um login de colaborador válido o usaria para limpar as
// tentativas e chutar a senha do dono sem parar.
const TENTATIVAS_MAX_POR_IP = 20;
// Teto de erros por CONTA somando todos os IPs: sem ele, quem tem muitos IPs chuta a mesma senha sem parar.
// IP de onde a conta já entrou com a senha certa não é barrado por este teto (só pelos de IP), para que ninguém
// de fora consiga trancar o dono errando de propósito.
const TENTATIVAS_MAX_POR_CONTA = 10;
const JANELA_MS = 15 * 60 * 1000;
const IP_CONHECIDO_MS = 30 * 24 * 60 * 60 * 1000;
const IPS_CONHECIDOS_MAX = 50; // por conta; passou disso, sai o que entrou há mais tempo
const VARRER_A_CADA_MS = 60 * 1000; // por tempo, não por tentativa: num ataque grande a limpeza não pode virar o peso
// Com a conta em pausa, o cadastro é relido no máximo RELEITURAS_MAX vezes a cada RELER_CONTA_MS, venha o pedido de onde vier.
const RELER_CONTA_MS = 2000;
const RELEITURAS_MAX = 3;
const MAX_SESSOES = 200;
const MAX_SESSOES_POR_COLABORADOR = 10;
// scrypt com N alto pode usar centenas de MB por chamada: no máximo 2 contas ao mesmo tempo,
// para uma enxurrada de POST /login não derrubar a máquina por falta de memória.
const SCRYPT_SIMULTANEOS = 2;
const SCRYPT_NOVO = { N: 16384, r: 8, p: 1 }; // igual ao panel/lib/auth.js

const sha256 = (v) => crypto.createHash('sha256').update(v).digest();
const sha256hex = (v) => crypto.createHash('sha256').update(v).digest('hex');

function comparaTempoConstante(a, b) {
  // sha256 dos dois lados dá sempre 32 bytes: a comparação não depende do tamanho do texto
  return crypto.timingSafeEqual(sha256(String(a)), sha256(String(b)));
}

/** Usuário do dono para comparar: sem espaços nas pontas e sem diferença de maiúscula (teclado de celular, preenchimento automático). */
const normalizaUsuario = (v) => String(v == null ? '' : v).trim().toLowerCase();
const mesmoUsuario = (a, b) => comparaTempoConstante(normalizaUsuario(a), normalizaUsuario(b));

function b64urlParaBuffer(s) { return Buffer.from(String(s), 'base64url'); }

/** Lê "scrypt$N$r$p$sal$hash". Devolve { N, r, p, sal, hash } ou { erro }. */
function parseHash(texto) {
  if (!texto) return { erro: 'não há hash de senha configurado' };
  const partes = String(texto).trim().split('$');
  if (partes.length !== 6 || partes[0] !== 'scrypt') return { erro: 'o hash não está no formato scrypt$N$r$p$sal$hash' };
  const N = Number(partes[1]); const r = Number(partes[2]); const p = Number(partes[3]);
  if (!Number.isInteger(N) || N < 2 || (N & (N - 1)) !== 0) return { erro: 'o N do hash precisa ser uma potência de 2' };
  if (N > MAX_N) return { erro: `o N do hash (${N}) passa do limite aceito (${MAX_N})` };
  if (!Number.isInteger(r) || r < 1 || r > 32) return { erro: 'o r do hash precisa estar entre 1 e 32' };
  if (!Number.isInteger(p) || p < 1 || p > 16) return { erro: 'o p do hash precisa estar entre 1 e 16' };
  const sal = b64urlParaBuffer(partes[4]);
  const hash = b64urlParaBuffer(partes[5]);
  if (sal.length < 8) return { erro: 'o sal do hash é curto demais' };
  if (hash.length < 16 || hash.length > 128) return { erro: 'o tamanho do hash esperado é inválido' };
  return { N, r, p, sal, hash };
}

function scrypt(senha, h) {
  return new Promise((resolve, reject) => {
    const maxmem = 128 * h.r * (h.N + h.p + 2) * 2 + (1 << 20);
    crypto.scrypt(String(senha).normalize('NFKC'), h.sal, h.hash.length, { N: h.N, r: h.r, p: h.p, maxmem }, (e, k) => (e ? reject(e) : resolve(k)));
  });
}

/** Hash fictício, gerado uma vez: login de e-mail que não existe gasta o mesmo scrypt de um que existe. */
let hashFicticioCache = null;
function hashFicticio() {
  if (hashFicticioCache) return hashFicticioCache;
  const sal = crypto.randomBytes(16);
  const k = crypto.scryptSync('senha-que-ninguem-tem', sal, 32, { N: SCRYPT_NOVO.N, r: SCRYPT_NOVO.r, p: SCRYPT_NOVO.p, maxmem: 64 * 1024 * 1024 });
  const partes = ['scrypt', SCRYPT_NOVO.N, SCRYPT_NOVO.r, SCRYPT_NOVO.p, sal.toString('base64url'), k.toString('base64url')];
  hashFicticioCache = parseHash(partes.join('$'));
  return hashFicticioCache;
}

/**
 * Cria o módulo de autenticação.
 * config: { env, dataDir, sessaoDias, proxiesConfiaveis }; log; agora (relógio injetável).
 */
function criarAuth({ config, log, agora, colaboradores: colabsInicial }) {
  let colaboradores = colabsInicial || null; // ligado depois por ligarColaboradores (o módulo precisa do gerarHash, que é daqui)
  let instanciaAtual = null;
  let aoCriar = null; // gancho do cadeado (Face ID): avisa que uma sessão nasceu com senha
  let antesDeCriar = null; // gancho do cadeado: campos que entram no registro da sessão NA MESMA escrita que a cria
  const MOTIVO_INSTANCIA = 'Este convite era de um agente que foi removido. Peça um convite novo ao dono.';
  /** O convite guarda a instância do agente; se o agente foi removido e recriado com o mesmo nome, ele não vale. */
  // Sem exceção: convite sem instância, instância atual ilegível ou módulo não ligado também NEGAM.
  const instanciaMudou = (c) => {
    if (!c) return false;
    const atual = instanciaAtual ? instanciaAtual(c.agente) : null;
    return !c.instancia || !atual || c.instancia !== atual;
  };

  const relogio = agora || (() => Date.now());
  const usuario = String(config.env.DGCLAW_PANEL_USER || '').trim();
  const donos = criarDonos(config.dataDir, usuario, parseHash);
  const marcaDono = conta => sha256hex(conta.id + '\n' + conta.hash);
  const hashInicial = String(config.env.DGCLAW_PANEL_PASSWORD_HASH || '').trim();
  // "sem senha ainda": o usuário existe e o hash está vazio (instalação sem senha, esperando o primeiro acesso).
  let semSenha = !!usuario && !hashInicial;
  let hashAtual = hashInicial;
  let parsed = parseHash(hashInicial);
  let trancado = !usuario || !!parsed.erro;
  let motivoTrancado = null;
  function calculaMotivo() {
    if (!trancado) return null;
    if (!usuario) return 'Falta o usuário do painel (DGCLAW_PANEL_USER).';
    if (semSenha) return 'Ainda não há senha cadastrada. Use o link de primeiro acesso.';
    return `O hash da senha não vale: ${parsed.erro}.`;
  }
  if (trancado) {
    motivoTrancado = calculaMotivo();
    if (semSenha) {
      log('info', 'Painel sem senha ainda: aguardando o primeiro acesso pelo link (sudo dgclaw primeiro-acesso gera outro).');
    } else {
      log('aviso', `Login TRANCADO: ${motivoTrancado} Rode o gerador de hash do instalador e coloque DGCLAW_PANEL_USER e DGCLAW_PANEL_PASSWORD_HASH no web.env. Ninguém consegue entrar até lá.`);
    }
  }

  // ── sessões (no disco só o sha256 do token) ──────────────────────────────
  const arquivo = path.join(config.dataDir, 'sessoes.json');
  let sessoes = new Map(); // sha256hex -> { usuario, criada, expira, marca }
  // "Marca" da credencial: sha256 de usuário + hash da senha. Cada sessão carrega a marca de quando nasceu,
  // então trocar a senha ou o usuário derruba as sessões antigas. O hash em si nunca vai para o disco.
  const marcaAtual = () => sha256hex(`${usuario}\n${hashAtual}`);
  function marcaConfere(s) {
    let marca = marcaAtual();
    if (s.dono_id) {
      const conta = donos.obter(s.usuario);
      if (!conta || conta.id !== s.dono_id) return false;
      marca = marcaDono(conta);
    } else if (s.papel !== 'colaborador' && !donos.principalAtivo) return false;
    return s.marca === marca;
  }
  function carrega() {
    try {
      const j = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
      let descartadas = 0;
      for (const [k, v] of Object.entries(j.sessoes || {})) {
        if (!v || !(v.expira > relogio())) continue;
        if (!marcaConfere(v)) { descartadas++; continue; }
        sessoes.set(k, v);
      }
      if (descartadas) {
        log('info', `${descartadas} sessão(ões) do painel descartada(s): a senha ou o usuário do painel mudou (ou a sessão é de uma versão antiga, sem a marca da senha); quem estava logado precisa entrar de novo.`);
        salva();
      }
    } catch (e) {
      if (e.code !== 'ENOENT') log('aviso', `Não li as sessões salvas em ${arquivo} (${e.code || e.message}). Começo sem sessões; quem estava logado precisa entrar de novo.`);
    }
  }
  /** Grava as sessões. Devolve se deu certo (quem precisa da garantia, como a marca do cadeado, confere). */
  function salva() {
    try {
      const tmp = `${arquivo}.${process.pid}.tmp`;
      // `cadeado_pendente` (marca só na memória) nunca vai para o arquivo: ele só tem marca que de fato foi gravada.
      const saida = {};
      for (const [k, v] of sessoes) { if (v.cadeado_pendente) { const { cadeado_pendente, ...resto } = v; saida[k] = resto; } else saida[k] = v; }
      fs.writeFileSync(tmp, JSON.stringify({ versao: 1, sessoes: saida }), { mode: 0o600 });
      fs.renameSync(tmp, arquivo);
      for (const v of sessoes.values()) delete v.cadeado_pendente; // gravou tudo: o que estava pendente agora é de verdade
      return true;
    } catch (e) {
      log('erro', `Não consegui gravar as sessões em ${arquivo} (${e.code || e.message}). O login continua valendo até o próximo restart; confira a permissão de ${config.dataDir}.`);
      return false;
    }
  }
  function limpaExpiradas() {
    const t = relogio();
    for (const [k, v] of sessoes) if (v.expira <= t) sessoes.delete(k);
  }
  /** Abre vaga para a sessão do dono: derruba a mais antiga de colaborador e, só se não houver nenhuma, a mais antiga do dono. */
  function abreVagaParaODono() {
    while (sessoes.size >= MAX_SESSOES) {
      let alvo = null;
      for (const [k, v] of sessoes) { if (v.papel === 'colaborador') { alvo = k; break; } }
      sessoes.delete(alvo !== null ? alvo : sessoes.keys().next().value);
    }
  }
  carrega();

  /** Sessão que existe, não venceu e cuja senha ainda é a mesma (sem efeito colateral). */
  function registroValido(hash) {
    const s = sessoes.get(hash);
    return s && !s.origemEmpresa && s.expira > relogio() && marcaConfere(s) ? s : null;
  }
  /** O token da sessão deste pedido. Um subdomínio consegue plantar outro cookie com o mesmo nome (cookie tossing):
      havendo vários, vale a sessão válida do dono, depois a primeira válida, depois o primeiro que veio. */
  function tokenDoPedido(req) {
    const todos = [];
    for (const par of String(req.headers.cookie || '').split(';')) {
      const i = par.indexOf('=');
      if (i < 0 || par.slice(0, i).trim() !== NOME_COOKIE) continue;
      const v = par.slice(i + 1).trim();
      if (v && v.length <= 200) todos.push(v);
    }
    if (todos.length < 2) return todos[0];
    const validos = todos.map((t) => [t, registroValido(sha256hex(t))]).filter(([, s]) => s);
    const dono = validos.find(([, s]) => s.papel !== 'colaborador');
    return (dono || validos[0] || [todos[0]])[0];
  }

  // ── limite de tentativas ─────────────────────────────────────────────────
  // Três contadores: (identidade, IP), que o acerto da PRÓPRIA identidade zera; IP com todas as identidades juntas
  // (ver TENTATIVAS_MAX_POR_IP); e identidade somando todos os IPs (ver TENTATIVAS_MAX_POR_CONTA). Nenhum acerto
  // zera os dois últimos. A tentativa entra nos três ANTES do scrypt (senão pedidos paralelos passam do teto) e
  // sai se a senha estiver certa ou se der erro interno.
  // "marca" é o hash da senha da conta: trocada a senha, por qualquer caminho, o contador da conta e os IPs
  // conhecidos dela deixam de valer. Conta que não existe usa marca vazia e é barrada igual.
  const falhasIdentidade = new Map(); // `${identidade}\n${ip}` -> [tentativa]
  const falhasIp = new Map(); // ip -> [tentativa]
  const falhasConta = new Map(); // identidade -> { marca, lista: [tentativa], avisadoEm }
  const conhecidos = new Map(); // identidade -> Map(ip -> { marca, expira })
  let scryptEmCurso = 0;
  let varridoEm = 0;
  const recentes = (lista) => { const t = relogio(); return lista.filter((x) => t - x.t < JANELA_MS); };
  function janelaDe(mapa, chave) {
    const lista = recentes(mapa.get(chave) || []);
    if (lista.length) mapa.set(chave, lista); else mapa.delete(chave);
    return lista;
  }
  function contaDe(identidade, marca) {
    const c = falhasConta.get(identidade);
    if (!c) return null;
    c.lista = c.marca === marca ? recentes(c.lista) : [];
    if (c.lista.length) return c;
    falhasConta.delete(identidade);
    return null;
  }
  function ipConhecido(identidade, ip, marca) {
    const r = conhecidos.get(identidade)?.get(ip);
    return !!r && r.marca === marca && r.expira > relogio();
  }
  function marcaIpConhecido(identidade, ip, marca) {
    if (!conhecidos.has(identidade)) conhecidos.set(identidade, new Map());
    const ips = conhecidos.get(identidade);
    ips.delete(ip); // volta para o fim da fila: o Map guarda a ordem de entrada
    ips.set(ip, { marca, expira: relogio() + IP_CONHECIDO_MS });
    if (ips.size > IPS_CONHECIDOS_MAX) ips.delete(ips.keys().next().value);
  }
  /** Só o que já venceu sai: descartar entrada válida deixaria uma enxurrada apagar o contador da vítima. */
  function varre() {
    for (const k of [...falhasIdentidade.keys()]) janelaDe(falhasIdentidade, k);
    for (const k of [...falhasIp.keys()]) janelaDe(falhasIp, k);
    for (const [k, c] of falhasConta) contaDe(k, c.marca);
    for (const [k, ips] of conhecidos) {
      for (const [ip, r] of ips) if (r.expira <= relogio()) ips.delete(ip);
      if (!ips.size) conhecidos.delete(k);
    }
  }
  const chaveIdentidade = (identidade, ip) => `${identidade}\n${ip}`;
  // A troca de senha de quem já entrou tem o próprio contador por IP: erro de login de outra pessoa da mesma rede não a impede.
  const chaveIp = (identidade, ip) => (identidade.startsWith('troca:') ? `troca:${ip}` : ip);
  /** Segundos até a lista voltar a ficar abaixo do teto. */
  function segundosAte(lista, teto) {
    const erradas = lista.filter((x) => x.confirmada);
    if (erradas.length < teto) return 2; // só completou com senha ainda em conferência: a vaga pode voltar já
    return Math.max(1, Math.ceil((erradas[erradas.length - teto].t + JANELA_MS - relogio()) / 1000));
  }
  /** O teto por conta barra este IP? `marca` é a senha que vale para a conta (ver acima). Devolve segundos ou 0. */
  function esperaDaConta(identidade, ip, marca) {
    const conta = contaDe(identidade, marca);
    if (!conta || conta.lista.length < TENTATIVAS_MAX_POR_CONTA) return 0;
    return ipConhecido(identidade, ip, marca) ? 0 : segundosAte(conta.lista, TENTATIVAS_MAX_POR_CONTA);
  }
  /** Por que a conta está em pausa. Teto completado só por senha ainda em conferência não é ataque: a espera é curta. */
  function motivoDaConta(identidade) {
    const c = falhasConta.get(identidade);
    if (!c || c.lista.filter((x) => x.confirmada).length < TENTATIVAS_MAX_POR_CONTA) return 'conferencia';
    return identidade.startsWith('troca:') ? 'troca' : 'conta';
  }
  /** Só os limites por IP, sem procurar a conta: o cadastro lê o disco, e isto roda a cada pedido de um ataque. */
  function bloqueioDoIp(identidade, ip) {
    let espera = 0;
    const da = janelaDe(falhasIdentidade, chaveIdentidade(identidade, ip));
    if (da.length >= TENTATIVAS_MAX) espera = segundosAte(da, TENTATIVAS_MAX);
    const doIp = janelaDe(falhasIp, chaveIp(identidade, ip));
    if (doIp.length >= TENTATIVAS_MAX_POR_IP) espera = Math.max(espera, segundosAte(doIp, TENTATIVAS_MAX_POR_IP));
    if (!espera) return { bloqueado: false, retryAfter: 0 };
    const confirmadas = (lista) => lista.filter((x) => x.confirmada).length;
    const ataque = confirmadas(da) >= TENTATIVAS_MAX || confirmadas(doIp) >= TENTATIVAS_MAX_POR_IP;
    // O prazo anunciado também cobre a pausa da conta, pela marca que já está na memória.
    const c = falhasConta.get(identidade);
    if (c) espera = Math.max(espera, esperaDaConta(identidade, ip, c.marca));
    return { bloqueado: true, retryAfter: espera, motivo: ataque || espera > 2 ? 'ip' : 'conferencia' };
  }
  /** Devolve { bloqueado, retryAfter (segundos), motivo: 'conta' | 'troca' | 'conferencia' | 'ip' } para esta identidade neste IP. */
  function bloqueioLogin(identidade, ip, marca) {
    const b = bloqueioDoIp(identidade, ip);
    if (b.bloqueado) return b;
    const espera = esperaDaConta(identidade, ip, marca);
    return espera ? { bloqueado: true, retryAfter: espera, motivo: motivoDaConta(identidade) } : b;
  }
  function recusaPorLimite(b) {
    if (b.motivo === 'conferencia') {
      return { ok: false, limite: true, motivo: b.motivo, retryAfter: b.retryAfter, erro: 'Muitas tentativas ao mesmo tempo. Tente de novo em alguns segundos.' };
    }
    const min = Math.ceil(b.retryAfter / 60);
    const erro = b.motivo === 'troca'
      ? `Por segurança, a troca de senha está pausada: a senha atual foi digitada errada muitas vezes. Volta em ${min} min.`
      : b.motivo === 'conta'
      ? `Por segurança, o login desta conta está pausado: foram muitas senhas erradas para ela em pouco tempo. Volta em ${min} min. Se não foi você, ninguém entrou por causa disso. Se as tentativas continuarem, a pausa pode se repetir.`
      : `Muitas tentativas erradas. Tente de novo em ${min} min.`;
    return { ok: false, limite: true, motivo: b.motivo, retryAfter: b.retryAfter, erro };
  }
  /** Linha estável para monitoramento, uma vez por janela. Só o tipo da conta: nunca usuário, e-mail ou senha. */
  function avisaBloqueioDaConta(identidade) {
    const c = falhasConta.get(identidade);
    if (!c || (c.avisadoEm !== undefined && relogio() - c.avisadoEm < JANELA_MS)) return;
    const erradas = recentes(c.lista).filter((x) => x.confirmada);
    if (erradas.length < TENTATIVAS_MAX_POR_CONTA) return;
    c.avisadoEm = relogio();
    const evento = identidade.startsWith('troca:') ? 'troca-de-senha-bloqueada' : 'login-bloqueado-por-conta';
    const tipo = identidade.startsWith('colaborador:') ? 'colaborador' : 'dono';
    log('aviso', `[seguranca] ${evento} conta=${tipo} falhas=${erradas.length} ips=${new Set(erradas.map((x) => x.ip)).size} janela_min=${JANELA_MS / 60000}`);
  }
  /** Conta a tentativa já. Devolve { errou(), devolve() }: um dos dois é chamado depois do scrypt. */
  function reservaTentativa(identidade, ip, marca) {
    if (!ip) return { errou() {}, devolve() {} };
    if (relogio() - varridoEm >= VARRER_A_CADA_MS) { varridoEm = relogio(); varre(); }
    const tentativa = { t: relogio(), ip, confirmada: false };
    const k = chaveIdentidade(identidade, ip);
    falhasIdentidade.set(k, [...janelaDe(falhasIdentidade, k), tentativa]);
    const kIp = chaveIp(identidade, ip);
    falhasIp.set(kIp, [...janelaDe(falhasIp, kIp), tentativa]);
    const conta = contaDe(identidade, marca) || { marca, lista: [] };
    conta.lista.push(tentativa);
    falhasConta.set(identidade, conta);
    const tira = (mapa, chave) => {
      const lista = (mapa.get(chave) || []).filter((x) => x !== tentativa);
      if (lista.length) mapa.set(chave, lista); else mapa.delete(chave);
    };
    return {
      errou() { tentativa.confirmada = true; avisaBloqueioDaConta(identidade); },
      devolve() {
        tira(falhasIdentidade, k);
        tira(falhasIp, kIp);
        const c = falhasConta.get(identidade);
        if (c) c.lista = c.lista.filter((x) => x !== tentativa);
        if (c && !c.lista.length) falhasConta.delete(identidade);
      },
    };
  }
  /** Acerto: tira só os erros já confirmados desta identidade neste IP. Tentativa ainda em conferência fica (senão o
      erro dela sumiria da conta), e os contadores do IP inteiro e da conta continuam contando. */
  function limpaFalhasDe(identidade, ip) {
    const k = chaveIdentidade(identidade, ip);
    const lista = (falhasIdentidade.get(k) || []).filter((x) => !x.confirmada);
    if (lista.length) falhasIdentidade.set(k, lista); else falhasIdentidade.delete(k);
  }
  const IDENT_DONO = 'dono';
  // Troca de senha de quem já está logado: contadores separados e nenhum IP conhecido. Quem erra de fora, no login, não impede
  // o dono de trocar a senha; e quem roubou uma sessão não chuta a senha atual sem fim trocando de IP.
  const identDaTroca = (identidade) => `troca:${identidade}`;
  // Hash do e-mail INTEIRO: chave curta sem cortar o texto, porque dois e-mails na mesma chave se atrapalhariam.
  // Em UTF-16, como o cadastro compara: em UTF-8, caracteres inválidos diferentes virariam o mesmo.
  const identDeColaborador = (email) => `colaborador:${sha256hex(Buffer.from(String(email == null ? '' : email).trim().toLowerCase(), 'utf16le'))}`;

  return {
    get trancado() { return trancado; },
    get motivoTrancado() { return motivoTrancado; },
    get semSenha() { return semSenha; },
    get usuario() { return usuario; },
    NOME_COOKIE, donos, tokenDoPedido,
    /** A sessão com esta chave interna continua válida E é de um dono? */
    donoPorHash(hash) { const s = registroValido(hash); return !!s && s.papel !== 'colaborador'; },
    /** O IP está bloqueado para o login do dono? (a mesma conta que verificaSenha faz) */
    bloqueio(ip) { return bloqueioLogin(IDENT_DONO, redeDoIp(ip), hashAtual); },

    /** Convite reemitido: os erros contra a senha antiga não barram a nova. Os limites por IP continuam. */
    esqueceFalhasDoColaborador(email) { falhasConta.delete(identDeColaborador(email)); },

    /** Troca o hash em memória e destranca. Devolve { ok } ou { ok:false, erro }. */
    definirHash(hashTexto) {
      const novo = parseHash(hashTexto);
      if (novo.erro) return { ok: false, erro: novo.erro };
      parsed = novo; hashAtual = String(hashTexto).trim();
      for (const [k, s] of sessoes) if (!s.dono_id) sessoes.delete(k);
      salva();
      trancado = false; motivoTrancado = null; semSenha = false;
      falhasIdentidade.clear(); falhasIp.clear();
      falhasConta.delete(IDENT_DONO); falhasConta.delete(identDaTroca(IDENT_DONO)); conhecidos.delete(IDENT_DONO);
      return { ok: true };
    },

    /** Gera "scrypt$N$r$p$sal$hash" (mesmo formato e parâmetros do panel/lib/auth.js). Respeita o limite de scrypt simultâneo. */
    async gerarHash(senha) {
      if (scryptEmCurso >= SCRYPT_SIMULTANEOS) { const e = new Error('Muitas senhas sendo processadas ao mesmo tempo. Tente de novo em alguns segundos.'); e.ocupado = true; throw e; }
      const h = Object.assign({}, SCRYPT_NOVO, { sal: crypto.randomBytes(16) });
      h.hash = { length: 32 };
      scryptEmCurso++;
      try {
        const k = await scrypt(senha, h);
        return `scrypt$${h.N}$${h.r}$${h.p}$${h.sal.toString('base64url')}$${k.toString('base64url')}`;
      } finally { scryptEmCurso--; }
    },

    /** Confere usuário e senha. Sempre gasta o scrypt (mesmo com usuário errado). { ok, trancado?, erro? }
        `naTroca` é só para quem JÁ está logado (troca de senha) e usa outro contador por conta (ver identDaTroca).
        A rota de login nunca passa essa opção; os limites por IP continuam valendo. */
    async verificaSenha(usuarioInformado, senha, ipDoCliente, { naTroca = false } = {}) {
      const ip = redeDoIp(ipDoCliente);
      const adicional = donos.obter(usuarioInformado);
      const daConta = adicional ? 'dono:' + adicional.id : IDENT_DONO;
      const identidade = naTroca ? identDaTroca(daConta) : daConta;
      if (!adicional && colaboradores && !mesmoUsuario(usuarioInformado, usuario)) return verificaColaborador(usuarioInformado, senha, ip);
      if (!adicional && trancado) return { ok: false, trancado: true, erro: semSenha ? `O login ainda não tem senha. ${motivoTrancado}` : `O login está trancado: ${motivoTrancado} Rode o gerador de hash do instalador.` };
      // Mesma ordem do colaborador (IP, lotação, conta): ordem diferente daria respostas diferentes, e elas
      // diriam a quem ataca se o usuário existe.
      const doIp = ip ? bloqueioDoIp(identidade, ip) : { bloqueado: false };
      if (doIp.bloqueado) return recusaPorLimite(doIp);
      if (scryptEmCurso >= SCRYPT_SIMULTANEOS) {
        log('aviso', `Login de ${ip || '(sem IP)'} recusado: já há ${scryptEmCurso} senhas sendo conferidas ao mesmo tempo.`);
        return { ok: false, limite: true, retryAfter: 2, erro: 'Muitas tentativas ao mesmo tempo. Tente de novo em alguns segundos.' };
      }
      const marca = adicional ? adicional.hash : hashAtual;
      const b = ip ? bloqueioLogin(identidade, ip, marca) : { bloqueado: false };
      if (b.bloqueado) return recusaPorLimite(b);
      const tentativa = reservaTentativa(identidade, ip, marca);
      const credencial = adicional ? parseHash(adicional.hash) : parsed;
      const hashAntes = hashAtual;
      let calculado;
      scryptEmCurso++;
      try {
        calculado = await scrypt(senha == null ? '' : senha, credencial);
      } catch (e) {
        tentativa.devolve();
        log('erro', `Falha ao calcular o scrypt da senha (${e.message}). Confira N, r e p do hash no web.env.`);
        return { ok: false, erro: 'Não consegui conferir a senha agora. Tente de novo em instantes.' };
      } finally {
        scryptEmCurso--;
      }
      const senhaOk = calculado.length === credencial.hash.length && crypto.timingSafeEqual(calculado, credencial.hash);
      const usuarioOk = adicional ? donos.obter(usuarioInformado) === adicional : donos.principalAtivo && hashAntes === hashAtual && mesmoUsuario(usuarioInformado, usuario);
      if (senhaOk && usuarioOk) {
        tentativa.devolve();
        if (ip) limpaFalhasDe(identidade, ip);
        return adicional ? { ok: true, usuario: adicional.email, papel: 'dono', dono: adicional } : { ok: true, usuario, papel: 'dono' };
      }
      tentativa.errou();
      // `campo` é só para o log do servidor (diz qual dos dois não conferiu); a resposta ao navegador continua genérica.
      return { ok: false, campo: usuarioOk ? 'senha' : 'usuário', erro: 'Usuário ou senha incorretos.' };
    },

    /** Cria a sessão e devolve { token, expira, cabecalho(Set-Cookie) } pronta para o cookie. */
    criaSessao(nomeUsuario, req, colaborador, dono) {
      if (!colaborador && (dono ? donos.obter(nomeUsuario) !== dono : !donos.principalAtivo || !mesmoUsuario(nomeUsuario || usuario, usuario))) {
        throw Object.assign(new Error('A conta de dono mudou. Entre novamente.'), { status: 401 });
      }
      const token = crypto.randomBytes(32).toString('base64url');
      const criada = relogio();
      const expira = criada + config.sessaoDias * 86400 * 1000;
      limpaExpiradas();
      let expiraFinal = expira;
      let hashConferido;
      if (colaborador) {
        // Conferência síncrona logo antes de emitir: se a senha, o convite ou o acesso mudou depois que a senha foi
        // verificada, a sessão não nasce. Enquanto a senha é a temporária, a sessão morre junto com ela.
        const atual = colaboradores ? colaboradores.obter(colaborador.id) : null;
        if (instanciaMudou(atual)) { const e = new Error(MOTIVO_INSTANCIA); e.status = 401; throw e; }
        if (!atual || atual.revogado_em || atual.agente !== colaborador.agente || (atual.senha_versao || 1) !== colaborador.senha_versao || (colaborador.hash && atual.hash !== colaborador.hash)) {
          const e = new Error('O seu acesso mudou (senha trocada, convite novo ou acesso revogado) enquanto você entrava. Entre de novo.');
          e.status = 401;
          throw e;
        }
        hashConferido = atual.hash;
        if (atual.trocar_senha) expiraFinal = Math.min(expira, Number(atual.temporaria_expira));
        // Limite por identidade: a 11ª sessão derruba a mais antiga DELE. Sessão de colaborador nunca tira a de outra pessoa.
        const dele = [...sessoes.entries()].filter(([, v]) => v.colaborador_id === colaborador.id).map(([k]) => k);
        while (dele.length >= MAX_SESSOES_POR_COLABORADOR) sessoes.delete(dele.shift());
        if (sessoes.size >= MAX_SESSOES) {
          const e = new Error('O servidor está com o limite de sessões abertas cheio agora. Tente entrar de novo em alguns minutos ou avise o dono do DG Claw.');
          e.status = 503;
          throw e;
        }
      } else {
        abreVagaParaODono();
      }
      const reg = { usuario: nomeUsuario || usuario, criada, expira: expiraFinal, marca: marcaAtual() };
      if (dono) Object.assign(reg, { dono_id: dono.id, marca: marcaDono(dono) });
      if (colaborador) Object.assign(reg, { papel: 'colaborador', colaborador_id: colaborador.id, agente: colaborador.agente, senha_versao: colaborador.senha_versao });
      if (antesDeCriar) {
        try { Object.assign(reg, antesDeCriar({ req, colaborador, dono }) || {}); } catch (e) { log('erro', `O gancho de sessão nova (cadeado) falhou antes de gravar: ${e.message}. A sessão nasce sem a marca do Face ID.`); }
      }
      sessoes.set(sha256hex(token), reg);
      // Sessão só nasce depois de a pessoa provar quem é (senha certa, troca de senha logado ou link de primeiro
      // acesso): o IP passa a ser conhecido com a senha conferida. No colaborador é a da leitura acima: uma segunda leitura
      // poderia trazer uma senha trocada nesse meio-tempo, que esta pessoa nunca apresentou.
      const ip = req ? redeDoIp(ipDoPedido(req, config.proxiesConfiaveis)) : '';
      if (!ip) { /* sem pedido HTTP não há IP a reconhecer */ } else if (colaborador) marcaIpConhecido(identDeColaborador(reg.usuario), ip, hashConferido);
      else if (dono) marcaIpConhecido('dono:' + dono.id, ip, dono.hash);
      else marcaIpConhecido(IDENT_DONO, ip, hashAtual);
      limpaExpiradas();
      // Marca que veio na criação e não foi gravada fica só na memória: pendente, nunca prova de gravação.
      if (!salva() && reg.cadeado_exige) reg.cadeado_pendente = true;
      if (aoCriar) {
        try { aoCriar({ token, req, colaborador, dono, expira: expiraFinal }); } catch (e) { log('erro', `O gancho de sessão nova (cadeado) falhou: ${e.message}. A sessão foi criada; se o Face ID travar, entre de novo.`); }
      }
      const cookie = montaCookie(token, config.sessaoDias * 86400, req);
      return { token, expira: expiraFinal, cookie, cookies: [cookie, montaCookiePapel(colaborador ? 'colaborador' : 'dono', req)] };
    },

    /** { usuario, expira, papel, agente, ... } da sessão do cookie, ou null. Sessão sem papel no disco é do dono. */
    sessaoDoPedido(req) {
      const token = tokenDoPedido(req);
      if (!token) return null;
      const s = sessoes.get(sha256hex(token));
      if (!s) return null;
      if (!marcaConfere(s)) { sessoes.delete(sha256hex(token)); salva(); return null; }
      if (s.expira <= relogio()) { sessoes.delete(sha256hex(token)); salva(); return null; }
      if (s.origemEmpresa) return null;
      if (s.papel === 'colaborador') return sessaoDeColaborador(token, s);
      return { usuario: s.usuario, expira: s.expira, papel: 'dono', agente: null, ...(s.dono_id ? { dono_id: s.dono_id } : {}) };
    },

    ligarColaboradores(modulo) { colaboradores = modulo; },
    /** `fn({ token, req, colaborador })` roda depois de cada sessão nova (login, primeiro acesso, troca de senha). */
    aoCriarSessao(fn) { aoCriar = fn; },
    /** `fn({ req, colaborador })` devolve campos extras do registro da sessão nova (ou null); eles vão na mesma gravação que a cria. */
    antesDeCriarSessao(fn) { antesDeCriar = fn; },
    /** `fn(slug)` devolve a instância atual do agente (ver instancia.js). Sem ela a conferência de instância não acontece. */
    ligarInstancias(fn) { instanciaAtual = fn; },

    /** Cookie legível pelo navegador só para a tela esconder o que não é do colaborador. Não protege nada: quem protege é o escopo.js. */
    cookiePapel(papel, req) { return montaCookiePapel(papel, req); },

    /** A senha confere com este hash? (troca de senha do colaborador). Respeita o limite de scrypt simultâneo. */
    async senhaConfereHash(senha, hashTexto) {
      const h = parseHash(hashTexto);
      if (h.erro) return false;
      if (scryptEmCurso >= SCRYPT_SIMULTANEOS) { const e = new Error('Muitas senhas sendo processadas ao mesmo tempo. Tente de novo em alguns segundos.'); e.ocupado = true; throw e; }
      scryptEmCurso++;
      try {
        const k = await scrypt(senha, h);
        return k.length === h.hash.length && crypto.timingSafeEqual(k, h.hash);
      } finally { scryptEmCurso--; }
    },

    /** Apaga todas as sessões de um colaborador (revogação, convite novo, troca de senha). Devolve { n, gravou }: quantas caíram e
        se o arquivo foi regravado (sem gravar, a sessão pode voltar depois de um restart; quem promete o efeito confere). */
    encerraDoColaborador(id) {
      let n = 0;
      for (const [k, v] of sessoes) if (v.papel === 'colaborador' && v.colaborador_id === id) { sessoes.delete(k); n++; }
      return { n, gravou: n ? salva() : true };
    },

    /** Chave interna (sha256 do token) da sessão do pedido, ou null. É a chave com que os outros módulos apontam uma sessão. */
    hashDaSessao(req) {
      const token = tokenDoPedido(req);
      return token ? sha256hex(token) : null;
    },
    /** Marca a sessão como presa a um aparelho com Face ID (cadeado_exige) e grava já. A marca vive no registro que AUTENTICA a
        sessão, então sobrevive a restart mesmo se o estado do cadeado se perder. Se não der para gravar o retorno é falso, e o
        arquivo antigo fica como estava (a troca é atômica). Com `manter`, a marca continua na memória e entra na próxima gravação
        do auth (sessão que já devia estar travada); sem `manter`, ela é desfeita (a pessoa nunca foi prometida o cadeado). */
    marcaCadeado(hash, aparelhoHash, manter) {
      const s = sessoes.get(hash);
      if (!s) return false;
      const antes = { exige: s.cadeado_exige, ap: s.aparelho_hash, pendente: s.cadeado_pendente };
      s.cadeado_exige = true; s.aparelho_hash = aparelhoHash;
      if (salva()) return true;
      if (manter) {
        s.cadeado_pendente = true; // vale para travar, mas NUNCA como prova de que foi gravado
      } else if (antes.exige === undefined) {
        delete s.cadeado_exige; delete s.aparelho_hash; delete s.cadeado_pendente;
      } else {
        s.cadeado_exige = antes.exige; s.aparelho_hash = antes.ap;
        if (antes.pendente) s.cadeado_pendente = true; else delete s.cadeado_pendente;
      }
      return false;
    },
    /** Tira a marca (só quando a pessoa remove o próprio aparelho). */
    desmarcaCadeado(hash) {
      const s = sessoes.get(hash);
      if (!s || !s.cadeado_exige) return true;
      delete s.cadeado_exige; delete s.aparelho_hash;
      return salva();
    },
    /** Chaves das sessões de um titular ('dono' ou 'colaborador:<id>') marcadas para o cadeado com `aparelho_hash` entre os dados.
        Ler daqui (e não do estado do cadeado) acha as sessões mesmo que o estado tenha se perdido ou corrompido. */
    sessoesDoCadeado(titular, aparelhoHashes) {
      const colabId = titular.startsWith('colaborador:') ? titular.slice(12) : null;
      const out = [];
      for (const [k, s] of sessoes) {
        if (s.cadeado_exige !== true || !aparelhoHashes.includes(s.aparelho_hash)) continue;
        if (colabId ? (s.papel === 'colaborador' && s.colaborador_id === colabId) : s.papel !== 'colaborador' && (s.dono_id ? 'dono:' + s.dono_id : 'dono') === titular) out.push(k);
      }
      return out;
    },
    /** { exige, aparelho_hash, pendente } da sessão, ou null. `pendente`: a marca só está na memória (não foi gravada). */
    leCadeado(hash) {
      const s = sessoes.get(hash);
      return s && s.cadeado_exige === true ? { exige: true, aparelho_hash: String(s.aparelho_hash || ''), pendente: s.cadeado_pendente === true } : null;
    },
    /** A sessão com esta chave interna ainda existe e não expirou? */
    existeHash(hash) {
      const s = sessoes.get(hash);
      return !!s && s.expira > relogio();
    },
    /** Encerra uma sessão pela chave interna (ver hashDaSessao). Devolve { existia, gravou } (gravou: o arquivo foi regravado). */
    encerraPorHash(hash) {
      const existia = sessoes.delete(hash);
      return { existia, gravou: existia ? salva() : true };
    },
    /** Regrava o sessoes.json agora e devolve se deu certo (para repetir uma revogação que não foi gravada). */
    gravaSessoes() { return salva(); },

    /** Apaga a sessão do pedido e manda o cookie expirar. */
    encerra(req, res) {
      const token = tokenDoPedido(req);
      if (token && sessoes.delete(sha256hex(token))) salva();
      res.setHeader('Set-Cookie', [montaCookie('', 0, req), montaCookiePapel('', req)]);
    },
  };

  // ── colaboradores (funções separadas das do dono, para facilitar o rebase) ──
  async function verificaColaborador(emailInformado, senha, ip) {
    const identidade = identDeColaborador(emailInformado);
    // Limite por IP e lotação primeiro: nenhum dos dois precisa ler o cadastro.
    const doIp = ip ? bloqueioDoIp(identidade, ip) : { bloqueado: false };
    if (doIp.bloqueado) return recusaPorLimite(doIp);
    if (scryptEmCurso >= SCRYPT_SIMULTANEOS) {
      log('aviso', `Login de ${ip || '(sem IP)'} recusado: já há ${scryptEmCurso} senhas sendo conferidas ao mesmo tempo.`);
      return { ok: false, limite: true, retryAfter: 2, erro: 'Muitas tentativas ao mesmo tempo. Tente de novo em alguns segundos.' };
    }
    // Conta em pausa: passado o limite de releituras, a recusa usa a senha vista há pouco.
    const pausada = falhasConta.get(identidade);
    if (ip && pausada && pausada.releituras >= RELEITURAS_MAX && relogio() - pausada.relidaEm < RELER_CONTA_MS) {
      const espera = esperaDaConta(identidade, ip, pausada.marca);
      if (espera) return recusaPorLimite({ retryAfter: espera, motivo: motivoDaConta(identidade) });
    }
    const c = colaboradores.porEmailAtivo(emailInformado);
    const marca = c ? c.hash : '';
    const b = ip ? bloqueioLogin(identidade, ip, marca) : { bloqueado: false };
    if (b.bloqueado) {
      const conta = falhasConta.get(identidade);
      if (conta) {
        if (!(relogio() - conta.relidaEm < RELER_CONTA_MS)) { conta.relidaEm = relogio(); conta.releituras = 0; }
        conta.releituras += 1;
      }
      return recusaPorLimite(b);
    }
    // O registro pode mudar DURANTE o scrypt (o dono reenvia o convite, o colaborador troca a senha) e os objetos
    // do registro são alterados no lugar. O que foi conferido fica em constantes aqui, antes do await.
    const visto = c ? { id: c.id, email: c.email, agente: c.agente, hash: c.hash, versao: c.senha_versao || 1 } : null;
    let alvo = visto ? parseHash(visto.hash) : hashFicticio();
    if (alvo.erro) {
      log('erro', `O hash do colaborador ${visto.email} não vale (${alvo.erro}). Ele não consegue entrar; mande um convite novo (POST /api/v1/colaboradores/${visto.id}/reenviar).`);
      alvo = hashFicticio();
    }
    const tentativa = reservaTentativa(identidade, ip, marca);
    let calculado;
    scryptEmCurso++;
    try {
      calculado = await scrypt(senha == null ? '' : senha, alvo);
    } catch (e) {
      tentativa.devolve();
      log('erro', `Falha ao calcular o scrypt da senha de colaborador (${e.message}).`);
      return { ok: false, erro: 'Não consegui conferir a senha agora. Tente de novo em instantes.' };
    } finally {
      scryptEmCurso--;
    }
    const senhaOk = !!visto && alvo !== hashFicticioCache && calculado.length === alvo.hash.length && crypto.timingSafeEqual(calculado, alvo.hash);
    if (!senhaOk) {
      tentativa.errou();
      return { ok: false, campo: visto ? 'senha' : 'usuário', erro: 'Usuário ou senha incorretos.' };
    }
    tentativa.devolve();
    // Recarrega: só vale se o registro ainda é exatamente o que a senha conferiu e o acesso não foi revogado.
    const atual = colaboradores.obter(visto.id);
    if (!atual || atual.revogado_em || atual.hash !== visto.hash || (atual.senha_versao || 1) !== visto.versao || atual.agente !== visto.agente) {
      log('aviso', `Login de ${visto.email} (ip ${ip || '?'}) descartado: o convite, a senha ou o acesso mudou enquanto a senha era conferida.`);
      return { ok: false, erro: 'O seu acesso mudou (senha trocada, convite novo ou acesso revogado) enquanto você entrava. Entre de novo.' };
    }
    if (instanciaMudou(atual)) {
      log('aviso', `Login de ${visto.email} (ip ${ip || '?'}) recusado: o convite era de uma instância antiga do agente ${atual.agente} (removido e recriado).`);
      return { ok: false, erro: MOTIVO_INSTANCIA };
    }
    if (ip) limpaFalhasDe(identidade, ip);
    if (atual.trocar_senha && Number(atual.temporaria_expira) < relogio()) {
      return { ok: false, vencida: true, erro: 'A senha temporária venceu. Peça ao dono do DG Claw um convite novo.' };
    }
    colaboradores.registrarLogin(visto.id);
    return { ok: true, usuario: visto.email, papel: 'colaborador', colaborador: { id: visto.id, agente: visto.agente, senha_versao: visto.versao, hash: visto.hash } };
  }

  /** Confere a CADA pedido que o colaborador ainda vale: a revogação e a troca de senha derrubam a sessão no pedido seguinte. */
  function sessaoDeColaborador(token, s) {
    const c = colaboradores ? colaboradores.obter(s.colaborador_id) : null;
    if (!c || c.revogado_em || c.agente !== s.agente || (c.senha_versao || 1) !== s.senha_versao || instanciaMudou(c)) {
      if (c && instanciaMudou(c)) log('aviso', `Sessão do colaborador ${c.email} derrubada: o agente ${c.agente} foi removido e recriado, e o convite era da instância antiga.`);
      sessoes.delete(sha256hex(token));
      salva();
      return null;
    }
    if (c.trocar_senha && Number(c.temporaria_expira) <= relogio()) {
      sessoes.delete(sha256hex(token));
      salva();
      return null;
    }
    return { usuario: s.usuario, expira: s.expira, papel: 'colaborador', agente: c.agente, colaborador_id: c.id, nome: c.nome || '', trocar_senha: !!c.trocar_senha, senha_versao: c.senha_versao || 1 };
  }

  function montaCookiePapel(papel, req) {
    let c = `dgclaw_papel=${papel}; SameSite=Lax; Path=/; Max-Age=${papel ? config.sessaoDias * 86400 : 0}`;
    if (req && esquemaDoPedido(req, config.proxiesConfiaveis) === 'https') c += '; Secure';
    return c;
  }

  function montaCookie(valor, maxAge, req) {
    let c = `${NOME_COOKIE}=${valor}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
    if (req && esquemaDoPedido(req, config.proxiesConfiaveis) === 'https') c += '; Secure';
    return c;
  }
}

module.exports = { criarAuth, parseHash, NOME_COOKIE, TENTATIVAS_MAX };

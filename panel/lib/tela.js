'use strict';
/**
 * tela.js: a aba Tela do painel. O dono abre, de dentro do painel, o navegador do agente
 * (Chrome num Xvfb, visto por x11vnc + noVNC) para fazer login nos sistemas que o agente
 * vai usar. O agente usa depois esse mesmo Chrome já logado, por CDP, e a senha do dono
 * nunca passa pela conversa.
 *
 *   GET /api/tela             status: { ok, instalada, senha_definida, vnc, cdp, navegador, url_externa, caminho_websockify,
 *                                       problemas: [{ codigo, nivel, texto, como_resolver }] }
 *   PUT /api/tela/senha       { senha } grava o rfbauth (só humano: chave de API recebe 403)
 *   GET /tela/novnc/*         os arquivos do noVNC, buscados por HTTP em DGCLAW_TELA_NOVNC
 *   WS  /tela/websockify      o WebSocket do noVNC, repassado em bytes crus (server.on('upgrade'))
 *
 * A PORTA 6080 NUNCA SAI DAQUI SEM LOGIN. Tudo acima passa pelo requireAuth do painel (o
 * upgrade, que não passa por middleware do Express, repete a mesma regra em
 * auth.autenticarUpgrade). A segunda senha é a do próprio VNC: o noVNC pede, o x11vnc confere.
 * Este módulo não guarda a senha da tela em lugar nenhum além do rfbauth.
 *
 * Variáveis de ambiente (todas opcionais):
 *   DGCLAW_TELA_NOVNC           127.0.0.1:6080  onde estão o websockify e os arquivos do noVNC
 *   DGCLAW_TELA_SENHA_ARQUIVO   /home/agente/.dgclaw/tela/vnc.senha  o rfbauth do x11vnc
 *   DGCLAW_TELA_URL_EXTERNA     (vazia)  endereço alternativo, para quando a fachada não deixa o WebSocket passar
 *   DGCLAW_TELA_CDP             127.0.0.1:9222  só para o status ("o navegador respondeu?")
 *   DGCLAW_TELA_VNC             127.0.0.1:5901  só para o status ("o x11vnc está de pé?")
 *   DGCLAW_TELA_UNIDADE         /etc/systemd/system/multi-user.target.wants/dgclaw-tela-vnc.service  só para o status
 *                               ("esta imagem tem a Tela ligada?"); o diagnóstico só olha isto quando o noVNC não responde
 *   DGCLAW_TELA_CHROME          /usr/bin/google-chrome-stable  só para o status ("o navegador é o Chrome ou o Chromium?")
 *
 * Quem reinicia o x11vnc depois da troca de senha NÃO é o painel: uma unidade .path do container
 * observa o arquivo. O painel só grava.
 */

const fs = require('fs');
const http = require('http');
const net = require('net');
const rateLimit = require('express-rate-limit');
const { validarSenha, gravarRfbauth } = require('./tela-senha');
const { injetar } = require('./tela-armazenamento');

// Teto do vnc.html lido em memória para receber o substituto de localStorage (a página real tem poucas dezenas de KB).
const TETO_VNC_HTML = 2 * 1024 * 1024;
const PADRAO_NOVNC = '127.0.0.1:6080';
const PADRAO_SENHA = '/home/agente/.dgclaw/tela/vnc.senha';
const PADRAO_CDP = '127.0.0.1:9222';
const PADRAO_VNC = '127.0.0.1:5901';
const PADRAO_UNIDADE = '/etc/systemd/system/multi-user.target.wants/dgclaw-tela-vnc.service';
const PADRAO_CHROME = '/usr/bin/google-chrome-stable';
const SONDA_MS = 2000;
const CONEXAO_MS = 5000;

/** "127.0.0.1:6080" ou "http://127.0.0.1:6080" -> { host, port } ou { erro }. */
function lerHostPorta(texto, variavel) {
  const limpo = String(texto).trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const m = /^([A-Za-z0-9.\-_]+|\[[0-9a-fA-F:]+\]):(\d{1,5})$/.exec(limpo);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 65535) {
    return { erro: `${variavel} vale "${texto}", e eu esperava host:porta (por exemplo ${variavel === 'DGCLAW_TELA_CDP' ? PADRAO_CDP : PADRAO_NOVNC}).` };
  }
  return { host: m[1].replace(/^\[|\]$/g, ''), port: Number(m[2]) };
}

/** Só http(s): o valor vira href na tela e "javascript:" não pode passar. */
function lerUrlExterna(texto, log) {
  const url = String(texto || '').trim();
  if (!url) return '';
  if (!/^https?:\/\/[^\s]+$/i.test(url)) {
    log(`[painel] DGCLAW_TELA_URL_EXTERNA vale "${url.slice(0, 80)}", que não começa com http:// nem https://. Ignorei o valor; corrija na configuração do painel.`);
    return '';
  }
  return url;
}

/** Escreve a recusa no socket (antes do upgrade) e fecha. */
function recusar(socket, status, motivo) {
  const corpo = Buffer.from(String(motivo), 'utf8');
  try {
    socket.write(`HTTP/1.1 ${status} Recusado\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${corpo.length}\r\n\r\n`);
    socket.end(corpo);
  } catch { /* o navegador já desligou: não há a quem explicar */ }
  setTimeout(() => socket.destroy(), 1000).unref();
}

/** GET simples; resolve true se algo respondeu em HTTP (qualquer status, ou o status certo se `soStatus`). */
function sondar(destino, caminho, soStatus) {
  return new Promise((resolve) => {
    const req = http.request({ host: destino.host, port: destino.port, path: caminho, method: 'GET', timeout: SONDA_MS }, (res) => {
      res.resume();
      resolve(soStatus ? res.statusCode === soStatus : true);
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
    req.end();
  });
}

/** Abre uma conexão TCP e fecha; resolve true se alguém atendeu. */
function sondarTcp(destino) {
  return new Promise((resolve) => {
    const s = net.connect({ host: destino.host, port: destino.port });
    const fim = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(SONDA_MS, () => fim(false));
    s.on('connect', () => fim(true));
    s.on('error', () => fim(false));
  });
}

/**
 * A conferência em linguagem de dono. Cada problema diz o que houve e o que fazer; quem está
 * dentro do painel não sabe o nome do agente nem tem terminal, então o caminho é sempre o painel
 * ou "peça ao Admin".
 * @param {object} e  { unidades, instalada, senha, vnc, cdp, chromeExiste }  (null = não consegui ver)
 */
function montarProblemas(e) {
  const p = [];
  if (!e.instalada && !e.unidades) {
    p.push({
      codigo: 'sem-navegador', nivel: 'erro',
      texto: 'Este agente foi criado com uma imagem sem a Tela, então ele não tem navegador para você abrir.',
      como_resolver: 'Peça ao Admin para reconstruir a imagem com navegador e recriar este agente (dgclaw imagem construir --agora e depois dgclaw agente recriar <nome do agente>). A casa e as conversas dele não são tocadas.',
    });
    return p;
  }
  if (!e.instalada) {
    p.push({
      codigo: 'websockify-parado', nivel: 'erro',
      texto: 'O serviço que leva a tela até o painel (noVNC/websockify) não está respondendo.',
      como_resolver: 'Peça ao Admin para conferir com "dgclaw agente tela <nome do agente>" e reiniciar o serviço dgclaw-tela-web. Se acabou de recriar o agente, espere um minuto e atualize esta página.',
    });
  }
  if (e.senha === false) {
    p.push({
      codigo: 'senha-nao-definida', nivel: 'erro',
      texto: 'A senha da tela ainda não foi definida. Sem ela o navegador do agente não abre para você.',
      como_resolver: 'Defina a senha no formulário "Defina a senha da tela" desta página (de 6 a 8 caracteres). Ela vale na hora.',
    });
  } else if (e.senha === true && e.vnc === false) {
    p.push({
      codigo: 'vnc-parado', nivel: 'erro',
      texto: 'A senha da tela existe, mas o programa que mostra a tela (x11vnc) está parado.',
      como_resolver: 'Espere uns 10 segundos e atualize: ele religa sozinho depois de uma troca de senha. Se continuar assim, peça ao Admin para rodar "dgclaw agente tela <nome do agente>".',
    });
  }
  if (e.cdp === false) {
    p.push({
      codigo: 'cdp-parado', nivel: 'erro',
      texto: 'O navegador do agente não está respondendo, então o agente não consegue usá-lo.',
      como_resolver: 'Peça ao Admin para rodar "dgclaw agente tela <nome do agente>" e reiniciar o serviço dgclaw-tela-chrome.',
    });
  }
  if (e.chromeExiste === false) {
    p.push({
      codigo: 'navegador-alternativo', nivel: 'aviso',
      texto: 'Este servidor não é amd64, onde existe o Google Chrome. A tela usa o Chromium, que funciona igual para você, mas alguns sites com proteção contra robôs podem tratá-lo de outro jeito.',
      como_resolver: 'Nada a fazer. Se um site recusar o login, tente de novo pela tela e avise o agente.',
    });
  }
  return p;
}

/**
 * @param {object} router  o router do painel, já depois de cfAccess + requireAuth + csrf
 * @param {object} o
 * @param {object} o.env
 * @param {string} o.base  DGCLAW_PANEL_BASE
 * @param {function} o.quemFez  (req) => nome, para o registro
 * @param {function} [o.log]
 * @returns {{ aoUpgrade: function, config: object }}
 */
function registrar(router, o) {
  const env = o.env || process.env;
  const base = o.base || '';
  const log = o.log || ((...a) => console.error(...a));

  const novnc = lerHostPorta(env.DGCLAW_TELA_NOVNC || PADRAO_NOVNC, 'DGCLAW_TELA_NOVNC');
  const cdp = lerHostPorta(env.DGCLAW_TELA_CDP || PADRAO_CDP, 'DGCLAW_TELA_CDP');
  const arquivoSenha = String(env.DGCLAW_TELA_SENHA_ARQUIVO || '').trim() || PADRAO_SENHA;
  const vnc = lerHostPorta(env.DGCLAW_TELA_VNC || PADRAO_VNC, 'DGCLAW_TELA_VNC');
  const arquivoUnidade = String(env.DGCLAW_TELA_UNIDADE || '').trim() || PADRAO_UNIDADE;
  const arquivoChrome = String(env.DGCLAW_TELA_CHROME || '').trim() || PADRAO_CHROME;
  const urlExterna = lerUrlExterna(env.DGCLAW_TELA_URL_EXTERNA, log);
  if (novnc.erro) log(`[painel] Tela DESLIGADA: ${novnc.erro} Corrija na configuração do painel; até lá a aba Tela diz que a tela não está instalada.`);
  if (cdp.erro) log(`[painel] ${cdp.erro} O status da Tela vai mostrar "não consegui ver" para o navegador.`);

  const caminhoWebsockify = `${base}/tela/websockify`;

  function senhaDefinida() {
    try {
      const st = fs.statSync(arquivoSenha);
      return st.isFile() && st.size === 8;
    } catch (err) {
      if (err.code !== 'ENOENT') log(`[painel] Tela: não consegui olhar o arquivo da senha (${arquivoSenha}): ${err.code || err.message}.`);
      return false;
    }
  }

  // ─── API ───────────────────────────────────────────────────────────────────

  router.get('/api/tela', async (req, res) => {
    try {
      const [instalada, cdpOk, vncOk] = await Promise.all([
        novnc.erro ? false : sondar(novnc, '/'),
        cdp.erro ? false : sondar(cdp, '/json/version', 200),
        vnc.erro ? null : sondarTcp(vnc),
      ]);
      const senha = senhaDefinida();
      const chromeExiste = fs.existsSync(arquivoChrome);
      const problemas = montarProblemas({
        unidades: fs.existsSync(arquivoUnidade), instalada, senha, vnc: vncOk, cdp: cdpOk,
        // Só vale dizer "navegador alternativo" quando a Tela está de pé: sem ela a pergunta é outra.
        chromeExiste: instalada ? chromeExiste : null,
      });
      res.json({
        ok: true,
        instalada,
        senha_definida: senha,
        vnc: vncOk,
        cdp: cdpOk,
        navegador: instalada ? (chromeExiste ? 'google-chrome' : 'chromium') : null,
        url_externa: urlExterna || null,
        caminho_websockify: caminhoWebsockify,
        problemas,
      });
    } catch (err) {
      log(`[painel] Tela: GET /api/tela quebrou: ${err.stack || err.message}`);
      res.status(500).json({ error: `Não consegui montar o status da tela: ${err.message}`, howToFix: 'Veja o registro do painel e tente de novo.' });
    }
  });

  const limiteSenha = rateLimit({
    windowMs: 60000, max: 10, standardHeaders: true, legacyHeaders: false,
    handler: (req, res) => res.status(429).json({
      error: 'Muitas trocas de senha da tela em pouco tempo.',
      howToFix: 'Espere um minuto e tente de novo.',
    }),
  });

  router.put('/api/tela/senha', limiteSenha, (req, res) => {
    if (req.dgclawAuth && req.dgclawAuth.tipo === 'chave-api') {
      return res.status(403).json({
        error: 'Uma chave de API não pode trocar a senha da tela.',
        howToFix: 'Troque pela aba Tela do painel, entrando com a senha, ou pela máquina com "node panel/bin/tela-senha.js".',
      });
    }
    const senha = (req.body || {}).senha;
    const v = validarSenha(senha);
    if (!v.ok) return res.status(400).json({ error: v.erro, howToFix: v.howToFix });
    try {
      gravarRfbauth(arquivoSenha, senha);
    } catch (err) {
      log(`[painel] Tela: a troca de senha de ${o.quemFez(req)} falhou: ${err.message}`);
      return res.status(500).json({ error: err.message, howToFix: 'Peça a quem instalou o agente para conferir a pasta da senha da tela e as permissões dela.' });
    }
    log(`[painel] Tela: a senha da tela foi trocada por ${o.quemFez(req)}.`);
    return res.json({ ok: true, aviso: 'quem estava vendo a tela foi desconectado' });
  });

  // ─── Os arquivos do noVNC (proxy HTTP) ─────────────────────────────────────

  router.get('/tela/novnc/*', (req, res) => {
    if (novnc.erro) {
      return res.status(503).type('text/plain; charset=utf-8').send(`A tela não está configurada: ${novnc.erro}`);
    }
    const bruto = req.url.slice('/tela/novnc'.length) || '/';
    // Sobe nenhum diretório: o websockify serve uma pasta, e ".." (inclusive codificado)
    // abriria o resto do disco do container.
    let decodificado;
    try { decodificado = decodeURIComponent(bruto.split('?')[0]); } catch { decodificado = '..'; }
    if (decodificado.split(/[\\/]/).includes('..') || decodificado.includes('\0')) {
      return res.status(400).type('text/plain; charset=utf-8').send('Caminho inválido para a tela.');
    }
    // O noVNC (que pode ser um servidor à parte) recebe o arquivo SEM a query: o navegador põe nela o caminho do WebSocket, que no
    // painel isolado leva o token do endereço, e o noVNC não precisa dela para servir um arquivo estático.
    const preq = http.request({
      host: novnc.host, port: novnc.port, path: bruto.split('?')[0], method: 'GET', timeout: 10000,
      headers: { accept: req.headers.accept || '*/*', host: `${novnc.host}:${novnc.port}` },
    }, (pres) => {
      // O vnc.html ganha o substituto de localStorage (o painel roda em sandbox sem allow-same-origin).
      if (decodificado === '/vnc.html' && pres.statusCode === 200) {
        const partes = [];
        let lidos = 0;
        let estourou = false;
        pres.on('data', (c) => {
          lidos += c.length;
          if (lidos > TETO_VNC_HTML) {
            // Servidor defeituoso ou adulterado que não para de mandar: corta aqui, com ou sem Content-Length.
            estourou = true;
            pres.destroy();
            log(`[painel] Tela: o ${decodificado} de ${novnc.host}:${novnc.port} passou de ${TETO_VNC_HTML / 1048576} MB; recusei (502).`);
            if (!res.headersSent) res.status(502).type('text/plain; charset=utf-8').send('A página da tela veio grande demais e foi recusada. Peça a quem instalou para conferir o serviço da tela.');
            return;
          }
          partes.push(c);
        });
        pres.on('end', () => {
          if (estourou) return;
          const corpo = Buffer.from(injetar(Buffer.concat(partes).toString('utf8')), 'utf8');
          const hh = { 'content-type': pres.headers['content-type'] || 'text/html', 'content-length': corpo.length };
          if (pres.headers['cache-control']) hh['cache-control'] = pres.headers['cache-control'];
          res.writeHead(200, hh);
          res.end(corpo);
        });
        pres.on('error', () => { if (!estourou) res.destroy(); });
        return;
      }
      const h = {};
      for (const k of ['content-type', 'content-length', 'cache-control', 'etag', 'last-modified']) {
        if (pres.headers[k]) h[k] = pres.headers[k];
      }
      res.writeHead(pres.statusCode, h);
      pres.pipe(res);
      pres.on('error', () => res.destroy());
    });
    preq.on('timeout', () => preq.destroy(new Error('demorou mais de 10 s')));
    preq.on('error', (err) => {
      log(`[painel] Tela: não consegui buscar ${decodificado.slice(0, 100)} em ${novnc.host}:${novnc.port} (${err.code || err.message}).`);
      if (res.headersSent) { res.destroy(); return; }
      res.status(502).type('text/plain; charset=utf-8')
        .send('A tela não respondeu. Este agente ainda não tem tela ligada, ou ela caiu. Peça a quem instalou para conferir o serviço da tela.');
    });
    res.on('close', () => { if (!res.writableEnded) preq.destroy(); });
    return preq.end();
  });

  // ─── O WebSocket ───────────────────────────────────────────────────────────

  /**
   * Para o evento 'upgrade' do servidor http.
   * @param {function} autenticar async (req) => { ok, via } | { ok:false, status, motivo }
   */
  async function aoUpgrade(req, socket, head, autenticar) {
    // Sem este ouvinte um RST do navegador, durante o await abaixo, derrubaria o painel inteiro.
    socket.on('error', () => {});
    const quem = req.socket && req.socket.remoteAddress;
    let caminho = '';
    try { caminho = new URL(req.url, 'http://local').pathname; } catch { caminho = ''; }
    if (caminho !== caminhoWebsockify) {
      log(`[painel] WebSocket em ${caminho.slice(0, 80) || '(endereço ilegível)'} recusado (404): só ${caminhoWebsockify} aceita WebSocket.`);
      return recusar(socket, 404, `Neste painel só ${caminhoWebsockify} aceita WebSocket.`);
    }
    let r;
    try {
      r = await autenticar(req);
    } catch (err) {
      log(`[painel] Tela: a conferência do login do WebSocket quebrou (${err.message}).`);
      return recusar(socket, 500, 'Não consegui conferir o seu login. Tente de novo; se repetir, avise quem instalou.');
    }
    if (!r.ok) {
      log(`[painel] Tela: WebSocket de ${quem} recusado (${r.status}): ${r.motivo}`);
      return recusar(socket, r.status, r.motivo);
    }
    if (novnc.erro) {
      log(`[painel] Tela: WebSocket recusado (503): ${novnc.erro}`);
      return recusar(socket, 503, 'A tela não está configurada neste painel. Peça a quem instalou para conferir DGCLAW_TELA_NOVNC.');
    }

    // Só o que o handshake do WebSocket precisa vai ao noVNC (que pode ser um servidor à parte): nenhum cookie, Referer, token,
    // X-DGClaw-Base nem outro X-DGClaw-*, e nada da query do pedido. A extensão de compressão fica de fora (o repasse é de bytes crus).
    const DO_HANDSHAKE = new Set(['upgrade', 'connection', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol']);
    let pedido = `GET /websockify HTTP/1.1\r\nHost: ${novnc.host}:${novnc.port}\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const nome = req.rawHeaders[i];
      if (!DO_HANDSHAKE.has(nome.toLowerCase())) continue;
      pedido += `${nome}: ${String(req.rawHeaders[i + 1]).replace(/[\r\n]/g, ' ')}\r\n`;
    }
    pedido += '\r\n';

    const destino = net.connect({ host: novnc.host, port: novnc.port });
    let conectou = false;
    const prazo = setTimeout(() => destino.destroy(new Error('sem resposta em 5 s')), CONEXAO_MS);
    destino.on('connect', () => {
      conectou = true;
      clearTimeout(prazo);
      destino.setNoDelay(true);
      destino.setKeepAlive(true, 30000);
      socket.setNoDelay(true);
      destino.write(pedido);
      if (head && head.length) destino.write(head);
      destino.pipe(socket);
      socket.pipe(destino);
    });
    destino.on('error', (err) => {
      clearTimeout(prazo);
      if (!conectou) {
        log(`[painel] Tela: WebSocket recusado (502): não consegui falar com ${novnc.host}:${novnc.port} (${err.code || err.message}).`);
        recusar(socket, 502, 'A tela não respondeu. Este agente ainda não tem tela ligada, ou ela caiu. Peça a quem instalou para conferir o serviço da tela.');
      } else {
        log(`[painel] Tela: a conexão com ${novnc.host}:${novnc.port} caiu no meio (${err.code || err.message}); fechei o lado do navegador.`);
        socket.destroy();
      }
    });
    destino.on('close', () => { clearTimeout(prazo); socket.destroy(); });
    socket.on('close', () => destino.destroy());
    return undefined;
  }

  return { aoUpgrade, config: { novnc, cdp, arquivoSenha, urlExterna, caminhoWebsockify } };
}

module.exports = { registrar, lerHostPorta, lerUrlExterna, montarProblemas };

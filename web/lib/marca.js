'use strict';
// Marca (white label): nome, logo, favicon, cores e fontes lidos de `${DGCLAW_MARCA_DIR}/marca.json`.
// As rotas são públicas (o login precisa delas), então TUDO que vem do arquivo é validado campo a campo:
// campo inválido cai no padrão só daquele campo e vira um aviso no log, em português, com o valor e o que fazer.
// Este módulo NUNCA grava em marca.json (o dono edita à mão; o que for desconhecido fica como está).

const fs = require('node:fs');
const path = require('node:path');
const contraste = require('../public/ds/contraste.js');

const RX_COR = /^#[0-9a-fA-F]{6}$/;
const RX_FAMILIA = /^[\p{L}0-9 -]{1,60}$/u;
const RX_ARQUIVO = /^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,99}$/;
const RX_CONTROLE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
const RX_MARCAS_HTML = /[<>]/;

const TEXTOS = {
  nome: { max: 60, obrigatorio: true },
  nome_curto: { max: 30, obrigatorio: true },
  slogan: { max: 140, obrigatorio: false },
  titulo_login: { max: 120, obrigatorio: true },
};
const EXT_LOGO = ['.svg', '.png', '.webp', '.jpg'];
const TETO = { logo: 512 * 1024, favicon: 256 * 1024, icone_app: 2 * 1024 * 1024, fonte: 1536 * 1024, json: 64 * 1024 };
const TOKENS_COR = new Set([
  'cor-fundo', 'cor-superficie', 'cor-texto', 'cor-texto-2', 'cor-borda', 'cor-acento', 'cor-sobre-acento', 'cor-link',
  'cor-perigo', 'cor-sucesso', 'cor-aviso', 'cor-gravando', 'cor-atencao', 'cor-sobre-perigo', 'cor-sobre-sucesso',
  'cor-sobre-aviso', 'cor-sobre-gravando', 'cor-sobre-atencao', 'botao-perigo-fundo', 'botao-perigo-texto', 'botao-fundo', 'botao-texto', 'botao-borda', 'botao2-fundo', 'botao2-texto',
  'campo-fundo', 'campo-texto', 'campo-borda', 'cartao-fundo', 'cartao-borda', 'login-fundo', 'login-pontos',
  'logo-no', 'logo-centro', 'conversa-fundo', 'balao-meu-fundo', 'balao-meu-texto', 'balao-agente-fundo', 'balao-agente-texto',
]);
const TIPOS = { '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.woff2': 'font/woff2' };
const PILHA_BASE = '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",sans-serif';
const PILHA_MONO = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
// Temas aceitos em `tema` e a cor de fundo de cada um (a mesma --cor-fundo de public/ds/tokens.css).
const FUNDO_DO_TEMA = { claro: '#fcfcfc', classico: '#f3f5f8', escuro: '#101010', auto: '#fcfcfc' };
const TEMAS = Object.keys(FUNDO_DO_TEMA);
const SUPERFICIE_2 = { claro: '#f0f0f0', escuro: '#242424' };   // a --cor-superficie-2 de tokens.css
const BALAO = { claro: { meu: '#d9ecff', agente: '#e9e9e9' }, escuro: { meu: '#174a7c', agente: '#242424' } };
const TEXTO = { claro: '#111111', escuro: '#ededed' };
// Texto de apoio, borda, hora do balão, link e cores de estado de cada tema: os mesmos valores de tokens.css (web/test/contraste.test.js confere).
const ESTADOS = {
  claro: {
    'balao-hora': '#4c4c4c',
    'cor-borda': '#e3e3e3',
    'cor-texto-2': '#5e5e5e',
    'cor-link': '#1261d6',
    'cor-perigo': '#b3261e',
    'cor-perigo-fundo': '#fde2e2',
    'cor-perigo-borda': '#f2bdbd',
    'cor-sucesso': '#146537',
    'cor-sucesso-fundo': '#dcf5e6',
    'cor-sucesso-borda': '#b7dec8',
    'cor-aviso': '#7a4900',
    'cor-aviso-fundo': '#fff4dd',
    'cor-aviso-borda': '#f0d79a',
    'cor-info-fundo': '#e0ecfd',
    'cor-info-borda': '#b5d0f7',
  },
  escuro: {
    'balao-hora': '#c0c0c0',
    'cor-borda': '#303030',
    'cor-texto-2': '#a5a5a5',
    'cor-link': '#7db6ff',
    'cor-perigo': '#ff8a80',
    'cor-perigo-fundo': '#3a1a1d',
    'cor-perigo-borda': '#6b2b30',
    'cor-sucesso': '#6fdb9c',
    'cor-sucesso-fundo': '#12301f',
    'cor-sucesso-borda': '#245a3a',
    'cor-aviso': '#f0b35a',
    'cor-aviso-fundo': '#33260f',
    'cor-aviso-borda': '#5e4519',
    'cor-info-fundo': '#14263e',
    'cor-info-borda': '#274a74',
  },
};

const escapaHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** @param {{dir:string, padraoJson:string, padraoDir:string, log:Function}} cfg */
function criarMarca(cfg) {
  const { dir, padraoJson, padraoDir, log } = cfg;
  let cache = null; // { chave, dados }

  function padrao() {
    try {
      return JSON.parse(fs.readFileSync(padraoJson, 'utf8'));
    } catch (e) {
      log('erro', `Não li o padrão de fábrica da marca (${padraoJson}: ${e.code || e.message}). Uso nomes mínimos embutidos; reinstale o DG Claw Web para restaurar o arquivo.`);
      return { nome: 'DG Claw', nome_curto: 'DG Claw', slogan: '', titulo_login: 'Entre para falar com os seus agentes.', logo_tem_nome: false, tema: 'claro' };
    }
  }

  const avisados = new Set();
  // O mesmo problema não deve encher o log a cada pedido: avisa uma vez por (campo, valor).
  function avisa(campo, valor, causa, fazer) {
    let v;
    try { v = typeof valor === 'string' ? valor.slice(0, 60) : JSON.stringify(valor === undefined ? null : valor).slice(0, 60); }
    catch (e) { v = `(${typeof valor} que não dá para escrever aqui: ${e.message})`; }   // aninhado demais: o aviso não pode derrubar o Web
    const chave = campo + '|' + v + '|' + causa;
    if (avisados.has(chave)) return;
    avisados.add(chave);
    log('aviso', `Marca: o campo "${campo}" de ${path.join(dir, 'marca.json')} foi ignorado (valor recebido: ${JSON.stringify(v)}; ${causa}). Uso o padrão do DG Claw só para esse campo. ${fazer}`);
  }

  /** Confere um arquivo da pasta da marca. Devolve { caminho, tam, mtime } ou null (com aviso). */
  function arquivoOk(campo, nome, extensoes, teto) {
    if (typeof nome !== 'string' || !RX_ARQUIVO.test(nome)) {
      avisa(campo, nome, 'o nome do arquivo precisa ter só letras, números, ponto, hífen e sublinhado, sem barra e sem começar com ponto', 'Coloque o arquivo na pasta da marca e escreva só o nome dele, como logo.png.');
      return null;
    }
    const ext = path.extname(nome).toLowerCase();
    if (!extensoes.includes(ext)) {
      avisa(campo, nome, `a extensão ${ext || '(nenhuma)'} não é aceita aqui`, `Use um destes formatos: ${extensoes.join(', ')}.`);
      return null;
    }
    const caminho = path.join(dir, nome);
    let st;
    try { st = fs.lstatSync(caminho); } catch (e) {
      avisa(campo, nome, e.code === 'ENOENT' ? 'o arquivo não existe na pasta da marca' : `não consegui ler o arquivo (${e.code || e.message})`, 'Confira o nome do arquivo e se ele está na pasta da marca.');
      return null;
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      avisa(campo, nome, 'o arquivo é um atalho (link simbólico) ou não é um arquivo comum', 'Copie o arquivo de verdade para a pasta da marca.');
      return null;
    }
    if (st.size === 0 || st.size > teto) {
      avisa(campo, nome, `o arquivo tem ${st.size} bytes e o limite é ${teto}`, 'Use um arquivo menor (e não vazio).');
      return null;
    }
    return { caminho, tam: st.size, mtime: st.mtimeMs, ext, nome };
  }

  function dimensoesPng(caminho) {
    try {
      const fd = fs.openSync(caminho, 'r');
      const b = Buffer.alloc(24);
      fs.readSync(fd, b, 0, 24, 0);
      fs.closeSync(fd);
      if (b.readUInt32BE(0) !== 0x89504e47) return null;
      return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    } catch (_) { return null; }
  }

  function carregar() {
    const base = padrao();
    const dados = {
      nome: base.nome, nome_curto: base.nome_curto, slogan: base.slogan || '', titulo_login: base.titulo_login,
      logo_tem_nome: !!base.logo_tem_nome, tema: TEMAS.includes(base.tema) ? base.tema : 'claro',
      cores: {}, cores_escuro: {}, fontes: {}, logo: null, favicon: null, icone_app: null,
    };
    const arq = path.join(dir, 'marca.json');
    let bruto = null;
    try {
      const st = fs.lstatSync(arq);
      if (st.isSymbolicLink() || !st.isFile() || st.size > TETO.json) {
        log('aviso', `Marca: ${arq} foi ignorado (precisa ser um arquivo comum de até ${TETO.json} bytes, não um atalho). Uso a marca padrão do DG Claw.`);
      } else {
        bruto = JSON.parse(fs.readFileSync(arq, 'utf8'));
        if (!bruto || typeof bruto !== 'object' || Array.isArray(bruto)) { log('aviso', `Marca: ${arq} precisa conter um objeto JSON ({ ... }). Uso a marca padrão do DG Claw.`); bruto = null; }
      }
    } catch (e) {
      if (e.code !== 'ENOENT') log('aviso', `Marca: não consegui ler ${arq} (${e.code || e.message}). Uso a marca padrão do DG Claw; corrija o JSON (aspas, vírgulas) e a marca volta sozinha.`);
    }
    if (!bruto) return dados;

    for (const [campo, regra] of Object.entries(TEXTOS)) {
      if (!(campo in bruto)) continue;
      const v = bruto[campo];
      if (typeof v !== 'string' || (regra.obrigatorio && !v.trim()) || v.length > regra.max || RX_CONTROLE.test(v) || RX_MARCAS_HTML.test(v)) {
        avisa(campo, v, `precisa ser um texto de até ${regra.max} caracteres, sem quebra de linha, sem < ou >${regra.obrigatorio ? ' e não vazio' : ''}`, 'Corrija o texto em marca.json.');
        continue;
      }
      dados[campo] = v.trim();
    }
    if ('logo_tem_nome' in bruto) {
      if (typeof bruto.logo_tem_nome === 'boolean') dados.logo_tem_nome = bruto.logo_tem_nome;
      else avisa('logo_tem_nome', bruto.logo_tem_nome, 'precisa ser true ou false', 'Escreva true se o logo já traz o nome da marca.');
    }
    if ('tema' in bruto) {
      if (TEMAS.includes(bruto.tema)) dados.tema = bruto.tema;
      else avisa('tema', bruto.tema, 'precisa ser "claro", "classico", "escuro" ou "auto"', 'Escolha um dos quatro.');
    }
    for (const [campo, chave] of [['cores', 'cores'], ['cores_escuro', 'cores_escuro']]) {
      if (!(campo in bruto)) continue;
      const m = bruto[campo];
      if (!m || typeof m !== 'object' || Array.isArray(m)) { avisa(campo, m, 'precisa ser um mapa nome-da-cor para #RRGGBB', 'Exemplo: { "botao-fundo": "#C62828" }.'); continue; }
      for (const [k, v] of Object.entries(m)) {
        const token = String(k).replace(/^--/, '');
        if (!TOKENS_COR.has(token)) { avisa(`${campo}.${String(k).slice(0, 40)}`, v, 'esse nome de cor não está na lista permitida', 'Veja os nomes aceitos em docs/WHITE-LABEL.md.'); continue; }
        if (typeof v !== 'string' || !RX_COR.test(v)) { avisa(`${campo}.${token}`, v, 'a cor precisa ser #RRGGBB (seis dígitos hexadecimais)', 'Exemplo: #C62828.'); continue; }
        dados[chave][token] = v.toLowerCase();
      }
    }
    if ('logo' in bruto) dados.logo = arquivoOk('logo', bruto.logo, EXT_LOGO, TETO.logo);
    if ('favicon' in bruto) {
      const f = arquivoOk('favicon', bruto.favicon, ['.png'], TETO.favicon);
      if (f && !dimensoesPng(f.caminho)) { avisa('favicon', bruto.favicon, 'o arquivo não é um PNG de verdade', 'Exporte a imagem de novo como PNG.'); } else dados.favicon = f;
    }
    if ('icone_app' in bruto) {
      const f = arquivoOk('icone_app', bruto.icone_app, ['.png'], TETO.icone_app);
      const d = f && dimensoesPng(f.caminho);
      if (f && (!d || d.w !== d.h || d.w < 192)) { avisa('icone_app', bruto.icone_app, 'precisa ser um PNG quadrado de pelo menos 192x192', 'Exporte um PNG quadrado de 512x512.'); } else if (f) { f.lado = d.w; dados.icone_app = f; }
    }
    if ('fontes' in bruto) {
      const fo = bruto.fontes;
      if (!fo || typeof fo !== 'object' || Array.isArray(fo)) avisa('fontes', fo, 'precisa ser { "base": {...}, "mono": {...} }', 'Veja docs/WHITE-LABEL.md.');
      else {
        for (const papel of ['base', 'mono']) {
          if (!(papel in fo)) continue;
          const d = fo[papel];
          if (!d || typeof d !== 'object' || typeof d.familia !== 'string' || !RX_FAMILIA.test(d.familia)) {
            avisa(`fontes.${papel}.familia`, d && d.familia, 'a família precisa ter só letras, números, espaço e hífen (até 60)', 'Exemplo: "Inter".');
            continue;
          }
          const f = arquivoOk(`fontes.${papel}.arquivo`, d.arquivo, ['.woff2'], TETO.fonte);
          if (f) dados.fontes[papel] = { familia: d.familia, arq: f };
        }
      }
    }
    return dados;
  }

  /** Dados validados, recalculados quando marca.json ou qualquer arquivo citado muda (sem reiniciar). */
  function obter() {
    const parte = (p) => { try { const s = fs.lstatSync(p); return `${s.mtimeMs}:${s.size}`; } catch (_) { return '-'; } };
    let chave = parte(path.join(dir, 'marca.json')) + '|' + parte(padraoJson);
    if (cache) {
      for (const a of cache.arquivos) chave += '|' + parte(a);
      if (chave === cache.chave) return cache.dados;
    }
    const dados = carregar();
    const arquivos = [dados.logo, dados.favicon, dados.icone_app, dados.fontes.base && dados.fontes.base.arq, dados.fontes.mono && dados.fontes.mono.arq].filter(Boolean).map((a) => a.caminho);
    let nova = parte(path.join(dir, 'marca.json')) + '|' + parte(padraoJson);
    for (const a of arquivos) nova += '|' + parte(a);
    cache = { chave: nova, dados, arquivos };
    return dados;
  }

  const corTema = (d) => (d.tema === 'escuro' ? d.cores_escuro : d.cores)['cor-fundo'] || FUNDO_DO_TEMA[d.tema];

  /** Troca {{MARCA_*}} (com escape HTML) em uma página. */
  function html(texto) {
    const d = obter();
    const mapa = {
      MARCA_NOME: d.nome, MARCA_SLOGAN: d.slogan, MARCA_TITULO_LOGIN: d.titulo_login,
      MARCA_TEMA: d.tema, MARCA_COR_TEMA: corTema(d),
      MARCA_LOGO_TEM_NOME: d.logo_tem_nome ? 'sim' : 'nao',
    };
    return texto.replace(/\{\{(MARCA_[A-Z_]+)\}\}/g, (m, k) => (k in mapa ? escapaHtml(mapa[k]) : m));
  }

  // Regra de contraste (web/public/ds/contraste.js): fundo trocado pela marca sem o "sobre" correspondente, ou com um "sobre"
  // que não chega a 4,5:1, ganha o "sobre" (branco ou grafite) calculado pela luminância. A escolha explícita que passa é mantida.
  const PARES = [
    ['cor-acento', 'cor-sobre-acento'], ['cor-perigo', 'cor-sobre-perigo'], ['cor-sucesso', 'cor-sobre-sucesso'],
    ['cor-aviso', 'cor-sobre-aviso'], ['cor-gravando', 'cor-sobre-gravando'], ['cor-atencao', 'cor-sobre-atencao'],
    ['botao-fundo', 'botao-texto'], ['botao-perigo-fundo', 'botao-perigo-texto'],
  ];
  function comSobre(cores) {
    const r = { ...cores };
    for (const [fundo, sobre] of PARES) {
      if (!r[fundo]) continue;
      if (r[sobre] && contraste.razao(r[fundo], r[sobre]) >= contraste.MIN_TEXTO) continue;
      r[sobre] = contraste.corSobre(r[fundo]);
    }
    return r;
  }

  // Marca invertida: o texto e a superfície dela, juntos, são de um tema do lado oposto (texto claro sobre superfície
  // escura no Claro, ou o contrário). Só nesse caso as superfícies secundárias nascem das cores da marca e os cartões de
  // estado (permissão, erro, aviso) usam as cores do tema oposto. Fora dele nada é trocado.
  function comInversao(cores, tema) {
    const texto = cores['cor-texto'], superficie = cores['cor-superficie'];
    const oposto = tema === 'claro' ? 'escuro' : 'claro';
    if (!texto || !superficie || contraste.razao(superficie, texto) < contraste.MIN_TEXTO) return cores;
    if (contraste.razao(SUPERFICIE_2[tema], texto) >= contraste.razao(SUPERFICIE_2[oposto], texto)) return cores;
    const mistura = (pct) => `color-mix(in srgb,var(--cor-texto) ${pct}%,var(--cor-superficie))`;
    return { ...ESTADOS[oposto], ...cores, 'cor-superficie-2': mistura(7), 'cor-superficie-3': mistura(12), 'cor-linha-forte': mistura(24) };
  }

  // O texto do balão é o que se lê sobre o fundo dele: o que a marca escolheu, senão o cor-texto dela, senão branco ou grafite.
  function comBaloes(cores, tema) {
    const r = { ...cores };
    for (const quem of ['meu', 'agente']) {
      const chave = `balao-${quem}-texto`;
      if (!cores[chave] && !cores['cor-texto'] && !cores[`balao-${quem}-fundo`]) continue;
      const fundo = cores[`balao-${quem}-fundo`] || BALAO[tema][quem];
      const texto = cores[chave] || cores['cor-texto'] || TEXTO[tema];
      r[chave] = contraste.razao(fundo, texto) >= contraste.MIN_TEXTO ? texto : contraste.corSobre(fundo);
    }
    return r;
  }
  // Texto comum sobre os fundos de estado (cartão de permissão, faixas): se o cor-texto da marca não se lê em algum deles, usa
  // branco ou grafite. Os quatro fundos de um tema são do mesmo lado, então uma cor só serve para todos.
  function comTextoEmEstado(cores, tema) {
    const texto = cores['cor-texto'];
    if (!texto) return cores;
    const fundos = ['aviso', 'perigo', 'sucesso', 'info'].map((e) => cores[`cor-${e}-fundo`] || ESTADOS[tema][`cor-${e}-fundo`]);
    if (fundos.every((f) => contraste.razao(f, texto) >= contraste.MIN_TEXTO)) return cores;
    return { ...cores, 'cor-texto-em-estado': contraste.corSobre(fundos[0]) };
  }
  // As cores de perigo, aviso e sucesso também são texto sobre o fundo claro (ou escuro) do próprio estado. A da marca que não se
  // lê ali é escurecida ou clareada até 4,5:1, no mesmo tom. O botão de perigo segue com a cor original.
  function comEstados(cores, tema) {
    const r = { ...cores };
    for (const e of ['perigo', 'aviso', 'sucesso']) {
      const cor = cores[`cor-${e}`], fundo = cores[`cor-${e}-fundo`] || ESTADOS[tema][`cor-${e}-fundo`];
      if (!cor || contraste.razao(fundo, cor) >= contraste.MIN_TEXTO) continue;
      r[`cor-${e}`] = legivel(cor, fundo);
      if (e === 'perigo' && !cores['botao-perigo-fundo']) r['botao-perigo-fundo'] = cor;
    }
    return r;
  }
  function legivel(cor, fundo) {
    const par = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const alvo = contraste.corSobre(fundo), de = par(cor), ate = par(alvo);
    for (let p = 0.05; p < 1; p += 0.05) {
      const c = '#' + de.map((v, i) => Math.round(v + (ate[i] - v) * p).toString(16).padStart(2, '0')).join('');
      if (contraste.razao(fundo, c) >= contraste.MIN_TEXTO) return c;
    }
    return alvo;
  }
  // Cápsula de escrever da conversa: usa o campo-fundo e o campo-texto da marca, como os outros campos, e o texto sempre se lê nela.
  function comCapsula(cores, tema) {
    const fundo = cores['campo-fundo'], texto = cores['campo-texto'] || cores['cor-texto'];
    if (!fundo && !texto) return cores;
    // marca invertida: a superfície secundária já nasceu das cores dela
    if (!fundo && cores['cor-superficie-2']) return { ...cores, 'campo-capsula': 'var(--cor-superficie-2)' };
    const base = fundo || SUPERFICIE_2[tema], t = texto || TEXTO[tema];
    const cor = contraste.razao(base, t) >= contraste.MIN_TEXTO ? t : contraste.corSobre(base);
    return { ...cores, ...(fundo && { 'campo-capsula': fundo }), 'capsula-texto': cor, 'capsula-texto-2': `color-mix(in srgb,${cor} 78%,${base})` };
  }
  const completa = (cores, tema) => comSobre(comTextoEmEstado(comBaloes(comCapsula(comEstados(comInversao(cores, tema), tema), tema), tema), tema));

  function css() {
    const d = obter();
    const bloco = (mapa) => Object.entries(mapa).map(([k, v]) => `--${k}:${v};`).join('');
    let s = '/* gerado do marca.json validado; não edite */\n';
    let fontes = '';
    const vars = bloco(completa(d.cores, 'claro'));
    let raiz = vars;
    let fonteVars = '';
    for (const [papel, dado] of Object.entries(d.fontes)) {
      fontes += `@font-face{font-family:"${dado.familia}";font-style:normal;font-weight:100 900;font-display:swap;src:url("/marca/fonte/${papel}") format("woff2")}\n`;
      fonteVars += `--fonte-${papel}:"${dado.familia}",${papel === 'base' ? PILHA_BASE : PILHA_MONO};`;
    }
    s += fontes;
    if (fonteVars) s += `html:root{${fonteVars}}\n`;
    // Especificidade maior que a do :root de tokens.css: vale mesmo se o marca.css vier antes de um CSS que importa os tokens.
    if (raiz) s += `html:root:not([data-tema="escuro"]){${raiz}}\n`;
    const esc = bloco(completa(d.cores_escuro, 'escuro'));
    if (esc) s += `html[data-tema="escuro"]:root{${esc}}\n`;
    if (d.logo) {
      s += '.ds-carregando svg{display:none}\n' +
        '.ds-carregando-logo{display:block;background:url("/marca/logo") center/contain no-repeat;animation:ds-car-quieto var(--tempo-carregando-quieto) ease-in-out infinite}\n';
    }
    return s;
  }

  function manifest() {
    const d = obter();
    const icones = d.icone_app
      ? [{ src: '/marca/icone-app', sizes: `${d.icone_app.lado}x${d.icone_app.lado}`, type: 'image/png', purpose: 'any' }]
      : [
        { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/icons/icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ];
    return JSON.stringify({
      name: d.nome, short_name: d.nome_curto, description: d.slogan || d.nome, lang: 'pt-BR', start_url: '/', scope: '/', display: 'standalone',
      background_color: corTema(d), theme_color: corTema(d), icons: icones,
    });
  }

  /** Arquivo de uma rota /marca/<tipo>: devolve { caminho, tipo, svg } ou null. */
  function arquivo(tipo, papel) {
    const d = obter();
    const pad = (n) => path.join(padraoDir, n);
    let a; let caminho;
    if (tipo === 'logo') { a = d.logo; caminho = a ? a.caminho : pad('logo.svg'); }
    else if (tipo === 'favicon') { a = d.favicon; caminho = a ? a.caminho : pad('favicon.png'); }
    else if (tipo === 'icone-app') { a = d.icone_app; caminho = a ? a.caminho : pad('icone-512.png'); }
    else if (tipo === 'fonte') { a = d.fontes[papel] && d.fontes[papel].arq; if (!a) return null; caminho = a.caminho; }
    else return null;
    return { caminho, tipo: TIPOS[path.extname(caminho).toLowerCase()] || 'application/octet-stream' };
  }

  return { obter, html, css, manifest, arquivo, escapaHtml };
}

module.exports = { ESTADOS, SUPERFICIE_2, BALAO, TEXTO, criarMarca, escapaHtml, TOKENS_COR, TEMAS };

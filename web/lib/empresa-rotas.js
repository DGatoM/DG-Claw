'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { criarLoginsEmpresa } = require('./login-empresa');
const H = require('./http');
const { ErroEmpresa } = require('./biblioteca-skills');
const { criarRecursosEmpresa } = require('./recursos-empresa');

const rodar = promisify(execFile);
async function ativar(a, reiniciar) {
  const container = 'dgclaw-' + a.slug;
  const opcoes = { timeout: 60000, maxBuffer: 65536 };
  // A materialização já detém a trava usada pela CLI para recriação e reparo.
  // O script vai daqui, como no reparo da CLI: o de um container de imagem antiga é outro.
  // Os atalhos antes, para a sessão nova já abrir com eles. O reinício vale mesmo se eles falharem: é ele que troca as chaves.
  try {
    const script = fs.readFileSync(path.join(__dirname, '../../scripts/biblioteca-links.py'));
    const execucao = rodar('podman', ['exec', '-i', '--user', '1001:1001', '--env', 'HOME=/home/agente', container, '/usr/bin/python3', '-I', '-'], opcoes);
    execucao.child.stdin.on('error', () => {}); // o podman saiu antes de ler: o motivo vem no erro da execução
    execucao.child.stdin.end(script);
    await execucao;
  } finally {
    if (reiniciar) await rodar('podman', ['exec', container, 'systemctl', 'restart', 'dgclaw-runner.service'], opcoes);
  }
}

function criarEmpresaRotas({ config, registro, ativarAgente, log }) {
  const recursos = criarRecursosEmpresa({ config, registro, ativar: ativarAgente || ativar });
  // As pendências ficam visíveis para nova tentativa se um container ainda estiver desligado.
  void recursos.reconciliar().catch(() => {});
  const logins = criarLoginsEmpresa({ recursos });
  async function rota(req, res, url, sessao) {
    try {
      if (url.pathname === '/api/v1/sessao-empresa') {
        if (sessao?.via !== 'caixa' || req.method !== 'POST') return H.erroJson(res, 403, 'A sessão abre pela caixa do próprio agente.');
        const r = await logins.operar(sessao.agente, await H.lerJson(req, 16384), false);
        if (r.estado === 'desafio') r.tela = '/empresa#desafios';
        return H.enviaJson(res, 200, r);
      }
      if (!sessao || sessao.via || sessao.papel !== 'dono') return H.erroJson(res, 403, 'Entre com a conta do dono para administrar recursos da empresa.');
      if (url.pathname === '/api/v1/empresa/tela' && req.method === 'POST') {
        const p = await H.lerJson(req, 16384);
        return H.enviaJson(res, 200, await logins.operar(p.slug, p, true));
      }
      if (url.pathname === '/api/v1/empresa/desafios' && req.method === 'GET') return H.enviaJson(res, 200, logins.desafios());
      const caminho = url.pathname;
      if (req.method === 'GET' && caminho === '/api/v1/empresa/docs.md') {
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(path.join(__dirname, '../docs/EMPRESA.md')));
      }
      if (req.method === 'GET' && caminho === '/api/v1/empresa/skill') {
        return H.enviaJson(res, 200, { arquivos: recursos.conteudo(url.searchParams.get('id'), url.searchParams.get('versao')) });
      }
      if (caminho !== '/api/v1/empresa') return H.erroJson(res, 404, 'Recurso da empresa desconhecido.');
      if (req.method === 'GET') return H.enviaJson(res, 200, recursos.painel());
      if (req.method !== 'POST') return H.erroJson(res, 405, 'Use GET para consultar e POST para alterar.');
      const pedido = await H.lerJson(req, 2 * 1024 * 1024);
      const conhecidas = ['chave', 'revogar-chave', 'login', 'revogar-login', 'skill', 'restaurar', 'papel', 'agente', 'aplicar'];
      if (log && conhecidas.includes(pedido?.acao)) log('info', `Recursos da empresa: ${sessao.usuario} solicitou ${pedido.acao}.`);
      const resultado = await recursos.executar(pedido);
      if (log) log('info', `Recursos da empresa: ${sessao.usuario} aplicou ${pedido.acao}.`);
      return H.enviaJson(res, 200, resultado);
    } catch (e) {
      // Uma falha de disco, Podman ou cifra pode carregar entrada/saída do processo. Nunca serializá-la.
      return H.erroJson(res, e instanceof ErroEmpresa ? e.status : 500, e instanceof ErroEmpresa ? e.message : 'Falha ao acessar os recursos. Confira o disco e as permissões do serviço Web.');
    }
  }
  return { rota, parar: logins.parar };
}
module.exports = { ativar, criarEmpresaRotas };

// Teste local com dois containers descartáveis da imagem já instalada, sem rede.
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { criarBibliotecaSkills } = require('../web/lib/biblioteca-skills');

const imagem = process.argv[2] || 'localhost/dgclaw-agente:latest';
const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'dgclaw-biblioteca-podman-'));
const containers = [];
const podman = (...args) => execFileSync('podman', args, { encoding: 'utf8', timeout: 30000 }).trim();
try {
  const biblioteca = criarBibliotecaSkills(path.join(raiz, 'catalogo'));
  const selecionar = (nome, selecao) => {
    const casa = path.join(raiz, nome);
    fs.mkdirSync(path.join(casa, 'runner'), { recursive: true });
    biblioteca.distribuir(casa, selecao, 1001);
    return casa;
  };
  const abrir = casa => {
    const id = podman('run', '--detach', '--pull=never', '--rm', '--network=none', '--read-only',
      '--stop-signal=SIGTERM', '--user=1001:1001', '--cap-drop=all', '--security-opt=no-new-privileges', '--log-driver=none',
      '--volume', path.join(casa, 'runner') + ':/etc/dgclaw-runner:ro', '--entrypoint=/bin/sleep', imagem, '180');
    containers.push(id);
    return id;
  };
  const arquivo = '/etc/dgclaw-runner/biblioteca/resumo/SKILL.md';
  const inicial = biblioteca.publicar('resumo', { 'SKILL.md': 'Primeira versão' });
  const autorizado = abrir(selecionar('um', [['resumo', inicial]]));
  const outro = abrir(selecionar('dois', []));
  assert.equal(podman('exec', autorizado, 'cat', arquivo), 'Primeira versão');
  podman('exec', autorizado, 'test', '!', '-w', arquivo);
  assert.equal(podman('inspect', '-f', '{{range .Mounts}}{{if eq .Destination "/etc/dgclaw-runner"}}{{.RW}}{{end}}{{end}}', autorizado), 'false');
  const nova = biblioteca.publicar('resumo', { 'SKILL.md': 'Segunda versão' });
  selecionar('um', [['resumo', nova]]);
  assert.equal(podman('exec', autorizado, 'cat', arquivo), 'Segunda versão');
  podman('exec', outro, 'test', '!', '-e', arquivo);
  selecionar('um', []);
  podman('exec', autorizado, 'test', '!', '-e', arquivo);
  console.log('Dois containers: leitura, atualização ao vivo, montagem somente leitura, isolamento e retirada aprovados.');
} finally {
  try { for (const id of containers) podman('rm', '--force', '--ignore', id); }
  finally { fs.rmSync(raiz, { recursive: true, force: true }); }
}

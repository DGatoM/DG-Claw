'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { criarRegistro } = require('../lib/registro');
const { criarRecursosEmpresa } = require('../lib/recursos-empresa');
const [agentesPath, dataDir, casas] = process.argv.slice(2);
try {
  const registro = criarRegistro({ caminho: agentesPath, log: () => {} });
  const estado = registro.estado();
  if (!estado.ok || !casas || !path.isAbsolute(casas)) throw new Error('registro');
  for (const agente of estado.agentes) {
    if (agente.tipo === 'admin' || !agente.cofre_arquivo) continue;
    const base = path.join(casas, agente.slug);
    if (agente.cofre_arquivo !== path.join(base, 'cofre/cofre.env') || (agente.home_host && agente.home_host !== path.join(base, 'home'))) {
      throw new Error('destino');
    }
    const raizFisica = fs.realpathSync(casas);
    for (const nome of ['', 'home', 'cofre', 'runner']) {
      const pasta = path.join(base, nome);
      if (fs.lstatSync(pasta, { throwIfNoEntry: false }) && fs.realpathSync(pasta) !== path.join(raizFisica, agente.slug, nome)) throw new Error('destino');
    }
  }
  criarRecursosEmpresa({ config: { agentesPath, dataDir }, registro }).restaurarProjecoes();
} catch {
  process.stderr.write('Confira o catálogo, as casas registradas e as permissões antes de religar os agentes.\n');
  process.exitCode = 1;
}

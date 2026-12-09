'use strict';

const { criarRegistro } = require('../lib/registro');
const { criarRecursosEmpresa } = require('../lib/recursos-empresa');
const [agentesPath, dataDir] = process.argv.slice(2);
try {
  const registro = criarRegistro({ caminho: agentesPath, log: () => {} });
  criarRecursosEmpresa({ config: { agentesPath, dataDir }, registro }).restaurarProjecoes();
} catch {
  process.stderr.write('Confira o catálogo, as casas registradas e as permissões antes de religar os agentes.\n');
  process.exitCode = 1;
}

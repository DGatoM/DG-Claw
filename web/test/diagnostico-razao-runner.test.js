'use strict';
require('./pasta-temporaria');
const test = require('node:test');
const assert = require('node:assert/strict');
const U = require('../lib/diagnostico/util');

test('razaoRunner aceita os motivos de resposta de sistema do runner e o antigo, e nada de texto livre', () => {
  const ok = [
    'hook:StopFailure rate_limit',
    'hook:StopFailure rate_limit (limite)',
    'hook:StopFailure oauth_org_not_allowed (assinatura)',
    'hook:StopFailure (sobrecarga)',
    'hook:StopFailure com pergunta aberta server_error (sobrecarga)',
    'hook:StopFailure com pergunta aberta (login)',
    'transcript:erro do sistema (erro_api)',
  ];
  for (const m of ok) assert.equal(U.dentro(m, U.ENUMS.razaoRunner), m, m);
  const ruim = ['hook:StopFailure codigo-novo (limite)', 'hook:StopFailure rate_limit (limite) extra', 'transcript:erro do sistema (outra)'];
  for (const m of ruim) assert.equal(U.dentro(m, U.ENUMS.razaoRunner), null, m);
});

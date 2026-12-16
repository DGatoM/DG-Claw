# Erros conhecidos do DG Claw

Registro curto dos erros que já foram resolvidos, para não serem investigados de novo.
Antes de corrigir um erro, procure o sintoma aqui (`grep -i "<trecho da mensagem>" docs/ERROS.md`).
Depois de resolver, acrescente uma entrada no topo.

Formato: `### AAAA-MM-DD - <sintoma curto>` + Sintoma / Causa / Correção / Regra.

---

### 2026-12-16 - Endereço e chave do WAHA vindos de cofres diferentes (PR #236)
- **Sintoma:** com `WAHA_API_KEY` num cofre e `WAHA_BASE_URL` no outro, a chave ia para um endereço que nunca foi
  cadastrado junto com ela. A revisão adversarial do PR #236 apontou a troca da URL nas rodadas 2 a 11.
- **Causa:** o ambiente do agente junta o cofre global (`/run/dgclaw/cofre/global.env`) e depois o do agente
  (`cofre.env`), na ordem de `container/units/dgclaw-runner.service`, e o adaptador usava o par do jeito que chegava.
- **Correção:** `canais/whatsapp/lib/provedor-envio.mjs` descobre a origem de cada nome pelos arquivos só de nomes que a
  unidade gera como root (`/run/dgclaw-cofre-nomes`, os dois cofres; `/run/dgclaw-cofre-pessoais`, só o do agente).
  `WAHA_BASE_URL`, `WAHA_API_KEY` e, se houver, as duas chaves do Cloudflare Access precisam vir do mesmo cofre. Se não
  vierem, ou se a origem não for identificada, o WAHA não é criado, nenhum outro provedor é tentado e o envio para com
  `WAHA_COFRES_MISTURADOS` (nenhuma chamada de rede). Lista de nomes ausente conta como origem desconhecida: o
  `cofre-nomes.sh` grava arquivo vazio quando o cofre não existe, então faltar o arquivo é falha da geração. Os
  arquivos de nomes e o ambiente são refeitos no mesmo reinício do agente que aplica o cofre.
- **Regra:** credencial que vai para um endereço configurável precisa vir do mesmo cofre que o endereço. Caminho de
  arquivo que decide segurança é fixo no código, nunca vem de variável de ambiente do agente. Conflito de configuração
  para o envio; não troca o provedor que o dono escolheu.

### 2026-12-16 - Erro 5xx no envio pelo WAHA dizia "tente mais tarde" (PR #236)
- **Sintoma:** HTTP 502/504 no `POST /api/sendText` gravava no PARADO "erro no servidor do WAHA; tente mais tarde".
- **Causa:** o adaptador usava a mesma dica para consulta e envio. Num envio, 5xx de proxy, tempo esgotado ou resposta
  ilegível podem chegar depois de a mensagem já ter saído; a dica levava o dono a liberar e repetir uma mensagem entregue.
- **Correção:** no envio esses casos dizem "a entrega ficou incerta: confira a conversa no celular antes de liberar os
  envios"; "tente mais tarde" ficou só na consulta de grupos. A trava e o PENDENTE do `envio-seguro.mjs` não mudaram.
- **Regra:** em operação que não é idempotente (envio), erro sem resposta clara é entrega incerta, nunca retentável.
  Só recusa explícita (4xx) diz que nada saiu.

### 2026-12-07 - Rotina injetada fica parada na caixa de entrada sem enviar
- **Sintoma:** o journal do timer da rotina diz `[dgclaw-inject] injetado em /dev/pts/N (pid P)`,
  mas o turno não começa. O texto fica escrito na caixa do Claude Code e só é enviado quando a
  injeção seguinte, no mesmo pts, dá Enter (no caso observado, a rotina das 07:00, com cerca de
  1.100 caracteres e `--require-idle`, só saiu às 08:30). Intermitente: três vezes em quatro semanas.
- **Causa:** no modo tiocsti, `scripts/_lib/inject.py` digitava o texto inteiro por TIOCSTI,
  esperava 1 s fixo e mandava um único `\r`. Com texto longo, o TUI trata a rajada como colagem e
  às vezes ainda está processando quando o `\r` chega, e o Enter se perde. Nada conferia se a
  mensagem tinha saído, então o log dizia "injetado" mesmo assim.
- **Correção:** a espera antes do Enter passou a ser proporcional ao tamanho do texto
  (`espera_antes_do_enter`: 1 s + 2 s a cada 1.000 bytes, teto de 8 s), o que ataca a causa.
  Depois do Enter, `enter_conferido` lê o transcript vivo (`live_transcript`) por até 5 s
  (`DGCLAW_INJECT_CONFIRM_SEC`, de 2 a 30 s) procurando a linha do usuário com exatamente o
  texto digitado (medido: o Claude Code grava essa linha cerca de 330 ms depois do Enter). Se a
  sessão não registrou nada, o log ganha um AVISO dizendo para abrir a sessão e dar Enter, sem
  reenviar, e a linha final passa a dizer "ENVIO NAO CONFIRMADO" em vez de só "injetado". O
  código de saída continua o da main. Fila do TUI, fim de turno, conversa alheia ou leitura
  incerta ficam como nota no log. A leitura é incremental, com teto, e só abre arquivo regular (sem atalho e sem
  travar em FIFO). Teste: `scripts/_lib/test_inject_enter.py`.
  Descartados depois de quatro rodadas de revisão adversarial: o Enter extra automático (não há
  como provar o que está na caixa no instante da tecla, e cada trava abria um caso novo) e o
  bracketed paste (o Claude Code grava a mensagem como `<pasted_content>`, o que muda o que o
  agente recebe e esconde o envelope).
- **Regra:** toda injeção de teclado numa sessão viva confere o efeito no transcript antes de
  dizer que entregou. Espera fixa entre digitar e dar Enter não serve para texto de tamanho
  variável. Tecla automática "de reforço" sem saber o que está na caixa não entra.

Registro curto de erros resolvidos: o sintoma exato, a causa confirmada, a correção e a regra que evita repetir.
Ao bater num erro, procure o sintoma aqui antes de corrigir. Cada erro resolvido vira uma entrada.

## 15/12/2026 - Card de agente novo não arranca: convite do renderizador fullscreen do Claude Code

**Sintoma.** Em agentes recém-criados, as sessões paralelas (cards) ficam paradas na colagem do pedido. O log do runner
mostra `não escrevi nada no terminal: a tela não mostra com clareza a caixa de composição (pode haver um diálogo, um menu
ou outro marcador)`. O `dgclaw-card estado` mostra `na fila: 1` e `primeiro turno ainda não observado`. Agentes antigos
funcionam normalmente.

**Causa.** O Claude Code 2.1.296 (a versão fixada na imagem) abre, em sessões novas, o convite
`Try the new fullscreen renderer?` até vê-lo 3 vezes. Agentes antigos já tinham passado por ele; os novos não. Com o
convite aberto, a colagem é engolida, e o runner, que só digita quando reconhece a caixa de mensagem na tela, esperava
para sempre.

**Correção.** O settings por sessão (`runner/src/sessao/configuracao.ts`) define `tui: "default"`. Com `tui` definido o
CLI não abre o convite, e "default" mantém o renderizador clássico (o fullscreen usa tela alternativa, que o leitor de
tela do runner não entende).

**Fora desta correção.** O convite "Teach auto mode about your environment?" do mesmo CLI aparece no meio da sessão e cai
no caminho seguro que já existe: o runner não digita numa tela que não reconhece.

**Regra.** Convite de preferência visual do CLI (como a escolha do renderizador) se resolve pelo settings da sessão, em vez
de o runner apertar teclas. Isso vale só para preferências: confirmações de confiança e de permissão continuam com o dono. Ao
subir a versão fixada do CLI na imagem, abra uma sessão nova num agente recém-criado e confira se surgiu algum diálogo
de primeira vez.

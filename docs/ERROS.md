# Erros conhecidos do DG Claw

Registro curto de erros resolvidos: o sintoma exato, a causa confirmada, a correção e a regra que evita repetir.
Ao bater num erro, procure o sintoma aqui antes de corrigir. Cada erro resolvido vira uma entrada.

## 16/12/2026 - "Load failed" na conversa e transcrição parada no iPhone em 4G

- **Sintoma.** No iPhone (Safari ou app da tela de início), em rede móvel, durante ou logo depois de
  gravar um áudio aparecem juntas as faixas "Não consegui ler os lembretes: Não consegui falar com o
  servidor (Load failed)" e "Não consegui carregar a conversa: o app não respondeu (Load failed)". A
  transcrição fica em "transcrevendo…" por mais de um minuto e termina em "a API respondeu 502 sem
  explicar o motivo".
- **Causa confirmada.** A conexão do celular cai ou trava no meio, e o servidor continua saudável.
  `Load failed` é como o Safari diz que nenhuma resposta chegou (no Chrome é "Failed to fetch").
  Como o navegador usa uma única conexão HTTP/2 para tudo, quando ela cai todas as chamadas em voo
  falham de uma vez, por isso as duas faixas aparecem juntas. Nos logs do Caddy isso aparece de dois
  jeitos:
  - `aborting with incomplete response` em `/api/v1/agents/<agente>/stream` com `context canceled`:
    é o próprio celular fechando o canal ao vivo (acontece também ao trocar de app ou bloquear a tela).
  - `readfrom tcp ...->127.0.0.1:8300: i/o timeout` com status 502 em `POST /api/v1/transcribe` ou
    `/upload`, depois de 60 a 90 s: o celular parou de mandar o corpo do envio, e o `read_body_idle`
    do Caddy (1 min por padrão) cortou. Já foi visto com envio de 149 KB, o que mostra conexão morta,
    e não lenta.
  O painel piorava o quadro: a transcrição usava `fetch` sem prazo nem nova tentativa, a faixa de erro
  da conversa não sumia quando a conexão voltava, a faixa de lembretes acusava erro já na primeira
  falha do polling, e o áudio era gravado sem limite de bitrate (um áudio longo chegou a 16 MB).
- **Correção.** No painel: a transcrição sobe por XHR com progresso, vigia de envio parado (25 s sem
  progresso) e, em qualquer falha, o botão "Tentar de novo" com o mesmo áudio. Não há repetição
  automática: o servidor não deduplica por `cliente_id`, e o navegador não tem como provar que o
  provedor ainda não foi chamado, então repetir sozinho poderia transcrever o mesmo áudio duas vezes; a gravação usa 48 kbps; a faixa da conversa some quando
  um carregamento dá certo; a faixa de lembretes só acusa falha de rede a partir da segunda seguida.
  Não se mexe no `read_body_idle` do Caddy: subir o prazo só faria o envio morto esperar mais.
- **Regra.** Toda chamada que o celular faz para o servidor tem prazo, e envio grande tem vigia de
  progresso e nova tentativa pela mão da pessoa quando repetir pode custar em dobro. Faixa de erro de conexão some sozinha quando a conexão volta. Para
  diagnosticar, o Caddy não guarda log de acesso: procure no `journalctl -u caddy` os `aborting` e os
  `i/o timeout` com a URI, o `User-Agent` e a `duration`, e cruze com as linhas `Auditoria` do
  `journalctl -u dgclaw-web`.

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

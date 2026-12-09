# Gravação à prova de queda

Um áudio gravado na conversa (o botão do microfone) não se perde mais se a página cair no meio: a trava de
inatividade, a sessão expirada, o app fechado pelo sistema ou a internet que sumiu. Enquanto a pessoa grava, a tela
guarda o áudio em dois lugares, e na abertura seguinte oferece recuperá-lo.

## Como funciona

- **Duas cópias.** A cada pedaço que o gravador entrega (um por segundo), a tela o guarda no aparelho (IndexedDB, banco
  `dg-gravacoes`) e, a cada 6 segundos, sobe ao servidor o lote dos pedaços novos. Sem rede, sessão expirada ou tela
  travada, a gravação continua e os lotes sobem quando der.
- **Fim normal.** Ao parar, o que faltava sobe, o áudio inteiro vai para `POST /api/v1/transcribe` com o mesmo código
  da gravação (`cliente_id`), o servidor apaga a cópia parcial e a tela limpa a cópia do aparelho.
- **Fim por queda.** Na próxima abertura da conversa aparece a faixa "Recuperar áudio de X min?" com os botões
  **Recuperar** e **Descartar**. Recuperar monta o áudio, transcreve e entrega ao agente agora. Se o aparelho tem
  pedaços que o servidor não tem, a tela sobe o que falta antes.
- **Sem abrir o app.** Uma gravação parada há mais de 10 minutos é recuperada e entregue ao agente sozinha, por uma
  varredura do servidor a cada minuto. A mensagem chega com `(áudio recuperado após o app fechar)` na frente.
- **Nada acumula.** Entregue, finalizada ou descartada, a pasta da gravação é apagada na hora. Qualquer gravação
  guardada há mais de 7 dias é apagada, seja qual for o estado.

## Quem enxerga o quê

A gravação é do titular da sessão: o dono ou cada colaborador. Outra sessão do mesmo titular (reabrir o app no
celular depois de gravar no computador) enxerga e recupera. O colaborador só enxerga as gravações dele e só do agente
dele, qualquer que seja o `agent_id` pedido. Para quem não é o titular a gravação "não existe" (`404`). Chave de API
não alcança estas rotas (a chave só lê o diagnóstico). A entrega usa o mesmo caminho do `/send`: filtro de
anonimização, o nome do colaborador que gravou e a mesma regra de duplicidade.

## O cadeado

As rotas passam pelo mesmo login e pelo mesmo cadeado das outras rotas da conversa: com a tela travada, todas
respondem `423`. Não há exceção. A gravação que estava no meio fica guardada no aparelho e no servidor, e os lotes
voltam a subir depois de destravar. Ver [CADEADO.md](CADEADO.md) para o que conta como uso.

## Rotas (`/api/v1/gravacoes`)

Todas pedem a sessão de quem entrou pelo painel. A escrita segue a checagem de `Origin` de sempre. Erros voltam em
português, com `{ "ok": false, "erro": "..." }` e o status certo. O código da gravação (`gid`) tem de 8 a 64
caracteres entre letras, números, `-` e `_`; qualquer outra coisa é `400`.

| Rota | O que faz |
| --- | --- |
| `GET /api/v1/gravacoes?agent_id=` | as gravações abertas do titular (`gravando`, `entregando`, `falhou`), com `pedacos`, `duracao_s`, `bytes`, `estado`, `motivo` e `parado_ha_s` |
| `POST /api/v1/gravacoes/:gid/pedacos?de=N&ate=M&agent_id=` | corpo binário com os pedaços `N` a `M` (contando de 0), `Content-Type` do gravador (`audio/webm`, `audio/mp4`...). Entra só se `N` é o próximo (`N = ate do servidor + 1`); repetido responde `200` com `repetido: true`; buraco ou sobreposição responde `409` com o `ate` do servidor |
| `GET /api/v1/gravacoes/:gid` | uma gravação do titular |
| `POST /api/v1/gravacoes/:gid/finalizar` | a tela mandou o áudio inteiro pelo fluxo normal: apaga a cópia parcial (repetir não dá erro) |
| `POST /api/v1/gravacoes/:gid/recuperar` | monta, transcreve e entrega ao agente agora; se a transcrição ou a entrega falham, a gravação vira `falhou`, com o motivo, e continua guardada |
| `DELETE /api/v1/gravacoes/:gid` | descarta (repetir não dá erro) |

## Limites

| O quê | Limite |
| --- | --- |
| Gravação inteira | 25 MB (o que o serviço de transcrição aceita); passou disso, o que já está guardado continua recuperável |
| Um lote | 8 MB (a tela manda até 4 MB por vez) |
| Gravações abertas por pessoa | 5 |
| Gravação parada até virar órfã | 10 minutos |
| Retenção máxima | 7 dias |

## Montagem do áudio

Com o `ffmpeg` instalado no servidor, os lotes são remontados sem recodificar (`-c copy`); se isso falhar, o áudio é
recodificado. Sem o `ffmpeg` (ele é opcional), os lotes são juntados na ordem, que é o suficiente para os formatos
do gravador do navegador. O `ffmpeg` roda sem shell, com tempo limite e só sobre arquivos da pasta da gravação.

## Onde fica no disco

`<DGCLAW_WEB_DATA>/gravacoes/<gid>/` (pasta 0700, arquivos 0600): `meta.json` (titular, agente, estado, até que
pedaço o servidor tem) e o áudio. O texto transcrito e o conteúdo do áudio nunca vão para o log.

## Se algo der errado

- **A faixa "Recuperar" não aparece e o áudio sumiu.** Só funciona se pelo menos um lote subiu ou o aparelho guardou
  pedaços. Em navegação privada o iPhone pode não guardar no aparelho; a cópia do servidor continua valendo.
- **A recuperação falha com "não consegui transcrever".** Confira a chave de transcrição no `web.env`
  (`GROQ_API_KEY`, `ELEVENLABS_API_KEY` ou `OPENAI_API_KEY`). A gravação fica guardada: depois de corrigir, toque em
  Recuperar de novo.
- **O servidor reiniciou no meio da entrega.** A gravação aparece como `falhou`. Confira a conversa antes de
  recuperar de novo, para não duplicar a mensagem.

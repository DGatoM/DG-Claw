# Gravação à prova de queda

Um áudio gravado na conversa (o botão do microfone) não se perde mais se a página cair no meio: a trava de
inatividade, a sessão expirada, o app fechado pelo sistema ou a internet que sumiu. Enquanto a pessoa grava, a tela
guarda o áudio no próprio aparelho e, na abertura seguinte, oferece recuperá-lo. Nada da gravação fica no servidor.

## Como funciona

- **Cópia no aparelho.** A cada pedaço que o gravador entrega (um por segundo), a tela o guarda no IndexedDB do
  navegador (banco `dg-gravacoes`). Sem rede, sessão expirada ou tela travada, a gravação continua do mesmo jeito.
- **Fim normal.** Ao parar, o áudio inteiro vai para `POST /api/v1/transcribe`, como sempre. A cópia do aparelho só é
  apagada depois que a mensagem com o texto é enviada com sucesso: no envio direto, quando o `/send` responde; no modo
  de revisão, quando a pessoa envia o texto revisado. Enquanto isso a gravação fica fora da faixa de recuperação (a
  tela sabe, na memória, que ela está em uso). O `cliente_id` desse `/send` é `grav-<código da gravação>`.
- **Fim por queda.** Na próxima abertura da conversa aparece a faixa "Recuperar áudio de X min?", com os botões
  **Recuperar** e **Descartar**, para as gravações deste aparelho, desta conta e deste agente. Uma gravação mexida há
  menos de 90 segundos não aparece (pode estar sendo gravada em outra janela); a tela confere de novo quando o prazo
  dela vence.
- **Recuperar.** A tela monta o áudio com os pedaços guardados, manda pelo mesmo `POST /api/v1/transcribe` do fluxo
  normal e envia pelo mesmo caminho do envio normal (o `/send`, com o filtro de anonimização, o nome de quem enviou e a
  regra de duplicidade de sempre). O texto vai com `(áudio recuperado após o app fechar) ` na frente, seguido da marca
  de áudio transcrito. O `cliente_id` é o mesmo do envio direto (`grav-<código>`): se um dos dois já tiver ido, o
  servidor reconhece o repetido e não entrega duas vezes. A cópia do aparelho só sai depois que o `/send` dá certo.
- **Já pode ter sido enviado.** Antes do `/send` da recuperação a gravação é marcada como `enviando` no aparelho. Se a
  página reabrir com uma gravação assim, a faixa diz "Este áudio pode já ter sido enviado. Recuperar mesmo assim?".
- **Buraco no meio.** O áudio só serve do primeiro pedaço até o primeiro que falta. Se faltar um trecho no meio (por
  exemplo, falta de espaço no aparelho), a tela recupera só o começo e avisa "falta um trecho no meio; vou recuperar só
  até X min".
- **Descartar.** Apaga a cópia do aparelho. Se a limpeza falhar, a tela mostra o motivo e a gravação continua guardada.

## Privacidade e limpeza

A cópia fica no aparelho de quem gravou, num banco separado por conta e por agente: outra pessoa que use o mesmo
navegador não vê o áudio. Não há criptografia própria; vale a proteção do navegador e do aparelho.

- Gravações paradas há mais de 7 dias são apagadas quando a conversa abre.
- Sair da conta apaga o banco `dg-gravacoes` inteiro: no botão Sair da conversa, no link de sair e no "Entrar com a
  senha" da tela travada. A tela só considera apagado quando o navegador confirma. Se outra janela ainda segura o
  banco, o apagar fica pendente e vale quando ela soltar (a conexão da conversa se fecha sozinha para não bloquear).
- Descartar e enviar com sucesso apagam a gravação na hora.

## O cadeado e a sessão

O servidor não participa da gravação, então o cadeado não muda nada nela: gravar, recuperar e descartar funcionam
como o resto da conversa (o envio e a transcrição passam pelo login e pelo cadeado de sempre).

- A conversa ocupada conta como uso do cadeado sem toque na tela (ver [CADEADO.md](CADEADO.md)): gravando de verdade,
  ouvindo a voz do agente com o som tocando e esperando a resposta por até 20 minutos.
- Destravar não recarrega a página: a gravação em curso continua.
- Sessão expirada com a tela à vista: uma cobertura opaca com "Entrar de novo", que pausa todo som da página. O
  microfone continua gravando por baixo e a gravação fica guardada no aparelho.

## Limites

| O quê | Limite |
| --- | --- |
| Áudio enviado à transcrição | 25 MB (o que o serviço de transcrição aceita); acima disso a recuperação falha com o motivo e a cópia fica guardada |
| Retenção no aparelho | 7 dias |
| Gravação mexida há menos de | 90 segundos: não aparece na faixa |

## Se algo der errado

- **A faixa "Recuperar" não aparece e o áudio sumiu.** Só funciona se o aparelho guardou pelo menos um pedaço. Em
  navegação privada o iPhone pode não guardar nada; a tela avisa na hora ("Não consegui guardar a gravação neste
  aparelho") e a gravação segue sem poder ser recuperada.
- **A recuperação falha com "não consegui transcrever".** Confira a chave de transcrição no `web.env`
  (`GROQ_API_KEY`, `ELEVENLABS_API_KEY` ou `OPENAI_API_KEY`). A gravação fica guardada: depois de corrigir, toque em
  Recuperar de novo.
- **O envio falhou depois de transcrever.** A gravação continua guardada e marcada como `enviando`; a faixa vai
  perguntar antes de recuperar de novo. Confira a conversa antes, para não duplicar a mensagem.

# Gravação à prova de queda

Um áudio gravado na conversa (o botão do microfone) não se perde mais se a página cair no meio: a trava de
inatividade, a sessão expirada, o app fechado pelo sistema ou a internet que sumiu. Enquanto a pessoa grava, a tela
guarda o áudio no próprio aparelho e, na abertura seguinte, oferece recuperá-lo. Nada da gravação fica no servidor, e
recuperar nunca envia nada ao agente: o texto vai para o campo de mensagem e quem envia é a pessoa, depois de revisar.

## Como funciona

- **Cópia no aparelho.** A cada pedaço que o gravador entrega (um por segundo), a tela o guarda no IndexedDB do
  navegador (banco `dg-gravacoes`). Sem rede, sessão expirada ou tela travada, a gravação continua do mesmo jeito.
- **Fim normal.** Ao parar, o áudio inteiro vai para `POST /api/v1/transcribe`, como sempre. Com o envio direto, a cópia
  do aparelho só é apagada quando o `/send` da mensagem responde com sucesso (o `cliente_id` desse envio é
  `grav-<código da gravação>`, e o servidor reconhece o repetido). No modo de revisão, o texto vai para o campo e a cópia
  é apagada quando a pessoa envia a mensagem do campo com sucesso. Se o envio falhar, a cópia fica.
- **Fim por queda.** Na próxima abertura da conversa aparece a faixa "Recuperar áudio de X min do agente Y, gravado em
  dd/mm/aaaa hh:mm?", com os botões **Recuperar** e **Descartar**, para as gravações deste aparelho, desta conta e deste
  agente. A faixa diz, antes do toque, quanto áudio será recuperado, e avisa se falta um trecho no meio.
- **Recuperar.** A tela monta o áudio com os pedaços guardados e manda pelo mesmo `POST /api/v1/transcribe` do fluxo
  normal. O texto entra no campo de mensagem (somando ao que já estiver lá), com `(áudio recuperado após o app fechar) `
  na frente, ou `(áudio recuperado após o app fechar; falta um trecho no meio) ` se houver buraco. Nada é enviado ao
  agente: a pessoa lê, corrige e envia. Se a transcrição falhar, a cópia fica, a faixa continua com Recuperar e a tela
  mostra o erro.
- **Buraco no meio.** O áudio só serve do primeiro pedaço até o primeiro que falta (por exemplo, falta de espaço no
  aparelho). A tela recupera só o começo e avisa "falta um trecho no meio; vou recuperar só até X min".
- **Descartar.** Apaga a cópia do aparelho. Se a limpeza falhar, a tela mostra o motivo e a gravação continua guardada.

## Quando a cópia do aparelho é apagada

Só em quatro casos:

1. a mensagem que contém aquele áudio foi enviada com sucesso (envio direto, ou o envio do campo onde ficou o texto
   revisado ou recuperado);
2. a pessoa tocou em **Descartar**;
3. passaram 7 dias (a limpeza roda quando a conversa abre);
4. a pessoa **saiu da conta de propósito** (botão Sair do menu, link de sair, "Entrar com a senha" da tela travada, Sair da
   troca de senha).

Transcrição que falha, texto recuperado para o campo, campo esvaziado sem enviar e envio que falha não apagam. Se a
pessoa apagar o texto do campo sem enviar, a cópia continua e volta a aparecer na faixa. Sessão expirada, erro 401 ou abrir
a tela de login também não apagam nada: a sessão que expira no meio de uma gravação é o caso que a função protege, e
depois de entrar de novo com a mesma conta a faixa oferece a recuperação.

## Saída da conta

Uma função só (`limpa-gravacoes.js`, carregada pelo menu da casca, pela conversa, pela troca de senha e pela tela
travada) cuida da saída: (1) avisa as outras abas pelo `BroadcastChannel` `dg-gravacoes` para pararem de guardar (a aba
que recebe fecha o banco e só volta a guardar depois de recarregar); (2) pede `indexedDB.deleteDatabase('dg-gravacoes')`.
Só o `onsuccess` conta como apagado. Se outra janela ainda segura o banco (`onblocked`), a função espera até uns 3
segundos e a saída segue mesmo assim, com um aviso no console: sair não fica preso por causa disso.

## Entre abas

A aba que está gravando, e enquanto o texto dela está no campo para revisão, segura um lock do navegador
(`navigator.locks`, nome `dg-grav-<código>`) até a cópia ser apagada ou a aba fechar. A faixa só lista gravações cujo lock
não está tomado, e confere de novo no toque de Recuperar e de Descartar (se outra aba a usa, a tela avisa "Esta gravação
está em uso em outra aba."). Uma página que cai solta o lock na hora, então a recuperação não espera. Em navegador sem
Web Locks vale a regra dos 90 segundos: uma gravação mexida há menos que isso não aparece (pode estar rolando em outra
janela), e a tela confere de novo quando o prazo vence.

## Quem enxerga

A cópia fica no aparelho de quem gravou, num banco compartilhado pelo navegador, e cada gravação leva o nome da conta
(o usuário do login) e o agente: a faixa só lista as da conta e do agente abertos. O servidor não expõe um identificador
estável da pessoa nem da instância do agente além disso, então a conferência final é humana: a faixa mostra o agente e a
data, e o texto passa pelo campo, onde a pessoa lê antes de enviar. Não há criptografia própria; vale a proteção do
navegador e do aparelho.

## O cadeado e a sessão

O servidor não participa da gravação, então o cadeado não muda nada nela: gravar, recuperar e descartar funcionam
como o resto da conversa (a transcrição e o envio passam pelo login e pelo cadeado de sempre).

- A conversa ocupada conta como uso do cadeado sem toque na tela (ver [CADEADO.md](CADEADO.md)): gravando de verdade,
  ouvindo a voz do agente com o som tocando e esperando a resposta por até 20 minutos.
- Destravar não recarrega a página: a gravação em curso continua.
- Nenhum caminho automático recarrega a página ou leva ao login com a tela à vista. Sessão expirada com a tela à vista:
  uma cobertura opaca com "Entrar de novo", que pausa todo som da página e cancela a fila de leitura em voz alta. O
  microfone continua gravando por baixo e a gravação fica guardada no aparelho.

## Limites

| O quê | Limite |
| --- | --- |
| Áudio enviado à transcrição | 25 MB (o que o serviço de transcrição aceita); acima disso a recuperação falha com o motivo e a cópia fica guardada |
| Retenção no aparelho | 7 dias |
| Sem Web Locks: gravação mexida há menos de | 90 segundos: não aparece na faixa |

## Se algo der errado

- **A faixa "Recuperar" não aparece e o áudio sumiu.** Só funciona se o aparelho guardou pelo menos um pedaço. Em
  navegação privada o iPhone pode não guardar nada; a tela avisa na hora ("Não consegui guardar a gravação neste
  aparelho") e a gravação segue sem poder ser recuperada.
- **A recuperação falha com "não consegui transcrever".** Confira a chave de transcrição no `web.env`
  (`GROQ_API_KEY`, `ELEVENLABS_API_KEY` ou `OPENAI_API_KEY`). A gravação fica guardada: depois de corrigir, toque em
  Recuperar de novo.
- **"Esta gravação está em uso em outra aba."** Outra aba da conversa está gravando, ou tem o texto dela no campo.
  Termine ali (envie ou esvazie o campo) e volte.

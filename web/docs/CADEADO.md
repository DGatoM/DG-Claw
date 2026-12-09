# Face ID: o cadeado do DG Claw

O Face ID é uma trava opcional do painel web. Com ela ligada num aparelho, a tela trava sozinha depois de alguns
minutos sem uso e só volta com o rosto, a digital ou o código do aparelho (uma passkey, o padrão WebAuthn).
Quem não ligar não percebe nada. O nome muda conforme o aparelho: Face ID no iPhone, Touch ID no Mac, biometria
nos outros.

Este documento serve para a pessoa e para o agente que a ajuda. As rotas ficam em `GET /api/v1/cadeado/docs.md`.

## Como funciona

- **É por aparelho.** Ao ligar, o servidor grava no navegador o cookie `dgclaw_aparelho` (HttpOnly, SameSite=Lax,
  `Secure` quando o painel está em HTTPS, válido por mais de um ano). No servidor fica só o hash desse valor, junto
  da passkey. A sessão só trava quando o pedido traz esse cookie ligado a uma passkey da mesma pessoa. O computador
  de quem não ligou, ou um navegador novo, não trava.
- **Vale para o dono e para cada colaborador.** Cada um tem as próprias passkeys e o próprio tempo de trava, e não
  enxerga as dos outros. Se o dono revoga um colaborador, as passkeys dele são apagadas.
- **O Face ID nunca faz login.** Ele só destrava uma sessão que já entrou com a senha, e a passkey tem de ser da
  pessoa dessa sessão. Quem não está logado não consegue nada com ele.
- **Uma passkey pode valer em vários aparelhos.** A passkey sincronizada (iCloud, por exemplo) criada no iPhone aparece também no
  Mac, e o navegador do Mac recusa criar uma segunda com o mesmo identificador. Por isso, quando já existe passkey para o endereço
  e o aparelho ainda não está ligado, a tela Face ID oferece "Usar minha passkey neste aparelho" (rota `POST /aparelho`), que
  confirma com a passkey existente e liga o aparelho a ela. Cada passkey guarda a lista dos aparelhos ligados (`aparelhos`;
  o campo antigo `aparelho_hash` é convertido na leitura, sem perder ninguém). Remover a passkey encerra as sessões de todos os
  aparelhos dela que nenhuma outra passkey da pessoa cobre.
- **A exigência fica presa à sessão, no servidor.** Quando a sessão se liga a um aparelho (ao ligar o Face ID, ao destravar, ao entrar com a senha ou na primeira vez em que um pedido dela traz o cookie válido), o servidor passa a exigir o cadeado dessa sessão. Apagar ou adulterar o cookie `dgclaw_aparelho` depois disso não destrava nada: o cookie só serve para criar a ligação, nunca para desfazê-la. A ligação dura até a sessão expirar, inclusive se o painel reiniciar.
- **A remoção grava na ordem certa.** Primeiro as sessões dos aparelhos são encerradas e o `sessoes.json` é gravado; só então a
  passkey sai do `passkeys.json`. Se o disco não aceitar o primeiro passo, a passkey não é removida e a resposta é 500 (as
  sessões já caíram na memória e repetir a remoção regrava o que faltou). Se falhar o segundo, a resposta é 500 dizendo que as
  sessões já caíram e que a remoção do cadastro precisa ser repetida. Nunca se responde "removido" com a sessão podendo voltar
  depois de um reinício.
- **Remover um aparelho encerra as sessões dele.** Ao remover o último Face ID de um aparelho, o servidor encerra as sessões presas a ele (elas voltam ao login), fecha o stream da conversa e a Tela (WebSocket) abertos por elas, e a resposta traz `sessoes_encerradas`. A sessão de quem está removendo continua se for do mesmo aparelho (e fica sem o cadeado); se for de outro aparelho, nada muda para ela. Se o aparelho ainda tiver outra passkey da mesma pessoa, nada é encerrado.
- **A senha é a saída.** Na tela travada, "Entrar com a senha" encerra a sessão e leva ao login; entrar com a senha
  cria uma sessão já destravada. Serve para aparelho sem biometria, Face ID falhando ou passkey apagada.
- **O tempo conta uso de verdade.** A tela avisa o servidor quando a pessoa toca, digita ou rola, no máximo uma
  vez a cada 20 segundos. O servidor sempre conta o aviso como uso; só a gravação em disco é limitada a uma por minuto. O que roda em segundo plano (atualizar a conversa, o stream) não conta. A conversa visível e ocupada também conta, sem precisar tocar: gravar um áudio (com o gravador já rodando), ouvir a voz do agente (só com o som tocando de verdade: pausado, não conta) e esperar a resposta dele (por até 20 minutos) avisam o uso a cada 30 segundos (só com a tela à vista e destravada; escondida, nada conta). Antes disso uma gravação longa travava a tela no meio. O padrão é 15 minutos; a
  pessoa escolhe de 1 a 120. A cada uso o servidor grava o instante em que a sessão trava (o uso mais o tempo configurado
  naquele momento). Mudar o tempo depois vale a partir do próximo uso de cada sessão, para mais ou para menos: não destrava
  ninguém que já venceu e não trava de repente quem está em uso. Uma sessão vencida só reabre com o Face ID ou com a senha,
  mesmo que o tempo seja aumentado ou que os ajustes se percam. Com o `passkeys.json` ilegível, toda sessão que já estava no
  estado vale como vencida e só a senha reabre (a sessão nova, criada pela senha, nasce destravada).

- **Destravar não recarrega a conversa.** Depois do Face ID a página continua a mesma: o stream e a conversa são religados
  sozinhos, e o que estava na tela (um texto digitado, uma gravação, um envio em curso) fica. Se a conversa não conseguir se
  religar, ela tenta de novo a cada 5 segundos, sem recarregar. A página só é recarregada sozinha com a tela ESCONDIDA e a
  conversa livre (sem gravação, texto no campo ou envio em curso); com a tela à vista nenhum caminho automático recarrega
  nem leva a outra página. A página `/cadeado` continua levando de volta ao endereço de origem.
- **Sessão expirada com a tela à vista não tira a pessoa dela.** Em vez de levar ao login de surpresa, a tela é coberta por
  uma camada opaca, sem nada clicável por baixo, com o botão "Entrar de novo". Ao aparecer, a cobertura pausa todo som e
  vídeo da página, cancela a fila de leitura em voz alta e esvazia os quadros dos visuais da conversa (voltam ao
  Continuar). Se há algo só na memória da página (gravação em andamento, áudio ainda sem texto, texto no campo, anexos ou
  envios em curso), "Entrar de novo" NÃO navega esta aba: abre o login numa aba nova, e a cobertura passa a pedir "Depois
  de entrar na outra aba, volte aqui e toque em Continuar". Continuar confere a sessão (`GET /api/v1/agents`): com
  `200` tira a cobertura e a conversa se religa sem recarregar; com `401` a cobertura fica com a mensagem. A gravação
  continuou por baixo e, quando a pessoa parar, segue o fluxo normal (transcrever e enviar) já com a sessão nova; se a
  transcrição de um áudio parado der `401`, o áudio fica em memória e o "Tentar de novo" o reaproveita depois do
  Continuar. Sem nada a preservar, o botão navega esta aba como sempre. Só com a tela escondida e a conversa livre a
  página vai ao login sozinha. Se o `trava.js` não carregou, a própria conversa mostra uma cobertura mínima equivalente.
  A gravação nunca é guardada fora da memória da página: fechar a aba durante a gravação perde o áudio.
- **Sem rede, a tela também cobre.** Quando o prazo acaba, a própria tela se cobre sem esperar o servidor e só se descobre quando o servidor confirma que a sessão está destravada. Sem conexão, ela avisa que precisa de internet para destravar.

## O que trava

O servidor decide, em todas as telas. Com a sessão travada:

| Pedido | Resposta |
| --- | --- |
| Página (HTML) | redireciona para `/cadeado?next=<página>` |
| `/api/...` | `423` com `{ "ok": false, "erro": "...", "travado": true }` |
| `/p/<agente>/...` | redireciona se for página, `423` se for chamada |
| WebSocket | recusado com `423` ao abrir; o que já estava aberto (a Tela do agente) cai em até 30 s depois de travar |
| Stream da conversa | para e manda `event: travado` |

Passam mesmo travada: `GET /cadeado`, os arquivos estáticos (CSS, JS, ícones), `GET /api/v1/cadeado/estado`,
`GET /api/v1/cadeado/verificar/opcoes`, `POST /api/v1/cadeado/verificar`, `/sair` e `/login`. A caixa dos agentes
(o `dgclaw-api` dentro do container) e os pedidos internos nunca travam, e não alcançam as rotas do Face ID.

## Verificação no servidor

Tudo é conferido no servidor, nada é confiado à tela: desafio aleatório de uso único (2 minutos, preso à sessão e
ao tipo), `type`, `challenge`, `origin` igual ao endereço do painel, `rpIdHash`, flags de presença (UP) e de
verificação do usuário (UV), assinatura (ES256 ou RS256 com RSA de 2048 bits ou mais) e contador (que não pode
voltar). Passkey sincronizada pela conta (backup eligible) é aceita. Cada sessão tem no máximo 8 desafios abertos e
10 tentativas recusadas em 10 minutos (por IP, 20); passado disso a resposta é `429`.

## Rotas (`/api/v1/cadeado`)

Todas pedem a sessão de quem entrou pelo painel. A escrita segue a checagem de `Origin` de sempre. Erros voltam em
português, com `{ "ok": false, "erro": "...", "motivo": "..." }` e o status certo.

| Rota | O que faz |
| --- | --- |
| `GET /estado` | `ativo` (este aparelho tem Face ID), `travado`, `trava_min`, `resta_s`, `passkeys`, `neste_aparelho`, `host`, `https`, `ambiente_erro`, `aviso` |
| `POST /uso` | a tela avisa que houve uso (no máximo a cada 20 s; o servidor grava em disco no máximo 1 por minuto); sessão travada recebe `423` |
| `GET /cadastro/opcoes` | opções para criar a passkey (`publicKey`, em base64url) |
| `POST /cadastro` | `{ "nome": "iPhone da Maria", "credencial": {...} }`; grava a passkey e o cookie do aparelho |
| `GET /aparelho/opcoes` | desafio para ligar ESTE aparelho a uma passkey que a pessoa já tem (sessão destravada) |
| `POST /aparelho` | `{ "credencial": {...} }`; verifica a passkey existente (a mesma verificação completa), acrescenta este aparelho a ela, grava a marca da sessão e devolve o cookie `dgclaw_aparelho`; não cria passkey nova |
| `GET /verificar/opcoes` | desafio para destravar |
| `POST /verificar` | `{ "credencial": {...} }`; destrava a sessão |
| `GET /passkeys` | os aparelhos da pessoa (sem chave nem identificador interno) |
| `PATCH /passkeys/<id>` | `{ "nome": "..." }`, até 60 caracteres |
| `DELETE /passkeys/<id>` | remove o aparelho e encerra as sessões presas a ele (veja acima) |
| `PUT /ajustes` | `{ "trava_min": 15 }`, inteiro de 1 a 120 |
| `GET /docs.md` | este documento |

Remover uma passkey, mudar o tempo e cadastrar exigem a sessão destravada. O cadastro pede, no navegador,
`navigator.credentials.create()`, e a verificação `navigator.credentials.get()`; só a tela do painel faz isso.
Um agente não consegue ligar o Face ID por API, porque falta o aparelho: ele ajuda a pessoa a chegar na tela
**Face ID** do menu.

## Quando o Face ID não liga

- **O endereço não tem HTTPS.** O navegador só libera passkeys em endereço seguro (ou em `localhost`). Abra o painel
  pelo endereço com `https://`. Se o painel ainda está num endereço de IP, é preciso um domínio com HTTPS (veja a
  skill `trocar-dominio`). A tela Face ID explica isso quando acontece.
- **O navegador não tem WebAuthn ou o aparelho não tem biometria pronta.** A tela explica o motivo. A senha
  continua valendo: o Face ID nunca substitui a senha.
- **Mudou o endereço do painel.** A passkey fica presa ao endereço em que foi criada (o `rpId`). Depois de trocar
  de domínio, o Face ID precisa ser ligado de novo em cada aparelho. A tela Face ID mostra o endereço atual.

## Arquivos e falhas

- `passkeys.json` e `cadeado-sessoes.json` ficam na pasta de dados do Web (`DGCLAW_WEB_DATA`), com permissão 600 e
  escrita atômica. O primeiro guarda as passkeys (só a chave pública), os tempos de trava e o hash do aparelho; o
  segundo, o último uso de cada sessão (por hash do token, nunca o token).
- **Se `passkeys.json` estiver ilegível, o cadeado fecha**: continua ligado nos aparelhos que já tinham o cookie, só
  a senha destrava, e o arquivo nunca é regravado. O log e a tela dizem o caminho e o motivo. Conserte ou apague o
  arquivo e reinicie o painel (apagar remove todas as passkeys; cada pessoa liga de novo).
- **A ligação da sessão ao aparelho também é gravada em `sessoes.json`** (o registro que autentica a sessão), antes de qualquer
  promessa de cadeado: a sessão criada num aparelho com Face ID já nasce com a marca na mesma gravação; ao ligar o Face ID a
  marca é gravada antes da passkey (se falhar, nada é criado, o painel responde 500 explicando e a sessão segue normal, sem
  cadeado); ao destravar, a marca é gravada antes de destravar (se falhar, a sessão segue travada). Numa sessão antiga que
  se liga ao aparelho agora, se a gravação falhar, a sessão responde travada e a marca fica na memória até a próxima
  gravação do painel.
- **Limite aceito:** uma sessão antiga que se liga ao aparelho justamente num momento de disco cheio, seguida de um reinício
  do painel antes de qualquer gravação com sucesso, perde a marca; ela só deixa de travar se, além disso, o cookie do
  aparelho também faltar. Resolver disco cheio em geral está fora do escopo do cadeado.
- **Qualquer pedido que escreve é revalidado quando o corpo termina de chegar.** Um envio (mensagem, anexo, permissão, tarefa,
  chamada ao painel em `/p/`) começado com a tela destravada e terminado depois de ela travar recebe `423` e não faz nada. Para o
  painel em `/p/`, o dono com Face ID ligado tem o corpo lido pelo Web antes de abrir a conexão com o painel (como já era com
  o colaborador); sem Face ID nada muda.
- Corpo de pedido que demora (cadastro, nome, tempo de trava): a sessão é revalidada depois de ler o corpo e dentro da fila
  de gravação. Se ela venceu (401) ou travou nesse meio tempo (423), nada é alterado.
- Depois de reiniciar o painel, as sessões destravadas continuam (o estado está no disco). Sessão que ficou sem
  registro nasce travada nos aparelhos com Face ID.

## Para o agente que ajuda a pessoa

1. Explique em uma frase o que é: uma trava opcional com o rosto ou a digital, ligada aparelho por aparelho.
2. Mande a pessoa abrir **Face ID** no menu ☰ e tocar em "Ligar neste aparelho". Ela precisa estar no celular ou
   no computador em que quer a trava.
3. Se a tela mostrar um aviso de HTTPS, de navegador ou de biometria, leia o aviso com ela e resolva o que ele pede.
4. Nunca peça a senha da pessoa para "testar", e não tente contornar a trava de uma sessão: a saída é a senha dela.

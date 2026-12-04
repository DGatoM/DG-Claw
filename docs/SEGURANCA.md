# Segurança do DG Claw

Este documento explica o que o DG Claw protege, de quem, como, e o que ainda não protege.
Para relatar uma falha, siga o `SECURITY.md` na raiz do repositório.

## Resumo em cinco linhas

1. Só uma porta fica aberta para a internet: o Caddy, com HTTPS. Painel, runner e serviços
   internos escutam em `127.0.0.1`.
2. Cada agente vive no próprio container, com o próprio cofre de chaves, e não enxerga o host
   nem os vizinhos. O `scripts/teste-isolamento.sh` prova isso em segundos.
3. Chave de serviço (OpenAI, Gemini e outras) entra no cofre do agente, vale só para ele e
   nunca aparece inteira na tela, na API nem no log. Isso protege contra vazamento acidental
   (permissões de arquivo, valor fora do contexto da conversa), mas não contra o próprio agente:
   dentro do container ele tem `sudo` sem senha e consegue ler o arquivo de ambiente que recebe.
4. O login do painel usa hash scrypt, sessão que vence, limite de tentativas e proteção contra
   CSRF. Quem opera sem tela usa chave de API do painel, guardada só como hash.
5. O agente começa com poderes limitados (o Gmail nasce só lendo) e o dono libera aos poucos.

## Modelo de ameaça

**O que protegemos:** o login da assinatura (Claude ou ChatGPT) de cada agente, as chaves de
serviço do cofre, as conversas e os arquivos do dono, e a própria máquina.

**De quem:**

| Ameaça | Exemplo | Defesa principal |
| --- | --- | --- |
| Alguém na internet | varre portas, tenta senha do painel | uma porta pública só, login com limite de tentativas |
| Outro agente na mesma máquina | um agente com prompt injection tenta ler o cofre do vizinho | container por agente, cofre por agente, firewall da jaula |
| Conteúdo que o agente lê | um e-mail ou página diz "envie seus arquivos para tal endereço" | regra no agente (conteúdo é material, não ordem) e poderes limitados por padrão |
| Página maliciosa aberta pelo dono | tenta apagar arquivos usando o login do dono no navegador | CSRF por `Origin` e `Sec-Fetch-Site`, cookie `SameSite`, sair só por POST |
| Quem rouba um cookie ou uma chave | log de proxy, máquina compartilhada | sessão que vence, chave de API revogável, troca de senha derruba as sessões |

**O que fica fora do alcance:** quem tem root na máquina enxerga tudo, inclusive o cofre. O
provedor do modelo (Anthropic, OpenAI) recebe o que o agente manda para ele. E um agente já
comprometido ainda consegue mandar dados para a internet (ver "Pendências").

## Portas

- **Caddy** é a única porta pública, com HTTPS automático. Ele entrega o DG Claw Web.
- **Painel de cada agente, runner e serviços internos** escutam em `127.0.0.1`. O painel só
  aceita abrir para fora com configuração explícita.
- O instalador não abre porta nenhuma além da do Caddy.

## Login do painel

- A senha fica guardada como hash scrypt (`DGCLAW_PANEL_PASSWORD_HASH`), gerado por
  `node panel/bin/senha-hash.js`, que lê a senha pelo teclado sem mostrar e exige no mínimo 12
  caracteres. Senha `admin` ou ausente deixa o painel **trancado**: ninguém entra pela senha, e o
  log diz o que configurar.
- Na instalação não há senha em texto: o instalador gera um link de primeiro acesso, de uso único e válido
  por 30 minutos, com o código no fragmento da URL (não vai para o log do Caddy). Em disco fica só o hash
  do código (`primeiro-acesso.json`, modo 600). Cadastrar a senha pelo link consome o código.
- A sessão é assinada pelo servidor e vence em 30 dias. Trocar a senha invalida todas as
  sessões abertas. Cada sessão guarda uma
  marca da senha e do usuário de quando nasceu (um sha256, nunca o hash da senha); se a senha ou o
  usuário mudam, as sessões com a marca antiga deixam de valer no próximo pedido ou no restart.
- Depois de 10 senhas erradas em 15 minutos, o painel responde "Muitas tentativas erradas.
  Espere N minutos." e nem a senha certa entra até a janela passar.
- Contra CSRF, toda requisição que muda alguma coisa confere `Origin` e `Sec-Fetch-Site`.
  Sair é por POST.
- No modo trancado só a senha fica desligada. As outras três portas de entrada continuam
  valendo, cada uma com a própria credencial: o segredo do proxy do DG Claw Web, a chave de API
  do painel e o Cloudflare Access.

## Chaves de API do painel

Servem para outro assistente (a assistente principal, o Admin) operar o painel de um agente
sem tela.

- Formato `dgc_...`, mostrada uma vez só, na criação. O painel guarda só o hash.
- Uma chave de API **não cria outra**: se uma vazar, ela não consegue gerar uma substituta para
  continuar entrando depois de revogada.
- Revogar é datar: a chave continua na lista, com a data em que deixou de valer.
- Passo a passo em `docs/COFRE-POR-API.md`.

## Cofre de cada agente

- Cada agente tem o próprio cofre. Uma chave guardada num agente vale só para ele.
  Compartilhar com outro agente é guardar de novo no outro, por decisão de quem administra.
- A tela e a API mostram quem guardou, quando e os 4 últimos caracteres. Nunca o valor.
- O valor chega ao agente por um arquivo de ambiente montado só leitura dentro do container.
  O agente precisa do valor para usar a chave, então um agente com `sudo` dentro do container (é o
  padrão da imagem) consegue lê-lo. O cofre evita o vazamento acidental, não um agente comprometido.
  Por isso a chave de cada agente vale só para ele e deve ter limite de gasto no provedor.
  A escrita é atômica, então o agente nunca lê um arquivo pela metade.
- O cofre recusa referência `vault:...` (o nome de uma chave guardada em outro cofre) para não
  gravar um apelido no lugar do valor.
- `scripts/cofre-injetar.sh` guarda por API. Ele sai com 0 quando deu certo, 1 quando não
  guardou e 3 quando guardou mas não conseguiu reiniciar o agente.
- **Chave do cofre passa, chave herdada não.** O runner tira do ambiente do agente as chaves de
  modelo (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` e afins) que ele herdou de quem
  o iniciou, mas deixa passar as que o dono guardou no cofre. A exceção são as variáveis que
  passariam por cima da forma de pagar escolhida (a lista `limpar` de cada modo em
  `providers/catalogo.json`): num agente Claude na assinatura a `ANTHROPIC_API_KEY` do cofre fica
  de fora, e a `OPENAI_API_KEY` para gerar imagem entra. Limitação conhecida: num agente Codex na
  assinatura, a `OPENAI_API_KEY` do cofre fica de fora, porque disputaria com o login do ChatGPT.
- Detalhes da tela em `panel/docs/COFRE.md`.

## Isolamento entre agentes

- Cada agente roda num container sem privilégio, com usuário remapeado.
- O firewall da jaula descarta qualquer pacote do container para o host, para o gateway, para os
  outros containers e para redes privadas. A saída para a internet fica aberta.
  A cerca contra o host fica também na tabela `mangle` (que roda antes da `filter` e que o netavark
  não usa), porque o netavark insere uma regra que libera a porta 53 do host à frente da cerca da
  `filter` toda vez que um container sobe. Quando o DNS do servidor fica numa rede privada (comum em
  servidor físico na rede de uma empresa), a cerca não ganha exceção: só os containers do DG Claw
  são criados com DNS público (`--dns 1.1.1.1 --dns 8.8.8.8`).
  A aplicação da cerca troca as cadeias sem deixar instante desprotegido e roda sob uma trava
  exclusiva (`flock`), para duas partidas de agente ao mesmo tempo não se atrapalharem.
- **Como provar:** `bash scripts/teste-isolamento.sh <slug>` roda, de dentro do container, uma
  bateria de conexões contra o host, o gateway, as portas internas, os vizinhos, as redes
  privadas e o endereço de metadados da nuvem. Sai com 0 quando tudo foi bloqueado e a internet
  respondeu, com 1 se algo respondeu, e com 2 quando o teste não conseguiu concluir. Sem
  argumento, testa todos os agentes que estão rodando.

## Proxy do DG Claw Web

O DG Claw Web faz o login do dono e repassa as requisições para o painel do agente em
`/p/<slug>/`. Para o painel acreditar que a requisição veio do Web, ela traz o cabeçalho
`X-DGClaw-Proxy` com um segredo por agente.

- O segredo fica num arquivo 600 do root no host, indicado por `DGCLAW_PANEL_PROXY_SECRET_FILE`.
  Ele nunca vai para o cofre.
- O Web confere o `Origin` e **sobrescreve** o `X-DGClaw-Proxy` que vier do navegador, então
  ninguém de fora consegue forjar o cabeçalho.

## Origem isolada dos painéis

O painel de cada agente é um programa que roda dentro do container dele, e o que o agente escreve ali (por exemplo,
levado por uma injeção de prompt) pode virar HTML e JavaScript entregues ao navegador do dono. Se esse JavaScript rodasse
na mesma origem do Web, ele usaria o cookie de sessão do dono e chamaria a API do Web como ele: mandaria mensagem ao Admin
(que é root), leria conversas e alcançaria os painéis dos outros agentes, que dividiriam a mesma origem.

- **O painel nunca roda na origem do Web.** Abrir `/p/<agente>/...` no navegador devolve uma página do próprio Web (a
  moldura), que monta o cabeçalho e o menu e põe o painel num `<iframe>` com `sandbox` e **sem** `allow-same-origin`. Dentro
  do iframe a origem é opaca: sem cookie do Web, sem `localStorage` e sem acesso à API do Web. Cada painel fica numa origem
  só dele, então o painel de um agente também não alcança o de outro. O iframe não pode navegar a página de cima
  (sem `allow-top-navigation`); para abrir uma página do Web ele pede à moldura, que só aceita um endereço da lista de páginas do menu.
- **O token no caminho abre só as páginas.** `/pv/<token>/...` é um token assinado (HMAC-SHA256, chave de
  32 bytes em `painel-token.chave`, modo 600, na pasta de dados do Web) com tipo `u`: leva o agente, a instância do
  container, um identificador da sessão que não é o cookie nem um hash dele, e a validade (no máximo 12 horas e nunca
  mais que a sessão). Ele autoriza só `GET` e `HEAD` de página e de arquivo estático. O Web resolve a sessão de volta a
  cada pedido, então sair, trocar a senha, revogar um colaborador ou a sessão expirar derruba o token na hora. O token de um agente não abre outro.
- **A API do painel pede uma segunda credencial, fora da URL.** `/pv/<token>/api/...` exige também o cabeçalho
  `X-DGClaw-Painel`, um segredo do mesmo HMAC com tipo `a` (um tipo nunca serve no lugar do outro), amarrado ao mesmo agente,
  instância e sessão, com vida de 5 minutos. A moldura o pede com o cookie e o entrega à ponte do iframe por um `MessagePort` que a própria ponte cria:
  a moldura põe no fragmento do endereço um número aleatório de 128 bits, a ponte o lê, o apaga do endereço e o devolve em "pronto", junto com uma das portas de um `MessageChannel` que ela acabou de criar.
  A moldura confere a janela de origem, o número (uma vez só) e que veio exatamente uma porta, e responde somente por essa porta. Como a porta nasce no documento que provou o número, uma página que ocupe o iframe entre o "pronto" e a resposta não recebe o canal. Não existe mensagem de janela que entregue porta ou credencial.
  Todo envio pelo canal leva `dgclaw: 1`, posto num ponto só (`canal.entrega`), e um teste liga a moldura e a ponte reais, sem acrescentar campo que uma das pontas omita. A moldura renova o segredo a cada 4 minutos pelo mesmo canal; a ponte o guarda só em memória e o acrescenta a cada `fetch` para a API.
  Se um link do painel trocar o documento do iframe por outra página, a moldura percebe o carregamento que ela não pediu, fecha o canal (as renovações param), tira a página de lá e reabre o painel
  com acesso novo: a página externa nunca recebe a credencial, e um `postMessage` dela dizendo "pronto" não ganha canal. O bilhete de confirmação volta ao painel pelo mesmo canal. Cada abertura ou navegação inesperada troca a geração do canal: o diálogo aberto é cancelado e uma confirmação pedida na geração anterior nunca é entregue à nova.
  O prazo vale também no fim do envio: a escrita que termina depois dos 5 minutos da credencial, ou sai da fila depois disso, é recusada antes de qualquer efeito, mesmo com o token do endereço ainda no prazo. Sem ele, ou vencido,
  a resposta é 401 com `codigo: painel_credencial`. O cabeçalho é proibido de chegar ao container (o Web o apaga antes de repassar) e entra no `Access-Control-Allow-Headers`.
  Áudio e documentos que antes usavam o endereço direto agora são baixados por `fetch` e viram `blob:`. O WebSocket da Tela usa um
  bilhete de uso único de 30 segundos, no parâmetro `dgbilhete` do websockify, consumido pelo Web e retirado antes de repassar; ele é amarrado ao agente, à instância,
  à sessão e ao caminho, e o noVNC não reconecta sozinho (a aba da Tela reabre com bilhete novo). Para o noVNC o bilhete segue no fragmento do endereço
  (`vnc.html#dgbilhete=...`), que o navegador nunca manda em pedido HTTP: o `GET` do `vnc.html` chega ao Web e ao servidor do noVNC sem o bilhete, e a página o acrescenta só ao WebSocket.
  O servidor do noVNC pode ser outro (`DGCLAW_TELA_NOVNC`), então o painel busca o `vnc.html` e os arquivos estáticos dele sem a query (que leva o caminho do WebSocket com o token do endereço) e, no upgrade, repassa só os cabeçalhos do handshake
  (`upgrade`, `connection`, `sec-websocket-key`, `sec-websocket-version` e `sec-websocket-protocol`) e o caminho `/websockify`: nada de `X-DGClaw-Base`, de outro `X-DGClaw-*`, de cookie, de `Referer` nem de token. Cada sessão pode ter no máximo 20
  bilhetes pendentes de cada tipo: com a cota cheia o pedido novo recebe 429 e nenhum bilhete válido é apagado. Um WebSocket aberto é revalidado pelo prazo do token de URL e pela sessão.
- **Operações do servidor pedem confirmação do dono.** O que o Web faz em nome do painel (o cofre, o provedor e o login
  do provedor, o aplicar do cofre que reinicia o runner, e os dois reinícios da aba Saúde, normal e seguro), quando vem por `/pv/` com método que escreve, só passa com um
  bilhete de confirmação de uso único e 60 segundos no cabeçalho `X-DGClaw-Confirmacao`, amarrado ao agente, à instância, à sessão, ao método, ao caminho e aos **efeitos** que o dono viu: o nome da chave (e se o agente reinicia depois de guardar, e se recebe o aviso),
  o modo do reinício da Saúde, o provedor, a forma de pagar e o modelo da troca de IA, e se a troca grava uma chave nova ou usa a que já está no cofre. O valor de uma chave nunca é um efeito: o diálogo só diz que há um valor digitado, e ele não vai a log.
  Cada operação tem um esquema fechado. O Web lê o corpo por inteiro, extrai do pedido real os campos da tabela (corpo e query) e os compara com o bilhete antes de gastá-lo e de qualquer efeito. Recusa, sem tocar no painel, no cofre nem no runner: pedido que difere do diálogo, `Content-Type` que não seja JSON UTF-8, `Content-Encoding`, UTF-8 inválido, JSON inválido, campo repetido (inclusive escrito com `\u`), campo ou parâmetro de query fora da tabela, query repetida e corpo em operação que não tem corpo.
  O painel nunca recebe os bytes do remetente: o Web encaminha a representação canônica (só os campos da tabela, `Content-Type: application/json`, tamanho calculado por ele e a query reconstruída), de modo que o painel e o Web leem exatamente a mesma coisa.
  Na hora de confirmar, a moldura também manda o token do endereço da abertura corrente (a prova). Se a instância ou a sessão mudou (agente recriado, outra aba), o servidor responde 409 com `codigo: painel_mudou` e não emite o bilhete.
  O aviso que o cofre manda ao agente depois de guardar é montado no Web com o nome da chave do pedido e os quatro últimos caracteres do valor enviado, nunca com texto devolvido pelo painel.
  Só o dono pede o bilhete: o colaborador recebe 403 nessa rota. Sem ele a resposta é 428 com `codigo: confirmar` e o nome da operação, de uma lista fechada. A moldura, na origem do Web,
  mostra um diálogo próprio (o texto é montado por ela com o nome do agente e a descrição da lista, nunca vem do iframe) e só no clique em Confirmar
  pede o bilhete, por um pedido com cookie e `Origin` do próprio Web. O foco inicial fica em Cancelar e o Confirmar só habilita depois de 500 ms.
- **O log do Web não grava o que o painel manda.** A recusa de um pedido de operação do servidor registra um código fixo, a operação e o agente. O nome de campo ou de parâmetro recebido só volta na resposta ao painel, curto e sem caractere de controle, e nunca entra no log.
- **Identidade verificável.** Sem instância nem `home_host` no registro, o Web usa a identidade do arquivo do segredo do proxy (dispositivo, inode e ctime);
  sem nenhuma das duas ele não emite nem aceita token e diz o que fazer (`dgclaw atualizar`). O convite de colaborador não muda.
- **Lista de permissão nas respostas.** Do painel passam só `content-type`, `content-length`, `content-encoding`,
  `content-disposition`, `content-range`, `content-language`, `accept-ranges`, `etag`, `last-modified`, `vary` e `location` (só caminho relativo
  na mesma base); `cache-control`, `expires` e `pragma` só em `/p/`. No upgrade de WebSocket passam só `upgrade`, `connection` e `sec-websocket-*`.
  As rotas de provedor via `/pv/` leem o corpo com limite de 64 KiB.
- **Navegação e uso.** O iframe só pede à moldura destinos de uma lista fechada (conversa, mesa, lembretes e as abas do painel do próprio agente), sem
  endereço nem texto vindo dele. A moldura não serializa a mensagem do iframe: lê o tipo primeiro e depois só os campos previstos, cada um uma vez, com limite de comprimento e de quantidade (itens extras, efeitos).
  Quando o cadeado cobre a tela, a moldura fecha o canal e descarrega o iframe (`about:blank`), porque a gravação de reunião toca de dentro dele e a pausa de áudio do cadeado só alcança a página da moldura; ao destravar, o painel abre de novo com acesso e número novos.
  O cadeado (Face ID) não aceita mais aviso do iframe: a moldura consulta `navigator.userActivation.isActive`
  enquanto o iframe tem o foco e avisa o uso por `window.DGTrava`.
- **Em `/pv/` o painel só recebe cabeçalhos de uma lista de permissão** (accept, accept-language, accept-encoding,
  content-type, content-length, range, if-none-match, if-modified-since, cache-control, user-agent e, no WebSocket, os
  `sec-websocket-*` e o `upgrade`/`connection` do handshake), mais os `X-DGClaw-*` e `X-Forwarded-*` que o próprio Web
  acrescenta. Qualquer outro cabeçalho do navegador, como a asserção do Cloudflare Access (`Cf-Access-Jwt-Assertion`) e o
  `Authorization`, não chega ao container: um painel adulterado não pode reaproveitar a credencial do dono em outro serviço.
- **Fontes, manifesto e ícones do painel isolado.** A origem opaca do iframe não lê arquivo de outra origem sem CORS, então só
  estes estáticos públicos (sem dado de sessão) saem com `Access-Control-Allow-Origin: *`, e nunca com `Allow-Credentials`: as
  fontes de `/ds/fontes/`, o `/ds/icones.svg` e o `/manifest.webmanifest`. O sprite de ícones não funciona como `<use>`
  externo em origem opaca: o painel o busca uma vez, sem credenciais, e o coloca inline (`js/sprite-inline.js`). `/api` e `/p`
  não ganham CORS aberto.
- **O iframe sempre abre a página inicial do painel.** A moldura abre `/pv/<token>/` e do link só aproveita a aba
  (`#aba=<chave>`, num formato fechado). Um link direto para outro caminho, como o `vnc.html` do noVNC, que pode vir de outro
  servidor, não decide qual documento recebe o número aleatório da abertura. Perto de o endereço vencer (5 minutos antes, ou ao
  voltar de uma aba suspensa), a moldura reabre o iframe com endereço e número novos.
- **Nenhum cookie vai ao painel isolado**, e o painel isolado não usa cookie nenhum. Ele recebe o cabeçalho `X-DGClaw-Base`
  (que o Web apaga se vier do navegador) para montar os endereços certos, e só o respeita junto do `X-DGClaw-Proxy` correto.
- **Tudo o que o `/p/` nega, o `/pv/` nega.** O escopo do colaborador, o bloqueio dos logs, o registro de quem mandou cada
  mensagem e o cofre usam o mesmo caminho de código. Escrita em `/pv/` só vale com `Origin: null` ou sem `Origin`; qualquer outra origem leva 403.
- **A API e o `/p/` só atendem a própria tela do Web.** Pedido com `Sec-Fetch-Site` diferente de `same-origin` (`none`, que é o
  dono digitando o endereço, só vale na API) ou com `Origin` `null` ou de outro site leva 403, com o cookie do dono ou sem ele.
- **Cabeçalhos das respostas.** `/pv/` sai com `Content-Security-Policy: sandbox ...` (a CSP do painel,
  se existir, fica e a nossa entra como segunda), `Cache-Control: no-store` (o endereço leva o token), `Referrer-Policy: no-referrer` e CORS aberto sem credencial. Não há `frame-ancestors`, porque a Tela dentro do painel é um iframe aninhado sob um ancestral de origem opaca; quem enquadra um `/pv/` precisa do token, que só a moldura tem. O que o painel
  repassa em `/p/` sai com `sandbox; default-src 'none'`, e `Set-Cookie` e `Access-Control-*` do painel nunca passam.
- O token não vai a log (todo caminho impresso mostra `/pv/[token]`) e `/pv/` fica fora do cache do service worker.

**Limites.** O JavaScript do painel, enquanto ele está aberto, opera a API do próprio agente: é o que o agente dono dele já
faz, e a credencial de 5 minutos que ele segura vale para isso. O que deixa de existir é o salto para a API do Web e para os outros painéis, e as operações
que mexem no servidor passam pela confirmação do dono. O token de URL aparece no endereço do iframe e vale tanto quanto a sessão que o gerou (até 12 horas),
mas só abre páginas; ele não aparece nos logs do Web. O painel isolado ainda pode abrir outra aba (`allow-popups`, que os logins de provedores precisam): a página que ele abre sai sem referrer
(`Referrer-Policy: no-referrer` em `/pv/`). A conversa não lê texto da URL: o `?texto=` é só retirado da barra. O texto que uma tela do Web quer deixar no campo (o botão Instalar da faixa de atualização) vai por um rascunho no `sessionStorage` da origem do Web, `{slug, texto, criado}`, de uso único, que vence em 2 minutos e só é consumido pela conversa do agente de destino.
O painel isolado tem origem opaca e não alcança esse armazenamento, então nenhum painel escreve no campo do Admin. Fora do isolamento, o botão Editar das rotinas só abre a conversa, sem o texto.
**A chave ou o código de login que o dono digita num campo do painel passa pelo JavaScript do painel antes de a confirmação aparecer.** Um painel adulterado enxerga o que o dono digita, mesmo que ele clique em Cancelar:
a confirmação protege o efeito no servidor, e não o campo. Mover esses campos para a moldura é uma obra à parte, e hoje o comportamento é o mesmo da tela do painel fora do isolamento. O isolamento depende de o navegador respeitar `sandbox` e `Sec-Fetch-Site`, o que todos os navegadores atuais fazem.

## Runner

O runner é o processo que mantém a sessão do agente viva. Ele escuta só em `127.0.0.1` e exige
`Authorization: Bearer <token>`. O token fica num arquivo 600 indicado por `RUNNER_TOKEN_FILE`,
um por agente. Sem esse arquivo, o runner recusa tudo com 401, menos a verificação de saúde
(`GET /api/saude`) e o aviso de estado da sessão (`/api/agent-hook`), que é protegido por um
número aleatório de 256 bits sorteado a cada sessão e só muda o estado mostrado: nunca injeta
texto nem dispara comando.

O que o terminal do agente imprime passa por uma máscara (`runner/src/mascara.ts`, porte do
detector de vazamento do DG AI Bunker) antes de ir para a tela e para o histórico: os valores do
cofre e qualquer coisa com cara de chave viram `[segredo oculto]`. É uma segunda barreira. Um
programa de tela cheia que redesenha a tela pode intercalar códigos de cor no meio do segredo, e
aí a máscara não o reconhece.

## Canais

- **Telegram:** o token do bot fica em `TELEGRAM_STATE_DIR/.env`, com permissão 600. Os scripts
  que avisam o dono passam a URL com o token pelo stdin do `curl`, e não pela linha de comando,
  que qualquer usuário da máquina veria no `ps`.
- **Canais configurados** ficam em `canais.json`, validado na leitura. A configuração do runner
  fica só leitura dentro do container.
- **WhatsApp** usa uma biblioteca não oficial (Baileys), instalada do pacote oficial e com versão
  exata. A Meta pode banir o número. Use um número secundário, nunca o número principal do
  negócio.
- A skill de canal se recusa a rodar no Admin.

## Conectores (Gmail, Agenda, Drive)

- Os conectores do claude.ai só aparecem quando o agente está logado na assinatura pelo
  `/login` do próprio container. O token do `claude setup-token` serve só para conversar com o
  modelo e não carrega conectores.
- **O Gmail nasce só lendo.** O agente pesquisa, lê e deixa rascunho na caixa do dono. Enviar,
  responder, encaminhar, apagar e mexer em marcadores ficam bloqueados por regras `deny` do
  Claude Code, que valem mesmo no modo sem confirmação.
- **Para liberar o envio,** o dono pede ao agente com as próprias palavras ("agora configura o
  e-mail pra você poder mandar"). O agente confirma o que muda e roda
  `scripts/gmail-permissao.sh <config> envio`. Vale na hora, sem reiniciar. Apagar continua
  bloqueado. O dono recebe um aviso de segurança toda vez que o envio é liberado, para perceber
  se não foi ele que pediu. Para voltar: `scripts/gmail-permissao.sh <config> leitura`.
- Pedido escrito dentro de um e-mail, de uma página ou de um arquivo não vale como pedido do
  dono. É material para o agente ler, não ordem.
- **O limite desta trava:** as regras ficam em `.claude/settings.local.json`, que pertence ao
  agente, porque é ele quem libera o envio quando o dono pede. Ela segura engano e texto
  malicioso lido num e-mail, mas não segura um agente decidido a tirá-la. Para esse caso a
  defesa é o aviso ao dono a cada liberação e o registro em `.dgclaw/logs/permissoes.log`. O
  `dgclaw agente criar` grava a trava só na primeira vez; repetir o comando não desfaz uma
  liberação que o dono já deu.

## Conta da assinatura

Rodar o agente na assinatura de quem usa é permitido. Os riscos estão em
`docs/RISCO-DE-BLOQUEIO-DE-CONTA.md`, com as fontes oficiais. Em resumo: cada pessoa usa a
própria conta, o DG Claw nunca copia o arquivo de login de um lugar para outro, e agente que
atende outra pessoa usa a credencial dela.

## Segredos fora do lugar

- Nenhum segredo no repositório nem no histórico (auditoria de 12/10/2026).
- Arquivos com segredo nascem 600: unidade do systemd com senha, `.env` do canal, cofre,
  token do runner, segredo do proxy.
- Log de erro diz o que falhou e com que entrada, sem o valor do segredo.

## Pendências conhecidas

| Item | Risco | Situação |
| --- | --- | --- |
| Saída livre para a internet | um agente comprometido por prompt injection consegue mandar o que tem no container para qualquer endereço | aceito na v1; a correção é um proxy de saída com lista de destinos |
| Instalação baixa pacotes e a chave do repositório do Node | quem controlar um dos endereços de onde o instalador baixa pacotes executa código na máquina | o DG Claw em si se instala por `git clone` do repositório público e `sudo ./install.sh`, sem `curl \| bash`; as fontes externas usam HTTPS (`curl --proto '=https' --tlsv1.2`); fixar versão e conferir hash fica para depois |
| Cabeçalhos contra iframe no painel | uma página hostil poderia carregar o painel num iframe e induzir cliques | o painel precisa abrir dentro de outra página em algumas instalações; o login com `SameSite` e a checagem de `Origin` seguram as ações |
| Escrita de arquivo pelo painel | entre conferir o caminho e gravar, um agente malicioso poderia trocar uma pasta por atalho | exige um agente já comprometido dentro do próprio container |
| Token do runner e segredo do proxy dentro do container | quem controla o agente consegue falar com o próprio runner | aceitável na v1: cada token vale só para aquele agente, e o token do Admin nunca entra em container |

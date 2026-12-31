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

## Quem isola os comandos do agente

A barreira é o container: sistema de arquivos próprio, sem root no servidor, sem acesso aos vizinhos, com o firewall da
jaula e, onde o AppArmor está ativo na VPS (`sudo aa-status` mostra), com o perfil dele que o Podman aplica.

O Codex tem ainda um sandbox interno, que não funciona ali dentro, porque esse perfil proíbe a operação de montagem de que
ele precisa. Na configuração padrão, o resultado é que os comandos de um card no Codex falham. O dono pode liberar os cards
de um agente com `sudo dgclaw agente cards-codex <nome> --liberar sim`. **A opção vem desligada**, vale por agente, só para
cards, e fica no `runner.json`, que é do servidor e que o agente recebe só para leitura: ele não consegue ligá-la sozinho.

Com a opção ligada, o card no Codex roda sem o sandbox e sem pedir aprovação. O container não ganha privilégio nenhum. Para o dono, isso significa:

- **O card lê tudo o que o agente consegue ler e altera** o que o agente pode alterar. Isso inclui os arquivos, a memória, as
  chaves (do cofre dele e da empresa) e qualquer login salvo ali, do ChatGPT, do Claude ou de um site. Vale para cada card que
  usa o Codex, também num agente cuja conversa principal usa o Claude, e para os cards que o próprio agente abre. Inclui também as
  travas guardadas na pasta do agente, como o bloqueio de envio do Gmail que a conversa no Claude segue: quem depende dele
  deve deixar a opção desligada nesse agente e usar os cards no Codex em outro, sem o Gmail.
- **Os comandos do card acessam a internet,** que o sandbox bloqueava. Uma instrução maliciosa num documento pode fazer o
  card enviar qualquer uma dessas coisas para fora sem pedir aprovação, também num card que já existia.
- **Quem tem uma chave de API do painel daquele agente** (`dgc_`) pode abrir um card no Codex, com o mesmo alcance. Revogue as que não usa.
- **A configuração do Codex não limita o card.** Um `sandbox_mode = "read-only"` no `config.toml` deixa de valer nele. O
  `approval_policy` já não valia: o runner fixava a aprovação em `on-request`.
- **O modo da conversa principal também não limita o card.** Na instalação padrão ela já roda sem o sandbox. Se foi posta num
  modo mais fechado, o card no Codex tem mais liberdade que ela.
- **O original do que não pode mudar** fica fora do container e das pastas do servidor que o agente recebe com escrita.
- **Desligar tira a dispensa, e só isso.** Vale depois do reinício do agente (o `cards-codex` mostra o valor gravado, não o que está
  em execução): até lá, um card aberto segue com o acesso que tinha. Desligar não desfaz nada que um card liberado já tenha mudado
  na pasta dele, inclusive a configuração do Codex e as rotinas.
- **Depois de desligar, um card volta em modo de leitura a cada retomada** (um reinício ou o fim de uma pausa), seja qual for a
  permissão que a conversa guardava ou o que diz a configuração do Codex. Dentro do container, os comandos dele falham e cada
  edição de arquivo pede aprovação. Um card novo segue a configuração do Codex até a primeira retomada. No agente em que a opção
  nunca foi ligada, nada muda.
- **A configuração do Codex não esconde arquivos do agente.** Um perfil que proíbe a leitura de alguns arquivos deixa de valer nos
  cards retomados depois de desligar. E, mesmo antes, ele não protegia: a conversa principal, na instalação padrão, lê tudo o que
  está ao alcance do agente. Para esconder um arquivo de um agente, não o deixe na casa dele nem numa pasta que ele receba.
- **O que isso não alcança.** Uma conversa antiga escolhida com `/resume` no terminal do Codex volta com o acesso que ela guardava,
  porque quem a abre é o próprio Codex; o agente tem a credencial do terminal dele e também consegue fazer isso. E, se você voltar
  o DG Claw para uma versão anterior a esta opção, ou restaurar um backup feito antes de ligá-la, os cards antigos
  voltam com o acesso guardado: feche os cards antigos e abra outros. Ou seja, a opção
  desligada evita o acesso por descuido, mas não segura um agente que já esteja sendo enganado. A barreira é o container.
- **Se desconfiar que um card foi enganado,** desligar a opção não basta. Nesta ordem: pare o agente
  (`sudo dgclaw agente parar <nome>`) e deixe-o parado; se você usa os recursos da empresa, retire dele todas as atribuições,
  diretas e por papel, porque uma chave trocada lá chega a quem ainda a recebe; do seu computador, troque todas as chaves e senhas que estavam ao alcance dele,
  mesmo as que ele não usou, e encerre as sessões abertas em cada serviço; e não entregue as novas a esse agente. Crie outro
  e leve para ele só o que você conferiu.
- **As [restrições do dono](RESTRICOES-DO-AGENTE.md) não valem no Codex,** com a opção ligada ou desligada.

O Admin roda no servidor, sem container, e a opção não vale para ele: nos cards dele, o Codex continua com os pedidos de
aprovação em `on-request` e com o sandbox que estiver na configuração do Codex, ligado por padrão.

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
- Depois de 10 senhas erradas em 15 minutos vindas do mesmo IP, o painel responde "Muitas tentativas
  erradas. Espere N minutos." e nem a senha certa entra até a janela passar.
- Contra CSRF, toda requisição que muda alguma coisa confere `Origin` e `Sec-Fetch-Site`.
  Sair é por POST.
- No modo trancado só a senha fica desligada. As outras três portas de entrada continuam
  valendo, cada uma com a própria credencial: o segredo do proxy do DG Claw Web, a chave de API
  do painel e o Cloudflare Access.

### Limite de tentativas por conta

Quem ataca pode usar muitos IPs, cada um errando pouco. Por isso o DG Claw Web também soma os erros
de cada conta, venham de onde vierem.

| Login | Por IP | Por conta, somando todos os IPs |
| --- | --- | --- |
| DG Claw Web (o principal) | 5 por conta e 20 somando as contas, em 15 min | 10 em 15 min |
| Painel do agente | 10 em 15 min | não soma: na instalação padrão, a porta do painel só é publicada em `127.0.0.1` do servidor, e o acesso normal passa pelo Web |

- **Painel instalado à parte.** Fora dos containers do DG Claw, o painel escuta em todas as interfaces por padrão, e aí o
  login direto dele só tem o limite por IP. Se ninguém precisa abri-lo de fora, instale-o com `--loopback`.
- **IPv6 conta por rede, só no DG Claw Web.** Os endereços da mesma rede `/64` valem como um só, porque uma máquina costuma ter a
  rede inteira para ela.
- **IP conhecido.** O teto por conta, sozinho, deixaria qualquer pessoa trancar o dono errando de
  propósito. O IP de onde aquela conta já entrou não é barrado por ele, só pelos limites por IP.
  Essa lista fica na memória por 30 dias, com até 50 IPs por conta. Quando a senha muda, sobra só o IP de onde ela foi trocada.
- **Quem já está logado** troca a senha mesmo durante um ataque: a troca do dono tem um contador só dela, com
  o mesmo teto de 10 erros da senha atual, para uma sessão roubada também não servir para chutar a senha. O limite por
  IP dela também é separado: erros de login de outra pessoa da mesma rede não a impedem.
- **Limite aceito.** Durante um ataque, um IP ainda não conhecido (celular em outra rede, serviço
  recém-reiniciado, senha trocada em outro lugar) espera a janela passar. O dono principal com pressa pode
  entrar por `sudo dgclaw primeiro-acesso`, que gera um link de uso único no servidor. Gerar outro link
  invalida o anterior. A senha e as sessões só mudam quando o novo cadastro é concluído: aí o dono principal
  passa a ter a senha nova, e ele e os colaboradores precisam entrar de novo.
- **Convite ainda não usado.** O colaborador que nunca entrou não tem IP conhecido. Se alguém que sabe o e-mail dele
  errar a senha sem parar, o primeiro acesso espera a janela passar. Reenviar o convite zera a contagem, e a pessoa
  precisa entrar logo em seguida. A conta de convite não fica fora do limite porque a diferença na resposta contaria
  a quem ataca quais e-mails têm convite aberto.
- **O que a exceção do IP conhecido deixa ver.** Durante um ataque, quem está na mesma rede de onde a conta já
  entrou recebe "senha errada" em vez de "login pausado", e pode concluir que ela já entrou por ali. Isso só
  aparece para quem está nessa rede, e os limites por IP continuam valendo.
- E-mail que não existe é barrado do mesmo jeito, para a resposta não revelar quem tem conta.

**Sinal para monitoramento.** Quando uma conta entra em bloqueio, sai no log uma linha estável, uma vez
por janela:

```
[seguranca] login-bloqueado-por-conta conta=<dono|colaborador> falhas=<n> ips=<m> janela_min=15
```

Ela traz só o tipo da conta, nunca usuário, e-mail ou senha digitados. `conta=colaborador` também aparece
quando o alvo é um e-mail que não existe. Para buscar: `journalctl -u dgclaw-web | grep login-bloqueado-por-conta`.
A troca de senha do dono, que só quem está logado alcança, tem
um evento próprio no mesmo formato: `[seguranca] troca-de-senha-bloqueada conta=dono ...`. Ele merece mais
atenção, porque as tentativas partiram de uma sessão aberta.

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
  O dono também pode conceder uma chave do cofre global a agentes ou papéis. A pessoal prevalece em conflito de nome. Veja [Recursos da empresa](../web/docs/EMPRESA.md).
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

Os [pedidos entre agentes](PEDIDOS-ENTRE-AGENTES.md) não abrem esse isolamento: passam pelo Web, levam só texto e
não dão permissão a ninguém. O primeiro pedido de um par espera o dono, há limites contra loop, e o texto de um
agente só chega ao Admin depois que o dono o libera.

## Proxy do DG Claw Web

O DG Claw Web faz o login do dono e repassa as requisições para o painel do agente em
`/p/<slug>/`. Para o painel acreditar que a requisição veio do Web, ela traz o cabeçalho
`X-DGClaw-Proxy` com um segredo por agente.

- O segredo fica num arquivo 600 do root no host, indicado por `DGCLAW_PANEL_PROXY_SECRET_FILE`.
  Ele nunca vai para o cofre.
- O Web confere o `Origin` e **sobrescreve** o `X-DGClaw-Proxy` que vier do navegador, então
  ninguém de fora consegue forjar o cabeçalho.

## Apps dos agentes

Um app publicado é código escrito pelo agente rodando no navegador do dono, por isso fica num endereço
separado do painel e atendido por uma porta própria do Web, em que nenhuma rota do painel existe. Só a sessão do dono entra; o app não recebe o cookie do painel nem o segredo do proxy, e
o painel recusa pedidos vindos do endereço dele. Quem publica é o dono, app por app e porta por porta.
Subdomínios do mesmo domínio ainda são o mesmo "site" para o navegador: publique só apps de agentes em que
você confia. O app roda como o próprio agente e alcança o que o agente alcança; publique só app em que você confia como no agente. Detalhes em [APPS-WEB.md](APPS-WEB.md).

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

## O que sai do servidor com o relatório noturno ligado

O relatório noturno (`dgclaw relatorio-noturno`, desligado por padrão, [RELATORIO-NOTURNO.md](RELATORIO-NOTURNO.md)) só envia
números de uso, nomes de agente (ou `agente-N`, se anonimizado) e categorias de lista fechada, ao endereço https que a pessoa
configurou. Nenhum trecho de conversa, nome de arquivo, comando, endereço, e-mail, telefone nem CPF. O token do destino fica
em `/etc/dgclaw/relatorio-noturno.conf` (modo 600) e vai só no cabeçalho `Authorization`. O envio não segue redirecionamento
(o token não pode ir para outro endereço), e o relatório recusa enviar enquanto `ANONIMIZAR_AGENTES` estiver com valor inválido.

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

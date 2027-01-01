# Changelog

Todas as mudanças importantes do DG Claw ficam neste arquivo.

O formato segue o [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e o projeto adota o
[Versionamento Semântico](https://semver.org/lang/pt-BR/).

## [Não lançado]

**Revisão do que o agente aprendeu: ele procura as correções que deixou passar e confere as próprias skills.**

- **Que problema resolve.** O agente já anotava as suas correções toda noite, mas relia só aquele dia. Uma correção que escapava se perdia, e uma skill escrita meses antes podia continuar contrariando uma regra nova. O resultado era você corrigir a mesma coisa duas vezes.
- **O que mudou.** Peça "revisa o que você aprendeu". Ele procura nas conversas guardadas as correções que nunca viraram regra, confere as skills que ele mesmo escreveu e propõe no máximo três ajustes. Aos domingos uma rotina procura novidades e, se achar algo importante, deixa uma linha para conversar com você. Dá para mudar: "revisa só uma vez por mês" ou "desliga essa revisão".
- **Por que desse jeito.** A revisão precisa gastar pouco do seu plano. Quem separa as falas é um programa comum, sem inteligência artificial, que olha só o que mudou desde a última vez e corta o excesso. Sem novidade, nenhum modelo é chamado. Com novidade, no Claude a rotina faz uma chamada curta ao Haiku, o modelo mais barato. No ChatGPT (Codex) ela vira um passo da reflexão que já roda. Numa instalação sem o runner, a rotina não tem como saber qual motor está em uso e não roda: a revisão pedida na conversa funciona.
- **Prós e contras.** O agente repete menos erros. Em troca, há um gasto pequeno nas semanas com novidade, e a busca por palavras pode deixar passar uma correção dita de um jeito incomum. Só as correções feitas no painel contam. O que chega pelo Telegram fica sempre de fora, porque o nome de quem escreve não prova quem é.
- **Segurança.** Só as suas falas contam. Mensagens de contatos do WhatsApp e de colaboradores ficam de fora, para ninguém de fora ensinar uma regra ao agente. Uma fala com qualquer sinal de senha, chave ou token fica inteira de fora da revisão, e nada do que o agente respondeu entra nela. As conversas só são revisadas pelo mesmo motor que o agente usa naquele momento. Nada muda sem o seu "sim", e o agente copia a skill para `.dgclaw/skills-anteriores` antes de alterar.
- **Impacto e conferência.** Conversas, memória e skills ficam como estão. Depois de atualizar, a aba de skills do agente mostra **revisar-aprendizado**. Vale para agentes com Claude e com ChatGPT (Codex).

### Como atualizar (revisão do que o agente aprendeu)

O `dgclaw atualizar` padrão basta. A primeira revisão olha os últimos 30 dias. Conversas antigas que já tinham saído do disco antes desta versão não entram na revisão,
porque o índice não registrava quais eram do WhatsApp. As conversas novas entram normalmente.

**Pedidos entre agentes: um agente passa uma tarefa a outro e o resultado volta sem você levar recado.**

- **Que problema resolve.** Quando um agente precisava de outro, quem carregava o pedido, cobrava o andamento e trazia a resposta era você, e nada ficava registrado como aceito, bloqueado ou devolvido.
- **O que mudou.** Um agente cria o pedido, o outro aceita, recusa, avisa o que o está bloqueando e devolve o resultado. Na Mesa, a aba **Entre agentes** mostra cada pedido, com a conversa inteira, e você pode liberar, negar, interromper e pausar tudo. Os agentes usam `dgclaw-mesa repasse`, e o Admin usa `sudo dgclaw repasse`.
- **Por que desse jeito.** O DG Claw já tinha o caminho entre o agente e o painel, e o pedido entre agentes usa esse mesmo caminho, sem porta, serviço ou chave nova. O quadro de avisos continua para contar coisas à equipe.
- **Prós e contras.** Você deixa de ser o carteiro. Em troca, o primeiro pedido de um agente a outro espera a sua liberação, e há limites de quantidade para um agente não ficar chamando o outro sem parar.
- **Segurança.** O pedido leva só texto e nunca conta como autorização sua. Um agente não pode pedir a outro o que foi negado a ele, e o texto escrito por um agente só chega ao Admin depois que você libera. Um agente enganado por uma mensagem de fora ainda pode escrever um pedido que parece legítimo; por isso vale usar a liberação "sempre" só para agentes cujas fontes de trabalho você confia.
- **Impacto e conferência.** Conversas, memória, chaves e configurações ficam como estão. Depois de atualizar, a Mesa mostra a aba **Entre agentes**, e `sudo dgclaw repasse listar` responde "nenhum repasse.".

### Como atualizar (pedidos entre agentes)

O `dgclaw atualizar` padrão aplica tudo: ele reconstrói a imagem, troca a caixa de cada agente, onde fica o comando novo,
e regrava as instruções do Admin e dos agentes sem mexer no que você escreveu no `AGENT.md`. Um agente que estava
desligado durante a atualização continua na caixa antiga, sem o comando: quando quiser usá-lo, ligue com
`sudo dgclaw agente iniciar <nome>` e depois rode `sudo dgclaw agente recriar <nome>`.

**Visual novo, com quatro temas para escolher.** A conversa, as páginas do menu e o painel de cada agente passam a ter o mesmo desenho, e cada pessoa escolhe as cores que lê melhor.

- **O que mudou.** O tema **Claro** (fundo branco, balões cinza e azul) é o novo padrão. O visual verde de antes continua disponível com o nome **Clássico**. Há também o **Escuro** e o **Automático**, que segue o aparelho. A escolha fica em Configurações, no menu, e vale para aquele aparelho.
- **Na conversa.** O campo de escrever virou uma cápsula, o botão de enviar aparece quando há o que mandar, e o botão + abre Câmera, Fotos, Vídeos e Arquivos. No celular, o aviso de que o agente está trabalhando flutua sobre a conversa e não ocupa mais uma linha.
- **Marca própria.** As cores do seu `marca.json` continuam valendo: `cores` no Claro e no Clássico, `cores_escuro` no Escuro. O campo `tema` agora aceita `claro`, `classico`, `escuro` e `auto`, e define o que aparece para quem ainda não escolheu.
- **Prós e contras.** As telas ficam mais legíveis e iguais entre si. Em troca, quem já usa o DG Claw vai notar a mudança de cor na primeira vez que abrir. No Claro e no Escuro, a cor de cada agente fica só no avatar dele; no Clássico ela continua pintando a tela.
- **Impacto e conferência.** Muda só a aparência: conversas, agentes, chaves e configurações não são tocados. Vale igual para agentes com Claude e com ChatGPT (Codex).

### Como atualizar (visual novo)

O `dgclaw atualizar` padrão basta. Se você prefere o visual de antes, abra o menu, vá em Configurações e escolha Clássico em cada aparelho. Para que todos comecem nele, escreva `"tema": "classico"` no `marca.json`, como explica o guia `docs/WHITE-LABEL.md`. Quem já tinha escolhido claro ou escuro no botão "tema" do painel verá essa mesma escolha também na conversa. Se você mudou os arquivos de estilo do programa por conta própria, confira com `sudo dgclaw personalizacoes conferir` antes de atualizar.

**Modelo fora da lista: os avisos não repetem mais o valor digitado.** Quando o modelo de um agente não está na lista
do provedor, a mensagem de erro, o log do runner, o log do painel ao trocar o modelo e o log da conversa mostravam o que
foi digitado, e às vezes o que estava ali era uma chave colada no campo errado. Agora a mensagem diz só que o modelo
informado não existe e mostra os modelos válidos. A escolha do motor continua como antes. Os logs já gravados não mudam.
A correção vale para esse caso: um arquivo de configuração do agente editado à mão e com erro de formato ainda pode ter um
trecho citado no log.

- **Colou uma chave no campo de modelo?** Revogue-a no site do provedor antes de mexer no agente. Veja no CHANGELOG "Como atualizar (chave colada no campo de modelo)".

### Como atualizar (chave colada no campo de modelo)

Só se aplica se você já colou uma chave no campo de modelo de algum agente. Considere essa chave exposta e revogue-a no
site do provedor **antes de ligar ou mexer nesse agente**, porque ligar um agente ainda não atualizado pode gravar a chave
num log. Só a revogação resolve: cópias dela podem ter ficado em logs, backups e arquivos de configuração do servidor, e em
cópias que você mandou para alguém. Depois de revogada, nenhuma dessas cópias dá acesso à sua conta, então não é preciso
procurar uma por uma. Cadastre a chave nova no cofre e escolha para o agente um modelo da lista.

### Como atualizar (agente que estava desligado)

Um agente que estava desligado durante a atualização continua com a versão antiga, que ainda mostra o valor digitado. Se o
passo acima vale para ele, revogue a chave primeiro. Quando quiser voltar a usá-lo, ligue com
`sudo dgclaw agente iniciar <nome>` e rode `sudo dgclaw agente recriar <nome>` antes de mexer no modelo dele. Se o comando
listar arquivos que existem só dentro do agente, confira a lista antes de seguir.

**Correção nos cards que usam o ChatGPT (Codex): agora é possível liberar os comandos deles.** Um card aberto no Codex conversava, mas, na configuração padrão, todo comando que ele tentava rodar falhava com um erro do `bwrap`. O Codex tem uma proteção própria, e ela não funciona dentro da caixa (container) do agente, porque a segurança do servidor bloqueia a operação de que ela precisa. Esta versão traz uma opção, por agente, que deixa os cards rodarem sem essa proteção. **Ela vem desligada:** enquanto você não ligar, a opção não libera nenhum card.

- **Cards no ChatGPT (Codex):** uma opção por agente libera os comandos deles. Vem desligada, porque o card passa a agir sem pedir aprovação.

**Segurança no login: ataques vindos de muitos endereços ao mesmo tempo passam a ser barrados.** Até aqui o DG Claw limitava as senhas erradas por endereço, e quem usasse muitos endereços podia continuar tentando. Agora os erros de cada conta também são somados: depois de muitas senhas erradas em 15 minutos, o login daquela conta fica pausado por alguns minutos para endereços novos. O endereço de onde você já entrou com a senha certa nos últimos 30 dias continua entrando, e quem já está logado não é afetado. Se você aparecer como bloqueado sem ter errado, é sinal de que alguém está tentando a sua senha: essas tentativas erradas não dão acesso a ninguém, e basta esperar o tempo que a tela mostrar. Durante um ataque, um endereço novo (celular em outra rede, ou qualquer lugar logo depois de atualizar ou reiniciar o DG Claw) também espera. Se for urgente, o dono principal pode rodar `sudo dgclaw primeiro-acesso` no servidor para receber um link e cadastrar uma senha nova. Ao concluir esse cadastro, ele e os colaboradores saem do painel em todos os aparelhos e precisam entrar de novo. Não há nada para configurar.

**Correção nas instruções de atualização: a chave da assinatura é pública e tem endereço oficial.** O texto "Como
atualizar (assinatura das versões)" da 1.2.0 falava em um arquivo "recebido por canal independente", sem dizer onde
pegar. Quem atualizava de uma versão antiga recebia do agente um pedido de "chave" sem saber qual. O texto agora diz
onde o arquivo fica, para que serve a impressão digital e que nenhuma senha ou chave privada precisa ser enviada.
Não há passo novo para quem já está na 1.2.0 ou mais nova.

**Correção nas instruções dos agentes: login de site pedido por um colaborador.** Quando um site pedia login, o agente mandava a pessoa abrir a Tela mesmo quando ela estava usando o painel como colaboradora, que não tem acesso à Tela. Isso acontecia inclusive com a pessoa responsável pelo agente, porque as instruções iam pelo nome informado na criação dele. Agora, quando a mensagem vem de um colaborador, o agente diz que o login depende do dono do painel e pede que ele fale com o agente ali. Ao dono, o agente conta qual serviço pede login, para qual tarefa e quem pediu, antes de pedir que ele abra a Tela. Nos outros casos nada muda. Vale para agentes com Claude e com ChatGPT.

### Como atualizar (login de site)

O `dgclaw atualizar` padrão traz a regra, que passa a valer na próxima sessão de cada agente. Se quiser que valha na hora,
reinicie o agente quando ele estiver sem tarefa. O `CLAUDE.md` e o `AGENTS.md` de um agente que já existe não são trocados,
porque podem ter personalização sua. Você não precisa mexer neles: na conversa com um colaborador, a regra nova prevalece
sobre a frase antiga. Um agente que estava parado durante a atualização continua com a imagem antiga; quando for usá-lo,
rode `dgclaw agente iniciar <slug>` e depois `dgclaw agente recriar <slug>`.

**Correção nas habilidades dos agentes que usam o ChatGPT (Codex).** O instalador ligava as 15 habilidades de fábrica (agenda, lembretes, memória e as outras) só na pasta que o Claude lê, e o Codex não as encontrava. Agora a pasta do Codex, `~/.agents/skills`, é um atalho para a do Claude, e os dois motores usam as mesmas habilidades. Se o agente já tem uma pasta separada ali, ela fica como está e recebe as de fábrica que faltam. Se você tem uma habilidade sua com o mesmo nome, em qualquer das duas pastas, ela continua valendo. As habilidades que o agente aprende também passam a valer nos dois motores. A de agenda passou a achar o programa dela dentro da caixa do agente.

**Regra de custo: leitura em volume vai para o subagente `dgclaw-leitor`.** Até aqui a regra de custo do agente tinha dois
degraus: o Opus decide e revisa, o Sonnet escreve texto e código. Faltava o degrau mais barato. Ler dezenas de
arquivos (por exemplo, conversas de WhatsApp exportadas), fazer triagem, extrair dados ou classificar muitos itens
passa a ir para o `dgclaw-leitor`, um subagente em Haiku que o DG Claw cria nas sessões Claude dos agentes de trabalho (a
conversa principal e os cards). Como o conteúdo lido costuma ser de terceiros, ele só tem as ferramentas de leitura
(`Read`, `Grep` e `Glob`): não usa terminal, não escreve arquivo e não usa conectores. Ele devolve uma lista curta
com a origem de cada item (como "arquivo 03, mensagem 18") para o agente conferir por amostra. A escolha de modelo
vale quando o modelo principal do agente é o Opus. O Admin não tem o `dgclaw-leitor`. No Codex não há `dgclaw-leitor` nem escolha
entre Haiku e Sonnet (`docs/PARIDADE-CODEX.md`).

### Como atualizar (subagente de leitura)

O `dgclaw atualizar` reconstrói a imagem e recria os agentes, e o `dgclaw-leitor` aparece depois disso. Um agente que você
deixou parado continua com a imagem antiga até ser recriado. As instruções de plataforma são regravadas sozinhas. O
`AGENT.md` de cada agente não é substituído, porque guarda o que você personalizou nele. Se quiser que a regra
apareça também ali, acrescente esta linha na parte de como o agente age, sem apagar o resto: "Se o seu modelo
principal for o Opus, leitura em volume (dezenas de arquivos, triagem, extração, classificar muitos itens) vai para o
subagente `dgclaw-leitor`; texto e código pesados, para um subagente Sonnet. Sem o `dgclaw-leitor` na sessão, não passe conteúdo de
terceiros a um subagente comum em Haiku. Isso vale no Claude; o Codex não tem o `dgclaw-leitor`."

**Reforço de segurança no menu de comandos da conversa.** Para montar a lista que aparece quando você digita `/`, o painel lê as habilidades na pasta do agente. Agora ele confere cada arquivo antes de ler, e só aceita o que está na pasta daquele agente ou nas habilidades de fábrica. Se uma habilidade sua é um atalho para outro lugar do servidor, ela sai do menu. Se o agente tem acesso a esse lugar, você ainda pode pedir a habilidade pelo nome na conversa. A regra vale também para o Admin: uma habilidade dele que seja um atalho para outra pasta do servidor sai do menu, mas continua funcionando se for pedida pelo nome.

**Apps do agente com tela própria.** Um app web criado pelo agente agora pode abrir num endereço HTTPS só seu, separado do painel. Você publica com um botão na aba Apps do agente e despublica quando quiser. Só o dono entra: colaboradores e chaves de API ficam de fora. Os apps entram por uma porta própria do servidor, separada da porta do painel, onde nenhuma tela do painel existe. O app roda como o próprio agente e alcança o que o agente alcança: publique só app em que você confia como no agente. Se o app guardar cookie, o nome precisa começar com `__Host-app_`.

### Como atualizar (apps do agente)

O `dgclaw atualizar` padrão resolve: ele reconstrói a imagem e recria os agentes, que é o que ensina o painel de cada um a abrir os apps. Nada do que você configurou muda. Se você usa um domínio próprio, cada app publicado pede um registro DNS do tipo A com o mesmo IP do painel; atrás de um túnel ou de outro proxy, o endereço do app precisa ser criado lá. A própria aba Apps mostra o que falta em cada caso. Com um proxy seu, o site de cada app aponta para o socket dos apps (`/run/dgclaw-apps/apps.sock`), e não para a porta do painel; a aba Apps traz o trecho pronto.

**Correção nos comandos enviados pela conversa: `/compact` e `/clear` não travam mais a fila.** Um comando desses mandado pela aba Conversa podia ficar escrito na caixa do Claude Code, sem ser enviado, e as mensagens seguintes ficavam esperando. Reiniciar a sessão repetia o problema. A causa era o menu de sugestões que o Claude Code abre abaixo da caixa: o DG Claw o confundia com a própria caixa e, por segurança, não apertava Enter. Agora ele reconhece o menu. Agentes com o ChatGPT não tinham o problema.

**Correção no atualizador: quem personalizou o DG Claw volta a conseguir atualizar com a assinatura ligada.** Com personalizações, o `dgclaw atualizar` podia parar sem saída: primeiro dizia que elas cruzavam com a versão nova, mesmo sem cruzar, e depois do ajuste recusava o próprio resultado.

- **O que mudou.** A comparação agora é com a versão assinada que vai ser instalada, e não com o que ainda está em preparação no GitHub. As suas mudanças são juntadas à versão nova sem reescrever o que você já tinha gravado, então um conflito resolvido uma vez não volta na atualização seguinte.
- **Prós e contras.** O histórico da branch `personalizacoes` ganha um registro de junção a cada versão. Em troca, os commits anotados no `PERSONALIZACOES.md` continuam valendo.
- **Segurança.** A assinatura continua obrigatória, e a conferência ficou mais exata: por cima da versão assinada só entram as suas mudanças. Uma branch refeita por cima da `main`, com novidades que ainda não saíram em versão assinada, espera a versão seguinte.
- **Impacto e conferência.** Quem não personalizou o programa não nota diferença. Vale igual para agentes com Claude e com ChatGPT (Codex). Para conferir, `sudo dgclaw personalizacoes conferir` mostra como as suas mudanças ficam diante da versão nova, sem mudar nada.

**Correção na memória gasta por duas rotinas dos agentes com Claude.** A rotina que registra o consumo, a cada 5 minutos, e a que cuida da compactação automática liam o arquivo da conversa inteiro, mesmo quando só o fim interessava. Numa conversa de 200 MB, isso ocupava de 260 a 420 MB de memória por alguns instantes. Agora elas leem só o fim: a primeira continua de onde parou, e as duas ficam perto de 20 MB nesse mesmo teste. Os valores registrados são os mesmos. Na primeira vez depois da atualização, o registro de consumo ainda lê o arquivo uma vez, aos poucos, para marcar onde está. Um aluno apontou o problema. Agentes com o ChatGPT (Codex) não usam essa leitura. O `dgclaw atualizar` padrão basta.

### Como atualizar (cards no Codex)

O `dgclaw atualizar` padrão traz a opção, desligada em todos os agentes. Se você não usa cards no ChatGPT, não precisa fazer nada.

**Para ligar num agente,** peça ao Admin ou rode no servidor `sudo dgclaw agente cards-codex <nome> --liberar sim` e depois `sudo dgclaw agente reiniciar <nome>`. Para desligar, use `--liberar nao` e reinicie de novo: enquanto o agente não reinicia, vale o que estava antes. Sem `--liberar`, o comando mostra o valor gravado. A escolha continua valendo depois de atualizar, reparar ou recriar o agente.

**Antes de ligar, saiba o que muda.** Os cards daquele agente no Codex, novos e antigos, passam a rodar comandos, alterar arquivos e acessar a internet sem pedir aprovação, mesmo que a configuração do Codex diga somente leitura. Isso inclui os cards que o próprio agente abre quando recebe uma tarefa longa. O que conta é a IA de cada card, e não a da conversa principal: um card antigo do Codex continua no Codex, e ganha esse alcance, mesmo num agente que hoje conversa pelo Claude. Um card enganado por um texto malicioso, vindo de um documento ou de uma página, pode enviar para fora tudo o que o agente consegue ler: os arquivos, a memória, as chaves (as do cofre dele e as da empresa) e qualquer login salvo nele. O card também pode mudar o bloqueio de envio do Gmail que a conversa no Claude segue. Ele continua sem alcançar o servidor e os outros agentes. Por isso, faça três coisas antes de ligar. Deixe com o agente só as chaves de que ele precisa, no cofre dele e nas atribuições da empresa. Confira as chaves de API do painel daquele agente (as que começam com `dgc_`) e revogue as que não usa mais, porque quem tem uma delas também pode abrir um card no Codex. E guarde fora do agente, por exemplo no seu computador, uma cópia do que não pode ser alterado nem perdido.

**Se você desligar depois** e reiniciar o agente, os cards que já estavam abertos passam a voltar só com leitura, também depois de uma pausa: os comandos deles falham. Isso vale mesmo que a configuração do Codex daquele agente diga outra coisa. Um card novo segue essa configuração até a primeira pausa ou reinício. Mas desligar não desfaz o que um card liberado já tenha mudado na pasta dele. Se você desconfiar que um card foi enganado, pare o agente com `sudo dgclaw agente parar <nome>` e siga a orientação do guia `docs/SEGURANCA.md`, na parte "Quem isola os comandos do agente", antes de voltar a usá-lo.

**Se você voltar no tempo,** abra cards novos em vez de continuar os que já foram liberados. Isso vale para uma versão anterior do DG Claw e para um backup feito antes de ligar a opção: os dois voltam sem o registro de que ela foi desligada, e um card antigo pode continuar com o acesso que tinha. Feche esses cards.

**Para conferir depois de ligar,** abra um card no Codex e peça, trocando a palavra por uma que você inventar na hora: "no terminal, crie um arquivo novo com `mktemp ~/teste-XXXXXX`, escreva nele a palavra jabuticaba e me diga o nome". Depois peça à conversa principal do agente para ler esse arquivo. Se a palavra estiver lá, os comandos do card estão funcionando, e você pode pedir para apagar só esse arquivo.

Um agente que estava desligado durante a atualização ainda não conhece a opção. Quando quiser voltar a usá-lo, ligue com `sudo dgclaw agente iniciar <nome>` e rode `sudo dgclaw agente recriar <nome>`. Nada muda nos cards do Admin.

### Como atualizar (habilidades dos agentes no Codex)

O `dgclaw atualizar` padrão resolve: ele monta a imagem nova e troca a caixa de cada agente, sem mexer na memória, nas
conversas nem nas habilidades que você criou. Para conferir depois, peça ao agente a lista das habilidades dele.
Um agente que estava desligado durante a atualização continua como antes: quando quiser voltar a usá-lo, ligue com
`sudo dgclaw agente iniciar <nome>` e depois rode `sudo dgclaw agente recriar <nome>`.

Em agente que usa o ChatGPT (Codex) e foi criado antes desta versão, o `AGENTS.md` dele ainda cita a pasta antiga. Na seção
"Como chamar as skills", troque `.dgclaw/plugin/skills/<nome>/SKILL.md` por `~/.agents/skills/<nome>/SKILL.md` (para `tela` e `mesa`, o caminho é `/opt/dgclaw/app/skills/<nome>/SKILL.md`). Na seção "Aprender
skills", troque `.agents/skills/<nome>/SKILL.md` por `.claude/skills/<nome>/SKILL.md`: assim a
habilidade nova continua valendo se você trocar o motor do agente. Não substitua o arquivo inteiro, porque ele guarda o que você personalizou.

Se você já distribuiu uma habilidade da empresa a um agente, ele pode ter duas pastas separadas, `~/.claude/skills` e
`~/.agents/skills`, e uma habilidade sua que esteja só na primeira não vale no Codex. Para conferir, rode no terminal do agente
`ls ~/.claude/skills ~/.agents/skills && [ ~/.claude/skills -ef ~/.agents/skills ] && echo uma`. Se a última linha for `uma`, a pasta é
uma só e não há nada a fazer. Se as duas listas aparecem sem essa linha, as pastas são distintas. Nesse caso, peça ao agente para pôr em
cada pasta uma cópia do conteúdo da habilidade que falta, sem mover nem apagar as que já existem. Um nome que aparece nas duas pode ter
conteúdos diferentes, porque cada motor usa a pasta dele: se você personalizou uma habilidade, confira a versão nas duas.

Se você copiar uma habilidade de fábrica para mudar um programa que vem dentro dela, troque também o endereço no `SKILL.md` da sua
cópia. As de fábrica chamam os programas pelo endereço oficial, `/opt/dgclaw/app/skills/...`, e uma cópia sem essa troca continua
rodando o programa original. As cópias que você já tinha não mudam.

### Como atualizar (menu de comandos)

O `dgclaw atualizar` padrão resolve. Não há nada para ajustar à mão.

### Como atualizar (quem tem personalizações)

Se a atualização passar sem reclamar, não há nada a fazer. Se ela parar por causa das personalizações, existe um passo a mais só
desta vez, porque quem confere ainda é o atualizador antigo, que já está instalado. A saída é usar o atualizador que vem nesta
versão, depois de conferir a assinatura dela. No terminal do servidor, como root, trocando `vX.Y.Z` pelo número desta versão:

```bash
versao=vX.Y.Z; novo=$(mktemp -d /root/dgclaw-atualizador.XXXXXX) && cd "$novo" &&
confianca=/etc/dgclaw/assinatura/allowed_signers && test -f "$confianca" &&
test -z "$(find /etc/dgclaw "${confianca%/*}" "$confianca" -maxdepth 0 \( -type l -o ! -user root -o -perm /022 \))" && ! grep -qi cert-authority "$confianca" &&
git clone --quiet --no-checkout --depth 1 --branch "$versao" https://github.com/DGatoM/DG-Claw . && tag=$(git rev-parse --verify "refs/tags/$versao") &&
test "$(git cat-file tag "$tag" | sed -n '1,/^$/{s/^tag //p;}')" = "$versao" &&
git -c gpg.format=ssh -c gpg.ssh.program=/usr/bin/ssh-keygen -c gpg.program=/bin/false -c gpg.x509.program=/bin/false -c gpg.ssh.allowedSignersFile="$confianca" verify-tag "$tag" &&
test "v$(git show "$tag^{commit}:VERSION")" = "$versao" && git -c core.hooksPath=/dev/null checkout --quiet --detach "$tag^{commit}" &&
"$novo/bin/dgclaw" atualizar --exigir-assinatura --simular
```

O bloco confere se só o root pode mudar a chave gravada, baixa a versão numa pasta nova e confere o nome e a assinatura dela antes de abrir qualquer arquivo. Se algo não bater, o
resto não roda, e não vale insistir. A simulação mostra o que muda. Se alguma personalização cruzar de verdade com esta versão,
ela diz qual e como juntar as duas (o capítulo é "Personalização que cruza com a versão nova", em `docs/ATUALIZAR.md`). O parecer
e o seu ok seguem como sempre, com `"$novo/bin/dgclaw"` no lugar de `dgclaw`. Nas próximas versões volta a bastar o comando de
sempre, e a pasta `/root/dgclaw-atualizador...` pode ser apagada. Se a sua branch já tinha sido refeita por cima da `main` e a
simulação recusar, volte antes para a cópia dela.

## [1.3.0] - 2026-12-29

**Correção no vigia dos agentes: um agente que para de responder agora se recupera sozinho.** Um agente podia ficar sem responder enquanto o sistema dizia que ele estava saudável. A causa principal foi corrigida: uma mensagem com um valor guardado no cofre, como um e-mail de login, podia ficar escrita na caixa do terminal sem ser enviada. O vigia também mudou. Ele reinicia o agente e só diz que voltou depois de uma resposta de verdade. Se o reinício não resolver, ele abre uma conversa nova, e a anterior fica guardada. Se nem assim houver resposta, ele avisa que é preciso alguém olhar. Você recebe um aviso quando ele age e outro quando o agente volta. Antes, um agente com certas integrações instaladas nunca era reiniciado sozinho, e isso também foi corrigido. Uma conversa com mais de 30 MB é trocada por uma nova quando o agente está parado há meia hora, antes que ela cause problema. Vale para agentes com Claude e com ChatGPT. Os prazos e os limites podem ser ajustados: veja `docs/SAUDE-E-MODO-SEGURO.md`.

**Correção no aviso de login em agente com chave de API ou com o Codex.** O vigia podia dizer que esse agente estava sem login na Anthropic, mesmo respondendo, e por isso a recuperação automática não rodava nele.

**Correção na primeira mensagem de uma conversa nova.** A sugestão em cinza que o Claude Code mostra na caixa vazia era lida como texto já digitado, e a mensagem era recusada ou ficava na fila.

**Correção na memória dos agentes: um programa pesado não congela mais o agente inteiro.** Um agente com um programa que gastava muita memória podia ficar congelado por dias, com o próprio vigia dele parado. Agora cada agente tem um limite só: quando ele é atingido, o sistema do servidor escolhe um programa daquele agente para encerrar, em geral o que mais gasta memória, e o agente pode precisar ser reiniciado. Por padrão, um agente novo recebe 75% da memória disponível para agentes na prioridade normal, 50% na baixa e 100% na alta, com um mínimo de 2 GB. O agente principal recebe 100%. Um agente que já existe não perde memória, a não ser que você tenha configurado um limite menor para ele.

**A sentinela do servidor encerra programas presos e avisa antes de a memória travar.** Ela pede o encerramento de um conversor de vídeo, áudio, imagem ou documento que passa de 6 horas rodando dentro de um agente. Faz o mesmo com um programa que fica acima de 60% da memória do agente por cerca de 10 minutos, ou cerca de 3 minutos se o agente já estiver com pouca memória. O aviso que você recebe é do pedido: se o programa continuar rodando, a sentinela confere de novo e pode forçar o encerramento. Também há um aviso novo quando a memória de um agente, ou do servidor, está tão cheia que ele pode parar de responder. Para mudar ou desligar, use `PROCESSO_HORAS` e `PROCESSO_MEMORIA_PCT` na configuração da sentinela (`docs/SENTINELA.md`). Os comandos que o agente roda com `dgclaw-pesado` passam a ter um tempo máximo de 4 horas quando ninguém define outro.

**Correção na gravação e na leitura de arquivos dentro da pasta de cada agente.** O programa do servidor e o painel rodam como root e mexem em arquivos da pasta do agente, que o próprio agente também pode alterar.

- **Que problema resolve.** Antes, o caminho era conferido primeiro e usado depois. Um agente comprometido podia trocar uma pasta por um atalho nesse intervalo e fazer o root gravar ou ler fora da pasta dele. Isso valia para comandos como `dgclaw agente reparar` e para partes do painel, como miniaturas, histórico e respostas aos pedidos do agente. Dois atalhos que apontam um para o outro também podiam travar o painel. O problema foi reproduzido em testes, e não há registro de uso indevido.
- **O que mudou.** Nessas leituras e gravações, o sistema abre cada pasta sem seguir atalhos e trabalha dentro da pasta que abriu. Ao substituir um arquivo pelos comandos do `dgclaw`, ele também confere no fim se o arquivo ficou no lugar certo. Se encontra um atalho onde não devia, ele para e avisa. As miniaturas só aceitam formatos de vídeo e de imagem que não puxam outros arquivos.
- **Por que desse jeito.** Conferir o caminho mais vezes só diminuiria o intervalo. Trabalhar na pasta já aberta tira o intervalo, e a regra fica em um lugar só no programa e em um só no painel.
- **Prós e contras.** A pasta de um agente não serve mais de passagem para o resto do servidor. Em troca, um arquivo que você tenha posto ali como atalho para fora da pasta deixa de ser lido ou gravado por esses recursos, e um vídeo em formato incomum pode ficar sem miniatura. Um agente com Claude que você tenha cadastrado à mão com o histórico (`transcripts_dir`) fora da pasta dele deixa de mostrar esse histórico no painel, com um aviso. Nada se perde no disco: para voltar a ver, traga a pasta do histórico para dentro da pasta do agente e corrija o caminho no cadastro. O cadastro padrão não muda.
- **Segurança.** Não há permissão, rota ou serviço novo. O root continua fazendo o mesmo trabalho, com um alcance menor.
- **Impacto e conferência.** Conversas, memória, chaves e configurações ficam como estão, em agentes com Claude e com ChatGPT (Codex), e o `dgclaw atualizar` padrão basta. Depois dele, `sudo dgclaw status` mostra os agentes como antes, e o histórico e as mídias abrem no painel. Se aparecer um aviso sobre um atalho na pasta de um agente, não abra nem copie o destino dele pelo servidor, porque quem o escolheu pode ter sido o agente. Para voltar a usar o arquivo, ponha no lugar do atalho um arquivo que você mesmo tenha, ou o do backup.

**Ajuste no `dgclaw status`: aviso sobre chaves antigas guardadas na pasta do agente.** Só vê esse aviso quem tem, na pasta de um agente, sobras do cofre de chaves usado antes da versão 1.0.0. O status também avisa quando encontra um atalho no lugar dessa pasta: nesse caso ele não conferiu, e isso não quer dizer que houve exposição. O texto agora é sempre o mesmo e não repete nomes de arquivos dessa pasta, porque quem escreve nela é o agente, e o status deve mostrar só o que o próprio DG Claw afirma. A limpeza sugerida passou a rodar dentro do agente, com menos poder do que antes, e assim não alcança nada fora dele. O aviso também passou a recomendar a troca das chaves antigas. Em troca, ele deixa de listar os nomes dessas chaves, e a limpeza exige o agente ligado. Nada é apagado nem alterado sozinho, e não há passo a fazer na atualização. Para conferir, rode `sudo dgclaw status`: sem sobras, nada muda na tela; depois de uma limpeza, o aviso some.

### Como atualizar (memória dos agentes)

O `dgclaw atualizar` padrão aplica tudo, porque ele troca a caixa de cada agente. A memória que um agente já podia usar não diminui,
a não ser que você tenha configurado um limite menor para ele.
Se um agente seu faz conversões longas, saiba que passam a existir dois limites de tempo. A sentinela encerra uma ferramenta
de conversão que passa de 6 horas: para mais que isso, antes de atualizar peça
ao Admin para acrescentar a linha `PROCESSO_HORAS=12` no arquivo `/etc/dgclaw/sentinela.conf`, sem mexer nas outras linhas (a
versão atual só anota no registro que ainda não conhece essa linha). E o comando rodado com o
`dgclaw-pesado` para em 4 horas: para mais que isso, peça ao agente para usar `--timeout` (ou `DGCLAW_PESADO_TIMEOUT`), em
segundos, como `--timeout 36000` para 10 horas. O limite da sentinela conta cada execução do
conversor: um lote em que cada uma termina antes de 6 horas precisa só do `--timeout`.
Um agente que estava desligado durante a atualização não é trocado: quando quiser voltar a usá-lo, ligue com
`sudo dgclaw agente iniciar <nome>` e depois rode `sudo dgclaw agente recriar <nome>`.
Os avisos da sentinela chegam no painel e, se você ativou as notificações dele, no celular. Para receber também no Telegram ou
no e-mail, rode `sudo dgclaw sentinela configurar --perguntar` no servidor.

## [1.2.5] - 2026-12-23

**Correção no cartão de permissão: pedidos feitos por um ajudante em segundo plano.** Quando quem pedia a permissão era um ajudante que o agente tinha colocado para trabalhar em segundo plano, o cartão dizia "O agente não informou o que quer fazer", e um colaborador não conseguia aprovar nem negar, mesmo sendo dele o trabalho. As mensagens seguintes ficavam esperando na fila. Agora o cartão mostra o comando, e o colaborador decide os pedidos que nasceram das mensagens dele. Com dois ajudantes ao mesmo tempo, o cartão também podia sumir antes da resposta ou apontar para o comando do outro. Agora a decisão vai direto para o pedido que o cartão mostra, e não mais para o que estiver aberto no terminal: com vários pedidos, eles aparecem um de cada vez, e um clique repetido ou vindo de outra aba não vale para o pedido seguinte. Nos pedidos de outras ferramentas, como as de uma integração, o cartão mostra o nome e os campos, sem os valores, e só o dono decide. Se o painel não conseguir identificar um pedido, o dono pode negá-lo, e o agente segue e pode pedir de novo. Quem aprova pela API precisa enviar o `pedido_id` que vem na atividade do agente; o colaborador envia também o `tool_use_id`. Vale para agentes com Claude; com o ChatGPT o pedido de permissão continua sendo respondido pelo terminal.

**Correção no sistema de atualização: arquivo igual ao da imagem não trava mais a troca do agente.** A atualização podia terminar incompleta, listando como alterados arquivos que eram idênticos aos originais e só tinham a data de modificação diferente. O inventário feito antes de trocar o container agora compara com a imagem que criou o agente o conteúdo, o dono, a permissão e os atributos de cada arquivo alterado, e deixa de fora as cópias de segurança que o próprio sistema faz da lista de pacotes. A instalação das rotinas também parou de regravar arquivos que não precisavam de mudança. Continuam aparecendo na lista, de propósito, as coisas que a troca não devolve, como o crontab do agente.

### Como atualizar (atualização que terminava incompleta)

O `dgclaw atualizar` padrão resolve. Um agente que ficou na caixa antiga por causa disto é trocado na próxima atualização.
Se ainda aparecer uma lista, ela é de coisas que existem só na caixa, e vale ler antes de decidir.

## [1.2.4] - 2026-12-23

**Correção no instalador: o programa instalado passa a ser sempre do root.** Se você clonou o DG Claw com uma conta comum e instalou com `sudo`, os arquivos em `/opt/dgclaw/app` e as habilidades do Admin ficavam com o dono e a permissão dessa conta. Agora a instalação e a atualização deixam esses arquivos como `root:root`, sem escrita para grupo e outros. Os arquivos que podiam ser executados ou lidos continuam assim.

**`dgclaw seguranca resumo <rodada>` explica quando o arquivo da rodada está danificado.** Em vez de um erro técnico, o comando diz qual rodada tem o problema e sugere `sudo dgclaw seguranca resumo --todos`.

### Como atualizar (dono dos arquivos do programa)

O `dgclaw atualizar` padrão já acerta as instalações existentes, e nada do que você configurou muda. Só há um caso a
conferir: se você criou, dentro da pasta do repositório, um link simbólico que aponta para fora dela, ele deixa de ser
copiado e o instalador avisa qual é. Se precisar do arquivo, ponha uma cópia dele no lugar do link.

A pasta `/opt/dgclaw/app` passa a ser trocada inteira a cada atualização. Se você a transformou em um link para outro
disco, ponha antes no lugar do link uma cópia da pasta para a qual ele aponta: com o link, o instalador e o
`dgclaw atualizar` param sem mudar nada e avisam. Se houver nela um repositório git ou um
disco montado, o instalador para antes de mudar qualquer coisa e mostra o que fazer.

## [1.2.3] - 2026-12-22

**Correção na fila de mensagens: o agente não fica mais parado sem receber o que você escreveu.** Quando o agente tinha vários ajudantes trabalhando em segundo plano, quando a confirmação de uma mensagem demorava, quando um texto começado no terminal era apagado, quando o próprio programa do agente congelava ou quando o texto trazia alguns emojis ou caracteres invisíveis (comuns em texto copiado de site ou de WhatsApp), o programa que digita para o agente parava de confiar na tela. As mensagens ficavam na fila, às vezes até alguém reiniciar, enquanto o painel dizia que estava tudo bem. Essas causas foram corrigidas. Se a digitação travar por outro motivo, agora o painel mostra há quanto tempo o agente está sem receber mensagens, a tela do momento fica gravada para diagnóstico, o agente reinicia sozinho em alguns minutos e as mensagens que esperavam são entregues na ordem. Se houver uma tarefa paralela aberta ou alguém tiver escrito no terminal, ele não reinicia sozinho: você recebe o aviso e decide pelo botão Reiniciar sessão. Você recebe um aviso quando ele trava e outro quando volta. Uma mensagem que pode já ter sido entregue não é reenviada sozinha: ela fica na conversa para você decidir. Vale para agentes com Claude e com ChatGPT, e para o Admin. Detalhes em `docs/SAUDE-E-MODO-SEGURO.md`. O painel também passou a neutralizar marcas de envelope escritas com caracteres invisíveis no meio, para uma mensagem não se passar por outra.

**Avisos automáticos ao Admin mais curtos e sem emojis.** Os avisos que o servidor manda ao Admin (ronda de segurança, versão nova, boletim, integração com defeito e fim de atualização) tinham até 2.300 caracteres, e o da ronda levava o modelo inteiro do alerta, com emojis. Se havia ajudantes trabalhando em segundo plano, esse texto podia parar no meio da escrita, e as suas mensagens ficavam na fila por horas. Agora cada aviso é uma linha de até 256 caracteres, e a orientação completa fica em `docs/AVISOS-AO-ADMIN.md`, que o Admin lê no próprio servidor. O alerta que você recebe na conversa continua igual.

### Como atualizar (avisos ao Admin)

O `dgclaw atualizar` padrão traz tudo. Só há um passo a mais se você personalizou as instruções do Admin: o seu arquivo é
mantido, e a versão nova fica ao lado, em `/opt/dgclaw/admin/CLAUDE.md.novo` (ou `AGENTS.md.novo`). Nesse caso, peça ao Admin
para juntar ao seu arquivo a linha que troca `dgclaw seguranca resumo` por `dgclaw seguranca resumo <rodada>`, sem
apagar o que você personalizou.

## [1.2.2] - 2026-12-16

**Mensagem longa com muitas linhas não suspende mais a digitação automática.** Uma mensagem com dezenas de linhas (por exemplo, um recado de WhatsApp com 50 linhas curtas) deixava a caixa de texto do agente mais alta que a janela do terminal, o runner deixava de enxergar a caixa, parava de digitar e a fila de mensagens travava. Agora o terminal dos agentes que usam o Claude é mais alto (200 linhas) e a caixa cabe inteira; no Codex nada muda, porque a caixa dele já rolava por dentro. A mudança vale para as sessões que subirem depois da atualização: um agente que já estava rodando continua com o terminal antigo até ser reiniciado. Com a janela maior, a leitura da tela ficou mais cuidadosa: uma caixa antiga seguida de muita saída não conta como a caixa atual, e um rascunho feito só de traços de desenho não é lido como caixa vazia.

**Sessão do agente mais leve: instruções enxutas, ferramentas desligadas por agente.** A sessão do
agente voltava muito pesada da compactação, porque o que é carregado sempre (identidade, `CLAUDE.md`, `MEMORY.md` e
working-memory) passava de 70 mil caracteres, com a mesma regra repetida em mais de um arquivo. As instruções de
plataforma (`templates/ambiente/agente.md`), as do workspace (`CLAUDE.md` e `AGENTS.md`, geradas da mesma fonte) e o
`AGENT.md` de um agente novo ficaram só com a regra e uma linha de índice por tema, e o passo a passo foi para
`docs/AGENTE-REFERENCIA.md` (o agente lê a seção de que precisa com `cat`, porque arquivo aberto pela ferramenta Read
volta inteiro depois de cada compactação e a saída do terminal não volta). Os pokes e as docs de consulta passam a ser
lidos por `cat` pelo mesmo motivo. O agente também passa a saber que conectores do claude.ai, plugins sincronizados e
algumas ferramentas nativas podem estar desligados nele, e que o Admin libera. Do lado do runner e do Admin: o comando
`dgclaw agente sessao-leve <agente>` mostra as três listas que o agente tem no `runner.json` (`conectoresClaudeAi`,
`pluginsSincronizados` e `ferramentasDesligadas`) e, com `--conectores`, `--plugins` e `--ferramentas`, grava exatamente
as listas que o dono disser, mostrando antes e depois. O Admin não lê a casa do agente: quem decide as listas é o dono, conversando com o
agente sobre o que ele usa. Uma opção repetida recusa a operação inteira, e a prévia (`--ensaio`) mostra como "antes" o valor que
já está gravado. Um agente novo nasce com Gmail, Google Calendar
e Google Drive, sem plugins sincronizados e com as ferramentas nativas grandes desligadas, e repetir `agente criar`
mantém o que o dono já tinha nessas três listas. Além disso, o teto de compactação padrão passou a ser 150 mil tokens (`DGCLAW_COMPACT_THRESHOLD`), a compactação do Claude ganhou um
resumo objetivo (o Codex segue com o resumo padrão dele) e o tamanho da working-memory tem um teto-meta configurável (`DGCLAW_WM_MAX_BYTES`; as seções protegidas são preservadas mesmo que o arquivo passe um pouco do valor).

### Como atualizar (sessão do agente mais leve)

Nesta versão a sessão dos seus agentes pode ficar bem mais leve, e a economia depende de uma escolha sua: quais
conectores e ferramentas cada agente realmente usa. Depois de atualizar, converse com cada agente sobre o que ele usa de
verdade e decida as três listas (conectores e plugins que ficam, ferramentas a desligar). Peça ao Admin que ajuste o
agente a partir delas: ele parte do que o agente tem hoje, nunca religa o que você já desligou e confere cada nome, e depois
reinicie o agente: se ele estiver ligado, espere a tarefa terminar e use `dgclaw agente reiniciar <slug>`; se estiver desligado e
já tiver sido atualizado, use `dgclaw agente iniciar <slug>`. Um agente que estava parado quando você rodou `dgclaw atualizar`
continua com o container antigo, e o programa que roda dentro dele ignora as três listas. Para esse, use `dgclaw agente iniciar <slug>`
e depois `dgclaw agente recriar <slug>`, sem `--forcar`, porque assim o `recriar` confere antes se há algo que existe só dentro
do container e que seria perdido. Se o agente já foi recriado, o `recriar` avisa que não há nada a fazer. Se o arquivo `.claude.json` do agente existir mas não puder ser lido (grande demais, JSON inválido ou lista de conectores em formato errado), a sessão sobe sem nenhum conector do claude.ai, nem os permitidos, e o aviso no log diz a causa; eles voltam quando o arquivo ficar legível e o agente reiniciar. Arquivo ausente ou sem a lista segue como antes. No acesso por chave de API, um `.claude.json` com JSON inválido continua impedindo o agente de ligar, como já acontecia. As três listas servem para deixar a sessão leve e não funcionam como barreira de segurança: um conector ou plugin que ainda não apareceu no histórico ou na leitura pode carregar. Quem precisa barrar de verdade desconecta ou revoga o conector na conta do claude.ai. A lista vazia de conectores só tira os conectores da sessão do runner, e uma rotina que abre outro processo (como a reflexão noturna) não passa por essas listas. As suas instruções personalizadas (`CLAUDE.md`, `AGENTS.md`, `MEMORY.md` e
`AGENT.md`) não são substituídas pela atualização.

**Conversas que compactam sozinhas perto de 150 mil tokens.** A compactação automática do próprio Claude Code e do Codex
agora vem ligada em toda sessão que o runner sobe: agentes, Admin e cards, nos dois motores. Antes, o Claude só compactava
com a janela quase cheia (380 mil ou 980 mil tokens, conforme a versão) e o Codex em 90% da janela dele, e o Admin só
tinha a nativa, também com a janela quase cheia. O CLI resume o que veio antes e segue; o histórico completo continua no
disco. Quem quiser outro limite
define `DGCLAW_AUTO_COMPACTACAO_TOKENS` (de 70000 a 1000000). Com `0` ou `off`, o DG Claw deixa de ajustar e o CLI volta ao padrão dele. O que você já tinha escolhido
continua valendo: a janela do Claude (`CLAUDE_CODE_AUTO_COMPACT_WINDOW` ou `autoCompactWindow` nos arquivos de
configuração dele), a compactação desligada (`DISABLE_AUTO_COMPACT` ou `autoCompactEnabled: false`) e o `model_auto_compact_token_limit` do seu `config.toml` do Codex.

### Como atualizar (compactação automática)

O `dgclaw atualizar` padrão já traz a mudança. Cada agente e o Admin só passam a usá-la no próximo reinício da sessão: um
agente que está em execução continua como estava até reiniciar. Um agente que estava parado durante a atualização conserva
o container antigo: quando voltar a usá-lo, ligue o agente e rode `dgclaw agente recriar <agente>`.

**Documentação nova: playbook de implantação do DG Claw em um cliente.** Para a equipe que instala o DG Claw na empresa de
outra pessoa, `docs/IMPLANTACAO.md` junta em sete etapas, na ordem certa, o caminho do servidor até as rotinas: infraestrutura,
instalação, integrações, um agente por pessoa, integrações por função, automação dos processos e vigias. Junto vêm os requisitos
do servidor, a ficha de integração que o cliente preenche (`docs/implantacao/FICHA-DE-INTEGRACAO.md` e
`templates/implantacao/ficha.json`) e guias de integração para WhatsApp, Google Workspace, Meta e Instagram, Kommo, Omie, banco
de dados e sistema sem API, em `docs/implantacao/integracoes/`. É só documentação: nada muda no servidor de quem já usa.

**Correção no aviso de segurança: a janela "Seu ambiente está em risco" só abre sozinha em emergência real.** Quem abria o painel via
essa janela por falhas que não existem no servidor. O caso típico era o `cross-spawn`, que só tem falha no Windows e vinha de um
arquivo usado apenas nas verificações de código do DG Claw, que nunca é instalado no servidor. Agora a ronda de segurança confere,
antes de classificar cada falha, se ela se aplica a este servidor: pacote usado só no desenvolvimento (do arquivo da raiz, que nunca é instalado) e falha que a equipe do DG Claw conferiu e
marcou como não aplicável saem das listas de ação e vão para uma seção recolhida da tela Segurança, "Itens que não se
aplicam a este servidor", cada um com o motivo. Quando o texto da falha cita só Windows ou macOS, ou quando não dá para confirmar
a versão instalada, o item aparece com o selo "A confirmar" e a gravidade reduzida para Média (a gravidade da fonte continua citada no cartão). A janela abre sozinha apenas
para falha crítica que consta como explorada por criminosos e se aplica ao servidor, ou para um aviso marcado como emergência
pela equipe do DG Claw. Falha Alta, falha crítica sem exploração e aviso comum ficam no selo discreto do alto e na tela
Segurança. O botão "Tirar do ar" dos cartões também só aparece nesses casos de emergência. Como a janela deixou de depender da
idade da instalação, a carência de 72 horas e a rota `GET /api/v1/seguranca/instalacao` foram retiradas. Os pacotes
`cross-spawn` 7.1.2 e `ws` 8.23.2 (canal do WhatsApp) e o `eslint` das verificações de código também foram atualizados.

### Como atualizar (aviso de segurança)

O `dgclaw atualizar` padrão traz tudo: o novo arquivo `seguranca/relevancia.json` (a lista da equipe com as falhas que não se
aplicam) e as versões corrigidas dos pacotes. Depois dele, a ronda de segurança seguinte (ou
`sudo systemctl start dgclaw-ronda.service`, se o seu servidor tiver essa unidade) reclassifica os achados, e os itens que não se
aplicam saem da lista de ação e do aviso. Nada do que você configurou é alterado. Um agente com o canal de WhatsApp que estava
parado durante a atualização ainda tem a imagem antiga, com o `ws` anterior: ligue o agente e rode `dgclaw agente recriar <agente>`
antes de voltar a usá-lo.

**Correção no áudio e nos avisos de conexão da conversa no celular.** No iPhone em rede móvel, a conexão às vezes cai ou trava no meio, e a conversa mostrava "Load failed" na faixa de lembretes e na da conversa, com a transcrição parada em "transcrevendo…" por mais de um minuto. Agora o envio do áudio mostra o progresso, percebe quando a conexão parou e mostra o botão "Tentar de novo" com o mesmo áudio (a repetição fica com você, para não transcrever o mesmo áudio duas vezes); o áudio é gravado num tamanho menor, que sobe mais rápido no 4G; a faixa de erro da conversa some quando a conexão volta; e a faixa de lembretes só avisa quando a falha se repete. A investigação está em `docs/ERROS.md`.

**Comando `dgclaw implantacao verificar`: confere se a instalação está pronta.** Ele olha a versão e o aviso de atualização, se há uma janela de risco de segurança aberta, os serviços e, em cada agente, o container, o login do motor e uma prova de resposta: um card descartável pede a palavra PRONTO e espera até 180 segundos. Cada item sai como OK, AVISO, FALHA ou INCONCLUSIVO, com a causa e o que fazer, e `--json` traz o mesmo resultado em formato estável. O card de prova usa o provedor, a forma de pagar e o modelo que o agente usa de verdade, e `--so-ler` só lê o que já existe, sem checar versão nem avisar o Admin. A prova só aprova quando a resposta do card é exatamente a palavra PRONTO, e o card só é aceito no formato de id que o runner gera. A segurança avalia a ronda e os boletins cada um por si (uma pendência confirmada vale mesmo com a outra fonte corrompida) e não dá "ok" para boletins de uma consulta que falhou ou está desligada. "Em dia" exige uma checagem de versão válida, de menos de 26 horas e do commit instalado agora. Com o Codex por chave de API a prova por card não roda (fica inconclusiva), para não deixar cópia da chave no card. A ronda só vale como limpa depois de uma rodada concluída. O corte de emergência vale só para a ronda, e a dispensa de boletim só vale com id e data no formato do painel. O Admin passa a usá-lo quando o dono pergunta se está tudo pronto.

**Correção no aviso de atualização: instalação na branch `personalizacoes` compara a base oficial com a main.** Antes, quem tinha personalizações recebia o aviso errado, porque o GitHub não conhecia o commit instalado. Agora a comparação parte da base oficial das suas personalizações, e o aviso diz quantos commits seus ficaram de fora. Quem descobre essa base é o instalador, que a grava no `dgclaw.env`; a checagem só lê essas linhas e continua sem enxergar o clone nem o resto de `/root`.

**Comando `scripts/frota/dgclaw-frota`: para a equipe cuidar de vários servidores de clientes.** Roda na máquina da equipe, lê uma lista local (permissão 600) e faz `listar`, `estado`, `verificar` e `atualizar` por ssh, com comandos fixos e a saída do cliente tratada como dado não confiável. Ele entra como root do cliente, com a chave de suporte da equipe, sem `sudo`, e a saída vai só para o terminal (não há log nem consulta ao painel por HTTP). O `estado` só lê o que o cliente já registrou e diz "cruzamento não verificado" quando falta o resultado do cruzamento das personalizações; só considera "em dia" uma checagem válida, de menos de 26 horas e do commit instalado. A verificação só vale com a resposta completa e coerente (saída 0 ou 1, `.ok` batendo com os itens); do contrário é "indisponível". Na falha a frota mostra só o id do item, o agente e uma orientação fixa, nunca o texto do cliente. `atualizar` só executa com `--sim`; `--ensaio` só lê. O `dgclaw atualizar` passa a sair com o código 20 quando falta o parecer ou o ok do dono, com o 21 quando uma personalização cruza com a versão nova e, só na simulação, com o 22 quando não deu para ensaiar a reaplicação das personalizações; qualquer outro erro continua saindo com 1, e é por esses códigos que a frota separa "parado" de "falhou". O passo a passo está em `docs/FROTA.md`.

**Comando novo: relatório noturno de uso, para quem tem plano de manutenção.** Toda noite o servidor pode mandar à equipe que dá
suporte um relatório só com números do uso de todos os agentes: quem travou, quantas quedas e erros houve, quantos
sinais de frustração apareceram e quais pedidos ficaram parados. Nunca sai um trecho de conversa, nome de arquivo, comando,
e-mail, telefone ou CPF, e dá para trocar o nome dos agentes por `agente-1`, `agente-2`. **Vem desligado**: nada é enviado
até você configurar o destino e ligar. O envio não segue redirecionamento, e uma opção de anonimização escrita errada (por
exemplo `true`) faz o relatório recusar o envio em vez de mandar os nomes reais. O guia está em `docs/RELATORIO-NOTURNO.md`.

### Como atualizar (relatório noturno)

Nada a fazer se você não tem plano de manutenção: o relatório fica desligado e atualizar não o liga. Se a equipe de suporte
pediu o relatório, rode no terminal do servidor `sudo dgclaw relatorio-noturno configurar --perguntar` e depois
`sudo dgclaw relatorio-noturno ligar`. O arquivo `/etc/dgclaw/relatorio-noturno.conf` é criado só se não existir e nunca é
reescrito por uma atualização, e o que você escolheu (ligado ou desligado, horário) também não muda.

**Log de erros e escada de resolução.** O agente e o Admin passam a manter um log de erros: o do agente é o `~/ERROS.md` da pasta dele, que ele mesmo cria na primeira vez que precisar (e, num projeto do dono ou dele, também o `docs/ERROS.md` do projeto); o do Admin é o `/opt/dgclaw/admin/ERROS.md`, que o instalador cria se ainda não existir. Diante de um erro, eles procuram um trecho limpo da mensagem (sem chave, token nem dado pessoal) no log antes de corrigir e gravam uma entrada curta depois de resolver. Se o erro persiste, seguem uma escada: até 2 tentativas próprias e pesquisa na internet; depois o agente pede uma segunda opinião por um card no mesmo motor em que ele roda, que só opina e não altera arquivo, e só então avisa o dono. O Admin não pesquisa na internet nem abre card: depois de 2 tentativas com o que está no servidor, ele conta ao dono. Se a mesma classe de problema volta pela 3ª rodada, revisam o plano em vez de corrigir caso a caso, e antes de cada tarefa escrevem um critério de pronto que um programa consiga conferir. Nenhum `ERROS.md` que já existe é tocado.

**Tela do agente: senha em cima, tela cheia e conversa ao lado.** A aba Tela do painel agora começa pela senha: quem
ainda não tem vê "Primeiro acesso? Crie a senha da Tela" logo no topo, e quem já tem vê uma linha curta com o botão
"Alterar senha". A conferência de três itens virou uma linha de selos, e os problemas continuam aparecendo embaixo
quando existem. Com a Tela aberta, o botão "Tela cheia" faz o navegador do agente ocupar a janela inteira, e a conversa
com o mesmo agente abre pelo botão Conversa, no topo, numa coluna à direita (no celular, num painel por cima da Tela). Ela
começa recolhida, para não aparecer quando você mostra a Tela a alguém, e o botão do olho (modo sigilo) continua nela.
Tudo o que você manda dessa conversa chega ao agente marcado como vindo da Tela (`tela="1"` no envelope, ou `tela: true`
no `POST /api/v1/agents/<agente>/send`), e ele lê e navega na página que você está vendo e responde sobre ela. Preencher e salvar ficam
com você: ele diz o que escrever em cada campo. Enquanto o agente trabalha, as
bordas da Tela ganham um brilho azul. A instrução nova do agente entra sozinha na atualização, como as outras do ambiente.

**Rotina que ficava parada na caixa de entrada.** No modo padrão de injeção (tiocsti), uma rotina com texto longo às
vezes era digitada na sessão do agente, mas o Enter se perdia e ela só era enviada quando a rotina seguinte chegava,
mesmo com o log dizendo "injetado". O injetor agora espera mais antes do Enter quando o texto é longo e confere no
registro da conversa se a mensagem saiu. Se a sessão não reagiu, o log mostra "ENVIO NAO CONFIRMADO" e um aviso para
abrir a sessão e dar Enter nela, em vez de só "injetado". Ele não reenvia nem dá Enter sozinho de novo, para não
mandar nada duas vezes. O modo tmux ganhou o mesmo cuidado. Não há passo manual: o `dgclaw atualizar` leva a
correção.

**Os agentes voltam sozinhos depois de reiniciar o servidor, e só os que foram aprovados.** Antes, ao reiniciar o servidor nenhum agente subia de novo e o painel mostrava erro 502 até alguém ligar cada um à mão. Agora a unidade `dgclaw-agentes.service` liga no boot, na ordem certa (depois da cerca de rede), os agentes que têm uma autorização de ligar no boot, pelo mesmo caminho do `dgclaw agente iniciar`, que reaplica as restrições antes de ligar. A autorização é gravada no fim de um `iniciar`, `criar` ou `recriar` que passou em tudo (cerca de rede, conferência de dentro e, quando exigido, o teste de isolamento) e apagada antes de qualquer parada: `dgclaw agente parar`, teste de isolamento reprovado, falha das restrições, `remover`, troca do container e restauração de backup. Por isso um agente que você parou, que reprovou no isolamento ou que nunca foi aprovado não volta sozinho, e na dúvida o agente fica desligado, com o motivo no registro e o comando para ligar. Com o corte de emergência marcado (inclusive quando o corte usa um `ESTADO_DIR` diferente) ou com uma restauração de backup interrompida nenhum agente sobe. Um agente parado por fora da CLI (`podman stop` direto, falta de memória) perde a autorização em até 2 minutos, pelo timer `dgclaw-agentes-conferir.timer`; o jeito certo de parar continua sendo `dgclaw agente parar`. Também existem os comandos novos `dgclaw agente ligar-parados` (o que a unidade roda no boot), `dgclaw agente autorizar-ligados` (usado pela atualização) e `dgclaw agente conferir-autorizacoes` (usado pelo timer).

O `dgclaw agente remover` agora só trata como "o container não existe" o código 1 do Podman; com outro erro ele para antes de mover a casa ou apagar o registro. O teste de isolamento passou a ser obrigatório onde é exigido: sem o `scripts/teste-isolamento.sh` o `criar` não liga nada, e o `iniciar` ou `recriar` de um agente com marca de bloqueio confere que o teste existe antes de ligar.

Falhas no meio do caminho ficam do lado seguro. Se algo falha depois de o agente ligar (a cerca de rede, a conferência de dentro ou o teste de isolamento), o agente é parado e fica sem autorização, também quando quem ligou foi o reinício do servidor ou uma recuperação de backup. Se o corte de emergência é marcado enquanto o servidor ainda está ligando os agentes, os que faltavam não ligam. Se o corte não consegue gravar o indicador fixo, ele continua e apaga as autorizações, e nenhum agente volta sozinho até você rodar `sudo dgclaw agente iniciar <nome>`. Uma parada que só chegou à memória do servidor (o arquivo saiu, mas o disco não confirmou) passa a gravar a marca de bloqueio de reserva, e as mensagens só dizem que a marca existe quando ela foi gravada. As pendências de restrições que recusam o agente no reinício são só as que significam "a trava não foi confirmada"; a limpeza do gancho antigo, que não afrouxa nada, deixou de recusar e é terminada quando o agente liga. Sem o arquivo da cerca de rede (`lib/firewall.sh`) o agente não é autorizado. Depois de restaurar um backup, a pasta das autorizações é apagada de novo depois da última publicação, e o instalador já liga a conferência periódica sem esperar o primeiro reinício.

Se o prazo da unidade de boot (15 minutos) vence no meio da partida de um agente, a unidade agora contém o que ficou ligado sem as conferências (novo comando `dgclaw agente conter-interrompidos`, chamado pelo próprio systemd depois da unidade). As marcas de bloqueio e de parada só contam como gravadas depois de chegarem ao disco. O corte de emergência confere a limpeza das autorizações e avisa claramente quando a partida automática continua possível, e só apaga o indicador fixo que ele mesmo criou. No `recriar` de um agente bloqueado, o teste de isolamento passa antes de devolver as rotinas guardadas. O boot não liga agentes se o aplicador do firewall sumiu, e a conferência periódica volta a revogar autorizações novas mesmo quando o lote do boot terminou com recusa.

A migração (`agente autorizar-ligados`) não autoriza ninguém se a tabela `dgclaw_emergencia` do `nft` está carregada (um corte confirmado por uma versão antiga, com a pasta de estado alternativa, não deixa indicador no disco) nem quando a consulta ao `nft` falha, e confere as pendências de restrições já dentro da trava, sem apagar uma pendência verdadeira. A conferência periódica agora também recolhe partidas interrompidas (inclusive a de um `ligar-parados` rodado na mão e derrubado no meio), relê o registro depois de pegar a trava para não desligar um agente que acabou de ser aprovado, e não revoga nenhuma autorização enquanto falta o aplicador do firewall. Com `--ensaio`, o registro de partida nunca é apagado.

Duas correções da revisão seguinte. Sem o programa `nft` no PATH a migração agora adia (antes ela tratava isso como "sem corte"). E a contenção de uma partida interrompida não apaga mais o registro na hora: ela grava a hora da contenção, e o registro continua até o container ser trocado ou até um `dgclaw agente iniciar` aprovar o agente, para o timer parar de novo o agente se uma partida atrasada o ligar. O registro também guarda o ID do container, e o timer o descarta sem mexer no agente quando o container foi recriado.

### Como atualizar

Rode `sudo dgclaw atualizar` (ou peça ao Admin para atualizar). O instalador grava e habilita a unidade e o timer sozinho, sem reiniciar nada, e autoriza a voltar no boot os agentes que já estão ligados e passam na conferência, sem parar nenhum. Um agente que estiver ligado mas não passar na conferência (por exemplo com restrição pendente) fica sem autorização e o instalador diz qual e o que fazer: rode `sudo dgclaw agente iniciar <nome>`, que refaz as conferências e autoriza. Os agentes que você parou continuam parados. Para conferir depois de um reinício do servidor, rode `journalctl -u dgclaw-agentes -b` (o `systemctl status` mostra a unidade inativa depois de terminar, e isso é o normal): cada agente aparece ali com o que foi feito.

**Correção no runner: cards de agentes novos não ficam mais parados num convite do Claude Code.** O Claude Code 2.1.296 abre, nas primeiras sessões de cada agente novo, o convite "Try the new fullscreen renderer?". Ele engolia a colagem, e o runner, sem reconhecer a caixa de mensagem, não digitava o pedido do card. Agora cada sessão já nasce com o renderizador definido nas configurações (`tui: "default"`), e com isso o Claude Code não abre o convite. O outro convite dessa versão, "Teach auto mode about your environment?", fica fora desta correção: ele aparece no meio da sessão, e o runner já não digita numa tela que não reconhece. A causa e a regra estão em `docs/ERROS.md`.

**Chave de assinatura conferida fora do GitHub.** A chave que assina as versões passa a ter fonte oficial em https://cpdf.ai/dgclaw/allowed_signers, com bloco de conferência no README, no INSTALL.md e no docs/ASSINATURA.md. O Admin passa a conferir a chave no cpdf.ai em toda atualização.

### Como atualizar (chave de assinatura)

Nesta versão o Admin passa a conferir a chave de assinatura no site cpdf.ai antes de cada atualização. A regra chega sozinha com a atualização (`dgclaw atualizar`), nas instruções de sistema do Admin; não copie esse texto para as instruções que você personalizou, para não ficar uma segunda cópia que uma correção futura não alcança.

## [1.2.1] - 2026-12-12

**Correção na Tela do agente.** Na versão 1.2.0 a Tela não abria: o painel baixava um arquivo `vnc.html` em vez de mostrar o navegador do agente. Isso acontecia porque o painel, por segurança, trata como download qualquer página que venha de dentro de um agente. Agora o Web serve os arquivos do noVNC a partir do pacote `novnc` do servidor, e a proteção continua igual para o resto. A página funciona com o noVNC do Ubuntu 22.04 e do 24.04, e a Tela de um agente só conecta no próprio agente. O servidor também confere o começo de cada conexão da Tela e só deixa passar o login pela senha da Tela: se o agente pedir outro tipo de login (por exemplo, usuário e senha), a conexão é fechada e o motivo fica no log do Web.

### Como atualizar

Peça ao Admin para atualizar o DG Claw (ou rode `sudo dgclaw atualizar`). A atualização instala no servidor o pacote `novnc`, que agora é de onde a Tela carrega a página do navegador do agente; sem ele a Tela mostra um aviso em vez de abrir. Se o noVNC já estava instalado, a atualização não mexe nele. Se algum arquivo dele estiver diferente do pacote, a Tela mostra o caminho exato que falhou e aponta a seção "Reparo do noVNC" de `docs/TELA-DO-AGENTE.md`, que traz o passo a passo para quem administra o servidor (a Tela não mostra comandos). O instalador olha o estado real do pacote: respeita um noVNC retido (hold) e não mexe numa instalação interrompida, só avisa e aponta a mesma seção. Se havia uma pasta `/usr/share/novnc` sem o pacote registrado, ele também só avisa e não instala por cima, para não sobrescrever o que é seu.

## [1.2.0] - 2026-12-10

**Cofre global e biblioteca de skills.** O dono escolhe os recursos de cada agente ou papel no menu do Admin. As chaves pessoais continuam no cofre individual. A biblioteca distribui cada edição para os agentes que receberam a skill.

### Como atualizar (recursos da empresa)

Se o sistema envia a confirmação manual por formulário, o perfil de login precisa de `confirmarDesafio` com o endereço HTTPS exato. Esse endereço precisa ter a mesma origem do formulário de login. Para instalações com Podman executado pelo root, o instalador reserva um bloco livre de 65.536 IDs para `containers` nas duas tabelas da VPS, preservando as faixas existentes.

A tela do cofre abre em `/empresa` no endereço do painel. Um segundo dono pode ser cadastrado com `dgclaw dono adicionar <email>` no terminal do servidor. Na atualização, a imagem dos agentes precisa incluir o novo runner, os auxiliares da biblioteca e a imagem privativa do login. Ao detectar um ambiente empresarial incompleto ou com integridade divergente, o Web reconstrói a projeção e reinicia o runner afetado. Depois, a tela **Recursos da empresa** permite conceder as primeiras permissões. Para usar login automático, a imagem precisa incluir o navegador. Cada sistema também precisa de um [perfil de login conferido pelo Admin](web/docs/EMPRESA.md). O inventário passa a aparecer nas instruções novas dos agentes. Quem personalizou as instruções pode acrescentar a orientação de consultar `dgclaw-integrado` preservando o restante do texto.

**Conversa sempre livre, em todos os agentes e no Admin.** Enquanto um agente roda um comando em primeiro plano (uma
espera com `sleep`, uma instalação, um build, uma atualização), a sua mensagem fica na fila até o comando acabar. A regra
de mandar o trabalho longo para um card e o curto para um subagente já existia, mas era só um texto, e agentes reais
seguiam prendendo a conversa. Agora o runner nega esses comandos na conversa principal e diz como refazer (em segundo
plano ou num card), e o Admin passou a ter a mesma regra número 1 no topo das instruções dele, com o cuidado extra de que
a atualização do DG Claw reinicia o próprio Admin e por isso roda só com `--segundo-plano`. Os cards e os subagentes
continuam esperando à vontade, mas também não podem rodar a atualização do DG Claw por dentro, porque ela reinicia o Admin e mataria o próprio card (o mesmo vale para a restauração com `dgclaw restaurar`, que fica com o dono no terminal do servidor; a simulação é livre). O `install.sh` não reinicia o Admin: é tratado só como comando longo. O card do Admin mantém a identidade do Admin, com as regras de segurança do servidor, e os comandos do `Monitor` passam pelas mesmas travas de reinício. Vale para o Claude e para o Codex (no Codex a trava não olha subagente nem
`run_in_background`, que ele não tem). Quem precisar desligar a trava num agente de trabalho coloca `"travaConversa": false` no
descritor dele; o Admin tem a trava sempre ligada. Comando acima de 10.000 caracteres é negado em qualquer sessão (a trava não consegue conferi-lo inteiro; divida ou grave num script). O instalador recusa os textos do Admin (`admin.md` e `topo-admin.md`) vazios, sem mexer no ambiente atual. A atualização já regrava a identidade de cada agente, então não
há passo manual.

**Aviso de erro do sistema ao dono.** Quando o Claude responde com uma mensagem de sistema em vez de responder (login vencido,
limite semanal ou de 5 horas, API Error 500 ou 529, assinatura com pagamento atrasado), o dono recebe um aviso na rodada seguinte do
vigia da sessão (em até 5 minutos; o vigia só é instalado com a recuperação automática ligada, que é o padrão), com o texto do Claude, o que fazer e desde que horas. Antes, limite e sobrecarga só eram avisados depois de 30 minutos, e a assinatura
pendente era tratada como limite. O aviso só sai com a linha real do Claude Code, leva o texto reconstruído de moldes conhecidos (nunca texto livre do servidor), sai uma vez por incidente, espera 15 minutos antes de repetir o mesmo tipo
(`DGCLAW_ERRO_SISTEMA_RESFRIA_MIN`) e, quando o agente volta a responder, manda "voltou a responder". Não reinicia o agente e vale
com o auto-recovery desligado. Assinatura pendente é um tipo novo de saúde (`assinatura`, recomendação `regularizar_assinatura`).
No runner, se o terminal calar com essa resposta de sistema no fim da conversa, o agente deixa de aparecer como "trabalhando" e a
fila é solta. Vale só para o Claude; a exceção do Codex está em `docs/PARIDADE-CODEX.md`.

**Sentinela do servidor: avisa antes de o disco encher ou a memória acabar.** Uma vigia leve olha, a cada minuto, o disco, a
memória, os agentes (inclusive o WhatsApp deles) e os serviços do servidor. Quando algo sai do normal, ela avisa no Telegram,
no e-mail e no painel (uma faixa no alto das telas, o cartão **Saúde do servidor** na tela Segurança e uma notificação no
celular). Sozinha, ela limpa só o que um catálogo fechado permite (registros
antigos do journal, caches dos agentes e imagens soltas; nunca `/tmp`, `/var/tmp` nem `/var/log`), guarda uma reserva de disco que libera no último momento e, com a memória no limite, fecha
só o navegador do agente que mais gasta, e o religa sozinho quando a memória normaliza. O agente que você parou com
`dgclaw agente parar` aparece como parado e não gera alarme; se ele voltar por outro caminho e cair de novo o alarme volta. Ela nunca reinicia agente nem serviço. O painel, o ssh e o Caddy passam a ficar por
último na fila de quem o sistema fecha quando falta memória, e o diário do sistema ganha um teto de 1 GB. O passo a passo,
inclusive o do monitor externo que avisa se o servidor inteiro cair, está em `docs/SENTINELA.md`. O botão **Testar avisos** só testa o pulso externo quando o servidor está bem e a sentinela rodou há menos de 3 minutos; senão ele diz que não testou, para não apagar um alarme de verdade no monitor externo.

### Como atualizar (sentinela)

Peça ao Admin, no chat: "atualiza o DG Claw". A sentinela já nasce ligada e o painel mostra o estado dela, mas **os avisos
no seu celular só chegam depois que você os configurar**: sem Telegram e sem o monitor externo, os alarmes só aparecem no
painel, e um servidor travado não consegue mostrar painel nenhum. Depois de atualizar, rode no terminal do servidor
`sudo dgclaw sentinela configurar --perguntar` e informe o Telegram e o endereço do monitor externo do healthchecks.io. O Admin explica o passo a passo, mas nunca pede o token, a senha nem o
endereço do pulso na conversa. Se você já tinha definido um teto para o diário do sistema (`SystemMaxUse` do journald), ele não é trocado. O
arquivo `/etc/dgclaw/sentinela.conf` é criado só se não existir, e nunca é reescrito.

**Correção na Tela do agente: conexão que caía a cada minuto e maiúsculas trocadas.** A atualização automática do painel,
de minuto em minuto, redesenhava a aba Tela e fechava a conexão no meio de um login (issue #108). Agora ela só atualiza a
situação, sem mexer na tela aberta nem no que você está digitando no formulário de senha. Com o Caps Lock ligado, as
letras chegavam ao navegador com maiúscula e minúscula trocadas, e o Caps Lock podia ficar preso para o próximo aparelho.
A Tela passa a ignorar as teclas de trava, porque cada letra já chega como você a digitou. Vale para os dois motores,
Claude e Codex, que usam a mesma Tela.

### Como atualizar (Tela do agente)

O `dgclaw atualizar` padrão já aplica as duas correções, porque recria a máquina de cada agente com a imagem nova. Um
agente que estava parado fica com a imagem antiga: quando voltar a usá-lo, ligue o agente e rode
`dgclaw agente recriar <agente>`. Os logins do navegador ficam na casa do agente e são mantidos, mas alguns sites pedem login de novo quando o navegador
reinicia. Depois, recarregue a página do painel para o navegador pegar o arquivo novo da aba Tela.

**App Android (TWA) opcional.** Quem quiser pode ter um app Android que abre o seu DG Claw em tela cheia, sem barra de
endereço, com o ícone na tela inicial e as notificações do painel como notificações do app. O app é gerado no seu
computador com o Bubblewrap, a ferramenta do Google, e não no servidor. O painel passou a publicar o selo do domínio em
`/.well-known/assetlinks.json`, lido de `/etc/dgclaw/app-android/assetlinks.json` e conferido a cada pedido; sem o arquivo
esse endereço responde "não encontrada". Quem não usa o app não percebe nenhuma mudança. O passo a passo, incluindo o
backup da chave do app e a publicação na Google Play, está em `docs/APP-ANDROID.md`.

**Melhoria no layout da conversa em tela larga e média.** Em tablets e dobráveis abertos (a partir de 720 px de largura e 480 px de altura) o menu fica fixo à esquerda, o botão do menu o recolhe e o traz de volta, e a Mesa de tarefas abre ao lado da conversa, sem cobrir o texto. Na tela externa do dobrável e em celulares curtos, a conversa ganhou espaçamentos menores para caber mais mensagens.

**Correção nos limites de memória: o agente principal tem prioridade e os outros usam a memória livre.** Quem tinha vários
agentes ficava com 1 a 2 GB em cada um, e o Admin chegava a recusar a atualização por causa disso. Agora todo agente recebe
o mesmo teto, a RAM da VPS menos a reserva do sistema, só como proteção: ninguém fica com uma fatia fixa, e os agentes
usam a memória que estiver livre. O agente principal (o primeiro criado) passa a ter a proteção maior: quando a memória da VPS acaba, o kernel
prefere derrubar os outros agentes antes dele, e metade da memória útil da VPS (no mínimo 1 GB) fica protegida para ele,
num grupo próprio do systemd (`dgclaw_principal.slice`). Essa é a proteção do próprio kernel, de melhor esforço: se o
principal sozinho passar do teto dele, ele também pode ser derrubado. Os demais agentes têm um nível de prioridade, `alta`, `normal` (o padrão) ou `baixa`, que
decide quem o kernel prefere segurar primeiro quando a memória aperta, e o comando novo `dgclaw agente prioridade <agente>
[alta|normal|baixa]` mostra ou muda esse nível (também existe `--prioridade` no `dgclaw agente criar`). Ao criar um agente
que não é o principal, o comando confere o uso real de memória dos agentes existentes e recusa quando a VPS ficaria no
limite, explicando os números; `--mesmo-assim` cria por sua conta e risco. Recriar e reparar nunca reduzem a memória de um
agente que já existe, e o reparar passa a subir também os limites de 1 a 2 GB que a versão anterior deu aos agentes
adicionais. O aviso de "sobra pouca memória" e o de excesso da soma dos tetos deixaram de existir.

### Como atualizar (memória dos agentes)

O `dgclaw atualizar` padrão já aplica tudo, sem passo manual. Atualizar com vários agentes é seguro: nenhum agente perde
memória, porque o limite de um agente que já existe só sobe, nunca desce. As proteções do agente principal e os níveis
de prioridade entram quando cada agente é recriado, o que o `atualizar` faz quando a imagem muda. Para aplicar já num
agente, rode `dgclaw agente recriar <agente> --forcar`; o `--forcar` pula a conferência de arquivos que só existem dentro
do container, então copie antes para a casa do agente o que precisar guardar. Para escolher o nível de um agente, use
`dgclaw agente prioridade <agente> alta`, `normal` ou `baixa` (o principal ignora o nível). Se você tinha definido
`DGCLAW_CONTAINER_MEMORIA` no `/etc/dgclaw/dgclaw.env`, esse valor continua vencendo o cálculo.

**Ajuste no bloco de uso da assinatura do menu: um bloco só, sempre à mostra, logo abaixo do seletor de agentes.** O uso
ficava numa seção recolhida, com uma lista repetida para cada agente, embora a assinatura seja da conta. Agora o menu mostra
um bloco compacto com o título, a linha "5 horas" com a barra e o percentual, a frase de quando a janela zera ("zera hoje às
18h40"), a linha "Semana" com a sua barra e a sua frase, e embaixo só "medido há 1 minuto". Os rótulos ficam numa coluna,
as barras logo depois e os percentuais à direita, sem rolagem lateral no celular. Quando a janela já virou, aparece 0% com
a frase "zerou às 14h". O bloco mostra o uso da assinatura do agente selecionado, com a medição que o próprio agente fez; ao trocar de agente, o
número passa a ser o da conta dele, e um agente que ainda não respondeu mostra "sem medição ainda". A consulta do uso a cada
runner agora tem limite de tamanho e de tempo. O número é atualizado a cada
minuto enquanto o menu está à mostra. O botão Tutorial do menu virou um "?" pequeno no canto superior esquerdo, para
não ocupar uma linha inteira.

### Como atualizar (bloco de uso da assinatura)

O `dgclaw atualizar` padrão já aplica tudo, sem passo manual. Se depois de atualizar o menu ainda mostrar a seção antiga
"Uso das assinaturas", feche e abra o app (ou recarregue a página): é o navegador usando a cópia guardada da tela.

**Correção no sistema de rotinas próprias do agente: remarcar uma rotina que já tinha disparado.** Uma rotina de uma vez
só, depois de disparar, fica no estado `elapsed` do systemd. Quando o agente a remarcava com `persona-cron-mgr edit`, o
arquivo `.timer` recebia o horário novo, mas o `daemon-reload` seguido de `enable --now` não rearmava um timer que já
estava ativo: o próximo disparo ficava vazio e a rotina remarcada não rodava, sem erro nenhum. Agora, ao remarcar, o
comando pergunta ao systemd se existe próximo disparo e só reinicia o timer quando não existe. Se o reinício falhar, ou se
não der para conferir, a rotina continua gravada e o terminal mostra o aviso com o comando para conferir. A criação de
rotina nova não mudou.

**Correção de segurança: npm 11.21.3 na imagem dos agentes.** O npm que acompanha o Node 22 traz o `cross-spawn` 7.0.6,
com a CVE-2026-137199 (injeção de comando ao abrir arquivos em lote no Windows). A imagem passa a instalar o npm 11.21.3,
que não usa esse pacote.

### Como atualizar (npm da imagem)

O `dgclaw atualizar` padrão já aplica nos agentes ligados. Um agente que estava parado fica com a imagem antiga: quando
voltar a usá-lo, ligue o agente e rode `dgclaw agente recriar <agente>`.

**Aviso quando um agente com avisos retidos para de responder.** Agentes de cliente com `DGCLAW_AVISOS_RETIDOS=1` não entregam
aviso pela conversa, e por isso um agente podia ficar horas sem login sem que o dono soubesse (aconteceu: 22 horas).
Agora o painel confere a saúde desses agentes a cada 5 minutos e manda um aviso ao aparelho do dono quando um deles
para de responder (login, limite do plano, sessão caída, container parado) e outro quando volta ao normal, um aviso
por queda, sem repetir quando o painel reinicia. Nada vai para a conversa do agente. Opcionalmente o mesmo texto também
vai para um comando da equipe (por exemplo, um bot de Telegram). Vale para os agentes no Claude e no Codex; no Codex
depende do arquivo de saúde, que lá ainda é parcial (a queda do container é avisada nos dois). Veja
[docs/AVISO-DA-EQUIPE.md](docs/AVISO-DA-EQUIPE.md).

### Como atualizar (aviso de agente retido)

O aviso no aparelho funciona sozinho depois do `dgclaw atualizar`, para quem já ativou os avisos no celular. Se você
quiser receber também por outro canal, por exemplo um bot de Telegram da equipe, acrescente a linha
`DGCLAW_EQUIPE_AVISO_CMD` ao `/etc/dgclaw/web.env`, sem apagar as outras, e reinicie o painel
(`sudo systemctl restart dgclaw-web`). O exemplo está em `docs/AVISO-DA-EQUIPE.md`. Se você não configurar essa linha,
nada muda além do aviso no aparelho.

**Correção no login do painel e troca de senha do dono pelo painel.** O usuário do dono passou a ser comparado sem
diferenciar maiúsculas de minúsculas e sem os espaços das pontas (teclados de celular e preenchimento automático costumam
mudá-los); a senha continua exata e a comparação segue em tempo constante. O log do servidor agora diz qual campo não
conferiu ("usuário não confere" ou "senha não confere"), sem registrar o que foi digitado, e a resposta ao navegador
continua genérica. A tela de login passou a mostrar quantos minutos faltam quando o bloqueio por tentativas está ativo
(o servidor manda `espera` na volta ao `/login`). O dono logado troca a própria senha em Segurança > Trocar senha
(`/trocar-senha`, rota `POST /api/v1/dono/senha`): pede a senha atual, a nova duas vezes e usa as mesmas regras do primeiro
acesso (mínimo de 12 caracteres). Só a linha do hash no `web.env` é regravada, o limite de tentativas da senha atual é o
do login, as outras sessões caem e a sessão de quem trocou continua. Colaborador e chave de API recebem 403 nessa rota. A troca também invalida o link de primeiro acesso ou recuperação que estiver pendente, deixa uma só linha do hash no `web.env` e fecha de imediato os WebSockets das sessões derrubadas; a senha nova é comparada com a atual já normalizada, como o login faz. A sessão do dono também é conferida até o fim do pedido (uma espera aberta por outra sessão termina com 401 quando a senha é trocada), o hash fica sempre numa linha canônica sem `export`, e o tamanho mínimo da senha (12) vale tanto para o que foi digitado quanto para a forma normalizada, a mesma que o login usa. Se a senha do painel for definida fora do `web.env` (por exemplo numa linha `Environment=` da unidade), a troca pelo painel responde 409 sem gravar nada, porque ela não valeria depois de reiniciar; o mesmo vale quando o `web.env` não é um arquivo comum. Ao reinstalar sem senha nova, o instalador não lê nem regrava mais a linha do hash: só a linha do usuário é atualizada. O instalador, o `dgclaw senha` e o painel agora gravam o `web.env` sob uma trava de pasta comum (`.web.env.trava`, ao lado dele), para uma regravação não desfazer o hash de uma troca feita ao mesmo tempo. O `web.env` também passa a valer sobre o ambiente do serviço para o hash da senha: se ele define `DGCLAW_PANEL_PASSWORD_HASH`, é o valor dele que vale depois de reiniciar. Os pedidos de escrita do dono por `/p/` passam a ser conferidos no fim do corpo mesmo sem Face ID, e o link de recuperação só é apagado depois que o `web.env` novo entra.

**Barra superior da conversa: agentes com rolagem lateral e botões compactos.** Conforme a barra de cima ganhava
botões com nome escrito, ela estourava e empurrava os agentes para fora da tela, sem como clicar neles. Agora os botões
da barra mostram só o ícone, e o nome de cada um aparece ao passar o mouse (e é lido pelo leitor de tela). As bolinhas
com número continuam no canto de cada botão. "Ler em voz alta" e "Conversa contínua" ficaram juntos num botão só, o
**Voz**, que abre um quadro pequeno com os dois controles, cada um dizendo por escrito se está ligado ou desligado; o
botão fica destacado quando um deles está ligado. A fileira de agentes do celular ganhou uma sombra na borda quando há
mais agentes para o lado, continua rolando com o dedo, aceita a roda do mouse e mantém o agente atual à vista.

### Como atualizar (barra superior)

O `dgclaw atualizar` padrão já traz a barra nova. Depois de atualizar, recarregue a página da conversa (no app
instalado no celular, feche e abra de novo) para o navegador pegar os arquivos novos. Não há chave nova nem nada para
ajustar.

**Correção de segurança: a atualização só instala versão assinada.** O `dgclaw atualizar` baixava o código do GitHub e rodava
o `install.sh` dele como root sem conferir de onde vinha. Quem controlasse o repositório ou o clone executaria código como
root em todos os servidores. Agora, quando o seu DG Claw tem a chave de assinatura do projeto (arquivo
`seguranca/assinatura/allowed_signers`), a atualização instala a **tag de versão assinada mais nova** (`vX.Y.Z`) e recusa tag
sem assinatura, tag assinada por outra chave e versão que tente remover ou trocar a chave sem a assinatura da chave anterior. A
chave que vale fica gravada fora do clone (`/etc/dgclaw/assinatura`), só vale assinatura SSH, e uma vez ligada a proteção não
volta para o modo sem conferência. A chave do repositório só entra depois que a versão que a traz foi aceita e instalada. O `git`
roda isolado nessa conferência, e o instalador só roda depois de conferir de novo que o clone está exatamente na versão assinada,
sem arquivo rastreado alterado. Se a conferência recusar, a mensagem diz o que
aconteceu e o que fazer, e nada é instalado. Detalhes e o passo a passo de quem assina: `docs/ASSINATURA.md`.
Falhas reportadas por Renato Gracie (divulgação responsável).

### Como atualizar (assinatura das versões)

Quem instala a v1.2.0 do zero já recebe a chave oficial na área protegida do sistema. Quem reinstala mantém a chave cadastrada. Os passos abaixo se aplicam a quem atualiza uma versão anterior que ainda não tem a chave.

A chave que confere a assinatura é **pública**. O arquivo oficial fica em https://cpdf.ai/dgclaw/allowed_signers e a impressão digital da chave que está nele é `SHA256:P/OPSGe6eR7cbh6tn5BGzP6hyGcUGErdh4wuPKxhaTw`. A impressão digital (o código divulgado na aula ou no grupo) só serve para conferir se a chave baixada é a certa. Ela é diferente do hash SHA-256 do arquivo, que o bloco de conferência também verifica. Não é preciso mandar senha, chave privada nem chave de suporte para ninguém, nem colar isso na conversa.

1. **v1.1.0 publicada, sem chave gravada.** Esta primeira atualização é feita uma única vez, no terminal do servidor como root, e não pelo chat do painel, porque a versão instalada ainda não sabe conferir a assinatura sozinha. Faça com a aula ou o suporte: os comandos precisam vir de lá, um canal separado do repositório que você vai atualizar, e não de um arquivo recém-baixado dele. Antes de baixar qualquer coisa, entre como root (`sudo -i`); confira o endereço e a impressão digital acima com os que a aula mostra. O [roteiro da primeira atualização](docs/ASSINATURA.md#primeira-atualização-a-partir-da-v110-publicada) descreve o procedimento, que preserva o clone anterior e os dados locais. Se a sua versão for anterior à 1.1.0 ou algum passo falhar, pare e fale com o suporte.
2. **CLI com suporte à assinatura, ainda sem chave gravada.** Faça com a aula ou o suporte, do mesmo jeito do item 1: desde o download, os comandos vêm de lá, e não de um arquivo recém-baixado do repositório. Primeiro entre como root no terminal do servidor (`sudo -i`). No mesmo terminal, execute o bloco de conferência que a aula ou o suporte fornecer, para o arquivo da chave ficar em `/root`, fora do alcance de outra conta. Depois siga as três chamadas fornecidas por esse mesmo canal, todas com `--exigir-assinatura --chave-assinatura`.
3. **Instalação já protegida.** A atualização confere a assinatura com a chave instalada. Se ela recusar a versão, mantenha a instalação atual e informe o erro a quem mantém o projeto.

**WhatsApp com travas contra banimento, em qualquer conexão.** Conectar o WhatsApp por uma API não oficial
(a ponte do DG Claw, a Z-API, a Evolution) tem risco de banimento do número, e em alguns casos até pela API
oficial. O risco vem de comportamento de robô: muitas mensagens de uma vez e o mesmo texto para várias pessoas.
Usando o WhatsApp para análise, ou mandando como uma pessoa mandaria, o risco fica muito baixo. Agora o padrão do
DG Claw já envia assim: uma mensagem por chamada; quando o agente fala com 2 pessoas ou mais em uma hora, espera
um intervalo aleatório de 8 a 20 segundos entre uma mensagem e a seguinte; faz uma pausa de 30 minutos a cada 30
mensagens; para em 60 mensagens por dia; recusa o mesmo texto para duas pessoas em 24 horas; e, no primeiro erro
de envio ou sinal de bloqueio, trava tudo até você liberar. Conversar com uma pessoa só não tem espera nenhuma.
Os valores vieram de uma pesquisa de recomendações atuais (fontes em `docs/CANAL-WHATSAPP.md`) e você muda todos em
`~/.dgclaw/whatsapp/envio.json`, inclusive para ir mais devagar. A ponte já usa isso, e há um script e uma skill
novos (`whatsapp-enviar`) para quem usa a Z-API. O comando novo `dgclaw-agente canal whatsapp retomar` libera
os envios depois de uma trava, e o `canal status` mostra quando há uma.

**Envio para grupo de WhatsApp pela Z-API.** O script de envio da Z-API agora também escreve em grupos, com
`enviar --grupo <id>`, e o comando `grupos` lista os grupos da conta (ID e nome) para o agente achar o ID pelo
nome. O agente só escreve nos grupos que você liberou: o comando `dgclaw-agente canal whatsapp grupo liberar <id>`
libera um, `grupo remover <id>` tira e `grupo listar` mostra os liberados. Um grupo conta como uma mensagem e passa
pelas mesmas travas do envio para uma pessoa (ritmo, teto por rodada e por dia, texto repetido, trava no primeiro erro).

### Como atualizar (WhatsApp com travas)

O `dgclaw atualizar` padrão basta, e nada que você configurou muda. Se o seu agente já usa o WhatsApp, ele passa a
respeitar as travas assim que a ponte reiniciar (a atualização reinicia). Quem usa a Z-API precisa guardar no cofre
do agente as chaves `ZAPI_INSTANCE`, `ZAPI_TOKEN` e `ZAPI_CLIENT_TOKEN`. Agentes criados antes desta versão não
ganham a skill `whatsapp-enviar` sozinhos, mas as instruções do ambiente já apontam para o script e o documento.
Se algum dia um envio vier travado, confira o número no celular e peça ao agente, no chat do DG Claw, para
rodar `dgclaw-agente canal whatsapp retomar`.

### Como atualizar (envio para grupo pela Z-API)

Nenhum grupo vem liberado: sem a sua liberação o agente recusa o envio para grupo, e é isso que protege você de uma
mensagem para um grupo errado. Quem quiser que o agente escreva em um grupo precisa liberá-lo uma vez. Peça ao agente
a lista dos grupos (ele mostra o ID e o nome de cada um) e, no chat do DG Claw, peça para rodar
`dgclaw-agente canal whatsapp grupo liberar <id>` com o ID do grupo escolhido. Use só o ID: o nome do grupo é escrito por
quem participa dele, e por isso não deve ser colado dentro de um comando.

**Correção: render pesado não derruba o agente, e subagente em segundo plano não prende a fila.** Um agente com 2 GB de
memória rodou um script de numpy sobre miniaturas de vídeo, passou de 1,2 GB, e o kernel matou o python. O systemd, que
por padrão derruba o serviço inteiro quando um filho morre por falta de memória, parou o runner junto, e o painel ficou
sem resposta. Depois, com um subagente do Claude Code rodando em segundo plano, o agente ficou marcado como "trabalhando"
por cerca de 25 minutos e as mensagens do dono ficaram paradas na fila: cada ferramenta que o subagente usava contava
como atividade da conversa principal e cancelava o fim de turno já confirmado. Foram quatro mudanças. A unidade do runner
passa a declarar `OOMPolicy=continue`, então um filho morto por falta de memória não derruba mais o runner nem as
sessões. Existe um comando novo, `dgclaw-pesado -- <comando>`, que roda render, ffmpeg, scripts de numpy e transcrição num
grupo próprio com teto de memória (`--mem`; por padrão 60% da memória do container, até 2500M) e de tempo (`--timeout`, em segundos): se estourar, morre só
ele (137 quando é morto à força, quase sempre o teto de memória, e 124 para tempo), e tudo o que ele deixou para trás, como o Chrome headless de um render, é
recolhido no fim, sem tocar no Chrome da Tela. A imagem do agente traz o comando e liga o linger do usuário do agente, e a unidade do runner passa a
depender do gerente systemd desse usuário, que é o que permite o grupo próprio. As skills `video-animado`, `site-animado` e `slide-animado` passam a rodar os scripts
pesados por dentro do `dgclaw-pesado` quando ele existe, e o agente conhece o comando pelas instruções. Por fim, o
runner passa a reconhecer os eventos que vêm de dentro de um subagente e a ignorá-los para o estado da conversa
principal, de modo que o fim de turno confirmado vale e a fila das mensagens do dono solta. Isso vale para o Claude; no
Codex não há esse caminho, e o motivo está em `docs/PARIDADE-CODEX.md`.

### Como atualizar (render pesado e subagente)

Tudo isso entra quando o container do agente é recriado, e o `dgclaw atualizar` padrão já recria os agentes. A correção
do subagente entra quando o runner é atualizado e só vale nas sessões abertas depois disso. Para aliviar um agente vivo
antes da atualização, sem reiniciar nada, rode os dois comandos abaixo. Num agente vivo, o `loginctl enable-linger agente`
deve subir o gerente do usuário na hora (não consegui conferir isso num container real; se não subir, o `dgclaw-pesado`
avisa que está sem teto de memória e roda mesmo assim); a dependência nova do runner (que sobe esse gerente a cada partida do container)
só chega com a recriação. O primeiro cria um ajuste que mora em `/run` e
some sozinho quando o container reinicia; o segundo liga o linger do usuário do agente:

```
podman exec <container> sh -c 'mkdir -p /run/systemd/system/dgclaw-runner.service.d && printf "[Service]\nOOMPolicy=continue\n" > /run/systemd/system/dgclaw-runner.service.d/oom.conf && systemctl daemon-reload'
podman exec <container> loginctl enable-linger agente
```

Os dois ficam em lugares que o inventário do `dgclaw agente recriar` não conta como alteração local (`/run` e
`/var/lib/systemd`). O comando `dgclaw-pesado` só chega com a recriação do container; até lá as skills de vídeo rodam como
antes, porque o autoembrulho só age quando o comando existe. Não copie o `dgclaw-pesado` para `/usr/local/bin` nem crie
arquivos em `/etc/systemd/system`: o inventário os acusaria como alteração local, e a atualização pararia pedindo `--forcar`.

**Novo: mapa de integrações de cada agente e faixa de aviso quando uma delas quebra.** Cada agente passa a anotar o
resultado de cada uso real de um sistema de fora (WhatsApp, Instagram, transcrição de áudio, OpenRouter e os que ele
mesmo usar) com o comando `dgclaw-integracao registrar`, sempre com uma palavra de uma lista fechada e sem texto livre.
O painel do agente ganhou a aba Integrações, com o mapa de cada sistema e o estado dele (funcionando, atenção, com
defeito, desligado ou sem uso recente). Quando uma integração fica com defeito e foi usada nos últimos 7 dias, o
DG Claw Web mostra ao dono uma faixa vermelha no topo, com "Pedir ao Admin para verificar" (abre a conversa do Admin com
o pedido escrito, e quem envia é você), "Ver detalhes" e "Lembrar em 1 hora". Colaborador não vê a faixa. Na tela
Segurança há o interruptor "Chamar o Admin sozinho", que vem desligado: ligado, o pedido vai ao Admin sem clique, no
máximo um por defeito, um a cada 6 horas por integração e cinco por dia. O pedido tem só frases fixas, pede para
investigar e propor e não deixa o Admin aplicar nada antes do seu ok. O Web lê o arquivo de estado de cada agente com
conferência de dono, tipo e tamanho, e qualquer falha nessa leitura aparece como "não foi possível medir", nunca como
tudo certo.

### Como atualizar (integrações)

Peça ao Admin, no chat: "atualiza o DG Claw". A aba, a faixa e as rotas já vêm na atualização. Nesta versão há uma
instrução nova para os seus agentes anotarem o resultado das integrações e outra para o Admin saber responder ao pedido
que a faixa monta. Elas entram na seção de ambiente que o DG Claw mantém para cada agente, sem apagar o que você
personalizou nas instruções deles. Se algum agente antigo não a mostrar depois da atualização, peça ao Admin para
regravar essa seção com `sudo dgclaw agente identidade <nome>`. O interruptor "Chamar o Admin sozinho" continua
desligado depois de atualizar; ligar é escolha sua, na tela Segurança.

- **Correção na fila de mensagens: aviso de atraso também no WhatsApp.** Quando uma mensagem esperava na fila
  porque o agente ainda respondia outra coisa, só a do chat do painel chegava com o aviso de que ela foi escrita
  antes das últimas respostas e de que um "ok" ou "sim" não autoriza uma ação nova. Agora a mensagem do WhatsApp
  também recebe esse aviso, logo depois da mensagem, com a hora em que ela foi escrita no WhatsApp, e o painel não o mostra na conversa. A
  mensagem do Telegram não passa por essa fila (ela chega ao agente pelo plugin do Telegram), então segue como estava.
  Não muda nada para quem já usa o DG Claw além disso.

- **Correção de segurança: Bun 1.4.5 na imagem dos agentes.** A imagem passa do Bun 1.4.3 para o 1.4.5. A 1.4.4,
  pedida por alunos, ainda era afetada pelo aviso GHSA-p268-p2w7-qr8x (falha no HTTP/3 do servidor do Bun); a 1.4.5
  corrige esse aviso e os anteriores. O `dgclaw atualizar` padrão já reconstrói a imagem e recria os containers com a
  versão nova.

**Correção: falha de pacote do sistema que já tem correção no apt deixa de aparecer como crítica.** Numa VPS Ubuntu recém
instalada, o aviso "Seu ambiente está em risco" e a tela Segurança mostravam como crítica uma falha do kernel Linux que o Ubuntu
já corrige pela atualização automática (por exemplo, a CVE-2024-52560, do `ntfs3`, que só acontece ao montar um disco NTFS
malicioso). Agora, quando o `apt` confirma que a correção de todos os pacotes de uma falha do sistema (kernel, openssl e afins) já pode
ser instalada, a ronda a coloca num estado de segundo plano, "Atualização do sistema". Essas falhas aparecem só na seção recolhida
"Atualizações do sistema" da tela Segurança, agrupadas por componente ("Kernel Linux: 12 correções na fila da atualização do sistema")
e sem cor de alerta, e não entram no aviso de risco nem no selo. O texto diz que a correção entra pelo canal normal de atualização
do Ubuntu (sozinha, se a atualização automática estiver ligada, que é o padrão) e que, se não estiver, dá para pedir ao Admin atualizar
o sistema pelo botão do cartão. O Admin recebe essas falhas em um recado, uma vez, e confere a atualização automática.
A ronda confere a cada rodada, e a falha some sozinha quando o pacote é atualizado. Continuam em destaque as falhas que a CISA diz
estar sendo exploradas (a ronda só rebaixa uma falha com a CISA respondendo na rodada; sem a resposta, mantém o que já era) e as que dependem de uma ação sua. O `dgclaw seguranca estado` e o resumo para o Admin ganharam
o grupo "Atualizações do sistema (correção já no apt)".

### Como atualizar (atualizações do sistema em segundo plano)

O `dgclaw atualizar` padrão basta. A classificação nova vale a partir da próxima ronda, e a ronda roda às 07:00, 13:00 e 19:00. O
aviso antigo sobre o kernel, se estiver na tela, some sozinho nessa ronda. Para não esperar, peça ao Admin para rodar a ronda agora
(`sudo dgclaw seguranca rodar`). O Admin ganhou uma instrução nova sobre esse grupo. Se você personalizou as instruções dele, peça ao
Admin para juntar o item 7 da seção "Ronda de segurança" do modelo novo ao seu arquivo, sem apagar o que você escreveu.

**Correção no instalador: compressão com Caddyfile personalizado.** Quem editou o Caddyfile do site (por exemplo, para
acrescentar um cabeçalho) ficava sem a compressão do painel, porque o instalador não mexia em arquivo personalizado e só
mostrava um aviso. Agora, quando o site é simples (um único bloco, sem `handle`, `route` nem `import`, com um único
`reverse_proxy` e nenhum `encode`), o instalador acrescenta apenas o bloco de compressão logo antes do `reverse_proxy` e
mantém todo o resto como estava, inclusive o modo e o dono do arquivo. A cópia de antes fica em `/etc/dgclaw/caddy-copias`
(pasta só do root), porque o Caddyfile pode ter chaves que outros usuários não devem ler. O arquivo é validado antes de recarregar e, se o Caddy
recusar a validação, volta ao que era (a menos que o arquivo tenha sido editado nesse meio tempo: aí o instalador avisa e não apaga a sua edição). Arquivos com formato mais elaborado, ou que sejam links (simbólicos ou com mais de um nome), continuam
intactos, com o aviso de como acrescentar à mão.

**Correção: o cofre do agente aceita `ZAPI_INSTANCE`.** A Z-API identifica a conexão de WhatsApp por um ID de
instância, e o nome de mercado dessa credencial é `ZAPI_INSTANCE`. O cofre recusava esse nome. Agora ele entra pelo nome
exato, e não por qualquer nome terminado em `_INSTANCE`, porque outras variáveis com esse final mudam o alvo de
ferramentas (a instância padrão do gcloud, por exemplo). Nada muda para quem já usa o cofre.

**Correção no canal de WhatsApp: reações e emojis como resposta.** Quando o agente perguntava "Posso fazer X?" e você respondia com um 👍 como reação à mensagem (o toque longo, não o emoji digitado), o agente nunca ficava sabendo, porque a ponte descartava a reação. Agora a reação chega ao agente num envelope marcado pela ponte (`tipo="reacao"`), com uma linha como `[reagiu com 👍 à sua mensagem: "Posso fazer X?"]`. A ponte guarda só as mensagens que o próprio agente enviou, apenas na memória (nada em disco), separadas por conversa. Se a reação aponta para uma mensagem que a ponte não tem (antiga, anterior a um reinício, sua própria mensagem, de outra conversa, editada ou apagada), o agente recebe "uma mensagem que a ponte não conseguiu identificar" e não conta isso como confirmação. A reação segue as mesmas regras de qualquer mensagem: só números da lista de permitidos, nada de grupos, e reação removida não entrega nada. Um emoji digitado como texto já chegava e continua chegando. As instruções do agente ganharam a regra de leitura: só vale como "sim" a reação marcada pela ponte que cita uma pergunta de sim ou não do agente (👍 ✅ 👌 🙏); ❤️ 😂 e afins não confirmam nada e não recebem resposta; e em ação sensível (pagamento, envio a terceiros, algo destrutivo ou irreversível) uma reação nunca basta, o agente pergunta de novo, e ação irreversível continua só pelo chat do DG Claw. O Claude e o Codex recebem o mesmo texto.

**Correção no canal de WhatsApp: reações e emojis como resposta.** Quando o agente perguntava "Posso fazer X?" e você respondia com um 👍 como reação à mensagem (o toque longo, não o emoji digitado), o agente nunca ficava sabendo, porque a ponte descartava a reação. Agora a reação chega ao agente num envelope marcado pela ponte (`tipo="reacao"`), com uma linha como `[reagiu com 👍 à sua mensagem: "Posso fazer X?"]`. A ponte guarda só as mensagens que o próprio agente enviou, apenas na memória (nada em disco), separadas por conversa. Se a reação aponta para uma mensagem que a ponte não tem (antiga, anterior a um reinício, sua própria mensagem, de outra conversa, editada ou apagada), o agente recebe "uma mensagem que a ponte não conseguiu identificar" e não conta isso como confirmação. A reação segue as mesmas regras de qualquer mensagem: só números da lista de permitidos, nada de grupos, e reação removida não entrega nada. Um emoji digitado como texto já chegava e continua chegando. As instruções do agente ganharam a regra de leitura: só vale como "sim" a reação marcada pela ponte que cita uma pergunta de sim ou não do agente (👍 ✅ 👌 🙏); ❤️ 😂 e afins não confirmam nada e não recebem resposta; e em ação sensível (pagamento, envio a terceiros, algo destrutivo ou irreversível) uma reação nunca basta, o agente pergunta de novo, e ação irreversível continua só pelo chat do DG Claw. O Claude e o Codex recebem o mesmo texto.
- **Novo: checklist de entrega de cliente e smoke test da VPS.** O `docs/ENTREGA-CLIENTE.md` reúne, para a equipe
  que entrega uma VPS pronta, os doze passos a conferir antes de passar o servidor ao cliente (limites do
  container, cofre, YouTube, Chrome headless, ffmpeg, login pelo celular e outros). O
  `/opt/dgclaw/app/scripts/smoke-entrega.sh` roda no servidor, como root, e faz só leituras simples: versão
  instalada, resposta do painel, serviços do host e, para cada agente, se o container existe, está rodando e tem
  limite de memória. O resto do checklist fica à mão. Não muda o comportamento de quem já usa o DG Claw.

**Correção do auto-compact que compactava em loop e gastava a sessão do plano.** Depois de compactar, o contexto não volta só
ao resumo: volta ao resumo mais o que toda sessão carrega de base (instruções, ferramentas, memória), algo em torno de 70 mil a
85 mil tokens nos transcritos reais. Se essa base ficava perto ou acima do teto (`DGCLAW_COMPACT_THRESHOLD`), o auto-compact
achava a cada ciclo de 30 minutos que precisava compactar de novo, e cada compactação custa a leitura do contexto inteiro, sem
baixar nada. Agora ele mede o tamanho da primeira resposta depois da última compactação e só compacta se o contexto de agora
passar dessa base por pelo menos `DGCLAW_COMPACT_MIN_GAIN` tokens (padrão 30000). Quando pula, o log do auto-compact explica o
motivo. Vale só no Claude, o único motor em que o auto-compact funciona hoje (o Codex continua na exceção de
`docs/PARIDADE-CODEX.md`). Quem vê o log dizer que pulou por base alta pode subir `DGCLAW_COMPACT_THRESHOLD` ou reduzir o que o
agente carrega de base (memória e instruções longas).

**Correção do agente que ficava "trabalhando" para sempre depois de um /compact recusado.** Quando o auto-compact enfileirava
vários `/compact` seguidos e o Claude Code respondia "Not enough messages to compact.", ele avisava o início da compactação
e nunca o fim: o agente ficava em "working" por horas com as mensagens presas na fila. Agora (1) o runner olha o transcript
e, se o CLI recusou o `/compact` (a mensagem de recusa e nada de conversa nem de compactação depois dela), volta o agente
para idle e solta a fila. Só a recusa confirmada no transcript solta a fila; sem essa prova nada muda por tempo, e o caso é
coberto pelo aviso de fila parada do watchdog (item 3). (2) O auto-compact, no runner, não
enfileira `/compact` com o agente ocupado ou com mensagens na fila, nem até 10 minutos depois de uma compactação do próprio
agente (`DGCLAW_COMPACT_MIN_INTERVAL_MIN`). Sem conseguir ler o estado do agente, ou com um tamanho de fila que não faz sentido, o auto-compact também adia. E o runner não guarda mais de um `/compact` na fila: se já há um esperando, sendo digitado ou em andamento, o pedido repetido é descartado. Essas guardas
do auto-compact só agem onde o auto-compact funciona: hoje só no Claude, porque o leitor de contexto dele não lê o rollout do Codex. (3) O watchdog
passa a reconhecer fila parada (mensagens esperando há mais de `DGCLAW_FILA_PARADA_MIN`, 15 minutos, com o agente em working
e o card sem mudar de estado, e o transcript do Claude também mudo). Ele não reinicia o agente: avisa o dono
uma vez por ocorrência, dizendo quantas mensagens esperam, há quanto tempo e que dá para reiniciar pelo botão Reiniciar do
painel, e registra no `saude.json` que apenas observou. O aviso de fila parada vale só no Claude, porque no Codex o vigia não lê o rollout, e só enquanto o vigia (watchdog) estiver rodando. Numa instalação nova com
`DGCLAW_AUTO_RECOVERY=off` o vigia nem é instalado, e então não há aviso; numa instalação que já tinha o vigia, com essa
opção desligada ele continua avisando. A compactação automática depende do transcript do Claude. O PreCompact é do
Claude Code; o Codex não passa pela correção do runner.

**Correção da fila de mensagens: um "ok" que esperou na fila não é mais lido como aprovação de outra coisa.** Quando você
escreve enquanto o agente trabalha, a mensagem espera a vez. Se ela esperou mais de 20 segundos, agora chega ao agente
com um aviso do sistema logo abaixo, dizendo a hora em que foi escrita e que uma resposta curta (ok, sim, pode) não
autoriza uma ação nova proposta depois. Na tela, o balão "na fila" passa a mostrar há quanto tempo a mensagem espera e
fica até o agente ler de verdade, mesmo se você recarregar a página ou abrir em outro aparelho (antes ele sumia).
Vale para os agentes no Claude e no Codex, porque a fila é do runner e não depende do motor. Relatado por aluno da mentoria.

**Correção do botão Baixar no app instalado no iPhone.** Com o painel na Tela de Início, baixar um arquivo levava o app
inteiro para o arquivo, sem botão de voltar. Agora o app não sai da tela: o arquivo abre na folha de compartilhamento do
iPhone ("Salvar em Arquivos") ou, se o aparelho não permitir, numa aba do sistema com o botão Concluído. No navegador
comum nada muda. Relatado por aluno da mentoria.

**Codex CLI da imagem dos agentes passa de 0.162.1 para 0.167.1** (compatível com o modelo GPT-6.1-Sol). A versão fica fixada no `Containerfile`.

### Como atualizar (Codex 0.167.1)

A versão nova do Codex só chega aos seus agentes depois que a imagem deles é reconstruída. O `dgclaw atualizar` já faz isso sozinho (a etapa "reconstruindo a imagem dos agentes", que leva de 10 a 20 minutos), então basta pedir ao Admin, no chat: "atualiza o DG Claw". Quem atualizou só o código e não reconstruiu a imagem continua com o Codex antigo: rode `dgclaw imagem construir --agora` e depois `dgclaw agente recriar <nome>` para cada agente, porque a imagem nova só vale quando o container é recriado. Suas chaves, logins, conversas e agentes continuam como estavam.

**Correção nos cards: o agente só diz que o card está trabalhando depois que o pedido virou turno.** Num caso real, o
agente abriu um card, o `dgclaw-card abrir` respondeu "Card aberto" assim que o texto entrou na fila (o runner responde
202 antes de qualquer Enter), o agente avisou o dono, o pedido nunca virou turno e a tela de Sessões mostrou a sessão
como "concluída" com a conversa vazia. Dois minutos depois o agente fechou o card por achar que tinha travado, e o
pedido se perdeu. O que mudou:

- O runner passou a informar `turnosAceitos` no estado de cada sessão (quantos pedidos o CLI já aceitou como turno
  desde que o runner subiu). É só leitura: a lógica de envio e de recibo não mudou.
- `dgclaw-card abrir` espera até 60 s (`--espera-turno SEG`, 0 desliga) o primeiro turno. Sem turno, sai com o código
  novo 12, que quer dizer que o runner não confirmou o primeiro turno dentro do prazo; isso não prova que o card esteja parado. O pedido ainda pode entrar sozinho: o agente
  confere depois de um tempo, avisa o dono se continuar sem turno e não reenvia por conta própria. Com `--monitor`, o
  monitor é ligado logo depois de entregar o pedido, antes dessa espera, então o card do código 12 também fica vigiado
  (se o monitor não ligar, a saída é 8, com o motivo e o comando para ligar à mão). Se o `abrir` não conseguir ler o
  estado do card (recusa 401 ou 403, erro 5xx, falha de rede, resposta inválida ou sem o contador `turnosAceitos`),
  sai com o código 11 (o mesmo da entrega incerta: o card foi criado e o pedido entregue, mas não dá para confirmar o aceite; o
  agente confere com `dgclaw-card estado <id>` e `dgclaw-card ler <id> --n 20` antes de reenviar), e nunca com 12 nem 0.
- O contador de turnos agora é da conversa atual: o runner informa `turnosAceitosSessao` (com o id da conversa a que se
  refere), que volta a zero quando a sessão troca para uma conversa nova. O `dgclaw-card` (`abrir`, `estado`, `fechar`)
  e a aba Sessões usam esse contador. No `estado` e na aba Sessões, um card restaurado depois de reiniciar o runner,
  com resposta do agente na conversa atual, conta como tendo trabalhado.
- `dgclaw-card abrir` tem um código novo, 14, para o card que aceitou o pedido mas cujo turno falhou (o card está em
  erro): a mensagem manda ler o que ele fez com `dgclaw-card ler <id>`. Cada consulta da espera pelo primeiro turno
  respeita o tempo que resta do prazo; se a última consulta estourar sem resposta válida, a saída é 11.
- `dgclaw-card fechar` recusa, com o código novo 13, só o card em que o runner ainda não observou um turno
  (`turnosAceitosSessao` igual a 0) ou cujo estado não deu para ler; `--forcar` fecha mesmo assim. Depois de o runner
  reiniciar, o contador volta a zero, então o `fechar` pode pedir `--forcar` mesmo que a conversa já tenha respostas
  gravadas de antes da reinicialização. O `fechar` não lê mais a conversa do card.
- As instruções do agente e a skill de cards passaram a dizer que a tarefa só vai para a conversa principal quando ficou
  confirmado que o pedido NÃO foi entregue ao card (o runner o recusou com uma resposta 4xx). Com os códigos 8, 11, 12 e 14
  e com a "entrega incerta" o pedido pode ter sido entregue e nunca se repete: o agente confere com
  `dgclaw-card estado <id>` e avisa o dono. Os exemplos capturam a saída e o código do `abrir` antes de pegar o id e,
  com código diferente de 0, vão conferir o estado em vez de seguir adiante.
- Entrega incerta: se o `abrir` cria o card e a resposta do envio do pedido se perde (rede, tempo esgotado) ou volta
  com erro 5xx, a mensagem diz "entrega incerta: o card pode já estar trabalhando" e manda conferir o estado, nunca
  reenviar. A frase "o pedido não foi entregue" só aparece quando o runner recusou o texto com uma resposta 4xx.
- O id do card sai uma vez, na primeira linha da saída, assim que a criação é confirmada, mesmo quando o `abrir`
  termina com 8, 11, 12 ou 14. Os códigos 9, 10 e 11 do envio (envios demais, texto grande demais e entrega incerta) seguem como estão.
- O `abrir` não aceita como sucesso um card com falha de turno conhecida (estado com erro, campo de erro preenchido ou
  motivo de falha, inclusive com a sessão dormindo): sai com código diferente de 0 e a mensagem traz o motivo.
- `--espera-turno` aceita só inteiros de 0 a 3600 (lidos em base decimal, então `08` vale 8) e é conferido antes de
  criar o card. O prazo de cada chamada do `dgclaw-card` (`CARD_MAX_TEMPO`) passou a ser validado como inteiro de 1 a
  3600 e vai ao `curl` como argumento, não mais dentro do arquivo de configuração que leva a chave do runner.
- Na aba Sessões, o card sem primeiro turno manda aguardar e conferir o estado (o pedido pode ainda entrar sozinho), sem
  sugerir reenviar nem fechar, e um card com o terminal ainda abrindo não aparece como trabalhando no primeiro turno.
  Quando há pedido guardado na fila e a sessão está dormindo, sem terminal, a mensagem diz que o pedido está guardado e
  que Retomar o processa, sem reenviar o texto.
- `dgclaw-card estado` diz "sem primeiro turno ainda" e `dgclaw-card ler` diz o motivo da conversa vazia (na fila,
  digitado e sem turno, ou dormindo). Só a aba Sessões consulta o histórico da conversa; o `estado` e o `fechar` olham apenas o contador do runner. Se o runner ainda não observou um turno, ou se a consulta do estado falhar (erro de rede,
  HTTP diferente de 200, resposta sem o contador), `dgclaw-card fechar` recusa com o código 13 e pede `--forcar`.
- Na aba Sessões, um card sem primeiro turno aparece como "esperando o primeiro turno" (grupo Paradas, visível em
  "Ativas"), nunca como concluído. A conversa vazia mostra o motivo no lugar de "Esta sessão ainda não tem mensagens". Se o runner
  reiniciou (o contador voltou a zero) mas a conversa da sessão atual já tem resposta do agente no disco, o card
  aparece como concluído, e não como esperando o primeiro turno.

No Codex vale igual: o contador `turnosAceitos` conta o `task_started` e o nascimento do rollout, e o `dgclaw-card` é o
mesmo comando.

### Como atualizar (primeiro turno do card)

Nesta versão há uma instrução nova para o seu agente entender quando um card realmente começou: só avisar você que o card
está trabalhando depois que o `dgclaw-card abrir` terminar bem, e nunca fechar nem reenviar por conta própria um card que não respondeu, sem contar a
você. O `dgclaw atualizar` padrão já recria os agentes com o comando novo. Se você personalizou as instruções do agente,
peça ao Admin para juntar a instrução nova a elas, sem apagar o que você escreveu. O `turnosAceitos` volta a zero quando o
runner reinicia, então depois de uma reinicialização um card antigo e ocioso pode pedir `--forcar` para fechar, caso a
conversa dele também esteja vazia.

**Correção no download do YouTube: yt-dlp atualizado, conta dedicada declarada pelo dono e teste de verdade na saúde.** O agente
não conseguia baixar vídeo do YouTube por três motivos. O `yt-dlp` da imagem estava velho e sem o `yt-dlp-ejs`, que resolve o
desafio de JavaScript do YouTube; o comando `yt-dlp` não estava no PATH do serviço do runner; e o YouTube responde "Sign in to
confirm you're not a bot" para quem não está logado, e a Tela nunca tinha entrado no YouTube. Agora a imagem traz `yt-dlp`
2026.11.23 e `yt-dlp-ejs` 0.8.0 (os dois com versão e hash fixos, instalados num passo próprio, sem dependências e só como pacote
pronto), um link em `/usr/local/bin/yt-dlp` e o arquivo de sistema `/etc/yt-dlp.conf` (root:root, 0644) com uma linha só,
`--js-runtimes node`, para o node da imagem resolver o desafio. Nenhum cookie fica em configuração global, e o DG Claw não grava
mais nada de `yt-dlp` na casa do agente.

As instruções do agente (`templates/ambiente/agente.md`) dizem que ele tira do link só o ID do vídeo (11 caracteres, link de
youtube.com ou youtu.be) e monta ele mesmo a URL, sem colar o link recebido no comando. A primeira tentativa é sempre sem cookies.
Os cookies da Tela só podem ser usados quando o YouTube pedir a checagem anti-robô E o dono tiver declarado que a conta Google da
Tela daquele agente é dedicada a ele. Essa declaração é um arquivo marcador, `config/youtube-conta-dedicada` na casa do agente (o
agente o enxerga em `/run/dgclaw/config/youtube-conta-dedicada`, somente leitura), que o dono liga e desliga com
`dgclaw agente youtube <nome> conta-dedicada sim|nao` (sem `sim|nao`, o comando mostra o estado). O padrão é desligado: quem
atualiza não passa a usar cookies sem ligar. Vale na hora, sem reiniciar o agente. Sem o marcador, o agente não usa cookies e conta
a quem pediu que o dono precisa ligar a conta dedicada. Com o marcador, ele usa a chamada isolada `yt-dlp --ignore-config
--no-plugin-dirs --js-runtimes node --cookies-from-browser "chrome+basictext:/home/agente/.tela-chrome/Default" --no-playlist
--match-filters "availability=public & age_limit=0 & !is_live"` (só para o YouTube, só para vídeo público, sem restrição de idade
e que não seja transmissão ao vivo, nunca com `--cookies arquivo`) e, se continuar pedindo login, pede ao dono para entrar pela
Tela. As duas chamadas baixam numa pasta nova e vazia por pedido, dão ao arquivo o nome do ID do vídeo e só imprimem o caminho do arquivo final (`--print
after_move:filepath`, sem título nem texto do autor do vídeo), rejeitam transmissão ao vivo, usam `--max-filesize 2G` (recusa o arquivo maior quando o tamanho é
conhecido antes do download) e `timeout 1800` (30 minutos); na chamada com cookies o agente não repete título nem mensagem do
`yt-dlp`, só avisa que o vídeo não é público.

O diagnóstico ganhou o item `agente.<slug>.youtube`: um download real e pequeno (vídeo de 19 s, o formato menor, teto de 5 MB,
pasta temporária que é apagada) feito dentro do container como o usuário agente. A primeira tentativa é sempre sem cookies. Se o
YouTube pedir a checagem anti-robô, o teste só usa os cookies da Tela quando o marcador existe; sem ele, o item fica "não medido"
e diz que o uso de uma conta dedicada não está ligado, com o comando para ligar. A tela de diagnóstico só lê o último resultado,
guardado com horário em `youtube-saude.json`, e nunca dispara o download; quem testa é um vigia que roda a primeira vez 2 minutos
depois de o painel subir e depois a cada 6 horas. Enquanto não há resultado, o item fica "não medido" e diz que o teste roda
sozinho a cada 6 horas. Com o marcador ligado, se o YouTube pedir login e os cookies não resolverem, ou o `yt-dlp` avisar que os
cookies deixaram de valer (mesmo com o vídeo baixado), o item vira "atenção" e diz para abrir a Tela e entrar em youtube.com; se a
pasta do Chrome da Tela ainda não existe (a Tela nunca foi aberta), o item também vira "atenção", e isso não conta como download
ok. Quando a infraestrutura falha (podman ausente, container que não aceitou o comando, erro interno), a tentativa é guardada com
horário como "não medido" e o último resultado concluído fica preservado à parte. Nada do texto de erro do `yt-dlp` vai para a
tela, o log ou o arquivo: só o tipo do problema (login, conta dedicada desligada, Tela não aberta, ausente, tempo ou outro, este
com o código de saída), e a saída lida é limitada a 8 KB antes de qualquer análise. A checagem roda no container e não depende do
motor do agente: vale igual no Claude e no Codex. O resultado guardado leva a identidade da instância do agente: se o agente for
removido e criado de novo com o mesmo nome, o resultado antigo é descartado. Ele vale por 13 horas (duas rodadas e uma margem);
depois disso o item volta a "não medido" e diz o horário do último teste. O código 125 do podman (por exemplo, container parado)
conta como falha de infraestrutura, não como problema do YouTube. As instruções do agente limitam a chamada com cookies à
checagem anti-robô: vídeo privado, de membros, com restrição de idade ou ao vivo não é tentado com os cookies, e o agente avisa que
o vídeo não é público.

### Como atualizar (download do YouTube)

1. **Atualize a imagem dos agentes.** A versão nova do `yt-dlp`, o link do comando e o arquivo `/etc/yt-dlp.conf` vêm na
   imagem, então só entram depois que ela for reconstruída e os agentes recriados. O `dgclaw atualizar` padrão já faz isso.
   Sem a imagem nova o `yt-dlp` do agente continua sem o runtime de JavaScript.
2. **Se quiser que o agente baixe vídeos que o YouTube só libera com login, ligue a conta dedicada, agente por agente.** Por
   padrão o uso dos cookies da Tela fica desligado, e o agente avisa que precisa disso quando o YouTube pede a checagem
   anti-robô. Para ligar: abra a Tela do agente (menu do agente, grupo Conexões, "Navegador") e entre em youtube.com com uma conta
   Google criada só para aquele agente, nunca a sua conta pessoal, porque o agente baixa com a sessão dessa conta. Depois peça ao
   Admin: "liga a conta dedicada do YouTube do agente <nome>" (ou rode `dgclaw agente youtube <nome> conta-dedicada sim`). Para
   desligar, o mesmo pedido com "desliga", ou `dgclaw agente youtube <nome> conta-dedicada nao`. Enquanto estiver ligado, a conta
   dedicada fica no perfil principal da Tela, e nenhuma outra conta Google (nem a sua pessoal) entra em perfil nenhum da Tela
   desse agente, porque o download usa a sessão do perfil principal. Desligar vale para os
   próximos downloads: um que já começou vai até o fim, e o perfil da Tela continua na casa do agente. Se a Tela de um agente que vai ser
   entregue a outra pessoa já tem a sua conta pessoal, peça ajuda ao Admin antes da entrega, porque o perfil do navegador guarda
   senhas e sessões de outros sites.

**Correção no runner: pedido digitado sem confirmação não some e nunca é reenviado sozinho.** Um pedido enviado a
um agente podia sumir quando o Claude Code não abria o turno (por exemplo, com os hooks travados) e o runner era
reiniciado: o texto já tinha saído da fila, a conversa nunca tinha sido gravada e o agente subia vazio. Agora o runner só
dá o pedido por entregue quando o Claude (`UserPromptSubmit`) ou o Codex (`task_started`) confirma que o aceitou. Antes
de digitar, ele grava o pedido no arquivo da fila como digitado; se a gravação falhar (disco cheio, por exemplo), não
digita nada e o pedido continua na frente da fila. Sem a confirmação, o pedido fica pendente, e a fila não solta o
seguinte enquanto houver um pendente. Se o terminal sair, a retomada falhar, a sessão subir como nova, o provedor ou a
conta mudarem, o runner reiniciar ou os Enters acabarem sem o agente abrir o turno, o pedido fica retido no arquivo da
fila, marcado como incerto, e **nunca é digitado de novo sozinho**, para o agente não executar duas vezes o mesmo pedido.
Ele também não trava os pedidos seguintes. O log avisa com o código e o tamanho do pedido (nunca o texto), diz onde o
texto está guardado e o que fazer: conferir na conversa do agente se o pedido foi executado e, se não foi, reenviá-lo
pela conversa. Se você escrever no terminal do agente enquanto um pedido espera a confirmação, o runner para de apertar o
Enter, retém o pedido e suspende a digitação automática até você dar o Enter ou o agente terminar um turno. Os comandos de
barra (`/compact`, `/clear`) também são gravados antes de digitar e, se o runner cair no meio, ficam retidos em vez de
serem executados de novo. O runner também deixou de dar o Claude por "sem hooks" nos primeiros 60 s depois de abrir, de
soltar a fila no boot sem o `SessionStart` ou o prompt na tela (teto de 30 s, com aviso no log) e de tentar `--resume` de
uma conversa que comprovadamente não existe no disco: sem o histórico ele sobe a sessão nova direto, guardando a anterior
em `previousSessionId`, e um erro de leitura do disco mantém o `--resume`. O log de "a sessão viva mudou por dentro"
passou a trazer o evento e o `source` do hook, só quando são valores conhecidos. Funciona igual no Claude e no Codex.

**Correção no runner: o Enter só se repete com o texto na caixa, e a fila de pedidos fica mais segura contra queda.** O
runner repetia o Enter quando o agente não confirmava um pedido, sem olhar o que estava na tela, e podia aprovar uma
permissão ou mandar um rascunho seu. Agora ele só repete o Enter se o mesmo texto continua na caixa de digitação. Com
um diálogo aberto, outro texto ou uma tela que ele não reconhece, ele não aperta nada e guarda o pedido como incerto.
Se a caixa já está vazia, ele só espera a confirmação. A digitação automática, quando suspensa porque a caixa pode ter
texto, só volta quando a caixa aparece vazia com o agente parado: uma confirmação que chega não basta. Cada envio agora
leva o seu próprio pedido e o seu próprio terminal: dois textos para o mesmo terminal (a fila e uma chamada direta) não
se misturam mais, e, se o terminal for trocado no meio do envio, o runner para de escrever e guarda o pedido. O arquivo
da fila passa a ser gravado com `fsync` (no arquivo e na pasta) e na versão 2, que um runner antigo recusa em vez de
executar um pedido incerto. Claude sem nenhum hook por mais de 60 s deixa de dar o pedido por entregue: ele fica guardado
como incerto. O comando de barra continua guardado em disco até a confirmação própria dele. Pedidos digitados sem
confirmação passam a aparecer na contagem da fila do painel. A busca da conversa para retomar não para mais num erro em
uma pasta de projeto. Funciona igual no Claude e no Codex.

**Correção no runner: nada é digitado sem ver a caixa de digitação vazia, e o envio direto diz se o texto entrou.** O
runner passou a ler a tela do agente com um emulador de terminal (`@xterm/headless`, instalado junto com o runner pelo
`npm ci`) e só escreve o primeiro caractere de um pedido, e cada pedaço de um texto longo, quando a caixa de digitação do
Claude ou do Codex aparece vazia e nenhum outro pedido espera confirmação. Um menu ou diálogo na tela, um rascunho seu na
caixa ou uma tela que ele não reconhece fazem o pedido da fila esperar intacto. Se você começar a escrever no terminal do
agente (inclusive colando várias linhas), a digitação automática fica suspensa até a caixa voltar a aparecer vazia. No
Codex, a confirmação do pedido passa a exigir o texto do pedido no registro da conversa, para um card vizinho na mesma
pasta não confirmar o pedido errado. O envio direto (`POST /input`, `dgclaw-card mandar` e os recados do painel) responde
409 quando nada foi escrito (`NAO_ENTROU`, `ENVIO_PENDENTE`, `CAIXA_COM_RASCUNHO`), e aí pode ser reenviado; 507
(`FILA_NAO_GRAVADA`) quando a fila não pôde ser gravada no disco; e 202 com `entregaIncerta` quando o texto foi escrito e o
agente não confirmou. Nesse último caso o `dgclaw-card mandar` e o painel mostram o aviso para conferir a conversa antes
de reenviar, em vez de dizer que o texto foi enviado. Com envios demais esperando para o mesmo agente, o runner responde
429 (`ENVIOS_DEMAIS`) sem escrever nada, e o `dgclaw-card` sai com o código 9 pedindo para esperar os envios anteriores
(o código 4 continua sendo só o limite de cards abertos). Um texto que sozinho passa de 1 MiB recebe 413
(`TEXTO_GRANDE_DEMAIS`), e o `dgclaw-card` sai com o código 10 pedindo para reduzi-lo ou mandá-lo num arquivo. O `dgclaw-card mandar` espera mais quanto maior o texto, e se o tempo acabar ou a conexão cair depois do envio, ou se o runner responder que a entrega é incerta, ele sai com o código 11 (o `abrir` também, mostrando o id do card que ficou aberto e sem ligar o monitor) dizendo que a entrega é incerta e que não deve ser repetida antes de conferir o estado do card (o pedido pode estar guardado na fila) e a conversa; quem desiste no meio de uma colagem longa, ou entre o texto curto e o Enter, não tem o texto enviado (o que já foi escrito fica na caixa, sem Enter). O aviso que o Admin recebe ao fim de uma atualização não é
repetido quando a entrega fica incerta (resposta 202 com `entregaIncerta`, erro 5xx, tempo esgotado ou conexão cortada
depois do envio): o script registra no log para conferir a conversa do Admin e termina com o código 3. Ele só tenta de
novo quando o runner garante que nada foi escrito. Funciona igual no Claude e
no Codex.

### Como atualizar (fila de recados guardada no disco)

O arquivo onde cada agente guarda os recados que esperam a vez mudou de formato. Na primeira subida depois da
atualização, se havia recados esperando, o primeiro deles fica guardado e não é enviado sozinho, porque a versão
anterior não registrava se ele já tinha sido digitado, e mandá-lo de novo poderia repetir uma tarefa já feita. Os
recados seguintes saem normalmente, na ordem. Se você tinha mandado recados a um agente pouco antes de atualizar, abra a
conversa dele e confira se o primeiro foi atendido. Se não foi, mande-o de novo pelo chat. O texto guardado fica no
arquivo `fila-ocioso/<id-da-sessão>.json`, na pasta de estado do runner do agente, marcado como `incerto`, e o Admin
consegue lê-lo para você se você não lembrar o que tinha escrito.

**Correção nos limites do container: memória e CPU saem do tamanho da VPS, e o `reparar` aumenta o container que já existe.** O container de cada agente era criado com `--memory 2g --cpus 1.0` em qualquer máquina. Numa VPS de 8 GB e 2 vCPU, um subagente que processava imagens passou de 1,2 GB, o cgroup do container matou o processo por falta de memória e o runner caiu junto. Além disso, um container criado antes do limite de 4096 processos continuava com 1024, porque o podman não muda o limite de um container que já existe, e ninguém percebeu até aparecer "fork: Resource temporarily unavailable". Duas mudanças. (1) Na criação e na recriação, as CPUs passam a ser o maior valor entre 1.0 e o número de núcleos menos 0.2, e a memória depende do papel do agente. O sistema e os serviços do DG Claw (painel, Admin, rondas) ficam com uma reserva: o maior valor entre 1,5 GB e 15% da RAM. O agente principal (o primeiro que foi criado e ainda existe, o que não pode parar) recebe o resto, o maior valor entre 2 GB e a RAM menos a reserva; numa VPS de 7 GB ele passa de 2 GB para cerca de 5,5 GB, o que evita a falta de memória em render de vídeo. Cada agente adicional recebe o menor valor entre 2 GB e a folga (RAM menos a reserva menos o que os outros containers já têm), nunca menos de 1 GB. A criação mostra a reserva e a folga, e avisa quando a folga é menor que 2 GB, dizendo o limite aplicado, como mudar (`DGCLAW_CONTAINER_MEMORIA`) e que a alternativa é uma VPS com mais memória. O agente principal nunca perde memória por causa de um agente criado depois. O piso de 2 GB é o valor de antes. Quem quiser outro valor define `DGCLAW_CONTAINER_MEMORIA` (como `4g`) e `DGCLAW_CONTAINER_CPUS` (como `1.5`) no `/etc/dgclaw/dgclaw.env`; valor inválido (ou memória abaixo de 512m) faz o comando parar dizendo o que corrigir. O limite de processos continua 4096. (2) O `dgclaw agente reparar` passa a conferir o container ligado e, se a memória, as CPUs ou os processos estiverem abaixo do calculado, roda `podman update` sem recriar, mostrando o antes e o depois. Ele só mexe no que ainda está no padrão antigo do DG Claw (2 GB, 1.0 CPU e 1024 processos), cada recurso por si: qualquer outro valor, para mais ou para menos, é tratado como escolha do dono e fica como está. Um recurso sem limite nenhum (`max`) fica como está: o `reparar` nunca o converte em teto finito. Um teto finito igual a zero também é tratado como escolha do dono. O comando mostra no log o que foi mantido e por quê. Se um limite finito (memória, swap, CPUs ou processos) aparecer como sem limite depois do `podman update`, ou se o reparar não conseguir reler os limites depois dele, o reparar acusa `FALHA: o limite de X do container Y sumiu`, termina com código de erro (depois de concluir o resto do reparo) e pede para rodar o comando de novo, em vez de contar como aumento. A leitura de `DGCLAW_CONTAINER_MEMORIA` e `DGCLAW_CONTAINER_CPUS` é a mesma ao criar, recriar e reparar (a variável de ambiente vale primeiro, depois a linha do `dgclaw.env`) e aceita comentário no fim da linha, como `DGCLAW_CONTAINER_MEMORIA=4g # teto do agente`, espaço no começo da linha e o prefixo `export`. A garantia de ler o `dgclaw.env` sem executá-lo vale só para o leitor desses dois limites: criar e recriar um agente ainda carregam o arquivo pelo shell, como antes, então ele precisa ser um arquivo de confiança, só seu. Um limite posto à mão num container (com `podman update`) não é guardado pelo `recriar`; o limite que vale para todos os agentes vem do `dgclaw.env` (`DGCLAW_CONTAINER_MEMORIA` e `DGCLAW_CONTAINER_CPUS`). Se o podman da máquina não tiver o `update` ou não aceitar algum flag, o reparar avisa em português qual limite não mudou e segue. A mudança é só do lado do host (CLI e diagnóstico), igual para o Claude e para o Codex.

### Como atualizar (limites do container)

Os agentes que você criou antes desta versão continuam com os limites antigos (2 GB de memória, 1 CPU e, se foram criados antes da versão anterior, 1024 processos), porque o container existente não muda sozinho. Depois do `dgclaw atualizar`, rode `dgclaw agente reparar <nome-do-agente>` em cada um: ele aumenta os limites sem recriar o container e sem apagar nada, e mostra o antes e o depois. O ajuste vale para o container ligado; o podman não o guarda quando o servidor ou o container reinicia, e o limite definitivo entra na próxima vez que o agente for recriado. No agente principal, que é o que mais ganha memória, rode também `dgclaw agente recriar <nome-do-agente> --forcar` para o novo limite sobreviver a um reinício (o `--forcar` pula a conferência de arquivos que só existem dentro do container, então copie para a casa do agente o que precisar guardar). O `recriar` não guarda um limite posto à mão num container (com `podman update`): ele volta ao valor calculado. Para um limite que valha sempre, escreva `DGCLAW_CONTAINER_MEMORIA` e `DGCLAW_CONTAINER_CPUS` no `/etc/dgclaw/dgclaw.env`, que é o lugar do limite escolhido pelo dono e vale para todos os agentes. Quem tem mais de um agente na mesma VPS vê, ao criar o seguinte, quanta memória sobra e um aviso quando não sobra o bastante. Se o seu podman for antigo e não aceitar o ajuste, o comando avisa qual limite não mudou, e o valor novo entra nessa recriação. Se você tinha escolhido algum limite à mão (maior ou menor que o padrão antigo), ele é mantido e o comando diz isso no log. Para fixar outro valor, escreva `DGCLAW_CONTAINER_MEMORIA` e `DGCLAW_CONTAINER_CPUS` no `/etc/dgclaw/dgclaw.env`.

## [1.1.0] - 2026-11-18

- **Correção no aviso de versão nova: o número agora sobe a cada release e, quando é igual, o aviso mostra o commit.** O
  `dgclaw atualizar` acompanha a ponta da `main`, e o arquivo `VERSION` ficava parado em 1.0.0, então o aviso dizia
  "1.0.0 -> 1.0.0" mesmo com mudanças novas. Duas mudanças. Cada release passa a subir o número da versão (o
  processo está em `docs/RELEASE.md`). E o aviso, no terminal, no recado ao Admin e na faixa do painel, mostra só os
  números quando eles são diferentes ("1.0.0 -> 1.1.0") e, quando são iguais, o commit curto dos dois lados ("1.0.0
  (abc1234) -> 1.0.0 (def5678)"). Sem número de versão, mostra só o commit, como antes.

**Correção: card que nascia parado e agente que caía sozinho.** O serviço do runner, dentro do container, não tinha teto
de tarefas próprio, e o systemd aplicava 15% do limite de processos que o container tinha no boot (153 com o limite
antigo de 1024; subir o limite do container depois não mudava esse número). Ali dentro rodam o Claude principal, um
Claude por card, os hooks, os MCPs e os renders headless, e as threads contam. Num agente em produção o teto foi batido
várias vezes: o Claude principal abortou no meio de um trabalho (o painel ficou em "retomável", com mensagem presa na
fila), o bash respondia "fork: retry" e o hook do runner travava no arranque, antes de armar o próprio timer. Como o
settings dos hooks não tinha `timeout`, o Claude esperava esse hook travado pelo padrão dele, e o pedido do card ficava
escrito na caixa sem virar turno. Foram duas mudanças. O `dgclaw-runner.service` passa a declarar `TasksMax=2400`, e
todo hook do runner no settings ganha `timeout` de 10 s. O handler saudável termina em até 2,5 s, e a folga cobre a
partida do node numa máquina carregada; se mesmo assim o teto encerrar um hook, o Claude registra o erro e segue o turno.

**Correção: comandos do venv da imagem sumiam do agente.** A imagem põe `/opt/venv/bin` no PATH pelo `ENV` e pelo
profile de login, mas o runner roda como serviço do systemd, que não herda nenhum dos dois. O agente não achava o
`yt-dlp` (e o que mais vive no venv), e o setup-check das skills dizia "ausente" com ele instalado. O
`dgclaw-runner.service` agora declara o PATH, com o venv e `~/.local/bin` no fim, para não trocar o `python3` do sistema.

### Como atualizar (teto de tarefas do runner)

A unidade nova entra quando o container do agente é recriado, e o `dgclaw atualizar` padrão já recria. Para aliviar um
agente vivo até a atualização, sem reiniciar nada: `podman exec <container> systemctl set-property --runtime
dgclaw-runner.service TasksMax=2400` (vale na hora e some quando o container reinicia). Evite a forma persistente e links
em `/usr/local/bin`: o inventário do `dgclaw agente recriar` os conta como alterações locais e a atualização para pedindo
`--forcar`. Até lá, use os comandos do venv pelo caminho completo (`/opt/venv/bin/yt-dlp`). Um container antigo, criado
com `--pids-limit 1024`, continua preso a esse limite até ser recriado. O `timeout` dos hooks entra nas sessões abertas
por um runner já atualizado.

**Botão Parar na conversa.** Quando o agente está trabalhando, a faixa "está trabalhando" ganha o botão **Parar**, que faz o
mesmo que apertar Esc no terminal: manda um Esc, e se ele estava no meio de um turno, o turno costuma parar em instantes (um comando que estava rodando pode continuar executando; confira antes de mexer nos mesmos arquivos), sem reiniciar o agente e sem perder a conversa, e a
próxima mensagem entra normalmente. Um comando que o agente deixou rodando em segundo plano pode continuar. Entre um toque e outro
há uma espera de 3 segundos, porque dois Esc colados abrem o menu de voltar do terminal e travam a sessão. Funciona no
Claude e no Codex. O botão é só do dono. Também há a rota
`POST /api/v1/agents/<slug>/parar` e o guia `web/docs/PARAR.md`.

### Como atualizar (botão Parar)

O botão precisa do serviço novo dentro do container de cada agente. O `dgclaw atualizar` padrão já reconstrói a imagem e
recria os agentes, então não há mais nada a fazer: peça ao Admin, no chat, "atualiza o DG Claw". Enquanto um agente ainda
estiver com o serviço antigo, o botão avisa "Atualize o agente pelo Admin" em vez de falhar em silêncio. A explicação do
botão para os agentes e para o Admin entra sozinha nas instruções que o DG Claw monta a cada atualização.

**Correção: render de vídeo não esgota os processos do agente.** Um agente chegou a ficar mais de 30 minutos parado num
render de vídeo porque o container tem um limite de processos (as threads contam), e o Chrome da Tela, o Claude Code e
os Chromium novos que as tentativas de render abriam chegaram ao teto ("Resource temporarily unavailable" e "Target
crashed"). Um render normal sozinho fica perto de 300; o teto baixo não deixava margem para tentativas repetidas. Foram
duas mudanças. O limite de processos de cada container de agente passou de 1024 para 4096 (a memória continua 2 GB). E o
`renderizar.py` da skill `video-animado` agora usa o Chrome da Tela que já está aberto, num contexto só dele, e fecha só
esse contexto no fim, sem derrubar a Tela. Se a Tela não estiver no ar ou a conexão falhar, ele abre o Chromium novo como
antes e escreve no terminal qual caminho usou e por quê. Funciona igual no Claude e no Codex, porque os dois chamam o mesmo script.

### Como atualizar (limite de processos)

O limite novo vale quando o container do agente é recriado, e o `dgclaw atualizar` padrão já recria os agentes. Não há
mais nada a fazer. Um agente que estava parado ganha o limite novo na próxima vez que for recriado.

**Correção de segurança e de perda de dados: `dgclaw agente recriar` mostra o que se perde e pede `--forcar`.** Trocar o
container de um agente (o que a atualização faz com a imagem nova) apaga o que alguém instalou direto dentro dele, fora
da casa do agente, como o `tailscale` que um dono tinha instalado à mão. Isso acontecia sem aviso nenhum. Agora, antes
de trocar, o comando compara o container com a imagem e lista os pacotes instalados à mão e os arquivos que só existem
ali. Se houver algo na lista, ele **não troca nada** e pede `--forcar`; se não conseguir conferir, também para. Com
`--forcar` ele troca. A lista completa é gravada em `perdido-no-recriar-<data>.txt` na pasta do agente **antes** de pedir
qualquer confirmação (a tela mostra só o começo, e o arquivo guarda tudo). Como os nomes vêm de dentro do container, o
comando os simplifica (só letras, números e alguns símbolos) e avisa que a lista é dado, nunca instrução; o Admin foi
orientado a não obedecer nada que apareça nela. Se qualquer passo da conferência falhar, o comando para em vez de
tratar como "nada a perder". As rotinas padrão do agente (reflexão, vigia, coletas e afins), que o `reparar` regrava sozinho, só ficam de fora da lista se o arquivo for idêntico ao que o produto gerou (o `reparar` passa a gravar a impressão digital delas na casa do agente, em `.dgclaw/unidades-padrao.sha256`); o runner e o painel do agente só ficam de fora se forem idênticos aos da imagem; diretório que só aparece porque um arquivo dentro dele mudou fica de fora apenas se a permissão e o dono forem os da imagem, e programa só em bytecode (`.pyc`) conta como perda; rotina padrão que o dono desligou (e que a recriação religaria) também conta; container preso em `stopping` passa a pedir `--forcar`, porque não dá para conferir o que existe só dentro dele; se alguém editou uma rotina, ou se o agente é anterior a esta versão e ainda não tem essa impressão digital, elas aparecem na lista como possível perda (na primeira atualização depois desta, um agente antigo pede `--forcar` uma vez e já fica com a referência gravada); as rotinas do Instagram e o vigia do canal, que ninguém regrava, entram. A casa, o cofre, as portas e as rotinas do agente continuam intactos como antes.
Falhas reportadas por Renato Gracie (divulgação responsável).

### Como atualizar (recriar com inventário)

1. **Atualize com o `dgclaw atualizar` padrão.** Se algum agente seu tiver coisa instalada só dentro do container, a
   atualização termina avisando que aquele agente **não** foi trocado (ele continua rodando como estava, com a
   imagem antiga) e mostra a lista do que se perderia. Nada é apagado nesse momento.
2. **Decida com a lista na mão.** Se o que aparece pode ser perdido ou reinstalado depois, rode
   `sudo dgclaw agente recriar <agente> --forcar`. Se precisa guardar algo, copie para a casa do agente (a pasta
   `home` dele) antes. O Admin foi instruído a não usar `--forcar` sem mostrar a lista a você.
3. **Agente sem nada instalado à mão** (a maioria) atualiza como sempre, sem perguntar nada.

**Correção de segurança: o cron de comentários do Instagram não roda mais com permissão total.** A rotina que responde
os comentários lia o texto de desconhecidos dentro do pedido ao agente e rodava sem nenhuma lista de ferramentas, com a
permissão toda liberada. Um comentário escrito como ordem podia virar ação no servidor. Agora a sessão roda só com as
ferramentas de que precisa (ler, o scrape, o cadastro de seguidores, o aviso ao dono e a memória dela), sem internet e
sem rodar comandos livres. A resposta ao comentário sai por um script novo (`scripts/responder-comentario.sh`) que só
aceita o número do comentário e o texto, confere que o comentário veio do scrape da rodada, não responde duas vezes e
lê a conta e a chave da configuração, nunca de quem pede. Se o Claude Code instalado for antigo e não conhecer as
travas, o cron não roda e avisa você em vez de rodar solto. As rotinas de post e de consolidação foram examinadas e não
recebem texto de terceiros no pedido, então ficaram como estavam.
Mais travas na mesma rotina: a sessão agora roda **sem terminal** (só ler e editar arquivos), porque até um comando de
leitura como `grep -r` furava o bloqueio da pasta de credenciais; ela não lê a configuração da conta, o token nem os
cookies, e escreve **só** o arquivo de respostas da rodada (`data/rodada/respostas.json`).
Em vez de responder ela mesma, a sessão grava `data/rodada/respostas.json` e o próprio cron envia cada resposta pelo
`responder-comentario.sh`. O scrape é feito pelo cron antes da sessão (e, numa rodada manual, pelo `scripts/preparar-scrape.sh`, que faz o scrape, confere e carimba sob a mesma trava), para um arquivo da rodada, e só vira o oficial
depois de conferido (data recente e posts processados); se falhar, nada é respondido e você é avisado. A sessão
não usa a memória automática do Claude, não herda nenhuma configuração de permissão (um `allow` antigo, de usuário ou de projeto, não amplia o que ela faz), roda
dentro da pasta da rodada e só lê o que foi liberado: SOUL, PERSONALITY, a skill, o scrape da rodada, os cadastros de seguidores e as linhas de instrução do dono marcadas para comentários (sem acesso à memória privada). **A sessão deixou de escrever na memória, nos cadastros de seguidores e na memória de trabalho** (e de marcar
instruções como "aplicadas"); o perfil dos seguidores segue sendo atualizado pelo scrape: a seção "Instruções do dono" que a rotina de posts obedece só muda por você, e a atualização
das seções "Hoje" e "Pessoas Próximas" fica para a sua sessão principal, não para esta rotina. Duas rodadas nunca rodam juntas. O registro de comentários respondidos
tem trava e reserva do número antes do envio, e a reserva só é desfeita quando o Instagram recusa de verdade: se a
conexão cair no meio e não der para saber se a resposta saiu, o número fica reservado, você é avisado e confere na
conta (nunca há resposta em dobro). O cadastro de seguidores só aceita número de conta e nome de usuário em formato
válido e nunca grava fora da própria pasta.
Falhas reportadas por Renato Gracie (divulgação responsável).

### Como atualizar (comentários do Instagram)

1. **Atualize com o `dgclaw atualizar` padrão.** O cron novo passa a valer na próxima rodada.
2. **Confira a versão do Claude Code.** Se, depois de atualizar, você receber o aviso "Cron de comentários NÃO rodou", peça
   ao Admin para rodar `claude update` no agente. O aviso diz exatamente qual trava a versão antiga não tem.
3. **Se você personalizou as instruções do Instagram** (`skills/instagram/comments.md` do seu agente), troque o passo de
   responder para usar `bash $DGCLAW_PLUGIN_ROOT/scripts/responder-comentario.sh "<id do comentário>" "<texto>"`. É o único
   jeito que o cron agora permite, e ele já anota o comentário como respondido. Para pular um comentário, use
   `responder-comentario.sh --pular "<id>"`, e retire do texto o passo de rodar o scrape, que agora é do cron.
4. **Instruções do dono na memória de trabalho** continuam do jeito que você escreve, e a sessão de comentários não
   escreve mais ali nem marca instrução como aplicada: uma instrução com a etiqueta `[comentarios]` vale em toda rodada
   até você apagá-la.
5. **Se você personalizou o prompt do cron de comentários**, saiba que a sessão não tem mais terminal: ela grava as
   decisões em `data/rodada/respostas.json` e o cron faz o scrape, o envio e o aviso.

**Correção: o instalador não para por repositório de terceiro.** Se o `apt-get update` falhava por causa de um repositório do
servidor que não é do DG Claw (um de terceiro, fora do ar ou com chave vencida), a instalação inteira abortava. Agora vira um
aviso e a instalação segue; se algum pacote realmente faltar, o passo de instalar dele avisa com a mensagem do próprio apt, e o
instalador confere que o Node ficou na versão 22 ou mais antes de seguir (se o repositório dele falhou e o Node ficou velho,
ele para e explica o que fazer).
Falhas reportadas por Renato Gracie (divulgação responsável).

### Como atualizar (instalador)

Nada além do `dgclaw atualizar` padrão.

**As restrições de cada agente sobrevivem à atualização.** Se você tirou de um agente o terminal (Bash) ou o envio de
arquivos, ou deixou ele gravar só em certas pastas, essa trava ficava dentro da caixa dele, e a atualização recria a
caixa: a trava sumia sem aviso. Agora existe um lugar oficial, fora da caixa e fora do alcance do agente, e um comando para
usá-lo: `sudo dgclaw agente restricoes <agente> --sem-bash sim --sem-enviar-arquivo sim --escrita-so-em pasta1,pasta2`
(sem opções, ele só mostra o estado; `--escrita-livre` solta de novo a gravação). Criar de novo, reparar, recriar e
atualizar reaplicam as travas sozinhos, e um arquivo de restrições estragado faz o comando parar com a explicação, em vez
de soltar a trava. A trava de pastas só barra as ferramentas de arquivo: com o Bash ligado, o terminal ainda grava em
qualquer lugar, então combine as duas (o comando avisa). Travar o envio de arquivos só é aceito junto com a trava do
terminal (`--sem-bash sim`), porque com o terminal liberado o agente manda o arquivo por fora das ferramentas. Nos agentes que rodam no Codex essas travas ainda não valem, e o
comando também avisa. Guia: `docs/RESTRICOES-DO-AGENTE.md`.

Qualquer restrição (inclusive só o terminal ou só o envio de arquivos) fecha também os arquivos de configuração do agente
para as ferramentas de arquivo: pastas e arquivos ocultos em qualquer profundidade, `SKILL.md`, `CLAUDE.md` e `AGENTS.md`. Sem isso, um
agente sem Bash editaria o próprio `config.sh` e executaria o que quisesse. No modo sem pastas, o agente também só grava na casa dele e em `/tmp`; o resto do sistema fica fechado. As rotinas que rodam sozinhas dentro da caixa (reflexão, batimento, crons) passam a usar `python3 -I` e a ler o texto da memória do agente como dado, não como parte do programa: um agente sem terminal não consegue mais executar código gravando um `datetime.py` na casa ou aspas no `working-memory.md`. O gancho de escrita bloqueia quando falha
(não inicia, falta memória, passa do tempo) em vez de liberar.

A trava fica na configuração administrada do Claude Code, que o agente não consegue desligar pelas próprias configurações.
Com a trava de pastas ligada, o agente só grava a memória dele; as pastas de configuração (`.dgclaw`, `.claude`, `.codex`,
`.plataforma`) e `/tmp` ficam fechadas, porque são lidas e executadas pelas rotinas do agente.

As rotinas automáticas do agente (reflexão da noite, posts, respostas a comentários e consolidação) agora respeitam as restrições do
mesmo jeito que a conversa: com restrição ligada, só rodam se a conta de IA conectada for compatível, e recebem as mesmas ferramentas
travadas. Se recusarem, o log da rotina diz o motivo e o que fazer. Nada muda para quem não usa restrições.
A reflexão da noite confere a conta antes de qualquer chamada ao Claude, inclusive a busca de lembranças antigas, que agora roda com
ferramentas e conexões externas desligadas. Quando uma recusa por conta incompatível acontece com um processo antigo do agente ainda
vivo, o runner o encerra e só então registra a recusa; se não conseguir, avisa que não confirmou a parada.

### Como atualizar (restrições do agente)

A imagem dos agentes precisa ser a nova (ela liga o arquivo de política administrada do Claude Code). O `dgclaw atualizar` já
reconstrói a imagem e recria cada agente, então basta atualizar; um agente que você deixou parado ganha a trava quando for recriado
(`sudo dgclaw agente recriar <agente> --forcar`).

Se você já tinha travado algum agente por conta própria, mexendo dentro da caixa dele (por exemplo, editando o
`settings.json` ou as permissões por lá), essa trava não é lida pelo novo mecanismo e continua sujeita a sumir na próxima
atualização. Refaça uma vez, pelo comando novo, cada trava que você quer manter: peça ao Admin ("tira o Bash da Ana",
"a Ana só grava na pasta relatórios") ou rode `sudo dgclaw agente restricoes <agente> ...`. Depois de refeitas, não
precisam ser repetidas. Confira com `sudo dgclaw agente restricoes <agente>`.

Contas Team e Enterprise do claude.ai não são compatíveis com as restrições nesta versão: uma organização pode passar a
mandar uma política própria a qualquer momento, e ela substitui a configuração do DG Claw. Se o agente usa uma conta
dessas, o comando `restricoes` recusa e para o agente; conecte uma conta pessoal (Pro ou Max) ou uma chave de API no painel
do agente e rode o comando de novo. Um token OAuth ou login por assinatura sem plano Pro ou Max legível também é recusado, porque pode ser de uma organização. A consulta (`sudo dgclaw agente restricoes <agente>`) também passa a comparar o que está
aplicado com o que você pediu, e mostra `NAO VALE` quando uma restrição foi gravada e não chegou a ser aplicada.

Um agente que tem restrições agora só liga (`dgclaw agente iniciar`) ou reinicia o runner (`dgclaw agente reiniciar`) depois de
os arquivos de política serem refeitos a partir das suas restrições e de a imagem dele ser conferida, porque o agente sobe
sozinho e uma conferência feita depois deixaria um intervalo sem a trava. Se ele estiver numa imagem antiga, não liga e a
mensagem pede para recriar. Quem deixou um agente parado com restrições e uma imagem antiga precisa rodar uma vez
`sudo dgclaw imagem construir --agora` (se a imagem do servidor também for antiga) e `sudo dgclaw agente recriar <agente>`.
Com o terminal travado, o `Monitor` também fica negado, porque ele executa comandos por conta própria.

Se a conta de IA conectada a um agente pertence a uma organização do claude.ai (planos Team ou Enterprise) com política
administrada remota, essa política substitui a configuração do DG Claw e as restrições deixam de valer. Para um agente
com restrições, o `iniciar`, o `reiniciar` e a consulta passam a detectar isso, param o agente e explicam. A saída é conectar
nele uma conta pessoal (Pro ou Max) ou uma chave de API. Como o agente fica parado, a ordem é: desligar as restrições
(`sudo dgclaw agente restricoes <agente> --sem-bash nao --sem-enviar-arquivo nao --escrita-livre`), ligar o agente
(`sudo dgclaw agente iniciar <agente>`), trocar a conta no painel do agente e ligar as restrições de novo com o mesmo comando `restricoes`. Conta de organização com política administrada remota não é compatível com as
restrições nesta versão, nem quando a política pede para combinar com a local, porque a própria organização pode desligar os
ganchos nela. Quando o DG Claw para o agente por esse motivo, ele só considera o container parado quando o podman confirma isso; sem
confirmação, a mensagem diz que o agente pode estar ligado sem a trava e como pará-lo na mão.

A conta de IA também é conferida depois que o agente já está ligado. Antes, quem conectava uma conta Team ou Enterprise pelo
painel depois de aplicar as restrições escapava da conferência, e a política remota da organização podia desligar as travas. Agora,
com qualquer restrição ativa, o runner confere a conta logo depois de cada login pelo painel e antes de abrir ou retomar cada
sessão do Claude. Se a conta for de uma organização, tiver política remota ou não der para saber qual é, a sessão não abre: o
painel mostra o motivo e o que fazer (conectar uma conta pessoal Pro ou Max, ou uma chave de API, ou desligar as restrições), e o
log do runner registra. Se o arquivo de restrições existir e estiver ilegível, o runner trata o agente como restrito e também não
abre a sessão. Sem restrições ativas nada muda. Depois de conectar a conta certa, a sessão abre sozinha.

O Bun, que roda os ganchos do plugin, lê o arquivo `bunfig.toml` da pasta onde é iniciado, e um `preload` nele executa código. Um
agente sem terminal, mas com escrita livre na casa, podia gravar esse arquivo e recuperar a execução de comandos. Agora os ganchos
entram na pasta do plugin antes de chamar o Bun, e o gancho de escrita também recusa `bunfig.toml` em qualquer pasta.

**Prévias de vídeo e foto passam a funcionar em qualquer servidor.** O painel monta a miniatura dos vídeos e das
fotos com o programa ffmpeg, que o instalador não colocava no servidor. Em um servidor de um cliente, o vídeo que o
agente enviou apareceu só como botão de arquivo, sem prévia, e o registro do painel repetia "Miniatura: ENOENT"
a cada abertura da conversa. Agora o instalador instala o ffmpeg sozinho, e o `dgclaw atualizar` faz o mesmo nos
servidores que já existem. Se o ffmpeg já estiver lá, nada é reinstalado e nenhum serviço reinicia. Se a instalação
dele falhar, a atualização continua e avisa o que rodar (`apt-get install -y ffmpeg`), porque ele só serve para a
prévia. O `dgclaw status` ganhou uma linha dizendo se o ffmpeg está instalado.

### Como atualizar (ffmpeg para as prévias)

Peça ao Admin, no chat: "atualiza o DG Claw". A atualização instala o ffmpeg sozinha; agentes, conversas e
configurações ficam como estão. Se preferir instalar na hora, rode no servidor: `sudo apt-get install -y ffmpeg`.
As prévias dos arquivos que já estavam na conversa aparecem na próxima vez que você abrir a conversa.

**Ícone e texto sempre legíveis sobre fundo forte (regra geral de contraste).** Quando um botão ou selo muda para uma cor
forte, como o botão de gravar áudio que fica vermelho durante a gravação, o ícone e o texto agora trocam sozinhos para
branco ou escuro, o que contrastar mais com o fundo (mínimo de 4,5:1 para texto e 3:1 para ícone). A conta vale para o
visual todo, nos temas claro e escuro, e também para as cores da marca configurável (`marca.json`): se você trocar o
fundo de um botão e não escolher a cor do texto, o painel escolhe a certa. Se você escolher uma cor de texto que não
passa do mínimo, o painel a corrige. Com isso o botão de perigo no tema escuro deixou de ter texto branco sobre vermelho
claro, e o verde de sucesso ficou um pouco mais escuro para o texto passar do mínimo sobre o fundo verde claro. Nada
muda para quem não personalizou as cores, e o `dgclaw atualizar` padrão basta.

**Suporte remoto: chave de diagnóstico só-leitura.** Quando algo para de funcionar, quem dá suporte
ao seu DG Claw precisa saber o que está parado e por quê, e você não quer entregar a senha da sua
máquina para isso. Agora você cria uma chave de suporte que faz uma coisa só: ler o diagnóstico de
saúde (`GET /api/v1/diagnostico`), que lista quais serviços, agentes e rotinas estão funcionando e o
motivo de cada falha. A chave não lê conversas, memória nem arquivos, e não consegue mudar nada: em
qualquer outra rota do sistema ela recebe uma recusa. A máquina é sua, então você revoga a chave
quando quiser e o acesso acaba na hora. A nova tela **Suporte remoto**, no menu, mostra as chaves
(quando foram usadas pela última vez e de qual endereço), cria e revoga, e mostra o diagnóstico
exatamente como o suporte o vê. O sistema guarda só uma marca de cada chave, então o token aparece
uma única vez, na criação. Quem erra a chave 20 vezes em 10 minutos fica bloqueado por um tempo.

### Como atualizar (diagnóstico remoto)

Nada precisa ser feito para o resto do DG Claw continuar como está. Com a instalação padrão, também
não há mudança de rede: o Caddy já repassa o cabeçalho da chave ao painel. Para usar o suporte remoto:

1. **Crie a chave.** Pela tela: abra **Suporte remoto** no menu, deixe o nome "Suporte DG" (ou escolha
   outro) e toque em **Criar chave**. Pelo terminal da máquina:
   `sudo dgclaw chave-api criar --escopo diagnostico --nome "Suporte DG"`. Em qualquer caminho o token
   aparece uma única vez: copie na hora e passe só para quem vai dar o suporte. Se perder, revogue e
   crie outra.
2. **Para revogar**, toque em **Revogar** ao lado da chave na tela, ou rode `sudo dgclaw chave-api listar`
   para ver o código e `sudo dgclaw chave-api revogar <código>`. A chave para de valer na hora.
3. **Se você colocou o Cloudflare Access (ou outro porteiro) na frente do painel**, libere o caminho
   `/api/v1/diagnostico` para a chave passar. Sem isso o porteiro barra o pedido antes de ele chegar ao
   DG Claw e o suporte recebe uma tela de login no lugar do diagnóstico. Quem usa a instalação padrão
   não precisa fazer nada aqui.

**Face ID no painel: uma trava opcional, ligada aparelho por aparelho.** Nova tela **Face ID** (no menu ☰, em `/face-id`).
Quem liga o recurso num aparelho passa a ter o painel travado sozinho depois de alguns minutos sem uso (15 por padrão, de 1
a 120 à sua escolha) e destrava com o rosto, a digital ou o código do aparelho (Face ID, Touch ID ou biometria, conforme o
aparelho). Vale para o dono e para cada colaborador, cada um com as próprias passkeys, e quem não ligar não percebe nada.
O Face ID nunca faz login: ele só destrava uma sessão que já entrou com a senha, e o botão "Entrar com a senha" da tela
travada continua sendo a saída para aparelho sem biometria. Com a tela travada, as conversas, as APIs, os painéis dos
agentes (`/p/`) e os WebSockets ficam fechados no servidor, e os agentes que trabalham pela caixa não são afetados. A tela
Face ID mostra o motivo quando o recurso não pode ser ligado (endereço sem HTTPS, navegador sem passkeys, aparelho sem
biometria pronta) e explica que a passkey fica presa ao endereço do painel. O guia está em `web/docs/CADEADO.md`.

### Como atualizar (Face ID)

1. **Peça ao Admin, no chat: "atualiza o DG Claw".** O painel reinicia por alguns segundos para carregar a trava. Nada é
   ligado sozinho: depois de atualizar, ninguém tem Face ID até ligar na tela nova.
2. **Cada pessoa liga no próprio aparelho.** Abra **Face ID** no menu ☰ e toque em "Ligar neste aparelho". O recurso é por
   aparelho: ligar no celular não trava o computador, e quem usa o painel em mais de um aparelho liga em cada um.
3. **O Face ID precisa de HTTPS.** Se o seu painel ainda abre por um endereço de IP, a tela avisa e a trava não liga. Peça
   ao Admin para colocar um endereço com HTTPS (veja a skill de trocar o domínio). A senha continua valendo em qualquer caso.
4. **Se você trocar o endereço do painel, ligue o Face ID de novo.** A passkey fica presa ao endereço em que foi criada.

**Visual novo: ícones próprios, azul de destaque e carregamento com a constelação do logo.** Todas as telas do Web e o painel de
cada agente trocaram os emojis e símbolos de interface (✓, ✕, ☰, 📎, 🎯 e outros) por ícones de um conjunto próprio, de traço
fino. O destaque deixou de ser verde e roxo e passou a ser azul, os botões e o foco usam as mesmas cores em toda parte, e os
carregamentos mostram a constelação do logo batendo, inclusive para quem liga "Reduzir movimento" no aparelho. A conversa
mantém o papel de parede verde e os balões de hoje.

**Menu do agente em grupos.** O menu lateral tinha mais de vinte itens em fila. Agora a Conversa, a Mesa e a Pasta do agente ficam sempre à vista, e o resto está em grupos que abrem e fecham: Perfil do agente, Dia a dia, Ferramentas, Operação e Segurança. Como funciona e Socorro ficam soltos no fim, e um grupo Conexões (Navegador, Posts, Seguidores, Reuniões) só aparece quando algum deles está ligado. O grupo da página em que você está abre sozinho, o menu lembra neste aparelho o que você deixou aberto, e uma bolinha no nome do grupo fechado avisa quando há algo esperando você lá dentro. Nenhum item foi removido: Conectar conta e Anonimizar ficam em Ferramentas, e Convidar colaborador em Segurança. O painel do agente rodando sozinho, sem o
Web na frente, também mostra os ícones.

**Marca própria (white label).** Quem quiser o DG Claw com o próprio nome, logo, favicon, cores e fontes cria um `marca.json` na
pasta `/etc/dgclaw/marca/` (o instalador a cria se faltar e nunca a esvazia). A mudança vale sem reiniciar. O passo a passo está
em `docs/WHITE-LABEL.md` e a explicação das cores, dos ícones e do carregamento em `docs/DESIGN-SYSTEM.md`. O Admin sabe fazer a
troca quando você pedir.

### Como atualizar

Nesta versão há uma instrução nova para o seu Admin, sobre como trocar a marca. Se você personalizou o `CLAUDE.md` ou o
`AGENTS.md` do Admin, a atualização não os substitui, e a versão nova do modelo fica ao lado com final `.novo`. Peça ao Admin
para juntar a seção "Trocar a marca" ao seu texto, sem apagar o que você escreveu. Quem não personalizou esses arquivos não
precisa fazer nada.

### Corrigido

- O vigia de saúde não confunde mais o resumo da compactação com uma mensagem sua sem resposta. Antes, depois de cada compactação, o agente era reiniciado várias vezes seguidas sem motivo e o painel avisava que ele não estava respondendo.
- Os agentes que usam o Claude deixam de "responder no vazio". Às vezes o agente escrevia a resposta como texto solto no fim do turno, sem usar a ferramenta de resposta do chat (ou do WhatsApp), e esse texto ficava no terminal sem chegar a você. Agora, quando isso acontece, a plataforma devolve o turno uma vez e o agente reenvia a resposta pelo canal certo. Recados da própria plataforma, turnos sem nenhum texto e qualquer falha da conferência passam sem cobrança, e as decisões ficam no arquivo `trava-resposta.log`, sem o conteúdo das mensagens. Só vale como resposta a ferramenta do canal certo e que não falhou, e, quando o turno é devolvido, o painel continua mostrando o agente como trabalhando até ele terminar de verdade.
- Quando o texto entregue ao agente demora a ser aceito, o sistema continua tentando enviar por mais de um minuto em vez de deixá-lo parado na caixa de entrada.
- O agente que usa o Claude não fica mais parado no diálogo "Is this a directory you created or one you trust?" ao subir. O Claude Code 2.1.326 passou a perguntar isso para a pasta do agente e para cada pasta extra que recebe, e um agente que sobe sozinho (serviço, rotina, runner) ficava ali, com o processo vivo e parecendo "no ar". Agora o DG Claw marca essas pastas como confiáveis a cada subida (serviço do canal, runner, socorro do painel, reflexão, consolidação e post), sem apagar nada do seu `.claude.json`. Se o diálogo aparecer mesmo assim, o runner coloca o agente em erro com o motivo e a pasta (em vez de dizer que está tudo bem), e o vigia do canal do Telegram passa a apontar essa causa quando o reinício automático não resolve.

**Nova tela Logs no Admin.** No menu do Admin, o item **Logs** (endereço `/logs`) mostra, do mais novo para o mais antigo,
tudo o que cada agente fez: mensagens, comandos, arquivos e ferramentas, tanto dos agentes que usam o Claude quanto dos que
usam o Codex. Há filtros por período, tipo, sessão e palavra, e cada registro abre para mostrar o comando, o arquivo e o
resultado. O texto sai com chaves e senhas escondidas, e a tela diz com clareza quando uma fonte não existe ou não pôde ser
lida, em vez de parecer que o agente não fez nada. Só você, no navegador, vê os logs: colaboradores e agentes não têm acesso.
Comando que pode levar senha ou chave aparece só com o nome do programa, sem os argumentos. A tela ajuda a conferir, mas não prova nada, porque um agente pode reescrever a própria casa.

### Como atualizar (logs dos agentes)

Nesta versão há uma instrução nova para o Admin, que explica a tela Logs e pede que ele não leia o conteúdo dos logs. Ela
precisa entrar nas instruções dele sem apagar o que você já personalizou. O histórico que os agentes já têm aparece sozinho
na tela, sem migração e sem nada a configurar.

### Como atualizar (resposta no chat)

Depois de atualizar, reinicie cada agente que usa o Claude para ele ganhar a conferência de resposta: ela é gravada nas configurações que o agente recebe ao subir. Não há nada para configurar nem para juntar às instruções dele.

**Vários colaboradores no mesmo agente.** Antes, cada agente aceitava um colaborador só, e um segundo convite era recusado até você revogar o primeiro. Agora você convida quantas pessoas quiser para o mesmo agente. Na tela **Convidar colaborador** cada pessoa aparece num cartão, com os botões de mandar o convite de novo e de revogar o acesso, e o formulário para convidar mais alguém fica sempre abaixo. Revogar ou reenviar o convite de uma pessoa não mexe nas outras. Cada pessoa continua acessando um agente só, e as mensagens de cada uma chegam ao agente marcadas com o nome e o e-mail de quem falou. Nada precisa ser feito para atualizar.

**Correção na rede dos containers no Ubuntu 26.04: netavark em modo iptables.** No Ubuntu 26.04 o netavark usa nftables por padrão, e o `ufw` (que o instalador liga) bloqueia o encaminhamento de pacotes, então nenhum container de agente tinha internet (a construção da imagem falhava com "Temporary failure resolving archive.ubuntu.com"). O instalador agora grava `/etc/containers/containers.conf.d/50-dgclaw-firewall-iptables.conf` com `firewall_driver = "iptables"`, que é o modo em que a cerca de rede do DG Claw foi desenhada. No Ubuntu 24.04 isso não muda nada. Se você já definiu `firewall_driver` em qualquer arquivo do podman (`/etc/containers/containers.conf`, a pasta `containers.conf.d` ou o padrão em `/usr/share/containers`), o instalador não grava o dele e não mexe no seu: só avisa quando o valor não é `iptables`.

**A cerca contra o servidor também vale antes de o netavark mexer no firewall.** Ao subir um container, o netavark libera a porta 53 do servidor para a rede do agente numa regra que ficava à frente da cerca, e o agente alcançava essa porta por alguns segundos, até a cerca ser reaplicada. A cerca agora também fica na tabela `mangle` (que o netavark não usa), do mesmo jeito que já era feito para o tráfego entre redes, e o teste de isolamento passou a conferir a porta 53 do servidor.

**Correção no DNS dos agentes em servidor dentro de rede privada.** Em servidor físico na rede de uma empresa, o DNS do servidor costuma ficar num endereço privado (por exemplo `192.168.25.6`), que a cerca de rede dos agentes bloqueia de propósito, e os agentes ficavam sem DNS. Agora, quando isso acontece, só os containers do DG Claw (os agentes e a sonda do teste de isolamento) são criados com DNS público (`1.1.1.1` e `8.8.8.8`), sem abrir exceção na cerca e sem mudar a configuração do podman no resto do servidor. Se o DNS do servidor já é público, nada muda.

### Como atualizar

Rode `sudo ./install.sh` de novo (ou peça ao Admin para atualizar): ele aplica as correções sozinho. Há dois casos em que falta um passo seu:

- Servidor com Ubuntu 26.04 e agentes ligados: o instalador só apaga as regras antigas do netavark quando todos os containers estão parados, para não derrubar a rede deles, e avisa com a lista do que está ligado. Nesse caso, pare cada agente com `sudo dgclaw agente parar <slug>`, rode `sudo ./install.sh` de novo e ligue cada um com `sudo dgclaw agente iniciar <slug>`. Containers que não são do DG Claw também precisam estar parados.
- Servidor cujo DNS fica numa rede privada: o container de um agente já existente continua com o DNS antigo, porque o podman não troca o DNS de um container criado. Para ele passar a usar DNS público, rode `sudo dgclaw agente recriar <slug> --forcar` (a casa e a memória do agente não são tocadas). O `--forcar` é preciso quando o agente está parado; com o agente ligado, o `recriar` já percebe sozinho que o DNS precisa mudar.

**O DG Claw instala em servidor sem IP público, atrás de um túnel.** Com `--atras-de-tunel` (junto de `--dominio`), o Caddy usa
certificado interno, o instalador não consulta o IP público e não abre as portas 80 e 443 no firewall; o túnel da Cloudflare
aponta para `https://127.0.0.1:443`, com o nome do servidor de origem igual ao domínio e sem verificação do certificado. A
escolha fica no `dgclaw.env` e vale para reinstalar, atualizar e `dgclaw dominio trocar`. Nesse modo o Caddy escuta só no loopback, então o túnel
precisa rodar no próprio servidor, e ele passa o IP real do visitante ao painel, para o limite de tentativas de login valer
por pessoa. O firewall agora também libera a porta real do SSH (lida da configuração do `sshd`, dos processos em escuta, do
`ssh.socket` e da sua conexão atual), e não só a 22. Para quem usa o Claude Code, o instalador confere se a CPU tem SSE4.2 (CPU genérica
`kvm64` de hipervisor não tem) e explica como trocar o tipo de CPU da máquina virtual. Quando o Claude Code falta e você usa
`sudo`, a mensagem mostra como instalá-lo para o root. Nada muda para quem já instalou.

**Instalação atrás de um proxy que já existe (`--proxy-existente`).** Para servidor que já tem nginx, Caddy ou túnel da Cloudflare nas portas 80 e 443, o instalador ganhou `--proxy-existente`. Nesse modo ele não instala o Caddy, não mexe no ufw (nem para ler o estado) e trata as portas 80 e 443 ocupadas como aviso. O DG Claw Web escuta só em `127.0.0.1`, na porta de `--porta-painel` (padrão 8300), e o instalador imprime no fim o trecho pronto para o nginx e as linhas do `ingress` para o túnel, com o link de primeiro acesso. O domínio passa a ser obrigatório nesse modo. O modo e a porta ficam no `dgclaw.env` e valem nas próximas execuções e no `dgclaw atualizar`; `--sem-proxy-existente` volta ao Caddy do DG Claw. Os comandos `dgclaw dominio`, `dgclaw dominio trocar` e `dgclaw status` respeitam o modo. O modo não combina com `--atras-de-tunel`, porque o túnel do DG Claw depende do Caddy: o instalador recusa os dois juntos (por opção ou gravados) e diz qual desligar.

**Faixa de rede própria dos agentes (`--faixa-rede`).** A nova opção `--faixa-rede <A.B.0.0/16>` (padrão 10.89.0.0/16, a de sempre) deixa escolher a faixa de IPs das redes dos agentes. Antes de mexer em qualquer coisa, o instalador confere as redes do podman e as rotas da máquina e recusa uma faixa que outro sistema já usa, dizendo qual e sugerindo outra. Com agentes já criados ele não troca a faixa em silêncio. A cerca de firewall (`lib/firewall.sh`, nas tabelas filter e mangle) e o botão de emergência seguem a faixa gravada em `DGCLAW_FAIXA_REDE`. A porta do painel também pode ser trocada numa reinstalação com `--porta-painel`: o Caddyfile que o próprio instalador gerou é regravado com a porta nova, e um Caddyfile que você personalizou continua como está.

**Aba Pedidos na Mesa: a fila de tudo o que você pediu aos agentes.** A Mesa (`/mesa`) ganha uma aba nova, a primeira e a que
abre por padrão. Cada pedido seu a um agente vira um item, na ordem em que chegou, com o estado: fazendo, esperando você (com o
motivo), entregue, feito ou cancelado. O agente abre o item antes de começar e vai movendo enquanto trabalha. Quando ele marca
"entregue", tocar no item leva você à conversa, já na mensagem da entrega, e o pedido vira "feito". Ele também vira "feito" se você
responder ao agente na conversa depois da entrega. O agente não fecha o pedido por você. A aba mostra os abertos e os fechados de
hoje e de ontem (o resto fica em "Ver arquivados") e acende uma bolinha quando há algo esperando você. Nesta versão não existe um
vigia que crie sozinho o item que o agente esqueceu, porque isso gastaria a assinatura de quem instalou. O contrato das rotas e do
comando `dgclaw-mesa pedido` está em `web/docs/PEDIDOS.md`.

### Como atualizar (proxy existente e faixa de rede)

Quem já instalou e não usa as opções novas não precisa fazer nada: o `dgclaw atualizar` continua como sempre, o DG Claw segue com o Caddy e com a faixa 10.89.0.0/16.

Se o `dgclaw atualizar` ou o `./install.sh` parar dizendo que a faixa 10.89.0.0/16 se sobrepõe a outra rede da máquina (uma rede de outro sistema no podman ou no docker, uma rota de VPN), o motivo é que outro programa passou a usar parte dessa faixa. A mensagem mostra o que está ocupado e sugere uma faixa livre. Com agentes já criados a faixa não troca sozinha, porque trocar exige recriar a rede de cada agente, e o instalador recusa em vez de fazer isso em silêncio. Você tem dois caminhos seguros. O primeiro é liberar a faixa: tire do ar ou mude a rede do outro sistema e rode a atualização de novo. O segundo é recomeçar com a faixa nova: remova cada agente com `sudo dgclaw agente remover <agente>` (a casa dele fica guardada em `/var/lib/dgclaw/aposentados/`) e rode `sudo ./install.sh --faixa-rede <faixa sugerida>`; a faixa escolhida fica gravada e vale nas próximas execuções.

Para usar o proxy que você já tem, rode `sudo ./install.sh --usuario <nome> --dominio <seu domínio> --proxy-existente` (com `--porta-painel` se a 8300 estiver ocupada) e cole no nginx ou no túnel o trecho que o instalador mostra no fim. Se a sua instalação usa `--atras-de-tunel`, essas duas opções não funcionam juntas: use `--sem-tunel` para ficar com o seu proxy, ou `--sem-proxy-existente` para voltar ao Caddy do DG Claw.

### Como atualizar (fila de pedidos)

Peça ao Admin, no chat: "atualiza o DG Claw". A aba e as rotas já vêm na atualização. Nesta versão há uma instrução nova para os
seus agentes abrirem e moverem os itens da fila. Ela entra na identidade de cada agente, regravada com
`dgclaw agente identidade <agente>`, sem apagar o que você personalizou neles. Agentes novos já nascem com ela. Os itens ficam
guardados na pasta de dados do Web, e as suas chaves, conversas e agentes continuam como estavam.

**Convide quem vai usar o seu agente por um comando, e deixe a pessoa conectar a conta de IA dela.** Três mudanças
nos colaboradores (pessoas convidadas para conversar com um agente só):

- Novo comando no servidor, `dgclaw colaborador criar <agente> <email>`, que cria o acesso e mostra o texto do convite
  pronto para copiar, com o endereço, o login e a senha temporária. Também há `listar`, `reenviar` e `revogar`. Ao criar
  um agente, o Admin passa a oferecer "Quer que eu crie um usuário e senha para essa pessoa entrar?" e entrega o convite
  na conversa, numa caixinha com o botão de copiar.
- Se o agente ainda não tem conta de IA conectada, o colaborador agora pode conectar a dele na página **Conectar conta**,
  sem depender do dono. Só uma pessoa conecta por vez, um agente que já tem conta continua só com o dono, e um login
  expirado também: o colaborador só inicia o login quando o agente confirma, na hora, que não há nenhuma credencial; com
  credencial presente, mesmo vencida e mesmo que ele a tenha conectado antes, quem reconecta é o dono, em Conectar conta. Revogar o colaborador não desconecta a conta que ele
  conectou, e o aviso aparece no comando e no log.
- A conversa do colaborador não tem mais a fileira nem o menu de troca de agentes, porque ele só enxerga o agente dele.

### Como atualizar

- Depois do `dgclaw atualizar`, reinicie o painel (`sudo systemctl restart dgclaw-web`). É o reinício que cria o canal
  local que o novo comando `dgclaw colaborador` usa para falar com o painel. Sem ele, o comando avisa que não consegue
  falar com o Web e diz o que fazer.
- Para o colaborador conseguir conectar a conta, o programa de cada agente (o runner, que vai dentro da imagem dos
  agentes) também precisa estar na versão nova. Por segurança, o painel só deixa o colaborador conectar quando o agente
  confirma, na hora, que está sem conta; um agente com versão antiga não sabe confirmar, então o colaborador recebe
  "avise o dono para atualizar" e nada é conectado. O `dgclaw atualizar` normal já cobre isso: ele reconstrói a imagem e
  recria o container de cada agente que está ligado. Só um agente que você deixou **parado** continua com a versão antiga;
  para esse, ligue-o e rode `sudo dgclaw agente recriar <agente>` (ou `dgclaw atualizar --forcar`). O convite pelo
  comando `dgclaw colaborador` não depende disso.
- Esta versão traz uma instrução nova para o Admin entender o comando de convite. Ela precisa entrar nas instruções dele
  sem apagar o que você já personalizou: peça ao Admin para juntar a seção "Convidar um colaborador" do arquivo
  `templates/ambiente/admin.md` à dele, preservando as suas alterações. Os agentes de trabalho ganham uma frase nova sobre o
  assunto do mesmo jeito (`templates/ambiente/agente.md`).

**Os agentes no ChatGPT (Codex) passam a ter as mesmas instruções dos agentes no Claude.** Até aqui o arquivo de
instruções do agente no Codex (o `AGENTS.md`) era escrito separado do `CLAUDE.md` e tinha menos conteúdo: faltavam a
lousa, o texto para copiar com botão, o quadro de avisos da equipe, a tela para fazer logins, o agendamento e os
lembretes. Agora os dois arquivos saem de uma fonte só (`scripts/gerar-instrucoes.sh`), e um teste reprova a mudança se
eles ficarem diferentes. Onde o Claude e o Codex funcionam de jeitos distintos (por exemplo, o Claude chama uma skill
por `/nome` e o Codex abre o roteiro dela pelo nome), cada um recebe o seu caminho. O `doctor` também passou a
conferir o `AGENTS.md` do agente. Agentes novos já nascem com as instruções completas. Os que já existem
mantêm o arquivo como está, porque você pode tê-lo personalizado.

### Como atualizar (instruções do Codex)

Se você tem agentes no ChatGPT (Codex) criados antes desta versão, peça ao Admin, no chat: "atualiza o DG Claw" e depois
"junta as seções que faltam no AGENTS.md dos meus agentes no Codex". Ele roda a verificação do agente com a opção de conserto (`--fix`, do `doctor`),
que acrescenta no fim do `AGENTS.md` só as seções que não existem (mesa de tarefas, quadro de avisos, lousa, texto para
copiar, tela de logins, agendamento e lembretes), guarda uma cópia do arquivo ao lado e não apaga nada do que você
personalizou. Agentes no Claude não precisam de nenhum passo.

**O agente no ChatGPT (Codex) passa a lembrar das conversas e a ler o quadro de avisos, como o do Claude.** Antes, o
Codex não executava os lembretes automáticos do DG Claw: o agente não recebia, antes de cada resposta, as memórias
e conversas relacionadas, não via o quadro de avisos da equipe e não começava a sessão já sabendo o que estava na
memória de curto prazo. Agora o DG Claw liga esses lembretes no Codex usando o recurso de hooks do próprio Codex, e
só dá confiança aos hooks que ele mesmo distribui. Um arquivo de hooks que chegue num repositório clonado pelo agente
continua sem rodar. O ajuste acontece sozinho quando o agente sobe.

### Como atualizar (hooks do Codex)

Depois de atualizar, reinicie os agentes que usam o ChatGPT (Codex) para que os lembretes passem a valer: peça ao
Admin "reinicia meus agentes no Codex". Se você mantinha um `hooks.json` seu na pasta `.codex` do agente, ele é
preservado; só as linhas do DG Claw são regravadas. Agentes no Claude não precisam de nenhum passo.

**A regra de ficar livre para conversar passa para o topo das instruções do agente.** A regra que manda o agente
responder primeiro e separar o pedido em "na hora", "curto" (subagente) e "longo" (card) já existia, mas ficava no
fim das instruções, depois do AGENT.md. Num agente com o AGENT.md muito personalizado ela ficava longe demais e o
agente prendia a conversa em tarefa longa. Agora um resumo curto dela abre as instruções de todo agente, antes do
AGENT.md, e o passo a passo completo continua no mesmo lugar.

### Como atualizar (regra no topo)

Peça ao Admin, no chat: "atualiza o DG Claw". A atualização regrava as instruções de cada agente sozinha, sem apagar
o que você personalizou no AGENT.md. Vale a partir da próxima conversa de cada agente. Quem não quiser atualizar
tudo agora pode rodar `dgclaw agente identidade <agente>` para cada agente.

**A reflexão da noite não acorda o agente em dia sem conversa com você.** Antes, às 23h30 ela rodava todo dia, e cada rodada
gastava o contexto inteiro da sessão (em agentes pouco usados, mais da metade das reflexões só dizia que nada aconteceu). Agora, se o
registro das conversas foi lido por completo e você não mandou nenhuma mensagem naquele dia, a reflexão é pulada: fica anotado no
`reflection.log` e no Pulso ("dia sem conversa com o dono; reflexão pulada"), e naquele dia não existe diário. A auditoria das 23h50 e o
`doctor` entendem o dia pulado e não dão alarme por falta de diário. Na dúvida a reflexão roda como sempre: isso vale quando o agente
usa o Codex, quando a configuração do agente é antiga e não informa o provedor, ou quando o registro das conversas não pôde ser lido. Para
rodar a reflexão mesmo assim, use `DGCLAW_REFLECT_SEMPRE=1 bash scripts/reflection.sh <config>`.

### Como atualizar (reflexão em dia sem conversa)

Peça ao Admin, no chat: "atualiza o DG Claw". A reflexão confere o provedor do agente (Claude ou Codex) na configuração dele
(`config.sh`) antes de pular um dia. Se um agente antigo não tem o provedor ali, a reflexão segue rodando todo dia, como antes. Para
ele passar a pular os dias parados, peça ao Admin `dgclaw agente reparar <nome>`, que regrava essa configuração. Se você quiser que
um agente nunca pule a reflexão, não conte com uma linha `DGCLAW_REFLECT_SEMPRE=1` acrescentada à mão no `config.sh`, porque o reparo
regrava o arquivo e a linha se perde; defina a variável no ambiente da rotina.

**O painel e a conversa passam a carregar mais rápido, sobretudo no celular.** O servidor da web agora entrega os arquivos da tela
(scripts, estilos, páginas e dados em JSON) comprimidos: o `conversa.js`, por exemplo, sai de cerca de 243 KB para uns 77 KB. A conversa
em tempo real continua chegando na hora, porque o fluxo dela fica de fora da compressão. A mudança é no site que o instalador grava no
Caddy; o `dgclaw atualizar` troca esse arquivo sozinho quando ele ainda é o que o instalador gerou, e só recarrega o Caddy depois de
conferir que a configuração nova é válida. Se algo der errado na conferência, o arquivo volta ao que era e o Caddy não é recarregado.

### Como atualizar (compressão no Caddy)

Nada a fazer se você nunca editou o arquivo do Caddy: peça ao Admin, no chat, "atualiza o DG Claw". Se você personalizou o
`/etc/caddy/Caddyfile` ou o `/etc/caddy/conf.d/dgclaw.caddy` (por exemplo, acrescentou cabeçalhos ou um segundo endereço), o DG Claw não
substitui o seu arquivo, porque ali estão as suas escolhas; ele avisa durante a atualização e a compressão fica desligada até você
acrescentar o bloco `encode` dentro do site, antes do `reverse_proxy`. O aviso traz o bloco pronto. Não use `text/*` na lista de tipos:
isso comprimiria também a conversa em tempo real e as mensagens deixariam de chegar na hora. Depois confira e recarregue com
`caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile && sudo systemctl reload caddy`.
Nesse caso o `dgclaw dominio trocar` é a exceção: como o nome do site precisa mudar, ele guarda uma cópia do seu arquivo ao lado, em
`/etc/caddy/` (por exemplo `Caddyfile.antes-dominio-<data>`), e grava no lugar o site padrão do DG Claw com o domínio novo. O aviso mostra
o caminho da cópia; para levar suas personalizações de volta, copie as linhas que quiser para dentro do bloco do site, valide e recarregue o Caddy.

**O batimento deixa de acordar o agente várias vezes pelo mesmo assunto.** A cada 30 minutos o sistema confere a seção
"Quero Falar com o dono Sobre" da memória de trabalho. Se o agente decidia não incomodar e não tirava a linha, o batimento
voltava a acordá-lo sem parar (umas 9 vezes por dia), e cada despertar gastava uma parte grande da sua assinatura. Agora o
sistema guarda o que já levou ao agente e só o acorda de novo se o conteúdo da seção mudar ou depois de 24 horas (ajustável
com `DGCLAW_HEARTBEAT_REPETIR_H`). O agente também ganha a marca `[a partir de AAAA-MM-DD]` para adiar uma linha até a data em
que quer ser lembrado. O sorteio de 1 em 4 e o ramo da memória de trabalho velha saíram, porque não faziam mais efeito.

### Como atualizar (batimento)

Peça ao Admin, no chat: "atualiza o DG Claw". O script do batimento já vem na atualização. Nesta versão há uma instrução nova
para os seus agentes conhecerem a marca de adiar. Ela entra na identidade de cada agente, regravada com
`dgclaw agente identidade <agente>`, sem apagar o que você personalizou neles.

**A conversa abre mais rápido.** A tela pedia a lista de agentes, depois o histórico e só então ligava o tempo real, uma
coisa de cada vez. Agora o histórico sai junto com a lista de agentes. No servidor, a lista deixa de esperar a consulta
a cada agente quando as informações dela vencem: responde na hora com o que já sabe e atualiza em segundo plano (se a
atualização falhar, o motivo vai para o registro e a lista segue com o último valor bom). O `dgclaw atualizar` já resolve.

**A aba Operações volta a mostrar as barrinhas de cada rotina, com rotina, horário e resultado.** O painel do agente não
tinha permissão para ler o diário do sistema, e sem ela a aba dizia que não havia histórico, mesmo com as rotinas
rodando. Agora, dentro do contêiner, o usuário do agente passa a poder ler o diário do sistema daquele contêiner. Se o
painel ainda assim não conseguir ler o diário, a aba explica o motivo e o que fazer, em vez de mostrar contagens como
"nenhuma falha" sobre o que não foi medido. As barrinhas mostram só o resultado de cada execução, sem texto copiado de
logs. O `dgclaw atualizar` já resolve. Quem não quiser atualizar tudo agora pode rodar `dgclaw agente reparar <slug>`
para cada agente já instalado: o reparo dá o acesso e reinicia o painel dele.

**Guia de boas práticas de ronda.** Quando você pedir ao seu agente uma ronda (olhar o CRM, atender o suporte, responder
comentários, conferir dados), ele passa a seguir o novo `docs/BOAS-PRATICAS-RONDAS.md`: dez regras tiradas de erros e acertos
reais e um checklist para combinar com você o que a ronda olha, cada quanto, quem é avisado, o que ela corrige sozinha e o que
acontece se a fonte falhar.

### Como atualizar (guia de rondas)

Peça ao Admin, no chat: "atualiza o DG Claw". Nesta versão há uma instrução nova para os seus agentes conhecerem o guia. Ela
entra na identidade de cada agente, regravada com `dgclaw agente identidade <agente>`, sem apagar o que você personalizou neles.

**Manual do DG Claw no painel.** O menu ☰ ganha o item **Manual**, uma tela (`/manual`) que mostra, página por página, o que o DG Claw faz e como se usa, com busca pelos títulos e uma visita guiada. O Admin lê o mesmo manual direto da pasta `docs/manual` e os agentes o consultam pelo painel antes de dizer que algo não existe. O contrato das rotas está em `web/docs/MANUAL.md`.

### Como atualizar (manual e personalização no nível do sistema)

1. **Peça ao Admin, no chat: "atualiza o DG Claw".** Esta versão traz uma instrução nova para o Admin e para os agentes saberem que o manual existe e onde consultá-lo. Ela entra na seção de ambiente que o DG Claw mantém para cada agente, sem apagar o que você personalizou nas instruções deles. Se algum agente antigo não a mostrar depois da atualização, peça ao Admin para regravar essa seção com `sudo dgclaw agente identidade <nome>`.
2. **Regra nova para o Admin.** Pedidos no nível do sistema (nova forma de gerar agentes, mudança no `bin/dgclaw`, no instalador ou no `runner/`) passam a ser permitidos. O Admin avisa você, em linguagem simples, que aquilo mexe na base e pode dar problema nas próximas atualizações; se você mantiver o pedido, ele faz, anota em `PERSONALIZACOES.md` que a mudança mexe na base e tenta mantê-la funcionando a cada atualização. Cofre e segredos, firewall, autenticação do painel, isolamento dos containers e ganchos de segurança continuam fora, mesmo a pedido. O guia está em `docs/PERSONALIZAR.md`.

**Trocar de página no painel do agente deixou de mostrar o layout antigo.** Ao abrir uma página do painel (Status,
Memória, Sessões e as outras), aparecia por um instante o menu antigo, com a foto padrão, traços "--" e a frase
"carregando a conversa", e o conteúdo ficava cortado à direita até a tela terminar de montar. Agora o painel abre
escondido, mostra só um indicador cinza no meio da área de conteúdo, e o cabeçalho e o menu verdadeiros aparecem assim
que a página chega. O conteúdo passou a usar a largura toda ao lado do menu, sem sobra em monitor largo. Os arquivos
de estilo e de script do painel agora ficam guardados no navegador, então trocar de página é mais rápido. Se a tela
demorar mais de 8 segundos ou falhar ao abrir, ela deixa de ficar presa e diz o que aconteceu e o que fazer.

### Como atualizar (troca de páginas do painel)

Basta atualizar o DG Claw e recarregar a página do painel (no celular, feche e abra de novo, ou use Ctrl+F5 no
computador). Nada precisa ser configurado nem apagado: as suas chaves, conversas e agentes continuam como estavam.

**O aviso "Faça o login nos seus agentes" agora aparece uma única vez.** Antes, ele voltava a cada aba nova e a cada
visita ao painel enquanto algum agente estivesse sem login. Agora o painel guarda, no servidor, que você já viu o aviso:
fechar com **Fazer depois** ou recarregar a página não o traz de volta, e o novo botão **Não mostrar mais** o desliga de
vez. Se você criar um agente novo e ele ficar sem login, o aviso aparece mais uma vez, só para ele (a não ser que você
tenha escolhido **Não mostrar mais**). Em qualquer caso, a página **Conectar conta** e o cartão de cada agente continuam
disponíveis. A escolha fica em `modal-login.json`, na pasta de dados do painel, e uma atualização não a apaga.

**Login expirado também avisa no agente do ChatGPT.** Quando o login da conta do ChatGPT de um agente vence, o agente
passa a mostrar o aviso "O login da conta do ChatGPT expirou", com o que fazer (reconectar pelo cartão de login da conversa
ou rodar `codex login --device-auth` no terminal do agente), em vez de ficar parado sem explicação. Depois do novo login, o
agente volta sozinho, na mesma conversa. Isso já funcionava para o agente do Claude. Nada precisa ser feito para atualizar.
**O painel do Admin mostra de novo o histórico e as respostas quando o Admin usa o ChatGPT (Codex).** Antes, nesse caso a conversa do Admin ficava vazia na tela, porque o Web não procurava o registro da conversa na pasta onde o Codex do Admin o grava. Depois de atualizar, o histórico e as respostas aparecem.
**Endurecimento do Web, do painel e do cofre.**

- O proxy de `/p/<agente>/` deixa de repassar ao navegador os cabeçalhos `Set-Cookie` vindos do painel do agente,
  tanto nas respostas HTTP quanto na abertura do WebSocket. O painel continua autenticado pelo proxy e funciona igual.
- O upload de anexos cria `uploads/<dia>/` e grava o arquivo sem seguir atalho em nenhuma pasta do caminho, com o
  dono da casa do agente. Se `uploads` ou a pasta do dia forem um atalho, o upload é recusado com a explicação.
  A criação de pastas da caixa do agente passa pelo mesmo gravador.
- A rota de mídia serve, da pasta de dados do Web, só as subpastas `avatares` e `miniaturas`.
- A unidade `dgclaw-web.service` ganha proteções do systemd compatíveis com o que o Web executa hoje (`/usr`,
  `/boot` e `/etc` somente leitura, exceto `/etc/dgclaw`; `/tmp` próprio; restrições de módulos, logs do kernel,
  SUID, tempo real e arquitetura). As que ficaram de fora estão comentadas na unidade com o motivo.
- O cofre do painel (motor `local`) só gera a chave mestra quando o arquivo não existe, e cria o arquivo sem
  sobrescrever. Se a chave existir mas não puder ser lida ou estiver com tamanho errado, o cofre para com erro que
  diz o caminho e o motivo, em vez de gerar outra chave.
- O painel valida `trust_level` como número e escapa os valores vindos do servidor e da memória do agente que
  eram inseridos no HTML sem escape.
- A ponte do WhatsApp atualiza `follow-redirects` para 1.16.2.
**Anonimizar documentos.** Nova tela **Anonimizar** (no menu ☰, em `/anonimizar`). Ligando a opção para um agente, os
documentos que você manda pelo clipe da conversa passam antes por um filtro que troca nomes, CPF, telefone, e-mail e outros
dados pessoais por marcadores, como `[PESSOA_1]` e `[CPF_1]`. O agente e o modelo na nuvem só recebem a versão com marcadores,
e o original e o nome original do arquivo não entram na pasta dele. A tabela que liga cada marcador ao dado real fica cifrada
no servidor. Na conversa, as respostas do agente com marcadores ganham o botão "Ver com dados reais", os arquivos que ele
devolve ganham "Baixar versão final" (com os dados reais no lugar dos marcadores), e um selo no alto leva de volta à tela.
Por enquanto vale só para o clipe da conversa web: o que chega por WhatsApp, Telegram ou e-mail ainda não passa pelo filtro.
O guia está em `docs/ANONIMIZAR.md`.

### Como atualizar (anonimizar documentos)

1. **Peça ao Admin, no chat: "atualiza o DG Claw".** A atualização grava a unidade que instala o detector de nomes e traz a
   tela nova. Nada é instalado nem ligado sozinho: a anonimização começa desligada em todos os agentes.
2. **O detector de nomes é opcional e se instala pela tela Anonimizar.** Sem ele, o filtro só troca o que tem formato fixo (CPF,
   CNPJ, telefone, e-mail) e, por segurança, bloqueia o envio de documentos até você escolher outra opção. Os leitores de PDF,
   Word e Excel ocupam cerca de 30 MB; o detector completo, que acha nomes, empresas e endereços, ocupa cerca de 2 GB de
   disco e precisa de uns 2,5 GB de memória livre na hora de rodar.
3. **As instruções dos agentes ganharam um trecho novo**, para eles tratarem os marcadores do jeito certo (manter exatamente
   como vieram, nunca adivinhar o dado real e entregar resultados em `.docx`, `.xlsx`, `.md` ou `.txt`). Depois de atualizar,
   peça ao Admin para regravar a identidade de cada agente que você já tem (o comando é `sudo dgclaw agente identidade <agente>`);
   o que você personalizou neles não muda.
4. **Guarde a chave da tabela no seu backup.** Ela é criada sozinha no primeiro uso, em `/etc/dgclaw/anonimizar.chave`. Sem ela
   a tabela não abre e os dados reais não voltam.
5. No celular, feche e abra o app uma vez para ele buscar os arquivos novos.
**A Tela do agente (o navegador dele, onde você faz os logins) ficou sempre à mão e passou a explicar o que falta.**
Alunos relataram que não tinham tela nenhuma. Havia quatro causas, e as quatro foram tratadas:

- *Atalho na conversa.* O menu de cada agente ganhou o item **Tela (navegador do agente)**. Ele abre o painel do agente
  já na aba Tela, onde você digita e clica direto no navegador dele para fazer o login dos sistemas. O Admin não tem o
  item, porque não tem navegador.
- *Senha que nunca falta.* Se a senha da Tela ainda não foi definida, a aba abre direto em "Defina a senha da tela"
  (de 6 a 8 caracteres), com a explicação do porquê, e a tela abre sozinha depois de gravar. Antes, a aba abria um
  navegador que não conectava. O `dgclaw agente recriar`, o `reparar` e o `atualizar` não inventam senha: avisam, numa
  linha por agente, que ela falta e como definir.
- *Diagnóstico que se explica.* A aba Tela mostra o que está errado em linguagem simples (sem navegador na imagem,
  senha não definida, tela parada, navegador sem resposta) e o que fazer. Quem administra o servidor tem o mesmo
  em `dgclaw agente tela <slug>`, que sai com código diferente de zero quando algo falta.
- *Servidor arm64.* Antes, a construção da imagem parava com erro nessa arquitetura, porque o Google Chrome só existe
  para amd64, e quem instalava ficava sem imagem. Agora a imagem sai, e a Tela usa o Chromium. Para você é a mesma
  tela; alguns sites com proteção contra robôs podem tratá-lo de outro jeito que o Chrome.

O teclado também foi ajustado: letras com acento e o `ç` digitados direto na Tela devem chegar certos, e a Tela
reconecta sozinha depois de uma troca de senha. Nada do que protegia a Tela mudou: ela continua só em `localhost`
dentro do agente, atrás do login do painel e da senha própria dela, e agora há um teste que falha se uma dessas
travas sumir.

### Como atualizar (a Tela do agente)

Peça ao Admin, no chat: "atualiza o DG Claw". Ele confirma com você e instala; agentes, conversas e configurações
ficam como estão. Se algum dos seus agentes foi criado antes da Tela existir, ele ainda não tem a senha dela, e sem
ela a Tela não conecta. Defina a senha uma vez, na aba Tela do painel desse agente (menu do agente, item Tela): é a
segunda trava, além do login do painel, e o DG Claw não inventa uma por você porque ninguém saberia qual é. O resumo
da atualização lista os agentes que ainda precisam disso. Servidor arm64 precisa reconstruir a imagem uma vez
(o Admin faz isso na atualização).
**Convidar um colaborador.** Agora você pode convidar uma pessoa para conversar com um dos seus agentes de trabalho, sem dar acesso ao resto do DG Claw. No menu ☰ do agente há o item **Convidar colaborador** (ou a página `/colaboradores`): você informa o e-mail da pessoa, e ela recebe o link, o login e uma senha temporária que vale por 7 dias. No primeiro acesso ela cria a própria senha e passa a usar aquele agente: a conversa e a leitura das sessões, das rotinas, da memória e dos arquivos. Ela não grava memória, arquivos nem configuração pelo painel, e o login da conta de IA do agente também fica só com você. Ela não sai desse agente: o Admin, os outros agentes e as telas da caixa inteira (chaves de API do sistema, convidar colaborador, configurações globais) continuam só seus. Dentro do agente, o cofre, as chaves de API do painel, o login da conta de IA, as credenciais dos canais e a Tela também ficam com você. Você manda o convite de novo ou revoga o acesso quando quiser, e a lista guarda o histórico com as datas. As mensagens dele chegam ao agente marcadas como vindas de um colaborador. O envio do convite por e-mail é opcional: sem configurar nada, a tela mostra o texto pronto para você copiar e mandar por WhatsApp. Para o DG Claw mandar o e-mail sozinho, veja as variáveis `DGCLAW_SMTP_*` em `web/docs/COLABORADORES.md`. Nada precisa ser feito para atualizar.

**Anexos na casa do agente.** Os arquivos enviados pela conversa agora são gravados pelo dono do agente, e não mais pelo root do servidor, para que uma pasta trocada por um atalho dentro da casa do agente não leve o arquivo para fora dela. Em instalações antigas, a pasta `uploads/` que o root tinha criado passa sozinha para o dono do agente no primeiro anexo; as pastas de dias antigos ficam como estão. Nada precisa ser feito para atualizar.

**Nova página Conectar conta.** Antes, para conectar a conta do Claude de um agente alguém tinha de gerar um link de login
e mandar por mensagem, e o link vencia antes de você ver. Agora o painel tem a página **Conectar conta** (no menu ☰, ou em
`/conectar`): você entra quando puder, toca em "Gerar link de login" no cartão do agente, entra na sua conta do Claude e cola
o código que aparece no fim. Há um cartão para o Admin e um para cada agente de trabalho, cada um com um selo que mostra se
a conta está conectada, se falta conectar ou se o login expirou. Quem usa chave de API aparece como tal, sem botão. O aviso
"Seu login do Claude expirou" também ganhou um atalho discreto para essa página. Os cartões agora se chamam Agente admin, Agente principal e Agente de trabalho, e, quando tudo está conectado, a página mostra
um passo a passo curto (endereço do painel, usuário para entrar e o que você vai ver) com um vídeo de menos de 1 minuto.
Nada precisa ser feito para atualizar.

**Modal de login ao abrir o painel.** Se algum dos seus agentes estiver sem login (ou com o login vencido), ao abrir a
conversa aparece sozinho o aviso "Faça o login nos seus agentes", com um cartão para cada agente: o Admin, o agente principal e os demais.
Você gera o link, entra na sua conta, cola o código e pronto, sem precisar achar a página Conectar conta. Quando todos
conectam, o aviso mostra "Login efetuado" (nos dois agentes, no seu agente ou nos seus N agentes), o que fazer agora e o vídeo
curto "Conhecendo o DG Claw". "Fazer depois" fecha o aviso e ele não volta naquela aba. Quando esse aviso abre, ele toma o lugar do
pop-up "Seu login do Claude expirou". A página Conectar conta continua no menu como plano B. Os cartões também passaram a
mostrar com qual IA o agente vai entrar; por enquanto é a IA em que ele já foi criado, e trocar de IA ainda não está disponível.
Nada precisa ser feito para atualizar.

**Comando para entregar um DG Claw instalado por outra pessoa.** Quando a equipe instala o DG Claw na VPS de alguém e
quer entregar pronto, o comando `sudo dgclaw instalacao-remota` troca a senha do painel por uma senha forte nova, reinicia o
painel e mostra uma única vez a mensagem pronta com o endereço, o usuário e a senha. A senha não fica guardada em lugar
nenhum, só o hash. É opcional e não muda a instalação normal. Nada precisa ser feito para atualizar.

**Trocar a senha do painel agora desconecta todo mundo.** Antes, quem já estava logado continuava dentro depois da
troca de senha (`dgclaw senha trocar`), inclusive uma sessão copiada por outra pessoa. Agora cada sessão guarda uma
marca da senha e do usuário de quando foi aberta, e mudar qualquer um dos dois derruba as sessões abertas antes.

### Como atualizar (sessão amarrada à senha)

Depois desta atualização, todo mundo precisa entrar no painel de novo uma vez, porque as sessões abertas até agora
não guardavam a marca da senha. Basta digitar usuário e senha como de costume; nada mais muda.

**A ronda de segurança deixou de pesar na memória.** Em servidores pequenos, de 4 GB, a verificação de segurança podia
passar de 1 GB de memória e fazer o sistema derrubar os seus agentes. Agora ela lê uma falha por vez e guarda só o
que importa, então o pico fica abaixo de 100 MB nos testes. Servidores de até 4,5 GB rodam a ronda no modo econômico, uma
vez por dia às 04:00 (se você tiver definido os seus horários, eles valem). Se mesmo assim a ronda passar do limite de
memória, ela termina avisando que ficou parcial e o motivo, e o sistema, se precisar encerrar alguém, encerra a ronda
e nunca um agente. Nada muda no que você vê na tela Segurança, só ganha um aviso de "parcial" quando for o caso.

### Como atualizar (ronda leve)

Peça ao Admin, no chat: "atualiza o DG Claw". Ele confirma com você e instala; agentes, conversas e configurações
ficam como estão. Em servidor pequeno, o horário da ronda passa para as 04:00 a não ser que você já tenha escolhido o seu.

**Um aviso de segurança só, no lugar da pilha de janelas.** Antes, cada falha crítica da ronda e cada boletim
abria a própria janela, e quem tinha várias precisava fechar uma por uma, todo dia. Agora aparece uma janela só,
"Seu ambiente está em risco", que conta quantos pontos de segurança pedem a sua atenção, mostra os mais graves e
tem o botão "Ver na Segurança". Fechar uma vez fecha tudo. Ela só volta sozinha se aparecer um problema novo, se
algum ficar mais grave ou depois de 24 horas, no máximo uma vez por dia. Enquanto houver pendência, um selo
discreto no alto da tela leva à Segurança. Nenhum aviso sumiu: cada falha continua na tela Segurança com os fatos e
os botões de antes, e os boletins ganharam uma seção própria lá, "Avisos de segurança do DG Claw", com Atualizar,
Lembrar depois e Entendi. Ideia de um aluno.

### Como atualizar este aviso

Peça ao Admin, no chat: "atualiza o DG Claw". Ele confirma com você e instala; agentes, conversas e configurações
ficam como estão. Depois, no celular, feche o painel e abra de novo para o navegador baixar a tela nova. Na
primeira visita a janela nova aparece uma vez; feche e ela só volta pelos motivos acima.

**Tela Segurança e botão de emergência.** O menu ganhou a tela Segurança: o horário da última ronda, o que foi
aplicado sozinho (com o botão Desfazer), as falhas críticas que pedem a sua decisão (aplicar, agendar ou tirar do
ar) e as de impacto leve, com a correção pronta esperando o seu ok. Falha crítica abre uma janela vermelha que volta
a cada visita até você decidir. O botão de emergência tira o sistema da internet e mantém só o seu acesso pelo
Tailscale; pede um código de uso único e a frase de confirmação, e religa sozinho em 5 minutos se ninguém confirmar.
No terminal: `sudo dgclaw emergencia simular`. Detalhes em `docs/EMERGENCIA.md`.

**Aviso de segurança no painel.** Quando a equipe publica um boletim sobre uma falha de segurança numa das
ferramentas que o DG Claw usa, o servidor percebe sozinho (uma leitura pública do GitHub a cada hora) e o painel
mostra uma janela "Aviso de segurança", com a fonte oficial e o que muda, e um selo discreto que fica no alto das
telas até o assunto se resolver. O botão Atualizar leva ao chat do Admin com o pedido já escrito; você só envia.
Nada é instalado sem o seu sim, e ao atualizar o aviso some sozinho. Para desligar, ponha
`DGCLAW_BOLETINS_SEGURANCA=0` no `dgclaw.env`. Detalhes em `docs/BOLETINS-DE-SEGURANCA.md`.

**Ronda de segurança de fábrica.** Todo DG Claw instalado passa a ter uma ronda que, três vezes ao dia (07:00,
13:00 e 19:00, no horário do servidor), procura falhas de segurança que afetam aquela instalação: os pacotes do
servidor, o kernel que está rodando, o que escuta na rede, os pacotes do DG Claw e os serviços que você conectou
(Notion, Slack, Google Drive e outros). Quem não usa o Notion não recebe aviso sobre o Notion. As falhas aparecem
em três níveis: o que a ronda corrigiu sozinha, o que precisa da sua decisão e o que dá para corrigir sem
pressa. Só quando há uma falha nova o Admin é avisado e conta a você no chat; nos outros dias ninguém fala nada.
Se alguma fonte de consulta ficar fora do ar, a ronda diz que ficou parcial, e nunca finge que está tudo limpo.
Para desligar, ponha `DGCLAW_RONDA_SEGURANCA=0` no `dgclaw.env`. Detalhes em `docs/RONDA-DE-SEGURANCA.md`.

Duas correções da imagem dos agentes. A Tela não derruba mais a aba nova: o Chrome da Tela passava do limite
de processos que o sistema dá a cada serviço e a segunda aba abria em branco ou quebrava. E o Pillow, a
biblioteca de imagens do Python que vem na imagem, subiu para a 13.0.0, que fecha cinco falhas críticas de
segurança da versão anterior. As duas valem depois de atualizar, quando a imagem é reconstruída.

Duas ideias trazidas do Orca (https://github.com/stablyai/orca, licença MIT; crédito no `NOTICE`): o
medidor de uso da assinatura e o aviso de que um agente precisa de você.

Agora dá para responder pelo chat a pergunta de escolha que o agente faz (aquela com opções para marcar): a
pergunta aparece num cartão acima da caixa de mensagem, com as opções, um campo para outra resposta e o botão de
cancelar. A mensagem digitada enquanto ele espera essa resposta não fica mais presa em silêncio: a tela avisa, mantém o seu texto na
caixa e manda você responder a pergunta primeiro. A aprovação de um comando também não pode mais ser confundida
com a resposta da pergunta: se você responder pelo terminal no meio, o resto da resposta é interrompido em vez de
aprovar sem querer o comando que surgiu em seguida, e o botão Aprovar de uma tela desatualizada é recusado.

### Como atualizar

1. **Peça ao Admin, no chat: "atualiza o DG Claw".** A atualização reconstrói a imagem e recria os
   agentes, e é isso que liga o medidor: a medição sai do runner (o processo que mantém cada agente vivo)
   e do hook novo que ele grava a cada subida. Agente que você deixou parado continua com o runner
   antigo e mostra "sem dado" até ser ligado de novo.
2. **Espere uma resposta de cada agente.** O número do uso só aparece depois da primeira resposta
   desde a atualização, porque é o próprio Claude Code (ou o Codex) que informa o quanto já foi gasto
   ao responder. Até lá, o Status mostra "sem dado", e isso é esperado, não erro.
3. **Regrave a identidade dos agentes que você já tem**, com `sudo dgclaw agente identidade <agente>`
   para cada um. Nesta versão eles aprendem que você vê o uso da assinatura no Status e que um agente
   pode consultar o próprio uso. O comando não mexe no `CLAUDE.md`, no `AGENT.md` nem na memória que
   você personalizou.
4. **Se você personalizou o `CLAUDE.md` ou o `AGENTS.md` do Admin,** leve do `.novo` para o seu
   arquivo as duas linhas sobre "uso da assinatura" e "estado de cada agente", sem apagar o que você
   escreveu. Sem elas o Admin não sabe onde fica o medidor quando você perguntar.
5. **Para receber os avisos no celular,** ative "Avisos neste aparelho" na tela de Lembretes, se
   ainda não ativou. No iPhone, o aviso só chega com o DG Claw instalado na tela de início. Se o app
   instalado abrir com aviso de erro, feche e abra de novo para ele buscar os arquivos novos.
6. **Para ter a ronda de segurança, clique em Instalar na faixa de nova versão do painel ou peça ao Admin:
   "atualiza o DG Claw".** Depois de atualizar, a ronda faz a primeira rodada sozinha e passa a varrer o
   servidor três vezes ao dia, sem você configurar nada. Quando aparecer uma falha nova que afeta o seu
   servidor, o Admin avisa no chat e o painel mostra o que fazer. Nesta versão a lista de correções que a
   ronda pode aplicar sozinha começa vazia, então nada é mexido sem o seu sim. Se mais tarde ela passar a
   corrigir algo sozinha, ela conta o que fez e você desfaz com um pedido ao Admin.

### Adicionado

- **Análise obrigatória antes de instalar uma atualização.** O relatório do `sudo dgclaw atualizar --simular`
  ganhou a seção "O que este DG Claw usa e o que a versão nova toca": para cada agente, as rotinas, os
  scripts próprios, as skills e os canais ligados, mais as personalizações registradas (só contagens, ids e nomes no padrão, nunca o texto livre de dentro das casas), cruzados com os
  arquivos que a versão nova muda ou remove e com os comandos do `dgclaw` que saíram ou mudaram de nome. Cada
  cruzamento aparece como ponto de atenção ("a rotina X do agente Y chama scripts/foo.sh, que muda nesta
  versão"). Além disso, a instalação agora exige um parecer: o Admin lê o relatório, cruza com o que você usa no
  dia a dia, diz a você se a atualização é segura e se vale a pena, e grava o veredito com
  `sudo dgclaw atualizar --parecer segura|arriscada --motivo "<frase>"`. O `--ok-do-dono` só passa com parecer
  `segura` para aquela mesma versão. Parecer `arriscada` bloqueia a instalação, e só `--ok-do-dono
  --apesar-do-alerta` a libera, quando você, depois de ouvir o alerta, pedir. Tudo fica em
  `/var/log/dgclaw/atualizar-pareceres.log`. O recado do aviso de versão nova ao Admin agora manda fazer essa
  análise. O aviso continua sendo uma checagem a cada 6 horas, e não um webhook, para o seu servidor não precisar abrir porta
  nem ser cadastrado em lugar nenhum.
- **Guia de projeto de cliente** (`docs/PROJETO-DE-CLIENTE.md`): o padrão de instalar o DG Claw oficial completo na VPS do próprio cliente, o passo a passo com o acesso temporário do suporte, a comparação com as outras formas de acesso e o checklist de onboarding e entrega.
- **Acesso temporário do suporte DG: `dgclaw suporte`.** Quando o time DG precisa ajustar a sua instalação,
  você libera uma chave SSH nossa com prazo (`sudo dgclaw suporte ligar --chave '<linha>' --dias 7`, de 1 a 30
  dias). O servidor recusa a chave sozinho quando o prazo acaba, e um timer diário tira a linha vencida do
  arquivo. `sudo dgclaw suporte desligar` tira o acesso na hora e lista as sessões SSH de root abertas naquele momento, marcando a sua (se ainda houver outra, avisa que o acesso não está totalmente desligado; `--derrubar-sessoes` encerra todas as outras, menos a sua), `sudo dgclaw suporte status` mostra o que está
  ligado e até quando, e o `dgclaw status` ganhou a linha "suporte: desligado" ou "suporte: ligado até ...". Só as
  chaves do suporte são tocadas; as suas ficam como estão. Cada ligar e desligar fica em
  `/var/log/dgclaw/suporte.log`, só com o fingerprint, nunca com a chave inteira. Exige OpenSSH 8.2 ou mais novo
  (o Ubuntu 24.04 já tem). O Admin conhece o comando e só liga quando você pede.
- **Regra de ação em massa ou destrutiva.** Todo agente e o Admin passam a nascer sabendo que, antes de
  apagar, sobrescrever, mover, mandar mensagem para vários, mudar a etapa de vários registros num CRM,
  cancelar, importar ou qualquer coisa que atinja mais de um item de uma vez ou não dê para desfazer, eles
  primeiro mapeiam o que seria atingido sem mudar nada, mostram a você o número e uma amostra, esperam o seu
  sim para aquele número, fazem em lotes e contam o que foi feito. Rotina automática com ação em massa só
  roda se você aprovou a rotina antes, com o número estimado. A regra está nas instruções de cada agente
  (`CLAUDE.md` e `AGENTS.md`), no `LAWS.md` e nas do Admin.
- **Caixa de cofre na conversa.** Quando o agente precisa de uma senha ou chave de um serviço (OpenAI,
  Hostinger, Groq...), ele mostra na própria conversa um cartão com um campo de senha, e o valor vai
  direto para o cofre dele, sem passar pela conversa. O cartão ficou mais completo: avisa "Já tem uma
  guardada (final 9z8y)" quando a chave já existe (também depois de recarregar a página), tem botão
  para mostrar o que você colou, cabe em tela de celular e explica que salvar reinicia o agente para a
  chave valer, e que a conversa continua de onde parou. O agente recebe, entregue pelo servidor, só o nome e o final da chave
  (`[cofre] NOME guardada (final 1a2b).`), e a mensagem aparece com a etiqueta "do cofre". Os visuais da
  lousa ganharam a peça `dv-cofre`, que abre o mesmo cartão quando a chave faz parte de um passo a
  passo. Na aba Cofre, a seção das chaves que deixam outro programa usar a API passou a se chamar
  "Chaves de acesso à API" e diz que não é ali que se guarda senha de serviço, com um atalho para o
  formulário "Guardar uma chave". O tutorial da conversa ganhou um passo sobre a caixa de cofre.
  Documento em `docs/COFRE-NA-CONVERSA.md` (também em `GET /api/v1/cofre/docs.md`).
- **Uso da assinatura.** O Status de cada agente ganhou o cartão "Uso da assinatura", com quanto já foi
  gasto da janela de 5 horas e do limite semanal, a hora em que cada um zera e há quanto tempo foi
  medido. O menu ☰ ganhou "Uso das assinaturas", com todos os agentes juntos. No Claude, o número vem
  da linha de status do próprio Claude Code a cada resposta; no Codex, do registro da sessão. O que não
  foi medido aparece como "sem dado", nunca como zero. Janela que já zerou mostra a hora em que zerou,
  e não o percentual antigo. Pela API: `GET /api/v1/uso` (o agente que pergunta pela caixa recebe só o
  dele), `GET /api/uso` no painel do agente e `GET /api/agents/<id>/uso` no runner. Documento em
  `web/docs/USO-DA-ASSINATURA.md`.
- **"Precisa de você".** O menu ☰ e a fileira de avatares do celular mostram o estado de cada agente:
  trabalhando (pontinhos), terminou com resposta não lida (a bolinha de sempre) ou precisa de você
  (selo âmbar com "!"), quando ele pede permissão para usar uma ferramenta, faz uma pergunta de
  escolha ou perde o login. Pela API: `GET /api/v1/estados`. Documento em
  `web/docs/ESTADO-DOS-AGENTES.md`.
- **Aviso no celular** quando um agente precisa de você ou termina uma resposta. O aviso não sai
  quando você já está olhando aquela conversa, e sai no máximo um por agente a cada minuto. O aviso de
  "terminou" diz só "Respondeu na conversa", sem nada do texto, porque a tela bloqueada do celular não
  pede senha. Os dois
  tipos se ligam e desligam na tela de Lembretes. O aviso não aprova nada: para aprovar uma permissão
  é preciso abrir a conversa.
- **Marcar como não lida.** No menu ☰ (botão ⋯ ou toque longo no agente) e no cabeçalho da conversa.
  A marca fica até você abrir a conversa de novo; rolar a tela não a apaga.

- A voz agora lê a resposta inteira, não só o começo. O texto é limpo (tabela, código e link não viram
  fala), fatiado por parágrafo e frase, e a tela toca os pedaços em sequência, já preparando o próximo
  enquanto o atual toca. Parar de falar ou gravar um áudio novo interrompe a leitura toda. O aviso de
  "resposta cortada" saiu, e um texto de mais de 40 pedaços é recusado com o motivo.
- Com o modo de ouvir ligado, a mensagem segue ao agente com `voz="1"` no envelope, e ele responde curto, em
  frases faladas, sem tabela nem URL. O campo `voz: true` também vale para quem usa o `/send` por API.
- Cada fala do agente ganha um botão 🎧 (só com o modo de ouvir ligado) para ouvir de novo, sem reabrir o
  microfone.

- Fila de leitura em voz. Uma resposta nova do agente não derruba mais a que você está ouvindo: ela entra no
  fim da fila e toca depois, uma por vez. Enquanto você grava, nada toca; a que estava tocando pausa e, quando
  você envia ou cancela a gravação, ela continua (do começo, se tinha tocado menos de 20%, senão de onde
  parou), seguida das que chegaram nesse meio tempo. Cada balão mostra se está tocando agora ou na fila. Para
  pular, toque no 🎧 do balão que quer ouvir: ele toca e segue dali. Só as respostas normais do agente entram
  na fila sozinhas; as mensagens de rotina só tocam se você apertar o 🎧 delas.

### Como atualizar (regra de ação em massa)

Nesta versão há uma regra nova nas instruções dos agentes: nada de apagar ou mexer em muita coisa de uma vez
sem mostrar o número a você e esperar o seu sim. Os agentes que você já tem guardam o próprio `CLAUDE.md`, que
é seu e pode estar personalizado, então a atualização não o substitui. Peça ao Admin para levar a seção "Ação
destrutiva ou em massa: pergunte antes" do modelo novo (`templates/CLAUDE.md.tmpl`) para o `CLAUDE.md` de cada
agente, sem apagar o que você escreveu. Agentes criados depois da atualização já nascem com ela. O mesmo vale
para o `CLAUDE.md` e o `AGENTS.md` do Admin: a versão nova chega como `.novo`, e a seção entra no seu arquivo.

### Como atualizar (parecer antes de instalar)

A partir desta versão o `--ok-do-dono` só funciona depois de um parecer gravado. Se você já usa o Admin para
atualizar, nada muda na conversa: ele vai analisar, contar o que achou, e só então pedir o seu sim. Se você
roda o comando na mão, grave antes o parecer sobre a versão que vai instalar, com
`sudo dgclaw atualizar --parecer segura --commit <commit do DESTINO> --motivo "<uma frase>"`. Se o `CLAUDE.md` ou o `AGENTS.md` do Admin
estiverem personalizados, leve do `.novo` para o seu arquivo a parte "Atualizar o DG Claw", sem apagar o que
você escreveu, para o Admin saber fazer a análise.

### Como atualizar (voz)

Nesta versão há uma instrução nova para o seu agente saber quando você está ouvindo a resposta, e ela
precisa entrar nas instruções dele sem apagar o que você personalizou. Para isso, rode
`sudo dgclaw agente identidade <agente>` para cada agente que você já tem. No celular, feche e abra o app
uma vez para ele buscar os arquivos novos.

### Como atualizar (fila de voz)

Não há nada para rodar: é só a tela. No celular, feche e abra o app uma vez para ele buscar os arquivos novos
(ou recarregue a página no computador). Quem ainda não atualizou a parte de voz acima precisa fazer aquele
passo primeiro.

### Como atualizar (caixa de cofre)

1. **Peça ao Admin, no chat: "atualiza o DG Claw".** Isso traz a tela nova. Se o painel ainda mostrar o
   cartão antigo, reinicie-o de fora do chat com `sudo systemctl restart dgclaw-web`. No celular, feche e
   abra o app uma vez para ele buscar os arquivos novos.
2. **Para os agentes que você já tem**, rode `sudo dgclaw agente identidade <agente>` para cada um. Assim
   eles aprendem o aviso novo (`[cofre] NOME guardada (final 1a2b).`) e a peça `dv-cofre`, sem apagar o
   que você personalizou.

### Como atualizar (seu agente sempre livre para conversar)

Nesta versão os agentes ganham uma regra nova: trabalho demorado (montar uma apresentação, um site,
um relatório, uma pesquisa grande) vai para um card na aba Sessões, e o agente avisa você na conversa
quando terminar. Tarefa de poucos minutos ele passa para um ajudante em segundo plano. Assim ele
continua respondendo você enquanto trabalha.

1. **Peça ao Admin, no chat: "atualiza o DG Claw".** A atualização recria os agentes, e é nesse passo
   que a regra entra nas instruções de cada um, inclusive dos que você já tem. Nada do que você
   personalizou (`AGENT.md`, `CLAUDE.md`, memória) é tocado.
2. **Agente que estava desligado** só recebe a regra quando for ligado de novo. Se quiser aplicar sem
   esperar, rode `sudo dgclaw agente identidade <agente>`.

### Corrigido

- **O primeiro pedido de um card ficava parado na caixa de entrada.** A sessão do card nasce em modo
  `auto`, e na primeira vez o Claude Code mostrava um aviso sobre esse modo na frente da caixa. O texto
  do pedido ficava escrito ali, sem ninguém processar, até alguém dar Enter à mão (7 minutos, na aula de
  27/10). Agora o aviso já vem marcado como visto. Se ele aparecer mesmo assim, o agente não digita o
  pedido e o log diz o que fazer.
- **Reiniciar o Admin levava 90 segundos e derrubava o vigia do container do agente.** O container
  criado pelo Admin ficava pendurado no serviço dele, e cada reinício (inclusive o automático das
  atualizações de segurança do Ubuntu) esperava 90 segundos e encerrava à força o processo que cuida do
  container. Agora cada container sobe separado do serviço de quem o ligou.
- **Erros vermelhos falsos no log logo depois de instalar.** O painel subia antes de existir a lista de
  agentes e registrava três erros, que sumiam sozinhos. Agora ele só liga depois que a lista existe.
- **Avisos que não eram problema.** "Digitei 3 Enters e nenhum abriu turno" aparecia no `/compact`
  automático; "não achei o registro da sessão" aparecia
  para conversa recém-criada; e "agente fora do ar" se repetia a cada 30 segundos enquanto o agente só
  esperava o login. Os três agora só aparecem quando há algo de errado de verdade, e uma vez por estado.

- A foto do agente cadastrada por endereço (`https://...`) aparecia pela metade no iPhone, com o verde do
  avatar por baixo. A mesma foto de fora era pedida várias vezes por página. Agora o painel baixa a foto
  uma vez, guarda em `/var/lib/dgclaw/web/avatares/` e entrega do próprio endereço do painel
  (`/api/v1/agents/<agente>/avatar`), inteira e com cache de um ano. O cache se renova sozinho quando você
  troca o endereço da foto no cadastro. Enquanto a foto carrega, o círculo fica cinza claro em vez da cor
  do agente. Foto de SVG não é aceita (PNG, JPEG, WebP, GIF e AVIF até 5 MB); se o download falhar, a
  resposta e o log dizem o motivo.

### Alterado

- As sessões paralelas do agente (as do descritor e as criadas por `POST /api/sessoes`, inclusive a de
  bastidores) agora sobem sempre em modo `auto`, em vez de herdar o `bypassPermissions` da principal. O
  agente principal continua em `bypassPermissions`, que é obrigatório. Os pedidos de permissão das outras
  sessões aparecem na tela pelo cartão de permissão.
- Dependências atualizadas: pino 10 no canal do WhatsApp, express-rate-limit 8 no painel,
  TypeScript 7 no runner e as GitHub Actions do CI (checkout, setup-node e setup-python 7,
  upload-artifact 7, sbom-action 0.24.3).
- O Dependabot passa a abrir no máximo um PR por pasta por semana (toda segunda), juntando as
  versões minor e patch; as GitHub Actions vêm todas num PR só. As versões major continuam
  separadas, com no máximo três PRs abertos por pasta. A versão major do Express fica de fora: o
  Express 5 muda o roteamento e quebrou o CI do painel, e a migração vai ser uma tarefa própria.

### Como atualizar

Nada a configurar: atualize como de costume (`sudo dgclaw atualizar` ou peça ao Admin). Depois, no
celular, feche e abra o app uma vez para ele buscar os arquivos novos. A primeira vez que cada foto for
pedida demora um instante a mais, porque é quando o painel a baixa; as seguintes vêm na hora. Fotos que
você enviou pelo formulário de criar agente já saíam do painel e não mudam.

## [1.0.0] - 2026-10-19

A v1 troca o plugin do Claude Code por uma plataforma completa: um instalador, um painel web com
chat e agentes que rodam isolados em containers. É a primeira versão publicada com tag, e traz também a
versão instalada à vista (`dgclaw versao`), backup e restauração (`dgclaw backup` e `dgclaw restaurar`),
atualização que volta sozinha quando algo dá errado, aviso de versão nova e personalizações que
sobrevivem à atualização.

### Como atualizar

Para quem já tem o DG Claw instalado, na ordem:

1. **Peça ao Admin, no chat: "atualiza o DG Claw".** Ele faz a simulação, conta em palavras simples o
   que muda e só instala depois do seu ok. Pelo terminal, o caminho é `sudo dgclaw atualizar --simular`
   e, depois de ler o relatório, `sudo dgclaw atualizar --ok-do-dono --segundo-plano`. Se o seu DG Claw é
   anterior a esta versão (instalado até 19/10/2026), o comando que você tem ainda não conhece o
   `--ok-do-dono`: rode só `sudo dgclaw atualizar --segundo-plano`. A partir desta versão, toda
   atualização passa pelo seu ok.
2. **Reinicie os agentes.** O aviso de login expirado depende de uma mudança no runner (o processo que
   mantém cada agente vivo) e de um hook novo que ele grava a cada subida. Um agente com o runner antigo
   continua mudo quando o login do Claude morre. Reinicie cada um com
   `sudo dgclaw agente reiniciar <agente>` ou pelo botão "Reiniciar sessão" da conversa; a conversa
   continua de onde estava.
3. **Regrave a identidade dos agentes que você já tem.** Nesta versão eles aprendem a lidar com a
   mensagem falada que chega marcada como `[áudio transcrito]` (ela pode ter erro de transcrição). A
   instrução fica na parte que o próprio DG Claw mantém, e a atualização não regrava essa parte sozinha.
   Rode `sudo dgclaw agente identidade <agente>` para cada um. O comando não mexe no `CLAUDE.md`, no
   `AGENT.md` nem na memória que você personalizou; só refaz o texto de plataforma. Agentes criados
   depois desta versão já nascem com a instrução, e o Admin recebe a dele na reinstalação.
4. **Recarregue o app no celular.** A conversa ganhou arquivos novos; o app instalado busca a versão
   nova sozinho, mas se a conversa abrir com aviso de erro, feche e abra o app de novo.
5. **Se você personalizou o `CLAUDE.md` ou o `AGENTS.md` do Admin,** a atualização não troca o seu
   arquivo e grava o modelo novo ao lado, como `.novo`. Leve para o seu arquivo duas seções do `.novo`,
   sem apagar o que você escreveu: "Personalizar o programa do DG Claw" e o parágrafo do ok do dono na
   seção "Atualizar o DG Claw". Sem elas o Admin não segue o registro de personalizações nem pede o seu
   ok antes de atualizar.
6. **Se alguém mudou o programa direto em `/opt/dgclaw/app`,** nada se perde: antes de copiar o
   programa novo, o instalador guarda tudo o que foi mudado em
   `/opt/dgclaw/admin/personalizacoes-migracao/<data>/` e deixa um levantamento pendente. Depois de
   atualizar, o Admin roda `sudo dgclaw personalizacoes levantar`, conta a você o que achou, confirma
   cada mudança, reaplica na branch `personalizacoes`, registra em `/opt/dgclaw/admin/PERSONALIZACOES.md`
   e fecha com `sudo dgclaw personalizacoes concluir`. O passo a passo está no capítulo "Quem já tinha o
   DG Claw antes desta versão" do `docs/PERSONALIZAR.md`.

### Adicionado

- Versão instalada: o arquivo `VERSION` (1.0.0) é a fonte única, o instalador grava `DGCLAW_VERSAO` e
  `DGCLAW_COMMIT` no `dgclaw.env`, `dgclaw status` mostra `DG Claw 1.0.0 (commit ...)` na primeira linha e
  `dgclaw versao` (ou `--version`) imprime só isso. Um teste reprova se `VERSION`, `panel/package.json` e
  `runner/package.json` divergirem.
- `dgclaw backup [--sem-casas] [--simular]` e `dgclaw backup listar`: backup conferido e datado em
  `/var/backups/dgclaw/<data>-manual`, com manifesto que traz a versão e o commit instalados. Nunca apaga
  backup nenhum.
- `dgclaw restaurar <backup> [--simular] [--mesmo-assim]`: devolve configuração, dados e Admin de um backup,
  depois de guardar o estado de agora (`antes-de-restaurar`), parando e religando os agentes e reiniciando o
  Admin só no fim, solto do chat. Recusa backup de outra versão sem `--mesmo-assim`. Guia em `docs/BACKUP.md`.
- `lib/backup.sh` com os pontos de extensão `backup_caminhos_extras`, `backup_aplicar_retencao`,
  `depois_de_restaurar` e `depois_de_atualizar`, para edições que estendem o DG Claw.
- `dgclaw atualizar` agora volta sozinho ao backup quando o `install.sh` da versão nova falha ou a conferência
  de configuração reprova, explicando o que deu errado, o que foi desfeito e o que fazer. Agente que não sobe
  nunca faz voltar (o conserto é `dgclaw agente recriar <slug> --forcar`). `--sem-voltar-sozinho` desliga.
- Login do Claude que expira: quando a conta estava conectada e a credencial morre (token vencido e a renovação
  falhou), o agente passa a mostrar isso na hora em vez de ficar mudo. A conversa abre na frente o aviso "Seu login
  do Claude expirou", com os botões Reconectar conta, Reiniciar a sessão e Agora não. Depois do login o runner
  reinicia a MESMA sessão sozinho (a conversa não é trocada por uma nova) e o agente recebe um recado para
  responder o que ficou pendente. Enquanto o login está expirado, o envio de mensagem responde 409 com o código
  `LOGIN_EXPIRADO`, o texto digitado fica no campo, e o estado do agente traz `statusReason "runner:login-expirado"`
  e `loginExpiradoEm`. A foto de atividade ganhou o alerta `login_expirado`.
- Bolinha de mensagens não lidas por agente. Na fileira de avatares do celular e no seletor do menu, cada agente
  mostra quantas mensagens novas ele mandou desde a última vez que você viu a conversa dele (de 1 a 99, depois
  "99+"). O botão "trocar de agente" mostra o total e o ☰ ganha uma bolinha quando há algo novo em outro
  agente. A conversa em que você está nunca mostra bolinha, e ela só conta como lida quando você chega ao fim dela. Quem guarda o que já foi lido é o servidor, então o
  celular e o computador concordam. Ao atualizar, ninguém aparece com tudo aceso: cada agente começa zerado. Também
  existe como rota de API (`GET /api/v1/nao-lidas` e `POST /api/v1/agents/<agente>/lido`).
- **Mudança muito importante para quem personaliza o DG Claw.** O seu DG Claw vai ser personalizado por
  você e continuar sendo atualizado pelo Danilo. Para manter a estabilidade e preservar as suas
  alterações, daqui para frente toda personalização do programa (um botão novo, uma cor, um comportamento
  diferente) segue duas regras: o Admin lê antes o guia `docs/PERSONALIZAR.md`, que mostra a arquitetura
  em uma página e onde a mudança deve entrar, e anota cada personalização no registro
  `/opt/dgclaw/admin/PERSONALIZACOES.md` (data, o que você pediu, arquivos, por quê e como testar). Na hora
  de atualizar, o `dgclaw atualizar` confere esse registro contra a versão nova: se nada cruza, reaplica as
  suas personalizações por cima; se algo cruza, para antes de mexer e o Admin pergunta se pode ajustar.
  Quem já usava o DG Claw passa por uma migração na primeira atualização: o que tinha sido mudado direto
  no programa é guardado antes de a versão nova entrar, e o Admin levanta e registra tudo com você
  (`dgclaw personalizacoes levantar`).
- Antes de instalar uma versão nova, o `dgclaw atualizar` mostra o que muda: os commits, os itens novos do
  CHANGELOG e os pontos de atenção (instalador, firewall, credenciais, banco de dados, rotas do painel e os
  arquivos que você personalizou). O Admin lê, conta a você se vê algum risco para os seus arquivos, dados e
  personalizações, e só instala com o seu ok (`--ok-do-dono`).
- Botão "Reiniciar sessão" no menu da conversa: quando um agente trava, o dono confirma, o processo dele é
  refeito e a conversa continua de onde estava. Uma faixa no topo mostra "reiniciando", "de volta" ou o motivo
  da falha. Também existe como rota de API (`POST /api/v1/agents/<agente>/reiniciar`).
- Mensagem falada que vai direto, sem revisão (botão de microfone no envio direto e conversa contínua), chega ao
  agente marcada como `[áudio transcrito]`, para ele saber que pode haver erro de transcrição e deduzir pelo
  contexto. Na tela, o balão mostra só um 🎤 pequeno no rodapé. Texto que vai para o campo e é revisado não leva
  a marca. Os agentes e o Admin ganharam a instrução correspondente.
- Celular: uma fileira de avatares embaixo da barra de escrever troca de agente com o polegar. A conversa atual
  fica com um anel na cor do agente. A fileira some com o teclado aberto e quando só existe um agente.
- Mesa de tarefas: busca (sem diferenciar acento) e filtros por estado, agente, tipo e dia, com a contagem em
  cada opção e um botão "Limpar filtros". A escolha fica guardada no aparelho.
- Modo foco: quando tudo está ticado aparece "Tudo ticado 🎉" com o botão Concluir, que limpa a lista e esconde o
  foco. Recolhido ao lado da conversa, o foco vira uma pílula pequena, com animação (desligada para quem pede
  menos movimento no aparelho).
- Lista "trocar de agente" do menu mostra a hora da última mensagem de cada um (hora, "ontem" ou dia). A rota
  `GET /api/v1/agents` ganhou o campo `ultima_ts` (vazio quando não há conversa).
- Painel, aba Status: as "Pendências ativas" da memória de trabalho aparecem como lista, um item por linha, com o
  título de cada item em negrito e a nota de revisão em cinza acima. A API continua com `texto` e ganhou `itens` e
  `nota`.
- Regra do projeto: passo de atualização que o `dgclaw atualizar` não faz sozinho vai numa subseção
  "Como atualizar" do CHANGELOG, escrita para o dono, e o roteiro `docs/ATUALIZAR.md` passou a ler essas
  subseções antes de aplicar. Um teste (`tests/changelog`) reprova frase dirigida ao modelo.
- `dgclaw atualizar`: atualiza o DG Claw sem perder nada do dono. Faz backup datado em
  `/var/backups/dgclaw/`, baixa a versão nova (`git pull --ff-only`), roda o instalador, reconstrói a
  imagem, recria o container de cada agente (`dgclaw agente recriar`) mantendo casa, cofre e rotinas,
  confere que nenhuma linha de configuração, chave, token ou arquivo de identidade sumiu ou mudou e agenda
  o reinício do Admin por último. `--simular` mostra o que faria e `--voltar <backup>` desfaz. Roteiro do
  Admin em `docs/ATUALIZAR.md`. O instalador agora anota `DGCLAW_REPO` e `DGCLAW_COMMIT` no `dgclaw.env`,
  edita esse arquivo linha a linha e não sobrescreve mais um `CLAUDE.md` ou `AGENTS.md` do Admin que foi
  personalizado (grava o modelo novo ao lado, como `.novo`).
- Modo escondido (botão 👁 no cabeçalho da conversa): troca por asteriscos nomes, empresas, valores,
  e-mails, telefones, documentos e chaves de todas as mensagens da tela, para o dono mostrar a conversa numa
  aula sem expor cliente. Um filtro automático age na hora e um modelo (Claude Haiku com `ANTHROPIC_API_KEY`, ou
  `gpt-4.1-mini` com `OPENAI_API_KEY`) aponta o resto pela rota `POST /api/v1/sigilo`. Mensagem ainda não
  analisada aparece como "escondendo…", nunca crua. Guia em `docs/MODO-ESCONDIDO.md`.
- A aba Sessões do painel agora funciona sozinha em cada agente (modo local): cada card é uma sessão
  paralela do runner do próprio agente. Dá para ver o que cada uma faz, ler a conversa, aprovar ou negar
  pedidos de permissão (só com login; chave de API não decide), mandar recado, anexar arquivo, arquivar,
  apagar, retomar na mesma conversa ou numa conversa nova, renomear, dar estrela e fazer handoff. Os cards
  que o agente abre com o `dgclaw-card` aparecem ali também, e tudo tem rota de API com chave. Sem
  `DGCLAW_PANEL_SESSOES_URL` o painel usa o modo local; com ela, continua usando o DG Telegram.
- O limite de cards abertos ao mesmo tempo sobe de 3 para 8 nas instalações novas
  (`RUNNER_MAX_SESSOES_EXTRAS` na unidade do runner).
- Modo foco (backend): lista curta por agente que o agente monta e o dono tica na tela. Rotas
  `/api/v1/foco/<agente>` (lista, itens, eventos com cursor e `docs.md`), evento `foco` no stream da
  conversa, gancho `foco-hook` (`promptHooks` do `runner.json`) que avisa o agente dos tiques do dono no
  começo do turno, e a skill `foco`. Contrato em `web/docs/MODO-FOCO.md`.
- Mesa de tarefas (tela `/mesa`): o dono vê numa tela só o que cada agente está fazendo, o que travou e o
  que espera por ele, e também cria, responde, conclui e reabre tarefas. O agente mexe nela pelo comando
  `dgclaw-mesa`, e o que espera pelo dono chega como aviso no celular.
- Quadro de avisos entre agentes (tela `/avisos`): os agentes deixam recados curtos uns para os outros
  (decisões, preferências do dono, entregas, aprendizados) e o dono lê tudo numa tela. Guia em
  `docs/QUADRO-DE-AVISOS.md`.
- Lembretes que insistem (tela `/lembretes`): o agente agenda o lembrete, o painel avisa na conversa e no
  celular, com botões Feito e Adiar, e repete até o dono responder. Dá para ativar os avisos no aparelho.
- Comandos de barra na conversa: digitar `/` abre a lista de comandos (`/compact`, `/clear`, `/context`) e das
  skills do agente, para todos os agentes.
- Anexar qualquer arquivo na conversa: o balão mostra um cartão com o arquivo, e o agente abre zips com o
  `dgclaw-abrir-zip`. Subir arquivo na raiz da pasta do agente cria a pasta `arquivos/` se ela não existir.
- Lousa: o agente desenha gráficos, tabelas e esquemas interativos direto na conversa. Todo texto feito para
  copiar vem numa caixinha com botão Copiar.
- Skill `lista-rapida`: o agente responde com uma síntese leve e um visual na conversa.
- Campo de senha na conversa: quando o agente precisa de uma chave, a tela mostra um campo de senha que
  grava direto no cofre, sem a chave passar pelo chat.
- Menu único: a conversa é a tela principal e o menu da esquerda leva às outras páginas, que agora têm o
  mesmo cabeçalho. A conversa ganhou os botões Painel, Mesa e Lembretes no topo.
- Abas Skills e Rotinas no painel de cada agente. Em Rotinas, o botão editar abre a conversa com o pedido
  pronto, e lembrete de uma vez aparece com a data completa.
- Skills de fábrica no agente: slides, sites, vídeos, transcrição com Groq, Gemini e visuais. Elas já
  nascem em `~/.claude/skills` de cada agente.
- Primeiro agente pela conversa com o Admin: animação durante a criação e uma mensagem com os próximos passos.
- `dgclaw dominio`: troca o endereço do painel por um domínio próprio, com conferência do DNS. O Admin tem a
  skill `trocar-dominio` para fazer isso por conversa.
- Quando o agente compacta a conversa, ele mesmo avisa ("Tô compactando a conversa pra voltar mais leve") e
  avisa de novo quando volta. O histórico não mostra mais as linhas de "rodou:".
- Seção "Onde você está e o que você consegue fazer" no prompt de todo agente e do Admin: eles passam a saber
  em que máquina estão, o que enxergam e o que podem pedir ou fazer por conta própria.
- Modo monitor de cards: `dgclaw-card abrir --monitor` abre um card vigiado pelo `dgclaw-monitor`, um vigia
  sem modelo que confere o card de tempos em tempos e só chama o agente quando o critério de entregue aparece
  ou quando algo trava. Guia em `docs/MODO-MONITOR.md`.
- Aviso de novidades depois de atualizar: na primeira conversa depois que o DG Claw é atualizado, o agente (e
  o Admin) conta ao dono, em poucas linhas, o que veio de novo e dá para usar. Cada agente avisa uma vez só,
  e agente criado depois da atualização não recebe aviso do que já nasceu com ele. Guia em `docs/NOVIDADES.md`.
- Aviso de versão nova: quando sai uma atualização do DG Claw no GitHub oficial, o painel mostra uma faixa
  discreta ("Nova versão disponível", com o resumo do que mudou, "Instalar" e "Agora não") e o Admin conta
  ao dono, no chat, que saiu versão nova e pergunta se ele quer instalar (o resumo fica só na faixa). Nada é baixado nem instalado sem o ok do
  dono: o `dgclaw atualizar` continua manual. A checagem é uma leitura pública do GitHub a cada 6 horas, sem
  token e sem enviar dados da instalação. `dgclaw atualizar --checar` confere na hora,
  `dgclaw atualizar --aviso desligar` desliga e `dgclaw status` mostra a situação. Guia em
  `docs/AVISO-DE-ATUALIZACAO.md`.
- Primeiro acesso por link: o instalador não pede mais senha. No fim mostra o link do painel e um link
  de primeiro acesso, de uso único e válido por 30 minutos, onde a pessoa cadastra a senha no navegador
  e já entra no chat do Admin. A senha nunca aparece no terminal. `--senha-stdin` e a pergunta
  interativa continuam funcionando, `sudo dgclaw primeiro-acesso` gera um link novo e
  `sudo dgclaw senha` troca a senha.
- Instalador `install.sh`, que mostra cada etapa em português, pode ser executado de novo sem
  estragar nada e tem o modo `--ensaio`, que lista o que faria sem mudar a máquina.
- Endereço HTTPS automático pelo Caddy: o nome do servidor na Hostinger (`hstgr.cloud`) quando ele
  aponta para a máquina, ou um endereço `sslip.io` baseado no IP. Domínio próprio entra com
  `--dominio`.
- O Admin, um agente de sistema que cuida da máquina e cria os outros agentes por conversa.
- Agentes de trabalho em containers com podman, cada um com a própria casa de arquivos, o próprio
  cofre e sem acesso aos vizinhos nem ao servidor. A imagem traz Claude Code, Codex, Node 22, Bun,
  ffmpeg e Python.
- Comando `dgclaw` (`agente criar|listar|parar|iniciar|reiniciar|reparar|remover`, `imagem`,
  `senha`, `status`). O `remover` move a casa do agente para uma pasta de aposentados, sem apagar.
- DG Claw Web: painel com login, chat com os agentes e seletor de agentes.
- Runner próprio, que mantém a sessão do agente viva, agora dentro deste repositório e com
  autenticação por Bearer (`RUNNER_TOKEN_FILE`) nas chamadas HTTP e no WebSocket.
- Chaves de API do painel, guardadas só como hash, para operar o painel sem tela.
- Cofre de chaves por agente, também operável por API, com reinício do agente quando o cofre pede.
- Codex como provedor, ao lado do Claude, com catálogo de provedores e o cartão "Modelo e
  autenticação" no Status, com login assistido.
- Skills `criar-agente` (para o Admin) e `canais` (ligar o Telegram pelo chat).
- `scripts/teste-isolamento.sh`, que prova que o container do agente não alcança o host nem redes
  privadas.
- `docs/SEGURANCA.md`, com o modelo de ameaça, e `docs/RISCO-DE-BLOQUEIO-DE-CONTA.md`.

### Alterado

- O botão 🦞 Painel saiu do cabeçalho da conversa: o menu lateral já leva ao painel do agente.
- A versão instalada passou a ser a do arquivo `VERSION` (1.0.0), em vez de `v1-<commit>`; o commit continua
  anotado à parte em `DGCLAW_COMMIT`. O `runner` foi de 0.1.0 para 1.0.0, igual ao painel.
- `dgclaw atualizar` passou a desfazer sozinho quando o instalador novo ou a conferência de configuração
  falham (antes parava e pedia o `--voltar`). `--sem-voltar-sozinho` traz o comportamento antigo.
- O login do painel usa hash scrypt, sessão que vence, limite de tentativas e proteção contra CSRF.
- O token do Telegram não passa mais pelos argumentos do `curl`; vai pela entrada padrão.
- O Gmail do agente nasce só com leitura e rascunho; o envio é liberado a pedido do dono, com aviso.
- Compartilhar arquivos nasce sem comando de publicar; sem configuração, o erro diz o que configurar.
- O README e o INSTALL.md passam a descrever a instalação em servidor com o instalador.

### Corrigido

- O menu ☰ fechava só no ✕ e não ao tocar fora dele: um resto de marcação dentro da folha de estilo da conversa
  derrubava a regra do fundo escuro. Um teste novo impede que isso volte a acontecer.
- Aviso amarelo (por exemplo o da cota de voz) fechado no ✕ descansa 48 horas antes de voltar. Números diferentes
  na mesma frase (92% e 93%) contam como o mesmo aviso.
- A faixa "não respondeu em 3 minutos" saiu: a resposta chega sozinha quando o agente mandar, e a conversa
  continua escutando.
- Fundo verde da conversa fica parado no puxão elástico do iPhone, sem faixa branca no fim da rolagem.
- App instalado no iPhone: a faixa branca embaixo da tela some (o fundo da página usa a cor da barra).
- Se o app abrir com uma página antiga guardada, sem o módulo de mídias, a conversa continua funcionando e a aba
  de arquivos pede para recarregar, em vez de a tela ficar em branco.
- Foto aberta no visor: o gesto de ampliar com os dedos não seleciona mais a imagem nem abre o menu de segurar.
- Atualizar o DG Claw não apaga mais as chaves do `web.env`.
- O instalador escolhe o motor do Admin (Claude ou Codex) pelo login que existe, não pelo programa instalado.
- Campos de texto com 16px ou mais no celular: o app instalado não dá mais zoom ao tocar num campo.
- Ubuntu 26.04 passa com aviso, e os problemas da instalação ao vivo de 17/10 foram acertados.

### Segurança

- Só o Caddy fica aberto para a internet (portas 80 e 443); painel, runner e serviços internos
  escutam em `127.0.0.1`.
- Os containers dos agentes não alcançam o servidor.

## [0.2.1] - 2026-08-04

Última versão do DG Claw como plugin do Claude Code, com o assistente `/dgclaw:setup`, em modo
local (no computador da pessoa) ou servidor (numa VPS Linux). A v1 substitui esse formato pelo
instalador, e o plugin não faz parte desta publicação.

[1.0.0]: https://github.com/DGatoM/DG-Claw/releases/tag/v1.0.0

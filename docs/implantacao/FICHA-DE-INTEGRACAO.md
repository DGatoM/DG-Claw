# Ficha de integração do DG Claw

Este formulário reúne o que a equipe precisa para instalar o DG Claw na sua empresa. Leva uns 20 minutos para
preencher. Se algum dado não for seu, repasse a seção para a pessoa de TI ou para quem cuida do assunto.

Quando a ficha chega à equipe, a instalação é agendada. Quanto mais completa, mais rápida a instalação. A versão
para um formulário na web é [`templates/implantacao/ficha.json`](../../templates/implantacao/ficha.json), com os mesmos campos.

## Antes de começar: por que esta ficha nunca pede senha

**Não escreva senhas, tokens, chaves de API nem códigos de verificação em nenhum campo.** Por quê:

- Uma senha escrita num formulário fica guardada em e-mail, planilha ou conversa, e qualquer pessoa que tenha acesso a esse lugar passa a ter acesso ao seu servidor.
- Não precisamos dela. A equipe entra no servidor por **chave pública** (uma linha de texto que só abre a porta do servidor e não serve em nenhum outro lugar).
- As credenciais dos seus sistemas (WhatsApp, CRM, ERP) entram numa **caixa de cofre** do próprio DG Claw, que guarda o valor sem ele passar pela conversa.
- Se uma senha ou chave escapar para um lugar que não devia, a regra é revogar e gerar outra.

Detalhes de cada sistema estão em [os guias de integração](integracoes/README.md), e os requisitos do servidor em
[REQUISITOS-SERVIDOR.md](REQUISITOS-SERVIDOR.md).

Cada campo tem um quadro **Como achar este dado**, escrito para quem não é da área de tecnologia.

## 1. Empresa e contato técnico

Os dados da empresa e a pessoa com quem a equipe fala durante a instalação.

### Nome da empresa

*texto curto, obrigatório*

**Como achar este dado:** É o nome que aparece no seu cartão de visita, na fachada ou na nota fiscal.

### Site da empresa

*endereço de site, opcional*

**Como achar este dado:** O endereço do site, se tiver (por exemplo exemplo.com.br). Pode deixar em branco.

### Nome da pessoa de contato

*texto curto, obrigatório*

**Como achar este dado:** A pessoa que vai acompanhar a instalação e que a nossa equipe pode chamar quando precisar. Pode ser o dono ou alguém do TI.

### Função dessa pessoa

*texto curto, obrigatório*

**Como achar este dado:** Por exemplo: dono, gerente, responsável de TI, prestador de TI.

### E-mail do contato

*e-mail, obrigatório*

**Como achar este dado:** O e-mail que essa pessoa lê todo dia. É por ele que combinamos o horário da reunião.

### Telefone ou WhatsApp do contato

*telefone, obrigatório*

**Como achar este dado:** Com DDD. Usamos só para avisar na hora da reunião, nunca para mandar propaganda.

### Melhor horário para a reunião de instalação

*texto curto, opcional*

**Como achar este dado:** Dê duas ou três opções de dia e hora. A instalação leva cerca de uma hora.

## 2. Situação do servidor

O servidor é o computador na internet onde o DG Claw vai funcionar. Pode ser alugado (uma VPS) ou ser uma máquina da própria empresa.

### A empresa já tem um servidor para o DG Claw?

*escolha uma opção, obrigatório*

- [ ] Ainda não tem (vou contratar)
- [ ] Tem, alugado (VPS)
- [ ] Tem, máquina da própria empresa

**Como achar este dado:** Responda 'tem' se alguém já contratou ou separou uma máquina para isso. Responda 'nao_tem' se ainda vai contratar. Se não sabe, pergunte ao responsável de TI ou a quem paga as contas de tecnologia da empresa.

### Onde o servidor está

*texto curto, opcional* (só se o servidor já existe)

**Como achar este dado:** O nome da empresa que aluga o servidor (por exemplo Hostinger, Contabo, AWS) ou a palavra 'interno' se a máquina fica dentro da empresa. Aparece na fatura mensal da hospedagem.

### Endereço do servidor (IP ou nome)

*texto curto, opcional* (só se o servidor já existe)

**Como achar este dado:** Na Hostinger: entre no painel, abra 'VPS', clique no servidor e procure 'Endereço IP' na tela principal. É uma sequência de quatro números separados por ponto, como 203.0.113.10. Em máquina interna, peça ao TI o IP ou o nome da máquina.

### Sistema operacional e versão

*texto curto, opcional* (só se o servidor já existe)

**Como achar este dado:** Na Hostinger, o sistema aparece na tela do servidor, ao lado do nome. Quem tem acesso ao servidor pode digitar o comando lsb_release -a e copiar a linha 'Description'. O que precisamos é Ubuntu 24.04 ou 22.04.

### Usuário com acesso de administrador (root ou sudo)

*texto curto, opcional* (só se o servidor já existe)

**Como achar este dado:** É o nome do usuário que consegue instalar programas no servidor. Na Hostinger costuma ser 'root'. Em máquina interna, peça ao TI. Importante: esse usuário precisa conseguir rodar comandos de administrador sem pedir aprovação de outra pessoa a cada comando.

### O administrador consegue rodar comandos sem depender de aprovação a cada um?

*sim ou não, opcional* (só se o servidor já existe)

**Como achar este dado:** Pergunte ao TI: 'quem tem sudo roda comando direto, ou cada comando precisa da sua aprovação?'. Se precisar de aprovação, avise: a instalação fica bem mais lenta.

### O servidor tem IP público (acessível pela internet)?

*escolha uma opção, opcional* (só se o servidor já existe)

- [ ] Sim
- [ ] Não (atrás de roteador ou firewall)
- [ ] Não sei

**Como achar este dado:** Servidor alugado em VPS sempre tem. Máquina dentro da empresa, atrás do roteador, quase nunca tem. Se não souber, responda 'não sei': o TI confirma. Sem IP público usamos um túnel da Cloudflare.

### Memória e espaço livre em disco

*texto curto, opcional* (só se o servidor já existe)

**Como achar este dado:** Na Hostinger, o plano mostra a memória (por exemplo 8 GB). Quem tem acesso ao servidor digita free -h (memória) e df -h / (disco). Precisamos de 2 GB de memória para cada agente e 15 GB livres.

### A saída para a internet (porta 443) está liberada?

*escolha uma opção, opcional* (só se o servidor já existe)

- [ ] Sim
- [ ] Não, há bloqueios
- [ ] Não sei

**Como achar este dado:** Pergunte ao TI: 'o servidor consegue abrir github.com e falar com os serviços de IA?'. Se a empresa usa firewall que bloqueia sites, isso trava a instalação.

### Já existem outros sites, nginx, docker, podman ou VPN neste servidor?

*texto curto, opcional* (só se o servidor já existe)

**Como achar este dado:** Pergunte ao TI. Se for um servidor novo, só para o DG Claw, responda 'nenhum'. Se houver, liste quais, porque podem usar as mesmas portas que o painel.

### Como damos acesso à equipe?

*escolha uma opção, obrigatório*

- [ ] Vou colar a chave da equipe na criação do servidor
- [ ] O TI vai colocar a chave da equipe no servidor
- [ ] Preciso de ajuda para isso

**Como achar este dado:** A equipe entra no servidor por uma chave SSH pública, nunca por senha. Se o servidor ainda não existe, cole a chave da equipe NA CRIAÇÃO (a Hostinger não aplica a chave colada depois). Se já existe, o TI coloca a chave no usuário administrativo. Nunca escreva a senha do servidor neste formulário.

## 3. Endereço do painel (domínio)

O endereço que vocês vão digitar no navegador para abrir o painel do DG Claw.

### Endereço desejado para o painel

*texto curto, opcional*

**Como achar este dado:** Por exemplo painel.exemplo.com.br, usando o domínio que a empresa já tem. Em branco, a equipe usa um endereço provisório gratuito. O domínio aparece na fatura do registro (Registro.br, GoDaddy, Hostinger) ou no site da empresa.

### Quem gerencia o domínio

*texto curto, opcional*

**Como achar este dado:** O nome da pessoa ou da empresa que consegue criar um apontamento de DNS (um 'registro A'). Costuma ser o TI, o prestador do site ou quem registrou o domínio. A equipe passa o dado exato do apontamento depois.

## 4. Pessoas que vão usar

Cada pessoa recebe o próprio agente, com o próprio login. Preencha uma linha para cada uma.

### Pessoas que vão usar o DG Claw

*uma linha por pessoa, obrigatório*

**Como achar este dado:** Adicione uma linha por pessoa. Comece pelo dono ou pela pessoa que vai usar mais.

Para cada pessoa, preencha:

#### Nome

*texto curto, obrigatório*

**Como achar este dado:** Nome como a pessoa é chamada no dia a dia.

#### Função na empresa

*texto curto, obrigatório*

**Como achar este dado:** Por exemplo: atendimento, financeiro, comercial, direção.

#### E-mail de login

*e-mail, obrigatório*

**Como achar este dado:** O e-mail que a pessoa lê todo dia. Ele vira o login dela no painel, e o convite chega nele.

#### Plano de IA que ela tem

*escolha uma opção, obrigatório*

- [ ] Claude (Pro ou Max)
- [ ] ChatGPT (Plus, Pro ou Team)
- [ ] Ainda não tem

**Como achar este dado:** O agente trabalha com a assinatura de IA da própria pessoa. Pergunte a ela se paga o Claude (claude.ai) ou o ChatGPT. Se paga os dois, escolha o que prefere usar. Quem não tem nenhum precisa contratar um antes da reunião.

#### Quem paga essa assinatura

*escolha uma opção, obrigatório*

- [ ] A empresa
- [ ] A própria pessoa

**Como achar este dado:** Diga se a empresa paga ou se a própria pessoa paga. Isso decide em nome de quem a conta é aberta.

## 5. Integrações desejadas

Os sistemas que o agente deve usar. Marque os que se aplicam. Depois, cada um tem um guia curto de como o cliente nos libera o acesso.

### Quais sistemas o agente deve acessar

*marque todas as que se aplicam, obrigatório*

- [ ] WhatsApp
- [ ] Gmail e Google Workspace (e-mail, agenda, Drive)
- [ ] Instagram e Facebook
- [ ] CRM (cadastro e funil de clientes)
- [ ] ERP ou sistema financeiro
- [ ] Banco de dados
- [ ] Sistema próprio do setor
- [ ] Outro

**Como achar este dado:** Marque todos os que a empresa usa no dia a dia e que o agente deveria enxergar ou operar. Na dúvida, marque: é melhor decidirmos juntos na reunião.

### Nome do CRM, do ERP e do sistema do setor

*texto livre, opcional*

**Como achar este dado:** Escreva o nome de cada programa, como aparece na tela de login ou na fatura (por exemplo Kommo, Omie). Se não sabe o nome, escreva para que serve ('o sistema onde lançamos as vendas').

### Quem é administrador de cada sistema

*texto livre, opcional*

**Como achar este dado:** Para gerar o acesso, alguém com perfil de administrador precisa entrar no sistema. Escreva o nome da pessoa ao lado de cada sistema. Em muitos sistemas, o perfil aparece em Configurações > Usuários.

### O sistema do setor oferece integração (API)?

*escolha uma opção, opcional*

- [ ] Sim
- [ ] Não
- [ ] Não sei

**Como achar este dado:** Pergunte ao fornecedor ou procure no site dele por 'API', 'integração' ou 'desenvolvedores'. Se não achar, responda 'não sei': nós ajudamos a perguntar ao fornecedor.

### O número de WhatsApp para o agente já está pronto?

*escolha uma opção, opcional*

- [ ] Sim, número e aparelho prontos
- [ ] Ainda não

**Como achar este dado:** Precisa ser um número próprio, com chip ativo, de preferência separado do número pessoal do dono, e o aparelho com o WhatsApp instalado precisa estar à mão no dia da reunião.

## 6. Processos que querem automatizar

O que a equipe faz repetidamente e gostaria de passar para o agente.

### Descreva os processos

*texto livre, opcional*

**Como achar este dado:** Uma lista simples, com uma linha por processo. Por exemplo: 'confirmar consultas do dia seguinte', 'cobrar clientes em atraso', 'responder dúvidas frequentes'. Não precisa explicar tudo agora: na reunião pedimos a gravação de tela do processo.

### Quantas vezes por semana, e com quantas pessoas ou itens

*texto curto, opcional*

**Como achar este dado:** Uma estimativa serve. Por exemplo: 'todo dia, cerca de 30 clientes'. Esse número ajuda a decidir como testar com segurança.

### O que o agente nunca deve fazer sozinho

*texto livre, opcional*

**Como achar este dado:** Coisas que precisam sempre de uma pessoa decidir. Por exemplo: apagar cadastro, mandar mensagem em massa, mexer em pagamento.

## Quando terminar

Mande a ficha preenchida para a equipe do DG Claw pelo canal combinado. Nós conferimos e respondemos com o horário da
instalação. Se algum dado travar (você não sabe a versão do sistema, o TI ainda não respondeu), mande a ficha mesmo
assim e diga o que falta: completamos juntos na reunião.

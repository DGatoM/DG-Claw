# Plano: implantação do DG Claw em cliente, ponta a ponta

Escrito em 04/12/2026, a partir do pedido do dono do projeto: o DG Claw passa a ser instalado em
todo cliente, e a implantação tem que ser o mais automática possível e documentada. Este documento
é o norte do trabalho. O playbook que a equipe segue fica em [IMPLANTACAO.md](IMPLANTACAO.md).

## O problema

Cada instalação até aqui foi feita à mão, com o que a pessoa lembrava. O resultado, medido nas
instalações reais de novembro e dezembro de 2026:

- **Nenhum cliente recebeu a correção da Tela** (queda a cada minuto, #183). Todos estavam numa
  branch local `personalizacoes` com correções feitas no próprio servidor. Quando a versão nova
  mexe no mesmo arquivo, o `dgclaw atualizar` para de propósito, e o cliente fica para trás.
- **Primeiro acesso com faixa de atualização e alerta vermelho**, porque o clone usado era velho
  (corrigido no #188) e a ronda de segurança abria a janela de risco numa instalação recém-feita
  (#185 e #192).
- **Sistema operacional e rede errados**: Ubuntu 26.04 (o padrão de fábrica da Hostinger, não
  testado), chave SSH anexada depois da criação da VPS (a Hostinger não a aplica), servidor
  próprio atrás de NAT sem HTTPS, DNS da rede local bloqueado pela cerca dos containers, `sudo`
  só com a senha do TI do cliente.
- **Integrações descobertas na hora**: chave de API que venceu e quebrou a rotina das 8h, token
  colado no chat que precisou ser revogado, sistema do cliente sem API descoberto depois da
  proposta, número de WhatsApp que não estava pronto na reunião.
- **Agente criado sem login da IA** aparece como "com erro" para o cliente.
- **Nenhuma lista única de clientes** e nenhum jeito de atualizar vários de uma vez.
- **Ninguém da equipe vê o uso**: só sabemos que um agente travou quando o cliente reclama.

## O que entra

| Etapa | Entrega | Onde |
| --- | --- | --- |
| 1. Infraestrutura | requisitos para quem contrata VPS e para quem tem servidor próprio; ficha de integração com "onde achar cada dado" | `docs/implantacao/` |
| 2. Instalação | roteiro da instalação na versão mais nova, com o Admin e o agente principal; verificação de primeiro acesso limpo (sem faixa, sem alerta, agentes respondendo) | `docs/IMPLANTACAO.md`, `dgclaw implantacao verificar` |
| 2. Atualização | atualizar um cliente ou todos, com verificação depois | `scripts/frota/` (programa genérico; a lista de clientes fica fora do Git) |
| 3. Integrações | guia por sistema com dois caminhos (o cliente faz sozinho e cola na caixa do cofre; ou a extensão do Claude no navegador com um prompt pronto, que proíbe qualquer mudança destrutiva) e o último recurso pela Tela | `docs/implantacao/integracoes/` |
| 4. Agentes por usuário | criar o agente de cada pessoa com o login dela e o motor escolhido (Claude ou ChatGPT), e conferir que cada um responde | `dgclaw pessoa` |
| 5. Integrações por função | tela e API "Equipe": quem é cada pessoa, a função, o agente, as integrações que a função pede e o estado de cada uma; o roteiro de funcionário novo | `web/` (tela e `/api/v1/equipe`) |
| 6. Automação dos processos | roteiro do levantamento e da entrega das rotinas | `docs/IMPLANTACAO.md` |
| 7. Vigias | o vigia externo, o reinício e o backup são do nível 1 de manutenção (outro projeto, citado aqui); o relatório noturno de uso sem dados pessoais é deste | `dgclaw relatorio-noturno` |

## O que fica de fora

- **Dados de cliente no repositório.** O DG Claw é público. Nome, host, IP, contato e chave de
  cliente ficam na pasta privada da equipe. Os programas daqui leem uma lista que a pessoa guarda
  fora do Git.
- **Vigia externo, reinício automático pela API do provedor, backup por hora e trava de memória.**
  São do nível 1 de manutenção, que vira `dgclaw manutencao` depois do piloto. Este plano só os cita
  no playbook.
- **Atualizar os clientes de verdade.** As ferramentas ficam prontas e testadas; rodar em
  produção é decisão do dono, cliente a cliente.
- **Hierarquia entre colaboradores** (o gestor vendo o agente da equipe). Cada colaborador continua
  com um agente só.
- **Automatizar o processo de um cliente específico.** A etapa 6 é roteiro, porque cada processo
  é diferente.

## As decisões

1. **Programa público, dado privado.** O `dgclaw-frota` e o relatório noturno são genéricos e úteis
   a qualquer pessoa que implanta o DG Claw (inclusive alunos que atendem clientes). A lista de
   clientes, o destino do relatório e as chaves de cada um ficam em arquivo local, fora do Git.
2. **O relatório noturno roda dentro do servidor do cliente e só sai com números.** Ele lê as
   conversas ali mesmo e manda agregados: quantas mensagens, quantos erros, quantas promessas sem
   entrega, quanto tempo esperando. Nenhum trecho de conversa, nome de paciente, telefone ou e-mail
   sai da máquina. Lê o Claude e o Codex.
3. **Verificar que o agente responde sem sujar a conversa.** A prova é um card descartável com uma
   pergunta fixa, arquivado depois, e não uma mensagem na conversa principal da pessoa.
4. **Correção feita num cliente vira PR na `main`.** Personalização local fica só para o que é
   daquele cliente. É o que mantém a atualização trivial.
5. **Atualização verificada pelo diagnóstico remoto**, a chave só de leitura que o produto já
   tem, e não por SSH com root depois.

## O que eu supus e ninguém me disse

| Suposição | O que muda se estiver errada |
| --- | --- |
| A ficha de integração é preenchida num formulário web nosso, e chega à Isa como aviso com o arquivo, tratado como dado não confiável | Se preferirem Google Forms, o formulário vira só o texto da ficha e a recepção muda |
| O relatório noturno pode citar o nome do agente (o slug), mas nunca o conteúdo | Se o nome do agente também for dado pessoal, troca-se por um apelido fixo por servidor |
| "Frustração" se mede por sinais fechados (repetição do mesmo pedido, palavras de reclamação numa lista curta, pedido de parar), sem modelo de IA lendo o texto | Com IA, o relatório fica mais fino, mas o conteúdo passaria por um modelo; fica para uma versão seguinte, com ok do dono |
| A ficha nunca pede senha. O acesso é pela chave pública colada na criação da VPS ou pelo `dgclaw suporte ligar` | Cliente que só consegue mandar senha segue o caminho alternativo do PROJETO-DE-CLIENTE.md |

## Roteiro

Cada fase é um PR, com teste, revisão adversarial do Codex e revisão de credenciais. Nenhum merge
sem o ok do dono.

### Fase 1: o playbook e os guias

- **Objetivo:** `docs/IMPLANTACAO.md`, requisitos do servidor, ficha de integração e os guias de
  integração com os prompts da extensão.
- **Pronta quando:** uma pessoa da equipe que nunca instalou consegue seguir do zero até a entrega
  sem perguntar nada; cada guia tem os dois caminhos e o prompt com as proibições.
- **Pare e valide:** o dono abre a ficha e um guia (o do WhatsApp) e diz se o cliente entenderia
  sozinho.

### Fase 2: instalação limpa e atualização da frota

- **Objetivo:** `dgclaw implantacao verificar` (primeiro acesso sem faixa, sem alerta, agentes
  respondendo) e `dgclaw-frota atualizar <cliente>|--todos` com verificação depois.
- **Pronta quando:** numa VPS de teste, instalação nova passa no `verificar`; o `dgclaw-frota`
  roda em modo ensaio na lista real e diz, por cliente, o que faria e o que o impede.
- **Pare e valide:** o dono escolhe um cliente e autoriza a primeira atualização de verdade.

### Fase 3: agentes por pessoa e integrações por função

- **Objetivo:** `dgclaw pessoa criar` (agente, login, motor e prova de resposta num passo) e a tela
  Equipe com a API.
- **Pronta quando:** criar uma pessoa nova leva um comando ou um formulário, e a tela mostra o que
  falta conectar para ela trabalhar.
- **Pare e valide:** o dono cria um funcionário de mentira pela tela, no celular, e diz se
  entendeu sem ajuda.

### Fase 4: relatório noturno

- **Objetivo:** `dgclaw relatorio-noturno` com timer, nos dois motores, enviando só números para
  o destino configurado.
- **Pronta quando:** numa instalação de teste com conversas sintéticas, o relatório aponta o
  agente que travou e a promessa sem entrega, e nenhum texto da conversa aparece no que sai.
- **Pare e valide:** o dono lê o primeiro relatório de verdade e diz se dá para dar suporte com ele.

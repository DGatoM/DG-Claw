# Implantação do DG Claw em um cliente: o playbook

Este roteiro é para a equipe que instala o DG Claw na empresa de um cliente e deixa tudo funcionando:
servidor, painel, agentes, integrações e rotinas. Ele junta, na ordem certa, o que está espalhado em outros
documentos. O porquê do projeto está em [PLANO-IMPLANTACAO.md](PLANO-IMPLANTACAO.md).

Ele serve para quem nunca instalou: cada etapa diz o que pedir ao cliente, o que fazer, o
que conferir antes de seguir e o que já deu errado em instalações reais.

**Regra que vale para todas as etapas:** o DG Claw é um repositório público. Nome de cliente, endereço do
servidor, e-mail, telefone, chave e token nunca entram no repositório, nem em exemplo de documento. Os dados de
cada cliente ficam na pasta privada da equipe.

## Visão geral

| Etapa | Em uma frase |
| --- | --- |
| 1. Infraestrutura | descobrir se o cliente tem servidor e mandar a ficha de integração |
| 2. Instalação | instalar na versão mais nova, criar o agente principal e entregar com o primeiro acesso limpo |
| 3. Integrações | conectar os sistemas do cliente, com a credencial entrando só pela caixa do cofre |
| 4. Agentes por usuário | um agente para cada pessoa, com o login da IA dela e a prova de que responde |
| 5. Integrações por função | cada pessoa recebe as integrações que a função dela pede |
| 6. Automação dos processos | levantar um processo do cliente e transformá-lo em rotina |
| 7. Vigias e manutenção | vigias que avisam antes de o cliente reclamar |

Os comandos marcados como "(chega na fase 2/3/4)" ainda não existem. Eles estão previstos em
[PLANO-IMPLANTACAO.md](PLANO-IMPLANTACAO.md), e enquanto não chegam o passo se faz à mão, como descrito.

## Etapa 1: Infraestrutura

**Objetivo:** saber onde o DG Claw vai rodar e ter, em mãos, os dados para instalar sem ficar perguntando.

**O que pedir ao cliente**

- A [ficha de integração](implantacao/FICHA-DE-INTEGRACAO.md) preenchida. Ela já traz, em cada campo, "como achar
  este dado" em linguagem de quem não é da área técnica.
- Se o cliente tem servidor próprio: o contato da pessoa de TI que vai ajudar na reunião.

**Passo a passo**

1. Pergunte ao cliente qual é a situação: **sem servidor** ou **com servidor próprio**.
2. **Sem servidor:** o cliente contrata a VPS na Hostinger, seguindo a parte "Sem servidor" de
   [REQUISITOS-SERVIDOR.md](implantacao/REQUISITOS-SERVIDOR.md). Dois cuidados decidem se a instalação sai limpa:
   escolher o Ubuntu 24.04 (e não o 26.04 que vem de fábrica) e colar a nossa chave SSH pública **na criação** da VPS.
3. **Com servidor próprio:** mande a parte "Servidor próprio" do mesmo documento para o TI do cliente conferir.
   Ele devolve as respostas na ficha.
4. Mande a ficha ao cliente. Ela chega à equipe e dispara a instalação: sem a ficha completa, a etapa 2 não começa.
5. Confira a ficha antes de agendar: o sistema operacional, o acesso por chave, o domínio, as pessoas que vão usar e as
   integrações desejadas.

**Pronto quando**

- [ ] A ficha chegou e não tem campo obrigatório vazio.
- [ ] O servidor tem Ubuntu 24.04 (ou 22.04), 2 GB de memória por agente previsto e 15 GB livres.
- [ ] Conseguimos entrar no servidor por chave SSH (sem senha de root passando por chat, e-mail ou grupo).
- [ ] Servidor próprio: o TI confirmou saída para a internet em 443, `sudo` sem depender de uma pessoa para cada
      comando e, se há NAT sem IP público, a decisão de usar o túnel da Cloudflare.

**Armadilhas**

- O Ubuntu 26.04 é o padrão de fábrica da Hostinger e não foi testado a fundo. Reinstalar depois apaga tudo o que
  já estava na VPS.
- Chave SSH anexada à VPS **depois** de criada não entra no `authorized_keys`. A chave tem que ser colada na criação
  ou na recriação.
- Servidor atrás de NAT, sem IP público, não consegue o HTTPS automático. Precisa do túnel da Cloudflare
  (`--atras-de-tunel` no instalador).
- Em rede de empresa, o DNS interno pode ser bloqueado pela cerca de rede dos containers. O agente fica sem
  resolver nomes. Veja o item de DNS em [REQUISITOS-SERVIDOR.md](implantacao/REQUISITOS-SERVIDOR.md).
- Cliente que manda a senha de root por mensagem: recuse e peça a chave. A ficha nunca pede senha.

## Etapa 2: Instalação

**Objetivo:** DG Claw instalado na versão mais nova da `main`, com o Admin e o agente principal do cliente,
dois logins entregues e o primeiro acesso limpo.

**O que pedir ao cliente**

- Um horário de 1 hora com a pessoa que vai usar o agente principal (para o login da IA).
- A conta da IA dessa pessoa (Claude ou ChatGPT) pronta para entrar.

**Passo a passo**

1. **Instale sempre a versão mais nova da `main`, num clone novo em `/root/DG-Claw`.** O clone é feito na hora, no
   servidor do cliente. Nunca reaproveite um clone existente com `git pull` (nem um clone antigo guardado na máquina da
   equipe): ele pode estar em outra branch ou ter um `install.sh` alterado, e o instalador roda como root. Esse clone
   em `/root/DG-Claw` fica no servidor e é o que as atualizações usam depois. Passe antes para uma sessão
   administrativa (`sudo -i`), porque o usuário nominal do TI normalmente não escreve em `/root`. O procedimento
   completo está no [INSTALL.md](../INSTALL.md):

   ```bash
   sudo -i
   ```

   ```bash
   (
   set -e
   [ ! -e /root/DG-Claw ] || { echo "/root/DG-Claw já existe. Pare e veja com a equipe."; exit 1; }
   read -r -p "Usuário do painel: " usuario
   [[ "$usuario" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || { echo "usuário inválido"; exit 1; }
   read -r -p "Modo (padrao, tunel ou proxy): " modo
   [[ "$modo" =~ ^(padrao|tunel|proxy)$ ]] || { echo "modo inválido"; exit 1; }
   read -r -p "Domínio do painel (vazio só no modo padrao): " dominio
   if [ -n "$dominio" ]; then
     [[ "$dominio" =~ ^[a-z0-9.-]+$ ]] || { echo "domínio inválido"; exit 1; }
   elif [ "$modo" != padrao ]; then
     echo "Nos modos tunel e proxy o domínio é obrigatório."; exit 1
   fi
   git clone https://github.com/DGatoM/DG-Claw /root/DG-Claw
   cd /root/DG-Claw
   oficial=$(git ls-remote https://github.com/DGatoM/DG-Claw refs/heads/main | cut -f1)
   [ "$(git rev-parse HEAD)" = "$oficial" ] || { echo "O commit baixado não é o da main oficial. Pare."; exit 1; }
   args=(--usuario "$usuario" --com-imagem)
   [ -z "$dominio" ] || args+=(--dominio "$dominio")
   [ "$modo" != tunel ] || args+=(--atras-de-tunel)
   [ "$modo" != proxy ] || args+=(--proxy-existente)
   ./install.sh "${args[@]}"
   )
   ```

   Os valores são lidos como dados e validados, nunca colados no comando. O `set -e` (dentro dos parênteses, para não
   fechar a sua sessão) faz o bloco parar no primeiro erro, e a pasta que já existe interrompe tudo antes de
   qualquer clone. Com o domínio vazio, o modo padrão usa o endereço provisório gratuito do instalador. O modo `tunel` é
   para o servidor sem IP público (ver a etapa 1) e o `proxy` para o servidor que já tem nginx, Caddy ou túnel nas
   portas 80 e 443; nos dois o domínio é obrigatório.
   Antes do comando real, o `--ensaio` mostra o que seria feito.
2. **Crie o agente principal** pelo Admin: no card do Admin, **Quero criar meu primeiro agente**. O contrato do
   fluxo está em [PRIMEIRO-AGENTE.md](../web/docs/PRIMEIRO-AGENTE.md).
3. **Faça o login da IA do agente na própria entrega.** Painel do agente, aba Status, **Entrar com a assinatura**.
   Agente sem login aparece com erro para o cliente.
4. **Prepare os dois logins do cliente:**
   - **O colaborador**, que cai só no agente dele. Leia os valores como dados, sem colar texto da ficha no comando:

     ```bash
     (
     read -r -p "Agente (nome curto): " agente
     [[ "$agente" =~ ^[a-z0-9][a-z0-9-]{1,30}$ ]] || { echo "nome curto inválido"; exit 1; }
     read -r -p "E-mail de login: " email
     [[ "$email" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$ ]] || { echo "e-mail inválido"; exit 1; }
     read -r -p "Nome da pessoa: " nome
     sudo dgclaw colaborador criar "$agente" "$email" --nome "$nome"
     )
     ```

     O comando imprime o texto do convite, com o link, o login e uma senha temporária que vale 7 dias. Veja
     [COLABORADORES.md](../web/docs/COLABORADORES.md).
   - **O do dono**, que abre o painel inteiro, Admin incluído: é o usuário criado na instalação, com a senha
     cadastrada pelo link de primeiro acesso (`sudo dgclaw primeiro-acesso` gera outro se o link expirou). Na
     entrega, o próprio cliente troca a senha com `sudo dgclaw senha trocar`.
5. **Diagnóstico remoto: só com a autorização expressa do dono.** A chave de diagnóstico da equipe não é criada por
   padrão. Se o dono autorizou, crie e guarde a chave com a equipe:

   ```bash
   sudo dgclaw chave-api criar --escopo diagnostico --nome "Suporte"
   ```

   O token aparece uma única vez. A chave só lê o estado de saúde (versão instalada, agentes e canais; veja
   [DIAGNOSTICO-REMOTO.md](../web/docs/DIAGNOSTICO-REMOTO.md)), mas continua válida depois de desligar o suporte SSH.
   Anote o id. Na entrega, rode `sudo dgclaw chave-api listar` e revogue as chaves provisórias com
   `sudo dgclaw chave-api revogar <id>`, como pede [ENTREGA-CLIENTE.md](ENTREGA-CLIENTE.md); só fica a que o dono
   autorizou manter.
6. **Rode o smoke de entrega** e resolva o que ele acusar, conforme [ENTREGA-CLIENTE.md](ENTREGA-CLIENTE.md):

   ```bash
   sudo bash /opt/dgclaw/app/scripts/smoke-entrega.sh
   ```

7. **Confira o primeiro acesso como o cliente verá.** Abra o painel numa janela anônima e veja:
   - nenhuma faixa de **atualização disponível** no alto das telas;
   - nenhum alerta vermelho de segurança;
   - o agente principal responde a "responda apenas com a palavra ok";
   - `sudo dgclaw status` sem nenhuma linha FALHOU.
8. Siga o checklist de entrega e o acesso de suporte em [PROJETO-DE-CLIENTE.md](PROJETO-DE-CLIENTE.md). O comando que
   verifica tudo isso de uma vez, `dgclaw implantacao verificar`, chega na fase 2 (ver
   [PLANO-IMPLANTACAO.md](PLANO-IMPLANTACAO.md)).

**Pronto quando**

- [ ] O smoke de entrega sai com código 0, nenhum `AVISO` ficou sem resposta e cada `INCONCLUSIVO` foi conferido à
      mão antes de marcar a entrega (código 0 também acontece com `INCONCLUSIVO`).
- [ ] O primeiro acesso não mostra faixa de atualização nem alerta vermelho.
- [ ] O agente principal responde e o login da IA está feito.
- [ ] O colaborador entrou com o login dele e caiu só no agente dele.
- [ ] Vale um dos dois: a chave de diagnóstico foi identificada e autorizada pelo dono e está guardada com a equipe,
      fora do repositório; ou `sudo dgclaw chave-api listar` confirma que não há chave ativa da equipe (o dono consulta
      o diagnóstico pela própria sessão).

**Armadilhas**

- Clone antigo faz o primeiro acesso mostrar a faixa "atualização disponível". Faça o clone na hora.
- A ronda de segurança, numa instalação recém-feita, pode abrir uma janela de risco que vira alerta vermelho. Se o
  alerta aparece, leia o motivo antes de entregar; não entregue com alerta aberto.
- Agente criado sem login da IA aparece como "com erro". O login é parte da entrega.
- Na entrega, a senha de root da VPS e a chave permanente da equipe precisam sair. Siga o checklist do projeto de
  cliente, que traz a ordem certa.

## Etapa 3: Integrações

**Objetivo:** conectar ao agente os sistemas que o cliente usa, sem expor nenhuma credencial.

**O que pedir ao cliente**

- A lista de sistemas que ele quer conectar (a ficha traz a pergunta).
- Para cada um, quem tem permissão de administrador nele.
- Para o WhatsApp: o número já pronto e o aparelho com o chip **antes** da reunião.

**Passo a passo**

1. Faça a tabela do cliente: o sistema, quem é o administrador, e o guia que se aplica.

   | Sistema | Guia |
   | --- | --- |
   | WhatsApp | [WHATSAPP.md](implantacao/integracoes/WHATSAPP.md) |
   | Gmail, Drive e Agenda | [GOOGLE-WORKSPACE.md](implantacao/integracoes/GOOGLE-WORKSPACE.md) |
   | Instagram e Facebook | [META-INSTAGRAM.md](implantacao/integracoes/META-INSTAGRAM.md) |
   | CRM (Kommo) | [KOMMO.md](implantacao/integracoes/KOMMO.md) |
   | ERP e financeiro (Omie) | [OMIE.md](implantacao/integracoes/OMIE.md) |
   | Banco de dados | [BANCO-DE-DADOS.md](implantacao/integracoes/BANCO-DE-DADOS.md) |
   | Sistema do setor, com ou sem API | [SISTEMA-SEM-API.md](implantacao/integracoes/SISTEMA-SEM-API.md) |

   O [índice dos guias](implantacao/integracoes/README.md) ajuda a escolher o caminho.
2. Mande ao cliente o guia de cada sistema. Cada guia tem **dois caminhos**:
   - **Caminho A:** o cliente gera a credencial sozinho e cola na caixa do cofre.
   - **Caminho B:** o cliente usa a extensão do Claude no navegador com um prompt pronto, que só descobre ou gera
     uma chave com o menor escopo, e proíbe qualquer mudança destrutiva
     ([PROMPT-EXTENSAO.md](implantacao/PROMPT-EXTENSAO.md)).
   - **Último recurso:** o cliente faz o login pela **Tela** do agente, com a equipe acompanhando. Exceções: o Gmail
    pela Tela não vale para implantação de leitura, e o Instagram de leitura nunca usa login pela Tela.
3. **A credencial entra pela caixa do cofre na conversa, nunca colada como texto no chat.** O agente mostra o
   cartão (bloco `dgcofre`, veja [COFRE-NA-CONVERSA.md](COFRE-NA-CONVERSA.md)) e o valor vai direto ao cofre, sem
   passar pela conversa. O nome da chave precisa seguir o formato que o cofre aceita: letras maiúsculas, números e
   sublinhado, começando por letra, terminando em `_API_KEY`, `_TOKEN`, `_SECRET`, `_KEY`, `_PASSWORD`, `_ID`, `_URL`,
   `_ACCOUNT` ou outro sufixo da lista de credenciais. Exemplos: `KOMMO_TOKEN`, `OMIE_APP_KEY`, `OMIE_APP_SECRET`.
   Nome fora do padrão é recusado com o motivo.
4. **Se o cliente colou a chave como texto no chat:** a chave está exposta. Peça para revogá-la no sistema de origem,
   gerar outra e guardar pela caixa do cofre. Não tente "apagar a mensagem" como solução. **Exceção:** a chave da Omie
   pertence a um par que outras integrações usam. Nesse caso não redefina na hora: combine a rotação com quem mais usa
   o par (ver [OMIE.md](implantacao/integracoes/OMIE.md)).
5. **Anote a validade de cada chave de API.** Chave vence, e quando vence a rotina que dependia dela para de funcionar
   sem avisar o cliente. Registre na pasta privada da equipe: o sistema, a data de validade e quem renova.
6. Para cada integração, rode a conferência do guia ("como conferir que funcionou") e peça ao agente, num card de
   teste, uma leitura real e inofensiva.

**Pronto quando**

- [ ] Cada integração combinada tem a credencial no cofre do agente certo (o cartão do cofre mostra o final dela).
- [ ] O agente fez uma leitura real em cada sistema e o resultado confere com o que o cliente vê.
- [ ] A validade de cada chave está anotada, com o responsável por renovar.
- [ ] Nenhum token ficou escrito em conversa, e-mail ou grupo.

**Armadilhas**

- A chave de API que vence e derruba a rotina das 8h. Anote a validade no dia em que gerar.
- Token colado no chat: revogue e gere de novo. Sempre.
- Sistema do cliente sem API descoberto depois da proposta: pergunte pela API na etapa 1, na ficha.
- Número de WhatsApp que não estava pronto na reunião: a reunião vira só espera. O guia do WhatsApp lista o que
  precisa estar pronto.
- Conectar o Gmail e a Agenda exige o login da assinatura do Claude. Agente com chave de API ou token de longa
  duração não carrega os conectores ([GMAIL-NO-AGENTE.md](GMAIL-NO-AGENTE.md)).

## Etapa 4: Agentes por usuário

**Objetivo:** cada pessoa que vai usar o DG Claw tem o agente dela, com o login da IA dela, e a equipe provou que
cada um responde.

**O que pedir ao cliente**

- A lista das pessoas: nome, função, e-mail de login, plano da IA de cada uma (Claude ou ChatGPT/Codex) e quem
  paga a assinatura. A ficha já traz esses campos.

**Passo a passo**

1. Confira a memória do servidor: cada agente precisa de pelo menos 2 GB. O `dgclaw agente criar` recusa criar um
   agente que deixaria a VPS no limite.
2. Para cada pessoa, crie o agente. Escolha o motor pelo plano que ela tem:

   **Nunca monte o comando com os valores da ficha colados no texto.** Um campo com `$(...)` ou crase seria executado
   pelo shell, como root, antes de o `dgclaw` ver o argumento. Leia cada valor como dado, valide o nome curto e passe
   cada um entre aspas, como argumento separado (ou digite os valores à mão, sem colar texto vindo do cliente):

   ```bash
   (
   read -r -p "Nome curto (slug): " slug
   [[ "$slug" =~ ^[a-z0-9][a-z0-9-]{1,30}$ ]] || { echo "slug inválido"; exit 1; }
   if sudo dgclaw agente listar | grep -qwF -- "$slug"; then echo "o agente $slug já existe. Pare."; exit 1; fi
   read -r -p "Nome: " nome
   read -r -p "O que o agente faz (papel): " papel
   read -r -p "Como o agente chama a pessoa: " dono
   sudo dgclaw agente criar "$slug" --nome "$nome" --provedor claude --papel "$papel" --dono "$dono"
   )
   ```

   O `dgclaw agente criar` reaproveita a casa e o container de um nome curto que já existe, e dois colaboradores no
   mesmo agente enxergam a mesma conversa, memória e arquivos. Por isso o bloco confere, em `dgclaw agente listar`, que o
   nome curto não existe e para se existir (se parou por engano, leia a lista). Reaproveite um nome curto só ao
   **retomar a implantação da mesma pessoa**.

   Os parênteses fazem o `exit` de um nome curto inválido parar só o bloco, sem fechar a sua sessão.

   Use `--provedor codex` para quem tem o plano ChatGPT. O agente criado também pode ser pedido ao Admin pelo painel.
   O comando `dgclaw pessoa criar`, que faz agente, login, motor e prova de resposta num passo só, chega na fase 3
   (ver [PLANO-IMPLANTACAO.md](PLANO-IMPLANTACAO.md)).
3. **Crie o login da pessoa** (colaborador) para o agente dela, lendo os valores como dados:

   ```bash
   (
   read -r -p "Agente (nome curto): " agente
   [[ "$agente" =~ ^[a-z0-9][a-z0-9-]{1,30}$ ]] || { echo "nome curto inválido"; exit 1; }
   read -r -p "E-mail de login: " email
   [[ "$email" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$ ]] || { echo "e-mail inválido"; exit 1; }
   read -r -p "Nome da pessoa: " nome
   sudo dgclaw colaborador criar "$agente" "$email" --nome "$nome"
   )
   ```

   Cada colaborador acessa um agente só.
4. **Faça o login da IA** de cada agente na conta de quem usa. Um agente logado na conta de outra pessoa lê os
   dados dessa outra pessoa e pode ferir os termos da assinatura
   ([RISCO-DE-BLOQUEIO-DE-CONTA.md](RISCO-DE-BLOQUEIO-DE-CONTA.md)).
5. **Prove que cada agente responde.** Em cada agente, abra um card de teste e mande "responda apenas com a palavra
   ok". Repita com os dois motores se houver agentes dos dois tipos.

**Pronto quando**

- [ ] Cada pessoa da lista tem o agente dela e entra com o login dela.
- [ ] Cada agente tem o login da IA feito e respondeu ao card de teste.
- [ ] `sudo dgclaw agente listar` mostra todos de pé.

**Armadilhas**

- Mais agentes do que a memória aguenta deixam todos lentos ou derrubam o servidor. Se precisar, suba o plano da VPS.
- Pessoa com plano gratuito da IA bate no limite em poucas mensagens. Confirme o plano antes de criar o agente.
- Ficar sem a prova de resposta: o cliente descobre o agente com erro na primeira vez em que o usa.

## Etapa 5: Integrações por função

**Objetivo:** cada pessoa recebe as integrações que a função dela pede, nem mais nem menos.

**O que pedir ao cliente**

- Para cada função (por exemplo, atendimento, financeiro, comercial), quais sistemas ela usa no dia a dia.

**Passo a passo**

1. Monte a matriz com o cliente. Cada linha é uma pessoa; as colunas são a função e os sistemas:

   | Pessoa | Função | WhatsApp | Google | CRM | ERP | Banco |
   | --- | --- | --- | --- | --- | --- | --- |
   | (nome) | atendimento | sim | agenda | sim | não | não |
   | (nome) | financeiro | não | e-mail | não | sim | leitura |

2. Para cada célula "sim", conecte o sistema ao agente daquela pessoa seguindo o guia da etapa 3. A credencial é
   sempre a do cofre **daquele** agente: o cofre é por agente.
3. **Menor permissão possível.** Se a função só lê, a credencial é só de leitura.
4. Confira que uma pessoa não vê o que é de outra: o colaborador cai só no agente dele
   ([COLABORADORES.md](../web/docs/COLABORADORES.md)).

**Roteiro de funcionário novo**

1. O TI do cliente (ou a pessoa responsável) cria o agente da pessoa nova, como na etapa 4.
2. Ele consulta a matriz e pede à equipe só as integrações que a função pede.
3. A equipe conecta, o TI confere com um teste, e a matriz é atualizada.
4. Quando a pessoa sai, o TI faz tudo isto, nesta ordem. O agente dela **não passa para a próxima pessoa**: o
   sucessor ganha um agente novo, com casa nova, e o agente antigo é desligado.
   - **para as rotinas do agente dela.** A aba Rotinas do painel não pausa nada (editar só abre a conversa com um
     pedido). Peça ao Admin: "pare os timers das rotinas do agente `<agente>` e me mostre que pararam e que nenhuma
     está rodando agora". Confira você mesmo com `sudo podman exec dgclaw-<agente> systemctl list-timers`: nenhum
     timer do agente deve aparecer ativo. Só siga quando nenhuma rotina estiver em execução. Não pare o agente ainda:
     os comandos de canal abaixo rodam dentro dele;
   - **revoga o login dela no painel:** `sudo dgclaw colaborador revogar <id-ou-email>` (ele não desconecta a conta
     de IA);
   - **fecha as entradas do agente.** No WhatsApp, dentro do agente, `dgclaw-agente canal whatsapp remover <numero>`
     (o número no formato `+5511987654321`; o comando mostra a lista que ficou e recusa se o número não estava nela).
     No Telegram, `dgclaw-agente canal telegram desligar`. Os canais ficam fechados até a conferência da lista de
     autorizados, no fim;
   - **desconecta a conta de IA dela** no painel do agente. Só depois disso qualquer conta nova pode ser conectada;
   - **encerra as sessões pessoais da Tela** (Gmail e outros logins): na Tela do agente, saia de cada conta (o perfil
     fica em `~/.tela-chrome`, ver [TELA-DO-AGENTE.md](TELA-DO-AGENTE.md)) e revogue o acesso do agente nas contas
     pessoais, no próprio provedor;
   - revoga nos sistemas de origem as chaves do agente dela. **Exceção:** quando a chave pertence a um aplicativo que
     outras integrações usam (como a da Omie), não a apague nem a redefina sozinho: levante quem usa a mesma chave,
     combine a janela, redefina e atualize todos;
   - **desliga o agente antigo.** O sucessor recebe um agente novo (etapa 4), com casa nova e a conta de IA dele.
     Passam para ele só os arquivos e as rotinas que o dono revisou e autorizou, um a um;
   - **confere a lista de autorizados do WhatsApp:** a lista mostrada pelo `remover` não tem mais o número, e o
     registro da ponte (`~/.dgclaw/logs/whatsapp.log`) mostra `recusado <numero>` quando a pessoa manda um "oi"
     (silêncio sozinho não prova, porque a ponte fora do ar também fica muda);
   - **no Telegram, confira a entrada e a saída.** Se alguém vai assumir o canal, atualize a lista de entrada
     (`dgclaw-agente canal telegram parear --confirmar <chat_id>`, com o ID de quem continua autorizado; ele
     substitui a lista inteira) e também o destinatário dos avisos de saída, `DGCLAW_OWNER_TELEGRAM_ID` (o
     `scripts/notify-owner.sh` usa esse valor antes de qualquer outro). Religue o canal
     (`dgclaw-agente canal telegram ligar`) e teste um aviso de saída antes de religar as rotinas. Se ninguém
     assumir o canal, ele fica desligado;
   - só então **religa as rotinas** que o dono autorizou, já com a conta de IA e os canais certos.

A tela **Equipe**, que mostra a pessoa, a função, o agente e o estado de cada integração, chega na fase 3 (ver
[PLANO-IMPLANTACAO.md](PLANO-IMPLANTACAO.md)). Até lá a matriz fica numa planilha da equipe.

**Pronto quando**

- [ ] A matriz está preenchida e o cliente a aprovou.
- [ ] Cada integração da matriz foi testada no agente certo.
- [ ] O TI do cliente sabe o roteiro de funcionário novo.

**Armadilhas**

- Dar a todos o acesso do dono "para facilitar". A credencial ampla vaza de uma vez só.
- Esquecer de revogar quando a pessoa sai: o acesso dela continua valendo.

## Etapa 6: Automação dos processos

**Objetivo:** transformar um processo repetitivo do cliente em rotina do agente, com segurança.

**O que pedir ao cliente**

- Um vídeo do processo sendo feito (gravação de tela, falando em voz alta o que faz e por quê), com **dados
  fictícios**. O cliente revisa a gravação e esconde nomes de pessoas, dados pessoais e credenciais antes de enviar.
- A resposta para: quando começa, o que o dispara, o que termina, quem confere o resultado.

**Passo a passo**

1. **Levante.** Peça ao cliente que grave o processo em vídeo, com dados fictícios (ele revisa a gravação e esconde dados de pessoas e
   credenciais antes de mandar), e preencha o checklist:
   - [ ] O que dispara o processo (horário, mensagem, evento)?
   - [ ] Quais sistemas ele usa, na ordem?
   - [ ] Quais decisões a pessoa toma no meio? Qual critério?
   - [ ] O que acontece quando dá errado ou falta dado?
   - [ ] Quantos itens ele atinge em uma rodada (clientes, e-mails, cobranças, registros)?
   - [ ] Qual a parte que **nunca** pode ser automática (envia dinheiro, apaga, avisa o cliente final)?
2. **Escreva o processo** em passos curtos, com os sistemas e o critério de cada decisão.
3. **Vire rotina.** Crie a rotina no agente (aba Rotinas do painel, ou peça ao agente) e teste primeiro com poucos
   itens.
4. **Toda rotina leva o número estimado de itens que ela atinge.** "Cobrar clientes em atraso" atinge 12 ou 1.200?
   O número aparece na descrição da rotina e muda como ela é testada.
5. **Ação destrutiva ou em massa pergunta antes.** Apagar, enviar para muita gente, cobrar, alterar registros em
   lote: o agente pergunta ao dono antes de fazer. Confira que a regra "Ação destrutiva ou em massa: pergunte
   antes" está no arquivo que **cada motor carrega**: o `CLAUDE.md` do agente no Claude e o `AGENTS.md` no Codex (item do
   checklist de [PROJETO-DE-CLIENTE.md](PROJETO-DE-CLIENTE.md)). Um `AGENTS.md` antigo ou personalizado pode estar sem
   ela. Depois valide num **ensaio sem efeito externo** (rotina de teste que só lista o que faria, sem enviar nem
   alterar nada) que a rotina para e pede a aprovação do dono antes de agir.
6. **Rode em ensaio.** A primeira execução real é supervisionada: a equipe e o cliente olham o resultado juntos.

**Pronto quando**

- [ ] O processo está escrito e o cliente confirmou que é isso mesmo que ele faz.
- [ ] A rotina rodou uma vez supervisionada e o resultado foi o esperado.
- [ ] A rotina tem o número estimado de itens e a pergunta antes das ações destrutivas ou em massa.

**Armadilhas**

- Automatizar o que o cliente faz "no olho", sem critério escrito: o agente erra no que a pessoa resolvia sem notar.
- Rotina sem número de itens: ninguém percebe que ela passou a atingir dez vezes mais gente.
- Mensagem em massa pelo WhatsApp em ritmo de robô derruba o número. Siga as travas
  ([CANAL-WHATSAPP.md](CANAL-WHATSAPP.md)).

## Etapa 7: Vigias e manutenção

**Objetivo:** saber que algo parou antes de o cliente reclamar.

**Passo a passo**

1. **A sentinela do produto já existe e vem ligada.** Ela confere a cada minuto disco, memória, agentes, canal do
   WhatsApp, painel e Caddy, e avisa antes de o servidor parar ([SENTINELA.md](SENTINELA.md)). Configure o destino
   dos avisos (Telegram, e-mail e o próprio painel) e leve o cliente a testar um aviso.
2. **O nível 1 de manutenção** é um projeto separado, que acompanha a implantação: o vigia externo (quem avisa quando
   o servidor inteiro cai), o reinício pela API do provedor, e o backup cifrado por hora, guardado fora da máquina.
   Este playbook só o cita. Combine com o dono da operação em que clientes ele já está ligado.
3. **O relatório noturno de uso**, sem dados pessoais, chega na fase 4 (`dgclaw relatorio-noturno`, ver
   [PLANO-IMPLANTACAO.md](PLANO-IMPLANTACAO.md)). Ele manda só números por agente: quantas mensagens, quantos erros,
   quantas promessas sem entrega. Nenhum trecho de conversa sai do servidor.
4. Enquanto o relatório não existe, consulte o diagnóstico remoto com a chave da etapa 2, **se o dono autorizou essa
   chave**: `GET /api/v1/diagnostico`. Sem a chave, o dono consulta o diagnóstico pela própria sessão.

**Pronto quando**

- [ ] A sentinela está ligada e o aviso de teste chegou ao destino certo.
- [ ] Sabemos quem recebe o aviso do cliente e em quanto tempo responde.
- [ ] O cliente sabe o que ele mesmo vê (faixa vermelha de integração com defeito) e o que a equipe vê.

**Armadilhas**

- Alarme sem destino: o aviso existe e ninguém o lê. Confirme o destino com um teste.
- Backup dentro do próprio servidor: se a máquina some, o backup some junto.

## Atualizar um cliente ou todos

A atualização padrão de um cliente é `sudo dgclaw atualizar`, que faz backup, baixa a versão nova, reinstala, recria
a máquina de cada agente e confere que nada do cliente se perdeu ([ATUALIZAR.md](ATUALIZAR.md)). Antes, rode
`sudo dgclaw atualizar --simular` para ver o que muda.

**A regra que mantém a atualização trivial:**

- **Correção feita num cliente vira PR na `main`.** Quem achou o defeito no servidor de um cliente leva a correção ao
  repositório, passa pelos testes e pela revisão, e todos os clientes recebem na atualização seguinte.
- **Personalização local só para o que é daquele cliente.** Marca, texto, uma skill própria. Personalização que cruza
  com a versão nova (um arquivo do núcleo editado no servidor) trava a atualização: o `dgclaw atualizar` para de
  propósito quando a versão nova mexe no mesmo arquivo, e o cliente fica para trás. Veja
  [PERSONALIZAR.md](PERSONALIZAR.md) para saber onde cada mudança deve entrar.

O comando que atualiza **vários clientes de uma vez**, com verificação depois, chega na fase 2 (`dgclaw-frota`, ver
[PLANO-IMPLANTACAO.md](PLANO-IMPLANTACAO.md)). A lista de clientes dele fica fora do Git. Atualizar um cliente de
verdade é decisão do dono da operação, cliente a cliente.

## Armadilhas que já aconteceram

Aprendidas em instalações reais, escritas sem nome de ninguém:

1. **Correção só no servidor do cliente.** Todas as instalações tinham uma branch local de personalizações com
   correções feitas ali. Quando a versão nova mexeu nos mesmos arquivos, o `dgclaw atualizar` parou, e os clientes
   ficaram sem a correção da Tela. A saída é a regra da seção anterior: correção vira PR.
2. **Primeiro acesso com faixa de atualização e alerta vermelho.** Causas: clone velho e ronda de segurança abrindo
   a janela de risco numa instalação recém-feita. Faça o clone na hora e confira o primeiro acesso como o cliente.
3. **Ubuntu 26.04 de fábrica.** O padrão da Hostinger não foi testado. Escolha o 24.04 na criação.
4. **Chave SSH anexada depois da criação da VPS.** A Hostinger não a aplica. Cole a chave na criação.
5. **Servidor próprio atrás de NAT sem HTTPS.** O HTTPS automático não sai de dentro de uma rede sem IP público.
   Use o túnel da Cloudflare.
6. **DNS da rede local bloqueado pela cerca dos containers.** Os agentes ficam sem resolver nomes. Libere um DNS
   público para a faixa dos containers.
7. **`sudo` dependendo de uma pessoa do TI para cada comando.** A instalação vira dias. Exija `sudo` direto antes de
   começar.
8. **Chave de API vencida.** A rotina das 8h parou de funcionar sem avisar. Anote a validade quando gerar.
9. **Token colado no chat.** Teve que ser revogado e gerado de novo. Use sempre a caixa do cofre.
10. **Sistema sem API descoberto depois da proposta.** Pergunte pela API na ficha, antes de fechar o escopo.
11. **Número de WhatsApp que não estava pronto na reunião.** O número, o chip e o aparelho precisam estar prontos
    antes.
12. **Agente criado sem login da IA.** Aparece com erro para o cliente. Faça o login na entrega.
13. **Ninguém da equipe via o uso.** Só se sabia que um agente travou quando o cliente reclamava. É o motivo da
    etapa 7.

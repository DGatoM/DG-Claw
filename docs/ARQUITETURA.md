# Arquitetura do DG Claw v1

O DG Claw reúne um painel web, um Admin e agentes de trabalho em uma VPS Ubuntu.
O dono entra pelo navegador e conversa com o Admin para criar seu primeiro agente.
Telegram e outros canais são conexões opcionais, configuradas depois.

## Componentes e caminho de uma mensagem

```text
Navegador do dono
      │ HTTPS + sessão autenticada
      ▼
Caddy (portas 80 e 443)
      │
      ▼
DG Claw Web (127.0.0.1:8300, ou a porta de --porta-painel)
      ├── conversa do Admin ──► runner do Admin ──► Claude Code ou Codex
      │                         (no servidor, como root)
      │
      └── conversa do agente ─► runner do agente ─► Claude Code ou Codex
                                (no container do agente)
```

O **Web** apresenta o chat, autentica o dono, encaminha mensagens e entrega arquivos.
O **runner** mantém a sessão do programa de IA, recebe os pedidos e acompanha seu estado.
O **MCP dgchat** permite que a sessão envie respostas e anexos para a conversa certa.
As respostas e os registros da sessão alimentam a conversa exibida no navegador.

O painel de cada agente, em `/p/<nome>/`, reúne configurações como assinatura, conexões,
arquivos e memória. O chat fica em `/a/<nome>`. O Admin tem a conversa `/a/admin`.

## Admin e agentes de trabalho

O Admin é uma sessão normal de Claude Code ou Codex com permissão de administrador da VPS.
Sua pasta de trabalho é `/opt/dgclaw/admin`, e a autenticação aproveita o login existente no root.
Ele executa a CLI `dgclaw` para criar e cuidar dos agentes. Não recebe canais externos.

Cada agente de trabalho tem um container Podman, uma identidade, uma casa de arquivos e sua
própria configuração de acesso ao provedor. Dentro do container, a casa é `/home/agente`.
As credenciais do root não são copiadas para esses agentes. A assinatura é conectada pelo painel
do agente, e chaves de API, quando usadas, ficam no cofre.

A CLI reserva portas e faixas de usuários, cria os arquivos a partir dos modelos, configura o
container e cadastra o agente. A separação usa permissões de arquivos, namespaces de usuários,
montagens controladas e regras de rede. Os testes de isolamento conferem esses limites.

## Instalação e primeiro agente

O [instalador](../INSTALL.md) confere os requisitos, instala dependências, configura o HTTPS e o
firewall e liga o Web e o Admin. A senha do painel é guardada como hash. Ao terminar, a saída
mostra o endereço, o usuário e um link de primeiro acesso (uso único, 30 minutos) para a pessoa cadastrar
a senha e continuar no navegador. Só o hash do código fica em disco.

A imagem dos agentes fica para a primeira criação. A opção `--com-imagem` permite construí-la
antes, em segundo plano. Áudio e canais não são requisitos para entrar no Admin.

No primeiro acesso, um botão inicia a conversa. O formulário coleta nome, função, tom, nome do
dono e foto opcional. A geração de avatar ilustrado acontece no navegador, sem serviço de IA.
O Web salva o pedido e o envia ao Admin. O formulário não executa comandos no servidor.

O Admin usa o helper de criação para executar a CLI. A interface acompanha estados reais:
pedido recebido, criação, conexão da assinatura e teste. A apresentação final só aparece quando
uma nova resposta do agente chega após o teste. O clique abre a conversa dele.
O contrato está em [Primeiro agente pelo Admin](../web/docs/PRIMEIRO-AGENTE.md).

## Dados e serviços

| Local ou serviço | Responsabilidade |
| --- | --- |
| `/opt/dgclaw/app` | Código instalado |
| `/opt/dgclaw/admin` | Pasta de trabalho do Admin |
| `/etc/dgclaw` | Configurações, registro de agentes e segredos protegidos |
| `/var/lib/dgclaw` | Dados do Web e casas dos agentes |
| `/var/log/dgclaw` | Registros de instalação e funcionamento |
| `dgclaw-web` | Interface web e API autenticada |
| `dgclaw-admin` | Execução da sessão administradora |
| `dgclaw-imagem` | Construção da imagem dos agentes, quando solicitada |
| `dgclaw-anonimizar-instalar@` | Instalação opcional do detector de nomes da anonimização de documentos, disparada pela tela Anonimizar |
| `dgclaw-firewall` | Regras de isolamento da rede dos agentes. O instalador força o netavark a usar iptables (`firewall_driver = "iptables"` em `/etc/containers/containers.conf.d`), porque no Ubuntu 26.04 o modo nftables padrão é bloqueado pelo `ufw` e os containers ficam sem internet |
| `dgclaw-agentes` | Liga no boot os agentes que têm autorização de ligar sozinhos. Roda uma vez por boot, depois da cerca de rede, e executa `dgclaw agente ligar-parados` |
| `dgclaw-agentes-conferir` (timer) | A cada 2 minutos depois do boot, revoga a autorização de agente parado por fora da CLI (`dgclaw agente conferir-autorizacoes`) |
| `caddy` | HTTPS e encaminhamento para o Web (não existe no modo `--proxy-existente`: o HTTPS é do nginx ou túnel que você já tinha) |

O registro `/etc/dgclaw/agentes.json` informa ao Web quais agentes existem e onde ficam seus
serviços. Tokens e senhas não pertencem a esse registro. Os pedidos do primeiro agente ficam
na pasta privada de dados do Web, com permissão restrita, e não expõem logs pela API.

### Agentes depois de reiniciar o servidor

O Podman não tem um daemon que religue containers sozinho, e o `--restart unless-stopped` dos agentes só vale enquanto o Podman está rodando. Sem ajuda, depois de um reinício do servidor nenhum agente voltava e o painel respondia 502. A unidade `dgclaw-agentes.service` roda uma vez por boot, depois do `dgclaw-firewall`, e executa `dgclaw agente ligar-parados`. A regra é uma **lista branca**: só liga o agente que tem uma autorização positiva gravada. Na dúvida, o agente fica desligado e o motivo vai para o log, com o que fazer.

**A autorização.** É o arquivo `/var/lib/dgclaw/sentinela/ligar-no-boot/<slug>` (pasta 700, arquivo 600), com três linhas `chave=valor`: `slug`, `container_id` (o ID completo do container no momento da aprovação) e `aprovado_em` (epoch). A gravação é atômica (arquivo temporário na mesma pasta, `sync` do arquivo, `mv -T`, `sync` da pasta) e recusa destino que seja link ou arquivo especial. Ela é gravada no fim de um `iniciar`, `criar` ou `recriar` em que tudo passou (partida, cerca de rede, conferência de dentro das restrições e, quando exigido, o teste de isolamento), dentro da trava de ciclo de vida do agente. Se não conseguir gravar, o comando avisa que o agente está ligado mas não voltará sozinho depois de reiniciar; o agente não é derrubado.

**Quem apaga a autorização, sempre antes de parar:** `agente parar`, teste de isolamento reprovado, parada por falha das restrições, `agente remover`, `agente recriar` (antes de parar o container velho; ela volta no fim com o ID do novo), o início de um `agente iniciar` manual e `restaurar` (que revoga todas antes de parar os agentes, apaga a pasta inteira depois de extrair o backup, porque o `dados.tar.gz` pode trazer autorizações de outra época, e não as inclui nos backups novos). Se o arquivo não puder ser apagado, o DG Claw grava a marca de bloqueio de reserva (`sentinela/bloqueados/<slug>`), segue com a parada e termina com código de erro.

**O boot.** Para cada agente do `agentes.json`, sob a trava do agente: recusa tudo se o corte de emergência está marcado (o indicador fixo `sentinela/emergencia-ativa`, que o corte grava antes de efetivar, ou o marcador `cortado` na pasta padrão ou no `ESTADO_DIR` do `emergencia.conf`) ou se há restauração de backup interrompida. Sem autorização, não liga (não é erro). Autorização que é link ou arquivo especial, ilegível, truncada, de outro slug ou com `container_id` diferente do container atual não liga e conta como problema. As marcas negativas valem como segunda recusa, e recusar também apaga a autorização: marca de bloqueio por isolamento, qualquer pendência de restrições na casa do agente (`restricoes-suporte`, `restricoes`, `restricoes-migracao` ou `restricoes-transacao`) e a marca de parado pelo dono (`sentinela/parados/<slug>`), que só é ignorada quando comprovadamente de uma execução antiga (diferente do `StartedAt` do container e anterior a `aprovado_em`); marca vazia, ilegível ou que não se converte recusa. A autorização é **consumida antes de ligar**: o agente liga pelo mesmo caminho do `iniciar`, que a regrava no fim se tudo passar. Uma queda de energia no meio deixa o agente desligado. Um agente já ligado com a autorização válida não é tocado; ligado com marca de bloqueio conta como problema. No fim o comando cria `/run/dgclaw/boot-agentes.feito` (some no reinício) e imprime o resumo. A unidade tem `Requires=dgclaw-firewall.service`, então, se a cerca de rede falhar no boot, os agentes não sobem, e não fica ativa depois de rodar (`RemainAfterExit=no`); o jeito de conferir é `journalctl -u dgclaw-agentes -b`.

**Parada por fora da CLI.** O timer `dgclaw-agentes-conferir.timer` (5 minutos depois do boot e a cada 2 minutos) roda `dgclaw agente conferir-autorizacoes`. Se o `boot-agentes.feito` não existe, não faz nada. Para cada autorização, pega a trava do agente sem esperar (se estiver ocupada, pula) e revoga quando o container não existe, não está `running` ou tem outro ID, registrando o motivo no journal. Limite conhecido: um `podman stop` cru seguido de reinício do servidor em menos de 2 minutos ainda religa o agente. O jeito certo de parar é `dgclaw agente parar`.

**Migração.** Os agentes que existiam antes da lista branca nascem sem autorização. O instalador e o `dgclaw atualizar` chamam `dgclaw agente autorizar-ligados`: para cada agente ligado, sem marca de bloqueio, pendência de restrições ou marca de parado, e sem corte ou restauração pendente, reaplica a cerca e roda a conferência de dentro (a sequência pós-partida do `iniciar`). Aprovado, grava a autorização; reprovado, não grava, avisa em português o que fazer e **não para o agente**. É idempotente.

**Marca de bloqueio por isolamento.** Quando o teste de isolamento reprova (no `criar`, no `iniciar` ou no `recriar`), o DG Claw revoga a autorização, grava `sentinela/bloqueados/<slug>` e para o container, confirmando a parada. O teste é obrigatório onde é exigido: sem o verificador o `criar` não liga nada, e o `iniciar` e o `recriar` com marca de bloqueio conferem que ele existe antes de ligar. Para liberar o agente, corrija o motivo e rode `sudo dgclaw agente iniciar <slug>`: o teste roda dentro da trava do agente; se passar, a marca sai e a autorização é gravada, e se qualquer etapa depois da partida falhar o agente é parado de novo. A marca só sai junto com a remoção do agente. Nomes de agente fora do padrão no `agentes.json` não são ligados e contam como problema. Se um agente falha, os outros seguem e o comando termina com erro dizendo qual e o que rodar.

**Falhas no meio do caminho.** Se qualquer etapa depois da partida falha (cerca de rede, conferência de dentro, teste de isolamento), o `iniciar` para o container que ficou de pé e deixa o agente sem autorização, inclusive quando quem chamou foi o boot ou uma recuperação de backup. No `recriar` de um agente com marca de bloqueio, uma falha na cerca ou no reparo, antes do teste de isolamento, também contém o container novo. O código de cada etapa é propagado na mão (`etapa || return $?`), porque o `set -e` não vale dentro de uma função chamada sob `||`, e a autorização só é gravada depois de o código ter sido conferido. O boot repete a recusa global (corte de emergência marcado, restauração interrompida) sob a trava do agente, imediatamente antes de consumir a autorização, para um corte marcado no meio do lote valer para os agentes que ainda não ligaram. Se o corte não consegue gravar o indicador fixo, ele segue, mas apaga todas as autorizações: nenhum agente volta sozinho depois do reinício até um `dgclaw agente iniciar`.

**Partida interrompida pelo prazo.** A unidade tem `TimeoutStartSec=15min` para o lote inteiro. O container roda em escopo próprio do systemd e sobrevive à CLI, então, se o prazo vence entre o `start` de um agente e o fim das conferências, ele ficaria ligado sem elas. Por isso o boot grava `/run/dgclaw/partida/<nome>` antes do `start` e só apaga depois das conferências (ou da contenção). A unidade tem `ExecStopPost=dgclaw agente conter-interrompidos`, que roda sempre: para cada registro que sobrou, revoga a autorização, contém o container e confere. Se tudo correu bem, não há registros e ele não faz nada. O corte de emergência não para agentes que já estão rodando (ele não toca no Podman); a recusa do boot existe porque, depois de um reinício, as regras do corte somem.

**Partida interrompida fora da unidade.** O `ligar-parados` rodado na mão não passa pelo `ExecStopPost`. Por isso o `conferir-autorizacoes` (timer) também percorre `/run/dgclaw/partida`: para cada registro tenta a trava do agente sem esperar. Trava ocupada quer dizer que alguém ainda está ligando o agente e fica para a próxima rodada; trava livre quer dizer que quem ligava morreu, e o agente é contido. Tanto ali quanto no `conter-interrompidos`, o registro é relido depois de pegar a trava (se sumiu, o `iniciar` terminou e aprovou o agente, e nada é tocado) e é apagado na mesma seção crítica. O registro guarda `container_id=` (gravado antes do `start`) e, depois da contenção, `contido_em=`. A contenção não apaga o registro: o `podman start` roda num escopo próprio do systemd e pode ligar o container depois que a CLI morreu. Em cada passada do timer, com a trava livre: container ausente ou com ID diferente do registro (foi recriado) descarta o registro sem tocar no agente; mesmo container ligado é contido de novo. O registro não sai por tempo: só quando o container é trocado ou removido, ou quando um `dgclaw agente iniciar` aprova o agente (ele fica em `/run`, que se apaga no reinício). Cada consulta ao podman nessa passada tem prazo de 30 segundos, para uma consulta presa não impedir a contenção dos outros agentes. Com `--ensaio` o registro nunca é apagado. Sem o `firewall.sh` o timer não revoga autorização nenhuma, para preservar o que o lote do boot guardou.

**Conferência periódica sem o marcador do boot.** Se o lote terminou com recusa (por exemplo, um corte marcado), o `boot-agentes.feito` não existe. Nesse caso o `conferir-autorizacoes` ainda revoga as autorizações aprovadas depois da hora do boot atual (`btime` de `/proc/stat`), porque nenhum lote do boot as decidiu. As anteriores continuam intocadas até o marcador existir.

**Pendências de restrições.** Só as que dizem "a trava não foi confirmada" recusam o boot e a migração: `restricoes-transacao.pendente` (a transação das restrições não terminou), `restricoes.pendente` (o runner ainda não reiniciou com as travas novas) e `restricoes-suporte.pendente` (a imagem não teve o suporte conferido). A `restricoes-migracao.pendente` (limpeza do gancho antigo no `settings.json` da casa) não recusa: a configuração administrada vale por cima do gancho antigo. O `iniciar` e a migração a fecham com o container ligado.

**A cerca de rede.** Sem `lib/firewall.sh` (e fora da raiz falsa dos testes), o `iniciar` só avisa, como sempre, mas não grava a autorização: o agente não volta sozinho até a instalação recolocar o arquivo.

**A autorização depois de uma restauração.** A pasta `ligar-no-boot` é apagada depois da extração e de novo depois da última publicação (os hardlinks do pacote), antes de religar os agentes.

**Limite: `/var/lib/dgclaw` inteiro somente leitura.** Se o disco da pasta de dados está montado somente leitura, o DG Claw não consegue apagar a autorização nem gravar a marca de bloqueio de reserva, e a parada de um agente é recusada com a mensagem dizendo o que fazer. Nesse caso a autorização só sai na mão (`rm -f /var/lib/dgclaw/sentinela/ligar-no-boot/<nome>`), e depois de reiniciar o servidor convém conferir com `podman ps`.

Limite conhecido: no Podman 5.8 o `podman-restart.service` pode ligar por conta própria os containers criados com `--restart unless-stopped`. A unidade dos agentes roda antes dele (`Before=podman-restart.service`) para os agentes subirem pelo caminho protegido, mas esse serviço ainda pode ligar cru um agente que a lista branca recusou. Esse risco já existia antes da unidade, e a troca dos containers para `--restart=no` está registrada como pendência.

## Apps dos agentes com endereço próprio

Um app web que o agente deixa rodando na caixa pode ser publicado pelo dono num endereço próprio. O pedido
passa por Caddy, pelo socket dos apps do DG Claw Web (`/run/dgclaw-apps/apps.sock`, que confere o dono) e pelo painel do agente, que entrega a `127.0.0.1:<porta>` dentro
do container. O Web guarda o que foi publicado; o serviço `dgclaw-apps` mantém os sites no Caddy. Desenho e
garantias em [APPS-WEB.md](APPS-WEB.md).

## Identidade, memória e conexões

Os modelos definem identidade e instruções de trabalho em arquivos como `AGENT.md`, `CLAUDE.md`
ou `AGENTS.md`. `MEMORY.md`, `working-memory.md` e `memory/` guardam contexto persistente.
Os componentes de memória usam arquivos e índice local; recursos disponíveis dependem da
configuração do agente e das skills instaladas.

O chat do painel é o canal inicial. Telegram, WhatsApp e outras conexões podem ser configurados
conforme o provedor, a autorização do dono e as credenciais disponíveis. A configuração dessas
conexões não precisa acontecer no terminal da instalação.

## Pedidos entre agentes

Um agente passa uma tarefa a outro pelo DG Claw Web (`web/lib/repasses.js`), usando a caixa que já existe; o Admin
entra pelo socket privado, com `sudo dgclaw repasse`. O Web grava primeiro e avisa depois pelo runner, só com texto
fixo. Não há porta, serviço ou chave nova. Ver [PEDIDOS-ENTRE-AGENTES.md](PEDIDOS-ENTRE-AGENTES.md).

## Limites de confiança e verificação

- O Admin tem poderes sobre a VPS. O acesso ao painel deve ficar com seu responsável.
- Os agentes de trabalho ficam separados do Admin e uns dos outros. O isolamento precisa ser
  verificado no ambiente real, além dos testes automatizados.
- Mutações na API exigem autenticação e verificação de origem. Anexos e visuais usam o controle
  de acesso e o sandbox do chat.
- O serviço responder a uma verificação de saúde não prova que a conta do provedor está conectada.
  Por isso a criação inclui o teste de uma resposta real antes de liberar a apresentação final.

O [roteiro de QA](../web/docs/QA-PRIMEIRO-AGENTE.md) cobre instalação, primeiro acesso, criação,
celular e movimento reduzido. Os testes automatizados com dublês não substituem a prova com
Claude Code ou Codex autenticado em uma VPS de teste.

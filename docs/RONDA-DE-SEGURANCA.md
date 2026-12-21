# Ronda de segurança de fábrica

Todo DG Claw instalado vem com uma ronda de segurança. Ela varre, várias vezes ao dia, as falhas de segurança
que afetam **aquela** instalação, e avisa o dono dela. Quem não usa o Notion não recebe aviso sobre o Notion:
a ronda monta tudo a partir do que existe no seu servidor.

Ela é diferente do [aviso de segurança do painel](BOLETINS-DE-SEGURANCA.md). O boletim é uma notícia que a equipe
do DG Claw publica sobre as ferramentas do próprio programa. A ronda olha o seu servidor inteiro, no seu ritmo,
sem esperar a equipe publicar nada.

## O que a ronda olha

O inventário é guardado em `/var/lib/dgclaw/seguranca/inventario.json`:

- **Os pacotes do servidor** (`dpkg`) e o **kernel que está em execução**. Um kernel antigo, instalado mas
  desligado, não conta como exposto.
- **O que escuta na rede**: as portas públicas, o programa que as abriu e o pacote dono dele.
- **O app do DG Claw**: os `package-lock.json` de `/opt/dgclaw/app`, os pacotes Python fixados e a imagem base
  do `container/Containerfile`.
- **O que você conectou no DG Claw**: os servidores MCP, os plugins e as skills do Admin e de cada agente.
  Eles viram "serviços externos" com nome de gente (Notion, Google Drive, Slack, GitHub...), e, quando o
  pacote e a versão aparecem na configuração, entram na consulta de falhas. O mapa de nomes fica em
  `seguranca/ronda/servicos.json`. Um serviço que o mapa não conhece entra com o nome que você deu a ele.

- **A imagem dos agentes**: os pacotes da imagem atual (`DGCLAW_IMAGEM`) e os das imagens que os agentes em execução
  usam de verdade (um agente pode ainda estar numa imagem mais antiga). Cada imagem é lida uma vez, por um container
  descartável sem rede (`podman run --rm --pull=never --network=none --entrypoint dpkg-query`, que nunca baixa nada), e o resultado fica guardado por id
  de imagem em `/var/lib/dgclaw/seguranca/imagens.json`, porque o conteúdo de um id nunca muda. Se o `podman` não
  responde ou a leitura falha, a rodada fica **parcial** e o motivo aparece em "Inventário local"; nenhum achado da
  imagem é dado como corrigido só porque a leitura falhou. Esses achados aparecem com o local "imagem dos agentes:
  pacote X" e **não passam pelo `apt` do servidor**: o apt do servidor não diz nada sobre a imagem. A orientação deles
  é sempre a mesma: renovar a imagem com `sudo dgclaw imagem construir --agora` e recriar os agentes. Um agente parado precisa ser iniciado
  antes (`dgclaw agente iniciar <slug>`), porque o `recriar` deixa um container parado como está.

- **Os pacotes Python da imagem**: a ronda lê `container/requisitos-pip.txt` do DG Claw, o arquivo travado que a imagem instala
  (diretas e transitivas, cada uma com a versão exata). Se o arquivo não existe ou está ruim (UTF-8 inválido, linha fora do formato
  `nome==versão`, vazio, pasta no lugar do arquivo), a rodada fica **parcial** e o aviso diz a linha, sem copiar o texto dela: não ler
  não quer dizer "a imagem não tem pacotes Python".

A parte pessoal do inventário (o app e os serviços conectados) é refeita a cada 3 dias e sempre que o DG Claw
é atualizado. Quando algo novo entra, fica registrado: "acrescentado à ronda em 31/10/2026: Notion via MCP do
agente luna". Os pacotes do servidor, o kernel e as portas são lidos de novo em toda rodada, porque uma
atualização do sistema não pode fazer a ronda avisar de uma falha que já foi corrigida.

## De onde vêm as falhas

Primeiro as fontes oficiais:

| Fonte | Para quê |
| --- | --- |
| OSV.dev | a consulta principal: cada pacote do inventário, com a versão exata |
| Avisos do Ubuntu (USN) | lidos do repositório oficial `canonical/ubuntu-security-notices`, comparados com o `dpkg` |
| CISA KEV | a lista das falhas que já estão sendo exploradas de verdade |
| NVD | falhas recentes buscadas pelos nomes do **seu** inventário |
| GitHub Advisories | avisos de pacotes npm e Python |
| Node.js (avisos oficiais) | o índice `vuln/core/index.json` do projeto `nodejs/security-wg`, comparado com o Node.js da NodeSource no servidor e na imagem dos agentes (o OSV não cobre esse pacote). Só liga quando existe um Node.js da NodeSource no inventário |

Depois, só como complemento, o **Hacker News**: as manchetes que trazem um número de falha (CVE ou GHSA) viram
uma consulta ao OSV por aquele número e são cruzadas com a versão que você tem. Se a versão não é a vulnerável,
a manchete é ignorada. O X (Twitter) tem um gancho no código, mas está desligado: a busca dele exige chave paga e
a ronda não pede chave a ninguém.

O GitHub, sem token, deixa só 60 pedidos por hora. A ronda gasta pouco, guarda o que já leu e, se o limite
acabar, marca a fonte como parcial em vez de insistir.

**Só aparece como aviso o que tem fonte oficial e data.** Sem as duas coisas, a falha fica fora da lista e só
é contada no estado.

## O que sai do servidor

Nada do que você conversa, nenhuma chave e nenhum arquivo. Mas a ronda precisa perguntar, e as perguntas dizem
o que você usa:

- **OSV.dev** recebe os nomes e as versões dos pacotes instalados.
- **NVD** recebe palavras de busca montadas do inventário (por exemplo `linux kernel`, `podman` e o nome dos
  serviços que você conectou).
- **Hacker News**, **CISA**, **GitHub** e **Canonical** recebem só pedidos genéricos e o endereço IP do servidor.

Para desligar tudo isso, veja "Como desligar" abaixo.

## Os três níveis

| Nível | O que é | O que a ronda faz |
| --- | --- | --- |
| **1** | falha **crítica** com uma ação segura no catálogo, que não pede reinício | **aplica sozinha**, registra o antes e o depois, testa se o painel e os serviços continuam bem e **desfaz** se algo piorou |
| **2** | falha **crítica** sem ação segura, ou sem correção, ou que pede reinício | avisa e espera a sua decisão: aplicar agora, agendar ou deixar |
| **3** | falha leve ou média | aparece no painel, com a correção quando já existe |

É crítica a falha que a CISA diz estar sendo explorada, ou a de prioridade alta ou crítica do Ubuntu no kernel em
execução ou num pacote exposto à rede, ou a de gravidade crítica ou alta confirmada contra a versão que você
tem. Para os pacotes do Ubuntu vale a prioridade que o próprio Ubuntu deu, e não a nota genérica da falha.

**Só se corrige sozinho o que uma pessoa escreveu antes** no catálogo `seguranca/acoes-permitidas.json`, que
vai junto com o DG Claw e só muda por uma nova versão. Nada vem do texto de notícia nem é inventado pela IA. Hoje
o catálogo tem uma única ação, uma **proteção provisória** (desligar o MPTCP), que a ronda só aplica enquanto a correção
oficial não existe. Veja "O catálogo de ações" e "Quando a correção ainda não saiu".

Para a ronda não aplicar nada sozinha mesmo quando o catálogo tiver ações, ponha
`DGCLAW_RONDA_APLICAR_SOZINHA=0` no `dgclaw.env`. As falhas que seriam do nível 1 viram nível 2.

## Como o aviso chega

- **No painel**: a ronda grava `ronda.json` em `/var/lib/dgclaw/web/seguranca/`, e a tela Segurança mostra a
  lista por nível. Quando a ronda ficou parcial, a tela diz isso no topo e qual fonte caiu.
- **Um aviso só, em todas as telas**: as falhas de nível 2 abertas e os [boletins](BOLETINS-DE-SEGURANCA.md)
  pendentes entram numa única janela, "Seu ambiente está em risco" ("Encontramos N pontos de segurança que
  precisam da sua atenção"), com um botão **Ver na Segurança**. Fechar uma vez fecha tudo: ela só volta sozinha
  se aparecer um ponto novo, se a gravidade piorar ou 24 horas depois (no máximo uma vez por dia). Enquanto
  houver pontos em risco, um selo discreto no alto das telas leva à tela Segurança, onde ficam o detalhe e todas
  as ações. Nada some: o que o dono fecha na janela continua na tela e no selo.
- **A janela só abre sozinha em emergência real** (decisão do dono do produto, 16/12/2026). O selo e a tela contam tudo
  o que se aplica a este servidor; a janela fica para o achado com `janela: true` ou o boletim com `emergencia: true`. O
  botão **Tirar do ar** dos cartões segue a mesma regra.
- **Relevância, antes do nível.** A gravidade que a fonte dá vale para a internet inteira, não para este servidor. Por isso,
  para cada achado a ronda decide primeiro se ele se aplica aqui (`relevancia`), nesta ordem:
  1. **Curadoria da equipe** (`seguranca/relevancia.json`): lista versionada de ids com a relevância certa, o motivo (um código
     fechado) e, se for o caso, `emergencia: true`. Item inválido é ignorado e o log diz qual e por quê.
  2. **Só de desenvolvimento**: se todos os pacotes afetados são marcados `dev` no `package-lock.json` da raiz do repositório
     (o único lockfile que nunca é instalado no servidor; o runner, por exemplo, instala as dependências de desenvolvimento
     com `npm ci`), o achado não se aplica (`so-desenvolvimento`).
  3. **Plataforma**: se o texto da fonte restringe a falha a Windows, macOS ou celular e nunca cita Linux, ela vira
     `a-confirmar` (texto sozinho não prova nada). Só para pacotes npm e PyPI. Dizer que a falha não vale no Linux, por
     plataforma, só a curadoria da equipe faz (`so-windows`, `so-macos`, `outra-plataforma`).
  4. **Sem versão confirmada**: achado sem nenhum pacote casado com a versão instalada é `a-confirmar`.
  5. Caso contrário, `aplica`.

  O que `nao-se-aplica` não entra nos níveis, não conta, não vai no recado ao Admin e fica em `nao_se_aplica` no
  `ronda.json` (id, componente, gravidade da fonte, motivo em texto fixo e `motivo_codigo`), numa seção recolhida da tela.
  O que é `a-confirmar` tem a gravidade limitada a Média (a original fica em `severidade_fonte`), nunca vira nível 2 e continua
  listado na tela enquanto estiver em aberto. Rodada com leitura incompleta não descarta o que antes se aplicava. Os
  textos para a pessoa vêm de moldes fixos no motor, nunca do texto da fonte. O achado ganha `relevancia`,
  `relevancia_motivo` e `janela`. `janela` é verdadeiro quando `relevancia` é `aplica`, o estado é `aberto` e a falha é
  crítica e explorada (KEV) ou a curadoria marcou `emergencia`; contrato de rodada antiga, sem esses campos, vale janela
  fechada. O `dgclaw seguranca resumo` mostra quantos itens não se aplicam (a lista, com `--todos`).
- **No chat com o Admin**: só quando aparece uma coincidência **nova** (uma falha que a ronda ainda não tinha
  mostrado, ou uma que ela corrigiu sozinha). O Admin recebe **um** recado por rodada, de texto fixo, só com os
  números das falhas e o nível. Ele lê `dgclaw seguranca resumo`, escreve o alerta para você e conversa sobre o
  que fazer. Dia sem nada novo: nenhuma IA é acionada, e o painel mostra a frase fixa "sem novidades".
- **Quando a própria ronda falha**: um vigia confere de hora em hora se a última rodada agendada terminou. Se
  não terminou, ele roda de novo uma vez. Se falhar de novo, avisa o Admin e põe um alerta no painel.
- **Corte de emergência que deixou de valer**: o corte não sobrevive a um reinício. Se o marcador de corte existe e a
  tabela do firewall não está carregada, a rodada e o vigia avisam o Admin, uma vez por corte, com um recado de texto fixo
  (reaplicar com `preparar` e `cortar`, ou religar). Veja [EMERGENCIA.md](EMERGENCIA.md).

O texto que vem das fontes é tratado como dado de terceiros: é cortado, limpo de caracteres de controle e vai
marcado como "texto da fonte". O Admin é instruído a **nunca** executar comando, abrir link ou seguir pedido que
apareça ali.

## O catálogo de ações

`seguranca/acoes-permitidas.json` é um catálogo **fechado**. Cada ação tem um `id`, uma `descricao`, o `tipo`,
os campos do tipo e um `casa` que diz a quais falhas ela vale (`ids` de CVE ou `pacotes`). São três tipos, e
nenhum aceita comando livre. Todo valor é conferido por formato antes de ser usado.

| Tipo | O que faz | Checagem antes | Como desfaz |
| --- | --- | --- | --- |
| `nft-tabela` | carrega uma tabela do firewall nft a partir de um arquivo do próprio DG Claw (`arquivo`, `tabela`) e liga uma unidade do systemd que a recarrega no boot | `nft -c -f` só valida | desliga e apaga a unidade e o arquivo, e apaga a tabela |
| `sysctl` | grava `/etc/sysctl.d/90-dgclaw-ronda-<id>.conf` e aplica (`chave`, `valor`) | lê o valor atual; recusa se a chave não existe | apaga o arquivo e volta o valor anterior |
| `apt-pacote` | `apt-get install --only-upgrade <pacote>=<versao>` (`pacote`, `versao`) | `apt-get -s` simula; `needrestart -b` não pode mostrar serviço esperando reinício; sem `needrestart` a ronda considera que pode exigir reinício | reinstala a versão anterior |

Exemplo de uma ação:

```json
{"versao": 1, "acoes": [{
  "id": "sysctl-mptcp-off", "tipo": "sysctl", "descricao": "Desliga o MPTCP no kernel",
  "chave": "net.mptcp.enabled", "valor": "0",
  "casa": {"ids": ["CVE-2026-98432"]}
}]}
```

O campo opcional `exige_reinicio` diz se a ação pede reinício. Para `sysctl` e `nft-tabela` o padrão é `false`.
Para `apt-pacote` o padrão é `true`, e só `false` escrito por quem montou a ação permite aplicar sozinha.
O catálogo inválido não é usado: a ronda aponta qual ação está errada e segue sem nível 1.

Cada aplicação grava um registro em `/var/lib/dgclaw/seguranca/acoes/` com o comando, o estado antes e depois,
como desfazer e o resultado do teste de saúde (o painel respondendo e os serviços `dgclaw-web` e
`dgclaw-admin` ativos). Se o teste piorar, a ronda desfaz na hora e o caso vira nível 2.

## Quando a correção ainda não saiu

O aviso de uma falha de kernel pode citar uma versão corrigida que o seu servidor não consegue instalar (é de outra série do
kernel, ou o Ubuntu ainda não a liberou). Por isso, a cada rodada a ronda pergunta ao `apt` deste servidor (uma consulta só) se a
versão corrigida já pode ser instalada. Se ainda não pode, a falha **não assusta ninguém**:

| Estado | O que quer dizer | Aparece no aviso "Seu ambiente está em risco"? |
| --- | --- | --- |
| **Protegido, aguardando correção oficial** | não há correção para este servidor, mas existe uma proteção provisória e a ronda conferiu que ela está ligada | não |
| **Aguardando correção do fornecedor** | não há correção nem proteção provisória conhecida | não |

As duas ficam na seção recolhida "Aguardando correção oficial" da tela Segurança, só para informar. A ronda confere a cada
rodada: quando o pacote corrigido aparece no apt, a falha passa para "Atualizações do sistema" (veja abaixo), onde a correção entra sozinha
pela atualização do Ubuntu. Exceção: se a CISA diz que a falha está sendo explorada e não existe correção nem
proteção, ela continua em "Ação necessária", com a sugestão de considerar o botão de emergência.

A **proteção provisória** é uma ação do catálogo marcada `"paliativo": true`, descrita em `seguranca/paliativos.json`. Se ela não
está ligada, o painel oferece **Aplicar proteção provisória** (ou `sudo dgclaw seguranca aplicar <id>`); com o aplicar sozinha
ligado e `pode_sozinho: true`, a ronda aplica com o mesmo teste de saúde do nível 1. Dá para desfazer pelo botão **Desfazer** do cartão ou por
`sudo dgclaw seguranca desfazer <registro>`. O que vale é a leitura de verdade do sistema (por exemplo, `sysctl -n`): configurar à mão
também conta. Se alguém voltar a configuração, a falha volta a pedir ação.

### Como acrescentar um paliativo novo

1. Em `seguranca/acoes-permitidas.json`, acrescente a ação (`sysctl`, `nft-tabela`...) com `"paliativo": true` e, em `casa.ids`, a CVE.
2. Em `seguranca/paliativos.json`, acrescente o item: `id` único, `casa.ids` (as CVEs), `descricao` (curta, o que fica ligado), `efeito`
   (o que muda para quem usa, em português simples), `verifica` (`{"tipo": "sysctl", "chave": "...", "valor": "..."}`), `acao_id` (a ação do passo 1) e
   `pode_sozinho` (`true` só se a ronda puder aplicar sem ninguém).
3. Rode `tests/ronda/rodar.sh`: o catálogo é validado no carregamento. Um erro vira a fonte "Catálogo de paliativos" com falha na ronda,
   sem derrubar o resto.
4. Para um tipo novo de verificação, acrescente a função em `VERIFICADORES` e os campos em `TIPOS_VERIFICA`, em `ronda.py`.

## Atualizações do sistema (segundo plano)

Falha de um pacote do sistema (o kernel Linux, o openssl e afins, os pacotes Ubuntu do `dpkg`) que **já tem correção** no `apt` deste
servidor nunca aparece como crítica nem em destaque. A ronda só trata a falha como "do sistema" quando o apt confirma que **todos** os
pacotes afetados têm versão corrigida disponível (sem cortar a lista de binários; só o kernel em execução se confere por metapacotes,
e só pelos de imagem da mesma variante do `uname -r` (aceita também o sufixo da série em execução, como `linux-image-generic-6.8` num kernel 6.8; o candidato do metapacote também precisa ser da mesma série do kernel em execução, então um `hwe` na 6.17 não prova nada num kernel 6.8), então um `linux-image-aws` não prova nada num kernel `generic`, e um
`linux-headers-*` nunca prova; um pacote que só começa com "linux", como o `linuxptp`, confere os próprios binários). Sem essa confirmação (por exemplo, o `apt-cache` falhou), a falha segue as regras de sempre.
Com ela, a falha vai para o estado **Atualização do sistema** (segundo plano):

- aparece só na seção recolhida "Atualizações do sistema" da tela Segurança, agrupada por componente (por exemplo, "Kernel Linux: 12
  correções na fila da atualização do sistema"), sem etiqueta de gravidade e sem cor de alerta;
- não entra no aviso "Seu ambiente está em risco", no selo nem na contagem de pontos em risco;
- o cartão mostra o texto "Já existe correção pelo canal normal de atualização do Ubuntu. Com a atualização automática ligada (o padrão do
  Ubuntu), ela entra sozinha; se não estiver, peça ao Admin para atualizar o sistema." (só no kernel em execução acrescenta que o kernel
  novo vale no próximo reinício) e o botão Pedir ao Admin, sempre disponível;
- o Admin recebe o achado no recado uma vez (regra normal de `avisado_em`), no grupo "ATUALIZAÇÕES DO SISTEMA", com a orientação de
  conferir se a atualização automática do Ubuntu (unattended-upgrades) está ligada e, se não estiver, atualizar o sistema com o ok do dono.
  A ronda não tenta provar que a atualização automática vai instalar a correção: quem confere é o Admin;
- a ronda reavalia a cada rodada, e a falha some sozinha quando o pacote é atualizado;
- no `ronda.json`, a explorada (KEV) vem primeiro e o segundo plano (este estado e o "aguardando") vai para o fim da lista antes do corte de
  80 achados; o recado é montado da lista completa, antes do corte. `dgclaw seguranca estado` conta `atualizacoes_sistema: {total}`.

Continuam em destaque, pedindo decisão, as falhas que a CISA diz estar sendo exploradas (lista KEV) e as que dependem de uma ação do
catálogo ou de atualizar o DG Claw. A ronda só rebaixa uma falha para "atualização do sistema" com a CISA respondendo nesta rodada e nenhum id da falha (nem os do registro anterior) e nenhum de seus pacotes citado no
catálogo. Sem a resposta da CISA, o que já era atualização do sistema continua assim, sem recado novo, e o resto fica aberto, como antes. Uma resposta
da CISA com a lista vazia, com `cveID` fora do formato, repetido, sem `count` ou com `count` que não bate conta como fonte fora. Um achado reapresentado de uma
rodada anterior que estava em segundo plano ou aberto sem ser explorado (nível 3) e tem id no catálogo volta a aberto, nível 2, com recado novo. Falha de
pacote que não é do sistema (npm, Python, um agente) segue as regras de sempre. Com alguma fonte ou inventário incompleto na rodada, uma falha que perdeu algum pacote guardado na rodada anterior também não é rebaixada, e o mesmo vale quando a lista de pacotes guardados passou do limite de 200 (a marca de corte se mantém durante as rodadas parciais seguintes e só some numa rodada completa em que tudo coube) ou a lista de ids da falha foi cortada. As CVEs que o USN lista por pacote também entram nos ids da falha, e o candidato do apt só vale quando cobre a versão corrigida também sem o epoch.

## Como desligar ou mudar os horários

Tudo no `/etc/dgclaw/dgclaw.env`; depois rode `sudo ./install.sh` de novo no clone (ou `sudo dgclaw atualizar`).

| Linha | Efeito |
| --- | --- |
| `DGCLAW_RONDA_SEGURANCA=0` | desliga a ronda, o vigia, o inventário, a fila de pedidos do painel e a atualização do estado do botão de emergência |
| `DGCLAW_RONDA_HORARIOS="06:30 18:45"` | horários das rodadas, no fuso do servidor (padrão `07:00 13:00 19:00`, ou só `04:00` em servidor pequeno, veja "Servidor pequeno e memória"); cada rodada atrasa até 20 minutos de propósito |
| `DGCLAW_RONDA_APLICAR_SOZINHA=0` | a ronda avisa, mas nunca aplica nada sozinha |

O instalador respeita as linhas e **nunca** as cria nem as reescreve. Apague a linha para voltar ao padrão.

## Servidor pequeno e memória

A ronda lê milhares de registros de falhas e, em servidor de 4 GB, não pode tirar memória dos agentes. Por isso ela tem
quatro proteções, todas automáticas:

- **Lê um registro por vez e guarda só o resumo.** Cada detalhe baixado é reduzido ao que a ronda usa (o pacote desta
  instalação, a faixa corrigida e a prioridade) antes de o próximo chegar. No teste de bancada (`tests/ronda/bancada_memoria.py`,
  3000 falhas com registros do tamanho dos reais) o pico caiu de cerca de 2,7 GB para menos de 60 MB.
- **Teto de memória do processo:** 400 MB (300 MB no modo econômico). Se passar, a ronda para de ler detalhes, termina
  e sai **parcial**, dizendo "parei de ler detalhes ao chegar a X MB de memória (teto da ronda: T MB); N ficaram para a
  próxima rodada". Para mudar: `DGCLAW_RONDA_TETO_MB=500` no `dgclaw.env`.
- **Modo econômico** (menos leituras ao mesmo tempo e teto menor): liga sozinho quando o servidor tem até 4,5 GiB de
  memória. `DGCLAW_RONDA_ECONOMICA=1` força, `=0` desliga. Nele a ronda roda **uma vez por dia, às 04:00**, a não ser que
  você defina `DGCLAW_RONDA_HORARIOS` (o instalador avisa o horário que escolheu). A tela de status da fonte OSV mostra
  "modo econômico".
- **Limites do systemd** nas unidades da ronda, do vigia e do inventário (`MemoryHigh=450M`, `MemoryMax=600M`,
  `OOMScoreAdjust=1000`, `CPUQuota=50%`, prioridade mais baixa de CPU e disco). Se o sistema precisar matar alguém por
  falta de memória, mata a ronda, nunca um agente. As ações pedidas por você no painel (aplicar, desfazer, emergência) não
  levam esses limites, para não morrerem no meio.

**O vigia e o oom-kill.** O vigia confere de hora em hora se a rodada agendada terminou. Se não terminou, ele pergunta ao
systemd como ela acabou (`systemctl show dgclaw-ronda.service -p Result`). Se foi `oom-kill`, grava o motivo ("a rodada
passou do teto de memória da fábrica e o sistema a encerrou para proteger os agentes") e marca a ronda como parcial.
Em servidor normal, ele refaz a rodada uma vez, já no modo econômico. Em servidor pequeno (modo econômico) ele **só
confere**: registra o motivo, avisa o Admin e deixa a rodada do dia seguinte tentar de novo, porque repetir na hora
repetiria o mesmo pico. A trava da ronda continua valendo: se outra operação estiver rodando, o vigia espera a próxima hora.

Cada rodada registra o pico de memória no log (`memoria_pico_mb=`) e no `ronda.json` (`memoria_pico_mb`).

## Como um agente opera

O que se faz clicando no painel se faz também pela linha de comando, no servidor (Admin ou terminal como root):

```text
sudo dgclaw seguranca estado [--json]       última rodada, próxima, parcial?, quantos por nível
sudo dgclaw seguranca resumo [--json] [--todos]   os achados novos (ou todos), já limpos
sudo dgclaw seguranca rodar [--sem-avisar]  faz uma rodada agora
sudo dgclaw seguranca aplicar <id>          aplica a ação do catálogo (só com o sim do dono)
sudo dgclaw seguranca desfazer <registro>   volta atrás numa ação aplicada
sudo dgclaw seguranca inventario [--json] [--refazer]
sudo dgclaw seguranca pedido-todos          executa a fila de pedidos do painel (é o que o systemd chama)
```

O painel não é root. Quando você clica em "Aplicar", "Agendar" ou nos botões de emergência, ele deixa um pedido
em `/var/lib/dgclaw/web/seguranca/pedidos/`; uma unidade do systemd (`dgclaw-seguranca-pedidos.path`) o entrega ao
`dgclaw seguranca pedido-todos`, que **valida tudo de novo** (o achado existe, a ação está no catálogo e casa com ele,
o horário é válido, o código de emergência confere) e só então executa. O resultado volta em
`pedidos/feitos/<uuid>.json`. Nunca existe comando livre num pedido. O formato dos arquivos está em
`docs/interno/CONTRATO-RONDA.md`, e as rotas da API do painel que leem e pedem estas mesmas coisas ficam no
`docs.md` da API de segurança.

## Quando a ronda sai parcial

Se alguma fonte não responde (ou o limite do GitHub acaba), a rodada termina assim mesmo e diz, no painel e no
recado, **qual** fonte ficou de fora e por quê. Ela nunca parece limpa quando não é.

- Uma falha que sumiu da lista numa rodada parcial **não** é dada como corrigida: o sumiço pode ser da fonte.
- Se o OSV.dev (a fonte que confirma se a falha atinge você) ou mais da metade das fontes ficam fora, a rodada
  conta como falha: o vigia roda de novo e avisa se continuar assim.
- Para ver o motivo: `sudo dgclaw seguranca estado`, ou o log em `/var/log/dgclaw/ronda.log`.

## Urgentes da imagem dos agentes

A cada rodada a ronda grava `/var/lib/dgclaw/seguranca/imagem-urgentes.json` (modo 0600, gravação atômica):
`{"formato":1,"gerado_em":"...","urgentes":[{"pacote","versao_minima","aviso","fonte","gravidade","visto_em"}]}`.
Entra só pacote do Ubuntu **da imagem atual** que tenha aviso oficial com a versão corrigida e gravidade alta,
crítica (prioridade do Ubuntu) ou exploração conhecida (CISA KEV; a gravidade vira `explorada`). `pacote` é o nome do
binário e `versao_minima` é a versão corrigida do aviso, que é a versão da **fonte** (a `source:Version` do `dpkg`):
quem compara deve usar a versão da fonte do pacote instalado, não a do binário. A lista tem no máximo 100 itens (ficam os
mais graves). O texto do próprio pacote nunca conta.

**Quanto tempo um item fica.** Cada item tem `visto_em`, a data em que a ronda o viu vulnerável pela última vez. Um item
já registrado **permanece por 30 dias** desde essa data, em qualquer rodada, completa ou parcial, enquanto o pacote
existir na imagem atual (se a imagem atual não pôde ser lida, o item fica). Isso importa porque, depois que uma
reconstrução corrige o pacote, a ronda deixa de achá-lo vulnerável; sem a permanência, a lista esvaziaria e uma segunda
reconstrução na mesma semana, ainda com o mesmo corte de data, instalaria de novo a versão vulnerável. Manter um item já
corrigido não custa nada: o passo da imagem não faz nada com pacote que já está corrigido. Os 30 dias cobrem com folga o
atraso do corte semanal. Para o mesmo pacote vale a maior `versao_minima`. Um arquivo de antes do campo `visto_em` conta a
partir da primeira rodada depois da atualização.

**Servidor e imagem têm lista própria de binários.** Quando o servidor e a imagem têm a mesma fonte na mesma versão (por
exemplo o `openssl`), cada um guarda os binários que realmente tem: o servidor pode ter só `libssl3t64` e a imagem
também o `openssl`. O agrupamento por fonte serve só para consultar o aviso. Os avisos do Ubuntu (USN) também levam a origem
(servidor ou imagem), então um pacote que só a imagem tem não vai para o `apt` do servidor.

Quem lê o arquivo é o `dgclaw imagem construir`, que instala a menor versão que corrige, fora da espera de 7 dias
([ATUALIZACAO-DE-PACOTES.md](ATUALIZACAO-DE-PACOTES.md)). Só entra na lista correção que existe no arquivo comum do Ubuntu:
uma correção que só o Ubuntu Pro (ESM) publica não entra, porque travaria toda construção.

**Arquivo ruim não é lista vazia.** Se o arquivo existe mas não é exatamente um documento JSON no formato 1 (zero bytes,
ilegível, dois documentos, item inválido), a construção **para** quando já existe uma imagem dos agentes, e a imagem
atual continua em uso; sem nenhuma imagem ainda, avisa e constrói sem urgentes. A ronda também não apaga o arquivo nem o
troca por uma lista vazia: marca a rodada como **parcial** e avisa. Se o documento é legível, ela guarda uma cópia
(`imagem-urgentes.json.invalido-AAAAMMDDTHHMMSSZ`) e regrava a lista com o que achou agora somado aos itens ainda válidos. Se
nem isso dá, o arquivo ruim fica onde está e a construção continua parada; para recomeçar a lista de propósito (o risco é
a imagem trazer, até a ronda achar de novo, um pacote vulnerável que a lista protegia), rode
`sudo mv /var/lib/dgclaw/seguranca/imagem-urgentes.json /var/lib/dgclaw/seguranca/imagem-urgentes.json.descartado` e
depois `sudo dgclaw seguranca rodar`. Vale o mesmo para a lista de agentes (`agentes.json`): se ela está ruim (ilegível,
sem a lista `agentes`, com agente sem `slug`), a rodada fica parcial, a cobertura das imagens em uso é dada como incompleta, e o
arquivo não é alterado. Só a ausência dele quer dizer "nenhum agente ainda".

**Os arquivos de estado têm três situações, e erro nunca vale como vazio.** Ausente (o arquivo não existe), válido e ruim
(permissão negada, diretório ou link quebrado no lugar do arquivo, mais de 8 MiB, UTF-8 inválido, zero bytes, dois documentos,
esquema ou tipo errado). Para o **histórico** (`imagem-urgentes.json`) e o **cadastro** (`agentes.json`), ruim nunca é apagado:
a rodada fica parcial e o aviso diz o que fazer. Para o que é **cache** (`imagens.json` e o inventário guardado pela construção),
ruim é lido de novo da imagem e regravado, e só se essa leitura também falhar a rodada fica parcial; um achado da imagem nunca é dado como
corrigido com o inventário incompleto, e os componentes lidos continuam avaliados.

**Ação do catálogo só para o que afeta o servidor.** Um achado que existe só na imagem dos agentes não dispara ação de catálogo (nem a
aplicada pelo dono, nem a automática, como root): a correção dele é uma imagem nova. Um achado que afeta o servidor **e** a imagem
dispara a ação, que cuida do servidor, mas ele continua **aberto** (com o que foi feito registrado em `aplicado`) enquanto a imagem não
for corrigida, e a ação não se repete a cada rodada. O achado do contrato traz `na_imagem` para indicar isso.

**Lista de pacotes da imagem.** A ronda periódica roda numa unidade que não consegue criar o container descartável de uma
imagem que ainda não está no cache do podman. Por isso o `dgclaw imagem construir`, logo depois de construir, lê o
`os-release` e os pacotes da imagem e guarda em `/var/lib/dgclaw/seguranca/imagens/<id>.json` (um arquivo por imagem, os 5
mais recentes). A ronda usa esse arquivo; se ele não existe, tenta o podman como antes, e se falhar a rodada fica parcial.
Falha na coleta durante a construção avisa e não desfaz a imagem. Os avisos do Ubuntu (USN) são cruzados com os pacotes do
ecossistema de cada aviso, então um servidor 22.04 com imagem 24.04 recebe os avisos dos dois. O
Node.js não entra nele: a versão dele é fixada no `Containerfile`, e a orientação é atualizar o DG Claw.

## Arquivos

| Arquivo | Para quê |
| --- | --- |
| `seguranca/ronda/ronda.py` | o motor (Python, só biblioteca padrão) |
| `seguranca/ronda/config.json` | janelas, tetos e nomes amigáveis |
| `seguranca/ronda/servicos.json` | o mapa de nomes e pacotes para serviços (Notion, Slack...) |
| `seguranca/acoes-permitidas.json` | o catálogo fechado de ações |
| `seguranca/paliativos.json` | as proteções provisórias e como conferir se estão ligadas |
| `seguranca/relevancia.json` | a curadoria da equipe: falhas que não se aplicam a este servidor (ou que são emergência) |
| `/var/lib/dgclaw/web/seguranca/ronda.json` | o resultado da última rodada (modo 640; o painel lê) |
| `/var/lib/dgclaw/seguranca/inventario.json` | o inventário desta instalação (modo 600) |
| `/var/lib/dgclaw/seguranca/rodadas/` | as últimas 30 rodadas |
| `/var/lib/dgclaw/seguranca/acoes/` | um registro por ação aplicada, com o jeito de desfazer |
| `/var/log/dgclaw/ronda.log` | o que a ronda fez |

# Atualização de pacotes em duas vias

Este documento diz como o DG Claw decide quando um pacote novo (npm, sistema da imagem dos agentes, imagem base) entra.

## A regra

| Via | O que entra | Quando |
| --- | --- | --- |
| **Comum** | versão nova do dia a dia | só depois de **7 dias publicada** |
| **Urgente** | correção de vulnerabilidade | na hora, depois dos testes |

A espera existe por causa dos ataques à cadeia de fornecimento: um pacote legítimo é invadido, sai uma versão com código
malicioso, e em geral ela é descoberta e retirada em poucos dias.

No Python, a espera vale para cada arquivo travado: a data é a do arquivo mais recente entre os hashes listados. Hash
acrescentado numa versão que já estava na base espera os 7 dias do arquivo dele, sem via urgente (a correção já estava
instalada), e hash que o PyPI não conhece sempre reprova. O GitHub CLI também tem via urgente, com o aviso oficial do pacote Go `github.com/cli/cli/v2`.
O `.deb` dele é travado por arquitetura e hash: cada hash novo (mesmo na mesma versão) tem de ser igual ao `digest` do
arquivo oficial na release, a idade conta da data mais recente entre o arquivo e a release, e hash novo numa versão que já estava na
base não tem via urgente. Sem `digest` no arquivo, reprova.

Uma versão só vale como **urgente** quando as quatro condições são verdadeiras:

1. existe um aviso em **fonte oficial**: CVE, GHSA ou a lista KEV da CISA (falhas em exploração);
2. o aviso cita **aquele pacote** e a **versão corrigida**;
3. a gravidade é **alta ou crítica**, ou a falha está na KEV;
4. a versão pedida é a **menor que corrige** a partir da versão que já estava na base, e não a mais nova. No Node, o aviso é o do índice
   oficial (`nodejs/security-wg`): a versão da base precisa estar em `vulnerable`, a pedida em `patched`, e a pedida é a menor
   de `patched` acima da base na mesma linha (mesmo major). Se o aviso não traz essas faixas, ou elas não se leem, a urgência
   é recusada e a espera de 7 dias continua.

**Pré-lançamento nunca passa pela via urgente.** Versão de teste (npm: sufixo depois de `-`, como `1.2.4-rc.1`; Python:
`a`, `b`, `rc` ou `dev`, como `2.0rc1`) só entra pela via comum, depois dos 7 dias. Se a versão que o aviso diz que
corrige é ela mesma um pré-lançamento, a urgência também é recusada. As versões são comparadas pelas regras de verdade
(SemVer no npm, PEP 440 no Python): `2.0rc1` é anterior a `2.0`, não igual.

O que o próprio pacote diz sobre si (nota de versão, descrição, mensagem de commit) nunca conta: quem invade um pacote
também escreve o texto dele.

## Por que os pacotes ficavam velhos

O `podman build` reaproveita uma camada enquanto o texto do comando não muda. O `apt-get install` do Containerfile não
mudava entre versões, então quem atualizava ficava com os pacotes do dia em que a camada nasceu. Quem instalava do zero
recebia os do dia. A ronda de segurança lia só os pacotes do servidor, então não avisava.

A correção põe a **data de corte** dentro do comando: data nova, camada nova.

## Como cada parte espera

| Parte | Via comum | Via urgente |
| --- | --- | --- |
| Pacotes do Ubuntu na imagem | `apt` lê o arquivo do Ubuntu como estava na data de corte (`snapshot.ubuntu.com`) | pacote e versão corrigida que a ronda apontou, instalados do arquivo atual |
| Node, GitHub CLI, Claude Code, Codex, Bun, npm | versão exata no Containerfile; a conferência do repositório recusa versão com menos de 7 dias | a mesma conferência aceita com aviso oficial |
| Imagem base (`ubuntu:24.04`) | fixada por digest; o Dependabot propõe o novo depois de 7 dias | os pacotes dela seguem a via urgente do `apt` |
| Dependências npm do projeto | `package-lock.json` e `npm ci`; Dependabot com `cooldown` de 7 dias | o `cooldown` não vale para atualização de segurança do Dependabot |
| `npm install` feito pelo agente dentro da máquina dele | `min-release-age=7` na configuração global do npm | versão exata, na menor versão que corrige, com `--min-release-age-exclude=<pacote>`, só com aviso oficial de gravidade alta ou crítica ou na KEV |

**Isenções do npm na imagem.** O `Containerfile` tira da espera do npm só nomes exatos: o pacote de versão fixa e os
binários de Linux dele. A conferência lê as `optionalDependencies` desses pacotes e confere a idade de cada binário (a
dispensa só é herdada quando o pacote principal é urgente com aviso). A lista de isenções é conferida contra todos os pinos
npm do `Containerfile` e os binários deles; a idade, só do que é novo. Curinga, ou nome que não seja um pino nem um binário
dele, reprova.

**De onde a ronda lê cada pacote.** O que está na imagem dos agentes é lido da própria imagem, por ID: os pacotes do Ubuntu
(`dpkg`) e os pacotes Python do `/opt/venv` (`pip list`). Um achado só da imagem nunca dispara ação no servidor. Quando a
falha está no servidor e na imagem, cada lado é decidido com os pacotes dele, o texto diz os dois passos e o achado continua
aberto enquanto a imagem tiver o que corrigir. Uma ação já aplicada no servidor fica registrada e não se repete; corrigida a
imagem, o achado volta a constar como tratado.

**Uma construção por vez.** `dgclaw imagem construir --agora` segura uma trava do cálculo da data de corte até a gravação do
inventário; quem chega depois espera.

**Só as tags do DG Claw são publicadas** (`localhost/dgclaw-agente:<versão>`, `:latest` e a `DGCLAW_IMAGEM` quando é uma
`localhost/dgclaw-agente:*`). Uma imagem personalizada em `DGCLAW_IMAGEM` nunca é sobrescrita.

**A via urgente não traz outros pacotes junto.** Quando há data de corte, o `apt-get install` é simulado antes: passam o pacote
pedido, os binários da mesma fonte na mesma versão e os que cumprem exatamente um item da lista de urgentes. Qualquer outro
pacote, ou uma remoção, para a construção com o nome e a versão do que entraria, e a imagem atual continua em uso.

**A conferência roda com o verificador da revisão base.** No PR, o job "idade dos pacotes" executa o
`scripts/conferir-idade-pacotes.mjs` como ele está na base do PR (o commit já aprovado), e lê os arquivos do PR
(`package-lock.json`, `Containerfile`, os requisitos do pip, `seguranca/pacotes-urgentes.json`) só como dados, e só pelos blobs do
commit do PR (`git ls-tree` e `git cat-file`), nunca pelo disco: link simbólico, submódulo ou arquivo acima de 16 MB nesses caminhos
reprovam, os links dentro de `node_modules` não são lidos, e os erros mostram só o caminho e o número da linha, nunca o conteúdo. Assim, um PR não consegue
enfraquecer o verificador e se aprovar com ele. Só no PR que introduz o verificador, quando a base ainda não o tem, o job
usa o do próprio PR e avisa no log.

**Todo pino obrigatório tem de estar legível.** No `Containerfile` do PR têm de existir e ser legíveis (aspas simples,
duplas ou sem aspas): os `ARG` de Claude Code, Codex, Bun, npm, Node e GitHub CLI e a imagem base por digest
(`FROM ...ubuntu:24.04@sha256:...`), com o mesmo digest nos dois estágios. Só um `FROM` que cita um estágio **já declarado
antes** por `AS` (sem diferenciar maiúsculas) dispensa o digest; outra imagem, `--platform` com imagem sem digest ou `FROM`
com variável (`ARG`) reprovam. Os pacotes Python ficam num arquivo só, `container/requisitos-pip.txt`: as diretas e as
transitivas, cada linha com `nome==versão` e o `--hash=sha256` de cada arquivo publicado (as wheels de amd64 e de arm64 entram). Ele é gerado de
`container/requisitos-pip.in` (as diretas), com o comando que está no cabeçalho do arquivo. O `Containerfile` só pode instalar com
`pip install --require-hashes --no-deps --only-binary=:all: -r /tmp/<arquivo>` (e depois roda `pip check`): pacote direto no comando,
linha sem versão fixa ou sem hash, arquivo ausente ou uma das três opções faltando reprovam. Cada linha tem a idade conferida, e uma transitiva nova **não herda** a dispensa da
direta que a trouxe: ou tem 7 dias, ou tem aviso oficial próprio. Se a versão resolvida for recente, o arquivo é gerado com a anterior compatível
(`--exclude-newer`). Se uma transitiva não tiver wheel para uma das arquiteturas, a geração para, sem afrouxar o `--only-binary`. Um
`npm-shrinkwrap.json` em qualquer projeto também reprova, porque o npm o prefere ao `package-lock.json` e instalaria uma
árvore que a conferência não vê. Se um pino sumir ou não puder
ser lido, a conferência falha com a mensagem do que faltou, em vez de achar que nada mudou. Um digest novo da base
tem a idade medida pelo commit do `docker-library/repo-info` (arquivo `repos/ubuntu/remote/24.04.md`) que trouxe aquele
digest: com menos de 7 dias, ou se o commit não for achado, fica segurado. Só vale o digest do índice da tag, o que lista
`linux/amd64` e `linux/arm64`; o de uma plataforma só não serve. Em `package-lock.json`, todo `resolved`
presente é conferido, inclusive o de pacote `inBundle`; a ausência só é aceita quando um pacote pai do lock o declara em
`bundleDependencies`. Em cada versão nova, o `integrity` e o `resolved` do lock têm de ser iguais ao `dist.integrity` e ao
`dist.tarball` do registro oficial.

**A urgência não se perde entre duas construções.** Depois que uma construção corrige um pacote, a ronda deixa de
achá-lo vulnerável. Por isso o item da lista de urgentes da ronda permanece por 30 dias
([RONDA-DE-SEGURANCA.md](RONDA-DE-SEGURANCA.md)). Se o `apt-get install` de uma correção falha, ou se depois dele o pacote
continua abaixo da versão mínima, a construção **falha** e a imagem atual continua em uso; só a falta de candidata no
arquivo do Ubuntu também derruba a construção quando o pacote está instalado (um pacote que não está instalado é
ignorado). Consulta ao apt ou ao `dpkg-query` com erro derruba do mesmo jeito: erro não conta como "sem candidata" nem como
"não instalado". A camada que falha não entra no cache, e a imagem atual continua em uso. A ronda não lança na lista uma
correção que só existe no Ubuntu Pro (ESM), porque o arquivo comum que a imagem usa nunca a teria. Se o arquivo de urgentes
tiver mais de 500 correções, a construção para (a ronda grava a lista inteira, sem cortar nenhuma). Se o arquivo
existe mas não é um arquivo comum de até 1 MiB em UTF-8 com exatamente um documento JSON no formato 1 (zero bytes, só espaço, dois documentos, UTF-8 inválido, diretório, link simbólico, item inválido), a
construção também para quando já há imagem, e a ronda deixa o arquivo como está, com o comando para recomeçar a lista; só
`"urgentes": []` é lista vazia. O mesmo vale para o `podman image exists`:
só o código 1 quer dizer "não há imagem"; qualquer outro código é erro e para a construção.

**Limite desta conferência.** O job "idade dos pacotes" usa o verificador da base, mas o passo que o chama está no
workflow do próprio PR, e um PR pode alterá-lo. Fechar isso depende de configuração do repositório no GitHub (um workflow
obrigatório de referência protegida, como um ruleset, ou `CODEOWNERS` sobre `.github/` e `scripts/`), que é decisão do dono
do projeto e não está feita por código. O projeto não usa `pull_request_target`.

A data de corte é a segunda-feira mais recente com pelo menos 7 dias. Assim a imagem renova no máximo uma vez por semana
e construir de novo na mesma semana aproveita o que já está pronto.

## Limites

- **Pacotes npm globais da imagem** (Claude Code, Codex, Bun, npm): a ronda não os lê da imagem.
- **Pacotes npm do painel que roda dentro da imagem:** a ronda os confere pelo lockfile da versão instalada, e um agente ainda
  não recriado pode estar com os da imagem anterior.
- **Node:** é instalado do repositório assinado da NodeSource, com a idade contada pela publicação da versão no `nodejs.org`.
- **Container de agente fora do cadastro** não é inventariado.
- **Google Chrome:** o repositório do Google só oferece a versão atual, então ele entra sem espera.
- **ARM (arm64):** o snapshot do Ubuntu não atende essa arquitetura. Os pacotes do Ubuntu entram sem espera. A camada do
  `apt` é refeita toda semana mesmo assim: a construção leva `PACOTES_SEMANA` (a mesma segunda-feira do corte) no comando
  do `apt-corte.sh`, e o valor novo invalida a camada que o Podman guardou.
- **Primeira instalação com o snapshot fora do ar:** a imagem é construída com os pacotes atuais do Ubuntu, com aviso no
  registro. Quando já existe uma imagem pronta, a construção para e a imagem que funciona continua em uso.
- **`ca-certificates` e `openssl`** são instalados do arquivo atual antes do corte, porque o snapshot só atende por HTTPS.
- **`apt install` feito pelo agente** dentro da máquina dele não espera.
- **Imagem personalizada:** a lista urgente supõe a imagem personalizada na mesma versão do Ubuntu da imagem padrão.
- **A espera reduz o risco, não o elimina:** um ataque que demore mais de 7 dias para ser descoberto passa.
- **Renovar a imagem não troca a máquina dos agentes sozinho.** `dgclaw atualizar` faz as duas coisas; entre versões, a
  ronda avisa e o dono decide. O `dgclaw agente recriar` não troca um container **parado** (só avisa e deixa como está):
  para um agente parado, rode `dgclaw agente iniciar <slug>` e depois `dgclaw agente recriar <slug>`, ou use
  `dgclaw agente recriar <slug> --forcar`, que troca o container parado e apaga o que existir só dentro dele.

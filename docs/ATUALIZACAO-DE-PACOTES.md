# Atualização de pacotes em duas vias

Este documento diz como o DG Claw decide quando um pacote novo (npm, sistema da imagem dos agentes, imagem base) entra.

## A regra

| Via | O que entra | Quando |
| --- | --- | --- |
| **Comum** | versão nova do dia a dia | só depois de **7 dias publicada** |
| **Urgente** | correção de vulnerabilidade | na hora, depois dos testes |

A espera existe por causa dos ataques à cadeia de fornecimento: um pacote legítimo é invadido, sai uma versão com código
malicioso, e em geral ela é descoberta e retirada em poucos dias.

Uma versão só vale como **urgente** quando as quatro condições são verdadeiras:

1. existe um aviso em **fonte oficial**: CVE, GHSA ou a lista KEV da CISA (falhas em exploração);
2. o aviso cita **aquele pacote** e a **versão corrigida**;
3. a gravidade é **alta ou crítica**, ou a falha está na KEV;
4. a versão pedida é a **menor que corrige**, e não a mais nova.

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
| Node, GitHub CLI, Claude Code, Codex, Bun, npm, pacotes Python | versão exata no Containerfile; a conferência do repositório recusa versão com menos de 7 dias | a mesma conferência aceita com aviso oficial |
| Imagem base (`ubuntu:24.04`) | fixada por digest; o Dependabot propõe o novo depois de 7 dias | os pacotes dela seguem a via urgente do `apt` |
| Dependências npm do projeto | `package-lock.json` e `npm ci`; Dependabot com `cooldown` de 7 dias | o `cooldown` não vale para atualização de segurança do Dependabot |
| `npm install` feito pelo agente dentro da máquina dele | `min-release-age=7` na configuração global do npm | `--min-release-age=0` naquele comando, com aviso oficial conferido |

**A conferência roda com o verificador da revisão base.** No PR, o job "idade dos pacotes" executa o
`scripts/conferir-idade-pacotes.mjs` como ele está na base do PR (o commit já aprovado), e lê os arquivos do PR
(`package-lock.json`, `Containerfile`, `seguranca/pacotes-urgentes.json`) só como dados. Assim, um PR não consegue
enfraquecer o verificador e se aprovar com ele. Só no PR que introduz o verificador, quando a base ainda não o tem, o job
usa o do próprio PR e avisa no log.

**Todo pino obrigatório tem de estar legível.** No `Containerfile` do PR têm de existir e ser legíveis (aspas simples,
duplas ou sem aspas): os `ARG` de Claude Code, Codex, Bun, npm, Node e GitHub CLI, os pacotes Python fixados e a imagem
base por digest (`FROM ...ubuntu:24.04@sha256:...`), com o mesmo digest nos dois estágios. Se um pino sumir ou não puder
ser lido, a conferência falha com a mensagem do que faltou, em vez de achar que nada mudou. Um digest novo da base
tem a idade medida pelo commit do `docker-library/repo-info` (arquivo `repos/ubuntu/remote/24.04.md`) que trouxe aquele
digest: com menos de 7 dias, ou se o commit não for achado, fica segurado. Em `package-lock.json`, todo `resolved`
presente é conferido, inclusive o de pacote `inBundle`; a ausência só é aceita quando um pacote pai do lock o declara em
`bundleDependencies`.

**A urgência não se perde entre duas construções.** Depois que uma construção corrige um pacote, a ronda deixa de
achá-lo vulnerável. Por isso o item da lista de urgentes da ronda permanece por 30 dias
([RONDA-DE-SEGURANCA.md](RONDA-DE-SEGURANCA.md)). Se o `apt-get install` de uma correção falha, ou se depois dele o pacote
continua abaixo da versão mínima, a construção **falha** e a imagem atual continua em uso; só a falta de candidata no
arquivo do Ubuntu é aviso. Se o arquivo de urgentes existe mas está ilegível ou inválido, a construção também para
(quando já há imagem), em vez de seguir sem as correções.

A data de corte é a segunda-feira mais recente com pelo menos 7 dias. Assim a imagem renova no máximo uma vez por semana
e construir de novo na mesma semana aproveita o que já está pronto.

## Limites

- **Google Chrome:** o repositório do Google só oferece a versão atual, então ele entra sem espera.
- **ARM (arm64):** o snapshot do Ubuntu não atende essa arquitetura. Os pacotes do Ubuntu entram sem espera. A camada do
  `apt` é refeita toda semana mesmo assim: a construção leva `PACOTES_SEMANA` (a mesma segunda-feira do corte) no comando
  do `apt-corte.sh`, e o valor novo invalida a camada que o Podman guardou.
- **Primeira instalação com o snapshot fora do ar:** a imagem é construída com os pacotes atuais do Ubuntu, com aviso no
  registro. Quando já existe uma imagem pronta, a construção para e a imagem que funciona continua em uso.
- **`ca-certificates` e `openssl`** são instalados do arquivo atual antes do corte, porque o snapshot só atende por HTTPS.
- **`apt install` feito pelo agente** dentro da máquina dele não espera.
- **A espera reduz o risco, não o elimina:** um ataque que demore mais de 7 dias para ser descoberto passa.
- **Renovar a imagem não troca a máquina dos agentes sozinho.** `dgclaw atualizar` faz as duas coisas; entre versões, a
  ronda avisa e o dono decide. O `dgclaw agente recriar` não troca um container **parado** (só avisa e deixa como está):
  para um agente parado, rode `dgclaw agente iniciar <slug>` e depois `dgclaw agente recriar <slug>`, ou use
  `dgclaw agente recriar <slug> --forcar`, que troca o container parado e apaga o que existir só dentro dele.

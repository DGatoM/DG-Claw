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

A data de corte é a segunda-feira mais recente com pelo menos 7 dias. Assim a imagem renova no máximo uma vez por semana
e construir de novo na mesma semana aproveita o que já está pronto.

## Limites

- **Google Chrome:** o repositório do Google só oferece a versão atual, então ele entra sem espera.
- **ARM (arm64):** o snapshot do Ubuntu não atende essa arquitetura. Os pacotes do Ubuntu entram sem espera.
- **Primeira instalação com o snapshot fora do ar:** a imagem é construída com os pacotes atuais do Ubuntu, com aviso no
  registro. Quando já existe uma imagem pronta, a construção para e a imagem que funciona continua em uso.
- **`ca-certificates` e `openssl`** são instalados do arquivo atual antes do corte, porque o snapshot só atende por HTTPS.
- **`apt install` feito pelo agente** dentro da máquina dele não espera.
- **A espera reduz o risco, não o elimina:** um ataque que demore mais de 7 dias para ser descoberto passa.
- **Renovar a imagem não troca a máquina dos agentes sozinho.** `dgclaw atualizar` faz as duas coisas; entre versões, a
  ronda avisa e o dono decide.

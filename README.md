<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-escuro.png">
    <img src="docs/assets/banner-claro.png" alt="DG Claw: agentes de IA que trabalham por você, no seu servidor. Um círculo laranja central ligado a três nós, que representam os agentes." width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/DGatoM/DG-Claw/actions/workflows/ci.yml"><img src="https://github.com/DGatoM/DG-Claw/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="https://github.com/DGatoM/DG-Claw/releases"><img src="https://img.shields.io/github/v/release/DGatoM/DG-Claw?label=vers%C3%A3o&style=flat" alt="Versão"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/DGatoM/DG-Claw?label=licen%C3%A7a&style=flat" alt="Licença MIT"></a>
  <a href="https://github.com/DGatoM/DG-Claw/actions/workflows/ci.yml"><img src="https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/DGatoM/DG-Claw/badges/cobertura.json&style=flat" alt="Cobertura"></a>
</p>

## O que é

O DG Claw instala num servidor Linux seu um painel web com login e chat, um agente de sistema (o
**Admin**) e a infraestrutura para rodar **agentes de trabalho**, cada um no próprio container, com a
própria casa de arquivos e o próprio cofre de chaves. Você cria os agentes conversando com o Admin, que
também cuida da máquina.

Os agentes usam o Claude Code ou o Codex, com a sua assinatura, então não há chave de API de modelo para
gerenciar. O projeto é para quem quer agentes de IA próprios e isolados entre si, sem montar a
infraestrutura na mão.

## Instalação

Precisa de uma VPS Ubuntu 24.04 ou 22.04, com acesso root, 2 GB de RAM, 15 GB livres, portas 80 e 443
disponíveis e o Claude Code ou o Codex já logado no servidor. O instalador mostra cada etapa em
português e pode ser executado de novo sem estragar nada. Ao terminar, ele entrega o endereço do painel e
um link de primeiro acesso (uso único, 30 minutos), onde você cadastra a senha no navegador.

Para instalar, baixe a chave pública de assinatura de https://cpdf.ai/dgclaw/allowed_signers e confira a impressão
digital `SHA256:P/OPSGe6eR7cbh6tn5BGzP6hyGcUGErdh4wuPKxhaTw` com o bloco abaixo. Ele confere o arquivo inteiro pelo hash SHA-256 (`ba64b905...`) e mostra a impressão digital.

O endereço oficial é https://cpdf.ai/dgclaw/allowed_signers, o mesmo informado na aula. Se o bloco que você tem em mãos apontar para outro endereço ou outra impressão digital, não rode e fale com o suporte.

```bash
SIGNATARIOS="$HOME/dgclaw-allowed_signers"; rm -f "$SIGNATARIOS"
( set -o pipefail; d=$(mktemp -d) && trap 'rm -rf "$d"' EXIT &&
  curl -q -fsS --proto '=https' --max-time 30 https://cpdf.ai/dgclaw/allowed_signers | head -c 4097 > "$d/site" &&
  curl -q -fsS --proto '=https' --max-time 30 https://raw.githubusercontent.com/DGatoM/DG-Claw/main/seguranca/assinatura/allowed_signers | head -c 4097 > "$d/github" &&
  cmp -s "$d/site" "$d/github" &&
  echo "ba64b9054aa746f9213a5f750f8841a2226cc75713315adfb009c916d6890e18  $d/site" | sha256sum -c --quiet &&
  awk '{print $3" "$4}' "$d/site" | ssh-keygen -lf - &&
  install -m 600 -T "$d/site" "$SIGNATARIOS.novo" && mv -fT "$SIGNATARIOS.novo" "$SIGNATARIOS"
) 2>/dev/null && echo "OK: chave conferida no cpdf.ai e no GitHub" || { rm -f "$SIGNATARIOS"; unset SIGNATARIOS; echo "PARE: a chave não confere, não instale"; false; }
```

O [roteiro de instalação da versão assinada](INSTALL.md#instalar-a-versão-assinada) usa essa chave para
conferir a tag antes de executar o instalador no servidor. Após a verificação,
`sudo ./install.sh --ensaio` mostra as etapas previstas.

O guia completo, com requisitos, etapas e o que muda na máquina, está em [INSTALL.md](INSTALL.md). Numa instalação
nova, o instalador confere se a pasta clonada é a versão mais nova e, se não for e a pasta for só de root e limpa, a
atualiza antes de instalar; nos outros casos só avisa (`--sem-conferir-versao` desliga).

### Instalar numa VPS que já tem nginx (ou outro proxy)

Se o servidor já usa as portas 80 e 443, instale atrás do proxy que você já tem:

```sh
sudo ./install.sh --usuario maria --dominio painel.minhaempresa.com.br --proxy-existente --faixa-rede 10.91.0.0/16
```

Nesse modo o instalador não instala o Caddy nem mexe no ufw. O DG Claw Web escuta só em `127.0.0.1:8300`
(ou na porta de `--porta-painel`) e, no fim, o instalador imprime o trecho pronto para o nginx e as linhas
para um túnel da Cloudflare. O domínio é obrigatório, e o modo fica guardado para as próximas execuções e
para `sudo dgclaw atualizar`. Quem já tem podman ou docker no servidor deve usar `--faixa-rede` (sugestão:
`10.91.0.0/16`) para os agentes não disputarem IPs com outras redes. Os detalhes estão em
[INSTALL.md](INSTALL.md#instalar-numa-vps-que-já-tem-nginx-ou-outro-proxy).

## Recursos

- **Admin**: agente de sistema que cria e administra os outros por conversa ([docs/ARQUITETURA.md](docs/ARQUITETURA.md#admin-e-agentes-de-trabalho)).
- **Container por agente**: casa de arquivos própria e sem acesso aos vizinhos nem ao servidor ([docs/SEGURANCA.md](docs/SEGURANCA.md#isolamento-entre-agentes)).
- **Cofre por agente**: chaves de serviço que valem só para quem as guardou ([docs/COFRE-POR-API.md](docs/COFRE-POR-API.md)).
- **Provedores**: Claude Code ou Codex, escolhidos na instalação ([docs/PROVEDORES.md](docs/PROVEDORES.md)).
- **Manual**: o que o DG Claw faz e como se usa, página por página, aberto pelo painel em ☰ > Manual ([docs/manual/README.md](docs/manual/README.md)).
- **Mesa de tarefas**: uma tela com o que cada agente faz, o que travou e o que espera por você ([docs/MESA-DE-TAREFAS.md](docs/MESA-DE-TAREFAS.md)).
- **Memória semântica**: o agente acha o que você disse pelo sentido, mesmo com outras palavras ([docs/MEMORIA-SEMANTICA.md](docs/MEMORIA-SEMANTICA.md)).
- **Canais**: o chat do painel vem pronto; o WhatsApp é um canal opcional ([docs/CANAL-WHATSAPP.md](docs/CANAL-WHATSAPP.md)).
- **Modo escondido**: mascara nomes, valores e chaves na tela para mostrar uma conversa sem expor dados ([docs/MODO-ESCONDIDO.md](docs/MODO-ESCONDIDO.md)).
- **Saúde e modo seguro**: o painel confere se cada agente está respondendo, não só de pé ([docs/SAUDE-E-MODO-SEGURO.md](docs/SAUDE-E-MODO-SEGURO.md)).
- **Emergência**: roteiro de socorro para quando um agente para ou fica estranho ([docs/EMERGENCIA.md](docs/EMERGENCIA.md)).
- **Projeto de cliente**: o DG Claw oficial na VPS do cliente, com acesso temporário do suporte por chave SSH ([docs/PROJETO-DE-CLIENTE.md](docs/PROJETO-DE-CLIENTE.md)).
- **Entrega de cliente**: checklist e smoke test (`/opt/dgclaw/app/scripts/smoke-entrega.sh`) para conferir a VPS antes de entregar ([docs/ENTREGA-CLIENTE.md](docs/ENTREGA-CLIENTE.md)).

## Como funciona

O navegador chega ao Caddy (portas 80 e 443, HTTPS), que entrega o DG Claw Web em `127.0.0.1`. (Com
`--proxy-existente`, quem faz esse papel é o seu nginx ou túnel.) O Web
autentica você e encaminha cada mensagem ao **runner** correto, que mantém viva a sessão do Claude Code ou
do Codex. O runner do Admin roda no servidor; o de cada agente roda dentro do container do agente. As
respostas voltam pelo mesmo caminho para o chat. A descrição completa está em
[docs/ARQUITETURA.md](docs/ARQUITETURA.md).

```mermaid
flowchart LR
  N[Navegador] -->|HTTPS| C[Caddy]
  C --> W[DG Claw Web]
  W --> RA[Runner do Admin]
  W --> RG[Runner do agente]
  RA --> M1[Claude Code ou Codex no servidor]
  RG --> M2[Claude Code ou Codex no container]
```

## Segurança

- Só o Caddy escuta na internet, com HTTPS. Painel, runner e serviços internos ficam em `127.0.0.1`.
- Cada agente roda no próprio container e tem o próprio cofre. O `scripts/teste-isolamento.sh` confere o isolamento.
- O login do painel usa hash scrypt, sessão que vence, limite de tentativas e proteção contra CSRF.
- As chaves de API do painel são guardadas só como hash, e as chaves do cofre nunca aparecem inteiras na tela, na API nem no log.
- O agente começa com poderes limitados (o Gmail nasce só lendo) e você libera aos poucos.

Os limites também estão documentados: quem tem root na máquina enxerga tudo, e um agente comprometido
ainda alcança a internet. A lista está em [docs/SEGURANCA.md](docs/SEGURANCA.md#pendências-conhecidas).
Para relatar uma vulnerabilidade, veja o [SECURITY.md](SECURITY.md) ou abra um
[relato privado](https://github.com/DGatoM/DG-Claw/security/advisories/new).

## Atualização e backup

`sudo dgclaw atualizar` faz um backup datado em `/var/backups/dgclaw/`, baixa a versão nova, reinstala e
recria os agentes sem tocar nos dados deles. `--simular` mostra o que faria e `--voltar <backup>` desfaz.
O passo a passo está em [docs/ATUALIZAR.md](docs/ATUALIZAR.md), e as mudanças de cada versão em
[CHANGELOG.md](CHANGELOG.md).

## Contribuir

Contribuições são bem-vindas. As convenções e o fluxo de pull request estão em
[CONTRIBUTING.md](CONTRIBUTING.md). Antes de abrir o PR, rode a suíte:

```sh
bash tests/rodar.sh
```

## Licença

MIT. Veja o arquivo [LICENSE](LICENSE).

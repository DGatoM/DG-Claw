# Requisitos do servidor para o DG Claw

O DG Claw roda num servidor Linux (uma VPS, ou uma máquina da própria empresa). Este documento tem duas partes.
Leia só a que serve ao seu caso:

- **Parte A:** a empresa ainda não tem servidor e vai contratar um.
- **Parte B:** a empresa já tem um servidor próprio e quer usá-lo.

Cada item traz o **por quê**, para o seu TI poder avaliar se a exigência se aplica à sua rede. O roteiro completo
da implantação está em [IMPLANTACAO.md](../IMPLANTACAO.md).

## Parte A: a empresa não tem servidor

### O que contratar

| Item | O que escolher | Por quê |
| --- | --- | --- |
| Provedor | Hostinger, plano **VPS KVM** | É o que a equipe conhece e já testou. O painel dela mostra o IP e aceita a chave SSH na criação |
| Plano para 1 a 2 agentes | **KVM 2** | Cada agente roda numa máquina própria e pede cerca de 2 GB de memória. Com um ou dois agentes o plano cabe |
| Plano para 3 ou mais agentes, ou com Tela (navegador) pesado | **KVM 4 ou maior** | A Tela é um navegador de verdade, e ele consome muita memória. Mais agentes somam a memória de cada um |
| Sistema operacional | **Ubuntu 24.04** (o 22.04 também serve) | É a base em que o DG Claw foi testado |
| Sistema que NÃO escolher | Ubuntu **26.04** | É o padrão de fábrica da Hostinger, mas não foi testado a fundo. Trocar depois exige reinstalar a VPS e apaga tudo o que já estava nela |
| Acesso | Chave SSH pública da equipe **colada na criação** da VPS | Chave anexada depois, com a VPS já criada, a Hostinger não aplica: ela nunca chega ao servidor |

### Como criar a VPS sem erro

1. Entre no painel da Hostinger e escolha o plano (KVM 2 ou maior).
2. Na escolha do sistema operacional, selecione **Ubuntu 24.04**. A Hostinger oferece uma versão mais nova por
   padrão: troque.
3. Na etapa de acesso, há um campo para **chave SSH**. Cole nele a chave pública que a equipe mandou (uma linha que
   começa com `ssh-ed25519`). Faça isso **agora**, antes de finalizar a compra.
4. Defina uma senha de root se o painel exigir, mas **não a envie a ninguém**. A equipe entra por chave.
5. Finalize. Quando a VPS estiver ativa, anote o **endereço IP** que o painel mostra (veja
   [a ficha de integração](FICHA-DE-INTEGRACAO.md), campo "Endereço do servidor") e mande na ficha.

Se a VPS já foi criada sem a chave, não adianta colar depois. O caminho é recriar a VPS (apaga o que estiver nela,
então só se ela ainda está vazia) ou usar o acesso temporário descrito em
[PROJETO-DE-CLIENTE.md](../PROJETO-DE-CLIENTE.md).

## Parte B: a empresa tem servidor próprio

Entregue esta lista ao TI da empresa. Se algum item não puder ser cumprido, avise a equipe **antes** de agendar a
instalação.

### Requisitos mínimos

| Requisito | Mínimo | Por quê |
| --- | --- | --- |
| Sistema operacional | Ubuntu **24.04** ou **22.04** | É a base testada. Outras distribuições podem falhar de formas difíceis de diagnosticar |
| Acesso administrativo | **root**, ou `sudo` **sem depender de uma pessoa do TI para cada comando** | O instalador mexe em serviços, containers e firewall. Se cada comando espera aprovação, a instalação de uma hora vira dias |
| Memória | **2 GB por agente**, mais uma reserva para o sistema e o painel | Cada agente roda num container com teto de memória. Abaixo disso ele é encerrado pelo sistema |
| Espaço em disco | **15 GB livres** ou mais | A imagem dos agentes, os backups e as conversas ocupam espaço. O instalador confere e para se faltar |
| Processador | Em servidor x86_64, com o recurso **SSE4.2** | O Claude Code exige esse recurso. Em máquina virtual, o tipo de CPU `kvm64` genérico não o tem: troque para `host` ou `x86-64-v2` |
| Portas | 80 e 443 livres | O HTTPS do painel usa essas portas. Se já estão em uso (outro site no servidor), veja "proxy existente" abaixo |
| Saída para a internet em **443** | Para o GitHub, o registry de containers e os provedores de IA | O instalador baixa o código e as imagens; os agentes falam com a Anthropic ou a OpenAI. Firewall que bloqueia a saída 443 deixa a instalação parada |
| Podman | Instalado pelo instalador | É ele que separa os agentes, cada um no seu container sem root. Quem já tem podman ou docker no servidor precisa avisar, por causa da faixa de rede (item abaixo) |

### Rede: três situações que já travaram instalações

**1. Servidor sem IP público (atrás de NAT).**
O HTTPS automático (Let's Encrypt) valida o domínio de fora para dentro e não consegue chegar numa máquina escondida
atrás de NAT. Nesse caso a saída é um **túnel da Cloudflare**, que conecta de dentro para fora: o instalador recebe
`--atras-de-tunel` junto com o domínio. O túnel precisa rodar no próprio servidor. Por quê: sem o túnel o painel fica
sem endereço seguro e sem HTTPS.

**2. DNS da rede local bloqueado pela cerca dos containers.**
O DG Claw isola os agentes numa rede própria, e essa cerca não deixa o container conversar com o resto da rede
interna. Se o DNS da empresa é um servidor interno, o agente não resolve nenhum nome (nem o do GitHub, nem o da IA).
Solução: dar aos containers um **DNS público** (por exemplo `1.1.1.1` ou `8.8.8.8`). Por quê: o agente precisa
encontrar os serviços da internet, e o DNS interno fica fora do que a cerca libera.

**3. Servidor que já tem podman, docker, VPN ou outros sites.**
- Já usa as portas 80 e 443 (um nginx com outros sites, outro proxy, outro túnel): use `--proxy-existente` e o
  domínio. O HTTPS fica com o proxy do servidor. Por quê: duas aplicações não escutam a mesma porta.
- Já tem podman, docker ou uma VPN usando parte da faixa de rede `10.89.0.0/16`: use `--faixa-rede` com outra
  faixa (por exemplo `10.91.0.0/16`). Por quê: pacotes dos agentes podem ir parar na rede errada.

Os detalhes de cada opção estão no [INSTALL.md](../../INSTALL.md).

### O que o TI confirma por escrito antes da instalação

- [ ] A versão do Ubuntu (`lsb_release -a`).
- [ ] Quem tem root ou `sudo` direto, e que não precisa de aprovação por comando.
- [ ] A memória total e o espaço livre (`free -h` e `df -h /`).
- [ ] A saída em 443 liberada para o GitHub, o registry de containers e os provedores de IA.
- [ ] Se há NAT sem IP público (e então o túnel) e qual domínio vai apontar para o painel.
- [ ] O DNS que os containers vão usar.
- [ ] Se já existem nginx, Caddy, podman, docker ou VPN no servidor.
- [ ] A chave pública da equipe foi colocada no `authorized_keys` do usuário administrativo.

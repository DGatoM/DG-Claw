# Instalar o DG Claw

O resultado é um painel com endereço HTTPS e usuário, aberto na conversa com o Admin. A senha você
cadastra no navegador, pelo link de primeiro acesso que o instalador mostra no fim. A instalação
inicial prepara esse acesso. O primeiro agente, o áudio e os canais são configurados depois, pelo painel.

## Antes de começar

- Uma VPS Ubuntu 24.04 ou 22.04 (o 26.04 também instala, com um aviso de que foi testado menos), com
  acesso root, pelo menos 2 GB de memória e 15 GB livres.
- As portas 80 e 443 disponíveis.
- Em servidor x86_64, uma CPU com o recurso SSE4.2. O Claude Code exige esse recurso, e CPUs genéricas de
  hipervisor (como o tipo "Common KVM processor", o `kvm64`) não o têm. Para quem usa o Claude Code, o instalador confere e para com
  a explicação. No hipervisor, troque o tipo de CPU da máquina virtual para `host` (passthrough) ou
  `x86-64-v2` ou superior e reinicie. No Proxmox: Hardware > Processors > Type = host.
- Claude Code ou Codex instalado e conectado à sua assinatura, no root da VPS. O Admin reutiliza esse
  login, sem copiá-lo aos agentes; a assinatura é necessária para o Admin conversar.
- `--provedor claude` ou `--provedor codex` define o motor do Admin. Sem a opção, o instalador mantém a
  escolha anterior; numa máquina nova, procura primeiro um login (Claude, depois Codex) e só então o
  programa instalado.
- Se você entra no servidor com um usuário comum e usa `sudo`, instale o Claude Code para o root com
  `curl -fsSL https://claude.ai/install.sh | sudo CLAUDE_INSTALL_ALLOW_SUDO=1 HOME=/root bash`
  (o instalador oficial recusa rodar sob `sudo` sem essa variável) e faça o login com `sudo -i`, seguido
  de `claude`.

## O caminho mais simples: VPS com o Claude Code já instalado

Se a sua hospedagem oferece um template de VPS com o **Claude Code** (o Claude já vem instalado), esse é o
caminho recomendado. Contrate a VPS com esse template e abra o terminal dela. Primeiro crie uma pasta nova e
privada só para a instalação, entre nela e só então abra o Claude:

```sh
pasta=$(mktemp -d /root/instalar-dgclaw-XXXXXX) && cd -- "$pasta" && pwd && claude
```

A linha mostra o caminho da pasta criada agora. Na primeira vez que o Claude Code abre numa pasta, ele
mostra a tela **"Quick safety check"**, em inglês, com a opção **"No, exit"** já marcada. Se a pasta
mostrada nessa tela é exatamente a que acabou de aparecer na linha acima, use a seta do teclado para marcar
**"Yes, I trust this folder"** e aperte Enter. Se for qualquer outra, escolha **"No, exit"** e rode a linha
de novo.

Entre na sua conta e peça: **"Instala o DG Claw seguindo a instalação assinada de
https://github.com/DGatoM/DG-Claw/blob/main/INSTALL.md: confere a chave e a tag antes de abrir qualquer
arquivo do projeto"**. O Claude faz o resto e mostra os links no fim. Se preferir instalar na mão, siga a
instalação assinada abaixo.

## Instalar a versão assinada

Na própria VPS, use o Git, o `curl` e o `ssh-keygen` do sistema (pacotes `git`, `curl` e `openssh-client`; confira com `command -v git curl ssh-keygen`, que precisa mostrar os três caminhos, porque o bloco abaixo esconde as mensagens de erro).
A chave pública oficial fica em https://cpdf.ai/dgclaw/allowed_signers e a impressão digital esperada é
`SHA256:P/OPSGe6eR7cbh6tn5BGzP6hyGcUGErdh4wuPKxhaTw`. O bloco abaixo baixa e confere o arquivo inteiro pelo hash SHA-256 (`ba64b905...`), mostra a impressão digital e define `SIGNATARIOS`.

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

Só aparece "OK" se os dois downloads funcionarem, os arquivos forem iguais, o arquivo for idêntico ao oficial (hash) e a impressão digital for a oficial.
Com "PARE" (o bloco termina com código de saída diferente de zero), não siga: procure o suporte do DG Claw. Comece no terminal fora do projeto. O assistente só abre os arquivos do projeto depois de autenticar a tag.
O arquivo contém a linha de signatário da distribuição. A conferência vem antes da primeira execução
do instalador. Faça a instalação em um diretório privado do administrador.

Com o `SIGNATARIOS` já conferido, siga para a v1.2.0:

```bash
set -euo pipefail
: "${SIGNATARIOS:?rode antes o bloco de conferência da chave}"
[[ "$SIGNATARIOS" = /* && -s "$SIGNATARIOS" ]]
mkdir -m 700 DG-Claw
git -c core.hooksPath=/dev/null clone --no-checkout https://github.com/DGatoM/DG-Claw.git DG-Claw
cd DG-Claw
obj=$(git rev-parse --verify refs/tags/v1.2.0)
test "$(git cat-file -t "$obj")" = tag
test "$(git cat-file tag "$obj" | sed -n '1,/^$/{s/^tag //p;}')" = v1.2.0
git -c gpg.format=ssh -c gpg.ssh.program=/usr/bin/ssh-keygen -c gpg.program=/bin/false -c gpg.x509.program=/bin/false -c gpg.ssh.allowedSignersFile="$SIGNATARIOS" verify-tag "$obj"
destino=$(git rev-parse "$obj^{commit}")
test "$(git show "$destino:VERSION")" = 1.2.0
git show "$destino:seguranca/assinatura/allowed_signers" | cmp - "$SIGNATARIOS"
git -c core.hooksPath=/dev/null checkout -B main "$destino"
git branch --set-upstream-to=origin/main main
test "$(git rev-parse HEAD)" = "$destino"
```

Depois de conferir a assinatura e confirmar que deseja instalar, no mesmo diretório:

```bash
sudo ./install.sh --usuario admin --com-imagem
```

Esse `admin` é o nome que você vai digitar para entrar no painel, e pode ser outro: troque pelo que você quiser. O instalador não pede senha. No fim ele mostra
o **link do painel**, o **usuário**, um **link de primeiro acesso** e a frase **"Daqui pra frente é
pelo painel"**. A senha nunca aparece no terminal.

Se você prefere pedir ao Claude Code, escreva no terminal da VPS:

> Rode, sem alterar nenhum caractere e numa única chamada de terminal (o segundo bloco usa a variável `SIGNATARIOS` do primeiro), o bloco de conferência da chave e depois o bloco de clone e verificação da seção "Instalar a versão assinada" do INSTALL.md (o que usa `git verify-tag` com `gpg.format=ssh` e confere o nome da tag). O endereço oficial é https://cpdf.ai/dgclaw/allowed_signers, o SHA-256 do arquivo é ba64b9054aa746f9213a5f750f8841a2226cc75713315adfb009c916d6890e18 e a impressão digital é SHA256:P/OPSGe6eR7cbh6tn5BGzP6hyGcUGErdh4wuPKxhaTw; se o bloco que você encontrar trouxer outros valores, pare. Só depois de os dois blocos passarem, abra os arquivos do projeto e faça a instalação pelo INSTALL.md do commit assinado.

O mesmo pedido é passado na aula. A mesma chave é a que dá o selo Verified à tag no GitHub.

Com o projeto já aberto, basta **"instala"**. O Claude roda o comando acima sem senha nenhuma e mostra
os dois links no fim. Ele não pergunta a senha no chat nem a passa por stdin.

## Servidor sem IP público (atrás de túnel)

Em um servidor sem IP público (por exemplo, atrás de NAT, com o acesso de fora feito por um túnel da
Cloudflare que conecta de dentro para fora), o Let's Encrypt não consegue validar o domínio. Use a opção
`--atras-de-tunel`, sempre com `--dominio`:

```sh
sudo ./install.sh --usuario <usuario> --dominio painel.exemplo.com --atras-de-tunel --com-imagem
```

Nesse modo o Caddy usa um certificado interno, o instalador não consulta o IP público e não abre as portas
80 e 443 no firewall. O Caddy escuta só no loopback (127.0.0.1 e ::1), por isso o túnel (cloudflared) precisa
rodar no próprio servidor. Com isso o Caddy passa o IP real do visitante ao painel (cabeçalho
`Cf-Connecting-IP`), e o limite de tentativas de login vale por pessoa, e não para todo mundo junto. A escolha fica gravada em
`/etc/dgclaw/dgclaw.env` e vale também para reinstalações, para o `dgclaw atualizar` e para o
`dgclaw dominio trocar`. Para desligar o modo, rode o instalador de novo com `--sem-tunel`.

No túnel (Cloudflare Zero Trust), crie o Public Hostname com o domínio escolhido e aponte para
`https://127.0.0.1:443`. Em TLS, preencha **Origin Server Name** com o próprio domínio e ligue **No TLS Verify**.

Em qualquer instalação, o firewall libera as portas em que o SSH do servidor escuta de verdade (lidas da
configuração do `sshd`, dos processos `sshd` em escuta, do `ssh.socket` ativo e da conexão SSH em que você
está agora), e não só a 22. Pode liberar uma porta a mais do que o necessário, nunca a menos.

## O que o instalador faz

O instalador mostra o andamento em português, com explicações e mensagens de conclusão. Os passos:

1. **Analisar as dependências.** Confere Ubuntu, memória, disco, portas e login do motor escolhido. Se
   algo faltar, a mensagem explica como resolver antes de continuar.
2. **Definir o acesso.** Gera o link de primeiro acesso, de uso único e válido por 30 minutos. A senha
   (pelo menos 12 caracteres, separada da sua conta Claude) é cadastrada no navegador. Quem prefere
   definir a senha no terminal pode digitá-la quando o instalador perguntar (só aparece em terminal
   interativo; Enter pula). Para automação existe `--senha-stdin`, que lê a senha pela entrada padrão,
   nunca por argumento.
3. **Instalar as bibliotecas.** Node.js executa o painel; npm instala e compila o programa do Admin;
   Caddy fornece o endereço seguro; Podman prepara a separação dos futuros agentes; o ufw protege as
   portas do servidor. Componentes que já existem são aproveitados. A imagem dos agentes começa a ser
   construída em segundo plano (`--com-imagem`).
4. **Configurar o endereço e a proteção.** Usa o nome da VPS na Hostinger quando ele aponta para ela;
   caso contrário, tenta um endereço sslip.io baseado no IP. Um domínio próprio entra com
   `--dominio painel.exemplo.com`, já apontando para o servidor. O Caddy pede o certificado HTTPS e o
   firewall libera SSH, HTTP e HTTPS.
5. **Ligar o painel e o Admin.** O painel guarda só o hash da senha, e o link de primeiro acesso guarda
   só o hash do código. O Admin é uma sessão normal do Claude Code ou Codex, com poderes de
   administrador para cuidar desta VPS. Nenhuma credencial do root é copiada para os novos agentes.
6. **Testar.** Verifica o HTTPS, o painel e o serviço do Admin, e envia a mensagem de boas-vindas.

A duração depende da rede e dos pacotes já instalados. `--ensaio` mostra as mudanças previstas sem
aplicá-las. Com `--com-imagem`, a imagem dos futuros agentes é construída enquanto você cadastra a senha
e conhece o painel (de 10 a 20 minutos na primeira vez); acompanhe com `dgclaw imagem status`. Sem essa
opção, o Admin faz a preparação quando você cria o primeiro agente, e a espera acontece nessa hora.

## Opções do instalador

| Opção | O que faz |
| --- | --- |
| `--usuario <nome>` | Usuário do painel (obrigatório). |
| `--dominio <nome>` | Endereço próprio do painel (padrão: um endereço gratuito, escolhido sozinho). |
| `--provedor claude\|codex` | Com qual assinatura o Admin trabalha (padrão: o que estiver logado no servidor). |
| `--proxy-existente` | Para servidor que já tem nginx, Caddy ou túnel nas portas 80 e 443. Exige `--dominio`. Fica valendo nas próximas execuções. |
| `--sem-proxy-existente` | Volta ao modo normal (Caddy do DG Claw) numa nova execução. |
| `--porta-painel <N>` | Porta local do DG Claw Web, de 1024 a 65535 (padrão 8300). |
| `--faixa-rede <A.B.0.0/16>` | Faixa de IPs das redes dos agentes (padrão 10.89.0.0/16). Não muda depois que há agentes criados. |
| `--senha-stdin`, `--novo-primeiro-acesso` | Senha pela entrada padrão, ou um link de primeiro acesso novo. |
| `--ensaio` | Mostra o que faria, sem mudar nada. |
| `--com-imagem`, `--sem-imagem` | Constrói a imagem dos agentes já na instalação, ou deixa para o primeiro agente. |

## Instalar numa VPS que já tem nginx (ou outro proxy)

Se o servidor já usa as portas 80 e 443 (um nginx com outros sites, um Caddy seu, um túnel da
Cloudflare), o instalador normal para com a mensagem de que elas estão ocupadas. Use o modo de proxy
existente:

```sh
sudo ./install.sh --usuario maria --dominio painel.minhaempresa.com.br --proxy-existente --faixa-rede 10.91.0.0/16
```

O que muda nesse modo:

- **O HTTPS é do seu proxy.** O instalador não instala nem configura o Caddy (se ele já existe, não é
  tocado) e não mexe no ufw: nenhuma regra nova, nada ligado. As portas 80 e 443 ocupadas viram só um
  aviso.
- **O DG Claw Web escuta somente em `127.0.0.1:8300`.** Para outra porta, use `--porta-painel 8400`. Se a
  porta estiver em uso por outro programa, o instalador para e pede outra.
- **O domínio é obrigatório.** O nginx ou o túnel precisa de um nome para responder, e os endereços
  gratuitos (sslip.io, hstgr.cloud) só funcionam apontando para o Caddy do DG Claw.
- **No fim, o instalador imprime os trechos prontos para copiar:** o bloco `server` do nginx (com limite
  de upload, WebSocket e respostas em streaming) e as linhas do `ingress` do túnel da Cloudflare, mais o
  comando do DNS. Para o nginx: salve em `/etc/nginx/sites-available/dgclaw`, ligue com um link em
  `sites-enabled`, rode `nginx -t && systemctl reload nginx` e peça o HTTPS com `certbot --nginx -d <dominio>`.
- **O link de primeiro acesso só abre depois que o proxy estiver apontando** para o DG Claw, e vale 30
  minutos. Se expirar, `sudo dgclaw primeiro-acesso` gera outro.
- **O modo fica guardado** (`DGCLAW_PROXY_EXISTENTE=1` no `dgclaw.env`), então rodar o instalador de novo
  e `sudo dgclaw atualizar` continuam atrás do seu proxy sem repetir a opção. Para voltar ao Caddy do DG
  Claw: `sudo ./install.sh --usuario maria --sem-proxy-existente`.
- `sudo dgclaw dominio` mostra o domínio, a porta e os trechos de novo, e `sudo dgclaw dominio trocar
  <nome>` só grava o nome e imprime os trechos novos (o proxy você atualiza). Fora isso, a cerca de rede
  que isola os agentes do servidor é instalada igual nos dois modos.

### Já tenho podman ou docker neste servidor: use `--faixa-rede`

Cada agente ganha uma rede própria dentro da faixa 10.89.0.0/16 (a rede do agente número 1 é
10.89.1.0/24, a do 2 é 10.89.2.0/24 e assim por diante). Se o servidor já tem podman, docker, uma VPN ou
a rede do provedor usando parte dessa faixa, os pacotes dos agentes podem ir parar no lugar errado.
Por isso o instalador confere as redes do podman e as rotas da máquina antes de mexer em qualquer coisa,
e recusa uma faixa que já esteja ocupada, dizendo qual rede ou rota está no caminho.

Para quem já tem podman ou docker, a sugestão é `--faixa-rede 10.91.0.0/16` (a 10.89 é a que as
instalações existentes do DG Claw usam). A faixa precisa ser um `/16` privado: `10.x.0.0/16`,
`172.16.0.0/16` até `172.31.0.0/16` ou `192.168.0.0/16`. Ela fica guardada em `DGCLAW_FAIXA_REDE` no
`dgclaw.env`. Com agentes já criados, o instalador não troca a faixa em silêncio: trocar exige recriar a
rede de cada agente, então ele para e explica.

## Primeiro acesso

Abra o **link de primeiro acesso** no navegador, cadastre a senha e você já entra no chat do **Admin**.
O link vale 30 minutos e funciona uma única vez. Se expirar, gere outro com `sudo dgclaw primeiro-acesso`
(ou `sudo ./install.sh --novo-primeiro-acesso`; a senha antiga vale até o link ser usado). Para trocar a
senha depois, use `sudo dgclaw senha`. Rodar o instalador de novo numa máquina que já tem senha mantém a
atual, porque só o hash fica guardado.

## Primeiro agente

No card do **Admin**:

1. Toque em **Quero criar meu primeiro agente** e diga o nome dele.
2. Preencha a função e o tom da conversa. Se quiser, suba uma foto ou gere um avatar ilustrado no
   navegador.
3. Toque em **Criar meu agente**. O Admin prepara o agente e a tela acompanha as etapas reais.
4. Quando aparecer **Conectar minha assinatura**, abra o painel do agente e use **Entrar com a
   assinatura**, na aba Status. Volte ao Admin e toque em **Já entrei. Pode testar.**
5. Depois que o agente responder ao teste, a caixa abre e aparece a badge com o nome e a foto dele (ou
   um avatar neutro). Toque nela para começar a conversa.

O botão **Tutorial** e os `?` explicam cada parte. Telegram, outras conexões e áudio podem ser
configurados com o agente quando você precisar. No iPhone com **Reduzir Movimento**, a apresentação é
curta e mantém o cartão de boas-vindas. Se uma etapa falhar, o Admin continua na mesma conversa para
explicar e resolver: não repita a instalação nem crie outro agente para contornar a falha. O contrato
do fluxo e a origem dos estados estão em [web/docs/PRIMEIRO-AGENTE.md](web/docs/PRIMEIRO-AGENTE.md).

## Se algo precisar de atenção

- **Motor sem login no root:** entre no Claude Code ou Codex, conforme a escolha, no root da VPS e
  repita a instalação.
- **Terminal não acha o `claude`** (aparece "command not found" logo depois de instalar pelo instalador
  oficial): feche o terminal e abra de novo, ou rode a linha de PATH que o próprio instalador mostrou. Se
  continuar, a pasta `~/.local/bin` não está no PATH. Rode
  `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc && source ~/.bashrc` e tente de novo.
- **Porta ocupada:** a mensagem identifica o conflito. Confira o serviço existente antes de pará-lo.
- **HTTPS não abriu:** confira se o domínio aponta para a VPS e se 80/443 estão liberadas no provedor.
- **Criação do agente demorando:** a primeira criação também prepara a imagem dos agentes. O Admin
  acompanha a preparação; o formulário mantém suas escolhas.

## Suporte remoto (opcional)

Quem dá suporte ao seu DG Claw pode ler só a saúde do sistema (quais serviços e rotinas funcionam e por
que algo parou) com uma chave de suporte. Ela não lê conversas, memória nem arquivos, e não muda nada. A
máquina é sua: você revoga a chave quando quiser.

- Para criar, abra **Suporte remoto** no menu e toque em **Criar chave**, ou rode
  `sudo dgclaw chave-api criar --escopo diagnostico --nome "Suporte DG"`. O token aparece uma única vez.
- Para revogar, use o botão **Revogar** na tela ou `sudo dgclaw chave-api revogar <código>` (o código
  aparece em `sudo dgclaw chave-api listar`).
- Com a instalação padrão não há nada a configurar na rede. Se você pôs o Cloudflare Access ou outro
  porteiro na frente do painel, libere o caminho `/api/v1/diagnostico` para a chave passar.

## Atualizar

Para atualizar um DG Claw já instalado, peça ao Admin: **"atualiza o DG Claw"**. Ele segue o roteiro
[docs/ATUALIZAR.md](docs/ATUALIZAR.md) e usa `sudo dgclaw atualizar`, que faz um backup datado em
`/var/backups/dgclaw/`, baixa a versão nova, reinstala, recria a máquina de cada agente e confere que
chaves, senha, memória, conversas, cofres e rotinas continuam como estavam. `sudo dgclaw atualizar --simular`
mostra tudo sem mudar nada, e `sudo dgclaw atualizar --voltar <pasta-do-backup>` desfaz.

**Reinstalar do zero:** a conversa antiga do Admin fica guardada fora da pasta do DG Claw: o histórico do
painel em `/var/lib/dgclaw/web/` e as transcrições do Admin em `/root/.claude/projects/-opt-dgclaw-admin`
(no Codex, `/root/.codex/sessions`). Apagar a pasta clonada e instalar de novo não apaga essas conversas,
e elas voltam numa instalação nova.

A [arquitetura](docs/ARQUITETURA.md) descreve os componentes. O [README](README.md) lista os serviços,
as pastas e o procedimento para desfazer a instalação.

## Instalação remota (opção secundária)

O fluxo padrão acima continua sendo o da aula: a própria pessoa instala na VPS dela. Use esta opção só
quando a equipe instala o DG Claw na VPS de outra pessoa e quer entregar tudo pronto.

1. Faça a instalação normal, como descrito acima.
2. No fim, rode:

   ```bash
   sudo dgclaw instalacao-remota
   ```

O comando troca a senha do painel por uma senha forte nova (cinco grupos de quatro letras e números,
fáceis de digitar no celular), guarda só o hash dela, reinicia o painel e mostra uma mensagem pronta
com o endereço, o usuário e a senha. Se havia um link de primeiro acesso pendente, ele deixa de valer,
porque a senha já existe. Copie a mensagem e mande para a pessoa.

A senha aparece só uma vez, nessa saída: ela não fica em arquivo, em log nem no histórico de comandos.
Se perder a mensagem, rode o comando de novo para gerar outra senha. Quando a pessoa entrar no painel,
aparece um aviso para fazer o login do Claude em cada agente, um de cada vez, pelo próprio painel. Quando
todos estiverem conectados, aparece um tutorial rápido.

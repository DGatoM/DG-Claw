# A Tela do agente

Todo agente com a imagem com navegador ganha uma **Tela**: um navegador de verdade (Google Chrome em
servidor amd64, Chromium em arm64), numa tela virtual, que o dono abre e usa como se fosse o navegador
dele. A Tela é **interativa**: o dono digita e clica direto nela (noVNC, sem modo só de leitura). O agente
usa o mesmo navegador, já logado, nas automações.

**Como o dono chega nela.** Pelo item **Navegador** do menu de cada agente, na própria
conversa (abre em outra aba o painel do agente já na aba Tela, pelo endereço `<painel>/#aba=tela`), ou pela aba Tela
do painel. O Admin não tem o item: ele não tem navegador. Ao entrar, se a senha da Tela ainda não foi
definida, a aba abre direto no formulário "Primeiro acesso? Crie a senha da Tela" (de 6 a 8 caracteres) e, depois de
gravar, a tela abre sozinha.

Os arquivos da tela do noVNC (`vnc.html`, scripts, estilos) são servidos pelo Web a partir do pacote
`novnc` do próprio servidor, que o instalador coloca no lugar. Eles não vêm do container do agente: o
painel nunca executa, na origem que recebe o cookie do dono, código que veio de dentro de um agente. Sem
o pacote a Tela não abre e o Web responde com o caminho exato que falhou, sem dar comando nenhum, e aponta a
seção [Reparo do noVNC](#reparo-do-novnc) deste documento. Quem confere é o Web, a cada abertura da Tela: ele
compara o `vnc.html` e os módulos que a página usa com o registro do pacote. O instalador olha o estado
real do pacote no dpkg: instalado (inclusive retido) fica como está, instalação interrompida e pasta
`/usr/share/novnc` que já existe sem o pacote viram só um aviso apontando a mesma seção, e só um pacote
ausente, com o caminho livre, é instalado.

## Para que serve

- **O dono faz os logins dos sistemas.** Site com usuário, senha, 2FA ou captcha: o dono entra
  pela Tela, com o teclado dele. A senha não passa pela conversa nem fica em arquivo do agente.
- **O agente trabalha logado.** Depois do login, as automações conectam nesse Chrome e usam a sessão
  que já existe.
- **Tudo viaja junto.** Os logins ficam no perfil `/home/agente/.tela-chrome`, que está na casa do
  agente. Quando a casa é transferida ao cliente, os logins vão com ela.
- Site com anti-robô recusa Chrome headless. Por isso a Tela é um Chrome com janela, não headless.

## Arquitetura

```
 dono (navegador)
   |  HTTPS + login do painel
   v
 painel / web do DG Claw  --- proxy autenticado: <base>/tela/websockify
   |  (a web/ do DG Claw já repassa WebSocket em /p/<agente>/)
   v
 container do agente
   websockify (noVNC)   127.0.0.1:6080   <- só localhost
   x11vnc               127.0.0.1:5901   <- só localhost, -rfbauth
   Xvfb :1 + fluxbox    tela 1440x900
   Navegador            janela em :1, perfil ~/.tela-chrome, CDP em 127.0.0.1:9222
                        (Google Chrome em amd64; Chromium do Playwright nas outras arquiteturas)
```

As unidades systemd estão em `container/units/`:

| Unidade | O que faz |
| --- | --- |
| `dgclaw-tela.service` | Xvfb `:1` (1440x900x24, sem escutar TCP) e fluxbox. |
| `dgclaw-tela-vnc.service` | x11vnc em `localhost:5901`, com `-xkb` e `-skip_lockkeys` para o teclado. Só sobe se `/home/agente/.dgclaw/tela/vnc.senha` existir. |
| `dgclaw-tela-web.service` | noVNC/websockify em `127.0.0.1:6080`. |
| `dgclaw-tela-chrome.service` | Chama o lançador `dgclaw-tela-navegador`, que abre o navegador com o perfil persistente e o CDP em `127.0.0.1:9222`. |
| `dgclaw-tela-senha.path` e `.service` | Observam o arquivo da senha e reiniciam o x11vnc quando ele muda. |

Existem **duas senhas**, e as duas são necessárias para ver a Tela: o **login do painel** (quem
chega no proxy) e a **senha da Tela** (a do VNC, guardada no `rfbauth`).

## A senha da Tela

- **Nasce na criação.** O `dgclaw agente criar` gera uma senha aleatória de 8 caracteres (sem
  caracteres ambíguos como 0, O, 1, I e l) para cada agente e mostra **uma vez**, num bloco no fim:
  "anote a senha da Tela". Rodar o `criar` de novo não gera outra nem mostra de novo.
- **Agente sem senha.** O `dgclaw agente recriar`, o `reparar` e o `atualizar` **não inventam senha**:
  uma senha escondida seria uma senha que ninguém conhece. Se o agente tem a Tela e a casa dele ainda não
  tem o arquivo da senha, eles imprimem uma linha dizendo que a senha ainda não foi definida e como
  definir (aba Tela do painel, ou `printf '%s\n' "Senha8ch" | dgclaw agente tela-senha <slug>`). O
  `atualizar` junta essas linhas no resumo final, uma por agente ("Tela sem senha: ..."). Enquanto não
  houver senha, a aba Tela do painel abre no formulário para o dono definir.
- **Troca.** O dono troca no painel, aba Tela, ou por API (`PUT <base>/api/tela/senha`). Quem
  administra o servidor troca com `printf '%s\n' "NovaSenha" | dgclaw agente tela-senha <slug>`.
  A senha nova vale na hora e a anterior deixa de abrir.
- **Limite de 8 caracteres.** O VNC só usa os 8 primeiros. Por isso a regra é de 6 a 8 caracteres
  ASCII, e mais que isso é recusado com o motivo (em vez de truncar sem avisar).
- **Só como rfbauth.** O arquivo `home/.dgclaw/tela/vnc.senha` (modo 600, pasta 700, dono do agente)
  guarda 8 bytes cifrados no formato do x11vnc. A senha em texto puro nunca é gravada, nunca vai
  para log e nunca passa por argumento de comando (sempre pelo STDIN). O gravador é
  `panel/bin/tela-senha.js --arquivo <caminho>`.
- **O x11vnc acompanha.** `dgclaw-tela-senha.path` observa o arquivo (`PathChanged`) e reinicia
  `dgclaw-tela-vnc.service`. Isso vale tanto para a troca quanto para a primeira gravação, quando o
  x11vnc ainda não tinha subido por falta do arquivo. Foi descoberto em produção que o x11vnc sobe
  mesmo sem o arquivo de senha, e isso deixaria a tela aberta; por isso a unidade tem
  `ConditionPathExists` e o `-localhost`.

## O navegador da Tela: Google Chrome ou Chromium

O `dgclaw-tela-chrome.service` não chama o Chrome direto: chama o lançador `bin/dgclaw-tela-navegador`
(instalado em `/usr/local/bin`), que escolhe o navegador:

1. **Google Chrome estável**, se `google-chrome-stable` existir (imagem amd64);
2. senão, o **Chromium do Playwright** (`/opt/playwright/chromium-*/chrome-linux*/chrome`), que já faz
   parte da imagem com navegador e existe para arm64, rodando **com janela** (não headless) no `:1`.

Os dois sobem com as mesmas flags (perfil `~/.tela-chrome`, CDP só em `127.0.0.1:9222`, `--no-sandbox`
dentro do container, flags econômicas). Se não houver nenhum dos dois, o lançador sai com o código 78 e
uma mensagem dizendo o que fazer, e a unidade não fica reiniciando em laço.

**arm64.** O Google Chrome só tem pacote para amd64. Antes, o `Containerfile` abortava a construção da
imagem com `COM_NAVEGADOR=1` nessa arquitetura, e quem instalava em arm64 ficava sem imagem nenhuma. Agora
ele instala a Tela inteira (Xvfb, fluxbox, x11vnc, noVNC e websockify) e usa o Chromium. Para o dono é a
mesma Tela; a diferença é que **alguns sites com proteção contra robôs podem tratar o Chromium de outro
jeito** que o Chrome (pedir captcha a mais, por exemplo). A aba Tela mostra um aviso discreto quando esse
é o caso. Não deu para provar a construção em arm64 sem uma máquina arm64; o que está coberto por teste é
a estrutura do `Containerfile` e a execução do trecho de instalação com o `dpkg` respondendo `arm64`.

## Teclado

O x11vnc roda com `-xkb`: ele usa a extensão XKEYBOARD do Xvfb para remapear as teclas que o mapa
americano da tela virtual não tem, que é o caso das letras com acento e do `ç` quando o dono digita
direto pelo noVNC. O pacote `x11-xkb-utils` está na lista de instalação da Tela (já vinha como dependência
do Xvfb). O `-skip_lockkeys` faz o x11vnc ignorar Caps Lock e Num Lock vindos do aparelho: o noVNC já
envia cada letra como maiúscula ou minúscula, e repassar também o Caps Lock trocava uma pela outra. O
Caps Lock do seu teclado continua valendo. O noVNC também reconecta sozinho, com 2 segundos de atraso,
quando o x11vnc reinicia depois de uma troca de senha. Se uma tecla ainda sair errada no seu teclado,
avise: o ajuste seguinte é fixar o layout com `setxkbmap br` na unidade da tela virtual.

## Não aparece a Tela? Confira assim

A aba Tela já mostra a conferência (caixa "Situação" e, embaixo, o que fazer). Do servidor, a mesma
conferência sai com:

```bash
dgclaw agente tela <slug>
```

Uma linha por item, `ok` ou `FALTA` com o que fazer, saída 0 quando está tudo bem, 1 quando algo falta e 2 quando o
agente está desligado. A API `GET <painel>/api/tela` devolve o mesmo em `problemas` (`codigo`, `texto`,
`como_resolver`). As causas, na ordem em que costumam aparecer:

| Causa | O que a conferência diz | O que fazer |
| --- | --- | --- |
| A imagem do agente não tem a Tela | `sem-navegador` | Reconstruir a imagem (`dgclaw imagem construir --agora`) e `dgclaw agente recriar <slug> --forcar`. |
| Senha da Tela nunca definida (o caso mais comum em agente de antes da Tela) | `senha-nao-definida` | Definir na aba Tela do painel, ou `printf '%s\n' "Senha8ch" \| dgclaw agente tela-senha <slug>`. |
| O x11vnc está parado, mesmo com a senha | `vnc-parado` | Esperar uns segundos (ele religa depois de trocar a senha); se continuar, `podman exec dgclaw-<slug> systemctl restart dgclaw-tela-vnc`. |
| O noVNC (websockify) não responde | `websockify-parado` | `systemctl restart dgclaw-tela-web` dentro do agente. |
| O navegador não responde no CDP | `cdp-parado` | `systemctl restart dgclaw-tela-chrome` dentro do agente. |
| Servidor arm64 | `navegador-alternativo` (aviso, não é erro) | Nada a fazer: a Tela usa o Chromium. |

Em todos os casos o log da unidade diz o resto: `podman exec dgclaw-<slug> journalctl -u dgclaw-tela-<parte> -n 30`.

## Reparo do noVNC

Para quem administra o servidor. O apt e o dpkg rodam como root, seguem link de pasta e executam os scripts
do pacote guardados em `/var/lib/dpkg/info`, por isso o reparo só acontece depois de três conferências. Cada
uma imprime uma linha `x` para cada problema e termina com `fim` e o código de saída do `find`. Ela só passa
quando a saída inteira é a linha `fim 0`. Qualquer outra saída (uma linha `x`, ou outro número depois de
`fim`) quer dizer problema ou conferência incompleta: **pare**, sem reparar nada. Nenhuma conferência mostra
nome de arquivo, porque um nome pode ter sido escolhido por outra conta. Elas cobrem só o caminho do noVNC e
os arquivos do pacote; scripts de outros pacotes e a configuração do apt ficam de fora, como em qualquer
outro `apt-get` do servidor.

1. Leia a mensagem da Tela. Ela diz o caminho exato que falhou e o motivo.
2. Confira as pastas do caminho e os arquivos do pacote em `/var/lib/dpkg/info` (link, outro dono, escrita de
   grupo ou outros):

   ```
   sudo find / /usr /usr/share /var /var/lib /var/lib/dpkg /var/lib/dpkg/info -maxdepth 0 \( -type l -o ! -user root -o -perm /022 \) -printf 'x\n' 2>/dev/null; echo "fim $?"
   sudo find /var/lib/dpkg/info -maxdepth 1 -name 'novnc.*' \( ! -type f -o ! -user root -o -perm /022 \) -printf 'x\n' 2>/dev/null; echo "fim $?"
   ```

3. Confira `/usr/share/novnc` e o que está dentro dela, onde o pacote é extraído. O `find` parte de
   `/usr/share` e só entra no noVNC, então uma pasta ausente também dá `fim 0`, e um link (mesmo quebrado)
   no lugar dela dá `x`. Os links de arquivo do próprio pacote (`vnc_auto.html` e, no Ubuntu 24.04,
   `index.html`) não contam:

   ```
   d=/usr/share/novnc; sudo find /usr/share -mindepth 1 \( ! -path "$d" ! -path "$d/*" -prune \) -o \( \( -type l \( ! -user root -o \( ! -path "$d/vnc_auto.html" ! -path "$d/index.html" \) \) \) -o \( ! -type l \( ! -user root -o -perm /022 \) \) \) -printf 'x\n' 2>/dev/null; echo "fim $?"
   ```

   Se o passo 2 ou o 3 não deu `fim 0` e você não sabe por quê, trate o servidor como possivelmente
   comprometido: corrigir a permissão não basta, porque o que estava ali pode ter sido trocado, inclusive os
   scripts do pacote. Se o `/usr/share/novnc` é personalizado ou de outro serviço, guarde-o fora dali você
   mesmo e recomece do passo 2.
4. Com as três conferências em `fim 0`, veja o estado do pacote: `dpkg-query -W -f='${Status}\n' novnc`.

   | Resultado | O que fazer |
   | --- | --- |
   | `install ok installed` | arquivo faltando ou alterado: `sudo apt-get install --reinstall novnc` |
   | `hold ok installed` | instalado e retido: decida sobre a retenção antes de reinstalar |
   | `unpacked`, `half-configured`, `triggers-awaited` ou `triggers-pending` no fim | configuração interrompida: `sudo dpkg --configure novnc` e depois reinstale |
   | `half-installed` no fim | extração interrompida: `sudo apt-get install --reinstall novnc` |
   | sem registro, `not-installed` ou `config-files` | ausente: `sudo apt-get install -y novnc` (ou `sudo dgclaw atualizar`) |
   | qualquer outro resultado | pare |

5. Abra a Tela de novo.

## Variáveis do painel

O painel que roda dentro do agente lê estas variáveis (no `painel.env`). Os valores entre parênteses
são os esperados na imagem do DG Claw.

| Variável | O que é |
| --- | --- |
| `DGCLAW_TELA_NOVNC` | Onde está o noVNC dentro do agente (`http://127.0.0.1:6080`). |
| `DGCLAW_TELA_SENHA_ARQUIVO` | Onde o painel grava o rfbauth (`/home/agente/.dgclaw/tela/vnc.senha`). |
| `DGCLAW_TELA_URL_EXTERNA` | Endereço alternativo da Tela, para fachadas que não repassam WebSocket (ver abaixo). |
| `DGCLAW_TELA_CDP` | Endereço do CDP do navegador (`http://127.0.0.1:9222`). |
| `DGCLAW_TELA_VNC` | Onde o x11vnc escuta, só para a conferência (`127.0.0.1:5901`). |
| `DGCLAW_TELA_UNIDADE` | Arquivo que prova que a imagem tem a Tela ligada, só para a conferência. |
| `DGCLAW_TELA_CHROME` | Caminho do Google Chrome, só para a conferência dizer qual navegador está em uso. |

## Fachadas sem WebSocket: a decisão

O noVNC precisa de WebSocket de ponta a ponta. A web do DG Claw (`/p/<agente>/`) repassa WebSocket,
então a Tela abre normalmente no proxy do painel.

Na VPS do Danilo a fachada dos clientes é outra: o **agents-web** (Next, rota
`/api/meus/agentes/<id>/painel`), que **não repassa WebSocket**. Ali o painel detecta que a sonda
não abriu e oferece o endereço `tela-<slug>.dgmedeiros.com.br`, protegido por **Cloudflare Access**
mais a senha da Tela. Esse endereço é configurado em `DGCLAW_TELA_URL_EXTERNA`. A decisão é
ficar com esse subdomínio e não mexer na fachada.

## Como o agente usa (CDP)

O agente conecta no Chrome da Tela por `playwright connect_over_cdp('http://127.0.0.1:9222')`,
reaproveita `browser.contexts[0]` (onde estão os logins), abre uma página nova e fecha **só a página**,
nunca o navegador. Antes de usar, confere `curl -s 127.0.0.1:9222/json/version`. Quando trava em um
login, pede ao dono que entre pela Tela (a um colaborador, que não vê a Tela, entrega um recado pronto para
encaminhar ao dono) e nunca pede a senha na conversa. O roteiro completo é a
skill `skills/tela/SKILL.md` (`/dgclaw:tela`), e o `CLAUDE.md` do agente aponta para ela.

## Memória

O Chrome pesa. Com a Tela ligada, conte de 1 a 2 GB só para o navegador e as abas, além do runner,
do painel e do Claude Code. O limite de memória que o `dgclaw agente criar` aplica (todo agente recebe a RAM da VPS menos uma reserva para o sistema, como teto de proteção) pode apertar numa VPS com vários agentes e a Tela ligada; para
um agente com Tela, 3 GB é um ponto de partida mais seguro (`podman update --memory 3g
dgclaw-<slug>`). **Meça antes de padronizar:** `podman stats dgclaw-<slug>` com os sites reais abertos.
As flags do Chrome já são econômicas: sem GPU, sem `/dev/shm`, no máximo 4 processos de renderização.

## Segurança

- **Nunca exponha 5901, 6080 nem 9222** fora do container. O x11vnc usa `-localhost`, o websockify
  escuta só em `127.0.0.1:6080` e o CDP em `127.0.0.1:9222`. O container também só publica as portas do
  runner e do painel, em `127.0.0.1`.
- Quem chega de fora passa pelo proxy autenticado do painel (login) e ainda precisa da senha da Tela.
- O CDP dá controle total do Chrome logado. Por isso só o próprio agente o alcança.
- Uma bateria de testes (`tests/tela/rodar.sh`) falha se alguma unidade perder o `-localhost`, o `-rfbauth`,
  o bind em `127.0.0.1` do noVNC e do CDP, ou o `ConditionPathExists` do VNC.
- O navegador roda com `--no-sandbox`, porque no podman com `uidmap` o sandbox do Chrome não sobe. O
  isolamento real é o do container, que já separa o agente do servidor.
- O dono é quem faz os logins. O agente nunca digita senha de sistema e não guarda a de ninguém.

## Como ligar numa instalação existente

O `install.sh` já constrói a imagem com `COM_NAVEGADOR=1` (o padrão desde 17/10/2026), então a
Tela vem na imagem de todo agente. Um agente criado antes desta versão ganha a Tela assim:

1. Atualize o DG Claw, para que a imagem nova seja construída (em arm64 a Tela usa o Chromium; ver
   acima). A instalação padrão, sem flags, prepara o painel e o Admin e **adia a imagem para a criação do
   primeiro agente**; nessa hora a imagem é construída com `COM_NAVEGADOR=1`, ou seja, com a Tela, antes de
   o agente ficar pronto, e o `dgclaw agente criar` gera e mostra a senha da Tela uma vez.
2. `dgclaw agente recriar <slug>`: troca o container pelo da imagem atual sem tocar na casa.
3. Defina a primeira senha da Tela. Pode ser pelo painel (a aba Tela abre direto em "Primeiro acesso? Crie a senha da
   Tela" quando ainda não há senha) ou pelo terminal:
   `printf '%s\n' "Senha8ch" | dgclaw agente tela-senha <slug>`. Enquanto não houver senha, o
   x11vnc não sobe.
4. Dê mais memória, se precisar: `podman update --memory 3g dgclaw-<slug>`. O Chrome pesa, e o
   padrão de 2 GB pode apertar.

## Agentes da VPS (jaula)

Os agentes da VPS do Danilo, em `/srv/agents-jaula`, usam o `Containerfile.tela` próprio e guardam o
rfbauth em `/home/agente/.plataforma/segredos/vnc.senha`. O painel aceita esse caminho por
`DGCLAW_TELA_SENHA_ARQUIVO`. As unidades de lá têm nomes sem o prefixo `dgclaw-` (`tela-vnc.service`
e companhia). Quem migrar um agente da jaula para a imagem do DG Claw troca o caminho para
`/home/agente/.dgclaw/tela/vnc.senha`.

## Tela cheia e conversa ao lado

Com a Tela aberta, o botão **Tela cheia** (ao lado de "Fechar a tela") faz o navegador do agente ocupar a
janela inteira. É só uma classe CSS (`tela-cheia`) no contêiner `#tela-janela`: o iframe do noVNC nunca é
movido nem recriado, porque isso o recarregaria e derrubaria a conexão. A barra de cima (44 px) tem o título,
o botão **Conversa** e o X para sair; a tecla Esc também sai. A rolagem da página fica travada enquanto a tela
cheia está ativa, e a atualização periódica da aba não a derruba. Fechar a tela sai da tela cheia.

- **Camada.** O contêiner usa `position: fixed` com `z-index: 850`: acima do cabeçalho (9), dos modais (100) e
  do painel de sessões (800), e abaixo do tutorial (900), para a visita guiada continuar funcionando.
  Nenhum ancestral do painel tem `transform`, `filter` ou `contain` que quebre o `fixed`.
- **Conversa ao lado.** É um iframe da página da conversa do mesmo agente,
  `/a/<slug>?embutida=1&contexto=tela`, com o slug lido de `/p/<slug>/...` (`slugDoCaminho`). Painel aberto
  por outra fachada, sem `/p/`, fica sem conversa lateral e a barra avisa. Com 900 px ou mais de largura
  (`matchMedia`) a conversa é uma coluna à direita, de `clamp(320px, 30vw, 440px)`, que começa recolhida a cada
  entrada em tela cheia (para não aparecer numa apresentação) e abre pelo botão Conversa. O botão do olho
  (modo sigilo) continua disponível na conversa. Abaixo disso é uma gaveta que desliza da direita por cima da Tela, aberta
  pelo mesmo botão (sem animação com `prefers-reduced-motion`). O iframe da conversa só existe enquanto está à
  vista: nasce ao abrir e é removido do DOM ao recolher a coluna, fechar a gaveta, sair da tela cheia, fechar a
  Tela, mudar a largura ou trocar de seção do painel (`sincronizarConversa`). Assim nenhum quadro escondido segue
  gravando o microfone, tocando áudio ou avisando que o dono está lendo. Fechar a conversa perde o texto que ainda não foi enviado. O modo sigilo é lido de novo ao recriar e
  acompanha a mudança feita em outra janela (evento `storage`). Também recolhe sozinha quando o documento do painel fica
  oculto (outra aba do navegador) e quando a largura cruza os 900px.
- **Agente trabalhando.** A conversa embutida avisa a janela de cima com
  `postMessage({ tipo: 'dgclaw:tela-conversa', ocupado: <boolean> }, location.origin)`. O painel só aceita a
  mensagem da mesma origem, vinda da janela do iframe da conversa, com esse formato exato
  (`mensagemDaConversa`). Com `ocupado: true` as bordas da Tela brilham em azul e a barra mostra "O agente
  está trabalhando".

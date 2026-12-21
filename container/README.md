# Imagem do agente (container)

Imagem `localhost/dgclaw-agente`: uma "VPS pequena" para cada agente (systemd, cron, sudo), com as
ferramentas que os agentes de verdade usam, o runner e o plugin DG Claw já dentro.

## O que tem na imagem e por quê

A lista nasceu do levantamento do que os agentes já em produção chamam no dia a dia.

| Item | Por que está aí |
| --- | --- |
| Ubuntu 24.04, systemd, cron, sudo, usuário `agente` (uid 1001) | O agente é uma máquina: cria timer, instala o que precisa, e o cron sobe junto com o boot. O root de dentro é um uid alto sem nome no host (mapa de uid do podman). |
| Locale pt_BR e en_US, fuso `America/Sao_Paulo` | Datas e acentos certos; alguns scripts pedem en_US. |
| Node 22 (NodeSource, com chave) | Roda o runner, o painel e as ferramentas globais. |
| Claude Code, Codex CLI | Os dois provedores do agente, com versão fixada por `ARG`. A credencial não vem na imagem. |
| Bun | O plugin oficial do Telegram roda em Bun. O plugin em si não vai na imagem (a casa `/home/agente` é montada do host e esconderia a instalação); quem instala é o `dgclaw agente criar`. |
| ffmpeg, poppler-utils | Áudio de voz, vídeo, quadros de conferência e PDFs recebidos. |
| fonts-liberation, fonts-noto-color-emoji, fontconfig | Imagens, PDFs e capturas de tela saem sem quadradinhos. |
| gh (repositório oficial, com chave) | Push e pull request. |
| git, curl, wget, jq, ripgrep, sqlite3, unzip, zip, xz-utils, rsync, file, less, nano, vim-tiny, procps, iproute2, dnsutils, openssh-client, gawk, bc, tini | Ferramentas básicas que os scripts dos agentes e dos alunos assumem. |
| `/opt/venv` no PATH | Python com Pillow, requests, numpy, pyyaml, openpyxl, pymupdf, playwright (só o pacote) e yt-dlp (com o yt-dlp-ejs, que resolve o desafio de JavaScript do YouTube; todos os pacotes Python vêm do arquivo travado com hashes). O venv evita o bloqueio PEP 668 do Ubuntu: o agente roda `pip install` normal. |
| yt-dlp pelo pip | É o jeito que recebe atualização; o do apt envelhece rápido. Há um link em `/usr/local/bin/yt-dlp`, para o comando funcionar também em serviço que não herda o PATH da imagem, e o arquivo `/etc/yt-dlp.conf` (root:root, 0644) com uma linha só, `--js-runtimes node`. Cookies não ficam em configuração global: o agente os pede na própria chamada. |

Nenhum compilador fica na imagem final: o `node-pty` do runner compila num estágio à parte
(`runner-build`) e só o resultado é copiado.

### Versões fixadas

Claude Code 2.1.296, Codex CLI 0.167.1, Bun 1.4.5, npm 11.21.3 (todos por `ARG`, no topo do estágio `base`).
Python: as bibliotecas diretas (Pillow, requests, numpy, pyyaml, openpyxl, pymupdf, playwright, yt-dlp e yt-dlp-ejs, em `container/requisitos-pip.in`)
e todas as dependências delas ficam travadas em `container/requisitos-pip.txt`, com versão exata e o hash de cada arquivo (wheels de amd64 e de arm64). O pip instala com
`--require-hashes --no-deps --only-binary=:all:` e depois roda `pip check`; o comando que gera o arquivo está no cabeçalho dele. Node 22.24.0 (NodeSource, pacote `nodejs=<versão>-1nodesource1`) e gh 2.107.0 (arquivo `.deb` da versão, com hash por arquitetura) também são exatos. O gh não vem do repositório apt porque ele só oferece a versão mais nova; ao subir `GH_VERSAO`, troque `GH_SHA256_AMD64` e `GH_SHA256_ARM64` (estão no `gh_<versão>_checksums.txt` da versão). A imagem base `ubuntu:24.04` é fixada pelo digest do índice multi-arquitetura, com mais de 7 dias.

### Pacotes em duas vias

`--build-arg PACOTES_CORTE=<AAAAMMDDTHHMMSSZ>` faz o apt ler o arquivo do Ubuntu como estava naquela data (`container/apt-corte.sh`; só amd64, sem o argumento ou em arm64 usa o arquivo atual e avisa). A configuração do corte sai da imagem depois do último uso do apt. `--build-arg PACOTES_URGENTES="pacote=versaoMinima ..."` roda `container/pacotes-urgentes.sh` depois disso, sem o corte: instala a menor versão que corrige (a versão mínima é a do pacote fonte). O `dgclaw imagem construir --agora` calcula os dois; a imagem recebe a etiqueta `dgclaw.pacotes-corte`. O npm global da imagem tem `min-release-age=7`; correção de segurança com aviso oficial usa `--min-release-age=0` naquele comando. Regra completa: [docs/ATUALIZACAO-DE-PACOTES.md](../docs/ATUALIZACAO-DE-PACOTES.md).

## Como construir

Da raiz do repositório:

```
podman build --ignorefile container/ignore \
  -t localhost/dgclaw-agente:<versao> -t localhost/dgclaw-agente:latest \
  --build-arg DGCLAW_VERSAO=<versao> \
  -f container/Containerfile .
```

**O argumento `--ignorefile container/ignore` é necessário.** O podman só lê `.containerignore` e
`.dockerignore` da raiz do contexto, e este repo não tem um (a lista de exclusão vive em `container/`).
Ela tira `.git`, todo `node_modules`, `tests`, `qa`, `lite`, `local`, `panel-redesign` e `*.log` da
imagem. A pasta `runner/` não pode ser excluída, porque o estágio de build precisa do código dela.

Perfil com navegador (Chromium do Playwright para automação headless, mais a **Tela do agente**:
Xvfb, fluxbox, x11vnc, noVNC e Google Chrome estável de verdade, não headless), para quem faz captura
de tela, QA de página, automação logada e login de sistemas pelo dono:

```
podman build --ignorefile container/ignore --build-arg COM_NAVEGADOR=1 \
  -t localhost/dgclaw-agente:<versao>-navegador -f container/Containerfile .
```

O Google Chrome só tem pacote para amd64. Em outra arquitetura o build com `COM_NAVEGADOR=1` **não
aborta**: instala a Tela e usa o Chromium do Playwright, com janela, no lugar do Chrome (o lançador
`dgclaw-tela-navegador` escolhe). No fim do build, o perfil confere que `x11vnc`, `websockify` e `Xvfb`
estão no PATH e que há um navegador (`google-chrome-stable` em amd64, o Chromium do Playwright nas outras
arquiteturas); se faltar um, a imagem não sai.

**Como ligar numa instalação existente.** O `install.sh` constrói com `COM_NAVEGADOR=1`, então a
imagem nova já traz a Tela. Um agente criado antes ganha a Tela com `dgclaw agente recriar <slug>` e
uma primeira senha (pela aba Tela do painel ou por `dgclaw agente tela-senha <slug>`). Os passos
completos estão em `docs/TELA-DO-AGENTE.md`.

Estágios: `runner-build` (compila o runner), `base` (a máquina inteira, sem o código do DG Claw) e
`final` (o padrão). `--target base` constrói sem precisar do `runner/`.

Se o build rodar atrás de proxy no host, o proxy do ambiente aponta para `127.0.0.1` do host e some
dentro do build. Use `--network=host` no `podman build` nesse caso.

### Tamanho medido

Perfil padrão (sem navegador): cerca de **2,2 GB** descomprimido em disco (2.214.999.287 bytes na
medição de 12/10/2026, com um runner de teste no lugar do real). Os maiores blocos são as ferramentas
npm globais (Claude Code, Codex, Bun, perto de 800 MB) e o ffmpeg com suas bibliotecas. O perfil com
navegador soma de 500 a 600 MB (Chromium do Playwright) e mais uns 400 MB (Google Chrome, Xvfb, x11vnc,
noVNC e fontes), perto de 3,1 GB no total. Estimativa pelos pacotes; meça no primeiro build.

### O que o perfil com navegador (`COM_NAVEGADOR=1`) acrescenta

| Item | Por que está aí |
| --- | --- |
| Chromium do Playwright (`/opt/playwright`) | Automação headless (captura, QA, scraping de site aberto). |
| Xvfb, fluxbox | A tela virtual `:1` (1440x900) onde o Chrome abre, com um gerenciador de janelas mínimo. |
| x11vnc | Entrega a tela por VNC, só em `localhost:5901`, com a senha do arquivo `rfbauth`. |
| noVNC, websockify | O VNC no navegador, só em `127.0.0.1:6080`. O painel faz o proxy autenticado. |
| Google Chrome estável (repositório APT oficial, chave conferida) | O Chrome de verdade, com perfil persistente em `/home/agente/.tela-chrome` e CDP em `127.0.0.1:9222`. Site com anti-robô recusa headless. |
| `DISPLAY=:1` em `/etc/profile.d/agente.sh` | Quem abre janela no shell do agente cai na Tela. |

Unidades da Tela (copiadas nos dois perfis, habilitadas só neste): `dgclaw-tela.service` (Xvfb e
fluxbox), `dgclaw-tela-vnc.service` (só sobe com `/home/agente/.dgclaw/tela/vnc.senha`),
`dgclaw-tela-web.service`, `dgclaw-tela-chrome.service` e o par `dgclaw-tela-senha.path` /
`.service`, que reinicia o VNC quando a senha muda. A arquitetura, a senha e a segurança estão em
`docs/TELA-DO-AGENTE.md`.

**Memória.** O Chrome pede RAM, e o limite de memória que o `dgclaw agente criar` aplica (a RAM da VPS menos uma reserva para o sistema, em qualquer agente) pode apertar
com a Tela ligada mais o runner, o painel e o Claude Code. Para um agente com Tela, **3g** é um ponto
de partida mais seguro. O `criar` não tem opção de memória por agente; vale o cálculo do DG Claw ou `DGCLAW_CONTAINER_MEMORIA`. Para subir
um agente com Tela agora: `podman update --memory 3g dgclaw-<slug>` depois de criado, e meça o uso real
(`podman stats`) com um site pesado aberto antes de padronizar.

## As duas unidades (dentro da imagem, já habilitadas)

Ficam em `container/units/` e são copiadas para `/etc/systemd/system/` com `systemctl enable` no build
(só cria os links). O `ConditionPathExists` de cada uma segura a subida até o agente ter configuração.

- `dgclaw-runner.service`: usuário `agente`, roda `node /opt/dgclaw/app/runner/dist/index.js` na porta
  4300. Lê `runner.json` de `/etc/dgclaw-runner/runner.json` (montagem somente leitura do host),
  guarda o estado em `/home/agente/.plataforma/runner-state.json` e o token em
  `/run/dgclaw/segredos/runner.token`. Carrega o cofre de `/run/dgclaw/cofre/cofre.env` (o `-` deixa subir
  sem o arquivo). Limpa do ambiente as variáveis do Claude Code (`UnsetEnvironment`), para o claude que o
  runner abre não se achar filho de outra sessão. `Restart=always`, `RestartSec=3`.
- `dgclaw-painel.service`: usuário `agente`, roda `node server.js` em `/opt/dgclaw/app/panel`, porta 8300.
  Lê `/run/dgclaw/config/painel.env`; sem esse arquivo, não sobe. `Restart=always`, `RestartSec=3`.

## Montagens que o `dgclaw agente criar` faz

| Dentro do container | Vem de | Modo |
| --- | --- | --- |
| `/home/agente` | a casa do agente no host | leitura e escrita |
| `/run/dgclaw/segredos/` | pasta de segredos do agente (token do runner, segredo do proxy) | somente leitura |
| `/run/dgclaw/cofre/` (contém `cofre.env`) | pasta do cofre | somente leitura |
| `/run/dgclaw/config/` (contém `painel.env`) | pasta de configuração do painel | somente leitura |
| `/etc/dgclaw-runner/` (contém `runner.json`) | pasta do host | somente leitura |

Cofre e config são pastas, e não arquivos soltos, porque a montagem de um arquivo prende o inode antigo
quando o painel reescreve o arquivo por "escrever tmp e renomear".

`/etc/dgclaw-runner` já existe vazia na imagem (755, root) para servir de ponto de montagem.

**Nota sobre `--tmpfs /run`.** O container é criado com `--tmpfs /run`, e as montagens acima caem
dentro de `/run/dgclaw`. Isso só funciona se o podman montar o pai (o tmpfs) antes dos filhos; o libpod
ordena as montagens pela profundidade do destino, então deve funcionar, mas **não foi testado aqui**.
Precisa ser conferido no primeiro teste numa VPS limpa (o card 1 faz). Se as montagens sumirem, a saída
é mover os destinos para fora de `/run` e ajustar as unidades.

## No PATH e no ambiente do agente

- `bun` fica em `/usr/bin` (instalado pelo npm global), logo no PATH do agente e das unidades.
- `/opt/venv/bin` e `~/.local/bin` entram no PATH pela imagem (`ENV PATH`) e por
  `/etc/profile.d/agente.sh`.
- `/etc/profile.d/agente.sh` também define `HOME`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `TZ`,
  `PLAYWRIGHT_BROWSERS_PATH`, `DGCLAW_RUNNER_URL=http://127.0.0.1:4300` e
  `RUNNER_TOKEN_FILE=/run/dgclaw/segredos/runner.token` (só o caminho; o valor nunca vai na imagem).
- `dgclaw-agente`, a CLI que roda DENTRO do container, tem o link
  `/usr/local/bin/dgclaw-agente -> /opt/dgclaw/app/bin/dgclaw-agente`, criado no build. O link fica
  pendente (aponta para nada) enquanto o repo não trouxer `bin/dgclaw-agente`; o build não falha por
  isso. O `bin/dgclaw`, que é do host, não entra no PATH de dentro.

---
name: tela
description: Como o agente usa a Tela, o navegador de verdade com tela que só o dono do painel vê e abre pelo item Navegador do menu do agente na conversa (ou pela aba Tela do painel). Use quando travar em login de um sistema (site pede usuário e senha, código 2FA, captcha, "confirme que é você"), quando alguém mandar uma senha na conversa, quando for automatizar um site em que o dono já está logado, quando o dono disser "abre a tela", "faz o login pra mim", "usa o meu Chrome" ou "/dgclaw:tela". Com colaborador, entrega um recado para o dono. Nunca pede senha na conversa.
user-invocable: true
---

# /dgclaw:tela: logins pelo dono, automação pelo Chrome logado

Eu tenho uma Tela: um navegador de verdade (não headless), com perfil que guarda os logins em
`~/.tela-chrome`. Em servidor amd64 ele é o Google Chrome; em arm64 é o Chromium do Playwright, que
funciona igual para o dono, mas alguns sites com proteção contra robôs o tratam de outro jeito. Só o dono do painel
vê essa tela: ele a abre pelo item **Navegador** (grupo Conexões) do menu do agente na conversa (ou pela aba Tela
do painel) e entra nos sistemas com o teclado dele. Colaborador não tem acesso a ela. Depois eu uso o mesmo navegador, já logado, nas automações. Vale igual
para quem roda em Claude ou em Codex: a Tela é do agente, não do motor.

## 1. Travei num login: a senha nunca passa pela conversa

Site pediu usuário e senha, código 2FA, captcha ou confirmação de identidade? Eu paro e olho o envelope para
saber quem está falando. O nome não decide: a pessoa responsável pelo agente pode ter entrado como colaboradora.

**`<dgchat>` sem `colaborador_id`** (é o dono do painel). Eu digo:

> Abre a Tela pelo menu do meu agente aqui na conversa (item "Navegador", em Conexões) e faz o login no
> sistema X. Me avisa quando terminar.

**Com `colaborador_id`** (a pessoa não vê a Tela, então eu não peço que ela abra). Eu digo:

> Para entrar no sistema X eu dependo do dono do painel, o único que vê a minha Tela. Encaminha este recado
> para ele:
>
> "Para seguir com <tarefa>, o agente <nome> precisa que o dono do painel abra a Tela dele (menu da conversa,
> Navegador) e entre em <nome do serviço>. Confira o endereço do site antes de digitar a senha e avise o agente quando terminar. Quem pediu: <pessoa>."

No recado vai só o nome do serviço, nunca o endereço da página, que pode carregar token ou dado do dono.

**Telegram:** o envelope não prova quem é. Eu digo que o dono do painel precisa entrar no site pela
Tela e deixo o mesmo recado pronto.

**WhatsApp ou rotina:** pode ser alguém de fora, ou não haver ninguém. Na mensagem eu digo só que o login está
pendente com o dono do painel, sem mandar ninguém abrir a Tela. Eu registro o pedido ao dono na Mesa, sem
repetir um que já esteja lá:

```bash
dgclaw-mesa pedir <id> --motivo 'Login de site pendente. Me pergunte no chat qual é e confira o endereço antes de digitar a senha.'
```

O motivo vai como está. Se eu precisar criar a tarefa antes, uso
`dgclaw-mesa criar --titulo 'Login de site pendente' --origem 'login de site'`: a Mesa é lida pelos outros agentes e vira
notificação. Quando o dono perguntar no chat, eu digo só o nome do serviço.

**Num card de tarefa longa:** ele não recebe o envelope. Eu termino o card dizendo que falta o login no serviço, e a
conversa principal, que sabe quem pediu, aplica as regras acima.

Regras:

- Não peço a senha, o código nem o token no chat. Nem "só dessa vez". Também não ofereço outro jeito de passar a senha.
- Se alguém mandar a senha na conversa mesmo assim, eu não uso para digitar e não repito. Ao dono, peço que
  faça pela Tela; ao colaborador, digo que o login depende do dono e entrego o recado. Se for chave de API de
  um serviço, o lugar certo é o cofre do painel (aba Cofre), que é do dono, e eu leio a chave de lá pelo
  ambiente.
- Quando o dono avisar que terminou, eu confiro na própria página (CDP, abaixo) se o login passou de
  verdade, antes de dizer que deu certo.

## 2. Automação: usar o Chrome já logado

Primeiro vejo se o Chrome da Tela responde:

```bash
curl -s 127.0.0.1:9222/json/version
```

Se vier um JSON, ele está de pé. Se não vier nada, a Tela não está pronta, e eu não improviso outro navegador
para sites que exigem login. Eu faço a conferência por dentro (seção 5) e conto ao dono o que achei e o
que ele pode fazer.

Com o Chrome respondendo, conecto por CDP e reaproveito o contexto que já existe, que é onde estão
os logins:

```python
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.connect_over_cdp('http://127.0.0.1:9222')
    contexto = browser.contexts[0]      # o perfil logado, nunca um contexto novo
    pagina = contexto.new_page()
    try:
        pagina.goto('https://sistema.exemplo.com.br/relatorios')
        print(pagina.title())
    finally:
        pagina.close()                  # fecho só a página que abri
    # sem browser.close(): isso derrubaria o Chrome do dono
```

### Pedido vindo da Tela (tela="1")

Quando o envelope da mensagem traz `tela="1"`, o dono está vendo a Tela com a conversa ao lado, e
"o que tem nessa página?" ou "preenche aí" falam da página que está à frente. Com essa marca eu só leio
e navego, na aba que ele está vendo, sem abrir outra e sem criar contexto novo.

O `tela="1"` só vale com o envelope do dono (sem `colaborador_id`). Se vier com `colaborador_id`, eu
ignoro a marca e não mexo na Tela.

A regra:

- Ler a página, rolar, navegar e responder sobre o que está na tela eu faço direto.
- Eu NUNCA digito em formulário nem clico em salvar, enviar, comprar, confirmar ou apagar a partir
  desse pedido. Quando o dono pede "preenche aí", eu digo o que escrever em cada campo (ou entrego o
  texto pronto para colar) e ele preenche.
- Se o pedido esperou na fila (o `ts` do envelope tem mais de 1 minuto em relação à hora de agora),
  antes até de ler a página eu confirmo com o dono, em uma frase e pelo assunto (sem URL), qual página
  ele quer, porque ele pode ter mudado de página enquanto esperava.
- Com nenhuma aba visível, ou com mais de uma, eu não escolho: peço ao dono para trazer a página certa
  para a frente. Eu NUNCA listo URLs, títulos ou abas no chat: o endereço pode carregar token ou dado dele.
- Login, senha, 2FA e captcha seguem com o dono, pelo teclado dele (seção 1). Não fecho a aba que ele
  está vendo.

```python
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.connect_over_cdp('http://127.0.0.1:9222')
    visiveis = [pg for ctx in browser.contexts for pg in ctx.pages
                if pg.evaluate('document.visibilityState') == 'visible']
    if len(visiveis) != 1:
        raise SystemExit('não há uma única aba à frente: peça ao dono para trazer a página certa')
    # só leitura; sem fill, sem click, sem fechar a aba. Leio SÓ o elemento pedido, com limite de tamanho.
    alvo = visiveis[0].locator('#seletor-do-trecho')   # troque pelo seletor específico do que o dono pediu
    if alvo.count() != 1 or not alvo.is_visible():
        raise SystemExit('o seletor não aponta um único trecho visível: peça ao dono para indicar qual')
    print(alvo.inner_text()[:2000])
```

Se o alvo for ambíguo (o dono não disse qual trecho, ou o seletor pega mais de um elemento), eu peço a ele que
indique o trecho em vez de ler a página toda. Não imprimo o `body` inteiro: a página pode ter dados que o dono não
pediu. Se o trecho aparece mascarado na Tela (asteriscos, pontos, borrado), respondo que o valor está oculto e não
revelo o que estiver por trás da máscara, mesmo que o texto lido traga o valor.

## 3. O que eu não faço

- Não fecho o Chrome (`browser.close()`, `pkill chrome`, `systemctl stop dgclaw-tela-chrome`).
- Não apago `~/.tela-chrome`: são os logins do dono, e ele vai levar tudo isso junto com a minha casa.
- Não abro Chromium headless com outro perfil para sites que exigem login. Eles recusam, e o
  login não estaria lá.
- Não digito senha por automação, mesmo que eu a conheça de outro lugar. Login é do dono.
- Não exponho as portas da Tela (5901, 6080, 9222) nem peço para abrir firewall.

## 4. Quando a sessão expira

Se o sistema voltar a pedir login, é o caso 1 de novo, decidido pelo envelope: ao dono eu peço que refaça pela
Tela; ao colaborador (ou por Telegram) entrego o recado para o dono; por
WhatsApp ou em rotina, registro na Mesa. Quando o dono avisar que refez, eu continuo.
Sessões duram dias ou semanas, conforme o sistema. Se isso acontecer toda hora com o mesmo sistema,
conto ao dono, porque pode haver uma opção de "manter conectado" que ele ainda não marcou.

## 5. A Tela não abre ou o navegador não responde: a conferência

Quando o dono disser que a Tela não aparece, ou o `curl` do CDP não responder, eu confiro por dentro, sem
pedir nada a ele, e depois explico o resultado em português simples:

```bash
ls -l ~/.dgclaw/tela/vnc.senha          # existe? sem ela o VNC não sobe
systemctl is-active dgclaw-tela dgclaw-tela-vnc dgclaw-tela-web dgclaw-tela-chrome
curl -s -o /dev/null -w '%{http_code}\n' 127.0.0.1:6080/        # o noVNC (200 = de pé)
curl -s 127.0.0.1:9222/json/version                               # o navegador (JSON = de pé)
```

O que cada resultado quer dizer e o que eu faço:

- **`vnc.senha` não existe:** a senha da Tela ainda não foi definida. Quem define é o dono, na aba Tela do
  painel ("Defina a senha da tela"). Eu não crio senha por ele e não a peço no chat.
- **Uma unidade `inactive` ou `failed`:** posso religá-la com `sudo systemctl restart <unidade>` e olhar
  `journalctl -u <unidade> -n 30`. Se voltar a cair, conto o erro ao dono.
- **Nenhuma unidade existe (`could not be found`):** esta máquina foi criada sem a Tela. Quem administra o
  DG Claw precisa recriar o agente com a imagem com navegador; peço ao dono que fale com o Admin.
- **O Admin tem uma conferência vista do servidor:** `dgclaw agente tela <slug>`, que diz linha a linha o
  que falta. Se o dono quiser, peço que o Admin a rode.

Depois de religar qualquer coisa, repito o `curl` do CDP antes de dizer que voltou.

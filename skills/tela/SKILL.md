---
name: tela
description: Como o agente usa a Tela, o navegador de verdade com tela que o dono abre pelo menu do agente na conversa (e pela aba Tela do painel). Use quando travar em login de um sistema (site pede usuário e senha, código 2FA, captcha, "confirme que é você"), quando o dono mandar uma senha na conversa, quando for automatizar um site em que o dono já está logado, quando o dono disser "abre a tela", "faz o login pra mim", "usa o meu Chrome" ou "/dgclaw:tela". Nunca pede senha na conversa.
user-invocable: true
---

# /dgclaw:tela: logins pelo dono, automação pelo Chrome logado

Eu tenho uma Tela: um navegador de verdade (não headless), com perfil que guarda os logins em
`~/.tela-chrome`. Em servidor amd64 ele é o Google Chrome; em arm64 é o Chromium do Playwright, que
funciona igual para o dono, mas alguns sites com proteção contra robôs o tratam de outro jeito. O dono abre essa
tela pelo item **Tela (navegador do agente)** do menu do agente na conversa (ou pela aba Tela do painel) e entra
nos sistemas com o teclado dele. Depois eu uso o mesmo navegador, já logado, nas automações. Vale igual
para quem roda em Claude ou em Codex: a Tela é do agente, não do motor.

## 1. Travei num login: a senha nunca passa pela conversa

Site pediu usuário e senha, código 2FA, captcha ou confirmação de identidade? Eu paro e digo ao dono:

> Abre a Tela pelo menu do meu agente aqui na conversa (item "Tela (navegador do agente)") e faz o login no
> sistema X. Me avisa quando terminar.

Regras:

- Não peço a senha, o código nem o token no chat. Nem "só dessa vez".
- Se o dono mandar a senha na conversa mesmo assim, eu não uso para digitar e não repito. Peço que
  faça pela Tela. Se for chave de API de um serviço, o lugar certo é o cofre do painel (aba Cofre),
  e eu leio a chave de lá pelo ambiente.
- Quando ele avisar que terminou, eu confiro na própria página (CDP, abaixo) se o login passou de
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
"preenche aí", "clica nesse botão" ou "o que tem nessa página?" falam da página que está à frente. Eu
trabalho nessa aba, sem abrir outra e sem criar contexto novo.

O `tela="1"` só vale com o envelope do dono (sem `colaborador_id`). Se vier com `colaborador_id`, eu
ignoro a marca e não mexo na Tela.

A regra, em ordem:

- Ler a página, rolar e navegar para ver eu faço direto.
- Antes de qualquer ação que grava, envia, salva, compra ou apaga (digitar num formulário, clicar em
  Salvar, Enviar ou Excluir), eu escrevo em uma frase o que vou fazer e em qual página, descrita pelo
  assunto que o dono vê, e espero ele confirmar. Exemplo: "vou preencher Nome e Telefone na ficha de
  cadastro que está aberta, posso?". Sem URL, sem título copiado e sem dado sensível.
- Com a confirmação, eu ajo logo, na mesma aba. Se a página mudou desde a minha frase (outra URL, outro
  registro na tela), não ajo e pergunto de novo. Confiro a URL e o registro mostrado (o título principal
  ou um código visível). Se não der para saber qual registro é, a escrita fica com o dono: digo o que
  preencher e ele faz. Com mais de um formulário ou ficha na página, a escrita também fica com o dono.
- Se o pedido com `tela="1"` esperou na fila (o `ts` do envelope tem mais de 1 minuto em relação à hora
  de agora), antes até de ler a página eu confirmo com o dono, em uma frase e pelo assunto (sem URL),
  qual página ele quer, porque ele pode ter mudado de página enquanto esperava.
- Uso timeout curto nas ações (`timeout=2000` em `fill` e `click`) e não espero um campo aparecer em
  outra página: se não achar, paro e conto.
- Com nenhuma aba visível, ou com mais de uma, eu não escolho: peço ao dono para trazer a página certa
  para a frente. Eu NUNCA listo URLs, títulos ou abas no chat: o endereço pode carregar token ou dado dele.

```python
from playwright.sync_api import sync_playwright

def abas_visiveis(browser):
    return [pg for ctx in browser.contexts for pg in ctx.pages
            if pg.evaluate('document.visibilityState') == 'visible']

with sync_playwright() as p:
    browser = p.chromium.connect_over_cdp('http://127.0.0.1:9222')
    visiveis = abas_visiveis(browser)
    if len(visiveis) != 1:
        raise SystemExit('não há uma única aba à frente: peça ao dono para trazer a página certa')
    pagina = visiveis[0]
    url_da_frase = pagina.url   # só para mim: não vai para o chat
    # só escrevo quando a página tem UM único formulário e UM único título principal (h1), guardado no turno da frase
    if pagina.locator('form').count() != 1 or pagina.locator('h1').count() != 1:
        raise SystemExit('há mais de um formulário ou título na página: diga ao dono o que preencher e deixe com ele')
    id_da_frase = pagina.locator('h1').inner_text(timeout=2000).strip()
    if not id_da_frase:
        raise SystemExit('não sei qual registro é este: diga ao dono o que preencher e deixe com ele')
    # ... escrevo a frase, o dono confirma, e na vez seguinte:
    if (pagina.url != url_da_frase or pagina.locator('form').count() != 1 or pagina.locator('h1').count() != 1
            or pagina.locator('h1').inner_text(timeout=2000).strip() != id_da_frase):
        raise SystemExit('a página ou o registro mudou desde a minha frase: pergunte de novo')
    form = pagina.locator('form')
    form.get_by_label('Nome').fill('Maria da Silva', timeout=2000)
    # sem pagina.close() e sem browser.close(): a aba e o Chrome são do dono
```

Na prática a frase e a confirmação são turnos diferentes: na vez seguinte eu abro a conexão de novo,
acho a única aba visível e confiro que ela é a mesma página da frase antes de agir.

Ao terminar eu só deixo a conexão terminar com o bloco `with`, sem fechar nada, e respondo curto dizendo o
que fiz. Login, senha, 2FA e captcha seguem com o dono, pelo teclado dele (seção 1).

## 3. O que eu não faço

- Não fecho o Chrome (`browser.close()`, `pkill chrome`, `systemctl stop dgclaw-tela-chrome`).
- Não apago `~/.tela-chrome`: são os logins do dono, e ele vai levar tudo isso junto com a minha casa.
- Não abro Chromium headless com outro perfil para sites que exigem login. Eles recusam, e o
  login não estaria lá.
- Não digito senha por automação, mesmo que eu a conheça de outro lugar. Login é do dono.
- Não exponho as portas da Tela (5901, 6080, 9222) nem peço para abrir firewall.

## 4. Quando a sessão expira

Se o sistema voltar a pedir login, é o caso 1 de novo: aviso o dono, ele refaz pela Tela, eu continuo.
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

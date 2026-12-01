# App Android do DG Claw

## O que é

O DG Claw tem um **app Android oficial**, um só para todo mundo. Você instala da Google Play, abre, digita o
endereço do seu DG Claw (o mesmo que você usa no navegador, por exemplo `claw.suaempresa.com.br`) e o painel abre em
tela cheia, sem barra de endereço, com o ícone na tela inicial. Por dentro é o mesmo site: tudo o que você faz no
painel pelo navegador aparece igual no app. Nada muda para quem não usa o app.

O app não guarda senha, conversa nem chave: ele só guarda o endereço que você digitou, no próprio celular. O painel
abre no Chrome, em tela cheia (tecnologia chamada Trusted Web Activity), e o login é o do painel, como no navegador.

- Identificador do pacote: `ai.cpdf.dgclaw`. Ele é permanente: depois de publicado na Google Play, não muda mais. Foi
  escolhido no formato domínio invertido, a partir do `cpdf.ai`, o domínio da CPDF, que é quem publica o app.
- Código-fonte do app: pasta `app-android/` deste repositório.
- A publicação na Google Play é feita pela CPDF. Enquanto o app não estiver na loja, use a opção avançada, mais
  abaixo, que gera um APK só seu.

## Usar o app oficial

1. Instale o **DG Claw** na Google Play.
2. Abra o app. Na primeira vez ele pede o endereço do seu DG Claw. Digite só o nome do site (o app aceita também
   com `https://` na frente e descarta o que vier depois do nome). Endereço numérico (IP) e porta não são aceitos:
   o app só abre endereços `https` de um nome de domínio.
3. Toque em **Continuar**. O app pergunta ao endereço se ali tem mesmo um DG Claw (um pedido público que só responde
   "sou um DG Claw", sem versão, nome de agente nem dado nenhum) e, se tiver, guarda o endereço e abre o painel.
4. Entre com a senha do painel, como no navegador.

**Confira o endereço letra por letra.** O app abre o painel em tela cheia, sem barra de endereço, e quem escreve um
endereço parecido com o seu e publicar o mesmo selo do app oficial também abre em tela cheia. Por isso, digite o
endereço com atenção e nunca use um endereço que alguém mandou por mensagem. Se a barra de endereço aparecer no topo, o
selo não foi aceito para aquele endereço: não digite senha ali sem conferir o endereço. A cada vez que o app abre, ele
confere de novo que o endereço guardado ainda responde como um DG Claw; se não responder (sem internet, certificado
inválido, redirecionamento, ou o app oficial foi desligado com `DGCLAW_APP_OFICIAL=nao`), o app volta à tela do endereço
com o motivo, e o botão Continuar tenta de novo. O app funciona do Android 7.1 em diante e abre o painel pelo navegador com Trusted Web Activity que o Android escolher (normalmente o Chrome), como qualquer app gerado com o Bubblewrap.

Se aparecer "não parece ser um DG Claw", confira o endereço. Se estiver certo, o seu DG Claw pode ainda não ter esta
versão ou estar com `DGCLAW_APP_OFICIAL=nao`: peça ao Admin para conferir.

**Trocar o endereço:** segure o ícone do app na tela inicial e toque em **Trocar endereço**. A tela de primeiro uso
volta, já com o endereço atual preenchido. Também serve para quem tem mais de um DG Claw.

**Painel atrás de proteção de acesso (por exemplo, Cloudflare Access).** O app confere o endereço com um pedido sem
login. Se uma proteção na frente do painel exigir login até para esse pedido, o app não consegue conferir e mostra o
motivo. Libere o acesso anônimo só para os dois arquivos públicos, `/.well-known/dgclaw.json` e
`/.well-known/assetlinks.json`, e mantenha o resto protegido.

### O selo do domínio (tela cheia, sem barra de endereço)

O Android só abre o app em tela cheia se o seu domínio confirmar que aquele app é dele. A partir desta versão o
**seu DG Claw faz isso sozinho**: ele publica em `https://seudominio/.well-known/assetlinks.json` o selo do app
oficial (pacote `ai.cpdf.dgclaw` e as impressões digitais SHA-256 das chaves oficiais, fixas no código do DG Claw). Enquanto o app
não for publicado na Google Play, a lista oficial está vazia e nenhum selo é publicado por padrão. Para testar o APK de
teste da CPDF, ponha `DGCLAW_APP_OFICIAL_TESTE=sim` no `web.env` da instância de teste e reinicie o painel: isso também
publica a impressão da chave de teste. Nunca ligue isso numa instância de uso real.
Você não precisa fazer nada. Se houver arquivo local do selo (`/etc/dgclaw/app-android/assetlinks.json`, usado para
quem gera o próprio APK, mais abaixo), as entradas dele são somadas às do app oficial.

Quem não quiser o app oficial neste servidor coloca `DGCLAW_APP_OFICIAL=nao` no `web.env` e reinicia o painel. Isso
desliga as duas coisas: o selo oficial e a resposta "sou um DG Claw". O arquivo local do selo continua valendo. O
assetlinks.json é público por natureza (o Android precisa lê-lo sem login) e só contém o identificador e as
impressões públicas do app.

### Avisos (notificações)

No app oficial os avisos do painel chegam como notificações do **Chrome** para o seu site, e não como notificações
do app. O motivo é técnico: o Android só entrega notificações "em nome do app" para o endereço que foi
escolhido na hora de gerar o app, e o app oficial serve a todos os endereços. Para receber, permita as notificações
do site quando o Android perguntar e, no painel, abra **Lembretes**, toque em **Ativar avisos neste aparelho** e confira
com **Mandar aviso de teste**. Quem quer os avisos como notificações do próprio app pode gerar o seu APK (opção
avançada).

### Tela dobrável

O app gira livre: ele acompanha a orientação do aparelho, em pé ou deitado, sem travar. A tela de primeiro uso fica
numa coluna centralizada quando a tela é larga (dobrável aberto, celular deitado). Num celular dobrável, teste nas duas
telas, a externa (menor) e a interna (aberta), e dobre e abra o aparelho com o app aberto. O painel se ajusta ao
tamanho da tela como no navegador. Se algo ficar cortado numa das telas, avise o suporte do DG Claw dizendo o modelo
do aparelho.

## Opção avançada: gerar o seu próprio APK

Faça isto só se quiser o app com **o seu nome, ícone e cores**, os avisos como notificações do próprio app, ou
distribuir por conta própria. Cada APK gerado assim abre um domínio só: o seu. Para o uso normal, o app oficial acima
basta.

### Gerar o APK

O APK é gerado **fora do servidor do DG Claw**, num computador seu (Linux, Mac ou Windows), com o
[Bubblewrap](https://github.com/GoogleChromeLabs/bubblewrap), a ferramenta do Google que empacota um site como app.
O servidor não compila nada: o build baixa centenas de bibliotecas de terceiros (Gradle, Android SDK, pacotes npm),
e rodar isso na VPS, onde o Admin tem acesso de root, colocaria em risco as chaves e as conversas guardadas ali.

Use um computador só seu (não compartilhado com outras contas), como usuário comum (nunca como administrador ou
root), com Node.js 18 ou mais novo. Durante a criação da chave e a assinatura, o Bubblewrap passa a senha da chave
aos programas do Java pela linha de comando, e outra conta no mesmo computador conseguiria lê-la.

```bash
npm install -g @bubblewrap/cli@1.28.0
mkdir dgclaw-app && cd dgclaw-app
bubblewrap init --manifest https://seudominio/manifest.webmanifest
bubblewrap build
```

O `init` faz algumas perguntas. Responda assim:

| Pergunta | Resposta |
| --- | --- |
| Domain | o seu domínio, sem `https://` |
| Application ID | um identificador seu, por exemplo `br.com.seudominio.claw.twa` |
| Display mode | `standalone` |
| Orientation | `default` (o app gira livre, o que importa no celular dobrável) |
| Include support for Play Billing | não |
| Request geolocation permission | não |
| Enable notifications | sim (os avisos do DG Claw chegam como notificações do app) |
| Key store | deixe o Bubblewrap criar uma chave nova e anote a senha num gerenciador de senhas |

Na primeira vez o Bubblewrap oferece baixar o Java e o Android SDK (cerca de 2,5 GB) e pede para aceitar as
licenças do Android SDK. O `build` entrega, na própria pasta `dgclaw-app`, o `app-release-signed.apk` (para instalar direto no celular) e o
`app-release-bundle.aab` (para a Google Play). A versão 1.28.0 foi a usada nos testes do DG Claw; uma versão mais
nova pode funcionar, mas não foi conferida.

Se o `build` falhar, o Bubblewrap pode mostrar a senha da chave no meio da mensagem de erro. Antes de mandar essa
saída para alguém (suporte, Admin, conversa), apague a senha dela.

**Guarde a chave (`android.keystore`) e a senha com backup e nunca as publique.** Sem essa chave você não consegue
atualizar o app: o Android só aceita uma atualização assinada pela mesma chave do app instalado. Quem tiver a chave
consegue publicar um app falso com a sua assinatura. Não coloque a chave no GitHub, em e-mail, em conversa nem no
servidor do DG Claw.

### Ligar o selo do domínio

O Android só abre o app em tela cheia, sem barra de endereço, se o seu domínio confirmar que aquele app é dele.
Essa confirmação é um arquivo que o seu DG Claw publica em `https://seudominio/.well-known/assetlinks.json`, com o
identificador do app e a impressão digital da chave.

1. Descubra a impressão SHA-256 da chave, no seu computador, dentro da pasta do app:
   `keytool -list -v -keystore android.keystore -alias android`. O `keytool` pede a senha da chave (digitada, sem
   aparecer na tela) e mostra uma linha `SHA256:` com 32 pares de letras e números separados por dois-pontos. Essa
   impressão é pública: ela identifica a chave, mas não abre nada.
2. No painel, peça ao Admin para ligar o selo do app Android e passe só duas coisas: o identificador do app (o
   Application ID, por exemplo `br.com.seudominio.claw.twa`) e a impressão SHA-256. O Admin monta o arquivo, grava
   em `/etc/dgclaw/app-android/assetlinks.json` como root (arquivo `644`, pasta `755`) e confere pelo domínio. Não
   cole arquivo nenhum na conversa: o Admin precisa só desses dois dados.
3. Confira abrindo `https://seudominio/.well-known/assetlinks.json` no navegador.

O arquivo tem este formato (o identificador e a impressão abaixo são exemplos):

```json
[{
  "relation": ["delegate_permission/common.handle_all_urls"],
  "target": {
    "namespace": "android_app",
    "package_name": "br.com.seudominio.claw.twa",
    "sha256_cert_fingerprints": ["AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89"]
  }
}]
```

O DG Claw lê o arquivo a cada pedido e só publica se o formato estiver certo: até 10 apps, cada um com até 5
impressões. Se o arquivo não existe, o endereço responde "não encontrada", que é o normal para quem não gerou o
app. Se o arquivo existe e está errado, o painel registra o motivo no log. Esse endereço só existe depois de
`dgclaw atualizar` para uma versão que tenha o app Android.

Quando houver mais de uma chave (a sua e a da Google Play, veja a seção da loja), as impressões ficam todas na
mesma entrada, na lista `sha256_cert_fingerprints`. A cada mudança, passe ao Admin a lista completa do que deve ficar
publicado; ele monta o arquivo inteiro de novo. Sem o selo, o app ainda abre o seu painel, mas com a barra de endereço
do navegador no topo. O painel só publica o arquivo se ele pertencer ao root (uid 0, mesmo que o painel rode com outro usuário) e ninguém mais puder alterá-lo.

**Se a chave do app vazou**, tirar a impressão do selo não basta, porque o celular demora para perceber a mudança (até
7 dias no Android 15 ou mais novo; nas versões anteriores, normalmente só na próxima instalação ou atualização do app).
Desinstale o app dos aparelhos, use o painel pelo navegador enquanto isso, peça ao Admin a lista nova sem a impressão
vazada, gere uma chave nova e um APK novo (com outro identificador de app) e instale de novo. Se essa chave também é a
chave de upload de um app seu na Google Play, peça a troca da chave de upload no Play Console
(https://developer.android.com/studio/publish/app-signing#reset_upload_key).

**Restaurou um backup?** O `dgclaw restaurar` devolve o `/etc/dgclaw` inteiro, inclusive o selo que estava no backup.
Se você retirou uma chave depois daquele backup, peça ao Admin para montar o selo de novo com a lista que vale hoje.

### Instalar no celular

1. Leve o `app-release-signed.apk` da pasta `dgclaw-app` para o celular, de preferência pelo cabo. Se for baixar de um
   link, confira antes de instalar que o arquivo é o mesmo que saiu do seu computador: calcule o SHA-256 dos dois
   (`sha256sum app-release-signed.apk` no computador; no celular, um app de arquivos que mostre o hash) e compare. Um
   APK trocado no caminho poderia imitar a tela de login para roubar a sua senha.
2. Abra o arquivo no celular. O Android pergunta se pode instalar apps desse navegador ou gerenciador de arquivos:
   libere em **Configurações, Segurança, Instalar apps desconhecidos** (o caminho varia conforme a marca) e
   volte a abrir o arquivo.
3. Instale e abra o app. Entre com a senha do painel, como no navegador.
4. Para receber avisos, permita as notificações quando o Android perguntar (se você negou, libere em
   **Configurações, Apps, DG Claw, Notificações**). Depois, dentro do app, abra **Lembretes**, toque em **Ativar
   avisos neste aparelho** e confira com **Mandar aviso de teste**. Sem esse toque o app não recebe avisos com ele
   fechado.

O app não vem da Google Play, por isso o Android mostra o aviso de fonte desconhecida. Depois de instalar, você pode
desligar a permissão de instalar apps desconhecidos.

### Atualizar o app

O app mostra o site ao vivo: quando o DG Claw atualiza, o app já aparece atualizado, sem instalar nada.
Você só precisa gerar um APK novo se mudar o nome, o ícone ou as cores. Para isso, na mesma pasta de antes e com a
mesma chave, rode `bubblewrap update` (ele aumenta o número da versão) e depois `bubblewrap build`. Instale o novo APK
por cima do antigo; os dados não se perdem, porque a chave é a mesma.

**Trocou de domínio?** O app novo precisa da mesma chave e do mesmo identificador para entrar por cima do antigo.
Peça ajuda ao suporte do DG Claw antes de trocar, e mantenha o domínio antigo no seu nome enquanto houver celular com
o app antigo: quem ficar com aquele endereço poderia mostrar uma tela de login falsa a quem ainda usa o app velho.

## Publicar na Google Play

Esta seção vale tanto para quem publica o app oficial (a CPDF) quanto para quem publica um APK próprio.

Para testar no seu celular, o APK basta. A loja só vale a pena quando você quiser distribuir o app para outras pessoas. Estas são as regras em vigor em novembro de 2026; confira as fontes no fim desta seção antes de começar, porque o Google muda essas exigências com frequência.

### 1. Conta de desenvolvedor

- A conta custa **US$ 25, pagos uma vez só**, com cartão de crédito no seu nome (cartão pré-pago não é aceito).
- O Google pede **documento oficial com foto** e confere que o nome bate com o do cartão.
- Escolha entre conta **pessoal** e conta de **organização**. A de organização pede um número D-U-N-S da empresa (gratuito, sai em alguns dias) e fica livre do teste fechado do passo 3.

### 2. O arquivo que vai para a loja

- A loja recebe o **`.aab`** (Android App Bundle), não o `.apk`. O `bubblewrap build` gera os dois.
- App novo precisa mirar o **Android 16 (API 36)**, exigência da loja desde 31/08/2026. O Bubblewrap 1.28.0 já gera o projeto com a API 36.
- Ative a **Assinatura de apps do Google Play** ao criar o app. Ela tem um detalhe que pega muita gente: o Google assina de novo o que você envia, e o app instalado pela loja passa a ter **outra impressão digital**. Copie a impressão SHA-256 que aparece em *Configuração > Integridade do app* e acrescente essa impressão ao `assetlinks.json`, na mesma lista da sua. Sem isso, o app baixado da loja abre com barra de endereço.
  - **No app oficial** (`ai.cpdf.dgclaw`) a impressão da Play não vai para o arquivo local de ninguém: fica fixa em `APP_OFICIAL_IMPRESSOES`, em `web/lib/assetlinks.js`, e chega a todos os DG Claw na próxima atualização. Só entra ali a impressão da **chave de assinatura de apps do Google Play**, que é a que assina o APK distribuído; a chave de upload nunca entra, para que o vazamento dela não dê selo a ninguém em servidor nenhum. Até a primeira publicação a lista oficial está vazia (`TODO`) e a impressão da chave de teste só é publicada com `DGCLAW_APP_OFICIAL_TESTE=sim`; colocar a da Play e apagar a de teste é um passo obrigatório do lançamento.
- **Instalou o APK de teste antes?** Desinstale-o antes de instalar a versão da Play. O Android não deixa um app trocar de assinatura por cima de outro: se a sua chave de teste e a da loja forem diferentes, a instalação falha com erro de conflito. Desinstalar não apaga nada do servidor; o painel e as conversas continuam como estavam.

### 3. Teste fechado (só conta pessoal criada depois de 13/11/2023)

- Antes de liberar o app para o público, ele precisa passar por um **teste fechado com pelo menos 12 testadores**, inscritos **sem interrupção por 14 dias seguidos**. Quem sai e volta perde os dias acumulados.
- Chame uns 15 testadores, para uma desistência não zerar a contagem. Durante os 14 dias, você pode mandar versões novas.
- Depois do teste, peça o acesso de produção no Painel. O Google pergunta como foi o teste e costuma responder em até 7 dias.
- A conta de organização não passa por isso.

### 4. Ficha da loja

Ícone 512x512, imagem de destaque 1024x500, capturas de tela (vale incluir as da tela dobrável aberta), descrição, política de privacidade num endereço público e o questionário de classificação indicativa.

### Verificação de desenvolvedor e o APK fora da loja

- Desde **30/09/2026**, no Brasil, os celulares certificados exigem que o app esteja **registrado por um desenvolvedor verificado**, mas por enquanto só para apps que vêm das lojas participantes. O APK instalado direto (como este de teste) **ainda instala sem registro**.
- A partir de **janeiro de 2027**, o Google começa a estender a regra para **todas as formas de instalação**, de forma gradual, país por país. Quando chegar ao Brasil, o APK avulso de um desenvolvedor não verificado só vai instalar pelo "fluxo avançado" do Android (uma espera de 24 horas, uma vez por aparelho) ou pelo ADB.
- Quem tem conta na Play e já passou pela verificação de identidade pode **registrar o pacote do app** no Play Console, inclusive o que é distribuído fora da loja, e o APK continua instalando normalmente. Leva menos de 10 minutos.
- Para teste e uso próprio sem pagar nada existe a **conta de distribuição limitada** (Android Developer Console): sem taxa e sem documento, para até 50 aparelhos autorizados.

### Fontes

- Taxa e cadastro da conta: https://support.google.com/googleplay/android-developer/answer/6112435
- Teste fechado de 12 testadores por 14 dias: https://support.google.com/googleplay/android-developer/answer/14151465
- API exigida pela loja: https://support.google.com/googleplay/android-developer/answer/11926878
- Verificação de desenvolvedor, calendário de 2027: https://developer.android.com/blog/posts/android-developer-verification-2027
- Verificação de desenvolvedor, guia: https://developer.android.com/developer-verification

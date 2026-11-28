# App Android do DG Claw

## O que é

É um app Android que abre o seu DG Claw em tela cheia, sem barra de endereço, com o ícone dele na tela
inicial do celular. Por dentro é o mesmo site: tudo o que você faz no painel pelo navegador aparece igual no
app, e as notificações do DG Claw chegam como notificações do app. Nada muda para quem não gera o app.

Cada instalação do DG Claw tem o seu próprio domínio, por isso o app é gerado por instalação: o APK que você
gera abre o seu domínio e só ele. Isso não substitui o navegador, que continua funcionando do mesmo jeito.

## Gerar o APK

O APK é gerado **fora do servidor do DG Claw**, num computador seu (Linux, Mac ou Windows), com o
[Bubblewrap](https://github.com/GoogleChromeLabs/bubblewrap), a ferramenta do Google que empacota um site como app.
O servidor não compila nada: o build baixa centenas de bibliotecas de terceiros (Gradle, Android SDK, pacotes npm),
e rodar isso na VPS, onde o Admin tem acesso de root, colocaria em risco as chaves e as conversas guardadas ali.

No seu computador, como usuário comum (nunca como administrador ou root), com Node.js 18 ou mais novo:

```bash
npm install -g @bubblewrap/cli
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
licenças do Android SDK. O `build` entrega o `app-release-signed.apk` (para instalar direto no celular) e o
`app-release-bundle.aab` (para a Google Play). Ele também imprime a impressão SHA-256 da chave, que você vai usar
no próximo passo.

**Guarde a chave (`android.keystore`) e a senha com backup e nunca as publique.** Sem essa chave você não consegue
atualizar o app: o Android só aceita uma atualização assinada pela mesma chave do app instalado. Quem tiver a chave
consegue publicar um app falso com a sua assinatura. Não coloque a chave no GitHub, em e-mail, em conversa nem no
servidor do DG Claw.

## Ligar o selo do domínio

O Android só abre o app em tela cheia, sem barra de endereço, se o seu domínio confirmar que aquele app é dele.
Essa confirmação é um arquivo que o seu DG Claw publica em `https://seudominio/.well-known/assetlinks.json`, com o
identificador do app e a impressão digital da chave.

1. Gere o arquivo no seu computador, dentro da pasta do app: `bubblewrap fingerprint generateAssetLinks`. Ele cria
   o `assetlinks.json`. O arquivo só tem o identificador do app e a impressão pública da chave, nada secreto.
2. Leve o arquivo para o servidor e grave em `/etc/dgclaw/app-android/assetlinks.json`, ou peça ao Admin para
   gravar o conteúdo que você colar na conversa.
3. Confira abrindo `https://seudominio/.well-known/assetlinks.json` no navegador.

O DG Claw lê o arquivo a cada pedido e só publica se o formato estiver certo: até 10 apps, cada um com até 5
impressões. Se o arquivo não existe, o endereço responde "não encontrada", que é o normal para quem não gerou o
app. Se o arquivo existe e está errado, o painel registra o motivo no log. Esse endereço só existe depois de
`dgclaw atualizar` para uma versão que tenha o app Android.

Quando houver mais de uma chave (a sua e a da Google Play, veja a seção da loja), as impressões ficam todas na
mesma entrada, na lista `sha256_cert_fingerprints`. Ao gravar um arquivo novo, mantenha as impressões que já
estavam lá. Sem o selo, o app ainda abre o seu painel, mas com a barra de endereço do navegador no topo.

## Instalar no celular

1. Leve o arquivo `.apk` de `saida/` para o celular (por exemplo, baixando de um link seu ou pelo cabo).
2. Abra o arquivo no celular. O Android pergunta se pode instalar apps desse navegador ou gerenciador de arquivos:
   libere em **Configurações, Segurança, Instalar apps desconhecidos** (o caminho varia conforme a marca) e
   volte a abrir o arquivo.
3. Instale e abra o app. Entre com a senha do painel, como no navegador.
4. Para receber avisos, permita as notificações quando o Android perguntar. Se você negou, libere em
   **Configurações, Apps, DG Claw, Notificações**.

O app não vem da Google Play, por isso o Android mostra o aviso de fonte desconhecida. Depois de instalar, você pode
desligar a permissão de instalar apps desconhecidos.

## Atualizar o app

O app mostra o site ao vivo: quando o DG Claw atualiza, o app já aparece atualizado, sem instalar nada.
Você só precisa gerar um APK novo se mudar o nome, o ícone, as cores ou o domínio. Para isso, na mesma pasta de
antes e com a mesma chave, rode `bubblewrap update` (ele aumenta o número da versão) e depois `bubblewrap build`.
Instale o novo APK por cima do antigo; os dados não se perdem, porque a chave é a mesma.

## Tela dobrável

O app gira livre: ele acompanha a orientação do aparelho, em pé ou deitado, sem travar. Num celular dobrável,
teste nas duas telas, a externa (menor) e a interna (aberta), e dobre e abra o aparelho com o app aberto. O painel
se ajusta ao tamanho da tela como no navegador. Se algo ficar cortado numa das telas, avise o suporte do DG Claw
dizendo o modelo do aparelho.

## Publicar na Google Play

Para testar no seu celular, o APK basta. A loja só vale a pena quando você quiser distribuir o app para outras pessoas. Estas são as regras em vigor em novembro de 2026; confira as fontes no fim desta seção antes de começar, porque o Google muda essas exigências com frequência.

### 1. Conta de desenvolvedor

- A conta custa **US$ 25, pagos uma vez só**, com cartão de crédito no seu nome (cartão pré-pago não é aceito).
- O Google pede **documento oficial com foto** e confere que o nome bate com o do cartão.
- Escolha entre conta **pessoal** e conta de **organização**. A de organização pede um número D-U-N-S da empresa (gratuito, sai em alguns dias) e fica livre do teste fechado do passo 3.

### 2. O arquivo que vai para a loja

- A loja recebe o **`.aab`** (Android App Bundle), não o `.apk`. O `bubblewrap build` gera os dois.
- App novo precisa mirar o **Android 16 (API 36)**, exigência da loja desde 31/08/2026. O Bubblewrap 1.28.0 já gera o projeto com a API 36.
- Ative a **Assinatura de apps do Google Play** ao criar o app. Ela tem um detalhe que pega muita gente: o Google assina de novo o que você envia, e o app instalado pela loja passa a ter **outra impressão digital**. Copie a impressão SHA-256 que aparece em *Configuração > Integridade do app* e acrescente essa impressão ao `assetlinks.json`, na mesma lista da sua. Sem isso, o app baixado da loja abre com barra de endereço.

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

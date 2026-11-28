# App Android do DG Claw

## O que é

É um app Android que abre o seu DG Claw em tela cheia, sem barra de endereço, com o ícone dele na tela
inicial do celular. Por dentro é o mesmo site: tudo o que você faz no painel pelo navegador aparece igual no
app, e as notificações do DG Claw chegam como notificações do app. Nada muda para quem não gera o app.

Cada instalação do DG Claw tem o seu próprio domínio, por isso o app é gerado por instalação: o APK que você
gera abre o seu domínio e só ele. Isso não substitui o navegador, que continua funcionando do mesmo jeito.

## Gerar o APK

Peça ao Admin para gerar o app Android do painel, ou rode no terminal do servidor, como root:

```bash
sudo /opt/dgclaw/app/scripts/app-android/gerar-apk.sh --gravar-assetlinks
```

O script lê o domínio de `/etc/dgclaw/dgclaw.env`. Se preferir informar na mão, use `--dominio claw.seudominio.com.br`.
As outras opções são `--nome` (nome do app, até 30 caracteres, padrão "DG Claw"), `--pacote` (identificador do
app, o padrão sai do domínio), `--versao` (número da versão, padrão 1) e `--pasta` (onde guardar tudo). Com
`--so-projeto` o script gera o projeto Android e para, sem compilar.

**Espaço em disco.** A primeira vez baixa cerca de 2,5 GB de ferramentas (Java, Android SDK, Gradle e o
Bubblewrap, que é a ferramenta do Google que empacota o site como app). Confira com `df -h` antes. Os
downloads são conferidos por uma impressão digital fixa dentro do script, e o script avisa que está aceitando as
licenças do Android SDK em seu nome. Só funciona em servidor amd64 (x86_64).

**Onde fica cada coisa.** Tudo vai para uma pasta só, por padrão `$HOME/dgclaw-app-android` (no Admin,
`/root/dgclaw-app-android`), fora do repositório do DG Claw:

| Pasta | O que tem |
| --- | --- |
| `ferramentas/` | Java, Android SDK e Bubblewrap. Pode apagar para liberar espaço; o script baixa de novo quando precisar |
| `chave/` | A chave que assina o app e a senha dela. **É a parte mais importante** |
| `projeto/` | O projeto Android gerado |
| `saida/` | O APK pronto (`dgclaw-<pacote>-v<versão>.apk`), o `.aab` quando sair, e o `assetlinks.json` |

**Guarde a pasta `chave/` com backup e nunca a publique.** Sem essa chave você não consegue atualizar o app: o
Android só aceita uma atualização assinada pela mesma chave do app instalado. Quem tiver essa pasta consegue
publicar um app falso com a sua assinatura. Não coloque a pasta no GitHub, em e-mail nem em conversa. Se o script
achar uma chave que já existe, ele a reaproveita.

## Ligar o selo do domínio

O Android só abre o app em tela cheia, sem barra de endereço, se o seu domínio confirmar que aquele app é dele.
Essa confirmação é um arquivo que o seu DG Claw publica em
`https://seudominio/.well-known/assetlinks.json`, com a impressão digital da chave do app.

- Com `--gravar-assetlinks` (como root), o script grava o arquivo em `/etc/dgclaw/app-android/assetlinks.json` e
  confere pelo domínio se ele já responde.
- Sem essa opção, o script não escreve fora da pasta dele e imprime o comando para copiar o `saida/assetlinks.json`
  para o mesmo lugar.

O DG Claw lê o arquivo a cada pedido e só publica se o formato estiver certo. Se o arquivo não existe, o endereço
responde "não encontrada", que é o normal para quem não gerou o app. Se o arquivo existe e está errado, o painel
registra o motivo no log; gere de novo com o script. Esse endereço só existe depois de `dgclaw atualizar` para uma
versão que tenha o app Android.

Se você trocar a chave do app (por exemplo, apagando a pasta `chave/`), gere o arquivo de novo e grave outra vez.
Sem o selo, o app ainda abre o seu painel, mas com a barra de endereço do navegador no topo.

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
Você só precisa gerar um APK novo se mudar o nome, o ícone, as cores ou o domínio, ou quando uma versão nova do DG
Claw avisar disso no CHANGELOG. Para isso:

1. Rode o script de novo com `--versao` maior que a anterior (por exemplo, `--versao 2`), na mesma pasta de antes.
2. Instale o novo APK por cima do antigo. Os dados não se perdem, porque a chave é a mesma.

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

- A loja recebe o **`.aab`** (Android App Bundle), não o `.apk`. O `gerar-apk.sh` deixa os dois em `saida/`.
- App novo precisa mirar o **Android 16 (API 36)**, exigência da loja desde 31/08/2026. O projeto que o script gera já sai com a API 36.
- Ative a **Assinatura de apps do Google Play** ao criar o app. Ela tem um detalhe que pega muita gente: o Google assina de novo o que você envia, e o app instalado pela loja passa a ter **outra impressão digital**. Copie a impressão SHA-256 que aparece em *Configuração > Integridade do app* e acrescente essa impressão ao `assetlinks.json`, ao lado da sua. Sem isso, o app baixado da loja abre com barra de endereço.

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

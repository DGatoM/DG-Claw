# App Android oficial do DG Claw

Um app só para todas as instâncias: a pessoa digita o endereço do próprio DG Claw na primeira vez, o app confere que ali
tem um DG Claw (`/.well-known/dgclaw.json`) e abre o endereço em Trusted Web Activity. Guia para quem usa:
[docs/APP-ANDROID.md](../docs/APP-ANDROID.md).

- Pacote: `ai.cpdf.dgclaw` (permanente depois da primeira publicação). Código em `app/src/main/java/ai/cpdf/dgclaw/`.
- `EnderecoDgClaw` normaliza o que foi digitado e não depende do Android; o teste dele é `tests/app-android/`.
- O app não tem chave de assinatura no repositório. Quem publica assina com a chave de upload da Google Play, guardada
  fora do Git. Nada de `.keystore`, `.jks`, `.apk` ou `.aab` entra aqui (o `.gitignore` já bloqueia).
- Selo do domínio: as impressões SHA-256 oficiais ficam fixas em `web/lib/assetlinks.js` (`APP_OFICIAL_IMPRESSOES`, hoje vazia; a chave de teste só vale com `DGCLAW_APP_OFICIAL_TESTE=sim`).

## Compilar (computador do dono, não o servidor do DG Claw)

Precisa de JDK 17 e Android SDK (plataforma 36, build-tools 36.1.0). O `gradlew` baixa o Gradle 8.11.1 e confere o SHA-256.

```bash
cd app-android
./gradlew assembleRelease bundleRelease
```

Saem `app/build/outputs/apk/release/app-release-unsigned.apk` e `app/build/outputs/bundle/release/app-release.aab`, ainda sem
assinatura. Assine o APK com `zipalign` e `apksigner`, e o AAB com `jarsigner`, usando a sua chave (senha lida de arquivo,
nunca na linha de comando). Aumente `versionCode` em `app/build.gradle` a cada envio para a loja.

## O que ainda depende de uma pessoa

- Preencher `APP_OFICIAL_IMPRESSOES` em `web/lib/assetlinks.js` com a impressão da chave de assinatura de apps da Google Play (não a de upload) e apagar a de teste.
- Testar num aparelho real (celular e dobrável): o app foi compilado e o teste de endereço roda, mas a abertura do
  Trusted Web Activity só se confirma no aparelho.

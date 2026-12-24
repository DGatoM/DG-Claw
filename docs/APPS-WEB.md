# Apps do agente com tela própria

Um agente pode servir um app web dentro do container dele (por exemplo em `127.0.0.1:3000`). O dono publica o app com um clique, e ele passa a abrir num endereço HTTPS próprio, separado do painel, só para o dono.

## Declarar

`.dgclaw/apps.json`, no espaço do agente:

```json
{ "apps": [ { "key": "meu-app", "nome": "Meu app", "icone": "🧩", "tipo": "web", "porta": 3000, "fixar": true } ] }
```

O `fixar` (botão no menu) é lido só na hora de publicar: depois de mudar, despublique e publique de novo.

O app deve escutar em `127.0.0.1`, servir na raiz (`/`) e não precisa de login. Declarar não expõe nada: falta o dono publicar.

## Publicar

Na aba Apps do agente, o dono confere o endereço sugerido e toca em "Publicar este app".

| Instalação | Endereço sugerido | O que o dono precisa fazer |
| --- | --- | --- |
| Gratuito (`sslip.io`, `nip.io`, `hstgr.cloud`) | `<app>-<agente>.<endereço do painel>` | nada |
| Domínio próprio | `<app>-<agente>.<domínio>` (um nível abaixo do domínio) | criar o registro A no DNS |
| `--atras-de-tunel` | idem | criar o nome público no túnel, apontando para `https://127.0.0.1:443` |
| `--proxy-existente` | idem | criar o site no seu proxy, apontando para o socket dos apps |

Subdomínio, e não outra porta: os cookies não são separados por porta.

## Como o pedido chega ao app

```
navegador -> Caddy -> DG Claw Web, socket dos apps (confere o dono) -> painel do agente -> 127.0.0.1:<porta> no container
```

O painel escuta em `127.0.0.1:8300` e não repassa app nenhum. Os apps chegam por um socket Unix próprio, `/run/dgclaw-apps/apps.sock`, que tem só o fluxo de app: não há login, API, `/p/` nem WebSocket nele, e um endereço sem app publicado responde 404. A pasta é do `dgclaw-web.service` (`RuntimeDirectory`, modo 0755, só o root cria arquivo nela) e o socket fica com 0666, para o usuário do Caddy conectar. Quem entra num app é conferido pelo cookie. Se o Web não conseguir criar o socket, o motivo vai para o log (`journalctl -u dgclaw-web`), o painel segue no ar e os endereços dos apps respondem 502.

Os sites do Caddy (só dos apps publicados) usam `reverse_proxy unix//run/dgclaw-apps/apps.sock` e o trecho de nginx usa `proxy_pass http://unix:/run/dgclaw-apps/apps.sock:`. Limite: um proxy próprio que roda em Docker só alcança o socket se a pasta `/run/dgclaw-apps` for montada dentro dele. Se o proxy de um app apontar por engano para a porta do painel, a resposta é 421 com essa explicação. O painel faz o repasse até o container porque é a porta que o container já publica.

O `dgclaw-apps.service` refaz os sites quando o cadastro de apps ou o de agentes muda, quando a aba Apps pede uma nova conferência (arquivo `apps-web-pedido`) e uma vez no boot.

## Quem entra

1. Sem sessão no endereço do app: 401. Numa navegação, a página leva ao painel.
2. O painel confere o login do dono (e o cadeado) e devolve um código de uso único, válido por 60 segundos e só para aquele endereço.
3. O endereço do app troca o código por um cookie próprio (`__Host-dgclaw_app`), que vale 12 horas e morre junto com a sessão do painel.

Colaborador e chave de API não entram. O Admin roda no próprio servidor e não publica apps.

O cadeado (Face ID) é conferido na entrada. Uma entrada já feita continua valendo até a sessão do painel acabar, mesmo que a tela do painel trave.

## Despublicar e reaproveitar um endereço

A sincronização nunca grava o `apps-web.json`. A publicação de um agente removido ou recriado aparece como suspensa (na aba Apps e no `dgclaw app listar`), não recebe site e não impede a troca de domínio; o Web a descarta na próxima publicação, o que libera o endereço. Identidade que não pôde ser lida nunca descarta nada.

Despublicado, o endereço sai do Caddy e responde 404 no socket dos apps. O servidor não guarda lista de endereços antigos: ele pode ser usado de novo, por este ou por outro app. Para o app novo não enxergar o que o anterior guardou no navegador, cada entrada grava o cookie `__Host-dgclaw_pub` com o número da publicação; quando o navegador chega com o número de outra, a resposta manda apagar o armazenamento e o cache daquele endereço (`Clear-Site-Data`).

O endereço de um app publicado não pode virar o endereço do painel (`dgclaw dominio trocar` e `install.sh --dominio` recusam), e nenhum app é publicado no endereço do painel ou nas origens extras.

## Voltar para uma versão sem apps

`dgclaw atualizar --voltar` tira do Caddy os sites dos apps antes de trocar o código. Se algo falhar nisso, a volta segue: a versão antiga não escuta no socket dos apps, e o endereço responde 502. Com `--proxy-existente`, remova os sites dos apps do seu proxy quando quiser.

## Proteções

- O app não recebe o cookie do painel, o cookie do app, o segredo do proxy nem nenhum cabeçalho `X-DGClaw-*` além de `X-DGClaw-App`.
- O app também não recebe as credenciais do proxy de fora: `Authorization`, `Proxy-Authorization`, cabeçalhos `Cf-Access-*` e os cookies `CF_Authorization` e `CF_AppSession`. Um app que use `Authorization` para o próprio login não funciona.
- Toda resposta do app sai com `Cache-Control: private, no-store`, sem os cabeçalhos de cache de CDN.
- A entrada vale só para aquela publicação: publicar de novo pede entrada nova.
- O socket dos apps escolhe o app pelo `Host` (ou pelo `X-Forwarded-Host` de um proxy confiável); nomes diferentes nele são recusados (421).
- O painel recusa pedidos vindos do endereço de um app (cabeçalhos `Origin`, `Referer` e `Sec-Fetch-Site`).
- Escrita no app só com `Origin` igual ao endereço dele.
- O app não consegue gravar cookie para o domínio do painel pelos cabeçalhos, nem limpar os dele. Se ele gravar por JavaScript, o painel prefere a sessão do dono.
- Service worker é recusado.
- Portas de serviço do sistema são recusadas: abaixo de 1024, 4001, 4300 a 4399, 5900 a 6099, 8300 a 8399 e 9222 a 9229. A lista evita engano; a barreira é o clique do dono.
- A aprovação vale para aquele agente, aquela porta e aquele endereço. Se o agente mudar a porta, o dono precisa publicar de novo.
- Se `apps-web.json` ficar ilegível ou tiver um registro com campo inválido, os apps ficam suspensos, os sites saem do Caddy, o arquivo não é mudado e a aba Apps mostra a causa.
- Agente com o cadastro incompleto (sem `runner` ou `agente_id`, por exemplo) fica com o app suspenso, no painel e no `dgclaw app listar`, sem perder a publicação.
- Se o Caddy recusar a configuração nova, os sites anteriores voltam e sai do Caddyfile só a linha `import` que aquela sincronização acrescentou.
- Se o `dgclaw app sincronizar` não conseguir identificar a pasta de dados do Web, ele sai com erro sem mexer no Caddy: os sites continuam como estavam até o `web.env` ser consertado.
- Se o servidor não conseguir ler a identidade de um agente (pasta dele desmontada, por exemplo), o app fica suspenso e a publicação é mantida.
- O endereço sugerido só tira o primeiro nome do endereço do painel quando o restante é claramente o domínio do dono (`empresa.com`, `empresa.com.br`); em domínio compartilhado (`duckdns.org`, `sslip.io`, `github.io` e parecidos) e na dúvida, fica abaixo do endereço inteiro do painel.

## Limites

Sem WebSocket. Envio de até 1 GB por pedido (atrás da Cloudflare no plano grátis, 100 MB). Só o envio de um app, já com a entrada conferida, pode passar de 5 minutos; os demais pedidos são derrubados se o corpo não chegar nesse prazo.

O nome (`key`) de um app web tem até 64 caracteres.

## Administrar no servidor

```
dgclaw app listar
dgclaw app remover <endereço>
dgclaw app sincronizar
```

Com `--proxy-existente`, o trecho de nginx de cada app usa um arquivo próprio (`dgclaw-app-<endereço>`), aponta para o socket dos apps e aceita envio de até 1 GB.

`sincronizar` regrava os endereços no Caddy (`/etc/caddy/dgclaw-apps/apps.caddy`, puxado por uma linha `import` no fim do Caddyfile) e roda sozinho quando uma publicação ou a lista de agentes muda. Atualizar e recriar o agente mantêm o app publicado; remover o agente e o corte de emergência derrubam o endereço.

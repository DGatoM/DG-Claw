# Apps do agente com tela própria

Um agente pode servir um app web dentro do container dele (por exemplo em `127.0.0.1:8765`). O dono publica o app com um clique, e ele passa a abrir num endereço HTTPS próprio, separado do painel, só para o dono.

## Declarar

`.dgclaw/apps.json`, no espaço do agente:

```json
{ "apps": [ { "key": "fabrica", "nome": "Fábrica", "icone": "🎬", "tipo": "web", "porta": 8765, "fixar": true } ] }
```

O app deve escutar em `127.0.0.1`, servir na raiz (`/`) e não precisa de login. Declarar não expõe nada: falta o dono publicar.

## Publicar

Na aba Apps do agente, o dono confere o endereço sugerido e toca em "Publicar este app".

| Instalação | Endereço sugerido | O que o dono precisa fazer |
| --- | --- | --- |
| Gratuito (`sslip.io`, `hstgr.cloud`) | `<app>-<agente>.<endereço do painel>` | nada |
| Domínio próprio | `<app>-<agente>.<domínio>` (um nível abaixo do domínio) | criar o registro A no DNS |
| `--atras-de-tunel` | idem | criar o nome público no túnel, apontando para `https://127.0.0.1:443` |
| `--proxy-existente` | idem | criar o site no seu proxy, apontando para a porta do painel |

Subdomínio, e não outra porta: os cookies não são separados por porta.

## Como o pedido chega ao app

```
navegador -> Caddy -> DG Claw Web (confere o dono) -> painel do agente -> 127.0.0.1:<porta> no container
```

O painel faz o repasse porque é a porta que o container já publica. Nada muda no container, no firewall nem na rede.

## Quem entra

1. Sem sessão no endereço do app: 401. Numa navegação, a página leva ao painel.
2. O painel confere o login do dono (e o cadeado) e devolve um código de uso único, válido por 60 segundos e só para aquele endereço.
3. O endereço do app troca o código por um cookie próprio (`__Host-dgclaw_app`), que vale 12 horas e morre junto com a sessão do painel.

Colaborador e chave de API não entram. O Admin roda no próprio servidor e não publica apps.

O cadeado (Face ID) é conferido na entrada. Uma entrada já feita continua valendo até a sessão do painel acabar, mesmo que a tela do painel trave.

## Endereço usado fica reservado

Todo endereço que um app já usou fica em `apps-web-hosts.json`, na pasta de dados do Web, sem limite e sem apagar. Enquanto não houver app valendo nele, o endereço responde "despublicado", mesmo que `apps-web.json` suma ou tenha uma entrada inválida. Se o próprio histórico ficar ilegível, valem os endereços de `apps-web-status.json` e publicar ou despublicar fica bloqueado até o arquivo ser consertado.

- Só o mesmo app (mesma `key`) do mesmo agente, sem ter sido removido e recriado, volta a um endereço já usado. Os demais recebem 409.
- Se o histórico sumir, ele é reconstruído de `apps-web.json` e `apps-web-status.json`. O endereço que só a situação conhecia fica sem dono e não é reaproveitado.
- Endereços que o painel já usou (cada login do dono e cada `dgclaw dominio trocar`) ficam em `apps-web-dominios.json` e não podem receber app. Eles continuam abrindo como painel enquanto apontarem para ele.
- `dgclaw dominio trocar` recusa um nome que esteja no histórico, também no modo `--proxy-existente`.

## Voltar para uma versão sem apps

A versão antiga mostraria o login do painel em qualquer endereço que chegue até ela. Antes de trocar o código, `dgclaw atualizar --voltar` tira os sites dos apps do Caddy e só segue se o Caddy recarregar. Se não recarregar, a volta para sem mudar o código.

Com `--proxy-existente` os sites são seus: a volta para, lista os endereços e só segue com `--mesmo-assim`, depois de você tirá-los do proxy. A mesma opção também aceita perder do painel os agentes criados depois do backup, quando for o caso.

A volta automática (atualização que falhou) não usa `--mesmo-assim`. Nesse caso ela não volta: a versão nova continua instalada e a mensagem lista os sites e o comando para voltar à mão.

## Proteções

- O app não recebe o cookie do painel, o cookie do app, o segredo do proxy nem nenhum cabeçalho `X-DGClaw-*` além de `X-DGClaw-App`.
- O app também não recebe as credenciais do proxy de fora: `Authorization`, `Proxy-Authorization`, cabeçalhos `Cf-Access-*` e os cookies `CF_Authorization` e `CF_AppSession`. Um app que use `Authorization` para o próprio login não funciona.
- Toda resposta do app sai com `Cache-Control: private, no-store`, sem os cabeçalhos de cache de CDN.
- A entrada vale só para aquela publicação: publicar de novo pede entrada nova.
- `X-Forwarded-Host` só vale vindo de proxy confiável. Se os cabeçalhos apontam para endereços diferentes, o pedido é recusado (421).
- Depois do primeiro app publicado, `GET /sair` disparado por outro endereço é recusado.
- O painel recusa pedidos vindos do endereço de um app (cabeçalhos `Origin`, `Referer` e `Sec-Fetch-Site`).
- Escrita no app só com `Origin` igual ao endereço dele.
- O app não consegue gravar cookie para o domínio do painel pelos cabeçalhos, nem limpar os dele. Se ele gravar por JavaScript, o painel prefere a sessão do dono.
- Service worker é recusado. Um endereço despublicado nunca passa a mostrar o painel: ele responde 410 e manda o navegador apagar o armazenamento e o cache daquele endereço (cookies não, porque isso apagaria também os do painel).
- Portas de serviço do sistema são recusadas: abaixo de 1024, 4001, 4300 a 4399, 5900 a 6099, 8300 a 8399 e 9222 a 9229. A lista evita engano; a barreira é o clique do dono.
- A aprovação vale para aquele agente, aquela porta e aquele endereço. Se o agente mudar a porta, o dono precisa publicar de novo.

## Limites

Sem WebSocket. Envio de até 1 GB por pedido (atrás da Cloudflare no plano grátis, 100 MB). Só o envio de um app, já com a entrada conferida, pode passar de 5 minutos; os demais pedidos são derrubados se o corpo não chegar nesse prazo.

O nome (`key`) de um app web tem até 64 caracteres.

## Administrar no servidor

```
dgclaw app listar
dgclaw app remover <endereço>
dgclaw app sincronizar
```

Com `--proxy-existente`, o trecho de nginx de cada app usa um arquivo próprio (`dgclaw-app-<endereço>`), com envio de até 1 GB, para não substituir o site do painel.

`sincronizar` regrava os endereços no Caddy (`/etc/caddy/dgclaw-apps/apps.caddy`, puxado por uma linha `import` no fim do Caddyfile) e roda sozinho quando uma publicação ou a lista de agentes muda. Atualizar e recriar o agente mantêm o app publicado; remover o agente e o corte de emergência derrubam o endereço.

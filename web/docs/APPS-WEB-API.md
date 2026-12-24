# API dos apps com tela própria

Publica os apps web que os agentes declaram. Só o dono, com a sessão do painel (cookie). Chave de API, caixa dos agentes e colaborador são recusados. Toda escrita exige `Origin` igual ao endereço do painel.

Como declarar o app e como o acesso funciona: `docs/APPS-WEB.md`.

## Listar

```
GET /api/apps-web?agente=<slug>
```

Resposta: `painel_dominio`; `publicados` (`id`, `agente`, `key`, `porta`, `host`, `url`, `nome`, `fixar`, `situacao` com `estado` e `mensagem`, `instrucoes`); e, com `agente`, `declarados` (`key`, `porta`, `suportado`, `motivo`, `endereco_sugerido`, `instrucoes`). Sem `agente`, vem os publicados de todos.

Estados de `situacao`: `aguardando` (o servidor ainda está configurando), `ativo`, `aguardando_dns`, `proxy_externo`, `erro` e `suspensa` (agente removido, recriado ou sem identidade legível). Um campo `aviso` traz o problema geral (arquivo dos apps inválido, porta fechada), mesmo sem nenhum publicado.

## Publicar

```
POST /api/apps-web
{ "agente": "ana", "key": "fabrica", "porta": 8765, "host": "fabrica-ana.exemplo.com" }
```

O `fixar` é lido do `apps.json` só na publicação; mudar depois só vale ao despublicar e publicar de novo. A `key` e a `porta` precisam ser exatamente as que o agente declara; a `key` tem até 64 caracteres. O `host` é um nome completo em minúsculas, sem porta e diferente do endereço do painel. O endereço de outro app publicado recebe 409.

Se a sessão acabar ou a tela travar enquanto o pedido espera, a resposta é 401 ou 423 e nada é gravado.

## Despublicar

```
DELETE /api/apps-web/<id>
```

O endereço sai do Caddy, responde 404 no socket dos apps e fica livre para outra publicação.

# Frota: cuidar de vários servidores de clientes

`scripts/frota/dgclaw-frota` é para a equipe. Roda na máquina de quem cuida dos servidores (precisa de `bash`, `jq` e `ssh`), nunca dentro de um servidor de cliente. Ele entra por ssh em cada cliente da lista e roda comandos fixos do DG Claw.

## A lista

O caminho padrão é `~/.config/dgclaw-frota/clientes.json` (ou o que estiver em `DGCLAW_FROTA_LISTA`). Há um modelo em `scripts/frota/clientes.exemplo.json`. O arquivo precisa ser um arquivo comum, do seu usuário e com permissão 600 (`chmod 600`); com qualquer outra permissão o programa recusa a lista inteira, porque ela aponta para os servidores e para os arquivos de token. O programa abre o arquivo uma vez, confere dono, permissão e tipo no arquivo já aberto e lê o conteúdo desse mesmo arquivo, para ninguém trocar a lista no meio do caminho. O arquivo do token de diagnóstico segue a mesma regra.

Campos de cada cliente:

| Campo | O que é |
| --- | --- |
| `slug` | nome curto, `^[a-z0-9][a-z0-9-]{1,39}$` |
| `ssh` | alias do `~/.ssh/config` ou `usuario@host`, sem espaço e sem começar por hífen |
| `porta` | porta do ssh (padrão 22) |
| `sudo` | `root` (entra como root), `sudo` (sudo sem senha) ou `sudo-senha` (o cliente é pulado) |
| `ativo` | `false` tira o cliente do `--todos` |
| `url_painel` | opcional, `https://...`, para consultar o diagnóstico |
| `diagnostico_token_arquivo` | opcional, caminho absoluto de um arquivo seu, permissão 600, com o token do diagnóstico |

A chave do servidor precisa já ter sido aceita à mão uma vez (`ssh <destino>`): o programa roda com `StrictHostKeyChecking=yes` e nunca aceita chave sozinho.

## Comandos

- `dgclaw-frota listar`: mostra a lista, sem tocar em servidor.
- `dgclaw-frota estado <slug>|--todos`: só leitura. Mostra versão, branch, a data da última checagem de versão do cliente, se há versão nova, se há personalizações e se elas cruzam com a versão nova (usa `dgclaw atualizar --simular`, que só lê), mais `dgclaw implantacao verificar --so-ler`. Esse modo não roda a checagem de versão, não grava nada, não manda recado ao Admin do cliente e não faz a prova de resposta. Cliente que está "em dia" só aparece assim se a última checagem teve sucesso e tem menos de 26 horas; senão o `estado` diz "última checagem em <data>, velha ou com erro".
- `dgclaw-frota verificar <slug>|--todos [--sem-prova]`: roda `dgclaw implantacao verificar --json` no cliente (com a prova de resposta, salvo `--sem-prova`).
- `dgclaw-frota atualizar <slug>|--todos [--ensaio|--sim] [--sem-prova]`: sem opção, mostra o plano e pede confirmação; sem terminal, recusa sem abrir nenhuma conexão. `--ensaio` só simula. `--sim` confirma e roda `sudo dgclaw atualizar` em cada cliente com novidade, depois a verificação. Cliente já em dia não é atualizado, mas "em dia" exige o `estado.json` do cliente com `erro` nulo e `verificado_em` de menos de 26 horas; sem isso a frota avisa "sem estado atual" e não pula o cliente.

A saída final é uma tabela por cliente. O código de saída é 0 quando nada falhou, 1 quando algum cliente falhou e 2 em erro de uso ou de lista. Cliente pulado não conta como falha, e "parado" só vale para os dois códigos de saída próprios do `dgclaw atualizar` do cliente: **20** (falta o parecer ou o ok do dono) e **21** (uma personalização cruza com a versão nova). Qualquer outro código diferente de 0 é falha do lote.

A verificação aparece com o estado que o cliente devolveu: `ok`, `com avisos`, `inconclusiva` ou `falhou`. Aviso e inconclusiva ficam visíveis e não derrubam o código de saída (confira à mão o que ficou inconclusivo). Verificação indisponível (o ssh caiu, ou a resposta não é o JSON esperado), inclusive a que roda depois da atualização, faz o comando sair com 1.

No `--ensaio` há três resultados distintos: simulação livre, conflito de personalização confirmado (código 21 do cliente) e simulação não concluída, que conta como falha do lote.

## O que ele nunca faz

- Nunca passa `--ok-do-dono`, `--forcar` nem outra opção que contorne as travas do `dgclaw atualizar`. Quando a atualização para por falta do ok do dono, o programa registra "parado" com o motivo e segue para o próximo.
- Nunca monta comando remoto com texto vindo da lista ou do cliente. Do JSON só saem o slug, o destino, a porta e a URL, todos validados, e o destino vai depois de `--`.
- Nunca imprime o que o cliente devolveu sem limpar: caracteres de controle somem e as frases são cortadas.
- Nunca coloca o token em argumento de comando. O diagnóstico lê o arquivo e o entrega ao `curl` pela entrada padrão, só por https, com `curl -q` (sem ler o `.curlrc`) e corpo de no máximo 64 KiB, cortado durante o download. Nenhum texto da resposta vai para a tela nem para o log: o resumo sai só de um estado (`OK`, `AVISO`, `FALHA`, `INCONCLUSIVO`) e de contagens inteiras.

O registro de cada execução fica em `${XDG_STATE_HOME:-~/.local/state}/dgclaw-frota/AAAA-MM-DD.log` (permissão 600, sem token), numa pasta sua com permissão 700. Sem `HOME` válido (e sem `XDG_STATE_HOME`) o programa sai com erro, sem gravar em `/tmp`. Se a pasta existir com dono ou permissão errados, ou se ela ou o arquivo do dia forem link simbólico, o programa recusa gravar.

## Limites

- Uma atualização longa roda em primeiro plano pelo ssh e pode ser interrompida se a conexão cair; o `dgclaw atualizar` guarda backup antes de mexer, e `estado` mostra em que ponto o cliente ficou.
- Cliente com `sudo-senha` é pulado: atualize junto com quem administra o servidor.

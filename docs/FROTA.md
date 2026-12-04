# Frota: cuidar de vários servidores de clientes

`scripts/frota/dgclaw-frota` é para a equipe. Roda na máquina de quem cuida dos servidores (precisa de `bash`, `jq` e `ssh`), nunca dentro de um servidor de cliente. Ele entra por ssh em cada cliente da lista e roda comandos fixos do DG Claw.

## A lista

O caminho padrão é `~/.config/dgclaw-frota/clientes.json` (ou o que estiver em `DGCLAW_FROTA_LISTA`). Há um modelo em `scripts/frota/clientes.exemplo.json`. O arquivo precisa ser do seu usuário e ter permissão 600 (`chmod 600`); com qualquer outra permissão o programa recusa a lista inteira, porque ela aponta para os servidores e para os arquivos de token.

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
- `dgclaw-frota estado <slug>|--todos`: versão, branch, se há versão nova, se há personalizações e se elas cruzam com a versão nova (usa `dgclaw atualizar --simular`, que só lê), mais a verificação sem prova.
- `dgclaw-frota verificar <slug>|--todos [--sem-prova]`: roda `dgclaw implantacao verificar --json` no cliente (com a prova de resposta, salvo `--sem-prova`).
- `dgclaw-frota atualizar <slug>|--todos [--ensaio|--sim] [--sem-prova]`: sem opção, mostra o plano e pede confirmação; sem terminal, recusa sem abrir nenhuma conexão. `--ensaio` só simula. `--sim` confirma e roda `sudo dgclaw atualizar` em cada cliente com novidade, depois a verificação. Cliente já em dia não é atualizado.

A saída final é uma tabela por cliente. O código de saída é 0 quando nada falhou, 1 quando algum cliente falhou e 2 em erro de uso ou de lista. Cliente pulado ou parado pelo próprio `dgclaw atualizar` (que exige o parecer e o ok do dono) não conta como falha.

## O que ele nunca faz

- Nunca passa `--ok-do-dono`, `--forcar` nem outra opção que contorne as travas do `dgclaw atualizar`. Quando a atualização para por falta do ok do dono, o programa registra "parado" com o motivo e segue para o próximo.
- Nunca monta comando remoto com texto vindo da lista ou do cliente. Do JSON só saem o slug, o destino, a porta e a URL, todos validados, e o destino vai depois de `--`.
- Nunca imprime o que o cliente devolveu sem limpar: caracteres de controle somem e as frases são cortadas.
- Nunca coloca o token em argumento de comando. O diagnóstico lê o arquivo e o entrega ao `curl` pela entrada padrão, só por https.

O registro de cada execução fica em `${XDG_STATE_HOME:-~/.local/state}/dgclaw-frota/AAAA-MM-DD.log` (permissão 600, sem token).

## Limites

- Uma atualização longa roda em primeiro plano pelo ssh e pode ser interrompida se a conexão cair; o `dgclaw atualizar` guarda backup antes de mexer, e `estado` mostra em que ponto o cliente ficou.
- Cliente com `sudo-senha` é pulado: atualize junto com quem administra o servidor.

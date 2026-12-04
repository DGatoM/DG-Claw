# Frota: cuidar de vários servidores de clientes

`scripts/frota/dgclaw-frota` é para a equipe. Roda na máquina de quem cuida dos servidores (precisa de `bash`, `jq` e `ssh`), nunca dentro de um servidor de cliente. Ele entra por ssh em cada cliente da lista e roda comandos fixos do DG Claw.

## Como ele entra no cliente

O ssh entra como o usuário da conexão, e esse usuário precisa ser o **root do cliente**. O programa não usa `sudo` e não monta shell privilegiado: ele manda o comando fixo e o roda direto. Se a conexão entrar com outro usuário, o `dgclaw` do cliente recusa (ele exige root) e a frota mostra a falha.

Não ponha a chave da equipe direto no `authorized_keys` do cliente. O acesso de suporte segue o procedimento de [PROJETO-DE-CLIENTE.md](PROJETO-DE-CLIENTE.md): a chave entra com `sudo dgclaw suporte ligar --chave '<linha ssh>' --dias <prazo>`, tem prazo, e o `sudo dgclaw suporte desligar` (ou o vencimento) a revoga. O dono confere com `sudo dgclaw suporte status`, que tem de dizer "suporte: desligado". Uma chave colada à mão fora desse procedimento não é removida pelo `desligar`, e o acesso continuaria depois da entrega.

## A lista

O caminho padrão é `~/.config/dgclaw-frota/clientes.json` (ou o que estiver em `DGCLAW_FROTA_LISTA`). Há um modelo em `scripts/frota/clientes.exemplo.json`. O arquivo precisa ser um arquivo comum, do seu usuário e com permissão 600 (`chmod 600`); com qualquer outra permissão o programa recusa a lista inteira, porque ela aponta para os servidores. O programa abre o arquivo uma vez, confere dono, permissão e tipo no arquivo já aberto e lê o conteúdo desse mesmo arquivo, para ninguém trocar a lista no meio do caminho.

Campos de cada cliente:

| Campo | O que é |
| --- | --- |
| `slug` | nome curto, `^[a-z0-9][a-z0-9-]{1,39}$` |
| `ssh` | alias do `~/.ssh/config` ou `usuario@host` (o usuário é o root do cliente), sem espaço e sem começar por hífen |
| `porta` | porta do ssh (padrão 22) |
| `ativo` | `false` tira o cliente do `--todos` |
| `observacoes` | texto livre, só aparece no `listar` |

Uma lista de uma versão antiga com os campos `sudo`, `url_painel` ou `diagnostico_token_arquivo` é recusada com o motivo: esses campos não existem mais, e é só apagá-los.

A chave do servidor precisa já ter sido aceita à mão uma vez (`ssh <destino>`): o programa roda com `StrictHostKeyChecking=yes` e nunca aceita chave sozinho.

## Comandos

- `dgclaw-frota listar`: mostra a lista, sem tocar em servidor.
- `dgclaw-frota estado <slug>|--todos`: só leitura do que o cliente **já tem registrado**. Mostra versão, commit, a data da última checagem de versão, se há versão nova, quantas personalizações há, mais `dgclaw implantacao verificar --so-ler`. Esse modo não roda a checagem de versão, não roda `git` no cliente, não faz simulação, não grava nada, não manda recado ao Admin do cliente e não faz a prova de resposta. O cruzamento das personalizações com a versão nova só aparece numa simulação, então o `estado` diz "cruzamento não verificado" e aponta o `atualizar <slug> --ensaio` para conferir. Cliente "em dia" só aparece assim quando a checagem do cliente foi uma comparação de verdade: campos válidos, sem erro, de menos de 26 horas e do mesmo commit que está instalado agora. Um `estado.json` vazio, velho, com erro ou de antes de uma reversão aparece como "sem estado atual" ou "incompleto (inconclusivo)".
- `dgclaw-frota verificar <slug>|--todos [--sem-prova]`: roda `dgclaw implantacao verificar --json` no cliente (com a prova de resposta, salvo `--sem-prova`).
- `dgclaw-frota atualizar <slug>|--todos [--ensaio|--sim] [--sem-prova]`: sem opção, mostra o plano e pede confirmação; sem terminal, recusa sem abrir nenhuma conexão. `--ensaio` só simula (`dgclaw atualizar --simular` no cliente). `--sim` confirma e roda `dgclaw atualizar` em cada cliente com novidade, depois a verificação. Cliente já em dia não é atualizado, mas "em dia" exige a mesma checagem válida descrita acima; sem ela a frota avisa "sem estado atual" e não pula o cliente.

A saída vai só para o terminal: o programa não grava log nem guarda estado em disco. Para guardar o resultado, redirecione a saída.

O código de saída é 0 quando nada falhou, 1 quando algum cliente falhou e 2 em erro de uso ou de lista. "Parado" só vale para os dois códigos de saída próprios do `dgclaw atualizar` do cliente: **20** (falta o parecer ou o ok do dono) e **21** (uma personalização cruza com a versão nova). Qualquer outro código diferente de 0 é falha do lote. Quando o cliente para com 20 ou 21 porque há versão nova, o item `atualizacao` da verificação seguinte (que acusa justamente essa versão pendente) não conta como falha do lote; qualquer falha independente continua contando.

A verificação aparece com o estado que o cliente devolveu: `ok`, `com avisos`, `inconclusiva` ou `falhou`. Aviso e inconclusiva ficam visíveis e não derrubam o código de saída (confira à mão o que ficou inconclusivo). O resultado só vale quando o ssh terminou com o código 0 ou 1 (os dois da CLI), o JSON está completo (lista de itens não vazia, cada item com `id` e um estado conhecido) e `.ok` bate com o código de saída e com os itens. Qualquer outra coisa (ssh que caiu depois do JSON, prazo estourado, resposta cortada, estado desconhecido) é `indisponível` e faz o comando sair com 1, inclusive na verificação que roda depois da atualização.

No `--ensaio` há três resultados distintos: simulação livre, conflito de personalização confirmado (código 21 do cliente) e simulação não concluída, que conta como falha do lote. O cliente que não conseguiu ensaiar a reaplicação das personalizações (por exemplo, não criou a worktree de ensaio) sai da simulação com o código **22**, e a frota mostra "cruzamento não verificado": nunca "simulação livre".

## O que ele nunca faz

- Nunca passa `--ok-do-dono`, `--forcar` nem outra opção que contorne as travas do `dgclaw atualizar`. Quando a atualização para por falta do ok do dono, o programa mostra "parado" com o motivo e segue para o próximo.
- Nunca monta comando remoto com texto vindo da lista ou do cliente. Do JSON só saem o slug, o destino e a porta, todos validados, e o destino vai depois de `--`.
- Nunca imprime texto do cliente como orientação: na verificação com falha aparecem só o `id` do item, o agente (validado como nome de agente) e o estado, mais uma orientação fixa da própria frota ("rode `dgclaw implantacao verificar` no servidor do cliente para ver o detalhe"). Os campos `motivo` e `o_que_fazer` vindos do cliente nunca vão para o terminal.
- Nunca usa `sudo`, nunca consulta o painel por HTTP e nunca lê arquivo de token: a frota só fala com o cliente por ssh.
- Nunca roda `git` no cliente fora da atualização ou da simulação que você pediu.

## Limites

- Uma atualização longa roda em primeiro plano pelo ssh e pode ser interrompida se a conexão cair; o `dgclaw atualizar` guarda backup antes de mexer, e `estado` mostra em que ponto o cliente ficou.
- A frota não pula nem trata cliente cujo ssh não entra como root: ajuste a chave de suporte no cliente.

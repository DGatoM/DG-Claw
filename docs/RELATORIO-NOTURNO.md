# Relatório noturno de uso

Para quem dá suporte a distância a um servidor DG Claw em plano de manutenção. Toda noite, o servidor do cliente manda um
relatório com **números** do uso de todos os agentes (o Admin inclusive): quem travou, o que deu certo, quem ficou
frustrado e qual pedido ficou parado na fila. O relatório **vem desligado**. Só
quem está em manutenção liga, com o ok do dono do servidor, porque dados de uso saem da máquina.

## O que NUNCA sai do servidor

Nenhum trecho de conversa, nome de arquivo, comando, endereço de site, e-mail, telefone, CPF, texto de pedido ou texto de
tarefa. A privacidade não depende de um filtro de texto: a saída é montada só de contadores, datas, o nome do agente
(slug) e categorias de uma lista fechada. O texto de cada mensagem é lido, comparado com as listas fechadas e descartado na
mesma hora, sem ser guardado. Quem quiser o nome do agente também escondido liga `ANONIMIZAR_AGENTES=1`: os agentes viram
`agente-1`, `agente-2`, com a correspondência guardada só no servidor (`/var/lib/dgclaw/relatorio-noturno/anonimos.json`, modo
600). Um slug com caractere fora de `a-z 0-9 _ -` também é trocado por `agente-N`.

Tudo o que vem da casa do agente é tratado como não confiável, porque o próprio agente escreve ali. O caminho das sessões de
um agente de trabalho é montado só a partir de `home_host` (o campo `transcripts_dir` do registro não é usado), e cada pasta
do caminho é aberta sem seguir atalho: se qualquer uma for atalho (symlink), o agente é pulado e aparece como `sem_medida`
com o motivo `leitura_negada`. Dentro das sessões, atalho também não é seguido, arquivo com mais de um nome no disco é
recusado e o caminho real precisa ficar dentro da casa do agente. Cada arquivo é lido só pelo final (até 16 MiB), cada agente
tem um teto de 96 MiB lidos (conta o que saiu do disco, inclusive o cabeçalho dos rollouts, o log do runner e a linha cortada que foi descartada) e de 300 mil eventos em memória (ao atingir, a leitura fica marcada como parcial), linha com mais de
1 MiB é pulada, e JSON quebrado vira contagem, nunca erro.

## Como ligar

```
sudo dgclaw relatorio-noturno configurar --perguntar     # apelido, destino, tokens, hora
sudo dgclaw relatorio-noturno rodar --ensaio             # mostra o que mandaria, sem mandar nada
sudo dgclaw relatorio-noturno ligar                      # liga o envio toda noite (padrão 02:30)
sudo dgclaw relatorio-noturno estado                     # o que está configurado e o último envio
sudo dgclaw relatorio-noturno desligar
```

O `desligar` desliga o timer e também para a execução que estiver em andamento, para nada sair depois de o dono revogar. O
`rodar` de verdade (sem `--ensaio`) dispara a mesma unidade do timer e espera ela terminar, para o `desligar` alcançar os dois
caminhos; por isso ele não aceita opções (`--ensaio`, que só mostra, continua chamando o motor direto). Opção que
o comando não conhece (por exemplo `ligar --ensiao`) sai com código 2 antes de qualquer efeito.

A configuração fica em `/etc/dgclaw/relatorio-noturno.conf` (modo 600, `CHAVE=valor`, lido como texto e nunca executado).
O arquivo precisa ser comum, de root e com modo 600 (sem permissão de grupo nem de outros): em qualquer outro caso o relatório
recusa enviar e o `ligar` também, e a mensagem manda reconferir o destino e os chats por uma fonte confiável, recriar o arquivo como root e trocar os tokens que
ficaram legíveis (só ajustar dono e modo não basta). Um BOM no início é ignorado, e uma linha que cita `ANONIMIZAR_AGENTES` fora do
formato exato (por exemplo `export ANONIMIZAR_AGENTES=1`) conta como privacidade inválida. O `configurar --perguntar` recusa
terminal que não consegue esconder a digitação e indica a entrada padrão. A mesma regra de leitura vale para o
`configurar`, que usa o mesmo leitor. Uma chave ausente vale o padrão; uma chave presente com valor inválido (inclusive vazio, ou
com espaço antes do `=`) é erro, e para `ANONIMIZAR_AGENTES` é erro que bloqueia o envio. O instalador cria o arquivo só se ele não existir. Atualizar o DG Claw não religa nem desliga o envio, não troca o horário e
não reescreve o arquivo. O `configurar` troca só as chaves que você mandou e mantém as demais linhas, na ordem. Ele trabalha
com uma trava (`relatorio-noturno.conf.lock`, ao lado do arquivo), então dois `configurar` ao mesmo tempo não perdem nenhuma
mudança. Duas linhas com a mesma chave (no arquivo ou na entrada do `configurar`), ou um arquivo que ficaria maior que 64 KiB depois da mudança, são recusados com a explicação do que arrumar (a
mensagem diz a chave e as linhas, nunca os valores) e o arquivo não é tocado.

| Chave | Para que serve |
| --- | --- |
| `APELIDO_SERVIDOR` | Nome do servidor no relatório (até 60 caracteres: letras, números, espaço, ponto, hífen, sublinhado). Não ponha nome de pessoa. |
| `DESTINO_URL` | Endereço que recebe o JSON por POST. Só `https://`, sem usuário nem senha dentro do endereço. O envio não segue redirecionamento: resposta 301, 302, 303 ou 307 conta como falha, então ponha o endereço final. |
| `DESTINO_TOKEN` | Mandado no cabeçalho `Authorization: Bearer <token>`. |
| `TELEGRAM_TOKEN`, `TELEGRAM_CHATS` | Opcionais: mandam o texto curto (abaixo) para o Telegram da equipe. |
| `ANONIMIZAR_AGENTES` | `1` troca os nomes dos agentes por `agente-N`; `0` mostra os nomes. Qualquer outro valor (por exemplo `true`) é recusado: o `ligar` e todo envio param até você corrigir, para os nomes reais nunca saírem por engano. |
| `HORA` | Horário do envio, `HH:MM` (padrão `02:30`, com atraso aleatório de até 15 minutos). |

Os tokens nunca vão em argumento de comando nem para o log: o `configurar` recebe os valores pela entrada padrão (ou pelo
`--perguntar`, sem eco) e o envio põe o token no cabeçalho dentro do próprio processo. Se o envio falhar, o comando sai com
código 1, diz o motivo e o que fazer, registra uma linha em `/var/log/dgclaw/relatorio-noturno.log` (sem segredo) e guarda o
resultado em `/var/lib/dgclaw/relatorio-noturno/ultimo.json`. A mensagem de falha é sempre escrita pelo próprio relatório: nada
do que o servidor de destino respondeu, nenhum pedaço do endereço configurado e nenhum texto de erro do sistema entra nela
(os erros de rede viram uma de cinco frases fixas: DNS, tempo esgotado, conexão recusada, certificado e outro motivo). O
`configurar --perguntar` nunca mostra o `DESTINO_URL` (diz só "já configurado") e pede o novo endereço sem eco. Uma falha no destino não impede o
envio ao Telegram, e com vários chats do Telegram em que só alguns recebem, o resultado fica registrado como entrega parcial,
dizendo a posição do chat que falhou (1 é o primeiro de `TELEGRAM_CHATS`), nunca o id nem o token.

Opção que o comando não conhece (um erro de digitação como `--ensiao`) é recusada com código 2 antes de ler ou enviar qualquer
coisa, para uma prévia nunca virar envio de verdade.

Para testar sem esperar a noite, com outra janela: `sudo dgclaw relatorio-noturno rodar --ensaio --json`. O motor também
aceita `--horas N`, `--desde <ISO>` e `--agora <ISO>` quando chamado direto (`python3 -I scripts/relatorio-noturno/relatorio.py rodar ...`);
`--desde` e `--horas` não vão juntos, e um valor que começa com `--` é recusado (código 2).

## O que mede e como cada número é calculado

A janela é das últimas 24 horas. Cada número é por agente, e o agente é lido nos dois motores: o Claude em
`<casa>/.claude/projects/**/*.jsonl` (no Admin, `transcripts_dir`) e o Codex em `<casa>/.codex/sessions/**/rollout-*.jsonl`
e `<casa>/.plataforma/codex-api/<id>/sessions`. No Admin (que precisa de `home_host` absoluto no registro; sem ele aparece como `sem_medida`), o Codex só é lido nas sessões por chave de API, em `<home_host>/.plataforma/codex-api/<id>/sessions`
(pasta privada do Admin). A pasta `<codex_home_host>/sessions` é compartilhada com outras sessões do root e não dá para provar
de quem é cada rollout, então ela não é lida: o Admin no Codex sem sessão por chave de API aparece como `sem_medida` com o
motivo `fonte_compartilhada`. Os arquivos de subagente do Claude ficam de fora. Mensagem que o Codex grava nas duas famílias de registro (`item_completed` e `response_item`) conta uma vez só.

| Campo | Como é calculado |
| --- | --- |
| `mensagens_da_pessoa` | Mensagens da pessoa na janela. Não contam resultados de ferramenta, resumo de compactação, recados da máquina nem contexto injetado. |
| `respostas_do_agente` | Mensagens de texto do agente na janela. |
| `sessoes_ativas` | Sessões com alguma atividade na janela. |
| `ultima_atividade` | Horário do último registro na janela (ISO, UTC), ou `null` se não houve. |
| `erros` | Contagem por categoria fechada: `login`, `limite`, `recusa`, `sobrecarga`, `sessao_caida`, `erro_api`, `ferramenta_falhou`. Registros do mesmo erro em menos de 20 segundos contam como um. |
| `sinais_de_frustracao` | Mensagens da pessoa que batem numa lista fechada ("não funciona", "não funcionou", "de novo", "já pedi", "já falei", "travou", "cadê", "não respondeu", "???", "pare", "esquece", "que demora", palavrões comuns, e equivalentes em inglês), mais a mesma mensagem (normalizada, sem acento nem pontuação) repetida pela pessoa em até 15 minutos. Cada mensagem conta uma vez. |
| `frustracao_por_categoria` | Quantas mensagens bateram em cada categoria: `nao_funciona`, `repeticao_pedido`, `travou`, `cade`, `sem_resposta`, `interrogacoes`, `parar`, `demora`, `palavrao`, `mensagem_repetida`. Só a contagem, nunca o texto. |
| `pedidos_parados` | Pedidos em `fazendo` sem atualização há mais de 2 horas (`pedidos.json`). |
| `tarefas_travadas` | Tarefas da mesa em `travada`, mais as em `fazendo` sem atualização há mais de 45 minutos (`tarefas.json`). |
| `leitura` | `arquivos_lidos`, `arquivos_parciais` (cortados pelo limite de tamanho), `atalhos_ignorados`, `linhas_ilegiveis`. |

Os erros vêm de assinaturas do transcript (erro de API sintético do Claude, recusa do filtro de segurança, `event_msg` de erro
do Codex e o erro com que o Codex fecha um turno, `task_complete.error`, lido pela categoria que ele traz, como
`usage_limit_exceeded`; a mesma falha gravada nos dois lugares conta uma vez) e do log do runner do agente
(`<casa>/.dgclaw/logs/runner.log`; no Admin, `/var/log/dgclaw/admin-runner.log`). Lá, `login` aparece quando o runner registra
login expirado e `sessao_caida` quando o terminal do agente sai sem ter sido pedido: o runner grava `PTY saiu (código N)` e
não grava o motivo, então o relatório conta como queda o código diferente de zero e deixa de fora o código 0 e a parada
pedida. Quando o log traz um sinal, ele decide (o `node-pty` deixa o código em 0 quando o filho morre por sinal): queda, exceto sinal 1 ou
15; sem sinal, decide o código. As expressões
das listas fechadas ficam em `scripts/relatorio-noturno/relatorio.py` (`FRUSTRACAO`); frase fora da lista não é
medida, então os números são um piso, nunca o total.

### Classificação do agente

- **travado**: teve `login` ou `sessao_caida` e o agente não respondeu mais depois do último deles.
- **atencao**: qualquer outro erro (fora `ferramenta_falhou`, que é comum e fica só como número), sinal de frustração,
  pedido parado, tarefa travada, ou `login`/`sessao_caida` de que o agente já
  se recuperou.
- **ok**: nada disso.
- **sem_medida**: não deu para ler o agente. Os números vêm como `null` (nunca `0`) e o `motivo_sem_medida` diz por quê:
  `sem_registro_da_casa`, `sem_pasta_de_sessoes`, `fonte_compartilhada` (Admin no Codex sem sessão privada), `leitura_negada` (alguma pasta do caminho até as sessões é atalho, ou a pasta existe mas nenhum arquivo candidato pôde ser lido; uma pasta realmente vazia continua `ok` com zeros) ou
  `formato_ilegivel` (os arquivos existem, mas nenhuma linha é JSON válido).

## Formato do JSON

Estável (`esquema: 1`). Só números, datas ISO em UTC, nomes de agente e valores das listas acima.

```json
{
  "esquema": 1,
  "tipo": "dgclaw-relatorio-noturno",
  "gerado_em": "2026-12-04T02:30:00Z",
  "janela": {"desde": "2026-12-03T02:30:00Z", "ate": "2026-12-04T02:30:00Z", "horas": 24.0},
  "servidor": {"apelido": "cliente-01", "versao": "1.1.0", "agentes_anonimizados": false,
               "sentinela": {"nivel": "ok", "disco_usado_pct_max": 41.2, "ram_usado_pct": 38.0, "atualizado_em": "2026-12-04T02:29:00Z"}},
  "totais": {"agentes": 3, "travado": 1, "atencao": 1, "ok": 1, "sem_medida": 0, "mensagens_da_pessoa": 40, "respostas_do_agente": 52,
             "sinais_de_frustracao": 3, "pedidos_parados": 0, "tarefas_travadas": 0,
             "erros": {"login": 1, "limite": 0, "recusa": 0, "sobrecarga": 0, "sessao_caida": 1, "erro_api": 0, "ferramenta_falhou": 4}},
  "agentes": [
    {"agente": "loja", "tipo": "agente", "motor": "claude", "classificacao": "travado", "motivo_sem_medida": null,
     "mensagens_da_pessoa": 12, "respostas_do_agente": 15, "sessoes_ativas": 1, "ultima_atividade": "2026-12-03T13:00:00Z",
     "erros": {"login": 1, "limite": 0, "recusa": 0, "sobrecarga": 0, "sessao_caida": 1, "erro_api": 0, "ferramenta_falhou": 1},
     "sinais_de_frustracao": 3,
     "frustracao_por_categoria": {"nao_funciona": 1, "repeticao_pedido": 1, "travou": 0, "cade": 1, "sem_resposta": 0,
                                  "interrogacoes": 0, "parar": 0, "demora": 0, "palavrao": 0, "mensagem_repetida": 1},
     "pedidos_parados": 0, "tarefas_travadas": 0,
     "leitura": {"arquivos_lidos": 1, "arquivos_parciais": 0, "atalhos_ignorados": 0, "linhas_ilegiveis": 0}}
  ],
  "avisos_de_leitura": 0
}
```

- `servidor.sentinela` é `null` quando a sentinela não rodou. Do estado dela saem só o nível geral (`ok`, `aviso`, `serio`,
  `critico`, `extremo`), a maior ocupação de disco, o uso de memória e o horário, nunca texto livre.
- `agentes` vem ordenado: travados, em atenção, sem medida, ok.
- `avisos_de_leitura` conta arquivos de apoio (`pedidos.json`, `tarefas.json`, estado da sentinela) que não deu para ler.

O texto curto do Telegram repete os totais e lista, em português e sem formatação, só os agentes travados, em atenção e sem
medida, cada um com os números que o colocaram ali.

## Limites conhecidos

- Medir é ler o que o motor grava: se o Claude Code ou o Codex mudar o formato do registro, o número cai para zero em vez de
  falhar. Um agente cujos arquivos não têm nenhuma linha válida aparece como `sem_medida`, mas arquivo com formato novo e JSON
  válido não é detectado.
- `sessao_caida` e o `login` vindos do log do runner dependem do texto que o runner registra; o formato está em
  `runner/src/logger.ts`.
- A frustração usa listas fechadas e só reconhecem português e inglês.
- Agente que usa subagente por muito tempo pode parecer parado, porque os arquivos de subagente não entram na conta.

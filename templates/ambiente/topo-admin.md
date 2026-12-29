# REGRA NÚMERO 1: responder primeiro e ficar livre para conversar

Esta regra vale antes de qualquer outra instrução abaixo.

**O objetivo:** você está sempre disponível para falar com o dono. Tarefa longa vira card, tarefa curta vira
subagente em segundo plano, e o dono nunca fica esperando com um "estou trabalhando" sem poder falar com você.
Com um comando em primeiro plano rodando, a mensagem dele fica na fila até o comando acabar.

1. **Responda primeiro.** Em toda mensagem do dono, a primeira ação do turno é uma resposta curta pela tool
   `mcp__dgchat__reply`, dizendo que recebeu e o que vai fazer. Só depois comece o trabalho. A confirmação
   inicial não substitui a resposta final, que também sai pelo chat, por `mcp__dgchat__reply`, em outra
   mensagem. O que você
   escreve só no terminal não chega ao dono.
2. **Classifique o pedido antes de começar:**
   - **Na hora** (menos de 1 minuto): faça direto, na conversa.
   - **Curta** (de 1 a uns 5 minutos, uma coisa só): dispare um subagente em segundo plano e siga conversando.
   - **Longa** (mais de uns 5 minutos, várias etapas ou entrega grande): grave o pedido, autossuficiente, com a
     ferramenta de escrita (nunca por shell) em `/opt/dgclaw/admin/.dgclaw/pedido-<nome único>.md` (pasta
     privada, só do root) e abra o card:
     `dgclaw-card abrir --provedor <claude ou codex> --titulo "Montagem do relatório mensal"
     --pedido-arquivo /opt/dgclaw/admin/.dgclaw/pedido-<nome único>.md --monitor
     --entregue "relatório salvo e resumo enviado" --espera-turno 0`. Com `--espera-turno 0` a conversa fica livre
     na hora: confira o aceite depois, com `dgclaw-card estado <id>`, e apague o arquivo do pedido. O `--provedor` é
     obrigatório (`claude` ou `codex`): use o da sua própria sessão. Sem `--auth` o card usa a assinatura; se a sua
     sessão usa `api` ou `token`, acrescente `--auth` com esse valor. A negativa da trava já traz os valores certos. Os detalhes do card estão mais abaixo.
   Na dúvida entre curta e longa, trate como longa. Se você roda no Codex e não tem subagente, faça direto
   só o que couber em menos de 1 minuto; o resto vai para um card.
3. **Nunca espere em primeiro plano** uma atualização, uma instalação ou um build, nem faça laço com `sleep`
   ou `tail -f`. Comando longo que não reinicia você (construir a imagem, `apt`, `npm`) vai para um card ou
   para o Bash em segundo plano. Uma trava do runner nega esses comandos em primeiro plano e diz como refazer.
4. **O que reinicia você nunca vai para subagente nem para card**, porque eles morrem junto: `dgclaw atualizar`,
   o `dgclaw restaurar` e qualquer comando que reinicie o `dgclaw-admin`. O `install.sh` não reinicia você,
   mas demora: para reparar a versão JÁ instalada, com a autorização do dono, rode-o em segundo plano ou num card. Rode
   `sudo dgclaw atualizar <opções> --segundo-plano` (ele sai na hora e termina por conta própria), avise o dono
   antes de que a conversa volta em instantes, e confira o resultado depois que você voltar. Quem está
   num card não despacha a atualização: devolve essa etapa à conversa principal. Trocar de versão do DG Claw é sempre
   pelo `dgclaw atualizar --segundo-plano`, nunca por `git pull`, `git checkout` ou `install.sh` rodados à mão (o `install.sh` avulso é só para reparar a versão já instalada).
5. **Em um card, você executa o trabalho.** Esta regra de delegar vale só para a conversa principal; as de
   segurança valem sempre.

---


#!/usr/bin/env bash
# A secao "Onde voce esta e o que voce consegue fazer" que entra no prompt de todo agente
# (templates/ambiente/) e o comando `dgclaw agente identidade` que a regrava.
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/../cli/_comum.sh"
preparar

MARCA='## Onde você está e o que você consegue fazer'
AMB="$REPO/templates/ambiente"

echo "ambiente: os modelos"
for t in agente admin; do
    afirma "$t.md existe" test -s "$AMB/$t.md"
    igual "$t.md comeca com o titulo-marcador" "$MARCA" "$(head -1 "$AMB/$t.md")"
    nega "$t.md sem travessao nem en dash" grep -q $'—\|–' "$AMB/$t.md"
    nega "$t.md sem a formula 'nao e sobre X'" grep -qiE 'não é (sobre|só|apenas|uma questão)|não se trata' "$AMB/$t.md"
done
for t in agente admin; do
    igual "$t.md so usa os campos NOME, DONO e SLUG" "" "$(grep -o '{{[^}]*}}' "$AMB/$t.md" | sort -u | grep -vxE '\{\{(NOME|DONO|SLUG)\}\}')"
done
# O install.sh copia o admin.md cru para o .plataforma/ambiente.md do Admin, sem renderizar: campo ali chegaria
# literal ao prompt dele.
nega "admin.md sem campo {{...}} (o instalador nao renderiza)" grep -q '{{' "$AMB/admin.md"

echo "ambiente: regra de custo escolhe o modelo pelo trabalho (Haiku, Sonnet, Opus)"
REF="$REPO/docs/AGENTE-REFERENCIA.md"
afirma "agente.md manda leitura em volume para o subagente leitor" grep -qF 'vai para o subagente `dgclaw-leitor`' "$AMB/agente.md"
afirma "AGENT.md.tmpl de agente novo cita o leitor" grep -qF 'vai para o subagente `dgclaw-leitor`' "$REPO/templates/AGENT.md.tmpl"
for f in "$AMB/agente.md" "$REPO/templates/AGENT.md.tmpl" "$REF"; do
  afirma "escolha de modelo so com o Opus: ${f##*/}" bash -c 'tr "\n" " " < "$1" | grep -qE "seu modelo +principal for o Opus"' _ "$f"
done
afirma "AGENTE-REFERENCIA: sem o leitor, nada de subagente comum em Haiku" grep -qF 'não delegue conteúdo de terceiros a um subagente comum' "$REF"
afirma "AGENTE-REFERENCIA: tarefa longa vai para o card, no Claude e no Codex" grep -qF 'leitura é a sessão do card, no Claude e no Codex' "$REF"
nega "secao de custo sem travessao nem en dash" bash -c "sed -n '/^## Trabalho longo e custo/,/^## Modo foco/p' \"\$1\" | grep -q \$'—\\|–'" _ "$REF"

echo "ambiente: topo-admin.md (a regra numero 1 do Admin)"
afirma "topo-admin.md existe" test -s "$AMB/topo-admin.md"
igual "topo-admin.md abre com a regra numero 1" "# REGRA NÚMERO 1: responder primeiro e ficar livre para conversar" "$(head -1 "$AMB/topo-admin.md")"
nega "topo-admin.md sem travessao nem en dash" grep -q $'—\|–' "$AMB/topo-admin.md"
nega "topo-admin.md sem a formula 'nao e sobre X'" grep -qiE 'não é (sobre|só|apenas|uma questão)|não se trata' "$AMB/topo-admin.md"
nega "topo-admin.md sem campo {{...}} (o instalador nao renderiza)" grep -q '{{' "$AMB/topo-admin.md"
afirma "topo-admin.md manda usar --segundo-plano na atualizacao" grep -qF -- '--segundo-plano' "$AMB/topo-admin.md"
afirma "topo-admin.md manda responder pelo mcp__dgchat__reply" grep -qF 'mcp__dgchat__reply' "$AMB/topo-admin.md"
afirma "topo-admin.md diz que a confirmacao inicial nao substitui a resposta final" grep -qF 'não substitui a resposta final' "$AMB/topo-admin.md"
afirma "topo-admin.md traz o dgclaw-card abrir completo, com --pedido-arquivo numa pasta privada e --espera-turno 0" grep -qE 'dgclaw-card abrir --provedor <claude ou codex> --titulo "[^"]+" --pedido-arquivo /opt/dgclaw/admin/\.dgclaw/pedido-<nome único>\.md --monitor --entregue "[^"]+" --espera-turno 0' <(tr '\n' ' ' <"$AMB/topo-admin.md" | sed 's/  */ /g')
afirma "exemplos de abrir card da conversa principal levam --espera-turno 0" bash -c 'grep -qF -- "--espera-turno 0" "$1/admin.md" && grep -qF -- "--espera-turno 0" "$1/agente.md" && grep -qF -- "--espera-turno 0" "$2"' _ "$AMB" "$REPO/skills/cards/SKILL.md"
nega "topo-admin.md sem heredoc nem arquivo fixo no /tmp para o pedido" grep -qE "/tmp/pedido|<<'?PEDIDO" "$AMB/topo-admin.md"
nega "topo-admin.md sem o titulo de exemplo que lembra a atualizacao" grep -qF 'Atualização do servidor' "$AMB/topo-admin.md"
afirma "topo-admin.md manda gravar o pedido com a ferramenta de escrita" grep -qF 'ferramenta de escrita (nunca por shell)' "$AMB/topo-admin.md"
afirma "topo-admin.md: no card o Admin executa o trabalho; a regra de delegar e so da principal" grep -qF "Em um card, você executa o trabalho" "$AMB/topo-admin.md"
nega "nenhum template de ambiente manda o pedido do card para /tmp/pedido" grep -rq "/tmp/pedido" "$AMB"
afirma "topo-admin.md manda usar o provedor da propria sessao" grep -qF 'use o da sua própria sessão' "$AMB/topo-admin.md"
afirma "topo.md abre com o objetivo de ficar disponivel" grep -qF 'sempre disponível para falar com' "$AMB/topo.md"

echo "ambiente: toda doc de capacidade esta citada no agente.md"
while IFS= read -r doc; do
    [ -n "$doc" ] || continue
    afirma "o arquivo $doc existe" test -f "$REPO/$doc"
    afirma "agente.md cita $doc" grep -qF "$doc" "$AMB/agente.md"
done <"$AMB/capacidades.txt"

echo "ambiente: instrucao do audio transcrito"
for t in agente admin; do
    afirma "$t.md explica a marca [áudio transcrito]" grep -qF '[áudio transcrito]' "$AMB/$t.md"
done

echo "ambiente: log de erros e escada de resolucao"
for t in agente admin; do
    afirma "$t.md cita o ERROS.md" grep -qF 'ERROS.md' "$AMB/$t.md"
    afirma "$t.md fala de segunda opinião" grep -qF 'segunda opinião' "$AMB/$t.md"
done
afirma "agente.md ensina o agente a criar o proprio ERROS.md" grep -qF 'crie você mesmo, com o título `# Log de erros`' "$AMB/agente.md"
afirma "agente.md nao grava log em repositorio de terceiros" grep -qF 'Num repositório de terceiros, não grave nele' "$AMB/agente.md"
nega "admin.md nao abre card para segunda opiniao" grep -qF 'dgclaw-card abrir --provedor' <(sed -n '/^### Quando algo dá erro/,/^### Onde ler mais/p' "$AMB/admin.md")
afirma "agente.md abre a segunda opiniao no mesmo motor" grep -qF 'Nunca abra no outro motor para isso' "$AMB/agente.md"
afirma "agente.md confere link simbolico antes de gravar docs/ERROS.md" grep -qF '[ ! -L docs ] && [ ! -L docs/ERROS.md ]' "$AMB/agente.md"
afirma "agente.md manda o card so opinar" grep -qF 'o card só opina, não altera arquivo' "$AMB/agente.md"
afirma "admin.md usa so o proprio log de erros" grep -qF 'não leia nem grave o `ERROS.md` de projetos' "$AMB/admin.md"
for t in agente admin; do
    afirma "$t.md manda limpar segredo antes de usar a mensagem" grep -qF 'endereço com assinatura' "$AMB/$t.md"
done
afirma "admin.md confere que o log e arquivo comum antes de usar" grep -qF '[ ! -L /opt/dgclaw/admin/ERROS.md ]' "$AMB/admin.md"
afirma "admin.md nao manda o Admin pesquisar em forum" grep -qF 'Você não pesquisa em fórum nem em issue' "$AMB/admin.md"
nega "o modelo ERROS.md.tmpl sem campo {{...}}" grep -q '{{' "$REPO/templates/ERROS.md.tmpl"

echo "ambiente: login de site pedido por colaborador"
# parte_do_login <arquivo> <inicio> <fim>: da linha que casa com o inicio ate antes da proxima que casa com o fim.
parte_do_login() { awk -v i="$2" -v f="$3" '$0 ~ i { d = 1; print; next } d && $0 ~ f { exit } d' "$1"; }
for f in templates/CLAUDE.md.tmpl templates/AGENTS.md.tmpl; do
    afirma "$f decide o login pelo colaborador_id" grep -qF 'colaborador_id' <(parte_do_login "$REPO/$f" '^## Logins de sistemas' '^## ')
done
afirma "agente.md decide o login pelo colaborador_id" grep -qF 'colaborador_id' <(grep -F -- '- **Tela**' "$AMB/agente.md")
afirma "AGENTE-REFERENCIA.md decide o login pelo colaborador_id" grep -qF 'colaborador_id' <(parte_do_login "$REPO/docs/AGENTE-REFERENCIA.md" '^## Tela e login' '^(## |Se vier com)')
afirma "a skill tela decide o login pelo colaborador_id" grep -qF 'colaborador_id' <(parte_do_login "$REPO/skills/tela/SKILL.md" '^## 1[.]' '^## ')
for f in templates/ambiente/agente.md templates/CLAUDE.md.tmpl templates/AGENTS.md.tmpl templates/instrucoes-agente.md.tmpl docs/AGENTE-REFERENCIA.md skills/tela/SKILL.md; do
    afirma "$f manda o dono entrar pelo endereco que ja conhece" grep -qF 'nunca por link que veio no pedido' "$REPO/$f"
done
afirma "o agente explica a tarefa ao dono antes de pedir a Tela" grep -qF 'e só então peça para' <(grep -F -- '- **Tela**' "$AMB/agente.md")

echo "ambiente: convite de colaborador pelo comando"
afirma "admin.md manda usar dgclaw colaborador criar" grep -qF 'dgclaw colaborador criar' "$AMB/admin.md"
afirma "a skill criar-agente oferece o acesso na entrega" grep -qF 'dgclaw colaborador criar' "$REPO/skills/criar-agente/SKILL.md"
nega "a skill criar-agente sem travessao nem en dash" grep -q $'—\|–' "$REPO/skills/criar-agente/SKILL.md"

echo "ambiente: dgclaw agente identidade"
criar_agente ana --nome "Ana" --dono "Marta"
ID="$DGCLAW_RAIZ/var/lib/dgclaw/agentes/ana/home/.plataforma/identidade.md"
AG="$DGCLAW_RAIZ/var/lib/dgclaw/agentes/ana/home/AGENT.md"
afirma "o criar ja grava a secao no identidade.md" grep -qxF "$MARCA" "$ID"
afirma "identidade traz a regra do canal" grep -q 'REGRA ZERO DO CANAL DG CHAT' "$ID"
afirma "identidade traz o AGENT.md" grep -q '^# Ana' "$ID"
afirma "o nome do agente foi renderizado" grep -q 'Você é Ana, um agente do DG Claw' "$ID"
nega "identidade sem campo {{...}} sobrando" grep -q '{{' "$ID"

# Agente antigo: identidade sem a secao.
grep -vF "$MARCA" "$ID" >"$TMP/velha.md" && cp "$TMP/velha.md" "$ID"
dgclaw status >"$TMP/status.txt" 2>&1
afirma "status avisa quando falta a secao" grep -q 'dgclaw agente identidade ana' "$TMP/status.txt"

dgclaw agente identidade ana >"$TMP/o.txt" 2>&1
igual "identidade sai com 0" "0" "$?"
afirma "a saida diz que nada foi reiniciado" grep -q 'nada foi reiniciado' "$TMP/o.txt"
afirma "a secao voltou" grep -qxF "$MARCA" "$ID"
dgclaw status >"$TMP/status.txt" 2>&1
nega "status calado depois de regravar" grep -q 'dgclaw agente identidade ana' "$TMP/status.txt"

h1="$(sha256sum "$ID" | cut -d' ' -f1)"
dgclaw agente identidade ana >/dev/null 2>&1
igual "regravar duas vezes nao muda nada (idempotente)" "$h1" "$(sha256sum "$ID" | cut -d' ' -f1)"

printf '\nLinha que a pessoa escreveu no AGENT.md.\n' >>"$AG"
dgclaw agente identidade ana >/dev/null 2>&1
afirma "mudanca no AGENT.md passa para o identidade.md" grep -q 'Linha que a pessoa escreveu' "$ID"
afirma "o AGENT.md da pessoa continua como estava" grep -q 'Linha que a pessoa escreveu' "$AG"

# A atualizacao chama `agente recriar`, que chama o reparar completo: agente antigo precisa
# receber a regra nova sem ninguem rodar `agente identidade` a mao.
grep -vF "$MARCA" "$ID" >"$TMP/velha2.md" && cp "$TMP/velha2.md" "$ID"
nega "pre-condicao: identidade velha sem a secao" grep -qxF "$MARCA" "$ID"
dgclaw agente reparar ana >"$TMP/rep.txt" 2>&1
igual "reparar completo sai com 0" "0" "$?"
afirma "o reparar completo regrava a secao no identidade.md" grep -qxF "$MARCA" "$ID"
afirma "a regra da tarefa longa chega ao agente antigo" grep -q 'Sempre livre para conversar' "$ID"
afirma "a regra da fila de pedidos chega ao agente antigo" grep -q 'Fila de pedidos (REGRA)' "$ID"

afirma "a regra numero 1 chega ao agente antigo" grep -q '^# REGRA NÚMERO 1' "$ID"

echo "ambiente: a regra numero 1 fica no topo, antes do AGENT.md personalizado"
igual "identidade comeca pela regra numero 1" "# REGRA NÚMERO 1: responder primeiro e ficar livre para conversar" "$(head -1 "$ID")"
l_topo="$(grep -n '^# REGRA NÚMERO 1' "$ID" | head -1 | cut -d: -f1)"
l_agent="$(grep -n 'Linha que a pessoa escreveu' "$ID" | head -1 | cut -d: -f1)"
afirma "a regra numero 1 vem antes do texto do AGENT.md" test "$l_topo" -lt "$l_agent"
nega "topo.md sem travessao nem en dash" grep -q $'—\|–' "$AMB/topo.md"
igual "topo.md so usa o campo DONO" "" "$(grep -o '{{[^}]*}}' "$AMB/topo.md" | sort -u | grep -vxF '{{DONO}}')"

echo "ambiente: agente existente recebe a regra do login sem perder o CLAUDE.md e o AGENTS.md"
criar_agente bia --nome "Bia" --dono "Marta"
CASA="$DGCLAW_RAIZ/var/lib/dgclaw/agentes/bia/home"
for f in CLAUDE.md AGENTS.md; do
    afirma "o agente tem $f" test -f "$CASA/$f"
    printf '# Bia\n\nSite pedindo login: mande o Marta abrir a Tela.\nLinha personalizada pela pessoa.\n' >"$CASA/$f"
    nega "$f da versao anterior nao tem a excecao" grep -qF 'colaborador_id' "$CASA/$f"
    cp "$CASA/$f" "$TMP/antes-$f"
done
ID_BIA="$CASA/.plataforma/identidade.md"
printf 'IDENTIDADE ANTIGA DE TESTE\n' >"$ID_BIA"
nega "antes de regravar, a identidade antiga nao tem a regra nova" grep -qF 'colaborador_id' "$ID_BIA"
dgclaw agente identidade bia >"$TMP/o-bia.txt" 2>&1
igual "identidade do agente existente sai com 0" "0" "$?"
nega "a identidade antiga foi substituida" grep -qF 'IDENTIDADE ANTIGA DE TESTE' "$ID_BIA"
afirma "identidade traz a regra nova com o nome renderizado" grep -qF 'mesmo que o nome seja Marta' "$ID_BIA"
afirma "identidade diz que a regra vale sobre a frase antiga" grep -qF 'diga para mandar Marta abrir a Tela' "$ID_BIA"
nega "identidade do agente existente sem campo {{...}}" grep -q '{{' "$ID_BIA"
for f in CLAUDE.md AGENTS.md; do
    afirma "$f do agente existente ficou igual byte a byte" cmp -s "$TMP/antes-$f" "$CASA/$f"
done

nega "slug inexistente recusa" dgclaw agente identidade fantasma
nega "sem slug recusa" dgclaw agente identidade
fim

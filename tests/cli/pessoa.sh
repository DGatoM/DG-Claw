#!/usr/bin/env bash
# dgclaw pessoa: a CLI fala com o Web pelo socket local (curl de mentira) e cria o agente de verdade na raiz falsa (podman de
# mentira). Confere o que o comando MANDA, o que ele CRIA e o que ele MOSTRA.
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar

ENT="$STUB_LOG.curl-stdin"
resposta() { printf '%s' "$2" >"$STUB_ESTADO/colab-resposta${3:+.$3}"; printf '%s' "$1" >"$STUB_ESTADO/colab-status${3:+.$3}"; }
zera() { : >"$STUB_LOG"; rm -f "$ENT" "$STUB_ESTADO"/colab-* "$STUB_ESTADO/curl-sem-socket"; }
agentes_json() { jq -r '[.agentes[] | select(.tipo == "agente") | .slug] | join(",")' "$ETC/agentes.json" 2>/dev/null || true; }

FUNCOES='[{"id":"atendimento","nome":"Atendimento","descricao":"x","integracoes":["whatsapp","crm","agenda"]},{"id":"financeiro","nome":"Financeiro","descricao":"y","integracoes":["banco","nota-fiscal","gmail"]},{"id":"outro","nome":"Outro","descricao":"","integracoes":[]}]'
CATALOGO='[{"id":"whatsapp","nome":"WhatsApp"},{"id":"crm","nome":"CRM"},{"id":"agenda","nome":"Agenda"},{"id":"banco","nome":"Banco"},{"id":"nota-fiscal","nome":"Nota fiscal"},{"id":"gmail","nome":"Gmail"}]'
EQUIPE_VAZIA="{\"ok\":true,\"pessoas\":[],\"funcoes\":$FUNCOES,\"integracoes_catalogo\":$CATALOGO,\"agentes\":[]}"
PESSOA='{"ok":true,"pessoa":{"id":"pesSoa123456","nome":"Maria Souza","email":"maria@empresa.com","funcao":"atendimento","agente":"maria-souza","motor":"claude"}}'
CONVITE='{"ok":true,"colaborador":{"id":"abcDEF123456","email":"maria@empresa.com","agente":"maria-souza","estado":"aguardando_primeiro_acesso"},"convite":{"link":"https://teste.exemplo.org/login","usuario":"maria@empresa.com","senha_temporaria":"Zx9kQm2LpR7t","email_enviado":false,"email_motivo":"sem e-mail configurado","texto":"Ola, Maria!\nLogin: maria@empresa.com\nSenha temporaria: Zx9kQm2LpR7t"}}'
CRIAR=(--nome "Maria Souza" --email Maria@Empresa.com --funcao atendimento --motor claude)

echo "ajuda"
afirma "a ajuda geral cita o comando" bash -c "'$CLI' --ajuda | grep -q 'dgclaw pessoa criar'"
afirma "pessoa ajuda mostra o criar, o listar e o desligar" bash -c "'$CLI' pessoa ajuda | grep -q 'pessoa desligar' && '$CLI' pessoa ajuda | grep -q 'NAO apaga o agente'"
nega "subcomando que nao existe falha" dgclaw pessoa voar

echo "criar: validacoes antes de criar qualquer coisa"
zera
dgclaw pessoa criar --nome X --email a@b.com --funcao Atendimento --motor claude >"$TMP/o.txt" 2>&1
igual "funcao com maiuscula: sai com 1" "1" "$?"
afirma "funcao com maiuscula: explica" grep -q 'nao e um id valido' "$TMP/o.txt"
dgclaw pessoa criar --nome X --email a@b.com --funcao atendimento --motor claude --agente ../x >"$TMP/o.txt" 2>&1
igual "agente com formato ruim: sai com 1" "1" "$?"
afirma "agente com formato ruim: explica" grep -q 'nao e um nome curto valido' "$TMP/o.txt"
dgclaw pessoa criar --nome X --email a@b.com --funcao atendimento --motor claude --jeito y >"$TMP/o.txt" 2>&1
igual "opcao que nao existe: sai com 1" "1" "$?"
afirma "opcao que nao existe: explica" grep -q "nao existe em 'pessoa criar'" "$TMP/o.txt"
# shellcheck disable=SC2016 # o $(id) e de proposito: tem de ser recusado como texto
dgclaw pessoa criar --nome 'Maria $(id)' --email a@b.com --funcao atendimento --motor claude >"$TMP/o.txt" 2>&1
igual "nome com cifrao: sai com 1" "1" "$?"
afirma "nome com cifrao: explica" grep -q 'nao pode ter os sinais' "$TMP/o.txt"
dgclaw pessoa criar --nome 'Maria <b>' --email a@b.com --funcao atendimento --motor claude >"$TMP/o.txt" 2>&1
igual "nome com < >: sai com 1" "1" "$?"
dgclaw pessoa criar --email a@b.com --funcao atendimento --motor claude >"$TMP/o.txt" 2>&1
afirma "sem --nome: explica" grep -q 'faltou o nome' "$TMP/o.txt"
dgclaw pessoa criar --nome Maria --email sem-arroba --funcao atendimento --motor claude >"$TMP/o.txt" 2>&1
afirma "e-mail ruim: explica" grep -q 'nao parece valido' "$TMP/o.txt"
dgclaw pessoa criar --nome Maria --email a@b.com --funcao atendimento --motor gpt >"$TMP/o.txt" 2>&1
afirma "motor ruim: explica as duas opcoes" grep -q 'claude (assinatura Claude) ou --motor codex' "$TMP/o.txt"
nega "nenhuma validacao chamou o Web" grep -q unix-socket "$STUB_LOG"
igual "nenhuma validacao criou agente" "" "$(agentes_json)"

echo "criar: ensaio"
dgclaw --ensaio pessoa criar "${CRIAR[@]}" >"$TMP/o.txt" 2>&1
igual "ensaio: sai com 0" "0" "$?"
afirma "ensaio: anuncia o agente que criaria" grep -q 'criaria o agente maria-souza' "$TMP/o.txt"
nega "ensaio: nao chamou o Web" grep -q unix-socket "$STUB_LOG"
igual "ensaio: nao criou agente" "" "$(agentes_json)"

echo "criar: agente novo, convite e integracoes"
zera
resposta 200 "$EQUIPE_VAZIA" 1; resposta 201 "$PESSOA" 2; resposta 201 "$CONVITE" 3
dgclaw pessoa criar --nome "José Conceição" --email Maria@Empresa.com --funcao atendimento --motor codex >"$TMP/o.txt" 2>&1
igual "criar: sai com 0" "0" "$?"
igual "criar: criou o agente com o nome curto sem acento" "jose-conceicao" "$(agentes_json)"
igual "criar: o provedor do agente e o motor escolhido" "codex" "$(jq -r '.agentes[] | select(.slug=="jose-conceicao") | .provedor' "$ETC/agentes.json")"
igual "criar: o nome do agente e o da pessoa" "José Conceição" "$(jq -r '.agentes[] | select(.slug=="jose-conceicao") | .nome' "$ETC/agentes.json")"
igual "criar: 1a chamada ao Web le a Equipe" "1" "$(grep -c 'http://dgclaw/api/v1/equipe$' "$STUB_LOG")"
afirma "criar: cadastra a pessoa na Equipe (POST)" grep -q 'http://dgclaw/api/v1/equipe/pessoas$' "$STUB_LOG"
afirma "criar: convida como colaboradora" grep -q 'http://dgclaw/api/v1/colaboradores$' "$STUB_LOG"
igual "criar: corpo da Equipe leva o agente criado" "jose-conceicao" "$(jq -s -r '.[0].agente' "$ENT")"
igual "criar: corpo da Equipe leva o motor" "codex" "$(jq -s -r '.[0].motor' "$ENT")"
igual "criar: corpo da Equipe leva a funcao" "atendimento" "$(jq -s -r '.[0].funcao' "$ENT")"
igual "criar: o convite vai para o agente criado" "jose-conceicao" "$(jq -s -r '.[1].agente' "$ENT")"
igual "criar: o e-mail vai como veio (o Web normaliza)" "Maria@Empresa.com" "$(jq -s -r '.[1].email' "$ENT")"
afirma "criar: mostra a senha temporaria do convite" grep -q 'Senha temporaria: Zx9kQm2LpR7t' "$TMP/o.txt"
afirma "criar: avisa que a prova do agente ficou de fora" grep -q "ficou de fora" "$TMP/o.txt"
afirma "criar: lista a integracao da funcao com o guia" grep -q 'WhatsApp: https://github.com/DGatoM/DG-Claw/blob/main/docs/implantacao/integracoes/WHATSAPP.md' "$TMP/o.txt"
afirma "criar: CRM aponta para o guia do Kommo" grep -q 'CRM: .*/KOMMO.md' "$TMP/o.txt"
afirma "criar: Agenda aponta para o guia do Google" grep -q 'Agenda: .*/GOOGLE-WORKSPACE.md' "$TMP/o.txt"
nega "criar: nenhum valor do usuario vai na linha de comando do curl" grep -q 'Conceição\|Zx9k' "$STUB_LOG"

echo "criar: nome curto ja usado ganha numero"
zera
resposta 200 "$EQUIPE_VAZIA" 1; resposta 201 "$PESSOA" 2; resposta 201 "$CONVITE" 3
dgclaw pessoa criar --nome "José Conceição" --email outra@empresa.com --funcao outro --motor claude >"$TMP/o.txt" 2>&1
igual "criar de novo com o mesmo nome: agente com sufixo" "jose-conceicao,jose-conceicao-2" "$(agentes_json)"
afirma "funcao sem integracoes: diz que nao pede nenhuma" grep -q 'Nenhuma: esta funcao nao pede' "$TMP/o.txt"

echo "criar: agente que ja existe e pessoa ja cadastrada pela tela"
zera
EXISTE="{\"ok\":true,\"pessoas\":[{\"id\":\"pesSoa123456\",\"email\":\"maria@empresa.com\",\"agente\":null,\"integracoes_extra\":[\"gmail\"]}],\"funcoes\":$FUNCOES,\"integracoes_catalogo\":$CATALOGO,\"agentes\":[]}"
resposta 200 "$EXISTE" 1; resposta 200 "$PESSOA" 2; resposta 201 "$CONVITE" 3
dgclaw pessoa criar "${CRIAR[@]}" --agente jose-conceicao >"$TMP/o.txt" 2>&1
igual "usar agente existente: sai com 0" "0" "$?"
igual "usar agente existente: nao criou outro" "jose-conceicao,jose-conceicao-2" "$(agentes_json)"
afirma "pessoa ja cadastrada: atualiza (PATCH) em vez de cadastrar de novo" bash -c "grep -q -- '-X PATCH' '$STUB_LOG' && grep -q 'equipe/pessoas/pesSoa123456\$' '$STUB_LOG'"
nega "pessoa ja cadastrada: nao faz POST em /pessoas" grep -q 'equipe/pessoas$' "$STUB_LOG"
afirma "integracoes extras da tela entram na lista" grep -q 'Gmail: .*GOOGLE-WORKSPACE.md' "$TMP/o.txt"
zera
resposta 200 "$EQUIPE_VAZIA" 1
dgclaw pessoa criar "${CRIAR[@]}" --agente fantasma >"$TMP/o.txt" 2>&1
igual "agente que nao existe: sai com 1" "1" "$?"
afirma "agente que nao existe: explica" grep -q "nao esta no registro" "$TMP/o.txt"
zera
resposta 200 "$EQUIPE_VAZIA" 1
dgclaw pessoa criar --nome Maria --email a@b.com --funcao inexistente --motor claude >"$TMP/o.txt" 2>&1
igual "funcao fora da lista da Equipe: sai com 1" "1" "$?"
afirma "funcao fora da lista: diz as que existem" grep -q 'atendimento, financeiro, outro' "$TMP/o.txt"
igual "funcao fora da lista: nao criou agente" "jose-conceicao,jose-conceicao-2" "$(agentes_json)"

echo "criar: convite que ja existe nao derruba, e Web fora do ar e dito"
zera
resposta 200 "$EXISTE" 1; resposta 200 "$PESSOA" 2; resposta 409 '{"ok":false,"erro":"O e-mail maria@empresa.com já é colaborador deste agente (jose-conceicao)."}' 3
dgclaw pessoa criar "${CRIAR[@]}" --agente jose-conceicao >"$TMP/o.txt" 2>&1
igual "convite ja existente: sai com 0" "0" "$?"
afirma "convite ja existente: aponta o reenviar" grep -q 'dgclaw colaborador reenviar' "$TMP/o.txt"
zera
resposta 200 "$EXISTE" 1; resposta 200 "$PESSOA" 2; resposta 500 '{"ok":false,"erro":"disco cheio"}' 3
dgclaw pessoa criar "${CRIAR[@]}" --agente jose-conceicao >"$TMP/o.txt" 2>&1
igual "convite que falha: sai com 1" "1" "$?"
afirma "convite que falha: diz que o resto ja foi feito e como repetir" grep -q 'ja foram feitos' "$TMP/o.txt"
zera; : >"$STUB_ESTADO/curl-sem-socket"
dgclaw pessoa criar "${CRIAR[@]}" >"$TMP/o.txt" 2>&1
igual "Web fora do ar: sai com 1" "1" "$?"
afirma "Web fora do ar: explica" grep -q 'nao consegui falar com o DG Claw Web' "$TMP/o.txt"
igual "Web fora do ar: nao criou agente" "jose-conceicao,jose-conceicao-2" "$(agentes_json)"

echo "verificar: com o comando implantacao verificar presente"
SAIDA="$(bash -c '. "$1/lib/comum.sh"; . "$1/lib/colaborador.sh"; . "$1/lib/pessoa.sh"; implantacao_main() { echo "verificou $*"; }; pessoa_verificar ana' _ "$REPO" 2>&1)"
afirma "verificar chama o comando para o agente certo" bash -c "[[ '$SAIDA' == *'verificou verificar --agente ana'* ]]"
afirma "verificar bem-sucedido diz que respondeu" bash -c "[[ '$SAIDA' == *'respondeu ao teste'* ]]"
SAIDA="$(bash -c '. "$1/lib/comum.sh"; . "$1/lib/colaborador.sh"; . "$1/lib/pessoa.sh"; implantacao_main() { echo "nao respondeu"; exit 1; }; pessoa_verificar ana; echo "seguiu"' _ "$REPO" 2>&1)"
afirma "verificar que falha avisa e nao derruba o criar" bash -c "[[ '$SAIDA' == *'nao passou'* && '$SAIDA' == *seguiu* ]]"

echo "listar"
zera
resposta 200 '{"ok":true,"pessoas":[{"id":"pesSoa123456","nome":"Maria Souza","funcao":"atendimento","agente":"maria-souza","motor":"claude","estado":{"codigo":"ok"},"falta":["a","b"]},{"id":"pesSoa222222","nome":"Joao","funcao":"outro","agente":null,"motor":"codex","estado":{"codigo":"sem_agente"},"falta":["c"]}]}'
dgclaw pessoa listar >"$TMP/o.txt" 2>&1
afirma "listar: mostra as pessoas, o estado e quantas pendencias" bash -c "grep -q 'Maria Souza' '$TMP/o.txt' && grep -q sem_agente '$TMP/o.txt'"
afirma "listar: chama /api/v1/equipe" grep -q 'http://dgclaw/api/v1/equipe$' "$STUB_LOG"
zera; resposta 200 '{"ok":true,"pessoas":[]}'
dgclaw pessoa listar --todas >"$TMP/o.txt" 2>&1
afirma "listar --todas: pede as desligadas" grep -q 'equipe?desligadas=1' "$STUB_LOG"
afirma "listar vazio: diz como cadastrar" grep -q 'dgclaw pessoa criar' "$TMP/o.txt"
zera; resposta 200 '{"ok":true,"pessoas":[]}'
afirma "listar --json" bash -c "'$CLI' pessoa listar --json | jq -e .ok"

echo "desligar"
zera
resposta 200 '{"ok":true,"pessoas":[{"id":"pesSoa123456","email":"maria@empresa.com"}]}' 1
resposta 200 '{"ok":true,"pessoa":{"id":"pesSoa123456","nome":"Maria Souza","agente":"maria-souza"},"colaborador_revogado":true,"avisos":[],"contas_de_ia":["maria-souza"]}' 2
dgclaw pessoa desligar MARIA@empresa.com >"$TMP/o.txt" 2>&1
igual "desligar por e-mail: sai com 0" "0" "$?"
afirma "desligar: achou o id e chamou /desligar" grep -q 'equipe/pessoas/pesSoa123456/desligar' "$STUB_LOG"
afirma "desligar: diz que o login foi revogado" grep -q 'login de colaboradora foi revogado' "$TMP/o.txt"
afirma "desligar: diz que o agente nao foi apagado e como apagar" grep -q 'NAO foi apagado.*dgclaw agente remover maria-souza' "$TMP/o.txt"
afirma "desligar: avisa da conta de IA que continua conectada" grep -q 'continua conectada' "$TMP/o.txt"
zera
resposta 200 '{"ok":true,"pessoa":{"id":"pesSoa123456","nome":"Maria Souza","agente":null},"colaborador_revogado":false,"avisos":[]}'
dgclaw pessoa desligar pesSoa123456 >"$TMP/o.txt" 2>&1
afirma "desligar por id: nao precisa listar antes" bash -c "! grep -q 'GET' '$STUB_LOG' && grep -q 'pesSoa123456/desligar' '$STUB_LOG'"
afirma "desligar sem login: diz que nao tinha" grep -q 'nao tinha login' "$TMP/o.txt"
zera; resposta 200 '{"ok":true,"pessoas":[]}'
dgclaw pessoa desligar ninguem@x.com >"$TMP/o.txt" 2>&1
igual "desligar e-mail que nao esta na Equipe: sai com 1" "1" "$?"
afirma "desligar e-mail que nao esta na Equipe: explica" grep -q 'nao achei pessoa ativa na Equipe com o e-mail ninguem@x.com' "$TMP/o.txt"
zera; resposta 409 '{"ok":false,"erro":"Maria já foi desligada."}'
dgclaw pessoa desligar pesSoa123456 >"$TMP/o.txt" 2>&1
afirma "desligar duas vezes: repete o motivo da API" grep -q 'já foi desligada' "$TMP/o.txt"
dgclaw --ensaio pessoa desligar pesSoa123456 >"$TMP/o.txt" 2>&1
afirma "ensaio desligar: nao apagaria o agente" grep -q 'o agente nao seria apagado' "$TMP/o.txt"

fim

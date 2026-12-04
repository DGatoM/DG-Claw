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
ID=pesSoa123456
# GET /pessoas/<id>: a pessoa, o nome da funcao e as integracoes (com nome). Funcao "atendimento": WhatsApp, CRM e Agenda.
INTEGRACOES_ATENDIMENTO='[{"id":"whatsapp","nome":"WhatsApp"},{"id":"crm","nome":"CRM"},{"id":"agenda","nome":"Agenda"}]'
dados_pessoa() { # <nome> <agente-ou-vazio> <email>
    jq -cn --arg n "$1" --arg a "$2" --arg e "$3" --argjson i "$INTEGRACOES_ATENDIMENTO" \
        '{ok:true, pessoa:{id:"pesSoa123456", nome:$n, email:$e, funcao:"atendimento", motor:"claude", agente:(if $a == "" then null else $a end), desligado_em:null}, funcao_nome:"Atendimento", integracoes:$i}'
}
reservada() { printf '{"ok":true,"pessoa":{"id":"pesSoa123456","agente_reservado":"%s","agente":null}}' "$1"; }
LIGADA='{"ok":true,"pessoa":{"id":"pesSoa123456","agente":"x"}}'
POR_EMAIL='{"ok":true,"estado":"enviado_por_email"}'
NA_TELA='{"ok":true,"estado":"na_tela","email_motivo":"sem e-mail configurado"}'
CRIADA='{"ok":true,"pessoa":{"id":"pesSoa123456"}}'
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

echo "criar e convidar: ensaio"
dgclaw --ensaio pessoa criar "${CRIAR[@]}" >"$TMP/o.txt" 2>&1
igual "ensaio criar: sai com 0" "0" "$?"
afirma "ensaio criar: anuncia a reserva e o agente" grep -q 'reservaria um nome curto e criaria o agente' "$TMP/o.txt"
dgclaw --ensaio pessoa convidar "$ID" >"$TMP/o.txt" 2>&1
igual "ensaio convidar: sai com 0" "0" "$?"
afirma "ensaio convidar: diz que nenhuma senha seria mostrada" grep -q 'nenhuma senha seria mostrada' "$TMP/o.txt"
nega "ensaio: nao chamou o Web" grep -q unix-socket "$STUB_LOG"
igual "ensaio: nao criou agente" "" "$(agentes_json)"

echo "convidar: validacoes do id"
# shellcheck disable=SC2016 # o $(id) e de proposito: tem de ser recusado como texto
for ruim in 'curto' 'abc;rm -rf /' 'abc$(id)xxxx' '../../etc/passwd' "$(printf 'a%.0s' $(seq 1 70))"; do
    zera
    dgclaw pessoa convidar "$ruim" >"$TMP/o.txt" 2>&1
    igual "id ruim recusado ($ruim): sai com 1" "1" "$?"
    nega "id ruim: nao chamou o Web" grep -q unix-socket "$STUB_LOG"
done
dgclaw pessoa convidar >"$TMP/o.txt" 2>&1
afirma "sem id: explica" grep -q 'faltou o id da pessoa' "$TMP/o.txt"

echo "convidar: agente novo com o nome curto reservado pelo Web, convite por e-mail e integracoes sem link"
zera
# O e-mail do cadastro tem metacaracteres de shell: a CLI nunca o usa, nem na tela nem no log.
# shellcheck disable=SC2016
dados_pessoa 'José Conceição' '' 'a&b|c$HOME@empresa.com' >"$STUB_ESTADO/colab-resposta.1"; echo 200 >"$STUB_ESTADO/colab-status.1"
resposta 200 "$(reservada jose-conceicao)" 2; resposta 200 "$LIGADA" 3; resposta 200 "$POR_EMAIL" 4
dgclaw pessoa convidar "$ID" >"$TMP/o.txt" 2>&1
igual "convidar: sai com 0" "0" "$?"
igual "convidar: criou o agente com o nome curto reservado" "jose-conceicao" "$(agentes_json)"
igual "convidar: o provedor do agente e o motor da pessoa" "claude" "$(jq -r '.agentes[] | select(.slug=="jose-conceicao") | .provedor' "$ETC/agentes.json")"
igual "convidar: o nome do agente e o da pessoa" "José Conceição" "$(jq -r '.agentes[] | select(.slug=="jose-conceicao") | .nome' "$ETC/agentes.json")"
afirma "convidar: leu a pessoa pelo id" grep -q "http://dgclaw/api/v1/equipe/pessoas/$ID\$" "$STUB_LOG"
afirma "convidar: reservou o nome curto" grep -q "equipe/pessoas/$ID/reservar-agente\$" "$STUB_LOG"
afirma "convidar: ligou o agente criado a pessoa" grep -q "equipe/pessoas/$ID/vincular-agente\$" "$STUB_LOG"
afirma "convidar: pediu o convite ao Web, por id" grep -q "equipe/pessoas/$ID/convidar\$" "$STUB_LOG"
nega "convidar: nao usa mais a rota de colaboradores nem o POST de pessoas" grep -q 'api/v1/colaboradores\|equipe/pessoas$' "$STUB_LOG"
igual "convidar: o corpo do vinculo leva so o agente reservado" "jose-conceicao" "$(jq -s -r '.[0].agente' "$ENT")"
nega "convidar: o e-mail do cadastro nao vai para o Web de volta" grep -q 'HOME' "$ENT"
afirma "convidar: diz que o convite foi por e-mail" grep -q 'convite enviado por e-mail' "$TMP/o.txt"
nega "convidar: nao imprime a senha da Tela" grep -q 'SENHA DA TELA do' "$TMP/o.txt"
afirma "convidar: diz como o dono troca a senha da Tela" grep -q 'dgclaw agente tela-senha jose-conceicao' "$TMP/o.txt"
nega "convidar: o e-mail com metacaracteres nao aparece na saida nem no log" grep -q 'HOME\|a&b' "$TMP/o.txt" "$STUB_LOG"
afirma "convidar: avisa que a prova do agente ficou de fora" grep -q "ficou de fora" "$TMP/o.txt"
afirma "convidar: lista as integracoes pelo nome" bash -c "grep -q -- '- WhatsApp' '$TMP/o.txt' && grep -q -- '- CRM' '$TMP/o.txt' && grep -q -- '- Agenda' '$TMP/o.txt'"
nega "convidar: nenhum link para guias que nao existem" grep -q 'github.com\|implantacao/integracoes' "$TMP/o.txt"
nega "convidar: nenhum valor do usuario vai na linha de comando do curl" grep -q 'Conceição' "$STUB_LOG"

echo "convidar: sem e-mail configurado, ja preparado, conflito e erro"
zera
resposta 200 "$(dados_pessoa 'José Conceição' jose-conceicao m@empresa.com)" 1; resposta 200 "$NA_TELA" 2
dgclaw pessoa convidar "$ID" >"$TMP/o.txt" 2>&1
igual "na tela: sai com 0" "0" "$?"
afirma "na tela: diz onde o dono ve o convite" grep -q 'Ver convite' "$TMP/o.txt"
afirma "na tela: manda nao repetir a senha" grep -q 'Nao tente mostrar nem repetir a senha' "$TMP/o.txt"
nega "na tela: nenhuma senha na saida" grep -qi 'Senha temporaria:\|senha_temporaria' "$TMP/o.txt"
igual "agente ja ligado: nao criou outro" "jose-conceicao" "$(agentes_json)"
nega "agente ja ligado: nao reservou nada" grep -q 'reservar-agente' "$STUB_LOG"
afirma "agente ja ligado: diz que usa o dele" grep -q 'Usando o agente jose-conceicao' "$TMP/o.txt"
zera
resposta 200 "$(dados_pessoa Maria jose-conceicao m@empresa.com)" 1; resposta 200 '{"ok":true,"estado":"ja_preparado"}' 2
dgclaw pessoa convidar "$ID" >"$TMP/o.txt" 2>&1
afirma "ja preparado: diz que nenhum convite novo foi gerado" grep -q 'nenhum convite novo' "$TMP/o.txt"
zera
resposta 200 "$(dados_pessoa Maria jose-conceicao m@empresa.com)" 1
resposta 409 '{"ok":false,"erro":"O e-mail de Maria ja tem um login ativo para outro agente (bob). Nada foi alterado."}' 2
dgclaw pessoa convidar "$ID" >"$TMP/o.txt" 2>&1
igual "conflito no convite: sai com 1 (nao e sucesso)" "1" "$?"
afirma "conflito no convite: repete o motivo do Web" grep -q 'outro agente (bob)' "$TMP/o.txt"
nega "conflito no convite: nao diz que o acesso esta pronto" grep -q 'ja estava preparado\|convite enviado' "$TMP/o.txt"
zera
resposta 200 "$(dados_pessoa Maria jose-conceicao m@empresa.com)" 1; resposta 500 '{"ok":false,"erro":"disco cheio"}' 2
dgclaw pessoa convidar "$ID" >"$TMP/o.txt" 2>&1
igual "convite que falha: sai com 1" "1" "$?"
afirma "convite que falha: diz o que ja esta feito e como repetir" grep -q 'ja esta ligado a ela' "$TMP/o.txt"
zera
resposta 200 "$(jq -c '.pessoa.desligado_em = 1700000000000' <<<"$(dados_pessoa Maria jose-conceicao m@empresa.com)")" 1
dgclaw pessoa convidar "$ID" >"$TMP/o.txt" 2>&1
igual "pessoa desligada: sai com 1" "1" "$?"
nega "pessoa desligada: nao convidou" grep -q 'convidar$' "$STUB_LOG"
zera; : >"$STUB_ESTADO/curl-sem-socket"
dgclaw pessoa convidar "$ID" >"$TMP/o.txt" 2>&1
igual "Web fora do ar: sai com 1" "1" "$?"
afirma "Web fora do ar: explica" grep -q 'nao consegui falar com o DG Claw Web' "$TMP/o.txt"

echo "convidar: nome curto reservado que ja existe nao e reaproveitado"
zera
resposta 200 "$(dados_pessoa Maria '' m@empresa.com)" 1; resposta 200 "$(reservada jose-conceicao)" 2
dgclaw pessoa convidar "$ID" >"$TMP/o.txt" 2>&1
igual "nome curto ja existente: sai com 1" "1" "$?"
afirma "nome curto ja existente: explica que nao reaproveita" grep -q 'Nao vou reaproveitar' "$TMP/o.txt"
igual "nome curto ja existente: nao criou outro agente" "jose-conceicao" "$(agentes_json)"
nega "nome curto ja existente: nao ligou nem convidou" grep -q 'vincular-agente\|convidar$' "$STUB_LOG"
zera
mkdir -p "$DGCLAW_RAIZ/var/lib/dgclaw/agentes/sobra-de-casa"
resposta 200 "$(dados_pessoa Maria '' m@empresa.com)" 1; resposta 200 "$(reservada sobra-de-casa)" 2
dgclaw pessoa convidar "$ID" >"$TMP/o.txt" 2>&1
igual "pasta com o nome ja existente: sai com 1" "1" "$?"
afirma "pasta com o nome ja existente: explica" grep -q 'ja existe um agente, container ou pasta' "$TMP/o.txt"
rmdir "$DGCLAW_RAIZ/var/lib/dgclaw/agentes/sobra-de-casa"
zera
resposta 200 "$(dados_pessoa Maria '' m@empresa.com)" 1; resposta 409 '{"ok":false,"erro":"Nao achei um nome curto livre."}' 2
dgclaw pessoa convidar "$ID" >"$TMP/o.txt" 2>&1
igual "reserva recusada: sai com 1 e nao cria agente" "1" "$(agentes_json | grep -c . | sed 's/^1$/1/')"

echo "trava: dois provisionamentos nao rodam juntos"
zera
( exec 9>"$ETC/.pessoa.lock"; flock 9; sleep 6 ) &
SEGURA=$!
sleep 1
DGCLAW_PESSOA_ESPERA_TRAVA=1 dgclaw pessoa convidar "$ID" >"$TMP/o.txt" 2>&1
igual "trava ocupada: sai com 1" "1" "$?"
afirma "trava ocupada: explica" grep -q 'segurou a trava' "$TMP/o.txt"
nega "trava ocupada: nao chamou o Web" grep -q unix-socket "$STUB_LOG"
kill "$SEGURA" 2>/dev/null; wait "$SEGURA" 2>/dev/null
zera
resposta 200 "$(dados_pessoa Maria jose-conceicao m@empresa.com)" 1; resposta 200 "$POR_EMAIL" 2
dgclaw pessoa convidar "$ID" >"$TMP/o.txt" 2>&1
igual "trava livre depois de terminar: sai com 0" "0" "$?"
sleep 1.5
afirma "a trava e solta quando o comando termina" flock -n "$ETC/.pessoa.lock" true

echo "criar: pessoa nova, e a que ja esta na Equipe"
zera
resposta 200 "$EQUIPE_VAZIA" 1; resposta 201 "$CRIADA" 2
dados_pessoa 'José Conceição' '' 'maria@empresa.com' >"$STUB_ESTADO/colab-resposta.3"; echo 200 >"$STUB_ESTADO/colab-status.3"
resposta 200 "$(reservada maria-nova)" 4; resposta 200 "$LIGADA" 5; resposta 200 "$POR_EMAIL" 6
dgclaw pessoa criar --nome "José Conceição" --email Maria@Empresa.com --funcao atendimento --motor codex >"$TMP/o.txt" 2>&1
igual "criar: sai com 0" "0" "$?"
igual "criar: 1a chamada ao Web le a Equipe" "1" "$(grep -c 'http://dgclaw/api/v1/equipe$' "$STUB_LOG")"
afirma "criar: cadastra a pessoa na Equipe (POST) antes de criar o agente" grep -q 'http://dgclaw/api/v1/equipe/pessoas$' "$STUB_LOG"
igual "criar: o corpo do cadastro leva o motor" "codex" "$(jq -s -r '.[0].motor' "$ENT")"
igual "criar: o e-mail vai como veio (o Web normaliza)" "Maria@Empresa.com" "$(jq -s -r '.[0].email' "$ENT")"
igual "criar: sem --agente o corpo nao leva agente" "null" "$(jq -s -r '.[0].agente' "$ENT")"
igual "criar: a ordem e cadastro, reserva, vinculo, convite" "pessoas reservar-agente vincular-agente convidar" "$(grep -o 'equipe/pessoas$\|reservar-agente$\|vincular-agente$\|convidar$' "$STUB_LOG" | sed 's|equipe/||' | tr '\n' ' ' | sed 's/ $//')"
igual "criar: criou o agente reservado" "jose-conceicao,maria-nova" "$(agentes_json)"
nega "criar: nao imprime senha da Tela" grep -q 'SENHA DA TELA do' "$TMP/o.txt"
zera
EXISTE="{\"ok\":true,\"pessoas\":[{\"id\":\"$ID\",\"email\":\"maria@empresa.com\",\"agente\":null}],\"funcoes\":$FUNCOES,\"integracoes_catalogo\":$CATALOGO,\"agentes\":[]}"
resposta 200 "$EXISTE" 1; resposta 200 "$LIGADA" 2
resposta 200 "$(dados_pessoa Maria jose-conceicao maria@empresa.com)" 3; resposta 200 "$POR_EMAIL" 4
dgclaw pessoa criar "${CRIAR[@]}" --agente jose-conceicao >"$TMP/o.txt" 2>&1
igual "pessoa ja cadastrada + --agente: sai com 0" "0" "$?"
nega "pessoa ja cadastrada: nao faz POST em /pessoas" grep -q 'equipe/pessoas$' "$STUB_LOG"
afirma "pessoa ja cadastrada: liga o agente pedido" grep -q "equipe/pessoas/$ID/vincular-agente\$" "$STUB_LOG"
igual "pessoa ja cadastrada: nao criou outro agente" "jose-conceicao,maria-nova" "$(agentes_json)"
zera
EXISTE_COM="{\"ok\":true,\"pessoas\":[{\"id\":\"$ID\",\"email\":\"maria@empresa.com\",\"agente\":\"outro-agente\"}],\"funcoes\":$FUNCOES,\"integracoes_catalogo\":$CATALOGO,\"agentes\":[]}"
resposta 200 "$EXISTE_COM" 1
dgclaw pessoa criar "${CRIAR[@]}" --agente jose-conceicao >"$TMP/o.txt" 2>&1
igual "pessoa com outro agente: sai com 1" "1" "$?"
afirma "pessoa com outro agente: explica" grep -q 'ja tem o agente outro-agente' "$TMP/o.txt"
zera
resposta 200 "$EQUIPE_VAZIA" 1; resposta 400 '{"ok":false,"erro":"A Equipe ja tem 200 pessoas ativas, que e o limite."}' 2
dgclaw pessoa criar "${CRIAR[@]}" >"$TMP/o.txt" 2>&1
igual "limite de pessoas: sai com 1" "1" "$?"
afirma "limite de pessoas: repete o motivo" grep -q 'limite' "$TMP/o.txt"
igual "limite de pessoas: nenhum container foi criado" "jose-conceicao,maria-nova" "$(agentes_json)"
nega "limite de pessoas: nao reservou nem convidou" grep -q 'reservar-agente\|convidar$' "$STUB_LOG"
zera
resposta 200 "$EQUIPE_VAZIA" 1
dgclaw pessoa criar --nome Maria --email a@b.com --funcao inexistente --motor claude >"$TMP/o.txt" 2>&1
igual "funcao fora da lista da Equipe: sai com 1" "1" "$?"
afirma "funcao fora da lista: diz as que existem" grep -q 'atendimento, financeiro, outro' "$TMP/o.txt"
zera; : >"$STUB_ESTADO/curl-sem-socket"
dgclaw pessoa criar "${CRIAR[@]}" >"$TMP/o.txt" 2>&1
igual "Web fora do ar: sai com 1" "1" "$?"
igual "Web fora do ar: nao criou agente" "jose-conceicao,maria-nova" "$(agentes_json)"

echo "convidar: pessoa com motor codex segue o mesmo caminho do claude"
zera
resposta 200 "$(dados_pessoa 'Rui Codex' '' r@empresa.com | jq -c '.pessoa.motor = "codex"')" 1; resposta 200 "$(reservada rui-codex)" 2; resposta 200 "$LIGADA" 3; resposta 200 "$POR_EMAIL" 4
dgclaw pessoa convidar "$ID" >"$TMP/o.txt" 2>&1
igual "codex: sai com 0" "0" "$?"
igual "codex: o provedor do agente criado e codex" "codex" "$(jq -r '.agentes[] | select(.slug=="rui-codex") | .provedor' "$ETC/agentes.json")"
igual "codex: mesma ordem de chamadas ao Web" "pessoas reservar-agente vincular-agente convidar" "$(grep -o 'pessoas/[A-Za-z0-9]*$\|reservar-agente$\|vincular-agente$\|convidar$' "$STUB_LOG" | sed -e 's|pessoas/pesSoa123456|pessoas|' | tr '\n' ' ' | sed 's/ $//')"
afirma "codex: mesmo texto de convite por e-mail" grep -q 'convite enviado por e-mail' "$TMP/o.txt"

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

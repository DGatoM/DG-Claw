#!/usr/bin/env bash
# Gravacao e leitura dentro da casa do agente: tudo vale a partir da pasta do agente, sem seguir link, mesmo com
# o conteudo da casa mudando durante a operacao. Nada fora da casa muda de conteudo, dono ou modo.
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar
FUNCOES="$(declare -f ok mal)"
# shellcheck source=lib/comum.sh
. "$REPO/lib/comum.sh"
# lib/comum.sh tem o proprio ok() (saida do dgclaw); aqui volta o do teste, que conta.
eval "$FUNCOES"
ENSAIO=0

# As funcoes da CLI, tiradas de bin/dgclaw uma a uma (o arquivo inteiro rodaria o comando).
for f in criar_pasta escrever_se_mudou escrever_se_novo config_sh_valor sed_esc renderizar_template \
    regra_canal_dgchat regravar_identidade_md gmail_so_leitura; do
    eval "$(sed -n "/^$f() {/,/^}/p" "$CLI")"
done
# shellcheck disable=SC2034 # usadas pelas funcoes tiradas de bin/dgclaw
APP_DIR="$REPO"
# shellcheck disable=SC2034
TEXTO_PAPEL_NEUTRO=papel
# shellcheck disable=SC2034
TEXTO_JEITO_NEUTRO=jeito

CASA="$LIB/agentes/ana"
H="$CASA/home"
P="$H/.plataforma"
FORA="$TMP/fora"
UG=1001001:1001001
mkdir -p "$P" "$FORA"
dono_modo() { stat -c '%u:%g %a' "$1"; }

echo "temporario trocado por link enquanto o conteudo ainda chega"
printf 'intocado\n' >"$FORA/arquivo"; chmod 600 "$FORA/arquivo"
antes="$(dono_modo "$FORA/arquivo")"
mkfifo "$TMP/entrada"
( escrever_arquivo "$P/identidade.md" 644 "$UG" <"$TMP/entrada" ) >/dev/null 2>&1 &
gravador=$!
exec 5>"$TMP/entrada"
sleep 1
vistos=0
for t in "$P"/.identidade*; do
    [ -e "$t" ] && ln -sfn "$FORA/arquivo" "$t" && vistos=$((vistos + 1))
done
printf 'novo\n' >&5
exec 5>&-
wait "$gravador"
igual "nao ha temporario enquanto a entrada esta aberta" "0" "$vistos"
igual "o arquivo de fora mantem dono e modo" "$antes" "$(dono_modo "$FORA/arquivo")"
igual "o arquivo de fora mantem o conteudo" "intocado" "$(cat "$FORA/arquivo")"
igual "o destino recebeu o conteudo" "novo" "$(cat "$P/identidade.md" 2>/dev/null)"
nega "o destino nao e um link" test -L "$P/identidade.md"

echo "temporario trocado por link logo que aparece"
cat >"$TMP/trocar-tmp.py" <<'PY'
import os, signal, sys
pasta, alvo, saida, pai = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
parar = []
signal.signal(signal.SIGTERM, lambda *_: parar.append(1))
os.chdir(pasta)
n = 0
while not parar and os.getppid() == pai:
    for nome in os.listdir("."):
        if nome.startswith(".grande") and not os.path.islink(nome):
            try:
                os.symlink(alvo, "troca")
                os.rename("troca", nome)
                n += 1
            except OSError:
                pass
with open(saida, "w") as f:
    f.write("%d\n" % n)
PY
head -c 8000000 /dev/zero >"$TMP/grande"
python3 -I "$TMP/trocar-tmp.py" "$P" "$FORA/arquivo" "$TMP/trocas-tmp" $$ &
trocador=$!
sleep 0.3
mentiu=0
for i in $(seq 20); do
    if ( escrever_arquivo "$P/grande$i" 644 "$UG" <"$TMP/grande" ) >/dev/null 2>&1 && [ -L "$P/grande$i" ]; then mentiu=$((mentiu + 1)); fi
done
kill "$trocador"
wait "$trocador" 2>/dev/null
igual "gravacao que publicou outra coisa nao diz que deu certo" "0" "$mentiu"
afirma "o temporario foi mesmo trocado" test "$(cat "$TMP/trocas-tmp" 2>/dev/null || echo 0)" -gt 0
igual "o arquivo de fora mantem dono e modo" "$antes" "$(dono_modo "$FORA/arquivo")"
igual "o arquivo de fora mantem o conteudo" "intocado" "$(cat "$FORA/arquivo")"

echo "pasta trocada por link em laco"
rm -rf "$P"; mkdir -p "$P"
mkdir "$TMP/alvo-fora"; chmod 750 "$TMP/alvo-fora"
ln -s "$TMP/alvo-fora" "$H/.x"
antes="$(dono_modo "$TMP/alvo-fora")"
cat >"$TMP/trocar.py" <<'PY'
import ctypes, os, signal, sys
libc = ctypes.CDLL(None, use_errno=True)
a, b, saida, pai = os.fsencode(sys.argv[1]), os.fsencode(sys.argv[2]), sys.argv[3], int(sys.argv[4])
parar = []
signal.signal(signal.SIGTERM, lambda *_: parar.append(1))
n = 0
while not parar and os.getppid() == pai:
    if libc.renameat2(-100, a, -100, b, 2) == 0:
        n += 1
with open(saida, "w") as f:
    f.write("%d\n" % n)
PY
python3 -I "$TMP/trocar.py" "$P" "$H/.x" "$TMP/trocas" $$ &
trocador=$!
sleep 0.3
certas=0
for i in $(seq 120); do
    if ( printf 'conteudo\n' | escrever_arquivo "$P/a$i" 644 "$UG" ) >/dev/null 2>&1; then certas=$((certas + 1)); fi
    ( criar_pasta 700 "$UG" "$P/d$i" ) >/dev/null 2>&1
    ( criar_pasta 700 "$UG" "$P" ) >/dev/null 2>&1
done
kill "$trocador"
wait "$trocador" 2>/dev/null
afirma "a pasta foi mesmo trocada durante o laco" test "$(cat "$TMP/trocas" 2>/dev/null || echo 0)" -gt 0
afirma "ao menos uma gravacao deu certo ($certas de 120)" test "$certas" -gt 0
igual "nada foi criado fora da casa" "0" "$(find "$TMP/alvo-fora" -mindepth 1 | wc -l | tr -d ' ')"
igual "a pasta de fora mantem dono e modo" "$antes" "$(dono_modo "$TMP/alvo-fora")"

echo "AGENT.md como link para um arquivo de fora"
rm -rf "$H"; mkdir -p "$P"
printf 'CONTEUDO-DE-FORA\n' >"$FORA/nota"
ln -s "$FORA/nota" "$H/AGENT.md"
identidade() {
    ( C_HOME="$H" C_UG="$UG" C_SLUG=ana C_NOME=Ana C_DONO_TEXTO=Marta regravar_identidade_md ) >"$TMP/identidade.txt" 2>&1
}
nega "a identidade nao e regravada" identidade
nega "o conteudo de fora nao aparece no identidade.md" grep -q CONTEUDO-DE-FORA "$P/identidade.md"
afirma "a mensagem diz a causa" grep -q "link" "$TMP/identidade.txt"

echo "FIFO no lugar de um arquivo nao trava"
rm -f "$H/AGENT.md"
mkfifo "$H/AGENT.md" "$P/config.sh" "$P/settings.json" "$P/destino"
export -f casa_ler _casa_separar _casa_py _casa_falhou falha falha_codigo config_sh_valor
export _DG_CASA_PROG DG_LIB _C_ER _C_0 ENSAIO
# shellcheck disable=SC2016 # os $ sao do bash de dentro
com_prazo() { timeout 10 bash -c 'set -uo pipefail; R="$DGCLAW_RAIZ"; "$@"' _ "$@" >"$TMP/fifo.txt" 2>&1; }
com_prazo casa_ler "$H/AGENT.md"
igual "casa_ler recusa o FIFO (1, sem estourar o prazo)" "1" "$?"
com_prazo config_sh_valor "$P/config.sh" DGCLAW_NAME
igual "config_sh_valor recusa o FIFO" "1" "$?"
( identidade ) &
espera=$!
( sleep 20; kill "$espera" 2>/dev/null ) &
vigia=$!
wait "$espera"
igual "a identidade com AGENT.md em FIFO falha sem travar" "1" "$?"
kill "$vigia" 2>/dev/null
( escrever_arquivo "$P/destino" 644 "$UG" <<<"x" ) >/dev/null 2>&1
igual "gravar por cima de um FIFO e recusado" "1" "$?"
afirma "o FIFO continua la" test -p "$P/destino"

( escrever_se_novo "$P/destino" 644 "$UG" <<<"x" ) >/dev/null 2>&1
igual "--se-novo tambem recusa o FIFO" "1" "$?"
( casa_ajustar "$P" 700 "$UG" ) >/dev/null 2>&1
igual "casa_ajustar com modo recusa pasta" "1" "$?"

echo "leitura, resumo e mensagens"
rm -rf "$H"; mkdir -p "$P"
printf 'regra\n' >"$H/AGENT.md"
ln "$H/AGENT.md" "$H/AGENTS.md"
igual "casa_ler le AGENT.md e AGENTS.md ligados" "regra" "$(casa_ler "$H/AGENT.md")"
printf '\n' >"$P/settings.json"; chmod 600 "$P/settings.json"
( garantir_pular_aviso_bypass "$P/settings.json" ) >/dev/null 2>&1
igual "settings.json so com quebra de linha fica como esta" "1 600" "$(stat -c '%s %a' "$P/settings.json")"
for bytes in '\0' '{\0}\0'; do
    # shellcheck disable=SC2059 # o formato e o proprio conteudo
    printf "$bytes" >"$P/settings.json"; cp "$P/settings.json" "$TMP/original"
    ( garantir_pular_aviso_bypass "$P/settings.json" ) >/dev/null 2>&1
    afirma "settings.json com bytes nulos fica identico" cmp -s "$P/settings.json" "$TMP/original"
done
printf '{"minha":1}\n' >"$P/settings.json"
( garantir_pular_aviso_bypass "$P/settings.json" ) >/dev/null 2>&1
igual "settings.json valido ganha a chave e guarda o resto" "1 true" "$(jq -r '"\(.minha) \(.skipDangerousModePermissionPrompt)"' "$P/settings.json")"
head -c 20000000 /dev/zero >"$P/grande"
igual "casa_sha resume arquivo acima do limite de leitura" "$(sha256sum <"$P/grande" | cut -d' ' -f1)" "$(casa_sha "$P/grande")"
printf 'linha\n' | casa_acrescentar "$P/reg.log" 640 "$UG"
printf 'mais\n' | casa_acrescentar "$P/reg.log" 600 "$UG"
igual "casa_acrescentar cria e soma" "linha mais" "$(tr '\n' ' ' <"$P/reg.log" | sed 's/ $//')"
chown 0:0 "$P/reg.log" 2>/dev/null; printf 'fim\n' | casa_acrescentar "$P/reg.log" 600 "$UG"
if [ "$(id -u)" -eq 0 ]; then igual "casa_acrescentar devolve o dono pedido" "$UG" "$(stat -c %u:%g "$P/reg.log")"; fi
igual "sem mudar o modo de quem ja existe" "640" "$(stat -c %a "$P/reg.log")"
ln -s "$FORA/nota" "$P/reg-link"
( casa_acrescentar "$P/reg-link" 644 "$UG" <<<x ) >/dev/null 2>&1
igual "casa_acrescentar recusa link" "1" "$?"
igual "e o arquivo de fora fica igual" "CONTEUDO-DE-FORA" "$(cat "$FORA/nota")"
truncate -s 1T "$P/esparso"
( casa_sha "$P/esparso" ) >/dev/null 2>&1
igual "casa_sha recusa arquivo grande demais, sem ler tudo" "4" "$?"
printf 'x\n' >"$P/reservado"
python3 -I -c 'import fcntl,signal,sys,time
signal.signal(signal.SIGIO, signal.SIG_IGN)
f=open(sys.argv[1],"r+"); fcntl.fcntl(f, fcntl.F_SETLEASE, fcntl.F_WRLCK); open(sys.argv[2],"w").close(); time.sleep(20)' "$P/reservado" "$TMP/reservou" &
reserva=$!
for _ in $(seq 50); do [ -e "$TMP/reservou" ] && break; sleep 0.1; done
( casa_sha "$P/reservado" ) >/dev/null 2>&1
igual "casa_sha recusa arquivo reservado por outro programa, sem esperar" "4" "$?"
kill "$reserva"; wait "$reserva" 2>/dev/null
( casa_sha "$P/nada" ) >/dev/null 2>&1
igual "casa_sha de arquivo ausente sai com 3" "3" "$?"
ln -s "$FORA/nota" "$P/atalho"
( casa_sha "$P/atalho" ) >/dev/null 2>&1
igual "casa_sha recusa link" "4" "$?"
# shellcheck disable=SC2016 # o nome tem mesmo um $( )
ruim="$P/x"$'\e[2J\n''$(id)'
ln -s "$FORA/nota" "$ruim"
( casa_ler "$ruim" ) >"$TMP/ruim.txt" 2>&1
nega "nome com caractere de controle nao vai cru para a tela" grep -q $'\e' "$TMP/ruim.txt"
afirma "o comando sugerido leva o nome escapado" grep -qF -- "$(printf %q "$ruim")" "$TMP/ruim.txt"

echo "aviso de identidade antiga (dgclaw status)"
eval "$(sed -n '/^avisar_identidade_antiga() {/,/^}/p' "$CLI")"
s_aviso() { printf 'AVISO %s\n' "$*"; }
# shellcheck disable=SC2016 # os $ sao do bash de dentro
estado() { timeout 10 bash -c 'set -euo pipefail; R="$DGCLAW_RAIZ"; avisar_identidade_antiga ana "$1"; echo seguiu' _ "$H" 2>&1; }
export -f avisar_identidade_antiga s_aviso
afirma "sem o arquivo: avisa que falta a secao" grep -q "ainda nao tem a secao" <<<"$(estado)"
printf '## Onde você está e o que você consegue fazer\n' >"$P/identidade.md"
igual "com a secao: nenhum aviso" "seguiu" "$(estado)"
rm "$P/identidade.md"; mkfifo "$P/identidade.md"
saida="$(estado)"
afirma "FIFO: avisa e o status segue" grep -q "seguiu" <<<"$saida"
afirma "com o motivo" grep -q "nao consegui ler" <<<"$saida"

echo "conferencia depois de atualizar"
B="$TMP/backup"; mkdir -p "$B/vazio" "$DGCLAW_RAIZ/etc/dgclaw"
tar -czf "$B/config.tar.gz" -C "$B/vazio" .
REL="var/lib/dgclaw/agentes/ana/home/.plataforma"
printf 'igual\n' >"$P/igual.md"
printf 'muda\n' >"$P/x"$'\e'"[2J FRASE.md"
rm -f "$P/FRASE link.md"; ln -s "$FORA/nota" "$P/FRASE link.md"
printf 'chave\n' >"$DGCLAW_RAIZ/etc/dgclaw/chave"
{
    echo '[sha256]'
    printf '%s  %s\n' "$(sha256sum <"$P/igual.md" | cut -d' ' -f1)" "$REL/igual.md"
    printf '%064d  %s\n' 0 "$REL/x"$'\e'"[2J FRASE.md" 0 "$REL/FRASE link.md"
} >"$B/MANIFESTO.txt"
conferir() (
    # shellcheck source=lib/atualizar.sh
    . "$REPO/lib/atualizar.sh"
    # shellcheck disable=SC2034
    ENSAIO=0
    atualizar_conferir "$B"
    echo "problemas=$ATU_PROBLEMAS"
)
conferir >"$TMP/conferir.txt" 2>&1
afirma "link no lugar de um arquivo da casa avisa, sem contar como problema da atualizacao" grep -qx "problemas=0" "$TMP/conferir.txt"
afirma "o aviso diz de qual agente e a causa" grep -q "casa do agente 'ana' nao pode ser lido para conferir (e um atalho" "$TMP/conferir.txt"
afirma "e o que mudou tambem" grep -q "casa do agente 'ana' mudou durante a atualizacao" "$TMP/conferir.txt"
sem_nomes() { nega "$1: o nome do arquivo nao aparece" grep -qE $'\e|FRASE|link\\.md|igual\\.md|sumiu\\.md' "$TMP/conferir.txt"; }
sem_nomes "atalho e mudanca"
afirma "e nao diz que tudo foi conferido" grep -q "1 arquivo(s) da casa dos agentes ficaram sem conferir" "$TMP/conferir.txt"
conferir_com_erro() ( casa_sha() { return 1; }; conferir )
conferir_com_erro >"$TMP/conferir.txt" 2>&1
afirma "erro de leitura do disco conta como problema" grep -qx "problemas=3" "$TMP/conferir.txt"
afirma "e diz que foi erro de leitura" grep -q "casa do agente 'ana' nao pode ser lido para conferir (erro de leitura)" "$TMP/conferir.txt"
sem_nomes "erro de leitura"
cp "$B/MANIFESTO.txt" "$TMP/manifesto"
printf '%064d  %s\n' 0 "$REL/FRASE sumiu.md" >>"$B/MANIFESTO.txt"
conferir >"$TMP/conferir.txt" 2>&1
afirma "arquivo que sumiu conta como problema" grep -qx "problemas=1" "$TMP/conferir.txt"
afirma "e diz de qual agente" grep -q "casa do agente 'ana' existia antes e sumiu" "$TMP/conferir.txt"
sem_nomes "sumico"
cp "$TMP/manifesto" "$B/MANIFESTO.txt"
printf '%064d  %s\n' 0 "etc/dgclaw/chave" >>"$B/MANIFESTO.txt"
conferir >"$TMP/conferir.txt" 2>&1
afirma "chave do sistema que mudou continua contando" grep -qx "problemas=1" "$TMP/conferir.txt"

echo "Gmail so leitura"
exigir_ferramentas() { :; }
SL="$H/.claude/settings.local.json"
REG="$H/.dgclaw/logs/permissoes.log"
# shellcheck disable=SC2034 # usadas por gmail_so_leitura
gmail() { ( C_HOME="$H" C_UG="$UG" C_SLUG=ana; gmail_so_leitura ) >"$TMP/gmail.txt" 2>&1; }
afirma "caminho normal sai com 0" gmail
afirma "bloqueia o envio" grep -q "Gmail__send_message" "$SL"
afirma "diz que ficou so leitura" grep -q "Gmail so leitura (" "$TMP/gmail.txt"
igual "e anota uma vez" "1" "$(grep -c -- "-> leitura" "$REG")"
rm "$SL" "$REG"
# shellcheck disable=SC2317 # chamada por dentro de gmail
sem_disco() ( escrever_se_novo() { cat >/dev/null; falha "sem disco" "tente de novo"; }; gmail )
nega "falha ao gravar as regras sai com erro" sem_disco
nega "e nao anota" test -e "$REG"
# Outro processo cria o arquivo entre a conferencia inicial e a gravacao.
no_intervalo() (
    eval "de_verdade_$(declare -f escrever_se_novo)"
    # shellcheck disable=SC2317 # chamada por dentro de gmail
    escrever_se_novo() { printf '{}\n' >"$SL"; de_verdade_escrever_se_novo "$@"; }
    gmail
)
afirma "arquivo que surge no intervalo nao derruba o comando" no_intervalo
igual "e fica como esta" "{}" "$(cat "$SL")"
afirma "avisa que o bloqueio nao foi confirmado" grep -q "Nao confirmei o bloqueio" "$TMP/gmail.txt"
nega "sem dizer que ficou so leitura" grep -q "Gmail so leitura (" "$TMP/gmail.txt"
nega "nem anotar" test -e "$REG"
rm "$SL"; mkdir -p "$REG"
nega "falha so no registro sai com erro" gmail
afirma "que fala do registro" grep -q "gravar .*permissoes.log" "$TMP/gmail.txt"
afirma "e as regras valem" grep -q "Gmail__send_message" "$SL"

echo "caminho normal"
rm -rf "$H"; mkdir -p "$H"
printf 'um\ndois\n' | escrever_arquivo "$P/sub/arquivo" 640 "$UG"
igual "grava criando as pastas" "um dois" "$(tr '\n' ' ' <"$P/sub/arquivo" | sed 's/ $//')"
igual "com o modo pedido" "640" "$(stat -c %a "$P/sub/arquivo")"
if [ "$(id -u)" -eq 0 ]; then igual "e o dono pedido" "$UG" "$(stat -c %u:%g "$P/sub/arquivo")"; fi
printf 'outro\n' | escrever_se_novo "$P/sub/arquivo" 644 "$UG"
igual "--se-novo nao troca o que existe" "um" "$(head -n 1 "$P/sub/arquivo")"
igual "nem muda o modo" "640" "$(stat -c %a "$P/sub/arquivo")"
printf 'outro\n' | escrever_se_novo "$P/sub/novo" 644 "$UG"
igual "--se-novo grava o que falta" "outro" "$(cat "$P/sub/novo")"
_casa_separar "$LIB/./agentes//ana/./home/x"
igual "caminho com /./ e // cai na mesma casa" "$CASA home/x" "$CASA_BASE $CASA_REL"
criar_pasta 700 "$UG" "$P/pasta/funda"
chmod 750 "$P/pasta"
igual "criar_pasta com o modo pedido" "700" "$(stat -c %a "$P/pasta/funda")"
dono "$UG" "$P/sub/novo" "$P/pasta"
igual "dono() nao muda o modo" "644" "$(stat -c %a "$P/sub/novo")"
igual "dono() em pasta tambem nao" "750" "$(stat -c %a "$P/pasta")"
igual "nao sobra temporario" "0" "$(find "$P" -name '.*' -type f | wc -l | tr -d ' ')"
printf 'export DGCLAW_NAME='\''Ana'\''\n' | escrever_arquivo "$P/config.sh" 644 "$UG"
igual "config_sh_valor le o valor" "Ana" "$(config_sh_valor "$P/config.sh" DGCLAW_NAME)"
igual "arquivo ausente devolve vazio" "" "$(config_sh_valor "$P/nao-existe" DGCLAW_NAME)"
printf 'minha regra\n\n\n' >"$H/AGENT.md"
afirma "a identidade usa o AGENT.md" identidade
afirma "com o texto dele" grep -q "minha regra" "$P/identidade.md"

echo "a pasta do app trocada no meio do comando"
cp -r "$REPO/lib" "$TMP/app-lib"
# shellcheck disable=SC2016 # os $ sao do bash de dentro
afirma "continua gravando depois que o programa some do disco" env -u _DG_CASA_PROG bash -c \
    'set -euo pipefail; . "$1/comum.sh"; rm "$1/casa-arquivo.py"; printf "depois\n" | escrever_arquivo "$2" 644' _ "$TMP/app-lib" "$P/depois"
igual "com o conteudo" "depois" "$(cat "$P/depois" 2>/dev/null)"

fim

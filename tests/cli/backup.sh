#!/usr/bin/env bash
# `dgclaw backup`, `dgclaw backup listar` e `dgclaw restaurar`, numa raiz falsa com podman de mentira.
#
# Cobre: o backup cria pasta datada com MANIFESTO (versao e commit) e tars que abrem; listar mostra;
# nunca apaga; restaurar recusa backup de outra versao sem --mesmo-assim; restaurar faz o backup
# antes-de-restaurar, devolve a linha alterada do web.env, para e religa os agentes e agenda o
# reinicio do Admin; --simular nao muda nada. O rollback automatico do `atualizar` fica em atualizar.sh.
set -uo pipefail
# shellcheck source=tests/cli/_comum.sh
. "$(dirname "$0")/_comum.sh"
preparar

RAIZ="$DGCLAW_RAIZ"
ADMIN="$RAIZ/opt/dgclaw/admin"
BACKUPS="$RAIZ/var/backups/dgclaw"
COMMIT="0123456789abcdef0123456789abcdef01234567"

printf 'DGCLAW_DOMINIO=teste.exemplo.org\nDGCLAW_VERSAO=1.0.0\nDGCLAW_COMMIT=%s\n' "$COMMIT" >"$ETC/dgclaw.env"
printf 'GROQ_API_KEY=gsk_original\nDGCLAW_PANEL_USER=maria\n' >"$ETC/web.env"
printf '%s\n' '{"versao":1,"agentes":[{"slug":"admin","tipo":"admin"},{"slug":"ana","tipo":"agente","runner":"x:4311"}]}' >"$ETC/agentes.json"
mkdir -p "$ADMIN" "$LIB/agentes/ana/home" "$LIB/agentes/ana/cofre" "$LIB/web" "$RAIZ/etc/systemd/system"
printf '# Admin da Marta\n' >"$ADMIN/CLAUDE.md"
printf '# Memoria\nA Marta gosta de cafe.\n' >"$LIB/agentes/ana/home/MEMORY.md"
printf 'OPENAI_API_KEY=sk-ana\n' >"$LIB/agentes/ana/cofre/cofre.env"
: >"$RAIZ/etc/systemd/system/dgclaw-admin.service"
echo running >"$STUB_ESTADO/c-dgclaw-ana"
# Autorizacao de ligar no boot que existe na hora do backup: ela NAO entra no pacote (uma restauracao nao pode trazer de volta
# a autorizacao de outra epoca).
mkdir -p "$LIB/sentinela/ligar-no-boot"
printf 'slug=ana\ncontainer_id=idfalso-dgclaw-ana\naprovado_em=1\n' >"$LIB/sentinela/ligar-no-boot/ana"

echo "backup --simular"
dgclaw backup --simular >"$TMP/o1.txt" 2>&1; rc=$?
igual "--simular sai com 0" "0" "$rc"
afirma "avisa que e simulacao" grep -q 'SIMULACAO' "$TMP/o1.txt"
nega "simular nao cria a pasta de backups" test -e "$BACKUPS"

echo "backup"
mkdir -p "$LIB/agentes/ana/home/projeto/config"
printf 'documento do projeto\n' >"$LIB/agentes/ana/home/projeto/config/youtube-conta-dedicada"
dgclaw backup >"$TMP/o2.txt" 2>&1; rc=$?
igual "backup sai com 0" "0" "$rc"
[ "$rc" -eq 0 ] || sed 's/^/      | /' "$TMP/o2.txt" | tail -n 20
B1="$(find "$BACKUPS" -mindepth 1 -maxdepth 1 -type d -name '*-manual' | head -n 1)"
afirma "criou uma pasta datada com sufixo -manual" test -d "$B1"
igual "a pasta e so do root (700)" "700" "$(stat -c %a "$B1")"
for a in config admin dados; do afirma "$a.tar.gz abre" tar -tzf "$B1/$a.tar.gz"; done
afirma "o manifesto traz a versao instalada" grep -qx 'versao=1.0.0' "$B1/MANIFESTO.txt"
afirma "o manifesto traz o commit instalado" grep -qx "commit_instalado=$COMMIT" "$B1/MANIFESTO.txt"
afirma "o manifesto traz o motivo manual" grep -qx 'motivo=manual' "$B1/MANIFESTO.txt"
afirma "o manifesto diz que as casas entraram" grep -qx 'casas_dos_agentes_no_backup=sim' "$B1/MANIFESTO.txt"
afirma "o backup guarda a memoria da Ana" bash -c "tar -xzOf '$B1/dados.tar.gz' var/lib/dgclaw/agentes/ana/home/MEMORY.md | grep -q cafe"
afirma "imprime a pasta" grep -qF "$B1" "$TMP/o2.txt"
afirma "imprime o tamanho" grep -q 'Tamanho:' "$TMP/o2.txt"
afirma "imprime o comando para restaurar" grep -qF "sudo dgclaw restaurar $B1" "$TMP/o2.txt"

echo "backup --sem-casas"
sleep 1
dgclaw backup --sem-casas >"$TMP/o3.txt" 2>&1; rc=$?
igual "sai com 0" "0" "$rc"
B2="$(find "$BACKUPS" -mindepth 1 -maxdepth 1 -type d -name '*-manual' | sort | tail -n 1)"
afirma "sao duas pastas distintas" test "$B1" != "$B2"
afirma "o manifesto diz que as casas ficaram de fora" grep -qx 'casas_dos_agentes_no_backup=nao' "$B2/MANIFESTO.txt"
nega "a memoria da Ana nao entrou" bash -c "tar -xzOf '$B2/dados.tar.gz' var/lib/dgclaw/agentes/ana/home/MEMORY.md"
afirma "o cofre entrou" bash -c "tar -xzOf '$B2/dados.tar.gz' var/lib/dgclaw/agentes/ana/cofre/cofre.env | grep -q sk-ana"

echo "backup listar"
dgclaw backup listar >"$TMP/o4.txt" 2>&1; rc=$?
igual "listar sai com 0" "0" "$rc"
afirma "mostra as duas pastas" bash -c "grep -q '$(basename "$B1")' '$TMP/o4.txt' && grep -q '$(basename "$B2")' '$TMP/o4.txt'"
afirma "mostra motivo, versao e se tem as casas" bash -c "grep '$(basename "$B1")' '$TMP/o4.txt' | grep -q 'manual.*1.0.0.*sim' && grep '$(basename "$B2")' '$TMP/o4.txt' | grep -q 'manual.*1.0.0.*nao'"
nega "backup com opcao desconhecida e recusado" dgclaw backup --nada
igual "nenhum backup foi apagado" "2" "$(find "$BACKUPS" -mindepth 1 -maxdepth 1 -type d | wc -l)"

echo "restaurar: backup de outra versao"
sed -i 's/^DGCLAW_VERSAO=.*/DGCLAW_VERSAO=1.1.0/' "$ETC/dgclaw.env"
printf 'GROQ_API_KEY=gsk_mudou\nLINHA_NOVA=1\n' >"$ETC/web.env"
: >"$STUB_LOG"
dgclaw restaurar "$B1" >"$TMP/o5.txt" 2>&1; rc=$?
igual "recusa (codigo 1)" "1" "$rc"
afirma "explica a diferenca de versao" grep -q "versao '1.0.0'.*'1.1.0'" "$TMP/o5.txt"
afirma "aponta o atualizar --voltar" grep -qF "sudo dgclaw atualizar --voltar $B1" "$TMP/o5.txt"
afirma "oferece o --mesmo-assim" grep -q -- '--mesmo-assim' "$TMP/o5.txt"
afirma "o web.env nao foi tocado" grep -qx 'LINHA_NOVA=1' "$ETC/web.env"
nega "nao parou agente nenhum" grep -q '^podman stop' "$STUB_LOG"
igual "nao fez backup nenhum a mais" "2" "$(find "$BACKUPS" -mindepth 1 -maxdepth 1 -type d | wc -l)"

echo "restaurar: backup que nao abre"
mkdir -p "$TMP/ruim"; cp "$B1/MANIFESTO.txt" "$TMP/ruim/"; echo lixo >"$TMP/ruim/config.tar.gz"
dgclaw restaurar "$TMP/ruim" --mesmo-assim >"$TMP/o5b.txt" 2>&1; rc=$?
igual "recusa (codigo 1)" "1" "$rc"
afirma "diz qual arquivo nao abre" grep -q 'config.tar.gz do backup nao abre' "$TMP/o5b.txt"
nega "pasta que nao e backup e recusada" dgclaw restaurar "$TMP"

echo "restaurar --simular"
sed -i 's/^DGCLAW_VERSAO=.*/DGCLAW_VERSAO=1.0.0/' "$ETC/dgclaw.env"
cp "$ETC/web.env" "$TMP/web-antes.env"
: >"$STUB_LOG"
dgclaw restaurar "$B1" --simular >"$TMP/o6.txt" 2>&1; rc=$?
igual "--simular sai com 0" "0" "$rc"
afirma "avisa que e simulacao" grep -q 'SIMULACAO' "$TMP/o6.txt"
afirma "o web.env nao mudou" cmp -s "$ETC/web.env" "$TMP/web-antes.env"
nega "nao parou agente" grep -q '^podman stop' "$STUB_LOG"
nega "nao agendou reinicio" grep -q '^systemd-run' "$STUB_LOG"
igual "nenhum backup novo" "2" "$(find "$BACKUPS" -mindepth 1 -maxdepth 1 -type d | wc -l)"

cp -a "$B1" "$TMP/pacote-recompactado"
gzip -dc "$B1/admin.tar.gz" | gzip -1 >"$TMP/pacote-recompactado/admin.tar.gz"
nega "recusa pacote recompresso que diverge do hash integral" python3 -I "$REPO/scripts/empresa-config-backup.py" conferir "$TMP/pacote-recompactado"
cp -a "$B1" "$TMP/legado-com-programa"
cp "$B1/admin.tar.gz" "$TMP/legado-com-programa/app.tar.gz"
sed -i '/^pacote_/d; /^integridade_pacotes=/d; /^app_tar_gz_sha256=/d' "$TMP/legado-com-programa/MANIFESTO.txt"
nega "backup legado com programa exige o hash do programa" python3 -I "$REPO/scripts/empresa-config-backup.py" conferir "$TMP/legado-com-programa"
sed -i "/^\[sha256\]$/i app_tar_gz_sha256=$(sha256sum <"$TMP/legado-com-programa/app.tar.gz" | cut -d' ' -f1)" "$TMP/legado-com-programa/MANIFESTO.txt"
afirma "aceita o programa legado com hash correto" python3 -I "$REPO/scripts/empresa-config-backup.py" conferir "$TMP/legado-com-programa"
cp "$TMP/legado-com-programa/MANIFESTO.txt" "$TMP/legado-com-programa/.manifesto-em-preparo"
afirma "aceita a cópia explícita do manifesto válido" python3 -I "$REPO/scripts/empresa-config-backup.py" conferir "$TMP/legado-com-programa" "$TMP/legado-com-programa/.manifesto-em-preparo"
cp "$B1/config.tar.gz" "$TMP/legado-com-programa/app.tar.gz"
nega "recusa o programa divergente mesmo com manifesto válido" python3 -I "$REPO/scripts/empresa-config-backup.py" conferir "$TMP/legado-com-programa"
printf '[sha256]\n' >"$TMP/legado-com-programa/.manifesto-em-preparo"
nega "a CLI confere o manifesto temporário solicitado" python3 -I "$REPO/scripts/empresa-config-backup.py" conferir "$B1" "$TMP/legado-com-programa/.manifesto-em-preparo"
cp -a "$B1" "$TMP/comum-sem-hashes"
sed -i '/^\[sha256\]$/,$d' "$TMP/comum-sem-hashes/MANIFESTO.txt"
dgclaw restaurar "$TMP/comum-sem-hashes" >"$TMP/comum-sem-hashes.log" 2>&1
nega "restauração comum recusa manifesto truncado" test "$?" = 0
afirma "a restauração comum explica a divergência" grep -q 'arquivos do backup divergem do manifesto' "$TMP/comum-sem-hashes.log"

echo "restaurar"
printf 'slug=ana\ncontainer_id=idfalso-dgclaw-ana\naprovado_em=1\n' >"$LIB/sentinela/ligar-no-boot/ana"
: >"$LIB/sentinela/ligar-no-boot/.lixo-de-outra-epoca"
rm -f "$STUB_ESTADO/stop-ordem.log"
nega "o pacote de dados nao guarda as autorizacoes de ligar no boot" bash -c "tar -tzf '$B1/dados.tar.gz' | grep -q 'ligar-no-boot'"
printf 'novo conteudo da memoria\n' >"$LIB/agentes/ana/home/MEMORY.md"
sleep 1
mkdir -p "$LIB/agentes/ana/config" && printf 'sim\n' >"$LIB/agentes/ana/config/youtube-conta-dedicada"
: >"$STUB_LOG"
printf 'edicao posterior\n' >"$LIB/agentes/ana/home/projeto/config/youtube-conta-dedicada"
dgclaw restaurar "$B1" >"$TMP/o7.txt" 2>&1; rc=$?
igual "restaurar sai com 0" "0" "$rc"
[ "$rc" -eq 0 ] || sed 's/^/      | /' "$TMP/o7.txt" | tail -n 25
afirma "a linha alterada do web.env voltou ao valor do backup" grep -qx 'GROQ_API_KEY=gsk_original' "$ETC/web.env"
nega "a linha criada depois do backup saiu do web.env" grep -qx 'LINHA_NOVA=1' "$ETC/web.env"
afirma "arquivo pessoal homônimo do marcador também é restaurado" grep -qx 'documento do projeto' "$LIB/agentes/ana/home/projeto/config/youtube-conta-dedicada"
afirma "a memoria da Ana voltou" grep -q 'A Marta gosta de cafe' "$LIB/agentes/ana/home/MEMORY.md"
nega "a conta dedicada do YouTube foi desligada pela restauracao" test -e "$LIB/agentes/ana/config/youtube-conta-dedicada"
afirma "e o aviso diz como ligar de novo" grep -q 'conta dedicada do YouTube desligada no agente ana' "$TMP/o7.txt"
afirma "e cai de novo DEPOIS da ultima extracao (marcador que veio no backup sai)" bash -c "awk '/^_restaurar_extrair_tudo\\(\\)/{f=1} f&&/^}/{f=0} f&&/_restaurar_desligar_youtube/{d=NR} f&&/_restaurar_extrair \\\"/{e=NR} END{exit !(d&&e&&d>e)}' '$REPO/lib/backup.sh'"
afirma "a conta dedicada cai ANTES da primeira extracao (restauracao interrompida nao deixa o marcador)" bash -c "awk '/^_restaurar_extrair_tudo\(\)/{f=1} f&&/_restaurar_desligar_youtube/&&!d{d=NR} f&&/_restaurar_extrair \"/&&!e{e=NR} END{exit !(d&&e&&d<e)}' '$REPO/lib/backup.sh'"
afirma "fez o backup antes-de-restaurar" grep -rqx 'motivo=antes-de-restaurar' "$BACKUPS"
ANTES="$(grep -rlx 'motivo=antes-de-restaurar' "$BACKUPS" | head -n 1)"
afirma "esse backup guardou o web.env de antes de restaurar (com a linha nova)" bash -c "tar -xzOf '$(dirname "$ANTES")/config.tar.gz' etc/dgclaw/web.env | grep -qx 'LINHA_NOVA=1'"
afirma "esse backup guardou as casas dos agentes" bash -c "tar -xzOf '$(dirname "$ANTES")/dados.tar.gz' var/lib/dgclaw/agentes/ana/home/MEMORY.md | grep -q 'novo conteudo'"
igual "tres backups agora (nenhum foi apagado)" "3" "$(find "$BACKUPS" -mindepth 1 -maxdepth 1 -type d | wc -l)"
afirma "parou a Ana antes de restaurar" grep -q '^podman stop .*dgclaw-ana' "$STUB_LOG"
afirma "religou a Ana depois" grep -q '^podman start dgclaw-ana' "$STUB_LOG"
afirma "a autorizacao da Ana saiu ANTES do stop (revogada antes de parar)" grep -qx 'stop dgclaw-ana sem-autorizacao' "$STUB_ESTADO/stop-ordem.log"
nega "a pasta das autorizacoes foi apagada depois da extracao (lixo de outra epoca sumiu)" test -e "$LIB/sentinela/ligar-no-boot/.lixo-de-outra-epoca"
afirma "a Ana, religada pelo iniciar, tem autorizacao de novo" test -f "$LIB/sentinela/ligar-no-boot/ana"
afirma "agendou o reinicio do Admin desacoplado" grep -q '^systemd-run --on-active=20 --unit=dgclaw-admin-restart-' "$STUB_LOG"
nega "nunca reiniciou o Admin direto" grep -q '^systemctl restart dgclaw-admin' "$STUB_LOG"
afirma "diz como desfazer" grep -q 'Para desfazer: sudo dgclaw restaurar ' "$TMP/o7.txt"

echo "restaurar --mesmo-assim com outra versao"
sed -i 's/^DGCLAW_VERSAO=.*/DGCLAW_VERSAO=1.1.0/' "$ETC/dgclaw.env"
sleep 1
dgclaw restaurar "$B1" --mesmo-assim >"$TMP/o8.txt" 2>&1; rc=$?
igual "com --mesmo-assim restaura" "0" "$rc"
afirma "avisa da diferenca de versao" grep -q 'diferente da instalada' "$TMP/o8.txt"

echo "restaurar: autorizacao trazida pelos hardlinks do pacote tambem e apagada"
# O python3 de mentira roda o de verdade e, depois do passo `hardlinks`, recoloca uma autorizacao de outra epoca (o que um pacote
# importado com hardlink faria). Ela tem de sumir antes de os agentes religarem.
mkdir "$TMP/py-hardlink"
cat >"$TMP/py-hardlink/python3" <<'STUB_PY'
#!/usr/bin/env bash
"$PY_REAL" "$@"; rc=$?
for a in "$@"; do
    if [ "$a" = hardlinks ] && [ "$rc" -eq 0 ]; then
        mkdir -p "$DGCLAW_RAIZ/var/lib/dgclaw/sentinela/ligar-no-boot"
        printf 'slug=ana\ncontainer_id=idfalso-dgclaw-ana\naprovado_em=1\n' >"$DGCLAW_RAIZ/var/lib/dgclaw/sentinela/ligar-no-boot/ana"
        : >"$DGCLAW_RAIZ/var/lib/dgclaw/sentinela/ligar-no-boot/.veio-no-hardlink"
    fi
done
exit "$rc"
STUB_PY
chmod +x "$TMP/py-hardlink/python3"
sleep 1
PY_REAL="$(command -v python3)" PATH="$TMP/py-hardlink:$PATH" dgclaw restaurar "$B1" --mesmo-assim >"$TMP/o-hl.txt" 2>&1; rc=$?
igual "restaurar com autorizacao vinda pelo hardlink: sai com 0" "0" "$rc"
nega "a autorizacao que veio no hardlink sumiu antes de religar" test -e "$LIB/sentinela/ligar-no-boot/.veio-no-hardlink"
afirma "a Ana, religada pelo iniciar, tem autorizacao propria (com o ID do container de agora)" grep -qx 'container_id=idfalso-dgclaw-ana' "$LIB/sentinela/ligar-no-boot/ana"
igual "e a autorizacao e a de agora, nao a de aprovado_em=1" "0" "$(grep -c '^aprovado_em=1$' "$LIB/sentinela/ligar-no-boot/ana")"
igual "nos dois fluxos (normal e empresa) a limpeza vem logo depois dos hardlinks" "2" "$(grep -A2 'restauracao-pendente.py" hardlinks' "$REPO/lib/backup.sh" | grep -c 'boot_autorizacao_apagar_pasta')"

echo "agente criado depois do backup"
jq '.agentes += [{"slug":"beto","tipo":"agente","runner":"x:4312"}]' "$ETC/agentes.json" >"$TMP/ag.json" && cp "$TMP/ag.json" "$ETC/agentes.json"
sed -i 's/^DGCLAW_VERSAO=.*/DGCLAW_VERSAO=1.0.0/' "$ETC/dgclaw.env"
dgclaw restaurar "$B1" >"$TMP/o9.txt" 2>&1; rc=$?
igual "recusa (codigo 1)" "1" "$rc"
afirma "lista o agente novo" grep -q 'DEPOIS desse backup: beto' "$TMP/o9.txt"

echo "pontos de extensao"
for f in backup_caminhos_extras backup_aplicar_retencao depois_de_restaurar depois_de_atualizar; do
    afirma "$f existe no lib/backup.sh com o padrao que nao faz nada" grep -q "^$f() { return 0; }" "$REPO/lib/backup.sh"
done

echo "restaurar o estado de antes após interrupção"
mkdir -p "$TMP/falhar-uma-extracao" "$ADMIN/roteiros" "$LIB/agentes/ana/home/pasta"
printf 'somente no arquivo de backup\n' >"$ADMIN/roteiros/arquivado"
cp "$ADMIN/roteiros/arquivado" "$LIB/agentes/ana/home/pasta/arquivado"
dgclaw backup >"$TMP/backup-para-interromper.log" 2>&1
alvo=$(find "$BACKUPS" -mindepth 1 -maxdepth 1 -name '*-manual*' -type d | sort | tail -1)
mv "$ADMIN/roteiros/arquivado" "$TMP/admin-guardado"
mv "$LIB/agentes/ana/home/pasta/arquivado" "$TMP/casa-guardada"
cat >"$TMP/falhar-uma-extracao/tar" <<'FIM_TAR'
#!/usr/bin/env bash
/usr/bin/tar "$@" || exit $?
if [[ "$1" = -xzf && "$2" = "$ARQUIVO_INTERROMPIDO/dados.tar.gz" ]]; then exit 1; fi
FIM_TAR
chmod 700 "$TMP/falhar-uma-extracao/tar"
ARQUIVO_INTERROMPIDO="$alvo" PATH="$TMP/falhar-uma-extracao:$PATH" dgclaw restaurar "$alvo" >"$TMP/interrompida.log" 2>&1
nega "a falha da extração interrompe a CLI" test "$?" = 0
anterior=$(sed -n 's/.*o comando de recuperacao e: sudo dgclaw restaurar //p' "$TMP/interrompida.log" | tail -1)
printf 'documento independente\n' >"$ADMIN/roteiros/criado-depois"
igual "o diário comum exige retomada explícita" iniciar "$(python3 -I "$REPO/scripts/restauracao-pendente.py" estado "$RAIZ" "$anterior" "$anterior")"
printf '{\n' >"$ETC/agentes.json"
printf 'DGCLAW_VERSAO=interrompida\n' >"$ETC/dgclaw.env"
dgclaw restaurar "$anterior" >"$TMP/recuperada.log" 2>&1
igual "a CLI recupera o estado anterior" "0" "$?"
nega "arquivo da tentativa recolhido no Admin" test -e "$ADMIN/roteiros/arquivado"
nega "arquivo da tentativa recolhido na casa" test -e "$LIB/agentes/ana/home/pasta/arquivado"
afirma "o documento independente permanece ativo" test -f "$ADMIN/roteiros/criado-depois"
igual "os dois conteúdos recolhidos foram preservados" "2" "$(find "$anterior" -path '*/.dgclaw-recuperacao-*/*' -type f | wc -l)"

echo "cofre empresarial em diretório de dados personalizado"
casa="$LIB/agentes/prova"
mkdir -p "$RAIZ/srv/empresa-web/empresa" "$casa/runner" "$casa/home" "$casa/cofre"
jq -n --arg cofre "$casa/cofre/cofre.env" --arg home "$casa/home" \
    '{versao:1, agentes:[{slug:"prova",tipo:"agente",agente_id:"prova",instancia:"teste",home_host:$home,cofre_arquivo:$cofre,runner:"http://127.0.0.1:4311"}]}' > "$ETC/agentes.json"
ln -s empresa-web "$RAIZ/srv/web-ativo"
printf 'DGCLAW_WEB_DATA=/srv/anterior\nexport DGCLAW_WEB_DATA = "/srv/web-ativo"\nLINHA_DA_PESSOA=preservada\n' >>"$ETC/web.env"
printf '%s\n' '{"agentes":{},"chaves":{},"logins":{},"papeis":{},"skills":{},"pendentes":{}}' >"$RAIZ/srv/empresa-web/empresa/catalogo.json"
mkdir -p "$ETC/logins.d"
printf 'apenas no backup\n' >"$ETC/configuracao-arquivada.conf"
printf '{}\n' >"$ETC/logins.d/arquivado.json"
printf 'presente apenas no backup\n' >"$ADMIN/relatorio-do-backup"
mv "$LIB" "$TMP/dados-desmontados"
dgclaw backup --sem-casas >"$TMP/empresa-sem-dados.log" 2>&1
nega "recusa backup com catálogo externo quando a montagem dos agentes sumiu" test "$?" = 0
afirma "explica como recuperar a montagem de dados" grep -q 'confira a montagem' "$TMP/empresa-sem-dados.log"
mv "$TMP/dados-desmontados" "$LIB"
mv "$LIB" "$TMP/montagem-original"
mkdir "$LIB"
printf 'LABEL=dados /var/lib/dgclaw ext4 defaults 0 2\n' >"$RAIZ/etc/fstab"
dgclaw backup --sem-casas >"$TMP/montagem-vazia.log" 2>&1
nega "recusa ponto de montagem existente sem o volume declarado" test "$?" = 0
afirma "distingue o diretório vazio do volume montado" grep -q 'nao esta montado' "$TMP/montagem-vazia.log"
mv "$RAIZ/etc/fstab" "$TMP/fstab-anterior"
rmdir "$LIB"
mv "$TMP/montagem-original" "$LIB"
printf 'LABEL=empresa /srv/empresa-web ext4 noauto 0 2\n' >"$RAIZ/etc/fstab"
dgclaw backup --sem-casas >"$TMP/volume-web.log" 2>&1
nega "recusa volume ausente também na pasta externa do Web" test "$?" = 0
afirma "explica a recusa da montagem externa" grep -q 'conforme o fstab' "$TMP/volume-web.log"
mv "$RAIZ/etc/fstab" "$TMP/fstab-web"
# O serviço pode usar outro diretório por uma variável fora do web.env.
mkdir "$TMP/web-com-outra-pasta"
cat >"$TMP/web-com-outra-pasta/node" <<'STUB_PASTA'
#!/usr/bin/env bash
if [[ "$1" == */empresa-pasta-dados.js && "$2" != "-" ]]; then
    printf '%s' /srv/override-no-servico
else
    exec "$QA_NODE_REAL" "$@"
fi
STUB_PASTA
chmod 700 "$TMP/web-com-outra-pasta/node"
QA_NODE_REAL="$(command -v node)" PATH="$TMP/web-com-outra-pasta:$PATH" dgclaw backup >"$TMP/web-divergente.log" 2>&1
nega "recusa publicar um backup que a configuração arquivada não pode restaurar" test "$?" = 0
afirma "explica onde alinhar a pasta do serviço" grep -q 'web.env arquivado' "$TMP/web-divergente.log"
web_fora="$RAIZ/srv/empresa-web"
mkdir -p "$web_fora/equipe"
printf '{"versao":1,"pessoas":[]}\n' >"$web_fora/equipe/equipe.json"
printf '{"versao":1,"funcoes":[]}\n' >"$web_fora/equipe/funcoes.json"
cp "$web_fora/equipe/equipe.json" "$TMP/equipe-arquivada"
cp "$web_fora/equipe/funcoes.json" "$TMP/funcoes-arquivadas"
dgclaw backup --sem-casas >"$TMP/empresa-backup.txt" 2>&1
igual "guarda o catálogo de fora da pasta padrão" 0 "$?"
mv "$ADMIN/relatorio-do-backup" "$TMP/relatorio-guardado"
ultimo="$(find "$BACKUPS" -maxdepth 1 -type d -name '*manual*' -printf '%T@ %p\n' | sort -nr | sed -n '1s/^[^ ]* //p')"
afirma "o catálogo está no backup" tar -tzf "$ultimo/dados.tar.gz" "srv/empresa-web/empresa/catalogo.json"
afirma "as pessoas da Equipe estão no backup" tar -tzf "$ultimo/dados.tar.gz" "srv/empresa-web/equipe/equipe.json"
afirma "as funções da Equipe estão no backup" tar -tzf "$ultimo/dados.tar.gz" "srv/empresa-web/equipe/funcoes.json"
printf 'equipe posterior\n' >"$web_fora/equipe/equipe.json"
printf 'configuracao da pessoa\n' >"$web_fora/equipe/anotacao-posterior"
cp "$web_fora/equipe/equipe.json" "$TMP/equipe-posterior"
jq '.obsoleto=true | .papeis.equipe={chaves:[],logins:[],skills:[]} | .agentes.prova={instancia:"i:teste",papeis:["equipe"]}' "$RAIZ/srv/empresa-web/empresa/catalogo.json" > "$TMP/catalogo-posterior.json"
cp "$TMP/catalogo-posterior.json" "$RAIZ/srv/empresa-web/empresa/catalogo.json"
printf '%s\n' '{"versao":1,"contas":[]}' >"$RAIZ/srv/empresa-web/donos.json"
printf 'RECURSO_TESTE=\n'  >"$casa/cofre/global.env"
head -c 32 /dev/urandom >"$RAIZ/srv/empresa-web/empresa.chave"
cp "$RAIZ/srv/empresa-web/empresa.chave" "$TMP/chave-anterior"
cp "$RAIZ/srv/empresa-web/donos.json" "$TMP/donos-anteriores"
mv "$ETC/configuracao-arquivada.conf" "$TMP/configuracao-arquivada.conf"
mv "$ETC/logins.d/arquivado.json" "$ETC/logins.d/atual.json"
cp -a "$ultimo" "$TMP/perfil-divergente"
sed -i -E '/  etc\/dgclaw\/logins\.d\/arquivado\.json$/s/^[[:xdigit:]]{64}/0000000000000000000000000000000000000000000000000000000000000000/' "$TMP/perfil-divergente/MANIFESTO.txt"
dgclaw restaurar "$TMP/perfil-divergente" >"$TMP/perfil-hash-invalido.log" 2>&1
nega "recusa hash divergente do perfil antes de ativar o serviço" test "$?" = 0
afirma "a conferência explica a divergência de integridade" grep -q 'arquivos do backup divergem do manifesto' "$TMP/perfil-hash-invalido.log"
afirma "o perfil anterior voltou após divergência de hash" test -e "$ETC/logins.d/atual.json"
nega "o perfil divergente não ficou disponível" test -e "$ETC/logins.d/arquivado.json"
cp -a "$ultimo" "$TMP/manifesto-truncado"
sed -i '/^\[sha256\]$/,$d' "$TMP/manifesto-truncado/MANIFESTO.txt"
dgclaw restaurar "$TMP/manifesto-truncado" >"$TMP/recusa-manifesto.log" 2>&1
nega "recusa manifesto truncado antes dos hashes" test "$?" = 0
afirma "informa que o manifesto não permite validar o estado" grep -q 'arquivos do backup divergem do manifesto' "$TMP/recusa-manifesto.log"
cp -a "$ultimo" "$TMP/sem-hash-do-admin"
sed -i '\|  opt/dgclaw/admin/CLAUDE.md$|d' "$TMP/sem-hash-do-admin/MANIFESTO.txt"
nega "a conferência exige também os hashes do Admin arquivado" python3 -I "$REPO/scripts/empresa-config-backup.py" conferir "$TMP/sem-hash-do-admin"
cp -a "$ultimo" "$TMP/registro-divergente"
sed -i 's/^agentes=.*/agentes=outro/' "$TMP/registro-divergente/MANIFESTO.txt"
nega "a conferência compara a lista de agentes com o registro arquivado" python3 -I "$REPO/scripts/empresa-config-backup.py" conferir "$TMP/registro-divergente"
# Injeta uma única falha depois da extração. A segunda chamada é a recuperação real.
mkdir "$TMP/interromper"
export QA_NODE_REAL
QA_NODE_REAL="$(command -v node)"
cat >"$TMP/interromper/node" <<'STUB'
#!/usr/bin/env bash
if [[ "$1" == */empresa-restaurar.js && ! -f "$STUB_ESTADO/reconstrucao-interrompida" ]]; then
    touch "$STUB_ESTADO/reconstrucao-interrompida"
    exit 1
fi
exec "$QA_NODE_REAL" "$@"
STUB
chmod +x "$TMP/interromper/node"
PATH="$TMP/interromper:$PATH" dgclaw restaurar "$ultimo" >"$TMP/empresa-interrompida.txt" 2>&1
nega "a falha pós-extração é informada" test "$?" = 0
afirma "recuperação devolve o catálogo anterior" grep -q obsoleto "$RAIZ/srv/empresa-web/empresa/catalogo.json"
nega "adição de configuração só da tentativa fica fora da instalação" test -e "$ETC/configuracao-arquivada.conf"
nega "a recuperação empresarial também recolhe adições do Admin" test -e "$ADMIN/relatorio-do-backup"
nega "perfil apenas do backup não sobrevive ao rollback" test -e "$ETC/logins.d/arquivado.json"
afirma "rollback repõe a árvore anterior de perfis" test -f "$ETC/logins.d/atual.json"
afirma "recuperação devolve o cadastro anterior" test -f "$RAIZ/srv/empresa-web/donos.json"
# A recuperação pode falhar ao reler o tar. Ainda assim, devolve os originais guardados.
cat >"$TMP/interromper/tar" <<'STUB'
#!/usr/bin/env bash
if [[ "${1:-}" = -xzf && "${2:-}" == *antes-de-restaurar*/config.tar.gz && -f "$STUB_ESTADO/segunda-falha" ]]; then
    mkdir -p "$DGCLAW_RAIZ/var/lib/dgclaw/agentes/prova/config"
    touch "$DGCLAW_RAIZ/var/lib/dgclaw/agentes/prova/config/youtube-conta-dedicada"
    exit 1
fi
exec /usr/bin/tar "$@"
STUB
chmod +x "$TMP/interromper/tar"
mv "$STUB_ESTADO/reconstrucao-interrompida" "$STUB_ESTADO/segunda-falha"
: >"$STUB_LOG"
mkdir "$TMP/container-substituido"
cat >"$TMP/container-substituido/podman" <<'PODMAN_IDENTIDADE'
#!/usr/bin/env bash
if [[ "$*" == 'container exists dgclaw-prova' ]]; then exit 0; fi
if [[ "$1" == inspect && "${*: -1}" == dgclaw-prova ]]; then
    if [[ "$*" == *'.Mounts'* ]]; then
        jq -n --arg base "$CASA_PROVA" '[{Source:($base+"/home"),Destination:"/home/agente",RW:true},{Source:($base+"/cofre"),Destination:"/run/dgclaw/cofre",RW:false},{Source:($base+"/runner"),Destination:"/etc/dgclaw-runner",RW:false}]'
        exit 0
    elif [[ "$*" == *'.Id'* ]]; then
        printf '%064d\n' "$ID_CONTAINER_PROVA"
        exit 0
    fi
fi
exec "$PODMAN_DA_BANCADA" "$@"
PODMAN_IDENTIDADE
chmod 700 "$TMP/container-substituido/podman"
PODMAN_DA_BANCADA="$(command -v podman)" CASA_PROVA="$casa" ID_CONTAINER_PROVA=1 PATH="$TMP/container-substituido:$TMP/interromper:$PATH" dgclaw restaurar "$ultimo" >"$TMP/empresa-dupla-falha.txt" 2>&1
nega "falha de recuperação retorna erro" test "$?" = 0
afirma "a pessoa encontra o backup e sabe que os serviços estão parados" grep -q 'recuperacao incompleta; servicos permanecem parados' "$TMP/empresa-dupla-falha.txt"
afirma "devolve o catálogo mesmo com tar de recuperação interrompido" grep -q obsoleto "$RAIZ/srv/empresa-web/empresa/catalogo.json"
afirma "devolve os donos mesmo com tar de recuperação interrompido" cmp -s "$TMP/donos-anteriores" "$RAIZ/srv/empresa-web/donos.json"
afirma "devolve a chave anterior por inteiro" cmp -s "$TMP/chave-anterior" "$RAIZ/srv/empresa-web/empresa.chave"
afirma "devolve o catálogo anterior por inteiro" cmp -s "$TMP/catalogo-posterior.json" "$RAIZ/srv/empresa-web/empresa/catalogo.json"
nega "a dupla falha mantém a conta dedicada desligada" test -e "$casa/config/youtube-conta-dedicada"
nega "recuperação incompleta mantém os serviços parados" grep -Eq '^systemctl start dgclaw-web|^podman start dgclaw-' "$STUB_LOG"
antes_dupla=$(sed -n 's/.*o comando de recuperacao e: sudo dgclaw restaurar //p' "$TMP/empresa-dupla-falha.txt" | tail -1)
igual "a dupla falha preserva o diário empresarial" iniciar-empresa "$(python3 -I "$REPO/scripts/restauracao-pendente.py" estado "$RAIZ" "$antes_dupla" "$antes_dupla")"
: >"$STUB_LOG"
PODMAN_DA_BANCADA="$(command -v podman)" CASA_PROVA="$casa" ID_CONTAINER_PROVA=2 PATH="$TMP/container-substituido:$PATH" dgclaw restaurar "$antes_dupla" >"$TMP/retomada-recusada.log" 2>&1
nega "a retomada via CLI recusa substituição do container beneficiário" test "$?" = 0
afirma "a CLI identifica o destino divergente" grep -q 'identidade de uma casa ou container' "$TMP/retomada-recusada.log"
nega "a recusa mantém Web e agentes parados" grep -Eq '^systemctl start dgclaw-web|^podman start dgclaw-' "$STUB_LOG"
printf '{\n' >"$ETC/agentes.json"
PODMAN_DA_BANCADA="$(command -v podman)" CASA_PROVA="$casa" ID_CONTAINER_PROVA=1 PATH="$TMP/container-substituido:$PATH" dgclaw restaurar "$antes_dupla" >"$TMP/retomar-dupla.log" 2>&1
igual "retoma pelo registro empresarial após dupla falha e cadastro incompleto" 0 "$?"
afirma "a retomada recompõe os donos anteriores" cmp -s "$TMP/donos-anteriores" "$RAIZ/srv/empresa-web/donos.json"
afirma "a retomada recompõe a Equipe anterior" cmp -s "$TMP/equipe-posterior" "$web_fora/equipe/equipe.json"
# Como numa VPS nova: as funções não estão no disco.
mv "$web_fora/equipe/funcoes.json" "$TMP/funcoes-retiradas"
afirma "encerra o registro após refazer as projeções" test -f "$antes_dupla/restauracao-concluida.json"

dgclaw restaurar "$ultimo" >"$TMP/empresa-restaurada.txt" 2>&1
rc=$?
igual "reconcilia após restaurar o catálogo externo" 0 "$rc"
afirma "a restauração aceita repõe os perfis arquivados" test -f "$ETC/logins.d/arquivado.json"
nega "a restauração aceita retira perfis posteriores ao backup" test -e "$ETC/logins.d/atual.json"
nega "o cadastro de donos posterior ao backup é retirado" test -e "$RAIZ/srv/empresa-web/donos.json"
afirma "a restauração devolve as pessoas da Equipe" cmp -s "$TMP/equipe-arquivada" "$web_fora/equipe/equipe.json"
afirma "a restauração devolve as funções da Equipe" cmp -s "$TMP/funcoes-arquivadas" "$web_fora/equipe/funcoes.json"
nega "a Equipe é substituída inteira pela do backup" test -e "$web_fora/equipe/anotacao-posterior"
afirma "o que só existia na Equipe atual fica na reserva" grep -rqx 'configuracao da pessoa' "$BACKUPS" "$web_fora"
nega "a versão posterior do catálogo não reaparece" grep -q obsoleto "$RAIZ/srv/empresa-web/empresa/catalogo.json"
nega "o ambiente posterior revogado não volta à casa" test -s "$casa/cofre/global.env"
afirma "mantém a configuração alheia" grep -qx LINHA_DA_PESSOA=preservada "$ETC/web.env"

# Uma reserva nunca pode ser criada dentro de um dos itens que ela mesma vai mover.
mkdir -p "$RAIZ/srv/empresa-web/empresa/subdiretorio/empresa"
cp "$RAIZ/srv/empresa-web/empresa/catalogo.json" "$RAIZ/srv/empresa-web/empresa/subdiretorio/empresa/catalogo.json"
cp "$ETC/web.env" "$TMP/web-antes-do-aninhamento"
printf 'DGCLAW_WEB_DATA=/srv/empresa-web/empresa/subdiretorio\n' >>"$ETC/web.env"
dgclaw backup --sem-casas >"$TMP/backup-aninhado.log" 2>&1
igual "cria o backup com caminho aninhado" 0 "$?"
aninhado="$(find "$BACKUPS" -maxdepth 1 -type d -name '*manual*' -printf '%T@ %p\n' | sort -nr | sed -n '1s/^[^ ]* //p')"
cp "$TMP/web-antes-do-aninhamento" "$ETC/web.env"
dgclaw restaurar "$aninhado" >"$TMP/recusa-aninhado.log" 2>&1
nega "recusa restauração que moveria um ancestral do destino" test "$?" = 0
afirma "informa o conflito antes de tocar no catálogo" grep -q 'pastas de dados do Web se sobrepoem' "$TMP/recusa-aninhado.log"
afirma "mantém a configuração ativa após recusar os caminhos aninhados" cmp -s "$TMP/web-antes-do-aninhamento" "$ETC/web.env"

# Um backup que concedia recursos a uma instância não autoriza a casa nova do mesmo slug.
jq '.agentes.prova={instancia:"i:teste",skills:["roteiro"]}' "$RAIZ/srv/empresa-web/empresa/catalogo.json" > "$TMP/catalogo.json"
cp "$TMP/catalogo.json" "$RAIZ/srv/empresa-web/empresa/catalogo.json"
dgclaw backup --sem-casas >"$TMP/empresa-sem-casa.txt" 2>&1
ultimo="$(find "$BACKUPS" -maxdepth 1 -type d -name '*manual*' -printf '%T@ %p\n' | sort -nr | sed -n '1s/^[^ ]* //p')"
dgclaw backup >"$TMP/empresa-com-casa.txt" 2>&1
com_casas="$(find "$BACKUPS" -maxdepth 1 -type d -name '*manual*' -printf '%T@ %p\n' | sort -nr | sed -n '1s/^[^ ]* //p')"
prova_destino=(python3 -I "$REPO/scripts/empresa-conferir-casas.py")
parametros=("$ultimo" "$LIB/agentes" srv/empresa-web "$TMP/destinos.json")
desviado="$TMP/cofre-de-outra-casa"
mkdir -p "$desviado/etc/dgclaw"
cp "$ultimo/dados.tar.gz" "$desviado/dados.tar.gz"
tar -C "$desviado" -xzf "$ultimo/config.tar.gz"
jq --arg cofre "$LIB/agentes/outra/cofre/cofre.env" '.agentes[0].cofre_arquivo=$cofre' "$desviado/etc/dgclaw/agentes.json" >"$TMP/registro-outro-cofre.json"
cp "$TMP/registro-outro-cofre.json" "$desviado/etc/dgclaw/agentes.json"
tar -C "$desviado" -czf "$desviado/config.tar.gz" etc
nega "a concessão recusa outro cofre mesmo com a casa original" "${prova_destino[@]}" "$desviado" "$ETC" "$LIB/agentes" srv/empresa-web --sem-casas
nega "o diário não aceita assinar a identidade do cofre de outro agente" "${prova_destino[@]}" registrar-destinos "$desviado" "$LIB/agentes" srv/empresa-web "$TMP/diario-recusado"
nega "a reconstrução confere o cofre antes de gravar as projeções" node "$REPO/web/bin/empresa-restaurar.js" "$TMP/registro-outro-cofre.json" "$RAIZ/srv/empresa-web" "$LIB/agentes"
afirma "identidade física da casa fica no diário" "${prova_destino[@]}" registrar-destinos "${parametros[@]}"
mv "$casa/home" "$TMP/home-anterior"
mkdir "$casa/home"
chown --reference="$TMP/home-anterior" "$casa/home"
nega "outra casa do mesmo dono exige reconciliação antes da retomada" "${prova_destino[@]}" conferir-destinos "${parametros[@]}"
rmdir "$casa/home"
mv "$TMP/home-anterior" "$casa/home"
afirma "repor a casa original permite retomar" "${prova_destino[@]}" conferir-destinos "${parametros[@]}"
jq '.agentes[0].instancia="outra"' "$ETC/agentes.json" > "$TMP/prova-nova.json"
cp "$TMP/prova-nova.json" "$ETC/agentes.json"
dgclaw restaurar "$ultimo" >"$TMP/empresa-instancia.txt" 2>&1
nega "recusa restauração sobre outra instância com o mesmo nome" test "$?" = 0
afirma "explica que a casa preservada é diferente" grep -q 'casa diferente' "$TMP/empresa-instancia.txt"
afirma "o registro atual fica intacto" cmp -s "$TMP/prova-nova.json" "$ETC/agentes.json"

dgclaw restaurar "$com_casas" >"$TMP/empresa-instancia-com-casa.txt" 2>&1
nega "o backup completo também recusa outra instância" test "$?" = 0
afirma "a recusa do backup completo preserva o registro" cmp -s "$TMP/prova-nova.json" "$ETC/agentes.json"

# O catálogo não pode conceder a um nome ausente nem a dois registros de mesmo nome.
for caso in ausente duplicado; do
    alterado="$TMP/registro-$caso"
    mkdir -p "$alterado/etc/dgclaw"
    cp "$ultimo/dados.tar.gz" "$alterado/dados.tar.gz"
    if [ "$caso" = ausente ]; then filtro='.agentes=[]'; else filtro='.agentes+=.agentes'; fi
    tar -xOzf "$ultimo/config.tar.gz" etc/dgclaw/agentes.json | jq "$filtro" >"$alterado/etc/dgclaw/agentes.json"
    tar -C "$alterado" -czf "$alterado/config.tar.gz" etc
    nega "concessão recusada com registro $caso" python3 -I "$REPO/scripts/empresa-conferir-casas.py" \
        "$alterado" "$ETC" "$LIB/agentes" srv/empresa-web
done

jq '.skills.roteiro={versoes:[{codigo:"revisao",arquivos:["SKILL.md"]}]}' "$RAIZ/srv/empresa-web/empresa/catalogo.json" > "$TMP/incompleto.json"
cp "$TMP/incompleto.json" "$RAIZ/srv/empresa-web/empresa/catalogo.json"
dgclaw backup >"$TMP/empresa-incompleta.txt" 2>&1
nega "recusa um backup que perdeu o arquivo da versao" test "$?" = 0
afirma "explica a versao de skill incompleta" grep -q 'versao de skill incompleta' "$TMP/empresa-incompleta.txt"

# Uma instalação pode ter os perfis preparados antes de cadastrar recursos no painel.
mv "$RAIZ/srv/empresa-web/empresa" "$TMP/catalogo-fora-da-instalacao"
mv "$ETC/logins.d/arquivado.json" "$TMP/perfil-fora-da-instalacao.json"
dgclaw backup --sem-casas >"$TMP/perfil-sem-catalogo.txt" 2>&1
igual "backup de perfis vazios sem catálogo" 0 "$?"
sem_catalogo="$(find "$BACKUPS" -maxdepth 1 -type d -name '*manual*' -printf '%T@ %p\n' | sort -nr | sed -n '1s/^[^ ]* //p')"
dgclaw restaurar "$sem_catalogo" >"$TMP/restaura-sem-catalogo.txt" 2>&1
igual "restaura com pasta de perfis vazia antes do primeiro catálogo" 0 "$?"


# A Equipe sozinha, em outra pasta, sem cofre, donos adicionais nem perfis de login.
rm -rf "$ETC/logins.d"
so_a="$RAIZ/srv/so-equipe-a"; so_b="$RAIZ/srv/so-equipe-b"
usa_web() { sed -i '/DGCLAW_WEB_DATA/d' "$ETC/web.env"; printf 'DGCLAW_WEB_DATA=%s\n' "${1#"$RAIZ"}" >>"$ETC/web.env"; }
ultimo_manual() { find "$BACKUPS" -maxdepth 1 -type d -name '*manual*' -printf '%T@ %p\n' | sort -nr | sed -n '1s/^[^ ]* //p'; }
copia_das_antes() { find "$BACKUPS" -maxdepth 1 -type d -name '*antes-de-restaurar*' -printf '%T@ %p\n' | sort -nr | sed -n '1s/^[^ ]* //p'; }
mkdir -p "$so_b"
usa_web "$so_b"
sleep 1
dgclaw backup --sem-casas >"$TMP/sem-equipe.log" 2>&1
igual "backup de uma pasta ainda sem Equipe" 0 "$?"
sem_equipe="$(ultimo_manual)"
mkdir "$so_b/equipe"
printf 'equipe do backup\n' >"$so_b/equipe/equipe.json"
sleep 1
dgclaw backup --sem-casas >"$TMP/so-equipe.log" 2>&1
igual "backup só com a Equipe em pasta externa" 0 "$?"
so_equipe="$(ultimo_manual)"
rm -r "$so_b/equipe"
sleep 1
dgclaw restaurar "$so_equipe" >"$TMP/restaura-so-equipe.log" 2>&1
igual "restaura o backup que só tem a Equipe" 0 "$?"
afirma "a Equipe voltou à pasta externa" grep -qx 'equipe do backup' "$so_b/equipe/equipe.json"

# Cadastro da Equipe que não é arquivo comum: a restauração recusa o pacote.
cp "$so_b/equipe/equipe.json" "$TMP/equipe-comum"
ln -sfn /etc/hostname "$so_b/equipe/equipe.json"
sleep 1
dgclaw backup --sem-casas >"$TMP/equipe-link.log" 2>&1
com_link="$(ultimo_manual)"
rm "$so_b/equipe/equipe.json"
cp "$TMP/equipe-comum" "$so_b/equipe/equipe.json"
sleep 1
dgclaw restaurar "$com_link" >"$TMP/restaura-link.log" 2>&1
nega "recusa restaurar a Equipe que é link no pacote" test "$?" = 0
afirma "diz que há um arquivo de controle inválido" grep -q 'arquivo de controle invalido' "$TMP/restaura-link.log"
afirma "a Equipe ativa não mudou" cmp -s "$TMP/equipe-comum" "$so_b/equipe/equipe.json"

# Web em A, backup apontando para B, falha depois da extração: os dois cadastros voltam.
mkdir -p "$so_a/equipe"
printf 'equipe de A\n' >"$so_a/equipe/equipe.json"
printf 'equipe anterior de B\n' >"$so_b/equipe/equipe.json"
usa_web "$so_a"
rm -f "$STUB_ESTADO/reconstrucao-interrompida" "$STUB_ESTADO/segunda-falha"
sleep 1
PATH="$TMP/interromper:$PATH" QA_NODE_REAL="$QA_NODE_REAL" dgclaw restaurar "$so_equipe" >"$TMP/falha-a-b.log" 2>&1
nega "a falha depois da extração é informada com a Equipe" test "$?" = 0
afirma "a falha aconteceu depois da extração" test -f "$STUB_ESTADO/reconstrucao-interrompida"
afirma "a Equipe anterior de B volta" grep -qx 'equipe anterior de B' "$so_b/equipe/equipe.json"
afirma "a Equipe de A volta" grep -qx 'equipe de A' "$so_a/equipe/equipe.json"
nega "a recuperação termina por inteiro" grep -q 'recuperacao incompleta' "$TMP/falha-a-b.log"

# Backup sem equipe/ (anterior à Equipe): a atual sai do lugar, mas fica guardada.
usa_web "$so_b"
sleep 1
dgclaw restaurar "$sem_equipe" >"$TMP/restaura-sem-equipe.log" 2>&1
igual "restaura um backup sem a Equipe" 0 "$?"
nega "a instalação fica como no backup, sem Equipe" test -e "$so_b/equipe"
antes_sem="$(copia_das_antes)"
afirma "a Equipe que estava ativa está no backup antes-de-restaurar" tar -tzf "$antes_sem/dados.tar.gz" srv/so-equipe-b/equipe/equipe.json
afirma "e também na reserva de originais" bash -c "grep -rqx 'equipe anterior de B' '$antes_sem' '$so_b'"
sleep 1
dgclaw restaurar "$antes_sem" >"$TMP/volta-sem-equipe.log" 2>&1
igual "desfaz a restauração do backup sem a Equipe" 0 "$?"
afirma "a Equipe volta ao desfazer" grep -qx 'equipe anterior de B' "$so_b/equipe/equipe.json"

echo "restaurar: a retirada das autorizacoes precisa chegar ao disco"
touch "$STUB_ESTADO/sync-falha-sentinela"
sleep 1
dgclaw restaurar "$B1" --mesmo-assim >"$TMP/o-sync.txt" 2>&1; rc=$?
rm -f "$STUB_ESTADO/sync-falha-sentinela"
nega "sync da pasta mae falhando: a restauracao nao conclui (sai com codigo diferente de 0)" test "$rc" -eq 0
afirma "explica o sync" grep -q 'nao consegui gravar a pasta .*sentinela no disco' "$TMP/o-sync.txt"
afirma "a pendencia da restauracao fica registrada" bash -c "ls '$BACKUPS'/.restauracao-pendente-* >/dev/null 2>&1"

fim

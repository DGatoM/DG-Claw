# Assinatura das versões do DG Claw

O `dgclaw atualizar` baixa código do GitHub e roda o `install.sh` dele como root. Sem conferência, quem
controlasse o repositório (ou o clone) executaria código como root em todos os servidores. Por isso a
atualização só instala uma **versão assinada**: uma tag `vX.Y.Z` com assinatura SSH feita pela chave do
projeto.

## Como a conferência funciona

- A chave pública do projeto viaja em `seguranca/assinatura/allowed_signers`, mas **a chave que vale fica
  fora do clone**, em `/etc/dgclaw/assinatura/allowed_signers` (só o root grava). Ao lado dela ficam dois
  marcadores: `ativada` (a proteção já foi ligada nesta máquina) e `instalado` (o commit oficial que foi instalado
  depois de conferido; com personalizações, a versão que está por baixo delas). O marcador adicional `/etc/dgclaw/assinatura-ativada` preserva a exigência de assinatura se a pasta inteira se perder. Quem altera o clone não altera a chave que vale.
- A versão nova só é aceita se for assinada pela chave que **já estava gravada**. A chave do repositório só
  entra na máquina depois que a versão que a traz foi aceita e o instalador dela terminou com sucesso. Troca
  de chave: a versão que traz a chave nova vem assinada pela chave antiga. Versão que o dono juntou à mão ao
  clone não troca a chave gravada: se ela trouxer chave nova, a versão seguinte é recusada até a chave nova ser
  conferida no site oficial e informada uma vez com `--chave-assinatura`.
- Só vale assinatura **SSH**. Tag assinada em outro formato (OpenPGP, X.509) é recusada, e um arquivo de chaves
  vazio, ilegível ou com linha `cert-authority` também.
- A atualização instala a **tag assinada mais nova** (e não mais a ponta da `main`). Tag sem assinatura, tag
  leve e tag assinada por outra chave são recusadas, com a mensagem dizendo o que fazer. Não existe opção
  para pular a conferência.
- Sem versão assinada mais nova, o que está no clone só é aceito se já tiver sido autenticado: é o commit
  gravado em `instalado`, ou o commit de uma tag assinada válida. Um clone com commit que ninguém assinou é
  recusado.
- Uma vez ativada, a proteção não volta para a adoção: se a chave gravada sumir ou ficar vazia, o comando
  recusa e pede a chave de fora.
- Personalizações (branch `personalizacoes`, veja [PERSONALIZAR.md](PERSONALIZAR.md)): os commits do próprio dono
  ficam por cima da versão oficial. A conferência vale para a versão oficial: a branch precisa conter a versão
  assinada e, acima dela, só commits do dono. Commit oficial que ainda não saiu em versão assinada (por exemplo,
  uma branch refeita por cima da `origin/main`) é recusado.
- O `git` roda neutralizado na conferência (sem configuração global ou de sistema, sem hooks, sem
  `gpg` e com o `ssh-keygen` e o arquivo de chaves fixados na linha de comando). Antes de rodar o instalador, o
  comando confere de novo que a tag não mudou, que o clone está exatamente no commit assinado e que nenhum
  arquivo rastreado difere dele (inclusive os escondidos com `skip-worktree`).
- A volta (`--voltar` e a volta automática) devolve o commit e o estado de assinatura do backup, e por isso
  não repete a conferência da atualização.
- `--sem-baixar` não baixa nem confere nada: roda o instalador com o clone como está. É para quem atualizou o
  clone à mão e sabe o que fez.

### O que esta proteção não cobre

- Quem já escreve como root na máquina (o clone fica na pasta do root) pode trocar a chave gravada ou usar
  `--sem-baixar`. A defesa é contra o repositório e o GitHub, não contra o root.
- O `install.sh` roda a partir do próprio clone (ele registra onde o DG Claw está instalado), e não de uma
  extração separada. A conferência de que o clone está exatamente no commit assinado cobre a troca de arquivo,
  mas arquivo novo não rastreado dentro do clone não é examinado.

## Primeira adoção (quem ainda não tem a chave)

### Onde conferir a chave

A fonte oficial da chave pública fora do GitHub é https://cpdf.ai/dgclaw/allowed_signers. A impressão digital esperada é
`SHA256:P/OPSGe6eR7cbh6tn5BGzP6hyGcUGErdh4wuPKxhaTw`. Para baixar o arquivo e conferir, rode:

```bash
SIGNATARIOS="$HOME/dgclaw-allowed_signers"; rm -f "$SIGNATARIOS"
( set -o pipefail; d=$(mktemp -d) && trap 'rm -rf "$d"' EXIT &&
  curl -q -fsS --proto '=https' --max-time 30 https://cpdf.ai/dgclaw/allowed_signers | head -c 4097 > "$d/site" &&
  curl -q -fsS --proto '=https' --max-time 30 https://raw.githubusercontent.com/DGatoM/DG-Claw/main/seguranca/assinatura/allowed_signers | head -c 4097 > "$d/github" &&
  cmp -s "$d/site" "$d/github" &&
  echo "ba64b9054aa746f9213a5f750f8841a2226cc75713315adfb009c916d6890e18  $d/site" | sha256sum -c --quiet &&
  awk '{print $3" "$4}' "$d/site" | ssh-keygen -lf - &&
  install -m 600 -T "$d/site" "$SIGNATARIOS.novo" && mv -fT "$SIGNATARIOS.novo" "$SIGNATARIOS"
) 2>/dev/null && echo "OK: chave conferida no cpdf.ai e no GitHub" || { rm -f "$SIGNATARIOS"; unset SIGNATARIOS; echo "PARE: a chave não confere, não instale"; false; }
```

Só aparece "OK" se os dois downloads funcionarem, os arquivos forem iguais, o arquivo for idêntico ao oficial (hash SHA-256 `ba64b905...`) e a impressão digital for a oficial. O bloco confere o arquivo inteiro pelo hash e mostra a impressão digital. Com "PARE" ele termina com código de saída diferente de zero e não deixa o arquivo gravado.
Com "PARE", não siga: procure o suporte do DG Claw. A segunda fonte existe porque o
cpdf.ai fica em outra infraestrutura: quem trocasse só o arquivo da chave no GitHub precisaria trocar também o
site para enganar a conferência. Quem trocasse o bloco inteiro mudaria o endereço ou o hash, por isso confira o
endereço e a impressão digital com os que a aula mostra. Os blocos abaixo usam o `$SIGNATARIOS` definido aqui.

A v1.2.0 é a primeira versão assinada com a chave SSH Ed25519 oficial do DG Claw.
A impressão digital dessa chave é `SHA256:P/OPSGe6eR7cbh6tn5BGzP6hyGcUGErdh4wuPKxhaTw`.

O instalador da v1.2.0 guarda a chave da distribuição em `/etc/dgclaw/assinatura/allowed_signers` antes de ativar os serviços. A primeira atualização já confere as tags com essa chave. Reinstalações preservam a chave estabelecida. O instalador mostra a impressão digital na primeira gravação.

Para uma instalação anterior sem chave gravada, a primeira atualização deve autenticar a versão com a
chave oficial de https://cpdf.ai/dgclaw/allowed_signers antes de executar o novo instalador. A impressão digital mostrada pelo instalador
serve para conferir qual chave ficou gravada. Use o procedimento da v1.1.0 abaixo ou, nos CLIs que
já oferecem a opção, entregue o arquivo público ao comando de atualização.

Quem já tem um CLI com suporte à conferência de assinatura e quer evitar esse momento baixa o arquivo `allowed_signers` de https://cpdf.ai/dgclaw/allowed_signers com o bloco de conferência acima, rodado como root (`sudo -i`), para o arquivo ficar em `/root/dgclaw-allowed_signers`, fora do alcance de outra conta, e roda no mesmo terminal as três chamadas, sempre com as duas opções (sem elas o comando volta ao modo sem conferência):

```bash
sudo dgclaw atualizar --exigir-assinatura --chave-assinatura "$SIGNATARIOS" --simular
```

Leia o relatório. Se ele for seguro, copie o commit da linha `DESTINO=` para a variável `destino` e só então rode
o bloco abaixo, que só aplica se o parecer novo for gravado:

```bash
destino=COLE_AQUI_O_COMMIT_DA_LINHA_DESTINO
[[ "$destino" =~ ^[0-9a-f]{40}$ ]] &&
sudo dgclaw atualizar --exigir-assinatura --chave-assinatura "$SIGNATARIOS" --parecer segura --commit "$destino" --motivo "Tag SSH e relatório conferidos" &&
sudo dgclaw atualizar --exigir-assinatura --chave-assinatura "$SIGNATARIOS" --ok-do-dono
```

Se alguma chamada falhar, não rode outra chamada sugerida pela mensagem (e nunca `--sem-baixar` neste procedimento): corrija a causa e recomece pela simulação, ou procure o suporte.

Com `--exigir-assinatura` e sem chave, o comando recusa e não baixa nada.

### Primeira atualização a partir da v1.1.0 publicada

O CLI da v1.1.0 ainda não reconhece `--exigir-assinatura`. Quem está nessa versão faz a migração uma vez, no terminal do servidor como root, com a aula ou o
suporte, conferindo a tag **antes de executar qualquer arquivo novo**. O Admin não faz essa migração pelo chat. Ela precisa do arquivo público oficial `allowed_signers`, baixado de https://cpdf.ai/dgclaw/allowed_signers e conferido com o bloco da seção “Onde conferir a chave”, fora do clone que vai atualizar. Confira a impressão digital `SHA256:P/OPSGe6eR7cbh6tn5BGzP6hyGcUGErdh4wuPKxhaTw`. Se o clone pertence à pessoa que usou `sudo` para instalar, veja também a subseção “Clone pertencente ao usuário de sudo”. O procedimento abaixo se aplica a uma instalação sem mudanças
locais no código. Se o clone instalado tiver personalizações, identifique-as no backup
e combine a preservação delas com o suporte antes de avançar.

No terminal administrativo do servidor, use o `SIGNATARIOS` do bloco de conferência (caminho absoluto desse arquivo
de confiança). Use o arquivo de confiança em uma pasta privada de root e o clone já registrado na instalação, que deve estar sob controle exclusivo do administrador. O CLI da v1.1.0 confere esse caminho na restauração e na atualização.

```bash
set -euo pipefail
: "${SIGNATARIOS:?informe o arquivo oficial de confiança}"
[[ "$SIGNATARIOS" = /* && -s "$SIGNATARIOS" ]]
oficial=https://github.com/DGatoM/DG-Claw.git
dgclaw backup
clone=$(sed -n 's/^DGCLAW_REPO=//p' /etc/dgclaw/dgclaw.env)
[[ "$clone" = /* && -d "$clone/.git" ]]
# O caminho registrado precisa ser canônico e o administrador deve controlar os diretórios.
python3 - "$clone" <<'PYTHON'
import os, stat, sys
from pathlib import Path
p = Path(sys.argv[1])
if os.geteuid() != 0 or p != p.resolve(strict=True):
    sys.exit("Use o terminal de root e confira o caminho do clone.")
for diretorio in (p, *p.parents):
    st = diretorio.stat()
    if st.st_uid != 0 or st.st_mode & 0o022:
        sys.exit("Confira o dono e a permissão dos diretórios antes de continuar.")
# O Git antigo só é consultado depois de conferir os metadados que ele pode carregar.
def falha_leitura(erro):
    raise erro
for pasta, dirs, arquivos in os.walk(p / ".git", onerror=falha_leitura):
    for item in [Path(pasta), *(Path(pasta) / n for n in dirs + arquivos)]:
        st = item.lstat()
        if st.st_uid != 0 or st.st_mode & 0o022 or not (stat.S_ISDIR(st.st_mode) or stat.S_ISREG(st.st_mode)):
            sys.exit("O repositório contém metadados fora do controle de root. Conserve o clone e examine-o antes da migração.")
PYTHON
origem=$(git -C "$clone" remote get-url origin)
origem=${origem%/}
test "${origem%.git}" = "${oficial%.git}"
test "$(git -C "$clone" symbolic-ref --short HEAD)" = main
estado=$(git -C "$clone" -c core.hooksPath=/dev/null -c core.fsmonitor=false status --porcelain --untracked-files=all --ignored)
test -z "$estado"
ocultos=$(git -C "$clone" ls-files -v | sed -n '/^[a-zS] /p')
test -z "$ocultos"
anterior=$(git -C "$clone" rev-parse HEAD)
reserva=$(mktemp -d -- "$(dirname "$clone")/.dgclaw-migracao.XXXXXXXX")
git -c core.hooksPath=/dev/null clone --no-checkout "$oficial" "$reserva/clone"
cd "$reserva/clone"
git -c core.hooksPath=/dev/null fetch --no-tags "$oficial" refs/tags/v1.2.0
obj=$(git rev-parse --verify FETCH_HEAD)
test "$(git cat-file -t "$obj")" = tag
test "$(git cat-file tag "$obj" | sed -n '1,/^$/{s/^tag //p;}')" = v1.2.0
git -c gpg.format=ssh -c gpg.ssh.program=/usr/bin/ssh-keygen -c gpg.program=/bin/false -c gpg.x509.program=/bin/false -c gpg.ssh.allowedSignersFile="$SIGNATARIOS" verify-tag "$obj"
destino=$(git rev-parse "$obj^{commit}")
test "$(git show "$destino:VERSION")" = 1.2.0
git show "$destino:seguranca/assinatura/allowed_signers" | cmp - "$SIGNATARIOS"
git merge-base --is-ancestor "$anterior" "$destino"
git -c core.hooksPath=/dev/null checkout -B main "$destino"
git branch --set-upstream-to=origin/main main
chmod 700 "$reserva/clone"
cd /
# Troca atômica no Linux: a árvore conferida passa ao caminho registrado e a antiga fica na reserva.
python3 - "$clone" "$reserva/clone" <<'PYTHON'
import ctypes, os, sys
libc = ctypes.CDLL(None, use_errno=True)
if libc.renameat2(-100, os.fsencode(sys.argv[1]), -100, os.fsencode(sys.argv[2]), 2):
    erro = ctypes.get_errno()
    raise OSError(erro, os.strerror(erro))
PYTHON
printf 'Clone anterior preservado em %s\n' "$reserva/clone"
cd "$clone"
test "$(git rev-parse HEAD)" = "$destino"
dgclaw atualizar --repo "$clone" --sem-baixar --simular
```

Confira se a linha `DESTINO=` da simulação coincide com `$destino` e leia o relatório. Só siga se ele
for seguro. No mesmo terminal:

```bash
test "$(git rev-parse HEAD)" = "$destino"
estado=$(git status --porcelain --untracked-files=all --ignored)
test -z "$estado"
dgclaw atualizar --repo "$clone" --sem-baixar --parecer segura --commit "$destino" --motivo "Tag SSH e relatório conferidos"
# No terminal administrativo, aguarde o comando terminar.
dgclaw atualizar --repo "$clone" --sem-baixar --ok-do-dono
```

Aqui a opção `--sem-baixar` mantém o commit que acabou de ser autenticado. O novo instalador grava a chave
na área protegida. As próximas atualizações usam o fluxo normal pelo Admin.

#### Clone pertencente ao usuário de sudo

A v1.1.0 permitia clonar como usuário comum e executar o instalador com `sudo`. Nesse caso, conserve
o clone original no lugar. Peça à pessoa que confira, **na conta dela**, a branch, o status e possíveis
personalizações. Se houver trabalho local a incorporar, resolva a migração dessas mudanças antes de prosseguir.

No terminal de root, faça o backup nativo e guarde o caminho do clone original junto com o recibo.
Baixe a chave de https://cpdf.ai/dgclaw/allowed_signers e confira-a com o bloco da seção “Onde conferir a chave”, que define `$SIGNATARIOS`. Os comandos abaixo preparam um clone privado
em uma pasta nova. A conferência usa apenas o Git do sistema e os dados gravados pelo DG Claw.

```bash
set -euo pipefail
: "${SIGNATARIOS:?informe o arquivo oficial de confiança}"
[[ "$SIGNATARIOS" = /* && -s "$SIGNATARIOS" ]]
dgclaw backup
instalado=$(sed -n 's/^DGCLAW_COMMIT=//p' /etc/dgclaw/dgclaw.env)
[[ "$instalado" =~ ^[0-9a-f]{40}$ ]]
clone=$(mktemp -d /root/dgclaw-release.XXXXXXXX)
git -c core.hooksPath=/dev/null clone --no-checkout https://github.com/DGatoM/DG-Claw.git "$clone"
cd "$clone"
obj=$(git rev-parse --verify refs/tags/v1.2.0)
test "$(git cat-file -t "$obj")" = tag
test "$(git cat-file tag "$obj" | sed -n '1,/^$/{s/^tag //p;}')" = v1.2.0
git -c gpg.format=ssh -c gpg.ssh.program=/usr/bin/ssh-keygen -c gpg.program=/bin/false -c gpg.x509.program=/bin/false -c gpg.ssh.allowedSignersFile="$SIGNATARIOS" verify-tag "$obj"
destino=$(git rev-parse "$obj^{commit}")
test "$(git show "$destino:VERSION")" = 1.2.0
git show "$destino:seguranca/assinatura/allowed_signers" | cmp - "$SIGNATARIOS"
git merge-base --is-ancestor "$instalado" "$destino"
git -c core.hooksPath=/dev/null checkout -B main "$destino"
git branch --set-upstream-to=origin/main main
printf 'Nova linha de configuração: DGCLAW_REPO=%s\n' "$clone"
```

Em `sudoedit /etc/dgclaw/dgclaw.env`, substitua **somente** a linha `DGCLAW_REPO=` pela linha exibida.
A conferência final da v1.1.0 exige que esse caminho já esteja registrado quando a atualização começar.
Use `grep -Fx -- "DGCLAW_REPO=$clone" /etc/dgclaw/dgclaw.env` para conferir, execute
`dgclaw atualizar --repo "$clone" --sem-baixar --simular` e siga os passos de parecer, aplicação e
conferência acima. O DG Claw passa a usar o clone protegido para as próximas atualizações e para voltar
aos commits do histórico. O backup inicial conserva a configuração anterior.

## Passo a passo de quem mantém o projeto (uma vez)

Os comandos rodam no computador de quem assina; a chave **privada** nunca sai de lá e nunca vai para o repositório.

1. Gerar a chave de assinatura (use uma senha forte):
   `ssh-keygen -t ed25519 -C "DG Claw releases" -f ~/.ssh/dgclaw_assinatura`
2. Criar o arquivo de chaves do repositório, com a parte pública:
   `mkdir -p seguranca/assinatura && printf 'releases namespaces="git" %s\n' "$(cut -d' ' -f1,2 ~/.ssh/dgclaw_assinatura.pub)" > seguranca/assinatura/allowed_signers`
   e subir por PR como qualquer mudança.
3. Guardar a impressão digital (`ssh-keygen -lf ~/.ssh/dgclaw_assinatura.pub`) e publicá-la **fora do repositório**,
   junto com o arquivo `allowed_signers`, em https://cpdf.ai/dgclaw/allowed_signers (repositório cpdf-platform, arquivo
   `apps/web/public/dgclaw/allowed_signers`), para a primeira adoção poder ser conferida. A troca de chave também atualiza, nos blocos de conferência (README.md, INSTALL.md e este documento) e na mensagem de primeira adoção do `lib/assinatura.sh`, o hash SHA-256 do arquivo e a impressão digital escritos neles.
4. Para cada versão, use o [roteiro de release](RELEASE.md). Ele assina a tag no commit de merge aprovado, confere a assinatura com o arquivo público de confiança e publica a versão. A configuração de assinatura vale apenas para o comando.
5. Opcional: adicionar a chave pública em *Settings > SSH and GPG keys > New SSH key > Signing Key* no GitHub, para
   a tag aparecer como "Verified" na página de releases.

A primeira versão com a chave (e o código que confere) deve ser a versão que o arquivo `allowed_signers` acompanha:
quem atualiza para ela cai na primeira adoção acima; as seguintes já são conferidas.

## Perda ou vazamento da chave privada

Gere uma chave nova, publique-a também em https://cpdf.ai/dgclaw/allowed_signers (repositório cpdf-platform, arquivo `apps/web/public/dgclaw/allowed_signers`) no mesmo dia da versão, e publique uma versão que a acrescente ao `allowed_signers`, **assinada pela chave antiga**
(se ela ainda for confiável). Se a chave antiga vazou, as instalações precisam receber o arquivo novo por fora do GitHub
(`--chave-assinatura`), porque ninguém consegue distinguir a assinatura de quem a roubou.

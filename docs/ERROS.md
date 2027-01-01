# Erros conhecidos do DG Claw

Registro curto dos erros que já foram resolvidos, para não serem investigados de novo.
Antes de corrigir um erro, procure o sintoma aqui (`grep -i "<trecho da mensagem>" docs/ERROS.md`).
Depois de resolver, acrescente uma entrada no topo.

Formato: `### AAAA-MM-DD - <sintoma curto>` + Sintoma / Causa / Correção / Regra.

---

### 2027-01-01 - Filtro que esconde a linha da senha deixava o valor sair em outro formato
- **Sintoma:** cinco rodadas de revisão seguidas acharam a mesma falha, cada vez num formato: bloco YAML, linha de baixo, tabela, lista e
  bloco de código.
- **Causa confirmada:** o filtro reconhece o rótulo ("senha"), e o valor pode estar em qualquer lugar perto dele. Não há regra de
  formato que cubra todos os casos.
- **Correção:** `revisar_aprendizado.py` deixou de esconder linhas. Se a skill ou a lista de regras fala de dado de acesso, nada dela sai.
- **Regra:** quando o filtro só enxerga o rótulo, recusar o conteúdo inteiro em vez de tentar recortar o valor.

### 2027-01-01 - Mensagem que travou o agente passava por segura quando caía no mesmo segundo do corte
- **Sintoma:** depois do modo seguro, a mensagem bloqueada podia ficar no fio "seguro" e fora da lista guardada na quarentena.
- **Causa confirmada:** `thread_log.py` corta o horário no segundo, e `reinicio.separar_fio` comparava esse horário com um corte em
  milissegundos. 12:00:00.700 virava 12:00:00, antes do corte das 12:00:00.200.
- **Correção:** cada evento leva também `hora`, o horário inteiro do registro, e quem compara com o corte usa esse campo. Testes nos
  dois motores em `test_revisar_aprendizado.py`.
- **Regra:** horário arredondado serve para mostrar. Para comparar com um limite, usar o horário inteiro do registro.

### 2027-01-01 - Rotina automática mandava conversa a um modelo e as revisões de segurança não fechavam
- **Sintoma:** três rodadas de revisão com achados da mesma família: provedor ou conta errada, quarentena que não alcança a paráfrase do
  achado, credencial que passa no filtro e gravação do achado.
- **Causa confirmada:** a rotina enviava trechos de conversa a um modelo sem o dono presente. Isso cria um destino para decidir, um
  texto novo para pôr em quarentena e um segredo para filtrar antes de sair.
- **Correção:** a rotina de domingo só conta por código e guarda números. A análise acontece quando o dono pede, na sessão do agente.
- **Regra:** antes de automatizar uma chamada de modelo sobre conversa, tentar contar por código e analisar só a pedido. Quando três
  rodadas de revisão acham a mesma classe de problema, tirar a peça em vez de remendar.

### 2027-01-01 - Resumo da conversa ou grupo do Telegram passava por fala do dono no painel
- **Sintoma:** um `<dgchat ...>` citado no resumo da compactação, ou digitado dentro de um grupo do Telegram, era lido como mensagem
  do painel.
- **Causa confirmada:** `thread_log.py` procurava a etiqueta `<dgchat>` em qualquer ponto de qualquer turno `user`.
- **Correção:** `thread_log.fala_do_painel`: só turno que começa com o envelope, e nunca resumo, linha meta, subagente ou saída de
  ferramenta. Testes em `test_revisar_aprendizado.py`.
- **Regra:** turno `user` não quer dizer que uma pessoa digitou. Quem decide algo pela autoria confere a marca do registro e onde o
  envelope está.

### 2026-12-31 - CodeQL reprova um teste com "Inefficient regular expression" (`js/redos`)
- **Sintoma:** a checagem CodeQL fica vermelha com 1 alerta alto em `web/test/pasta-temporaria.test.js`, e o resto da CI passa.
- **Causa confirmada:** a expressão que pulava espaços e comentários no começo do arquivo tinha repetição dentro de repetição
  (`(?:\s|...|\/\*[\s\S]*?\*\/)*`). Um texto com muitos `*//*` seguidos faz o tempo crescer de forma exponencial.
- **Correção:** o cabeçalho é retirado num laço, um trecho por vez, e a expressão que sobra não tem repetição.
- **Regra:** o CodeQL vale também para os testes. Para pular uma sequência de trechos diferentes, use um laço com `startsWith` e `indexOf`.

### 2026-12-29 - A suíte do Web enchia o `/tmp` de pastas `dgclaw-web-*`
- **Sintoma:** mais de cem mil pastas `dgclaw-web-*` em `/tmp` numa máquina de desenvolvimento, com o disco cheio.
- **Causa confirmada:** os testes criavam pastas com `mkdtempSync(os.tmpdir())` e muitas não eram apagadas.
- **Correção:** `web/test/pasta-temporaria.js` dá a cada processo uma pasta só dele, aponta o `TMPDIR` para ela e a apaga na
  saída. A CI roda a suíte com um `TMPDIR` próprio e reprova se sobrar qualquer coisa.
- **Regra:** todo teste do Web carrega `./pasta-temporaria` na primeira linha de código. Um processo morto com `SIGKILL` ainda
  deixa a pasta dele. O mesmo módulo recusa rodar como root, menos num container sem o DG Claw, para um teste nunca escrever em `/etc` nem na instalação.

### 2026-12-29 - Teste "rascunho na caixa depois de alguém escrever no terminal" falha às vezes na CI
- **Sintoma:** o job `runner` cai em `fila-travada.test.ts` com `'sem-caixa'` no lugar de `'caixa-com-texto'`. Caiu no #205 e no #249.
- **Causa confirmada** (medida em seis execuções): ao publicar a trava, o runner estreita o terminal em uma coluna por 200 ms e volta,
  para o CLI redesenhar. O CLI falso do teste não redesenha, e a caixa se desfaz de vez. O teste conferia o motivo 200 ms depois da
  trava, bem no instante da troca.
- **Correção:** o teste espera o terminal voltar à largura, devolve a tela, como o CLI de verdade faz, e só então confere. Duas
  conferências mudam só a hora da escrita: antes de o terminal subir, o reinício é liberado; depois, não é.
- **O que não funcionou:** a primeira versão usava o modo forçado para isolar a causa, mas ele pula a própria proteção do rascunho, e o
  teste passaria sem ela. Prova de teste de proteção: tirar a proteção e ver o teste falhar.
- **Regra:** a mesma do teste do recibo atrasado: conferir depois de um estado observado, e não de um tempo fixo.

### 2026-12-29 - Teste do Web grava no `/etc/dgclaw/web.env` da máquina
- **Sintoma:** na CI, o teste de troca de senha responde 409 (`/etc/dgclaw/web.env não existe`). Numa VPS instalada, rodando
  como root, ele passa e troca o hash da senha do painel pelo da senha do teste. O painel só percebe ao reiniciar.
- **Causa confirmada:** o teste não definia `DGCLAW_WEB_ENV`, e a rota usa o caminho de produção quando a variável falta.
- **Correção:** `web/test/ajuda.js` cria um `web.env` na pasta do teste e aponta a variável para ele em todo servidor de teste.
- **Regra:** a ajuda dos testes isola todo caminho de produção por padrão, sem depender de cada teste lembrar. Suíte de testes
  não roda como root numa máquina com o DG Claw instalado. Teste que passa aqui e falha na CI pode estar usando o arquivo real.

### 2026-12-28 - Muitos IPs chutando a senha da mesma conta sem nunca serem barrados
- **Sintoma:** muitos `Login recusado` no log, cada um de um IP, sem `Login bloqueado por excesso de tentativas`. É o que
  acontece em qualquer login que só limita por IP, porque quem ataca troca de IP a cada poucas tentativas.
- **Como funciona:** o login principal (`web/lib/auth.js`) recebe usuário e senha, descobre a identidade (`dono`, `dono:<id>` ou
  `colaborador:<email>`), confere os limites, roda o scrypt (no máximo 2 ao mesmo tempo) e cria a sessão. O IP vem do último
  valor do `X-Forwarded-For`, só quando o pedido chega de proxy confiável. O painel de cada agente (`panel/lib/auth.js`) tem uma
  conta só, usa `trust proxy loopback` e, no DG Claw, costuma ser acessado pelo Web, sem senha própria.
- **Causa:** os contadores eram (conta, IP) e IP. Nada somava os erros de uma conta vindos de IPs diferentes. A
  falha também só era registrada depois do `await` do scrypt: com 2 scrypts simultâneos, um pedido passava além do teto.
- **Correção:** teto por conta no Web (10 em 15 min), com exceção para o IP de onde a conta já entrou com a senha
  certa, para ninguém trancar o dono de fora. A tentativa é reservada antes do `await` e devolvida no acerto ou em erro interno.
  O log ganha `[seguranca] login-bloqueado-por-conta`.
- **Regra:** limite de login conta por IP e também por conta. Contador se grava antes do primeiro `await` que vem depois da
  checagem. Todo teto que gente de fora consegue encher precisa de um caminho para o dono.

### 2026-12-29 - Card no Codex conversa, mas todo comando falha com `bwrap: Failed to make / slave: Permission denied`
- **Sintoma:** o card aberto no Codex responde texto, e qualquer comando de terminal dele falha. A conversa principal funciona.
- **Como funciona:** toda sessão paralela sobe em `auto`. No Codex isso virava, também no card, `--ask-for-approval on-request`, que
  só trata dos pedidos de aprovação; o sandbox ficava como o Codex o tem, ligado por padrão. A principal sobe, na instalação
  padrão, em `bypassPermissions`, que dispensa os dois. Em `auto`, com o sandbox do Codex ativo, ela tem o mesmo erro.
- **Causa confirmada:** o sandbox do Codex usa o `bwrap`, e o perfil do AppArmor do Podman (`containers-default`) proíbe a mudança de
  propagação de montagem. `unshare` falha igual no mesmo container. Sem o perfil, o bloqueio seguinte é `RTM_NEWADDR`.
- **Correção:** uma opção por agente, desligada por padrão: `sudo dgclaw agente cards-codex <nome> --liberar sim` e depois
  `sudo dgclaw agente reiniciar <nome>`. Ligada, o card no Codex dispensa o sandbox interno dentro do container
  (`cardDispensaSandbox`). Desligada, o erro continua. No Admin e nos bastidores nada muda: bastidores no Codex, com o
  sandbox no padrão, continua com o mesmo erro. O que se perde ao ligar está em `docs/SEGURANCA.md`.
- **Armadilha ao desligar:** o `codex resume` volta com o acesso salvo na conversa quando a linha de comando não traz opção de
  sandbox, então um card aberto com a opção ligada seguia com acesso total depois de desligada. No agente em
  que a opção já foi gravada, o runner retoma o card com `--sandbox read-only`, que vence o acesso salvo e o `config.toml`. Onde
  ela nunca foi gravada, nada muda: aplicar a todos tirava os comandos de quem já usava acesso total pelo `config.toml`, até no
  despertar de uma pausa. Tentados e descartados: marca por conversa, ler o acesso no rollout, a tabela vazia
  `-c sandbox_workspace_write={}` (numa pasta confiável o padrão do Codex é escrita) e ler o `config.toml` para saber o que o dono
  escreveu. Uma prova feita em `/tmp` enganou, porque ali a retomada fica em leitura: use `/home/agente`.
  Ao trocar a versão do Codex, repetir a prova: abrir um
  card liberado, desligar, reiniciar, retomar o mesmo card e pedir um comando.
- **Regra:** opção que libera acesso se testa também ao desligar, na mesma conversa e com o Codex real, lendo o `sandbox_policy` do
  último `turn_context`. E não afrouxar o container (AppArmor, `--privileged`) para fazer o sandbox de dentro funcionar. E toda mudança de permissão
  no runner separa o agente (container) do Admin (root no servidor).

### 2026-12-22 - Agente manda abrir a Tela para quem não tem acesso a ela
- **Sintoma:** um site pede login e o agente responde a um colaborador para abrir a Tela. O item não aparece para ele, e o
  acesso direto responde 403.
- **Causa confirmada:** as instruções diziam para mandar `{{DONO}}` abrir a Tela. `{{DONO}}` é só o nome da pessoa responsável,
  dado na criação do agente, e essa pessoa pode entrar no painel como colaboradora, que o `web/lib/escopo.js` barra na Tela.
- **Correção:** as instruções, a skill `tela` e a referência ganharam a exceção do `<dgchat>` com `colaborador_id`: o agente
  não pede que a pessoa abra a Tela; diz para o dono do painel falar com ele, e explica ao dono o que falta. O dono entra
  pelo endereço que já conhece, porque o link do pedido pode ser de uma página falsa. Os demais casos seguem como antes.
- **Regra:** o papel vem do envelope, nunca do nome `{{DONO}}`. Regra que precisa alcançar agente existente vai em
  `templates/ambiente/agente.md`, porque o `CLAUDE.md` e o `AGENTS.md` dele não são reescritos na atualização.

### 2026-12-29 - Card parado em permissão, e o colaborador não consegue aprovar
- **Sintoma:** o colaborador diz que uma sessão parou e que não há opção de aprovar. A conversa principal responde normalmente.
- **Causa confirmada** (num agente na 1.2.5): um card esperava permissão havia horas (`waiting_input`, `motivo: permissao`). Em
  `panel/lib/sessoes-local.js`, `itens()` não entrega o comando ao colaborador, e o botão fica desabilitado: a decisão é do dono. A regra é
  intencional, mas a tela não diz de quem é a vez. No cartão do dono, um pedido de leitura aparece com o caminho escondido
  (`file_path: (valor não mostrado)`), e ele decide sem saber qual é o arquivo.
- **Como resolver:** o dono abre Sessões, escolhe o card e confere o pedido. Só aprove uma leitura quando o caminho exato do arquivo
  estiver visível. Se ele continuar escondido, negue: pode ser um arquivo com senhas ou chaves.
- **A avaliar:** dizer ao colaborador que o pedido espera o dono, avisar o dono quando um card fica parado em permissão e mostrar o
  caminho do arquivo no pedido de leitura.
- **Regra:** diante de "sessão parada sem botão", veja primeiro o estado de todas as sessões (`/api/agents?todas=1`) e o papel de
  quem está olhando.

### 2026-12-29 - Teste "recibo atrasado: o recibo chega sozinho" falha às vezes na CI
- **Sintoma:** o job `runner` cai em "o log do turno atrasado" e passa ao rodar de novo, sem mudança no código.
- **Causa:** o teste mandava o recibo 80 ms depois da janela do terceiro Enter, por temporizador. Em máquina lenta, ele chegava ainda
  dentro da janela, era um recibo normal, e o log de atraso não saía.
- **Correção:** o recibo vai depois que o envio volta, com a vigia já armada.
- **Regra:** num teste, o evento é disparado por um estado observado, e não por um tempo que supõe a velocidade da máquina.

### 2026-12-29 - Agente Codex não conhece as skills de fábrica, mesmo com os links no lugar
- **Sintoma:** os 15 links existem em `~/.claude/skills`, e o catálogo de skills da sessão Codex vem sem nenhum deles.
- **Causa confirmada:** o Codex lê `~/.agents/skills` e ignora `~/.claude/skills`. Medido no pedido que o Codex 0.167.1 manda ao modelo:
  0 skills antes, 15 com os links em `.agents/skills`. Além disso, o `AGENTS.md` apontava para `.dgclaw/plugin/skills`, que não existe na v1.
- **Correção:** o `scripts/biblioteca-links.py` cria os links em `~/.claude/skills` e faz de `~/.agents/skills` um atalho para ela, em todo
  agente, porque o motor pode ser trocado depois. Roda no `dgclaw-runner.service`, antes de a sessão abrir, e no reparo. Uma pasta
  separada que já existe fica como está e recebe os links de fábrica nos nomes livres.
- **Tentativa descartada:** um link por skill no Codex, apontando para a entrada do Claude. Atalhos da pessoa entre as duas pastas
  fechavam ciclos, e cada correção deixava outro caso.
  O roteiro de `agenda` usava `CLAUDE_PLUGIN_ROOT`, vazio no container; agora tem `/opt/dgclaw/app` como padrão.
- **Em aberto, nos dois motores:** `memory` e `report` ainda procuram os programas e a configuração nos lugares da versão antiga.
- **Regra:** recurso novo do agente se confere no que o motor recebe, e não só pela existência do arquivo.

### 2026-12-29 - `bwrap: Failed to make / slave: Permission denied` no container de um agente Codex
- **Sintoma:** `codex sandbox -- /bin/true` sai com código 1.
- **Causa confirmada:** o sandbox do Codex usa o bubblewrap, que precisa mudar a propagação de montagens. O perfil AppArmor padrão do
  Podman (`containers-default`) proíbe isso dentro do container. Sem esse perfil o bloqueio seguinte aparece (`RTM_NEWADDR: Operation
  not permitted`), então soltar uma opção não resolve. O `use_legacy_landlock` do 0.167.1 também recusa esse caso.
- **Efeito:** nenhum no agente principal, que roda sem o sandbox do Codex (`bypassPermissions`): o isolamento dele é o container. O
  **card** Codex roda em modo `auto`, com o sandbox ligado, e nele todo comando falha com essa mensagem.
- **Situação:** resolvido no card por uma opção do dono, desligada por padrão (`dgclaw agente cards-codex`). Ver a entrada "Card no
  Codex conversa, mas todo comando falha", desta mesma data.
- **Regra:** não usar `--privileged`, `apparmor=unconfined` nem `CAP_SYS_ADMIN` no container para satisfazer esse teste.

### 2026-12-29 - Agente responde, mas não lê as skills nem executa `dgclaw-card`, `dgclaw-monitor` e `dgclaw-mesa`
- **Sintoma:** `Permission denied` nos comandos e nos `SKILL.md`, com pastas 700 e arquivos 600 de `root:root` em `/opt/dgclaw/app`
  dentro do container. O runner funciona, então o agente parece saudável.
- **Causa confirmada:** clone feito com `umask 077`. A instalação e o `COPY` da imagem preservam o modo dos arquivos do clone, e dentro
  do container quem lê é o usuário `agente`. Uma imagem construída assim deu 0 de 15 skills legíveis; a mesma versão clonada com
  `umask 022` deu 15 de 15. O runner escapa porque é compilado dentro da construção.
- **Solução, manual:** clonar de novo numa pasta nova dentro de `/root`, com `(umask 022; git clone <endereço> <pasta nova>)`, e nela rodar
  `(umask 022; git reset --hard <vX.Y.Z>)` com a última versão publicada: a `main` fica numa versão assinada, que a conferência aceita. Atualizar com
  `sudo dgclaw atualizar --repo <pasta nova>`. Tudo o que está no clone entra na imagem e fica legível para os agentes: quem
  personalizou o programa leva antes a branch `personalizacoes` para o clone novo (só com o que os agentes podem ler), porque sem ela a
  atualização para ou deixa um arquivo seu de fora, e confere com `--simular` (`docs/PERSONALIZAR.md`). Depois, conferir pedindo ao agente para ler a skill `agenda` e rodar `dgclaw-card listar`.
- **Tentativas descartadas (#283, fechado sem merge):** (1) o instalador abrir a leitura de uma lista de arquivos; (2) abrir tudo dentro da
  imagem; (3) abrir só o que é igual ao repositório público; (4) não abrir nada, e conferir e avisar na instalação. As três primeiras
  expunham algum arquivo particular. A quarta trazia mais casos a tratar do que o problema justifica.
- **Regra:** quem copia para outro usuário ler confere a leitura como esse usuário. Saúde do runner não prova que o agente lê o programa.

### 2026-12-29 - `/compact` ou `/clear` pela conversa fica escrito na caixa e trava a fila
- **Sintoma:** o comando aparece digitado no terminal, sem o Enter. No log do runner: "a tela não mostra com clareza a caixa de
  composição". A fila trava com o motivo `sem-caixa`, e reiniciar a sessão digita o comando de novo e trava outra vez.
- **Como funciona:** antes de cada Enter, `lerCaixa` (`runner/src/sessao/telas.ts`) precisa reconhecer a caixa, para nunca responder um
  diálogo por engano. Ela procura o marcador `❯` de baixo para cima e depois confere as bordas e o cursor.
- **Causa confirmada** (tela real do Claude Code 2.1.358): com o texto da caixa começando por `/`, o Claude Code abre um menu de
  sugestões logo abaixo dela e destaca um item com o mesmo `❯`, recuado. O leitor tomava esse item pela caixa, a conferência falhava e
  o Enter não saía. É uma corrida: o runner espera 60 ms entre o texto e o Enter, e na primeira vez que abre numa sessão o menu
  demora mais que isso, então o Enter passa. Da segunda em diante ele vem junto com o texto, e trava. O reinício repetia o caso porque `devolverNaoEnviados` devolve à fila, de propósito, o que com certeza não saiu.
  No renderizador de tela cheia o menu abre acima da caixa, e o erro não aparece: o runner usa o clássico (`tui: "default"`).
- **Correção:** `menuDeComandos` só reconhece o menu com prova da região inteira: da borda de baixo até a última linha ocupada da tela
  tudo é item (`/nome`) ou continuação de uma descrição, com um destaque só, igual ao comando da caixa. Aí o `❯` destacado deixa
  de passar pelo da caixa. Em qualquer outra tela vale a leitura antiga. A caixa também precisa mostrar o pedido letra por letra, senão
  um eco pela metade (`/clear` de `/clear-cache`) executaria outro comando.
- **O que não funcionou:** as primeiras versões reconheciam um trecho e ignoravam o que não entendiam em volta. Em seis rodadas de
  revisão apareceu sempre outro jeito de esconder um aviso ali. Exceção numa conferência de segurança se faz pelo todo: ou a tela
  inteira se explica, ou vale a regra antiga. Uma skill com frase de diálogo na descrição não recebe o Enter (nenhuma de 321 tem).
- **Limite que ficou de propósito:** o Enter executa o item destacado, e não o texto da caixa. Se o destaque for outro comando
  (`/cle` destaca `/clear`), o Enter não sai e a fila espera, como antes: é preciso apagar o texto no terminal do agente. O mesmo vale
  para uma skill de nome tão comprido que o menu o corta no começo (visto com 48 letras): a parte visível não prova qual é o comando.
- **Codex:** não tem o caso. O 0.167.1, da imagem, abre o menu acima da caixa, e o 0.180.0 não desenha nada abaixo dela.
- **Regra:** teste de leitura da tela usa a tela que o programa mostra depois de receber o texto, e não só a caixa parada. O caso está em
  `runner/src/menu-de-comandos.test.ts`.

### 2026-12-28 - Agente surdo com o vigia dizendo "viva e saudável"
- **Sintoma:** a pessoa escreve, o agente não responde, e o watchdog registra "VIVA e saudavel". Reiniciar retoma a mesma conversa e
  ele volta a ficar surdo. No runner: "o Enter 1/3 não virou turno em 1200ms", seguido de "a tela não mostra o mesmo texto na caixa".
  Depois da segunda mensagem o watchdog repete "reinicio adiado" sem nunca reiniciar.
- **Como o vigia funciona:** são quatro peças. O runner entrega a mensagem e marca `filaTravada` quando ela não entra. O `watchdog.py`,
  dentro do container, a cada 5 minutos, decide se reinicia. A sentinela, no host, a cada minuto, mede disco, memória e serviços. O Web
  cuida do Admin e dos avisos no celular. O watchdog é cauteloso de propósito: um reinício errado mata o trabalho de alguém.
- **Causas confirmadas** (logs de produção):
  1. **O emulador de tela recebia a saída já mascarada.** O filtro de segredos troca os valores do cofre por `[segredo oculto]`, e o
     runner comparava essa tela com o texto original. Mensagem com um valor do cofre (um e-mail de login, por exemplo) nunca era
     reconhecida na caixa: o Enter não se repetia, e ela ficava retida. O mesmo desenho já tinha causado o item 6 da entrada de 2026-12-21.
  2. **Pedido retido depois do Enter não contava como fila travada.** Com a caixa ocupada e nada mais na fila, ninguém media a espera.
  3. **O `sh -c` de um servidor MCP era tomado por comando do agente.** `npx` e `npm exec` abrem o servidor por `sh -c`. Com um MCP
     desses, `podeReiniciar` era sempre falso, e o reinício automático nunca acontecia.
  4. **"Voltou" queria dizer que a fila andou.** Entregar a mensagem não prova que alguém a respondeu.
  5. **Não havia passo seguinte.** Reinício que não resolvia, ou que não era seguro, terminava em aviso repetido.
  6. **Achados no teste com os agentes congelados de verdade.** A sugestão cinza da caixa vazia do Claude Code tem a primeira letra sob o
     cursor, sem o esmaecido, e o runner a lia como rascunho: numa conversa nova a mensagem era recusada (`CAIXA_COM_RASCUNHO`). E num
     agente com chave de API, ou com o Codex, o vigia rodava `claude auth status`, concluía "sem login" e parava a recuperação.
- **Descartado:** o processo do agente não estava travado durante a madrugada. O último turno tinha terminado normalmente, e a surdez
  começou na primeira mensagem do dia.
- **Correção:** o emulador recebe a saída original, e a máscara fica no que sai do runner. Pedido retido conta como trava. O `sh -c` só
  conta como comando quando é filho direto do CLI. O runner publica quando o agente respondeu pela última vez (`ultimaRespostaEm`), e só
  isso encerra um incidente. O watchdog segue uma escada: reiniciar, conversa nova com a antiga guardada, pedir ajuda.
- **Regra:** "de pé", "ocioso" e "fila vazia" não provam que o agente funciona; resposta prova. Toda condição que adia uma recuperação
  precisa de prazo. Lógica interna lê o dado original, e a máscara fica na saída.

### 2026-12-28 - Agente congelado por dias por um processo filho
- **Sintoma:** o agente e tudo dentro do container ficam lentos até parar, por dias. Um `ffmpeg` ocupa quase toda a memória, nada é
  morto por falta de memória e `memory.events` mostra o contador `high` na casa dos milhões. O watchdog, que roda no mesmo container, também para.
- **Causas confirmadas** (processos e contadores do cgroup num servidor em produção):
  1. **`memory.high` menor que `memory.max`, num servidor sem swap, congela em vez de encerrar.** O kernel freia todos os processos do
     container, e o limite que encerraria o culpado nunca é alcançado.
  2. **O alerta do host não dizia o culpado, e nenhuma peça olhava a duração de um processo.** O limite do `dgclaw-pesado` só vale para
     quem o usa, e o agente tinha chamado o `ffmpeg` direto.
- **Correção:** o `memory.high` sai, sem mexer no `memory.max` de quem já existe (baixá-lo com o agente ligado encerraria processos). A
  sentinela encerra o processo preso e avisa. O `dgclaw-pesado` ganha tempo máximo.
- **Regra:** o limite de memória tem que encerrar um processo, nunca frear o grupo que contém o próprio vigia.

### 2026-12-23 - Job `cobertura` termina com erro e todos os testes passando
- **Sintoma:** `Warning: Could not report code coverage. SyntaxError: Unterminated string in JSON`, com `fail 0` e `exit code 1`. O job
  `runner` fica verde no mesmo commit, e a repetição costuma passar. Apareceu em 2 de 8 rodadas locais.
- **Causa:** o Node passa a pasta da medição aos processos filhos por `NODE_V8_COVERAGE`. Os CLIs de mentira gravavam a medição deles
  ali, e os testes os matam. Um só arquivo cortado no meio basta para o Node desistir do relatório e terminar com erro.
- **Correção:** `prepararAmbiente` (`runner/src/apoio-teste.ts`) tira essa variável do ambiente. O processo de cada teste continua medido.
- **Regra:** com `fail 0` e saída 1, procurar o aviso do próprio Node no relatório antes de desconfiar de um teste.

### 2026-12-23 - Testes do runner falham de vez em quando, cada vez um diferente
- **Sintoma:** `esperei Nms por ... e ela não veio` num teste do runner que passa ao repetir, cada vez num teste.
- **Causa confirmada em execução local com 4 processadores:** esperas com limite quase igual ao tempo normal. O fim de um turno só é
  confirmado depois de 6 s sem saída (`STOP_CONFIRM_MS`), e dois testes davam 6 s para isso. Outro dava 10 s para um aviso que, com a
  máquina lenta, só sai na verificação seguinte da vigia, 12 s depois. Os nomes dos testes que caíram no GitHub não foram confirmados.
- **Correção:** a espera de cada teste foi medida em duas rodadas completas. As que passaram da metade de um limite de até 10 s, e as de
  mesmo desenho, passaram para 20 s. A espera termina assim que a condição vale, então o teste que passa não fica mais lento.
- **Regra:** antes de escolher o limite, some os tempos fixos do programa no caminho e dê pelo menos o dobro. Limite curto só quando ele
  separa um comportamento de outro, com um comentário que diga qual.

### 2026-12-23 - Job `cobertura` falha de vez em quando na CI, sem dizer qual teste caiu
- **Sintoma:** a etapa "Cobertura do runner" termina com `exit code 1` e nada mais, com o job `runner` verde no mesmo commit. Ao
  repetir o job, ele passa.
- **Causa do silêncio:** o relatório ia só para `cobertura/runner.spec.txt`, e o passo que guarda a pasta não roda depois de uma falha.
- **Falha achada na investigação:** o teste "rodada 8, item 7" (`sessao-codex.test.ts`) esperava 7 s por um recado que, com o teste rodando sozinho,
  sai da fila em cerca de 5,4 s. Numa rodada completa com medição, ele saiu aos 6,5 s, e o teste desistiu antes de vê-lo chegar. O nome
  do teste que caiu no GitHub não foi confirmado, e a causa mais provável é a da entrada sobre o arquivo de medição cortado, acima.
- **Correção:** o teste espera até 20 s e não mede mais a duração. Com o recibo desligado de propósito, o recado não sai nesse prazo e o
  teste falha, então ele continua pegando o defeito. O relatório do job vai para o log.
- **Regra:** prazo de teste tem folga larga sobre o tempo normal, medido com a máquina carregada. Relatório de teste na CI vai para o
  log, e não só para um arquivo.

### 2026-12-22 - Admin não cria agente nem se atualiza: recado longo preso na caixa de texto (sessão iniciada até a 1.2.1)
- **Sintoma:** o dono pede um agente ao Admin, a tela fica só atualizando e nada é criado. O Admin aparece ocioso, e cada
  mensagem nova só aumenta a fila. No log do runner, nesta ordem: `soltando os 2296 caracteres enfileirados`, `parei de
  escrever no terminal: a tela mudou no meio da colagem`, `a digitação automática continua suspensa` e, daí em diante, só
  `caracteres enfileirados para quando ficar ocioso (fila: N)`. O botão de instalar a atualização também não anda, porque
  ele manda o pedido ao mesmo Admin.
- **Como a criação funciona:** o painel não cria o agente. Ele entrega o pedido ao Admin, que roda `dgclaw agente criar` (pelo
  helper do formulário ou direto). O Admin é uma sessão de terminal, e o runner só digita quando reconhece a caixa de texto na
  tela, para nunca escrever por cima do rascunho de alguém. Se essa leitura falha, a criação de agentes para junto.
- **Causa confirmada** (log de produção e a tela real lida pelo runner): até a 1.2.1 o terminal tinha 40 linhas. Um aviso da ronda de
  segurança com 2.296 caracteres deixou a caixa mais alta do que o espaço disponível. O Claude Code rolou o texto por dentro da
  caixa, a borda de cima virou `─── ↑ 1 more ───` e a linha com o `❯` saiu da tela. Sem o `❯`, `caixaIdentificada` devolve falso:
  o runner parou na metade da colagem e suspendeu a digitação até ver a caixa vazia. Como o resto do recado continuou escrito
  ali, a fila não voltou mais. A mesma tela com a primeira linha visível é aceita pelo mesmo código. Não era erro na criação de
  agentes, falta de memória nem de disco.
- **Correção:** já estava na 1.2.2 (#221): o terminal do Claude passou a ter 200 linhas, e a caixa inteira cabe na tela.
  A altura é definida quando a sessão começa: um Admin que não reiniciou depois da atualização continua com 40 linhas. O #253
  acrescenta o aviso e a recuperação de uma fila parada.
- **Numa instalação que já está travada, quem destrava é o suporte**, porque o Admin não recebe o pedido de atualização. A fila guarda
  pedidos antigos e repetidos: ela é conferida com o dono antes de qualquer reinício.
- **Regra:** "ocioso" com a fila crescendo é trava de entrega. Olhe o log do runner e a tela antes de suspeitar do recurso que o dono pediu.

### 2026-12-22 - Cartão de permissão sem dizer o que o agente quer, e o colaborador não consegue aprovar
- **Sintoma:** o cartão diz "O agente não informou o que quer fazer. Abra o terminal dele para ver." e, ao clicar em Aprovar ou
  Negar, o colaborador recebe 400 `Faltou o "tool_use_id" da confirmação`. No log do Web: "Confirmação negada ao colaborador". O
  agente fica em `waiting_input (hook:Notification permission_prompt)` e as mensagens seguintes esperam na fila. O dono consegue
  aprovar, mas sem ver o comando.
- **Como funciona:** o Claude Code avisa o runner por hooks. O `Notification` diz só que há um diálogo aberto, sem dizer qual. O
  Web monta o cartão com o comando lido do transcript, e o `permissao.id` do cartão é o `tool_use_id` desse comando. A tela manda
  esse id de volta na decisão. Para o dono ele evita que um clique em cartão velho aprove outra coisa. Para o colaborador é
  obrigatório, de propósito: é por ele que o Web prova, na transcrição, que o pedido nasceu de uma mensagem daquele colaborador
  (#92). Sem id não há prova, e a decisão fica com o dono. A exigência está certa, e o erro era o id não chegar.
- **Causa confirmada** (dados de um agente em produção na 1.2.2 e reprodução com o Claude Code 2.1.296): quem pediu a permissão foi
  um subagente em segundo plano. O comando dele fica em `<sessão>/subagents/agent-<id>.jsonl`, e o Web só lia `<sessão>.jsonl`. O
  runner tinha o id certo em `pendenteId`, e o Web não o usava. Mesmo no modo `bypassPermissions` o Claude Code abre o diálogo para
  alguns comandos, como `rm -rf *` dentro de uma pasta que ele não consegue resolver antes.
- **Causas da mesma origem, achadas na reprodução com dois subagentes:** o runner supunha que subagente em segundo plano não abre
  diálogo. O `Notification` chega cerca de 6 s depois do diálogo, e o runner anotava o último `PreToolUse` de qualquer um: com dois
  subagentes, o id podia ser do comando errado. Além disso, qualquer evento do outro subagente ou da conversa principal devolvia o
  estado para `working`, e o cartão sumia com o diálogo ainda aberto.
- **Correção:** o hook `PermissionRequest` passou a esperar a decisão da pessoa e a devolvê-la ao Claude Code (`allow` ou `deny`).
  A decisão vale para aquele pedido exato, e não mais para o que estiver na tela do terminal. O mesmo hook traz o comando e o
  `agent_id`, que o runner publica em `pendentePermissao`. O Web não lê mais a transcrição para montar o cartão, só para provar a
  autoria, pela mensagem que lançou o subagente. Se o hook cair, o diálogo aparece no terminal como antes.
- **Segunda causa, achada só no teste numa instalação real:** com o comando já no cartão do dono, o colaborador continuava sem ver o
  pedido. Depois do lançamento, a trava de resposta faz o Claude Code gravar na conversa uma linha `user` com `isMeta` que começa
  com `Stop hook feedback:`, e o fim de outro subagente grava um `<task-notification>`. A prova de autoria lia as duas como mensagem
  de outra pessoa. Agora ela as ignora, conferindo os campos que o Claude Code grava. Mensagem de canal e de outra sessão também
  traz `isMeta`, com `origin`, e continua tirando a autoria.
- **Medido no Claude Code 2.1.296:** enquanto o hook espera, o pedido da conversa principal também aparece no terminal e pode ser
  respondido lá. O de um subagente em segundo plano não aparece nem gera `Notification`. Dois pedidos podem ser decididos em
  qualquer ordem, e a resposta atrasada a um pedido já resolvido é ignorada.
- **Tentativa descartada:** manter a tecla `1` no terminal e deduzir pela ordem, pela hora ou pela quantidade de hooks qual diálogo
  estava aberto. Em três revisões, cada regra nova abriu outro caso em que a aprovação podia cair no comando errado.
- **Regra:** evento de hook sem `agent_id` não diz de quem é, e "o último visto" não serve para identificar um pedido quando há
  subagentes. Quem lê o transcript para descobrir o que um agente está fazendo precisa olhar também a pasta `subagents/`. Quando o
  id não puder ser provado, o cartão fica sem o comando e a decisão fica com o dono: nunca mostrar um palpite.
- **Limites conhecidos:** o cartão mostra um pedido por vez, o mais antigo primeiro. Enquanto um pedido espera, as mensagens novas
  ficam na fila. Subagente em primeiro plano ou lançado por outro subagente: só o dono decide. Subagente
  lançado em resposta ao fim de outra tarefa, ou que recebeu outra instrução depois do lançamento: também só o dono.
  Com o sandbox do Claude Code ligado à mão (o DG Claw não o liga), um pedido de acesso à rede aberto junto com um pedido da
  conversa principal só aparece no terminal: o aviso dele não se distingue do aviso do primeiro pedido.
  A prova de autoria separa as pessoas no painel, e não os processos do agente: quem já roda comandos no container dele não
  precisa do cartão.

### 2026-12-22 - Programa instalado com o dono e a permissão da conta que clonou o repositório
- **Sintoma:** com o repositório clonado por uma conta comum e instalado com `sudo ./install.sh`, os arquivos de
  `/opt/dgclaw/app` e das habilidades do Admin ficavam com o dono e o grupo dessa conta, em vez de root.
- **Causa:** o instalador copiava o código com `rsync -a`, que preserva dono, grupo e modo da origem.
- **Correção:** `publicar_codigo` (`lib/comum.sh`) monta a cópia numa pasta nova e vazia do root, sem escrita para grupo e
  outros, e troca de lugar com a anterior, que é apagada inteira. `proteger_codigo` acerta o que o npm grava depois. Link
  simbólico que aponta para fora da pasta não é copiado.
- **Regra:** cópia feita como root define dono e modo de forma explícita e parte de uma pasta vazia, sem herdar nada da
  origem nem da instalação anterior. Tratar cada sobra por nome deixa sempre outra de fora. O
  `tests/instalador/dono-app.sh` confere isso com um clone de outra conta.

### 2026-12-22 - `dgclaw seguranca resumo <rodada>` terminava em Traceback
- **Sintoma:** `Traceback` com `UnicodeDecodeError`, `KeyError: 'parcial'` ou `TypeError` ao pedir o resumo de uma rodada.
- **Causa:** o arquivo da rodada estava danificado e o resumo só conferia parte dos campos.
- **Correção:** `le_rodada` separa a rodada que não existe da rodada danificada, diz qual é e sugere
  `dgclaw seguranca resumo --todos`.
- **Regra:** arquivo lido do disco para exibição é conferido antes de usar, e o erro diz qual arquivo e o que fazer.

### 2026-12-22 - Admin sem receber mensagens na 1.2.2 depois de um aviso com emojis e várias linhas
- **Sintoma:** no log do Admin, nesta ordem: "soltando os 559 caracteres enfileirados", "a tela mudou no meio da colagem", "ficou
  retido sem confirmação" e "a digitação automática dos próximos pedidos fica suspensa". As mensagens do dono só saem quando
  alguém reinicia a sessão.
- **Causa confirmada** (runner da 1.2.2 com o Claude Code 2.1.296 real): com três subagentes em segundo plano, um aviso de 568
  caracteres parou no quarto pedaço da colagem. A caixa ocupava as linhas 75 a 79, e o emulador de tela via o cursor na linha 86,
  porque o filtro de segredos segurava o comando que devolve o cursor à caixa enquanto o painel de subagentes era redesenhado. Sem
  subagentes o mesmo aviso é entregue. São causas já descritas na entrada de 2026-12-21, com outro gatilho.
- **Correção:** o runner foi corrigido no #253, que também percebe a fila parada, avisa o dono e reinicia o Admin. Os avisos
  automáticos ao Admin passaram a ter no máximo 256 caracteres, tamanho que o runner escreve de uma vez, sem colagem em pedaços.
- **Regra:** aviso automático ao Admin é uma linha curta que aponta para `docs/AVISOS-AO-ADMIN.md`. O `tests/avisos-admin` reprova
  aviso com mais de 256 caracteres, emoji ou quebra de linha. O caso da colagem está em `runner/src/colagem-com-emoji.test.ts`.

### 2026-12-21 - Agente para de receber mensagens: fila parada com o painel dizendo que está tudo bem
- **Sintoma:** as mensagens do dono ficam "na fila" por dezenas de minutos com o agente ocioso, e só andam
  quando alguém reinicia. No log do runner aparece uma destas três linhas: "a caixa de composição não aparece
  na tela", "a tela mudou no meio da colagem" ou "Enter dado e nada confirmou". Na tela do Claude Code, quando
  dá para ver, a mensagem está escrita na caixa e o rodapé diz `Removed 1 invisible character · review and
  press Enter to send`. A saúde e o watchdog registram "viva e saudável" o tempo todo.
- **Como a entrega funciona:** o runner é o dono do terminal. Com o agente ocioso, ele digita a mensagem em
  pedaços, confere a caixa num emulador de terminal, dá Enter e espera o recibo (o hook `UserPromptSubmit` no
  Claude, `task_started` no Codex). Sem recibo, só repete o Enter se a caixa ainda mostrar o mesmo texto. Se
  mostrar outra coisa, trata como rascunho do dono: guarda a mensagem e suspende a digitação até ver a caixa
  vazia. A proteção está certa; o problema era o que a fazia disparar à toa e o que vinha depois dela.
- **Causas confirmadas** (log de produção e reprodução no Claude Code 2.1.296):
  1. **Lista de subagentes abaixo da caixa.** Com 5 ou mais subagentes em segundo plano, o Claude Code lista cada um
     abaixo da caixa de texto, com a conversa principal ociosa. O leitor só aceitava 6 linhas abaixo da caixa e
     concluía que ela não estava na tela. Nada era digitado enquanto os subagentes rodavam, embora a caixa
     estivesse visível e aceitasse o Enter. É a origem do "a caixa de composição não aparece na tela".
  2. **Só 250 ms de espera antes do primeiro Enter.** Se a tela ainda estivesse mudando (os contadores dessa mesma
     lista mudam o tempo todo), o runner desistia com a mensagem já escrita na caixa. Como a suspensão só acaba com
     a caixa vazia, a fila parava de vez.
  3. **Tela ilegível tratada como texto de outra pessoa.** O Enter era aceito, a confirmação atrasava um ou dois
     segundos e uma leitura inconclusiva da tela bastava para reter o pedido e suspender a fila. Parte dos pedidos
     marcados como incertos tinha sido entregue.
  4. **Caractere invisível no texto** (U+200B, U+2060, U+FEFF, U+00AD, U+FE0F solto e parecidos, comuns em texto
     copiado). O primeiro Enter só tira o caractere, e o Claude Code pede outro Enter. O runner comparava a caixa, já
     sem o caractere, com o texto original, achava que era outro texto e parava.
  5. **Largura dos emojis.** O emulador usava a tabela do Unicode 6, e o Claude Code desenha emoji com duas colunas e
     atualiza só o que mudou. Sobravam letras fantasmas na caixa lida (3 de 28 envios com emoji no texto).
  6. **O filtro de segredos segurava o último comando de cada quadro.** O Claude Code termina o quadro com `ESC[11A`, que
     devolve o cursor à caixa. O filtro retinha esse "A" como possível começo de `AKIA` até a tela ficar 50 ms quieta.
     Com contadores mudando sem parar, o cursor do emulador ficava longe da caixa, e ela era recusada.
  7. **A suspensão só acabava com o terminal mudo.** Depois de um rascunho, a fila esperava a caixa vazia e 500 ms sem
     nenhuma saída. Com 8 subagentes, a maior pausa medida foi de 413 ms: a caixa estava vazia e a fila não voltava.
  8. **Ninguém olhava a fila com o agente ocioso.** O watchdog ignorava o estado `idle`, de propósito, para não
     confundir com espera normal. Uma fila suspensa tem exatamente esse estado.
  9. **Processo do CLI parado.** A tela de um processo congelado continua mostrando a caixa vazia de antes. O runner digitava,
     dava Enter às cegas e guardava uma mensagem atrás da outra como incerta, sem acusar trava nenhuma. Achado ao congelar o
     processo (`SIGSTOP`) no teste final.
  10. **O reinício não vencia um CLI parado.** `POST /reiniciar` só mandava `SIGHUP`. O processo não saía, e o agente terminava em
     erro (`runner:antigo-vivo`).
- **Descartado com teste:** `--name`, `/rename`, sugestão de texto, Esc duplo, o aviso "new task?" depois de 75 minutos
  parado, a pergunta de cota depois de inatividade e emojis nas respostas anteriores.
- **Correção:** cada causa no lugar dela. O leitor confia na geometria da caixa e no cursor dentro dela, e não na
  quantidade de linhas abaixo; o primeiro Enter espera até 5 segundos a tela assentar; tela ilegível depois do Enter
  não aperta nada e continua esperando a confirmação; sem nenhuma reação do terminal em 60 segundos o Enter não sai e o pedido
  fica guardado; o reinício encerra à força o CLI que não sai em 5 segundos; a comparação ignora o que não se vê; um comando de
  terminal não conta como começo de segredo; a suspensão acaba quando a caixa aparece vazia em todas as leituras de meio
  segundo, mesmo com a tela mudando; e o emulador das sessões do
  Claude mede os caracteres como o Claude Code (`runner/src/sessao/larguras.ts`). Para o que ainda não se conhece,
  `runner/src/sessao/fila-travada.ts` percebe a fila parada com o agente ocioso, grava um retrato dela (sem texto) em `telas-travadas/` (na
  pasta de estado do runner: comece por ela), força o redesenho e publica `filaTravada` no card. Se não bastar, o
  `watchdog.py` (ou o painel, no caso do Admin) reinicia só aquele agente, com teto de tentativas e só quando não há subagente
  aberto nem texto escrito no terminal (sem essa prova, avisa o dono), e a fila guardada sai na ordem.
- **Regra:** proteção que para a entrega precisa de alguém de fora medindo quanto tempo ela está parada.
  "Ocioso com mensagem esperando" é falha, nunca saúde. Mensagem que já recebeu Enter sem recibo não é
  reenviada sozinha, para não chegar duas vezes. Emulador e programa precisam medir a largura dos caracteres do
  mesmo jeito. Não conseguir ler a tela não é prova de que há outro texto nela. Nenhuma
  condição de entrega pode depender de silêncio do terminal, porque com subagentes ele não fica em silêncio.
  Tela boa também não prova que o programa está vivo: só dá Enter quem viu o terminal reagir ao texto. Recuperação se
  testa com o processo congelado de verdade, e não só com a tela estranha.

### 2026-12-07 - Rotina injetada fica parada na caixa de entrada sem enviar
- **Sintoma:** o journal do timer da rotina diz `[dgclaw-inject] injetado em /dev/pts/N (pid P)`,
  mas o turno não começa. O texto fica escrito na caixa do Claude Code e só é enviado quando a
  injeção seguinte, no mesmo pts, dá Enter (no caso observado, a rotina das 07:00, com cerca de
  1.100 caracteres e `--require-idle`, só saiu às 08:30). Intermitente: três vezes em quatro semanas.
- **Causa:** no modo tiocsti, `scripts/_lib/inject.py` digitava o texto inteiro por TIOCSTI,
  esperava 1 s fixo e mandava um único `\r`. Com texto longo, o TUI trata a rajada como colagem e
  às vezes ainda está processando quando o `\r` chega, e o Enter se perde. Nada conferia se a
  mensagem tinha saído, então o log dizia "injetado" mesmo assim.
- **Correção:** a espera antes do Enter passou a ser proporcional ao tamanho do texto
  (`espera_antes_do_enter`: 1 s + 2 s a cada 1.000 bytes, teto de 8 s), o que ataca a causa.
  Depois do Enter, `enter_conferido` lê o transcript vivo (`live_transcript`) por até 5 s
  (`DGCLAW_INJECT_CONFIRM_SEC`, de 2 a 30 s) procurando a linha do usuário com exatamente o
  texto digitado (medido: o Claude Code grava essa linha cerca de 330 ms depois do Enter). Se a
  sessão não registrou nada, o log ganha um AVISO dizendo para abrir a sessão e dar Enter, sem
  reenviar, e a linha final passa a dizer "ENVIO NAO CONFIRMADO" em vez de só "injetado". O
  código de saída continua o da main. Fila do TUI, fim de turno, conversa alheia ou leitura
  incerta ficam como nota no log. A leitura é incremental, com teto, e só abre arquivo regular (sem atalho e sem
  travar em FIFO). Teste: `scripts/_lib/test_inject_enter.py`.
  Descartados depois de quatro rodadas de revisão adversarial: o Enter extra automático (não há
  como provar o que está na caixa no instante da tecla, e cada trava abria um caso novo) e o
  bracketed paste (o Claude Code grava a mensagem como `<pasted_content>`, o que muda o que o
  agente recebe e esconde o envelope).
- **Regra:** toda injeção de teclado numa sessão viva confere o efeito no transcript antes de
  dizer que entregou. Espera fixa entre digitar e dar Enter não serve para texto de tamanho
  variável. Tecla automática "de reforço" sem saber o que está na caixa não entra.

Registro curto de erros resolvidos: o sintoma exato, a causa confirmada, a correção e a regra que evita repetir.
Ao bater num erro, procure o sintoma aqui antes de corrigir. Cada erro resolvido vira uma entrada.

## 16/12/2026 - "Load failed" na conversa e transcrição parada no iPhone em 4G

- **Sintoma.** No iPhone (Safari ou app da tela de início), em rede móvel, durante ou logo depois de
  gravar um áudio aparecem juntas as faixas "Não consegui ler os lembretes: Não consegui falar com o
  servidor (Load failed)" e "Não consegui carregar a conversa: o app não respondeu (Load failed)". A
  transcrição fica em "transcrevendo…" por mais de um minuto e termina em "a API respondeu 502 sem
  explicar o motivo".
- **Causa confirmada.** A conexão do celular cai ou trava no meio, e o servidor continua saudável.
  `Load failed` é como o Safari diz que nenhuma resposta chegou (no Chrome é "Failed to fetch").
  Como o navegador usa uma única conexão HTTP/2 para tudo, quando ela cai todas as chamadas em voo
  falham de uma vez, por isso as duas faixas aparecem juntas. Nos logs do Caddy isso aparece de dois
  jeitos:
  - `aborting with incomplete response` em `/api/v1/agents/<agente>/stream` com `context canceled`:
    é o próprio celular fechando o canal ao vivo (acontece também ao trocar de app ou bloquear a tela).
  - `readfrom tcp ...->127.0.0.1:8300: i/o timeout` com status 502 em `POST /api/v1/transcribe` ou
    `/upload`, depois de 60 a 90 s: o celular parou de mandar o corpo do envio, e o `read_body_idle`
    do Caddy (1 min por padrão) cortou. Já foi visto com envio de 149 KB, o que mostra conexão morta,
    e não lenta.
  O painel piorava o quadro: a transcrição usava `fetch` sem prazo nem nova tentativa, a faixa de erro
  da conversa não sumia quando a conexão voltava, a faixa de lembretes acusava erro já na primeira
  falha do polling, e o áudio era gravado sem limite de bitrate (um áudio longo chegou a 16 MB).
- **Correção.** No painel: a transcrição sobe por XHR com progresso, vigia de envio parado (25 s sem
  progresso) e, em qualquer falha, o botão "Tentar de novo" com o mesmo áudio. Não há repetição
  automática: o servidor não deduplica por `cliente_id`, e o navegador não tem como provar que o
  provedor ainda não foi chamado, então repetir sozinho poderia transcrever o mesmo áudio duas vezes; a gravação usa 48 kbps; a faixa da conversa some quando
  um carregamento dá certo; a faixa de lembretes só acusa falha de rede a partir da segunda seguida.
  Não se mexe no `read_body_idle` do Caddy: subir o prazo só faria o envio morto esperar mais.
- **Regra.** Toda chamada que o celular faz para o servidor tem prazo, e envio grande tem vigia de
  progresso e nova tentativa pela mão da pessoa quando repetir pode custar em dobro. Faixa de erro de conexão some sozinha quando a conexão volta. Para
  diagnosticar, o Caddy não guarda log de acesso: procure no `journalctl -u caddy` os `aborting` e os
  `i/o timeout` com a URI, o `User-Agent` e a `duration`, e cruze com as linhas `Auditoria` do
  `journalctl -u dgclaw-web`.

## 15/12/2026 - Card de agente novo não arranca: convite do renderizador fullscreen do Claude Code

**Sintoma.** Em agentes recém-criados, as sessões paralelas (cards) ficam paradas na colagem do pedido. O log do runner
mostra `não escrevi nada no terminal: a tela não mostra com clareza a caixa de composição (pode haver um diálogo, um menu
ou outro marcador)`. O `dgclaw-card estado` mostra `na fila: 1` e `primeiro turno ainda não observado`. Agentes antigos
funcionam normalmente.

**Causa.** O Claude Code 2.1.296 (a versão fixada na imagem) abre, em sessões novas, o convite
`Try the new fullscreen renderer?` até vê-lo 3 vezes. Agentes antigos já tinham passado por ele; os novos não. Com o
convite aberto, a colagem é engolida, e o runner, que só digita quando reconhece a caixa de mensagem na tela, esperava
para sempre.

**Correção.** O settings por sessão (`runner/src/sessao/configuracao.ts`) define `tui: "default"`. Com `tui` definido o
CLI não abre o convite, e "default" mantém o renderizador clássico (o fullscreen usa tela alternativa, que o leitor de
tela do runner não entende).

**Fora desta correção.** O convite "Teach auto mode about your environment?" do mesmo CLI aparece no meio da sessão e cai
no caminho seguro que já existe: o runner não digita numa tela que não reconhece.

**Regra.** Convite de preferência visual do CLI (como a escolha do renderizador) se resolve pelo settings da sessão, em vez
de o runner apertar teclas. Isso vale só para preferências: confirmações de confiança e de permissão continuam com o dono. Ao
subir a versão fixada do CLI na imagem, abra uma sessão nova num agente recém-criado e confira se surgiu algum diálogo
de primeira vez.

## 16/12/2026 - Janela "Seu ambiente está em risco" na cara do cliente por falha de Windows

**Sintoma.** Em clientes instalados (um deles com o 1.2.1 de 12/12) o painel abria sozinho a janela "Seu ambiente está em
risco", com falhas marcadas como Crítica e Alta. Três delas eram do `cross-spawn` (GHSA-GHV9-86VM-4V8M,
GHSA-W3GC-668G-RF8F, GHSA-M6QR-M48X-3XHH), cujo próprio texto começa com "On Windows, ...". O servidor é Ubuntu.

**Como o aviso é montado (entendimento, lido de ponta a ponta).**

1. A ronda (`seguranca/ronda/ronda.py`, duas vezes por dia) faz o inventário do servidor: pacotes do dpkg, kernel em
   execução, portas abertas, MCPs dos agentes e **todo `package-lock.json` do app** (`inventario_app`), mais o Python e a
   imagem base do `Containerfile`.
2. Ela busca falhas no OSV.dev, GitHub Advisories, NVD, Ubuntu USN, Hacker News e X, e só vira achado o que casa
   nome e versão com o inventário (`casar_registro`, `versao_afetada`). A CISA KEV marca o que está sendo explorado.
3. `critico()` decide a gravidade: KEV, ou CRITICAL/HIGH com versão casada, vira **nível 2**. Nível 2 em estado
   `aberto` é o que o painel chama de "falha crítica".
4. No painel, `web/public/seguranca-resumo.js` junta os boletins do GitHub (`boletins.json`, curados pela equipe) com os
   achados de nível 2 abertos (`criticasEmAberto` em `ronda-comum.js`) e abre a janela quando aparece um id novo, a
   gravidade piora ou passam 24 h. O selo discreto fica no alto enquanto houver pontos.
5. Por que foi desenhado assim: a janela única (de 26/11) substituiu uma janela por boletim e outra por falha. A ideia era
   não deixar falha grave passar despercebida. Faltou um filtro de relevância: "grave na fonte" virou "grave aqui".

**Causa confirmada.** Dois buracos na relevância, mais uma regra de janela larga demais:

- O `package-lock.json` da raiz do repositório é só da ferramenta de lint (`eslint`, `devDependencies`). Ele nunca é
  instalado no servidor, e a imagem dos agentes instala tudo com `--omit=dev`. A ronda lia o lockfile inteiro sem olhar o
  campo `"dev": true` de cada pacote, então o `cross-spawn` do eslint virou "pacote instalado".
- A ronda não compara a plataforma da falha com a do servidor: falha que só existe no Windows entrou com a gravidade da
  fonte (Crítica/Alta).
- Qualquer nível 2 aberto abria a janela, mesmo sem exploração ativa. O PR #192 (carência de 72 h e `so_dgclaw`) aliviava
  instalação nova, mas não foi mergeado e não resolvia o critério.

**Correção.** (PR `fix/popup-risco-relevancia`)

- A ronda classifica a relevância de cada achado antes do nível: `aplica`, `a-confirmar` ou `nao-se-aplica`. Pacote só
  de desenvolvimento (`dev` no lockfile) e falha restrita a Windows/macOS vão para "não se aplica a este servidor"
  (fora dos níveis, numa lista recolhida da tela Segurança). Quando não dá para confirmar, `a-confirmar` com a gravidade
  limitada a Média, nunca Alta. A equipe pode corrigir a classificação de um id em `seguranca/relevancia.json`.
- A janela só abre sozinha com `janela: true`, que a ronda calcula: CRÍTICA, explorada ativamente (KEV) e relevante; ou
  um boletim/id marcado manualmente como `emergencia`. Todo o resto fica no selo e na tela Segurança.
- "Tirar do ar" só aparece no cartão do achado que é emergência.

**Regra que evita repetir.** Achado de segurança só ganha gravidade alta e janela depois de comparado com o que o
servidor usa de verdade (plataforma, pacote instalado em produção, versão). Janela é para emergência; o resto é selo.

## 23/12/2026 - Atualização incompleta por arquivos "alterados" que eram idênticos aos da imagem

**Sintoma.** O `dgclaw atualizar` terminava incompleto: o `agente recriar` parava com "nao troquei o container" e
listava como alterados (`C`) arquivos como as unidades da Tela e do WhatsApp e o `/etc/default/google-chrome`, com
conteúdo idêntico ao da imagem. Também apareciam cópias em `/var/backups`.

**Como a atualização e o inventário funcionam (entendimento, lido de ponta a ponta).**

1. O `dgclaw atualizar` reconstrói a imagem e chama `dgclaw agente recriar <slug>` para cada agente.
2. Antes de remover o container, `inventario_container` lista o que existe só nele (pacotes e arquivos fora da casa,
   que é bind mount e fica). Havendo algo, ou não dando para conferir, a troca para e pede `--forcar`.
3. O desenho é conservador de propósito: o que se apaga com o container não volta. Por isso qualquer falha (podman,
   prazo, gravação, filtro) vira "não conferido" (retorno 1 com o motivo), nunca "nada a perder".
4. A base é o `podman diff`, que compara com a imagem que criou o container e marca `C` também quando só a data ou o
   inode mudou. Ele diz onde olhar, não o que mudou de fato.

**Causa confirmada.** Duas partes:

- O inventário só comparava com a imagem o runner, o painel (conteúdo) e os diretórios pais (permissão e dono). Todo
  outro `C` era acusado sem comparar nada.
- `vida_script` rodava `sed -i` em todos os `dgclaw-*.service`, e `sed -i` recria o arquivo mesmo sem nada a trocar.
  Confirmado num agente real: os `.service` regravados em sequência 7 segundos depois da criação do container, e o
  `dgclaw-tela-senha.path`, que o laço não toca, intacto.

Origem provável dos demais (não confirmada): o cron diário do Chrome regrava `/etc/default/google-chrome`, e o
cron do dpkg/apt cria as cópias rotativas em `/var/backups`.

**Correção.** O `sed -i` só roda no arquivo que tem linha a trocar. No inventário, todo `C` (e o runner e o painel) é
comparado com a imagem que criou o container por uma assinatura de tipo, permissão, dono, atributos e conteúdo ou
destino do link, com o mesmo script nos dois lados (`/usr/bin/python3`, porque o PATH do container acha antes o do
`/opt/venv`). Não se usa a imagem nova como referência, senão unidade que mudou entre versões pareceria editada pelo
dono. As cópias rotativas do dpkg/apt em `/var/backups` entraram no ruído, por nome exato.

**O que continua barrando de propósito:** o crontab do agente e o link que liga o `dgclaw-whatsapp.service`, porque a
troca não os devolve.

**Regra que evita repetir.** `podman diff` marcar `C` não prova mudança: compare com a imagem de origem antes de acusar.
E quem edita arquivo que veio da imagem só grava quando há o que trocar.

## 29/12/2026 - Quem tem personalizações não conseguia atualizar com a assinatura ligada (issue #273)

**Sintoma.** `sudo dgclaw atualizar --exigir-assinatura --simular` parava com o código 21, acusando cruzamento em
arquivos que a versão a instalar nem mudava. Depois do `git rebase` que o `ATUALIZAR.md` mandava fazer, parava com
"o clone esta em ..., que nao e uma versao assinada nem o commit que esta maquina instalou depois de conferir".

**Como a atualização com personalizações funciona (entendimento, lido de ponta a ponta).**

1. `personalizacoes_conferir` olha a branch `personalizacoes` e o registro, e cruza os arquivos do dono com os da
   versão nova. Havendo cruzamento, para antes do backup: quem decide é o dono.
2. `assinatura_resolver` escolhe o destino, que é a tag assinada mais nova. Se não há tag mais nova, o que está no
   clone só vale se já foi autenticado. A trava existe porque o `install.sh` do clone roda como root: conteúdo que
   ninguém assinou e que não é do dono não pode chegar até ele.
3. `personalizacoes_baixar` junta a versão nova com os commits do dono, `assinatura_exigir_head` confere o clone de
   novo e, com o instalador terminado, `assinatura_gravar_estado` anota em `instalado` o que foi autenticado.

**Causa confirmada.** O passo 1 é anterior à assinatura e ficou com a ideia antiga de "versão nova", que era a ponta
da `main`. Disso saíram três defeitos:

- o cruzamento era contra `origin/main`, que costuma estar à frente da tag assinada, e não contra o destino;
- sem versão mais nova, o destino virava o próprio HEAD, e `instalado` guardava o commit **personalizado**;
- a reaplicação, automática e manual, era por `git rebase`, que reescreve justamente esse commit. O HEAD refeito
  deixava de descender do `instalado` e era recusado, embora estivesse por cima de uma versão assinada.

**Correção.** O destino assinado é resolvido antes, e o cruzamento é contra ele. A versão nova entra por `git merge`,
que não reescreve os commits do dono. `instalado` guarda sempre a versão oficial de baixo. O HEAD personalizado é
aceito quando está sobre uma versão assinada válida (ou sobre o `instalado`) e, acima dela, só há commits do dono:
commit de qualquer branch do GitHub ou de uma tag de versão que não esteja na base é recusado.

A junção é feita numa worktree separada, a partir dos dois commits que o parecer leu, e o clone só avança para o
resultado. Antes do instalador, o HEAD tem que ser esse. A chave de confiança só é trocada por uma versão que o
próprio atualizador baixou e conferiu, ou com `--chave-assinatura`. A simulação não executa nada do clone.

**Por que não misturar os dois.** `git rebase` descarta os commits de merge e, com eles, os conflitos já resolvidos.
Um merge manual seguido de rebase automático pediria a mesma resolução em toda atualização.

**Regra que evita repetir.** Marcador de confiança aponta para o que foi assinado, nunca para um commit que o dono
pode reescrever. E quando um passo novo passa a decidir o destino, todo passo anterior que usava o destino antigo
precisa ser revisto. O cenário inteiro está em `tests/cli/personalizacoes-assinadas.sh`.

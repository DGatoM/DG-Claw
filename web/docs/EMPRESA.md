# Recursos da empresa

O dono acessa **Recursos da empresa** pelo menu do Admin. A página reúne o cofre da empresa, os logins protegidos, a biblioteca de skills e as atribuições. O tutorial fica no cabeçalho. A aba **Cofre** do próprio agente continua guardando suas contas pessoais.

## Endereço de administração

Abra **Recursos da empresa** no menu do Admin ou acesse `/empresa` no endereço HTTPS do painel. O Web serve a interface instalada no host. O navegador recebe os dados dos agentes pelo proxy. Qualquer dono ativo pode aplicar concessões. A auditoria registra a identidade de quem as aplicou.

Cada dono entra com sua própria senha. No terminal do servidor, use `dgclaw dono adicionar <email>`, `dgclaw dono listar` e `dgclaw dono revogar <usuario>`. O cadastro pede a senha no terminal privado e guarda o hash scrypt. O acesso revogado perde suas sessões. Pelo menos um dono precisa permanecer ativo. O Face ID e a troca de senha são individuais.

## Conceder acesso

1. Guarde uma chave de serviço no cofre global. Para uma senha de navegador, use **Logins protegidos**.
2. Para publicar uma skill, informe o identificador e o roteiro. A pasta opcional inclui scripts, referências e outros arquivos de texto. A lista de caminhos executáveis preserva os scripts que o agente inicia diretamente. Uma edição parte da versão aberta. A restauração aponta novamente para a versão escolhida.
3. Se várias pessoas precisam dos mesmos recursos, crie um papel em **Atribuições** e marque nele os recursos. Selecione o agente, marque o papel e as concessões adicionais e salve. Remover uma marca retira o acesso quando nenhum outro papel ou concessão ainda o fornece.
4. Cadastre os nomes das chaves pessoais esperadas para o trabalho. O agente consulta seu inventário com `dgclaw-integrado`. Ele informa as globais, as pessoais, as skills, os logins e o que falta. A presença de uma chave indica cadastro. A confirmação de que ela funciona vem do uso do serviço.

As chaves globais e pessoais chegam ao ambiente do runner pelo systemd. Se o nome coincidir, **a pessoal prevalece**. O arquivo de ambiente pessoal é preservado. A chave global mestra usa a cifra do cofre do DG Claw no host. O arquivo de ambiente destinado ao agente autorizado recebe o mesmo modo 0600 do cofre pessoal. Um agente que recebeu um token consegue usá-lo e copiá-lo. Ao retirar acesso, revogue no provedor qualquer token que precise deixar de funcionar fora do DG Claw.

As concessões acompanham a instância do agente. Recriar o container preservando a casa mantém o vínculo. Criar uma pessoa nova com o mesmo identificador exige uma concessão nova. Revogar uma chave remove suas concessões diretas e por papel. Cadastrá-la de novo exige nova atribuição. Alterar o valor de uma chave existente preserva as concessões e reinicia o serviço do runner dentro do container vigente. O Web mantém a trava do agente durante a atualização. No início, a unidade confere a integridade do ambiente aplicado. Se uma aplicação falhar, a tela identifica os agentes pendentes e permite repetir. Uma pendência de retirada exige atenção porque o processo anterior ainda pode ter a chave.

## Como as skills chegam aos dois motores

Cada versão tem uma árvore imutável de arquivos no host. O Web publica apenas os arquivos concedidos na pasta `runner/biblioteca` de cada agente usando hard links. O conteúdo de cada arquivo existe em um único inode. A montagem `/etc/dgclaw-runner:ro` já faz parte dos containers. A troca atômica da árvore remove a versão anterior da visão do agente e as leituras seguintes recebem a versão nova. Um trabalho que já carregou o texto continua com o texto que leu.

Claude descobre os links em `~/.claude/skills` e Codex em `~/.agents/skills`. Um roteiro pessoal com o mesmo identificador precisa ser renomeado por seu dono para liberar o nome. A publicação pressupõe o layout padrão, com o diretório de dados do Web e as casas no mesmo sistema de arquivos. Um bind a cada concessão exigiria recriar o container e poderia interromper trabalho ou perder pacotes instalados fora da casa.

## Login de navegador

O Admin configura um perfil por sistema em `/etc/dgclaw/logins.d/<id>.json`, pasta 0700 e arquivo 0600 do root. Confirme o endereço HTTPS, os seletores e o marcador autenticado na instalação do provedor antes de cadastrar credenciais. O identificador do perfil e o do login no painel precisam coincidir. Se o formulário publicar em outro caminho, indique o endereço HTTPS do POST em `autenticar`. Em `desafio`, indique a região visível dos controles de verificação, separada do campo de senha. Se o desafio exigir um POST, configure `confirmarDesafio` com o endereço HTTPS exato, no mesmo domínio. A confirmação exige um clique ou Enter da pessoa na Tela, em documento separado do formulário que recebeu a senha. A Tela recorta essa região e interpreta os toques dentro dela. O cofre também vincula a credencial à origem HTTPS confirmada pelo dono. Alterar o domínio exige nova confirmação no cadastro. Um perfil ilustrativo para um sistema com formulário convencional segue abaixo.

```json
{
  "entrada": "https://sistema.example/entrar",
  "inicio": "https://sistema.example/inicio",
  "usuario": "#usuario",
  "senha": "input[type=password]",
  "enviar": "button[type=submit]",
  "recusado": "[data-login=recusado]",
  "desafio": "[data-login=segundo-fator], [data-login=captcha]",
  "autenticado": "[data-conta=conectada]",
  "verificacao": "/api/minha-conta",
  "origensRecursos": []
}
```

`entrada` e `inicio` têm a mesma origem. `origensRecursos` admite origens HTTPS exatas para recursos auxiliares do provedor, como imagens do serviço. `verificacao` é o caminho da consulta que devolve 401 quando a sessão expira. `caminhosRecusa` permite listar outros caminhos da mesma origem em que o provedor apresenta o marcador de senha recusada durante a autenticação. Logins federados que exigem navegação principal em várias origens precisam de adaptação específica.

O robô abre um Chromium em um container efêmero e exclusivo do par agente/serviço, com a imagem privativa construída junto ao DG Claw e namespaces de usuário do Podman. A construção oficial produz a imagem local privativa do intermediário. Se ela estiver ausente, use `dgclaw imagem construir` e confira `dgclaw imagem status`. O Podman executado pelo root exige faixas livres reservadas a `containers` em `/etc/subuid` e `/etc/subgid` para o isolamento automático. O instalador preserva as faixas já configuradas e reserva um bloco livre a partir de 100000 quando falta a faixa. Cada navegador usa 65.536 IDs de cada tipo. Consulte as condições de `--userns=auto` na [documentação do Podman](https://docs.podman.io/en/stable/markdown/podman-run.1.html). Cada agente pode abrir um navegador por vez. O limite total considera a memória e a CPU do servidor.

No Ubuntu, o instalador aceita a fonte de IDs local (`subid: files` ou o padrão do sistema). Se houver `/etc/nsswitch.conf`, ele precisa ser um arquivo regular. O diretório e os cadastros precisam pertencer ao administrador e permitir escrita apenas pelo dono. As tabelas de IDs também precisam ter um único link: gravar em uma tabela compartilhada por hard link alteraria sua cópia. Se outro processo estiver atualizando o cadastro, aguarde e repita a instalação.

O navegador dispõe apenas da rede de loopback. Um socket Unix exclusivo permite conexões HTTPS para as origens exatas do perfil da instalação. A resolução de nomes usa o host. O agente opera a página autenticada pela própria caixa do DG Claw. A senha entra pelo stdin privado do robô. Senha, perfil de navegador e cookies permanecem fora da casa do agente.

O robô vê o retorno ao formulário ou o 401 da consulta configurada e abre uma sessão nova. Na recusa explícita, aguarda a correção da senha. Se o sistema receber o formulário e a confirmação ficar inconclusiva, o robô pausa para evitar bloqueio da conta. O dono confere o perfil e guarda o login novamente para retomar. CAPTCHA e segundo fator abrem **Tela de verificação** em Recursos da empresa. A Tela exige que o desafio abra em um documento separado do formulário que recebeu a senha. Se o serviço só oferece verificação dentro desse mesmo formulário, a captura é recusada. A pessoa toca no desafio ou digita o código. A próxima leitura do agente recebe a página autenticada. O navegador é encerrado depois de 30 minutos sem uso. Ao usar o serviço novamente o agente abre outra sessão automaticamente.

## API

O cookie do dono autoriza a administração. O Admin do servidor também pode consultar e alterar o catálogo pelo socket Unix privado `/var/lib/dgclaw/web/admin.sock` nas rotas `/api/v1/empresa` e `/api/v1/empresa/skill`. Em uma importação, um programa local lê as credenciais na origem e envia o JSON pelo socket. Assim o valor fica fora da conversa e da linha de comando. As mutações no navegador exigem a origem do painel. As respostas de administração do cofre contêm apenas os nomes e estados.

| Método e rota | Operação |
| --- | --- |
| GET /api/v1/empresa | Nomes, histórico das skills, papéis, agentes, permissões e pendências |
| GET /api/v1/empresa/skill?id=ID&versao=UUID | Arquivos de texto de uma versão. Sem `versao`, lê a atual |
| POST /api/v1/empresa | Uma das ações abaixo |
| GET /api/v1/empresa/desafios | Desafios ativos que precisam do dono |
| POST /api/v1/empresa/tela | `slug`, `id`, `desafio` vigente, `captura` da imagem para interagir e ação humana `ver`, `clicar` (x, y), `digitar` (texto) ou `enter` |
| GET /api/v1/empresa/docs.md | Este contrato |
| POST /api/v1/sessao-empresa | Pela caixa do agente. Requer concessão do login `id`. Ações `estado`, `ler`, `clicar` (nome do botão), `abrir-link` (nome), `preencher` (nome e texto), `fechar` |

O corpo de POST da empresa tem `acao` e os campos correspondentes. Envie chaves, usuários e senhas por HTTPS no corpo do pedido. Exclua-os de logs e históricos.

| Ação | Campos |
| --- | --- |
| chave / revogar-chave | `nome` e, para guardar, `valor` |
| revogar-login | `id`. Exclui a credencial e retira as concessões diretas e por papel |
| login | `id`, `origem` HTTPS aprovada (exigida para ativar o serviço), `usuario`, `senha`, `invalida` |
| skill | `id`, `base` (versão aberta ou null), `arquivos` (caminho relativo para texto, incluindo SKILL.md), `executaveis` (lista opcional de caminhos do pacote) |
| restaurar | `id`, `base`, `versao` |
| papel | `id`, `base` (revisão aberta ou null) e as listas completas `chaves`, `skills`, `logins`, `pessoais` |
| agente | `base` (revisão do vínculo aberto ou null), `slug`, `instancia` vinda da consulta, `papeis` e as quatro listas completas |
| aplicar | Repete as aplicações pendentes |

Exemplo para o agente consultar a sessão autorizada de um sistema chamado agenda:

```sh
dgclaw-api POST /api/v1/sessao-empresa '{"id":"agenda","acao":"estado"}'
```

## Cópia de segurança

O backup de dados inclui o catálogo, as versões e a mestra do motor AES local. Quando o cofre usar `systemd-creds`, a recuperação em outra VPS também exige a chave do host em `/var/lib/systemd/credential.secret`. Guarde uma cópia protegida e separada antes de trocar de servidor. Restrinja o acesso ao backup integral. Ele contém as projeções de ambiente dos agentes e, no motor local, a chave mestra. A restauração exige que a identidade de cada concessão corresponda à casa que receberá os recursos.

Ao restaurar em outro servidor com um diretório do Web personalizado, prepare primeiro o mesmo caminho e os links da instalação de origem, sob controle do administrador. A restauração confere o destino do manifesto, mantém o Web parado ao copiar e recupera os arquivos anteriores se a extração falhar. Uma concessão sem agente no registro do backup só é descartada automaticamente quando também não há registro, casa ou container correspondente no destino. O backup anterior e os arquivos de recuperação ficam na pasta privada de backups, sujeitos à retenção da instalação.

No perfil de login, cadastre o destino HTTPS exato do envio do formulário. Durante o envio, o robô aceita POST para esse destino e bloqueia GET e HEAD com parâmetros no documento que ainda contém as credenciais. Após a resposta ao POST autorizado, o destino indicado pelo provedor e as páginas seguintes podem carregar recursos com parâmetros. Se o serviço mudar o endereço de autenticação, confira o perfil e repita a validação. O diretório de dados e seus ancestrais precisam permitir escrita somente ao administrador. O identificador gerado da imagem fica em `/var/lib/dgclaw-imagens` e é atualizado quando a imagem é reconstruída.

A restauração substitui os perfis de login pelo conjunto arquivado. Se houver falha, o processo repõe o conjunto anterior. As reservas temporárias ficam no mesmo sistema de arquivos dos originais, em pastas privadas, e o backup lista seus caminhos em `originais-locais`. Se a recuperação for incompleta, elas ficam disponíveis para inspeção.

A configuração arquivada tem seus próprios hashes no manifesto. Antes de restaurar os recursos da empresa, o DG Claw confere a seção de hashes e os arquivos obrigatórios. Um arquivo de configuração que veio somente de uma tentativa recusada fica na reserva de recuperação. A configuração anterior volta a ser usada antes da partida dos serviços.

Se um backup antigo tiver hashes divergentes, preserve o original e examine uma cópia em ambiente isolado antes de recuperar arquivos. A opção `--mesmo-assim` continua destinada às diferenças de versão e cadastro. No login por JavaScript, o documento que recebeu a senha não pode iniciar GET com parâmetros enquanto a autenticação está pendente. A nova aba de confirmação do perfil pode carregar esses recursos.

Na restauração de dados, o DG Claw confere o manifesto antes de alterar a instalação. Os novos backups registram também o SHA-256 de cada pacote completo. Para backups anteriores, a conferência usa os arquivos individuais registrados no manifesto.

O desafio suportado usa seletores CSS, controles no documento principal e um formulário HTML UTF-8 do tipo `application/x-www-form-urlencoded` enviado pelo botão de confirmação ou por Enter. O intermediário confere o destino, o tipo e os bytes do formulário confirmado antes de enviá-lo. Quando o controle muda, a Tela precisa exibir uma nova captura. Quadros de terceiros e confirmação automática no último dígito exigem outro fluxo de verificação do provedor.

No perfil, `desafio` deve abranger os controles do formulário de confirmação. Se o provedor exigir campos ocultos, inclua os nomes em `camposOcultosDesafio`. A Tela confere os valores desses campos em memória e solicita outra captura se o texto visível ou os controles mudarem.

Para confirmar pela Tela, posicione os controles nativos dentro da região fotografada. Campos cobertos, ocultos por CSS ou fora da janela precisam de ajuste no perfil do sistema. Uma alteração no grupo de opções pede uma nova captura.

A confirmação requer a mesma imagem do desafio no momento de clicar ou pressionar Enter. Se o provedor mudar a imagem, atualize a captura antes de confirmar. O perfil aceita formulários que abrem na própria janela.

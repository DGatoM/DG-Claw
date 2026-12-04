# Equipe

A **Equipe** é a lista das pessoas da empresa que usam o DG Claw. Cada pessoa tem o próprio agente, com login próprio (como colaboradora) e o plano de IA dela (Claude ou ChatGPT). Cada função (atendimento, financeiro, gestão...) pede integrações diferentes, e a tela mostra, pessoa por pessoa, o que já está conectado e o que ainda falta.

Este documento tem duas partes: a primeira é para o dono do DG Claw ou para quem cuida da tecnologia da empresa; a segunda, "API", é para o agente que opera o painel por você (o Admin, por exemplo). É a mesma fonte para as duas.

## Para o dono

### Funcionário novo, passo a passo

1. Abra o menu, grupo **Segurança**, e toque em **Equipe** (ou vá em `/equipe`).
2. Toque em **Nova pessoa** e preencha: nome, e-mail (será o login), função, motor de IA (o plano que a pessoa tem) e o agente. Se a pessoa ainda não tem agente, deixe "Criar um agente novo".
3. Na linha da pessoa, toque em **Pedir ao Admin**. A conversa do Admin abre com um pedido curto (o código da pessoa e o comando `dgclaw pessoa convidar`) e você só envia. O Admin cria o agente, convida a pessoa com login próprio, testa se o agente responde e ajuda a conectar cada integração. Nome, e-mail e senha não vão no pedido.
4. Volte à Equipe: a coluna **O que falta** diz o que ainda está pendente. Quando ela mostrar "Nada: está pronta(o) para trabalhar", é só passar o convite à pessoa. Se o servidor tem e-mail configurado, o convite já saiu por e-mail. Se não tem, o botão **Ver convite (aparece uma vez)** mostra o login e a senha temporária só para você, e depois some. O Admin nunca vê essa senha.

A tela nunca executa comando no servidor. Quem mexe no servidor é o Admin, e cada passo passa pela sua aprovação.

### O que cada coluna mostra

- **Estado**: Sem agente (ainda não criado), Falta entrar na conta de IA (o agente existe, mas a conta da pessoa não foi conectada), Precisa de você (o agente parou esperando uma resposta), Sem sinal (não consegui falar com o agente) ou Funcionando. Embaixo, se a pessoa já foi convidada e se já entrou no painel.
- **Integrações**: uma etiqueta por integração que a função da pessoa pede, mais as extras que você marcou. A palavra diz o estado: **Conectada**, **Atenção**, **Com defeito**, **Sem uso recente**, **Falta conectar** ou **Sem leitura**.
- **O que falta**: a lista do que impede a pessoa de trabalhar (criar o agente, convidar, conectar a conta de IA, conectar ou consertar cada integração, motor diferente do agente).

Atenção ao "Falta conectar": o DG Claw descobre as integrações pelo que o próprio agente registrou ao usar cada sistema. Uma integração que o agente nunca usou aparece como "Falta conectar", mesmo que a conta já esteja configurada. Depois do primeiro uso real ela passa a aparecer com o estado verdadeiro. "Sem leitura" quer dizer que não consegui ler o estado daquele agente (o motivo aparece ao tocar na etiqueta, no computador); não significa que esteja com defeito.

### Funções

Já vêm sete funções prontas (atendimento, comercial, financeiro, administrativo, gestão, marketing e outro), cada uma com as integrações que costuma pedir. Toque em **Editar funções** para mudar nomes, trocar as integrações de cada uma ou criar funções novas. Ao salvar, o DG Claw guarda uma cópia só da sua empresa. As funções de fábrica continuam intactas e a sua cópia nunca é apagada numa atualização. Uma função em uso por alguma pessoa não pode ser removida pela tela.

### Desligar

**Desligar** tira o login da pessoa na hora (revoga o acesso de colaboradora, pelo código do login guardado na pessoa, e derruba as sessões dela) e guarda a data. Se o DG Claw não conseguir confirmar que o login foi revogado, ele recusa e explica, em vez de dizer que deu certo. Se a pessoa conectou a conta de IA dela no agente, a confirmação avisa que a conta continua conectada. O registro não é apagado. O **agente dela continua existindo**, com a memória e os arquivos, para você não perder o trabalho; se quiser apagá-lo, peça ao Admin (`dgclaw agente remover <agente>`).

### Pelo terminal (o Admin usa)

```
sudo dgclaw pessoa convidar <id>
sudo dgclaw pessoa criar --nome "Maria Souza" --email maria@empresa.com --funcao atendimento --motor claude [--agente maria-souza]
sudo dgclaw pessoa listar [--json]
sudo dgclaw pessoa desligar <id-ou-email>
```

O `pessoa convidar` busca a pessoa no Web pelo código, reserva o nome curto do agente (ligado ao código dela), cria o agente, liga-o à pessoa, pede ao Web o convite de colaboradora, testa se o agente responde (quando o comando `dgclaw implantacao verificar` existe) e lista as integrações a conectar. O `pessoa criar` cadastra a pessoa primeiro (o limite de 200 é conferido aí, antes de qualquer container) e segue o mesmo caminho. Os dois rodam sob uma trava, para nunca haver dois provisionamentos ao mesmo tempo, e **não imprimem senha**: nem a do convite, nem a da Tela do agente. Se já existir agente, container ou pasta com o nome curto reservado e eles não nasceram dessa reserva, o comando recusa em vez de reaproveitar.

## API

Só o dono, pelo painel (sessão do navegador) ou pelo socket do host (`<dados do Web>/admin.sock`, que só o root abre). Colaborador e a caixa dos agentes recebem **403** com o motivo. Todo POST, PUT e PATCH exige o cabeçalho `Origin` do próprio Web, como as outras rotas. Não existe escopo de chave de API para a Equipe: use a sessão do dono ou o socket.

### GET /api/v1/equipe

Lista as pessoas ativas (`?desligadas=1` inclui as desligadas), já com o estado calculado.

```json
{
  "ok": true,
  "pessoas": [{
    "id": "aB3dE5gH7jKl", "nome": "Maria Souza", "email": "maria@empresa.com",
    "funcao": "atendimento", "funcao_nome": "Atendimento",
    "agente": "maria-souza", "agente_nome": "Maria Souza",
    "motor": "claude", "motor_nome": "Claude (assinatura Claude)",
    "integracoes_extra": ["gmail"],
    "criado_em": 1790000000000, "atualizado_em": 1790000000000, "desligado_em": null,
    "estado": {"codigo": "ok", "texto": "Funcionando", "detalhe": null},
    "colaborador": {"convidado": true, "entrou": false, "estado": "aguardando_primeiro_acesso"},
    "integracoes": [{"id": "whatsapp", "nome": "WhatsApp", "origem": "funcao", "estado": "conectada", "texto": "Conectada", "detalhe": null}],
    "falta": ["A pessoa ainda não entrou no painel.", "Conectar CRM."]
  }],
  "funcoes": [{"id": "atendimento", "nome": "Atendimento", "descricao": "...", "integracoes": ["whatsapp", "crm", "agenda"]}],
  "funcoes_origem": "fabrica",
  "integracoes_catalogo": [{"id": "whatsapp", "nome": "WhatsApp"}],
  "agentes": [{"id": "maria-souza", "nome": "Maria Souza", "motor": "claude"}]
}
```

- `estado.codigo`: `sem_agente`, `sem_login` (agente sem conta de IA conectada), `ok`, `precisa_de_voce`, `sem_sinal` ou `desligada`.
- `integracoes[].estado`: `conectada` (verde), `atencao` (amarelo), `com_defeito` (vermelho), `sem_uso_recente`, `falta_conectar` (o agente nunca registrou uso, ou a pessoa não tem agente) ou `nao_medida` (o estado do agente não pôde ser lido; o motivo vai em `detalhe`). `nao_medida` nunca é tratado como conectada nem como falta.
- `integracoes[].origem`: `funcao` (vem da função) ou `extra` (marcada para a pessoa).
- As integrações são lidas pelo mesmo caminho blindado das integrações com defeito (ver `INTEGRACOES.md`).
- Se `equipe.json` estiver ilegível, ou tiver um registro inválido (pessoa sem `id`, função ou motor inválidos), a resposta é 500 com o registro a reparar, e o arquivo não é tocado: nada some em silêncio. O mesmo vale para `PUT /funcoes` quando a cópia da instalação tem um registro inválido.
- `vinculo`: `ok` ou `desatualizado` (o agente de hoje com aquele nome não é o que foi ligado à pessoa). `colaborador.convite_para_ver` diz se há convite para ver uma vez.

### POST /api/v1/equipe/pessoas

Corpo: `{"nome", "email", "funcao", "motor", "agente", "integracoes_extra"}`. Responde 201 com `{"ok": true, "pessoa": {...}}`.

- `nome`: até 80 caracteres, sem quebra de linha, `<`, `>`, crase, aspas duplas, `$` nem contrabarra.
- `email`: válido, até 254; único entre as pessoas ativas (409 se repetir).
- `funcao`: um id de `GET /api/v1/equipe/funcoes`.
- `motor`: `claude` ou `codex`.
- `agente`: opcional. O slug de um agente existente no registro (nunca o Admin); `null` ou ausente quando ainda não existe. Erros: 400 (formato), 404 (não existe).
- `integracoes_extra`: lista de ids (`^[a-z0-9][a-z0-9-]{0,31}$`), até 20.
- No máximo 200 pessoas ativas.

### PATCH /api/v1/equipe/pessoas/\<id\>

Mesmos campos do POST, todos opcionais: só muda o que vier. `"agente": null` desliga a pessoa do agente. Trocar o agente guarda a instância do novo; mandar o mesmo agente só refaz o vínculo com `"refazer_vinculo": true`. 404 se o id não existe, 409 se a pessoa já foi desligada ou o e-mail já é de outra.

### POST /api/v1/equipe/pessoas/\<id\>/desligar

Data o desligamento (`desligado_em`) e **revoga o acesso de colaborador** da pessoa, pelo `colaborador_id` guardado (ou, se a pessoa nunca foi convidada por aqui, pelo e-mail), dentro da mesma fila do convite. Se não der para confirmar a revogação (arquivo de colaboradores ilegível, ou o colaborador guardado não foi achado), responde 500 ou 409 com o motivo e **não desliga**. O agente não é apagado. Resposta: `{"ok": true, "pessoa": {...}, "colaborador_revogado": true, "avisos": [], "contas_de_ia": [], "agente_mantido": "..."}`. 409 se já estava desligada.

### GET /api/v1/equipe/pessoas/\<id\>

Devolve `{"ok": true, "pessoa": {...}, "funcao_nome": "...", "integracoes": [{"id", "nome"}]}`: a pessoa (com `agente`, `agente_instancia`, `agente_reservado` e `colaborador_id`) e as integrações dela (as da função e as extras). É o que o comando `dgclaw pessoa convidar` lê.

### POST /api/v1/equipe/pessoas/\<id\>/reservar-agente

Reserva, sob a fila de gravações, o nome curto do agente da pessoa (derivado do nome dela, com `-2`, `-3`... se já estiver em uso por outra pessoa, por uma reserva ou pelo registro de agentes). Repetir devolve a mesma reserva. Responde `{"ok": true, "pessoa": {...}}` com `agente_reservado`.

### POST /api/v1/equipe/pessoas/\<id\>/vincular-agente

Corpo: `{"agente": "<nome curto>"}`. Liga à pessoa o agente que nasceu da reserva (ou um agente que não é de ninguém) e guarda a instância dele. 409 se o agente já é de outra pessoa ou se não é o nome reservado.

### POST /api/v1/equipe/pessoas/\<id\>/convidar

Concede o acesso de colaborador, numa única operação que confere, dentro dela, que a pessoa está ativa e que o agente de hoje e a instância dele são os do vínculo (instância diferente: 409, "refaça o vínculo"). Guarda o `colaborador_id` na pessoa. Resposta, **sem senha**: `{"ok": true, "estado": "enviado_por_email" | "na_tela" | "ja_preparado"}` (em `na_tela` vem `email_motivo`). `ja_preparado` só quando o colaborador, o agente e a instância coincidem; qualquer outro conflito (e-mail de outro agente, por exemplo) é 409 e nada é alterado.

### GET /api/v1/equipe/pessoas/\<id\>/convite

Só pelo painel (sessão do navegador do dono), nunca pelo socket do host (403). Devolve `{"ok": true, "convite": {...}}` com o login e a senha temporária do convite que não saiu por e-mail, **uma única vez**: o convite fica só na memória do Web (some após uso, em 24 horas ou se o Web reiniciar; depois, use "Mandar convite de novo" na tela Colaboradores). 404 se não há convite guardado.

### GET /api/v1/equipe/pessoas/\<id\>/pedido-ao-admin

Devolve `{"ok": true, "texto": "..."}`: o texto para o Admin, só com o código da pessoa (conferido contra `^[A-Za-z0-9_-]{8,64}$`) e o comando fixo `sudo dgclaw pessoa convidar <id>`, mais a instrução de não pedir nem repetir senha. Nome, e-mail, função e integrações não entram no texto: o comando os busca pelo socket. A tela abre a conversa do Admin com esse texto, sem enviar.

### GET /api/v1/equipe/funcoes e PUT /api/v1/equipe/funcoes

GET devolve `{"ok": true, "origem": "instalacao" | "fabrica", "funcoes": [...], "aviso"?}`. A cópia da instalação (`<dados do Web>/equipe/funcoes.json`, modo 600) vence a de fábrica (`templates/implantacao/funcoes.json`). Se a cópia da instalação estiver ilegível, valem as de fábrica e vem `aviso`.

PUT substitui a lista da instalação: `{"funcoes": [{"id", "nome", "descricao", "integracoes"}]}`. De 1 a 50 funções, ids únicos (`^[a-z0-9][a-z0-9-]{0,31}$`), nome até 60 e descrição até 200 (mesmas restrições de caracteres do nome da pessoa), até 20 integrações por função. A função de fábrica nunca é sobrescrita e a da instalação nunca é apagada; um arquivo ilegível nunca é sobrescrito (500 com o motivo).

### GET /api/v1/equipe/docs.md

Este documento.

### Onde ficam os dados

`<dados do Web>/equipe/equipe.json` (modo 600, gravação atômica, uma gravação por vez). Desligar é datar: o registro permanece.

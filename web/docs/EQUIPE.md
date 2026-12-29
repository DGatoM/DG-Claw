# Equipe

A **Equipe** é a lista das pessoas da empresa que usam o DG Claw. Cada pessoa tem o próprio agente, com login próprio (como colaboradora) e o plano de IA dela (Claude ou ChatGPT). Cada função (atendimento, financeiro, gestão...) pede integrações diferentes, e a tela mostra, pessoa por pessoa, o que já está conectado e o que ainda falta.

Este documento tem duas partes: a primeira é para o dono do DG Claw ou para quem cuida da tecnologia da empresa; a segunda, "API", é para o agente que opera o painel por você (o Admin, por exemplo). É a mesma fonte para as duas.

## Para o dono

### Funcionário novo, passo a passo

1. Abra o menu, grupo **Segurança**, e toque em **Equipe** (ou vá em `/equipe`).
2. Toque em **Nova pessoa** e preencha: nome, e-mail (será o login), função, motor de IA (o plano que a pessoa tem) e o agente. Se a pessoa ainda não tem agente, deixe "Criar um agente novo".
3. Para criar o agente da pessoa, fale com o Admin como de costume.
4. Quando o agente existir, toque em **Editar** na linha da pessoa e escolha o agente. A Equipe guarda o nome curto e a instância dele.
5. O login da pessoa se cria na tela **Colaboradores** (a Equipe não cria login nem convite). Depois volte à Equipe: a coluna **O que falta** diz o que ainda está pendente.

A tela nunca executa comando no servidor. Quem mexe no servidor é o Admin, e cada passo passa pela sua aprovação.

### O que cada coluna mostra

- **Estado**: Sem agente (ainda não criado), Falta entrar na conta de IA (o agente existe, mas a conta da pessoa não foi conectada), Precisa de você (o agente parou esperando uma resposta), Sem sinal (não consegui falar com o agente) ou Funcionando. Embaixo, se a pessoa já foi convidada e se o acesso vale hoje: já entrou, falta trocar a senha ou o convite venceu.
- **Integrações**: uma etiqueta por integração que a função da pessoa pede, mais as extras que você marcou. A palavra diz o estado: **Conectada**, **Atenção**, **Com defeito**, **Sem uso recente**, **Falta conectar** ou **Sem leitura**.
- **O que falta**: a lista do que impede a pessoa de trabalhar (criar o agente, convidar a pessoa na tela Colaboradores, conectar a conta de IA, conectar ou consertar cada integração, motor diferente do agente). Se outros colaboradores também têm acesso ao mesmo agente, a lista diz quantos são e manda conferir em **Colaboradores**.

Atenção ao "Falta conectar": o DG Claw descobre as integrações pelo que o próprio agente registrou ao usar cada sistema. Uma integração que o agente nunca usou aparece como "Falta conectar", mesmo que a conta já esteja configurada. Depois do primeiro uso real ela passa a aparecer com o estado verdadeiro. "Sem leitura" quer dizer que não consegui ler o estado daquele agente (o motivo aparece ao tocar na etiqueta, no computador); não significa que esteja com defeito.

### Funções

Já vêm sete funções prontas (atendimento, comercial, financeiro, administrativo, gestão, marketing e outro), cada uma com as integrações que costuma pedir. Toque em **Editar funções** para mudar nomes, trocar as integrações de cada uma ou criar funções novas. Ao salvar, o DG Claw guarda uma cópia só da sua empresa. As funções de fábrica continuam intactas e a sua cópia nunca é apagada numa atualização. Uma função em uso por alguma pessoa não pode ser removida, nem pela tela nem pela API. Se outro dono salvar as funções enquanto você edita, a tela avisa, mantém o que você digitou e oferece recarregar.

### Desligar

**Desligar** só guarda a data da saída. O DG Claw não revoga o login e não mexe na conta de IA, e a confirmação diz o que fazer:

- revogar o login da pessoa na tela **Colaboradores** e conferir lá;
- se ela também tem conta de **dono**, conferir com `sudo dgclaw dono listar` e revogar com `sudo dgclaw dono revogar <usuario>`, mantendo pelo menos um dono ativo;
- se ela conectou a conta de IA dela no agente (Claude ou ChatGPT), abrir **Conectar conta**, tocar em **Entrar com outra conta** no cartão do agente, entrar com a conta que vai ficar e conferir na página de login qual conta ficou conectada. O painel não tem botão para desconectar, só para trocar a conta;
- antes de passar o agente a outra pessoa, conferir as integrações dele e desconectar as contas pessoais de quem saiu. Se o histórico, os arquivos ou as credenciais precisarem ficar separados, pedir ao Admin um agente novo.

O registro e o agente não são apagados. Na lista de desligadas, a linha manda conferir o login em Colaboradores e a conta de dono, porque a Equipe não sabe se eles foram revogados.

### Vínculo com o agente

A pessoa guarda o nome curto e a **instância** do agente (a identidade dele, que muda se ele for removido e criado de novo com o mesmo nome). Um agente é de uma pessoa ativa só: cadastrar ou editar com um agente que já é de outra pessoa dá 409. Se a instância de hoje for diferente da guardada, a linha mostra "O vínculo ... é antigo", que passa a ser a única pendência sobre o agente: estado, integrações e convite só voltam a ser calculados depois da religação. A única forma de religar é o botão **Ligar ao agente atual**. Salvar a edição comum nunca religa.

### Pelo terminal (o Admin usa)

```
sudo dgclaw pessoa listar [--json]
sudo dgclaw pessoa desligar <id>
```

O cadastro é feito na tela. O `pessoa listar` mostra id, função, agente, motor, estado e quantidade de pendências, e o `pessoa desligar` data a saída. A saída desses comandos vai para a conversa do Admin, então traz só identificadores validados e textos fixos: nunca nome, e-mail, nome livre de função nem texto devolvido pelo servidor (os motivos de erro ficam na tela). O comando não cria agente nem login.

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
  "funcoes_revisao": "9f2c...",
  "integracoes_catalogo": [{"id": "whatsapp", "nome": "WhatsApp"}],
  "agentes": [{"id": "maria-souza", "nome": "Maria Souza", "motor": "claude", "instancia": "i:..."}]
}
```

- `estado.codigo`: `vinculo_antigo` (o agente de hoje não é o que foi ligado à pessoa; `colaborador` vem `null` e as integrações vêm como `nao_medida`), `sem_agente`, `sem_login` (agente sem conta de IA conectada), `ok`, `precisa_de_voce`, `sem_sinal` ou `desligada`.
- `integracoes[].estado`: `conectada` (verde), `atencao` (amarelo), `com_defeito` (vermelho), `sem_uso_recente`, `falta_conectar` (o agente nunca registrou uso, ou a pessoa não tem agente) ou `nao_medida` (o estado do agente não pôde ser lido; o motivo vai em `detalhe`). `nao_medida` nunca é tratado como conectada nem como falta.
- `integracoes[].origem`: `funcao` (vem da função) ou `extra` (marcada para a pessoa).
- As integrações são lidas pelo mesmo caminho blindado das integrações com defeito (ver `INTEGRACOES.md`).
- Se `equipe.json` estiver ilegível, ou tiver um registro inválido (pessoa sem `id`, função ou motor inválidos), a resposta é 500 com o número do registro a reparar, o id quando ele é válido e o campo, sem nome nem e-mail (inclusive dois registros com o mesmo `id`), e o arquivo não é tocado: nada some em silêncio. O mesmo vale para `PUT /funcoes` quando a cópia da instalação tem um registro inválido.
- `vinculo`: `ok` ou `desatualizado` (o agente de hoje com aquele nome não é o que foi ligado à pessoa). `instancia_atual` é a identidade do agente de hoje.
- `motor_agente`: o motor que o agente usa agora (`claude` ou `codex`), perguntado ao runner como na tela Conectar conta. `null` quando a consulta não está disponível, e então não há pendência de motor. Em `agentes[]`, `motor` segue a mesma regra, e `instancia` é a identidade do agente, a mesma de `instancia_atual`.
- `conta_agente`: a conta que o agente informa: `ok`, `sem_login` (não há conta conectada, e vira pendência), `chave_api` (o uso é cobrado numa chave de API e a pessoa está cadastrada com assinatura, o que vira pendência) ou `sem_leitura` (não deu para conferir, sem pendência).
- Cada consulta a um runner tem limite de 64 KiB e de 5 segundos no total. O agente que passar disso fica sem leitura (ou sem sinal, no estado) e os outros seguem.
- Pessoa cadastrada com o e-mail da conta principal de dono já revogada ganha uma pendência de acesso: o endereço continua reservado, e é preciso trocar o e-mail dela.
- `colaborador`: só conta o convite da instância de hoje. `estado` é `ativo`, `aguardando_primeiro_acesso` (falta trocar a senha temporária) ou `temporaria_vencida` (mandar o convite de novo); `entrou` é verdadeiro só no `ativo`.

### POST /api/v1/equipe/pessoas

Corpo: `{"nome", "email", "funcao", "motor", "agente", "instancia", "integracoes_extra"}`. Responde 201 com `{"ok": true, "pessoa": {...}}`.

- `nome`: até 80 caracteres, sem quebra de linha, `<`, `>`, crase, aspas duplas, `$` nem contrabarra.
- `email`: válido, até 254; único entre as pessoas ativas (409 se repetir).
- `funcao`: um id de `GET /api/v1/equipe/funcoes`.
- `motor`: `claude` ou `codex`.
- `agente`: opcional. O slug de um agente existente no registro (nunca o Admin, nunca um que já é de outra pessoa ativa: 409); `null` ou ausente quando ainda não existe. Erros: 400 (formato), 404 (não existe).
- `instancia`: opcional, o valor de `agentes[].instancia` do agente escolhido. Se ele mudou desde a leitura, a resposta é 409 e nada é gravado. A tela sempre manda.
- `integracoes_extra`: lista de ids (`^[a-z0-9][a-z0-9-]{0,31}$`), até 20.
- No máximo 200 pessoas ativas.

### PATCH /api/v1/equipe/pessoas/\<id\>

Mesmos campos do POST, todos opcionais: só muda o que vier. `"agente": null` desliga a pessoa do agente. Trocar o agente guarda a instância do novo (409 se ele já é de outra pessoa ativa); mandar o mesmo agente não muda nada, nem a instância. 404 se o id não existe, 409 se a pessoa já foi desligada ou o e-mail já é de outra.

### POST /api/v1/equipe/pessoas/\<id\>/desligar

Só data o desligamento (`desligado_em`). Não revoga login, não apaga agente e não mexe em conta de IA. Resposta: `{"ok": true, "pessoa": {...}, "orientacao": ["...revogue o login desta pessoa na tela Colaboradores...", "...confira a conta de dono...", "...troque a conta de IA em Conectar conta...", "...desconecte as contas pessoais das integrações..."]}`. 409 se já estava desligada. Na lista, a pessoa desligada vem com `colaborador: null`, `falta: null` e o aviso fixo em `estado.detalhe`.

### POST /api/v1/equipe/pessoas/\<id\>/religar-agente

A ação explícita "Ligar ao agente atual": guarda na pessoa a instância que hoje tem o nome curto do agente dela (recusa se o agente já é de outra pessoa ativa). Corpo: `{"agente", "instancia"}`, com o `agente` e o `instancia_atual` que vieram em `GET /api/v1/equipe` e foram conferidos; sem eles é 400, e se o agente ou a instância mudou desde então é **409**, sem gravar. É a única forma de religar um vínculo antigo. Resposta: `{"ok": true, "pessoa": {...}}`.

### GET /api/v1/equipe/funcoes e PUT /api/v1/equipe/funcoes

GET devolve `{"ok": true, "origem": "instalacao" | "fabrica", "funcoes": [...], "revisao", "aviso"?}`. A cópia da instalação (`<dados do Web>/equipe/funcoes.json`, modo 600) vence a de fábrica (`templates/implantacao/funcoes.json`). Se a cópia da instalação estiver ilegível, valem as de fábrica e vem `aviso`.

PUT que remova uma função usada por uma pessoa ativa recebe **409**, sem gravar nada. PUT substitui a lista da instalação: `{"funcoes": [{"id", "nome", "descricao", "integracoes"}], "revisao"}`, com a `revisao` que veio no GET (sem ela é 400). Se o catálogo mudou desde então, a resposta é **409** com `"codigo": "catalogo_mudou"`, sem gravar. De 1 a 50 funções, ids únicos (`^[a-z0-9][a-z0-9-]{0,31}$`), nome até 60 e descrição até 200 (mesmas restrições de caracteres do nome da pessoa), até 20 integrações por função. A função de fábrica nunca é sobrescrita e a da instalação nunca é apagada; um arquivo ilegível nunca é sobrescrito (500 com o motivo).

### GET /api/v1/equipe/docs.md

Este documento.

### Onde ficam os dados

`<dados do Web>/equipe/equipe.json` (modo 600, gravação atômica, uma gravação por vez). Desligar é datar: o registro permanece. A pasta `equipe/` entra no `dgclaw backup`, inclusive quando `DGCLAW_WEB_DATA` aponta para outro volume. Na restauração ela é substituída inteira pela do backup, como `empresa/` e `donos.json`. Um backup sem `equipe/` (feito antes de a Equipe existir) deixa a instalação sem Equipe: a atual não é apagada, fica no backup `antes-de-restaurar` que o comando cria e volta com `sudo dgclaw restaurar <essa pasta>`. O log do Web registra cada operação com o id da pessoa, a ação e o resultado.

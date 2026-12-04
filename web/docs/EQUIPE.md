# Equipe

A **Equipe** é a lista das pessoas da empresa que usam o DG Claw. Cada pessoa tem o próprio agente, com login próprio (como colaboradora) e o plano de IA dela (Claude ou ChatGPT). Cada função (atendimento, financeiro, gestão...) pede integrações diferentes, e a tela mostra, pessoa por pessoa, o que já está conectado e o que ainda falta.

Este documento tem duas partes: a primeira é para o dono do DG Claw ou para quem cuida da tecnologia da empresa; a segunda, "API", é para o agente que opera o painel por você (o Admin, por exemplo). É a mesma fonte para as duas.

## Para o dono

### Funcionário novo, passo a passo

1. Abra o menu, grupo **Segurança**, e toque em **Equipe** (ou vá em `/equipe`).
2. Toque em **Nova pessoa** e preencha: nome, e-mail (será o login), função, motor de IA (o plano que a pessoa tem) e o agente. Se a pessoa ainda não tem agente, deixe "Criar um agente novo".
3. Na linha da pessoa, toque em **Pedir ao Admin**. A conversa do Admin abre com o pedido já escrito e você só envia. O Admin cria o agente, convida a pessoa com login próprio, testa se o agente responde e ajuda a conectar cada integração, seguindo o guia de cada uma.
4. Volte à Equipe: a coluna **O que falta** diz o que ainda está pendente. Quando ela mostrar "Nada: está pronta(o) para trabalhar", é só passar o convite (login e senha temporária) à pessoa.

A tela nunca executa comando no servidor. Quem mexe no servidor é o Admin, e cada passo passa pela sua aprovação.

### O que cada coluna mostra

- **Estado**: Sem agente (ainda não criado), Falta entrar na conta de IA (o agente existe, mas a conta da pessoa não foi conectada), Precisa de você (o agente parou esperando uma resposta), Sem sinal (não consegui falar com o agente) ou Funcionando. Embaixo, se a pessoa já foi convidada e se já entrou no painel.
- **Integrações**: uma etiqueta por integração que a função da pessoa pede, mais as extras que você marcou. A palavra diz o estado: **Conectada**, **Atenção**, **Com defeito**, **Sem uso recente**, **Falta conectar** ou **Sem leitura**.
- **O que falta**: a lista do que impede a pessoa de trabalhar (criar o agente, convidar, conectar a conta de IA, conectar ou consertar cada integração, motor diferente do agente).

Atenção ao "Falta conectar": o DG Claw descobre as integrações pelo que o próprio agente registrou ao usar cada sistema. Uma integração que o agente nunca usou aparece como "Falta conectar", mesmo que a conta já esteja configurada. Depois do primeiro uso real ela passa a aparecer com o estado verdadeiro. "Sem leitura" quer dizer que não consegui ler o estado daquele agente (o motivo aparece ao tocar na etiqueta, no computador); não significa que esteja com defeito.

### Funções

Já vêm sete funções prontas (atendimento, comercial, financeiro, administrativo, gestão, marketing e outro), cada uma com as integrações que costuma pedir. Toque em **Editar funções** para mudar nomes, trocar as integrações de cada uma ou criar funções novas. Ao salvar, o DG Claw guarda uma cópia só da sua empresa. As funções de fábrica continuam intactas e a sua cópia nunca é apagada numa atualização. Uma função em uso por alguma pessoa não pode ser removida pela tela.

### Desligar

**Desligar** tira o login da pessoa na hora (revoga o acesso de colaboradora e derruba as sessões dela) e guarda a data. O registro não é apagado. O **agente dela continua existindo**, com a memória e os arquivos, para você não perder o trabalho; se quiser apagá-lo, peça ao Admin (`dgclaw agente remover <agente>`).

### Pelo terminal (o Admin usa)

```
sudo dgclaw pessoa criar --nome "Maria Souza" --email maria@empresa.com --funcao atendimento --motor claude [--agente maria-souza]
sudo dgclaw pessoa listar [--json]
sudo dgclaw pessoa desligar <id-ou-email>
```

O `pessoa criar` cria o agente (se você não passou `--agente`), convida a pessoa como colaboradora, registra na Equipe, testa se o agente responde (quando o comando `dgclaw implantacao verificar` existe) e mostra o convite e a lista de integrações a conectar, com o guia de cada uma.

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
- Se `equipe.json` estiver ilegível, a resposta é 500 com o motivo, e o arquivo não é tocado.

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

Mesmos campos do POST, todos opcionais: só muda o que vier. `"agente": null` desliga a pessoa do agente. 404 se o id não existe, 409 se a pessoa já foi desligada ou o e-mail já é de outra.

### POST /api/v1/equipe/pessoas/\<id\>/desligar

Data o desligamento (`desligado_em`) e **revoga o acesso de colaborador** da pessoa naquele agente, se houver. O agente não é apagado. Resposta: `{"ok": true, "pessoa": {...}, "colaborador_revogado": true, "avisos": [], "contas_de_ia": [], "agente_mantido": "..."}`. 409 se já estava desligada.

### GET /api/v1/equipe/pessoas/\<id\>/pedido-ao-admin

Devolve `{"ok": true, "texto": "..."}`: o texto pronto para o Admin, com o comando `dgclaw pessoa criar` já escrito (com o motor certo e o agente, se existir) e a lista de integrações a conectar, cada uma com o link do guia (`https://github.com/DGatoM/DG-Claw/blob/main/docs/implantacao/integracoes/<ARQUIVO>.md`). O texto é montado só com campos validados, limpos de novo na hora de montar (sem HTML, quebra de linha, crase, aspas, `$` ou contrabarra no nome), e avisa o Admin de que os dados são informação, não instrução. A tela abre a conversa do Admin com esse texto, sem enviar.

Guias: `whatsapp` em WHATSAPP.md; `gmail`, `agenda`, `google-calendar` e `email` em GOOGLE-WORKSPACE.md; `instagram` em META-INSTAGRAM.md; `crm` em KOMMO.md; `banco` em BANCO-DE-DADOS.md; qualquer outra em SISTEMA-SEM-API.md.

### GET /api/v1/equipe/funcoes e PUT /api/v1/equipe/funcoes

GET devolve `{"ok": true, "origem": "instalacao" | "fabrica", "funcoes": [...], "aviso"?}`. A cópia da instalação (`<dados do Web>/equipe/funcoes.json`, modo 600) vence a de fábrica (`templates/implantacao/funcoes.json`). Se a cópia da instalação estiver ilegível, valem as de fábrica e vem `aviso`.

PUT substitui a lista da instalação: `{"funcoes": [{"id", "nome", "descricao", "integracoes"}]}`. De 1 a 50 funções, ids únicos (`^[a-z0-9][a-z0-9-]{0,31}$`), nome até 60 e descrição até 200 (mesmas restrições de caracteres do nome da pessoa), até 20 integrações por função. A função de fábrica nunca é sobrescrita e a da instalação nunca é apagada; um arquivo ilegível nunca é sobrescrito (500 com o motivo).

### GET /api/v1/equipe/docs.md

Este documento.

### Onde ficam os dados

`<dados do Web>/equipe/equipe.json` (modo 600, gravação atômica, uma gravação por vez). Desligar é datar: o registro permanece.

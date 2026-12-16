# Guias de integração

Um guia por sistema, para o cliente conectar ao agente. Cada guia tem o mesmo formato: para que serve, o que o agente
faz, **Caminho A** (você faz sozinho), **Caminho B** (a extensão do Claude no navegador), **último recurso** (login pela
Tela), validade da chave e como conferir. O roteiro completo da implantação está em
[IMPLANTACAO.md](../../IMPLANTACAO.md).

## Os guias

| Sistema | Guia | O que entra no cofre |
| --- | --- | --- |
| WhatsApp (ponte própria ou Z-API) | [WHATSAPP.md](WHATSAPP.md) | Ponte: nada. Z-API: `ZAPI_INSTANCE`, `ZAPI_TOKEN`, `ZAPI_CLIENT_TOKEN` |
| Gmail, Drive e Agenda | [GOOGLE-WORKSPACE.md](GOOGLE-WORKSPACE.md) | Nada (autorização pelo claude.ai) |
| Instagram e Facebook | [META-INSTAGRAM.md](META-INSTAGRAM.md) | `INSTAGRAM_TOKEN`, `INSTAGRAM_ACCOUNT_ID` |
| Kommo (CRM) | [KOMMO.md](KOMMO.md) | `KOMMO_TOKEN`, `KOMMO_URL` |
| Omie (ERP e financeiro) | [OMIE.md](OMIE.md) | `OMIE_APP_KEY`, `OMIE_APP_SECRET` |
| Banco de dados | [BANCO-DE-DADOS.md](BANCO-DE-DADOS.md) | `BANCO_URL`, `BANCO_USER`, `BANCO_PASSWORD` |
| Sistema do setor, com ou sem API | [SISTEMA-SEM-API.md](SISTEMA-SEM-API.md) | `SISTEMA_API_KEY`, `SISTEMA_URL` (ou nada, sem API) |

## Como escolher o caminho

1. **Caminho A**, se você tem perfil de administrador e consegue seguir os passos. É o mais direto.
2. **Caminho B**, se não achou o menu, se o sistema muda os menus com frequência, ou se prefere ser guiado. A extensão
   do Claude no navegador acha o menu e para antes de gerar a chave; quem gera é você, numa outra aba. O prompt proíbe apagar, editar,
   mudar configurações, aceitar termos, enviar mensagens e instalar coisas. Ver [PROMPT-EXTENSAO.md](../PROMPT-EXTENSAO.md).
3. **Último recurso**, se o sistema não gera chave ou só tem usuário e senha: você faz o login pela **Tela** do
   agente, com a equipe acompanhando. Exceções: o Gmail pela Tela não vale para implantação de leitura, porque a trava
   de envio só existe no conector (ver [GOOGLE-WORKSPACE.md](GOOGLE-WORKSPACE.md)), e o Instagram de leitura nunca
   usa login pela Tela, porque a sessão logada pode publicar.

## Regras que valem para todos os guias

- **A credencial entra só pela caixa do cofre na conversa.** Nunca como texto no chat, no e-mail ou num grupo. Se
  escapar, **revogue e gere outra**.
- **Nome da chave.** O cofre só aceita nome em letras maiúsculas, números e sublinhado, começando por letra, e
  terminando num sufixo de credencial (`_API_KEY`, `_TOKEN`, `_SECRET`, `_KEY`, `_PASSWORD`, `_ID`, `_URL`,
  `_ACCOUNT` e parecidos). Nome fora do padrão é recusado com o motivo.
- **Valor da chave.** Só caracteres imprimíveis de ASCII, e **nunca a aspa simples**. Se a senha tem aspa simples,
  troque a senha.
- **Menor permissão.** Leitura sempre que servir.
- **Anote a validade** de cada chave de API e quem renova. Chave vencida para a rotina sem aviso.
- Veja a explicação da caixa em [COFRE-NA-CONVERSA.md](../../COFRE-NA-CONVERSA.md).

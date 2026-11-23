# Guia do Codebit

Referência completa dos recursos. Para instalar e dar os primeiros passos, comece pelo [README](../README.md).

- [Conversas e agentes](#conversas-e-agentes)
  - [Projetos, tarefas e conversas sem projeto](#projetos-tarefas-e-conversas-sem-projeto)
  - [Modelos e esforço](#modelos-e-esforço)
  - [Trocar de agente](#trocar-de-agente)
  - [Devin CLI](#devin-cli)
  - [Antigravity CLI](#antigravity-cli)
  - [Modos de permissão](#modos-de-permissão)
  - [Plano no modo Planejar](#plano-no-modo-planejar)
  - [Fila de mensagens](#fila-de-mensagens)
  - [Comandos em segundo plano](#comandos-em-segundo-plano)
  - [Conflitos entre conversas](#conflitos-entre-conversas)
  - [Pensamentos do agente](#pensamentos-do-agente)
  - [Ocultar contexto, uso de contexto e cota](#ocultar-contexto-uso-de-contexto-e-cota)
- [Trabalho em paralelo](#trabalho-em-paralelo)
  - [Revisor opcional](#revisor-opcional)
  - [Modo Multitarefa](#modo-multitarefa)
  - [Prompts salvos](#prompts-salvos)
  - [Chat rápido](#chat-rápido)
- [Arquivos, imagens e links](#arquivos-imagens-e-links)
  - [Painel lateral](#painel-lateral)
  - [Links para arquivos locais](#links-para-arquivos-locais)
  - [Imagens mencionadas no chat](#imagens-mencionadas-no-chat)
  - [Geração de imagens](#geração-de-imagens)
- [Extensões e integrações](#extensões-e-integrações)
  - [Skills e comandos no chat](#skills-e-comandos-no-chat)
  - [Servidores MCP](#servidores-mcp)
  - [Diretrizes para os agentes](#diretrizes-para-os-agentes)
  - [Secrets](#secrets)
  - [Redes sociais](#redes-sociais)
  - [Discord](#discord)
  - [Voz local com Vosk](#voz-local-com-vosk)
- [Interface](#interface)
  - [Idioma](#idioma)
  - [Notificações](#notificações)
  - [Proteção contra repetição](#proteção-contra-repetição)
  - [Confirmação antes de apagar](#confirmação-antes-de-apagar)
- [O aplicativo](#o-aplicativo)
  - [Modo código](#modo-código)
  - [Executável portátil e atualizações](#executável-portátil-e-atualizações)
  - [Dados, segurança e privacidade](#dados-segurança-e-privacidade)
- [Desenvolvimento](#desenvolvimento)

## Conversas e agentes

### Chaves de API do Codex, Claude e Antigravity

Em **Configurações → Agentes**, cadastre a chave da OpenAI no cartão do Codex, a chave da Anthropic no cartão do Claude ou a chave da Gemini API no cartão do Antigravity. O CLI correspondente continua necessário. Cadastrar a chave não muda o acesso padrão: a assinatura é usada primeiro.

Na seleção **Agente e modelo** de cada conversa, a checkbox **Priorizar API** é salva separadamente para Codex, Claude e Antigravity. Desmarcada, usa a assinatura; quando o CLI informa que a cota esgotou e há chave cadastrada, a conversa mostra o cartão **Continuar pela API?** e espera a sua resposta. Marcada, usa a API desde o início, mesmo com cota na assinatura, sem perguntar. A API tem cobrança por consumo, separada da assinatura.

A pergunta existe porque o gasto pela API cresce com o tamanho da conversa: cada ação do agente relê o contexto inteiro. Aceitar continua a resposta pela API; recusar encerra a resposta com o erro de cota, sem gastar nada, e a próxima mensagem tenta a assinatura de novo.

O seletor mostra o último acesso usado e a conversa registra a troca por esgotamento. O Codebit retoma a sessão nativa com o mesmo modelo e contexto; se já houve trabalho parcial, instrui o agente a conferir os resultados antes de continuar, sem repetir ações concluídas. Erros comuns de rede, autenticação e capacidade não acionam a troca. Se a API também falhar, o erro é apresentado, sem alternância em ciclo. Sem chave, informa onde cadastrá-la.

Depois de aceitar, as novas mensagens desse agente usam a API sem perguntar de novo até o horário de renovação informado pelo CLI; sem esse horário, uma nova sessão tenta a assinatura novamente após cinco minutos. Com **Priorizar API** marcado, a API continua prioritária. Sessões com trabalho em andamento mantêm o acesso até terminar. O Revisor e o chat rápido usam a assinatura primeiro e fazem a mesma pergunta.

### Sub-agentes do CLI

O Claude Code e o Codex têm sub-agentes próprios: o agente abre um deles para uma busca ampla ou uma parte independente, em um contexto separado, e recebe só a conclusão. Isso mantém o contexto da conversa menor. As ações deles aparecem no chat como **Sub-agente do Claude** ou **Sub-agente do Codex**.

A checkbox **Sub-agentes do CLI**, em **Agente e modelo**, vem marcada. Desmarcada, o Codebit retira a ferramenta de delegação do Claude Code (`Agent`), desliga os sub-agentes do Codex, bloqueia `invoke_subagent` e `swarm` pelo hook do Antigravity e orienta o agente a fazer todo o trabalho na sessão principal. No Devin só a orientação se aplica, porque o CLI não tem uma chave para isso. O DeepSeek Harness fica sempre sem sub-agentes (veja [DeepSeek por API key](#deepseek-por-api-key)).

Esses são os sub-agentes de cada CLI, decididos pelo próprio agente. Os sub-agentes do Codebit, as profissões e a execução coordenada foram removidos e não voltaram (ADRs [0009](adr/0009-revisor-opcional.md) e [0010](adr/0010-subagentes-nativos.md)).

As chaves ficam cifradas em Secrets como `CODEX_API_KEY`, `CLAUDE_API_KEY` e `ANTIGRAVITY_API_KEY`, sem retornar à interface. Elas só são entregues ao processo do agente quando a API é escolhida. A chave do Claude é mapeada para `ANTHROPIC_API_KEY` e a do Antigravity para `GEMINI_API_KEY` apenas em modo API (nas sessões por assinatura, `GEMINI_API_KEY` fica vazia para preservar o login Google AI). `OPENAI_API_KEY` e `GEMINI_API_KEY` para geração de imagens ou scripts continuam separadas. **Remover chave de API** desabilita o uso daquela credencial nas próximas sessões. Consultar modelos não comprova saldo ou validade da chave.

O Codex recebe o provedor por processo via [env_key](https://developers.openai.com/codex/config-reference/); o Claude usa [autenticação por variável de ambiente](https://code.claude.com/docs/en/authentication).


### Projetos, tarefas e conversas sem projeto

- **Projeto:** uma pasta do disco, adicionada pelo **+** de **PROJETOS**. Antes do primeiro uso, confirme **Confiar no projeto**: os CLIs poderão carregar instruções, hooks e servidores MCP da pasta. Sem essa confirmação, agentes e terminal ficam desabilitados.
- **Tarefa:** uma conversa com um agente dentro de um projeto (**Nova tarefa**, `Ctrl+N`). Por padrão, trabalha na pasta original do projeto. Em projetos Git, **Criar worktree isolada** dá à tarefa uma worktree própria, a partir do commit atual; alterações ainda não commitadas ficam na pasta original.
- **Conversa sem projeto:** o **+** de **CONVERSAS**. Usa uma pasta própria do Codebit e não pede confirmação de confiança.

Conversas do mesmo projeto rodam ao mesmo tempo na mesma pasta, sem esperar a vez. Divida o trabalho para que não editem os mesmos arquivos, ou use uma worktree. Terminais e programas externos também podem alterar a pasta.

As conversas têm streaming, interrupção, anexos de até 20 MB (vídeos, até 100 MB; imagens também podem ser coladas no campo), busca e arquivamento. O histórico fica num banco SQLite local. Cada tarefa guarda o identificador da sessão nativa do CLI, então a próxima mensagem retoma a mesma sessão, inclusive depois de reiniciar o Codebit.

Arquivar preserva a conversa, os arquivos e as worktrees. Ao fechar o Codebit, as sessões e o trabalho em segundo plano terminam; essas tarefas reabrem como interrompidas. Se o CLI tiver removido a sessão, crie uma tarefa ou transfira o contexto com **Continuar com outro agente**.

### Modelos e esforço

O primeiro chip abaixo da mensagem escolhe **Agente**, **Modelo** e **Esforço**. As listas vêm da instalação selecionada e do acesso configurado nela, sem tabela fixa de modelos. O catálogo é consultado ao abrir o app, independente por agente, e não envia mensagem ao modelo. O botão ↻ dentro do chip atualiza a lista. Falhas de autenticação ou catálogo aparecem em **Configurações → Agentes**.

Escolha um modelo explícito para habilitar os esforços que ele anuncia:

- No Codex, **Padrão · Médio**, por exemplo, aplica o padrão anunciado pelo modelo.
- No Claude, **Padrão do CLI** usa a configuração nativa.
- Conversas salvas com `fable` reconhecem o Fable disponível no catálogo e seus esforços, incluindo **Muito alto** quando anunciado. Ao selecionar um alias de família do Claude ou enviar a próxima mensagem de uma conversa antiga, o Codebit salva o identificador completo anunciado pelo catálogo. A versão fica fixa: uma consulta posterior que só liste Fable 5.1 não substitui uma seleção de Fable 5.2.
- No Devin e no Antigravity, o esforço já faz parte da variante do modelo; o seletor de esforço fica vazio.
- **Padrão do CLI**, no seletor de modelo, mantém a escolha nativa de modelo e esforço.

Modelos manuais, ou sem capacidades anunciadas, continuam disponíveis, com esforço controlado pelo CLI. Um esforço incompatível é limpo ao trocar de modelo. Mudanças de modelo e esforço valem a partir da próxima mensagem e preservam a sessão da tarefa. O modelo padrão de cada agente fica em **Configurações → Agentes**.

Cada tarefa guarda o nome e as capacidades do modelo escolhido. Se ele deixar de aparecer no catálogo, o seletor o mantém como **salvo anteriormente**, sem afirmar que o acesso continua disponível; o CLI valida o acesso ao executar. Alternar entre agentes também preserva o modelo e o esforço escolhidos para cada um. **Padrão do CLI** continua seguindo a configuração nativa.

No Claude, recusas encerram o turno em vez de autorizar uma troca automática de modelo (`switchModelsOnFlag: false`). Se o processo informar outra versão no início ou durante a resposta principal, o Codebit interrompe com um erro que identifica os dois modelos e preserva a seleção. Modelos usados pelos subagentes não alteram o modelo principal. Os modos nativos **default** e **opusplan** mantêm seu comportamento dinâmico.

No Claude, `/compact` e `/context` são enviados diretamente ao CLI, sem acrescentar histórico de outros agentes ou referências de imagens. Eles funcionam mesmo quando o catálogo ou o esforço salvo não pôde ser verificado. O chat mostra o andamento da compactação e permite interrompê-la; esses comandos não iniciam a revisão automática de arquivos.

Integrações: [`model/list` e `turn/start` do Codex App Server](https://learn.chatgpt.com/docs/app-server) e [configuração de modelo e esforço do Claude Code](https://code.claude.com/docs/en/model-config).

### Trocar de agente

O seletor **Agente** troca o agente da tarefa sem sair da conversa. Cada agente retoma a própria sessão nativa. Na primeira mensagem depois da troca, o Codebit inclui o trecho da conversa que o novo agente ainda não viu, até cerca de 24 mil caracteres.

Ao clicar em **Continuar com outro agente**, no topo da tarefa, a IA da sessão de origem revisa o contexto da conversa e prepara um prompt de transferência com o objetivo, as decisões, o trabalho concluído e os próximos passos. A janela mostra o progresso e permite cancelar a geração. Quando o prompt estiver pronto, você pode editá-lo e escolher o novo agente. **Criar tarefa vinculada** abre uma tarefa ligada à original com esse prompt no campo de mensagem, pronto para enviar. A conversa original é preservada.

### Devin CLI

O Codebit usa o Devin CLI pelo protocolo ACP (`devin acp`). Ele encontra também a cópia instalada com o Devin Desktop, em `%LOCALAPPDATA%\Programs\Devin\resources\app\extensions\windsurf\devin\bin\devin.exe`. O Devin Desktop não precisa estar aberto; o login é o do próprio CLI (`devin auth status`).

O catálogo vem de `devin models list` e inclui, por exemplo, SWE-2 High/Medium/Max. No Devin, cada variante já define o nível de raciocínio, então o seletor de esforço fica desativado.

Limitação do Devin CLI 3000.10: ele inicia os servidores MCP enviados pelo Codebit, mas as ferramentas MCP dele só enxergam os servidores configurados no próprio Devin. Por isso, como agente principal, o Devin ainda não usa as ferramentas internas do Codebit (imagens e redes sociais). O **Gerar imagem** do chip de imagens continua funcionando.

### Antigravity CLI

O Codebit encontra o Antigravity CLI (`agy`, do Google) em `%LOCALAPPDATA%\agy\bin\agy.exe` ou no PATH. Para instalar, execute o instalador oficial no PowerShell:

```powershell
irm https://antigravity.google/cli/install.ps1 | iex
```

Para fazer login, abra `agy` no terminal e entre com a sua conta Google. O Codebit confere o acesso e monta o catálogo a partir de `agy models`, agrupando famílias multi-variante (como Gemini 4 Argon, Gemini 4 Hydrogen com `xhigh`, Gemini 3.8 Flash e Claude 5.5) com seletor próprio de **Esforço** e janela de contexto de 1M tokens. O nível da assinatura (por exemplo, **Google AI Ultra**) aparece no medidor de plano da barra de status.

A sessão mantém um processo persistente via protocolo ACP (`agy acp --gemini-dir …`), retomando conversas existentes com `session/load`, trocando de modo ao vivo com `session/set_mode` e cancelando turnos em andamento com `session/cancel` antes de encerrar a árvore de processos se necessário. Pensamentos do agente chegam em streaming, comandos e skills nativos aparecem ao digitar `/`, imagens anexadas são enviadas como blocos multimodais junto dos caminhos locais, e imagens geradas pelo sub-agente nativo `image-generator` do `agy` entram automaticamente na galeria da tarefa.

O Antigravity recebe `codebit_images`, `codebit_social`, `codebit_discord`, os servidores stdio e HTTP configurados para `antigravity` ou `both`, as diretrizes em `rules/AGENTS.md` e os hooks `PreToolUse` e `Stop` pelo plugin temporário `antigravity/<id>/config/plugins/codebit`. O perfil compartilha os dados do CLI e mantém a pasta da tarefa como diretório de trabalho. Ao retomar uma conversa antiga que ainda aponta para uma pasta interna removida, o Codebit recria esse caminho como um vínculo para a pasta da tarefa durante a sessão. O perfil é apagado quando a sessão fecha. O Codebit limpa as sobras do plugin ao iniciar.

O modo headless do `agy` não consegue perguntar ao usuário e nega comandos e MCP por conta própria. Por isso o Codebit usa `--dangerously-skip-permissions` e deixa a decisão com o hook, que consulta o bridge local antes das ferramentas controladas, conforme o modo abaixo. Se não alcançar o Codebit, a ferramenta é negada. Escrever na pasta do plugin é negado em todos os modos.

**Uso pela assinatura:** executar o binário oficial como processo filho usa o plano da própria conta, segundo uma resposta no fórum do Google. Essa informação não consta da documentação oficial.

### Modos de permissão

| Modo         | Codex                                                 | Claude              | Devin                                                       | Antigravity                                                                                   |
| ------------ | ----------------------------------------------------- | ------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **Planejar** | sandbox somente leitura                               | modo `plan`         | modo `plan`                                                 | `--mode plan`; escrita só na pasta do plano; comandos e ferramentas externas pedem aprovação  |
| **Executar** | `workspace-write`, com aprovações encaminhadas a você | modo `manual`       | `accept-edits`: edições aprovadas, comandos pedem aprovação | edições na tarefa seguem; comandos, ferramentas externas e edições fora dela pedem aprovação  |
| **Bypass**   | `approvalPolicy: never` com `danger-full-access`      | `bypassPermissions` | modo `bypass`                                               | ações seguem, com confirmação antes de apagar arquivos antigos ou descartar alterações do Git |

No **Antigravity**, o hook decide por ferramenta:

- **Planejar:** comandos de terminal, MCPs de outros servidores e ferramentas do navegador pedem aprovação; ferramentas do Codebit passam. Escrita só é permitida na pasta da conversa em `~/.gemini/antigravity-cli/brain/<id>/`, onde o agente grava o plano `.md`; em qualquer outro lugar, é negada.
- **Executar:** edições na pasta da tarefa seguem; fora dela, pedem aprovação. Comandos de terminal, MCPs de outros servidores e ferramentas do navegador pedem aprovação. Os pedidos de comandos que apagam arquivos mostram o alcance. Ferramentas do Codebit passam.
- **Bypass:** as ações seguem, mas comandos que apagam arquivos de antes da conversa ou descartam alterações não salvas no Git param para confirmação. A proibição de escrever na pasta do plugin continua valendo.

As aprovações, inclusive de ferramentas MCP, e as perguntas dos agentes aparecem na conversa. Os modos têm comportamentos diferentes em cada CLI: o Codebit não implementa um sandbox universal para ferramentas, MCPs ou terminal.

**Bypass** é o modo padrão das novas tarefas. O agente executa comandos e altera arquivos sem perguntar, e o botão fica laranja quando ativo. A confirmação antes de apagar continua valendo no Claude Code e no Antigravity. Para começar em Planejar ou Executar, mude em **Configurações → Comportamento → Modo das novas tarefas**. Use Bypass só em pastas em que você confia.

### Plano no modo Planejar

No modo **Planejar**, o plano proposto pelo agente abre na aba **Plano** do painel lateral como um documento Markdown formatado (títulos, listas, tabelas e código), com **Abrir .md**, **Mostrar na pasta** e **Copiar**.

- **Claude:** o plano chega pela ferramenta `ExitPlanMode`, e o arquivo é o `.md` que o próprio Claude grava. No chat fica um cartão curto com **Ver plano**, **Continuar planejando** e **Aprovar e executar**; os mesmos botões aparecem no painel enquanto o agente espera. Ao aprovar, a tarefa passa para o modo padrão das novas tarefas (Bypass, ou Executar se o padrão for Planejar), inclusive na sessão em andamento.
- **Codex e Devin:** a resposta final no modo Planejar é o plano, salvo em `plans/<tarefa>.md` na pasta de dados do Codebit. O item de plano nativo do Codex, quando existe, também vai para a aba.
- **Antigravity:** o `.md` gravado em `~/.gemini/antigravity-cli/brain/<id>/` é capturado e vai para a aba **Plano**. O hook nega edições fora da pasta do plano.

### Fila de mensagens

Enquanto o agente responde, o campo de mensagem continua livre. Enter, ou o botão de fila, adiciona a mensagem e os anexos à **Fila** da tarefa, acima do campo.

- Quando a resposta termina normalmente, o próximo item é enviado sozinho. Depois de uma falha ou interrupção, a fila espera você. Em projetos ainda não confiáveis, nada é enviado automaticamente.
- Cada item pode ser editado (Enter salva, Esc cancela), movido pelos botões ou arrastando, removido ou enviado na hora.
- **Enviar agora** manda direto quando o agente está parado. Durante uma resposta do Codex, a mensagem entra na resposta em andamento (`turn/steer`). No Claude, no Devin e no Antigravity, que respondem uma mensagem por vez, ela passa a ser a próxima.

A fila fica salva na tarefa.

### Comandos em segundo plano

Quando o turno termina com comandos ainda rodando, o Codebit não encerra o CLI, o que os interromperia. A conversa mostra quantos seguem em segundo plano, e a barra de status indica **Em segundo plano**. A próxima mensagem vai para a mesma sessão. O agente, a pasta, o modelo, o esforço e o modo ficam bloqueados até o trabalho terminar. **Interromper** encerra a sessão e tudo o que ela iniciou.

**Interromper** primeiro pede ao CLI que pare o turno, para o agente não seguir agindo, e só então fecha a sessão. Se o CLI não responder em 3 segundos, ou não sair sozinho depois de fechado, o Codebit encerra o processo junto com os comandos que ele iniciou.

- **Claude Code:** comandos com `run_in_background`. Quando terminam, o próprio Claude começa um turno para relatar o resultado.
- **Codex:** comandos que o turno deixou rodando, como um servidor de desenvolvimento. Como o Codex não retoma sozinho, a sessão fecha alguns segundos depois que tudo termina.
- **Devin:** o protocolo ACP não informa trabalho em segundo plano, então a sessão fecha ao fim do turno.
- **Antigravity:** comandos assíncronos (`run_command`), workflows (`run_workflow`), sub-agentes (`invoke_subagent`), agendamentos (`schedule`) e `swarm` mantêm o processo `agy acp` aberto em espera (`fullyIdle: false` no hook `Stop`); quando terminam, o próprio Antigravity desperta de forma reativa e entrega o resultado na conversa antes de encerrar a sessão.

### Conflitos entre conversas

Quando duas conversas na mesma pasta alteram o mesmo arquivo em execuções que se sobrepõem, as duas recebem um aviso com o nome do arquivo e da outra conversa. Conversas uma depois da outra não geram aviso, e worktrees nunca entram em conflito.

A detecção usa as ferramentas de edição de cada CLI: `fileChange` no Codex, `Edit`/`Write` no Claude, as edições do Devin, e `write_file`/`edit_file` no Antigravity. Alterações feitas por comandos de terminal (`sed`, scripts) não são detectadas.

### Pensamentos do agente

Entre as ações, o chat mostra o que o agente pensou, no resumo que o próprio CLI faz do raciocínio. Cada trecho vira uma linha **Pensamento** com o começo do texto, que abre com um clique. Enquanto chega, a linha aparece aberta, como **Pensando…**.

- **Claude Code:** a partir da versão 2.1.292, o Codebit pede o resumo com `--thinking-display summarized`. Sem isso, uma sessão não interativa manda o pensamento sem texto. Versões anteriores não aceitam a opção e seguem sem pensamentos. Nem todo trecho de raciocínio vem com texto.
- **Codex:** o Codebit pede o resumo a cada turno. Costuma vir um título curto por etapa; com esforço baixo, muitas vezes não há resumo.
- **Devin:** os pensamentos que ele já envia, em frases curtas.
- **Antigravity:** o `agy` não envia pensamentos; chegam só texto, etapas de ferramenta e uso.

Mostrar não gasta tokens a mais: o raciocínio acontece e conta na cota de qualquer forma. Os pensamentos ficam só na tela; não voltam para o agente nem entram na troca de agente ou nos cartões do Multitarefa.

**Ocultar pensamentos**, ao lado de **Ocultar contexto**, tira os pensamentos do chat. A escolha fica salva.

### Ocultar contexto, uso de contexto e cota

- **Ocultar contexto**, no topo da tarefa, tira do chat as execuções de ferramentas e as aprovações já respondidas, deixando só a conversa. Pedidos pendentes, erros e imagens continuam visíveis. A escolha fica salva.
- **Conversa parada com contexto grande:** em conversas do Claude com 200 mil tokens ou mais de contexto e sem atividade há mais de uma hora, um aviso aparece acima da mensagem. O Claude guarda o contexto em cache por cerca de uma hora; depois disso, a próxima mensagem relê tudo sem o desconto. Para gastar menos, envie `/compact` ou use **Continuar com outro agente**.
- **Uso de contexto**, na barra de status, mostra quanto da janela de contexto do modelo ainda está livre, com base no uso informado na última resposta. Codex e Claude informam o tamanho da janela junto com o uso; no Devin, ele vem do catálogo. No Antigravity, o uso é a soma dos tokens de entrada e saída da última chamada, informada por etapa; o tamanho da janela é desconhecido, então não há porcentagem de espaço livre. Trocar de agente ou de modelo limpa a leitura até a próxima resposta.
- **Do que o contexto é feito:** clique no medidor. No Claude Code, o Codebit lê a composição ao fim de cada resposta, sem chamar o modelo (`get_context_usage`), e a mostra numa barra em quatro partes:
  - **Instruções:** prompt de sistema, diretrizes, instruções do Codebit e arquivos de memória (`CLAUDE.md`).
  - **Ferramentas:** as do Claude Code e as dos servidores MCP, por servidor.
  - **Skills.**
  - **Conversa:** dividida entre o que as ferramentas devolveram (arquivos lidos, saídas de comandos), chamadas, respostas e mensagens.

  Cada parte abre nos itens mais pesados. O painel também mostra a reserva de compactação, o espaço livre e as ferramentas adiadas (fora do contexto até o agente buscá-las), e dá uma dica quando faz sentido: integrações demais, uma conversa que cresceu por leituras ou o limite chegando. Os números são do próprio Claude Code. O Codex, o Devin e o Antigravity informam só o total usado.

- **Cota**, na barra de status, mostra o maior uso entre as janelas do plano do agente. Clique para ver cada janela, o horário de renovação e o plano. A leitura vem do CLI, não gasta cota e é refeita a cada 2 minutos no máximo, ou pelo ↻.
  - **Codex:** `account/rateLimits/read` (janelas de 5 horas e semanal, créditos e plano).
  - **Claude:** o comando local `/usage` (sessão de 5 horas, semana e semana por modelo) e o `rate_limit_event` das respostas.
  - **Devin:** o plano de `devin auth status`. O Devin CLI não informa o saldo; use `/usage` no chat.
  - **Antigravity:** o `agy` não informa a cota fora do terminal; a nota orienta abrir `agy` e usar `/usage` lá.

## Trabalho em paralelo

### Revisor opcional

No botão **Revisor**, abaixo da mensagem, escolha agente, modelo, esforço e critérios adicionais. Sem nada configurado, a sugestão é um agente de outro fornecedor (Codex para uma conversa do Claude e vice-versa), com o modelo padrão dele: o mesmo modelo tende a aprovar o que ele próprio escreveu.

Com **Revisar ao concluir a execução**, o Codebit realiza uma única revisão independente ao fim de cada entrega que alterou arquivos, fora do modo Planejar. Uma resposta que não mudou nada, como uma pergunta, não é revisada sozinha; **Revisar entrega** continua disponível.

O Revisor recebe o pedido, a entrega, o contexto recente e o que o turno alterou:

- **Em pasta Git:** a lista de arquivos e o diff do turno. O Codebit compara a pasta antes e depois do turno, então o diff traz só o que o agente fez, mesmo quando já havia alterações sem commit, e inclui o que foi alterado por comandos. Arquivos ignorados pelo Git ficam de fora. A comparação usa um índice e uma pasta de objetos próprios, na pasta de dados do Codebit: não mexe no índice nem deixa objetos no repositório. O envio da mensagem espera essa leitura da pasta, que costuma levar menos de um segundo.
- **Fora do Git:** os arquivos que as ferramentas de edição do agente informaram. Alterações feitas só por comandos não aparecem, e nesse caso a revisão automática não dispara.

Ele inspeciona os arquivos em modo de leitura, sem sub-agentes, e publica um parecer em Markdown, com achados, evidências e limitações. A revisão não divide o trabalho, não implementa correções nem inicia ciclos automáticos. Você pode pedir ao agente principal para corrigir os achados que considerar pertinentes.

Abra **Ver pareceres** ou a aba **Revisor** para acompanhar e consultar o histórico. **Revisar entrega** executa uma avaliação manual, inclusive de propostas no modo Planejar. **Configurações → Comportamento → Revisor padrão** define o padrão para conversas sem configuração própria.

Os sub-agentes do Codebit, as profissões e a execução coordenada foram removidos. As conversas, as entregas e os registros antigos continuam preservados; configurações antigas não ativam o Revisor automaticamente. A remoção e o fluxo atual estão na [ADR 0009](adr/0009-revisor-opcional.md). Os sub-agentes de cada CLI são outra coisa e continuam disponíveis (veja [Sub-agentes do CLI](#sub-agentes-do-cli)).

### Modo Multitarefa

**Multitarefa**, na barra lateral, abre um quadro com várias tarefas lado a lado. Cada cartão mostra o agente, o modelo e o status; as últimas mensagens e execuções, com imagens; aprovações e perguntas pendentes, que dá para responder ali; o uso de contexto e a fila; e um campo de resposta.

- Para colocar uma tarefa no quadro, arraste-a da barra lateral até **Solte aqui para iniciar**, ou escolha-a no seletor da mesma área.
- **Descreva uma nova tarefa…**, embaixo, cria uma tarefa já no quadro e a inicia com essa mensagem. Você escolhe o projeto (ou sem projeto) e o agente, e a primeira linha vira o título.
- Os botões do cartão abrem a conversa completa, interrompem a execução ou tiram a tarefa do quadro sem apagá-la.

Todas as tarefas rodam ao mesmo tempo. Peça partes que não editem os mesmos arquivos, ou use worktrees.

### Prompts salvos

A seção **PROMPTS** do menu lateral guarda pedidos que você repete, criados pelo **+**. Cada um tem nome, texto, escopo (todos os projetos ou só um) e permissão (Só leitura, que é o padrão, Executar ou Bypass).

Clicar num prompt o executa numa sessão à parte, com o agente e o modelo da tarefa aberta. Ele não entra na conversa nem espera a fila dela. O resultado aparece num painel temporário, com as aprovações quando o modo pede. **Levar para uma conversa** cria uma conversa com o pedido e a resposta, que retoma a mesma sessão do agente; **Descartar** apaga a execução.

No Claude, "Só leitura" usa o modo de planejamento. Como o prompt nunca sai dele, o Codebit recusa sozinho o pedido de sair do planejamento, e o Claude responde direto.

### Chat rápido

**Chat rápido**, no menu lateral ou com `Ctrl+J`, abre um painel para dúvidas e execuções simples, fora das conversas:

- **Antes da primeira mensagem**, escolha o agente e a pasta: a de um projeto confiável (por padrão, o da conversa aberta) ou uma pasta temporária do Codebit ("Sem projeto"). O modelo é o padrão do agente nas Configurações.
- **A permissão** (Só leitura, Executar ou Bypass) vale para cada mensagem e pode mudar no meio do chat.
- **Cada mensagem** retoma a sessão da anterior, então o agente lembra do que já foi dito. As aprovações aparecem no próprio painel, e o quadrado interrompe a resposta.

Nada vai para o histórico. O chat continua ao fechar o painel ou recarregar a janela, e some ao clicar em **Nova** ou ao fechar o Codebit. **Levar para uma conversa** cria uma conversa com todas as mensagens. Enter envia, Shift+Enter quebra a linha e Esc fecha o painel.

## Arquivos, imagens e links

### Painel lateral

O painel lateral da tarefa tem as abas **Alterações**, **Arquivos**, **Terminal**, **Imagens** e **Plano**.

- **Alterações:** os arquivos alterados no Git, com o tipo de mudança e as linhas adicionadas e removidas. Clicar vai até o arquivo no diff, que pode ser recolhido por arquivo. A prévia do diff vai até 512 KB e a lista de arquivos até 128 KB; acima disso, um aviso indica a prévia parcial, e o restante fica para o Git no terminal.
- **Arquivos:** navegador de arquivos da pasta da tarefa, com prévia somente leitura.
- **Terminal:** PowerShell interativo na pasta da tarefa.
- **Imagens:** galeria das imagens da tarefa, com metadados, edição e exportação PNG.
- **Plano:** o plano do modo Planejar.

### Links para arquivos locais

Os caminhos de arquivos que os agentes escrevem no chat funcionam como links:

- links em markdown, como o Codex escreve: `[Cena](D:/projeto/cena.blend)`;
- caminhos no texto e em código inline, como `dist/pacote_v003.zip`, `C:\Users\…` ou `./docs/a.md`.

Nomes soltos em código inline, como `README.md`, e pastas, como `src/main`, só viram link depois que o Codebit confirma que existem; assim `console.log` ou `Node.js` continuam como texto. Âncoras de linha como `#L12` ou `:12` são ignoradas.

**Onde o arquivo é procurado.** Quando o caminho não existe exatamente como está escrito, o Codebit procura na pasta da tarefa:

- caminho relativo a uma subpasta onde o agente estava (`dist/x.zip`, quando o arquivo está em `blender/dist/x.zip`);
- caminho encurtado com `…` ou `...` (`…/x.zip`, `blender/…/x.zip`);
- caminho absoluto antigo ou de outra máquina, reconhecido pelo final;
- estilo do Git Bash e do WSL (`/d/Git/…`, `/mnt/d/…`).

Com várias versões do mesmo arquivo, abre a mais recente. Um nome solto repetido não é adivinhado. Pastas de dependências e caches (`node_modules`, `.git` e semelhantes) ficam fora da busca.

**Ao clicar:** imagens abrem no painel lateral; arquivos de texto e código da pasta da tarefa abrem na aba **Arquivos** (scripts são só exibidos); pastas abrem no Explorer; os demais arquivos abrem no app padrão do Windows (um `.blend` abre no Blender, por exemplo).

Com o botão direito, qualquer link mostra **Abrir no app padrão**, **Mostrar na pasta** e **Copiar caminho**, ou avisa que o arquivo não foi encontrado. Links da web mostram **Abrir no navegador** e **Copiar endereço**.

Por segurança, programas, atalhos, instaladores e documentos do Office com macro (`.exe`, `.lnk`, `.msi`, `.docm` e semelhantes) nunca abrem por um link do chat. Scripts (`.bat`, `.ps1`, `.py`) também não rodam: de dentro da pasta da tarefa, abrem só para leitura. Para esses casos, use **Mostrar na pasta** ou **Copiar caminho**.

### Imagens mencionadas no chat

Caminhos de imagem citados na conversa viram links: nas respostas (texto ou `código`), nas linhas de execução, como `Edit · C:\projeto\img\tela.png`, e nos anexos. Valem caminhos absolutos, `~/…` e caminhos relativos à pasta da tarefa. Ao clicar, a imagem abre na aba **Imagens** do painel lateral, com o caminho completo e os botões **Abrir no app padrão** e **Mostrar na pasta**.

Imagens em Markdown com caminho local (`![prévia](img/tela.png)`) aparecem no próprio chat. Formatos: PNG, JPEG, GIF, WebP, BMP e SVG. O Codebit só entrega arquivos com essas extensões, então um caminho citado no chat não expõe outros arquivos.

### Geração de imagens

O chip de imagens, abaixo da mensagem, escolhe o provedor e o modelo da tarefa. Escreva o pedido e use **Gerar imagem**, ou deixe o agente gerar pelo MCP interno `codebit_images`. Toda imagem gerada aparece no chat, inclusive as criadas pelo Codex com a ferramenta de imagem própria dele.

Para editar, anexe PNG/JPEG/WebP e clique no lápis do anexo, ou use **Editar** numa imagem gerada. Remova a referência para voltar à geração a partir de texto. Na aba **Imagens** do painel lateral ficam também as **Dimensões** e o **Fundo** (Automático, Transparente ou Opaco) da tarefa.

**Pelos agentes.** Com o MCP interno `codebit_images`, o agente usa o provedor e o modelo que você escolheu, e decide o resto a cada imagem:

- `generate_image` cria a partir do prompt; `edit_image` edita uma imagem ou cria uma nova a partir de várias referências (até 10, em ordem).
- As referências podem ser imagens geradas na tarefa, anexos seus ou **arquivos da pasta**, como `concepts/armadura_v2.png`.
- `aspect` escolhe o formato (quadrado, paisagem ou retrato) e `background: transparent` pede fundo transparente, para ícones, sprites e objetos recortados.
- `saveAs` grava uma cópia em PNG num caminho dentro da pasta da tarefa, criando as pastas que faltarem.
- O agente recebe o ID, o arquivo, as dimensões, se a imagem tem canal alfa e uma prévia reduzida (até 768 px), que gasta menos contexto. Se pediu transparência e ela não veio, recebe um aviso.

**Codex (login local), o padrão.** O Codebit inicia um App Server efêmero do Codex CLI, em sandbox somente leitura, e usa a ferramenta nativa de imagens com o login da máquina, sem chave de API. O uso conta nos limites da sua assinatura do Codex. O modelo de imagem é escolhido pelo Codex. **Verificar acesso** consulta se o provedor configurado no Codex oferece geração de imagens. O Codex também guarda uma cópia de cada imagem em `~/.codex/generated_images`.

Nesse caminho, quem escreve o prompt da ferramenta de imagem é um modelo do Codex, que por conta própria reescreve e expande o pedido. Por isso o Codebit marca o prompt e instrui o Codex a repassá-lo na íntegra, sem resumir nem acrescentar detalhes. Formato, fundo e número de referências vão depois dele. O Codex informa o prompt que de fato usou: se for diferente do enviado, a galeria mostra **O gerador alterou o prompt**, e o agente recebe esse texto (`revisedPrompt`) para comparar e ajustar. Formato e transparência são pedidos ao Codex, não parâmetros garantidos; a resposta ao agente diz o que veio.

Se o Codex concluir uma imagem sem arquivo, o Codebit espera o fim do turno, ou até 30 segundos, pela explicação. Falhas incluem o caminho de um diagnóstico em `logs/image-generations/`, na pasta de dados, sem o prompt, a imagem ou credenciais. Uma geração por tarefa pode ficar em andamento; peça várias imagens em sequência. Veja [o diagnóstico de geração de imagens](IMAGE_GENERATION_DIAGNOSTICS.md).

**API OpenAI.** Sem intermediário: o prompt, o tamanho, a qualidade, o fundo e as referências vão como parâmetros da API. Salve uma chave em **Configurações → Imagens**, ou abra o app com `OPENAI_API_KEY` no ambiente. A chave salva é cifrada pelo Windows (Electron safeStorage) e não volta para a interface. A conta da API é separada da assinatura do Codex. O catálogo de GPT Image é cruzado com `/v1/models`; um modelo listado ainda pode depender de acesso e cota. O app não repete sozinho gerações que falham.

**Google (Gemini Image & Imagen 4).** Usa a Gemini API oficial (`generativelanguage.googleapis.com`) com a chave `GEMINI_API_KEY`, cadastrada em **Configurações → Imagens → Google** ou em **Configurações → Secrets** (enviada sempre via cabeçalho `x-goog-api-key` e isolada do login da assinatura Google AI no Antigravity). O catálogo cruza os modelos Gemini Image (Nano Banana / Nano Banana Pro) e Imagen 4 com `GET /v1beta/models`. Os modelos Gemini Image geram e editam imagens com uma ou várias referências anexadas (nos modelos Gemini 3+, **Qualidade** seleciona 1K, 2K ou 4K); os modelos Imagen 4 são voltados à geração texto para imagem. Gera PNG estático opaco.

**ComfyUI.** Inicie o servidor e salve o endereço (padrão `http://127.0.0.1:8188`). **Verificar conexão** consulta os nós e modelos instalados.

- Os presets incluídos usam SDXL para geração e edição; os checkpoints precisam ter nomes identificáveis como SDXL. Para edição, os presets trocam sozinhos para imagem-para-imagem. O ComfyUI usa uma imagem de entrada por vez e não aplica fundo transparente.
- Para outros modelos, exporte seu workflow no **formato API JSON**, importe-o e mapeie os campos, como `6.inputs.text`. Para edição, mapeie também `image` para o nó que recebe a imagem. O workflow precisa produzir PNG num nó de saída. Dependências ausentes aparecem no catálogo. Workflows próprios de edição precisam ser escolhidos por você no chip de imagens.

**Venice.** Usa a API da Venice com a chave `VENICE_API_KEY`, a mesma do agente Venice, salva em **Configurações → Imagens → Venice** ou em **Configurações → Agentes → Venice**. O catálogo vem da própria Venice: modelos de geração e modelos de edição (marcados "· edição"), com os sem censura identificados. O uso é cobrado por consumo, do saldo da conta da Venice.

- Cada modelo aceita proporções, resoluções (1K, 2K, 4K) e qualidades próprias. O Codebit ajusta as **Dimensões** da tarefa à proporção mais próxima que o modelo oferece e escolhe a resolução pelo lado maior (até 1536 px, 1K; até 3072 px, 2K). Modelos por pixel vão até 1280 px de lado. A **Qualidade** do painel só vale para os modelos que a oferecem.
- Para editar, o Codebit usa o modelo de edição escolhido ou a versão "-edit" do modelo de geração; sem ela, o modelo de edição padrão da Venice. Uma imagem vai para `/image/edit`, mantendo a proporção dela; várias, para `/image/multi-edit`, até o limite do modelo. A galeria registra o modelo que de fato editou.
- **Modo seguro**, ligado por padrão como na Venice, borra imagens de conteúdo adulto; desligue em **Configurações → Imagens → Venice**. A marca d'água é pedida como oculta. Uma saída apagada pela política de conteúdo vira erro, em vez de uma imagem preta.
- A Venice não gera GIF. O limite de caracteres do prompt de cada modelo é conferido antes da chamada.

Cancelar encerra a espera do Codebit. Um pedido já enviado à OpenAI pode ser concluído e cobrado. No ComfyUI, o app remove só o próprio item pendente, sem interromper trabalhos de outros clientes.

### GIFs animados com GPT Image 2.6

No seletor de imagens da conversa, escolha **OpenAI → GPT Image 2.6 Flare ou Sunburst**. Na aba **Imagens** do painel, selecione **Formato de saída → GIF**, de 2 a 16 quadros e de 20 a 2000 ms por quadro (múltiplos de 10). O padrão é 9 quadros de 200 ms; dimensões automáticas ajudam a respeitar o limite total de pixels. Descreva o movimento e o loop no prompt. Referências estáticas PNG, JPEG ou WebP podem orientar a animação; GIF não é aceito como referência de edição nesta integração.

A conta precisa ter acesso ao modelo e à prévia de GIF. O catálogo de modelos não confirma essa permissão. Pelo provedor Codex, o Codebit solicita GIF à ferramenta nativa, mas o resultado depende do CLI e do modelo disponibilizado à conta; uma resposta estática é recusada, sem tentativas automáticas. Os workflows ComfyUI desta versão continuam gerando PNG. Fundo transparente requer PNG.

O arquivo `.gif` é preservado no histórico, no painel e em **Exportar arquivo**. No MCP `codebit_images`, use `outputFormat: "gif"`, `frameCount`, `frameDurationMs` e `saveAs: "animacoes/exemplo.gif"`. O retorno informa dimensões, quadros e duração; a animação é vista no arquivo ou no painel, sem enviar bytes GIF como imagem estática ao agente.

Referências: [guia de geração](https://developers.openai.com/api/docs/guides/image-generation#generate-animated-gif-output) e [parâmetros da API](https://developers.openai.com/api/reference/resources/images/methods/generate), conferidos em 06/11/2026. Catálogo atualizado de GPT Image 2.5 para incluir 2.6; GPT Image 1 removido por ter sido desativado.

## Extensões e integrações

### Skills e comandos no chat

Digite `/` no início da mensagem para abrir a lista de skills e comandos do agente da tarefa. Use ↑/↓ para navegar, Enter ou Tab para escolher e Esc para fechar. A lista vem do próprio CLI, na pasta da tarefa, e é atualizada a cada poucos minutos ou pelo ↻:

- **Claude:** comandos e skills anunciados pelo Claude Code, executados como `/nome argumentos`.
- **Codex:** skills de `skills/list`, inseridas como `$nome` e enviadas ao Codex como skill.
- **Devin:** skills de `devin skills list` e, depois da primeira mensagem, os comandos anunciados pelo ACP (`/compact`, `/context`…).
- **Antigravity:** comandos e skills anunciados pelo `agy acp` (`available_commands_update`, como `/plan`, `/boost`, `/teamwork`, `/compact` e skills locais), inseridos como `/nome`. Em **Configurações → Skills**, há também um atalho para importar plugins, skills e MCPs do Claude Code para o Antigravity (`agy plugin import claude`).

Em projetos ainda não confiáveis, a lista só aparece depois da confirmação, porque consultar o CLI carrega as configurações do projeto.

### Servidores MCP

Os CLIs continuam responsáveis pelas próprias configurações, extensões e permissões. Em **Skills e MCP**, no rodapé da barra lateral, o Codebit lista as skills locais nas pastas usuais do usuário e do projeto e os servidores MCP encontrados nas configurações dos CLIs. Plugins gerenciados pelo CLI podem funcionar mesmo sem aparecer nessa lista.

A lista de MCPs nativos também lê `~/.gemini/config/mcp_config.json`, com os servidores globais do `agy` rotulados como `antigravity`.

Servidores adicionados no Codebit, em **Configurações → MCP → Adicionar conexão**, recebem o prefixo `codebit_` e valem a partir da próxima execução, sem escrever nas configurações nativas. Para um servidor stdio, use o comando e os argumentos separados. Variáveis podem referenciar o ambiente sem copiar o segredo:

```json
{
  "id": "meu-servidor",
  "name": "meu-servidor",
  "agent": "both",
  "enabled": true,
  "transport": "stdio",
  "command": "C:\\ferramentas\\servidor.exe",
  "args": [],
  "env": { "TOKEN": "${MINHA_VARIAVEL}" }
}
```

- `agent` aceita `codex`, `claude`, `devin`, `antigravity` ou `both` (todos os agentes).
- Para HTTP, use `transport: "http"` e `url`; no plugin do Antigravity, o endereço vai como `url`. O Devin aceita apenas servidores stdio.
- A autenticação interativa de servidores nativos continua no CLI.
- Os nomes `images`, `agents`, `social` e `discord` são reservados às pontes internas do Codebit, que usam credenciais locais temporárias por tarefa.

### Secrets

Em **Configurações → Secrets**, guarde chaves de API e outros valores sensíveis, cada um com **Nome**, **Valor** e **Descrição**. Eles chegam a todas as sessões dos agentes como variáveis de ambiente: conversas, Revisor, chat rápido, prompts salvos e o terminal do painel.

- **O nome é o da variável:** só letras sem acento, números e `_`, como `OPENAI_API_KEY`. O que você digita vira esse formato sozinho ("chave do projeto" → `CHAVE_DO_PROJETO`). Nomes do sistema e do Codebit (`PATH`, `TEMP`, `CODEBIT_…` e semelhantes) são recusados.
- **O agente não vê o valor.** Ele recebe só o nome e a descrição de cada secret, com a orientação de usar a variável (`$env:NOME` no PowerShell, `$NOME` no bash, `os.environ` no Python) e de nunca mostrar, registrar ou gravar o valor.
- **O valor não volta para a tela.** Ele fica cifrado com a chave do seu usuário do Windows. Para trocá-lo, edite o secret e digite o novo; deixar o campo vazio mantém o valor salvo.
- **Valores impressos são mascarados.** Se um agente imprimir o valor de um secret, o Codebit grava e mostra `[secret NOME]` no lugar, no chat, nas linhas de execução, no Revisor e no chat rápido. Isso não desfaz o que o modelo já leu: a proteção principal é a orientação de não imprimir.
- **Login dos próprios CLIs.** Variáveis que um CLI lê para entrar na conta não vão para ele. Com `ANTHROPIC_API_KEY` no ambiente, por exemplo, o Claude Code troca a assinatura por cobrança na API. Por isso, secrets `ANTHROPIC_…` e `CLAUDE_…` não vão para o Claude, `CODEX_…` e `OPENAI_BASE_URL` não vão para o Codex, e `DEVIN_…` não vai para o Devin. No Antigravity, ficam de fora `AGY_…`, `GEMINI_…` e `GOOGLE_…`: `GEMINI_API_KEY`, por exemplo, o tiraria do login da conta Google. Esses secrets continuam indo para os demais agentes. Para usar uma dessas chaves num script do próprio agente, dê outro nome a ela. O Codex mantém o login da assinatura mesmo com `OPENAI_API_KEY` no ambiente, então esse nome vai para ele normalmente.
- **Conexões MCP** podem usar um secret com `${NOME}` no campo `env`.
- **Imagens:** um `OPENAI_API_KEY` dos secrets também serve para o provedor **API OpenAI**, quando não há uma chave salva em **Configurações → Imagens**.

Mudanças valem a partir da próxima mensagem de cada conversa, e o terminal, a partir do próximo que for aberto. Se o `config.toml` do Codex restringir o ambiente dos comandos (`shell_environment_policy`), os secrets seguem essa regra.

### Diretrizes para os agentes

Em **Configurações → Comportamento → Diretrizes para os agentes**, escreva instruções permanentes. O Codebit as envia no início de cada sessão: no Codex, como instruções de desenvolvedor; no Claude, com `--append-system-prompt`; no Devin, que não tem prompt de sistema no ACP, junto da primeira mensagem; no Antigravity, no arquivo `rules/AGENTS.md` do plugin temporário. Diretrizes novas valem a partir da próxima sessão de cada tarefa. **Restaurar padrão** recupera o texto original.

A diretriz padrão autoriza o agente a atualizar uma ferramenta ou CLI desatualizado (Codex, Claude Code, Devin, Antigravity ou suas dependências) sem pedir confirmação. Quando a instalação é gerenciada por outro aplicativo, como o Devin CLI do Devin Desktop, o agente explica como atualizar em vez de forçar.

Ao fim de cada resposta e quando a janela volta ao foco (no máximo uma vez por minuto), o Codebit confere a versão dos CLIs. Se algum foi atualizado, inclusive pelo terminal, ele refaz a descoberta sem reiniciar e recarrega versão, login, catálogo, skills, comandos e cota.

### Redes sociais

Cada projeto pode ter um Instagram, LinkedIn pessoal e Patreon, conectados em **Configurações → Redes sociais**. Nas tarefas desse projeto, os agentes recebem o MCP interno `codebit_social`, com `social_accounts`, `instagram_publish`, `linkedin_publish` e `patreon_publish`.

Para conectar o LinkedIn pessoal, crie um app no [LinkedIn Developer Portal](https://www.linkedin.com/developers/apps), habilite os produtos “Sign In with LinkedIn using OpenID Connect” e “Share on LinkedIn” e gere um token com `openid`, `profile` e `w_member_social`. Cole o token nas configurações do projeto. O token é cifrado no armazenamento local do Codebit. A integração publica texto e uma imagem PNG/JPEG opcional no perfil pessoal; cada postagem mostra uma prévia e aguarda aprovação. O token tem prazo de validade e pode ser reconectado na mesma tela. Publicações em páginas empresariais não estão incluídas.

**Aprovação sempre:** cada publicação aparece no chat como um cartão com a prévia exata (conta, imagens, título, texto e público) e só sai depois de **Publicar**, mesmo em Bypass. Em Planejar, publicar fica desabilitado. O link do post aparece na conversa e no histórico **Publicações** do projeto.

**Instagram, pela API oficial:**

- Precisa de conta profissional (Empresa ou Criador de conteúdo).
- Para conectar:
  1. Crie um app em developers.facebook.com com o produto Instagram.
  2. Em "API com login do Instagram", adicione a conta e use "Gerar token".
  3. Cole o token em Configurações.
- O token fica cifrado pelo Windows. Ele vale 60 dias, e o Codebit o renova uma vez por semana enquanto está aberto.
- **Formatos:** post de uma imagem, carrossel de até 10 ou story. As imagens (PNG ou JPEG) viram JPEG de até 1440 px; no feed, são recortadas ao centro para caber entre 4:5 e 1,91:1, e a prévia já mostra o recorte.
- **Túnel:** o Instagram só busca imagens por um endereço público. Em cada publicação, o Codebit serve os arquivos do post por um túnel temporário do Cloudflare (`cloudflared`, sem conta) e o fecha em seguida. Se o `cloudflared` faltar, há um botão para instalá-lo pelo winget.
- Posts do Instagram podem ser apagados pelo histórico.

**Patreon, por automação do navegador:**

- A API do Patreon não cria posts. O Codebit abre o editor do site numa janela própria, logada na conta do projeto, e preenche título, texto, imagens e público.
- O login é feito na própria página do Patreon. Só a sessão fica salva, separada por projeto.
- **Público:** `public`, `members`, `paid` ou o nome exato de um nível. Se o Codebit não conseguir confirmar o público escolhido, não publica.
- **Falhas:** o rascunho fica aberto para você terminar, e um diagnóstico é salvo em `social/patreon-diagnostico.json` (com uma captura `.png`) na pasta de dados.
- **Testar sem publicar** preenche um post de teste e para antes de publicar.
- O Patreon pode bloquear automação, e os termos dele proíbem abusos técnicos: publique com moderação.

Só o Devin, como agente principal, ainda não usa essas ferramentas. O Antigravity as recebe pelo plugin temporário do Codebit.

### Discord

Cada projeto pode ter um bot do Discord, conectado em **Configurações → Redes sociais**, para gerenciar servidores. Nas tarefas desse projeto, os agentes recebem o MCP interno `codebit_discord`. O token do bot fica cifrado pelo Windows e os agentes nunca o veem: eles pedem ao Codebit, que faz a chamada.

**Para conectar:**

1. No [Discord Developer Portal](https://discord.com/developers/applications), crie um aplicativo (New Application).
2. Na aba **Bot**, use **Reset Token** e copie o token. Para listar membros e ler o texto das mensagens, ative ali **Server Members Intent** e **Message Content Intent**; o cartão do Discord mostra quais estão ativos.
3. Cole o token em **Configurações → Redes sociais** e use **Adicionar a um servidor**. O link convida o bot com as permissões de gerenciamento (canais, cargos, servidor, mensagens, threads, apelidos, webhooks, eventos, emojis, log de auditoria, expulsar, banir, silenciar e mover membros), sem Administrador.
4. No servidor, em **Configurações do servidor → Cargos**, deixe o cargo do bot acima dos cargos e membros que ele vai gerenciar; o Discord não deixa um bot mexer em quem está acima dele.

**Ferramentas:**

- **Ler:** `discord_servers` (servidores do bot, com as permissões dele), `discord_server` (configurações, cargos e canais por categoria, com as permissões de cada canal por nome), `discord_members`, `discord_messages`, `discord_audit_log` e `discord_bans`.
- **Estrutura:** `discord_create_channel`, `discord_edit_channel`, `discord_set_permissions`, `discord_create_role`, `discord_edit_role`, `discord_edit_server` e `discord_create_invite`. Permissões vão por nome (`VIEW_CHANNEL`, `MANAGE_ROLES`...), não por bitfield.
- **Membros e moderação:** `discord_member_roles`, `discord_edit_member` e `discord_moderate` (expulsar, banir, desbanir, timeout e tirar o timeout).
- **Mensagens:** `discord_send_message` (sem pings por padrão) e `discord_delete_messages`.
- **Apagar:** `discord_delete_channel` e `discord_delete_role`.
- **O resto da API:** `discord_api` faz chamadas diretas à API REST v10 nas rotas de servidor (`/guilds`, `/channels`, `/invites`, `/webhooks`, `/stage-instances` e `/users/@me/guilds`), para threads, webhooks, eventos, emojis, AutoMod e onboarding.

**Quando pede aprovação:**

- Leituras nunca perguntam.
- Alterações ficam desabilitadas em Planejar. Em Executar, o próprio CLI pergunta antes de cada chamada MCP; em Bypass, elas seguem.
- Apagar canais, cargos ou mensagens, expulsar, banir, dar timeout, conceder Administrador, pingar `@everyone` e, no `discord_api`, `DELETE`, banimentos, prune e timeouts aparecem no chat como um cartão com os nomes do servidor, canal, membro e cargo, e só acontecem depois de **Confirmar no Discord**, mesmo em Bypass.
- Cada alteração vai para o log de auditoria do servidor com o motivo informado pelo agente e a marca “via Codebit”.
- Pedidos que o Discord limita (rate limit) esperam o tempo indicado e tentam de novo.

### Voz local com Vosk

A faixa **Voz**, abaixo do título da tarefa, permite dar instruções faladas a uma tarefa escolhida. Tudo roda na máquina: não há chave, chamada de API nem envio de áudio, e o Codebit não grava áudio em arquivos. O microfone começa **desligado** em toda abertura ou recarga.

**Preparar (uma vez), com Python x64 instalado:**

```powershell
npm run voice:setup
npm run build
```

O instalador cria `.voice/venv`, instala versões fixadas do PyPI e baixa o modelo `vosk-model-small-pt-0.3` (cerca de 31 MB, com SHA-256 conferido) do site oficial do Vosk. A pasta `.voice` fica fora do Git, e o app nunca instala componentes sozinho. Não mova o ambiente Python depois de criá-lo. No executável portátil, abra o app com `CODEBIT_VOICE_HOME` apontando para uma pasta `.voice` já preparada; no modo código, ela é encontrada sozinha.

**Usar:**

1. Abra **Voz**, clique **Verificar motor sem abrir microfone** e escolha a tarefa de destino.
2. Clique **Ativar microfone local**. Diga **Ei, Codebit**, espere **Ouvindo instrução** e fale uma instrução curta. O reconhecimento termina na pausa da fala, com limite de 20 segundos.
3. Revise ou corrija a transcrição e clique **Confirmar e enviar**. Se o agente estiver ocupado, o texto entra na fila.
4. **Pausar microfone** e **Desligar voz** ficam sempre visíveis.

A frase de ativação pode ser trocada com o microfone pausado; frases com palavras fora do vocabulário do modelo são recusadas com uma explicação. Os avisos falados (término, falha e quando a tarefa precisa de você) usam a voz local do Windows. Aprovações continuam na conversa.

**Limites:** o modelo pequeno erra com frequência, então a revisão antes de enviar é obrigatória. Voz humana real, distância, ruído e latência de hardware não foram validados. Veja [licenças e origem dos componentes](VOICE.md).

## Interface

- **Composer:** abaixo da mensagem ficam o anexo, três chips (agente e modelo, imagens, Revisor), o modo e o envio. Cada chip abre um painel com as opções; clicar fora ou Esc fecha. O campo cresce com o texto até oito linhas. Em janelas estreitas, os chips de imagens e Revisor mostram só o ícone.
- **Ações na conversa:** cada ação do agente tem o ícone do tipo (comando, leitura, edição, busca, web, MCP, sub-agente). Fica verde quando o CLI confirma o sucesso e vermelha, com um X, quando falha.
- **Pedido pendente:** a aprovação ou pergunta que espera você tem uma borda âmbar, e uma faixa acima do composer leva até ela (**Ver**).
- **Barra lateral:** Prompts, Conversas e cada projeto podem ser recolhidos. Cada tarefa mostra a marca do agente e há quanto tempo mudou, ou um ponto de status: verde pulsando (trabalhando), âmbar (aguardando você), vermelho (falhou) ou cinza (interrompida). Arquivadas, Skills e MCP e Configurações ficam no rodapé.
- **Arquivar e excluir:** passe o mouse sobre uma tarefa para ver **Arquivar** (ou **Restaurar**) e **Excluir**; o clique direito abre o mesmo menu, com **Abrir** e **Renomear**. **Excluir** pede confirmação e apaga, sem volta, o histórico, os anexos copiados, as imagens geradas e o plano da tarefa. A pasta do projeto nunca é alterada; numa conversa sem projeto dá para apagar também a pasta dela, e numa tarefa com worktree, remover a worktree (o branch continua no repositório). Tarefas trabalhando não podem ser arquivadas nem excluídas.
- **Rascunhos:** a mensagem que você está escrevendo fica guardada por conversa, com os anexos, até ser enviada, inclusive ao reiniciar o Codebit. Um lápis na barra lateral marca as conversas com mensagem não enviada. Rascunhos de conversas excluídas, ou com mais de 30 dias, somem sozinhos.
- **Remover projeto:** a lixeira no título do projeto, ou o clique direito (**Remover do Codebit…**), apaga do Codebit as conversas, os prompts salvos e as contas de redes sociais do projeto. **A pasta do projeto no disco não é alterada.** As worktrees criadas pelo Codebit só são removidas se você marcar a opção.
- **Configurações:** Agentes, Comportamento (diretrizes, modo das novas tarefas, Revisor padrão e confirmação antes de apagar), Imagens, Skills, MCP, Secrets, Redes sociais e Aplicativo (idioma, notificações, atualizações e modo código).
- **Atalhos:** `Ctrl+K` busca, `Ctrl+N` cria uma tarefa, `Ctrl+J` abre o chat rápido e `Ctrl+.` interrompe a tarefa aberta.

### Idioma

Os menus podem ficar em português ou em inglês: escolha em **Configurações → Aplicativo → Idioma** (em inglês, **Settings → App → Language**). A troca vale na hora, sem reiniciar, e continua ao reabrir o Codebit. O padrão é português.

Nesta primeira etapa, mudam a barra lateral, a barra de título, o compositor e seus painéis (agente e modelo, imagens, Revisor), a barra de status, a barra de voz, os nomes das abas do painel lateral, as janelas de nova tarefa, renomear, excluir e remover projeto, os menus de clique direito e as seções Agentes, Comportamento e Aplicativo das Configurações. O resto continua em português por enquanto: o conteúdo das abas do painel lateral, as demais seções das Configurações, Multitarefa, Gaming Bench, chat rápido, prompts salvos, cartões de aprovação, mensagens de erro do aplicativo e notificações do Windows. As respostas dos agentes não mudam de idioma.

Os textos ficam em `src/shared/locales/en.ts`, com o texto em português como chave; `tests/i18n.test.ts` falha se algum texto passado a `tr()` ficar sem tradução.

### Notificações

Com o Codebit em segundo plano, o Windows avisa quando uma tarefa termina, falha, precisa de você ou entra em conflito, e quando um prompt salvo ou o chat rápido termina. Clicar no aviso abre a tarefa. Com mensagens na fila, o aviso de término espera a última. Para o Windows mostrar notificações de um app portátil, o Codebit registra o próprio nome em `HKCU\Software\Classes\AppUserModelId\local.codebit.desktop` ao iniciar. Desative em **Configurações → Aplicativo → Notificações**.

### Confirmação antes de apagar

Pedidos como "limpe a pasta" às vezes viram um comando que apaga muito mais do que o pretendido. Antes de um comando que apaga arquivos ou descarta trabalho, o Codebit confere o alcance:

- **Apagar:** `rm`, `del`, `rd /s`/`rmdir /s`, `Remove-Item` e seus apelidos, `find … -delete` e `find … -exec rm`, inclusive dentro de `pwsh -Command`, `cmd /c` e `bash -c`. `rd` e `rmdir` sem `/s` ou `-r` só removem pastas vazias e não contam. Ele conta arquivos e pastas, soma o tamanho e lista os itens mais pesados. Ele acompanha o próprio comando: variáveis definidas nele (`BS=pasta && rm -rf "$BS/x"`), mudanças de pasta com `cd` (as de dentro de `( … )` valem só ali), `$(pwd)` e `$(cygpath …)`, curingas no nome do arquivo, o `-name` do `find`, variáveis de ambiente e caminhos do Git Bash (`/d/…`). O corpo de um heredoc (`python - <<'EOF' … EOF`) é texto para outro programa e não conta como comando.
- **Git:** `git clean -f` (pela simulação do próprio Git) e `git reset --hard`, `git checkout --` e `git restore`, que descartam alterações não salvas.

**O que conta como importante:** os arquivos que já existiam antes de a conversa começar, na pasta do projeto ou fora dela, e as alterações não salvas no Git. O Codebit compara a data de criação de cada arquivo com o início da conversa. O que o agente criou durante a conversa (renders, builds, pastas de versão, testes), o que está na pasta temporária do sistema e as pastas `tmp`, `temp`, `cache`, `__pycache__` e `node_modules` saem sem perguntar, seja qual for o tamanho.

Quando parte do caminho só existe na hora (`rm -rf "$B/$pasta"` com `$pasta` vindo de um laço), o Codebit olha a pasta conhecida, `$B`: só pergunta se lá dentro houver arquivos de antes da conversa. Num pipe, o `find` ou o `Get-ChildItem` da esquerda limitam o que o `xargs rm` ou o `Remove-Item` apagam. Sem nenhum limite conhecido (um caminho inteiro calculado na hora), ele pergunta.

**Quando pergunta:**

- **Claude Code e Antigravity, em qualquer modo, inclusive Bypass:** o hook antes do comando pede confirmação quando ele alcança arquivos importantes. Se você cancelar, o agente recebe o alcance que você viu e a orientação de não tentar por outro caminho. No Claude, os demais comandos rodam direto, e permitir não gera uma segunda aprovação do CLI. No Antigravity, os demais comandos seguem o modo da tarefa: em Planejar e Executar, também pedem aprovação; em Bypass, seguem.
- **Codex e Devin:** no modo Executar, o alcance aparece nos pedidos de aprovação que eles já fazem, dizendo se há arquivos de antes da conversa. No Bypass, esses CLIs não deixam interceptar o comando. No Codex em Executar, comandos dentro da pasta da tarefa costumam rodar no sandbox sem pedir aprovação. Para pedidos de limpeza, prefira o Claude ou o Antigravity, ou peça antes um plano no modo Planejar.

A opção de desligar fica em **Configurações → Comportamento → Confirmação antes de apagar**. A cobertura depende dos comandos que o Codebit reconhece: um script que apaga arquivos por conta própria, ou uma ferramenta MCP que faz isso, não passa por essa conferência.

## O aplicativo

### Modo código

Aberto por `npm start` ou pelo atalho criado com `npm run shortcut`, o Codebit roda direto de `dist/` desta pasta, com os mesmos dados do executável. Não é preciso empacotar:

- **Preparo automático:** ao detectar mudanças em `src/` (uma edição sua, de um agente ou um `git pull`), o Codebit espera 4 segundos sem novas alterações e roda a verificação de tipos e o build, em cerca de 10 segundos. Um `npm run build` rodado à parte também é percebido; os dois nunca escrevem em `dist/` ao mesmo tempo (trava em `dist/.build-lock`).
- **Com erro:** a versão em uso continua, o rodapé mostra **Código com erro** e a próxima mudança tenta de novo. O erro completo aparece em **Configurações → Aplicativo → Modo código**, onde também há **Preparar agora**.
- **Interface nova:** **Interface atualizada · Recarregar** recarrega só a janela, e os agentes continuam rodando.
- **Núcleo novo** (processo principal ou preload): **App atualizado · Reiniciar** espera as tarefas terminarem, fecha e reabre o Codebit na mesma tarefa, nas mesmas sessões dos agentes.

O build grava por último o selo `dist/build.json`, com o hash do núcleo e da interface; é ele que diz o que mudou. Se as dependências mudarem num `git pull`, feche o Codebit, rode `npm ci` e `npm run build` e abra de novo.

### Executável portátil e atualizações

`npm run package` gera `release/Codebit-<versão>-Windows.exe`, um executável portátil: não precisa instalar nem ter Node.js para rodar (instalações npm do Codex continuam usando o Node delas). Ele não é assinado, então o Windows SmartScreen pode avisar na primeira vez. Feche o executável antes de abrir pelo modo código: os dois compartilham os dados, e só um pode ficar aberto.

O executável procura versões novas na pasta de onde foi aberto, ou na pasta escolhida em **Configurações → Aplicativo → Atualizações do Codebit**, a cada minuto e quando a janela volta ao foco. Uma versão conta como disponível quando `Codebit-X.Y.Z-Windows.exe` tem ao lado um `.sha256` que confere com ele.

Com versão nova, o rodapé da barra lateral mostra **vX.Y.Z disponível · Atualizar**. Ao clicar, o Codebit espera nenhum agente estar trabalhando ou aguardando você (enquanto isso, o aviso oferece **Cancelar**), abre a versão nova e se fecha. A versão nova reabre na mesma tarefa, nas mesmas sessões dos agentes. Terminais abertos no painel lateral são fechados.

### Dados, segurança e privacidade

- **Onde ficam os dados:** `%APPDATA%\Codebit`, a mesma pasta no executável e no modo código, com `codebit.sqlite`, anexos, imagens e worktrees. Para backup, feche o app e copie a pasta. `CODEBIT_DATA_DIR` escolhe outra pasta.
- **Segredos:** os Secrets, a chave da OpenAI e os tokens do Instagram e LinkedIn são cifrados pelo Windows e só podem ser lidos pelo mesmo usuário. As sessões do Patreon ficam em partições do Electron, uma por projeto, apagadas ao sair da conta em Configurações.
- **Isolamento:** a interface não tem acesso direto ao Node; usa um preload isolado e operações IPC validadas. A prévia de arquivos fica restrita à pasta de trabalho. Os CLIs rodam como processos nativos, sem interpolar prompts num shell.
- **Rede:** o Codebit não tem telemetria nem servidor próprio. Além dos próprios agentes, ele só acessa a rede quando você usa um recurso que precisa disso: a API de imagens da OpenAI, a API da Venice, o ComfyUI, o Instagram, o LinkedIn, o Patreon e o túnel do Cloudflare.

## Desenvolvimento

Requer Node.js 22.18+ e npm. O Git é necessário só para diffs e worktrees.

```powershell
npm ci
npm run dev      # interface com recarga automática; reinicie após editar o processo principal ou o preload
npm run check    # verificação de tipos
npm test         # testes unitários e de integração (Vitest)
npm run build
npm run test:e2e # Electron real (Playwright)
npm run package  # executável portátil em release/
```

Os testes usam um agente simulado (`tests/fixtures/agent.mjs`) e um servidor de imagem local, e não consomem APIs externas. Para os testes opcionais com os CLIs e logins reais, que gastam um pouco da cota dos agentes:

```powershell
npm run smoke:native
$env:CODEBIT_NATIVE_TEST = '1'
npm run test:e2e -- tests/e2e/native.spec.ts
Remove-Item Env:CODEBIT_NATIVE_TEST
```

Em 24/10/2026, o smoke direto pelos adaptadores passou com Codex CLI 0.164.0 e Claude Code 2.1.310 (descoberta, autenticação, resposta e catálogo); o E2E visual parou no título inicial, antes de testar os agentes. A validação anterior de conversa e retomada pela interface usou Codex CLI 0.159.3 e Claude Code 2.1.300. O Antigravity foi validado na versão 1.4.3 em 20/10/2026; em 24/10, a instalação 1.4.7 foi confirmada atualizada e seu catálogo respondeu. Os resultados estão em [VALIDATION.md](VALIDATION.md); a cobertura automatizada do Antigravity fica em `tests/antigravity.test.ts`. `npm run test:voice-local` testa o caminho real da voz com áudio sintético, sem abrir o microfone.

### DeepSeek por API key

Em **Configurações → Agentes → DeepSeek**, informe a chave e clique em **Salvar chave e consultar modelos**. Ela fica cifrada como `DEEPSEEK_API_KEY` no cofre de Secrets; o valor não volta para a interface. Também é possível fornecer essa variável no ambiente que inicia o Codebit. Alterar, renomear ou excluir o secret invalida o catálogo anterior. Sessões já abertas conservam a credencial usada na abertura até serem reabertas.

O catálogo vem de `GET https://api.deepseek.com/models`, incluindo nomes, janela de contexto e níveis de esforço quando informados. Não há uma lista fixa de modelos: opções novas aparecem ao atualizar o catálogo. `deepseek-flash` é apenas o padrão inicial; a versão atendida por esse alias é controlada pelo provedor. Chave inválida ou falha na consulta aparece como erro, sem apresentar uma lista antiga como validada.

Para executar ferramentas, o Codebit usa o **DeepSeek Harness oficial (`dsh`)**, com transporte ACP e autenticação pela chave da API. Instalação: `npm install -g @deepseek-ai/dsh`, com Node 22.19 ou superior. Nesta máquina foi instalado o Harness `0.2.1-rc.2` e um Node `22.23.4` isolado em `%LOCALAPPDATA%\Codebit\tools`; o Node geral `22.18.0` foi preservado. A descoberta reconhece esse runtime isolado e o launcher npm. O uso do modelo é cobrado por consumo na conta DeepSeek.

- Conversa, retomada, interrupção, ferramentas, anexos e uso de contexto passam pelo ACP. Imagens são enviadas diretamente quando o Harness anuncia suporte; o caminho do arquivo acompanha os anexos.
- Os MCPs selecionados para DeepSeek ou todos os agentes são enviados à sessão, incluindo as ferramentas internas do Codebit. Stdio usa executáveis absolutos; HTTP preserva os headers configurados.
- **Executar** pede autorização para ferramentas que não sejam leituras reconhecidas. **Bypass** aprova essas operações, preservando a inspeção de comandos destrutivos do Codebit. **Planejar** permite apenas ferramentas nativas de leitura; shell e MCP ficam bloqueados nesse modo.
- Cada conversa tem um perfil isolado na pasta de dados do Codebit. Não altera a configuração global do Harness. Subagentes nativos do Harness ficam desabilitados porque não possuem um canal ACP próprio de aprovação; o Revisor do Codebit usa uma sessão de leitura separada.
- A chave passa ao processo pelo ambiente, sem ser gravada no perfil da conversa. O catálogo usa a API oficial e o Harness é direcionado ao endpoint oficial compatível com Messages.

Referências: [catálogo de modelos](https://api-docs.deepseek.com/api/list-models/) e [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

### Venice por API key

O agente **Venice** usa os modelos de texto da Venice nas conversas. Não há CLI da Venice: o Codebit roda o **Codex CLI** desta máquina com a Venice como provedor de modelo (`model_provider` próprio, API Responses em `https://api.venice.ai/api/v1`). Por isso o agente precisa do Codex CLI instalado, mas não do login da OpenAI; o uso é cobrado por consumo na conta da Venice.

- Em **Configurações → Agentes → Venice**, informe a chave e clique em **Salvar chave e consultar modelos**. Ela fica cifrada como `VENICE_API_KEY` em Secrets e serve também às imagens da Venice. O Codebit valida a chave e mostra o saldo da conta no medidor de cota do agente.
- O catálogo vem de `GET /models?type=text`, só com os modelos que usam ferramentas; os de criptografia ponta a ponta ficam de fora, porque a API Responses os recusa. A escolha da Venice para código vem primeiro e é o modelo usado quando a conversa não escolhe outro. Os modelos com níveis de raciocínio oferecem esforço baixo, médio e alto.
- Os modelos `openai-*` passam direto à API Responses da OpenAI e são os mais compatíveis com o Codex. Os demais passam por uma tradução da Venice para Chat Completions, que acrescenta o prompt de sistema da Venice; esse prompt só pode ser desligado por um campo que o Codex não envia.
- Como roda no Codex CLI, o agente tem as mesmas ferramentas, skills (com `$`), aprovações, modos e MCPs do Codex, inclusive `codebit_images`. A cota da assinatura do ChatGPT não se aplica a ele.

Referências: [API Responses da Venice](https://docs.venice.ai/guides/features/responses-api) e [modelos](https://docs.venice.ai/api-reference/endpoint/models/list).

**Estrutura:**

- `src/main/agents`: adaptadores de protocolo de cada CLI (Codex App Server, Claude Code stream-json, Devin ACP, DeepSeek ACP e Antigravity ACP). O adaptador do Antigravity combina `agy acp` com o plugin temporário de MCPs e instruções; `src/main/agy-hook.ts` encaminha as decisões de ferramentas ao Codebit pelo bridge local.
- `src/main/runtime.ts`: sessões, fila, Revisor e execuções rápidas.
- `src/main/images.ts`: provedores de imagem. `src/main/store.ts`: persistência SQLite.
- `src/main/bridge.ts` e `src/main/image-mcp.ts`: as pontes MCP internas (`codebit_images`, `codebit_social`, `codebit_discord`). `src/main/discord-tools.ts` define as ferramentas do Discord e o risco de cada chamada; `src/main/discord.ts` faz as chamadas à API.
- `src/preload`: a ponte restrita entre a interface e o processo principal.
- `src/renderer`: a interface React. Cores, raios e alturas vêm de variáveis em `src/renderer/styles/base.css`, e o CSS fica dividido por área.

O ícone (`build/icon.*`) é desenhado por `npm run icon`: um "C" no formato do colchete de código `<`, com um bit aceso na abertura. A barra lateral e a tela inicial usam o mesmo símbolo, em `src/renderer/Mark.tsx`. Pendências e ideias ficam em [BACKLOG.md](BACKLOG.md).

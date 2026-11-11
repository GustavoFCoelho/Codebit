# ADR 0010: Sub-agentes do próprio CLI ligados por padrão; ajustes do harness após a revisão

- **Status:** solicitada pelo usuário e implementada (2026-11-11)
- **Altera:** o item da ADR 0009 que mantinha "as restrições dos CLIs que impedem delegação nativa". O restante da ADR 0009 continua valendo.

## Contexto

Uma revisão do harness, feita em 2026-11-11 com o código e com os dados de uso reais (banco do Codebit e transcrições do Claude Code), mostrou:

- **A delegação nativa estava desligada à força.** O Claude rodava com `--disallowedTools Agent Task`, o Codex com `agents.enabled=false` e `features.multi_agent=false`, e todo agente recebia "Não use subagentes". A intenção do usuário era só não usar os sub-agentes do Codebit: os dois sistemas apareciam no chat com o mesmo rótulo, "Sub-agente", o que explica a impressão de que "mesmo desligados eles seguiam usando".
- **Contextos muito grandes.** Sete das 13 conversas do Claude passavam de 380 mil tokens e três estavam entre 693 mil e 873 mil. Sem sub-agentes, toda busca e leitura entra no contexto principal, que é relido a cada ação.
- **Um processo por mensagem não custa cache.** Em 267 inícios de turno, com menos de uma hora de intervalo só 15 de 220 vieram sem cache. Acima de uma hora, 34 de 34 vieram frios: 13,3 milhões de tokens reescritos, cerca de 390 mil por retomada.
- **Interromper matava o processo.** O invólucro da troca assinatura–API só fechava a sessão, sem pedir ao CLI que parasse o turno, e o fechamento não encerrava os processos filhos.
- **A interface relia a conversa inteira a cada atualização.** O maior chat tinha 4.748 entradas (4,2 MB), lidas e enviadas de novo a cada evento de qualquer tarefa.
- **A troca para a API era automática e sem teto.**
- **O Revisor nunca tinha sido usado** e, por padrão, usava o mesmo agente e modelo do autor, não recebia o diff e disparava em toda mensagem.

## Decisão

1. **Sub-agentes do CLI ligados por padrão**, com a checkbox **Sub-agentes do CLI** por conversa (`Task.nativeSubagents`; ausente significa ligado). Desligada, valem as restrições de antes. O DeepSeek Harness continua sem sub-agentes, porque os descendentes dele não têm canal de aprovação. O Revisor também não delega. No chat, as ações aparecem como "Sub-agente do Claude" ou "Sub-agente do Codex".
2. **Interromper para o turno no CLI antes de fechar a sessão**, com limite de 3 segundos. O que o turno ainda enviar nesse intervalo é descartado. Um CLI que não sai sozinho é encerrado com a árvore de processos (`taskkill /T` no Windows).
3. **Leitura incremental da conversa.** O armazenamento numera as gravações de entradas; a interface informa a última revisão lida e recebe só o que mudou. As atualizações são encadeadas: uma leitura por vez, mais uma para cobrir o que chegou no meio. O Multitarefa lê só o fim de cada conversa.
4. **Aviso de contexto grande parado:** conversas do Claude com 200 mil tokens ou mais e sem atividade há mais de uma hora avisam antes do envio.
5. **Troca para a API só com aceite.** O cartão **Continuar pela API?** aparece quando a cota acaba. O aceite vale para as mensagens seguintes do agente até a cota voltar. **Priorizar API** continua sem pergunta.
6. **Revisor:**
   - recebe o diff do turno em pastas Git, por comparação da pasta antes e depois, com índice e objetos fora do repositório;
   - a revisão automática só dispara quando o turno alterou arquivos;
   - sem configuração, sugere um agente de outro fornecedor.

## Alternativas descartadas

- **Reativar a delegação sem opção por conversa:** mais simples, mas o usuário já quis desligar sub-agentes antes e deve poder fazê-lo sabendo de qual sistema se trata.
- **Manter a sessão do CLI aberta entre mensagens:** os dados mostraram que retomar a sessão não perde o cache, então o ganho seria só de latência, com mais estado para gerenciar.
- **Teto de gasto em dólares para a API:** o Codebit não conhece o preço de cada modelo; a confirmação resolve o risco principal sem tabela de preços.
- **`git stash create` para o diff do Revisor:** não inclui arquivos novos e deixa objetos no repositório.

## Consequências

- O agente decide quando delegar. Se o uso com sub-agentes nativos piorar, a checkbox desliga por conversa; não há padrão global.
- Com Revisor ligado em pasta Git, cada envio espera um `git add -A` em índice próprio. Em repositórios com muitos arquivos novos e grandes, a leitura pode passar do limite de 30 segundos; nesse caso o Revisor fica sem diff e usa a lista de arquivos das ferramentas de edição. Em repositórios com Git LFS, o filtro do LFS roda para os arquivos alterados e guarda a cópia deles em `.git/lfs`, como um `git add` faria.
- A leitura incremental depende de toda gravação de entrada passar por `Store.put` e `Store.delete`. Uma gravação direta no banco não chegaria à interface até a conversa ser reaberta.
- Não houve teste com os CLIs reais nesta mudança: os testes usam o agente simulado.

## Não feito nesta rodada

- Uma etapa determinística depois da entrega (rodar verificação de tipos e testes e devolver as falhas ao autor), que tende a render mais que a opinião de um segundo modelo.
- Valores de secrets em MCPs ainda são resolvidos e passados na linha de comando do Claude (`--mcp-config`).
- Dividir `runtime.ts`, `App.tsx` e o IPC único; remover os restos das arquiteturas anteriores (`codebit_agents` no Codex, `roomOf`, migrações a cada abertura).

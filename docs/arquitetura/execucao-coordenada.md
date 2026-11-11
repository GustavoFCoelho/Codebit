> **Histórico:** execução coordenada removida e substituída pelo Revisor opcional. Veja a [ADR 0009](../adr/0009-revisor-opcional.md).

# Execução coordenada experimental

Implementada em 2026-11-10 para testar tarefas reais com modelos diferentes por papel.

## Como testar

1. Abra uma conversa e escolha o agente, modelo e esforço do **orquestrador** no controle normal da conversa.
2. No botão **Execução coordenada**, abaixo da mensagem, ative o módulo.
3. Escolha os agentes, modelos e esforços de **Worker** e **Revisor**. A configuração inicial copia a da conversa: não escolhe automaticamente o modelo mais barato.
4. Se desejar, selecione uma profissão para o worker. Profissões com imagens recebem o MCP de imagens configurado na conversa.
5. Mantenha **Revisar cada entrega** para o primeiro teste. Defina de 1 a 8 tentativas por subtarefa, contando a entrega inicial. O padrão é 3.
6. Opcionalmente configure modelos alternativos: entram na segunda tentativa, após uma solicitação de correção.
7. Clique em **Ver execuções** para abrir a aba **Coordenação**, ou abra essa aba diretamente no painel lateral.
8. Envie uma tarefa com resultado observável. Ao terminar, marque **Resultado aceito** ou **Resultado rejeitado** e registre o motivo.

O modo da conversa continua valendo. Em **Planejar**, o worker apenas propõe; uma proposta pode ter zero arquivos. Em **Executar** e **Bypass**, o worker pode implementar, conforme as permissões desses modos. Planejador, revisor e validação integrada usam sessões no modo de planejamento. O módulo não aprova pedidos para sair desse modo nas etapas de leitura.

Para experimentar a divisão econômica, escolha um modelo forte no agente da conversa, um worker econômico e um revisor intermediário. Compare também com o revisor forte e com o módulo desligado. Nenhuma combinação é imposta pelo produto.

## Fluxo

O motor em `src/main/orchestration/engine.ts` controla as transições; texto de conversa e menções não disparam agentes.

`planejar → executar → revisar → corrigir se necessário → validar conjunto → concluir`

- O plano é JSON validado, com até 12 subtarefas, ids únicos, critérios, escopos e dependências. O motor ordena o grafo e rejeita ciclos ou referências ausentes.
- A primeira versão executa **um worker por vez**, na pasta da conversa. Não cria branches, commits, worktrees adicionais nem publica mudanças automaticamente.
- Cada chamada abre uma sessão própria, sem id de conversa nativa anterior. Recebe um resumo limitado do histórico, os anexos atuais e o contrato da etapa. O worker recebe as entregas de suas dependências.
- A entrega contém resumo, arquivos, verificações relatadas pelo worker e ressalvas. Em execução, pelo menos um artefato é obrigatório. Os caminhos declarados precisam ficar dentro da pasta e do escopo contratados.
- Um SHA-256 versiona os arquivos declarados. Exclusões também são representadas. Links que escapam da pasta são rejeitados. Arquivos grandes são lidos em fluxo para calcular o hash.
- O revisor retorna `accepted`, `changes_required` ou `inconclusive`. Aprovação exige evidência textual para cada critério, sem achados ou cobertura pendente. Uma correção exige ao menos um achado com critério, evidência e mudança solicitada.
- O motor recalcula o hash depois da revisão e invalida o parecer se o artefato mudou.
- Uma correção volta automaticamente ao worker com o parecer completo. Parecer inconclusivo também volta como pedido de produzir as evidências faltantes. Repetir os mesmos achados não interrompe antecipadamente o ciclo: ele continua até aprovação ou até o limite de tentativas configurado. Ao esgotar esse limite, o motor bloqueia a execução e preserva as entregas e o último parecer.
- A validação integrada usa o orquestrador em contexto próprio, mesmo quando a revisão individual está desligada. Ela pode bloquear a conclusão.
- Trabalho em segundo plano mantém a etapa aberta. Aprovações e perguntas chegam à conversa principal; a fila de mensagens não é injetada no meio de um contrato coordenado.
- Interromper encerra a sessão ativa e impede iniciar novas etapas. Reiniciar o aplicativo marca execuções abertas como interrompidas; não retoma escrita automaticamente.

## Registros e avaliação

`Task.coordination` guarda opções por conversa. `Task.coordinationRun` aponta para a execução mais recente, e registros SQLite de tipo `coordination` preservam o histórico completo. Excluir a conversa remove esses registros.

A aba Coordenação mostra contratos, tentativas, arquivos, hashes, evidências, pareceres, modelos efetivamente usados, duração e avaliação do usuário. Respostas estruturadas inválidas e os erros de validação ficam disponíveis nas etapas para diagnóstico, assim como as chamadas de reformatação automática. Um erro de formato não equivale a recusa ou aprovação técnica.

Custos e tokens faturáveis aparecem como **indisponíveis**. Os adaptadores atuais não fornecem contabilidade uniforme por chamada. Ocupação da janela de contexto, quando reportada pelo CLI, é mostrada separadamente e não é somada como consumo faturável.

Para comparar configurações, registre o resultado final, defeitos que escaparam, tempo, tentativas, intervenções e consumo no painel do provedor. A classificação final do modelo não substitui sua avaliação.

## Limitações do piloto

- Verificações da entrega são relatos do worker. A revisão deve conferir evidências de forma independente; o motor valida estrutura, cobertura declarada e identidade dos arquivos, não a verdade semântica de uma aprovação.
- O hash cobre os arquivos declarados. O escopo também é uma instrução de execução; não é uma sandbox por subtarefa e não impede todo comando de terminal fora desse escopo. As permissões reais são as do CLI e do modo da conversa.
- Propostas sem arquivos são identificadas pela execução e pelo número de versão; o hash vazio não comprova sua qualidade.
- Os MCPs externos configurados na conversa não são herdados pelas etapas. O worker recebe o MCP interno de imagens quando sua profissão o habilita. Ferramentas nativas e extensões locais continuam sujeitas ao comportamento do CLI.
- Saídas precisam seguir os formatos JSON pedidos. Um documento JSON completo pode vir acompanhado de introdução, Markdown e conclusão. Múltiplos documentos são considerados ambíguos: o motor não escolhe uma aprovação entre exemplos. Se o formato ou a cobertura declarada forem inválidos, há uma chamada automática de reformatação ao mesmo papel/modelo, sem contar como nova versão do worker. Essa chamada usa modo Planejar, sem MCP de imagens, e deve preservar veredito e achados. Persistindo o erro, o fluxo falha com o diagnóstico detalhado. Há limite de 100 KB por resposta final.
- Bloqueios exigem nova orientação; não há retomada exata de um processo interrompido, workers paralelos ou revisão humana obrigatória a cada versão.

## Aprovação de planejamento revisado

O plano salvo recebe um identificador de revisão e a mensagem de origem. A resposta final de um novo turno em modo Planejar pode atualizar o plano mesmo quando o Claude não repete `ExitPlanMode`.

O painel oferece **Aprovar e executar** para planos salvos de conversas prontas ou interrompidas. Uma aprovação verifica a revisão atual e rejeita planos anteriores à última orientação. Se existe um pedido nativo ativo, a aprovação responde a ele; caso contrário, muda para o modo padrão de execução e envia a versão aprovada ao agente. Se o padrão é Planejar, usa Executar. A gravação do plano termina antes de liberar a próxima mensagem da fila.

O Claude recebe a possibilidade de alternar permissões quando inicia em Planejar, mas permanece nesse modo até aprovação explícita. Uma falha ao alternar o modo não é ignorada: o pedido permanece pendente e o modo exibido é restaurado.

## Validação

- Testes do motor: correção e escalada, dependências, cobertura de critérios, parecer desatualizado, recusas e revisão inconclusiva devolvidas ao worker, JSON com introdução e Markdown, detecção de respostas ambíguas, reformatação automática, interrupção e caminhos de artefatos.
- Testes de runtime: sessões e permissões por papel, histórico, avaliação, cancelamento e recuperação de estado.
- Regressão do planejamento: recusa inicial, revisão em texto sem novo pedido nativo, aprovação atual, rejeição de revisão antiga e execução no modo escolhido.
- Electron/Playwright: configuração pela interface, ciclo de correção completo e aprovação de plano revisado pelo painel, com capturas de tela.

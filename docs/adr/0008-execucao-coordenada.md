# ADR 0008: Execução coordenada experimental por conversa

- **Status:** Aprovada pelo usuário em 2026-11-09 e implementada em 2026-11-10
- **Relacionada:** ADR 0007; preserva a remoção de equipes permanentes e acrescenta um fluxo experimental explícito.

## Contexto

O usuário quer testar tarefas reais com um orquestrador, um worker e um revisor, com modelos independentes por papel. A pesquisa de projetos semelhantes apoia separação de responsabilidades e escolha de modelos por função, mas não demonstra uma hierarquia universal de preços nem economia automática.

## Decisão

Adicionar um módulo opcional por conversa, com o agente da conversa como orquestrador, worker e revisor configuráveis, especialização opcional do worker e escalada após uma solicitação de correção.

O motor controla contratos, dependências, entregas versionadas, revisão e validação integrada. Começa com execução sequencial. Não há equipes permanentes, comunicação livre entre agentes ou delegação recursiva. Cada etapa usa uma sessão própria e respeita as permissões da conversa; etapas de análise e revisão usam o modo Planejar.

Registros persistentes preservam tentativas e avaliações. Reinícios interrompem processos abertos sem retomar escrita. A aprovação de um plano revisado passa a ser possível pelo documento salvo e sua revisão, mesmo sem novo pedido nativo do CLI.

## Consequências

O piloto permite comparar configurações e investigar falhas sem comprometer as conversas normais. Há mais chamadas ao modelo e nenhuma promessa de redução de custo. Custos e tokens faturáveis desconhecidos são identificados como indisponíveis. A evidência semântica do revisor continua sendo uma hipótese verificável pelo usuário; JSON válido não prova qualidade.

Detalhes, uso, limites e verificações: [Execução coordenada](../arquitetura/execucao-coordenada.md).

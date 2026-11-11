# ADR 0009: Remover delegação e execução coordenada; manter um Revisor opcional

- **Status:** solicitada pelo usuário e implementada (2026-11-10)
- **Substitui:** as funcionalidades de subagentes da ADR 0007 e o experimento da ADR 0008.

## Contexto

O usuário considera a execução lenta e questiona o ganho de múltiplos agentes. Solicitou remover subagentes e execução coordenada e manter somente uma opção de Revisor para validar as entregas.

## Decisão

- Remover o motor de orquestração, a ferramenta MCP de delegação, os controles de subagentes, profissões e execução coordenada.
- Executar o trabalho na sessão principal. Manter as restrições dos CLIs que impedem delegação nativa.
- Acrescentar um Revisor opcional com agente, modelo, esforço e critérios próprios. O padrão fica desligado. Não há ativação automática pela migração de configurações antigas.
- Fora do modo Planejar, a revisão automática ocorre uma única vez depois da entrega e do trabalho em segundo plano. Planejamento e transferência de conversa não disparam revisão automática. Uma proposta pode ser revisada manualmente.
- Usar uma sessão nova no modo Planejar, sem MCPs, para conferir a entrega. O parecer é texto em Markdown com resultado, achados, evidências e limitações. Não há contratos JSON, divisão de trabalho ou ciclos automáticos de correção.
- Publicar o parecer na conversa e na aba Revisor. Registrar fonte, entrega, configuração, horários, texto e estado. Uma revisão concluída significa que o parecer foi entregue, não que o código está necessariamente aprovado.
- Preservar conversas e registros históricos. Arquivar configurações removidas no banco e retirar os campos ativos; exclusão de uma conversa continua removendo seus registros.

## Consequências

Desligado, o Revisor não acrescenta chamadas de modelo. Ligado, há apenas uma avaliação ao final, com tempo e custo adicionais. O usuário decide como tratar os achados e pode pedir correções ao agente principal. Falhas e interrupções da revisão mantêm a entrega original e são mostradas separadamente. Não há garantia de ganho de qualidade sem testes com tarefas reais.

A aprovação de planos revisados continua disponível e independente desse recurso.

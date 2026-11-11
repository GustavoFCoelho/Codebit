# Registros de decisão (ADR)

Cada arquivo registra uma decisão de arquitetura: o contexto, a decisão, as alternativas descartadas e
as consequências. Numeração sequencial; uma decisão substituída fica no lugar, com o status apontando
para a que a substituiu.

| Nº | Decisão | Status |
|---|---|---|
| [0001](0001-chamada-explicita.md) | Chamar é um ato explícito; citar não acorda ninguém | Substituída pela 0007 |
| [0002](0002-briefing-enderecada.md) | Cada membro recebe o que é para ele, não o canal inteiro | Substituída pela 0007 |
| [0003](0003-ciclo-autor-revisor.md) | O ciclo autor–revisor é uma primitiva do motor | Substituída pela 0007 |
| [0004](0004-tarefa-termina-na-entrega.md) | A tarefa só termina na entrega | Substituída pela 0007 |
| [0005](0005-registro-de-turnos.md) | Todo turno registra por que começou | Substituída pela 0007 |
| [0006](0006-especialistas-na-conversa-comum.md) | Especialistas na conversa comum: o agente propõe, o usuário encaminha | Substituída pela 0007 |
| [0007](0007-remover-equipes.md) | Remover equipes e especialistas; profissões viram predefinições de sub-agente | Parcialmente substituída pela 0009 |
| [0008](0008-execucao-coordenada.md) | Execução coordenada experimental por conversa | Substituída pela 0009 |
| [0009](0009-revisor-opcional.md) | Remover delegação e execução coordenada; manter Revisor opcional | Aceita e implementada; a restrição à delegação nativa foi alterada pela 0010 |
| [0010](0010-subagentes-nativos.md) | Sub-agentes do próprio CLI ligados por padrão; ajustes do harness após a revisão | Aceita e implementada |

Contexto comum: [docs/arquitetura/multiagentes.md](../arquitetura/multiagentes.md).

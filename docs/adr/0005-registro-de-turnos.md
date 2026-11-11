# ADR 0005: Todo turno registra por que começou

- **Status:** Implementada em 2026-11-04 e substituída pela [ADR 0007](0007-remover-equipes.md) em 2026-11-05

## Contexto
Para comparar a equipe com o trabalho solo e uma versão do motor com outra, a análise de hoje precisou
inferir quem acordou quem por padrões de texto. A memória do projeto pede "medir contra o solo"
(versões até a aprovação, achados do revisor, tempo, tokens), mas o motor não guarda a origem de cada
turno.

## Decisão
Cada `wake` grava um registro `turn` no `Store`, e o `memberEnd` completa esse registro:
```ts
interface TurnRecord {
  id: string;
  taskId: string;
  member: string;
  source:
    | "user"
    | "assign"
    | "handoff"
    | "question"
    | "round"
    | "review"
    | "deliver"
    | "background";
  from?: string; // membro ou "user"
  startedAt: string;
  endedAt?: string;
  actions: number;
  edited: boolean;
  verdict?: "APROVADO" | "CORRIGIR" | "DECIDIR";
  version?: number;
  context?: ContextUsage; // tokens, quando o CLI informa
}
```
- Não aparece no chat. O Inspector ganha um resumo por conversa: turnos por origem, turnos sem edição
  e sem chamada, e revisões por tarefa.
- O registro é apagado junto com a conversa.

## Alternativas descartadas
- **Medir lendo o texto depois:** é o que fiz agora, e é aproximado.
- **Telemetria externa:** dado de uso do usuário não sai da máquina.

## Consequências
- As metas da seção 4 de `docs/arquitetura/multiagentes.md` passam a ser contadas, em vez de estimadas.
- A carga é pequena: um registro por turno, ao lado das entradas.

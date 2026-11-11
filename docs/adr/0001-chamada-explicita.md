# ADR 0001: Chamar é um ato explícito; citar não acorda ninguém

- **Status:** Implementada em 2026-11-04 e substituída pela [ADR 0007](0007-remover-equipes.md) em 2026-11-05
- **Defeitos que resolve:** D1 e D2 de `docs/arquitetura/multiagentes.md`

## Contexto
Para quem não é coordenador, `memberEnd` junta o texto de todas as entradas do turno (`crew.replies`)
e passa por `parseHandles`. Qualquer `@handle` acorda o citado, inclusive em mensagens intermediárias,
vocativos e confirmações. No coordenador, `assignments()` aceita qualquer linha que comece com `@`, e
por isso "@playtest, recebi o roteiro" virou uma tarefa.

Na Convergence Rework, 66 de 74 respostas citavam alguém, e cerca de 41% eram confirmações sem
trabalho. Na Chaotic Build, o coordenador foi acordado cerca de 10 vezes fora da rodada, só para
responder "Recebido".

## Decisão
1. Uma chamada é **uma linha da resposta final** que começa com `@handle:` (com dois-pontos) ou
   `@todos:`, depois de marcadores de lista ou negrito opcionais. A tarefa é o resto da linha mais as
   linhas seguintes até a próxima chamada ou uma linha em branco dupla.
2. Vale para todos: coordenador, membros e especialistas em grupo. `parseHandles` continua só para a
   mensagem do usuário, onde `@` no meio da frase segue chamando, como hoje.
3. **A resposta final** é a última entrada `assistant` do turno. As anteriores recebem
   `Entry.interim = true` e nunca chamam ninguém.
4. **Sem eco ao coordenador:** se o membro tem tarefa `working` na rodada do coordenador, uma linha
   `@coord:` dele não acorda o coordenador, porque a resposta já entra pelo `closeRound`. A exceção é
   `@coord: PERGUNTA …`, que acorda o coordenador e deixa a tarefa do membro `waiting`.
5. Os especialistas chamados juntos seguem a mesma regra. A troca livre de `group` é substituída pelo
   ciclo da ADR 0003; fora de um par, cada um responde a você.

### Contrato
```ts
// src/shared/professions.ts
export function calls(
  text: string,
  members: TeamMember[],
  by: string,
): Map<string, { text: string; question?: boolean }>;
// Entry (src/shared/types.ts)
interim?: boolean; // parte intermediária de um turno de membro
```

## Alternativas descartadas
- **Manter o `@` livre e reforçar as instruções** ("não cite sem precisar"): já tentamos isso no
  coordenador, e ele continuou citando "sem querer". O texto do modelo não serve como protocolo.
- **Ferramenta MCP `handoff` para chamar:** seria mais estruturada, mas o MCP de chamada caiu com
  "fetch failed" e foi removido, e o Devin não tem MCP. A linha `@handle:` funciona nos 5 CLIs.
- **Detectar confirmações vazias e descartá-las:** é heurística, e o defeito continuaria na origem, que
  é acordar quem não foi chamado.
- **Limitar as chamadas por mensagem:** você removeu os limites. Esta decisão não limita nada, só exige
  que a chamada seja intencional.

## Consequências
- O fluxo da Animation Test continua igual: o autor escreve `@diretor-anim-2: revise a v6 em …` e o
  revisor responde `@animador: corrija …`.
- Os membros precisam aprender a sintaxe, então as instruções de `teamInstructions` e
  `expertInstructions` mudam.
- Se um membro esquecer os dois-pontos, ninguém é chamado e a resposta chega ao coordenador pelo
  fechamento da rodada. O erro pende para "não chamar", que é o lado barato.
- O editor do chat pode realçar as linhas que chamam, para você ver o que vai acordar quem.

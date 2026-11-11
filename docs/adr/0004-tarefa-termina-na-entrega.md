# ADR 0004: A tarefa só termina na entrega

- **Status:** Implementada em 2026-11-04 e substituída pela [ADR 0007](0007-remover-equipes.md) em 2026-11-05
- **Defeito que resolve:** D5 de `docs/arquitetura/multiagentes.md`

## Contexto
`memberEnd` chama `settleTask` sempre que o turno de um membro com tarefa termina. Se o membro deixou
trabalho em segundo plano (build, Monitor, espera), o turno acaba, a tarefa fica `done`, `closeRound`
chama o coordenador, e a entrega real só chega num turno posterior, iniciado pelo próprio CLI (evento
`turn` sem `busy`).

Na Animation Test o coordenador foi chamado duas vezes durante o build do rig. Ele mesmo registrou: "a
espera em segundo plano não segura a rodada aberta".

## Decisão
1. Se `crew.background > 0` quando o turno termina, a tarefa continua `working`, e o quadro mostra
   "em segundo plano".
2. O turno que o CLI inicia sozinho, quando o segundo plano termina, herda a tarefa (`crew.assigned`
   preservado). A tarefa fecha quando um turno termina com `background === 0`.
3. O mesmo vale para `waiting` (pedido de aprovação aberto): a tarefa não fecha enquanto espera você.
4. "Entregar agora" e falha continuam fechando na hora, como hoje.

## Alternativas descartadas
- **Mandar o membro esperar em primeiro plano:** desperdiça o turno e não funciona nos CLIs que têm
  trabalho em segundo plano por conta própria.
- **Temporizador para fechar a tarefa:** é um limite de tempo disfarçado, e você descartou esse tipo
  de limite.

## Consequências
- O coordenador recebe a rodada quando a entrega existe de fato.
- Um membro cujo segundo plano nunca termina segura a rodada. O status "em segundo plano" visível e o
  "Entregar agora" são a saída.

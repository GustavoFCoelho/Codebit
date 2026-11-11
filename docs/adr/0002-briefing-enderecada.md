# ADR 0002: Cada membro recebe o que é para ele, não o canal inteiro

- **Status:** Implementada em 2026-11-04 e substituída pela [ADR 0007](0007-remover-equipes.md) em 2026-11-05
- **Defeitos que resolve:** D3 e, em parte, D4 de `docs/arquitetura/multiagentes.md`

## Contexto
`briefing()` monta "Canal da equipe, desde a sua última participação" com todas as entradas `user` e
`assistant` desde o `seen`. Isso inclui as mensagens intermediárias dos outros ("Estou lendo…") e as
entregas para terceiros. `teamTranscript` corta com `slice(-24000)`, por caractere, e a chamada que
recebi nesta conversa começou no meio de uma palavra ("sa parte também pesaria…").

Quem acorda enquanto outros trabalham lê uma foto antiga do canal e responde a ela. Daí saiu, na
Convergence Rework, o vai e vem sobre "quem mede as mãos", em que cada um aceitava a proposta anterior
do outro.

## Decisão
A briefing passa a ter partes com prioridade fixa. As três primeiras nunca são cortadas:
1. avisos do Codebit (`guardNote`, entrega pedida, veredito do revisor);
2. **a tarefa**, inteira, com quem chamou e, quando houver, os critérios (ADR 0003);
3. **o que foi endereçado ao membro** desde o `seen`: mensagens do usuário para ele e linhas `@ele:`;
4. **o quadro da rodada**: membro, tarefa resumida, estado e versão;
5. **as respostas finais dos outros** desde o `seen`, sem as `interim`, da mais nova para a mais
   antiga, cortadas por mensagem, nunca no meio.

O canal completo é gravado em `<scratch>/<taskId>/canal.md` a cada entrada final. A briefing traz o
caminho com a nota "leia se precisar do histórico". O arquivo fica fora da pasta do projeto e não conta
em área nenhuma.

Um membro novo (sem `nativeId`) recebe o `brief` e as partes de 1 a 4. Para o histórico, ele lê o
`canal.md`, em vez de receber a conversa inteira colada.

## Alternativas descartadas
- **Aumentar o corte de 24 mil caracteres:** o problema não é o tamanho, e sim o conteúdo
  desatualizado e o ruído, que só aumentam com o corte maior.
- **Resumir o canal com um modelo:** custa uma chamada a cada turno, pode perder detalhes e erra de
  forma silenciosa.
- **Só a tarefa, sem nada do canal:** o revisor da Animation Test precisava ver a entrega do autor, e a
  resposta final dos outros cobre isso.

## Consequências
- As briefings ficam menores e mais estáveis, e o custo por turno cai na Chaotic Build, onde o `@docs`
  fez 90 turnos.
- A interface pode esmaecer as entradas `interim`, mas continua mostrando tudo.
- O `seen` passa a marcar "até onde li as respostas finais", com a mesma semântica de hoje.

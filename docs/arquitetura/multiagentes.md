# Multiagentes: diagnóstico e plano

> **Histórico.** Em 2026-11-05 as equipes e os especialistas foram removidos do Codebit, e as profissões
> viraram predefinições de sub-agente. A análise que levou a isso está na
> [ADR 0007](../adr/0007-remover-equipes.md). O resto deste documento descreve o desenho que existiu.

Estado em 2026-11-04. **As Fases 1, 2 e 2b foram aprovadas e implementadas no mesmo dia**, com um
pedido a mais: a troca com os especialistas de uma conversa comum vai para uma aba do painel lateral, e
na conversa principal escreve só o agente da conversa. Nas equipes, a conversa fica toda no chat. A Fase 3 ficou no BACKLOG, para quando a medição pedir. Os
detalhes da implementação estão no fim das ADRs 0003 e 0006. Este documento cobre as conversas de equipe (`Task.team`) e os especialistas de
uma conversa comum (`Task.experts`), que usam o mesmo motor (`crewTeam`, `deliver`, `wake`,
`memberEnd`, `relay` e `closeRound`, em `src/main/runtime.ts`). As decisões estão em `docs/adr/`.

## 1. O que os dados mostram

Li as cinco conversas que usaram o motor, em modo só leitura (`node:sqlite`, `readOnly`). Ficaram de
fora a "Mult-Agents Archteture", que é esta, e o período da Convergence Rework anterior aos
especialistas.

| Sessão | Modo | Mensagens do usuário | Duração | Respostas de confirmação sem trabalho* | Resultado |
|---|---|---|---|---|---|
| Animation Test | equipe com coordenador, 4 membros ativos | 6 | 4h16 | ~6% | v6 e v7 aprovadas, cada uma em 3 revisões; as duas entraram no jogo |
| Chaotic Build | equipe com coordenador, 10 membros (3 nunca agiram) | 9 | 6h24 | ~16% | M0–M3 entregues; terminou com o usuário pedindo arquivos de contexto para recomeçar |
| Convergence Rework | 4 especialistas chamados juntos | 2 | 47 min | ~41% | prancha e textos prontos; ~20 min de vai e vem no fim |
| Purple Mage | especialistas | 40 | — | 0% | um membro passou mais de 50 min num turno só, fora do circuito |

\* Respostas como "Nada mudou para mim nesta rodada", "Recebido, ninguém precisa agir" e "Desde o meu
último resumo não chegou nada novo". A contagem é por padrão de texto, então é aproximada.

### Por que a Animation Test funcionou
1. **A ordem da equipe seguia a ordem do trabalho.** O diretor escreveu a nota com os critérios, o
   animador entregou a versão, o diretor mediu, o animador corrigiu e o ciclo se repetiu até a
   aprovação. Depois vinha o coordenador, você aprovava, e por fim entrava o rig.
2. **O contrato estava num arquivo, com números.** A `v5_nota_direcao.md` trazia 10 critérios
   medidos, e os dois lados usavam os mesmos scripts (`medir_versao.py`, `conferir_chao.py`).
3. **O revisor tinha contexto próprio e media de forma independente.** Foi assim que ele achou o pé
   que andava 1,07 m num único quadro na v6.1 e a regressão da guarda na v7.1.
4. **Uma versão por turno.** Cada entrega do animador terminava o turno dele e passava pela revisão.
5. **Quase sempre só um membro trabalhava.** Por isso o canal desatualizado não chegou a atrapalhar.
6. **Você só entrava nos portões:** "aprovado" e "prossiga".

### Por que as outras pioraram (defeitos do motor, não das instruções)
- **D1. Citar alguém já o acorda.** Para quem não é coordenador, `memberEnd` passa *todo* o texto do
  turno por `parseHandles`, inclusive as mensagens intermediárias. Qualquer `@handle` vira chamada.
  - Confirmações como "@conceito-vfx, não muda nada" acordam o citado, que confirma de volta.
  - Na Convergence Rework, 66 de 74 respostas citavam alguém.
  - Até o coordenador, que só chama por linha, chamou o `@playtest` com um vocativo ("@playtest,
    recebi o roteiro"), porque `assignments()` aceita qualquer linha que comece com `@`. Ele mesmo
    admitiu duas vezes: "citei o handle sem querer".
- **D2. O coordenador é acordado fora da rodada.** Quando um membro cita `@coord` no texto, o
  coordenador acorda no meio da rodada e responde "Recebido, ninguém precisa agir". Isso aconteceu
  cerca de 10 vezes na Chaotic Build e 2 na Animation Test, onde a resposta "nada novo" chegou logo
  depois do resumo.
- **D3. Cada membro recebe o canal inteiro, e desatualizado.** O `briefing()` manda tudo desde o
  `seen`: as mensagens intermediárias ("Estou lendo…") dos outros e as entregas para terceiros. Depois
  corta com `slice(-24000)` no meio de uma palavra. A mensagem que me chamou começou em "sa parte
  também pesaria…". Quem acorda depois responde a uma versão antiga, e foi daí que veio o vai e vem
  sobre "quem mede as mãos" (18:29–18:31).
- **D4. A trava de pingue-pongue não percebe esse vai e vem.** `relay` zera o contador quando há
  edição, e os dois reescreviam a seção 7 do `DIRECAO_ANIM.md` a cada rodada.
- **D5. A tarefa fecha antes da entrega.** Se o turno termina com trabalho em segundo plano (build,
  Monitor), `memberEnd` já marca a tarefa como concluída e a rodada fecha. Na Animation Test o
  coordenador foi chamado duas vezes durante o build do rig, e ele mesmo escreveu: "a espera em segundo
  plano não segura a rodada aberta".
- **D6. Nada liga o autor ao revisor.** O ciclo que funcionou dependia de os dois se citarem
  corretamente. Na Purple Mage não havia revisor, e o `@armaduras` ficou num turno só até "fechar a
  nota".
- **D7. A composição não se encaixava no trabalho.** A Chaotic Build tinha 10 membros, 3 deles de
  animação num mod Java que nunca os usou. As áreas não batiam com o código, e o coordenador, só de
  leitura, não conseguia gravar os arquivos de contexto.

**Conclusão:** o que funcionou foi um **fluxo**: tarefa com critério, entrega, revisão e portão. Já o
canal com `@` livre, que deveria fazer a coordenação, gerou ruído. O motor precisa tratar o fluxo como
coisa dele, e o texto livre do canal deve servir só para as pessoas lerem.

## 2. Desenho alvo

```
usuário ──@/chip──▶ coordenador (ou especialista)
                       │  linhas "@handle: tarefa"         (chamada explícita, ADR 0001)
                       ▼
                   rodada ── tarefa{membro, texto, revisor?, critérios?}
                       │
        autor ──entrega──▶ revisor ──CORRIGIR──▶ autor …   (ciclo, ADR 0003)
                       │            └─APROVADO─▶ tarefa concluída
                       ▼
          rodada fecha só quando todas as tarefas foram entregues (ADR 0004)
                       ▼
                 coordenador ──▶ usuário (portão)
```

Princípios:
1. **Chamar é um ato explícito.** Só acorda alguém uma linha que começa com `@handle:` na resposta
   final, uma mensagem do usuário, o fechamento da rodada ou o veredito do revisor. Citar alguém nunca
   o acorda (ADR 0001).
2. **Cada um recebe o que é para ele.** A briefing traz a tarefa inteira, o que foi endereçado ao
   membro e o quadro da rodada. O canal completo fica num arquivo que ele pode ler, em vez de ir
   colado na mensagem (ADR 0002).
3. **O ciclo autor–revisor é do motor.** Ele sai de um par configurado e de um veredito com formato
   fixo, sem depender de os dois se citarem certo (ADR 0003).
4. **A tarefa só termina na entrega.** Trabalho em segundo plano mantém a tarefa aberta (ADR 0004).
5. **Todo turno registra por que começou**, para medir em vez de opinar (ADR 0005).

Ficam como estão, por decisão sua: não há limite de tempo nem de chamadas; nas conversas comuns, o
agente não chama especialistas sozinho; e o "Entregar agora" continua existindo.

## 3. Plano em fases

### Fase 1: roteamento (ADRs 0001, 0002, 0004 e 0005). É o maior retorno com o menor risco.
| Parte | Onde | O quê |
|---|---|---|
| Chamada explícita | `src/shared/professions.ts` | `calls(text, members, by)`: só valem linhas `@handle:` (com dois-pontos) ou `@todos:`. Substitui `assignments()` no coordenador e `parseHandles` nas respostas dos membros. `parseHandles` continua só para mensagens do usuário. |
| Só a resposta final chama | `runtime.ts` `memberEnd` | Lê só a última entrada `assistant` do turno. As anteriores ganham `Entry.interim = true`. |
| Coordenador sem eco | `runtime.ts` `memberEnd`/`relay` | Se o membro tem tarefa aberta na rodada do coordenador, a linha `@coord:` dele não acorda o coordenador: a resposta já entra pelo fechamento da rodada. Pergunta que bloqueia o trabalho usa `@coord: PERGUNTA …` e acorda. |
| Briefing endereçada | `runtime.ts` `briefing`/`teamTranscript` | Ordem: avisos do Codebit, tarefa inteira, mensagens endereçadas ao membro, quadro da rodada e respostas finais dos outros, resumidas. Corte por mensagem, nunca no meio. Canal completo em `<scratch>/<task>/canal.md`, com o caminho na briefing. |
| Tarefa até a entrega | `runtime.ts` `memberEnd`/`settleTask` | Com `crew.background > 0`, a tarefa continua `working`. Ela fecha no turno que termina sem trabalho em segundo plano. |
| Registro de turnos | `types.ts`, `store` | Registro `turn`: membro, origem (`user`, `assign`, `handoff`, `round`, `review`, `deliver`, `background`), quem chamou, início, fim, ações e se editou arquivo. |
| Instruções | `src/main/extensions.ts` | "Para chamar, escreva uma linha `@handle: pedido`. Para responder a quem chamou, só responda, que o Codebit entrega. Não escreva confirmação sem conteúdo." |

Critério de aceite da Fase 1, verificado com testes no agente falso (`tests/fixtures/agent.mjs`):
- uma resposta que cita `@b` no meio do texto ou como vocativo (`@b, ok`) não acorda `b`;
- o coordenador, com uma rodada aberta, só é acordado pelo fechamento dela ou por `@coord: PERGUNTA`;
- uma tarefa cujo turno termina com segundo plano não fecha a rodada;
- a briefing nunca corta a tarefa e nunca começa no meio de uma mensagem;
- o fluxo da Animation Test continua passando: autor chama o revisor com `@diretor: revise a v6`, o
  revisor devolve `@animador: corrija…`, depois aprova, e a rodada fecha com o coordenador.

### Fase 2: ciclo autor–revisor (ADR 0003)
- `Team.reviews: { author, reviewer }[]` e, no catálogo, `Profession.reviews?: string[]` como par
  padrão: `diretor-anim` → `animador`; `revisor-design` → `roupas` e `armaduras`; `qa` → desenvolvedores.
- Quando a tarefa do autor termina, o motor manda ao revisor uma chamada `review` com a resposta final
  do autor e o caminho dos critérios.
- O revisor começa a resposta com `APROVADO`, `CORRIGIR` ou `DECIDIR`:
  - `CORRIGIR` volta ao autor como nova tarefa na mesma rodada;
  - `DECIDIR` leva a questão ao coordenador, ou a você nos especialistas.
- Instrução de "uma versão por tarefa" para trabalho visual: cada versão termina o turno e passa pela
  revisão. É isso que resolve o caso Purple Mage sem limite de tempo.
- Especialistas chamados juntos (`@armaduras @revisor-design`): se houver par entre eles, o motor roda
  o ciclo; os demais trabalham em paralelo e cada um responde a você. Eles deixam de conversar
  livremente entre si (troca de `group`).
- Na interface, o quadro da rodada mostra "v6 · revisão 3 · CORRIGIR", e o editor da equipe ganha os
  pares.

### Fase 2b: especialistas na conversa comum (ADR 0006)
Esta fase depende das Fases 1 e 2.
- **Cartões:** na conversa comum, as linhas `@handle:` do agente principal ou de um especialista
  viram cartões "Encaminhar a @x". A tarefa é editável e nada roda antes do clique.
- **A tarefa é o brief:** ela chega inteira ao especialista.
- **Ciclo automático:** encaminhar ao autor de um par abre o ciclo com o revisor.
- **Agente principal sem eco:** ele não é acordado pelas entregas e lê só as respostas finais na sua
  próxima mensagem.
- **Escopo das propostas:** o agente só propõe especialistas que já estão na conversa.

| Onde | O quê |
|---|---|
| `runtime.ts`, fim do turno principal (`finish`) | `calls()` na resposta final, que gera entradas `handoff` |
| `runtime.ts` `expertsSend` | Aceita o envio vindo do cartão e abre o ciclo quando há par. O `group` livre sai. |
| `runtime.ts` `expertContext` | Só respostas finais e vereditos, cortados por mensagem |
| `extensions.ts` | `mainExpertNote`: os especialistas da conversa, a sintaxe e "você propõe, o usuário encaminha" |
| `types.ts`, `preload/index.ts` | `Entry.handoff`, `task.handoff` e `task.discardHandoff` |
| renderer | Cartão de passagem, com "Encaminhar todos" e o revisor que vai revisar |

Critério de aceite:
- `@armaduras: v004…` na resposta do agente gera um cartão, e nada roda;
- o clique acorda o `@armaduras` com a tarefa inteira;
- com o par, o revisor é chamado sozinho; `CORRIGIR` volta ao autor; `APROVADO` para no usuário;
- o agente principal não acorda em nenhuma dessas etapas;
- `@docs:` na resposta de um especialista gera um cartão, não uma chamada.

### Fase 3: só se a medição da Fase 1 e da 2 pedir
- **Receitas de equipe por tipo de trabalho:** "Animação" (diretor ⇄ animador → rig), "Software"
  (coordenador → dev ⇄ revisor → docs), "Vestuário" (modelador ⇄ revisor de design → encaixe →
  física). Cada receita guarda membros, pares e áreas típicas.
- **Decisões pendentes como objeto:** o coordenador registra "D23: 4 criaturas (padrão)". Assim, um
  "prossiga" seu aceita explicitamente os padrões mostrados, em vez de deixá-los implícitos.
- **Conferência antes de começar:** avisar se um membro tem 0 arquivos na área ou se o coordenador só
  lê quando a tarefa pede escrita.

## 4. Como medir

Use o registro `turn` da ADR 0005 e compare com os números da seção 1.
- **Confirmações sem trabalho:** abaixo de 10% das respostas (hoje ~41% na Convergence Rework e ~16%
  na Chaotic Build).
- **Turnos acordados por menção:** zero.
- **Coordenador acordado fora do fechamento da rodada, de você ou de uma pergunta:** zero.
- **Animation Test refeita com a Fase 2:** o mesmo número de versões até a aprovação, com menos
  mensagens suas e sem o "o animador parou no meio".

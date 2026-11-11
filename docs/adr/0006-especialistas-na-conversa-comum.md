# ADR 0006: Especialistas na conversa comum: o agente propõe, o usuário encaminha

- **Status:** Implementada em 2026-11-04 e substituída pela [ADR 0007](0007-remover-equipes.md) em 2026-11-05
- **Depende de:** ADR 0001 (sintaxe `@handle:`), 0002 (briefing endereçada) e 0003 (ciclo autor–revisor)

## Contexto
Desde 2026-11-04, nas conversas comuns, só o usuário chama especialistas: com `@` ou pelo chip. O
agente principal perdeu a ferramenta `call_specialists`, porque a qualidade caiu com a autonomia. A
Purple Mage mostra o custo desse arranjo:
- **O usuário virou o mensageiro do ciclo.** Entre 19:44 e 20:23 foram quatro mensagens só para passar
  a vez: "@revisor-design veja…", "@armaduras analise as críticas…", "@revisor-design" vazio e
  "@armaduras" vazio.
- **As propostas do agente não chegavam a ninguém.** Às 17:54 e às 20:15 o agente escreveu
  "@armaduras: faça a v004…". Numa conversa comum essas linhas não chamam ninguém, e nada avisa. O
  usuário precisou apontar: "os especialistas não estão sendo chamados".
- **O agente prometeu o que não podia fazer:** "quando ele entregar, chamo o @revisor-design".

As três chamadas autônomas que existiram (duas na Purple Mage e uma na Convergence Rework) funcionaram
em si. A queda de qualidade veio de outras causas:
- o grupo de quatro especialistas da Convergence Rework se atropelando (D1 e D3);
- o corte por tempo no meio da dragona v001;
- a falta de revisor até o usuário chamar um.

A amostra é pequena, então isso é indício, não prova.

## Decisão
### Papéis
- **Agente principal:** é dono da conversa e do contexto. Faz o trabalho que não é de especialista,
  propõe passagens e consolida quando o usuário escreve para ele.
- **Especialista:** faz uma tarefa concreta na área dele e responde ao usuário.
- **Revisor do par:** revisa cada versão do autor. É o único encadeamento automático.
- **Usuário:** é o portão. Encaminha as propostas com um clique e aprova as entregas.

### Mecanismos
1. **Proposta de passagem (cartão).**
   - Numa conversa comum, uma linha `@handle:` da resposta final do agente principal vira um cartão
     **"Encaminhar a @armaduras"**. O cartão traz a tarefa editável, o revisor que vai revisar quando
     houver par, e os botões **Encaminhar**, **Editar** e **Descartar**.
   - Nada roda antes do clique.
   - Várias linhas viram vários cartões, com "Encaminhar todos".
   - O mesmo vale para as linhas `@handle:` na resposta final de um especialista, como "@docs: registre
     a v003".
2. **A tarefa é o brief.** O texto do cartão chega inteiro ao especialista, como item 2 da briefing
   (ADR 0002). Quem escreve é o agente principal, que tem o contexto, então o especialista não começa
   do zero. Na Purple Mage, o `@armaduras` passou uns 12 min só lendo para se situar. As instruções
   pedem quatro partes: o que fazer, arquivos de entrada, critério de pronto e o que entregar.
3. **Ciclo autor–revisor (ADR 0003).** Se a conversa tem o par (por exemplo `@armaduras` ⇄
   `@revisor-design`), encaminhar ao autor abre o ciclo.
   - O revisor é chamado sozinho a cada versão.
   - `CORRIGIR` volta ao autor.
   - `APROVADO` ou `DECIDIR` vêm ao usuário.
4. **Retorno sem eco.** A entrega final vai para o chat. O agente principal a lê na próxima mensagem do
   usuário (`expertContext`), só com as respostas finais e os vereditos, cortados por mensagem. O agente
   principal **não é acordado** pela entrega, e assim não há laço entre ele e o especialista.
5. **Quem o agente pode propor:** só os especialistas que já estão na conversa (`Task.experts`), sem o
   catálogo inteiro nas instruções. Para entrar um especialista novo, o usuário o chama ou o adiciona
   pelo chip. Isso evita o desfile de especialistas.

### Invariantes (o que impede laços)
- **I1.** Na conversa comum, nenhum agente acorda outro. A exceção é autor → revisor → autor, dentro de
  um ciclo que o usuário abriu.
- **I2.** O agente principal só trabalha quando o usuário escreve para ele.
- **I3.** Todo ciclo termina em `APROVADO`, `DECIDIR`, "Entregar agora" ou "Parar".
- **I4.** Fora de um ciclo, uma linha `@handle:` vira cartão, nunca execução.

### Contrato
```ts
// src/shared/types.ts
Entry.kind: … | "handoff";
Entry.handoff?: {
  member: string; // handle do especialista proposto
  text: string; // tarefa, editável até o envio
  by: string; // "main" ou id do especialista que propôs
  state: "proposed" | "sent" | "discarded";
  reviewer?: string; // par de revisão que será aberto
};
// IPC (lembre de liberar em src/preload/index.ts)
task.handoff(taskId: string, entryId: string, text?: string): void; // encaminha
task.discardHandoff(taskId: string, entryId: string): void;
// src/main/extensions.ts
mainExpertNote(experts: Team): string; // só quando Task.experts tem membros
```
- A ADR 0005 grava `source: "handoff"` e registra se o cartão foi encaminhado sem edição, editado ou
  descartado.

## Alternativas descartadas
- **Voltar ao `call_specialists` autônomo:** você tirou essa ferramenta por qualidade, e o portão
  devolve o seu julgamento a um custo baixo, de um clique. Ela vira opção, e só depois de medir (veja
  abaixo).
- **Deixar como está (só `@` do usuário):** funciona, mas você continua de mensageiro do ciclo, e as
  linhas `@handle:` do agente continuam falhando em silêncio.
- **Acordar o agente principal a cada entrega para consolidar (o retorno automático removido):** isso
  reabre o laço entre agente e especialista, e cada entrega custa um turno do agente. A consolidação
  acontece quando você escreve.
- **"Modo especialista" dentro da sessão do agente principal**, com instruções e skills da profissão
  no mesmo contexto: não tem custo de passagem, mas perde o efeito que deu certo, o revisor com
  contexto próprio. Pode servir para tarefas pequenas; está fora desta decisão.

## Consequências
- **Animation Test refeita numa conversa comum:**
  1. você pede ao agente;
  2. ele propõe `@diretor-anim: nota da v7 com critérios` e você encaminha;
  3. o diretor entrega e propõe `@animador: v7 pela nota`, e você encaminha;
  4. o ciclo animador ⇄ diretor corre sozinho até `APROVADO`;
  5. você aprova.

  São dois cliques e uma aprovação.
- **Purple Mage de 19:44 a 20:23:** as quatro mensagens de repasse viram um clique.
- O agente principal aprende a sintaxe e passa a dizer o que de fato acontece ("propus ao
  @armaduras"), em vez de prometer chamar.
- **Ainda não implementado:** uma chave por conversa, "Encaminhar propostas sem perguntar", desligada
  por padrão (veja o BACKLOG). Mesmo ligada, as invariantes I2 e I3 continuam valendo, então o pior caso é uma leva de
  especialistas por mensagem sua. Recomendo só oferecer a chave quando a ADR 0005 mostrar que pelo
  menos 80% dos cartões são encaminhados sem edição.

## Como ficou na implementação (2026-11-04)
- O cartão é uma entrada `handoff` do chat. O proposto pelo agente da conversa fica na conversa
  principal; o proposto por um especialista fica na aba **Especialistas**, junto da resposta dele. Uma
  faixa acima da mensagem avisa as propostas abertas, com "Encaminhar todas".
- Encaminhar grava também a mensagem do usuário para o especialista (`to`), para a aba lateral e o
  agente principal verem o que foi pedido.
- A nota `mainExpertNote` vai na mensagem do agente principal quando a lista de especialistas muda ou
  quando a sessão dele é nova (`Team.told`).
- **Pedido do usuário na aprovação:** a troca com os especialistas saiu da conversa principal para a aba
  **Especialistas** do painel lateral. Na conversa principal escrevem só o agente da conversa, além do
  usuário, do Codebit e das aprovações. Numa equipe, isso valeu por algumas horas (aba **Equipe**) e
  voltou atrás a pedido do usuário no mesmo dia: a conversa de equipe fica toda no chat, e o resumo de
  turnos foi para a barra da equipe.

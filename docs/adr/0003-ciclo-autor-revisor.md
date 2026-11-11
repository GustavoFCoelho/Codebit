# ADR 0003: O ciclo autor–revisor é uma primitiva do motor

- **Status:** Implementada em 2026-11-04 e substituída pela [ADR 0007](0007-remover-equipes.md) em 2026-11-05
- **Defeito que resolve:** D6 de `docs/arquitetura/multiagentes.md`

## Contexto
A Animation Test foi a única sessão que deu certo, e o centro dela foi um ciclo:
1. o diretor escreve critérios medidos num arquivo;
2. o animador entrega uma versão por turno;
3. o diretor mede com os próprios scripts;
4. o animador corrige;
5. o ciclo se repete até "aprovado", e só então a entrega vai a você.

Isso aconteceu porque os dois se citaram corretamente, sem nada no motor garantindo o ciclo. Na Purple
Mage não havia revisor, e um membro ficou mais de 50 min num turno só até "fechar a nota". O plano
original já apontava o contexto próprio do revisor como o efeito real nº 1 das profissões.

## Decisão
1. **Pares de revisão:** `Team.reviews: { author: string; reviewer: string }[]`. Na criação, o padrão
   vem de `Profession.reviews?: string[]`, que lista as profissões que esta revisa. O editor da equipe
   mostra e permite mudar.
2. **Revisão automática:** quando a tarefa de um autor com par termina (ADR 0004), o motor manda ao
   revisor uma chamada `review` com a resposta final do autor, os arquivos que ele alterou e o caminho
   dos critérios, se a tarefa tiver.
3. **Veredito com formato fixo:** a primeira linha da resposta do revisor é `APROVADO`, `CORRIGIR` ou
   `DECIDIR`.
   - `CORRIGIR`: o resto vira nova tarefa do autor na mesma rodada, e a versão sobe (v6 → v6.1).
   - `APROVADO`: a tarefa fica `done`.
   - `DECIDIR`: vai ao coordenador, ou a você nos especialistas, com a questão.
   - Sem veredito reconhecível: trata como `DECIDIR`.
4. **Uma versão por tarefa:** a instrução do autor diz para terminar o turno a cada versão entregue,
   para a revisão ver. Isso não é um limite de tempo, e sim o tamanho da unidade de trabalho.
5. **Critérios opcionais:** a tarefa pode trazer `criteria: string` (caminho). O revisor que escreveu
   a nota de direção grava ali, e o autor lê dali.
6. **Especialistas:** se você chama juntos um autor e o revisor dele, o motor roda o ciclo e entrega a
   você a versão aprovada, ou o `DECIDIR`.

### Contrato
```ts
// src/shared/types.ts
interface Team { reviews?: { author: string; reviewer: string }[] }
interface Profession { reviews?: string[] } // handles das profissões revisadas
interface TeamRound {
  tasks: {
    member: string;
    text: string;
    status: "working" | "review" | "done" | "failed" | "waiting";
    version?: number;
    reviews?: number;
    criteria?: string;
  }[];
}
```

## Alternativas descartadas
- **Deixar o ciclo nas instruções** ("chame o revisor ao terminar"): é o que existe hoje, e funcionou
  numa sessão em quatro.
- **Revisor de outro fornecedor por padrão:** é bom para pegar o que o mesmo modelo deixa passar, mas
  hoje o "Modelo dos membros" põe todos em Claude Opus. Fica como opção da equipe, não do motor.
- **Limite de revisões por tarefa:** você removeu os limites. O quadro mostra "revisão n" para você e
  o coordenador decidirem. Um teto, como levar a você depois de N `CORRIGIR`, depende da sua decisão
  (veja abaixo).

## Consequências
- O padrão que deu certo vira o padrão, e os pares do catálogo já o trazem prontos.
- O revisor gasta um turno por versão, como na Animation Test. Esse é o custo esperado.
- **Decidido na implementação:** nenhum teto de `CORRIGIR`. O quadro mostra a entrega e a revisão de
  cada tarefa, e "Entregar agora" ou "Parar" encerram o ciclo.

## Como ficou na implementação (2026-11-04)
- Os pares ficam no próprio membro (`reviews`, herdado de `Profession.reviews`), em vez de uma lista
  `Team.reviews` separada: o editor da equipe e o catálogo mostram o campo **Revisa as entregas de**, e
  `reviewerOf` acha o revisor de cada autor, também para um segundo membro da mesma profissão
  (`animador-2`). Membros e catálogos salvos antes dos pares usam os padrões do catálogo.
- Pares padrão: `diretor-anim` → `animador`; `revisor-design` → `roupas`, `armaduras` e `equipamentos`;
  `revisor` (de código) → os desenvolvedores (`front`, `back`, `dados`, `ia`, `gameplay`, `engine`,
  `hud`); `diretor-video` → `editor`, `motion`, `colorista` e `som-video`. O `revisor` entrou no lugar do `qa` porque o ofício dele é revisar mudanças; o `qa` escreve
  testes.
- Na equipe, o ciclo nasce das tarefas do coordenador. Uma chamada direta do usuário a um autor não abre
  ciclo; chamar o autor junto com o revisor, sim.

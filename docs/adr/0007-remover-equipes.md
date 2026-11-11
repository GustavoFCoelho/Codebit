# ADR 0007: Remover equipes e especialistas; profissões viram predefinições de sub-agente

- **Status:** Aceita e implementada (2026-11-05)
- **Substitui:** ADRs 0001 a 0006

## Contexto
Depois das Fases 1, 2 e 2b, o usuário fez uma rodada nova em equipe (Animation Designer, 05/11, com o
registro de turnos ligado) e a impressão foi de "trabalho pior gastando mais uso". A análise dos dados
confirmou:

- **A revisão não pegou nada.** Foram 4 revisões e 4 `APROVADO`, nenhum `CORRIGIR`. Uma delas aprovou uma
  confirmação de pausa. Os defeitos que importavam (a pega com uma mão depois de um golpe de duas, o giro
  sem esforço) foram vistos pelo usuário, e a coreografia rejeitada tinha saído da nota de direção do
  próprio "diretor".
- **O título não mudava o comportamento.** Eram quatro Claude Opus xhigh com as mesmas ferramentas: o
  "diretor" media as mesmas grandezas que o animador e chegava aos mesmos números. Os agentes medem o que
  dá para medir; peso, impacto e leitura de movimento continuaram sendo julgamento do usuário.
- **Houve trabalho que um agente sozinho não teria:** três membros lendo a mesma especificação, três
  turnos só para confirmar uma pausa, nove turnos de perguntas e respostas entre membros e o pedido do
  usuário reescrito duas vezes no caminho.
- **O custo se multiplicava pelo contexto de cada membro.** Diretor com 846k, rig com 723k e animador com
  até 866k; cada ação relê o contexto inteiro. A estimativa de releitura (ações × contexto) deu cerca de
  38% do uso para quem não animou.
- **O que foi real era pouco:** paralelismo em partes independentes e um levantamento técnico bem feito
  pelo rig, coisas que sub-agentes também fazem.

Os sub-agentes do Codebit já cobrem os ganhos reais: rodam em paralelo (até 8), cada um com contexto
limpo, e podem usar outro CLI e modelo por conversa, para uma segunda opinião de outro fornecedor. O
"fetch failed" de 5 minutos, um dos motivos das equipes, foi corrigido em 20/10.

## Decisão
1. Saem as conversas de equipe, os especialistas, os cartões de proposta, o ciclo autor–revisor no
   motor, a jurisdição por áreas (as checagens de edição nos cinco CLIs), o registro de turnos e as
   equipes salvas.
2. O catálogo de profissões fica como **predefinições de sub-agente**: nome, identificador, tema, ofício,
   skills e geração de imagens. Sai o CLI, o modelo, o esforço e as áreas por profissão: o sub-agente usa
   a configuração de sub-agentes da conversa.
3. `run_subagents` aceita `profissao` em cada tarefa, com a lista do catálogo no esquema da ferramenta. O
   sub-agente recebe o ofício nas instruções e, se a profissão gera imagens, o `codebit_images`, com as
   imagens indo para a conversa.
4. As conversas de equipe salvas são migradas na abertura do Codebit: o coordenador, ou o primeiro
   membro, vira o agente da conversa com a sessão que tinha; sem sessão, o agente recebe o histórico na
   próxima mensagem. O histórico fica, com o @ de quem escreveu cada mensagem. Os registros de turno, os
   cartões de proposta e os canais em arquivo são apagados.

## Alternativas descartadas
- **Só esconder as equipes:** reversível e barato, mas mantinha o maior pedaço do motor (`runtime.ts`
  passou de cerca de 4.200 para 2.350 linhas) para algo que não dava ganho.
- **Manter e corrigir o motor** (revisão só com versão, botão de pausa, revisor com contexto limpo e outro
  modelo): resolveria parte do desperdício, mas não o problema central de serem o mesmo modelo com
  títulos diferentes. O revisor com contexto limpo e outro modelo já existe como sub-agente.

## Consequências
- O agente da conversa decide quando delegar e para que ofício; o usuário continua dirigindo o trabalho
  criativo.
- O estado anterior do código ficou num arquivo fora do repositório
  (`%TEMP%\codebit-equipes-snapshot-2026-11-05.tar.gz`), além do histórico desta conversa.
- O catálogo continua editável em **Configurações → Profissões**.

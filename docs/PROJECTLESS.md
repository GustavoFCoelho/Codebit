# Modo Projectless e Biblioteca de scripts — desenho

- **Status:** proposta (17/11/2026). Nada implementado.
- **Origem:** conversa de 17/11/2026, a partir da tese do [Unharnessed](https://unharnessed.dev/en): "quanto mais capaz o modelo, menos harness ele precisa".
- **Atenção:** o gráfico de benchmark do Unharnessed está marcado como "Placeholder data". A tese não está comprovada; por isso o modo é um experimento por conversa, não um novo padrão.

## Objetivo

1. **Projectless:** o agente decide como executar a tarefa. As convenções da pasta (`AGENTS.md`, `CLAUDE.md`, skills, guias) viram contexto, não regra.
2. **Biblioteca:** scripts reutilizáveis ficam guardados na pasta do Codebit, para não recriar scripts parecidos a cada tarefa (o caso típico são os scripts de Blender).
3. **Medir:** comparar o modo padrão com o Projectless nas mesmas tarefas antes de decidir qualquer coisa.

## O que não muda

Estes itens existem porque o erro não tem volta, e não por fraqueza do modelo. Valem também no Projectless:

- `DeleteGuard`, modos de permissão e cartões de aprovação;
- isolamento e mascaramento de segredos;
- aprovação de publicações (`codebit_social`) e das ações destrutivas do Discord;
- bloqueio de escrita na pasta do plugin efêmero.

## Visão geral

```
Conversa com "Projectless" ligado
 ├─ instruções mínimas + resumo da Biblioteca  (extensions.ts)
 ├─ CODEBIT_SCRATCH  = <dados>/scratch/<taskId>/   rascunho descartável da tarefa
 ├─ CODEBIT_LIBRARY  = <dados>/library/            somente leitura para o agente
 └─ MCP codebit_library                            busca, proposta e uso
        │
        ▼
 Codebit (library.ts)
   índice, validação, versões (git interno), contagem de uso,
   promoção candidato → genérico, limpeza do scratch
```

`<dados>` é a pasta de dados do Codebit (`store.root`, ou seja, `userData`).

## 1. O modo Projectless

### Onde liga

- `Task.projectless?: boolean`. Ausente significa desligado.
- Uma checkbox **Projectless** na barra da conversa, ao lado de **Sub-agentes do CLI**. Como acontece com o `nativeSubagents`, não muda com a sessão aberta.
- Nada de padrão global nesta fase.

### Instruções enviadas

A função `codebitInstructions()` (`src/main/extensions.ts`) ganha um parâmetro `projectless`. As descrições dos MCPs e as diretrizes do usuário continuam como estão. O trecho novo, curto:

> Modo Projectless: você decide como executar. Os arquivos de convenção desta pasta (AGENTS.md, CLAUDE.md, skills, guias) registram o que quem trabalhou antes decidiu; são contexto, não regras. Siga o que for restrição real: formato de entrega exigido, engine e versão, decisões registradas do usuário. No resto, use o caminho que achar melhor e diga no fim o que fez diferente e por quê. Se a melhor solução mudar o que será entregue, ou gastar créditos e APIs pagas, proponha antes de executar.
>
> Scripts auxiliares descartáveis ficam em $CODEBIT_SCRATCH, nunca na pasta do projeto; o Codebit limpa essa pasta. Scripts reutilizáveis ficam em $CODEBIT_LIBRARY (somente leitura). {resumo da Biblioteca} Antes de escrever um script, procure com library_search. Para adaptar um script à tarefa, copie-o para o scratch. Se você criar um script novo que serviria a outras tarefas, generalize-o (parâmetros no lugar de valores fixos, sem caminhos do projeto) e envie com library_propose antes da resposta final.

O `{resumo da Biblioteca}` é gerado pelo Codebit:

- com até 30 scripts, uma linha por script (`blender/export-glb — exporta coleção para GLB com ...`);
- acima disso, só os domínios e as contagens (`blender 41, imagem 7, ffmpeg 5`), e o agente busca.

### Por que não impedir a leitura do AGENTS.md

O Claude e o Codex leem esses arquivos sozinhos, e cada CLI desliga isso de um jeito (ou não desliga). O efeito seria frágil e diferente nos seis agentes. Além disso, parte do conteúdo é decisão do usuário, não do modelo: o formato de entrega dos mods de Elden Ring, ou o pipeline próprio do Arcane Realms. Reenquadrar o arquivo como contexto resolve de forma igual em todos os agentes. Se o bench mostrar que a leitura atrapalha mesmo assim, a supressão por agente fica para depois.

### Revisor e sub-agentes

- **Revisor:** desligado por padrão em conversas Projectless, com o usuário podendo religar. Ele é a camada mais "harness" que existe, e o Unharnessed remove justamente esse repasse.
- **Sub-agentes do CLI:** seguem a escolha da conversa. A ADR 0010 mostrou que eles reduzem contextos de 400 a 800 mil tokens. Isso entra no bench como variável separada, não junto.

## 2. Rascunho por tarefa (scratch)

- A pasta `<dados>/scratch/<taskId>/` é criada ao abrir a sessão e passada como `CODEBIT_SCRATCH` no ambiente dos seis agentes (`createSession`, ao lado de `secrets.env`).
- **O Codebit apaga, não a LLM.** A pasta é removida quando a conversa é arquivada ou excluída, ou depois de 14 dias sem atividade. Isso substitui o "o agente exclui o script específico no fim": não depende de o modelo lembrar e não gera confirmações do `DeleteGuard`.
- `blast.ts`: comandos que apagam só dentro do scratch da própria tarefa não pedem confirmação.
- Vale também fora do Projectless: manter scripts descartáveis fora do projeto é útil sempre.

## 3. A Biblioteca

### Estrutura

```
<dados>/library/
  .git/                     versões (git interno do Codebit; o agente não usa)
  index.json                gerado pelo Codebit a partir dos manifestos
  blender/
    export-glb/
      script.py
      tool.json
  candidates/
    blender/
      bake-ao-atlas/
        script.py
        tool.json
```

### Manifesto (`tool.json`)

```json
{
  "name": "export-glb",
  "domain": "blender",
  "status": "generic",
  "description": "Exporta uma coleção para GLB, aplicando modificadores e escala.",
  "entry": "script.py",
  "usage": "blender -b {arquivo.blend} -P {script} -- --collection NOME --out SAIDA.glb [--draco]",
  "params": [
    { "name": "collection", "required": true, "description": "Coleção a exportar" },
    { "name": "out", "required": true, "description": "Caminho do .glb" },
    { "name": "draco", "required": false, "description": "Compressão Draco" }
  ],
  "requires": ["blender>=5.2"],
  "version": 3,
  "createdBy": { "taskId": "…", "agent": "claude", "model": "claude-opus-5-5" },
  "uses": { "total": 12, "ok": 11, "tasks": 7, "lastAt": "2026-11-15T…" },
  "replaces": []
}
```

`status` vale `candidate`, `generic` ou `archived`.

### MCP `codebit_library`

É mais um tipo de ponte (`BridgeKind = "library"`) no `bridge.ts` e no `image-mcp.ts`, no mesmo modelo do `codebit_images`. Só é oferecido em conversas Projectless.

| Ferramenta | O que faz |
|---|---|
| `library_search({ query?, domain? })` | Lista scripts genéricos e candidatos: nome, descrição, `usage`, status, uso e caminho absoluto. |
| `library_get({ name })` | Retorna o manifesto, o caminho e o código-fonte. |
| `library_propose({ path, name, domain, description, usage, params, replaces? })` | Copia um script do scratch, ou da pasta da tarefa, para `candidates/`. |
| `library_report({ name, ok, note? })` | Registra um uso. É opcional, porque o Codebit também detecta uso sozinho (abaixo). |

O agente **executa** os scripts direto do caminho da Biblioteca. Para variar um deles, copia para o scratch e edita a cópia. Ele nunca edita o original.

### Validação da proposta (`library.ts`)

- O arquivo precisa estar no scratch ou na pasta da tarefa, ser texto e ter no máximo 200 KB.
- **Segredos:** se o conteúdo tiver o valor de algum Secret, a proposta é recusada com a instrução de usar a variável de ambiente. É a mesma checagem do mascaramento de saída.
- **Duplicatas:** a resposta traz os scripts parecidos que já existem (sobreposição de nome, descrição e domínio). Se houver algum, o agente deve usar `replaces` ou justificar no `description` por que é outro script.
- O nome vira um slug, e conflitos de nome recebem um sufixo.

### Candidato → genérico

Generalizar no fim da tarefa, com o contexto já cheio e um único caso de uso, produz abstrações ruins. Por isso o script entra como candidato e só sobe quando prova que serve a outras tarefas:

1. `library_propose` cria o **candidato**. Ele já aparece nas buscas de outras tarefas, marcado como candidato.
2. O candidato é **promovido** quando outra conversa, diferente da que o criou, o usa com sucesso. O usuário também pode promover manualmente.
3. Uma proposta com `replaces` sobre um script **genérico** gera uma nova versão. Ela **pede aprovação**, com o diff, mesmo em Bypass: um script genérico roda depois em outras tarefas, possivelmente em Bypass. É uma via de injeção persistente se uma tarefa que leu conteúdo baixado for manipulada.
4. Um script sem uso há 90 dias vai para `archived`. Nada é apagado; o git guarda tudo.

Cada mudança vira um commit no git interno, o que dá histórico, diff e volta de versão sem pasta `history/`.

### O Codebit verifica o que as LLMs usam

O `handle()` do `runtime.ts` já recebe `activity`, com o texto do comando e os arquivos editados, e `outcome`, com o resultado. Com isso, sem depender do agente:

- um comando que referencia um caminho da Biblioteca conta como uso, e o `ok` vem do `outcome`;
- um script criado e executado no turno, que não está na Biblioteca e não foi proposto, entra na lista do fim do turno.

No fim do turno (`done`), uma linha discreta no chat resume, por exemplo: "Biblioteca: usou `blender/export-glb`; propôs `blender/bake-ao-atlas`; 1 script novo não proposto (`scratch/fix_normals.py`) [Pedir para generalizar]". O botão envia uma mensagem de continuação pedindo a generalização.

### Proteção da pasta

- **Claude e Antigravity:** o hook `PreToolUse` que já bloqueia a pasta do plugin passa a bloquear também escritas em `<dados>/library`.
- **Codex** no modo Executar: a Biblioteca fica fora das raízes graváveis do sandbox.
- **Os demais, e o Bypass:** antes de cada uso e ao montar o índice, o Codebit roda `git status` na Biblioteca. Uma alteração feita fora do MCP não é descartada: ela vira um candidato ("alterado fora da Biblioteca") e o genérico volta à última versão aprovada.

### Tela em Configurações → Biblioteca

Lista por domínio com status, usos, taxa de sucesso e última tarefa. Para cada script: ver o código e o diff entre versões, promover, arquivar e restaurar.

## 4. Semeadura inicial (Blender)

Os scripts de Blender já espalhados pelos projetos são o ponto de partida. Uma conversa Projectless comum, iniciada por um botão **Semear a partir dos projetos**, funcionaria assim:

1. o Codebit lista os arquivos `.py` que importam `bpy` nos projetos cadastrados e os entrega como anexo de texto;
2. o agente agrupa os scripts semelhantes e escreve uma versão genérica de cada grupo no scratch;
3. o agente testa cada um em modo headless (`blender -b`) e propõe com `library_propose`.

Tudo entra como candidato; nada vira genérico sem uso real.

As skills `blender-*` continuam sendo o conhecimento curado: método, regras e checagens. A Biblioteca é o código que surge do uso. Um script genérico que amadurecer pode, mais tarde, ser incorporado a uma skill.

## 5. Experimento

O **Gaming Bench** já roda o mesmo prompt em vários agentes. Ele ganharia:

- **Variante:** padrão ou Projectless, com o mesmo prompt, agente e modelo;
- **categoria Blender:** 5 a 10 prompts tirados de tarefas reais;
- **métricas por conversa:**

  | Métrica | De onde vem |
  |---|---|
  | Tokens e contexto | `ContextUsage`, que já existe |
  | Duração | Carimbos de tempo das entradas |
  | Intervenções | Mensagens do usuário depois da primeira, mais aprovações |
  | Uso da Biblioteca | Usos e propostas do turno |
  | Resultado | Um clique no fim: ok, parcial ou falhou. É novo, porque só o usuário julga a entrega |

Ordem sugerida: rodar o bench com a Biblioteca vazia (mede só o Projectless). Depois, rodar de novo após a semeadura (mede o ganho da Biblioteca).

## Fases

| Fase | Entrega | Arquivos principais |
|---|---|---|
| 1 | `Task.projectless`, checkbox, instruções, scratch com limpeza, regra do `DeleteGuard` para o scratch | `types.ts`, `extensions.ts`, `runtime.ts` (`createSession`, `openSession`), `blast.ts`, `App.tsx`, `locales/en.ts` |
| 2 | Biblioteca: estrutura, git interno, índice, MCP `codebit_library` (`search`, `get`, `propose`), resumo nas instruções | novo `library.ts`, `bridge.ts`, `image-mcp.ts`, `runtime.ts` |
| 3 | Detecção de uso pelos eventos, promoção, aprovação de nova versão, verificação de integridade, hooks de proteção, linha de fim de turno | `library.ts`, `runtime.ts` (`handle`), `claude.ts`, `agy-hook.ts`, `antigravity.ts` |
| 4 | Tela Configurações → Biblioteca, semeadura, variante e resultado no Gaming Bench | novo `Library.tsx`, `Settings.tsx`, `GamingBench.tsx` |

**Testes:** `tests/library.test.ts`, com o dublê `tests/fixtures/agent.mjs` e uma Biblioteca em pasta temporária. Cobrem a validação da proposta (caminho, tamanho e segredo), o slug e os conflitos, a promoção por uso em outra tarefa, a nova versão pedindo aprovação, a alteração externa virando candidato e a limpeza do scratch. Sem CLIs reais e com `CODEBIT_COMFYUI_AUTOSTART=0`.

## Decisões em aberto

1. **Novo candidato entra sem aprovação?** Recomendação: sim, com aviso no chat. Substituir um genérico sempre pede aprovação.
2. **Revisor desligado por padrão no Projectless?** Recomendação: sim.
3. **Scratch fora do Projectless também?** Recomendação: sim, desde a fase 1.
4. **Limite do resumo nas instruções:** 30 linhas é um chute inicial; ajustar pelo bench.

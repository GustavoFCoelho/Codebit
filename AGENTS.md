# Codebit — Instruções para Agentes

O **Codebit** é um harness desktop multiagente para Windows (Electron + React + TypeScript + SQLite `node:sqlite`). Ele unifica conversas, modos de permissão, Revisor, imagens, redes sociais e segredos sobre CLIs de agentes locais (`codex`, `claude`, `devin`, `antigravity`, `deepseek` e `venice`).

## Arquitetura Essencial

- `src/shared/` — Tipos compartilhados (`types.ts`), resolução de modelos (`models.ts`), configuração do Revisor (`reviewer.ts`) e traduções (`i18n.ts`, `locales/en.ts`).
- `src/main/` — Processo principal do Electron:
  - `runtime.ts`: Orquestrador de tarefas, sessões de agentes, fila, handoff entre agentes, Revisor, cota e comandos rápidos.
  - `agents/`: Adaptadores de protocolo:
    - `codex.ts` (Codex App Server stdio)
    - `claude.ts` (Claude Code `stream-json` bidirecional)
    - `antigravity.ts` (`agy acp` + perfil efêmero `--gemini-dir` com `mcp_config.json`, `rules/AGENTS.md` e hooks `PreToolUse`/`Stop` via `agy-hook.ts`)
    - `devin.ts` & `deepseek.ts` (ACP)
    - `subscription-fallback.ts` & `api-auth.ts` (troca controlada assinatura → API para `codex`, `claude` e `antigravity`)
  - `images.ts`, `google-images.ts`, `venice.ts`: Geração e edição de imagens (`codex`, `openai`, `google`, `comfyui`, `venice`).
  - `bridge.ts`, `image-mcp.ts`, `social-mcp.ts`, `discord-mcp.ts`: Pontes MCP HTTP/stdio locais autenticadas por token efêmero por tarefa.
  - `blast.ts`: Inspeção de alcance destrutivo (`DeleteGuard`) antes de comandos que apagam arquivos pré-existentes ou descartam alterações do Git.
  - `deliveries.ts`: Projetos de entregas (criados pelo nome em `CODEBIT_PROJECTS_DIR`, na VM dentro do Google Drive). A conversa trabalha numa pasta própria e um arquivo só entra no projeto pelo MCP `codebit_project` (`project_deliver`), que mantém a versão atual e exatamente uma anterior.
  - `git-save.ts`: Trabalho em Git ainda não enviado antes de uma VM efêmera desligar (`server.prepareShutdown`, só no servidor headless): um agente faz commit + push; o que sobrar vai para `codebit-autosave/<branch>` sem tocar na pasta, no índice nem na branch de trabalho.
  - `secrets.ts`: Cofre cifrado via `safeStorage` do Windows com mascaramento em saída e isolamento de variáveis próprias de cada CLI (`agentOwnVariables`).
- `src/preload/` — Ponte restrita (`contextBridge`) entre renderer e main.
- `src/renderer/` — Interface React + Vite.

## Invariantes e Regras de Segurança

1. **Nunca acione CLIs reais pagos nem servidores externos nos testes unitários.** Use sempre os dublês locais (`tests/fixtures/agent.mjs` e servidores HTTP locais em `127.0.0.1`).
2. **Desligue o autostart do ComfyUI ao rodar testes:** sempre defina `CODEBIT_COMFYUI_AUTOSTART=0` antes de executar `npm test`.
3. **Isolamento de segredos e assinaturas:**
   - Chaves em `Secrets` que mudariam o login de assinatura de um CLI (`ANTHROPIC_*`/`CLAUDE_*` no Claude, `AGY_*`/`GEMINI_*`/`GOOGLE_*` no Antigravity, `CODEX_*` no Codex) são bloqueadas por `secretBlockedFor()` em `src/shared/types.ts`.
   - `CODEX_API_KEY`, `CLAUDE_API_KEY` e `ANTIGRAVITY_API_KEY` só ativam cobrança por API quando `SubscriptionFallback` entra explicitamente em `mode === "api"`.
   - Nunca envie chaves de API em query strings de URLs (na Gemini API, use sempre o cabeçalho `x-goog-api-key`) e nunca repita corpos brutos de erro HTTP sem sanitização.
4. **Proteção de deleção (`DeleteGuard`) e pasta do plugin:** no Antigravity e no Claude, o hook `PreToolUse` intercepta ferramentas em todos os modos (inclusive `Bypass`) e bloqueia qualquer escrita na pasta do plugin efêmero.
5. **Idioma:** a interface principal e as mensagens de erro voltadas ao usuário são escritas em português (`pt-BR`), com chaves traduzidas em `src/shared/locales/en.ts` quando envolvidas por `tr(...)`.

## Comandos de Validação

```powershell
$env:CODEBIT_COMFYUI_AUTOSTART="0"
npm run check
npm test
npm run build
```

---
name: validar-codebit
description: Executa a validação completa de tipos, testes unitários herméticos e build do Codebit sem iniciar servidores locais pesados nem consumir cota de API.
---

# Validar Codebit

Use esta skill sempre que alterar código em `src/main`, `src/shared`, `src/preload`, `src/renderer` ou `tests/`.

## Passos

1. **Checagem estática de tipos TypeScript:**
   ```powershell
   npm run check
   ```

2. **Suíte de testes unitários (sem autostart do ComfyUI):**
   Sempre defina `CODEBIT_COMFYUI_AUTOSTART="0"` para impedir que os testes de imagens iniciem uma instância real do ComfyUI instalada na máquina:
   ```powershell
   $env:CODEBIT_COMFYUI_AUTOSTART="0"
   npm test
   ```
   Para rodar apenas um arquivo de teste durante o desenvolvimento:
   ```powershell
   $env:CODEBIT_COMFYUI_AUTOSTART="0"
   npx vitest run tests/antigravity.test.ts
   ```

3. **Build completo (Main + Preload + Renderer):**
   ```powershell
   npm run build
   ```

## Critérios de Aprovação

- `npm run check` deve encerrar com código `0` sem erros de tipo.
- `npm test` deve passar 100% usando apenas os fixtures locais (`tests/fixtures/agent.mjs` e servidores HTTP locais de teste), sem chamadas externas reais.
- `npm run build` deve gerar `dist/main`, `dist/preload` e `dist/renderer` sem avisos de importação quebrada.

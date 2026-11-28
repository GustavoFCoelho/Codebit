# Plano de Migração para a Nuvem — Codebit + Workflows (Jogos, Vídeos e Mods)

- **Status:** aprovado pelo usuário em 28/11/2026 — **Fase 1 em execução na branch `main`**.
- **Objetivo:** migrar o processamento pesado do **Codebit** e dos workflows de criação de **jogos, vídeos e mods** para uma máquina virtual na nuvem aproveitando a assinatura **Google AI** (instância **Google Colab G4 — RTX PRO 6000 Blackwell 96 GB VRAM + 176 GB RAM + Zen 5 EPYC** + **Google Drive**), com acesso privado via **Tailscale** tanto pelo **Codebit Desktop** quanto por um **aplicativo mobile**.

---

## 1. Arquitetura Escolhida (Sob Demanda Diária + Tailscale)

Para uso diário com máximo poder de GPU sem desperdiçar Compute Units (10,05 CU/h na G4):

- **Control Plane / Cliente Desktop (sempre disponível, 0 CU/h):** o **Codebit Desktop** no Windows continua funcionando normalmente em modo **Local** e ganha alternância direta para modo **Nuvem (Tailscale)**, conectando-se ao `codebit-server` rodando dentro da VM Colab G4.
- **VM Colab G4 sob demanda diária (10,05 CU/h só quando em uso):** sobe em ~1–2 minutos (warm) via script/notebook único (`cloud/colab/`), com:
  - **Tailscale** privado (mesh VPN entre PC Windows, Celular e VM Colab, sem portas públicas abertas);
  - **`antigravity` (`agy`), `claude` (Claude Code) e `codex` (Codex CLI)** autenticados na conta do usuário (credenciais restauradas de um cofre criptografado no Google Drive);
  - **`codebit-server`** headless (Node.js puro, HTTP + SSE + mídia, protegido por Bearer Token);
  - **Persistência segura no Google Drive:** o banco `codebit.sqlite` roda no SSD local (`/tmp/codebit-data`) para evitar corrupção WAL no FUSE do Drive, com backup atômico periódico e final via `sync-drive.sh`;
  - **Proteção de CUs:** `stop.sh` + watchdog de ociosidade (salva tudo no Drive e encerra a sessão automaticamente quando ociosa) + botão de desligar direto no Codebit.
- **Evolução opcional (24/7 no celular sem ligar a G4):** o mesmo `codebit-server` pode rodar numa VM Linux `e2-micro` (Always Free do GCP) atuando como ponte leve 24/7 para o app mobile, acionando a Colab G4 apenas como worker GPU.

```mermaid
flowchart TB
  subgraph Clients["Clientes (Desktop e Mobile)"]
    Desktop["Codebit Desktop (Windows · Local ou Nuvem + Playtest de Mods)"]
    Mobile["App Mobile (Fase 3 · Android/iOS via Tailscale)"]
  end

  subgraph Network["Rede Privada"]
    TS["Tailscale Mesh VPN (sem portas públicas)"]
  end

  subgraph ColabG4["VM Google Colab G4 (RTX PRO 6000 Blackwell 96 GB · 176 GB RAM · Zen 5 EPYC)"]
    Server["codebit-server (Node.js · HTTP RPC + SSE + Media + Auth Bearer)"]
    CLIs["CLIs Autenticados: Antigravity (agy) · Claude Code · Codex CLI"]
    Workflows["Workflows Fase 2: Blender OptiX · Godot · ComfyUI Vídeo/Imagem · FFmpeg NVENC · LLM 321B EXL3 · Mods (.NET/Wine)"]
    LocalSSD["SSD Local (/tmp/codebit-data/codebit.sqlite)"]
    Stop["stop.sh + Watchdog de Ociosidade"]
  end

  subgraph GoogleStorage["Persistência (Assinatura Google)"]
    Drive["Google Drive: Cofre Criptografado de Auth · Backups SQLite · Skills · Assets/Renders/Mods"]
    Git["GitHub / Git: Código-fonte"]
  end

  Desktop <-->|"HTTP + SSE (Bearer Token)"| TS
  Mobile <-->|"HTTP + SSE (Bearer Token)"| TS
  TS <--> Server
  Server --- LocalSSD
  Server --- CLIs
  Server --- Workflows
  LocalSSD <-->|"sync-drive.sh (backup atômico)"| Drive
  CLIs <-->|"save-auth.sh (tar.gz.enc)"| Drive
  Workflows <--> Drive
  Server <--> Git
  Desktop <-->|"Sync de builds/mods (.dcx)"| Drive
```

---

## 2. Roadmap por Prioridade

### Fase 1 — VM Colab G4 + CLIs Autenticados + Comunicação com Codebit Desktop *(Prioridade 1 — Em execução)*

**Objetivo:** subir a VM Colab G4 com `antigravity` (`agy`), `claude` e `codex` prontos na conta do usuário e operar tudo diretamente pela interface do **Codebit Desktop** via **Tailscale**.

1. **Núcleo cross-platform Linux/headless no Codebit:**
   - Camada `src/main/platform.ts`: criptografia `AES-256-GCM` para `SecretVault`, `SocialService` e `DiscordService` em Linux sem Electron (`master.key` com `chmod 0o600`), além de fallback de preview/conversão de imagem sem `nativeImage`.
   - `src/main/discovery.ts`: descoberta automática de `agy`, `claude` e `codex` nos caminhos padrão do Linux/Colab (`/usr/local/bin`, `~/.local/bin`, `~/.npm-global/bin`, `~/.agy/bin`, etc.).
   - `src/main/process.ts` e `src/main/tunnel.ts`: `killTree` seguro em POSIX e detecção de `cloudflared` em Linux.
   - Extração do despachante RPC de `src/main/index.ts` para `src/main/rpc.ts`, compartilhado entre o app Electron e o servidor headless.
2. **`codebit-server` (`src/server/index.ts`):**
   - Servidor HTTP + SSE (Server-Sent Events) em Node.js puro (sem Electron e sem dependências extras), autenticado por Bearer Token (`server.token` ou `CODEBIT_SERVER_TOKEN`).
   - Endpoints: `GET /api/health`, `POST /api/call`, `GET /api/events` (SSE), `GET /media/artifact/:id`, `GET /media/file/:taskId` e entrega do bundle web `dist/renderer/`.
   - Métodos adicionais para operação remota: `project.add({ path })`, `workspace.browse({ path })`, `server.info` (status da VM, hostname, plataforma, GPU detectada, uptime) e `server.stopRemote` (aciona `stop.sh` de forma limpa).
3. **Conexão Remota no Codebit Desktop (`src/renderer/remote.ts`, `api.ts`, `App.tsx`, `Settings.tsx`):**
   - Seletor **Local ↔ Nuvem (VM)** diretamente na interface do Codebit Desktop + tela em **Configurações → Nuvem (VM)**.
   - Configura URL Tailscale (`http://codebit-colab:4789` ou IP `100.x.y.z:4789`) e Bearer Token, testa a conexão, mostra status da VM/GPU no cabeçalho e redireciona chamadas RPC, eventos SSE e imagens/artefatos para a VM remota.
   - Modal de seleção de pasta remota (`workspace.browse`) ao clicar em **Abrir projeto** conectado à nuvem.
4. **Pacote Colab G4 (`cloud/colab/`):**
   - `Codebit_Colab_G4.ipynb`: notebook pronto para abrir no Google Colab com runtime G4 (RTX PRO 6000 Blackwell).
   - `bootstrap.sh`: instala Node 22+, `claude`, `codex`, `agy`, Tailscale, restaura credenciais criptografadas e `codebit.sqlite` do Drive, compila e inicia `codebit-server`.
   - `save-auth.sh`: empacota e criptografa as credenciais de login (`~/.claude`, `~/.codex`, `~/.gemini` / `~/.config/agy`) no Google Drive para login automático nos usos diários seguintes.
   - `sync-drive.sh`: backup atômico seguro de `codebit.sqlite` (SSD → Google Drive).
   - `stop.sh` + watchdog de ociosidade: salva tudo no Drive e encerra o runtime Colab sem desperdiçar Compute Units.

---

### Fase 2 — Todo o Workflow (Jogos, Vídeos e Mods) na VM Colab G4 *(Prioridade 2)*

#### Etapa 2A — Toolchain Unificada de Criação na VM *(Implementada)*
Sem múltiplos perfis complexos — um único `cloud/colab/setup-toolchain.sh` integrado ao `bootstrap.sh`:
1. **Blender 5.2 (Linux x64 · Cycles OptiX/CUDA na RTX PRO 6000):** sem `--factory-startup`, com suporte à extensão `higgsfield_blender` (`linux-x64` wheels) quando incluída nos assets.
2. **Higgsfield MCP Oficial (`https://mcp.higgsfield.ai/mcp`):** Streamable-HTTP OAuth sem chave de API nem dependência de Blender conectado, pré-registrado de forma idempotente no Codebit (`register-mcp.mjs`) e no Claude Code.
3. **Geração 3D Local Gratuita (`cloud/colab/run-trellis2.sh` · `Microsoft TRELLIS.2-4B`):** baixa sob demanda no SSD efêmero `/tmp/hf-cache` (0 bytes no Drive) e gera `.glb` PBR completo na RTX PRO 6000 sem gastar créditos do Higgsfield.
4. **Blockbench Linux + MCP (`xvfb-run`):** AppImage extraído em `/opt/blockbench` (`blockbench-headless`) + `mcp-remote` + plugins customizados (ex.: `cyber_nator.js`).
5. **Minecraft (`Arcane-mod`) — Múltiplos Javas:** Eclipse Temurin **JDK 25** (MC 26.1.2 / Gradle 9.5.1), **JDK 21** (porte 1.21.1) e **JDK 17** em `/opt/jdks/` com `use-java` e detecção automática pelo Gradle (`ORG_GRADLE_JAVA_INSTALLATIONS_PATHS`).
6. **Elden Ring (`Shadow BeastProject` + `armor-modelling`):** `.NET 9` (`chronotool`), `Wine` headless, Python venv (`/opt/er-venv` com `soulstruct`, `numpy`, `pillow`, `scipy`, `trimesh`, `yt-dlp`), empacotador Windows [pack-local-assets.ps1](file:///D:/Git/Codebit/cloud/colab/pack-local-assets.ps1) para levar `Bodyref v003`, `docs/elden-ring/`, `chronotool`/templates e skills (`Codebit-Skills`) em um único zip enxuto para `MyDrive/CodebitCloud/assets/`.

#### Etapa 2B — Navegador Interno (`codebit_browser`) + Módulo **Estúdio de Vídeo (Quadro)** nativos no Codebit *(Implementada)*
- **Navegador Interno + MCP `codebit_browser`:**
  - Engine Playwright/Chromium persistente (`src/main/browser.ts` + `src/main/browser-tools.ts`) disponível tanto localmente no Desktop quanto na VM Colab (`/opt/ms-playwright` via `setup-toolchain.sh`), com streaming de quadros ao vivo via SSE, múltiplas abas, cliques/rolagem/teclado interativos no **Modo Manual** e pausa obrigatória Human-in-the-Loop (`browser_request_human`) para logins OAuth, 2FA, pagamentos ou CAPTCHAs.
  - Exposto no painel lateral do Inspetor (`Navegador`) e como vista dedicada na barra lateral, além de todas as ferramentas MCP (`browser_open`, `browser_state`, `browser_read`, `browser_click`, `browser_type`, `browser_press`, `browser_scroll`, `browser_screenshot`, `browser_request_human`) para Claude, Codex, Antigravity e demais agentes.
- **Estúdio de Vídeo (Quadro) nativo (`src/shared/studio.ts`, `src/main/studio.ts`, `src/renderer/Studio.tsx`):**
  - Incorporação nativa do fluxo de `D:\Video Works\app-estudio` dentro da barra lateral do Codebit: Canais → Séries (9 formatos: `pixel`, `longo`, `cortes`, `dados`, `narrado`, `cartoon`, `dossie`, `biblico`, `experimento`) → Episódios em Kanban, Mesa do Episódio com player 9:16 com streaming HTTP `Range` (`206 Partial Content`), sessões reais duplas (`🎬 Edição` e `🎨 Assets`) com injeção automática de `<contexto-da-serie>` (Bíblia + Elenco + Regras), aprovação de keyframes para Elenco/Estilo, **Piloto automático** em Modo Orquestrador, **Radar & Cortes** (`yt-dlp`), **Agenda / `publicacao.json`**, importador de workspace existente do Quadro e integração lado a lado com o `Navegador` interno (YouTube Studio / Higgsfield).
  - Artes conceituais aprovadas em `docs/concepts/`.
- Modelos locais extras (LLM de backup / ComfyUI imagem e vídeo) permanecem opcionais sob demanda sem pesar no boot padrão.

---

### Fase 3 — Aplicativo Mobile conectado via Tailscale *(Prioridade 3)*

**Objetivo:** controlar conversas, aprovações, agentes, renders e status da VM direto do celular usando um aplicativo dedicado sobre a rede privada Tailscale:

1. **Layout Mobile-first em `src/renderer/`:**
   - Drawers retráteis (conversas / chat / arquivos & mídia), composer otimizado para toque, upload de fotos da câmera/galeria do celular, cartões de aprovação (`DeleteGuard`, plano, social, Discord) grandes com 1 toque e visualização de imagens/vídeos em tela cheia.
2. **Empacotamento como App Mobile:**
   - **PWA instalável** (`manifest.json` + Service Worker) como primeira entrega imediata.
   - **App Android (APK via Capacitor)** encapsulando o frontend React já adaptado, com armazenamento seguro do perfil Tailscale/Token, reconexão automática em background e notificações locais/push quando um agente terminar uma tarefa ou pedir aprovação.
3. **Painel de controle da VM no celular (Ligar/Desligar com 1 toque):**
   - Integração com a **Google Colab API oficial (`colaboratory.googleapis.com/v1beta/runtimes` — `CreateRuntime` / `GetRuntime` / `DeleteRuntime`)** autenticada via OAuth Google para **ligar a VM Colab G4 e disparar `bootstrap.sh` direto pelo botão do App Mobile**, sem abrir o navegador do Colab!
   - Ver GPU/VRAM, tarefas ativas, tempo ligado (estimativa de CUs consumidos) e botão **Desligar VM agora (`stop.sh` + `DeleteRuntime`)**.

### Política de Armazenamento Efêmero na VM (implementada desde a Fase 1)
- **Temporários pesados (`$CODEBIT_SCRATCH` = `/tmp/codebit-scratch/<taskId>`):** arquivos `.blend`, scripts descartáveis, bakes, frames de vídeo e caches ficam exclusivamente no SSD NVMe efêmero da VM — **nunca** vão para o Google Drive.
- **Limpeza automática garantida:**
  1. Os agentes recebem diretriz automática (`ephemeralVmNotes`) para criar intermediários em `$CODEBIT_SCRATCH`, entregar apenas o produto final em `$CODEBIT_DELIVERABLES` (ou Git) e apagar os intermediários pesados ao concluir (sem acionar `DeleteGuard`);
  2. O Codebit apaga automaticamente `$CODEBIT_SCRATCH/<taskId>` ao arquivar, excluir a tarefa ou via `task.cleanScratch`;
  3. O `watchdog.sh` limpa scratches ociosos se o disco local passar de 80%, e o `stop.sh` zera `/tmp/codebit-scratch` ao encerrar a VM.

---

## 3. Invariantes de Segurança (válidas em Local, VM e Mobile)

- Nenhum segredo ou token de login dos CLIs é gravado em texto puro no Google Drive nem no repositório Git (`save-auth.sh` usa criptografia simétrica `AES-256-CBC + PBKDF2`).
- `codebit-server` exige Bearer Token em todas as rotas de API, SSE e mídia, com comparação em tempo constante (`timingSafeEqual`).
- `DeleteGuard`, isolamento de `Secrets` (`secretBlockedFor`), mascaramento de segredos em saída e aprovações obrigatórias (`codebit_social`, Discord destrutivo, planos) permanecem ativos na VM e no mobile.
- `codebit.sqlite` nunca é aberto diretamente sobre o FUSE do Google Drive — sempre no SSD local da VM com backup atômico controlado.

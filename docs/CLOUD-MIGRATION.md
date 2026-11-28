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

**Objetivo:** rodar todo o pipeline pesado na RTX PRO 6000 (96 GB VRAM, 176 GB RAM, Zen 5 EPYC), integrado ao Codebit:

1. **LLM Local 321B (EXL3 / Project Maya + DFlash2):**
   - Script `cloud/colab/start-llm.sh` para subir GLM-5.3-Flash / EXL3 na RTX PRO 6000 expondo OpenAI `/v1` e Anthropic `/v1/messages` (tool calls, thinking, vision).
   - Suporte no Codebit a endpoint LLM remoto compatível com OpenAI/Anthropic como agente/sub-sessão (sem exigir `.gguf` local).
2. **Vídeos & Imagens (ComfyUI + FFmpeg NVENC + Google Veo/Imagen):**
   - Script `cloud/colab/start-comfy.sh` com cache de checkpoints/LoRAs no Google Drive, rodando modelos de vídeo (Wan 2.1/2.2, LTX-Video, HunyuanVideo) e imagem (Flux/SDXL) na Blackwell 96 GB.
   - Integração no Codebit para workflows de vídeo + player `.mp4`/`.webm` embutido no chat e no visualizador de mídia.
3. **Jogos 3D (Blender OptiX + Godot Headless):**
   - Script `cloud/colab/install-gamedev.sh` instalando Blender (Cycles OptiX GPU), Godot headless + export templates e FFmpeg NVENC.
   - Preview automático de renders/turntables/sprites no chat do Codebit.
4. **Mods (ex.: Elden Ring / Jogos Windows):**
   - Toolchain Linux na VM (`.NET 8`, Wine headless, WitchyBND / scripts Python de assets/texturas/empacotamento).
   - Pasta de saída sincronizada automaticamente via Google Drive / Tailscale com o PC Windows para playtest direto no jogo.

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

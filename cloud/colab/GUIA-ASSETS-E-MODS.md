# Guia Completo — Mods de Elden Ring e Assets do Quadro na VM Colab (Google Drive)

Este guia mostra como sincronizar seus arquivos de referência (descompactados de **Elden Ring + Smithbox** e assets reutilizáveis do **Quadro / Video Works**) com o **Google Drive**, como usá-los na VM Colab (pelo PC ou pelo APK Android) e como **todo novo asset gerado na VM é salvo automaticamente no Drive** para nunca se perder.

---

## 1. Mapa de Pastas (PC ↔ Google Drive ↔ VM Colab)

Na VM Colab, as pastas do Google Drive são montadas sob demanda via `rclone mount` (`--vfs-cache-mode writes --vfs-write-back 1s`). **Nada de 18 GB é copiado para o SSD no boot**: os arquivos são lidos em streaming conforme o agente precisa, e qualquer arquivo gravado nessas pastas sincroniza para o Drive em ~1 segundo.

| Conteúdo | No PC Windows | No Google Drive (`MyDrive/CodebitCloud/`) | Na VM Colab (Linux) | Variável de Ambiente | Persistência |
|---|---|---|---|---|---|
| **Elden Ring descompactado (Essencial ~13,4 GB)** | `D:\SteamLibrary\steamapps\common\ELDEN RING\Game` | `elden-ring/Game/` | `/content/elden-ring` | `$CODEBIT_ER_GAME_DIR` | Somente leitura (referência) |
| **Smithbox (Defs, EMEDF, TAE, DLLs ~560 MB)** | `C:\Users\<user>\OneDrive\Documentos\Smithbox` | `assets/Smithbox/` | `/content/assets/Smithbox` | `$SMITHBOX_DIR` | Somente leitura (referência) |
| **Bodyref v003, docs ER e erpatch** | `D:\AI\GameDev\{Bodyref,docs/elden-ring,tools/modding/erpatch}` | `assets/{Bodyref,docs,tools}/` | `/content/assets/` | `$CODEBIT_ASSETS_DIR` / `$CODEBIT_BODYREF` | Somente leitura (referência) |
| **Assets reutilizáveis do Quadro (~4,2 GB)** | `D:\Video Works` | `quadro-assets/` | `/content/video-works` (e `/content/quadro-assets`) | `$CODEBIT_VIDEO_WORKS` / `$CODEBIT_STUDIO_DIR` | **Leitura + Escrita direta no Drive (~1s)** |
| **Novos assets reutilizáveis (3D, texturas, rigs, mods)** | `D:\AI\GameDev\generated-assets` | `generated-assets/` | `/content/assets/generated` (e `/content/generated-assets`) | `$CODEBIT_GENERATED_ASSETS_DIR` | **Leitura + Escrita direta no Drive (~1s)** |
| **Entregas finais prontas (`.dcx`, `.mp4`, `.glb`, `.jar`)** | *(via Drive ou download no Codebit)* | `deliverables/` | `/content/deliverables` | `$CODEBIT_DELIVERABLES` | Sync a cada 5 min + no `stop.sh` |
| **Temporários pesados (`.blend` WIP, frames, bakes)** | — | *(nunca sobe pro Drive)* | `/tmp/codebit-scratch/<taskId>` | `$CODEBIT_SCRATCH` | Efêmero (NVMe rápido, limpo ao desligar) |

---

## 2. Como Enviar os Arquivos do PC para o Google Drive (1 Clique)

Você **não precisa digitar nenhum comando `rclone`** — o Codebit Desktop reutiliza automaticamente o seu `RCLONE_CONF` já validado e criptografado:

1. Abra o **Codebit Desktop** → aba **Nuvem & VM**.
2. Role até o card **Referências & Assets no Google Drive (Elden Ring + Quadro)**.
3. Confira os 3 pacotes marcados (você pode enviar todos juntos ou um de cada vez):
   - **`Smithbox + Bodyref + docs (~570 MB)`**: envia Defs de params, EMEDF, templates TAE, DLLs `Andre.SoulsFormats`/`HKLib`, `corpo_padrao_feminino_v003.blend`, `docs/elden-ring` e `erpatch`.
   - **`Assets reutilizáveis do Quadro (~4,2 GB)`**: envia todos os `.quadro/BIBLIA.md`, `.quadro/serie.json`, kits de marca (`avatar`, `banner`, `logo`, `vinheta`, `watermark`, `fonts`, `marca`, `brand`), `scripts/`, `engine/`, `refs/`, `analise-publico/` e `historias-parkour/gameplay`.
     - *Excluídos automaticamente por segurança e economia de espaço:* `_vendor`, `app-estudio`, `node_modules`, `.venv*`, `models`, `episodios/` antigos já renderizados, `estudo-geografia`, `estudo-quimica`, `crozaoo-cortes` e qualquer arquivo sensível (`*chave*`, `*token*`, `*secret*`, `*.key`, `*.env`, `quadro-config-import.json`).
   - **`Elden Ring Modding Essencial (~13,4 GB)`**: envia exclusivamente as pastas descompactadas necessárias para criar/portar mods: `parts/`, `chr/`, `menu/`, `shader/`, `sfx/`, `msg/`, `font/`, `action/`, `param/`, `event/`, `script/`, `material/`, `mtd/`, `facegen/`, `other/`, `sound/` e `regulation.bin`.
     - *Excluídos automaticamente:* arquivos `.bdt`/`.bhd`, executáveis, `map/` (28,5 GB), `asset/` (18,2 GB), `sd/` (5,1 GB), `movie/`/`cutscene/`, `_backup`, `crashdumps` e mods externos.
4. Clique em **`Enviar selecionados para o Drive`** e acompanhe o progresso ao vivo.
   - A transferência usa **`rclone copy`** (aditivo e retomável): se pausar, cancelar ou cair a internet, clicar novamente continua exatamente de onde parou — e **nunca apaga novos assets que a VM já tiver criado no Drive**.

---

## 3. Como Usar na VM Colab — Mods de Elden Ring

Assim que a VM liga (pelo Desktop ou pelo APK Android), todos os agentes (`Claude`, `Codex`, `Antigravity`) já recebem automaticamente nas instruções de sistema os caminhos corretos:

- **Jogo base descompactado (somente leitura):** `/content/elden-ring` (`$CODEBIT_ER_GAME_DIR`)
- **Smithbox (Defs/EMEDF/TAE/DLLs):** `/content/assets/Smithbox` (`$SMITHBOX_DIR`)
- **Corpo base de armaduras (`v003`):** `/content/assets/Bodyref/corpo_padrao_feminino_v003.blend` (`$CODEBIT_BODYREF`)
- **Toolchain já pronta na VM:** Blender 5.2 (GPU Cycles OptiX/CUDA), `run-trellis2.sh` (TRELLIS.2-4B 3D PBR), `.NET 9`, Wine e `/opt/er-venv` (`soulstruct`, `trimesh`, `opencv`).

### Fluxo recomendado
1. **Modelar armaduras/armas (`armor-modelling`):** peça normalmente ao agente na VM (ex.: *"Crie a couraça da armadura X sobre o Bodyref v003 usando o doador em `/content/elden-ring/parts/...`"*).
   - Intermediários pesados (`.blend` de testes, bakes temporários) ficam em `$CODEBIT_SCRATCH` (SSD rápido).
   - Peças 3D/texturas aprovadas reutilizáveis são salvas em **`/content/assets/generated`** (`$CODEBIT_GENERATED_ASSETS_DIR`) → já ficam no Google Drive.
   - O pacote `.partsbnd.dcx` / `.zip` final pronto para testar no PC vai para **`/content/deliverables`** (`$CODEBIT_DELIVERABLES`).
2. **Import / rework de mods (`er-mod-import`):**
   - Aponte a fonte `base` (`vanilla`) para `/content/elden-ring` e o Smithbox para `$SMITHBOX_DIR` (`/content/assets/Smithbox`).
   - Nunca edite arquivos dentro de `/content/elden-ring`; trabalhe sempre em `$CODEBIT_SCRATCH` ou no repositório do projeto em `/content/workspace`.

---

## 4. Como Usar na VM Colab — Estúdio de Vídeo (Quadro)

1. Conecte o Codebit Desktop (ou APK) na VM Colab ligada.
2. Abra a aba **Estúdio de Vídeo** → clique em **`Importar pasta do Quadro...`** e informe:
   ```text
   /content/video-works
   ```
3. O Codebit importa automaticamente todas as séries (`.quadro/serie.json`), lê as bíblias em `.quadro/BIBLIA.md`, vincula aos seus canais já configurados (MangaToPixel, Causos Absurdos, Baseplate Files, Tras la Oveja, Zap dos Heróis, World In Graphs, My Life In History, etc.) e remapeia os caminhos Windows para `/content/video-works/...`.
4. **Regra automática para os agentes:** mesmo quando as regras de um canal citam `D:\Video Works\mangatopixel` ou `D:\Video Works\historias-parkour\gameplay`, os agentes na VM já sabem converter automaticamente para `/content/video-works/<pasta>`.
5. **Novas séries e novos episódios criados na VM** já nascem dentro de `/content/video-works` (porque `CODEBIT_STUDIO_DIR=/content/video-works`), ou seja, **direto no Google Drive**!

---

## 5. Garantia de que Novos Assets Nunca se Perdem

Existem **3 camadas de persistência** funcionando juntas na VM:

1. **Gravação direta em ~1 segundo (Quadro + Assets Reutilizáveis):**
   - `/content/video-works` → `MyDrive/CodebitCloud/quadro-assets/`
   - `/content/assets/generated` → `MyDrive/CodebitCloud/generated-assets/`
   - Qualquer novo sprite, personagem de elenco, vinheta, fonte, roteiro, bíblia, modelo 3D aprovado ou textura salva nesses caminhos é enviada pelo `rclone` ao Drive logo após o fechamento do arquivo (~1s), **mesmo que o Colab caia de repente**.
2. **Backup periódico a cada 5 minutos + ao desligar (`sync-drive.sh` / `stop.sh`):**
   - Banco `codebit.sqlite` (com proteção contra sobrescrita vazia), `skills/`, `studio/` (miniaturas internas) e entregas finais em `/content/deliverables` → `MyDrive/CodebitCloud/deliverables/`.
3. **Trazer os novos assets da VM de volta para o PC (1 clique):**
   - No Codebit Desktop → **Nuvem & VM** → clique em **`Baixar novos da VM (Drive → PC)`**.
   - Ele executa `rclone copy --update` de `quadro-assets` → `D:\Video Works` e `generated-assets` → `D:\AI\GameDev\generated-assets`: baixa apenas arquivos novos ou mais recentes da VM **sem nunca sobrescrever nada mais novo no seu PC nem apagar nada**.

# Codebit Cloud — Pacote Google Colab G4 (RTX PRO 6000 Blackwell 96 GB)

Este pacote sobe uma instância **Google Colab G4** (96 GB VRAM, 176 GB RAM, Zen 5 EPYC) pronta para trabalhar com o **Codebit Desktop** pela sua rede privada **Tailscale**, disponibilizando **Antigravity CLI (`agy`)**, **Claude Code (`claude`)** e **Codex CLI (`codex`)** autenticados na sua conta.

## Arquivos

- `Codebit_Colab_G4.ipynb` — notebook pronto para abrir no Google Colab.
- `bootstrap.sh` — instala/atualiza Node 22+, `claude`, `codex`, `agy`, Tailscale, restaura credenciais e `codebit.sqlite` do Google Drive e sobe `codebit-server`.
- `save-auth.sh` — empacota e criptografa (`AES-256-CBC + PBKDF2`) as pastas de sessão dos CLIs no Google Drive para login automático nos dias seguintes.
- `sync-drive.sh` — backup atômico seguro de `codebit.sqlite` do SSD local (`/tmp/codebit-data`) para o Google Drive (evita corrupção WAL no FUSE).
- `watchdog.sh` — sincroniza o banco a cada 5 minutos e aciona `stop.sh` após `CODEBIT_IDLE_MINUTES` sem tarefas ativas (padrão: 25 min).
- `stop.sh` — encerra o servidor graciosamente, salva o backup final e dispara o desligamento do runtime Colab (`runtime.unassign()`).

## Configuração inicial (apenas uma vez)

1. Instale o **Tailscale** no seu PC Windows (e no celular) e entre com a mesma conta.
2. Em https://login.tailscale.com/admin/settings/keys, crie uma **Auth Key** (marque *Reusable*) para o Colab subir sem pedir login interativo.
3. Abra `cloud/colab/Codebit_Colab_G4.ipynb` no Google Colab e selecione o runtime **G4 (RTX PRO 6000 Blackwell)**.
4. Na aba **Secrets** (ícone de chave na esquerda do Colab), adicione:
   - `CODEBIT_VAULT_PASSPHRASE`: uma senha forte para proteger seu cofre de sessões dos CLIs no Drive;
   - `TS_AUTHKEY`: a chave Tailscale criada no passo 2;
   - `CODEBIT_AGY_INSTALL_CMD` *(opcional)*: comando de instalação do `agy` no Linux caso ainda não esteja em `MyDrive/CodebitCloud/cache/agy/bin/agy`.
5. Execute as células **1** e **2** (`bootstrap.sh`).
6. Faça login uma única vez em `claude`, `codex` e `agy` (célula **3** ou Terminal do Colab) e rode `save-auth.sh`.
7. Copie a **URL Tailscale** (`http://codebit-colab:4789` ou `http://100.x.y.z:4789`) e o **Token de acesso** exibidos ao fim da célula 2.
8. No **Codebit Desktop** no Windows, clique em **Seu workspace local** (canto inferior esquerdo da barra lateral), cole a URL e o Token e clique em **Conectar à Nuvem**.

## Uso diário

1. Abra o notebook no Colab G4 e execute **Célula 1 → Célula 2 → Célula 4** (~1–2 min).
2. No **Codebit Desktop**, clique em **Seu workspace local → Conectar à Nuvem** (a URL e o Token já ficam salvos!).
3. Ao terminar, clique no badge verde **Nuvem** no topo do Codebit Desktop → **Desligar VM (stop.sh)** (ou deixe o watchdog desligar sozinho após a ociosidade).

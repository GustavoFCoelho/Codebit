# Guia Completo do Zero (2026) — Subir o Codebit no Google Colab G4 (RTX PRO 6000 96 GB)

Este guia cobre **tudo do zero**, passo a passo, para subir uma instância **Google Colab G4** (NVIDIA RTX PRO 6000 Blackwell · 96 GB VRAM · 176 GB RAM · Zen 5 EPYC), autenticar **Antigravity CLI (`agy`)**, **Claude Code (`claude`)** e **Codex CLI (`codex`)** na sua própria conta, persistir tudo criptografado no **Google Drive** e conectar diretamente ao **Codebit Desktop** via **Tailscale**.

---

## Pré-requisitos (o que você precisa ter antes de começar)

1. **Assinatura Google AI** (Pro 200 CU / Ultra 5x 1.000 CU / Ultra 20x 2.000 CU) com acesso ao runtime **G4** no Google Colab (`~10,05 CU/hora`).
2. **Conta gratuita no Tailscale** (https://tailscale.com) — pode entrar direto com a mesma conta Google.
3. **Codebit atualizado na branch `main`** rodando no seu PC Windows (com o commit da Fase 1 já compilado com `npm run build`).
4. Suas contas de assinatura dos CLIs que quiser usar na VM (**Google/Antigravity**, **Claude Pro/Max**, **ChatGPT/Codex**).

---

## Parte 1 — Configurar o Tailscale no PC Windows (apenas uma vez · 3 min)

1. Baixe e instale o **Tailscale para Windows** em https://tailscale.com/download/windows.
2. Abra o Tailscale no ícone da bandeja do Windows, clique em **Log in** e entre com sua conta (ex.: conta Google).
3. Abra o painel administrativo: https://login.tailscale.com/admin/settings/keys
4. Em **Auth keys**, clique em **Generate auth key…**:
   - **Description:** `codebit-colab`
   - Marque **Reusable** (permite subir o Colab todo dia sem precisar gerar chave nova).
   - *(Opcional)* Marque **Ephemeral** se quiser que o nó suma da lista quando o Colab desligar, ou deixe desmarcado para manter o mesmo nome `codebit-colab` e histórico.
   - **Expiration:** 90 dias (o máximo permitido; depois basta gerar outra).
5. Clique em **Generate key** e **copie a chave** (`tskey-auth-...`). Ela só aparece uma vez!
6. *(Opcional, mas recomendado)* No menu **DNS** do painel Tailscale (https://login.tailscale.com/admin/dns), verifique se o **MagicDNS** está ligado — assim você acessa por `http://codebit-colab:4789` em vez de decorar IP `100.x.y.z`.

---

## Parte 2 — Abrir o Notebook no Google Colab e escolher a GPU G4

1. Acesse https://colab.research.google.com/ logado na sua conta **Google AI**.
2. Na tela inicial do Colab, clique na aba **GitHub**:
   - Em **URL do GitHub**, cole:
     `https://github.com/GustavoFCoelho/Codebit`
   - Branch: `main`
   - Selecione o arquivo: `cloud/colab/Codebit_Colab_G4.ipynb`
   *(Se o repositório for privado, marque "Incluir repositórios privados" ou faça upload manual do arquivo local `D:\Git\Codebit\cloud\colab\Codebit_Colab_G4.ipynb` via **Arquivo → Fazer upload de notebook**).*
3. Salve uma cópia no seu Google Drive (**Arquivo → Salvar uma cópia no Drive**) para abrir em 1 clique nos próximos dias.
4. Escolha a GPU **G4**:
   - Menu superior: **Ambiente de execução → Alterar o tipo de ambiente de execução**
   - **Acelerador de hardware:** selecione **G4 GPU** *(NVIDIA RTX PRO 6000 Blackwell 96 GB)*
   - Clique em **Salvar**.

> **Dica de economia de Compute Units:** para testar apenas a configuração inicial sem gastar 10,05 CU/h, você pode testar primeiro em **CPU** (~0,1 CU/h) e, quando tudo estiver conectado no Codebit Desktop, trocar o ambiente de execução para **G4 GPU**!

---

## Parte 3 — Cadastrar os Segredos no Colab (apenas uma vez · 1 min)

Nunca cole chaves ou senhas diretamente nas células do notebook. Use o cofre nativo do Colab:

1. Na barra lateral esquerda do Colab, clique no ícone de **chave** (**Secrets** / **Segredos**).
2. Adicione os 2 segredos abaixo e **ative o interruptor "Acesso ao notebook"** em ambos:

| Nome | Valor | Para quê serve |
|---|---|---|
| `CODEBIT_VAULT_PASSPHRASE` | Crie uma senha forte sua (ex.: frase secreta) | Criptografa com `AES-256-CBC + PBKDF2` suas sessões de login do `agy`, `claude` e `codex` antes de salvar no Google Drive |
| `TS_AUTHKEY` | Cole a chave `tskey-auth-...` gerada na Parte 1 | Conecta a VM Colab automaticamente na sua rede privada Tailscale |

---

## Parte 4 — Subir a VM e o `codebit-server` (Células 1 e 2)

1. Execute a **Célula 1** (botão ▶):
   - O Google pedirá permissão para montar o **Google Drive** → clique em **Conectar ao Google Drive** e autorize.
   - Logo abaixo vai aparecer a confirmação da GPU (ex.: `NVIDIA RTX PRO 6000 Blackwell Server Edition, 97887 MiB`).
2. Execute a **Célula 2** (`bootstrap.sh` — primeira vez leva ~2–3 minutos):
   - Instala/verifica Node.js 22+, `git`, `tmux`, `ffmpeg`, `sqlite3`, `openssl`;
   - Instala os 3 CLIs: **Claude Code (`claude`)**, **Codex CLI (`codex`)** e **Antigravity CLI (`agy`)**;
   - Clona/atualiza o Codebit em `/content/codebit` e compila `dist/server/index.cjs` + `dist/renderer/`;
   - Copia `codebit.sqlite` (se existir) do Drive para `/tmp/codebit-data` (SSD local, evitando corrupção WAL no FUSE do Drive);
   - Sobe o **Tailscale** em modo userspace (`codebit-colab`) e inicia o **`codebit-server`** na porta `4789` + watchdog de backup/auto-stop.
3. No final da saída da Célula 2, anote estas 2 linhas:
   ```text
   URL Tailscale (IP):   http://100.x.y.z:4789
   URL Tailscale (DNS):  http://codebit-colab:4789
   Token de acesso:      <64 caracteres hexadecimais>
   ```

---

## Parte 5 — Fazer Login nos 3 CLIs pela sua conta (apenas uma vez!)

Como a VM Colab não tem navegador gráfico local, faça o login inicial usando o **Terminal integrado do Colab** (ícone `>_ Terminal` no canto inferior esquerdo da página do Colab — disponível nos planos pagos Google AI / Colab Pro):

Abra o **Terminal do Colab** e rode um de cada vez:

### 1. Codex CLI (`codex`) — Device Auth (mais simples)
```bash
codex login --device-auth
```
- Ele exibirá um link (`https://auth.openai.com/codex/device`) e um **código curto**.
- Abra o link no navegador do seu **PC Windows**, faça login na sua conta OpenAI e digite o código.
- Verifique com: `codex login status`

### 2. Claude Code (`claude`) — Login OAuth da assinatura Pro/Max
```bash
claude auth login
```
- Como não há navegador na VM, o CLI exibirá uma **URL de login** no terminal.
- Copie a URL, abra no navegador do seu **PC Windows**, autorize na sua conta Claude e **cole o código de autorização** de volta no terminal do Colab.
- Verifique com: `claude auth status --json` (deve mostrar `"loggedIn": true`).

### 3. Antigravity CLI (`agy`) — Conta Google AI
```bash
export PATH="$HOME/.local/bin:$PATH"
agy
```
- Ao abrir em ambiente headless, o `agy` detecta que não há navegador local e imprime um **link de login do Google**.
- Abra o link no navegador do seu **PC Windows**, faça login com sua conta Google AI e **cole o código** de volta no terminal.
- Saia do `agy` (`Ctrl+D` duas vezes ou `/exit`) e verifique com:
  ```bash
  agy models
  ```
  *(Deve listar os modelos disponíveis na sua conta).*

### 4. Salvar os 3 logins criptografados no Google Drive
Ainda no Terminal do Colab (ou rodando a **Célula 3** do notebook):
```bash
export CODEBIT_VAULT_PASSPHRASE="MESMA_SENHA_DO_COLAB_SECRETS"
bash /content/codebit/cloud/colab/save-auth.sh
```
*(Se rodar direto pela **Célula 3** do notebook, `CODEBIT_VAULT_PASSPHRASE` já está carregada automaticamente do Colab Secrets — é só apertar ▶ na Célula 3!)*

Pronto! Nos próximos dias, o `bootstrap.sh` vai restaurar automaticamente `~/.claude`, `~/.codex`, `~/.gemini` e `~/.config/agy` sem você precisar logar de novo!

---

## Parte 6 — Conectar o Codebit Desktop (Windows) à VM Colab

1. Garanta que o **Tailscale está conectado** no seu PC Windows (ícone da bandeja ativo).
2. Abra o **Codebit Desktop** no Windows.
3. No **canto inferior esquerdo da barra lateral**, clique em **Seu workspace local**.
4. No modal **Nuvem · VM Colab / Tailscale**:
   - **Nome do servidor:** `Colab G4`
   - **Endereço Tailscale:** cole `http://100.x.y.z:4789` (ou `http://codebit-colab:4789` se o MagicDNS estiver ligado)
   - **Token de acesso (Bearer):** cole o token exibido ao fim da Célula 2
5. Clique em **Testar conexão** — deve aparecer um card verde mostrando:
   - Hostname, `linux/x64`, versão do Codebit
   - **GPU: NVIDIA RTX PRO 6000 Blackwell Server Edition · 97887 MiB**
6. Clique em **Conectar à Nuvem**.
7. O badge verde da GPU aparecerá no topo do Codebit Desktop! Agora:
   - Clique em **Configurações → Agentes → Verificar novamente** para confirmar **Antigravity**, **Claude Code** e **Codex** todos como **Configurado** rodando na VM Linux.
   - Clique em **Abrir projeto** → o navegador remoto abrirá `/content/workspace` (onde `/content/workspace/drive` já aponta para sua pasta persistente `MyDrive/CodebitCloud/workspace` no Google Drive!).

---

## Parte 7 — Manter rodando e Desligar sem desperdiçar Compute Units

1. No notebook do Colab, execute a **Célula 4** (Monitor ativo). Ela fica vigiando `/tmp/codebit-stop-requested`.
2. Durante o uso:
   - O `watchdog.sh` faz backup atômico de `codebit.sqlite` para o Google Drive **a cada 5 minutos**.
   - Se ficar **25 minutos sem nenhuma tarefa rodando** (configurável em `CODEBIT_IDLE_MINUTES`), ele aciona `stop.sh` sozinho e a Célula 4 executa `runtime.unassign()` para zerar o consumo de CUs.
3. Quando terminar seu trabalho manualmente:
   - Basta clicar no badge verde **Nuvem** no topo do **Codebit Desktop** → **Desligar VM (`stop.sh`)** — ele salva tudo no Drive e desliga o Colab automaticamente!

---

## Uso Diário (depois do primeiro setup · ~1 a 2 minutos)

1. Abra sua cópia do notebook `Codebit_Colab_G4.ipynb` no Colab (já salvo no seu Drive) com runtime **G4**.
2. Execute **Célula 1 → Célula 2 → Célula 4**.
3. No **Codebit Desktop**, clique em **Seu workspace local → Conectar à Nuvem** (URL e Token já ficam salvos!).
4. Ao terminar, clique no badge verde da GPU → **Desligar VM (`stop.sh`)**.

---

## Solução Rápida de Problemas (Troubleshooting)

- **Testei `curl http://100.x.y.z:4789` dentro do próprio Colab e deu timeout:** comportamento normal do Tailscale em modo `--tun=userspace-networking`. Dentro do Colab teste `curl http://127.0.0.1:4789/api/health`; o IP `100.x.y.z:4789` deve ser testado a partir do **seu PC Windows**!
- **O nome `http://codebit-colab:4789` não resolveu no Windows:** use o IP direto `http://100.x.y.z:4789` exibido pela Célula 2 ou ative **MagicDNS** no painel do Tailscale.
- **`codebit-server` não responde no Windows:** rode no Terminal do Colab `tail -n 50 /tmp/codebit-server.log` e `tail -n 30 /tmp/tailscaled.log` para ver o erro exato.
- **`agy` pediu login de novo ou reclamou de keyring bloqueado:** no Terminal do Colab, rode `eval $(dbus-launch --sh-syntax)` antes de rodar `agy`, faça login e execute `save-auth.sh` novamente.
- **Perdi o token de acesso:** no Colab, rode `!cat /tmp/codebit-data/server.token` (ele também fica salvo no Drive em `MyDrive/CodebitCloud/data/server.token`).

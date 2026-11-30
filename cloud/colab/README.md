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
| `GITHUB_TOKEN` | Personal Access Token (Fine-grained, leitura de `Contents` em `Codebit`) | Permite clonar/atualizar o repositório privado `GustavoFCoelho/Codebit` sem gravar token na URL nem em `.git/config` |

---

## Parte 4 — Subir a VM e o `codebit-server` (Célula 1 — 1 toque!)

1. Execute a **Célula 1 (`🚀 Ligar Codebit Cloud`)** (botão ▶):
   - O Google pedirá permissão para montar o **Google Drive** → clique em **Conectar ao Google Drive** e autorize.
   - Em seguida, a própria célula instala/verifica Node.js 22+, `claude`, `codex`, `agy` e Tailscale, compila o `codebit-server`, restaura apenas os metadados leves (`codebit.sqlite`, `master.key`, `server.token`, `skills/`), inicia o servidor e já entra no **monitor de auto-desligamento**.
2. Na saída da Célula 1, anote estas 2 linhas:
   ```text
   URL Tailscale (IP):   http://100.x.y.z:4789
   URL Tailscale (DNS):  http://codebit-colab:4789
   Token de acesso:      <64 caracteres hexadecimais>
   ```

> **Armazenamento efêmero (limpeza automática de `.blend`, scripts e intermediários):**
> - Todos os agentes recebem automaticamente `$CODEBIT_SCRATCH` (`/tmp/codebit-scratch/<taskId>` no SSD efêmero) para arquivos pesados temporários (`.blend`, scripts descartáveis, bakes, frames) e `$CODEBIT_DELIVERABLES` (`MyDrive/CodebitCloud/deliverables`) **somente** para entregas finais prontas (ex.: `.dcx`, `.glb`, `.mp4`).
> - O Codebit limpa `$CODEBIT_SCRATCH` automaticamente ao arquivar ou excluir a tarefa, quando o disco local passa de 80% (`watchdog.sh`) e ao desligar a VM (`stop.sh`). Nenhum intermediário pesado é enviado ao Google Drive!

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

A VM se mantém ligada sozinha: não depende de notebook aberto, do Codebit Desktop nem do celular (conectados, desconectados ou com a tela bloqueada).

1. **Quem mantém a VM viva — `keeper.py`.** O Colab recolhe uma VM com GPU cerca de 21 minutos depois que o último cliente desconecta de um kernel **pelo túnel do Colab** (o proxy de runtime). Medido em T4 (nov/2026), nada disto evita a recolha: usar o Codebit pelo Tailscale; o antigo ping `/tun/m/<endpoint>/keep-alive/` (responde `200` e não conta); um kernel em execução iniciada por conexão local, de dentro da VM; uma execução longa iniciada pelo túnel com o cliente já desconectado. O que mantém a VM é um cliente **conectado** a um kernel pelo túnel, como o `colab exec` enquanto roda. Por isso:
   - O `keeper.py` é esse cliente, rodando dentro da própria VM: mantém duas conexões WebSocket abertas pelo túnel (**vigílias**), cada uma com um kernel dedicado em execução contínua. Uma já basta; a outra é reserva.
   - Para conectar ele usa o **token do proxy de runtime da VM** (`/tmp/codebit-colab-proxy.json`), que vale 1 h e só para aquela VM. Quem liga a VM ou se conecta a ela entrega um novo. Uma vigília já conectada continua segurando a VM depois que o token vence (medido em uma T4: 25 min além do vencimento, sem queda); o token só é necessário para reconectar.
   - Para reabrir uma vigília depois que esse token vence, sem nenhum cliente por perto, ele pede outro ao Colab com a **credencial OAuth da conta Colab** que o cliente deixa em `/run/codebit-colab-keepalive.json` (só root lê; apagada no desligamento). É o único uso dela na VM.
   - O estado aparece em **Nuvem & VM → Proteção contra a ociosidade do Colab** e no diário (`vm-desprotegida` / `vm-protegida`). Ao se conectar a uma VM desprotegida, o Desktop e o celular entregam um token novo automaticamente.
2. **Quem decide desligar — `watchdog.py`** (iniciado pelo `watchdog.sh`):
   - Faz backup atômico de `codebit.sqlite` para o Google Drive **a cada 5 minutos**.
   - Desliga a VM somente depois de **60 minutos sem nenhum agente atuando** (`CODEBIT_IDLE_MINUTES`; `0` desativa). Conta como atuação: turno em execução, fila, trabalho em segundo plano, conversa rápida e geração de imagem. **Não** conta: Desktop/celular conectados, nem tarefa parada aguardando sua resposta.
   - Reergue o `keeper.py` e o `codebit-server` se algum deles cair (o `keeper.py` faz o mesmo com o watchdog).
3. **Desligamento — `stop.sh [idle|usuario|cliente]`:** **salva o trabalho em Git que ainda não foi enviado** (`prepare_shutdown.py`, detalhes abaixo), encerra o servidor, faz o backup final no Drive, **espera o rclone terminar de enviar o que ainda está só no disco da VM** (`drive_flush.py`) e só então libera a VM pelo mesmo serviço local usado por `google.colab.runtime.unassign()`. Por último encerra o `keeper.py`: se a liberação falhar, a VM fica ociosa e o próprio Colab a recolhe, sem ficar presa consumindo CUs.
   - **Commit + push antes de desligar:** para cada repositório Git aberto como projeto (e cada worktree de tarefa) com alterações sem commit ou commits sem push, um agente faz o commit e o push na branch de trabalho, como se você tivesse pedido. O que continuar pendente, ou quando nenhum agente puder atuar (conversa ainda trabalhando no repositório, projeto não confiável, agente lento ou com erro), vai sem agente para a branch `codebit-autosave/<branch>` no remoto; a branch de trabalho, a pasta e o índice não são alterados. Cada salvamento continua do anterior, sem `--force`.
   - O agente usado é o da conversa mais recente do repositório; na falta dele, um dos CLIs de assinatura (`claude`, `codex`, `agy`, `devin`). Ninguém aprova nada nesse turno: qualquer pedido de aprovação é recusado.
   - O resultado aparece no diário (`git-save projeto="…" resultado=agente|autosave|sem-remoto|falhou`) e como uma linha na conversa do projeto. Limite total de 8 min (`CODEBIT_GIT_SAVE_MAX_SEC`); `CODEBIT_GIT_SAVE=0` desliga.
   - O push usa o `GITHUB_TOKEN` configurado em **Nuvem & VM**: o boot o entrega ao git do usuário `codebit` (somente para `github.com`) e define a autoria dos commits com a conta dona do token. Ele precisa de **Contents: Read and write** nos repositórios usados.
   - Gravar na pasta do Drive termina assim que o arquivo cai no cache local; o envio acontece depois, e desmontar não o espera. Sem essa espera, uma entrega grande feita logo antes do desligamento (e o próprio backup) se perdia com a VM.
   - A espera vai até 15 min (`CODEBIT_DRIVE_FLUSH_MAX_SEC`) e desiste antes se o envio ficar 3 min parado (`CODEBIT_DRIVE_FLUSH_STALL_SEC`). O resultado fica no diário: `drive-flush ok …` ou `drive-flush incompleto pendentes=N motivo=…`.
4. **Diário — `/tmp/codebit-vm-journal.log`** (copiado para `CodebitCloud/data/vm-journal.log` a cada sync): registra boot, batidas a cada 5 min, reinícios e o motivo de cada desligamento. No boot seguinte, a linha `sessao-anterior-sem-desligamento` indica que a VM anterior não foi desligada pelo Codebit (foi recolhida pelo Colab: limite máximo de horas da VM, falta de créditos ou indisponibilidade).
5. Quando terminar seu trabalho manualmente:
   - Basta clicar no badge verde **Nuvem** no topo do **Codebit Desktop** → **Desligar VM (`stop.sh`)** — ele salva tudo no Drive e desliga o Colab automaticamente!

> O Colab ainda impõe um tempo máximo de vida por VM (da ordem de 12–24 h conforme o plano). Esse limite não é contornável; o diário mostra quando foi ele que encerrou a VM.

No notebook manual, a **Célula 1** continua vigiando `/tmp/codebit-stop-requested` e chama `runtime.unassign()` — redundante com o `stop.sh`, sem conflito.

---

## Projetos na VM: áreas de entregas

Na VM, um projeto criado **pelo nome** (**Projetos → + → Novo projeto**) não é uma pasta de trabalho: é uma **área de entregas** no Google Drive, em `CodebitCloud/projects/<nome>`. Ela sobrevive ao desligamento da VM sem nenhuma reconfiguração.

- **Onde o agente trabalha:** numa pasta própria da conversa, no disco temporário da VM. Arquivos intermediários, scripts específicos, bakes e caches ficam lá e somem com a VM.
- **Como algo entra no projeto:** o agente chama `project_deliver` (MCP `codebit_project`) com o arquivo final. Cada entrega com o mesmo nome vira a próxima versão.
- **O que o projeto guarda:** a versão atual e **exatamente uma anterior**; as mais antigas saem. A atual só sai do lugar depois que a nova entrou.

  ```
  CodebitCloud/projects/Armadura do Cavaleiro/
    entregas/armadura-v3.blend            versão atual
    anterior/entregas/armadura-v2.blend   a única anterior
    pecas/elmo-v1.glb                     peças reutilizáveis
    scripts/exportar-glb-v1.py            scripts genéricos
  ```

- **O que é recusado:** arquivos de construção (`.blend1`, `.tmp`, `.log`, caches), pastas inteiras (junte em um `.zip`) e scripts acima de 5 MB. O Drive aceita cerca de 2 arquivos por segundo, qualquer que seja o tamanho: é o que enche um projeto de trabalho.
- **Onde ver:** aba **Entregas** da conversa. Ela lê a própria pasta, então também mostra arquivos gravados direto no projeto, fora das entregas.

A pasta do Drive não serve como pasta de trabalho: nela `chmod +x` é ignorado (`./script` falha) e links simbólicos não funcionam. Abrir uma pasta que já existe na VM continua disponível no mesmo diálogo; ela funciona como antes, com o agente trabalhando dentro dela.

Sem o Google Drive montado, criar projeto pelo nome fica desligado: a pasta seria só o disco temporário da VM.

---

## Como ligar a VM pelo celular

### Hoje (já funcionando · 1 toque)
1. Instale o **Tailscale** no celular (Android/iOS) e entre na mesma conta.
2. Abra a sua cópia do notebook `Codebit_Colab_G4.ipynb` no navegador do celular e toque em **Adicionar à tela inicial** (cria um atalho igual a um app).
3. Para ligar o servidor pelo celular: abra o atalho → toque em **▶ na Célula 1** → aguarde ~1–2 min → pronto! O servidor já sobe autenticado no Tailscale e entra no monitor automático de economia de CUs.
4. *(Já funciona no navegador do celular também)* Com o Tailscale ligado no celular, acesse `http://codebit-colab:4789` (ou `http://100.x.y.z:4789`).

### Na Fase 3 (App Mobile dedicado — sem abrir o Colab)
- O App Mobile do Codebit usará a **Google Colab API oficial (`colaboratory.googleapis.com/v1beta/runtimes`)** para provisionar o runtime G4 (`CreateRuntime`), disparar o `bootstrap.sh` via `ConnectionInfo` e desligar (`DeleteRuntime`) com **1 único botão dentro do próprio aplicativo**, sem precisar abrir o navegador do Colab!

## Etapa 2A — Toolchain de Criação (Blender 5.2, Blockbench, Java 25/21/17, Elden Ring, Higgsfield MCP e TRELLIS.2)

O `bootstrap.sh` já executa automaticamente `setup-toolchain.sh` em todo boot (pode pular com `CODEBIT_SKIP_TOOLCHAIN=1`), entregando:
- **Blender 5.2** (`/usr/local/bin/blender`, Cycles OptiX/CUDA na RTX PRO 6000);
- **Blockbench Linux + MCP** (`/usr/local/bin/blockbench-headless` via `xvfb-run` + `mcp-remote`);
- **Java 25, 21 e 17** (`/opt/jdks/`, padrão JDK 25; Gradle detecta todos via `ORG_GRADLE_JAVA_INSTALLATIONS_PATHS`; troca manual com `eval $(use-java 21)`);
- **Elden Ring:** `.NET 9`, `Wine`, `yt-dlp` e venv Python `/opt/er-venv` (`soulstruct`, `numpy`, `pillow`, `scipy`, `trimesh`);
- **Higgsfield MCP oficial (`https://mcp.higgsfield.ai/mcp`)** pré-registrado no Codebit e no Claude Code (OAuth direto na sua conta Higgsfield, sem chave de API e sem depender do Blender conectado);
- **Geração 3D PBR gratuita local (`run-trellis2.sh`):** usa `Microsoft TRELLIS.2-4B` na RTX PRO 6000, baixando os pesos sob demanda no SSD efêmero `/tmp/hf-cache` (0 bytes no Google Drive):
  ```bash
  run-trellis2.sh referencia.png "$CODEBIT_SCRATCH/peca.glb" --faces 250000 --tex 2048
  ```

### Empacotar assets locais de referência do seu PC (só 1 vez)
No Windows (PowerShell na pasta `D:\Git\Codebit`), rode:
```powershell
powershell -ExecutionPolicy Bypass -File cloud\colab\pack-local-assets.ps1
```
Ele cria `codebit-cloud-assets.zip` na sua Área de Trabalho contendo **apenas** `Bodyref v003`, `docs/elden-ring/`, `chronotool`/templates WitchyBND/HKLibCLI, skills (`Codebit-Skills`), plugins do Blockbench e `higgsfield_blender.zip` (sem segredos nem saves). Envie esse zip para:
`Google Drive → MyDrive/CodebitCloud/assets/codebit-cloud-assets.zip`

## Uso Diário (depois do primeiro setup · ~1 a 2 minutos)

1. Abra sua cópia do notebook `Codebit_Colab_G4.ipynb` no Colab (no PC ou pelo atalho no celular) com runtime **G4** → **1 toque na Célula 1**.
2. No **Codebit Desktop**, clique em **Seu workspace local → Conectar à Nuvem** (URL e Token já ficam salvos!).
3. Ao terminar, clique no badge verde da GPU → **Desligar VM (`stop.sh`)**.

---

## Solução Rápida de Problemas (Troubleshooting)

- **Testei `curl http://100.x.y.z:4789` dentro do próprio Colab e deu timeout:** comportamento normal do Tailscale em modo `--tun=userspace-networking`. Dentro do Colab teste `curl http://127.0.0.1:4789/api/health`; o IP `100.x.y.z:4789` deve ser testado a partir do **seu PC Windows**!
- **O nome `http://codebit-colab:4789` não resolveu no Windows:** use o IP direto `http://100.x.y.z:4789` exibido pela Célula 2 ou ative **MagicDNS** no painel do Tailscale.
- **`codebit-server` não responde no Windows:** rode no Terminal do Colab `tail -n 50 /tmp/codebit-server.log` e `tail -n 30 /tmp/tailscaled.log` para ver o erro exato.
- **`agy` pediu login de novo ou reclamou de keyring bloqueado:** no Terminal do Colab, rode `eval $(dbus-launch --sh-syntax)` antes de rodar `agy`, faça login e execute `save-auth.sh` novamente.
- **Perdi o token de acesso:** no Colab, rode `!cat /tmp/codebit-data/server.token` (ele também fica salvo no Drive em `MyDrive/CodebitCloud/data/server.token`).

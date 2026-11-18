# MiniMax H3 Image local — instalação de 13/11/2026

Instalação em `D:\AI\ComfyUI`, integrada ao provedor ComfyUI do Codebit. Máquina: Ryzen 5 5600X, RTX 3060 de 12 GB e 32 GB de RAM. Este registro se refere ao modelo de **imagens**, com geração por texto.

Nesta instalação, os caminhos `output/minimax-h3/...` apontam para `D:\Git\Codebit\output\minimax-h3\...`.

## Uso

1. Execute `D:\AI\ComfyUI\Iniciar-MiniMax.cmd`. O script inicia o servidor em segundo plano e reutiliza um servidor que já estiver respondendo em `http://127.0.0.1:8188`.
2. No Codebit, selecione ComfyUI e o workflow **MiniMax H3 Image Q3 - RTX 3060**. O arquivo importável está em `D:\AI\ComfyUI\minimax-h3-q3.codebit.json`.
3. Use um prompt descritivo. O padrão mantido na tarefa é 1024 × 1024, seed 42, seis passos, Euler/simple, CFG 1 e denoise 1. O arquivo `output/minimax-h3/test-prompt.txt` contém o prompt exato.

Também foi validado 2048 × 2048. O seletor atual do Codebit só oferece 1024 × 1024, 1536 × 1024 e 1024 × 1536; por isso, a tarefa voltou a 1024 × 1024 depois da comparação. Para reproduzir 4 MP diretamente no ComfyUI, importe `output/minimax-h3/workflow-2048.api.json`. O arquivo equivalente de 1024 e uma cópia do workflow do Codebit estão na mesma pasta.

A tarefa usada na instalação foi configurada para esse workflow. Os três workflows Qwen existentes foram preservados. A escolha do modelo de imagens é independente da escolha do agente de programação.

O launcher aplica `--reserve-vram 2 --disable-pinned-memory --cache-none`, além de escutar apenas em `127.0.0.1:8188`. Logs de novas inicializações ficam em `D:\AI\ComfyUI\user\minimax-logs`. A inicialização automática padrão do Codebit não acrescenta essas opções; inicie pelo launcher para repetir esta configuração. Se já houver um servidor ativo, ele será reutilizado com as opções com que foi iniciado.

## Arquivos e versões

Os três downloads totalizam 22.081.705.024 bytes (22,08 GB). Revisões e SHA-256 completos estão em `output/minimax-h3/model-manifest.json`; todos foram conferidos após o download.

| Componente | Arquivo | Tamanho decimal |
| --- | --- | --- |
| Modelo de difusão | `models/diffusion_models/MiniMax-H3-Image-Pruned-Q3_K_M.gguf` | 8,91 GB |
| Codificador Qwen3-VL-32B truncado | `models/text_encoders/Qwen3vl_32b_h3-Q3_K_M.gguf` | 12,00 GB |
| VAE de imagem, 24 canais | `models/vae/minimax_h3_image_vae_fp16.safetensors` | 1,17 GB |

| Dependência | Antes | Depois |
| --- | --- | --- |
| ComfyUI | 0.44.0 (`0decb39e`) | 0.45.0 (`989d93d0`) |
| ComfyUI-GGUF, fork leejet | `373048b` | `ff8d486` + correção local descrita abaixo |
| Workflow templates | 0.11.103 | 0.11.105 |
| Templates core | 0.3.394 | 0.3.396 |
| Templates JSON | 0.1.129 | 0.1.131 |
| Templates media-assets-02 | 0.1.29 | 0.1.30 |

Python 3.13.5 e PyTorch 2.14.1+cu130 foram mantidos. `pip check` passou após a atualização. O workflow foi conferido contra `/object_info`: modelos, opções, entradas obrigatórias, tipos de conexões e bindings.

## Compatibilidade do codificador

A primeira tentativa falhou antes da amostragem com `Qwen3-VL requires a matching mmproj GGUF`. O arquivo de Abiray já contém os pesos visuais com nomes nativos do ComfyUI (`visual.*`) e 50 camadas de linguagem (`model.layers.*`). O carregador o interpretava como um par de arquivos llama.cpp.

Uma correção de oito linhas em `custom_nodes/ComfyUI-GGUF/loader.py` reconhece especificamente essa estrutura, preserva os nomes nativos e desquantiza o embedding para FP16. Os outros formatos seguem o caminho anterior. A correção está arquivada em `output/minimax-h3/native-encoder.patch`. Atualizações futuras do ComfyUI-GGUF devem preservar ou substituir essa correção por suporte equivalente; não descarte o patch sem conferir o carregamento.

`output/minimax-h3/check_loader_regression.py` passou: confere preservação das chaves/pesos nativos, o caminho padrão Qwen3-VL com mmproj, o erro quando faltam pesos visuais e o caminho Qwen2-VL. Esse teste usa dependências simuladas; a validação real do MiniMax é a geração das duas imagens abaixo. Não foi feita uma nova geração Qwen nesta tarefa.

O modelo de difusão já inclui `config.transformer.pdd_sigmas` e `pdd_steps=6` no próprio GGUF; não foi necessário modificar seus pesos nem instalar o script alternativo de correção do repositório.

## Resultado medido

Ambas as imagens foram geradas pelo MCP `codebit_images`, com provedor `comfyui` e modelo confirmado como `MiniMax-H3-Image-Pruned-Q3_K_M.gguf`. A ferramenta confirmou `promptKept: true`. Foram usados o mesmo prompt e seed 42; mudar a resolução muda também a composição.

| Saída | Tempo total | Pico de RAM do sistema | Menor RAM livre | Pico de VRAM do sistema |
| --- | --- | --- | --- | --- |
| `output/minimax-h3/test-1024.png` | 108,984 s | 30,35 GiB | 1,58 GiB | 11.798 MiB |
| `output/minimax-h3/test-2048.png` | 110,263 s | 31,33 GiB | 0,60 GiB | 11.655 MiB |

Os tempos incluem carregar os modelos, processar o texto, executar os seis passos e decodificar o VAE. A primeira imagem teve inicialização/compilação mais custosa; não se deve interpretar esses dois tempos como equivalência de desempenho entre as resoluções. São duas execuções, sem benchmark estatístico.

`output/minimax-h3/metrics.csv` registra RAM e GPU a cada cinco segundos. As leituras são do sistema inteiro, incluindo outros aplicativos, e podem perder picos breves. `results.json` e `history.json` guardam métricas, tempos e os grafos efetivamente executados. O monitor foi encerrado e os modelos foram liberados da memória ao concluir; o servidor permaneceu disponível.

Na inspeção visual, ambas mostram três flores brancas, caneca verde-azulada, uma laranja e o texto exato “MINIMAX H3”. A versão de 2048 apresentou vapor mais visível e composição mais aberta. Há desvios: o vaso de 2048 tem formato de garrafa em vez do cilindro pedido; a colher alcança a borda do quadro. O teste demonstra funcionamento e boa adesão geral, sem estabelecer superioridade sobre outros modelos.

A limitação observada foi a RAM: 4 MP concluiu, mas deixou apenas cerca de 600 MiB livres. Feche aplicativos pesados antes de gerar e evite tarefas de IA simultâneas. Não foi necessário alterar paginação, encerrar aplicativos do usuário ou usar uma API externa de imagens.

## Referências

- [GGUF de Abiray e parâmetros de geração](https://huggingface.co/Abiray/MiniMax-H3-Image-GGUF)
- [Codificador Q3 usado no teste](https://huggingface.co/Abiray/Qwen3-VL-32B-Instruct-GGUF)
- [Tutorial oficial do ComfyUI](https://docs.comfy.org/tutorials/image/minimax/minimax-h3-image)

O tutorial inicia seus templates em aproximadamente 4 MP. O teste de 1 MP serve primeiro para verificar funcionamento e custo nesta máquina; sua qualidade não representa necessariamente o melhor resultado do modelo. Edição por referência e resoluções de 16 MP não estão validadas por este teste.

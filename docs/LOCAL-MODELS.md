# Modelos locais no Codebit

O agente **Local** usa um processo `llama-server` gerenciado pelo Codebit para inferência e o Codex CLI instalado para executar ferramentas, permissões, MCP e histórico. Não exige login na OpenAI e não troca automaticamente para um provedor pago. Ferramentas MCP configuradas pelo usuário podem acessar serviços externos; inferência local não torna essas ferramentas offline.

## Configuração

1. Abra **Configurações → Agentes → Local**. O executável mostrado no topo é o **Codex CLI**, usado pelo executor de ferramentas.
2. No painel **Motor local e modelos GGUF**, instale o pacote CPU ou Vulkan do llama.cpp. A instalação automática é para Windows x64 e usa a versão oficial mais recente com digest SHA-256 publicado no GitHub. Também é possível selecionar um `llama-server.exe` já instalado, com suporte à API Responses.
3. Importe um GGUF existente ou informe uma URL HTTPS direta e seu SHA-256 para baixar pelo Codebit. Use um modelo de instruções que suporte chamadas de ferramentas. O cabeçalho GGUF é verificado, mas a compatibilidade da arquitetura e do template só é estabelecida ao carregar e usar o modelo.
4. Configure contexto e camadas GPU. O padrão é 16.384 tokens e **0 camadas GPU (CPU)**; instalar Vulkan não muda esse valor. `999` tenta colocar todas as camadas na GPU. Reduza contexto/camadas caso falte memória. Não há estimativa automática de VRAM nesta versão.
5. Selecione **Local** e o modelo na conversa. O motor inicia no primeiro envio. Não é necessário abrir Ollama, LM Studio ou um terminal para manter um servidor em execução.

## Ciclo de vida e arquivos

- O motor escuta somente em `127.0.0.1`, em porta dinâmica, com token efêmero. O processo de inferência não recebe os secrets dos projetos.
- Sessões do mesmo modelo compartilham o motor, com uma vaga de inferência. Para trocar de modelo/configuração, encerre as sessões locais atuais. Subagentes nativos do CLI ficam desativados no agente Local nesta versão.
- Quando a última sessão fecha, o processo é encerrado e libera sua memória. O Codebit também encerra o processo ao sair. Uma nova sessão pode precisar carregar os pesos novamente.
- O catálogo e as configurações ficam em `local-models/config.json`, dentro da pasta de dados do Codebit. Downloads ficam em `local-models/models`; versões do motor, em `local-models/engines`.
- Importar registra o caminho original, sem copiar os pesos. **Remover da lista** preserva o arquivo, inclusive quando baixado pelo Codebit.
- Downloads são gravados em `.part`, verificados antes do registro e podem ser cancelados. Não há retomada de download nesta versão. Instalações anteriores do motor são preservadas.
- Esta versão aceita texto e anexos de arquivos de texto. Não configura projetores multimodais para enviar imagens diretamente ao modelo.

## Validação e limites

`tests/local-models.test.ts` usa exclusivamente o servidor HTTP local de `tests/fixtures/llama-server.mjs` e o CLI falso `tests/fixtures/agent.mjs`. Cobre registro, persistência, integridade de downloads, isolamento de ambiente, compartilhamento/encerramento do processo, cancelamento, Planejar e encaminhamento de aprovação para o inspetor de comandos. Não executa um modelo real nem mede qualidade de programação.

A capacidade de um modelo seguir instruções e usar ferramentas precisa ser validada separadamente com os pesos escolhidos. Um arquivo GGUF válido não garante que o modelo conclua tarefas de programação.

Validação da implementação em 17/11/2026: `npm run check` aprovado; `CODEBIT_COMFYUI_AUTOSTART=0 npm test` com **360 testes aprovados em 28 arquivos**; `npm run build` aprovado. O build mantém o aviso de tamanho de chunks do renderer. Nenhum motor ou peso real foi instalado por essa validação; não foi realizado benchmark de GPU. Os testes assíncronos de estado do Claude usam espera máxima de 10 segundos para acomodar inicialização de subprocessos, preservando as asserções.

Referência de protocolo e opções: [servidor oficial do llama.cpp](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md).

import { useEffect, useState } from "react";
import type { LocalState } from "../shared/local";
import { api } from "./api";
import { tr } from "./i18n";

export function LocalModelsSettings() {
  const [state, setState] = useState<LocalState>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [context, setContext] = useState(16384);
  const [gpu, setGpu] = useState(0);
  const [url, setUrl] = useState("");
  const [sha256, setSha256] = useState("");
  useEffect(() => {
    let mounted = true;
    const read = () =>
      api<LocalState>("local.state")
        .then((value) => {
          if (mounted) setState(value);
        })
        .catch((e) => {
          if (mounted) setError(String(e.message));
        });
    void api<LocalState>("local.state")
      .then((value) => {
        if (mounted) {
          setState(value);
          setContext(value.context);
          setGpu(value.gpuLayers);
        }
      })
      .catch((e) => {
        if (mounted) setError(String(e.message));
      });
    const timer = setInterval(read, 1500);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, []);
  async function run(method: string, args = {}) {
    setPending(true);
    setError("");
    try {
      setState(await api<LocalState>(method, args));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  const busy = pending || !!state?.busy;
  return (
    <div className="settings-card">
      <h4>{tr("Motor local e modelos GGUF")}</h4>
      <p className="help">
        {tr(
          "O Codebit gerencia o llama.cpp. O Codex CLI executa as ferramentas, sem login na OpenAI. Use um modelo de instruções com suporte a ferramentas.",
        )}
      </p>
      <p className="help">
        {state?.enginePath || tr("Motor não instalado")}
        {state?.engineVersion ? ` · ${state.engineVersion}` : ""}
      </p>
      <div className="provider-actions">
        <button
          disabled={busy || !!state?.running}
          onClick={() => void run("local.install", { backend: "vulkan" })}
        >
          {tr("Instalar motor GPU (Vulkan)")}
        </button>
        <button
          disabled={busy || !!state?.running}
          onClick={() => void run("local.install", { backend: "cpu" })}
        >
          {tr("Instalar motor CPU")}
        </button>
        <button
          disabled={busy || !!state?.running}
          onClick={() => void run("local.enginePath")}
        >
          {tr("Selecionar llama-server.exe")}
        </button>
      </div>
      <label>
        {tr("Contexto (tokens)")}
        <input
          type="number"
          min={4096}
          max={131072}
          step={1024}
          value={context}
          onChange={(e) => setContext(Number(e.target.value))}
        />
      </label>
      <label>
        {tr("Camadas na GPU (0 = CPU)")}
        <input
          type="number"
          min={0}
          max={999}
          value={gpu}
          onChange={(e) => setGpu(Number(e.target.value))}
        />
      </label>
      <p className="help">
        {tr(
          "Contextos maiores consomem mais memória. Configure camadas GPU após instalar o motor Vulkan; 999 tenta carregar todas na GPU.",
        )}
      </p>
      <button
        disabled={busy || !!state?.running}
        onClick={() => void run("local.configure", { context, gpuLayers: gpu })}
      >
        {tr("Salvar configuração local")}
      </button>
      <p className="help">
        {state?.running
          ? tr("Motor em execução")
          : tr("Motor parado; inicia ao enviar uma mensagem")}
      </p>
      <button
        disabled={busy || !state?.running}
        onClick={() => void run("local.stop")}
      >
        {tr("Parar motor local")}
      </button>
      <p className="help">
        {tr(
          "Encerre as sessões locais antes de trocar o modelo ou parar o motor. A memória é liberada quando a última sessão fecha.",
        )}
      </p>
      <button disabled={busy} onClick={() => void run("local.import")}>
        {tr("Importar GGUF existente")}
      </button>
      {state?.models.map((model) => (
        <div key={model.id} className="settings-card">
          <strong>{model.name}</strong>
          <p className="help">
            {(model.bytes / 1024 ** 3).toFixed(2)} GiB · {model.path}
          </p>
          <button
            disabled={busy || model.id === state.running}
            onClick={() => void run("local.remove", { id: model.id })}
          >
            {tr("Remover da lista (preservar arquivo)")}
          </button>
        </div>
      ))}
      <label>
        {tr("URL HTTPS do GGUF")}
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://huggingface.co/…/resolve/main/model.gguf"
        />
      </label>
      <label>
        {tr("SHA-256 esperado")}
        <input
          value={sha256}
          onChange={(e) => setSha256(e.target.value.trim())}
        />
      </label>
      <button
        disabled={busy || !url || !/^[a-f\d]{64}$/i.test(sha256)}
        onClick={() => void run("local.download", { url, sha256 })}
      >
        {tr("Baixar modelo")}
      </button>
      {state?.busy && (
        <div role="status">
          <p>
            {state.busy} · {(state.downloaded / 1024 ** 2).toFixed(0)} MiB
            {state.total
              ? ` / ${(state.total / 1024 ** 2).toFixed(0)} MiB`
              : ""}
          </p>
          <button
            onClick={() =>
              void api("local.cancel").catch((e) => setError(e.message))
            }
          >
            {tr("Cancelar download")}
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="help">
          {error}
        </p>
      )}
    </div>
  );
}

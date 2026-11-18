import { useState } from "react";
import type { Snapshot } from "../shared/types";
import { api } from "./api";

export function AgentApiKey({
  agent,
  snapshot,
  run,
}: {
  agent: "codex" | "claude" | "antigravity";
  snapshot: Snapshot;
  run: <T>(work: () => Promise<T>) => Promise<T | undefined>;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const name =
    agent === "codex"
      ? "CODEX_API_KEY"
      : agent === "claude"
        ? "CLAUDE_API_KEY"
        : "ANTIGRAVITY_API_KEY";
  const label =
    agent === "codex"
      ? "Chave de API do Codex (OpenAI)"
      : agent === "claude"
        ? "Chave de API do Claude (Anthropic)"
        : "Chave de API do Antigravity (Gemini API)";
  const agentLabel =
    agent === "codex"
      ? "Codex"
      : agent === "claude"
        ? "Claude"
        : "Antigravity";
  const saved = snapshot.secrets.find((s) => s.name === name);
  const change = (remove: boolean) =>
    void run(async () => {
      setBusy(true);
      try {
        if (remove && saved) await api("secrets.delete", { id: saved.id });
        else
          await api("secrets.save", {
            id: saved?.id,
            name,
            value: value.trim(),
            description: `Autenticação por API do ${agentLabel}`,
          });
        setValue("");
        await api("auth", { agent });
      } finally {
        setBusy(false);
      }
    });
  return (
    <div className="settings-card">
      <label>
        {label}
        <input
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          aria-label={label}
          value={value}
          disabled={busy}
          placeholder={
            saved
              ? "Chave salva; preencha para substituir"
              : "Cole sua chave de API"
          }
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      <p className="help">
        {saved
          ? "Chave de API cadastrada para uso prioritário ou quando a assinatura esgotar."
          : "Sem chave salva: usa o login local do CLI."}{" "}
        A chave fica cifrada em Secrets. O uso da API é cobrado por consumo,
        separado da assinatura. A assinatura é usada primeiro; a troca para a API
        é automática quando a cota acabar. Marque Priorizar API na seleção do
        agente da sessão para usar a API desde o início.
      </p>
      <button
        className="quiet"
        disabled={busy || !value.trim()}
        onClick={() => change(false)}
      >
        {busy ? "Atualizando…" : "Salvar chave e consultar modelos"}
      </button>
      {saved && (
        <button className="quiet" disabled={busy} onClick={() => change(true)}>
          Remover chave de API
        </button>
      )}
    </div>
  );
}

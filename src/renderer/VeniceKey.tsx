import { useState } from "react";
import type { Snapshot } from "../shared/types";
import { api } from "./api";

// The Venice key, shared by the Venice agent and the Venice image provider.
// It lives in Secrets as VENICE_API_KEY.
export function VeniceKey({
  snapshot,
  run,
  onSaved,
}: {
  snapshot: Snapshot;
  run: <T>(work: () => Promise<T>) => Promise<T | undefined>;
  // What else to refresh after the key changes, such as the image models.
  onSaved?: () => Promise<unknown>;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const saved = snapshot.secrets.find((s) => s.name === "VENICE_API_KEY");
  const change = (remove: boolean) =>
    void run(async () => {
      setBusy(true);
      try {
        if (remove && saved) await api("secrets.delete", { id: saved.id });
        else
          await api("secrets.save", {
            id: saved?.id,
            name: "VENICE_API_KEY",
            value: value.trim(),
            description: "API da Venice (agente e imagens)",
          });
        setValue("");
        // Checks the new key right away; without one there is nothing to check.
        if (!remove) await api("auth", { agent: "venice" });
        await onSaved?.();
      } finally {
        setBusy(false);
      }
    });
  return (
    <div className="settings-card">
      <label>
        Chave de API da Venice
        <input
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          aria-label="Chave de API da Venice"
          value={value}
          disabled={busy}
          placeholder={
            saved ? "Chave salva; preencha para substituir" : "VENICE_API_KEY"
          }
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      <p className="help">
        Crie a chave em venice.ai, em Settings → API. Ela fica cifrada em
        Secrets e serve ao agente Venice e às imagens da Venice; o uso é cobrado
        por consumo, do saldo da sua conta da Venice.
      </p>
      <div className="button-row">
        <button
          className="quiet"
          disabled={busy || !value.trim()}
          onClick={() => change(false)}
        >
          {busy ? "Atualizando…" : "Salvar chave e consultar modelos"}
        </button>
        {saved && (
          <button
            className="quiet"
            disabled={busy}
            onClick={() => change(true)}
          >
            Remover chave
          </button>
        )}
      </div>
    </div>
  );
}

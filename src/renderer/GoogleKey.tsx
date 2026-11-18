import { useState } from "react";
import type { Snapshot } from "../shared/types";
import { api } from "./api";

// The Gemini API key used by the Google image provider (Gemini Image / Imagen 4).
// Stored in Secrets as GEMINI_API_KEY and isolated from Antigravity's Google login.
export function GoogleKey({
  snapshot,
  run,
  onSaved,
}: {
  snapshot: Snapshot;
  run: <T>(work: () => Promise<T>) => Promise<T | undefined>;
  onSaved?: () => Promise<unknown>;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const saved = snapshot.secrets.find((s) => s.name === "GEMINI_API_KEY");
  const change = (remove: boolean) =>
    void run(async () => {
      setBusy(true);
      try {
        if (remove && saved) await api("secrets.delete", { id: saved.id });
        else
          await api("secrets.save", {
            id: saved?.id,
            name: "GEMINI_API_KEY",
            value: value.trim(),
            description: "API Google Gemini e Imagen (imagens)",
          });
        setValue("");
        await onSaved?.();
      } finally {
        setBusy(false);
      }
    });
  return (
    <div className="settings-card">
      <label>
        Chave da Gemini API (Google AI Studio)
        <input
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          aria-label="Chave da Gemini API (Google AI Studio)"
          value={value}
          disabled={busy}
          placeholder={
            saved ? "Chave salva; preencha para substituir" : "GEMINI_API_KEY"
          }
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      <p className="help">
        Crie a chave no Google AI Studio (aistudio.google.com/apikey). Ela fica
        cifrada em Secrets como GEMINI_API_KEY, é cobrada por consumo na API e
        permanece isolada do login da sua assinatura Google AI no Antigravity.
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

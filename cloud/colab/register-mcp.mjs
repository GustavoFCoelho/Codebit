#!/usr/bin/env node
// Registra servidores MCP padrão na VM Colab (ex.: Higgsfield MCP oficial remoto)
// diretamente no SQLite do Codebit de forma idempotente, sem sobrescrever entradas existentes.

import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";

const dataDir = process.argv[2] || process.env.CODEBIT_DATA_DIR || "/tmp/codebit-data";
const dbPath = join(dataDir, "codebit.sqlite");
if (!existsSync(dbPath)) {
  console.log(`[register-mcp] Banco ainda não existe em ${dbPath}; ignorando.`);
  process.exit(0);
}

const defaults = [
  {
    id: "cloud-higgsfield-official",
    name: "higgsfield",
    agent: "both",
    enabled: true,
    transport: "http",
    url: "https://mcp.higgsfield.ai/mcp",
  },
];

const db = new DatabaseSync(dbPath);
try {
  const row = db
    .prepare("SELECT data FROM records WHERE kind='settings' AND id='main'")
    .get();
  if (!row) {
    console.log("[register-mcp] Registro settings/main ainda não inicializado; ignorando.");
    process.exit(0);
  }
  const settings = JSON.parse(String(row.data));
  const list = Array.isArray(settings.mcp) ? settings.mcp : [];
  let added = 0;
  for (const item of defaults) {
    const exists = list.some(
      (m) =>
        m.id === item.id ||
        String(m.name || "").toLowerCase() === item.name.toLowerCase(),
    );
    if (!exists) {
      list.push(item);
      added++;
    }
  }
  if (added > 0) {
    settings.mcp = list;
    db.prepare("UPDATE records SET data=? WHERE kind='settings' AND id='main'").run(
      JSON.stringify(settings),
    );
    console.log(`[register-mcp] ${added} servidor(es) MCP registrados no Codebit (higgsfield).`);
  } else {
    console.log("[register-mcp] MCP higgsfield já estava configurado.");
  }
} finally {
  db.close();
}

import { useEffect, useState } from "react";
import { Box, FileCode2, LoaderCircle, PackageCheck, RefreshCw } from "lucide-react";
import type { Project, ProjectDeliveries, Task } from "../shared/types";
import { api } from "./api";
import { tr, useLanguage } from "./i18n";
import { formatBytes } from "./ImageViewer";

// What a delivery project holds: read from the project folder itself, so it
// also shows files that came in without being delivered.
export function DeliveriesPanel({
  project,
  task,
  run,
}: {
  project: Project;
  task: Task;
  run: any;
}) {
  useLanguage();
  const [data, setData] = useState<ProjectDeliveries>();
  const [loading, setLoading] = useState(true);
  async function load() {
    setLoading(true);
    try {
      setData(await api<ProjectDeliveries>("project.deliveries", { id: project.id }));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    setData(undefined);
  }, [project.id]);
  // A delivery is made during a turn: look again whenever one ends.
  useEffect(() => {
    void run(load);
  }, [project.id, task.id, task.status]);
  const groups = (["entrega", "peca", "script"] as const)
    .map((group) => ({
      group,
      items: (data?.items ?? []).filter((d) => d.group === group),
    }))
    .filter((g) => g.items.length);
  return (
    <div className="file-panel deliveries-panel">
      <div className="panel-heading">
        <span className="truncate" title={project.path}>
          {project.name}
        </span>
        {data && (
          <span className="count">
            {tr("{n} arquivo(s) · {size}", {
              n: data.files,
              size: formatBytes(data.bytes),
            })}
          </span>
        )}
        <button
          className="icon"
          title={tr("Atualizar entregas")}
          aria-label={tr("Atualizar entregas")}
          onClick={() => void run(load)}
        >
          <RefreshCw size={15} />
        </button>
      </div>
      {groups.map(({ group, items }) => (
        <div className="deliveries-group" key={group}>
          <div className="deliveries-group-title">
            {group === "entrega"
              ? tr("Entregas")
              : group === "peca"
                ? tr("Peças")
                : tr("Scripts")}
          </div>
          {items.map((d) => (
            <div className="delivery-row" key={d.file}>
              {group === "script" ? (
                <FileCode2 size={15} />
              ) : group === "peca" ? (
                <Box size={15} />
              ) : (
                <PackageCheck size={15} />
              )}
              <div className="delivery-main">
                <div className="delivery-title">
                  <span className="truncate">{d.name}</span>
                  <span className="badge">v{d.version}</span>
                  <span className="delivery-size">{formatBytes(d.size)}</span>
                </div>
                <div className="delivery-file truncate" title={d.file}>
                  {d.file}
                </div>
                {d.note && <div className="delivery-note">{d.note}</div>}
                {d.previous && (
                  <div className="delivery-previous">
                    {tr("Anterior mantida: v{v} ({size})", {
                      v: d.previous.version,
                      size: formatBytes(d.previous.size),
                    })}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      ))}
      {loading && !data ? (
        <p className="help padded" role="status">
          <LoaderCircle size={13} className="spin" /> {tr("Carregando entregas…")}
        </p>
      ) : (
        !groups.length && (
          <p className="help padded">
            {tr(
              "Nenhuma entrega ainda. O agente trabalha na pasta da conversa e coloca aqui só os arquivos finais.",
            )}
          </p>
        )
      )}
      {!!data?.strayFiles && (
        <p className="help padded" role="status">
          {tr(
            "{n} arquivo(s) nesta pasta não entraram como entrega (foram gravados direto no projeto).",
            { n: data.strayFiles },
          )}
        </p>
      )}
    </div>
  );
}

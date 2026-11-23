import type { DesktopAPI } from "../shared/types";
declare global {
  interface Window {
    codebit: DesktopAPI;
  }
}
export const api = <T = any>(method: string, args?: any): Promise<T> =>
  window.codebit.call<T>(method, args);
export const artifactUrl = (id: string) =>
  `codebit://artifact/${encodeURIComponent(id)}`;
// An image mentioned in a task's chat; relative paths use the task folder.
export const fileUrl = (taskId: string, path: string) =>
  `codebit://file/${encodeURIComponent(taskId)}?path=${encodeURIComponent(path)}`;
// An image referenced from a Markdown file outside (or inside) a task folder.
export const fileDirUrl = (dir: string, path: string) =>
  `codebit://file/_dir?base=${encodeURIComponent(dir)}&path=${encodeURIComponent(path)}`;
// Any local image opened in Codebit's built-in image viewer.
export const fileAbsUrl = (path: string, version?: number) =>
  `codebit://file/_abs?path=${encodeURIComponent(path)}${version !== undefined ? `&v=${encodeURIComponent(String(version))}` : ""}`;
export const fileName = (path: string) => path.split(/[\\/]/).pop() || path;
export const fileDir = (path: string) => {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return i > 0 ? path.slice(0, i) : "";
};
export const readBase64 = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

import { useSyncExternalStore } from "react";
import {
  defaultLanguage,
  isLanguage,
  localeOf,
  translate,
  type Language,
} from "../shared/i18n";
import { effortLabel } from "../shared/models";
// The language lives in the settings; a copy here lets the first paint use
// it before the settings arrive.
const saved =
  typeof localStorage !== "undefined"
    ? localStorage.getItem("codebit.language")
    : null;
let current: Language = isLanguage(saved) ? saved : defaultLanguage;
if (typeof document !== "undefined") document.documentElement.lang = current;
const listeners = new Set<() => void>();
export function setLanguage(language: Language) {
  if (language === current) return;
  current = language;
  if (typeof localStorage !== "undefined")
    localStorage.setItem("codebit.language", language);
  if (typeof document !== "undefined") document.documentElement.lang = language;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
// Components with translated text call this to redraw when it changes;
// memoized ones need it even when their parent already calls it.
export function useLanguage() {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => current,
  );
}
// The Portuguese text in the interface language.
export const tr = (text: string, vars?: Record<string, string | number>) =>
  translate(current, text, vars);
// Locale for dates and numbers in the interface language.
export const uiLocale = () => localeOf(current);
export const effortName = (value: string) => tr(effortLabel(value));

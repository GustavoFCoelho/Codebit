import { en } from "./locales/en";
// Interface languages. The Portuguese text is the key: pt-BR shows it as
// written, and each other language maps it to its own text.
export type Language = "pt-BR" | "en";
export const defaultLanguage: Language = "pt-BR";
// Each name in its own language, as language pickers usually show them.
export const languages: { id: Language; name: string }[] = [
  { id: "pt-BR", name: "Português (Brasil)" },
  { id: "en", name: "English" },
];
const dictionaries: Record<Language, Record<string, string>> = {
  "pt-BR": {},
  en,
};
export const isLanguage = (value: unknown): value is Language =>
  languages.some((l) => l.id === value);
// The text in the language; one still without a translation stays in
// Portuguese. Marks like {name} are filled from vars.
export function translate(
  language: Language | undefined,
  text: string,
  vars?: Record<string, string | number>,
) {
  const value = dictionaries[language ?? defaultLanguage]?.[text] ?? text;
  return vars
    ? value.replace(/\{(\w+)\}/g, (mark, key: string) =>
        key in vars ? String(vars[key]) : mark,
      )
    : value;
}
// Locale for dates and numbers shown in the language.
export const localeOf = (language?: Language) =>
  language === "en" ? "en-US" : "pt-BR";

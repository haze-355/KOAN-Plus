import { StartupStatus } from "../StartupStatus";
import { createContext, useCallback, useMemo, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { dates, messages } from "./format";
import type { en } from "./en";

export const languages = { ja: "日本語", en: "English", "zh-Hans": "简体中文", "zh-Hant": "繁體中文", ko: "한국어" } as const;
export type Language = keyof typeof languages;
export type Message = keyof typeof en;
type Catalog = Record<Message, string>;
type Translation = { language: Language; catalog: Catalog | null; failed?: boolean };
const japanese: Translation = { language: "ja", catalog: null };
const catalogs = {
  en: async () => (await import("./en")).en,
  "zh-Hans": async () => (await import("./zh-Hans")).zhHans,
  "zh-Hant": async () => (await import("./zh-Hant")).zhHant,
  ko: async () => (await import("./ko")).ko,
} satisfies Record<Exclude<Language, "ja">, () => Promise<Catalog>>;
export const languageKey = "koan-plus-display-language";

export function isLanguage(value: unknown): value is Language {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(languages, value);
}

export function resolveLanguage(saved: unknown, preferred: readonly string[]): Language {
  if (isLanguage(saved)) return saved;
  for (const tag of preferred) {
    const [code, variant] = tag.toLowerCase().split("-");
    if (code === "zh") return ["hant", "tw", "hk", "mo"].includes(variant) ? "zh-Hant" : "zh-Hans";
    if (isLanguage(code)) return code;
  }
  return "ja";
}

function browserLanguage() {
  return resolveLanguage(null, navigator.languages?.length ? navigator.languages : [navigator.language]);
}

type Locale = {
  language: Language;
  t: (key: Message) => string;
  translateLabel: (text: string, fallback?: string) => string;
  save: (next: Language) => Promise<void>;
  saving: boolean;
  error: Message | null;
};

const Context = createContext<Locale | null>(null);

export function useLocale() {
  const value = useContext(Context);
  if (!value) throw new Error("Missing LanguageProvider");
  // Preserve the original diagnostics in Japanese. Other locales use a local
  // summary for unstructured errors from the extension or browser.
  const diagnostic = (text: string, fallback: Message) =>
    value.language === "ja" ? text : value.translateLabel(text, value.t(fallback));
  return { ...value, diagnostic, dates: dates[value.language], msg: messages[value.language] };
}

function readMirror() {
  try {
    const value = localStorage.getItem(languageKey);
    return isLanguage(value) ? value : null;
  } catch {
    return null;
  }
}

function mirror(value: Language | null) {
  try {
    if (value) localStorage.setItem(languageKey, value);
    else localStorage.removeItem(languageKey);
  } catch {
    // Extension storage remains authoritative when the local mirror is unavailable.
  }
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const storage = (typeof browser !== "undefined" ? browser.storage : undefined) ?? (typeof chrome !== "undefined" ? chrome.storage : undefined);
  const [saved, setSaved] = useState(readMirror);
  const [preferred, setPreferred] = useState(browserLanguage);
  const [ready, setReady] = useState(!storage);
  const [saving, setSaving] = useState(false);
  const [storageError, setError] = useState<Message | null>(null);
  const requested = saved ?? preferred;
  const [loaded, setLoaded] = useState<Translation | null>(!storage && requested === "ja" ? japanese : null);
  const { language, catalog } = loaded ?? japanese;

  // Keep the current UI mounted while switching languages, including unsaved form fields.
  useEffect(() => {
    if (!ready) {
      if (saved && saved !== "ja") void catalogs[saved]().catch(() => {});
      return;
    }
    if (requested === "ja") {
      setLoaded(japanese);
      return;
    }
    let active = true;
    catalogs[requested]().then(
      catalog => {
        if (active) setLoaded({ language: requested, catalog });
      },
      () => {
        if (active) setLoaded({ ...japanese, failed: true });
      },
    );
    return () => { active = false; };
  }, [ready, requested, saved]);

  useLayoutEffect(() => { document.documentElement.lang = language; }, [language]);

  useEffect(() => {
    let active = true;
    let changed = false;
    const apply = (value: unknown) => {
      if (!active) return;
      const next = isLanguage(value) ? value : null;
      if (storage) mirror(next);
      setSaved(next);
      setError(null);
      setReady(true);
    };
    const onChanged: Parameters<NonNullable<typeof storage>["onChanged"]["addListener"]>[0] = (changes, area) => {
      if (area !== "local" || !changes[languageKey]) return;
      changed = true;
      apply(changes[languageKey].newValue);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === languageKey || event.key === null) apply(event.newValue);
    };
    const onLanguage = () => setPreferred(browserLanguage());
    window.addEventListener("languagechange", onLanguage);
    async function load() {
      try {
        if (storage) storage.onChanged.addListener(onChanged);
        else window.addEventListener("storage", onStorage);
        const value = storage ? (await storage.local.get(languageKey))[languageKey] : localStorage.getItem(languageKey);
        if (!changed) apply(value);
      } catch {
        if (!active || changed) return;
        setError("表示言語を読み込めませんでした。");
        setReady(true);
      }
    }
    void load();
    return () => {
      active = false;
      window.removeEventListener("languagechange", onLanguage);
      window.removeEventListener("storage", onStorage);
      storage?.onChanged.removeListener(onChanged);
    };
  }, [storage]);

  const save = useCallback(async (next: Language) => {
    if (saving || saved === next) return;
    setSaving(true);
    try {
      if (storage) {
        await storage.local.set({ [languageKey]: next });
        mirror(next);
      }
      else localStorage.setItem(languageKey, next);
      setSaved(next);
      setError(null);
    } catch {
      setError("表示言語を保存できませんでした。もう一度お試しください。");
    } finally {
      setSaving(false);
    }
  }, [saving, saved, storage]);

  const t = useCallback((key: Message) => catalog?.[key] ?? key, [catalog]);
  const translateLabel = useCallback((text: string, fallback = text) =>
    catalog && Object.prototype.hasOwnProperty.call(catalog, text) ? catalog[text as Message] : fallback, [catalog]);
  const error = storageError ?? (loaded?.failed ? "表示言語を読み込めませんでした。" : null);
  const value = useMemo(() => ({ language, t, translateLabel, save, saving, error }), [language, t, translateLabel, save, saving, error]);
  return <Context.Provider value={value}>
    {ready && loaded ? children : <StartupStatus message={t("KOAN Plus を読み込んでいます…")} />}
  </Context.Provider>;
}

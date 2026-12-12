import { isLanguage, languages, useLocale } from "./i18n";

export function LanguageSelect({ compact = false }: { compact?: boolean }) {
  const { language, t, save, saving, error } = useLocale();
  return <>
    <label className="language-select">
      <span className={compact ? "sr-only" : undefined}>{t("表示言語")}</span>
      <span className="language-field">
        <select value={language} disabled={saving}
          aria-describedby={compact ? undefined : "display-language-description"}
          onChange={event => {
            const value = event.target.value;
            if (isLanguage(value)) void save(value);
          }}>
          {Object.entries(languages).map(([code, name]) =>
            <option key={code} value={code} lang={code}>{name}</option>)}
        </select>
      </span>
    </label>
    {error && <p role="alert">{t(error)}</p>}
  </>;
}

export function DisplayLanguageSetting() {
  const { t } = useLocale();
  return (
    <section className="section settings-card">
      <div className="settings-grid"><LanguageSelect /></div>
      <p id="display-language-description">{t("KOAN Plusの画面と日英併記のKOAN掲示に使う言語を選べます。")}</p>
    </section>
  );
}

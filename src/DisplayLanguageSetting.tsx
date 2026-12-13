import { isLanguage, languages, useLocale } from "./i18n";

export function LanguageSelect() {
  const { language, t, save, saving, error } = useLocale();
  return <>
    <label className="language-select">
      <span className="sr-only">{t("表示言語")}</span>
      <span className="language-field">
        <select value={language} disabled={saving}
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

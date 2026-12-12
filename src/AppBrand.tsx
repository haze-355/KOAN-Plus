import { StartupStatus } from "./StartupStatus";
import { useLocale } from "./i18n";

export function AppBrand() {
  return <div className="app-brand"><strong>KOAN <b>Plus</b></strong></div>;
}

export function Startup() {
  const { t } = useLocale();
  return <StartupStatus message={t("KOAN Plus を読み込んでいます…")} />;
}

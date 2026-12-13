import { useLocale } from "./i18n";

export function PokehanInfo() {
  const { t } = useLocale();
  return (
    <p>
      {t("ぽけはんは、KOANとCLEの時間割や課題をまとめて確認できるiPhoneアプリです。")}{" "}
      <a className="pokehan-link" href="https://apps.apple.com/jp/app/%E3%81%BD%E3%81%91%E3%81%AF%E3%82%93/id6821794789" target="_blank" rel="noopener noreferrer">
        {t("App Storeでぽけはんを見る")}
      </a>{" "}
      {t("カメラでQRコードを読み取ります。映像はこのPC内で処理し、保存・送信しません。")}
    </p>
  );
}

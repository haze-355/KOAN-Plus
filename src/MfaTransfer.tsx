import { useLocale } from "./i18n";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { checkTransferAccount, importTransfer, requestAuthenticationInfoPermission, type AuthSettings } from "./auth";
import { PokehanInfo } from "./PokehanInfo";
import { parsePokehanQr } from "./pokehan";
import device from "./settings-assets/device.svg";

type Props = {
  onboarding?: boolean;
  onCancel: () => void;
  onSaved: (settings: AuthSettings) => void;
};

async function nativeQrDetector() {
  const Detector = (window as Window & { BarcodeDetector?: {
    getSupportedFormats(): Promise<string[]>;
    new(options: { formats: string[] }): { detect(source: HTMLCanvasElement): Promise<{ rawValue: string }[]> };
  } }).BarcodeDetector;
  try {
    if (Detector && (await Detector.getSupportedFormats()).includes("qr_code")) {
      return new Detector({ formats: ["qr_code"] });
    }
  } catch {
    // Some browsers expose the API without a usable platform decoder.
  }
  return null;
}

function Camera({ onRead, onError }: { onRead: (text: string) => void; onError: () => void }) {
  const { t } = useLocale();
  const ref = useRef<HTMLVideoElement>(null);
  const reportRead = useEffectEvent(onRead);
  const reportError = useEffectEvent(onError);
  useEffect(() => {
    const video = ref.current!;
    const canvas = document.createElement("canvas");
    let stream: MediaStream | undefined;
    let timer: number | undefined;
    let active = true;
    function stop() {
      active = false;
      window.clearTimeout(timer);
      stream?.getTracks().forEach(track => track.stop());
      stream = undefined;
      video.srcObject = null;
      canvas.width = 0;
    }
    function fail() {
      if (!active) return;
      stop();
      reportError();
    }
    async function start() {
      let detector = await nativeQrDetector();
      let decode: typeof import("jsqr").default | undefined;
      if (!active) return;
      const source = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 } }, audio: false });
      if (!active) {
        source.getTracks().forEach(track => track.stop());
        return;
      }
      stream = source;
      source.getVideoTracks()[0].onended = fail;
      video.srcObject = stream;
      await video.play();
      if (!active) return;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return fail();
      let misses = 0;
      const scan = async () => {
        if (!active) return;
        try {
          const w = video.videoWidth, h = video.videoHeight;
          const size = Math.min(w, h);
          if (size && video.readyState >= 2) {
            const side = Math.min(size, 720);
            if (canvas.width !== side || canvas.height !== side) canvas.width = canvas.height = side;
            ctx.drawImage(video, (w-size)/2, (h-size)/2, size, size, 0, 0, side, side);
            let text: string | undefined;
            if (detector) {
              try {
                text = (await detector.detect(canvas))[0]?.rawValue;
              } catch {
                detector = null;
              }
              if (!active) return;
            }
            // An empty frame is normal. Occasionally try a second decoder for
            // QR codes that the platform repeatedly fails to recognize.
            if (!detector || (!text && ++misses % 6 === 0)) {
              decode ??= (await import("jsqr")).default;
              if (!active) return;
              text = decode(ctx.getImageData(0, 0, side, side).data, side, side)?.data;
            }
            if (text) {
              stop();
              reportRead(text);
              return;
            }
          }
          timer = window.setTimeout(scan, 180);
        } catch { fail(); }
      };
      scan();
    }
    const hide = () => { if (document.hidden) fail(); };
    document.addEventListener("visibilitychange", hide);
    void start().catch(fail);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", hide);
      stop();
    };
  }, []);
  return <div className="transfer-preview"><video ref={ref} muted playsInline aria-label={t("QRコード読み取り用カメラ")} /></div>;
}

export function MfaTransfer({ onboarding, onCancel, onSaved }: Props) {
  const { t, diagnostic } = useLocale();
  const [step, setStep] = useState<"intro" | "scan" | "checking" | "confirm" | "error">(onboarding ? "intro" : "scan");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const pending = useRef<ReturnType<typeof parsePokehanQr>>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { title.current?.focus(); }, [step]);
  useEffect(() => () => { pending.current = null; }, []);
  function fail(message: string) {
    pending.current = null;
    setError(message);
    setStep("error");
  }
  async function read(text: string) {
    const result = parsePokehanQr(text);
    if (!result) return fail(t("対応していないQRコードです。ぽけはんの「別の端末に登録」を確認してください。"));
    pending.current = result;
    setStep("checking");
    try {
      await checkTransferAccount(result.account);
      if (pending.current === result) setStep("confirm");
    } catch (e) {
      if (pending.current === result) fail(e instanceof Error ? diagnostic(e.message, "個人IDを確認できませんでした。") : t("個人IDを確認できませんでした。"));
    }
  }
  async function save() {
    const result = pending.current;
    if (!result || saving) return;
    setSaving(true);
    try {
      if (!await requestAuthenticationInfoPermission()) return fail(t("認証情報の利用許可を確認してください。"));
      const next = await importTransfer(result.account, result.secret);
      pending.current = null;
      onSaved(next);
    } catch (e) {
      fail(e instanceof Error ? diagnostic(e.message, "保存できませんでした。") : t("保存できませんでした。"));
    } finally { setSaving(false); }
  }
  function back() {
    pending.current = null;
    if (onboarding && step !== "intro") setStep("intro");
    else onCancel();
  }
  const intro = step === "intro", confirm = step === "confirm";
  return <section className="transfer-panel">
    <header><strong>KOAN <span>Plus</span></strong>{onboarding && t("初回設定　2 / 2")}</header>
    <h2 tabIndex={-1} ref={title}>{intro ? t("二段階認証を設定") : confirm ? t("このPCに登録しますか？") : t("QRコードを読み取る")}</h2>
    {intro ? <>
      <p>{t("ぽけはんと同じ認証コードを、このPCでも生成できます。")}</p>
      <PokehanInfo />
      <div className="transfer-start">
        <img src={device} alt="" />
        <button className="primary-action" onClick={() => setStep("scan")}>{t("ぽけはんのQRコードを読み取る")}</button>
        <small>{t("次の画面でPCのカメラを使います。")}</small>
      </div>
    </> : confirm ? <>
      <p>{t("QRコードを読み取り、個人IDの一致を確認しました。")}</p>
      <dl><dt>{t("発行元")}</dt><dd>Osaka University</dd><dt>{t("認証コード")}</dt><dd>{t("6桁・30秒ごとに更新")}</dd><dt>{t("保存先")}</dt><dd>{t("このPCのみ")}</dd></dl>
      <p>{t("登録すると、このPCに秘密鍵を保存し、自動ログインに使います。")}<br />{t("ぽけはんの設定はそのまま使えます。")}</p>
      <p className="transfer-warning">{t("共有PCには登録しないでください。")}</p>
    </> : <>
      <p>{t("ぽけはんに表示したQRコードを枠に合わせてください。")}</p>
      {step === "scan" ? <Camera onRead={read} onError={() => fail(t("読み取りが停止しました。カメラの接続とアクセス許可を確認して再試行してください。"))} />
        : step === "checking" ? <p role="status">{t("個人IDを確認中…")}</p> : <p role="alert">{error}</p>}
    </>}
    {!confirm && <p>{t("ぽけはんで「MFA」→「MFAの設定」を開きます。")}<br />{t("「ほかのアプリに登録」→「別の端末に登録」でQRコードを表示します。")}</p>}
    {!intro && !confirm && <small>{t("画像はこのPC内で処理し、保存も送信もしません。")}</small>}
    <footer>
      <button className="secondary-action" disabled={saving} onClick={back}>{intro ? t("あとで設定する") : confirm ? t("キャンセル") : t("戻る")}</button>
      {confirm && <button className="primary-action" disabled={saving} onClick={save}>{saving ? t("保存中…") : t("このPCに保存して有効にする")}</button>}
      {step === "error" && <button className="primary-action" onClick={() => setStep("scan")}>{t("もう一度読み取る")}</button>}
    </footer>
  </section>;
}

import { useLocale } from "./i18n";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useMfaWizard, type RegistrationSecrets, type WizardStatus } from "./useMfaWizard";
import { getSavedMfaSecrets, checkTransferAccount, importTransfer, requestAuthenticationInfoPermission, type AuthSettings } from "./auth";
import { parsePokehanQr } from "./pokehan";
import "./settings.css";

type Props = {
  onboarding?: boolean;
  replace?: boolean;
  alreadySignedIn?: boolean;
  onRegistered?: () => void;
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

export function MfaTransfer({ replace, onboarding, alreadySignedIn, onRegistered, onCancel, onSaved }: Props) {
  const { t, diagnostic } = useLocale();
  const [step, setStep] = useState<"intro" | "scan" | "checking" | "confirm" | "error">(onboarding ? "intro" : "scan");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const generation = useRef<string | undefined>(undefined);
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
      const checked = await checkTransferAccount(result.account, replace);
      if (pending.current !== result) return;
      generation.current = checked;
      setStep("confirm");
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
      const next = await importTransfer(result.account, result.secret, generation.current);
      pending.current = null;
      onSaved(next);
    } catch (e) {
      fail(e instanceof Error ? diagnostic(e.message, "保存できませんでした。") : t("保存できませんでした。"));
    } finally { setSaving(false); }
  }
  const [savedSecrets, setSavedSecrets] = useState<RegistrationSecrets | null>(null);
  const [registrationStatus, setRegistrationStatus] = useState<WizardStatus>("");
  const wizard = useMfaWizard({
    savedSecrets, setSaving, setStatus: setRegistrationStatus, onRegistered,
    reloadSettings: async () => {
      const result = await getSavedMfaSecrets();
      if (!result.configured || !result.totpSecret) return null;
      const secrets = { totpSecret: result.totpSecret, temporaryCancelCode: result.temporaryCancelCode ?? "" };
      setSavedSecrets(secrets);
      return secrets;
    },
  });

  const intro = step === "intro";
  const confirm = step === "confirm";
  function back() {
    pending.current = null;
    if (onboarding) setStep("intro");
    else onCancel();
  }
  const heading = intro ? t("二段階認証を設定")
    : confirm ? t("個人IDが一致しました") : t("QRコードを読み取る");
  return <>
  <section className={onboarding ? "transfer-panel onboarding-panel" : "transfer-panel"}>
    {!onboarding && <header><strong>KOAN <span>Plus</span></strong></header>}
    <h2 tabIndex={-1} ref={title} className={confirm ? "transfer-match" : undefined}>
      {confirm && <svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true">
        <circle cx="15" cy="15" r="15" fill="currentColor" fillOpacity=".14" />
        <path d="m8.5 15.5 4.3 4.3 8.7-9.3" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>}
      {heading}
    </h2>
    {intro ? <>
      <p>{t("設定すると、ログイン時にKOAN Plusが6桁の認証コードを自動入力します。")}</p>
      {alreadySignedIn && <p className="setup-sso" role="status">{t("ログイン済みのため、入力内容は次回ログイン時に確認されます。")}</p>}
      <div className="mfa-choices">
        <button type="button" disabled={saving} aria-haspopup="dialog" aria-labelledby="mfa-register-label" aria-describedby="mfa-register-hint" onClick={() => {
          setRegistrationStatus("");
          wizard.openRegistration();
        }}>
          <svg viewBox="0 0 32 32" aria-hidden="true">
            <path fill="var(--bg-brand)" d="M16 2.5c3.2 2.3 7.2 3.9 11 4.6v8.1c0 6.5-4.7 11.4-11 14.3C9.7 26.6 5 21.7 5 15.2V7.1c3.8-.7 7.8-2.3 11-4.6Z" />
            <path d="m11 15.5 3.5 3.5 6.5-7" />
          </svg>
          <span id="mfa-register-label">{t("KOAN Plusで新しく登録")}</span>
          <small id="mfa-register-hint">{t("阪大のMFA設定を更新し、このPCで認証コードを生成します。")}</small>
        </button>
        <button type="button" disabled={saving} onClick={() => setStep("scan")}
          aria-labelledby="mfa-import-label" aria-describedby="mfa-import-hint">
          <svg viewBox="0 0 32 32" aria-hidden="true">
            <rect x="4" y="3" width="16" height="26" rx="3.5" fill="var(--bg-brand)" />
            <path d="M10 6.5h4M11 25.5h2" />
            <path d="M15 16h14m-5-5 5 5-5 5" stroke="var(--bg-elevated)" strokeWidth="6" />
            <path d="M15 16h14m-5-5 5 5-5 5" />
          </svg>
          <span id="mfa-import-label">{t("ぽけはんから引き継ぐ")}</span>
          <small id="mfa-import-hint">{t("カメラでQRコードを読み取ります。映像はこのPC内で処理し、保存・送信しません。")}</small>
        </button>
        <button type="button" disabled={saving} onClick={onCancel}
          aria-labelledby="mfa-manual-label" aria-describedby="mfa-manual-hint">
          <svg viewBox="0 0 32 32" aria-hidden="true">
            <rect x="2" y="6" width="28" height="20" rx="4" fill="var(--bg-brand)" />
            <path strokeWidth="2.5" strokeLinecap="butt" d="M5.75 11.5h2.5m3.5 0h2.5m3.5 0h2.5m3.5 0h2.5M5.75 16.5h2.5m3.5 0h2.5m3.5 0h2.5m3.5 0h2.5" />
            <path d="M10 21h12" />
          </svg>
          <span id="mfa-manual-label">{t("自動認証を設定せずに始める")}</span>
          <small id="mfa-manual-hint">{t("必要なときに今の認証アプリのコードを大学の画面に手入力します。")}</small>
        </button>
      </div>
      {registrationStatus && <p role="status">{typeof registrationStatus === "string"
        ? diagnostic(registrationStatus, "MFA登録の完了状態を確認できませんでした。")
        : t(registrationStatus.key)}</p>}
    </> : confirm ? <>
      {replace && <p>{t("別のキーを保存すると、このPCの登録済みキーを置き換え、以前の一時解除コードを削除します。")}</p>}
      <p>{t("自動認証用のキーをこのPCに保存します。共有PCでは保存しないでください。")}</p>
    </> : <>
      <p>{t("ぽけはんに表示したQRコードを枠に合わせてください。")}</p>
      {step === "scan" ? <Camera onRead={read} onError={() => fail(t("読み取りが停止しました。カメラの接続とアクセス許可を確認して再試行してください。"))} />
        : step === "checking" ? <p role="status">{t("個人IDを確認中…")}</p> : <p role="alert">{error}</p>}
      <ol className="transfer-instructions">
        <li>{t("ぽけはんで「MFA」→「MFAの設定」を開きます。")}</li>
        <li>{t("「ほかのアプリに登録」→「別の端末に登録」でQRコードを表示します。")}</li>
      </ol>
      <small>{t("画像はこのPC内で処理し、保存も送信もしません。")}</small>
    </>}
    {!intro && <footer>
      <button className="secondary-action" disabled={saving} onClick={back}>{confirm ? t("キャンセル") : t("戻る")}</button>
      {confirm && <button className="primary-action" disabled={saving} onClick={save}>{saving ? t("保存中…") : t("このPCに保存して有効にする")}</button>}
      {step === "error" && <button className="secondary-action" disabled={saving} onClick={() => setStep("scan")}>{t("もう一度読み取る")}</button>}
    </footer>}
  </section>
  {wizard.dialog}
  </>;
}

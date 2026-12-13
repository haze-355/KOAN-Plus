import { lazy, StrictMode, Suspense, useState } from "react";
import { createRoot } from "react-dom/client";
import { LanguageProvider } from "../src/i18n";
import { OnboardingHeader } from "../src/OnboardingLayout";
import { useTheme } from "../src/ThemeToggle";
import { MfaTransfer } from "../src/LazyMfaTransfer";
import { Startup } from "../src/AppBrand";
import "../src/styles.css";
import "../src/desktop.css";

// This standalone Vite entry never mounts App or records consent.
const Onboarding = lazy(() => import("../src/Onboarding"));
const params = new URLSearchParams(location.search);
const configured = params.has("saved");
const transferOnly = params.has("mfa");
const result = document.querySelector("#result");
document.querySelector("#restart").onclick = () => location.reload();
if (configured || transferOnly) {
  result.parentElement.hidden = true;
  const mode = document.querySelector("#mode");
  mode.href = location.pathname;
  mode.textContent = "新規の状態を見る";
  document.querySelector("#preview span").textContent = transferOnly ? "登録・カメラは模擬動作" : "ログイン情報あり";
  document.querySelector("#mfa").hidden = transferOnly;
}

// Keep language and theme changes in this document only.
const values = new Map();
Object.defineProperty(window, "localStorage", { value: {
  getItem: key => values.get(key) ?? null,
  setItem: (key, value) => values.set(key, value),
  removeItem: key => values.delete(key),
} });

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
// Simulate the extension registration tab locally. Never navigate to the university.
const removed = new Set();
const tabs = {
  create(_options, callback) { callback({ id: 1 }); },
  onRemoved: {
    addListener(listener) { removed.add(listener); },
    removeListener(listener) { removed.delete(listener); },
  },
  update(id) { setTimeout(() => removed.forEach(listener => listener(id)), 850); },
  remove(id) { removed.forEach(listener => listener(id)); },
};
Object.defineProperty(window, "chrome", { value: { tabs, runtime: {
  async sendMessage({ type }, callback) {
    if (type === "auth-focus-pending-mfa") return { ok: true, found: false };
    if (type === "auth-mfa-register-auto-tab") return callback({ ok: true });
    if (type === "auth-mfa-registration-result") return { ok: true, status: "saved" };
    if (type === "auth-mfa-reconnect") return { ok: true };
    if (type === "auth-get-secrets") return {
      ok: true, configured: true, totpSecret: "JBSWY3DPEHPK3PXP", temporaryCancelCode: "DEMO-ONLY",
    };
    // Let the startup sweep play once, even on a warm reload.
    if (type === "auth-settings") {
      await wait(950);
      return { ok: true, configured };
    }
    await wait(400);
    if (type === "auth-check-transfer") return { ok: true, matches: true };
    if (type === "auth-save" || type === "auth-import-transfer") return { ok: true, configured: true };
    throw new Error("Unsupported preview action");
  },
  connect() {
    let timer, respond;
    return {
      onDisconnect: { addListener() {} },
      onMessage: { addListener(listener) { respond = listener; } },
      postMessage(message) {
        const phase = message === "stop-manual" ? "stopped" : result.value;
        timer = setTimeout(() => respond(phase), 800);
      },
      disconnect() { clearTimeout(timer); },
    };
  },
} } });

// Feed the real scanner a synthetic QR frame without requesting camera access.
Object.defineProperty(navigator, "mediaDevices", { value: {
  async getUserMedia() {
    const { default: QRCode } = await import("qrcode");
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 400;
    const stream = canvas.captureStream(10);
    const track = stream.getVideoTracks()[0];
    const frame = await QRCode.toCanvas(
      "otpauth://totp/Osaka%20University:demo?secret=JBSWY3DPEHPK3PXP&issuer=Osaka%20University&algorithm=SHA1&digits=6&period=30",
      { width: 400 },
    );
    // Leave time to inspect the instructions or return before the simulated scan.
    const showAt = performance.now() + 2500;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#32334c";
    const timer = setInterval(() => {
      if (track.readyState === "ended") clearInterval(timer);
      else if (performance.now() < showAt) ctx.fillRect(0, 0, 400, 400);
      else ctx.drawImage(frame, 0, 0);
    }, 200);
    return stream;
  },
} });

function Preview() {
  const [theme, toggle] = useTheme();
  const [done, setDone] = useState(false);
  if (done) return <main className="onboarding-shell">
    <section className="onboarding-panel">
      <h1>プレビュー完了</h1>
      <p>入力内容や設定は保存されません。</p>
      <button className="primary-action" onClick={() => location.reload()}>もう一度試す</button>
    </section>
  </main>;
  const finish = () => { setDone(true); return true; };
  if (transferOnly) return <main className="onboarding-shell">
    <OnboardingHeader theme={theme} toggle={toggle} />
    <MfaTransfer onboarding onRegistered={finish} onSaved={finish} onCancel={finish} />
  </main>;
  return <Suspense fallback={<Startup />}>
    <Onboarding onComplete={finish} />
  </Suspense>;
}

createRoot(document.getElementById("root")).render(
  <StrictMode><LanguageProvider><Preview /></LanguageProvider></StrictMode>,
);

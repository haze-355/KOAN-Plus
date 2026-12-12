import { useLocale } from "./i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { requestAuthenticationInfoPermission } from "./auth";

export const checkMessages = {
  idle: "",
  checking: "ログインを確認しています。タブを閉じずにお待ちください。",
  manual: "別タブの大学公式画面でログインしてください。ここに入力した情報は送信していません。",
  manualReturn: "別タブでKOANが開きました。ここに入力したIDとパスワードは未確認です。",
  mfa: "別タブで二段階認証を完了し、この画面に戻ってください。",
  complete: "ログインを確認しました。",
  rejected: "ログインできませんでした。IDとパスワードをご確認ください。",
  sso: "すでにKOANにログイン済みのため、そのまま進めます。\nID・パスワードが合っているかは次回のログイン時に確認されます。",
  network: "大学サイトに接続できません。通信環境を確認して再試行してください。",
  unknown: "認証結果を確認できませんでした。もう一度お試しください。",
  timeout: "確認がタイムアウトしました。もう一度お試しください。",
  cancelled: "認証タブが閉じられました。もう一度お試しください。",
  permission: "Firefoxで認証情報の利用を許可してから再確認してください。",
  busy: "別の認証が進行中です。完了後に再確認してください。",
} as const;

type Attempt = { onStop?: (ok: boolean) => void; port?: ReturnType<typeof chrome.runtime.connect>; timer?: number };
type Phase = keyof typeof checkMessages;

export function useCredentialCheck(nextAction: "保存して利用開始" | "次へ" | "保存") {
  const { t, msg } = useLocale();
  const [phase, setPhase] = useState<Phase>("idle");
  const [diagnostic, setDiagnostic] = useState("");
  const current = useRef<Attempt | null>(null);
  const dispose = useCallback(() => {
    const attempt = current.current;
    current.current = null;
    window.clearTimeout(attempt?.timer);
    attempt?.onStop?.(false);
    attempt?.port?.disconnect();
  }, []);
  useEffect(() => dispose, [dispose]);

  const reset = () => {
    dispose();
    setDiagnostic("");
    setPhase("idle");
  };

  // Remain connected until the worker confirms that the check tab is closed
  // and the normal login path is no longer blocked.
  const stopManual = async () => {
    const attempt = current.current;
    if (phase !== "manual" || !attempt?.port || attempt.onStop) return false;
    return new Promise<boolean>(resolve => {
      attempt.onStop = resolve;
      window.clearTimeout(attempt.timer);
      attempt.timer = window.setTimeout(reset, 5000);
      try { attempt.port!.postMessage("stop-manual"); } catch { reset(); }
    });
  };

  const start = async (id: string, password: string, onboarding = false, savedGeneration?: string) => {
    if (current.current || (!id.trim() && !savedGeneration) || !password) return;
    const attempt: Attempt = {};
    current.current = attempt;
    setDiagnostic("");
    setPhase("checking");
    const finish = (result: Phase, code = "") => {
      if (current.current !== attempt) return;
      if (result !== "mfa" && result !== "manual") dispose();
      setDiagnostic(code);
      setPhase(result);
    };
    try {
      if (!await requestAuthenticationInfoPermission()) return finish("permission");
      if (typeof chrome !== "undefined" && chrome.permissions?.contains && chrome.permissions?.request) {
        const origins = [
          "https://koan.osaka-u.ac.jp/*",
          "https://ou-idp.auth.osaka-u.ac.jp/*",
          "https://auth-mfa.auth.osaka-u.ac.jp/*",
        ];
        const hasHosts = await chrome.permissions.contains({ origins }).catch(() => true);
        if (!hasHosts) {
          const granted = await chrome.permissions.request({ origins }).catch(() => false);
          if (!granted) return finish("permission");
        }
      }
      if (current.current !== attempt) return;
      if (!navigator.onLine) return finish("network");
      const port = chrome.runtime.connect({ name: "credential-check" });
      attempt.port = port;
      attempt.timer = window.setTimeout(() => finish("timeout", "CC-12"), 150_000);
      port.onDisconnect.addListener(() => finish("unknown", "CC-11"));
      port.onMessage.addListener(result => {
        if (current.current !== attempt) return;
        if (attempt.onStop) {
          attempt.onStop(result === "stopped");
          attempt.onStop = undefined;
          reset();
          return;
        }
        if (typeof result === "string" && Object.prototype.hasOwnProperty.call(checkMessages, result)) {
          finish(result as Phase);
          return;
        }
        // Never render a raw exception, arbitrary message or university response.
        const failure = result as { phase?: unknown; code?: unknown } | null;
        if (failure?.phase === "manual" && typeof failure.code === "string" && /^CC-04-D[1-7]$/.test(failure.code)) {
          finish("manual", failure.code);
          return;
        }
        if ((failure?.phase === "unknown" || failure?.phase === "timeout") &&
            typeof failure.code === "string" && /^CC-(0[1-9]|10|04-[A-N]|04-D[1-8])$/.test(failure.code)) {
          finish(failure.phase, failure.code);
        } else finish("unknown", "CC-11");
      });
      port.postMessage({ id: id.trim(), password, onboarding, ...(savedGeneration && { savedGeneration }) });
    } catch {
      finish("unknown", "CC-11");
    }
  };
  const active = phase === "checking" || phase === "mfa" || phase === "manual";
  const unverified = phase === "sso" || phase === "manualReturn";
  const ready = phase === "complete" || unverified;
  const message = phase === "complete"
    ? msg.verified(t(nextAction))
    : phase === "idle" ? "" : t(checkMessages[phase]);
  const labels: Partial<Record<Phase, string>> = {
    idle: t("ログインを確認"),
    checking: t("確認中…"),
    mfa: t("二段階認証待ち…"),
    manual: t("大学でのログイン待ち…"),
    complete: t(nextAction),
  };
  const confirmLabel = unverified
    ? (nextAction === "保存して利用開始" ? t("このまま保存して開始") : msg.unverified(t(nextAction)))
    : labels[phase] ?? t("再確認");
  return { phase, reset, start, stopManual, active, ready, message, diagnostic, confirmLabel };
}

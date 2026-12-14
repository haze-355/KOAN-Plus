import { expect, test } from "@playwright/test";
import QRCode from "qrcode";
import { PRIVACY_VERSION, TERMS_VERSION } from "../src/storage";

test("ぽけはんのQRを端末内で読み、確認後だけ保存する", async ({ page }, info) => {
  const secret = "JBSWY3DPEHPK3PXP";
  const uri = "otpauth://totp/Osaka%20University:demo?secret=" + secret +
    "&issuer=Osaka%20University&algorithm=SHA1&digits=6&period=30";
  const png = await QRCode.toDataURL(uri, { width: 400 });
  await page.addInitScript(({ png, secret, termsVersion, privacyVersion }) => {
    localStorage.setItem("koan-plus-onboarding-v1", JSON.stringify({
      completed: true, acceptedAt: new Date().toISOString(), termsVersion, privacyVersion,
    }));
    const state = (window as any).cameraTest = { writes: 0, stopped: 0, starts: 0 };
    Object.defineProperty(window, "chrome", { configurable: true, value: { runtime: {
      sendMessage: async (message: any) => {
        if (message.type === "auth-check-transfer") return { ok: true, matches: message.account === "demo", replaceGeneration: message.replace ? "checked" : undefined };
        if (message.type === "auth-import-transfer") {
          if (!message.consent || message.secret !== secret || message.account !== "demo") return { ok: false };
          if (state.writes && message.replaceGeneration !== "checked") return { ok: false };
          state.writes++;
        }
        if (message.type === "auth-get-secrets") return { ok: true, configured: !!state.writes, totpSecret: state.writes ? secret : "" };
        return { ok: true, configured: true, enabled: false, mfaEnabled: !!state.writes };
      },
    } } });
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: async (constraints: MediaStreamConstraints) => {
        if (!constraints.video || constraints.audio !== false) throw new Error("Expected video only");
        if (++state.starts === 1) throw new Error("synthetic denial");
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 400;
        const image = new Image();
        image.src = png;
        await image.decode();
        const stream = canvas.captureStream(10);
        const track = stream.getVideoTracks()[0];
        const stop = track.stop.bind(track);
        track.stop = () => { state.stopped++; stop(); };
        const timer = setInterval(() => {
          if (track.readyState === "ended") clearInterval(timer);
          else canvas.getContext("2d")!.drawImage(image, 0, 0);
        }, 100);
        return stream;
      },
    } });
  }, { png, secret, termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION });
  await page.setViewportSize({ width: 1440, height: 930 });
  await page.goto("/");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("設定").click();
  await button("新しく登録する").click();
  await expect(page.getByText(/ぽけはんは、KOANとCLE/)).toBeVisible();
  await expect(page.getByText(/カメラでQRコードを読み取ります/)).toBeVisible();
  expect(await page.evaluate(() => (window as any).cameraTest.starts)).toBe(0);
  const store = page.getByRole("link", { name: "App Storeでぽけはんを見る" });
  await expect(store).toBeVisible();
  await expect(store).toHaveAttribute("href", "https://apps.apple.com/jp/app/%E3%81%BD%E3%81%91%E3%81%AF%E3%82%93/id6821794789");
  await expect(store).toHaveAttribute("target", "_blank");
  await button("ぽけはんのQRコードを読み取る").click();
  await expect(page.getByRole("alert")).toContainText("カメラ");
  await expect(page.getByText(/MFAの設定/)).toBeVisible();
  await button("もう一度読み取る").click();
  const save = button("このPCに保存して有効にする");
  await expect(save).toBeVisible({ timeout: 12000 });
  await expect(page.locator("body")).not.toContainText(secret);
  const counts = () => page.evaluate(() => (window as any).cameraTest);
  expect(await counts()).toMatchObject({ writes: 0, stopped: 1 });
  await button("キャンセル").click();
  await button("新しく登録する").click();
  await button("ぽけはんのQRコードを読み取る").click();
  await save.click();
  await expect(button("登録情報・QRコードを表示")).toBeVisible();
  expect(await counts()).toMatchObject({ writes: 1, stopped: 2 });
  await page.screenshot({ path: info.outputPath("registered.png") });
  await button("再設定").click();
  await expect(button("登録情報を削除")).toBeVisible();
  await button("ぽけはんのQRコードを読み取る").click();
  await expect(page.getByText(/以前の一時解除コードを削除/)).toBeVisible();
  expect(await counts()).toMatchObject({ writes: 1 });
  await save.click();
  await expect(button("再設定")).toBeVisible();
  expect(await counts()).toMatchObject({ writes: 2, stopped: 3 });
  await page.getByRole("tab", { name: "データ管理" }).click();
  await expect(button("キャッシュを削除")).toBeVisible();
  await page.screenshot({ path: info.outputPath("data.png") });
});

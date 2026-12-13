import { expect, test } from "@playwright/test";
import { ONBOARDING_KEY, PRIVACY_VERSION, TERMS_VERSION, THEME_KEY } from "../src/storage";

test("preview replays startup and leaves existing storage intact", async ({ page }) => {
  const saved = {
    [ONBOARDING_KEY]: JSON.stringify({ completed: true, acceptedAt: new Date().toISOString(),
      termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION }),
    [THEME_KEY]: "dark",
  };
  await page.route("**/blank", route => route.fulfill({ contentType: "text/html", body: "" }));
  await page.goto("/blank");
  await page.evaluate(entries => { Object.assign(localStorage, entries); }, saved);
  await page.goto("/onboarding.html");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  expect(await page.locator(".startup span").evaluate(el => getComputedStyle(el, "::after").animationName)).toBe("transition-sweep");
  await button("利用規約").click();
  await button("閉じる").click();
  await expect(page.getByRole("checkbox")).not.toBeChecked();
  await expect(page.locator(".onboarding-consent")).toHaveText("利用規約・プライバシーポリシーに同意する");
  await page.getByRole("checkbox").check();
  await expect(page.getByRole("checkbox")).toBeChecked();
  await button("保存せずにはじめる").click();
  await expect(page.getByText("プレビュー完了")).toBeVisible();
  await button("もう一度試す").click();
  await expect(page.getByRole("checkbox")).toBeVisible();
  await expect(page.getByRole("checkbox")).not.toBeChecked();
  await page.getByText("保存済みの状態を見る").click();
  await expect(page.getByRole("heading", { name: "利用規約の確認" })).toBeVisible();
  await page.goto("/blank");
  expect((await page.context().storageState()).origins[0].localStorage).toEqual(
    expect.arrayContaining(Object.entries(saved).map(([name, value]) => ({ name, value }))));
});

test("consent highlights login while skip stays muted", async ({ page }) => {
  await page.goto("/onboarding.html");
  const login = page.locator(".credential-submit");
  const skip = page.getByRole("button", { name: "保存せずにはじめる" });
  const consent = page.getByRole("checkbox");
  await expect(skip).toBeDisabled();
  const muted = await skip.evaluate(el => getComputedStyle(el).color);
  const initial = await login.evaluate(el => getComputedStyle(el).backgroundColor);
  await consent.check();
  await expect(skip).toBeEnabled();
  await expect(skip).toHaveCSS("text-decoration-line", "none");
  await expect(skip).toHaveCSS("color", muted);
  await expect(login).toBeDisabled();
  await expect(login).not.toHaveCSS("background-color", initial);
  const pending = await login.evaluate(el => getComputedStyle(el).backgroundColor);
  await page.getByLabel("大阪大学個人ID").fill("demo");
  await page.getByLabel("パスワード").fill("synthetic");
  await expect(login).toBeEnabled();
  await expect(login).not.toHaveCSS("background-color", pending);
  await consent.uncheck();
  await expect(login).toBeDisabled();
  await expect(login).toHaveCSS("background-color", initial);
  await expect(skip).toBeDisabled();
});

test("synthetic login retry and QR registration reach preview completion", async ({ page }) => {
  await page.goto("/onboarding.html");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.setViewportSize({ width: 1004, height: 820 });
  await page.getByLabel("大阪大学個人ID").fill("demo");
  await page.getByLabel("パスワード").fill("synthetic");
  await page.getByRole("checkbox").check();
  await page.locator("#result").selectOption("rejected");
  await button("ログインを確認して保存").click();
  await expect(button("再確認")).toBeVisible();
  await page.locator("#result").selectOption("complete");
  await button("再確認").click();
  await expect(page.getByRole("heading", { name: "二段階認証を設定" })).toBeVisible();
  const panel = page.locator(".transfer-panel");
  await expect(panel.locator("[aria-current=step]")).toHaveCount(0);
  await expect(panel.locator(".mfa-choices button")).toHaveCount(3);
  const bounds = (await panel.boundingBox())!;
  expect(Math.abs(bounds.x + bounds.width / 2 - 502)).toBeLessThan(12);
  await button("ぽけはんから引き継ぐ").click();
  await expect(page.getByText(/MFAの設定/)).toBeVisible();
  await expect(panel.locator("video")).toBeVisible();
  await expect(panel.locator(".transfer-instructions li")).toHaveCount(2);
  await expect(panel.locator("img, a")).toHaveCount(0);
  await expect(button("ぽけはんのQRコードを読み取る")).toHaveCount(0);
  await expect(panel.getByRole("heading", { name: "個人IDが一致しました" })).toBeVisible({ timeout: 12000 });
  await expect(panel.locator("dl, video")).toHaveCount(0);
  await button("このPCに保存して有効にする").click();
  await expect(page.getByText("プレビュー完了")).toBeVisible();
});

test("KOAN Plus registration requires consent and explains existing MFA before replacing it", async ({ page }) => {
  const external: string[] = [];
  await page.route("**/*", route => {
    const host = new URL(route.request().url()).hostname;
    if (host && host !== "127.0.0.1") {
      external.push(host);
      return route.abort();
    }
    return route.continue();
  });
  await page.goto("/onboarding.html?mfa");
  const open = page.getByRole("button", { name: "KOAN Plusで新しく登録" });
  await expect(page.getByText(/現在の認証コードは使えなくなります/)).toHaveCount(0);
  await open.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(/阪大に登録したMFAの設定/)).toBeVisible();
  const start = dialog.getByRole("button", { name: "登録を開始" });
  await expect(dialog.getByText(/今の認証アプリのコードを入力/)).toBeVisible();
  await expect(dialog.getByText(/学内ネットワーク/)).toBeVisible();
  await dialog.getByRole("checkbox").first().check();
  await expect(start).toBeDisabled();
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await open.click();
  await expect(dialog.getByRole("checkbox").first()).not.toBeChecked();
  for (const box of await dialog.getByRole("checkbox").all()) await box.check();
  await start.click();
  await expect(dialog.getByRole("img", { name: /二段階認証登録用QRコード/ })).toBeVisible();
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(page.getByText("プレビュー完了")).toBeVisible();
  expect(external).toEqual([]);
});

test("pending university verification takes priority over a new MFA registration", async ({ page }) => {
  await page.goto("/onboarding.html?mfa");
  await page.getByRole("button", { name: "KOAN Plusで新しく登録" }).click();
  await page.evaluate(() => {
    const api = (window as any).chrome;
    api.runtime.sendMessage = async ({ type }: { type: string }) => {
      if (type === "auth-focus-pending-mfa") return { ok: true, found: true };
      throw new Error("unexpected registration message");
    };
    api.tabs.create = () => { document.body.dataset.created = "true"; };
  });
  const dialog = page.getByRole("dialog");
  for (const box of await dialog.getByRole("checkbox").all()) await box.check();
  await dialog.getByRole("button", { name: "登録を開始" }).click();
  await expect(page.getByText(/先に前面へ移動した二段階認証/)).toBeVisible();
  await expect(page.locator("body")).not.toHaveAttribute("data-created", "true");
  await expect(page.getByRole("button", { name: "KOAN Plusで新しく登録" })).toBeEnabled();
});

test("existing authenticator instructions never register MFA or ask for a code on this PC", async ({ page }) => {
  await page.goto("/onboarding.html?mfa");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const choices = page.locator(".mfa-choices button");
  await expect(choices).toHaveCount(3);
  const sizes = await choices.evaluateAll(nodes => nodes.map(n => [n.clientWidth, n.clientHeight]));
  expect(sizes).toEqual([sizes[0], sizes[0], sizes[0]]);
  await expect(page.locator(".transfer-instructions, .setup-about, video")).toHaveCount(0);
  await page.evaluate(() => {
    const unexpected = () => { document.body.dataset.request = "unexpected"; };
    (window as any).chrome.runtime.sendMessage = unexpected;
    (window as any).chrome.tabs.create = unexpected;
    navigator.mediaDevices.getUserMedia = async () => { unexpected(); throw new Error("unexpected camera"); };
  });
  await expect(button("あとで設定する")).toHaveCount(0);
  const manual = button("自動認証を設定せずに始める");
  await expect(manual).toHaveAccessibleDescription(/大学の画面に手入力/);
  await manual.click();
  await expect(page.getByText("プレビュー完了")).toBeVisible();
  await expect(page.locator("body")).not.toHaveAttribute("data-request", "unexpected");
});

test("leaving the scanner stops the camera and returns to the MFA choices", async ({ page }) => {
  await page.goto("/onboarding.html?mfa");
  const transfer = page.getByRole("button", { name: "ぽけはんから引き継ぐ" });
  await transfer.click();
  const video = page.locator("video");
  await expect.poll(() => video.evaluate(el => (el as HTMLVideoElement).videoWidth)).toBeGreaterThan(0);
  const track = await video.evaluateHandle(el => ((el as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0]);
  await page.getByRole("button", { name: "戻る" }).click();
  await expect(transfer).toBeVisible();
  expect(await track.evaluate(value => value.readyState)).toBe("ended");
  await expect(video).toHaveCount(0);
});

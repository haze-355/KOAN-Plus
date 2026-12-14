import { test, expect } from "@playwright/test";
import { checkMessages } from "../src/useCredentialCheck";
import { TERMS_VERSION, PRIVACY_VERSION } from "../src/storage";

for (const mode of ["welcome", "setup", "edit"]) {
  test("credential confirmation in " + mode, async ({ page }, info) => {
    await page.addInitScript(({ mode, termsVersion, privacyVersion }) => {
      if (mode !== "welcome") localStorage.setItem("koan-plus-onboarding-v1", JSON.stringify({
        completed: true, acceptedAt: new Date().toISOString(), termsVersion, privacyVersion,
      }));
      const state = (window as any).checkFixture = { starts: 0, saves: 0, reply: (_: string) => {} };
      Object.defineProperty(window, "chrome", { configurable: true, value: { runtime: {
        sendMessage: async ({ type }: { type: string }) => {
          if (type === "auth-save") state.saves++;
          return { ok: true, configured: mode === "edit" || state.saves > 0, enabled: false, mfaEnabled: false };
        },
        connect: () => ({
          onMessage: { addListener: (listener: typeof state.reply) => { state.reply = listener; } },
          onDisconnect: { addListener: () => {} },
          postMessage: () => { state.starts++; }, disconnect: () => {},
        }),
      } } });
    }, { mode, termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    if (mode === "setup") await page.setViewportSize({ width: 1280, height: 960 });
    await page.goto("/");
    if (mode === "welcome") {
      await page.locator(".onboarding-consent input").check();
    } else {
      await button("設定").click();
      if (mode === "setup") {
        await expect(page.locator(".setup-intro li")).toHaveText(["ログイン情報", "二段階認証（任意）", "確認"]);
        await page.locator(".settings-container").screenshot({ animations: "disabled", path: info.outputPath("setup.png") });
      }
      await button(mode === "setup" ? "ログイン情報から設定する" : "ログイン情報を変更").click();
    }
    const input = page.locator('[autocomplete=username]');
    await input.fill("synthetic");
    await page.locator('[autocomplete=current-password]').fill("fixture");
    const counts = () => page.evaluate(() => {
      const { starts, saves } = (window as any).checkFixture;
      return [starts, saves];
    });
    const startLabel = mode === "welcome" ? "ログインを確認して保存" : "ログインを確認";
    const next = mode === "welcome" ? "保存して利用開始" : mode === "setup" ? "次へ" : "保存";
    const unverified = mode === "welcome" ? "このまま保存して開始" : `このまま${next}`;
    const primary = page.locator(".credential-submit");
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready);
    const positions = () => page.locator("[autocomplete=username], [autocomplete=current-password], .onboarding-consent, .credential-submit, .credential-submit + button, .auth-editor .danger-text-action").evaluateAll(
      elements => elements.map(el => {
        const rect = el.getBoundingClientRect();
        return [rect.x, rect.y, rect.width, rect.height];
      }));
    const initialPositions = await positions();
    const enabledColor = await primary.evaluate(el => getComputedStyle(el).backgroundColor);
    const assertState = async (phase: keyof typeof checkMessages) => {
      await page.mouse.move(0, 0);
      const message = phase === "complete" ? `${checkMessages.complete}「${next}」を押してください。` : checkMessages[phase];
      const status = page.getByRole("status", { includeHidden: true }).and(page.locator(".credential-check"));
      await expect(status).toHaveText(message);
      if (phase === "idle") await expect(status).toBeHidden();
      else await expect(status).toBeVisible();
      const labels: Partial<Record<keyof typeof checkMessages, string>> = { idle: startLabel, checking: "確認中…", mfa: "二段階認証待ち…", complete: next, sso: unverified, manualReturn: unverified };
      await expect(primary).toHaveText(labels[phase] ?? "再確認");
      if (phase === "checking" || phase === "mfa") {
        await expect(primary).toBeDisabled();
        await expect(primary).not.toHaveCSS("background-color", enabledColor);
      } else {
        await expect(primary).toBeEnabled();
        const style = await primary.evaluate(el => {
          const css = getComputedStyle(el);
          return { opacity: css.opacity, duration: css.transitionDuration, background: css.backgroundColor };
        });
        expect(style).toMatchObject({ opacity: "1", duration: "0s" });
        expect(style.background).toBe(enabledColor);
      }
      await expect.poll(positions).toEqual(initialPositions);
      if (process.env.CHECK_SCREENS && info.project.name === "chromium") {
        await page.screenshot({ path: process.env.CHECK_SCREENS + "/" + mode + "-" + phase + ".png" });
      }
    };
    const reply = async (phase: keyof typeof checkMessages) => {
      await page.evaluate(value => (window as any).checkFixture.reply(value), phase);
      await assertState(phase);
    };
    await assertState("idle");
    expect(await counts()).toEqual([0, 0]);
    await button(startLabel).click();
    await expect(input).toBeDisabled();
    await assertState("checking");
    if (mode === "edit") {
      await button("キャンセル").click();
      await page.evaluate(() => (window as any).checkFixture.reply("complete"));
      await button("ログイン情報を変更").click();
      await expect(input).toHaveValue("");
      await expect(button(startLabel)).toBeDisabled();
      await input.fill("synthetic");
      await page.locator('[autocomplete=current-password]').fill("fixture");
      await button(startLabel).click();
    }
    const attempts = mode === "edit" ? 4 : 3;
    await page.evaluate(() => (window as any).checkFixture.reply({ phase: "unknown", code: "CC-04-I" }));
    const diagnostic = page.locator(".credential-check code");
    await expect(diagnostic).toHaveText("CC-04-I");
    await expect(page.locator(".credential-check")).toContainText(checkMessages.unknown);
    await button("再確認").click();
    await expect(diagnostic).toHaveCount(0);
    await page.evaluate(() => (window as any).checkFixture.reply({ phase: "unknown", code: "CC-04-I extra" }));
    await expect(diagnostic).toHaveText("CC-11");
    await button("再確認").click();
    await reply("rejected");
    expect(await counts()).toEqual([attempts, 0]);
    for (const phase of ["network", "permission", "busy", "unknown", "timeout", "cancelled"] as const) {
      await button("再確認").click();
      await reply(phase);
    }
    await button("再確認").click();
    await page.evaluate(() => (window as any).checkFixture.reply({ phase: "manual", code: "CC-04-D6" }));
    await expect(diagnostic).toHaveText("CC-04-D6");
    await expect(page.locator(".credential-check")).toContainText(mode === "welcome" ? "大学には送信していません" : checkMessages.manual);
    await expect.poll(positions).toEqual(initialPositions);
    if (mode === "welcome") await expect(button("未確認のまま保存して自動ログイン")).toBeEnabled();
    else await expect(button("大学でのログイン待ち…")).toBeDisabled();
    await expect(input).toBeDisabled();
    await reply("manualReturn");
    await expect(page.locator(".credential-check")).toContainText("IDとパスワードは未確認");
    await expect(page.locator(".credential-check")).not.toContainText("ログイン済み");
    if (mode === "setup") {
      await button(unverified).click();
      await button("スキップして確認へ").click();
      await expect(page.locator(".settings-state-list dd", { hasText: "未確認" })).toBeVisible();
      await button("戻る").click();
      await button("戻る").click();
    }
    await input.fill("next");
    await button(startLabel).click();
    if (mode === "welcome") {
      await page.evaluate(() => (window as any).checkFixture.reply("sso"));
      await expect(page.getByText("二段階認証を設定", { exact: true })).toBeVisible();
      await expect(page.getByText(/入力内容は次回ログイン時/)).toBeVisible();
      expect(await counts()).toEqual([attempts + 8, 1]);
      await expect(page.locator(".mfa-choices button")).toHaveCount(3);
      await button("自動認証を設定せずに始める").click();
      await expect(button("設定")).toBeVisible();
      expect(await counts()).toEqual([attempts + 8, 1]);
      await page.reload();
      await expect(button("設定")).toBeVisible();
      await expect(page.locator(".onboarding-shell")).toHaveCount(0);
      return;
    }
    await reply("sso");
    await input.fill("changed");
    await expect(button(startLabel)).toBeEnabled();
    await button(startLabel).click();
    await reply("mfa");
    await expect(input).toBeDisabled();
    await reply("complete");
    expect(await counts()).toEqual([attempts + 9, 0]);
    if (mode === "setup") {
      await button("次へ").click();
      await button("スキップして確認へ").click();
    }
    await button(mode === "setup" ? "保存して有効化" : "保存").click();
    await expect.poll(counts).toEqual([attempts + 9, 1]);
  });
}

for (const existing of [false, true]) {
  test("first screen requires explicit consent and preserves stored data, configured=" + existing, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.addInitScript(configured => {
      const w = window as any;
      w.authWrites = 0;
      localStorage.setItem("synthetic-existing", "keep");
      Object.defineProperty(window, "chrome", { configurable: true, value: { runtime: {
        sendMessage: async ({ type }: { type: string }) => {
          if (type === "auth-save" || type === "auth-delete") w.authWrites++;
          return { ok: true, configured, enabled: false, mfaEnabled: false };
        },
        connect: () => {
          w.authWrites++;
          throw new Error("unexpected credential check");
        },
      } } });
    }, existing);
    await page.goto("/");
    const consent = page.getByRole("checkbox", { name: /利用規約\s*・\s*プライバシーポリシー\s*に同意する/ });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const enter = button(existing ? "同意して利用開始" : "保存せずにはじめる");
    await expect(consent).not.toBeChecked();
    await expect(enter).toBeDisabled();
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(page.getByText("はじめに", { exact: true })).toHaveCount(0);
    if (existing) {
      await expect(page.locator('[autocomplete=username]')).toHaveCount(0);
    } else {
      await expect(page.locator(".onboarding-panel")).toHaveCSS("width", "608px");
      await expect(enter).toBeInViewport({ ratio: 1 });
      await page.getByLabel("大阪大学個人ID").fill("fixture");
      await page.locator('[autocomplete=current-password]').fill("synthetic");
      await page.locator('[autocomplete=current-password]').press("Enter");
      await expect(button("ログインを確認して保存")).toBeDisabled();
    }
    for (const title of ["利用規約", "プライバシーポリシー"]) {
      await button(title).click();
      const dialog = page.getByRole("dialog", { name: title });
      const body = dialog.getByRole("region", { name: title });
      const close = dialog.getByRole("button", { name: "閉じる" });
      await expect(body).toBeFocused();
      await page.keyboard.press("End");
      await expect.poll(() => body.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
      await expect(close).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Tab");
      await expect(close).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(body).toBeFocused();
      if (existing) await close.click();
      else await page.keyboard.press("Escape");
      await expect(button(title)).toBeFocused();
      await expect(consent).not.toBeChecked();
    }
    await page.locator(".onboarding-panel").evaluate(el => (el as HTMLFormElement).requestSubmit());
    expect(await page.evaluate(() => localStorage.getItem("koan-plus-onboarding-v1"))).toBeNull();
    await consent.check();
    await enter.click();
    await expect(button("設定")).toBeVisible();
    expect(await page.evaluate(() => (window as any).authWrites)).toBe(0);
    expect(await page.evaluate(() => localStorage.getItem("synthetic-existing"))).toBe("keep");
    await page.reload();
    await expect(button("設定")).toBeVisible();
    await expect(consent).toHaveCount(0);
  });
}

for (const outcome of ["stopped", "disconnected", "conflict", "withdraw"]) {
  test("manual onboarding handoff " + outcome, async ({ page }) => {
    await page.addInitScript(outcome => {
      const state = (window as any).handoff = {
        starts: 0, stops: 0, creates: 0, logins: 0, reply: (_: unknown) => {}, disconnect: () => {},
      };
      Object.defineProperty(window, "chrome", { configurable: true, value: { runtime: {
        sendMessage: async ({ type, values }: any) => {
          if (type === "auth-save") {
            state.creates += values.createOnly && values.enabled ? 1 : 100;
            if (outcome === "conflict") return { ok: false, error: "保存済みの設定があります。" };
          }
          if (type === "auth-claim-dashboard-refresh") return { ok: true, allowed: true };
          if (type === "auth-ensure-koan") {
            state.logins++;
            return { ok: false, error: "ログインに失敗しました" };
          }
          return { ok: true, configured: state.creates > 0, enabled: state.creates > 0, mfaEnabled: false };
        },
        connect: () => ({
          onMessage: { addListener: (reply: typeof state.reply) => { state.reply = reply; } },
          onDisconnect: { addListener: (fn: typeof state.disconnect) => { state.disconnect = fn; } },
          postMessage: (value: unknown) => {
            if (value === "stop-manual") state.stops++;
            else { state.starts++; state.reply({ phase: "manual", code: "CC-04-D6" }); }
          },
          disconnect: () => {},
        }),
      } } });
    }, outcome);
    const counts = () => page.evaluate(() => {
      const { starts, stops, creates, logins } = (window as any).handoff;
      return [starts, stops, creates, logins];
    });
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await page.goto("/");
    await page.locator("[autocomplete=username]").fill("fixture");
    await page.locator("[autocomplete=current-password]").fill("synthetic");
    const consent = page.locator(".onboarding-consent input");
    await consent.check();
    await button("ログインを確認して保存").click();
    const save = button("未確認のまま保存して自動ログイン");
    await expect(save).toBeEnabled();
    if (outcome === "withdraw") {
      await consent.uncheck();
      await expect(save).toHaveCount(0);
      expect(await counts()).toEqual([1, 0, 0, 0]);
      return;
    }
    await save.evaluate(el => { (el as HTMLButtonElement).click(); (el as HTMLButtonElement).click(); });
    expect(await counts()).toEqual([1, 1, 0, 0]);
    await page.evaluate(failure => {
      const h = (window as any).handoff;
      if (failure) h.disconnect();
      h.reply("stopped");
      h.reply("stopped");
    }, outcome === "disconnected");
    if (outcome !== "stopped") {
      await expect(page.getByRole("alert")).toBeVisible();
      await expect(page.locator("[autocomplete=username]")).toBeEditable();
      expect(await counts()).toEqual([1, 1, outcome === "conflict" ? 1 : 0, 0]);
      return;
    }
    await expect(button("ぽけはんから引き継ぐ")).toBeEnabled();
    await button("自動認証を設定せずに始める").click();
    await expect.poll(counts).toEqual([1, 1, 1, 1]);
    await expect(page.getByText("自動ログイン失敗・設定で修正")).toBeVisible();
    await page.locator(".sync-details summary").click();
    await expect(page.getByText(/設定でログイン情報を確認してください/).first()).toBeVisible();
    await page.locator(".sync-details summary").click();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForTimeout(200);
    expect(await counts()).toEqual([1, 1, 1, 1]);
    await button("設定").click();
    await button("ログイン情報を変更").click();
    await expect(page.locator("[autocomplete=username]")).toBeEditable();
  });
}

test("onboarding keeps a loading status visible while settings are pending", async ({ page }) => {
  await page.addInitScript(() => {
    const state = window as any;
    Object.defineProperty(window, "chrome", { configurable: true, value: { runtime: {
      sendMessage: () => new Promise(resolve => {
        (state.settingsRequests ??= []).push(resolve);
      }),
    } } });
  });
  await page.goto("/");
  await page.waitForFunction(() => (window as any).settingsRequests?.length);
  await expect(page.getByRole("status")).toContainText("読み込んでいます");
  await page.evaluate(() => {
    for (const resolve of (window as any).settingsRequests) resolve({ ok: true, configured: false, enabled: false });
  });
  await expect(page.locator(".onboarding-header .app-brand")).toHaveText("KOAN Plus");
  await expect(page.locator(".app-brand img")).toHaveCount(0);
});

test("password-only edit checks and saves the same stored account without returning the ID", async ({ page }) => {
  await page.addInitScript(({ termsVersion, privacyVersion }) => {
    localStorage.setItem("koan-plus-onboarding-v1", JSON.stringify({
      completed: true, acceptedAt: new Date().toISOString(), termsVersion, privacyVersion,
    }));
    const state = window as any;
    const runtime = {
      sendMessage: async (message: any) => {
        if (message.type === "auth-save") state.savedEdit = message.values.editGeneration;
        return { ok: true, configured: true, enabled: false, idHint: "****", editGeneration: message.edit ? "fixture-version" : undefined };
      },
      connect: () => ({
        onMessage: { addListener: (fn: (result: string) => void) => { state.finishEdit = fn; } },
        onDisconnect: { addListener: () => {} }, disconnect: () => {},
        postMessage: (message: any) => {
          state.checkedEdit = [message.id, message.savedGeneration];
          state.finishEdit("complete");
        },
      }),
    };
    Object.defineProperty(window, "chrome", { configurable: true, value: { runtime } });
  }, { termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION });
  await page.goto("/");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("設定").click();
  await button("ログイン情報を変更").click();
  await page.locator('[autocomplete=current-password]').fill("fixture");
  await button("ログインを確認").click();
  expect(await page.evaluate(() => (window as any).checkedEdit)).toEqual(["", "fixture-version"]);
  await button("保存").click();
  await expect.poll(() => page.evaluate(() => (window as any).savedEdit)).toBe("fixture-version");
});

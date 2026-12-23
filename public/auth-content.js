(() => {
  if (window.top !== window || window.__koanPlusAuthStarted) return;
  window.__koanPlusAuthStarted = true;
  const CLE_ORIGIN = "https://www.cle.osaka-u.ac.jp";
  const MFA_PENDING_TRANSACTION_KEY = "koan-plus-mfa-pending-transaction";

  const setValue = (input, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const visibleText = (element) => (element.textContent || element.value || "").replace(/\s+/g, " ").trim();

  const isFirefoxDataConsentEnv = () => {
    try {
      return new URL(chrome.runtime.getURL("")).protocol === "moz-extension:";
    } catch {
      return false;
    }
  };

  const proceedMfaRegistration = () => {
    // A missing acknowledgement does not prove that navigation was not sent.
    chrome.runtime.sendMessage({ type: "auth-mfa-click-proceed" }).then(response => {
      if (response?.ok && response.started === false) {
        return chrome.runtime.sendMessage({ type: "auth-mfa-click-proceed", forceFallback: true });
      }
    }).catch(() => {});
  };

  const credentialsMatch = (idInput, passwordInput, credentials) => {
    const currentId = idInput.value.trim();
    const currentPassword = passwordInput.value;
    const idMatches = !currentId || currentId === credentials.id.trim();
    const passwordMatches = !currentPassword || currentPassword === credentials.password;
    return idMatches && passwordMatches;
  };

  const waitForPageLoad = (validUntil = Infinity) => {
    if (document.readyState !== "loading" && document.readyState !== "interactive") return true;
    const remaining = Math.min(8000, validUntil - Date.now());
    if (remaining <= 0) return false;
    return new Promise(resolve => {
      const finish = loaded => {
        window.clearTimeout?.(timeout);
        window.removeEventListener?.("load", onLoad);
        resolve(loaded);
      };
      // Let the page's own onload handlers finish before checking the form.
      const onLoad = () => window.setTimeout(() => finish(true), 0);
      const timeout = window.setTimeout(() => finish(false), remaining);
      window.addEventListener("load", onLoad, { once: true });
    });
  };

  const submitIdpLogin = () => {
    chrome.runtime.sendMessage({ type: "auth-submit-idp" }).catch(() => {});
  };

  let totpOperation = 0;
  window.addEventListener("pagehide", () => { totpOperation++; });
  const waitUntil = (until) => new Promise(resolve => {
    // Long server waits may exceed the browser timer's signed 32-bit range.
    const messages = chrome.runtime?.onMessage;
    const finish = () => {
      window.clearTimeout?.(timer);
      messages?.removeListener?.(wake);
      resolve();
    };
    const wake = message => {
      if (message?.type === "auth-totp-wake" && Date.now() >= until) finish();
    };
    const timer = window.setTimeout(finish, Math.min(60_000, Math.max(0, until - Date.now())));
    messages?.addListener?.(wake);
  });

  const useTotp = async (request, input, fill, submit) => {
    const operation = ++totpOperation, documentToken = crypto.randomUUID();
    const current = () => operation === totpOperation && document.contains(input);
    let response, retryOf, refreshes = 0;
    const fresh = () => response && Date.now() >= response.validFrom && Date.now() < response.validUntil;
    const notify = type => chrome.runtime.sendMessage({ type, documentToken,
      attemptId: response.attemptId, transactionId: response.transactionId });
    const permitted = async () => {
      if (!current() || !fresh()) return false;
      const result = await notify("auth-totp-check");
      return current() && fresh() && result?.ok && result.attemptId === response.attemptId && result.allowed;
    };
    const click = button => {
      if (!current() || !fresh() || input.value !== response.code || !(button instanceof HTMLElement) || !document.contains(button) || button.disabled) return false;
      button.click();
      return true;
    };
    try {
      while (current() && !input.value) {
        response ??= await request({ documentToken, retryOf });
        if (!current() || input.value || !response?.ok) return;
        if (!response.code) {
          if (!Number.isFinite(response.retryAt) || response.retryAt <= 0) return;
          await waitUntil(response.retryAt); response = undefined; continue;
        }
        if (!response.attemptId || !Number.isFinite(response.validFrom) || !Number.isFinite(response.validUntil)) return;
        if (!fresh()) {
          if (refreshes === 1) return;
          const result = await notify("auth-totp-unused");
          if (!current() || !result?.ok || !result.released || result.attemptId !== response.attemptId) return;
          refreshes++; retryOf = response.attemptId; response = undefined; continue;
        }
        const check = await notify("auth-totp-check");
        if (!current() || input.value || !check?.ok || check.attemptId !== response.attemptId) return;
        if (check.retryAt > Date.now()) { await waitUntil(check.retryAt); continue; }
        if (!fresh()) continue;
        if (!check.allowed) return;
        // From this point even a thrown input event or a lost reply is not a safe retry.
        fill(response);
        if (!response.autoSubmit || !await waitForPageLoad(response.validUntil)) return;
        if (await permitted() && fresh() && input.value === response.code) await submit(response, permitted, click);
        return;
      }
    } catch { /* An unknown result never authorizes another automatic send. */ }
  };

  const findOtpInput = (allowHeuristic) => {
    const explicit = document.getElementById("OTP_CODE") ||
      document.querySelector('input[name="OTP_CODE"]') ||
      document.getElementById("totp-verification-input") ||
      document.querySelector('input[name="secondaryAuthToken"]');
    if (explicit instanceof HTMLInputElement && !["hidden", "checkbox", "submit", "button"].includes(explicit.type)) {
      return explicit;
    }

    if (!allowHeuristic) return null;
    return [...document.querySelectorAll("input")].find((input) => {
      const hint = [input.id, input.name, input.autocomplete, input.placeholder].join(" ");
      return input instanceof HTMLInputElement &&
        !["hidden", "checkbox", "submit", "button"].includes(input.type) &&
        (/otp|one-time|auth.?code|certification/i.test(hint) || input.maxLength === 6);
    });
  };

  const findRememberOtpCheckbox = () => {
    const explicit = document.getElementById("STORE_OTP_AUTH_RESULT") ||
      document.querySelector('input[name="STORE_OTP_AUTH_RESULT"]');
    if (explicit instanceof HTMLInputElement && explicit.type === "checkbox") return explicit;

    return [...document.querySelectorAll('input[type="checkbox"]')].find((input) => {
      const label = input.closest("label")?.textContent || input.parentElement?.textContent || "";
      return /30\s*日間|表示しない/.test(label);
    });
  };

  const findOtpSubmitButton = () => {
    const cleTotpSubmit = document.getElementById("totp-submit-button");
    if (cleTotpSubmit instanceof HTMLElement && /送信|submit|verify|authenticate/i.test(visibleText(cleTotpSubmit))) return cleTotpSubmit;

    const explicit = document.querySelector('.Btn1Def[type="submit"], input.Btn1Def, button.Btn1Def');
    if (explicit instanceof HTMLElement && /認証|確認|verify|authenticate/i.test(visibleText(explicit))) return explicit;

    return [...document.querySelectorAll('button, input[type="submit"], input[type="button"]')].find((button) => {
      if (button.classList.contains("autofill-floating-btn")) return false;
      return /認証|確認|送信|submit|verify|authenticate/i.test(visibleText(button));
    });
  };

  // Avoid serializing the CLE application shell. Keep the full policy as
  // the final classifier for login forms, error pages and ambiguous markup.
  const needsInspection = () => {
    if (location.origin !== CLE_ORIGIN || !document.body || /login|error|maintenance/i.test(location.pathname)) return true;
    if (document.querySelector('#loginsaml, input[type="password"], #password, input[name="password"], ' +
      '#USER_PASSWORD, input[name="USER_PASSWORD"], #OTP_CODE, input[name="OTP_CODE"], ' +
      '#totp-verification-input, input[name="totp-verification-input"], #secondaryAuthToken, input[name="secondaryAuthToken"]')) return true;
    const candidate = /メンテナンス|システム保守|アクセス|閲覧権限|service|maintenance|denied|forbidden|認証|パスワード|invalid|locked|ロック/i;
    if (candidate.test(document.title?.normalize("NFKC")) || document.querySelector('[role="alert"], .error, #error')) return true;
    if (!document.createTreeWalker) return true;
    for (const heading of document.querySelectorAll("h1, h2")) {
      if (candidate.test(heading.textContent.normalize("NFKC"))) return true;
    }
    // For long documents the policy uses only headings. Count a bounded
    // sample of non-whitespace text, excluding inert scripts and templates.
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let length = 0, sample = "";
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest("script, style, template")) continue;
      const text = node.data.slice(0, 2400).replace(/\s+/g, " ").trim();
      length += text.length;
      if (length >= 1200) return false;
      if (node.data.length > 2400) return true; // Whitespace hid the rest of the sample.
      if (text) sample += " " + text;
    }
    return candidate.test(sample.normalize("NFKC"));
  };
  const pageFailure = globalThis.KoanPlusResponsePolicy && needsInspection()
    ? globalThis.KoanPlusResponsePolicy.pageFailure(document.documentElement?.outerHTML || "", location.href)
    : null;
  if (pageFailure && pageFailure.kind !== "authentication") {
    chrome.runtime.sendMessage({ type: "auth-report-failure", kind: pageFailure.kind }).catch(() => {});
    return;
  }

  // Only these two reads are safe to repeat after a lost response.
  const readLogin = async (stateOnly = false) => {
    const type = stateOnly ? "auth-auto-login-state" : "auth-credentials";
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await chrome.runtime.sendMessage({ type });
      } catch {
        if (attempt < 2) await new Promise(resolve => window.setTimeout(resolve, 150));
      }
    }
  };

  const observeUntil = (target, options, milliseconds, start) => {
    if (typeof MutationObserver === "undefined") return;
    const deadline = Date.now() + milliseconds;
    let stopped = false;
    const stop = () => {
      stopped = true;
      observer.disconnect();
      window.clearTimeout?.(timer);
    };
    const observer = new MutationObserver(() => {
      if (!stopped && (Date.now() >= deadline || start())) stop();
    });
    const timer = window.setTimeout(stop, milliseconds);
    observer.observe(target, options);
  };

  // Only this isolated document knows that it was refused credentials before
  // filling anything. Clearing fields on a previously submitted form is not proof.
  const watchEmptyLogin = (id, password, submit) => {
    const since = Date.now();
    let untouched = true;
    const cancel = () => { untouched = false; };
    for (const event of ["input", "change", "submit", "pointerdown", "keydown", "pagehide"]) {
      window.addEventListener(event, cancel, { capture: true, once: true });
    }
    return (reservedAt, destination) => {
      if (!untouched || since < reservedAt || document.readyState !== "complete" || !document.hidden ||
          !id.isConnected || !password.isConnected || !submit.isConnected || id.value || password.value ||
          id.disabled || password.disabled || id.readOnly || password.readOnly || submit.disabled ||
          document.getElementById("USER_ID") !== id || document.getElementById("USER_PASSWORD") !== password ||
          document.querySelector('input[name="cmdForm.Submit"]') !== submit || findOtpInput(true) ||
          globalThis.KoanPlusResponsePolicy.pageFailure(document.documentElement.outerHTML, location.href)?.kind !== "authentication") return false;
      cancel();
      location.replace(destination);
      return true;
    };
  };

  const fillLogin = async (id, password, submit, cle) => {
    const restart = !cle && !id.value && !password.value && watchEmptyLogin(id, password, submit);
    const response = await readLogin();
    if (restart && response?.kind === "submission") globalThis.__koanPlusRestartEmptyLogin = restart;
    if (!response?.ok || !response.credentials || !credentialsMatch(id, password, response.credentials)) return;
    if (!id.value) setValue(id, response.credentials.id);
    if (!password.value) setValue(password, response.credentials.password);
    if (!response.autoSubmit) return;
    if (cle) {
      await chrome.runtime.sendMessage({ type: "auth-submit-cle" });
      return;
    }
    if (!await waitForPageLoad()) return;
    const submitWhenReady = () => {
      if (submit.disabled) return false;
      if (submit.isConnected !== false && id.isConnected !== false && password.isConnected !== false &&
          id.value.trim() === response.credentials.id.trim() && password.value === response.credentials.password) submitIdpLogin();
      return true;
    };
    if (!submitWhenReady()) observeUntil(submit, { attributes: true, attributeFilter: ["disabled"] }, 2500, submitWhenReady);
  };

  const registrationPage = location.origin === "https://auth-mfa.auth.osaka-u.ac.jp"
    && (location.pathname || new URL(location.href).pathname) === "/AttributeRegistSite/MfaInfoServlet";
  const startLogin = () => {
    const cle = location.origin === CLE_ORIGIN;
    if (cle) {
      const saml = document.getElementById("loginsaml");
      if (saml instanceof HTMLElement && /大阪大学個人IDを持っている方/.test(visibleText(saml))) {
        readLogin(true).then(response => {
          if (response?.ok && response.enabled && response.autoSubmit && saml.isConnected !== false) saml.click();
        }).catch(() => {});
        return true;
      }
    }
    const id = cle ? document.getElementById("user_id") || document.querySelector('input[name="user_id"]')
      : document.getElementById("USER_ID");
    const password = cle ? document.getElementById("password") || document.querySelector('input[name="password"]')
      : document.getElementById("USER_PASSWORD");
    const submit = cle ? document.getElementById("entry-login") || document.querySelector('button[name="login"], input[name="login"]')
      : document.querySelector('input[name="cmdForm.Submit"]');
    if (id instanceof HTMLInputElement && password instanceof HTMLInputElement &&
        (cle ? submit instanceof HTMLElement : submit instanceof HTMLInputElement)) {
      void fillLogin(id, password, submit, cle).catch(() => {});
      return true;
    }
    if (cle || registrationPage) return false;
    const pageText = `${document.title} ${document.body?.textContent || ""}`;
    // The IdP can render the named OTP field before its localized prompt.
    const prompt = /認証コード|ワンタイムパスワード|OTP|MFA認証|Type the Code|secondaryAuthToken/i.test(pageText);
    const otpInput = findOtpInput(prompt);
    if (!(otpInput instanceof HTMLInputElement) || otpInput.disabled || otpInput.readOnly) return false;
    if (!otpInput.value) {
      void useTotp(values => chrome.runtime.sendMessage({ type: "auth-totp", ...values }), otpInput, response => {
        setValue(otpInput, response.code);
        const remember = findRememberOtpCheckbox();
        if (remember instanceof HTMLInputElement && !remember.checked) remember.click();
      }, async (response, permitted, click) => {
        const button = findOtpSubmitButton();
        if (button?.disabled) {
          const deadline = Math.min(Date.now() + 2500, response.validUntil);
          while (button.disabled && Date.now() < deadline) {
            await new Promise(resolve => window.setTimeout(resolve, Math.min(100, deadline - Date.now())));
            if (!document.contains(button) || otpInput.value !== response.code) return;
          }
          if (button.disabled || Date.now() > deadline || !await permitted()) return;
        }
        click(button);
      });
    }
    return true;
  };

  if (!startLogin() && !registrationPage) {
    observeUntil(document.documentElement, {
      childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ["id", "name", "type", "value", "disabled", "readonly"],
    }, 5000, startLogin);
  }

  if (location.origin === "https://auth-mfa.auth.osaka-u.ac.jp") {
    let autoCollectRegistration = Promise.resolve();
    let autoCollectPermissionBlocked = false;
    if (location.hash === "#auto-collect") {
      sessionStorage.setItem("koan-plus-mfa-auto-collect", "true");
      autoCollectRegistration = chrome.runtime.sendMessage({ type: "auth-mfa-register-auto-tab" })
        .then((response) => {
          if (response?.permissionRequired || (isFirefoxDataConsentEnv() && !response?.ok)) {
            autoCollectPermissionBlocked = true;
            sessionStorage.removeItem("koan-plus-mfa-auto-collect");
          }
          return response;
        })
        .catch(() => {
          // Firefoxでは失敗後にこのフラグを残すと次ページで自動登録が再開するため、同意を確認できない場合は破棄する。
          if (isFirefoxDataConsentEnv()) {
            autoCollectPermissionBlocked = true;
            sessionStorage.removeItem("koan-plus-mfa-auto-collect");
          }
          return undefined;
        });
      history.replaceState(null, document.title, location.pathname + location.search);
    }

    autoCollectRegistration.then((registration) => {
      if (registration?.ok && registration.isAutoCollect === true) return registration;
      if (autoCollectPermissionBlocked) return null;
      return chrome.runtime.sendMessage({ type: "auth-mfa-check-auto-tab" });
    }).then((response) => {
      if (autoCollectPermissionBlocked || !response) return;
      if (isFirefoxDataConsentEnv() && !response.ok) {
        sessionStorage.removeItem("koan-plus-mfa-auto-collect");
        return;
      }
      const isAutoCollect = response?.isAutoCollect === true ||
        (!isFirefoxDataConsentEnv() && sessionStorage.getItem("koan-plus-mfa-auto-collect") === "true");

      const bodyText = document.body.innerText;
      const isSuccessPage = bodyText.includes("MFA登録\t：\t登録済") ||
        bodyText.includes("MFA登録 ： 登録済");
      const pendingTransactionId = sessionStorage.getItem(MFA_PENDING_TRANSACTION_KEY);

      if (isSuccessPage && pendingTransactionId) {
        chrome.runtime.sendMessage({
          type: "auth-mfa-confirm-save",
          transactionId: pendingTransactionId,
        }).then((confirmRes) => {
          if (confirmRes?.ok && isAutoCollect) {
            sessionStorage.removeItem(MFA_PENDING_TRANSACTION_KEY);
            setTimeout(() => {
              chrome.runtime.sendMessage({ type: "auth-close-tab" });
            }, 1000);
          }
          if (confirmRes?.ok) sessionStorage.removeItem(MFA_PENDING_TRANSACTION_KEY);
        });
        return;
      }

      const viewIdInput = document.querySelector('input[name="viewId"]');
      const isDisplayPage = (viewIdInput instanceof HTMLInputElement && viewIdInput.value === "MfaInfoDisplay.jsp") ||
        bodyText.includes("MFA情報表示");

      if (isDisplayPage && isAutoCollect) {
        const proceedBtn = [...document.querySelectorAll('input[type="button"], input[type="submit"], button')].find((btn) =>
          btn.value?.includes("MFA登録に進む") || btn.textContent?.includes("MFA登録に進む")
        );
        if (proceedBtn instanceof HTMLElement) {
          proceedMfaRegistration(proceedBtn);
          return;
        }
      }

      const isRegisterPage = (viewIdInput instanceof HTMLInputElement && viewIdInput.value === "MfaInfoRegister.jsp") ||
        bodyText.includes("手動入力コード");

      if (isRegisterPage && !window.__koanPlusMfaRegisterStarted) {
        window.__koanPlusMfaRegisterStarted = true;

        const secretMatch = document.body.innerText.match(/手動入力コード\s*[：:]\s*([A-Z2-7]{16})/i);
        if (!secretMatch) return;
        const secret = secretMatch[1].toUpperCase();

        const generateRandomCode = () => {
          const array = new Uint32Array(1);
          window.crypto.getRandomValues(array);
          return String((array[0] % 90000000) + 10000000);
        };
        const cancelCode = generateRandomCode();

        const totpInput = document.querySelector('input[name="totpCode"]');
        if (!(totpInput instanceof HTMLInputElement) || totpInput.value) return;
        let transactionId;
        const request = async values => {
          const result = await chrome.runtime.sendMessage(transactionId
            ? { type: "auth-mfa-totp", transactionId, ...values }
            : { type: "auth-mfa-pending-save", secret, temporaryCancelCode: cancelCode, ...values });
          transactionId ||= result?.transactionId;
          return { ...result, transactionId };
        };
        void useTotp(request, totpInput, saveRes => {
          const cancelInput = document.querySelector('input[name="temporaryCancelCode"]');
          const cancelConfirmInput = document.querySelector('input[name="temporaryCancelCodeConfirm"]');

          if (totpInput) setValue(totpInput, saveRes.code);
          if (cancelInput) setValue(cancelInput, cancelCode);
          if (cancelConfirmInput) setValue(cancelConfirmInput, cancelCode);

          showMfaNotification(cancelCode);
        }, async (saveRes, permitted, click) => {
          const confirmBtn = [...document.querySelectorAll('input[type="button"], button')].find((btn) =>
            btn.value?.includes("確認") || btn.textContent?.includes("確認")
          );
          const registerBtn = document.getElementById("registerButton") ||
            document.querySelector('input[type="button"][value*="登録"]');

          if (isAutoCollect) {
            if (!click(confirmBtn)) return;
            if (registerBtn instanceof HTMLElement) {
              sessionStorage.setItem(MFA_PENDING_TRANSACTION_KEY, saveRes.transactionId);
              window.setTimeout(() => {
                void (async () => {
                  const state = await chrome.runtime.sendMessage({ type: "auth-mfa-check-auto-tab" });
                  if (state?.ok && state.isAutoCollect && await permitted()) click(registerBtn);
                })().catch(() => {});
              }, 1200);
            }
          } else if (registerBtn) {
            registerBtn.addEventListener("click", () => {
              sessionStorage.setItem(MFA_PENDING_TRANSACTION_KEY, saveRes.transactionId);
            });
          }
        });
      }
    }).catch(() => {});
  }

  function showMfaNotification(code) {
    if (document.getElementById("koan-plus-mfa-banner")) return;
    const banner = document.createElement("div");
    banner.id = "koan-plus-mfa-banner";
    banner.style.cssText = `
      position: fixed;
      top: 16px;
      right: 16px;
      background: #1e293b;
      color: #f8fafc;
      padding: 16px;
      border-radius: 8px;
      box-shadow: 0 4px 12px rgba(0,0,0,0.15);
      z-index: 100000;
      font-family: sans-serif;
      font-size: 14px;
      max-width: 320px;
      border-left: 4px solid #3b82f6;
    `;
    banner.innerHTML = `
      <div style="font-weight: bold; margin-bottom: 8px; color: #60a5fa;">KOAN Plus 自動設定</div>
      <div style="margin-bottom: 8px; line-height: 1.4;">
        一時解除コード <strong id="koan-plus-mfa-cancel-code" style="font-size: 16px; color: #f43f5e; background: #311b22; padding: 2px 6px; border-radius: 4px;"></strong> を自動生成して入力しました。
      </div>
      <div style="font-size: 12px; color: #94a3b8; line-height: 1.4; margin-bottom: 12px;">
        登録完了後、拡張機能の設定画面からいつでもこのコードを確認・コピーできます。
      </div>
      <div style="text-align: right;">
        <button id="koan-plus-mfa-banner-close" style="
          background: #334155;
          color: #f8fafc;
          border: none;
          padding: 6px 12px;
          border-radius: 4px;
          cursor: pointer;
          font-size: 12px;
        ">了解</button>
      </div>
    `;
    banner.querySelector("#koan-plus-mfa-cancel-code").textContent = String(code);
    document.body.appendChild(banner);
    document.getElementById("koan-plus-mfa-banner-close").addEventListener("click", () => {
      banner.remove();
    });
  }
})();

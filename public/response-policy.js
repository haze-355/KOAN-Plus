(() => {
  const messages = {
    authentication: "セッションが切れています。ログインしてから再試行してください。",
    permission: "この情報の閲覧が制限または拒否されています。",
    unavailable: "対象の情報が見つかりません。",
    limited: "大学側の通信制限により待機しています。",
    maintenance: "大学側の保守または一時的な停止により取得できません。",
    network: "通信に失敗しました。ログイン状態は未確認です。",
    structure: "応答の形式を確認できませんでした。",
    credentials: "認証が拒否されました。開いている公式画面で入力内容を確認してください。",
    submission: "認証の送信結果を確認できません。自動では再送しません。開いている公式画面で確認してください。",
    storage: "通信の待機・認証送信の記録を確認できないため、自動処理を停止しました。",
  };
  function failure(kind, status = 0, retryAt = 0) {
    const known = Object.prototype.hasOwnProperty.call(messages, kind);
    const message = kind === "limited" && retryAt > Date.now()
      ? `大学側の指定により待機しています。${Math.ceil((retryAt - Date.now()) / 1000)}秒後に再試行できます。`
      : known ? messages[kind] : messages.network;
    return Object.assign(new Error(message), {
      name: "RequestError", kind: known ? kind : "network", status, retryAt,
    });
  }
  function retryAt(value, now = Date.now()) {
    if (typeof value !== "string" || !value.trim()) return 0;
    const text = value.trim();
    const parsed = /^\d+$/.test(text) ? now + Number(text) * 1000 : Date.parse(text);
    return Number.isFinite(parsed) && parsed > now ? Math.min(parsed, 8_640_000_000_000_000) : 0;
  }
  function httpFailure(status, wait = 0) {
    const kind = status === 401 ? "authentication" : status === 403 ? "permission"
      : status === 404 ? "unavailable" : status === 429 ? "limited"
        : status === 503 ? "maintenance" : status >= 400 ? "network" : wait > Date.now() ? "limited" : null;
    return kind ? failure(kind, status, wait) : null;
  }
  const koanExpired = /セッション.{0,24}(?:切れ|終了|タイムアウト|無効)|再ログインしてください|再度ログインしてください|session (?:has )?(?:expired|timed out)/i;
  function pageFailure(html, url = "") {
    // Preserve authentication redirects even when their body is JSON.
    if (/^\s*[\[{]/.test(html) && (!url || /^https:\/\/(?:www\.cle|koan)\.osaka-u\.ac\.jp\//.test(url))) return null;
    let authOrigin = false;
    try { authOrigin = ["https://ou-idp.auth.osaka-u.ac.jp", "https://auth-mfa.auth.osaka-u.ac.jp"].includes(new URL(url).origin); } catch { /* Missing response URLs provide no authentication evidence. */ }
    if (!/^\s*</.test(html)) return authOrigin ? failure("authentication") : null;
    const inert = html.replace(/<!--[\s\S]*?-->|<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
    const usable = /\bid\s*=\s*["'](?:portal-body|keijiReferForm|keijiDeleteGakuseiForm)["']/i.test(inert);
    if (usable) return null;
    const text = inert.replace(/<[^>]*>/g, " ").normalize("NFKC").replace(/\s+/g, " ").trim();
    const heading = [...inert.matchAll(/<(?:title|h1|h2)\b[^>]*>([\s\S]*?)<\/(?:title|h1|h2)>/gi)].map(match => match[1].replace(/<[^>]*>/g, " ")).join(" ");
    const standalone = text.length < 1200 ? text : heading;
    if (standalone && /メンテナンス中|メンテナンスのため|システム保守|service\s*unavailable|maintenance/i.test(standalone)) return failure("maintenance");
    if (standalone && /アクセス(?:が|を)?拒否|アクセス権(?:限)?がありません|閲覧権限がありません|access\s*denied|forbidden/i.test(standalone)) return failure("permission");
    const loginInput = /<input\b[^>]*(?:\b(?:id|name)\s*=\s*["'](?:USER_PASSWORD|OTP_CODE|totp-verification-input|secondaryAuthToken|password)["']|\btype\s*=\s*["']password["'])/i.test(inert);
    if ((authOrigin || loginInput) && /(?:ID|パスワード).{0,40}(?:正しくありません|間違って|一致しません|誤り|違います)|認証(?:に失敗|が拒否)|MFA認証エラー|認証コード.{0,40}(?:正しくありません|無効)|invalid\s*(?:credentials|password)|アカウント.{0,40}ロック|account\s*(?:is\s*)?locked/i.test(text)) return failure("credentials");
    if (standalone && /^https:\/\/koan\.osaka-u\.ac\.jp\//.test(url) && koanExpired.test(standalone)) return failure("authentication");
    const saml = /\bid\s*=\s*["']loginsaml["']/i.test(inert);
    return (loginInput || saml || authOrigin) ? failure("authentication") : null;
  }
  function serialize(error) {
    const value = failure(error?.kind, error?.status, error?.retryAt);
    return { error: value.message, kind: value.kind,
      status: Number.isFinite(error?.status) ? error.status : 0,
      retryAt: Number.isFinite(error?.retryAt) ? error.retryAt : 0 };
  }
  const oldEnoughToRestart = pending => Number.isFinite(pending.reservedAt) && Date.now() - pending.reservedAt >= 120_000;
  function createRequestState(storage) {
    const waitKey = "koan-plus-server-waits-v1", submissionKey = "koan-plus-auth-send-wait-v1";
    const recoveryKey = "koan-plus-auth-recovery-v1";
    const totpKey = "koan-plus-totp-windows-v1";
    let tail = Promise.resolve(), failedWrite = false;
    let waits, revision = 0, pendingWaitWrites = 0;
    globalThis.chrome?.storage?.onChanged?.addListener((changes, area) => {
      if (area !== "local" || !(waitKey in changes)) return;
      revision++;
      waits = undefined;
    });
    const run = work => {
      const next = tail.then(work);
      tail = next.catch(() => {});
      return next;
    };
    const load = async key => {
      try {
        if (failedWrite) throw new Error();
        if (!storage?.get || !storage?.set) throw new Error();
        const value = (await storage.get(key))[key] ?? null;
        if (value !== null && (typeof value !== "object" || Array.isArray(value))) throw new Error();
        if (value && key === waitKey && ![value.koan, value.cle].every(until => Number.isFinite(until) && until >= 0)) throw new Error();
        if (value && key === submissionKey && (typeof value.generation !== "string" || !Number.isInteger(value.tabId)
          || !["password", "otp", "rejected"].includes(value.field)
          || value.field !== "rejected" && typeof value.token !== "string")) throw new Error();
        if (value && key === totpKey && Object.values(value).some(entry => !entry || typeof entry !== "object"
          || !Number.isFinite(entry.notBefore) || entry.notBefore < 0
          || entry.sourceGeneration !== undefined && typeof entry.sourceGeneration !== "string"
          || entry.attempt && (typeof entry.attempt.id !== "string" || !Number.isInteger(entry.attempt.tabId)
            || typeof entry.attempt.document !== "string" || !["issued", "unused"].includes(entry.attempt.state)
            || ![0, 1].includes(entry.attempt.retry) || !Number.isFinite(entry.attempt.from)
            || !Number.isFinite(entry.attempt.until) || entry.attempt.until <= entry.attempt.from))) throw new Error();
        return value;
      } catch { throw failure("storage"); }
    };
    const save = async (key, value) => {
      try { await storage.set({ [key]: value }); }
      catch { failedWrite = true; throw failure("storage"); }
    };
    const deadline = value => Number.isFinite(value) && value > 0 ? value : 0;
    const readyAt = (now, notBefore = 0) => {
      const earliest = Math.max(now, notBefore), start = Math.floor(earliest / 30_000) * 30_000;
      if (earliest < start + 4000) return start + 4000;
      return earliest >= start + 26_000 ? start + 34_000 : earliest;
    };
    const readWaits = async () => {
      if (failedWrite) throw failure("storage");
      while (waits === undefined) {
        const before = revision;
        const saved = await load(waitKey);
        // An onChanged notification may have overtaken the async read.
        if (before === revision) waits = saved || { koan: 0, cle: 0 };
      }
      return waits;
    };
    const idle = service => !failedWrite && !pendingWaitWrites && waits !== undefined
      && deadline(waits[service]) <= Date.now();
    const serverDeadline = async () => {
      const saved = await readWaits();
      return Math.max(deadline(saved?.koan), deadline(saved?.cle));
    };
    const matchingAttempt = (windows, generation, tabId, document, id) => {
      const attempt = windows[generation]?.attempt;
      if (!attempt || attempt.id !== id || attempt.tabId !== tabId || attempt.document !== document
        || attempt.state !== "issued") throw failure("submission");
      return attempt;
    };
    return {
      // The same serial queue protects waits, send reservations and code windows.
      prepareTotp: (generation, sourceGeneration) => run(async () => {
        const windows = await load(totpKey) || {};
        if (windows[generation]) throw failure("submission");
        windows[generation] = { notBefore: 0, sourceGeneration };
        await save(totpKey, windows);
      }),
      reserveTotp: (generation, tabId, document, id, registration = false, retryOf, sourceGeneration, orphanToken) => run(async () => {
        const windows = await load(totpKey) || {}, entry = windows[generation] || { notBefore: 0 };
        if (registration && entry.sourceGeneration !== sourceGeneration) throw failure("submission");
        const pending = await load(submissionKey);
        let retry = 0;
        if (retryOf) {
          const old = entry.attempt;
          if (!old || old.id !== retryOf || old.tabId !== tabId || old.document !== document
            || old.state !== "unused" || old.retry !== 0) throw failure("submission");
          retry = 1;
        } else if (registration && entry.attempt) throw failure("submission");
        if (!registration && pending?.generation === generation
          && !(pending.field === "password" && (pending.tabId === tabId || pending.token === orphanToken))) throw failure("submission");
        const serverUntil = await serverDeadline();
        const now = Date.now(), retryAt = readyAt(now, Math.max(entry.notBefore, serverUntil));
        if (retryAt > now) return { retryAt };
        const start = Math.floor(now / 30_000) * 30_000;
        const attempt = { id, tabId, document, from: start + 4000, until: start + 26_000, retry, state: "issued" };
        windows[generation] = { ...entry, notBefore: start + 30_000, attempt };
        // Persist the consumed window before a code can leave the worker.
        await save(totpKey, windows);
        if (!registration) await save(submissionKey, { generation, tabId, field: "otp", token: id, reservedAt: now });
        return { attemptId: id, validFrom: attempt.from, validUntil: attempt.until, issuedAt: now };
      }),
      checkTotp: (generation, tabId, document, id, registration = false, sourceGeneration) => run(async () => {
        const windows = await load(totpKey) || {};
        if (registration && windows[generation]?.sourceGeneration !== sourceGeneration) throw failure("submission");
        const attempt = matchingAttempt(windows, generation, tabId, document, id);
        if (!registration) {
          const pending = await load(submissionKey);
          if (pending?.generation !== generation || pending.tabId !== tabId || pending.token !== id || pending.field !== "otp") throw failure("submission");
        }
        const retryAt = await serverDeadline();
        return { allowed: Date.now() >= attempt.from && Date.now() < attempt.until && retryAt <= Date.now(), retryAt };
      }),
      unusedTotp: (generation, tabId, document, id, registration = false, sourceGeneration) => run(async () => {
        const windows = await load(totpKey) || {};
        if (registration && windows[generation]?.sourceGeneration !== sourceGeneration) throw failure("submission");
        const attempt = matchingAttempt(windows, generation, tabId, document, id);
        // Only the content script's explicit acknowledgement before input can release a send.
        if (Date.now() >= attempt.from && Date.now() < attempt.until) throw failure("submission");
        const pending = await load(submissionKey);
        if (!registration && (pending?.generation !== generation || pending.token !== id || pending.field !== "otp")) throw failure("submission");
        attempt.state = "unused";
        await save(totpKey, windows);
        if (!registration) await save(submissionKey, null);
        return { released: true };
      }),
      inheritTotp: (source, generation, sourceGeneration) => run(async () => {
        const windows = await load(totpKey) || {}, previous = windows[source];
        if (!previous?.attempt || previous.sourceGeneration !== sourceGeneration) throw failure("submission");
        windows[generation] = { ...windows[generation], notBefore: Math.max(windows[generation]?.notBefore || 0, previous.notBefore) };
        await save(totpKey, windows);
      }),
      // Only one abandoned flow may be restarted before a verified login.
      // Persist the budget first so an interrupted write always fails closed.
      recoverAbandoned: (expected, restart) => run(async () => {
        const pending = await load(submissionKey);
        if (!pending || pending.field === "rejected" || pending.generation !== expected.generation
          || pending.tabId !== expected.tabId || pending.token !== expected.token || pending.field !== expected.field) return;
        // Legacy records predate reservedAt. Their tab and both sessions must also be gone.
        if ((restart || pending.reservedAt !== undefined) && !oldEnoughToRestart(pending)) return;
        const previous = await load(recoveryKey);
        if (previous && (typeof previous.generation !== "string" || previous.generation === pending.generation)) return;
        if (await serverDeadline() > Date.now() || pendingWaitWrites) return;
        // Keep the old reservation while the untouched document navigates.
        // The next document's credential read must queue behind this decision.
        if (restart && (!await restart() || pendingWaitWrites)) return;
        await save(recoveryKey, { generation: pending.generation });
        await save(submissionKey, null);
        return true;
      }),
      pending: () => run(() => load(submissionKey)),
      check: service => idle(service) ? Promise.resolve() : run(async () => {
        const until = deadline((await readWaits())[service]);
        if (until > Date.now()) throw failure("limited", 0, until);
      }),
      observe: (service, until) => {
        const future = deadline(until) > Date.now();
        if (!future && idle(service)) return Promise.resolve();
        // Block fast checks synchronously, before this write reaches the queue.
        if (future) pendingWaitWrites++;
        return run(async () => {
          try {
            const saved = await readWaits();
            if (!future || until <= saved[service] || until <= Date.now()) return;
            const next = { ...saved, [service]: until };
            const before = revision;
            await save(waitKey, next);
            if (before === revision) waits = next;
          } finally {
            if (future) pendingWaitWrites--;
          }
        });
      },
      reserve: (generation, tabId, field, token) => run(async () => {
        const pending = await load(submissionKey);
        if (pending?.generation === generation && !(pending.field === "password" && field === "otp" && pending.tabId === tabId)) throw failure("submission");
        await save(submissionKey, { generation, tabId, field, token, reservedAt: Date.now() });
      }),
      release: token => run(async () => {
        if ((await load(submissionKey))?.token === token) await save(submissionKey, null);
      }),
      confirm: (generation, tabId, token) => run(async () => {
        const pending = await load(submissionKey);
        if (pending?.generation === generation && pending.field !== "rejected" && pending.tabId === tabId && pending.token === token) {
          await save(submissionKey, null);
          if ((await load(recoveryKey))?.generation === generation) await save(recoveryKey, null);
        }
      }),
      reject: (generation, tabId, token) => run(async () => {
        await save(submissionKey, { generation, tabId, field: "rejected", token });
      }),
    };
  }
  globalThis.KoanPlusResponsePolicy = { failure, retryAt, httpFailure, pageFailure, serialize, createRequestState, koanExpired, oldEnoughToRestart };
})();

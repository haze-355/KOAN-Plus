export function parsePokehanQr(text: string) {
  if (text.length > 2048 || !text.startsWith("otpauth://totp/")) return null;
  try {
    const url = new URL(text);
    if (url.host !== "totp" || url.hash || url.username || url.password) return null;
    const params = url.searchParams;
    const issuer = "Osaka University";
    const label = decodeURIComponent(url.pathname.slice(1));
    if (!label.startsWith(issuer + ":")) return null;
    const account = label.slice(issuer.length + 1);
    const secret = params.get("secret");
    if (!account || /[\s/:]/.test(account) || !secret || !/^[A-Z2-7]{16,512}$/.test(secret)) return null;
    if (![0, 2, 4, 5, 7].includes(secret.length % 8)) return null;
    for (const key of params.keys()) if (params.getAll(key).length !== 1) return null;
    if (params.get("issuer") !== issuer || params.get("algorithm") !== "SHA1" ||
        params.get("digits") !== "6" || params.get("period") !== "30") return null;
    return { account, secret };
  } catch {
    return null;
  }
}

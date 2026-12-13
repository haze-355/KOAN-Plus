import "../public/response-policy.js";

export type FailureKind = "authentication" | "permission" | "unavailable" | "limited" | "maintenance"
  | "network" | "structure" | "credentials" | "submission" | "storage";
export type RequestFailure = Error & { kind: FailureKind; status: number; retryAt: number };
export type FailureResponse = { kind?: FailureKind; status?: number; retryAt?: number; error?: string };
const policy = (globalThis as unknown as { KoanPlusResponsePolicy: {
  failure(kind: FailureKind, status?: number, retryAt?: number): RequestFailure;
  retryAt(value: unknown, now?: number): number;
  httpFailure(status: number, wait?: number): RequestFailure | null;
  pageFailure(html: string, url?: string): RequestFailure | null;
} }).KoanPlusResponsePolicy;

export const requestFailure = policy.failure;
export const serverRetryAt = policy.retryAt;
export const httpFailure = policy.httpFailure;
export const pageFailure = policy.pageFailure;
export function responseFailure(value: FailureResponse): RequestFailure {
  return requestFailure(value.kind || (value.status ? httpFailure(value.status)?.kind : undefined) || "network", value.status, value.retryAt);
}
export function isAuthenticationError(error: unknown): boolean {
  const value = error as Partial<RequestFailure> | null;
  return value?.kind === "authentication" || value?.status === 401;
}

/** Direct portal reads share the worker's durable service wait with tab reads. */
export async function universityWait(service: "koan" | "cle", retryAt = 0): Promise<void> {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return;
  let result: (FailureResponse & { ok: boolean }) | null | undefined;
  try { result = await chrome.runtime.sendMessage({ type: "request-wait", service, retryAt }) as typeof result; }
  catch { throw requestFailure("network"); }
  if (!result?.ok) throw responseFailure(result || {});
}

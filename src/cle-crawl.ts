import { isAuthenticationError } from "./request-error";
import { stripOwnerFields } from "./storage";

type Row = Record<string, unknown>;
export type CleListCrawl = {
  version: 1;
  ownerHash?: string;
  nextUrl: string | null;
  headUrl: string;
  head: string;
  boundaryUrl: string;
  boundary: string;
  rows: Row[];
  visited: string[];
  signatures: string[];
  stable: boolean;
  complete: boolean;
  restart?: boolean;
  state?: "partial" | "failed" | "ready";
  reason?: "budget" | "error" | "unstable" | "storage";
};

export class CleCrawlError extends Error {
  constructor(message: string, readonly results: Row[], readonly reason: "budget" | "error" | "unstable" | "storage" = "error") { super(message); }
}

export const CHECKPOINT_INTERVAL_MS = 1500;

// Two independent 32-bit accumulators keep page fingerprints fixed-size.
export function fingerprint(value: string) {
  let a = 0x811c9dc5, b = 5381;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b, 33) ^ code;
  }
  return `h1:${(a >>> 0).toString(16)}:${(b >>> 0).toString(16)}`;
}

function upgradeSignature(value: string) {
  return value.startsWith("[") ? fingerprint(value) : value;
}

export async function crawlCleList(url: string, options: {
  fetch: (url: string) => Promise<unknown>;
  normalize: (url: string, current: string) => string;
  normalizeNext?: (url: string, current: string) => string;
  save: (state: CleListCrawl) => boolean;
  previous?: CleListCrawl;
  ownerHash?: string | null;
  owner?: () => string | null | undefined;
  maxPages: number;
  check: () => void;
  label: string;
}): Promise<Row[]> {
  const start = options.normalize(url, url);
  const old = options.previous;
  const usable = old?.version === 1 && old.headUrl === start && Array.isArray(old.rows) &&
    Array.isArray(old.visited) && Array.isArray(old.signatures) && old.signatures.every(value => typeof value === "string") &&
    typeof old.head === "string" && typeof old.boundary === "string" &&
    (!options.ownerHash || options.ownerHash === old.ownerHash) &&
    (!old.complete || !old.ownerHash || options.ownerHash === old.ownerHash);
  let state: CleListCrawl = usable && !old.restart ? {
    ...old, rows: [...old.rows], visited: [...old.visited],
    head: upgradeSignature(old.head), boundary: upgradeSignature(old.boundary),
    signatures: old.signatures.map(upgradeSignature),
  } : {
    version: 1, nextUrl: start, headUrl: start, head: "", boundaryUrl: "", boundary: "",
    rows: [], visited: [], signatures: [], stable: true, complete: false,
    ...(options.ownerHash ? { ownerHash: options.ownerHash } : {}),
  };
  if (usable && old.complete) return state.rows;
  const pages = new Map<string, { rows: Row[]; signature: string; next: string | null }>();
  let requests = 0;
  const persist = () => {
    // Another folder may flush this checkpoint while we are reading the next page.
    const snapshot = { ...state, rows: [...state.rows], visited: [...state.visited], signatures: [...state.signatures] };
    if (!options.save(snapshot)) throw new CleCrawlError(`${options.label}の途中保存に失敗したため中断しました。`, state.rows, "storage");
  };
  const read = async (target: string) => {
    target = options.normalize(target, start);
    const cached = pages.get(target);
    if (cached) return cached;
    options.check();
    if (requests >= options.maxPages) throw new CleCrawlError(`${options.label}はページ上限に達したため、次回に継続します。`, state.rows, "budget");
    requests++;
    const response = await options.fetch(target);
    const record = response && typeof response === "object" ? response as Row : {};
    if (!Array.isArray(record.results) || record.results.some(row => !row || typeof row !== "object" || Array.isArray(row))) {
      throw new CleCrawlError(`${options.label}の応答形式を確認できませんでした。`, state.rows);
    }
    const rows = stripOwnerFields(record.results) as Row[];
    const paging = record.paging;
    if (paging !== undefined && (!paging || typeof paging !== "object" || Array.isArray(paging))) {
      throw new CleCrawlError(`${options.label}のページ情報を確認できませんでした。`, state.rows);
    }
    const pagination = (paging || {}) as Row;
    let next: string | null;
    if ("nextPage" in pagination) {
      if (pagination.nextPage !== null && typeof pagination.nextPage !== "string") {
        throw new CleCrawlError(`${options.label}の次ページを確認できませんでした。`, state.rows);
      }
      next = pagination.nextPage ? (options.normalizeNext ?? options.normalize)(String(pagination.nextPage), target) : null;
    } else {
      const parsed = new URL(target);
      const limit = Number(parsed.searchParams.get("limit") || 100);
      if (!Number.isSafeInteger(limit) || limit < 1) throw new CleCrawlError(`${options.label}の件数上限が不正です。`, state.rows);
      next = null;
      if (rows.length >= limit) {
        const offset = Number(parsed.searchParams.get("offset") || 0);
        if (!Number.isSafeInteger(offset) || offset < 0) throw new CleCrawlError(`${options.label}の再開位置が不正です。`, state.rows);
        parsed.searchParams.set("offset", String(offset + rows.length));
        next = options.normalize(parsed.toString(), target);
      }
    }
    const page = { rows, signature: fingerprint(JSON.stringify(rows)), next };
    pages.set(target, page);
    return page;
  };
  try {
    if (state.visited.length && state.nextUrl) {
      const head = await read(start);
      const owner = options.owner?.() ?? options.ownerHash;
      let stable = head.signature === state.head && state.ownerHash === (owner || undefined);
      if (stable && state.boundaryUrl && state.boundaryUrl !== start) {
        stable = (await read(state.boundaryUrl)).signature === state.boundary;
      }
      if (!stable) state = { ...state, ownerHash: owner || undefined, nextUrl: start, head: "", boundary: "", boundaryUrl: "", rows: [], visited: [], signatures: [], stable: true };
    }
    const identity = (row: Row) => {
      if (row.id) return `${row.courseId || ""}:${row.id}`;
      if (!row.courseId) return JSON.stringify(row);
      if (row.contentId) return `${row.courseId}:${row.contentId}`;
      return row.childCourseId ? `${row.courseId}:${row.childCourseId}` : String(row.courseId);
    };
    const known = new Set(state.rows.map(identity));
    const visited = new Set(state.visited);
    const signatures = new Set(state.signatures);
    let lastSave = Date.now();
    while (state.nextUrl) {
      const current = options.normalize(state.nextUrl, start);
      if (visited.has(current)) {
        state = { ...state, stable: false, restart: true };
        throw new CleCrawlError(`${options.label}のページングが循環しました。`, state.rows, "unstable");
      }
      const page = await read(current);
      if (page.rows.length && signatures.has(page.signature)) {
        state = { ...state, stable: false, restart: true };
        throw new CleCrawlError(`${options.label}が同じページを繰り返しました。`, state.rows, "unstable");
      }
      for (const row of page.rows) {
        const key = identity(row);
        if (known.has(key)) state.stable = false;
        else { state.rows.push(row); known.add(key); }
      }
      visited.add(current);
      signatures.add(page.signature);
      state.visited.push(current);
      state.signatures.push(page.signature);
      state = { ...state, nextUrl: page.next, head: state.head || page.signature,
        boundary: page.signature, boundaryUrl: current,
        complete: !page.next && state.stable, restart: !page.next && !state.stable };
      state.state = state.complete ? "ready" : "partial";
      delete state.reason;
      if (state.complete || Date.now() - lastSave >= CHECKPOINT_INTERVAL_MS) {
        persist();
        lastSave = Date.now();
      }
    }
    if (!state.stable) throw new CleCrawlError(`${options.label}の並びが不安定なため、削除を保留します。`, state.rows, "unstable");
    return state.rows;
  } catch (error) {
    if (isAuthenticationError(error)) throw error;
    state.complete = false;
    state.reason = error instanceof CleCrawlError ? error.reason : error instanceof Error && error.name === "CleDeadlineError" ? "budget" : "error";
    state.state = state.reason === "budget" ? "partial" : "failed";
    try { persist(); } catch (saveError) {
      if (error instanceof CleCrawlError && saveError instanceof Error && error.reason !== "storage") {
        error.message += " " + saveError.message;
      }
    }
    if (error instanceof CleCrawlError) throw error;
    // Authentication and transport classification belongs to the caller.
    throw Object.assign(error instanceof Error ? error : new Error(`${options.label}を取得できませんでした。`), { results: state.rows });
  }
}

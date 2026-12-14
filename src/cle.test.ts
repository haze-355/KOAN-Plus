import { taskStatus } from "./task-list";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_CLE_DATA,
  fetchAllResults,
  fetchCourseMaterials,
  fetchMessages,
  getCachedCourseMaterials,
  gradebookColumnsToTasks,
  isCleCacheFresh,
  isMaterialCacheFresh,
  MATERIALS_CACHE_MAX_AGE_MS,
  MATERIALS_CACHE_MAX_COURSES,
  persistMaterialCache,
  retainMaterialCache,
  refreshCle, refreshCourseTaskStatuses,
  createCleCourseResolver,
  resolveActiveCleCourses,
  registeredCleIds,
  resolveTaskStatus,
  resolveTaskStatusEvidence,
  selectTaskStatusTargets,
  withMaterialCacheWarnings,
  type CleCourse,
  type CleData,
  type CleTask,
} from "./cle";
import { CLE_CACHE_KEY, loadCleCache, saveCleCache } from "./storage";

beforeEach(() => { stubLocalStorage(); });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function cleResponse(body: unknown, status = 200) {
  return { ok: true, response: { ok: status === 200, status, text: JSON.stringify(body) } };
}

function cleList(results: unknown[]) {
  return cleResponse({ results, paging: { nextPage: null } });
}

type CleRead = { type: string; tabId?: number; request: { url: string; options: { method: string } } };

function mockCleRequests(handler: (url: URL, message: CleRead) => unknown) {
  const sendMessage = vi.fn(async (message: CleRead) => {
    expect(message.type).toBe("cle-fetch");
    expect(message.request.options.method).toBe("GET");
    return handler(new URL(message.request.url), message);
  });
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  return sendMessage;
}

function stubLocalStorage() {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) || null,
    setItem: (key: string, value: string) => values.set(key, String(value)),
    removeItem: (key: string) => values.delete(key),
  });
  return values;
}

function stubUnavailableLocalStorage() {
  const blocked = () => {
    throw Object.assign(new Error("localStorage is blocked"), { name: "SecurityError" });
  };
  vi.stubGlobal("localStorage", {
    getItem: blocked,
    setItem: blocked,
    removeItem: blocked,
  });
}

function emptyRefreshResponse() {
  return {
    ok: true,
    response: {
      ok: true,
      status: 200,
      text: JSON.stringify({ results: [], paging: { nextPage: "" } }),
    },
  };
}

function stubEmptyRefreshChrome(options: {
  budgetMessages?: boolean;
  rateLimitMessages?: boolean;
} = {}) {
  vi.stubGlobal("window", globalThis);
  const sendMessage = vi.fn(async (message: any) => {
    const url = new URL(message.request.url);
    if (
      url.pathname.includes("/users/me/courses") ||
      url.pathname.includes("/calendars/items")
    ) {
      return emptyRefreshResponse();
    }
    if (!options.budgetMessages) return emptyRefreshResponse();
    const offset = Number(url.searchParams.get("offset") || 0);
    if (options.rateLimitMessages && offset >= 100) {
      return {
        ok: true,
        response: {
          ok: false,
          status: 429,
          retryAfterMs: 1,
          text: "",
        },
      };
    }
    return {
      ok: true,
      response: {
        ok: true,
        status: 200,
        text: JSON.stringify({
          results: [{ courseId: `course-${offset}`, courseName: "科目", numUnreadMessages: 1 }],
          paging: {
            nextPage: `/learn/api/v1/messages/summary?offset=${offset + 100}&limit=100`,
          },
        }),
      },
    };
  });
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  return sendMessage;
}

describe("persistent server wait", () => {
  it("retains a three-hour Retry-After after module restart without advancing the deadline on a skipped read", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const values = stubLocalStorage();
    vi.stubGlobal("window", globalThis);
    const sendMessage = vi.fn(async (message: any) => new URL(message.request.url).pathname.includes("/messages/summary")
      ? { ok: true, response: { ok: false, status: 429, retryAfter: "10800", text: "" } }
      : emptyRefreshResponse());
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    const result = await refreshCle(undefined, undefined, undefined, true);
    const key = "koan-plus-cle-messages-failure-v1";
    const saved = values.get(key)!;
    expect(JSON.parse(saved).nextRetryAt).toBeGreaterThanOrEqual(Date.now() + 10_800_000);
    await vi.advanceTimersByTimeAsync(61_000);
    vi.resetModules();
    const restored = await import("./cle");
    await restored.refreshCle(result);
    expect(values.get(key)).toBe(saved);
    expect(sendMessage.mock.calls.filter(([message]) => new URL(message.request.url).pathname.includes("/messages/summary"))).toHaveLength(1);
  });
});

describe("fetchAllResults", () => {
  it("follows paging.nextPage instead of silently keeping the first page", async () => {
    vi.stubGlobal("window", globalThis);
    const sendMessage = vi.fn(async (message: any) => {
      const offset = new URL(message.request.url).searchParams.get("offset");
      const payload = offset === "2"
        ? { results: [{ id: "third" }], paging: {} }
        : {
          results: [{ id: "first" }, { id: "second" }],
          paging: { nextPage: "/learn/api/public/v1/example?offset=2&limit=2" },
        };
      return {
        ok: true,
        response: {
          ok: true,
          status: 200,
          text: JSON.stringify(payload),
        },
      };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    const records = await fetchAllResults(
      "https://www.cle.osaka-u.ac.jp/learn/api/public/v1/example?offset=0&limit=2",
    );

    expect(records.map((record) => record.id)).toEqual(["first", "second", "third"]);
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it("rejects a successful response whose list shape is missing", async () => {
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async () => ({
          ok: true,
          response: {
            ok: true,
            status: 200,
            text: JSON.stringify({ unexpected: [] }),
          },
        })),
      },
    });

    await expect(fetchAllResults(
      "https://www.cle.osaka-u.ac.jp/learn/api/public/v1/example?limit=100",
      undefined,
      "テスト一覧",
    )).rejects.toThrow("応答形式");
  });

  it("retries a rate-limited page and then continues", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    let calls = 0;
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async () => {
          calls += 1;
          if (calls === 1) {
            return {
              ok: true,
              response: {
                ok: false,
                status: 429,
                retryAfterMs: 1,
                text: "",
              },
            };
          }
          return {
            ok: true,
            response: {
              ok: true,
              status: 200,
              text: JSON.stringify({ results: [{ id: "ok" }], paging: {} }),
            },
          };
        }),
      },
    });

    const request = fetchAllResults(
      "https://www.cle.osaka-u.ac.jp/learn/api/public/v1/example?limit=2",
    );
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(request).resolves.toMatchObject([{ id: "ok" }]);
    expect(calls).toBe(2);
    vi.useRealTimers();
  });

  it("keeps deduplicated partial results when adjacent pages overlap", async () => {
    vi.stubGlobal("window", globalThis);
    let page = 0;
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async () => {
          page += 1;
          return {
            ok: true,
            response: {
              ok: true,
              status: 200,
              text: JSON.stringify(page === 1
                ? {
                  results: [{ id: "one" }],
                  paging: { nextPage: "/learn/api/v1/example?offset=1&limit=2" },
                }
                : { results: [{ id: "one" }, { id: "two" }], paging: { nextPage: "" } }),
            },
          };
        }),
      },
    });

    await expect(fetchAllResults(
      "https://www.cle.osaka-u.ac.jp/learn/api/v1/example?offset=0&limit=2",
    )).rejects.toMatchObject({ results: [{ id: "one" }, { id: "two" }] });
  });
});

describe("fetchMessages", () => {
  it("recovers from a self-loop using read-only summary requests and the received page size", async () => {
    vi.stubGlobal("window", globalThis);
    const offsets: number[] = [];
    const requests: string[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: any) => {
          const url = new URL(message.request.url);
          requests.push(`${message.request.options?.method} ${url.pathname}`);
          const offset = Number(url.searchParams.get("offset"));
          offsets.push(offset);
          return {
            ok: true,
            response: {
              ok: true,
              status: 200,
              text: JSON.stringify({
                results: offset === 2
                  ? []
                  : [{ courseId: `course-${offset}`, numUnreadMessages: 1 }],
                paging: {
                  nextPage: offset === 0
                    ? "/learn/api/v1/messages/summary?offset=0&limit=100"
                    : offset === 1
                      ? "/learn/api/v1/messages/summary?offset=2&limit=100"
                      : "",
                },
              }),
            },
          };
        }),
      },
    });

    const result = await fetchMessages();

    expect(offsets).toEqual([0, 1, 2]);
    expect(requests).toEqual(Array(3).fill("GET /learn/api/v1/messages/summary"));
    expect(result.complete).toBe(true);
    expect(result.nextPage).toBeNull();
    expect(result.messages.map((message) => message.courseId)).toEqual(["course-0", "course-1"]);
  });

  it("allows multiple validated recoveries when each page adds a course", async () => {
    vi.stubGlobal("window", globalThis);
    const offsets: number[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: any) => {
          const offset = Number(new URL(message.request.url).searchParams.get("offset"));
          offsets.push(offset);
          const terminal = offset >= 5;
          return {
            ok: true,
            response: {
              ok: true,
              status: 200,
              text: JSON.stringify({
                results: terminal
                  ? []
                  : [{ courseId: `course-${offset}`, numUnreadMessages: 1 }],
                paging: {
                  nextPage: terminal
                    ? ""
                    : `/learn/api/v1/messages/summary?offset=${offset}&limit=100`,
                },
              }),
            },
          };
        }),
      },
    });

    const result = await fetchMessages();

    expect(offsets).toEqual([0, 1, 2, 3, 4, 5]);
    expect(result.complete).toBe(true);
    expect(result.messages.map((message) => message.courseId)).toEqual([
      "course-0",
      "course-1",
      "course-2",
      "course-3",
      "course-4",
    ]);
  });

  it("treats an explicitly empty recovery page as an authoritative end", async () => {
    vi.stubGlobal("window", globalThis);
    const offsets: number[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: any) => {
          const offset = Number(new URL(message.request.url).searchParams.get("offset"));
          offsets.push(offset);
          const payload = offset === 0
            ? {
              results: [{ courseId: "course-0", numUnreadMessages: 1 }],
              paging: { nextPage: "/learn/api/v1/messages/summary?offset=0&limit=100" },
            }
            : { results: [], paging: { nextPage: null } };
          return {
            ok: true,
            response: {
              ok: true,
              status: 200,
              text: JSON.stringify(payload),
            },
          };
        }),
      },
    });

    const result = await fetchMessages(undefined, [{
      courseId: "old-course",
      courseName: "以前の科目",
      unreadCount: 2,
    }]);

    expect(offsets).toEqual([0, 1]);
    expect(result.complete).toBe(true);
    expect(result.nextPage).toBeNull();
    expect(result.warning).toBeUndefined();
    expect(result.messages).toEqual([{
      courseId: "course-0",
      courseName: "CLE科目",
      unreadCount: 1,
    }]);
  });

  it("continues through a smaller page with missing paging metadata", async () => {
    vi.stubGlobal("window", globalThis);
    const offsets: number[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: any) => {
          const offset = Number(new URL(message.request.url).searchParams.get("offset"));
          offsets.push(offset);
          const results = offset === 0
            ? [{ courseId: "course-0", numUnreadMessages: 1 }, { courseId: "course-1", numUnreadMessages: 1 }]
            : offset === 2
              ? [{ courseId: "course-2", numUnreadMessages: 1 }]
              : [];
          return {
            ok: true,
            response: {
              ok: true,
              status: 200,
              text: JSON.stringify({ results }),
            },
          };
        }),
      },
    });

    const result = await fetchMessages();

    expect(offsets).toEqual([0, 2, 3]);
    expect(result.complete).toBe(true);
    expect(result.messages.map((message) => message.courseId)).toEqual([
      "course-0",
      "course-1",
      "course-2",
    ]);
  });

  it("does not infer completion from an empty self-loop", async () => {
    vi.stubGlobal("window", globalThis);
    const offsets: number[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: any) => {
          const offset = Number(new URL(message.request.url).searchParams.get("offset"));
          offsets.push(offset);
          return {
            ok: true,
            response: {
              ok: true,
              status: 200,
              text: JSON.stringify(offset === 0
                ? {
                  results: [{ courseId: "course-0", numUnreadMessages: 1 }],
                  paging: { nextPage: "/learn/api/v1/messages/summary?offset=1&limit=100" },
                }
                : {
                  results: [],
                  paging: { nextPage: "/learn/api/v1/messages/summary?offset=1&limit=100" },
                }),
            },
          };
        }),
      },
    });

    const result = await fetchMessages();

    expect(offsets).toEqual([0, 1]);
    expect(result.complete).toBe(false);
    expect(result.reason).toBe("pagination");
    expect(result.nextPage).toContain("offset=1");
    expect(result.warning).toContain("前進しなかった");
    expect(result.messages).toEqual([{
      courseId: "course-0",
      courseName: "CLE科目",
      unreadCount: 1,
    }]);
  });

  it("keeps fetched rows visible while rejecting malformed nextPage metadata", async () => {
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async () => ({
          ok: true,
          response: {
            ok: true,
            status: 200,
            text: JSON.stringify({
              results: [{ courseId: "course-0", numUnreadMessages: 1 }],
              paging: { nextPage: 123 },
            }),
          },
        })),
      },
    });

    const result = await fetchMessages();

    expect(result.complete).toBe(false);
    expect(result.reason).toBe("pagination");
    expect(result.nextPage).toContain("offset=0");
    expect(result.warning).toContain("次ページ情報が不正");
    expect(result.messages).toEqual([{
      courseId: "course-0",
      courseName: "CLE科目",
      unreadCount: 1,
    }]);
  });

  it("rejects a malformed message row instead of treating it as read", async () => {
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async () => ({
          ok: true,
          response: {
            ok: true,
            status: 200,
            text: JSON.stringify({
              results: [{ courseId: "course-0", numUnreadMessages: "unknown" }],
              paging: { nextPage: "" },
            }),
          },
        })),
      },
    });

    await expect(fetchMessages(undefined, [{
      courseId: "cached-course",
      courseName: "保存済み科目",
      unreadCount: 2,
    }])).rejects.toThrow("未読数が不正");
  });

  it("preserves the current recovery page when its paging metadata is malformed", async () => {
    vi.stubGlobal("window", globalThis);
    const offsets: number[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: any) => {
          const offset = Number(new URL(message.request.url).searchParams.get("offset"));
          offsets.push(offset);
          const payload = offset === 0
            ? {
              results: [{ courseId: "course-0", numUnreadMessages: 1 }],
              paging: { nextPage: "/learn/api/v1/messages/summary?offset=0&limit=100" },
            }
            : { results: [], paging: { nextPage: {} } };
          return {
            ok: true,
            response: {
              ok: true,
              status: 200,
              text: JSON.stringify(payload),
            },
          };
        }),
      },
    });

    const result = await fetchMessages(undefined, [{
      courseId: "old-course",
      courseName: "以前の科目",
      unreadCount: 2,
    }]);

    expect(offsets).toEqual([0, 1]);
    expect(result.complete).toBe(false);
    expect(result.nextPage).toContain("offset=1");
    expect(result.warning).toContain("次ページ情報が不正");
    expect(result.messages.map((message) => message.courseId)).toEqual(["old-course", "course-0"]);
  });

  it("keeps the verified recovery source after a repeated page", async () => {
    vi.stubGlobal("window", globalThis);
    const offsets: number[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: any) => {
          const offset = Number(new URL(message.request.url).searchParams.get("offset"));
          offsets.push(offset);
          return {
            ok: true,
            response: {
              ok: true,
              status: 200,
              text: JSON.stringify({
                results: [{ courseId: "same-course", courseName: "科目", numUnreadMessages: 1 }],
                paging: { nextPage: "/learn/api/v1/messages/summary?offset=0&limit=100" },
              }),
            },
          };
        }),
      },
    });

    const result = await fetchMessages(undefined, [{
      courseId: "cached-course",
      courseName: "保存済み科目",
      unreadCount: 2,
    }]);

    expect(offsets).toEqual([0, 1]);
    expect(result.complete).toBe(false);
    expect(result.nextPage).toContain("offset=0");
    expect(result.warning).toContain("同じ内容");
    expect(result.messages).toEqual([
      { courseId: "cached-course", courseName: "保存済み科目", unreadCount: 2 },
      { courseId: "same-course", courseName: "科目", unreadCount: 1 },
    ]);
  });

  it("detects a repeated course set when order and unread counts change", async () => {
    vi.stubGlobal("window", globalThis);
    const offsets: number[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: any) => {
          const offset = Number(new URL(message.request.url).searchParams.get("offset"));
          offsets.push(offset);
          const first = offset === 0;
          return {
            ok: true,
            response: {
              ok: true,
              status: 200,
              text: JSON.stringify({
                results: first
                  ? [
                    { courseId: "course-a", numUnreadMessages: 1 },
                    { courseId: "course-b", numUnreadMessages: 2 },
                  ]
                  : [
                    { courseId: "course-b", numUnreadMessages: 5 },
                    { courseId: "course-a", numUnreadMessages: 0 },
                  ],
                paging: {
                  nextPage: `/learn/api/v1/messages/summary?offset=${offset + 2}&limit=100`,
                },
              }),
            },
          };
        }),
      },
    });

    const result = await fetchMessages();

    expect(offsets).toEqual([0, 2]);
    expect(result.complete).toBe(false);
    expect(result.reason).toBe("pagination");
    expect(result.warning).toContain("同じ内容");
    expect(result.messages).toEqual([{
      courseId: "course-b",
      courseName: "CLE科目",
      unreadCount: 5,
    }]);
  });

  it("returns a partial result at the server-side page cap", async () => {
    vi.stubGlobal("window", globalThis);
    const sendMessage = vi.fn(async (message: any) => {
      const offset = Number(new URL(message.request.url).searchParams.get("offset"));
      return {
        ok: true,
        response: {
          ok: true,
          status: 200,
          text: JSON.stringify({
            results: [{
              courseId: `course-${offset}`,
              courseName: "科目",
              numUnreadMessages: 1,
            }],
            paging: {
              nextPage: `/learn/api/v1/messages/summary?offset=${offset + 100}&limit=100`,
            },
          }),
        },
      };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    const result = await fetchMessages();

    expect(result.complete).toBe(false);
    expect(result.warning).toContain("上限");
    expect(result.messages).toHaveLength(100);
    expect(new URL(result.nextPage || "").searchParams.get("offset")).toBe("10000");
    expect(sendMessage).toHaveBeenCalledTimes(100);
  });

  it("persists the verified recovery source when the budget ends", async () => {
    vi.stubGlobal("window", globalThis);
    const offsets: number[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: any) => {
          const offset = Number(new URL(message.request.url).searchParams.get("offset"));
          offsets.push(offset);
          const nextPage = offset < 99
            ? `/learn/api/v1/messages/summary?offset=${offset + 1}&limit=100`
            : "/learn/api/v1/messages/summary?offset=99&limit=100";
          return {
            ok: true,
            response: {
              ok: true,
              status: 200,
              text: JSON.stringify({
                results: [{
                  courseId: `course-${offset}`,
                  courseName: "科目",
                  numUnreadMessages: 1,
                }],
                paging: { nextPage },
              }),
            },
          };
        }),
      },
    });

    const result = await fetchMessages();

    expect(offsets).toEqual(Array.from({ length: 100 }, (_, i) => i));
    expect(result.complete).toBe(false);
    expect(result.reason).toBe("budget");
    expect(new URL(result.nextPage || "").searchParams.get("offset")).toBe("99");
    expect(result.warning).toContain("上限");
  });

  it("keeps verified pages when the refresh deadline expires", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    vi.stubGlobal("window", globalThis);
    const sendMessage = vi.fn(async () => {
      await Promise.resolve();
      vi.setSystemTime(200);
      return {
        ok: true,
        response: {
          ok: true,
          status: 200,
          text: JSON.stringify({
            results: [{ courseId: "course-0", numUnreadMessages: 1 }],
            paging: { nextPage: "/learn/api/v1/messages/summary?offset=100&limit=100" },
          }),
        },
      };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    const result = await fetchMessages(undefined, [], { deadlineAt: 100 });

    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(result.complete).toBe(false);
    expect(result.reason).toBe("budget");
    expect(result.nextPage).toContain("offset=100");
    expect(result.messages).toEqual([{
      courseId: "course-0",
      courseName: "CLE科目",
      unreadCount: 1,
    }]);
    vi.useRealTimers();
  });

  it("spends the entire budget at the saved cursor on the next run", async () => {
    vi.stubGlobal("window", globalThis);
    const offsets: number[] = [];
    let headVisits = 0;
    const sendMessage = vi.fn(async (message: any) => {
      const url = new URL(message.request.url);
      const offset = Number(url.searchParams.get("offset"));
      offsets.push(offset);
      const isHead = offset === 0;
      const courseId = isHead && headVisits++ > 0
        ? "new-head"
        : `course-${offset}`;
      return {
        ok: true,
        response: {
          ok: true,
          status: 200,
          text: JSON.stringify({
            results: [{ courseId, courseName: "科目", numUnreadMessages: 1 }],
            paging: {
              nextPage: `/learn/api/v1/messages/summary?offset=${offset + 100}&limit=100`,
            },
          }),
        },
      };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    const first = await fetchMessages();
    const second = await fetchMessages(undefined, first.messages, undefined, first.nextPage);

    expect(offsets).toEqual(Array.from({ length: 200 }, (_, i) => i * 100));
    expect(second.messages.map((message) => message.courseId)).not.toContain("new-head");
    expect(second.messages.map((message) => message.courseId)).toContain("course-800");
    expect(new URL(second.nextPage || "").searchParams.get("offset")).toBe("20000");
    expect(second.complete).toBe(false);
    expect(second.pendingCount).toBe(1);
  });

  it("finishes all nine message pages in one refresh", async () => {
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: any) => {
          const offset = Number(new URL(message.request.url).searchParams.get("offset"));
          const item = { courseId: `course-${offset}`, numUnreadMessages: 1 };
          const nextPage = offset === 800 ? "" : `/learn/api/v1/messages/summary?offset=${offset + 100}&limit=100`;
          return {
            ok: true,
            response: {
              ok: true,
              status: 200,
              text: JSON.stringify({ results: [item], paging: { nextPage } }),
            },
          };
        }),
      },
    });

    const result = await fetchMessages();
    const ids = result.messages.map((message) => message.courseId);

    expect(result.complete).toBe(true);
    expect(result.nextPage).toBeNull();
    expect(ids).toEqual([
      "course-0",
      "course-100",
      "course-200",
      "course-300",
      "course-400",
      "course-500",
      "course-600",
      "course-700",
      "course-800",
    ]);
    expect(result.messages.find((message) => message.courseId === "course-0")?.unreadCount).toBe(1);
  });

  it("resets the cursor after a complete scan", async () => {
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: any) => {
          const offset = Number(new URL(message.request.url).searchParams.get("offset"));
          return {
            ok: true,
            response: {
              ok: true,
              status: 200,
              text: JSON.stringify({
                results: [{ courseId: `course-${offset}`, numUnreadMessages: 1 }],
                paging: offset === 0
                  ? { nextPage: "/learn/api/v1/messages/summary?offset=100&limit=100" }
                  : { nextPage: "" },
              }),
            },
          };
        }),
      },
    });

    const result = await fetchMessages();

    expect(result.complete).toBe(true);
    expect(result.pendingCount).toBe(0);
    expect(result.nextPage).toBeNull();
  });

  it("does not record failure backoff for a normal budget continuation", async () => {
    const values = stubLocalStorage();
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: any) => {
          const url = new URL(message.request.url);
          if (url.pathname.includes("/users/me/courses")) {
            return {
              ok: true,
              response: {
                ok: true,
                status: 200,
                text: JSON.stringify({ results: [], paging: { nextPage: "" } }),
              },
            };
          }
          if (url.pathname.includes("/calendars/items")) {
            return {
              ok: true,
              response: {
                ok: true,
                status: 200,
                text: JSON.stringify({ results: [], paging: { nextPage: "" } }),
              },
            };
          }
          const offset = Number(url.searchParams.get("offset"));
          return {
            ok: true,
            response: {
              ok: true,
              status: 200,
              text: JSON.stringify({
                results: [{ courseId: `course-${offset}`, numUnreadMessages: 1 }],
                paging: {
                  nextPage: `/learn/api/v1/messages/summary?offset=${offset + 100}&limit=100`,
                },
              }),
            },
          };
        }),
      },
    });

    const result = await refreshCle(undefined, undefined, undefined, true);

    expect(result.messagesComplete).toBe(false);
    expect(result.messagesPendingCount).toBe(1);
    expect(result.messagesNextPage).toContain("offset=10000");
    expect(result.warnings?.some((warning) => warning.includes("次回は続き"))).toBe(true);
    expect(values.get("koan-plus-cle-messages-failure-v1")).toBeUndefined();
  });

  it("records Retry-After backoff for a rate-limited continuation", async () => {
    const values = stubLocalStorage();
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: any) => {
          const url = new URL(message.request.url);
          if (url.pathname.includes("/users/me/courses")) {
            return {
              ok: true,
              response: {
                ok: true,
                status: 200,
                text: JSON.stringify({ results: [], paging: { nextPage: "" } }),
              },
            };
          }
          if (url.pathname.includes("/calendars/items")) {
            return {
              ok: true,
              response: {
                ok: true,
                status: 200,
                text: JSON.stringify({ results: [], paging: { nextPage: "" } }),
              },
            };
          }
          const offset = Number(url.searchParams.get("offset"));
          if (offset >= 100) {
            return {
              ok: true,
              response: {
                ok: false,
                status: 429,
                retryAfter: "0.001",
                text: "",
              },
            };
          }
          return {
            ok: true,
            response: {
              ok: true,
              status: 200,
              text: JSON.stringify({
                results: [{ courseId: "course-0", numUnreadMessages: 1 }],
                paging: {
                  nextPage: "/learn/api/v1/messages/summary?offset=100&limit=100",
                },
              }),
            },
          };
        }),
      },
    });

    const result = await refreshCle(undefined, undefined, undefined, true);
    const failure = JSON.parse(values.get("koan-plus-cle-messages-failure-v1") || "{}");

    expect(result.messagesComplete).toBe(false);
    expect(result.messagesNextPage).toContain("offset=100");
    expect(result.warnings?.some((warning) => warning.includes("途中取得"))).toBe(true);
    expect(failure.nextRetryAt).toBeGreaterThan(Date.now() + 50 * 1000);
  });

  it("marks messages incomplete when the initial refresh fails", async () => {
    vi.stubGlobal("window", globalThis);
    const now = new Date().toISOString();
    const previous = {
      ...EMPTY_CLE_DATA,
      messages: [{ courseId: "cached-course", courseName: "保存済み科目", unreadCount: 2 }],
      unreadMessages: 2,
      updatedAt: now,
      coursesUpdatedAt: now,
      tasksUpdatedAt: now,
      messagesUpdatedAt: now,
      taskStatusesUpdatedAt: now,
      announcementsUpdatedAt: now,
    };
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: any) => {
          const url = new URL(message.request.url);
          if (url.pathname.includes("/messages/summary")) {
            return { ok: true, response: { ok: false, status: 400, text: "" } };
          }
          return emptyRefreshResponse();
        }),
      },
    });

    const result = await refreshCle(previous, undefined, undefined, true);

    expect(result.messages).toEqual(previous.messages);
    expect(result.messagesComplete).toBe(false);
    expect(result.messagesPendingCount).toBe(1);
    expect(result.messagesUpdatedAt).toBe(now);
    expect(isCleCacheFresh(result)).toBe(false);
    expect(result.warnings?.some((warning) => warning.includes("通信に失敗"))).toBe(true);
  });

  it("continues a complete refresh when coordination storage is unavailable", async () => {
    stubUnavailableLocalStorage();
    stubEmptyRefreshChrome();

    await expect(refreshCle(undefined, undefined, undefined, true)).resolves.toMatchObject({
      messagesComplete: true,
      messagesPendingCount: 0,
    });
  });

  it("keeps a message partial result when coordination storage is unavailable", async () => {
    stubUnavailableLocalStorage();
    stubEmptyRefreshChrome({ budgetMessages: true });

    const result = await refreshCle(undefined, undefined, undefined, true);

    expect(result.messagesComplete).toBe(false);
    expect(result.messagesPendingCount).toBe(1);
    expect(result.messagesNextPage).toContain("offset=10000");
    expect(result.warnings?.some((warning) => warning.includes("次回は続き"))).toBe(true);
  });

  it("keeps an error partial result when failure backoff cannot be persisted", async () => {
    stubUnavailableLocalStorage();
    stubEmptyRefreshChrome({ budgetMessages: true, rateLimitMessages: true });

    const result = await refreshCle(undefined, undefined, undefined, true);

    expect(result.messagesComplete).toBe(false);
    expect(result.messagesPendingCount).toBe(1);
    expect(result.messages).toEqual([{
      courseId: "course-0",
      courseName: "科目",
      unreadCount: 1,
    }]);
    expect(result.warnings?.some((warning) => warning.includes("途中取得"))).toBe(true);
  });

  it("does not release a newer owner lease after the original refresh finishes", async () => {
    const values = stubLocalStorage();
    vi.stubGlobal("window", globalThis);
    let releaseFirstRequest = () => {};
    const firstRequest = new Promise<void>((resolve) => {
      releaseFirstRequest = resolve;
    });
    let holdFirstRequest = true;
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: any) => {
          if (holdFirstRequest) {
            holdFirstRequest = false;
            await firstRequest;
          }
          return emptyRefreshResponse();
        }),
      },
    });

    const refresh = refreshCle(undefined, undefined, undefined, true);
    expect(values.get("koan-plus-cle-refresh-lease-v1")).toBeTruthy();
    values.set("koan-plus-cle-refresh-lease-v1", "new-owner");
    releaseFirstRequest();

    await refresh;

    expect(values.get("koan-plus-cle-refresh-lease-v1")).toBe("new-owner");
  });

  it("rejects an unsafe cursor without requesting it", async () => {
    vi.stubGlobal("window", globalThis);
    const requested: string[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: any) => {
          requested.push(message.request.url);
          return {
            ok: true,
            response: {
              ok: true,
              status: 200,
              text: JSON.stringify({ results: [], paging: { nextPage: "" } }),
            },
          };
        }),
      },
    });

    const result = await fetchMessages(
      undefined,
      [],
      undefined,
      "https://example.invalid/steal?offset=800&limit=100",
    );

    expect(result.warning).toContain("カーソルが不正");
    expect(result.nextPage).toBeNull();
    expect(requested).toHaveLength(1);
    expect(new URL(requested[0]).origin).toBe("https://www.cle.osaka-u.ac.jp");
  });

  it("rejects cursors with non-digit offset values", async () => {
    vi.stubGlobal("window", globalThis);
    const requested: string[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: any) => {
          requested.push(message.request.url);
          return {
            ok: true,
            response: {
              ok: true,
              status: 200,
              text: JSON.stringify({ results: [], paging: { nextPage: "" } }),
            },
          };
        }),
      },
    });

    const result = await fetchMessages(
      undefined,
      [],
      undefined,
      "https://www.cle.osaka-u.ac.jp/learn/api/v1/messages/summary?offset=12junk&limit=100",
    );

    expect(result.warning).toContain("カーソルが不正");
    expect(requested).toHaveLength(1);
    expect(new URL(requested[0]).searchParams.get("offset")).toBe("0");
  });

  it("clears old messages on a valid empty response without paging metadata", async () => {
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async () => ({
          ok: true,
          response: {
            ok: true,
            status: 200,
            text: JSON.stringify({ results: [] }),
          },
        })),
      },
    });

    const result = await fetchMessages(undefined, [{
      courseId: "old-course",
      courseName: "以前の科目",
      unreadCount: 2,
    }]);

    expect(result.complete).toBe(true);
    expect(result.nextPage).toBeNull();
    expect(result.messages).toEqual([]);
  });

  it("keeps prior tasks when the calendar response is malformed", async () => {
    vi.stubGlobal("window", globalThis);
    const previousTask: CleTask = {
      id: "old-task",
      courseId: "course-1",
      courseName: "以前の科目",
      title: "以前の課題",
      dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      status: "状態不明",
    };
    const sendMessage = vi.fn(async (message: any) => {
      const url = new URL(message.request.url);
      let payload: any = { results: [] };
      if (url.pathname.includes("/users/me/courses")) {
        payload = {
          results: [{
            courseId: "course-1",
            course: {
              id: "course-1",
              courseId: "2026-01-ABC001-科目",
              name: "科目",
            },
          }],
          paging: { nextPage: "" },
        };
      } else if (url.pathname.includes("/calendars/items")) {
        return {
          ok: true,
          response: { ok: true, status: 200, text: JSON.stringify({ unexpected: [] }) },
        };
      } else if (url.pathname.includes("/gradebook/columns")) {
        payload = { results: [], paging: { nextPage: "" } };
      }
      return {
        ok: true,
        response: { ok: true, status: 200, text: JSON.stringify(payload) },
      };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    const result = await refreshCle({
      ...EMPTY_CLE_DATA,
      courses: [],
      tasks: [previousTask],
    }, undefined, undefined, true);

    expect(result.tasks).toEqual(expect.arrayContaining([expect.objectContaining({
      id: previousTask.id,
      courseId: previousTask.courseId,
      title: previousTask.title,
    })]));
    expect(result.warnings).toContain("CLEカレンダーを取得できなかったため、以前の課題を保持しました");
    expect(sendMessage.mock.calls.some(([message]) =>
      String(message.request.url).includes("/calendars/items"),
    )).toBe(true);
  });

  it("accepts a qualified empty calendar and gradebook response as authoritative", async () => {
    vi.stubGlobal("window", globalThis);
    const previousTask: CleTask = {
      id: "old-task-qualified",
      courseId: "course-qualified",
      courseName: "科目",
      title: "古い課題",
      dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      status: "状態不明",
    };
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async (message: any) => {
          const url = new URL(message.request.url);
          let payload: any = { results: [], paging: { nextPage: "" } };
          if (url.pathname.includes("/users/me/courses")) {
            payload = {
              results: [{
                courseId: "course-qualified",
                userId: "synthetic-owner",
                course: {
                  id: "course-qualified",
                  courseId: "2026-01-ABC002-科目",
                  name: "科目",
                },
              }],
              paging: { nextPage: "" },
            };
          }
          return {
            ok: true,
            response: { ok: true, status: 200, text: JSON.stringify(payload) },
          };
        }),
      },
    });

    const result = await refreshCle({
      ...EMPTY_CLE_DATA,
      tasks: [previousTask],
    }, undefined, undefined, true);

    expect(result.tasks).toEqual([]);
    expect(result.warnings).not.toContain("CLEカレンダーが空応答だったため、以前の課題を保持しました");
  });

  it("does not turn an authentication response into a partial success", async () => {
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async () => ({
          ok: true,
          response: { ok: false, status: 401, text: "" },
        })),
      },
    });

    await expect(fetchMessages(undefined, [{
      courseId: "old-course",
      courseName: "以前の科目",
      unreadCount: 1,
    }])).rejects.toMatchObject({ kind: "authentication", status: 401 });
  });

  it("applies zero unread counts for courses seen before a partial failure", async () => {
    vi.stubGlobal("window", globalThis);
    let calls = 0;
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn(async () => {
          calls += 1;
          if (calls === 1) {
            return {
              ok: true,
              response: {
                ok: true,
                status: 200,
                text: JSON.stringify({
                  results: [{ courseId: "old-course", numUnreadMessages: 0 }],
                  paging: { nextPage: "/learn/api/v1/messages/summary?offset=100&limit=100" },
                }),
              },
            };
          }
          return {
            ok: true,
            response: { ok: false, status: 503, text: "" },
          };
        }),
      },
    });

    const result = await fetchMessages(undefined, [{
      courseId: "old-course",
      courseName: "以前の科目",
      unreadCount: 2,
    }]);

    expect(result.complete).toBe(false);
    expect(result.messages).toEqual([]);
  });
});

describe("isCleCacheFresh", () => {
  it("waits for the earliest announcement retry even without a successful timestamp", () => {
    vi.useFakeTimers();
    const now = new Date().toISOString();
    const data = { ...EMPTY_CLE_DATA, coursesUpdatedAt: now, tasksUpdatedAt: now,
      messagesUpdatedAt: now, taskStatusesUpdatedAt: now, announcementsPendingCount: 1,
      announcementCourses: { synthetic: { announcements: [], updatedAt: null, failureCount: 1, nextRetryAt: Date.now() + 90_000 } } };
    expect(isCleCacheFresh(data)).toBe(true);
    expect(isCleCacheFresh({ ...data, announcementsPendingCount: 2 })).toBe(false);
    vi.advanceTimersByTime(90_000);
    expect(isCleCacheFresh(data)).toBe(false);
  });

  it("keeps a cache stale while announcement or task-status batches remain", () => {
    const now = new Date().toISOString();
    const base = {
      ...EMPTY_CLE_DATA,
      coursesUpdatedAt: now,
      tasksUpdatedAt: now,
      messagesUpdatedAt: now,
      taskStatusesUpdatedAt: now,
      announcementsUpdatedAt: now,
    };

    expect(isCleCacheFresh({
      ...base,
      announcementsPendingCount: 1,
    })).toBe(false);
    expect(isCleCacheFresh({
      ...base,
      taskStatusPendingCount: 1,
    })).toBe(false);
    expect(isCleCacheFresh({
      ...base,
      announcementsPendingCount: 0,
      taskStatusPendingCount: 0,
    })).toBe(true);
    expect(isCleCacheFresh({
      ...base,
      announcementsUpdatedAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
      announcementsPendingCount: 0,
      taskStatusPendingCount: 0,
    })).toBe(false);
    expect(isCleCacheFresh({
      ...base,
      messagesComplete: false,
      messagesPendingCount: 1,
      announcementsPendingCount: 0,
      taskStatusPendingCount: 0,
    })).toBe(false);
  });
});

describe("material cache", () => {
  function material(id: string) {
    return {
      id,
      contentId: `${id}-content`,
      attachmentId: `${id}-attachment`,
      title: id,
      fileName: `${id}.pdf`,
      mimeType: "application/pdf",
      size: 1,
      addedAt: new Date().toISOString(),
      folderPath: [],
      downloadUrl: `https://www.cle.osaka-u.ac.jp/ultra/download/${id}`,
    };
  }

  function materialList(courseId: string, updatedAt = new Date().toISOString()) {
    return {
      courseId,
      materials: [material(`${courseId}-material`)],
      updatedAt,
      complete: true,
      warnings: [],
    };
  }

  it("returns an old list so the UI can show it while refreshing", () => {
    const values = stubLocalStorage();
    const cached = {
      courseId: "course-1",
      materials: [],
      updatedAt: new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString(),
      complete: true,
    };
    values.set("koan-plus-cle-materials-v14", JSON.stringify({ "course-1": cached }));

    expect(getCachedCourseMaterials("course-1")).toEqual(cached);
    expect(isMaterialCacheFresh(cached)).toBe(false);
  });

  it("does not force-refresh a recent partial list on every open", () => {
    const cached = {
      courseId: "course-1",
      materials: [],
      updatedAt: new Date().toISOString(),
      complete: false,
      warnings: ["資料フォルダ: 取得失敗"],
    };

    expect(isMaterialCacheFresh(cached)).toBe(true);
  });

  it("drops malformed and old course entries while retaining the course being refreshed", () => {
    const oldDate = new Date(Date.now() - MATERIALS_CACHE_MAX_AGE_MS - 1).toISOString();
    const cache = {
      malformed: { courseId: "malformed", updatedAt: "not-a-date", materials: [] },
      old: materialList("old", oldDate),
      current: materialList("current", oldDate),
      recent: materialList("recent"),
    };

    const retained = retainMaterialCache(cache, "current");

    expect(retained.malformed).toBeUndefined();
    expect(retained.old).toBeUndefined();
    expect(retained.current).toBeDefined();
    expect(retained.recent).toBeDefined();
  });

  it("keeps only the newest course lists up to the retention limit", () => {
    const cache = Object.fromEntries(Array.from(
      { length: MATERIALS_CACHE_MAX_COURSES + 3 },
      (_, index) => [
        `course-${index}`,
        materialList(`course-${index}`, new Date(Date.now() - index * 1000).toISOString()),
      ],
    ));

    const retained = retainMaterialCache(cache);

    expect(Object.keys(retained)).toHaveLength(MATERIALS_CACHE_MAX_COURSES);
    expect(retained["course-0"]).toBeDefined();
    expect(retained[`course-${MATERIALS_CACHE_MAX_COURSES + 2}`]).toBeUndefined();
  });

  it("retries a quota failure with fewer courses and exposes a warning", () => {
    const values = new Map<string, string>();
    let writes = 0;
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) || null,
      setItem: (key: string, value: string) => {
        writes += 1;
        if (writes === 1) {
          throw Object.assign(new Error("storage full"), { name: "QuotaExceededError" });
        }
        values.set(key, value);
      },
      removeItem: (key: string) => values.delete(key),
    });
    const warnings: string[] = [];
    const cache = Object.fromEntries(Array.from(
      { length: MATERIALS_CACHE_MAX_COURSES },
      (_, index) => [`course-${index}`, materialList(`course-${index}`)],
    ));

    persistMaterialCache(cache, "course-0", warnings);

    expect(writes).toBe(2);
    expect(values.has("koan-plus-cle-materials-v14")).toBe(true);
    expect(warnings.join(" ")).toContain("容量上限");
    expect(withMaterialCacheWarnings(materialList("course-0"), warnings).complete).toBe(false);
  });
});

describe("gradebookColumnsToTasks", () => {
  const course = {
    courseId: "_123_1",
    name: "テスト科目",
  };

  it("keeps content-linked gradebook items that have no due date", () => {
    const tasks = gradebookColumnsToTasks(course, [
      {
        id: "_456_1",
        name: "期限なしレポート",
        contentId: "_789_1",
        grading: {},
      },
    ]);

    expect(tasks).toEqual([
      {
        id: "_456_1",
        contentId: "_789_1",
        courseId: "_123_1",
        courseName: "テスト科目",
        title: "期限なしレポート",
        dueAt: null,
        status: "状態不明",
      },
    ]);
  });

  it("keeps dated content items outside the calendar window", () => {
    const tasks = gradebookColumnsToTasks(course, [
      {
        id: "dated",
        name: "期限あり",
        contentId: "content-1",
        grading: { due: "2026-08-01T00:00:00.000Z" },
      },
    ]);

    expect(tasks).toMatchObject([
      {
        id: "dated",
        dueAt: "2026-08-01T00:00:00.000Z",
      },
    ]);
  });

  it("keeps the possible score for displaying a posted grade", () => {
    const tasks = gradebookColumnsToTasks(course, [
      {
        id: "scored",
        name: "小テスト",
        contentId: "content-2",
        score: { possible: 20 },
        grading: {},
      },
    ]);

    expect(tasks[0]).toMatchObject({
      id: "scored",
      possibleScore: 20,
    });
  });

  it("omits overall-grade and unlinked manual columns", () => {
    const tasks = gradebookColumnsToTasks(course, [
      {
        id: "overall",
        name: "総合成績",
        contentId: "content-2",
        externalGrade: true,
        grading: {},
      },
      {
        id: "manual",
        name: "手動列",
        grading: {},
      },
    ]);

    expect(tasks).toEqual([]);
  });
});

describe("resolveActiveCleCourses", () => {
  const cleCourse = (
    courseId: string,
    displayId: string,
    name: string,
  ): CleCourse => ({
    courseId,
    displayId,
    timetableCode: displayId.match(/^\d{4}-\d{2}-(\d{6})-/)?.[1] || "",
    name,
    available: true,
  });

  it("prefers an explicit parent over a cached child even if the child is marked available", () => {
    const active = { code: "123456", title: "合成科目", year: "2026" };
    const child = cleCourse("child", "2026-01-123456-01", active.title);
    const parent = { ...cleCourse("parent", "2026-01-222222-01", "合同講義"), mergedCourses: [child] };
    for (const courses of [[child, parent], [parent, child]]) {
      expect(createCleCourseResolver(courses)(active, "detail")).toBe(parent);
      expect(resolveActiveCleCourses(courses, [active])).toEqual([parent]);
      expect(resolveActiveCleCourses(courses, [{ ...active, title: "【取消】合成科目" }])).toEqual([]);
      expect([...registeredCleIds(courses, [active])]).toEqual(["parent"]);
    }
  });

  it("omits the detail link when only inaccessible and prior-year matches exist", () => {
    const active = { code: "123456", title: "合成科目", year: "2026" };
    const resolve = createCleCourseResolver([
      { ...cleCourse("child", "2026-01-123456-01", active.title), available: false },
      cleCourse("previous", "2025-01-123456-01", active.title),
    ]);
    expect(resolve(active, "detail")).toBeUndefined();
  });

  it("limits cached communications to registered sections, including merged CLE courses", () => {
    const current = cleCourse("current", "2026-01-123456-01", "合成科目");
    const courses = [
      cleCourse("old", "2025-01-123456-01", current.name),
      cleCourse("other", "2026-01-111111-01", current.name),
      { ...current, available: false },
      { ...cleCourse("parent", "2026-01-222222-01", "合同科目"), mergedCourses: [current] },
    ];
    expect([...registeredCleIds(courses, [{ code: "123456", title: current.name, year: "2026" }])])
      .toEqual(["parent"]);
    expect(registeredCleIds(courses, []).size).toBe(0);
  });

  it("selects only the KOAN course from the matching academic year", () => {
    const resolved = resolveActiveCleCourses(
      [
        cleCourse("old", "2025-01-123456-01", "情報社会基礎"),
        cleCourse("current", "2026-01-123456-01", "情報社会基礎"),
        cleCourse("unrelated", "2026-01-999999-01", "総合英語"),
      ],
      [{ code: "123456", title: "情報社会基礎", year: "2026" }],
    );

    expect(resolved.map((course) => course.courseId)).toEqual(["current"]);
  });

  it("uses the course name for a same-year parent course", () => {
    const resolved = resolveActiveCleCourses(
      [
        cleCourse("child", "2026-01-123456-01", "【取消】情報社会基礎"),
        cleCourse("parent", "2026-01-654321-01", "情報社会基礎"),
      ].map((course) =>
        course.courseId === "child" ? { ...course, available: false } : course,
      ),
      [{ code: "123456", title: "情報社会基礎", year: "2026" }],
    );

    expect(resolved.map((course) => course.courseId)).toEqual(["parent"]);
  });

  it("keeps a same-year parent course even when it has no timetable code", () => {
    const resolved = resolveActiveCleCourses(
      [{
        courseId: "parent",
        displayId: "2026-01-PARENT-01",
        timetableCode: "",
        name: "情報社会基礎",
        available: true,
      }],
      [{ code: "123456", title: "情報社会基礎", year: "2026" }],
    );

    expect(resolved.map((course) => course.courseId)).toEqual(["parent"]);
  });
});

describe("resolveTaskStatus", () => {
  it("recognizes a posted grade even when the attempts request is unavailable", () => {
    expect(resolveTaskStatus(
      null,
      { status: "Graded", score: 20 },
      "2026-06-13T14:59:00.000Z",
    )).toBe("採点済み");
  });

  it("treats a completed scored attempt as submitted without a published grade", () => {
    expect(resolveTaskStatus(
      { results: [{ status: "Completed", score: 0 }] },
      null,
      "2026-06-13T14:59:00.000Z",
    )).toBe("提出済み");
  });

  it("keeps an ungraded attempt as submitted", () => {
    expect(resolveTaskStatus(
      { results: [{ status: "NeedsGrading" }] },
      null,
      "2026-06-13T14:59:00.000Z",
    )).toBe("提出済み");
  });

  it("keeps an unfinished attempt active alongside an older completed attempt", () => {
    expect(resolveTaskStatus(
      {
        results: [
          { status: "InProgress" },
          { status: "Completed", score: 15 },
        ],
      },
      null,
      "2026-06-13T14:59:00.000Z",
    )).toBe("一時保存");
  });
});

describe("resolveTaskStatusEvidence", () => {
  it("does not infer an overdue state from one empty response and one failure", () => {
    expect(resolveTaskStatusEvidence({
      attemptsResponse: { results: [] },
      attemptsSucceeded: true,
      dueAt: "2026-06-13T14:59:00.000Z",
      gradeResponse: null,
      gradeSucceeded: false,
    })).toMatchObject({
      status: null,
      verified: false,
    });
  });

  it("accepts positive grading evidence from only one successful endpoint", () => {
    expect(resolveTaskStatusEvidence({
      attemptsResponse: null,
      attemptsSucceeded: false,
      dueAt: "2026-06-13T14:59:00.000Z",
      gradeResponse: { status: "Graded", score: 20 },
      gradeSucceeded: true,
    })).toMatchObject({
      score: 20,
      status: "採点済み",
      verified: true,
    });
  });

  it("infers an overdue state only after both endpoints return successfully", () => {
    expect(resolveTaskStatusEvidence({
      attemptsResponse: { results: [] },
      attemptsSucceeded: true,
      dueAt: "2026-06-13T14:59:00.000Z",
      gradeResponse: {},
      gradeSucceeded: true,
    })).toMatchObject({
      status: "期限切れ",
      verified: true,
    });
  });
});

describe("selectTaskStatusTargets", () => {
  const task = (index: number, overrides: Partial<CleTask> = {}): CleTask => ({
    id: `task-${String(index).padStart(2, "0")}`,
    courseId: "course-1",
    courseName: "テスト科目",
    title: `課題${index}`,
    dueAt: null,
    status: "状態不明",
    ...overrides,
  });

  it("keeps the six-hour submitted TTL outside current registrations and the date window", () => {
    const now = Date.now();
    const old = { status: "提出済み" as const, dueAt: new Date(now - 31 * 86400000).toISOString(),
      statusUpdatedAt: new Date(now - 6 * 3600000 + 1).toISOString() };
    const options = { now, manual: true, force: false, activeCourseIds: new Set(["active"]) };
    const tasks = [task(1, old), task(2, { ...old, courseId: "active" }),
      task(3, { ...old, dueAt: new Date(now).toISOString() }), task(4, { ...old, dueAt: null })];
    expect(selectTaskStatusTargets(tasks, options).targets.map(t => t.id).sort()).toEqual(["task-02", "task-03"]);
    expect(selectTaskStatusTargets(tasks, { ...options, now: now + 1 }).targets).toHaveLength(4);
  });

  it("checks every eligible task on forced refresh", () => {
    const tasks = Array.from({ length: 15 }, (_, index) => task(index));
    const first = selectTaskStatusTargets(tasks, {
      force: true,
      cursor: 0,
      now: Date.UTC(2026, 6, 28),
    });
    const second = selectTaskStatusTargets(tasks, {
      force: true,
      cursor: first.nextCursor,
      now: Date.UTC(2026, 6, 28),
    });

    expect(first.targets).toHaveLength(15);
    expect(second.targets).toEqual(first.targets);
  });

  it("selects all stale tasks on normal refresh", () => {
    const selection = selectTaskStatusTargets(
      Array.from({ length: 10 }, (_, index) => task(index)),
      {
        force: false,
        now: Date.UTC(2026, 6, 28),
      },
    );

    expect(selection.targets).toHaveLength(10);
  });

  it("rechecks graded scores after seven days but not before", () => {
    const now = Date.UTC(2026, 6, 28);
    const selection = selectTaskStatusTargets([
      task(1, {
        status: "採点済み",
        statusUpdatedAt: new Date(now - 6 * 24 * 60 * 60 * 1000).toISOString(),
      }),
      task(2, {
        status: "採点済み",
        statusUpdatedAt: new Date(now - 8 * 24 * 60 * 60 * 1000).toISOString(),
      }),
    ], {
      force: false,
      now,
    });

    expect(selection.targets.map((item) => item.id)).toEqual(["task-02"]);
  });

  it("skips long-expired tasks while retaining recent and submitted work", () => {
    const now = Date.UTC(2026, 6, 28);
    const selection = selectTaskStatusTargets([
      task(1, {
        dueAt: new Date(now - 90 * 24 * 60 * 60 * 1000).toISOString(),
        status: "期限切れ",
      }),
      task(2, {
        dueAt: new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString(),
      }),
      task(3, {
        dueAt: new Date(now - 90 * 24 * 60 * 60 * 1000).toISOString(),
        status: "提出済み",
      }),
    ], {
      force: false,
      now,
    });

    expect(selection.targets.map((item) => item.id)).toEqual([
      "task-02",
      "task-03",
    ]);
  });
});


it("allows the post-reauthentication retry without discarding category caches", async () => {
  const values = stubLocalStorage();
  const sendMessage = stubEmptyRefreshChrome();
  values.set("koan-plus-cle-refresh-attempt-v1", String(Date.now()));
  values.set("koan-plus-cle-refresh-failure-v1", JSON.stringify({ count: 1, nextRetryAt: Date.now() + 60_000 }));
  const result = await refreshCle(EMPTY_CLE_DATA, 1, undefined, false, { bypassBackoff: true });
  expect(result.updatedAt).not.toBeNull();
  expect(sendMessage).toHaveBeenCalled();
});


describe("message terminal boundary verification", () => {
  function server(probe: "empty" | "new" | "invalid" | "error" = "empty") {
    stubLocalStorage();
    vi.stubGlobal("window", globalThis);
    const request = vi.fn(async (message: any) => {
      const url = new URL(message.request.url);
      const offset = Number(url.searchParams.get("offset"));
      const limit = Number(url.searchParams.get("limit"));
      if (offset === 2 && limit === 1 && probe === "error") {
        return { ok: true, response: { ok: false, status: 400, text: "fixture boundary unavailable" } };
      }
      const rows = offset === 0 ? [0, 1] : offset === 2 && limit === 1 && probe === "new" ? [2] : [];
      const next = offset === 0 ? 2 : rows.length ? offset + rows.length : offset;
      return { ok: true, response: { ok: true, status: 200, text: JSON.stringify({
        results: rows.map(id => ({ courseId: `course-${id}`, numUnreadMessages: 1 })),
        paging: { nextPage: `/learn/api/v1/messages/summary?offset=${next}&limit=${limit}`, offset: probe === "invalid" && limit === 1 ? 999 : offset, limit: limit === 1 ? 1 : 25 },
      }) } };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage: request } });
    return request;
  }
  it("confirms an empty self-loop using a one-item boundary query", async () => {
    const request = server();
    const result = await fetchMessages();
    expect(result.complete).toBe(true);
    expect(result.warning).toBeUndefined();
    expect(result.messages.map(item => item.courseId)).toEqual(["course-0", "course-1"]);
    expect(request.mock.calls.map(([m]) => new URL(m.request.url).searchParams.get("limit"))).toEqual(["100", "100", "1"]);
  });
  it("continues if the boundary probe discovers another course", async () => {
    server("new");
    const result = await fetchMessages();
    expect(result.complete).toBe(true);
    expect(result.messages.map(item => item.courseId)).toEqual(["course-0", "course-1", "course-2"]);
  });
  it.each(["invalid", "error"] as const)("preserves cache and cursor when boundary confirmation is %s", async (mode) => {
    server(mode);
    const result = await fetchMessages(undefined, [{ courseId: "cached", courseName: "保存済み", unreadCount: 2 }]);
    expect(result.complete).toBe(false);
    expect(result.nextPage).toContain("offset=2");
    expect(result.messages.some(item => item.courseId === "cached")).toBe(true);
  });
});

describe("CLE status lookup", () => {
  const userId = "student-fixture";
  const active = { code: "123456", title: "架空科目", year: "2026" };

  function studentRow(id: string, changes: Record<string, unknown> = {}) {
    return {
      userId,
      columnId: id,
      submissionStatus: { status: "GRADED" },
      canStudentViewGradeResults: true,
      displayGrade: { score: 0 },
      isExempt: false,
      column: { id, columnName: `課題 ${id}`, contentId: `content-${id}`, visible: true, groupContent: false, anonymousGrading: false, permanentAnonymous: false },
      lastAttempt: { id: `attempt-${id}`, userId, status: "Completed", attemptDate: "2026-12-01T10:00:00Z" },
      ...changes,
    };
  }

  function unopened(id: string) {
    return studentRow(id, {
      userId: undefined, displayGrade: undefined, canStudentViewGradeResults: undefined,
      lastAttempt: undefined, submissionStatus: { status: "UNOPENED" },
    });
  }

  function stubGrades(options: {
    courseId: string;
    ids: string[];
    messageGate?: Promise<void>;
    outline?: ReturnType<typeof cleResponse> | ((url: URL) => ReturnType<typeof cleResponse>);
    student?: ReturnType<typeof cleResponse>;
    calendar?: ReturnType<typeof cleResponse>;
    columns?: ReturnType<typeof cleResponse>;
    bulk?: ReturnType<typeof cleResponse>;
    column?: (id: string) => ReturnType<typeof cleResponse>;
    attempts?: (id: string) => ReturnType<typeof cleResponse>;
  }) {
    const paths: string[] = [];
    mockCleRequests((url) => {
      paths.push(url.pathname);
      if (options.messageGate && url.pathname.endsWith("/messages/summary")) {
        return options.messageGate.then(() => cleList([]));
      }
      if (url.pathname.endsWith("/contents/ROOT/children")) {
        expect(url.searchParams.get("@view")).toBe("Summary");
        expect(url.searchParams.get("recursive")).toBe("true");
        expect(url.searchParams.get("fields")).toBe("id,visibility,adaptiveReleaseRules,contentDetail.id,parentId");
        expect(url.searchParams.has("includeInActivityTracking")).toBe(false);
        return typeof options.outline === "function" ? options.outline(url) : options.outline ?? cleList([]);
      }
      if (url.pathname.endsWith("/users/me/courses")) {
        if (url.searchParams.get("fields") === "userId") return cleList([{ userId }]);
        expect(url.searchParams.get("fields")).toContain("childCourseId,userId");
        return cleList([{
          courseId: options.courseId, ...(options.student ? { userId } : {}),
          course: { id: options.courseId, courseId: "2026-01-123456-TEST", name: active.title },
        }]);
      }
      if (url.pathname.endsWith("/calendars/items")) {
        expect(url.searchParams.get("type")).toBe("GradebookColumn");
        expect(url.searchParams.get("since")).toMatch(/:00:00\.000Z$/);
        expect(url.searchParams.get("until")).toMatch(/:00:00\.000Z$/);
        return options.calendar ?? cleList([]);
      }
      if (url.pathname.endsWith("/announcements")) {
        expect(url.searchParams.get("includeExpired")).toBe("false");
        expect(url.searchParams.get("fields")).toBe("id,title,body,created");
        return cleList([]);
      }
      if (url.pathname.endsWith("/gradebook/columns")) {
        return options.columns ?? cleList(options.ids.map((id) => ({ id, name: `課題 ${id}`, contentId: `content-${id}` })));
      }
      if (url.pathname.endsWith("/gradebook/grades")) {
        expect(url.searchParams.get("userId")).toBe(userId);
        expect(url.searchParams.get("includeNoGradeItems")).toBe("true");
        expect(url.searchParams.get("fields")).toBe([
          "userId", "columnId", "status", "submissionStatus.status", "canStudentViewGradeResults", "isExempt", "displayGrade.score",
          "column.id", "column.columnName", "column.contentId", "column.dueDate", "column.possible", "column.visible",
          "column.groupContent", "column.anonymousGrading", "column.permanentAnonymous",
          "lastAttempt.id", "lastAttempt.userId", "lastAttempt.status", "lastAttempt.creationDate", "lastAttempt.attemptDate", "lastAttempt.modifiedDate",
        ].join(","));
        return options.student ?? cleResponse({}, 404);
      }
      if (url.pathname.endsWith("/gradebook/users/me")) {
        expect(url.searchParams.get("fields")).toBe("columnId,userId,score,displayGrade.score,exempt");
        return options.bulk ?? cleResponse({}, 404);
      }
      const [, id, operation] = url.pathname.match(/\/columns\/([^/]+)\/(attempts|users\/me)$/) || [];
      if (operation === "users/me") return options.column?.(id) ?? cleResponse({});
      if (operation === "attempts") {
        expect(url.searchParams.has("userId")).toBe(false);
        return options.attempts?.(id) ?? cleList([]);
      }
      return cleList([]);
    });
    return { paths, run: (previous?: CleData, force = true) => refreshCle(previous, 1, undefined, force, { activeCourses: [active] }) };
  }

  function stubGradebookCourses(
    courseCount: number,
    rows: (index: number) => unknown[],
    attempts = () => cleList([{ status: "InProgress" }]),
  ) {
    const memberships = Array.from({ length: courseCount }, (_, index) => ({
      courseId: `gradebook-course-${String(index).padStart(2, "0")}`,
      userId,
      course: { courseId: `2026-01-${640000 + index}-TEST`, name: `架空科目 ${index}` },
    }));
    const activeCourses = memberships.map(({ course }, index) => ({ code: String(640000 + index), title: course.name, year: "2026" }));
    const sendMessage = mockCleRequests((url) => {
      if (url.pathname.endsWith("/users/me/courses")) return cleList(memberships);
      if (url.pathname.endsWith("/gradebook/grades")) {
        expect(url.searchParams.get("userId")).toBe(userId);
        expect(url.searchParams.get("includeNoGradeItems")).toBe("true");
        expect(url.searchParams.get("expand")).toBe("lastAttempt,submissionStatus,column,canStudentViewGradeResults");
        expect(url.searchParams.get("limit")).toBe("100");
        const index = memberships.findIndex(({ courseId }) => url.pathname.includes(`/courses/${courseId}/`));
        return cleList(rows(index));
      }
      if (url.pathname.endsWith("/announcements")) {
        expect(url.searchParams.get("includeExpired")).toBe("false");
        expect(url.searchParams.get("fields")).toBe("id,title,body,created");
        return cleList([]);
      }
      if (url.pathname.endsWith("/attempts")) return attempts();
      return cleList([]);
    });
    return {
      memberships,
      paths: () => sendMessage.mock.calls.map(([message]) => new URL(message.request.url).pathname),
      run: (previous?: CleData, force = false) => refreshCle(previous, 1, undefined, force, { activeCourses }),
    };
  }

  it("discovers and verifies all 25 assignments in seven courses on the first refresh", async () => {
    stubLocalStorage();
    const firstDue = Date.now() + 60 * 60 * 1000;
    const { memberships, paths, run } = stubGradebookCourses(7, (courseIndex) => {
      const graded = studentRow(`graded-${courseIndex}`);
      const dueAt = new Date(firstDue + courseIndex * 60_000).toISOString();
      return [
        { ...graded, column: { ...graded.column, dueDate: dueAt, possible: 10 } },
        unopened(`undated-${courseIndex}-a`),
        unopened(`undated-${courseIndex}-b`),
        ...(courseIndex < 4 ? [unopened(`undated-${courseIndex}-c`)] : []),
        studentRow("total", { column: { ...studentRow("total").column, externalGrade: true } }),
        studentRow("hidden", { column: { ...studentRow("hidden").column, visible: false } }),
      ];
    });
    const result = await run();

    expect(result.tasks).toHaveLength(25);
    expect(result.tasks[0]).toMatchObject({ id: "graded-0", title: "課題 graded-0", dueAt: new Date(firstDue).toISOString(), score: 0, possibleScore: 10 });
    expect(result.tasks.filter(({ status, dueAt }) => status === "未着手" && dueAt === null)).toHaveLength(18);
    expect(result.tasks.filter(({ status }) => status === "採点済み")).toHaveLength(7);
    expect(result).toMatchObject({ taskStatusPendingCount: 0, announcementsPendingCount: 0, warnings: [] });
    expect(paths().filter((path) => path.includes("/gradebook/")).sort()).toEqual(
      memberships.map(({ courseId }) => `/learn/api/v1/courses/${courseId}/gradebook/grades`),
    );
    expect(paths().filter((path) => path.endsWith("/announcements"))).toHaveLength(7);
    expect(paths()).toHaveLength(17);
  });

  it("reuses verified rows beyond the 12-course read cap and still checks ambiguous attempts", async () => {
    stubLocalStorage();
    const { paths, run } = stubGradebookCourses(14, index => [
      studentRow("graded"), unopened("unopened"),
      ...(index === 13 ? individualRows(1) : []),
    ]);
    const result = await run();
    const reads = paths().filter(path => path.includes("/gradebook/"));
    expect(reads.filter(path => path.endsWith("/grades"))).toHaveLength(14);
    expect(reads.filter(path => !path.endsWith("/grades"))).toEqual([
      "/learn/api/public/v2/courses/gradebook-course-13/gradebook/columns/individual-0/attempts",
    ]);
    expect(result.tasks.filter(task => task.status === "採点済み" && task.score === 0)).toHaveLength(14);
    expect(result.tasks.filter(task => task.status === "未着手")).toHaveLength(14);
    expect(result.tasks.filter(task => task.status === "一時保存")).toHaveLength(1);
    expect(result.taskStatusPendingCount).toBe(0);
  });

  function individualRows(count: number) {
    return Array.from({ length: count }, (_, index) =>
      studentRow(`individual-${index}`, { displayGrade: null, submissionStatus: { status: "NO_STATUS" } }));
  }

  it("checks all historical assignments for enrolled courses and reuses them on open", async () => {
    const dueDate = new Date(Date.now() - 60 * 86400000).toISOString();
    const { paths, run } = stubGradebookCourses(2, () =>
      [studentRow("graded"), unopened("missed"), ...individualRows(19)].map(row =>
        ({ ...row, column: { ...row.column, dueDate } })));
    const result = await run();
    expect(result.tasks.find(task => task.id === "graded")).toMatchObject({ status: "採点済み", score: 0 });
    expect(result.tasks.find(task => task.id === "missed")?.status).toBe("期限切れ");
    expect(result.tasks.filter(task => task.status === "一時保存")).toHaveLength(38);
    const getTab = vi.fn(async () => 1);
    expect(await refreshCourseTaskStatuses(result,
      { code: "640000", title: "架空科目 0", year: "2026" }, getTab, new AbortController().signal)).toBeUndefined();
    expect(getTab).not.toHaveBeenCalled();
    expect(new Set(paths().filter(path => path.endsWith("/attempts"))).size).toBe(38);
  });

  it("stops on account changes and when the task tab closes", async () => {
    const { paths, run } = stubGradebookCourses(1, () => individualRows(1).map(row => ({
      ...row, column: { ...row.column, dueDate: new Date(Date.now() - 60 * 86400000).toISOString() },
    })));
    const data = await run();
    data.tasks[0].status = "状態不明";
    delete data.tasks[0].statusUpdatedAt;
    const registration = { code: "640000", title: "架空科目 0", year: "2026" };
    const controller = new AbortController();
    const requests = paths().length;
    await expect(refreshCourseTaskStatuses(data, registration, async () => {
      controller.abort();
      return 1;
    }, controller.signal)).rejects.toThrow();
    expect(paths()).toHaveLength(requests);
    const switched = mockCleRequests(() => cleList([{ userId: "other-owner" }]));
    await expect(refreshCourseTaskStatuses(data, registration, async () => 1, new AbortController().signal))
      .rejects.toThrow("利用者");
    expect(switched).toHaveBeenCalledTimes(1);
  });

  it("shares the CLE lease and applies the dashboard brake to explicit course retries", async () => {
    const storage = stubLocalStorage();
    const { run } = stubGradebookCourses(1, () => individualRows(1));
    const data = await run();
    data.tasks[0].status = "状態不明";
    delete data.tasks[0].statusUpdatedAt;
    const registration = { code: "640000", title: "架空科目 0", year: "2026" };
    const open = (getTab: () => Promise<number>, manual = false) =>
      refreshCourseTaskStatuses(data, registration, getTab, new AbortController().signal, manual);
    await expect(open(async () => {
      await expect(refreshCle(data)).rejects.toThrow("別の画面");
      throw new Error("synthetic offline");
    })).rejects.toThrow("synthetic offline");
    expect(storage.has("koan-plus-cle-refresh-lease-v1")).toBe(false);
    const key = "koan-plus-sync-state-v1";
    expect(storage.has(key)).toBe(false);
    storage.set(key, JSON.stringify({ dashboard: { manualRuns: Array(9).fill(Date.now()) } }));
    const getTab = vi.fn(async () => { throw new Error("synthetic offline"); });
    await expect(open(getTab, true)).rejects.toThrow("synthetic offline");
    expect(await open(getTab, true)).toBeUndefined();
    expect(getTab).toHaveBeenCalledOnce();
    expect(storage.has("koan-plus-cle-refresh-lease-v1")).toBe(false);
  });

  it.each(["course", "manual", "dashboard", "incomplete"])("rechecks a past submission with %s grade data", async mode => {
    stubLocalStorage();
    const row = studentRow("past");
    const dueDate = new Date(Date.now() - 60 * 86400000).toISOString();
    let published = false;
    const { run, paths } = stubGradebookCourses(1, () => [{
      ...row, column: { ...row.column, dueDate },
      canStudentViewGradeResults: published,
      displayGrade: mode === "incomplete" ? undefined : row.displayGrade,
    }], () => cleList([{ status: "Completed" }]));
    const data = await run();
    expect(data.tasks[0]).toMatchObject({ status: "提出済み", statusSource: "attempt" });
    published = true;
    const open = (manual = false) => refreshCourseTaskStatuses(data,
      { code: "640000", title: "架空科目 0", year: "2026" }, async () => 1, new AbortController().signal, manual);
    const before = paths().length;
    expect(await open()).toBeUndefined();
    expect(paths()).toHaveLength(before);
    if (mode === "course") data.tasks[0].statusUpdatedAt = new Date(Date.now() - 31 * 60000).toISOString();
    const updated = mode === "dashboard" || mode === "incomplete"
      ? await run({ ...data, tasksUpdatedAt: new Date(0).toISOString() })
      : (await open(mode === "manual"))?.data;
    if (mode === "incomplete") expect(updated?.tasks[0]).toEqual(data.tasks[0]);
    else expect(updated?.tasks[0]).toMatchObject({ status: "採点済み", score: 0, statusSource: "published-grade" });
    expect(paths().slice(before).filter(path => path.includes("/gradebook/"))).toEqual([
      "/learn/api/v1/courses/gradebook-course-00/gradebook/grades",
    ]);
  });

  it("respects the retry window for inaccessible history", async () => {
    const { paths, run } = stubGradebookCourses(1, () => individualRows(1).map(row => ({
      ...row, column: { ...row.column, dueDate: new Date(Date.now() - 60 * 86400000).toISOString() },
    })), () => cleResponse({}, 403));
    const open = (data: CleData) => refreshCourseTaskStatuses(data,
      { code: "640000", title: "架空科目 0", year: "2026" }, async () => 1, new AbortController().signal);
    const data = await run();
    expect(data.tasks[0]).toMatchObject({ status: "状態不明", statusReadIssue: "permission" });
    expect(await open(data)).toBeUndefined();
    expect(paths().filter(path => path.endsWith("/attempts"))).toHaveLength(1);
    const retry = await refreshCourseTaskStatuses(data,
      { code: "640000", title: "架空科目 0", year: "2026" }, async () => 1, new AbortController().signal, true);
    expect(retry?.failed).toBe(true);
    expect(paths().filter(path => path.endsWith("/attempts"))).toHaveLength(2);
  });

  it("checks status and release bounds outside the window only for confirmed registrations", async () => {
    stubLocalStorage();
    const { memberships, paths, run } = stubGradebookCourses(15, index => {
      const row = unopened("outside");
      const dueDate = new Date(Date.now() + (index % 2 ? 45 : -60) * 86400000).toISOString();
      return [{ ...row, column: { ...row.column, dueDate } }];
    });
    // A past course with the same timetable code must not expand the date window.
    memberships[14].course.courseId = "2025-01-640014-TEST";
    const first = await run();
    expect(paths().filter(path => path.endsWith("/contents/ROOT/children"))).toHaveLength(14);
    const confirmed = first.tasks.filter(task => task.courseId !== memberships[14].courseId);
    expect(confirmed).toHaveLength(14);
    expect(confirmed.every(task => task.statusUpdatedAt && task.release?.checkedAt)).toBe(true);
    expect(paths().some(path => path.includes("/gradebook-course-14/"))).toBe(false);
    expect(first.taskStatusActiveCourseIds?.slice().sort()).toEqual(confirmed.map(task => task.courseId).sort());
    const pending = { ...first, taskStatusPendingCount: 1, tasks: [{ ...confirmed[0],
      statusUpdatedAt: undefined, statusNextRetryAt: Date.now() + 60_000, release: undefined }] };
    expect(isCleCacheFresh(pending)).toBe(true);
    expect(isCleCacheFresh({ ...pending, tasks: [{ ...pending.tasks[0], statusNextRetryAt: 0 }] })).toBe(false);
    const past = { ...confirmed[0], courseId: memberships[14].courseId, statusUpdatedAt: undefined, release: undefined };
    const cached = await run({ ...first, tasks: [...first.tasks, past] });
    expect(cached.tasks.find(task => task.courseId === past.courseId)).toEqual(past);
    expect(paths().some(path => path.includes("/gradebook-course-14/"))).toBe(false);
  });

  it("does not schedule further attempts after a server limit", async () => {
    stubLocalStorage();
    const { paths, run } = stubGradebookCourses(1, () => individualRows(36), () => cleResponse({}, 429));
    const data = await run();
    const count = paths().filter(path => path.endsWith("/attempts")).length;
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThanOrEqual(8);
    expect(data.taskStatusPendingCount).toBe(36);
  });

  it("does not displace current work with historical checks", async () => {
    stubLocalStorage();
    const dueDate = new Date(Date.now() - 60 * 86400000).toISOString();
    const { paths, run } = stubGradebookCourses(1, () => individualRows(13).map((row, i) =>
      i ? row : { ...row, column: { ...row.column, dueDate } }));
    const result = await run();
    expect(result.tasks.find(task => task.id === "individual-0")?.status).toBe("一時保存");
    expect(paths().filter(path => path.endsWith("/attempts"))).toHaveLength(13);
    expect(result.taskStatusPendingCount).toBe(0);
  });

  it("finishes the five remaining attempts on first load without repeating the first six", async () => {
    stubLocalStorage();
    const { paths, run } = stubGradebookCourses(1, () => individualRows(11));
    const result = await run();
    expect(result).toMatchObject({ taskStatusPendingCount: 0, warnings: [] });
    expect(result.tasks.filter(task => task.status === "一時保存")).toHaveLength(11);
    const attempts = paths().filter(path => path.endsWith("/attempts"));
    expect(attempts).toHaveLength(11);
    expect(new Set(attempts).size).toBe(11);
    expect(paths().filter(path => path.endsWith("/gradebook/grades"))).toHaveLength(1);
    expect(isCleCacheFresh(result)).toBe(true);
  });

  it("continues independent checks after an ambiguous submission", async () => {
    stubLocalStorage();
    let calls = 0;
    const { run } = stubGradebookCourses(1, () => individualRows(11), () =>
      ++calls === 1 ? cleResponse({}) : cleList([{ status: "InProgress" }]));
    const result = await run();
    expect(calls).toBe(11);
    expect(result.taskStatusPendingCount).toBe(1);
    expect(result.warnings).toContain("課題状態: 1件の取得に失敗しました");
  });

  it("verifies all seventeen assignments once and reuses the fresh results", async () => {
    const storage = stubLocalStorage();
    const { paths, run } = stubGradebookCourses(1, () => individualRows(17));
    const first = await run();
    expect(first.taskStatusPendingCount).toBe(0);
    expect(isCleCacheFresh(first)).toBe(true);
    storage.delete("koan-plus-cle-refresh-attempt-v1");
    const next = await run(first);
    expect(next).toMatchObject({ taskStatusPendingCount: 0, warnings: [] });
    const attempts = paths().filter(path => path.endsWith("/attempts"));
    expect(attempts).toHaveLength(17);
    expect(new Set(attempts).size).toBe(17);
  });

  it("does not read the remaining attempts under a different account", async () => {
    const storage = stubLocalStorage();
    const { memberships, paths, run } = stubGradebookCourses(1, () => individualRows(13));
    const first = await run();
    first.taskStatusPendingCount = 1;
    delete first.tasks[0].statusUpdatedAt;
    memberships[0].userId = "synthetic-other-account";
    storage.delete("koan-plus-cle-refresh-attempt-v1");
    const start = paths().length;
    const next = await run(first);
    expect(paths().slice(start)).toEqual(["/learn/api/public/v1/users/me/courses"]);
    expect(next.tasks).toEqual(first.tasks);
    expect(next.taskStatusPendingCount).toBe(1);
    expect(next.warnings?.join()).toContain("利用者");
  });

  it.each([false, true])("checks all individual attempts when force is %s", async force => {
    const limit = 15;
    stubLocalStorage();
    const { paths, run } = stubGradebookCourses(3, (courseIndex) => [
      studentRow(`graded-${courseIndex}`),
      unopened(`unopened-${courseIndex}`),
      ...Array.from({ length: 5 }, (_, index) => {
        const row = studentRow(`fallback-${courseIndex}-${index}`);
        return {
          ...row,
          displayGrade: null,
          submissionStatus: { status: index % 2 ? "NO_STATUS" : "NEEDS_GRADING" },
          column: { ...row.column, groupContent: index === 0 },
        };
      }),
    ]);
    const result = await run({ ...EMPTY_CLE_DATA, tasksUpdatedAt: new Date(0).toISOString() }, force);
    const attemptPaths = (reads: string[]) => reads.filter((path) => path.endsWith("/attempts"));
    const firstReads = paths();
    const firstAttempts = attemptPaths(firstReads);

    expect(result.taskStatusPendingCount).toBe(15 - limit);
    expect(result.tasks.filter(({ status }) => status === "一時保存")).toHaveLength(limit);
    expect(result.tasks.filter(({ status }) => status === "採点済み")).toHaveLength(3);
    expect(result.tasks.filter(({ status }) => status === "未着手")).toHaveLength(3);
    expect(firstReads.filter((path) => path.endsWith("/gradebook/grades"))).toHaveLength(3);
    expect(firstReads.filter((path) => path.includes("/gradebook/") && !path.endsWith("/gradebook/grades"))).toEqual(firstAttempts);
    expect(firstAttempts).toHaveLength(limit);

    if (force) {
      expect(result.taskStatusCursor).toBe(0);
      const next = await run(result, true);
      const nextAttempts = attemptPaths(paths().slice(firstReads.length));
      expect(nextAttempts).toHaveLength(15);
      expect(new Set([...firstAttempts, ...nextAttempts]).size).toBe(15);
      expect(next.taskStatusCursor).toBe(0);
    }
  });

  it("fetches all fourteen course announcements and reuses their cache", async () => {
    stubLocalStorage();
    const { paths, run } = stubGradebookCourses(14, () => []);
    const first = await run();
    const firstReads = paths();
    const announcementPaths = (reads: string[]) => reads.filter((path) => path.endsWith("/announcements"));
    expect(first.announcementsPendingCount).toBe(0);
    expect(announcementPaths(firstReads)).toHaveLength(14);

    const next = await run(first, true);
    expect(next.announcementsPendingCount).toBe(0);
    const remaining = announcementPaths(paths().slice(firstReads.length));
    expect(remaining).toHaveLength(0);
    expect(new Set([...announcementPaths(firstReads), ...remaining]).size).toBe(14);
  });

  it("uses one student gradebook GET for verified graded and unopened tasks", async () => {
    stubLocalStorage();
    const { paths, run } = stubGrades({
      courseId: "student-shortcut-course", ids: ["graded", "unopened"],
      student: cleList([studentRow("graded"), unopened("unopened")]),
    });
    const result = await run();
    expect(result.tasks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "graded", status: "採点済み", score: 0, dueAt: null }),
      expect.objectContaining({ id: "unopened", status: "未着手", dueAt: null }),
    ]));
    expect(result.courses[0].userId).toBe(userId);
    expect(paths.filter((path) => path.includes("/gradebook/"))).toEqual([
      "/learn/api/v1/courses/student-shortcut-course/gradebook/grades",
    ]);
  });

  it.each([
    ["UNOPENED", "未着手"],
    ["NO_STATUS", "一時保存"],
  ])("accepts %s with an omitted user and null grade, and skips an untitled column", async (state, status) => {
    stubLocalStorage();
    const courseId = `student-synthesized-${state}`;
    const changes = { userId: undefined, displayGrade: null, lastAttempt: null, submissionStatus: { status: state } };
    const untitled = studentRow("untitled", changes);
    const { paths, run } = stubGrades({
      courseId, ids: ["fallback-column"],
      student: cleList([
        studentRow("titled", changes),
        { ...untitled, column: { ...untitled.column, columnName: "" } },
      ]),
      attempts: () => cleList([{ status: "InProgress" }]),
    });
    const result = await run();

    expect(result.tasks).toEqual([expect.objectContaining({ id: "titled", status })]);
    expect(paths.filter((path) => path.includes("/gradebook/"))).toEqual([
      `/learn/api/v1/courses/${courseId}/gradebook/grades`,
      ...(state === "NO_STATUS" ? [`/learn/api/public/v2/courses/${courseId}/gradebook/columns/titled/attempts`] : []),
    ]);
  });

  it("keeps visible scores and ignores hidden scores without a public list", async () => {
    stubLocalStorage();
    const { paths, run } = stubGrades({
      courseId: "student-withheld-course", ids: ["withheld", "other"],
      student: cleList([studentRow("withheld", { canStudentViewGradeResults: false, displayGrade: { score: 99 } }), studentRow("other")]),
      bulk: cleList([{ columnId: "withheld", userId, score: null }, { columnId: "other", userId, score: 8 }]),
      attempts: () => cleList([{ status: "Completed" }]),
    });
    const result = await run();
    expect(result.tasks.find((task) => task.id === "withheld")).toMatchObject({ status: "提出済み", statusSource: "attempt" });
    expect(result.tasks.find((task) => task.id === "withheld")?.score).toBeUndefined();
    expect(result.tasks.find((task) => task.id === "other")?.score).toBe(0);
    expect(paths.some((path) => path.endsWith("/gradebook/users/me"))).toBe(false);
    expect(paths.filter((path) => path.endsWith("/attempts"))).toEqual([
      "/learn/api/public/v2/courses/student-withheld-course/gradebook/columns/withheld/attempts",
    ]);
  });

  it("accepts an explicit null score as no grade for a verified unopened row", async () => {
    stubLocalStorage();
    const { paths, run } = stubGrades({
      courseId: "explicit-null-grade-course", ids: ["unopened"],
      student: cleList([studentRow("unopened", {
        submissionStatus: { status: "UNOPENED" }, lastAttempt: null,
        canStudentViewGradeResults: true, displayGrade: { score: null },
      })]),
    });
    const result = await run();
    expect(result.tasks[0].status).toBe("未着手");
    expect(paths.some((path) => /\/columns\/unopened\//.test(path))).toBe(false);
  });

  it.each([null, { score: null }])("checks public grades when an unopened row has no visibility permission (%j)", async (displayGrade) => {
    stubLocalStorage();
    const { paths, run } = stubGrades({
      courseId: "private-null-grade-course", ids: ["unopened"],
      student: cleList([studentRow("unopened", {
        submissionStatus: { status: "UNOPENED" }, lastAttempt: null,
        canStudentViewGradeResults: undefined, displayGrade,
      })]),
      column: () => cleResponse({ score: 4 }),
      attempts: () => cleList([{ status: "Completed" }]),
    });
    const result = await run();
    expect(result.tasks[0]).toMatchObject({ status: "採点済み", score: 4 });
    expect(paths.filter((path) => path.includes("/gradebook/"))).toEqual([
      "/learn/api/v1/courses/private-null-grade-course/gradebook/grades",
      "/learn/api/public/v2/courses/private-null-grade-course/gradebook/columns/unopened/users/me",
      "/learn/api/public/v2/courses/private-null-grade-course/gradebook/columns/unopened/attempts",
    ]);
  });

  it.each([1, 3])("accepts %i synthetic unopened rows without a public grade list", async count => {
    const ids = Array.from({ length: count }, (_, i) => `empty-${i}`);
    const { paths, run } = stubGrades({
      courseId: "student-synthetic-course", ids, student: cleList(ids.map(unopened)),
    });
    const result = await run();
    expect(result.tasks.map(task => task.status)).toEqual(Array(count).fill("未着手"));
    expect(paths.filter(path => path.includes("/gradebook/"))).toEqual([
      "/learn/api/v1/courses/student-synthetic-course/gradebook/grades",
    ]);
  });

  it("uses the public course list for missing calendar columns while keeping covered v1 scores", async () => {
    const courseId = "missing-column";
    const { paths, run } = stubGrades({
      courseId, ids: [], student: cleList([studentRow("known")]),
      calendar: cleList([{ id: "missing", type: "GradebookColumn", calendarId: courseId,
        title: "合成課題", end: new Date(Date.now() + 3600000).toISOString() }]),
      bulk: cleList([{ columnId: "missing", userId, score: 5 }, { columnId: "known", userId, score: 8 }]),
      attempts: () => cleList([{ status: "Completed" }]),
    });
    const result = await run();
    expect(result.tasks.find(task => task.id === "known")?.score).toBe(0);
    expect(result.tasks.find(task => task.id === "missing")?.score).toBe(5);
    expect(paths.filter(path => path.endsWith("/gradebook/users/me"))).toHaveLength(1);
    expect(paths.some(path => path.includes("/columns/known/"))).toBe(false);
  });

  it("keeps current drafts pending despite submission or grade signals", async () => {
    const rows = [
      ["DRAFT_SAVED_STUDENT", "NEEDS_GRADING"],
      ["DRAFT_SAVED_STUDENT", "COMPLETED", "NEEDS_GRADING"],
      ["SUBMITTED", "IN_PROGRESS"],
      ["SUBMITTED", "IN_PROGRESS_AGAIN"],
      ["DRAFT", "COMPLETED", "NEEDS_GRADING"],
      ["GRADED", "InProgress"],
      ["SUBMITTED", "COMPLETED", "IN_PROGRESS"],
    ].map(([state, attempt, status], i) => studentRow(String(i), {
      status, submissionStatus: { status: state }, lastAttempt: { status: attempt, userId },
    }));
    const { paths, run } = stubGrades({ courseId: "conflicting-drafts", ids: [], student: cleList(rows) });
    const result = await run();
    expect(result.tasks.map(task => task.status)).toEqual(rows.map(() => "一時保存"));
    expect(result.tasks.every(task => task.score === undefined)).toBe(true);
    expect(paths.filter(path => path.includes("/gradebook/"))).toHaveLength(1);
  });

  it("verifies submission summaries against actual attempts and keeps explicit drafts pending", async () => {
    const rows = [
      ["SUBMITTED", "COMPLETED"], ["NO_STATUS", "NEEDS_GRADING"],
      ["NO_STATUS", "", "NEEDS_GRADING"], ["DRAFT_SAVED_STUDENT", ""], ["NO_STATUS", "IN_PROGRESS"],
    ].map(([state, attempt, status], i) => studentRow(String(i), {
      status, submissionStatus: { status: state }, lastAttempt: { status: attempt, userId },
      canStudentViewGradeResults: false, displayGrade: { score: 99 },
    }));
    const { paths, run } = stubGrades({
      courseId: "submission", ids: [], student: cleList(rows),
      attempts: id => cleList([{ status: ["InProgressAgain", "NeedsGrading", "InProgress"][Number(id)] }]),
    });
    const result = await run();
    expect(result.tasks.map(task => task.status)).toEqual(["一時保存", "提出済み", "一時保存", "一時保存", "一時保存"]);
    expect(result.tasks.every(task => task.score === undefined)).toBe(true);
    expect(paths.filter(path => path.endsWith("/attempts"))).toHaveLength(3);
  });

  it.each([
    ["unopened-pending", { submissionStatus: { status: "UNOPENED" }, lastAttempt: null, status: "NEEDS_GRADING" }],
    ["unattempted-submission", { submissionStatus: { status: "SUBMITTED" }, lastAttempt: { userId, status: "NOT_ATTEMPTED" } }],
    ["submitted", { submissionStatus: { status: "NEEDS_GRADING" } }],
    ["unknown", { submissionStatus: { status: "FUTURE_STATE" } }],
    ["group", { groupContent: true }],
    ["anonymous", { anonymousGrading: true }],
    ["permanent", { permanentAnonymous: true }],
    ["exempt", { isExempt: true }],
    ["exempt-submitted", { isExempt: true, submissionStatus: { status: "SUBMITTED" } }],
    ["graded-resubmission", { lastAttempt: { status: "NEEDS_GRADING", userId } }],
    ["foreign", { lastAttempt: { id: "attempt-fixture", userId: "other-fixture", status: "Completed", attemptDate: "2026-12-01" } }],
    ["invalid-time", { lastAttempt: { id: "attempt-fixture", userId, status: "Completed", attemptDate: "invalid" } }],
  ])("reads full attempts for %s even when the grade projection is usable", async (id, changes) => {
    stubLocalStorage();
    const base = studentRow(id);
    const column = { ...base.column, ...Object.fromEntries(Object.entries(changes).filter(([key]) => key in base.column)) };
    const { paths, run } = stubGrades({
      courseId: `student-${id}-course`, ids: [id],
      student: cleList([studentRow(id, { ...changes, column, displayGrade: null })]),
      attempts: () => cleList([{ status: "InProgress" }]),
    });
    const result = await run();
    expect(result.tasks[0].status).toBe("一時保存");
    expect(paths.some((path) => path.endsWith(`/columns/${id}/attempts`))).toBe(true);
    expect(paths.some((path) => path.endsWith(`/columns/${id}/users/me`))).toBe(false);
  });

  it.each([403, 404])("uses the public list and skips the student endpoint for six hours after HTTP %i", async (status) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
    stubLocalStorage();
    const { paths, run } = stubGrades({
      courseId: `student-unsupported-${status}`, ids: ["a", "b"], student: cleResponse({}, status),
      bulk: cleList([{ columnId: "a", userId, score: null, status: "Graded" }, { columnId: "b", userId, score: null }]),
      attempts: () => cleList([{ status: "InProgress" }]),
    });
    const result = await run();
    expect(result.tasks.map((task) => task.status)).toEqual(["一時保存", "一時保存"]);
    const studentReads = () => paths.filter((path) => path.endsWith("/gradebook/grades"));
    expect(studentReads()).toHaveLength(1);
    expect(paths.filter((path) => path.endsWith("/gradebook/columns"))).toHaveLength(1);
    const expires = Date.now() + 6 * 60 * 60 * 1000;
    vi.setSystemTime(expires - 1);
    await run(result);
    expect(studentReads()).toHaveLength(1);
    vi.setSystemTime(expires);
    await run(result);
    expect(studentReads()).toHaveLength(2);
    expect(paths.filter((path) => path.endsWith("/gradebook/users/me"))).toHaveLength(3);
    expect(paths.filter((path) => /\/columns\/.*\/users\/me$/.test(path))).toHaveLength(0);
  });

  it.each(["missing userId", "invalid student row"])("discovers tasks from public columns with %s", async (reason) => {
    stubLocalStorage();
    const { paths, run } = stubGrades({
      courseId: `public-columns-${reason.split(" ")[0]}`, ids: ["public-undated"],
      student: reason === "invalid student row"
        ? cleList([studentRow("private-task", { userId: "different-student-fixture" })]) : undefined,
    });
    const result = await run();
    expect(result.tasks).toEqual([expect.objectContaining({ id: "public-undated", dueAt: null, status: "未着手" })]);
    expect(paths.filter((path) => path.endsWith("/gradebook/grades"))).toHaveLength(reason === "missing userId" ? 0 : 1);
    expect(paths.filter((path) => path.endsWith("/gradebook/columns"))).toHaveLength(1);
  });

  it("keeps cached undated tasks when student pagination is partial and public discovery fails", async () => {
    stubLocalStorage();
    const courseId = "partial-gradebook-course";
    const { paths, run } = stubGrades({
      courseId, ids: [], columns: cleResponse({}, 404),
      student: cleResponse({
        results: [studentRow("partial-row")],
        paging: { nextPage: `/learn/api/v1/courses/${courseId}/gradebook/grades?offset=100` },
      }),
    });
    const cached: CleTask = {
      id: "cached-task", courseId, courseName: active.title, title: "保存済みの架空課題",
      dueAt: null, status: "採点済み", score: 7, statusUpdatedAt: new Date().toISOString(),
    };
    const result = await run({ ...EMPTY_CLE_DATA, tasks: [cached] }, false);

    expect(result.tasks).toEqual([cached]);
    expect(result.tasksUpdatedAt).toBeNull();
    expect(result.warnings).toContain("課題を取得できない科目が1件あります");
    expect(paths.filter((path) => path.endsWith("/gradebook/grades"))).toHaveLength(2);
    expect(paths.filter((path) => path.endsWith("/gradebook/columns"))).toHaveLength(1);
  });

  it("falls back per column and remembers forbidden public bulk grades", async () => {
    stubLocalStorage();
    const { paths, run } = stubGrades({
      courseId: "unavailable-bulk-course", ids: ["a", "b"], bulk: cleResponse({}, 404),
    });
    const first = await run();
    const second = await run(first);
    expect(second.tasks.map((task) => task.status)).toEqual(["未着手", "未着手"]);
    expect(paths.filter((path) => path.endsWith("/gradebook/users/me"))).toHaveLength(1);
    expect(paths.filter((path) => /\/columns\/.*\/users\/me$/.test(path))).toHaveLength(4);
    expect(paths.filter((path) => path.endsWith("/attempts"))).toHaveLength(4);
  });

  it("reads release windows while messages are pending", async () => {
    stubLocalStorage();
    let release!: () => void;
    const messageGate = new Promise<void>(resolve => { release = resolve; });
    const row = unopened("fixture");
    const { paths, run } = stubGrades({
      courseId: "parallel-release", ids: ["fixture"], messageGate,
      student: cleList([{ ...row, column: { ...row.column, dueDate: new Date(Date.now() + 86400000).toISOString() } }]),
    });
    const pending = run();
    try {
      await vi.waitFor(() => {
        expect(paths.some(path => path.endsWith("/messages/summary"))).toBe(true);
        expect(paths.some(path => path.endsWith("/contents/ROOT/children"))).toBe(true);
      });
    } finally {
      release();
      await pending;
    }
  });

  it("reuses stored crawl metadata without reading storage when all lists are fresh", async () => {
    stubLocalStorage();
    const reads = vi.spyOn(localStorage, "getItem");
    const now = new Date().toISOString();
    const partial = { version: 1 as const, nextUrl: "next", headUrl: "first", head: "", boundaryUrl: "", boundary: "",
      rows: [], visited: [], signatures: [], stable: true, complete: false };
    const previous = { ...EMPTY_CLE_DATA, listCrawls: { fixture: partial }, listCrawlHistory: { fixture: [partial] }, coursesUpdatedAt: now,
      tasksUpdatedAt: now, taskStatusesUpdatedAt: now, messagesUpdatedAt: now, announcementsUpdatedAt: now };
    const result = await refreshCle(previous);
    expect(reads).not.toHaveBeenCalledWith(CLE_CACHE_KEY);
    expect(result.listCrawls).toEqual(previous.listCrawls);
    expect(result.listCrawlHistory).toEqual(previous.listCrawlHistory);
  });

  it("joins root and nested release windows in one course read and reuses them across refreshes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
    stubLocalStorage();
    const start = "2026-12-02T12:00:00Z";
    const end = "2026-12-03T12:00:00Z";
    const { paths, run } = stubGrades({
      courseId: "release-course", ids: ["early", "closed", "open"],
      student: cleList(["early", "closed", "open"].map(id => {
        const row = unopened(id);
        return { ...row, column: { ...row.column, dueDate: end } };
      })),
      outline: cleList([
        { id: "content-closed", visibility: "PARTIALLY_VISIBLE", adaptiveReleaseRules: {
          rules: [{ criteria: [{ type: "Date_Range", end: "2026-11-01T12:00:00Z" }] }],
        } },
        { id: "folder", parentId: "root", visibility: "VISIBLE" },
        { id: "subfolder", parentId: "folder", visibility: "VISIBLE" },
        { id: "content-early", parentId: "subfolder", contentDetail: { id: "other-id" }, visibility: "PARTIALLY_VISIBLE", adaptiveReleaseRules: {
          rules: [{ criteria: [{ type: "Date_Range", start, end, negate: false }] }],
        } },
      ]),
    });
    const first = await run();
    const early = first.tasks.find(t => t.id === "early")!;
    expect(taskStatus(early)).toBe("公開前");
    expect(taskStatus(early, Date.parse(start))).toBe("未着手");
    expect(taskStatus(early, Date.parse(end))).toBe("受付終了");
    expect(taskStatus(first.tasks.find(t => t.id === "closed")!)).toBe("受付終了");
    expect(taskStatus(first.tasks.find(t => t.id === "open")!)).toBe("未着手");
    vi.setSystemTime(Date.now() + 15 * 60_000);
    const second = await run(first, false);
    expect(second.tasks.find(t => t.id === "early")?.release).toEqual(early.release);
    expect(paths.filter(path => path.includes("/contents/"))).toEqual(["/learn/api/v1/courses/release-course/contents/ROOT/children"]);
    await run(second);
    expect(paths.filter(path => path.endsWith("/ROOT/children"))).toHaveLength(2);
  });

  it("keeps the recursive projection on the next page without reading folders individually", async () => {
    stubLocalStorage();
    const start = new Date(Date.now() + 3600_000).toISOString();
    const { paths, run } = stubGrades({
      courseId: "paged-release", ids: ["nested"],
      attempts: () => cleResponse({}, 403),
      outline: url => url.searchParams.get("offset") === "100"
        ? cleList([{ id: "content-nested", parentId: "folder-99", visibility: "PARTIALLY_VISIBLE",
          adaptiveReleaseRules: { rules: [{ criteria: [{ type: "Date_Range", start }] }] } }])
        : cleResponse({
          results: Array.from({ length: 100 }, (_, index) => ({ id: `folder-${index}`, visibility: "VISIBLE" })),
          paging: { nextPage: "?offset=100" },
        }),
    });
    const data = await run();
    expect(taskStatus(data.tasks[0])).toBe("公開前");
    expect(data.tasks[0].release?.start).toBe(Date.parse(start));
    expect(paths.filter(path => path.includes("/contents/"))).toHaveLength(2);
  });

  it("keeps submission evidence and handles non-date conditions on the public gradebook path", async () => {
    stubLocalStorage();
    const { run } = stubGrades({
      courseId: "release-public", ids: ["restricted", "submitted"],
      attempts: id => id === "submitted" ? cleList([{ status: "NeedsGrading" }]) : cleResponse({}, 404),
      outline: cleList(["restricted", "submitted"].map(id => ({
        id: "content-" + id, visibility: "PARTIALLY_VISIBLE",
        adaptiveReleaseRules: { rules: [{ criteria: [{ type: "Group" }] }] },
      }))),
    });
    const data = await run();
    expect(taskStatus(data.tasks.find(t => t.id === "restricted")!)).toBe("閲覧制限");
    expect(taskStatus(data.tasks.find(t => t.id === "submitted")!)).toBe("提出済み");
  });

  it("distinguishes restricted submission reads from missing records and clears them on recovery", async () => {
    stubLocalStorage();
    let restricted = true;
    const { run } = stubGrades({
      courseId: "restricted-task-course", ids: ["locked", "missing"],
      attempts: id => restricted ? cleResponse({}, id === "locked" ? 403 : 404) : cleList([]),
    });
    const first = await run();
    expect(first.tasks.map(task => taskStatus(task))).toEqual(["閲覧制限", "確認不可"]);
    expect(first.taskStatusPendingCount).toBe(2);
    restricted = false;
    const second = await run(first);
    expect(second.tasks.map(task => taskStatus(task))).toEqual(["未着手", "未着手"]);
    expect(second.tasks.every(task => !task.statusReadIssue)).toBe(true);
  });

  it("backs off repeated unverified columns while other columns progress and resets on a forced success", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
    stubLocalStorage();
    let fixed = false;
    const { paths, run } = stubGrades({
      courseId: "status-backoff-course", ids: ["broken", "healthy"],
      column: (id) => id === "broken" && !fixed ? cleResponse({}, 404) : cleResponse({}),
      attempts: (id) => id === "broken" && !fixed ? cleResponse({}, 404) : cleList([{ status: "NeedsGrading" }]),
    });
    const broken = (data: CleData) => data.tasks.find((task) => task.id === "broken");
    const first = await run();
    expect(first.taskStatusPendingCount).toBe(1);
    expect(first.tasks.find((task) => task.id === "healthy")?.status).toBe("提出済み");
    expect(broken(first)).toMatchObject({ status: "状態不明", statusFailureCount: 1, statusNextRetryAt: Date.now() + 60_000 });
    expect(isCleCacheFresh(first)).toBe(true);

    vi.setSystemTime(Date.now() + 60_000);
    expect(isCleCacheFresh(first)).toBe(false);
    const second = await run(first, false);
    expect(broken(second)).toMatchObject({ statusFailureCount: 2, statusNextRetryAt: Date.now() + 120_000 });
    vi.setSystemTime(Date.now() + 60_000);
    const cooling = await run(second, false);
    expect(broken(cooling)).toEqual(broken(second));
    expect(paths.filter((path) => path.endsWith("/broken/users/me"))).toHaveLength(2);
    expect(paths.filter((path) => path.endsWith("/broken/attempts"))).toHaveLength(0);

    fixed = true;
    const recovered = await run(cooling);
    expect(broken(recovered)).toMatchObject({ status: "提出済み", statusFailureCount: 0, statusNextRetryAt: 0 });
    expect(recovered.taskStatusPendingCount).toBe(0);
  });
});

describe("CLE materials traversal", () => {
  function content(id: string, parentId: string, hasChildren = false, handler = hasChildren ? "resource/x-bb-folder" : "resource/x-bb-file") {
    return { id, parentId, title: id, hasChildren, contentHandler: { id: handler } };
  }

  const attachment = (name: string) => cleList([{ id: "attachment-fixture", fileName: `${name}.pdf` }]);

  it("does not probe another material endpoint after a checkpointed server wait", async () => {
    saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: "a".repeat(64) });
    const reads = mockCleRequests(() => ({ ok: true, response: { ok: false, status: 429, retryAfter: "3600", text: "" } }));
    const result = await fetchCourseMaterials("limited-outline");
    expect(result.complete).toBe(false);
    expect(reads).toHaveBeenCalledOnce();
  });

  it.each([true, false])("uses the Ultra outline after missing root endpoints (checkpointed %s)", async owned => {
    if (owned) saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: "a".repeat(64) });
    const reads = mockCleRequests(url => {
      if (url.pathname.endsWith("/contents")) return cleResponse({}, 404);
      if (url.pathname.endsWith("/ROOT/children")) return cleList([
        { id: "folder", title: "Folder", contentHandler: "resource/x-bb-folder" },
        { id: "test", title: "Test", contentHandler: "resource/x-bb-asmt-test-link" },
      ]);
      if (url.pathname.endsWith("/folder/children")) return cleList([
        { id: "file", title: "File", contentHandler: "resource/x-bb-file", modifiedDate: "2026-01-02T00:00:00Z" },
      ]);
      if (url.pathname.endsWith("/file/attachments")) return attachment("outline");
      return cleResponse({}, 500);
    });
    const result = await fetchCourseMaterials("ultra-missing-" + owned);
    expect(result.complete).toBe(true);
    expect(result.materials).toMatchObject([{ folderPath: ["Folder"], fileName: "outline.pdf", addedAt: "2026-01-02T00:00:00Z" }]);
    expect(reads).toHaveBeenCalledTimes(5);
    for (const [message] of reads.mock.calls) {
      expect(message.request.url).toMatch(/^https:\/\/www\.cle\.osaka-u\.ac\.jp\/learn\/api\//);
      expect(message.request.url).not.toMatch(/activity|tracking|\/test\/|attempt|submission/i);
    }
  });

  it("accepts missing flags on plain link leaves without visiting any link", async () => {
    const folder = content("folder", "root", true);
    const links = ["externallink", "courselink", "asmt-test-link"].map(id => ({
      id, title: id, parentId: folder.id, contentHandler: { id: "resource/x-bb-" + id },
    }));
    const reads = mockCleRequests(url => cleList(url.searchParams.has("recursive") ? [folder, ...links] : [folder]));
    const result = await fetchCourseMaterials("links-only");
    expect(result.complete).toBe(true);
    expect(reads).toHaveBeenCalledTimes(2);
  });

  it("rechecks only changed files until forced or the last full check expires", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: "a".repeat(64) });
    let changed = false;
    const reads: string[] = [];
    mockCleRequests(url => {
      if (url.pathname.endsWith("/contents")) return cleList(["one", "two", "unknown"].map(id => ({
        ...content(id, "root"), title: changed ? "New " + id : id,
        modified: id === "unknown" ? undefined : changed && id === "two" ? "2026-01-02T00:00:00Z" : "2026-01-01T00:00:00Z",
      })));
      const id = url.pathname.split("/").slice(-2)[0];
      reads.push(id);
      return attachment(id);
    });
    const refresh = (force = false) => fetchCourseMaterials("delta-fixture", undefined, force);
    await refresh();
    expect(reads.splice(0).sort()).toEqual(["one", "two", "unknown"]);
    changed = true;
    vi.setSystemTime(Date.now() + 7 * 3600000);
    const delta = await refresh();
    expect(reads.splice(0).sort()).toEqual(["two", "unknown"]);
    expect(delta.materials.find(file => file.contentId === "one")?.title).toBe("New one");
    vi.setSystemTime(Date.now() + 18 * 3600000);
    await refresh();
    expect(reads.splice(0).sort()).toEqual(["one", "unknown"]);
    await refresh(true);
    expect(reads.sort()).toEqual(["one", "two", "unknown"]);
  });

  it("moves a foreground material read ahead of queued work within the eight-slot cap", async () => {
    vi.resetModules();
    const { fetchAllResults, fetchCourseMaterials } = await import("./cle");
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    mockCleRequests(async url => {
      started.push(url.pathname.split("/").pop()!);
      if (started.length <= 8) await gate;
      return cleList([]);
    });
    const queued = Array.from({ length: 10 }, (_, i) => fetchAllResults(
      "https://www.cle.osaka-u.ac.jp/learn/api/v1/fixture-" + i));
    let foreground;
    try {
      await vi.waitFor(() => expect(started).toHaveLength(8));
      foreground = fetchCourseMaterials("foreground");
      await Promise.resolve();
      expect(started).toHaveLength(8);
    } finally { release(); }
    await Promise.all([...queued, foreground]);
    expect(started.slice(8)).toEqual(["contents", "fixture-8", "fixture-9"]);
  });

  it("accepts empty folders alongside populated recursive branches", async () => {
    const roots = [content("empty", "root", true), content("full", "root", true)];
    const reads = mockCleRequests(url => {
      if (url.pathname.endsWith("/attachments")) return attachment("leaf");
      return cleList(url.searchParams.has("recursive") ? [...roots, content("leaf", "full")] : roots);
    });
    const result = await fetchCourseMaterials("empty-branch");
    expect(result.complete).toBe(true);
    expect(result.materials.map(file => file.fileName)).toEqual(["leaf.pdf"]);
    expect(reads).toHaveBeenCalledTimes(3);
  });

  it("fetches checkpointed sibling folders in parallel when recursion is unavailable", async () => {
    saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: "a".repeat(64) });
    const roots = Array.from({ length: 10 }, (_, i) => content(String(i), "root", true));
    let active = 0, peak = 0;
    mockCleRequests(async url => {
      if (url.searchParams.has("recursive")) return cleResponse({}, 404);
      if (url.pathname.endsWith("/contents")) return cleList(roots);
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 1));
      active--;
      return cleList([]);
    });
    vi.resetModules();
    const result = await (await import("./cle")).fetchCourseMaterials("siblings");
    expect(result.complete).toBe(true);
    expect(peak).toBe(8);
  });

  it("accepts an empty document body without a second endpoint probe", async () => {
    const doc = content("empty-doc", "root", false, "resource/x-bb-document");
    const reads = mockCleRequests(url => url.pathname.endsWith("/contents") ? cleList([doc]) : cleResponse({ ...doc, body: "" }));
    expect((await fetchCourseMaterials("empty-doc")).complete).toBe(true);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(reads.mock.calls[1][0].request.url).toContain("/public/v1/");
  });

  it("reuses resolved names and MIME types across reloads only for unchanged download URLs", async () => {
    saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: "a".repeat(64) });
    let query = "";
    const reads = vi.fn(async (message: CleRead) => {
      if (message.type === "cle-fetch") return cleList([{
        ...content("doc", "root", false, "resource/x-bb-document"),
        body: { fileName: "xid-42_1", downloadUrl: "/bbcswebdav/xid-42_1" + query },
      }]);
      return { ok: true, files: [], heads: [{ url: "/bbcswebdav/xid-42_1" + query,
        ok: true, contentDisposition: "attachment; filename=notes.pdf", contentType: "application/pdf" }] };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage: reads } });
    const first = await fetchCourseMaterials("names");
    expect(first.materials[0]).toMatchObject({ fileName: "notes.pdf", mimeType: "application/pdf" });
    vi.resetModules();
    const restored = await import("./cle");
    reads.mockClear();
    const second = await restored.fetchCourseMaterials("names", undefined, true);
    expect(second.materials[0]).toMatchObject({ fileName: "notes.pdf", mimeType: "application/pdf" });
    expect(reads.mock.calls.map(([message]) => message.type)).toEqual(["cle-fetch"]);
    query = "?version=2";
    await restored.fetchCourseMaterials("names", undefined, true);
    expect(reads.mock.calls.some(([message]) => message.type === "cle-head-batch")).toBe(true);
  });

  it("retains endpoint hints across reloads and drops them on owner change", async () => {
    saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: "a".repeat(64) });
    const reads = mockCleRequests(url => url.pathname.includes("/public/") ? cleResponse({}, 403) : cleList([]));
    await fetchCourseMaterials("hints");
    expect(reads).toHaveBeenCalledTimes(2);
    vi.resetModules();
    const restored = await import("./cle");
    reads.mockClear();
    await restored.fetchCourseMaterials("hints", undefined, true);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(reads.mock.calls[0][0].request.url).not.toContain("/public/");
    saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: "b".repeat(64) });
    await restored.fetchCourseMaterials("hints", undefined, true);
    expect(reads.mock.calls[1][0].request.url).toContain("/public/");
  });

  it("uses the verified recursive tree and skips visible-file IPC for named attachments", async () => {
    stubLocalStorage();
    const folder = content("folder-fixture", "hidden-root", true);
    const child = content("file-fixture", folder.id);
    const sendMessage = mockCleRequests((url) => {
      if (url.pathname.endsWith("/contents")) {
        expect(url.searchParams.get("fields")).toContain("id,parentId,title,position,hasChildren,availability,contentHandler,body");
        return cleList(url.searchParams.get("recursive") === "true" ? [folder, child] : [folder]);
      }
      if (url.pathname.endsWith("/attachments")) return attachment("worksheet");
      return cleResponse({}, 404);
    });
    const result = await fetchCourseMaterials("recursive-material-course");
    expect(result.complete).toBe(true);
    expect(result.materials).toEqual([expect.objectContaining({ fileName: "worksheet.pdf", folderPath: [folder.title] })]);
    const reads = sendMessage.mock.calls.map(([message]) => new URL(message.request.url));
    expect(reads).toHaveLength(3);
    expect(reads.some((url) => url.pathname.endsWith("/children"))).toBe(false);
    expect(sendMessage.mock.calls.every(([message]) => message.type === "cle-fetch")).toBe(true);
  });

  it.each(["orphan", "cycle", "duplicate", "inconsistent-root", "unknown-container", "invalid-flag", "unsupported"])("falls back to children for %s recursive results", async (anomaly) => {
    stubLocalStorage();
    const root = content("fixture-folder", "hidden-root", true);
    const child = content("fixture-file", root.id);
    const responses: Record<string, unknown[]> = {
      orphan: [root, { ...child, parentId: "absent" }],
      cycle: [root, { ...child, parentId: child.id, hasChildren: true }],
      duplicate: [root, child, child],
      "inconsistent-root": [{ ...root, title: "different title" }, child],
      "unknown-container": [root, { ...child, hasChildren: undefined, contentHandler: "unknown" }],
      "invalid-flag": [root, { ...child, hasChildren: "false" }],
    };
    const sendMessage = mockCleRequests((url) => {
      if (url.pathname.endsWith("/contents")) {
        if (!url.searchParams.has("recursive")) return cleList([root]);
        return anomaly === "unsupported" ? cleResponse({}, 404) : cleList(responses[anomaly]);
      }
      if (url.pathname.endsWith("/children")) return cleList([child]);
      if (url.pathname.endsWith("/attachments")) return attachment("fallback");
      return cleResponse({}, 404);
    });
    const result = await fetchCourseMaterials(`anomaly-${anomaly}-course`);
    expect(result.complete).toBe(true);
    expect(result.materials.map((item) => item.fileName)).toEqual(["fallback.pdf"]);
    const reads = sendMessage.mock.calls.map(([message]) => new URL(message.request.url));
    expect(reads.some((url) => url.pathname.endsWith("/fixture-folder/children"))).toBe(true);
  });

  it("shares eight slots across nested fallback folders and their attachments", async () => {
    stubLocalStorage();
    let active = 0;
    let peak = 0;
    let rootAttachmentActive = false;
    let overlapped = false;
    const folders = (prefix: string, parent: string) => Array.from({ length: 3 }, (_, index) => content(`${prefix}-folder-${index}`, parent, true));
    const roots = [...folders("root", "hidden-root"), content("root-file", "hidden-root")];
    mockCleRequests(async (url) => {
      if (url.pathname.endsWith("/contents")) return url.searchParams.has("recursive") ? cleResponse({}, 404) : cleList(roots);
      const [, id, operation] = url.pathname.match(/\/contents\/([^/]+)\/(children|attachments)$/) || [];
      peak = Math.max(peak, ++active);
      const isRootAttachment = id === "root-file";
      if (isRootAttachment) rootAttachmentActive = true;
      if (operation === "children" && rootAttachmentActive) overlapped = true;
      try {
        await new Promise((resolve) => setTimeout(resolve, isRootAttachment ? 20 : 1));
        if (operation === "attachments") return attachment(id);
        return cleList(id.startsWith("root-")
          ? folders(`nested-${id}`, id)
          : [content(`leaf-${id}`, id)]);
      } finally {
        if (isRootAttachment) rootAttachmentActive = false;
        active -= 1;
      }
    });
    vi.resetModules();
    const result = await (await import("./cle")).fetchCourseMaterials("nested-concurrency-course");
    expect(result.materials).toHaveLength(10);
    expect(result.complete).toBe(true);
    expect(peak).toBe(8);
    expect(overlapped).toBe(true);
  });

  it("accepts a body document without a leaf flag in a verified recursive listing", async () => {
    stubLocalStorage();
    const folder = content("folder", "hidden-root", true);
    const document = {
      id: "leaf", parentId: folder.id, title: "Note", contentHandler: { id: "resource/x-bb-document" },
      body: { rawText: "Text only" },
    };
    const sendMessage = mockCleRequests((url) => {
      if (url.pathname.endsWith("/contents")) return cleList(url.searchParams.has("recursive") ? [folder, document] : [folder]);
      if (url.pathname.endsWith("/folder/children")) return cleList([document]);
      return cleResponse({}, 400);
    });
    const result = await fetchCourseMaterials("leaf-document-course");
    expect(sendMessage.mock.calls.map(([message]) => new URL(message.request.url).pathname.split("/").pop()))
      .toEqual(["contents", "contents"]);
    expect(result.complete).toBe(true);
    expect(result.materials).toEqual([]);
  });

  it.each([true, false])("avoids per-folder reads for file leaves without flags (checkpointed %s)", async checkpointed => {
    if (checkpointed) saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: "a".repeat(64) });
    const roots = ["one", "two", "three"].map(id => content(id, "root", true));
    const leaves = roots.map(root => ({ ...content(root.id + "-file", root.id), hasChildren: undefined }));
    const reads = mockCleRequests(url => {
      if (url.pathname.endsWith("/contents")) return cleList(url.searchParams.has("recursive") ? [...roots, ...leaves] : roots);
      if (url.pathname.endsWith("/children")) return cleList(leaves.filter(row => url.pathname.includes("/" + row.parentId + "/")));
      if (url.pathname.endsWith("/attachments")) return attachment("notes");
      return cleResponse({}, 404);
    });
    const result = await fetchCourseMaterials("leaf-files");
    expect(result.complete).toBe(true);
    expect(result.materials.map(file => file.folderPath)).toEqual([["one"], ["three"], ["two"]]);
    expect(reads).toHaveBeenCalledTimes(5);
  });

  it("keeps recursive mode across pages and reads all paged attachments without folder probes", async () => {
    const root = content("folder", "root", true);
    const child = content("file", root.id);
    const reads = mockCleRequests(url => {
      const pageTwo = url.searchParams.get("offset") === "1";
      if (url.pathname.endsWith("/contents")) {
        if (!url.searchParams.has("recursive")) return cleList([root]);
        return pageTwo ? cleList([child]) : cleResponse({ results: [root], paging: { nextPage: "?offset=1" } });
      }
      if (url.pathname.endsWith("/attachments")) return pageTwo ? attachment("second")
        : cleResponse({ results: [{ id: "first", fileName: "first.pdf" }], paging: { nextPage: "?offset=1" } });
      return cleResponse({}, 404);
    });
    const result = await fetchCourseMaterials("paged-tree");
    expect(result.complete).toBe(true);
    expect(result.materials.map(file => file.fileName).sort()).toEqual(["first.pdf", "second.pdf"]);
    expect(reads).toHaveBeenCalledTimes(5);
    const next = new URL(reads.mock.calls[2][0].request.url);
    expect(next.searchParams.get("recursive")).toBe("true");
    expect(next.searchParams.get("fields")).toContain("body");
  });

  it("restores missing fields on checkpointed pages and rejects a switch to a different listing", async () => {
    saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: "a".repeat(64) });
    const reads = mockCleRequests(url => {
      if (!url.searchParams.has("offset")) return cleResponse({ results: [content("one", "root", false, "link")],
        paging: { nextPage: "?offset=1" } });
      if (url.pathname.endsWith("/contents")) return cleResponse({ results: [content("two", "root", false, "link")],
        paging: { nextPage: url.pathname + "/other/children?offset=2" } });
      return cleList([]);
    });
    const result = await fetchCourseMaterials("paged-materials");
    const urls = reads.mock.calls.map(([message]) => new URL(message.request.url));
    expect(urls[1].searchParams.get("fields")).toContain("body");
    expect(urls[1].searchParams.get("limit")).toBe("100");
    expect(urls).toHaveLength(2);
    expect(result.complete).toBe(false);
  });

  it.each(["same", "conflicting", "different-query"])("resolves duplicate file references conservatively (%s)", async mode => {
    const document = (id: string, fileName: string, query = "") => ({
      ...content(id, "root", false, "resource/x-bb-document"),
      body: { fileName, downloadUrl: "/bbcswebdav/xid-42_1" + query },
    });
    const reads = vi.fn(async (message: CleRead) => {
      if (message.type === "cle-fetch") return cleList([
        document("named", "notes.pdf"),
        document("unnamed", "xid-42_1", mode === "different-query" ? "?version=2" : ""),
        ...(mode === "conflicting" ? [document("other", "other.pdf")] : []),
      ]);
      return { ok: true, files: [], heads: [] };
    });
    vi.stubGlobal("chrome", { runtime: { sendMessage: reads } });
    const result = await fetchCourseMaterials("duplicate-reference");
    const name = result.materials.find(item => item.contentId === "unnamed")?.fileName;
    if (mode === "same") {
      expect(name).toBe("notes.pdf");
      expect(reads).toHaveBeenCalledTimes(1);
    } else {
      expect(name).toMatch(/^配布資料 /);
      expect(reads.mock.calls.some(([message]) => message.type === "cle-head-batch")).toBe(true);
    }
  });

  it.each(["offset=0", "offset=1&offset=2", "offset=2&limit=101", "offset=1&recursive=true", "offset=-1"])(
    "does not follow malformed attachment paging (%s)", async next => {
      const reads = mockCleRequests(url => url.pathname.endsWith("/contents")
        ? cleList([content("file", "root")])
        : cleResponse({ results: [{ id: "a", fileName: "a.pdf" }], paging: { nextPage: "?" + next } }));
      const result = await fetchCourseMaterials("malformed-attachments");
      expect(result.complete).toBe(false);
      expect(reads).toHaveBeenCalledTimes(2);
    },
  );

  it("reuses the private prefix after a public permission failure and reads document links from the parent", async () => {
    stubLocalStorage();
    const folder = content("folder", "hidden-root", true);
    const document = {
      ...content("document", folder.id),
      contentHandler: "resource/x-bb-document",
      body: { fileName: "embedded.pdf", downloadUrl: "/bbcswebdav/resource/example.pdf" },
    };
    const sendMessage = mockCleRequests((url) => {
      if (url.pathname.includes("/public/")) return cleResponse({}, 403);
      if (url.pathname.endsWith("/contents")) return cleList(url.searchParams.has("recursive") ? [folder, document] : [folder]);
      return cleResponse({}, 404);
    });
    const result = await fetchCourseMaterials("private-material-course");
    expect(result.complete).toBe(true);
    expect(result.materials.map((item) => item.fileName)).toEqual(["embedded.pdf"]);
    const reads = sendMessage.mock.calls.map(([message]) => new URL(message.request.url));
    expect(reads.filter((url) => url.pathname.includes("/public/"))).toHaveLength(1);
    expect(reads.some((url) => url.pathname.endsWith("/contents/document"))).toBe(false);
  });

  it("uses only one document detail endpoint when it provides the embedded resource", async () => {
    stubLocalStorage();
    const folder = content("folder", "hidden-root", true);
    const document = content("document", folder.id, false, "resource/x-bb-document");
    const sendMessage = mockCleRequests((url) => {
      if (url.pathname.endsWith("/contents")) return cleList(url.searchParams.has("recursive") ? [folder, document] : [folder]);
      if (url.pathname.endsWith("/document")) return cleResponse({ body: { fileName: "handout.pdf", href: "/bbcswebdav/handout.pdf" } });
      return cleResponse({}, 404);
    });
    const result = await fetchCourseMaterials("one-document-read-course");
    expect(result.complete).toBe(true);
    expect(result.materials[0].fileName).toBe("handout.pdf");
    expect(sendMessage.mock.calls.filter(([message]) => new URL(message.request.url).pathname.endsWith("/document"))).toHaveLength(1);
  });

  it("preserves cached files for a failed attachment listing", async () => {
    stubLocalStorage();
    const folder = content("folder", "hidden-root", true);
    const child = content("handout", folder.id);
    let restricted = false;
    mockCleRequests((url) => {
      if (url.pathname.endsWith("/contents")) return cleList(url.searchParams.has("recursive") ? [folder, child] : [folder]);
      if (url.pathname.endsWith("/attachments")) return restricted ? cleResponse({}, 403) : attachment("saved");
      return cleResponse({}, 404);
    });
    const first = await fetchCourseMaterials("partial-material-course");
    restricted = true;
    const partial = await fetchCourseMaterials("partial-material-course", undefined, true);
    expect(partial.complete).toBe(false);
    expect(partial.materials).toEqual(first.materials);
    expect(getCachedCourseMaterials("partial-material-course")?.materials).toEqual(first.materials);
  });

  it.each(["folder-ids", "legacy-paths"])("preserves only the failed subtree when using %s", async (cacheFormat) => {
    const storage = stubLocalStorage();
    const courseId = `partial-folders-${cacheFormat}`;
    const restricted = { ...content("restricted", "hidden-root", true), title: "配布フォルダ" };
    const healthy = { ...content("healthy", "hidden-root", true), title: cacheFormat === "folder-ids" ? restricted.title : "確認できたフォルダ" };
    const cached = content("retained", restricted.id);
    const deleted = content("deleted", healthy.id);
    let changed = false;
    mockCleRequests((url) => {
      if (url.pathname.endsWith("/contents")) return url.searchParams.has("recursive") ? cleResponse({}, 404) : cleList([restricted, healthy]);
      if (url.pathname.endsWith("/restricted/children")) return changed ? cleResponse({}, 403) : cleList([cached]);
      if (url.pathname.endsWith("/healthy/children")) return cleList(changed ? [] : [deleted]);
      if (url.pathname.endsWith("/retained/attachments")) return attachment("retained");
      if (url.pathname.endsWith("/deleted/attachments")) return attachment("deleted");
      return cleResponse({}, 404);
    });
    const first = await fetchCourseMaterials(courseId);
    expect(first.materials.map((material) => material.contentId).sort()).toEqual(["deleted", "retained"]);
    if (cacheFormat === "legacy-paths") {
      const materials = first.materials.map(({ folderIds, ...material }) => material);
      storage.set("koan-plus-cle-materials-v14", JSON.stringify({ [courseId]: { ...first, materials } }));
    }
    changed = true;
    const partial = await fetchCourseMaterials(courseId, undefined, true);
    expect(partial.complete).toBe(false);
    expect(partial.warnings?.join(" ")).toContain(restricted.title);
    expect(partial.materials.map((material) => material.contentId)).toEqual(["retained"]);
    expect(getCachedCourseMaterials(courseId)?.materials.map((material) => material.contentId)).toEqual(["retained"]);
  });

  it("keeps the full cached list when the top-level materials listing fails", async () => {
    stubLocalStorage();
    const courseId = "unverified-material-root";
    let unavailable = false;
    mockCleRequests((url) => {
      if (url.pathname.endsWith("/contents")) {
        return unavailable ? cleResponse({}, 404) : cleList([content("file", "hidden-root")]);
      }
      return attachment("saved");
    });
    const first = await fetchCourseMaterials(courseId);
    expect(first.materials).toHaveLength(1);
    unavailable = true;
    const fallback = await fetchCourseMaterials(courseId, undefined, true);
    expect(fallback).toMatchObject({ complete: false, updatedAt: first.updatedAt, materials: first.materials });
  });
});

it("clears a previous unread count when the resumed page marks it read", async () => {
  const sendMessage = mockCleRequests((url) => {
    expect(url.searchParams.get("offset")).toBe("800");
    expect(url.searchParams.get("fields")).toBe("courseId,courseName,numUnreadMessages");
    return cleList([{ courseId: "stale-fixture", numUnreadMessages: 0 }, { courseId: "current-fixture", courseName: "現在の架空科目", numUnreadMessages: 1 }]);
  });
  const result = await fetchMessages(undefined,
    [{ courseId: "stale-fixture", courseName: "以前の架空科目", unreadCount: 3 }], undefined,
    "/learn/api/v1/messages/summary?offset=800&limit=100");
  expect(sendMessage).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({
    complete: true, nextPage: null, pendingCount: 0, messages: [{ courseId: "current-fixture", unreadCount: 1 }],
  });
});

it("halves the shared cap on 429 and 503, floors it at two and recovers one slot per eight successes", async () => {
  vi.resetModules();
  const { fetchAllResults } = await import("./cle");
  const root = "https://www.cle.osaka-u.ac.jp/learn/api/v1/";
  let active = 0, peak = 0;
  mockCleRequests(async url => {
    if (url.pathname.includes("pressure")) return { ok: true, response: {
      status: Number(url.pathname.slice(-3)), ok: false, retryAfter: "3600", text: "",
    } };
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 1));
    active--;
    return cleList([]);
  });
  const batch = async (expected: number) => {
    peak = 0;
    await Promise.all(Array.from({ length: 8 }, (_, i) => fetchAllResults(root + i)));
    expect(peak).toBe(expected);
  };
  await batch(8);
  await expect(fetchAllResults(root + "pressure429")).rejects.toThrow();
  await batch(4);
  await expect(fetchAllResults(root + "pressure503")).rejects.toThrow();
  await expect(fetchAllResults(root + "pressure429")).rejects.toThrow();
  for (let cap = 2; cap <= 8; cap++) await batch(cap);
});

it("starts messages before membership returns and scoped announcements before task discovery finishes", async () => {
  const started = new Set<string>();
  let releaseCourses!: () => void, releaseTasks!: () => void;
  const courses = new Promise<void>(resolve => { releaseCourses = resolve; });
  const tasks = new Promise<void>(resolve => { releaseTasks = resolve; });
  mockCleRequests(async url => {
    if (url.pathname.endsWith("/users/me/courses")) {
      await courses;
      return cleList([{ courseId: "fixture", course: { courseId: "2026-01-123456-TEST", name: "合成" } }]);
    }
    if (url.pathname.endsWith("/messages/summary")) started.add("messages");
    if (url.pathname.endsWith("/gradebook/columns")) { started.add("tasks"); await tasks; }
    if (url.pathname.endsWith("/announcements")) started.add("announcements");
    return cleList([]);
  });
  const run = refreshCle(undefined, undefined, undefined, true, {
    activeCourses: [{ code: "123456", title: "合成", year: "2026" }],
  });
  try {
    await vi.waitFor(() => expect(started.has("messages")).toBe(true));
    releaseCourses();
    await vi.waitFor(() => expect(started).toEqual(new Set(["messages", "tasks", "announcements"])));
  } finally { releaseCourses(); releaseTasks(); await run; }
});

it("starts status and announcement requests while messages are pending and caps combined reads", async () => {
  stubLocalStorage();
  let releaseMessages!: () => void;
  const messageGate = new Promise<void>((resolve) => { releaseMessages = resolve; });
  const memberships = Array.from({ length: 4 }, (_, index) => ({
    courseId: `parallel-course-${index}`,
    course: { courseId: `2026-01-55555${index}-TEST`, name: `架空科目 ${index}` },
  }));
  const activeCourses = memberships.map(({ course }, index) => ({ code: `55555${index}`, title: course.name, year: "2026" }));
  let inFlight = 0;
  let peak = 0;
  const started = new Set<string>();
  const order: string[] = [];
  mockCleRequests(async (url) => {
    if (url.pathname.endsWith("/gradebook/columns")) order.push(url.pathname);
    peak = Math.max(peak, ++inFlight);
    try {
      if (url.pathname.endsWith("/messages/summary")) {
        await messageGate;
        return cleList([]);
      }
      await new Promise((resolve) => setTimeout(resolve, 1));
      if (url.pathname.endsWith("/users/me/courses")) return cleList(memberships);
      if (url.pathname.endsWith("/gradebook/columns")) return cleList([{ id: "task", name: "架空課題", contentId: "fixture" }]);
      if (url.pathname.endsWith("/columns/task/users/me")) {
        started.add("statuses");
        return cleResponse({ status: "Graded", score: 2 });
      }
      if (url.pathname.endsWith("/announcements")) started.add("announcements");
      return cleList([]);
    } finally {
      inFlight -= 1;
    }
  });
  const onPreview = vi.fn();
  const pending = refreshCle(undefined, undefined, undefined, true, {
    activeCourses, onPreview, focus: () => ({ tasks: false, courseCode: "555553" }),
  });
  try {
    await vi.waitFor(() => expect(started).toEqual(new Set(["statuses", "announcements"])));
    expect(order[0]).toContain("/parallel-course-3/");
    expect(onPreview).toHaveBeenCalledWith({ tasks: expect.arrayContaining([expect.objectContaining({ id: "task" })]) });
  } finally {
    releaseMessages();
  }
  const result = await pending;
  expect(peak).toBe(8);
  expect(result.tasks.map((task) => task.status)).toEqual(Array(4).fill("採点済み"));
  expect(result.warnings).toEqual([]);
});

it("uses the merged parent for a child timetable identity and ignores organizations", async () => {
  stubLocalStorage();
  const sendMessage = mockCleRequests((url) => {
    if (url.pathname.endsWith("/users/me/courses")) return cleList([
      { courseId: "parent-fixture", childCourseId: "child-fixture", course: { courseId: "2026-01-123450-TEST", name: "架空の合同科目" } },
      { courseId: "parent-fixture", childCourseId: "child-fixture", course: { courseId: "2026-01-123450-TEST", name: "架空の合同科目" } },
      { courseId: "child-fixture", course: { courseId: "2026-01-123456-TEST", name: "架空の履修科目" } },
      { courseId: "org-fixture", course: { organization: true, courseId: "2026-01-123456-ORG", name: "架空団体" } },
    ]);
    return cleList([]);
  });
  const result = await refreshCle(undefined, undefined, undefined, true, {
    activeCourses: [{ code: "123456", title: "架空の履修科目", year: "2026" }],
  });
  expect(result.courses.map((course) => course.courseId)).toEqual(["parent-fixture"]);
  const paths = sendMessage.mock.calls.map(([message]) => new URL(message.request.url).pathname);
  expect(paths.filter((path) => path.endsWith("/gradebook/columns"))).toEqual([
    "/learn/api/public/v2/courses/parent-fixture/gradebook/columns",
  ]);
});

it.each([200, 404])("preserves undated tasks when the course list is empty or unavailable (HTTP %i)", async (status) => {
  stubLocalStorage();
  mockCleRequests((url) => url.pathname.includes("/columns/") || (status === 404 && url.pathname.endsWith("/users/me/courses"))
    ? cleResponse({}, 404) : cleList([]));
  const task: CleTask = {
    id: "undated-fixture", courseId: "retained-course", courseName: "架空科目",
    title: "期限未定の架空課題", dueAt: null, status: "状態不明",
  };
  const courses: CleCourse[] = status === 404
    ? [{ courseId: "other-cached-course", displayId: "2026-01-123456-TEST", timetableCode: "123456", name: "別の架空科目" }]
    : [];
  const result = await refreshCle({ ...EMPTY_CLE_DATA, courses, tasks: [task] }, undefined, undefined, true);
  expect(result.tasks).toEqual([expect.objectContaining(task)]);
});

it.each(["complete-calendar", "failed-calendar", "fresh-task-cache"])("drops an undated task missing from a verified course list with %s", async (mode) => {
  stubLocalStorage();
  const sendMessage = mockCleRequests((url) => {
    if (url.pathname.endsWith("/users/me/courses")) return cleList([
      { courseId: "current-fixture", course: { courseId: "2026-01-123456-TEST", name: "履修中の架空科目" } },
    ]);
    if (url.pathname.endsWith("/calendars/items") && mode === "failed-calendar") return cleResponse({}, 404);
    if (url.pathname.includes("/columns/")) return cleResponse({}, 404);
    return cleList([]);
  });
  const dropped: CleTask = {
    id: "former-task", courseId: "former-fixture", courseName: "以前の架空科目", title: "以前の課題", dueAt: null, status: "状態不明",
  };
  const retained = { ...dropped, id: "current-task", courseId: "current-fixture", courseName: "履修中の架空科目" };
  const previous = {
    ...EMPTY_CLE_DATA, tasks: [dropped, retained],
    tasksUpdatedAt: mode === "fresh-task-cache" ? new Date().toISOString() : null,
  };
  const result = await refreshCle(previous, undefined, undefined, mode !== "fresh-task-cache");
  expect(result.tasks.map((task) => task.id)).toEqual([retained.id]);
  expect(sendMessage.mock.calls.some(([message]) => message.request.url.includes("/former-fixture/"))).toBe(false);
  const calendarReads = sendMessage.mock.calls.filter(([message]) => message.request.url.includes("/calendars/items"));
  expect(calendarReads).toHaveLength(mode === "fresh-task-cache" ? 0 : 1);
});

it("retries an unresponsive tab without the pinned tab ID", async () => {
  vi.useFakeTimers();
  const sendMessage = mockCleRequests((_url, message) => message.tabId === 1
    ? { ok: false, error: "CLEタブの取得が応答しませんでした。" }
    : cleList([]));
  const result = fetchMessages(1);
  await vi.runAllTimersAsync();
  expect((await result).complete).toBe(true);
  expect(sendMessage.mock.calls.map(([message]) => message.tabId)).toEqual([1, undefined]);
});

it("starts no requests when another lease owner is observed after writing", async () => {
  const storage = stubLocalStorage();
  const leaseKey = "koan-plus-cle-refresh-lease-v1";
  vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
    storage.set(key, key === leaseKey ? `${Date.now() + 60_000}:different-owner` : value);
  });
  const sendMessage = mockCleRequests(() => cleList([]));
  await expect(refreshCle(undefined, 1, undefined, true)).rejects.toThrow("別の画面でCLEを更新中です");
  expect(sendMessage).not.toHaveBeenCalled();
  expect(storage.get(leaseKey)).toContain("different-owner");
});

describe("CLE announcement cache representation", () => {
  const older = { id: "older", courseId: "course-a", courseName: "架空科目 A", body: "<p>以前の案内</p>", title: "以前の案内", created: "2026-11-29T10:00:00Z" };
  const newer = { id: "newer", courseId: "course-b", courseName: "架空科目 B", body: "<p>新しい案内</p>", title: "新しい案内", created: "2026-12-01T10:00:00Z" };

  it("stores each body once and restores the sorted flattened list", () => {
    const storage = stubLocalStorage();
    const data = {
      ...EMPTY_CLE_DATA, announcements: [newer, older],
      announcementCourses: {
        "course-a": { announcements: [older], updatedAt: older.created },
        "course-b": { announcements: [newer], updatedAt: newer.created },
      },
    };
    const result = saveCleCache(data);
    const raw = storage.get(CLE_CACHE_KEY)!;
    expect(result).toMatchObject({ ok: true, serialized: raw });
    expect(saveCleCache(data)).toEqual(result);
    expect(JSON.parse(raw).announcements).toBeUndefined();
    expect(raw.split(newer.body)).toHaveLength(2);
    expect(loadCleCache()?.announcements).toEqual([newer, older]);
  });

  const legacyMaps: CleData["announcementCourses"][] = [
    undefined, {}, { "course-b": { announcements: [newer], updatedAt: newer.created } },
  ];
  it.each(legacyMaps)(
    "preserves legacy flattened lists with course map %j", (announcementCourses) => {
      const storage = stubLocalStorage();
      const legacy = { ...EMPTY_CLE_DATA, announcements: [older], announcementCourses };
      storage.set(CLE_CACHE_KEY, JSON.stringify(legacy));
      expect(loadCleCache()?.announcements).toEqual([older]);
      expect(saveCleCache(legacy).ok).toBe(true);
      expect(loadCleCache()?.announcements).toEqual([older]);
    },
  );
});

describe("CLE refresh recovery", () => {
  it.each([{ tabUnresponsive: true }, { kind: "network" }, undefined])("uses a direct read after a lost tab (%j)", async failure => {
    vi.useFakeTimers();
    const send = mockCleRequests((_, message) => message.tabId == null ? cleList([]) : failure);
    const pending = fetchAllResults("https://www.cle.osaka-u.ac.jp/learn/api/v1/example", 9);
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toEqual([]);
    expect(send.mock.calls.map(([message]) => message.tabId)).toEqual([9, undefined]);
  });

  it("releases the CLE lease on pagehide and does not record a login failure as a service outage", async () => {
    const values = stubLocalStorage();
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    let resolve!: (value: unknown) => void;
    const gate = new Promise(done => { resolve = done; });
    mockCleRequests(() => gate);
    const pending = refreshCle(EMPTY_CLE_DATA);
    const lease = "koan-plus-cle-refresh-lease-v1";
    expect(values.has(lease)).toBe(true);
    target.dispatchEvent(new Event("pagehide"));
    expect(values.has(lease)).toBe(false);
    values.set(lease, "successor");
    resolve(cleResponse({}, 401));
    await expect(pending).rejects.toMatchObject({ kind: "authentication" });
    expect(values.get(lease)).toBe("successor");
    expect(values.has("koan-plus-cle-refresh-failure-v1")).toBe(false);
  });

  it("bypasses every service and list failure window after reauthentication", async () => {
    const values = stubLocalStorage();
    for (const key of ["refresh", "courses", "tasks", "messages"]) {
      values.set("koan-plus-cle-" + key + "-failure-v1", JSON.stringify({ count: 1, nextRetryAt: Date.now() + 90_000 }));
    }
    const send = mockCleRequests(() => cleList([]));
    await refreshCle(EMPTY_CLE_DATA, undefined, undefined, false, { bypassBackoff: true });
    expect(send.mock.calls.map(([message]) => new URL(message.request.url).pathname)).toEqual(expect.arrayContaining([
      expect.stringMatching(/users\/me\/courses$/), expect.stringMatching(/calendars\/items$/), expect.stringMatching(/messages\/summary$/),
    ]));
  });

  it.each([[200, "force"], [200, "manual"], [200, "login"], [403, "login"], [404, "login"]] as const)(
    "confirms announcement status %i on %s refresh", async (status, mode) => {
      const old = { id: "expired", courseId: "a", courseName: "合成科目", title: "合成", body: "", created: new Date(0).toISOString() };
      const previous = { ...EMPTY_CLE_DATA, announcements: [old], announcementCourses: {
        a: { updatedAt: null, announcements: [old], failureCount: 1, nextRetryAt: Date.now() + 90_000 },
      } };
      const send = mockCleRequests(url => {
        if (url.pathname.endsWith("/users/me/courses")) return cleList(["a", "b"].map(courseId => ({
          courseId, course: { name: "合成科目", availability: { available: courseId === "a" ? "Yes" : "No" } },
        })));
        if (url.pathname.endsWith("/messages/summary")) return cleList(["a", "b"].map(courseId => ({ courseId, numUnreadMessages: 1 })));
        if (url.pathname.endsWith("/announcements") && status !== 200) return cleResponse({}, status);
        return cleList([]);
      });
      const result = await refreshCle(previous, undefined, undefined, mode === "force", {
        bypassBackoff: mode === "login", refreshRecent: mode === "manual",
      });
      expect(send.mock.calls.filter(([message]) => message.request.url.includes("/announcements")).map(([m]) => m.request.url))
        .toEqual([expect.stringContaining("/courses/a/announcements")]);
      expect(result.announcementsPendingCount).toBe(0);
      expect(result.announcementCourses?.a).toMatchObject({ updatedAt: expect.any(String), failureCount: 0, nextRetryAt: 0 });
      if (status === 200) expect(result.announcements).toEqual([]);
    });

  it.each(["cle-visible-files", "cle-head-batch", "cle-document-files"])("propagates auth loss in %s", async type => {
    vi.stubGlobal("chrome", { runtime: { sendMessage: async (message: CleRead) => {
      if (message.type === "cle-fetch") return cleList([{
        id: "doc", title: "fixture", parentId: "root", hasChildren: false, contentHandler: { id: "resource/x-bb-document" },
        body: { fileName: "xid-42_1", downloadUrl: "/bbcswebdav/xid-42_1" },
      }]);
      if (message.type !== type) return { ok: true, files: [], heads: [] };
      return type === "cle-head-batch" ? { ok: true, heads: [{ ok: false, status: 401 }] } : { ok: false, kind: "authentication" };
    } } });
    await expect(fetchCourseMaterials("fixture-" + type, 7)).rejects.toMatchObject({ kind: "authentication", status: 401 });
  });

  it.each(["folder", "file", "document"])("stops nested %s reads at the shared deadline", async handler => {
    vi.useFakeTimers({ toFake: ["Date"] });
    saveCleCache({ ...EMPTY_CLE_DATA, ownerHash: "fixture-owner" });
    const send = mockCleRequests(() => {
      vi.setSystemTime(Date.now() + 120_001);
      return cleList([{ id: "item", title: "fixture", parentId: "root", hasChildren: handler === "folder",
        contentHandler: { id: "resource/x-bb-" + handler } }]);
    });
    const result = await fetchCourseMaterials("deadline-" + handler);
    expect(result.complete).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

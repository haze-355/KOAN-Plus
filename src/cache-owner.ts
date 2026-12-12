import { loadOwnerSalt, saveOwnerSalt } from "./storage";

export type CacheOwnership = {
  ownerHash?: string;
  resourceOwners?: Record<string, string>;
  pendingResources?: Record<string, { ownerHash: string; values: Record<string, unknown> }>;
  retainedResources?: Record<string, Array<{ ownerHash: string; values: Record<string, unknown> }>>;
};

export type OwnerResources = Record<string, readonly string[]>;

export async function hashCacheOwner(service: "koan" | "cle", value: unknown): Promise<string | null> {
  if (typeof value !== "string" || !value.trim() || value.length > 512 || !globalThis.crypto?.subtle) return null;
  try {
    let salt = loadOwnerSalt();
    if (!salt) {
      salt = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
      if (!saveOwnerSalt(salt).ok) return null;
      salt = loadOwnerSalt();
    }
    if (!salt) return null;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}\0${service}\0${value.trim()}`));
    if (loadOwnerSalt() !== salt) return null;
    return `owner-v1:${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")}`;
  } catch { return null; }
}

export async function documentCacheOwner(doc: Document): Promise<string | null> {
  if (typeof doc.querySelectorAll !== "function") return null;
  try {
  const values = new Set<string>();
  for (const element of doc.querySelectorAll('meta[name="current-user-id"], [data-current-user-id], input[name="loginUserId"]')) {
    const value = element.getAttribute("content") || element.getAttribute("data-current-user-id") || element.getAttribute("value");
    if (value?.trim()) values.add(value.trim());
  }
  for (const row of doc.querySelectorAll("tr")) {
    const cells = [...(row.children || [])];
    for (let index = 0; index + 1 < cells.length; index++) {
      if (/^ログインID\s*[:：]?$/.test(cells[index].textContent?.trim() || "")) {
        const value = cells[index + 1].textContent?.trim();
        if (value) values.add(value);
      }
    }
  }
  return values.size === 1 ? hashCacheOwner("koan", [...values][0]) : null;
  } catch { return null; }
}

export function resourceOwner(cache: CacheOwnership, resource: string) {
  return cache.resourceOwners?.[resource] || cache.ownerHash;
}

export function ownerView<T extends CacheOwnership>(cache: T, empty: T, resources: OwnerResources, owner = cache.ownerHash): T {
  if (!owner) return cache;
  const next = { ...cache };
  for (const [resource, fields] of Object.entries(resources)) {
    if (resourceOwner(cache, resource) && resourceOwner(cache, resource) !== owner) {
      const pending = cache.pendingResources?.[resource]?.ownerHash === owner ? cache.pendingResources[resource]
        : cache.retainedResources?.[resource]?.find(entry => entry.ownerHash === owner);
      const values = pending?.ownerHash === owner && pending.values && typeof pending.values === "object" ? pending.values : null;
      for (const field of fields) (next as Record<string, unknown>)[field] = values && field in values
        ? values[field] : (empty as Record<string, unknown>)[field];
    }
  }
  return next;
}

function retainRows(oldValue: unknown, newValue: unknown) {
  if (!Array.isArray(oldValue) || !Array.isArray(newValue)) return oldValue ?? newValue;
  const rows = new Map<string, unknown>();
  for (const value of [...oldValue, ...newValue]) {
    const row = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const key = row.id ? `${row.courseId || ""}:${row.id}` : row.courseId || row.code || row.href || JSON.stringify(value);
    rows.set(String(key), value);
  }
  return [...rows.values()];
}

/** Failed and foreign partial resources remain stored, but never enter the new owner's view. */
export function applyCacheOwnership<T extends CacheOwnership>(
  previous: T, next: T, owner: string | null, complete: readonly string[], resources: OwnerResources,
  partial: readonly string[] = [],
): T {
  const result = { ...next, ownerHash: previous.ownerHash, resourceOwners: { ...previous.resourceOwners },
    pendingResources: { ...previous.pendingResources }, retainedResources: { ...previous.retainedResources } };
  const changed = Boolean(owner && previous.ownerHash && owner !== previous.ownerHash);
  for (const [resource, fields] of Object.entries(resources)) {
    const oldOwner = resourceOwner(previous, resource);
    const foreign = Boolean(owner && oldOwner && oldOwner !== owner);
    if ((foreign && !complete.includes(resource)) || (!owner && previous.ownerHash)) {
      if (owner && foreign && partial.includes(resource)) {
        const displaced = previous.pendingResources?.[resource];
        result.retainedResources[resource] = [...(previous.retainedResources?.[resource] || []).filter(entry => entry.ownerHash !== owner),
          ...(displaced && displaced.ownerHash !== owner ? [displaced] : [])];
        result.pendingResources[resource] = {
          ownerHash: owner, values: Object.fromEntries(fields.map(field => [field, (next as Record<string, unknown>)[field]])),
        };
      }
      for (const field of fields) {
        if (!owner && complete.includes(resource) && field.endsWith("UpdatedAt")) continue;
        (result as Record<string, unknown>)[field] = (previous as Record<string, unknown>)[field];
      }
    } else if (!owner) {
      for (const field of fields) {
        if (!Array.isArray((previous as Record<string, unknown>)[field])) continue;
        (result as Record<string, unknown>)[field] = retainRows(
          (previous as Record<string, unknown>)[field], (next as Record<string, unknown>)[field],
        );
      }
    }
    if (oldOwner) result.resourceOwners[resource] = oldOwner;
    if (owner && complete.includes(resource)) {
      result.resourceOwners[resource] = owner;
      delete result.pendingResources[resource];
      delete result.retainedResources[resource];
    }
    // An ownerless legacy resource is adopted without being erased.
    if (owner && !previous.ownerHash && !oldOwner && complete.length) result.resourceOwners[resource] = owner;
  }
  if (owner && (complete.length || changed)) result.ownerHash = owner;
  return result;
}

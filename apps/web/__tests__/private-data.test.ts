// Phase 6 item 9: everything personal on the device is erased at sign-out.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearPrivateData } from "../lib/private-data";

class MemoryStorage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

type Req = { url: string };
class FakeCache {
  constructor(public entries: Req[]) {}
  async keys() {
    return [...this.entries];
  }
  async delete(r: Req) {
    this.entries = this.entries.filter((e) => e.url !== r.url);
    return true;
  }
}

const g = globalThis as Record<string, unknown>;
let deleted: string[];
let cacheStore: Map<string, FakeCache>;

beforeEach(() => {
  g.window = g;
  g.localStorage = new MemoryStorage();
  deleted = [];
  g.indexedDB = {
    deleteDatabase(name: string) {
      deleted.push(name);
      const req: Record<string, unknown> = {};
      setTimeout(() => (req.onsuccess as () => void)?.(), 0);
      return req;
    },
  };
  cacheStore = new Map([
    ["gobert-v4", new FakeCache([
      { url: "https://gobert.online/offline.html" },
      { url: "https://gobert.online/_next/static/chunks/app.js" },
      { url: "https://gobert.online/icon-192.png" },
      { url: "https://gobert.online/fr/booking?id=7ce9c884-d594-48e6-a3f7-4a1500603d2a" },
      { url: "https://gobert.online/fr/dashboard" },
    ])],
    ["gobert-api-v2", new FakeCache([{ url: "https://gobert.online/api/mock/bookings" }])],
    ["other-site-cache", new FakeCache([{ url: "https://gobert.online/fr/x" }])],
  ]);
  g.caches = {
    keys: async () => [...cacheStore.keys()],
    open: async (n: string) => cacheStore.get(n),
    delete: async (n: string) => cacheStore.delete(n),
  };
});

afterEach(() => {
  for (const k of ["window", "localStorage", "indexedDB", "caches"]) delete g[k];
});

describe("clearPrivateData", () => {
  it("removes personal keys and keeps public ones", async () => {
    const ls = g.localStorage as MemoryStorage;
    const personal = ["gobert:saved_places:user:abc", "gobert:saved_places:anon:xyz", "gobert:onboard:42", "gobert:geocode", "gobert:session"];
    const kept = ["gobert:cities", "gobert:directory:v2", "gobert:install-dismissed", "gobert:geocoder-settings-not-ours-but-prefixed"];
    [...personal, ...kept].forEach((k) => ls.setItem(k, "x"));
    await clearPrivateData();
    for (const k of personal) expect(ls.getItem(k), k).toBeNull();
    expect(ls.getItem("gobert:cities")).toBe("x");
    expect(ls.getItem("gobert:directory:v2")).toBe("x");
    expect(ls.getItem("gobert:install-dismissed")).toBe("x");
  });

  it("deletes the offline booking queue", async () => {
    await clearPrivateData();
    expect(deleted).toEqual(["gobert"]);
  });

  it("drops cached pages and API answers but keeps the static shell", async () => {
    await clearPrivateData();
    expect(cacheStore.has("gobert-api-v2")).toBe(false);
    const left = (await cacheStore.get("gobert-v4")!.keys()).map((r) => new URL(r.url).pathname);
    expect(left.sort()).toEqual(["/_next/static/chunks/app.js", "/icon-192.png", "/offline.html"]);
    expect(cacheStore.has("other-site-cache")).toBe(true);
  });

  it("never throws when storage is blocked", async () => {
    g.localStorage = { get length(): number { throw new Error("blocked"); } };
    delete g.indexedDB;
    delete g.caches;
    await expect(clearPrivateData()).resolves.toBeUndefined();
  });
});

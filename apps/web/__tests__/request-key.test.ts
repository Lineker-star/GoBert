import { webcrypto } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createKeyStore, newKey } from "../lib/request-key";

// The shared test setup replaces crypto with a stub; these tests need the real one.
beforeAll(() => vi.stubGlobal("crypto", webcrypto));
afterAll(() => vi.unstubAllGlobals());

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("request keys (one booking per tap)", () => {
  it("makes random version-4 UUIDs, as the server expects", () => {
    const keys = new Set(Array.from({ length: 200 }, () => newKey()));
    expect(keys.size).toBe(200);
    for (const k of keys) expect(k).toMatch(UUID_V4);
  });

  it("makes version-4 UUIDs without crypto.randomUUID too (old browsers)", () => {
    vi.stubGlobal("crypto", { getRandomValues: (a: Uint8Array) => webcrypto.getRandomValues(a) });
    try {
      for (let i = 0; i < 50; i++) expect(newKey()).toMatch(UUID_V4);
    } finally {
      vi.stubGlobal("crypto", webcrypto);
    }
  });

  it("gives the same key to a retry of the same request", () => {
    const s = createKeyStore();
    const first = s.get("moto|A|B");
    expect(s.get("moto|A|B")).toBe(first);
    expect(s.get("moto|A|B")).toBe(first);
  });

  it("gives a new key when the request changes, or after a success", () => {
    const s = createKeyStore();
    const a = s.get("moto|A|B");
    const b = s.get("taxi|A|B");
    expect(b).not.toBe(a);
    s.reset();
    expect(s.get("taxi|A|B")).not.toBe(b);
  });
});

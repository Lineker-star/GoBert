import { useMemo, useRef } from "react";

/**
 * One random key per thing the customer is trying to book. A double tap, or a retry after an
 * answer lost on a weak network, sends the same key, and the server answers with the booking it
 * already made instead of making a second one. The key changes when the request changes
 * (another destination, vehicle, date...) and after a success.
 */
export function createKeyStore(make: () => string = newKey) {
  let current: { fp: string; key: string } | null = null;
  return {
    get(fingerprint: string): string {
      if (!current || current.fp !== fingerprint) current = { fp: fingerprint, key: make() };
      return current.key;
    },
    reset(): void {
      current = null;
    },
  };
}

export function useRequestKey(fingerprint: string) {
  const store = useRef(createKeyStore());
  return useMemo(
    () => ({
      get: () => store.current.get(fingerprint),
      reset: () => store.current.reset(),
    }),
    [fingerprint],
  );
}

export function newKey(): string {
  const c: Crypto = globalThis.crypto;
  if (typeof c.randomUUID === "function") return c.randomUUID();
  // Old browsers: RFC 4122 version 4 from getRandomValues.
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x: number) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

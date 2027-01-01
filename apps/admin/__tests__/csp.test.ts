// The admin CSP allows plain http only for a database on this machine (Test Lab).
import { afterEach, describe, expect, it } from "vitest";
import { buildCsp } from "../lib/csp";

const saved = process.env.NEXT_PUBLIC_SUPABASE_URL;
afterEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = saved;
});
const connect = (csp: string) => csp.split("; ").find((d) => d.startsWith("connect-src")) ?? "";

describe("admin CSP", () => {
  it("uses https and wss for a hosted database", () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://abc.supabase.co";
    const c = connect(buildCsp("n", false));
    expect(c).toContain("https://abc.supabase.co");
    expect(c).toContain("wss://abc.supabase.co");
    expect(c).not.toMatch(/http:\/\/|ws:\/\//);
  });
  it("allows http only for a local lab database", () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
    expect(connect(buildCsp("n", false))).toContain("http://127.0.0.1:54321");
  });
  it("never allows http for a lookalike host", () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1.evil.example";
    expect(connect(buildCsp("n", false))).not.toContain("http://127.0.0.1.evil.example");
  });
});

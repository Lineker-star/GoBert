import { describe, expect, it } from "vitest";
import { safeNext } from "@/lib/safe-next";

describe("safeNext (L20)", () => {
  it.each([
    ["/fr", "/fr"],
    ["/fr/providers/abc", "/fr/providers/abc"],
    ["/en/trips?tab=rentals", "/en/trips?tab=rentals"],
    ["/fr/booking?id=1#top", "/fr/booking?id=1#top"],
    // Encoded slashes stay inside the path: the browser does not decode them into a host.
    ["/%2F%2Fevil.com", "/%2F%2Fevil.com"],
    ["/%5Cevil.com", "/%5Cevil.com"],
    ["/fr/../en", "/en"],
  ])("keeps the internal path %s", (input, expected) => {
    expect(safeNext(input)).toBe(expected);
  });

  it.each([
    null,
    undefined,
    "",
    "//evil.com",
    "///evil.com",
    "/\\evil.com",
    "\\\\evil.com",
    "/\\/evil.com",
    "https:evil.com",
    "https://evil.com",
    "http://evil.com/fr",
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    " /fr",
    "/\t/evil.com",
    "/\n/evil.com",
    "/\r/evil.com",
    "\t//evil.com",
    "data:text/html,<script>alert(1)</script>",
    "evil.com",
    "fr/trips",
    `/${"a".repeat(600)}`,
  ])("refuses %j", (input) => {
    expect(safeNext(input as string | null | undefined)).toBeNull();
  });
});

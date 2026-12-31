/**
 * L20: the `next` query parameter may only send people to a page of this site.
 *
 * Returns a same-site path ("/fr/trips?tab=x#y") or null. Anything that a browser could
 * read as another site is refused: "//evil.com", "/\evil.com", "https:evil.com",
 * "javascript:…", tabs or newlines hidden inside "//", and so on.
 */
const BASE = "https://gobert.invalid";

export function safeNext(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 512) return null;
  // Must start with exactly one "/" and contain no backslash or control character:
  // browsers treat "\" like "/" and silently drop tabs and newlines.
  if (raw[0] !== "/" || raw[1] === "/" || /[\\\u0000-\u001f\u007f]/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw, BASE);
  } catch {
    return null;
  }
  if (url.origin !== BASE) return null;
  const path = `${url.pathname}${url.search}${url.hash}`;
  // The normalised path must still be a plain internal path.
  return path.startsWith("/") && !path.startsWith("//") ? path : null;
}

import { NOINDEX } from "@/lib/root-routes.mjs";

// Plain 404 for every URL outside the secret base path (see lib/root-routes.mjs): no HTML, so no
// script or style URL that would reveal the base path.
export const dynamic = "force-static";

export function GET() {
  return new Response("Not found\n", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": NOINDEX } });
}

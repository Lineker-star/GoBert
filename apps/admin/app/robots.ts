import type { MetadataRoute } from "next";

/** The admin console is never indexed. Also answered at the domain root: see lib/root-routes.mjs. */
export default function robots(): MetadataRoute.Robots {
  return { rules: [{ userAgent: "*", disallow: "/" }] };
}

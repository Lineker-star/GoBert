import type { MetadataRoute } from "next";
import { LOCALES, PRIVATE_PAGES, SITE_URL } from "@/lib/site";

/** /robots.txt: public pages may be indexed; the API and account pages may not. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/api/", ...LOCALES.flatMap((l) => PRIVATE_PAGES.map((p) => `/${l}${p}`))],
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}

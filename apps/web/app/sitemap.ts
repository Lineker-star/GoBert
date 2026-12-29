import type { MetadataRoute } from "next";
import { LOCALES, PUBLIC_PAGES, SITE_URL } from "@/lib/site";

/** /sitemap.xml: every public page in French and English, each pointing to its other language. */
export default function sitemap(): MetadataRoute.Sitemap {
  return PUBLIC_PAGES.flatMap((page) =>
    LOCALES.map((locale) => ({
      url: `${SITE_URL}/${locale}${page}`,
      changeFrequency: page === "" || page === "/directory" ? ("daily" as const) : ("monthly" as const),
      priority: page === "" ? 1 : page === "/privacy" || page === "/terms" ? 0.3 : 0.7,
      alternates: { languages: Object.fromEntries(LOCALES.map((l) => [l, `${SITE_URL}/${l}${page}`])) },
    })),
  );
}

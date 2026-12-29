// Public facts about the site, shared by pages, robots.txt and sitemap.xml.

/** The mailbox that really receives support mail (confirmed by the owner). */
export const SUPPORT_EMAIL = "support@gobert.online";

/** Canonical address of the public site, used in sitemap.xml and robots.txt. */
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || "https://gobert.online").replace(/\/+$/, "");

export const LOCALES = ["fr", "en"] as const;
export type Locale = (typeof LOCALES)[number];

export const asLocale = (l: string | undefined | null): Locale => (l === "en" ? "en" : "fr");

/** Pages anyone can open without an account (locale-less; "" is the home page). */
export const PUBLIC_PAGES = ["", "/partners", "/directory", "/rent", "/express", "/assistant", "/privacy", "/terms"] as const;

/** Pages that need an account or only redirect: never listed, and closed to crawlers. */
export const PRIVATE_PAGES = ["/dashboard", "/profile", "/trips", "/booking", "/onboard", "/auth", "/account", "/owner", "/provider", "/rides", "/map", "/vehicles"] as const;

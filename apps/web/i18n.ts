import { getRequestConfig } from "next-intl/server";

const locales = ["fr", "en"] as const;
type Locale = (typeof locales)[number];
const isLocale = (v: unknown): v is Locale => locales.includes(v as Locale);

export default getRequestConfig(async ({ requestLocale }) => {
  const requested = await requestLocale;
  const locale: Locale = isLocale(requested) ? requested : "fr";
  return {
    locale,
    messages: (await import(`./messages/${locale}.json`)).default,
  };
});

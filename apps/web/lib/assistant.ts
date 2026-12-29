// GoBert assistant without an AI provider. In production the page asks the database
// (search_knowledge(), migration 202612290015): a full-text search over ai_knowledge, and live
// prices from estimate_trip(). When nothing matches or the search fails, the page shows the
// built-in answers below (texts in messages/*.json) and how to reach a person.

/** Longest question sent to the search (the database caps it too). */
export const MAX_QUESTION = 300;

/** Mail address that really receives support mail (confirmed by the owner). */
import { SUPPORT_EMAIL } from "@/lib/site";
export { SUPPORT_EMAIL };

/** Built-in answers, shown when the search finds nothing (keys of assistant.topics.*). */
export const TOPICS = ["book", "prices", "rider", "safety"] as const;
export type Topic = (typeof TOPICS)[number];

/** One row returned by search_knowledge(). */
export type KnowledgeHit = { title: string; content: string; language: string; score: number };

/** Trims, collapses spaces and caps the length of a question. */
export function cleanQuestion(q: string | null | undefined): string {
  return (q ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_QUESTION);
}

/** Lower case without accents or apostrophes (same idea as assistant_fold() in the database). */
export function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/œ/gi, "o")
    .replace(/['’]/g, " ")
    .toLowerCase();
}

const PRICE_WORDS =
  /\b(prix|tarifs?|couts?|coute|coutent|combien|cher|chere|price|prices|pricing|cost|costs|fare|fares|how much|expensive|cheap)\b/;

/** Same rule as search_knowledge(): these questions are answered with live prices. */
export function isPriceQuestion(q: string): boolean {
  return PRICE_WORDS.test(fold(q));
}

/** The answer to show: the first hit with text, preferring the visitor's language. */
export function bestAnswer(hits: KnowledgeHit[] | null | undefined, locale: string): KnowledgeHit | null {
  const usable = (hits ?? []).filter((h) => h && typeof h.content === "string" && h.content.trim() !== "");
  return usable.find((h) => h.language === locale) ?? usable[0] ?? null;
}

const TOPIC_WORDS: Record<Exclude<Topic, "prices">, RegExp> = {
  rider: /\b(rider|riders|inscri\w*|register\w*|sign up|devenir|become|prestataire\w*|provider\w*|conducteur\w*|driver\w*)\b/,
  safety: /\b(secur\w*|safety|safe|sos|urgen\w*|emergen\w*|117|danger\w*|police)\b/,
  book: /\b(reserv\w*|book\w*|taxi\w*|course\w*|ride|rides|trajet\w*|commander|moto\w*)\b/,
};

/** The built-in topic a question is about, or null (used by the demo backend). */
export function topicFor(q: string): Topic | null {
  if (isPriceQuestion(q)) return "prices";
  const f = fold(q);
  for (const k of ["rider", "safety", "book"] as const) if (TOPIC_WORDS[k].test(f)) return k;
  return null;
}

/** "Talk to a person" links. WhatsApp only appears when a support number is configured. */
export function supportLinks(whatsapp: string | null | undefined, text?: string): { email: string; whatsapp: string | null } {
  const digits = (whatsapp ?? "").replace(/\D/g, "");
  return {
    email: `mailto:${SUPPORT_EMAIL}`,
    whatsapp: digits.length >= 8 ? `https://wa.me/${digits}${text ? `?text=${encodeURIComponent(text)}` : ""}` : null,
  };
}

import { describe, it, expect } from "vitest";
import { bestAnswer, cleanQuestion, fold, isPriceQuestion, supportLinks, topicFor, MAX_QUESTION, SUPPORT_EMAIL, TOPICS, type KnowledgeHit } from "@/lib/assistant";
import en from "@/messages/en.json";
import fr from "@/messages/fr.json";

const hit = (title: string, language: string, content = `${title} text`): KnowledgeHit => ({ title, content, language, score: 0.5 });

describe("assistant helpers", () => {
  it("cleans and caps questions", () => {
    expect(cleanQuestion("  Quels   sont\n les tarifs ?  ")).toBe("Quels sont les tarifs ?");
    expect(cleanQuestion(null)).toBe("");
    expect(cleanQuestion("x".repeat(5000))).toHaveLength(MAX_QUESTION);
  });

  it("folds accents and apostrophes like the database", () => {
    expect(fold("Combien COÛTE l'Été ?")).toBe("combien coute l ete ?");
  });

  it("recognises price questions in French and English", () => {
    for (const q of ["What are the prices?", "Quels sont les tarifs ?", "Combien coûte une course ?", "How much is a moto?", "C'est cher ?", "Taxi fare"]) {
      expect(isPriceQuestion(q), q).toBe(true);
    }
    for (const q of ["Comment réserver une course ?", "How do I become a rider?", "Que faire en cas d'urgence ?", "pricey-ish"]) {
      expect(isPriceQuestion(q), q).toBe(false);
    }
  });

  it("maps every suggested question to a built-in topic in both languages", () => {
    const expected = { book: "book", pricing: "prices", register: "rider", safety: "safety" } as const;
    for (const m of [en, fr]) {
      for (const [k, topic] of Object.entries(expected)) {
        expect(topicFor(m.assistant.quick[k as keyof typeof expected]), `${k}`).toBe(topic);
      }
    }
    expect(topicFor("bonjour")).toBeNull();
  });

  it("has a built-in answer for every topic in both languages", () => {
    for (const m of [en, fr]) {
      for (const k of TOPICS) {
        expect(m.assistant.topics[k].label.length).toBeGreaterThan(0);
        expect(m.assistant.topics[k].answer.length).toBeGreaterThan(40);
        // Built-in texts never carry prices: those come from the fare function.
        expect(m.assistant.topics[k].answer).not.toMatch(/\d{3,}\s*(FCFA|XAF)/);
      }
    }
  });

  it("picks the answer in the visitor's language, ignoring empty rows", () => {
    expect(bestAnswer([hit("Réserver", "fr"), hit("Book", "en")], "en")?.title).toBe("Book");
    expect(bestAnswer([hit("Vide", "fr", "  "), hit("Réserver", "fr")], "fr")?.title).toBe("Réserver");
    expect(bestAnswer([hit("Réserver", "fr")], "en")?.title).toBe("Réserver");
    expect(bestAnswer([], "fr")).toBeNull();
    expect(bestAnswer(null, "fr")).toBeNull();
  });

  it("builds the human contact links", () => {
    expect(supportLinks(undefined)).toEqual({ email: `mailto:${SUPPORT_EMAIL}`, whatsapp: null });
    expect(SUPPORT_EMAIL).toBe("support@gobert.online");
    expect(supportLinks("+237 6 99 00 00 00", "Bonjour").whatsapp).toBe("https://wa.me/237699000000?text=Bonjour");
    expect(supportLinks("12").whatsapp).toBeNull();
  });
});

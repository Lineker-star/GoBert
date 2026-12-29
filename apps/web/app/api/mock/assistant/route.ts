// Demo equivalent of search_knowledge() (migration 202612290015), for mock mode only: the same
// request and the same rows, answered from the app's own texts and the demo fare function.
import { NextRequest, NextResponse } from "next/server";
import { estimateFare, getAISettings, logAIUsage } from "@/lib/mock-store";
import { cleanQuestion, topicFor, type KnowledgeHit } from "@/lib/assistant";
import { formatXAF } from "@/lib/format";
import en from "@/messages/en.json";
import fr from "@/messages/fr.json";

const VEHICLES = ["moto", "taxi", "tricycle", "truck"] as const;

function fill(s: string, vars: Record<string, string | number>) {
  return s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ""));
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { question?: unknown; locale?: unknown };
  const question = cleanQuestion(typeof body.question === "string" ? body.question : "");
  const locale = body.locale === "en" ? "en" : "fr";
  const m = locale === "en" ? en : fr;

  if (!question || !getAISettings().enabled) return NextResponse.json({ items: [] });

  const topic = topicFor(question);
  const items: KnowledgeHit[] = [];
  if (topic === "prices") {
    // Same sample trip as the database: Bertoua centre, 5 km north.
    const from = { lat: 4.5774, lng: 13.6846 };
    const to = { lat: 4.6223, lng: 13.6846 };
    const est = VEHICLES.map((v) => ({ v, e: estimateFare(from, to, v, 5000) }));
    const lines = est.map(({ v, e }) => `• ${m.vehicleTypes[v]}${locale === "fr" ? " : " : ": "}${formatXAF(e.fare_estimate_xaf, locale)}`).join("\n");
    const content = `${fill(m.assistant.priceSample, { km: 5, min: est[0].e.eta_min })}\n${lines}\n\n${m.assistant.topics.prices.answer}`;
    items.push({ title: m.assistant.topics.prices.label, content, language: locale, score: 1 });
  } else if (topic) {
    items.push({ title: m.assistant.topics[topic].label, content: m.assistant.topics[topic].answer, language: locale, score: 0.5 });
  }

  logAIUsage(question.length, items.reduce((n, i) => n + i.content.length, 0));
  return NextResponse.json({ items });
}

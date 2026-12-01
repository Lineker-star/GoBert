import { NextRequest } from "next/server";
import { adminReviews, hideReview } from "@/lib/mock-store";
import { json, bad, body } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";
export async function GET() {
  return json(adminReviews());
}

export async function POST(req: NextRequest) {
  const b = await body<{ id?: string; hidden?: boolean; reason?: string | null }>(req);
  if (!b.id || typeof b.hidden !== "boolean") return bad("invalid request");
  return hideReview(b.id, b.hidden, b.reason ?? null) ? json(true) : bad("a reason is required");
}

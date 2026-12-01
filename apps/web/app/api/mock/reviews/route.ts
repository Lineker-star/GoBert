import { NextRequest } from "next/server";
import { getUser, pendingReviews, rateTransaction, type TransactionKind } from "@/lib/mock-store";
import { json, bad, body } from "@/lib/api-helpers";

const KINDS: TransactionKind[] = ["trip", "rental", "parcel"];

export async function GET(req: NextRequest) {
  return json(pendingReviews(req.nextUrl.searchParams.get("user") ?? ""));
}

export async function POST(req: NextRequest) {
  const b = await body<{ kind?: TransactionKind; id?: string; stars?: number; comment?: string; user?: string }>(req);
  if (!b.kind || !KINDS.includes(b.kind) || !b.id) return bad("invalid transaction");
  if (!b.user || !getUser(b.user)) return bad("sign in required", 401);
  return json({ ok: rateTransaction(b.kind, b.id, b.user, Number(b.stars), String(b.comment ?? "")) });
}

import { NextRequest } from "next/server";
import { providerReviews } from "@/lib/mock-store";
import { json, type RouteCtx } from "@/lib/api-helpers";

export async function GET(req: NextRequest, { params }: RouteCtx) {
  const { id } = await params;
  const n = (k: string, d: number) => Number(req.nextUrl.searchParams.get(k)) || d;
  return json(providerReviews(id, Math.min(50, n("limit", 10)), n("offset", 0)));
}

import { NextRequest } from "next/server";
import { adminSetMedia, reviewProviderMedia } from "@/lib/mock-store";
import { json, bad, body, type RouteCtx } from "@/lib/api-helpers";

export async function PUT(req: NextRequest, { params }: RouteCtx) {
  const { id } = await params;
  const b = await body<{ photo?: string | null; photos?: string[] }>(req);
  const p = adminSetMedia(id, b.photo ?? null, Array.isArray(b.photos) ? b.photos : []);
  return p ? json(p) : bad("not found", 404);
}

export async function POST(req: NextRequest, { params }: RouteCtx) {
  const { id } = await params;
  const b = await body<{ approve?: boolean; reason?: string }>(req);
  const reason = b.reason?.trim() || null;
  if (!b.approve && !reason) return bad("a reason is required");
  return json(reviewProviderMedia(id, !!b.approve, reason));
}

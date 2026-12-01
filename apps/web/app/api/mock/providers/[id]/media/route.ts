import { NextRequest } from "next/server";
import { getProvider, updateProviderMedia } from "@/lib/mock-store";
import { json, bad, body, type RouteCtx } from "@/lib/api-helpers";

export async function POST(req: NextRequest, { params }: RouteCtx) {
  const { id } = await params;
  const b = await body<{ user?: string; photo?: string | null; photos?: string[] }>(req);
  const p = getProvider(id);
  if (!p || !b.user || p.owner_user_id !== b.user) return bad("forbidden", 403);
  const updated = updateProviderMedia(id, b.photo ?? null, Array.isArray(b.photos) ? b.photos : []);
  return updated ? json(updated) : json({ error: "incomplete", missing: ["photos"] }, 422);
}

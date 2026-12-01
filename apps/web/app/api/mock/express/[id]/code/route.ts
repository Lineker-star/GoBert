import { NextRequest } from "next/server";
import { renewParcelCode } from "@/lib/mock-store";
import { json, bad, body, type RouteCtx } from "@/lib/api-helpers";

export async function POST(req: NextRequest, { params }: RouteCtx) {
  const { id } = await params;
  const b = await body<{ user?: string }>(req);
  const parcel = b.user ? renewParcelCode(id, b.user) : null;
  return parcel ? json(parcel) : bad("not found", 404);
}

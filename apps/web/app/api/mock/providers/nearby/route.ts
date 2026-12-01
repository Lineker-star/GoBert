import { NextRequest } from "next/server";
import { nearbyRiders } from "@/lib/mock-store";
import { json, bad } from "@/lib/api-helpers";

export async function GET(req: NextRequest) {
  const n = (k: string) => Number(req.nextUrl.searchParams.get(k) ?? NaN);
  const [lat, lng] = [n("lat"), n("lng")];
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return bad("missing position");
  return json(nearbyRiders({ lat, lng }, Math.min(50_000, Math.max(1000, n("radius") || 15_000))));
}

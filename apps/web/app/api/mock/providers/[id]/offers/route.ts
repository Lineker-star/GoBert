import { NextRequest } from "next/server";
import { getProvider, isShown, toPublicProvider, getRentals, providerReviews } from "@/lib/mock-store";
import { json, bad, type RouteCtx } from "@/lib/api-helpers";

/** Demo equivalent of the provider_offers() RPC (which requires a registered account). */
export async function GET(_req: NextRequest, { params }: RouteCtx) {
  const { id } = await params;
  const p = getProvider(id);
  if (!isShown(p)) return bad("not found", 404);
  return json({
    provider: toPublicProvider(p),
    fleet: getRentals({ provider: id }),
    reviews: providerReviews(id, 20)?.items ?? [],
  });
}

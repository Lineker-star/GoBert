import { NextRequest } from "next/server";
import { searchProviders, type ProviderKind, type ServiceKey } from "@/lib/mock-store";
import { json } from "@/lib/api-helpers";

/** Demo equivalent of search_providers(). */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const [lat, lng] = (sp.get("near") ?? "").split(",").map(Number);
  return json(
    searchProviders({
      city: sp.get("city"),
      service: sp.get("service") as ServiceKey | null,
      kind: sp.get("kind") as ProviderKind | null,
      query: sp.get("query") ?? "",
      online: sp.get("online") === "1",
      near: sp.get("near") && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null,
      limit: Number(sp.get("limit")) || 24,
      offset: Number(sp.get("offset")) || 0,
    }),
  );
}

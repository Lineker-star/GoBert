import { getProviders } from "@/lib/mock-store";
import { json } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";
export async function GET() {
  const all = getProviders();
  return json({ pending: all.filter((p) => p.verification_status === "pending" && !p.is_demo).length, media: all.filter((p) => p.pending_media).length });
}

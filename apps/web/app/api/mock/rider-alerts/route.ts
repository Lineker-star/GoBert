import { NextRequest } from "next/server";
import { inServiceArea } from "@/lib/cities";
import { bad, body, json } from "@/lib/api-helpers";

const VEHICLES = ["moto", "taxi", "tricycle", "truck"];

/** Mock of request_rider_alert(): stores nothing, just says "alert set for 1 hour". */
export async function POST(req: NextRequest) {
  const b = await body<{ lat?: number; lng?: number; vehicle_type?: string }>(req);
  if (!b.vehicle_type || !VEHICLES.includes(b.vehicle_type)) return bad("invalid vehicle_type");
  const p = { lat: Number(b.lat), lng: Number(b.lng) };
  if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) return bad("invalid point");
  if (!inServiceArea(p)) return bad("outside_area", 422);
  return json({ available: false, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
}

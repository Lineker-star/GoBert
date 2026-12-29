import { NextRequest } from "next/server";
import { quoteTrip, type VehicleType } from "@/lib/mock-store";
import { inServiceArea } from "@/lib/cities";
import { bad, body, json } from "@/lib/api-helpers";

const VEHICLES: VehicleType[] = ["moto", "taxi", "tricycle", "truck"];
type Point = { lat: number; lng: number };
const validPoint = (p: Point | undefined): p is Point => !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng);

/** Mock of quote_trip(): a signed price, valid 10 minutes, nothing stored. */
export async function POST(req: NextRequest) {
  const b = await body<{ pickup?: Point; dropoff?: Point; vehicle_type?: VehicleType; distance_m?: number }>(req);
  if (!b.vehicle_type || !VEHICLES.includes(b.vehicle_type)) return bad("invalid vehicle_type");
  if (!validPoint(b.pickup) || !validPoint(b.dropoff)) return bad("invalid pickup or dropoff");
  if (!inServiceArea(b.pickup) || !inServiceArea(b.dropoff)) return bad("outside_area", 422);
  return json(quoteTrip(b.pickup, b.dropoff, b.vehicle_type, Number(b.distance_m) || null));
}

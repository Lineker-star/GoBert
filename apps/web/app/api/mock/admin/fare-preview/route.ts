import { NextRequest } from "next/server";
import { previewFare } from "@/lib/mock-store";
import type { FareRule } from "@/lib/fares";
import { bad, body, json } from "@/lib/api-helpers";

/** Mock of admin_fare_preview(): what a pricing rule would charge, from the same engine. */
export async function POST(req: NextRequest) {
  const b = await body<{ rule?: Partial<FareRule>; km?: number; minutes?: number; night?: boolean }>(req);
  const r = b.rule ?? {};
  const rule: FareRule = {
    base_fare: Number(r.base_fare),
    per_km: Number(r.per_km),
    per_min: Number(r.per_min),
    min_fare: Number(r.min_fare),
    night_multiplier: Number(r.night_multiplier ?? 1),
  };
  const km = Number(b.km);
  const minutes = Number(b.minutes);
  const values = [rule.base_fare, rule.per_km, rule.per_min, rule.min_fare, km, minutes];
  if (values.some((v) => !Number.isFinite(v) || v < 0) || !(rule.night_multiplier >= 1 && rule.night_multiplier <= 3) || km > 1000 || minutes > 1440) {
    return bad("invalid pricing");
  }
  return json(previewFare(rule, km, Math.round(minutes), b.night === true));
}

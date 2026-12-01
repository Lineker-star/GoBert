import { NextRequest } from "next/server";
import { adminCities, adminSaveCity } from "@/lib/mock-store";
import type { City } from "@/lib/cities";
import { json, bad, body } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";
export async function GET() {
  return json(adminCities());
}

export async function POST(req: NextRequest) {
  const b = await body<City & { is_active: boolean }>(req);
  return adminSaveCity(b) ? json(true) : bad("invalid city");
}

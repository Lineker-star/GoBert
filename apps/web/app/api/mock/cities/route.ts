import { listCities } from "@/lib/mock-store";
import { json } from "@/lib/api-helpers";

export const dynamic = "force-dynamic";
export async function GET() {
  return json(listCities());
}

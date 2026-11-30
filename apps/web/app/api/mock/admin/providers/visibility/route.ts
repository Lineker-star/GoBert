import { NextRequest } from "next/server";
import { setVisibility } from "@/lib/mock-store";
import { json, bad, body } from "@/lib/api-helpers";

/** Demo equivalent of the admin_set_visibility() RPC. Returns how many profiles changed. */
export async function POST(req: NextRequest) {
  const b = await body<{ ids?: string[]; visible?: boolean }>(req);
  if (!Array.isArray(b.ids) || b.ids.length === 0 || b.ids.length > 500 || typeof b.visible !== "boolean") return bad("invalid request");
  return json(setVisibility(b.ids, b.visible));
}

import { redirect } from "next/navigation";
import { canonicalPlannerQuery } from "@/lib/vehicle-param";

/**
 * The planner now lives on the home screen; keep old links working. `?service=moto` and
 * `?vehicle=moto` both become the canonical `?vehicle=moto` that the planner reads.
 */
export default async function MapRedirect({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { locale } = await params;
  const sp = await searchParams;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) if (typeof v === "string") q.set(k, v);
  const canonical = canonicalPlannerQuery(q);
  redirect(`/${locale}${canonical.size ? `?${canonical.toString()}` : ""}`);
}

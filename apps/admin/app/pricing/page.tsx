"use client";
import { withRole } from "@/components/RoleGate";
import { useEffect, useState } from "react";
import { Loader2, Moon, Save } from "lucide-react";
import AdminShell from "@/components/AdminShell";
import { Card, PageTitle, VEHICLE_LABEL, fcfa } from "@/components/ui";
import { farePreview, getPricing, setPricing, type FarePreview, type PricingRule } from "@/lib/admin-api";

const DEFAULTS: PricingRule[] = [
  { vehicle_type: "moto", base_fare: 300, per_km: 100, per_min: 25, min_fare: 500, night_multiplier: 1 },
  { vehicle_type: "taxi", base_fare: 500, per_km: 150, per_min: 30, min_fare: 800, night_multiplier: 1 },
  { vehicle_type: "tricycle", base_fare: 400, per_km: 120, per_min: 25, min_fare: 600, night_multiplier: 1 },
  { vehicle_type: "truck", base_fare: 1000, per_km: 300, per_min: 50, min_fare: 2000, night_multiplier: 1 },
];

/** The example trip shown for each rule. */
const SAMPLE = { km: 5, minutes: 12 };
const ITEM_LABEL: Record<string, string> = {
  base: "Prise en charge",
  distance: "Distance",
  time: "Durée",
  night: "Majoration de nuit",
  rounding: "Arrondi",
  minimum: "Complément minimum",
};

type Previews = Record<string, { day: FarePreview | null; night: FarePreview | null }>;

/**
 * Prices come from the server fare engine (fare_compute, used by quotes, bookings, parcels and
 * this preview): max(minimum, (base + per_km × km + per_min × minutes) × night multiplier),
 * rounded half-up to 25 FCFA. The examples below are computed by that engine, not by this page.
 */
function PricingPage() {
  const [rules, setRules] = useState<PricingRule[]>(DEFAULTS);
  const [previews, setPreviews] = useState<Previews>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    getPricing().then((saved) => setRules(DEFAULTS.map((d) => saved.find((s) => s.vehicle_type === d.vehicle_type) ?? d)));
  }, []);

  // Examples recomputed by the server shortly after each change.
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(async () => {
      const list = await Promise.all(
        rules.map(async (r) => {
          const [day, night] = await Promise.all([
            farePreview(r, SAMPLE.km, SAMPLE.minutes, false),
            r.night_multiplier > 1 ? farePreview(r, SAMPLE.km, SAMPLE.minutes, true) : Promise.resolve(null),
          ]);
          return [r.vehicle_type, { day, night }] as const;
        }),
      );
      if (alive) setPreviews(Object.fromEntries(list));
    }, 350);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [rules]);

  const save = async (r: PricingRule) => {
    setBusy(r.vehicle_type);
    setMsg(null);
    const res = await setPricing(r);
    setBusy(null);
    setMsg(res.ok ? `Tarif ${VEHICLE_LABEL[r.vehicle_type]} enregistré.` : res.error ?? "Erreur");
  };

  const upd = (vt: string, k: keyof PricingRule, v: number) =>
    setRules((rs) =>
      rs.map((r) => {
        if (r.vehicle_type !== vt) return r;
        if (k === "night_multiplier") return { ...r, night_multiplier: Math.min(3, Math.max(1, Math.round((Number.isFinite(v) ? v : 1) * 100) / 100)) };
        return { ...r, [k]: Math.max(0, Math.round(Number.isFinite(v) ? v : 0)) };
      }),
    );
  const cell = "h-10 w-full rounded-lg border border-grey px-2 text-sm focus:outline-none focus:border-green";
  const breakdown = (p: FarePreview | null) => (p ? p.items.map((i) => `${ITEM_LABEL[i.code] ?? i.code} ${fcfa(i.amount_xaf)}`).join(" + ") : "");

  return (
    <AdminShell>
      <PageTitle
        title="Tarifs"
        subtitle="Prix = max(minimum, base + prix/km × km + prix/min × minutes), arrondi au plus proche multiple de 25 FCFA (12,5 → 25). S'applique aux nouveaux devis."
      />
      <div className="mb-4 flex gap-3 rounded-xl bg-forest/5 px-4 py-3 text-sm text-charcoal/75">
        <Moon className="mt-0.5 h-4 w-4 shrink-0 text-forest" />
        <div>
          <p>
            <strong>Tarif de nuit</strong> (22 h – 6 h, heure de Douala) : le prix est multiplié par ce coefficient avant l&apos;arrondi. 1 = pas de majoration
            (maximum 3). Les clients voient « Tarif de nuit » et le détail du prix.
          </p>
          <p lang="en" className="mt-1 text-charcoal/55">
            <strong>Night fare</strong> (10 pm – 6 am, Douala time): the price is multiplied by this factor before rounding. 1 = no surcharge (maximum 3).
            Customers see &quot;Night fare&quot; and the price details.
          </p>
        </div>
      </div>
      {msg && <p className="mb-4 rounded-xl bg-green/10 px-4 py-3 text-sm font-semibold text-green">{msg}</p>}
      <Card className="overflow-x-auto">
        <table className="w-full min-w-[860px] text-sm">
          <thead className="bg-ivory text-left text-xs uppercase tracking-wider text-charcoal/50">
            <tr>
              <th className="px-4 py-3">Véhicule</th>
              <th className="px-4 py-3">Base</th>
              <th className="px-4 py-3">/ km</th>
              <th className="px-4 py-3">/ minute</th>
              <th className="px-4 py-3">Minimum</th>
              <th className="px-4 py-3">Nuit ×</th>
              <th className="px-4 py-3">
                Ex. {SAMPLE.km} km, {SAMPLE.minutes} min
              </th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody>
            {rules.map((r) => {
              const p = previews[r.vehicle_type];
              return (
                <tr key={r.vehicle_type} className="border-t border-grey/60 align-top">
                  <td className="px-4 py-3 font-bold">{VEHICLE_LABEL[r.vehicle_type]}</td>
                  {(["base_fare", "per_km", "per_min", "min_fare"] as const).map((k) => (
                    <td key={k} className="px-2 py-2">
                      <input type="number" min={0} className={cell} value={r[k]} onChange={(e) => upd(r.vehicle_type, k, Number(e.target.value))} aria-label={k} />
                    </td>
                  ))}
                  <td className="px-2 py-2">
                    <input
                      type="number"
                      min={1}
                      max={3}
                      step={0.05}
                      className={cell}
                      value={r.night_multiplier}
                      onChange={(e) => upd(r.vehicle_type, "night_multiplier", Number(e.target.value))}
                      aria-label="night_multiplier"
                      title="Tarif de nuit / Night fare (22:00–06:00)"
                    />
                  </td>
                  <td className="px-4 py-3 text-charcoal/65">
                    {p?.day ? (
                      <span title={breakdown(p.day)}>{fcfa(p.day.total_xaf)}</span>
                    ) : (
                      <span aria-hidden className="inline-block h-4 w-16 animate-pulse rounded bg-charcoal/10" />
                    )}
                    {p?.night && (
                      <span className="mt-1 flex items-center gap-1 text-xs text-forest" title={breakdown(p.night)}>
                        <Moon className="h-3 w-3" /> {fcfa(p.night.total_xaf)}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      onClick={() => save(r)}
                      disabled={!!busy}
                      className="inline-flex h-9 items-center gap-1 rounded-lg bg-green px-3 text-xs font-bold text-white disabled:opacity-50"
                    >
                      {busy === r.vehicle_type ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Enregistrer
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
    </AdminShell>
  );
}

export default withRole(PricingPage);

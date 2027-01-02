"use client";
import { withRole } from "@/components/RoleGate";
import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarClock, History, Loader2, Moon, RotateCcw, Save, X } from "lucide-react";
import AdminShell from "@/components/AdminShell";
import { Card, PageTitle, Pill, VEHICLE_LABEL, dt, fcfa } from "@/components/ui";
import { farePreview, getPriceBook, schedulePricing, undoPricing, type FarePreview, type PriceBook, type PriceVersion, type PricingRule } from "@/lib/admin-api";

/** Example trips for the preview (current price vs new price, computed by the server). */
const SAMPLES = [
  { km: 3, minutes: 8, label: "Court · 3 km" },
  { km: 8, minutes: 20, label: "Moyen · 8 km" },
  { km: 15, minutes: 35, label: "Long · 15 km" },
];
const FIELDS = [
  { k: "base_fare", label: "Prise en charge" },
  { k: "per_km", label: "Prix / km" },
  { k: "per_min", label: "Prix / minute" },
  { k: "min_fare", label: "Minimum" },
] as const;

type Row = { label: string; now: FarePreview | null; next: FarePreview | null; nowNight: FarePreview | null; nextNight: FarePreview | null };

function status(v: PriceVersion, currentId: string | null) {
  if (v.cancelled_at) return { text: "Annulé", tone: "bg-charcoal/10 text-charcoal/60" };
  if (v.id === currentId) return { text: "En vigueur", tone: "bg-green/10 text-green" };
  if (new Date(v.effective_from) > new Date()) return { text: "Programmé", tone: "bg-orange/10 text-orange" };
  return { text: "Remplacé", tone: "bg-charcoal/5 text-charcoal/50" };
}

/**
 * Prices are versions: each change starts now or at a chosen date, fares use the version in force
 * (fare_rule in the database), and nothing is ever overwritten. A scheduled change can be
 * cancelled; the price in force can be undone (the previous one comes back as a new version).
 */
function PricingPage() {
  const [book, setBook] = useState<PriceBook[] | null>(null);
  const [vt, setVt] = useState("moto");
  const [draft, setDraft] = useState<PricingRule | null>(null);
  const [when, setWhen] = useState<"now" | "later">("now");
  const [from, setFrom] = useState("");
  const [note, setNote] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    const b = await getPriceBook();
    setBook(b);
    return b;
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const entry = useMemo(() => book?.find((b) => b.vehicle_type === vt) ?? null, [book, vt]);
  // The form starts from the price in force whenever the vehicle or the price book changes.
  useEffect(() => {
    if (entry) setDraft({ ...entry.current });
  }, [entry]);

  // Preview: the same engine as every customer price, shortly after each change.
  useEffect(() => {
    if (!entry || !draft) return;
    let alive = true;
    const timer = setTimeout(async () => {
      const night = entry.current.night_multiplier > 1 || draft.night_multiplier > 1;
      const list = await Promise.all(
        SAMPLES.map(async (s) => {
          const [now, next, nowNight, nextNight] = await Promise.all([
            farePreview(entry.current, s.km, s.minutes, false),
            farePreview(draft, s.km, s.minutes, false),
            night ? farePreview(entry.current, s.km, s.minutes, true) : Promise.resolve(null),
            night ? farePreview(draft, s.km, s.minutes, true) : Promise.resolve(null),
          ]);
          return { label: s.label, now, next, nowNight, nextNight };
        }),
      );
      if (alive) setRows(list);
    }, 350);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [entry, draft]);

  const changed = !!(entry && draft && (["base_fare", "per_km", "per_min", "min_fare", "night_multiplier"] as const).some((k) => Number(entry.current[k]) !== Number(draft[k])));

  const upd = (k: keyof PricingRule, v: number) =>
    setDraft((d) => {
      if (!d) return d;
      if (k === "night_multiplier") return { ...d, night_multiplier: Math.min(3, Math.max(1, Math.round((Number.isFinite(v) ? v : 1) * 100) / 100)) };
      return { ...d, [k]: Math.max(0, Math.round(Number.isFinite(v) ? v : 0)) };
    });

  const save = async () => {
    if (!draft) return;
    if (when === "later" && !from) return setMsg({ ok: false, text: "Choisissez la date et l'heure de début." });
    setBusy("save");
    setMsg(null);
    const res = await schedulePricing(draft, when === "later" ? new Date(from).toISOString() : null, note.trim());
    setBusy(null);
    if (!res.ok) return setMsg({ ok: false, text: res.error ?? "Erreur" });
    setMsg({ ok: true, text: when === "later" ? `Changement programmé pour le ${dt(new Date(from).toISOString())}.` : `Nouveau tarif ${VEHICLE_LABEL[vt]} en vigueur.` });
    setNote("");
    setWhen("now");
    setFrom("");
    await load();
  };

  const undo = async (v: PriceVersion, scheduled: boolean) => {
    const reason = window.prompt(scheduled ? "Motif de l'annulation (conservé dans le journal) :" : "Revenir au tarif précédent — motif (conservé dans le journal) :")?.trim() ?? "";
    if (!reason) return;
    setBusy(v.id);
    setMsg(null);
    const res = await undoPricing(v.id, reason);
    setBusy(null);
    setMsg(res.ok ? { ok: true, text: scheduled ? "Changement programmé annulé." : "Tarif précédent rétabli." } : { ok: false, text: res.error ?? "Erreur" });
    await load();
  };

  const diff = (a: FarePreview | null, b: FarePreview | null) => {
    if (!a || !b) return null;
    const d = b.total_xaf - a.total_xaf;
    if (d === 0) return <span className="text-charcoal/40">=</span>;
    return <span className={d > 0 ? "text-orange" : "text-green"}>{d > 0 ? "+" : "−"}{fcfa(Math.abs(d))}</span>;
  };
  const cell = "h-10 w-full rounded-lg border border-grey px-2 text-sm focus:outline-none focus:border-green";
  const minFrom = new Date(Date.now() + 5 * 60_000 - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

  return (
    <AdminShell>
      <PageTitle
        title="Tarifs"
        subtitle="Prix = max(minimum, (base + prix/km × km + prix/min × minutes) × nuit), arrondi à 25 FCFA. Chaque changement est une version : immédiate ou programmée, avec historique et retour en arrière."
      />
      <div className="mb-4 flex flex-wrap gap-2">
        {["moto", "taxi", "tricycle", "truck"].map((v) => (
          <Pill key={v} active={vt === v} onClick={() => setVt(v)}>
            {VEHICLE_LABEL[v]}
          </Pill>
        ))}
      </div>
      {msg && <p className={`mb-4 rounded-xl px-4 py-3 text-sm font-semibold ${msg.ok ? "bg-green/10 text-green" : "bg-red-50 text-red-600"}`}>{msg.text}</p>}
      {book === null ? (
        <Card className="p-6 text-sm text-charcoal/50">Chargement des tarifs…</Card>
      ) : !entry || !draft ? (
        <Card className="p-6 text-sm text-red-600">Tarifs indisponibles.</Card>
      ) : (
        <div className="grid gap-6 xl:grid-cols-[1.1fr_1fr]">
          <Card className="p-5">
            <h2 className="font-bold">Nouveau tarif — {VEHICLE_LABEL[vt]}</h2>
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
              {FIELDS.map((f) => (
                <label key={f.k} className="text-xs font-semibold text-charcoal/60">
                  {f.label}
                  <input type="number" min={0} className={cell} value={draft[f.k]} onChange={(e) => upd(f.k, Number(e.target.value))} />
                  <span className="text-[11px] font-normal text-charcoal/40">actuel {entry.current[f.k]}</span>
                </label>
              ))}
              <label className="text-xs font-semibold text-charcoal/60" title="22 h – 6 h, heure de Douala">
                <span className="inline-flex items-center gap-1">
                  <Moon className="h-3 w-3" /> Nuit ×
                </span>
                <input type="number" min={1} max={3} step={0.05} className={cell} value={draft.night_multiplier} onChange={(e) => upd("night_multiplier", Number(e.target.value))} />
                <span className="text-[11px] font-normal text-charcoal/40">actuel {entry.current.night_multiplier}</span>
              </label>
            </div>

            <div className="mt-5 overflow-x-auto rounded-xl border border-grey/70">
              <table className="w-full min-w-[420px] text-sm">
                <thead className="bg-ivory text-left text-xs uppercase tracking-wider text-charcoal/50">
                  <tr>
                    <th className="px-3 py-2">Exemple</th>
                    <th className="px-3 py-2">Actuel</th>
                    <th className="px-3 py-2">Nouveau</th>
                    <th className="px-3 py-2">Écart</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.label} className="border-t border-grey/60">
                      <td className="px-3 py-2 font-semibold">{r.label}</td>
                      <td className="px-3 py-2">
                        {r.now ? fcfa(r.now.total_xaf) : "…"}
                        {r.nowNight && <span className="block text-xs text-forest">nuit {fcfa(r.nowNight.total_xaf)}</span>}
                      </td>
                      <td className="px-3 py-2">
                        {r.next ? fcfa(r.next.total_xaf) : "…"}
                        {r.nextNight && <span className="block text-xs text-forest">nuit {fcfa(r.nextNight.total_xaf)}</span>}
                      </td>
                      <td className="px-3 py-2 font-semibold">
                        {diff(r.now, r.next)}
                        {r.nowNight && r.nextNight && <span className="block text-xs">{diff(r.nowNight, r.nextNight)}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <fieldset className="mt-5 space-y-2 text-sm">
              <legend className="mb-1 text-xs font-semibold uppercase tracking-wider text-charcoal/50">Début</legend>
              <label className="flex items-center gap-2">
                <input type="radio" name="when" checked={when === "now"} onChange={() => setWhen("now")} /> Maintenant
              </label>
              <label className="flex flex-wrap items-center gap-2">
                <input type="radio" name="when" checked={when === "later"} onChange={() => setWhen("later")} /> À partir du
                <input
                  type="datetime-local"
                  min={minFrom}
                  value={from}
                  onChange={(e) => {
                    setFrom(e.target.value);
                    setWhen("later");
                  }}
                  className="h-9 rounded-lg border border-grey px-2 text-sm"
                />
              </label>
            </fieldset>
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Note (ex. hausse carburant)" className={`${cell} mt-3`} />
            <button
              onClick={save}
              disabled={!!busy || !changed}
              title={changed ? undefined : "Modifiez au moins une valeur"}
              className="mt-4 inline-flex h-10 items-center gap-2 rounded-xl bg-green px-4 text-sm font-bold text-white disabled:opacity-40"
            >
              {busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" /> : when === "later" ? <CalendarClock className="h-4 w-4" /> : <Save className="h-4 w-4" />}
              {when === "later" ? "Programmer" : "Appliquer maintenant"}
            </button>
            <p className="mt-2 text-xs text-charcoal/50">S&apos;applique aux nouveaux devis ; les courses déjà demandées gardent leur prix. Code d&apos;authentification requis.</p>
          </Card>

          <Card className="p-5">
            <h2 className="flex items-center gap-2 font-bold">
              <History className="h-4 w-4" /> Historique — {VEHICLE_LABEL[vt]}
            </h2>
            {entry.versions.length === 0 ? (
              <p className="mt-3 text-sm text-charcoal/50">Aucune version enregistrée : les tarifs par défaut s&apos;appliquent.</p>
            ) : (
              <ul className="mt-3 divide-y divide-grey/70">
                {entry.versions.map((v) => {
                  const s = status(v, entry.current_id);
                  const scheduled = s.text === "Programmé";
                  const current = s.text === "En vigueur";
                  const hasPrevious = entry.versions.some((o) => o.id !== v.id && !o.cancelled_at && new Date(o.effective_from) <= new Date(v.effective_from));
                  return (
                    <li key={v.id} className="py-3 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold">{dt(v.effective_from)}</span>
                        <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${s.tone}`}>{s.text}</span>
                      </div>
                      <p className="mt-1 text-charcoal/70">
                        {fcfa(v.base_fare)} + {fcfa(v.per_km)}/km + {fcfa(v.per_min)}/min · min {fcfa(v.min_fare)} · nuit ×{v.night_multiplier}
                      </p>
                      <p className="text-xs text-charcoal/45">
                        {v.created_by_name ?? "—"}
                        {v.note ? ` · ${v.note}` : ""}
                      </p>
                      {(scheduled || (current && hasPrevious)) && (
                        <button
                          onClick={() => undo(v, scheduled)}
                          disabled={!!busy}
                          className="mt-2 inline-flex h-8 items-center gap-1 rounded-lg border border-grey px-2 text-xs font-bold text-charcoal/70 hover:border-orange/50 disabled:opacity-40"
                        >
                          {busy === v.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : scheduled ? <X className="h-3.5 w-3.5" /> : <RotateCcw className="h-3.5 w-3.5" />}
                          {scheduled ? "Annuler ce changement" : "Revenir au tarif précédent"}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      )}
    </AdminShell>
  );
}

export default withRole(PricingPage);

"use client";
import { withRole } from "@/components/RoleGate";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Loader2, MapPin, Pause, Pencil, Play, Plus, Search } from "lucide-react";
import AdminShell from "@/components/AdminShell";
import { Card, PageTitle, cx } from "@/components/ui";
import { getCities, saveCity, type AdminCity } from "@/lib/admin-api";

const REGIONS = ["Adamaoua", "Centre", "Est", "Extrême-Nord", "Littoral", "Nord", "Nord-Ouest", "Ouest", "Sud", "Sud-Ouest"];
const TIERS: Record<number, string> = { 1: "Grande ville", 2: "Ville moyenne", 3: "Petite ville" };
const input = "w-full h-11 rounded-xl border border-grey bg-white px-3 text-sm focus:outline-none focus:border-green";

type Form = { name: string; region: string; lat: string; lng: string; radius_km: string; tier: number; is_active: boolean; isNew: boolean };
const EMPTY: Form = { name: "", region: "Centre", lat: "", lng: "", radius_km: "5", tier: 3, is_active: true, isNew: true };
const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function CitiesPage() {
  const [cities, setCities] = useState<AdminCity[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  const load = useCallback(
    () =>
      getCities().then((c) => {
        setFailed(!c);
        if (c) setCities(c);
      }),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const list = useMemo(() => (cities ?? []).filter((c) => plain(`${c.name} ${c.region}`).includes(plain(query.trim()))), [cities, query]);
  const active = (cities ?? []).filter((c) => c.is_active).length;

  const save = async (c: Pick<AdminCity, "name" | "region" | "lat" | "lng" | "radius_km" | "tier" | "is_active">, text: string) => {
    setBusy(true);
    const r = await saveCity(c);
    setBusy(false);
    setMessage({ text: r.ok ? text : `Échec : ${/Cameroon|coordinates/.test(r.error ?? "") ? "les coordonnées doivent être au Cameroun" : r.error ?? "réessayez"}`, ok: r.ok });
    if (r.ok) {
      setForm(null);
      void load();
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    const lat = Number(form.lat.replace(",", "."));
    const lng = Number(form.lng.replace(",", "."));
    const radius_km = Number(form.radius_km.replace(",", "."));
    const name = form.name.trim();
    if (name.length < 2) return setMessage({ text: "Saisissez le nom de la ville.", ok: false });
    if (form.isNew && cities?.some((c) => plain(c.name) === plain(name))) return setMessage({ text: "Cette ville existe déjà : modifiez-la dans la liste.", ok: false });
    if (!form.lat || !form.lng || !(lat >= 1.5 && lat <= 13.2) || !(lng >= 8.3 && lng <= 16.4)) return setMessage({ text: "Saisissez des coordonnées au Cameroun (ex. 3.869 et 11.521).", ok: false });
    if (!(radius_km >= 1 && radius_km <= 60)) return setMessage({ text: "Le rayon doit être entre 1 et 60 km.", ok: false });
    void save({ name, region: form.region, lat, lng, radius_km, tier: form.tier, is_active: form.is_active }, `${name} enregistrée.`);
  };

  const toggle = (c: AdminCity) => {
    if (c.is_active && c.providers > 0 && !window.confirm(`${c.name} a ${c.providers} prestataire(s) publié(s). Mettre la ville en pause ? Ils restent visibles dans « Toutes les villes », mais plus personne ne peut choisir ${c.name}.`)) return;
    void save({ ...c, is_active: !c.is_active }, c.is_active ? `${c.name} est en pause.` : `${c.name} est active.`);
  };

  const edit = (c: AdminCity) => {
    setMessage(null);
    setForm({ name: c.name, region: c.region, lat: String(c.lat), lng: String(c.lng), radius_km: String(c.radius_km), tier: c.tier, is_active: c.is_active, isNew: false });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <AdminShell>
      <PageTitle
        title="Villes"
        subtitle={cities ? `${active} villes actives sur ${cities.length}. Les changements s'appliquent aussitôt dans l'application.` : "Villes desservies par GoBert."}
        action={
          <button
            onClick={() => {
              setMessage(null);
              setForm(EMPTY);
            }}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-green px-4 text-sm font-bold text-white"
          >
            <Plus className="h-4 w-4" /> Ajouter une ville
          </button>
        }
      />
      {message && (
        <p role="status" className={cx("mb-4 rounded-xl px-4 py-3 text-sm font-semibold", message.ok ? "bg-green/10 text-green" : "bg-red-50 text-red-600")}>
          {message.text}
        </p>
      )}

      {form && (
        <Card className="mb-5 p-5">
          <form onSubmit={submit} className="grid gap-3 sm:grid-cols-3">
            <label className="space-y-1 text-xs font-bold text-charcoal/60">
              Nom
              <input className={input} value={form.name} disabled={!form.isNew} onChange={(e) => setForm({ ...form, name: e.target.value.slice(0, 60) })} />
            </label>
            <label className="space-y-1 text-xs font-bold text-charcoal/60">
              Région
              <select className={input} value={form.region} onChange={(e) => setForm({ ...form, region: e.target.value })}>
                {[...new Set([...REGIONS, form.region])].map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs font-bold text-charcoal/60">
              Taille
              <select className={input} value={form.tier} onChange={(e) => setForm({ ...form, tier: Number(e.target.value) })}>
                {[1, 2, 3].map((t) => (
                  <option key={t} value={t}>
                    {TIERS[t]}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs font-bold text-charcoal/60">
              Latitude
              <input className={input} inputMode="decimal" value={form.lat} placeholder="3.869" onChange={(e) => setForm({ ...form, lat: e.target.value })} />
            </label>
            <label className="space-y-1 text-xs font-bold text-charcoal/60">
              Longitude
              <input className={input} inputMode="decimal" value={form.lng} placeholder="11.521" onChange={(e) => setForm({ ...form, lng: e.target.value })} />
            </label>
            <label className="space-y-1 text-xs font-bold text-charcoal/60">
              Rayon de la ville (km)
              <input className={input} inputMode="decimal" value={form.radius_km} onChange={(e) => setForm({ ...form, radius_km: e.target.value })} />
            </label>
            <p className="text-xs text-charcoal/55 sm:col-span-3">
              Les coordonnées du centre-ville se trouvent sur openstreetmap.org (clic droit, « Afficher l&apos;adresse »). Le rayon aide à reconnaître la ville d&apos;un client par GPS.
            </p>
            <div className="flex gap-2 sm:col-span-3">
              <button disabled={busy} className="inline-flex h-10 items-center gap-2 rounded-xl bg-green px-4 text-sm font-bold text-white disabled:opacity-60">
                {busy && <Loader2 className="h-4 w-4 animate-spin" />} Enregistrer
              </button>
              <button type="button" onClick={() => setForm(null)} className="h-10 rounded-xl border border-grey bg-white px-4 text-sm font-semibold">
                Annuler
              </button>
            </div>
          </form>
        </Card>
      )}

      <div className="relative mb-4 w-full sm:w-80">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-charcoal/40" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Ville ou région…" aria-label="Rechercher une ville" className={cx(input, "pl-9")} />
      </div>

      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-ivory text-left text-xs uppercase tracking-wider text-charcoal/50">
            <tr>
              <th className="px-4 py-3">Ville</th>
              <th className="hidden px-4 py-3 md:table-cell">Taille</th>
              <th className="px-4 py-3">Comptes</th>
              <th className="px-4 py-3">Prestataires</th>
              <th className="hidden px-4 py-3 sm:table-cell">En attente</th>
              <th className="px-4 py-3">État</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody>
            {!cities && (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-charcoal/50">
                  {failed ? "Impossible de charger les villes. Rechargez la page." : "Chargement…"}
                </td>
              </tr>
            )}
            {list.map((c) => (
              <tr key={c.name} className="border-t border-grey/60">
                <td className="px-4 py-3">
                  <span className="flex items-center gap-2 font-semibold">
                    <MapPin className="h-4 w-4 text-green" /> {c.name}
                  </span>
                  <span className="text-xs text-charcoal/50">{c.region}</span>
                </td>
                <td className="hidden px-4 py-3 text-charcoal/65 md:table-cell">
                  {TIERS[c.tier]} · {Number(c.radius_km)} km
                </td>
                <td className="px-4 py-3">{c.users}</td>
                <td className="px-4 py-3">
                  {c.providers > 0 ? (
                    <Link href={`/providers?status=approved&city=${encodeURIComponent(c.name)}`} className="font-semibold text-green hover:underline">
                      {c.providers}
                    </Link>
                  ) : (
                    0
                  )}
                </td>
                <td className="hidden px-4 py-3 sm:table-cell">{c.pending}</td>
                <td className="px-4 py-3">
                  <span className={cx("rounded-full px-2.5 py-0.5 text-xs font-semibold", c.is_active ? "bg-green/10 text-green" : "bg-charcoal/5 text-charcoal/60")}>{c.is_active ? "Active" : "En pause"}</span>
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-right">
                  <button onClick={() => edit(c)} className="inline-flex h-9 w-9 items-center justify-center rounded-lg hover:bg-ivory" aria-label={`Modifier ${c.name}`}>
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button onClick={() => toggle(c)} disabled={busy} className="inline-flex h-9 w-9 items-center justify-center rounded-lg hover:bg-ivory disabled:opacity-50" aria-label={c.is_active ? `Mettre ${c.name} en pause` : `Activer ${c.name}`}>
                    {c.is_active ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                  </button>
                </td>
              </tr>
            ))}
            {cities && list.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-charcoal/50">
                  Aucune ville trouvée.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>
      <p className="mt-3 text-xs text-charcoal/45">Coordonnées de départ : © contributeurs OpenStreetMap (ODbL).</p>
    </AdminShell>
  );
}

export default withRole(CitiesPage);

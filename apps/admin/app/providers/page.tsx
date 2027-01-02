"use client";
import { withRole } from "@/components/RoleGate";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ChevronDown, ChevronRight, ImageIcon, Search } from "lucide-react";
import AdminShell from "@/components/AdminShell";
import { ProviderAvatar } from "@/components/Photos";
import { CityFilter } from "@/components/CityFilter";
import { Card, PageTitle, Pill, SERVICE_LABEL, StatusBadge, VEHICLE_LABEL, BUSINESS_LABEL, STATUS_LABEL, KIND_LABEL, dt } from "@/components/ui";
import ExportButton from "@/components/ExportButton";
import { DemoBadge, VisibilityBadge, VisibilityButton, canToggle, isShown } from "@/components/Visibility";
import { getExpiringDocuments, getQueue, type ExpiringDoc, type Provider } from "@/lib/admin-api";

const STATUSES = [
  { key: "", label: "Tous" },
  { key: "pending", label: "En attente" },
  { key: "changes_requested", label: "Modifs demandées" },
  { key: "approved", label: "Approuvés" },
  { key: "rejected", label: "Rejetés" },
  { key: "suspended", label: "Suspendus" },
  { key: "media", label: "Photos à valider" },
];

const fetchList = (status: string, kind: string, city: string) =>
  getQueue(status === "media" ? undefined : status || undefined, kind || undefined, city || undefined, status === "media");
const KINDS = [
  { key: "", label: "Riders & prestataires" },
  { key: "rider", label: "Riders" },
  { key: "business", label: "Prestataires" },
];

const VISIBILITY = [
  { key: "", label: "Toute visibilité" },
  { key: "shown", label: "Visibles par les clients" },
  { key: "hidden", label: "Masqués" },
  { key: "demo", label: "Démonstration" },
];

function ProvidersPage() {
  const [status, setStatus] = useState("pending");
  const [kind, setKind] = useState("");
  const [city, setCity] = useState("");
  const [query, setQuery] = useState("");
  const [list, setList] = useState<Provider[] | null>(null);
  const [visibility, setVisibilityFilter] = useState("");
  const [demo, setDemo] = useState<Provider[]>([]);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.has("city")) setCity(q.get("city") ?? "");
    if (q.has("status")) setStatus(q.get("status") ?? "");
    if (q.has("kind")) {
      setKind(q.get("kind") ?? "");
      if (!q.has("status")) setStatus("");
    }
  }, []);

  // Ignore answers to older filters that arrive late.
  useEffect(() => {
    let current = true;
    setList(null);
    fetchList(status, kind, city).then((l) => current && setList(l));
    return () => {
      current = false;
    };
  }, [status, kind, city]);

  // The demo panel always covers every demo profile, whatever the filters.
  const loadDemo = useCallback(() => getQueue().then((all) => setDemo(all.filter((p) => p.is_demo && canToggle(p)))), []);
  useEffect(() => {
    void loadDemo();
  }, [loadDemo]);

  const onVisibility = (text: string, ok: boolean) => {
    setMessage({ text, ok });
    void loadDemo();
    void fetchList(status, kind, city).then(setList);
  };
  const demoPublic = demo.filter((p) => isShown(p) && p.verification_status === "approved").length;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (list ?? []).filter(
      (p) =>
        visibility === "" ||
        (visibility === "shown" && isShown(p) && p.verification_status === "approved") ||
        (visibility === "hidden" && !isShown(p)) ||
        (visibility === "demo" && p.is_demo),
    ).filter(
      (p) => !q || (p.display_name ?? "").toLowerCase().includes(q) || (p.phone ?? "").includes(q) || (p.vehicle?.plate ?? "").toLowerCase().includes(q) || (p.business?.registration_number ?? "").toLowerCase().includes(q),
    );
  }, [list, query, visibility]);

  return (
    <AdminShell>
      <PageTitle
        title="Vérifications"
        subtitle="Les riders et prestataires ne sont visibles par les clients qu'après approbation."
        action={
          <ExportButton
            name="gobert-prestataires"
            rows={filtered}
            columns={[
              { label: "Nom", value: (p) => p.display_name },
              { label: "Type", value: (p) => KIND_LABEL[p.kind] ?? p.kind },
              { label: "Statut", value: (p) => STATUS_LABEL[p.verification_status] ?? p.verification_status },
              { label: "Visible par les clients", value: (p) => (isShown(p) && p.verification_status === "approved" ? "oui" : "non") },
              { label: "Démonstration", value: (p) => (p.is_demo ? "oui" : "non") },
              { label: "Téléphone", value: (p) => p.phone },
              { label: "Ville", value: (p) => p.city },
              { label: "Services", value: (p) => (p.services ?? []).join(", ") },
              { label: "Véhicule", value: (p) => (p.vehicle ? `${p.vehicle.brand} ${p.vehicle.model} ${p.vehicle.plate}`.trim() : "") },
              { label: "Entreprise", value: (p) => p.business?.name },
              { label: "N° RCCM", value: (p) => p.business?.registration_number },
              { label: "Note", value: (p) => p.rating_avg },
              { label: "Courses", value: (p) => p.trips_completed },
              { label: "Soumis le", value: (p) => p.submitted_at },
              { label: "Décidé le", value: (p) => p.reviewed_at },
            ]}
          />
        }
      />

      <ExpiringDocs />

      {message && (
        <p role="status" className={`mb-4 rounded-xl px-4 py-3 text-sm font-semibold ${message.ok ? "bg-green/10 text-green" : "bg-red-50 text-red-600"}`}>
          {message.text}
        </p>
      )}

      {demo.length > 0 && (
        <Card className="mb-5 flex flex-wrap items-center gap-3 p-4">
          <div className="min-w-0 flex-1 basis-64">
            <p className="flex items-center gap-2 font-bold">
              Profils de démonstration <DemoBadge />
            </p>
            <p className="text-sm text-charcoal/60" data-testid="demo-count">
              {demoPublic === 0
                ? `${demo.length} profils fictifs, aucun visible par les clients.`
                : `${demo.length} profils fictifs, dont ${demoPublic} visible${demoPublic > 1 ? "s" : ""} par les clients.`}
            </p>
          </div>
          <VisibilityButton providers={demo} show label="Tout afficher" onDone={onVisibility} />
          <VisibilityButton providers={demo} show={false} label="Tout masquer" onDone={onVisibility} />
        </Card>
      )}

      <div className="flex flex-wrap gap-2">
        {KINDS.map((k) => (
          <Pill key={k.key} active={kind === k.key} onClick={() => setKind(k.key)}>
            {k.label}
          </Pill>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {STATUSES.map((s) => (
          <button
            key={s.key}
            onClick={() => setStatus(s.key)}
            aria-pressed={status === s.key}
            className={`rounded-lg px-3 h-8 text-xs font-bold transition ${status === s.key ? "bg-green text-white" : "text-charcoal/60 hover:bg-charcoal/5"}`}
          >
            {s.label}
          </button>
        ))}
        <CityFilter value={city} onChange={setCity} className="sm:ml-auto" />
        <select
          value={visibility}
          onChange={(e) => setVisibilityFilter(e.target.value)}
          aria-label="Visibilité"
          className="h-10 rounded-xl border border-grey bg-white px-3 text-sm font-semibold"
        >
          {VISIBILITY.map((v) => (
            <option key={v.key} value={v.key}>
              {v.label}
            </option>
          ))}
        </select>
        <div className="relative w-full sm:w-72">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-charcoal/40" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Nom, téléphone, plaque, RCCM…"
            className="w-full h-10 rounded-xl border border-grey bg-white pl-9 pr-3 text-sm focus:outline-none focus:border-green"
          />
        </div>
      </div>

      <Card className="mt-5 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-ivory text-left text-xs uppercase tracking-wider text-charcoal/50">
              <tr>
                <th className="px-4 py-3">Nom</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3 hidden md:table-cell">Véhicule / activité</th>
                <th className="px-4 py-3 hidden lg:table-cell">Services</th>
                <th className="px-4 py-3 hidden md:table-cell">Soumis le</th>
                <th className="px-4 py-3">Statut</th>
                <th className="px-4 py-3">Visibilité</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {list === null && (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-charcoal/40">
                    Chargement…
                  </td>
                </tr>
              )}
              {filtered.map((p) => (
                <tr key={p.id} className="border-t border-grey/60 hover:bg-ivory/50">
                  <td className="px-4 py-3">
                    <Link href={`/providers/${p.id}`} className="flex items-center gap-3">
                      <ProviderAvatar provider={p} />
                      <span>
                        <span className="flex items-center gap-2 font-semibold">
                          {p.display_name} {p.is_demo && <DemoBadge />}
                          {p.pending_media && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-orange/15 px-2 py-0.5 text-[11px] font-bold text-[#B25E0B]">
                              <ImageIcon className="h-3 w-3" /> Photos à valider
                            </span>
                          )}
                        </span>
                        <span className="block text-xs text-charcoal/50">
                          {p.phone} · {p.city}
                        </span>
                      </span>
                    </Link>
                  </td>
                  <td className="px-4 py-3">
                    <span className={`rounded-lg px-2 py-0.5 text-[11px] font-bold ${p.kind === "rider" ? "bg-orange/15 text-[#B25E0B]" : "bg-forest/10 text-forest"}`}>
                      {p.kind === "rider" ? "Rider" : "Prestataire"}
                    </span>
                  </td>
                  <td className="px-4 py-3 hidden md:table-cell text-charcoal/65">
                    {p.vehicle ? `${VEHICLE_LABEL[p.vehicle.type] ?? p.vehicle.type} · ${p.vehicle.brand} ${p.vehicle.model} · ${p.vehicle.plate}` : p.business ? BUSINESS_LABEL[p.business.type] ?? p.business.type : "—"}
                  </td>
                  <td className="px-4 py-3 hidden lg:table-cell text-charcoal/65">{p.services.map((s) => SERVICE_LABEL[s] ?? s).join(", ")}</td>
                  <td className="px-4 py-3 hidden md:table-cell text-charcoal/55">{dt(p.submitted_at)}</td>
                  <td className="px-4 py-3">
                    <StatusBadge status={p.verification_status} />
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <VisibilityBadge provider={p} />
                      {canToggle(p) && <VisibilityButton providers={[p]} show={!isShown(p)} onDone={onVisibility} />}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <Link href={`/providers/${p.id}`} className="inline-flex items-center gap-1 font-semibold text-green">
                      Examiner <ChevronRight className="w-4 h-4" />
                    </Link>
                  </td>
                </tr>
              ))}
              {list !== null && filtered.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-charcoal/45">
                    Aucun dossier pour ce filtre.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </AdminShell>
  );
}


/** Documents whose expiry date (entered by a verifier) is within 30 days or already passed. */
function ExpiringDocs() {
  const [docs, setDocs] = useState<ExpiringDoc[] | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    void getExpiringDocuments(30).then(setDocs);
  }, []);
  if (!docs || docs.length === 0) return null;
  const expired = docs.filter((d) => d.expired).length;
  return (
    <Card className="mb-4 border-orange/40 bg-orange/5">
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-bold">
        <AlertTriangle className="h-4 w-4 text-orange" />
        {docs.length} document(s) expirent dans 30 jours{expired ? ` — dont ${expired} déjà expiré(s)` : ""}
        <ChevronDown className={`ml-auto h-4 w-4 transition ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <ul className="divide-y divide-grey/70 border-t border-grey/70 text-sm">
          {docs.map((d) => (
            <li key={d.document} className="flex flex-wrap items-center gap-3 px-4 py-2">
              <span className={`rounded-lg px-2 py-0.5 text-xs font-bold ${d.expired ? "bg-red-50 text-red-600" : "bg-orange/15 text-[#B25E0B]"}`}>
                {d.expired ? "Expiré" : "Expire"} le {d.expires_on}
              </span>
              <span className="text-charcoal/60">{d.doc_type}</span>
              <Link href={`/providers/${d.provider_id}`} className="font-semibold text-green hover:underline">
                {d.name}
              </Link>
              <StatusBadge status={d.status} />
              <span className="text-xs text-charcoal/45">{d.city}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default withRole(ProvidersPage);

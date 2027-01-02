"use client";
import { withRole } from "@/components/RoleGate";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { MapPin, Phone, Siren } from "lucide-react";
import AdminShell from "@/components/AdminShell";
import { Card, PageTitle, Pill, cx, dt, fcfa } from "@/components/ui";
import {
  getIncident,
  getIncidents,
  updateIncident,
  type Incident,
  type IncidentDetail,
  type IncidentKind,
  type IncidentStatus,
} from "@/lib/admin-api";

const KIND: Record<IncidentKind, string> = {
  sos: "SOS",
  dispute: "Litige",
  safety: "Comportement dangereux",
  lost_item: "Objet perdu",
  accident: "Accident",
  other: "Autre",
};
const STATUS: Record<IncidentStatus, { label: string; tone: string }> = {
  open: { label: "Nouveau", tone: "bg-red-50 text-red-700" },
  in_progress: { label: "En cours", tone: "bg-orange/15 text-orange" },
  resolved: { label: "Résolu", tone: "bg-green/10 text-green" },
  closed: { label: "Clos", tone: "bg-charcoal/5 text-charcoal/60" },
};
const FILTERS = [
  { key: "active", label: "À traiter" },
  { key: "resolved", label: "Résolus" },
  { key: "closed", label: "Clos" },
  { key: "all", label: "Tous" },
] as const;
const SIDE = { customer: "Client", provider: "Prestataire" } as const;

function IncidentsPage() {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["key"]>("active");
  const [list, setList] = useState<Incident[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  const load = useCallback(
    () =>
      getIncidents(filter).then((r) => {
        setFailed(!r);
        setList(r ?? []);
      }),
    [filter],
  );
  useEffect(() => {
    setList(null);
    void load();
    const id = setInterval(() => void load(), 15_000);
    return () => clearInterval(id);
  }, [load]);

  return (
    <AdminShell>
      <PageTitle
        title="Incidents et SOS"
        subtitle="Signalements des clients et des riders, et alertes SOS pendant les courses. Prenez le dossier en charge, notez ce que vous faites, puis résolvez-le : la personne reçoit la résolution."
      />
      <div className="mb-4 flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <Pill key={f.key} active={filter === f.key} onClick={() => setFilter(f.key)}>
            {f.label}
          </Pill>
        ))}
      </div>
      {failed && <p className="mb-4 text-sm text-red-600">Impossible de charger les incidents (migration 0028 appliquée ?).</p>}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <Card className="divide-y divide-grey/60">
          {list === null && <p className="px-4 py-8 text-center text-charcoal/40">Chargement…</p>}
          {list?.length === 0 && <p className="px-4 py-8 text-center text-charcoal/40">Aucun incident.</p>}
          {list?.map((i) => (
            <button
              key={i.id}
              onClick={() => setSelected(i.id)}
              aria-current={selected === i.id ? "true" : undefined}
              className={cx("flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-ivory", selected === i.id && "bg-ivory")}
            >
              {i.kind === "sos" ? (
                <Siren className={cx("mt-0.5 h-5 w-5 shrink-0 text-red-600", i.status === "open" && "animate-pulse")} />
              ) : (
                <span className={cx("mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full", i.priority === "normal" ? "bg-charcoal/25" : "bg-orange")} />
              )}
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{KIND[i.kind]}</span>
                  <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-bold", STATUS[i.status].tone)}>{STATUS[i.status].label}</span>
                  {i.assigned_to_name && <span className="text-xs text-charcoal/50">· {i.assigned_to_me ? "vous" : i.assigned_to_name}</span>}
                </span>
                <span className="block truncate text-sm text-charcoal/60">{i.kind === "sos" ? `${i.reporter_name ?? "—"} (${i.reporter_side ? SIDE[i.reporter_side] : "—"})` : i.description}</span>
                <span className="block text-xs text-charcoal/45">{dt(i.created_at)}</span>
              </span>
            </button>
          ))}
        </Card>
        <div>
          {selected ? (
            <IncidentFile key={selected} id={selected} onChanged={() => void load()} />
          ) : (
            <Card className="p-6 text-sm text-charcoal/50">Choisissez un incident dans la liste.</Card>
          )}
        </div>
      </div>
    </AdminShell>
  );
}

function IncidentFile({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [d, setD] = useState<IncidentDetail | null | undefined>(undefined);
  const [note, setNote] = useState("");
  const [resolution, setResolution] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  const load = useCallback(() => getIncident(id).then((r) => setD(r)), [id]);
  useEffect(() => {
    void load();
  }, [load]);

  if (d === undefined) return <Card className="p-6 text-charcoal/40">Chargement…</Card>;
  if (d === null) return <Card className="p-6 text-red-600">Incident introuvable.</Card>;
  const done = d.status === "resolved" || d.status === "closed";

  const act = async (change: Parameters<typeof updateIncident>[1], ok: string) => {
    setBusy(true);
    const r = await updateIncident(d.id, change);
    setBusy(false);
    setMessage(r.ok ? { text: ok, ok: true } : { text: r.error ?? "Échec, réessayez.", ok: false });
    if (r.ok) {
      setNote("");
      if (change.status) setResolution("");
      void load();
      onChanged();
    }
  };

  return (
    <Card className="space-y-5 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-extrabold">{KIND[d.kind]}</h2>
        <span className={cx("rounded-full px-2 py-0.5 text-xs font-bold", STATUS[d.status].tone)}>{STATUS[d.status].label}</span>
        {d.priority !== "normal" && <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-bold text-red-700">{d.priority === "urgent" ? "Urgent" : "Prioritaire"}</span>}
        <span className="ml-auto text-xs text-charcoal/45">Réf. {d.id.slice(0, 8)} · {dt(d.created_at)}</span>
      </div>

      {message && (
        <p role="status" className={cx("rounded-xl px-4 py-3 text-sm", message.ok ? "bg-green/10 text-green" : "bg-red-50 text-red-600")}>
          {message.text}
        </p>
      )}

      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-charcoal/50">Signalé par</dt>
          <dd className="font-semibold">
            {d.reporter_name ?? "—"} {d.reporter_side && <span className="font-normal text-charcoal/55">({SIDE[d.reporter_side]})</span>}
          </dd>
          {d.reporter_phone && (
            <a href={`tel:${d.reporter_phone}`} className="inline-flex items-center gap-1 text-green hover:underline">
              <Phone className="h-3.5 w-3.5" /> {d.reporter_phone}
            </a>
          )}
        </div>
        <div>
          <dt className="text-xs text-charcoal/50">Prestataire</dt>
          <dd>
            {d.provider_id ? (
              <Link href={`/providers/${d.provider_id}`} className="font-semibold text-green hover:underline">
                {d.provider_name ?? "Prestataire"}
              </Link>
            ) : (
              "—"
            )}
          </dd>
          {d.booking?.provider_phone && (
            <a href={`tel:${d.booking.provider_phone}`} className="inline-flex items-center gap-1 text-green hover:underline">
              <Phone className="h-3.5 w-3.5" /> {d.booking.provider_phone}
            </a>
          )}
        </div>
        {d.lat != null && d.lng != null && (
          <div className="sm:col-span-2">
            <dt className="text-xs text-charcoal/50">Position au moment de l&apos;alerte</dt>
            <a
              href={`https://www.openstreetmap.org/?mlat=${d.lat}&mlon=${d.lng}#map=17/${d.lat}/${d.lng}`}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-1 font-semibold text-green hover:underline"
            >
              <MapPin className="h-4 w-4" /> {d.lat.toFixed(5)}, {d.lng.toFixed(5)} (ouvrir la carte)
            </a>
          </div>
        )}
      </dl>

      {d.description && d.kind !== "sos" && <p className="whitespace-pre-wrap rounded-xl bg-ivory p-3 text-sm">{d.description}</p>}

      {d.booking && (
        <div className="rounded-xl border border-grey/70 p-3 text-sm">
          <p className="mb-1 text-xs font-bold uppercase tracking-wider text-charcoal/45">Course</p>
          <p>
            {d.booking.pickup ?? "—"} → {d.booking.dropoff ?? "—"}
          </p>
          <p className="text-charcoal/55">
            {dt(d.booking.created_at)} · {d.booking.status} · {d.booking.fare_xaf != null ? fcfa(d.booking.fare_xaf) : "—"}
            {d.booking.passenger_name ? ` · client ${d.booking.passenger_name}` : ""}
          </p>
        </div>
      )}

      {d.others.length > 0 && (
        <div className="text-sm">
          <p className="mb-1 text-xs font-bold uppercase tracking-wider text-charcoal/45">Autres incidents avec ce prestataire</p>
          <ul className="space-y-0.5 text-charcoal/65">
            {d.others.map((o) => (
              <li key={o.id}>
                {dt(o.created_at, false)} · {KIND[o.kind]} · {STATUS[o.status].label}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <p className="mb-2 text-xs font-bold uppercase tracking-wider text-charcoal/45">Notes</p>
        {d.notes.length === 0 && <p className="text-sm text-charcoal/45">Aucune note.</p>}
        <ul className="space-y-2">
          {d.notes.map((n) => (
            <li key={n.id} className="rounded-xl bg-ivory p-3 text-sm">
              <p className="whitespace-pre-wrap">{n.body}</p>
              <p className="mt-1 text-xs text-charcoal/45">
                {n.author ?? "—"} · {dt(n.at)}
              </p>
            </li>
          ))}
        </ul>
        <label className="mt-3 block text-sm">
          <span className="sr-only">Nouvelle note</span>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={1000}
            placeholder="Ce que vous avez fait ou appris (appel, vérification…)"
            className="min-h-[70px] w-full rounded-xl border border-grey bg-white px-3 py-2"
          />
        </label>
        <div className="mt-2 flex flex-wrap gap-2">
          {d.status === "open" && (
            <button onClick={() => act({ take: true, note: note.trim() || undefined }, "Dossier pris en charge.")} disabled={busy} className="rounded-xl bg-forest px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
              Prendre en charge
            </button>
          )}
          <button
            onClick={() => act({ note: note.trim() }, "Note ajoutée.")}
            disabled={busy || note.trim().length === 0}
            className="rounded-xl border border-grey px-4 py-2 text-sm font-semibold disabled:opacity-40"
          >
            Ajouter la note
          </button>
        </div>
      </div>

      <div className="border-t border-grey/60 pt-4">
        {done ? (
          <>
            <p className="text-xs font-bold uppercase tracking-wider text-charcoal/45">Résolution envoyée</p>
            <p className="mt-1 whitespace-pre-wrap text-sm">{d.resolution}</p>
            <button onClick={() => act({ status: "in_progress" }, "Dossier rouvert.")} disabled={busy} className="mt-3 rounded-xl border border-grey px-4 py-2 text-sm font-semibold disabled:opacity-40">
              Rouvrir
            </button>
          </>
        ) : (
          <>
            <label className="block text-sm">
              <span className="mb-1 block text-xs font-bold uppercase tracking-wider text-charcoal/45">Résolution (envoyée à la personne)</span>
              <textarea
                value={resolution}
                onChange={(e) => setResolution(e.target.value)}
                maxLength={1000}
                className="min-h-[70px] w-full rounded-xl border border-grey bg-white px-3 py-2"
              />
            </label>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                onClick={() => act({ status: "resolved", resolution: resolution.trim(), note: note.trim() || undefined }, "Incident résolu, la personne est prévenue.")}
                disabled={busy || resolution.trim().length < 5}
                className="rounded-xl bg-green px-4 py-2 text-sm font-bold text-white disabled:opacity-40"
              >
                Résoudre
              </button>
              <button
                onClick={() => act({ status: "closed", resolution: resolution.trim(), note: note.trim() || undefined }, "Incident clos, la personne est prévenue.")}
                disabled={busy || resolution.trim().length < 5}
                className="rounded-xl border border-grey px-4 py-2 text-sm font-semibold disabled:opacity-40"
              >
                Clore sans suite
              </button>
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

export default withRole(IncidentsPage);

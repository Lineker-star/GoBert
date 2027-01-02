"use client";
import { withRole } from "@/components/RoleGate";
import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Banknote, Bike, Building2, CalendarDays, KeyRound, Package, ShieldCheck, Users } from "lucide-react";
import AdminShell from "@/components/AdminShell";
import { Card, PageTitle, StatusBadge, dt, fcfa } from "@/components/ui";
import { getLive, getOverview, getQueue, getStats, type DayStat, type Live, type Overview, type Provider } from "@/lib/admin-api";
import TrendChart from "@/components/TrendChart";
import { useAdmin } from "@/lib/supabase";
import ExportButton from "@/components/ExportButton";

const DECISION_STATUS: Record<string, string> = { approve: "approved", reject: "rejected", request_changes: "changes_requested", suspend: "suspended" };

function OverviewPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [live, setLive] = useState<Live | null>(null);
  const [queue, setQueue] = useState<Provider[]>([]);
  const [days, setDays] = useState(14);
  // The verification queue is for support and verifiers (admin_queue); finance does not see it.
  const role = useAdmin()?.role ?? null;
  const seesQueue = role !== "finance";
  const [stats, setStats] = useState<DayStat[] | null | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    const load = () => getStats(days).then((s) => alive && setStats(s));
    load();
    const id = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [days]);

  useEffect(() => {
    const load = () => {
      getOverview().then(setData);
      getLive().then(setLive);
      if (seesQueue) getQueue("pending").then(setQueue);
    };
    load();
    const id = setInterval(load, 15_000);
    return () => clearInterval(id);
  }, [seesQueue]);

  const o = data?.overview;
  const tiles = [
    { label: "En attente de vérification", value: o?.pending ?? "—", Icon: ShieldCheck, tone: "bg-orange text-white", href: "/providers?status=pending" },
    { label: "Riders vérifiés", value: o ? `${o.riders.approved} / ${o.riders.total}` : "—", Icon: Bike, tone: "bg-green text-white", href: "/providers?kind=rider" },
    { label: "Prestataires vérifiés", value: o ? `${o.businesses.approved} / ${o.businesses.total}` : "—", Icon: Building2, tone: "bg-forest text-white", href: "/providers?kind=business" },
    { label: "Comptes inscrits", value: o?.users.total ?? "—", Icon: Users, tone: "bg-green/10 text-green", href: "/users" },
    { label: "Courses aujourd'hui", value: o?.bookings_today ?? "—", Icon: CalendarDays, tone: "bg-green/10 text-green", href: "/activity" },
    { label: "Revenu des courses (jour)", value: fcfa(o?.revenue_today_xaf), Icon: Banknote, tone: "bg-green/10 text-green", href: "/activity" },
    { label: "Locations à traiter", value: o?.rentals_open ?? "—", Icon: KeyRound, tone: "bg-orange/15 text-[#B25E0B]", href: "/activity?tab=rentals" },
    { label: "Colis en cours", value: o?.parcels_open ?? "—", Icon: Package, tone: "bg-orange/15 text-[#B25E0B]", href: "/activity?tab=parcels" },
  ];

  const wait = live?.avg_wait_s_24h;
  const liveTiles = [
    { label: "Riders en ligne", value: live?.online_riders ?? "—", href: "/providers?kind=rider" },
    { label: "Demandes ouvertes", value: live?.open_requests ?? "—", href: "/activity", alert: (live?.open_requests ?? 0) > 0 },
    { label: "Courses en cours", value: live?.active_trips ?? "—", href: "/activity" },
    {
      label: "Sans réponse (24 h)",
      value: live ? (live.unanswered_rate_24h === null ? "—" : `${live.unanswered_rate_24h} %`) : "—",
      sub: live ? `${live.unanswered_24h} sur ${live.requests_24h}` : "",
      href: "/activity",
      alert: (live?.unanswered_rate_24h ?? 0) >= 20,
    },
    { label: "Attente moyenne (24 h)", value: wait == null ? "—" : wait < 60 ? `${wait} s` : `${Math.round(wait / 60)} min`, href: "/activity" },
    { label: "Revenu du jour", value: live ? fcfa(live.revenue_today_xaf) : "—", sub: live ? `${live.completed_today} course(s) terminée(s)` : "", href: "/activity" },
    { label: "Dossiers à vérifier", value: live?.pending_verifications ?? "—", href: "/providers?status=pending", alert: (live?.pending_verifications ?? 0) > 0 },
    { label: "Signalements ouverts", value: live?.open_flags ?? "—", href: "/flags", alert: (live?.open_flags ?? 0) > 0 },
    {
      label: "Incidents ouverts",
      value: live?.open_incidents ?? "—",
      sub: live?.open_sos ? `dont ${live.open_sos} SOS` : "",
      href: "/incidents",
      alert: (live?.open_incidents ?? 0) > 0,
    },
  ];

  return (
    <AdminShell>
      <PageTitle title="Vue d'ensemble" subtitle="Activité de la plateforme en temps réel (rafraîchie toutes les 15 s)." />

      <Card className="mb-6 p-4">
        <div className="mb-3 flex items-center gap-2">
          <span className="relative flex h-2.5 w-2.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green opacity-60" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-green" />
          </span>
          <h2 className="text-sm font-bold">En direct</h2>
          <span className="text-xs text-charcoal/45">{live ? `mis à jour à ${new Date(live.at).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}` : "chargement…"}</span>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-9">
          {liveTiles.map((t) => (
            <Link key={t.label} href={t.href} className={`rounded-xl px-3 py-2 transition hover:bg-ivory ${t.alert ? "bg-orange/10" : ""}`}>
              <p className="text-xl font-extrabold">{t.value}</p>
              <p className="text-xs text-charcoal/55">{t.label}</p>
              {t.sub && <p className="text-[11px] text-charcoal/40">{t.sub}</p>}
            </Link>
          ))}
        </div>
      </Card>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {tiles.map(({ label, value, Icon, tone, href }) => (
          <Link key={label} href={href}>
            <Card className="p-4 h-full transition hover:shadow-md hover:border-green/30">
              <span className={`flex h-10 w-10 items-center justify-center rounded-xl ${tone}`}>
                <Icon className="w-5 h-5" />
              </span>
              <p className="mt-3 text-2xl font-extrabold">{value}</p>
              <p className="text-xs text-charcoal/55">{label}</p>
            </Card>
          </Link>
        ))}
      </div>

      <Card className="mt-6 p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-bold">Tendances</h2>
            <p className="text-xs text-charcoal/50">Par jour, heure du Cameroun.</p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              aria-label="Période"
              className="h-10 rounded-xl border border-grey bg-white px-3 text-sm font-semibold"
            >
              <option value={7}>7 jours</option>
              <option value={14}>14 jours</option>
              <option value={30}>30 jours</option>
              <option value={90}>90 jours</option>
            </select>
            <ExportButton
              name={`gobert-statistiques-${days}j`}
              rows={stats}
              columns={[
                { label: "Jour", value: (d) => d.day },
                { label: "Courses", value: (d) => d.trips },
                { label: "Terminées", value: (d) => d.completed },
                { label: "Annulées/expirées", value: (d) => d.cancelled },
                { label: "Revenu (FCFA)", value: (d) => d.revenue_xaf },
                { label: "Locations", value: (d) => d.rentals },
                { label: "Colis", value: (d) => d.parcels },
                { label: "Inscriptions", value: (d) => d.signups },
                { label: "Dossiers soumis", value: (d) => d.applications },
              ]}
            />
          </div>
        </div>
        {stats === undefined ? (
          <div className="h-56 animate-pulse rounded-xl bg-ivory" />
        ) : stats === null ? (
          <p className="rounded-xl bg-ivory p-4 text-sm text-charcoal/60">
            Statistiques indisponibles. Appliquez la migration <code>202611260005_admin_stats.sql</code> sur la base Supabase.
          </p>
        ) : (
          <TrendChart
            data={stats}
            series={[
              { key: "trips", label: "Courses", color: "#087C55" },
              { key: "revenue_xaf", label: "Revenu", color: "#123D32", format: fcfa },
              { key: "signups", label: "Inscriptions", color: "#F28C28" },
              { key: "applications", label: "Dossiers", color: "#B25E0B" },
              { key: "rentals", label: "Locations", color: "#0E9F6E" },
              { key: "parcels", label: "Colis", color: "#64748B" },
            ]}
          />
        )}
      </Card>

      {o && (
        <Card className="mt-6 p-5">
          <p className="text-sm font-bold">Répartition des comptes</p>
          <div className="mt-3 flex h-3 overflow-hidden rounded-full bg-grey">
            {(["customer", "rider", "business"] as const).map((r, i) => (
              <div
                key={r}
                className={i === 0 ? "bg-green" : i === 1 ? "bg-orange" : "bg-forest"}
                style={{ width: `${o.users.total ? (o.users[r] / o.users.total) * 100 : 0}%` }}
              />
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-4 text-xs text-charcoal/65">
            <span><span className="inline-block h-2 w-2 rounded-full bg-green mr-1.5" />Clients {o.users.customer}</span>
            <span><span className="inline-block h-2 w-2 rounded-full bg-orange mr-1.5" />Riders {o.users.rider}</span>
            <span><span className="inline-block h-2 w-2 rounded-full bg-forest mr-1.5" />Prestataires {o.users.business}</span>
          </div>
        </Card>
      )}

      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        {seesQueue && (
        <Card>
          <div className="flex items-center justify-between p-5 pb-3">
            <h2 className="font-bold">File de vérification</h2>
            <Link href="/providers?status=pending" className="inline-flex items-center gap-1 text-sm font-semibold text-green">
              Tout voir <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
          {queue.length === 0 ? (
            <p className="px-5 pb-5 text-sm text-charcoal/50">Aucun dossier en attente. 🎉</p>
          ) : (
            <ul className="divide-y divide-grey/70">
              {queue.slice(0, 6).map((p) => (
                <li key={p.id}>
                  <Link href={`/providers/${p.id}`} className="flex items-center gap-3 px-5 py-3 hover:bg-ivory/60">
                    <span className={`rounded-lg px-2 py-0.5 text-[11px] font-bold ${p.kind === "rider" ? "bg-orange/15 text-[#B25E0B]" : "bg-forest/10 text-forest"}`}>
                      {p.kind === "rider" ? "Rider" : "Prestataire"}
                    </span>
                    <span className="flex-1 truncate text-sm font-semibold">{p.display_name}</span>
                    <span className="text-xs text-charcoal/45">{dt(p.submitted_at)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        )}

        <Card>
          <h2 className="p-5 pb-3 font-bold">Dernières décisions</h2>
          {(data?.audit.length ?? 0) === 0 ? (
            <p className="px-5 pb-5 text-sm text-charcoal/50">Aucune décision pour le moment.</p>
          ) : (
            <ul className="divide-y divide-grey/70">
              {data!.audit
                .slice()
                .reverse()
                .slice(0, 8)
                .map((a) => (
                  <li key={a.id} className="flex items-center gap-3 px-5 py-3 text-sm">
                    <StatusBadge status={DECISION_STATUS[a.decision] ?? a.decision} />
                    <Link href={`/providers/${a.provider_id}`} className="flex-1 truncate text-charcoal/70 hover:text-green">
                      {a.reason || "—"}
                    </Link>
                    <span className="text-xs text-charcoal/45">{dt(a.at)}</span>
                  </li>
                ))}
            </ul>
          )}
        </Card>
      </div>
    </AdminShell>
  );
}

export default withRole(OverviewPage);

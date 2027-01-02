"use client";
import { withRole } from "@/components/RoleGate";
import { useCallback, useEffect, useState } from "react";
import { Archive, Bike, Car, Loader2, Megaphone, Package } from "lucide-react";
import AdminShell from "@/components/AdminShell";
import { Card, PageTitle, dt } from "@/components/ui";
import { getAppFlags, getRetention, setAppFlag, type AppFlag as Flag, type Retention } from "@/lib/admin-api";

const SERVICES: { key: Flag["key"]; label: string; Icon: typeof Car }[] = [
  { key: "rides", label: "Courses (moto, taxi, tricycle, camion)", Icon: Bike },
  { key: "rentals", label: "Locations de véhicules", Icon: Car },
  { key: "parcels", label: "Colis", Icon: Package },
];

/**
 * Switches that change what every customer sees: the maintenance banner and the services that
 * accept new requests. A paused service is refused by the database itself, not only hidden.
 * Super admin only; each change needs a reason and a fresh authenticator code and is logged.
 */
function SystemPage() {
  const [flags, setFlags] = useState<Flag[] | null>(null);
  const [retention, setRetention] = useState<Retention | null>(null);
  const [fr, setFr] = useState("");
  const [en, setEn] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    const [f, r] = await Promise.all([getAppFlags(), getRetention()]);
    setFlags(f);
    setRetention(r);
    const m = f?.find((x) => x.key === "maintenance");
    if (m) {
      setFr(m.payload.message_fr ?? "");
      setEn(m.payload.message_en ?? "");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const change = async (key: Flag["key"], enabled: boolean, payload: Flag["payload"] | null, what: string) => {
    const reason = window.prompt(`Motif (${what}) — conservé dans le journal :`)?.trim() ?? "";
    if (!reason) return;
    setBusy(key);
    setMsg(null);
    const r = await setAppFlag(key, enabled, payload, reason);
    setBusy(null);
    setMsg(r.ok ? { ok: true, text: "Modification enregistrée. Les applications l'affichent dans la minute." } : { ok: false, text: r.error ?? "Erreur" });
    await load();
  };

  const m = flags?.find((x) => x.key === "maintenance");
  const field = "w-full rounded-xl border border-grey px-3 py-2 text-sm focus:border-green focus:outline-none";

  return (
    <AdminShell>
      <PageTitle title="Système" subtitle="Bandeau d'information, services ouverts et conservation des pièces d'identité." />
      {msg && <p className={`mb-4 rounded-xl px-4 py-3 text-sm font-semibold ${msg.ok ? "bg-green/10 text-green" : "bg-red-50 text-red-600"}`}>{msg.text}</p>}
      {flags === null ? (
        <Card className="p-6 text-sm text-charcoal/50">Chargement…</Card>
      ) : (
        <div className="grid gap-6 xl:grid-cols-2">
          <Card className="p-5">
            <h2 className="flex items-center gap-2 font-bold">
              <Megaphone className="h-4 w-4" /> Bandeau de maintenance
              <span className={`ml-auto rounded-full px-2 py-0.5 text-xs font-bold ${m?.enabled ? "bg-orange/10 text-orange" : "bg-charcoal/5 text-charcoal/50"}`}>
                {m?.enabled ? "Affiché" : "Masqué"}
              </span>
            </h2>
            <p className="mt-1 text-xs text-charcoal/50">Affiché en haut du site et de l&apos;application pour tout le monde.</p>
            <label className="mt-4 block text-xs font-semibold text-charcoal/60">
              Message (français, obligatoire)
              <textarea value={fr} onChange={(e) => setFr(e.target.value)} maxLength={280} rows={2} className={field} />
            </label>
            <label className="mt-3 block text-xs font-semibold text-charcoal/60">
              Message (anglais)
              <textarea value={en} onChange={(e) => setEn(e.target.value)} maxLength={280} rows={2} className={field} />
            </label>
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                onClick={() => change("maintenance", true, { message_fr: fr, message_en: en }, m?.enabled ? "mise à jour du bandeau" : "affichage du bandeau")}
                disabled={!!busy || !fr.trim()}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-orange px-4 text-sm font-bold text-white disabled:opacity-40"
              >
                {busy === "maintenance" && <Loader2 className="h-4 w-4 animate-spin" />}
                {m?.enabled ? "Mettre à jour" : "Afficher le bandeau"}
              </button>
              {m?.enabled && (
                <button
                  onClick={() => change("maintenance", false, null, "retrait du bandeau")}
                  disabled={!!busy}
                  className="inline-flex h-10 items-center rounded-xl border border-grey px-4 text-sm font-bold text-charcoal/70 disabled:opacity-40"
                >
                  Retirer
                </button>
              )}
            </div>
            {m && <p className="mt-3 text-xs text-charcoal/40">Modifié le {dt(m.updated_at)}{m.updated_by_name ? ` par ${m.updated_by_name}` : ""}</p>}
          </Card>

          <Card className="p-5">
            <h2 className="font-bold">Services</h2>
            <p className="mt-1 text-xs text-charcoal/50">Un service en pause refuse les nouvelles demandes ; celles en cours continuent.</p>
            <ul className="mt-3 divide-y divide-grey/70">
              {SERVICES.map(({ key, label, Icon }) => {
                const f = flags.find((x) => x.key === key);
                const on = f?.enabled !== false;
                return (
                  <li key={key} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                    <Icon className="h-4 w-4 text-charcoal/50" />
                    <span className="flex-1 font-semibold">{label}</span>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${on ? "bg-green/10 text-green" : "bg-red-50 text-red-600"}`}>{on ? "Ouvert" : "En pause"}</span>
                    <button
                      onClick={() => change(key, !on, null, on ? `pause : ${label}` : `réouverture : ${label}`)}
                      disabled={!!busy}
                      className={`inline-flex h-8 items-center gap-1 rounded-lg px-3 text-xs font-bold disabled:opacity-40 ${on ? "border border-red-200 text-red-600" : "bg-green text-white"}`}
                    >
                      {busy === key && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      {on ? "Mettre en pause" : "Rouvrir"}
                    </button>
                  </li>
                );
              })}
            </ul>
          </Card>

          <Card className="p-5 xl:col-span-2">
            <h2 className="flex items-center gap-2 font-bold">
              <Archive className="h-4 w-4" /> Conservation des pièces d&apos;identité
            </h2>
            {retention ? (
              <>
                <p className="mt-2 text-sm text-charcoal/70">
                  Supprimées automatiquement chaque nuit : dossiers refusés depuis plus de {retention.rule.rejected_days} jours, comptes supprimés depuis plus de{" "}
                  {retention.rule.account_deleted_days} jours. Les dossiers en attente, approuvés ou suspendus sont conservés. Chaque suppression est inscrite au journal.
                </p>
                <div className="mt-3 flex flex-wrap gap-6 text-sm">
                  <span>
                    <strong>{retention.kept}</strong> conservées
                  </span>
                  <span>
                    <strong>{retention.due}</strong> à supprimer cette nuit
                  </span>
                  <span>
                    <strong>{retention.purged_30d}</strong> supprimées ces 30 jours
                  </span>
                </div>
              </>
            ) : (
              <p className="mt-2 text-sm text-charcoal/50">Indisponible.</p>
            )}
          </Card>
        </div>
      )}
    </AdminShell>
  );
}

export default withRole(SystemPage);

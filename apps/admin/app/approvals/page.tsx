"use client";
import { withRole } from "@/components/RoleGate";
import { useCallback, useEffect, useState } from "react";
import { Check, Loader2, X } from "lucide-react";
import AdminShell from "@/components/AdminShell";
import { Card, PageTitle, Pill, cx, dt, fcfa } from "@/components/ui";
import { decideApproval, getApprovals, type Approval } from "@/lib/admin-api";
import { CAN } from "@/lib/roles";
import { useAdmin } from "@/lib/supabase";

const FILTERS = [
  { key: "pending", label: "En attente" },
  { key: "approved", label: "Validées" },
  { key: "rejected", label: "Refusées" },
  { key: "expired", label: "Expirées" },
] as const;

function summary(a: Approval): string {
  const p = a.payload as Record<string, unknown>;
  if (a.kind === "finance_adjust") {
    const amount = Number(p.amount_xaf ?? 0);
    return `${p.kind === "payment" ? "Paiement reçu" : "Correction"} de ${fcfa(amount)} · ${a.provider_name ?? "prestataire"}`;
  }
  const ids = Array.isArray(p.ids) ? p.ids.length : 0;
  return `${p.visible ? "Afficher" : "Masquer"} ${ids} profils`;
}

/**
 * Actions too large for one person (money over the threshold, mass changes) wait here until a
 * second admin with the right role validates or refuses them. The database refuses the requester.
 */
function ApprovalsPage() {
  const role = useAdmin()?.role ?? null;
  const [status, setStatus] = useState<(typeof FILTERS)[number]["key"]>("pending");
  const [rows, setRows] = useState<Approval[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  const load = useCallback(() => {
    setRows(null);
    return getApprovals(status).then((r) => {
      setFailed(!r);
      setRows(r ?? []);
    });
  }, [status]);
  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (a: Approval, approve: boolean) => {
    const note = approve ? null : window.prompt("Motif du refus (conservé dans le journal) :")?.trim() ?? "";
    if (!approve && (!note || note.length < 3)) return;
    setBusy(a.id);
    const r = await decideApproval(a.id, approve, note);
    setBusy(null);
    setMessage(r.ok ? { text: approve ? "Demande validée et exécutée." : "Demande refusée.", ok: true } : { text: r.error ?? "Refusé.", ok: false });
    void load();
  };

  return (
    <AdminShell>
      <PageTitle title="Validations" subtitle="Corrections financières au-dessus du seuil et actions groupées : un second administrateur doit valider." />
      <div className="mb-4 flex flex-wrap gap-2">
        {FILTERS.map((x) => (
          <Pill key={x.key} active={status === x.key} onClick={() => setStatus(x.key)}>
            {x.label}
          </Pill>
        ))}
      </div>
      {message && (
        <p role="status" className={cx("mb-4 rounded-xl px-4 py-3 text-sm", message.ok ? "bg-green/10 text-green" : "bg-red-50 text-red-600")}>
          {message.text}
        </p>
      )}
      {failed && <p className="mb-4 text-sm text-red-600">Impossible de charger les demandes.</p>}
      <Card className="divide-y divide-grey/70">
        {rows === null && <Loader2 className="m-6 h-4 w-4 animate-spin text-charcoal/40" />}
        {rows?.length === 0 && <p className="p-6 text-sm text-charcoal/50">Aucune demande.</p>}
        {rows?.map((a) => (
          <div key={a.id} className="flex flex-wrap items-center gap-4 p-4">
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{summary(a)}</p>
              <p className="text-xs text-charcoal/55">
                Demandé par {a.requested_by_name ?? "—"} le {dt(a.created_at)}
                {a.reason ? ` · « ${a.reason} »` : ""}
              </p>
              {a.status !== "pending" && (
                <p className="text-xs text-charcoal/55">
                  {a.decided_by_name ? `${a.status === "approved" ? "Validé" : "Refusé"} par ${a.decided_by_name} le ${dt(a.decided_at)}` : `Expiré le ${dt(a.expires_at)}`}
                  {a.note ? ` · « ${a.note} »` : ""}
                </p>
              )}
            </div>
            {a.status === "pending" &&
              (a.mine ? (
                <span className="rounded-lg bg-ivory px-2 py-1 text-xs text-charcoal/55">Votre demande : un autre admin doit valider</span>
              ) : CAN.decideApproval(role, a.kind) ? (
                <div className="flex gap-2">
                  <button onClick={() => decide(a, true)} disabled={!!busy} className="inline-flex items-center gap-1 rounded-xl bg-green px-3 py-2 text-sm font-bold text-white disabled:opacity-50">
                    {busy === a.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Valider
                  </button>
                  <button onClick={() => decide(a, false)} disabled={!!busy} className="inline-flex items-center gap-1 rounded-xl border border-red-300 px-3 py-2 text-sm font-bold text-red-600 disabled:opacity-50">
                    <X className="h-4 w-4" /> Refuser
                  </button>
                </div>
              ) : (
                <span className="rounded-lg bg-ivory px-2 py-1 text-xs text-charcoal/55">Réservé au rôle {a.kind === "finance_adjust" ? "Finance" : "Vérification"}</span>
              ))}
          </div>
        ))}
      </Card>
    </AdminShell>
  );
}

export default withRole(ApprovalsPage);

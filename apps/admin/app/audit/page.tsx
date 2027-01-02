"use client";
import { withRole } from "@/components/RoleGate";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ChevronDown, Loader2, Search } from "lucide-react";
import AdminShell from "@/components/AdminShell";
import { Card, PageTitle, cx, dt } from "@/components/ui";
import ExportButton from "@/components/ExportButton";
import { ROLE_LABEL, type AdminRole } from "@/lib/roles";
import { getAuditLog, type AuditRow } from "@/lib/admin-api";

const ACTION_LABEL: Record<string, string> = {
  approve: "Approbation",
  reject: "Rejet",
  request_changes: "Modifications demandées",
  suspend: "Suspension",
  create: "Création (en attente)",
  create_approved: "Création validée",
  edit: "Modification",
  show: "Profil affiché",
  hide: "Profil masqué",
  submit: "Dossier envoyé",
  block: "Blocage de compte",
  unblock: "Déblocage de compte",
  cancel: "Annulation de course",
  pricing: "Changement de tarif",
  city: "Ville modifiée",
  media_submit: "Nouvelles photos envoyées",
  media_approve: "Photos validées",
  media_reject: "Photos refusées",
  media_edit: "Photos modifiées",
  review_hide: "Avis masqué",
  review_show: "Avis rétabli",
  flag_dismissed: "Signalement classé",
  flag_confirmed: "Signalement confirmé",
  finance_settings: "Commission modifiée",
  finance_correction: "Correction de solde",
  finance_payment: "Paiement reçu d'un prestataire",
  doc_view: "Pièce d'identité consultée",
  admin_invite: "Invitation d'administrateur",
  admin_invite_revoked: "Invitation annulée",
  admin_invite_accepted: "Invitation acceptée",
  admin_role: "Rôle d'administrateur modifié",
  admin_removed: "Accès administrateur retiré",
  admin_mfa_reset: "2FA réinitialisée",
  approval_requested: "Validation demandée",
  approval_approved: "Validation accordée",
  approval_rejected: "Validation refusée",
  ai_settings: "Réglages de l'assistant",
  row_insert: "Ajout (données)",
  row_update: "Changement (données)",
  row_delete: "Suppression (données)",
};

const show = (v: unknown) => (v === null || v === undefined ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Keys whose value changed between before and after. */
function changes(r: AuditRow): { key: string; before: unknown; after: unknown }[] {
  const b = r.before ?? {};
  const a = r.after ?? {};
  return [...new Set([...Object.keys(b), ...Object.keys(a)])]
    .filter((k) => JSON.stringify(b[k]) !== JSON.stringify(a[k]))
    .map((k) => ({ key: k, before: b[k], after: a[k] }));
}

function AuditPage() {
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [q, setQ] = useState("");
  const [action, setAction] = useState("");
  const [more, setMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  // The database filters by action and pages by date (200 per page); the search box filters what is loaded.
  const load = useCallback(async (before: string | null) => {
    setLoading(true);
    const page = await getAuditLog(before, action || null);
    setLoading(false);
    if (!page) return setRows((r) => r ?? []);
    setMore(page.length === 200);
    setRows((r) => (before ? [...(r ?? []), ...page] : page));
  }, [action]);
  useEffect(() => {
    setRows(null);
    void load(null);
  }, [load]);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (rows ?? []).filter((r) => !s || [r.action, r.entity, r.reason, r.actor_name, r.ip, ACTION_LABEL[r.action]].some((x) => (x ?? "").toLowerCase().includes(s)));
  }, [rows, q]);

  return (
    <AdminShell>
      <PageTitle
        title="Journal d'audit"
        subtitle="Toutes les actions sensibles avec leur auteur, son rôle, son adresse et l'avant / après. Personne ne peut le modifier ni l'effacer, super admin compris."
        action={
          <ExportButton
            name="journal-audit"
            rows={list}
            columns={[
              { label: "Date", value: (r) => r.at },
              { label: "Action", value: (r) => r.action },
              { label: "Objet", value: (r) => r.entity },
              { label: "Id", value: (r) => r.entity_id },
              { label: "Auteur", value: (r) => r.actor_name ?? r.actor },
              { label: "Rôle", value: (r) => r.actor_role },
              { label: "Adresse", value: (r) => r.ip },
              { label: "Motif", value: (r) => r.reason },
              { label: "Avant", value: (r) => (r.before ? JSON.stringify(r.before) : "") },
              { label: "Après", value: (r) => (r.after ? JSON.stringify(r.after) : "") },
            ]}
          />
        }
      />
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative w-full sm:w-80">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-charcoal/40" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filtrer…" className="w-full h-10 rounded-xl border border-grey bg-white pl-9 pr-3 text-sm focus:outline-none focus:border-green" />
        </div>
        <select value={action} onChange={(e) => setAction(e.target.value)} aria-label="Type d'action" className="h-10 rounded-xl border border-grey bg-white px-3 text-sm">
          <option value="">Toutes les actions</option>
          {Object.entries(ACTION_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-ivory text-left text-xs uppercase tracking-wider text-charcoal/50">
            <tr>
              <th className="px-4 py-3">Date</th>
              <th className="px-4 py-3">Action</th>
              <th className="px-4 py-3">Objet</th>
              <th className="px-4 py-3">Auteur</th>
              <th className="px-4 py-3">Motif</th>
              <th className="px-4 py-3">Adresse</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody>
            {rows === null && (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-charcoal/40">
                  Chargement…
                </td>
              </tr>
            )}
            {list.map((r) => (
              <Fragment key={r.id}>
              <tr className="border-t border-grey/60">
                <td className="px-4 py-3 whitespace-nowrap text-charcoal/55">{dt(r.at)}</td>
                <td className="px-4 py-3 font-semibold">{ACTION_LABEL[r.action] ?? r.action}</td>
                <td className="px-4 py-3">
                  {r.entity === "provider" && r.entity_id ? (
                    <Link href={`/providers/${r.entity_id}`} className="text-green hover:underline">
                      Prestataire
                    </Link>
                  ) : (
                    r.entity
                  )}
                </td>
                <td className="px-4 py-3">
                  {r.actor_name ?? (r.actor ? r.actor.slice(0, 8) : "Système")}
                  {r.actor_role && <span className="block text-xs text-charcoal/45">{ROLE_LABEL[r.actor_role as AdminRole] ?? r.actor_role}</span>}
                </td>
                <td className="px-4 py-3 text-charcoal/65">{r.reason ?? "—"}</td>
                <td className="px-4 py-3 font-mono text-xs text-charcoal/55">{r.ip ?? "—"}</td>
                <td className="px-4 py-3">
                  {(r.before || r.after || (r.diff && Object.keys(r.diff).length > 0)) && (
                    <button onClick={() => setOpen(open === r.id ? null : r.id)} aria-label="Détails" className="rounded-lg p-1 hover:bg-charcoal/5">
                      <ChevronDown className={cx("h-4 w-4 transition", open === r.id && "rotate-180")} />
                    </button>
                  )}
                </td>
              </tr>
              {open === r.id && (
                <tr className="bg-ivory/60">
                  <td colSpan={7} className="px-4 py-3 text-xs">
                    {changes(r).length > 0 ? (
                      <table className="w-full">
                        <tbody>
                          {changes(r).map((c) => (
                            <tr key={c.key}>
                              <td className="py-1 pr-4 font-semibold">{c.key}</td>
                              <td className="py-1 pr-4 text-red-600 line-through break-all">{show(c.before)}</td>
                              <td className="py-1 text-green break-all">{show(c.after)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : (
                      <pre className="whitespace-pre-wrap break-all">{JSON.stringify(r.diff, null, 2)}</pre>
                    )}
                  </td>
                </tr>
              )}
              </Fragment>
            ))}
            {rows !== null && list.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-charcoal/45">
                  Aucune entrée.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>
      {rows && more && (
        <button onClick={() => load(rows[rows.length - 1]?.at ?? null)} disabled={loading} className="mt-4 inline-flex items-center gap-2 rounded-xl border border-grey bg-white px-4 py-2 text-sm font-semibold disabled:opacity-50">
          {loading && <Loader2 className="h-4 w-4 animate-spin" />} Plus ancien
        </button>
      )}
    </AdminShell>
  );
}

export default withRole(AuditPage);

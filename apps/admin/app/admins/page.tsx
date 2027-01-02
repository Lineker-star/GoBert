"use client";
import { withRole } from "@/components/RoleGate";
import { useCallback, useEffect, useState } from "react";
import { Ban, KeyRound, Loader2, MailPlus, RotateCcw, UserMinus, X } from "lucide-react";
import AdminShell from "@/components/AdminShell";
import { Card, PageTitle, cx, dt } from "@/components/ui";
import { blockUser, getAdmins, inviteAdmin, resetAdminMfa, revokeInvite, setAdminRole, type AdminAccount, type AdminInvite, type Result } from "@/lib/admin-api";
import { ROLE_LABEL, type AdminRole } from "@/lib/roles";

const ROLES: AdminRole[] = ["support", "verifier", "finance", "super_admin"];
const ROLE_HELP: Record<AdminRole, string> = {
  support: "utilisateurs, courses, avis, signalements, blocages",
  verifier: "dossiers des prestataires, pièces d'identité, décisions",
  finance: "soldes, corrections, paiements, rapprochement",
  super_admin: "tout, y compris tarifs, villes, administrateurs et journal",
};

/** Super admins only (the database refuses everyone else). Every change asks for a reason and a fresh code. */
function AdminsPage() {
  const [data, setData] = useState<{ admins: AdminAccount[]; invites: AdminInvite[] } | null | undefined>(undefined);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<AdminRole>("support");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  const load = useCallback(() => getAdmins().then(setData), []);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (key: string, fn: () => Promise<Result>, okText: string) => {
    setBusy(key);
    setMessage(null);
    const r = await fn();
    setBusy(null);
    setMessage(r.ok ? { text: okText, ok: true } : { text: r.error ?? "Refusé.", ok: false });
    if (r.ok) void load();
  };
  const reason = (what: string) => {
    const r = window.prompt(`Motif (${what}) — conservé dans le journal d'audit :`)?.trim() ?? "";
    if (r.length < 5) {
      if (r) setMessage({ text: "Motif trop court (5 caractères au moins).", ok: false });
      return null;
    }
    return r;
  };

  const invite = (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) return setMessage({ text: "Adresse e-mail invalide.", ok: false });
    void run("invite", () => inviteAdmin(email.trim(), role), `Invitation créée pour ${email.trim()} (${ROLE_LABEL[role]}, valable 72 h). Prévenez la personne : elle choisit « J'ai reçu une invitation » sur la page de connexion.`).then(() =>
      setEmail(""),
    );
  };

  return (
    <AdminShell>
      <PageTitle title="Administrateurs" subtitle="Accès par invitation uniquement. Personne ne peut changer son propre rôle, et il reste toujours au moins un super admin actif." />
      {message && (
        <p role="status" className={cx("mb-4 rounded-xl px-4 py-3 text-sm", message.ok ? "bg-green/10 text-green" : "bg-red-50 text-red-600")}>
          {message.text}
        </p>
      )}
      {data === null && <p className="mb-4 text-sm text-red-600">Liste indisponible (réservée aux super admins).</p>}

      <div className="grid gap-6 xl:grid-cols-[1fr_360px]">
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-ivory text-left text-xs uppercase text-charcoal/50">
              <tr>
                <th className="px-4 py-3">Administrateur</th>
                <th className="px-4 py-3">Rôle</th>
                <th className="px-4 py-3">2FA</th>
                <th className="px-4 py-3">Dernière connexion</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-grey/70">
              {data === undefined && (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center">
                    <Loader2 className="mx-auto h-4 w-4 animate-spin text-charcoal/40" />
                  </td>
                </tr>
              )}
              {data?.admins.map((a) => (
                <tr key={a.user_id} className={cx(a.is_blocked && "opacity-60")}>
                  <td className="px-4 py-3">
                    <p className="font-semibold">
                      {a.name ?? "—"} {a.is_me && <span className="text-xs text-charcoal/45">(vous)</span>}
                    </p>
                    <p className="text-xs text-charcoal/50">{a.email}</p>
                    {a.is_blocked && <p className="text-xs font-bold text-red-600">Bloqué</p>}
                  </td>
                  <td className="px-4 py-3">
                    {a.is_me ? (
                      <span className="font-semibold">{a.admin_role ? ROLE_LABEL[a.admin_role] : "—"}</span>
                    ) : (
                      <select
                        aria-label={`Rôle de ${a.name ?? a.email}`}
                        value={a.admin_role ?? ""}
                        disabled={!!busy}
                        onChange={(e) => {
                          const next = e.target.value as AdminRole;
                          const r = reason(`rôle → ${ROLE_LABEL[next]}`);
                          if (r) void run(`role-${a.user_id}`, () => setAdminRole(a.user_id, next, r), "Rôle modifié. La personne doit se reconnecter.");
                          else void load();
                        }}
                        className="h-9 rounded-lg border border-grey bg-white px-2"
                      >
                        {ROLES.map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABEL[r]}
                          </option>
                        ))}
                      </select>
                    )}
                  </td>
                  <td className="px-4 py-3">{a.authenticators > 1 ? `${a.authenticators} (avec secours)` : a.authenticators === 1 ? "1" : <span className="text-red-600">aucun</span>}</td>
                  <td className="px-4 py-3 text-charcoal/60">{dt(a.last_sign_in_at)}</td>
                  <td className="px-4 py-3">
                    {!a.is_me && (
                      <div className="flex flex-wrap justify-end gap-1">
                        <IconButton label="Réinitialiser la 2FA" busy={busy === `mfa-${a.user_id}`} onClick={() => {
                          const r = reason("réinitialisation 2FA");
                          if (r) void run(`mfa-${a.user_id}`, () => resetAdminMfa(a.user_id, r), "2FA réinitialisée : la personne configurera une nouvelle application à sa prochaine connexion.");
                        }} icon={RotateCcw} />
                        <IconButton label={a.is_blocked ? "Débloquer" : "Bloquer"} busy={busy === `block-${a.user_id}`} onClick={() => {
                          const r = reason(a.is_blocked ? "déblocage" : "blocage");
                          if (r) void run(`block-${a.user_id}`, () => blockUser(a.user_id, !a.is_blocked, r), a.is_blocked ? "Compte débloqué." : "Compte bloqué et déconnecté.");
                        }} icon={Ban} />
                        <IconButton label="Retirer l'accès admin" busy={busy === `remove-${a.user_id}`} tone="red" onClick={() => {
                          const r = reason("retrait de l'accès administrateur");
                          if (r) void run(`remove-${a.user_id}`, () => setAdminRole(a.user_id, null, r), "Accès administrateur retiré.");
                        }} icon={UserMinus} />
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <div className="space-y-6">
          <Card className="p-5">
            <h2 className="mb-3 flex items-center gap-2 font-bold">
              <MailPlus className="h-5 w-5 text-green" /> Inviter
            </h2>
            <form onSubmit={invite} className="space-y-3">
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="E-mail professionnel" className="h-10 w-full rounded-xl border border-grey px-3 text-sm" required />
              <select value={role} onChange={(e) => setRole(e.target.value as AdminRole)} className="h-10 w-full rounded-xl border border-grey bg-white px-3 text-sm" aria-label="Rôle">
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]} — {ROLE_HELP[r]}
                  </option>
                ))}
              </select>
              <button type="submit" disabled={busy === "invite"} className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-green text-sm font-bold text-white disabled:opacity-50">
                {busy === "invite" ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />} Créer l&apos;invitation
              </button>
            </form>
            <p className="mt-3 text-xs text-charcoal/50">Un compte par personne, jamais partagé. La personne confirme son adresse, puis active sa 2FA à la première connexion.</p>
          </Card>

          <Card className="p-5">
            <h2 className="mb-3 font-bold">Invitations en attente</h2>
            {!data?.invites.length ? (
              <p className="text-sm text-charcoal/50">Aucune.</p>
            ) : (
              <ul className="divide-y divide-grey/70 text-sm">
                {data.invites.map((i) => (
                  <li key={i.id} className="flex items-center justify-between gap-2 py-2">
                    <span>
                      <span className="font-semibold">{i.email}</span>
                      <span className="block text-xs text-charcoal/50">
                        {ROLE_LABEL[i.admin_role as AdminRole] ?? i.admin_role} · expire {dt(i.expires_at)}
                      </span>
                    </span>
                    <IconButton label="Annuler l'invitation" busy={busy === `inv-${i.id}`} tone="red" onClick={() => void run(`inv-${i.id}`, () => revokeInvite(i.id), "Invitation annulée.")} icon={X} />
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </AdminShell>
  );
}

function IconButton({ label, icon: Icon, onClick, busy, tone }: { label: string; icon: React.ElementType; onClick: () => void; busy: boolean; tone?: "red" }) {
  return (
    <button onClick={onClick} disabled={busy} title={label} aria-label={label} className={cx("rounded-lg border border-grey p-2 hover:bg-charcoal/5 disabled:opacity-40", tone === "red" && "text-red-600")}>
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Icon className="h-4 w-4" />}
    </button>
  );
}

export default withRole(AdminsPage);

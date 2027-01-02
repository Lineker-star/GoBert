"use client";
import { withRole } from "@/components/RoleGate";
import { useCallback, useEffect, useState } from "react";
import { KeyRound, Loader2, Plus, ShieldCheck, Trash2 } from "lucide-react";
import AdminShell from "@/components/AdminShell";
import { Card, PageTitle, cx, dt } from "@/components/ui";
import { supabase, useAdmin, USE_MOCKS } from "@/lib/supabase";
import { ROLE_LABEL } from "@/lib/roles";
import { askForCode } from "@/lib/reauth";

type Factor = { id: string; friendly_name?: string | null; created_at: string; status: string };

/** Same fix as the login page: the SVG in supabase-js's data URL is not encoded. */
function qrDataUrl(raw: string): string {
  const svg = raw.startsWith("<") ? raw : raw.replace(/^data:image\/svg\+xml;(?:utf-8|charset=utf-8),/i, "");
  return svg.trimStart().startsWith("<") ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : raw;
}

/**
 * My account: the authenticators that protect this admin account. A second one (another phone, or
 * a second app) is the way back in if the first phone is lost: there is no e-mail reset.
 */
function AccountPage() {
  const me = useAdmin();
  const [factors, setFactors] = useState<Factor[] | null>(null);
  const [adding, setAdding] = useState<{ id: string; qr: string; secret: string } | null>(null);
  const [name, setName] = useState("Téléphone de secours");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  const load = useCallback(async () => {
    if (USE_MOCKS) return setFactors([]);
    const { data } = await supabase.auth.mfa.listFactors();
    setFactors((data?.totp ?? []).filter((f) => f.status === "verified") as Factor[]);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const start = async () => {
    setMessage(null);
    if (!name.trim()) return setMessage({ text: "Donnez un nom à cet authentificateur (ex. « Téléphone de secours »).", ok: false });
    setBusy(true);
    const { data: all } = await supabase.auth.mfa.listFactors();
    for (const f of (all?.all ?? []).filter((x) => x.status !== "verified")) await supabase.auth.mfa.unenroll({ factorId: f.id });
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `${name.trim().slice(0, 40)} ${new Date().toISOString().slice(0, 10)}` });
    setBusy(false);
    if (error || !data) return setMessage({ text: "Impossible d'ajouter un authentificateur (limite atteinte ?).", ok: false });
    setAdding({ id: data.id, qr: qrDataUrl(data.totp.qr_code), secret: data.totp.secret });
    setCode("");
  };

  const confirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adding || !/^\d{6}$/.test(code)) return;
    setBusy(true);
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: adding.id, code });
    setBusy(false);
    if (error) return setMessage({ text: "Code incorrect : scannez le QR code avec le nouvel appareil et saisissez son code.", ok: false });
    setAdding(null);
    setMessage({ text: "Authentificateur de secours ajouté. Gardez cet appareil en lieu sûr.", ok: true });
    void load();
  };

  const remove = async (f: Factor) => {
    if (!factors || factors.length < 2) return setMessage({ text: "Gardez au moins un authentificateur.", ok: false });
    if (!window.confirm(`Retirer « ${f.friendly_name ?? "authentificateur"} » ? Il ne permettra plus de se connecter.`)) return;
    if (!(await askForCode())) return;
    setBusy(true);
    const { error } = await supabase.auth.mfa.unenroll({ factorId: f.id });
    setBusy(false);
    setMessage(error ? { text: "Suppression refusée.", ok: false } : { text: "Authentificateur retiré.", ok: true });
    void load();
  };

  return (
    <AdminShell>
      <PageTitle title="Mon compte" subtitle="Votre rôle, votre session et les applications d'authentification qui protègent ce compte." />
      {message && (
        <p role="status" className={cx("mb-4 rounded-xl px-4 py-3 text-sm", message.ok ? "bg-green/10 text-green" : "bg-red-50 text-red-600")}>
          {message.text}
        </p>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-5">
          <h2 className="mb-3 font-bold">Session</h2>
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-charcoal/55">Nom</dt>
              <dd className="font-semibold">{me?.name ?? "—"}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-charcoal/55">Rôle</dt>
              <dd className="font-semibold">{me?.role ? ROLE_LABEL[me.role] : "—"}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-charcoal/55">Fin de session</dt>
              <dd className="font-semibold">{me?.session_ends_at ? dt(me.session_ends_at) : "—"}</dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-charcoal/50">
            La session dure 12 heures après le dernier code. Les actions sensibles (décisions, blocages, finance, rôles, tarifs) demandent un code de moins de 10 minutes.
          </p>
        </Card>

        <Card className="p-5">
          <h2 className="mb-3 flex items-center gap-2 font-bold">
            <ShieldCheck className="h-5 w-5 text-green" /> Authentificateurs
          </h2>
          {factors === null ? (
            <Loader2 className="h-4 w-4 animate-spin text-charcoal/40" />
          ) : (
            <ul className="divide-y divide-grey/70 text-sm">
              {factors.map((f) => (
                <li key={f.id} className="flex items-center justify-between gap-3 py-2">
                  <span>
                    <span className="font-semibold">{f.friendly_name ?? "Authentificateur"}</span>
                    <span className="block text-xs text-charcoal/50">ajouté le {dt(f.created_at, false)}</span>
                  </span>
                  <button onClick={() => remove(f)} disabled={busy || factors.length < 2} className="inline-flex items-center gap-1 rounded-lg border border-grey px-2 py-1 text-xs font-semibold text-red-600 disabled:opacity-40">
                    <Trash2 className="h-3.5 w-3.5" /> Retirer
                  </button>
                </li>
              ))}
            </ul>
          )}
          {factors && factors.length < 2 && (
            <p className="mt-3 rounded-xl bg-orange/10 px-3 py-2 text-xs text-[#B25E0B]">
              Un seul authentificateur : si ce téléphone est perdu, seul un autre super admin pourra vous rendre l&apos;accès. Ajoutez-en un de secours.
            </p>
          )}

          {!adding ? (
            <div className="mt-4 flex gap-2">
              <input value={name} onChange={(e) => setName(e.target.value)} className="h-10 flex-1 rounded-xl border border-grey px-3 text-sm" aria-label="Nom de l'authentificateur" />
              <button onClick={start} disabled={busy || USE_MOCKS} className="inline-flex items-center gap-1 rounded-xl bg-green px-3 text-sm font-bold text-white disabled:opacity-50">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Ajouter
              </button>
            </div>
          ) : (
            <form onSubmit={confirm} className="mt-4 space-y-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={adding.qr} alt="QR code du nouvel authentificateur" className="mx-auto h-48 w-48 rounded-xl border border-grey bg-white p-2" />
              <p className="break-all rounded-xl bg-ivory p-2 text-center font-mono text-xs">
                Clé manuelle : <span className="font-bold">{adding.secret}</span>
              </p>
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="Code du nouvel appareil"
                className="h-12 w-full rounded-xl border border-grey text-center text-xl font-bold tracking-[0.4em]"
              />
              <div className="flex gap-2">
                <button type="submit" disabled={busy || code.length !== 6} className="inline-flex h-10 flex-1 items-center justify-center gap-1 rounded-xl bg-green text-sm font-bold text-white disabled:opacity-50">
                  <KeyRound className="h-4 w-4" /> Confirmer
                </button>
                <button type="button" onClick={() => setAdding(null)} className="h-10 rounded-xl border border-grey px-3 text-sm font-semibold">
                  Annuler
                </button>
              </div>
            </form>
          )}
        </Card>
      </div>
    </AdminShell>
  );
}

export default withRole(AccountPage);

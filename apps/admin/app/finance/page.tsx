"use client";
import { withRole } from "@/components/RoleGate";
import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, Loader2, Save, TriangleAlert } from "lucide-react";
import AdminShell from "@/components/AdminShell";
import ExportButton from "@/components/ExportButton";
import { Card, PageTitle, cx, dt, fcfa } from "@/components/ui";
import { financeAdjust, getFinance, setFinanceSettings, type Finance } from "@/lib/admin-api";
import { CAN } from "@/lib/roles";
import { useAdmin } from "@/lib/supabase";

/**
 * Cash commission ledger (Phase 7). Positive balance = the rider owes GoBert. Corrections and
 * payments need a reason; above the threshold they wait for a second admin (Validations).
 */
function FinancePage() {
  const role = useAdmin()?.role ?? null;
  const [data, setData] = useState<Finance | null | undefined>(undefined);
  const [provider, setProvider] = useState("");
  const [amount, setAmount] = useState("");
  const [kind, setKind] = useState<"payment" | "correction">("payment");
  const [reason, setReason] = useState("");
  const [settings, setSettings] = useState({ pct: "0", limit: "10000", over: "50000" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  const load = useCallback(() => getFinance().then((d) => {
    setData(d);
    if (d) setSettings({ pct: String(d.settings.commission_pct), limit: String(d.settings.debt_limit_xaf), over: String(d.settings.approval_over_xaf) });
  }), []);
  useEffect(() => {
    void load();
  }, [load]);

  const balanced = data ? data.reconcile.unbalanced_tx === 0 && data.reconcile.total_xaf === 0 : false;
  const chosen = useMemo(() => data?.balances.find((b) => b.provider_id === provider), [data, provider]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = Math.round(Number(amount));
    if (!provider) return setMessage({ text: "Choisissez un prestataire.", ok: false });
    if (!Number.isFinite(n) || n === 0 || (kind === "payment" && n < 0)) return setMessage({ text: "Montant invalide (un paiement reçu est positif).", ok: false });
    if (reason.trim().length < 5) return setMessage({ text: "Motif obligatoire (5 caractères au moins).", ok: false });
    setBusy(true);
    const r = await financeAdjust(provider, n, kind, reason.trim());
    setBusy(false);
    const d = (r.data ?? {}) as { status?: string; balance_xaf?: number };
    setMessage(
      !r.ok
        ? { text: r.error ?? "Refusé.", ok: false }
        : d.status === "pending"
          ? { text: "Montant au-dessus du seuil : demande envoyée en Validations, un second administrateur doit valider.", ok: true }
          : { text: `Enregistré. Nouveau solde : ${fcfa(d.balance_xaf)}.`, ok: true },
    );
    if (r.ok) {
      setAmount("");
      setReason("");
      void load();
    }
  };

  const saveSettings = async () => {
    setBusy(true);
    const r = await setFinanceSettings(Number(settings.pct), Math.round(Number(settings.limit)), Math.round(Number(settings.over)));
    setBusy(false);
    setMessage(r.ok ? { text: "Réglages enregistrés (journalisés).", ok: true } : { text: r.error ?? "Refusé.", ok: false });
    if (r.ok) void load();
  };

  return (
    <AdminShell>
      <PageTitle
        title="Finance"
        subtitle="Commission sur les courses payées en espèces : soldes des riders, paiements reçus, corrections. Tout est journalisé ; le grand livre ne se modifie jamais, il se corrige."
        action={
          <ExportButton
            name="soldes"
            rows={data?.balances}
            columns={[
              { label: "Prestataire", value: (b) => b.name },
              { label: "Identifiant", value: (b) => b.provider_id },
              { label: "Solde (FCFA)", value: (b) => b.balance_xaf },
            ]}
          />
        }
      />
      {message && (
        <p role="status" className={cx("mb-4 rounded-xl px-4 py-3 text-sm", message.ok ? "bg-green/10 text-green" : "bg-red-50 text-red-600")}>
          {message.text}
        </p>
      )}
      {data === undefined && <Loader2 className="h-4 w-4 animate-spin text-charcoal/40" />}
      {data === null && <p className="text-sm text-red-600">Données indisponibles (rôle Finance ou super admin requis).</p>}
      {data && (
        <div className="grid gap-6 xl:grid-cols-[1fr_380px]">
          <div className="space-y-6">
            <Card className={cx("flex items-center gap-3 p-4", balanced ? "text-green" : "text-red-600")}>
              {balanced ? <CheckCircle2 className="h-5 w-5" /> : <TriangleAlert className="h-5 w-5" />}
              <p className="text-sm font-semibold">
                {balanced
                  ? `Grand livre équilibré : ${data.reconcile.entries} écritures, total 0.`
                  : `Déséquilibre : total ${fcfa(data.reconcile.total_xaf)}, ${data.reconcile.unbalanced_tx} opérations. Prévenez un super admin.`}
                {data.last_check && <span className="ml-2 font-normal text-charcoal/50">Contrôle automatique : {dt(data.last_check.checked_at)}</span>}
              </p>
            </Card>
            <Card className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-ivory text-left text-xs uppercase text-charcoal/50">
                  <tr>
                    <th className="px-4 py-3">Prestataire</th>
                    <th className="px-4 py-3 text-right">Solde</th>
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-grey/70">
                  {data.balances.length === 0 && (
                    <tr>
                      <td colSpan={3} className="px-4 py-6 text-center text-charcoal/50">
                        Aucun solde ouvert (commission à {data.settings.commission_pct} %).
                      </td>
                    </tr>
                  )}
                  {data.balances.map((b) => (
                    <tr key={b.provider_id}>
                      <td className="px-4 py-3 font-semibold">{b.name}</td>
                      <td className={cx("px-4 py-3 text-right font-bold", b.balance_xaf > data.settings.debt_limit_xaf && "text-red-600")}>{fcfa(b.balance_xaf)}</td>
                      <td className="px-4 py-3 text-right">
                        {CAN.financeAdjust(role) && (
                          <button onClick={() => setProvider(b.provider_id)} className="rounded-lg border border-grey px-2 py-1 text-xs font-semibold hover:border-green/40">
                            Choisir
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </div>

          <div className="space-y-6">
            {CAN.financeAdjust(role) && (
              <Card className="p-5">
                <h2 className="mb-3 font-bold">Paiement reçu ou correction</h2>
                <form onSubmit={submit} className="space-y-3 text-sm">
                  <p className="rounded-xl bg-ivory px-3 py-2">{chosen ? `${chosen.name} · solde ${fcfa(chosen.balance_xaf)}` : "Choisissez un prestataire dans la liste."}</p>
                  <select value={kind} onChange={(e) => setKind(e.target.value as "payment" | "correction")} className="h-10 w-full rounded-xl border border-grey bg-white px-3" aria-label="Type">
                    <option value="payment">Paiement reçu (réduit la dette)</option>
                    <option value="correction">Correction (+ ou −)</option>
                  </select>
                  <input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d-]/g, ""))} placeholder="Montant en FCFA" className="h-10 w-full rounded-xl border border-grey px-3" />
                  <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Motif (reçu n°, erreur corrigée…)" className="h-10 w-full rounded-xl border border-grey px-3" />
                  <button type="submit" disabled={busy} className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-green font-bold text-white disabled:opacity-50">
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Enregistrer
                  </button>
                  <p className="text-xs text-charcoal/50">Au-delà de {fcfa(data.settings.approval_over_xaf)}, un second administrateur doit valider.</p>
                </form>
              </Card>
            )}
            <Card className="p-5">
              <h2 className="mb-3 font-bold">Réglages</h2>
              <div className="space-y-3 text-sm">
                <Field label="Commission (%)" value={settings.pct} onChange={(v) => setSettings({ ...settings, pct: v })} disabled={!CAN.financeSettings(role)} />
                <Field label="Dette maximale (FCFA)" value={settings.limit} onChange={(v) => setSettings({ ...settings, limit: v })} disabled={!CAN.financeSettings(role)} />
                <Field label="Seuil de double validation (FCFA)" value={settings.over} onChange={(v) => setSettings({ ...settings, over: v })} disabled={!CAN.financeSettings(role)} />
                {CAN.financeSettings(role) ? (
                  <button onClick={saveSettings} disabled={busy} className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-green font-bold text-green disabled:opacity-50">
                    <Save className="h-4 w-4" /> Enregistrer les réglages
                  </button>
                ) : (
                  <p className="text-xs text-charcoal/50">Modifiables par un super admin.</p>
                )}
              </div>
            </Card>
          </div>
        </div>
      )}
    </AdminShell>
  );
}

function Field({ label, value, onChange, disabled }: { label: string; value: string; onChange: (v: string) => void; disabled: boolean }) {
  return (
    <label className="block">
      <span className="text-xs text-charcoal/55">{label}</span>
      <input inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value.replace(/[^\d.]/g, ""))} disabled={disabled} className="mt-1 h-10 w-full rounded-xl border border-grey px-3 disabled:bg-ivory" />
    </label>
  );
}

export default withRole(FinancePage);

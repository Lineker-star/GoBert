"use client";
import { useState } from "react";
import { AlertTriangle, Eye, EyeOff, Loader2 } from "lucide-react";
import { cx } from "@/components/ui";
import { setVisibility, type Provider } from "@/lib/admin-api";
import { CAN } from "@/lib/roles";
import { useAdmin } from "@/lib/supabase";

/** Only profiles without an account can be shown/hidden; people with an account are suspended instead. */
export const canToggle = (p: Provider) => !p.owner_user_id;
export const isShown = (p: Provider) => p.is_visible !== false || !!p.owner_user_id;

export function VisibilityBadge({ provider: p }: { provider: Provider }) {
  const shown = isShown(p);
  const label = !shown ? "Masqué" : p.verification_status === "approved" ? "Visible" : "Non publié";
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold",
        label === "Visible" ? "bg-green/10 text-green" : label === "Masqué" ? "bg-charcoal/10 text-charcoal/70" : "bg-charcoal/5 text-charcoal/50",
      )}
      title={label === "Non publié" ? "Sera visible par les clients après approbation" : undefined}
    >
      {shown ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />} {label}
    </span>
  );
}

export const DemoBadge = () => <span className="rounded-lg bg-orange/15 px-2 py-0.5 text-[11px] font-bold text-[#B25E0B]">Démo</span>;

/**
 * Show or hide one or several profiles. Publishing demo profiles asks for confirmation,
 * because customers would see invented ratings and phone numbers.
 */
export function VisibilityButton({
  providers,
  show,
  label,
  onDone,
  className,
}: {
  providers: Provider[];
  show: boolean;
  label?: string;
  onDone: (message: string, ok: boolean) => void;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const targets = providers.filter((p) => canToggle(p) && isShown(p) !== show);
  const demo = targets.filter((p) => p.is_demo);
  const Icon = show ? Eye : EyeOff;
  // Showing and hiding listings is a verifier's job (admin_set_visibility); others do not see it.
  const allowed = CAN.editProvider(useAdmin()?.role ?? null);

  const run = async () => {
    setBusy(true);
    const r = await setVisibility(
      targets.map((p) => p.id),
      show,
    );
    setBusy(false);
    setConfirming(false);
    if (!r.ok) return onDone(r.error === "network" ? "Serveur injoignable. Rien n'a été modifié." : `Échec : ${r.error ?? "erreur inconnue"}`, false);
    if (r.pending) return onDone(`Plus de 20 profils à la fois : demande envoyée en « Validations », un second administrateur doit valider.`, true);
    const n = Number(r.changed ?? r.data ?? 0);
    const s = n > 1 ? "s" : "";
    const pending = show ? targets.filter((p) => p.verification_status !== "approved").length : 0;
    onDone(
      `${n} profil${s} ${show ? "affiché" : "masqué"}${s}.${pending ? ` Dont ${pending} non approuvé${pending > 1 ? "s" : ""} : les clients ne les verront qu'après approbation.` : ""}`,
      true,
    );
  };

  if (!allowed) return null;
  return (
    <>
      <button
        type="button"
        disabled={busy || targets.length === 0}
        onClick={() => (show && demo.length > 0 ? setConfirming(true) : void run())}
        className={cx(
          "inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-40",
          show ? "border-green/30 bg-white text-green hover:bg-green/5" : "border-grey bg-white text-charcoal/75 hover:border-charcoal/30",
          className,
        )}
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Icon className="h-3.5 w-3.5" />} {label ?? (show ? "Afficher" : "Masquer")}
      </button>

      {confirming && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-forest/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Afficher des profils de démonstration"
          onClick={(e) => e.target === e.currentTarget && !busy && setConfirming(false)}
        >
          <div className="w-full max-w-md whitespace-normal rounded-2xl bg-white p-5 text-left shadow-2xl">
            <p className="flex items-center gap-2 font-bold">
              <AlertTriangle className="h-5 w-5 text-orange" /> Afficher {demo.length > 1 ? `${demo.length} profils de démonstration` : "ce profil de démonstration"} ?
            </p>
            <p className="mt-2 text-sm text-charcoal/70">
              Les clients verront des <strong>notes inventées</strong> et la mention « Vérifié ». Les clients connectés pourront aussi voir des{" "}
              <strong>numéros fictifs qui peuvent appartenir à de vraies personnes</strong>. Ces profils ne peuvent accepter aucune course. À réserver aux démonstrations ; pensez à les masquer ensuite.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" disabled={busy} onClick={() => setConfirming(false)} className="h-10 rounded-xl px-4 text-sm font-semibold text-charcoal/70 hover:bg-charcoal/5">
                Annuler
              </button>
              <button type="button" disabled={busy} onClick={() => void run()} className="inline-flex h-10 items-center gap-2 rounded-xl bg-orange px-4 text-sm font-bold text-white disabled:opacity-50">
                {busy && <Loader2 className="h-4 w-4 animate-spin" />} Oui, afficher
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

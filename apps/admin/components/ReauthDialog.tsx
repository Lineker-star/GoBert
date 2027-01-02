"use client";
import { useEffect, useRef, useState } from "react";
import { Loader2, ShieldCheck, X } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { setReauthAsker } from "@/lib/reauth";

/**
 * Asks for a fresh authenticator code when the database requires one for a sensitive action
 * (code older than 10 minutes). A new code refreshes the session; the action is then repeated.
 */
export default function ReauthDialog() {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  useEffect(() => {
    setReauthAsker(
      () =>
        new Promise<boolean>((resolve) => {
          resolver.current = resolve;
          setCode("");
          setError(null);
          setOpen(true);
        }),
    );
    return () => setReauthAsker(null);
  }, []);

  const finish = (ok: boolean) => {
    setOpen(false);
    resolver.current?.(ok);
    resolver.current = null;
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code)) return setError("Saisissez le code à 6 chiffres.");
    setBusy(true);
    setError(null);
    const { data } = await supabase.auth.mfa.listFactors();
    const factors = data?.totp.filter((f) => f.status === "verified") ?? [];
    // Any of the admin's authenticators may confirm (main phone or backup).
    let ok = false;
    for (const f of factors) {
      const { error: err } = await supabase.auth.mfa.challengeAndVerify({ factorId: f.id, code });
      if (!err) {
        ok = true;
        break;
      }
    }
    setBusy(false);
    if (!ok) {
      setCode("");
      return setError("Code incorrect ou expiré.");
    }
    finish(true);
  };

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label="Confirmer avec un code">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <h2 className="flex items-center gap-2 text-lg font-extrabold">
            <ShieldCheck className="h-5 w-5 text-green" /> Confirmer l&apos;action
          </h2>
          <button type="button" onClick={() => finish(false)} aria-label="Annuler" className="rounded-full p-1 text-charcoal/50 hover:bg-charcoal/5">
            <X className="h-5 w-5" />
          </button>
        </div>
        <p className="text-sm text-charcoal/60">Action sensible : saisissez un nouveau code de votre application d&apos;authentification.</p>
        <input
          inputMode="numeric"
          autoComplete="one-time-code"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          placeholder="••••••"
          className="h-14 w-full rounded-xl border border-grey text-center text-2xl font-bold tracking-[0.5em] focus:border-green focus:outline-none"
          autoFocus
        />
        {error && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
        <button type="submit" disabled={busy || code.length !== 6} className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-green text-sm font-bold text-white disabled:opacity-50">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />} Confirmer
        </button>
      </form>
    </div>
  );
}

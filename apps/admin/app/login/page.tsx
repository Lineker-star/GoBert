"use client";
import { asset } from "@/lib/asset";
import { useEffect, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { KeyRound, Loader2, Lock, Mail, ShieldCheck, Smartphone } from "lucide-react";
import { supabase, USE_MOCKS, checkAdminSession, adminSignOut } from "@/lib/supabase";
import { acceptInvite } from "@/lib/admin-api";
import { captchaEnabled, getCaptchaToken } from "@/lib/captcha";

/** Turnstile token, or "failed" when the bot check did not pass. */
async function captchaToken(): Promise<string | undefined | "failed"> {
  if (!captchaEnabled) return undefined;
  try {
    return await getCaptchaToken();
  } catch {
    return "failed";
  }
}

type Step = "password" | "enroll" | "verify" | "invite" | "invite_sent";
const MAX_ATTEMPTS = 5;
const LOCK_MS = 60_000;

/**
 * supabase-js returns the QR code as `data:image/svg+xml;utf-8,<svg …>` with the SVG
 * not URL-encoded. A "#" (colour) or "%" in the markup then truncates the URL and the
 * image renders empty, so re-encode it.
 */
function qrDataUrl(raw: string): string {
  if (!raw) return raw;
  const svg = raw.startsWith("<") ? raw : raw.replace(/^data:image\/svg\+xml;(?:utf-8|charset=utf-8),/i, "");
  if (!svg.trimStart().startsWith("<")) return raw; // already base64 / encoded
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Admin sign-in: email + password, then a 6-digit code from an authenticator app
 * (Supabase TOTP). First-time admins enrol by scanning a QR code. Finally the
 * database must confirm the admin role for this aal2 session.
 */
export default function LoginPage() {
  const router = useRouter();
  const [step, setStep] = useState<Step>("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [factorId, setFactorId] = useState<string | null>(null);
  const [factors, setFactors] = useState<{ id: string; name: string }[]>([]);
  const [qr, setQr] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempts, setAttempts] = useState(0);
  const [lockedUntil, setLockedUntil] = useState(0);
  const [password2, setPassword2] = useState("");

  /**
   * Invitation: an existing super admin invited this address (admin_invite). The person creates
   * a password here, confirms the address from the e-mail, then signs in as usual; the database
   * gives the invited role only to that confirmed address (admin_accept_invite).
   */
  const submitInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 12) return setError("Mot de passe : 12 caractères au moins.");
    if (password !== password2) return setError("Les deux mots de passe ne sont pas identiques.");
    setBusy(true);
    setError(null);
    const cap = await captchaToken();
    if (cap === "failed") {
      setBusy(false);
      return setError("La vérification anti-robot a échoué. Rechargez la page.");
    }
    const { error: err } = await supabase.auth.signUp({ email: email.trim().toLowerCase(), password, options: { captchaToken: cap } });
    setBusy(false);
    // Same answer whether or not the address already exists or was invited (nothing to learn here).
    if (err && !/registered|exists/i.test(err.message)) return setError("Impossible pour le moment. Réessayez plus tard.");
    await adminSignOut();
    setPassword("");
    setPassword2("");
    setStep("invite_sent");
  };

  // Resume: already past password but not 2FA?
  useEffect(() => {
    checkAdminSession().then(async (s) => {
      if (s === "ok") router.replace("/overview");
      else if (s === "mfa") await prepareMfa();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fail = (msg: string) => {
    const n = attempts + 1;
    setAttempts(n);
    if (n >= MAX_ATTEMPTS) {
      setLockedUntil(Date.now() + LOCK_MS);
      setAttempts(0);
      setError("Trop de tentatives. Réessayez dans une minute.");
    } else setError(msg);
  };

  async function prepareMfa() {
    const { data, error: err } = await supabase.auth.mfa.listFactors();
    if (err) return setError(err.message);
    const verified = data.totp.filter((f) => f.status === "verified");
    if (verified.length) {
      // Main phone and backup authenticator: either one works.
      setFactors(verified.map((f) => ({ id: f.id, name: f.friendly_name ?? "Authentificateur" })));
      setFactorId(verified[0].id);
      setStep("verify");
      return;
    }
    // Clean up half-finished enrolments, then enrol a fresh authenticator.
    for (const f of data.all.filter((x) => x.status !== "verified")) await supabase.auth.mfa.unenroll({ factorId: f.id });
    const { data: en, error: enErr } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `GoBert Admin ${new Date().toISOString().slice(0, 10)}` });
    if (enErr) return setError(enErr.message);
    setFactorId(en.id);
    setQr(qrDataUrl(en.totp.qr_code));
    setSecret(en.totp.secret);
    setStep("enroll");
  }

  const submitPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (Date.now() < lockedUntil) return setError("Trop de tentatives. Réessayez dans une minute.");
    setBusy(true);
    setError(null);
    if (USE_MOCKS) {
      const res = await fetch(`${process.env.NEXT_PUBLIC_WEB_API_URL ?? "http://localhost:3000"}/api/mock/admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      }).catch(() => null);
      setBusy(false);
      if (!res?.ok) return fail("Identifiants invalides.");
      sessionStorage.setItem("gobert:admin-mock", "1");
      return router.replace("/overview");
    }
    const cap = await captchaToken();
    if (cap === "failed") {
      setBusy(false);
      return setError("La vérification anti-robot a échoué. Rechargez la page.");
    }
    const { error: err } = await supabase.auth.signInWithPassword({ email: email.trim().toLowerCase(), password, options: { captchaToken: cap } });
    if (err) {
      setBusy(false);
      return fail("Identifiants invalides.");
    }
    // First sign-in of an invited person: the database gives the invited role (or does nothing).
    await acceptInvite();
    // Not an admin: stop before any authenticator set-up, with the same answer as a wrong password.
    const { data: info } = await supabase.rpc("admin_me");
    if (!(info as { role?: string } | null)?.role) {
      await adminSignOut();
      setBusy(false);
      return fail("Identifiants invalides.");
    }
    await prepareMfa();
    setBusy(false);
  };

  const submitCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!factorId || !/^\d{6}$/.test(code)) return setError("Saisissez le code à 6 chiffres.");
    if (Date.now() < lockedUntil) return setError("Trop de tentatives. Réessayez dans une minute.");
    setBusy(true);
    setError(null);
    const { error: err } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
    if (err) {
      setBusy(false);
      setCode("");
      return fail("Code incorrect ou expiré.");
    }
    const status = await checkAdminSession();
    setBusy(false);
    if (status !== "ok") {
      await adminSignOut();
      setStep("password");
      setPassword("");
      setCode("");
      return setError("Accès refusé : ce compte n'est pas administrateur.");
    }
    router.replace("/overview");
  };

  const input = "w-full h-12 rounded-xl border border-grey bg-white px-4 text-[15px] focus:outline-none focus:border-green focus:ring-4 focus:ring-green/10";
  const button = "flex w-full h-12 items-center justify-center gap-2 rounded-xl bg-green text-sm font-bold text-white hover:bg-green-dark disabled:opacity-50";

  return (
    <main className="min-h-screen grid lg:grid-cols-2">
      <div className="hidden lg:flex flex-col justify-end bg-forest p-12 text-white">
        <Image src={asset("/logo-full-white.png")} alt="GoBert" width={640} height={202} className="h-12 w-auto self-start" />
        <p className="mt-6 text-3xl font-extrabold">Console d&apos;administration</p>
        <p className="mt-2 max-w-md text-white/70">Accès protégé : mot de passe + code d&apos;application d&apos;authentification (2FA). Toutes les actions sont journalisées.</p>
      </div>
      <div className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm space-y-5">
          <Image src={asset("/logo-full.png")} alt="GoBert" width={640} height={202} className="h-10 w-auto self-start lg:hidden" />
          {USE_MOCKS && <p className="rounded-xl bg-orange/15 px-3 py-2 text-xs font-semibold text-[#B25E0B]">Mode démo : aucune donnée réelle, 2FA désactivée. Ne jamais utiliser en production.</p>}

          {step === "password" && (
            <form onSubmit={submitPassword} className="space-y-4">
              <div>
                <h1 className="flex items-center gap-2 text-2xl font-extrabold">
                  <Lock className="w-5 h-5 text-green" /> Connexion administrateur
                </h1>
                <p className="mt-1 text-sm text-charcoal/55">Étape 1 sur 2 — identifiants.</p>
              </div>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="E-mail" autoComplete="username" required className={input} />
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Mot de passe" autoComplete="current-password" required className={input} />
              {error && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
              <button type="submit" disabled={busy} className={button}>
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />} Continuer
              </button>
            </form>
          )}

          {step === "enroll" && (
            <form onSubmit={submitCode} className="space-y-4">
              <div>
                <h1 className="flex items-center gap-2 text-2xl font-extrabold">
                  <Smartphone className="w-5 h-5 text-green" /> Activer la 2FA
                </h1>
                <p className="mt-1 text-sm text-charcoal/55">Scannez ce QR code avec Google Authenticator, Microsoft Authenticator ou Authy, puis saisissez le code affiché.</p>
              </div>
              {qr && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={qr} alt="QR code 2FA" className="mx-auto h-52 w-52 rounded-xl border border-grey bg-white p-2" />
              )}
              {secret && (
                <p className="break-all rounded-xl bg-ivory p-3 text-center font-mono text-xs">
                  Clé manuelle : <span className="font-bold">{secret}</span>
                </p>
              )}
              <input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="Code à 6 chiffres" className={`${input} text-center text-2xl tracking-[0.4em] font-bold`} autoFocus />
              {error && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
              <button type="submit" disabled={busy || code.length !== 6} className={button}>
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />} Activer et se connecter
              </button>
            </form>
          )}

          {step === "verify" && (
            <form onSubmit={submitCode} className="space-y-4">
              <div>
                <h1 className="flex items-center gap-2 text-2xl font-extrabold">
                  <ShieldCheck className="w-5 h-5 text-green" /> Vérification 2FA
                </h1>
                <p className="mt-1 text-sm text-charcoal/55">Étape 2 sur 2 — saisissez le code de votre application d&apos;authentification.</p>
                <p className="mt-2 rounded-xl bg-ivory px-3 py-2 text-xs text-charcoal/60">
                  Votre application d&apos;authentification est déjà configurée : ouvrez l&apos;entrée « GoBert » (Google Authenticator, Authy…) et saisissez son code. Le QR code n&apos;apparaît qu&apos;à la première configuration.
                </p>
              </div>
              <input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="••••••" className={`${input} h-16 text-center text-3xl tracking-[0.5em] font-bold`} autoFocus />
              {error && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
              <button type="submit" disabled={busy || code.length !== 6} className={button}>
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />} Vérifier
              </button>
              {factors.length > 1 && (
                <label className="block text-xs text-charcoal/60">
                  Application utilisée
                  <select value={factorId ?? ""} onChange={(e) => setFactorId(e.target.value)} className="mt-1 h-10 w-full rounded-xl border border-grey bg-white px-3 text-sm">
                    {factors.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <p className="rounded-xl bg-ivory px-3 py-2 text-xs text-charcoal/60">
                Téléphone perdu ? Utilisez votre authentificateur de secours (Mon compte), ou demandez à un autre super admin de réinitialiser votre 2FA.
              </p>
              <button
                type="button"
                onClick={async () => {
                  await adminSignOut();
                  setStep("password");
                }}
                className="w-full text-sm font-semibold text-charcoal/55 hover:text-charcoal"
              >
                Annuler
              </button>
            </form>
          )}

          {step === "password" && (
            <button type="button" onClick={() => { setError(null); setStep("invite"); }} className="w-full text-sm font-semibold text-green hover:underline">
              J&apos;ai reçu une invitation d&apos;administrateur
            </button>
          )}

          {step === "invite" && (
            <form onSubmit={submitInvite} className="space-y-4">
              <div>
                <h1 className="flex items-center gap-2 text-2xl font-extrabold">
                  <Mail className="w-5 h-5 text-green" /> Invitation
                </h1>
                <p className="mt-1 text-sm text-charcoal/55">Saisissez l&apos;adresse invitée et choisissez un mot de passe (12 caractères au moins). Vous recevrez un e-mail de confirmation.</p>
              </div>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="E-mail invité" autoComplete="username" required className={input} />
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Mot de passe" autoComplete="new-password" required className={input} />
              <input type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} placeholder="Confirmer le mot de passe" autoComplete="new-password" required className={input} />
              {error && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}
              <button type="submit" disabled={busy} className={button}>
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />} Créer mon accès
              </button>
              <button type="button" onClick={() => setStep("password")} className="w-full text-sm font-semibold text-charcoal/55 hover:text-charcoal">
                Annuler
              </button>
            </form>
          )}

          {step === "invite_sent" && (
            <div className="space-y-4">
              <h1 className="flex items-center gap-2 text-2xl font-extrabold">
                <Mail className="w-5 h-5 text-green" /> Vérifiez vos e-mails
              </h1>
              <p className="text-sm text-charcoal/60">
                Si cette adresse a été invitée, un e-mail de confirmation vient de partir. Cliquez sur son lien (il ouvre le site GoBert), puis revenez ici
                et connectez-vous : vous configurerez alors votre application d&apos;authentification.
              </p>
              <button type="button" onClick={() => setStep("password")} className={button}>
                Aller à la connexion
              </button>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}

import { createClient } from "@supabase/supabase-js";
import { useSyncExternalStore } from "react";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

export const USE_MOCKS = process.env.NEXT_PUBLIC_USE_MOCKS === "true";

/**
 * Admin sessions live in sessionStorage (cleared when the tab closes), under their
 * own key, and never in the same storage as the public app.
 */
export const supabase = createClient(url || "http://localhost", key || "public-anon-key", {
  auth: {
    storageKey: "gobert-admin-auth",
    storage: typeof window !== "undefined" ? window.sessionStorage : undefined,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
  },
});

export type AdminRole = "support" | "verifier" | "finance" | "super_admin";
export type AdminMe = { admin: boolean; role: AdminRole | null; name: string | null; aal: string | null; session_ends_at: string | null };

let me: AdminMe | null = null;
const listeners = new Set<() => void>();
function setMe(next: AdminMe | null) {
  me = next;
  listeners.forEach((l) => l());
}
/** The session as the database sees it (cached until the next check). */
export const currentAdmin = () => me;
/** Re-renders when the session check finishes (the role shapes menus and buttons; the database decides). */
export function useAdmin(): AdminMe | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => me,
    () => null,
  );
}

/**
 * "ok" only when signed in, past 2FA (aal2) with a code from the last 12 hours, and the database
 * confirms an admin role. "mfa" = the authenticator code is missing or more than 12 hours old.
 */
export async function checkAdminSession(): Promise<"ok" | "login" | "mfa" | "denied"> {
  if (USE_MOCKS) {
    setMe({ admin: true, role: "super_admin", name: "Démo", aal: "aal2", session_ends_at: null });
    return typeof window !== "undefined" && sessionStorage.getItem("gobert:admin-mock") ? "ok" : "login";
  }
  const { data } = await supabase.auth.getSession();
  if (!data.session) {
    setMe(null);
    return "login";
  }
  const { data: info, error } = await supabase.rpc("admin_me");
  if (error || !info) return "denied";
  setMe(info as AdminMe);
  if (!me) return "denied";
  if (me.admin && me.role) return "ok";
  if (!me.role) return "denied";
  return "mfa"; // an admin role, but no fresh authenticator code
}

export async function adminSignOut() {
  setMe(null);
  if (USE_MOCKS) sessionStorage.removeItem("gobert:admin-mock");
  else await supabase.auth.signOut();
}

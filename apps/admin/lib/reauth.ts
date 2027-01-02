// Sensitive admin actions need an authenticator code from the last 10 minutes (migration 0025:
// the database answers hint "reauth_required"). The console then asks for a fresh code once and
// repeats the action. The dialog registers itself here (components/ReauthDialog.tsx).

type Asker = () => Promise<boolean>;
let asker: Asker | null = null;
let pending: Promise<boolean> | null = null;

export function setReauthAsker(fn: Asker | null) {
  asker = fn;
}

/** Shows the code dialog (one at a time); true when a fresh code was accepted. */
export function askForCode(): Promise<boolean> {
  if (!asker) return Promise.resolve(false);
  if (!pending) pending = asker().finally(() => (pending = null));
  return pending;
}

type Err = { hint?: string | null; message?: string } | null | undefined;
export const needsCode = (e: Err) => !!e && (e.hint === "reauth_required" || /new authenticator code/i.test(e.message ?? ""));

/** Runs a database call; if it needs a fresh code, asks for one and runs it a second time. */
export async function withReauth<T extends { error: Err }>(call: () => PromiseLike<T>): Promise<T> {
  const first = await call();
  if (!needsCode(first.error)) return first;
  if (!(await askForCode())) return first;
  return call();
}

/** Plain-language message for an admin refusal from the database. */
export function adminErrorMessage(e: Err): string {
  if (!e) return "";
  switch (e.hint) {
    case "reauth_required":
      return "Confirmez avec un nouveau code d'authentification.";
    case "admin_role":
      return "Votre rôle d'administrateur ne permet pas cette action.";
    case "admin_session":
      return "Session d'administration expirée : reconnectez-vous.";
    case "self":
      return "Impossible sur votre propre compte.";
    case "last_super_admin":
      return "Il doit toujours rester au moins un super admin actif.";
    case "same_admin":
      return "Un second administrateur doit valider cette demande.";
    case "bad_transition":
      return "Cette décision n'est pas possible dans l'état actuel du profil.";
    case "doc_path":
      return "Ce document n'est pas dans le dossier du demandeur : refusé.";
    case "rate_limited":
      return "Limite atteinte pour l'heure. Réessayez plus tard.";
    case "start_date":
      return "La date de début doit être entre maintenant et 180 jours.";
    case "not_current":
      return "Seul le tarif en vigueur ou un tarif programmé peut être annulé.";
    case "nothing_to_undo":
      return "Aucun tarif précédent à rétablir.";
    case "message":
      return "Le bandeau a besoin d'un message en français.";
    case "doc_number":
      return "Le numéro doit compter 4 à 40 lettres ou chiffres.";
    case "expires_on":
      return "Date d'expiration invraisemblable.";
    case "resolution":
      return "Écrivez la résolution (5 caractères minimum) : le client la reçoit.";
    default:
      return e.message ?? "Erreur";
  }
}

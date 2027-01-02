// Which admin role sees which page. This only shapes the menu: the database checks the role again
// for every action (private.admin_permissions, migration 0025), so hiding a page is never the guard.
import type { AdminRole } from "./supabase";
export type { AdminRole };

export const ROLE_LABEL: Record<AdminRole, string> = {
  support: "Support",
  verifier: "Vérification",
  finance: "Finance",
  super_admin: "Super admin",
};

/** Pages each role may open (super_admin: all). Keep in line with private.admin_permissions. */
const PAGES: Record<Exclude<AdminRole, "super_admin">, string[]> = {
  support: ["/overview", "/incidents", "/providers", "/users", "/activity", "/reviews", "/flags", "/approvals", "/account"],
  verifier: ["/overview", "/providers", "/providers/new", "/users", "/activity", "/flags", "/approvals", "/account"],
  finance: ["/overview", "/activity", "/finance", "/approvals", "/account"],
};

export function canOpen(role: AdminRole | null | undefined, path: string): boolean {
  if (!role) return false;
  if (role === "super_admin") return true;
  return PAGES[role].some((p) => path === p || (path.startsWith(`${p}/`) && !(p === "/providers" && path === "/providers/new")));
}

/** Actions shown as buttons; the database decides in the end. */
export const CAN = {
  decide: (r: AdminRole | null) => r === "verifier" || r === "super_admin",
  openDocument: (r: AdminRole | null) => r === "verifier" || r === "super_admin",
  block: (r: AdminRole | null) => r === "support" || r === "super_admin",
  cancelTrip: (r: AdminRole | null) => r === "support" || r === "super_admin",
  reviewFlag: (r: AdminRole | null) => r === "support" || r === "verifier" || r === "super_admin",
  editProvider: (r: AdminRole | null) => r === "verifier" || r === "super_admin",
  financeAdjust: (r: AdminRole | null) => r === "finance" || r === "super_admin",
  financeSettings: (r: AdminRole | null) => r === "super_admin",
  decideApproval: (r: AdminRole | null, kind: string) =>
    r === "super_admin" || (kind === "finance_adjust" ? r === "finance" : r === "verifier"),
};

/** Which verification decisions the database accepts from each state (admin_decide, 0025). */
export function allowedDecisions(status: string): ("approve" | "reject" | "request_changes" | "suspend")[] {
  switch (status) {
    case "pending":
      return ["approve", "request_changes", "reject"];
    case "changes_requested":
      return ["reject"];
    case "suspended":
      return ["approve", "reject"];
    case "approved":
      return ["suspend"];
    default:
      return [];
  }
}

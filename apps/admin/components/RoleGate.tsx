"use client";
import type { ComponentType } from "react";
import { usePathname } from "next/navigation";
import AdminShell from "@/components/AdminShell";
import { canOpen } from "@/lib/roles";
import { useAdmin } from "@/lib/supabase";

/**
 * Mounts a console page only once the admin's role is known and allows it. Until then (or when the
 * role does not allow the page) only the shell renders: it checks the session and shows the
 * "not open to your role" notice, and the page's own data calls never start.
 */
export function withRole(Page: ComponentType) {
  return function RoleGated() {
    const role = useAdmin()?.role ?? null;
    const pathname = usePathname();
    if (role && canOpen(role, pathname)) return <Page />;
    return <AdminShell>{null}</AdminShell>;
  };
}

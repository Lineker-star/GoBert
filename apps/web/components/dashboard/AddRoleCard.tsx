"use client";
import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Bike, Building2 } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { addProviderRole } from "@/lib/api";
import { Alert, Button, Card } from "@/components/ui/primitives";

/**
 * L11: a customer can also become a rider or register a business, keeping every customer
 * feature. The new side is verified separately (the onboarding application, reviewed by an admin).
 */
export default function AddRoleCard() {
  const t = useTranslations("dashboard.customer.addRole");
  const locale = useLocale();
  const router = useRouter();
  const { user, profile, refreshProfile } = useAuth();
  const [confirm, setConfirm] = useState<"rider" | "business" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  if (!user || profile?.role !== "customer") return null;

  const go = async (kind: "rider" | "business") => {
    setBusy(true);
    setError(false);
    try {
      await addProviderRole(user.id, kind);
      await refreshProfile();
      router.push(`/${locale}/onboard`);
    } catch {
      setError(true);
      setBusy(false);
    }
  };

  return (
    <Card className="space-y-3 p-4" data-testid="add-role">
      <div>
        <p className="font-bold">{t("title")}</p>
        <p className="text-sm text-charcoal/55">{t("hint")}</p>
      </div>
      {confirm ? (
        <div className="space-y-2">
          <p className="text-sm">{t(confirm === "rider" ? "confirmRider" : "confirmBusiness")}</p>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void go(confirm)} loading={busy}>
              {t("yes")}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setConfirm(null)} disabled={busy}>
              {t("no")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <Button size="sm" variant="outline" onClick={() => setConfirm("rider")}>
            <Bike className="w-4 h-4" /> {t("rider")}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setConfirm("business")}>
            <Building2 className="w-4 h-4" /> {t("business")}
          </Button>
        </div>
      )}
      {error && <Alert tone="red">{t("error")}</Alert>}
    </Card>
  );
}

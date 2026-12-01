"use client";
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { BellRing } from "lucide-react";
import { Alert, Button, Card, Toggle } from "@/components/ui/primitives";
import { disablePush, enablePush, syncPush, type PushState } from "@/lib/push";

/** Turns phone notifications on or off. `prompt`: only shown while they are off (dashboards). */
export default function PushToggle({ prompt }: { prompt?: boolean }) {
  const t = useTranslations("push");
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    void syncPush()
      .catch((): PushState => "unsupported")
      .then((s) => live && setState(s));
    return () => {
      live = false;
    };
  }, []);

  if (!state || state === "unsupported") return null;

  const change = async (on: boolean) => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      if (on) setState(await enablePush());
      else {
        await disablePush();
        setState("off");
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const problem = state === "denied" ? t("denied") : state === "install" ? t("install") : failed ? t("failed") : null;

  if (prompt) {
    if (state === "on") return null;
    return (
      <Alert
        tone="orange"
        icon={<BellRing className="h-4 w-4" />}
        title={t("title")}
        action={
          state === "off" ? (
            <Button size="sm" onClick={() => void change(true)} loading={busy}>
              {t("enable")}
            </Button>
          ) : undefined
        }
      >
        {problem ?? t("riderHint")}
      </Alert>
    );
  }

  return (
    <Card className="p-5">
      {state === "on" || state === "off" ? (
        <Toggle checked={state === "on"} onChange={(v) => void change(v)} label={t("title")} description={t("hint")} />
      ) : (
        <p className="font-bold">{t("title")}</p>
      )}
      {problem && <p className="mt-2 text-sm text-[#B25E0B]">{problem}</p>}
    </Card>
  );
}

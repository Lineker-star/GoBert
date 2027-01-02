"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Flag, Siren } from "lucide-react";
import { Alert, Button, Card, Select, Textarea } from "@/components/ui/primitives";
import { raiseSos, reportIncident, type IncidentKind } from "@/lib/booking-api";
import { useErrorText } from "@/lib/errors";

/** The phone's position, or null after a few seconds (an alert never waits on the GPS). */
function position(timeoutMs = 3000): Promise<{ lat: number; lng: number } | null> {
  if (typeof navigator === "undefined" || !navigator.geolocation) return Promise.resolve(null);
  return new Promise((resolve) => {
    const done = setTimeout(() => resolve(null), timeoutMs);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        clearTimeout(done);
        resolve({ lat: p.coords.latitude, lng: p.coords.longitude });
      },
      () => {
        clearTimeout(done);
        resolve(null);
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 60_000 },
    );
  });
}

/**
 * SOS during a trip: alerts GoBert's team with the position, then opens the phone's dialer on 117.
 * The call goes ahead even if the alert could not be sent.
 */
export function SosButton({ bookingId, className }: { bookingId: string; className?: string }) {
  const t = useTranslations("safety");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");

  async function sos() {
    setState("sending");
    const sent = await Promise.race([
      position().then((at) => raiseSos(bookingId, at)).then(() => true, () => false),
      new Promise<boolean>((r) => setTimeout(() => r(false), 6000)),
    ]);
    setState(sent ? "sent" : "failed");
    window.location.href = "tel:117";
  }

  return (
    <div className={className}>
      <Button variant="danger" block onClick={sos} loading={state === "sending"} aria-describedby={`sos-${bookingId}`}>
        <Siren className="h-4 w-4" /> {t("sos")}
      </Button>
      <p id={`sos-${bookingId}`} className="mt-1 text-center text-[11px] text-charcoal/55" role="status">
        {state === "sent" ? t("sosSent") : state === "failed" ? t("sosFailed") : t("sosHint")}
      </p>
    </div>
  );
}

const KINDS: IncidentKind[] = ["dispute", "safety", "lost_item", "accident", "other"];

/** "Report a problem" on a trip the user took part in (either side). */
export function ReportProblem({ bookingId, className }: { bookingId: string; className?: string }) {
  const t = useTranslations("safety");
  const errorText = useErrorText();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<IncidentKind>("dispute");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (done)
    return (
      <div className={className}>
        <Alert tone="green">{t("reported")}</Alert>
      </div>
    );
  if (!open)
    return (
      <Button variant="ghost" size="sm" className={className} onClick={() => setOpen(true)}>
        <Flag className="h-4 w-4" /> {t("report")}
      </Button>
    );

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await reportIncident(bookingId, kind, text.trim());
      setDone(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className={className}>
      <form onSubmit={submit} className="space-y-3 p-4">
        <p className="font-bold">{t("report")}</p>
        <label className="block text-sm">
          <span className="mb-1 block text-charcoal/60">{t("kindLabel")}</span>
          <Select value={kind} onChange={(e) => setKind(e.target.value as IncidentKind)}>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`kind.${k}`)}
              </option>
            ))}
          </Select>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-charcoal/60">{t("describe")}</span>
          <Textarea value={text} onChange={(e) => setText(e.target.value)} required minLength={10} maxLength={1000} />
        </label>
        {error && <Alert tone="red">{error}</Alert>}
        <div className="flex gap-2">
          <Button type="submit" loading={busy} disabled={text.trim().length < 10}>
            {t("send")}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
            {t("cancel")}
          </Button>
        </div>
      </form>
    </Card>
  );
}

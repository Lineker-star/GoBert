"use client";
import { useCallback, useEffect, useState } from "react";
import { getIncomingForProvider, type Booking } from "@/lib/booking-api";
import { pushActive } from "@/lib/push";

/** With push on, the phone is told about trips at once, so it can ask the server less often. */
const delay = () => (!pushActive() ? 3000 : document.visibilityState === "visible" ? 5000 : 15_000);

/**
 * Trip requests for an online rider. Each call also tells the server the rider is reachable,
 * so it keeps running in the background. The next call starts only after the previous one
 * ends, so slow networks never pile up requests.
 */
export function useIncomingRequests(providerId: string | null, enabled: boolean) {
  const [incoming, setIncoming] = useState<Booking[]>([]);

  const poll = useCallback(async () => {
    if (providerId) setIncoming(await getIncomingForProvider(providerId));
  }, [providerId]);

  useEffect(() => {
    if (!providerId || !enabled) {
      setIncoming([]);
      return;
    }
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let again = false;
    const loop = async () => {
      clearTimeout(timer);
      if (running) {
        again = true; // something arrived during the current check: check once more
        return;
      }
      running = true;
      const list = await getIncomingForProvider(providerId).catch(() => null);
      running = false;
      if (!active) return;
      if (list) setIncoming(list);
      timer = setTimeout(loop, again ? 0 : delay());
      again = false;
    };
    void loop();
    const onPush = (e: MessageEvent) => {
      if (e.data?.type === "gobert-push" && e.data.kind === "trip") void loop();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void loop();
    };
    navigator.serviceWorker?.addEventListener("message", onPush);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      clearTimeout(timer);
      navigator.serviceWorker?.removeEventListener("message", onPush);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [providerId, enabled]);

  return { incoming, refresh: poll };
}

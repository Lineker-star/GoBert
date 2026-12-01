"use client";
import { useCallback, useEffect, useState } from "react";
import { getIncomingForProvider, type Booking } from "@/lib/booking-api";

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
    const loop = async () => {
      const list = await getIncomingForProvider(providerId).catch(() => null);
      if (!active) return;
      if (list) setIncoming(list);
      timer = setTimeout(loop, 3000);
    };
    void loop();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [providerId, enabled]);

  return { incoming, refresh: poll };
}

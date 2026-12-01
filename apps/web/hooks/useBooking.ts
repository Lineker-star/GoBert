"use client";
import { useEffect, useState } from "react";
import { getBooking, type Booking } from "@/lib/booking-api";

const LIVE = ["requested", "accepted", "arriving", "in_progress"];

/** Follows a trip: every 2 s while it is live, rarely once it is over, paused in the background. */
export function useBooking(bookingId: string | null) {
  const [booking, setBooking] = useState<Booking | null>(null);

  useEffect(() => {
    setBooking(null);
    if (!bookingId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    const poll = async () => {
      clearTimeout(timer);
      if (running || !active) return;
      running = true;
      let wait = 2000;
      if (document.visibilityState === "visible") {
        const b = await getBooking(bookingId).catch(() => null);
        if (!active) return;
        if (b) setBooking(b);
        if (b && !LIVE.includes(b.status)) wait = 30_000;
        else if (!b) wait = 4000;
      }
      running = false;
      timer = setTimeout(poll, wait);
    };
    void poll();
    const wake = () => document.visibilityState === "visible" && void poll();
    document.addEventListener("visibilitychange", wake);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [bookingId]);

  return { booking };
}

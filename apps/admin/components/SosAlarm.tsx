"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Siren, Volume2, VolumeX } from "lucide-react";
import { getAlerts, type Alerts } from "@/lib/admin-api";

/** A short two-tone siren through WebAudio (no sound file to load, works offline). */
function beep(ctx: AudioContext) {
  const t = ctx.currentTime;
  for (const [i, f] of [880, 660, 880, 660].entries()) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "square";
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t + i * 0.25);
    g.gain.exponentialRampToValueAtTime(0.15, t + i * 0.25 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.25 + 0.22);
    o.connect(g).connect(ctx.destination);
    o.start(t + i * 0.25);
    o.stop(t + i * 0.25 + 0.24);
  }
}

/**
 * Checks for open SOS alerts every 10 seconds, on every console page. While one is open and nobody
 * has taken it, a red banner shows and a siren sounds every 4 seconds. "Couper le son" mutes it until
 * a newer alert arrives. Taking the file (Incidents page) stops the alarm for every admin.
 */
export default function SosAlarm({ canHandle, onCount }: { canHandle: boolean; onCount?: (incidentsOpen: number) => void }) {
  const [alerts, setAlerts] = useState<Alerts | null>(null);
  const [mutedAt, setMutedAt] = useState<string | null>(null);
  const ctx = useRef<AudioContext | null>(null);
  const onCountRef = useRef(onCount);
  onCountRef.current = onCount;

  useEffect(() => {
    let stop = false;
    const load = () =>
      void getAlerts().then((a) => {
        if (stop || !a) return;
        setAlerts(a);
        onCountRef.current?.(a.incidents_open);
      });
    load();
    const id = setInterval(load, 10_000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, []);

  const ringing = !!alerts && alerts.sos_open > 0 && alerts.sos_latest_at !== mutedAt;

  useEffect(() => {
    if (!ringing) return;
    const ring = () => {
      try {
        ctx.current ??= new AudioContext();
        if (ctx.current.state === "suspended") void ctx.current.resume();
        beep(ctx.current);
      } catch {
        // No sound available: the banner is still there.
      }
    };
    ring();
    const id = setInterval(ring, 4_000);
    return () => clearInterval(id);
  }, [ringing]);

  if (!alerts || alerts.sos_open === 0) return null;
  return (
    <div role="alert" className="sticky top-14 z-30 -mx-4 -mt-4 mb-4 flex flex-wrap items-center gap-3 bg-red-600 px-4 py-3 text-white shadow-lg sm:-mx-8 sm:-mt-8 lg:top-0">
      <Siren className="h-5 w-5 animate-pulse" />
      <p className="flex-1 font-bold">
        {alerts.sos_open === 1 ? "1 alerte SOS ouverte" : `${alerts.sos_open} alertes SOS ouvertes`}
        {!canHandle && <span className="ml-2 font-normal">: prévenez le support.</span>}
      </p>
      {canHandle && (
        <Link href="/incidents" className="rounded-lg bg-white px-3 py-1.5 text-sm font-bold text-red-700">
          Ouvrir les incidents
        </Link>
      )}
      {ringing ? (
        <button onClick={() => setMutedAt(alerts.sos_latest_at)} className="flex items-center gap-1 rounded-lg border border-white/60 px-3 py-1.5 text-sm">
          <VolumeX className="h-4 w-4" /> Couper le son
        </button>
      ) : (
        <button onClick={() => setMutedAt(null)} className="flex items-center gap-1 rounded-lg border border-white/60 px-3 py-1.5 text-sm">
          <Volume2 className="h-4 w-4" /> Remettre le son
        </button>
      )}
    </div>
  );
}

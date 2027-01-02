"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useGeolocation, useWakeLock } from "@/hooks/useGeolocation";
import { shouldSend } from "@/lib/geo-filter";
import { ProviderReviews } from "@/components/reviews/Reviews";
import PushToggle from "@/components/pwa/PushToggle";
import { MediaEditor } from "./MediaEditor";
import { useLocale, useTranslations } from "next-intl";
import {
  BadgeCheck,
  Banknote,
  CalendarDays,
  Flag,
  KeyRound,
  MapPin,
  Navigation,
  Package,
  Phone,
  Play,
  Power,
  Star,
  TrendingUp,
} from "lucide-react";
import { useAuth } from "@/lib/auth";
import { useAccount, usePolling } from "@/hooks/useAccount";
import { useIncomingRequests } from "@/hooks/useIncomingRequests";
import { useBooking } from "@/hooks/useBooking";
import { acceptBooking, declineBooking, setBookingStatus, startTrip, type Booking } from "@/lib/booking-api";
import { getStatement, type RiderStatement } from "@/lib/sb-api";
import { USE_MOCKS } from "@/lib/api";
import { acceptParcel, deliverParcel, getProviderBookings, getProviderParcels, pickupParcel, setOnline } from "@/lib/api";
import { dayInDouala, formatDate, formatKm, formatXAF, todayISO, whatsappLink } from "@/lib/format";
import { Alert, Badge, Button, Card, EmptyState, Input, PageLoader, RouteLine, STATUS_TONE, SectionTitle, Stat, cx } from "@/components/ui/primitives";
import { VEHICLE_ICON } from "@/components/ui/brand";
import { VerificationPanel } from "./VerificationPanel";
import { ReportProblem, SosButton } from "@/components/booking/SafetyActions";
import type { ExpressParcel, MockProvider } from "@/lib/mock-store";

const REQUEST_TIMEOUT_S = 30;
const ACTIVE = ["accepted", "arriving", "in_progress"];

export default function RiderDashboard() {
  const t = useTranslations();
  const locale = useLocale();
  const { profile } = useAuth();
  const { account, loading, refresh } = useAccount(profile?.id, 15_000);
  const provider = account?.provider ?? null;

  if (loading && !account) return <PageLoader label={t("common.loading")} />;

  if (!provider) {
    const step = account?.draft?.step ?? 0;
    return (
      <div className="mx-auto max-w-2xl space-y-5">
        <Header name={profile?.full_name} />
        <Card className="p-6">
          <p className="text-lg font-extrabold">{t("dashboard.rider.finishTitle")}</p>
          <p className="mt-1 text-sm text-charcoal/60">{t("dashboard.rider.finishHint")}</p>
          <div className="mt-4 h-2 overflow-hidden rounded-full bg-grey">
            <div className="h-full bg-green" style={{ width: `${Math.max(8, ((step + 1) / 6) * 100)}%` }} />
          </div>
          <Button href={`/${locale}/onboard`} variant="accent" className="mt-5">
            {account?.draft ? t("dashboard.rider.continueOnboarding") : t("dashboard.rider.startOnboarding")}
          </Button>
        </Card>
      </div>
    );
  }

  if (provider.verification_status !== "approved") {
    const canEdit = provider.verification_status === "changes_requested" || provider.verification_status === "rejected";
    return (
      <div className="mx-auto max-w-2xl space-y-5">
        <Header name={profile?.full_name} />
        <VerificationPanel provider={provider} onEdit={canEdit ? () => (window.location.href = `/${locale}/onboard`) : undefined} />
        <Card className="p-5">
          <p className="font-bold">{t("dashboard.rider.whileWaiting")}</p>
          <ul className="mt-3 space-y-2 text-sm text-charcoal/70">
            {[1, 2, 3].map((n) => (
              <li key={n} className="flex gap-2">
                <BadgeCheck className="w-4 h-4 mt-0.5 shrink-0 text-green" />
                {t(`dashboard.rider.tip${n}`)}
              </li>
            ))}
          </ul>
        </Card>
      </div>
    );
  }

  return <ApprovedRider provider={provider} onChange={refresh} />;
}

function Header({ name }: { name?: string | null }) {
  const t = useTranslations();
  return (
    <div>
      <p className="text-sm text-charcoal/55">{t("roles.rider.label")}</p>
      <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">{t("dashboard.hello", { name: name?.split(" ")[0] ?? "" })}</h1>
    </div>
  );
}

function ApprovedRider({ provider, onChange }: { provider: MockProvider; onChange: () => void }) {
  const t = useTranslations();
  const locale = useLocale();
  const providerId = provider.id;
  const [isOnline, setIsOnline] = useState(provider.is_online);
  const [toggling, setToggling] = useState(false);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [countdown, setCountdown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [lostRace, setLostRace] = useState(false);

  useEffect(() => {
    setIsOnline(provider.is_online);
  }, [provider.is_online]);

  // Live position while online: sent when the rider moves, more often during a trip (so the
  // customer sees a smooth ride), rarely when standing still (to save battery and data).
  const geo = useGeolocation(isOnline, { background: true });
  useWakeLock(isOnline);
  const onTrip = !!currentId;
  const lastSent = useRef<{ lat: number; lng: number; at: number } | null>(null);
  const sending = useRef(false);
  useEffect(() => {
    const pos = geo.position;
    if (!isOnline || toggling || !pos || pos.accuracy > 500 || sending.current) return;
    if (!shouldSend(lastSent.current, pos, Date.now(), onTrip)) return;
    sending.current = true;
    const previous = lastSent.current;
    lastSent.current = { lat: pos.lat, lng: pos.lng, at: Date.now() };
    void setOnline(providerId, true, { lat: pos.lat, lng: pos.lng }).then((ok) => {
      sending.current = false;
      if (!ok) lastSent.current = previous; // not received: try again with the next position
    });
  }, [geo.position, isOnline, toggling, onTrip, providerId]);

  const loadTrips = useCallback(() => getProviderBookings(providerId), [providerId]);
  const { value: trips, refresh: refreshTrips } = usePolling(loadTrips, 8_000, []);
  const offersExpress = provider.services.includes("express");
  const loadParcels = useCallback(() => getProviderParcels(providerId), [providerId]);
  const { value: parcels, refresh: refreshParcels } = usePolling(offersExpress ? loadParcels : null, 6_000, []);

  // Resume an ongoing trip after a reload.
  useEffect(() => {
    if (!currentId) {
      const ongoing = trips.find((b) => ACTIVE.includes(b.status));
      if (ongoing) setCurrentId(ongoing.id);
    }
  }, [trips, currentId]);

  const { incoming } = useIncomingRequests(providerId, isOnline && !currentId);
  const { booking: current } = useBooking(currentId);
  const [cancelled, setCancelled] = useState(false);
  const currentStatus = current?.status;
  // The customer cancelled (or the trip ended elsewhere): free the rider for new requests.
  useEffect(() => {
    if (!currentStatus || ACTIVE.includes(currentStatus)) return;
    if (currentStatus === "cancelled") setCancelled(true);
    setCurrentId(null);
    void refreshTrips();
  }, [currentStatus, refreshTrips]);
  const request: Booking | null = incoming[0] ?? null;
  const requestId = request?.id ?? null;

  // Countdown per request; when it runs out the request is declined so it goes to the next rider.
  useEffect(() => {
    if (!requestId) {
      setCountdown(0);
      return;
    }
    let remaining = REQUEST_TIMEOUT_S;
    setCountdown(remaining);
    setLostRace(false);
    try {
      navigator.vibrate?.([200, 100, 200]);
    } catch {
      // vibration unsupported
    }
    const id = setInterval(() => {
      remaining -= 1;
      setCountdown(Math.max(0, remaining));
      if (remaining <= 0) {
        clearInterval(id);
        void declineBooking(requestId, providerId);
      }
    }, 1000);
    return () => clearInterval(id);
  }, [requestId, providerId]);

  const toggleOnline = async () => {
    const next = !isOnline;
    setToggling(true);
    setToggleError(null);
    const loc = await new Promise<{ lat: number; lng: number } | undefined>((resolve) => {
      if (!next || !navigator.geolocation) return resolve(undefined);
      navigator.geolocation.getCurrentPosition(
        (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
        () => resolve(undefined),
        { enableHighAccuracy: true, timeout: 8000, maximumAge: 10_000 },
      );
    });
    const ok = await setOnline(providerId, next, loc);
    setToggling(false);
    if (!ok) return setToggleError(t("dashboard.rider.toggleFailed"));
    setIsOnline(next);
    onChange();
  };

  const accept = async () => {
    if (!request || busy) return;
    setBusy(true);
    const won = await acceptBooking(request.id, providerId).catch(() => false);
    setBusy(false);
    setCancelled(false);
    if (won) setCurrentId(request.id);
    else setLostRace(true);
  };

  const started = () => {
    void refreshTrips();
  };

  const advance = async (status: "arriving" | "in_progress" | "completed") => {
    if (!currentId) return;
    setBusy(true);
    await setBookingStatus(currentId, status);
    setBusy(false);
    if (status === "completed") {
      setCurrentId(null);
      void refreshTrips();
      onChange();
    }
  };

  const today = todayISO();
  const stats = useMemo(() => {
    const done = trips.filter((b) => b.status === "completed");
    const todays = done.filter((b) => dayInDouala(b.completed_at) === today);
    // Last 7 days, oldest first, for the earnings chart.
    const week = Array.from({ length: 7 }, (_, i) => {
      const day = dayInDouala(new Date(Date.now() - (6 - i) * 86_400_000));
      const list = done.filter((b) => dayInDouala(b.completed_at) === day);
      return { day, earnings: list.reduce((s, b) => s + (b.fare_final_xaf ?? b.fare_estimate_xaf ?? 0), 0), trips: list.length };
    });
    return { todayEarnings: todays.reduce((s, b) => s + (b.fare_final_xaf ?? 0), 0), todayTrips: todays.length, week };
  }, [trips, today]);

  const VIcon = VEHICLE_ICON[provider.vehicle?.type ?? "moto"];

  return (
    <div className="space-y-6">
      {/* Online hero */}
      <div className={cx("relative overflow-hidden rounded-[1.75rem] p-6 text-white transition-colors", isOnline ? "bg-gradient-to-br from-green to-forest" : "bg-charcoal")}>
        <div className="flex flex-wrap items-center gap-5">
          <div className="flex-1 min-w-[14rem]">
            <div className="flex items-center gap-2 text-sm text-white/75">
              <VIcon className="w-4 h-4" />
              {provider.vehicle ? `${provider.vehicle.brand} ${provider.vehicle.model} · ${provider.vehicle.plate}` : ""}
              <Badge tone="green" className="!bg-white/15 !text-white">
                <BadgeCheck className="w-3.5 h-3.5" /> {t("status.approved")}
              </Badge>
            </div>
            <p className="mt-2 text-2xl font-extrabold text-white">{isOnline ? t("dashboard.rider.youAreOnline") : t("dashboard.rider.youAreOffline")}</p>
            <p className="mt-1 text-sm text-white/70">{isOnline ? (currentId ? t("dashboard.rider.onTrip") : t("dashboard.rider.waiting")) : t("dashboard.rider.offlineHint")}</p>
          </div>
          <button
            onClick={toggleOnline}
            disabled={toggling || (!!currentId && isOnline)}
            className={cx(
              "relative flex h-24 w-24 shrink-0 flex-col items-center justify-center rounded-full font-extrabold shadow-xl transition active:scale-95 disabled:opacity-60",
              isOnline ? "bg-white text-forest" : "bg-orange text-white",
            )}
            aria-pressed={isOnline}
          >
            {isOnline && <span className="absolute inset-0 rounded-full animate-pulse-ring" aria-hidden />}
            <Power className="w-7 h-7" />
            <span className="text-xs mt-1">{isOnline ? t("dashboard.rider.goOffline") : t("dashboard.rider.goOnline")}</span>
          </button>
        </div>
        {toggleError && <p className="mt-3 text-sm text-orange">{toggleError}</p>}
        {isOnline && (
          <p className="mt-3 flex items-center gap-2 text-xs font-semibold text-white/80" role="status">
            <MapPin className="h-4 w-4" />
            {geo.status === "denied"
              ? t("dashboard.rider.gpsDenied")
              : geo.position
                ? t("dashboard.rider.gpsOk", { meters: Math.round(geo.position.accuracy) })
                : t("dashboard.rider.gpsWaiting")}
          </p>
        )}
      </div>

      <PushToggle prompt />

      {cancelled && !currentId && (
        <Alert
          tone="orange"
          action={
            <Button size="sm" variant="outline" onClick={() => setCancelled(false)}>
              OK
            </Button>
          }
        >
          {t("dashboard.rider.customerCancelled")}
        </Alert>
      )}
      {(!provider.photo || !provider.photos?.length) && !provider.pending_media && (
        <Alert
          tone="orange"
          action={
            <Button size="sm" href="#photos">
              {t("photos.add")}
            </Button>
          }
        >
          {t("photos.missing")}
        </Alert>
      )}

      {/* Stats */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t("dashboard.rider.stats.today")} value={formatXAF(stats.todayEarnings, locale)} icon={<Banknote className="w-5 h-5" />} />
        <Stat label={t("dashboard.rider.stats.tripsToday")} value={stats.todayTrips} icon={<TrendingUp className="w-5 h-5" />} tone="forest" />
        <Stat label={t("dashboard.rider.stats.rating")} value={provider.rating_count ? `${provider.rating_avg.toFixed(1)} ★` : "—"} icon={<Star className="w-5 h-5" />} tone="orange" />
        <Stat label={t("dashboard.rider.stats.total")} value={formatXAF(provider.earnings_xaf, locale)} icon={<CalendarDays className="w-5 h-5" />} />
      </div>

      <WeekEarnings week={stats.week} />
      <RiderStatementCard />

      {/* Current trip */}
      {current && ACTIVE.includes(current.status) && (
        <Card className="p-5 border-green/40">
          <div className="flex items-center justify-between">
            <SectionTitle className="!mb-0">{t("dashboard.rider.currentTrip")}</SectionTitle>
            <Badge tone={STATUS_TONE[current.status]}>{t(`booking.status.${current.status}`)}</Badge>
          </div>
          <div className="mt-4 grid gap-5 sm:grid-cols-[1fr_auto]">
            <RouteLine from={current.pickup.label} to={current.dropoff.label} fromLabel={t("booking.pickup")} toLabel={t("booking.dropoff")} />
            <div className="sm:text-right">
              <p className="text-xs text-charcoal/50">{t(`payments.${current.payment_method}`)}</p>
              <p className="text-2xl font-extrabold text-green">{formatXAF(current.fare_estimate_xaf, locale)}</p>
              <p className="text-xs text-charcoal/50">{formatKm(current.distance_m, locale)}</p>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            {current.passenger_phone && (
              <>
                <Button href={`tel:${current.passenger_phone}`} variant="outline" size="sm">
                  <Phone className="w-4 h-4" /> {t("common.call")}
                </Button>
                <Button href={whatsappLink(current.passenger_phone)} variant="outline" size="sm">
                  WhatsApp
                </Button>
              </>
            )}
            <Button
              href={`https://www.openstreetmap.org/directions?route=${current.pickup.lat}%2C${current.pickup.lng}%3B${current.dropoff.lat}%2C${current.dropoff.lng}`}
              variant="outline"
              size="sm"
            >
              <Navigation className="w-4 h-4" /> {t("dashboard.rider.navigate")}
            </Button>
          </div>
          <div className="mt-4">
            {current.status === "accepted" && (
              <Button block size="lg" onClick={() => advance("arriving")} loading={busy}>
                <MapPin className="w-5 h-5" /> {t("dashboard.rider.arrived")}
              </Button>
            )}
            {current.status === "arriving" && <StartWithPin bookingId={current.id} onStarted={started} />}
            {current.status === "in_progress" && (
              <Button block size="lg" variant="accent" onClick={() => advance("completed")} loading={busy}>
                <Flag className="w-5 h-5" />
                {current.payment_method === "cash" ? t("dashboard.rider.completeCash", { amount: formatXAF(current.fare_estimate_xaf, locale) }) : t("dashboard.rider.complete")}
              </Button>
            )}
          </div>
          <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_auto] sm:items-start">
            <SosButton bookingId={current.id} />
            <ReportProblem bookingId={current.id} />
          </div>
        </Card>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {offersExpress && <ExpressJobs providerId={providerId} parcels={parcels} onChange={refreshParcels} />}
        <section className={offersExpress ? "" : "lg:col-span-2"}>
          <SectionTitle>{t("dashboard.rider.recentTrips")}</SectionTitle>
          <Card>
            {trips.length === 0 ? (
              <EmptyState icon={<CalendarDays className="w-6 h-6" />} title={t("dashboard.rider.noTrips")} description={t("dashboard.rider.noTripsHint")} />
            ) : (
              <ul className="divide-y divide-grey/70">
                {trips.slice(0, 6).map((b) => (
                  <li key={b.id} className="flex items-center gap-3 p-4">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold">
                        {b.pickup.label} → {b.dropoff.label}
                      </p>
                      <p className="text-xs text-charcoal/50">
                        {formatDate(b.created_at, locale, true)}
                        {b.rating ? ` · ${b.rating}★` : ""}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-bold">{formatXAF(b.fare_final_xaf ?? b.fare_estimate_xaf, locale)}</p>
                      <Badge tone={STATUS_TONE[b.status] ?? "grey"}>{t(`status.${b.status}`)}</Badge>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <MediaEditor provider={provider} onChange={onChange} />
        <ProviderReviews providerId={providerId} />
      </div>

      {/* Incoming request sheet */}
      {request && countdown > 0 && !currentId && (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-forest/50 backdrop-blur-[2px] p-0 sm:p-4" role="alertdialog" aria-label={t("dashboard.rider.newRequest")}>
          <div className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-white p-6 shadow-2xl animate-slide-in-bottom">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-lg font-extrabold">{t(request.direct ? "dashboard.rider.directRequest" : "dashboard.rider.newRequest")}</p>
                {request.pickup_distance_m != null && (
                  <p className="text-xs font-semibold text-charcoal/60">{t("dashboard.rider.pickupAt", { distance: formatKm(request.pickup_distance_m, locale) })}</p>
                )}
              </div>
              <span className="relative flex h-12 w-12 items-center justify-center">
                <svg className="absolute inset-0 -rotate-90" viewBox="0 0 36 36" aria-hidden>
                  <circle cx="18" cy="18" r="16" fill="none" stroke="#E8ECE9" strokeWidth="3" />
                  <circle
                    cx="18"
                    cy="18"
                    r="16"
                    fill="none"
                    stroke="#F28C28"
                    strokeWidth="3"
                    strokeDasharray={100}
                    strokeDashoffset={100 - (countdown / REQUEST_TIMEOUT_S) * 100}
                    pathLength={100}
                    strokeLinecap="round"
                  />
                </svg>
                <span className="text-sm font-extrabold text-orange">{countdown}</span>
              </span>
            </div>
            <div className="mt-4 rounded-2xl bg-ivory p-4">
              <RouteLine from={request.pickup.label} to={request.dropoff.label} fromLabel={t("booking.pickup")} toLabel={t("booking.dropoff")} />
            </div>
            <div className="mt-4 flex items-end justify-between">
              <div>
                <p className="text-xs text-charcoal/50">
                  {formatKm(request.distance_m, locale)} · {t(`payments.${request.payment_method}`)}
                </p>
                {request.notes && <p className="mt-1 text-xs text-charcoal/70">“{request.notes}”</p>}
              </div>
              <p className="text-3xl font-extrabold text-green">{formatXAF(request.fare_estimate_xaf, locale)}</p>
            </div>
            {lostRace && (
              <div className="mt-3">
                <Alert tone="orange">{t("dashboard.rider.lostRace")}</Alert>
              </div>
            )}
            <div className="mt-5 grid grid-cols-2 gap-3">
              <Button variant="outline" size="lg" onClick={() => declineBooking(request.id, providerId)}>
                {t("dashboard.rider.decline")}
              </Button>
              <Button size="lg" onClick={accept} loading={busy}>
                {t("dashboard.rider.accept")}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Delivery jobs for approved providers offering GoBert Express (riders and businesses). */
export function ExpressJobs({ providerId, parcels, onChange }: { providerId: string; parcels: ExpressParcel[]; onChange: () => void }) {
  const t = useTranslations();
  const locale = useLocale();
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (id: string, fn: () => Promise<{ ok: boolean }>, failMsg: string) => {
    setBusy(id);
    setError(null);
    const r = await fn().catch(() => ({ ok: false }));
    setBusy(null);
    if (!r.ok) setError(failMsg);
    onChange();
  };

  const open = parcels.filter((p) => p.status === "requested");
  const mine = parcels.filter((p) => p.provider_id === providerId && p.status !== "delivered");

  return (
    <section>
      <SectionTitle>
        <span className="inline-flex items-center gap-2">
          <Package className="w-5 h-5 text-orange" /> {t("dashboard.express.title")}
        </span>
      </SectionTitle>
      <Card>
        {error && (
          <div className="p-4 pb-0">
            <Alert tone="red">{error}</Alert>
          </div>
        )}
        {open.length + mine.length === 0 ? (
          <EmptyState icon={<Package className="w-6 h-6" />} title={t("dashboard.express.empty")} />
        ) : (
          <ul className="divide-y divide-grey/70">
            {[...mine, ...open].map((p) => (
              <li key={p.id} className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-bold truncate">
                      {p.pickup.label} → {p.dropoff.label}
                    </p>
                    <p className="text-xs text-charcoal/55">
                      {t(`parcelSizes.${p.size}.name`)} · {p.receiver_name}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-extrabold text-green">{formatXAF(p.fare_xaf, locale)}</p>
                    <Badge tone={STATUS_TONE[p.status]}>{t(`status.${p.status}`)}</Badge>
                  </div>
                </div>
                {p.status === "requested" && (
                  <Button block size="sm" loading={busy === p.id} onClick={() => run(p.id, () => acceptParcel(p.id, providerId), t("dashboard.express.taken"))}>
                    {t("dashboard.express.accept")}
                  </Button>
                )}
                {p.status === "accepted" && p.provider_id === providerId && (
                  <div className="flex gap-2">
                    <Button href={`tel:${p.sender_phone}`} variant="outline" size="sm">
                      <Phone className="w-4 h-4" />
                    </Button>
                    <Button block size="sm" loading={busy === p.id} onClick={() => run(p.id, () => pickupParcel(p.id, providerId), t("common.error"))}>
                      {t("dashboard.express.pickedUp")}
                    </Button>
                  </div>
                )}
                {p.status === "in_transit" && p.provider_id === providerId && p.code_locked && <Alert tone="orange">{t("dashboard.express.locked")}</Alert>}
                {p.status === "in_transit" && p.provider_id === providerId && (
                  <div className="flex gap-2">
                    <Input
                      inputMode="numeric"
                      maxLength={4}
                      placeholder={t("dashboard.express.code")}
                      value={codes[p.id] ?? ""}
                      onChange={(e) => setCodes((c) => ({ ...c, [p.id]: e.target.value.replace(/\D/g, "") }))}
                      className="h-9 text-sm"
                    />
                    <Button
                      variant="accent"
                      size="sm"
                      loading={busy === p.id}
                      disabled={(codes[p.id] ?? "").length !== 4}
                      onClick={() => run(p.id, () => deliverParcel(p.id, providerId, codes[p.id] ?? ""), t("dashboard.express.wrongCode"))}
                    >
                      {t("dashboard.express.deliver")}
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </section>
  );
}

/** Earnings for the last 7 days as a small bar chart. */
function WeekEarnings({ week }: { week: { day: string; earnings: number; trips: number }[] }) {
  const t = useTranslations("dashboard.rider.week");
  const locale = useLocale();
  const max = Math.max(1, ...week.map((d) => d.earnings));
  const total = week.reduce((s, d) => s + d.earnings, 0);
  const trips = week.reduce((s, d) => s + d.trips, 0);
  const weekday = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(locale === "en" ? "en-GB" : "fr-FR", { weekday: "short" });
  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <SectionTitle className="!mb-0">{t("title")}</SectionTitle>
          <p className="text-xs text-charcoal/50">{t("trips", { count: trips })}</p>
        </div>
        <p className="text-2xl font-extrabold text-green">{formatXAF(total, locale)}</p>
      </div>
      <div className="mt-4 flex h-28 items-end gap-2">
        {week.map((d, i) => (
          <div key={d.day} className="flex flex-1 flex-col items-center gap-1.5" title={`${formatXAF(d.earnings, locale)} · ${d.trips}`}>
            <div className="flex h-20 w-full items-end">
              <div
                className={cx("w-full rounded-t-lg transition-all", i === week.length - 1 ? "bg-green" : "bg-green/35")}
                style={{ height: `${d.earnings ? Math.max(6, (d.earnings / max) * 100) : 3}%` }}
              />
            </div>
            <span className={cx("text-[11px] capitalize", i === week.length - 1 ? "font-bold text-charcoal" : "text-charcoal/45")}>{weekday(d.day)}</span>
          </div>
        ))}
      </div>
    </Card>
  );
}

/** Start the trip with the passenger's 4-digit PIN. Starting without it stays possible (no phone,
 * booked for someone else) but the trip is flagged for review. */
function StartWithPin({ bookingId, onStarted }: { bookingId: string; onStarted: () => void }) {
  const t = useTranslations();
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [askSkip, setAskSkip] = useState(false);

  const go = async (code: string | null) => {
    setBusy(true);
    setError(null);
    const r = await startTrip(bookingId, code);
    setBusy(false);
    if (r.ok) return onStarted();
    if (r.error === "wrong_pin") setError(t("dashboard.rider.pin.wrong", { left: r.attempts_left ?? 0 }));
    else if (r.error === "pin_locked") {
      setLocked(true);
      setError(t("dashboard.rider.pin.locked"));
    } else setError(t("common.networkError"));
  };

  return (
    <div className="space-y-3">
      {!locked && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (/^\d{4}$/.test(pin)) void go(pin);
          }}
        >
          <label className="sr-only" htmlFor="start-pin">
            {t("dashboard.rider.pin.label")}
          </label>
          <Input
            id="start-pin"
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder={t("dashboard.rider.pin.placeholder")}
            className="!w-36 text-center font-mono text-xl tracking-[0.3em]"
            aria-describedby="start-pin-hint"
          />
          <Button type="submit" size="lg" className="flex-1" loading={busy} disabled={pin.length !== 4}>
            <Play className="w-5 h-5" /> {t("dashboard.rider.start")}
          </Button>
        </form>
      )}
      <p id="start-pin-hint" className="flex items-center gap-1.5 text-xs text-charcoal/60">
        <KeyRound className="w-3.5 h-3.5" /> {t("dashboard.rider.pin.hint")}
      </p>
      {error && <Alert tone="red">{error}</Alert>}
      {askSkip ? (
        <div className="rounded-xl border border-grey p-3 text-sm">
          <p>{t("dashboard.rider.pin.skipWarning")}</p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setAskSkip(false)}>
              {t("dashboard.rider.pin.back")}
            </Button>
            <Button size="sm" variant="accent" onClick={() => go(null)} loading={busy}>
              {t("dashboard.rider.pin.skipConfirm")}
            </Button>
          </div>
        </div>
      ) : (
        <button type="button" className="text-xs font-semibold text-charcoal/60 underline" onClick={() => setAskSkip(true)}>
          {t("dashboard.rider.pin.skip")}
        </button>
      )}
    </div>
  );
}

/** What the rider owes GoBert (commission on trips paid to them directly). Hidden while nothing is due. */
function RiderStatementCard() {
  const t = useTranslations();
  const locale = useLocale();
  const [s, setS] = useState<RiderStatement | null>(null);
  useEffect(() => {
    if (USE_MOCKS) return;
    getStatement().then(setS).catch(() => setS(null));
  }, []);
  if (!s || (s.balance_xaf === 0 && Number(s.commission_pct) === 0 && s.entries.length === 0)) return null;
  return (
    <Card className="p-5">
      <p className="text-sm font-bold">{t("dashboard.rider.statement.title")}</p>
      <p className={cx("mt-1 text-2xl font-extrabold", s.balance_xaf > 0 ? "text-[#B25E0B]" : "text-green")}>
        {formatXAF(Math.abs(s.balance_xaf), locale)}
        <span className="ml-2 text-xs font-semibold text-charcoal/55">
          {s.balance_xaf > 0 ? t("dashboard.rider.statement.owed") : t("dashboard.rider.statement.credit")}
        </span>
      </p>
      <p className="mt-1 text-xs text-charcoal/60">
        {t("dashboard.rider.statement.rule", { pct: Number(s.commission_pct), limit: formatXAF(s.limit_xaf, locale) })}
      </p>
      {s.blocked && (
        <div className="mt-3">
          <Alert tone="red">{t("dashboard.rider.statement.blocked")}</Alert>
        </div>
      )}
      {s.entries.length > 0 && (
        <ul className="mt-3 divide-y divide-grey/70 text-sm">
          {s.entries.slice(0, 8).map((e, i) => (
            <li key={i} className="flex justify-between gap-3 py-2">
              <span className="min-w-0 truncate text-charcoal/70">
                {formatDate(e.at, locale, true)} · {t(`dashboard.rider.statement.kind.${e.kind}`)}
                {e.reason ? ` · ${e.reason}` : ""}
              </span>
              <span className={cx("font-semibold", e.amount_xaf > 0 ? "text-[#B25E0B]" : "text-green")}>
                {e.amount_xaf > 0 ? "+" : "−"}
                {formatXAF(Math.abs(e.amount_xaf), locale)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

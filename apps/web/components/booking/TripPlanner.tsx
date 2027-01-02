"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { ArrowUpDown, Banknote, Bell, Phone, CircleCheck, Clock, Crosshair, MapPin, Navigation, Route as RouteIcon, Smartphone, Sparkles, UserRound, Users, X } from "lucide-react";
import MapContainer from "@/components/map/MapContainer";
import PlaceField, { type PlacePoint } from "./PlaceField";
import { Alert, Avatar, Button, Input, cx } from "@/components/ui/primitives";
import { Rating } from "@/components/ui/photos";
import { CityButton } from "@/components/city/CityPicker";
import { ServiceIcon } from "@/components/ui/brand";
import { useAuth } from "@/lib/auth";
import { useNearbyRiders } from "@/hooks/useProviders";
import { useGeolocation } from "@/hooks/useGeolocation";
import { reverseGeocode } from "@/lib/geocode";
import { createBooking, requestRiderAlert, type PaymentMethod } from "@/lib/booking-api";
import { useTripQuotes } from "@/hooks/useTripQuotes";
import { ApiError } from "@/lib/api-error";
import { isQuoteError } from "@/lib/fares";
import { FareBreakdown, NightBadge, PriceSkeleton } from "./Fare";
import { RIDER_VEHICLES, type RiderVehicle } from "@/lib/domain";
import { getPublicProvider } from "@/lib/api";
import { distanceM, inServiceArea } from "@/lib/cities";
import { useCity } from "@/lib/city";
import { landmarksFor } from "@/lib/constants";
import { directoryHref, vehicleFromQuery } from "@/lib/vehicle-param";
import { useErrorText } from "@/lib/errors";
import { useRequestKey } from "@/lib/request-key";
import { formatKm, formatXAF } from "@/lib/format";
import type { PublicProvider, ServiceKey } from "@/lib/mock-store";

/** Above this, the pickup may be on the wrong street: the user is asked to check the pin. */
const POOR_ACCURACY_M = 40;
const VEHICLE_SERVICE: Record<RiderVehicle, ServiceKey> = { moto: "moto", taxi: "ride", tricycle: "express", truck: "cargo" };
const PAYMENTS: { key: PaymentMethod; icon: React.ElementType }[] = [
  { key: "cash", icon: Banknote },
  { key: "mtn_momo", icon: Smartphone },
  { key: "orange_money", icon: Smartphone },
];

function shortLabel(full: string | null, fallback: string) {
  if (!full) return fallback;
  return full.split(",").slice(0, 2).join(",").trim();
}

/**
 * Trip planner. The GPS finds the town and the pickup by itself and keeps improving it until
 * the user sets it by hand. A trip can also start in another town, or be booked for someone
 * else. No account needed.
 */
export default function TripPlanner() {
  const t = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const { session, profile, isAnonymous, signInAnonymous } = useAuth();
  const errorText = useErrorText();
  const { city, source, detected, chooseCity, reportPosition } = useCity();
  const geo = useGeolocation(true);

  const [pickup, setPickupState] = useState<PlacePoint | null>(null);
  /** "auto": the pickup follows the GPS. "manual": the user chose it. */
  const [pickupMode, setPickupMode] = useState<"auto" | "manual">("auto");
  const [forOther, setForOther] = useState(false);
  const [otherName, setOtherName] = useState("");
  const [otherPhone, setOtherPhone] = useState("");
  const [rider, setRider] = useState<PublicProvider | null>(null);
  const [follow, setFollow] = useState(true);
  const [recenter, setRecenter] = useState(0);
  const [dropoff, setDropoff] = useState<PlacePoint | null>(null);
  const [target, setTarget] = useState<"pickup" | "dropoff">("dropoff");
  const [vehicle, setVehicle] = useState<RiderVehicle>("moto");
  const [payment, setPayment] = useState<PaymentMethod>("cash");
  const [notes, setNotes] = useState("");
  const [guestPhone, setGuestPhone] = useState("");
  const [booking, setBooking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The price changed before booking (expired quote): shown, and the customer taps again. */
  const [priceNotice, setPriceNotice] = useState<string | null>(null);
  const [gpsAsked, setGpsAsked] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(true);
  /** Last automatic pickup: where, how precise, when. */
  const autoPickup = useRef<{ lat: number; lng: number; accuracy: number; at: number } | null>(null);

  const setPickup = useCallback((p: PlacePoint | null) => {
    setPickupMode("manual");
    setPickupState(p);
  }, []);

  // Looking at another town than the one we are in: the GPS must not set the pickup.
  const elsewhere = source === "chosen" && !!detected && detected.name !== city.name;
  const gpsHere = !!geo.position && inServiceArea(geo.position);
  const useGpsPickup = pickupMode === "auto" && !forOther && !elsewhere;
  const mapFocus = !elsewhere && gpsHere && geo.position ? geo.position : { lat: city.lat, lng: city.lng };
  const near = pickup ?? mapFocus;

  const { markers, riders } = useNearbyRiders(near);
  const service = VEHICLE_SERVICE[vehicle];
  const nearbyMarkers = useMemo(() => {
    const ok = new Set(riders.filter((r) => r.vehicle === vehicle || (!r.vehicle && r.services.includes(service as never))).map((r) => r.id));
    return markers.filter((m) => ok.has(m.id));
  }, [markers, riders, service, vehicle]);
  const onlineCount = nearbyMarkers.length;
  // "Notify me when a rider is online" (no rider near the pickup for this vehicle).
  const [alertState, setAlertState] = useState<"idle" | "sending" | "set" | "available">("idle");
  useEffect(() => setAlertState("idle"), [vehicle]);

  // Pre-select vehicle from ?vehicle= / ?service=
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    // Both ?vehicle=moto and the older ?service=moto / ride / cargo links (L12).
    const v = vehicleFromQuery(q);
    if (v) setVehicle(v);
    // ?rider=…: a rider chosen in the directory.
    const id = q.get("rider");
    if (id) {
      getPublicProvider(id)
        .then((p) => {
          const type = p.vehicle?.type as RiderVehicle | undefined;
          if (p.kind !== "rider" || !type || !RIDER_VEHICLES.includes(type)) return;
          setRider(p);
          setVehicle(type);
        })
        .catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    if (geo.position) reportPosition(geo.position);
  }, [geo.position, reportPosition]);

  // The pickup follows the GPS: at once when there is none, then each time the position gets
  // clearly more precise or the user has really moved (not at every tiny variation).
  useEffect(() => {
    const pos = geo.position;
    if (!pos || !useGpsPickup || booking || !inServiceArea(pos)) return;
    const prev = autoPickup.current;
    if (prev) {
      const moved = distanceM(prev, pos);
      const better = pos.accuracy < prev.accuracy * 0.7 && moved > 5;
      const away = moved > Math.max(30, pos.accuracy);
      if (!better && !away) {
        // Same place, known more precisely: only remember the precision.
        autoPickup.current = { ...prev, accuracy: Math.min(prev.accuracy, pos.accuracy) };
        return;
      }
      if (Date.now() - prev.at < 2500) return;
    }
    autoPickup.current = { lat: pos.lat, lng: pos.lng, accuracy: pos.accuracy, at: Date.now() };
    const { lat, lng } = pos;
    setPickupState((p) => ({ lat, lng, label: p?.label ?? t("planner.myLocation") }));
    reverseGeocode(lat, lng, locale).then((l) => l && setPickupState((p) => (p && p.lat === lat && p.lng === lng ? { ...p, label: shortLabel(l, p.label) } : p)));
  }, [geo.position, useGpsPickup, booking, locale, t]);

  const followGps = () => {
    setGpsAsked(true);
    setForOther(false);
    if (elsewhere) chooseCity(null);
    autoPickup.current = null;
    setPickupMode("auto");
    setFollow(true);
    setRecenter((n) => n + 1);
    geo.start();
  };

  const clearAutoPickup = () => {
    if (pickupMode !== "auto") return;
    autoPickup.current = null;
    setPickupState(null);
  };

  const pickCity = (choice: string) => {
    if (choice === "auto") return followGps();
    chooseCity(choice);
    setFollow(false);
    setRecenter((n) => n + 1);
    if (choice !== detected?.name) {
      clearAutoPickup();
      setTarget("pickup");
    }
  };

  const toggleForOther = () => {
    const next = !forOther;
    setForOther(next);
    if (next) {
      // That person is probably not where this phone is.
      clearAutoPickup();
      setTarget("pickup");
    }
  };

  const setPoint = useCallback(
    (which: "pickup" | "dropoff", lat: number, lng: number) => {
      if (!inServiceArea({ lat, lng })) return setError(t("errors.outsideArea"));
      setError(null);
      const point = { lat, lng, label: t("map.pinnedLocation") };
      (which === "pickup" ? setPickup : setDropoff)(point);
      reverseGeocode(lat, lng, locale).then((l) => {
        if (!l) return;
        (which === "pickup" ? setPickupState : setDropoff)((prev) => (prev && prev.lat === lat && prev.lng === lng ? { ...prev, label: shortLabel(l, prev.label) } : prev));
      });
      if (which === "dropoff" && !pickup) setTarget("pickup");
      else if (which === "pickup" && !dropoff) setTarget("dropoff");
    },
    [locale, t, pickup, dropoff, setPickup],
  );

  // Route, then ONE server price per vehicle (by position: a new label changes nothing).
  const { route, quotes, pricing, failed: priceFailed, bookable, refresh: refreshQuote, retry: retryQuotes } = useTripQuotes(pickup, dropoff);
  const tripKey = [pickup?.lat, pickup?.lng, dropoff?.lat, dropoff?.lng, vehicle].join(",");
  useEffect(() => setPriceNotice(null), [tripKey]);

  // A place was chosen (list, search or landmark): go on to the other field if it is still empty (L8).
  const choosePlace = (which: "pickup" | "dropoff", p: PlacePoint | null) => {
    (which === "pickup" ? setPickup : setDropoff)(p);
    if (!p) return setTarget(which);
    if (which === "pickup" && !dropoff) setTarget("dropoff");
    else if (which === "dropoff" && !pickup) setTarget("pickup");
  };

  const swap = () => {
    setPickup(dropoff);
    setDropoff(pickup);
  };

  const directRider = rider && rider.vehicle?.type === vehicle ? rider : null;

  // Same trip asked again (double tap, retry on a weak network) = same key = one booking.
  const requestKey = useRequestKey(
    JSON.stringify([vehicle, pickup?.lat, pickup?.lng, dropoff?.lat, dropoff?.lng, payment, directRider?.id ?? null, forOther]),
  );
  const book = async () => {
    if (!pickup || !dropoff) return;
    if (forOther && (otherName.trim().length < 2 || otherPhone.replace(/\D/g, "").length < 9)) return setError(t("planner.otherRequired"));
    // A guest must leave a number the rider can call (the server refuses the request otherwise).
    if ((!profile || isAnonymous) && !forOther && (profile?.phone || guestPhone).replace(/\D/g, "").length < 9) return setError(t("errors.phoneRequired"));
    if (distanceM(pickup, dropoff) < 20) return setError(t("planner.samePlace"));
    setBooking(true);
    setError(null);
    setPriceNotice(null);
    try {
      // Book only at a price the customer has seen. An expired quote is renewed first; if the
      // new price differs, it is shown and the customer confirms again.
      const { quote, changed } = await bookable(vehicle);
      if (!quote) throw new Error("network");
      if (changed) {
        setPriceNotice(t("fare.updated", { price: formatXAF(quote.total_xaf, locale) }));
        setBooking(false);
        return;
      }
      let passengerId = session?.user.id;
      if (!session) {
        const r = await signInAnonymous();
        if (r.error) throw new Error(r.error);
        passengerId = r.userId;
      }
      const b = await createBooking({
        passenger_id: passengerId ?? "anon",
        passenger_name: forOther ? otherName.trim() : profile?.full_name ?? null,
        passenger_phone: forOther ? otherPhone.trim() : profile?.phone || guestPhone.trim() || null,
        rider_id: directRider?.id ?? null,
        vehicle_type: vehicle,
        pickup,
        dropoff,
        payment_method: payment,
        notes: notes.trim() || undefined,
        quote_id: quote.quote_id,
        client_key: requestKey.get(),
      });
      requestKey.reset();
      router.push(`/${locale}/booking?id=${b.id}`);
    } catch (e) {
      if (e instanceof ApiError && isQuoteError(e.payload?.error)) {
        // Refused by the server (expired, clock off…): show the new price, never book it silently.
        const fresh = await refreshQuote(vehicle);
        setPriceNotice(fresh ? t("fare.updated", { price: formatXAF(fresh.total_xaf, locale) }) : null);
        if (!fresh) setError(errorText(e));
      } else setError(errorText(e));
      setBooking(false);
    }
  };

  const notifyMe = async () => {
    const at = pickup ?? mapFocus;
    if (!at) return;
    setAlertState("sending");
    setError(null);
    try {
      if (!session) {
        const r = await signInAnonymous();
        if (r.error) throw new Error(r.error);
      }
      const r = await requestRiderAlert({ lat: at.lat, lng: at.lng }, vehicle);
      setAlertState(r.available ? "available" : "set");
    } catch (e) {
      setAlertState("idle");
      setError(errorText(e));
    }
  };

  const fitPoints = useMemo(() => [pickup, dropoff].filter(Boolean) as PlacePoint[], [pickup, dropoff]);
  // Rounded to about 100 m: GPS refinements must not keep moving the map.
  const fitKey = dropoff || pickupMode === "manual" ? fitPoints.map((p) => `${p.lat.toFixed(3)},${p.lng.toFixed(3)}`).join("|") : "";
  const focusKey = !elsewhere && gpsHere ? "gps" : city.name;
  const estimate = quotes[vehicle];
  const ready = !!pickup && !!dropoff;
  // What the panel hides: the left side on computers, the bottom on phones.
  const [screen, setScreen] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const measure = () => setScreen({ w: window.innerWidth, h: window.innerHeight });
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  const inset = useMemo(
    () => (!screen ? undefined : screen.w >= 1024 ? { left: 440 } : { top: 56, bottom: sheetOpen ? Math.round(screen.h * 0.68) : 152 }),
    [screen, sheetOpen],
  );

  const accuracy = geo.position ? Math.round(geo.position.accuracy) : null;

  return (
    <div className="relative h-full w-full overflow-hidden bg-grey">
      {screen && <MapContainer
        center={[mapFocus.lng, mapFocus.lat]}
        zoom={13}
        inset={inset}
        markers={nearbyMarkers}
        pickup={pickup}
        dropoff={dropoff}
        route={route?.coordinates ?? null}
        userLocation={geo.position}
        follow={follow && !fitKey && !elsewhere && gpsHere}
        onUserPan={() => setFollow(false)}
        onMarkerClick={(id) => router.push(`/${locale}/providers/${id}`)}
        onMapClick={(lat, lng) => setPoint(target, lat, lng)}
        onPickupDragEnd={(lat, lng) => setPoint("pickup", lat, lng)}
        onDropoffDragEnd={(lat, lng) => setPoint("dropoff", lat, lng)}
        fitKey={`${fitKey || focusKey}#${recenter}`}
        fitPoints={fitKey && fitPoints.length ? fitPoints : [mapFocus]}
      />}

      {/* Map-tap hint */}
      <div className="pointer-events-none absolute left-1/2 top-3 z-10 -translate-x-1/2 lg:left-[calc(50%+210px)]">
        <span className="inline-flex items-center gap-2 rounded-full bg-forest/90 px-4 py-2 text-xs font-bold text-white shadow-lg backdrop-blur">
          <MapPin className={cx("w-4 h-4", target === "pickup" ? "text-green" : "text-orange")} />
          {target === "pickup" ? t("planner.tapPickup") : t("planner.tapDropoff")}
        </span>
      </div>

      {/* GPS button */}
      <button
        onClick={followGps}
        className="absolute right-3 top-16 lg:top-3 z-10 flex h-12 w-12 items-center justify-center rounded-full bg-white text-green shadow-lg"
        aria-label={t("geo.button")}
        title={t("geo.button")}
      >
        <Navigation className={cx("w-5 h-5", geo.status === "watching" && "fill-green")} />
      </button>

      {/* Panel: bottom sheet on mobile, floating card on desktop */}
      <section
        className={cx(
          "absolute z-20 bg-white shadow-[0_-12px_40px_rgba(18,61,50,0.18)] transition-all",
          "inset-x-0 bottom-0 rounded-t-[1.75rem] pb-[calc(5.5rem+env(safe-area-inset-bottom))] lg:pb-5",
          "lg:inset-auto lg:left-4 lg:top-4 lg:bottom-4 lg:w-[420px] lg:rounded-[1.75rem] lg:shadow-2xl",
          sheetOpen ? "max-h-[68dvh] lg:max-h-none" : "max-h-[9.5rem]",
          "overflow-y-auto",
        )}
        aria-label={t("map.panel")}
      >
        <button className="sticky top-0 z-10 flex w-full justify-center bg-white pt-2 pb-1 lg:hidden" onClick={() => setSheetOpen((o) => !o)} aria-label={t("planner.toggleSheet")}>
          <span className="h-1.5 w-12 rounded-full bg-grey" />
        </button>
        <div className="space-y-4 px-4 pb-2 lg:px-5 lg:pt-5">
          <div className="flex items-end justify-between">
            <h1 className="text-2xl font-extrabold tracking-tight">{t("map.whereTo")}</h1>
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-charcoal/55">
              <span className={cx("h-2 w-2 rounded-full", onlineCount ? "bg-green animate-pulse" : "bg-charcoal/30")} />
              {t("map.onlineCount", { count: onlineCount })}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <CityButton value={city} onPick={pickCity} />
            <button
              type="button"
              onClick={toggleForOther}
              aria-pressed={forOther}
              className={cx(
                "inline-flex h-10 items-center gap-2 rounded-full border px-3.5 text-sm font-bold",
                forOther ? "border-green bg-green text-white" : "border-grey bg-white text-charcoal hover:border-green/50",
              )}
            >
              <UserRound className="h-4 w-4" /> {t("planner.forOther")}
            </button>
          </div>

          {rider && (
            <div className="flex items-center gap-3 rounded-2xl border-2 border-green/40 bg-green/5 p-3">
              <Avatar name={rider.display_name} src={rider.photo} size={44} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-bold">{rider.display_name}</p>
                <Rating avg={rider.rating_avg} count={rider.rating_count} />
                <p className="text-xs text-charcoal/60">
                  {vehicle !== rider.vehicle?.type ? t("planner.riderOtherVehicle") : rider.is_online ? t("planner.riderFirst") : t("planner.riderOffline")}
                </p>
              </div>
              <button type="button" onClick={() => setRider(null)} className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-charcoal/5" aria-label={t("planner.riderRemove")}>
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {forOther && (
            <div className="space-y-2 rounded-2xl bg-ivory p-3">
              <p className="text-xs font-semibold text-charcoal/65">{t("planner.forOtherHint")}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <Input value={otherName} onChange={(e) => setOtherName(e.target.value.slice(0, 80))} placeholder={t("planner.otherName")} aria-label={t("planner.otherName")} />
                <Input type="tel" value={otherPhone} onChange={(e) => setOtherPhone(e.target.value.slice(0, 25))} placeholder={t("planner.otherPhone")} aria-label={t("planner.otherPhone")} />
              </div>
            </div>
          )}

          {/* Pickup / destination */}
          <div className="relative space-y-2">
            <PlaceField
              kind="pickup"
              value={pickup}
              onChange={(p) => choosePlace("pickup", p)}
              near={near}
              active={target === "pickup"}
              onFocus={() => setTarget("pickup")}
              onUseGps={followGps}
              gpsBusy={geo.status === "locating"}
              placeholder={t("planner.pickupPlaceholder")}
            />
            <PlaceField
              kind="dropoff"
              value={dropoff}
              onChange={(p) => choosePlace("dropoff", p)}
              near={near}
              active={target === "dropoff"}
              onFocus={() => setTarget("dropoff")}
              placeholder={t("search.placeholder")}
            />
            {ready && (
              <button onClick={swap} className="absolute right-14 top-[3.1rem] z-10 flex h-8 w-8 items-center justify-center rounded-full border border-grey bg-white text-charcoal/60 shadow-sm hover:text-green" aria-label={t("planner.swap")}>
                <ArrowUpDown className="w-4 h-4" />
              </button>
            )}
          </div>
          {useGpsPickup && pickup && accuracy != null ? (
            <p className={cx("flex items-start gap-1.5 text-xs font-semibold", accuracy > POOR_ACCURACY_M ? "text-[#B25E0B]" : "text-green")} role="status">
              <Crosshair className="mt-px h-3.5 w-3.5 shrink-0" />
              {t(accuracy > POOR_ACCURACY_M ? "planner.accuracyPoor" : "planner.accuracyGood", { meters: accuracy })}
            </p>
          ) : useGpsPickup && geo.position && !gpsHere ? (
            <Alert tone="orange">{t("planner.abroad")}</Alert>
          ) : useGpsPickup && geo.status === "locating" ? (
            <p className="flex items-center gap-1.5 text-xs text-charcoal/60" role="status">
              <Crosshair className="h-3.5 w-3.5 animate-pulse" /> {t("planner.locating")}
            </p>
          ) : useGpsPickup && !pickup && geo.status === "denied" ? (
            <Alert tone="orange">{t(gpsAsked ? "planner.gpsBlocked" : "planner.gpsOff", { city: city.name })}</Alert>
          ) : useGpsPickup && !pickup && geo.status === "unavailable" ? (
            <p className="text-xs text-charcoal/60" role="status">{t("planner.gpsSearching")}</p>
          ) : null}

          {!ready && (
            <>
              <div className="flex flex-wrap gap-2">
                {landmarksFor(elsewhere || !detected ? city : detected).slice(0, 8).map((p) => (
                  <button
                    key={p.key}
                    onClick={() => choosePlace(target, { lat: p.lat, lng: p.lng, label: p.label })}
                    className="inline-flex items-center gap-1.5 rounded-full border border-grey bg-white px-3 h-9 text-sm font-semibold hover:border-green/50 hover:text-green"
                  >
                    <MapPin className="w-3.5 h-3.5 text-green" /> {p.label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-charcoal/50">{t("planner.hint")}</p>
            </>
          )}

          {ready && (
            <>
              <div className="flex items-center gap-4 rounded-2xl bg-ivory px-4 py-3 text-sm">
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  <RouteIcon className="w-4 h-4 text-green" /> {route ? formatKm(route.distance_m, locale) : "…"}
                </span>
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  <Clock className="w-4 h-4 text-green" /> {route ? `~${Math.max(2, Math.round(route.duration_s / 60))} min` : "…"}
                </span>
                {route && !route.road && <span className="text-xs text-charcoal/45">{t("planner.approx")}</span>}
              </div>

              <div className="space-y-2" role="radiogroup" aria-label={t("booking.chooseVehicle")}>
                {RIDER_VEHICLES.map((v) => {
                  const e = quotes[v];
                  const on = vehicle === v;
                  return (
                    <button
                      key={v}
                      role="radio"
                      aria-checked={on}
                      onClick={() => setVehicle(v)}
                      className={cx("flex w-full items-center gap-3 rounded-2xl border-2 p-3 text-left transition", on ? "border-green bg-green/5" : "border-grey bg-white hover:border-green/40")}
                    >
                      <span className={cx("flex h-12 w-12 items-center justify-center rounded-xl", on ? "bg-green text-white" : "bg-ivory text-charcoal/70")}>
                        <ServiceIcon service={v} className="w-6 h-6" />
                      </span>
                      <span className="flex-1">
                        <span className="block font-bold">{t(`vehicleTypes.${v}`)}</span>
                        <span className="block text-xs text-charcoal/55">{t(`booking.vehicleHint.${v}`)}</span>
                      </span>
                      <span className="flex flex-col items-end gap-1 text-right font-extrabold">
                        {e ? formatXAF(e.total_xaf, locale) : pricing ? <PriceSkeleton /> : "—"}
                        {e?.night && <NightBadge />}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label={t("booking.payment")}>
                {PAYMENTS.map(({ key, icon: Icon }) => (
                  <button
                    key={key}
                    role="radio"
                    aria-checked={payment === key}
                    onClick={() => setPayment(key)}
                    className={cx("relative flex h-12 items-center justify-center gap-1.5 rounded-xl border-2 text-xs font-bold", payment === key ? "border-green bg-green/5 text-green" : "border-grey text-charcoal/70")}
                  >
                    {payment === key && <CircleCheck className="absolute -right-1 -top-1 w-4 h-4 fill-white text-green" />}
                    <Icon className="w-4 h-4" /> {t(`payments.${key}`)}
                  </button>
                ))}
              </div>

              <Input value={notes} onChange={(e) => setNotes(e.target.value.slice(0, 200))} placeholder={t("booking.notesPlaceholder")} />
              {(!profile || isAnonymous) && !forOther && (
                <div>
                  <Input type="tel" value={guestPhone} onChange={(e) => setGuestPhone(e.target.value)} placeholder={t("booking.guestPhone")} />
                  <p className="mt-1 text-xs text-charcoal/50">{t("booking.guestPhoneHint")}</p>
                </div>
              )}
              {onlineCount === 0 && (
                <div data-testid="no-rider" className="space-y-2 rounded-2xl border border-orange/40 bg-orange/5 p-3">
                  <p className="text-sm font-semibold text-charcoal">{t("planner.noRider", { vehicle: t(`vehicleTypes.${vehicle}`) })}</p>
                  {alertState === "set" || alertState === "available" ? (
                    <p role="status" className="text-sm text-green">{t(alertState === "set" ? "planner.notifySet" : "planner.riderNow")}</p>
                  ) : (
                    <Button size="sm" variant="outline" onClick={notifyMe} loading={alertState === "sending"}>
                      <Bell className="h-4 w-4" /> {t("planner.notifyMe")}
                    </Button>
                  )}
                  <Link href={`/${locale}${directoryHref(service)}`} className="flex items-center gap-1.5 text-sm font-bold text-green underline">
                    <Phone className="h-4 w-4" /> {t("planner.callProvider")}
                  </Link>
                </div>
              )}
              {priceFailed && (
                <Alert tone="orange">
                  {t("fare.unavailable")}{" "}
                  <button type="button" onClick={retryQuotes} className="font-bold underline">
                    {t("fare.retry")}
                  </button>
                </Alert>
              )}
              {estimate && <FareBreakdown quote={estimate} />}
              {priceNotice && <Alert tone="orange">{priceNotice}</Alert>}
              {error && <Alert tone="red">{error}</Alert>}
              <Button block size="lg" variant="accent" onClick={book} loading={booking} disabled={!estimate}>
                {directRider?.is_online && <span className="sr-only">{directRider.display_name} — </span>}
                {estimate ? (
                  t("planner.book", { vehicle: t(`vehicleTypes.${vehicle}`), price: formatXAF(estimate.total_xaf, locale) })
                ) : (
                  <>
                    {t("booking.confirm", { vehicle: t(`vehicleTypes.${vehicle}`) })} {pricing && <PriceSkeleton className="ml-2" />}
                  </>
                )}
              </Button>
              {!session && (
                <p className="flex items-center justify-center gap-1.5 text-center text-xs text-charcoal/55">
                  <Sparkles className="w-3.5 h-3.5 text-green" /> {t("planner.noAccount")}
                </p>
              )}
            </>
          )}

          {!ready && error && <Alert tone="red">{error}</Alert>}
          <Link href={`/${locale}/directory`} className="flex items-center gap-3 rounded-2xl bg-forest p-4 !text-white hover:bg-charcoal">
            <Users className="w-5 h-5 text-orange" />
            <span className="flex-1 text-sm font-semibold">{t("map.directoryCta")}</span>
            <span aria-hidden>→</span>
          </Link>
        </div>
      </section>
    </div>
  );
}

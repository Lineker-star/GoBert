"use client";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { BadgeCheck, Clock, Images, Lock, MapPin, MessageCircle, Phone } from "lucide-react";
import { Avatar, Badge, Button, Card, cx } from "@/components/ui/primitives";
import { ServiceIcon, VEHICLE_ICON } from "@/components/ui/brand";
import { MediaImage, Rating } from "@/components/ui/photos";
import { useAuth } from "@/lib/auth";
import { formatKm, formatXAF, whatsappLink } from "@/lib/format";
import { RIDER_VEHICLES } from "@/lib/domain";
import type { PublicProvider } from "@/lib/mock-store";

/** True when the provider's schedule covers "now" in Africa/Douala. */
function openNow(p: PublicProvider): boolean {
  if (p.schedule.is_24h) return true;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Douala", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date());
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.find((x) => x.type === "weekday")?.value ?? "");
  const hm = `${parts.find((x) => x.type === "hour")?.value}:${parts.find((x) => x.type === "minute")?.value}`;
  return p.schedule.days.includes(wd) && hm >= p.schedule.start && hm <= p.schedule.end;
}

/** Main action for a provider: book that rider, see the fleet, send a parcel, or see the profile. */
export function providerAction(p: PublicProvider, locale: string): { href: string; label: "bookRider" | "seeFleet" | "sendParcel" | "contact" } {
  if (p.kind === "rider" && p.vehicle && (RIDER_VEHICLES as string[]).includes(p.vehicle.type)) return { href: `/${locale}/map?rider=${p.id}`, label: "bookRider" };
  if (p.services.includes("rent")) return { href: `/${locale}/rent?provider=${p.id}`, label: "seeFleet" };
  // A parcel request goes to every courier of the town, so it is only offered for delivery companies.
  if (p.service === "express") return { href: `/${locale}/express`, label: "sendParcel" };
  return { href: `/${locale}/providers/${p.id}`, label: "contact" };
}

export default function ProviderCard({ p }: { p: PublicProvider }) {
  const t = useTranslations();
  const locale = useLocale();
  const { session, isAnonymous } = useAuth();
  const registered = !!session && !isAnonymous;
  const profileHref = `/${locale}/providers/${p.id}`;
  const open = openNow(p);
  const prices = p.service_details.map((s) => s.base_price_xaf).filter((x) => x > 0);
  const isRider = p.kind === "rider";
  const action = providerAction(p, locale);
  const CoverIcon = VEHICLE_ICON[p.vehicle?.type ?? ""] ?? null;

  return (
    <Card className="flex min-w-0 flex-col overflow-hidden">
      <Link href={profileHref} className="relative block aspect-[16/9] bg-gradient-to-br from-green/15 to-forest/20" aria-label={p.display_name}>
        <MediaImage
          path={p.photos?.[0]}
          size="thumb"
          className="h-full w-full object-cover"
          alt={t("photos.alt", { name: p.display_name, n: 1 })}
          fallback={
            <span className="flex h-full w-full items-center justify-center text-green/60">
              {CoverIcon ? <CoverIcon className="h-14 w-14" /> : <ServiceIcon service={p.service} className="h-14 w-14" />}
            </span>
          }
        />
        {isRider && (
          <Badge tone={p.is_online ? "green" : "grey"} dot className="absolute right-3 top-3 !bg-white/95">
            {p.is_online ? t("directory.online") : t("directory.offline")}
          </Badge>
        )}
        {(p.photos?.length ?? 0) > 1 && (
          <span className="absolute bottom-3 right-3 inline-flex items-center gap-1 rounded-full bg-black/60 px-2 py-1 text-xs font-semibold text-white">
            <Images className="h-3.5 w-3.5" /> {p.photos.length}
          </span>
        )}
      </Link>

      <div className="flex flex-1 flex-col p-4">
        <div className="flex items-start gap-3">
          <Avatar name={p.display_name} src={p.photo} size={56} className="-mt-9 ring-4 ring-white" />
          <div className="min-w-0 flex-1">
            <Link href={profileHref} className="flex items-center gap-1 font-extrabold hover:text-green">
              <span className="truncate">{p.display_name}</span>
              <BadgeCheck className="h-4 w-4 shrink-0 text-green" aria-label={t("directory.verified")} />
            </Link>
            <p className="truncate text-xs text-charcoal/60">
              {isRider && p.vehicle
                ? `${t(`vehicleTypes.${p.vehicle.type}`)} · ${p.vehicle.brand} ${p.vehicle.model}`
                : p.business
                  ? t(`businessTypes.${p.business.type}.name`)
                  : ""}
            </p>
          </div>
          <Rating avg={p.rating_avg} count={p.rating_count} className="shrink-0" />
        </div>

        <p className="mt-2 flex items-center gap-1 text-xs font-semibold text-charcoal/65">
          <MapPin className="h-3.5 w-3.5 text-green" /> {p.city}
          {p.is_online && p.distance_m != null && p.distance_m < 60_000 && <span className="font-normal">· {formatKm(p.distance_m, locale)}</span>}
        </p>

        <div className="mt-2 flex flex-wrap gap-1.5">
          {p.services.map((s) => (
            <span key={s} className="inline-flex items-center gap-1 rounded-full bg-ivory px-2.5 py-1 text-[11px] font-semibold text-charcoal/70">
              <ServiceIcon service={s} className="h-3.5 w-3.5 text-green" /> {t(`services.${s}.name`)}
            </span>
          ))}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-1 text-xs text-charcoal/60">
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3.5 w-3.5" />
            {p.schedule.is_24h ? "24/7" : `${p.schedule.start}–${p.schedule.end}`}
            <span className={cx("ml-1 font-semibold", open ? "text-green" : "text-charcoal/50")}>· {open ? t("directory.openNow") : t("directory.closed")}</span>
          </span>
          {prices.length > 0 && <span className="font-bold text-charcoal">{t("profile.from", { price: formatXAF(Math.min(...prices), locale) })}</span>}
        </div>

        <div className="mt-auto flex flex-wrap gap-2 pt-4">
          <Button href={action.href} size="sm" className="min-w-[8rem] flex-1" variant={isRider ? "primary" : "dark"}>
            {t(`directory.${action.label}`)}
          </Button>
          {registered ? (
            <>
              {action.label !== "contact" && (
                <Button href={profileHref} size="sm" variant="outline">
                  {t("directory.details")}
                </Button>
              )}
              {p.phone && (
                <Button href={`tel:${p.phone}`} size="sm" variant="outline" aria-label={t("common.call")}>
                  <Phone className="h-4 w-4" />
                </Button>
              )}
              {p.whatsapp && (
                <Button href={whatsappLink(p.whatsapp, t("directory.whatsappText"))} size="sm" variant="outline" aria-label="WhatsApp">
                  <MessageCircle className="h-4 w-4" />
                </Button>
              )}
            </>
          ) : (
            <Button href={`/${locale}/auth?next=${encodeURIComponent(profileHref)}`} size="sm" variant="outline">
              <Lock className="h-4 w-4" /> {t("directory.signInToContact")}
            </Button>
          )}
        </div>
        {registered && !p.phone && <p className="mt-2 text-[11px] text-charcoal/50">{t("directory.appOnly")}</p>}
      </div>
    </Card>
  );
}

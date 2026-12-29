"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { BadgeCheck, Globe2, Search, Users } from "lucide-react";
import AppShell from "@/components/ui/AppShell";
import { Alert, Button, Card, EmptyState, Input, Toggle, cx } from "@/components/ui/primitives";
import { ServiceIcon } from "@/components/ui/brand";
import { CityButton } from "@/components/city/CityPicker";
import ProviderCard from "@/components/providers/ProviderCard";
import { searchProviders } from "@/lib/api";
import { findCity } from "@/lib/cities";
import { useCity } from "@/lib/city";
import { ALL_SERVICES } from "@/lib/domain";
import { serviceFromQuery } from "@/lib/vehicle-param";
import type { PublicProvider, ServiceKey } from "@/lib/mock-store";

const FILTERS: (ServiceKey | "all")[] = ["all", ...ALL_SERVICES];
const CACHE_KEY = "gobert:directory:v2";
const PAGE = 24;

type Result = { total: number; items: PublicProvider[] };

export default function DirectoryPage() {
  const t = useTranslations();
  const { cities, city, source, position, chooseCity } = useCity();
  const [allCities, setAllCities] = useState(false);
  const [filter, setFilter] = useState<ServiceKey | "all">("all");
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [onlineOnly, setOnlineOnly] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "cached" | "error">("loading");
  const [loadingMore, setLoadingMore] = useState(false);
  const [ready, setReady] = useState(false);
  const run = useRef(0);

  // Read ?service= (or an old ?vehicle=) and ?city= first, so only one search is sent.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const s = serviceFromQuery(q);
    if (s && FILTERS.includes(s)) setFilter(s);
    const c = q.get("city");
    if (c === "all") setAllCities(true);
    else if (c) chooseCity(c);
    setReady(true);
  }, [chooseCity]);

  // Search while typing, without a request per letter.
  useEffect(() => {
    const id = setTimeout(() => setQuery(text.trim()), 350);
    return () => clearTimeout(id);
  }, [text]);

  const cityName = allCities ? null : city.name;
  const fetchPage = useCallback(
    (offset: number) =>
      searchProviders({ city: cityName, service: filter === "all" ? null : filter, query, online: onlineOnly, near: position, limit: PAGE, offset }),
    [cityName, filter, query, onlineOnly, position],
  );

  const load = useCallback(() => {
    const id = ++run.current;
    setStatus("loading");
    const key = [cityName, filter].join("|");
    const plainSearch = !query && !onlineOnly;
    fetchPage(0)
      .then((r) => {
        if (id !== run.current) return; // a newer search has started
        setResult(r);
        setStatus("ready");
        if (plainSearch) {
          try {
            localStorage.setItem(CACHE_KEY, JSON.stringify({ key, result: r }));
          } catch {
            // storage full
          }
        }
      })
      .catch(() => {
        if (id !== run.current) return;
        try {
          const saved = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null");
          if (plainSearch && saved?.key === key && Array.isArray(saved.result?.items)) {
            setResult(saved.result);
            return setStatus("cached");
          }
        } catch {
          // ignore a damaged copy
        }
        setResult(null);
        setStatus("error");
      });
  }, [fetchPage, cityName, filter, query, onlineOnly]);

  useEffect(() => {
    if (ready) load();
  }, [ready, load]);

  const more = async () => {
    if (!result) return;
    const id = run.current;
    setLoadingMore(true);
    const page = await fetchPage(result.items.length).catch(() => null);
    setLoadingMore(false);
    if (!page || id !== run.current) return;
    const known = new Set(result.items.map((p) => p.id));
    setResult({ total: page.total, items: [...result.items, ...page.items.filter((p) => !known.has(p.id))] });
  };

  const pickCity = (choice: string) => {
    setAllCities(choice === "all");
    if (choice !== "all") chooseCity(choice === "auto" ? null : choice);
  };

  const filtered = filter !== "all" || !!query || onlineOnly;
  const items = result?.items ?? [];

  return (
    <AppShell title={t("directory.title")} wide>
      <div className="space-y-5">
        <div className="relative overflow-hidden rounded-[1.75rem] bg-forest p-6 text-white">
          <div className="absolute -right-10 -top-10 h-48 w-48 rounded-full bg-green/40 blur-2xl" aria-hidden />
          <p className="relative flex items-center gap-2 text-sm font-semibold text-orange">
            <BadgeCheck className="h-4 w-4" /> {t("directory.verifiedOnly")}
          </p>
          <p className="relative mt-1 text-2xl font-extrabold text-white">{cityName ? t("directory.headlineCity", { city: cityName }) : t("directory.headlineAll")}</p>
          <p className="relative mt-1 max-w-xl text-sm text-white/70">{t(source === "gps" && cityName ? "directory.subtitleGps" : "directory.subtitle")}</p>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <CityButton value={allCities ? null : findCity(city.name, cities) ?? city} onPick={pickCity} allowAll className="self-start" />
          <div className="relative flex-1">
            <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-charcoal/40" />
            <Input value={text} onChange={(e) => setText(e.target.value.slice(0, 60))} placeholder={t("directory.search")} aria-label={t("directory.search")} className="pl-10" />
          </div>
          <Toggle checked={onlineOnly} onChange={setOnlineOnly} label={t("directory.onlineOnly")} />
        </div>

        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1" role="tablist">
          {FILTERS.map((f) => (
            <button
              key={f}
              role="tab"
              aria-selected={filter === f}
              onClick={() => setFilter(f)}
              className={cx(
                "inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full px-4 text-sm font-bold transition",
                filter === f ? "bg-green text-white shadow-sm shadow-green/25" : "border border-grey bg-white text-charcoal/70 hover:border-green/40",
              )}
            >
              {f !== "all" && <ServiceIcon service={f} className="h-4 w-4" />}
              {f === "all" ? t("directory.all") : t(`services.${f}.name`)}
            </button>
          ))}
        </div>

        {status === "cached" && <p className="text-xs text-[#B25E0B]">{t("offline.banner")}</p>}

        {status === "loading" && items.length === 0 ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-80 animate-shimmer rounded-3xl bg-white" />
            ))}
          </div>
        ) : status === "error" ? (
          <Alert
            tone="orange"
            action={
              <Button size="sm" variant="outline" onClick={load}>
                {t("common.retry")}
              </Button>
            }
          >
            {t("common.networkError")}
          </Alert>
        ) : items.length === 0 ? (
          <Card>
            <EmptyState
              icon={<Users className="h-6 w-6" />}
              title={filtered ? t("directory.empty") : cityName ? t("directory.emptyCity", { city: cityName }) : t("directory.emptyAll")}
              description={cityName ? t("directory.emptyCityHint") : undefined}
              action={
                cityName ? (
                  <Button variant="outline" onClick={() => setAllCities(true)}>
                    <Globe2 className="h-4 w-4" /> {t("directory.seeAllCities")}
                  </Button>
                ) : undefined
              }
            />
          </Card>
        ) : (
          <div className={cx("space-y-4 transition-opacity", status === "loading" && "opacity-50")} aria-busy={status === "loading"}>
            <p className="text-sm font-semibold text-charcoal/60" role="status">
              {t("directory.results", { count: result?.total ?? 0 })}
            </p>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {items.map((p) => (
                <ProviderCard key={p.id} p={p} />
              ))}
            </div>
            {result && items.length < result.total && (
              <Button variant="outline" block onClick={more} loading={loadingMore}>
                {t("directory.more")}
              </Button>
            )}
          </div>
        )}
      </div>
    </AppShell>
  );
}

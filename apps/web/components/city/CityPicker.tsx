"use client";
import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Check, ChevronDown, Crosshair, Globe2, MapPin, Search } from "lucide-react";
import { Input, Modal, Select, cx } from "@/components/ui/primitives";
import { useCity } from "@/lib/city";
import { matchesCity, type City } from "@/lib/cities";

/** Button showing the current town; opens a searchable list of all towns, by region. */
export function CityButton({
  value,
  onPick,
  allowAll,
  className,
}: {
  /** Town shown, or null for "all towns". */
  value: City | null;
  /** A town name, "auto" (follow the GPS) or "all". */
  onPick: (choice: string) => void;
  allowAll?: boolean;
  className?: string;
}) {
  const t = useTranslations("city");
  const { cities, detected, source } = useCity();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const groups = useMemo(() => {
    const found = cities.filter((c) => matchesCity(c, query));
    if (query.trim()) return [{ title: "", items: found }];
    const big = found.filter((c) => c.tier === 1);
    const regions = Array.from(new Set(found.map((c) => c.region))).sort((a, b) => a.localeCompare(b, "fr"));
    return [
      { title: t("main"), items: big },
      ...regions.map((r) => ({ title: r, items: found.filter((c) => c.region === r && c.tier !== 1) })),
    ].filter((g) => g.items.length);
  }, [cities, query, t]);

  const pick = (choice: string) => {
    onPick(choice);
    setOpen(false);
    setQuery("");
  };

  const row = "flex w-full items-center gap-3 rounded-xl px-3 min-h-12 py-2 text-left hover:bg-ivory";

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cx("inline-flex h-10 max-w-full items-center gap-2 rounded-full border border-grey bg-white px-3.5 text-sm font-bold text-charcoal hover:border-green/50", className)}
        aria-haspopup="dialog"
        aria-label={t("change", { city: value?.name ?? t("all") })}
      >
        {value ? <MapPin className="h-4 w-4 shrink-0 text-green" /> : <Globe2 className="h-4 w-4 shrink-0 text-green" />}
        <span className="truncate">{value?.name ?? t("all")}</span>
        {value && source === "gps" && value.name === detected?.name && <span className="text-xs font-semibold text-green">GPS</span>}
        <ChevronDown className="h-4 w-4 shrink-0 text-charcoal/40" />
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title={t("title")}>
        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-charcoal/40" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("search")} aria-label={t("search")} className="pl-11" />
          </div>
          <div className="max-h-[55dvh] overflow-y-auto">
            {!query.trim() && (
              <div className="mb-2 border-b border-grey pb-2">
                <button type="button" className={row} onClick={() => pick("auto")}>
                  <Crosshair className="h-5 w-5 shrink-0 text-green" />
                  <span>
                    <span className="block text-sm font-bold">{t("auto")}</span>
                    <span className="block text-xs text-charcoal/55">{detected ? t("autoFound", { city: detected.name }) : t("autoHint")}</span>
                  </span>
                </button>
                {allowAll && (
                  <button type="button" className={row} onClick={() => pick("all")}>
                    <Globe2 className="h-5 w-5 shrink-0 text-green" />
                    <span className="text-sm font-bold">{t("all")}</span>
                  </button>
                )}
              </div>
            )}
            {groups.map((g) => (
              <div key={g.title} className="mb-2">
                {g.title && <p className="px-3 py-1 text-xs font-bold uppercase tracking-wide text-charcoal/45">{g.title}</p>}
                {g.items.map((c) => {
                  const total = (c.riders ?? 0) + (c.businesses ?? 0);
                  return (
                    <button key={c.name} type="button" className={row} onClick={() => pick(c.name)} aria-current={value?.name === c.name}>
                      <MapPin className="h-4 w-4 shrink-0 text-charcoal/35" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold">{c.name}</span>
                        <span className="block text-xs text-charcoal/50">{c.region}</span>
                      </span>
                      {total > 0 && <span className="rounded-full bg-green/10 px-2 py-0.5 text-xs font-bold text-green">{t("count", { count: total })}</span>}
                      {value?.name === c.name && <Check className="h-4 w-4 text-green" />}
                    </button>
                  );
                })}
              </div>
            ))}
            {groups.every((g) => g.items.length === 0) && <p className="px-3 py-6 text-center text-sm text-charcoal/55">{t("none")}</p>}
          </div>
        </div>
      </Modal>
    </>
  );
}

/** Required "main town" field for forms: nothing is selected until the user (or the GPS) decides. */
export function CitySelect({
  value,
  onChange,
  invalid,
  id,
}: {
  value: string;
  onChange: (name: string) => void;
  invalid?: boolean;
  id?: string;
}) {
  const t = useTranslations("city");
  const { cities, detected } = useCity();
  const regions = useMemo(() => Array.from(new Set(cities.map((c) => c.region))).sort((a, b) => a.localeCompare(b, "fr")), [cities]);
  return (
    <div>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-label={t("field")} aria-invalid={invalid} className={cx(invalid && "!border-red-400")}>
        <option value="" disabled>
          {t("choose")}
        </option>
        {value && !cities.some((c) => c.name === value) && <option value={value}>{value}</option>}
        {regions.map((r) => (
          <optgroup key={r} label={r}>
            {cities
              .filter((c) => c.region === r)
              .map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
          </optgroup>
        ))}
      </Select>
      {detected && detected.name !== value && (
        <button type="button" onClick={() => onChange(detected.name)} className="mt-1.5 inline-flex items-center gap-1.5 text-sm font-semibold text-green">
          <Crosshair className="h-4 w-4" /> {t("useDetected", { city: detected.name })}
        </button>
      )}
    </div>
  );
}

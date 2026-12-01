"use client";
import { useEffect, useState } from "react";
import { getCities } from "@/lib/admin-api";
import { cx } from "./ui";

/** Active towns, sorted by name (loaded once per page). */
export function useCityNames(): string[] {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    let current = true;
    void getCities().then((c) => current && c && setNames(c.filter((x) => x.is_active).map((x) => x.name).sort((a, b) => a.localeCompare(b, "fr"))));
    return () => {
      current = false;
    };
  }, []);
  return names;
}

export function CityFilter({ value, onChange, className }: { value: string; onChange: (city: string) => void; className?: string }) {
  const names = useCityNames();
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Ville" className={cx("h-10 rounded-xl border border-grey bg-white px-3 text-sm font-semibold", className)}>
      <option value="">Toutes les villes</option>
      {value && !names.includes(value) && <option value={value}>{value}</option>}
      {names.map((n) => (
        <option key={n} value={n}>
          {n}
        </option>
      ))}
    </select>
  );
}

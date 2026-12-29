// Links into the app name a vehicle or a service in two ways: `?vehicle=moto` (the trip planner)
// and `?service=moto` (the directory filter). Old links mix them up, so every reader goes through
// these helpers and accepts both. New links use `plannerHref()` / `directoryHref()`.
import { ALL_SERVICES, PRIMARY_SERVICE, RIDER_VEHICLES, type RiderVehicle } from "./domain";
import type { ServiceKey } from "./mock-store";

type Query = Pick<URLSearchParams, "get">;

/** Service → the vehicle the planner should pre-select. Services that are not a trip have none. */
const SERVICE_VEHICLE: Partial<Record<ServiceKey, RiderVehicle>> = {
  moto: "moto",
  ride: "taxi",
  cargo: "truck",
};

/** Words seen in old links that are neither a vehicle nor a service key. */
const ALIASES: Record<string, RiderVehicle> = { car: "taxi", tricycle: "tricycle" };

const clean = (v: string | null) => (v ?? "").trim().toLowerCase();
const isVehicle = (v: string): v is RiderVehicle => (RIDER_VEHICLES as string[]).includes(v);
const isService = (v: string): v is ServiceKey => (ALL_SERVICES as string[]).includes(v);

function toVehicle(v: string): RiderVehicle | null {
  if (isVehicle(v)) return v;
  if (isService(v)) return SERVICE_VEHICLE[v] ?? null;
  return ALIASES[v] ?? null;
}

function toService(v: string): ServiceKey | null {
  if (isService(v)) return v;
  if (isVehicle(v)) return PRIMARY_SERVICE[v];
  const alias = ALIASES[v];
  return alias ? PRIMARY_SERVICE[alias] : null;
}

/** The vehicle a link asks the trip planner to pre-select: `?vehicle=` first, then `?service=`. */
export function vehicleFromQuery(q: Query): RiderVehicle | null {
  return toVehicle(clean(q.get("vehicle"))) ?? toVehicle(clean(q.get("service")));
}

/** The service a link asks the directory to filter on: `?service=` first, then `?vehicle=`. */
export function serviceFromQuery(q: Query): ServiceKey | null {
  return toService(clean(q.get("service"))) ?? toService(clean(q.get("vehicle")));
}

/**
 * Rewrites a planner query to the canonical form: one `vehicle=` parameter, no `service=`.
 * Other parameters (pickup, destination, rider…) are kept as they are.
 */
export function canonicalPlannerQuery(q: URLSearchParams): URLSearchParams {
  const out = new URLSearchParams(q);
  const vehicle = vehicleFromQuery(q);
  out.delete("service");
  out.delete("vehicle");
  if (vehicle) out.set("vehicle", vehicle);
  return out;
}

/**
 * Locale-less link to the trip planner (the home page) with a vehicle pre-selected. It starts
 * with "?" so that `/${locale}` + it gives `/fr?vehicle=moto` (no `/fr/` redirect).
 */
export function plannerHref(vehicle: RiderVehicle): string {
  return `?vehicle=${vehicle}`;
}

/** Locale-less link to the directory filtered on a service. */
export function directoryHref(service: ServiceKey): string {
  return `/directory?service=${service}`;
}

/** Where a service tile should lead: the planner for trips, the right page for the others. */
export function serviceHref(service: ServiceKey): string {
  if (service === "rent") return "/rent";
  if (service === "express") return "/express";
  const vehicle = SERVICE_VEHICLE[service];
  return vehicle ? plannerHref(vehicle) : directoryHref(service);
}

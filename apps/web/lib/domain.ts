// Domain constants shared by the client and the (server-only) mock store.
import type { BusinessType, ServiceKey, VehicleType } from "./mock-store";

export type RiderVehicle = Exclude<VehicleType, "car_rental">;

export const RIDER_VEHICLES: RiderVehicle[] = ["moto", "taxi", "tricycle", "truck"];

/** Which services a rider may offer, by vehicle type. */
export const RIDER_SERVICES: Record<RiderVehicle, ServiceKey[]> = {
  moto: ["moto", "express"],
  taxi: ["ride", "express"],
  tricycle: ["ride", "express", "cargo"],
  truck: ["cargo"],
};

export const PRIMARY_SERVICE: Record<VehicleType, ServiceKey> = {
  moto: "moto",
  taxi: "ride",
  tricycle: "express",
  truck: "cargo",
  car_rental: "rent",
};

export const ALL_SERVICES: ServiceKey[] = ["moto", "ride", "express", "cargo", "rent", "logistics", "travel", "moving"];
/** Services booked as a trip; the others go through the provider's page, rentals or deliveries. */
export const RIDE_SERVICES: ServiceKey[] = ["moto", "ride", "cargo"];

export const BUSINESS_TYPES: BusinessType[] = ["delivery", "car_rental", "logistics", "travel_agency", "moving", "other"];
export const BUSINESS_SERVICES: ServiceKey[] = ["express", "rent", "cargo", "logistics", "travel", "moving", "ride"];

export const BUSINESS_PRIMARY: Record<BusinessType, ServiceKey> = {
  delivery: "express",
  car_rental: "rent",
  logistics: "logistics",
  travel_agency: "travel",
  moving: "moving",
  other: "cargo",
};

/** Suggested starting prices in XAF (riders can change them). */
export const DEFAULT_BASE_PRICE: Record<ServiceKey, number> = {
  moto: 300,
  ride: 500,
  express: 500,
  cargo: 2000,
  rent: 15000,
  logistics: 5000,
  travel: 3000,
  moving: 15000,
};

/** How far a rider may be from the pickup, in metres (same as dispatch_radius() in the database). */
export const DISPATCH_RADIUS: Record<string, number> = { moto: 8000, tricycle: 8000, taxi: 12000, truck: 25000 };

export const RIDER_DOCS = [
  { type: "id_card", required: true },
  { type: "license", required: true },
  { type: "registration", required: true },
  { type: "insurance", required: false },
  { type: "rider_photo", required: false },
] as const;

export const BUSINESS_DOCS = [
  { type: "business_registration", required: true },
  { type: "manager_id", required: true },
  { type: "tax_card", required: false },
  { type: "insurance", required: false },
] as const;

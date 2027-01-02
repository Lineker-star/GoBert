import { queueRequest } from "./offline-queue";
import { request, USE_MOCKS } from "./api";
import * as sb from "./sb-api";
import type { TripQuote } from "./fares";
import type { MockBooking, PublicProvider, PaymentMethod, VehicleType as StoreVehicleType } from "./mock-store";

export { USE_MOCKS };
export type VehicleType = Exclude<StoreVehicleType, "car_rental">;
export type LatLng = { lat: number; lng: number };
export type LatLngLabel = LatLng & { label: string };
export type BookingStatus = MockBooking["status"];
export type { PaymentMethod };

export type DirectoryProvider = PublicProvider;
export type Booking = MockBooking & { provider?: PublicProvider | null; provider_phone?: string | null };
export type { TripQuote };

/**
 * Signed price of a trip, computed by the server (one fare engine for every screen), valid
 * 10 minutes. Ask once the road distance is known; without it the server prices the straight line.
 */
export async function quoteTrip(pickup: LatLng, dropoff: LatLng, vehicleType: VehicleType, roadDistanceM?: number): Promise<TripQuote> {
  if (USE_MOCKS) {
    return request<TripQuote>("/api/mock/quote", { method: "POST", json: { pickup, dropoff, vehicle_type: vehicleType, distance_m: roadDistanceM } });
  }
  return sb.quoteTrip(pickup, dropoff, vehicleType, roadDistanceM);
}

export type CreateBookingInput = {
  passenger_id: string;
  passenger_name?: string | null;
  passenger_phone?: string | null;
  vehicle_type: VehicleType;
  pickup: LatLngLabel;
  dropoff: LatLngLabel;
  payment_method: PaymentMethod;
  notes?: string;
  /** From quoteTrip(): the booking costs exactly the quoted price. The app never sends a price. */
  quote_id: string;
  /** Rider chosen by the customer, who gets the request first. */
  rider_id?: string | null;
  /** Same key on a retry = the same booking (lib/request-key.ts). */
  client_key?: string;
};

/** Creates a booking. Throws Error("queued") when offline (mock mode) — background sync sends it later. */
export async function createBooking(input: CreateBookingInput): Promise<Booking> {
  if (!USE_MOCKS) return sb.createTrip(input);
  try {
    return await request<Booking>("/api/mock/bookings", { method: "POST", json: input });
  } catch (e) {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      await queueRequest({ url: "/api/mock/bookings", method: "POST", body: input });
      throw new Error("queued");
    }
    throw e;
  }
}

/** "Notify me when a rider is online": one alert per person, valid 1 hour (needs a session, guest or not). */
export async function requestRiderAlert(at: LatLng, vehicleType: VehicleType): Promise<{ available: boolean; expires_at?: string }> {
  if (USE_MOCKS) return request("/api/mock/rider-alerts", { method: "POST", json: { ...at, vehicle_type: vehicleType } });
  return sb.requestRiderAlert(at.lat, at.lng, vehicleType);
}

export async function getBooking(id: string): Promise<Booking | null> {
  if (!USE_MOCKS) return sb.getTrip(id).catch(() => null);
  return request<Booking>(`/api/mock/bookings?id=${id}`).catch(() => null);
}

export async function acceptBooking(bookingId: string, providerId: string): Promise<boolean> {
  if (!USE_MOCKS) return sb.acceptTrip(bookingId).catch(() => false);
  const r = await request<{ won: boolean }>(`/api/mock/bookings/${bookingId}/accept`, { method: "POST", json: { provider_id: providerId } });
  return r.won;
}

export async function declineBooking(bookingId: string, providerId: string): Promise<void> {
  if (!USE_MOCKS) return void (await sb.declineTrip(bookingId).catch(() => undefined));
  await request(`/api/mock/bookings/${bookingId}/accept`, { method: "POST", json: { provider_id: providerId, decline: true } }).catch(() => undefined);
}

export async function setBookingStatus(bookingId: string, status: BookingStatus): Promise<boolean> {
  if (!USE_MOCKS) return sb.setTripStatus(bookingId, status).catch(() => false);
  const r = await request<{ ok: boolean }>(`/api/mock/bookings/${bookingId}/status`, { method: "POST", json: { status } }).catch(() => ({ ok: false }));
  return r.ok;
}

/** Rider starts the trip: with the passenger's PIN, or null to start without it (flagged for review). */
export async function startTrip(bookingId: string, pin: string | null): Promise<sb.StartTripResult> {
  if (!USE_MOCKS) return sb.startTrip(bookingId, pin).catch(() => ({ ok: false }));
  return { ok: await setBookingStatus(bookingId, "in_progress"), verified: false };
}

export async function getIncomingForProvider(providerId: string): Promise<Booking[]> {
  if (!USE_MOCKS) return sb.incomingRequests().catch(() => []);
  return request<Booking[]>(`/api/mock/providers/${providerId}/incoming`).catch(() => []);
}


// ---------------------------------------------------------------- safety
export type { IncidentKind } from "./sb-api";

/** Tell GoBert about a problem on a trip the caller took part in. */
export async function reportIncident(bookingId: string, kind: sb.IncidentKind, description: string): Promise<void> {
  if (USE_MOCKS) return;
  await sb.reportIncident(bookingId, kind, description);
}

/** Alert GoBert's team during a trip, with the position when the phone gives it. */
export async function raiseSos(bookingId: string, at: LatLng | null): Promise<void> {
  if (USE_MOCKS) return;
  await sb.raiseSos(bookingId, at);
}

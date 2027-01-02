// Supabase implementation of the GoBert data API. Every call is an RPC defined in
// supabase/migrations/202611250001_*.sql — the database checks who is calling.
import { supabase } from "./supabase";
import { ApiError } from "./api-error";
import type {
  MockUser,
  MockProvider,
  PublicProvider,
  RegistrationDraft,
  RegistrationData,
  RentalVehicle,
  RentalRequest,
  ExpressParcel,
  MockNotification,
  MockBooking,
  FleetInput,
  UserRole,
  ParcelSize,
  ServiceKey,
  ProviderKind,
  ProviderSearch,
  NearbyRider,
  PublicReviews,
  PendingReview,
  TransactionKind,
} from "./mock-store";
import type { City, LatLng } from "./cities";
import { newMediaPaths } from "./media";
import { dataUrlToBlob } from "./image-compress";
import type { KnowledgeHit } from "./assistant";
import { isQuoteError, type TripQuote } from "./fares";

type RpcError = { message: string; details?: string | null; hint?: string | null; code?: string };

function toApiError(e: RpcError): ApiError {
  const msg = e.message ?? "error";
  if (e.hint === "incomplete" || msg === "incomplete") {
    return new ApiError(422, { error: "incomplete", missing: (e.details ?? "").split(",").filter(Boolean) });
  }
  if (e.hint === "rate_limited") return new ApiError(429, { error: "rate_limited" });
  if (isQuoteError(e.hint)) return new ApiError(409, { error: e.hint });
  if (e.hint === "outside_area" || e.hint === "city_required" || e.hint === "phone_required") return new ApiError(422, { error: e.hint });
  if (e.hint === "trip_in_progress") return new ApiError(409, { error: e.hint });
  if (e.hint === "service_paused") return new ApiError(503, { error: e.hint });
  if (/authentication required|sign in required|JWT/i.test(msg)) return new ApiError(401, { error: msg });
  if (/blocked|admin|forbidden|permission denied/i.test(msg)) return new ApiError(403, { error: msg });
  if (/unavailable/i.test(msg)) return new ApiError(409, { error: msg });
  return new ApiError(400, { error: msg });
}

async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw toApiError(error as RpcError);
  return data as T;
}

// ---------------------------------------------------------------- accounts

export type Account = { user: MockUser; provider: MockProvider | null; draft: RegistrationDraft | null; fleet: RentalVehicle[] };

export async function getUser(): Promise<MockUser> {
  const u = await rpc<MockUser | null>("my_profile");
  if (!u) throw new ApiError(404, { error: "not found" });
  return u;
}

export async function getAccount(): Promise<Account> {
  const a = await rpc<Account | null>("my_account");
  if (!a) throw new ApiError(404, { error: "not found" });
  return a;
}

export const registerUser = (input: { role: UserRole; full_name: string; email?: string | null; city?: string; language?: "fr" | "en" }) =>
  rpc<MockUser>("register_profile", {
    p_account_type: input.role,
    p_full_name: input.full_name,
    p_email: input.email ?? null,
    p_city: input.city ?? "",
    p_language: input.language ?? "fr",
  });

/** L11: a customer adds a rider or business side (once); it is verified separately. */
export const addProviderRole = (kind: "rider" | "business") => rpc<MockUser>("add_provider_role", { p_kind: kind });

export const updateUser = (input: { full_name?: string; email?: string | null; city?: string; language?: "fr" | "en" }) =>
  rpc<MockUser>("update_profile", {
    p_full_name: input.full_name ?? null,
    p_email: input.email === undefined ? null : input.email ?? "",
    p_city: input.city ?? null,
    p_language: input.language ?? null,
  });

export const getNotifications = () => rpc<MockNotification[]>("my_notifications");
export const markNotificationsRead = async () => {
  await rpc("mark_notifications_read");
  return { ok: true };
};

export const createGuestTransfer = () => rpc<string | null>("create_guest_transfer");
export const redeemGuestTransfer = (code: string) => rpc<number>("redeem_guest_transfer", { p_code: code });

// ---------------------------------------------------------------- providers

export const getPublicProviders = (opts: { online?: boolean; service?: ServiceKey; kind?: ProviderKind } = {}) =>
  rpc<PublicProvider[]>("list_public_providers", { p_online: !!opts.online, p_service: opts.service ?? null, p_kind: opts.kind ?? null });

export async function getPublicProvider(id: string): Promise<PublicProvider> {
  const p = await rpc<PublicProvider | null>("get_public_provider", { p_id: id });
  if (!p) throw new ApiError(404, { error: "not found" });
  return p;
}

/** One provider's numbers, on request (registered users only, rate-limited and logged in the database). */
export const revealProviderContact = (id: string) =>
  rpc<{ phone: string | null; whatsapp: string | null } | null>("reveal_provider_contact", { p_id: id });

/**
 * Phase 5: the SMS code goes to the phone-verify function (5 tries per code), which opens the
 * Supabase session only on a match. "fallback" = no GoBert code is waiting for this number
 * (a code texted before the switch): the caller then asks Supabase Auth directly.
 */
export async function verifyPhoneCode(
  phone: string,
  code: string,
): Promise<{ session: import("@supabase/supabase-js").Session | null; error: "fallback" | "invalid_otp" | "too_many_attempts" | "rate_limited" | "network" | null }> {
  const { data, error } = await supabase.functions.invoke("phone-verify", { body: { phone, code } });
  if (error) {
    const status = (error as { context?: Response }).context?.status;
    let reason: string | undefined;
    try {
      reason = ((await (error as { context?: Response }).context?.json()) as { error?: string } | undefined)?.error;
    } catch {
      reason = undefined;
    }
    if (status === 404) return { session: null, error: "fallback" };
    if (reason === "too_many_attempts" || reason === "rate_limited") return { session: null, error: reason };
    if (reason === "invalid_otp") return { session: null, error: "fallback" };
    return { session: null, error: "network" };
  }
  const s = data as { access_token?: string; refresh_token?: string };
  if (!s?.access_token || !s.refresh_token) return { session: null, error: "invalid_otp" };
  const { data: set, error: setError } = await supabase.auth.setSession({ access_token: s.access_token, refresh_token: s.refresh_token });
  if (setError || !set.session) return { session: null, error: "invalid_otp" };
  return { session: set.session, error: null };
}

export const listCities = () => rpc<City[]>("list_cities");

export const searchProviders = (s: ProviderSearch) =>
  rpc<{ total: number; items: PublicProvider[] }>("search_providers", {
    p_city: s.city ?? null,
    p_service: s.service ?? null,
    p_kind: s.kind ?? null,
    p_query: s.query?.trim() || null,
    p_online: !!s.online,
    p_lat: s.near?.lat ?? null,
    p_lng: s.near?.lng ?? null,
    p_limit: s.limit ?? 24,
    p_offset: s.offset ?? 0,
  });

export const getNearbyRiders = (near: LatLng, radiusM: number) =>
  rpc<NearbyRider[]>("nearby_riders", { p_lat: near.lat, p_lng: near.lng, p_radius_m: Math.round(radiusM) });

// ---------------------------------------------------------------- reviews

export const getProviderReviews = (id: string, limit: number, offset: number) =>
  rpc<PublicReviews | null>("provider_reviews", { p_id: id, p_limit: limit, p_offset: offset });
export const getPendingReviews = () => rpc<PendingReview[]>("pending_reviews");
export const rateTransaction = (kind: TransactionKind, id: string, stars: number, comment: string) =>
  rpc<boolean>("rate_transaction", { p_kind: kind, p_id: id, p_stars: stars, p_comment: comment });

export type ProviderOffers = {
  provider: PublicProvider;
  fleet: RentalVehicle[];
  reviews: { stars: number; comment: string | null; at: string }[];
};
export const getProviderOffers = (id: string) => rpc<ProviderOffers | null>("provider_offers", { p_id: id });

export async function setOnline(_id: string, online: boolean, loc?: { lat: number; lng: number }): Promise<boolean> {
  try {
    return await rpc<boolean>("set_online", { p_online: online, p_lat: loc?.lat ?? null, p_lng: loc?.lng ?? null });
  } catch {
    return false;
  }
}

export const updateProviderSettings = (_id: string, _user: string, s: { accepts_direct_calls?: boolean; whatsapp?: string | null; bio?: string }) =>
  rpc<MockProvider>("update_provider_settings", {
    p_accepts_direct_calls: s.accepts_direct_calls ?? null,
    p_whatsapp: s.whatsapp ?? null,
    p_bio: s.bio ?? null,
  });

// ---------------------------------------------------------------- onboarding

/** Uploads a public photo and its thumbnail; returns the photo's storage path. */
export async function uploadPhoto(userId: string, kind: string, full: string, thumb: string): Promise<string> {
  const paths = newMediaPaths(userId, kind);
  const put = async (path: string, dataUrl: string) => {
    const blob = dataUrlToBlob(dataUrl);
    const { error } = await supabase.storage
      .from("public-media")
      .upload(path, blob, { contentType: "image/jpeg", cacheControl: "31536000", upsert: false });
    if (error) throw new ApiError(400, { error: error.message });
  };
  await put(paths.thumb, thumb); // first, so a published photo always has its thumbnail
  await put(paths.full, full);
  return paths.full;
}

/** Deletes one of your photos (refused by the database while it is displayed). */
export async function deletePhoto(path: string): Promise<void> {
  await supabase.storage.from("public-media").remove([path, path.replace(/\.(\w+)$/, "-thumb.$1")]);
}

export const updateProviderMedia = (photo: string | null, photos: string[]) =>
  rpc<MockProvider>("update_provider_media", { p_photo: photo, p_photos: photos });

/** Uploads a compressed photo to the private provider-docs bucket and returns its storage path. */
export async function uploadDocument(userId: string, type: string, dataUrl: string): Promise<string> {
  const blob = dataUrlToBlob(dataUrl);
  const path = `${userId}/${type}-${Date.now()}.jpg`;
  const { error } = await supabase.storage.from("provider-docs").upload(path, blob, { contentType: blob.type || "image/jpeg", upsert: true });
  if (error) throw new ApiError(400, { error: error.message });
  return path;
}

/** Signed, short-lived URL to show a private document (owner or admin only — enforced by storage policies). */
export async function documentUrl(path: string): Promise<string | null> {
  if (path.startsWith("data:")) return path;
  const { data } = await supabase.storage.from("provider-docs").createSignedUrl(path, 300);
  return data?.signedUrl ?? null;
}

function stripPreviews(data: RegistrationData): RegistrationData {
  // Never ship image bytes into the database: only storage paths are kept.
  return {
    ...data,
    documents: data.documents?.map((d) => ({ ...d, data_url: d.storage_path ? "" : d.data_url })),
  };
}

export const saveRegistrationDraft = (_draftId: string | null, _userId: string, step: number, data: RegistrationData) =>
  rpc<RegistrationDraft>("save_application", { p_step: step, p_data: stripPreviews(data) });

export async function getRegistrationDraft(): Promise<RegistrationDraft | null> {
  try {
    return (await getAccount()).draft;
  } catch {
    return null;
  }
}

export const submitRegistration = () => rpc<MockProvider>("submit_application");

// ---------------------------------------------------------------- trips

export type CustomerBooking = MockBooking & { provider: PublicProvider | null; provider_phone: string | null };
export const getPassengerBookings = () => rpc<CustomerBooking[]>("my_trips");
export const getProviderBookings = () => rpc<MockBooking[]>("provider_trips");

// ---------------------------------------------------------------- rentals

export const getRentals = (o: { city?: string | null; provider?: string | null }) =>
  rpc<RentalVehicle[]>("list_rentals", { p_city: o.city ?? null, p_provider: o.provider ?? null });
export const createRentalRequest = (i: { vehicle_id: string; customer_name: string; phone: string; start_date: string; end_date: string; with_driver: boolean; client_key?: string }) =>
  rpc<RentalRequest>("create_rental_request", {
    p_vehicle: i.vehicle_id,
    p_name: i.customer_name,
    p_phone: i.phone,
    p_start: i.start_date,
    p_end: i.end_date,
    p_with_driver: i.with_driver,
    p_client_key: i.client_key ?? null,
  });
export async function getRentalRequest(id: string): Promise<RentalRequest> {
  const r = await rpc<RentalRequest | null>("get_rental_request", { p_id: id });
  if (!r) throw new ApiError(404, { error: "not found" });
  return r;
}
export const getCustomerRentals = () => rpc<RentalRequest[]>("my_rental_requests");
export const getProviderRentals = () => rpc<RentalRequest[]>("provider_rental_requests");
export const respondRental = async (id: string, confirm: boolean) => ({ ok: await rpc<boolean>("respond_rental", { p_id: id, p_confirm: confirm }) });
export const setRentalStatus = async (id: string, status: "active" | "completed" | "cancelled") =>
  ({ ok: await rpc<boolean>("set_rental_status", { p_id: id, p_status: status }) });

export const addFleetVehicle = (input: FleetInput) => rpc<RentalVehicle>("add_fleet_vehicle", { f: input });
export const updateFleetVehicle = (vehicleId: string, changes: Record<string, unknown>) =>
  rpc<RentalVehicle>("update_fleet_vehicle", { p_id: vehicleId, f: changes });
export const removeFleetVehicle = async (vehicleId: string) => ({ ok: await rpc<boolean>("remove_fleet_vehicle", { p_id: vehicleId }) });

// ---------------------------------------------------------------- express

export const createParcel = (input: {
  sender_name: string;
  sender_phone: string;
  receiver_name: string;
  receiver_phone: string;
  pickup: { lat: number; lng: number; label: string };
  dropoff: { lat: number; lng: number; label: string };
  size: ParcelSize;
  notes?: string;
  photo: string | null;
  client_key?: string;
}) => rpc<ExpressParcel>("create_parcel", { x: { ...input, photo: undefined } });
export async function getParcel(id: string): Promise<ExpressParcel> {
  const p = await rpc<ExpressParcel | null>("get_parcel", { p_id: id });
  if (!p) throw new ApiError(404, { error: "not found" });
  return p;
}
export const getSenderParcels = () => rpc<ExpressParcel[]>("my_parcels");
export const getProviderParcels = () => rpc<ExpressParcel[]>("provider_parcels");
export const acceptParcel = async (id: string) => ({ ok: await rpc<boolean>("accept_parcel", { p_id: id }) });
export const pickupParcel = async (id: string) => ({ ok: await rpc<boolean>("pickup_parcel", { p_id: id }) });
export const deliverParcel = async (id: string, otp: string) => ({ ok: await rpc<boolean>("deliver_parcel", { p_id: id, p_otp: otp }) });

export const renewParcelCode = (id: string) => rpc<ExpressParcel>("renew_parcel_code", { p_id: id });

// ---------------------------------------------------------------- dispatch

/** Signed price of a trip (quote_trip), valid 10 minutes. Nothing is stored. */
export const quoteTrip = (p: { lat: number; lng: number }, d: { lat: number; lng: number }, vtype: string, distanceM?: number) =>
  rpc<TripQuote>("quote_trip", {
    p_plat: p.lat,
    p_plng: p.lng,
    p_dlat: d.lat,
    p_dlng: d.lng,
    p_vtype: vtype,
    p_distance_m: distanceM ? Math.round(distanceM) : null,
  });

/** Books at the quoted price: the app sends the quote id, never a price. */
export const createTrip = (i: {
  quote_id: string;
  vehicle_type: string;
  pickup: { lat: number; lng: number; label: string };
  dropoff: { lat: number; lng: number; label: string };
  payment_method: string;
  passenger_name?: string | null;
  passenger_phone?: string | null;
  notes?: string;
  rider_id?: string | null;
  client_key?: string;
}) =>
  rpc<CustomerBooking>("create_trip_quoted", {
    p_quote: i.quote_id,
    p_vtype: i.vehicle_type,
    p_rider: i.rider_id ?? null,
    p_pickup: i.pickup,
    p_dropoff: i.dropoff,
    p_payment: i.payment_method,
    p_passenger_name: i.passenger_name ?? null,
    p_passenger_phone: i.passenger_phone ?? null,
    p_notes: i.notes ?? null,
    p_client_key: i.client_key ?? null,
  });
/** No rider online: leave one alert (1 hour). Returns available=true if one is already online. */
export const requestRiderAlert = (lat: number, lng: number, vtype: string) =>
  rpc<{ available: boolean; expires_at?: string }>("request_rider_alert", { p_lat: lat, p_lng: lng, p_vtype: vtype });
export const getTrip = (id: string) => rpc<CustomerBooking | null>("get_trip", { p_id: id });
export const acceptTrip = (id: string) => rpc<boolean>("accept_trip", { p_id: id });
export const declineTrip = (id: string) => rpc<void>("decline_trip", { p_id: id });
export const setTripStatus = (id: string, status: string) => rpc<boolean>("set_trip_status", { p_id: id, p_status: status });
export type StartTripResult = { ok: boolean; verified?: boolean; error?: "wrong_pin" | "pin_locked" | "not_allowed"; attempts_left?: number };
/** Starts the trip with the passenger's 4-digit PIN, or without it (pin = null, the trip is flagged for review). */
export const startTrip = (id: string, pin: string | null) => rpc<StartTripResult>("start_trip", { p_id: id, p_pin: pin });
export type RiderStatement = {
  balance_xaf: number;
  limit_xaf: number;
  commission_pct: number;
  blocked: boolean;
  entries: { at: string; kind: "commission" | "correction" | "payment"; ref_kind: string | null; ref_id: string | null; amount_xaf: number; reason: string | null }[];
};
export const getStatement = () => rpc<RiderStatement | null>("my_statement", { p_limit: 20 });
export const incomingRequests = () => rpc<MockBooking[]>("incoming_requests");

// ---------------------------------------------------------------- assistant

/** Knowledge search for the assistant (no AI needed). Visitors may call it. */
export const searchKnowledge = (question: string, locale: string) =>
  rpc<KnowledgeHit[] | null>("search_knowledge", { p_query: question, p_locale: locale, p_limit: 3 });

// ---------------------------------------------------------------- safety (Phase 8)
export type IncidentKind = "dispute" | "safety" | "lost_item" | "accident" | "other";
export const reportIncident = (bookingId: string, kind: IncidentKind, description: string) =>
  rpc<string>("report_incident", { p_booking: bookingId, p_kind: kind, p_description: description });
export const raiseSos = (bookingId: string, at: LatLng | null) =>
  rpc<string>("raise_sos", { p_booking: bookingId, p_lat: at?.lat ?? null, p_lng: at?.lng ?? null });

// Admin data API. Production: Supabase RPCs, each of which re-checks in the database
// that the caller is an admin in a 2FA (aal2) session. Demo: the web app's /api/mock.
import { supabase, USE_MOCKS } from "./supabase";
import { compress } from "./image";
import { adminErrorMessage, askForCode, withReauth } from "./reauth";

const WEB = process.env.NEXT_PUBLIC_WEB_API_URL ?? "http://localhost:3000";

export type Status = "pending" | "approved" | "rejected" | "changes_requested" | "suspended";
export type Kind = "rider" | "business";
export type Decision = "approve" | "reject" | "request_changes" | "suspend";

export type Provider = {
  id: string;
  kind: Kind;
  owner_user_id: string | null;
  display_name: string;
  phone: string;
  whatsapp: string | null;
  city: string;
  bio: string;
  rating_avg: number;
  rating_count: number;
  trips_completed: number;
  earnings_xaf: number;
  accepts_direct_calls: boolean;
  is_online: boolean;
  verification_status: Status;
  review_note: string | null;
  submitted_at: string;
  reviewed_at: string | null;
  service: string;
  services: string[];
  service_details: { type: string; base_price_xaf: number; zones: string[] }[];
  vehicle: null | { type: string; brand: string; model: string; plate: string; color: string; year?: number | null; seats?: number | null; payload_kg?: number | null };
  business: null | { name: string; type: string; registration_number: string; tax_id: string; address: string; description: string };
  schedule: { days: number[]; start: string; end: string; is_24h: boolean };
  /** Profile photo or logo, then vehicle / service photos (paths in the public-media bucket). */
  photo: string | null;
  photos?: string[];
  /** New photos waiting for an admin; customers still see the current ones. */
  pending_media?: { photo: string | null; photos: string[]; at: string } | null;
  managed_by_admin?: boolean;
  claim_phone?: string | null;
  /** false = hidden from customers. Only profiles without an account can be hidden. */
  is_visible?: boolean | null;
  /** Invented sample profile (fake rating and phone number). */
  is_demo?: boolean | null;
};

export type User = {
  id: string;
  phone: string;
  full_name: string;
  role: "customer" | "rider" | "business";
  email: string | null;
  city: string;
  language: string;
  provider_id: string | null;
  is_blocked?: boolean;
  created_at: string;
  verification_status: Status | null;
  provider_name: string | null;
};

export type Doc = {
  id: string;
  type: string;
  name: string;
  size: number;
  data_url?: string;
  storage_path?: string;
  doc_number?: string | null;
  expires_on?: string | null;
  expired?: boolean | null;
  checked_at?: string | null;
  purged?: boolean;
};
export type FleetVehicle = { id: string; type: string; brand: string; model: string; plate: string; price_per_day_xaf: number; price_per_hour_xaf?: number; deposit_xaf?: number; seats?: number | null; with_driver: boolean; available: boolean; photo?: string | null; photo_url?: string | null };
export type AdminCity = { name: string; region: string; lat: number; lng: number; radius_km: number; tier: number; is_active: boolean; users: number; providers: number; pending: number };
export type AdminReview = { id: string; kind: string; stars: number; comment: string | null; author: string; hidden: boolean; hidden_reason: string | null; at: string; provider_id: string; provider_name: string | null };
export type AuditEntry = { id: string; provider_id: string | null; decision: string; reason: string | null; at: string };
export type ProviderDetail = { provider: Provider; documents: Doc[]; owner: User | null; owner_language?: string | null; fleet: FleetVehicle[]; audit: AuditEntry[] };

export type Overview = {
  overview: {
    pending: number;
    approved: number;
    active: number;
    bookings_today: number;
    completed_today: number;
    revenue_today_xaf: number;
    rentals_open: number;
    parcels_open: number;
    riders: { total: number; pending: number; approved: number };
    businesses: { total: number; pending: number; approved: number };
    users: { total: number; customer: number; rider: number; business: number };
  };
  audit: AuditEntry[];
};

export type Activity = {
  bookings: { id: string; status: string; vehicle_type: string; pickup: { label: string }; dropoff: { label: string }; fare_estimate_xaf: number; fare_final_xaf: number | null; payment_method: string; created_at: string; provider_name: string | null; rating: number | null; passenger_name?: string | null }[];
  rentals: { id: string; status: string; vehicle_label: string; customer_name: string; start_date: string; end_date: string; total_xaf: number; created_at: string; provider_name: string | null }[];
  parcels: { id: string; status: string; sender_name: string; receiver_name: string; pickup: { label: string }; dropoff: { label: string }; fare_xaf: number; size: string; created_at: string; provider_name: string | null }[];
};

export type DayStat = { day: string; trips: number; completed: number; cancelled: number; revenue_xaf: number; rentals: number; parcels: number; signups: number; applications: number };
/** A signal for review (migration 0024). Flags never block anyone by themselves. */
export type FraudFlag = {
  id: string;
  kind: "impossible_speed" | "self_booking" | "same_phone" | "repeated_cancellations" | "pin_skipped" | "pin_locked";
  status: "open" | "dismissed" | "confirmed";
  created_at: string;
  details: Record<string, unknown>;
  ref_id: string | null;
  note: string | null;
  reviewed_at: string | null;
  subject: string;
  subject_name: string | null;
  provider_id: string | null;
  provider_name: string | null;
};
export type AuditRow = {
  id: string;
  actor: string | null;
  actor_name: string | null;
  actor_role?: string | null;
  action: string;
  entity: string;
  entity_id: string | null;
  reason: string | null;
  diff?: Record<string, unknown> | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  ip?: string | null;
  at: string;
};
/** night_multiplier: applied from 22:00 to 06:00 (Douala time); 1 = no night surcharge. */
export type PricingRule = { vehicle_type: string; base_fare: number; per_km: number; per_min: number; min_fare: number; night_multiplier: number };
/** A price computed by the server fare engine (admin_fare_preview), with its line items. */
export type FarePreview = { total_xaf: number; night: boolean; items: { code: string; amount_xaf: number }[] };
export type AISettings = { id?: string; enabled: boolean; model: string; system_prompt: string; rate_limit?: number; usage?: { requests: number; input_tokens: number; output_tokens: number } };

async function get<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`${WEB}${path}`, { cache: "no-store" });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

async function send(path: string, method: string, body: unknown): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  try {
    const res = await fetch(`${WEB}${path}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    return res.ok ? { ok: true, data } : { ok: false, error: (data as { error?: string }).error };
  } catch {
    return { ok: false, error: "network" };
  }
}

async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T | null> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) {
    console.warn(`[admin] ${fn}: ${error.message}`);
    return null;
  }
  return data as T;
}

export type Result = { ok: boolean; data?: unknown; error?: string; hint?: string };

/** A change: asks for a fresh authenticator code when the database needs one, then repeats it once. */
async function rpcResult(fn: string, args: Record<string, unknown> = {}): Promise<Result> {
  const { data, error } = await withReauth(() => supabase.rpc(fn, args));
  return error ? { ok: false, error: adminErrorMessage(error), hint: error.hint ?? undefined } : { ok: data !== false, data };
}

// ------------------------------------------------------------------ reads

/** null when the statistics function is unavailable (migration 202611260005 not applied). */
export const getStats = (days = 14): Promise<DayStat[] | null> =>
  USE_MOCKS ? get<DayStat[]>(`/api/mock/admin/stats?days=${days}`) : rpc<DayStat[]>("admin_stats", { p_days: days });
export const getOverview = () => (USE_MOCKS ? get<Overview>("/api/mock/admin/overview") : rpc<Overview>("admin_overview"));

export const getCounts = () => (USE_MOCKS ? get<{ pending: number; media: number }>("/api/mock/admin/counts") : rpc<{ pending: number; media: number }>("admin_counts"));
/** null when the list could not be loaded. */
export const getCities = () => (USE_MOCKS ? get<AdminCity[]>("/api/mock/admin/cities") : rpc<AdminCity[]>("admin_cities"));
export const getReviews = () => (USE_MOCKS ? get<AdminReview[]>("/api/mock/admin/reviews") : rpc<AdminReview[]>("admin_reviews", { p_limit: 500 }));

export async function getQueue(status?: string, kind?: string, city?: string, media = false): Promise<Provider[]> {
  if (USE_MOCKS) {
    const q = new URLSearchParams();
    if (city) q.set("city", city);
    if (media) q.set("media", "1");
    if (status) q.set("status", status);
    if (kind) q.set("kind", kind);
    return (await get<Provider[]>(`/api/mock/admin/queue?${q.toString()}`)) ?? [];
  }
  return (await rpc<Provider[]>("admin_queue", { p_status: status ?? null, p_kind: kind ?? null, p_city: city ?? null, p_media: media, p_limit: 2000 })) ?? [];
}

export const getProviderDetail = (id: string) =>
  USE_MOCKS ? get<ProviderDetail>(`/api/mock/admin/providers/${id}`) : rpc<ProviderDetail>("admin_provider_detail", { p_id: id });

export async function getUsers(role?: string, city?: string): Promise<User[]> {
  if (USE_MOCKS) return (await get<User[]>(`/api/mock/admin/users?${new URLSearchParams({ ...(role && { role }), ...(city && { city }) })}`)) ?? [];
  return (await rpc<User[]>("admin_users", { p_role: role ?? null, p_city: city ?? null, p_limit: 2000 })) ?? [];
}

export const getActivity = () => (USE_MOCKS ? get<Activity>("/api/mock/admin/activity") : rpc<Activity>("admin_activity"));
export const getFlags = async (status: "open" | "dismissed" | "confirmed" | null): Promise<FraudFlag[] | null> =>
  USE_MOCKS ? [] : rpc<FraudFlag[]>("admin_fraud_flags", { p_status: status, p_limit: 500 });
export const reviewFlag = (id: string, status: "dismissed" | "confirmed", note: string) =>
  rpcResult("admin_review_flag", { p_id: id, p_status: status, p_note: note });
/** Newest first; pass the time of the last row shown to get the next page. */
export const getAuditLog = async (before?: string | null, action?: string | null): Promise<AuditRow[] | null> =>
  USE_MOCKS ? [] : rpc<AuditRow[]>("admin_audit_log", { p_limit: 200, p_before: before ?? null, p_action: action || null });

/**
 * A verification document, as a PDF stamped with the admin's name (supabase/functions/admin-document).
 * Admins cannot read the private bucket: each view is checked and logged by the database, and
 * the copy exists only in this tab (revoke the address when the viewer closes).
 */
export async function openDocument(providerId: string, doc: Doc): Promise<{ url?: string; error?: string }> {
  if (doc.data_url) return { url: doc.data_url };
  const path = doc.storage_path ?? "";
  if (path.startsWith("data:")) return { url: path };
  if (!path || USE_MOCKS) return { error: "Document indisponible en mode démo." };
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) return { error: "Session expirée, reconnectez-vous." };
    const base = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
    const res = await fetch(`${base}/functions/v1/admin-document`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "", "Content-Type": "application/json" },
      body: JSON.stringify({ provider_id: providerId, doc_id: doc.id }),
    }).catch(() => null);
    if (!res) return { error: "Réseau indisponible." };
    if (res.ok) return { url: URL.createObjectURL(await res.blob()) };
    const err = ((await res.json().catch(() => ({}))) as { error?: string }).error;
    if (err === "reauth_required" && attempt === 0 && (await askForCode())) continue;
    if (res.status === 429) return { error: "Limite de 60 documents par heure atteinte." };
    if (res.status === 403) return { error: "Votre rôle ne permet pas d'ouvrir les pièces d'identité." };
    if (res.status === 415) return { error: "Format non pris en charge : demandez une photo JPEG ou PNG." };
    if (res.status === 404) return { error: "Document introuvable." };
    return { error: "Impossible d'ouvrir le document." };
  }
  return { error: "Code d'authentification requis." };
}

export async function getPricing(): Promise<PricingRule[]> {
  if (USE_MOCKS) return [];
  const { data } = await supabase.from("pricing_rules").select("vehicle_type, base_fare, per_km, per_min, min_fare, night_multiplier");
  return ((data ?? []) as PricingRule[]).map((r) => ({ ...r, night_multiplier: Number(r.night_multiplier ?? 1) }));
}

/** What a rule would charge, computed by the same engine as every customer price (no copy of the formula here). */
export async function farePreview(rule: PricingRule, km: number, minutes: number, night: boolean): Promise<FarePreview | null> {
  const r = { base_fare: rule.base_fare, per_km: rule.per_km, per_min: rule.per_min, min_fare: rule.min_fare, night_multiplier: rule.night_multiplier };
  if (USE_MOCKS) {
    const res = await send("/api/mock/admin/fare-preview", "POST", { rule: r, km, minutes, night });
    return res.ok ? (res.data as FarePreview) : null;
  }
  return rpc<FarePreview>("admin_fare_preview", { p_rule: r, p_km: km, p_minutes: minutes, p_night: night }).catch(() => null);
}

// ------------------------------------------------------------------ writes

export async function decide(id: string, decision: Decision, reason: string | null) {
  return USE_MOCKS
    ? send(`/api/mock/admin/providers/${id}/decision`, "POST", { decision, reason })
    : rpcResult("admin_decide", { p_id: id, p_decision: decision, p_reason: reason });
}

/** Create (and optionally approve) a rider or service provider from the admin console. */
export async function createProvider(kind: Kind, data: Record<string, unknown>, approve: boolean) {
  if (USE_MOCKS) return send("/api/mock/admin/providers", "POST", { kind, data, approve });
  return rpcResult("admin_create_provider", { p_kind: kind, p_data: data, p_approve: approve });
}

export async function updateProvider(id: string, data: Record<string, unknown>) {
  if (USE_MOCKS) return send(`/api/mock/admin/providers/${id}`, "PATCH", { data });
  return rpcResult("admin_update_provider", { p_id: id, p_data: data });
}

export async function saveCity(c: Pick<AdminCity, "name" | "region" | "lat" | "lng" | "radius_km" | "tier" | "is_active">) {
  if (USE_MOCKS) return send("/api/mock/admin/cities", "POST", c);
  return rpcResult("admin_save_city", { p_name: c.name, p_region: c.region, p_lat: c.lat, p_lng: c.lng, p_radius_km: c.radius_km, p_tier: c.tier, p_active: c.is_active });
}

export async function hideReview(id: string, hidden: boolean, reason: string | null) {
  if (USE_MOCKS) return send("/api/mock/admin/reviews", "POST", { id, hidden, reason });
  return rpcResult("admin_hide_review", { p_id: id, p_hidden: hidden, p_reason: reason });
}

// ------------------------------------------------------------------ photos

const MEDIA_PATH = /^[0-9a-f-]{36}\/[a-z0-9-]{3,80}\.(jpg|png|webp)$/;

/** Address of a photo in our storage (never another website). */
export function mediaUrl(path: string | null | undefined, thumb = false): string | null {
  if (!path) return null;
  if (path.startsWith("data:image/")) return path; // demo mode
  if (!MEDIA_PATH.test(path)) return null;
  const file = thumb ? path.replace(/\.(\w+)$/, "-thumb.$1") : path;
  return supabase.storage.from("public-media").getPublicUrl(file).data.publicUrl;
}

/** Compresses (which also removes the GPS position hidden in photos) and uploads a photo. */
export async function uploadPhoto(kind: string, file: File): Promise<{ path?: string; error?: string }> {
  try {
    if (USE_MOCKS) return { path: (await compress(file, 900, 90 * 1024)).dataUrl };
    const { data } = await supabase.auth.getUser();
    if (!data.user) return { error: "Session expirée, reconnectez-vous." };
    const base = `${data.user.id}/${kind}-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
    for (const [path, dim, max] of [[`${base}-thumb.jpg`, 480, 45 * 1024], [`${base}.jpg`, 1600, 320 * 1024]] as const) {
      const { blob } = await compress(file, dim, max);
      const { error } = await supabase.storage.from("public-media").upload(path, blob, { contentType: "image/jpeg", cacheControl: "31536000" });
      if (error) return { error: error.message };
    }
    return { path: `${base}.jpg` };
  } catch {
    return { error: "photo illisible, essayez une autre image." };
  }
}

export async function setMedia(id: string, photo: string | null, photos: string[]) {
  if (USE_MOCKS) return send(`/api/mock/admin/providers/${id}/media`, "PUT", { photo, photos });
  return rpcResult("admin_set_media", { p_id: id, p_photo: photo, p_photos: photos });
}

export async function reviewMedia(id: string, approve: boolean, reason: string | null) {
  if (USE_MOCKS) return send(`/api/mock/admin/providers/${id}/media`, "POST", { approve, reason });
  return rpcResult("admin_review_media", { p_id: id, p_approve: approve, p_reason: reason });
}

/** Show or hide profiles without an account. `data` is the number of profiles that changed. */
export async function setVisibility(ids: string[], visible: boolean): Promise<Result & { pending?: boolean; changed?: number }> {
  if (USE_MOCKS) return send("/api/mock/admin/providers/visibility", "POST", { ids, visible });
  const r = await rpcResult("admin_set_visibility", { p_ids: ids, p_visible: visible });
  const d = (r.data ?? {}) as { status?: string; changed?: number };
  return { ...r, pending: d.status === "pending", changed: d.changed ?? 0 };
}

export async function blockUser(userId: string, blocked: boolean, reason: string) {
  if (USE_MOCKS) return { ok: false, error: "Disponible uniquement avec Supabase" };
  return rpcResult("admin_block_user", { p_user: userId, p_blocked: blocked, p_reason: reason });
}

export async function cancelTrip(id: string, reason: string) {
  if (USE_MOCKS) return { ok: false, error: "Disponible uniquement avec Supabase" };
  return rpcResult("admin_cancel_trip", { p_id: id, p_reason: reason });
}

export async function setPricing(r: PricingRule) {
  if (USE_MOCKS) return { ok: false, error: "Disponible uniquement avec Supabase" };
  return rpcResult("admin_set_pricing", {
    p_vtype: r.vehicle_type,
    p_base: r.base_fare,
    p_per_km: r.per_km,
    p_per_min: r.per_min,
    p_min: r.min_fare,
    p_night: r.night_multiplier,
  });
}

export async function getAISettings(): Promise<AISettings | null> {
  if (USE_MOCKS) return get<AISettings>("/api/mock/admin/ai");
  const data = await rpc<AISettings | null>("admin_ai_settings");
  return data ?? { enabled: true, model: "claude-sonnet-5-5", system_prompt: "" };
}

export async function updateAISettings(patch: Partial<AISettings>): Promise<AISettings | null> {
  if (USE_MOCKS) {
    const r = await send("/api/mock/admin/ai", "PUT", patch);
    return r.ok ? (r.data as AISettings) : null;
  }
  const r = await rpcResult("admin_set_ai", { p_enabled: patch.enabled ?? true, p_model: patch.model ?? "", p_system_prompt: patch.system_prompt ?? "" });
  return r.ok ? (r.data as AISettings) : null;
}

// ------------------------------------------------------------------ admins, approvals, finance (Phase 8)

export type AdminAccount = {
  user_id: string;
  name: string | null;
  email: string | null;
  admin_role: "support" | "verifier" | "finance" | "super_admin" | null;
  is_blocked: boolean;
  authenticators: number;
  last_sign_in_at: string | null;
  is_me: boolean;
};
export type AdminInvite = { id: string; email: string; admin_role: string; created_at: string; expires_at: string };
export const getAdmins = () => rpc<{ admins: AdminAccount[]; invites: AdminInvite[] }>("admin_list_admins");
export const inviteAdmin = (email: string, role: string) => rpcResult("admin_invite", { p_email: email, p_role: role });
export const revokeInvite = (id: string) => rpcResult("admin_revoke_invite", { p_id: id });
/** role null = no longer an admin. */
export const setAdminRole = (userId: string, role: string | null, reason: string) =>
  rpcResult("admin_set_admin_role", { p_user: userId, p_role: role, p_reason: reason });
export const resetAdminMfa = (userId: string, reason: string) => rpcResult("admin_reset_mfa_for", { p_user: userId, p_reason: reason });
/** After signing in with an invited address: joins the console with the invited role (false = no invitation). */
export async function acceptInvite(): Promise<boolean> {
  const { data, error } = await supabase.rpc("admin_accept_invite");
  return !error && data === true;
}

export type Approval = {
  id: string;
  kind: "finance_adjust" | "set_visibility";
  payload: Record<string, unknown>;
  reason: string | null;
  status: "pending" | "approved" | "rejected" | "expired";
  requested_by: string;
  requested_by_name: string | null;
  decided_by_name: string | null;
  decided_at: string | null;
  note: string | null;
  created_at: string;
  expires_at: string;
  provider_name: string | null;
  mine: boolean;
};
export const getApprovals = (status: string | null) => (USE_MOCKS ? Promise.resolve([] as Approval[]) : rpc<Approval[]>("admin_approvals", { p_status: status }));
export const decideApproval = (id: string, approve: boolean, note: string | null) =>
  rpcResult("admin_decide_approval", { p_id: id, p_approve: approve, p_note: note });

export type Finance = {
  settings: { commission_pct: number; debt_limit_xaf: number; approval_over_xaf: number; updated_at: string | null };
  reconcile: { entries: number; total_xaf: number; unbalanced_tx: number };
  last_check: { checked_at: string; ok: boolean; total_xaf: number; unbalanced_tx: number } | null;
  balances: { provider_id: string; name: string; balance_xaf: number }[];
};
export const getFinance = () => (USE_MOCKS ? Promise.resolve(null) : rpc<Finance>("admin_finance"));
/** status "pending" = above the threshold, waiting for a second admin. */
export const financeAdjust = (providerId: string, amount: number, kind: "correction" | "payment", reason: string) =>
  rpcResult("finance_adjust", { p_provider: providerId, p_amount: amount, p_kind: kind, p_reason: reason });
export const setFinanceSettings = (pct: number, limit: number, approvalOver: number) =>
  rpcResult("admin_set_finance", { p_commission_pct: pct, p_debt_limit_xaf: limit, p_approval_over_xaf: approvalOver });

// ------------------------------------------------------------------ Phase 8 tools (migration 0026)

export type Live = {
  at: string;
  online_riders: number;
  open_requests: number;
  active_trips: number;
  requests_24h: number;
  unanswered_24h: number;
  unanswered_rate_24h: number | null;
  avg_wait_s_24h: number | null;
  revenue_today_xaf: number;
  completed_today: number;
  pending_verifications: number;
  open_flags: number;
  pending_approvals: number;
  open_incidents?: number;
  open_sos?: number;
};
export const getLive = () => rpc<Live>("admin_live").catch(() => null);

export type PriceVersion = PricingRule & {
  id: string;
  effective_from: string;
  note: string | null;
  undo_of: string | null;
  created_at: string;
  created_by_name: string | null;
  cancelled_at: string | null;
};
export type PriceBook = { vehicle_type: string; current: PricingRule; current_id: string | null; versions: PriceVersion[] };

export async function getPriceBook(): Promise<PriceBook[] | null> {
  if (USE_MOCKS) return null;
  const rows = await rpc<PriceBook[]>("admin_pricing").catch(() => null);
  return rows?.map((b) => ({
    ...b,
    current: { ...b.current, vehicle_type: b.vehicle_type, night_multiplier: Number(b.current.night_multiplier ?? 1) },
    versions: b.versions.map((v) => ({ ...v, vehicle_type: b.vehicle_type, night_multiplier: Number(v.night_multiplier) })),
  })) ?? null;
}

/** A price change now (from = null) or at a later date. */
export async function schedulePricing(r: PricingRule, from: string | null, note: string) {
  if (USE_MOCKS) return { ok: false, error: "Disponible uniquement avec Supabase" } as Result;
  return rpcResult("admin_schedule_pricing", {
    p_vtype: r.vehicle_type,
    p_base: r.base_fare,
    p_per_km: r.per_km,
    p_per_min: r.per_min,
    p_min: r.min_fare,
    p_night: r.night_multiplier,
    p_from: from,
    p_note: note || null,
  });
}

export const undoPricing = (id: string, reason: string) => rpcResult("admin_undo_pricing", { p_version: id, p_reason: reason });

export type AppFlag = { key: "maintenance" | "rides" | "rentals" | "parcels"; enabled: boolean; payload: { message_fr?: string; message_en?: string }; updated_at: string; updated_by_name: string | null };
export const getAppFlags = () => rpc<AppFlag[]>("admin_flags").catch(() => null);
export const setAppFlag = (key: AppFlag["key"], enabled: boolean, payload: AppFlag["payload"] | null, reason: string) =>
  rpcResult("admin_set_flag", { p_key: key, p_enabled: enabled, p_payload: payload, p_reason: reason });

export type Retention = { rule: { rejected_days: number; account_deleted_days: number }; due: number; purged_30d: number; kept: number };
export const getRetention = () => rpc<Retention>("admin_retention").catch(() => null);

// ------------------------------------------------------------------ verification tools (migration 0027)

export const checkDocument = (docId: string, number: string, expiresOn: string | null) =>
  rpcResult("admin_check_document", { p_doc: docId, p_number: number.trim() || null, p_expires_on: expiresOn || null });

export type Duplicate = { kind: "plate" | "phone" | "registration" | "document"; value: string; provider_id: string; name: string; status: string; city: string };
export const getDuplicates = (providerId: string) => rpc<Duplicate[]>("admin_duplicates", { p_provider: providerId }).catch(() => null);

export type ExpiringDoc = { document: string; doc_type: string; expires_on: string; expired: boolean; provider_id: string; name: string; status: string; phone: string | null; city: string };
export const getExpiringDocuments = (days = 30) => rpc<ExpiringDoc[]>("admin_expiring_documents", { p_days: days }).catch(() => null);

export type OutboxSms = { id: string; kind: string; status: "pending" | "sending" | "sent" | "failed" | "skipped"; body: string; phone: string; created_at: string; sent_at: string | null; error: string | null };
export const getSmsOutbox = (providerId: string) => rpc<OutboxSms[]>("admin_sms_outbox", { p_provider: providerId }).catch(() => null);

// ------------------------------------------------------------------ incidents and SOS (0028)

export type IncidentKind = "sos" | "dispute" | "safety" | "lost_item" | "accident" | "other";
export type IncidentStatus = "open" | "in_progress" | "resolved" | "closed";
export type Incident = {
  id: string;
  kind: IncidentKind;
  status: IncidentStatus;
  priority: "normal" | "high" | "urgent";
  description: string | null;
  reporter_side: "customer" | "provider" | null;
  reporter_name: string | null;
  reporter_phone: string | null;
  booking_id: string | null;
  provider_id: string | null;
  provider_name: string | null;
  assigned_to_name: string | null;
  assigned_to_me: boolean | null;
  resolution: string | null;
  lat: number | null;
  lng: number | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
};
export type IncidentDetail = Incident & {
  booking: {
    id: string;
    status: string;
    vehicle_type: string | null;
    pickup: string | null;
    dropoff: string | null;
    fare_xaf: number | null;
    created_at: string;
    passenger_name: string | null;
    passenger_phone: string | null;
    provider_phone: string | null;
  } | null;
  notes: { id: string; body: string; at: string; author: string | null }[];
  others: { id: string; kind: IncidentKind; status: IncidentStatus; created_at: string }[];
};
export type Alerts = { sos_open: number; sos_latest_at: string | null; incidents_open: number };

/** status: "active" (open and in progress), "all", or one status. */
export const getIncidents = (status: "active" | "all" | IncidentStatus = "active") =>
  rpc<Incident[]>("admin_incidents", { p_status: status });
export const getIncident = (id: string) => rpc<IncidentDetail | null>("admin_incident", { p_id: id });
export const getAlerts = () => rpc<Alerts>("admin_alerts");
export const updateIncident = (
  id: string,
  change: { status?: IncidentStatus; take?: boolean; note?: string; resolution?: string },
) =>
  rpcResult("admin_update_incident", {
    p_id: id,
    p_status: change.status ?? null,
    p_take: change.take ?? false,
    p_note: change.note ?? null,
    p_resolution: change.resolution ?? null,
  });

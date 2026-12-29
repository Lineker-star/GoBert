// Sends GoBert push notifications (Web Push). Called only by the database (push_send()).
//
// The caller proves itself with a token that push_targets() compares to the one in the
// database Vault, so a request from anyone else gets nothing and sends nothing. Messages are
// encrypted for each phone and never contain customer names, phone numbers or addresses.
//
// Secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY (docs/GO_LIVE.md)
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

type Lang = "fr" | "en";
type Sub = { endpoint: string; p256dh: string; auth: string; lang: string; distance_m?: number; direct?: boolean };
type Targets = { kind: string; id: string; fare?: number; reopens?: boolean; subs: Sub[] } | null;

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// [French, English, page]. The details stay inside the app.
const TEXTS: Record<string, [string, string, string]> = {
  provider_approved: ["Votre compte est validé !", "Your account is approved!", "/dashboard"],
  provider_rejected: ["Réponse à votre dossier", "Answer to your application", "/dashboard"],
  provider_changes_requested: ["Votre dossier doit être modifié", "Your application needs changes", "/dashboard"],
  provider_suspended: ["Information sur votre compte", "Information about your account", "/dashboard"],
  booking_accepted: ["Votre rider arrive", "Your rider is on the way", "/trips?tab=rides"],
  rider_available: ["Un rider est disponible près de vous", "A rider is available near you", ""],
  rental_requested: ["Nouvelle demande de location", "New rental request", "/dashboard"],
  rental_confirmed: ["Location confirmée", "Rental confirmed", "/trips?tab=rentals"],
  rental_declined: ["Demande de location refusée", "Rental request declined", "/trips?tab=rentals"],
  parcel_accepted: ["Un livreur s'occupe de votre colis", "A courier is taking your parcel", "/trips?tab=parcels"],
  parcel_delivered: ["Colis livré", "Parcel delivered", "/trips?tab=parcels"],
  parcel_code_locked: ["Code de livraison bloqué", "Delivery code locked", "/trips?tab=parcels"],
  rate_request: ["Comment s'est passé votre service ?", "How was your service?", "/dashboard"],
  review_received: ["Vous avez reçu un avis", "You received a review", "/dashboard"],
  media_approved: ["Vos photos sont validées", "Your photos are approved", "/dashboard"],
  media_rejected: ["Vos photos n'ont pas été acceptées", "Your photos were not accepted", "/dashboard"],
};

function message(t: NonNullable<Targets>, s: Sub) {
  const lang: Lang = s.lang === "en" ? "en" : "fr";
  const fr = lang === "fr";
  if (t.kind === "trip") {
    const km = ((s.distance_m ?? 0) / 1000).toFixed(1).replace(".", fr ? "," : ".");
    return {
      title: s.direct ? (fr ? "Un client vous demande !" : "A customer is asking for you!") : fr ? "Nouvelle course" : "New trip",
      body: `${t.fare ?? 0} FCFA · ${fr ? `départ à ${km} km` : `pickup ${km} km away`}`,
      url: `/${lang}/dashboard`,
      tag: `trip-${t.id}`,
      kind: "trip",
    };
  }
  const [a, b, page] = TEXTS[t.kind];
  return { title: "GoBert", body: fr ? a : b, url: `/${lang}${page}`, tag: `n-${t.id}`, kind: "notification" };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return reply(405, { error: "method not allowed" });
  const token = req.headers.get("x-push-token") ?? "";
  if (!/^[0-9a-f]{64}$/.test(token)) return reply(401, { error: "unauthorized" });
  const { kind, id } = await req.json().catch(() => ({}));
  if ((kind !== "trip" && kind !== "notification") || !UUID.test(String(id))) return reply(400, { error: "bad request" });

  const pub = Deno.env.get("VAPID_PUBLIC_KEY");
  const priv = Deno.env.get("VAPID_PRIVATE_KEY");
  if (!pub || !priv) return reply(500, { error: "push is not configured" });
  webpush.setVapidDetails("https://gobert.online", pub, priv);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  const seen = new Set<string>();
  const send = async (): Promise<{ status: number; sent: number; failed: number; again: boolean }> => {
    const { data, error } = await db.rpc("push_targets", { p_token: token, p_kind: kind, p_id: id });
    if (error) return { status: error.code === "42501" ? 401 : 500, sent: 0, failed: 0, again: false };
    const t = data as Targets;
    if (!t || (t.kind !== "trip" && !TEXTS[t.kind])) return { status: 200, sent: 0, failed: 0, again: false };
    const gone: string[] = [];
    const subs = t.subs.filter((s) => !seen.has(s.endpoint));
    const results = await Promise.allSettled(
      subs.map((s) => {
        seen.add(s.endpoint);
        return webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(message(t, s)), {
          TTL: t.kind === "trip" ? 90 : 86_400, // a trip request is useless after two minutes
          urgency: t.kind === "trip" ? "high" : "normal",
          timeout: 8000,
        });
      }),
    );
    results.forEach((r, i) => {
      if (r.status === "rejected" && [404, 410].includes((r.reason as { statusCode?: number })?.statusCode ?? 0)) gone.push(subs[i].endpoint);
    });
    if (gone.length) await db.rpc("push_gone", { p_token: token, p_endpoints: gone });
    const sent = results.filter((r) => r.status === "fulfilled").length;
    return { status: 200, sent, failed: results.length - sent, again: !!t.reopens };
  };

  const first = await send();
  if (first.status !== 200) return reply(first.status, { error: first.status === 401 ? "unauthorized" : "lookup failed" });
  // The chosen rider has 45 seconds; after that, tell the other nearby riders.
  if (first.again) {
    const later = new Promise((r) => setTimeout(r, 46_000)).then(send).catch(() => undefined);
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(later);
  }
  return reply(200, { sent: first.sent, failed: first.failed });
});

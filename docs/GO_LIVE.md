# GoBert — going live on Supabase

## Status (26 Nov 2026)

- [x] Migrations 202611250001–0004 applied to project `dpziqhptuvjqbikrvcju` (one transaction); 30 seed providers backfilled.
- [x] Security checks run; mutable search_path fixed (0003). Remaining by design: public read RPCs callable by guests, deny-all tables written only via functions, extensions (postgis, pg_trgm, vector) in `public`.
- [x] Auth pushed with `supabase config push`: anonymous sign-ins, phone sign-up, 8-char letters+digits passwords, 60 s SMS throttle, /auth redirect URLs. Email confirmation and TOTP were already on.
- [x] Both apps on the live database (`NEXT_PUBLIC_USE_MOCKS=false`); admin served only under the secret `ADMIN_BASE_PATH` in apps/admin/.env.local.
- [x] `supabase/checks/e2e_rollback.sql`: 41/41 checks on the live DB (always rolls back). `apps/web/scripts/shoot-live.mjs`: 14/14 live UI checks.
- [ ] SMS: free Android gateway hook deployed (`send-sms-hook`); needs SMSGATE_USERNAME / SMSGATE_PASSWORD / SEND_SMS_HOOK_SECRET secrets + Auth Hooks → Send SMS.
- [x] Cloudflare Turnstile in both apps (site key in Vercel env). [ ] Final switch: Supabase → Attack Protection → CAPTCHA → Turnstile secret key.
- [x] Custom SMTP (Brevo, noreply@gobert.online) and GoBert-branded auth emails.
- [ ] Custom SMTP for email (built-in Supabase email is rate-limited and meant for testing).
- [x] First admin account: the owner account (role admin; 2FA is set up on first admin login).
- [x] `202611260005_admin_stats.sql` applied (fixed a date generate_series bug; checked: refused without 2FA, 14 days returned with 2FA).
- [x] Deployed on Vercel: web <https://gobert-lyart.vercel.app>, admin on `gobert-ops.vercel.app` under the secret path (12/12 live checks).
- [x] Supabase Site URL / redirect URLs point to https://gobert-lyart.vercel.app (config.toml matches the project: no differences).

The app runs on the in-memory demo backend while `NEXT_PUBLIC_USE_MOCKS=true`.
These steps switch it to the real Supabase project (`dpziqhptuvjqbikrvcju`).

## 1. Apply the database migration

Apply `supabase/migrations/202611250001_account_types_verification.sql`
(either via the Supabase connector once it is linked to the account that owns
the project, or `supabase db push` with the CLI).

It adds the three account types, admin-gated verification, guest booking,
rentals, parcels, notifications, the admin API, private document storage, and
fixes two privilege-escalation holes in the original policies
(self-promotion to `admin`, and providers approving themselves).

## 2. Supabase dashboard → Authentication

| Setting | Value | Why |
|---|---|---|
| Anonymous sign-ins | **On** | Guests book rides without an account |
| Email provider | On, "Confirm email" on | Email + password and magic link |
| Phone provider | **On**, SMS provider credentials (Twilio / Vonage / MessageBird) | SMS code and phone + password |
| Multi-factor (TOTP) | On (default) | Mandatory for admins |
| Site URL / Redirect URLs | `https://<your-domain>/fr/auth`, `/en/auth` | Magic links and password reset |
| CAPTCHA (recommended) | hCaptcha or Turnstile | Blocks bot sign-ups and SMS pumping |
| Rate limits | Keep defaults or lower SMS per hour | Cost and abuse protection |

## 3. Create the first administrator

1. Create a normal account with **email + password** in the web app.
2. In the SQL editor (runs as `postgres`, which the user-facing API can never do):
   ```sql
   update profiles set role = 'admin'
   where user_id = (select id from auth.users where email = 'you@example.cm');
   ```
3. Open the admin console at its secret URL, sign in, scan the QR code with an
   authenticator app. Admin powers only work after this 2FA step.

### Lost authenticator app (reset an admin's 2FA)

Self-service, on the admin login page: after the password, click
**"Application perdue ou nouveau téléphone ? Afficher un nouveau QR code"**. A one-time code is
emailed to the admin address; entering it removes the old authenticator
(`admin_reset_own_mfa()`, migration 0006, only within 15 min of an email-code sign-in and only
for role admin; audited) and shows a fresh QR code.

Manual fallback in the SQL editor:

```sql
delete from auth.mfa_factors
where user_id = (select id from auth.users where email = 'admin@example.cm');
```

## 4. Environment variables

**apps/web**: `NEXT_PUBLIC_USE_MOCKS=false`, `NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_ANON_KEY`, optionally `NEXT_PUBLIC_OSRM_URL` (own routing
server — the public demo server is for light use only).

**apps/admin**: same Supabase URL/key, `NEXT_PUBLIC_USE_MOCKS=false`,
`ADMIN_BASE_PATH=/<random-slug-of-12+-chars>` (required for production builds —
this is the secret URL), optionally `ADMIN_ALLOWED_IPS` (office IPs / CIDR).
Host the admin on its own subdomain.

No service-role key is used by either app.

## 5. Optional

- Enable the `pg_cron` extension: unanswered trip requests then expire every minute
  (they are also expired lazily whenever a trip is read).
- Real Mobile Money collection (MTN MoMo / Orange Money) still requires an
  aggregator account; today the method is recorded and paid to the rider directly.

## Showing and hiding profiles

The 30 sample profiles from `supabase/seed.sql` (invented ratings and phone numbers) are hidden
from customers. To show or hide them: admin console, **Vérifications**, panel **Profils de
démonstration** (all at once), or the **Afficher / Masquer** button of each profile.

- Only profiles without an account have this button. People with an account are suspended instead.
- Showing a profile never approves it. Hiding keeps its approval.
- Enforced by the database (`provider_is_shown`, `admin_set_visibility`, migration 0008), only for
  an admin signed in with 2FA. Every change is in the audit log.

## Cities (1 Dec 2026)

- 95 towns in the 10 regions are active. The list lives in the `cities` table; the app keeps a
  built-in copy (`apps/web/lib/cities-data.ts`) only for phones that are offline.
- **Admin console → Villes**: add a town, correct it, or pause it. Changes apply at once, without
  a new release. A paused town can no longer be chosen, and its providers stay listed under
  "Toutes les villes".
- The GPS position is matched to the nearest town *relative to its size* (distance ÷ radius, at
  most 60 km), by `nearest_city()` in the database and `nearestCity()` in the app.
- A manual choice lasts for the visit. Otherwise the order is: GPS, the account's main town, Bertoua.
- Town coordinates: © OpenStreetMap contributors, ODbL.

## Photos

- Riders and service providers must add a profile photo (or logo) and at least one photo of their
  vehicle or service (8 at most) before they can apply. Rental vehicles can have their own photo.
- Files go to the public `public-media` bucket, in a folder named after the uploader. Images are
  redrawn on the phone first, which removes the GPS position hidden in them, and a small
  `-thumb` copy is uploaded for lists. The database stores only paths, and checks that each file
  exists and belongs to that person: links to other websites are refused.
- When an **approved** provider changes photos, customers keep seeing the old ones until an admin
  accepts the new ones (**Vérifications → Photos à valider**). Photos of individual rental
  vehicles are published at once. Admins can add or remove profile and gallery photos on the
  provider's page.
- Identity documents stay in the private `provider-docs` bucket.

## Reviews

- Each finished trip, rental or delivery can be rated once, by its customer, with a real account.
  The review can be changed for 30 days. People cannot rate their own services.
- Anyone can read them. Authors appear as "Awa N."; phone numbers, e-mails and links are masked.
- **Admin console → Avis des clients**: hide abusive reviews (a reason is required and audited).
  The average is always recalculated from the visible reviews.

## Security rules added on 1 Dec 2026

| Risk | Rule (enforced by the database) |
| --- | --- |
| A modified app lowers the fare | The road distance sent by the phone must be between the straight line and 4 times it (plus 3 km) |
| Fake trips and ratings | Nobody can accept their own trip or parcel, rent their own vehicle, or rate themselves |
| Riders taking unsuitable trips | Vehicle type, distance (8 to 25 km), one trip at a time |
| Following riders | The public sees positions rounded to about 100 m; only the customer of an active trip sees the exact one |
| Company data | Tax and registration numbers are visible only to the owner and admins |
| Parcel contacts | Phone numbers are hidden until a courier accepts; only couriers of the same town or within 20 km see the job |
| Guessing the delivery code | Secure random codes; locked after 5 wrong codes until the sender creates a new one |
| Double bookings | A vehicle cannot be confirmed twice for the same dates |
| Flooding | Hourly limits per account or guest: 20 trips, 15 parcels, 10 rentals, 30 reviews, 20 photo changes |
| Lost history | Removing a vehicle or editing a fleet never deletes past rentals |

## Growing to thousands of users

Ready now: searches, filters and pages run in the database with indexes, the map only loads the 80
nearest riders, lists are capped, and screens stop refreshing in the background (riders' trip
requests excepted).

Before real growth:
1. **Map services.** The public OpenStreetMap, Photon, Nominatim and OSRM servers forbid or limit
   heavy use and may block the app. Use a paid or self-hosted service and set the
   `NEXT_PUBLIC_TILE_URL`, `NEXT_PUBLIC_PHOTON_URL`, `NEXT_PUBLIC_NOMINATIM_URL` and
   `NEXT_PUBLIC_OSRM_URL` variables in Vercel, then redeploy.
2. **Plans.** Move Supabase and Vercel to paid plans, and watch database load and storage traffic.
   Riders who turn on push notifications ask for new trips every 5 seconds with the app open and
   every 15 seconds in the background (3 seconds without push).
3. **Load test** the whole service (network and many users at once) before a big launch.
   Database only, 1 Dec 2026, one call at a time, with 5,000 riders and 20,000 trips inserted
   and rolled back: town search 33 ms, all towns 95 ms, nearby riders 118 ms, towns list 69 ms,
   a rider's request check 0.5 ms.

## Push notifications

Booking or notification → database trigger → `pg_net` → `push-dispatch` Edge Function → phone.

- **In the app**: providers get a button on their dashboard; everyone has a switch in their
  profile. Signing out turns it off on that phone. iPhones need GoBert on the home screen first.
- **Trips** go to the 20 nearest eligible riders, with the same rules as in the app. A rider
  chosen by the customer is told first; the others after 45 seconds, or as soon as they decline.
- Riders still count as available only if the app contacted the server in the last 10 minutes,
  so push does not keep a closed app online.
- **Privacy**: messages are encrypted and contain no names, phone numbers or addresses.
- **Security**: `push-dispatch` has no JWT check. It sends nothing without the token that the
  database created in its Vault (`push_dispatch_secret`). Only the push services of Google,
  Mozilla, Apple and Microsoft are accepted as destinations.
- A push problem never blocks a booking.

Set up on the live project. For a new project: apply migration 0011, deploy
`push-dispatch` (`--no-verify-jwt`), set the `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` secrets,
put the same public key in `apps/web/lib/push-key.ts`, and store the function's address with the
command at the top of the migration. **Changing the keys later disconnects every phone.**

To check: `select status_code, content, error_msg from net._http_response order by created desc limit 5;`
(kept for about 6 hours).

## SMS sign-in codes

On 1 Dec 2026 `SEND_SMS_HOOK_SECRET` was missing from the Edge Function, so every SMS code
failed. A new secret was set on both sides (Auth hook and function), and signed test requests are
accepted. To change it, always update both sides together. The Android phone running SMS Gateway
must be on, online and have SMS credit.

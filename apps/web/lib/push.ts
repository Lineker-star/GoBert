// Push notifications on this phone. The subscription belongs to whoever is signed in.
import { supabase } from "./supabase";
import { PUSH_PUBLIC_KEY } from "./push-key";

const MOCKS = process.env.NEXT_PUBLIC_USE_MOCKS === "true";

/** off: can be turned on · denied: blocked in the phone's settings · install: iPhone, after adding to the home screen */
export type PushState = "unsupported" | "install" | "denied" | "off" | "on";

let active = false;
/** True when this phone receives push notifications (the app can then check the server less often). */
export const pushActive = () => active;

const supported = () => !MOCKS && !!PUSH_PUBLIC_KEY && typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

async function current(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

async function save(sub: PushSubscription): Promise<boolean> {
  const { endpoint, keys } = sub.toJSON();
  const { data, error } = await supabase.rpc("save_push_subscription", { p_endpoint: endpoint, p_p256dh: keys?.p256dh, p_auth: keys?.auth });
  return !error && data === true;
}

/** Current state. When already on, also links this phone to the account signed in now. */
export async function syncPush(): Promise<PushState> {
  active = false;
  if (!supported()) {
    const iphone = !MOCKS && typeof navigator !== "undefined" && /iPhone|iPad|iPod/.test(navigator.userAgent);
    return iphone && !matchMedia("(display-mode: standalone)").matches ? "install" : "unsupported";
  }
  if (Notification.permission === "denied") return "denied";
  const sub = await current().catch(() => null);
  if (!sub || Notification.permission !== "granted") return "off";
  active = await save(sub).catch(() => false);
  return active ? "on" : "off";
}

/** Must be called from a tap: browsers refuse to ask for permission otherwise. */
export async function enablePush(): Promise<PushState> {
  if (!supported()) return "unsupported";
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? "denied" : "off";
  const reg = await navigator.serviceWorker.ready;
  const create = () => reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(PUSH_PUBLIC_KEY) });
  let sub: PushSubscription;
  try {
    sub = await create();
  } catch (e) {
    // Subscribed earlier with another server key: start again.
    const old = await reg.pushManager.getSubscription();
    if (!old) throw e;
    await old.unsubscribe();
    sub = await create();
  }
  if (!(await save(sub))) throw new Error("push_not_saved");
  active = true;
  return "on";
}

/** Also called at sign-out, so the next person on this phone never gets these notifications. */
export async function disablePush(): Promise<void> {
  active = false;
  if (!supported()) return;
  const sub = await current();
  if (!sub) return;
  // Stop the phone first: even if the server cannot be reached, nothing can arrive any more.
  await sub.unsubscribe().catch(() => false);
  await supabase.rpc("remove_push_subscription", { p_endpoint: sub.endpoint });
}

function toBytes(key: string): Uint8Array<ArrayBuffer> {
  const raw = atob((key + "=".repeat((4 - (key.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

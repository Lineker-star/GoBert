// Profile, vehicle and service photos. The database stores a path in the public-media bucket
// ("<user id>/<name>.jpg"); each photo has a small "-thumb" copy so lists stay light on mobile data.
const BASE = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
const PATH = /^[0-9a-f-]{36}\/[a-z0-9-]{3,80}\.(jpg|png|webp)$/;

export const MAX_PHOTOS = 8;

/** Address of a photo, or null when the value is not one of ours (never loads other websites). */
export function mediaUrl(path: string | null | undefined, size: "thumb" | "full" = "full"): string | null {
  if (!path) return null;
  if (path.startsWith("data:image/")) return path; // demo mode
  if (process.env.NEXT_PUBLIC_USE_MOCKS === "true" && path.startsWith("https://i.pravatar.cc/")) return path;
  if (!PATH.test(path) || !BASE) return null;
  return `${BASE}/storage/v1/object/public/public-media/${size === "thumb" ? path.replace(/\.(\w+)$/, "-thumb.$1") : path}`;
}

/** File names for a new photo: the photo itself and its thumbnail. */
export function newMediaPaths(userId: string, kind: string): { full: string; thumb: string } {
  const base = `${userId}/${kind}-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
  return { full: `${base}.jpg`, thumb: `${base}-thumb.jpg` };
}

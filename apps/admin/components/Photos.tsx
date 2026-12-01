"use client";
import { useEffect, useState } from "react";
import { Camera, Check, ImagePlus, Loader2, X } from "lucide-react";
import { mediaUrl, reviewMedia, setMedia, uploadPhoto, type Provider } from "@/lib/admin-api";
import { Card, Initials, cx } from "./ui";

const MAX_PHOTOS = 8;

/** A stored photo: thumbnail, then full size, then `fallback`. */
export function Photo({ path, full, className, alt = "", fallback = null }: { path: string | null | undefined; full?: boolean; className?: string; alt?: string; fallback?: React.ReactNode }) {
  const big = mediaUrl(path);
  const first = full ? big : mediaUrl(path, true);
  const [src, setSrc] = useState(first);
  useEffect(() => setSrc(first), [first]);
  if (!src) return <>{fallback}</>;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} loading="lazy" className={className} onError={() => setSrc(src !== big ? big : null)} />
  );
}

export function ProviderAvatar({ provider: p, size = 36 }: { provider: Provider; size?: number }) {
  return (
    <span className="inline-flex shrink-0 overflow-hidden rounded-full" style={{ width: size, height: size }}>
      <Photo path={p.photo} className="h-full w-full object-cover" fallback={<Initials name={p.display_name} size={size} dark={p.kind === "business"} />} />
    </span>
  );
}

/** Profile photo and gallery of a provider: approve new photos, add or remove photos. */
export function PhotosCard({ provider: p, onDone, onOpen }: { provider: Provider; onDone: (text: string, ok: boolean) => void; onOpen: (src: string, label: string) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const photos = p.photos ?? [];
  const pending = p.pending_media;

  const finish = (r: { ok: boolean; error?: string }, text: string) => {
    setBusy(null);
    onDone(r.ok ? text : `Échec : ${r.error ?? "réessayez"}`, r.ok);
  };

  const save = async (photo: string | null, list: string[], key: string, text: string) => {
    setBusy(key);
    finish(await setMedia(p.id, photo, list), text);
  };

  const add = async (file: File | undefined, kind: "profile" | "gallery") => {
    if (!file) return;
    setBusy(kind);
    const up = await uploadPhoto(kind, file);
    if (!up.path) return finish({ ok: false, error: up.error }, "");
    finish(await setMedia(p.id, kind === "profile" ? up.path : p.photo, kind === "gallery" ? [...photos, up.path] : photos), "Photo ajoutée.");
  };

  const review = async (approve: boolean) => {
    if (!approve && !reason.trim()) return onDone("Indiquez le motif du refus : il sera envoyé au prestataire.", false);
    setBusy("review");
    const r = await reviewMedia(p.id, approve, approve ? null : reason.trim());
    if (r.ok) setReason("");
    finish(r, approve ? "Nouvelles photos publiées." : "Nouvelles photos refusées ; le prestataire est prévenu.");
  };

  const open = (path: string, label: string) => {
    const src = mediaUrl(path);
    if (src) onOpen(src, label);
  };

  const thumb = (path: string, label: string, round?: boolean) => (
    <button type="button" onClick={() => open(path, label)} aria-label={`Agrandir : ${label}`} className="block">
      <Photo
        path={path}
        alt={label}
        className={cx("object-cover ring-1 ring-grey", round ? "h-24 w-24 rounded-full" : "h-24 w-32 rounded-xl")}
        fallback={<span className={cx("flex items-center justify-center bg-red-50 text-xs text-red-600", round ? "h-24 w-24 rounded-full" : "h-24 w-32 rounded-xl")}>Illisible</span>}
      />
    </button>
  );

  const removeButton = (label: string, key: string, onClick: () => void) => (
    <button
      type="button"
      disabled={!!busy}
      onClick={() => window.confirm(`${label} ? Les clients ne la verront plus.`) && onClick()}
      className="absolute -right-2 -top-2 flex h-7 w-7 items-center justify-center rounded-full bg-charcoal text-white shadow disabled:opacity-50"
      aria-label={label}
    >
      {busy === key ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />}
    </button>
  );

  const upload = (kind: "profile" | "gallery", round?: boolean) => (
    <label
      className={cx(
        "flex cursor-pointer flex-col items-center justify-center gap-1 border-2 border-dashed border-grey text-xs font-semibold text-charcoal/60 hover:border-green hover:text-green",
        round ? "h-24 w-24 rounded-full" : "h-24 w-32 rounded-xl",
      )}
    >
      {busy === kind ? <Loader2 className="h-5 w-5 animate-spin" /> : round ? <Camera className="h-5 w-5" /> : <ImagePlus className="h-5 w-5" />}
      Ajouter
      <input
        type="file"
        accept="image/*"
        className="sr-only"
        disabled={!!busy}
        aria-label={kind === "profile" ? "Ajouter la photo de profil" : "Ajouter une photo du véhicule ou du service"}
        onClick={(e) => (e.currentTarget.value = "")}
        onChange={(e) => void add(e.target.files?.[0], kind)}
      />
    </label>
  );

  return (
    <Card className="p-5">
      <h2 className="mb-3 font-bold">Photos visibles par les clients</h2>
      {(!p.photo || photos.length === 0) && <p className="mb-3 rounded-lg bg-orange/10 px-3 py-2 text-sm">{!p.photo ? "Photo de profil manquante. " : ""}{photos.length === 0 ? "Aucune photo du véhicule ou du service." : ""}</p>}
      <div className="flex flex-wrap items-start gap-4">
        <div>
          <p className="mb-2 text-xs font-bold text-charcoal/60">{p.kind === "business" ? "Logo / profil" : "Profil"}</p>
          {p.photo ? (
            <span className="relative inline-block">
              {thumb(p.photo, "Photo de profil", true)}
              {removeButton("Retirer la photo de profil", "rm-profile", () => void save(null, photos, "rm-profile", "Photo retirée."))}
            </span>
          ) : (
            upload("profile", true)
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="mb-2 text-xs font-bold text-charcoal/60">Véhicule / service ({photos.length}/{MAX_PHOTOS})</p>
          <div className="flex flex-wrap gap-3">
            {photos.map((path, i) => (
              <span key={path.slice(-60) + i} className="relative inline-block">
                {thumb(path, `Photo ${i + 1}`)}
                {removeButton(`Retirer la photo ${i + 1}`, `rm-${i}`, () => void save(p.photo, photos.filter((x) => x !== path), `rm-${i}`, "Photo retirée."))}
              </span>
            ))}
            {photos.length < MAX_PHOTOS && upload("gallery")}
          </div>
        </div>
      </div>

      {pending && (
        <div className="mt-5 rounded-xl border-2 border-orange/40 bg-orange/5 p-4">
          <p className="mb-3 text-sm font-bold">Nouvelles photos à valider (pas encore visibles)</p>
          <div className="flex flex-wrap gap-3">
            {pending.photo && thumb(pending.photo, "Nouveau profil", true)}
            {pending.photos.map((path, i) => (
              <span key={path.slice(-60) + i}>{thumb(path, `Nouvelle photo ${i + 1}`)}</span>
            ))}
          </div>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value.slice(0, 300))}
            placeholder="Motif (obligatoire pour refuser)"
            aria-label="Motif du refus des photos"
            className="mt-3 h-10 w-full rounded-xl border border-grey bg-white px-3 text-sm focus:border-green focus:outline-none"
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={!!busy} onClick={() => void review(true)} className="inline-flex h-10 items-center gap-2 rounded-xl bg-green px-4 text-sm font-bold text-white disabled:opacity-50">
              <Check className="h-4 w-4" /> Publier ces photos
            </button>
            <button type="button" disabled={!!busy} onClick={() => void review(false)} className="inline-flex h-10 items-center gap-2 rounded-xl border border-red-200 bg-white px-4 text-sm font-bold text-red-600 disabled:opacity-50">
              <X className="h-4 w-4" /> Refuser
            </button>
          </div>
        </div>
      )}
    </Card>
  );
}

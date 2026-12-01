"use client";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Camera, ChevronLeft, ChevronRight, ImagePlus, Loader2, Star, X } from "lucide-react";
import { MAX_PHOTOS, mediaUrl } from "@/lib/media";
import { deletePhoto, uploadPhoto } from "@/lib/api";
import { Modal, cx } from "./primitives";

/** A stored photo. Falls back from thumbnail to full size, then to `fallback`. */
export function MediaImage({
  path,
  size = "full",
  alt = "",
  className,
  fallback = null,
}: {
  path: string | null | undefined;
  size?: "thumb" | "full";
  alt?: string;
  className?: string;
  fallback?: React.ReactNode;
}) {
  const full = mediaUrl(path);
  const first = mediaUrl(path, size);
  const [src, setSrc] = useState(first);
  useEffect(() => setSrc(first), [first]);
  if (!src) return <>{fallback}</>;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} loading="lazy" decoding="async" className={className} onError={() => setSrc(src !== full ? full : null)} />
  );
}

/** Swipeable strip of photos; tap to enlarge. */
export function Gallery({ photos, name }: { photos: string[]; name: string }) {
  const t = useTranslations("photos");
  const [open, setOpen] = useState<number | null>(null);
  const list = photos.filter((p) => mediaUrl(p));
  if (!list.length) return null;
  const step = (d: number) => setOpen((i) => (i == null ? i : (i + d + list.length) % list.length));
  return (
    <>
      <div className="flex snap-x gap-2 overflow-x-auto" aria-label={t("gallery", { name })}>
        {list.map((p, i) => (
          <button
            key={p.slice(-60) + i}
            type="button"
            onClick={() => setOpen(i)}
            className={cx("relative shrink-0 snap-start overflow-hidden rounded-2xl bg-ivory", list.length === 1 ? "aspect-[16/10] w-full" : "aspect-[4/3] w-[78%] sm:w-[46%]")}
            aria-label={t("open", { n: i + 1, total: list.length })}
          >
            <MediaImage path={p} size={list.length === 1 ? "full" : "thumb"} className="h-full w-full object-cover" alt={t("alt", { name, n: i + 1 })} />
          </button>
        ))}
      </div>
      <Modal open={open != null} onClose={() => setOpen(null)} title={open != null ? `${name} · ${open + 1}/${list.length}` : ""} closeLabel={t("close")}>
        {open != null && (
          <div className="relative">
            <MediaImage path={list[open]} className="max-h-[65dvh] w-full rounded-2xl bg-ivory object-contain" alt={t("alt", { name, n: open + 1 })} />
            {list.length > 1 && (
              <div className="mt-3 flex justify-center gap-3">
                <button type="button" onClick={() => step(-1)} className="flex h-11 w-11 items-center justify-center rounded-full bg-charcoal/5" aria-label={t("previous")}>
                  <ChevronLeft className="h-5 w-5" />
                </button>
                <button type="button" onClick={() => step(1)} className="flex h-11 w-11 items-center justify-center rounded-full bg-charcoal/5" aria-label={t("next")}>
                  <ChevronRight className="h-5 w-5" />
                </button>
              </div>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}

/** Average rating with the number of reviews, or "new". */
export function Rating({ avg, count, className }: { avg: number; count: number; className?: string }) {
  const t = useTranslations("directory");
  return (
    <span className={cx("inline-flex items-center gap-1 text-xs", className)}>
      <Star className={cx("h-3.5 w-3.5", count ? "fill-orange text-orange" : "text-charcoal/30")} aria-hidden />
      {count ? (
        <>
          <span className="font-bold text-[#B25E0B]">{Number(avg).toFixed(1)}</span>
          <span className="text-charcoal/50">({count})</span>
        </>
      ) : (
        <span className="font-semibold text-charcoal/50">{t("new")}</span>
      )}
    </span>
  );
}

/** Choose, preview and remove photos. Each photo is compressed and uploaded at once. */
export function PhotoUploader({
  userId,
  kind,
  value,
  onChange,
  max = MAX_PHOTOS,
  round,
  invalid,
  label,
  keepOnRemove,
}: {
  userId: string;
  /** Used in the file name: "profile", "vehicle", "fleet"… */
  kind: string;
  value: string[];
  onChange: (photos: string[]) => void;
  max?: number;
  round?: boolean;
  invalid?: boolean;
  label: string;
  /** Do not delete the stored file when a photo is removed (it may still be in use elsewhere). */
  keepOnRemove?: boolean;
}) {
  const t = useTranslations("photos");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // Always add to the latest list, even if it changed while a photo was uploading.
  const latest = useRef(value);
  latest.current = value;

  const add = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    setFailed(false);
    for (const file of Array.from(files).slice(0, max - latest.current.length)) {
      try {
        const path = await uploadPhoto(userId, kind, file);
        const next = [...latest.current, path].slice(0, max);
        latest.current = next;
        onChange(next);
      } catch {
        setFailed(true);
      }
    }
    setBusy(false);
  };

  const remove = (path: string) => {
    const next = latest.current.filter((p) => p !== path);
    latest.current = next;
    onChange(next);
    if (!keepOnRemove) void deletePhoto(path);
  };

  const box = round ? "h-28 w-28 rounded-full" : "aspect-[4/3] w-full rounded-2xl";
  return (
    <div>
      <div className={round ? "flex items-center gap-4" : "grid grid-cols-2 gap-3 sm:grid-cols-3"}>
        {value.map((p, i) => (
          <div key={p.slice(-60) + i} className={cx("relative", round ? "h-28 w-28" : "")}>
            <MediaImage path={p} size="thumb" className={cx(box, "object-cover ring-1 ring-grey")} alt={t("alt", { name: label, n: i + 1 })} fallback={<span className={cx(box, "block bg-ivory")} />} />
            <button
              type="button"
              onClick={() => remove(p)}
              className="absolute -right-1.5 -top-1.5 flex h-8 w-8 items-center justify-center rounded-full bg-charcoal text-white shadow"
              aria-label={t("remove", { n: i + 1 })}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
        {value.length < max && (
          <label
            className={cx(
              box,
              "flex cursor-pointer flex-col items-center justify-center gap-1 border-2 border-dashed bg-ivory/60 p-2 text-center text-xs font-semibold text-charcoal/60 transition focus-within:border-green hover:border-green/50 hover:text-green",
              invalid ? "border-red-400 bg-red-50" : "border-grey",
            )}
          >
            {busy ? <Loader2 className="h-6 w-6 animate-spin" /> : round ? <Camera className="h-6 w-6" /> : <ImagePlus className="h-6 w-6" />}
            {busy ? t("uploading") : label}
            <input
              type="file"
              accept="image/*"
              multiple={max > 1}
              disabled={busy}
              className="sr-only"
              aria-label={label}
              onChange={(e) => {
                const files = e.target.files;
                void add(files).finally(() => undefined);
              }}
              onClick={(e) => {
                e.currentTarget.value = ""; // lets the same photo be chosen again
              }}
            />
          </label>
        )}
      </div>
      {failed && (
        <p className="mt-2 text-sm text-red-600" role="alert">
          {t("failed")}
        </p>
      )}
    </div>
  );
}

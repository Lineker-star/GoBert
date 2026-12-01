"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Hourglass, ImageIcon } from "lucide-react";
import { Alert, Button, Card, SectionTitle } from "@/components/ui/primitives";
import { PhotoUploader } from "@/components/ui/photos";
import { useAuth } from "@/lib/auth";
import { ApiError, updateProviderMedia } from "@/lib/api";
import { useErrorText } from "@/lib/errors";
import type { MockProvider } from "@/lib/mock-store";

/** Riders and service providers update their photos; new ones appear once an admin has checked them. */
export function MediaEditor({ provider, onChange }: { provider: MockProvider; onChange: () => void }) {
  const t = useTranslations("photos");
  const errorText = useErrorText();
  const { profile } = useAuth();
  const pending = provider.pending_media;
  const shown = { photo: pending?.photo ?? provider.photo, photos: pending?.photos ?? provider.photos ?? [] };
  const [draft, setDraft] = useState<{ photo: string | null; photos: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const value = draft ?? shown;
  const incomplete = !provider.photo || !provider.photos?.length;

  const edit = (patch: Partial<typeof value>) => {
    setSaved(false);
    setError(null);
    // Functional update: an upload may finish after another photo was changed.
    setDraft((d) => ({ ...(d ?? shown), ...patch }));
  };

  const save = async () => {
    if (!value.photo || !value.photos.length) return setError(t("bothRequired"));
    setBusy(true);
    setError(null);
    try {
      await updateProviderMedia(provider.id, profile!.id, value.photo, value.photos);
      setDraft(null);
      setSaved(true);
      onChange();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 422 ? t("bothRequired") : errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section id="photos">
      <SectionTitle>
        <span className="inline-flex items-center gap-2">
          <ImageIcon className="h-5 w-5 text-green" /> {t("editTitle")}
        </span>
      </SectionTitle>
      <Card className="space-y-5 p-5">
        {incomplete && !pending && <Alert tone="orange">{t("missing")}</Alert>}
        {pending && !draft && (
          <Alert tone="blue" icon={<Hourglass className="h-4 w-4" />}>
            {t("pending")}
          </Alert>
        )}
        {saved && !pending && !draft && <Alert tone="green">{t("saved")}</Alert>}
        <div>
          <p className="mb-2 text-sm font-bold">{t(provider.kind === "business" ? "logo" : "profile")}</p>
          <PhotoUploader
            userId={profile!.id}
            kind="profile"
            round
            max={1}
            label={t("add")}
            value={value.photo ? [value.photo] : []}
            onChange={(l) => edit({ photo: l[0] ?? null })}
          />
        </div>
        <div>
          <p className="mb-2 text-sm font-bold">{t(provider.kind === "business" ? "service" : "vehicle")}</p>
          <PhotoUploader userId={profile!.id} kind="gallery" label={t("add")} value={value.photos} onChange={(photos) => edit({ photos })} />
        </div>
        {error && <Alert tone="red">{error}</Alert>}
        {draft && (
          <div className="flex flex-wrap gap-2">
            <Button onClick={save} loading={busy}>
              {t(provider.verification_status === "approved" ? "sendForReview" : "save")}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setDraft(null);
                setError(null);
              }}
            >
              {t("cancel")}
            </Button>
          </div>
        )}
      </Card>
    </section>
  );
}

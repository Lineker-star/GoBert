"use client";
import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { ApiError } from "./api-error";

/** Turns any failed request into a clear message in the user's language. */
export function useErrorText() {
  const t = useTranslations();
  return useCallback(
    (e: unknown): string => {
      const code = e instanceof ApiError ? String(e.payload?.error ?? "") : e instanceof Error ? e.message : "";
      if (e instanceof ApiError && e.status === 429) return t("errors.rateLimited");
      if (code === "outside_area") return t("errors.outsideArea");
      if (code === "city_required") return t("errors.cityRequired");
      if (code === "phone_required") return t("errors.phoneRequired");
      if (/pending request/.test(code)) return t("errors.pendingRequest");
      if (code === "trip_in_progress") return t("errors.tripInProgress");
      if (code === "service_paused") return t("errors.servicePaused");
      if (code === "quote_expired" || code === "quote_invalid" || code === "quote_mismatch") return t("fare.expired");
      if (/blocked/.test(code)) return t("auth.errors.blocked");
      if (code === "queued") return t("booking.queued");
      if (code === "anonymous_disabled" || code === "captcha_failed" || code === "rate_limited") return t(`auth.errors.${code}`);
      return t("common.networkError");
    },
    [t],
  );
}

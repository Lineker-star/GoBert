"use client";
import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Star } from "lucide-react";
import { Alert, Button, Card, SectionTitle, Textarea, cx } from "@/components/ui/primitives";
import { useAuth } from "@/lib/auth";
import { ApiError, getProviderReviews, rateTransaction } from "@/lib/api";
import { useErrorText } from "@/lib/errors";
import { formatDate } from "@/lib/format";
import type { PublicReviews, TransactionKind } from "@/lib/mock-store";

export function Stars({ value, className }: { value: number; className?: string }) {
  return (
    <span className="inline-flex" role="img" aria-label={`${value}/5`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star key={n} className={cx("h-4 w-4", n <= value ? "fill-orange text-orange" : "text-charcoal/20", className)} aria-hidden />
      ))}
    </span>
  );
}

/** Rate a finished trip, rental or delivery. Guests are asked to create an account first. */
export function RateCard({
  kind,
  id,
  name,
  rating,
  next,
  onRated,
  className,
}: {
  kind: TransactionKind;
  id: string;
  name: string;
  /** Rating already given, if any. */
  rating?: number | null;
  /** Page to come back to after signing in. */
  next: string;
  onRated?: (stars: number) => void;
  className?: string;
}) {
  const t = useTranslations("reviews");
  const locale = useLocale();
  const errorText = useErrorText();
  const { user, profile, isAnonymous } = useAuth();
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [given, setGiven] = useState<number | null>(rating ?? null);
  const [error, setError] = useState<string | null>(null);
  const [signIn, setSignIn] = useState(false);

  useEffect(() => {
    if (rating) setGiven(rating);
  }, [rating]);

  if (given) {
    return (
      <div className={cx("flex items-center gap-2 text-sm font-semibold text-charcoal/70", className)} role="status">
        <Stars value={given} /> {t("thanks")}
      </div>
    );
  }

  if (isAnonymous || !profile || signIn) {
    return (
      <div className={cx("rounded-2xl bg-ivory p-4 text-sm", className)}>
        <p className="font-bold">{t("title", { name })}</p>
        <p className="mt-1 text-charcoal/60">{t("signIn")}</p>
        <Button href={`/${locale}/auth?next=${encodeURIComponent(`/${locale}${next}`)}`} size="sm" className="mt-3">
          {t("signInCta")}
        </Button>
      </div>
    );
  }

  const submit = async () => {
    if (!stars || !user) return;
    setBusy(true);
    setError(null);
    try {
      if (await rateTransaction(kind, id, stars, comment.trim(), user.id)) {
        setGiven(stars);
        onRated?.(stars);
      } else setError(t("refused"));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setSignIn(true);
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={cx("rounded-2xl bg-ivory p-4", className)}>
      <p className="text-center text-sm font-bold">{t("title", { name })}</p>
      <div className="my-2 flex justify-center" role="radiogroup" aria-label={t("title", { name })}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" onClick={() => setStars(n)} role="radio" aria-checked={stars === n} aria-label={t("stars", { count: n })} className="p-1.5">
            <Star className={cx("h-8 w-8 transition", n <= stars ? "scale-110 fill-orange text-orange" : "text-charcoal/25")} />
          </button>
        ))}
      </div>
      {stars > 0 && (
        <>
          <Textarea value={comment} onChange={(e) => setComment(e.target.value.slice(0, 500))} placeholder={t("comment")} aria-label={t("comment")} className="min-h-[72px]" />
          <p className="mt-1 text-xs text-charcoal/50">{t("public")}</p>
          {error && (
            <div className="mt-2">
              <Alert tone="red">{error}</Alert>
            </div>
          )}
          <Button block className="mt-3" onClick={submit} loading={busy}>
            {t("submit")}
          </Button>
        </>
      )}
    </div>
  );
}

const PAGE = 5;

/** Everyone can read these, with or without an account. */
export function ProviderReviews({ providerId }: { providerId: string }) {
  const t = useTranslations("reviews");
  const tc = useTranslations("common");
  const locale = useLocale();
  const [data, setData] = useState<PublicReviews | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [more, setMore] = useState(false);

  const load = useCallback(() => {
    setState("loading");
    getProviderReviews(providerId, PAGE, 0)
      .then((r) => {
        setData(r);
        setState("ready");
      })
      .catch(() => setState("error"));
  }, [providerId]);
  useEffect(load, [load]);

  const loadMore = async () => {
    if (!data) return;
    setMore(true);
    const page = await getProviderReviews(providerId, PAGE, data.items.length).catch(() => null);
    if (page) setData({ ...page, items: [...data.items, ...page.items] });
    setMore(false);
  };

  return (
    <Card className="p-5">
      <SectionTitle>{t("heading")}</SectionTitle>
      {state === "error" ? (
        <div className="flex items-center justify-between gap-3 text-sm text-charcoal/60">
          {tc("networkError")}
          <Button size="sm" variant="outline" onClick={load}>
            {tc("retry")}
          </Button>
        </div>
      ) : state === "loading" ? (
        <div className="h-20 animate-shimmer rounded-2xl bg-ivory" />
      ) : !data || data.total === 0 ? (
        <p className="text-sm text-charcoal/55">{t("none")}</p>
      ) : (
        <>
          <div className="flex items-center gap-6">
            <div className="text-center">
              <p className="text-4xl font-extrabold">{Number(data.average).toFixed(1)}</p>
              <Stars value={Math.round(data.average)} />
              <p className="mt-1 text-xs text-charcoal/55">{t("count", { count: data.total })}</p>
            </div>
            <div className="flex-1 space-y-1">
              {[5, 4, 3, 2, 1].map((s) => {
                const n = data.breakdown[String(s)] ?? 0;
                return (
                  <div key={s} className="flex items-center gap-2 text-xs text-charcoal/60">
                    <span className="w-3 text-right font-semibold">{s}</span>
                    <span className="h-2 flex-1 overflow-hidden rounded-full bg-grey">
                      <span className="block h-full rounded-full bg-orange" style={{ width: `${(n / data.total) * 100}%` }} />
                    </span>
                    <span className="w-6 text-right">{n}</span>
                  </div>
                );
              })}
            </div>
          </div>
          <ul className="mt-4 divide-y divide-grey/70">
            {data.items.map((r, i) => (
              <li key={`${r.at}-${i}`} className="py-3">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <Stars value={r.stars} />
                  <span className="text-sm font-bold">{r.author}</span>
                  <span className="text-xs text-charcoal/50">
                    {t(`kind.${r.kind}`)} · {formatDate(r.at, locale)}
                  </span>
                </div>
                {r.comment && <p className="mt-1 break-words text-sm text-charcoal/80">{r.comment}</p>}
              </li>
            ))}
          </ul>
          {data.items.length < data.total && (
            <Button variant="outline" size="sm" block onClick={loadMore} loading={more}>
              {t("more")}
            </Button>
          )}
        </>
      )}
    </Card>
  );
}

"use client";
import { withRole } from "@/components/RoleGate";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Eye, EyeOff, Search, Star } from "lucide-react";
import AdminShell from "@/components/AdminShell";
import { Card, PageTitle, Pill, cx, dt } from "@/components/ui";
import { getReviews, hideReview, type AdminReview } from "@/lib/admin-api";

const KIND: Record<string, string> = { trip: "Course", rental: "Location", parcel: "Livraison" };
const FILTERS = [
  { key: "", label: "Tous" },
  { key: "low", label: "1 ou 2 étoiles" },
  { key: "comment", label: "Avec commentaire" },
  { key: "hidden", label: "Masqués" },
];

function ReviewsPage() {
  const [reviews, setReviews] = useState<AdminReview[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [hiding, setHiding] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  const load = useCallback(
    () =>
      getReviews().then((r) => {
        setFailed(!r);
        if (r) setReviews(r);
      }),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (reviews ?? []).filter(
      (r) =>
        (filter === "" || (filter === "low" && r.stars <= 2) || (filter === "comment" && !!r.comment) || (filter === "hidden" && r.hidden)) &&
        (!q || `${r.provider_name ?? ""} ${r.author} ${r.comment ?? ""}`.toLowerCase().includes(q)),
    );
  }, [reviews, filter, query]);

  const change = async (r: AdminReview, hidden: boolean) => {
    if (hidden && !reason.trim()) return setMessage({ text: "Indiquez le motif : il est conservé dans le journal d'audit.", ok: false });
    setBusy(r.id);
    const res = await hideReview(r.id, hidden, hidden ? reason.trim() : null);
    setBusy(null);
    setMessage(res.ok ? { text: hidden ? "Avis masqué ; la note du prestataire est recalculée." : "Avis de nouveau visible ; la note est recalculée.", ok: true } : { text: `Échec : ${res.error ?? "réessayez"}`, ok: false });
    if (res.ok) {
      setHiding(null);
      setReason("");
      void load();
    }
  };

  return (
    <AdminShell>
      <PageTitle
        title="Avis des clients"
        subtitle="Chaque avis vient d'une course, location ou livraison terminée. Masquez seulement les avis abusifs : un avis négatif mais honnête doit rester visible."
      />
      {message && (
        <p role="status" className={cx("mb-4 rounded-xl px-4 py-3 text-sm font-semibold", message.ok ? "bg-green/10 text-green" : "bg-red-50 text-red-600")}>
          {message.text}
        </p>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {FILTERS.map((f) => (
          <Pill key={f.key} active={filter === f.key} onClick={() => setFilter(f.key)}>
            {f.label}
          </Pill>
        ))}
        <div className="relative w-full sm:ml-auto sm:w-72">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-charcoal/40" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Prestataire, client, texte…"
            aria-label="Rechercher un avis"
            className="h-10 w-full rounded-xl border border-grey bg-white pl-9 pr-3 text-sm focus:border-green focus:outline-none"
          />
        </div>
      </div>
      <Card>
        {!reviews ? (
          <p className="p-8 text-center text-sm text-charcoal/50">{failed ? "Impossible de charger les avis. Rechargez la page." : "Chargement…"}</p>
        ) : list.length === 0 ? (
          <p className="p-8 text-center text-sm text-charcoal/50">{reviews.length ? "Aucun avis pour ce filtre." : "Aucun avis pour le moment."}</p>
        ) : (
          <ul className="divide-y divide-grey/70">
            {list.map((r) => (
              <li key={r.id} className={cx("p-4", r.hidden && "bg-charcoal/[0.03]")}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="inline-flex" role="img" aria-label={`${r.stars} sur 5`}>
                        {[1, 2, 3, 4, 5].map((n) => (
                          <Star key={n} className={cx("h-4 w-4", n <= r.stars ? "fill-orange text-orange" : "text-charcoal/20")} />
                        ))}
                      </span>
                      <Link href={`/providers/${r.provider_id}`} className="font-bold text-green hover:underline">
                        {r.provider_name ?? "Prestataire"}
                      </Link>
                      {r.hidden && <span className="rounded-full bg-charcoal/10 px-2 py-0.5 text-xs font-semibold">Masqué</span>}
                    </p>
                    <p className="mt-0.5 text-xs text-charcoal/55">
                      {KIND[r.kind] ?? r.kind} · {r.author} · {dt(r.at)}
                    </p>
                    {r.comment && <p className="mt-2 break-words text-sm">{r.comment}</p>}
                    {r.hidden_reason && <p className="mt-1 text-xs text-charcoal/60">Motif : {r.hidden_reason}</p>}
                  </div>
                  {r.hidden ? (
                    <button onClick={() => void change(r, false)} disabled={busy === r.id} className="inline-flex h-9 items-center gap-2 rounded-lg border border-grey bg-white px-3 text-sm font-semibold disabled:opacity-50">
                      <Eye className="h-4 w-4" /> Rétablir
                    </button>
                  ) : (
                    <button
                      onClick={() => {
                        setHiding(hiding === r.id ? null : r.id);
                        setReason("");
                      }}
                      className="inline-flex h-9 items-center gap-2 rounded-lg border border-grey bg-white px-3 text-sm font-semibold"
                    >
                      <EyeOff className="h-4 w-4" /> Masquer
                    </button>
                  )}
                </div>
                {hiding === r.id && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <input
                      autoFocus
                      value={reason}
                      onChange={(e) => setReason(e.target.value.slice(0, 300))}
                      placeholder="Motif (insulte, données personnelles, faux avis…)"
                      aria-label="Motif"
                      className="h-10 min-w-0 flex-1 rounded-xl border border-grey px-3 text-sm focus:border-green focus:outline-none"
                    />
                    <button onClick={() => void change(r, true)} disabled={busy === r.id} className="h-10 rounded-xl bg-red-600 px-4 text-sm font-bold text-white disabled:opacity-50">
                      Confirmer
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </AdminShell>
  );
}

export default withRole(ReviewsPage);

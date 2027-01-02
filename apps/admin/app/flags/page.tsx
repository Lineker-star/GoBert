"use client";
import { withRole } from "@/components/RoleGate";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import AdminShell from "@/components/AdminShell";
import { Card, PageTitle, Pill, cx, dt } from "@/components/ui";
import { getFlags, reviewFlag, type FraudFlag } from "@/lib/admin-api";

const KIND: Record<FraudFlag["kind"], { label: string; help: string }> = {
  impossible_speed: { label: "Vitesse impossible", help: "Position déplacée à plus de 150 km/h : saut GPS ou position falsifiée." },
  self_booking: { label: "Réservation à soi-même", help: "Le prestataire a tenté d'accepter sa propre demande (refusé)." },
  same_phone: { label: "Même téléphone", help: "Le numéro du client est celui du prestataire (famille, ou fausse course)." },
  repeated_cancellations: { label: "Annulations répétées", help: "Plusieurs annulations après acceptation en 24 heures." },
  pin_skipped: { label: "Départ sans code", help: "Course démarrée sans le code du passager." },
  pin_locked: { label: "Code bloqué", help: "5 codes de départ incorrects pour une course." },
};
const FILTERS = [
  { key: "open", label: "À examiner" },
  { key: "confirmed", label: "Confirmés" },
  { key: "dismissed", label: "Classés" },
] as const;

function details(f: FraudFlag): string {
  const d = f.details ?? {};
  if (f.kind === "impossible_speed") return `${d.km ?? "?"} km en ${d.seconds ?? "?"} s (${d.kmh ?? "?"} km/h)`;
  if (f.kind === "repeated_cancellations") return `${d.count_24h ?? "?"} annulations en 24 h`;
  return "";
}

function FlagsPage() {
  const [status, setStatus] = useState<(typeof FILTERS)[number]["key"]>("open");
  const [flags, setFlags] = useState<FraudFlag[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  const load = useCallback(() => {
    setFlags(null);
    return getFlags(status).then((r) => {
      setFailed(!r);
      setFlags(r ?? []);
    });
  }, [status]);
  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (f: FraudFlag, next: "dismissed" | "confirmed") => {
    if (note.trim().length < 3) return setMessage({ text: "Écrivez une note (ce que vous avez vérifié) : elle est conservée dans le journal d'audit.", ok: false });
    setBusy(true);
    const res = await reviewFlag(f.id, next, note.trim());
    setBusy(false);
    setMessage(res.ok ? { text: next === "dismissed" ? "Signalement classé." : "Signalement confirmé.", ok: true } : { text: `Échec : ${res.error ?? "réessayez"}`, ok: false });
    if (res.ok) {
      setOpen(null);
      setNote("");
      void load();
    }
  };

  return (
    <AdminShell>
      <PageTitle
        title="Signalements"
        subtitle="Comportements inhabituels détectés automatiquement. Un signalement ne bloque personne : vérifiez, puis classez-le ou confirmez-le (et agissez depuis la fiche du prestataire si besoin)."
      />
      <div className="mb-4 flex flex-wrap gap-2">
        {FILTERS.map((x) => (
          <Pill key={x.key} active={status === x.key} onClick={() => setStatus(x.key)}>
            {x.label}
          </Pill>
        ))}
      </div>
      {message && (
        <p role="status" className={cx("mb-4 rounded-xl px-4 py-3 text-sm", message.ok ? "bg-green/10 text-green" : "bg-red-50 text-red-600")}>
          {message.text}
        </p>
      )}
      {failed && <p className="mb-4 text-sm text-red-600">Impossible de charger les signalements (migration 0024 appliquée ?).</p>}
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-ivory text-left text-xs uppercase tracking-wider text-charcoal/50">
            <tr>
              <th className="px-4 py-3">Date</th>
              <th className="px-4 py-3">Type</th>
              <th className="px-4 py-3">Qui</th>
              <th className="px-4 py-3">Détail</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody>
            {flags === null && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-charcoal/40">
                  Chargement…
                </td>
              </tr>
            )}
            {flags?.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-charcoal/40">
                  Aucun signalement.
                </td>
              </tr>
            )}
            {flags?.map((f) => (
              <tr key={f.id} className="border-t border-grey/60 align-top">
                <td className="px-4 py-3 whitespace-nowrap text-charcoal/55">{dt(f.created_at)}</td>
                <td className="px-4 py-3">
                  <p className="font-semibold">{KIND[f.kind]?.label ?? f.kind}</p>
                  <p className="text-xs text-charcoal/50">{KIND[f.kind]?.help}</p>
                </td>
                <td className="px-4 py-3">
                  {f.provider_id ? (
                    <Link href={`/providers/${f.provider_id}`} className="text-green hover:underline">
                      {f.provider_name ?? "Prestataire"}
                    </Link>
                  ) : (
                    <span>{f.subject_name ?? "Client"}</span>
                  )}
                </td>
                <td className="px-4 py-3 text-charcoal/70">
                  {details(f)}
                  {f.note && <p className="mt-1 text-xs text-charcoal/50">Note : {f.note}</p>}
                </td>
                <td className="px-4 py-3 text-right">
                  {f.status === "open" &&
                    (open === f.id ? (
                      <div className="flex min-w-[16rem] flex-col gap-2">
                        <input
                          value={note}
                          onChange={(e) => setNote(e.target.value)}
                          maxLength={500}
                          placeholder="Ce que vous avez vérifié…"
                          aria-label="Note"
                          className="h-9 rounded-lg border border-grey px-3 text-sm focus:border-green focus:outline-none"
                        />
                        <div className="flex justify-end gap-2">
                          <button disabled={busy} onClick={() => decide(f, "dismissed")} className="rounded-lg border border-grey px-3 py-1.5 text-xs font-semibold">
                            Classer
                          </button>
                          <button disabled={busy} onClick={() => decide(f, "confirmed")} className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white">
                            Confirmer
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        onClick={() => {
                          setOpen(f.id);
                          setNote("");
                          setMessage(null);
                        }}
                        className="text-xs font-semibold text-green hover:underline"
                      >
                        Examiner
                      </button>
                    ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </AdminShell>
  );
}

export default withRole(FlagsPage);

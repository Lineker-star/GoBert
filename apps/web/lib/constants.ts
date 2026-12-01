import type { LatLng } from "./cities";
import { LANDMARK_ROWS } from "./landmarks-data";

export type Landmark = LatLng & { key: string; label: string };

/** Well-known places offered as quick picks, per town (addresses are landmark-based). */
export const LANDMARKS: Record<string, Landmark[]> = {
  Bertoua: [
    { key: "centre", label: "Bertoua Centre", lat: 4.5774, lng: 13.6846 },
    { key: "market", label: "Marché Central", lat: 4.5752, lng: 13.6852 },
    { key: "hospital", label: "Hôpital Régional", lat: 4.5843, lng: 13.6771 },
    { key: "mokolo", label: "Mokolo", lat: 4.5895, lng: 13.6963 },
    { key: "tigaza", label: "Tigaza", lat: 4.5664, lng: 13.6905 },
    { key: "station", label: "Gare routière", lat: 4.5712, lng: 13.6788 },
    { key: "university", label: "Université de Bertoua", lat: 4.5994, lng: 13.6698 },
    { key: "airport", label: "Aéroport de Bertoua", lat: 4.5491, lng: 13.7261 },
  ],
};

/** Quick picks for a town: its centre, then its well-known places when we have them. */
export function landmarksFor(city: (LatLng & { name: string }) | null): Landmark[] {
  if (!city) return [];
  return (
    LANDMARKS[city.name] ?? [
      { key: "centre", label: `${city.name} Centre`, lat: city.lat, lng: city.lng },
      ...(LANDMARK_ROWS[city.name] ?? []).map(([label, lat, lng], i) => ({ key: `place-${i}`, label, lat, lng })),
    ]
  );
}

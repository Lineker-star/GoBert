import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { BUILT_IN_CITIES, distanceM, findCity, inServiceArea, matchesCity, nearestCity } from "@/lib/cities";
import { GeoFilter, bearing, shouldSend, type Fix } from "@/lib/geo-filter";
import { dataUrlToBlob } from "@/lib/image-compress";
import { mediaUrl } from "@/lib/media";
import { landmarksFor } from "@/lib/constants";
import { LANDMARK_ROWS } from "@/lib/landmarks-data";
import { PUSH_PUBLIC_KEY } from "@/lib/push-key";

describe("cities", () => {
  it("includes every requested town, all in Cameroon, without duplicates", () => {
    const asked = ["Yaoundé", "Douala", "Ebolowa", "Sangmélima", "Nkongsamba", "Buea", "Kumba", "Limbé", "Tiko", "Bamenda", "Bafoussam", "Ngaoundéré", "Garoua", "Maroua", "Abong-Mbang", "Bertoua"];
    expect(asked.filter((n) => !findCity(n))).toEqual([]);
    expect(new Set(BUILT_IN_CITIES.map((c) => c.name)).size).toBe(BUILT_IN_CITIES.length);
    expect(new Set(BUILT_IN_CITIES.map((c) => c.region)).size).toBe(10);
    expect(BUILT_IN_CITIES.every(inServiceArea)).toBe(true);
  });

  it("is the same list as the database migration", () => {
    const sql = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/202612010009_cities.sql"), "utf8");
    for (const c of BUILT_IN_CITIES) expect(sql).toContain(`('${c.name.replace(/'/g, "''")}', '${c.region}', ${c.lat}, ${c.lng}, ${c.radius_km}, ${c.tier})`);
  });

  it("finds the town of a GPS position", () => {
    const at = (lat: number, lng: number) => nearestCity({ lat, lng })?.name ?? null;
    expect(at(4.5774, 13.6846)).toBe("Bertoua");
    expect(at(4.077, 9.663)).toBe("Douala"); // Bonabéri
    expect(at(3.96, 11.53)).toBe("Yaoundé"); // northern outskirts
    expect(at(3.977, 11.595)).toBe("Soa");
    expect(at(48.85, 2.35)).toBeNull(); // Paris
    expect(at(2.6, 15.0)).toBeNull(); // far from any town
  });

  it("every landmark really is in or next to its town", () => {
    for (const [name, rows] of Object.entries(LANDMARK_ROWS)) {
      const town = findCity(name)!;
      expect(town, name).not.toBeNull();
      for (const [label, lat, lng] of rows) expect(distanceM(town, { lat, lng }), `${name}: ${label}`).toBeLessThan(15_000);
      expect(landmarksFor(town)).toHaveLength(rows.length + 1);
    }
    expect(landmarksFor(findCity("Kribi"))).toHaveLength(1); // no list: the centre only
  });

  it("has a valid public key for push notifications", () => {
    const bytes = Buffer.from(PUSH_PUBLIC_KEY, "base64url");
    expect([bytes.length, bytes[0]]).toEqual([65, 4]); // uncompressed P-256 point
  });

  it("finds towns with approximate spelling", () => {
    const search = (q: string) => BUILT_IN_CITIES.filter((c) => matchesCity(c, q)).map((c) => c.name);
    expect(search("ngaoundere")).toContain("Ngaoundéré");
    expect(search("Sangelima")).toContain("Sangmélima");
    expect(search("Nkonsamba")).toContain("Nkongsamba");
    expect(search("abong mbang")).toContain("Abong-Mbang");
    expect(search("zzzzzz")).toEqual([]);
  });
});

describe("GPS filter", () => {
  const fix = (p: Partial<Fix>): Fix => ({ lat: 4.5774, lng: 13.6846, accuracy: 10, heading: null, speed: null, at: 0, ...p });
  const north = (m: number) => 4.5774 + m / 111_320;

  it("steadies the position when standing still", () => {
    const f = new GeoFilter();
    f.push(fix({ at: 0, accuracy: 12 }));
    let last = fix({});
    let worstRaw = 0;
    for (let i = 1; i <= 20; i++) {
      const off = i % 2 ? 8 : -8; // 8 m of noise
      worstRaw = 8;
      last = f.push(fix({ lat: north(off), accuracy: 12, speed: 0, at: i * 1000 })) ?? last;
    }
    expect(distanceM(last, fix({}))).toBeLessThan(worstRaw / 2);
    expect(last.accuracy).toBeCloseTo(12, 5); // never claims more precision than the phone reports
  });

  it("does not count the same reading twice", () => {
    const f = new GeoFilter();
    f.push(fix({ accuracy: 9, at: 5 }));
    expect(f.push(fix({ accuracy: 9, at: 5 }))).toMatchObject({ lat: 4.5774, accuracy: 9 });
    expect(f.push(fix({ accuracy: 9, at: 900 }))?.accuracy).toBeCloseTo(9, 5);
  });

  it("follows a moving vehicle closely and knows its direction", () => {
    const f = new GeoFilter();
    let last = fix({});
    for (let i = 0; i <= 15; i++) last = f.push(fix({ lat: north(i * 10), speed: 10, heading: 0, at: i * 1000 }))!;
    expect(distanceM(last, { lat: north(150), lng: 13.6846 })).toBeLessThan(10);
    expect(last.heading).toBe(0);
  });

  it("ignores one impossible jump but accepts a confirmed new place", () => {
    const f = new GeoFilter();
    f.push(fix({ at: 0 }));
    expect(f.push(fix({ lat: north(5000), at: 1000 }))).toBeNull();
    expect(f.push(fix({ at: 2000 }))).not.toBeNull();
    expect(f.push(fix({ lat: north(5000), at: 3000 }))).toBeNull();
    expect(f.push(fix({ lat: north(5001), at: 4000 }))).toBeNull();
    expect(f.push(fix({ lat: north(5002), at: 5000 }))?.lat).toBeCloseTo(north(5002), 5);
  });

  it("replaces a rough first position at once, and ignores rough ones afterwards", () => {
    const f = new GeoFilter();
    f.push(fix({ lat: north(300), accuracy: 800, at: 0 }));
    expect(f.push(fix({ accuracy: 8, at: 1500 }))).toMatchObject({ lat: 4.5774, accuracy: 8 });
    expect(f.push(fix({ lat: north(200), accuracy: 900, at: 2500 }))).toBeNull();
    expect(f.push(fix({ lat: 0, lng: 0, at: 3000 }))).toBeNull();
  });

  it("computes directions and decides when a rider sends a position", () => {
    expect(bearing({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(90);
    const sent = { lat: 4.5774, lng: 13.6846, at: 0 };
    expect(shouldSend(null, sent, 0, false)).toBe(true);
    expect(shouldSend(sent, { lat: north(20), lng: 13.6846 }, 5000, true)).toBe(true);
    expect(shouldSend(sent, { lat: north(20), lng: 13.6846 }, 10_000, false)).toBe(false);
    expect(shouldSend(sent, sent, 10_000, true)).toBe(false);
    expect(shouldSend(sent, sent, 60_000, false)).toBe(true);
  });
});

describe("photos", () => {
  it("decodes images without fetch(), which the security policy blocks", async () => {
    const blob = dataUrlToBlob("data:image/png;base64,AAEC");
    expect(blob.type).toBe("image/png");
    expect(blob.size).toBe(3);
  });

  it("never uses fetch() on inline images anywhere in the app", () => {
    const root = path.resolve(__dirname, "..");
    const withoutComments = (src: string) => src.split("\n").filter((l) => !/^ *(\*|\/\/|\/\*)/.test(l)).join("\n");
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));
    const bad = ["app", "components", "hooks", "lib"].flatMap((d) => walk(path.join(root, d))).filter((f) => /fetch\(\s*(data_?url|[\w.]*\.data_?url|["'`]data:)/i.test(withoutComments(fs.readFileSync(f, "utf8"))));
    expect(bad).toEqual([]);
  });

  it("only ever loads photos from our own storage", () => {
    expect(mediaUrl("https://evil.example/x.jpg")).toBeNull();
    expect(mediaUrl("../secret.jpg")).toBeNull();
    expect(mediaUrl(null)).toBeNull();
  });
});

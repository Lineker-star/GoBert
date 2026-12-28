import { describe, expect, it } from "vitest";
import { toCsv } from "@/lib/csv";
import { mediaUrl } from "@/lib/admin-api";

type Row = { name: string; phone: string | null };
const columns = [
  { label: "Nom", value: (r: Row) => r.name },
  { label: "Téléphone", value: (r: Row) => r.phone },
];

describe("CSV export", () => {
  it("neutralises spreadsheet formulas typed by users (CSV injection)", () => {
    for (const evil of ['=HYPERLINK("https://evil.example","x")', "+1+1", "-2+3", "@SUM(A1)", "\t=1"]) {
      const line = toCsv([{ name: evil, phone: null }], columns).split("\r\n")[1];
      expect(line.replace(/^"/, "").startsWith("'")).toBe(true);
    }
  });

  it("quotes separators, quotes and line breaks, and leaves plain text alone", () => {
    const csv = toCsv([{ name: 'Awa "la rapide"; Nkolo\nBertoua', phone: "+237699000000" }, { name: "Paul", phone: null }], columns);
    const [head, first, second] = csv.split("\r\n");
    expect(head).toBe("Nom;Téléphone");
    expect(first).toBe('"Awa ""la rapide""; Nkolo\nBertoua";\'+237699000000');
    expect(second).toBe("Paul;");
  });
});

describe("photo addresses", () => {
  it("only ever points to our own storage", () => {
    expect(mediaUrl("https://evil.example/x.jpg")).toBeNull();
    expect(mediaUrl("../../secret.jpg")).toBeNull();
    expect(mediaUrl(null)).toBeNull();
    expect(mediaUrl("data:image/png;base64,AA")).toBe("data:image/png;base64,AA");
    const id = "11111111-2222-3333-4444-555555555555";
    expect(mediaUrl(`${id}/profile-ab12.jpg`, true)).toMatch(/\/public-media\/11111111-2222-3333-4444-555555555555\/profile-ab12-thumb\.jpg$/);
  });
});

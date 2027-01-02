// Phase 8: shows one identity document to an admin, as a PDF with the admin's name stamped on
// every page. Admins cannot read the private bucket themselves (migration 0025), so there is no
// link to copy or keep: this function is the only way, and the database decides for each call
// (verifier or super admin, fresh 2FA session, file in the applicant's own folder, 60 an hour,
// every view in the audit log).
//
// POST { provider_id, doc_id } with the admin's session token.
// Answers: 200 application/pdf · 400 bad input · 401 no session · 403 refused by the database ·
//          404 missing file · 415 file type not supported · 429 hourly limit · 503 unavailable.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { degrees, PDFDocument, rgb, StandardFonts } from "npm:pdf-lib@1.17.1";

const URL_ = Deno.env.get("SUPABASE_URL") ?? "";
const ANON = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ALLOWED = (Deno.env.get("ADMIN_ORIGINS") ?? "https://myadmin.gobert.online,http://localhost:3001")
  .split(",").map((s) => s.trim()).filter(Boolean);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function cors(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  return {
    ...(ALLOWED.includes(origin) ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {}),
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
}

const reply = (req: Request, body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), "Content-Type": "application/json", "Cache-Control": "no-store" } });

/** Only characters the built-in PDF font can draw (names with accents keep their letters). */
const printable = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7E·]/g, "?").replace(/·/g, "-");

async function toPdf(bytes: Uint8Array, type: string): Promise<PDFDocument | null> {
  const head = bytes.subarray(0, 8);
  const isPdf = head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46; // %PDF
  const isJpg = head[0] === 0xff && head[1] === 0xd8;
  const isPng = head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
  if (isPdf || type === "application/pdf") return await PDFDocument.load(bytes, { ignoreEncryption: false });
  if (!isJpg && !isPng) return null;
  const doc = await PDFDocument.create();
  const img = isJpg ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
  // Fit inside an A4 page, never enlarge.
  const maxW = 595, maxH = 842, k = Math.min(1, maxW / img.width, maxH / img.height);
  const w = img.width * k, h = img.height * k;
  const page = doc.addPage([Math.max(w, 200), Math.max(h, 200)]);
  page.drawImage(img, { x: 0, y: 0, width: w, height: h });
  return doc;
}

async function stamp(doc: PDFDocument, text: string): Promise<Uint8Array> {
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const line = printable(text);
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    const size = Math.max(10, Math.min(width, height) / 28);
    const step = size * 7;
    // A diagonal grid, so no part of the document can be cut out without the name.
    for (let y = -height; y < height * 2; y += step) {
      for (let x = -width; x < width * 2; x += font.widthOfTextAtSize(line, size) + size * 3) {
        page.drawText(line, { x, y, size, font, color: rgb(0.8, 0.1, 0.1), opacity: 0.22, rotate: degrees(30) });
      }
    }
    page.drawRectangle({ x: 0, y: 0, width, height: size * 1.8, color: rgb(1, 1, 1), opacity: 0.85 });
    page.drawText(`${line} - confidentiel, ne pas copier`, { x: size / 2, y: size / 2, size: size * 0.75, font, color: rgb(0.6, 0, 0) });
  }
  doc.setTitle("Document GoBert");
  doc.setProducer("GoBert");
  return await doc.save();
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== "POST") return reply(req, { error: "method_not_allowed" }, 405);
  const auth = req.headers.get("authorization") ?? "";
  if (!/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(auth)) return reply(req, { error: "sign_in" }, 401);

  let body: { provider_id?: string; doc_id?: string };
  try {
    body = await req.json();
  } catch {
    return reply(req, { error: "bad_request" }, 400);
  }
  if (!UUID.test(body.provider_id ?? "") || !UUID.test(body.doc_id ?? "")) return reply(req, { error: "bad_request" }, 400);

  // 1. The database decides, as the admin (role, session age, folder, hourly limit, audit).
  const asAdmin = createClient(URL_, ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data, error } = await asAdmin.rpc("admin_open_document", { p_provider: body.provider_id, p_doc: body.doc_id });
  if (error) {
    if (error.hint === "rate_limited" || /rate limit/i.test(error.message)) return reply(req, { error: "rate_limited" }, 429);
    if (error.hint === "reauth_required") return reply(req, { error: "reauth_required" }, 403);
    if (error.code === "42501" || error.hint === "admin_role" || error.hint === "admin_session") return reply(req, { error: "forbidden" }, 403);
    if (error.code === "22023") return reply(req, { error: "not_found" }, 404);
    if (error.code === "PGRST301" || /JWT/i.test(error.message)) return reply(req, { error: "sign_in" }, 401);
    return reply(req, { error: "unavailable" }, 503);
  }
  const { path, watermark } = data as { path: string; watermark: string };

  // 2. Only now read the file, with the server key that never leaves this function.
  const server = createClient(URL_, SERVICE, { auth: { persistSession: false } });
  const { data: file, error: dlErr } = await server.storage.from("provider-docs").download(path);
  if (dlErr || !file) return reply(req, { error: "not_found" }, 404);
  if (file.size > 5 * 1024 * 1024) return reply(req, { error: "unsupported" }, 415);

  let pdf: Uint8Array;
  try {
    const doc = await toPdf(new Uint8Array(await file.arrayBuffer()), file.type);
    if (!doc) return reply(req, { error: "unsupported" }, 415);
    pdf = await stamp(doc, watermark);
  } catch {
    return reply(req, { error: "unsupported" }, 415);
  }
  return new Response(pdf, {
    status: 200,
    headers: {
      ...cors(req),
      "Content-Type": "application/pdf",
      "Content-Disposition": 'inline; filename="document-gobert.pdf"',
      "Cache-Control": "no-store, private",
      "X-Content-Type-Options": "nosniff",
    },
  });
});

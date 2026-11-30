// Emulator diagnostics: asks the browser showing GoBert (over Chrome DevTools) whether the
// map can draw and whether its images arrive. Prints JSON; used by smoke.sh. Needs Node 22+.
import { writeFileSync } from "node:fs";

const TILE = "https://tile.openstreetmap.org/14/8815/7983.png";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const targets = await (await fetch("http://127.0.0.1:9222/json")).json();
const page = targets.find((t) => t.type === "page" && t.url.includes("gobert.online"));
if (!page) {
  console.log(JSON.stringify({ error: "no GoBert page", targets: targets.map((t) => `${t.type} ${t.url}`) }));
  process.exit(0);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((ok, ko) => ((ws.onopen = ok), (ws.onerror = ko)));
let id = 0;
const pending = new Map();
const messages = [];
const requests = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) return pending.get(m.id)?.(m);
  const p = m.params ?? {};
  if (m.method === "Runtime.exceptionThrown") messages.push("exception: " + (p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text));
  if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(p.type)) messages.push(`${p.type}: ${p.args?.map((a) => a.value ?? a.description).join(" ")}`);
  if (m.method === "Log.entryAdded") messages.push(`${p.entry.level}: ${p.entry.text} ${p.entry.url ?? ""}`);
  if (m.method === "Network.responseReceived" && /openstreetmap|worker/.test(p.response.url)) requests.set(p.response.url, p.response.status);
  if (m.method === "Network.loadingFailed") messages.push(`network: ${p.errorText} ${p.blockedReason ?? ""}`);
  // Map images are requested by the map's worker: listen there as well.
  if (m.method === "Target.attachedToTarget") {
    const s = p.sessionId;
    for (const method of ["Runtime.enable", "Network.enable", "Log.enable"]) ws.send(JSON.stringify({ id: ++id, sessionId: s, method }));
    ws.send(JSON.stringify({ id: ++id, sessionId: s, method: "Runtime.runIfWaitingForDebugger" }));
    messages.push(`worker started: ${p.targetInfo.type} ${p.targetInfo.url.slice(0, 90)}`);
  }
};
const send = (method, params = {}) =>
  new Promise((r) => {
    const n = ++id;
    pending.set(n, r);
    ws.send(JSON.stringify({ id: n, method, params }));
  });
const run = async (expression) => (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;

await send("Runtime.enable");
await send("Log.enable");
await send("Network.enable");
await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
await send("Page.enable");
await send("Page.reload", { ignoreCache: true });
await wait(30000);

const out = {
  url: await run("location.href"),
  userAgent: await run("navigator.userAgent"),
  standalone: await run("matchMedia('(display-mode: standalone)').matches"),
  installButtonVisible: await run("!!document.querySelector('a[href*=\".apk\"]')"),
  serviceWorker: await run("!!navigator.serviceWorker?.controller"),
  webgl2: await run("(() => { const g = document.createElement('canvas').getContext('webgl2'); if (!g) return null; const d = g.getExtension('WEBGL_debug_renderer_info'); return d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : 'yes'; })()"),
  mapCanvas: await run("(() => { const c = document.querySelector('.maplibregl-canvas'); return c ? c.width + 'x' + c.height : null; })()"),
  tileFetch: await run(`fetch("${TILE}").then(async (r) => r.status + " " + r.headers.get("content-type") + " " + (await r.blob()).size + " bytes", (e) => "failed: " + e.message)`),
  requests: Object.fromEntries([...requests].slice(0, 25)),
  messages: [...new Set(messages)].slice(0, 40),
};
console.log(JSON.stringify(out, null, 1));
const shot = await send("Page.captureScreenshot", { format: "png" });
if (shot.result?.data) writeFileSync("smoke/03-page.png", Buffer.from(shot.result.data, "base64"));
ws.close();

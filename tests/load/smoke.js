// k6 load scenario, Test Lab only (.github/workflows/load.yml). Never aim it at a hosted service.
import http from "k6/http";
import { check, sleep } from "k6";

const BASE_URL = __ENV.BASE_URL || "http://localhost:3000";
const API_URL = __ENV.SUPABASE_URL || "http://127.0.0.1:54321";
const KEY = __ENV.SUPABASE_ANON_KEY;
for (const u of [BASE_URL, API_URL]) {
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(u)) throw new Error(`Refusing non-local target: ${u}`);
}

export const options = {
  scenarios: {
    smoke: { executor: "constant-vus", vus: 5, duration: "1m" },
  },
  thresholds: { http_req_failed: ["rate<0.01"], http_req_duration: ["p(95)<800"] },
};

const rpc = (fn, body) =>
  http.post(`${API_URL}/rest/v1/rpc/${fn}`, JSON.stringify(body), {
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
    tags: { name: `rpc:${fn}` },
  });

export default function () {
  const r = Math.random();
  if (r < 0.5) {
    check(http.get(`${BASE_URL}/fr/directory`, { tags: { name: "page:directory" } }), { "directory page": (x) => x.status === 200 });
    check(rpc("search_providers", { p_city: "Bertoua", p_limit: 24 }), { "search providers": (x) => x.status === 200 });
  } else if (r < 0.7) {
    check(rpc("estimate_trip", { p_plat: 4.5774, p_plng: 13.6846, p_dlat: 4.5843, p_dlng: 13.6771, p_vtype: "moto" }), { quote: (x) => x.status === 200 });
  } else if (r < 0.85) {
    check(rpc("nearby_riders", { p_lat: 4.5774, p_lng: 13.6846 }), { "nearby riders": (x) => x.status === 200 });
  } else {
    check(http.get(`${BASE_URL}/fr`, { tags: { name: "page:home" } }), { home: (x) => x.status === 200 });
  }
  sleep(5 + Math.random() * 10); // people pause between actions
}

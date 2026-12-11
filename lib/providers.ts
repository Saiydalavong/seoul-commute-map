// Server-side calls to Kakao, ODsay, (optionally) Naver and the open-source services. Keys stay on the server.
import { destination, distanceKm, type LngLat, type Mode } from "./geo";

const env = (k: string) => process.env[k]?.trim() || "";
const VALHALLA = () => env("VALHALLA_URL") || "https://valhalla1.openstreetmap.de";
const OVERPASS = () => env("OVERPASS_URL") || "https://overpass-api.de/api/interpreter";
const UA = { "User-Agent": "seoul-commute-map/0.1" };

export const has = {
  kakao: () => !!env("KAKAO_REST_API_KEY"),
  naverSearch: () => !!(env("NAVER_SEARCH_CLIENT_ID") && env("NAVER_SEARCH_CLIENT_SECRET")),
  ncp: () => !!(env("NCP_MAP_KEY_ID") && env("NCP_MAP_KEY")),
  odsay: () => !!env("ODSAY_API_KEY"),
  /** Something that can turn a Korean address into a point: Kakao (free) or NCP (optional). */
  geocoder: () => has.kakao() || has.ncp(),
};

export type Place = { name: string; address: string; lat: number; lng: number; source: string };

const stripTags = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Kakao Local API call. Kakao refuses bursts with HTTP 400/429 code -10 "API limit has been exceeded";
 * those are retried with a growing pause. Returns null for other errors.
 */
const kakao = async (path: string, params: Record<string, string | number>) => {
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(`https://dapi.kakao.com${path}?${qs}`, { headers: { Authorization: `KakaoAK ${env("KAKAO_REST_API_KEY")}` }, signal: AbortSignal.timeout(8000) });
    if (r.ok) return r.json();
    const text = await r.text();
    const limited = r.status === 429 || /"code"\s*:\s*-10\b/.test(text);
    if (limited && attempt < 5) {
      await sleep(400 * 2 ** attempt + Math.random() * 200);
      continue;
    }
    console.warn(`[kakao] ${path}: HTTP ${r.status} ${text.slice(0, 120)}`);
    if (limited) throw new Error("Kakao API limit exceeded");
    return null;
  }
};

/**
 * Korean address (e.g. "서울특별시 강남구 역삼동 123") to a point. Kakao Local first, NCP Geocoding if configured.
 * Returns null when the address is not found; throws when the service refused, so callers don't cache that as "not found".
 */
export async function geocodeAddress(address: string): Promise<{ lat: number; lng: number } | null> {
  if (has.kakao()) {
    const j = await kakao("/v2/local/search/address.json", { query: address, size: 1 });
    const d = j?.documents?.[0];
    if (d) return { lat: Number(d.y), lng: Number(d.x) };
    if (j) return null; // Kakao answered: the address was not found
  }
  if (has.ncp()) {
    const r = await fetch(`https://maps.apigw.ntruss.com/map-geocode/v2/geocode?query=${encodeURIComponent(address)}`, {
      headers: { "x-ncp-apigw-api-key-id": env("NCP_MAP_KEY_ID"), "x-ncp-apigw-api-key": env("NCP_MAP_KEY") },
    });
    const a = r.ok ? (await r.json()).addresses?.[0] : null;
    if (a) return { lat: Number(a.y), lng: Number(a.x) };
  }
  return null;
}

/** Kakao place + address search, then Naver Local Search and NCP Geocoding if configured. Falls back to Photon. */
export async function searchPlaces(q: string): Promise<Place[]> {
  const out: Place[] = [];
  if (has.kakao()) {
    // Places (stations, companies, buildings), biased towards central Seoul.
    const k = await kakao("/v2/local/search/keyword.json", { query: q, size: 5, x: 126.978, y: 37.5665, radius: 20000, sort: "accuracy" });
    for (const d of k?.documents ?? [])
      out.push({ name: d.place_name, address: d.road_address_name || d.address_name, lat: Number(d.y), lng: Number(d.x), source: "kakao-place" });
    // Plain addresses ("테헤란로 152", "역삼동 737").
    const a = await kakao("/v2/local/search/address.json", { query: q, size: 3 });
    for (const d of a?.documents ?? [])
      out.push({ name: d.road_address?.address_name || d.address_name, address: d.address?.address_name || d.address_name, lat: Number(d.y), lng: Number(d.x), source: "kakao-address" });
  }
  if (!out.length && has.naverSearch()) {
    const r = await fetch(`https://openapi.naver.com/v1/search/local.json?display=5&query=${encodeURIComponent(q)}`, {
      headers: { "X-Naver-Client-Id": env("NAVER_SEARCH_CLIENT_ID"), "X-Naver-Client-Secret": env("NAVER_SEARCH_CLIENT_SECRET") },
    });
    if (r.ok) {
      const j = await r.json();
      for (const it of j.items ?? []) {
        // mapx/mapy are WGS84 degrees x 10^7
        const lng = Number(it.mapx) / 1e7;
        const lat = Number(it.mapy) / 1e7;
        if (lat && lng) out.push({ name: stripTags(it.title), address: it.roadAddress || it.address, lat, lng, source: "naver-local" });
      }
    }
  }
  if (!out.length && has.ncp()) {
    const r = await fetch(`https://maps.apigw.ntruss.com/map-geocode/v2/geocode?query=${encodeURIComponent(q)}`, {
      headers: { "x-ncp-apigw-api-key-id": env("NCP_MAP_KEY_ID"), "x-ncp-apigw-api-key": env("NCP_MAP_KEY") },
    });
    if (r.ok) {
      const j = await r.json();
      for (const a of j.addresses ?? [])
        out.push({ name: a.roadAddress || a.jibunAddress, address: a.jibunAddress, lat: Number(a.y), lng: Number(a.x), source: "ncp-geocode" });
    }
  }
  if (!out.length) {
    // Free fallback so the app works before any search key is added.
    const r = await fetch(
      `https://photon.komoot.io/api/?limit=5&lat=37.5665&lon=126.978&bbox=126.5,37.2,127.5,37.9&q=${encodeURIComponent(q)}`,
      { headers: UA },
    );
    if (r.ok) {
      const j = await r.json();
      for (const f of j.features ?? []) {
        const p = f.properties;
        out.push({
          name: p.name || p.street || q,
          address: [p.district, p.city, p.street, p.housenumber].filter(Boolean).join(" "),
          lng: f.geometry.coordinates[0],
          lat: f.geometry.coordinates[1],
          source: "photon",
        });
      }
    }
  }
  return out;
}

export type Area = { polygons: LngLat[][][]; method: string; note?: string };

/**
 * Reachable areas from Valhalla (car, motorcycle, walk), one per contour time (up to 4).
 * Returned largest-last, so the last one is the full area.
 */
export async function valhallaIsochrones(lat: number, lng: number, mode: Mode, times: number[]): Promise<{ minutes: number; area: Area }[]> {
  const costing = mode === "car" ? "auto" : mode === "motorcycle" ? "motorcycle" : "pedestrian";
  const sorted = [...new Set(times.map((t) => Math.max(1, Math.round(t))))].sort((a, b) => a - b).slice(-4);
  const body = { locations: [{ lat, lon: lng }], costing, contours: sorted.map((time) => ({ time })), polygons: true, denoise: 0.6, generalize: 120 };
  const r = await fetch(`${VALHALLA()}/isochrone?json=${encodeURIComponent(JSON.stringify(body))}`, { headers: UA, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`Valhalla isochrone failed (${r.status})`);
  const j = await r.json();
  const byTime = new Map<number, LngLat[][][]>();
  for (const f of j.features ?? []) {
    const t = Math.round(f.properties?.contour ?? sorted[sorted.length - 1]);
    const g = f.geometry;
    const list = byTime.get(t) ?? [];
    if (g.type === "Polygon") list.push(g.coordinates);
    else if (g.type === "MultiPolygon") list.push(...g.coordinates);
    byTime.set(t, list);
  }
  return sorted.map((minutes) => ({
    minutes,
    area: { polygons: byTime.get(minutes) ?? [], method: "valhalla", note: "Free-flow estimate from OpenStreetMap roads (no live traffic)." },
  }));
}

/** One leg of a route, for drawing on the map and listing as a step. `path` is [lng, lat] points. */
export type Segment = { kind: "walk" | "subway" | "bus" | "road"; label: string; minutes?: number; color: string; path: LngLat[] };
export type Trip = { minutes: number; km?: number; detail?: string; source: string; segments?: Segment[] };

/** Decode a Valhalla polyline6 shape into [lng, lat] points. */
export function decodePolyline6(s: string): LngLat[] {
  const out: LngLat[] = [];
  let i = 0, lat = 0, lng = 0;
  const next = () => {
    let r = 0, sh = 0, b: number;
    do {
      b = s.charCodeAt(i++) - 63;
      r |= (b & 0x1f) << sh;
      sh += 5;
    } while (b >= 0x20);
    return r & 1 ? ~(r >> 1) : r >> 1;
  };
  while (i < s.length) {
    lat += next();
    lng += next();
    out.push([lng / 1e6, lat / 1e6]);
  }
  return out;
}

// Seoul metro line colours by ODsay subwayCode; bus colours by ODsay bus type.
const LINE_COLOR: Record<number, string> = {
  1: "#0052A4", 2: "#00A84D", 3: "#EF7C1C", 4: "#00A5DE", 5: "#996CAC", 6: "#CD7C2F", 7: "#747F00", 8: "#E6186C", 9: "#BDB092",
  100: "#F5A200", 101: "#0090D2", 104: "#77C4A3", 107: "#6789CA", 108: "#0C8E72", 109: "#D4003B", 110: "#FDA600", 113: "#B7C452", 116: "#F5A200",
};
const BUS_COLOR: Record<number, string> = { 11: "#0068B7", 12: "#53B332", 13: "#F2B70A", 14: "#E60012", 15: "#E60012", 4: "#E60012" };

const matrixCache = new Map<string, { minutes: number; km: number } | null>();

/**
 * Road-network travel time from each point to one destination (Valhalla sources_to_targets), for car, motorcycle or walk.
 * The public server allows 100 locations per request, so points go in batches of 99 plus the destination.
 * Results are cached per ~10 m home, ~10 m destination and mode. Null where no route was found or the request failed.
 */
/**
 * Kakao Mobility (Kakao Navi) car directions: the same times as Kakao Map, with current traffic. Same REST key as the
 * Local API. Returns null when Kakao has no route or refuses.
 */
async function kakaoNavi(path: string, init?: RequestInit): Promise<any | null> {
  const r = await fetch(`https://apis-navi.kakaomobility.com${path}`, {
    ...init,
    headers: { Authorization: `KakaoAK ${env("KAKAO_REST_API_KEY")}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) {
    console.warn(`[kakao-navi] ${path}: HTTP ${r.status} ${(await r.text()).slice(0, 120)}`);
    return null;
  }
  return r.json();
}

/** One car trip by Kakao Navi; with `shape`, the route line and its main roads. */
export async function kakaoCarTrip(from: { lat: number; lng: number }, to: { lat: number; lng: number }, shape: boolean): Promise<Trip | null> {
  const j = await kakaoNavi(`/v1/directions?origin=${from.lng},${from.lat}&destination=${to.lng},${to.lat}&priority=RECOMMEND&summary=${!shape}`);
  const route = j?.routes?.[0];
  if (!route || route.result_code !== 0) return null;
  const s = route.summary;
  const trip: Trip = { minutes: Math.max(1, Math.round(s.duration / 60)), km: s.distance / 1000, source: "kakao" };
  if (shape) {
    const path: LngLat[] = [];
    const byLen = new Map<string, number>();
    for (const sec of route.sections ?? [])
      for (const road of sec.roads ?? []) {
        const v: number[] = road.vertexes ?? [];
        for (let i = 0; i + 1 < v.length; i += 2) path.push([v[i], v[i + 1]]);
        if (road.name) byLen.set(road.name, (byLen.get(road.name) ?? 0) + (road.distance ?? 0));
      }
    const top = [...byLen].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => n);
    const order = [...byLen.keys()].filter((n) => top.includes(n));
    trip.detail = order.length ? `via ${order.join(" → ")}` : undefined;
    trip.segments = [{ kind: "road", label: trip.detail ?? "Kakao Navi route", minutes: trip.minutes, color: "#007AFF", path }];
  }
  return trip;
}

const kakaoCarCache = new Map<string, { at: number; v: { minutes: number; km: number } | null }>();

/**
 * Car time from each home to the workplace by Kakao Navi (with current traffic), 30 homes per call (Kakao's
 * "many origins, one destination" route). Kakao only routes from places within 10 km of the destination, so farther
 * homes get null (the caller falls back to OpenStreetMap).
 * Cached for 15 minutes, since traffic changes.
 */
export async function kakaoCarMatrix(points: { lat: number; lng: number }[], to: { lat: number; lng: number }): Promise<({ minutes: number; km: number } | null)[]> {
  if (!has.kakao()) return points.map(() => null);
  const key = (p: { lat: number; lng: number }) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}|${to.lat.toFixed(4)},${to.lng.toFixed(4)}`;
  const fresh = (k: string) => {
    const c = kakaoCarCache.get(k);
    return c && Date.now() - c.at < 15 * 60_000;
  };
  const within = points.filter((p) => distanceKm(to.lat, to.lng, p.lat, p.lng) <= 9.8);
  const todo = [...new Map(within.map((p) => [key(p), p])).entries()].filter(([k]) => !fresh(k));
  const batches: [string, { lat: number; lng: number }][][] = [];
  for (let i = 0; i < todo.length; i += 30) batches.push(todo.slice(i, i + 30));
  await mapLimit(batches, 3, async (batch) => {
    const body = {
      destination: { x: to.lng, y: to.lat },
      origins: batch.map(([, p], i) => ({ x: p.lng, y: p.lat, key: String(i) })),
      radius: 10000,
      priority: "TIME",
    };
    const j = await kakaoNavi("/v1/origins/directions", { method: "POST", body: JSON.stringify(body) }).catch(() => null);
    if (!j) return;
    for (const r of j.routes ?? []) {
      const item = batch[Number(r.key)];
      if (!item) continue;
      const v = r.result_code === 0 && r.summary ? { minutes: Math.max(1, Math.round(r.summary.duration / 60)), km: r.summary.distance / 1000 } : null;
      kakaoCarCache.set(item[0], { at: Date.now(), v });
    }
  });
  return points.map((p) => (fresh(key(p)) ? kakaoCarCache.get(key(p))!.v : null));
}

export async function valhallaMatrix(
  points: { lat: number; lng: number }[],
  to: { lat: number; lng: number },
  mode: Exclude<Mode, "transit">,
): Promise<({ minutes: number; km: number } | null)[]> {
  const costing = mode === "car" ? "auto" : mode === "motorcycle" ? "motorcycle" : "pedestrian";
  const key = (p: { lat: number; lng: number }) => `${mode}|${p.lat.toFixed(4)},${p.lng.toFixed(4)}|${to.lat.toFixed(4)},${to.lng.toFixed(4)}`;
  const todo = [...new Set(points.map(key))].filter((k) => !matrixCache.has(k));
  const byKey = new Map(points.map((p) => [key(p), p]));
  const batches: string[][] = [];
  for (let i = 0; i < todo.length; i += 99) batches.push(todo.slice(i, i + 99));
  await mapLimit(batches, 2, async (keys) => {
    const sources = keys.map((k) => ({ lat: byKey.get(k)!.lat, lon: byKey.get(k)!.lng }));
    const body = { sources, targets: [{ lat: to.lat, lon: to.lng }], costing };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await fetch(`${VALHALLA()}/sources_to_targets`, { method: "POST", headers: { ...UA, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(25000) });
        if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 100)}`);
        const rows: { time: number | null; distance: number | null }[][] = (await r.json()).sources_to_targets ?? [];
        keys.forEach((k, i) => {
          const c = rows[i]?.[0];
          matrixCache.set(k, c?.time != null ? { minutes: Math.max(1, Math.round(c.time / 60)), km: c.distance ?? 0 } : null);
        });
        return;
      } catch (e) {
        if (attempt === 2) console.warn(`[valhalla] matrix ${mode}: ${String(e)}`);
        else await sleep(1000 * (attempt + 1));
      }
    }
  });
  return points.map((p) => matrixCache.get(key(p)) ?? null);
}

/** One trip time. Transit uses ODsay; car uses NCP Directions 5 (with traffic) if configured; otherwise Valhalla. */
export async function tripTime(from: { lat: number; lng: number }, to: { lat: number; lng: number }, mode: Mode, shape = false): Promise<Trip | null> {
  if (mode === "car" && has.ncp() && !shape) {
    const url = `https://maps.apigw.ntruss.com/map-direction/v1/driving?start=${from.lng},${from.lat}&goal=${to.lng},${to.lat}&option=traoptimal`;
    const r = await fetch(url, { headers: { "x-ncp-apigw-api-key-id": env("NCP_MAP_KEY_ID"), "x-ncp-apigw-api-key": env("NCP_MAP_KEY") } });
    if (r.ok) {
      const j = await r.json();
      const s = j.route?.traoptimal?.[0]?.summary;
      if (s) return { minutes: Math.round(s.duration / 60000), km: s.distance / 1000, source: "naver-directions" };
    }
  }
  if (mode === "transit") return odsayTrip(from, to);
  if (mode === "car" && has.kakao()) {
    const k = await kakaoCarTrip(from, to, shape).catch(() => null);
    if (k) return k;
  }
  const costing = mode === "car" ? "auto" : mode === "motorcycle" ? "motorcycle" : "pedestrian";
  const body = { locations: [{ lat: from.lat, lon: from.lng }, { lat: to.lat, lon: to.lng }], costing, directions_type: shape ? "maneuvers" : "none", language: "ko-KR" };
  const r = await fetch(`${VALHALLA()}/route?json=${encodeURIComponent(JSON.stringify(body))}`, { headers: UA, signal: AbortSignal.timeout(15000) });
  if (!r.ok) return null;
  const j = await r.json();
  const s = j.trip?.summary;
  if (!s) return null;
  const trip: Trip = { minutes: Math.max(1, Math.round(s.time / 60)), km: s.length, source: "valhalla" };
  const leg = j.trip?.legs?.[0];
  if (shape && leg?.shape) {
    // Name the roads that carry most of the trip, in the order you meet them.
    const byLen = new Map<string, number>();
    for (const m of leg.maneuvers ?? []) for (const n of (m.street_names ?? []).slice(0, 1)) byLen.set(n, (byLen.get(n) ?? 0) + (m.length ?? 0));
    const top = [...byLen].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => n);
    const order = [...byLen.keys()].filter((n) => top.includes(n));
    trip.detail = order.length ? `via ${order.join(" → ")}` : undefined;
    trip.segments = [{ kind: mode === "walk" ? "walk" : "road", label: trip.detail ?? "Road route", minutes: trip.minutes, color: mode === "walk" ? "#8E8E93" : "#007AFF", path: decodePolyline6(leg.shape) }];
  }
  return trip;
}

const SUBWAY = 1, BUS = 2, WALK = 3;

const tripCache = new Map<string, Promise<Trip | null>>();

/** ODsay trip, cached per ~100 m start/end so repeated clicks and probes don't spend the daily quota again. */
export function odsayTrip(from: { lat: number; lng: number }, to: { lat: number; lng: number }): Promise<Trip | null> {
  if (!has.odsay()) return Promise.resolve(null);
  const k = [from.lat, from.lng, to.lat, to.lng].map((x) => x.toFixed(3)).join(",");
  if (!tripCache.has(k)) tripCache.set(k, odsayFetch(from, to).catch((e) => (tripCache.delete(k), Promise.reject(e))));
  return tripCache.get(k)!;
}

let odsayPausedUntil = 0;

async function odsayFetch(from: { lat: number; lng: number }, to: { lat: number; lng: number }): Promise<Trip | null> {
  const url = `https://api.odsay.com/v1/api/searchPubTransPathT?SX=${from.lng}&SY=${from.lat}&EX=${to.lng}&EY=${to.lat}&apiKey=${encodeURIComponent(env("ODSAY_API_KEY"))}`;
  // ODsay kept refusing a moment ago (usually the day's free calls are used up): don't wait on it again for a while.
  if (Date.now() < odsayPausedUntil) throw new Error("ODsay: paused after too many requests");
  let j: any = null;
  let err: any = null;
  // ODsay answers 429 "Too Many Requests" to bursts (and when the day's calls are used up): wait and retry, then give
  // up with an error, so the failure is not cached as "no route".
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (r.status === 429) err = { code: 429, message: "Too Many Requests" };
    else {
      if (!r.ok) return null;
      j = await r.json();
      err = Array.isArray(j.error) ? j.error[0] : j.error;
    }
    if (String(err?.code) !== "429") break;
    if (attempt === 0) await new Promise((res) => setTimeout(res, 1000));
  }
  if (String(err?.code) === "429") {
    odsayPausedUntil = Date.now() + 10 * 60_000;
    console.warn("[odsay] code 429: Too Many Requests; not calling ODsay for 10 minutes");
    throw new Error("ODsay: too many requests");
  }
  if (err) {
    // code -98: start and end are within 700 m. Walking is the answer there.
    if (String(err.code) === "-98") return { minutes: Math.ceil(700 / 70), detail: "Walk (under 700 m)", source: "odsay" };
    console.warn(`[odsay] code ${err.code}: ${err.message ?? err.msg ?? ""}`);
    return null;
  }
  const paths = j.result?.path ?? [];
  if (!paths.length) return null;
  const best = paths.reduce((a: any, b: any) => (b.info.totalTime < a.info.totalTime ? b : a));
  const legs = (best.subPath ?? [])
    .filter((s: any) => s.trafficType !== WALK)
    .map((s: any) =>
      s.trafficType === SUBWAY ? `🚇 ${s.lane?.[0]?.name ?? "Subway"}` : s.trafficType === BUS ? `🚌 ${s.lane?.[0]?.busNo ?? "Bus"}` : "",
    )
    .filter(Boolean);
  return {
    minutes: best.info.totalTime,
    km: best.info.totalDistance / 1000,
    detail: `${legs.join(" → ") || "Walk"} · ₩${best.info.payment ?? "?"}`,
    source: "odsay",
    segments: odsaySegments(best.subPath ?? [], from, to),
  };
}

/** ODsay legs as map segments: stations give the transit lines; walks join the previous stop to the next one. */
function odsaySegments(sub: any[], from: { lat: number; lng: number }, to: { lat: number; lng: number }): Segment[] {
  const pt = (x: any, y: any): LngLat | null => (Number.isFinite(Number(x)) && Number.isFinite(Number(y)) && x != null ? [Number(x), Number(y)] : null);
  const startOf = (s: any): LngLat | null => pt(s?.startX, s?.startY) ?? pt(s?.passStopList?.stations?.[0]?.x, s?.passStopList?.stations?.[0]?.y);
  const out: Segment[] = [];
  let prev: LngLat = [from.lng, from.lat];
  sub.forEach((s, i) => {
    if (s.trafficType === WALK) {
      const next = i + 1 < sub.length ? startOf(sub[i + 1]) : ([to.lng, to.lat] as LngLat);
      if (!s.distance && !s.sectionTime) return;
      out.push({ kind: "walk", label: `Walk ${s.distance ?? "?"} m`, minutes: s.sectionTime, color: "#8E8E93", path: next ? [prev, next] : [prev] });
      if (next) prev = next;
      return;
    }
    const lane = s.lane?.[0] ?? {};
    const st = (s.passStopList?.stations ?? []).map((x: any) => pt(x.x, x.y)).filter(Boolean) as LngLat[];
    const path = st.length ? st : ([startOf(s), pt(s.endX, s.endY)].filter(Boolean) as LngLat[]);
    const stops = s.stationCount ? ` (${s.stationCount} stops)` : "";
    const where = s.startName && s.endName ? ` · ${s.startName} → ${s.endName}` : "";
    if (s.trafficType === SUBWAY)
      out.push({ kind: "subway", label: `${lane.name ?? "Subway"}${where}${stops}`, minutes: s.sectionTime, color: LINE_COLOR[lane.subwayCode] ?? "#555", path });
    else
      out.push({ kind: "bus", label: `Bus ${lane.busNo ?? ""}${where}${stops}`, minutes: s.sectionTime, color: BUS_COLOR[lane.type] ?? "#33A23D", path });
    if (path.length) prev = path[path.length - 1];
  });
  return out;
}

export type TransitRay = { bearing: number; samples: { km: number; min: number }[] };
export type TransitResult = { area: Area; rays: TransitRay[] | null; kmh: number; failed?: number };

/**
 * Transit reachable area. Naver has no transit isochrone, so we probe ODsay along 8 directions
 * at 3 distances each (24 calls, cached), find how far you get in time on each ray, and join the points.
 * Without an ODsay key we fall back to a rough circle (about 18 km/h door to door).
 */
const probeCache = new Map<string, Promise<TransitResult>>();

/**
 * `probe: false` skips ODsay and returns the rough circle: used when transit is not the chosen mode, so a car or walk
 * search spends no ODsay calls (the free Basic plan allows only 30 a day). Probe results are cached per place and time.
 */
export function transitArea(lat: number, lng: number, minutes: number, probe = true): Promise<TransitResult> {
  if (!probe || !has.odsay()) return Promise.resolve(transitCircle(lat, lng, minutes, has.odsay()));
  const k = `${lat.toFixed(3)},${lng.toFixed(3)},${minutes}`;
  if (!probeCache.has(k))
    probeCache.set(
      k,
      transitProbe(lat, lng, minutes).then(
        // Keep a probe only if every ODsay call worked; otherwise try again on the next search.
        (r) => (r.failed && probeCache.delete(k), r),
        (e) => (probeCache.delete(k), Promise.reject(e)),
      ),
    );
  return probeCache.get(k)!;
}

function transitCircle(lat: number, lng: number, minutes: number, odsayAvailable: boolean): TransitResult {
  const kmh = 18;
  const radius = (kmh * minutes) / 60;
  const ring: LngLat[] = [];
  for (let b = 0; b <= 360; b += 10) {
    const p = destination(lat, lng, b, radius);
    ring.push([p.lng, p.lat]);
  }
  const note = odsayAvailable
    ? "Transit: the area and the list times (~) are rough estimates (about 18 km/h door to door). Click a home for its real ODsay subway and bus route."
    : "Transit: rough circle. Add an ODsay key for real subway and bus times.";
  return { area: { polygons: [[ring]], method: "estimate", note }, rays: null, kmh };
}

/** Minutes to reach a stop and wait, used as the transit time at 0 km. */
const ACCESS_MIN = 5;

async function transitProbe(lat: number, lng: number, minutes: number): Promise<TransitResult> {
  const kmh = 18;
  const bearings = [0, 45, 90, 135, 180, 225, 270, 315];
  const maxKm = Math.min(minutes * 0.42, 28);
  const jobs = bearings.flatMap((b) => [1 / 3, 2 / 3, 1].map((f) => ({ b, km: maxKm * f })));
  // Two at a time: more at once makes ODsay answer 429 Too Many Requests.
  const results = await mapLimit(jobs, 2, async (job) => {
    const p = destination(lat, lng, job.b, job.km);
    const t = await odsayTrip({ lat, lng }, p).catch(() => null);
    return { ...job, min: t?.minutes ?? null };
  });
  const rays: TransitRay[] = bearings.map((b) => ({
    bearing: b,
    // 0 km is about 5 minutes, not 0: walking to a stop and waiting take time. A direction whose ODsay calls all
    // failed uses the rough door-to-door speed instead of collapsing to nothing.
    samples: (() => {
      const real = results.filter((r) => r.b === b && r.min !== null).map((r) => ({ km: r.km, min: r.min! }));
      const got = real.length ? real : [1 / 3, 2 / 3, 1].map((f) => ({ km: maxKm * f, min: ACCESS_MIN + ((maxKm * f) / kmh) * 60 }));
      return [{ km: 0, min: ACCESS_MIN }, ...got].sort((x, y) => x.km - y.km);
    })(),
  }));
  const failed = results.filter((r) => r.min === null).length;
  const ring: LngLat[] = rays.map((ray) => {
    let reach = 0;
    const s = ray.samples;
    for (let i = 1; i < s.length; i++) {
      if (s[i].min <= minutes) reach = s[i].km;
      else {
        reach = s[i - 1].km + ((s[i].km - s[i - 1].km) * Math.max(minutes - s[i - 1].min, 0)) / Math.max(s[i].min - s[i - 1].min, 1);
        break;
      }
    }
    const p = destination(lat, lng, ray.bearing, Math.max(reach, 0.5));
    return [p.lng, p.lat];
  });
  ring.push(ring[0]);
  const note = failed
    ? `Approximate transit area: ${failed} of ${jobs.length} ODsay test trips failed (too many requests or today's limit), so some directions use a rough 18 km/h estimate.`
    : "Approximate transit area, built from ODsay trip times in 8 directions.";
  return { area: { polygons: [[ring]], method: "odsay-probe", note }, rays, kmh, failed };
}

/** Estimated transit minutes from the workplace to a point, from the probe rays (or the rough speed). */
export function transitEstimate(origin: { lat: number; lng: number }, p: { lat: number; lng: number }, t: TransitResult): number {
  const d = distanceKm(origin.lat, origin.lng, p.lat, p.lng);
  // Rough estimate: time to reach a stop and wait, plus the distance at the door-to-door speed.
  if (!t.rays) return Math.max(1, Math.round(ACCESS_MIN + (d / t.kmh) * 60));
  const brg = bearingDeg(origin.lat, origin.lng, p.lat, p.lng);
  const minsOn = (ray: TransitRay) => {
    const s = ray.samples;
    for (let i = 1; i < s.length; i++)
      if (d <= s[i].km) return s[i - 1].min + ((s[i].min - s[i - 1].min) * (d - s[i - 1].km)) / Math.max(s[i].km - s[i - 1].km, 0.01);
    const last = s[s.length - 1];
    return last.km > 0 ? (last.min / last.km) * d : (d / t.kmh) * 60;
  };
  const i = Math.floor(brg / 45) % 8;
  const j = (i + 1) % 8;
  const w = (brg - i * 45) / 45;
  return Math.max(1, Math.round(minsOn(t.rays[i]) * (1 - w) + minsOn(t.rays[j]) * w));
}

function bearingDeg(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const r = Math.PI / 180;
  const y = Math.sin((lng2 - lng1) * r) * Math.cos(lat2 * r);
  const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lng2 - lng1) * r);
  return ((Math.atan2(y, x) / r) + 360) % 360;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}

export type Home = { id: string; name: string; lat: number; lng: number; kind: string };

/** Named apartment complexes and residential areas from OpenStreetMap inside a bounding box. */
export async function homesInBox(b: { s: number; w: number; n: number; e: number }): Promise<Home[]> {
  const box = `${b.s},${b.w},${b.n},${b.e}`;
  const q = `[out:json][timeout:40];
(
  way["landuse"="residential"]["name"](${box});
  relation["landuse"="residential"]["name"](${box});
  way["building"="apartments"]["name"](${box});
);
out center tags 4000;`;
  const r = await fetch(OVERPASS(), {
    method: "POST",
    headers: { ...UA, "Content-Type": "application/x-www-form-urlencoded" },
    body: "data=" + encodeURIComponent(q),
  });
  if (!r.ok) throw new Error(`Overpass failed (${r.status})`);
  const j = await r.json();
  const seen = new Set<string>();
  const homes: Home[] = [];
  for (const el of j.elements ?? []) {
    const name: string = el.tags?.["name:ko"] || el.tags?.name;
    const c = el.center ?? (el.lat ? { lat: el.lat, lon: el.lon } : null);
    if (!name || !c) continue;
    if (/^\d+\s*동$/.test(name.trim())) continue; // single building numbers like "101동"
    const key = name.replace(/\s*\d+\s*동$/, "").trim();
    if (seen.has(key)) continue;
    seen.add(key);
    homes.push({ id: `${el.type}/${el.id}`, name: key, lat: c.lat, lng: c.lon, kind: el.tags?.building === "apartments" ? "apartment" : "residential" });
  }
  return homes;
}

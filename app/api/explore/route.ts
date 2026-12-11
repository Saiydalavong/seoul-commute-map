import { MODES, bbox, distanceKm, pointInPolygons, type LngLat, type Mode } from "@/lib/geo";
import { has, homesInBox, kakaoCarMatrix, transitArea, transitEstimate, valhallaIsochrones, valhallaMatrix, type Area } from "@/lib/providers";
import { HOUSING_TYPES, dealsFor, geocodeBuildings, groupBuildings, recentMonths, type Building, type HousingType } from "@/lib/housing";
import { nearSeoul, nearestGu, type Gu } from "@/lib/seoul";

export const maxDuration = 60;

type Body = { lat: number; lng: number; mode: Mode; minutes: number; types?: HousingType[]; months?: number };

/** Per-mode time band: the smallest contour that contains the point. */
type Bands = { times: number[]; polys: LngLat[][][][] };
function bandOf(b: Bands | null, lng: number, lat: number): number | null {
  if (!b) return null;
  for (let i = 0; i < b.times.length; i++) if (pointInPolygons(lng, lat, b.polys[i])) return b.times[i];
  return null; // farther than the largest contour
}

export async function POST(req: Request) {
  const body = (await req.json()) as Body;
  const { lat, lng } = body;
  const mode: Mode = MODES.includes(body.mode) ? body.mode : "transit";
  const minutes = Math.min(Math.max(Math.round(body.minutes || 30), 5), 60);
  const types = (body.types?.length ? body.types : HOUSING_TYPES).filter((t) => HOUSING_TYPES.includes(t));
  const months = recentMonths(Math.min(Math.max(body.months ?? 2, 1), 6));
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return Response.json({ error: "lat and lng are required" }, { status: 400 });

  const notes: string[] = [];
  // Seconds spent in each step, returned as `timings` (and logged) to see what is slow on the server.
  const t0 = Date.now();
  const timings: Record<string, number> = {};
  const lap = (k: string) => {
    timings[k] = Math.round((Date.now() - t0) / 100) / 10;
    console.log(`[explore] ${k} done at ${timings[k]} s`);
  };

  // 1. Reachable area of the selected mode (for the map and to pick districts). Contours at 1/4..4/4 of the time are
  //    kept only as a fallback when the per-home network time below cannot be computed.
  const quarter = [0.25, 0.5, 0.75, 1].map((f) => Math.max(5, Math.round(minutes * f)));
  const bands: Partial<Record<Mode, Bands>> = {};
  let area: Area | null = null;
  if (mode !== "transit") {
    try {
      const res = await valhallaIsochrones(lat, lng, mode, quarter);
      bands[mode] = { times: res.map((r) => r.minutes), polys: res.map((r) => r.area.polygons) };
      area = res[res.length - 1].area;
    } catch (e) {
      notes.push(`Could not get ${mode} area: ${String(e)}`);
    }
  }
  lap("area");
  // No ODsay probe: it cost 24 of the free plan's ~30 calls a day for every new workplace. The transit area and the
  // list times are an estimate; the real ODsay route loads when you click a home (1 call each).
  const transit = await transitArea(lat, lng, mode === "transit" ? minutes : 60, false);
  if (mode === "transit") area = transit.area;
  if (!area || !area.polygons.length) return Response.json({ error: "Could not compute the reachable area.", notes }, { status: 502 });
  if (area.note) notes.push(area.note);

  // 2. Which Seoul districts does the area cover? Sample a ~1 km grid inside it.
  const bb = bbox(area.polygons);
  const gus = new Map<string, Gu>();
  const stepLat = 0.009, stepLng = 0.0113;
  for (let y = bb.s; y <= bb.n; y += stepLat)
    for (let x = bb.w; x <= bb.e; x += stepLng)
      if (nearSeoul(y, x) && pointInPolygons(x, y, area.polygons)) {
        const g = nearestGu(y, x);
        gus.set(g.code, g);
      }
  if (nearSeoul(lat, lng)) gus.set(nearestGu(lat, lng).code, nearestGu(lat, lng));
  let guList = [...gus.values()];
  const MAX_GU = 12;
  if (guList.length > MAX_GU) {
    guList.sort((a, b) => (a.lat - lat) ** 2 + (a.lng - lng) ** 2 - ((b.lat - lat) ** 2 + (b.lng - lng) ** 2));
    guList = guList.slice(0, MAX_GU);
    notes.push(`The area covers many districts, so prices are loaded for the ${MAX_GU} closest to your workplace.`);
  }
  if (Math.min(bb.s) < 37.42 || bb.n > 37.71 || bb.w < 126.76 || bb.e > 127.19)
    notes.push("Housing prices cover Seoul only for now; parts of Gyeonggi and Incheon inside the area are not listed.");

  // 3. Housing: real transactions (data.go.kr) placed with Kakao (or NCP) geocoding. Fallback: named complexes from OpenStreetMap.
  // Candidates: inside the transit area, or (road modes) inside the area's box with a ~1 km margin, because the
  // drawn area is smoothed; the network time below decides which of them are really within reach.
  const margin = 0.01;
  // Transit: every home within the farthest distance transit could cover (the drawn shape is only approximate); each
  // home's own time estimate below decides. Road modes: the area's box plus a margin; the network time decides.
  const transitKm = Math.min(minutes * 0.5, 30);
  const candidate = (lng_: number, lat_: number) =>
    mode === "transit"
      ? distanceKm(lat, lng, lat_, lng_) <= transitKm
      : lat_ >= bb.s - margin && lat_ <= bb.n + margin && lng_ >= bb.w - margin && lng_ <= bb.e + margin;
  let homes: (Building & { lat: number; lng: number })[] = [];
  let housingSource = "molit";
  if (process.env.DATA_GO_KR_KEY && has.geocoder()) {
    lap("transitArea");
    const deals = await dealsFor(guList, types, months);
    lap("prices");
    const placed = await geocodeBuildings(groupBuildings(deals));
    lap("geocode");
    homes = placed.filter((b) => candidate(b.lng!, b.lat!)) as typeof homes;
    if (!deals.length) notes.push("No transactions came back from data.go.kr. Check the DATA_GO_KR_KEY and that the 6 transaction APIs are approved.");
  } else {
    housingSource = "osm";
    notes.push("Add DATA_GO_KR_KEY and KAKAO_REST_API_KEY to see prices. Showing named apartment complexes from OpenStreetMap for now.");
    try {
      const osm = await homesInBox(bb);
      homes = osm
        .filter((h) => candidate(h.lng, h.lat))
        .map((h) => ({ key: h.id, type: "apartment", name: h.name, address: "", gu: nearestGu(h.lat, h.lng).ko, dong: "", deals: 0, lat: h.lat, lng: h.lng }));
    } catch (e) {
      notes.push(`Could not load buildings from OpenStreetMap: ${String(e)}`);
    }
  }

  // 4. Commute from each home to the workplace by every mode.
  //    Car, motorbike, walk: road-network time for this exact home (Valhalla matrix, free-flow, no live traffic).
  //    Transit: estimate from the ODsay probe (or ~18 km/h); the exact ODsay trip loads when you click a home.
  const work = { lat, lng };
  const roadModes = ["car", "motorcycle", "walk"] as const;
  lap("homes");
  const [net, kakaoCar] = await Promise.all([
    Promise.all(roadModes.map(async (m) => [m, await valhallaMatrix(homes, work, m).catch(() => homes.map(() => null))] as const)).then(
      (e) => Object.fromEntries(e) as Record<(typeof roadModes)[number], ({ minutes: number; km: number } | null)[]>,
    ),
    // Car: Kakao Navi with current traffic (same as Kakao Map) where it answers; OpenStreetMap otherwise.
    kakaoCarMatrix(homes, work).catch(() => homes.map(() => null)),
  ]);
  const carByKakao = kakaoCar.filter(Boolean).length;
  net.car = net.car.map((v, i) => kakaoCar[i] ?? v);
  if (carByKakao && mode === "car") notes.splice(notes.indexOf(area.note ?? ""), area.note ? 1 : 0, "The outline is drawn from OpenStreetMap roads (no traffic); each home's car time is from Kakao Navi.");
  if (carByKakao) notes.push(`Car times: Kakao Navi with current traffic for ${carByKakao} of ${homes.length} homes${carByKakao < homes.length ? " (farther than 10 km: OpenStreetMap, no traffic)" : ""}.`);
  const failed = roadModes.filter((m) => homes.length && net[m].every((x) => x === null));
  if (failed.length) notes.push(`Could not get road-network times for ${failed.join(", ")}; showing time bands instead.`);
  let list = homes.map((h, i) => {
    const commute = {} as Record<Mode, number | null>;
    const km = {} as Record<Mode, number | null>;
    const exact = {} as Record<Mode, boolean>;
    for (const m of roadModes) {
      const n = net[m][i];
      commute[m] = n ? n.minutes : bandOf(bands[m] ?? null, h.lng, h.lat);
      km[m] = n ? Math.round(n.km * 10) / 10 : null;
      exact[m] = !!n;
    }
    // Transit estimate, but never slower than just walking there (for homes close to work, walking is the answer).
    const est = transitEstimate(work, h, transit);
    commute.transit = exact.walk && commute.walk != null ? Math.min(est, commute.walk) : est;
    km.transit = null;
    exact.transit = false;
    return { ...h, commute, km, exact, src: { car: kakaoCar[i] ? "kakao" : "osm" } };
  });
  // Keep homes by their own commute time: network time for road modes (or, without one, inside the drawn area), and
  // the per-home estimate for transit.
  if (mode === "transit") list = list.filter((h) => h.commute.transit != null && h.commute.transit <= minutes);
  else list = list.filter((h) => (h.exact[mode] ? h.commute[mode]! <= minutes : pointInPolygons(h.lng, h.lat, area!.polygons)));

  // 5. Summary by housing type.
  const summary = HOUSING_TYPES.map((t) => {
    const hs = list.filter((h) => h.type === t);
    const sales = hs.flatMap((h) => (h.sale ? [h.sale.median] : []));
    const jeonse = hs.flatMap((h) => (h.jeonse ? [h.jeonse.median] : []));
    const rent = hs.flatMap((h) => (h.monthly ? [h.monthly.medianRent] : []));
    const med = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : null);
    return { type: t, buildings: hs.length, deals: hs.reduce((s, h) => s + h.deals, 0), medianSale: med(sales), medianJeonse: med(jeonse), medianMonthlyRent: med(rent) };
  });

  lap("network");
  console.log(`[explore] ${mode} ${minutes} min, ${list.length} homes, seconds:`, JSON.stringify(timings));
  return Response.json({
    workplace: work,
    mode,
    minutes,
    area,
    // Nested areas, one per time band (smallest first), for shading the map like a heat map of commute time.
    areaBands: bands[mode] ? bands[mode]!.times.map((t, i) => ({ minutes: t, polygons: bands[mode]!.polys[i] })) : undefined,
    districts: guList.map((g) => g.ko),
    months,
    housingSource,
    summary,
    homes: list,
    bands: { car: bands.car?.times, motorcycle: bands.motorcycle?.times, walk: bands.walk?.times },
    timing: { car: "network", motorcycle: "network", walk: "network", transit: "estimate" },
    notes,
    timings,
  });
}


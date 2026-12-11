import { MODES, bbox, pointInPolygons, type LngLat, type Mode } from "@/lib/geo";
import { has, homesInBox, transitArea, transitEstimate, valhallaIsochrones, type Area } from "@/lib/providers";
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

  // 1. Reachable areas. The selected mode gets contours ending at the chosen time; other modes get 15/30/45/60 bands.
  const quarter = [0.25, 0.5, 0.75, 1].map((f) => Math.max(5, Math.round(minutes * f)));
  const bands: Partial<Record<Mode, Bands>> = {};
  let area: Area | null = null;
  for (const m of ["car", "motorcycle", "walk"] as const) {
    try {
      const res = await valhallaIsochrones(lat, lng, m, m === mode ? quarter : [15, 30, 45, 60]);
      bands[m] = { times: res.map((r) => r.minutes), polys: res.map((r) => r.area.polygons) };
      if (m === mode) area = res[res.length - 1].area;
    } catch (e) {
      notes.push(`Could not get ${m} area: ${String(e)}`);
    }
  }
  const transit = await transitArea(lat, lng, mode === "transit" ? minutes : 60, mode === "transit");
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
  let homes: (Building & { lat: number; lng: number })[] = [];
  let housingSource = "molit";
  if (process.env.DATA_GO_KR_KEY && has.geocoder()) {
    const deals = await dealsFor(guList, types, months);
    const placed = await geocodeBuildings(groupBuildings(deals));
    homes = placed.filter((b) => pointInPolygons(b.lng!, b.lat!, area!.polygons)) as typeof homes;
    if (!deals.length) notes.push("No transactions came back from data.go.kr. Check the DATA_GO_KR_KEY and that the 6 transaction APIs are approved.");
  } else {
    housingSource = "osm";
    notes.push("Add DATA_GO_KR_KEY and KAKAO_REST_API_KEY to see prices. Showing named apartment complexes from OpenStreetMap for now.");
    try {
      const osm = await homesInBox(bb);
      homes = osm
        .filter((h) => pointInPolygons(h.lng, h.lat, area!.polygons))
        .map((h) => ({ key: h.id, type: "apartment", name: h.name, address: "", gu: nearestGu(h.lat, h.lng).ko, dong: "", deals: 0, lat: h.lat, lng: h.lng }));
    } catch (e) {
      notes.push(`Could not load buildings from OpenStreetMap: ${String(e)}`);
    }
  }

  // 4. Commute from each home by every mode (estimates; exact times load when you click a home).
  const work = { lat, lng };
  const list = homes.map((h) => ({
    ...h,
    commute: {
      car: bandOf(bands.car ?? null, h.lng, h.lat),
      motorcycle: bandOf(bands.motorcycle ?? null, h.lng, h.lat),
      walk: bandOf(bands.walk ?? null, h.lng, h.lat),
      transit: transitEstimate(work, h, transit),
    },
  }));

  // 5. Summary by housing type.
  const summary = HOUSING_TYPES.map((t) => {
    const hs = list.filter((h) => h.type === t);
    const sales = hs.flatMap((h) => (h.sale ? [h.sale.median] : []));
    const jeonse = hs.flatMap((h) => (h.jeonse ? [h.jeonse.median] : []));
    const rent = hs.flatMap((h) => (h.monthly ? [h.monthly.medianRent] : []));
    const med = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : null);
    return { type: t, buildings: hs.length, deals: hs.reduce((s, h) => s + h.deals, 0), medianSale: med(sales), medianJeonse: med(jeonse), medianMonthlyRent: med(rent) };
  });

  return Response.json({
    workplace: work,
    mode,
    minutes,
    area,
    districts: guList.map((g) => g.ko),
    months,
    housingSource,
    summary,
    homes: list,
    bands: { car: bands.car?.times, motorcycle: bands.motorcycle?.times, walk: bands.walk?.times },
    notes,
  });
}


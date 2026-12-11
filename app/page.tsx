"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

declare global {
  interface Window {
    kakao: any;
  }
}

type Mode = "car" | "motorcycle" | "transit" | "walk";
type HousingType = "apartment" | "villa" | "officetel";
type Place = { name: string; address: string; lat: number; lng: number };
type Home = {
  key: string;
  type: HousingType;
  name: string;
  address: string;
  gu: string;
  dong: string;
  buildYear?: number;
  medianAreaM2?: number;
  areaMin?: number;
  areaMax?: number;
  floorMin?: number;
  floorMax?: number;
  road?: string;
  subtype?: string;
  lastDeal?: string;
  recent?: { kind: "sale" | "jeonse" | "monthly"; amount: number; monthly?: number; areaM2: number; floor?: number; date: string; contract?: string }[];
  sale?: { median: number; min: number; max: number; count: number };
  jeonse?: { median: number; count: number };
  monthly?: { medianDeposit: number; medianRent: number; count: number };
  deals: number;
  lat: number;
  lng: number;
  commute: Record<Mode, number | null>;
  /** Road-network distance (km) for car / motorbike / walk. */
  km?: Record<Mode, number | null>;
  /** True where `commute` is this home's own network time; false = band or estimate. */
  exact?: Record<Mode, boolean>;
  /** Where the car time came from: Kakao Navi (current traffic) or OpenStreetMap (free-flow). */
  src?: { car?: "kakao" | "osm" };
};
type Segment = { kind: "walk" | "subway" | "bus" | "road"; label: string; minutes?: number; color: string; path: [number, number][] };
type Trip = { minutes: number; km?: number; detail?: string; source: string; segments?: Segment[] } | null;
type Trips = Partial<Record<Mode, Trip>>;
type Deal = "all" | "sale" | "jeonse" | "monthly";

const DEAL_INFO: Record<Deal, { label: string; unit: string }> = {
  all: { label: "All", unit: "" },
  sale: { label: "Buy 매매", unit: "억" },
  jeonse: { label: "Jeonse 전세", unit: "억" },
  monthly: { label: "Monthly 월세", unit: "만원 / month" },
};

/** The price (만원) used to filter, sort and label a home for one deal type. Monthly = rent per month. */
function dealPrice(h: Home, d: Deal): number | null {
  if (d === "sale") return h.sale?.median ?? null;
  if (d === "jeonse") return h.jeonse?.median ?? null;
  if (d === "monthly") return h.monthly?.medianRent ?? null;
  return h.sale?.median ?? h.jeonse?.median ?? h.monthly?.medianDeposit ?? null;
}

/** 만원 → "8.2억" or "8,500만" for the small map labels. */
function shortWon(m: number): string {
  return m >= 10000 ? `${(m / 10000).toFixed(m >= 100000 ? 0 : 1)}억` : `${Math.round(m).toLocaleString()}만`;
}

function pinLabel(h: Home, d: Deal): string {
  const mo = h.monthly && `${shortWon(h.monthly.medianDeposit)}/${Math.round(h.monthly.medianRent)}`;
  if (d === "sale") return h.sale ? shortWon(h.sale.median) : "";
  if (d === "jeonse") return h.jeonse ? shortWon(h.jeonse.median) : "";
  if (d === "monthly") return mo || "";
  if (h.sale) return shortWon(h.sale.median);
  if (h.jeonse) return `전 ${shortWon(h.jeonse.median)}`;
  return mo ? `월 ${mo}` : "";
}

/** Kakao Map directions link (opens in a new tab). */
function kakaoLink(h: Home, w: Place, m: Mode) {
  const by = m === "transit" ? "traffic" : m === "walk" ? "walk" : "car";
  const p = (n: string, lat: number, lng: number) => `${encodeURIComponent(n.replace(/[,/]/g, " "))},${lat},${lng}`;
  return `https://map.kakao.com/link/by/${by}/${p(h.name, h.lat, h.lng)}/${p(w.name, w.lat, w.lng)}`;
}

/** Best time we have for one home and mode: a fetched trip, the home's network time, or the band / estimate. */
function modeTime(h: Home, m: Mode, tr: Trips | "loading" | undefined, bands: number[] | undefined) {
  const t = tr && tr !== "loading" ? tr[m] : undefined;
  // ODsay answers "walk" for trips under 700 m; the home's network walk time is the better number there.
  if (m === "transit" && t?.detail?.startsWith("Walk (under") && h.exact?.walk && h.commute.walk != null)
    return { text: `${h.commute.walk} min`, km: h.km?.walk ?? undefined, detail: "Walk (under 700 m)", how: "OpenStreetMap roads (walk)" };
  if (t) return { text: `${t.minutes} min`, km: t.km, detail: t.detail, how: t.source === "odsay" ? "ODsay route" : t.source === "kakao" ? "Kakao Navi, live traffic" : "OpenStreetMap roads" };
  if (h.exact?.[m] && h.commute[m] != null)
    return { text: `${h.commute[m]} min`, km: h.km?.[m] ?? undefined, how: m === "car" && h.src?.car === "kakao" ? "Kakao Navi, live traffic" : "OpenStreetMap roads" };
  if (m === "transit" && tr === "loading") return { text: "…", how: "loading the ODsay route" };
  return { text: bandText(h.commute[m], bands, m), how: m === "transit" ? "rough estimate" : "time band" };
}
type Result = {
  mode: Mode;
  minutes: number;
  area: { polygons: [number, number][][][]; note?: string };
  areaBands?: { minutes: number; polygons: [number, number][][][] }[];
  districts: string[];
  months: string[];
  housingSource: "molit" | "osm";
  summary: { type: HousingType; buildings: number; deals: number; medianSale: number | null; medianJeonse: number | null; medianMonthlyRent: number | null }[];
  homes: Home[];
  bands: Partial<Record<Mode, number[]>>;
  notes: string[];
};

const MODE_INFO: Record<Mode, { icon: string; label: string }> = {
  car: { icon: "🚗", label: "Car" },
  motorcycle: { icon: "🛵", label: "Motorbike" },
  transit: { icon: "🚇", label: "Transit" },
  walk: { icon: "🚶", label: "Walk" },
};
const MODES = Object.keys(MODE_INFO) as Mode[];
const TYPE_INFO: Record<HousingType, { label: string; color: string; icon: string }> = {
  apartment: { label: "Apartment", color: "var(--apartment)", icon: "🏢" },
  villa: { label: "Villa", color: "var(--villa)", icon: "🏘️" },
  officetel: { label: "Officetel", color: "var(--officetel)", icon: "🏬" },
};
const TYPE_HEX: Record<HousingType, string> = { apartment: "#007AFF", villa: "#FF9500", officetel: "#AF52DE" };

/** 만원 → "8억 2,500만" */
function won(manwon?: number | null): string {
  if (manwon == null || !Number.isFinite(manwon)) return "–";
  if (manwon === 0) return "0";
  const eok = Math.floor(manwon / 10000);
  const rest = Math.round(manwon % 10000);
  if (!eok) return `${rest.toLocaleString()}만`;
  return rest ? `${eok}억 ${rest.toLocaleString()}만` : `${eok}억`;
}

/** List chip: exact network minutes, "~" for the transit estimate, "≤" for a time band. */
/** ["202611", "202610"] → "Oct – Nov 2026" (or "Dec 2025 – Jan 2026"). */
function monthRange(months: string[]): string {
  if (!months.length) return "";
  const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const f = (ym: string) => ({ m: M[Number(ym.slice(4)) - 1], y: ym.slice(0, 4) });
  const a = f(months[months.length - 1]), b = f(months[0]);
  if (months.length === 1) return `${a.m} ${a.y}`;
  return a.y === b.y ? `${a.m} – ${b.m} ${b.y}` : `${a.m} ${a.y} – ${b.m} ${b.y}`;
}

function chipText(h: Home, m: Mode, bands: number[] | undefined): string {
  if (h.exact?.[m] && h.commute[m] != null) return `${h.commute[m]} min`;
  return bandText(h.commute[m], bands, m);
}

function bandText(min: number | null, bands: number[] | undefined, mode: Mode): string {
  if (mode === "transit") return min == null ? "–" : `~${min} min`;
  if (min == null) return bands?.length ? `>${bands[bands.length - 1]} min` : "–";
  return `≤${min} min`;
}

export default function Page() {
  const mapEl = useRef<HTMLDivElement>(null);
  const map = useRef<any>(null);
  const overlays = useRef<any[]>([]);
  const homeMarkers = useRef<Map<string, any>>(new Map());
  // Pins that carry a price label, for hiding labels that would overlap (see declutter below).
  const labelPins = useRef<{ el: HTMLElement; key: string; lat: number; lng: number; w: number; rank: number }[]>([]);
  const focusKeys = useRef<Set<string>>(new Set());
  /**
   * Price labels: when two would overlap on screen, keep the one for the closer commute and show the other as a dot.
   * The chosen and compared homes always keep their label. Runs whenever the map stops moving.
   */
  const declutter = useCallback(() => {
    const m = map.current;
    if (!m || !window.kakao) return;
    const near = m.getLevel() <= 7;
    const proj = m.getProjection();
    const placed: [number, number, number, number][] = [];
    const items = [...labelPins.current].sort(
      (a, b) => Number(focusKeys.current.has(b.key)) - Number(focusKeys.current.has(a.key)) || a.rank - b.rank,
    );
    for (const p of items) {
      if (!near) {
        p.el.classList.remove("hide-lab");
        continue;
      }
      const pt = proj.containerPointFromCoords(new window.kakao.maps.LatLng(p.lat, p.lng));
      const box: [number, number, number, number] = [pt.x - p.w / 2 - 2, pt.y - 11, pt.x + p.w / 2 + 2, pt.y + 11];
      const hit = !focusKeys.current.has(p.key) && placed.some((q) => box[0] < q[2] && box[2] > q[0] && box[1] < q[3] && box[3] > q[1]);
      p.el.classList.toggle("hide-lab", hit);
      if (!hit) placed.push(box);
    }
  }, []);
  const declutterRef = useRef(declutter);
  const workMarker = useRef<any>(null);

  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState("");
  const [query, setQuery] = useState("");
  const [places, setPlaces] = useState<Place[]>([]);
  const [work, setWork] = useState<Place | null>(null);
  const [mode, setMode] = useState<Mode>("transit");
  const [minutes, setMinutes] = useState(30);
  const [types, setTypes] = useState<HousingType[]>(["apartment", "villa", "officetel"]);
  // Types loaded by the last search (the type filter can only show these until the next search).
  const [searchedTypes, setSearchedTypes] = useState<HousingType[]>([]);
  // Which filter drop-down on the map bar is open.
  const [openFilter, setOpenFilter] = useState<"mode" | "time" | "type" | "deal" | "year" | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!openFilter) return;
    const close = (e: PointerEvent) => {
      if (!barRef.current?.contains(e.target as Node)) setOpenFilter(null);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [openFilter]);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [sort, setSort] = useState<"commute" | "priceLow" | "priceHigh" | "deals">("commute");
  const [selected, setSelected] = useState<string | null>(null);
  // Up to two homes to compare side by side, and whether the compare panel is open.
  const [compare, setCompare] = useState<string[]>([]);
  const [showCompare, setShowCompare] = useState(false);
  const [trips, setTrips] = useState<Record<string, Trips | "loading">>({});
  const [deal, setDeal] = useState<Deal>("all");
  // Price range in 만원; null = no limit on that side (slider at its end).
  const [priceMin, setPriceMin] = useState<number | null>(null);
  const [priceMax, setPriceMax] = useState<number | null>(null);
  // Built-year range; null = no limit on that side.
  const [yearMin, setYearMin] = useState<number | null>(null);
  const [yearMax, setYearMax] = useState<number | null>(null);
  const [routeMode, setRouteMode] = useState<Mode>("transit");
  const [routes, setRoutes] = useState<Record<string, Trip | "loading">>({});
  const routeLines = useRef<any[]>([]);
  const fitted = useRef("");
  const popup = useRef<any>(null);
  const pickRef = useRef<(h: Home) => void>(() => {});

  // Load the Kakao Maps JavaScript SDK.
  useEffect(() => {
    const key = process.env.NEXT_PUBLIC_KAKAO_JS_KEY;
    if (!key) {
      setMapError("Add NEXT_PUBLIC_KAKAO_JS_KEY to show the Kakao map.");
      return;
    }
    if (window.kakao?.maps?.Map) return setMapReady(true);
    const s = document.createElement("script");
    s.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(key)}&autoload=false`;
    s.async = true;
    s.onload = () => {
      if (!window.kakao?.maps) return setMapError("Kakao map sign-in failed. Check the JavaScript key, that Kakao Map is turned on for the app, and that this site's URL is registered as a Web platform domain.");
      window.kakao.maps.load(() => setMapReady(true));
    };
    s.onerror = () => setMapError("Could not load the Kakao map. Check the JavaScript key and that this site's URL is registered in Kakao Developers.");
    document.head.appendChild(s);
  }, []);

  useEffect(() => {
    if (!mapReady || !mapEl.current || map.current) return;
    const { maps } = window.kakao;
    map.current = new maps.Map(mapEl.current, { center: new maps.LatLng(37.5665, 126.978), level: 8 });
    map.current.addControl(new maps.ZoomControl(), maps.ControlPosition.BOTTOMLEFT);
    // Click the map to set the workplace.
    maps.event.addListener(map.current, "click", (e: any) => {
      const lat = e.latLng.getLat(), lng = e.latLng.getLng();
      setWork({ name: "Dropped pin", address: `${lat.toFixed(5)}, ${lng.toFixed(5)}`, lat, lng });
    });
    // Price labels show when zoomed in (level 7 or closer); further out the pins are dots.
    const zoom = () => mapEl.current?.parentElement?.classList.toggle("near", map.current.getLevel() <= 7);
    maps.event.addListener(map.current, "zoom_changed", zoom);
    maps.event.addListener(map.current, "idle", () => declutterRef.current());
    zoom();
    // Kakao does not notice when its box changes size (window or panel resize); tell it, or tiles draw in only part of it.
    const ro = new ResizeObserver(() => map.current?.relayout());
    ro.observe(mapEl.current);
  }, [mapReady]);

  // Workplace marker.
  useEffect(() => {
    if (!map.current || !work) return;
    const { maps } = window.kakao;
    workMarker.current?.setMap(null);
    workMarker.current = new maps.CustomOverlay({
      position: new maps.LatLng(work.lat, work.lng),
      content: `<div class="work-pin">💼 ${escapeHtml(work.name)}</div>`,
      xAnchor: 0,
      yAnchor: 0,
      zIndex: 1000,
    });
    workMarker.current.setMap(map.current);
    map.current.panTo(new maps.LatLng(work.lat, work.lng));
  }, [work, mapReady]);

  async function search(e?: React.FormEvent) {
    e?.preventDefault();
    if (!query.trim()) return;
    const r = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
    const j = await r.json();
    setPlaces(j.places ?? []);
  }

  const searchId = useRef(0);
  async function explore() {
    if (!work) return;
    const id = ++searchId.current;
    setLoading(true);
    setSearchedTypes(types);
    setError("");
    setSelected(null);
    try {
      const r = await fetch("/api/explore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat: work.lat, lng: work.lng, mode, minutes, types }),
      });
      const j = await r.json();
      if (id !== searchId.current) return; // a newer search has started
      if (!r.ok) throw new Error(j.error || "Search failed");
      setResult(j);
    } catch (e) {
      if (id !== searchId.current) return;
      setError(String((e as Error).message || e));
      setResult(null);
    } finally {
      if (id === searchId.current) setLoading(false);
    }
  }
  // After a first search, changing the mode or the time searches again by itself (after a short pause for the slider).
  const exploreRef = useRef(explore);
  exploreRef.current = explore;
  const hasResult = !!result;
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    if (!hasResult) return;
    const t = setTimeout(() => exploreRef.current(), 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, minutes]);

  /**
   * Price slider scale for the chosen deal, from the homes found: lowest price up to the 95th percentile, so a few very
   * expensive homes don't squeeze the slider; the top end means "and above". Steps: 5,000만 (0.5억), or 5만 a month.
   */
  const priceScale = useMemo(() => {
    if (deal === "all") return null;
    const step = deal === "monthly" ? 5 : 5000;
    const v = (result?.homes ?? []).map((h) => dealPrice(h, deal)).filter((x): x is number => x != null).sort((a, b) => a - b);
    // Before a search (or with no prices): a fixed range, 0–30억, or 0–300만 a month.
    if (!v.length) return { min: 0, max: deal === "monthly" ? 300 : 300000, step };
    const min = Math.floor(v[0] / step) * step;
    const max = Math.max(min + step, Math.ceil(v[Math.floor((v.length - 1) * 0.95)] / step) * step);
    return { min, max, step };
  }, [result, deal]);
  // A new deal type has different units, so start its range afresh (a new search keeps the range you set).
  useEffect(() => {
    setPriceMin(null);
    setPriceMax(null);
  }, [deal]);
  const priceText = (v: number) => (v === 0 ? "0" : deal === "monthly" ? `${Math.round(v).toLocaleString()}만` : won(v));

  // Homes that pass the deal type and price range (no prices with the OpenStreetMap fallback, so no filter there).
  const filtered = useMemo(() => {
    if (!result) return [];
    if (result.housingSource !== "molit") return result.homes;
    const lo = priceMin ?? -Infinity;
    const hi = priceMax ?? Infinity;
    const yearOn = yearMin != null || yearMax != null;
    return result.homes.filter((h) => {
      if (!types.includes(h.type)) return false;
      if (yearOn) {
        if (!h.buildYear) return false;
        if (yearMin != null && h.buildYear < yearMin) return false;
        if (yearMax != null && h.buildYear > yearMax) return false;
      }
      const p = dealPrice(h, deal);
      if (deal !== "all" && p == null) return false;
      if (deal === "all" || (lo === -Infinity && hi === Infinity)) return true;
      return p! >= lo && p! <= hi;
    });
  }, [result, deal, priceMin, priceMax, yearMin, yearMax, types]);

  // Draw the reachable area (and fit the map to it) when a new search comes back.
  const areaLines = useRef<any[]>([]);
  useEffect(() => {
    if (!map.current) return;
    const { maps } = window.kakao;
    areaLines.current.forEach((o) => o.setMap(null));
    areaLines.current = [];
    if (!result) return;
    const bounds = new maps.LatLngBounds();
    // Only the outline of the reachable area, no fill, so the map and the prices stay easy to read.
    for (const rings of result.area.polygons) {
      const path = rings.map((ring) => ring.map(([x, y]) => {
        const ll = new maps.LatLng(y, x);
        bounds.extend(ll);
        return ll;
      }));
      areaLines.current.push(
        new maps.Polygon({ map: map.current, path, fillOpacity: 0, strokeColor: "#34C759", strokeOpacity: 0.9, strokeWeight: 2, strokeStyle: "dash" }),
      );
    }
    if (result.area.polygons.length) map.current.setBounds(bounds, 30, 30, 30, 30);
  }, [result, mapReady]);

  // Home pins: a dot in the housing-type colour, with the price label when zoomed in.
  useEffect(() => {
    if (!map.current) return;
    const { maps } = window.kakao;
    overlays.current.forEach((o) => o.setMap(null));
    overlays.current = [];
    homeMarkers.current.clear();
    labelPins.current = [];
    if (!result) return;
    for (const h of filtered) {
      const el = document.createElement("div");
      el.className = "pin";
      el.dataset.key = h.key;
      el.style.background = TYPE_HEX[h.type];
      el.title = h.name;
      const label = pinLabel(h, deal);
      if (label) {
        el.classList.add("lab");
        el.innerHTML = `<span>${escapeHtml(label)}</span>`;
        // Width of the label: about 6.5 px per character plus padding (no layout read needed).
        labelPins.current.push({ el, key: h.key, lat: h.lat, lng: h.lng, w: label.length * 6.5 + 14, rank: h.commute[result.mode] ?? 999 });
      }
      el.addEventListener("click", () => pickRef.current(h));
      const m = new maps.CustomOverlay({ position: new maps.LatLng(h.lat, h.lng), content: el, xAnchor: 0, yAnchor: 0, clickable: true });
      m.setMap(map.current);
      homeMarkers.current.set(h.key, m);
      overlays.current.push(m);
    }
    declutter();
  }, [filtered, deal, mapReady]);

  // When a home is chosen (or two are compared), fade the other pins so the chosen ones stand out.
  useEffect(() => {
    const box = mapEl.current?.parentElement;
    if (!box) return;
    const focus = new Set([...(selected ? [selected] : []), ...compare]);
    focusKeys.current = focus;
    box.classList.toggle("focus", focus.size > 0);
    box.querySelectorAll<HTMLElement>(".pin").forEach((el) => {
      const k = el.dataset.key ?? "";
      el.classList.toggle("on", focus.has(k));
      const ci = compare.indexOf(k);
      el.dataset.cmp = ci >= 0 ? "AB"[ci] : "";
    });
    declutter();
  }, [selected, compare, filtered, deal, mapReady]);
  // A new search clears the compare list.
  useEffect(() => {
    setCompare([]);
    setShowCompare(false);
  }, [result]);
  const toggleCompare = (k: string) =>
    setCompare((c) => (c.includes(k) ? c.filter((x) => x !== k) : [...c, k].slice(-2)));
  const cmpHomes = result ? compare.map((k) => result.homes.find((x) => x.key === k)).filter((x): x is Home => !!x) : [];
  const pick = useCallback(
    async (h: Home) => {
      setSelected(h.key);
      setRouteMode(result?.mode ?? "transit");
      document.getElementById(`home-${cssId(h.key)}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      if (map.current) map.current.panTo(new window.kakao.maps.LatLng(h.lat, h.lng));
      if (!work || trips[h.key]) return;
      // Road-network times are already known for each home; fetch the ODsay transit route (and any mode that is
      // still only a band).
      const need = MODES.filter((m) => m === "transit" || !h.exact?.[m]);
      setTrips((t) => ({ ...t, [h.key]: "loading" }));
      try {
        const r = await fetch(`/api/commute?home=${h.lat},${h.lng}&work=${work.lat},${work.lng}&modes=${need.join(",")}`);
        const j = await r.json();
        setTrips((t) => ({ ...t, [h.key]: j.trips ?? {} }));
      } catch {
        setTrips((t) => ({ ...t, [h.key]: {} }));
      }
    },
    [work, trips, result],
  );
  pickRef.current = pick;

  /**
   * The route to draw for a home: the transit trip comes with the click (ODsay legs); car, motorbike and walk routes
   * are fetched with shape=1 when their tab is chosen. Under 700 m ODsay only says "walk", so the walk route is used.
   */
  const routeFor = useCallback(
    (h: Home, m: Mode): { mode: Mode; trip: Trip | "loading" | undefined } => {
      if (m === "transit") {
        const tr = trips[h.key];
        if (tr === "loading" || tr === undefined) return { mode: m, trip: tr };
        const t = tr.transit ?? null;
        if (t && !t.segments?.length && t.detail?.startsWith("Walk")) return { mode: "walk", trip: routes[`${h.key}|walk`] };
        return { mode: m, trip: t };
      }
      return { mode: m, trip: routes[`${h.key}|${m}`] };
    },
    [trips, routes],
  );

  // Fetch the road route (line + main roads) for the chosen tab.
  useEffect(() => {
    if (!selected || !work || !result) return;
    const h = result.homes.find((x) => x.key === selected);
    if (!h) return;
    const { mode: m, trip } = routeFor(h, routeMode);
    if (m === "transit" || trip !== undefined) return;
    const k = `${h.key}|${m}`;
    setRoutes((r) => ({ ...r, [k]: "loading" }));
    fetch(`/api/commute?home=${h.lat},${h.lng}&work=${work.lat},${work.lng}&modes=${m}&shape=1`)
      .then((r) => r.json())
      .then((j) => setRoutes((r) => ({ ...r, [k]: j.trips?.[m] ?? null })))
      .catch(() => setRoutes((r) => ({ ...r, [k]: null })));
  }, [selected, routeMode, routeFor, work, result]);

  // Draw the route on the map: O = home (origin), D = workplace (destination).
  useEffect(() => {
    routeLines.current.forEach((o) => o.setMap(null));
    routeLines.current = [];
    if (!map.current || !result || !selected || !work) return;
    const h = result.homes.find((x) => x.key === selected);
    if (!h) return;
    const { mode: m, trip } = routeFor(h, routeMode);
    if (!trip || trip === "loading" || !trip.segments?.length) return;
    const { maps } = window.kakao;
    const bounds = new maps.LatLngBounds();
    for (const sg of trip.segments) {
      if (sg.path.length < 2) continue;
      const path = sg.path.map(([x, y]) => {
        const ll = new maps.LatLng(y, x);
        bounds.extend(ll);
        return ll;
      });
      const walk = sg.kind === "walk";
      routeLines.current.push(new maps.Polyline({ map: map.current, path, strokeWeight: walk ? 5 : 9, strokeColor: "#ffffff", strokeOpacity: 0.9 }));
      routeLines.current.push(
        new maps.Polyline({ map: map.current, path, strokeWeight: walk ? 3 : 5, strokeColor: sg.color, strokeOpacity: 0.95, strokeStyle: walk ? "shortdash" : "solid" }),
      );
    }
    for (const [lab, lat, lng] of [["O", h.lat, h.lng], ["D", work.lat, work.lng]] as const) {
      const ll = new maps.LatLng(lat, lng);
      bounds.extend(ll);
      const o = new maps.CustomOverlay({ position: ll, content: `<div class="od od-${lab}">${lab}</div>`, xAnchor: 0.5, yAnchor: 0.5, zIndex: 1500 });
      o.setMap(map.current);
      routeLines.current.push(o);
    }
    // Fit the whole route once per home and mode.
    const fk = `${h.key}|${m}`;
    if (fitted.current !== fk) {
      fitted.current = fk;
      // Leave room for the details panel: on the right on wide screens, at the bottom on narrow ones.
      const wide = (mapEl.current?.clientWidth ?? 1200) > 760;
      const hgt = mapEl.current?.clientHeight ?? 800;
      if (wide) map.current.setBounds(bounds, 60, 420, 60, 60);
      else map.current.setBounds(bounds, 40, 30, Math.round(hgt * 0.55), 30);
    }
  }, [selected, routeMode, routeFor, result, work, mapReady]);

  // Mark the selected home on the map with a ring (the details are in the fixed panel, not on the map).
  useEffect(() => {
    popup.current?.setMap(null);
    popup.current = null;
    if (!map.current || !result || !selected) return;
    const h = result.homes.find((x) => x.key === selected);
    if (!h) return;
    const { maps } = window.kakao;
    popup.current = new maps.CustomOverlay({ position: new maps.LatLng(h.lat, h.lng), content: '<div class="sel-ring"></div>', xAnchor: 0.5, yAnchor: 0.5, zIndex: 1400 });
    popup.current.setMap(map.current);
  }, [selected, result, mapReady]);

  const selHome = result && selected ? result.homes.find((x) => x.key === selected) ?? null : null;

  const homes = useMemo(() => {
    if (!result) return [];
    const price = (h: Home) => dealPrice(h, deal) ?? Infinity;
    const t = (h: Home) => h.commute[result.mode] ?? 999;
    const list = [...filtered];
    if (sort === "commute") list.sort((a, b) => t(a) - t(b));
    if (sort === "priceLow") list.sort((a, b) => price(a) - price(b));
    if (sort === "priceHigh") list.sort((a, b) => (price(b) === Infinity ? -1 : price(b)) - (price(a) === Infinity ? -1 : price(a)));
    if (sort === "deals") list.sort((a, b) => b.deals - a.deals);
    return list;
  }, [result, filtered, deal, sort]);

  const [shown, setShown] = useState(100);
  useEffect(() => setShown(100), [result, sort, deal, priceMin, priceMax, yearMin, yearMax]);

  // Filters shown in the bar on top of the map. They apply at once to the homes found (no new search needed).
  const typeCtl = (
    <>
          <div className="types">
            {(Object.keys(TYPE_INFO) as HousingType[]).map((t) => (
              <button
                key={t}
                className={`chip-btn ${types.includes(t) ? "on" : ""}`}
                onClick={() => setTypes((ts) => (ts.includes(t) ? ts.filter((x) => x !== t) : [...ts, t]))}
              >
                <span className="ti">{TYPE_INFO[t].icon}</span> {TYPE_INFO[t].label}
              </button>
            ))}
          </div>
      {result && types.some((t) => !searchedTypes.includes(t)) && <p className="sub">Press Find Homes to load the newly added types.</p>}
    </>
  );
  const dealCtl = (
    <>
          <div className="seg">
            {(Object.keys(DEAL_INFO) as Deal[]).map((d) => (
              <button
                key={d}
                className={`chip-btn ${deal === d ? "on" : ""}`}
                onClick={() => setDeal(d)}
              >
                {DEAL_INFO[d].label}
              </button>
            ))}
          </div>
          {deal === "all" ? (
            <p className="sub">Choose Buy, Jeonse or Monthly to filter by price. These filters apply at once, no new search needed.</p>
          ) : !priceScale ? null : (
            <DualSlider
              min={priceScale.min}
              max={priceScale.max}
              step={priceScale.step}
              lo={priceMin}
              hi={priceMax}
              setLo={setPriceMin}
              setHi={setPriceMax}
              name="price"
              text={(lo, hi, open) => `${priceText(lo)} – ${priceText(hi)}${open ? "+" : ""}`}
              note={deal === "monthly" ? "rent per month" : DEAL_INFO[deal].label.split(" ")[0] + " price"}
            />
          )}
    </>
  );
  const yearCtl = (
    <>
          <DualSlider
            min={YEAR_MIN}
            max={THIS_YEAR}
            step={1}
            lo={yearMin}
            hi={yearMax}
            setLo={setYearMin}
            setHi={setYearMax}
            name="built year"
            text={(lo, hi) => (yearMin == null && yearMax == null ? "Any year" : `${yearMin == null ? `${lo} or older` : lo} – ${hi}`)}
            note={(lo, hi) => yearMin == null && yearMax == null ? "Drag to set a range" : `${THIS_YEAR - hi}–${THIS_YEAR - lo}${yearMin == null ? "+" : ""} years old`}
          />
    </>
  );
  const modeCtl = (
    <div className="seg">
      {MODES.map((m) => (
        <button key={m} className={m === mode ? "on" : ""} onClick={() => setMode(m)}>
          {MODE_INFO[m].icon} {MODE_INFO[m].label}
        </button>
      ))}
    </div>
  );
  const timeCtl = (
    <div className="row">
      <input type="range" min={5} max={60} step={5} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} />
      <b>{minutes} min</b>
    </div>
  );
  const priceSet = deal !== "all" && (priceMin != null || priceMax != null);
  const yearSet = yearMin != null || yearMax != null;
  const typeSet = types.length < 3;
  const pills = [
    { k: "mode" as const, set: true, label: `${MODE_INFO[mode].icon} ${MODE_INFO[mode].label}`, title: "How you commute", ctl: modeCtl },
    { k: "time" as const, set: true, label: `⏱️ ${minutes} min`, title: "Max travel time", ctl: timeCtl },
    {
      k: "type" as const,
      set: typeSet,
      label: typeSet && types.length ? types.map((t) => `${TYPE_INFO[t].icon} ${TYPE_INFO[t].label}`).join(", ") : "🏠 All types",
      title: "Housing type",
      ctl: typeCtl,
    },
    {
      k: "deal" as const,
      set: deal !== "all",
      label:
        deal === "all"
          ? "💰 Deal & price"
          : `💰 ${DEAL_INFO[deal].label.split(" ")[0]}${priceSet && priceScale ? ` · ${priceText(priceMin ?? priceScale.min)} – ${priceText(priceMax ?? priceScale.max)}${priceMax == null ? "+" : ""}` : ""}`,
      title: "Deal type and price",
      ctl: dealCtl,
    },
    {
      k: "year" as const,
      set: yearSet,
      label: yearSet ? `🏗️ ${yearMin ?? `≤${YEAR_MIN}`} – ${yearMax ?? THIS_YEAR}` : "🏗️ Built year",
      title: "Built year",
      ctl: yearCtl,
    },
  ];
  const resetFilters = () => {
    setTypes(["apartment", "villa", "officetel"]);
    setDeal("all");
    setYearMin(null);
    setYearMax(null);
  };

  return (
    <div className="app">
      <aside className="side">
        <div className="hero">
          <h1>Seoul Commute</h1>
          <p className="sub">Homes you can reach from work, with prices and travel time by every mode.</p>
        </div>

        <div className="group">
          <label className="lbl">Workplace</label>
          <form onSubmit={search}>
            <input type="text" placeholder="Search a place, e.g. 강남역, 판교 테크노밸리" value={query} onChange={(e) => setQuery(e.target.value)} />
          </form>
          {places.length > 0 && (
            <div className="results">
              {places.map((p, i) => (
                <button
                  key={i}
                  onClick={() => {
                    setWork(p);
                    setPlaces([]);
                  }}
                >
                  {p.name}
                  <small>{p.address}</small>
                </button>
              ))}
            </div>
          )}
          <p className="sub">Or click the map to drop a pin.</p>
          {work && <div className="work">💼 <b>{work.name}</b> · {work.address}</div>}
        </div>

        <button className="go" disabled={!work || loading || !types.length} onClick={explore}>
          {loading ? "Searching…" : "Find Homes"}
        </button>

        {error && <div className="notes"><p>⚠️ {error}</p></div>}

        {result && (
          <>
            <div className="cards">
              {result.summary
                .filter((s) => types.includes(s.type))
                .map((s) => (
                  <div className="card" key={s.type}>
                    <span className="dot" style={{ background: TYPE_HEX[s.type] }} />
                    {TYPE_INFO[s.type].label}
                    <b>{s.buildings.toLocaleString()}</b>
                    {result.housingSource === "molit" ? (
                      <>
                        buildings · {s.deals.toLocaleString()} deals
                        <div>🏷️ Buy {won(s.medianSale)}</div>
                        <div>🔑 Jeonse {won(s.medianJeonse)}</div>
                        <div>📅 Rent {won(s.medianMonthlyRent)}/mo</div>
                      </>
                    ) : (
                      "complexes"
                    )}
                  </div>
                ))}
            </div>
            <div className="notes">
              <p>
                {MODE_INFO[result.mode].icon} {result.minutes} min area · districts: {result.districts.join(", ") || "–"}
                {result.housingSource === "molit" && ` · deals ${monthRange(result.months)}`}
              </p>
              {result.notes.map((n, i) => (
                <p key={i}>{n}</p>
              ))}
              <p>Times: 🚗 Kakao Navi with live traffic · 🛵 🚶 OpenStreetMap roads · 🚇 "~" is a rough estimate, click a home for the real route.</p>
              <p>Zoom in on the map to see prices on the pins{deal === "monthly" ? " (deposit / rent)" : ""}.</p>
            </div>
            <div className="toolbar">
              <span>
                {homes.length.toLocaleString()} homes{homes.length !== result.homes.length ? ` of ${result.homes.length.toLocaleString()}` : ""}
              </span>
              <select value={sort} onChange={(e) => setSort(e.target.value as any)}>
                <option value="commute">Shortest commute</option>
                <option value="priceLow">Lowest price</option>
                <option value="priceHigh">Highest price</option>
                <option value="deals">Most deals</option>
              </select>
            </div>
            <div className="list">
              {homes.slice(0, shown).map((h) => {
                const tr = trips[h.key];
                return (
                  <div key={h.key} id={`home-${cssId(h.key)}`} className={`home ${selected === h.key ? "sel" : ""}`} onClick={() => pick(h)}>
                    <h3>
                      <span className="badge" style={{ background: TYPE_HEX[h.type] }}>{TYPE_INFO[h.type].label}</span>
                      {h.name}
                    </h3>
                    <div className="meta">
                      {h.gu} {h.dong}
                      {h.medianAreaM2 ? ` · ${h.medianAreaM2.toFixed(0)} m² (${(h.medianAreaM2 / 3.3058).toFixed(0)}평)` : ""}
                      {h.buildYear ? ` · built ${h.buildYear}` : ""}
                    </div>
                    {result.housingSource === "molit" && (
                      <div className="prices">
                        {h.sale && <span>🏷️ Buy {won(h.sale.median)} <small>({h.sale.count} deals, {won(h.sale.min)} – {won(h.sale.max)})</small></span>}
                        {h.jeonse && <span>🔑 Jeonse {won(h.jeonse.median)} <small>({h.jeonse.count} deals)</small></span>}
                        {h.monthly && <span>📅 Monthly {won(h.monthly.medianDeposit)} / {won(h.monthly.medianRent)} <small>({h.monthly.count} deals)</small></span>}
                      </div>
                    )}
                    <div className="commute">
                      {MODES.map((m) => (
                        <span key={m} className={m === result.mode ? "main" : ""} title={MODE_INFO[m].label}>
                          {MODE_INFO[m].icon} {chipText(h, m, result.bands[m])}
                        </span>
                      ))}
                    </div>
                    {selected === h.key && tr && (
                      <div className="exact">
                        {MODES.map((m) => {
                          const t = modeTime(h, m, tr, result.bands[m]);
                          return (
                            <div key={m}>
                              {MODE_INFO[m].icon} <b>{t.text}</b>
                              {t.km != null ? ` · ${t.km.toFixed(1)} km` : ""}
                              {t.detail ? ` · ${t.detail}` : ""}
                              <small style={{ color: "var(--muted)" }}> ({t.how})</small>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
              {homes.length > shown && (
                <button className="chip-btn" onClick={() => setShown((s) => s + 100)}>
                  Show more ({homes.length - shown} left)
                </button>
              )}
            </div>
          </>
        )}
      </aside>
      <main className={`map ${selHome || showCompare ? "with-sheet" : ""}`}>
        <div ref={mapEl} />
        <div className="filterbar" ref={barRef}>
          {pills.map((p) => (
            <div key={p.k} className="fwrap">
              <button className={`fpill ${p.k === "mode" || p.k === "time" ? "main" : p.set ? "set" : ""} ${openFilter === p.k ? "open" : ""}`} onClick={() => setOpenFilter(openFilter === p.k ? null : p.k)}>
                {p.label} <span className="chev">▾</span>
              </button>
              {openFilter === p.k && (
                <div className="fpop">
                  <label className="lbl">{p.title}</label>
                  {p.ctl}
                  {(p.k === "mode" || p.k === "time") && <p className="sub">{result ? "The map updates by itself." : "Then press Find Homes."}</p>}
                </div>
              )}
            </div>
          ))}
          {(typeSet || deal !== "all" || yearSet) && (
            <button className="fpill reset" onClick={resetFilters}>Reset</button>
          )}
          {loading ? <span className="fcount">Searching…</span> : result && <span className="fcount">{filtered.length} of {result.homes.length} homes</span>}
        </div>
        {mapError && <div className="nomap">{mapError}</div>}
        {showCompare && cmpHomes.length === 2 && result ? (
          <CompareSheet a={cmpHomes[0]} b={cmpHomes[1]} result={result} work={work} trips={trips} onClose={() => setShowCompare(false)} onPick={(h) => (setShowCompare(false), pick(h))} />
        ) : (
          selHome &&
          result && (
            <DetailSheet
              h={selHome}
              result={result}
              work={work}
              tr={trips[selHome.key]}
              routeMode={routeMode}
              setRouteMode={setRouteMode}
              route={routeFor(selHome, routeMode)}
              onClose={() => setSelected(null)}
              inCompare={compare.includes(selHome.key)}
              onCompare={() => toggleCompare(selHome.key)}
            />
          )
        )}
        {cmpHomes.length > 0 && !showCompare && (
          <div className="cmpbar">
            {cmpHomes.map((h, i) => (
              <span key={h.key} className="cmpchip">
                <i>{"AB"[i]}</i>
                <span onClick={() => pick(h)}>{h.name}</span>
                <button onClick={() => toggleCompare(h.key)} aria-label="Remove">×</button>
              </span>
            ))}
            {cmpHomes.length < 2 ? (
              <em>Pick one more home to compare</em>
            ) : (
              <button className="cmpgo" onClick={() => setShowCompare(true)}>Compare</button>
            )}
          </div>
        )}

      </main>
    </div>
  );
}

const THIS_YEAR = new Date().getFullYear();
const YEAR_MIN = 1980; // the left end means "this year or older"

/** Two-handle range slider. lo / hi are null when a handle sits at its end (no limit on that side). */
function DualSlider(p: {
  min: number;
  max: number;
  step: number;
  lo: number | null;
  hi: number | null;
  setLo: (v: number | null) => void;
  setHi: (v: number | null) => void;
  name: string;
  text: (lo: number, hi: number, openTop: boolean) => string;
  note: string | ((lo: number, hi: number) => string);
}) {
  const { min, max, step } = p;
  const lo = Math.min(Math.max(p.lo ?? min, min), max - step);
  const hi = Math.max(Math.min(p.hi ?? max, max), lo + step);
  const pct = (v: number) => ((v - min) / (max - min)) * 100;
  const setLo = (v: number) => p.setLo(v <= min ? null : v);
  const setHi = (v: number) => p.setHi(v >= max ? null : v);
  return (
    <>
      <div
        className="dual"
        onPointerDown={(e) => {
          // A click on the bar (not on a handle) moves the nearer handle there.
          if ((e.target as HTMLElement).tagName === "INPUT") return;
          const r = e.currentTarget.getBoundingClientRect();
          const raw = min + ((e.clientX - r.left) / r.width) * (max - min);
          const v = Math.min(max, Math.max(min, Math.round(raw / step) * step));
          if (Math.abs(v - lo) <= Math.abs(v - hi)) setLo(Math.min(v, hi - step));
          else setHi(Math.max(v, lo + step));
        }}
      >
        <div className="track" />
        <div className="fill" style={{ left: `${pct(lo)}%`, right: `${100 - pct(hi)}%` }} />
        <input type="range" aria-label={`Lowest ${p.name}`} min={min} max={max} step={step} value={lo} onChange={(e) => setLo(Math.min(Number(e.target.value), hi - step))} />
        <input type="range" aria-label={`Highest ${p.name}`} min={min} max={max} step={step} value={hi} onChange={(e) => setHi(Math.max(Number(e.target.value), lo + step))} />
      </div>
      <div className="row price">
        <b>{p.text(lo, hi, p.hi == null)}</b>
        <span>{typeof p.note === "function" ? p.note(lo, hi) : p.note}</span>
      </div>
    </>
  );
}

/** Two homes side by side. The better value in each row (cheaper, closer, bigger, newer) is shown in green. */
function CompareSheet(p: { a: Home; b: Home; result: Result; work: Place | null; trips: Record<string, Trips | "loading">; onClose: () => void; onPick: (h: Home) => void }) {
  const { a, b, result } = p;
  const PY = 3.3058;
  type Row = { k: string; f: (h: Home) => number | null | undefined; show: (h: Home) => string; better?: "low" | "high" };
  const t = (h: Home, m: Mode) => {
    const x = modeTime(h, m, p.trips[h.key], result.bands[m]);
    return { text: x.text, n: h.commute[m] };
  };
  const rows: (Row | string)[] = [
    "Home",
    { k: "Type", f: () => null, show: (h) => TYPE_INFO[h.type].label },
    { k: "Area", f: () => null, show: (h) => `${h.gu} ${h.dong}` },
    { k: "Size", f: (h) => h.medianAreaM2, show: (h) => (h.medianAreaM2 ? `${h.medianAreaM2.toFixed(0)} m² · ${(h.medianAreaM2 / PY).toFixed(0)}평` : "–"), better: "high" },
    { k: "Built", f: (h) => h.buildYear, show: (h) => (h.buildYear ? `${h.buildYear}` : "–"), better: "high" },
    { k: "Floors", f: () => null, show: (h) => (h.floorMin == null ? "–" : h.floorMin === h.floorMax ? `${h.floorMin}F` : `${h.floorMin}–${h.floorMax}F`) },
    "Prices",
    { k: "Buy", f: (h) => h.sale?.median, show: (h) => won(h.sale?.median), better: "low" },
    { k: "Buy per 평", f: (h) => (h.sale && h.medianAreaM2 ? h.sale.median / (h.medianAreaM2 / PY) : null), show: (h) => (h.sale && h.medianAreaM2 ? won(Math.round(h.sale.median / (h.medianAreaM2 / PY))) : "–"), better: "low" },
    { k: "Jeonse", f: (h) => h.jeonse?.median, show: (h) => won(h.jeonse?.median), better: "low" },
    { k: "Monthly", f: (h) => h.monthly?.medianRent, show: (h) => (h.monthly ? `${won(h.monthly.medianDeposit)} / ${won(h.monthly.medianRent)}` : "–"), better: "low" },
    { k: "Deals", f: () => null, show: (h) => String(h.deals) },
    `Commute to ${p.work?.name ?? "workplace"}`,
    ...MODES.map((m): Row => ({ k: `${MODE_INFO[m].icon} ${MODE_INFO[m].label}`, f: (h) => t(h, m).n, show: (h) => t(h, m).text, better: "low" })),
  ];
  const win = (r: Row, h: Home, o: Home) => {
    const x = r.f(h), y = r.f(o);
    if (!r.better || x == null || y == null || x === y) return false;
    return r.better === "low" ? x < y : x > y;
  };
  return (
    <aside className="sheet cmp" aria-label="Compare homes">
      <div className="sheet-head">
        <h2>Compare</h2>
        <button className="close" onClick={p.onClose} aria-label="Close">×</button>
      </div>
      <div className="cmpgrid">
        <div />
        {[a, b].map((h, i) => (
          <button key={h.key} className="cmphead" onClick={() => p.onPick(h)}>
            <i>{"AB"[i]}</i>
            <span className="badge" style={{ background: TYPE_HEX[h.type] }}>{TYPE_INFO[h.type].label}</span>
            <b>{h.name}</b>
          </button>
        ))}
        {rows.map((r, i) =>
          typeof r === "string" ? (
            <h4 key={i}>{r}</h4>
          ) : (
            <div key={i} className="cmprow">
              <span>{r.k}</span>
              <span className={win(r, a, b) ? "win" : ""}>{r.show(a)}</span>
              <span className={win(r, b, a) ? "win" : ""}>{r.show(b)}</span>
            </div>
          ),
        )}
      </div>
      <p className="foot">Green = the better of the two (lower price or time, bigger, newer). Click a name to see its details and route.</p>
    </aside>
  );
}

/** The details of one home, in a panel fixed over the right side of the map (so the route stays visible). */
function DetailSheet(p: {
  h: Home;
  result: Result;
  work: Place | null;
  tr: Trips | "loading" | undefined;
  routeMode: Mode;
  setRouteMode: (m: Mode) => void;
  route: { mode: Mode; trip: Trip | "loading" | undefined };
  onClose: () => void;
  inCompare: boolean;
  onCompare: () => void;
}) {
  const { h, result, work, tr, routeMode, route } = p;
  type Fact = [string, string, string, string?];
  const PY = 3.3058;
  const m2 = (x: number) => `${x.toFixed(0)} m²`;
  const py = (x: number) => `${(x / PY).toFixed(0)}평`;
  const age = h.buildYear ? new Date().getFullYear() - h.buildYear : null;
  const range = (a?: number, b?: number, f: (x: number) => string = String) => (a == null ? null : a === b || b == null ? f(a) : `${f(a)} – ${f(b)}`);
  const facts: Fact[] = [
    ["📍", "Area", `${h.gu} ${h.dong}`.trim()],
    ...(h.medianAreaM2 ? [["📐", "Size", `${m2(h.medianAreaM2)} · ${py(h.medianAreaM2)}`, h.areaMin !== h.areaMax ? `units ${range(h.areaMin, h.areaMax, (x) => x.toFixed(0))} m²` : "usable area"] as Fact] : []),
    ...(h.buildYear ? [["🏗️", "Built", String(h.buildYear), age! <= 0 ? "new" : `${age} years old`] as Fact] : []),
    ...(h.floorMin != null ? [["🪜", "Floors", range(h.floorMin, h.floorMax, (x) => `${x}F`)!, "from recent deals"] as Fact] : []),
    ...(h.subtype === "연립" || h.subtype === "다세대" ? [["🏠", "Building", h.subtype === "연립" ? "Row house" : h.subtype === "다세대" ? "Multi-family" : h.subtype, h.subtype] as Fact] : []),
    ["🧾", "Deals", String(h.deals), h.lastDeal ? `latest ${h.lastDeal}` : "recent months"],
  ];
  const perPy = h.sale && h.medianAreaM2 ? h.sale.median / (h.medianAreaM2 / PY) : null;
  const KIND_LABEL = { sale: "Buy", jeonse: "Jeonse", monthly: "Monthly" } as const;
  const KIND_ICON: Record<Segment["kind"], string> = { walk: "🚶", subway: "🚇", bus: "🚌", road: MODE_INFO[route.mode].icon };
  const trip = route.trip;
  return (
    <aside className="sheet" aria-label="Home details">
      <div className="sheet-head">
        <div>
          <span className="badge" style={{ background: TYPE_HEX[h.type] }}>{TYPE_INFO[h.type].label}</span>
          <h2>{h.name}</h2>
          <p className="addr">{h.road ? `${h.gu} ${h.road}` : h.address.replace("서울특별시 ", "")}</p>
        </div>
        <button className="close" onClick={p.onClose} aria-label="Close">×</button>
      </div>
      <button className={`cmpbtn ${p.inCompare ? "on" : ""}`} onClick={p.onCompare}>
        {p.inCompare ? "✓ Added to compare" : "⇄ Add to compare"}
      </button>

      <div className="facts">
        {facts.map(([icon, k, v, sub]) => (
          <div key={k} className="fact">
            <span className="fi">{icon}</span>
            <div>
              <small>{k}</small>
              <b>{v}</b>
              {sub && <em>{sub}</em>}
            </div>
          </div>
        ))}
      </div>

      {(h.sale || h.jeonse || h.monthly) && (
        <section>
          <h4>Prices</h4>
          <div className="inset">
            {h.sale && (
              <div className="irow">
                <span>🏷️ Buy</span>
                <span className="v"><b>{won(h.sale.median)}</b><small>{won(h.sale.min)} – {won(h.sale.max)} · {h.sale.count} deals{perPy ? ` · ${won(Math.round(perPy))}/평` : ""}</small></span>
              </div>
            )}
            {h.jeonse && (
              <div className="irow">
                <span>🔑 Jeonse</span>
                <span className="v"><b>{won(h.jeonse.median)}</b><small>{h.jeonse.count} deals</small></span>
              </div>
            )}
            {h.monthly && (
              <div className="irow">
                <span>📅 Monthly</span>
                <span className="v"><b>{won(h.monthly.medianDeposit)} / {won(h.monthly.medianRent)}</b><small>deposit / rent · {h.monthly.count} deals</small></span>
              </div>
            )}
          </div>
        </section>
      )}

      {!!h.recent?.length && (
        <section>
          <h4>Recent deals</h4>
          <div className="inset">
            {h.recent.map((d, i) => (
              <div key={i} className="irow deal">
                <span>
                  <span className={`kd kd-${d.kind}`}>{KIND_LABEL[d.kind]}</span>
                  <small>{d.date} · {d.areaM2.toFixed(0)} m²{d.floor != null ? ` · ${d.floor}F` : ""}{d.contract ? ` · ${d.contract === "갱신" ? "renewal" : d.contract === "신규" ? "new" : d.contract}` : ""}</small>
                </span>
                <span className="v"><b>{d.kind === "monthly" ? `${won(d.amount)} / ${won(d.monthly)}` : won(d.amount)}</b></span>
              </div>
            ))}
          </div>
        </section>
      )}

      <section>
        <h4>Commute to {work?.name ?? "workplace"}</h4>
        <div className="inset">
          {MODES.map((m) => {
            const t = modeTime(h, m, tr, result.bands[m]);
            const extra = [t.km != null ? `${t.km.toFixed(1)} km` : "", t.detail ?? ""].filter(Boolean).join(" · ");
            return (
              <button key={m} className={`irow ${m === routeMode ? "main" : ""}`} onClick={() => p.setRouteMode(m)}>
                <span>{MODE_INFO[m].icon} {MODE_INFO[m].label}</span>
                <span className="v"><b>{t.text}</b><small>{[extra, t.how].filter(Boolean).join(" · ")}</small></span>
              </button>
            );
          })}
        </div>
      </section>

      <section>
        <h4>Route</h4>
        <div className="seg small">
          {MODES.map((m) => (
            <button key={m} className={m === routeMode ? "on" : ""} onClick={() => p.setRouteMode(m)}>
              {MODE_INFO[m].icon} {MODE_INFO[m].label}
            </button>
          ))}
        </div>
        {trip === "loading" || trip === undefined ? (
          <p className="foot">Loading the route…</p>
        ) : !trip?.segments?.length ? (
          <p className="foot">{routeMode === "transit" ? "No ODsay transit route right now (today's free calls may be used up)." : "No route found."}</p>
        ) : (
          <ol className="steps">
            <li><span className="od od-O">O</span><b>{h.name}</b></li>
            {trip.segments.map((sg, i) => (
              <li key={i}>
                <i style={{ background: sg.color }} />
                <span>{KIND_ICON[sg.kind]} {sg.label}</span>
                {sg.minutes != null && <em>{sg.minutes} min</em>}
              </li>
            ))}
            <li><span className="od od-D">D</span><b>{work?.name ?? "Workplace"}</b><em>{trip.minutes} min{trip.km != null ? ` · ${trip.km.toFixed(1)} km` : ""}</em></li>
          </ol>
        )}
        {work && <a className="kl" href={kakaoLink(h, work, route.mode)} target="_blank" rel="noopener">Open in Kakao Map ↗</a>}
      </section>
      <p className="foot">Car: Kakao Navi with current traffic. Motorbike and walk: OpenStreetMap roads. Transit: ODsay.</p>
    </aside>
  );
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
const cssId = (k: string) => k.replace(/[^a-zA-Z0-9]/g, "_");

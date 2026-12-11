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
  sale?: { median: number; min: number; max: number; count: number };
  jeonse?: { median: number; count: number };
  monthly?: { medianDeposit: number; medianRent: number; count: number };
  deals: number;
  lat: number;
  lng: number;
  commute: Record<Mode, number | null>;
};
type Trip = { minutes: number; km?: number; detail?: string; source: string } | null;
type Result = {
  mode: Mode;
  minutes: number;
  area: { polygons: [number, number][][][]; note?: string };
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
const TYPE_INFO: Record<HousingType, { label: string; color: string }> = {
  apartment: { label: "Apartment", color: "var(--apartment)" },
  villa: { label: "Villa", color: "var(--villa)" },
  officetel: { label: "Officetel", color: "var(--officetel)" },
};
const TYPE_HEX: Record<HousingType, string> = { apartment: "#2f6fde", villa: "#e07a1f", officetel: "#8a4fd6" };

/** 만원 → "8억 2,500만" */
function won(manwon?: number | null): string {
  if (manwon == null || !Number.isFinite(manwon)) return "–";
  const eok = Math.floor(manwon / 10000);
  const rest = Math.round(manwon % 10000);
  if (!eok) return `${rest.toLocaleString()}만`;
  return rest ? `${eok}억 ${rest.toLocaleString()}만` : `${eok}억`;
}

function bandText(min: number | null, bands: number[] | undefined, mode: Mode): string {
  if (mode === "transit") return min == null ? "–" : `~${min}′`;
  if (min == null) return bands?.length ? `>${bands[bands.length - 1]}′` : "–";
  return `≤${min}′`;
}

export default function Page() {
  const mapEl = useRef<HTMLDivElement>(null);
  const map = useRef<any>(null);
  const overlays = useRef<any[]>([]);
  const homeMarkers = useRef<Map<string, any>>(new Map());
  const workMarker = useRef<any>(null);

  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState("");
  const [query, setQuery] = useState("");
  const [places, setPlaces] = useState<Place[]>([]);
  const [work, setWork] = useState<Place | null>(null);
  const [mode, setMode] = useState<Mode>("transit");
  const [minutes, setMinutes] = useState(30);
  const [types, setTypes] = useState<HousingType[]>(["apartment", "villa", "officetel"]);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [sort, setSort] = useState<"commute" | "priceLow" | "priceHigh" | "deals">("commute");
  const [selected, setSelected] = useState<string | null>(null);
  const [trips, setTrips] = useState<Record<string, Record<Mode, Trip> | "loading">>({});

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
    map.current.addControl(new maps.ZoomControl(), maps.ControlPosition.TOPRIGHT);
    // Click the map to set the workplace.
    maps.event.addListener(map.current, "click", (e: any) => {
      const lat = e.latLng.getLat(), lng = e.latLng.getLng();
      setWork({ name: "Dropped pin", address: `${lat.toFixed(5)}, ${lng.toFixed(5)}`, lat, lng });
    });
  }, [mapReady]);

  // Workplace marker.
  useEffect(() => {
    if (!map.current || !work) return;
    const { maps } = window.kakao;
    workMarker.current?.setMap(null);
    workMarker.current = new maps.CustomOverlay({
      position: new maps.LatLng(work.lat, work.lng),
      content: `<div class="work-pin">🏢 ${escapeHtml(work.name)}</div>`,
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

  async function explore() {
    if (!work) return;
    setLoading(true);
    setError("");
    setSelected(null);
    try {
      const r = await fetch("/api/explore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat: work.lat, lng: work.lng, mode, minutes, types }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "Search failed");
      setResult(j);
    } catch (e) {
      setError(String((e as Error).message || e));
      setResult(null);
    } finally {
      setLoading(false);
    }
  }

  // Draw the area and the homes.
  useEffect(() => {
    if (!map.current) return;
    const { maps } = window.kakao;
    overlays.current.forEach((o) => o.setMap(null));
    overlays.current = [];
    homeMarkers.current.clear();
    if (!result) return;
    const bounds = new maps.LatLngBounds();
    for (const rings of result.area.polygons) {
      const path = rings.map((ring) => ring.map(([x, y]) => {
        const ll = new maps.LatLng(y, x);
        bounds.extend(ll);
        return ll;
      }));
      overlays.current.push(
        new maps.Polygon({ map: map.current, path, fillColor: "#03c75a", fillOpacity: 0.12, strokeColor: "#03c75a", strokeOpacity: 0.9, strokeWeight: 2 }),
      );
    }
    for (const h of result.homes) {
      const el = document.createElement("div");
      el.className = "pin";
      el.style.background = TYPE_HEX[h.type];
      el.title = h.name;
      el.addEventListener("click", () => pick(h));
      const m = new maps.CustomOverlay({ position: new maps.LatLng(h.lat, h.lng), content: el, xAnchor: 0, yAnchor: 0, clickable: true });
      m.setMap(map.current);
      homeMarkers.current.set(h.key, m);
      overlays.current.push(m);
    }
    if (result.area.polygons.length) map.current.setBounds(bounds, 30, 30, 30, 30);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, mapReady]);

  const pick = useCallback(
    async (h: Home) => {
      setSelected(h.key);
      document.getElementById(`home-${cssId(h.key)}`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      if (map.current) map.current.panTo(new window.kakao.maps.LatLng(h.lat, h.lng));
      if (!work || trips[h.key]) return;
      setTrips((t) => ({ ...t, [h.key]: "loading" }));
      const r = await fetch(`/api/commute?home=${h.lat},${h.lng}&work=${work.lat},${work.lng}`);
      const j = await r.json();
      setTrips((t) => ({ ...t, [h.key]: j.trips }));
    },
    [work, trips],
  );

  const homes = useMemo(() => {
    if (!result) return [];
    const price = (h: Home) => h.sale?.median ?? h.jeonse?.median ?? h.monthly?.medianDeposit ?? Infinity;
    const t = (h: Home) => h.commute[result.mode] ?? 999;
    const list = [...result.homes];
    if (sort === "commute") list.sort((a, b) => t(a) - t(b));
    if (sort === "priceLow") list.sort((a, b) => price(a) - price(b));
    if (sort === "priceHigh") list.sort((a, b) => (price(b) === Infinity ? -1 : price(b)) - (price(a) === Infinity ? -1 : price(a)));
    if (sort === "deals") list.sort((a, b) => b.deals - a.deals);
    return list;
  }, [result, sort]);

  const [shown, setShown] = useState(100);
  useEffect(() => setShown(100), [result, sort]);

  return (
    <div className="app">
      <aside className="side">
        <div>
          <h1>🏠 Seoul Commute Home Finder</h1>
          <p className="sub">Pick your workplace, how long you will travel and how. See the homes you can reach, their prices, and the commute by every mode.</p>
        </div>

        <div>
          <label className="lbl">1. Workplace</label>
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
          {work && <div className="work">🏢 <b>{work.name}</b> · {work.address}</div>}
        </div>

        <div>
          <label className="lbl">2. How you commute</label>
          <div className="modes">
            {MODES.map((m) => (
              <button key={m} className={m === mode ? "on" : ""} onClick={() => setMode(m)}>
                {MODE_INFO[m].icon} {MODE_INFO[m].label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="lbl">3. Max travel time</label>
          <div className="row">
            <input type="range" min={5} max={60} step={5} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} />
            <b>{minutes} min</b>
          </div>
        </div>

        <div>
          <label className="lbl">4. Housing type</label>
          <div className="types">
            {(Object.keys(TYPE_INFO) as HousingType[]).map((t) => (
              <button
                key={t}
                className={`chip-btn ${types.includes(t) ? "on" : ""}`}
                onClick={() => setTypes((ts) => (ts.includes(t) ? ts.filter((x) => x !== t) : [...ts, t]))}
              >
                <span style={{ color: TYPE_INFO[t].color }}>●</span> {TYPE_INFO[t].label}
              </button>
            ))}
          </div>
        </div>

        <button className="go" disabled={!work || loading || !types.length} onClick={explore}>
          {loading ? "Searching… (can take ~20 s)" : "Find homes"}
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
                        buildings · {s.deals} deals
                        <div>Sale {won(s.medianSale)}</div>
                        <div>Jeonse {won(s.medianJeonse)}</div>
                        <div>Monthly {won(s.medianMonthlyRent)}</div>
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
                {result.housingSource === "molit" && ` · deals from ${result.months[result.months.length - 1]}–${result.months[0]}`}
              </p>
              {result.notes.map((n, i) => (
                <p key={i}>{n}</p>
              ))}
              <p>Commute chips are estimates; click a home for exact times.</p>
            </div>
            <div className="toolbar">
              <span>{homes.length.toLocaleString()} homes</span>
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
                      {h.medianAreaM2 ? ` · ${h.medianAreaM2} m² (${(h.medianAreaM2 / 3.3058).toFixed(0)}평)` : ""}
                      {h.buildYear ? ` · built ${h.buildYear}` : ""}
                    </div>
                    {result.housingSource === "molit" && (
                      <div className="prices">
                        {h.sale && <span>💰 Sale {won(h.sale.median)} <small>({h.sale.count} deals, {won(h.sale.min)}–{won(h.sale.max)})</small></span>}
                        {h.jeonse && <span>🔑 Jeonse {won(h.jeonse.median)} <small>({h.jeonse.count})</small></span>}
                        {h.monthly && <span>📅 Monthly {won(h.monthly.medianDeposit)} / {won(h.monthly.medianRent)} <small>({h.monthly.count})</small></span>}
                      </div>
                    )}
                    <div className="commute">
                      {MODES.map((m) => (
                        <span key={m} className={m === result.mode ? "main" : ""} title={MODE_INFO[m].label}>
                          {MODE_INFO[m].icon} {bandText(h.commute[m], result.bands[m], m)}
                        </span>
                      ))}
                    </div>
                    {tr === "loading" && <div className="exact">Getting exact times…</div>}
                    {tr && tr !== "loading" && (
                      <div className="exact">
                        {MODES.map((m) => (
                          <div key={m}>
                            {MODE_INFO[m].icon} <b>{tr[m] ? `${tr[m]!.minutes} min` : "n/a"}</b>
                            {tr[m]?.km ? ` · ${tr[m]!.km!.toFixed(1)} km` : ""}
                            {tr[m]?.detail ? ` · ${tr[m]!.detail}` : ""}
                            {tr[m] ? <small style={{ color: "var(--muted)" }}> ({tr[m]!.source})</small> : ""}
                          </div>
                        ))}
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
      <main className="map">
        <div ref={mapEl} />
        {mapError && <div className="nomap">{mapError}</div>}
      </main>
    </div>
  );
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
const cssId = (k: string) => k.replace(/[^a-zA-Z0-9]/g, "_");

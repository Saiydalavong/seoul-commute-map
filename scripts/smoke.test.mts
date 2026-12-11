// Offline smoke test: mocks every outside API and runs the explore + commute routes end to end.
// Run: npx tsx scripts/smoke.test.mts
import assert from "node:assert/strict";

process.env.KAKAO_REST_API_KEY = "kakao";
process.env.ODSAY_API_KEY = "odsay";
process.env.DATA_GO_KR_KEY = "abc";

const W = { lat: 37.4979, lng: 127.0276 }; // Gangnam station
const square = (km: number) => {
  const d = km / 111;
  return [[[W.lng - d, W.lat - d], [W.lng + d, W.lat - d], [W.lng + d, W.lat + d], [W.lng - d, W.lat + d], [W.lng - d, W.lat - d]]];
};
const calls: Record<string, number> = {};
const xml = (items: string[]) => `<response><body><items>${items.map((i) => `<item>${i}</item>`).join("")}</items><totalCount>${items.length}</totalCount></body></response>`;

globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input);
  const host = new URL(url).host;
  calls[host] = (calls[host] ?? 0) + 1;
  if (url.includes("/isochrone")) {
    const body = JSON.parse(decodeURIComponent(url.split("json=")[1]));
    return Response.json({ features: body.contours.map((c: any) => ({ properties: { contour: c.time }, geometry: { type: "Polygon", coordinates: square(c.time / 4) } })) });
  }
  if (url.includes("/sources_to_targets")) {
    // Network time: straight-line distance at 30 km/h (car), 25 (motorcycle), 4.5 (walk).
    const b = JSON.parse(init.body);
    const kmh = b.costing === "auto" ? 30 : b.costing === "motorcycle" ? 25 : 4.5;
    const t = b.targets[0];
    return Response.json({ sources_to_targets: b.sources.map((p: any) => {
      const km = Math.hypot(p.lat - t.lat, (p.lon - t.lon) * 0.79) * 111;
      return [{ time: (km / kmh) * 3600, distance: km }];
    }) });
  }
  if (url.includes("/route")) return Response.json({ trip: { summary: { time: 900, length: 5.2 } } });
  if (host === "apis-navi.kakaomobility.com") {
    // Kakao Navi: one trip = 20 min, 6 km; many destinations = straight-line distance at 20 km/h.
    if (url.includes("/v1/directions")) return Response.json({ routes: [{ result_code: 0, summary: { duration: 1200, distance: 6000 } }] });
    const b = JSON.parse(init.body);
    return Response.json({
      routes: b.origins.map((d: any) => {
        const km = Math.hypot(d.y - b.destination.y, (d.x - b.destination.x) * 0.79) * 111;
        return { key: d.key, result_code: 0, summary: { duration: (km / 20) * 3600, distance: km * 1000 } };
      }),
    });
  }
  if (host === "api.odsay.com") {
    const u = new URL(url);
    const d = Math.hypot(Number(u.searchParams.get("EX")) - Number(u.searchParams.get("SX")), Number(u.searchParams.get("EY")) - Number(u.searchParams.get("SY"))) * 111;
    return Response.json({ result: { path: [{ info: { totalTime: Math.round(5 + d * 2.5), totalDistance: d * 1000, payment: 1500 }, subPath: [{ trafficType: 1, lane: [{ name: "수도권 2호선" }] }] }] } });
  }
  if (host === "dapi.kakao.com") {
    const q = new URL(url).searchParams.get("query")!;
    if (url.includes("/keyword.json"))
      return Response.json({ documents: [{ place_name: "강남역 2호선", road_address_name: "서울 강남구 강남대로 396", address_name: "서울 강남구 역삼동 858", x: String(W.lng), y: String(W.lat) }] });
    const off = q.includes("역삼동") ? 0.01 : q.includes("먼동") ? 0.5 : -0.01; // 먼동 is far outside the area
    return Response.json({ documents: [{ address_name: q, x: String(W.lng + off), y: String(W.lat + off) }] });
  }
  if (host === "apis.data.go.kr") {
    if (!url.includes("LAWD_CD=11680")) return new Response(xml([]));
    if (url.includes("AptTrade"))
      return new Response(xml([
        "<aptNm>래미안</aptNm><umdNm>역삼동</umdNm><jibun>123</jibun><excluUseAr>84.9</excluUseAr><dealAmount>250,000</dealAmount><buildYear>2015</buildYear>",
        "<aptNm>래미안</aptNm><umdNm>역삼동</umdNm><jibun>123</jibun><excluUseAr>59.9</excluUseAr><dealAmount>190,000</dealAmount><buildYear>2015</buildYear>",
        "<aptNm>취소</aptNm><umdNm>역삼동</umdNm><jibun>9</jibun><excluUseAr>59</excluUseAr><dealAmount>1</dealAmount><cdealType>O</cdealType>",
        "<aptNm>먼아파트</aptNm><umdNm>먼동</umdNm><jibun>1</jibun><excluUseAr>84</excluUseAr><dealAmount>90,000</dealAmount>",
      ]));
    if (url.includes("RHRent"))
      return new Response(xml(["<mhouseNm>해피빌</mhouseNm><umdNm>서초동</umdNm><jibun>45-6</jibun><excluUseAr>30</excluUseAr><deposit>1,000</deposit><monthlyRent>70</monthlyRent>"]));
    return new Response(xml([]));
  }
  throw new Error("unexpected fetch " + url);
}) as typeof fetch;

const { POST } = await import("../app/api/explore/route.ts");
const { GET } = await import("../app/api/commute/route.ts");

const res = await POST(new Request("http://x/api/explore", { method: "POST", body: JSON.stringify({ ...W, mode: "transit", minutes: 30 }) }));
const j: any = await res.json();
assert.equal(res.status, 200, JSON.stringify(j));
assert.equal(j.area.method, "estimate", "transit area is the rough estimate (no ODsay probe)");
assert.equal(calls["api.odsay.com"] ?? 0, 0, "a transit search spends no ODsay calls");
assert.deepEqual(j.homes.map((h: any) => h.name).sort(), ["래미안", "해피빌"], "far-away and cancelled deals are filtered out");
const rae = j.homes.find((h: any) => h.name === "래미안");
assert.equal(rae.type, "apartment");
assert.equal(rae.sale.count, 4); // 2 deals x 2 months (the mock repeats each month)
assert.equal(rae.sale.median, 220000);
const villa = j.homes.find((h: any) => h.name === "해피빌");
assert.equal(villa.type, "villa");
assert.equal(villa.monthly.medianRent, 70);
for (const m of ["car", "motorcycle", "walk", "transit"]) assert.ok(rae.commute[m] !== undefined, `commute for ${m}`);
for (const m of ["car", "motorcycle", "walk"]) assert.equal(rae.exact[m], true, `network time for ${m}`);
assert.equal(rae.exact.transit, false);
assert.ok(rae.km.car > 1 && rae.km.car < 2, "network distance for car");
assert.ok(rae.commute.transit > 0);
assert.equal(j.summary.find((s: any) => s.type === "apartment").buildings, 1);
console.log("explore ok:", { districts: j.districts.length, homes: j.homes.length, commute: rae.commute, notes: j.notes, calls });

const c: any = await (await GET(new Request(`http://x/api/commute?home=${rae.lat},${rae.lng}&work=${W.lat},${W.lng}`))).json();
assert.equal(c.trips.car.source, "kakao", "car trip from Kakao Navi");
assert.equal(c.trips.car.minutes, 20);
assert.equal(c.trips.transit.source, "odsay");
assert.equal(c.trips.walk.source, "valhalla");
console.log("commute ok:", c.trips);

const { GET: SEARCH } = await import("../app/api/search/route.ts");
const sr: any = await (await SEARCH(new Request("http://x/api/search?q=" + encodeURIComponent("강남역")))).json();
assert.equal(sr.places[0].name, "강남역 2호선");
assert.equal(sr.places[0].source, "kakao-place");
console.log("search ok:", sr.places.map((p: any) => `${p.name} (${p.source})`));

// ODsay quota: a car search makes no ODsay calls, and repeating a transit search uses the cache.
const before = calls["api.odsay.com"];
const car: any = await (await POST(new Request("http://x/api/explore", { method: "POST", body: JSON.stringify({ ...W, mode: "car", minutes: 30 }) }))).json();
assert.ok(car.homes.length > 0, "car search finds homes");
assert.ok(car.homes.every((h: any) => h.exact.car && h.commute.car <= 30), "car search keeps homes within 30 minutes");
assert.ok(car.homes.every((h: any) => h.src.car === "kakao"), "car times from Kakao Navi");
const walk: any = await (await POST(new Request("http://x/api/explore", { method: "POST", body: JSON.stringify({ ...W, mode: "walk", minutes: 15 }) }))).json();
assert.ok(walk.homes.every((h: any) => h.commute.walk <= 15), "walk search filters by network time");
const onlyTransit: any = await (await GET(new Request(`http://x/api/commute?home=${rae.lat},${rae.lng}&work=${W.lat},${W.lng}&modes=transit`))).json();
assert.deepEqual(Object.keys(onlyTransit.trips), ["transit"], "commute route can fetch transit only");
await POST(new Request("http://x/api/explore", { method: "POST", body: JSON.stringify({ ...W, mode: "transit", minutes: 30 }) }));
assert.equal(calls["api.odsay.com"], before, "no new ODsay calls for a car search or a repeated transit search");
console.log("odsay quota ok:", { odsayCalls: calls["api.odsay.com"] });

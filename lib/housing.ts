// Real transaction prices from MOLIT (국토교통부 실거래가) on data.go.kr, placed on the map.
import { SEOUL_GU, type Gu } from "./seoul";
import { geocodeAddress, has } from "./providers";

export type HousingType = "apartment" | "villa" | "officetel";
export const HOUSING_TYPES: HousingType[] = ["apartment", "villa", "officetel"];
export const TYPE_LABEL: Record<HousingType, string> = { apartment: "Apartment 아파트", villa: "Villa / row house 연립·다세대", officetel: "Officetel 오피스텔" };

const API: Record<HousingType, { trade: string; rent: string; nameKeys: string[] }> = {
  apartment: { trade: "RTMSDataSvcAptTrade/getRTMSDataSvcAptTrade", rent: "RTMSDataSvcAptRent/getRTMSDataSvcAptRent", nameKeys: ["aptNm"] },
  villa: { trade: "RTMSDataSvcRHTrade2/getRTMSDataSvcRHTrade2", rent: "RTMSDataSvcRHRent/getRTMSDataSvcRHRent", nameKeys: ["mhouseNm"] },
  officetel: { trade: "RTMSDataSvcOffiTrade/getRTMSDataSvcOffiTrade", rent: "RTMSDataSvcOffiRent/getRTMSDataSvcOffiRent", nameKeys: ["offiNm"] },
};

export type Deal = {
  type: HousingType;
  kind: "sale" | "jeonse" | "monthly";
  gu: string;
  name: string;
  dong: string; // 법정동 (umdNm)
  jibun: string;
  areaM2: number;
  floor?: number;
  buildYear?: number;
  /** 만원 (10,000 KRW). sale: price, jeonse/monthly: deposit */
  amount: number;
  /** 만원 per month, monthly rent only */
  monthly?: number;
  ym: string;
  /** Day of the month the deal was signed. */
  day?: number;
  /** Road-name address (도로명), when the API gives it. */
  road?: string;
  /** Villa sub-type: 연립 (row house) or 다세대 (multi-family). */
  subtype?: string;
  /** Rent contracts: 신규 (new) or 갱신 (renewal). */
  contract?: string;
};

/** One recent deal, shown in the home's details. */
export type RecentDeal = { kind: Deal["kind"]; amount: number; monthly?: number; areaM2: number; floor?: number; date: string; contract?: string };

const num = (s?: string) => (s ? Number(s.replace(/,/g, "").trim()) : NaN);

function parseItems(xml: string): Record<string, string>[] {
  const items: Record<string, string>[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const o: Record<string, string> = {};
    for (const f of m[1].matchAll(/<([A-Za-z0-9_]+)>([\s\S]*?)<\/\1>/g)) o[f[1]] = f[2].trim();
    items.push(o);
  }
  return items;
}

// Simple in-memory cache: transactions for a past month do not change often.
const cache = new Map<string, Promise<Deal[]>>();

async function fetchMonth(type: HousingType, which: "trade" | "rent", gu: Gu, ym: string): Promise<Deal[]> {
  const key = process.env.DATA_GO_KR_KEY?.trim();
  if (!key) return [];
  const out: Deal[] = [];
  for (let page = 1; page <= 5; page++) {
    // The portal gives both an "encoding" and a "decoding" key; encodeURIComponent on the decoded one works,
    // and an already-encoded key (contains %) is passed as is.
    const sk = key.includes("%") ? key : encodeURIComponent(key);
    const url = `https://apis.data.go.kr/1613000/${API[type][which]}?serviceKey=${sk}&LAWD_CD=${gu.code}&DEAL_YMD=${ym}&numOfRows=1000&pageNo=${page}`;
    const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
    const xml = await r.text();
    // Errors come back as resultCode (normal envelope) or returnReasonCode / returnAuthMsg (gateway envelope),
    // e.g. 20 = not approved yet, 22 = daily limit, 30 = key not registered. "000" is OK, "03" is no data.
    const code = xml.match(/<(?:resultCode|returnReasonCode)>\s*([^<\s]+)\s*</)?.[1];
    if (!r.ok || (code && code !== "000" && code !== "00" && code !== "03")) {
      const msg = xml.match(/<(?:resultMsg|returnAuthMsg|errMsg)>\s*([^<]+?)\s*</)?.[1] ?? xml.slice(0, 120);
      console.warn(`[housing] ${type} ${which} ${gu.code} ${ym}: HTTP ${r.status}, code ${code ?? "-"}: ${msg}`);
      break;
    }
    const items = parseItems(xml);
    for (const it of items) {
      const name = API[type].nameKeys.map((k) => it[k]).find(Boolean) || "";
      const base = {
        type,
        gu: gu.ko,
        name,
        dong: it.umdNm || "",
        jibun: it.jibun || "",
        areaM2: num(it.excluUseAr),
        floor: num(it.floor) || undefined,
        buildYear: num(it.buildYear) || undefined,
        ym,
        day: num(it.dealDay) || undefined,
        road: it.roadNm ? [it.roadNm, [num(it.roadNmBonbun), num(it.roadNmBubun)].filter((x) => x > 0).join("-")].filter(Boolean).join(" ") : undefined,
        subtype: it.houseType || undefined,
        contract: it.contractType || undefined,
      };
      if (which === "trade") {
        if (it.cdealType === "O") continue; // cancelled deal
        const amount = num(it.dealAmount);
        if (amount > 0) out.push({ ...base, kind: "sale", amount });
      } else {
        const deposit = num(it.deposit);
        const monthly = num(it.monthlyRent);
        if (deposit >= 0) out.push({ ...base, kind: monthly > 0 ? "monthly" : "jeonse", amount: deposit, monthly: monthly > 0 ? monthly : undefined });
      }
    }
    const total = Number(xml.match(/<totalCount>(\d+)<\/totalCount>/)?.[1] ?? 0);
    if (page * 1000 >= total) break;
  }
  return out;
}

export function recentMonths(n: number, now = new Date()): string[] {
  // Deals are reported within 30 days, so start from last month.
  const out: string[] = [];
  for (let i = 1; i <= n; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    out.push(`${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

export async function dealsFor(gus: Gu[], types: HousingType[], months: string[]): Promise<Deal[]> {
  const jobs: (() => Promise<Deal[]>)[] = [];
  for (const gu of gus)
    for (const type of types)
      for (const which of ["trade", "rent"] as const)
        for (const ym of months) {
          const k = `${type}|${which}|${gu.code}|${ym}`;
          jobs.push(() => {
            if (!cache.has(k)) cache.set(k, fetchMonth(type, which, gu, ym).catch(() => (cache.delete(k), [])));
            return cache.get(k)!;
          });
        }
  const results: Deal[][] = [];
  let i = 0;
  await Promise.all(
    Array.from({ length: 12 }, async () => {
      while (i < jobs.length) {
        const k = i++;
        results[k] = await jobs[k]();
      }
    }),
  );
  return results.flat();
}

export type Building = {
  key: string;
  type: HousingType;
  name: string;
  address: string; // 서울특별시 {gu} {dong} {jibun}
  gu: string;
  dong: string;
  buildYear?: number;
  medianAreaM2?: number;
  /** Smallest and largest unit traded (m², 전용면적). */
  areaMin?: number;
  areaMax?: number;
  /** Lowest and highest floor traded. */
  floorMin?: number;
  floorMax?: number;
  /** Road-name address. */
  road?: string;
  /** Villa sub-type (연립 / 다세대). */
  subtype?: string;
  /** Date of the newest deal (YYYY-MM-DD). */
  lastDeal?: string;
  /** Newest deals first, up to 8. */
  recent?: RecentDeal[];
  sale?: { median: number; min: number; max: number; count: number };
  jeonse?: { median: number; count: number };
  monthly?: { medianDeposit: number; medianRent: number; count: number };
  deals: number;
  lat?: number;
  lng?: number;
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

/** Group deals into one row per building (name + 동 + 지번). */
export function groupBuildings(deals: Deal[]): Building[] {
  const groups = new Map<string, Deal[]>();
  for (const d of deals) {
    const key = `${d.type}|${d.gu}|${d.dong}|${d.jibun}|${d.name}`;
    const g = groups.get(key) ?? [];
    g.push(d);
    groups.set(key, g);
  }
  const out: Building[] = [];
  for (const [key, ds] of groups) {
    const d0 = ds[0];
    const sales = ds.filter((d) => d.kind === "sale").map((d) => d.amount);
    const jeonse = ds.filter((d) => d.kind === "jeonse").map((d) => d.amount);
    const monthly = ds.filter((d) => d.kind === "monthly");
    const areas = ds.map((d) => d.areaM2).filter((x) => x > 0);
    const floors = ds.map((d) => d.floor).filter((x): x is number => x != null && !Number.isNaN(x));
    const date = (d: Deal) => `${d.ym.slice(0, 4)}-${d.ym.slice(4)}-${String(d.day ?? 1).padStart(2, "0")}`;
    const recent = [...ds]
      .sort((a, b) => date(b).localeCompare(date(a)))
      .slice(0, 8)
      .map((d) => ({ kind: d.kind, amount: d.amount, monthly: d.monthly, areaM2: d.areaM2, floor: d.floor, date: date(d), contract: d.contract }));
    out.push({
      key,
      type: d0.type,
      name: d0.name || `${d0.dong} ${d0.jibun}`,
      address: `서울특별시 ${d0.gu} ${d0.dong} ${d0.jibun}`.trim(),
      gu: d0.gu,
      dong: d0.dong,
      buildYear: ds.find((d) => d.buildYear)?.buildYear,
      medianAreaM2: median(areas),
      areaMin: areas.length ? Math.min(...areas) : undefined,
      areaMax: areas.length ? Math.max(...areas) : undefined,
      floorMin: floors.length ? Math.min(...floors) : undefined,
      floorMax: floors.length ? Math.max(...floors) : undefined,
      road: ds.find((d) => d.road)?.road,
      subtype: ds.find((d) => d.subtype)?.subtype,
      lastDeal: recent[0]?.date,
      recent,
      sale: sales.length ? { median: median(sales), min: Math.min(...sales), max: Math.max(...sales), count: sales.length } : undefined,
      jeonse: jeonse.length ? { median: median(jeonse), count: jeonse.length } : undefined,
      monthly: monthly.length
        ? { medianDeposit: median(monthly.map((d) => d.amount)), medianRent: median(monthly.map((d) => d.monthly!)), count: monthly.length }
        : undefined,
      deals: ds.length,
    });
  }
  return out;
}

const geoCache = new Map<string, { lat: number; lng: number } | null>();

/** Place buildings with Kakao Local (or NCP) geocoding, cached. Buildings without a 지번 cannot be placed and are dropped. */
export async function geocodeBuildings(bs: Building[], limit = 600): Promise<Building[]> {
  if (!has.geocoder()) return [];
  // Biggest buildings (most deals) first, so the cap drops the least useful ones.
  const todo = bs.filter((b) => b.dong && b.address).sort((a, b) => b.deals - a.deals).slice(0, limit);
  let i = 0;
  // Kakao Local refuses sustained bursts, so keep only a few lookups in flight (most repeats hit the cache).
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (i < todo.length) {
        const b = todo[i++];
        if (!geoCache.has(b.address)) {
          try {
            geoCache.set(b.address, await geocodeAddress(b.address));
          } catch {
            // Refused or network error: leave it uncached so the next search tries again.
          }
        }
        const p = geoCache.get(b.address);
        if (p) Object.assign(b, p);
      }
    }),
  );
  return todo.filter((b) => b.lat && b.lng);
}

export { SEOUL_GU };

export type LngLat = [number, number]; // [lng, lat]
export type Mode = "car" | "motorcycle" | "transit" | "walk";
export const MODES: Mode[] = ["car", "motorcycle", "transit", "walk"];

export const SEOUL_CENTER = { lat: 37.5665, lng: 126.978 };

const R = 6371; // km

/** Point reached after going `km` from (lat,lng) on `bearingDeg`. */
export function destination(lat: number, lng: number, bearingDeg: number, km: number): { lat: number; lng: number } {
  const d = km / R;
  const b = (bearingDeg * Math.PI) / 180;
  const p1 = (lat * Math.PI) / 180;
  const l1 = (lng * Math.PI) / 180;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lat: (p2 * 180) / Math.PI, lng: (l2 * 180) / Math.PI };
}

export function distanceKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Ray casting. `ring` is a closed or open list of [lng, lat]. */
export function pointInRing(lng: number, lat: number, ring: LngLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Works for a list of polygons, each a list of rings (first is outer, rest are holes). */
export function pointInPolygons(lng: number, lat: number, polygons: LngLat[][][]): boolean {
  return polygons.some(
    (rings) => pointInRing(lng, lat, rings[0]) && !rings.slice(1).some((hole) => pointInRing(lng, lat, hole)),
  );
}

export function bbox(polygons: LngLat[][][]): { s: number; w: number; n: number; e: number } {
  let s = 90, w = 180, n = -90, e = -180;
  for (const rings of polygons)
    for (const [x, y] of rings[0]) {
      if (y < s) s = y;
      if (y > n) n = y;
      if (x < w) w = x;
      if (x > e) e = x;
    }
  return { s, w, n, e };
}

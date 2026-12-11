import { MODES } from "@/lib/geo";
import { tripTime } from "@/lib/providers";

// Exact commute from one home to the workplace, by every mode.
export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const [hLat, hLng] = (sp.get("home") ?? "").split(",").map(Number);
  const [wLat, wLng] = (sp.get("work") ?? "").split(",").map(Number);
  if (![hLat, hLng, wLat, wLng].every(Number.isFinite)) return Response.json({ error: "home and work are required as lat,lng" }, { status: 400 });
  const home = { lat: hLat, lng: hLng };
  const work = { lat: wLat, lng: wLng };
  const entries = await Promise.all(MODES.map(async (m) => [m, await tripTime(home, work, m).catch(() => null)] as const));
  return Response.json({ trips: Object.fromEntries(entries) });
}

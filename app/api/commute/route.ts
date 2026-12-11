import { MODES, type Mode } from "@/lib/geo";
import { tripTime } from "@/lib/providers";

// Exact commute from one home to the workplace. `modes=transit,car` limits which modes are fetched (default: all),
// so a click on a home whose road-network times are already known only spends one ODsay call.
export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const [hLat, hLng] = (sp.get("home") ?? "").split(",").map(Number);
  const [wLat, wLng] = (sp.get("work") ?? "").split(",").map(Number);
  if (![hLat, hLng, wLat, wLng].every(Number.isFinite)) return Response.json({ error: "home and work are required as lat,lng" }, { status: 400 });
  const asked = (sp.get("modes") ?? "").split(",").filter((m): m is Mode => MODES.includes(m as Mode));
  const modes = asked.length ? asked : MODES;
  const home = { lat: hLat, lng: hLng };
  const work = { lat: wLat, lng: wLng };
  // shape=1 adds the route line and steps (Valhalla maneuvers; ODsay always has its legs).
  const shape = sp.get("shape") === "1";
  const entries = await Promise.all(modes.map(async (m) => [m, await tripTime(home, work, m, shape).catch(() => null)] as const));
  return Response.json({ trips: Object.fromEntries(entries) });
}
